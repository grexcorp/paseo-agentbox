import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createPlugin, type TimeLimitPurpose } from "../server/plugin";
import { forgetRefusedLogins, InfisicalClient } from "../server/infisical";
import { logLine, outside } from "../server/log-text";
import { fetchProxyCa } from "../server/proxy-ca";
import { DataFolder } from "../server/data-dir";
import { DeadlineError } from "../server/deadline";
import { LeaseEndedError, LockWaitAbortedError } from "../server/host-lock";
import {
  errorText,
  PASEO_CALLS,
  PluginStop,
  RPC_FAILED,
  RpcError,
  type PaseoCalls,
  type RpcHandle,
} from "../server/stop";
import {
  CLI_LIMITS,
  scheduleCreateArgv,
  scheduleDeleteArgv,
  scheduleListArgv,
  type PaseoCli,
} from "../server/paseo-cli";
import { createSwitchboard } from "../server/switchboard/index";
import { catalogRpc, proxyCaRpc, statusRpc, testConnectionRpc } from "../shared/rpc";
import { settingsDefinition } from "../shared/settings";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import type { CheckAnswer } from "../shared/claude-model";
import type { ClaudeSettings } from "../shared/claude-settings";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "./mock-infisical";
import {
  createHarness,
  mockClient,
  noAnswer,
  openRequest,
  replaceSettingsRead,
  settle,
  until,
  waitAsLongAgain,
  boundChecked,
  type PluginApi,
  type SettingsState,
} from "./harness";
import { isRunnableFunction, nodesIn, parseSource } from "./source-code";
import { installFakePaseo } from "./switchboard/fake-paseo";
import { messageOf } from "../shared/one-line";

/*
 * Invariants P1-P3: once the plugin's stop has begun, no RPC or hook starts work, and nothing, also
 * work under way, changes Paseo or sends a notification; work one began before it ends before the
 * stop does; once the stop is over, nothing lands. See invariants P1 to P3.
 */

/** What every RPC answers once the plugin stopped. */
const STOPPED = "The plugin stopped";

const FIXTURES = join(import.meta.dirname, "fixtures");
/** Node's folder, so the box command's `#!/usr/bin/env node` finds it with the allowed PATH alone. */
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;

let mock: MockInfisical;

before(async () => {
  mock = await new MockInfisical().start();
});
after(async () => {
  await mock.stop();
});
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [{ name: "test-b", hostPattern: "postman-echo.com", bundles: ["bundle-b"] }];
  mock.sessions = [];
  mock.calls = [];
  mock.delays = {};
  mock.failAll = null;
  mock.caPem = null;
});

