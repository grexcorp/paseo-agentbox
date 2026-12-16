// The class rule of CONTRIBUTING.md "Known classes" (the section on state read at one point of an async flow and used at a
// later one) for what stage 1's interleaving test (`sb-stage1-interleave.test.ts`) does not reach: the listener's
// routes, which wait in their sending project's queue, and the changes of the keys, which wait in the keys' queue (the
// takeover's import, `token.set`). One table drives it: a flow for every route (`Record<Route, RouteFlow>`, so a new
// route without a flow is a type error) and one list of changes, each made right before the n-th call of the flow takes
// effect, for every n: for a route, the sender moved to another project, the owner's rule for the request removed, a
// new service token set, the keys taken over from Switchboard with the same token (so only the badge no longer
// matches), and the job back with Switchboard; for the keys, the job moved. The wait in a queue is a call too: another
// request is held in its first call in the sending project's queue (and in the other project's, where a moved sender
// waits), and its release is the call `queue.ahead`, made once the flow's request waits behind it; in the keys' queue
// another change of the keys is held, and its write is the call `ahead.write`, made once the flow's change is queued
// (`keys.queued`) behind it. A write, or an answer with Paseo's data, that the change forbids may still happen only in
// the rest window (`actedOnOld`): no read that sees the change and no other call came after it, only the reads the rest
// window names (docs/invariants.md SX1, SL4, SS9, TK6, SL5, SK7). The job back with Switchboard, and the takeover of the
// keys on the way, close the listener: that cuts the request's connection, not its handler, which goes on and is
// refused by its next decision (SL3). So every case waits for the handler's log line and checks the writes it made, not
// only the answer.
import { AsyncLocalStorage } from "node:async_hooks";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { THREAD_KEY } from "../server/switchboard/keys";
import type { RequestSubject } from "../server/switchboard/texts";
import { setTokenRpc, takeoverImportRpc, takeoverStatusRpc } from "../shared/switchboard/rpc";
import { settingsSchema, switchBack, switchTo, type Settings } from "../shared/switchboard/settings";
import { until } from "./harness";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { createHost, spyKeys, startPart, withSwitchboard, type Host, type PacedCall } from "./switchboard/harness";
import { NOW, TOKEN, addAgent, send, sha256, type Reply } from "./switchboard/stage2";
import { ALPHA, BETA, ready } from "./switchboard/stage3";

/** Set while a change of a case is made: what the part does in reply to it is not the flow's. */
const outside = new AsyncLocalStorage<true>();
/** Set while an RPC's flow runs (`inFlow`): an apply of the settings begun before it is not the flow's. */
const flowing = new AsyncLocalStorage<true>();
const inFlow = <T>(run: () => Promise<T>): Promise<T> => flowing.run(true, run);

/**
 * Records the calls of one flow and hands each, with its index, to `each` before it takes effect. Calls made while
 * `each` runs (the part following a settings change) are left out, and with `rpc` every call outside `inFlow`. A
 * request to the listener runs in the listener's own context, so for it every other call counts. What `each` throws is
 * kept in `errors`, so a change that could not be made fails the case, not the flow's call.
 */
function recorder(each: (call: PacedCall, index: number) => Promise<void>, { rpc = false } = {}) {
  const calls: PacedCall[] = [];
  const errors: unknown[] = [];
  let on = false;
  return {
    calls,
    errors,
    start: () => void (on = true),
    stop: () => void (on = false),
    async seen(call: PacedCall): Promise<void> {
      if (!on || outside.getStore() === true || (rpc && flowing.getStore() !== true)) return;
      calls.push(call);
      await outside.run(true, () => each(call, calls.length - 1)).catch((error: unknown) => void errors.push(error));
    },
  };
}

interface Change<Part> {
  what: string;
  make(part: Part): Promise<unknown> | void;
  /** The reads that see the change, by their label. */
  seenBy: ReadonlySet<string>;
  /** The reads that may lie between the change and the forbidden answer or write without seeing it: its rest window. */
  rest: ReadonlySet<string>;
}

/** What a change's reads are named by: an agent read as the sender's or another agent's, any other call by its operation. */
type Label = (call: PacedCall) => string;
const byOp: Label = (call) => call.op;

/**
 * Whether the answer or write at `acted` acts on the state before a change made right before call `at`: some call
 * between them is a read that sees the change (the decision should have refused), or is not one of the change's rest
 * window.
 */
