// Stage 1 and what a silent run still does in its background (invariant SR12): archiving it would end that work, so the
// run is left as it is, unmarked, and looked at every minute until nothing of it runs. The time is a manual clock's, so
// a look comes only when the test lets a minute pass.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { newMark } from "../server/switchboard/keys";
import { BACKGROUND_LOOK_MS, DEFAULT_LIMITS } from "../server/switchboard/limits";
import { jobStatusRpc } from "../shared/switchboard/rpc";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";
import { fakePaseo } from "./switchboard/fake-paseo";
import type { TimelineEntry } from "./fake-host";
import { answer, openPart, prompt, toolCall, type FakeAgent, type Host } from "./switchboard/harness";
import {
  active,
  addRun,
  archivedAgents,
  archivedWorkspaces,
  duringTimelineRead,
  fireTurn,
  NOW,
  runRecord,
  turnAfter,
} from "./switchboard/runs";
import { ALPHA, ALPHA_ON } from "./switchboard/stage3";

const SCHEDULED = active({ schedules: [{ scheduleId: "sched-1", push: true }] });
/** What Paseo writes into the chat when something in the background ends: Claude answers it with a turn of its own. */
const woken = (turnId?: string) => toolCall("task_notification", turnId);

/** The part on a manual clock; `look` lets the next look come and waits until its reads are over. */
async function opened(settings = SCHEDULED) {
  const time = manualClock({ wall: Date.parse(NOW) });
  const cli = fakePaseo(() => NOW);
  const part = await openPart({ settings, time: time.clock, runner: cli.runner });
  const { host } = part;
  const ends = (run: FakeAgent, over: Record<string, unknown> = {}) =>
    host.fire("agent.turn.after", turnAfter(run, over));
  const look = async () => {
    time.advance(BACKGROUND_LOOK_MS);
    await part.stop.idle();
  };
  const looks = async (times: number) => {
    for (let i = 0; i < times; i++) await look();
  };
  const pushes = () => host.ops("notifications.send").length;
  return { part, host, cli, time, ends, look, looks, pushes };
}

async function started(t: TestContext, settings = SCHEDULED) {
  const on = await opened(settings);
  t.after(() => on.part.close());
  return on;
}

/** Lets everything go on that waits for no timer. */
const settleTurns = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};
const untouched = (host: Host) => {
  assert.equal(runRecord(host), undefined, "no run record");
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
};
const tidied = (host: Host) => {
  assert.equal((runRecord(host) as { outcome: string }).outcome, "archived");
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"]);
};
const left = (host: Host) => {
  assert.equal((runRecord(host) as { outcome: string }).outcome, "skipped");
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
};

test("a silent run stays open while something runs in its background, and is archived with its workspace once that has ended", async (t) => {
  const { host, ends, looks, look } = await started(t);
  const run = addRun(host, { backgroundWork: { count: 1 } });
  await ends(run);
  untouched(host);
  await looks(5);
  untouched(host);
  const said = host.logs.filter((line) => line.includes("run-1"));
  assert.deepEqual(said, [
    "switchboard: run run-1 of schedule sched-1: waits, as something still runs in its background",
  ]);
  run.backgroundWork = { count: 0 };
  // Claude may answer the end of the work with a turn of its own, so the first quiet look only notes it.
  await look();
  untouched(host);
  await look();
  tidied(host);
  await looks(3);
  tidied(host);
});

test("what Paseo itself does for a run holds nothing back: heartbeats and watches on a pull request", async (t) => {
  for (const backgroundWork of [
    { count: 0 },
    { count: 2, heartbeatCount: 2 },
    { count: 3, heartbeatCount: 1, daemonCount: 2 },
  ]) {
    const { host, ends } = await started(t);
    await ends(addRun(host, { backgroundWork }));
    tidied(host);
  }
});

test("background work that can't be read counts as running, until it can be read", async (t) => {
  const broken: [string, (host: Host, run: FakeAgent) => void, (host: Host, run: FakeAgent) => void][] = [
    [
      "the list fails",
      (host) => (host.fail["agentBackgroundWork.list"] = true),
      (host) => (host.fail["agentBackgroundWork.list"] = false),
    ],
    [
      "the count is no number",
      (_, run) => (run.backgroundWork = { count: "?" as unknown as number }),
      (_, run) => (run.backgroundWork = { count: 0 }),
    ],
  ];
  for (const [what, breaks, mends] of broken) {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1, daemonCount: 1 } });
    breaks(host, run);
    await ends(run);
    await looks(3);
    assert.equal(runRecord(host), undefined, what);
    mends(host, run);
    await looks(2);
    tidied(host);
  }
});

