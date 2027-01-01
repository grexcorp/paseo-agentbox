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
import { CA_WAIT_MS, createPlugin, type PluginDeps } from "../server/plugin";
import { askProxy } from "../server/proxy-session";
import { ASK_AT_START_MS, ASK_IN_USE_MS, REFUSED_AGAIN_MS } from "../server/sessions";
import { OLDER_LOOK_MS, REOPEN_AGAIN_MS, REOPEN_SOON_MS } from "../server/agent-reopen";
import { TERMINALS_MS } from "../server/open-terminals";
import { workspace, type FakeAgent } from "./fake-host";
import {
  agentProcess,
  agentVaultProxy,
  boundChecked,
  builtInEnv,
  createHarness,
  nth,
  openRequest,
  startsProcess,
  until,
  waitAsLongAgain,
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
  mock.sessionError = null;
  mock.atSession = null;
});

/** How often the upkeep runs in the tests that wait for its rounds. */
const UPKEEP_MS = 60_000;

/** The plugin on a clock the test moves, in a Paseo whose reload runs the open hook again; project A has `git`. */
function start(settings: Record<string, unknown> = {}, extra: PluginDeps = {}) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["git"], ...settings });
  h.reloadOpens.value = true;
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const { clock, advance, dueIn } = manualClock({ wall: Date.now() });
  const logs: string[] = [];
  const daemonEnv = builtInEnv();
  const load = () =>
    createPlugin(h.server, {
      hostId: "testhost-1234",
      daemonEnv,
      log: boundChecked((m) => logs.push(m)),
      pruneIntervalMs: 24 * 3_600_000,
      dataDir: join(h.dir, "data"),
      time: clock,
      ...extra,
    });
  let loaded = load();
  const stop = () => stopOnManualClock(loaded, advance);
  /** Loads the plugin again, as an update of it does. */
  const loadAgain = async () => {
    await stop();
    loaded = load();
  };
  const opened = (agentId: string, over: Record<string, unknown> = {}) =>
    h.runHook("agent.open.before", { request: openRequest({ agentId, cwd: "/projects/prj-a", ...over }) });
  const open = async (agentId = "a1", over: Record<string, unknown> = {}) =>
    (await opened(agentId, over)).env as Record<string, string>;
  /** Opens the agent and starts its process; the harness's provider is one whose process only a reload starts anew. */
  const run = async (agentId = "a1", over: Record<string, unknown> = {}) => {
    const answer = await opened(agentId, over);
    const begin = async (of: Record<string, unknown>) => {
      const process = await agentProcess(of);
      const ends = [...(h.processes.get(agentId)?.ends ?? []), process.end];
      h.processes.set(agentId, { ends, begin });
      return process;
    };
    return { process: await begin(answer), answer, env: answer.env as Record<string, string> };
  };
  const agent = (id = "a1"): FakeAgent => h.agent(id);
  /** How often a round looked at agents to open again: its first look comes within the clock's step that starts it. */
  const looks = () => h.calls.filter((c) => c.op === "agent.refresh").length;
  /** Lets the round after a session's end begin. */
  const soon = () => advance(REOPEN_SOON_MS);
  /** Moves on to the next round of the upkeep exactly, so no time passes for what it begins, and lets it end where it finds nothing to do. */
  const round = async () => {
    advance(UPKEEP_MS - (clock.now() % UPKEEP_MS));
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { h, logs, advance, dueIn, open, run, agent, looks, round, soon, loadAgain, stop };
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

test("S10: a session the proxy refuses beside another from before does not stay in use: only one fetched after a refusal can say that new ones are refused too", async () => {
  const { advance, h, open, round, run, stop } = start({}, { pruneIntervalMs: UPKEEP_MS });
  const first = token((await run("a1")).env);
  // A service is added: the agents that start from now on get a second session, the first goes on.
  h.setSettings({ defaultServices: ["git", "mail"] });
  let second = first;
  await until(async () => (second = token((await run("a2")).env)) !== first, "a second session");
  for (const id of ["a1", "a2"]) h.agent(id).running = true;
  // Someone ends both in Infisical, which would give new ones.
  agentVaultProxy.refused.add(first).add(second);
  for (let ms = 0; ms < ASK_IN_USE_MS; ms += UPKEEP_MS) await round();
  await until(() => agentVaultProxy.asked.length === 2, "both are asked about");
  await until(() => session(first).revokedAt !== null && session(second).revokedAt !== null, "both are dropped");
  assert.ok(!agentVaultProxy.refused.has(token(await open("a3"))), "the next start gets one that works");
  advance(0);
  await stop();
});

test("S10: a session the proxy has accepted is dropped at its next refusal, also one fetched after a refusal", async () => {
  const { advance, h, open, round, run, stop } = start({}, { pruneIntervalMs: UPKEEP_MS });
  agentVaultProxy.refused.add(token(await open("a1")));
  advance(ASK_AT_START_MS);
  const second = token((await run("a2")).env);
  h.agent("a2").running = true;
  advance(ASK_AT_START_MS);
  assert.equal(token(await open("a1")), second, "the proxy accepts it");
  // A service is added: the next start gets a third session, the agent at work goes on with the second.
  h.setSettings({ defaultServices: ["git", "mail"] });
  let third = second;
  await until(async () => (third = token(await open("a1"))) !== second, "a third session");
  // Someone ends both in Infisical, which would give new ones; the next start asks about the third.
  agentVaultProxy.refused.add(second).add(third);
  advance(ASK_AT_START_MS);
  assert.ok(!agentVaultProxy.refused.has(token(await open("a1"))), "the next start gets one that works");
  await round();
  await until(() => session(second).revokedAt !== null, "the second is dropped too");
  advance(0);
  await stop();
});

test("S10: while the proxy refuses new sessions too, it is asked at every round, and another is fetched an hour later", async () => {
  const { advance, open, round, run, stop } = start({}, { pruneIntervalMs: UPKEEP_MS });
  const first = token((await run("a1")).env);
  agentVaultProxy.refused.add(first);
  advance(ASK_AT_START_MS);
  const second = token(await open("a2"));
  agentVaultProxy.refused.add(second);
  for (let i = 1; i <= 3; i++) {
    await round();
    await until(() => agentVaultProxy.asked.length === 1 + i, "asked again");
  }
  assert.equal(session(second).revokedAt, null, "kept meanwhile");
  advance(REFUSED_AGAIN_MS);
  // The first one lets the question from meanwhile end, whose time ran out on this clock before its answer came.
  await round();
  await round();
  await until(() => session(second).revokedAt !== null, "it may have been that one alone");
  assert.ok(![first, second].includes(token(await open("a3"))));
  await stop();
});

test("S10: sessions agents run with are asked about every five minutes, also when nothing starts", async () => {
  const { agent, h, looks, round, run, soon, stop } = start({}, { pruneIntervalMs: UPKEEP_MS });
  const first = token((await run()).env);
  agent().running = true;
  agentVaultProxy.refused.add(first);
  for (let ms = 0; ms < ASK_IN_USE_MS; ms += UPKEEP_MS) {
    assert.deepEqual(agentVaultProxy.asked, [], `not asked ${ms / 1000} s after it was made`);
    await round();
  }
  await until(() => session(first).revokedAt !== null, "the refused session is dropped");
  soon();
  assert.equal(looks(), 1, "its agent is looked at");
  agent().running = false;
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  soon();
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
  soon();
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

/** The rest of an agent that started without a session: no hint while its project has nothing to give, then one by itself. */
const getsItsFirst = async ({ h, logs, soon, stop }: ReturnType<typeof start>, give: () => void) => {
  const restart = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded;
  soon();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await restart(), null, "another start would get none either");
  assert.equal(h.reloaded.length, 0);
  const before = mock.sessions.length;
  give();
  await until(async () => (await restart()) !== null, "the panel says that it has no access");
  assert.deepEqual(await restart(), { agents: 1, waiting: 1, terminals: 0, reason: "it started without access" });
  soon();
  await until(() => h.reloaded.length === 1, "the agent is opened again");
  await until(async () => (await restart()) === null, "it has one");
  assert.equal(mock.sessions.length, before + 1);
  assert.deepEqual(nth(mock.sessions, -1).services, ["git"]);
  assert.ok(logs.includes("agent a1 opened again by itself: it started without access"));
  await stop();
};

test("S11: an agent that started while its project had no services gets a session by itself once it has some", async () => {
  const part = start({ defaultServices: [] });
  assert.equal("AGENT_VAULT_PROXY" in (await part.run()).env, false);
  await getsItsFirst(part, () => part.h.setSettings({ defaultServices: ["git"] }));
});

test("S11: an agent that started before Agent Vault was connected gets a session by itself once it is", async () => {
  const part = start({ infisicalUrl: "" });
  assert.equal("AGENT_VAULT_PROXY" in (await part.run()).env, false);
  await getsItsFirst(part, () => part.h.setSettings({ infisicalUrl: mock.url }));
});

test("S11: an agent whose services were all taken away and given back while it rested has access again", async () => {
  const { h, run, soon, stop } = start();
  await run();
  h.setSettings({ defaultServices: [] });
  await until(() => mock.sessions.some((s) => s.revokedAt), "its session is revoked");
  soon();
  await until(() => h.reloaded.length === 1, "it is opened again, without a session");
  h.setSettings({ defaultServices: ["git"] });
  const restart = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded;
  await until(async () => (await restart()) !== null, "the panel says that it has no access");
  soon();
  await until(() => h.reloaded.length === 2, "it is opened again");
  await until(async () => (await restart()) === null, "it has one");
  await stop();
});

test("S11: an agent that started while Infisical gave no session gets one by itself once it does", async () => {
  const { h, round, run, stop } = start({ onFailure: "start-without" }, { pruneIntervalMs: UPKEEP_MS });
  const restart = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded;
  mock.failAll = 503;
  assert.equal("AGENT_VAULT_PROXY" in (await run()).env, false);
  assert.equal((await restart())?.agents, 1);
  mock.failAll = null;
  await round();
  await until(() => h.reloaded.length === 1, "it is opened again at the next round of the upkeep");
  await until(async () => (await restart()) === null, "it has one");
  await stop();
});

test("S11: Revoke in the panel gives no agent access that ran without a session then", async () => {
  const { h, logs, round, run, soon, stop } = start({ onFailure: "start-without" }, { pruneIntervalMs: UPKEEP_MS });
  await run("a1");
  mock.failAll = 503;
  h.setSettings({ defaultServices: ["git", "mail"] });
  const { answer: other, env } = await run("a2");
  assert.equal("AGENT_VAULT_PROXY" in env, false);
  mock.failAll = null;
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  const before = mock.sessions.length;
  // Another process that a2's provider starts beside the first gets a session of its own, and gives that one none.
  await agentProcess(other);
  soon();
  await round();
  await round();
  assert.deepEqual([h.reloaded, mock.sessions.length], [[], before + 1], logs.join("\n"));
  const { restartNeeded } = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual([restartNeeded.agents, restartNeeded.waiting], [2, 0], "both only by the button");
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 2, failed: 0 });
  await stop();
});

