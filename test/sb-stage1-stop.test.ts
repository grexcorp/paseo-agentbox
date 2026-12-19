// Stage 1 across the plugin's stop (SR11): from the moment the stop begins, stage 1 makes no Paseo change and sends no
// push, wherever in its flow the stop begins, and says so in its log with fixed words, never as a failure. The stop
// here begins and is not over yet: the window in which work under way still runs (P2) but changes nothing in Paseo
// (P1). Each case first runs the flow without a stop to count its steps, then once for each step, the stop beginning
// while that step is under way.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { InProcessCall } from "./switchboard/fake-paseo";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { startPart, wallAt, type Host } from "./switchboard/harness";
import { active, addRun, NOW, turnAfter } from "./switchboard/runs";
import { addAlphaRun, ready } from "./switchboard/stage3";

/** The fake host's calls that only read; any other call, one the fake adds later too, counts as a change. */
const READ_OPS = new Set([
  "agent.refresh",
  "agentTimeline.refetch",
  "agents.list",
  "workspace.refresh",
  "projects.list",
  "providers.snapshot",
]);

const STOP_WORDS = "the plugin's stop has begun";

/** A started part with one run whose turn has ended, and how to begin the part's stop. */
interface Flow {
  host: Host;
  begin(): void;
  fire(): Promise<void>;
}

/**
 * Counts the steps of stage 1 on `host`: each Paseo call as it is made, each settings read, and each CLI call
 * `cli` reports; `at` runs once the count reaches it, while that step is under way.
 */
function countSteps(host: Host, at: number, then: () => void) {
  let steps = 0;
  const tick = () => {
    steps++;
    if (steps === at) then();
  };
  const push = host.calls.push.bind(host.calls);
  host.calls.push = (...items) => {
    const length = push(...items);
    tick();
    return length;
  };
  host.paced.by = async (call) => {
    if (call.op === "settings.read") tick();
  };
  return { steps: () => steps, cli: tick };
}

/**
 * Walks the stop's begin over every step of the flow `start` makes: once without a stop, then once per step. After
 * the begin, no Paseo call but reads and no push; the log never reads as a failure, and once the begin cut off a
 * change the flow would have made, it names the stop.
 */
async function walk(
  t: TestContext,
  start: (t: TestContext, cli: { tick: () => void }) => Promise<Flow>,
  oneLine: boolean,
) {
  const dry = { steps: 0, ops: [] as string[], logs: [] as string[] };
  await t.test("without a stop", async (t) => {
    const cli = { tick: () => {} };
    const flow = await start(t, cli);
    const counted = countSteps(flow.host, 0, () => {});
    cli.tick = counted.cli;
    const from = flow.host.calls.length;
    const logsFrom = flow.host.logs.length;
    await flow.fire();
    dry.steps = counted.steps();
    dry.ops = flow.host.calls.slice(from).map((c) => c.op);
    dry.logs = flow.host.logs.slice(logsFrom);
  });
  assert.ok(
    dry.ops.some((op) => !READ_OPS.has(op)),
    "the flow makes a Paseo change without a stop",
  );
  assert.ok(dry.steps > 0);
  for (let at = 1; at <= dry.steps; at++) {
    await t.test(`the stop begins at step ${at} of ${dry.steps}`, async (t) => {
      const cli = { tick: () => {} };
      const flow = await start(t, cli);
      const { host } = flow;
      const from = host.calls.length;
      const logsFrom = host.logs.length;
      let atBegin: { calls: number; notifications: number } | null = null;
      const counted = countSteps(host, at, () => {
        flow.begin();
        atBegin = { calls: host.calls.length, notifications: host.notifications.length };
      });
      cli.tick = counted.cli;
      await flow.fire();
      assert.ok(atBegin !== null, "the stop began");
      const begun = atBegin as { calls: number; notifications: number };
      const after = host.calls.slice(begun.calls).map((c) => c.op);
      assert.deepEqual(
        after.filter((op) => !READ_OPS.has(op)),
        [],
        "a Paseo change after the stop began",
      );
      assert.equal(host.notifications.length, begun.notifications, "a push after the stop began");
      const logs = host.logs.slice(logsFrom);
      for (const line of logs)
        assert.doesNotMatch(line, /fail|error|could not/, "the stop's refusal logged as a failure");
      // The calls the flow made before the begin, the one under way included, are the dry run's first ones.
      const made = host.calls.slice(from, begun.calls).map((c) => c.op);
      assert.deepEqual(made, dry.ops.slice(0, made.length));
      const cutOff = dry.ops.slice(made.length).some((op) => !READ_OPS.has(op));
      if (!cutOff) {
        assert.deepEqual(logs, dry.logs, "a stop that cut nothing off changes no log line");
        return;
      }
      if (oneLine) assert.equal(logs.length, 1, logs.join("\n"));
      for (const line of logs) assert.ok(line.includes(STOP_WORDS), line);
    });
  }
}

