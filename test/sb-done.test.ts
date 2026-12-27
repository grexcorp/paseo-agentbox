// Ported from Switchboard's `test/done.test.ts`; the issue, ticket and spec numbers below are Switchboard's.
// A message agent archived when its turn is done: GLOSSARY "Archive when done" and "Message agent";
// issue #3. Real HTTP requests to 127.0.0.1 start the message agent; its turn ends through the
// `agent.turn.after` hook as Paseo fires it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTokenRpc } from "../shared/switchboard/rpc";
import type { Limits } from "../server/switchboard/limits";
import type { FakeProject, Host } from "./switchboard/harness";
import { turnAfter } from "./switchboard/runs";
import { TOKEN, addAgent, badgeOf, send, start, startOnFreePort } from "./switchboard/stage2";
import { putRecord, recordIn } from "./switchboard/thread-record";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const GAMMA: FakeProject = { projectId: "prj_cccccccccccccccc", name: "Gamma", rootPath: "/projects/gamma" };

const A_TO_B = {
  fromProject: ALPHA.projectId,
  toProject: BETA.projectId,
  provider: "claude",
  model: "opus",
  mode: "plan",
};

/** Stage 2 on with A → B allowed under `rule`, a token set, agent-1 in Alpha and agent-2 in Beta. */
async function ready(
  t: TestContext,
  rule: Record<string, unknown> = { archiveWhenDone: true },
  over: Record<string, unknown> = {},
  limits: Partial<Limits> = {},
) {
  const initial = {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    pairs: [{ ...A_TO_B, ...rule }],
    rateLimitPerHour: 100,
    ...over,
  };
  const { host, settings } = await startOnFreePort(t, initial, { limits });
  const port = settings.listenPort;
  await host.rpc(setTokenRpc.name, { token: TOKEN });
  for (const project of [ALPHA, BETA, GAMMA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  addAgent(host, "agent-2", { id: BETA.projectId, name: BETA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** agent-1 (Alpha) messages Beta; resolves to the ID of the message agent started in Beta. */
  const thread = async (): Promise<string> => {
    const answer = await send(port, {
      headers: headers("agent-1"),
      body: JSON.stringify({ to: "Beta", text: "Can you check the invoice?" }),
    });
    assert.equal(answer.status, 202);
    return JSON.parse(answer.body).thread;
  };
  const reply = async (agentId: string, extra: Record<string, unknown> = {}) => {
    const body = JSON.stringify({ text: "The invoice is fine.", ...extra });
    const answer = await send(port, { path: "/reply", headers: headers(agentId), body });
    assert.equal(answer.status, 202);
  };
  /** A message agent that replied and marked its work done. */
  const doneThread = async (): Promise<string> => {
    const holder = await thread();
    await reply(holder, { done: true });
    return holder;
  };
  /** Paseo ends a turn of `agentId` with `outcome`, as the agent is now. */
  const turnEnds = (agentId: string, outcome: unknown = { kind: "completed" }) =>
    host.fire("agent.turn.after", turnAfter(host.agents.get(agentId)!, { outcome }));
  return { host, settings, port, headers, thread, reply, doneThread, turnEnds };
}

const archived = (host: Host) => host.ops("agent.archive").map((c) => c.id);

test("with the pair's switch on, a message agent whose turn completed after a reply marked done is archived", async (t) => {
  const { host, thread, reply, turnEnds } = await ready(t);
  const holder = await thread();
  await reply(holder, { done: true });
  await turnEnds(holder);
  assert.deepEqual(archived(host), [holder]);
  assert.ok(host.agents.get(holder)!.archivedAt, "archived in Paseo");
});

test("a message agent that has not marked its work done stays open: no reply, a plain reply, or done false", async (t) => {
  const { host, thread, reply, turnEnds } = await ready(t);
  const holder = await thread();
  await turnEnds(holder);
  await reply(holder);
  await turnEnds(holder);
  await reply(holder, { done: false });
  await turnEnds(holder);
  assert.deepEqual(archived(host), []);
  // Marked done later, its next completed turn archives it.
  await reply(holder, { done: true });
  await turnEnds(holder);
  assert.deepEqual(archived(host), [holder]);
});

test("done stays set and is kept in the sealed thread record from the next reply on: a later plain reply does not clear it", async (t) => {
  const { host, thread, reply, turnEnds } = await ready(t);
  const holder = await thread();
  await reply(holder, { done: true });
  await reply(holder);
  assert.equal((recordIn(host.agents.get(holder)!.metadata) as Record<string, unknown>).done, true);
  await turnEnds(holder);
  assert.deepEqual(archived(host), [holder]);
});

test("a last answer Paseo refused does not mark the work done: the agent stays open and can say it again; one not confirmed in time does, as it is not to be sent again", async (t) => {
  const { host, port, headers, thread, reply, turnEnds } = await ready(t, undefined, {}, { paseoCreateMs: 100 });
  const last = async (holder: string) => {
    const body = JSON.stringify({ text: "The invoice is fine.", done: true });
    return (await send(port, { path: "/reply", headers: headers(holder), body })).status;
  };
  const refused = await thread();
  host.fail["agent.send"] = true;
  assert.equal(await last(refused), 404);
  host.fail["agent.send"] = false;
  await turnEnds(refused);
  assert.deepEqual(archived(host), []);
  await reply(refused, { done: true });
  await turnEnds(refused);
  assert.deepEqual(archived(host), [refused], "sent again");
  const unclear = await thread();
  host.hang["agent.send"] = true;
  assert.equal(await last(unclear), 504);
  host.hang["agent.send"] = false;
  await turnEnds(unclear);
  assert.deepEqual(archived(host), [refused, unclear]);
});

test("a last answer to an agent that is archived by then marks the work done all the same", async (t) => {
  const { host, thread, reply, turnEnds } = await ready(t);
  const holder = await thread();
  host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:00.000Z";
  await reply(holder, { done: true });
  await turnEnds(holder);
  assert.deepEqual(archived(host), [holder]);
});

test("done set in the record by anyone but the plugin does not verify, and the agent stays open", async (t) => {
  const { host, thread, turnEnds } = await ready(t);
  const holder = await thread();
  const record = recordIn(host.agents.get(holder)!.metadata) as Record<string, unknown>;
  putRecord(host.agents.get(holder)!.metadata, { ...record, done: true });
  await turnEnds(holder);
  assert.deepEqual(archived(host), []);
});

test("a reply whose done is not true or false gets 400 and uses up nothing", async (t) => {
  const { host, port, headers, thread } = await ready(t);
  const holder = await thread();
  for (const done of ["yes", 1, null, {}]) {
    const answer = await send(port, {
      path: "/reply",
      headers: headers(holder),
      body: JSON.stringify({ text: "Fine.", done }),
    });
    assert.equal(answer.status, 400, JSON.stringify(done));
  }
  assert.equal((recordIn(host.agents.get(holder)!.metadata) as Record<string, unknown>).replies, 0);
});

test("the message tells the started agent about done only while its pair's switch is on", async (t) => {
  for (const [rule, mentioned] of [
    [{ archiveWhenDone: true }, true],
    [{}, false],
  ] as const) {
    const { host, thread } = await ready(t, rule);
    await thread();
    const prompt = (host.ops("agent.send").at(-1)!.arg as { text: string }).text;
    assert.equal(prompt.includes('"done": true'), mentioned, prompt);
  }
});

test("the switch is off by default: a message agent whose work is done stays open", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t, {});
  const holder = await doneThread();
  await turnEnds(holder);
  assert.deepEqual(archived(host), []);
});

test("a switch that is not true counts as off and keeps the rest of the settings valid", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t, { archiveWhenDone: "yes" });
  const holder = await doneThread();
  await turnEnds(holder);
  assert.deepEqual(archived(host), []);
  assert.equal(recordIn(host.agents.get(holder)!.metadata) !== undefined, true, "the message was still delivered");
});

