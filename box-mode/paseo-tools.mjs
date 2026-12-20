// Checks, before the daemon starts in box mode, that every provider behind the wrap has Paseo's agent tools off.
// Called only by paseo-daemon-ns.sh, as root of the user namespace. Paseo's tools (`list_agents`,
// `get_agent_activity`, `send_agent_prompt` and the others) reach every agent on the host, and Paseo hands them to an
// agent unless its provider's `paseoTools.enabled` is false (Paseo 0.21.6, `agent/paseo-tool-policy.js`): an agent in a
// box would read other projects' chats and prompt their agents. Box mode's setup sets it (setup-config.mjs).
// A provider is behind the wrap when its command (`agents.providers.<id>.command`) is `<program> --wrap ...`, as setup
// writes it.
//
// Usage: node paseo-tools.mjs <config.json>. Exits 0 when each provider behind the wrap has `paseoTools.enabled`
// false (a missing config.json has none), 1 printing the first other provider's id (in JSON quotes unless of letters,
// digits and `. _ -` only), 2 with one line on stderr when the
// file cannot be read (a link or no plain file) or is no JSON object.
import { constants, fstatSync, openSync, readFileSync } from "node:fs";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const [path] = process.argv.slice(2);
if (!path) {
  process.stderr.write("usage: paseo-tools.mjs <config.json>\n");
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
  if (error?.code === "ENOENT") process.exit(0);
  process.stderr.write(`paseo-tools.mjs cannot read ${path} as JSON\n`);
  process.exit(2);
}
if (!isObject(config)) {
  process.stderr.write(`paseo-tools.mjs: ${path} is no JSON object\n`);
  process.exit(2);
}
const providers = isObject(config.agents) && isObject(config.agents.providers) ? config.agents.providers : {};
for (const [id, provider] of Object.entries(providers)) {
  if (!isObject(provider) || !Array.isArray(provider.command) || provider.command[1] !== "--wrap") continue;
  if (isObject(provider.paseoTools) && provider.paseoTools.enabled === false) continue;
  // The id goes into the starter's one sentence: a key the daemon wrote, so only a plain one is named as it is.
  process.stdout.write(`${/^[A-Za-z0-9._-]+$/.test(id) ? id : JSON.stringify(id)}\n`);
  process.exit(1);
}
