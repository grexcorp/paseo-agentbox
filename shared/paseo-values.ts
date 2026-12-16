// Paseo's value forms, read and written in one place: a model reference (`provider/model`) and a point in time
// (a schedule's `nextRunAt` and last run, an agent's creation and archive). Every other file goes through these
// functions, so a change of a form Paseo writes is one change here (CONTRIBUTING.md, "Known classes", "A value format
// assumed from Paseo"; source checks in test/paseo-values.test.ts hold that no file splits or joins a model reference
// or reads one of Paseo's points in time by itself). What Paseo does with
// these forms is a premise of the upstream watch (.claude/skills/upstream-watch/SKILL.md).

/**
 * A model reference as Paseo takes it in an agent's `config.provider` and as the plugin keeps an approval: the
 * provider, a slash and the model ID. The model ID may hold slashes itself: Paseo 0.21.2 offers OpenCode, Pi and OMP
 * models as `<vendor>/<model>` and OpenRouter's through them as `openrouter/<vendor>/<model>`, and splits a
 * reference at its first slash only (premise `model-ref-first-slash` in the upstream watch).
 */
export interface ModelRef {
  provider: string;
  model: string;
}

/** `provider` and `model` as one reference, `provider/model`; the model ID is kept whole, slashes and all. */
export function modelRef(provider: string, model: string): string {
  return `${provider}/${model}`;
}

/**
 * A reference split as Paseo splits it: at the first slash, the provider before it and the whole rest as the model
 * ID. Null when it holds no slash, so no provider can be told from it.
 */
export function splitModelRef(ref: string): ModelRef | null {
  const at = ref.indexOf("/");
  return at === -1 ? null : { provider: ref.slice(0, at), model: ref.slice(at + 1) };
}

/**
 * Whether `provider` can stand before the slash of a reference: it holds no slash, which Paseo would read as the end
 * of the provider.
 */
export function fitsAsProvider(provider: string): boolean {
  return !provider.includes("/");
}

/**
 * A reference written in full: a provider name, a slash and a model ID (which may hold further slashes), no
 * whitespace, nothing that reads as an option.
 */
const WRITTEN_MODEL_REF = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[^\s/-]\S*$/;

/** Whether `ref` is a reference written in full (`WRITTEN_MODEL_REF`). */
export function writtenModelRef(ref: string): boolean {
  return WRITTEN_MODEL_REF.test(ref);
}

/**
 * A point in time Paseo gives as text (a schedule's `nextRunAt` or `lastRunAt`, an agent's `createdAt` or
 * `archivedAt`), in milliseconds, or null when it cannot be read, which each caller handles in its own words.
 * Paseo 0.21.2 writes a schedule's `nextRunAt` with `toISOString()`, so in UTC with `Z` (premise `iso-time-z` in the
 * upstream watch); an offset such as `+02:00` is read as the same instant all the same. Compared as an instant and
 * shown only through the client's clock (`client/clock.ts`) or as a span ("3 h ago"), never cut from the text.
 */
export function paseoTime(text: string | null): number | null {
  if (text === null) return null;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : at;
}
