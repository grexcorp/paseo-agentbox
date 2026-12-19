// The remaining time of the plugin's lifetime (`Lifetime.deadline` in `server/lifetime.ts`): a deadline started with a
// time limit, on the monotonic clock, as the timers of a request's share are, so a wall clock set back never lengthens
// it. Once it has run out it fails closed: no limit is given (`limit` throws), no call starts (`run` rejects without
// calling), a signal is already aborted. There is no floor: a remaining time is never raised to a least amount after
// the deadline, as a floor once let fast calls begin, decide and write on after their limit
// (docs/classes/request-without-deadline.md). The one named exception is `cleanup`, a fixed time for clean-up that must
// run after the deadline (revoking the connection test's session). It reads its time and sets its timers through a
// `Clock` (`server/time.ts`), the real one unless a test hands in another; the lint rule `invariant/raw-time` (`lint-rules/raw-time.mjs`)
// keeps every other clock reading and timer out of `server/` and `shared/`.
import { REAL_CLOCK, type Clock } from "./time";
import { logLine, type LogText } from "./log-text";

/**
 * `DeadlineError`'s text, which an answer shows (`errorText` in server/stop.ts). Built when asked, not when the module
 * loads: the Infisical client bounds its login with a deadline, and server/log-text.ts reads that client's errors, so
 * this module may load while server/log-text.ts has not yet.
 */
export function timeRanOut(): LogText {
  return logLine`The time limit ran out`;
}

/** What a deadline answers once it has run out, or once a call's limit under it has passed: a fixed text. */
export class DeadlineError extends Error {
  /** The limit the call ran under, in ms: 0 when it was not started because the deadline had run out. */
  readonly ms: number;
  constructor(ms: number) {
    super(timeRanOut());
    this.name = "DeadlineError";
    this.ms = ms;
  }
}

const NOTHING = () => undefined;

/** What a bounded wait does once its deadline has passed: reject with what `reject` gives, or resolve with `resolve`. */
export type Late<L> = { reject: () => unknown } | { resolve: L };

/**
 * A time limit started now. It has run out once its clock has reached its end, its timer has fired or the signal it
 * was started with has aborted, whichever comes first (a replaced timer may fire first, in tests).
 */
export class Deadline {
  private readonly end: number;
  private fired = false;
  private released = false;
  private readonly ending = new Set<() => void>();
  private readonly cancel: () => void;
  private readonly unlisten: () => void = NOTHING;

  private constructor(
    /** The time it was started with, in ms (`Infinity` for one that runs out only by its signal): what a run knows its limit by. */
    readonly ms: number,
    private readonly clock: Clock,
    ends?: AbortSignal,
  ) {
    this.end = clock.now() + ms;
    this.cancel = Number.isFinite(ms) ? clock.timer(ms, () => this.runOut()) : NOTHING;
    if (ends?.aborted) this.fired = true;
    else if (ends) {
      const runOut = () => this.runOut();
      ends.addEventListener("abort", runOut, { once: true });
      this.unlisten = () => ends.removeEventListener("abort", runOut);
    }
  }

  /** A deadline `ms` from now, on `clock` (the real one by default), that `ends` ends sooner once it aborts. */
  static start(ms: number, clock: Clock = REAL_CLOCK, ends?: AbortSignal): Deadline {
    return new Deadline(ms, clock, ends);
  }

  /** A deadline that never runs out on its clock (each call keeps only its own limit), but once `ends` aborts. */
  static none(clock: Clock = REAL_CLOCK, ends?: AbortSignal): Deadline {
    return new Deadline(Infinity, clock, ends);
  }

  /**
   * A deadline that runs out once `signal` aborts and has no time of its own: how a part that waits under a caller's
   * signal (a login of the Infisical client, the stop's checks for leftovers) bounds its wait. Release it once done,
   * so a signal that lives long collects no listener per wait.
   */
  static until(signal: AbortSignal): Deadline {
    return new Deadline(Infinity, REAL_CLOCK, signal);
  }

  /** Whether it has run out: also at once for an end that is no number (started with `NaN`), so it fails closed. */
  get passed(): boolean {
    return this.fired || !(this.clock.now() < this.end);
  }

  /** The ms left, 0 once it has run out; never raised to a least amount. */
  left(): number {
    if (this.passed) return 0;
    return this.end - this.clock.now();
  }

  /**
   * The limit for one call of at most `cap` ms started now: the smaller of `cap` and what is left, in whole ms
   * rounded up (so at least 1 ms while any time is left, as a limit of 0 means none to some callers). Throws
   * `DeadlineError` once it has run out.
   */
  limit(cap: number): number {
    if (this.passed) throw new DeadlineError(0);
    const left = Math.ceil(this.end - this.clock.now());
    return cap < left ? cap : left;
  }