/**
 * A run of an enabled schedule that answers `says`, on the part with its own stop: the schedule with push on unless
 * `push` says otherwise, the run in a workspace of its own unless `placed` is false, or shared with another open agent
 * when `shared` is true.
 */
const ownerRun =
  (says: string, over: { push?: boolean; placed?: boolean; shared?: boolean } = {}) =>
  async (t: TestContext): Promise<Flow> => {
    const settings = active({ schedules: [{ scheduleId: "sched-1", push: over.push ?? true }] });
    const { host, stop } = await startPart(t, { settings, time: wallAt(() => new Date(NOW)) });
    const run = addRun(host, { says, ...(over.placed === false ? { workspaceId: undefined } : {}) });
    if (over.shared === true) addRun(host, { id: "other-1", scheduleId: null, workspaceId: run.workspaceId });
    return { host, begin: () => stop.begin(), fire: () => host.fire("agent.turn.after", turnAfter(run)) };
  };

test("SR11: a report run's push is not sent once the stop has begun, wherever in stage 1 it begins, and the log says so", async (t) => {
  await walk(t, ownerRun("2"), true);
});

test("SR11: a silent run and its workspace are not archived once the stop has begun, wherever in stage 1 it begins, and the log says so", async (t) => {
  await walk(t, ownerRun("silent"), true);
});

test("SR11: a report run of a schedule with push off: a stop that cut nothing off changes no log line", async (t) => {
  await walk(t, ownerRun("2", { push: false }), true);
});

test("SR11: a silent run without a workspace: a stop that cut nothing off changes no log line", async (t) => {
  await walk(t, ownerRun("silent", { placed: false }), true);
});

test("SR11: a silent run whose workspace another open agent shares: a stop that cut nothing off changes no log line", async (t) => {
  await walk(t, ownerRun("silent", { shared: true }), true);
});

/**
 * A run of an agent schedule (stage 3), which each of stage 1's decisions finds in Paseo's schedule list: a CLI
 * call, which the stop ends as it begins. The run answers `says`.
 */
const agentScheduleRun =
  (says: string) =>
  async (t: TestContext, cli: { tick: () => void }): Promise<Flow> => {
    let walking = false;
    const paseo = inProcessPaseo({
      now: () => NOW,
      begin: async (call: InProcessCall) => {
        if (walking && call.argv[1] === "ls") cli.tick();
      },
    });
    const { host, part, create } = await ready(t, { schedules: [] }, {}, { runner: paseo.runner });
    assert.equal((await create()).status, 202);
    const run = addAlphaRun(host, { scheduleId: "a0000001", says });
    return {
      host,
      begin: () => part.stop.begin(),
      fire: async () => {
        walking = true;
        await host.fire("agent.turn.after", turnAfter(run));
      },
    };
  };

test("SR11: an agent schedule's report run sends no push once the stop has begun, also when it begins during a read of Paseo's schedule list", async (t) => {
  // A stop that ends the first decision's list read leaves the run as one of no enabled schedule: no line then.
  await walk(t, agentScheduleRun("2"), false);
});

test("SR11: an agent schedule's silent run is not archived once the stop has begun, also when it begins during a read of Paseo's schedule list", async (t) => {
  await walk(t, agentScheduleRun("silent"), false);
});
