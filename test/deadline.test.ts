// The deadline module (`server/deadline.ts`), on a clock the test moves: no floor once it has run out, and only
// `cleanup` gives time after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Deadline, DeadlineError, type Clock } from "../server/deadline";

/** A clock the test moves by hand, with timers that fire as it passes them. */
function manualClock() {
  let at = 1_000;
  let timers: Array<{ due: number; fire: () => void }> = [];
  const clock: Clock = {
    now: () => at,
    timer: (ms, fire) => {
      const entry = { due: at + ms, fire };
      timers.push(entry);
      return () => {
        timers = timers.filter((t) => t !== entry);
      };
    },
  };
  return {
    clock,
    /** Moves the clock on by `ms`, firing every timer it passes. */
    advance(ms: number) {
      at += ms;
      for (const entry of timers.filter((t) => t.due <= at)) {
        timers = timers.filter((t) => t !== entry);
        entry.fire();
      }
    },
    pending: () => timers.length,
  };
}

const settled = async <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

test("deadline: what is left and each call's limit shrink with the clock, and the limit is never more than the cap", () => {
  const { clock, advance } = manualClock();
  const deadline = Deadline.start(100, clock);
  assert.equal(deadline.left(), 100);
  assert.equal(deadline.limit(30), 30);
  advance(80);
  assert.equal(deadline.left(), 20);
  assert.equal(deadline.limit(30), 20);
  advance(19.5);
  assert.equal(deadline.limit(30), 1, "rounded up while time is left");
  assert.equal(deadline.passed, false);
});

test("deadline: once it has run out, nothing is left: limit throws, no floor of 1 ms or more", () => {
  const { clock, advance } = manualClock();
  const deadline = Deadline.start(100, clock);
  advance(100);
  assert.equal(deadline.passed, true);
  assert.equal(deadline.left(), 0);
  assert.throws(() => deadline.limit(1_000), DeadlineError);
  advance(5_000);
  assert.equal(deadline.left(), 0);
  assert.throws(() => deadline.limit(1), DeadlineError);
});

test("deadline: run starts no call after the deadline and rejects at once", async () => {
  const { clock, advance } = manualClock();
  const deadline = Deadline.start(100, clock);
  advance(101);
  let called = false;
  const result = await settled(deadline.run(1_000, async () => (called = true)));
  assert.equal(called, false, "the call was not started");
  assert.ok("error" in result && result.error instanceof DeadlineError);
});

test("deadline: run races a call started in time against the deadline's end and against its own cap", async () => {
  const { clock, advance } = manualClock();
  const deadline = Deadline.start(100, clock);
  const never = () => new Promise<never>(() => undefined);
  advance(60);
  const atEnd = deadline.run(1_000, never);
  const atCap = deadline.run(10, never);
  advance(10);
  const capped = await settled(atCap);
  assert.ok(
    "error" in capped && capped.error instanceof DeadlineError && capped.error.ms === 10,
    "the cap of 10 ms passed",
  );
  advance(30);
  const ended = await settled(atEnd);
  assert.ok(
    "error" in ended && ended.error instanceof DeadlineError && ended.error.ms === 40,
    "the deadline's end passed",
  );
});

test("deadline: a call that answers in time gives its answer, and its own error stays its own", async () => {
  const { clock } = manualClock();
  const deadline = Deadline.start(100, clock);
  assert.equal(await deadline.run(50, async () => 7), 7);
  const failure = new Error("own");
  const result = await settled(deadline.run(50, () => Promise.reject(failure)));
  assert.ok("error" in result && result.error === failure);
});

test("deadline: a signal is already aborted after the deadline, and aborts at the smaller of its cap and the deadline before it", () => {
  const { clock, advance } = manualClock();
  const deadline = Deadline.start(100, clock);
  const capped = deadline.signal(30);
  const longer = deadline.signal(1_000);
  advance(30);
  assert.equal(capped.aborted, true);
  assert.equal(longer.aborted, false);
  advance(70);
  assert.equal(longer.aborted, true);
  assert.equal(deadline.signal(1_000).aborted, true, "aborted at once");
});

test("deadline: cleanup is the one time after the deadline, fixed whatever is left", () => {
  const { clock, advance } = manualClock();
  const deadline = Deadline.start(100, clock);
  advance(150);
  const signal = deadline.cleanup(500);
  assert.equal(signal.aborted, false);
  advance(499);
  assert.equal(signal.aborted, false);
  advance(1);
  assert.equal(signal.aborted, true);
});

test("deadline: its timer firing ends it even before its clock reaches the end, as a replaced timer may", async () => {
  let fire!: () => void;
  const deadline = Deadline.start(100, { now: () => 0, timer: (_ms, f) => ((fire = f), () => undefined) });
  const waiting = settled(deadline.run(Infinity, () => new Promise<never>(() => undefined)));
  fire();
  assert.equal(deadline.passed, true);
  const result = await waiting;
  assert.ok("error" in result && result.error instanceof DeadlineError);
});

test("deadline: a deadline that never runs out leaves each call its own cap", async () => {
  const { clock, advance } = manualClock();
  const deadline = Deadline.none(clock);
  advance(1e9);
  assert.equal(deadline.limit(30), 30);
  const result = settled(deadline.run(30, () => new Promise<never>(() => undefined)));
  advance(30);
  const capped = await result;
  assert.ok("error" in capped && capped.error instanceof DeadlineError);
});

test("deadline: released, its timer is let go, and a call under it still ends at the deadline", async () => {
  const { clock, advance, pending } = manualClock();
  const deadline = Deadline.start(100, clock);
  deadline.release();
  assert.equal(pending(), 0);
  const waiting = settled(deadline.run(1_000, () => new Promise<never>(() => undefined)));
  advance(100);
  const result = await waiting;
  assert.ok("error" in result && result.error instanceof DeadlineError);
});

test("deadline: a wall clock set back changes nothing, it runs on the monotonic clock", () => {
  const realNow = Date.now;
  try {
    const deadline = Deadline.start(50);
    Date.now = () => realNow() - 60_000;
    const before = deadline.left();
    assert.ok(before <= 50 && before > 0, `left ${before}`);
  } finally {
    Date.now = realNow;
  }
});
