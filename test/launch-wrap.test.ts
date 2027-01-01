import { after, before, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { OpenTerminals } from "../server/open-terminals";
import { createPlugin } from "../server/plugin";
import { forgetRefusedLogins } from "../server/infisical";
import {
  Launches,
  UNKNOWN_PURPOSE,
  WRAP_CONFLICT,
  WRAP_CONFLICT_REASON,
  type LaunchesOptions,
  type LaunchHook,
} from "../server/launches";
import { BoxActions } from "../server/box-actions";
import { Boxes, OPEN_CHATS_MS } from "../server/boxes";
import { makeConnection, type Vault } from "../server/connection";
import { DataFolder } from "../server/data-dir";
import { HostLock } from "../server/host-lock";
import { logLine, outside } from "../server/log-text";
import { VaultUnavailableError, type Granted, type LiveSession, type SessionManager } from "../server/sessions";
import { SetupChecklist } from "../server/setup-checklist";
import type { PaseoCalls } from "../server/stop";
import type { ClaudeSettings } from "../shared/claude-settings";
import { settingsSchema } from "../shared/settings";
import { Lifetime } from "../server/lifetime";
import type { Clock } from "../server/time";
import { hostProfile } from "../server/host-profile";
import { agentToolsOffRpc, boxesRpc, setupRpc } from "../shared/rpc";
import {
  createHarness,
  openRequest as harnessOpenRequest,
  boundChecked,
  builtInEnv,
  netGuardFixture,
  until,
} from "./harness";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { createHost, WRAP_HOOKS, workspace } from "./fake-host";
import { agreeToBuilds, nodeFolder, notes, podmanFolder } from "./box-fixtures";
import {
  BUILT_IN_REFUSED,
  NEUTRAL_START_FILE,
  OWN_STARTER_FILE,
  neutralStartScript,
  OWN_STARTER_SOURCE,
  wrapEnvNames,
} from "../server/own-starter";
import { buildEnv } from "../server/env";
import { holderOf } from "../server/lock-reader.mjs";
import { SERVICE_PORTS } from "../server/service-forward.mjs";
import { isServiceStart } from "../server/start-env.mjs";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import { transcriptsSlug, type BoxOutcome } from "../server/built-in-boxes";
import { BOX_LABEL, containerName } from "../server/podman-boxes";
import { DATA_ROOTS_VAR, NO_BOX_HOMES } from "../server/host-profile";
import { BOX_IMAGE } from "../server/box-image";
import { BUILD_NOT_ALLOWED } from "../shared/box-actions";
import { BUILD_IMAGE_FIRST } from "../shared/setup-checklist";
import { CREATE_IMAGE_FAILED, CREATE_NOT_ALLOWED } from "../server/box-lock";
import { ATTACHMENT_FOLDER_MODE, octalMode } from "../server/attachment-folders";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";
import { propertyOptions } from "./property";
import { closedStart, PODMAN_LATE, setupReport } from "../shared/setup-checklist";
import { HOST_FACTS_MS } from "../server/setup-facts";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import { tempDir } from "./temp-dir";
import { LOCAL_HOST } from "./local-host";

/*
 * Invariants LW2 to LW5 and LW7: the start preparation (server/launches.ts), in built-in mode with the stand-in for Podman
 * (test/fixtures/podman.mjs) on the PATH, and without Podman. The starts go to the start module alone (`launchesIn`)
 * with the fake Paseo host's `PaseoCalls`; only a test that shows the plugin's own part in a start goes through the
 * plugin (`start`, `builtIn`), and says why in its first lines. The tab's own tests read it through the plugin too.
 */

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
  mock.failAll = null;
});

/** An open request as the harness makes it, in the folder of ws-a here (`/projects/a`, the project of built-in mode). */
const openRequest = (over: Record<string, unknown> = {}) => harnessOpenRequest({ cwd: "/projects/a", ...over });

/** A safe PATH for the daemon: the check takes in every folder of it, as the starter gets the daemon's PATH. */
const PATH = nodeFolder();

/**
 * The plugin with a session for project prj-a (workspace ws-a), on `daemonEnv`; stopped after the test. `other` adds
 * another plugin's launch hooks to the fake host before the vault's (`first`) or after them (`last`): Paseo runs the
 * plugins in order, each getting the request the one before returned.
 */
function start(
  t: TestContext,
  daemonEnv: NodeJS.ProcessEnv,
  settings: Record<string, unknown> = {},
  other?: { order: "first" | "last"; wrap: readonly string[] | null },
  netGuard = true,
  claude: Partial<ClaudeSettings> = {},
) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"], ...settings }, claude);
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  if (other?.order === "first") otherPlugin(h, other.wrap);
  const logs: string[] = [];
  const manual = manualClock();
  const { clock, advance } = manual;
  const netGuardPaths = netGuardFixture(netGuard);
  const userReads: number[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    time: clock,
    claudeProbe: async () => ({ status: 200, headers: {} }),
    netGuardPaths,
    // No distribution of the computer the tests run on.
    osRelease: async () => "",
    // Asked for by box mode's setup before it reads the user's login shell, and by nothing else.
    hostUser: () => {
      userReads.push(1);
      return { shell: null, home: "/nonexistent" };
    },
  });
  t.after(() => stopOnManualClock(stop, advance));
  if (other?.order === "last") otherPlugin(h, other.wrap);
  return { h, logs, advance, manual, netGuardPaths, userReads };
}

/** Another plugin's wrap, an absolute path as Paseo wants. */
const OTHER_WRAP = ["/opt/other-plugin/sandbox", "--"] as const;

/**
 * Another plugin on the fake host: in each launch hook it adds a variable of its own and, with `wrap`, starts the
 * process behind its own wrap.
 */
function otherPlugin(h: ReturnType<typeof createHarness>, wrap: readonly string[] | null) {
  for (const hook of WRAP_HOOKS)
    h.server.addHook(hook, (async ({ request }: { request: Record<string, any> }) => ({
      ...request,
      env: { ...request.env, OTHER_PLUGIN: "1" },
      ...(wrap ? { wrap: [...wrap] } : {}),
    })) as never);
}

const terminal = (over: Record<string, unknown> = {}) => ({
  workspaceId: "ws-a",
  cwd: "/projects/a",
  source: "client",
  name: null,
  command: null,
  args: [],
  input: null,
  env: {},
  ...over,
});
const command = (over: Record<string, unknown> = {}) => ({
  workspaceId: "ws-a",
  cwd: "/projects/a",
  purpose: "setup",
  command: "npm ci",
  env: { PASEO_BRANCH_NAME: "x" },
  ...over,
});

/** Every start the three hooks see: each open's reason and purpose, terminals of each source and without a command. */
const STARTS: Array<[hook: string, request: Record<string, unknown>]> = [
  ...(["create", "resume", "refresh", "import"] as const).flatMap((reason) =>
    (["interactive", "history"] as const).map((purpose): [string, Record<string, unknown>] => [
      "agent.open.before",
      openRequest({ reason, purpose }),
    ]),
  ),
  ["agent.open.before", openRequest({ workspaceId: null })],
  ["agent.open.before", openRequest({ workspaceId: "ws-unknown" })],
  ...(["client", "agent", "script", "worktree"] as const).map((source): [string, Record<string, unknown>] => [
    "terminal.create.before",
    terminal({ source, command: "npm", args: ["run", "dev"] }),
  ]),
  ["terminal.create.before", terminal()],
  ["command.run.before", command()],
  ["command.run.before", command({ purpose: "teardown", workspaceId: null })],
  // The port script of `worktree.servicePorts`: Paseo runs it as `[...wrap, command, ...args]`, without a shell.
  ["command.run.before", command({ purpose: "port", command: "./port.sh", env: { PASEO_SCRIPTNAME: "web" } })],
];

const label = (hook: string, request: Record<string, unknown>) =>
  `${hook} ${JSON.stringify({ ...request, capabilities: undefined })}`;

test("LW2: while a provider of Paseo cannot start behind a wrap, the setup checklist refuses every start", async (t) => {
  const { host, run, logs, sessions } = launchesIn(t);
  host.providers.push({ provider: "codex", launchWrap: false });
  for (const [hook, request] of STARTS) {
    await assert.rejects(
      run(hook, request),
      (error: Error) => error.message === closedStart("Update Paseo"),
      label(hook, request),
    );
    // The log names the line that closes, so a failure says which without the tab.
    assert.ok(logs.includes(`${hook}: setup is not complete, nothing starts: wrap (wrapMissing)`), logs.join(" | "));
  }
  assert.deepEqual(sessions, [], "no session for a start that never comes");
});

test("LW2: while Paseo finds no provider's program, terminals and commands still start, behind the own starter", async (t) => {
  const { host, run, data } = launchesIn(t);
  for (const provider of ["claude", "codex"])
    host.providers.push({ provider, launchWrap: true, status: "unavailable" });
  for (const [hook, request] of STARTS.filter(([hook]) => hook !== "agent.open.before")) {
    const out = await run(hook, request);
    assert.equal(out?.wrap?.[1], join(data, "own-starter.mjs"), label(hook, request));
  }
});

test("LW2: the setup checklist refuses every start while a provider behind the wrap gets Paseo's agent tools", async (t) => {
  const { host, run, data } = launchesIn(t);
  host.providers.push({ provider: "claude", launchWrap: true });
  host.daemonConfig.value = { tools: { enabled: true }, providers: { claude: { paseoTools: { enabled: true } } } };
  await assert.rejects(
    run("terminal.create.before", terminal()),
    (error: Error) => error.message === closedStart("Turn off Paseo's agent tools"),
  );
  host.daemonConfig.value = { tools: { enabled: true }, providers: { claude: { paseoTools: { enabled: false } } } };
  const out = await run("terminal.create.before", terminal());
  assert.equal(out?.wrap?.[1], join(data, "own-starter.mjs"), "the provider's own switch is enough");
});

test("B239: when Podman goes from the PATH after a good check, no hook starts anything, no session is made, and the app's git is refused too", async (t) => {
  // A Podman of the test's own, so it can go: the checklist still holds its good answer (`HOST_FACTS_MS`).
  const folder = tempDir("av-podman-gone-");
  for (const program of ["podman", "git"]) copyFileSync(join(podmanFolder(), program), join(folder, program));
  const { host, launches, run, logs, sessions } = launchesIn(t, { env: { PATH: `${folder}:${PATH}` }, now: () => 0 });
  assert.ok((await run("terminal.create.before", terminal({ workspaceId: null }))).wrap, "with Podman a start goes on");
  rmSync(join(folder, "podman"));
  const refused = (error: Error) => error.message === BUILT_IN_REFUSED.podman;
  for (const [hook, request] of STARTS) {
    logs.length = 0;
    await assert.rejects(run(hook, request), refused, label(hook, request));
    // The start's own refusal, not the setup checklist's, which still takes Podman as there.
    assert.deepEqual(
      logs.filter((line) => line.startsWith(`${hook}: `)),
      [`${hook}: nothing starts in a built-in box: podman cannot start (ENOENT)`],
    );
  }
  const limit = new Lifetime().deadline(HOOK_BOUND_MS);
  const project = { id: "prj-a", rootPath: PROJECT };
  await assert.rejects(
    launches.appGit({ project, cwd: PROJECT, workspace: null }, host.paseo as unknown as PaseoCalls, limit),
    refused,
    "app git",
  );
  limit.release();
  assert.deepEqual(sessions, [], "no session for a start that never comes");
});

test("B238: while Podman does not answer in time no hook starts anything and no session is made, also after a start that went well", async (t) => {
  let at = 0;
  const known = launchesIn(t, { now: () => at });
  assert.ok((await known.run("terminal.create.before", terminal())).wrap);
  const unknown = launchesIn(t);
  const before = known.sessions.length;
  for (const { boxes } of [known, unknown])
    boxes.command.podman = async () => ({ ok: false, kind: "timeout", reason: logLine`timeout` });
  for (const [hook, request] of STARTS) {
    at += HOST_FACTS_MS;
    for (const { run } of [known, unknown])
      await assert.rejects(run(hook, request), (error: Error) => error.message === PODMAN_LATE, label(hook, request));
  }
  assert.deepEqual([known.sessions.length, unknown.sessions.length], [before, 0]);
});

