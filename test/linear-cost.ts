// What long text or a long list from outside costs the plugin: linear in its length
// (docs/classes/more-than-linear-work.md).
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { Script, createContext, runInNewContext } from "node:vm";

/**
 * V8's full garbage collection, without `--expose-gc` on the command line: the flag set at run time exposes `gc` in a
 * context made after it.
 */
const collectGarbage = (() => {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc") as () => void;
})();

/**
 * The milliseconds of work this thread has done so far: its CPU time, user and system. Unlike the clock, it stands
 * still while the thread waits for a core (another process on the machine), so a cost check counts only the work it
 * times. Work slowed by a neighbour that shares the cache and memory still counts: `npm test` runs the files with a
 * cost check alone (`scripts/test-run.mjs`).
 */
export function threadMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/** The two clocks a measurement reads: the clock (`wall`) and the thread's CPU time (`cpu`). A test passes its own. */
export type Clocks = { wall: () => number; cpu: () => number };

/** The machine's clocks: `performance.now` and `threadMs`. */
const machineClocks: Clocks = { wall: () => performance.now(), cpu: threadMs };

/**
 * The largest step the thread's CPU clock (`threadMs`) moves in: on Linux it is brought up to date at the scheduler's
 * tick (4 ms at 250 Hz), so a reading lags the work done by up to a step, and a difference of two readings is off by up
 * to a step either way. Read once per file, by watching the clock step while the thread works, until it has worked
 * 100 ms (25 ticks at 250 Hz, 10 at 100 Hz) or 2 s have passed on the clock. A switch of threads or a wakeup brings the
 * clock up to date between ticks too, so on a busy machine most steps are shorter than the tick: only a stretch in
 * which the thread held its core from one tick to the next shows a whole one, and the largest of a few steps can read
 * an eighth of the tick. The largest step seen is the longest the clock was seen to lag, a tick or a late one. Throws
 * when the CPU clock did not move at all: a grain of 0 would leave every measurement built on it without a margin.
 */
export function cpuGrainMs(clocks: Clocks): number {
  const until = clocks.wall() + 2000;
  const started = clocks.cpu();
  let grain = 0;
  let last = started;
  while (last - started < 100 && clocks.wall() < until) {
    const now = clocks.cpu();
    grain = Math.max(grain, now - last);
    last = now;
  }
  if (!(grain > 0)) throw new Error(`the thread's CPU clock did not move in 2000 ms: it read ${started}, then ${last}`);
  return grain;
}

/** The grain of this machine's CPU clock (`cpuGrainMs`). */
export const CPU_GRAIN_MS = cpuGrainMs(machineClocks);

/**
 * The milliseconds of work in a timed stretch of `wallMs` on the clock and `cpuMs` of the thread's CPU time: the clock,
 * which is exact while the thread holds its core, but never more than the CPU time and its grain, as the time the
 * thread waits off the core (a busy neighbour has it) is work of another process.
 */
function workOf(wallMs: number, cpuMs: number): number {
  return Math.min(wallMs, cpuMs + CPU_GRAIN_MS);
}

/**
 * The milliseconds of work `run` does (`workOf`): on the clock while the thread holds its core, else at most its CPU
 * time and the clock's grain. The clock's readings enclose the CPU clock's, so the clock never counts less than the
 * CPU time of the same stretch.
 */
export function workMs(run: () => unknown, clocks: Clocks = machineClocks): number {
  const wall = clocks.wall();
  const cpu = clocks.cpu();
  run();
  const cpuMs = clocks.cpu() - cpu;
  return workOf(clocks.wall() - wall, cpuMs);
}

/**
 * The precision of a measurement: a work is repeated until both clocks have moved at least this far in the timed
 * stretch (`precise`), and its time is the stretch's work (`workMs`) per run. A small list takes well under a
 * millisecond, where the fixed cost of the timing and the CPU clock's steps would decide: ten steps of its grain, so
 * the stretch holds at least nine grains of work and its time, off by up to two grains while the thread is off its
 * core (`workOf`), reads at most 22 % high. At least 40 ms, ten ticks at 250 Hz: on a busy machine the grain can read
 * smaller than the tick, as a switch of threads brings the clock up to date between ticks. The same for every cost
 * test, not a budget: a work that takes longer runs once.
 */
const PRECISION_MS = Math.max(40, 10 * CPU_GRAIN_MS);

