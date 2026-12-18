// The cost checks of test/linear-cost.ts count the work they time, and only it: not the time the thread waits while
// another process (a test file running beside this one) has the core.
import { test } from "node:test";
import assert from "node:assert/strict";
import { overBudget } from "./linear-cost";

const SIZES: ReadonlyArray<[number, number]> = [[1, 10]];

/** Holds the thread off the core for `ms`, as a busy neighbour does: the time passes, the thread does no work. */
function offCore(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Keeps the thread working until it has done `ms` of work (CPU time), however long it waits for a core meanwhile. */
function busy(ms: number): void {
  const cpu = () => {
    const { user, system } = process.threadCpuUsage();
    return (user + system) / 1000;
  };
  const end = cpu() + ms;
  while (cpu() < end);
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
