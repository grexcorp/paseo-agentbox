// Stage 1 in this plugin, beyond Switchboard's own tests: nothing happens while the job is turned off;
// a run Switchboard already marked is never handled again; a push Paseo does not show is logged with fixed
// words and never retried; and stage 1's `agent.turn.after` handler and the Claude accounts' one each run
// whatever the other one's work does.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import type { CheckAnswer } from "../shared/claude-model";
import { createHarness, openRequest, boundChecked, noWrapEnv } from "./harness";
import { workspace } from "./fake-host";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { answer, createHost, openPart, prompt, wallAt } from "./switchboard/harness";
import { jobStatusRpc } from "../shared/switchboard/rpc";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { propertyOptions } from "./property";
import { addRun, archivedAgents, NOW, RUN_RECORD_KEY, runRecord, start, turnAfter } from "./switchboard/runs";

/** The Paseo calls of the fake host that change something, and a notification. */
const CHANGES = new Set([
  "agent.setMetadata",
  "agent.archive",
  "agent.send",
  "agents.create",
  "workspace.archive",
  "notifications.send",
]);

test("property: while the job is turned off, no run gets a run record, an archive or a push, and nothing is logged", async (t) => {
  const options = propertyOptions({ seed: 45, numRuns: 100 });
  const runCase = fc.record({
    says: fc.constantFrom("silent", "Silent.", "2 reply", "Found two new items.", "", "silently"),
    outcome: fc.constantFrom("completed", "failed", "canceled"),
    scheduleId: fc.constantFrom<string | null>("sched-1", "sched-2", "sched-agent", null),
    background: fc.boolean(),
    handled: fc.boolean(),
    push: fc.boolean(),
    agentSchedules: fc.boolean(),
    pushLanguage: fc.constantFrom("en", "de"),
    placed: fc.boolean(),
    pendingPermission: fc.boolean(),
  });
  let cases = 0;
  await fc.assert(
    fc.asyncProperty(runCase, async (c) => {
      cases++;
      const fake = inProcessPaseo({ now: () => NOW, begin: async () => undefined });
      const settings = {
        activeIn: "not-here",
        schedules: [{ scheduleId: "sched-1", push: c.push }],
        pushLanguage: c.pushLanguage,
        ...(c.agentSchedules ? { agentSchedules: { "prj-a": { enabled: true } } } : {}),
      };
      const host = createHost();
      const { close } = await openPart({ host, settings, runner: fake.runner, time: wallAt(() => new Date(NOW)) });
      try {
        // Once the settings are applied, so the case does not pass only by coming first.
        assert.equal((await host.rpc(jobStatusRpc.name, {})).state, "inactive");
        const run = addRun(host, {
          says: c.says,
          scheduleId: c.scheduleId,
          background: c.background,
          metadata: c.handled ? { [RUN_RECORD_KEY]: { outcome: "reported", at: NOW } } : {},
          pendingPermissions: c.pendingPermission
            ? [{ id: "perm-1", provider: "claude", name: "Bash", kind: "tool" }]
            : [],
          ...(c.placed ? {} : { workspaceId: undefined }),
        });
        await host.fire("agent.turn.after", turnAfter(run, { outcome: { kind: c.outcome } }));
        assert.deepEqual(
          host.calls.filter((call) => CHANGES.has(call.op)),
          [],
          "no Paseo change, no push",
        );
        assert.deepEqual(host.notifications, []);
        assert.deepEqual(fake.calls, [], "no CLI call");
        assert.deepEqual(host.logs, [], "nothing logged");
      } finally {
        await close();
      }
    }),
    options,
  );
  t.diagnostic(`seed ${options.seed}, ${cases} cases`);
});

test("a run moves to this plugin's stage 1 once the document turns the job on, and is left alone once it turns the job off again", async (t) => {
  const host = await start(t, { activeIn: "not-here", schedules: [{ scheduleId: "sched-1", push: true }] });
  const first = addRun(host, { id: "run-1" });
  await host.fire("agent.turn.after", turnAfter(first));
  assert.deepEqual(archivedAgents(host), [], "the job is turned off");
  await host.setSettings({ activeIn: "agent-vault", schedules: [{ scheduleId: "sched-1", push: true }] });
  await host.fire("agent.turn.after", turnAfter(first));
  assert.deepEqual(archivedAgents(host), ["run-1"], "this plugin does the job");
  await host.setSettings({ activeIn: "not-here", schedules: [{ scheduleId: "sched-1", push: true }] });
  const second = addRun(host, { id: "run-2" });
  await host.fire("agent.turn.after", turnAfter(second));
  assert.deepEqual(archivedAgents(host), ["run-1"], "turned off");
});

