import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { createPlugin, type TimeLimitPurpose } from "../server/plugin";
import { forgetRefusedLogins, InfisicalClient } from "../server/infisical";
import { logLine, outside } from "../server/log-text";
import { fetchProxyCa } from "../server/proxy-ca";
import { DataFolder } from "../server/data-dir";
import { DeadlineError } from "../server/deadline";
import { LeaseEndedError, LockWaitAbortedError } from "../server/host-lock";
import {
  errorText,
  HOOK_LAUNCH_FAILED,
  PASEO_CALLS,
  PluginLateLaunchError,
  PluginStoppingLaunchError,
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
import { queueChangeRpc, queueRpc, queueSettingsRpc, queueTextRpc } from "../shared/queue-rpc";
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
  builtInEnv,
} from "./harness";
import { WRAP_HOOKS, workspace, type PacedCall } from "./fake-host";
import { paseoFixture } from "./box-fixtures";
import { manualClock } from "./manual-clock";
import { messageOf } from "../shared/one-line";
import { tempDir } from "./temp-dir";
import { LOCAL_HOST } from "./local-host";

/** The changes the plugin made to Paseo: agents created, archived or given metadata, workspaces archived. */
const CHANGES = new Set(["agents.create", "agent.setMetadata", "agent.archive", "workspace.archive"]);
const changes = (h: { calls: PacedCall[] }) =>
  h.calls.filter((call) => CHANGES.has(call.op)).map((call) => `${call.op} ${call.id ?? ""}`);

/*
 * Invariants P1-P3: once the plugin's stop has begun, no RPC or hook starts work, and nothing, also
 * work under way, changes Paseo or sends a notification; work one began before it ends before the
 * stop does; once the stop is over, nothing lands. See invariants P1 to P3.
 */

/** What every RPC answers once the plugin stopped. */
const STOPPED = "The plugin stopped";

const FIXTURES = join(import.meta.dirname, "fixtures");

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
      // A socket has a mode, and nothing to read.
      else if (entry.isSocket()) out[path] = `${statSync(path).mode}`;
      else out[path] = `${statSync(path).mode} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    }
  };
  walk(dir);
  return out;
}

/** How many times Podman started: the stand-in (test/fixtures/podman.mjs) notes each start but `info` in `dir`. */
function boxStarts(dir: string): number {
  try {
    return readFileSync(join(dir, "podman-runs"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

function start(extra: Parameters<typeof createPlugin>[1] = {}, claude: Partial<ClaudeSettings> = {}) {
  const daemonEnv = builtInEnv();
  const boxDir = daemonEnv.XDG_RUNTIME_DIR!;
  const h = createHarness(
    { infisicalUrl: mock.url, defaultServices: ["test-b"] },
    {
      gatewayUrl: `http://${LOCAL_HOST}:9/account/{account}`,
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
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.workspaces.set("ws-fork", workspace("ws-fork", "prj-a", "Alpha"));
  const logs: string[] = [];
  const probes: string[] = [];
  // The plugin's clock moves only when a test advances it: the upkeep and every later task wait for that, and the
  // stop for its owners unless its time limit is ended by hand (`handLimit`, `stopAtOnce`).
  const clock = manualClock();
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    time: clock.clock,
    claudeProbe: async (url) => {
      probes.push(url);
      return { status: 200, headers: {} };
    },
    ...extra,
  });
  return { h, stop, logs, probes, boxDir, clock };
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

