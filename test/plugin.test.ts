import { after, before, beforeEach, mock as testMock, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TICKET_ENV } from "../server/own-starter";
import { createPlugin, logSink, type PluginDeps } from "../server/plugin";
import { DataFolder } from "../server/data-dir";
import { UntrustedStore } from "../server/untrusted-store";
import { PluginStop } from "../server/stop";
import { tempDir } from "./temp-dir";
import type { LogText } from "../server/log-text";
import { LOG_LINE_MAX, LOG_PART_MAX, messageOf } from "../shared/one-line";
import { UNTRUSTED_KEY, type Settings } from "../shared/settings";
import { Lifetime, timeoutSignal, type Registration } from "../server/lifetime";
import { InfisicalClient, InfisicalError, forgetRefusedLogins } from "../server/infisical";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "./mock-infisical";
import {
  agentProcess,
  createHarness,
  mockClient,
  noAnswer,
  nth,
  openRequest,
  replaceSettingsRead,
  settle,
  settlesWithin,
  until,
  waitAsLongAgain,
  boundChecked,
  builtInEnv,
} from "./harness";
import { workspace } from "./fake-host";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { wallAt } from "./switchboard/harness";

let mock: MockInfisical;

before(async () => {
  mock = await new MockInfisical().start();
});
after(async () => {
  await mock.stop();
});
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [
    { name: "test-a", hostPattern: "httpbin.org", bundles: ["bundle-a"] },
    { name: "test-a2", hostPattern: "httpbin.org", bundles: ["bundle-b"] },
    { name: "test-b", hostPattern: "postman-echo.com", bundles: ["bundle-b"] },
  ];
  mock.sessions = [];
  mock.calls = [];
  mock.delays = {};
  mock.failAll = null;
  mock.failNext = null;
  mock.sessionError = null;
  mock.atSession = null;
  mock.loginEcho = false;
  mock.now = Date.now;
});

function start(settings: Record<string, unknown> = {}, extra: PluginDeps = {}) {
  const h = createHarness({ infisicalUrl: mock.url, ...settings });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.workspaces.set("ws-a2", workspace("ws-a2", "prj-a", "Alpha"));
  h.workspaces.set("ws-b", workspace("ws-b", "prj-b", "Beta"));
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    ...extra,
  });
  return { h, stop, logs };
}

/** Whether `server` has been asked for its list of sessions, as the check for leftovers at start does. */
function listed(server: MockInfisical): boolean {
  return server.calls.some((c) => c.method === "GET" && c.path === "/api/v1/agent-vault/sessions");
}

/**
 * An agent's open in the folder of its workspace's project (`start`'s workspaces: ws-b is Beta's, the others Alpha's),
 * as every start in built-in mode must be.
 */
function openIn(over: Record<string, unknown> = {}) {
  return openRequest({ cwd: over.workspaceId === "ws-b" ? "/projects/prj-b" : "/projects/prj-a", ...over });
}

/** The session's proxy a start's answer carries: every start there is wrapped, so the answer itself is never empty. */
const sessionOf = (answer: { env?: Record<string, string> } | undefined) => answer?.env?.AGENT_VAULT_PROXY;

/** The variables a start's answer carries, without the ticket for its own starter, which each agent has of its own. */
const variablesOf = ({ env: { [TICKET_ENV]: _, ...rest } }: { env: Record<string, string> }) => rest;

/**
 * Waits until a start asks Infisical for its session: past the setup check and the box's wrap (Podman's stand-in
 * runs), so a change made now meets the session's fetch, not the start's earlier steps.
 */
const sessionAsked = (count = 1) =>
  until(
    () => mock.calls.filter((c) => c.method === "POST" && c.path === "/api/v1/agent-vault/sessions").length >= count,
    "a start asks for its session",
  );

function tokenOf(env: Record<string, string>): string {
  const token = /x-agent-vault:([^@]+)@/.exec(env.AGENT_VAULT_PROXY ?? "")?.[1];
  assert.ok(token, "AGENT_VAULT_PROXY carries a token");
  return token;
}

test("client: pagination, relogin on 401, errors carry Infisical's code but no secret", async () => {
  mock.services = Array.from({ length: 230 }, (_, i) => ({
    name: `svc-${String(i).padStart(3, "0")}`,
    hostPattern: `h${i}.example`,
  }));
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  const all = await client.listServices();
  assert.equal(all.length, 230);
  assert.equal(mock.loginCount > 0, true);
  const logins = mock.loginCount;
  mock.expireAccessTokens();
  await client.listServices();
  assert.equal(mock.loginCount, logins + 1);
  const err = await client
    .createSession({ services: ["nope"], ttl: "1h", label: "x", metadata: {} })
    .catch((e: unknown) => e);
  assert.ok(err instanceof InfisicalError);
  assert.equal(err.code, "ServiceNotGranted");
  const bad = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: "wrong-" + CLIENT_SECRET }),
  });
  const loginErr = await bad.listServices().catch((e: unknown) => e);
  assert.match(messageOf(loginErr), /Invalid credentials/);
  assert.ok(!messageOf(loginErr).includes(CLIENT_SECRET));
});

test("client: unreachable Infisical gives a readable error", async () => {
  const client = new InfisicalClient({
    baseUrl: "http://127.0.0.1:1",
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  const err = await client.listServices().catch((e: unknown) => e);
  assert.match(messageOf(err), /not reachable/);
});

test("agent open gets a session for exactly the project's services; reuse gives identical env", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["test-a", "test-b"], "prj-b": [] } });
  await settle();
  const out = await h.runHook("agent.open.before", { request: openIn({ env: { OTHER: "1" } }) });
  assert.ok(out, "hook returned a request");
  assert.equal(out.env.OTHER, "1");
  assert.match(out.env.AGENT_VAULT_PROXY, /^http:\/\/x-agent-vault:agv_[^@]+@vault\.internal:17323$/);
  assert.equal(out.env.AGENT_VAULT_CA_FILE, "/etc/agent-vault/ca.pem");
  assert.equal(mock.sessions.length, 1);
  const s = nth(mock.sessions, 0);
  assert.deepEqual(s.services.sort(), ["test-a", "test-b"]);
  assert.equal(s.metadata.app, "paseo");
  assert.equal(s.metadata["paseo-host"], "testhost-1234");
  assert.equal(s.metadata["paseo-project"], "prj-a");
  assert.equal(s.metadata["paseo-project-name"], "Alpha");
  assert.equal(s.label, "paseo Alpha");
  assert.equal(tokenOf(out.env), s.token);

  const again = await h.runHook("agent.open.before", {
    request: openIn({ agentId: "agent-2", workspaceId: "ws-a2", env: { OTHER: "1" } }),
  });
  assert.deepEqual(variablesOf(again), variablesOf(out), "same session, same variables");
  const term = await h.runHook("terminal.create.before", {
    request: {
      workspaceId: "ws-a",
      cwd: "/projects/prj-a",
      source: "client",
      name: null,
      command: null,
      args: [],
      input: null,
      env: {},
    },
  });
  assert.equal(tokenOf(term.env), s.token);
  const cmd = await h.runHook("command.run.before", {
    request: {
      workspaceId: "ws-a",
      cwd: "/projects/prj-a",
      purpose: "setup",
      command: "true",
      env: { PASEO_BRANCH_NAME: "x" },
    },
  });
  assert.equal(cmd.env.PASEO_BRANCH_NAME, "x");
  assert.equal(mock.sessions.length, 1, "one session per project");

  const none = await h.runHook("agent.open.before", {
    request: openIn({ agentId: "agent-b", workspaceId: "ws-b" }),
  });
  assert.equal(sessionOf(none), undefined, "empty assignment: no session");
  await stop();
});

test("no workspace, history opens and untrusted workspaces get nothing", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle();
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId: null }) })), undefined);
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn({ purpose: "history" }) })), undefined);
  assert.equal(
    sessionOf(
      await h.runHook("command.run.before", {
        request: { workspaceId: null, cwd: "/", purpose: "teardown", command: "x", env: {} },
      }),
    ),
    undefined,
  );
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  await h.runHook("workspace.create.after", {
    workspace: {
      id: "ws-fork",
      projectId: "prj-a",
      cwd: "/",
      name: null,
      archivedAt: null,
      untrusted: true,
      metadata: {},
    },
  });
  assert.deepEqual(h.ops("workspace.setMetadata"), [
    { op: "workspace.setMetadata", id: "ws-fork", arg: { "agentbox.untrusted": true } },
  ]);
  assert.equal(
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) })),
    undefined,
  );
  assert.equal(mock.sessions.length, 0);
  await stop();
});

test("untrusted marker survives a plugin restart through workspace metadata", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle();
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha", { metadata: { [UNTRUSTED_KEY]: true } }));
  assert.equal(
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) })),
    undefined,
  );
  await stop();
});

test("dropped services are filtered and reported; conflicts are refused", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["gone", "test-b"], "prj-b": ["test-a", "test-a2"] } });
  await settle();
  const out = await h.runHook("agent.open.before", { request: openIn() });
  assert.deepEqual(nth(mock.sessions, 0).services, ["test-b"]);
  assert.ok(out.env.AGENT_VAULT_PROXY);
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual(status.dropped, ["gone"]);
  assert.deepEqual(status.usable, ["test-b"]);
  assert.ok(status.session.expiresAt);

  const conflicted = await h.runHook("agent.open.before", {
    request: openIn({ agentId: "b1", workspaceId: "ws-b" }),
  });
  assert.equal(sessionOf(conflicted), undefined, "start without services");
  const sb = await h.rpc("agentbox.status", { projectId: "prj-b" });
  assert.equal(sb.conflicts.length, 1);
  assert.match(sb.lastError.message, /both cover httpbin\.org:443/);
  assert.equal(mock.sessions.length, 1);
  await stop();
});

test("block mode refuses the launch with a clear message", async () => {
  const { h, stop } = start({ onFailure: "block", defaultServices: ["test-b"] });
  await settle();
  mock.failAll = 503;
  await assert.rejects(
    h.runHook("agent.open.before", { request: openIn() }),
    /^Error: Agentbox: Cannot read the service catalog/,
  );
  mock.failAll = null;
  await stop();
});

test("block mode refuses the launch with an error's code or class, never its message", async () => {
  class Failing extends InfisicalClient {
    override async createSession(): Promise<never> {
      throw new Error("open /home/someone/secret-token-x7: denied");
    }
  }
  const { h, stop } = start(
    { onFailure: "block", defaultServices: ["test-b"] },
    {
      createApi: (s: any) =>
        new Failing({
          baseUrl: s.infisicalUrl,
          projectId: s.projectId,
          readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
        }),
    },
  );
  await assert.rejects(h.runHook("agent.open.before", { request: openIn() }), (error: Error) => {
    assert.equal(error.message, "Agentbox: error (Error)");
    return true;
  });
  await stop();
});

/**
 * A client whose session requests wait until the test lets them through (`release`), so a test holds Infisical's
 * answer without a real delay: what it checks then depends on no machine's speed.
 */
function heldSessions() {
  const gates: Array<() => void> = [];
  let asked = 0;
  class Held extends InfisicalClient {
    override async createSession(input: Parameters<InfisicalClient["createSession"]>[0], signal?: AbortSignal) {
      asked++;
      await new Promise<void>((resolve) => gates.push(resolve));
      return super.createSession(input, signal);
    }
  }
  return {
    createApi: (s: any) =>
      new Held({
        baseUrl: s.infisicalUrl,
        projectId: s.projectId,
        readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
      }),
    asked: () => asked,
    /** Lets every session request held so far go on to Infisical. */
    release: () => gates.splice(0).forEach((go) => go()),
  };
}

test("slow Infisical: hook gives up after its budget, later starts reuse the late session", async () => {
  // The limit runs on the manual clock and Infisical's answer is held: the hook answers once the clock has passed its
  // budget, while the session request still waits.
  const { clock, advance } = manualClock();
  const held = heldSessions();
  const { h, stop } = start(
    { defaultServices: ["test-b"] },
    { hookBudgetMs: 300, time: clock, createApi: held.createApi },
  );
  let answered = false;
  const opening = h.runHook("agent.open.before", { request: openIn() }).finally(() => (answered = true));
  await until(() => held.asked() === 1, "the start asks for its session");
  advance(299);
  await settle();
  assert.equal(answered, false, "the start still runs within its budget");
  advance(1);
  await until(() => answered, "the start answers once its budget has passed");
  assert.equal(sessionOf(await opening), undefined);
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.match(status.lastError.message, /did not answer/);
  held.release();
  await until(() => mock.sessions.length === 1, "the late session is made");
  const out = await h.runHook("agent.open.before", { request: openIn() });
  assert.ok(sessionOf(out));
  assert.equal(mock.sessions.length, 1, "the late session was kept and reused");
  await stopOnManualClock(stop, advance);
});

test("concurrent starts in one project share one fetch", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle();
  mock.delays = { "/api/v1/agent-vault/sessions": 100 };
  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) => h.runHook("agent.open.before", { request: openIn({ agentId: `a${i}` }) })),
  );
  assert.equal(mock.sessions.length, 1);
  assert.ok(results.every((r) => r.env.AGENT_VAULT_PROXY === results[0].env.AGENT_VAULT_PROXY));
  await stop();
});

test("renewal after half the lifetime; old session stays until it expires", async () => {
  let now = Date.now();
  mock.now = () => now;
  const { h, stop } = start(
    { defaultServices: ["test-b"], sessionTtlHours: 24 },
    { time: wallAt(() => new Date(now)) },
  );
  await settle();
  const first = await h.runHook("agent.open.before", { request: openIn() });
  now += 11 * 3_600_000;
  const same = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  assert.deepEqual(variablesOf(same), variablesOf(first));
  now += 2 * 3_600_000;
  const stillOld = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.deepEqual(variablesOf(stillOld), variablesOf(first), "the valid session serves while the renewal runs");
  await settle(100);
  const renewed = await h.runHook("agent.open.before", { request: openIn({ agentId: "a4" }) });
  assert.notEqual(tokenOf(renewed.env), tokenOf(first.env));
  assert.equal(mock.sessions.length, 2);
  assert.equal(nth(mock.sessions, 0).revokedAt, null, "the older session is not revoked");
  let status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded, null);
  now += 12 * 3_600_000; // the first session has expired by now
  status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual(status.restartNeeded && status.restartNeeded.agents, 3);
  await stop();
});