test("a silent run waits while a subagent or a workflow may run on, which Paseo tells by its workspace alone, and is archived once that is over", async (t) => {
  for (const status of ["running", "needs_input", "failed"] as const) {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 0 } });
    const workspace = host.workspaces.get("ws-run-1")!;
    workspace.status = status;
    await ends(run);
    await looks(3);
    untouched(host);
    workspace.status = "attention";
    await looks(2);
    tidied(host);
  }
  // Paseo counts no work at all for some other providers, so their runs are asked about too.
  const { host, ends, looks } = await started(t);
  const run = addRun(host, { provider: "pi" });
  host.workspaces.get("ws-run-1")!.status = "running";
  await ends(run);
  await looks(3);
  untouched(host);
});

test("a run of Claude's without a count is asked about too, as an older Claude Code tells of none", async (t) => {
  const { host, ends } = await started(t);
  await ends(addRun(host));
  tidied(host);
  const on = await started(t);
  const run = addRun(on.host);
  assert.equal(run.provider, "claude");
  assert.equal(run.backgroundWork, undefined);
  const workspace = on.host.workspaces.get("ws-run-1")!;
  workspace.status = "running";
  await on.ends(run);
  await on.looks(3);
  untouched(on.host);
  workspace.status = "done";
  await on.looks(2);
  tidied(on.host);
});

test("a run whose workspace can't be read waits, until it can be", async (t) => {
  const { host, ends, looks } = await started(t);
  const run = addRun(host, { backgroundWork: { count: 0 } });
  host.fail["workspace.refresh"] = true;
  await ends(run);
  await looks(3);
  untouched(host);
  host.fail["workspace.refresh"] = false;
  await looks(2);
  tidied(host);
});

test("a turn Claude begins as a subagent of the run ended has no notice, so the run is left to its owner, also when it is silent", async (t) => {
  const { host, ends, looks } = await started(t);
  const run = addRun(host, { backgroundWork: { count: 0 } });
  const workspace = host.workspaces.get("ws-run-1")!;
  workspace.status = "running";
  await ends(run);
  (run.timeline as unknown[]).push(answer("silent", "t2"));
  workspace.status = "done";
  await ends(run, { turnId: "t2" });
  await looks(3);
  left(host);
});

test("a run that waits is kept waiting while Paseo or the settings can't be read", async (t) => {
  for (const op of ["agent.refresh", "settings.read", "agentTimeline.refetch"] as const) {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    await ends(run);
    run.backgroundWork = { count: 0 };
    host.fail[op] = true;
    await looks(3);
    untouched(host);
    host.fail[op] = false;
    await looks(2);
    tidied(host);
  }
});

test("a run of a schedule an agent set waits on while Paseo's schedule list can't be read", async (t) => {
  const settings = active({ schedules: [], agentSchedules: ALPHA_ON });
  const { host, cli, ends, looks } = await started(t, settings);
  // Answers once the keys are there.
  await host.rpc(jobStatusRpc.name, {});
  const secret = Buffer.from(readFileSync(join(host.dir, "data", "switchboard", "secret"), "utf8").trim(), "hex");
  const { mark } = newMark(secret, ALPHA.projectId, new Date(Date.parse(NOW) + 86_400_000));
  cli.add({ id: "a0000001", name: `Check #${mark}`, cadence: "cron:0 9 * * *", nextRunAt: null, cwd: ALPHA.rootPath });
  const run = addRun(host, { scheduleId: "a0000001", backgroundWork: { count: 1 } });
  Object.assign(host.workspaces.get("ws-run-1")!, { projectId: ALPHA.projectId, projectName: ALPHA.name });
  await ends(run);
  assert.ok(host.logs.some((line) => line.includes("waits, as something")));
  run.backgroundWork = { count: 0 };
  cli.answer("ls", { kind: "exit", code: 1, stderr: "busy" });
  await looks(3);
  untouched(host);
  cli.answer("ls", { kind: "paseo" });
  await looks(2);
  tidied(host);
});