test("P8: Paseo lets no account without daemon.manage call the plugin: no RPC or subscription asks for less", async () => {
  const { h, stop } = start();
  const all = ["daemon.read", "workspace.read", "workspace.write", "workspace.manage", "access.manage"];
  h.callsComeFrom({
    account: { id: "guest", service: false, label: "Guest", permissions: all, metadata: {} },
    origin: { sessionId: "session-1", transport: "direct" },
  });
  const refused = /^Session is not authorized for plugin RPC agentbox\./;
  assert.ok(h.rpcNames().length > 40, "every RPC is there");
  // Those of the queue name it themselves; any other leaves it to Paseo's default.
  const named = [queueRpc, queueTextRpc, queueChangeRpc, queueSettingsRpc].map(({ name }) => [name, ["daemon.manage"]]);
  assert.deepEqual(h.namedPermissions(), Object.fromEntries(named));
  for (const name of h.rpcNames())
    await assert.rejects(h.rpc(name, {}), (error: Error) => refused.test(error.message), name);
  for (const name of h.subscriptionNames())
    assert.throws(
      () => h.subscribe(name, {}),
      (error: Error) => refused.test(error.message),
      name,
    );
  await stop();
});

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
    boxStarts: boxStarts(boxDir),
    infisical: mock.calls.length,
    files: files(h.dir),
    reloaded: [...h.reloaded],
    metadata: h.ops("workspace.setMetadata").length,
    changes: changes(h).length,
    probes: probes.length,
  };
  const names = h.rpcNames();
  // Every RPC the plugin registers, including the Claude accounts' and the box list.
  for (const name of ["agentbox.status", "agentbox.credentials.save", "agentbox.claude.reopen", "agentbox.boxes"]) {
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
    infisicalUrl: "https://infisical.example.com",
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
  assert.equal(h.ops("workspace.setMetadata").length, before.metadata, "no workspace metadata written");
  assert.equal(
    changes(h).length,
    before.changes,
    "no agent created, archived or given metadata, no workspace archived",
  );
  assert.equal(probes.length, before.probes, "no Claude account checked");
  assert.equal(boxStarts(boxDir), before.boxStarts, "no Podman started");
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
  assert.deepEqual(lines, ["agentbox.status failed: error (ENOENT)"]);
});

/** A hook share far beyond what the tests below take: they end at once. */
const SHARE = { budgetMs: 5_000, boundMs: 0 };

/** An error whose message carries a secret, as a file system error with a path or a parse error with its input would. */
const leaking = () => Object.assign(new Error(`read ${CLIENT_SECRET}`), { code: "EACCES" });

for (const [hook, shown] of [
  ["agent.open.before", HOOK_LAUNCH_FAILED],
  ["agent.turn.after", RPC_FAILED],
] as const) {
  test(`S6: a hook handler that throws another error carrying a secret gives Paseo a fixed text and logs the hook and its code (${hook})`, async () => {
    const h = createHarness({});
    const lines: string[] = [];
    const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
    host.addHook(hook, () => Promise.reject(leaking()), SHARE);
    await assert.rejects(h.runHook(hook, { request: openRequest() }), (error: Error) => {
      assert.equal(error.message, shown);
      return true;
    });
    assert.deepEqual(lines, [`${hook} failed: error (EACCES)`]);
  });
}

test("S6: a hook handler that throws at once, before it returns a promise, is filtered as one that rejects", async () => {
  const h = createHarness({});
  const lines: string[] = [];
  const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
  host.addHook(
    "agent.turn.after",
    () => {
      throw leaking();
    },
    SHARE,
  );
  await assert.rejects(h.runHook("agent.turn.after", {}), (error: Error) => error.message === RPC_FAILED);
  assert.deepEqual(lines, ["agent.turn.after failed: error (EACCES)"]);
});

test("a hook handler's RpcError, PluginLateLaunchError and DeadlineError reach Paseo with their texts, logging nothing", async () => {
  const h = createHarness({});
  const lines: string[] = [];
  const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
  const errors: Array<[Error, string]> = [
    [new RpcError(logLine`Agentbox: the vault is locked`), "Agentbox: the vault is locked"],
    [new PluginLateLaunchError(), new PluginLateLaunchError().message],
    [new DeadlineError(0), "The time limit ran out"],
  ];
  let next = 0;
  host.addHook("agent.open.before", () => Promise.reject(errors[next++]?.[0]), SHARE);
  for (const [, expected] of errors) {
    await assert.rejects(
      h.runHook("agent.open.before", { request: openRequest() }),
      (error: Error) => error.message === expected,
    );
  }
  assert.deepEqual(lines, [], "an error built for the user is no failure of the plugin");
});