/** Every file below `dir`, with a hash of its content and its mode, so any write or deletion shows. */
function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else out[path] = `${statSync(path).mode} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    }
  };
  walk(dir);
  return out;
}

/** How many times the box command started: box-hang-noted.mjs notes each start in `dir`. */
function boxStarts(dir: string): number {
  try {
    return readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

function start(extra: Parameters<typeof createPlugin>[1] = {}, claude: Partial<ClaudeSettings> = {}) {
  const boxDir = mkdtempSync(join(tmpdir(), "av-box-"));
  const h = createHarness(
    { infisicalUrl: mock.url, defaultServices: ["test-b"] },
    {
      gatewayUrl: "http://127.0.0.1:9/account/{account}",
      probe: false,
      providers: ["codex"],
      accounts: [
        { name: "a", label: "Personal", tokenCreated: "", autoSelect: true },
        { name: "b", label: "Second", tokenCreated: "", autoSelect: true },
      ],
      activeAccount: "a",
      ...claude,
    },
  );
  h.workspaces.set("ws-a", { id: "ws-a", projectId: "prj-a", projectDisplayName: "Alpha" });
  h.workspaces.set("ws-fork", { id: "ws-fork", projectId: "prj-a", projectDisplayName: "Alpha" });
  const logs: string[] = [];
  const probes: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: { AGENT_VAULT_BOX_COMMAND: join(FIXTURES, "box-hang-noted.mjs"), PATH, XDG_RUNTIME_DIR: boxDir },
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    every: () => () => undefined,
    later: () => () => undefined,
    claudeProbe: async (url) => {
      probes.push(url);
      return { status: 200, headers: {} };
    },
    ...extra,
  });
  return { h, stop, logs, probes, boxDir };
}

const untrustedFork = {
  workspace: {
    id: "ws-fork",
    projectId: "prj-a",
    cwd: "/",
    name: null,
    archivedAt: null,
    untrusted: true,
    metadata: {},
  },
};

test("P1: after a stop, every RPC answers that the plugin stopped and starts no work", async () => {
  const { h, stop, probes, boxDir } = start();
  await settle(200);
  // Work each RPC would find: an agent with a session and a Claude account, then on the wrong
  // account; an untrusted workspace; the box list.
  assert.ok(await h.runHook("agent.open.before", { request: openRequest() }));
  await h.runHook("workspace.create.after", untrustedFork);
  h.setClaudeSettings({ activeAccount: "b" });
  await settle();
  await stop();
  await settle();

  const before = {
    infisical: mock.calls.length,
    files: files(h.dir),
    reloaded: [...h.reloaded],
    metadata: h.metadataWrites.length,
    changes: h.changes.length,
    probes: probes.length,
  };
  const names = h.rpcNames();
  // Every RPC the plugin registers, including the Claude accounts' and the box list.
  for (const name of [
    "agent-vault.status",
    "agent-vault.credentials.save",
    "agent-vault.claude.reopen",
    "agent-vault.boxes",
  ]) {
    assert.ok(names.includes(name), `${name} is registered`);
  }
  // One input with the fields of every RPC's input; the stop answers before an input is read.
  const input = {
    projectId: "prj-a",
    workspaceId: "ws-fork",
    refresh: true,
    dismissChange: true,
    clientId: "id-after-stop",
    clientSecret: "secret-after-stop",
    account: "a",
  };
  for (const name of names) {
    await assert.rejects(
      Promise.resolve().then(() => h.rpc(name, input)),
      (error: Error) => error.message === STOPPED,
      `${name} answers that the plugin stopped`,
    );
  }
  // Paseo's usage cards read through the usage source, as through an RPC.
  const usageSource = h.usageSource();
  await assert.rejects(
    usageSource.discover({ kind: "global" }),
    (error: Error) => error.message === STOPPED,
    "usage discovery",
  );
  await assert.rejects(usageSource.fetch({ account: "a" }), (error: Error) => error.message === STOPPED, "usage read");
  await settle(500);
  assert.equal(mock.calls.length, before.infisical, "no request to Infisical");
  assert.deepEqual(files(h.dir), before.files, "no file written or deleted");
  assert.deepEqual(h.reloaded, before.reloaded, "no agent reloaded");
  assert.equal(h.metadataWrites.length, before.metadata, "no workspace metadata written");
  assert.equal(h.changes.length, before.changes, "no agent created, archived or given metadata, no workspace archived");
  assert.equal(probes.length, before.probes, "no Claude account checked");
  assert.equal(boxStarts(boxDir), 0, "no box command started");
});

test("S6: an RPC whose handler throws an Infisical error carrying a secret answers its text without the secret", async () => {
  const h = createHarness({});
  const lines: string[] = [];
  const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
  // A gateway that repeats the login, secret and client ID in it: `toError` takes them out of the error's text.
  host.handle(statusRpc, async () => {
    mock.loginEcho = true;
    try {
      await new InfisicalClient({
        baseUrl: mock.url,
        projectId: PROJECT_ID,
        readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
      }).checkLogin();
    } finally {
      mock.loginEcho = false;
    }
    assert.fail("the echoed login is refused");
  });
  await assert.rejects(h.rpc(statusRpc.name, {}), (error: Error) => {
    assert.ok(error.message.startsWith("Login to Infisical failed"), error.message);
    assert.ok(!error.message.includes(CLIENT_SECRET), error.message);
    assert.ok(!error.message.includes(CLIENT_ID), error.message);
    return true;
  });
  assert.deepEqual(lines, [], "Infisical's answer is no failure of the plugin");
});

test("S6: an RPC whose handler throws another error carrying a secret answers a fixed text and logs its class", async () => {
  const h = createHarness({});
  const lines: string[] = [];
  const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
  host.handle(statusRpc, () => {
    throw Object.assign(new Error(`read ${CLIENT_SECRET}`), { code: "ENOENT" });
  });
  await assert.rejects(h.rpc(statusRpc.name, {}), (error: Error) => {
    assert.equal(error.message, RPC_FAILED);
    return true;
  });
  assert.deepEqual(lines, ["agent-vault.status failed: error (ENOENT)"]);
});

test("an RPC whose handler throws a DeadlineError answers that the time limit ran out", async () => {
  const h = createHarness({});
  const lines: string[] = [];
  const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
  host.handle(statusRpc, () => {
    throw new DeadlineError(0);
  });
  await assert.rejects(h.rpc(statusRpc.name, {}), (error: Error) => error.message === "The time limit ran out");
  assert.deepEqual(lines, [], "a time limit that ran out is no failure of the plugin");
});

test("an RPC that fails with an RpcError answers its text, made by the builders of server/log-text.ts", async () => {
  const h = createHarness({});
  const lines: string[] = [];
  const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
  host.handle(statusRpc, () => {
    throw new RpcError(logLine`The settings are not loaded yet`);
  });
  await assert.rejects(
    h.rpc(statusRpc.name, {}),
    (error: Error) => error.message === "The settings are not loaded yet",
  );
  assert.deepEqual(lines, [], "an RPC's failure on purpose is no failure of the plugin");
  // @ts-expect-error an RPC's error text is a LogText, not a string.
  void new RpcError("The settings are not loaded yet");
});

test("an error field of an answer takes only a LogText: a string fails the typecheck, the app reads the same text", () => {
  // Never called: the handlers below are checked by the typecheck alone.
  const handle: RpcHandle = () => {};
  const made = logLine`The proxy is not reachable at ${outside("https://proxy.example.com")}`;
  const plain = String(made);
  const status = {
    projectId: "p",
    assigned: [],
    usable: [],
    dropped: [],
    conflicts: [],
    session: null,
    liveSessions: 0,
    restartNeeded: null,
    untrusted: false,
  };
  handle(statusRpc, () => ({ ...status, lastError: { message: made, at: "now" } }));
  // @ts-expect-error a session's last error is a LogText, not a string.
  handle(statusRpc, () => ({ ...status, lastError: { message: plain, at: "now" } }));
  const catalog = { services: [], fetchedAt: null, configProblems: [], hostId: "h" };
  handle(catalogRpc, () => ({ ...catalog, error: made }));
  // @ts-expect-error the catalog's error is a LogText, not a string.
  handle(catalogRpc, () => ({ ...catalog, error: plain }));
  const ca = {
    mode: "missing" as const,
    path: null,
    fingerprint: null,
    validTo: null,
    fetchedAt: null,
    changed: null,
    plainHttp: false,
  };
  handle(proxyCaRpc, () => ({ ...ca, error: made }));
  // @ts-expect-error the proxy CA's error is a LogText, not a string.
  handle(proxyCaRpc, () => ({ ...ca, error: plain }));
  const step = { id: "proxy", label: "Proxy", status: "failed" as const };
  handle(testConnectionRpc, () => ({ ok: false, steps: [{ ...step, detail: made }], ranAt: "now" }));
  // @ts-expect-error a test step's detail is a LogText, not a string.
  handle(testConnectionRpc, () => ({ ok: false, steps: [{ ...step, detail: plain }], ranAt: "now" }));
  // The app parses the answer into the same text, as a string.
  const read: string | null = proxyCaRpc.output.parse({ ...ca, error: made }).error;
  assert.equal(read, plain);
  assert.throws(() => proxyCaRpc.output.parse({ ...ca, error: 5 }));
});

test("an answer's error field shows the fixed text of the plugin's own errors: data folder, time limit, host lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "av-errtext-"));
  symlinkSync(tmpdir(), join(dir, "linked"));
  const folder = new DataFolder(dir, new PluginStop());
  const refused = await folder.write(join(dir, "linked", "file"), "x", 0o600).then(
    () => assert.fail("a symlinked folder is refused"),
    (error: unknown) => error,
  );
  assert.equal(errorText(refused), `${join(dir, "linked")} is not a folder`);
  assert.equal(errorText(new DeadlineError(0)), "The time limit ran out");
  assert.equal(errorText(new LockWaitAbortedError()), "Gave up waiting for the host lock");
  assert.equal(errorText(new LeaseEndedError()), "The start ran out of time");
});

test("P2: an RPC under way when the stop begins ends before the stop does", async () => {
  const { h, stop } = start();
  await settle(200);
  await h.runHook("workspace.create.after", untrustedFork);
  await settle();
  // Paseo takes its time with the metadata, so allowing the workspace is still under way at the stop.
  const ref = h.paseo.workspaces.ref;
  h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async (patch: Record<string, unknown>) => {
      await settle(300);
      await ref(id).setMetadata(patch);
    },
  });
  const trusting = h.rpc("agent-vault.trust", { workspaceId: "ws-fork" });
  await settle(10);
  await stop();
  const atStop = files(h.dir);
  const untrustedAtStop = readFileSync(join(h.dir, "data", "untrusted.json"), "utf8");
  assert.deepEqual(await trusting, { ok: true });
  await settle(300);
  assert.equal(untrustedAtStop, "[]\n", "the workspace was allowed before the stop ended");
  assert.deepEqual(files(h.dir), atStop, "nothing written after the stop ended");
});

/** A stop that runs out of time at once: it waits for nothing, so only the work itself can refuse. */
const stopAtOnce: Parameters<typeof createPlugin>[1] = {
  timeLimit: (_ms, purpose) => {
    if (purpose !== "stop") return undefined;
    const ended = new AbortController();
    ended.abort();
    return ended.signal;
  },
};

test("P2: a credential change whose turn comes after the stop's revocations changes nothing", async () => {
  const { h, stop } = start(stopAtOnce);
  // The form stores the credentials only while no files are set by hand.
  h.setSettings({ clientIdFile: "", clientSecretFile: "" });
  await settle(200);
  const saving = h.rpc("agent-vault.credentials.save", { clientId: "id-new", clientSecret: "secret-new" });
  await stop();
  const answer = await saving.then(
    () => "saved",
    (error: unknown) => messageOf(error),
  );
  await settle(300);
  assert.equal(answer, STOPPED);
  assert.ok(!Object.keys(files(h.dir)).some((path) => path.includes("credentials")), "no credential file written");
});

test("P2: a connection test under way at the stop keeps no CA it fetches after the stop", async () => {
  mock.caPem = readFileSync(join(FIXTURES, "ca-a.pem"), "utf8");
  let asked!: () => void;
  const fetching = new Promise<void>((resolve) => (asked = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const { h, stop } = start({
    ...stopAtOnce,
    connectionTest: {
      // The test's CA arrives once the stop has ended.
      fetchCa: async (url, signal) => {
        asked();
        await released;
        return fetchProxyCa(url, signal);
      },
    },
  });
  h.setSettings({ proxyUrl: mock.url, caFile: "" });
  await settle(300);
  const testing = h.rpc("agent-vault.test-connection", {});
  await fetching;
  await stop();
  const atStop = files(h.dir);
  mock.caPem = readFileSync(join(FIXTURES, "ca-b.pem"), "utf8");
  release();
  await testing;
  await settle(300);
  assert.deepEqual(files(h.dir), atStop, "no CA written after the stop ended");
});

test("P2: allowing a workspace still under way when the stop ran out of time leaves it blocked", async () => {
  const { h, stop } = start(stopAtOnce);
  await settle(200);
  await h.runHook("workspace.create.after", untrustedFork);
  await settle();
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ref = h.paseo.workspaces.ref;
  h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async (patch: Record<string, unknown>) => {
      await released;
      await ref(id).setMetadata(patch);
    },
  });
  const trusting = h.rpc("agent-vault.trust", { workspaceId: "ws-fork" });
  await settle(10);
  await stop();
  const atStop = files(h.dir);
  release();
  const answer = await trusting.then(
    () => "allowed",
    (error: unknown) => messageOf(error),
  );
  await settle(300);
  assert.equal(answer, STOPPED);
  assert.deepEqual(files(h.dir), atStop, "the record of untrusted workspaces is as it was at the stop");
  assert.equal(readFileSync(join(h.dir, "data", "untrusted.json"), "utf8"), '["ws-fork"]\n');
});

/** One payload with the fields of every hook's payload, as P1's one input for every RPC. */
const anyHook = {
  request: openRequest({ agentId: "agent-2" }),
  workspace: {
    id: "ws-new",
    projectId: "prj-a",
    cwd: "/",
    name: null,
    archivedAt: null,
    untrusted: true,
    metadata: {},
  },
  agent: {
    id: "agent-1",
    workspaceId: "ws-a",
    parentAgentId: null,
    provider: "claude",
    cwd: "/p",
    title: null,
    background: false,
    metadata: {},
  },
  turnId: "turn-1",
  outcome: { kind: "failed", error: { message: "Claude AI usage limit reached" } },
};

test("P1: after a stop, every hook Paseo still calls does nothing", async () => {
  const { h, stop, probes, boxDir } = start();
  await settle(200);
  assert.ok(await h.runHook("agent.open.before", { request: openRequest() }));
  // Hooks Paseo dispatched before the plugin took them away.
  const hooks = h.hookHandlers();
  for (const name of ["agent.open.before", "workspace.create.after", "agent.turn.after", "agent.archive.after"]) {
    assert.ok(
      hooks.some(([n]) => n === name),
      `${name} is registered`,
    );
  }
  await stop();
  await settle();
  const before = {
    infisical: mock.calls.length,
    files: files(h.dir),
    reloaded: [...h.reloaded],
    sent: h.sent.length,
    metadata: h.metadataWrites.length,
    changes: h.changes.length,
    notifications: h.notifications.length,
    probes: probes.length,
  };
  for (const [name, handler] of hooks) {
    assert.equal(await handler(anyHook), undefined, `${name} leaves its request as it is`);
  }
  await settle(300);
  assert.equal(mock.calls.length, before.infisical, "no request to Infisical");
  assert.deepEqual(files(h.dir), before.files, "no file written or deleted");
  assert.deepEqual(h.reloaded, before.reloaded, "no agent reloaded");
  assert.equal(h.sent.length, before.sent, "no message sent");
  assert.equal(h.metadataWrites.length, before.metadata, "no workspace metadata written");
  assert.equal(h.changes.length, before.changes, "no agent created, archived or given metadata, no workspace archived");
  assert.equal(h.notifications.length, before.notifications, "no notification sent");
  assert.equal(probes.length, before.probes, "no Claude account checked");
  assert.equal(boxStarts(boxDir), 0, "no box command started");
});

test("P2: a hook under way when the stop begins ends before the stop does", async () => {
  // A failed turn whose handling moves the agent to another account and opens it again, after the stop began.
  const { h, stop, logs, asked, release } = await claudeAcrossStop();
  const ended: string[] = [];
  const handling = h.runHook("agent.turn.after", anyHook).then(() => void ended.push("hook"));
  await asked;
  const stopping = stop().then(() => void ended.push("stop"));
  await settle(50);
  assert.deepEqual(ended, [], "the stop waits for the hook under way");
  release();
  await Promise.all([handling, stopping]);
  const atStop = files(h.dir);
  await settle(300);
  assert.deepEqual(ended, ["hook", "stop"]);
  // The rule of P1: the reload it asks for once the stop has begun is refused, and the hook goes on to its end.
  assert.deepEqual(h.reloaded, [], "the reload asked for after the stop began was refused");
  assert.equal(h.sent.length, 0, "no message sent after the stop began");
  assert.ok(
    logs.some((line) => line.includes("could not be opened again and told to go on: error (PluginStoppedError)")),
    "the hook got the refusal as the error of its call",
  );
  assert.deepEqual(files(h.dir), atStop, "nothing written after the stop ended");
});

test("P2: recording an untrusted workspace under way when the stop begins ends before the stop does, with its record landed", async () => {
  const { h, stop } = start();
  // Paseo takes its time with the metadata the hook asked for, so the hook is still under way at the stop.
  let ask!: () => void;
  const asked = new Promise<void>((resolve) => (ask = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let askedAfterBegin = 0;
  const ref = h.paseo.workspaces.ref;
  h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async (patch: Record<string, unknown>) => {
      if (h.hookCount("workspace.create.after") === 0) askedAfterBegin++;
      ask();
      await released;
      await ref(id).setMetadata(patch);
    },
  });
  const ended: string[] = [];
  const recording = h.runHook("workspace.create.after", untrustedFork).then(() => void ended.push("hook"));
  await asked;
  const stopping = stop().then(() => void ended.push("stop"));
  assert.equal(h.hookCount("workspace.create.after"), 0, "the stop has begun");
  release();
  await Promise.all([recording, stopping]);
  assert.deepEqual(ended, ["hook", "stop"]);
  assert.equal(askedAfterBegin, 0, "no Paseo change asked for after the stop began");
  assert.equal(
    readFileSync(join(h.dir, "data", "untrusted.json"), "utf8"),
    '["ws-fork"]\n',
    "the record of the untrusted workspace landed before the stop was over",
  );
});

/** Time limits the test ends by hand with `end`, one for each of `purposes`; the others pass at their time. */
function handLimit(...purposes: TimeLimitPurpose[]) {
  const byHand = new Map(purposes.map((purpose) => [purpose, new AbortController()]));
  const timeLimit: NonNullable<Parameters<typeof createPlugin>[1]>["timeLimit"] = (_ms, purpose) =>
    byHand.get(purpose)?.signal;
  const end = (purpose: TimeLimitPurpose) => {
    const controller = byHand.get(purpose);
    assert.ok(controller, `the time limit of "${purpose}" is not ended by hand`);
    controller.abort();
  };
  return { end, timeLimit };
}

const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/** Holds Paseo's metadata writes until the test releases them. */
function holdMetadata(h: ReturnType<typeof createHarness>): () => void {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ref = h.paseo.workspaces.ref;
  h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async (patch: Record<string, unknown>) => {
      await released;
      await ref(id).setMetadata(patch);
    },
  });
  return release;
}

test("P3: a credential save under way when the stop ran out of time stores nothing after it", async () => {
  const { end, timeLimit } = handLimit("stop");
  const { h, stop } = start({ timeLimit });
  h.setSettings({ clientIdFile: "", clientSecretFile: "" });
  await settle(200);
  const stored = await h.rpc("agent-vault.credentials.save", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await settle(200);
  assert.ok(
    (await h.runHook("agent.open.before", { request: openRequest() }))?.env?.AGENT_VAULT_PROXY,
    "an agent has a session",
  );
  // Infisical takes its time with the revocation, so the save is inside its turn at the stop.
  mock.delays = { "/api/v1/agent-vault/sessions/": 1000 };
  const saving = h.rpc("agent-vault.credentials.save", { clientId: "id-new", clientSecret: "secret-new" }).then(
    () => "saved",
    (error: unknown) => messageOf(error),
  );
  await settle(50);
  const stopping = stop();
  await settle(50);
  end("stop");
  await stopping;
  const atStop = files(h.dir);
  const answer = await saving;
  await settle(300);
  assert.equal(answer, STOPPED);
  assert.deepEqual(files(h.dir), atStop, "no credential file written after the stop");
  assert.equal(readFileSync(stored.clientSecretFile, "utf8"), CLIENT_SECRET + "\n");
});

const HOUR = 3_600_000;
/** The usage headers of an account's check, as the gateway passes them on. */
function usage(fiveHour: number, week: number, status = 200): CheckAnswer {
  const now = Date.now();
  return {
    status,
    headers: {
      "anthropic-ratelimit-unified-5h-utilization": String(fiveHour),
      "anthropic-ratelimit-unified-5h-reset": String(Math.round((now + 2 * HOUR) / 1000)),
      "anthropic-ratelimit-unified-7d-utilization": String(week),
      "anthropic-ratelimit-unified-7d-reset": String(Math.round((now + 72 * HOUR) / 1000)),
      "anthropic-ratelimit-unified-status": status === 429 ? "rejected" : "allowed",
    },
  };
}

test("P3: a failed turn handled across the stop moves no agent after it", async () => {
  const answers: Record<string, CheckAnswer> = { a: usage(0.4, 0.6), b: usage(0.2, 0.3) };
  const { h, stop } = start(
    {
      ...stopAtOnce,
      claudeProbe: async (url) => answers[/\/account\/([^/]+)\//.exec(url)?.[1] ?? ""] ?? { status: 404, headers: {} },
    },
    { providers: ["claude"], autoSwitch: true },
  );
  await settle(200);
  await h.rpc("agent-vault.claude.check", {});
  await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  // Account a is at its limit by a check made before the turn.
  answers.a = usage(1, 0.7, 429);
  await h.rpc("agent-vault.claude.check", { account: "a" });
  // Paseo is slow to describe the agent, so the failed turn is handled across the stop.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    refresh: async () => {
      await released;
      return ref(id).refresh();
    },
  });
  const handling = h.runHook("agent.turn.after", anyHook);
  await settle(20);
  await stop();
  const atStop = {
    files: files(h.dir),
    reloaded: [...h.reloaded],
    sent: h.sent.length,
    notifications: h.notifications.length,
  };
  release();
  await handling;
  await settle(100);
  assert.deepEqual(files(h.dir), atStop.files, "no Claude account record written after the stop");
  assert.deepEqual(h.reloaded, atStop.reloaded, "no agent reloaded after the stop");
  assert.equal(h.sent.length, atStop.sent, "no message sent after the stop");
  assert.equal(h.notifications.length, atStop.notifications, "no notification sent after the stop");
});

/**
 * The Claude accounts with automatic switching, agent-1 open on account a and a at its limit by a
 * check since; Paseo's description of an agent is then held until `release`, so a hook that reads
 * it is under way from `asked` until then. The stop keeps its own time, so it waits for that hook:
 * the window between the stop's begin and its end.
 */
async function claudeAcrossStop() {
  const answers: Record<string, CheckAnswer> = { a: usage(0.4, 0.6), b: usage(0.2, 0.3) };
  const run = start(
    {
      claudeProbe: async (url) => answers[/\/account\/([^/]+)\//.exec(url)?.[1] ?? ""] ?? { status: 404, headers: {} },
    },
    { providers: ["claude"], autoSwitch: true },
  );
  const { h } = run;
  await settle(200);
  await h.rpc("agent-vault.claude.check", {});
  await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  answers.a = usage(1, 0.7, 429);
  await h.rpc("agent-vault.claude.check", { account: "a" });
  let ask!: () => void;
  const asked = new Promise<void>((resolve) => (ask = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    refresh: async () => {
      ask();
      await released;
      return ref(id).refresh();
    },
  });
  return { ...run, asked, release };
}

/** What the Claude accounts' record holds for `agentId`: its override and its switches. */
function claudeRecordOf(h: ReturnType<typeof createHarness>, agentId: string) {
  const record = JSON.parse(readFileSync(join(h.dir, "data", "claude-accounts.json"), "utf8")) as {
    overrides: Record<string, { account: string }>;
    switches: Array<{ agentId: string; to: string; reason: string; continued: boolean | null }>;
  };
  return {
    override: record.overrides[agentId]?.account ?? null,
    switches: record.switches
      .filter((s) => s.agentId === agentId)
      .map((s) => ({ to: s.to, reason: s.reason, continued: s.continued })),
  };
}

for (const hook of ["agent.turn.after", "agent.open.before"] as const) {
  test(`P1: a hook under way when the stop begins makes no Paseo change and sends no notification after it, and its file writes still land (${hook})`, async () => {
    const { h, stop, asked, release } = await claudeAcrossStop();
    // A failed turn of agent-1 moves it to b and opens it again; agent-2 opening on a, at its limit, gets b instead.
    const agentId = hook === "agent.turn.after" ? "agent-1" : "agent-2";
    const handling =
      hook === "agent.turn.after"
        ? h.runHook(hook, anyHook)
        : h.runHook(hook, { request: openRequest({ provider: "claude", agentId }) });
    await asked;
    const stopping = stop();
    assert.equal(h.hookCount("agent.open.before"), 0, "the stop has begun");
    const atBegin = {
      reloaded: [...h.reloaded],
      sent: h.sent.length,
      metadata: h.metadataWrites.length,
      changes: [...h.changes],
      notifications: h.notifications.length,
      record: claudeRecordOf(h, agentId),
    };
    release();
    await handling;
    await stopping;
    assert.deepEqual(h.reloaded, atBegin.reloaded, "no agent reloaded after the stop began");
    assert.equal(h.sent.length, atBegin.sent, "no message sent after the stop began");
    assert.equal(h.metadataWrites.length, atBegin.metadata, "no workspace metadata written after the stop began");
    assert.deepEqual(
      h.changes,
      atBegin.changes,
      "no agent created, archived or given metadata, no workspace archived after the stop began",
    );
    assert.equal(h.notifications.length, atBegin.notifications, "no notification sent after the stop began");
    assert.deepEqual(atBegin.record, { override: null, switches: [] });
    assert.deepEqual(
      claudeRecordOf(h, agentId),
      {
        override: "b",
        switches: [
          hook === "agent.turn.after"
            ? { to: "b", reason: "limit", continued: false }
            : { to: "b", reason: "open", continued: null },
        ],
      },
      "the hook's writes landed before the stop was over",
    );
  });
}

/** The plugin's usage checks answered from `answers`, by account, as they are when a check asks. */
function claudeAnswers(answers: Record<string, CheckAnswer>): Parameters<typeof createPlugin>[1] {
  return {
    claudeProbe: async (url) => answers[/\/account\/([^/]+)\//.exec(url)?.[1] ?? ""] ?? { status: 404, headers: {} },
  };
}

/**
 * Every account full and agent-1, on a, waiting for one with room; then b has room again. `extra` goes to the
 * plugin. Answers the plugin, and what the agents waiting are, as the data folder holds them.
 */
async function claudeWaiting(extra: Parameters<typeof createPlugin>[1] = {}) {
  const answers: Record<string, CheckAnswer> = { a: usage(0.4, 0.6), b: usage(0.2, 0.3) };
  const run = start({ ...claudeAnswers(answers), ...extra }, { providers: ["claude"], autoSwitch: true });
  const { h } = run;
  await h.rpc("agent-vault.claude.check", {});
  await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  answers.a = usage(1, 0.7, 429);
  answers.b = usage(1, 0.9, 429);
  await h.rpc("agent-vault.claude.check", { account: "b" });
  await h.runHook("agent.turn.after", anyHook);
  const waiting = () =>
    Object.keys(
      JSON.parse(readFileSync(join(h.dir, "data", "claude-waiting.json"), "utf8")) as Record<string, unknown>,
    );
  assert.deepEqual(waiting(), ["agent-1"], "agent-1 waits");
  answers.b = usage(0.2, 0.3);
  return { ...run, waiting };
}

test("P2: a waiting agent whose resume the stop's begin refuses stays on the waiting list for the next start", async () => {
  const { h, stop, waiting } = await claudeWaiting();
  // The stop begins just as the resume opens agent-1 again: its reload is refused.
  let stopping: Promise<void> | null = null;
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => {
    if (id === "agent-1" && !stopping) stopping = stop();
    return ref(id);
  };
  await h.rpc("agent-vault.claude.check", { account: "b" });
  assert.ok(stopping, "the resume opened agent-1 again");
  await stopping;
  assert.deepEqual(h.reloaded, [], "the reload was refused");
  assert.deepEqual(h.sent, [], "not told to go on");
  assert.deepEqual(waiting(), ["agent-1"], "still waiting, for the next start");
});

test("P2: a waiting agent opened again while the stop ends stays on the waiting list for the next start, not told to go on", async () => {
  const { h, stop, waiting } = await claudeWaiting(stopAtOnce);
  // Paseo opens agent-1 again only after the stop is over.
  let reloading!: () => void;
  const asked = new Promise<void>((resolve) => (reloading = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    reload: async () => {
      reloading();
      await released;
      return ref(id).reload();
    },
  });
  const checked = h.rpc("agent-vault.claude.check", { account: "b" });
  await asked;
  await stop();
  release();
  await checked;
  assert.deepEqual(h.reloaded, ["agent-1"], "Paseo opened it again");
  assert.deepEqual(h.sent, [], "not told to go on after the stop");
  assert.deepEqual(waiting(), ["agent-1"], "still waiting, for the next start");
});

test("P2: a waiting agent whose message to go on fails as the stop begins stays on the waiting list for the next start", async () => {
  const { h, stop, waiting, logs } = await claudeWaiting();
  // The stop begins while the message goes out, and the message fails.
  let stopping: Promise<void> | null = null;
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    send: async () => {
      stopping = stop();
      throw new Error("the connection to Paseo closed");
    },
  });
  await h.rpc("agent-vault.claude.check", { account: "b" }).catch(() => undefined);
  await until(() => stopping !== null, "the resume tells agent-1 to go on");
  await stopping;
  assert.deepEqual(h.reloaded, ["agent-1"], "opened again before the stop");
  assert.deepEqual(h.sent, [], "not told to go on");
  assert.deepEqual(waiting(), ["agent-1"], "still waiting, for the next start");
  assert.ok(
    logs.includes("agent agent-1 keeps waiting for a Claude account: the plugin is stopping"),
    `the log says so: ${logs.join(" | ")}`,
  );
});

for (const answer of ["taken", "failed"] as const) {
  test(`P2: a waiting agent whose message to go on answers (${answer}) only after the stop is over stays on the waiting list, and the next start tells it to go on once more`, async () => {
    const { h, stop, waiting } = await claudeWaiting(stopAtOnce);
    // Paseo answers the message only after the stop is over.
    let sending!: () => void;
    const asked = new Promise<void>((resolve) => (sending = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const ref = h.paseo.agents.ref;
    h.paseo.agents.ref = (id: string) => ({
      ...ref(id),
      send: async (text: string) => {
        sending();
        await released;
        if (answer === "failed") throw new Error("the connection to Paseo closed");
        return ref(id).send(text);
      },
    });
    const checked = h.rpc("agent-vault.claude.check", { account: "b" });
    await asked;
    await stop();
    release();
    await checked;
    assert.deepEqual(h.reloaded, ["agent-1"], "opened again before the stop");
    assert.equal(h.sent.length, answer === "taken" ? 1 : 0);
    // Its taking off the list would land after the stop (P3): it is refused, so the agent is not lost.
    assert.deepEqual(waiting(), ["agent-1"], "still waiting, for the next start");
    // The next start, on the same data folder, tells it to go on once more, and then it no longer waits.
    const next = start(
      { ...claudeAnswers({ a: usage(1, 0.7, 429), b: usage(0.2, 0.3) }), dataDir: join(h.dir, "data") },
      { providers: ["claude"], autoSwitch: true },
    );
    await next.h.rpc("agent-vault.claude.check", { account: "b" });
    assert.deepEqual(
      next.h.sent.map((m) => m.id),
      ["agent-1"],
      "told to go on once at the next start",
    );
    await next.stop();
    assert.deepEqual(waiting(), [], "no longer waiting: a start after that tells it nothing");
  });
}

test("P3: a CA write handed in before the stop ran out of time does not land after it", async () => {
  mock.caPem = readFileSync(join(FIXTURES, "ca-a.pem"), "utf8");
  const ca = await fetchProxyCa(mock.url);
  let fetched!: () => void;
  const answered = new Promise<void>((resolve) => (fetched = resolve));
  const { end, timeLimit } = handLimit("stop");
  const { h, stop } = start({
    timeLimit,
    // The fetch in the background answers when the test says.
    fetchCa: async () => {
      await answered;
      return ca;
    },
  });
  h.setSettings({ proxyUrl: mock.url, caFile: "" });
  await settle(200);
  // An RPC under way holds the stop, so the CA's write is handed in while the stop waits.
  const releaseTrust = holdMetadata(h);
  const trusting = h.rpc("agent-vault.trust", { workspaceId: "ws-fork" }).catch(() => undefined);
  await settle(10);
  const stopping = stop();
  await settle(50);
  fetched();
  await ticks(30);
  end("stop");
  await stopping;
  const atStop = files(h.dir);
  await settle(200);
  releaseTrust();
  await trusting;
  await settle(100);
  assert.deepEqual(files(h.dir), atStop, "no CA written after the stop");
});

test("P3: allowing a workspace whose write was handed in before the stop ran out of time does not land after it", async () => {
  // The stop's time ends at different points of the write.
  for (const n of [2, 6, 12, 24]) {
    const { end, timeLimit } = handLimit("stop");
    const { h, stop } = start({ timeLimit });
    await settle(200);
    await h.runHook("workspace.create.after", untrustedFork);
    await settle();
    const releaseTrust = holdMetadata(h);
    const trusting = h.rpc("agent-vault.trust", { workspaceId: "ws-fork" }).catch(() => undefined);
    await settle(10);
    const stopping = stop();
    await settle(50);
    releaseTrust();
    await ticks(n);
    end("stop");
    await stopping;
    const atStop = files(h.dir);
    await trusting;
    await settle(200);
    assert.deepEqual(files(h.dir), atStop, `the record changed after the stop (time ended after ${n} ticks)`);
  }
});

/** A stop of its own with Paseo as the plugin's handlers get it, the harness behind it and a data folder. */
async function bareStop() {
  const h = createHarness({});
  h.workspaces.set("ws-a", { id: "ws-a", projectId: "prj-a", projectDisplayName: "Alpha" });
  const stop = new PluginStop();
  const host = stop.host(h.server);
  let paseo!: PaseoCalls;
  host.handle(statusRpc, (_input, context) => {
    paseo = context.paseo;
    return null as never;
  });
  await h.rpc(statusRpc.name, {});
  const dir = join(h.dir, "data");
  const folder = new DataFolder(dir, stop);
  const path = join(dir, "kept.json");
  await folder.write(path, "before\n", 0o600);
  return { h, stop, host, paseo, dir, folder, path };
}

/** Every write the folder offers; one added later fails `assertEveryWrite` until it is listed. */
function folderWrites(folder: DataFolder, path: string): Record<string, () => Promise<unknown>> {
  return {
    write: () => folder.write(path, "after\n", 0o600),
    writeTogether: () => folder.writeTogether([{ path, content: "after\n", mode: 0o600 }]),
    remove: () => folder.remove(path),
  };
}

function assertEveryWrite(writes: Record<string, unknown>): void {
  const methods = Object.getOwnPropertyNames(DataFolder.prototype).filter((name) => name !== "constructor");
  assert.deepEqual(methods.sort(), Object.keys(writes).sort(), "every method of the data folder is listed");
}

/**
 * Makes every call the plugin can make on Paseo, each entry of PASEO_CALLS reached as handlers reach
 * it, and a notification: reads answer, every change and the notification refuse with "The plugin
 * stopped", and none of them reaches Paseo. A group added to PASEO_CALLS fails the typecheck here
 * until it is listed; a call a handle offers beyond PASEO_CALLS fails the test.
 */
async function assertChangesRefuse({ h, host, paseo }: Awaited<ReturnType<typeof bareStop>>): Promise<void> {
  const before = {
    metadata: h.metadataWrites.length,
    changes: h.changes.length,
    reloaded: h.reloaded.length,
    sent: h.sent.length,
    notifications: h.notifications.length,
  };
  const agent = paseo.agents.ref("agent-1");
  const handles: Record<keyof typeof PASEO_CALLS, object> = {
    agents: paseo.agents,
    agent,
    agentTimeline: agent.timeline,
    workspace: paseo.workspaces.ref("ws-a"),
    projects: paseo.projects,
    providers: paseo.providers,
  };
  let walked = 0;
  for (const [group, handle] of Object.entries(handles)) {
    const listed: Record<string, "read" | "change"> = PASEO_CALLS[group as keyof typeof PASEO_CALLS];
    // A handle offers no call PASEO_CALLS does not list; `ref` only leads to another handle.
    const offered = Object.entries(handle)
      .filter(([name, value]) => typeof value === "function" && name !== "ref")
      .map(([name]) => name);
    assert.deepEqual(offered.sort(), Object.keys(listed).sort(), `${group} offers exactly the calls PASEO_CALLS lists`);
    for (const [name, kind] of Object.entries(listed)) {
      const call = (handle as Record<string, (...args: unknown[]) => Promise<unknown>>)[name]!;
      walked++;
      if (kind === "read") {
        await call();
        continue;
      }
      await assert.rejects(
        call({ key: null }),
        (error: Error) => error.message === STOPPED,
        `${group}.${name} refuses`,
      );
    }
  }
  assert.equal(
    walked,
    Object.values(PASEO_CALLS).flatMap((calls) => Object.keys(calls)).length,
    "every entry of PASEO_CALLS is walked",
  );
  await assert.rejects(
    host.notify({ title: "t", body: "b" }),
    (error: Error) => error.message === STOPPED,
    "a notification refuses",
  );
  await settle();
  assert.equal(h.metadataWrites.length, before.metadata, "no workspace metadata written");
  assert.equal(h.changes.length, before.changes, "no agent created, archived or given metadata, no workspace archived");
  assert.equal(h.reloaded.length, before.reloaded, "no agent reloaded");
  assert.equal(h.sent.length, before.sent, "no message sent");
  assert.equal(h.notifications.length, before.notifications, "no notification sent");
}

test("P1: once the stop has begun, every Paseo call that changes something and every notification refuses, while reads answer and writes to the data folder land until the stop is over", async () => {
  const stopped = await bareStop();
  const { stop, folder, path } = stopped;
  stop.begin();
  await assertChangesRefuse(stopped);
  const writes = folderWrites(folder, path);
  assertEveryWrite(writes);
  for (const [name, write] of Object.entries(writes))
    await write().catch((error: unknown) => assert.fail(`${name} refused: ${messageOf(error)}`));
  assert.throws(() => readFileSync(path), "the last write, the removal, landed");
});

test("P3: once the stop is over, every write to the data folder and every Paseo call that changes something refuses", async () => {
  const stopped = await bareStop();
  const { stop, dir, folder, path } = stopped;
  await stop.end();
  const before = files(dir);
  const writes = folderWrites(folder, path);
  assertEveryWrite(writes);
  for (const [name, write] of Object.entries(writes)) {
    await assert.rejects(write(), (error: Error) => error.message === STOPPED, `${name} refuses`);
  }
  await assertChangesRefuse(stopped);
  assert.deepEqual(files(dir), before, "no file written or deleted");
});

test("P1: once the stop has begun, a schedule create or delete through Paseo's CLI is refused by the plugin's CLI runner (PC5), answering stopped, and Paseo's CLI does not start", async () => {
  const fake = installFakePaseo(mkdtempSync(join(tmpdir(), "av-cli-")));
  // The runner the plugin hands the Switchboard part, the only one that reaches Paseo's schedules.
  let cli: PaseoCli | null = null;
  const { h, stop, boxDir } = start({
    daemonEnv: {
      AGENT_VAULT_BOX_COMMAND: join(FIXTURES, "box-hang-noted.mjs"),
      PATH: `${fake.bin}:${PATH}`,
      PASEO_HOME: fake.bin,
      XDG_RUNTIME_DIR: tmpdir(),
    },
    switchboard: (host, deps) => {
      cli = deps.cli;
      return createSwitchboard(host, deps);
    },
  });
  assert.ok(cli !== null, "the plugin hands the part its CLI runner");
  const runner: PaseoCli = cli;
  const create = scheduleCreateArgv({
    cwd: boxDir,
    cron: "0 9 * * 1-5",
    timeZone: null,
    provider: "claude",
    mode: "default",
    expiryMs: 24 * 3600 * 1000,
    name: "Daily check",
    prompt: "Check the build.",
  })!;
  const remove = scheduleDeleteArgv("a0000001")!;
  // Before the stop, the runner starts Paseo's CLI.
  assert.deepEqual(await runner.run(remove, CLI_LIMITS), { ok: true, output: { id: "a0000001", status: "deleted" } });
  const calls = fake.calls().length;
  assert.equal(calls, 1, "Paseo's CLI ran before the stop");
  const stopping = stop();
  assert.equal(h.hookCount("agent.open.before"), 0, "the stop has begun");
  // Asked for right at the stop's begin, before it is over.
  const asked = [create, remove, scheduleListArgv()].map((argv) => runner.run(argv, CLI_LIMITS));
  await stopping;
  for (const answer of await Promise.all(asked)) assert.deepEqual(answer, { ok: false, why: { kind: "stopped" } });
  assert.equal(fake.calls().length, calls, "Paseo's CLI did not start once the stop had begun");
  assert.deepEqual(fake.schedules(), [], "no schedule created");
});

test("P1: once the stop has begun, the plugin's settings listeners do nothing", async () => {
  const h = createHarness({});
  const stop = new PluginStop();
  const host = stop.host(h.server);
  const heard: string[] = [];
  host.registerSettings(settingsDefinition).subscribe(() => void heard.push("settings"));
  host.registerSettings(claudeSettingsDefinition).subscribe(() => void heard.push("claude"));
  h.setSettings({ proxyUrl: "http://vault.internal:1" });
  h.setClaudeSettings({ activeAccount: "" });
  assert.deepEqual(heard, ["settings", "claude"]);
  stop.begin();
  h.setSettings({ proxyUrl: "http://vault.internal:2" });
  h.setClaudeSettings({ activeAccount: "a" });
  assert.deepEqual(heard, ["settings", "claude"], "Paseo's write of a document starts no work of the plugin");
});

for (const failure of ["fails", "says invalid", "throws at once"] as const) {
  test(`a stop whose read of the settings ${failure} still revokes with the connection in use, logging in again`, async () => {
    const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"] });
    h.workspaces.set("ws-a", { id: "ws-a", projectId: "prj-a", projectDisplayName: "Alpha" });
    let broken = false;
    replaceSettingsRead(h, (real) => {
      if (!broken) return real();
      if (failure === "throws at once") throw new Error("settings store closed");
      if (failure === "fails") return Promise.reject(new Error("EACCES"));
      return Promise.resolve({ status: "invalid", revision: "x", error: "bad" });
    });
    const stop = createPlugin(h.server, {
      hostId: "testhost-1234",
      daemonEnv: {},
      log: boundChecked(() => {}),
      pruneIntervalMs: 60_000,
      dataDir: join(h.dir, "data"),
    });
    await settle();
    await h.runHook("agent.open.before", { request: openRequest() });
    assert.equal(mock.activeSessions().length, 1);
    // The client's access token no longer counts, so revoking needs a new login.
    mock.expireAccessTokens();
    broken = true;
    await stop();
    assert.equal(mock.activeSessions().length, 0, "the stop revoked the session");
  });
}

/** What the stop's report says when it could not look for every session the connection in use may have left. */
const IN_USE_MAY_STAY =
  "not every session the Infisical connection in use at the stop may have left active was looked for before the stop; " +
  "they may stay active until they expire";

/** What replaces the plugin's read of its settings in a test: it gets the real read to make. */
type SettingsRead = (real: () => Promise<SettingsState>) => Promise<SettingsState>;

/**
 * The plugin of the P5 tests, with workspace ws-a of prj-a: with the time limits, the log, the read
 * of its settings and the changes to its Infisical calls given.
 */
function startP5(options: {
  timeLimit: ReturnType<typeof handLimit>["timeLimit"];
  log?: (message: string) => void;
  read?: SettingsRead;
  api?: (real: PluginApi) => Partial<PluginApi>;
}) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"] });
  h.workspaces.set("ws-a", { id: "ws-a", projectId: "prj-a", projectDisplayName: "Alpha" });
  if (options.read) replaceSettingsRead(h, options.read);
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: {},
    log: boundChecked(options.log ?? (() => undefined)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    timeLimit: options.timeLimit,
    createApi: (s) => mockClient(s, options.api),
  });
  return { h, stop };
}

for (const reading of ["answers only after its share of the stop's time", "never answers"] as const) {
  test(`P5: a stop whose read of the settings ${reading} revokes with the connection in use before it returns`, async () => {
    let holding = false;
    let readBegan!: () => void;
    const began = new Promise<void>((resolve) => (readBegan = resolve));
    let answer!: (state: SettingsState) => void;
    const answered = new Promise<SettingsState>((resolve) => (answer = resolve));
    let realRead!: () => Promise<SettingsState>;
    const read: SettingsRead = (real) => {
      realRead = real;
      if (!holding) return real();
      readBegan();
      return answered;
    };
    // Both by hand: the read's share passes when the test says, the stop's time never does.
    const { end, timeLimit } = handLimit("stop", "stop read");
    let requests = 0;
    const logs: string[] = [];
    const { h, stop } = startP5({
      timeLimit,
      log: (m) => logs.push(m),
      read,
      api: (real) => ({
        // The first session request gets no answer: a check for leftovers is noted for the connection.
        createSession: (input, signal) =>
          ++requests === 1 ? Promise.reject(noAnswer()) : real.createSession(input, signal),
        // Once the read holds, that check cannot read its list, so the stop's report says what is left.
        listOwnActiveSessions: (metadata, signal) =>
          holding ? Promise.reject(new Error("list refused")) : real.listOwnActiveSessions(metadata, signal),
      }),
    });
    assert.equal(
      await h.runHook("agent.open.before", { request: openRequest() }),
      undefined,
      "the first request got no answer",
    );
    await h.runHook("agent.open.before", { request: openRequest() });
    assert.equal(mock.activeSessions().length, 1);
    // The client's access token no longer counts, so revoking needs a new login: a retired client cannot.
    mock.expireAccessTokens();
    holding = true;
    let returned = false;
    let activeAtReturn = -1;
    const started = Date.now();
    let tookMs = 0;
    const stopped = stop().then(() => {
      returned = true;
      activeAtReturn = mock.activeSessions().length;
      tookMs = Date.now() - started;
    });
    await began;
    end("stop read");
    await until(() => returned, "the stop returned");
    await stopped;
    assert.equal(
      activeAtReturn,
      0,
      "the session was revoked by the client in use, logging in again, before the stop returned",
    );
    if (reading === "answers only after its share of the stop's time") {
      // Settings that make another connection, too late: the stop takes none of them. Asserted once
      // the plugin had the answer and as long again as the stop took, so what it does with it shows.
      const state = await realRead();
      assert.equal(state.status, "ready");
      if (state.status === "ready") answer({ ...state, values: { ...state.values, projectId: "prj-other" } });
      await answered;
      await waitAsLongAgain(tookMs);
    }
    assert.ok(
      logs.includes("revoked 1 session(s) on stop"),
      `the log says the stop revoked the session: ${logs.join(" | ")}`,
    );
    assert.ok(!logs.some((m) => m.includes("ran out of time")), "the stop did not run out of time");
    // The settings could not be read: what the connection in use at the stop left may stay.
    assert.ok(logs.includes(IN_USE_MAY_STAY), `the log names the connection in use: ${logs.join(" | ")}`);
    assert.ok(
      !logs.some((m) => m.includes("previous Infisical connection")),
      `no previous connection: ${logs.join(" | ")}`,
    );
    assert.ok(
      !logs.some((m) => m.includes("the next start's check for leftovers revokes")),
      "nothing left to the next start",
    );
  });
}

test("P5: a stop that overtook a connection change says what the connection in use at the stop left may stay", async () => {
  let requests = 0;
  let listing = true;
  let retired = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let reached!: () => void;
  const atGate = new Promise<void>((resolve) => (reached = resolve));
  const logs: string[] = [];
  const { timeLimit } = handLimit("stop");
  const { h, stop } = startP5({
    timeLimit,
    log: (m) => logs.push(m),
    api: (real) => ({
      createSession: async (input, signal) => {
        // The first session request gets no answer: a check for leftovers is noted for the connection.
        if (++requests === 1) throw noAnswer();
        // The second holds the stop's turn up until the test lets it end.
        const created = await real.createSession(input, signal);
        reached();
        await gate;
        return created;
      },
      // At the stop, that check cannot read its list, so the stop's report says what is left.
      listOwnActiveSessions: (metadata, signal) =>
        listing ? real.listOwnActiveSessions(metadata, signal) : Promise.reject(new Error("list refused")),
      retire: () => {
        retired++;
        real.retire?.();
      },
    }),
  });
  assert.equal(
    await h.runHook("agent.open.before", { request: openRequest() }),
    undefined,
    "the first request got no answer",
  );
  const launch = h.runHook("agent.open.before", { request: openRequest() });
  await atGate;
  listing = false;
  const stopped = stop();
  // Saved once the stop has begun and before its turn, so only the stop's read of the settings sees
  // it: a connection change the stop overtook.
  h.setSettings({ projectId: "prj-other" });
  open();
  await launch;
  await stopped;
  assert.equal(retired, 1, "the stop retired the client the saved settings replaced");
  assert.ok(logs.includes(IN_USE_MAY_STAY), `the log names the connection in use at the stop: ${logs.join(" | ")}`);
  assert.ok(
    !logs.some((m) => m.includes("previous Infisical connection")),
    `no previous connection: ${logs.join(" | ")}`,
  );
  assert.ok(
    !logs.some((m) => m.includes("the next start's check for leftovers revokes")),
    "nothing left to the next start",
  );
});

test("P5: the stop's time cuts off its read of the settings when the read's own share has not passed, which counts as unreadable, and the revocations then get a time of their own", async () => {
  let holding = false;
  let readBegan!: () => void;
  const began = new Promise<void>((resolve) => (readBegan = resolve));
  const read: SettingsRead = (real) => {
    if (!holding) return real();
    readBegan();
    return new Promise(() => undefined);
  };
  // Both by hand: the stop's time runs out during the read, the read's share never passes.
  const { end, timeLimit } = handLimit("stop", "stop read");
  let requests = 0;
  let revocations = 0;
  const logs: string[] = [];
  const { h, stop } = startP5({
    timeLimit,
    log: (m) => logs.push(m),
    read,
    api: (real) => ({
      // The first session request gets no answer: a check for leftovers is noted for the connection.
      createSession: (input, signal) =>
        ++requests === 1 ? Promise.reject(noAnswer()) : real.createSession(input, signal),
      // Once the read holds, that check cannot read its list, so the log says what is left.
      listOwnActiveSessions: (metadata, signal) =>
        holding ? Promise.reject(new Error("list refused")) : real.listOwnActiveSessions(metadata, signal),
      revokeSession: (id, signal) => {
        revocations++;
        return real.revokeSession(id, signal);
      },
    }),
  });
  assert.equal(
    await h.runHook("agent.open.before", { request: openRequest() }),
    undefined,
    "the first request got no answer",
  );
  await h.runHook("agent.open.before", { request: openRequest() });
  assert.equal(mock.activeSessions().length, 1);
  holding = true;
  const stopped = stop();
  await began;
  end("stop");
  await stopped;
  // The read's share never passes: only the stop's time lets the stop's turn go on to revoke.
  await until(
    () => revocations > 0,
    "the stop's time cut the read off and the stop's turn asked to revoke with a time of its own",
  );
  await until(() => mock.activeSessions().length === 0, "the session was revoked after the stop's time was up");
  // Unreadable: nothing is left to the next start, and what the connection in use at the stop left may stay.
  assert.ok(logs.includes(IN_USE_MAY_STAY), `the log names the connection in use: ${logs.join(" | ")}`);
  assert.ok(
    !logs.some((m) => m.includes("the next start's check for leftovers revokes")),
    "nothing left to the next start",
  );
});

test("P5: a stop whose time runs out during its read of the settings still revokes with a time of its own", async () => {
  let holding = false;
  let readBegan!: () => void;
  const began = new Promise<void>((resolve) => (readBegan = resolve));
  const read: SettingsRead = (real) => {
    if (!holding) return real();
    readBegan();
    return new Promise(() => undefined);
  };
  // Both by hand: the stop's time runs out while the read is under way, then the read's share passes.
  const { end, timeLimit } = handLimit("stop", "stop read");
  let revocationsDone = 0;
  const { h, stop } = startP5({
    timeLimit,
    read,
    api: (real) => ({
      revokeSession: (id, signal) => real.revokeSession(id, signal).finally(() => revocationsDone++),
    }),
  });
  await h.runHook("agent.open.before", { request: openRequest() });
  assert.equal(mock.activeSessions().length, 1);
  holding = true;
  // The stop's turn comes before its time is up and begins the read.
  const stopped = stop();
  await began;
  end("stop");
  await stopped;
  end("stop read");
  await until(() => revocationsDone > 0, "the stop's turn asked to revoke the session");
  assert.equal(
    mock.activeSessions().length,
    0,
    "the session was revoked after the stop's time ran out during the read",
  );
});

test("P5: a stop whose turn a launch holds until just before its time is up asks to revoke once its time is up, also when its read then hangs", async () => {
  let gated = false;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let reached!: () => void;
  const atGate = new Promise<void>((resolve) => (reached = resolve));
  let holding = false;
  let readBegan!: () => void;
  const began = new Promise<void>((resolve) => (readBegan = resolve));
  const read: SettingsRead = (real) => {
    if (!holding) return real();
    readBegan();
    return new Promise(() => undefined);
  };
  // Both by hand: the stop's time runs out once the turn's read has begun, the read's share never
  // passes, so only the stop's time can let the turn go on to revoke before Paseo ends the process.
  const { end, timeLimit } = handLimit("stop", "stop read");
  let revocations = 0;
  const { h, stop } = startP5({
    timeLimit,
    read,
    api: (real) => ({
      createSession: async (input, signal) => {
        const created = await real.createSession(input, signal);
        if (gated) {
          reached();
          await gate;
        }
        return created;
      },
      revokeSession: (id, signal) => {
        revocations++;
        return real.revokeSession(id, signal);
      },
    }),
  });
  gated = true;
  const launch = h.runHook("agent.open.before", { request: openRequest() });
  await atGate;
  holding = true;
  const stopped = stop();
  // The launch ends just before the stop's time is up: the stop's turn comes and begins its read.
  open();
  await launch;
  await began;
  end("stop");
  await stopped;
  await until(
    () => revocations > 0,
    "the stop's turn asked to revoke the launch's session once the stop's time was up",
  );
  await until(() => mock.activeSessions().length === 0, "the launch's session was revoked");
});

test("P5: a stop's turn whose read begins just before the stop's time is up has the read cut off by it, retires no client a change it overtook replaced and still revokes", async () => {
  let requests = 0;
  let gated = false;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let reached!: () => void;
  const atGate = new Promise<void>((resolve) => (reached = resolve));
  let holding = false;
  let readBegan!: () => void;
  const began = new Promise<void>((resolve) => (readBegan = resolve));
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const read: SettingsRead = async (real) => {
    if (!holding) return real();
    readBegan();
    await answered;
    return real();
  };
  let retired = 0;
  // Both by hand: the stop's time runs out while the read is under way, the read's share never does.
  const { end, timeLimit } = handLimit("stop", "stop read");
  const logs: string[] = [];
  const { h, stop } = startP5({
    timeLimit,
    log: (m) => logs.push(m),
    read,
    api: (real) => ({
      createSession: async (input, signal) => {
        // The first session request gets no answer: a check for leftovers is noted for the connection.
        if (++requests === 1) throw noAnswer();
        const created = await real.createSession(input, signal);
        if (gated) {
          reached();
          await gate;
        }
        return created;
      },
      // Once the read holds, that check cannot read its list, so the log says what is left.
      listOwnActiveSessions: (metadata, signal) =>
        holding ? Promise.reject(new Error("list refused")) : real.listOwnActiveSessions(metadata, signal),
      retire: () => {
        retired++;
        real.retire?.();
      },
    }),
  });
  assert.equal(
    await h.runHook("agent.open.before", { request: openRequest() }),
    undefined,
    "the first request got no answer",
  );
  gated = true;
  const launch = h.runHook("agent.open.before", { request: openRequest() });
  await atGate;
  holding = true;
  const stopped = stop();
  // Saved once the stop has begun and before its turn, so only the stop's read of the settings would
  // see it: a connection change the stop overtook.
  h.setSettings({ projectId: "prj-other" });
  open();
  await launch;
  // The stop's turn has begun its read; then the stop's time is up and the stop returns.
  await began;
  const timeUp = Date.now();
  end("stop");
  await stopped;
  // The stop's time cut the read off: unreadable, so the client stays able to log in for the
  // revocations, which get a time of their own.
  await until(
    () => mock.activeSessions().length === 0,
    "the stop's turn revoked the launch's session with a time of its own",
  );
  // The read answers after the stop's time, with the settings of the overtaken change. Asserted as
  // long again as the stop took to return once its time was up, so a turn deciding from it would show.
  answer();
  await answered;
  await waitAsLongAgain(Date.now() - timeUp);
  assert.equal(
    retired,
    0,
    "the stop's turn did not decide from the settings it could not read in time and retired no client",
  );
  assert.ok(logs.includes(IN_USE_MAY_STAY), `the log names the connection in use: ${logs.join(" | ")}`);
  assert.ok(
    !logs.some((m) => m.includes("the next start's check for leftovers revokes")),
    "nothing left to the next start",
  );
});

test("P5: once the stop's time is up, its report does not wait for the settings and its turn's read keeps to its share, also when a launch ends just after", async () => {
  const late: number[] = [];
  // The launch holding the stop up ends k microtasks before the stop's time is up.
  for (let k = 0; k <= 15; k++) {
    // What an earlier round could not revoke is not this round's start's to revoke.
    mock.sessions = [];
    let timeUp = false;
    let readsAfterTime = 0;
    // A read begun once the stop's time is up never answers.
    const read: SettingsRead = (real) => {
      if (!timeUp) return real();
      readsAfterTime++;
      return new Promise(() => undefined);
    };
    let gated = false;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let reached!: () => void;
    const atGate = new Promise<void>((resolve) => (reached = resolve));
    let revocations = 0;
    // The read's share passes when the test says, never on its own.
    const { end, timeLimit } = handLimit("stop", "stop read");
    const { h, stop } = startP5({
      timeLimit,
      read,
      api: (real) => ({
        createSession: async (input, signal) => {
          const created = await real.createSession(input, signal);
          if (gated) {
            reached();
            await gate;
          }
          return created;
        },
        revokeSession: (id, signal) => {
          revocations++;
          return real.revokeSession(id, signal);
        },
      }),
    });
    gated = true;
    const launch = h.runHook("agent.open.before", { request: openRequest() });
    await atGate;
    let returned = false;
    const stopped = stop().then(() => (returned = true));
    open();
    await ticks(k);
    timeUp = true;
    end("stop");
    await until(
      () => returned,
      `the stop returned without waiting for a read of the settings (launch ended ${k} microtasks before)`,
    );
    await stopped;
    await launch;
    // The stop's turn reads before it asks to revoke the launch's session; a read it begins after
    // the stop's time never answers, so only the read's share lets the turn go on.
    await until(() => revocations > 0 || readsAfterTime > 0, "the stop's turn read the settings or asked to revoke");
    if (readsAfterTime > 0) {
      late.push(k);
      assert.equal(revocations, 0, "the turn waits for its read within the read's share");
      end("stop read");
    }
    await until(
      () => revocations > 0,
      `the stop's turn asked to revoke the launch's session (launch ended ${k} microtasks before)`,
    );
  }
  assert.ok(late.length > 0, "in some rounds the stop's turn read the settings after the stop's time was up");
});

test("P5: a stop a launch holds up past its time says what may stay active, naming the connection in use", async () => {
  let requests = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let reached!: () => void;
  const atGate = new Promise<void>((resolve) => (reached = resolve));
  const { end, timeLimit } = handLimit("stop");
  const logs: string[] = [];
  const { h, stop } = startP5({
    timeLimit,
    log: (m) => logs.push(m),
    api: (real) => ({
      createSession: async (input, signal) => {
        // The first request gets no answer: a check for leftovers is noted for the connection in use.
        if (++requests === 1) throw noAnswer();
        const created = await real.createSession(input, signal);
        reached();
        await gate;
        return created;
      },
    }),
  });
  assert.equal(
    await h.runHook("agent.open.before", { request: openRequest() }),
    undefined,
    "the first request got no answer",
  );
  const launch = h.runHook("agent.open.before", { request: openRequest() });
  await atGate;
  const stopped = stop();
  end("stop");
  await stopped;
  // The report does not wait for the settings once the stop's time is up, so nothing is left to
  // the next start: conservative, as the next start looks for what this host left anyway.
  assert.ok(
    logs.includes(
      "the stop ran out of time before every session was revoked; starts under way may still get a session, which may stay active until it expires",
    ),
    `the log says the launch's session may stay: ${logs.join(" | ")}`,
  );
  assert.ok(logs.includes(IN_USE_MAY_STAY), `the log names the connection in use: ${logs.join(" | ")}`);
  assert.ok(
    !logs.some((m) => m.includes("previous Infisical connection")),
    `no previous connection: ${logs.join(" | ")}`,
  );
  assert.ok(
    !logs.some((m) => m.includes("the next start's check for leftovers revokes")),
    "nothing left to the next start",
  );
  open();
  await launch;
  await until(() => mock.activeSessions().length === 0, "the stop's turn revoked the launch's session");
});

