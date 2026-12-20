// The plugin's lifetime (`server/lifetime.ts`), through its interface only, on a clock the test moves: its deadlines
// (no floor once one has run out, and only `cleanup` gives time after it), its bounded waits, its scheduled tasks, its
// stop and the hook bounds it measures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Deadline, DeadlineError } from "../server/deadline";
import { anySignal, Lifetime, type Registration } from "../server/lifetime";
import { boundPassedText, BOUND_SLACK_MS, PluginStoppedError, type PaseoCalls } from "../server/stop";
import { statusRpc } from "../shared/rpc";
import { createHarness } from "./harness";
import { workspace } from "./fake-host";
import { manualClock } from "./manual-clock";

const settled = async <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

/** Lets what is due run: the measuring of a hook's bound looks once the timers that fired with it have run. */
const looked = () => new Promise<void>((resolve) => setImmediate(resolve));
const never = () => new Promise<never>(() => undefined);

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

test("deadline: a time that is no number or minus infinity gives a deadline already run out, never one without end", async () => {
  const { clock } = manualClock({ now: 1_000 });
  for (const ms of [NaN, -Infinity]) {
    const deadline = new Lifetime({ clock }).deadline(ms);
    assert.equal(deadline.passed, true, `deadline(${ms}) has run out`);
    assert.equal(deadline.left(), 0);
    assert.throws(() => deadline.limit(30), DeadlineError);
    let called = false;
    const result = await settled(deadline.run(30, () => ((called = true), Promise.resolve("ran"))));
    assert.ok("error" in result && result.error instanceof DeadlineError);
    assert.equal(called, false, `deadline(${ms}) starts no call`);
  }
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

test("lifetime: a deadline also ended by a signal runs out once the signal aborts or its time passes, at once when the signal already has", async () => {
  const { clock, advance } = manualClock();
  const lifetime = new Lifetime({ clock });
  const hand = new AbortController();
  const byHand = lifetime.deadline(Infinity, hand.signal);
  const byTime = lifetime.deadline(100, new AbortController().signal);
  const waiting = settled(lifetime.wait(never(), byHand, { resolve: "ended by hand" }));
  const signal = byHand.signal(Infinity);
  advance(1_000_000);
  assert.equal(byHand.passed, false, "a signal that has not aborted leaves it open");
  assert.equal(byTime.passed, true, "its own time still ends it");
  hand.abort();
  assert.equal(byHand.passed, true);
  assert.equal(signal.aborted, true, "a call's signal under it aborts with it");
  assert.deepEqual(await waiting, { value: "ended by hand" });
  assert.equal(lifetime.deadline(100, hand.signal).passed, true, "ended at once by a signal already aborted");
});

test("deadline: one that ends only with a signal bounds a wait until the signal aborts, and lets go of the signal when released", async () => {
  const hand = new AbortController();
  const deadline = Deadline.until(hand.signal);
  const waiting = settled(deadline.wait(never(), { reject: () => new Error("aborted") }));
  assert.equal(await deadline.wait(Promise.resolve(3), { resolve: 0 }), 3);
  hand.abort();
  assert.deepEqual(await waiting, { error: new Error("aborted") });
  const other = new AbortController();
  const released = Deadline.until(other.signal);
  released.release();
  other.abort();
  assert.equal(released.passed, false, "released, it no longer listens");
});

test("lifetime: within waits on work for its time on the lifetime's clock and lets go of its timer once the work has answered", async () => {
  const { clock, advance, pending } = manualClock();
  const lifetime = new Lifetime({ clock });
  assert.equal(await lifetime.within(100, Promise.resolve("in time"), { resolve: "late" }), "in time");
  assert.equal(pending(), 0, "no timer left behind");
  const waiting = settled(lifetime.within(100, never(), { reject: () => new Error("late") }));
  advance(100);
  assert.deepEqual(await waiting, { error: new Error("late") });
  assert.equal(pending(), 0);
});

test("lifetime: a bounded wait on work it starts starts it only while its deadline has not passed", async () => {
  const { clock, advance } = manualClock();
  const lifetime = new Lifetime({ clock });
  const deadline = lifetime.deadline(100);
  let started = 0;
  const work = () => {
    started++;
    return Promise.resolve("answered");
  };
  assert.equal(await lifetime.wait(work, deadline, { resolve: "late" }), "answered");
  advance(100);
  assert.equal(await lifetime.wait(work, deadline, { resolve: "late" }), "late");
  await assert.rejects(lifetime.wait(work, deadline, { reject: () => new Error("late") }), /^Error: late$/);
  assert.equal(started, 1, "not started once the deadline has passed");
});

test("lifetime: a one-off task runs once at its time, a repeating one at each of its times, each can be cancelled, and both end with the stop", () => {
  const { clock, advance, pending } = manualClock();
  const lifetime = new Lifetime({ clock });
  const owned = lifetime.own("begin", () => undefined);
  const ran: string[] = [];
  owned.later(100, () => ran.push(`once at ${clock.now()}`));
  owned.every(40, () => ran.push(`every at ${clock.now()}`));
  const cancel = owned.later(50, () => ran.push("cancelled"));
  cancel();
  advance(99);
  assert.deepEqual(ran, ["every at 40", "every at 80"]);
  advance(21);
  assert.deepEqual(ran, ["every at 40", "every at 80", "once at 100", "every at 120"]);
  const cancelEvery = owned.every(10, () => ran.push("cancelled every"));
  cancelEvery();
  owned.later(200, () => ran.push("after the stop began"));
  lifetime.begin();
  owned.later(1, () => ran.push("set after the stop began"));
  owned.every(1, () => ran.push("set after the stop began"));
  advance(1_000);
  assert.deepEqual(ran, ["every at 40", "every at 80", "once at 100", "every at 120"]);
  assert.equal(pending(), 0, "no timer left");
});

test("lifetime: a task set further out than a timer can count waits the longest a timer can, and one set before now runs at once", () => {
  const { clock } = manualClock();
  const asked: number[] = [];
  const lifetime = new Lifetime({ clock: { ...clock, timer: (ms, fire) => (asked.push(ms), clock.timer(ms, fire)) } });
  const owned = lifetime.own("begin", () => undefined);
  owned.later(2 ** 31, () => undefined);
  owned.every(Number.MAX_SAFE_INTEGER, () => undefined);
  owned.later(-5, () => undefined);
  owned.every(-5, () => undefined);
  assert.deepEqual(asked, [2_147_483_647, 2_147_483_647, 0, 0]);
});

test("lifetime: once its stop has begun, every Paseo change and notification is refused, while reads still answer", async () => {
  const h = createHarness({});
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const lifetime = new Lifetime({ clock: manualClock().clock });
  const host = lifetime.host(h.server);
  let paseo!: PaseoCalls;
  host.handle(statusRpc, (_input, context) => {
    paseo = context.paseo;
    return null as never;
  });
  await h.rpc(statusRpc.name, {});
  assert.equal(lifetime.begun, false);
  lifetime.begin();
  assert.equal(lifetime.begun, true);
  await assert.rejects(paseo.workspaces.ref("ws-a").setMetadata({ a: "b" } as never), PluginStoppedError);
  await assert.rejects(host.notify({ title: "t", body: "b" }), PluginStoppedError);
  await paseo.workspaces.ref("ws-a").refresh();
});

test("lifetime: the stop runs its phases in order, each once every owner of the one before has ended, and then is over", async () => {
  const { clock } = manualClock();
  const lifetime = new Lifetime({ clock });
  const seen: string[] = [];
  const gates = new Map<string, () => void>();
  /** A step that notes when it starts and ends only once the test opens its gate. */
  const step = (name: string) => () => {
    seen.push(name);
    return new Promise<void>((resolve) => gates.set(name, resolve));
  };
  // Registered out of the order they run in: the phase decides, not the order of registration.
  lifetime.own("report", () => void seen.push("report"));
  lifetime.own("write", step("write a"));
  lifetime.own("revoke", step("revoke"));
  lifetime.own("read", step("read"));
  lifetime.own("write", step("write b"));
  lifetime.own("begin", () => void seen.push("begin"));
  let over = false;
  const stopped = lifetime.stopWithin(lifetime.deadline(1_800)).then(() => (over = true));
  await looked();
  assert.deepEqual(seen, ["begin", "read"]);
  assert.equal(lifetime.begun, true);
  gates.get("read")!();
  await looked();
  assert.deepEqual(seen, ["begin", "read", "revoke"]);
  gates.get("revoke")!();
  await looked();
  assert.deepEqual(seen, ["begin", "read", "revoke", "write a", "write b"], "the owners of a phase run side by side");
  gates.get("write a")!();
  await looked();
  assert.deepEqual(seen.at(-1), "write b", "the stop waits for every owner of the phase");
  gates.get("write b")!();
  await stopped;
  assert.deepEqual(seen, ["begin", "read", "revoke", "write a", "write b", "report"]);
  assert.equal(over, true);
  await assert.rejects(
    lifetime.land(() => Promise.resolve()),
    PluginStoppedError,
    "the stop is over once it returned",
  );
});

test("lifetime: an owner that hangs is cut at the stop's deadline, and the later phases still run, as does one whose step fails", async () => {
  const { clock, advance } = manualClock();
  const lifetime = new Lifetime({ clock });
  const seen: string[] = [];
  lifetime.own("read", () => {
    throw new Error("fails at once");
  });
  lifetime.own("read", () => Promise.reject(new Error("fails later")));
  lifetime.own("revoke", () => (seen.push("revoke"), never()));
  lifetime.own("write", (deadline) => void seen.push(`write, passed: ${deadline.passed}`));
  lifetime.own("report", () => void seen.push("report"));
  let over = false;
  const stopped = lifetime.stopWithin(lifetime.deadline(1_800)).then(() => (over = true));
  await looked();
  assert.deepEqual(seen, ["revoke"], "failing owners do not hold the stop");
  advance(1_799);
  await looked();
  assert.equal(over, false, "a hanging owner holds the stop until its deadline");
  advance(1);
  await stopped;
  assert.deepEqual(seen, ["revoke", "write, passed: true", "report"], "the later phases still run, past the deadline");
});

test("lifetime: an owner's begin step runs as the stop begins, at once for one that registers after it began, and only once", () => {
  const lifetime = new Lifetime({ clock: manualClock().clock });
  const seen: string[] = [];
  lifetime.own("begin", () => void seen.push("first"));
  assert.equal(seen.length, 0, "not before the stop begins");
  lifetime.begin();
  lifetime.begin();
  assert.deepEqual(seen, ["first"]);
  lifetime.own("begin", () => void seen.push("late"));
  assert.deepEqual(seen, ["first", "late"]);
});

test("lifetime: a step registered once the stop has started its phase runs at once and is not waited for", async () => {
  const lifetime = new Lifetime({ clock: manualClock().clock });
  const seen: string[] = [];
  lifetime.own("revoke", () => {
    lifetime.own("read", () => void seen.push("late read"));
    lifetime.own("revoke", () => (seen.push("late revoke"), never()));
    lifetime.own("write", () => void seen.push("write"));
  });
  await lifetime.stopWithin(lifetime.deadline(1_800));
  lifetime.own("report", () => void seen.push("after the stop"));
  assert.deepEqual(seen, ["late read", "late revoke", "write", "after the stop"]);
});

test("lifetime: a begin step that throws keeps no other owner from closing and the stop from running its phases", async () => {
  const lifetime = new Lifetime({ clock: manualClock().clock });
  const seen: string[] = [];
  lifetime.own("begin", () => {
    throw new Error("fails as the stop begins");
  });
  lifetime.own("begin", () => void seen.push("closed"));
  lifetime.own("revoke", () => void seen.push("revoke"));
  await lifetime.stopWithin(lifetime.deadline(1_800));
  assert.deepEqual(seen, ["closed", "revoke"]);
  lifetime.own("begin", () => {
    throw new Error("fails once the stop has begun");
  });
});

test("lifetime: a hook handler's bound is measured on the lifetime's clock, the one its deadline ends it on", async () => {
  const { clock, advance } = manualClock();
  const lines: string[] = [];
  const h = createHarness({});
  const host = new Lifetime({ clock, log: (line) => lines.push(line) }).host(h.server);
  host.addHook("agent.turn.after", () => never(), { budgetMs: 5_000, boundMs: 1_000 });
  host.addHook(
    "agent.turn.before",
    async (_event, { deadline }) => void (await deadline.run(Infinity, never).catch(() => undefined)),
    { budgetMs: 5_000, boundMs: 1_000 },
  );
  void h.runHook("agent.turn.after", {});
  const endsAtBound = h.runHook("agent.turn.before", {});
  advance(1_000);
  await endsAtBound;
  advance(BOUND_SLACK_MS - 1);
  await looked();
  assert.deepEqual(lines, [], "nothing before the bound and its slack have passed on the lifetime's clock");
  advance(1);
  await looked();
  assert.deepEqual(lines, [boundPassedText("agent.turn.after", 1_000)], "only the handler that outlived its bound");
});

test("lifetime: a hook handler that hands its work on answers at its bound on the lifetime's clock, and the stop waits for the work", async () => {
  const { clock, advance } = manualClock();
  const lines: string[] = [];
  const h = createHarness({});
  const lifetime = new Lifetime({ clock, log: (line) => lines.push(line) });
  let finish!: () => void;
  const work = new Promise<void>((resolve) => (finish = resolve));
  const owned = lifetime.own("begin", () => undefined);
  lifetime.host(h.server).addHook("agent.turn.after", () => owned.answerWithin(1_000, () => work), {
    budgetMs: 5_000,
    boundMs: 1_000,
  });
  let answered = false;
  const handled = h.runHook("agent.turn.after", {}).then(() => (answered = true));
  advance(999);
  await looked();
  assert.equal(answered, false, "the handler waits for its work while its bound has not passed");
  advance(1);
  await handled;
  advance(10_000);
  await looked();
  assert.deepEqual(lines, [], "a handler that answers at its bound keeps it");
  let over = false;
  const stopped = lifetime.stopWithin(lifetime.deadline(Infinity)).then(() => (over = true));
  await looked();
  assert.equal(over, false, "the stop waits for the work handed on");
  finish();
  await stopped;
});

test("lifetime: work that outlives a call starts only from an owner's registration, never from the lifetime itself", () => {
  const lifetime = new Lifetime({ clock: manualClock().clock });
  /** A part that takes the whole lifetime and tries to start work past a call: the typecheck refuses each line. */
  const part = (whole: Lifetime) => {
    // @ts-expect-error: background work is started only from the object `own` answers
    whole.background(() => Promise.resolve());
    // @ts-expect-error: as is a one-off task
    whole.later(1, () => undefined);
    // @ts-expect-error: as is a repeating one
    whole.every(1, () => undefined);
    // @ts-expect-error: and the signal of the stop's begin, which a part would hang its own work on
    void whole.signal;
    // @ts-expect-error: and a hook's answer within its bound, which hands its work on as background work
    void whole.answerWithin(1, () => Promise.resolve());
  };
  /** A part that starts background work: it takes a registration. */
  const registered = (registration: Registration) => registration.begun;
  // @ts-expect-error: the whole lifetime is no registration, so a part that takes one cannot be handed it instead
  const refused = () => registered(lifetime);
  assert.equal(typeof part, "function");
  assert.equal(typeof refused, "function");
  assert.equal(registered(lifetime.own("begin", () => undefined)), false);
});

test("lifetime: the stop's write phase begins once every call under way and the work it handed on have ended", async () => {
  const { clock } = manualClock();
  const h = createHarness({});
  const lifetime = new Lifetime({ clock });
  const owned = lifetime.own("begin", () => undefined);
  let finish!: () => void;
  const work = new Promise<void>((resolve) => (finish = resolve));
  lifetime.host(h.server).addHook("agent.turn.after", async () => owned.background(() => work), {
    budgetMs: 5_000,
    boundMs: 1_000,
  });
  await h.runHook("agent.turn.after", {});
  const seen: string[] = [];
  lifetime.own("revoke", () => void seen.push("revoke"));
  lifetime.own("write", () => void seen.push("write"));
  const stopped = lifetime.stopWithin(lifetime.deadline(Infinity));
  await looked();
  assert.deepEqual(seen, ["revoke"], "the writes wait for the work under way, which may hand in more");
  finish();
  await stopped;
  assert.deepEqual(seen, ["revoke", "write"]);
});

test("lifetime: a time limit as a signal aborts once its time has passed on the lifetime's clock", () => {
  const { clock, advance } = manualClock();
  const signal = new Lifetime({ clock }).timeoutSignal(100);
  advance(99);
  assert.equal(signal.aborted, false);
  advance(1);
  assert.equal(signal.aborted, true);
});

test("lifetime: a signal of several aborts once any of them does, at once when one already has, and lets go of them when released", () => {
  const first = new AbortController();
  const second = new AbortController();
  const either = anySignal([first.signal, undefined, second.signal]);
  assert.equal(either.signal.aborted, false);
  second.abort();
  assert.equal(either.signal.aborted, true);
  assert.equal(anySignal([second.signal]).signal.aborted, true, "aborted at once");
  const released = anySignal([first.signal]);
  released.release();
  first.abort();
  assert.equal(released.signal.aborted, false, "released, it no longer listens");
});