test("a hook handler that answers gives Paseo its answer", async () => {
  const h = createHarness({});
  const host = new PluginStop().host(h.server);
  const request = openRequest();
  host.addHook("agent.open.before", async (payload) => ({ ...payload.request, env: { A: "1" } }), SHARE);
  assert.deepEqual(await h.runHook("agent.open.before", { request }), { ...request, env: { A: "1" } });
});

for (const call of ["discover", "fetch"] as const) {
  test(`S6: a usage ${call} that throws another error carrying a secret gives Paseo a fixed text and logs the source and its code`, async () => {
    const h = createHarness({});
    const lines: string[] = [];
    const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
    host.registerUsageSource({
      id: "claude-accounts",
      label: "Claude account",
      input: z.unknown(),
      discover: () => Promise.reject(leaking()),
      fetch: () => Promise.reject(leaking()),
    });
    const source = h.usageSource();
    await assert.rejects(
      call === "discover" ? source.discover({ kind: "global" }) : source.fetch({}),
      (error: Error) => error.message === RPC_FAILED,
    );
    assert.deepEqual(lines, [`claude-accounts.${call} failed: error (EACCES)`]);
  });
}

test("a usage fetch that fails with an RpcError gives Paseo its text, logging nothing", async () => {
  const h = createHarness({});
  const lines: string[] = [];
  const host = new PluginStop({ log: (line) => lines.push(line) }).host(h.server);
  host.registerUsageSource({
    id: "claude-accounts",
    label: "Claude account",
    input: z.unknown(),
    discover: async () => [],
    fetch: () => Promise.reject(new RpcError(logLine`Claude account a is no longer listed`)),
  });
  await assert.rejects(
    h.usageSource().fetch({}),
    (error: Error) => error.message === "Claude account a is no longer listed",
  );
  assert.deepEqual(lines, []);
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
    behind: null,
    untrusted: false,
    working: null,
  };
  handle(statusRpc, () => ({ ...status, lastError: { message: made, at: "now" } }));
  // @ts-expect-error a session's last error is a LogText, not a string.
  handle(statusRpc, () => ({ ...status, lastError: { message: plain, at: "now" } }));
  const catalog = { services: [], fetchedAt: null, failure: null, waiting: false, configProblems: [], hostId: "h" };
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
  handle(testConnectionRpc, () => ({ ok: false, steps: [{ ...step, detail: made }], ranAt: "now", ranWith: {} }));
  // @ts-expect-error a test step's detail is a LogText, not a string.
  handle(testConnectionRpc, () => ({ ok: false, steps: [{ ...step, detail: plain }], ranAt: "now", ranWith: {} }));
  // The app parses the answer into the same text, as a string.
  const read: string | null = proxyCaRpc.output.parse({ ...ca, error: made }).error;
  assert.equal(read, plain);
  assert.throws(() => proxyCaRpc.output.parse({ ...ca, error: 5 }));
});

