// Ported from Switchboard's `test/late-send.test.ts`; the issue, ticket and spec numbers below are Switchboard's.
// A message discarded after its thread record was written, and a send of its framing that Paseo
// completes after the plugin's time limit; issue #42. Paseo cannot cancel a call: the late send may
// still reach the discarded agent. A create that completes after its limit, issue #126: the agent
// appears after the request was refused. Real HTTP requests to 127.0.0.1 on a fake host.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTokenRpc } from "../shared/switchboard/rpc";
import type { PartOptions } from "./switchboard/harness";
import type { FakeProject, Host } from "./switchboard/harness";
import {
  TOKEN,
  addAgent,
  badgeOf,
  duringCreate,
  freePort,
  listenOnFreePort,
  send,
  start,
  waitFor,
} from "./switchboard/stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = {
  fromProject: ALPHA.projectId,
  toProject: BETA.projectId,
  provider: "claude",
  model: "opus",
  mode: "plan",
};
const RECORD = "switchboard/thread";
/** The time limit for Paseo calls in these tests. */
const LIMIT_MS = 50;

/**
 * Stage 2 on and listening with A → B allowed, a token set, agent-1 in Alpha; a small time limit. On `on`, a host
 * an earlier part ran on, as after a restart of the plugin: same data folder, same keys.
 */
async function ready(t: TestContext, deps: PartOptions["deps"] = {}, on?: Host) {
  const initial = {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: await freePort(),
    pairs: [A_TO_B],
    rateLimitPerHour: 100,
  };
  const { host, part, stop } = await start(
    t,
    initial,
    { limits: { paseoCallMs: LIMIT_MS }, ...deps },
    on === undefined ? {} : { host: on },
  );
  const settings = await listenOnFreePort(host, initial);
  const port = settings.listenPort;
  await host.rpc(setTokenRpc.name, { token: TOKEN });
  for (const p of [ALPHA, BETA]) host.projects.set(p.projectId, p);
  if (!host.agents.has("agent-1")) addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** agent-1 messages Beta. */
  const message = () =>
    send(port, {
      headers: headers("agent-1"),
      body: JSON.stringify({ to: "Beta", text: "Can you check the invoice?" }),
    });
  /** POST /reply as `agentId`. */
  const reply = (agentId: string) =>
    send(port, { path: "/reply", headers: headers(agentId), body: JSON.stringify({ text: "The invoice is fine." }) });
  return { host, part, stop, settings, message, reply };
}

const archives = (host: Host) => host.ops("agent.archive").map((c) => c.id);

test("a send that settles after the time limit: the agent is archived again once it settled, and that is logged", async (t) => {
  const { host, message } = await ready(t);
  host.late["agent.send"] = true;
  assert.equal((await message()).status, 404);
  assert.deepEqual(archives(host), ["created-1"]);
  const before = host.logs.length;

  host.release("agent.send");
  await waitFor(() => archives(host).length === 2, "the archive after the late send");
  assert.deepEqual(archives(host), ["created-1", "created-1"]);
  await waitFor(() => host.logs.length > before, "the log line");
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /created-1/);
  assert.match(lines[0]!, /after the time limit/);
  assert.match(lines[0]!, /archived/);
});

test("if the archive after a late send fails, that is logged with a fixed word and the next message is served", async (t) => {
  const { host, message } = await ready(t);
  host.late["agent.send"] = true;
  assert.equal((await message()).status, 404);
  const before = host.logs.length;
  host.fail["agent.archive"] = true;
  host.release("agent.send");
  await waitFor(() => host.logs.length > before, "the log line");
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /created-1 .*after the time limit and could not be archived again: error/);
  assert.ok(!lines[0]!.includes("agent.archive failed"), lines[0]);

  host.fail["agent.archive"] = false;
  host.late["agent.send"] = false;
  assert.equal((await message()).status, 202);
});

