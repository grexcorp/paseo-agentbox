// The cost checks of test/linear-cost.ts count the work they time, and only it: not the time the thread waits while
// another process (a test file running beside this one) has the core.
import { test } from "node:test";
import assert from "node:assert/strict";
import { overBudget, threadMs } from "./linear-cost";

const SIZES: ReadonlyArray<[number, number]> = [[1, 10]];

/** Holds the thread off the core for `ms`, as a busy neighbour does: the time passes, the thread does no work. */
function offCore(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Keeps the thread working until it has done `ms` of work (CPU time, read from `clock`), however long it waits for a
 * core meanwhile. It compares the difference of two readings, as a cost check does: a reading compared with its start
 * plus `ms` can stop where the difference, rounded, is just under `ms`. Rounding keeps the order, so a cost check
 * started no later counts `ms` or more too.
 */
function busy(ms: number, clock: () => number = threadMs): void {
  const started = clock();
  while (clock() - started < ms);
}

test("a cost check does not count the time its thread is off the core", () => {
  assert.equal(
    overBudget(
      SIZES,
      () => null,
      () => offCore(30),
    ),
    null,
  );
});

test("a cost check counts the time its own work takes", () => {
  const over = overBudget(
    SIZES,
    () => null,
    () => busy(30),
  );
  assert.ok(over !== null && over.best >= 30, `best ${over?.best}`);
});

test("busy works until a difference of its clock's readings reaches its milliseconds, rounding included", () => {
  // A clock read in whole microseconds, as `threadMs` is: the first two readings (the cost check's start and busy's)
  // are the same, each later one a microsecond on. From 2001 microseconds, the reading 30 ms on, less the start, is
  // 29.999999999999996 in floating point.
  for (const startUs of [2001, 2004, 2007, 2032, 2035]) {
    let reads = 0;
    let last = NaN;
    const clock = (): number => (last = (startUs + Math.max(0, reads++ - 1)) / 1000);
    const started = clock();
    busy(30, clock);
    assert.ok(last - started >= 30, `from ${startUs} µs: ${last - started} ms`);
  }
});