test("LW2: a preparation that does not end within the hook's bound refuses the start", async () => {
  // The start module alone: the setup checklist lets the start through, and the hook's
  // bound has already passed when the own starter's preparation is waited for. Its sentence goes to Paseo as it is.
  const logs: string[] = [];
  const lifetime = new Lifetime();
  const unreached = new Proxy({}, { get: () => assert.fail("not reached") }) as never;
  const options: LaunchesOptions = {
    data: unreached,
    daemonEnv: BUILT_IN_ENV,
    profile: hostProfile(BUILT_IN_ENV),
    boxes: unreached,
    log: (line) => logs.push(line),
    lifetime,
    background: () => assert.fail("not reached"),
    checklist: { gate: () => Promise.resolve() },
    startLimit: () => lifetime.deadline(Infinity),
    hookBudgetMs: 10_000,
    vault: unreached,
    workspace: () => assert.fail("not reached"),
    projects: () => assert.fail("not reached"),
    claude: { seen: () => undefined, accountForOpen: () => assert.fail("not reached") },
    agentStarts: { serve: () => assert.fail("not reached"), hold: () => assert.fail("not reached"), way: () => "asks" },
  };
  const passed = lifetime.deadline(0);
  await assert.rejects(
    new Launches(options).prepare("terminal.create.before", terminal() as never, {} as never, passed),
    (error: Error) => error.message === "the check did not end in time",
  );
  assert.deepEqual(logs, []);
});

test("LW2: in built-in mode (with Podman or without), a start that comes once the plugin's stop has begun is refused, never let through unwrapped", async (t) => {
  // Through the plugin: its stop takes the hooks away and closes the handlers Paseo still holds, which the start
  // module alone does not do.
  for (const [env, closed] of [
    [BUILT_IN_ENV, true],
    [{ PATH }, true],
  ] as const) {
    const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"] });
    h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
    const { clock, advance } = manualClock();
    const stop = createPlugin(h.server, {
      hostId: "testhost-1234",
      daemonEnv: env,
      log: boundChecked(() => {}),
      dataDir: join(h.dir, "data"),
      time: clock,
    });
    // Paseo dispatched these before the plugin took its hooks away: the vault's handler of each hook, the first one
    // registered (the Switchboard part's runs after it, so the vault's refusal ends the start).
    const kept = WRAP_HOOKS.map((hook) => h.hookHandlers().find(([name]) => name === hook)!);
    await stopOnManualClock(stop, advance);
    for (const [name, handler] of kept) {
      const request = STARTS.find(([hook]) => hook === name)![1];
      const answer = handler({ request: structuredClone(request) });
      if (closed)
        await assert.rejects(answer, (e: Error) => e.message.startsWith("Agentbox: the plugin is stopping"), name);
      else assert.equal(await answer, undefined, name);
    }
    t.diagnostic(`${closed ? "wrapped" : "not wrapped"}: ${kept.length} handlers`);
  }
});

test("LW5: a start that comes with another plugin's wrap starts nothing in any hook: the one sentence to Paseo, the problem under the project, no session", async (t) => {
  // Each start as another plugin before the vault hands it on: its variable added, and its own wrap set.
  const { run, logs, sessions, problems } = launchesIn(t, { settings: { onFailure: "start-without" } });
  for (const [hook, request] of STARTS) {
    const env = { ...(request.env as Record<string, string>), OTHER_PLUGIN: "1" };
    await assert.rejects(
      run(hook, { ...request, env, wrap: [...OTHER_WRAP] }),
      (error: Error) => error.message === WRAP_CONFLICT,
      label(hook, request),
    );
    assert.ok(logs.includes(`${hook}: another plugin set a wrap, nothing starts`), `${hook}: ${logs.join(" | ")}`);
  }
  assert.deepEqual(sessions, [], "no session for a start that never comes");
  // Noted under the project of each start that has one, nothing else.
  assert.deepEqual(
    problems,
    STARTS.filter(([, r]) => inProject(r)).map(() => ["prj-a", WRAP_CONFLICT_REASON]),
  );
  assert.match(
    WRAP_CONFLICT,
    /^Agentbox: another plugin starts agents in its own wrapper, so the box can't be used\. Turn that plugin off or ask whoever set up this computer\.$/,
  );

  // Through the plugin, with another plugin's hooks before the vault's on the fake host: the problem it notes is the
  // one the project's status then shows.
  const { h } = builtIn(t, { other: { order: "first", wrap: OTHER_WRAP } });
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal() }),
    (error: Error) => error.message === WRAP_CONFLICT,
  );
  assert.deepEqual(mock.sessions, [], "no session through the plugin either");
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.lastError?.message, WRAP_CONFLICT_REASON);
});

test("LW5: another plugin that sets its wrap after the vault fails the start in Paseo (checked on the fake host; the vault does not see it)", async (t) => {
  // Through the plugin on the fake host: Paseo runs the plugins in order and fails the later wrap itself.
  const { h } = builtIn(t, { other: { order: "last", wrap: OTHER_WRAP } });
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r)))
    await assert.rejects(
      h.runHook(hook, { request: structuredClone(request) }),
      /hooks cannot change a wrap an earlier hook selected/,
      label(hook, request),
    );
});

test("LW5: another plugin that sets no wrap changes nothing, before or after the vault", async (t) => {
  // Through the plugin on the fake host: the order of the vault's hooks and another plugin's is Paseo's.
  for (const order of ["first", "last"] as const) {
    const { h, data } = builtIn(t, { other: { order, wrap: null } });
    for (const [hook, request] of STARTS.filter(([, r]) => inProject(r))) {
      const out = await h.runHook(hook, { request: structuredClone(request) });
      assert.equal(out?.wrap?.[1], join(data, "own-starter.mjs"), `${order}: ${label(hook, request)}`);
      assert.equal(out?.env.OTHER_PLUGIN, "1", `${order}: ${label(hook, request)}`);
    }
  }
});

/** Built-in mode, one environment for the file: the shared helper's. */
const BUILT_IN_ENV: NodeJS.ProcessEnv = builtInEnv();

/** The project folder of ws-a in built-in mode, and its box's name. */
const PROJECT = "/projects/a";

/**
 * The plugin in built-in mode, with workspace ws-a in the project at `PROJECT`; with `box`, the box `a` made for it
 * (its record, as Create Box writes it).
 */
function builtIn(
  t: TestContext,
  {
    box = true,
    env = {},
    settings = {},
    other,
    netGuard = true,
    claude = {},
  }: {
    box?: boolean;
    env?: NodeJS.ProcessEnv;
    settings?: Record<string, unknown>;
    other?: Parameters<typeof start>[3];
    /** Box mode's network guard on the host (`netGuardFixture`); on unless a test takes it away. */
    netGuard?: boolean;
    /** The Claude accounts settings the plugin starts with. */
    claude?: Partial<ClaudeSettings>;
  } = {},
) {
  const started = start(t, { ...BUILT_IN_ENV, ...env }, settings, other, netGuard, claude);
  started.h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: PROJECT }));
  const data = join(started.h.dir, "data");
  if (box) {
    mkdirSync(join(data, "boxes", "a"), { recursive: true });
    writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project: PROJECT }));
  }
  return { ...started, data };
}

const inProject = (request: Record<string, unknown>) => request.workspaceId === "ws-a";

/** The hook's own bound for a start of the module alone: long enough that no start here meets it. */
const HOOK_BOUND_MS = 60_000;

/**
 * The start module alone (`Launches`, server/launches.ts) in built-in mode, as `builtIn` has the plugin: the fake Paseo
 * host's `PaseoCalls` with workspace ws-a in the project at `PROJECT` (with `box`, its box `a`), the real setup
 * checklist and built-in boxes on the daemon's environment, and a stand-in for the vault's side of a session: a
 * connection with the harness's settings and `settings`, and a session manager that mints a project's session at its
 * first start and notes its project in `sessions` (and each problem under a project in `problems`). Infisical and the
 * proxy are set up and answered for the checklist. `run` prepares one start as a launch hook does, within the hook's
 * own bound.
 */
function launchesIn(
  t: TestContext,
  {
    box = true,
    env = {},
    settings = {},
    netGuard = true,
    now = Date.now,
    agreed = true,
    clock,
  }: {
    box?: boolean;
    env?: NodeJS.ProcessEnv;
    settings?: Record<string, unknown>;
    /** Box mode's network guard on the host (`netGuardFixture`); on unless a test takes it away. */
    netGuard?: boolean;
    /** The checklist's clock, for how long its last read of Podman holds. */
    now?: () => number;
    /** Whether the user agreed to the image build (`agreeToBuilds`). */
    agreed?: boolean;
    /** The clock of the hook's bound and of Podman's runs; the real one by default. */
    clock?: Clock;
  } = {},
) {
  const host = createHost();
  host.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: PROJECT }));
  // Paseo's agent tools off, as the hardening page has them, so a start behind a wrap passes the setup checklist.
  host.daemonConfig.value = { tools: { enabled: false } };
  const daemonEnv = { ...BUILT_IN_ENV, ...env };
  const profile = hostProfile(daemonEnv);
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const lifetime = new Lifetime(clock === undefined ? {} : { clock });
  const data = join(host.dir, "data");
  const folder = new DataFolder(data, lifetime);
  if (agreed) agreeToBuilds(data);
  const boxes = new Boxes({ data: folder, daemonEnv, profile, lifetime, caFile: async () => null, log });
  t.after(() => boxes.settled());
  const netGuardPaths = netGuardFixture(netGuard);
  const checklist = SetupChecklist.onHost({
    daemonEnv,
    profile,
    command: boxes.command,
    image: boxes.image,
    consent: boxes.image.consent,
    connection: () => ({
      vault: "begun" as const,
      infisical: { configured: true, failed: false, answered: true },
      proxy: { configured: true, failed: false, caReady: true },
      blockOnFailure: false,
    }),
    git: async () => ({ name: "", email: "" }),
    now,
    log,
    lifetime,
    netGuardPaths,
  });
  const connection = makeConnection(
    settingsSchema.parse({
      infisicalUrl: "https://infisical.example.com",
      projectId: "vault-project",
      clientIdFile: "/etc/agent-vault/client-id",
      clientSecretFile: "/etc/agent-vault/client-secret",
      proxyUrl: "http://vault.internal:17323",
      caFile: "/etc/agent-vault/ca.pem",
      defaultServices: ["test-b"],
      ...settings,
    }),
    {} as Vault,
    "connection",
  );
  const sessions: string[] = [];
  const held = new Map<string, LiveSession>();
  const problems: Array<[projectId: string, problem: string]> = [];
  const manager = {
    // As the real manager: one session per project, minted at its first grant and shared by its later starts.
    acquire: async (projectId: string): Promise<Granted> => {
      let session = held.get(projectId);
      if (!session) {
        sessions.push(projectId);
        session = {
          id: `session-${sessions.length}`,
          token: `token-${sessions.length}`,
          projectId,
          services: ["test-b"],
          hostKeys: ["postman-echo.com:443"],
          ssh: [] as string[],
        } as LiveSession;
        held.set(projectId, session);
      }
      return { session, connection };
    },
    recordError: (projectId: string, problem: string) => void problems.push([projectId, problem]),
    trackAgent: () => undefined,
    untrackAgent: () => undefined,
    trackTerminal: () => undefined,
    terminals: new OpenTerminals(() => 0),
  } as unknown as SessionManager;
  const claude = { seen: () => undefined, accountForOpen: async () => null };
  const launches = new Launches({
    data: folder,
    daemonEnv,
    profile,
    boxes,
    log,
    netGuardPaths,
    lifetime,
    background: (work) => void work(),
    checklist,
    startLimit: (sooner) => lifetime.deadline(HOOK_BOUND_MS, sooner.signal(Infinity)),
    hookBudgetMs: HOOK_BOUND_MS,
    vault: {
      loaded: async () => undefined,
      current: () => connection,
      lock: new HostLock(),
      manager,
      caFileFor: async (s) => s.caFile,
    },
    // As the plugin resolves a workspace: Paseo's own, its project and name; one Paseo does not know is unavailable.
    workspace: async (paseo, workspaceId) => {
      const ws = await paseo.workspaces.ref(workspaceId).refresh();
      if (!ws) throw new VaultUnavailableError(logLine`Workspace ${outside(workspaceId)} not found`);
      const projectName = (ws as { projectDisplayName?: string }).projectDisplayName ?? null;
      return { projectId: ws.projectId, projectName, untrusted: false };
    },
    projects: async (paseo) =>
      (await paseo.projects.list()).projects.map((p) => ({ id: p.projectId, rootPath: p.projectRootPath })),
    claude,
    agentStarts: { serve: async () => undefined, hold: () => null, way: () => "asks" },
  });
  if (box) {
    mkdirSync(join(data, "boxes", "a"), { recursive: true });
    writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project: PROJECT }));
  }
  /** One start of `hook` with `request` (a copy), as the launch hook prepares it. */
  const run = (hook: string, request: Record<string, unknown>): Promise<any> =>
    launches.prepare(
      hook as LaunchHook,
      structuredClone(request) as never,
      host.paseo as unknown as PaseoCalls,
      lifetime.deadline(HOOK_BOUND_MS),
    );
  /** The setup tab's lines, as the checklist answers them. */
  const setup = () => checklist.lines(host.paseo as unknown as PaseoCalls);
  return { host, launches, run, setup, boxes, data, logs, sessions, problems, netGuardPaths, manager, claude };
}

