import { after, before, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { createPlugin } from "../server/plugin";
import { PROVIDERS_LOADING_MS, PROVIDERS_POLL_MS } from "../server/setup-facts";
import { forgetRefusedLogins } from "../server/infisical";
import { LaunchWrap, starterLine, WRAP_CONFLICT, WRAP_CONFLICT_REASON } from "../server/launch-wrap";
import { boxesRpc, setupRpc } from "../shared/rpc";
import {
  createHarness,
  openRequest as harnessOpenRequest,
  boundChecked,
  builtInEnv,
  netGuardFixture,
  until,
} from "./harness";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { WRAP_HOOKS, workspace } from "./fake-host";
import { nodeFolder, podmanFolder } from "./box-fixtures";
import {
  BUILT_IN_REFUSED,
  NEUTRAL_START_FILE,
  neutralStartScript,
  OWN_STARTER_SOURCE,
  wrapEnvNames,
} from "../server/own-starter";
import { holderOf } from "../server/lock-reader.mjs";
import { worktreesHash } from "../server/paseo-worktrees";
import { transcriptsSlug } from "../server/built-in-boxes";
import { BOX_LABEL, containerName } from "../server/podman-boxes";
import { DATA_ROOTS_VAR, NO_BOX_HOMES } from "../server/host-profile";
import { BOX_IMAGE } from "../server/box-image";
import { ATTACHMENT_FOLDER_MODE, octalMode } from "../server/attachment-folders";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";
import { propertyOptions } from "./property";
import { SETUP_NOT_COMPLETE, setupReport } from "../shared/setup-checklist";
import { PLUGIN_VERSION } from "../shared/plugin-version";

/*
 * Invariants LW2 to LW5: the launch wrap (server/launch-wrap.ts) through the plugin and the fake Paseo host, in
 * built-in mode with the stand-in for Podman (test/fixtures/podman.mjs) on the PATH, and without Podman.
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
) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"], ...settings });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  if (other?.order === "first") otherPlugin(h, other.wrap);
  const logs: string[] = [];
  const manual = manualClock();
  const { clock, advance } = manual;
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    time: clock,
    claudeProbe: async () => ({ status: 200, headers: {} }),
    netGuardPaths: netGuardFixture(netGuard),
  });
  t.after(() => stopOnManualClock(stop, advance));
  if (other?.order === "last") otherPlugin(h, other.wrap);
  return { h, logs, advance, manual };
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
];

const label = (hook: string, request: Record<string, unknown>) =>
  `${hook} ${JSON.stringify({ ...request, capabilities: undefined })}`;

test("LW2: while a provider of Paseo cannot start behind a wrap, the setup checklist refuses every start", async (t) => {
  const { h, logs } = builtIn(t);
  h.providers.push({ provider: "codex", launchWrap: false });
  for (const [hook, request] of STARTS) {
    await assert.rejects(
      h.runHook(hook, { request: structuredClone(request) }),
      (error: Error) => error.message === SETUP_NOT_COMPLETE,
      label(hook, request),
    );
    // The log names the line that closes, so a failure says which without the tab.
    assert.ok(logs.includes(`${hook}: setup is not complete, nothing starts: wrap (wrapMissing)`), logs.join(" | "));
  }
  assert.deepEqual(mock.sessions, [], "no session for a start that never comes");
});

test("LW2: the setup checklist refuses every start while a provider behind the wrap gets Paseo's agent tools", async (t) => {
  const { h, data } = builtIn(t);
  h.providers.push({ provider: "claude", launchWrap: true });
  h.daemonConfig.value = { tools: { enabled: true }, providers: { claude: { paseoTools: { enabled: true } } } };
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal() }),
    (error: Error) => error.message === SETUP_NOT_COMPLETE,
  );
  h.daemonConfig.value = { tools: { enabled: true }, providers: { claude: { paseoTools: { enabled: false } } } };
  const out = await h.runHook("terminal.create.before", { request: terminal() });
  assert.equal(out?.wrap?.[1], join(data, "own-starter.mjs"), "the provider's own switch is enough");
});

test("LW3: without Podman on the PATH the setup checklist refuses every start; the tab shows no starter line", async (t) => {
  for (const env of [{ PATH }]) {
    const { h, logs } = start(t, env);
    for (const [hook, request] of STARTS) {
      await assert.rejects(
        h.runHook(hook, { request: structuredClone(request) }),
        (error: Error) => error.message === SETUP_NOT_COMPLETE,
        `${JSON.stringify(env)}: ${label(hook, request)}`,
      );
      assert.ok(
        logs.some((line) => line.startsWith(`${hook}: setup is not complete, nothing starts: `)),
        logs.join(" | "),
      );
    }
    assert.deepEqual(mock.sessions, [], "no session for a start that never comes");
    assert.equal(boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).starter, null);
  }
});

test("LW2: a check that does not end within the hook's bound refuses the start", async () => {
  const logs: string[] = [];
  const hanging = new LaunchWrap({
    daemonEnv: BUILT_IN_ENV,
    log: (l) => logs.push(l),
    ownStarter: { prepare: () => Promise.reject(new Error("never asked")) },
  });
  await assert.rejects(
    hanging.wrapFor("terminal.create.before", () => Promise.reject(new Error("late"))),
    (error: Error) => error.message === BUILT_IN_REFUSED.failed,
  );
  assert.deepEqual(logs, ["terminal.create.before: nothing starts in a built-in box: the check could not run"]);
});

test("LW2: in built-in mode (with Podman or without), a start that comes once the plugin's stop has begun is refused, never let through unwrapped", async (t) => {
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
  const { h, logs } = builtIn(t, {
    settings: { onFailure: "start-without" },
    other: { order: "first", wrap: OTHER_WRAP },
  });
  for (const [hook, request] of STARTS) {
    await assert.rejects(
      h.runHook(hook, { request: structuredClone(request) }),
      (error: Error) => error.message === WRAP_CONFLICT,
      label(hook, request),
    );
    assert.ok(logs.includes(`${hook}: another plugin set a wrap, nothing starts`), `${hook}: ${logs.join(" | ")}`);
  }
  assert.deepEqual(mock.sessions, [], "no session for a start that never comes");
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.lastError?.message, WRAP_CONFLICT_REASON);
  assert.match(
    WRAP_CONFLICT,
    /^Agentbox: another plugin starts agents in its own wrapper, so the box can't be used\. Turn that plugin off or ask whoever set up this computer\.$/,
  );
});

test("LW5: another plugin that sets its wrap after the vault fails the start in Paseo (checked on the fake host; the vault does not see it)", async (t) => {
  const { h } = builtIn(t, { other: { order: "last", wrap: OTHER_WRAP } });
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r)))
    await assert.rejects(
      h.runHook(hook, { request: structuredClone(request) }),
      /hooks cannot change a wrap an earlier hook selected/,
      label(hook, request),
    );
});

test("LW5: another plugin that sets no wrap changes nothing, before or after the vault", async (t) => {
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
  }: {
    box?: boolean;
    env?: NodeJS.ProcessEnv;
    settings?: Record<string, unknown>;
    other?: Parameters<typeof start>[3];
    /** Box mode's network guard on the host (`netGuardFixture`); on unless a test takes it away. */
    netGuard?: boolean;
  } = {},
) {
  const started = start(t, { ...BUILT_IN_ENV, ...env }, settings, other, netGuard);
  started.h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: PROJECT }));
  const data = join(started.h.dir, "data");
  if (box) {
    mkdirSync(join(data, "boxes", "a"), { recursive: true });
    writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project: PROJECT }));
  }
  return { ...started, data };
}