/**
 * How many times its work a stretch may run on the clock at most: a thread with under a hundredth of its core (or a CPU
 * clock that stands still) ends there, imprecise or stopped, rather than never (`precise`, `withinWork`).
 */
const MOST_CLOCK_PER_WORK = 100;

/**
 * Whether a stretch started at `wall` and `cpu` on `clocks` has reached `PRECISION_MS` on both: on the clock alone, a
 * thread off its core most of the stretch would end it with little work done, and its CPU clock's grain would decide.
 * Also once the clock alone has run `MOST_CLOCK_PER_WORK` times `PRECISION_MS`.
 */
function precise(clocks: Clocks, wall: number, cpu: number): boolean {
  const wallMs = clocks.wall() - wall;
  return wallMs >= MOST_CLOCK_PER_WORK * PRECISION_MS || (wallMs >= PRECISION_MS && clocks.cpu() - cpu >= PRECISION_MS);
}

/** The context `withinDeadline` runs a work in, and the script that calls it there. */
const watchdog = createContext({ run: (): unknown => undefined });
const callRun = new Script("run()");

/**
 * What `run` returns, or `undefined` when it is still at work after `deadlineMs` on the clock: then V8 stops it from a
 * watchdog thread (`vm`'s `timeout`), which also stops a function called from the context, as the work of a cost check
 * is. Synchronous work cannot be stopped from its own thread by a timer, and code slower than quadratic would run for
 * hours at a large size.
 */
function withinDeadline<R>(deadlineMs: number, run: () => R): R | undefined {
  if (deadlineMs === Infinity) return run();
  watchdog.run = run;
  try {
    return callRun.runInContext(watchdog, { timeout: Math.ceil(deadlineMs) }) as R;
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return undefined;
    throw error;
  } finally {
    watchdog.run = () => undefined;
  }
}

/**
 * How much work a timed stretch on a larger list may do before it is stopped (`withinWork`), with its time over
 * `bound` (milliseconds of work): twice the bound and the precision stretch (a stretch runs `PRECISION_MS` and up to
 * one run more), and the CPU clock's grain. Linear work, a third of the bound, ends well before it; and a stretch
 * stopped at it took at least twice the bound, so it fails a quadratic work clearly, not by a hair.
 */
function deadlineOver(bound: number): number {
  return 2 * (bound + PRECISION_MS) + CPU_GRAIN_MS;
}

/**
 * What `run` returns, or `undefined` when it has done at least `deadlineMs` of work and is still at work. The watchdog
 * (`withinDeadline`) stops on the clock, which runs on while the thread waits for a core: a stop counts only once the
 * thread's CPU time reached the deadline less the precision stretch (`PRECISION_MS`, ten grains or more, so a thread
 * that held its core all along reaches it). A stop short of that was the load's, not the work's: `run` starts again,
 * with the clock's deadline grown by the share of the core the thread had (the clock's time over its CPU time) and
 * half again, at least doubled, so a quadratic work under load fails by its work, not as a busy machine, and linear
 * work is not stopped for the time it waited. The clock's deadline grows to `MOST_CLOCK_PER_WORK` times the work's at
 * most, where a stop counts whatever the work did. A start again with the clock's deadline grown is allowed more work
 * too: a thread whose core is freed meanwhile may work past `deadlineMs` before it is stopped, so a stop takes longer,
 * but a work that ends is timed as it is. `again` runs before each start again, untimed and without a deadline: the
 * stopped run leaves garbage of its own, which the run started again would otherwise collect and count.
 */
function withinWork<R>(deadlineMs: number, run: () => R, again: () => void = () => {}): R | undefined {
  if (deadlineMs === Infinity) return run();
  let wallMs = deadlineMs;
  for (let started = false; ; started = true) {
    if (started) again();
    const [wall, cpu] = [performance.now(), threadMs()];
    const result = withinDeadline(wallMs, run);
    if (result !== undefined) return result;
    const [waitedMs, workedMs] = [performance.now() - wall, threadMs() - cpu];
    if (workedMs >= deadlineMs - PRECISION_MS || wallMs >= MOST_CLOCK_PER_WORK * deadlineMs) return undefined;
    const share = workedMs / waitedMs;
    wallMs = Math.min(MOST_CLOCK_PER_WORK * deadlineMs, Math.max(2 * wallMs, (1.5 * deadlineMs) / share));
  }
}

