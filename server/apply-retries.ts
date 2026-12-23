// Applying a saved settings document again after a try that could not end: its read failed, or (Messages) its port is
// taken. The one place that keeps which try is due and whether a change saved since makes it void, for every part that
// applies settings as saved: the vault's (server/plugin.ts, S8), the Claude accounts' (server/claude-accounts.ts, C16)
// and Messages' (server/switchboard/stage2.ts, SL9).
import type { Registration } from "./lifetime";

/** How long after a settings read that failed a part reads its settings again, until it can read them. */
export const SETTINGS_RETRY_MS = 10_000;

/** One apply of the settings as saved, as `ApplyRetries.begin` started it. */
export interface Apply {
  /** Whether a change was saved since it began: that change's own apply follows. */
  superseded(): boolean;
}

/** The retries of one settings document's applies: at most one is due, and none counts once a change came after it. */
export class ApplyRetries {
  /** The changes of the document so far. */
  private changes = 0;
  private cancelDue: () => void = () => undefined;
  private unread = false;

  /**
   * `run` applies the settings again. It gets the apply that set the retry: once that one is superseded, also while the
   * retry reads, the retry applies nothing, so what it read never takes the place of a change saved meanwhile.
   */
  constructor(private readonly run: (of: Apply) => void) {}

  /** A change of the document was saved; its own apply follows. */
  changed(): void {
    this.changes++;
  }

  /** An apply begins, right before its read: the retry due is dropped, as this apply sets its own when it needs one. */
  begin(): Apply {
    this.cancel();
    const seen = this.changes;
    return { superseded: () => seen !== this.changes };
  }

  /** Sets a retry of `apply` in `ms` on `timer`, in place of the one due; none once `apply` is superseded. */
  later(timer: Pick<Registration, "later">, ms: number, apply: Apply): void {
    if (apply.superseded()) return;
    this.cancel();
    this.cancelDue = timer.later(ms, () => this.run(apply));
  }

  /** Drops the retry due, if any. */
  cancel(): void {
    this.cancelDue();
    this.cancelDue = () => undefined;
  }

  /** Notes how a settings read ended; whether it is the first that failed since one succeeded, to be logged once. */
  readEnded(failed: boolean): boolean {
    const first = failed && !this.unread;
    this.unread = failed;
    return first;
  }

  /** Whether the last settings read failed. */
  get lastReadFailed(): boolean {
    return this.unread;
  }
}