test("a turn that failed or was canceled leaves the message agent open for the owner to see", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  await turnEnds(holder, { kind: "failed", error: { message: "provider error" } });
  await turnEnds(holder, { kind: "canceled", reason: "user" });
  assert.deepEqual(archived(host), []);
});

test("only an agent whose thread record verifies is archived: no record, an edited or a copied one keep it open", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  const original = structuredClone(recordIn(host.agents.get(holder)!.metadata)) as Record<string, unknown>;
  // agent-2 is in Beta and holds no record.
  await turnEnds("agent-2");
  // A copy of the record on another agent in Beta does not verify for it.
  putRecord(host.agents.get("agent-2")!.metadata, structuredClone(original));
  await turnEnds("agent-2");
  // An edited record on the message agent itself.
  putRecord(host.agents.get(holder)!.metadata, { ...original, toProject: GAMMA.projectId });
  await turnEnds(holder);
  assert.deepEqual(archived(host), []);
});

test("the agent is read again when the turn ends: a record removed since the event's snapshot keeps it open", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  const event = turnAfter(host.agents.get(holder)!);
  putRecord(host.agents.get(holder)!.metadata, null);
  await host.fire("agent.turn.after", event);
  assert.deepEqual(archived(host), []);
  void turnEnds;
});

test("a message agent placed outside its thread's target project is not archived", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  addAgent(host, holder, { id: GAMMA.projectId, name: GAMMA.name }, { metadata: host.agents.get(holder)!.metadata });
  await turnEnds(holder);
  assert.deepEqual(archived(host), []);
});

