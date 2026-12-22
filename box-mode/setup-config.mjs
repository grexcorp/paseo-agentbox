// The part of box mode's setup (box-mode/setup.sh) that changes Paseo's config and the plugin's settings. Called only
// by setup.sh, as the host user, while the daemon is stopped and PASEO_HOME is the host user's. Going back needs no
// part of it: setup.sh's `off` puts back the whole PASEO_HOME it copied before `on` ran this.
//
//   check --home <PASEO_HOME> [--provider <id>]...
//   on    --home <PASEO_HOME> --state <file> --creds <folder> --guard <file> [--provider <id>]...
//
// check: reads what `on` reads (config.json, the settings, each credential file, each provider's command) and changes
// nothing; setup.sh runs it with its other checks, before it changes anything. Prints the folder Paseo makes worktrees
// in (`worktrees.root`, resolved as Paseo does for the daemon in box mode), or nothing when the config sets none.
//
// on: box mode runs only Claude and Codex (BOX_MODE_PROVIDERS in providers.mjs): claude and codex, or those of them
// --provider names, get the guard <file> (no-host-start, its copy in LIB) before the command they run: their own, else
// Paseo's default (`DEFAULT_COMMANDS`). Every other provider is turned off (`enabled: false`, the rest of its entry
// kept): each Paseo brings itself (`PASEO_PROVIDERS`), each config.json names (its own, one that extends another) and
// one of claude and codex --provider leaves out. Paseo runs a provider's command without any plugin hook to list a
// draft agent's slash commands or controls, to read its models and to check its version, and the guard then runs it in
// the neutral box, never on the host (through the plugin's neutral start file, box-mode/no-host-start); behind the
// plugin's hook the own starter takes the guard off and runs the rest in the project's box. A provider that is off Paseo
// never asks; the starter refuses while one is on without the guard (paseo-tools.mjs). A command that starts with the
// guard already stays as it is. Each provider that stays on also loses Paseo's agent tools (`paseoTools.enabled` false
// in config.json: `list_agents`, `send_agent_prompt` and the others reach every agent on the host; the starter refuses
// a provider behind the wrap with them on, paseo-tools.mjs, and the plugin's setup checklist closes every start then)
// and, should they be turned on again, `start_workspace_script` and `create_workspace` (`paseoTools.disabledTools`).
// The credential files the plugin's settings name (client ID, client secret, CA) are copied into <creds> (mode 0600),
// which lies in PASEO_HOME, and the settings name the copies: the daemon, as the boxes' user, cannot read the host
// user's files. A file in PASEO_HOME already (as those the plugin stores itself) stays where it is. A provider named
// twice counts once; one other than claude and codex is refused.
// The credential copies go into <state>, a file of the host user's outside PASEO_HOME. With <state> there already it
// changes nothing.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { BOX_MODE_PROVIDERS, PASEO_PROVIDERS, fitsOverride } from "./providers.mjs";

const TOOLS = ["start_workspace_script", "create_workspace"];
/**
 * The command Paseo 0.21.6 runs for claude and codex when the config names none (`defaultBinary` of its provider in
 * `@getpaseo/server`); setup puts the guard before it.
 */
const DEFAULT_COMMANDS = { claude: ["claude"], codex: ["codex"] };
const CREDENTIAL_KEYS = ["clientIdFile", "clientSecretFile", "caFile"];
/** The plugin's settings document (Paseo's PluginSettingsStore: plugin-settings/<plugin id>/<settings id>.json). */
const SETTINGS = join("plugin-settings", "agentbox", "vault.json");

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
    if (flag === "--provider") {
      if (!BOX_MODE_PROVIDERS.includes(value))
        refuse(`box mode runs only the providers ${BOX_MODE_PROVIDERS.join(" and ")}, not ${value}`);
      given.providers.push(value);
    } else if (["--home", "--state", "--creds", "--guard"].includes(flag)) given[flag.slice(2)] = value;
    else refuse(`setup-config.mjs does not know ${flag}`);
  }
  const needs = { check: ["home"], on: ["home", "state", "creds", "guard"] }[how];
  for (const needed of needs) {
    if (!given[needed]) refuse(`setup-config.mjs needs --${needed}`);
  }
  given.providers = given.providers.length === 0 ? [...BOX_MODE_PROVIDERS] : [...new Set(given.providers)];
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

/**
 * The command claude or codex runs as Paseo reads the config (`agents.providers`): its own (an argv array, or the old
 * form `{ mode: "replace", argv }`, which setup writes as an array), else Paseo's default, without a command and for
 * the old forms `{ mode: "default" }` and `{ mode: "append" }` (Paseo's `migrateProviderSettings` keeps no command of
 * either). Undefined for any other form, which `read` refuses: put before Paseo's default, the command would be lost.
 */
function commandOf(providers, id) {
  const provider = isObject(providers[id]) ? providers[id] : undefined;
  if (provider === undefined || !Object.hasOwn(provider, "command")) return DEFAULT_COMMANDS[id];
  const { command } = provider;
  if (Array.isArray(command)) return command;
  if (!isObject(command)) return undefined;
  if (command.mode === "replace") return Array.isArray(command.argv) ? command.argv : undefined;
  if (command.mode === "default" || command.mode === "append") return DEFAULT_COMMANDS[id];
  return undefined;
}

/**
 * What `on` reads: the config, the settings, each credential file outside PASEO_HOME and each provider's command,
 * refused before any change.
 */
function read(given) {
  const configPath = join(given.home, "config.json");
  const settingsPath = join(given.home, SETTINGS);
  const config = readObject(configPath, {});
  const providers = isObject(config.agents) && isObject(config.agents.providers) ? config.agents.providers : {};
  const commands = {};
  for (const id of given.providers) {
    const command = commandOf(providers, id);
    if (command === undefined || command.length === 0 || command.some((word) => typeof word !== "string"))
      refuse(
        `the provider ${id} names a command setup cannot read; set agents.providers.${id}.command in Paseo's config to a list of words`,
      );
    // The entry as `on` writes it must be of the form Paseo takes, else Paseo drops it and runs its default command.
    if (!fitsOverride({ ...(isObject(providers[id]) ? providers[id] : {}), command }))
      refuse(
        `the entry of the provider ${id} in Paseo's config is not of the form Paseo reads; fix agents.providers.${id}`,
      );
    commands[id] = command;
  }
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
  return { configPath, settingsPath, config, settings, values, copies, commands };
}

function on(given) {
  if (existsSync(given.state)) return;
  const { configPath, settingsPath, config, settings, values, copies, commands } = read(given);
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
    const command = commands[id][0] === given.guard ? commands[id] : [given.guard, ...commands[id]];
    config.agents.providers[id] = { ...provider, command, paseoTools: tools };
  }
  // Every other provider off: those Paseo brings, those config.json names, and one of claude and codex not named.
  for (const id of new Set([...PASEO_PROVIDERS, ...Object.keys(config.agents.providers)])) {
    if (given.providers.includes(id)) continue;
    const provider = Object.hasOwn(config.agents.providers, id) ? config.agents.providers[id] : undefined;
    // Paseo keeps `enabled` only of an entry of the form it takes (providers.mjs, `fitsOverride`); one of another form
    // keeps only that switch (`off` puts back the whole PASEO_HOME).
    const off = { ...(isObject(provider) ? provider : {}), enabled: false };
    config.agents.providers[id] = fitsOverride(off) ? off : { enabled: false };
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
