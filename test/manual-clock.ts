// The manual clock of the tests: a `Clock` (`server/time.ts`) that moves only when the test advances it, so a test
// waits for no real time and a timer it never passes never fires. It lives here, not beside the real one, as only
// tests use it and the package ships no test code. `test/time.test.ts` runs the adapters' contract against it.
import { REAL_CLOCK, type Clock } from "../server/time";

/** Where a manual clock starts unless told: 0 on the monotonic time, the start of 2026 on the wall clock. */
const START = { now: 0, wall: Date.parse("2026-01-01T00:00:00.000Z") };

interface Pending {
  due: number;
  /** The order it was set in, so timers due at one time fire in that order. */
  order: number;
  fire: () => void;
}

/** A manual clock starting at `start.now` (monotonic ms) and `start.wall` (epoch ms of its wall clock). */
export function manualClock(start: { now?: number; wall?: number } = {}) {
  const origin = start.now ?? START.now;
  const wallOrigin = start.wall ?? START.wall;
  let at = origin;
  let set = 0;
  let pending: Pending[] = [];
  /** How long each timer was set for, in the order they were set. */
  const setFor: number[] = [];
  const clock: Clock = {
    now: () => at,
    wall: () => new Date(wallOrigin + (at - origin)),
    timer: (ms, fire) => {
      const entry = { due: at + ms, order: set++, fire };
      setFor.push(ms);
      pending.push(entry);
      return () => {
        pending = pending.filter((t) => t !== entry);
      };
    },
  };
  /** The timer due first by `until`, ties by the order they were set in, or undefined. */
  const next = (until: number): Pending | undefined => {
    let first: Pending | undefined;
    for (const t of pending) {
      if (t.due > until) continue;
      if (first === undefined || t.due < first.due || (t.due === first.due && t.order < first.order)) first = t;
    }
    return first;
  };
  return {
    clock,
    /**
     * Moves the clock on by `ms`: fires each timer due by then, at its own time, in the order of their time (ties in
     * the order they were set), also timers a fired one sets within the span; then stands at the end of it.
     */
    advance(ms: number): void {
      const end = at + ms;
      for (let t = next(end); t !== undefined; t = next(end)) {
        const entry = t;
        pending = pending.filter((p) => p !== entry);
        at = Math.max(at, entry.due);
        entry.fire();
      }
      at = end;
    },
    /** How many timers wait to fire. */
    pending: () => pending.length,
    /** How long from now each timer that waits to fire is due in, in ms, in the order they were set. */
    dueIn: () => pending.map((t) => t.due - at),
    /** A mark of the timers set so far, for `setSince`. */
    mark: () => set,
    /**
     * How long each timer set since `mark` (by `mark()`) was set for, in the order they were set: also those fired or
     * cancelled since.
     */
    setSince: (mark: number) => setFor.slice(mark),
  };
}

/**
 * Stops a plugin that runs on a manual clock: begins its stop, then moves the clock past every time limit of the stop
 * (they run on the plugin's one clock), so a stop that waits for work that never answers ends at its budget, as it
 * does on the real clock. Answers once the stop has returned.
 */
export async function stopOnManualClock(stop: () => Promise<void>, advance: (ms: number) => void): Promise<void> {
  const stopped = stop();
  advance(60_000);
  await stopped;
}

/**
 * The real clock with a wall clock the test sets: `wall()` reads `at()` (epoch ms), while the monotonic time and the
 * timers stay real. For a test that moves the wall time alone (a session's expiry, a cache's age) and lets every time
 * limit pass as on the real clock.
 */
export function wallClockAt(at: () => number): Clock {
  return { now: () => REAL_CLOCK.now(), wall: () => new Date(at()), timer: (ms, fire) => REAL_CLOCK.timer(ms, fire) };
}
