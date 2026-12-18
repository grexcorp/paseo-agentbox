// The time adapter: the one module in `server/` and `shared/` that reads `performance.now` or calls `Date.now()`
// (`test/deadline-source.test.ts` checks it), behind `Clock`. Code takes a `Clock` and runs on `REAL_CLOCK` unless a
// test hands in the manual one (`test/manual-clock.ts`), which moves only when the test advances it;
// `test/time.test.ts` runs one contract against both. The remaining raw timers (`setTimeout` elsewhere in `server/`)
// and `new Date()` move here in the later Lifetime tickets.

/** A clock: a monotonic time in ms that never goes back, the wall clock, and a timer on the monotonic time. */
export interface Clock {
  /** The monotonic time in ms: for time limits and durations, as a wall clock set back never lengthens them. */
  now(): number;
  /** The wall clock: for what is shown to a reader and for expiries other systems state as a date. */
  wall(): Date;
  /** Runs `fire` once, after `ms` have passed on `now` and not before, and returns what cancels it. */
  timer(ms: number, fire: () => void): () => void;
}

/**
 * `performance.now()`, `new Date()`, and a timer that does not keep the process alive. A Node timer may fire up to
 * a millisecond before `performance.now()` has moved on by its time (it counts in the event loop's whole ms), so the
 * timer waits out what is left once more rather than fire early.
 */
export const REAL_CLOCK: Clock = {
  now: () => performance.now(),
  wall: () => new Date(),
  timer: (ms, fire) => {
    const due = performance.now() + ms;
    let handle: ReturnType<typeof setTimeout>;
    const arm = (wait: number) => {
      handle = setTimeout(check, wait);
      handle.unref?.();
    };
    const check = () => {
      const left = due - performance.now();
      if (left > 0) arm(Math.ceil(left));
      else fire();
    };
    arm(ms);
    return () => clearTimeout(handle);
  },
};