test("an own turn that says nothing, whatever else it did, leaves the answer before it, unless another agent wrote into it", async (t) => {
  const cases: [string, unknown[], typeof tidied][] = [
    ["it used a tool", [toolCall("Bash", "t2")], tidied],
    ["another notice", [woken("t2")], tidied],
    ["a blank answer is one", [answer(" ", "t2")], left],
    ["another agent wrote", [toolCall("agent_message", "t2")], left],
    ["another agent wrote, and it is silent", [toolCall("agent_message", "t2"), answer("silent", "t2")], left],
  ];
  for (const [what, entries, then] of cases) {
    await t.test(what, async (t) => {
      const { host, ends } = await started(t);
      const run = addRun(host, { backgroundWork: { count: 1 } });
      await ends(run);
      run.backgroundWork = { count: 0 };
      (run.timeline as unknown[]).push(woken("t2"), ...entries);
      await ends(run, { turnId: "t2" });
      then(host);
    });
  }
});

test("a turn a run began by itself, as its background work ended, decides by its answer: silent is archived, anything else is left open without a push", async (t) => {
  for (const says of ["silent", "The backup is done."]) {
    const { host, ends, looks, pushes } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    await ends(run);
    run.backgroundWork = { count: 0 };
    run.running = true;
    (run.timeline as unknown[]).push(woken("t2"));
    await looks(3);
    untouched(host);
    run.running = false;
    (run.timeline as unknown[]).push(answer(says, "t2"));
    await ends(run, { turnId: "t2" });
    if (says === "silent") tidied(host);
    else left(host);
    await looks(3);
    assert.equal(pushes(), 0);
    assert.equal(archivedAgents(host).length, says === "silent" ? 1 : 0);
  }
});

test("a run whose own turn starts more in its background waits on, and one that never answers the end of its work goes by the answer before", async (t) => {
  const { host, ends, looks } = await started(t);
  const run = addRun(host, { backgroundWork: { count: 1 } });
  await ends(run);
  (run.timeline as unknown[]).push(woken("t2"), answer("silent", "t2"));
  await ends(run, { turnId: "t2" });
  await looks(3);
  untouched(host);
  // The notice of the end is a turn of its own, and Claude says nothing to it.
  (run.timeline as unknown[]).push(woken("t3"));
  run.backgroundWork = { count: 0 };
  await looks(2);
  tidied(host);
});

test("a run that waits is left to its owner once somebody wrote to it, its own turn failed, or it asks something", async (t) => {
  const cases: [string, (run: FakeAgent) => unknown[], Record<string, unknown>][] = [
    [
      "the owner wrote",
      (run) => {
        run.lastUserMessageAt = "2026-12-04T08:31:00.000Z";
        return [prompt("And now?", "t2"), answer("silent", "t2")];
      },
      { turnId: "t2" },
    ],
    [
      "the owner wrote, then it woke",
      (run) => {
        run.lastUserMessageAt = "2026-12-04T08:31:00.000Z";
        return [prompt("And now?", "t2"), answer("silent", "t2"), woken("t3"), answer("silent", "t3")];
      },
      { turnId: "t3" },
    ],
    ["another agent wrote", () => [toolCall("agent_message", "t2"), answer("silent", "t2")], { turnId: "t2" }],
    [
      "its own turn failed",
      () => [woken("t2"), answer("silent", "t2")],
      { turnId: "t2", outcome: { kind: "failed", error: { message: "limit" } } },
    ],
    [
      "it asks",
      (run) => {
        run.pendingPermissions = [{ id: "p" }];
        return [];
      },
      {},
    ],
  ];
  for (const [what, then, event] of cases) {
    for (const byItself of [true, false]) {
      // A failed turn is known by its end alone.
      if (!byItself && what === "its own turn failed") continue;
      const { host, ends, looks } = await started(t);
      const run = addRun(host, { backgroundWork: { count: 1 } });
      await ends(run);
      (run.timeline as unknown[]).push(...then(run));
      run.backgroundWork = { count: 0 };
      if (byItself) await ends(run, event);
      await looks(3);
      assert.deepEqual(archivedAgents(host), [], what);
      left(host);
    }
  }
});

