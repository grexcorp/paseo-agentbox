// The part of box mode's setup (box-mode/setup.sh) that changes Paseo's config and the plugin's settings, and puts
// them back. Called only by setup.sh, as the host user, while the daemon is stopped and PASEO_HOME is the host user's.
//
//   check --home <PASEO_HOME>
//   on    --home <PASEO_HOME> --state <file> --box-entry <program> --creds <folder> [--provider <id>]...
//   off   --home <PASEO_HOME> --state <file>
//
// check: reads what `on` reads (config.json, the settings, each credential file) and changes nothing; setup.sh runs it
// with its other checks, before it changes anything.
//
// on: each provider's command (`agents.providers.<id>.command` in config.json; claude and codex unless --provider
// names others) becomes the way into the box, `<box entry> --wrap -- <the command before, or the id>`, and its agents
// lose Paseo's agent tools (`paseoTools.enabled` false: `list_agents`, `send_agent_prompt` and the others reach every
// agent on the host; the starter refuses a provider behind the wrap with them on, paseo-tools.mjs) and, should they be
// turned on again, `start_workspace_script` and `create_workspace` (`paseoTools.disabledTools`). The credential files
// the plugin's settings name (client ID, client secret, CA) are copied into <creds> (mode 0600), which lies in
// PASEO_HOME, and the settings name the copies: the daemon, as the boxes' user, cannot read the host user's files. A
// file in PASEO_HOME already (as those the plugin stores itself) stays where it is. A provider named twice counts once.
// What it changed and the values before go into <state>, a file of the host user's outside PASEO_HOME. With <state>
// there already it changes nothing.
// off: puts back each value whose key still holds what `on` set (a value changed since stays), removes the copies and
// <state>. Without <state> it changes nothing.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  if (how !== "on" && how !== "off" && how !== "check") refuse("setup-config.mjs needs check, on or off");
  const given = { how, providers: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) refuse(`${flag} needs a value`);
    if (flag === "--provider") given.providers.push(value);
    else if (["--home", "--state", "--box-entry", "--creds"].includes(flag)) given[flag.slice(2)] = value;
    else refuse(`setup-config.mjs does not know ${flag}`);
  }
  const needs = { check: ["home"], on: ["home", "state", "box-entry", "creds"], off: ["home", "state"] }[how];
  for (const needed of needs) {
    if (!given[needed]) refuse(`setup-config.mjs needs --${needed}`);
  }
  given.providers = given.providers.length === 0 ? ["claude", "codex"] : [...new Set(given.providers)];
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

/** Writes `value` to `path` whole or not at all (a stop in between leaves the old file), with the old file's mode. */
function writeJson(path, value) {
  const next = `${path}.box-mode-setup`;
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  writeFileSync(next, `${JSON.stringify(value, null, 2)}\n`, { mode });
  chmodSync(next, mode);
  renameSync(next, path);
}

/** A key's value before, as the state keeps it: `had` false when the key was not there. */
const was = (object, key) => (isObject(object) && key in object ? { had: true, value: object[key] } : { had: false });

/** What `on` reads: the config, the settings and each credential file outside PASEO_HOME, refused before any change. */
function read(given) {
  const configPath = join(given.home, "config.json");
  const settingsPath = join(given.home, SETTINGS);
  const config = readObject(configPath, {});
  const settings = readObject(settingsPath, undefined);
  const values = settings && isObject(settings.values) ? settings.values : undefined;
  const copies = [];
  for (const key of CREDENTIAL_KEYS) {
    const path = values?.[key];
    if (typeof path !== "string" || path === "" || path.startsWith(`${given.home}/`)) continue;
    let text;
    try {
      text = readFileSync(path);
    } catch {
      refuse(`cannot read the credential file ${path}`);
    }
    copies.push({ key, old: path, name: `${key}-${basename(path)}`, text });
  }
  return { configPath, settingsPath, config, settings, values, copies };
}

function on(given) {
  if (existsSync(given.state)) return;
  const { configPath, settingsPath, config, settings, values, copies } = read(given);
  for (const copy of copies) copy.copy = join(given.creds, copy.name);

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
      enabled: was(tools, "enabled"),
      set: {
        command,
        disabledTools: [...disabled, ...TOOLS.filter((tool) => !disabled.includes(tool))],
        enabled: false,
      },
    };
    tools.disabledTools = state.providers[id].set.disabledTools;
    tools.enabled = false;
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
    }
    // A state an older `on` wrote holds no `enabled`: it did not set it.
    if (isObject(tools) && saved.enabled && tools.enabled === saved.set.enabled) {
      if (saved.enabled.had) tools.enabled = saved.enabled.value;
      else delete tools.enabled;
    }
    if (isObject(tools) && !saved.hadPaseoTools && Object.keys(tools).length === 0) delete provider.paseoTools;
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
if (given.how === "check") read(given);
else if (given.how === "on") on(given);
else off(given);
