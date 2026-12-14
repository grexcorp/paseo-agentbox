// Stage 1's class rule (CONTRIBUTING.md, "Known classes", the row on state read at one point of an async flow and
// used at a later one; docs/invariants.md SR9): the last read before a write decides, and no fresh read is filtered
// by an earlier decision. Each case lets the owner or Paseo change something right after the n-th call of the turn
// handler answered, for every n: the run opened again, the job back with Switchboard, the schedule switched off, a
// second agent in the run's workspace; for a run of an agent schedule also its project's settings for agent schedules
// removed and the schedule deleted in Paseo. A write that this change forbids may still happen only in the rest
// window (`actedOnOld`): no read that sees the change and no write came after it, and for a change to the run or the
// settings only their last reads did.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import type { FakeAgent, Host, PacedCall } from "./switchboard/harness";
import { NOW, active, addRun, fireTurn, open, turnAfter, turnCall } from "./switchboard/runs";
import { addAlphaRun, ready } from "./switchboard/stage3";

/** The calls that change Paseo or reach the owner, as the turn handler makes them. */
const WRITES = new Set(["agent.setMetadata", "notifications.send", "agent.archive", "workspace.archive"]);
/** The reads that may lie between a change and a write that does not see it: one call each, of the run and of the settings. */
const LAST_READS = new Set(["agent.refresh", "settings.read"]);

interface Change {
  what: string;
  /** Makes the change; false when it cannot be made now (a run not archived cannot be opened again). */
  make(host: Host, run: FakeAgent): Promise<boolean> | boolean;
  /** The reads that see the change. */
  seenBy: ReadonlySet<string>;
  /** The writes the change forbids. */
  forbids: ReadonlySet<string>;
}

const CHANGES: Change[] = [
  {
    what: "the run is opened again",
    make: (_, run) => {
      if (run.archivedAt === null) return false;
      run.archivedAt = null;
      return true;
    },
    seenBy: new Set(["agent.refresh", "agents.list"]),
    forbids: new Set(["agent.archive", "workspace.archive"]),
  },
  {
    what: "the job is back with Switchboard",
    make: async (host) => (await host.setSettings({ activeIn: "switchboard", schedules: [{ scheduleId: "sched-1", push: true }] }), true),
    seenBy: new Set(["settings.read"]),
    forbids: WRITES,
  },
  {
    what: "the schedule is switched off",
    make: async (host) => (await host.setSettings(active({ schedules: [] })), true),
    seenBy: new Set(["settings.read"]),
    forbids: WRITES,
  },
  {
    what: "a second agent is in the run's workspace",
    make: (host, run) => {
      addRun(host, { id: "agent-2", workspaceId: run.workspaceId, scheduleId: null, says: "Hello" });
      return true;
    },
    seenBy: new Set(["agents.list"]),
    forbids: new Set(["workspace.archive"]),
  },
];

/**
 * The writes in `calls` that act on the state before a change made at call `at` (before it took effect): each write
 * the change forbids, at or after `at`, unless the calls between the change and it are the rest window. That holds
 * no read that sees the change and no write; for a change to the run or the settings, only their last reads (one
 * call each); for a change only a slow read sees (a list, the timeline), the other reads of the same decision.
 */
function actedOnOld(calls: readonly PacedCall[], at: number, change: Change): string[] {
  const acted: string[] = [];
  const toRunOrSettings = [...change.seenBy].some((op) => LAST_READS.has(op));
  for (let w = at; w < calls.length; w++) {
    if (!change.forbids.has(calls[w]!.op)) continue;
    const between = calls.slice(at, w);
    const outside = (c: PacedCall) => change.seenBy.has(c.op) || WRITES.has(c.op) || (toRunOrSettings && !LAST_READS.has(c.op));
    if (between.some(outside)) acted.push(`${calls[w]!.op} after ${between.map((c) => c.op).join(", ")}`);
  }
  return acted;
}

for (const says of ["silent", "2 deadline"]) {
  test(`every change after any read of a run that says ${JSON.stringify(says)}: no write acts on the state before it, but in the rest window`, async () => {
    // The calls of the turn without a change, which the cases interleave with.
    const plain = await open();
    let length: number;
    try {
      const calls = await fireTurn(plain.host, turnAfter(addRun(plain.host, { says })));
      assert.ok(calls.some((c) => WRITES.has(c.op)), "the run is acted on");
      length = calls.length;
    } finally {
      await plain.close();
    }
    let made = 0;
    for (const change of CHANGES) {
      for (let at = 0; at < length; at++) {
        const { host, close } = await open();
        try {
          const run = addRun(host, { says });
          let changed = false;
          const calls = await fireTurn(host, turnAfter(run), async (_, index) => {
            if (index === at) changed = await change.make(host, run);
          });
          if (!changed) continue;
          made++;
          assert.deepEqual(actedOnOld(calls, at, change), [], `${change.what} before call ${at}: ${calls.map((c) => c.op).join(", ")}`);
        } finally {
          await close();
        }
      }
    }
    assert.ok(made >= 3 * length, `changes made: ${made}`);
  });
}

