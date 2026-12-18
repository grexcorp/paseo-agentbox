// The one home of every remaining time: a deadline started with a time limit, on the monotonic clock, as the timers
// of a request's share are, so a wall clock set back never lengthens it. Once it has run out it fails closed: no
// limit is given (`limit` throws), no call starts (`run` rejects without calling), a signal is already aborted. There
// is no floor: a remaining time is never raised to a least amount after the deadline, as a floor once let fast calls
// begin, decide and write on after their limit (docs/classes/request-without-deadline.md). The one named exception is
// `cleanup`, a fixed time for clean-up that must run after the deadline (revoking the connection test's session).
// `test/deadline-source.test.ts` keeps every other clock reading for a time limit out of `server/` and `shared/`.

import { logLine } from "./log-text";

/** A clock in ms that never goes back, and a timer on it; the monotonic one unless replaced for tests. */
export interface Clock {
  now(): number;
  /** Runs `fire` once after `ms` and returns what cancels it. */
  timer(ms: number, fire: () => void): () => void;
}

/** `performance.now()` and a timer that does not keep the process alive. */
export const MONOTONIC: Clock = {
  now: () => performance.now(),
  timer: (ms, fire) => {
    const handle = setTimeout(fire, ms);
    handle.unref?.();
    return () => clearTimeout(handle);
  },
};

/** `DeadlineError`'s text, which an answer shows (`errorText` in server/stop.ts). */
export const TIME_RAN_OUT = logLine`The time limit ran out`;

/** What a deadline answers once it has run out, or once a call's limit under it has passed: a fixed text. */
export class DeadlineError extends Error {
  /** The limit the call ran under, in ms: 0 when it was not started because the deadline had run out. */
  readonly ms: number;
  constructor(ms: number) {
    super(TIME_RAN_OUT);
    this.name = "DeadlineError";
    this.ms = ms;
  }
}

const NOTHING = () => undefined;

/**
 * A time limit started now. It has run out once its clock has reached its end or its timer has fired, whichever
 * comes first (a replaced timer may fire first, in tests).
 */
export class Deadline {
  private readonly end: number;
  private fired = false;
  private released = false;
  private readonly ending = new Set<() => void>();
  private readonly cancel: () => void;

  private constructor(
    ms: number,
    private readonly clock: Clock,
  ) {
    this.end = clock.now() + ms;
    this.cancel = Number.isFinite(ms) ? clock.timer(ms, () => this.runOut()) : NOTHING;
  }

  /** A deadline `ms` from now, on `clock` (the monotonic one by default). */
  static start(ms: number, clock: Clock = MONOTONIC): Deadline {
    return new Deadline(ms, clock);
  }

  /** A deadline that never runs out: each call keeps only its own limit. */
  static none(clock: Clock = MONOTONIC): Deadline {
    return new Deadline(Infinity, clock);
  }

  /** Whether it has run out. */
  get passed(): boolean {
    return this.fired || this.clock.now() >= this.end;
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

  /** Lets go of the deadline's own timer once the work under it is done; it still runs out on its clock. */
  release(): void {
    this.released = true;
    this.cancel();
  }

  private runOut(): void {
    this.fired = true;
    for (const end of [...this.ending]) end();
    this.ending.clear();
  }
}