test("a run that waits is left to its owner when its own turn failed or was canceled as the settings couldn't be read, also once a later one is silent", async (t) => {
  for (const kind of ["failed", "canceled"]) {
    for (const later of [false, true]) {
      const { host, ends, looks } = await started(t);
      const run = addRun(host, { backgroundWork: { count: 1 } });
      await ends(run);
      run.backgroundWork = { count: 0 };
      (run.timeline as unknown[]).push(woken("t2"));
      host.fail["settings.read"] = true;
      const error = kind === "failed" ? { error: { message: "limit" } } : {};
      await ends(run, { turnId: "t2", outcome: { kind, ...error } });
      host.fail["settings.read"] = false;
      if (later) {
        (run.timeline as unknown[]).push(woken("t3"), answer("silent", "t3"));
        await ends(run, { turnId: "t3" });
      }
      await looks(3);
      left(host);
    }
  }
});

const FAILED = { kind: "failed", error: { message: "limit" } };

test("an own turn that ends while the run's first decision is made decides, one that failed also over a later one", async (t) => {
  const cases: [string, string[], typeof tidied][] = [
    ["silent", ["completed"], tidied],
    ["failed", ["failed"], left],
    ["failed, then silent", ["failed", "completed"], left],
  ];
  for (const [what, kinds, then] of cases) {
    // The last read of the first decision: the run has not begun to wait yet, and no read sees the turn any more.
    const plain = await started(t);
    const calls = await fireTurn(plain.host, turnAfter(addRun(plain.host, { backgroundWork: { count: 1 } })));
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    const later: Promise<void>[] = [];
    await fireTurn(host, turnAfter(run), async (_, index) => {
      if (index !== calls.length - 1) return;
      run.backgroundWork = { count: 0 };
      for (const [i, kind] of kinds.entries()) {
        const turnId = `t${i + 2}`;
        (run.timeline as unknown[]).push(woken(turnId));
        if (kind === "completed") (run.timeline as unknown[]).push(answer("silent", turnId));
        later.push(ends(run, { turnId, ...(kind === "failed" ? { outcome: FAILED } : {}) }));
      }
    });
    await Promise.all(later);
    await looks(3);
    assert.deepEqual(archivedAgents(host), then === tidied ? ["run-1"] : [], what);
    then(host);
  }
});

/** Lets the run take a turn of its own that says `says`, or nothing. */
const speaks = (run: FakeAgent, turnId: string, says: string | null) =>
  void (run.timeline as unknown[]).push(woken(turnId), ...(says === null ? [] : [answer(says, turnId)]));

const NEWS = "The backup failed, please look.";

/** The answers of a run's own turns, in order, and what becomes of the run. */
const OWN_TURNS: [string, (string | null)[], typeof tidied][] = [
  ["news, then silent", [NEWS, "silent"], left],
  ["news, then nothing, then silent", [NEWS, null, "silent"], left],
  ["silent, then news, then silent", ["silent", NEWS, "silent"], left],
  ["silent, then news", ["silent", NEWS], left],
  ["news, then nothing", [NEWS, null], left],
  ["silent each time", ["silent", "Silent.", "silent"], tidied],
  ["silent or nothing", ["silent", null, "silent", null], tidied],
];

test("a run stays open once any of its own turns said something else than silent, also when none was decided before the last one ended", async (t) => {
  for (const [what, answers, then] of OWN_TURNS) {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    await ends(run);
    run.backgroundWork = { count: 0 };
    for (const [i, says] of answers.entries()) {
      speaks(run, `t${i + 2}`, says);
      host.fail["settings.read"] = i < answers.length - 1;
      await ends(run, { turnId: `t${i + 2}` });
    }
    await looks(3);
    assert.deepEqual(archivedAgents(host), then === tidied ? ["run-1"] : [], what);
    then(host);
  }
});

test("a run stays open once any of its own turns said something else than silent, also when they all ended within its first decision", async (t) => {
  const plain = await started(t);
  const calls = await fireTurn(plain.host, turnAfter(addRun(plain.host, { backgroundWork: { count: 1 } })));
  for (const [what, answers, then] of OWN_TURNS) {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    const later: Promise<void>[] = [];
    await fireTurn(host, turnAfter(run), (_, index) => {
      if (index !== calls.length - 1) return;
      run.backgroundWork = { count: 0 };
      for (const [i, says] of answers.entries()) {
        speaks(run, `t${i + 2}`, says);
        later.push(ends(run, { turnId: `t${i + 2}` }));
      }
    });
    await Promise.all(later);
    await looks(3);
    assert.deepEqual(archivedAgents(host), then === tidied ? ["run-1"] : [], what);
    then(host);
  }
});

