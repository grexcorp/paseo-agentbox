// The class rule of CONTRIBUTING.md "Known classes" (the section on state read at one point of an async flow and used at a
// later one) for what stage 1's interleaving test (`sb-stage1-interleave.test.ts`) does not reach: the listener's
// routes, which wait in their sending project's queue, and the changes of the keys, which wait in the keys' queue (the
// takeover's import, `token.set`). Each case lets the owner or Paseo change something right before the n-th call of
// the flow takes effect, for every n: for a route, the sender moved to another project, the owner's rule for the
// request removed, a new service token set; for the keys, the job moved. The wait in a queue counts as a call: the
// wait in the sending project's queue lies before the first call made in it, and the wait in the keys' queue is the
// call `keys.queued`, made once the flow's change is queued behind another change held there. A write, or an answer
// with Paseo's data, that the change forbids may still happen only in the rest window (`actedOnOld`): no read that
// sees the change and no other call came after it, only the reads the rest window names (SX1 in
// docs/invariants/across-stages.md, SL4 and SL5 in docs/invariants/messages-listener.md, SS9 in
// docs/invariants/agent-schedules.md, TK6 in docs/invariants/takeover.md, SK7 in docs/invariants/switchboard-keys.md).
// The job moved back to Switchboard is no change of a route's: the listener closes then and cuts every request under
// way (SL3).
import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { THREAD_KEY } from "../server/switchboard/keys";
import { setTokenRpc, takeoverImportRpc, takeoverStatusRpc } from "../shared/switchboard/rpc";
import { settingsSchema, switchBack, switchTo, type Settings } from "../shared/switchboard/settings";
import { until } from "./harness";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { createHost, spyKeys, startPart, withSwitchboard, type Host, type PacedCall } from "./switchboard/harness";
import { NOW, send, type Reply } from "./switchboard/stage2";
import { ALPHA, BETA, ready } from "./switchboard/stage3";

/** Set while a change of a case is made: what the part does in reply to it is not the flow's. */
const outside = new AsyncLocalStorage<true>();
/** Set while an RPC's flow runs (`inFlow`): an apply of the settings begun before it is not the flow's. */
const flowing = new AsyncLocalStorage<true>();
const inFlow = <T>(run: () => Promise<T>): Promise<T> => flowing.run(true, run);

/**
 * Records the calls of one flow and hands each, with its index, to `each` before it takes effect. Calls made while
 * `each` runs (the part following a settings change) are left out, and with `rpc` every call outside `inFlow`. A
 * request to the listener runs in the listener's own context, so for it every other call counts.
 */
