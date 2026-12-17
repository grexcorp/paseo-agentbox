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
 * A name someone gave (a group's) inside a label, kept as they wrote it: Title Case leaves names as they are, and the
 * label check reads it as one word.
 */
export function asWritten(name: string): string {
  return name;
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

/** The words of a tab's summary line (`SummaryLine` in client/visuals.tsx), the same in every tab. */
export const SUMMARY_TEXTS = {
  updated: (time: string) => `Updated ${time}`,
  refresh: "Refresh",
  refreshing: "Refreshing…",
} as const;

/** The word that leaves a dialog without doing anything, the same in every tab's dialogs (`client/confirm-modal.tsx`). */
export const CANCEL = "Cancel";