const inProject = (request: Record<string, unknown>) => request.workspaceId === "ws-a";

test("LW3: in built-in mode every start with a project runs behind the own starter in the project's box, the variables by name only", async (t) => {
  const { h, data } = builtIn(t);
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r))) {
    const out = await h.runHook(hook, { request: structuredClone(request) });
    const env: Record<string, string> = out?.env ?? request.env;
    const names = wrapEnvNames(env, BUILT_IN_ENV)!;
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

test("LW3: in built-in mode an agent's wrap names the Switchboard badge its part adds after the vault, and the daemon's TZ", async (t) => {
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
  assert.ok(named("TZ"), `TZ by name: ${out.wrap.join(" ")}`);
  assert.ok(!out.wrap.includes(out.env.SWITCHBOARD_BADGE), "never the badge's value");
});

test("LW3: in built-in mode a badge in the daemon's environment is named in no wrap, so it reaches no box", async (t) => {
  const { h } = builtIn(t, { env: { SWITCHBOARD_BADGE: "daemon-badge" } });
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r))) {
    const out = await h.runHook(hook, { request: structuredClone(request) });
    assert.ok(!out.wrap.includes("SWITCHBOARD_BADGE"), label(hook, request));
  }
});

test("LW3: in built-in mode a start without a project goes into the neutral box, in its home, and its first start creates it without a project folder", async (t) => {
  const { h, data, logs } = builtIn(t);
  const starts = STARTS.filter(([, r]) => !inProject(r));
  for (const [hook, request] of starts) {
    const out = await h.runHook(hook, { request: structuredClone(request) });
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
  const root = mkdtempSync(join(tmpdir(), "av-lw-neutral-"));
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [paseo, homes]) mkdirSync(folder, { recursive: true });
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo };
  const { data, logs, advance } = builtIn(t, { env });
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
    ...wrapEnvNames({}, { ...BUILT_IN_ENV, ...env })!.flatMap((name) => ["--env", name]),
    "--",
  ];
  assert.equal(readFileSync(file, "utf8"), neutralStartScript(wrap));
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(data, "own-starter.mjs"), "utf8"), OWN_STARTER_SOURCE);
  const created = () => logs.filter((l) => l.startsWith("box action: new none")).length;
  await until(() => created() === 1, "the neutral box's creation ends");
  // The creation here fails (the stand-in Podman has no box image): the box stays missing, so the next upkeep tick
  // creates it again, as it would after a *Delete* in the Boxes tab.
  assert.ok(!existsSync(join(data, "boxes", "none", "box.json")), logs.join(" | "));
  advance(60_000);
  await until(() => created() === 2, `the neutral box is created again: ${logs.join(" | ")}`);

  // Outside box mode the decision is taken at the plugin's start, before any call it answers.
  const outside = builtIn(t);
  boxesRpc.output.parse(await outside.h.rpc("agentbox.boxes", {}));
  assert.equal(existsSync(join(outside.data, NEUTRAL_START_FILE)), false);
  assert.ok(!outside.logs.some((l) => l.startsWith("box action: new none")), outside.logs.join("\n"));
});

