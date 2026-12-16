// Ported from Switchboard's `test/time-limits.test.ts`; the issue, ticket and spec numbers below are Switchboard's.
// Stage 1 with a Paseo call that never settles: every call has the plugin's time limit for Paseo
// calls, a call over it counts as failed and takes the fail-closed path of spec #1 "Stage 1: decision
// table" (issue #14). The limit is injected small; the handler must settle well within a second.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { settle, settlesWithin, until, waitAsLongAgain } from "./harness";
import { listenerStatusRpc, setTokenRpc, takeoverImportRpc, tokenStatusRpc } from "../shared/switchboard/rpc";
import { createHost, startPart, SWITCHBOARD_DIRS, type Host, type PacedCall } from "./switchboard/harness";
import { propertyOptions } from "./switchboard/property";
import { addRun, archivedAgents, archivedWorkspaces, fireTurn, open, runRecord, NOW, start, turnAfter } from "./switchboard/runs";

const LIMIT_MS = 40;
/** Far above the limit times the calls one event makes, far below "forever". */
const DEADLINE_MS = 1_000;

function startLimited(t: TestContext): Promise<Host> {
  return start(t, undefined, { limits: { paseoCallMs: LIMIT_MS } });
}

/** Fails the test when `promise` has not settled by the deadline; a rejection counts as settled. */
const settles = <T>(promise: Promise<T>, what: string) => settlesWithin(promise, what, DEADLINE_MS);

/** Fires `agent.turn.after` and fails the test when the handler has not settled by the deadline. */
async function fireSettles(host: Host, event: unknown): Promise<void> {
  const result = await settles(host.fire("agent.turn.after", event), "the agent.turn.after handler");
  assert.ok("value" in result, "the handler never throws");
}

/** The run's log lines: none may carry an error message or answer text. */
function runLines(host: Host): string[] {
  const lines = host.logs.filter((l) => l.includes("run-1"));
  for (const line of lines) assert.ok(!/no answer from Paseo|within \d+ ms/.test(line), `error message in the log: ${line}`);
  return lines;
}

test("a refresh that never settles: nothing happens, and the next event for the run is handled", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.refresh = true;
  await fireSettles(host, turnAfter(run));
  assert.equal(host.ops("agent.setMetadata").length, 0);
  assert.deepEqual(archivedAgents(host), []);
  runLines(host);

  host.hang.refresh = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"]);
});

test("a settings read that never settles: nothing happens, and the next event for the run is handled", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.settingsRead = true;
  await fireSettles(host, turnAfter(run));
  assert.equal(host.ops("agent.setMetadata").length, 0);
  assert.deepEqual(archivedAgents(host), []);
  runLines(host);

  host.hang.settingsRead = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("a timeline read that never settles is row 4: marked skipped, nothing else, and the next event finds the run record", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.timeline = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "skipped", at: NOW });
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /skipped \(timeline-unreadable\)/);

  host.hang.timeline = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal(host.ops("agent.setMetadata").length, 1);
});

test("a run record write that never settles: nothing else happens, and the next event for the run is handled", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.setMetadata = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /run record/);

  host.hang.setMetadata = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("an agent archive that never settles is logged once and not retried; the next event finds the run record", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.archiveAgent = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /archive failed and is not retried/);

  host.hang.archiveAgent = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"], "one archive call, no retry");
  assert.equal(runLines(host).length, 1);
});

test("an agent list that never settles: the run is archived, its workspace kept, and the next event finds the run record", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.listAgents = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /workspace ws-run-1 kept, its agents could not be listed/);

  host.hang.listAgents = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), [], "not retried");
  assert.equal(runLines(host).length, 1);
});

test("a workspace archive that never settles is logged once and not retried; the next event finds the run record", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.archiveWorkspace = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /workspace ws-run-1 archive failed/);

  host.hang.archiveWorkspace = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"], "one archive call, no retry");
  assert.equal(runLines(host).length, 1);
});