/** Agent a1 reopened as by Paseo: the open hook, then its process `before` ends and one starts with the hook's answer. */
async function reopenA1(h: ReturnType<typeof start>["h"], before: Awaited<ReturnType<typeof agentProcess>>) {
  const opened = await h.runHook("agent.open.before", { request: openIn({ agentId: "a1", reason: "refresh" }) });
  await before.end();
  await agentProcess(opened);
  return opened;
}

test("taking a service out of the assignment revokes, flags restart, and the next start gets what is assigned", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["test-a"], "prj-b": ["test-b"] } });
  await settle();
  const process = await agentProcess(await h.runHook("agent.open.before", { request: openIn({ agentId: "a1" }) }));
  await h.runHook("terminal.create.before", {
    request: {
      workspaceId: "ws-a",
      cwd: "/projects/prj-a",
      source: "client",
      name: null,
      command: null,
      args: [],
      input: null,
      env: {},
    },
  });
  await h.runHook("agent.open.before", { request: openIn({ agentId: "b1", workspaceId: "ws-b" }) });
  assert.equal(mock.activeSessions().length, 2);

  h.setSettings({ assignments: { "prj-a": ["test-b"], "prj-b": ["test-b"] } });
  await settle(150);
  const sa = mock.sessions.find((s) => s.metadata["paseo-project"] === "prj-a")!;
  const sb = mock.sessions.find((s) => s.metadata["paseo-project"] === "prj-b")!;
  assert.ok(sa.revokedAt, "project A's session revoked");
  assert.equal(sb.revokedAt, null, "project B untouched");
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual(status.restartNeeded, {
    agents: 1,
    waiting: 1,
    terminals: 1,
    reason: "the assigned services changed",
  });

  const restart = await h.rpc("agentbox.restart", { projectId: "prj-a" });
  assert.deepEqual(restart, { reloaded: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["a1"]);
  // Paseo reruns the open hook on reload:
  const reopened = await reopenA1(h, process);
  const latest = nth(mock.sessions, -1);
  assert.deepEqual(latest.services, ["test-b"]);
  assert.equal(tokenOf(reopened.env), latest.token);
  const after = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(after.restartNeeded, null);
  await stop();
});

/**
 * Opens an agent and a terminal of prj-a, applies `change`, and gives the session both started with, once the panel
 * tells of the change. The project's turn for it may still come: a start after it waits for that.
 */
async function runningThrough(before: Record<string, unknown>, change: (h: ReturnType<typeof start>["h"]) => unknown) {
  const { h, stop } = start(before);
  await until(() => listed(mock), "the check for leftovers at start has read its list");
  const opened = await h.runHook("agent.open.before", { request: openIn({ agentId: "a1" }) });
  const process = await agentProcess(opened);
  // At work, so it doesn't change over by itself (S11) in a test that takes a while.
  h.agent("a1").running = true;
  await h.runHook("terminal.create.before", {
    request: {
      workspaceId: "ws-a",
      cwd: "/projects/prj-a",
      source: "client",
      name: null,
      command: null,
      args: [],
      input: null,
      env: {},
    },
  });
  await change(h);
  await until(async () => {
    const { behind, restartNeeded } = await h.rpc("agentbox.status", { projectId: "prj-a" });
    return behind !== null || restartNeeded !== null;
  }, "the panel tells of the change");
  const session = mock.sessions.find((s) => s.token === tokenOf(opened.env))!;
  return { h, stop, session, process };
}

test("S1-over: a service added to the assignment ends no running agent's access, and the next start gets it", async () => {
  const { h, stop, session, process } = await runningThrough({ assignments: { "prj-a": ["test-a"] } }, (h) =>
    h.setSettings({ assignments: { "prj-a": ["test-a", "test-b"] } }),
  );
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded, null, "nothing lost its access");
  assert.deepEqual(status.behind, { agents: 1, terminals: 1, services: ["test-b"] }, "what it gets once reopened");
  const next = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  const latest = nth(mock.sessions, -1);
  assert.deepEqual(latest.services.sort(), ["test-a", "test-b"]);
  assert.equal(tokenOf(next.env), latest.token, "a new start gets the added service at once");
  assert.equal(session.revokedAt, null, "the running agent keeps its session");

  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 0, failed: 0 });
  assert.deepEqual(h.reloaded, [], "an agent that has access is reopened only when that is asked for");
  const reopen = await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" });
  assert.deepEqual(reopen, { reloaded: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["a1"]);
  const reopened = await reopenA1(h, process);
  assert.equal(tokenOf(reopened.env), latest.token, "the session the other start got: no second one");
  const { behind } = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(behind, null, "the terminal alone: nothing here can reopen it");
  await stop();
});

test("S1-over: a whole bundle added whose service takes a host from another bundle's ends no running agent's access", async () => {
  // bundle-a sorts first, so its test-a gets the host test-a2 of bundle-b had.
  const { h, stop, session } = await runningThrough({ assignments: { "prj-a": ["bundle:bundle-b"] } }, (h) =>
    h.setSettings({ assignments: { "prj-a": ["bundle:bundle-b", "bundle:bundle-a"] } }),
  );
  assert.deepEqual(session.services.sort(), ["test-a2", "test-b"]);
  const next = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  const latest = nth(mock.sessions, -1);
  assert.deepEqual(latest.services.sort(), ["test-a", "test-b"]);
  assert.equal(tokenOf(next.env), latest.token, "a new start gets what the assignment reaches now");
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded, null);
  assert.equal(session.revokedAt, null, "bundle-b is still assigned whole: nothing was taken away");
  await stop();
});

test("S1-over: a service added to a bundle in Infisical ends no running agent's access, and a reopened agent gets it", async () => {
  const { h, stop, session, process } = await runningThrough(
    { assignments: { "prj-a": ["bundle:bundle-a", "bundle:bundle-b"] } },
    (h) => {
      // One on a host of its own, and one that takes the host of bundle-b's test-b.
      mock.services.push(
        { name: "test-c", hostPattern: "one.example", bundles: ["bundle-a"] },
        { name: "test-b0", hostPattern: "postman-echo.com", bundles: ["bundle-a"] },
      );
      return h.rpc("agentbox.catalog", { refresh: true });
    },
  );
  assert.deepEqual(session.services.sort(), ["test-a", "test-b"]);
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual(status.behind, { agents: 1, terminals: 1, services: ["test-b0", "test-c"] });
  await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" });
  await reopenA1(h, process);
  assert.deepEqual(nth(mock.sessions, -1).services.sort(), ["test-a", "test-b0", "test-c"]);
  assert.equal(session.revokedAt, null, "both bundles are still assigned whole");
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).behind, null);
  await stop();
});

/** The bundle of prj-a gains `names` in Infisical, and the plugin reads the list again. */
const gain = (h: ReturnType<typeof start>["h"], ...names: string[]) => {
  mock.services.push(...names.map((name) => ({ name, hostPattern: `${name}.example`, bundles: ["bundle-b"] })));
  return h.rpc("agentbox.catalog", { refresh: true });
};
const LOOSE = { name: "test-d", hostPattern: "d.example" };
const WHOLE_BUNDLE = { assignments: { "prj-a": ["bundle:bundle-b"] } };

/** After `change`, "Reopen Agents" fails with `why`, and every agent goes on with the session there is. */
async function keepsAccess(change: (h: ReturnType<typeof start>["h"]) => unknown, why: RegExp) {
  const { h, stop, session } = await runningThrough(WHOLE_BUNDLE, change);
  await assert.rejects(h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" }), why);
  assert.deepEqual(h.reloaded, [], "no agent is interrupted for a session that is not there");
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).behind?.agents, 1, "the row stays");
  const next = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  assert.equal(tokenOf(next.env), session.token, "the next start gets the session there is");
  await stop();
}

test("S1-over: no agent is reopened for added services while Infisical gives no session with them", () =>
  keepsAccess((h) => {
    mock.sessionError = "not now";
    return gain(h, "test-c");
  }, /not now/));

test("S1-over: no agent is reopened for added services that are more than a session holds", () =>
  keepsAccess(
    (h) => gain(h, ...Array.from({ length: 50 }, (_, i) => `more-${i}`)),
    /reaches 52 services; a session holds at most 50/,
  ));

/**
 * An agent of prj-a runs with test-a, test-b was assigned since, and test-d is assigned while Infisical makes the next
 * session. That one it still makes; it answers those after it with `error`, if given.
 */
async function assignedWhileFetched(error: string | null) {
  mock.services.push(LOOSE);
  const running = await runningThrough({ assignments: { "prj-a": ["test-a"] } }, (h) =>
    h.setSettings({ assignments: { "prj-a": ["test-a", "test-b"] } }),
  );
  mock.atSession = async () => {
    mock.atSession = () => {
      mock.sessionError = error;
      return Promise.resolve();
    };
    await running.h.setSettings({ assignments: { "prj-a": ["test-a", "test-b", "test-d"] } });
    await until(async () => {
      const { behind } = await running.h.rpc("agentbox.status", { projectId: "prj-a" });
      return behind?.services.includes("test-d") === true;
    }, "the plugin knows of the change");
  };
  return running;
}

test("S1-over: a service assigned while Reopen Agents fetches a session is in the one the agents get", async () => {
  const { h, stop, process } = await assignedWhileFetched(null);
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" }), {
    reloaded: 1,
    failed: 0,
  });
  const latest = nth(mock.sessions, -1);
  assert.deepEqual(latest.services.sort(), ["test-a", "test-b", "test-d"], "fetched before the agent is reopened");
  assert.equal(tokenOf((await reopenA1(h, process)).env), latest.token);
  await stop();
});

test("S1-over: no agent is reopened while Infisical gives no session with a service assigned meanwhile", async () => {
  const { h, stop, session } = await assignedWhileFetched("not now");
  await assert.rejects(h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" }), /not now/);
  assert.deepEqual(h.reloaded, [], "no agent gives up its access for a session that is not there");
  assert.equal(session.revokedAt, null);
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).behind?.agents, 1, "the row stays");
  await stop();
});

test("S1-over: Reopen Agents asks for no other session once no agent lacks a service any more", async () => {
  const { h, stop, session } = await runningThrough({ assignments: { "prj-a": ["test-a"] } }, (h) =>
    h.setSettings({ assignments: { "prj-a": ["test-a", "test-b"] } }),
  );
  mock.atSession = async () => {
    mock.atSession = null;
    h.setSettings({ assignments: { "prj-a": ["test-a"] } });
    const status = () => h.rpc("agentbox.status", { projectId: "prj-a" });
    await until(async () => (await status()).behind === null, "the plugin knows that the service was taken back");
  };
  const asked = () => mock.calls.filter((c) => c.method === "POST" && /\/sessions$/.test(c.path)).length;
  const before = asked();
  assert.deepEqual(await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" }), {
    reloaded: 0,
    failed: 0,
  });
  assert.equal(asked(), before + 1);
  assert.equal(session.revokedAt, null);
  await stop();
});

test("S1-over: once a start got the services of a change, one a bundle gains later holds up no start", async () => {
  mock.services.push(LOOSE);
  const { h, stop } = await runningThrough(WHOLE_BUNDLE, (h) =>
    h.setSettings({ assignments: { "prj-a": ["bundle:bundle-b", "test-d"] } }),
  );
  const next = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" });
  // The same services, written otherwise.
  h.setSettings({ assignments: { "prj-a": ["bundle:bundle-b", "test-b", "test-d"] } });
  await gain(h, "test-c");
  mock.sessionError = "not now";
  const later = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.equal(tokenOf(later.env), tokenOf(next.env), "it goes on with the session there is");
  await stop();
});

test("S1-over: a service that leaves a bundle and comes back after a start got a change's services holds up no start", async () => {
  const { h, stop } = await runningThrough({ assignments: { "prj-a": ["test-b"] } }, (h) =>
    h.setSettings(WHOLE_BUNDLE),
  );
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  const all = mock.services;
  mock.services = all.filter((s) => s.name !== "test-a2");
  await h.rpc("agentbox.catalog", { refresh: true });
  const without = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.deepEqual(nth(mock.sessions, -1).services, ["test-b"]);
  mock.services = all;
  await h.rpc("agentbox.catalog", { refresh: true });
  mock.sessionError = "not now";
  const later = await h.runHook("agent.open.before", { request: openIn({ agentId: "a4" }) });
  assert.equal(tokenOf(later.env), tokenOf(without.env), "it goes on with the session there is");
  await stop();
});

test("S2-latest: a renewal under way while agents are reopened for a bundle's new service does not stand in for theirs", async () => {
  let now = Date.now();
  mock.now = () => now;
  const { h, stop } = start({ ...WHOLE_BUNDLE, sessionTtlHours: 2 }, { time: wallAt(() => new Date(now)) });
  await until(() => listed(mock), "the check for leftovers at start has read its list");
  const process = await agentProcess(await h.runHook("agent.open.before", { request: openIn({ agentId: "a1" }) }));
  now += 61 * 60_000;
  mock.delays = { "/api/v1/agent-vault/sessions": 150 };
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a1", reason: "refresh" }) });
  await sessionAsked(2);
  await gain(h, "test-c");
  await h.rpc("agentbox.restart", { projectId: "prj-a", which: "behind" });
  assert.deepEqual(h.reloaded, ["a1"]);
  await reopenA1(h, process);
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).behind, null, "a1 has test-c now");
  await stop();
});

