// The time adapter (`server/time.ts`): one contract, run with the same cases against the real clock and the manual
// one of the tests (`test/manual-clock.ts`), so a test on the manual clock holds for the real one. The real run waits
// only for its own timers of a few tens of ms, by the promise each case hands back; it sleeps no fixed time.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { REAL_CLOCK, type Clock } from "../server/time";
import { manualClock } from "./manual-clock";

/**
 * A clock under the contract, and how a case lets `ms` pass on it before it awaits what it waits for. `earlyMs` is how
 * much before its time, by `now`, a timer may fire: 0 for the manual clock; 2 ms for the real one. Node sets and fires
 * its timers by the event loop's clock (libuv), which `performance.now()` does not use: it counts in whole ms, cut off
 * at setting, and where the system's coarse monotonic clock ticks every ms (as on CI) it reads that one, which lags the
 * precise one by up to 1 ms. So the loop's clock may stand up to almost 2 ms behind `performance.now()` when a timer is
 * set and need not when it fires (CI measured 18.41 ms for a 20 ms timer).
 */
interface Subject {
  name: string;
  earlyMs: number;
  make(): { clock: Clock; pass(ms: number, until: Promise<unknown>): Promise<unknown> };
}

const SUBJECTS: Subject[] = [
  { name: "the real clock", earlyMs: 2, make: () => ({ clock: REAL_CLOCK, pass: (_ms, until) => until }) },
  {
    name: "the manual clock",
    earlyMs: 0,
    make: () => {
      const manual = manualClock();
      return {
        clock: manual.clock,
        pass: (ms, until) => {
          manual.advance(ms);
          return until;
        },
      };
    },
  },
];

/** A timer of `ms` on `clock` and the promise of the monotonic time it fired at. */
function firedAt(clock: Clock, ms: number): { at: Promise<number>; count: () => number; cancel: () => void } {
  let count = 0;
  let resolve!: (at: number) => void;
  const at = new Promise<number>((r) => (resolve = r));
  const cancel = clock.timer(ms, () => {
    count++;
    resolve(clock.now());
  });
  return { at, count: () => count, cancel };
}

for (const subject of SUBJECTS) {
  test(`time contract, ${subject.name}: a timer fires once, after its time and not before`, async () => {
    const { clock, pass } = subject.make();
    const started = clock.now();
    const timer = firedAt(clock, 20);
    assert.equal(timer.count(), 0, "not at once");
    const at = (await pass(20, timer.at)) as number;
    assert.ok(at - started >= 20 - subject.earlyMs, `fired ${at - started} ms after it was set, its time is 20 ms`);
    const later = firedAt(clock, 10);
    await pass(10, later.at);
    assert.equal(timer.count(), 1, "once");
  });

  test(`time contract, ${subject.name}: a timer cancelled does not fire, and cancelling twice or after it fired is harmless`, async () => {
    const { clock, pass } = subject.make();
    const cancelled = firedAt(clock, 10);
    cancelled.cancel();
    const sentinel = firedAt(clock, 30);
    await pass(30, sentinel.at);
    assert.equal(cancelled.count(), 0);
    cancelled.cancel();
    sentinel.cancel();
    assert.equal(sentinel.count(), 1);
  });

  test(`time contract, ${subject.name}: timers fire in the order of their time`, async () => {
    const { clock, pass } = subject.make();
    const order: number[] = [];
    let done!: () => void;
    const last = new Promise<void>((r) => (done = r));
    clock.timer(30, () => {
      order.push(30);
      done();
    });
    clock.timer(10, () => order.push(10));
    clock.timer(20, () => order.push(20));
    await pass(30, last);
    assert.deepEqual(order, [10, 20, 30]);
  });

  test(`time contract, ${subject.name}: the monotonic now never goes back and has moved on by each timer's time`, async () => {
    const { clock, pass } = subject.make();
    const readings = [clock.now()];
    let done!: () => void;
    const last = new Promise<void>((r) => (done = r));
    for (const ms of [5, 10, 15, 20]) {
      clock.timer(ms, () => {
        readings.push(clock.now(), clock.now());
        if (ms === 20) done();
      });
    }
    await pass(20, last);
    readings.push(clock.now());
    for (let i = 1; i < readings.length; i++) {
      assert.ok(readings[i]! >= readings[i - 1]!, `reading ${i} went back: ${readings.join(", ")}`);
    }
    const moved = readings.at(-1)! - readings[0]!;
    assert.ok(moved >= 20 - subject.earlyMs, `moved on ${moved} ms, at least 20`);
  });

  test(`time contract, ${subject.name}: the wall clock is a valid date`, () => {
    const { clock } = subject.make();
    const wall = clock.wall();
    assert.ok(wall instanceof Date);
    assert.ok(Number.isFinite(wall.getTime()));
  });
}

test("real clock: its timer fires when Node's timer fires, as tests that replace setTimeout (mock.timers) rely on", (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  let fired = 0;
  REAL_CLOCK.timer(30_000, () => fired++);
  mock.timers.tick(29_999);
  assert.equal(fired, 0);
  mock.timers.tick(1);
  assert.equal(fired, 1, "fired with Node's timer, though performance.now() has not moved on 30 s");
});

test("manual clock: it moves only when the test advances it, also its wall clock, and a timer it never passes never fires", async () => {
  const manual = manualClock({ now: 1_000, wall: Date.parse("2026-01-01T00:00:00.000Z") });
  let fired = 0;
  manual.clock.timer(10, () => fired++);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(manual.clock.now(), 1_000);
  assert.equal(manual.clock.wall().toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(fired, 0, "never advanced, so later never fires");
  manual.advance(9);
  assert.equal(fired, 0);
  assert.equal(manual.clock.now(), 1_009);
  assert.equal(manual.clock.wall().toISOString(), "2026-01-01T00:00:00.009Z");
  manual.advance(1);
  assert.equal(fired, 1);
  assert.equal(manual.pending(), 0);
});

test("manual clock: advancing fires due timers in the order of their time, ties in the order they were set, each at its own time, also timers a fired one sets within the span", () => {
  const manual = manualClock();
  const { clock } = manual;
  const fired: string[] = [];
  const at = (name: string) => () => fired.push(`${name}@${clock.now()}`);
  clock.timer(30, at("c"));
  clock.timer(10, at("a"));
  clock.timer(10, at("b"));
  clock.timer(15, () => {
    at("d")();
    clock.timer(5, at("e"));
    clock.timer(50, at("f"));
  });
  const cancelled = clock.timer(20, at("cancelled"));
  clock.timer(12, cancelled);
  manual.advance(40);
  assert.deepEqual(fired, ["a@10", "b@10", "d@15", "e@20", "c@30"]);
  assert.equal(clock.now(), 40, "the clock ends where it was advanced to");
  assert.equal(manual.pending(), 1, "the timer set for 65 waits");
  manual.advance(25);
  assert.deepEqual(fired.at(-1), "f@65");
});