function actedOnOld(calls: readonly PacedCall[], at: number, acted: number, change: Change<never>, label: Label = byOp): string | null {
  const between = calls.slice(at, acted).map(label);
  const outsideRest = (read: string) => change.seenBy.has(read) || !change.rest.has(read);
  return between.some(outsideRest) ? `after ${between.join(", ")}` : null;
}

const status = async (host: Host): Promise<string> => ((await host.rpc(takeoverStatusRpc.name, {})) as { state: string }).state;

// ---- The listener's routes ----

const PAIR = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

/** Every route of the listener, as `requests.ts` keys its handlers. */
type Route = RequestSubject["route"];

type Routed = Awaited<ReturnType<typeof readyToRoute>>;

/**
 * The part listening with stage 3 on for Alpha and the pair Alpha to Beta, agent-3 beside agent-1 in Alpha, Switchboard's
 * files on the host with the part's service token (a takeover changes the secret alone), and the in-process fake
 * `paseo` whose every call is a call.
 */
async function readyToRoute(t: TestContext, seen: (call: PacedCall) => Promise<void>) {
  const host = createHost();
  withSwitchboard(host);
  writeFileSync(join(host.dir, "plugin-data", "switchboard", "token-sha256"), sha256(TOKEN), { mode: 0o600 });
  const cli = inProcessPaseo({ now: () => NOW, begin: (call) => seen({ op: `schedule.${call.argv[1]}` }) });
  const part = await ready(t, { pairs: [PAIR] }, {}, { exec: cli.exec, host });
  addAgent(part.host, "agent-3", { id: ALPHA.projectId, name: ALPHA.name });
  part.host.paced.by = seen;
  return part;
}

/** POST /message from agent-1 in Alpha to Beta. */
const message = (part: Routed) => send(part.port, { headers: part.headers("agent-1"), body: JSON.stringify({ to: "Beta", text: "hello" }) });

/** A write of a thread record: a message's record or a reply's count, not the removal of a record. */
const recordWrite = (call: PacedCall) => call.op === "agent.setMetadata" && (call.arg as Record<string, unknown> | undefined)?.[THREAD_KEY] != null;

/** The IDs a GET /schedules answer lists. */
const listed = (answer: Reply): string[] => (JSON.parse(answer.body) as { schedules: Array<{ id: string }> }).schedules.map((s) => s.id);

/** What a request came to: its answer (null when the connection was cut) and the log line its handler wrote. */
interface Outcome {
  answer: Reply | null;
  line: string;
}

/** One request of a route, and what it writes or gives out that a change can forbid. */
interface RouteFlow {
  /** The request's method and path. */
  what: string;
  /** The agent that sends the request. */
  sender: string;
  /** What the request needs first: a schedule to list or delete, a thread to reply on. */
  before(part: Routed): Promise<void>;
  run(part: Routed): Promise<Reply>;
  /** What the request does without a change, by its outcome and calls: something every change below can forbid. */
  works(outcome: Outcome, ops: readonly string[]): void;
  /**
   * Whether a call writes what the request's decisions decide: not the owner's push about a schedule the request
   * created, which rests on the settings alone, nor the archive of a message's own agent with the removal of its
   * record, which need no read (SX1).
   */
  forbidden(call: PacedCall): boolean;
  /** Whether the request gave out Paseo's data: by its answer, or by its log line when the connection was cut. */
  givesOut(outcome: Outcome): boolean;
  /** A change of the owner's rule the request rests on. */
  rule: { what: string; make(part: Routed): Promise<unknown> };
  /** The reads a decision makes after the sender's: the rest window of a move of the sender. */
  afterSender: string[];
}

const STAGE3_OFF = { what: "the project's stage 3 is switched off", make: (part: Routed) => part.settle({ agentSchedules: {} }) };
const PAIR_REMOVED = { what: "the pair rule is removed", make: (part: Routed) => part.settle({ pairs: [] }) };

async function oneSchedule(part: Routed): Promise<void> {
  assert.equal((await part.create()).status, 202);
}

const nothingGivenOut = () => false;