test("an agent create that completes after its time limit: the agent is archived once it appears, and that is logged", async (t) => {
  const { host, message } = await ready(t, { limits: { paseoCallMs: LIMIT_MS, paseoCreateMs: LIMIT_MS } });
  host.late["agents.create"] = true;
  assert.equal((await message()).status, 404);
  assert.deepEqual(archives(host), [], "no agent yet");
  const before = host.logs.length;

  host.release("agents.create");
  await waitFor(() => archives(host).length === 1, "the archive after the late create");
  assert.deepEqual(archives(host), ["created-1"]);
  assert.ok(host.agents.get("created-1")!.archivedAt, "the agent is archived");
  await waitFor(() => host.logs.length > before, "the log line");
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(
    lines[0]!,
    /^switchboard: agent created-1 was created for a message after the time limit and was archived$/,
  );
  assert.deepEqual(host.ops("agent.send"), [], "nothing sent into it");
});

// From the moment the plugin's stop begins, the part makes no Paseo change: also not the clean-up of an agent its own
// message created. The agent is left as it is (SX7 excuses a message cut by a stop).
test("once the stop has begun, an agent created for a message is not archived, and the log says why", async (t) => {
  const { host, part, message } = await ready(t);
  let changesAtBegin = -1;
  const changes = () => host.calls.filter((c) => c.op === "agent.archive" || c.op === "agent.setMetadata").length;
  duringCreate(host, () => {
    part.stop.begin();
    changesAtBegin = changes();
  });
  const before = host.logs.length;
  // The listener closes when the stop begins, so the connection may end without an answer; the request goes on.
  await message().catch(() => undefined);
  await waitFor(() => host.logs.slice(before).some((line) => line.includes("created-1")), "the request's log line");
  assert.equal(changesAtBegin, 0);
  assert.equal(changes(), 0, "a Paseo change after the stop had begun");
  const line = host.logs.slice(before).find((l) => l.includes("created-1"))!;
  assert.match(line, /\(plugin-stopped\)/);
  assert.match(line, /agent created-1 not archived, the plugin's stop has begun/);
});

test("once the stop has begun, an agent create that completes after its time limit is not archived, and that is logged", async (t) => {
  const { host, part, message } = await ready(t, { limits: { paseoCallMs: LIMIT_MS, paseoCreateMs: LIMIT_MS } });
  host.late["agents.create"] = true;
  assert.equal((await message()).status, 404);
  part.stop.begin();
  const before = host.logs.length;
  host.release("agents.create");
  // The listener's own line about closing comes too; this one is about the agent.
  const about = () => host.logs.slice(before).filter((line) => line.includes("created-1"));
  await waitFor(() => about().length > 0, "the log line");
  assert.deepEqual(about(), [
    "switchboard: agent created-1 was created for a message after the time limit and is not archived, the plugin's stop has begun",
  ]);
  assert.deepEqual(archives(host), []);
});

test("SX7: an agent left open at the stop after its thread record was written can reply after a restart with the same keys", async (t) => {
  const first = await ready(t);
  const { host } = first;
  // The stop begins right after Paseo stored the thread record, before the send's decision.
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const inner = ref(id);
    return {
      ...inner,
      setMetadata: async (patch: Parameters<typeof inner.setMetadata>[0]) => {
        await inner.setMetadata(patch);
        if ((patch as Record<string, unknown>)[RECORD]) first.part.stop.begin();
      },
    };
  };
  const before = host.logs.length;
  await first.message().catch(() => undefined);
  await waitFor(() => host.logs.slice(before).some((line) => line.includes("created-1")), "the request's log line");
  assert.equal(host.agents.get("created-1")!.archivedAt, null, "left open");
  assert.deepEqual(
    host.ops("agent.send").filter((c) => c.id === "created-1"),
    [],
    "it never got the message",
  );
  await first.stop();
  host.paseo.agents.ref = ref;
  const again = await ready(t, {}, host);
  assert.equal((await again.reply("created-1")).status, 202);
  assert.equal(host.ops("agent.send").filter((c) => c.id === "agent-1").length, 1, "the reply reached agent-1");
});

