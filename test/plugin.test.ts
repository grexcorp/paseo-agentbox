import { after, before, beforeEach, mock as testMock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtinModules, isBuiltin } from "node:module";
import { createPlugin, logSink, type PluginDeps } from "../server/plugin";
import type { LogText } from "../server/log-text";
import { LOG_LINE_MAX, LOG_PART_MAX, messageOf } from "../shared/one-line";
import { settingsDefinition, UNTRUSTED_KEY, type Settings } from "../shared/settings";
import { timeoutSignal, type Registration } from "../server/lifetime";
import { InfisicalClient, InfisicalError, forgetRefusedLogins } from "../server/infisical";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "./mock-infisical";
import {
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
import { shippedSources } from "./sources";
import { nodesIn, parseSource, propertyName } from "./source-code";
import ts from "typescript";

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
  mock.sessionError = null;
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
  assert.deepEqual(again.env, out.env, "same session, same variables");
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
  assert.deepEqual(same.env, first.env);
  now += 2 * 3_600_000;
  const stillOld = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.deepEqual(stillOld.env, first.env, "the valid session serves while the renewal runs");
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

test("changing the assignment revokes, flags restart, and the next start gets the new services", async () => {
  const { h, stop } = start({ assignments: { "prj-a": ["test-a"], "prj-b": ["test-b"] } });
  await settle();
  await h.runHook("agent.open.before", { request: openIn({ agentId: "a1" }) });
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

  h.setSettings({ assignments: { "prj-a": ["test-a", "test-b"], "prj-b": ["test-b"] } });
  await settle(150);
  const sa = mock.sessions.find((s) => s.metadata["paseo-project"] === "prj-a")!;
  const sb = mock.sessions.find((s) => s.metadata["paseo-project"] === "prj-b")!;
  assert.ok(sa.revokedAt, "project A's session revoked");
  assert.equal(sb.revokedAt, null, "project B untouched");
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.deepEqual(status.restartNeeded, { agents: 1, terminals: 1, reason: "the assigned services changed" });

  const restart = await h.rpc("agentbox.restart", { projectId: "prj-a" });
  assert.deepEqual(restart, { reloaded: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["a1"]);
  // Paseo reruns the open hook on reload:
  const reopened = await h.runHook("agent.open.before", { request: openIn({ agentId: "a1", reason: "refresh" }) });
  const latest = nth(mock.sessions, -1);
  assert.deepEqual(latest.services.sort(), ["test-a", "test-b"]);
  assert.equal(tokenOf(reopened.env), latest.token);
  const after = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(after.restartNeeded, null);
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

test("catalog rpc lists only http and mcp services", async () => {
  mock.services.push(
    { name: "db", type: "postgres", hostPattern: "" },
    { name: "tools", type: "mcp", hostPattern: "mcp.example" },
  );
  const { h, stop } = start();
  await settle();
  const cat = await h.rpc("agentbox.catalog", { refresh: true });
  assert.deepEqual(
    cat.services.map((s: { name: string }) => s.name),
    ["test-a", "test-a2", "test-b", "tools"],
  );
  assert.equal(cat.error, null);
  assert.deepEqual(cat.configProblems, []);
  assert.equal(cat.hostId, "testhost-1234");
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

/** Whether `node` lies inside the function declaration `name` of its file. */
function insideFunction(node: ts.Node, name: string): boolean {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name?.text === name) return true;
  }
  return false;
}

/** Modules that hand out the console or the process's output. */
const OUTPUT_MODULES = new Set(["console", "node:console", "process", "node:process"]);
/** Calls that write to a file descriptor given as their first argument. */
const FD_WRITES = new Set([
  "write",
  "writeSync",
  "writev",
  "writevSync",
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
]);
/** Members of `process` that do not write to its output; every other one (`stderr`, `emitWarning`, `_rawDebug`) may. */
const PROCESS_SILENT = new Set([
  "env",
  "kill",
  "getuid",
  "getgid",
  "getgroups",
  "pid",
  "platform",
  "arch",
  "cwd",
  "argv",
  "execPath",
  "versions",
  "hrtime",
  "uptime",
]);
/** Paths that lead to the process's output. */
const OUTPUT_PATH = /^\/dev\/(stdout|stderr|tty)$|^\/(proc\/self|dev)\/fd\/[12]$/;

/** Whether `node` is the number 1 or 2: the file descriptor of the process's output. */
function isOutputFd(node: ts.Node): boolean {
  return ts.isNumericLiteral(node) && ["1", "2"].includes(node.text);
}

/**
 * Whether `node` in server/plugin.ts reads the writer handed in (`deps.log`, `deps["log"]`, or `log`
 * taken out of `deps`) other than as the argument of `logSink`, the only way it may reach the log.
 */
function readsWriterPastSink(node: ts.Node): boolean {
  const isDeps = (e: ts.Node) => ts.isIdentifier(e) && e.text === "deps";
  const read =
    (ts.isPropertyAccessExpression(node) && isDeps(node.expression) && node.name.text === "log") ||
    (ts.isElementAccessExpression(node) &&
      isDeps(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "log");
  if (read) {
    const p = node.parent;
    return !(
      ts.isCallExpression(p) &&
      ts.isIdentifier(p.expression) &&
      p.expression.text === "logSink" &&
      p.arguments.length === 1 &&
      p.arguments[0] === node
    );
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const declaration = node.parent.parent;
    const key = node.propertyName ?? node.name;
    return (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined &&
      isDeps(declaration.initializer) &&
      ts.isIdentifier(key) &&
      key.text === "log"
    );
  }
  return false;
}

/** Whether `node` only names a member of an object literal, a type or a class, and so refers to nothing. */
function isMemberName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    (ts.isPropertyAssignment(p) ||
      ts.isPropertySignature(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isMethodSignature(p)) &&
    p.name === node
  );
}

/** Whether `node` is the global object, through which the console and the process can be reached by name. */
function isGlobalObject(node: ts.Node): boolean {
  return ts.isIdentifier(node) && ["globalThis", "global"].includes(node.text);
}

/** What in `node` reaches the console or the process's output, if anything. */
function reachesOutput(file: string, node: ts.Node): boolean {
  if (ts.isIdentifier(node) && node.text === "console")
    return !(file === "server/plugin.ts" && insideFunction(node, "logSink"));
  if (ts.isIdentifier(node) && node.text === "process" && !isMemberName(node)) {
    let ref: ts.Node = node;
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
      if (!isGlobalObject(node.parent.expression)) return false;
      ref = node.parent;
    }
    // Only a member that does not write may be read: `process.env`, `process.kill`.
    return !(
      ts.isPropertyAccessExpression(ref.parent) &&
      ref.parent.expression === ref &&
      PROCESS_SILENT.has(ref.parent.name.text)
    );
  }
  if (ts.isElementAccessExpression(node) && isGlobalObject(node.expression)) return true;
  if (file === "server/plugin.ts" && readsWriterPastSink(node)) return true;
  if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "fd")
    return isOutputFd(node.initializer);
  if (ts.isStringLiteralLike(node)) {
    const p = node.parent;
    const asModule =
      ts.isImportDeclaration(p) ||
      ts.isExportDeclaration(p) ||
      ts.isExternalModuleReference(p) ||
      ts.isCallExpression(p);
    return (asModule && OUTPUT_MODULES.has(node.text)) || OUTPUT_PATH.test(node.text);
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    const fd = node.arguments[0];
    return FD_WRITES.has(name) && fd !== undefined && ts.isNumericLiteral(fd) && ["1", "2"].includes(fd.text);
  }
  return false;
}

/**
 * The Node built-ins the shipped code may import, by either of their names (with or without `node:`): those it
 * uses. Any other is a finding, in any import form: so also `cluster` and `worker_threads`, whose workers and threads
 * write to the daemon's output by default, `util`, whose `debuglog` writes to its error output, `vm`, which runs code
 * made from a text, and `module`, which makes a `require`. `child_process` is allowed only in `CHILD_RUN`.
 */
const SHIPPED_BUILTINS = new Set(["crypto", "fs", "fs/promises", "http", "net", "os", "path"]);
/**
 * The packages (a module name that is neither the plugin's own, `./` or `../`, nor a built-in) the shipped code may
 * import values from, by their exact name: those it uses. Any other only by `import type` or `export type`: so not
 * Paseo's server SDK (`@getpaseo/plugin/server` and the entries under it), whose `spawnProcess`, `execCommand` and
 * `runAcpProvider` start a program with Node's defaults, so with the daemon's output and its whole environment.
 */
const SHIPPED_PACKAGES = new Set([
  "@getpaseo/plugin",
  "@getpaseo/plugin/client",
  "@getpaseo/plugin/client/ui",
  "@tanstack/react-query",
  "react",
  "react-native",
  "zod",
]);
/** The one module that starts a program: the only one that imports `child_process`, as a named `spawn` and nothing else. */
const CHILD_RUN = "server/child-run.ts";
/** The only modules that use `CHILD_RUN`: the box runner (B13) and the runner of Paseo's CLI (PC7). */
const CHILD_RUN_USERS = new Set(["server/box-command.ts", "server/paseo-cli.ts"]);
/**
 * The one shipped file that may import `child_process` besides `CHILD_RUN`: box mode's updater, which runs never in the
 * daemon but as the host user's own program (a systemd user unit), and must start npm. The daemon's code never loads
 * it ("source check: no file of the daemon's code loads box mode's updater").
 */
const HOST_UPDATER = "box-mode/paseo-updater.mjs";
/** A module name that leads to `HOST_UPDATER`. */
const HOST_UPDATER_MODULE = /(^|\/)paseo-updater(\.[cm]?[jt]sx?)?$/;
/** A module name that leads to `CHILD_RUN`. */
const CHILD_RUN_MODULE = /(^|\/)child-run(\.[cm]?[jt]sx?)?$/;
/** Names that run code made from a text (`eval`, `Function`) or load a built-in past the allowlist (`getBuiltinModule`). */
const DYNAMIC_CODE = new Set(["eval", "Function", "getBuiltinModule"]);
/** What a child may get for a stream: nothing, or a pipe its run reads. Never the daemon's output. */
const CHILD_STDIO = new Set(["ignore", "pipe"]);

/** Whether `node`, a stream in a child's `stdio` array, is `"ignore"` or `"pipe"`, or a choice between such. */
function isChildStdio(node: ts.Expression): boolean {
  if (ts.isStringLiteralLike(node)) return CHILD_STDIO.has(node.text);
  if (ts.isParenthesizedExpression(node)) return isChildStdio(node.expression);
  if (ts.isConditionalExpression(node)) return isChildStdio(node.whenTrue) && isChildStdio(node.whenFalse);
  return false;
}

/** Whether `node` is a call that loads a module: `require(…)` or `import(…)`. */
function isModuleLoad(node: ts.CallExpression): boolean {
  return (
    node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require")
  );
}

/** Whether `node`, a string, names the module of an import, an export, an `import x = require`, a `require` or an `import()`. */
function isModuleName(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if ((ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === node) return true;
  if (ts.isExternalModuleReference(p)) return true;
  return ts.isCallExpression(p) && p.arguments[0] === node && isModuleLoad(p);
}

/** Whether `node`, the module name of an import of `child_process`, imports a named `spawn` and nothing else (no type either). */
function importsOnlySpawn(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if (!ts.isImportDeclaration(p)) return false;
  const clause = p.importClause;
  if (
    clause === undefined ||
    clause.isTypeOnly ||
    clause.name !== undefined ||
    clause.namedBindings === undefined ||
    !ts.isNamedImports(clause.namedBindings)
  )
    return false;
  const [only, ...more] = clause.namedBindings.elements;
  return (
    only !== undefined &&
    more.length === 0 &&
    !only.isTypeOnly &&
    only.propertyName === undefined &&
    only.name.text === "spawn"
  );
}

/**
 * Whether `options`, the third argument of a `spawn`, is an object literal of plain named properties (no spread, no
 * name computed at run time, no getter) with one `env`, a call of `childEnv`, and one `stdio`, an array literal of
 * `"ignore"` and `"pipe"`.
 */
function isChildOptions(options: ts.Expression | undefined): boolean {
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return false;
  const named = options.properties.filter((p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p));
  if (named.length !== options.properties.length || named.some((p) => propertyName(p.name) === null)) return false;
  const value = (name: string) => {
    const found = named.filter((p) => propertyName(p.name) === name);
    return found.length === 1 && ts.isPropertyAssignment(found[0]!) ? found[0].initializer : undefined;
  };
  const env = value("env");
  const stdio = value("stdio");
  return (
    env !== undefined &&
    ts.isCallExpression(env) &&
    ts.isIdentifier(env.expression) &&
    env.expression.text === "childEnv" &&
    stdio !== undefined &&
    ts.isArrayLiteralExpression(stdio) &&
    stdio.elements.every(isChildStdio)
  );
}

/** Whether `node`, a module name, is that of an `import type` or an `export type`, which loads nothing. */
function importsTypesOnly(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if (ts.isImportDeclaration(p)) return p.importClause?.isTypeOnly === true;
  if (ts.isExportDeclaration(p)) return p.isTypeOnly;
  return false;
}

/**
 * Whether `node`, the module name of an import of `CHILD_RUN` in one of `CHILD_RUN_USERS`, imports by name only (no
 * namespace, no default, no re-export, no `require` or `import()`, each of which hands the whole module on), and
 * `runInGroup` under its own name.
 */
function importsChildRunByName(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if (!ts.isImportDeclaration(p)) return false;
  const clause = p.importClause;
  if (
    clause === undefined ||
    clause.name !== undefined ||
    clause.namedBindings === undefined ||
    !ts.isNamedImports(clause.namedBindings)
  )
    return false;
  return clause.namedBindings.elements.every(
    (e) => e.propertyName === undefined || e.propertyName.text !== "runInGroup",
  );
}

/** Whether `node` is a name in an import from or an export from `CHILD_RUN`: judged at the module's name. */
function isChildRunImportName(node: ts.Identifier): boolean {
  const p = node.parent;
  const from = ts.isImportSpecifier(p)
    ? p.parent.parent.parent.moduleSpecifier
    : ts.isExportSpecifier(p)
      ? p.parent.parent.moduleSpecifier
      : undefined;
  return from !== undefined && ts.isStringLiteral(from) && CHILD_RUN_MODULE.test(from.text);
}

/**
 * Whether `node`, a `runInGroup` outside `CHILD_RUN`, breaks the rule: anywhere but in one of `CHILD_RUN_USERS`, and
 * there anything but a direct call (so no re-export, no other name, no value handed on); its name in an import or
 * export from `CHILD_RUN` is judged at the module's name, and a member of an object, a type or a class named so is
 * none of it.
 */
function runInGroupBreaks(file: string, node: ts.Identifier): boolean {
  if (isMemberName(node) || isChildRunImportName(node)) return false;
  const p = node.parent;
  return !(CHILD_RUN_USERS.has(file) && ts.isCallExpression(p) && p.expression === node);
}

/** Whether `node` is a name in an import or in an export from a module: judged at the module's name. */
function isImportedName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    ts.isImportSpecifier(p) ||
    ts.isImportClause(p) ||
    ts.isNamespaceImport(p) ||
    (ts.isExportSpecifier(p) && p.parent.parent.moduleSpecifier !== undefined)
  );
}

/** Whether `node` names code made from a text, or a built-in loaded past the allowlist (`DYNAMIC_CODE`), as a value. */
function isDynamicCode(node: ts.Identifier): boolean {
  if (!DYNAMIC_CODE.has(node.text) || isMemberName(node)) return false;
  const p = node.parent;
  if (ts.isTypeReferenceNode(p) || ts.isExpressionWithTypeArguments(p)) return false;
  // A member of something else named so is none of these; `getBuiltinModule` is one on any object.
  if (ts.isPropertyAccessExpression(p) && p.name === node)
    return node.text === "getBuiltinModule" || isGlobalObject(p.expression);
  return true;
}

/**
 * What in `code`, a file the plugin ships, breaks the rule of the shipped code: a Node built-in imported other than
 * from `SHIPPED_BUILTINS` (so `child_process` anywhere but in `CHILD_RUN`, and there other than as a named `spawn`),
 * a package imported for more than its types other than from `SHIPPED_PACKAGES`, a module loaded by a name made at
 * run time, `CHILD_RUN` used outside `CHILD_RUN_USERS` (by its module's name or by `runInGroup`) or in them other
 * than by named imports (`importsChildRunByName`) and direct calls of `runInGroup` (`runInGroupBreaks`), in
 * `CHILD_RUN` a `spawn` other than one called directly with the options `isChildOptions` takes, or a second one, and
 * code made from a text (`isDynamicCode`). An allowlist, so no starter of children is within reach outside
 * `CHILD_RUN`: Node's defaults (`fork` without `silent`, `execSync` without `stdio`) hand a child the daemon's error
 * output, and its `env` the daemon's NODE_V8_COVERAGE.
 */
function shippedCodeBreaks(file: string, code: string): string[] {
  const source = parseSource(file, code);
  let spawns = 0;
  const breaks = (node: ts.Node): boolean => {
    if (ts.isStringLiteralLike(node) && isModuleName(node)) {
      if (CHILD_RUN_MODULE.test(node.text)) return !CHILD_RUN_USERS.has(file) || !importsChildRunByName(node);
      if (node.text.startsWith("./") || node.text.startsWith("../")) return false;
      if (!isBuiltin(node.text)) return !SHIPPED_PACKAGES.has(node.text) && !importsTypesOnly(node);
      const name = node.text.replace(/^node:/, "");
      if (name === "child_process") return (file !== CHILD_RUN && file !== HOST_UPDATER) || !importsOnlySpawn(node);
      return !SHIPPED_BUILTINS.has(name);
    }
    if (ts.isCallExpression(node) && isModuleLoad(node))
      return !(node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!));
    if (!ts.isIdentifier(node)) return false;
    if (isDynamicCode(node)) return true;
    if (node.text === "runInGroup") return file !== CHILD_RUN && runInGroupBreaks(file, node);
    if (file !== CHILD_RUN || node.text !== "spawn" || isMemberName(node) || isImportedName(node)) return false;
    const p = node.parent;
    // A member named spawn is none of the module's; a name declared by its use, or a type, starts nothing.
    const declares =
      (ts.isBindingElement(p) || ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p)) &&
      p.name === node;
    if ((ts.isPropertyAccessExpression(p) && p.name === node) || declares || ts.isTypeQueryNode(p)) return false;
    if (ts.isCallExpression(p) && p.expression === node && isChildOptions(p.arguments[2])) return ++spawns > 1;
    return true;
  };
  return nodesIn(source)
    .filter(breaks)
    .map((node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`);
}

/**
 * What breaks the log rule in `code` (a file of the daemon's code): a way to the console or the process's
 * output anywhere but in the sink `logSink` of server/plugin.ts (by name, through the global object, an
 * import of `console` or `process`, a member of `process` not in `PROCESS_SILENT`, a write to file
 * descriptor 1 or 2 or a path to them or a stream opened on them by its `fd`, and in server/plugin.ts a read of
 * the writer handed in, `deps.log`, other than as `logSink`'s argument; a child: `shippedCodeBreaks`). What a log
 * line holds is the type's to hold: the sink and every `log` take only a `LogText` (server/log-text.ts).
 */
function logRuleBreaks(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const found: string[] = [];
  for (const node of nodesIn(source)) {
    const at = () => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`;
    if (reachesOutput(file, node)) found.push(at());
  }
  return found;
}