test("a push that never settles is logged once without answer text and not retried; the next event finds the run record", async (t) => {
  const host = await startLimited(t);
  const run = addRun(host, { says: "3 deadline reply\nACME contract expires on Friday" });
  host.hang.notify = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
  assert.deepEqual(archivedAgents(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /reported; push failed, not retried/);
  assert.ok(!host.logs.some((l) => /ACME|deadline/i.test(l)), host.logs.join("\n"));

  host.hang.notify = false;
  await fireSettles(host, turnAfter(run));
  assert.equal(host.ops("notifications.send").length, 1, "one push, no retry");
  assert.equal(runLines(host).length, 1);
});

const FAILURES: Array<{ call: string; says: string; message: string; arrange(host: Host): void }> = [
  { call: "refresh", says: "silent", message: "Paseo said ACME-ERR", arrange: (h) => (h.fail.refresh = new Error("Paseo said ACME-ERR")) },
  { call: "run record write", says: "silent", message: "Paseo said ACME-ERR", arrange: (h) => (h.fail.setMetadata = new Error("Paseo said ACME-ERR")) },
  { call: "agent archive", says: "silent", message: "agent archive failed", arrange: (h) => (h.fail.archiveAgent = true) },
  { call: "workspace archive", says: "silent", message: "workspace archive failed", arrange: (h) => (h.fail.archiveWorkspace = true) },
  { call: "push", says: "Found two new items.", message: "notification service unavailable", arrange: (h) => (h.notify.result = "throw") },
];

for (const failure of FAILURES) {
  test(`a failed ${failure.call} is logged in one line with fixed words, without the error's message`, async (t) => {
    const host = await startLimited(t);
    const run = addRun(host, { says: failure.says });
    failure.arrange(host);
    await fireSettles(host, turnAfter(run));
    const lines = runLines(host);
    assert.equal(lines.length, 1, host.logs.join("\n"));
    assert.ok(!lines[0]!.includes(failure.message), lines[0]);
    assert.match(lines[0]!, /\berror\b/);
  });
}

test("the schedule list with an agent list that never settles answers within the limit without runs, and the next call reads them", async (t) => {
  const host = await startLimited(t);
  addRun(host, { scheduleId: "sched-9" });
  host.hang.listAgents = true;
  const result = await settles(host.rpc("agent-vault.sb.schedules", {}), "the schedules RPC");
  assert.ok("value" in result);
  assert.equal((result.value as { runsRead: boolean }).runsRead, false);
  host.hang.listAgents = false;
  assert.equal(((await host.rpc("agent-vault.sb.schedules", {})) as { runsRead: boolean }).runsRead, true);
});

test("the schedule list over many pages, each just inside the limit for one call, answers within the RPC's one limit", async (t) => {
  const RPC_MS = 400;
  const host = await start(t, undefined, { limits: { paseoCallMs: 150, rpcMs: RPC_MS } });
  // The fake lists two agents per page: ten runs make five pages of 120 ms each, 600 ms in all.
  for (let i = 0; i < 10; i++) addRun(host, { id: `run-${i}`, scheduleId: `sched-${i}` });
  host.slowMs.listAgents = 120;
  const started = Date.now();
  const answer = (await host.rpc("agent-vault.sb.schedules", {})) as { runsRead: boolean };
  const took = Date.now() - started;
  assert.equal(answer.runsRead, false);
  assert.ok(took < RPC_MS + 150, `answered after ${took} ms`);
});

// The turn handler's one time limit (IT manager, 2026-12-13): stage 1 and archive when done together never hold
// Paseo's other `agent.turn.after` handlers longer than `turnAfterMs`, whatever the limit for one call.
test("the turn handler ends within its own time limit, even when every Paseo call may take far longer", async (t) => {
  const TURN_MS = 150;
  const host = await start(t, undefined, { limits: { paseoCallMs: 5_000, turnAfterMs: TURN_MS } });
  const run = addRun(host, { says: "silent" });
  host.hang.refresh = true;
  const started = Date.now();
  await fireSettles(host, turnAfter(run));
  const took = Date.now() - started;
  assert.ok(took < TURN_MS + 300, `the handler took ${took} ms`);
  assert.deepEqual(archivedAgents(host), []);
  runLines(host);
});

test("reads that each answer within the limit for one call, but together run over the turn's limit, archive nothing", async (t) => {
  const TURN_MS = 200;
  const host = await start(t, undefined, { limits: { paseoCallMs: 5_000, turnAfterMs: TURN_MS } });
  const run = addRun(host, { says: "silent" });
  // Every Paseo call answers PACE_MS late: the run's decision alone takes three reads.
  const PACE_MS = 120;
  host.paced.by = async () => {
    await settle(PACE_MS);
  };
  const started = Date.now();
  await fireSettles(host, turnAfter(run));
  const took = Date.now() - started;
  assert.ok(took < TURN_MS + 300, `the handler took ${took} ms`);
  host.paced.by = null;
  // Anything still under way when the limit passed gets no time left for its reads: twice the handler's
  // time, and at least the three reads after it, would let them end and archive.
  await waitAsLongAgain(took, { times: 2, atLeastMs: 3 * PACE_MS });
  assert.deepEqual(archivedAgents(host), []);
});

test("a wall clock set back during the turn gives its reads no more time: they still archive nothing", async (t) => {
  const TURN_MS = 200;
  const PACE_MS = 120;
  const host = await start(t, undefined, { limits: { paseoCallMs: 5_000, turnAfterMs: TURN_MS } });
  const run = addRun(host, { says: "silent" });
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
  });
  // The first Paseo call sets the wall clock back by a minute; every call answers PACE_MS late.
  let setBack = false;
  host.paced.by = async () => {
    if (!setBack) {
      setBack = true;
      Date.now = () => realNow() - 60_000;
    }
    await settle(PACE_MS);
  };
  const started = performance.now();
  await fireSettles(host, turnAfter(run));
  const took = performance.now() - started;
  assert.ok(took < TURN_MS + 300, `the handler took ${took} ms`);
  host.paced.by = null;
  await waitAsLongAgain(took, { times: 2, atLeastMs: 6 * PACE_MS });
  Date.now = realNow;
  assert.deepEqual(archivedAgents(host), []);
});

