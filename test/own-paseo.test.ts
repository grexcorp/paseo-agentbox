// Which of Paseo's clients the plugin works with (P6), and who a handler hears made a call (P7): `PluginStop` in
// server/stop.ts with the fake host as Paseo 0.22.4 (no client of the plugin's own, no caller) and as the nightly of
// 0.22.5 (`giveOwnClient`), whose client of an app's call closes with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Caller } from "../server/caller";
import { Lifetime } from "../server/lifetime";
import { OWN_CLIENT_AFTER_MS, type PaseoCalls } from "../server/stop";
import { connectedSubscription, statusRpc } from "../shared/rpc";
import { CALL_ENDED, workspace } from "./fake-host";
import { createHarness } from "./harness";
import { manualClock } from "./manual-clock";

const SHARE = { budgetMs: 3_000, boundMs: 0 };

/** A lifetime on `h`, which `own` makes one that gives the plugin a client of its own; what it tells is noted. */
function started({ own }: { own: boolean }) {
  const h = createHarness({});
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  if (own) h.giveOwnClient();
  const { clock, advance, pending } = manualClock();
  const lifetime = new Lifetime({ clock });
  const host = lifetime.host(h.server);
  const told: PaseoCalls[] = [];
  host.whenOwnPaseo((paseo) => told.push(paseo));
  const callers: Caller[] = [];
  const keep = ({ account, origin }: Caller) => void callers.push({ account, origin });
  host.handle(statusRpc, (_input, context) => {
    keep(context);
    return null as never;
  });
  host.addHook("agent.close.after", async (_payload, context) => keep(context), SHARE);
  host.seeApps(connectedSubscription);
  return { h, host, lifetime, advance, pending, told, callers };
}

/** Reads a workspace through `paseo`, as work after a call does. */
const read = (paseo: PaseoCalls | null) => {
  assert.ok(paseo, "Paseo's calls are there");
  return paseo.workspaces.ref("ws-a").refresh();
};

/** Each way Paseo calls the plugin, and so shows that it knows its hooks. */
const CALLS: Record<string, (h: ReturnType<typeof createHarness>) => unknown> = {
  "an RPC": (h) => h.rpc(statusRpc.name, {}),
  "a hook": (h) => h.fire("agent.close.after", { agent: { id: "agent-1" } }),
  "a connected app": (h) => h.subscribe(connectedSubscription.name, {}),
};

test("P6: without a client of its own the plugin works with the one the last call brought, and with none before", async () => {
  for (const [what, call] of Object.entries(CALLS)) {
    const s = started({ own: false });
    assert.equal(s.pending(), 0, "nothing is waited for");
    s.advance(OWN_CLIENT_AFTER_MS);
    assert.equal(s.lifetime.paseoSeen, null, what);
    await call(s.h);
    await read(s.lifetime.paseoSeen);
    assert.deepEqual(s.told, [], what);
  }
});

test("P6: the plugin's own client counts without a call of Paseo's, but only once Paseo had time to know the plugin's hooks", async () => {
  const s = started({ own: true });
  s.advance(OWN_CLIENT_AFTER_MS - 1);
  assert.equal(s.lifetime.paseoSeen, null);
  assert.deepEqual(s.told, []);
  s.advance(1);
  await read(s.lifetime.paseoSeen);
  assert.deepEqual(s.told, [s.lifetime.paseoSeen]);
  s.host.whenOwnPaseo((paseo) => s.told.push(paseo));
  assert.equal(s.told.length, 2, "a part that asks later hears at once");
});

test("P6: the first call of Paseo's shows that it knows the plugin, so the own client counts at once, and is told once", async () => {
  for (const [what, call] of Object.entries(CALLS)) {
    const s = started({ own: true });
    await call(s.h);
    assert.equal(s.told.length, 1, what);
    assert.equal(s.lifetime.paseoSeen, s.told[0], what);
    await call(s.h);
    s.advance(OWN_CLIENT_AFTER_MS);
    assert.equal(s.told.length, 1, what);
  }
});

test("P6: work goes on with the own client after the app's call or subscription that began it has ended, whose client Paseo closes", async () => {
  const h = createHarness({});
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.giveOwnClient();
  /** The client Paseo hands the handler, as it comes: what the plugin must not keep. */
  let brought!: typeof h.paseo;
  const handle = h.server.handle as (contract: unknown, handler: (input: unknown, context: any) => unknown) => void;
  h.server.handle = ((contract: unknown, handler: (input: unknown, context: any) => unknown) =>
    handle(contract, (input, context) => {
      brought = context.paseo;
      return handler(input, context);
    })) as typeof h.server.handle;
  const lifetime = new Lifetime({ clock: manualClock().clock });
  const host = lifetime.host(h.server);
  let kept: PaseoCalls | null = null;
  host.handle(statusRpc, (_input, { paseo }) => {
    kept = paseo;
    return null as never;
  });
  host.seeApps(connectedSubscription);

  await h.rpc(statusRpc.name, {});
  await assert.rejects(brought.workspaces.ref("ws-a").refresh(), { message: CALL_ENDED });
  await read(kept);
  h.subscribe(connectedSubscription.name, {})();
  await assert.rejects(brought.workspaces.ref("ws-a").refresh(), { message: CALL_ENDED });
  await read(lifetime.paseoSeen);
});

test("P6: once the stop has begun the own client no longer comes to count", () => {
  const s = started({ own: true });
  s.lifetime.begin();
  s.advance(OWN_CLIENT_AFTER_MS);
  s.h.subscribe(connectedSubscription.name, {});
  assert.equal(s.lifetime.paseoSeen, null);
  assert.deepEqual(s.told, []);
});

test("P7: a handler hears who made the call as Paseo names it, and unknown for what Paseo does not name", async () => {
  const unknown = { account: "unknown", origin: "unknown" };
  const older = started({ own: false });
  await older.h.rpc(statusRpc.name, {});
  await older.h.fire("agent.close.after", { agent: { id: "agent-1" } });
  assert.deepEqual(older.callers, [unknown, unknown], "Paseo 0.22.4 names nobody");

  const account = { id: "owner", service: false, permissions: ["daemon.manage"] };
  const app = { sessionId: "session-1", transport: "direct" };
  const cases: [string, { account?: unknown; origin?: unknown }, unknown][] = [
    ["an app", { account: { ...account, label: "Owner" }, origin: app }, { account, origin: app }],
    [
      "an agent",
      { account, origin: { ...app, agentId: "agent-1" } },
      { account, origin: { ...app, agentId: "agent-1" } },
    ],
    ["a schedule", { account, origin: { scheduleId: "s-1" } }, { account, origin: { scheduleId: "s-1" } }],
    ["no field", {}, unknown],
    ["empty fields", { account: null, origin: null }, unknown],
    ["what Paseo stands in", { account: { ...account, id: "system", permissions: [] }, origin: {} }, unknown],
    ["only fields not known here", { account: { name: "x" }, origin: { via: "x" } }, unknown],
    ["an agent in another form", { account, origin: { ...app, agentId: 7 } }, { account, origin: "unknown" }],
  ];
  for (const [what, given, expected] of cases) {
    const s = started({ own: true });
    s.h.giveOwnClient(given);
    await s.h.rpc(statusRpc.name, {});
    assert.deepEqual(s.callers, [expected], what);
  }
  const hook = started({ own: true });
  await hook.h.fire("agent.close.after", { agent: { id: "agent-1" } });
  assert.deepEqual(hook.callers, [unknown], "a hook no call caused");
});