/** A row Paseo has no turn ID for, as another plugin adds one: Paseo reads the turns around it as one page. */
const foreign = {
  item: { type: "plugin", pluginId: "other", id: "note", kind: "note", data: {} },
} as unknown as TimelineEntry;

test("a run stays open once any of its own turns said something else than silent, also with a row without a turn ID between them, and is archived when none did", async (t) => {
  const plain = await started(t);
  const calls = await fireTurn(plain.host, turnAfter(addRun(plain.host, { backgroundWork: { count: 1 } })));
  /** Whether the turns end within the first decision, and whether a row stands before the first of them too. */
  for (const [within, before] of [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ] as const) {
    for (const [what, answers, then] of OWN_TURNS) {
      await t.test(`${what}, within: ${within}, before: ${before}`, async (t) => {
        const { host, ends, looks } = await started(t);
        const run = addRun(host, { backgroundWork: { count: 1 } });
        const later: Promise<void>[] = [];
        const turns = async () => {
          run.backgroundWork = { count: 0 };
          for (const [i, says] of answers.entries()) {
            if (before || i > 0) (run.timeline as TimelineEntry[]).push(foreign);
            speaks(run, `t${i + 2}`, says);
            host.fail["settings.read"] = !within && i < answers.length - 1;
            const end = ends(run, { turnId: `t${i + 2}` });
            if (within) later.push(end);
            else await end;
          }
        };
        await fireTurn(host, turnAfter(run), async (_, index) => {
          if (within && index === calls.length - 1) await turns();
        });
        if (!within) await turns();
        await Promise.all(later);
        await looks(3);
        then(host);
      });
    }
  }
});

test("what a run that waits said is read turn by turn, and a page whose turns can't be told apart leaves it to its owner", async (t) => {
  const first = [prompt("Write the status report.", "t1"), answer("Let me look.", "t1"), answer("silent", "t1")];
  const last = [woken("t3"), answer("silent", "t3")];
  const silent = [woken("t2"), answer("Let me look.", "t2"), answer("silent", "t2")];
  const news = [woken("t2"), answer(NEWS, "t2")];
  const bare = (rows: TimelineEntry[]) => rows.map(({ item }) => ({ item }));
  const many = (turns: number) =>
    Array.from({ length: turns }, (_, i) => [woken(`own-${i}`), answer("silent", `own-${i}`), foreign]).flat();
  const cases: [string, TimelineEntry[], typeof tidied][] = [
    ["a row within an own turn", [...first, silent[0]!, foreign, ...silent.slice(1), ...last], tidied],
    ["a row after the last turn", [...first, ...silent, ...last, foreign], tidied],
    ["a row after news", [...first, ...news, foreign, ...last, foreign], left],
    ["a turn without a notice", [...first, foreign, answer("silent", "t2"), foreign, ...last], left],
    ["another agent wrote", [...first, ...silent, toolCall("agent_message", "t2"), foreign, ...last], left],
    ["a message without a turn ID", [...first, ...silent, answer("[System Error] limit"), ...last], left],
    ["a late row of the first turn", [...first, ...silent, toolCall("Task", "t1"), ...last], tidied],
    ["a late row of the first turn after news", [...first, ...news, toolCall("Task", "t1"), ...last], left],
    ["one joined to the news", [...first, ...news, foreign, toolCall("Task", "t1"), ...last], left],
    ["no turn IDs, silent", bare([first[0]!, first[2]!, woken(), answer("silent"), ...last]), tidied],
    ["no turn IDs, news", bare([first[0]!, first[2]!, ...news, ...last]), left],
    ["no turn IDs, text before an answer", bare([...first, ...last]), left],
    ["as many joined turns as are read back", [...first, ...many(19), ...last], tidied],
    ["one more", [...first, ...many(20), ...last], left],
  ];
  for (const [what, timeline, then] of cases) {
    await t.test(what, async (t) => {
      const { host, ends, looks } = await started(t);
      const run = addRun(host, { timeline: first, backgroundWork: { count: 1 } });
      await ends(run);
      run.backgroundWork = { count: 0 };
      run.timeline = timeline;
      await ends(run, { turnId: "t3" });
      await looks(3);
      then(host);
    });
  }
});