/** What kind of start `hook` with `request` is (server/start-env.mjs). */
const startOf = (hook: string, request: Record<string, unknown>) =>
  ({
    kind:
      hook === "terminal.create.before"
        ? isServiceStart(String(request.source), (request.env ?? {}) as Record<string, string>)
          ? "service"
          : "terminal"
        : hook === "command.run.before"
          ? "command"
          : request.provider === "claude"
            ? "claude"
            : "agent",
    workspace: Boolean(request.workspaceId),
  }) as const;

/** The variables a wrap names. */
const named = (wrap: readonly string[]) => wrap.filter((_, i) => wrap[i - 1] === "--env");

test("LW3: in built-in mode every start with a project runs behind the own starter in the project's box, the variables by name only", async (t) => {
  const { run, data } = launchesIn(t);
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r))) {
    const out = await run(hook, request);
    const env: Record<string, string> = out?.env ?? request.env;
    const names = wrapEnvNames(env, BUILT_IN_ENV, startOf(hook, request))!;
    assert.deepEqual(
      out?.wrap,
      [
        process.execPath,
        join(data, "own-starter.mjs"),
        "--podman",
        realpathSync(join(podmanFolder(), "podman")),
        "--container",
        "paseo-agentbox-a",
        "--state",
        join(data, "boxes", "a"),
        "--workdir",
        PROJECT,
        ...names.flatMap((name) => ["--env", name]),
        "--transcripts",
        "/home/node/.claude/projects/-projects-a",
        "--",
      ],
      label(hook, request),
    );
    for (const value of Object.values(env))
      assert.ok(
        !out.wrap.slice(2).includes(value) || value === PROJECT,
        `no value in the wrap: ${label(hook, request)}`,
      );
    if (hook !== "agent.open.before" || request.purpose === "interactive")
      assert.ok(names.includes("AGENT_VAULT_PROXY"), `the session's proxy by name: ${label(hook, request)}`);
  }
  assert.equal(readFileSync(join(data, "own-starter.mjs"), "utf8"), OWN_STARTER_SOURCE);
});

test("LW3: in box mode a command whose purpose the plugin does not know starts nothing and holds no session; outside box mode it goes on as a setup command", async (t) => {
  // Paseo can add purposes ("Later releases can add values"): in box mode one the plugin has not checked is refused,
  // never let through; outside box mode it is started as the plugin starts every command.
  const request = command({ purpose: "later" });
  const root = tempDir("av-lw-purpose-");
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [paseo, homes]) mkdirSync(folder, { recursive: true });
  const boxMode = launchesIn(t, { env: { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo } });
  await assert.rejects(
    boxMode.run("command.run.before", request),
    (error: Error) => error.message === UNKNOWN_PURPOSE,
    label("command.run.before", request),
  );
  assert.ok(
    boxMode.logs.includes('command.run.before: purpose "later" is not known, nothing starts'),
    boxMode.logs.join(" | "),
  );
  assert.deepEqual(boxMode.sessions, [], "no session for a command that never starts");

  const { run, data, sessions } = launchesIn(t);
  const wrapped = await run("command.run.before", request);
  assert.equal(wrapped?.wrap?.[1], join(data, "own-starter.mjs"), "in built-in mode it runs behind the own starter");
  assert.ok(
    wrapEnvNames(wrapped.env, BUILT_IN_ENV, startOf("command.run.before", request))!.includes("AGENT_VAULT_PROXY"),
    "with the project's session",
  );
  assert.deepEqual(sessions, ["prj-a"]);
});

test("LW3: in box mode a start in a workspace without a project starts nothing and holds no session; outside box mode it goes into the neutral box without a session", async (t) => {
  // Paseo 0.22 has workspaces without a project (`projectId` null). Box mode puts each start in its project's box, so
  // one without a project is refused (fail closed), never put in the neutral box `none`; outside box mode it goes on as
  // a start without a project does.
  const loose = (request: Record<string, unknown>): Record<string, unknown> => ({
    ...request,
    workspaceId: "ws-loose",
  });
  const starts = STARTS.filter(([, r]) => inProject(r)).map(([hook, request]) => [hook, loose(request)] as const);
  const root = tempDir("av-lw-loose-");
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [paseo, homes]) mkdirSync(folder, { recursive: true });
  const boxMode = launchesIn(t, { env: { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo } });
  boxMode.host.workspaces.set("ws-loose", workspace("ws-loose", null, "Loose", { cwd: "/projects/loose" }));
  for (const [hook, request] of starts) {
    await assert.rejects(
      boxMode.run(hook, request),
      (error: Error) => error.message === BUILT_IN_REFUSED.noProject,
      label(hook, request),
    );
    assert.ok(
      boxMode.logs.includes(`${hook}: nothing starts in a built-in box: workspace ws-loose belongs to no project`),
      boxMode.logs.join(" | "),
    );
  }
  assert.deepEqual(boxMode.sessions, [], "no session for a start that never runs");

  const { host, run, data, sessions, problems } = launchesIn(t);
  host.workspaces.set("ws-loose", workspace("ws-loose", null, "Loose", { cwd: "/projects/loose" }));
  for (const [hook, request] of starts) {
    const out = await run(hook, request);
    assert.deepEqual(
      out?.wrap?.slice(4, 8),
      ["--container", "paseo-agentbox-none", "--state", join(data, "boxes", "none")],
      label(hook, request),
    );
    assert.ok(
      !wrapEnvNames(out.env ?? request.env, BUILT_IN_ENV, startOf(hook, request))!.includes("AGENT_VAULT_PROXY"),
      label(hook, request),
    );
  }
  assert.deepEqual(sessions, [], "no project, no session");
  assert.deepEqual(problems, []);
});

test("LW3: in built-in mode an agent's wrap names the Switchboard badge its part adds after the vault, and the daemon's TZ", async (t) => {
  // Through the plugin: the badge comes from the plugin's Switchboard part, whose hook runs after the vault's.
  // TZ in the daemon's environment only, never in the request's: Paseo starts the starter with the daemon's.
  const { h } = builtIn(t, { env: { TZ: "Europe/Berlin" } });
  h.setMessages({ activeIn: "agentbox", stage2Enabled: true, agentAddress: "http://192.0.2.10:8787", pairs: [] });
  await until(
    async () => (await h.rpc(listenerStatusRpc.name, {})).reason === "missing",
    "the messages document applied",
  );
  const out = await h.runHook("agent.open.before", { request: openRequest() });
  assert.ok(out.env.SWITCHBOARD_BADGE, "the part added its badge");
  assert.equal(out.env.TZ, undefined, "the request's environment holds no TZ");
  const named = (name: string) =>
    out.wrap.some((arg: string, i: number) => arg === name && out.wrap[i - 1] === "--env");
  assert.ok(named("SWITCHBOARD_BADGE"), `the badge by name: ${out.wrap.join(" ")}`);
  // The part sets them only for an agent whose project may message another or set up schedules (SM3).
  for (const name of ["SWITCHBOARD_PROJECTS", "SWITCHBOARD_SCHEDULES"]) assert.ok(named(name), name);
  assert.ok(named("TZ"), `TZ by name: ${out.wrap.join(" ")}`);
  assert.ok(!out.wrap.includes(out.env.SWITCHBOARD_BADGE), "never the badge's value");
});

test("B175: a start that goes through never asks for the host user's login shell; the setup checklist does", async (t) => {
  const { h, userReads } = builtIn(t);
  const out = await h.runHook("agent.open.before", { request: openRequest() });
  assert.ok(out.wrap.length > 0);
  assert.equal(userReads.length, 0);
  await h.rpc(setupRpc.name, {});
  assert.equal(userReads.length, 1);
});

/** The variables that say where Claude's requests go and with which token. */
const CLAUDE_ROUTE = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

/** What a start's answer passes into the box: each name of its wrap with its value in the start's variables. */
function boxed(out: { env?: Record<string, string>; wrap: string[] }): Record<string, string | undefined> {
  return Object.fromEntries(
    out.wrap.flatMap((arg, i) => (out.wrap[i - 1] === "--env" ? [[arg, out.env?.[arg]] as const] : [])),
  );
}

/** Claude accounts whose active one is `work`, without timed checks; the gateway answers no check here. */
const CLAUDE = {
  gatewayUrl: `http://${LOCAL_HOST}:9/account/{account}/`,
  probe: false,
  accounts: [{ name: "work", label: "", tokenCreated: "", autoSelect: true }],
  activeAccount: "work",
};

/** A daemon's or provider's own way to Claude, which no box may get. */
const HOST_CLAUDE = {
  ANTHROPIC_BASE_URL: "https://host.example/anthropic",
  ANTHROPIC_AUTH_TOKEN: "host-token",
  ANTHROPIC_API_KEY: "host-key",
};

test("OS8: a Claude agent with an account in a built-in box gets its account's gateway route and the placeholder token", async (t) => {
  const { h } = builtIn(t, { claude: CLAUDE });
  const out = await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  const inBox = boxed(out);
  assert.equal(inBox.CLAUDE_GATEWAY_ACCOUNT, "work");
  assert.equal(inBox.ANTHROPIC_BASE_URL, `http://${LOCAL_HOST}:9/account/work`);
  assert.equal(inBox.ANTHROPIC_AUTH_TOKEN, "placeholder");
  assert.ok(!("ANTHROPIC_API_KEY" in inBox));
});

test("OS8: without an account or a valid gateway address a start in a built-in box gets no route and no token", async (t) => {
  for (const settings of [
    { ...CLAUDE, activeAccount: "" },
    { ...CLAUDE, gatewayUrl: "" },
    { ...CLAUDE, gatewayUrl: "https://gateway.example/no-account" },
  ]) {
    const { h } = builtIn(t, { claude: settings });
    const out = await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
    const inBox = boxed(out);
    assert.equal(inBox.CLAUDE_GATEWAY_ACCOUNT, settings.activeAccount || undefined);
    for (const name of CLAUDE_ROUTE) assert.ok(!(name in inBox), `${name}: ${JSON.stringify(settings)}`);
  }
});

test("OS8: a route or token to Claude in the daemon's or the request's variables reaches no built-in box, with an account or without", async (t) => {
  // The request's own even look like the plugin's: an account's name and the placeholder.
  const given = { ...HOST_CLAUDE, ANTHROPIC_AUTH_TOKEN: "placeholder", CLAUDE_GATEWAY_ACCOUNT: "other" };
  for (const activeAccount of ["work", ""]) {
    const { h } = builtIn(t, { env: HOST_CLAUDE, claude: { ...CLAUDE, activeAccount } });
    for (const env of [{}, HOST_CLAUDE, given])
      for (const [hook, start] of STARTS) {
        const request: Record<string, unknown> =
          hook === "agent.open.before" ? { ...start, provider: "claude", env } : { ...start, env };
        const inBox = boxed(await h.runHook(hook, { request }));
        const where = `${label(hook, request)} account "${activeAccount}" ${JSON.stringify(env)}`;
        // An agent without a workspace gets the active account too; one in a workspace Paseo does not know gets none.
        const routed =
          activeAccount !== "" && request.workspaceId !== "ws-unknown" && request.purpose === "interactive";
        const expected = routed ? [`http://${LOCAL_HOST}:9/account/work`, "placeholder", undefined] : [];
        CLAUDE_ROUTE.forEach((name, i) => {
          assert.equal(inBox[name], expected[i], `${name}: ${where}`);
          // A name without a value of the start's own would take the daemon's in the starter.
          assert.equal(name in inBox, expected[i] !== undefined, `${name} named: ${where}`);
        });
      }
  }
});

