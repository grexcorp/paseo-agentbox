// The part of box mode's setup (box-mode/setup.sh) that changes Paseo's config and the plugin's settings, and puts
// them back. Called only by setup.sh, as the host user, while the daemon is stopped and PASEO_HOME is the host user's.
//
//   on  --home <PASEO_HOME> --state <file> --box-entry <program> --creds <folder> [--provider <id>]...
//   off --home <PASEO_HOME> --state <file>
//
// on: each provider's command (`agents.providers.<id>.command` in config.json; claude and codex unless --provider
// names others) becomes the way into the box, `<box entry> --wrap -- <the command before, or the id>`, and its agents
// lose Paseo's tools `start_workspace_script` and `create_workspace` (`paseoTools.disabledTools`). The credential files
// the plugin's settings name (client ID, client secret, CA) are copied into <creds> (mode 0600), which lies in
// PASEO_HOME, and the settings name the copies: the daemon, as the boxes' user, cannot read the host user's files.
// What it changed and the values before go into <state>, a file of the host user's outside PASEO_HOME. With <state>
// there already it changes nothing.
// off: puts back each value whose key still holds what `on` set (a value changed since stays), removes the copies and
// <state>. Without <state> it changes nothing.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const TOOLS = ["start_workspace_script", "create_workspace"];
const CREDENTIAL_KEYS = ["clientIdFile", "clientSecretFile", "caFile"];
/** The plugin's settings document (Paseo's PluginSettingsStore: plugin-settings/<plugin id>/<settings id>.json). */
const SETTINGS = join("plugin-settings", "agent-vault", "agent-vault.json");

function refuse(sentence) {
  process.stderr.write(`Box mode setup: ${sentence}; nothing was changed.\n`);
  process.exit(78);
}

function parse(argv) {
  const [how, ...rest] = argv;
  if (how !== "on" && how !== "off") refuse("setup-config.mjs needs on or off");
  const given = { how, providers: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) refuse(`${flag} needs a value`);
    if (flag === "--provider") given.providers.push(value);
    else if (["--home", "--state", "--box-entry", "--creds"].includes(flag)) given[flag.slice(2)] = value;
    else refuse(`setup-config.mjs does not know ${flag}`);
  }
  for (const needed of how === "on" ? ["home", "state", "box-entry", "creds"] : ["home", "state"]) {
    if (!given[needed]) refuse(`setup-config.mjs needs --${needed}`);
  }
  if (given.providers.length === 0) given.providers = ["claude", "codex"];
  return given;
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function readObject(path, missing) {
  if (!existsSync(path)) return missing;
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    refuse(`${path} is no JSON object`);
  }
  if (!isObject(value)) refuse(`${path} is no JSON object`);
  return value;
}

/** Writes `value` to `path` whole or not at all: a stop in between leaves the old file. */
function writeJson(path, value) {
  const next = `${path}.box-mode-setup`;
  writeFileSync(next, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, path);
}

/** A key's value before, as the state keeps it: `had` false when the key was not there. */
const was = (object, key) => (isObject(object) && key in object ? { had: true, value: object[key] } : { had: false });

function on(given) {
  if (existsSync(given.state)) return;
  const configPath = join(given.home, "config.json");
  const settingsPath = join(given.home, SETTINGS);
  const config = readObject(configPath, {});
  const settings = readObject(settingsPath, undefined);
  const values = settings && isObject(settings.values) ? settings.values : undefined;
  // Every credential file is read before anything changes.
  const copies = [];
  for (const key of CREDENTIAL_KEYS) {
    const path = values?.[key];
    if (typeof path !== "string" || path === "") continue;
    let text;
    try {
      text = readFileSync(path);
    } catch {
      refuse(`cannot read the credential file ${path}`);
    }
    copies.push({ key, old: path, copy: join(given.creds, `${key}-${basename(path)}`), text });
  }

  const state = { providers: {}, credentials: [], hadAgents: "agents" in config, hadProviders: false };
  if (!isObject(config.agents)) config.agents = {};
  state.hadProviders = "providers" in config.agents;
  if (!isObject(config.agents.providers)) config.agents.providers = {};
  for (const id of given.providers) {
    const had = id in config.agents.providers;
    const provider = isObject(config.agents.providers[id]) ? config.agents.providers[id] : {};
    const before = Array.isArray(provider.command) && provider.command.length > 0 ? provider.command : [id];
    const command = before[0] === given["box-entry"] ? before : [given["box-entry"], "--wrap", "--", ...before];
    const tools = isObject(provider.paseoTools) ? provider.paseoTools : {};
    const disabled = Array.isArray(tools.disabledTools) ? tools.disabledTools : [];
    state.providers[id] = {
      had,
      command: was(provider, "command"),
      hadPaseoTools: "paseoTools" in provider,
      disabledTools: was(tools, "disabledTools"),
      set: { command, disabledTools: [...disabled, ...TOOLS.filter((tool) => !disabled.includes(tool))] },
    };
    tools.disabledTools = state.providers[id].set.disabledTools;
    config.agents.providers[id] = { ...provider, command, paseoTools: tools };
  }

  if (copies.length > 0) {
    mkdirSync(given.creds, { recursive: true, mode: 0o700 });
    for (const { key, old, copy, text } of copies) {
      writeFileSync(copy, text, { mode: 0o600 });
      chmodSync(copy, 0o600);
      values[key] = copy;
      state.credentials.push({ key, old, copy });
    }
  }
  // The state first: a stop after it leaves what `off` can put back.
  writeJson(given.state, state);
  writeJson(configPath, config);
  if (copies.length > 0) writeJson(settingsPath, settings);
}

function off(given) {
  if (!existsSync(given.state)) return;
  const state = readObject(given.state, {});
  const configPath = join(given.home, "config.json");
  const settingsPath = join(given.home, SETTINGS);
  const config = readObject(configPath, {});
  const providers = config.agents?.providers;
  for (const [id, saved] of Object.entries(state.providers ?? {})) {
    const provider = providers?.[id];
    if (!isObject(provider)) continue;
    if (same(provider.command, saved.set.command)) {
      if (saved.command.had) provider.command = saved.command.value;
      else delete provider.command;
    }
    const tools = provider.paseoTools;
    if (isObject(tools) && same(tools.disabledTools, saved.set.disabledTools)) {
      if (saved.disabledTools.had) tools.disabledTools = saved.disabledTools.value;
      else delete tools.disabledTools;
      if (!saved.hadPaseoTools && Object.keys(tools).length === 0) delete provider.paseoTools;
    }
    if (!saved.had && Object.keys(provider).length === 0) delete providers[id];
  }
  if (isObject(providers) && !state.hadProviders && Object.keys(providers).length === 0) delete config.agents.providers;
  if (isObject(config.agents) && !state.hadAgents && Object.keys(config.agents).length === 0) delete config.agents;
  writeJson(configPath, config);

  const credentials = state.credentials ?? [];
  if (credentials.length > 0) {
    const settings = readObject(settingsPath, undefined);
    if (settings && isObject(settings.values)) {
      for (const { key, old, copy } of credentials) if (settings.values[key] === copy) settings.values[key] = old;
      writeJson(settingsPath, settings);
    }
    for (const { copy } of credentials) rmSync(copy, { force: true });
  }
  if (credentials.length > 0) rmSync(dirname(credentials[0].copy), { recursive: true, force: true });
  rmSync(given.state, { force: true });
}

const given = parse(process.argv.slice(2));
if (given.how === "on") on(given);
else off(given);
