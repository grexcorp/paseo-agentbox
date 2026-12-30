// The seam of the Switchboard part (`server/switchboard/index.ts`) and its read layer
// (`server/switchboard/reads.ts`): `createPlugin` starts the part once, after the vault's hooks, and its stop
// waits for the part's `close()`; the part registers the messages document and opens its keys; while the
// job is turned off, the part runs only the CLI's schedule list, only reads Paseo, starts no
// listener and writes only the keys of a start with no stored secret (SC2); a key folder it cannot use is
// logged once and keeps it off; a read over its time limit fails closed.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { createPlugin, type PluginDeps } from "../server/plugin";
import { DataFolder } from "../server/data-dir";
import { logLine } from "../server/log-text";
import { CLI_LIMITS, PaseoCli } from "../server/paseo-cli";
import { Lifetime } from "../server/lifetime";
import { REAL_CLOCK, type Clock } from "../server/time";
import { PluginStop } from "../server/stop";
import { createSwitchboard } from "../server/switchboard/index";
import { SwitchboardKeys, sha256 } from "../server/switchboard/keys";
import { KeyFolder } from "../server/switchboard/key-folder";
import { ANSWER_MAX } from "../server/switchboard/answer";
import { createReads } from "../server/switchboard/reads";
import { DEFAULT_LIMITS } from "../server/switchboard/limits";
import {
  agentSchedulesRpc,
  deleteAgentScheduleRpc,
  instructionsRpc,
  listenerStatusRpc,
  listsRpc,
  pairNotesRpc,
  schedulesRpc,
  setTokenRpc,
  jobStatusRpc,
  threadsRpc,
  threadsThereRpc,
  tokenStatusRpc,
} from "../shared/switchboard/rpc";
import { settingsDefinition } from "../shared/switchboard/settings";
import { createHarness, until, boundChecked } from "./harness";
import { cutsOf } from "./disk-cuts";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";
import { allowed, answer, createHost, prompt, startPart, wallAt, type Host } from "./switchboard/harness";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { hostReads, paseoOf } from "./switchboard/host-reads";
import { assertNoBind } from "./switchboard/stage2";
import { NOW, addRun, archivedAgents, turnAfter } from "./switchboard/runs";
import { hostProfile } from "../server/host-profile";

/** How many TCP servers the process listens with now. */
const listeners = () => process.getActiveResourcesInfo().filter((kind) => kind === "TCPServerWrap").length;

type Harness = ReturnType<typeof createHarness>;

/** The vault's plugin on this repo's harness, with the part replaced by what `replace` makes when given. */
function plugin(replace?: (h: Harness) => NonNullable<PluginDeps["switchboard"]>) {
  const h = createHarness({});
  const switchboard = replace?.(h);
  const registered: string[] = [];
  const register = h.server.registerSettings.bind(h.server);
  h.server.registerSettings = (definition) => {
    registered.push(definition.id);
    return register(definition);
  };
  const logs: string[] = [];
  const dataDir = join(h.dir, "data");
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: { PATH: "/usr/bin:/bin" },
    log: boundChecked((m) => logs.push(m)),
    dataDir,
    // A clock that never moves: the upkeep and every later task never run, and the stop waits for its owners.
    time: manualClock().clock,
    claudeProbe: async () => ({ status: 200, headers: {} }),
    ...(switchboard ? { switchboard } : {}),
  });
  return { h, stop, registered, logs, dataDir };
}

test("createPlugin starts the part once, after the vault's hooks, with the plugin's stop, data folder and log", async () => {
  const seen: Array<{ hooks: string[]; begun: boolean; dataDir: string }> = [];
  const { stop, logs, dataDir } = plugin((h) => (host, deps) => {
    seen.push({
      hooks: h.hookHandlers().map(([name]) => name),
      begun: deps.stop.own("write", () => undefined).begun,
      dataDir: deps.data.dir,
    });
    deps.log(logLine`part started`);
    assert.equal(typeof host.addHook, "function");
    return { close: async () => undefined };
  });
  await stop();
  assert.equal(seen.length, 1, "started once");
  const vaultHooks = [
    "agent.open.before",
    "terminal.create.before",
    "command.run.before",
    "workspace.create.after",
    "agent.close.after",
    "agent.archive.after",
  ];
  for (const name of vaultHooks)
    assert.ok(seen[0]?.hooks.includes(name), `the vault's ${name} is registered before the part starts`);
  assert.deepEqual([seen[0]?.begun, seen[0]?.dataDir], [false, dataDir]);
  assert.ok(logs.includes("part started"), "the part logs through the plugin's log");
});

