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
  /** Runs `fire` once, after `ms` have passed on `now` (to the real clock's whole ms), and returns what cancels it. */
  timer(ms: number, fire: () => void): () => void;
}

/**
 * `performance.now()`, `new Date()`, and a timer that does not keep the process alive. Node counts its timers in whole
 * ms of the event loop's clock, which may read the system's coarse clock (up to 1 ms behind where it ticks every ms),
 * so a timer may fire up to 2 ms before `performance.now()` has moved on by its time;
 * a `Deadline` counts its timer firing as its end all the same (`fired`), and tests that replace `setTimeout`
 * (`mock.timers`) fire it by their own clock.
 */
export const REAL_CLOCK: Clock = {
  now: () => performance.now(),
  wall: () => new Date(),
  timer: (ms, fire) => {
    const handle = setTimeout(fire, ms);
    handle.unref?.();
    return () => clearTimeout(handle);
  },
};