/** The Paseo writes of stage 1, as the fake host names the calls it paces. */
const WRITE_OPS = new Set(["agent.setMetadata", "agent.archive", "workspace.archive", "notifications.send"]);
/** Room for timers on a busy machine: a call that begins at the turn's limit, a handler that ends right after its bound. */
const TIMER_SLACK_MS = 25;

/**
 * Fires the run's turn end (`fireTurn`): each call of the turn takes the ms `durationOf` says (null: it never
 * answers). Answers how long the handler took and when each call began, in ms after the handler was called.
 */
async function timedTurn(host: Host, event: unknown, durationOf: (call: PacedCall) => number | null) {
  const begun: Array<{ op: string; at: number }> = [];
  const started = performance.now();
  const answered = settlesWithin(
    fireTurn(host, event, async (call) => {
      begun.push({ op: call.op, at: performance.now() - started });
      const ms = durationOf(call);
      if (ms === null) return new Promise<void>(() => undefined);
      if (ms > 0) await settle(ms);
    }),
    "the agent.turn.after handler",
    DEADLINE_MS,
  );
  const result = await answered;
  assert.ok("value" in result, "the handler never throws");
  return { took: performance.now() - started, begun };
}

// S2-1 of the final review: reads that answer at once after the turn's limit once still got 1 ms each, so stage 1
// decided and wrote on, one write after another, past the handler's bound.
test("SR8: with fast reads and slow writes, no call begins after turnAfterMs and the turn handler ends within turnAfterMs and one write", async (t) => {
  const TURN_MS = 80;
  const CALL_MS = 100;
  const WRITE_MS = 90;
  const host = await start(t, undefined, { limits: { paseoCallMs: CALL_MS, turnAfterMs: TURN_MS } });
  const run = addRun(host, { says: "silent" });
  const { took, begun } = await timedTurn(host, turnAfter(run), (call) => (WRITE_OPS.has(call.op) ? WRITE_MS : 0));
  const late = begun.filter((call) => call.at > TURN_MS + TIMER_SLACK_MS);
  assert.deepEqual(late, [], `calls began after the turn's limit of ${TURN_MS} ms: ${JSON.stringify(begun)}`);
  assert.ok(took <= TURN_MS + CALL_MS + TIMER_SLACK_MS, `the handler took ${Math.round(took)} ms, its bound is ${TURN_MS + CALL_MS} ms`);
});