test("S11: an agent without access is left alone while another start would get none either: no proxy to send a session to, or services that clash", async () => {
  for (const [settings, clash] of [
    [{ proxyUrl: "" }, false],
    [{ defaultServices: ["git", "clash"] }, true],
  ] as const) {
    if (clash) mock.services.push({ name: "clash", hostPattern: "git.example.com", bundles: [] });
    const { h, logs, round, run, stop } = start(
      { onFailure: "start-without", ...settings },
      { pruneIntervalMs: UPKEEP_MS },
    );
    assert.equal("AGENT_VAULT_PROXY" in (await run()).env, false);
    for (let i = 0; i < 8; i++) await round();
    assert.deepEqual(h.reloaded, [], logs.join("\n"));
    if (clash) assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded, null);
    await stop();
  }
});

test("S11: an agent whose process got no session as its time was up before its project was known gets one by itself", async (t) => {
  const { h, advance, run, soon, stop } = start({ onFailure: "start-without" });
  const { process, answer } = await run();
  await process.end();
  // Another address of the same Infisical: every start waits until the sessions of the one before are revoked.
  mock.delays[`/api/v1/agent-vault/sessions/${nth(mock.sessions, 0).id}/revoke`] = 1_500;
  t.after(() => (mock.delays = {}));
  h.setSettings({ infisicalUrl: mock.url.replace("127.0.0.1", "localhost") });
  await until(() => mock.calls.some(({ path }) => path.endsWith("/revoke")), "the old session is being revoked");
  const running = h.processes.get("a1")!.begin(answer);
  let over = false;
  void running.then(() => (over = true));
  await until(() => (over || advance(500), over), "the process goes on without");
  assert.equal("AGENT_VAULT_PROXY" in ((await running) as { env: object }).env, false);
  await until(
    async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded?.waiting === 1,
    "it is noted once its project is known",
  );
  // The new connection is there once the revocation has ended, and looks for leftover sessions at once.
  const lists = () => mock.calls.filter(({ method, path }) => method === "GET" && path.endsWith("/sessions")).length;
  const before = lists();
  await until(() => lists() > before, "the new connection is there");
  soon();
  await until(() => h.reloaded.length === 1, "it is opened again");
  await stop();
});

test("S11: an agent is never opened again while it or anything it started still works", async () => {
  const { h, advance, agent, looks, run, soon, stop } = start();
  await run();
  const ws = h.workspaces.get("ws-a")!;
  // At rest, so the time that takes here is known.
  await h.rpc("agentbox.renew", { projectId: "prj-a" });
  const began = Date.now();
  soon();
  await until(() => h.reloaded.length === 1, "an agent at rest is opened again");
  const took = Date.now() - began;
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
    // Paseo leaves it out of its workspace's state, so nothing says whether a subagent of it runs on.
    ["the work of a background agent", () => (agent().background = true), () => (agent().background = false)],
  ];
  for (const [what, begin, end] of working) {
    const before = h.reloaded.length;
    begin();
    await h.rpc("agentbox.renew", { projectId: "prj-a" });
    const looked = looks();
    soon();
    assert.equal(looks(), looked + 1, `looked at while there is ${what}`);
    await waitAsLongAgain(took, { times: 2 });
    assert.equal(h.reloaded.length, before, `not while there is ${what}`);
    end();
    await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
    soon();
    await until(() => h.reloaded.length === before + 1, `after ${what}`);
  }
  advance(0);
  await stop();
});