test("the panel's row for added services names only what an agent lacks", async () => {
  mock.services.push(LOOSE);
  const { h, stop, process } = await runningThrough({ assignments: { "prj-a": ["test-a"] } }, (h) =>
    h.setSettings({ assignments: { "prj-a": ["test-a", "test-b"] } }),
  );
  await reopenA1(h, process);
  h.setSettings({ assignments: { "prj-a": ["test-a", "test-b", "test-d"] } });
  const behind = async () => (await h.rpc("agentbox.status", { projectId: "prj-a" })).behind;
  await until(async () => (await behind()) !== null, "the panel tells of the change");
  assert.deepEqual(await behind(), { agents: 1, terminals: 1, services: ["test-d"] });
  await stop();
});

test("S7: a single service picked for the host of a bundle's service ends the sessions that hold that one", async () => {
  const { h, stop, session } = await runningThrough({ assignments: { "prj-a": ["bundle:bundle-b"] } }, (h) =>
    h.setSettings({ assignments: { "prj-a": ["bundle:bundle-b", "test-a"] } }),
  );
  await until(() => session.revokedAt !== null, "test-a was put in the place of test-a2");
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded?.agents, 1);
  await stop();
});

test("default services apply to projects without an entry; changing defaults revokes them", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"], assignments: { "prj-b": ["test-b"] } });
  await settle();
  await h.runHook("agent.open.before", { request: openIn() });
  await h.runHook("agent.open.before", { request: openIn({ agentId: "b", workspaceId: "ws-b" }) });
  h.setSettings({ defaultServices: ["test-a"] });
  await settle(150);
  assert.ok(mock.sessions.find((s) => s.metadata["paseo-project"] === "prj-a")!.revokedAt);
  assert.equal(mock.sessions.find((s) => s.metadata["paseo-project"] === "prj-b")!.revokedAt, null);
  await stop();
});

test("revoke button, stop and leftover cleanup", async () => {
  // A session left by an earlier, hard-killed run of this host, and one from another host.
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  await client.createSession({
    services: ["test-b"],
    ttl: "24h",
    label: "old",
    metadata: { app: "paseo", "paseo-host": "testhost-1234" },
  });
  await client.createSession({
    services: ["test-b"],
    ttl: "24h",
    label: "other",
    metadata: { app: "paseo", "paseo-host": "otherhost" },
  });
  const { h, stop, logs } = start({ defaultServices: ["test-b"] });
  await settle(200);
  assert.ok(nth(mock.sessions, 0).revokedAt, "own leftover revoked");
  assert.equal(nth(mock.sessions, 1).revokedAt, null, "other host's session kept");
  assert.ok(logs.some((l) => /left over/.test(l)));

  await h.runHook("agent.open.before", { request: openIn() });
  const r = await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  assert.deepEqual(r, { revoked: 1, failed: 0 });
  assert.ok(nth(mock.sessions, 2).revokedAt);
  await h.runHook("agent.open.before", { request: openIn({ agentId: "x" }) });
  await h.runHook("agent.open.before", { request: openIn({ agentId: "y", workspaceId: "ws-b" }) });
  assert.equal(mock.activeSessions().length, 3);
  await stop();
  assert.equal(mock.activeSessions().length, 1, "only the other host's session is left");
  assert.equal(h.hookCount("agent.open.before"), 0);
});

test("changing the connection revokes everything with the old one", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle();
  await h.runHook("agent.open.before", { request: openIn() });
  h.setSettings({ projectId: "11111111-0000-4000-8000-000000000000" });
  await settle(150);
  assert.ok(nth(mock.sessions, 0).revokedAt);
  await stop();
});

test("unconfigured plugin stays out of the way", async () => {
  const { h, stop } = start({ projectId: "", defaultServices: ["test-b"] });
  await settle();
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  const cat = await h.rpc("agentbox.catalog", {});
  assert.ok(cat.configProblems.some((p: string) => /project ID/.test(p)));
  await stop();
});

test("the service list names the settings it was read with, those of the connection as it is now", async () => {
  const { h, stop } = start();
  const readWith = async () => ((await h.rpc("agentbox.catalog", {})).readWith ?? {}) as Record<string, unknown>;
  await until(async () => (await readWith()).projectId === PROJECT_ID, "the list is read with the saved settings");
  assert.equal((await readWith()).infisicalUrl, mock.url);
  const other = "11111111-0000-4000-8000-000000000000";
  h.setSettings({ projectId: other });
  await until(async () => (await readWith()).projectId === other, "the list is read with those saved since");
  await stop();
});

test("catalog rpc lists only http, mcp and ssh services", async () => {
  mock.services.push(
    { name: "db", type: "postgres", hostPattern: "" },
    { name: "tools", type: "mcp", hostPattern: "mcp.example" },
    { name: "shell", type: "ssh", hostPattern: "" },
  );
  const { h, stop } = start();
  await settle();
  const cat = await h.rpc("agentbox.catalog", { refresh: true });
  assert.deepEqual(
    cat.services.map((s: { name: string }) => s.name),
    ["shell", "test-a", "test-a2", "test-b", "tools"],
  );
  assert.equal(cat.error, null);
  assert.deepEqual(cat.configProblems, []);
  assert.equal(cat.hostId, "testhost-1234");
  await stop();
});

test("Check Again never passes the list from before off as new: it waits for its own read past the 10 s of a tab's read, and says so when that gets no answer", async () => {
  const { clock, advance } = manualClock();
  const gates: Array<() => void> = [];
  const revokes: Array<() => void> = [];
  let holdRevokes = false;
  let failing = false;
  class Held extends InfisicalClient {
    override async listServices(signal?: AbortSignal) {
      await new Promise<void>((resolve) => gates.push(resolve));
      if (failing) throw new Error("no answer");
      return super.listServices(signal);
    }
    override async revokeSession(id: string, signal?: AbortSignal) {
      if (holdRevokes) await new Promise<void>((resolve) => revokes.push(resolve));
      return super.revokeSession(id, signal);
    }
  }
  const { h, stop } = start(
    { defaultServices: ["test-new"] },
    {
      time: clock,
      createApi: (s: any) =>
        new Held({
          baseUrl: s.infisicalUrl,
          projectId: s.projectId,
          readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
        }),
    },
  );
  /** Check Again, or a tab's own read, whose read (the `nth`) Infisical does not answer for `ms`. */
  const heldFor = async (nth: number, ms: number, input: { refresh?: boolean } = { refresh: true }) => {
    const asked = h.rpc("agentbox.catalog", input);
    asked.catch(() => undefined);
    await until(() => gates.length === nth, "Infisical is asked");
    advance(ms);
    return { asked };
  };
  const first = await heldFor(1, 0);
  gates[0]!();
  await first.asked;
  mock.services = [{ name: "test-new", hostPattern: "new.example" }];
  const late = await heldFor(2, 11_000);
  gates[1]!();
  const answer = await late.asked;
  assert.deepEqual([answer.services.map((s: { name: string }) => s.name), answer.error], [["test-new"], null]);
  const unanswered = await (await heldFor(3, 20_000)).asked;
  assert.deepEqual(
    [unanswered.services.map((s: { name: string }) => s.name), unanswered.error, unanswered.failure],
    [["test-new"], "Infisical did not answer in time", { kind: "unreachable", status: null }],
  );
  assert.deepEqual(
    [answer.waiting, unanswered.waiting],
    [false, true],
    "the app asks again on its own until it is known",
  );
  /** Lets the read under way end with `more` further services, and waits until the app is told of them. */
  const ends = async (nth: number, more: number) => {
    mock.services = [
      mock.services[0]!,
      ...Array.from({ length: more }, (_, i) => ({ name: `more-${i}`, hostPattern: "m.example" })),
    ];
    gates[nth - 1]!();
    await until(async () => (await h.rpc("agentbox.catalog", {})).services.length === 1 + more, "the list is there");
  };
  await ends(3, 1);

  // A tab's own read of a list older than a minute: it gets the one from before, and that a newer one is still awaited.
  advance(61_000);
  const kept = await (await heldFor(4, 10_000, {})).asked;
  assert.deepEqual([kept.services.length, kept.error, kept.waiting], [2, null, true]);
  await ends(4, 2);
  assert.equal((await h.rpc("agentbox.catalog", {})).waiting, false);

  // Check Again behind a tab's own read: that one's list is there soon, and still the press's own is awaited.
  advance(61_000);
  await (
    await heldFor(5, 10_000, {})
  ).asked;
  const press = h.rpc("agentbox.catalog", { refresh: true });
  gates[4]!();
  await until(() => gates.length === 6, "the press's own read begins");
  advance(20_000);
  assert.equal((await press).error, "Infisical did not answer in time");
  const beside = await h.rpc("agentbox.catalog", {});
  assert.deepEqual([beside.error, beside.waiting], [null, true]);
  failing = true;
  gates[5]!();
  await until(async () => (await h.rpc("agentbox.catalog", {})).error !== null, "the press's read failed");
  assert.equal((await h.rpc("agentbox.catalog", {})).waiting, false);

  // The error of the last read stands until the next one, which takes long, is through.
  advance(61_000);
  const again = await (await heldFor(7, 10_000, {})).asked;
  assert.ok(again.error !== null && again.waiting, JSON.stringify(again));
  // It fails right after that answer: the app, which asks once more 3 seconds later, is told so, and no new read begins
  // for that, which would last as long and have the app ask for good.
  gates[6]!();
  await until(async () => !(await h.rpc("agentbox.catalog", {})).waiting, "the press's read failed");
  advance(3_000);
  const failed = await h.rpc("agentbox.catalog", {});
  assert.deepEqual([failed.error !== null, failed.waiting, gates.length], [true, false, 7]);
  advance(3_000);
  failing = false;
  void h.rpc("agentbox.catalog", {}).catch(() => undefined);
  await until(() => gates.length === 8, "a tab opened later has it read again");
  await ends(8, 1);
  const known = await h.rpc("agentbox.catalog", {});
  assert.deepEqual([known.error, known.waiting], [null, false]);

  // A changed connection whose old sessions are still being revoked: the old one's list is not the new one's either.
  assert.ok(sessionOf(await h.runHook("agent.open.before", { request: openIn() })));
  holdRevokes = true;
  h.setSettings({ projectId: "another-project" });
  await until(() => revokes.length === 1, "the old session is revoked");
  const changing = h.rpc("agentbox.catalog", { refresh: true });
  await new Promise((resolve) => setImmediate(resolve));
  advance(20_000);
  const overdue = await changing;
  assert.deepEqual([overdue.error, overdue.waiting], ["Infisical did not answer in time", true]);
  assert.equal((await h.rpc("agentbox.catalog", {})).waiting, true, "until the change is over");
  holdRevokes = false;
  revokes.forEach((go) => go());
  await stopOnManualClock(stop, advance);
});

test("a refresh that waited for a connection replaced meanwhile lays no error on the list the new one has read", async () => {
  let made = 0;
  let failFirst: ((error: Error) => void) | null = null;
  class FirstHeld extends InfisicalClient {
    private readonly first = ++made === 1;
    override async listServices(signal?: AbortSignal) {
      if (this.first) await new Promise<void>((_resolve, reject) => (failFirst = reject));
      return super.listServices(signal);
    }
  }
  const { h, stop } = start(
    { projectId: "another-project" },
    {
      createApi: (s: any) =>
        new FirstHeld({
          baseUrl: s.infisicalUrl,
          projectId: s.projectId,
          readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
        }),
    },
  );
  const asked = h.rpc("agentbox.catalog", { refresh: true });
  await until(() => failFirst !== null, "the first connection is asked");
  h.setSettings({ projectId: PROJECT_ID });
  await until(() => made === 2, "the connection is replaced");
  await until(async () => (await h.rpc("agentbox.catalog", {})).fetchedAt !== null, "the new connection's list");
  failFirst!(new Error("no answer"));
  const answer = await asked;
  assert.ok(answer.fetchedAt !== null);
  assert.deepEqual([answer.error, answer.failure], [null, null]);
  await stop();
});

test("no token in logs, status or settings", async () => {
  const { h, stop, logs } = start({ defaultServices: ["test-b"] });
  await settle();
  await h.runHook("agent.open.before", { request: openIn() });
  mock.failAll = 500;
  await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-b" }) });
  mock.failAll = null;
  const token = nth(mock.sessions, 0).token;
  const status = JSON.stringify(await h.rpc("agentbox.status", { projectId: "prj-a" }));
  const catalog = JSON.stringify(await h.rpc("agentbox.catalog", {}));
  for (const text of [logs.join("\n"), status, catalog, JSON.stringify(h.settings())]) {
    assert.ok(!text.includes(token), "token leaked");
    assert.ok(!text.includes(CLIENT_SECRET), "client secret leaked");
  }
  await stop();
});

test("a workspace ID with a line break in it gives one log line, not two", async () => {
  const { h, stop, logs } = start({ defaultServices: ["test-b"] });
  await until(() => listed(mock), "the check for leftovers at start has read its list");
  await h.runHook("agent.open.before", {
    request: openIn({ workspaceId: "ws-x\n[agentbox] fake\r\u2028line" }),
  });
  await stop();
  const lines = logs.join("\n").split(/\r\n|[\n\r\u2028\u2029]/);
  assert.ok(
    logs.some((entry) => entry.includes("ws-x [agentbox] fake line")),
    JSON.stringify(logs),
  );
  assert.equal(lines.length, logs.length, JSON.stringify(logs));
  assert.ok(!lines.some((line) => line.startsWith("[agentbox] fake")), JSON.stringify(logs));
});

test("LG2: the log sink puts a message handed on whole on one line and cuts it to LOG_LINE_MAX", () => {
  const lines: string[] = [];
  const log = logSink((line) => lines.push(line));
  // The sink holds even for a text no builder made (as a cast could hand it), so the cast here.
  const unbuilt = (text: string) => text as LogText;
  log(unbuilt("a\n[agentbox] fake\r b"));
  log(unbuilt("x".repeat(LOG_LINE_MAX + 500)));
  assert.deepEqual(lines, ["a [agentbox] fake b", `${"x".repeat(LOG_LINE_MAX)}...`]);
  const printed = testMock.method(console, "log", () => {});
  try {
    logSink(undefined)(unbuilt("c\n[agentbox] fake"));
  } finally {
    printed.mock.restore();
  }
  assert.deepEqual(
    printed.mock.calls.map((call) => call.arguments),
    [["[agentbox] c [agentbox] fake"]],
  );
});

