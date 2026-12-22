// The providers box mode knows (invariant BM33): the one home of the list, for setup (setup-config.mjs) and the
// starter's check (paseo-tools.mjs); the plugin, which Paseo's compiler builds only from client/, server/ and shared/,
// has its copy of BOX_MODE_PROVIDERS in shared/setup-checklist.ts, compared by a test. Box mode runs only Claude and
// Codex: their commands carry the guard (no-host-start), and every other provider is off. Paseo turns a provider on by
// itself, and asks it without any hook, unless config.json turns it off. Imports only Paseo's config reader
// (shared/paseo-config.mjs, beside box mode's folder in the plugin and in LIB), so node runs it as it is.
import { fitsOverride, hasGuard, providerCommand, providerOff } from "../shared/paseo-config.mjs";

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
    if (providerOff(entry)) continue;
    if (!BOX_MODE_PROVIDERS.includes(id)) return id;
    // An entry Paseo does not take as it stands may lose its command: only one it takes counts as guarded.
    if (!fitsOverride(entry) || !hasGuard(providerCommand(all, id)?.argv, guard)) return id;
  }
  return undefined;
}
