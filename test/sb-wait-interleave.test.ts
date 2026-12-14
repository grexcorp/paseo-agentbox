// The class rule of CONTRIBUTING.md "Known classes" (the row on state read at one point of an async flow and used at a
// later one) for what stage 1's interleaving test (`sb-stage1-interleave.test.ts`) does not reach: an answer of the
// listener that gives out Paseo's data (`GET /schedules`), and the changes of the keys that wait in their shared queue
// (the takeover's import, `token.set`). Each case lets the owner or Paseo change something right before the n-th call
// of the flow takes effect, for every n: the sender moved to another project, the job moved, the project's stage 3
// switched off. The wait in a queue counts as a call: the wait in the sending project's queue lies before the first
// call made in it, and the wait in the keys' queue is the call `keys.queue`, made as the change is queued. An answer
// or write that the change forbids may still happen only in the rest window (`actedOnOld`): no read that sees the
// change and no other call came after it, only the reads the rest window names (docs/invariants.md SS9, TK6, SL5, SK7).
import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";
import { SwitchboardKeys } from "../server/switchboard/keys";
import { setTokenRpc, takeoverImportRpc, takeoverStatusRpc } from "../shared/switchboard/rpc";
import { settingsSchema, switchBack, switchTo, type Settings } from "../shared/switchboard/settings";
import { until } from "./harness";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { createHost, startPart, withSwitchboard, type Host, type PacedCall, type StartedPart } from "./switchboard/harness";
import { NOW } from "./switchboard/stage2";
import { ALPHA_ON, BETA, ready } from "./switchboard/stage3";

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
  make(part: Part): Promise<void> | void;
  /** The reads that see the change. */
  seenBy: ReadonlySet<string>;
  /** The reads that may lie between the change and the forbidden answer or write without seeing it: its rest window. */
  rest: ReadonlySet<string>;
}

/**
 * Whether the answer or write at `w` acts on the state before a change made right before call `at`: some call
 * between them is a read that sees the change (the decision should have refused), or is not one of the change's rest
 * window.
 */
function actedOnOld(calls: readonly PacedCall[], at: number, w: number, change: Change<unknown>): string | null {
  const between = calls.slice(at, w);
  const outsideRest = (c: PacedCall) => change.seenBy.has(c.op) || !change.rest.has(c.op);
  return between.some(outsideRest) ? `after ${between.map((c) => c.op).join(", ")}` : null;
}

// ---- GET /schedules ----

type Lister = Awaited<ReturnType<typeof readyToList>>;

/** The part listening, one agent schedule of Alpha's made by agent-1, and the in-process fake `paseo` whose `ls` is a call. */
async function readyToList(t: TestContext, seen: (call: PacedCall) => Promise<void>) {
  const cli = inProcessPaseo({ now: () => NOW, begin: (call) => (call.argv[1] === "ls" ? seen({ op: "schedule.ls" }) : Promise.resolve()) });
  const part = await ready(t, { agentSchedules: ALPHA_ON }, {}, { exec: cli.exec });
  assert.equal((await part.create()).status, 202);
  part.host.paced.by = seen;
  return part;
}

const LIST_CHANGES: Array<Change<Lister>> = [
  {
    what: "the sender is moved to another project",
    make: (part) => void Object.assign(part.host.workspaces.get("ws-agent-1")!, { projectId: BETA.projectId, projectName: BETA.name }),
    seenBy: new Set(["agent.refresh"]),
    // After the sender's last read, the settings are read.
    rest: new Set(["settings.read"]),
  },
  {
    what: "the job is back with Switchboard",
    make: (part) => part.settle({ activeIn: "switchboard", agentSchedules: ALPHA_ON }),
    seenBy: new Set(["settings.read"]),
    rest: new Set(),
  },
  {
    what: "the project's stage 3 is switched off",
    make: (part) => part.settle({ agentSchedules: {} }),
    seenBy: new Set(["settings.read"]),
    rest: new Set(),
  },
];

/** Alpha's agent schedules a list answer gives out. */
function listed(answer: { status: number; body: string } | null): string[] {
  if (answer === null || answer.status !== 200) return [];
  return (JSON.parse(answer.body) as { schedules: Array<{ id: string }> }).schedules.map((s) => s.id);
}

test("GET /schedules: every change after any call of the request, also while it waits in its project's queue: no answer gives out the old project's schedules, but in the rest window", async (t) => {
  let length = 0;
  await t.test("without a change", async (t) => {
    const rec = recorder(async () => {});
    const part = await readyToList(t, rec.seen);
    rec.start();
    const answer = await part.list();
    rec.stop();
    assert.deepEqual(listed(answer), ["a0000001"]);
    assert.ok(rec.calls.some((c) => c.op === "schedule.ls"), rec.calls.map((c) => c.op).join(", "));
    length = rec.calls.length;
  });
  let made = 0;
  for (const change of LIST_CHANGES) {
    for (let at = 0; at < length; at++) {
      await t.test(`${change.what} before call ${at}`, async (t) => {
        let part: Lister | null = null;
        const rec = recorder(async (_, index) => {
          if (index === at) await change.make(part!);
        });
        part = await readyToList(t, rec.seen);
        rec.start();
        // The listener closes when the job moves: a request cut off gives out nothing.
        const answer = await part.list().catch(() => null);
        rec.stop();
        if (rec.calls.length <= at) return;
        made++;
        if (listed(answer).length === 0) return;
        assert.equal(actedOnOld(rec.calls, at, rec.calls.length, change), null, rec.calls.map((c) => c.op).join(", "));
      });
    }
  }
  assert.ok(made >= LIST_CHANGES.length * length, `changes made: ${made}`);
});