test("a stop runs the close step the part registered and returns only once it has ended", async () => {
  const events: string[] = [];
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const { stop } = plugin(() => (_host, deps) => {
    const close = async () => {
      events.push("close begins");
      await released;
      events.push("close ends");
    };
    deps.stop.own("write", close);
    return { close };
  });
  const stopped = stop().then(() => events.push("stop returned"));
  await until(() => events.includes("close begins"), "the part's close begins");
  // close() has begun and not ended, so the stop has not returned.
  assert.deepEqual(events, ["close begins"]);
  release();
  await stopped;
  assert.deepEqual(events, ["close begins", "close ends", "stop returned"]);
});

test("the plugin's part registers the messages document and opens its keys in the plugin's data folder", async () => {
  const { stop, registered, dataDir, logs } = plugin();
  await stop();
  assert.ok(registered.includes(settingsDefinition.id), "the messages document is registered");
  assert.equal(settingsDefinition.id, "messages");
  for (const name of ["secret", "fingerprint"])
    assert.ok(existsSync(join(dataDir, "switchboard", name)), `${name} written before the stop returned`);
  assert.match(readFileSync(join(dataDir, "switchboard", "secret"), "utf8"), /^[0-9a-f]{64}$/);
  assert.deepEqual(
    logs.filter((line) => line.includes("switchboard")),
    [],
    "nothing logged",
  );
});

/**
 * The part's settings while the job is turned off, with every stage switched on: stage 2 on a fixed port, so a part
 * that ignored where the job is would try a bind; its status tells, whether the port is free or taken (`assertNoBind`).
 */
const switchboardDoesTheJob = (listenPort: number) => ({
  activeIn: "not-here",
  stage2Enabled: true,
  listenAddress: "127.0.0.1",
  listenPort,
  schedules: [{ scheduleId: "sched-1", push: true }],
  pairs: [
    {
      fromProject: "prj_aaaaaaaaaaaaaaaa",
      toProject: "prj_bbbbbbbbbbbbbbbb",
      provider: "claude",
      model: "sonnet",
      mode: "plan",
    },
  ],
  agentSchedules: { prj_aaaaaaaaaaaaaaaa: { enabled: true } },
});

function seedRun(host: Host): void {
  host.workspaces.set("ws-1", {
    id: "ws-1",
    projectId: "prj_aaaaaaaaaaaaaaaa",
    projectName: "Alpha",
    cwd: "/projects/alpha",
    archivedAt: null,
  });
  host.agents.set("run-1", {
    id: "run-1",
    workspaceId: "ws-1",
    cwd: "/projects/alpha",
    provider: "claude",
    title: null,
    labels: { "paseo.schedule-id": "sched-1" },
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [prompt("Write the status report.", "t1")],
  });
}

/** The input each RPC the part registers is called with below; an RPC not named here fails those tests. */
const RPC_INPUTS: Record<string, unknown> = {
  [schedulesRpc.name]: {},
  [agentSchedulesRpc.name]: {},
  [deleteAgentScheduleRpc.name]: { id: "a0000001" },
  [tokenStatusRpc.name]: {},
  [setTokenRpc.name]: { token: "service-token-1" },
  [listenerStatusRpc.name]: {},
  [instructionsRpc.name]: { projectId: "prj_aaaaaaaaaaaaaaaa" },
  [listsRpc.name]: {},
  [pairNotesRpc.name]: {},
  [threadsRpc.name]: {},
  [threadsThereRpc.name]: {},
  [jobStatusRpc.name]: {},
};

/** The RPCs that would change something: while the job is turned off, they refuse with one sentence. */
const CHANGING_RPCS = new Set([setTokenRpc.name, deleteAgentScheduleRpc.name]);

