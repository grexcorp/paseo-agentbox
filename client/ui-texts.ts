import type { Fact } from "./visuals";

/*
 * The casing of the client's labels (CONTRIBUTING.md, "UI texts"): a button, a toggle and a jump say what they do
 * in Title Case, as Apple writes it; titles, pills, hints, notices and sentences stay in sentence case.
 * `test/ui-texts.test.ts` checks every label against `titleCase`. Also what a More line says to a screen reader.
 */

/** The words Title Case keeps small inside a label: articles, short conjunctions and short prepositions. */
const MINOR = new Set(["a", "an", "the", "and", "or", "of", "in", "on", "to", "for"]);

/** `text` in Title Case: each word capitalised, the minor words small unless first or last. */
export function titleCase(text: string): string {
  const words = text.split(" ");
  return words
    .map((word, index) => {
      if (MINOR.has(word.toLowerCase()) && index > 0 && index < words.length - 1) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

/**
 * A name someone gave (a group's), or a time in the reader's language, inside a label, kept as it is written: Title Case
 * leaves both as they are, and the label check reads it as one word.
 */
export function asWritten(name: string): string {
  return name;
}

/** A name someone gave inside a dialog's title or a sentence, in quotes and as they wrote it. */
export function quoted(name: string): string {
  return `“${asWritten(name)}”`;
}

/** The sentences of a quiet line, each given without its full stop: one alone stands without it, several each with it. */
export function sentences(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join("") : parts.map((part) => `${part}.`).join(" ");
}

/**
 * What a line of a More panel says to a screen reader, in this order: its label, its value, and the tab it leads to
 * ("Claude account: Studio, the active account. Open in Claude Accounts"). The value is the text shown, or the words a
 * piece carries (`spoken`); a value that ends a sentence by itself ("Checking…") gets no second stop. `Facts` reads
 * every line it draws as a button through this, wide and stacked alike.
 */
export function spokenLine(fact: Fact): string {
  const value = fact.spoken ?? (typeof fact.value === "string" ? fact.value : null);
  const said = value === null ? fact.label : `${fact.label}: ${value}`;
  if (fact.jump === undefined) return said;
  return `${/[.…!?]$/.test(said) ? said : `${said}.`} ${fact.jump.label}`;
}

/** Of a box in which Linux ended programs as memory ran out (invariant B44), in the Boxes tab and on the Resources screen. */
export const RAN_OUT = "Ran out of memory";

/**
 * The words of what tells more (`LearnMore` in client/visuals.tsx, L19), the same in every tab: a toggle that opens more
 * here says Details while closed and Less while open; Learn More, with ↗, only leads outside Paseo. No other text of the
 * client says either.
 */
export const DISCLOSURE_TEXTS = {
  details: "Details",
  less: "Less",
  learnMore: "Learn More",
} as const;

/**
 * The words of the save line (`SaveLine` in client/visuals.tsx, L20), the one place that says that typed values are not
 * saved, the same in every tab.
 */
export const SAVE_TEXTS = {
  saved: "Saved",
  unsaved: "Not saved yet",
  saveButton: "Save",
  saving: "Saving…",
  discard: "Discard",
} as const;

/** The words every dialog says alike. */
export const DIALOG_TEXTS = {
  cancel: "Cancel",
  done: "Done",
} as const;

/** A sentence given without its full stop, as one that others stand beside; one that ends keeps its end. */
export const asSentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** What the rows of a list (`List` in client/list.tsx) say beside their own words, the same in every tab. */
export const LIST_TEXTS = {
  /** A row's button read aloud: what it does, then the row it does it to, so no two buttons of a list sound alike. */
  actionOn: (label: string, title: string) => `${label}, ${title}`,
  dismiss: "Dismiss",
  /** The info sign after a section's title, read aloud. */
  about: (title: string) => `About ${title}`,
  /** What a state's icon before a row says read aloud, where a pill would show it: the pill's word. */
  tones: { success: "OK", warning: "Check", danger: "Problem", muted: "Unknown" },
} as const;

/** What stands in a settings tab's place when it failed while it was drawn (`client/settings-tabs.tsx`). */
export const TAB_FAILED_TEXTS = {
  title: "This tab can't be shown",
  line: "Something went wrong here; the other tabs still work",
  again: "Try Again",
} as const;

/** The words of a tab's summary line (`SummaryLine` in client/visuals.tsx), the same in every tab. */
export const SUMMARY_TEXTS = {
  updated: (time: string) => `Updated ${time}`,
  notAllRead: "Not everything could be read",
  /** In the place of what is being read. */
  checking: "Checking…",
  refresh: "Refresh",
  refreshing: "Refreshing…",
} as const;

/**
 * A section's title with the number of what stands under it, without one where nothing does. The number never stands
 * alone on a line: where a long title breaks, its last word goes with it.
 */
export const headCount = (title: string, n: number): string => (n === 0 ? title : `${title}\u00a0·\u00a0${n}`);

/**
 * Every word a state pill says (`StatusPill`, `RoutePill`, a row's pill in a view model), one list for the whole
 * client, so one state has one word in every tab ("UI texts" in CONTRIBUTING.md): a word outside it does not compile.
 * What is fine has no pill. Sentence case, as states are.
 */
export const PILL_WORDS = [
  "Active",
  "Archived",
  "At limit",
  "Blocked",
  "Busy",
  "Checking",
  "Needs a look",
  "Not checked",
  "Not set up",
  "Not working",
  "Off",
] as const;

/** A state pill's word: one of `PILL_WORDS`. */
export type PillWord = (typeof PILL_WORDS)[number];
