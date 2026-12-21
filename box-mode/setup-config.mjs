// The part of box mode's setup (box-mode/setup.sh) that changes Paseo's config and the plugin's settings. Called only
// by setup.sh, as the host user, while the daemon is stopped and PASEO_HOME is the host user's. Going back needs no
// part of it: setup.sh's `off` puts back the whole PASEO_HOME it copied before `on` ran this.
//
//   check --home <PASEO_HOME>
//   on    --home <PASEO_HOME> --state <file> [--box-entry <program>] --creds <folder> [--provider <id>]...
//
// check: reads what `on` reads (config.json, the settings, each credential file) and changes nothing; setup.sh runs it
// with its other checks, before it changes anything. Prints the folder Paseo makes worktrees in (`worktrees.root`,
// resolved as Paseo does for the daemon in box mode), or nothing when the config sets none.
//
// on: with --box-entry each provider's command (`agents.providers.<id>.command` in config.json; claude and codex unless
// --provider names others) becomes the way into the box, `<box entry> --wrap -- <the command before, or the id>`;
// without it (built-in boxes, behind the plugin's own starter, which wraps every start itself) the command stays as it
// is. Either way its agents lose Paseo's agent tools (`paseoTools.enabled` false: `list_agents`, `send_agent_prompt`
// and the others reach every agent on the host; the starter refuses a provider behind the wrap with them on,
// paseo-tools.mjs, and without a wrap the plugin's setup checklist closes every start then) and, should they be turned
// on again, `start_workspace_script` and `create_workspace` (`paseoTools.disabledTools`). The credential files the
// plugin's settings name (client ID, client secret, CA) are copied into <creds> (mode 0600), which lies in
// PASEO_HOME, and the settings name the copies: the daemon, as the boxes' user, cannot read the host user's files. A
// file in PASEO_HOME already (as those the plugin stores itself) stays where it is. A provider named twice counts once.
// The credential copies go into <state>, a file of the host user's outside PASEO_HOME. With <state> there already it
// changes nothing.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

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
  if (how !== "on" && how !== "check") refuse("setup-config.mjs needs check or on");
  const given = { how, providers: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) refuse(`${flag} needs a value`);
    if (flag === "--provider") given.providers.push(value);
    else if (["--home", "--state", "--box-entry", "--creds"].includes(flag)) given[flag.slice(2)] = value;
    else refuse(`setup-config.mjs does not know ${flag}`);
  }
  const needs = { check: ["home"], on: ["home", "state", "creds"] }[how];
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

function on(given) {
  if (existsSync(given.state)) return;
  const { configPath, settingsPath, config, settings, values, copies } = read(given);
  for (const copy of copies) copy.copy = join(given.creds, copy.name);

  // What it copied: the mark that `on` ran.
  const state = { credentials: [] };
  if (!isObject(config.agents)) config.agents = {};
  if (!isObject(config.agents.providers)) config.agents.providers = {};
  for (const id of given.providers) {
    const provider = isObject(config.agents.providers[id]) ? config.agents.providers[id] : {};
    const tools = isObject(provider.paseoTools) ? { ...provider.paseoTools } : {};
    const disabled = Array.isArray(tools.disabledTools) ? tools.disabledTools : [];
    tools.disabledTools = [...disabled, ...TOOLS.filter((tool) => !disabled.includes(tool))];
    tools.enabled = false;
    config.agents.providers[id] = { ...provider, paseoTools: tools };
    const entry = given["box-entry"];
    if (entry !== undefined) {
      const before = Array.isArray(provider.command) && provider.command.length > 0 ? provider.command : [id];
      config.agents.providers[id].command = before[0] === entry ? before : [entry, "--wrap", "--", ...before];
    }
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
  // The state first: a stop after it leaves no second run to change the config twice.
  writeJson(given.state, state);
  writeJson(configPath, config);
  if (copies.length > 0) writeJson(settingsPath, settings);
}

/**
 * `worktrees.root` as Paseo resolves it (resolveWorktreesRoot in its config.js): trimmed, `~` the daemon's HOME, which
 * is PASEO_HOME in box mode (paseo-daemon.sh), a relative path below PASEO_HOME. Undefined when the config sets none.
 */
function worktreesRoot(config, home) {
  const root =
    isObject(config.worktrees) && typeof config.worktrees.root === "string" ? config.worktrees.root.trim() : "";
  if (root === "") return undefined;
  const expanded = root === "~" ? home : root.startsWith("~/") ? home + root.slice(1) : root;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(home, expanded);
}

const given = parse(process.argv.slice(2));
if (given.how === "check") {
  const root = worktreesRoot(read(given).config, given.home);
  if (root !== undefined) process.stdout.write(`${root}\n`);
} else on(given);