test("LW3: in built-in mode the first starts of a project without its box start one creation job and wait for it; a creation that failed is tried again at the next start", async (t) => {
  const { h, data, logs } = builtIn(t, { box: false });
  // The creation's own read of Paseo's projects (the second read: the first is the start's) waits for `go`.
  let reads = 0;
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  h.paced.by = async (call) => {
    if (call.op === "projects.list" && reads++ === 1) await held;
  };
  const mark = join(data, "boxes", "a", "creating");
  for (const [hook, request] of [
    ["agent.open.before", openRequest()],
    ["terminal.create.before", terminal()],
  ] as const) {
    const out = await h.runHook(hook, { request: structuredClone(request) });
    assert.equal(out.wrap[out.wrap.indexOf("--container") + 1], "paseo-agentbox-a", hook);
    assert.equal(readFileSync(mark, "utf8"), holderOf(process.pid), `the starter finds the job's mark: ${hook}`);
  }
  const { jobs } = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  assert.deepEqual(
    jobs.filter((j) => j.name === "a").map((j) => [j.action, j.state]),
    [["new", "running"]],
  );
  go();
  await until(() => logs.some((l) => l.startsWith("box action: new a")), "the creation ends");
  assert.equal(logs.filter((l) => l.startsWith("box action: new a")).length, 1, logs.join("\n"));
  // The project folder is not there, so the creation fails: the starters that wait refuse, and the mark says so.
  assert.equal(readFileSync(mark, "utf8"), "missing");
  await h.runHook("terminal.create.before", { request: terminal() });
  await until(() => logs.filter((l) => l.startsWith("box action: new a")).length === 2, "tried again");
});