test("S11: after Revoke in the panel nothing gives agents their access back but someone's press", async () => {
  const { h, looks, round, run, soon, stop } = start({}, { pruneIntervalMs: UPKEEP_MS });
  await run();
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  soon();
  await round();
  assert.equal(looks(), 0, "no round looks at it");
  const { restartNeeded } = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual(restartNeeded, { agents: 1, waiting: 0, terminals: 0, reason: "revoked from the panel" });
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
  await stop();
});

test("S11: Revoke in the panel also holds for an agent whose session had ended before, by itself or by a change", async () => {
  const { agent, h, looks, open, run, soon, stop } = start();
  await run("a1");
  agent("a1").running = true;
  await takeAway(h);
  await open("a2");
  assert.deepEqual(await h.rpc("agentbox.revoke", { projectId: "prj-a" }), { revoked: 1, failed: 0 });
  const looked = looks();
  agent("a1").running = false;
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  soon();
  assert.equal(looks(), looked, "no round looks at it");
  const { restartNeeded } = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual([restartNeeded?.agents, restartNeeded?.waiting], [2, 0]);
  await stop();
});

/**
 * A plugin that waits for the proxy's CA at every start, so what ends a session can come between a start's session and
 * the record of who runs with it. `prepared`: begins a start and answers its end, once it has its session.
 */
function startsSlowly() {
  let asked = 0;
  const started = start(
    { caFile: "", proxyUrl: "http://proxy.example.com:17323" },
    {
      pruneIntervalMs: UPKEEP_MS,
      fetchCa: () => new Promise(() => undefined),
      askProxy: () => (asked++, Promise.resolve("accepted")),
    },
  );
  const { advance, dueIn, h } = started;
  /** Ends each wait for the CA once it is there, until `work` is done: the programs the start runs take their own time. */
  const over = async <T>(work: Promise<T>): Promise<T> => {
    let done = false;
    const settled = () => (done = true);
    void work.then(settled, settled);
    await until(() => {
      if (!done && dueIn().includes(CA_WAIT_MS)) advance(CA_WAIT_MS);
      return done;
    }, "the start goes on without the CA");
    return work;
  };
  /** An agent whose first process has ended. */
  const rested = async () => {
    const answer = await over(
      h.runHook("agent.open.before", { request: openRequest({ agentId: "a1", cwd: "/projects/prj-a" }) }),
    );
    await (await over(agentProcess(answer))).end();
    return answer;
  };
  const prepared = async <T>(begin: () => Promise<T>): Promise<() => Promise<T>> => {
    advance(ASK_AT_START_MS);
    const before = asked;
    const work = begin();
    await until(() => asked > before, "its session is asked about");
    // The proxy's word is there: what is left before the wait for the CA waits for nothing outside.
    await new Promise((resolve) => setImmediate(resolve));
    return () => over(work);
  };
  return { ...started, rested, prepared };
}

test("S11: Revoke in the panel also holds for a process whose start was still being prepared, whatever had ended its session before", async () => {
  for (const before of ["nothing", "a service taken away"]) {
    const { h, logs, looks, prepared, rested, round, soon, stop } = startsSlowly();
    const answer = await rested();
    const first = mock.sessions.length;
    const answered = await prepared(() => agentProcess(answer));
    if (before !== "nothing") await takeAway(h);
    await h.rpc("agentbox.revoke", { projectId: "prj-a" });
    // The panel reads the status after the press, which tidies up what nobody is known to use.
    await restartOf(h);
    const process = await answered();
    assert.ok(process.env?.AGENT_VAULT_PROXY, "it runs with the session from before the press");
    const looked = looks();
    const needed = await restartOf(h);
    assert.deepEqual([needed?.agents, needed?.waiting], [1, 0], `${before}: only by the button`);
    if (before === "nothing") assert.equal(needed?.reason, "revoked from the panel");
    soon();
    await round();
    await round();
    assert.deepEqual([looks(), mock.sessions.length], [looked, first], logs.join("\n"));
    await process.end();
    await stop();
    mock.sessions = [];
  }
});

test("S11: a process whose start still asks for its session at Revoke in the panel counts as the next start and gets a new one", async () => {
  for (const waits of ["for its workspace", "for the proxy's word on the session from before"]) {
    let ask: ((answer: "accepted") => void) | null = null;
    const askProxy = () => new Promise<"accepted">((resolve) => (ask = resolve));
    const { h, advance, run, stop } = start({}, { askProxy });
    const { process, answer } = await run();
    await process.end();
    const reads = () => h.calls.filter(({ op }) => op === "workspace.refresh").length;
    const before = reads();
    if (waits === "for its workspace") {
      // What the plugin knows of a workspace counts for a minute: the next start reads it anew.
      advance(60_000);
      h.late["workspace.refresh"] = true;
    } else advance(ASK_AT_START_MS);
    const starting = agentProcess(answer);
    await until(() => ask !== null || reads() > before, `it waits ${waits}`);
    assert.deepEqual(await h.rpc("agentbox.revoke", { projectId: "prj-a" }), { revoked: 1, failed: 0 });
    h.late["workspace.refresh"] = false;
    h.release("workspace.refresh");
    (ask as ((answer: "accepted") => void) | null)?.("accepted");
    const next = await starting;
    const [old, fetched, ...more] = mock.sessions;
    assert.equal(token(next.env as Record<string, string>), fetched?.token, `${waits}: not the one that was revoked`);
    assert.ok(old?.revokedAt, waits);
    assert.deepEqual([fetched?.revokedAt, more.length], [null, 0], waits);
    assert.equal(await restartOf(h), null, waits);
    await next.end();
    await stop();
    mock.sessions = [];
  }
});

test("S11: a process whose session a change ended while its start was still being prepared gets another by itself, and the panel says why", async () => {
  const { h, prepared, rested, stop } = startsSlowly();
  const answer = await rested();
  const answered = await prepared(() => agentProcess(answer));
  await takeAway(h);
  await restartOf(h);
  const process = await answered();
  const needed = await restartOf(h);
  assert.deepEqual([needed?.agents, needed?.waiting], [1, 1]);
  assert.match(needed?.reason ?? "", /service/, "never that it expired");
  await process.end();
  await stop();
});

test("S11: the panel says that Revoke ended the session of a terminal whose start was still being prepared", async () => {
  const { h, prepared, rested, stop } = startsSlowly();
  await rested();
  const answered = await prepared(() => openTerminal(h));
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  await restartOf(h);
  await answered();
  const needed = await restartOf(h);
  assert.deepEqual([needed?.terminals, needed?.reason], [1, "revoked from the panel"]);
  await stop();
});

