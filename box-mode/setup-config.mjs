// The part of box mode's setup (box-mode/setup.sh) that changes Paseo's config and the plugin's settings, and puts
// them back. Called only by setup.sh, as the host user, while the daemon is stopped and PASEO_HOME is the host user's.
//
//   check --home <PASEO_HOME>
//   on    --home <PASEO_HOME> --state <file> --keep <folder> --box-entry <program> --creds <folder> [--provider <id>]...
//   off   --home <PASEO_HOME> --state <file> --keep <folder> [--handed]
//
// check: reads what `on` reads (config.json, the settings, each credential file) and changes nothing; setup.sh runs it
// with its other checks, before it changes anything.
//
// on: first copies config.json, plugin-settings/ and schedules/ as they are into <keep>, a folder of the host user's
// outside PASEO_HOME. Then each provider's command (`agents.providers.<id>.command` in config.json; claude and codex
// unless --provider names others) becomes the way into the box, `<box entry> --wrap -- <the command before, or the id>`, and its agents
// lose Paseo's agent tools (`paseoTools.enabled` false: `list_agents`, `send_agent_prompt` and the others reach every
// agent on the host; the starter refuses a provider behind the wrap with them on, paseo-tools.mjs) and, should they be
// turned on again, `start_workspace_script` and `create_workspace` (`paseoTools.disabledTools`). The credential files
// the plugin's settings name (client ID, client secret, CA) are copied into <creds> (mode 0600), which lies in
// PASEO_HOME, and the settings name the copies: the daemon, as the boxes' user, cannot read the host user's files. A
// file in PASEO_HOME already (as those the plugin stores itself) stays where it is. A provider named twice counts once.
// The credential copies go into <state>, a file of the host user's outside PASEO_HOME. With <state> there already it
// changes nothing.
// off: puts config.json, plugin-settings/ and schedules/ back whole from <keep> (what changed since is lost), removes
// the credential copies, <keep> and <state>. With --handed (PASEO_HOME was the boxes' user's, who may have written
// anything there, docs/setup.md, "Box mode: set up and back") it first moves those three and plugins/ aside into a new
// folder in PASEO_HOME, whose path it prints, and drops from the config put back each plugin whose folder lies in
// PASEO_HOME: the daemon after it then runs nothing the boxes' user wrote. Without <state> it changes nothing.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const TOOLS = ["start_workspace_script", "create_workspace"];
const CREDENTIAL_KEYS = ["clientIdFile", "clientSecretFile", "caFile"];
/** The plugin's settings document (Paseo's PluginSettingsStore: plugin-settings/<plugin id>/<settings id>.json). */
const SETTINGS = join("plugin-settings", "agent-vault", "agent-vault.json");
/** What `on` keeps a copy of and `off` puts back whole: the config, every plugin's settings and Paseo's schedules. */
const KEPT = ["config.json", "plugin-settings", "schedules"];

function refuse(sentence) {
  process.stderr.write(`Box mode setup: ${sentence}; nothing was changed.\n`);
  process.exit(78);
}

function parse(argv) {
  const [how, ...rest] = argv;
  if (how !== "on" && how !== "off" && how !== "check") refuse("setup-config.mjs needs check, on or off");
  const given = { how, providers: [], handed: false };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (flag === "--handed" && how === "off") {
      given.handed = true;
      i -= 1;
      continue;
    }
    if (value === undefined) refuse(`${flag} needs a value`);
    if (flag === "--provider") given.providers.push(value);
    else if (["--home", "--state", "--keep", "--box-entry", "--creds"].includes(flag)) given[flag.slice(2)] = value;
    else refuse(`setup-config.mjs does not know ${flag}`);
  }
  const needs = {
    check: ["home"],
    on: ["home", "state", "keep", "box-entry", "creds"],
    off: ["home", "state", "keep"],
  }[how];
  for (const needed of needs) {
    if (!given[needed]) refuse(`setup-config.mjs needs --${needed}`);
  }
  given.providers = given.providers.length === 0 ? ["claude", "codex"] : [...new Set(given.providers)];
  return given;
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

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