/** The milliseconds of work one run of `run` does, repeated until the stretch is `precise`. */
export function msPerRun(run: () => unknown, clocks: Clocks = machineClocks): number {
  let runs = 0;
  const ms = workMs(() => {
    const [wall, cpu] = [clocks.wall(), clocks.cpu()];
    do {
      run();
      runs++;
    } while (!precise(clocks, wall, cpu));
  }, clocks);
  return ms / runs;
}

/**
 * How much more time a work may take on a list `ratio` times as long: `ratio ** 1.5`. It lies between linear and
 * quadratic by the same factor, the square root of the ratio, on either side: at ten times the items, linear work
 * takes about 10 times as long and n log n work (a sort, a map) about 13 times (a list long enough to leave a cache adds
 * a little), against about 32 allowed, while quadratic work takes about 100 times. The bound comes from the sizes
 * alone, so no test picks a number of its own.
 */
export function growthBound(ratio: number): number {
  return ratio ** 1.5;
}

/** What `overGrowth` found at the first size whose time grew over the bound, or at the largest over its ceiling. */
export type Overgrowth = {
  small: number;
  smallMs: number;
  large: number;
  /** The time at the larger size; `Infinity` when it was stopped at its deadline. */
  largeMs: number;
  /** The bound `largeMs` is over: the growth's from the smallest size, or the ceiling at the largest. */
  bound: number;
  /** Whether `bound` is the largest size's ceiling (`ceilingMs`), not the growth's. */
  ceiling: boolean;
  /** The deadline the larger size was stopped at (milliseconds of work), or null when it ran to its end. */
  stoppedAfterMs: number | null;
};

/**
 * The first size of `sizes` at which `work` on `list(n)` takes more time than `growthBound` allows over the smallest
 * size, with both times and the bound in milliseconds; null when each stays within it. `sizes` grow, and the largest
 * is at least ten times the smallest, so linear and quadratic work lie far apart. At the largest size the time is
 * also held to `ceilingMs`, a fixed ceiling well over the work's own time: growth alone does not see a constant
 * factor, so work that walks a capped list per item (linear in the long list, a thousand times slower) passes it.
 *
 * Each list is made first, untimed. A time is the work per run, after one run untimed (a full garbage collection
 * drops the code V8 compiled for a loop inside a run, so the first run after one is slow), repeated to `PRECISION_MS`
 * (`msPerRun`), so the work must give the same result on the same list each run (none changes its list). The smallest
 * size is timed once before the larger sizes and twice after each of them, and counts at its best: V8 compiles a work
 * at its best only once it has run long enough, which the larger sizes do, so a time taken only before them can be
 * three times as long and let quadratic work pass. A larger size over its bound is timed again, up to three times, and
 * counts at its best, so a slowed core (its sibling busy, a cold cache) does not fail it. The sizes are timed in order
 * and the check stops at the first size over its bound (each time the smallest size's best improves, the sizes timed so
 * far are checked again), and a larger size's timing is stopped at its deadline of work (`deadlineOver`,
 * `withinWork`), so code that is slower than quadratic fails at a small size rather than running for hours at a large
 * one. The deadline grows with the smallest size's time: so its list is small enough that a walk per item over it is
 * still quick.
 * `beforeTry` runs before each timing, untimed: `linearOnLongList` collects the garbage there, so the garbage of an
 * earlier case is not collected inside the timed work and counted as its; a caller that times many small works (each
 * regex of the code) leaves it out, as a collection per try would cost more than the works.
 */