/** The log lines of a launch for which Infisical leaves `count` long-named services out of the session. */
async function leftOutLogs(count: number): Promise<{ names: string[]; line: string }> {
  const names = Array.from({ length: count }, (_, i) => `service-with-a-long-name-${String(i).padStart(2, "0")}`);
  mock.services.push(
    ...names.map((name, i) => ({ name, hostPattern: `host-${i}.example.com`, bundles: ["bundle-c"] })),
  );
  class Short extends InfisicalClient {
    override async createSession(input: Parameters<InfisicalClient["createSession"]>[0], signal?: AbortSignal) {
      const created = await super.createSession(input, signal);
      return { ...created, services: created.services.filter((n) => !names.includes(n)) };
    }
  }
  const { h, stop, logs } = start(
    { assignments: { "prj-a": ["test-b", ...names] } },
    {
      createApi: (s: any) =>
        new Short({
          baseUrl: s.infisicalUrl,
          projectId: s.projectId,
          readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
        }),
    },
  );
  await until(() => listed(mock), "the check for leftovers at start has read its list");
  await h.runHook("agent.open.before", { request: openIn() });
  await stop();
  const line = logs.find((l) => l.includes("left services out of the session"));
  assert.ok(line, JSON.stringify(logs));
  return { names, line };
}

test("LG2: the log line names every service Infisical left out of a session", async () => {
  // More than LOG_PART_MAX characters of names, within the line's cap.
  const { names, line } = await leftOutLogs(25);
  assert.ok(names.join(", ").length > LOG_PART_MAX, line);
  for (const name of names) assert.ok(line.includes(name), `${name} in ${line}`);
  assert.ok(line.includes("project prj-a"), line);
});

test("LG2: the line of services Infisical left out names the project when the list runs past the line's cap", async () => {
  const { names, line } = await leftOutLogs(49);
  assert.ok(names.join(", ").length > LOG_LINE_MAX, line);
  assert.ok(line.includes("project prj-a"), line);
});

test("LG2: a session Infisical refused keeps its whole error text in the status, and its log line names the error's class", async () => {
  mock.sessionError = Array.from({ length: 60 }, (_, i) => `reason-${String(i).padStart(3, "0")}`).join(" ");
  const { h, stop, logs } = start({ defaultServices: ["test-b"] });
  await until(() => listed(mock), "the check for leftovers at start has read its list");
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  await stop();
  const message: string = status.lastError.message;
  assert.ok(message.length > 400, message);
  // A log line names an error by its code or class, never its message (server/log-text.ts).
  assert.ok(logs.includes("no session for workspace ws-a: error (VaultUnavailableError)"), JSON.stringify(logs));
});

test("a hook right after start waits for the settings instead of skipping the session", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  const out = await h.runHook("agent.open.before", { request: openIn({ reason: "refresh" }) });
  assert.ok(out && out.env.AGENT_VAULT_PROXY, "env set on the first call");
  await stop();
});

test("review: a session fetched while leftovers are listed is not revoked", async () => {
  mock.delays = { "/api/v1/agent-vault/sessions": 150 };
  const { h, stop } = start({ defaultServices: ["test-b"] });
  // The list (GET) and the create (POST) share the delayed prefix; the hook runs during the list.
  const out = await h.runHook("agent.open.before", { request: openIn() });
  await settle(400);
  const ours = mock.sessions.find((s) => out.env.AGENT_VAULT_PROXY.includes(encodeURIComponent(s.token)))!;
  assert.equal(ours.revokedAt, null);
  await stop();
});

test("review: renewal does not hold up a launch while the current session is valid", async () => {
  // The wall clock moves by hand and the renewal's request is held: the launch must answer while it still waits.
  let now = Date.now();
  mock.now = () => now;
  const manual = manualClock();
  const time = { ...manual.clock, wall: () => new Date(now) };
  const held = heldSessions();
  const { h, stop } = start({ defaultServices: ["test-b"] }, { time, hookBudgetMs: 300, createApi: held.createApi });
  const firstOpen = h.runHook("agent.open.before", { request: openIn() });
  await until(() => held.asked() === 1, "the first start asks for its session");
  held.release();
  const first = await firstOpen;
  now += 13 * 3_600_000;
  let answered = false;
  const secondOpen = h
    .runHook("agent.open.before", { request: openIn({ agentId: "a2" }) })
    .finally(() => (answered = true));
  await until(() => held.asked() === 2, "the renewal asks for its session");
  await until(() => answered, "the launch answers while the renewal waits");
  assert.deepEqual(variablesOf(await secondOpen), variablesOf(first), "with the current session");
  held.release();
  await until(() => mock.sessions.length === 2, "the renewed session is made");
  const third = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.notEqual(third.env.AGENT_VAULT_PROXY, first.env.AGENT_VAULT_PROXY, "the renewed session is used next");
  await stopOnManualClock(stop, manual.advance);
});

test("review: a missing proxy URL does not block projects without services", async () => {
  const { h, stop } = start({ proxyUrl: "", onFailure: "block", assignments: { "prj-b": ["test-b"] } });
  await settle();
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  await assert.rejects(h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-b" }) }), /proxy URL/);
  await stop();
});

test("review: a service granted again joins the next session", async () => {
  const { h, stop } = start({ defaultServices: ["test-b", "test-c"] });
  await settle();
  const first = await h.runHook("agent.open.before", { request: openIn() });
  assert.deepEqual(nth(mock.sessions, 0).services, ["test-b"]);
  mock.services.push({ name: "test-c", hostPattern: "example.org" });
  await h.rpc("agentbox.catalog", { refresh: true });
  const second = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  assert.deepEqual(variablesOf(second), variablesOf(first), "the current session serves this launch");
  await settle(100);
  const third = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.notDeepEqual(variablesOf(third), variablesOf(first));
  assert.deepEqual(nth(mock.sessions, 1).services.sort(), ["test-b", "test-c"]);
  await stop();
});

test("review: project names are cleaned before they reach Infisical", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  h.workspaces.set("ws-emoji", workspace("ws-emoji", "prj-e", "👩‍💻\tTools "));
  await settle();
  await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-emoji", cwd: "/projects/prj-e" }) });
  const s = nth(mock.sessions, 0);
  assert.equal(s.metadata["paseo-project-name"], "👩 💻 Tools");
  assert.equal(s.label, "paseo 👩 💻 Tools");
  await stop();
});

test("review: Git goes through the proxy only for hosts in the session", async () => {
  const { h, stop } = start({
    gitUrls: ["https://httpbin.org/", "https://postman-echo.com/org/"],
    assignments: { "prj-a": ["test-a"], "prj-b": ["test-b"] },
  });
  await settle();
  const a = await h.runHook("agent.open.before", { request: openIn() });
  assert.equal(a.env.GIT_CONFIG_COUNT, "3");
  assert.equal(a.env.GIT_CONFIG_KEY_0, "http.https://httpbin.org/.proxy");
  const b = await h.runHook("agent.open.before", { request: openIn({ agentId: "b", workspaceId: "ws-b" }) });
  assert.equal(b.env.GIT_CONFIG_KEY_0, "http.https://postman-echo.com/org/.proxy");
  await stop();
});

test("S16: a start gets connect's variables only when its session holds an SSH service", async () => {
  mock.services.push({ name: "shell", type: "ssh", hostPattern: "" });
  const { h, stop } = start({
    proxyUrl: "https://vault.example.com:17324",
    sshProxy: "192.0.2.10:17323",
    caFile: "/etc/box/ca.pem",
    assignments: { "prj-a": ["shell"], "prj-b": ["test-b"] },
  });
  await until(async () => (await h.rpc("agentbox.catalog", {})).fetchedAt !== null, "the services are read");
  const a = await h.runHook("agent.open.before", { request: openIn() });
  assert.deepEqual(nth(mock.sessions, 0).services, ["shell"]);
  assert.equal(a.env.AGENTBOX_SERVICES, "shell (SSH)");
  assert.equal(a.env.INFISICAL_AGENT_VAULT_PROXY_ADDRESS, "192.0.2.10:17323");
  assert.equal(a.env.INFISICAL_AGENT_VAULT_CA_FILE, "/etc/box/ca.pem");
  assert.equal(a.env.INFISICAL_DOMAIN, mock.url);
  assert.ok(a.env.AGENT_VAULT_PROXY.includes(`:${a.env.INFISICAL_AGENT_VAULT_SESSION_TOKEN}@`), "the session's token");
  const b = await h.runHook("agent.open.before", {
    request: openIn({ agentId: "b", workspaceId: "ws-b", env: { ...a.env } }),
  });
  assert.equal(b.env.AGENTBOX_SERVICES, "test-b");
  assert.deepEqual(
    Object.keys(b.env).filter((name) => /^INFISICAL_(DOMAIN|AGENT_VAULT_(SESSION|PROXY|CA))/.test(name)),
    [],
  );
  await stop();
});

test("review: an untrusted workspace can be allowed from the panel", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle();
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  await h.runHook("workspace.create.after", {
    workspace: {
      id: "ws-fork",
      projectId: "prj-a",
      cwd: "/",
      name: null,
      archivedAt: null,
      untrusted: true,
      metadata: {},
    },
  });
  assert.equal(
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) })),
    undefined,
  );
  await h.rpc("agentbox.trust", { workspaceId: "ws-fork" });
  assert.deepEqual(nth(h.ops("workspace.setMetadata"), -1).arg, { [UNTRUSTED_KEY]: null });
  const out = await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) });
  assert.ok(out.env.AGENT_VAULT_PROXY);
  await stop();
});

test("review: revoke count covers only the project's own sessions", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["test-b"], "prj-b": ["test-b"] } });
  await settle();
  await h.runHook("agent.open.before", { request: openIn() });
  await h.runHook("agent.open.before", { request: openIn({ agentId: "b", workspaceId: "ws-b" }) });
  mock.failAll = 500;
  const failed = await h.rpc("agentbox.revoke", { projectId: "prj-b" });
  assert.deepEqual(failed, { revoked: 0, failed: 1 });
  mock.failAll = null;
  const ok = await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  assert.deepEqual(ok, { revoked: 1, failed: 0 });
  await stop();
});

/** `start` with an Infisical client whose revocations `answer` decides; `asked` holds the session ID of each request. */
function startRevoking(
  answer: (id: string, real: () => Promise<void>, nthAsk: number) => Promise<void>,
  settings: Record<string, unknown>,
  extra: PluginDeps = {},
) {
  const asked: string[] = [];
  const count = (id: string) => asked.filter((x) => x === id).length;
  const started = start(settings, {
    createApi: (s) =>
      mockClient(s, (real) => ({
        revokeSession: (id, signal) => {
          asked.push(id);
          return answer(id, () => real.revokeSession(id, signal), count(id));
        },
      })),
    ...extra,
  });
  return { ...started, asked, count };
}