/**
 * The RPCs that read Paseo's schedule list, each through one run of the CLI's `schedule ls`; the delete reads it
 * before its settings read, the last of its decision, refuses.
 */
const LISTING_RPCS = new Set([schedulesRpc.name, agentSchedulesRpc.name, deleteAgentScheduleRpc.name]);

/** The payload each hook the part registers is fired with below, as Paseo fires it; a hook not named here fails those tests. */
const HOOK_PAYLOADS: Record<string, unknown> = {
  // An agent opened in a project of the pair rule.
  "agent.open.before": {
    request: {
      agentId: "agent-3",
      workspaceId: "ws-1",
      provider: "claude",
      cwd: "/projects/alpha",
      reason: "create",
      purpose: "interactive",
      title: null,
      background: false,
      labels: {},
      metadata: {},
      tools: [],
      env: {},
      mcpServers: [],
    },
  },
  // A scheduled run's turn ended.
  "agent.turn.after": {
    agent: {
      id: "run-1",
      workspaceId: "ws-1",
      provider: "claude",
      cwd: "/projects/alpha",
      title: null,
      labels: { "paseo.schedule-id": "sched-1" },
    },
    turnId: "t1",
    outcome: { kind: "completed" },
  },
};

/**
 * The only Paseo calls the part may make here while the job is turned off: the agent and project list (the schedules
 * and threads RPCs) and the provider list (the lists and pair-notes RPCs). No thread is open, so the threads RPC reads
 * no origin agent.
 */
const INACTIVE_READS = new Set(["agents.list", "projects.list", "providers.snapshot"]);

type Entry = { kind: "file" | "folder"; ino: number; mtimeMs: number; mode: number; content: string };

/**
 * The data folder and everything under it (nothing when it does not exist yet), by path relative to it, with what
 * tells a change: inode, modification time, permission bits and a file's content. A folder's time changes when an
 * entry in it is made or removed, also a temporary one.
 */
function entriesIn(dir: string): Record<string, Entry> {
  const found: Record<string, Entry> = {};
  if (!existsSync(dir)) return found;
  const entry = (path: string, kind: Entry["kind"]): Entry => {
    const { ino, mtimeMs, mode } = statSync(path);
    return { kind, ino, mtimeMs, mode: mode & 0o7777, content: kind === "file" ? readFileSync(path, "utf8") : "" };
  };
  found["."] = entry(dir, "folder");
  for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(item.parentPath, item.name);
    found[relative(dir, path)] = entry(path, item.isDirectory() ? "folder" : "file");
  }
  return found;
}

/** What a first start leaves in an empty data folder: the part's folder with its secret and fingerprint, nothing else. */
const FIRST_START = [".", "switchboard", join("switchboard", "fingerprint"), join("switchboard", "secret")].sort();

/** The token hash a start with no stored secret removes. */
const TOKEN_HASH = join("switchboard", "token-sha256");

/**
 * Starts the part while the job is turned off, on a data folder `seed` fills first, and waits until the
 * keys landed and the settings applied: the start may only make the data folder private, write the secret and
 * fingerprint and remove a token hash; every other entry `seed` left stays as it was. Then calls every RPC the part
 * registers, fires every hook it registers and an agent's start, checks that no listener is open while the part
 * still runs, stops the part and checks the rest of SC2: an RPC that would change something refused; the CLI ran
 * only the schedule list, once per RPC that lists the schedules; Paseo was only read through the agent, project and
 * provider list; no notification; the agent's start as it was; nothing in the data folder changed after the keys
 * landed, not even a mode; the secret and fingerprint stored belong together. Returns the data folder's path and what `seed` left there.
 */
