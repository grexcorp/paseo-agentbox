// Stage 1's class rule (docs/classes/stale-async-read.md; invariant SR10): the last read before a write decides, and
// no fresh read is filtered
// by an earlier decision. Each case lets the owner or Paseo change something right after the n-th call of the turn
// handler answered, for every n: the run opened again, the job turned off, the schedule switched off, a
// second agent in the run's workspace; for a run of an agent schedule also its project's settings for agent schedules
// removed and the schedule deleted in Paseo. A write that this change forbids may still happen only in the rest
// window (`actedOnOld`): no read that sees the change and no write came after it, only the reads SR3's rest window
// names for that change and write.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import type { FakeAgent, Host, PacedCall } from "./switchboard/harness";
import { NOW, active, addRun, fireTurn, open, turnAfter, turnCall } from "./switchboard/runs";
import { addAlphaRun, ready } from "./switchboard/stage3";

/** The calls that change Paseo or reach the owner, as the turn handler makes them. */
const WRITES = new Set(["agent.setMetadata", "notifications.send", "agent.archive", "workspace.archive"]);

/**
 * The rest window of a change to the settings (invariant SR3): after their last read only the write follows,
 * but for the workspace's archive, whose decision reads the list of open agents after them.
 */
const settingsRest = (write: string): ReadonlySet<string> =>
  new Set(write === "workspace.archive" ? ["agents.list"] : []);

interface Change {
  what: string;
  /** Makes the change; false when it cannot be made now (a run not archived cannot be opened again). */
  make(host: Host, run: FakeAgent): Promise<boolean> | boolean;
  /** The reads that see the change. */
  seenBy: ReadonlySet<string>;
  /** The writes the change forbids. */
  forbids: ReadonlySet<string>;
  /** The reads that may lie between the change and `write` without seeing it: SR3's rest window for them. */
  rest(write: string): ReadonlySet<string>;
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
    // After the run's last read, the settings read follows.
    rest: () => new Set(["settings.read"]),
  },
  {
    what: "the job is turned off",
    make: async (host) => (
      await host.setSettings({ activeIn: "not-here", schedules: [{ scheduleId: "sched-1", push: true }] }),
      true
    ),
    seenBy: new Set(["settings.read"]),
    forbids: WRITES,
    rest: settingsRest,
  },
  {
    what: "the schedule is switched off",
    make: async (host) => (await host.setSettings(active({ schedules: [] })), true),
    seenBy: new Set(["settings.read"]),
    forbids: WRITES,
    rest: settingsRest,
  },
  {
    what: "a second agent is in the run's workspace",
    make: (host, run) => {
      addRun(host, { id: "agent-2", workspaceId: run.workspaceId, scheduleId: null, says: "Hello" });
      return true;
    },
    seenBy: new Set(["agents.list"]),
    forbids: new Set(["workspace.archive"]),
    // The list of open agents is the workspace's decision's last read: nothing lies between it and the archive.
    rest: () => new Set(),
  },
  {
    what: "something runs in the run's background",
    make: (_, run) => {
      if (run.archivedAt !== null) return false;
      run.backgroundWork = { count: 1 };
      return true;
    },
    seenBy: new Set(["agent.refresh"]),
    forbids: new Set(["agent.archive"]),
    // After the run's last read, the settings read follows.
    rest: () => new Set(["settings.read"]),
  },
  {
    what: "a subagent runs in the run's background",
    make: (host, run) => {
      if (run.archivedAt !== null) return false;
      // Claude tells of it, which leaves the count at none, and its workspace runs.
      run.backgroundWork = { count: 0 };
      host.workspaces.get(run.workspaceId!)!.status = "running";
      return true;
    },
    seenBy: new Set(["agent.refresh", "workspace.refresh"]),
    forbids: new Set(["agent.archive"]),
    rest: () => new Set(["settings.read"]),
  },
];

/**
 * The writes in `calls` that act on the state before a change made at call `at` (before it took effect): each write
 * the change forbids, at or after `at`, unless the calls between the change and it are the rest window. That holds
 * no read that sees the change and no write, only reads of the change's rest window for that write.
 */
