// A thread record is only as fresh as the part's own count of its replies (`server/switchboard/thread-state.ts`). The
// record sits in the message agent's metadata, which that agent can write itself: it cannot forge one, but it can put
// back an older record the part sealed for it. Such a record counts for no more than the part last counted, also after
// a restart, for the reply limit, for archive when done and on the threads screen. A thread whose record, sealed with
// the part's secret, counts replies the part never sent replies here up to the limit. Real HTTP requests to 127.0.0.1
// on a fake host.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listenerStatusRpc, setTokenRpc, threadsRpc } from "../shared/switchboard/rpc";
import type { FakeProject, Host } from "./switchboard/harness";
import { turnAfter } from "./switchboard/runs";
import {
  NOW,
  TOKEN,
  addAgent,
  badgeOf,
  dataDir,
  heldPort,
  listenOnFreePort,
  send,
  start,
  startOnFreePort,
  stored,
  waitFor,
} from "./switchboard/stage2";
import { putRecord, recordIn, withRecord } from "./switchboard/thread-record";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = {
  fromProject: ALPHA.projectId,
  toProject: BETA.projectId,
  provider: "claude",
  model: "opus",
  mode: "plan",
  archiveWhenDone: true,
};

/** Stage 2 on and listening with A → B allowed (archive when done on), a token set, agent-1 in Alpha. */
async function ready(t: TestContext, host?: Host) {
  const initial = {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    pairs: [A_TO_B],
    rateLimitPerHour: 100,
  };
  const started = await startOnFreePort(t, initial, {}, host === undefined ? {} : { host });
  const { settings } = started;
  await started.host.rpc(setTokenRpc.name, { token: TOKEN });
  for (const project of [ALPHA, BETA]) started.host.projects.set(project.projectId, project);
  if (!started.host.agents.has("agent-1")) addAgent(started.host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  return withRequests(started, settings.listenPort);
}

function withRequests(started: Awaited<ReturnType<typeof start>>, port: number) {
  const { host } = started;
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** agent-1 (Alpha) messages Beta; resolves to the ID of the message agent. */
  const thread = async (): Promise<string> => {
    const answer = await send(port, {
      headers: headers("agent-1"),
      body: JSON.stringify({ to: "Beta", text: "Can you check the invoice?" }),
    });
    assert.equal(answer.status, 202);
    return JSON.parse(answer.body).thread;
  };
  const reply = (agentId: string, extra: Record<string, unknown> = {}) =>
    send(port, {
      path: "/reply",
      headers: headers(agentId),
      body: JSON.stringify({ text: "The invoice is fine.", ...extra }),
    });
  return { ...started, port, thread, reply };
}

const recordOf = (host: Host, agentId: string) =>
  structuredClone(recordIn(host.agents.get(agentId)!.metadata)) as Record<string, any>;
const putBack = (host: Host, agentId: string, record: Record<string, any>) =>
  putRecord(host.agents.get(agentId)!.metadata, structuredClone(record));
const repliesSent = (host: Host) => host.ops("agent.send").filter((c) => c.id === "agent-1").length;

/** Switchboard's thread MAC (its GLOSSARY "Thread record"), computed here from its definition. */
function switchboardMac(secretHex: string, holder: string, r: Record<string, any>): string {
  const fields = [r.v, holder, r.fromAgent, r.fromProject, r.toProject, r.created, r.replies];
  return createHmac("sha256", Buffer.from(secretHex, "hex"))
    .update(JSON.stringify(r.done === true ? [...fields, true] : fields))
    .digest("hex");
}

test("a used-up thread's first record, put back by its agent, takes no sixth reply", async (t) => {
  const { host, thread, reply } = await ready(t);
  const holder = await thread();
  const first = recordOf(host, holder);
  for (let n = 1; n <= 5; n++) assert.equal((await reply(holder)).status, 202, `reply ${n}`);
  putBack(host, holder, first);
  const sixth = await reply(holder);
  assert.equal(sixth.status, 404);
  assert.equal(repliesSent(host), 5, "never a sixth reply");
  assert.ok(
    host.logs.some((line) => line.includes(`reply on thread ${holder}`) && line.includes("(thread-used-up)")),
    host.logs.join("\n"),
  );
});

test("an older record put back counts on from the part's count, and its next reply is sealed with that count", async (t) => {
  const { host, thread, reply } = await ready(t);
  const holder = await thread();
  const first = recordOf(host, holder);
  for (let n = 1; n <= 2; n++) assert.equal((await reply(holder)).status, 202);
  putBack(host, holder, first);
  assert.equal((await reply(holder)).status, 202);
  const record = recordOf(host, holder);
  assert.equal(record.replies, 3);
  assert.equal(record.mac, switchboardMac(stored(host).secret, holder, record), "sealed as Switchboard seals it");
  for (let n = 4; n <= 5; n++) assert.equal((await reply(holder)).status, 202);
  assert.equal((await reply(holder)).status, 404);
  assert.equal(repliesSent(host), 5);
});

test("a record put back without done still archives its agent when its turn completes", async (t) => {
  const { host, thread, reply } = await ready(t);
  const holder = await thread();
  assert.equal((await reply(holder)).status, 202);
  const notDone = recordOf(host, holder);
  assert.equal((await reply(holder, { done: true })).status, 202);
  putBack(host, holder, notDone);
  await host.fire("agent.turn.after", turnAfter(host.agents.get(holder)!));
  assert.deepEqual(
    host.ops("agent.archive").map((c) => c.id),
    [holder],
  );
});

test("the threads screen shows the replies left and done as the part counted them", async (t) => {
  const { host, thread, reply } = await ready(t);
  const holder = await thread();
  const first = recordOf(host, holder);
  assert.equal((await reply(holder, { done: true })).status, 202);
  putBack(host, holder, first);
  const [row] = (await host.rpc(threadsRpc.name, {})).threads as Array<Record<string, any>>;
  assert.equal(row!.repliesLeft, 4);
  assert.equal(row!.done, true);
});

test("the count outlives a restart: a record put back after it still takes no sixth reply", async (t) => {
  const first = await ready(t);
  const holder = await first.thread();
  const original = recordOf(first.host, holder);
  for (let n = 1; n <= 5; n++) assert.equal((await first.reply(holder)).status, 202);
  await first.stop();
  const again = await ready(t, first.host);
  putBack(again.host, holder, original);
  assert.equal((await again.reply(holder)).status, 404);
  assert.equal(repliesSent(again.host), 5);
});

test("an open thread whose sealed record already counts 3 replies the part never sent replies here, up to the limit its record and this part's count allow", async (t) => {
  const { host, reply } = await ready(t);
  const { secret } = stored(host);
  // The message agent in Beta with its labels, title and a sealed record that counts 3 replies the part never sent.
  const fields = {
    v: 1,
    fromAgent: "agent-1",
    fromProject: ALPHA.projectId,
    toProject: BETA.projectId,
    created: NOW,
    replies: 3,
  };
  const record = { ...fields, mac: switchboardMac(secret, "sb-thread-1", fields) };
  addAgent(
    host,
    "sb-thread-1",
    { id: BETA.projectId, name: BETA.name },
    {
      title: "Message from Alpha",
      labels: { switchboard: "message", "switchboard.from-project": ALPHA.projectId },
      metadata: withRecord(record),
    },
  );
  assert.equal((await reply("sb-thread-1")).status, 202);
  assert.equal(recordOf(host, "sb-thread-1").replies, 4);
  assert.equal((await reply("sb-thread-1", { done: true })).status, 202);
  assert.equal((await reply("sb-thread-1")).status, 404, "the sixth");
  assert.equal(repliesSent(host), 2);
  const last = recordOf(host, "sb-thread-1");
  assert.equal(last.replies, 5);
  const [row] = (await host.rpc(threadsRpc.name, {})).threads as Array<Record<string, any>>;
  assert.equal(row!.done, true, "by the part's own count: no reply follows that could take it into the record");
  assert.equal(
    last.mac,
    switchboardMac(secret, "sb-thread-1", last),
    "the record the part leaves verifies with the same MAC",
  );
});

// SN4: what holds without exception is the part's own count, which only grows: a record put back with fewer replies,
// after the job was turned off and on again, never lets the part send a sixth.
test("the part itself sends at most 5 replies per thread, also after the job was turned off and on again and its agent put back the part's own record", async (t) => {
  const started = await ready(t);
  const { host, port, thread } = started;
  const holder = await thread();
  assert.equal((await started.reply(holder)).status, 202);
  const partSealed = recordOf(host, holder);
  assert.equal(partSealed.replies, 1);
  const settings = {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: port,
    pairs: [A_TO_B],
    rateLimitPerHour: 100,
  };
  // The job is turned off, and the record in the metadata says the thread is used up.
  await host.setSettings({ ...settings, activeIn: "not-here" });
  await waitFor(
    async () => (await host.rpc(listenerStatusRpc.name, {})).state !== "listening",
    "the part stopped listening",
  );
  const { secret } = stored(host);
  const { mac: _mac, ...fields } = partSealed;
  const usedUp = { ...fields, replies: 5 };
  putBack(host, holder, { ...usedUp, mac: switchboardMac(secret, holder, usedUp) });
  // Back here within the thread's days; its agent puts back the record the part sealed after its own reply.
  // Listening again binds anew: on a free port, since the one closed above may have been taken meanwhile.
  const { listenPort: _closed, ...on } = settings;
  const back = await listenOnFreePort(host, { ...on, activeIn: "agentbox" });
  const { reply } = withRequests(started, back.listenPort);
  assert.equal((await reply(holder)).status, 404, "used up as the record says");
  putBack(host, holder, partSealed);
  for (let n = 0; n < 2 * 5; n++) await reply(holder);
  assert.equal(repliesSent(host), 5, "the part sent its limit and no more");
  putBack(host, holder, partSealed);
  assert.equal((await reply(holder)).status, 404, "never a sixth from the part");
  assert.equal(repliesSent(host), 5);
});

test("a count file that is not the part's keeps messages off, says so in the log, and changes nothing", async (t) => {
  // The part never binds with the count refused; the test holds the port, so no other process listens there either.
  const port = await heldPort(t);
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B] };
  const { host } = await start(
    t,
    settings,
    {},
    {
      seed: (data) => {
        mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
        writeFileSync(join(data, "switchboard", "threads.json"), "not json", { mode: 0o600 });
      },
    },
  );
  await waitFor(
    async () => (await host.rpc(listenerStatusRpc.name, {})).state === "not-listening",
    "the listener status",
  );
  assert.equal((await host.rpc(listenerStatusRpc.name, {})).reason, "store-refused");
  assert.ok(
    host.logs.some((line) => /count of thread replies cannot be read.*error \(STORE_MALFORMED\)/.test(line)),
    host.logs.join("\n"),
  );
  await assert.rejects(host.rpc(threadsRpc.name, {}), /private folder cannot be used/);
  assert.equal(readFileSync(join(dataDir(host), "threads.json"), "utf8"), "not json");
});
