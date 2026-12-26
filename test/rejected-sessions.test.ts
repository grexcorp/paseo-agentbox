// A session that no longer works never stays in use: the proxy is asked about it (S10), the agents that ran with it are
// opened again once they rest (S11), and no start gets the address of an earlier one (S12). See B255.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { withoutSession } from "../server/env";
import { forgetRefusedLogins } from "../server/infisical";
import { timeoutSignal } from "../server/lifetime";
import { createPlugin, type PluginDeps } from "../server/plugin";
import { askProxy } from "../server/proxy-session";
import { ASK_AT_START_MS, ASK_IN_USE_MS } from "../server/sessions";
import { REOPEN_AGAIN_MS, REOPEN_SOON_MS } from "../server/agent-reopen";
import { workspace, type FakeAgent } from "./fake-host";
import {
  agentProcess,
  agentVaultProxy,
  boundChecked,
  builtInEnv,
  createHarness,
  nth,
  openRequest,
  settle,
  until,
} from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";

const mock = new MockInfisical();
before(() => mock.start());
after(() => mock.stop());
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [
    { name: "git", hostPattern: "git.example.com", bundles: ["code"] },
    { name: "mail", hostPattern: "mail.example.com", bundles: ["office"] },
  ];
  mock.sessions = [];
  mock.calls = [];
  mock.failAll = null;
});

/** The plugin on a clock the test moves, in a Paseo whose reload runs the open hook again; project A has `git`. */
function start(settings: Record<string, unknown> = {}, extra: PluginDeps = {}) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["git"], ...settings });
  h.reloadOpens.value = true;
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const { clock, advance } = manualClock({ wall: Date.now() });
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 24 * 3_600_000,
    dataDir: join(h.dir, "data"),
    time: clock,
    ...extra,
  });
  const opened = (agentId: string, over: Record<string, unknown> = {}) =>
    h.runHook("agent.open.before", { request: openRequest({ agentId, cwd: "/projects/prj-a", ...over }) });
  const open = async (agentId = "a1", over: Record<string, unknown> = {}) =>
    (await opened(agentId, over)).env as Record<string, string>;
  /** Opens the agent and starts its process; the harness's provider is one whose process only a reload starts anew. */
  const run = async (agentId = "a1", over: Record<string, unknown> = {}) => {
    const answer = await opened(agentId, over);
    return { ...(await agentProcess(answer)), env: answer.env as Record<string, string> };
  };
  const agent = (id = "a1"): FakeAgent => h.agent(id);
  /** Lets the round after a session's end run: the agents that rest are opened again. */
  const soon = async () => {
    advance(REOPEN_SOON_MS);
    await settle();
  };
  return { h, logs, advance, open, run, agent, soon, stop: () => stopOnManualClock(stop, advance) };
}

const token = (env: Record<string, string>): string => {
  const found = /x-agent-vault:([^@]+)@/.exec(env.AGENT_VAULT_PROXY ?? "")?.[1];
  assert.ok(found, "the start got a session");
  return found;
};
const session = (of: string) => mock.sessions.find((s) => s.token === of) ?? assert.fail("no such session");
/** Takes `git` away from project A, as the settings do: its session ends. */
const takeAway = async (h: ReturnType<typeof start>["h"]) => {
  h.setSettings({ defaultServices: ["mail"] });
  await until(() => mock.sessions.some((s) => s.revokedAt), "the session with the service taken away is revoked");
  await settle();
};

test("S10: a session the proxy refuses is dropped at the next start, which gets another, whoever ended it", async () => {
  const { advance, h, logs, open, stop } = start();
  const first = token(await open("a1"));
  agentVaultProxy.refused.add(first);
  advance(ASK_AT_START_MS);
  const second = token(await open("a2"));
  assert.notEqual(second, first, "the refused one is not handed out again");
  assert.deepEqual(agentVaultProxy.asked, [first], "asked about the one from before, not about the new one");
  await until(() => session(first).revokedAt !== null, "it is revoked too, should the proxy alone refuse it");
  assert.equal(token(await open("a3")), second);
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded?.reason, "the proxy refused the session");
  assert.ok(logs.some((l) => l.includes(`session ${session(first).id} of project prj-a ended: the proxy refused`)));
  await stop();
});

