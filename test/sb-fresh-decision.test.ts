// Ported from Switchboard's `test/fresh-decision.test.ts`; the issue, ticket and spec numbers below are Switchboard's.
// Every write is decided by reads that begin after the plugin's last other call before it, by the
// same decision as the flow's first one, in full (issue #104, CODING_STANDARDS.md "Fresh decision").
// Each test changes what a write's decision reads while another call of the same flow is under way:
// a write that acts on a decision made before that call does what the change forbids.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTokenRpc } from "../shared/switchboard/rpc";
import { pairRule, settingsSchema } from "../shared/switchboard/settings";
import type { PaseoCalls } from "../server/stop";
import type { ListedSchedule } from "../server/switchboard/agent-schedules";
import { decideDone } from "../server/switchboard/done-decision";
import { THREAD_KEY, newMark, sealThread } from "../server/switchboard/keys";
import * as requestDecision from "../server/switchboard/request-decision";
import {
  decideDelete,
  decideList,
  decideMessage,
  decideOwnerDelete,
  decideReply,
  decideSchedule,
  requestContext,
  type ContextFields,
  type RequestContext,
} from "../server/switchboard/request-decision";
import { SCHEDULE_LABEL, decideRun, type TurnAfter } from "../server/switchboard/run-decision";
import type { ThreadState } from "../server/switchboard/thread-state";
import { fakeReads, fakeRequestReads } from "./switchboard/fake-reads";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { answer, prompt, type FakeProject, type Host, type PartOptions } from "./switchboard/harness";
import { active, addRun, archivedWorkspaces, duringRunRecordWrite, start as startStage1, turnAfter } from "./switchboard/runs";
import { TOKEN, addAgent, badgeOf, duringCreate, freePort, listenOnFreePort, send, start, waitFor } from "./switchboard/stage2";
import { ALPHA, ALPHA_ON, VALID, alphaWith, identityRefusal, ready as readyStage3 } from "./switchboard/stage3";

// ---- stage 1 ----

test("a schedule disabled while a report run's run record is written: no push for the report", async (t) => {
  const host = await startStage1(t);
  const run = addRun(host, { says: "2 deadline" });
  duringRunRecordWrite(host, () => void host.setSettings(active({ schedules: [] })));
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(host.notifications, [], "pushed although the schedule was no longer enabled");
});

test("push turned off while a report run's run record is written: no push", async (t) => {
  const host = await startStage1(t);
  const run = addRun(host, { says: "2 deadline" });
  duringRunRecordWrite(host, () => void host.setSettings(active({ schedules: [{ scheduleId: "sched-1", push: false }] })));
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(host.notifications, [], "pushed although the owner turned the push off");
});

test("a schedule disabled while a silent run is archived: its workspace is not archived", async (t) => {
  const host = await startStage1(t);
  const run = addRun(host);
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const archive = handle.archive;
    handle.archive = async () => {
      void host.setSettings(active({ schedules: [] }));
      return archive();
    };
    return handle;
  };
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), [], "workspace archived although the schedule was no longer enabled");
  assert.ok(host.logs.some((line) => line.includes("workspace not archived") && line.includes("(schedule-not-enabled)")), host.logs.join("\n"));
});

// Paseo reloads an archived agent in history mode for a timeline read and rebuilds its timeline from
// the provider's history: turn IDs may differ, and the provider may not replay it at all. The run's
// timeline, read before its archive, stands for the decision before the workspace archive.
test("a silent run whose timeline Paseo rebuilds after its archive: its workspace is still archived", async (t) => {
  const rebuilt: Array<[string, (host: Host) => void]> = [
    ["with another turn ID", (host) => void (host.agents.get("run-1")!.timeline = [prompt("Write the status report.", "t9"), answer("silent", "t9")])],
    ["not at all: the read fails", (host) => void (host.agents.get("run-1")!.timeline = "unreadable")],
  ];
  for (const [what, rebuild] of rebuilt) {
    await t.test(what, async (t) => {
      const host = await startStage1(t);
      const run = addRun(host);
      const ref = host.paseo.agents.ref;
      host.paseo.agents.ref = (id: string) => {
        const handle = ref(id);
        const archive = handle.archive;
        handle.archive = async () => {
          const archived = await archive();
          rebuild(host);
          return archived;
        };
        return handle;
      };
      await host.fire("agent.turn.after", turnAfter(run));
      assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"], host.logs.join("\n"));
      assert.equal(host.ops("agent.timeline").length, 2, "the timeline is read before the run record and before the run's archive only");
    });
  }
});