export function overGrowth<T>(
  sizes: readonly number[],
  list: (n: number) => T,
  work: (list: T) => unknown,
  beforeTry: () => void = () => {},
  ceilingMs = Infinity,
): Overgrowth | null {
  const [small, ...larger] = sizes;
  const largest = larger.at(-1);
  assert.ok(small !== undefined && small > 0 && largest !== undefined, `sizes ${sizes.join(", ")}: two or more`);
  assert.ok(
    sizes.every((n, i) => i === 0 || n > (sizes[i - 1] ?? n)),
    `sizes ${sizes.join(", ")}: each larger than the one before`,
  );
  assert.ok(largest >= 10 * small, `sizes ${sizes.join(", ")}: the largest at least ten times the smallest`);
  const first = list(small);
  /**
   * The best of up to `tries` timings on `made`, stopping at the first within `bound`. On a larger size, the untimed
   * run and the timed stretch each stop at the bound's deadline of work (`deadlineOver`, `withinWork`); a stopped try
   * counts as `Infinity`, over any bound, and is tried again as a time over the bound is. The smallest size runs to its
   * end (`Infinity`).
   */
  const timedAt = (made: T, bound: number, tries = 3, deadline = deadlineOver(bound)): number => {
    let ms = Infinity;
    for (let i = 0; i < tries && ms > bound; i++) {
      beforeTry();
      if (withinWork(deadline, () => (work(made), true), beforeTry) === undefined) continue;
      // Started again after a stop for the load: the garbage collected, then a run untimed, as at the start of a try.
      const again = (): void => {
        beforeTry();
        work(made);
      };
      ms = Math.min(ms, withinWork(deadline, () => msPerRun(() => work(made)), again) ?? Infinity);
    }
    return ms;
  };
  let smallMs = timedAt(first, 0, 1, Infinity);
  const over = (large: number, largeMs: number, bound: number, ceiling = false): Overgrowth => ({
    small,
    smallMs,
    large,
    largeMs,
    bound,
    ceiling,
    stoppedAfterMs: largeMs === Infinity ? Math.ceil(deadlineOver(bound)) : null,
  });
  const timed: Array<{ large: number; made: T; largeMs: number }> = [];
  for (const large of larger) {
    const made = list(large);
    const bound = smallMs * growthBound(large / small);
    // The largest size is timed again, as a time over its bound is, while over its ceiling too.
    const retryOver = large === largest ? Math.min(bound, ceilingMs) : bound;
    const largeMs = timedAt(made, retryOver, 3, deadlineOver(bound));
    if (largeMs > bound) return over(large, largeMs, bound);
    if (largeMs > retryOver) return over(large, largeMs, ceilingMs, true);
    timed.push({ large, made, largeMs });
    // Once more at the smallest size, now that the larger one has run the work long enough to compile it at its best;
    // then each size timed so far against the bound from the smallest size's best.
    smallMs = Math.min(smallMs, timedAt(first, 0, 2, Infinity));
    for (const at of timed) {
      const bound = smallMs * growthBound(at.large / small);
      if (at.largeMs <= bound) continue;
      at.largeMs = Math.min(at.largeMs, timedAt(at.made, bound));
      if (at.largeMs > bound) return over(at.large, at.largeMs, bound);
    }
  }
  return null;
}

/**
 * The sizes a cost check times its work at (`at`, for `overGrowth`), and the ceiling of that work's time at the largest
 * (`ceilingMs`, milliseconds of work), set for each check: ten times the time its work took there when it was set,
 * rounded up to one significant digit, and at least 10 ms, so a slower machine does not fail it, while work that walks
 * a capped list per item does.
 */
export type Sizes = { readonly at: readonly number[]; readonly ceilingMs: number };

/**
 * Asserts that `work` on `list(n)` grows no more than linear work does over `sizes.at` and stays within its ceiling at
 * the largest (`overGrowth`, which says how it is timed): a list (or a text) from outside grown to its bound, `unit`
 * saying what `n` counts. Before each timing the garbage is collected.
 */
export function linearOnLongList<T>(
  name: string,
  unit: string,
  sizes: Sizes,
  list: (n: number) => T,
  work: (list: T) => unknown,
): void {
  const over = overGrowth(sizes.at, list, work, collectGarbage, sizes.ceilingMs);
  if (over === null) return;
  const large =
    over.stoppedAfterMs === null ? `${over.largeMs.toFixed(3)} ms` : `stopped after ${over.stoppedAfterMs} ms`;
  const bound = over.ceiling ? `its ceiling of ${over.bound} ms` : `the bound of ${over.bound.toFixed(3)} ms`;
  assert.fail(
    `${name}: ${large} on ${over.large} ${unit}, ${over.smallMs.toFixed(3)} ms on ${over.small} ${unit}, over ${bound}`,
  );
}

/**
 * The text sizes `linearOnLongText` reads at, up to a million characters: a pass over a million characters takes a few
 * milliseconds.
 */
const TEXT_SIZES = [10_000, 100_000, 1_000_000];

/**
 * Asserts that `read` on `text(n)` grows no more than linear work does up to a million characters, and stays within
 * `ceilingMs` at a million (`Sizes`).
 */
export function linearOnLongText(
  name: string,
  text: (n: number) => string,
  read: (text: string) => unknown,
  ceilingMs: number,
): void {
  linearOnLongList(name, "characters", { at: TEXT_SIZES, ceilingMs }, text, read);
}