/** A promise the test resolves by hand. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

const sessionIdOf = (projectId: string) =>
  mock.sessions.find((s) => s.metadata["paseo-project"] === projectId)?.id ?? assert.fail(`no session of ${projectId}`);

test("a change for 10 projects asks Infisical to revoke each session once", async () => {
  const { open, opened } = gate();
  const { h, stop, asked } = startRevoking((_id, real) => opened.then(real), { defaultServices: ["test-b"] });
  for (let i = 0; i < 10; i++) {
    h.workspaces.set(`ws-${i}`, workspace(`ws-${i}`, `prj-${i}`, `Project ${i}`));
    const request = openIn({ agentId: `agent-${i}`, workspaceId: `ws-${i}`, cwd: `/projects/prj-${i}` });
    await h.runHook("agent.open.before", { request });
  }
  const ids = mock.activeSessions().map((s) => s.id);
  assert.equal(ids.length, 10);
  h.setSettings({ defaultServices: ["test-a"] });
  await until(() => new Set(asked).size === 10, "every session's revocation was asked for");
  open();
  await until(() => mock.activeSessions().length === 0, "every session was revoked");
  // Before the stop, which asks for itself where an answer has not been read yet.
  assert.deepEqual([...asked].sort(), [...ids].sort(), "one request per session");
  await stop();
});

test("a panel revoke waits for the project's revocation under way instead of asking again", async () => {
  const { open, opened } = gate();
  const { h, stop, asked } = startRevoking((_id, real) => opened.then(real), { assignments: { "prj-a": ["test-b"] } });
  await h.runHook("agent.open.before", { request: openIn() });
  const id = sessionIdOf("prj-a");
  h.setSettings({ assignments: { "prj-a": ["test-a"] } });
  await until(() => asked.length === 1, "the change asked to revoke the session");
  let answered = false;
  const revoke = h.rpc("agentbox.revoke", { projectId: "prj-a" }).finally(() => (answered = true));
  // A round trip through the plugin: a revoke that did not wait would have answered by then.
  await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(answered, false, "the revoke waits for the revocation under way");
  open();
  assert.deepEqual(await revoke, { revoked: 0, failed: 0 }, "only what this revoke ended is counted");
  assert.equal(mock.activeSessions().length, 0, "revoked by the time the revoke answers");
  await stop();
  assert.deepEqual(asked, [id]);
});

test("a failed revocation is tried again by the regular run, which asks nothing for one under way", async () => {
  const { open, opened } = gate();
  const { h, stop, count } = startRevoking(
    (id, real, nthAsk) => {
      if (id === sessionIdOf("prj-b")) return opened.then(real);
      return nthAsk < 4 ? Promise.reject(noAnswer()) : real();
    },
    { assignments: { "prj-a": ["test-b"], "prj-b": ["test-b"] } },
    { pruneIntervalMs: 20 },
  );
  await h.runHook("agent.open.before", { request: openIn() });
  await h.runHook("agent.open.before", { request: openIn({ agentId: "b", workspaceId: "ws-b" }) });
  const held = h.rpc("agentbox.revoke", { projectId: "prj-b" });
  await until(() => count(sessionIdOf("prj-b")) === 1, "the revocation of project B is under way");
  assert.deepEqual(await h.rpc("agentbox.revoke", { projectId: "prj-a" }), { revoked: 0, failed: 1 });
  await until(() => mock.activeSessions().length === 1, "the regular run revoked project A's session");
  assert.equal(count(sessionIdOf("prj-a")), 4, "tried until it worked");
  assert.equal(count(sessionIdOf("prj-b")), 1, "no second request for the one under way");
  open();
  assert.deepEqual(await held, { revoked: 1, failed: 0 });
  await stop();
});

test("a connection change asks for itself instead of taking over an earlier revocation that hangs", async () => {
  const { h, stop, count } = startRevoking(
    (_id, real, nthAsk) => (nthAsk === 1 ? new Promise<void>(() => undefined) : real()),
    { assignments: { "prj-a": ["test-b"] } },
  );
  await h.runHook("agent.open.before", { request: openIn() });
  h.setSettings({ assignments: { "prj-a": ["test-a"] } });
  await until(() => count(sessionIdOf("prj-a")) === 1, "the assignment change's revocation hangs");
  h.setSettings({ projectId: "11111111-2222-3333-4444-555555555555" });
  await until(() => mock.activeSessions().length === 0, "the connection change revoked the session");
  await stop();
});

test("a stop does not wait for an earlier revocation that hangs and still revokes everything", async () => {
  const { h, stop, count } = startRevoking(
    (id, real, nthAsk) => (id === sessionIdOf("prj-a") && nthAsk === 1 ? new Promise<void>(() => undefined) : real()),
    { assignments: { "prj-a": ["test-b"], "prj-b": ["test-b"] } },
  );
  await h.runHook("agent.open.before", { request: openIn() });
  await h.runHook("agent.open.before", { request: openIn({ agentId: "b", workspaceId: "ws-b" }) });
  void h.rpc("agentbox.revoke", { projectId: "prj-a" }).catch(() => undefined);
  await until(() => count(sessionIdOf("prj-a")) === 1, "the first revocation hangs");
  await stop();
  assert.equal(mock.activeSessions().length, 0, "both sessions were revoked at the stop");
});

test("bundles: a whole bundle gets its services and follows the bundle", async () => {
  const { h, stop } = start({ assignments: { "prj-b": ["bundle:bundle-b"] } });
  const open = async () => (await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-b" }) })).env;
  await open();
  assert.deepEqual(nth(mock.activeSessions(), 0).services.sort(), ["test-a2", "test-b"]);

  // The bundle gains a service in Infisical: the next start after a catalog read gets it.
  mock.services.push({ name: "test-c", hostPattern: "example.org", bundles: ["bundle-b"] });
  await h.rpc("agentbox.catalog", { refresh: true });
  await open();
  await settle(100);
  const env = await open();
  const token = tokenOf(env);
  const session = mock.sessions.find((s) => s.token === token)!;
  assert.deepEqual(session.services.sort(), ["test-a2", "test-b", "test-c"]);
  await stop();
});

test("bundles: a bundle no longer granted is reported as dropped", async () => {
  const { h, stop } = start({ assignments: { "prj-b": ["bundle:gone", "test-b"] } });
  await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-b" }) });
  const status = await h.rpc("agentbox.status", { projectId: "prj-b" });
  assert.deepEqual(status.dropped, ["bundle:gone"]);
  assert.deepEqual(status.usable, ["test-b"]);
  assert.deepEqual(nth(mock.activeSessions(), 0).services, ["test-b"]);
  await stop();
});

test("review: a service added to a whole bundle that clashes does not block the project", async () => {
  const { h, stop } = start({ assignments: { "prj-b": ["bundle:bundle-a", "test-b"] } });
  const open = async () => (await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-b" }) })).env;
  await open();
  mock.services.push({ name: "test-b2", hostPattern: "postman-echo.com", bundles: ["bundle-a"] });
  await h.rpc("agentbox.catalog", { refresh: true });
  await open();
  await settle(100);
  const env = await open();
  const session = mock.sessions.find((s) => s.token === tokenOf(env))!;
  assert.deepEqual(session.services.sort(), ["test-a", "test-b"]);
  const status = await h.rpc("agentbox.status", { projectId: "prj-b" });
  assert.equal(status.lastError, null);
  assert.match(status.conflicts.join(" "), /test-b2 \(bundle bundle-a\) is left out/);
  await stop();
});

test("review: writing the same services as a whole bundle keeps the session", async () => {
  const { h, stop } = start({ assignments: { "prj-b": ["test-a2", "test-b"] } });
  const open = async () => (await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-b" }) })).env;
  const first = await open();
  await h.rpc("agentbox.catalog", {});
  h.setSettings({ assignments: { "prj-b": ["bundle:bundle-b"] } });
  await settle(100);
  assert.equal(mock.activeSessions().length, 1, "not revoked");
  const second = await open();
  assert.deepEqual(second, first, "same session, same variables");
  const status = await h.rpc("agentbox.status", { projectId: "prj-b" });
  assert.equal(status.restartNeeded, null);
  await stop();
});

test("hardening: an untrusted workspace stays blocked after a restart even when the metadata write failed", async () => {
  const first = start({ defaultServices: ["test-b"] });
  await settle();
  const ref = first.h.paseo.workspaces.ref;
  first.h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async () => {
      throw new Error("no metadata");
    },
  });
  first.h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  await first.h.runHook("workspace.create.after", {
    workspace: {
      id: "ws-fork",
      projectId: "prj-a",
      cwd: "/",
      name: null,
      archivedAt: null,
      untrusted: true,
      metadata: {},
    },
  });
  await first.stop();
  first.h.paseo.workspaces.ref = ref;

  // A new run with the same data folder and no metadata on the workspace.
  const again = createPlugin(first.h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir: join(first.h.dir, "data"),
  });
  await settle();
  assert.equal(
    sessionOf(await first.h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) })),
    undefined,
  );
  assert.equal(mock.activeSessions().length, 0);
  await first.h.rpc("agentbox.trust", { workspaceId: "ws-fork" });
  assert.ok(
    sessionOf(await first.h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) })),
    "allowed again",
  );
  await again();
});

/** The workspace of a fork, as Paseo hands it to the hook that follows its creation. */
const createdFork = { id: "ws-fork", projectId: "prj-a", cwd: "/", name: null, archivedAt: null, metadata: {} };

/** What a write fails with on a full disk. */
const noSpace = () => Object.assign(new Error("no space"), { code: "ENOSPC" });

/** Has each write of the list of untrusted workspaces wait for `first`, called with the new content; it may fail the write. */
function beforeUntrustedWrites(t: TestContext, first: (content: string) => Promise<void>) {
  const write = DataFolder.prototype.writeTogether;
  return t.mock.method(
    DataFolder.prototype,
    "writeTogether",
    async function (this: DataFolder, files: Parameters<typeof write>[0]) {
      const list = files.find((f) => f.path.endsWith("untrusted.json"));
      if (list) await first(list.content);
      return write.call(this, files);
    },
  );
}

test("a workspace whose allowing could not be written stays blocked, and allowing it again holds after a restart", async (t) => {
  const first = start({ defaultServices: ["test-b"] });
  await until(
    async () => sessionOf(await first.h.runHook("agent.open.before", { request: openIn() })) !== undefined,
    "starts get a session",
  );
  first.h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  await first.h.runHook("workspace.create.after", { workspace: { ...createdFork, untrusted: true } });
  const full = beforeUntrustedWrites(t, () => Promise.reject(noSpace()));
  const open = async () =>
    sessionOf(await first.h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) }));
  await assert.rejects(first.h.rpc("agentbox.trust", { workspaceId: "ws-fork" }));
  assert.equal(await open(), undefined, "still blocked, as the app was told");
  full.mock.restore();
  await first.h.rpc("agentbox.trust", { workspaceId: "ws-fork" });
  assert.ok(await open(), "allowed");
  await first.stop();

  const again = createPlugin(first.h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir: join(first.h.dir, "data"),
  });
  await until(async () => (await open()) !== undefined, "still allowed after the restart");
  await again();
});

test("a workspace only its metadata marks untrusted stays blocked after a restart when its allowing could not be written", async (t) => {
  const first = start({ defaultServices: ["test-b"] });
  const openFork = async () =>
    sessionOf(await first.h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) }));
  const starts = () =>
    until(
      async () => sessionOf(await first.h.runHook("agent.open.before", { request: openIn() })) !== undefined,
      "starts get a session",
    );
  await starts();
  first.h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  const full = beforeUntrustedWrites(t, () => Promise.reject(noSpace()));
  await first.h.runHook("workspace.create.after", { workspace: { ...createdFork, untrusted: true } });
  await assert.rejects(first.h.rpc("agentbox.trust", { workspaceId: "ws-fork" }));
  await first.stop();
  full.mock.restore();

  const again = createPlugin(first.h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir: join(first.h.dir, "data"),
  });
  await starts();
  assert.equal(await openFork(), undefined, "still blocked");
  await first.h.rpc("agentbox.trust", { workspaceId: "ws-fork" });
  assert.ok(await openFork(), "allowed");
  await again();
});

test("a workspace only its metadata marks untrusted stays blocked after a restart when the plugin stops while its allowing can't be written", async (t) => {
  const first = start({ defaultServices: ["test-b"] });
  first.h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  const { open, opened } = gate();
  let writes = 0;
  const full = beforeUntrustedWrites(t, async () => {
    // The first is the one at the creation, which leaves the mark in the metadata alone.
    if (++writes > 1) await opened;
    throw noSpace();
  });
  await first.h.runHook("workspace.create.after", { workspace: { ...createdFork, untrusted: true } });
  const allowing = assert.rejects(first.h.rpc("agentbox.trust", { workspaceId: "ws-fork" }));
  await until(() => writes > 1, "the allowing is being written");
  const stopping = first.stop();
  open();
  await Promise.all([allowing, stopping]);
  full.mock.restore();

  const again = createPlugin(first.h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir: join(first.h.dir, "data"),
  });
  const session = async (workspaceId: string) =>
    sessionOf(await first.h.runHook("agent.open.before", { request: openIn({ workspaceId }) }));
  await until(async () => (await session("ws-a")) !== undefined, "starts get a session");
  assert.equal(await session("ws-fork"), undefined, "still blocked");
  await again();
});

test("a start gets no session while the workspace's allowing is being written, and none once that failed", async (t) => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  const session = async (workspaceId: string) =>
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId }) }));
  await until(async () => (await session("ws-a")) !== undefined, "starts get a session");
  await h.runHook("workspace.create.after", { workspace: { ...createdFork, untrusted: true } });
  const { open, opened } = gate();
  let held = false;
  beforeUntrustedWrites(t, async (content) => {
    if (content.includes("ws-fork")) return;
    held = true;
    await opened;
    throw noSpace();
  });
  const allowing = assert.rejects(h.rpc("agentbox.trust", { workspaceId: "ws-fork" }));
  await until(() => held, "the list without the workspace is being written");
  assert.equal(await session("ws-fork"), undefined, "not allowed yet");
  open();
  await allowing;
  assert.equal(await session("ws-fork"), undefined, "not allowed, as the app was told");
  await stop();
});

test("of two allowings of a workspace at once, one that says it worked allowed it, also when the other could not be written", async (t) => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  const session = async (workspaceId: string) =>
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId }) }));
  await until(async () => (await session("ws-a")) !== undefined, "starts get a session");
  await h.runHook("workspace.create.after", { workspace: { ...createdFork, untrusted: true } });
  let writes = 0;
  beforeUntrustedWrites(t, () => (++writes === 1 ? Promise.reject(noSpace()) : Promise.resolve()));
  const allow = () => h.rpc("agentbox.trust", { workspaceId: "ws-fork" });
  const [one, other] = await Promise.allSettled([allow(), allow()]);
  assert.deepEqual([one.status, other.status], ["rejected", "fulfilled"]);
  assert.ok(await session("ws-fork"), "allowed");
  await stop();
});

test("while the list of untrusted workspaces can't be read, allowing one says so and leaves its metadata as it is, marked or not; once it can be read, it works", async () => {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"] });
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha", { metadata: { [UNTRUSTED_KEY]: true } }));
  h.workspaces.set("ws-plain", workspace("ws-plain", "prj-a", "Alpha"));
  const file = join(h.dir, "data", "untrusted.json");
  mkdirSync(join(h.dir, "data"), { recursive: true });
  writeFileSync(file, "{broken");
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
  });
  for (const workspaceId of ["ws-fork", "ws-plain"])
    await assert.rejects(h.rpc("agentbox.trust", { workspaceId }), /Cannot read the list of untrusted workspaces/);
  assert.deepEqual(h.ops("workspace.setMetadata"), []);
  writeFileSync(file, '["ws-fork"]\n');
  await h.rpc("agentbox.trust", { workspaceId: "ws-fork" });
  assert.ok(
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) })),
    "allowed",
  );
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), []);
  await stop();
});

test("a workspace marked untrusted again while its allowing is written stays marked", async () => {
  const dir = join(tempDir("av-untrusted-"), "data");
  const store = new UntrustedStore(new DataFolder(dir, new PluginStop()), new Lifetime());
  await store.load();
  await store.add("ws-fork");
  let again: Promise<void> | undefined;
  const writing = new DataFolder(dir, {
    land: (write) => {
      again ??= allowing.add("ws-fork");
      return write();
    },
  });
  const allowing = new UntrustedStore(writing, new Lifetime());
  await allowing.load();
  await allowing.delete("ws-fork");
  await again;
  assert.equal(allowing.has("ws-fork"), true);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "untrusted.json"), "utf8")), ["ws-fork"]);
});