test("S11: Revoke in the panel also holds for a process that got no session before, as its time was up, and whose project was known only after the press", async (t) => {
  const { h, advance, logs, looks, run, soon, stop } = start({ onFailure: "start-without" });
  const { process, answer } = await run();
  await process.end();
  // What the plugin knows of a workspace counts for a minute: the next start reads it anew.
  advance(60_000);
  mock.delays[`/api/v1/agent-vault/sessions/${nth(mock.sessions, 0).id}/revoke`] = 1_500;
  t.after(() => (mock.delays = {}));
  h.setSettings({ infisicalUrl: mock.url.replace("127.0.0.1", "localhost") });
  await until(() => mock.calls.some(({ path }) => path.endsWith("/revoke")), "the old session is being revoked");
  h.late["workspace.refresh"] = true;
  const reads = () => h.calls.filter(({ op }) => op === "workspace.refresh").length;
  const readBefore = reads();
  const running = h.processes.get("a1")!.begin(answer);
  let over = false;
  void running.then(() => (over = true));
  await until(() => (over || advance(500), over), "the process goes on without");
  assert.equal("AGENT_VAULT_PROXY" in ((await running) as { env: object }).env, false);
  await until(() => reads() > readBefore, "its project is being read");
  const lists = () => mock.calls.filter(({ method, path }) => method === "GET" && path.endsWith("/sessions")).length;
  const before = lists();
  await until(() => lists() > before, "the new connection is there");
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  h.late["workspace.refresh"] = false;
  h.release("workspace.refresh");
  await until(async () => (await restartOf(h))?.agents === 1, "it is noted once its project is known");
  assert.equal((await restartOf(h))?.waiting, 0, "only by the button");
  const looked = looks();
  const made = mock.sessions.length;
  soon();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([looks(), mock.sessions.length], [looked, made], logs.join("\n"));
  await stop();
});

/** What the panel says of project A's chats that need a restart. */
const restartOf = async (h: ReturnType<typeof start>["h"]) =>
  (await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded;
const STARTED_AGAIN = "the plugin was started again while something ran in the background";
const WITH_OLDER = { agents: 1, waiting: 0, terminals: 0, reason: STARTED_AGAIN };
const olderLooks = (h: ReturnType<typeof start>["h"]) => h.calls.filter((c) => c.op === "agent.refresh").length;
/** Lets the next look for an older process of a chat come and end. */
const olderLook = async ({ h, advance }: Pick<ReturnType<typeof start>, "h" | "advance">) => {
  const before = olderLooks(h);
  advance(OLDER_LOOK_MS);
  await until(() => olderLooks(h) > before, "the chat is looked at");
  await new Promise((resolve) => setImmediate(resolve));
};
/** No look comes any more, however long the chat stays as it is. */
const looksNoMore = async ({ h, advance }: Pick<ReturnType<typeof start>, "h" | "advance">) => {
  const before = olderLooks(h);
  for (let i = 0; i < 3; i++) {
    advance(OLDER_LOOK_MS);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(olderLooks(h), before);
};

test("S11: a chat that goes on with its process from before the plugin was loaded again counts as one that needs a restart, until it has another", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  // Before the chat's next message Paseo asks for its variables again; with something in its background it keeps the
  // process all the same.
  agent().backgroundWork = { count: 1 };
  const next = token(await open("a1", { reason: "refresh" }));
  assert.equal(await restartOf(h), null, "not known yet: Paseo may be starting another process");
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER);
  assert.equal(session(next).revokedAt, null, "the project's session is fine");
  assert.deepEqual(h.reloaded, [], "nothing is ended by itself");
  // Only a reload reaches a process the plugin does not know. It ends what ran in the background.
  h.processes.get("a1")!.ends.push(async () => void delete agent().backgroundWork);
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["a1"]);
  assert.equal(await restartOf(h), null);
  await stop();
});

test("S11: a chat no longer counts as one with an older process once nothing runs in its background: its next message opens it anew", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  agent().backgroundWork = { count: 1 };
  await open("a1", { reason: "refresh" });
  await olderLook(part);
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER, "for as long as it runs");
  delete agent().backgroundWork;
  await olderLook(part);
  assert.equal(await restartOf(h), null);
  await looksNoMore(part);
  await stop();
});

test("S11: no chat counts as one with an older process that nothing shows to have one, and it is looked at no more", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  // At rest Paseo reopens it, or someone reloaded it: its next process starts with its next message, however late. A
  // heartbeat and a watch on a pull request are Paseo's own and outlive the process.
  agent().backgroundWork = { count: 2, heartbeatCount: 1, daemonCount: 1 };
  await open("a1", { reason: "refresh" });
  await olderLook(part);
  assert.equal(await restartOf(h), null);
  await looksNoMore(part);
  // Its process asks: from here on the plugin knows it, whatever it starts.
  agent().backgroundWork = { count: 3 };
  await run("a1", { reason: "refresh" });
  await looksNoMore(part);
  assert.equal(await restartOf(h), null);
  await stop();
});

for (const onFailure of ["block", "start-without"]) {
  test(`S11: a chat with an older process counts as one that needs a restart also when Paseo's question found no session (${onFailure})`, async () => {
    const part = start({ onFailure });
    const { agent, h, loadAgain, open, run, stop } = part;
    await run("a1");
    await loadAgain();
    agent().backgroundWork = { count: 1 };
    mock.failAll = 503;
    const asked = open("a1", { reason: "refresh" });
    if (onFailure === "block") await assert.rejects(asked);
    else assert.equal("AGENT_VAULT_PROXY" in (await asked), false);
    await olderLook(part);
    assert.deepEqual(await restartOf(h), WITH_OLDER);
    // It stays so for as long as none is to be had, and Reopen Agents does what it says once one is.
    if (onFailure === "block") {
      assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 0, failed: 1 });
      assert.deepEqual(await restartOf(h), WITH_OLDER);
    }
    mock.failAll = null;
    const before = h.reloaded.length;
    assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
    assert.equal(h.reloaded.length, before + 1);
    assert.equal(await restartOf(h), null);
    await stop();
  });
}

test("S11: a change of the services right after Paseo's question does not hide a chat with an older process, and without services none counts", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, soon, stop } = part;
  await run("a1");
  await loadAgain();
  agent().backgroundWork = { count: 1 };
  const next = session(token(await open("a1", { reason: "refresh" })));
  h.setSettings({ defaultServices: ["mail"] });
  await until(() => next.revokedAt !== null, "the session with the service taken away is revoked");
  soon();
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER);
  h.setSettings({ defaultServices: [] });
  await until(async () => (await restartOf(h)) === null, "another process would get no session either");
  h.setSettings({ defaultServices: ["git"] });
  await until(async () => (await restartOf(h)) !== null, "another process would get one again");
  await stop();
});

test("S11: Reopen Agents reloads a chat with an older process also before it is known as one", async () => {
  const { agent, h, loadAgain, open, run, stop } = start();
  await run("a1");
  await loadAgain();
  agent().backgroundWork = { count: 1 };
  await open("a1", { reason: "refresh" });
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["a1"]);
  await stop();
});

