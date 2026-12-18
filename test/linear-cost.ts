// What long text or a long list from outside costs the plugin: linear in its length
// (docs/classes/more-than-linear-work.md).
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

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

/** The milliseconds `run` takes, its promise awaited. */
async function timed(run: () => unknown): Promise<number> {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

/**
 * The text sizes `underOnLongText` reads at, each with its budget in milliseconds: growing, and tight at the small
 * sizes, so that quadratic code fails at the first (a run of 10,000 characters tried from every start position takes
 * tens of milliseconds) rather than holding the test for minutes at the last.
 */
const SIZES: ReadonlyArray<[number, number]> = [
  [10_000, 10],
  [100_000, 20],
  [1_000_000, 100],
];

/**
 * Asserts that `read` takes less than its budget on `text(n)` for each size of `SIZES` (up to a million characters,
 * under 100 ms). Linear code takes a few milliseconds at the largest.
 */
export function underOnLongText(name: string, text: (n: number) => string, read: (text: string) => unknown): void {
  underOnLongList(name, "characters", SIZES, text, read);
}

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

/**
 * Asserts that `long` (the work with a long list) costs no more than twice `short` (the same work with a list of one
 * item), plus twice `pass` (one pass over the long list) and 20 ms. A walk of the list per item costs that pass once
 * per item. The three are timed in turn and at their best of five, so a busy machine slows them alike.
 */
export async function costsOnePassMore(
  name: string,
  work: { short: () => unknown; long: () => unknown; pass: () => unknown },
): Promise<void> {
  let [short, long, pass] = [Infinity, Infinity, Infinity];
  for (let i = 0; i < 5; i++) {
    pass = Math.min(pass, await timed(work.pass));
    short = Math.min(short, await timed(work.short));
    long = Math.min(long, await timed(work.long));
    if (long > 10 * (short + pass) + 1000) break;
  }
  const budget = 2 * short + 2 * pass + 20;
  assert.ok(
    long <= budget,
    `${name}: ${long.toFixed(0)} ms with the long list, over ${budget.toFixed(0)} ms (one item ${short.toFixed(0)} ms, one pass ${pass.toFixed(0)} ms)`,
  );
}