test("LW3: in built-in mode a project whose box name another project folder's box has starts nothing: one sentence, no session", async (t) => {
  const { h, data } = builtIn(t, { box: false });
  mkdirSync(join(data, "boxes", "a"), { recursive: true });
  writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project: "/elsewhere/a" }));
  for (const [hook, request] of STARTS.filter(([, r]) => inProject(r)))
    await assert.rejects(
      h.runHook(hook, { request: structuredClone(request) }),
      (error: Error) => error.message === BUILT_IN_REFUSED.otherBox,
      label(hook, request),
    );
  assert.deepEqual(mock.sessions, [], "no session for a start that never comes");
});

test("BM34: box mode the plugin refuses (no box homes' folder) logs its sentence once, writes no neutral start file, starts nothing in a box and shows its line red", async (t) => {
  const paseo = join(mkdtempSync(join(tmpdir(), "av-lw-refused-")), "paseo");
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
    { check: "boxMode", light: "red", reason: "boxModeRefused", closes: false },
  );
});

test("B105: in box mode without its network guard every start is refused as setup not complete, and the box mode line says it closes starts; with the guard the same start goes on", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "av-lw-guard-"));
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [paseo, homes]) mkdirSync(folder, { recursive: true });
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo };
  const { h } = builtIn(t, { env, netGuard: false });
  for (const [hook, request] of STARTS)
    await assert.rejects(
      h.runHook(hook, { request: structuredClone(request) }),
      (error: Error) => error.message === SETUP_NOT_COMPLETE,
      label(hook, request),
    );
  assert.deepEqual(
    (await setupAnswer(h)).find((l) => l.check === "boxMode"),
    { check: "boxMode", light: "red", reason: "boxModeNoNetGuard", closes: true },
  );

  const guarded = builtIn(t, { env });
  const out = await guarded.h.runHook("terminal.create.before", { request: terminal() });
  assert.ok(out?.wrap, "the start goes on with the guard");
  assert.deepEqual(
    (await setupAnswer(guarded.h)).find((l) => l.check === "boxMode"),
    { check: "boxMode", light: "green", reason: "boxModeOn", closes: false },
  );
});

test("LW3: in built-in mode a project folder named like the neutral box starts nothing", async (t) => {
  const { h } = builtIn(t);
  h.workspaces.set("ws-n", workspace("ws-n", "prj-n", "None", { cwd: "/projects/none" }));
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal({ workspaceId: "ws-n", cwd: "/projects/none" }) }),
    (error: Error) => error.message === BUILT_IN_REFUSED.noName,
  );
});

test("LW3: in built-in mode a start outside its project's folder, or with an account name the rule refuses, starts nothing", async (t) => {
  const { h } = builtIn(t);
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal({ cwd: "/projects/b" }) }),
    (error: Error) => error.message === BUILT_IN_REFUSED.outside,
  );
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal({ cwd: "/projects/a/../b" }) }),
    (error: Error) => error.message === BUILT_IN_REFUSED.outside,
  );
  const sub = await h.runHook("terminal.create.before", { request: terminal({ cwd: "/projects/a/web" }) });
  assert.equal(sub.wrap[sub.wrap.indexOf("--workdir") + 1], "/projects/a/web");
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal({ env: { CLAUDE_GATEWAY_ACCOUNT: "Work; rm" } }) }),
    (error: Error) => error.message === BUILT_IN_REFUSED.account,
  );
  await assert.rejects(
    h.runHook("command.run.before", { request: command({ env: { CLAUDE_GATEWAY_ACCOUNT: "Work; rm" } }) }),
    (error: Error) => error.message === BUILT_IN_REFUSED.account,
  );
  assert.equal(mock.sessions.length, 1, "a refused start gets no session of its own");
});

