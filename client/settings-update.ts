import type { Changed } from "../shared/settings";

/** The parts of a settings document's state an update needs; any document. */
export interface Updatable<Values> {
  status: string;
  values?: Values;
  revision?: string;
  save(values: Values, revision: string): Promise<boolean>;
  reload(): Promise<void>;
}

/**
 * Applies a change to a whole settings document, read through `latest` (the state of the last
 * render). The document is written as a whole with a revision; when another client saved first,
 * this reloads and applies the change again.
 *
 * A change that leaves the document as it is (gives back the same object) writes nothing and
 * answers true.
 *
 * It never rejects: it answers true once a save took, false otherwise, also for a document not
 * ready or ready without values (the change is not called then), a change that throws, and a save
 * or reload that rejects, each of these errors logged once. So a caller that says false in one
 * sentence says every failed write.
 */
export async function updateDocument<Values>(latest: () => Updatable<Values>, change: (values: Values) => Values): Promise<boolean> {
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = latest();
      if (current.status !== "ready" || current.revision === undefined || current.values === undefined) return false;
      const revision = current.revision;
      const next = change(current.values);
      if (next === current.values) return true;
      if (await current.save(next, revision)) return true;
      await current.reload();
      // Wait until the reload shows up in a render.
      const started = Date.now();
      while (Date.now() - started < 2000) {
        const shown = latest();
        if (shown.status === "ready" && shown.revision !== revision) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    return false;
  } catch (error) {
    // The caller says false; the log keeps what went wrong.
    logFailure("write", error);
    return false;
  }
}

/**
 * Writes a change that may be refused (`Changed`: the values, and why it cannot be made) with
 * `update` (`updateDocument` through the hook `useSettingsUpdater`), applied to the document as
 * saved by then. A refused change gives back the document it got, so nothing is written. It answers
 * null once the change is saved, else the one sentence the caller says: the refusal's, or `failed`
 * when the write failed. Never both, so a caller shows one toast at most.
 */
export async function updateChanged<Values>(
  update: (change: (values: Values) => Values) => Promise<boolean>,
  change: (values: Values) => Changed<Values>,
  failed: string,
): Promise<string | null> {
  // The refusal of the last attempt; a change applied again after a conflict decides anew.
  const last: { problem: string | null } = { problem: null };
  const ok = await update((values) => {
    const changed = change(values);
    last.problem = changed.problem;
    return changed.problem === null ? changed.values : values;
  });
  return last.problem ?? (ok ? null : failed);
}

/**
 * Resets a whole settings document to its defaults (the one way the screens reset one). It never
 * rejects: it answers true once the reset took, false otherwise, also for a reset that throws or
 * rejects (Paseo's types promise a save never throws, not a reset), the error logged once. So a
 * caller that says false in one sentence says every failed reset.
 */
export async function resetDocument(document: { reset(): Promise<boolean> }): Promise<boolean> {
  try {
    return (await document.reset()) === true;
  } catch (error) {
    logFailure("reset", error);
    return false;
  }
}

/** What a screen says when a write or reset of a whole settings document answers false. */
export const SETTINGS_TEXTS = {
  notSaved: "Could not save the settings",
  notReset: "Could not restore the default settings",
} as const;

/** Resets a whole settings document (`resetDocument`) for a screen's Reset, which says a failed reset in one toast. */
export async function resetAndSay(document: { reset(): Promise<boolean> }, toast: { error(text: string): void }): Promise<void> {
  if (!(await resetDocument(document))) toast.error(SETTINGS_TEXTS.notReset);
}

/**
 * One log line for a write or reset that failed by an error rather than by an answer: the error's
 * message only, never the error itself, its cause or anything else thrown, which may hold values of
 * the document. Paseo's plugin client has no log of its own, so the app's console holds it.
 */
function logFailure(what: "write" | "reset", error: unknown): void {
  console.error(`Agent Vault: a settings ${what} failed: ${error instanceof Error ? error.message : "something that is no Error was thrown"}`);
}
