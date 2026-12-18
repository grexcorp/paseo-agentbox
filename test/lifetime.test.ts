// The plugin's lifetime (`server/lifetime.ts`), through its interface only, on a clock the test moves: its deadlines
// (no floor once one has run out, and only `cleanup` gives time after it), its bounded waits, its scheduled tasks, its
// stop and the hook bounds it measures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DeadlineError } from "../server/deadline";
import { Lifetime } from "../server/lifetime";
import { manualClock } from "./manual-clock";

const settled = async <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

test("deadline: what is left and each call's limit shrink with the clock, and the limit is never more than the cap", () => {
  const { clock, advance } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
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
  const { clock, advance } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
  advance(100);
  assert.equal(deadline.passed, true);
  assert.equal(deadline.left(), 0);
  assert.throws(() => deadline.limit(1_000), DeadlineError);
  advance(5_000);
  assert.equal(deadline.left(), 0);
  assert.throws(() => deadline.limit(1), DeadlineError);
});

test("deadline: run starts no call after the deadline and rejects at once", async () => {
  const { clock, advance } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
  advance(101);
  let called = false;
  const result = await settled(deadline.run(1_000, async () => (called = true)));
  assert.equal(called, false, "the call was not started");
  assert.ok("error" in result && result.error instanceof DeadlineError);
});

test("deadline: run races a call started in time against the deadline's end and against its own cap", async () => {
  const { clock, advance } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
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
  const { clock } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
  assert.equal(await deadline.run(50, async () => 7), 7);
  const failure = new Error("own");
  const result = await settled(deadline.run(50, () => Promise.reject(failure)));
  assert.ok("error" in result && result.error === failure);
});

test("deadline: a signal is already aborted after the deadline, and aborts at the smaller of its cap and the deadline before it", () => {
  const { clock, advance } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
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
  const { clock, advance } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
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
  const { clock } = manualClock();
  const deadline = new Lifetime({ clock: { ...clock, timer: (_ms, f) => ((fire = f), () => undefined) } }).deadline(
    100,
  );
  const waiting = settled(deadline.run(Infinity, () => new Promise<never>(() => undefined)));
  fire();
  assert.equal(deadline.passed, true);
  const result = await waiting;
  assert.ok("error" in result && result.error instanceof DeadlineError);
});

test("deadline: a deadline that never runs out leaves each call its own cap", async () => {
  const { clock, advance } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(Infinity);
  advance(1e9);
  assert.equal(deadline.limit(30), 30);
  const result = settled(deadline.run(30, () => new Promise<never>(() => undefined)));
  advance(30);
  const capped = await result;
  assert.ok("error" in capped && capped.error instanceof DeadlineError);
});

test("deadline: released, its timer is let go, and a call under it still ends at the deadline", async () => {
  const { clock, advance, pending } = manualClock({ now: 1_000 });
  const deadline = new Lifetime({ clock }).deadline(100);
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
    const deadline = new Lifetime().deadline(50);
    Date.now = () => realNow() - 60_000;
    const before = deadline.left();
    assert.ok(before <= 50 && before > 0, `left ${before}`);
  } finally {
    Date.now = realNow;
  }
});

test("lifetime: a bounded wait on outside work ends at its deadline, rejecting or resolving as the caller says", async () => {
  const { clock, advance } = manualClock();
  const lifetime = new Lifetime({ clock });
  const never = new Promise<never>(() => undefined);
  const late = new Error("not in time");
  const rejecting = settled(lifetime.wait(never, lifetime.deadline(100), { reject: () => late }));
  const resolving = settled(lifetime.wait(never, lifetime.deadline(100), { resolve: "gave up" }));
  advance(99);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(await Promise.race([rejecting, "waiting"]), "waiting", "not before its deadline");
  advance(1);
  assert.deepEqual(await rejecting, { error: late });
  assert.deepEqual(await resolving, { value: "gave up" });
});

test("lifetime: a bounded wait gives the work's answer or own error in time, and once its deadline has passed ends at once", async () => {
  const { clock, advance } = manualClock();
  const lifetime = new Lifetime({ clock });
  const deadline = lifetime.deadline(100);
  assert.equal(await lifetime.wait(Promise.resolve(7), deadline, { reject: () => new Error("late") }), 7);
  const own = new Error("own");
  assert.deepEqual(await settled(lifetime.wait(Promise.reject(own), deadline, { resolve: 0 })), { error: own });
  const ownLimit = new DeadlineError(5);
  assert.deepEqual(await settled(lifetime.wait(Promise.reject(ownLimit), deadline, { resolve: 0 })), {
    error: ownLimit,
  });
  advance(100);
  // The work is outside: it may fail after the wait has ended, which goes unseen.
  const failsLater = new Promise<never>((_, reject) => setImmediate(() => reject(new Error("after"))));
  assert.equal(await lifetime.wait(failsLater, deadline, { resolve: "passed" }), "passed");
  await new Promise<void>((resolve) => setImmediate(resolve));
});

test("lifetime: a one-off task runs once at its time, a repeating one at each of its times, each can be cancelled, and both end with the stop", () => {
  const { clock, advance, pending } = manualClock();
  const lifetime = new Lifetime({ clock });
  const ran: string[] = [];
  lifetime.later(100, () => ran.push(`once at ${clock.now()}`));
  lifetime.every(40, () => ran.push(`every at ${clock.now()}`));
  const cancel = lifetime.later(50, () => ran.push("cancelled"));
  cancel();
  advance(99);
  assert.deepEqual(ran, ["every at 40", "every at 80"]);
  advance(21);
  assert.deepEqual(ran, ["every at 40", "every at 80", "once at 100", "every at 120"]);
  const cancelEvery = lifetime.every(10, () => ran.push("cancelled every"));
  cancelEvery();
  lifetime.later(200, () => ran.push("after the stop began"));
  lifetime.begin();
  lifetime.later(1, () => ran.push("set after the stop began"));
  lifetime.every(1, () => ran.push("set after the stop began"));
  advance(1_000);
  assert.deepEqual(ran, ["every at 40", "every at 80", "once at 100", "every at 120"]);
  assert.equal(pending(), 0, "no timer left");
});