const ROUTES: Record<Route, RouteFlow> = {
  list: {
    what: "GET /schedules",
    sender: "agent-1",
    before: oneSchedule,
    run: (part) => part.list(),
    works: ({ answer }, ops) => {
      assert.ok(answer !== null && answer.status === 200, answer?.body);
      assert.deepEqual(listed(answer), ["a0000001"]);
      assert.ok(ops.includes("schedule.ls"), ops.join(", "));
    },
    forbidden: () => false,
    givesOut: ({ answer, line }) => (answer === null ? / [1-9][0-9]* listed, /.test(line) : answer.status === 200 && listed(answer).length > 0),
    rule: STAGE3_OFF,
    afterSender: ["settings.read"],
  },
  delete: {
    what: "DELETE /schedules/<id>",
    sender: "agent-1",
    before: oneSchedule,
    run: (part) => part.remove("a0000001"),
    works: ({ answer }, ops) => {
      assert.equal(answer?.status, 202, answer?.body);
      assert.ok(ops.includes("schedule.delete"), ops.join(", "));
    },
    forbidden: (call) => call.op === "schedule.delete",
    givesOut: nothingGivenOut,
    rule: STAGE3_OFF,
    afterSender: ["settings.read"],
  },
  schedule: {
    what: "POST /schedules",
    sender: "agent-1",
    before: async () => undefined,
    run: (part) => part.create(),
    works: ({ answer }, ops) => {
      assert.equal(answer?.status, 202, answer?.body);
      assert.ok(ops.includes("schedule.create"), ops.join(", "));
    },
    forbidden: (call) => call.op === "schedule.create",
    givesOut: nothingGivenOut,
    rule: STAGE3_OFF,
    afterSender: ["settings.read"],
  },
  message: {
    what: "POST /message",
    sender: "agent-1",
    before: async () => undefined,
    run: message,
    works: ({ answer }, ops) => {
      assert.equal(answer?.status, 202, answer?.body);
      assert.ok(ops.includes("agent.create") && ops.includes("agent.send"), ops.join(", "));
    },
    forbidden: (call) => call.op === "agent.create" || call.op === "agent.send" || recordWrite(call),
    givesOut: nothingGivenOut,
    rule: PAIR_REMOVED,
    // A write into the agent the message created reads that agent after the sender.
    afterSender: ["agent.read", "settings.read"],
  },
  reply: {
    what: "POST /reply",
    sender: "created-1",
    before: async (part) => {
      const started = await message(part);
      assert.deepEqual([started.status, started.body], [202, JSON.stringify({ thread: "created-1" })]);
    },
    run: (part) => send(part.port, { path: "/reply", headers: part.headers("created-1"), body: JSON.stringify({ text: "done" }) }),
    works: ({ answer }, ops) => {
      assert.equal(answer?.status, 202, answer?.body);
      assert.ok(ops.includes("agent.send"), ops.join(", "));
    },
    forbidden: (call) => call.op === "agent.send" || recordWrite(call),
    givesOut: nothingGivenOut,
    rule: PAIR_REMOVED,
    // The thread's origin agent is read after the sender.
    afterSender: ["agent.read", "settings.read"],
  },
};

/** Moves `agentId` to the other of Alpha and Beta, as the owner moving its workspace would. */
function moveToOtherProject(part: Routed, agentId: string): void {
  const workspace = part.host.workspaces.get(part.host.agents.get(agentId)!.workspaceId!)!;
  const to = workspace.projectId === ALPHA.projectId ? BETA : ALPHA;
  Object.assign(workspace, { projectId: to.projectId, projectName: to.name });
}

/** Saves `next` over the settings and waits until the part is where its switch puts it. */
async function switchJob(part: Routed, next: Record<string, unknown>, state: "active" | "inactive"): Promise<void> {
  await part.settle(next);
  await until(async () => (await status(part.host)) === state, `the part is ${state}`);
}

/**
 * The keys taken over from Switchboard, as the owner does it: the job back with Switchboard, the import, the job here
 * again. The token stays the same, the secret is Switchboard's: only the request's badge no longer matches.
 */
async function takeOverKeys(part: Routed): Promise<void> {
  await switchJob(part, { activeIn: "not-here" }, "inactive");
  await part.host.rpc(takeoverImportRpc.name, {});
  await switchJob(part, {}, "active");
}