test("an answer's error field shows the fixed text of the plugin's own errors: data folder, time limit, host lock", async () => {
  const dir = tempDir("av-errtext-");
  symlinkSync(tempDir("av-errtext-target-"), join(dir, "linked"));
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
  const { release, asked } = holdMetadata(h);
  const trusting = h.rpc("agentbox.trust", { workspaceId: "ws-fork" });
  await asked;
  const stopping = stop();
  await settle(300);
  release();
  await stopping;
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
  // The answer is taken at once: the change may be refused while the stop runs, before the stop returns.
  const answer = h
    .rpc("agentbox.credentials.save", { clientId: "id-new", clientSecret: "secret-new", infisicalUrl: mock.url })
    .then(
      () => "saved",
      (error: unknown) => messageOf(error),
    );
  await stop();
  await settle(300);
  assert.equal(await answer, STOPPED);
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
  h.setSettings({ proxyUrl: mock.proxyUrl, caFile: "" });
  await settle(300);
  const testing = h.rpc("agentbox.test-connection", {});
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
  const { release, asked } = holdMetadata(h);
  // The answer is taken at once: the allowing may be refused while the stop runs, before the stop returns.
  const answer = h.rpc("agentbox.trust", { workspaceId: "ws-fork" }).then(
    () => "allowed",
    (error: unknown) => messageOf(error),
  );
  await asked;
  await stop();
  const atStop = files(h.dir);
  release();
  await settle(300);
  assert.equal(await answer, STOPPED);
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
    boxStarts: boxStarts(boxDir),
    infisical: mock.calls.length,
    files: files(h.dir),
    reloaded: [...h.reloaded],
    sent: h.sent.length,
    metadata: h.ops("workspace.setMetadata").length,
    changes: changes(h).length,
    notifications: h.notifications.length,
    probes: probes.length,
  };
  const seen = new Set<string>();
  for (const [name, handler] of hooks) {
    // A launch hook's first handler, the vault's, refuses its start instead: it would start outside the box (S5,
    // "Launch wrap"), and that refuses the whole start. A later one (the Switchboard part's) leaves the request as it is.
    const first = !seen.has(name);
    seen.add(name);
    if (first && (WRAP_HOOKS as readonly string[]).includes(name))
      await assert.rejects(handler(anyHook), PluginStoppingLaunchError, `${name} refuses its start`);
    else assert.equal(await handler(anyHook), undefined, `${name} leaves its request as it is`);
  }
  for (const name of WRAP_HOOKS) assert.ok(seen.has(name), `${name} is registered`);
  await settle(300);
  assert.equal(mock.calls.length, before.infisical, "no request to Infisical");
  assert.deepEqual(files(h.dir), before.files, "no file written or deleted");
  assert.deepEqual(h.reloaded, before.reloaded, "no agent reloaded");
  assert.equal(h.sent.length, before.sent, "no message sent");
  assert.equal(h.ops("workspace.setMetadata").length, before.metadata, "no workspace metadata written");
  assert.equal(
    changes(h).length,
    before.changes,
    "no agent created, archived or given metadata, no workspace archived",
  );
  assert.equal(h.notifications.length, before.notifications, "no notification sent");
  assert.equal(probes.length, before.probes, "no Claude account checked");
  assert.equal(boxStarts(boxDir), before.boxStarts, "no Podman started");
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
    setMetadata: async (patch) => {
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
function holdMetadata(h: ReturnType<typeof createHarness>): { release: () => void; asked: Promise<void> } {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let ask!: () => void;
  const asked = new Promise<void>((resolve) => (ask = resolve));
  const ref = h.paseo.workspaces.ref;
  h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async (patch) => {
      ask();
      await released;
      await ref(id).setMetadata(patch);
    },
  });
  return { release, asked };
}

