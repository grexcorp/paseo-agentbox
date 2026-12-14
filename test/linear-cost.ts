// What a long list from outside costs a read that looks items up in it: about one pass over the list, not one per item.
import assert from "node:assert/strict";

/** The milliseconds `run` takes, its promise awaited. */
async function timed(run: () => unknown): Promise<number> {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

/**
 * Asserts that `long` (the work with a long list) costs no more than twice `short` (the same work with a list of one
 * item), plus twice `pass` (one pass over the long list) and 20 ms. A walk of the list per item costs that pass once
 * per item. The three are timed in turn and at their best of five, so a busy machine slows them alike.
 */
export async function costsOnePassMore(name: string, work: { short: () => unknown; long: () => unknown; pass: () => unknown }): Promise<void> {
  let [short, long, pass] = [Infinity, Infinity, Infinity];
  for (let i = 0; i < 5; i++) {
    pass = Math.min(pass, await timed(work.pass));
    short = Math.min(short, await timed(work.short));
    long = Math.min(long, await timed(work.long));
    if (long > 10 * (short + pass) + 1000) break;
  }
  const budget = 2 * short + 2 * pass + 20;
  assert.ok(long <= budget, `${name}: ${long.toFixed(0)} ms with the long list, over ${budget.toFixed(0)} ms (one item ${short.toFixed(0)} ms, one pass ${pass.toFixed(0)} ms)`);
}