test("S11: a chat no process of which has started yet is looked at once, and Reopen Agents leaves it to its first one", async () => {
  const part = start();
  const { h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  // Paseo has no list of its background work before its process tells of it, nor after a reload.
  await open("a1", { reason: "refresh" });
  await olderLook(part);
  await looksNoMore(part);
  h.setSettings({ defaultServices: ["git", "mail"] });
  await until(async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).behind !== null, "it lacks one");
  const added = await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" });
  assert.deepEqual(added, { reloaded: 1, failed: 0 });
  await open("a1");
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
  assert.equal(await restartOf(h), null);
  assert.deepEqual(h.reloaded, [], "its next process asks by itself");
  await stop();
});

test("S11: a chat known to have an older process counts no more once someone reloaded it, though it has not started again", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  agent().backgroundWork = { count: 1 };
  await open("a1", { reason: "refresh" });
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER);
  await open("a1", { reason: "refresh" });
  delete agent().backgroundWork;
  await olderLook(part);
  assert.equal(await restartOf(h), null);
  await looksNoMore(part);
  await stop();
});

test("S11: a chat whose older process is at work stays known as one between two things in its background, also to Reopen Agents", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  agent().running = true;
  agent().backgroundWork = { count: 0 };
  await open("a1", { reason: "refresh" });
  await olderLook(part);
  assert.equal(await restartOf(h), null, "Paseo may open it anew after this turn");
  agent().backgroundWork = { count: 1 };
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER);
  agent().backgroundWork = { count: 0 };
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER, "its turn may start something else");
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["a1"], "the process the plugin does not know is ended");
  await stop();
});

test("S11: a chat with an older process is not said to keep its access until it is reopened for a service added since", async () => {
  mock.services.push({ name: "chat", hostPattern: "chat.example.com", bundles: ["office"] });
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  const lacking = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).behind;
  await run("a1");
  await loadAgain();
  agent().backgroundWork = { count: 1 };
  await open("a1", { reason: "refresh" });
  h.setSettings({ defaultServices: ["git", "mail"] });
  await until(async () => (await lacking()) !== null, "not known yet");
  await run("a2");
  await olderLook(part);
  assert.deepEqual([await restartOf(h), await lacking()], [WITH_OLDER, null]);
  h.setSettings({ defaultServices: ["git", "mail", "chat"] });
  await until(async () => (await lacking()) !== null, "the other chat lacks one");
  assert.deepEqual(await lacking(), { agents: 1, terminals: 0, services: ["chat"] }, "only what that one lacks");
  await stop();
});

test("S11: Reopen Agents interrupts no turn whose process is only starting: a new chat's, or one's that Paseo has just opened anew", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  // Its first message was sent, its box starts: the process has not asked yet.
  await open("a2");
  agent("a2").running = true;
  h.setSettings({ defaultServices: ["git", "mail"] });
  await until(async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).behind !== null, "it lacks one");
  const added = await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" });
  assert.deepEqual([added, h.reloaded], [{ reloaded: 1, failed: 0 }, []]);

  await run("a1");
  await loadAgain();
  agent().backgroundWork = { count: 1 };
  await open("a1", { reason: "refresh" });
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER);
  // What ran in the background has ended, and with the next message Paseo opens the chat anew.
  delete agent().backgroundWork;
  agent().running = true;
  await open("a1", { reason: "refresh" });
  await h.rpc("agentbox.restart", { projectId: "prj-a" });
  assert.deepEqual(h.reloaded, []);
  await olderLook(part);
  assert.equal(await restartOf(h), null);
  await stop();
});

test("S11: a chat whose older process Paseo kept through a pause between two turns is found once that one starts something in the background", async () => {
  const part = start();
  const { agent, h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  // A subagent, which is not in Paseo's list, has Paseo keep the process.
  await open("a1", { reason: "refresh" });
  await olderLook(part);
  await looksNoMore(part);
  // The next message, for which Paseo asks no second time.
  agent().running = true;
  agent().backgroundWork = { count: 1 };
  const turn = { agent: { id: "a1", workspaceId: "ws-a" }, turnId: null };
  await h.runHook("agent.turn.before", turn);
  await olderLook(part);
  assert.deepEqual(await restartOf(h), WITH_OLDER);
  await stop();
});

test("S11: a look for an older process that was under way while the chat was opened again says nothing of it", async () => {
  const part = start();
  const { advance, agent, h, loadAgain, open, run, stop } = part;
  await run("a1");
  await loadAgain();
  agent().backgroundWork = { count: 1 };
  await open("a1", { reason: "refresh" });
  h.late["agentBackgroundWork.list"] = true;
  const before = olderLooks(h);
  advance(OLDER_LOOK_MS);
  await until(() => olderLooks(h) > before, "the look has begun");
  // Someone reloads the chat: Paseo has the answer and is about to end the old process.
  await open("a1", { reason: "refresh" });
  h.late["agentBackgroundWork.list"] = false;
  h.release("agentBackgroundWork.list");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await restartOf(h), null);
  delete agent().backgroundWork;
  await olderLook(part);
  assert.equal(await restartOf(h), null);
  await stop();
});

test("S11: an agent changes over while any of its processes has an ended session, whatever session another one got", async () => {
  const { agent, h, run, soon, stop } = start();
  const main = await run("a1");
  agent("a1").running = true;
  await takeAway(h);
  const needed = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded?.agents ?? 0;
  assert.equal(await needed(), 1);
  // What some providers do for a command in a terminal of the agent's: the wrap and the variables of its open once more.
  const command = await agentProcess(main.answer);
  assert.match(command.env?.AGENT_VAULT_PROXY ?? "", /x-agent-vault/);
  assert.equal(await needed(), 1, "its main process still has the session that ended");
  await command.end();
  assert.equal(await needed(), 1);
  agent("a1").running = false;
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  soon();
  await until(() => h.reloaded.length === 1, "it is opened again");
  assert.equal(await needed(), 0, "the process with the old session is gone");
  await stop();
});

test("S11: without a session to be had no agent is opened again, and it is tried again five minutes later", async () => {
  const { h, logs, looks, round, run, soon, stop } = start({}, { pruneIntervalMs: UPKEEP_MS });
  await run();
  await takeAway(h);
  mock.failAll = 503;
  const asked = () => mock.calls.filter((c) => c.method === "POST" && /\/sessions$/.test(c.path)).length;
  const before = asked();
  soon();
  await until(() => logs.some((l) => l.includes("no session for them")), "none is to be had");
  assert.ok(asked() > before, "one was asked for");
  const looked = looks();
  mock.failAll = null;
  for (let ms = 0; ms < REOPEN_AGAIN_MS; ms += UPKEEP_MS) await round();
  assert.equal(looks(), looked, "not at every round");
  assert.deepEqual(h.reloaded, [], "it keeps what it has");
  await round();
  await until(() => h.reloaded.length === 1, "opened again once there is a session");
  await stop();
});