test("P5: a stop's turn that launches hold up past its time still reads the settings and retires a client they replaced", async () => {
  let gated = false;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let reached!: () => void;
  const atGate = new Promise<void>((resolve) => (reached = resolve));
  let retired = 0;
  // The stop's time by hand; the read's share passes on its timer, and the read answers at once.
  const { end, timeLimit } = handLimit("stop");
  const { h, stop } = startP5({
    timeLimit,
    api: (real) => ({
      createSession: async (input, signal) => {
        const created = await real.createSession(input, signal);
        if (gated) {
          reached();
          await gate;
        }
        return created;
      },
      retire: () => {
        retired++;
        real.retire?.();
      },
    }),
  });
  gated = true;
  const launch = h.runHook("agent.open.before", { request: openRequest() });
  await atGate;
  const stopped = stop();
  // Saved once the stop has begun, so only the stop's read of the settings sees it: a connection
  // change the stop overtook.
  h.setSettings({ projectId: "prj-other" });
  end("stop");
  await stopped;
  assert.equal(retired, 0, "the stop's turn has not come yet");
  open();
  await launch;
  await until(() => retired > 0, "the stop's turn read the settings and retired the client they replaced");
  await until(() => mock.activeSessions().length === 0, "the stop's turn revoked the launch's session");
});