test("SR8 (random durations of each read and write): no call begins after turnAfterMs and the turn handler ends within turnAfterMs and one write", async (t) => {
  const TURN_MS = 60;
  const CALL_MS = 80;
  // A call answers at once, soon, around the turn's limit, around the limit for one call, or never; reads answer at
  // once more often, as a Paseo that answers reads at once and writes slowly once let stage 1 write on past its bound.
  const duration = (atOnce: number) =>
    fc.oneof(
      { arbitrary: fc.constant<number | null>(0), weight: atOnce },
      { arbitrary: fc.constantFrom<number | null>(2, 20, TURN_MS - 5, TURN_MS + 5, CALL_MS - 10, CALL_MS + 20, null), weight: 3 },
    );
  const durations = (atOnce: number) => fc.array(duration(atOnce), { minLength: 12, maxLength: 12 });
  const options = propertyOptions();
  // Each run starts the part and waits out the turn: a few runs by default, as many as FC_RUNS asks for when it is set.
  const numRuns = process.env.FC_RUNS ? options.numRuns : 20;
  t.diagnostic(`seed ${options.seed}, ${numRuns} runs`);
  await fc.assert(
    fc.asyncProperty(durations(6), durations(1), fc.constantFrom("silent", "The report."), async (reads, writes, says) => {
      const part = await open(undefined, { limits: { paseoCallMs: CALL_MS, turnAfterMs: TURN_MS } });
      try {
        const run = addRun(part.host, { says });
        const next = { read: 0, write: 0 };
        const { took, begun } = await timedTurn(part.host, turnAfter(run), (call) =>
          WRITE_OPS.has(call.op) ? writes[next.write++ % writes.length]! : reads[next.read++ % reads.length]!,
        );
        assert.ok(took <= TURN_MS + CALL_MS + TIMER_SLACK_MS, `the handler took ${Math.round(took)} ms, its bound is ${TURN_MS + CALL_MS} ms`);
        const late = begun.filter((call) => call.at > TURN_MS + TIMER_SLACK_MS);
        assert.deepEqual(late, [], `calls began after the turn's limit of ${TURN_MS} ms: ${JSON.stringify(begun)}`);
      } finally {
        await part.close();
      }
    }),
    { seed: options.seed, numRuns },
  );
});

// B-R1 of the final review: an RPC's limit once gave each read after it 1 ms, so an RPC that waited past its limit (a
// takeover queued behind one, a token set behind a settings apply that hangs) still read at once and wrote.
const RPC_MS = 200;

/** Switchboard's files on `host`, from the valid fixture. */
function withSwitchboard(host: Host): void {
  const fixtures = join(import.meta.dirname, "fixtures", "switchboard");
  cpSync(join(fixtures, "valid"), host.dir, { recursive: true });
  for (const dir of ["plugin-settings", "plugin-data", ...SWITCHBOARD_DIRS]) chmodSync(join(host.dir, dir), 0o700);
  for (const dir of SWITCHBOARD_DIRS) for (const name of readdirSync(join(host.dir, dir))) chmodSync(join(host.dir, dir, name), 0o600);
}