test("S11: a reload that fails, or changes nothing, is not repeated at every round", async () => {
  for (const reload of ["fails", "changes nothing"]) {
    const { h, logs, looks, round, run, soon, stop } = start({}, { pruneIntervalMs: UPKEEP_MS });
    await run();
    const reloads = () => h.calls.filter((c) => c.op === "agent.reload").length;
    if (reload === "fails") h.fail["agent.reload"] = new Error("the provider did not start");
    else h.reloadOpens.value = false;
    await takeAway(h);
    soon();
    const said = reload === "fails" ? "agent a1 could not be opened again" : "agent a1 opened again by itself";
    await until(() => logs.some((l) => l.startsWith(said)), "tried once");
    const looked = looks();
    for (let ms = 0; ms < REOPEN_AGAIN_MS; ms += UPKEEP_MS) await round();
    assert.equal(looks(), looked, `no further look after a reload that ${reload}`);
    assert.equal(reloads(), 1);
    await round();
    assert.ok(looks() > looked, "five minutes later it is tried again");
    await stop();
    mock.sessions = [];
  }
});

test("S11: an agent whose session expired is opened again by itself", async () => {
  const { h, advance, logs, looks, run, stop } = start({ sessionTtlHours: 1 }, { pruneIntervalMs: UPKEEP_MS });
  const first = token((await run()).env);
  advance(3_600_000 - 1);
  assert.equal(looks(), 0, "not before");
  // Exactly to the round, so no time passes for the looks it takes.
  advance(1);
  await until(() => h.reloaded.length === 1, "opened again at the next round");
  await until(() => mock.sessions.some((s) => s.token !== first), "with a new session");
  advance(UPKEEP_MS);
  const ended = `session ${session(first).id} of project prj-a ended: the session expired`;
  assert.equal(logs.filter((l) => l === ended).length, 1, "the log says it once");
  await stop();
});

test("S11: Renew in the panel fetches a new session; the old one goes on until its agents changed over", async () => {
  const { h, advance, agent, looks, open, run, soon, stop } = start();
  const first = token((await run("rests")).env);
  await run("works");
  agent("works").running = true;
  assert.deepEqual(await h.rpc("agentbox.renew", { projectId: "prj-a" }), { agents: 2 });
  soon();
  await until(() => h.reloaded.length === 1, "the one at rest changes over");
  assert.deepEqual(h.reloaded, ["rests"]);
  assert.equal(session(first).revokedAt, null, "the other one keeps its access");
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded, null, "nobody lost access");
  agent("works").running = false;
  await h.runHook("agent.turn.after", { agent: { id: "works" }, turnId: null, outcome: { kind: "completed" } });
  soon();
  await until(() => h.reloaded.length === 2, "the other one after its turn");
  assert.notEqual(token(await open("new")), first);
  // Without a new one nothing changes.
  mock.failAll = 503;
  const count = mock.sessions.length;
  await assert.rejects(h.rpc("agentbox.renew", { projectId: "prj-a" }));
  mock.failAll = null;
  const looked = looks();
  soon();
  assert.deepEqual([looks(), mock.sessions.length], [looked, count]);
  advance(0);
  await stop();
});

/** Lets the round begin that a change or a turn's end asks for; from its first look on the clock stands, so none of its limits ends. */
const roundBegins = async ({ looks, soon }: Pick<ReturnType<typeof start>, "looks" | "soon">) => {
  const before = looks();
  await until(() => {
    soon();
    return looks() > before;
  }, "a round begins");
};
/** Lets the next round begin and end with as many agents reloaded, in all, as `count`. */
const reloads = async (part: ReturnType<typeof start>, count: number) => {
  await roundBegins(part);
  await until(() => part.h.reloaded.length >= count, `${count} changed over`);
};

test("S11: an agent at rest gets a service added since by itself, one at work after its turn", async () => {
  const started = start();
  const { h, agent, open, run, stop } = started;
  const first = token((await run("rests")).env);
  await run("works");
  agent("works").running = true;
  h.setSettings({ defaultServices: ["git", "mail"] });
  await reloads(started, 1);
  for (let i = 0; i < 5; i++) started.soon();
  assert.deepEqual(h.reloaded, ["rests"], "nothing interrupts the one at work");
  assert.equal(session(first).revokedAt, null, "which keeps its access");
  agent("works").running = false;
  await h.runHook("agent.turn.after", { agent: { id: "works" }, turnId: null, outcome: { kind: "completed" } });
  await reloads(started, 2);
  assert.deepEqual(h.reloaded, ["rests", "works"]);
  const latest = session(token(await open("new")));
  assert.deepEqual([...latest.services].sort(), ["git", "mail"]);
  assert.equal(mock.sessions.length, 2, "one session for all of them");
  await stop();
});

test("S11: an agent at rest gets by itself what a whole bundle gained in Infisical, once the list was read", async () => {
  const started = start({ defaultServices: ["bundle:code"] });
  const { h, open, run, stop } = started;
  await run();
  mock.services.push({ name: "wiki", hostPattern: "wiki.example.com", bundles: ["code"] });
  await h.rpc("agentbox.catalog", { refresh: true });
  await reloads(started, 1);
  assert.deepEqual([...session(token(await open("new"))).services].sort(), ["git", "wiki"]);
  assert.equal(mock.sessions.length, 2);
  await stop();
});

test("S11: an agent keeps the session it has while Infisical gives none with a service added since, and it is tried again five minutes later", async () => {
  const started = start();
  const { h, advance, logs, looks, run, soon, stop } = started;
  const first = token((await run()).env);
  mock.sessionError = "not now";
  h.setSettings({ defaultServices: ["git", "mail"] });
  const said = () => logs.filter((l) => l.includes("keep the session they have")).length;
  await roundBegins(started);
  await until(() => said() === 1, "the log says why");
  assert.deepEqual(h.reloaded, []);
  assert.equal(session(first).revokedAt, null);
  assert.match((await h.rpc("agentbox.status", { projectId: "prj-a" })).lastError?.message ?? "", /not now/);
  mock.sessionError = null;
  const looked = looks();
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  soon();
  assert.equal(looks(), looked, "not at every round");
  advance(REOPEN_AGAIN_MS);
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  await reloads(started, 1);
  await stop();
});

test("S11: a service added after Revoke in the panel gives no agent its access back", async () => {
  const { h, run, looks, soon, stop } = start();
  await run();
  await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  h.setSettings({ defaultServices: ["git", "mail"] });
  const status = () => h.rpc("agentbox.status", { projectId: "prj-a" });
  await until(async () => (await status()).assigned.length === 2, "the plugin knows of the change");
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  for (let i = 0; i < 5; i++) soon();
  assert.deepEqual([looks(), h.reloaded], [0, []]);
  assert.equal((await status()).restartNeeded?.waiting, 0);
  await stop();
});

test("S11: Revoke in the panel while a session with a service added since is fetched leaves the project without one until a start asks", async () => {
  const started = start();
  const { h, logs, open, run, soon, stop } = started;
  await run();
  let revoked: Promise<{ revoked: number }> | null = null;
  mock.atSession = async () => {
    mock.atSession = null;
    revoked = h.rpc("agentbox.revoke", { projectId: "prj-a" });
    await new Promise((resolve) => setImmediate(resolve));
  };
  const began = performance.now();
  h.setSettings({ defaultServices: ["git", "mail"] });
  await roundBegins(started);
  await until(() => revoked !== null, "Revoke is pressed while the session is fetched");
  assert.equal((await revoked!).revoked, 2);
  const took = performance.now() - began;
  for (let i = 0; i < 5; i++) {
    soon();
    await waitAsLongAgain(took);
  }
  assert.equal(logs.filter((l) => l.includes("fetched session")).length, 2, "none for nobody");
  assert.deepEqual(h.reloaded, []);
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).liveSessions, 0);
  assert.ok(token(await open("new")), "a start gets one");
  await stop();
});