async function inactiveStart(
  t: TestContext,
  seed: (dataDir: string) => void,
): Promise<{ dir: string; seeded: Record<string, Entry> }> {
  const before = listeners();
  const settings = switchboardDoesTheJob(8787);
  assert.ok(settingsDefinition.schema.safeParse(settings).success, "a valid document");
  const fake = inProcessPaseo({ now: () => new Date().toISOString(), begin: async () => undefined });
  fake.schedules.push({
    id: "a0000001",
    name: "Status",
    cadence: "cron:0 9 * * *",
    target: "new-agent:claude",
    status: "active",
    nextRunAt: "2026-12-06T09:00:00.000Z",
    lastRunAt: null,
    prompt: "Write the status report.",
    cwd: "/projects/alpha",
    expiresAt: null,
  });
  let seeded: Record<string, Entry> = {};
  const started = await startPart(t, {
    settings,
    runner: fake.runner,
    seed: (dataDir) => {
      seed(dataDir);
      seeded = entriesIn(dataDir);
    },
  });
  const { host } = started;
  const dir = started.data.dir;
  seedRun(host);
  // The listener's state is pending until the start's settings applied; only then can a listener be counted.
  let status: { state: string } = { state: "pending" };
  await until(async () => {
    status = (await host.rpc(listenerStatusRpc.name, {})) as { state: string };
    return status.state !== "pending";
  }, "the start's settings applied");
  assert.equal(status.state, "not-here", "the listener knows the job is not here");
  // The start writes the keys; wait until both landed and no temporary file is left.
  await until(() => {
    const names = Object.keys(entriesIn(dir));
    return FIRST_START.every((name) => names.includes(name)) && !names.some((name) => name.endsWith(".tmp"));
  }, "the start's keys landed");
  const keys = entriesIn(dir);
  const others = Object.keys(seeded).filter((name) => !FIRST_START.includes(name) && name !== TOKEN_HASH);
  assert.deepEqual(
    Object.keys(keys).sort(),
    [...FIRST_START, ...others].sort(),
    "the start added only its secret and fingerprint and removed only a token hash",
  );
  for (const name of others) assert.deepEqual(keys[name], seeded[name], `the start left ${name} as it was`);
  assert.equal(keys["."]?.mode, 0o700, "the data folder is private");
  assert.equal(keys["switchboard"]?.mode, 0o700, "the part's folder is private");

  const names = host.rpcNames();
  assert.ok(names.includes(schedulesRpc.name), "the part registers the schedules RPC");
  for (const name of names) {
    assert.ok(name in RPC_INPUTS, `an input for ${name}: every RPC the part registers is called here`);
    const called = host.rpc(name, RPC_INPUTS[name]);
    if (CHANGING_RPCS.has(name))
      await assert.rejects(called, /^Error: Agentbox doesn't do this job now/, `${name} refuses`);
    else await called;
  }
  const hooks = host.hookNames();
  assert.ok(hooks.includes("agent.turn.after"), "the part registers agent.turn.after");
  for (const name of hooks) {
    assert.ok(name in HOOK_PAYLOADS, `a payload for ${name}: every hook the part registers is fired here`);
    await host.fire(name, HOOK_PAYLOADS[name]);
  }
  const opened = await host.open({
    agentId: "agent-2",
    workspaceId: "ws-1",
    provider: "claude",
    cwd: "/projects/alpha",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    env: { KEPT: "1" },
    mcpServers: [],
  });
  assert.deepEqual(opened.env, { KEPT: "1" }, "an agent's start is left as it is");
  assert.equal(listeners(), before, "no listener while the part runs");
  await assertNoBind(host);
  await started.close();
  assert.equal(listeners(), before, "no listener after the stop");

  assert.deepEqual(
    fake.calls.map((call) => call.argv),
    names.filter((name) => LISTING_RPCS.has(name)).map(() => ["schedule", "ls", "--json"]),
    "the CLI ran only the schedule list, once per RPC that lists the schedules",
  );
  assert.deepEqual(
    host.calls.filter((call) => !INACTIVE_READS.has(call.op)),
    [],
    "Paseo only read through the agent, project and provider list",
  );
  assert.deepEqual(host.notifications, [], "no notification");
  assert.deepEqual(entriesIn(dir), keys, "nothing in the data folder changed after the keys landed");
  // A next start opens the keys only when the fingerprint belongs to the secret; opening them writes nothing.
  const reopened = await SwitchboardKeys.open(KeyFolder.in(new DataFolder(dir, new PluginStop())));
  assert.equal(
    reopened.secret.toString("hex"),
    readFileSync(join(dir, "switchboard", "secret"), "utf8"),
    "the secret and fingerprint belong together",
  );
  return { dir, seeded };
}

test("SC2: while the job is turned off, the part's RPCs, hooks and an agent's start run only the CLI's schedule list, only read Paseo, start no listener and write only a first start's keys", async (t: TestContext) => {
  await inactiveStart(t, (dataDir) => assert.ok(!existsSync(dataDir), "a first start: no data folder yet"));
});

test("SC2: while the job is turned off, a start with only a token hash stored removes it and writes a new secret and fingerprint, and the part then acts as on a first start", async (t: TestContext) => {
  const { dir } = await inactiveStart(t, (dataDir) => {
    mkdirSync(join(dataDir, "switchboard"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dataDir, TOKEN_HASH), sha256("service-token-1").toString("hex"), { mode: 0o600 });
    assert.deepEqual(
      Object.keys(entriesIn(dataDir)).sort(),
      [".", "switchboard", TOKEN_HASH].sort(),
      "only the token hash is stored",
    );
  });
  assert.ok(!existsSync(join(dir, TOKEN_HASH)), "the token hash is gone");
  assert.match(readFileSync(join(dir, "switchboard", "secret"), "utf8"), /^[0-9a-f]{64}$/, "a new secret");
});

test("SC2: while the job is turned off, a start with only a fingerprint stored replaces it with one that belongs to a new secret", async (t: TestContext) => {
  const fingerprint = join("switchboard", "fingerprint");
  const { dir, seeded } = await inactiveStart(t, (dataDir) => {
    mkdirSync(join(dataDir, "switchboard"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dataDir, fingerprint), "a".repeat(64), { mode: 0o600 });
    assert.deepEqual(
      Object.keys(entriesIn(dataDir)).sort(),
      [".", "switchboard", fingerprint].sort(),
      "only a fingerprint is stored",
    );
  });
  assert.notEqual(
    readFileSync(join(dir, fingerprint), "utf8"),
    seeded[fingerprint]?.content,
    "the fingerprint left without its secret is replaced",
  );
});

test("SC2: while the job is turned off, a first start in a data folder others can open makes it private and leaves the vault's files there as they are", async (t: TestContext) => {
  await inactiveStart(t, (dataDir) => {
    mkdirSync(dataDir, { recursive: true });
    chmodSync(dataDir, 0o755);
    writeFileSync(join(dataDir, "proxy-ca.json"), "{}", { mode: 0o644 });
    chmodSync(join(dataDir, "proxy-ca.json"), 0o644);
    mkdirSync(join(dataDir, "credentials"), { mode: 0o700 });
    writeFileSync(join(dataDir, "credentials", "client-id"), "client-1", { mode: 0o600 });
    assert.equal(entriesIn(dataDir)["."]?.mode, 0o755, "the data folder is open to others");
  });
});

test("the part answers no takeover.import RPC", async (t: TestContext) => {
  const { host } = await startPart(t);
  const name = "agentbox.sb.takeover.import";
  assert.ok(!host.rpcNames().includes(name), "no RPC of that name is registered");
  await assert.rejects(host.rpc(name, {}), { message: `no rpc ${name}` }, "calling it fails as an unknown RPC");
});

test("a key folder the part cannot use is logged once, without a path, and changes nothing there; stage 1 runs on without it", async (t: TestContext) => {
  const host = createHost();
  await host.setSettings({ activeIn: "agentbox", schedules: [{ scheduleId: "sched-1", push: false }] });
  const dir = join(host.dir, "data");
  mkdirSync(dir, { recursive: true });
  // A file where the part's folder belongs.
  writeFileSync(join(dir, "switchboard"), "not a folder");
  const stop = new Lifetime({ clock: wallAt(() => new Date(NOW)) });
  const part = createSwitchboard(stop.host(host.server), {
    data: new DataFolder(dir, stop),
    stop,
    cli: new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: {} }),
    log: (line) => host.logs.push(line),
  });
  t.after(() => stop.end());
  // As Switchboard without its store: messages and agent schedules stay off, scheduled runs are still tidied up.
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run));
  await part.close();
  assert.equal(host.logs.filter((line) => line.includes("private folder")).length, 1, host.logs.join("\n"));
  assert.match(
    host.logs[0] ?? "",
    /^switchboard: the private folder cannot be used, so messages and schedules set by agents stay off until the next start: error \(STORE_NOT_A_FOLDER\)$/,
  );
  assert.ok(!host.logs.some((line) => line.includes(host.dir)), "no line names a path");
  assert.equal(readFileSync(join(dir, "switchboard"), "utf8"), "not a folder", "nothing changed");
  assert.deepEqual(archivedAgents(host), [run.id], "stage 1 archived the silent run");
});

