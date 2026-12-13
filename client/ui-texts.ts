/*
 * The casing of the client's labels (CONTRIBUTING.md, "UI texts"): a button, a toggle and a jump say what they do
 * in Title Case, as Apple writes it; titles, pills, hints, notices and sentences stay in sentence case.
 * `test/ui-texts.test.ts` checks every label against `titleCase`.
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
