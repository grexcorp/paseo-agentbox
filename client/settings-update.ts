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
      if (await current.save(change(current.values), revision)) return true;
      await current.reload();
      // Wait until the reload shows up in a render.
      const started = Date.now();
      while (Date.now() - started < 2000) {
        const next = latest();
        if (next.status === "ready" && next.revision !== revision) break;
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

/**
 * One log line for a write or reset that failed by an error rather than by an answer: the error's
 * message only, never the error itself, its cause or anything else thrown, which may hold values of
 * the document. Paseo's plugin client has no log of its own, so the app's console holds it.
 */
function logFailure(what: "write" | "reset", error: unknown): void {
  console.error(`Agent Vault: a settings ${what} failed: ${error instanceof Error ? error.message : "something that is no Error was thrown"}`);
}