test("a run whose first turn's end came without a turn ID is read back to its chat's start", async (t) => {
  const cases: [string, TimelineEntry[], typeof tidied][] = [
    ["silent", [woken("t2"), answer("silent", "t2")], tidied],
    ["news, then a turn without a notice", [woken("t2"), answer(NEWS, "t2"), answer("silent", "t3")], left],
  ];
  for (const [what, timeline, then] of cases) {
    await t.test(what, async (t) => {
      const { host, ends, looks } = await started(t);
      const run = addRun(host, { backgroundWork: { count: 1 } });
      await ends(run, { turnId: null });
      run.backgroundWork = { count: 0 };
      (run.timeline as TimelineEntry[]).push(...timeline);
      await ends(run, { turnId: timeline.at(-1)!.turnId });
      await looks(3);
      then(host);
    });
  }
});

test("a run waits while the turns before a silent one of its own can't be read, and is left to its owner with more of them than are read back", async (t) => {
  const breaks: [string, (host: Host, run: FakeAgent) => void][] = [
    ["the read fails", (host) => (host.fail["agentTimeline.refetch"] = true)],
    ["the history was built anew", (_, run) => (run.epoch = "e2")],
  ];
  for (const [what, broken] of breaks) {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    await ends(run);
    run.backgroundWork = { count: 0 };
    speaks(run, "t2", NEWS);
    speaks(run, "t3", "silent");
    let broke = false;
    duringTimelineRead(host, 2, () => {
      broken(host, run);
      broke = true;
    });
    await ends(run, { turnId: "t3" });
    assert.ok(broke, what);
    untouched(host);
    host.fail["agentTimeline.refetch"] = false;
    await looks(1);
    left(host);
  }
  for (const [turns, then] of [
    [20, tidied],
    [21, left],
  ] as const) {
    const { host, ends } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    await ends(run);
    run.backgroundWork = { count: 0 };
    for (let i = 0; i < turns; i++) speaks(run, `t${i + 2}`, "silent");
    await ends(run, { turnId: `t${turns + 1}` });
    then(host);
  }
});

test("a silent own turn that ends within the first decision is decided on next only between the decision's timeline read and the run record: before and after, the run stays open", async (t) => {
  const endsAt = async (at: number) => {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 0 } });
    let later: Promise<void> | undefined;
    const calls = await fireTurn(host, turnAfter(run), (_, index) => {
      if (index !== at) return;
      speaks(run, "t2", "silent");
      later = ends(run, { turnId: "t2" });
    });
    await later;
    await looks(3);
    const { outcome } = runRecord(host) as { outcome: string };
    return { ops: calls.map((c) => c.op), became: `${outcome}, ${archivedAgents(host).length ? "archived" : "open"}` };
  };
  const { ops } = await endsAt(-1);
  const [read, record, archive] = ["agentTimeline.refetch", "agent.setMetadata", "agent.archive"].map((op) =>
    ops.findIndex((o) => o === op),
  ) as [number, number, number];
  assert.ok(0 < read && read < record && record < archive, ops.join(", "));
  for (let at = 0; at < archive; at++) {
    const { became } = await endsAt(at);
    const expected = at <= read ? "skipped, open" : at < record ? "archived, archived" : "archived, open";
    assert.equal(became, expected, `call ${at}, ${ops[at]}`);
  }
});