test("LW3: in built-in mode a badge in the daemon's environment is named in no wrap, so it reaches no box", async (t) => {
  const { run } = launchesIn(t, { env: { SWITCHBOARD_BADGE: "daemon-badge" } });
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r))) {
    const out = await run(hook, request);
    assert.ok(!out.wrap.includes("SWITCHBOARD_BADGE"), label(hook, request));
  }
});

test("OS10 B165: each kind of start names Paseo's variables for it: Claude's for Claude Code and a provider that extends it, a worktree's for its commands and terminals", async (t) => {
  const paseo = tempDir("av-lw-paseo-");
  const providers = {
    mine: { extends: "claude", label: "Mine" },
    loop: { extends: "loop", label: "Loop" },
    other: { extends: "codex", label: "Other" },
  };
  writeFileSync(join(paseo, "config.json"), JSON.stringify({ version: 1, agents: { providers } }));
  const { run, logs } = launchesIn(t, { env: { PASEO_HOME: paseo } });
  const claudes = "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING";
  const worktrees = "PASEO_SOURCE_CHECKOUT_PATH";
  for (const provider of ["claude", "mine", "codex", "other", "loop", "unknown"]) {
    const names = named((await run("agent.open.before", openRequest({ provider }))).wrap);
    assert.equal(names.includes(claudes), provider === "claude" || provider === "mine", provider);
    assert.ok(names.includes("PASEO_AGENT_ID") && names.includes("PASEO_WORKSPACE_ID"), provider);
    assert.ok(!names.includes(worktrees), provider);
  }
  for (const [hook, request] of [
    ...(["client", "agent", "script", "worktree"] as const).map(
      (source) => ["terminal.create.before", terminal({ source })] as const,
    ),
    ["command.run.before", command()] as const,
  ]) {
    const names = named((await run(hook, request)).wrap);
    assert.ok(names.includes(worktrees), label(hook, request));
    assert.ok(!names.includes(claudes) && !names.includes("PASEO_AGENT_ID"), label(hook, request));
  }
  const without = named((await run("agent.open.before", openRequest({ provider: "claude", workspaceId: null }))).wrap);
  assert.ok(without.includes(claudes) && !without.includes("PASEO_WORKSPACE_ID"));
  // A config that is no JSON, or cannot be read, keeps Claude's variables from a provider only it could name, and the
  // log says so each time.
  const unread = () => logs.filter((line) => line.includes("config could not be read")).length;
  assert.equal(unread(), 0);
  const file = join(paseo, "config.json");
  writeFileSync(file, "{,");
  assert.ok(!named((await run("agent.open.before", openRequest({ provider: "mine" }))).wrap).includes(claudes));
  assert.equal(unread(), 1, "no JSON");
  rmSync(file);
  mkdirSync(file);
  assert.ok(!named((await run("agent.open.before", openRequest({ provider: "mine" }))).wrap).includes(claudes));
  assert.equal(unread(), 2, "no file to read");
});

test("OS12 B160: a service of paseo.json gets its variables by name and its port to forward; a port outside the range starts nothing, and no other start gets either", async (t) => {
  const env = {
    HOST: "127.0.0.1",
    PASEO_PORT: "4711",
    PASEO_URL: "http://localhost:4711",
    PASEO_SERVICE_WEB_APP_PORT: "4711",
    PASEO_SERVICE_WEB_APP_URL: "http://localhost:4711",
  };
  const { run, logs } = launchesIn(t, { env });
  const own = (wrap: string[]) => named(wrap).filter((name) => name in env);
  const out = await run("terminal.create.before", terminal({ source: "script", env }));
  assert.deepEqual(own(out.wrap).sort(), Object.keys(env).sort());
  assert.equal(out.wrap[out.wrap.indexOf("--service-port") + 1], "4711");
  assert.ok(!out.wrap.some((word: string) => word.includes("localhost:4711")), "no value in the wrap");
  for (const [hook, request] of [
    // The daemon's environment holds the names, the request does not.
    ...STARTS,
    ...(["client", "agent", "worktree"] as const).map(
      (source) => ["terminal.create.before", terminal({ source, env })] as const,
    ),
    ["command.run.before", command({ env })] as const,
    ["agent.open.before", openRequest({ env })] as const,
  ]) {
    const { wrap } = await run(hook, request);
    assert.deepEqual(own(wrap), [], label(hook, request));
    assert.ok(!wrap.includes("--service-port"), label(hook, request));
  }
  for (const port of ["80", "1023", "65536", "", "x"])
    await assert.rejects(
      run("terminal.create.before", terminal({ source: "script", env: { ...env, PASEO_PORT: port } })),
      (error: Error) =>
        error.message ===
        `Agentbox: port ${port} is no port from ${SERVICE_PORTS.first} to ${SERVICE_PORTS.last}, so the service does not start. Set another "port" for it in paseo.json.`,
      port,
    );
  assert.ok(logs.some((line) => line.includes("the service's port 80 is not one to forward")));
});

test("OS10 B165: with the general proxy a built-in box gets the fixed NO_PROXY, never the request's or the host's; without it, or outside a box, nothing changes", async (t) => {
  const foreign = { NO_PROXY: "internal.example.com", no_proxy: "internal.example.com" };
  const fixed = "127.0.0.1,localhost,::1";
  for (const [hook, request] of [
    ["agent.open.before", openRequest({ provider: "claude", env: foreign })],
    ["terminal.create.before", terminal({ env: foreign })],
    ["command.run.before", command({ env: foreign })],
  ] as const) {
    const on = await launchesIn(t, { settings: { generalProxy: true }, env: foreign }).run(hook, request);
    assert.deepEqual([on.env.NO_PROXY, on.env.no_proxy], [fixed, fixed], hook);
    assert.ok(named(on.wrap).includes("NO_PROXY") && named(on.wrap).includes("no_proxy"), hook);
    assert.deepEqual([boxed(on).NO_PROXY, boxed(on).no_proxy], [fixed, fixed], hook);
    const off = await launchesIn(t, { settings: { generalProxy: false }, env: foreign }).run(hook, request);
    assert.deepEqual([boxed(off).NO_PROXY, boxed(off).no_proxy], [undefined, undefined], hook);
  }
  const options = {
    proxyUrl: "http://vault.internal:17323",
    token: "t",
    caFile: "",
    gitUrls: [],
    generalProxy: true,
    hostKeys: [],
  };
  assert.deepEqual(buildEnv(options, foreign, {}).env.NO_PROXY, foreign.NO_PROXY, "outside a box");
});

test("LW3: in built-in mode a start without a project goes into the neutral box, in its home, and its first start creates it without a project folder", async (t) => {
  const { run, data, logs } = launchesIn(t);
  const starts = STARTS.filter(([, r]) => !inProject(r));
  for (const [hook, request] of starts) {
    const out = await run(hook, request);
    const wrap: string[] = out.wrap;
    assert.deepEqual(
      wrap.slice(2, 10),
      [
        "--podman",
        realpathSync(join(podmanFolder(), "podman")),
        "--container",
        "paseo-agentbox-none",
        "--state",
        join(data, "boxes", "none"),
        "--workdir",
        "/home/node",
      ],
      label(hook, request),
    );
    assert.ok(
      !wrap.includes("--transcripts"),
      `the neutral box keeps no transcripts for Paseo: ${label(hook, request)}`,
    );
  }
  await until(() => logs.some((l) => l.startsWith("box action: new none")), "the neutral box's creation ends");
  assert.equal(
    logs.filter((l) => l.startsWith("box action: new none")).length,
    1,
    `one creation while it runs: ${logs.join("\n")}`,
  );
  const creating = logs.filter((l) => l.includes("the box none is being created, the start waits for it"));
  assert.ok(creating.length >= 1, logs.join("\n"));
});

test("LW3: in box mode the plugin at its start writes the neutral start file with the neutral box's wrap and creates that box, again at an upkeep tick while it is missing; outside box mode neither", async (t) => {
  // Through the plugin: the file and the box come at the plugin's start and its upkeep ticks, before any start.
  const root = tempDir("av-lw-neutral-");
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [paseo, homes]) mkdirSync(folder, { recursive: true });
  // The stand-in Podman refuses the image check, so the creation fails before anything of the box is made.
  const run = join(root, "run");
  mkdirSync(run);
  writeFileSync(join(run, "podman-fail"), "image\n");
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo, XDG_RUNTIME_DIR: run };
  const { data, logs, advance, netGuardPaths } = builtIn(t, { env });
  const file = join(data, NEUTRAL_START_FILE);
  await until(() => existsSync(file), "the neutral start file is written");
  const wrap: [string, ...string[]] = [
    process.execPath,
    join(data, "own-starter.mjs"),
    "--podman",
    realpathSync(join(podmanFolder(), "podman")),
    "--container",
    "paseo-agentbox-none",
    "--state",
    join(data, "boxes", "none"),
    "--workdir",
    "/home/node",
    ...wrapEnvNames({}, { ...BUILT_IN_ENV, ...env }, { kind: "neutral", workspace: false })!.flatMap((name) => [
      "--env",
      name,
    ]),
    // B129: its starter first checks box mode's network guard where the plugin reads it.
    "--net-guard-running",
    netGuardPaths.running,
    "--net-guard-rules",
    netGuardPaths.rules,
    "--net-guard-uid-map",
    netGuardPaths.uidMap,
    "--",
  ];
  assert.equal(readFileSync(file, "utf8"), neutralStartScript(wrap));
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(data, "own-starter.mjs"), "utf8"), OWN_STARTER_SOURCE);
  const created = () => logs.filter((l) => l.startsWith("box action: new none")).length;
  await until(() => created() === 1, "the neutral box's creation ends");
  // The creation here fails: the box stays missing, so the next upkeep tick creates it again, as it would after a
  // *Delete* in the Boxes tab.
  assert.ok(!existsSync(join(data, "boxes", "none", "box.json")), logs.join(" | "));
  advance(60_000);
  await until(() => created() === 2, `the neutral box is created again: ${logs.join(" | ")}`);

  // Outside box mode the decision is taken at the plugin's start, before any call it answers.
  const outside = builtIn(t);
  boxesRpc.output.parse(await outside.h.rpc("agentbox.boxes", {}));
  assert.equal(existsSync(join(outside.data, NEUTRAL_START_FILE)), false);
  assert.ok(!outside.logs.some((l) => l.startsWith("box action: new none")), outside.logs.join("\n"));
});

/** How often the stand-in Podman of the runtime folder `run` was started with `first` as its first argument. */
const podmanStarts = (run: string, first: string): number =>
  notes<{ argv: string[] }>(join(run, "podman-runs")).filter(({ argv }) => argv[0] === first).length;

test("LW3 B150: in box mode a failed image build is not tried again by the upkeep ticks; the neutral start file says why, and once the image is built from the tab the next tick creates the neutral box", async (t) => {
  const root = tempDir("av-lw-build-");
  const [paseo, homes, runtime] = ["paseo", "box-homes", "run"].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  for (const folder of [paseo, homes, runtime]) mkdirSync(folder);
  writeFileSync(join(runtime, "podman-build"), "fail\n");
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo, XDG_RUNTIME_DIR: runtime };
  const { launches, boxes, data, logs } = launchesIn(t, { box: false, env });
  // What the plugin does at its start and at each upkeep tick, and whatever it set going.
  const tick = async () => {
    await launches.keepNeutral();
    await boxes.settled();
  };
  const ended = () => logs.filter((l) => l.startsWith("box action: new none"));
  const mark = join(data, "boxes", "none", "creating");
  await tick();
  assert.deepEqual(ended(), ["box action: new none: failed (image build: build failed)"]);
  assert.equal(podmanStarts(runtime, "build"), 1);
  assert.equal(readFileSync(mark, "utf8"), CREATE_IMAGE_FAILED, "the starter of the neutral start file says why");
  assert.ok(existsSync(join(data, NEUTRAL_START_FILE)));

  for (let n = 0; n < 3; n++) await tick();
  assert.equal(podmanStarts(runtime, "build"), 1, "no tick builds");
  assert.equal(ended().length, 1, logs.join(" | "));
  assert.equal(readFileSync(mark, "utf8"), CREATE_IMAGE_FAILED);

  // Built with the image line's button: the next tick creates the box, without a build of its own.
  rmSync(join(runtime, "podman-build"));
  assert.deepEqual(boxes.buildImage(), { ok: true });
  await boxes.settled();
  await tick();
  assert.equal(ended()[1], "box action: new none: done", logs.join(" | "));
  assert.equal(podmanStarts(runtime, "build"), 2);
  assert.equal(existsSync(mark), false);
});