test("S11: a session for an added service whose turn comes only after Revoke in the panel is not fetched", async () => {
  const { h, logs, looks, run, soon, stop } = start();
  await run();
  const status = () => h.rpc("agentbox.status", { projectId: "prj-a" });
  h.setSettings({ defaultServices: ["git", "mail"] });
  await until(async () => (await status()).behind !== null, "the plugin knows of the change");
  // Renew Session holds the project's turn, Revoke waits for it, and the round's fetch for both.
  let answer: (() => void) | null = null;
  mock.atSession = () => {
    mock.atSession = null;
    return new Promise((resolve) => (answer = resolve));
  };
  const renewed = h.rpc("agentbox.renew", { projectId: "prj-a" });
  await until(() => answer !== null, "Renew Session asks for a session");
  const revoked = h.rpc("agentbox.revoke", { projectId: "prj-a" });
  const began = performance.now();
  soon();
  await until(() => looks() > 0, "a round begins");
  await waitAsLongAgain(performance.now() - began, { times: 2, atLeastMs: 30 });
  answer!();
  await renewed;
  assert.equal((await revoked).revoked, 2);
  await waitAsLongAgain(performance.now() - began);
  assert.equal(logs.filter((l) => l.includes("fetched session")).length, 2, "none for nobody");
  assert.equal((await status()).liveSessions, 0);
  await stop();
});

test("S11: a renewal of the session in use whose turn comes only after Revoke in the panel fetches none", async () => {
  const { advance, agent, h, logs, looks, run, soon, stop } = start();
  await run();
  agent().running = true;
  await h.rpc("agentbox.renew", { projectId: "prj-a" });
  // The agent at work still has to change over, and the session it would get is past half its time.
  advance(13 * 3_600_000);
  let answer: (() => void) | null = null;
  mock.atSession = () => {
    mock.atSession = null;
    return new Promise((resolve) => (answer = resolve));
  };
  const renewed = h.rpc("agentbox.renew", { projectId: "prj-a" });
  await until(() => answer !== null, "Renew Session asks for a session and holds the project's turn");
  const revoked = h.rpc("agentbox.revoke", { projectId: "prj-a" });
  const began = performance.now();
  const before = looks();
  agent().running = false;
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  soon();
  await until(() => looks() > before, "a round begins");
  await waitAsLongAgain(performance.now() - began, { times: 2, atLeastMs: 30 });
  answer!();
  await renewed;
  assert.equal((await revoked).revoked, 3);
  await waitAsLongAgain(performance.now() - began);
  assert.equal(logs.filter((l) => l.includes("fetched session")).length, 3, "none for nobody");
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).liveSessions, 0);
  await stop();
});

/** Presses Renew Session after `failed` was said in the log, and lets a round begin at once. */
async function renewedAfter(started: ReturnType<typeof start>, failed: string) {
  const { h, logs } = started;
  await until(() => logs.some((l) => l.includes(failed)), "the log says why");
  mock.sessionError = null;
  assert.deepEqual(await h.rpc("agentbox.renew", { projectId: "prj-a" }), { agents: 1 });
  await reloads(started, 1);
  assert.deepEqual(h.reloaded, ["a1"]);
}

test("S11: once a session with what was added is there, whoever fetched it, no agent waits for the end of the five minutes", async () => {
  const started = start();
  const { h, run, stop } = started;
  await run();
  mock.sessionError = "not now";
  h.setSettings({ defaultServices: ["git", "mail"] });
  await roundBegins(started);
  await renewedAfter(started, "keep the session they have");
  await stop();
});

test("S11: nor does an agent without access, once there is a session for it", async () => {
  const started = start({ defaultServices: ["git", "mail"] });
  const { h, run, stop } = started;
  await run();
  mock.sessionError = "not now";
  h.setSettings({ defaultServices: ["mail"] });
  await roundBegins(started);
  await renewedAfter(started, "stay without access");
  await stop();
});

test("S11: a session that is there but can't be used, as there is no proxy, is not tried again before the five minutes end", async () => {
  const started = start();
  const { h, advance, logs, looks, run, soon, stop } = started;
  await run();
  h.setSettings({ defaultServices: ["git", "mail"], proxyUrl: "" });
  await roundBegins(started);
  const said = () => logs.filter((l) => l.includes("keep the session they have")).length;
  await until(() => said() === 1, "the log says why");
  assert.deepEqual([...nth(mock.sessions, -1).services].sort(), ["git", "mail"]);
  const looked = looks();
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  soon();
  assert.equal(looks(), looked, "not at every round");
  advance(REOPEN_AGAIN_MS);
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  await roundBegins(started);
  await until(() => said() === 2, "tried again");
  assert.deepEqual(h.reloaded, []);
  await stop();
});

test("S11: Renew in the panel reads the services anew first, so the new session has what a bundle just gained", async () => {
  const { h, open, run, stop } = start({ defaultServices: ["bundle:code"] });
  const first = token((await run()).env);
  mock.services.push({ name: "wiki", hostPattern: "wiki.example.com", bundles: ["code"] });
  assert.deepEqual(await h.rpc("agentbox.renew", { projectId: "prj-a" }), { agents: 1 });
  assert.deepEqual([...nth(mock.sessions, -1).services].sort(), ["git", "wiki"]);
  const second = token(await open("new"));
  assert.equal(second, nth(mock.sessions, -1).token);
  assert.equal(session(first).revokedAt, null);
  await stop();
});

/**
 * An agent's session was replaced and still works; as it changes over, the project's services become `services` while the
 * next session, with `git` and `mail`, is made, and Infisical makes none after it.
 */
async function changedWhileFetched(...services: string[]) {
  mock.services.push({ name: "wiki", hostPattern: "wiki.example.com", bundles: [] });
  const { h, agent, logs, run, soon, stop } = start();
  const first = token((await run()).env);
  const assign = async (...defaultServices: string[]) => {
    h.setSettings({ defaultServices });
    const assigned = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).assigned;
    await until(async () => (await assigned()).length === defaultServices.length, "the plugin knows of the change");
  };
  agent().running = true;
  await h.rpc("agentbox.renew", { projectId: "prj-a" });
  await assign("git", "mail");
  mock.atSession = async () => {
    mock.atSession = () => {
      mock.sessionError = "not now";
      return Promise.resolve();
    };
    await assign(...services);
  };
  agent().running = false;
  await h.runHook("agent.turn.after", { agent: { id: "a1" }, turnId: null, outcome: { kind: "completed" } });
  soon();
  await until(() => h.reloaded.length > 0 || logs.some((l) => l.includes("no session for them")), "the round is over");
  assert.deepEqual(h.reloaded, [], "opened again, it would have no access");
  assert.equal(session(first).revokedAt, null);
  await stop();
}