/** The changes for a route: the sender moved, the owner's rule removed, a new token set, the badge no longer matching, the job back. */
function routeChanges(flow: RouteFlow): Array<Change<Routed>> {
  // Each but the move is checked by the decisions' settings read and, right after it from memory, the token and badge.
  const bySettings = { seenBy: new Set(["settings.read"]), rest: new Set<string>() };
  return [
    { what: "the sender is moved to another project", make: (part) => moveToOtherProject(part, flow.sender), seenBy: new Set(["sender.read"]), rest: new Set(flow.afterSender) },
    { what: flow.rule.what, make: flow.rule.make, ...bySettings },
    { what: "a new service token is set", make: (part) => part.host.rpc(setTokenRpc.name, { token: "the-next-token" }), ...bySettings },
    { what: "the keys are taken over from Switchboard with the same token", make: takeOverKeys, ...bySettings },
    { what: "the job is back with Switchboard", make: (part) => switchJob(part, { activeIn: "not-here" }, "inactive"), ...bySettings },
  ];
}

const routeLabel =
  (sender: string): Label =>
  (call) =>
    call.op === "agent.refresh" ? (call.id === sender ? "sender.read" : "agent.read") : call.op;

/** A request that waits in its project's queue only for its first call there, the settings read, then is refused. */
const AHEAD = { agentIn: { [ALPHA.projectId]: "agent-3", [BETA.projectId]: "agent-2" }, body: "{" };

/**
 * One request of `flow`, with `each` called before every call of it. A request from Alpha and one from Beta are held
 * first in their settings read, the first call in their project's queue, so the flow's request waits behind one of them
 * (behind Beta's when its sender was moved there); once its first call, the sender's read, has taken effect and the
 * request entered its queue, the call `queue.ahead` lets both go on. Ends once the request's handler wrote its log line.
 */
async function runRoute(t: TestContext, flow: RouteFlow, each: (part: Routed, index: number) => Promise<void>) {
  let started: Routed | null = null;
  const rec = recorder((_, index) => each(started!, index));
  let holding = 0;
  const held: Array<() => void> = [];
  let queued: Promise<void> | null = null;
  const part = await readyToRoute(t, async (call) => {
    if (holding > 0 && call.op === "settings.read") {
      holding--;
      await new Promise<void>((resolve) => held.push(resolve));
      return;
    }
    await rec.seen(call);
    // Only for the flow's own first call: a change made before it makes calls of its own meanwhile.
    if (queued === null && rec.calls[0] === call) {
      // The sender's read resolves the request's way into its queue with nothing more awaited than its own calls.
      queued = new Promise<void>((resolve) => setImmediate(resolve)).then(async () => {
        await rec.seen({ op: "queue.ahead" });
        for (const release of held) release();
      });
    }
  });
  started = part;
  await flow.before(part);
  holding = 2;
  const aheads = Object.values(AHEAD.agentIn).map((agentId) =>
    send(part.port, { path: "/schedules", headers: part.headers(agentId), body: AHEAD.body }).catch(() => null),
  );
  await until(() => held.length === 2, "a request from each project waits in its project's queue");
  const from = part.host.logs.length;
  const lineOf = () =>
    part.host.logs
      .slice(from)
      .find((line) => line.includes(` request from agent ${flow.sender} `) || line.includes(" request refused (") || line.includes(" request failed"));
  rec.start();
  const answer = await flow.run(part).catch(() => null);
  await until(() => lineOf() !== undefined, "the request's handler wrote its log line");
  rec.stop();
  if (queued === null) for (const release of held) release();
  await queued;
  await Promise.all(aheads);
  return { calls: rec.calls, errors: rec.errors, outcome: { answer, line: lineOf()! } };
}

for (const flow of Object.values(ROUTES)) {
  test(`${flow.what}: every change after any call of the request, also while it waits in its project's queue: no write or answer acts on the state before it, but in the rest window`, async (t) => {
    const label = routeLabel(flow.sender);
    let length = 0;
    await t.test("without a change", async (t) => {
      const { calls, errors, outcome } = await runRoute(t, flow, async () => {});
      assert.deepEqual(errors, []);
      const ops = calls.map(label);
      // The request waits in its queue right after it identified its sender.
      assert.deepEqual(ops.slice(0, 2), ["sender.read", "queue.ahead"], ops.join(", "));
      flow.works(outcome, ops);
      length = calls.length;
    });
    const changes = routeChanges(flow);
    const reached = new Map(changes.map((change) => [change.what, 0]));
    for (const change of changes) {
      for (let at = 0; at < length; at++) {
        await t.test(`${change.what} before call ${at}`, async (t) => {
          const { calls, errors, outcome } = await runRoute(t, flow, async (part, index) => {
            if (index === at) await change.make(part);
          });
          assert.deepEqual(errors, []);
          // The same calls as without a change lead up to it, so it is made.
          assert.ok(calls.length > at, calls.map(label).join(", "));
          reached.set(change.what, reached.get(change.what)! + 1);
          const acted = calls.flatMap((call, index) => (index >= at && flow.forbidden(call) ? [index] : []));
          if (flow.givesOut(outcome)) acted.push(calls.length);
          for (const w of acted) assert.equal(actedOnOld(calls, at, w, change, label), null, `call ${w}: ${calls.map(label).join(", ")}; ${outcome.line}`);
        });
      }
    }
    for (const change of changes) assert.equal(reached.get(change.what), length, `${change.what}: made before every call`);
  });
}