test("hardening: a proxy change during a start: that start keeps one snapshot, the next gets the new proxy", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle(200);
  mock.delays = { "/api/v1/agent-vault/sessions": 150 };
  const pending = h.runHook("agent.open.before", { request: openIn() });
  await sessionAsked();
  h.setSettings({ proxyUrl: "http://other-proxy.internal:17323" });
  const out = await pending;
  // Token and proxy come from the settings the session was fetched with.
  assert.match(out.env.AGENT_VAULT_PROXY, /@vault\.internal:17323$/);
  const next = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  assert.match(next.env.AGENT_VAULT_PROXY, /@other-proxy\.internal:17323$/);
  assert.equal(tokenOf(next.env), tokenOf(out.env), "same session");
  await stop();
});

test("hardening: a revoke waits for a session being fetched and revokes it too", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle(200);
  mock.delays = { "/api/v1/agent-vault/sessions": 150 };
  const pending = h.runHook("agent.open.before", { request: openIn() });
  await sessionAsked();
  const r = await h.rpc("agentbox.revoke", { projectId: "prj-a" });
  assert.deepEqual(r, { revoked: 1, failed: 0 });
  assert.equal(mock.activeSessions().length, 0, "revoked by the time the revoke answers");
  assert.ok(sessionOf(await pending), "the start that was under way finished first");
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded?.agents, 1, "and its agent needs a restart");
  mock.delays = {};
  assert.ok(sessionOf(await h.runHook("agent.open.before", { request: openIn({ agentId: "later" }) })));
  await stop();
});

test("hardening: a session fetched while the plugin stops is revoked", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle(200);
  mock.delays = { "/api/v1/agent-vault/sessions": 150 };
  const pending = h.runHook("agent.open.before", { request: openIn() });
  await sessionAsked();
  await stop();
  await pending;
  await settle(300);
  assert.equal(mock.activeSessions().length, 0);
});

test("hardening: a session holding a service taken out of the bundle is not handed out again", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["bundle:bundle-b"] } });
  await settle(200);
  const first = await h.runHook("agent.open.before", { request: openIn() });
  assert.deepEqual(nth(mock.sessions, 0).services.sort(), ["test-a2", "test-b"]);
  // test-b leaves bundle-b but stays granted through bundle-a.
  mock.services = mock.services.map((s) => (s.name === "test-b" ? { ...s, bundles: ["bundle-a"] } : s));
  await h.rpc("agentbox.catalog", { refresh: true });
  const next = await h.runHook("agent.open.before", { request: openIn({ agentId: "agent-2" }) });
  assert.notEqual(tokenOf(next.env), tokenOf(first.env));
  await settle(100);
  assert.ok(nth(mock.sessions, 0).revokedAt, "the wider session was revoked");
  assert.deepEqual(nth(mock.sessions, 1).services, ["test-a2"]);
  await stop();
});

test("hardening: leftovers are looked for again after Infisical was down at start", async () => {
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  await client.createSession({
    services: ["test-b"],
    ttl: "24h",
    label: "old",
    metadata: { app: "paseo", "paseo-host": "testhost-1234" },
  });
  mock.failAll = 503;
  const { clock, advance } = manualClock({ wall: Date.now() });
  const { stop, logs } = start({ defaultServices: ["test-b"] }, { time: clock });
  await until(() => logs.some((l) => /could not check for leftover/.test(l)), "the check at start failed");
  assert.equal(nth(mock.sessions, 0).revokedAt, null);
  mock.failAll = null;
  // To the retry of the check (5 min), where the upkeep runs it; not past it, so the check's own time limit stands.
  advance(5 * 60_000);
  await until(() => nth(mock.sessions, 0).revokedAt !== null, "revoked on the retry");
  // Not on the clock's time (`stopOnManualClock`): the check may still wait for its answer.
  await stop();
});

test("leftovers are revoked all, also more than Infisical lists at once, one whose revocation failed at first, and one whose list was refused", async () => {
  const SESSIONS = "/api/v1/agent-vault/sessions";
  for (const [count, failNext, said] of [
    [101, null, null],
    [1, { method: "POST", path: /\/revoke$/, status: 503 }, /could not revoke 1 leftover session/],
    [1, { method: "GET", path: new RegExp(`^${SESSIONS}$`), status: 403 }, /could not check for leftover/],
  ] as const) {
    mock.sessions = [];
    for (let i = 0; i < count; i++)
      Object.assign(mock.addForeignSession({ metadata: { app: "paseo", "paseo-host": "testhost-1234" } }), {
        owner: CLIENT_ID,
      });
    mock.failNext = failNext;
    const { clock, advance } = manualClock({ wall: Date.now() });
    const { stop, logs } = start({ defaultServices: ["test-b"] }, { time: clock });
    if (said) {
      await until(() => logs.some((l) => said.test(l)), `the first check fails: ${said}`);
      assert.equal(mock.activeSessions().length, 1);
      // To the retry of the check, 5 min later.
      advance(5 * 60_000);
    }
    await until(() => mock.activeSessions().length === 0, `none of ${count} is left`);
    // Not on the clock's time (`stopOnManualClock`): cut off there, the check would go on into the next round and
    // revoke that round's session as a leftover of this host.
    await stop();
  }
});

test("hardening: a login error that repeats the request does not carry the secret", async () => {
  mock.loginEcho = true;
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  await assert.rejects(client.checkLogin(), (error: Error) => {
    assert.ok(!error.message.includes(CLIENT_SECRET));
    assert.match(error.message, /\*\*\*/);
    return true;
  });
});

test("review 2: a start during a connection change waits and gets a session of the new connection", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle(200);
  const first = await h.runHook("agent.open.before", { request: openIn() });
  // Revoking is slow, fetching a session quick.
  mock.delays = { "/api/v1/agent-vault/sessions/": 300, "/api/v1/agent-vault/sessions": 20 };
  // The same file under another path: a connection change.
  h.setSettings({ clientSecretFile: `${h.dir}/./client-secret` });
  await settle(30);
  const during = await h.runHook("agent.open.before", { request: openIn({ agentId: "during" }) });
  assert.notEqual(tokenOf(during.env), tokenOf(first.env));
  const old = mock.sessions.find((s) => s.token === tokenOf(first.env))!;
  const made = mock.sessions.find((s) => s.token === tokenOf(during.env))!;
  assert.ok(old.revokedAt, "the old connection's session was revoked before the start went on");
  assert.ok(Date.parse(made.createdAt) >= Date.parse(old.revokedAt!), "the new session came after");
  mock.delays = {};
  assert.deepEqual(
    mock.activeSessions().map((s) => s.id),
    [made.id],
  );
  await stop();
});

test("review 2: a replaced client does not log in again", async () => {
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  client.retire();
  await assert.rejects(client.revokeSession("x"), /replaced/);
  assert.equal(mock.calls.filter((c) => c.path.includes("login")).length, 0);
});

test("review 2: a wider older session is revoked too, not only the current one", async () => {
  let now = Date.now();
  mock.now = () => now;
  const { h, stop, logs } = start(
    { assignments: { "prj-a": ["bundle:bundle-b"] }, sessionTtlHours: 24 },
    { time: wallAt(() => new Date(now)) },
  );
  const fetched = () => logs.filter((l) => /^fetched session \S+ of project prj-a /.test(l)).length;
  await h.runHook("agent.open.before", { request: openIn() });
  // A start that runs out of its time limit returns while its fetch goes on: the clock moves on
  // only once the first session exists, so it is made before the 13 hours and is renewed.
  await until(() => fetched() === 1, "the first session is fetched");
  now += 13 * 3_600_000;
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  await until(() => fetched() === 2, "the renewal fetched a second session");
  assert.equal(mock.activeSessions().length, 2, "renewed; the older session still runs");
  mock.services = mock.services.map((s) => (s.name === "test-b" ? { ...s, bundles: ["bundle-a"] } : s));
  await h.rpc("agentbox.catalog", { refresh: true });
  // The read can outlast the call's time limit; the sessions are revoked once it lands.
  await until(
    () => logs.some((l) => l.startsWith("a service left the assignment of project prj-a; revoked")),
    "the wider sessions are revoked",
  );
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  await until(() => fetched() === 3, "a session that fits is fetched");
  assert.deepEqual(
    mock.activeSessions().map((s) => s.services),
    [["test-a2"]],
  );
  await stop();
});

test("review 2: a session fetched while the catalog takes a service out is revoked and not handed out again", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["bundle:bundle-b"] } });
  await settle(200);
  await h.rpc("agentbox.catalog", {});
  mock.delays = { "/api/v1/agent-vault/sessions": 150 };
  const pending = h.runHook("agent.open.before", { request: openIn() });
  await sessionAsked();
  mock.services = mock.services.map((s) => (s.name === "test-b" ? { ...s, bundles: ["bundle-a"] } : s));
  await h.rpc("agentbox.catalog", { refresh: true });
  // The start began before the refresh and finishes with what it fetched.
  const first = await pending;
  await settle(300);
  assert.equal(mock.activeSessions().length, 0, "the wider session was revoked after the read");
  mock.delays = {};
  const next = await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  assert.notEqual(tokenOf(next.env), tokenOf(first.env));
  assert.deepEqual(
    mock.activeSessions().map((s) => s.services),
    [["test-a2"]],
  );
  await stop();
});

test("review 2: an unreadable list of untrusted workspaces blocks sessions until it can be read", async () => {
  const { h, stop } = start({ defaultServices: ["test-b"] });
  await settle(200);
  const file = join(h.dir, "data", "untrusted.json");
  mkdirSync(join(h.dir, "data"), { recursive: true });
  writeFileSync(file, "{broken");
  const again = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
  });
  await stop();
  await settle(100);
  // The box's start looks the workspace up as the session does, so nothing starts at all.
  await assert.rejects(
    h.runHook("agent.open.before", { request: openIn() }),
    /Cannot read the list of untrusted workspaces/,
  );
  assert.equal(mock.activeSessions().length, 0);
  writeFileSync(file, '["ws-fork"]\n');
  assert.ok(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), "readable again");
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  assert.equal(
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ workspaceId: "ws-fork" }) })),
    undefined,
  );
  const status = await h.rpc("agentbox.status", { projectId: "prj-a", workspaceId: "ws-fork" });
  assert.equal(status.untrusted, true, "the panel learns of the block");
  await again();
});

test("review 2: a change during the first settings read is not undone by that read", async () => {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"] });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  replaceSettingsRead(h, async (real) => {
    const s = await real();
    await settle(100);
    return s;
  });
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
  });
  await settle(20);
  h.setSettings({ defaultServices: [] });
  await settle(250);
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  assert.equal(mock.sessions.length, 0);
  await stop();
});

test("review 2: a session request without an answer is looked for later", async () => {
  const { clock, advance } = manualClock({ wall: Date.now() });
  const { h, stop } = start({ defaultServices: ["test-b"] }, { time: clock });
  await settle(200);
  // The session Infisical created although the answer was lost.
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  await client.createSession({
    services: ["test-b"],
    ttl: "24h",
    label: "lost",
    metadata: { app: "paseo", "paseo-host": "testhost-1234" },
  });
  await h.rpc("agentbox.catalog", {});
  mock.failAll = 503;
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  mock.failAll = null;
  await settle(100);
  assert.equal(nth(mock.sessions, 0).revokedAt, null, "not at once");
  // To the time of the later check (5 min), where the upkeep runs it; not past it, so the check's own time limit
  // stands.
  advance(5 * 60_000);
  await until(() => nth(mock.sessions, 0).revokedAt !== null, "revoked by the later check");
  await stopOnManualClock(stop, advance);
});

test("review 2: a long echoed secret does not leak in part", async () => {
  mock.loginEcho = true;
  const secret = Array.from({ length: 60 }, (_, i) => `s${i}x`.padEnd(10, "q")).join("");
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret }),
  });
  await assert.rejects(client.checkLogin(), (error: Error) => {
    assert.ok(!error.message.includes(secret.slice(0, 20)), error.message);
    return true;
  });
});

test("review 3: waiting for the first settings load counts toward the start's time limit", async () => {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"] });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  // On the plugin's clock, the first settings read and the session's fetch take 300 ms each; the limit is 400 ms.
  const { clock, advance, dueIn } = manualClock();
  const after = (ms: number) => new Promise<void>((resolve) => clock.timer(ms, resolve));
  let first = true;
  replaceSettingsRead(h, async (real) => {
    if (first) {
      first = false;
      await after(300);
    }
    return real();
  });
  let fetches = 0;
  class Slow extends InfisicalClient {
    override async createSession(input: Parameters<InfisicalClient["createSession"]>[0], signal?: AbortSignal) {
      fetches++;
      await after(300);
      return super.createSession(input, signal);
    }
  }
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    hookBudgetMs: 400,
    time: clock,
    createApi: (s: any) =>
      new Slow({
        baseUrl: s.infisicalUrl,
        projectId: s.projectId,
        readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
      }),
  });
  await until(() => dueIn().includes(300), "the first settings read is under way");
  let answered = false;
  const opening = h.runHook("agent.open.before", { request: openIn() }).finally(() => (answered = true));
  // The setup check and the box's wrap run on Podman's stand-in in real time; the clock moves once the wrap has
  // looked up the start's project.
  await until(() => h.ops("projects.list").length > 0, "the start's wrap has looked up its project");
  // The read ends; the fetch starts and would end 300 ms later, past the limit counted from the hook's call.
  advance(300);
  await until(() => fetches > 0, "the session's fetch has started");
  assert.equal(answered, false, "the start still runs within its limit");
  advance(100);
  assert.equal(sessionOf(await opening), undefined);
  assert.ok(logs.includes("no session for workspace ws-a: error (VaultUnavailableError)"), JSON.stringify(logs));
  await stopOnManualClock(stop, advance);
});