test("S11: an agent whose session still works keeps it while Infisical gives none with a service assigned meanwhile", () =>
  changedWhileFetched("git", "mail", "wiki"));

test("S11: an agent whose session still works keeps it while Infisical gives none without a service taken away meanwhile", () =>
  changedWhileFetched("git"));

test("S13: a start whose process is gone before its answer says nothing under the project, and holds no session", async () => {
  const { advance, h, logs, run, stop } = start();
  const { answer, process } = await run("a1");
  await process.end();
  advance(ASK_AT_START_MS);
  agentVaultProxy.silent = true;
  const cancelled = startsProcess(answer);
  await until(() => agentVaultProxy.asked.length === 1, "its session is asked about");
  // The first start also has the box made, beside it: what that says is no word of the start looked at here.
  await until(() => logs.some((l) => l.startsWith("box action: new prj-a")), "the making of the box ends");
  const before = logs.length;
  await cancelled.end();
  // The next start of the agent is answered after it.
  advance(2_000);
  agentVaultProxy.silent = false;
  const next = await agentProcess(answer);
  assert.ok(next.env?.AGENT_VAULT_PROXY, next.refused);
  assert.deepEqual(
    logs.slice(before).map((l) => l.replace(/session \S+/, "session …")),
    ["agent a1 (its process) starts with session … of project prj-a (reused)"],
  );
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).lastError, null);
  await stop();
});

const OLD = "http://x-agent-vault:agv_old@vault.example.com:17323";
/** What a session of the plugin's leaves in the variables of whoever inherits them. */
const LEFT = {
  AGENT_VAULT_PROXY: OLD,
  INFISICAL_AGENT_VAULT_URL: OLD,
  AGENT_VAULT_CA_FILE: "/old/ca.pem",
  INFISICAL_AGENT_VAULT_SESSION_TOKEN: "agv_old",
  INFISICAL_AGENT_VAULT_PROXY_ADDRESS: "vault.example.com:17323",
  INFISICAL_AGENT_VAULT_CA_FILE: "/old/ca.pem",
  INFISICAL_DOMAIN: "https://infisical.example.com",
  HTTPS_PROXY: OLD,
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "user.name",
  GIT_CONFIG_VALUE_0: "Someone",
  GIT_CONFIG_KEY_1: "http.https://git.example.com/.proxy",
  GIT_CONFIG_VALUE_1: OLD,
  GIT_CONFIG_KEY_2: "http.https://git.example.com/.proxyAuthMethod",
  GIT_CONFIG_VALUE_2: "basic",
};

const TERMINAL = { source: "client", name: null, command: null, args: [], input: null, env: {} };
/** Starts a terminal of project A, in a second workspace on request; Paseo has it once this is done. */
const openTerminal = (h: ReturnType<typeof start>["h"], workspaceId = "ws-a") =>
  h.runHook("terminal.create.before", { request: { ...TERMINAL, workspaceId, cwd: "/projects/prj-a" } });
const staleTerminals = async (h: ReturnType<typeof start>["h"]) => (await restartOf(h))?.terminals ?? 0;
const closeTerminal = (h: ReturnType<typeof start>["h"], at: number) =>
  h.terminals.delete([...h.terminals.keys()][at] ?? assert.fail("no such terminal"));

test("S17: a closed terminal counts no more as one whose session has ended; the open ones do until they are closed or dismissed", async () => {
  const { h, stop } = start();
  h.workspaces.set("ws-a2", workspace("ws-a2", "prj-a", "Alpha"));
  await openTerminal(h);
  await openTerminal(h);
  await openTerminal(h, "ws-a2");
  await takeAway(h);
  await until(async () => (await staleTerminals(h)) === 3, "all three lost their session");
  closeTerminal(h, 0);
  assert.equal(await staleTerminals(h), 2);
  // One opened since has a session that works, and hides none of the others.
  await openTerminal(h);
  assert.equal(await staleTerminals(h), 2);
  closeTerminal(h, 0);
  assert.equal(await staleTerminals(h), 1, "the one in the other workspace");
  await h.rpc("agentbox.restart", { projectId: "prj-a" });
  assert.equal(await restartOf(h), null, "dismissed");
  await stop();
});

test("S17: while Paseo's list of terminals can't be read or doesn't come, every terminal counts as before", async () => {
  const { advance, h, stop } = start();
  await openTerminal(h);
  await takeAway(h);
  await until(async () => (await staleTerminals(h)) === 1, "it lost its session");
  closeTerminal(h, 0);
  h.fail["terminals.list"] = new Error("the terminal worker is too old");
  assert.equal(await staleTerminals(h), 1);
  delete h.fail["terminals.list"];
  h.hang["terminals.list"] = true;
  const asked = () => h.calls.filter((c) => c.op === "terminals.list").length;
  const before = asked();
  const answer = staleTerminals(h);
  await until(() => asked() > before, "the list is asked for");
  advance(TERMINALS_MS);
  assert.equal(await answer, 1);
  delete h.hang["terminals.list"];
  assert.equal(await staleTerminals(h), 0);
  await stop();
});

test("S17: a start of a terminal does not fail for a list Paseo can't give, and waits a second for it at most", async () => {
  const { advance, h, stop } = start();
  h.fail["terminals.list"] = new Error("the terminal worker is too old");
  assert.match((await openTerminal(h)).env.AGENT_VAULT_PROXY, /x-agent-vault/);
  delete h.fail["terminals.list"];
  h.hang["terminals.list"] = true;
  const starting = openTerminal(h);
  await until(
    () => mock.sessions.length === 1 && h.calls.filter((c) => c.op === "terminals.list").length === 2,
    "asked",
  );
  advance(TERMINALS_MS);
  assert.match((await starting).env.AGENT_VAULT_PROXY, /x-agent-vault/);
  await stop();
});

test("S12: a start without a session gets nothing of an earlier one's, neither from its request nor from the daemon", async () => {
  const cleaned = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Someone" };
  assert.deepEqual(withoutSession({ ...LEFT, KEEP: "1" }, {}), { ...cleaned, KEEP: "1" });
  // Inherited, a variable can only be set anew.
  assert.deepEqual(withoutSession({ KEEP: "1" }, LEFT), {
    KEEP: "1",
    AGENT_VAULT_PROXY: "",
    INFISICAL_AGENT_VAULT_URL: "",
    INFISICAL_AGENT_VAULT_SESSION_TOKEN: "",
    HTTPS_PROXY: "",
    GIT_CONFIG_COUNT: "1",
  });
  const others = { HTTPS_PROXY: "http://proxy.example.com:3128", GIT_CONFIG_COUNT: "1" };
  assert.deepEqual(withoutSession({}, others), {}, "another's proxy is left alone");
  const own = { INFISICAL_AGENT_VAULT_SESSION_TOKEN: "agv_mine", INFISICAL_DOMAIN: "https://eu.infisical.com" };
  assert.deepEqual(withoutSession(own, own), own, "a session of someone else's stays");
  assert.deepEqual(withoutSession({}, own), {}, "also an inherited one");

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