test("a Turn Off while a run is handled keeps the run: the last check sees it (inactive)", async (t) => {
  const host = await start(t);
  const run = addRun(host);
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const setMetadata = handle.setMetadata;
    handle.setMetadata = async (patch) => {
      await host.setSettings({ activeIn: "not-here", schedules: [{ scheduleId: "sched-1", push: true }] });
      return setMetadata(patch);
    };
    return handle;
  };
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(host.notifications, []);
  assert.deepEqual(
    host.logs.filter((l) => l.includes("run-1")),
    ["switchboard: run run-1 of schedule sched-1: not archived, kept by the last check before the archive (inactive)"],
  );
});

for (const where of ["the event", "Paseo's snapshot"] as const) {
  for (const says of ["silent", "2 reply"]) {
    test(`a run Switchboard already marked (on ${where}) is never handled again: ${JSON.stringify(says)}`, async (t) => {
      const host = await start(t);
      const mark = { [RUN_RECORD_KEY]: { outcome: "skipped", at: "2026-12-04T08:00:00.000Z" } };
      const run = addRun(host, { says, metadata: where === "Paseo's snapshot" ? mark : {} });
      const event = turnAfter(run);
      if (where === "the event") event.agent.metadata = mark;
      await host.fire("agent.turn.after", event);
      await host.fire("agent.turn.after", event);
      assert.deepEqual(
        host.calls.filter((call) => CHANGES.has(call.op)),
        [],
      );
      assert.deepEqual(host.notifications, []);
      assert.deepEqual(host.logs, []);
      if (where === "Paseo's snapshot")
        assert.deepEqual(runRecord(host), mark[RUN_RECORD_KEY], "Switchboard's record stays");
    });
  }
}

for (const [result, line] of [
  ["suppressed", "push suppressed by Paseo while the owner views its agent, not retried"],
  ["rate_limited", "push rate limited by Paseo, not retried"],
  ["deduplicated", "push deduplicated by Paseo, not retried"],
] as const) {
  test(`a push Paseo answers ${result} is logged with fixed words, never as a failure, and never retried`, async (t) => {
    const host = await start(t);
    const run = addRun(host, { says: "2 reply\nZQXJ details" });
    host.notify.result = result;
    await host.fire("agent.turn.after", turnAfter(run));
    await host.fire("agent.turn.after", turnAfter(run));
    assert.equal(host.notifications.length, 1, "one push, not retried");
    assert.deepEqual(host.logs, [`switchboard: run run-1 of schedule sched-1: reported; ${line}`]);
    assert.ok(!host.logs.some((l) => /fail|error/i.test(l)), "not logged as a failure");
  });
}

test("a Paseo without notifications: the push is logged as not sent, with fixed words, and not retried", async (t) => {
  const host = await start(t);
  (host.server as { notifications?: unknown }).notifications = undefined;
  const run = addRun(host, { says: "2 reply" });
  await host.fire("agent.turn.after", turnAfter(run));
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
  assert.deepEqual(host.logs, [
    "switchboard: run run-1 of schedule sched-1: reported; push failed, not retried: error (NO_NOTIFICATIONS)",
  ]);
});

// ---- the two agent.turn.after handlers ----

/**
 * The vault's plugin with Claude accounts a and b, a active, the part's stage 1 on for `sched-1`, and the
 * Claude check answered by `probe`. Stopped when the test ends.
 */