/** Where a wait on the stop path may wait, in one function of the stop path. */
interface StopPathFunction {
  /**
   * The expressions that hold the stop's deadline or signal, or one derived from it: one that ends no later than
   * the stop's time (or the read's share of it), or the time of its own a stop's turn gets once the stop's time is up.
   */
  signals: readonly string[];
  /**
   * The one binding (a parameter or a `const`) of each name those expressions use, and of each name
   * those bindings use in turn, as it reads in the source. The check fails when a name has another
   * binding there or is assigned elsewhere, so a variable of the same name holds nothing else.
   */
  bindings: Readonly<Record<string, string>>;
  /** Waits named as they read in the source that end without a deadline (see P5). */
  exceptions: readonly string[];
}

/**
 * The functions of `server/plugin.ts` the stop runs through: every wait in them ends by the stop's
 * time, or, in a stop's turn once that is up, by the time of its own the turn gets then.
 */
const STOP_PATH: Readonly<Record<string, StopPathFunction>> = {
  nextStart: {
    // The read's share of the stop's time, which the stop's time ends too when it ends first.
    signals: ["readLimit"],
    bindings: {
      stopLimit: "stopLimit: Deadline | undefined",
      readLimit: 'const readLimit = limitOf(STOP_READ_MS, "stop read", stopLimit)',
    },
    exceptions: [],
  },
  stopping: {
    signals: ["limit", "signal"],
    bindings: {
      limit: 'const limit = limitOf(STOP_BUDGET_MS, "stop")',
      signal: "const signal = limit.passed ? stop.timeoutSignal(STOP_BUDGET_MS) : limit.signal(Infinity)",
    },
    exceptions: [],
  },
  // The stop function Paseo calls. Its last step waits for the writes under way without a deadline
  // (each a few file operations): P3, and "Narrowed" in P5.
  stopPlugin: { signals: [], bindings: {}, exceptions: ["stop.end()"] },
};