// A run of a schedule an agent set: its decision reads Paseo's schedule list too, before the run and the settings.
for (const says of ["silent", "2 deadline"]) {
  test(`every change after any read of a run of an agent schedule that says ${JSON.stringify(says)}: no write acts on the state before it, but in the rest window`, async (t) => {
    /** The part with one agent schedule of Alpha's created, and a run of it. */
    async function agentScheduleRun(t: TestContext) {
      const cli = inProcessPaseo({ now: () => NOW, begin: (call) => (call.argv[1] === "ls" ? turnCall({ op: "schedule.ls" }) : Promise.resolve()) });
      const part = await ready(t, { schedules: [] }, {}, { exec: cli.exec });
      assert.equal((await part.create()).status, 202);
      const id = cli.schedules[0]!.id;
      return { ...part, cli, run: addAlphaRun(part.host, { scheduleId: id, says }) };
    }
    const changes: Array<Change & { makeIn?: (part: Awaited<ReturnType<typeof agentScheduleRun>>) => Promise<boolean> | boolean }> = [
      ...CHANGES.filter((c) => c.what !== "the schedule is switched off"),
      {
        what: "the project's settings for agent schedules are removed",
        make: () => false,
        makeIn: async (part) => (await part.settle({ agentSchedules: {} }), true),
        seenBy: new Set(["settings.read"]),
        forbids: WRITES,
      },
      {
        what: "the agent schedule is deleted in Paseo",
        make: () => false,
        makeIn: (part) => (part.cli.schedules.splice(0), true),
        seenBy: new Set(["schedule.ls"]),
        forbids: WRITES,
      },
    ];
    let length = 0;
    await t.test("without a change", async (t) => {
      const part = await agentScheduleRun(t);
      const calls = await fireTurn(part.host, turnAfter(part.run));
      assert.ok(calls.some((c) => c.op === "schedule.ls"), "Paseo's schedule list is read");
      assert.ok(calls.some((c) => WRITES.has(c.op)), "the run is acted on");
      length = calls.length;
    });
    let made = 0;
    for (const change of changes) {
      for (let at = 0; at < length; at++) {
        await t.test(`${change.what} before call ${at}`, async (t) => {
          const part = await agentScheduleRun(t);
          let changed = false;
          const calls = await fireTurn(part.host, turnAfter(part.run), async (_, index) => {
            if (index === at) changed = await (change.makeIn ? change.makeIn(part) : change.make(part.host, part.run));
          });
          if (!changed) return;
          made++;
          assert.deepEqual(actedOnOld(calls, at, change), [], calls.map((c) => c.op).join(", "));
        });
      }
    }
    assert.ok(made >= 4 * length, `changes made: ${made}`);
  });
}

test("the check: a write after a slow read, a write or a read that sees the change acts on the old state; one in the rest window does not", () => {
  const [opened, toSwitchboard, , secondAgent] = CHANGES;
  const calls = (...ops: string[]) => ops.map((op) => ({ op }));
  // A change to the settings: only the last reads of the run and the settings may lie between it and the write.
  assert.deepEqual(actedOnOld(calls("settings.read", "agent.timeline", "agent.archive"), 1, toSwitchboard!), ["agent.archive after agent.timeline"]);
  assert.deepEqual(actedOnOld(calls("agent.timeline", "settings.read", "agent.archive"), 1, toSwitchboard!), ["agent.archive after settings.read"]);
  assert.deepEqual(actedOnOld(calls("agent.timeline", "agent.archive", "agent.refresh", "workspace.archive"), 1, toSwitchboard!), [
    "workspace.archive after agent.archive, agent.refresh",
  ]);
  assert.deepEqual(actedOnOld(calls("settings.read", "agent.refresh", "agent.archive"), 1, toSwitchboard!), []);
  assert.deepEqual(actedOnOld(calls("settings.read", "agent.archive"), 1, toSwitchboard!), []);
  assert.deepEqual(actedOnOld(calls("agent.archive", "settings.read"), 1, toSwitchboard!), []);
  // A change to the run: the list of open agents sees it too.
  assert.deepEqual(actedOnOld(calls("agent.refresh", "agents.list", "workspace.archive"), 1, opened!), ["workspace.archive after agents.list"]);
  // A change only a slow read sees: the decision's other reads may lie between, a write may not.
  assert.deepEqual(actedOnOld(calls("agents.list", "agent.refresh", "settings.read", "workspace.archive"), 1, secondAgent!), []);
  assert.deepEqual(actedOnOld(calls("agents.list", "agent.archive", "agent.refresh", "workspace.archive"), 1, secondAgent!), [
    "workspace.archive after agent.archive, agent.refresh",
  ]);
  assert.deepEqual(actedOnOld(calls("agent.refresh", "agents.list", "workspace.archive"), 1, secondAgent!), ["workspace.archive after agents.list"]);
});