test("LW3: in built-in mode a start in a worktree runs in the box only in the worktrees folder its box mounts, never in another one or above it, nor with a box that mounts none", async (t) => {
  const worktrees = "/paseo/worktrees/abcd1234";
  const { h, data } = builtIn(t);
  const record = join(data, "boxes", "a", "box.json");
  writeFileSync(record, JSON.stringify({ port: 47100, project: PROJECT, worktrees }));
  for (const [hook, request] of [
    ["terminal.create.before", terminal({ cwd: `${worktrees}/feature` })],
    ["command.run.before", command({ cwd: `${worktrees}/feature/web` })],
    ["agent.open.before", openRequest({ cwd: worktrees })],
  ] as const) {
    const out = await h.runHook(hook, { request: structuredClone(request) });
    assert.equal(out.wrap[out.wrap.indexOf("--workdir") + 1], request.cwd, hook);
    assert.equal(out.wrap[out.wrap.indexOf("--container") + 1], "paseo-agentbox-a", hook);
  }
  for (const cwd of ["/paseo/worktrees", "/paseo/worktrees/abcd12345", "/paseo/worktrees/other/x", `${worktrees}/../x`])
    await assert.rejects(
      h.runHook("terminal.create.before", { request: terminal({ cwd }) }),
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
      h.runHook("command.run.before", { request: command({ cwd: `${worktrees}/feature` }) }),
      (error: Error) => error.message === BUILT_IN_REFUSED.outside,
      JSON.stringify(box),
    );
  }
});

test("LW3: in built-in mode a start in a worktree links the history of its working folder into the box's home and opens that transcripts folder for reading", async (t) => {
  const worktrees = "/paseo/worktrees/abcd1234";
  const home = mkdtempSync(join(tmpdir(), "av-lw-home-"));
  const { h, data } = builtIn(t, { env: { HOME: home } });
  writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project: PROJECT, worktrees }));
  for (const [hook, request] of [
    ["agent.open.before", openRequest({ cwd: `${worktrees}/feature` })],
    ["terminal.create.before", terminal({ cwd: `${worktrees}/feature` })],
    ["command.run.before", command({ cwd: `${worktrees}/fix` })],
  ] as const) {
    const out = await h.runHook(hook, { request: structuredClone(request) });
    const slug = transcriptsSlug(request.cwd);
    assert.equal(out.wrap[out.wrap.indexOf("--transcripts") + 1], `/home/node/.claude/projects/${slug}`, hook);
    assert.equal(
      readlinkSync(join(home, ".claude", "projects", slug)),
      join(data, "boxes", "a", "home", ".claude", "projects", slug),
      hook,
    );
  }
  // A start in the project folder makes no link: Create Box made the project folder's.
  const out = await h.runHook("terminal.create.before", { request: terminal() });
  assert.equal(out.wrap[out.wrap.indexOf("--transcripts") + 1], "/home/node/.claude/projects/-projects-a");
  assert.deepEqual(readdirSync(join(home, ".claude", "projects")).sort(), [
    transcriptsSlug(`${worktrees}/feature`),
    transcriptsSlug(`${worktrees}/fix`),
  ]);
});

test("LW3: in built-in mode a worktree start while its box is missing takes the worktrees folder its creation mounts, and no other", async (t) => {
  const paseoHome = mkdtempSync(join(tmpdir(), "av-lw-paseo-"));
  const { h } = builtIn(t, { box: false, env: { PASEO_HOME: paseoHome } });
  const worktrees = join(paseoHome, "worktrees", worktreesHash(PROJECT));
  const out = await h.runHook("terminal.create.before", { request: terminal({ cwd: `${worktrees}/feature` }) });
  assert.equal(out.wrap[out.wrap.indexOf("--workdir") + 1], `${worktrees}/feature`);
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal({ cwd: join(paseoHome, "worktrees", "other") }) }),
    (error: Error) => error.message === BUILT_IN_REFUSED.outside,
  );
});

test(
  "LW3: in built-in mode a worktree start while its box is missing starts nothing when the worktrees folder cannot be made",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const paseoHome = mkdtempSync(join(tmpdir(), "av-lw-paseo-"));
    const closed = join(paseoHome, "closed");
    mkdirSync(closed, { mode: 0o500 });
    t.after(() => chmodSync(closed, 0o700));
    writeFileSync(join(paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(closed, "trees") } }));
    const { h } = builtIn(t, { box: false, env: { PASEO_HOME: paseoHome } });
    const worktrees = join(closed, "trees", worktreesHash(PROJECT));
    await assert.rejects(
      h.runHook("terminal.create.before", { request: terminal({ cwd: `${worktrees}/feature` }) }),
      (error: Error) => error.message === BUILT_IN_REFUSED.outside,
    );
  },
);