// ---- The keys' queue: the import and token.set ----

const stateOf = (doc: Settings) => (doc.activeIn === "agent-vault" ? "active" : "inactive");

interface KeyFlow {
  what: string;
  /** The document the change held ahead of the flow's in the keys' queue is started on. */
  doc: Partial<Settings>;
  /** That change, and the switch saved while it is held: the document the flow starts on. */
  ahead: { run(host: Host): Promise<unknown>; then(doc: Settings): Settings };
  run(host: Host): Promise<unknown>;
  /** The switch that forbids the flow's write of the keys. */
  change: Change<{ host: Host; doc: Settings }>;
}

const KEY_FLOWS: KeyFlow[] = [
  {
    what: "the import",
    doc: { activeIn: "agent-vault" },
    ahead: { run: (host) => host.rpc(setTokenRpc.name, { token: "the-owner-token" }), then: switchBack },
    run: (host) => host.rpc(takeoverImportRpc.name, {}),
    change: {
      what: "the job moves to Agent Vault",
      make: ({ host, doc }) => host.setSettings(switchTo(doc)),
      seenBy: new Set(["settings.read"]),
      rest: new Set(),
    },
  },
  {
    what: "token.set",
    doc: { activeIn: "not-here" },
    ahead: { run: (host) => host.rpc(takeoverImportRpc.name, {}), then: switchTo },
    run: (host) => host.rpc(setTokenRpc.name, { token: "the-next-token" }),
    change: {
      what: "the job is back with Switchboard",
      make: ({ host, doc }) => host.setSettings(switchBack(doc)),
      seenBy: new Set(["settings.read"]),
      rest: new Set(),
    },
  },
];

/**
 * The part with Switchboard on the host and its keys open, a change of the keys held in their queue (its write waits)
 * and the switch `ahead.then` saved meanwhile, so the flow's change waits behind it. Each write of the keys is the
 * call `keys.write` (the takeover record `record.write`), and the flow's change once queued the call `keys.queued`,
 * after which the change ahead lands: its write is the flow's call `ahead.write`, made while the flow's change waits
 * behind it. `finish` lets it land for a flow refused before it queued its change.
 */
async function readyForKeys(t: TestContext, flow: KeyFlow, seen: (call: PacedCall) => Promise<void>) {
  const host = createHost();
  withSwitchboard(host);
  let doc = settingsSchema.parse(flow.doc);
  const part = await startPart(t, { host, settings: doc, deps: { now: () => new Date(NOW) } });
  await until(async () => (await status(host)) === stateOf(doc), "the job is where the document says");
  let holding = true;
  let release: (() => void) | null = null;
  part.host.paced.by = seen;
  spyKeys(t, part, {
    async onWrite(names) {
      if (holding) {
        holding = false;
        await new Promise<void>((resolve) => (release = resolve));
        await inFlow(() => seen({ op: "ahead.write", arg: names }));
        return;
      }
      await seen({ op: names.includes("takeover.json") ? "record.write" : "keys.write", arg: names });
    },
    async onQueued(change) {
      await seen({ op: "keys.queued", arg: change });
      release?.();
    },
  });
  const ahead = flow.ahead.run(host).catch(() => undefined);
  await until(() => release !== null, "the change ahead waits in the keys' queue");
  doc = flow.ahead.then(doc);
  await host.setSettings(doc);
  await until(async () => (await status(host)) === stateOf(doc), "the job is where the switch put it");
  const finish = async (): Promise<void> => {
    release?.();
    await ahead;
  };
  return { host, doc, finish };
}