test("LW3: an earlier version's starter that cannot be renewed as the plugin starts goes, in box mode and outside it", async (t) => {
  const homes = tempDir("av-lw-full-");
  // As on a full disk: a write fails, a removal goes.
  const full = async () => {
    throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  };
  for (const boxMode of [false, true]) {
    const { launches, data } = launchesIn(t, { box: false, env: boxMode ? { AGENTBOX_BOX_HOMES: homes } : {} });
    const starter = join(data, OWN_STARTER_FILE);
    mkdirSync(data, { recursive: true });
    writeFileSync(starter, "// of an earlier version\n", { mode: 0o700 });
    const writes = (["keep", "write"] as const).map((name) => t.mock.method(DataFolder.prototype, name, full));
    await assert.rejects(boxMode ? launches.keepNeutral() : launches.renewStarter(), /ENOSPC/);
    assert.equal(existsSync(starter), false, `box mode: ${boxMode}`);
    for (const write of writes) write.mock.restore();
  }
  // Where none was, none comes.
  const { launches, data } = launchesIn(t, { box: false });
  await launches.renewStarter();
  assert.equal(existsSync(join(data, OWN_STARTER_FILE)), false);
});

test("B166: in box mode a copy of the neutral box's old home that failed is not tried again by the upkeep ticks", async (t) => {
  const root = tempDir("av-lw-copy-");
  const [paseo, homes, runtime] = ["paseo", "box-homes", "run"].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  for (const folder of [paseo, homes, runtime]) mkdirSync(folder);
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo, XDG_RUNTIME_DIR: runtime };
  const { launches, boxes, data, logs } = launchesIn(t, { box: false, env });
  // The neutral box as made outside box mode, its container gone, with a file in its home that cannot be read.
  const state = join(data, "boxes", "none");
  mkdirSync(join(state, "home"), { recursive: true });
  writeFileSync(join(state, "box.json"), JSON.stringify({ port: 47150, project: null, worktrees: null }));
  writeFileSync(join(state, "creating"), "missing");
  writeFileSync(join(state, "home", "closed"), "x", { mode: 0 });
  for (let n = 0; n < 3; n++) {
    await launches.keepNeutral();
    await boxes.settled();
  }
  assert.deepEqual(
    logs.filter((l) => l.startsWith("box action: new none")),
    ["box action: new none: failed (the copy of the box's old home: EACCES)"],
  );
  assert.deepEqual(readdirSync(homes), []);
});

test("LW3 B150: after a failed image build a start without a project is refused, saying so and what to do, and builds nothing; a project's start builds again", async (t) => {
  const runtime = tempDir("av-lw-build-run-");
  writeFileSync(join(runtime, "podman-build"), "fail\n");
  const { host, run, boxes, data } = launchesIn(t, { box: false, env: { XDG_RUNTIME_DIR: runtime } });
  // The project's folder is there, so its creation gets as far as the image.
  const folder = join(tempDir("av-lw-build-project-"), "a");
  mkdirSync(folder);
  host.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: folder }));
  const neutral = () => run("agent.open.before", openRequest({ workspaceId: null }));
  // The first one builds; its starter waits for the creation and says why it failed.
  assert.ok((await neutral()).wrap);
  await boxes.settled();
  assert.equal(readFileSync(join(data, "boxes", "none", "creating"), "utf8"), CREATE_IMAGE_FAILED);
  assert.equal(podmanStarts(runtime, "build"), 1);
  await assert.rejects(neutral(), (error: Error) => error.message === BUILT_IN_REFUSED.imageFailed);
  await boxes.settled();
  assert.equal(podmanStarts(runtime, "build"), 1);

  assert.ok((await run("agent.open.before", openRequest({ cwd: folder }))).wrap);
  await boxes.settled();
  const project = (await boxes.answer()).jobs.find((j) => j.name === "a");
  assert.equal(project?.reason, "build failed");
  assert.equal(podmanStarts(runtime, "build"), 2);
});

test("B191: before the user agreed to the image build every start is refused with the way to Build Image and nothing is built or made; once agreed, starts build as before", async (t) => {
  const runtime = tempDir("av-lw-ask-");
  const { host, run, boxes, data, logs } = launchesIn(t, {
    box: false,
    agreed: false,
    env: { XDG_RUNTIME_DIR: runtime },
  });
  const folder = join(tempDir("av-lw-ask-project-"), "a");
  mkdirSync(folder);
  host.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: folder }));
  for (const [hook, request] of [
    ["agent.open.before", openRequest({ cwd: folder })],
    ["agent.open.before", openRequest({ workspaceId: null })],
    ["terminal.create.before", terminal()],
  ] as const) {
    await assert.rejects(run(hook, request), (error: Error) => error.message === BUILD_IMAGE_FIRST, hook);
  }
  // Create Box sent past the tab, whose button asks: the job says why, and nothing of the box is made.
  assert.deepEqual(
    boxes.act({ action: "new", name: "a", project: "prj-a" }, async () => [{ id: "prj-a", rootPath: folder }]),
    { ok: true },
  );
  await boxes.settled();
  assert.equal((await boxes.answer()).jobs.find((j) => j.name === "a")?.reason, BUILD_NOT_ALLOWED);
  assert.equal(podmanStarts(runtime, "build") + podmanStarts(runtime, "run"), 0);
  assert.equal(existsSync(join(data, "boxes", "a", "box.json")), false);
  assert.ok(
    logs.some((l) => l.includes("image (imageNotAllowed)")),
    logs.join(" | "),
  );

  // Agreed, with a build that failed: the next start builds by itself.
  writeFileSync(join(runtime, "podman-build"), "fail");
  assert.deepEqual(boxes.buildImage(), { ok: true });
  await boxes.settled();
  rmSync(join(runtime, "podman-build"));
  assert.ok((await run("agent.open.before", openRequest({ cwd: folder }))).wrap);
  await boxes.settled();
  assert.equal(podmanStarts(runtime, "build"), 2);
});

test("B240: with an image there but no agreement a project's first box is made from it, and nothing is built", async (t) => {
  const runtime = tempDir("av-lw-there-");
  writeFileSync(join(runtime, "podman-images"), `${BOX_IMAGE}\n`);
  const { host, run, boxes } = launchesIn(t, { box: false, agreed: false, env: { XDG_RUNTIME_DIR: runtime } });
  const folder = join(tempDir("av-lw-there-project-"), "a");
  mkdirSync(folder);
  host.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: folder }));
  assert.equal((await boxes.answer()).image?.askFirst, true);
  assert.ok((await run("agent.open.before", openRequest({ cwd: folder }))).wrap);
  await boxes.settled();
  assert.equal((await boxes.answer()).jobs.find((j) => j.name === "a")?.state, "done");
  assert.equal(podmanStarts(runtime, "build"), 0);
});

test("B191: in box mode the plugin's start and its upkeep build nothing before the user agreed; the neutral start file says what to do, and after the build the next tick makes the neutral box", async (t) => {
  const root = tempDir("av-lw-ask-mode-");
  const [paseo, homes, runtime] = ["paseo", "box-homes", "run"].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  for (const folder of [paseo, homes, runtime]) mkdirSync(folder);
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo, XDG_RUNTIME_DIR: runtime };
  const { launches, boxes, data, logs } = launchesIn(t, { box: false, agreed: false, env });
  const tick = async () => {
    await launches.keepNeutral();
    await boxes.settled();
  };
  const mark = join(data, "boxes", "none", "creating");
  for (let n = 0; n < 3; n++) await tick();
  assert.equal(podmanStarts(runtime, "build"), 0);
  assert.equal(readFileSync(mark, "utf8"), CREATE_NOT_ALLOWED);
  assert.ok(existsSync(join(data, NEUTRAL_START_FILE)));
  assert.ok(!logs.some((l) => l.startsWith("box action")), logs.join(" | "));

  assert.deepEqual(boxes.buildImage(), { ok: true });
  await boxes.settled();
  await tick();
  assert.equal(existsSync(mark), false);
  assert.equal(podmanStarts(runtime, "build"), 1);
});

test("LW3: in built-in mode the first starts of a project without its box start one creation job and wait for it; a creation that failed is tried again at the next start", async (t) => {
  const { host, run, boxes, data, logs } = launchesIn(t, { box: false });
  // The creation's own read of Paseo's projects (the second read: the first is the start's) waits for `go`.
  let reads = 0;
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  host.paced.by = async (call) => {
    if (call.op === "projects.list" && reads++ === 1) await held;
  };
  const mark = join(data, "boxes", "a", "creating");
  for (const [hook, request] of [
    ["agent.open.before", openRequest()],
    ["terminal.create.before", terminal()],
  ] as const) {
    const out = await run(hook, request);
    assert.equal(out.wrap[out.wrap.indexOf("--container") + 1], "paseo-agentbox-a", hook);
    assert.equal(readFileSync(mark, "utf8"), holderOf(process.pid), `the starter finds the job's mark: ${hook}`);
  }
  const { jobs } = await boxes.answer();
  assert.deepEqual(
    jobs.filter((j) => j.name === "a").map((j) => [j.action, j.state]),
    [["new", "running"]],
  );
  go();
  await until(() => logs.some((l) => l.startsWith("box action: new a")), "the creation ends");
  assert.equal(logs.filter((l) => l.startsWith("box action: new a")).length, 1, logs.join("\n"));
  // The project folder is not there, so the creation fails: the starters that wait refuse, and the mark says so.
  assert.equal(readFileSync(mark, "utf8"), "missing");
  await run("terminal.create.before", terminal());
  await until(() => logs.filter((l) => l.startsWith("box action: new a")).length === 2, "tried again");
});

test("LW3: in built-in mode a project whose box name another project folder's box has starts nothing: one sentence, no session", async (t) => {
  const { run, data, sessions } = launchesIn(t, { box: false });
  mkdirSync(join(data, "boxes", "a"), { recursive: true });
  writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project: "/elsewhere/a" }));
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r)))
    await assert.rejects(
      run(hook, request),
      (error: Error) => error.message === BUILT_IN_REFUSED.otherBox,
      label(hook, request),
    );
  assert.deepEqual(sessions, [], "no session for a start that never comes");
});

test("LW3: in built-in mode a start whose box name has only a kept home without a record starts nothing, and the sentence says so and the way on", async (t) => {
  const { run, data, sessions } = launchesIn(t, { box: false });
  mkdirSync(join(data, "boxes", "a", "home"), { recursive: true });
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r)))
    await assert.rejects(
      run(hook, request),
      (error: Error) => error.message === BUILT_IN_REFUSED.homeLeft,
      label(hook, request),
    );
  assert.match(String(BUILT_IN_REFUSED.homeLeft), /Create Box… .* asks .* move its folder/);
  assert.deepEqual(sessions, [], "no session for a start that never comes");
});

test("LW3: in built-in mode a start whose box has a record that can't be read starts nothing, and no sentence says to move its home away", async (t) => {
  const { run, data, sessions } = launchesIn(t, { box: false });
  mkdirSync(join(data, "boxes", "a", "home"), { recursive: true });
  writeFileSync(join(data, "boxes", "a", "box.json"), "");
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r)))
    await assert.rejects(
      run(hook, request),
      (error: Error) => error.message === BUILT_IN_REFUSED.recordUnread,
      label(hook, request),
    );
  assert.doesNotMatch(String(BUILT_IN_REFUSED.recordUnread), /away|earlier/);
  assert.deepEqual(sessions, [], "no session for a start that never comes");
});