test("a run is never archived on the end of a turn once a later one was told, whichever read that comes at", async (t) => {
  for (const waits of [false, true]) {
    const handledWith = async (each: (host: Host, run: FakeAgent, index: number) => Promise<void>) => {
      const { host, ends, looks } = await started(t);
      const run = addRun(host, { backgroundWork: { count: waits ? 1 : 0 } });
      if (waits) await ends(run);
      run.backgroundWork = { count: 0 };
      const calls = await fireTurn(host, turnAfter(run), (_, index) => each(host, run, index));
      return { host, looks, calls };
    };
    const plain = await handledWith(async () => {});
    tidied(plain.host);
    const archive = plain.calls.findIndex((c) => c.op === "agent.archive");
    for (let at = 0; at < archive; at++) {
      // Where its own handling can't read the settings, only what was noted of its end counts.
      for (const unread of [false, true]) {
        let later: Promise<void> | undefined;
        const { host, looks } = await handledWith(async (host, run, index) => {
          if (index !== at) return;
          host.fail["settings.read"] = unread;
          later = host.fire("agent.turn.after", turnAfter(run, { turnId: "t2", outcome: FAILED }));
          // One that can read them waits for the handling under way.
          if (unread) await later;
          host.fail["settings.read"] = false;
        });
        await later;
        await looks(3);
        assert.deepEqual(archivedAgents(host), [], `${waits ? "waited, " : ""}call ${at}${unread ? ", unread" : ""}`);
      }
    }
  }
});

test("SR8: a turn's end that comes during a look at the run holds Paseo no longer than alone, and a later look decides on it, once", async (t) => {
  for (const says of ["silent", "2 new mails"]) {
    const { part, host, time, ends, looks, pushes } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    await ends(run);
    run.backgroundWork = { count: 0 };
    // Each read answers within its own limit, but the look's together take longer than the handler may.
    host.paced.by = async ({ op }) => {
      if (op === "agent.refresh" || op === "agentTimeline.refetch")
        await new Promise<void>((resolve) => void time.clock.timer(7_000, resolve));
    };
    time.advance(BACKGROUND_LOOK_MS);
    await settleTurns();
    (run.timeline as TimelineEntry[]).push(woken("t2"), answer(says, "t2"));
    Object.assign(run, { lastSettledTurnId: "t2" });
    const from = time.clock.now();
    let took: number | null = null;
    const ended = ends(run, { turnId: "t2" }).finally(() => (took = time.clock.now() - from));
    while (took === null) {
      time.advance(1_000);
      await settleTurns();
    }
    await ended;
    // The look goes on: a silent run it leaves to the next one, as a later end was told.
    host.paced.by = null;
    time.advance(7_000);
    await part.stop.idle();
    assert.ok(took <= DEFAULT_LIMITS.turnAfterMs + DEFAULT_LIMITS.paseoCallMs, `it took ${took} ms`);
    if (says === "silent") untouched(host);
    await looks(2);
    if (says === "silent") tidied(host);
    else left(host);
    await looks(3);
    assert.equal(host.ops("agent.setMetadata").length, 1, "handled once");
    assert.equal(host.ops("agent.archive").length, says === "silent" ? 1 : 0);
    assert.equal(pushes(), 0);
    assert.equal(host.logs.filter((line) => line.includes("run-1")).length, 2, host.logs.join("\n"));
  }
});

test("a run whose own turn completed as the settings couldn't be read is decided by that turn once they can be", async (t) => {
  for (const says of ["silent", "The backup is done."]) {
    const { host, ends, looks } = await started(t);
    const run = addRun(host, { backgroundWork: { count: 1 } });
    await ends(run);
    run.backgroundWork = { count: 0 };
    (run.timeline as unknown[]).push(woken("t2"), answer(says, "t2"));
    host.fail["settings.read"] = true;
    await ends(run, { turnId: "t2" });
    untouched(host);
    host.fail["settings.read"] = false;
    await looks(2);
    if (says === "silent") tidied(host);
    else left(host);
  }
});

test("a run that waits is never archived while a turn of it ended that the plugin did not hear of", async (t) => {
  const { host, ends, looks } = await started(t);
  const run = addRun(host, { backgroundWork: { count: 1 } });
  await ends(run);
  run.backgroundWork = { count: 0 };
  // The look comes between the turn's end and the hook that tells of it.
  (run.timeline as unknown[]).push(woken("t2"));
  run.lastSettledTurnId = "t2";
  await looks(3);
  untouched(host);
  await ends(run, { turnId: "t2", outcome: { kind: "canceled" } });
  left(host);
});

