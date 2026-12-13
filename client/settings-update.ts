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
 * or reload that rejects. So a caller that says false in one sentence says every failed write.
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
  } catch {
    // The caller says false; there is nothing else to tell.
    return false;
  }
}

/**
 * Resets a whole settings document to its defaults (the one way the screens reset one). It never
 * rejects: it answers true once the reset took, false otherwise, also for a reset that throws or
 * rejects (Paseo's types promise a save never throws, not a reset). So a caller that says false in
 * one sentence says every failed reset.
 */
export async function resetDocument(document: { reset(): Promise<boolean> }): Promise<boolean> {
  try {
    return (await document.reset()) === true;
  } catch {
    return false;
  }
}