test("with stage 2 off, or the pair no longer allowed, a message agent whose turn completed stays open", async (t) => {
  const { host, settings, doneThread, turnEnds } = await ready(t);
  const first = await doneThread();
  const second = await doneThread();
  await host.setSettings({ ...settings, stage2Enabled: false });
  await turnEnds(first);
  await host.setSettings({ ...settings, pairs: [] });
  await turnEnds(second);
  assert.deepEqual(archived(host), []);
});

test("an archived message agent is not archived again", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  host.agents.get(holder)!.archivedAt = "2026-12-05T10:00:00.000Z";
  await turnEnds(holder);
  assert.deepEqual(archived(host), []);
});

test("a message agent whose next turn already runs when it is read again stays open", async (t) => {
  // A message the owner or a delivery queued behind the turn starts the next one before Switchboard reads
  // the agent; archiving it then would end that turn.
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  const event = turnAfter(host.agents.get(holder)!);
  host.agents.get(holder)!.running = true;
  await host.fire("agent.turn.after", event);
  assert.deepEqual(archived(host), []);
  host.agents.get(holder)!.running = false;
  await turnEnds(holder);
  assert.deepEqual(archived(host), [holder], "archived once a later turn completed and it rests");
});

test("an agent read that fails keeps the message agent open and logs the error", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  const before = host.logs.length;
  host.fail["agent.refresh"] = Object.assign(new Error("refresh failed"), { code: "ECONNRESET" });
  await turnEnds(holder);
  host.fail["agent.refresh"] = false;
  assert.deepEqual(archived(host), []);
  // Stage 1 reads the agent too and logs its own line; only stage 2's line is looked at here.
  const lines = host.logs.slice(before).filter((line) => line.includes("message agent"));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.ok(lines[0]!.includes(holder) && lines[0]!.includes("error (ECONNRESET)"), lines[0]);
});

test("B-1: a settings read that fails keeps the message agent open, and one log line says so", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  const before = host.logs.length;
  host.fail["settings.read"] = true;
  await turnEnds(holder);
  host.fail["settings.read"] = false;
  assert.deepEqual(archived(host), []);
  const lines = host.logs.slice(before).filter((line) => line.includes(holder));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.ok(lines[0]!.includes("settings could not be read"), lines[0]);
});

test("one log line for a message agent archived when done, none for an agent that is no message agent", async (t) => {
  const { host, doneThread, turnEnds } = await ready(t);
  const holder = await doneThread();
  const before = host.logs.length;
  await turnEnds("agent-2");
  assert.deepEqual(host.logs.slice(before), [], "no line for an agent without a thread record");
  await turnEnds(holder);
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.ok(lines[0]!.includes(holder) && lines[0]!.includes("archived"), lines[0]);
});

test("an agent without a thread record in its snapshot is not read at all", async (t) => {
  const { host, turnEnds } = await ready(t);
  const before = host.calls.length;
  await turnEnds("agent-2");
  // Stage 1 reads every agent whose turn ended once; archive when done adds no read.
  assert.deepEqual(host.calls.slice(before), [{ op: "agent.refresh", id: "agent-2" }]);
});