/**
 * From `hang()` on, the next settings read never answers; every other one answers at once. Records when each read
 * after `hang()` began (`performance.now()`), the one held first.
 */
function settingsReads(host: Host) {
  let hangNext = false;
  let watching = false;
  const begun: number[] = [];
  host.paced.by = async (call) => {
    if (call.op !== "settings.read" || !watching) return;
    begun.push(performance.now());
    if (hangNext) {
      hangNext = false;
      return new Promise<void>(() => undefined);
    }
  };
  return {
    hang() {
      hangNext = true;
      watching = true;
    },
    begun,
  };
}

/**
 * Calls an RPC and notes when it started. The fake host calls the handler at once, and the handler starts the RPC's
 * time limit before its first await, so the limit ends no later than `started + RPC_MS`: a read that begins then or
 * later began after the RPC's own limit. Measured from each RPC's own start, not from a moment before it, as a read
 * just inside the limit of an RPC that started a little later is one the code allows.
 */
function rpcFrom(host: Host, name: string, input: unknown): { outcome: Promise<"ok" | "refused">; started: number } {
  const outcome = host.rpc(name, input).then(
    () => "ok" as const,
    () => "refused" as const,
  );
  return { outcome, started: performance.now() };
}

/** The reads among `begun` that began at or after the limit of the RPC started at `started`, in ms after that start. */
const pastLimit = (begun: readonly number[], started: number): string[] =>
  begun.filter((at) => at >= started + RPC_MS).map((at) => (at - started).toFixed(1));

/**
 * Starts the part with `RPC_MS` and waits until its start's settings apply has ended, so the reads a test records
 * are its RPCs' alone: the apply's read once began after `hang()` on a busy machine and counted as an RPC's.
 */
async function rpcPart(t: TestContext, host: Host): Promise<void> {
  await startPart(t, { host, settings: {}, deps: { limits: { rpcMs: RPC_MS, paseoCallMs: 5_000 } } });
  await until(
    async () => ((await host.rpc(listenerStatusRpc.name, {})) as { state: string }).state !== "pending",
    "the start's settings apply has ended",
  );
}

test("an RPC that waits past its limit in the takeover queue reads nothing after it and writes nothing", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  await rpcPart(t, host);
  const reads = settingsReads(host);
  reads.hang();
  // The first import holds the takeover queue with a read that never answers, until its limit; the second waits
  // behind it. The first read is the first import's; every later one is the second's, as the first never reads again.
  const first = rpcFrom(host, takeoverImportRpc.name, {});
  const second = rpcFrom(host, takeoverImportRpc.name, {});
  const outcomes = await Promise.all([first.outcome, second.outcome]);
  const [held, ...rest] = reads.begun;
  assert.ok(held !== undefined, "the first import read the settings");
  assert.deepEqual(pastLimit([held], first.started), [], "the first import's read began after its limit");
  assert.deepEqual(pastLimit(rest, second.started), [], `the second import's reads began after its limit, ms after its start`);
  assert.deepEqual(outcomes, ["refused", "refused"]);
  assert.equal(existsSync(join(host.dir, "data", "switchboard", "takeover.json")), false, "no takeover record written");
});

test("an RPC whose wait for the settings applies runs out reads nothing after its limit and stores no token", async (t) => {
  const host = createHost();
  await rpcPart(t, host);
  const reads = settingsReads(host);
  reads.hang();
  // The apply's settings read hangs, so the RPC's wait for it runs out. That read is the apply's; every later one is
  // the RPC's, as the apply waits on its own read and the next apply waits behind it.
  void host.setSettings({});
  const token = rpcFrom(host, setTokenRpc.name, { token: "tok" });
  const outcome = await token.outcome;
  assert.deepEqual(pastLimit(reads.begun.slice(1), token.started), [], "the RPC's reads began after its limit, ms after its start");
  assert.equal(outcome, "refused");
  assert.equal(((await host.rpc(tokenStatusRpc.name, {})) as { set: boolean }).set, false, "no token hash written");
});