function recorder(each: (call: PacedCall, index: number) => Promise<void>, { rpc = false } = {}) {
  const calls: PacedCall[] = [];
  let on = false;
  return {
    calls,
    start: () => void (on = true),
    stop: () => void (on = false),
    async seen(call: PacedCall): Promise<void> {
      if (!on || outside.getStore() === true || (rpc && flowing.getStore() !== true)) return;
      calls.push(call);
      await outside.run(true, () => each(call, calls.length - 1));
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

// ---- The listener's routes ----

const PAIR = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

type Routed = Awaited<ReturnType<typeof readyToRoute>>;

/** The part listening with stage 3 on for Alpha and the pair Alpha to Beta, and the in-process fake `paseo` whose every call is a call. */
async function readyToRoute(t: TestContext, seen: (call: PacedCall) => Promise<void>) {
  const cli = inProcessPaseo({ now: () => NOW, begin: (call) => seen({ op: `schedule.${call.argv[1]}` }) });
  const part = await ready(t, { pairs: [PAIR] }, {}, { exec: cli.exec });
  part.host.paced.by = seen;
  return part;
}

/** POST /message from agent-1 in Alpha to Beta. */
const message = (part: Routed) => send(part.port, { headers: part.headers("agent-1"), body: JSON.stringify({ to: "Beta", text: "hello" }) });

/** A write of a thread record: a message's record or a reply's count, not the removal of a record. */
const recordWrite = (call: PacedCall) => call.op === "agent.setMetadata" && (call.arg as Record<string, unknown> | undefined)?.[THREAD_KEY] != null;

/** One request of a route, and what it writes or gives out that a change can forbid. */
interface RouteFlow {
  what: string;
  /** The agent that sends the request. */
  sender: string;
  /** What the request needs first: a schedule to list or delete, a thread to reply on. */
  before(part: Routed): Promise<void>;
  run(part: Routed): Promise<Reply>;
  /**
   * Whether a call writes what the request's decisions decide: not the owner's push about a schedule the request
   * created, which rests on the settings alone, nor the archive of a message's own agent with the removal of its
   * record, which need no read (SX1).
   */
  forbidden(call: PacedCall): boolean;
  /** Whether the answer gives out Paseo's data. */
  givesOut(answer: Reply): boolean;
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

const ROUTES: RouteFlow[] = [
  {
    what: "GET /schedules",
    sender: "agent-1",
    before: oneSchedule,
    run: (part) => part.list(),
    forbidden: () => false,
    givesOut: (answer) => answer.status === 200 && (JSON.parse(answer.body) as { schedules: unknown[] }).schedules.length > 0,
    rule: STAGE3_OFF,
    afterSender: ["settings.read"],
  },
  {
    what: "DELETE /schedules/<id>",
    sender: "agent-1",
    before: oneSchedule,
    run: (part) => part.remove("a0000001"),
    forbidden: (call) => call.op === "schedule.delete",
    givesOut: () => false,
    rule: STAGE3_OFF,
    afterSender: ["settings.read"],
  },
  {
    what: "POST /schedules",
    sender: "agent-1",
    before: async () => undefined,
    run: (part) => part.create(),
    forbidden: (call) => call.op === "schedule.create",
    givesOut: () => false,
    rule: STAGE3_OFF,
    afterSender: ["settings.read"],
  },
  {
    what: "POST /message",
    sender: "agent-1",
    before: async () => undefined,
    run: message,
    forbidden: (call) => call.op === "agent.create" || call.op === "agent.send" || recordWrite(call),
    givesOut: () => false,
    rule: PAIR_REMOVED,
    // A write into the agent the message created reads that agent after the sender.
    afterSender: ["agent.read", "settings.read"],
  },
  {
    what: "POST /reply",
    sender: "created-1",
    before: async (part) => {
      const started = await message(part);
      assert.deepEqual([started.status, started.body], [202, JSON.stringify({ thread: "created-1" })]);
    },
    run: (part) => send(part.port, { path: "/reply", headers: part.headers("created-1"), body: JSON.stringify({ text: "done" }) }),
    forbidden: (call) => call.op === "agent.send" || recordWrite(call),
    givesOut: () => false,
    rule: PAIR_REMOVED,
    // The thread's origin agent is read after the sender.
    afterSender: ["agent.read", "settings.read"],
  },
];

/** Moves `agentId` to the other of Alpha and Beta, as the owner moving its workspace would. */
function moveToOtherProject(part: Routed, agentId: string): void {
  const workspace = part.host.workspaces.get(part.host.agents.get(agentId)!.workspaceId!)!;
  const to = workspace.projectId === ALPHA.projectId ? BETA : ALPHA;
  Object.assign(workspace, { projectId: to.projectId, projectName: to.name });
}

/** The changes for a route: the sender moved, the owner's rule removed, a new token set. */
function routeChanges(flow: RouteFlow): Array<Change<Routed>> {
  return [
    { what: "the sender is moved to another project", make: (part) => moveToOtherProject(part, flow.sender), seenBy: new Set(["sender.read"]), rest: new Set(flow.afterSender) },
    { what: flow.rule.what, make: flow.rule.make, seenBy: new Set(["settings.read"]), rest: new Set() },
    // Checked from memory right after each decision's settings read.
    { what: "a new service token is set", make: (part) => part.host.rpc(setTokenRpc.name, { token: "the-next-token" }), seenBy: new Set(["settings.read"]), rest: new Set() },
  ];
}

const routeLabel =
  (sender: string): Label =>
  (call) =>
    call.op === "agent.refresh" ? (call.id === sender ? "sender.read" : "agent.read") : call.op;

for (const flow of ROUTES) {
  test(`${flow.what}: every change after any call of the request, also while it waits in its project's queue: no write or answer acts on the state before it, but in the rest window`, async (t) => {
    const label = routeLabel(flow.sender);
    let length = 0;
    await t.test("without a change", async (t) => {
      const rec = recorder(async () => {});
      const part = await readyToRoute(t, rec.seen);
      await flow.before(part);
      rec.start();
      const answer = await flow.run(part);
      rec.stop();
      // The request does what it is for, so every change below has something to forbid.
      assert.ok(flow.givesOut(answer) || rec.calls.some(flow.forbidden), `${answer.status} ${answer.body}: ${rec.calls.map(label).join(", ")}`);
      length = rec.calls.length;
    });
    const changes = routeChanges(flow);
    const reached = new Map(changes.map((change) => [change.what, 0]));
    for (const change of changes) {
      for (let at = 0; at < length; at++) {
        await t.test(`${change.what} before call ${at}`, async (t) => {
          let part: Routed | null = null;
          const rec = recorder(async (_, index) => {
            if (index === at) await change.make(part!);
          });
          part = await readyToRoute(t, rec.seen);
          await flow.before(part);
          rec.start();
          const answer = await flow.run(part);
          rec.stop();
          // The same calls as without a change lead up to it, so it is made.
          assert.ok(rec.calls.length > at, rec.calls.map(label).join(", "));
          reached.set(change.what, reached.get(change.what)! + 1);
          const acted = rec.calls.flatMap((call, index) => (index >= at && flow.forbidden(call) ? [index] : []));
          if (flow.givesOut(answer)) acted.push(rec.calls.length);
          for (const w of acted) assert.equal(actedOnOld(rec.calls, at, w, change, label), null, `call ${w}: ${rec.calls.map(label).join(", ")}`);
        });
      }
    }
    for (const change of changes) assert.equal(reached.get(change.what), length, `${change.what}: made before every call`);
  });
}

// ---- The keys' queue: the import and token.set ----

const status = async (host: Host): Promise<string> => ((await host.rpc(takeoverStatusRpc.name, {})) as { state: string }).state;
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
 * after which the change ahead lands; `finish` lets it land for a flow refused before it queued its change.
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
      assert.ok(ops.includes("keys.queued") && ops.includes("keys.write"), ops.join(", "));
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
  const [moved, stage3Off, token] = routeChanges(ROUTES[0]!);
  assert.equal(actedOnOld(calls("sender.read", "settings.read", "schedule.ls"), 1, 3, moved!, label), "after settings.read, schedule.ls");
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 2, 3, moved!, label), null);
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 1, 3, moved!, label), "after sender.read, settings.read");
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 2, 3, stage3Off!, label), "after settings.read");
  assert.equal(actedOnOld(calls("schedule.ls", "sender.read", "settings.read"), 3, 3, token!, label), null);
  // A message's write into its agent reads that agent after the sender: in the rest window of a move of the sender.
  const [messageMoved] = routeChanges(ROUTES.find((flow) => flow.what === "POST /message")!);
  assert.equal(actedOnOld(calls("sender.read", "agent.read", "settings.read", "agent.send"), 1, 3, messageMoved!, label), null);
  assert.equal(actedOnOld(calls("sender.read", "agent.read", "settings.read", "agent.send"), 0, 3, messageMoved!, label), "after sender.read, agent.read, settings.read");
  const importing = KEY_FLOWS[0]!.change;
  assert.equal(actedOnOld(calls("settings.read", "settings.read", "keys.queued", "keys.write"), 2, 3, importing), "after keys.queued");
  assert.equal(actedOnOld(calls("settings.read", "keys.queued", "settings.read", "keys.write"), 3, 3, importing), null);
});
