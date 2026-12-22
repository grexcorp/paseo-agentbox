// Checks, before the daemon starts in box mode, that every provider behind the wrap has Paseo's agent tools off.
// Called only by paseo-daemon-ns.sh, as root of the user namespace. Paseo's tools (`list_agents`,
// `get_agent_activity`, `send_agent_prompt` and the others) reach every agent on the host, and Paseo hands them to an
// agent unless its provider's `paseoTools.enabled` is false (Paseo 0.21.6, `agent/paseo-tool-policy.js`): an agent in a
// box would read other projects' chats and prompt their agents. Box mode's setup sets it (setup-config.mjs).
// A provider is behind the wrap when the command it runs (`agents.providers.<id>.command`, or without one that of the
// configured provider it extends) is `<program> --wrap ...`, as setup writes it. One in Paseo's old command form
// (`{ mode: "replace", argv }`) always counts as having the tools on: Paseo drops its `paseoTools` when it reads it.
//
// With a guard, it also checks that box mode runs only Claude and Codex (BM33, providers.mjs `unguardedProvider`): no
// other provider on, whether config.json names it or Paseo turns it on by itself, and claude and codex on only with the
// guard as their command's first word. A missing config.json leaves every provider of Paseo on.
//
// Usage: node paseo-tools.mjs <config.json> [<guard>]. Exits 0 when each provider behind the wrap has
// `paseoTools.enabled` false (a missing config.json has none), 1 printing the first other provider's id, 3 printing
// the first provider on that box mode may not run (each id in JSON quotes unless of letters, digits and `. _ -` only),
// 2 with one line on stderr when the file cannot be read (a link or no plain file) or is no JSON object.
import { constants, fstatSync, openSync, readFileSync } from "node:fs";
import { fitsOverride, unguardedProvider } from "./providers.mjs";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const [path, guard] = process.argv.slice(2);
/** An id as the starter's one sentence names it: a key the daemon wrote, so only a plain one is named as it is. */
const named = (id) => (/^[A-Za-z0-9._-]+$/.test(id) ? id : JSON.stringify(id));
if (!path) {
  process.stderr.write("usage: paseo-tools.mjs <config.json> [<guard>]\n");
  process.exit(2);
}
// The starter runs this as root of the namespace, and the boxes' user owns PASEO_HOME: no link is followed and only a
// plain file is read (a pipe would hold the start).
let config;
try {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  if (!fstatSync(fd).isFile()) throw new Error("no plain file");
  config = JSON.parse(readFileSync(fd, "utf8"));
} catch (error) {
  if (error?.code === "ENOENT") {
    const id = guard === undefined ? undefined : unguardedProvider({}, guard);
    if (id === undefined) process.exit(0);
    process.stdout.write(`${named(id)}\n`);
    process.exit(3);
  }
  process.stderr.write(`paseo-tools.mjs cannot read ${path} as JSON\n`);
  process.exit(2);
}
if (!isObject(config)) {
  process.stderr.write(`paseo-tools.mjs: ${path} is no JSON object\n`);
  process.exit(2);
}
const providers = isObject(config.agents) && isObject(config.agents.providers) ? config.agents.providers : {};

/** A provider's own command as Paseo reads it: an argv array, or the old form `{ mode: "replace", argv }`. */
function ownCommand(provider) {
  if (Array.isArray(provider.command)) return { argv: provider.command, old: false };
  if (isObject(provider.command) && Array.isArray(provider.command.argv))
    return { argv: provider.command.argv, old: true };
  return undefined;
}

/** The command a provider runs: its own, else that of the configured provider it extends (Paseo's
 * `mergeRuntimeSettings`, `override?.command ?? base?.command`), followed once around a loop at most. */
function commandOf(id, seen = new Set()) {
  const provider = providers[id];
  if (!isObject(provider) || seen.has(id)) return undefined;
  seen.add(id);
  const own = ownCommand(provider);
  if (own) return own;
  if (typeof provider.extends !== "string" || !Object.hasOwn(providers, provider.extends)) return undefined;
  const base = commandOf(provider.extends, seen);
  return base && { argv: base.argv, old: false };
}

for (const [id, provider] of Object.entries(providers)) {
  // A provider turned off Paseo never starts (an entry it takes as it stands keeps `enabled`), as setup leaves one.
  if (fitsOverride(provider) && provider.enabled === false) continue;
  const command = commandOf(id);
  if (!command || command.argv[1] !== "--wrap") continue;
  // Paseo keeps only `command` and `env` of an entry in the old form: its `paseoTools` never reach the policy.
  if (!command.old && isObject(provider.paseoTools) && provider.paseoTools.enabled === false) continue;
  process.stdout.write(`${named(id)}\n`);
  process.exit(1);
}

// After the agent tools, so a provider behind the wrap with them on is named for them first.
if (guard !== undefined) {
  const id = unguardedProvider(providers, guard);
  if (id !== undefined) {
    process.stdout.write(`${named(id)}\n`);
    process.exit(3);
  }
}