test("SX7: an agent left open at the stop before its thread record was written cannot reply after a restart", async (t) => {
  const first = await ready(t);
  const { host } = first;
  duringCreate(host, () => first.part.stop.begin());
  const before = host.logs.length;
  await first.message().catch(() => undefined);
  await waitFor(() => host.logs.slice(before).some((line) => line.includes("created-1")), "the request's log line");
  const agent = host.agents.get("created-1")!;
  assert.equal(agent.archivedAt, null, "left open");
  assert.equal(agent.metadata[RECORD], undefined, "no record");
  await first.stop();
  const again = await ready(t, {}, host);
  const logged = host.logs.length;
  assert.equal((await again.reply("created-1")).status, 404);
  assert.ok(
    host.logs.slice(logged).some((line) => line.includes("(no-thread)")),
    host.logs.slice(logged).join("\n"),
  );
  assert.deepEqual(
    host.ops("agent.send").filter((c) => c.id === "agent-1"),
    [],
  );
});

/** The ways a message is discarded after its thread record was written. */
const DISCARDS: Array<{
  how: string;
  arrange(host: Host, settings: Record<string, unknown>): void;
  settle(host: Host): Promise<void>;
}> = [
  {
    how: "its send fails",
    arrange: (host) => (host.fail["agent.send"] = true),
    settle: async () => undefined,
  },
  {
    how: "its send settles after the time limit",
    arrange: (host) => (host.late["agent.send"] = true),
    settle: async (host) => {
      host.release("agent.send");
      await waitFor(() => archives(host).length === 2, "the archive after the late send");
    },
  },
  {
    how: "the pair rule changed before its send",
    arrange: (host, settings) => {
      // The owner changes the rule's mode while the record is written; the pair stays allowed.
      const ref = host.paseo.agents.ref;
      host.paseo.agents.ref = (id: string) => {
        const inner = ref(id);
        return {
          ...inner,
          setMetadata: async (patch: Parameters<typeof inner.setMetadata>[0]) => {
            await inner.setMetadata(patch);
            void host.setSettings({ ...settings, pairs: [{ ...A_TO_B, mode: "default" }] });
          },
        };
      };
    },
    settle: async () => undefined,
  },
];

for (const discard of DISCARDS) {
  test(`after a message is discarded because ${discard.how}, a reply from its agent is refused, even once the agent is open again`, async (t) => {
    const { host, settings, message, reply } = await ready(t);
    discard.arrange(host, settings);
    assert.equal((await message()).status, 404);
    await discard.settle(host);
    // Paseo may open the agent again (what a queued send into an archived agent does is not
    // known): only the missing record keeps it from replying.
    host.agents.get("created-1")!.archivedAt = null;
    host.fail["agent.send"] = false;
    host.late["agent.send"] = false;

    assert.equal((await reply("created-1")).status, 404);
    assert.deepEqual(
      host.ops("agent.send").filter((c) => c.id === "agent-1"),
      [],
      "nothing sent to the sender",
    );
  });
}

test("if removing the record fails, the agent is still archived and the log says the record was not removed", async (t) => {
  const { host, message } = await ready(t);
  host.fail["agent.send"] = true;
  // The first metadata write (the record) succeeds, every later one (its removal) fails.
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const inner = ref(id);
    return {
      ...inner,
      setMetadata: async (patch: Parameters<typeof inner.setMetadata>[0]) => {
        await inner.setMetadata(patch);
        host.fail["agent.setMetadata"] = new Error("Paseo said ACME-ERR");
      },
    };
  };
  const before = host.logs.length;
  assert.equal((await message()).status, 404);
  assert.deepEqual(archives(host), ["created-1"]);
  assert.ok(host.agents.get("created-1")!.archivedAt, "the agent is archived");
  const line = host.logs.slice(before).find((l) => l.includes("(send-failed)"));
  assert.ok(line, host.logs.join("\n"));
  assert.match(line, /thread record of agent created-1 not removed/);
  assert.match(line, /agent created-1 archived/);
  assert.ok(!line.includes("ACME-ERR"), line);
});

test("the record is removed before the agent is archived", async (t) => {
  const { host, message } = await ready(t);
  host.fail["agent.send"] = true;
  assert.equal((await message()).status, 404);
  const steps = host.calls
    .filter((c) => c.id === "created-1" && (c.op === "agent.archive" || c.op === "agent.setMetadata"))
    .map((c) => (c.op === "agent.archive" ? "archive" : c.arg));
  assert.deepEqual(steps.slice(1), [{ [RECORD]: null }, "archive"]);
});