test("P3: a credential save under way when the stop ran out of time stores nothing after it", async () => {
  const { end, timeLimit } = handLimit("stop");
  const { h, stop } = start({ timeLimit });
  h.setSettings({ clientIdFile: "", clientSecretFile: "" });
  await settle(200);
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await settle(200);
  assert.ok(
    (await h.runHook("agent.open.before", { request: openRequest() }))?.env?.AGENT_VAULT_PROXY,
    "an agent has a session",
  );
  // Infisical takes its time with the revocation, so the save is inside its turn at the stop.
  mock.delays = { "/api/v1/agent-vault/sessions/": 1000 };
  const saving = h
    .rpc("agentbox.credentials.save", { clientId: "id-new", clientSecret: "secret-new", infisicalUrl: mock.url })
    .then(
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
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  // Account a is at its limit by a check made before the turn.
  answers.a = usage(1, 0.7, 429);
  await h.rpc("agentbox.claude.check", { account: "a" });
  // Paseo is slow to describe the agent, so the failed turn is handled across the stop.
  let refreshing!: () => void;
  const asked = new Promise<void>((resolve) => (refreshing = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    refresh: async () => {
      refreshing();
      await released;
      return ref(id).refresh();
    },
  });
  const handling = h.runHook("agent.turn.after", anyHook);
  await asked;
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
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  answers.a = usage(1, 0.7, 429);
  await h.rpc("agentbox.claude.check", { account: "a" });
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

/** What the Claude accounts' files hold for `agentId`: the accounts projects were moved to, its own move and its switches. */
function claudeRecordOf(h: ReturnType<typeof createHarness>, agentId: string) {
  const record = JSON.parse(readFileSync(join(h.dir, "data", "claude-accounts.json"), "utf8")) as {
    overrides: Record<string, { account: string }>;
    switches: Array<{ agentId: string; to: string; reason: string; continued: boolean | null }>;
  };
  const file = join(h.dir, "data", "claude-places.json");
  const { places } = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { places: {} }) as {
    places: Record<string, { account: string }>;
  };
  return {
    moved: Object.values(places).map(({ account }) => account),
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
      metadata: h.ops("workspace.setMetadata").length,
      changes: changes(h),
      notifications: h.notifications.length,
      record: claudeRecordOf(h, agentId),
    };
    release();
    await handling;
    await stopping;
    assert.deepEqual(h.reloaded, atBegin.reloaded, "no agent reloaded after the stop began");
    assert.equal(h.sent.length, atBegin.sent, "no message sent after the stop began");
    assert.equal(
      h.ops("workspace.setMetadata").length,
      atBegin.metadata,
      "no workspace metadata written after the stop began",
    );
    assert.deepEqual(
      changes(h),
      atBegin.changes,
      "no agent created, archived or given metadata, no workspace archived after the stop began",
    );
    assert.equal(h.notifications.length, atBegin.notifications, "no notification sent after the stop began");
    assert.deepEqual(atBegin.record, { moved: [], override: null, switches: [] });
    assert.deepEqual(
      claudeRecordOf(h, agentId),
      {
        moved: ["b"],
        override: null,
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
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  answers.a = usage(1, 0.7, 429);
  answers.b = usage(1, 0.9, 429);
  await h.rpc("agentbox.claude.check", { account: "b" });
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
  await h.rpc("agentbox.claude.check", { account: "b" });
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
  const checked = h.rpc("agentbox.claude.check", { account: "b" });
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
  await h.rpc("agentbox.claude.check", { account: "b" }).catch(() => undefined);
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
    const checked = h.rpc("agentbox.claude.check", { account: "b" });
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
    // Paseo still has the agent: only the plugin restarted.
    next.h.agent("agent-1");
    await next.h.rpc("agentbox.claude.check", { account: "b" });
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
  h.setSettings({ proxyUrl: mock.proxyUrl, caFile: "" });
  await settle(200);
  // An RPC under way holds the stop, so the CA's write is handed in while the stop waits.
  const { release, asked } = holdMetadata(h);
  const trusting = h.rpc("agentbox.trust", { workspaceId: "ws-fork" }).catch(() => undefined);
  await asked;
  const stopping = stop();
  await settle(50);
  fetched();
  await ticks(30);
  end("stop");
  await stopping;
  const atStop = files(h.dir);
  await settle(200);
  release();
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
    const { release, asked } = holdMetadata(h);
    const trusting = h.rpc("agentbox.trust", { workspaceId: "ws-fork" }).catch(() => undefined);
    await asked;
    const stopping = stop();
    await settle(50);
    release();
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
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.agent("agent-1");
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
    keep: () => folder.keep(path, "after\n", 0o600),
    writeTogether: () => folder.writeTogether([{ path, content: "after\n", mode: 0o600 }]),
    newFolder: () => folder.newFolder(join(dirname(path), "made")),
    removeFolder: () => folder.removeFolder(join(dirname(path), "made")),
    link: () => folder.link(path, join(dirname(path), "linked")),
    relink: () => folder.relink(path, `${path}.moved`, join(dirname(path), "linked")),
    unlink: () => folder.unlink(`${path}.moved`, join(dirname(path), "linked")),
    newFolderOutside: () => folder.newFolderOutside(join(dirname(path), "outside")),
    copyTree: () =>
      folder.copyTree(
        join(dirname(path), "outside"),
        join(dirname(path), "copied"),
        () => true,
        () => true,
      ),
    ownFiles: () => folder.ownFiles(join(dirname(path), "outside"), () => true),
    moveFolder: () => folder.moveFolder(join(dirname(path), "copied"), join(dirname(path), "moved")),
    removeTree: () => folder.removeTree(join(dirname(path), "outside"), () => true),
    removeCutOff: () => folder.removeCutOff([path]),
    // Last, so the file is gone once every write landed.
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
    metadata: h.ops("workspace.setMetadata").length,
    changes: changes(h).length,
    reloaded: h.reloaded.length,
    sent: h.sent.length,
    notifications: h.notifications.length,
  };
  const agent = paseo.agents.ref("agent-1");
  h.agent("agent-1").backgroundWork = { count: 0 };
  const handles: Record<keyof typeof PASEO_CALLS, object> = {
    agents: paseo.agents,
    agent,
    agentTimeline: agent.timeline,
    agentBackgroundWork: agent.backgroundWork,
    workspace: paseo.workspaces.ref("ws-a"),
    workspaces: paseo.workspaces,
    projects: paseo.projects,
    terminals: paseo.terminals,
    providers: paseo.providers,
    config: paseo.config,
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
  assert.equal(h.ops("workspace.setMetadata").length, before.metadata, "no workspace metadata written");
  assert.equal(
    changes(h).length,
    before.changes,
    "no agent created, archived or given metadata, no workspace archived",
  );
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
  // The stand-in program as `paseo` on the PATH, answering as Paseo: the plugin's own runner starts a real program.
  const dir = tempDir("av-cli-");
  const bin = join(dir, "bin");
  mkdirSync(bin, { mode: 0o755 });
  paseoFixture(bin);
  writeFileSync(join(dir, "behavior"), "paseo");
  const starts = () => readFileSync(join(dir, "runs"), "utf8").split("\n").length - 1;
  // The runner the plugin hands the Switchboard part, the only one that reaches Paseo's schedules.
  let cli: PaseoCli | null = null;
  const builtIn = builtInEnv();
  const { h, stop, boxDir } = start({
    daemonEnv: { ...builtIn, PATH: `${bin}:${builtIn.PATH}`, PASEO_HOME: dir },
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
  const calls = starts();
  assert.equal(calls, 1, "Paseo's CLI ran before the stop");
  const stopping = stop();
  assert.equal(h.hookCount("agent.open.before"), 0, "the stop has begun");
  // Asked for right at the stop's begin, before it is over.
  const asked = [create, remove, scheduleListArgv()].map((argv) => runner.run(argv, CLI_LIMITS));
  await stopping;
  for (const answer of await Promise.all(asked)) assert.deepEqual(answer, { ok: false, why: { kind: "stopped" } });
  assert.equal(starts(), calls, "Paseo's CLI did not start once the stop had begun");
  const kept = join(dir, "paseo.json");
  assert.deepEqual(existsSync(kept) ? JSON.parse(readFileSync(kept, "utf8")).schedules : [], [], "no schedule created");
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
    h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
    let broken = false;
    replaceSettingsRead(h, (real) => {
      if (!broken) return real();
      if (failure === "throws at once") throw new Error("settings store closed");
      if (failure === "fails") return Promise.reject(new Error("EACCES"));
      return Promise.resolve({ status: "invalid", revision: "x", error: "bad" });
    });
    const stop = createPlugin(h.server, {
      hostId: "testhost-1234",
      daemonEnv: builtInEnv(),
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
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  if (options.read) replaceSettingsRead(h, options.read);
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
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
      (await h.runHook("agent.open.before", { request: openRequest() })).env.AGENT_VAULT_PROXY,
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
    (await h.runHook("agent.open.before", { request: openRequest() })).env.AGENT_VAULT_PROXY,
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
    (await h.runHook("agent.open.before", { request: openRequest() })).env.AGENT_VAULT_PROXY,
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
    (await h.runHook("agent.open.before", { request: openRequest() })).env.AGENT_VAULT_PROXY,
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
    (await h.runHook("agent.open.before", { request: openRequest() })).env.AGENT_VAULT_PROXY,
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

test("a notification Paseo does not show because its agent is open on screen is passed on as Paseo answered it", async () => {
  const h = createHarness({});
  const host = new PluginStop().host(h.server);
  assert.deepEqual(await host.notify({ title: "t", body: "b" }), { status: "sent", notificationId: "n1" });
  h.notify.result = "suppressed";
  const open = { type: "agent", agentId: "agent-1" } as const;
  assert.deepEqual(await host.notify({ title: "t", body: "b", key: "k", open }), {
    status: "suppressed",
    reason: "focused",
  });
  assert.equal(h.notifications.length, 2);
});