// ---- stage 2 ----

const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

/** Stage 2 on and listening with A → B allowed, a token set, agent-1 in Alpha. */
async function ready(t: TestContext, over: Record<string, unknown> = {}, deps: PartOptions["deps"] = {}) {
  const initial = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: await freePort(), pairs: [A_TO_B], rateLimitPerHour: 100, ...over };
  const { host } = await start(t, initial, deps);
  const settings = await listenOnFreePort(host, initial);
  const port = settings.listenPort;
  await host.rpc(setTokenRpc.name, { token: TOKEN });
  for (const p of [ALPHA, BETA]) host.projects.set(p.projectId, p);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  const post = (body: unknown, path = "/message", agentId = "agent-1") =>
    send(port, { path, headers: headers(agentId), body: JSON.stringify(body) }).catch(() => null);
  return { host, settings, post, duringCreate: (change: () => void) => duringCreate(host, change) };
}

const sentTexts = (host: Host) => host.ops("agent.send").map((c) => (c.arg as { text: string }).text);

test("the target project renamed while its message's agent is created: no text is sent, the agent is discarded", async (t) => {
  const { host, post, duringCreate } = await ready(t);
  duringCreate(() => host.projects.set(BETA.projectId, { ...BETA, name: "Beta Two" }));
  const answer = await post({ to: "Beta", text: "hello to a project that was renamed" });
  assert.equal(answer?.status, 404);
  assert.deepEqual(sentTexts(host), [], "the text went to a project the request no longer names");
  assert.equal(host.agents.get("created-1")?.archivedAt != null, true, "the agent is discarded");
});

test("the rate limit lowered while a message's agent is created: no text is sent", async (t) => {
  const { host, settings, post, duringCreate } = await ready(t);
  assert.equal((await post({ to: "Beta", text: "first message, within the limit" }))?.status, 202);
  duringCreate(() => void host.setSettings({ ...settings, rateLimitPerHour: 1 }));
  const answer = await post({ to: "Beta", text: "second message, over the lowered limit" });
  assert.equal(answer?.status, 429);
  assert.deepEqual(
    sentTexts(host).filter((text) => text.includes("second message")),
    [],
    "sent although the project is over the limit the owner set",
  );
});

test("a replying agent archived while its reply waits in its project's queue: the reply is not counted", async (t) => {
  const { host, post } = await ready(t, {}, { limits: { paseoCallMs: 500 } });
  const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
  const holder = JSON.parse(opened!.body).thread as string;
  // The first reply holds Beta's queue in its send.
  host.hang.send = true;
  const first = post({ text: "first reply, held in its send" }, "/reply", holder);
  await waitFor(() => host.ops("agent.send").some((c) => c.id === "agent-1"), "first reply send");
  const looked = host.ops("agent.refresh").filter((c) => c.id === holder).length;
  const second = post({ text: "second reply, holder archived" }, "/reply", holder);
  await waitFor(() => host.ops("agent.refresh").filter((c) => c.id === holder).length > looked, "second reply identified");
  host.agents.get(holder)!.archivedAt = "2026-12-05T10:00:01.000Z";
  host.hang.send = false;
  await first;
  const answer = await second;
  assert.equal(answer?.status, 404);
  const record = host.agents.get(holder)!.metadata["switchboard/thread"] as { replies: number };
  assert.equal(record.replies, 1, "the refused reply was counted");
});

// ---- stage 3 ----

/**
 * Alpha with one agent schedule (a0000001), on the in-process fake `paseo`. `duringList` runs a change while the
 * request's `ls` is under way: that `ls` answers only once the change is done, however loaded the machine is.
 */
async function withSlowList(t: TestContext) {
  let atList: (() => unknown) | null = null;
  const paseo = inProcessPaseo({
    now: () => "2026-12-05T10:00:00.000Z",
    begin: async (call) => {
      if (call.argv[1] !== "ls" || atList === null) return;
      const change = atList;
      atList = null;
      await change();
    },
  });
  const stage3 = await readyStage3(t, {}, {}, { exec: paseo.exec });
  assert.equal((await stage3.create()).status, 202);
  /** The `schedule <sub>` calls the fake saw. */
  const calls = (sub: "create" | "delete") => paseo.calls.filter((call) => call.argv[1] === sub);
  /** Runs `change` while the request's `ls` is under way; `request` is sent but not yet served. */
  const duringList = async (request: Promise<{ status: number; body: string }>, change: () => unknown) => {
    atList = change;
    const answer = await request;
    assert.equal(atList, null, "the request's ls ran, and the change during it");
    return answer;
  };
  return { ...stage3, paseo, calls, duringList };
}