test("BM34: box mode the plugin refuses (no box homes' folder) logs its sentence once, writes no neutral start file, starts nothing in a box and shows its line red", async (t) => {
  // Through the plugin: it logs the refusal once at its start and writes no neutral start file; the starts and the
  // tab's line then say the same.
  const paseo = join(tempDir("av-lw-refused-"), "paseo");
  mkdirSync(paseo, { recursive: true });
  const env = { [DATA_ROOTS_VAR]: "/projects\n", PASEO_HOME: paseo, HOME: paseo };
  const { h, data, logs } = builtIn(t, { env });
  boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r)))
    await assert.rejects(
      h.runHook(hook, { request: structuredClone(request) }),
      (error: Error) => error.message === BUILT_IN_REFUSED.boxMode,
      label(hook, request),
    );
  assert.deepEqual(
    logs.filter((l) => l.includes(NO_BOX_HOMES)).filter((l) => l.startsWith("box mode: ")),
    [`box mode: ${NO_BOX_HOMES}`],
  );
  assert.equal(existsSync(join(data, NEUTRAL_START_FILE)), false);
  assert.ok(!logs.some((l) => l.startsWith("box action: new")), logs.join("\n"));
  // The setup tab says it too: the box mode line is red, with its sentence, and offers no setup.
  assert.deepEqual(
    (await setupAnswer(h)).find((l) => l.check === "boxMode"),
    { check: "boxMode", light: "red", reason: "boxModeRefusedNoBoxHomes", closes: false },
  );
});

test("B105: in box mode without its network guard every start is refused as setup not complete, and the box mode line says it closes starts; with the guard the same start goes on", async (t) => {
  const root = tempDir("av-lw-guard-");
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [paseo, homes]) mkdirSync(folder, { recursive: true });
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo };
  const { run, setup } = launchesIn(t, { env, netGuard: false });
  for (const [hook, request] of STARTS)
    await assert.rejects(
      run(hook, request),
      (error: Error) => error.message === closedStart("Turn on box mode's network guard"),
      label(hook, request),
    );
  assert.deepEqual(
    (await setup()).find((l) => l.check === "boxMode"),
    { check: "boxMode", light: "red", reason: "boxModeNoNetGuard", closes: true },
  );

  const guarded = launchesIn(t, { env: { ...env, BOX_MODE_FILES_VERSION: PLUGIN_VERSION } });
  const out = await guarded.run("terminal.create.before", terminal());
  assert.ok(out?.wrap, "the start goes on with the guard");
  assert.deepEqual(
    (await guarded.setup()).find((l) => l.check === "boxMode"),
    { check: "boxMode", light: "green", reason: "boxModeOn", closes: false },
  );
});

test("LW3: in built-in mode a project folder named like the neutral box starts nothing", async (t) => {
  const { host, run } = launchesIn(t);
  host.workspaces.set("ws-n", workspace("ws-n", "prj-n", "None", { cwd: "/projects/none" }));
  await assert.rejects(
    run("terminal.create.before", terminal({ workspaceId: "ws-n", cwd: "/projects/none" })),
    (error: Error) => error.message === BUILT_IN_REFUSED.noName,
  );
});

test("LW3: in built-in mode a start outside its project's folder, or with an account name the rule refuses, starts nothing", async (t) => {
  const { run, sessions } = launchesIn(t);
  await assert.rejects(
    run("terminal.create.before", terminal({ cwd: "/projects/b" })),
    (error: Error) => error.message === BUILT_IN_REFUSED.outside,
  );
  await assert.rejects(
    run("terminal.create.before", terminal({ cwd: "/projects/a/../b" })),
    (error: Error) => error.message === BUILT_IN_REFUSED.outside,
  );
  const sub = await run("terminal.create.before", terminal({ cwd: "/projects/a/web" }));
  assert.equal(sub.wrap[sub.wrap.indexOf("--workdir") + 1], "/projects/a/web");
  await assert.rejects(
    run("terminal.create.before", terminal({ env: { CLAUDE_GATEWAY_ACCOUNT: "Work; rm" } })),
    (error: Error) => error.message === BUILT_IN_REFUSED.account,
  );
  await assert.rejects(
    run("command.run.before", command({ env: { CLAUDE_GATEWAY_ACCOUNT: "Work; rm" } })),
    (error: Error) => error.message === BUILT_IN_REFUSED.account,
  );
  assert.equal(sessions.length, 1, "a refused start gets no session of its own");
});

test("LW3: in built-in mode a start in a worktree runs in the box only in the worktrees folder its box mounts, never in another one or above it, nor with a box that mounts none", async (t) => {
  const worktrees = "/paseo/worktrees/abcd1234";
  const { run, data } = launchesIn(t);
  const record = join(data, "boxes", "a", "box.json");
  writeFileSync(record, JSON.stringify({ port: 47100, project: PROJECT, worktrees }));
  for (const [hook, request] of [
    ["terminal.create.before", terminal({ cwd: `${worktrees}/feature` })],
    ["command.run.before", command({ cwd: `${worktrees}/feature/web` })],
    ["agent.open.before", openRequest({ cwd: worktrees })],
  ] as const) {
    const out = await run(hook, request);
    assert.equal(out.wrap[out.wrap.indexOf("--workdir") + 1], request.cwd, hook);
    assert.equal(out.wrap[out.wrap.indexOf("--container") + 1], "paseo-agentbox-a", hook);
  }
  for (const cwd of ["/paseo/worktrees", "/paseo/worktrees/abcd12345", "/paseo/worktrees/other/x", `${worktrees}/../x`])
    await assert.rejects(
      run("terminal.create.before", terminal({ cwd })),
      (error: Error) => error.message === BUILT_IN_REFUSED.outside,
      cwd,
    );
  // A box made before worktrees were mounted, or that mounts none, takes no start outside its project.
  for (const box of [
    { port: 47100, project: PROJECT },
    { port: 47100, project: PROJECT, worktrees: null },
  ]) {
    writeFileSync(record, JSON.stringify(box));
    await assert.rejects(
      run("command.run.before", command({ cwd: `${worktrees}/feature` })),
      (error: Error) => error.message === BUILT_IN_REFUSED.outside,
      JSON.stringify(box),
    );
  }
});

test("LW3: in built-in mode nothing starts in a box that mounts a worktrees folder in its project folder, before it is set up again", async (t) => {
  const { run, data } = launchesIn(t);
  const record = join(data, "boxes", "a", "box.json");
  const box = { port: 47100, project: PROJECT };
  writeFileSync(record, JSON.stringify({ ...box, worktrees: `${PROJECT}/trees/abcd1234` }));
  for (const [hook, request] of [
    ["terminal.create.before", terminal()],
    ["command.run.before", command()],
    ["agent.open.before", openRequest({ cwd: PROJECT })],
  ] as const)
    await assert.rejects(
      run(hook, request),
      (error: Error) => error.message === BUILT_IN_REFUSED.worktreesInProject,
      hook,
    );
  // Without that mount the worktrees in the project folder are a part of it.
  writeFileSync(record, JSON.stringify({ ...box, worktrees: null }));
  const cwd = `${PROJECT}/trees/abcd1234/feature`;
  const { wrap } = await run("terminal.create.before", terminal({ cwd }));
  assert.equal(wrap[wrap.indexOf("--workdir") + 1], cwd);
});

test("LW3: in built-in mode a start in a worktree links the history of its working folder into the box's home and opens that transcripts folder for reading", async (t) => {
  const worktrees = "/paseo/worktrees/abcd1234";
  const home = tempDir("av-lw-home-");
  const { run, data } = launchesIn(t, { env: { HOME: home } });
  writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project: PROJECT, worktrees }));
  for (const [hook, request] of [
    ["agent.open.before", openRequest({ cwd: `${worktrees}/feature` })],
    ["terminal.create.before", terminal({ cwd: `${worktrees}/feature` })],
    ["command.run.before", command({ cwd: `${worktrees}/fix` })],
  ] as const) {
    const out = await run(hook, request);
    const slug = transcriptsSlug(request.cwd);
    assert.equal(out.wrap[out.wrap.indexOf("--transcripts") + 1], `/home/node/.claude/projects/${slug}`, hook);
    assert.equal(
      readlinkSync(join(home, ".claude", "projects", slug)),
      join(data, "boxes", "a", "home", ".claude", "projects", slug),
      hook,
    );
  }
  // A start in the project folder makes no link: Create Box made the project folder's.
  const out = await run("terminal.create.before", terminal());
  assert.equal(out.wrap[out.wrap.indexOf("--transcripts") + 1], "/home/node/.claude/projects/-projects-a");
  assert.deepEqual(readdirSync(join(home, ".claude", "projects")).sort(), [
    transcriptsSlug(`${worktrees}/feature`),
    transcriptsSlug(`${worktrees}/fix`),
  ]);
});

/**
 * The project's box as a closed chat leaves it: its home with the chat's transcript and another project's, every folder
 * and file closed to others, as Claude Code makes them at its start; the container in `state`, which Podman holds to
 * (podman-strict). Paseo reads the transcript as another user, so what others may do is what counts.
 */
function closedChats(t: TestContext, state: "running" | "exited", clock?: Clock) {
  const dir = tempDir("av-lw-chats-");
  const made = launchesIn(t, { env: { XDG_RUNTIME_DIR: dir }, ...(clock ? { clock } : {}) });
  const home = join(made.data, "boxes", "a", "home");
  const top = join(home, ".claude", "projects");
  const own = [join(top, "-projects-a"), join(top, "-projects-a", "chat.jsonl")] as const;
  const other = [join(top, "-projects-b"), join(top, "-projects-b", "chat.jsonl")] as const;
  for (const [folder, file] of [own, other]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, "{}\n");
  }
  const close = () => {
    for (const [folder, file] of [own, other]) {
      chmodSync(folder, 0o700);
      chmodSync(file, 0o600);
    }
    chmodSync(top, 0o700);
  };
  close();
  writeFileSync(join(dir, "podman-strict"), "");
  const box = { name: "paseo-agentbox-a", state, mounts: [{ Source: home, Destination: "/home/node" }] };
  writeFileSync(join(dir, "podman-containers"), `${JSON.stringify(box)}\n`);
  const forOthers = (path: string) => statSync(path).mode & 0o007;
  return {
    ...made,
    dir,
    close,
    /** Whether Paseo can read the chat now; fails when another project's folder or file is open too. */
    readable: () => {
      for (const path of other) assert.equal(forOthers(path), 0, path);
      return forOthers(top) === 5 && forOthers(own[0]) === 5 && forOthers(own[1]) === 4;
    },
    state: () => notes<{ state: string }>(join(dir, "podman-containers"))[0]!.state,
    /** What Podman was started with for the box: `start`, `stop`, and `find` for an opening. */
    asked: () =>
      notes<{ argv: string[] }>(join(dir, "podman-runs"))
        .map(({ argv }) => (argv.includes("find") ? "find" : argv[0]))
        .filter((what) => ["start", "stop", "find"].includes(String(what))),
    notOpened: () => made.logs.filter((line) => line.includes("could not be opened for Paseo")),
  };
}

const goesOn = (over: Record<string, unknown> = {}) => openRequest({ provider: "claude", reason: "resume", ...over });

/** Holds the next call of `of[name]` until `release`; `asked` ends once it was made. */
function held<K extends string>(of: Record<K, (...args: any[]) => Promise<any>>, name: K) {
  const call = of[name];
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const asked = new Promise<void>((resolve) => {
    of[name] = async (...args) => {
      of[name] = call;
      resolve();
      await gate;
      return call(...args);
    };
  });
  return { asked, release };
}

test("LW7: outside box mode the open of a Claude chat that goes on opens its transcript in the box before Paseo reads it, and no other project's", async (t) => {
  const c = closedChats(t, "running");
  for (const reason of ["resume", "refresh", "import"])
    for (const purpose of ["interactive", "history"]) {
      c.close();
      await c.run("agent.open.before", goesOn({ reason, purpose }));
      assert.ok(c.readable(), `${reason} ${purpose}`);
    }
  // One opening each, one more as the last step where the chat goes on, and nothing started.
  assert.deepEqual(c.asked(), Array(9).fill("find"));
  assert.deepEqual(c.notOpened(), []);
});