function actedOnOld(calls: readonly PacedCall[], at: number, change: Change): string[] {
  const acted: string[] = [];
  for (let w = at; w < calls.length; w++) {
    const write = calls[w]!.op;
    if (!change.forbids.has(write)) continue;
    const between = calls.slice(at, w);
    const rest = change.rest(write);
    const outside = (c: PacedCall) => change.seenBy.has(c.op) || WRITES.has(c.op) || !rest.has(c.op);
    if (between.some(outside)) acted.push(`${write} after ${between.map((c) => c.op).join(", ")}`);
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
      assert.ok(
        calls.some((c) => WRITES.has(c.op)),
        "the run is acted on",
      );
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
          assert.deepEqual(
            actedOnOld(calls, at, change),
            [],
            `${change.what} before call ${at}: ${calls.map((c) => c.op).join(", ")}`,
          );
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
      const cli = inProcessPaseo({
        now: () => NOW,
        begin: (call) => (call.argv[1] === "ls" ? turnCall({ op: "schedule.ls" }) : Promise.resolve()),
      });
      const part = await ready(t, { schedules: [] }, {}, { runner: cli.runner });
      assert.equal((await part.create()).status, 202);
      const id = cli.schedules[0]!.id;
      return { ...part, cli, run: addAlphaRun(part.host, { scheduleId: id, says }) };
    }
    const changes: Array<
      Change & { makeIn?: (part: Awaited<ReturnType<typeof agentScheduleRun>>) => Promise<boolean> | boolean }
    > = [
      ...CHANGES.filter((c) => c.what !== "the schedule is switched off"),
      {
        what: "the project's settings for agent schedules are removed",
        make: () => false,
        makeIn: async (part) => (await part.settle({ agentSchedules: {} }), true),
        seenBy: new Set(["settings.read"]),
        forbids: WRITES,
        rest: settingsRest,
      },
      {
        what: "the agent schedule is deleted in Paseo",
        make: () => false,
        makeIn: (part) => (part.cli.schedules.splice(0), true),
        seenBy: new Set(["schedule.ls"]),
        forbids: WRITES,
        // After Paseo's schedule list, the decision's later reads follow: the timeline, for a silent run the state of its
        // workspace, the run, the settings and, for the workspace, the list of open agents.
        rest: () =>
          new Set(["agentTimeline.refetch", "workspace.refresh", "agent.refresh", "settings.read", "agents.list"]),
      },
    ];
    let length = 0;
    await t.test("without a change", async (t) => {
      const part = await agentScheduleRun(t);
      const calls = await fireTurn(part.host, turnAfter(part.run));
      assert.ok(
        calls.some((c) => c.op === "schedule.ls"),
        "Paseo's schedule list is read",
      );
      assert.ok(
        calls.some((c) => WRITES.has(c.op)),
        "the run is acted on",
      );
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
  // A change to the settings: after their last read only the write may follow, but for the workspace the list of
  // open agents.
  assert.deepEqual(actedOnOld(calls("settings.read", "agentTimeline.refetch", "agent.archive"), 1, toSwitchboard!), [
    "agent.archive after agentTimeline.refetch",
  ]);
  assert.deepEqual(actedOnOld(calls("agentTimeline.refetch", "settings.read", "agent.archive"), 1, toSwitchboard!), [
    "agent.archive after settings.read",
  ]);
  assert.deepEqual(
    actedOnOld(
      calls("agentTimeline.refetch", "agent.archive", "agent.refresh", "workspace.archive"),
      1,
      toSwitchboard!,
    ),
    ["workspace.archive after agent.archive, agent.refresh"],
  );
  assert.deepEqual(actedOnOld(calls("settings.read", "agent.refresh", "agent.archive"), 1, toSwitchboard!), [
    "agent.archive after agent.refresh",
  ]);
  assert.deepEqual(actedOnOld(calls("settings.read", "agent.archive"), 1, toSwitchboard!), []);
  assert.deepEqual(actedOnOld(calls("agent.archive", "settings.read"), 1, toSwitchboard!), []);
  assert.deepEqual(actedOnOld(calls("settings.read", "agents.list", "workspace.archive"), 1, toSwitchboard!), []);
  assert.deepEqual(actedOnOld(calls("settings.read", "agents.list", "agent.archive"), 1, toSwitchboard!), [
    "agent.archive after agents.list",
  ]);
  // A change to the run: the settings read may follow it; the list of open agents sees it too.
  assert.deepEqual(actedOnOld(calls("agent.refresh", "settings.read", "agent.archive"), 1, opened!), []);
  assert.deepEqual(actedOnOld(calls("agent.refresh", "agents.list", "workspace.archive"), 1, opened!), [
    "workspace.archive after agents.list",
  ]);
  assert.deepEqual(
    actedOnOld(calls("agent.refresh", "settings.read", "agents.list", "workspace.archive"), 1, opened!),
    ["workspace.archive after settings.read, agents.list"],
  );
  // A second agent in the workspace: only the list of open agents sees it, and nothing may lie between it and the
  // workspace's archive, not the run's or the settings' reads either.
  assert.deepEqual(actedOnOld(calls("agents.list", "workspace.archive"), 1, secondAgent!), []);
  assert.deepEqual(
    actedOnOld(calls("agents.list", "agent.refresh", "settings.read", "workspace.archive"), 1, secondAgent!),
    ["workspace.archive after agent.refresh, settings.read"],
  );
  assert.deepEqual(
    actedOnOld(calls("agents.list", "agent.archive", "agent.refresh", "workspace.archive"), 1, secondAgent!),
    ["workspace.archive after agent.archive, agent.refresh"],
  );
  assert.deepEqual(actedOnOld(calls("agent.refresh", "agents.list", "workspace.archive"), 1, secondAgent!), [
    "workspace.archive after agents.list",
  ]);
});