test("review 3: a start that runs out of time during its workspace lookup does not stop renewals", async () => {
  let now = Date.now();
  mock.now = () => now;
  const { h, stop } = start(
    { defaultServices: ["test-b"], sessionTtlHours: 24 },
    // In built-in mode a start runs the Podman stand-in too: a budget that holds under load, a lookup past it.
    { time: wallAt(() => new Date(now)), hookBudgetMs: 1500 },
  );
  h.workspaces.set("ws-slow", workspace("ws-slow", "prj-a", "Alpha"));
  const ref = h.paseo.workspaces.ref;
  (h.paseo.workspaces as any).ref = (id: string) => {
    const r = ref(id);
    return id === "ws-slow" ? { ...r, refresh: async () => (await settle(3000), r.refresh()) } : r;
  };
  await settle();
  const first = await h.runHook("agent.open.before", { request: openIn() });
  now += 13 * 3_600_000; // past half of the lifetime
  // Runs out of time while its workspace is looked up; the lookup ends later.
  assert.equal(
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ agentId: "slow", workspaceId: "ws-slow" }) })),
    undefined,
  );
  await settle(3000);
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  await settle(150);
  const renewed = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.notEqual(tokenOf(renewed.env), tokenOf(first.env), "renewed");
  assert.equal(mock.sessions.length, 2);
  await stop();
});

test("review 3: a session Infisical gives fewer services is reported, not fetched again at every start", async () => {
  class Short extends InfisicalClient {
    override async createSession(input: Parameters<InfisicalClient["createSession"]>[0], signal?: AbortSignal) {
      const created = await super.createSession(input, signal);
      return { ...created, services: created.services.filter((n) => n !== "test-a") };
    }
  }
  const { h, stop, logs } = start(
    { assignments: { "prj-a": ["test-a", "test-b"] } },
    {
      createApi: (s: any) =>
        new Short({
          baseUrl: s.infisicalUrl,
          projectId: s.projectId,
          readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
        }),
    },
  );
  await settle();
  const first = await h.runHook("agent.open.before", { request: openIn() });
  for (const agentId of ["a2", "a3"]) {
    const next = await h.runHook("agent.open.before", { request: openIn({ agentId }) });
    await settle(50);
    assert.equal(tokenOf(next.env), tokenOf(first.env));
  }
  assert.equal(mock.sessions.length, 1, "no new session for each start");
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.match(status.lastError.message, /left services out of the session: test-a/);
  assert.ok(logs.some((l) => /left services out/.test(l)));
  await stop();
});

test("review 3: an assignment changed and changed back does not revoke the sessions that fit", async () => {
  let now = Date.now();
  mock.now = () => now;
  const { h, stop } = start({ assignments: { "prj-a": ["test-b"] } }, { time: wallAt(() => new Date(now)) });
  await settle();
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a1" }) });
  now += 13 * 3_600_000; // past half: the next start queues a renewal
  mock.delays = { "/api/v1/agent-vault/sessions": 300 }; // the renewal keeps prj-a's turn busy
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a2" }) });
  h.setSettings({ assignments: { "prj-a": ["test-a"] } });
  await settle(30);
  h.setSettings({ assignments: { "prj-a": ["test-b"] } });
  await settle(30);
  const late = await h.runHook("agent.open.before", { request: openIn({ agentId: "late" }) });
  await settle(500);
  mock.delays = {};
  await settle(200);
  const session = mock.sessions.find((s) => s.token === decodeURIComponent(tokenOf(late.env)))!;
  assert.equal(session.revokedAt, null, "the session of the start after the change back stays");
  assert.ok(
    mock.sessions.every((s) => s.revokedAt === null),
    "no session was revoked",
  );
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded, null);
  await stop();
});

test("review 3: a connection change does not log in at the old Infisical with the credentials as they are now", async () => {
  const other = await new MockInfisical().start();
  try {
    other.services = mock.services;
    const loginsAtOld: string[] = [];
    const { h, stop, logs } = start(
      { defaultServices: ["test-b"] },
      {
        createApi: (s: any) =>
          new InfisicalClient({
            baseUrl: s.infisicalUrl,
            projectId: s.projectId,
            readCredentials: async () => ({
              id: readFileSync(s.clientIdFile, "utf8").trim(),
              secret: readFileSync(s.clientSecretFile, "utf8").trim(),
            }),
            fetch: (async (input: string, init: RequestInit) => {
              if (input.startsWith(mock.url) && input.endsWith("/universal-auth/login")) {
                loginsAtOld.push(JSON.parse(String(init.body)).clientId);
              }
              return fetch(input, init);
            }) as typeof fetch,
          }),
      },
    );
    await settle();
    await h.runHook("agent.open.before", { request: openIn() });
    assert.equal(loginsAtOld.length, 1);
    mock.expireAccessTokens(); // the old client's access token is no longer accepted
    // The identity for the other Infisical goes into the files, then the settings point there.
    const NEW_ID = "99999999-8888-7777-6666-555555555555";
    writeFileSync(h.settings().clientIdFile, NEW_ID + "\n");
    writeFileSync(h.settings().clientSecretFile, "secret-for-the-other-infisical-xxxxxxxx\n");
    h.setSettings({ infisicalUrl: other.url });
    await settle(300);
    assert.deepEqual(loginsAtOld.slice(1), [], "no login at the old Infisical");
    assert.ok(logs.some((l) => /1 session\(s\) of the previous connection could not be revoked/.test(l)));
    await stop();
  } finally {
    await other.stop();
  }
});

/** A stop's time limit the test ends by hand (`stopLimit.abort()`), the other limits at their time. */
function stopLimitByHand() {
  const stopLimit = new AbortController();
  const timeLimit: PluginDeps["timeLimit"] = (_ms, purpose) => (purpose === "stop" ? stopLimit.signal : undefined);
  return { stopLimit, timeLimit };
}

test("review 3: a stop that runs out of time says so", async () => {
  const { stopLimit, timeLimit } = stopLimitByHand();
  const { h, stop, logs } = start({ defaultServices: ["test-b"] }, { timeLimit });
  await settle();
  await h.rpc("agentbox.catalog", { refresh: false });
  mock.delays = { "/api/v1/agent-vault/sessions": 500 };
  const launch = h.runHook("agent.open.before", { request: openIn() });
  await sessionAsked();
  const t0 = Date.now();
  const stopping = stop();
  stopLimit.abort();
  await stopping;
  assert.ok(Date.now() - t0 < 400);
  assert.ok(logs.some((l) => /stop ran out of time before every session was revoked/.test(l)));
  await launch;
  await settle(100);
});

/** A client whose session requests reach Infisical but whose answers are lost when `lossy` says so. */
function lossyApi(s: Settings, options: { lossy: () => boolean; listDelayMs?: number }) {
  return mockClient(s, (real) => ({
    listOwnActiveSessions: async (metadata, signal) => {
      const list = await real.listOwnActiveSessions(metadata, signal);
      await settle(options.listDelayMs ?? 0);
      return list;
    },
    createSession: async (input, signal) => {
      const created = await real.createSession(input, signal);
      if (options.lossy()) throw noAnswer();
      return created;
    },
  }));
}

test("review 3: a session request without an answer during a check for leftovers is looked for later", async () => {
  let clock = Date.now();
  // The check for leftovers at start reads its list at once and gets the answer 300 ms later.
  const { h, stop } = start(
    { defaultServices: ["test-b"] },
    {
      time: wallAt(() => new Date(clock)),
      pruneIntervalMs: 20,
      createApi: (s: any) => lossyApi(s, { lossy: () => true, listDelayMs: 300 }),
    },
  );
  await settle(20);
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  assert.equal(mock.activeSessions().length, 1, "Infisical created the session");
  await settle(400); // the check ends
  clock += 6 * 60_000;
  await settle(500);
  clock += 6 * 60_000;
  await settle(500);
  assert.equal(mock.activeSessions().length, 0, "the later check revoked it");
  await stop();
});

test("review 3: a session request without an answer is looked for after a connection change", async () => {
  const other = await new MockInfisical().start();
  try {
    other.services = mock.services;
    let clock = Date.now();
    const { h, stop, logs } = start(
      { defaultServices: ["test-b"] },
      {
        time: wallAt(() => new Date(clock)),
        pruneIntervalMs: 20,
        createApi: (s: any) => lossyApi(s, { lossy: () => s.infisicalUrl === mock.url }),
      },
    );
    await settle(200);
    assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
    assert.equal(mock.activeSessions().length, 1, "Infisical created the session");
    h.setSettings({ infisicalUrl: other.url });
    await settle(200);
    for (let i = 0; i < 3; i++) {
      clock += 6 * 60_000;
      await settle(200);
    }
    assert.equal(mock.activeSessions().length, 0, "the old connection's client looked and revoked it");
    assert.ok(logs.some((l) => /revoked 1 session\(s\) left over/.test(l)));
    await stop();
  } finally {
    await other.stop();
  }
});

test("review 3: an old connection's check for leftovers that cannot log in says the sessions may stay", async () => {
  const other = await new MockInfisical().start();
  try {
    other.services = mock.services;
    let clock = Date.now();
    const pruneIntervalMs = 20;
    const { h, stop, logs } = start(
      { defaultServices: ["test-b"] },
      {
        time: wallAt(() => new Date(clock)),
        pruneIntervalMs,
        createApi: (s: any) => lossyApi(s, { lossy: () => s.infisicalUrl === mock.url }),
      },
    );
    await until(() => listed(mock), "the check for leftovers at start has read its list");
    await h.runHook("agent.open.before", { request: openIn() });
    h.setSettings({ infisicalUrl: other.url });
    // The new connection's first check runs once the old client is retired.
    await until(() => listed(other), "the new connection is in place");
    mock.expireAccessTokens(); // the retired client's access token is no longer accepted
    const saying = () =>
      logs.filter((l) =>
        /previous Infisical connection may have left active; they may stay active until they expire/.test(l),
      );
    const said = () => saying().length > 0;
    const started = Date.now();
    clock += 6 * 60_000;
    await until(said, "the old connection's check says its sessions may stay");
    const tookMs = Date.now() - started;
    const attempts = mock.calls.filter((c) => c.path.endsWith("/sessions") && c.path.includes("agent-vault")).length;
    clock += 6 * 60_000;
    // Twice as long as the first attempt took to show, and at least five rounds of upkeep: a busy
    // machine slows both alike.
    await waitAsLongAgain(tookMs, { times: 2, atLeastMs: 5 * pruneIntervalMs });
    assert.equal(
      mock.calls.filter((c) => c.path.endsWith("/sessions") && c.path.includes("agent-vault")).length,
      attempts,
      "not tried again",
    );
    // A retired client fails a try without a request once its token is gone, so the log tells.
    assert.equal(saying().length, 1, "not tried again");
    await stop();
  } finally {
    await other.stop();
  }
});

test("review 3: a panel revoke does not hold up starts in other projects", async () => {
  // The plugin's time moves only when this test says so: how long this machine takes for a start counts for nothing.
  const { clock, advance } = manualClock();
  let answer: (() => void) | null = null;
  let hangs = false;
  class Held extends InfisicalClient {
    override async createSession(input: Parameters<InfisicalClient["createSession"]>[0], signal?: AbortSignal) {
      if (hangs) await new Promise<void>((resolve) => (answer = resolve));
      return super.createSession(input, signal);
    }
  }
  const { h, stop, logs } = start(
    { defaultServices: ["test-b"] },
    {
      time: clock,
      hookBudgetMs: 400,
      createApi: (s: any) =>
        new Held({
          baseUrl: s.infisicalUrl,
          projectId: s.projectId,
          readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
        }),
    },
  );
  await settle();
  const startB = (agentId: string) =>
    h.runHook("agent.open.before", { request: openIn({ agentId, workspaceId: "ws-b" }) });
  assert.ok(sessionOf(await startB("b1")));
  hangs = true; // Infisical hangs on prj-a's session request.
  const a1 = h.runHook("agent.open.before", { request: openIn({ agentId: "a1" }) });
  await until(() => answer !== null, "prj-a's session is asked for");
  let revoked: unknown = null;
  const revoke = h.rpc("agentbox.revoke", { projectId: "prj-a" }).then((r: unknown) => (revoked = r));
  await settle(50);
  // prj-b has a valid session; it needs no Infisical call.
  let opened: Awaited<ReturnType<typeof startB>> | null = null;
  void startB("b2").then((b2) => (opened = b2));
  await until(() => opened !== null, "prj-b's start is held up by nothing");
  assert.ok(sessionOf(opened), `prj-b got no session: ${logs.filter((l) => l.includes("ws-b")).join("; ")}`);
  assert.equal(revoked, null, "the revoke waits for prj-a's session request");
  advance(400);
  assert.equal(sessionOf(await a1), undefined, "prj-a's start ran out of time");
  assert.equal(revoked, null, "the revoke still waits for it");
  answer!();
  assert.deepEqual(await revoke, { revoked: 1, failed: 0 });
  assert.equal(mock.activeSessions().length, 1, "only prj-b's session is left");
  await stopOnManualClock(stop, advance);
});

test("review 3: a session Infisical still accepts is revoked although the plugin no longer uses it", async () => {
  let now = Date.now();
  mock.now = () => now;
  const { h, stop } = start(
    { defaultServices: ["test-b"], sessionTtlHours: 24 },
    { time: wallAt(() => new Date(now)) },
  );
  await settle();
  await h.rpc("agentbox.catalog", { refresh: false });
  // Infisical takes its time: it creates the session an hour after the plugin asked (on the mock's
  // clock), so its expiry is an hour later than the plugin's own count.
  mock.delays = { "/api/v1/agent-vault/sessions": 100 };
  const launch = h.runHook("agent.open.before", { request: openIn() });
  await settle(50);
  now += 3_600_000;
  assert.ok(sessionOf(await launch));
  mock.delays = {};
  now += 24 * 3_600_000 - 30 * 60_000; // past the plugin's count, before Infisical's expiry
  await h.rpc("agentbox.status", { projectId: "prj-a" }); // prunes
  assert.equal(mock.activeSessions().length, 1);
  await stop();
  assert.equal(mock.activeSessions().length, 0, "revoked at stop");
});

