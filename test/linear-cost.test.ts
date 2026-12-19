// The cost checks of test/linear-cost.ts count the work they time, and only it: not the time the thread waits while
// another process (a test file running beside this one) has the core. And they tell linear work (n log n too) from
// quadratic work by how its time grows, on any machine and with a busy neighbour beside them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import {
  CPU_GRAIN_MS,
  type Clocks,
  cpuGrainMs,
  linearOnLongList,
  msPerRun,
  overGrowth,
  threadMs,
  workMs,
} from "./linear-cost";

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

/** `n` numbers in no order, the same on every run. */
const numbers = (n: number): Float64Array => Float64Array.from({ length: n }, (_, i) => (i * 7919) % 10_007);

/** One pass over the list. */
const linear = (list: Float64Array): number => {
  let sum = 0;
  for (const x of list) sum += x;
  return sum;
};

/** A sorted copy of the list: n log n, as a sort in a view is. */
const sorted = (list: Float64Array): Float64Array => Float64Array.from(list).sort();

/** For each item, a walk over the items before it: quadratic, as a lookup by a walk per item is. */
const quadratic = (list: Float64Array): number => {
  let sum = 0;
  for (let i = 0; i < list.length; i++) for (let j = 0; j < i; j++) sum += list[j] ?? 0;
  return sum;
};

/** The three works, each at sizes where it takes about a millisecond at the smallest. */
function checkWorks(): void {
  assert.equal(overGrowth([100_000, 1_000_000], numbers, linear), null, "linear");
  assert.equal(overGrowth([30_000, 300_000], numbers, sorted), null, "n log n");
  const over = overGrowth([1_000, 10_000], numbers, quadratic);
  assert.ok(over !== null, "quadratic passed");
  assert.equal(over.small, 1_000);
  assert.equal(over.large, 10_000);
  assert.ok(over.largeMs > over.bound, `${over.largeMs} ms against ${over.bound} ms`);
}

test("a cost check does not count the time its thread is off the core", () => {
  const ms = workMs(() => offCore(30));
  // The thread's CPU clock moves in steps of its grain: each of the two readings may lag the work by one.
  assert.ok(ms <= 2 * CPU_GRAIN_MS + 1 && ms < 30, `${ms} ms, grain ${CPU_GRAIN_MS} ms`);
});

test("a cost check counts the time its own work takes", () => {
  // busy reads the same CPU clock, whose reading may lag the work by its grain: a grain more makes 30 ms of work.
  const ms = workMs(() => busy(30 + CPU_GRAIN_MS));
  assert.ok(ms >= 30, `${ms} ms`);
});

test("a cost check times a short work within a quarter of its work, though its thread is mostly off the core", () => {
  // A machine whose CPU clock moves in steps of the grain, read first just before a step, as the worst case: the
  // thread holds its core a twentieth of the time, so the clock runs twenty times faster than the work.
  let work = 0.999 * CPU_GRAIN_MS;
  let off = 0;
  const clocks = { wall: () => work + off, cpu: () => Math.floor(work / CPU_GRAIN_MS) * CPU_GRAIN_MS };
  const perRun = 0.05;
  const ms = msPerRun(() => {
    work += perRun;
    off += 19 * perRun;
  }, clocks);
  assert.ok(ms <= 1.25 * perRun, `${ms} ms per run against ${perRun} ms of work, grain ${CPU_GRAIN_MS} ms`);
});

/** A clock that moves a millisecond each time it is read, and a CPU clock that stands still. */
function stuckCpu(): Clocks {
  let wall = 0;
  return { wall: () => wall++, cpu: () => 0 };
}