/**
 * The names the check takes by name: the lifetime whose `wait` bounds a wait (`stop`), the helpers that make the
 * stop's deadline or signal, and the stop path's functions. A stop-path function that binds one of them itself fails the check, as the
 * check could not tell what it calls.
 */
const OWN_NAMES: readonly string[] = ["stop", "timeoutSignal", "limitOf", ...Object.keys(STOP_PATH)];

/** The first function `name` of `source`, read by the compiler: a function declaration or a named function expression. */
function stopPathFunction(source: string, name: string): ts.FunctionDeclaration | ts.FunctionExpression {
  const found = nodesIn(parseSource("server/plugin.ts", source)).filter(
    (node): node is ts.FunctionDeclaration | ts.FunctionExpression =>
      (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name?.text === name,
  );
  // The first, so one of that name inside it is a binding of its own.
  assert.ok(found[0], `the source has no function ${name}`);
  return found[0];
}

/** The nodes of a function's parameters and body, the functions inside them included. */
const partsOf = (fn: ts.FunctionLikeDeclaration): ts.Node[] => [
  ...fn.parameters.flatMap(nodesIn),
  ...(fn.body ? nodesIn(fn.body) : []),
];

/** The expressions awaited in a function, `for await` included. */
function awaited(fn: ts.FunctionLikeDeclaration): ts.Expression[] {
  return partsOf(fn).flatMap((node) =>
    ts.isAwaitExpression(node)
      ? [node.expression]
      : ts.isForOfStatement(node) && node.awaitModifier
        ? [node.expression]
        : [],
  );
}

/** The expressions returned in a function that call something: what an async function returns is waited for as an await is. */
function returnedCalls(fn: ts.FunctionLikeDeclaration): ts.Expression[] {
  return partsOf(fn).flatMap((node) =>
    ts.isReturnStatement(node) &&
    node.expression &&
    nodesIn(node.expression).some(
      (n) => ts.isCallExpression(n) || ts.isNewExpression(n) || ts.isTaggedTemplateExpression(n),
    )
      ? [node.expression]
      : [],
  );
}

/**
 * The `await using` declarations in a function, `for (await using …)` included: each waits for its
 * resources' asyncDispose when its block ends, and nothing bounds that wait.
 */
function disposals(fn: ts.FunctionLikeDeclaration): ts.VariableDeclarationList[] {
  return partsOf(fn).filter(
    (node): node is ts.VariableDeclarationList =>
      ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.AwaitUsing,
  );
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Whether a binding name (a name or a destructuring pattern) binds `name`. */
function binds(binding: ts.BindingName, name: string): boolean {
  return ts.isIdentifier(binding)
    ? binding.text === name
    : binding.elements.some((e) => !ts.isOmittedExpression(e) && binds(e.name, name));
}

/**
 * Every binding of `name` in a function, as it reads in the source: among its own parameters (the
 * parameter), a `const`, `let` or `var` (the whole declaration), the parameters of every function
 * inside it (the parameter list: functions, arrows, methods, accessors, constructors), a `catch`
 * clause's variable, and a function or class of that name.
 */
function bindingsOf(name: string, fn: ts.FunctionLikeDeclaration): string[] {
  const found = fn.parameters.filter((p) => binds(p.name, name)).map((p) => p.getText());
  for (const node of partsOf(fn)) {
    if (ts.isVariableDeclarationList(node) && node.declarations.some((d) => binds(d.name, name)))
      found.push(node.getText());
    if (isRunnableFunction(node) && node.parameters.some((p) => binds(p.name, name))) {
      found.push(node.getSourceFile().text.slice(node.parameters.pos, node.parameters.end).trim());
    }
    if (ts.isCatchClause(node) && node.variableDeclaration && binds(node.variableDeclaration.name, name))
      found.push(node.variableDeclaration.getText());
    if (
      (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassLike(node)) &&
      node.name?.text === name
    ) {
      found.push(`${ts.isClassLike(node) ? "class" : "function"} ${name}`);
    }
  }
  return found;
}

/** How often `name` is assigned in a function: assignments, `++` and `--`, and a binding's value or default. */
function assignments(name: string, fn: ts.FunctionLikeDeclaration): number {
  const is = (node: ts.Node) => ts.isIdentifier(node) && node.text === name;
  // An assignment's target, destructuring included, also through a type assertion or a non-null assertion.
  const targets = (node: ts.Expression): boolean =>
    is(node) ||
    ((ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isSatisfiesExpression(node)) &&
      targets(node.expression)) ||
    (ts.isArrayLiteralExpression(node) &&
      node.elements.some((e) => targets(ts.isSpreadElement(e) ? e.expression : e))) ||
    (ts.isObjectLiteralExpression(node) &&
      node.properties.some((p) =>
        ts.isShorthandPropertyAssignment(p)
          ? is(p.name)
          : ts.isPropertyAssignment(p)
            ? targets(p.initializer)
            : ts.isSpreadAssignment(p) && targets(p.expression),
      )) ||
    (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && targets(node.left));
  const increments = [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken];
  return partsOf(fn).filter(
    (node) =>
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        targets(node.left)) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        increments.includes(node.operator) &&
        targets(node.operand)) ||
      ((ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
        !ts.isVariableDeclarationList(node.initializer) &&
        targets(node.initializer)) ||
      ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
        node.initializer !== undefined &&
        is(node.name)),
  ).length;
}