test("keys that do not belong together are logged as such, holding neither value, and a second start still refuses them", async () => {
  const host = createHost();
  const dir = join(host.dir, "data");
  // A token change cut off between its files: the token hash landed, its fingerprint did not.
  const keys = await SwitchboardKeys.open(KeyFolder.in(new DataFolder(dir, { land: (write) => write() })));
  // The check allows each change: the test is about the files, not about the decision a change rests on.
  await keys.setTokenHash(sha256("service-token-1"), allowed);
  const cut = new DataFolder(dir, { land: (write) => write() });
  const original = cut.writeTogether.bind(cut);
  cut.writeTogether = (files) => original(files.slice(0, 1));
  await (await SwitchboardKeys.open(KeyFolder.in(cut))).setTokenHash(sha256("service-token-2"), allowed);
  const values = [
    keys.secret.toString("hex"),
    sha256("service-token-1").toString("hex"),
    sha256("service-token-2").toString("hex"),
  ];
  const files = () =>
    ["secret", "token-sha256", "fingerprint"].map((name) => readFileSync(join(dir, "switchboard", name), "utf8"));
  const before = files();
  for (const start of ["first", "second"]) {
    const logs: string[] = [];
    const stop = new Lifetime({ clock: wallAt(() => new Date(NOW)) });
    const part = createSwitchboard(stop.host(host.server), {
      data: new DataFolder(dir, stop),
      stop,
      cli: new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: {} }),
      log: (line) => logs.push(line),
    });
    await part.close();
    await stop.end();
    // Fail closed, as SK3 decides: the next start refuses them again, so the line promises no start.
    assert.deepEqual(
      logs,
      [
        "switchboard: the stored keys do not belong together, so messages and schedules set by agents stay off until they are stored again: error (STORE_MISMATCH)",
      ],
      `${start} start`,
    );
    for (const value of values) assert.ok(!logs[0]?.includes(value), `${start} start: the line holds no value`);
  }
  assert.deepEqual(files(), before, "nothing changed in the private folder");
});