function plugin(t: TestContext, probe: (url: string) => Promise<CheckAnswer>) {
  const h = createHarness(
    { projectId: "" },
    {
      gatewayUrl: "http://192.0.2.10/account/{account}",
      probe: false,
      accounts: [
        { name: "a", label: "Personal", tokenCreated: "", autoSelect: true },
        { name: "b", label: "Second", tokenCreated: "", autoSelect: true },
      ],
      activeAccount: "a",
    },
  );
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.setMessages({ activeIn: "agent-vault", schedules: [{ scheduleId: "sched-1", push: true }] });
  const logs: string[] = [];
  // On a clock that moves only at the stop: the upkeep and every later task never run.
  const { clock, advance } = manualClock();
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: noWrapEnv(),
    log: boundChecked((m) => logs.push(m)),
    dataDir: join(h.dir, "data"),
    time: clock,
    claudeProbe: probe,
  });
  t.after(() => stopOnManualClock(stop, advance));
  return { h, logs };
}

/** The failed turn of run-1, a run of `sched-1` on Claude account a. */
const failedRun = {
  agent: {
    id: "run-1",
    workspaceId: "ws-a",
    parentAgentId: null,
    provider: "claude",
    cwd: "/p",
    title: null,
    background: false,
    metadata: {},
  },
  turnId: "t1",
  outcome: { kind: "failed", error: { message: "provider error" } },
};

/**
 * Calls `handlers` one after another as the strictest dispatcher would: a handler that rejects ends the
 * chain, so a later one runs only when every earlier one resolved.
 */
async function strictChain(handlers: Array<(payload: unknown) => Promise<unknown>>, payload: unknown): Promise<void> {
  for (const handler of handlers) await handler(structuredClone(payload));
}

const turnAfterHandlers = (h: ReturnType<typeof createHarness>) =>
  h
    .hookHandlers()
    .filter(([name]) => name === "agent.turn.after")
    .map(([, handler]) => handler);

test("the Claude accounts' agent.turn.after still runs when stage 1's work throws, also with stage 1 first", async (t) => {
  const probes: string[] = [];
  const { h, logs } = plugin(t, async (url) => {
    probes.push(url);
    return { status: 200, headers: {} };
  });
  await h.runHook("agent.open.before", { request: openRequest({ agentId: "run-1", provider: "claude" }) });
  const handlers = turnAfterHandlers(h);
  assert.equal(handlers.length, 2, "the Claude accounts' handler and stage 1's");
  const before = probes.length;
  // Paseo's snapshot of the agent fails with a TypeError, so stage 1's work throws.
  h.fail["agent.refresh"] = new TypeError("no snapshot");
  await strictChain([...handlers].reverse(), failedRun);
  assert.ok(
    logs.some((l) => l === "switchboard: stage 1 stopped for agent run-1: error (TypeError)"),
    logs.join("\n"),
  );
  assert.ok(probes.length > before, "the Claude accounts checked the account after the failed turn");
});

test("stage 1 still runs when the Claude accounts' work fails, with the Claude accounts first", async (t) => {
  const { h, logs } = plugin(t, async () => {
    throw new Error("gateway down");
  });
  await h.runHook("agent.open.before", { request: openRequest({ agentId: "run-1", provider: "claude" }) });
  // Paseo's snapshot and timeline of run-1 as stage 1 reads them.
  const agents = h.paseo.agents as { ref(id: string): object };
  const ref = agents.ref.bind(agents);
  agents.ref = (id: string) => ({
    ...ref(id),
    refresh: async () => ({
      agent: {
        id,
        model: null,
        labels: { "paseo.schedule-id": "sched-1" },
        metadata: {},
        pendingPermissions: [],
        workspaceId: "ws-a",
        archivedAt: null,
      },
      project: { projectKey: "prj-a", projectName: "Alpha" },
    }),
    timeline: {
      refetch: async () => ({
        requestId: "r",
        agentId: id,
        entries: [{ ...prompt("Report.", "t1") }, { ...answer("silent", "t1") }],
        hasOlder: false,
        hasNewer: false,
        error: null,
      }),
    },
  });
  await strictChain(turnAfterHandlers(h), failedRun);
  assert.ok(
    logs.some((l) => l.includes("could not handle the failed turn of agent run-1")),
    logs.join("\n"),
  );
  assert.ok(
    h.ops("agent.setMetadata").some((call) => call.id === "run-1"),
    "stage 1 wrote the run record",
  );
  assert.ok(logs.includes("switchboard: run run-1 of schedule sched-1: skipped (outcome-failed)"), logs.join("\n"));
});