for (const flow of KEY_FLOWS) {
  test(`${flow.what}: ${flow.change.what} after any call, also while the change waits in the keys' queue behind another: no write of the keys acts on the state before it, but in the rest window`, async (t) => {
    let length = 0;
    await t.test("without a change", async (t) => {
      const rec = recorder(async () => {}, { rpc: true });
      const { host, finish } = await readyForKeys(t, flow, rec.seen);
      rec.start();
      await inFlow(() => flow.run(host));
      rec.stop();
      await finish();
      const ops = rec.calls.map((c) => c.op);
      // The change ahead lands while the flow's change waits behind it, before the flow's check and write.
      const [queued, ahead, write] = ["keys.queued", "ahead.write", "keys.write"].map((op) => ops.indexOf(op));
      assert.ok(queued! >= 0 && ahead! > queued! && write! > ahead!, ops.join(", "));
      length = rec.calls.length;
    });
    let made = 0;
    for (let at = 0; at < length; at++) {
      await t.test(`${flow.change.what} before call ${at}`, async (t) => {
        let started: { host: Host; doc: Settings } | null = null;
        const rec = recorder(
          async (_, index) => {
            if (index === at) await flow.change.make(started!);
          },
          { rpc: true },
        );
        const ready = await readyForKeys(t, flow, rec.seen);
        started = ready;
        rec.start();
        await inFlow(() => flow.run(ready.host)).catch(() => undefined);
        rec.stop();
        await ready.finish();
        assert.deepEqual(rec.errors, []);
        assert.ok(rec.calls.length > at, rec.calls.map((c) => c.op).join(", "));
        made++;
        const ops = rec.calls.map((c) => c.op);
        const w = ops.indexOf("keys.write", at);
        // The takeover record is written only after the keys it records.
        if (ops.includes("record.write")) assert.ok(ops.indexOf("keys.write") >= 0 && ops.indexOf("keys.write") < ops.indexOf("record.write"), ops.join(", "));
        if (w < 0) return;
        assert.equal(actedOnOld(rec.calls, at, w, flow.change), null, ops.join(", "));
      });
    }
    assert.equal(made, length, `changes made: ${made}`);
  });
}

test("the check: an answer or write after a call outside the rest window, or after a read that sees the change, acts on the old state", () => {
  const call = (read: string): PacedCall =>
    read === "sender.read" ? { op: "agent.refresh", id: "agent-1" } : read === "agent.read" ? { op: "agent.refresh", id: "agent-2" } : { op: read };
  const calls = (...reads: string[]) => reads.map(call);
  const label = routeLabel("agent-1");
  const [moved, stage3Off, token, keys, back] = routeChanges(ROUTES.list);
  assert.equal(actedOnOld(calls("sender.read", "settings.read", "schedule.ls"), 1, 3, moved!, label), "after settings.read, schedule.ls");
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 2, 3, moved!, label), null);
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 1, 3, moved!, label), "after sender.read, settings.read");
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 2, 3, stage3Off!, label), "after settings.read");
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 3, 3, token!, label), null);
  // The wait in the project's queue is no read of any rest window.
  assert.equal(actedOnOld(calls("sender.read", "queue.ahead", "settings.read"), 1, 2, moved!, label), "after queue.ahead");
  for (const change of [keys!, back!]) assert.equal(actedOnOld(calls("sender.read", "queue.ahead", "settings.read"), 2, 3, change, label), "after settings.read");
  // A message's write into its agent reads that agent after the sender: in the rest window of a move of the sender.
  const [messageMoved] = routeChanges(ROUTES.message);
  assert.equal(actedOnOld(calls("sender.read", "agent.read", "settings.read", "agent.send"), 1, 3, messageMoved!, label), null);
  assert.equal(actedOnOld(calls("sender.read", "agent.read", "settings.read", "agent.send"), 0, 3, messageMoved!, label), "after sender.read, agent.read, settings.read");
  const importing = KEY_FLOWS[0]!.change;
  assert.equal(actedOnOld(calls("settings.read", "settings.read", "keys.queued", "keys.write"), 2, 3, importing), "after keys.queued");
  // A check asked when the change was queued, not at its turn: the write after the change ahead acts on the old state.
  assert.equal(actedOnOld(calls("settings.read", "keys.queued", "ahead.write", "keys.write"), 2, 3, importing), "after ahead.write");
  assert.equal(actedOnOld(calls("settings.read", "keys.queued", "settings.read", "keys.write"), 3, 3, importing), null);
});