/** The part on the data folder `dir`, as a next start finds it, on `clock`. */
function startOn(dir: string, clock: Clock) {
  const logs: string[] = [];
  const stop = new Lifetime({ clock });
  const part = createSwitchboard(stop.host(createHost().server), {
    data: new DataFolder(dir, stop),
    stop,
    cli: new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: {} }),
    log: (line) => logs.push(line),
  });
  const end = async () => {
    await part.close();
    await stop.end();
  };
  return { logs, end };
}

const KEY_FILES = ["secret", "token-sha256", "fingerprint"];
const keyFiles = (dir: string) =>
  KEY_FILES.map((name) => join(dir, "switchboard", name)).map((path) =>
    existsSync(path) ? readFileSync(path, "utf8") : "",
  );
/** What lies in the keys' folder beside them. */
const besideKeys = (dir: string) => readdirSync(join(dir, "switchboard")).filter((name) => name.endsWith(".tmp"));

test("B278: a write of the keys cut off at any step leaves nothing beside them after the next start, and keys in their place stay", async () => {
  for (const first of [true, false]) {
    const live = tempDir("sb-cut-live-");
    const folder = KeyFolder.in(new DataFolder(live, { land: (write) => write() }));
    let write: () => Promise<unknown> = () => SwitchboardKeys.open(folder);
    if (!first) {
      const keys = await SwitchboardKeys.open(folder);
      await keys.setTokenHash(sha256("service-token-1"), allowed);
      write = () => keys.setTokenHash(sha256("service-token-2"), allowed);
    }
    let left = 0;
    for (const { at, dataDir } of await cutsOf(live, "switchboard", write)) {
      const what = `${first ? "a first start" : "a new token"}, ${at}`;
      const placed = keyFiles(dataDir);
      const beside = besideKeys(dataDir);
      // As a restart an hour later finds them.
      const hourAgo = Date.now() / 1000 - 3600;
      for (const name of beside) utimesSync(join(dataDir, "switchboard", name), hourAgo, hourAgo);
      const values = [...placed, ...beside.map((name) => readFileSync(join(dataDir, "switchboard", name), "utf8"))];
      if (beside.length > 0) left++;
      const { logs, end } = startOn(dataDir, REAL_CLOCK);
      await until(
        () => beside.every((name) => !besideKeys(dataDir).includes(name)),
        `${what}: nothing beside the keys`,
      );
      await end();
      assert.deepEqual(besideKeys(dataDir), [], what);
      if (placed[0] !== "") assert.deepEqual(keyFiles(dataDir), placed, `${what}: the keys stay as they are`);
      assert.match(keyFiles(dataDir)[0]!, /^[0-9a-f]{64}$/, what);
      for (const value of values)
        assert.ok(value === "" || !logs.join("\n").includes(value), `${what}: no value logged`);
    }
    assert.ok(left >= 3, `${left} cuts leave a file beside the keys`);
  }
});

