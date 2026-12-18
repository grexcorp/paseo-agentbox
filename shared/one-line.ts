// Text kept on one line: the one rule for every log line of the plugin and for a name shown inside a fixed
// text. A value from outside (a workspace ID, a name, an error's message) with a line break in it could
// otherwise start a log line of its own that looks like the plugin's. The Switchboard part uses the same
// rule (through `server/switchboard/texts.ts`) for the names it compares and shows; its log lines are built with
// `server/log-text.ts`, which uses this rule too.

/** Control characters, line and paragraph separators, and bidi controls. */
const NOT_ON_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu;

/**
 * The most characters a value placed in a log line keeps. Error messages are the longest: room for the 400
 * characters `toError` in server/infisical.ts keeps of Infisical's message, with the plugin's text before it.
 */
export const LOG_PART_MAX = 600;
/** The most characters a whole log line keeps; the log sink cuts every line to it. */
export const LOG_LINE_MAX = 1000;

/** What a cut value ends with. */
const CUT = "...";

/**
 * `text` with each run of control characters, line or paragraph separators or bidi controls as one space,
 * trimmed, so nothing in it can start a line of its own. Not cut: names are compared with it too (the
 * Switchboard part's schedule and project names).
 */
export function oneLine(text: string): string {
  return text.replace(NOT_ON_ONE_LINE, " ").trim();
}

/**
 * A value as a log line places it: on one line (`oneLine`) and at most `max` UTF-16 units, else cut there
 * (never inside a character of two units) and ended with `...`.
 */
export function logPart(value: string | number, max: number = LOG_PART_MAX): string {
  const text = oneLine(String(value));
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  // A high surrogate as the last unit kept would split its character in half.
  const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, end)}${CUT}`;
}

/**
 * The text of a rejection or a thrown value, which can be any value, not only an Error: an Error's message, or the
 * `message` of an object that holds one as text (an Error from another realm, a plain object a call rejects with), else
 * the value as text (`undefined`, a string), and a fixed phrase when even that throws. Never throws, so a handler
 * that logs or shows it cannot fail on the reason itself. Not on one line: a log line still passes it through
 * `logPart`.
 */
export function messageOf(error: unknown): string {
  try {
    if (error instanceof Error) return error.message;
    if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string")
      return error.message;
  } catch {
    // A proxy that refuses its prototype or a message getter that throws: the value as text below.
  }
  try {
    return String(error);
  } catch {
    return "a value that is no Error";
  }
}