test("review 3: a stop held up past its time still revokes once the starts under way end", async () => {
  const { stopLimit, timeLimit } = stopLimitByHand();
  const { h, stop } = start({ defaultServices: ["test-b"] }, { timeLimit });
  await settle();
  await h.rpc("agentbox.catalog", { refresh: false });
  mock.delays = { "/api/v1/agent-vault/sessions": 400 };
  const launch = h.runHook("agent.open.before", { request: openIn() });
  await sessionAsked();
  const stopping = stop();
  stopLimit.abort();
  await stopping;
  mock.delays = {};
  assert.ok(sessionOf(await launch));
  await until(() => mock.activeSessions().length === 0, "revoked once the start ended");
});

test("final review: a session kept for entries written another way is revoked when a service leaves the bundle", async () => {
  mock.services = [
    { name: "svc-one", hostPattern: "one.example", bundles: ["b"] },
    { name: "svc-two", hostPattern: "two.example", bundles: ["b", "c"] },
  ];
  const { h, stop, logs } = start({ assignments: { "prj-a": ["svc-one", "svc-two"] } });
  await settle();
  await h.runHook("agent.open.before", { request: openIn() });
  const [first] = mock.activeSessions();
  assert.deepEqual(first?.services, ["svc-one", "svc-two"]);
  // The same services, written as the whole bundle: the session stays.
  h.setSettings({ assignments: { "prj-a": ["bundle:b"] } });
  await settle(150);
  assert.equal(first?.revokedAt, null, "kept: it has what the assignment reaches");
  // svc-two leaves bundle b; the panel reads the list again. No launch in between.
  mock.services = [
    { name: "svc-one", hostPattern: "one.example", bundles: ["b"] },
    { name: "svc-two", hostPattern: "two.example", bundles: ["c"] },
  ];
  await h.rpc("agentbox.catalog", { refresh: true });
  await settle(150);
  assert.notEqual(first?.revokedAt, null, "the session holding svc-two is revoked");
  assert.ok(logs.some((l) => /a service left the assignment of project prj-a; revoked 1/.test(l)));
  await stop();
});

test("final review: an older session agents still use is checked against the assignment as it is now", async () => {
  let now = Date.now();
  mock.now = () => now;
  mock.services = [
    { name: "svc-one", hostPattern: "one.example", bundles: ["b"] },
    { name: "svc-two", hostPattern: "two.example", bundles: ["b", "c"] },
  ];
  const { h, stop } = start(
    { assignments: { "prj-a": ["svc-one", "svc-two"] }, sessionTtlHours: 24 },
    { time: wallAt(() => new Date(now)) },
  );
  await settle();
  const older = tokenOf((await h.runHook("agent.open.before", { request: openIn({ agentId: "old" }) })).env);
  now += 13 * 3_600_000; // past half its lifetime
  await h.runHook("agent.open.before", { request: openIn({ agentId: "x" }) }); // starts the renewal
  await settle(150);
  const renewed = tokenOf((await h.runHook("agent.open.before", { request: openIn({ agentId: "new" }) })).env);
  assert.notEqual(renewed, older);
  assert.equal(mock.activeSessions().length, 2, "the older one stays until it expires");
  h.setSettings({ assignments: { "prj-a": ["bundle:b"] } }); // the same services
  await settle(150);
  await h.runHook("agent.open.before", { request: openIn({ agentId: "y" }) });
  mock.services = [
    { name: "svc-one", hostPattern: "one.example", bundles: ["b"] },
    { name: "svc-two", hostPattern: "two.example", bundles: ["c"] },
  ];
  await h.rpc("agentbox.catalog", { refresh: true });
  await settle(200);
  const bySecret = (t: string) => mock.sessions.find((s) => s.token === decodeURIComponent(t));
  assert.notEqual(bySecret(renewed)?.revokedAt, null, "the current session is revoked");
  assert.notEqual(bySecret(older)?.revokedAt, null, "the older session is revoked too");
  await stop();
});

test("final review: what one connection found dropped is not shown for the next one", async () => {
  const other = await new MockInfisical().start();
  try {
    other.failAll = 503; // its service list cannot be read
    const { h, stop } = start({ assignments: { "prj-a": ["test-b", "gone"] } });
    await settle();
    await h.runHook("agent.open.before", { request: openIn() });
    h.setSettings({ infisicalUrl: other.url });
    await settle(200);
    const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
    assert.deepEqual(status.dropped, [], "the other Infisical may well grant it");
    assert.deepEqual(status.usable, ["gone", "test-b"]);
    await stop();
  } finally {
    await other.stop();
  }
});

test("final review: a session request without an answer just before a stop is looked for at the stop", async () => {
  const { h, stop, logs } = start(
    { defaultServices: ["test-b"] },
    { createApi: (s: any) => lossyApi(s, { lossy: () => true }) },
  );
  await settle();
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  assert.equal(mock.activeSessions().length, 1, "Infisical created the session");
  await stop();
  assert.equal(mock.activeSessions().length, 0, "the stop looked for it and revoked it");
  assert.ok(logs.some((l) => /revoked 1 session\(s\) left over/.test(l)));
});

test("final review: a stop that cannot look for such a session says the next start revokes it", async () => {
  let lists = 0;
  const { h, stop, logs } = start(
    { defaultServices: ["test-b"] },
    {
      createApi: (s: any) => {
        const api = lossyApi(s, { lossy: () => true });
        return {
          ...api,
          listOwnActiveSessions: async (metadata: Record<string, string>, signal?: AbortSignal) => {
            // The start's own check works; the stop's finds Infisical down.
            if (++lists > 1) throw new InfisicalError("Infisical is not reachable", null, null);
            return api.listOwnActiveSessions(metadata, signal);
          },
        };
      },
    },
  );
  await settle();
  await h.runHook("agent.open.before", { request: openIn() });
  await stop();
  assert.equal(mock.activeSessions().length, 1);
  assert.ok(logs.some((l) => /looked for before the stop; the next start's check for leftovers revokes them/.test(l)));
});

test("final review: a revocation the replaced client cannot make is handed to the current connection's check", async () => {
  // The plugin's clock moves only when the test advances it; each move by `TICK_MS` runs the upkeep once.
  const TICK_MS = 1_000;
  const { clock, advance } = manualClock({ wall: Date.now() });
  const tick = () => advance(TICK_MS);
  const { h, stop, logs } = start({ defaultServices: ["test-b"] }, { time: clock, pruneIntervalMs: TICK_MS });
  await settle();
  await h.runHook("agent.open.before", { request: openIn() });
  // Infisical is down while the connection changes (another path to the same credentials).
  mock.failAll = 503;
  const copy = join(h.dir, "client-secret-copy");
  writeFileSync(copy, readFileSync(h.settings().clientSecretFile));
  h.setSettings({ clientSecretFile: copy });
  await settle(300);
  mock.failAll = null;
  mock.expireAccessTokens(); // the replaced client's access token is no longer accepted
  const before = logs.length;
  for (let i = 0; i < 5; i++) {
    tick();
    await settle(80);
  }
  const lines = logs.slice(before).filter((l) => /could not revoke/.test(l));
  assert.equal(lines.length, 1, `tried once, not at every tick: ${lines.join(" | ")}`);
  assert.match(nth(lines, 0), /replaced Infisical connection.*check for leftovers of the connection in use/);
  // To the retry of the check for leftovers, 5 min after the failed try within the five ticks; not 20 s past it, so
  // the check's own time limit stands.
  advance(5 * 60_000);
  await settle(300);
  assert.ok(nth(mock.sessions, 0).revokedAt, "the current connection's check revoked it");
  await stopOnManualClock(stop, advance);
});

test("final review: a login that hangs does not hold up callers past their own time", async () => {
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: () => new Promise<never>(() => {}), // a credential file that never answers
  });
  const first = client.listServices(timeoutSignal(50));
  const second = client.revokeSession("s-1", timeoutSignal(80));
  const outcome = (p: Promise<unknown>) =>
    Promise.race([
      p.then(
        () => "done",
        (e: unknown) => messageOf(e),
      ),
      settle(1000).then(() => "still waiting"),
    ]);
  assert.equal(await outcome(first), "Infisical did not answer in time");
  assert.equal(await outcome(second), "Infisical did not answer in time", "a caller joining the login gives up too");
});

test("final review: a gateway timeout to a session request is looked for later", async () => {
  let clock = Date.now();
  const { h, stop } = start(
    { defaultServices: ["test-b"] },
    {
      time: wallAt(() => new Date(clock)),
      pruneIntervalMs: 20,
      createApi: (s: any) => {
        const api = lossyApi(s, { lossy: () => false });
        return {
          ...api,
          // The request reached Infisical; the gateway gave up waiting and answered 408 itself.
          createSession: async (input: any, signal?: AbortSignal) => {
            await api.createSession(input, signal);
            throw new InfisicalError("Infisical refused POST /api/v1/agent-vault/sessions (HTTP 408)", 408, null);
          },
        };
      },
    },
  );
  await settle(200);
  // Not an agent: one that starts without access is given a session as soon as there may be one, by another request.
  const terminal = {
    workspaceId: "ws-a",
    cwd: "/projects/prj-a",
    source: "client",
    name: null,
    command: null,
    args: [],
    input: null,
    env: {},
  };
  assert.equal(sessionOf(await h.runHook("terminal.create.before", { request: terminal })), undefined);
  assert.equal(mock.activeSessions().length, 1, "Infisical created the session");
  for (let i = 0; i < 2; i++) {
    clock += 6 * 60_000;
    await settle(200);
  }
  assert.equal(mock.activeSessions().length, 0, "the check a few minutes later revoked it");
  await stop();
});

test("review 4: restart needed gives the reason of the session the agent uses, not an older one", async () => {
  let now = Date.now();
  mock.now = () => now;
  const { h, stop } = start(
    { assignments: { "prj-a": ["test-b"] }, sessionTtlHours: 1 },
    { time: wallAt(() => new Date(now)) },
  );
  assert.ok(sessionOf(await h.runHook("agent.open.before", { request: openIn() })));
  assert.equal((await h.rpc("agentbox.revoke", { projectId: "prj-a" })).revoked, 1);
  let status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded?.reason, "revoked from the panel");
  assert.ok(sessionOf(await h.runHook("agent.open.before", { request: openIn() })));
  now += 3_600_001;
  status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded?.agents, 1);
  assert.equal(status.restartNeeded?.reason, "the session expired");
  await stop();
});

test("review 4: status reports a workspace blocked by its metadata alone as untrusted", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["test-b"] } });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { metadata: { [UNTRUSTED_KEY]: true } }));
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
  const status = await h.rpc("agentbox.status", { projectId: "prj-a", workspaceId: "ws-a" });
  assert.equal(status.untrusted, true);
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a", workspaceId: "ws-a2" })).untrusted, false);
  await stop();
});

test("the plugin runs on the time it is given: a hook handler that hands its work on answers at its bound when that time has passed", async (t) => {
  const { clock, advance } = manualClock();
  const { h, stop, logs } = start({ projectId: "" }, { time: clock });
  t.after(() => stopOnManualClock(stop, advance));
  const looked = () => new Promise<void>((resolve) => setImmediate(resolve));
  const workspaces = h.paseo.workspaces;
  // Paseo's metadata write never answers: only the handler's bound, on the time given, ends its wait.
  h.paseo.workspaces = {
    ...workspaces,
    ref: (id: string) => ({ ...workspaces.ref(id), setMetadata: () => new Promise<never>(() => undefined) }),
  };
  let answered = false;
  const handled = h
    .runHook("workspace.create.after", { workspace: { id: "ws-a", untrusted: true } })
    .then(() => (answered = true));
  advance(2_999);
  await looked();
  assert.equal(answered, false, "not before its bound of 3 s has passed on the time given");
  advance(1);
  await settlesWithin(handled, "the handler once its bound passed on the time given", 1_000);
  advance(60_000);
  await looked();
  await looked();
  assert.deepEqual(logs, [], "its bound, measured on the same time, was kept");
});

test("work that outlives its lease ends on the plugin's time: a session request that never answers is given up 15 s later on the time given", async (t) => {
  const { clock, advance } = manualClock();
  const signals: AbortSignal[] = [];
  const { h, stop } = start(
    { defaultServices: ["test-b"] },
    {
      time: clock,
      createApi: (s: Settings) =>
        mockClient(s, () => ({
          createSession: (_input, signal) => {
            if (signal) signals.push(signal);
            return new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(noAnswer())));
          },
        })),
    },
  );
  t.after(stop);
  const launch = h.runHook("agent.open.before", { request: openIn() });
  await until(() => signals.length === 1, "the launch asked for a session");
  const asked = nth(signals, 0);
  advance(14_999);
  assert.equal(asked.aborted, false, "still under way before its 15 s on the time given");
  advance(1);
  assert.equal(asked.aborted, true, "given up once its 15 s passed on the time given");
  await settlesWithin(launch, "the launch", 1_000);
});

test("upkeep: runs under the registration `upkeep` is handed, every `pruneIntervalMs`, until the stop begins", async () => {
  const handed: Registration[] = [];
  const set: Array<{ ms: number; cancelled: boolean }> = [];
  const { stop } = start(
    {},
    {
      pruneIntervalMs: 12_345,
      upkeep: (registration) => {
        handed.push(registration);
        return {
          every: (ms) => {
            const timer = { ms, cancelled: false };
            set.push(timer);
            return () => (timer.cancelled = true);
          },
        };
      },
    },
  );
  // The plugin sets its upkeep as it starts, before `createPlugin` returns.
  assert.equal(handed.length, 1, "one registration for the upkeep");
  assert.equal(nth(handed, 0).begun, false);
  assert.deepEqual(set, [{ ms: 12_345, cancelled: false }]);
  await stop();
  assert.equal(nth(handed, 0).begun, true, "a registration with the plugin's stop");
  assert.deepEqual(set, [{ ms: 12_345, cancelled: true }], "the stop ends the upkeep");
});
