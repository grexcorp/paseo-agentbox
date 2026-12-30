// Paseo's config.json read as Paseo 0.23.0 reads it (`@getpaseo/server`, `persisted-config.js`,
// `agent/provider-registry.js`, `agent/provider-launch-config.js`), and box mode's setup's entries written in it: the one
// reader for the plugin (server/setup-facts.ts, server/paseo-worktrees.ts) and for box mode's scripts
// (box-mode/setup-config.mjs, which also writes through it, box-mode/providers.mjs and box-mode/paseo-tools.mjs, which
// the starter runs from LIB's copy as root of the namespace). Plain JavaScript that imports nothing, so node runs it as
// it is wherever it lies, and the server bundle takes it like any other file. A check
// (test/paseo-config-one-home.tree.test.ts) refuses any other file of the plugin or of box mode that reads or writes
// these fields of Paseo's config itself.

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Paseo's config from the text of its config.json, or an object already parsed: an object, else null (not JSON, or
 * JSON that is no object, which Paseo would not start with). A leading byte order mark is dropped first, as Paseo does.
 */
export function parseConfig(source) {
  let value = source;
  if (typeof source === "string") {
    try {
      value = JSON.parse(source.replace(/^\uFEFF/, ""));
    } catch {
      return null;
    }
  }
  return isObject(value) ? value : null;
}

const isString = (value) => typeof value === "string";
const isWord = (value) => isString(value) && value !== "";
const optional = (value, check) => value === undefined || check(value);
const listOf = (check) => (value) => Array.isArray(value) && value.every(check);
const recordOf = (check) => (value) => isObject(value) && Object.values(value).every(check);

const thinkingOption = (value) =>
  isObject(value) &&
  isString(value.id) &&
  isString(value.label) &&
  optional(value.description, isString) &&
  optional(value.isDefault, (v) => typeof v === "boolean");
const model = (value) =>
  isObject(value) &&
  isWord(value.id) &&
  isWord(value.label) &&
  optional(value.description, isString) &&
  optional(value.isDefault, (v) => typeof v === "boolean") &&
  optional(value.thinkingOptions, listOf(thinkingOption));

/**
 * Whether Paseo takes `entry` as it stands (`ProviderOverrideSchema` in `@getpaseo/protocol`'s provider-config.js):
 * only then does it keep `enabled`. An entry of another shape Paseo reads as an older form and keeps only its command
 * and environment, or drops whole (`migrateProviderSettings`), so the provider is on again. Never looser than Paseo's
 * schema (the test compares the two).
 */
export function fitsOverride(entry) {
  if (!isObject(entry)) return false;
  return (
    optional(entry.extends, isString) &&
    optional(entry.label, isString) &&
    optional(entry.description, isString) &&
    optional(entry.command, (v) => listOf(isWord)(v) && v.length > 0) &&
    optional(entry.env, recordOf(isString)) &&
    optional(entry.options, isObject) &&
    optional(entry.params, isObject) &&
    optional(entry.instanceSettings, isObject) &&
    optional(entry.models, listOf(model)) &&
    optional(entry.additionalModels, listOf(model)) &&
    optional(entry.shownModels, listOf(isString)) &&
    optional(entry.disallowedTools, listOf(isString)) &&
    optional(
      entry.paseoTools,
      (v) =>
        isObject(v) &&
        optional(v.enabled, (e) => typeof e === "boolean") &&
        optional(v.disabledTools, listOf(isString)),
    ) &&
    optional(entry.enabled, (v) => typeof v === "boolean") &&
    optional(entry.order, (v) => typeof v === "number" && Number.isFinite(v))
  );
}

/** Whether Paseo never starts the provider of `entry`: `enabled` false in an entry Paseo takes as it stands. */
export function providerOff(entry) {
  return fitsOverride(entry) && entry.enabled === false;
}

/** The entries of `agents.providers` of a parsed config, `{}` without them. */
export function providerEntries(config) {
  return isObject(config) && isObject(config.agents) && isObject(config.agents.providers)
    ? config.agents.providers
    : {};
}

