// The one maker of `LogText`, the text of a log line of the daemon. A `LogText` is on one line, and each value in it
// came through a builder here: fixed words of the plugin (`logLine`), a value from outside on one line and cut to its
// cap (`outside`), an error as its code or class name (`failure`), and an error from Infisical as the text `toError`
// in server/infisical.ts left of it, with the secrets of its request taken out (`infisicalFailure`). A string is no
// `LogText`, so the typecheck finds a value placed in a line without a builder. The type is declared in
// shared/log-text.ts, so the answer schemas can name it; this module is still the only one that makes a value of it,
// for a log line and for an error field of an answer (shared/rpc.ts).

import type { LogText } from "../shared/log-text";
import { LOG_PART_MAX, oneLine } from "../shared/one-line";
import { InfisicalError } from "./infisical";

export type { LogText };

const asLogText = (text: string): LogText => text as LogText;

/**
 * A log line of fixed words (the template's text) and values each made by a builder here, as in
 * ``logLine`agent ${outside(agentId)} started` ``. Put on one line as a whole; the sink cuts it to its cap.
 */
export function logLine(words: TemplateStringsArray, ...values: readonly LogText[]): LogText {
  return asLogText(oneLine(words.reduce((line, word, i) => `${line}${values[i - 1] ?? ""}${word}`)));
}

/** What a cut value ends with. */
const CUT = "...";

/**
 * A value from outside (an ID, a name, a path, a count) on one line (`oneLine`) and at most `max` UTF-16 units, else
 * cut there (never inside a character of two units) and ended with `...`.
 */
export function outside(value: string | number, max: number = LOG_PART_MAX): LogText {
  const text = oneLine(String(value));
  if (text.length <= max) return asLogText(text);
  const code = text.charCodeAt(max - 1);
  // A high surrogate as the last unit kept would split its character in half.
  const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return asLogText(`${text.slice(0, end)}${CUT}`);
}

/** An error code or class name a log line may carry. */
const PLAIN_WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * What `read` gives, or undefined when it throws: a getter or a proxy can throw anything, and a log line
 * is built in a catch handler, which must not raise a new error with its message.
 */
const unlessThrown = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

const codeOf = (error: unknown): unknown =>
  unlessThrown(() => (typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined));

/** An error's code (such as `EADDRINUSE`) when it is a plain word, else null. Never its message. */
export function errorCode(error: unknown): string | null {
  const code = codeOf(error);
  return typeof code === "string" && PLAIN_WORD.test(code) ? code : null;
}

/**
 * An error as a log line carries it: a fixed word with the error's code, or else its class name, when that is a
 * plain word or a whole number. Never its message: an error from Paseo, Node or the file system can repeat a
 * request's text, a token or a path in it. Never throws.
 */
export function failure(error: unknown): LogText {
  const code = codeOf(error);
  if ((typeof code === "string" && PLAIN_WORD.test(code)) || Number.isSafeInteger(code))
    return asLogText(`error (${String(code)})`);
  const name = unlessThrown(() => (error instanceof Error ? error.name : null));
  return asLogText(typeof name === "string" && PLAIN_WORD.test(name) ? `error (${name})` : "error");
}

/**
 * An error from Infisical as its message, which `toError` in server/infisical.ts built with the secrets of the
 * request taken out (S6), on one line and cut to `LOG_PART_MAX`; any other error as `failure` gives it.
 */
export function infisicalFailure(error: unknown): LogText {
  const message = unlessThrown(() => (error instanceof InfisicalError ? error.message : null));
  return typeof message === "string" ? outside(message) : failure(error);
}