test("source check: in the daemon's code only the log sink reaches the console or process output", () => {
  const daemon = shippedSources().filter(
    ([file]) => file.startsWith("server/") || file.startsWith("shared/") || file === "index.server.ts",
  );
  assert.ok(daemon.some(([file]) => file === "index.server.ts"));
  assert.deepEqual(
    daemon.flatMap(([file, code]) => logRuleBreaks(file, code)),
    [],
  );
});

test("source check: the shipped code imports only the allowed built-ins and packages, starts a program only by the one spawn in server/child-run.ts, and runs no code made from a text", () => {
  const shipped = shippedSources();
  assert.ok(
    shipped.some(([file]) => file === "index.server.ts") && shipped.some(([file]) => file === "index.client.tsx"),
  );
  assert.deepEqual(
    shipped.flatMap(([file, code]) => shippedCodeBreaks(file, code)),
    [],
  );
  // The one spawn is there: a run starts nowhere else.
  const [, childRun] = shipped.find(([file]) => file === CHILD_RUN)!;
  const spawns = nodesIn(parseSource(CHILD_RUN, childRun)).filter(
    (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "spawn",
  );
  assert.equal(spawns.length, 1);
});

test("source check: no file of the daemon's code loads box mode's updater", () => {
  const daemon = shippedSources().filter(
    ([file]) => file.startsWith("server/") || file.startsWith("shared/") || file === "index.server.ts",
  );
  assert.ok(daemon.some(([file]) => file === "index.server.ts"));
  const loads = daemon.flatMap(([file, code]) => {
    const source = parseSource(file, code);
    return (
      nodesIn(source)
        // A module loaded by a name made at run time is refused by the check of the shipped code already.
        .filter((node) => ts.isStringLiteralLike(node) && isModuleName(node) && HOST_UPDATER_MODULE.test(node.text))
        .map((node) => `${file}: ${node.getText()}`)
    );
  });
  assert.deepEqual(loads, []);
  // The check finds each way to load it.
  const found = (code: string) =>
    nodesIn(parseSource("server/x.ts", code)).filter(
      (node) => ts.isStringLiteralLike(node) && isModuleName(node) && HOST_UPDATER_MODULE.test(node.text),
    ).length;
  assert.equal(found('import { createUpdater } from "../box-mode/paseo-updater.mjs";'), 1);
  assert.equal(found('export * from "../box-mode/paseo-updater";'), 1);
  assert.equal(found('const u = await import("../box-mode/paseo-updater.mjs");'), 1);
  assert.equal(found('const u = require("../box-mode/paseo-updater.mjs");'), 1);
  assert.equal(found('import { x } from "./paseo-updater-text";'), 0);
});

test("source check of the log lines: it finds each way to the console or process output", () => {
  const breaks = (code: string, file = "server/x.ts") => logRuleBreaks(file, code).length;
  // The console, by any way to it.
  assert.equal(breaks('console.error("a");'), 1);
  assert.equal(breaks("const { log: say } = console;"), 1);
  assert.equal(breaks("globalThis.console.log(m);"), 1);
  assert.equal(breaks('globalThis["console"].log(m);'), 1);
  assert.equal(breaks('import { log as say } from "node:console";'), 1);
  assert.equal(breaks('const c = require("console");'), 1);
  assert.equal(breaks('console.log("a");', "shared/x.ts"), 1);
  assert.equal(breaks('console.log("a");', "index.server.ts"), 1);
  assert.equal(breaks("function logSink() { return console.log; }"), 1);
  assert.equal(breaks("function logSink() { return (m) => console.log(`[agentbox] ${m}`); }", "server/plugin.ts"), 0);
  assert.equal(breaks("function other() { console.log(m); }", "server/plugin.ts"), 1);
  // The process's output, by any way to it; only its members on the list of those that do not write stay open.
  assert.equal(breaks('process.stderr.write("a");'), 1);
  assert.equal(breaks('process["stdout"].write("a");'), 1);
  assert.equal(breaks("const { stdout } = process;"), 1);
  assert.equal(breaks("const p = process; p.stdout.write(m);"), 1);
  assert.equal(breaks("globalThis.process.stdout.write(m);"), 1);
  assert.equal(breaks('import { stderr } from "node:process";'), 1);
  assert.equal(breaks('import * as proc from "process";'), 1);
  assert.equal(breaks("writeSync(2, m);"), 1);
  assert.equal(breaks("fs.writeSync(1, m);"), 1);
  assert.equal(breaks('createWriteStream("/dev/stderr");'), 1);
  assert.equal(breaks("process.emitWarning(m);"), 1);
  assert.equal(breaks("process._rawDebug(m);"), 1);
  assert.equal(breaks('process.emit("warning", m);'), 1);
  assert.equal(breaks("process.kill(-pid); const env = process.env; const uid = process.getuid?.();"), 0);
  assert.equal(breaks("child.stdout.on(m); const o = { process: 1 }; interface I { process: number }"), 0);
  // A stream opened on the daemon's output by its file descriptor. A child: the next test.
  assert.equal(breaks("createWriteStream(null, { fd: 2 });"), 1);
  assert.equal(breaks("createWriteStream(null, { fd: 1 });"), 1);
  assert.equal(breaks("createWriteStream(null, { fd: handle });"), 0);
  assert.equal(breaks('createWriteStream("/dev/fd/1");'), 1);
  assert.equal(breaks('appendFileSync("/dev/fd/2", m);'), 1);
  // The writer handed in reaches the log only through the sink.
  assert.equal(breaks("const log = logSink(deps.log);", "server/plugin.ts"), 0);
  assert.equal(breaks('deps.log?.("a");', "server/plugin.ts"), 1);
  assert.equal(breaks("const write = deps.log;", "server/plugin.ts"), 1);
  assert.equal(breaks('deps["log"]("a");', "server/plugin.ts"), 1);
  assert.equal(breaks("const { log: write } = deps;", "server/plugin.ts"), 1);
  assert.equal(breaks("const log = logSink(other(deps.log));", "server/plugin.ts"), 1);
});

/** Every file kind the plugin ships, and the modules that start or use child processes. */
const SHIPPED_FILES = [
  "server/x.ts",
  "server/switchboard/x.ts",
  "shared/x.ts",
  "client/x.tsx",
  "index.server.ts",
  "index.client.tsx",
  "server/box-command.ts",
  "server/paseo-cli.ts",
  "server/child-run.ts",
];

test("source check of the shipped code: a Node built-in only from the allowlist, child_process only in server/child-run.ts as a named spawn", () => {
  const breaks = (code: string, file = "server/x.ts") => shippedCodeBreaks(file, code).length;
  // The built-ins the plugin uses, by either name and any form, in any file.
  const allowed = ["crypto", "fs", "fs/promises", "http", "net", "os", "path"];
  for (const file of SHIPPED_FILES) {
    assert.equal(
      breaks(
        'import { join } from "node:path"; import { readFile } from "node:fs/promises"; import { readFileSync } from "fs";',
        file,
      ),
      0,
      file,
    );
    assert.equal(
      breaks(
        'import { createHash } from "crypto"; import * as os from "node:os"; import http from "node:http"; const p = await import("node:path");',
        file,
      ),
      0,
      file,
    );
    assert.equal(breaks('import { BlockList, isIP } from "node:net";', file), 0, file);
  }
  // Every other built-in Node has, by either name and any import form: so also cluster and worker_threads, whose
  // workers write to the daemon's output, util, whose debuglog writes to its error output, vm, wasi and module.
  const forms = (name: string) => [
    `import m from "${name}";`,
    `import * as m from "${name}";`,
    `import { x } from "${name}";`,
    `const m = require("${name}");`,
    `const m = await import("${name}");`,
    `export * from "${name}";`,
    `export { x } from "${name}";`,
    `import m = require("${name}");`,
  ];
  const others = builtinModules.filter(
    (name) => !allowed.includes(name.replace(/^node:/, "")) && name.replace(/^node:/, "") !== "child_process",
  );
  for (const name of [
    "cluster",
    "worker_threads",
    "util",
    "vm",
    "wasi",
    "module",
    "inspector",
    "node:test",
    "node:sqlite",
  ])
    assert.ok(builtinModules.includes(name), name);
  for (const name of others) {
    for (const spelled of name.startsWith("node:") ? [name] : [name, `node:${name}`]) {
      for (const form of forms(spelled)) assert.equal(breaks(form), 1, form);
    }
  }
  for (const name of ["cluster", "node:worker_threads", "node:util", "node:vm", "wasi"]) {
    for (const file of SHIPPED_FILES) assert.equal(breaks(`import m from "${name}";`, file), 1, `${name} in ${file}`);
  }
  // child_process, anywhere else, by any form.
  for (const file of SHIPPED_FILES.filter((f) => f !== "server/child-run.ts")) {
    for (const name of ["child_process", "node:child_process"]) {
      for (const form of [...forms(name), `import { spawn } from "${name}";`])
        assert.equal(breaks(form, file), 1, `${form} in ${file}`);
    }
  }
  // In server/child-run.ts, only a named spawn: Node's defaults (fork without silent, execSync without stdio) hand a
  // child the daemon's output, and the module hands out no process (no type of it either).
  const inChildRun = (code: string) => breaks(code, "server/child-run.ts");
  assert.equal(inChildRun('import { spawn } from "node:child_process";'), 0);
  assert.equal(inChildRun('import { spawn } from "child_process";'), 0);
  assert.equal(inChildRun('import { spawn, type ChildProcess } from "node:child_process";'), 1);
  assert.equal(inChildRun('import type { ChildProcess } from "node:child_process";'), 1);
  assert.equal(inChildRun('import { fork } from "node:child_process"; fork("m.js");'), 1);
  assert.equal(inChildRun('import { execSync } from "child_process"; execSync("ls");'), 1);
  assert.equal(inChildRun('import { execFile } from "node:child_process";'), 1);
  assert.equal(inChildRun('import { spawnSync } from "node:child_process";'), 1);
  assert.equal(inChildRun('import { spawn as run } from "node:child_process";'), 1);
  assert.equal(inChildRun('import cp from "node:child_process";'), 1);
  assert.equal(inChildRun('import * as cp from "node:child_process";'), 1);
  assert.equal(inChildRun('const cp = require("child_process");'), 1);
  assert.equal(inChildRun('const { spawn } = await import("node:child_process");'), 1);
  assert.equal(inChildRun('export * from "node:child_process";'), 1);
  assert.equal(inChildRun('export { spawn } from "node:child_process";'), 1);
});

test("source check of the shipped code: one spawn, in server/child-run.ts, with the env of childEnv and ignore or pipe; only the two runners use that module", () => {
  const breaks = (code: string, file = "server/child-run.ts") => shippedCodeBreaks(file, code).length;
  const allowed = 'import { spawn } from "node:child_process"; ';
  const env = "env: childEnv(daemonEnv, names)";
  // As it is: one spawn, its env made by childEnv, its stdio an array of "ignore" and "pipe", or a choice between the two.
  assert.equal(
    breaks(
      `${allowed}spawn(p, a, { cwd: "/", ${env}, detached: true, stdio: ["ignore", "pipe", s ? "pipe" : "ignore"] });`,
    ),
    0,
  );
  assert.equal(breaks(`${allowed}spawn(p, a, { "env": childEnv(e, n), "stdio": ["pipe", "pipe", "pipe"] });`), 0);
  // The env only as childEnv makes it: Node adds a variable of the daemon's to any other.
  const io = 'stdio: ["ignore", "pipe", "pipe"]';
  assert.equal(breaks(`${allowed}spawn(p, a, { ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: process.env, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: options.env, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: { PATH: p }, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: childEnv, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: wrap(childEnv(e, n)), ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, env: process.env });`), 1);
  // Exactly one spawn.
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io} }); spawn(q, a, { ${env}, ${io} });`), 1);
  // The stdio a literal array of "ignore" and "pipe", in an options object of plain named properties.
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, "stdio": "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "inherit", "pipe"] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "pipe", 2] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: [0, 1, "pipe"] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "pipe", s ? "pipe" : "inherit"] });`), 1);
  assert.equal(breaks(`${allowed}const io = ["ignore", "pipe", "inherit"]; spawn(p, a, { ${env}, stdio: io });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "pipe", ...rest] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ...options, ${env}, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, ...options });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, [key]: "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, "stdio": "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, options);`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, detached: true });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a);`), 1);
  assert.equal(breaks(`${allowed}spawn(p, { ${env}, ${io} });`), 1);
  // A spawn handed on is a spawn called elsewhere, without the check.
  assert.equal(breaks(`${allowed}const run = spawn;`), 1);
  assert.equal(breaks(`${allowed}export { spawn };`), 1);
  assert.equal(breaks(`${allowed}spawn.call(null, p, a, { ${env}, stdio: "inherit" });`), 1);
  // Only the two runners use the module, and only they name its runInGroup.
  for (const file of ["server/box-command.ts", "server/paseo-cli.ts"]) {
    assert.equal(
      breaks('import { runInGroup, allowedVariables } from "./child-run"; runInGroup(spec);', file),
      0,
      file,
    );
  }
  for (const file of SHIPPED_FILES.filter(
    (f) => !["server/box-command.ts", "server/paseo-cli.ts", "server/child-run.ts"].includes(f),
  )) {
    assert.equal(breaks('import { runInGroup } from "./child-run";', file), 1, file);
    assert.equal(breaks('import { childEnv } from "../server/child-run.ts";', file), 1, file);
    assert.equal(breaks('const m = await import("./child-run");', file), 1, file);
    assert.equal(breaks('export { runInGroup as run } from "./child-run";', file), 1, file);
    assert.equal(breaks("runInGroup(spec);", file), 1, file);
    assert.equal(breaks('import * as c from "./child-run"; c.runInGroup(spec);', file), 2, file);
  }
});

test("source check of the shipped code: the two runners call runInGroup directly and hand it to no other module", () => {
  const named = 'import { runInGroup } from "./child-run"; ';
  for (const file of ["server/box-command.ts", "server/paseo-cli.ts"]) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    // As they do: the module by named imports, runInGroup under its own name, called directly.
    assert.equal(breaks(`${named}const run = runInGroup(spec);`), 0, file);
    assert.equal(
      breaks(
        'import { runInGroup, allowedVariables, type GroupRunEnd } from "../server/child-run.ts"; runInGroup(spec);',
      ),
      0,
      file,
    );
    // Handed on: re-exported, renamed, or a value under a name of its own.
    assert.equal(breaks('export { runInGroup } from "./child-run";'), 1, file);
    assert.equal(breaks('export { runInGroup as start } from "./child-run";'), 1, file);
    assert.equal(breaks('import { runInGroup as start } from "./child-run"; start(spec);'), 1, file);
    assert.equal(breaks(`${named}export { runInGroup };`), 1, file);
    assert.equal(breaks(`${named}export { runInGroup as start };`), 1, file);
    assert.equal(breaks(`${named}export const start = runInGroup;`), 1, file);
    assert.equal(breaks(`${named}export default runInGroup;`), 1, file);
    assert.equal(breaks(`${named}const start = runInGroup; start(spec);`), 1, file);
    assert.equal(breaks(`${named}const o = { runInGroup };`), 1, file);
    assert.equal(breaks(`${named}go(runInGroup);`), 1, file);
    assert.equal(breaks(`${named}runInGroup.call(null, spec);`), 1, file);
    // The module by named imports only: a namespace, a default, a run-time import or a re-export hands on all of it.
    assert.equal(breaks('import * as c from "./child-run"; export { c };'), 1, file);
    assert.equal(breaks('import * as c from "./child-run"; c.runInGroup(spec);'), 2, file);
    assert.equal(breaks('import c from "./child-run";'), 1, file);
    assert.equal(breaks('const c = await import("./child-run");'), 1, file);
    assert.equal(breaks('import c = require("./child-run");'), 1, file);
    assert.equal(breaks('export * from "./child-run";'), 1, file);
  }
  // Any other module, also through a runner.
  for (const file of SHIPPED_FILES.filter(
    (f) => !["server/box-command.ts", "server/paseo-cli.ts", "server/child-run.ts"].includes(f),
  )) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    assert.equal(breaks('import { runInGroup as start } from "./box-command"; start(spec);'), 1, file);
    assert.equal(breaks('import { runInGroup } from "./paseo-cli";'), 1, file);
    assert.equal(breaks('export { runInGroup } from "./box-command";'), 1, file);
    assert.equal(breaks('import runInGroup from "./paseo-cli";'), 1, file);
  }
});

test("source check of the shipped code: a package only from the allowlist, any other only for its types, so no starter of Paseo's server SDK", () => {
  for (const file of SHIPPED_FILES) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    // The packages the plugin uses, the plugin's own modules, and any module for its types alone.
    assert.equal(
      breaks(
        'import { defineRpc } from "@getpaseo/plugin"; import { usePaseo } from "@getpaseo/plugin/client"; import { Modal } from "@getpaseo/plugin/client/ui"; import { useQuery } from "@tanstack/react-query"; import { useState } from "react"; import { View } from "react-native"; import { z } from "zod";',
      ),
      0,
      file,
    );
    assert.equal(
      breaks(
        'import type { PluginServerContext } from "@getpaseo/plugin/server"; import type { UsageReport } from "@getpaseo/plugin/server/usage"; export type { X } from "@getpaseo/plugin/server";',
      ),
      0,
      file,
    );
    assert.equal(breaks('import { a } from "./a"; import { b } from "../shared/b"; export * from "./c";'), 0, file);
    // Paseo's server SDK starts programs with Node's defaults (spawnProcess, execCommand, runAcpProvider): none of its
    // values, in any form; and no package off the list.
    for (const form of [
      'import { spawnProcess, execCommand } from "@getpaseo/plugin/server";',
      'import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";',
      'import * as sdk from "@getpaseo/plugin/server";',
      'import { runAcpProvider } from "@getpaseo/plugin/server/acp";',
      'export { spawnProcess } from "@getpaseo/plugin/server";',
      'export * from "@getpaseo/plugin/server";',
      'const { execCommand } = await import("@getpaseo/plugin/server");',
      'const sdk = require("@getpaseo/plugin/server");',
      'import sdk = require("@getpaseo/plugin/server");',
      'import "@getpaseo/plugin/internal/windows-command";',
      'import { execa } from "execa";',
      'import spawn from "cross-spawn";',
      'import { z } from "zod/v4";',
    ]) {
      assert.equal(breaks(form), 1, `${form} in ${file}`);
    }
  }
});

test("source check of the shipped code: no dynamic code: eval, Function, process.getBuiltinModule, vm, a module loaded by a name made at run time", () => {
  for (const file of SHIPPED_FILES) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    assert.equal(breaks("eval(code);"), 1, file);
    assert.equal(breaks("globalThis.eval(code);"), 1, file);
    assert.equal(breaks("const run = eval;"), 1, file);
    assert.equal(breaks("(0, eval)(code);"), 1, file);
    assert.equal(breaks('new Function("a", "return a");'), 1, file);
    assert.equal(breaks('Function("return 1")();'), 1, file);
    assert.equal(breaks("const F = Function;"), 1, file);
    assert.equal(breaks('new globalThis.Function("return 1");'), 1, file);
    assert.equal(breaks("process.getBuiltinModule(name);"), 1, file);
    assert.equal(breaks('globalThis.process.getBuiltinModule("fs");'), 1, file);
    assert.equal(breaks("const { getBuiltinModule } = process;"), 1, file);
    assert.equal(breaks('import vm from "node:vm"; vm.runInThisContext(code);'), 1, file);
    assert.equal(breaks("const m = await import(name);"), 1, file);
    assert.equal(breaks("const m = require(name);"), 1, file);
    assert.equal(breaks("const m = await import(`node:${name}`);"), 1, file);
    // The same names as members of something else, or as a type, are no code.
    assert.equal(
      breaks(
        "const o = { eval: true, Function: 1 }; interface I { eval: boolean; getBuiltinModule(): void } let f: Function; x.eval(); y.Function;",
      ),
      0,
      file,
    );
  }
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
  assert.deepEqual((await secondOpen).env, first.env, "with the current session");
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
  assert.deepEqual(second.env, first.env, "the current session serves this launch");
  await settle(100);
  const third = await h.runHook("agent.open.before", { request: openIn({ agentId: "a3" }) });
  assert.notDeepEqual(third.env, first.env);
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
  await stopOnManualClock(stop, advance);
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
  const fetched = () => logs.filter((l) => l.startsWith("fetched a session for project prj-a")).length;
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
  const { h, stop, logs } = start({ defaultServices: ["test-b"] }, { hookBudgetMs: 400 });
  await settle();
  assert.ok(
    sessionOf(await h.runHook("agent.open.before", { request: openIn({ agentId: "b1", workspaceId: "ws-b" }) })),
  );
  mock.delays = { "/api/v1/agent-vault/sessions": 1000 }; // Infisical hangs on prj-a's session request
  const a1 = h.runHook("agent.open.before", { request: openIn({ agentId: "a1" }) });
  await sessionAsked(2);
  const t0 = Date.now();
  const revoke = h.rpc("agentbox.revoke", { projectId: "prj-a" }).then((r: unknown) => ({ r, ms: Date.now() - t0 }));
  await settle(50);
  // prj-b has a valid session; it needs no Infisical call.
  const b2 = await h.runHook("agent.open.before", { request: openIn({ agentId: "b2", workspaceId: "ws-b" }) });
  assert.ok(sessionOf(b2), `prj-b got no session: ${logs.filter((l) => l.includes("ws-b")).join("; ")}`);
  assert.equal(sessionOf(await a1), undefined, "prj-a's start ran out of time");
  const { r, ms } = await revoke;
  assert.ok(ms >= 800, "the revoke waited for prj-a's session request");
  assert.deepEqual(r, { revoked: 1, failed: 0 });
  mock.delays = {};
  assert.equal(mock.activeSessions().length, 1, "only prj-b's session is left");
  await stop();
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
  assert.equal(mock.activeSessions().length, 0, "the current connection's check revoked it");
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
  assert.equal(sessionOf(await h.runHook("agent.open.before", { request: openIn() })), undefined);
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