  /**
   * `call()` started only while the deadline is open and raced against `limit(cap)`: its answer, or `DeadlineError`
   * once that has passed. After the deadline it calls nothing and rejects at once. A call that runs on after its
   * limit is not cancelled (Paseo cannot cancel one); its late answer is dropped.
   */
  run<T>(cap: number, call: () => Promise<T>): Promise<T> {
    let ms: number;
    let work: Promise<T>;
    try {
      ms = this.limit(cap);
      work = call();
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise<T>((resolve, reject) => {
      // Once it has rejected, the call is let go: a call that never answers stays held by no deadline, also not by one
      // that lives as long as the plugin (`Deadline.none()`).
      const late = () => {
        done();
        reject(new DeadlineError(ms));
      };
      // The deadline's own timer covers a cap that reaches past its end; a shorter cap, or a deadline whose timer was
      // let go, needs a timer of its own.
      const own = Number.isFinite(ms) && (this.released || ms < this.end - this.clock.now());
      const cancel = own ? this.clock.timer(ms, late) : NOTHING;
      this.ending.add(late);
      const done = () => {
        cancel();
        this.ending.delete(late);
      };
      work.then(
        (value) => {
          done();
          resolve(value);
        },
        (error: unknown) => {
          done();
          reject(error);
        },
      );
    });
  }

  /**
   * Waits for `work` until the deadline has passed: its answer or its own error, or once the deadline has passed (at
   * once when it already has) what `late` says, a rejection or a value. `work` is outside work already under way, or
   * what starts it: then it is started only while the deadline has not passed, so work not begun by then is not begun
   * at all. The work is not cancelled; what it answers after that is dropped.
   */
  wait<T>(work: Promise<T> | (() => Promise<T>), late: { reject: () => unknown }): Promise<T>;
  wait<T, L>(work: Promise<T> | (() => Promise<T>), late: { resolve: L }): Promise<T | L>;
  wait<T, L>(work: Promise<T> | (() => Promise<T>), late: Late<L>): Promise<T | L>;
  wait<T, L>(work: Promise<T> | (() => Promise<T>), late: Late<L>): Promise<T | L> {
    const begin = typeof work === "function" ? work : () => work;
    if (typeof work !== "function") work.catch(() => undefined);
    // The work's own error stays its own, also a `DeadlineError` of a limit of its own.
    let own = false;
    return this.run<T | L>(Infinity, () =>
      begin().catch((error: unknown) => {
        own = true;
        throw error;
      }),
    ).catch((error: unknown) => {
      if (own || !(error instanceof DeadlineError)) throw error;
      if ("reject" in late) throw late.reject();
      return late.resolve;
    });
  }

  /**
   * `wait`, then lets go of the deadline (`release`) once the wait has ended: for a deadline made for this one wait (a
   * time limit of its own, a caller's signal), so the three steps stand in one place.
   */
  waitOnce<T>(work: Promise<T> | (() => Promise<T>), late: { reject: () => unknown }): Promise<T>;
  waitOnce<T, L>(work: Promise<T> | (() => Promise<T>), late: { resolve: L }): Promise<T | L>;
  waitOnce<T, L>(work: Promise<T> | (() => Promise<T>), late: Late<L>): Promise<T | L>;
  waitOnce<T, L>(work: Promise<T> | (() => Promise<T>), late: Late<L>): Promise<T | L> {
    return this.wait(work, late).finally(() => this.release());
  }

  /** A signal for one call of at most `cap` ms started now: aborted once `limit(cap)` has passed, at once after the deadline. */
  signal(cap: number): AbortSignal {
    const controller = new AbortController();
    let ms: number;
    try {
      ms = this.limit(cap);
    } catch {
      controller.abort();
      return controller.signal;
    }
    const abort = () => {
      this.ending.delete(abort);
      if (!controller.signal.aborted) controller.abort();
    };
    if (Number.isFinite(ms)) this.clock.timer(ms, abort);
    this.ending.add(abort);
    return controller.signal;
  }

  /**
   * The one exception to the deadline: a signal aborted after the fixed `ms`, whether or not the deadline has run
   * out, for clean-up that must run after it (revoking the connection test's session). Named so no other call gets one.
   */
  cleanup(ms: number): AbortSignal {
    const controller = new AbortController();
    this.clock.timer(ms, () => controller.abort());
    return controller.signal;
  }

  /**
   * Lets go of the deadline's own timer and of the signal it was started with once the work under it is done; it still
   * runs out on its clock.
   */
  release(): void {
    this.released = true;
    this.cancel();
    this.unlisten();
  }

  private runOut(): void {
    this.unlisten();
    this.fired = true;
    for (const end of [...this.ending]) end();
    this.ending.clear();
  }
}