test("a run that waits is left as it is, and no longer looked at, once its schedule or the job is off, or it is gone", async (t) => {
  const cases: [string, (host: Host, run: FakeAgent) => unknown][] = [
    ["the schedule is off", (host) => host.setSettings(active({ schedules: [] }))],
    ["the job is off", (host) => host.setSettings({ activeIn: "not-here" })],
    ["the run is gone", (host, run) => host.agents.delete(run.id)],
  ];
  for (const [what, ends] of cases) {
    const on = await started(t);
    const run = addRun(on.host, { backgroundWork: { count: 1 } });
    await on.ends(run);
    await ends(on.host, run);
    run.backgroundWork = { count: 0 };
    await on.looks(3);
    assert.equal(run.metadata["switchboard/handled"], undefined, what);
    assert.deepEqual(archivedAgents(on.host), [], what);
    const before = on.host.calls.length;
    await on.looks(3);
    assert.equal(on.host.calls.length, before, `${what}: no look any more`);
  }
});

test("a report is told at once, whatever still runs in its background, and stays open", async (t) => {
  const { host, ends, looks, pushes } = await started(t);
  const run = addRun(host, { says: "2 deadline", backgroundWork: { count: 1 } });
  await ends(run);
  assert.equal(pushes(), 1);
  run.backgroundWork = { count: 0 };
  await looks(3);
  assert.equal(pushes(), 1);
  assert.deepEqual(archivedAgents(host), []);
});

test("once the plugin's stop has begun a run that waits is no longer looked at", async (t) => {
  const { part, host, ends, looks } = await started(t);
  const run = addRun(host, { backgroundWork: { count: 1 } });
  await ends(run);
  run.backgroundWork = { count: 0 };
  part.stop.begin();
  const before = host.calls.length;
  await looks(3);
  assert.equal(host.calls.length, before);
  untouched(host);
});

test("over random work, turns and looks a run is never archived while something of it runs, and always once two looks found it at rest", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.oneof(
          {
            arbitrary: fc.record({ do: fc.constant("work" as const), count: fc.nat(2), daemons: fc.nat(2) }),
            weight: 3,
          },
          { arbitrary: fc.record({ do: fc.constant("wakes" as const), ends: fc.boolean() }), weight: 2 },
          { arbitrary: fc.record({ do: fc.constant("fails" as const), fails: fc.boolean() }), weight: 1 },
          { arbitrary: fc.record({ do: fc.constant("look" as const) }), weight: 4 },
        ),
        { maxLength: 14 },
      ),
      async (steps) => {
        const on = await opened();
        try {
          const { host } = on;
          const run = addRun(host, { backgroundWork: { count: 1 } });
          const works = () => {
            const { count, daemonCount = 0 } = run.backgroundWork!;
            return count > daemonCount || run.running === true;
          };
          let turn = 1;
          const checked = (what: string, before: boolean) => {
            if (before) assert.deepEqual(archivedAgents(host), [], `${what}: archived while it works`);
          };
          await on.ends(run);
          checked("its first turn's end", true);
          for (const step of steps) {
            if (run.archivedAt !== null) break;
            if (step.do === "work")
              run.backgroundWork = { count: step.count + step.daemons, daemonCount: step.daemons };
            else if (step.do === "fails") host.fail["agentBackgroundWork.list"] = step.fails;
            else if (step.do === "wakes" && !run.running) {
              run.running = true;
              (run.timeline as unknown[]).push(woken(`t${++turn}`));
            }
            if (step.do === "wakes" && step.ends) {
              (run.timeline as unknown[]).push(answer("silent", `t${turn}`));
              run.running = false;
              const working = works();
              await on.ends(run, { turnId: `t${turn}` });
              checked("its own turn's end", working);
            }
            if (step.do === "look") {
              const working = works();
              await on.look();
              checked("a look", working);
            }
          }
          if (run.archivedAt === null) {
            host.fail["agentBackgroundWork.list"] = false;
            run.backgroundWork = { count: 0 };
            if (run.running) {
              (run.timeline as unknown[]).push(answer("silent", `t${turn}`));
              run.running = false;
              await on.ends(run, { turnId: `t${turn}` });
            }
            await on.looks(2);
          }
          tidied(host);
        } finally {
          await on.part.close();
        }
      },
    ),
    propertyOptions({ seed: 20261231, numRuns: 60 }),
  );
});

test("docs/messages.md names the time between two looks at a run that waits", () => {
  assert.equal(BACKGROUND_LOOK_MS, 60_000, "the page says every minute");
  const page = readFileSync("docs/messages.md", "utf8").replaceAll("\n", " ");
  assert.ok(page.includes("the plugin looks every minute, and archives it at the second look in a row"));
});