test("LW3: in box mode every start in a built-in box sets Paseo's attachment folders back to mode 0300 first, and the tab names a box that does not mount them as they are", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "av-lw-attach-"));
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  const run = join(root, "run");
  for (const folder of [join(paseo, "uploads"), homes, run]) mkdirSync(folder, { recursive: true });
  chmodSync(join(paseo, "uploads"), 0o755);
  // The box a runs, made before it mounted the folders.
  writeFileSync(
    join(run, "podman-ps.json"),
    JSON.stringify([{ Names: [containerName("a")], Labels: { [BOX_LABEL]: "a" }, State: "running", Image: BOX_IMAGE }]),
  );
  const env = { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo, XDG_RUNTIME_DIR: run };
  const { h, logs } = builtIn(t, { env });
  await h.runHook("terminal.create.before", { request: terminal() });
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
  assert.deepEqual(boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).attachmentsOld, ["a"]);
});

test("LW3: in box mode a start while its box is being created does not check the attachment folders, which the creation sets up itself", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "av-lw-attach-new-"));
  const paseo = join(root, "paseo");
  const homes = join(root, "box-homes");
  for (const folder of [join(paseo, "uploads"), homes]) mkdirSync(folder, { recursive: true });
  chmodSync(join(paseo, "uploads"), 0o755);
  const { h, logs, data } = builtIn(t, { env: { AGENTBOX_BOX_HOMES: homes, PASEO_HOME: paseo, HOME: paseo } });
  // The creation runs (its mark names this live process) and has written the record, not yet the folders' file.
  writeFileSync(join(data, "boxes", "a", "creating"), holderOf(process.pid)!);
  await h.runHook("terminal.create.before", { request: terminal() });
  assert.equal(lstatSync(join(paseo, "uploads")).mode & 0o7777, 0o755);
  assert.ok(!logs.some((l) => l.includes("attachment folders") || l.includes("Paseo's uploads")), logs.join("\n"));
});

test("LW3: outside box mode the tab names no box to set up again for attachments", async (t) => {
  const run = mkdtempSync(join(tmpdir(), "av-lw-attach-run-"));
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
  assert.equal(boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).starter, "boundary");
});

test("LW4: in built-in mode with a Podman the check refuses, the tab shows no starter line, as the setup checklist refuses starts", async (t) => {
  // Podman in a folder others may write: the check refuses it, so the box list is not there and nothing starts.
  const open = mkdtempSync(join(tmpdir(), "av-lw-open-"));
  chmodSync(open, 0o777);
  copyFileSync(join(podmanFolder(), "podman"), join(open, "podman"));
  chmodSync(join(open, "podman"), 0o755);
  const { h } = builtIn(t, { env: { PATH: `${open}:${nodeFolder()}` } });
  await assert.rejects(
    h.runHook("terminal.create.before", { request: terminal() }),
    (error: Error) => error.message === SETUP_NOT_COMPLETE,
  );
  assert.equal(boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).starter, null);
});