/** Where the names `at` gives the stop's signal through are bound otherwise than `at.bindings` says. */
function bindingProblems(name: string, fn: ts.FunctionLikeDeclaration, at: StopPathFunction): string[] {
  const problems: string[] = [];
  for (const signal of at.signals) {
    const base = /^[\w$]+/.exec(signal)?.[0] ?? signal;
    if (!Object.hasOwn(at.bindings, base)) problems.push(`${name}: ${signal} has no binding to check`);
  }
  for (const [binding, expected] of Object.entries(at.bindings)) {
    const found = bindingsOf(binding, fn).map(oneLine);
    if (found.length !== 1 || found[0] !== expected) {
      problems.push(`${name} binds ${binding} as ${found.join(" and ") || "nothing"}, not only as ${expected}`);
    }
    if (assignments(binding, fn) !== (expected.startsWith("const ") ? 1 : 0))
      problems.push(`${name} assigns ${binding} elsewhere`);
  }
  return problems;
}

/** The names of `OWN_NAMES` that function `name` binds itself: as a parameter, variable, function or class, or by assigning it. */
function ownNameProblems(name: string, fn: ts.FunctionLikeDeclaration): string[] {
  return OWN_NAMES.filter((own) => bindingsOf(own, fn).length > 0 || assignments(own, fn) > 0).map(
    (own) => `${name} binds ${own} itself`,
  );
}