test("a CPU clock that does not move fails the measurement of its grain, which is never 0", () => {
  assert.throws(() => cpuGrainMs(stuckCpu()), /^Error: the thread's CPU clock did not move in 2000 ms/);
});

test("a cost check ends its stretch though the CPU clock does not move, rather than run forever", () => {
  const ms = msPerRun(() => {}, stuckCpu());
  assert.ok(Number.isFinite(ms), `${ms} ms per run`);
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

test("a cost check passes linear and n log n work and fails quadratic work, naming the sizes, both times and the bound", () => {
  checkWorks();
  assert.throws(
    () =>
      linearOnLongList("a walk per item", "items", { at: [1_000, 10_000], ceilingMs: Infinity }, numbers, quadratic),
    /^AssertionError.*a walk per item: (stopped after )?[\d.]+ ms on 10000 items, [\d.]+ ms on 1000 items, over the bound of [\d.]+ ms/,
  );
});

/** Linear on 1,000 items and never done on more: code slower than any power of the list's length. */
const endless = (list: Float64Array): number => {
  let sum = linear(list);
  while (list.length > 1_000) sum++;
  return sum;
};

test("a cost check stops a size at its deadline, so code slower than quadratic fails in seconds, not hours", () => {
  assert.throws(
    () => linearOnLongList("an endless walk", "items", { at: [1_000, 10_000], ceilingMs: Infinity }, numbers, endless),
    /^AssertionError.*an endless walk: stopped after [\d.]+ ms on 10000 items, [\d.]+ ms on 1000 items, over the bound of [\d.]+ ms/,
  );
});

/**
 * Holds the thread off its core `offPerWork` times as long as it has worked since the last call, as a neighbour that
 * takes most of the core does: called often, in short waits, so the thread keeps about `1 / (1 + offPerWork)` of its
 * core, and a stop at a deadline ends the work within a wait.
 */
function yieldingCore(offPerWork: number): () => void {
  let since = performance.now();
  return () => {
    const worked = performance.now() - since;
    if (worked < 0.5) return;
    offCore(worked * offPerWork);
    since = performance.now();
  };
}

/** One pass over the list, holding a tenth of the core. */
const linearOnTenth = (list: Float64Array): number => {
  const yieldCore = yieldingCore(9);
  let sum = 0;
  for (let i = 0; i < list.length; i++) {
    sum += list[i] ?? 0;
    if (i % 4096 === 0) yieldCore();
  }
  return sum;
};

/** A walk per item over the items before it, holding a tenth of the core. */
const quadraticOnTenth = (list: Float64Array): number => {
  const yieldCore = yieldingCore(9);
  let sum = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = 0; j < i; j++) sum += list[j] ?? 0;
    yieldCore();
  }
  return sum;
};

test("a cost check passes linear work whose thread holds a tenth of its core", () => {
  assert.equal(overGrowth([100_000, 1_000_000], numbers, linearOnTenth), null);
});

test("a cost check fails quadratic work whose thread holds a tenth of its core by its growth", () => {
  const over = overGrowth([1_000, 10_000], numbers, quadraticOnTenth);
  assert.ok(over !== null, "quadratic passed");
  assert.equal(over.large, 10_000);
  assert.equal(over.stoppedAfterMs, null, "stopped at its deadline for the time it waited, not timed");
  assert.ok(over.largeMs > over.bound, `${over.largeMs} ms against ${over.bound} ms`);
});

test("a cost check passes linear and n log n work and fails quadratic work with a busy neighbour on every core", async () => {
  // Each neighbour ends itself once its parent is gone (killed, even by SIGKILL), as its busy loop blocks its own
  // events: every ten million turns it checks that its parent is still the one it started with.
  const spin =
    "const parent = process.ppid; for (let i = 1; ; i++) if (i % 1e7 === 0 && process.ppid !== parent) break;";
  const neighbours = Array.from({ length: availableParallelism() }, () =>
    spawn(process.execPath, ["-e", spin], { stdio: "ignore" }),
  );
  const killAll = (): void => {
    for (const n of neighbours) n.kill();
  };
  process.once("exit", killAll);
  try {
    await Promise.all(
      neighbours.map(
        (n) =>
          new Promise((resolve, reject) => {
            n.once("spawn", resolve);
            n.once("error", reject);
          }),
      ),
    );
    offCore(100);
    checkWorks();
  } finally {
    process.off("exit", killAll);
    killAll();
  }
});

test("a cost check started again after a stop for the load collects the garbage and runs once untimed before it times", () => {
  // A work that the load stops at the large size (its thread off the core, no work done) three times at most, each
  // time at its first timed run of a try, and leaves garbage that costs the next run 50 ms unless collected
  // (`beforeTry`); its first run after a collection is 50 ms slow too, as V8 drops its compiled loop then. Started
  // again without the collection, the timed run pays the garbage; with the collection but no untimed run, it pays
  // the slow first run. Either is over the bound, which is near 30 ms: the work is 150 passes over the list, about a
  // millisecond on the small one. So the deadline is far over 50 ms of work too, and the slow first run, which is
  // untimed but within the deadline, is not stopped as too slow however little of its core the thread gets under load.
  let [stops, sinceCollected, garbage, cold] = [0, 0, false, false];
  const collect = (): void => {
    [sinceCollected, garbage, cold] = [0, false, true];
  };
  const work = (list: Float64Array): number => {
    sinceCollected++;
    if (garbage) [garbage] = [false, busy(50)];
    if (cold) [cold] = [false, busy(50)];
    if (list.length > 1_000 && sinceCollected === 2 && stops < 3) {
      stops++;
      garbage = true;
      offCore(60_000);
    }
    let sum = 0;
    for (let i = 0; i < 150; i++) sum += linear(list);
    return sum;
  };
  assert.equal(overGrowth([1_000, 10_000], numbers, work, collect), null);
  assert.equal(stops, 3, "stopped for the load three times");
});

test("a cost check fails linear work over its ceiling at the largest size, naming the ceiling", () => {
  const sizes = { at: [1_000, 10_000], ceilingMs: 0.000_001 };
  assert.throws(
    () => linearOnLongList("a pass too slow", "items", sizes, numbers, linear),
    /^AssertionError.*a pass too slow: [\d.]+ ms on 10000 items, [\d.]+ ms on 1000 items, over its ceiling of 0.000001 ms/,
  );
});
