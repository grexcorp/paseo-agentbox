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
// on: each provider (claude and codex unless --provider names others) gets the guard <file> (no-host-start, its copy in
// LIB) before the command it runs: its own, else that of the configured provider it extends, else Paseo's default
// (`DEFAULT_COMMANDS`; a provider without one is refused). Paseo runs that command without any plugin hook to list a
// draft agent's slash commands or controls, and the guard then runs it in the neutral box, never on the host (through
// the plugin's neutral start file, box-mode/no-host-start); behind the plugin's hook the
// own starter takes the guard off and runs the rest in the project's box. A command that starts with the guard already
// stays as it is. Each provider also loses Paseo's agent tools (`paseoTools.enabled` false in config.json:
// `list_agents`, `send_agent_prompt` and the others reach every agent on the host; the starter refuses a provider
// behind the wrap with them on, paseo-tools.mjs, and the plugin's setup checklist closes every start then) and, should
// they be turned on again, `start_workspace_script` and `create_workspace` (`paseoTools.disabledTools`). The
// credential files the plugin's settings name (client ID, client secret, CA) are copied into <creds> (mode 0600),
// which lies in PASEO_HOME, and the settings name the copies: the daemon, as the boxes' user, cannot read the host
// user's files. A file in PASEO_HOME already (as those the plugin stores itself) stays where it is. A provider named
// twice counts once.
// The credential copies go into <state>, a file of the host user's outside PASEO_HOME. With <state> there already it
// changes nothing.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

const TOOLS = ["start_workspace_script", "create_workspace"];
/**
 * The command Paseo 0.21.6 runs for a built-in provider whose config names none (`defaultBinary` of its provider in
 * `@getpaseo/server`); setup puts the guard before it. Another provider without a command is refused.
 */
const DEFAULT_COMMANDS = { claude: ["claude"], codex: ["codex"], opencode: ["opencode"] };
const KNOWN = Object.keys(DEFAULT_COMMANDS);
/** The ids `DEFAULT_COMMANDS` knows, for the sentence: "a, b and c". */
const KNOWN_DEFAULTS = `${KNOWN.slice(0, -1).join(", ")} and ${KNOWN.at(-1)}`;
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
    if (flag === "--provider") given.providers.push(value);
    else if (["--home", "--state", "--creds", "--guard"].includes(flag)) given[flag.slice(2)] = value;
    else refuse(`setup-config.mjs does not know ${flag}`);
  }
  const needs = { check: ["home"], on: ["home", "state", "creds", "guard"] }[how];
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

/**
 * The command provider `id` runs as Paseo reads the config (`agents.providers`): its own (an argv array, or the old
 * form `{ mode: "replace", argv }`), else that of the configured provider it extends (Paseo's `mergeRuntimeSettings`,
 * `override?.command ?? base?.command`), else Paseo's default for the id the chain ends at. Undefined when none is
 * known, also for a loop of `extends`.
 */
function commandOf(providers, id, seen = new Set()) {
  if (seen.has(id)) return undefined;
  seen.add(id);
  const provider = isObject(providers[id]) ? providers[id] : undefined;
  if (Array.isArray(provider?.command)) return provider.command;
  if (isObject(provider?.command) && Array.isArray(provider.command.argv)) return provider.command.argv;
  if (typeof provider?.extends === "string" && provider.extends !== "")
    return commandOf(providers, provider.extends, seen);
  return Object.hasOwn(DEFAULT_COMMANDS, id) ? DEFAULT_COMMANDS[id] : undefined;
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
        `the provider ${id} names no command, and setup knows Paseo's default command only for ${KNOWN_DEFAULTS}; set agents.providers.${id}.command in Paseo's config or turn the provider off`,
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