/** Copies what `off` puts back into <keep>, whole or not at all, before `on` changes anything. */
function keep(given) {
  const next = `${given.keep}.new`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true, mode: 0o700 });
  for (const name of KEPT) {
    const from = join(given.home, name);
    if (existsSync(from)) cpSync(from, join(next, name), { recursive: true, verbatimSymlinks: true });
  }
  rmSync(given.keep, { recursive: true, force: true });
  renameSync(next, given.keep);
}

function on(given) {
  if (existsSync(given.state)) return;
  const { configPath, settingsPath, config, settings, values, copies } = read(given);
  keep(given);
  for (const copy of copies) copy.copy = join(given.creds, copy.name);

  // What `off` needs besides <keep>: the credential copies to remove.
  const state = { credentials: [] };
  if (!isObject(config.agents)) config.agents = {};
  if (!isObject(config.agents.providers)) config.agents.providers = {};
  for (const id of given.providers) {
    const provider = isObject(config.agents.providers[id]) ? config.agents.providers[id] : {};
    const before = Array.isArray(provider.command) && provider.command.length > 0 ? provider.command : [id];
    const command = before[0] === given["box-entry"] ? before : [given["box-entry"], "--wrap", "--", ...before];
    const tools = isObject(provider.paseoTools) ? { ...provider.paseoTools } : {};
    const disabled = Array.isArray(tools.disabledTools) ? tools.disabledTools : [];
    tools.disabledTools = [...disabled, ...TOOLS.filter((tool) => !disabled.includes(tool))];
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
  // <keep> and the state first: a stop after them leaves what `off` can put back.
  writeJson(given.state, state);
  writeJson(configPath, config);
  if (copies.length > 0) writeJson(settingsPath, settings);
}

/** Gives the host user, the owner now, the right to change `path` (the boxes' user may have closed it). */
function open(path) {
  chmodSync(path, (statSync(path).mode & 0o7777) | 0o700);
}

/**
 * Moves config.json, plugin-settings/, schedules/ and plugins/ out of PASEO_HOME into a new folder there, and returns
 * its path. A link among them is moved as the link.
 */
function moveAside(home) {
  open(home);
  const aside = mkdtempSync(join(home, "box-mode-left-"));
  for (const name of [...KEPT, "plugins"]) {
    const path = join(home, name);
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      continue;
    }
    // Moving a folder to another parent changes its `..`, which needs the right to write it.
    if (stat.isDirectory()) open(path);
    renameSync(path, join(aside, name));
  }
  return aside;
}

/** Drops from the config (the host user's copy) each plugin whose folder lies in PASEO_HOME. */
function dropPluginsInHome(home) {
  const configPath = join(home, "config.json");
  const config = readObject(configPath, undefined);
  if (!config || !isObject(config.plugins)) return;
  const inHome = (path) => typeof path === "string" && `${resolve(home, path)}/`.startsWith(`${home}/`);
  const dropped = Object.keys(config.plugins).filter((id) => inHome(config.plugins[id]?.path));
  if (dropped.length === 0) return;
  for (const id of dropped) delete config.plugins[id];
  writeJson(configPath, config);
}

function off(given) {
  if (!existsSync(given.state)) return;
  const state = readObject(given.state, {});
  if (existsSync(given.keep)) {
    if (given.handed) process.stdout.write(`${moveAside(given.home)}\n`);
    for (const name of KEPT) {
      const path = join(given.home, name);
      rmSync(path, { recursive: true, force: true });
      const kept = join(given.keep, name);
      if (existsSync(kept)) cpSync(kept, path, { recursive: true, verbatimSymlinks: true });
    }
    if (given.handed) dropPluginsInHome(given.home);
  }
  const credentials = state.credentials ?? [];
  if (credentials.length > 0) rmSync(dirname(credentials[0].copy), { recursive: true, force: true });
  rmSync(given.keep, { recursive: true, force: true });
  rmSync(given.state, { force: true });
}

const given = parse(process.argv.slice(2));
if (given.how === "check") read(given);
else if (given.how === "on") on(given);
else off(given);
