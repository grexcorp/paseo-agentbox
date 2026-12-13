// The seam of the Switchboard part (`server/switchboard/index.ts`) and its read layer
// (`server/switchboard/reads.ts`): `createPlugin` starts the part once, after the vault's hooks, and its stop
// waits for the part's `close()`; the part registers the messages document and opens its keys; while
// Switchboard still does the job, the part changes nothing in Paseo, starts no listener and runs no CLI
// call; a key folder it cannot use is logged once and keeps it off; a read over its time limit fails closed.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlugin, type PluginDeps } from "../server/plugin";
import { DataFolder } from "../server/data-dir";
import { CLI_LIMITS, PaseoCli } from "../server/paseo-cli";
import { PluginStop, type PaseoCalls } from "../server/stop";
import { createSwitchboard } from "../server/switchboard/index";
import { SwitchboardKeys, sha256 } from "../server/switchboard/keys";
import { createReads } from "../server/switchboard/reads";
import { DEFAULT_LIMITS } from "../server/switchboard/limits";
import { tokenStatusRpc } from "../shared/switchboard/rpc";
import { settingsDefinition } from "../shared/switchboard/settings";
import { createHarness, until } from "./harness";
import { createHost, prompt, startPart, type Host } from "./switchboard/harness";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { NOW, addRun, archivedAgents, turnAfter } from "./switchboard/runs";

/** The Paseo calls of the fake host that change something, and a notification. */
const CHANGES = new Set(["agent.setMetadata", "agent.archive", "agent.send", "agent.create", "workspace.archive", "notifications.send"]);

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
    log: (m) => logs.push(m),
    dataDir,
    every: () => () => undefined,
    later: () => () => undefined,
    claudeProbe: async () => ({ status: 200, headers: {} }),
    ...(switchboard ? { switchboard } : {}),
  });
  return { h, stop, registered, logs, dataDir };
}

test("createPlugin starts the part once, after the vault's hooks, with the plugin's stop, data folder and log", async () => {
  const seen: Array<{ hooks: string[]; begun: boolean; dataDir: string }> = [];
  const { stop, logs, dataDir } = plugin((h) => (host, deps) => {
    seen.push({ hooks: h.hookHandlers().map(([name]) => name), begun: deps.stop.begun, dataDir: deps.data.dir });
    deps.log("part started");
    assert.equal(typeof host.addHook, "function");
    return { close: async () => undefined };
  });
  await stop();
  assert.equal(seen.length, 1, "started once");
  const vaultHooks = ["agent.open.before", "terminal.create.before", "command.run.before", "workspace.create.after", "agent.close.after", "agent.archive.after"];
  for (const name of vaultHooks) assert.ok(seen[0]?.hooks.includes(name), `the vault's ${name} is registered before the part starts`);
  assert.deepEqual([seen[0]?.begun, seen[0]?.dataDir], [false, dataDir]);
  assert.ok(logs.includes("part started"), "the part logs through the plugin's log");
});

test("a stop runs the part's close() and returns only once it has ended", async () => {
  const events: string[] = [];
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const { stop } = plugin(() => () => ({
    close: async () => {
      events.push("close begins");
      await released;
      events.push("close ends");
    },
  }));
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
  for (const name of ["secret", "fingerprint"]) assert.ok(existsSync(join(dataDir, "switchboard", name)), `${name} written before the stop returned`);
  assert.match(readFileSync(join(dataDir, "switchboard", "secret"), "utf8"), /^[0-9a-f]{64}$/);
  assert.deepEqual(logs.filter((line) => line.includes("switchboard")), [], "nothing logged");
});

/** The part's settings while Switchboard still does the job, with every stage switched on there. */
const SWITCHBOARD_DOES_THE_JOB = {
  activeIn: "switchboard",
  stage2Enabled: true,
  listenAddress: "127.0.0.1",
  listenPort: 0,
  schedules: [{ scheduleId: "sched-1", push: true }],
  pairs: [{ fromProject: "prj_aaaaaaaaaaaaaaaa", toProject: "prj_bbbbbbbbbbbbbbbb", provider: "claude", model: "sonnet", mode: "plan" }],
  agentSchedules: { prj_aaaaaaaaaaaaaaaa: { enabled: true } },
};