test("LW3: in built-in mode Git's entries are numbered from 0, as the box does not have the daemon's own", async (t) => {
  const { h } = builtIn(t, { env: { GIT_CONFIG_COUNT: "1" }, settings: { gitUrls: ["https://postman-echo.com/"] } });
  const out = await h.runHook("terminal.create.before", { request: terminal() });
  assert.equal(out.env.GIT_CONFIG_COUNT, "3");
  assert.equal(out.env.GIT_CONFIG_KEY_0, "http.https://postman-echo.com/.proxy");
  for (const name of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_2"])
    assert.ok(out.wrap.includes(name), name);
});

test("LW3: without Podman on the PATH, or with a Podman that runs as root or is older than 4.2.0, the setup checklist refuses starts", async (t) => {
  const info = (rootless: boolean, version: string) => {
    const run = mkdtempSync(join(tmpdir(), "av-lw-run-"));
    writeFileSync(
      join(run, "podman-info.json"),
      JSON.stringify({ host: { security: { rootless } }, version: { Version: version } }),
    );
    return { XDG_RUNTIME_DIR: run };
  };
  for (const [what, env] of [
    ["no Podman", { ...BUILT_IN_ENV, PATH }],
    ["Podman as root", { ...BUILT_IN_ENV, ...info(false, "5.4.2") }],
    ["Podman 4.1.1", { ...BUILT_IN_ENV, ...info(true, "4.1.1") }],
  ] as const) {
    const { h: refused } = start(t, env);
    for (const [hook, request] of STARTS)
      await assert.rejects(
        refused.runHook(hook, { request: structuredClone(request) }),
        (error: Error) => error.message === SETUP_NOT_COMPLETE,
        `${what}: ${label(hook, request)}`,
      );
  }
});

/** The setup checklist as the tab reads it (`agentbox.setup`). */
async function setupAnswer(h: ReturnType<typeof createHarness>) {
  return setupRpc.output.parse(await h.rpc(setupRpc.name, {})).lines;
}

test("LW3: in built-in mode the setup tab shows the Podman, image and Git lines, only reads Podman, and its report names no path or host", async (t) => {
  const run = mkdtempSync(join(tmpdir(), "av-lw-run-"));
  const { h } = builtIn(t, { env: { XDG_RUNTIME_DIR: run } });
  const lines = await setupAnswer(h);
  assert.deepEqual(
    lines.map((l) => l.check),
    ["wrap", "podman", "image", "infisical", "proxy", "agentTools", "adminGroup", "gitIdentity", "boxMode"],
  );
  assert.equal(lines.find((l) => l.check === "podman")?.light, "green");
  const runs = existsSync(join(run, "podman-runs"))
    ? readFileSync(join(run, "podman-runs"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { argv: string[] }).argv.slice(0, 2).join(" "))
    : [];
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
  for (const secret of [tmpdir(), without.dir, "testhost", mock.url]) assert.ok(!report.includes(secret), secret);
});

test("LW2: with block on failure the setup tab says Infisical closes starts only where a start is refused: not set up lets starts through, a failed read refuses", async (t) => {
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

test("LW3: in built-in mode the setup tab reads Podman and the image anew at each read, so a build that ended shows at once", async (t) => {
  const run = mkdtempSync(join(tmpdir(), "av-lw-run-"));
  const { h } = builtIn(t, { env: { XDG_RUNTIME_DIR: run } });
  const image = async () => (await setupAnswer(h)).find((l) => l.check === "image")?.reason;
  assert.equal(await image(), "imageMissing");
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  assert.equal(await image(), "imageReady");
});

/**
 * Lets a start run on the manual clock while it waits for a provider still loading: it moves the clock only while the
 * gate's pause (`PROVIDERS_POLL_MS`) is the next timer due, so the real work between (the starter check, the reads)
 * runs at its own pace on any machine. `between` gets how far the clock has moved before each step. Fails with what the
 * plugin logged and the timers pending when the start has not settled within `REAL_MS` of real time; also when the
 * clock moved past the wait's bound (`PROVIDERS_LOADING_MS`): a start that waits never takes longer.
 */
async function whileLoading<T>(
  work: Promise<T>,
  started: Pick<ReturnType<typeof start>, "manual" | "logs">,
  between: (moved: number) => void = () => undefined,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  const REAL_MS = 20_000;
  let outcome: { ok: true; value: T } | { ok: false; error: unknown } | null = null;
  void work.then(
    (value) => (outcome = { ok: true, value }),
    (error: unknown) => (outcome = { ok: false, error }),
  );
  const { manual, logs } = started;
  let moved = 0;
  const diagnosis = () =>
    `moved ${moved} ms; timers due in ${JSON.stringify(manual.dueIn())}; the plugin logged: ${logs.join(" | ")}`;
  await until(
    () => {
      if (outcome !== null) return true;
      assert.ok(moved <= PROVIDERS_LOADING_MS + PROVIDERS_POLL_MS, `the start waited past its bound: ${diagnosis()}`);
      const due = manual.dueIn().filter((ms) => ms >= 0);
      const next = due.length > 0 ? Math.min(...due) : null;
      // Only the gate's pause, or the wait's own end once the pauses have used it up, is moved past.
      if (next !== null && next <= PROVIDERS_POLL_MS) {
        between(moved);
        manual.advance(next);
        moved += next;
      }
      return false;
    },
    "the start settled",
    { timeoutMs: REAL_MS, everyMs: 5 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}: ${diagnosis()}`);
  });
  return outcome!;
}

test("LW2: while a provider with Paseo's agent tools on is still loading, a start waits for Paseo to find it; one Paseo then cannot start no longer counts", async (t) => {
  const started = builtIn(t);
  const { h } = started;
  h.providers.push(
    { provider: "claude", launchWrap: true, status: "ready" },
    { provider: "copilot", launchWrap: true, status: "loading" },
  );
  h.daemonConfig.value = { tools: { enabled: true }, providers: { claude: { paseoTools: { enabled: false } } } };
  const out = await whileLoading(h.runHook("terminal.create.before", { request: terminal() }), started, (moved) => {
    if (moved >= PROVIDERS_POLL_MS) h.providers[1]!.status = "unavailable";
  });
  assert.ok(out.ok, String(!out.ok && out.error));
  assert.equal((out.value as { wrap?: string[] }).wrap?.[1], join(started.data, "own-starter.mjs"));
});

test("LW2: a provider with Paseo's agent tools on that is still loading after the wait closes the start, and the log names loading", async (t) => {
  const started = builtIn(t);
  const { h, logs } = started;
  h.providers.push({ provider: "copilot", launchWrap: true, status: "loading" });
  h.daemonConfig.value = { tools: { enabled: true } };
  const out = await whileLoading(h.runHook("terminal.create.before", { request: terminal() }), started);
  assert.ok(!out.ok && (out.error as Error).message === SETUP_NOT_COMPLETE, String(!out.ok && out.error));
  assert.ok(
    logs.includes("terminal.create.before: setup is not complete, nothing starts: agentTools (agentToolsLoading)"),
    logs.join(" | "),
  );
});

test("LW2: an Infisical URL the plugin refuses counts as not set up in the setup tab, so no line is green or closes for it", async (t) => {
  const { h } = builtIn(t, {
    settings: { infisicalUrl: "http://infisical.example.com", proxyUrl: "", onFailure: "block" },
  });
  const lines = await setupAnswer(h);
  const of = (check: string) => lines.find((l) => l.check === check);
  assert.deepEqual([of("infisical")?.reason, of("infisical")?.closes], ["infisicalNotSetUp", false]);
  assert.deepEqual([of("proxy")?.reason, of("proxy")?.closes], ["proxyNotSetUp", false]);
  assert.ok((await h.runHook("agent.open.before", { request: openRequest() }))?.wrap, "the start goes on");
});

test("LW2: a start another line closes is refused at once, without waiting for a provider still loading", async (t) => {
  const { h, logs } = builtIn(t);
  h.providers.push(
    { provider: "codex", launchWrap: false },
    { provider: "copilot", launchWrap: true, status: "loading" },
  );
  h.daemonConfig.value = { tools: { enabled: true }, providers: { codex: { paseoTools: { enabled: false } } } };
  let settled = false;
  const run = h.runHook("terminal.create.before", { request: terminal() }).finally(() => (settled = true));
  run.catch(() => undefined);
  // The clock never moves: a start that waited for the provider would not settle; real work gets 20 s.
  await until(() => settled, "the start settled", { timeoutMs: 20_000, everyMs: 5 }).catch((error: unknown) => {
    throw new Error(`${String(error)}: the start waited; the plugin logged: ${logs.join(" | ")}`);
  });
  await assert.rejects(run, (error: Error) => error.message === SETUP_NOT_COMPLETE);
  assert.ok(
    logs.some((line) => line.includes("wrap (wrapMissing)")),
    logs.join(" | "),
  );
});