test("B278: what another process may still be writing beside the keys stays until it is old, and a folder the part refuses is left as it is", async () => {
  const dir = tempDir("sb-cut-");
  const folder = join(dir, "switchboard");
  mkdirSync(folder, { mode: 0o700 });
  /** A file as a write of the secret leaves it, last written `minutes` ago. */
  const left = (name: string, minutes: number) => {
    const path = join(folder, name);
    const at = Date.now() / 1000 - minutes * 60;
    writeFileSync(path, "ab".repeat(32), { mode: 0o600 });
    utimesSync(path, at, at);
    return path;
  };
  const young = left(".secret.0123456789ab.tmp", 9);
  const old = left(".fingerprint.0123456789ab.tmp", 11);
  const time = manualClock({ wall: Date.now() });
  const { end } = startOn(dir, time.clock);
  await until(() => !existsSync(old), "an old one goes");
  assert.ok(existsSync(young), "looked at in the same run, before the old one");
  await until(() => time.dueIn().includes(10 * 60_000), "a second look is set");
  time.advance(10 * 60_000);
  await until(() => !existsSync(young), "it goes once it is old, without another start");
  await end();

  const besideRefused = left(".secret.0123456789ab.tmp", 11);
  writeFileSync(join(folder, "secret"), "no key", { mode: 0o600 });
  const keys = keyFiles(dir);
  const malformed = startOn(dir, REAL_CLOCK);
  await until(() => malformed.logs.some((line) => line.includes("STORE_MALFORMED")), "the keys are refused");
  await until(() => !existsSync(besideRefused), "what lies beside refused keys goes too");
  await malformed.end();
  assert.deepEqual(keyFiles(dir), keys, "the refused keys stay as they are");

  const kept = left(".secret.0123456789ab.tmp", 11);
  renameSync(folder, join(dir, "elsewhere"));
  symlinkSync(join(dir, "elsewhere"), folder);
  const refused = startOn(dir, REAL_CLOCK);
  await until(() => refused.logs.some((line) => line.includes("private folder")), "the folder is refused");
  await refused.end();
  assert.ok(existsSync(kept), "nothing deleted through a link");
});