/** The milliseconds of work one run of `run` does, its promise awaited, as `msPerRun` times it. */
async function msPerRunAwaited(run: () => unknown): Promise<number> {
  let runs = 0;
  const wall = performance.now();
  const cpu = threadMs();
  do {
    await run();
    runs++;
  } while (!precise(machineClocks, wall, cpu));
  const cpuMs = threadMs() - cpu;
  return workOf(performance.now() - wall, cpuMs) / runs;
}

/**
 * How many passes over the long list `costsOnePassMore` allows a work more than with a list of one item. Linear work
 * makes a few: the agent instructions make a map by ID and one by name with a list per name, about two passes and a
 * half, up to 2.9 on a busy machine; so twice as many as linear work takes, while a walk per item, a pass of its own
 * per item, costs some forty passes at the smallest cap of these tests (500 rules), six times the bound.
 */
const PASSES = 6;

/**
 * Asserts that `long` (the work with a long list) costs no more than twice `short` (the same work with a list of one
 * item) and `PASSES` times `pass` (one pass over the long list). A walk of the list per item costs that pass once per
 * item. The three are timed as `overGrowth` times a size, in turn, and at their best of five, so a slowed core slows
 * them alike.
 */
export async function costsOnePassMore(
  name: string,
  work: { short: () => unknown; long: () => unknown; pass: () => unknown },
): Promise<void> {
  let [short, long, pass] = [Infinity, Infinity, Infinity];
  for (let i = 0; i < 5; i++) {
    collectGarbage();
    pass = Math.min(pass, await msPerRunAwaited(work.pass));
    collectGarbage();
    short = Math.min(short, await msPerRunAwaited(work.short));
    collectGarbage();
    long = Math.min(long, await msPerRunAwaited(work.long));
    if (long > 10 * (short + pass) + 1000) break;
  }
  const bound = 2 * short + PASSES * pass;
  assert.ok(
    long <= bound,
    `${name}: ${long.toFixed(3)} ms with the long list, over ${bound.toFixed(3)} ms (one item ${short.toFixed(3)} ms, one pass ${pass.toFixed(3)} ms)`,
  );
}

// Fixed budgets per size, for the two cost checks that growth cannot time: B10 in `test/boxes.view.test.ts` (a walk
// per row with a cheap step stays within the growth bound against the row's work) and the regex check in
// `test/regex-source.test.ts` (timed by growth, it takes minutes, not seconds).
/**
 * Asserts that `work` takes less than its budget on `list(n)` for each `[n, budget in milliseconds]` of `sizes`: a list
 * (or a text) from outside grown to its bound, with budgets growing and tight at the small sizes, so that quadratic code
 * fails at the first rather than holding the test for minutes at the last; `unit` says what `n` counts. The list of
 * each size is made first, then `work` on it is timed in this thread's CPU time (`threadMs`), so the time a busy
 * neighbour holds the core is not counted, up to three times and counts at its best, so a slowed core (its sibling
 * busy, a cold cache) does not fail it. Before each try the garbage is collected, so the garbage of an earlier
 * case (a larger list, made and worked on just before) is not collected inside the timed work and counted as its.
 */
export function underOnLongList<T>(
  name: string,
  unit: string,
  sizes: ReadonlyArray<[number, number]>,
  list: (n: number) => T,
  work: (list: T) => unknown,
): void {
  const over = overBudget(sizes, list, work, collectGarbage);
  if (over !== null) assert.fail(`${name} on ${over.n} ${unit}: ${over.best.toFixed(0)} ms, over ${over.budget} ms`);
}

/**
 * The first size of `sizes` at which `work` on `list(n)` takes its budget or more, with its best time; null when it
 * stays under at each. Timed as `underOnLongList` says, which asserts on it; it stops at the first size over, so code
 * that is slower than quadratic fails at a small size rather than running for hours at a large one. `beforeTry` runs
 * before each try, untimed: `underOnLongList` collects the garbage there; a caller that times many small works (each
 * regex of the code) leaves it out, as a collection per try would cost more than the works.
 */
export function overBudget<T>(
  sizes: ReadonlyArray<[number, number]>,
  list: (n: number) => T,
  work: (list: T) => unknown,
  beforeTry: () => void = () => {},
): { n: number; best: number; budget: number } | null {
  for (const [n, budget] of sizes) {
    const made = list(n);
    let best = Infinity;
    for (let i = 0; i < 3 && best >= budget; i++) {
      beforeTry();
      const started = threadMs();
      work(made);
      best = Math.min(best, threadMs() - started);
    }
    if (best >= budget) return { n, best, budget };
  }
  return null;
}
