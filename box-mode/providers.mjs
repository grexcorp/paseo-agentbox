// The providers box mode knows (invariant BM33): the one home of the list, for setup
// (setup-config.mjs) and the starter's check (paseo-tools.mjs); the plugin, which Paseo's compiler builds only from
// client/, server/ and shared/, has its copy of BOX_MODE_PROVIDERS in shared/setup-checklist.ts, compared by a test. Box mode runs only Claude and Codex: their commands carry the guard (no-host-start), and
// every other provider is off. Paseo turns a provider on by itself, and asks it without any hook, unless config.json
// turns it off. Imports nothing, so node runs it as it is, wherever box mode's folder lies.

/** The providers box mode runs. */
export const BOX_MODE_PROVIDERS = Object.freeze(["claude", "codex"]);

/**
 * Every provider Paseo 0.22.4-nightly.20261222.4 brings itself: its manifest's (`AGENT_PROVIDER_DEFINITIONS` in `@getpaseo/protocol`) and
 * those its built-in plugins register (`builtin-plugins/*-provider`). Each is on in Paseo without an entry in
 * config.json, or once configured (premise `paseo-providers` in .claude/skills/upstream-watch/SKILL.md); a test
 * compares the list with the installed Paseo (test/box-mode-providers.test.ts).
 */
export const PASEO_PROVIDERS = Object.freeze([
  "claude",
  "codex",
  "copilot",
  "opencode",
  "pi",
  "omp",
  "antigravity",
  "fx",
  "goose",
  "hermes",
  "hoplite",
  "muse",
  "mistral-vibe",
]);

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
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

/**
 * The first provider of `providers` (config.json's `agents.providers`) that would run with box mode while it may not:
 * one Paseo brings or config.json names that is not turned off (`enabled: false` in an entry Paseo takes as it stands),
 * other than claude and codex; or claude or codex on without the guard `guard` as the first word of its own command.
 * Undefined when there is none.
 */
export function unguardedProvider(providers, guard) {
  const all = isObject(providers) ? providers : {};
  for (const id of new Set([...PASEO_PROVIDERS, ...Object.keys(all)])) {
    const entry = Object.hasOwn(all, id) ? all[id] : undefined;
    const fits = fitsOverride(entry);
    if (fits && entry.enabled === false) continue;
    if (!BOX_MODE_PROVIDERS.includes(id)) return id;
    if (!fits || !Array.isArray(entry.command) || entry.command[0] !== guard) return id;
  }
  return undefined;
}