test("stage 3 turned off during the ls before the delete of a DELETE /schedules/<id>: no CLI delete, 404", async (t) => {
  const { port, paseo, calls, remove, settle, duringList } = await withSlowList(t);
  const answer = await duringList(remove("a0000001"), () => settle({ agentSchedules: {} }));
  assert.equal(answer.status, 404);
  assert.equal(answer.body, (await identityRefusal(port)).body);
  assert.deepEqual(calls("delete"), [], "deleted although stage 3 was off");
  assert.deepEqual(paseo.schedules.map((s) => s.id), ["a0000001"]);
});

test("the sender archived during the ls before the delete of a DELETE /schedules/<id>: no CLI delete, 404", async (t) => {
  const { host, paseo, calls, remove, duringList } = await withSlowList(t);
  const answer = await duringList(remove("a0000001"), () => (host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:01.000Z"));
  assert.equal(answer.status, 404);
  assert.deepEqual(calls("delete"), [], "deleted for an archived sender");
  assert.deepEqual(paseo.schedules.map((s) => s.id), ["a0000001"]);
});

test("stage-3 rules changed during the cap's ls: the create, checked on the rules read before, is refused, no CLI create", async (t) => {
  const { host, calls, create, settle, duringList } = await withSlowList(t);
  // The owner raises the cap; the decision's last settings read no longer shows the rules it checked.
  const answer = await duringList(create({ ...VALID, cron: "0 18 * * *" }), () => settle({ agentSchedules: alphaWith({ cap: 5 }) }));
  assert.equal(answer.status, 404);
  assert.equal(calls("create").length, 1);
  assert.ok(host.logs.some((l) => l.includes(": 404 (rule-changed); refused before paseo schedule create")));
});

test("switched back to Switchboard while paseo schedule create runs: the schedule stays, the owner's push is not sent", async (t) => {
  let during: () => Promise<unknown> = async () => undefined;
  const paseo = inProcessPaseo({ now: () => "2026-12-05T10:00:00.000Z", begin: async (call) => void (call.argv[1] === "create" ? await during() : undefined) });
  const { host, create, settle } = await readyStage3(t, {}, {}, { exec: paseo.exec });
  // The owner moves the job back while the create is under way; the push is decided after it.
  during = () => settle({ activeIn: "not-here" });
  const answered = create().catch(() => null);
  await waitFor(() => host.logs.some((line) => line.includes("request from agent agent-1")), "the request ended");
  await answered;
  assert.equal(paseo.calls.filter((call) => call.argv[1] === "create").length, 1, "the create ran");
  assert.deepEqual(host.notifications, [], "a push while Switchboard does the job");
});

// ---- the token and the badge, asked right after each decision's settings read ----

const NOW_TIME = "2026-12-05T10:00:00.000Z";
const SECRET = Buffer.alloc(32, 7);
/** The rule from `from` to `to`. */
const pair = (from: FakeProject, to: FakeProject) => ({ fromProject: from.projectId, toProject: to.projectId, provider: "claude", model: "opus", mode: "plan" });
/** Messages and replies between Alpha and Beta, Alpha's agent schedules on, the job here. */
const OPEN_SETTINGS = settingsSchema.parse({ activeIn: "agent-vault", stage2Enabled: true, pairs: [pair(ALPHA, BETA), pair(BETA, ALPHA)], agentSchedules: ALPHA_ON });
/** The thread record agent-1 in Alpha holds: a message from agent-0 in Beta, replied to once. */
const HELD = sealThread(SECRET, "agent-1", { v: 1, fromAgent: "agent-0", fromProject: BETA.projectId, toProject: ALPHA.projectId, created: NOW_TIME, replies: 1 });

/** A schedule of Alpha in Paseo's list, its mark signed with `secret`. */
const markedRow = (id: string, secret: Buffer): ListedSchedule => ({
  id,
  name: `Daily build check #${newMark(secret, ALPHA.projectId, new Date(Date.parse(NOW_TIME) + 7 * 24 * 3600_000)).mark}`,
  cron: "0 9 * * *",
  timezone: null,
  everyMs: null,
  status: "active",
  nextRunAt: null,
  lastRunAt: null,
});

/**
 * A request of agent-1 in Alpha whose service token is replaced once its `flipAt`-th settings read began, with every
 * read a decision of a route makes answered so that it gets that far.
 */
function tokenReplacedAt(flipAt: number) {
  let settingsReads = 0;
  const open = (project: FakeProject) => ({ state: "open", project: { id: project.projectId, name: project.name }, metadata: { [THREAD_KEY]: HELD }, agent: {} }) as never;
  const reads = fakeRequestReads({
    projects: async () => ({ ok: true, value: [ALPHA, BETA].map((p) => ({ projectId: p.projectId, projectDisplayName: p.name, projectRootPath: p.rootPath })) as never }),
    agent: async (id) => (id === "agent-1" ? open(ALPHA) : id === "agent-0" || id === "agent-new" ? open(BETA) : { state: "unknown" }),
    scheduleList: async () => ({ ok: true, rows: new Map([["a0000001", markedRow("a0000001", SECRET)]]) }),
    settings: async () => {
      settingsReads++;
      return { state: "ready", values: OPEN_SETTINGS };
    },
  });
  const fields = {
    sender: { agentId: "agent-1", projectId: ALPHA.projectId, projectName: ALPHA.name },
    credentials: () => (settingsReads >= flipAt ? "service-token" : null),
    stopped: () => false,
    active: () => true,
    counted: { over: () => false },
    clock: () => new Date(NOW_TIME),
    secret: SECRET,
    threads: { fresh: (_secret: Buffer, _holder: string, held: unknown) => held },
    limits: { cliMs: 1000 },
    unclear: { count: () => 0 },
  };
  return { ctx: requestContext(reads, fields as unknown as ContextFields), settingsReads: () => settingsReads };
}

/**
 * Every decision of a request's routes, made on `ctx`: allowed, or refused with its reason. Keyed by the function of
 * `request-decision.ts` each case calls, so a new decision there is missed only by a test that fails (below).
 */
const DECISIONS: Record<string, Record<string, (ctx: RequestContext) => Promise<{ ok: boolean; reason?: string }>>> = {
  decideMessage: {
    "a message's create": (ctx) => decideMessage(ctx, BETA.name, { write: "create-agent" }),
    "a message's record": (ctx) => decideMessage(ctx, BETA.name, { write: "write-record", made: { agentId: "agent-new", targetProject: BETA.projectId, rule: pairRule(OPEN_SETTINGS, ALPHA.projectId, BETA.projectId)! } }),
    "a message's send": (ctx) => decideMessage(ctx, BETA.name, { write: "send-message", made: { agentId: "agent-new", targetProject: BETA.projectId, rule: pairRule(OPEN_SETTINGS, ALPHA.projectId, BETA.projectId)! } }),
  },
  decideReply: {
    "a reply's count": (ctx) => decideReply(ctx, null),
    "a reply's send": (ctx) => decideReply(ctx, HELD),
  },
  decideSchedule: { "a schedule's create": (ctx) => decideSchedule(ctx, { ...VALID }) },
  decideList: { "the schedule list": (ctx) => decideList(ctx) },
  decideDelete: { "a schedule's delete": (ctx) => decideDelete(ctx, "a0000001") },
};

/**
 * The decisions of `request-decision.ts` that are not a request's decision before a write or answer: the owner's push
 * after a create reads the settings alone, without the request's token (SX1), and the owner's delete is the owner's,
 * with no request and no token.
 */
const OTHER_DECISIONS = ["decideOwnerDelete", "decidePush"];

test("the list of a request's decisions names every decision request-decision.ts exports", () => {
  const exported = Object.entries(requestDecision)
    .filter(([name, value]) => name.startsWith("decide") && typeof value === "function")
    .map(([name]) => name)
    .filter((name) => !OTHER_DECISIONS.includes(name))
    .sort();
  assert.deepEqual(Object.keys(DECISIONS).sort(), exported);
});

test("every decision of a request refuses a service token replaced while any of its settings reads ran", async () => {
  for (const [what, decide] of Object.values(DECISIONS).flatMap((cases) => Object.entries(cases))) {
    // Without a change, the decision allows; how many settings reads it makes is what is varied below.
    const unchanged = tokenReplacedAt(Infinity);
    const allowed = await decide(unchanged.ctx);
    assert.ok(allowed.ok && unchanged.settingsReads() > 0, `${what}: ${JSON.stringify(allowed)}`);
    for (let at = 1; at <= unchanged.settingsReads(); at++) {
      const decided = await decide(tokenReplacedAt(at).ctx);
      assert.equal(decided.reason, "service-token", `${what}, token replaced during settings read ${at}`);
    }
  }
});

// ---- keys taken over while a decision reads ----

const OLD_SECRET = Buffer.alloc(32, 1);
const NEW_SECRET = Buffer.alloc(32, 2);

test("the owner's delete verifies the mark with the secret held after its last read: keys taken over meanwhile count", async () => {
  let secret = OLD_SECRET;
  const reads = fakeReads({
    scheduleList: async () => ({ ok: true, rows: new Map([["a0000001", markedRow("a0000001", NEW_SECRET)]]) }),
    settings: async () => {
      // The takeover replaces the keys while the settings are read.
      secret = NEW_SECRET;
      return { state: "ready", values: OPEN_SETTINGS };
    },
  });
  const decided = await decideOwnerDelete({ get secret() { return secret; } }, reads, () => true, "a0000001");
  assert.equal(decided.ok, true, JSON.stringify(decided));
});

test("a run's decision verifies its schedule's mark with the secret held after the schedule list was read", async () => {
  let secret = OLD_SECRET;
  const run = { id: "run-1", background: false, parentAgentId: null, workspaceId: null, metadata: {} };
  const reads = fakeReads({
    agent: async () => ({
      state: "open",
      project: { id: ALPHA.projectId, name: ALPHA.name },
      metadata: {},
      agent: { ...run, labels: { [SCHEDULE_LABEL]: "a0000001" }, pendingPermissions: [] } as never,
    }),
    settings: async () => ({ state: "ready", values: OPEN_SETTINGS }),
    scheduleList: async () => {
      // The takeover replaces the keys while Paseo's list is read; the list shows the schedule under the new ones.
      secret = NEW_SECRET;
      return { ok: true, rows: new Map([["a0000001", markedRow("a0000001", NEW_SECRET)]]) };
    },
    firstTurn: async () => ({ kind: "one-turn", answer: "2 checks failed" }),
  });
  const deps = { reads: () => reads, secret: () => secret, active: () => true };
  const event = { agent: run, turnId: "t1", outcome: { kind: "completed" } } as unknown as TurnAfter;
  const decided = await decideRun(deps, event, {} as PaseoCalls, "first");
  assert.equal(decided.row, "report", JSON.stringify(decided));
});

test("archive when done verifies the agent's record with the secret held after its settings read: keys taken over meanwhile keep it", async () => {
  let secret = OLD_SECRET;
  const record = sealThread(OLD_SECRET, "agent-msg", { v: 1, fromAgent: "agent-1", fromProject: ALPHA.projectId, toProject: BETA.projectId, created: NOW_TIME, replies: 1, done: true });
  const values = settingsSchema.parse({ ...OPEN_SETTINGS, pairs: [{ ...pair(ALPHA, BETA), archiveWhenDone: true }] });
  const reads = fakeReads({
    agent: async () => ({ state: "open", project: { id: BETA.projectId, name: BETA.name }, metadata: { [THREAD_KEY]: record }, agent: { status: "idle" } as never }),
    settings: async () => {
      // The takeover replaces the keys while the settings are read: the record no longer verifies.
      secret = NEW_SECRET;
      return { state: "ready", values };
    },
  });
  const threads = { fresh: (_secret: Buffer, _holder: string, held: unknown) => held } as unknown as ThreadState;
  const deps = { reads: () => reads, secret: () => secret, threads: () => threads, stopped: () => false, active: () => true };
  const event = { agent: { id: "agent-msg", metadata: { [THREAD_KEY]: record } }, turnId: "t1", outcome: { kind: "completed" } } as unknown as TurnAfter;
  const decided = await decideDone(deps, event, {} as PaseoCalls);
  assert.deepEqual(decided, { archive: false, reason: "no-thread", quiet: true });
});