test("S10: a proxy that says nothing holds a start up for at most two seconds, and the session stays", async () => {
  const { advance, open, stop } = start();
  const first = token(await open("a1"));
  advance(ASK_AT_START_MS);
  agentVaultProxy.silent = true;
  const starting = open("a2");
  await until(() => agentVaultProxy.asked.length === 1, "the proxy is asked");
  advance(2_000);
  assert.equal(token(await starting), first);
  await stop();
});

test("S10: while the proxy refuses new sessions too, starts don't fetch one after another, and the panel says it", async () => {
  const { advance, h, open, stop } = start();
  const first = token(await open("a1"));
  agentVaultProxy.refused.add(first);
  advance(ASK_AT_START_MS);
  const second = token(await open("a2"));
  agentVaultProxy.refused.add(second);
  for (let i = 0; i < 3; i++) {
    advance(ASK_AT_START_MS);
    assert.equal(token(await open("a3")), second, "kept: a new one would be refused too");
  }
  assert.equal(mock.sessions.length, 2);
  const error = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).lastError?.message ?? null;
  assert.match((await error()) ?? "", /^The proxy refuses this project's sessions, new ones too\. /);
  // Put right: the error goes with the first session it accepts.
  agentVaultProxy.refused.clear();
  advance(ASK_AT_START_MS);
  await open("a3");
  assert.equal(await error(), null);
  // From then on a refusal counts again.
  agentVaultProxy.refused.add(second);
  advance(ASK_AT_START_MS);
  assert.notEqual(token(await open("a3")), second);
  await stop();
});

test("S10: sessions agents run with are asked about every five minutes, also when nothing starts", async () => {
  const { advance, agent, h, run, soon, stop } = start({}, { pruneIntervalMs: 60_000 });
  const first = token((await run()).env);
  agent().running = true;
  agentVaultProxy.refused.add(first);
  for (let ms = 0; ms < ASK_IN_USE_MS; ms += 60_000) {
    assert.deepEqual(agentVaultProxy.asked, [], `not asked ${ms / 1000} s after it was made`);
    advance(60_000);
    await settle();
  }
  await until(() => session(first).revokedAt !== null, "the refused session is dropped");
  assert.deepEqual(h.reloaded, [], "the agent works");
  agent().running = false;
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  await soon();
  await until(() => h.reloaded.length === 1, "it is opened again once its turn ended");
  await stop();
});

