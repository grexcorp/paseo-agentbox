// Checks, before the daemon starts in box mode, that every provider behind the wrap has Paseo's agent tools off.
// Called only by paseo-daemon-ns.sh, as root of the user namespace. Paseo's tools (`list_agents`,
// `get_agent_activity`, `send_agent_prompt` and the others) reach every agent on the host, and Paseo hands them to an
// agent unless its provider's `paseoTools.enabled` is false (Paseo 0.21.6, `agent/paseo-tool-policy.js`): an agent in a
// box would read other projects' chats and prompt their agents. Box mode's setup sets it (setup-config.mjs).
// A provider is behind the wrap when the command it runs (shared/paseo-config.mjs, `providerCommand`: its own, else
// Paseo's default or that of the provider it extends) starts with box mode's guard <guard>, as setup writes it
// (`withGuard`). One in Paseo's old command form (`{ mode: "replace", argv }`) always counts as having the tools on:
// Paseo drops its `paseoTools` when it reads it. How config.json is read is Paseo's config reader's
// (shared/paseo-config.mjs, from LIB's copy); this file only opens it safely and answers with its exit codes.
//
// It also checks that box mode runs only Claude and Codex (BM33, providers.mjs `unguardedProvider`): no
// other provider on, whether config.json names it or Paseo turns it on by itself, and claude and codex on only with the
// guard as their command's first word. A missing config.json leaves every provider of Paseo on.
//
// Usage: node paseo-tools.mjs <config.json> <guard>. Exits 0 when each provider behind the wrap has
// `paseoTools.enabled` false (a missing config.json has none), 1 printing the first other provider's id, 3 printing
// the first provider on that box mode may not run (each id in JSON quotes unless of letters, digits and `. _ -` only),
// 2 with one line on stderr when the file cannot be read (a link or no plain file) or is no JSON object.
import { constants, fstatSync, openSync, readFileSync } from "node:fs";
import {
  hasGuard,
  parseConfig,
  providerCommand,
  providerEntries,
  providerOff,
  providerToolsOff,
} from "../shared/paseo-config.mjs";
import { unguardedProvider } from "./providers.mjs";

const [path, guard] = process.argv.slice(2);
/** An id as the starter's one sentence names it: a key the daemon wrote, so only a plain one is named as it is. */
const named = (id) => (/^[A-Za-z0-9._-]+$/.test(id) ? id : JSON.stringify(id));
if (!path || !guard) {
  process.stderr.write("usage: paseo-tools.mjs <config.json> <guard>\n");
  process.exit(2);
}
// The starter runs this as root of the namespace, and the boxes' user owns PASEO_HOME: no link is followed and only a
// plain file is read (a pipe would hold the start).
let config;
try {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  if (!fstatSync(fd).isFile()) throw new Error("no plain file");
  config = parseConfig(readFileSync(fd, "utf8"));
} catch (error) {
  if (error?.code === "ENOENT") {
    const id = unguardedProvider({}, guard);
    if (id === undefined) process.exit(0);
    process.stdout.write(`${named(id)}\n`);
    process.exit(3);
  }
  process.stderr.write(`paseo-tools.mjs cannot read ${path} as JSON\n`);
  process.exit(2);
}
if (config === null) {
  process.stderr.write(`paseo-tools.mjs: ${path} is no JSON object\n`);
  process.exit(2);
}
const providers = providerEntries(config);

for (const [id, entry] of Object.entries(providers)) {
  // A provider turned off Paseo never starts (an entry it takes as it stands keeps `enabled`), as setup leaves one.
  if (providerOff(entry)) continue;
  if (!hasGuard(providerCommand(providers, id)?.argv, guard)) continue;
  // Paseo keeps only `command` and `env` of an entry in the old form: its `paseoTools` never reach the policy.
  if (providerToolsOff(entry)) continue;
  process.stdout.write(`${named(id)}\n`);
  process.exit(1);
}

// After the agent tools, so a provider behind the wrap with them on is named for them first.
const id = unguardedProvider(providers, guard);
if (id !== undefined) {
  process.stdout.write(`${named(id)}\n`);
  process.exit(3);
}