function seedRun(host: Host): void {
  host.workspaces.set("ws-1", { id: "ws-1", projectId: "prj_aaaaaaaaaaaaaaaa", projectName: "Alpha", cwd: "/projects/alpha", archivedAt: null });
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

test("while Switchboard does the job, the part starts no listener, changes nothing in Paseo and runs no CLI call", async (t: TestContext) => {
  assert.ok(settingsDefinition.schema.safeParse(SWITCHBOARD_DOES_THE_JOB).success, "a valid document");
  const before = listeners();
  const fake = inProcessPaseo({ now: () => new Date().toISOString(), begin: async () => undefined });
  const started = await startPart(t, { settings: SWITCHBOARD_DOES_THE_JOB, exec: fake.exec });
  const { host } = started;
  seedRun(host);
  await until(() => existsSync(join(started.data.dir, "switchboard", "secret")), "the keys are open");
  // Every hook the part registered, as Paseo fires them: a scheduled run's turn ended, an agent opens.
  await host.fire("agent.turn.after", {
    agent: { id: "run-1", workspaceId: "ws-1", provider: "claude", cwd: "/projects/alpha", title: null, labels: { "paseo.schedule-id": "sched-1" } },
    turnId: "t1",
    outcome: { kind: "completed" },
  });
  const opened = await host.open({
    agentId: "agent-2", workspaceId: "ws-1", provider: "claude", cwd: "/projects/alpha", reason: "create", purpose: "interactive",
    title: null, background: false, labels: {}, metadata: {}, tools: [], env: { KEPT: "1" }, mcpServers: [],
  });
  assert.deepEqual(opened.env, { KEPT: "1" }, "an agent's start is left as it is");
  await started.close();
  assert.deepEqual(host.calls.filter((call) => CHANGES.has(call.op)), [], "no Paseo call that changes something, no notification");
  assert.deepEqual(fake.calls, [], "no CLI call");
  assert.equal(listeners(), before, "no listener");
});

test("a key folder the part cannot use is logged once, without a path, and changes nothing there; stage 1 runs on without it", async (t: TestContext) => {
  const host = createHost();
  await host.setSettings({ activeIn: "agent-vault", schedules: [{ scheduleId: "sched-1", push: false }] });
  const dir = join(host.dir, "data");
  mkdirSync(dir, { recursive: true });
  // A file where the part's folder belongs.
  writeFileSync(join(dir, "switchboard"), "not a folder");
  const stop = new PluginStop();
  const part = createSwitchboard(stop.host(host.server), {
    data: new DataFolder(dir, stop),
    stop,
    cli: new PaseoCli({ stop, env: {} }),
    env: {},
    now: () => new Date(NOW),
    log: (line) => host.logs.push(line),
  });
  t.after(() => stop.end());
  // As Switchboard without its store: messages and agent schedules stay off, scheduled runs are still tidied up.
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run));
  await part.close();
  assert.equal(host.logs.filter((line) => line.includes("private folder")).length, 1, host.logs.join("\n"));
  assert.match(host.logs[0] ?? "", /^switchboard: the private folder cannot be used, so messages and schedules set by agents stay off until the next start: error \(STORE_NOT_A_FOLDER\)$/);
  assert.ok(!host.logs.some((line) => line.includes(host.dir)), "no line names a path");
  assert.equal(readFileSync(join(dir, "switchboard"), "utf8"), "not a folder", "nothing changed");
  assert.deepEqual(archivedAgents(host), [run.id], "stage 1 archived the silent run");
});

test("keys that do not belong together are logged as such, holding neither value, and a second start still refuses them", async () => {
  const host = createHost();
  const dir = join(host.dir, "data");
  // A token change cut off between its files: the token hash landed, its fingerprint did not.
  const keys = await SwitchboardKeys.open(new DataFolder(dir, { land: (write) => write() }));
  await keys.setTokenHash(sha256("service-token-1"));
  const cut = new DataFolder(dir, { land: (write) => write() });
  const original = cut.writeTogether.bind(cut);
  cut.writeTogether = (files) => original(files.slice(0, 1));
  await (await SwitchboardKeys.open(cut)).setTokenHash(sha256("service-token-2"));
  const values = [keys.secret.toString("hex"), sha256("service-token-1").toString("hex"), sha256("service-token-2").toString("hex")];
  const files = () => ["secret", "token-sha256", "fingerprint"].map((name) => readFileSync(join(dir, "switchboard", name), "utf8"));
  const before = files();
  for (const start of ["first", "second"]) {
    const logs: string[] = [];
    const stop = new PluginStop();
    const part = createSwitchboard(stop.host(host.server), {
      data: new DataFolder(dir, stop),
      stop,
      cli: new PaseoCli({ stop, env: {} }),
      env: {},
      now: () => new Date(NOW),
      log: (line) => logs.push(line),
    });
    await part.close();
    await stop.end();
    // Fail closed, as SK3 decides: the next start refuses them again, so the line promises no start.
    assert.deepEqual(
      logs,
      ["switchboard: the stored keys do not belong together, so messages and schedules set by agents stay off until they are stored again: error (STORE_MISMATCH)"],
      `${start} start`,
    );
    for (const value of values) assert.ok(!logs[0]?.includes(value), `${start} start: the line holds no value`);
  }
  assert.deepEqual(files(), before, "nothing changed in the private folder");
});

/** Paseo as the part's handlers get it from the fake host: through `PluginStop.host`. */
async function wrapped(host: Host, stop: PluginStop): Promise<PaseoCalls> {
  let paseo!: PaseoCalls;
  stop.host(host.server).handle(tokenStatusRpc, (_input, context) => {
    paseo = context.paseo;
    return { set: false, usable: false };
  });
  await host.rpc(tokenStatusRpc.name, {});
  return paseo;
}

test("a read over its time limit fails closed: Paseo or the CLI that never answers counts as not read", { timeout: 20_000 }, async (t: TestContext) => {
  const host = createHost();
  const stop = new PluginStop();
  t.after(() => stop.end());
  const paseo = await wrapped(host, stop);
  const fake = inProcessPaseo({ now: () => new Date().toISOString(), begin: () => new Promise<void>(() => undefined) });
  const reads = createReads({
    settings: stop.host(host.server).registerSettings(settingsDefinition),
    cli: new PaseoCli({ stop, env: {}, exec: fake.exec }),
    limits: { ...DEFAULT_LIMITS, paseoCallMs: 50, cliMs: 50, cliMaxBufferBytes: CLI_LIMITS.cliMaxBufferBytes },
  }).on(paseo);
  seedRun(host);
  for (const name of ["refresh", "listAgents", "listProjects", "providers", "timeline", "workspace", "settingsRead"] as const) host.hang[name] = true;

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
  host.releaseSettingsReads();
});