/**
 * The providers Paseo reads by their id alone, never through `extends` (`BUILTIN_PROVIDER_IDS` of its
 * persisted-config.js): for these an entry's `extends` counts for nothing.
 */
export const BUILT_IN_PROVIDERS = Object.freeze(["claude", "codex", "copilot", "opencode", "pi", "omp"]);

/**
 * The command Paseo runs for a built-in provider whose entry names none (`defaultBinary` of its provider), for the
 * providers box mode runs; another's default is not known here.
 */
export const DEFAULT_COMMANDS = Object.freeze({ claude: Object.freeze(["claude"]), codex: Object.freeze(["codex"]) });

/** Whether an entry has Paseo's old form, which Paseo reads as `{ command, env }` alone (`isLegacyProviderEntry`). */
export function isOldForm(entry) {
  return isObject(entry) && isObject(entry.command) && typeof entry.command.mode === "string";
}

/**
 * The command the provider `id` runs as Paseo resolves it from `providers` (config.json's `agents.providers`):
 * - its own: an argv array, or the old form `{ mode: "replace", argv }` (Paseo keeps only command and env of an old
 *   entry, `isOldForm`; an entry in the old form of a provider not built in never runs, undefined);
 * - the old forms `{ mode: "default" }` and `{ mode: "append" }` keep no command (`migrateProviderSettings`), nor does
 *   an entry without `command`: then a built-in provider runs its default (`DEFAULT_COMMANDS`, unknown for others), and
 *   any other follows `extends` to the provider it extends (`mergeRuntimeSettings`, `override.command ??
 *   base.command`), configured or built in, at most once around a loop.
 * `{ argv }`; undefined when no command is known (none, unknown default, a loop); null when the entry's command has
 * a form Paseo does not read (an object of another mode, a string), which setup refuses.
 */
export function providerCommand(providers, id) {
  const all = isObject(providers) ? providers : {};
  const seen = new Set();
  let current = id;
  for (;;) {
    if (seen.has(current)) return undefined;
    seen.add(current);
    const entry = Object.hasOwn(all, current) && isObject(all[current]) ? all[current] : undefined;
    const builtIn = BUILT_IN_PROVIDERS.includes(current);
    // Paseo keeps only command and env of an entry in the old form: one not built in loses its `extends` and never
    // runs (`addDerivedProviders` registers no provider without it).
    if (!builtIn && isOldForm(entry)) return undefined;
    if (entry !== undefined && Object.hasOwn(entry, "command")) {
      const { command } = entry;
      if (Array.isArray(command)) return { argv: command };
      if (!isObject(command)) return null;
      if (command.mode === "replace") return Array.isArray(command.argv) ? { argv: command.argv } : null;
      if (command.mode !== "default" && command.mode !== "append") return null;
    }
    if (builtIn) {
      const fallback = Object.hasOwn(DEFAULT_COMMANDS, current) ? DEFAULT_COMMANDS[current] : undefined;
      return fallback === undefined ? undefined : { argv: [...fallback] };
    }
    if (entry === undefined || typeof entry.extends !== "string") return undefined;
    current = entry.extends;
  }
}

/**
 * The built-in provider the provider `id` is in the end, as Paseo derives it from `providers` (config.json's
 * `agents.providers`): itself, or the one its entry's `extends` leads to; null when it leads to none (no entry, one in
 * the old form, a loop).
 */
export function builtInProviderOf(providers, id) {
  const all = isObject(providers) ? providers : {};
  const seen = new Set();
  let current = id;
  while (!BUILT_IN_PROVIDERS.includes(current)) {
    const entry = Object.hasOwn(all, current) ? all[current] : undefined;
    if (seen.has(current) || !isObject(entry) || isOldForm(entry) || typeof entry.extends !== "string") return null;
    seen.add(current);
    current = entry.extends;
  }
  return current;
}

/** A command with box mode's guard (no-host-start, by its path `guard`) as its first word: as it is when it has it. */
export function withGuard(argv, guard) {
  return argv[0] === guard ? [...argv] : [guard, ...argv];
}

/** Whether a command runs behind box mode's guard `guard`: its first word, as `withGuard` puts it there. */
export function hasGuard(argv, guard) {
  return Array.isArray(argv) && argv[0] === guard;
}