/** A name or a chain of names (`a.b.c`), without optional chaining. */
function isDottedName(node: ts.Expression): boolean {
  return (
    ts.isIdentifier(node) ||
    (ts.isPropertyAccessExpression(node) && !node.questionDotToken && isDottedName(node.expression))
  );
}

/**
 * Ends by the stop's deadline, failing closed: `stop.wait(work, <the stop's deadline>, …)`, which may
 * go on with `.catch(() => null)` or `.catch(() => undefined)` and `.finally(() => { … })` that
 * waits for nothing; a call that passes the stop's signal as an argument; `Promise.all` or
 * `Promise.allSettled` of a list whose every item is bounded; a function on the stop path, which
 * this check covers itself; or a named exception. Anything else is not.
 */
function bounded(expression: ts.Expression, at: StopPathFunction): boolean {
  if (at.exceptions.includes(oneLine(expression.getText()))) return true;
  // The `.catch` and `.finally` steps the call goes on with, the last one first.
  const steps: ts.CallExpression[] = [];
  let call: ts.Expression = expression;
  while (ts.isParenthesizedExpression(call)) call = call.expression;
  while (
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    !call.expression.questionDotToken &&
    ["catch", "finally"].includes(call.expression.name.text) &&
    ts.isCallExpression(call.expression.expression)
  ) {
    steps.push(call);
    call = call.expression.expression;
  }
  if (!ts.isCallExpression(call) || call.questionDotToken || !isDottedName(call.expression)) return false;
  // Without the line breaks a formatter puts into a chain (`stop\n  .wait`).
  const callee = call.expression.getText().replace(/\s+/g, "");
  const args = call.arguments.map((arg) => oneLine(arg.getText()));
  if (callee === "stop.wait") return at.signals.includes(args[1] ?? "") && steps.every(waitsForNothingMore);
  if (steps.length > 0) return false;
  if (callee === "Promise.all" || callee === "Promise.allSettled") {
    const [list] = call.arguments;
    return (
      call.arguments.length === 1 &&
      list !== undefined &&
      ts.isArrayLiteralExpression(list) &&
      list.elements.length > 0 &&
      list.elements.every((item) => !ts.isSpreadElement(item) && bounded(item, at))
    );
  }
  return Object.hasOwn(STOP_PATH, callee) || args.some((arg) => at.signals.includes(arg));
}

/** A `.catch` step whose handler gives a value, or a `.finally` step whose handler is a block that returns nothing. */
function waitsForNothingMore(step: ts.CallExpression): boolean {
  const kind = (step.expression as ts.PropertyAccessExpression).name.text;
  const [handler] = step.arguments;
  if (
    step.arguments.length !== 1 ||
    handler === undefined ||
    !ts.isArrowFunction(handler) ||
    handler.parameters.length > 0 ||
    handler.modifiers?.length
  ) {
    return false;
  }
  const body = handler.body;
  if (kind === "catch")
    return body.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(body) && body.text === "undefined");
  return ts.isBlock(body) && !nodesIn(body).some(ts.isReturnStatement);
}

/** `text` read as one expression, for the check's own tests. */
function expressionOf(text: string): ts.Expression {
  const [statement] = parseSource("expression.ts", `${text};`).statements;
  assert.ok(statement !== undefined && ts.isExpressionStatement(statement), text);
  return statement.expression;
}

test("P5: no await or returned call in the stop path's functions waits without the stop's deadline, except stop.end()", () => {
  const stopping = STOP_PATH.stopping!;
  const bad = [
    // A read without a deadline, and a list with one such item.
    "settingsHandle.read().catch(() => null)",
    'Promise.all([manager.revokeAll("x", signal), claude.stop()])',
    'Promise.allSettled([manager.revokeAll("x", signal), claude.stop()])',
    // Shapes the counter-check found passing: a list that goes on after it, the signal in a callback.
    "Promise.all([written, claude.stop(), stop.wait(stop.idle(), limit, late)]).catch(() => undefined)",
    "settingsHandle.read().then((s) => keep(s, signal))",
    // Another signal than the stop's, or more waiting after the deadline.
    "slow(limit.passed)",
    "stop.wait(slow(), stop.deadline(60_000), late)",
    "stop.wait(slow(), limit, late).then(() => slower())",
    "stop.wait(slow(), limit, late).catch(() => slower())",
    "stop.wait(slow(), limit, late).finally(() => slower())",
    "revoking",
    // The stop function's exception holds only there.
    "stop.end()",
  ];
  for (const expression of bad)
    assert.equal(bounded(expressionOf(expression), stopping), false, `the check finds: ${expression}`);
  const good = [
    "stop.wait(Promise.all([written, claude.stop()]), limit, late).catch(() => undefined)",
    'Promise.allSettled([manager.revokeAll("x", signal), leftovers.finish(signal, next)])',
    "nextStart(connection, limit.passed ? undefined : limit)",
  ];
  for (const expression of good)
    assert.equal(bounded(expressionOf(expression), stopping), true, `the check lets pass: ${expression}`);
  const source = readFileSync(join(import.meta.dirname, "..", "server", "plugin.ts"), "utf8");
  for (const [name, at] of Object.entries(STOP_PATH)) {
    assert.ok(awaited(stopPathFunction(source, name)).length > 0, `${name} awaits something`);
    assert.deepEqual(unbounded(source, name, at), [], `the stop path in server/plugin.ts`);
  }
});

/**
 * What the check finds in function `name` of `source`: a name the stop's signal goes through that is
 * bound otherwise, each await or returned call that is not bounded, and each `await using`.
 */