// docs/classes/more-than-linear-work.md: an agent writes its answer and nothing else bounds it, so the read bounds it
// before the protocol or anything else reads it.
test("a run's first answer is read no further than ANSWER_MAX code units, never splitting a character", async (t: TestContext) => {
  const { host, reads } = await hostReads(t);
  seedRun(host);
  const run = host.agents.get("run-1")!;
  const read = async (text: string) => {
    run.timeline = [prompt("Write the status report.", "t1"), answer(text, "t1")];
    const turn = await reads.firstTurn("run-1", "t1");
    assert.equal(turn.kind, "one-turn");
    return (turn as { answer: string | null }).answer;
  };
  // Compared by length and start, so that a failure does not print the whole answer.
  const readsAs = async (text: string, expected: string) => {
    const got = (await read(text)) ?? "";
    assert.equal(got.length, expected.length);
    assert.ok(got === expected, "the answer read is the start of the answer");
  };
  const long = "silent\n" + "x".repeat(3 * ANSWER_MAX);
  await readsAs(long, long.slice(0, ANSWER_MAX));
  const atBound = "y".repeat(ANSWER_MAX);
  await readsAs(atBound, atBound);
  // A character of two code units across the bound is left out whole.
  await readsAs("z".repeat(ANSWER_MAX - 1) + "\u{1F600}" + "z", "z".repeat(ANSWER_MAX - 1));
});

// Paseo cuts a page of the timeline at 200 rows or 512 KiB, also within a turn.
test("a run whose one turn is longer than a page of Paseo's is still one turn, and one with a turn before it is not", async (t: TestContext) => {
  const { host, reads } = await hostReads(t);
  seedRun(host);
  const run = host.agents.get("run-1")!;
  const work = (turnId: string, rows: number, text = "x") => Array.from({ length: rows }, () => answer(text, turnId));
  const ofTurn = (turnId: string, rows: number, text?: string) => [
    prompt("Write the status report.", turnId),
    ...work(turnId, rows, text),
    answer("silent", turnId),
  ];
  const read = () => reads.firstTurn("run-1", "t1");
  for (const long of [ofTurn("t1", 450), ofTurn("t1", 3, "y".repeat(300_000))]) {
    run.timeline = long;
    assert.deepEqual(await read(), { kind: "one-turn", answer: "silent" });
    run.timeline = [...ofTurn("t0", 1), ...long];
    assert.deepEqual(await read(), { kind: "more-than-one-turn" });
    // Without turn IDs, as rebuilt from the provider's history, nothing says that it is the same turn.
    run.timeline = long.map(({ item }) => ({ item }));
    assert.deepEqual(await read(), { kind: "more-than-one-turn" });
  }
});

test(
  "a read over its time limit fails closed: Paseo or the CLI that never answers counts as not read",
  { timeout: 20_000 },
  async (t: TestContext) => {
    const host = createHost();
    const stop = new Lifetime();
    t.after(() => stop.end());
    const paseo = await paseoOf(host, stop);
    const fake = inProcessPaseo({
      now: () => new Date().toISOString(),
      begin: () => new Promise<void>(() => undefined),
    });
    const reads = createReads({
      settings: stop.host(host.server).registerSettings(settingsDefinition),
      cli: new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: {}, runner: fake.runner }),
      limits: { ...DEFAULT_LIMITS, paseoCallMs: 50, cliMs: 50, cliMaxBufferBytes: CLI_LIMITS.cliMaxBufferBytes },
      time: stop,
    }).on(paseo);
    seedRun(host);
    for (const name of [
      "agent.refresh",
      "agents.list",
      "projects.list",
      "providers.snapshot",
      "agentTimeline.refetch",
      "workspace.refresh",
    ] as const)
      host.hang[name] = true;
    host.late["settings.read"] = true;

    const agent = await reads.agent("run-1");
    assert.equal(agent.state, "unread");
    assert.equal((agent as { error: { code?: unknown } }).error.code, "TIME_LIMIT");
    const failed = <T>(read: { ok: boolean; error?: unknown }) => {
      assert.equal(read.ok, false);
      assert.equal((read.error as { code?: unknown }).code, "TIME_LIMIT");
    };
    failed(await reads.openAgents(true));
    failed(await reads.recentAgents(new Date(0)));
    failed(await reads.projects());
    failed(await reads.workspaceProject("ws-1"));
    failed(await reads.lists());
    assert.deepEqual(await reads.firstTurn("run-1", "t1"), { kind: "unreadable" });
    const settings = await reads.settings();
    assert.equal(settings.state, "unread");
    assert.deepEqual(await reads.scheduleList(), { ok: false, why: { kind: "timed-out", ms: 50 } });
    assert.equal(fake.calls[0]?.killed, true, "the CLI call was killed at its time limit");
    host.release("settings.read");
  },
);
