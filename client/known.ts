/*
 * The client's one load type: what a screen has of a settings document or a read, still being read, not readable, or
 * read with its value. Every view model takes its documents and reads as a `Known`, so none has a way of its own to
 * say "still being read" or "not readable", and a value is reached only after the check that it was read: a document
 * that can't be read is never shown as empty or "none".
 */

/**
 * A document or a read as a screen has it: still being read, not readable (with why, where the read says so), or read
 * with its value.
 */
export type Known<T> = { state: "reading" } | { state: "failed"; error?: string } | { state: "read"; value: T };

/** How far something is known, without its value: what a count or a column says while it is not read. */
export type KnownState = Known<unknown>["state"];

/** A settings document as Paseo's `useSettings` hands it: read only when it is ready with values; an error or values that do not match can't be read. */
export function loaded<T>(settings: { status: string; values?: T }): Known<T> {
  if (settings.status === "loading") return { state: "reading" };
  return settings.status === "ready" && settings.values
    ? { state: "read", value: settings.values }
    : { state: "failed" };
}