/**
 * Whether Paseo's agent tools are off for a provider's entry: `paseoTools.enabled` false, in an entry not of the old
 * form (Paseo drops an old entry's `paseoTools`; `agent/paseo-tool-policy.js` reads them).
 */
export function providerToolsOff(entry) {
  return isObject(entry) && !isOldForm(entry) && isObject(entry.paseoTools) && entry.paseoTools.enabled === false;
}

/**
 * Paseo's agent tools as its daemon config has them (`config.get`, `{ tools, mcp, providers }`): the global switch
 * `tools.enabled`, or without `tools` the older `mcp.enabled` and `mcp.injectIntoAgents`
 * (`resolveDaemonToolsFromMutableConfig`); and each provider whose tools are off (`providerToolsOff`). Null for a
 * config that is no object.
 */
export function agentToolsConfig(daemonConfig) {
  if (daemonConfig === null || typeof daemonConfig !== "object") return null;
  const { tools, mcp, providers } = daemonConfig;
  const globalOff =
    tools !== undefined && tools !== null
      ? tools.enabled === false
      : mcp?.enabled === false || mcp?.injectIntoAgents === false;
  const providersOff = Object.entries(isObject(providers) ? providers : {})
    .filter(([, entry]) => providerToolsOff(entry))
    .map(([id]) => id);
  return { globalOff, providersOff };
}

/** The change of Paseo's daemon config that turns its agent tools off for every agent, and nothing else (`config.patch`). */
export const AGENT_TOOLS_OFF = Object.freeze({ tools: Object.freeze({ enabled: false }) });

/**
 * `worktrees.root` of a parsed config as Paseo resolves it (`resolveWorktreesRoot` in its config.js): trimmed, `~` and
 * `~/` the daemon's HOME `home`, a relative path below Paseo's home `paseoHome`, resolved by `resolve` (node's
 * `path.resolve`, handed in so this file imports nothing). Undefined when the config sets none.
 */
export function worktreesRoot(config, { paseoHome, home, resolve }) {
  const worktrees = isObject(config) ? config.worktrees : undefined;
  const root = isObject(worktrees) && typeof worktrees.root === "string" ? worktrees.root.trim() : "";
  if (root === "") return undefined;
  // Paseo puts the daemon's HOME in place of the `~` alone (`expandTilde`), so `~//wt` stays below HOME; the result, or
  // any other path, is taken from Paseo's home, which an absolute one ignores.
  const expanded = root === "~" || root.startsWith("~/") ? home + root.slice(1) : root;
  return resolve(paseoHome, expanded);
}

/**
 * `agents.providers` of a parsed config to change in place: made (as empty objects) where the config has none.
 */
export function providersToChange(config) {
  if (!isObject(config.agents)) config.agents = {};
  if (!isObject(config.agents.providers)) config.agents.providers = {};
  return config.agents.providers;
}

/**
 * A provider's entry as box mode's setup writes it: its command `argv` with the guard `guard` before it
 * (`withGuard`), Paseo's agent tools off (`paseoTools.enabled` false) and the tools `disabledTools` turned off too, in
 * case they are turned on again; the rest of `entry` kept.
 */
export function guardedEntry(entry, argv, guard, disabledTools) {
  const own = isObject(entry) ? entry : {};
  const tools = isObject(own.paseoTools) ? { ...own.paseoTools } : {};
  const disabled = Array.isArray(tools.disabledTools) ? tools.disabledTools : [];
  tools.disabledTools = [...disabled, ...disabledTools.filter((tool) => !disabled.includes(tool))];
  tools.enabled = false;
  return { ...own, command: withGuard(argv, guard), paseoTools: tools };
}

/**
 * A provider's entry turned off: `enabled` false, the rest of `entry` kept when Paseo then takes it as it stands
 * (`fitsOverride`, else Paseo would drop the switch), else the switch alone.
 */
export function offEntry(entry) {
  const off = { ...(isObject(entry) ? entry : {}), enabled: false };
  return fitsOverride(off) ? off : { enabled: false };
}