test("LW7: a folder another chat's start closes again while the open waits for its session or its Claude account is open once the hook answers", async (t) => {
  const c = closedChats(t, "running");
  for (const waits of [() => held(c.manager as any, "acquire"), () => held(c.claude, "accountForOpen")]) {
    c.close();
    const wait = waits();
    const opening = c.run("agent.open.before", goesOn());
    await wait.asked;
    await until(c.readable, "the opening beside the wait is over");
    c.close();
    wait.release();
    await opening;
    assert.ok(c.readable(), c.logs.join("\n"));
  }
  assert.deepEqual(c.notOpened(), []);
});

test("LW7: a new chat, another provider's, a terminal and a command open nothing and wait for no Podman", async (t) => {
  const c = closedChats(t, "exited");
  await c.run("agent.open.before", goesOn({ reason: "create" }));
  await c.run("agent.open.before", goesOn({ provider: "codex" }));
  await c.run("terminal.create.before", terminal());
  await c.run("command.run.before", command());
  assert.deepEqual(c.asked(), []);
  assert.equal(c.state(), "exited");
});

test("LW7: in a stopped box the open of a chat that goes on starts the box as Start does, once for two chats at once, and opens the transcript; a chat only read starts none", async (t) => {
  const c = closedChats(t, "exited");
  await c.run("agent.open.before", goesOn({ purpose: "history" }));
  assert.equal(c.state(), "exited", "nothing starts in the box after such an open");
  assert.equal(c.notOpened().length, 1, c.logs.join("\n"));
  c.logs.length = 0;
  await Promise.all([
    c.run("agent.open.before", goesOn({ agentId: "one" })),
    c.run("agent.open.before", goesOn({ agentId: "two" })),
  ]);
  assert.ok(c.readable(), c.logs.join("\n"));
  assert.equal(c.state(), "running");
  assert.equal(c.asked().filter((what) => what === "start").length, 1);
  assert.deepEqual(
    c.logs.filter((line) => line.startsWith("box action")),
    ["box action: start a: done"],
  );
  assert.deepEqual(c.notOpened(), []);
});

test("LW7: a box the user stops is not started behind the stop: the chat's open goes on and says so once; while the box is restarted it waits for that", async (t) => {
  const c = closedChats(t, "running");
  const noProjects = async () => [];
  // A test that fails leaves no stop under way.
  t.after(() => writeFileSync(join(c.dir, "podman-stop-go"), ""));
  const stopping = async (action: "stop" | "restart") => {
    for (const file of ["podman-stop-go", "podman-stop-gate"]) rmSync(join(c.dir, file), { force: true });
    writeFileSync(join(c.dir, "podman-stop-gate"), "");
    assert.deepEqual(c.boxes.act({ action, name: "a" }, noProjects), { ok: true });
    await until(() => c.asked().at(-1) === "stop", "Podman stops the box");
    // As Podman has it while the box goes down: it takes no command any more.
    const [box] = notes<Record<string, unknown>>(join(c.dir, "podman-containers"));
    writeFileSync(join(c.dir, "podman-containers"), `${JSON.stringify({ ...box, state: "stopping" })}\n`);
  };
  await stopping("stop");
  const out = await c.run("agent.open.before", goesOn());
  assert.equal(out.wrap[1], join(c.data, OWN_STARTER_FILE), "the start itself is the starter's to refuse");
  assert.equal(c.notOpened().length, 1, c.logs.join("\n"));
  assert.ok(!c.asked().includes("start"));
  writeFileSync(join(c.dir, "podman-stop-go"), "");
  await until(() => c.logs.includes("box action: stop a: done"), "the stop ends");
  assert.equal(c.state(), "exited");
  await c.run("agent.open.before", goesOn());
  assert.equal(c.state(), "running");

  c.logs.length = 0;
  c.close();
  await stopping("restart");
  const opens = c.asked().length;
  const waits = c.run("agent.open.before", goesOn());
  await until(() => c.asked().length > opens, "the open has asked Podman");
  writeFileSync(join(c.dir, "podman-stop-go"), "");
  await waits;
  assert.ok(c.readable(), c.logs.join("\n"));
  assert.deepEqual(c.notOpened(), []);
});

test("LW7: an opening that fails refuses no start, and one that hangs holds it no longer than the hook's own time; each is one line in the log", async (t) => {
  const { clock, advance } = manualClock();
  const c = closedChats(t, "running", clock);
  writeFileSync(join(c.dir, "podman-find-hangs"), "");
  let out: { wrap: string[]; env: Record<string, string> } | null = null;
  const opening = c.run("agent.open.before", goesOn()).then((ready) => (out = ready));
  await until(() => c.asked().includes("find") && c.sessions.length === 1, "the opening hangs beside the session");
  assert.equal(out, null);
  advance(OPEN_CHATS_MS);
  await opening;
  assert.equal(out!.wrap[1], join(c.data, OWN_STARTER_FILE));
  assert.ok(out!.env.AGENT_VAULT_PROXY, "with its session");
  await until(() => c.notOpened().length > 0, "the log says so");
  assert.match(c.notOpened()[0]!, /timeout after/);
  rmSync(join(c.dir, "podman-find-hangs"));
  c.logs.length = 0;
  // Podman starts the box, which takes no command all the same: no second start.
  writeFileSync(join(c.dir, "podman-fail"), "exec\n");
  assert.ok((await c.run("agent.open.before", goesOn())).wrap);
  assert.deepEqual(c.notOpened(), [
    "agent.open.before: box a: the chat's transcript could not be opened for Paseo, so the chat may not go on: exit code 125",
  ]);
  assert.equal(c.asked().filter((what) => what === "start").length, 1);
  // The same for the last one, after the session.
  rmSync(join(c.dir, "podman-fail"));
  c.logs.length = 0;
  const session = held(c.manager as any, "acquire");
  const last = c.run("agent.open.before", goesOn());
  await session.asked;
  await until(c.readable, "the opening beside the session is over");
  writeFileSync(join(c.dir, "podman-find-hangs"), "");
  const opens = c.asked().length;
  session.release();
  await until(() => c.asked().length > opens, "the last opening hangs");
  advance(OPEN_CHATS_MS);
  assert.ok((await last).wrap);
  await until(() => c.notOpened().length > 0, "the log says so");
  assert.equal(c.notOpened().length, 1);
  assert.match(c.notOpened()[0]!, /timeout after/);
});

test("LW7: in box mode, where Paseo reads the transcripts as their owner, the open of a chat that goes on opens nothing and starts no box", async (t) => {
  const root = tempDir("av-lw-owner-");
  const env = { AGENTBOX_BOX_HOMES: join(root, "box-homes"), PASEO_HOME: join(root, "paseo"), XDG_RUNTIME_DIR: root };
  for (const folder of [env.AGENTBOX_BOX_HOMES, env.PASEO_HOME]) mkdirSync(folder);
  const { run } = launchesIn(t, { env: { ...env, HOME: env.PASEO_HOME, BOX_MODE_FILES_VERSION: PLUGIN_VERSION } });
  assert.ok((await run("agent.open.before", goesOn())).wrap);
  const asked = notes<{ argv: string[] }>(join(root, "podman-runs")).filter(
    ({ argv }) => argv.includes("find") || argv[0] === "start",
  );
  assert.deepEqual(asked, []);
});

test("LW7: beside another job on the box no start of it comes: one that leaves the box there is waited for, as is a free job; one that stops or deletes it is not", async () => {
  const jobs: string[] = [];
  let end: (outcome: BoxOutcome) => void = () => undefined;
  const job = (what: string) => () => {
    jobs.push(what);
    return new Promise<BoxOutcome>((resolve) => (end = resolve));
  };
  const actions = new BoxActions({
    command: { stopping: false } as never,
    source: {} as never,
    builtIn: {
      renew: job("renew"),
      remove: job("remove"),
      setState: (action: string) => job(action)(),
    } as never,
    stateFolder: () => tempDir("av-lw-state-"),
    log: () => undefined,
    limit: 2,
  });
  const begun = (what: string, n = 1) => until(() => jobs.filter((j) => j === what).length === n, `${what} ${n}`);
  const answer = (name = "a") => {
    const state = { done: null as Awaited<ReturnType<BoxActions["bringUp"]>> | null };
    const asked = actions.bringUp(name).then((done) => void (state.done = done));
    return { state, asked };
  };

  // An update, and the stop of an idle box, behind which the own starter starts the box again itself.
  for (const [begins, what] of [
    [() => actions.update("a", "there"), "renew"],
    [() => actions.stopIdle("a"), "stop"],
  ] as const) {
    assert.deepEqual(begins(), { ok: true });
    await begun(what);
    const waits = answer();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(waits.state.done, null, what);
    end({ kind: "done" });
    await waits.asked;
    assert.equal(waits.state.done, "waited", what);
  }
  assert.ok(!jobs.includes("start"));

  for (const [input, what, n] of [
    [{ action: "stop", name: "a" }, "stop", 2],
    [{ action: "rm", name: "a" }, "remove", 1],
  ] as const) {
    assert.deepEqual(actions.start(input), { ok: true });
    await begun(what, n);
    assert.deepEqual(await actions.bringUp("a"), { why: "the box is being stopped or deleted" });
    end({ kind: "done" });
    await actions.settled();
  }
  assert.ok(!jobs.includes("start"));

  // No job on the box, but as many under way as may run at once.
  actions.start({ action: "renew", name: "b" });
  const endB = end;
  actions.start({ action: "renew", name: "c" });
  const endC = end;
  const full = answer();
  endB({ kind: "done" });
  await full.asked;
  assert.equal(full.state.done, "waited");
  const started = answer();
  await begun("start");
  end({ kind: "done" });
  await started.asked;
  assert.equal(started.state.done, "started");
  const fails = answer();
  await begun("start", 2);
  end({ kind: "failed", failure: "timeout", reason: logLine`timeout` });
  await fails.asked;
  assert.deepEqual(fails.state.done, { why: "the box did not start" });
  endC({ kind: "done" });
  await actions.settled();
});

test("LW3: in built-in mode a worktree start while its box is missing takes the worktrees folder its creation mounts, and no other", async (t) => {
  const paseoHome = tempDir("av-lw-paseo-");
  const { run } = launchesIn(t, { box: false, env: { PASEO_HOME: paseoHome } });
  const worktrees = join(paseoHome, "worktrees", worktreesHash(PROJECT));
  const out = await run("terminal.create.before", terminal({ cwd: `${worktrees}/feature` }));
  assert.equal(out.wrap[out.wrap.indexOf("--workdir") + 1], `${worktrees}/feature`);
  await assert.rejects(
    run("terminal.create.before", terminal({ cwd: join(paseoHome, "worktrees", "other") })),
    (error: Error) => error.message === BUILT_IN_REFUSED.outside,
  );
});

test(
  "LW3: in built-in mode a worktree start while its box is missing starts nothing when the worktrees folder cannot be made",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const paseoHome = tempDir("av-lw-paseo-");
    const closed = join(paseoHome, "closed");
    mkdirSync(closed, { mode: 0o500 });
    t.after(() => chmodSync(closed, 0o700));
    writeFileSync(join(paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(closed, "trees") } }));
    const { run } = launchesIn(t, { box: false, env: { PASEO_HOME: paseoHome } });
    const worktrees = join(closed, "trees", worktreesHash(PROJECT));
    await assert.rejects(
      run("terminal.create.before", terminal({ cwd: `${worktrees}/feature` })),
      (error: Error) => error.message === BUILT_IN_REFUSED.outside,
    );
  },
);

