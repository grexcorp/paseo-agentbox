import { BOX_LANGUAGES, inOrder, KIT_HOST, LANGUAGES, type BoxLanguage } from "../shared/box-languages";
import type { BoxImageLine } from "../shared/box-image";
import type { BoxSettings } from "../shared/box-settings";
import type { BoxesResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import type { Known } from "./known";

/*
 * The languages of the boxes as the app says and changes them (B53), without React: the row in the boxes' settings, the
 * choice as it is saved, and what a dialog tells of it. The build itself: `server/box-languages.ts`.
 */

/** A line under a dialog's sentences. */
interface Told {
  label: string;
  value: string;
}

/**
 * The chosen languages the box image lacks, as the boxes answer has them: null while that isn't known, `reading` until the
 * first answer. Neither is ever told as an image that has them all.
 */
export type MissingLanguages = readonly BoxLanguage[] | "reading" | null;

export function missingLanguages(answer: Known<BoxesResult>): MissingLanguages {
  if (answer.state === "reading") return "reading";
  if (answer.state !== "read" || answer.value.image === null) return null;
  // Left out, there is nothing to say: none is missing, or the image is not built yet.
  return answer.value.image.languagesMissing === undefined ? [] : answer.value.image.languagesMissing;
}

/** The languages of `chosen` the box image lacks for sure: an answer from before a save may name others. */
export const lackedOf = (chosen: readonly BoxLanguage[], missing: MissingLanguages): BoxLanguage[] =>
  inOrder(chosen).filter((one) => missing !== null && missing !== "reading" && missing.includes(one));

const labels = (languages: readonly BoxLanguage[]) => languages.map((one) => LANGUAGES[one].label).join(", ");

/** What stands under *Languages* in the boxes' settings. */
export function languagesHint(chosen: readonly BoxLanguage[], missing: MissingLanguages): string {
  const T = BOX_TEXTS.languages;
  if (chosen.length === 0) return T.none;
  const all = labels(inOrder(chosen));
  if (missing === "reading") return `${all}. ${T.checking}`;
  if (missing === null) return `${all}. ${T.notRead}.`;
  const lacks = lackedOf(chosen, missing);
  if (lacks.length === 0) return all;
  const has = inOrder(chosen).filter((one) => !lacks.includes(one));
  return has.length === 0 ? T.lacks(labels(lacks)) : `${labels(has)}. ${T.lacks(labels(lacks))}.`;
}

/** What the dialog says of the languages the image lacks, one at least. */
export const missingText = (lacks: readonly BoxLanguage[]): string => BOX_TEXTS.languages.missing(labels(lacks));

/** `picked` with `language` ticked, or no more; in the fixed order. */
export const withPicked = (picked: readonly BoxLanguage[], language: BoxLanguage): BoxLanguage[] =>
  inOrder(picked.includes(language) ? picked.filter((one) => one !== language) : [...picked, language]);

/** The settings with these languages; the same object where that says nothing new, so nothing is written (`updateDocument`). */
export const withLanguages =
  (languages: readonly BoxLanguage[]) =>
  (saved: BoxSettings): BoxSettings => {
    const next = inOrder(languages);
    return next.join() === inOrder(saved.languages).join() ? saved : { ...saved, languages: next };
  };

/** How much of the disk `layerMb` of layers take, about twice their size, in two figures. */
function diskText(layerMb: number): string {
  const mb = Number((layerMb * 2).toPrecision(2));
  return mb < 1000 ? `${mb} MB` : `${(mb / 1000).toFixed(1)} GB`;
}

/** A line of the picker for each language there is. */
export const rowsOfLanguages = (): Array<{ key: BoxLanguage; title: string; line: string }> =>
  BOX_LANGUAGES.map((key) => ({
    key,
    title: LANGUAGES[key].label,
    line: BOX_TEXTS.languages.takes(diskText(LANGUAGES[key].layerMb)),
  }));

/**
 * What the languages load at each build and in the box, for every dialog that says what the box image loads (B38); null
 * while the chosen ones aren't read, which is said and never taken for none.
 */
export function languageLoads(languages: readonly BoxLanguage[] | null): Told[] {
  if (languages === null) return [BOX_TEXTS.languages.loadsUnread];
  if (languages.length === 0) return [];
  const hosts = new Set([...languages.flatMap((one) => LANGUAGES[one].hosts), KIT_HOST]);
  return [BOX_TEXTS.languages.loads([...hosts].join(", "), KIT_HOST)];
}

/** What the ticked languages mean: nothing while none is. */
export function languageFacts(picked: readonly BoxLanguage[]): Told[] {
  if (picked.length === 0) return [];
  const { disk, memory } = BOX_TEXTS.languages;
  const mb = picked.reduce((sum, one) => sum + LANGUAGES[one].layerMb, 0);
  return [disk(diskText(mb)), ...languageLoads(picked), memory];
}

/** A dialog's `facts` with `more` right after what the box image loads; one that loads nothing gets none of it. */
export const afterLoads = (facts: readonly Told[], more: readonly Told[]): Told[] =>
  facts.flatMap((fact) => (fact.value === BOX_TEXTS.image.loads.value ? [fact, ...more] : [fact]));

/**
 * Whether a dialog that builds the box image offers the languages too, so one build does instead of two: while the user
 * has yet to agree to builds on this host, or the latest build failed and there is no image. Not after an update of the
 * plugin on a host that agreed before, nor while it isn't known (`image` null: no answer).
 */
export const asksLanguages = (image: BoxImageLine | null): boolean =>
  image !== null && (image.askFirst || (image.present === false && image.job?.state === "failed"));