function unbounded(source: string, name: string, at: StopPathFunction): string[] {
  const fn = stopPathFunction(source, name);
  return [
    ...ownNameProblems(name, fn),
    ...bindingProblems(name, fn, at),
    ...[...awaited(fn), ...returnedCalls(fn)]
      .filter((expression) => !bounded(expression, at))
      .map((expression) => `${name} waits without the stop's deadline: ${expression.getText()}`),
    ...disposals(fn).map(
      (declaration) => `${name} waits without the stop's deadline: ${oneLine(declaration.getText())}`,
    ),
  ];
}

test("P5: the stop path's source check finds a signal variable that does not hold the stop's signal", () => {
  const source = [
    "async function stopping() {",
    '  const limit = limitOf(STOP_BUDGET_MS, "stop");',
    "  const signal = timeoutSignal(60_000);",
    '  await manager.revokeAll("the plugin stopped", signal);',
    "}",
  ].join("\n");
  assert.ok(
    unbounded(source, "stopping", STOP_PATH.stopping!).some((problem) =>
      problem.startsWith("stopping binds signal as const signal = timeoutSignal(60_000)"),
    ),
    "a `signal` of its own is not the stop's",
  );
});

test("P5: the stop path's source check finds a read of the settings whose limit the stop's deadline does not end", () => {
  const source = [
    "async function nextStart(c, stopLimit: Deadline | undefined) {",
    '  const readLimit = limitOf(STOP_READ_MS, "stop read");',
    "  return stop.wait(settingsHandle.read(), readLimit, late);",
    "}",
  ].join("\n");
  assert.ok(
    unbounded(source, "nextStart", STOP_PATH.nextStart!).some((problem) =>
      problem.startsWith('nextStart binds readLimit as const readLimit = limitOf(STOP_READ_MS, "stop read")'),
    ),
    "a read limit of its own alone is not the stop's",
  );
});

test("P5: the stop path's source check finds a promise a stop-path function returns without the stop's deadline", () => {
  const source = ["async function nextStart(c) {", "  return settingsHandle.read();", "}"].join("\n");
  assert.ok(
    unbounded(source, "nextStart", STOP_PATH.nextStart!).some((problem) => problem.includes("settingsHandle.read()")),
    "the returned read is found",
  );
});

test("P5: the stop path's source check takes only its own functions for stop-path functions", () => {
  for (const expression of ["toString(slow())", "constructor(slow())", "hasOwnProperty(slow())"]) {
    assert.equal(bounded(expressionOf(expression), STOP_PATH.stopping!), false, `the check finds: ${expression}`);
  }
});

test("P5: the stop path's source check finds a helper or a stop-path function that a stop-path function binds itself", () => {
  const forms = (name: string) => [
    `const ${name} = (p, s, m) => p;`,
    `let ${name} = (p, s, m) => p;`,
    `function ${name}(p, s, m) { return p; }`,
    `${name} = (p, s, m) => p;`,
    `const { ${name} } = helpers;`,
    `[0].map((${name}) => ${name});`,
  ];
  for (const name of OWN_NAMES) {
    for (const form of forms(name)) {
      const source = [
        "async function stopping() {",
        '  const limit = limitOf(STOP_BUDGET_MS, "stop");',
        "  const signal = limit.passed ? stop.timeoutSignal(STOP_BUDGET_MS) : limit.signal(Infinity);",
        `  ${form}`,
        "  await stop.wait(slow(), limit, late);",
        "}",
      ].join("\n");
      assert.ok(
        unbounded(source, "stopping", STOP_PATH.stopping!).some(
          (problem) => problem === `stopping binds ${name} itself`,
        ),
        `the check finds: ${form}`,
      );
    }
    const asParameter = ["async function stopPlugin(" + name + ") {", "  await stopping();", "}"].join("\n");
    assert.deepEqual(
      unbounded(asParameter, "stopPlugin", STOP_PATH.stopPlugin!),
      [`stopPlugin binds ${name} itself`],
      `a parameter ${name}`,
    );
  }
});

test("P5: the stop path's source check reads a parameter list with a call in it to its end", () => {
  const forms = [
    // The shape of the callback the stop's turn runs in `stopping`.
    "const revoking = lock.exclusive(async (x = f(), { stop } = fakes) => {",
    "const revoking = lock.exclusive(async function (x = f(), stop) {",
    "const revoking = lock.exclusive(async (x = f()): Promise<void> => { try { g(); } catch ({ e = f(), stop }) {",
  ];
  for (const form of forms) {
    const closing = form.includes("catch") ? "} });" : "});";
    const source = [
      "async function stopping() {",
      '  const limit = limitOf(STOP_BUDGET_MS, "stop");',
      "  const signal = limit.passed ? stop.timeoutSignal(STOP_BUDGET_MS) : limit.signal(Infinity);",
      `  ${form}`,
      "    await stop.wait(settingsHandle.read(), limit, late);",
      `  ${closing}`,
      "  await stop.wait(revoking, limit, late).catch(() => null);",
      "}",
    ].join("\n");
    assert.deepEqual(
      unbounded(source, "stopping", STOP_PATH.stopping!),
      ["stopping binds stop itself"],
      `the check finds: ${form}`,
    );
  }
});

test("P5: the stop path's source check reads code after a string with // in it", () => {
  const source = [
    "async function stopPlugin() {",
    '  log("see https://example.com"); await settingsHandle.read();',
    "}",
  ].join("\n");
  assert.deepEqual(unbounded(source, "stopPlugin", STOP_PATH.stopPlugin!), [
    "stopPlugin waits without the stop's deadline: settingsHandle.read()",
  ]);
  // Comments are no code, and strings and regular expressions that look like comments hide none.
  const tricky = [
    "async function stopPlugin() {",
    "  a(\"//x\", '/*', `//`); // await note()",
    "  b(/\\/\\/[/]/, 4 / 2); /* await note() */ await c();",
    "}",
  ].join("\n");
  assert.deepEqual(
    unbounded(tricky, "stopPlugin", STOP_PATH.stopPlugin!),
    ["stopPlugin waits without the stop's deadline: c()"],
    "comments go, strings and regular expressions stay",
  );
});

test("a notification Paseo does not show because its agent is open on screen is passed on as Paseo answered it", async () => {
  const h = createHarness({});
  const host = new PluginStop().host(h.server);
  assert.deepEqual(await host.notify({ title: "t", body: "b" }), { status: "sent", notificationId: "1" });
  h.answerNotifications({ status: "suppressed", reason: "focused" });
  assert.deepEqual(await host.notify({ title: "t", body: "b", key: "k" }), { status: "suppressed", reason: "focused" });
  assert.equal(h.notifications.length, 2);
});

test("P5: the stop path's source check finds a parameter of a method, accessor or constructor that shadows the stop's signal", () => {
  const own = "const signal = limit.passed ? stop.timeoutSignal(STOP_BUDGET_MS) : limit.signal(Infinity)";
  // Each form, and the parameter list the check should name for it.
  const forms: Array<[string, string]> = [
    ["const helper = { run(signal) { return settingsHandle.read(signal); } };", "signal"],
    [
      "const helper = { async run(signal: AbortSignal) { await settingsHandle.read(signal); } };",
      "signal: AbortSignal",
    ],
    ["const helper = { async *run(x, signal) { await settingsHandle.read(signal); } };", "x, signal"],
    [
      "const helper = { async run<T>(signal: AbortSignal): Promise<T> { return settingsHandle.read(signal); } };",
      "signal: AbortSignal",
    ],
    ["const helper = { set run(signal) { void settingsHandle.read(signal); } };", "signal"],
    ["class Helper { constructor(signal) { void settingsHandle.read(signal); } }", "signal"],
    ["class Helper { async run(signal) { await settingsHandle.read(signal); } }", "signal"],
    // Shapes a pattern missed: names that are keywords, strings or computed, brackets in a return type or generic.
    ["const helper = { with(signal) { return settingsHandle.read(signal); } };", "signal"],
    ["const helper = { for(signal) { return settingsHandle.read(signal); } };", "signal"],
    ["const helper = { 'run'(signal) { return settingsHandle.read(signal); } };", "signal"],
    ["const helper = { ['run'](signal) { return settingsHandle.read(signal); } };", "signal"],
    ["const helper = { run(signal): Promise<(x: number) => void> { return settingsHandle.read(signal); } };", "signal"],
    ["const helper = { run<T extends () => void>(signal) { return settingsHandle.read(signal); } };", "signal"],
  ];
  for (const [form, list] of forms) {
    const source = [
      "async function stopping() {",
      '  const limit = limitOf(STOP_BUDGET_MS, "stop");',
      `  ${own};`,
      `  ${form}`,
      "  await stop.wait(slow(), limit, late);",
      "}",
    ].join("\n");
    assert.deepEqual(
      unbounded(source, "stopping", STOP_PATH.stopping!),
      [`stopping binds signal as ${own} and ${list}, not only as ${own}`],
      `the check finds: ${form}`,
    );
  }
  // Brackets before a block that are no parameters bind nothing.
  const source = [
    "async function stopping() {",
    '  const limit = limitOf(STOP_BUDGET_MS, "stop");',
    `  ${own};`,
    "  if (signal.aborted) { log(signal); } else if (signal) { log(1); }",
    "  for (const x of [signal]) { log(x); }",
    "  while (signal) { break; }",
    "  switch (signal) { default: }",
    "  await stop.wait(slow(), signal, late);",
    "}",
  ].join("\n");
  assert.deepEqual(unbounded(source, "stopping", STOP_PATH.stopping!), []);
});

test("P5: the stop path's source check counts an await using as a wait without a deadline", () => {
  // The resource's asyncDispose is waited for when the block ends, with no deadline. The check parses strings,
  // so the declaration is source text here, not code of this test.
  for (const form of ["await using held = openHeld();", "for (await using held of openAll()) log(held);"]) {
    const source = ["async function stopPlugin() {", `  ${form}`, "  await stopping();", "}"].join("\n");
    assert.deepEqual(
      unbounded(source, "stopPlugin", STOP_PATH.stopPlugin!),
      [
        `stopPlugin waits without the stop's deadline: ${form.includes("for") ? "await using held" : "await using held = openHeld()"}`,
      ],
      form,
    );
  }
  // A plain using waits for nothing.
  const plain = ["async function stopPlugin() {", "  using held = openHeld();", "  await stopping();", "}"].join("\n");
  assert.deepEqual(unbounded(plain, "stopPlugin", STOP_PATH.stopPlugin!), []);
});

test("P5: the stop path's source check finds the stop's deadline assigned through a type assertion or a non-null assertion", () => {
  for (const line of [
    "readLimit! = stop.deadline(60_000);",
    "(readLimit as Deadline) = stop.deadline(60_000);",
    "(<Deadline>readLimit) = stop.deadline(60_000);",
    "(readLimit satisfies Deadline) = stop.deadline(60_000);",
    "[readLimit!] = [stop.deadline(60_000)];",
    "({ s: readLimit as Deadline } = { s: stop.deadline(60_000) });",
  ]) {
    const source = [
      "async function nextStart(connection, stopLimit: Deadline | undefined) {",
      '  const readLimit = limitOf(STOP_READ_MS, "stop read", stopLimit);',
      `  ${line}`,
      "  return stop.wait(settingsHandle.read(), readLimit, late);",
      "}",
    ].join("\n");
    assert.ok(
      unbounded(source, "nextStart", STOP_PATH.nextStart!).includes("nextStart assigns readLimit elsewhere"),
      line,
    );
  }
});