/** A proxy that answers each CONNECT with `head`, or not at all. */
async function proxyAnswering(head: string | null): Promise<{ server: Server; url: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer().on("connect", (request, socket) => {
    seen.push(`${request.url} ${request.headers["proxy-authorization"]}`);
    socket.on("error", () => undefined).on("end", () => socket.destroy());
    socket.resume();
    if (head !== null) socket.write(`HTTP/1.1 ${head}\r\n\r\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

test("S10: what the proxy's answer to a CONNECT means: only its own refusal of the session counts as one", async () => {
  const answers: Array<[string, string]> = [
    ["200 Connection Established", "accepted"],
    ["200 OK\r\nX-Agent-Vault-Api-Url: https://vault.example.com/api", "accepted"],
    ["403 Forbidden\r\nX-Agent-Vault-Error: host_not_allowed", "accepted"],
    ["403 Forbidden\r\nX-Agent-Vault-Error: session_invalid", "refused"],
    ["200 OK\r\nX-Agent-Vault-Decision: blocked\r\nX-Agent-Vault-Error: session_invalid", "refused"],
    ["502 Bad Gateway\r\nX-Agent-Vault-Error: session_unresolvable", "unknown"],
    ["503 Service Unavailable\r\nX-Agent-Vault-Error: proxy_revoked", "unknown"],
    ["200 OK\r\nX-Agent-Vault-Error: session_unresolvable", "unknown"],
    ["407 Proxy Authentication Required", "unknown"],
    ["403 Forbidden", "unknown"],
  ];
  for (const [head, meaning] of answers) {
    const { server, url, seen } = await proxyAnswering(head);
    const asked = { proxyUrl: url, infisicalUrl: "https://vault.example.com", token: "agv_x" };
    assert.equal(await askProxy(asked, timeoutSignal(5_000)), meaning, head);
    const credentials = Buffer.from("x-agent-vault:agv_x").toString("base64");
    assert.deepEqual(seen, [`vault.example.com:443 Basic ${credentials}`], "the session, to Infisical's own host");
    server.close();
  }
  const { server, url } = await proxyAnswering(null);
  const asked = { proxyUrl: url, infisicalUrl: "http://localhost:8080", token: "agv_x" };
  assert.equal(await askProxy(asked, timeoutSignal(50)), "unknown", "no answer in time");
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await askProxy(asked, timeoutSignal(5_000)), "unknown", "no proxy there");
  assert.equal(await askProxy({ ...asked, proxyUrl: "no address" }, timeoutSignal(50)), "unknown");
});

test("S11: an agent at rest whose session ended is opened again by itself, with the next session", async () => {
  const { h, logs, run, soon, stop } = start();
  const first = token((await run()).env);
  await takeAway(h);
  assert.deepEqual((await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded, {
    agents: 1,
    waiting: 1,
    terminals: 0,
    reason: "the assigned services changed",
  });
  await soon();
  await until(() => h.reloaded.length === 1, "the agent is opened again");
  await until(
    async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded === null,
    "it has one",
  );
  assert.deepEqual(nth(mock.sessions, -1).services, ["mail"]);
  assert.notEqual(nth(mock.sessions, -1).token, first);
  assert.ok(logs.includes("agent a1 opened again by itself: the assigned services changed"));
  await stop();
});

test("S11: an agent is never opened again while it or anything it started still works", async () => {
  const { h, advance, agent, run, soon, stop } = start();
  await run();
  const ws = h.workspaces.get("ws-a")!;
  const working: Array<[string, () => void, () => void]> = [
    ["a turn", () => (agent().running = true), () => (agent().running = false)],
    ["an open question", () => (agent().pendingPermissions = [{ id: "p" }]), () => (agent().pendingPermissions = [])],
    ["another turn that follows", () => (agent().nextTurnPending = true), () => (agent().nextTurnPending = false)],
    [
      "a shell in the background",
      () => (agent().backgroundWork = { count: 2, heartbeatCount: 1 }),
      // What is left is a heartbeat, which belongs to Paseo.
      () => (agent().backgroundWork = { count: 1, heartbeatCount: 1 }),
    ],
    ["a subagent", () => (ws.status = "running"), () => (ws.status = "done")],
    ["something behind a question", () => (ws.status = "needs_input"), () => (ws.status = "attention")],
  ];
  for (const [what, begin, end] of working) {
    const before = h.reloaded.length;
    begin();
    await h.rpc("agentbox.renew", { projectId: "prj-a" });
    await soon();
    assert.equal(h.reloaded.length, before, `not while there is ${what}`);
    end();
    await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
    await soon();
    await until(() => h.reloaded.length === before + 1, `after ${what}`);
  }
  advance(0);
  await stop();
});

test("S11: after Revoke in the panel nothing gives agents their access back but someone's press", async () => {
  const { h, advance, run, soon, stop } = start({}, { pruneIntervalMs: 60_000 });
  await run();
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  await soon();
  advance(60_000);
  await settle();
  assert.deepEqual(h.reloaded, []);
  const { restartNeeded } = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual(restartNeeded, { agents: 1, waiting: 0, terminals: 0, reason: "revoked from the panel" });
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
  await stop();
});

test("S11: without a session to be had no agent is opened again, and it is tried again five minutes later", async () => {
  const { h, advance, run, soon, stop } = start({}, { pruneIntervalMs: 60_000 });
  await run();
  await takeAway(h);
  mock.failAll = 503;
  const asked = () => mock.calls.filter((c) => c.method === "POST" && /\/sessions$/.test(c.path)).length;
  const before = asked();
  await soon();
  await until(() => asked() > before, "a session is asked for");
  await settle(200);
  const tried = asked();
  mock.failAll = null;
  for (let ms = 0; ms < REOPEN_AGAIN_MS - 60_000; ms += 60_000) {
    advance(60_000);
    await settle();
  }
  assert.equal(asked(), tried, "not at every round");
  assert.deepEqual(h.reloaded, [], "it keeps what it has");
  for (let i = 0; i < 2; i++) {
    advance(60_000);
    await settle();
  }
  await until(() => h.reloaded.length === 1, "opened again once there is a session");
  await stop();
});

test("S11: a reload that fails, or changes nothing, is not repeated at every round", async () => {
  for (const reload of ["fails", "changes nothing"]) {
    const { h, advance, run, soon, stop } = start({}, { pruneIntervalMs: 60_000 });
    await run();
    const reloads = () => h.calls.filter((c) => c.op === "agent.reload").length;
    if (reload === "fails") h.fail["agent.reload"] = new Error("the provider did not start");
    else h.reloadOpens.value = false;
    await takeAway(h);
    await soon();
    await until(() => reloads() === 1, "tried once");
    for (let ms = 0; ms < REOPEN_AGAIN_MS - 60_000; ms += 60_000) {
      advance(60_000);
      await settle();
    }
    assert.equal(reloads(), 1, `a reload that ${reload}`);
    await stop();
    mock.sessions = [];
  }
});

test("S11: an agent whose session expired is opened again by itself", async () => {
  const { h, advance, run, stop } = start({ sessionTtlHours: 1 }, { pruneIntervalMs: 60_000 });
  const first = token((await run()).env);
  advance(3_600_000 - 1);
  await settle();
  assert.deepEqual(h.reloaded, [], "not before");
  // Exactly to the round, so no time passes for the looks it takes.
  advance(1);
  await until(() => h.reloaded.length === 1, "opened again at the next round");
  await until(() => mock.sessions.some((s) => s.token !== first), "with a new session");
  await stop();
});

test("S11: Renew in the panel fetches a new session; the old one goes on until its agents changed over", async () => {
  const { h, advance, agent, open, run, soon, stop } = start();
  const first = token((await run("rests")).env);
  await run("works");
  agent("works").running = true;
  assert.deepEqual(await h.rpc("agentbox.renew", { projectId: "prj-a" }), { agents: 2 });
  await soon();
  await until(() => h.reloaded.length === 1, "the one at rest changes over");
  assert.deepEqual(h.reloaded, ["rests"]);
  assert.equal(session(first).revokedAt, null, "the other one keeps its access");
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded, null, "nobody lost access");
  agent("works").running = false;
  await h.runHook("agent.turn.after", { agent: { id: "works" }, turnId: null, outcome: { kind: "completed" } });
  await soon();
  await until(() => h.reloaded.length === 2, "the other one after its turn");
  assert.notEqual(token(await open("new")), first);
  // Without a new one nothing changes.
  mock.failAll = 503;
  const count = mock.sessions.length;
  await assert.rejects(h.rpc("agentbox.renew", { projectId: "prj-a" }));
  mock.failAll = null;
  await soon();
  assert.deepEqual([h.reloaded.length, mock.sessions.length], [2, count]);
  advance(0);
  await stop();
});

const OLD = "http://x-agent-vault:agv_old@vault.example.com:17323";
/** What a session of the plugin's leaves in the variables of whoever inherits them. */
const LEFT = {
  AGENT_VAULT_PROXY: OLD,
  INFISICAL_AGENT_VAULT_URL: OLD,
  AGENT_VAULT_CA_FILE: "/old/ca.pem",
  HTTPS_PROXY: OLD,
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "user.name",
  GIT_CONFIG_VALUE_0: "Someone",
  GIT_CONFIG_KEY_1: "http.https://git.example.com/.proxy",
  GIT_CONFIG_VALUE_1: OLD,
  GIT_CONFIG_KEY_2: "http.https://git.example.com/.proxyAuthMethod",
  GIT_CONFIG_VALUE_2: "basic",
};

test("S12: a start without a session gets nothing of an earlier one's, neither from its request nor from the daemon", async () => {
  const cleaned = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Someone" };
  assert.deepEqual(withoutSession({ ...LEFT, KEEP: "1" }, {}), { ...cleaned, KEEP: "1" });
  // Inherited, a variable can only be set anew.
  assert.deepEqual(withoutSession({ KEEP: "1" }, LEFT), {
    KEEP: "1",
    AGENT_VAULT_PROXY: "",
    INFISICAL_AGENT_VAULT_URL: "",
    HTTPS_PROXY: "",
    GIT_CONFIG_COUNT: "1",
  });
  const others = { HTTPS_PROXY: "http://proxy.example.com:3128", GIT_CONFIG_COUNT: "1" };
  assert.deepEqual(withoutSession({}, others), {}, "another's proxy is left alone");

  // Project A has no services: each of its starts goes on without a session.
  const { h, open, stop } = start({ defaultServices: [] });
  const left = (env: Record<string, string>) => Object.entries(env).filter(([, value]) => value.includes("agv_old"));
  assert.deepEqual(left(await open("a1", { env: { ...LEFT } })), []);
  assert.deepEqual(left(await open("a1", { env: { ...LEFT }, purpose: "history" })), []);
  const terminal = await h.runHook("terminal.create.before", {
    request: {
      workspaceId: "ws-a",
      cwd: "/projects/prj-a",
      source: "client",
      name: null,
      command: null,
      args: [],
      input: null,
      env: { ...LEFT },
    },
  });
  assert.deepEqual(left(terminal.env), []);
  await stop();
});

test("the log names each start with its session's ID, new or reused, and never the token", async () => {
  const { h, logs, open, stop } = start();
  const first = token(await open("a1"));
  await open("a2", { reason: "resume" });
  const { id } = session(first);
  await h.runHook("command.run.before", {
    request: { workspaceId: "ws-a", cwd: "/projects/prj-a", purpose: "setup", command: "make", env: {} },
  });
  const about = (word: string) => logs.filter((l) => l.includes(word));
  assert.match(
    nth(about("fetched session"), 0),
    new RegExp(
      `^fetched session ${id} of project prj-a for its starts \\(1 services; sessionKey [0-9a-f]{16} in the proxy's log\\)$`,
    ),
  );
  assert.deepEqual(about(" starts with "), [
    `agent a1 (create) starts with session ${id} of project prj-a (new)`,
    `agent a2 (resume) starts with session ${id} of project prj-a (reused)`,
    `command (setup) in workspace ws-a starts with session ${id} of project prj-a (reused)`,
  ]);
  h.setSettings({ defaultServices: [] });
  await until(() => session(first).revokedAt !== null, "the session ends");
  assert.deepEqual(about(" ended: "), [`session ${id} of project prj-a ended: the assigned services changed`]);
  await open("a3");
  assert.ok(logs.includes("agent a3 (create) starts without a session"));
  assert.ok(!logs.some((l) => mock.sessions.some((s) => l.includes(s.token))), "no token in the log");
  await stop();
});