test("LW3: in box mode every start in a built-in box sets Paseo's attachment folders back to mode 0300 first, and the tab names a box that does not mount them as they are", async (t) => {
  const root = tempDir("av-lw-attach-");
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  const runtime = join(root, "run");
  for (const folder of [join(paseo, "uploads"), homes, runtime]) mkdirSync(folder, { recursive: true });
  chmodSync(join(paseo, "uploads"), 0o755);
  // The box a runs, made before it mounted the folders.
  writeFileSync(
    join(runtime, "podman-ps.json"),
    JSON.stringify([{ Names: [containerName("a")], Labels: { [BOX_LABEL]: "a" }, State: "running", Image: BOX_IMAGE }]),
  );
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo, XDG_RUNTIME_DIR: runtime };
  const { run, boxes, logs } = launchesIn(t, { env });
  await run("terminal.create.before", terminal());
  assert.equal(lstatSync(join(paseo, "uploads")).mode & 0o7777, 0o300);
  assert.ok(
    logs.includes(
      `terminal.create.before: Paseo's uploads folder had mode 0755, set back to ${octalMode(ATTACHMENT_FOLDER_MODE)}`,
    ),
    logs.join("\n"),
  );
  assert.ok(
    logs.includes(
      "terminal.create.before: the box a mounts Paseo's attachment folders as they were when it was set up: set it up again",
    ),
    logs.join("\n"),
  );
  assert.deepEqual((await boxes.answer()).attachmentsOld, ["a"]);
});

test("LW3: in box mode a start while its box is being created does not check the attachment folders, which the creation sets up itself", async (t) => {
  const root = tempDir("av-lw-attach-new-");
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [join(paseo, "uploads"), homes]) mkdirSync(folder, { recursive: true });
  chmodSync(join(paseo, "uploads"), 0o755);
  const { run, logs, data } = launchesIn(t, { env: { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo } });
  // The creation runs (its mark names this live process) and has written the record, not yet the folders' file.
  writeFileSync(join(data, "boxes", "a", "creating"), holderOf(process.pid)!);
  await run("terminal.create.before", terminal());
  assert.equal(lstatSync(join(paseo, "uploads")).mode & 0o7777, 0o755);
  assert.ok(!logs.some((l) => l.includes("attachment folders") || l.includes("Paseo's uploads")), logs.join("\n"));
});

test("LW3: outside box mode the tab names no box to set up again for attachments", async (t) => {
  const run = tempDir("av-lw-attach-run-");
  writeFileSync(
    join(run, "podman-ps.json"),
    JSON.stringify([{ Names: [containerName("a")], Labels: { [BOX_LABEL]: "a" }, State: "running", Image: BOX_IMAGE }]),
  );
  const { h } = builtIn(t, { env: { XDG_RUNTIME_DIR: run } });
  const answer = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  assert.deepEqual([answer.boxes.map((b) => b.name), answer.attachmentsOld], [["a"], []]);
});

test("LW4: in built-in mode the tab shows the Stage 1 boundary", async (t) => {
  const { h } = builtIn(t);
  assert.equal(boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).starter, true);
});

test("LW4: in built-in mode with a Podman the check refuses, the tab shows no starter line, as the setup checklist refuses starts", async (t) => {
  // Podman in a folder others may write: the check refuses it, so the box list is not there and nothing starts.
  const open = tempDir("av-lw-open-");
  chmodSync(open, 0o777);
  copyFileSync(join(podmanFolder(), "podman"), join(open, "podman"));
  chmodSync(join(open, "podman"), 0o755);
  const { run, boxes } = launchesIn(t, { env: { PATH: `${open}:${nodeFolder()}` } });
  await assert.rejects(
    run("terminal.create.before", terminal()),
    (error: Error) => error.message === closedStart("Make a program safe to start"),
  );
  assert.equal((await boxes.answer()).starter, false);
});

test("LW3: in built-in mode Git's entries are numbered from 0, as the box does not have the daemon's own", async (t) => {
  const { run } = launchesIn(t, {
    env: { GIT_CONFIG_COUNT: "1" },
    settings: { gitUrls: ["https://postman-echo.com/"] },
  });
  const out = await run("terminal.create.before", terminal());
  assert.equal(out.env.GIT_CONFIG_COUNT, "3");
  assert.equal(out.env.GIT_CONFIG_KEY_0, "http.https://postman-echo.com/.proxy");
  for (const name of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_2"])
    assert.ok(out.wrap.includes(name), name);
});

test("S16: a built-in box gets no variable of connect's that is not the plugin's", async (t) => {
  const foreign = {
    INFISICAL_AGENT_VAULT_SESSION_TOKEN: "agv_someone",
    INFISICAL_AGENT_VAULT_PROXY_ADDRESS: "192.0.2.10:17323",
    INFISICAL_AGENT_VAULT_CA_FILE: "/someone/ca.pem",
    INFISICAL_DOMAIN: "https://infisical.example.com",
  };
  for (const [hook, request] of [
    ["agent.open.before", openRequest({ env: foreign })],
    ["terminal.create.before", terminal({ env: foreign })],
    ["command.run.before", command({ env: foreign })],
  ] as const) {
    const out = await launchesIn(t, { env: foreign }).run(hook, request);
    for (const name of Object.keys(foreign)) {
      assert.equal(out.env[name], undefined, `${hook} ${name}`);
      assert.ok(!out.wrap.includes(name), `${hook} ${name}`);
    }
  }
});

test("LW3: without Podman on the PATH, or with a Podman that runs as root or is older than 4.2.0, the setup checklist refuses starts; without Podman the tab shows no starter line", async (t) => {
  const info = (rootless: boolean, version: string) => {
    const run = tempDir("av-lw-run-");
    writeFileSync(
      join(run, "podman-info.json"),
      JSON.stringify({ host: { security: { rootless } }, version: { Version: version } }),
    );
    return { XDG_RUNTIME_DIR: run };
  };
  for (const [what, env, step] of [
    ["no Podman", { ...BUILT_IN_ENV, PATH }, "Install Podman"],
    ["Podman as root", { ...BUILT_IN_ENV, ...info(false, "5.4.2") }, "Run Podman without root"],
    ["Podman 4.1.1", { ...BUILT_IN_ENV, ...info(true, "4.1.1") }, "Update Podman"],
  ] as const) {
    const { run, boxes, logs, sessions } = launchesIn(t, { env });
    for (const [hook, request] of STARTS) {
      await assert.rejects(
        run(hook, request),
        (error: Error) => error.message === closedStart(step),
        `${what}: ${label(hook, request)}`,
      );
      assert.ok(
        logs.some((line) => line.startsWith(`${hook}: setup is not complete, nothing starts: `)),
        `${what}: ${logs.join(" | ")}`,
      );
    }
    assert.deepEqual(sessions, [], `${what}: no session for a start that never comes`);
    // Without Podman the tab shows no starter line either.
    if (what === "no Podman") assert.equal((await boxes.answer()).starter, false);
  }
});

/** The setup checklist as the tab reads it (`agentbox.setup`). */
async function setupAnswer(h: ReturnType<typeof createHarness>) {
  return setupRpc.output.parse(await h.rpc(setupRpc.name, {})).lines;
}

test("LW3: in built-in mode the setup tab shows the Podman, image and Git lines, only reads Podman, and its report names no path or host", async (t) => {
  const run = tempDir("av-lw-run-");
  const { h } = builtIn(t, { env: { XDG_RUNTIME_DIR: run } });
  const lines = await setupAnswer(h);
  assert.deepEqual(
    lines.map((l) => l.check),
    ["wrap", "podman", "image", "infisical", "proxy", "agentTools", "adminGroup", "gitIdentity", "boxMode"],
  );
  assert.equal(lines.find((l) => l.check === "podman")?.light, "green");
  const runs = notes<{ argv: string[] }>(join(run, "podman-runs")).map(({ argv }) => argv.slice(0, 2).join(" "));
  assert.ok(runs.length > 0, "the image was read");
  for (const argv of runs) assert.match(argv, /^image (exists|inspect)$/, "the checklist only reads Podman");

  const { h: without } = builtIn(t, { env: { PATH } });
  const refused = await setupAnswer(without);
  assert.deepEqual(
    refused.find((l) => l.check === "podman"),
    {
      check: "podman",
      light: "red",
      reason: "podmanMissing",
      closes: true,
    },
  );
  const report = setupReport(refused, PLUGIN_VERSION);
  for (const secret of [dirname(tempDir("av-lw-secret-")), without.dir, "testhost", mock.url])
    assert.ok(!report.includes(secret), secret);
});

test("LW2: with block on failure the setup tab says Infisical closes starts only where a start is refused: not set up lets starts through, a failed read refuses", async (t) => {
  // Through the plugin: its connection to Infisical (here one that fails) decides both the tab's line and the start.
  const { h: unset } = builtIn(t, { settings: { infisicalUrl: "", onFailure: "block" } });
  const infisical = (await setupAnswer(unset)).find((l) => l.check === "infisical");
  assert.deepEqual([infisical?.reason, infisical?.closes], ["infisicalNotSetUp", false]);
  assert.ok((await unset.runHook("agent.open.before", { request: openRequest() }))?.wrap, "the start goes on");

  const { h: failing } = builtIn(t, { settings: { onFailure: "block" } });
  mock.failAll = 503;
  await assert.rejects(failing.runHook("agent.open.before", { request: openRequest() }), /service catalog/);
  const failed = (await setupAnswer(failing)).find((l) => l.check === "infisical");
  mock.failAll = null;
  assert.deepEqual([failed?.reason, failed?.closes], ["infisicalFailed", true]);
});

test("B293: Not Needed holds as soon as it is saved: the next setup answer has no Agent Vault step, and what is entered later counts again", async (t) => {
  const { h } = builtIn(t, { settings: { projectId: "", clientIdFile: "", clientSecretFile: "", proxyUrl: "" } });
  const said = async () => {
    const lines = await setupAnswer(h);
    return ["infisical", "proxy"].map((check) => lines.find((l) => l.check === check)?.reason);
  };
  assert.deepEqual(await said(), ["vaultUnset", "vaultUnset"]);
  h.setSettings({ notNeeded: true });
  assert.deepEqual(await said(), ["vaultNotNeeded", "vaultNotNeeded"]);
  h.setSettings({ projectId: "vault-project" });
  assert.deepEqual(await said(), ["infisicalNotSetUp", "proxyNotSetUp"]);
});

test("LW3: in built-in mode the setup tab reads Podman and the image anew at each read, so a build that ended shows at once", async (t) => {
  const run = tempDir("av-lw-run-");
  const { h } = builtIn(t, { env: { XDG_RUNTIME_DIR: run } });
  const image = async () => (await setupAnswer(h)).find((l) => l.check === "image")?.reason;
  assert.equal(await image(), "imageMissing");
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  assert.equal(await image(), "imageReady");
});

test("B297: a start refused for Paseo's agent tools goes on once they are turned off, without a restart, and nothing else of Paseo's settings changes", async (t) => {
  const { h } = builtIn(t);
  h.providers.push({ provider: "claude", launchWrap: true });
  h.daemonConfig.value = { tools: { enabled: true, groups: { browser: true } }, other: "kept" };
  const start = () => h.runHook("agent.open.before", { request: openRequest() });
  await assert.rejects(start(), (error: Error) => error.message === closedStart("Turn off Paseo's agent tools"));
  assert.deepEqual(await h.rpc(agentToolsOffRpc.name, {}), { ok: true });
  assert.deepEqual(h.daemonConfig.value, { tools: { enabled: false, groups: { browser: true } }, other: "kept" });
  assert.ok((await start())?.wrap);
});

test("B296: with a saved proxy at localhost a start that needs its services is refused with the reason", async (t) => {
  const { h } = builtIn(t, { settings: { proxyUrl: "http://localhost:17323", onFailure: "block" } });
  await assert.rejects(
    h.runHook("agent.open.before", { request: openRequest() }),
    /Set a valid proxy URL in the Agent Vault settings \(No box reaches localhost/,
  );
  assert.equal((await setupAnswer(h)).find(({ check }) => check === "proxy")?.reason, "proxyNotSetUp");
});

test("LW2: an Infisical URL the plugin refuses counts as not set up in the setup tab, so no line is green or closes for it", async (t) => {
  // Through the plugin: the plugin's own check of the Infisical URL decides both the tab's lines and the start.
  const { h } = builtIn(t, {
    settings: { infisicalUrl: "http://infisical.example.com", proxyUrl: "", onFailure: "block" },
  });
  const lines = await setupAnswer(h);
  const of = (check: string) => lines.find((l) => l.check === check);
  assert.deepEqual([of("infisical")?.reason, of("infisical")?.closes], ["infisicalNotSetUp", false]);
  assert.deepEqual([of("proxy")?.reason, of("proxy")?.closes], ["proxyNotSetUp", false]);
  assert.ok((await h.runHook("agent.open.before", { request: openRequest() }))?.wrap, "the start goes on");
});