// ---- The keys' queue: the import and token.set ----

/** What the part does in a key flow: settings reads, the change queued, the keys' write and the takeover record's. */
function watchKeys(t: TestContext, part: StartedPart, seen: (call: PacedCall) => Promise<void>): void {
  part.host.paced.by = seen;
  const write = part.data.writeTogether.bind(part.data);
  part.data.writeTogether = async (files) => {
    const names = files.map((f) => basename(f.path));
    await seen({ op: names.includes("takeover.json") ? "record.write" : "keys.write", arg: names });
    return write(files);
  };
  for (const method of ["importFrom", "setTokenHash"] as const) {
    const change = SwitchboardKeys.prototype[method] as (...args: unknown[]) => Promise<void>;
    Object.assign(SwitchboardKeys.prototype, {
      async [method](this: SwitchboardKeys, ...args: unknown[]) {
        await seen({ op: "keys.queue", arg: method });
        return change.apply(this, args);
      },
    });
    t.after(() => Object.assign(SwitchboardKeys.prototype, { [method]: change }));
  }
}

interface KeyFlow {
  what: string;
  /** The document the flow starts on. */
  doc: Partial<Settings>;
  run(host: Host): Promise<unknown>;
  /** The switch that forbids the flow's write of the keys. */
  change: Change<{ host: Host; doc: Settings }>;
}

const KEY_FLOWS: KeyFlow[] = [
  {
    what: "the import",
    doc: { activeIn: "switchboard" },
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
    doc: { activeIn: "agent-vault" },
    run: (host) => host.rpc(setTokenRpc.name, { token: "the-owner-token" }),
    change: {
      what: "the job is back with Switchboard",
      make: ({ host, doc }) => host.setSettings(switchBack(doc)),
      seenBy: new Set(["settings.read"]),
      rest: new Set(),
    },
  },
];

/** The part with Switchboard on the host, on `doc`, its keys open and where the job is known. */
async function readyForKeys(t: TestContext, doc: Settings) {
  const host = createHost();
  withSwitchboard(host);
  const part = await startPart(t, { host, settings: doc, deps: { now: () => new Date(NOW) } });
  await host.rpc(takeoverStatusRpc.name, {});
  await until(async () => (await host.rpc(takeoverStatusRpc.name, {})).state === (doc.activeIn === "agent-vault" ? "active" : "inactive"), "the job is where the document says");
  return { host, part };
}

for (const flow of KEY_FLOWS) {
  test(`${flow.what}: ${flow.change.what} after any call, also while the change waits in the keys' queue: no write of the keys acts on the state before it, but in the rest window`, async (t) => {
    const doc = settingsSchema.parse(flow.doc);
    let length = 0;
    await t.test("without a change", async (t) => {
      const rec = recorder(async () => {}, { rpc: true });
      const { host, part } = await readyForKeys(t, doc);
      watchKeys(t, part, rec.seen);
      rec.start();
      await inFlow(() => flow.run(host));
      rec.stop();
      const ops = rec.calls.map((c) => c.op);
      assert.ok(ops.includes("keys.queue") && ops.includes("keys.write"), ops.join(", "));
      length = rec.calls.length;
    });
    let made = 0;
    for (let at = 0; at < length; at++) {
      await t.test(`${flow.change.what} before call ${at}`, async (t) => {
        let host: Host | null = null;
        const rec = recorder(
          async (_, index) => {
            if (index === at) await flow.change.make({ host: host!, doc });
          },
          { rpc: true },
        );
        const started = await readyForKeys(t, doc);
        host = started.host;
        watchKeys(t, started.part, rec.seen);
        rec.start();
        await inFlow(() => flow.run(host!)).catch(() => undefined);
        rec.stop();
        if (rec.calls.length <= at) return;
        made++;
        const ops = rec.calls.map((c) => c.op);
        const w = ops.indexOf("keys.write", at);
        // The takeover record is written only after the keys it records.
        if (ops.includes("record.write")) assert.ok(ops.indexOf("keys.write") >= 0 && ops.indexOf("keys.write") < ops.indexOf("record.write"), ops.join(", "));
        if (w < 0) return;
        assert.equal(actedOnOld(rec.calls, at, w, flow.change), null, ops.join(", "));
      });
    }
    assert.ok(made >= length, `changes made: ${made}`);
  });
}

test("the check: an answer or write after a call outside the rest window, or after a read that sees the change, acts on the old state", () => {
  const calls = (...ops: string[]) => ops.map((op) => ({ op }));
  const [moved, toSwitchboard] = LIST_CHANGES;
  assert.equal(actedOnOld(calls("agent.refresh", "settings.read", "schedule.ls"), 1, 3, moved!), "after settings.read, schedule.ls");
  assert.equal(actedOnOld(calls("schedule.ls", "agent.refresh", "settings.read"), 2, 3, moved!), null);
  assert.equal(actedOnOld(calls("schedule.ls", "agent.refresh", "settings.read"), 1, 3, moved!), "after agent.refresh, settings.read");
  assert.equal(actedOnOld(calls("schedule.ls", "agent.refresh", "settings.read"), 2, 3, toSwitchboard!), "after settings.read");
  assert.equal(actedOnOld(calls("schedule.ls", "agent.refresh", "settings.read"), 3, 3, toSwitchboard!), null);
  const importing = KEY_FLOWS[0]!.change;
  assert.equal(actedOnOld(calls("settings.read", "settings.read", "keys.queue", "keys.write"), 2, 3, importing), "after keys.queue");
  assert.equal(actedOnOld(calls("settings.read", "keys.queue", "settings.read", "keys.write"), 3, 3, importing), null);
});
