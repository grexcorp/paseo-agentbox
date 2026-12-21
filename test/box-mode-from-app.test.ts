// Box mode set up from the app (server/box-mode-setup.ts): the pure parts (the daemon's unit, the setup's argv, the
// unit's state), and through the plugin and the fake Paseo host (seam 1) the setup checklist's box mode line and its
// button, which starts box-mode/setup.sh with arguments from the daemon's environment and process only.
import { after, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import {
  BOX_MODE_BOX_HOMES_VAR,
  BOX_MODE_ROOTS_VAR,
  BOX_MODE_SETUP_UNIT,
  BOX_MODE_STARTER_VAR,
} from "../shared/setup-checklist";
import { boxModeSetupRpc, setupRpc } from "../shared/rpc";
import {
  unitRunsDaemon,
  daemonUnit,
  PLUGIN_ID,
  setupPlan,
  setprivVersion,
  setupUnitState,
  type PlanFacts,
} from "../server/box-mode-setup";
import type { KernelFacts } from "../server/setup-checklist";
import { DATA_ROOTS_VAR, PREVIEW_BASE_VAR } from "../server/podman-boxes";
import { boundChecked, createHarness } from "./harness";
import { nodeFolder } from "./box-fixtures";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";
import { ROOT } from "./sources";

const V2 = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/paseo.service\n";

test("the daemon's unit from its cgroup: a service below the user manager, else none", () => {
  assert.equal(daemonUnit(V2), "paseo.service");
  assert.equal(
    daemonUnit("1:name=systemd:/user.slice/user-1000.slice/user@1000.service/paseo@main.service\n"),
    "paseo@main.service",
  );
  // A scope (a terminal, `systemd-run --scope`), the user manager itself, a system service, a name setup.sh refuses.
  assert.equal(daemonUnit("0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-x.scope\n"), null);
  assert.equal(daemonUnit("0::/user.slice/user-1000.slice/user@1000.service\n"), null);
  assert.equal(daemonUnit("0::/system.slice/paseo.service\n"), null);
  assert.equal(daemonUnit("0::/user.slice/user-1000.slice/user@1000.service/app.slice/pa$eo.service\n"), null);
  assert.equal(daemonUnit(""), null);
});

test("the daemon's unit runs it only when its main process is the daemon or above it through the daemon's own program alone", () => {
  const node = "/usr/bin/node";
  // The unit runs Paseo's CLI, which runs the supervisor, which forks the daemon: all Node.
  const viaSupervisor = [
    { pid: 30, exe: node },
    { pid: 20, exe: node },
    { pid: 10, exe: node },
    { pid: 2, exe: "/usr/lib/systemd/systemd" },
  ];
  assert.ok(unitRunsDaemon(30, viaSupervisor));
  assert.ok(unitRunsDaemon(10, viaSupervisor));
  // Started from a shell in tmux.service: the tmux server above is that unit's main process, a shell between.
  const fromTmux = [
    { pid: 30, exe: node },
    { pid: 20, exe: "/usr/bin/bash" },
    { pid: 10, exe: "/usr/bin/tmux" },
    { pid: 2, exe: "/usr/lib/systemd/systemd" },
  ];
  assert.ok(!unitRunsDaemon(10, fromTmux));
  assert.ok(!unitRunsDaemon(20, fromTmux));
  // Started from a shell in a Node service (code-server): Node above, a shell between.
  assert.ok(
    !unitRunsDaemon(10, [
      { pid: 30, exe: node },
      { pid: 20, exe: "/usr/bin/bash" },
      { pid: 10, exe: node },
    ]),
  );
  // A main process that is not above the daemon, or no readable program.
  assert.ok(!unitRunsDaemon(99, viaSupervisor));
  assert.ok(!unitRunsDaemon(30, [{ pid: 30, exe: null }]));
});

test("the setup unit's state: running while active or on its way, failed until reset, else none", () => {
  assert.equal(setupUnitState("active\n"), "running");
  assert.equal(setupUnitState("activating"), "running");
  assert.equal(setupUnitState("failed\n"), "failed");
  assert.equal(setupUnitState("inactive\n"), null);
  assert.equal(setupUnitState(""), null);
});

test("setpriv's version from its output", () => {
  assert.equal(setprivVersion("setpriv from util-linux 2.40.2\n"), "2.40.2");
  assert.equal(setprivVersion("setpriv from util-linux 2.39\n"), "2.39");
  assert.equal(setprivVersion("something else\n"), null);
});

test("the plugin's ID is the manifest's", () => {
  assert.equal(JSON.parse(readFileSync(join(ROOT, "paseo-plugin.json"), "utf8")).id, PLUGIN_ID);
});

const FULL_ENV: NodeJS.ProcessEnv = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/u",
  PASEO_HOME: "/home/u/.paseo",
  XDG_RUNTIME_DIR: "/run/user/1000",
  [BOX_MODE_STARTER_VAR]: "/usr/local/bin/box-enter",
  [BOX_MODE_ROOTS_VAR]: "/srv/projects",
  [BOX_MODE_BOX_HOMES_VAR]: "/srv/box-homes",
};
const planFacts = (over: Partial<PlanFacts> = {}): PlanFacts => ({
  daemonEnv: FULL_ENV,
  pluginFolder: "/home/u/.paseo/plugins/agent-vault/v/node_modules/paseo-agent-vault",
  paseo: "/home/u/.local/lib/node_modules/.bin/paseo",
  unit: "paseo.service",
  systemdRun: true,
  boxCommand: null,
  refusedBoxCommand: null,
  providers: [],
  ...over,
});

test("the setup's argv: systemd-run in its own unit, setup.sh from the plugin's folder, the values from the daemon", () => {
  assert.deepEqual(setupPlan(planFacts()), {
    ok: true,
    argv: [
      "--user",
      `--unit=${BOX_MODE_SETUP_UNIT}`,
      "--quiet",
      "--setenv=PATH=/usr/bin:/bin",
      "--",
      "/bin/sh",
      "/home/u/.paseo/plugins/agent-vault/v/node_modules/paseo-agent-vault/box-mode/setup.sh",
      "on",
      "--home",
      "/home/u/.paseo",
      "--root",
      "/srv/projects",
      "--root",
      "/srv/box-homes",
      "--box-homes",
      "/srv/box-homes",
      "--paseo",
      "/home/u/.local/lib/node_modules/.bin/paseo",
      "--old-unit",
      "paseo.service",
      "--box-starter",
      "/usr/local/bin/box-enter",
    ],
    // The unit `--old-unit` names, for the line and its dialog.
    unit: "paseo.service",
  });
});

test("the setup's argv: the box homes once among the roots, the box command and the own files when named", () => {
  const env = {
    ...FULL_ENV,
    [BOX_MODE_ROOTS_VAR]: "/srv/projects:/srv/box-homes:/srv/worktrees",
    AGENT_VAULT_BOX_CONTAINERFILE: "/etc/agentbox/Containerfile",
    AGENT_VAULT_BOX_CODEX_REQUIREMENTS: "/etc/agentbox/requirements.toml",
  };
  const plan = setupPlan(planFacts({ daemonEnv: env, boxCommand: "/usr/local/bin/box" }));
  assert.ok(plan.ok);
  const setup = plan.argv.slice(plan.argv.indexOf("on"));
  assert.deepEqual(
    setup.filter((_, i) => setup[i - 1] === "--root"),
    ["/srv/projects", "/srv/box-homes", "/srv/worktrees"],
  );
  assert.deepEqual(setup.slice(-6), [
    "--box-command",
    "/usr/local/bin/box",
    "--box-containerfile",
    "/etc/agentbox/Containerfile",
    "--box-codex-requirements",
    "/etc/agentbox/requirements.toml",
  ]);
});

test("B95: the setup's argv passes the rules per box folder on as --box-project-rules when the daemon names one", () => {
  const env = { ...FULL_ENV, AGENT_VAULT_BOX_PROJECT_RULES: "/etc/agentbox/roles" };
  const plan = setupPlan(planFacts({ daemonEnv: env }));
  assert.ok(plan.ok);
  assert.deepEqual(plan.argv.slice(-2), ["--box-project-rules", "/etc/agentbox/roles"]);
  const none = setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, AGENT_VAULT_BOX_PROJECT_RULES: "roles" } }));
  assert.ok(none.ok);
  assert.ok(!none.argv.includes("--box-project-rules"), "a relative path counts as none");
});

test("the setup's argv: the first value missing instead, a relative path counted as missing", () => {
  const without = (name: string) => {
    const env = { ...FULL_ENV };
    delete env[name];
    return env;
  };
  assert.deepEqual(setupPlan(planFacts({ pluginFolder: null })), { ok: false, missing: "plugin" });
  assert.deepEqual(setupPlan(planFacts({ unit: null })), { ok: false, missing: "unit" });
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: without("XDG_RUNTIME_DIR") })), {
    ok: false,
    missing: "runtimeDir",
  });
  assert.deepEqual(setupPlan(planFacts({ systemdRun: false })), { ok: false, missing: "systemdRun" });
  assert.deepEqual(setupPlan(planFacts({ paseo: null })), { ok: false, missing: "paseo" });
  assert.deepEqual(
    setupPlan(planFacts({ daemonEnv: without(BOX_MODE_STARTER_VAR), boxCommand: "/usr/local/bin/box" })),
    { ok: false, missing: "starter" },
  );
  // A box command named but refused (here not absolute) is named, also without a starter: setting one would not help.
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: without(BOX_MODE_STARTER_VAR), refusedBoxCommand: "bin/box" })), {
    ok: false,
    missing: "boxCommand",
    boxCommand: "bin/box",
  });
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: without(BOX_MODE_ROOTS_VAR) })), { ok: false, missing: "roots" });
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [BOX_MODE_ROOTS_VAR]: "/srv/a:srv/b" } })), {
    ok: false,
    missing: "roots",
  });
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: without(BOX_MODE_BOX_HOMES_VAR) })), {
    ok: false,
    missing: "boxHomes",
  });
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [BOX_MODE_STARTER_VAR]: "box-enter" } })), {
    ok: false,
    missing: "starter",
  });
});

test("the setup's argv: a box command the program check refuses is refused with a starter too, never left out", () => {
  // The program check refused it, so the plan gets no box command; the daemon's environment still names one.
  assert.deepEqual(setupPlan(planFacts({ refusedBoxCommand: "bin/box" })), {
    ok: false,
    missing: "boxCommand",
    boxCommand: "bin/box",
  });
});

test("the setup's argv: without a box starter and a box command (built-in boxes) no --box-starter, as setup.sh on takes it", () => {
  const env = { ...FULL_ENV };
  delete env[BOX_MODE_STARTER_VAR];
  const plan = setupPlan(planFacts({ daemonEnv: env }));
  assert.ok(plan.ok);
  assert.deepEqual(plan.argv.slice(plan.argv.indexOf("--old-unit")), ["--old-unit", "paseo.service"]);
  // Set empty, as a unit's `Environment=AGENT_VAULT_BOX_STARTER=` sets it: no starter either.
  const empty = setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [BOX_MODE_STARTER_VAR]: "" } }));
  assert.ok(empty.ok);
  assert.ok(!empty.argv.includes("--box-starter"));
});

test("the setup's argv: --preview-base when the daemon's base is one the plugin takes, else none", () => {
  const withBase = (base: string | undefined) => {
    const env: NodeJS.ProcessEnv = { ...FULL_ENV, [PREVIEW_BASE_VAR]: base };
    if (base === undefined) delete env[PREVIEW_BASE_VAR];
    const plan = setupPlan(planFacts({ daemonEnv: env }));
    assert.ok(plan.ok);
    return plan.argv.slice(plan.argv.indexOf("on"));
  };
  const set = withBase("https://box.example");
  assert.deepEqual(set.slice(set.indexOf("--preview-base"), set.indexOf("--preview-base") + 2), [
    "--preview-base",
    "https://box.example",
  ]);
  for (const base of [undefined, "", "https://box.example:8080", "http://Box.example"]) {
    assert.ok(!withBase(base).includes("--preview-base"), String(base));
  }
});

const provider = (id: string, enabled = true) => ({ id, enabled, launchWrap: true, loading: false });

test("the setup's argv: --provider for each provider Paseo can start, in its order, each once, none that is off", () => {
  const plan = setupPlan(
    planFacts({
      providers: [
        provider("claude"),
        provider("opencode"),
        provider("pi", false),
        provider("codex"),
        provider("claude"),
      ],
    }),
  );
  assert.ok(plan.ok);
  const setup = plan.argv.slice(plan.argv.indexOf("on"));
  assert.deepEqual(
    setup.filter((_, i) => setup[i - 1] === "--provider"),
    ["claude", "opencode", "codex"],
  );
  assert.deepEqual(setup.slice(-6), ["--provider", "claude", "--provider", "opencode", "--provider", "codex"]);
});

test("the setup's argv: a provider Paseo can start whose ID setup.sh does not take, or no provider list, is missing instead", () => {
  assert.deepEqual(setupPlan(planFacts({ providers: [provider("claude"), provider("acp:my agent")] })), {
    ok: false,
    missing: "provider",
    provider: "acp:my agent",
  });
  // One that is off is not passed, so its ID does not matter.
  assert.ok(setupPlan(planFacts({ providers: [provider("claude"), provider("acp:my agent", false)] })).ok);
  assert.deepEqual(setupPlan(planFacts({ providers: null })), { ok: false, missing: "providers" });
});

// ------------------------------------------------------------------------------------------------- seam 1 ---

let mock: MockInfisical;
before(async () => {
  mock = await new MockInfisical().start();
});
after(async () => {
  await mock.stop();
});

const KERNEL_READY: KernelFacts = {
  setpriv: "2.40.2",
  landlock: true,
  landlockRefer: true,
  userNamespaces: true,
  release: "6.12.22-amd64",
};

/**
 * A folder (0700) with stand-ins for `systemd-run`, `systemctl` and `paseo`: `systemd-run` notes its arguments, one
 * per line, in $XDG_RUNTIME_DIR/systemd-run (and ends by $XDG_RUNTIME_DIR/systemd-run-exit, else 0); `systemctl` notes
 * each start's arguments as a line in $XDG_RUNTIME_DIR/systemctl and answers `show` of `MainPID` with
 * $XDG_RUNTIME_DIR/main-pid (else 0), any other `show` with $XDG_RUNTIME_DIR/unit-state (else `inactive`).
 */
function hostPrograms(): string {
  const bin = mkdtempSync(join(tmpdir(), "av-bm-bin-"));
  const script = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  script(
    "systemd-run",
    'printf "%s\\n" "$@" > "$XDG_RUNTIME_DIR/systemd-run"\n[ -f "$XDG_RUNTIME_DIR/systemd-run-exit" ] && exit "$(cat "$XDG_RUNTIME_DIR/systemd-run-exit")"\nexit 0',
  );
  script(
    "systemctl",
    [
      'echo "$*" >> "$XDG_RUNTIME_DIR/systemctl"',
      '[ "$2" = show ] || exit 0',
      'if [ "$4" = --property=MainPID ]; then cat "$XDG_RUNTIME_DIR/main-pid" 2>/dev/null || echo 0; exit 0; fi',
      'cat "$XDG_RUNTIME_DIR/unit-state" 2>/dev/null || echo inactive',
    ].join("\n"),
  );
  script("paseo", "exit 0");
  return bin;
}

interface Host {
  env: NodeJS.ProcessEnv;
  run: string;
  plugin: string;
  bin: string;
}

/** A host where everything box mode's setup needs is there. */
function readyHost(): Host {
  const top = mkdtempSync(join(tmpdir(), "av-bm-host-"));
  const run = join(top, "run");
  const plugin = join(top, "plugin");
  mkdirSync(run);
  mkdirSync(join(plugin, "box-mode"), { recursive: true });
  writeFileSync(join(plugin, "box-mode", "setup.sh"), "exit 0\n");
  // The daemon's unit runs this process (the test's, which the plugin runs in).
  writeFileSync(join(run, "main-pid"), `${process.pid}\n`);
  const bin = hostPrograms();
  return {
    run,
    plugin,
    bin,
    env: {
      PATH: `${bin}:${nodeFolder()}:/usr/bin:/bin`,
      HOME: join(top, "home"),
      PASEO_HOME: join(top, "paseo-home"),
      XDG_RUNTIME_DIR: run,
      [BOX_MODE_STARTER_VAR]: "/usr/local/bin/box-enter",
      [BOX_MODE_ROOTS_VAR]: "/srv/projects",
      [BOX_MODE_BOX_HOMES_VAR]: "/srv/box-homes",
    },
  };
}

function start(t: TestContext, host: Host, kernel: KernelFacts = KERNEL_READY, settings: Record<string, unknown> = {}) {
  const h = createHarness({ infisicalUrl: mock.url, ...settings });
  h.daemonConfig.value = { tools: { enabled: false }, plugins: { [PLUGIN_ID]: { path: host.plugin } } };
  const logs: string[] = [];
  const { clock, advance } = manualClock();
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: host.env,
    log: boundChecked((m) => logs.push(m)),
    dataDir: join(h.dir, "data"),
    time: clock,
    claudeProbe: async () => ({ status: 200, headers: {} }),
    boxModeKernel: async () => kernel,
    daemonCgroup: async () => V2,
  });
  t.after(() => stopOnManualClock(stop, advance));
  return { h, logs };
}

async function boxModeLine(h: ReturnType<typeof createHarness>) {
  const lines = setupRpc.output.parse(await h.rpc(setupRpc.name, {})).lines;
  return lines.find((l) => l.check === "boxMode");
}

async function press(h: ReturnType<typeof createHarness>, input: unknown = {}) {
  return boxModeSetupRpc.output.parse(await h.rpc(boxModeSetupRpc.name, input));
}

const started = (host: Host) =>
  existsSync(join(host.run, "systemd-run"))
    ? readFileSync(join(host.run, "systemd-run"), "utf8").split("\n").slice(0, -1)
    : null;

test("seam 1: the button starts setup.sh in its own unit with fixed arguments from the daemon's environment and process, nothing from the settings", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  // The line names the unit the setup stops, for the dialog.
  assert.deepEqual(await boxModeLine(h), {
    check: "boxMode",
    light: "yellow",
    reason: "boxModeOff",
    closes: false,
    daemonUnit: "paseo.service",
  });

  // Settings that name other paths, and a request that names some: neither reaches the setup.
  h.setSettings({ clientIdFile: "/elsewhere/id", clientSecretFile: "/elsewhere/secret", caFile: "/elsewhere/ca.pem" });
  assert.deepEqual(await press(h, { home: "/elsewhere", root: "/elsewhere" }), { ok: true });
  assert.deepEqual(started(host), [
    "--user",
    `--unit=${BOX_MODE_SETUP_UNIT}`,
    "--quiet",
    `--setenv=PATH=${host.env.PATH}`,
    "--",
    "/bin/sh",
    join(host.plugin, "box-mode", "setup.sh"),
    "on",
    "--home",
    host.env.PASEO_HOME,
    "--root",
    "/srv/projects",
    "--root",
    "/srv/box-homes",
    "--box-homes",
    "/srv/box-homes",
    "--paseo",
    join(host.bin, "paseo"),
    "--old-unit",
    "paseo.service",
    "--box-starter",
    "/usr/local/bin/box-enter",
  ]);
  assert.doesNotMatch(started(host)!.join("\n"), /elsewhere/);
});

test("seam 1: the button passes --provider for every provider Paseo can start, none it reports unavailable or off", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  h.providers.push(
    { provider: "claude", launchWrap: true },
    { provider: "opencode", launchWrap: true },
    { provider: "pi", launchWrap: true, status: "unavailable" },
    { provider: "copilot", launchWrap: true, enabled: false },
  );
  assert.deepEqual(await press(h), { ok: true });
  const argv = started(host)!;
  assert.deepEqual(argv.slice(-4), ["--provider", "claude", "--provider", "opencode"]);
  assert.ok(!argv.includes("pi") && !argv.includes("copilot"));
});

test("seam 1: a provider Paseo can start whose ID setup.sh does not take: no button, and the line names it", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  h.providers.push({ provider: "claude", launchWrap: true }, { provider: "acp:my agent", launchWrap: true });
  assert.deepEqual(await boxModeLine(h), {
    check: "boxMode",
    light: "yellow",
    reason: "boxModeUnknownProvider",
    closes: false,
    provider: "acp:my agent",
  });
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
  assert.equal(started(host), null);
});

test("seam 1: a provider ID the line cannot hold (empty, or longer than its field) still gives the checklist, cut or left out", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  h.providers.push({ provider: "", launchWrap: true });
  assert.deepEqual(await boxModeLine(h), {
    check: "boxMode",
    light: "yellow",
    reason: "boxModeUnknownProvider",
    closes: false,
  });
  h.providers.splice(0, 1, { provider: `${"x".repeat(250)} y`, launchWrap: true });
  assert.equal((await boxModeLine(h))?.provider, "x".repeat(200));
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
});

test("seam 1: a box command the program check refuses, with a box starter: no button, and the line names it", async (t) => {
  const host = readyHost();
  host.env.AGENT_VAULT_BOX_COMMAND = "bin/box";
  const { h } = start(t, host);
  assert.deepEqual(await boxModeLine(h), {
    check: "boxMode",
    light: "yellow",
    reason: "boxModeBoxCommandRefused",
    closes: false,
    boxCommand: "bin/box",
  });
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
  assert.equal(started(host), null);
});

test("seam 1: a host with built-in boxes (no box starter) gets the button, which passes no --box-starter and the daemon's preview base", async (t) => {
  const host = readyHost();
  delete host.env[BOX_MODE_STARTER_VAR];
  host.env[PREVIEW_BASE_VAR] = "https://box.example";
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeOff");
  assert.deepEqual(await press(h), { ok: true });
  const argv = started(host)!;
  assert.ok(!argv.includes("--box-starter"));
  assert.deepEqual(argv.slice(argv.indexOf("--old-unit")), [
    "--old-unit",
    "paseo.service",
    "--preview-base",
    "https://box.example",
  ]);
});

test("seam 1: a variable the setup needs is missing: the line names it, and the button starts nothing", async (t) => {
  const host = readyHost();
  delete host.env[BOX_MODE_ROOTS_VAR];
  const { h } = start(t, host);
  assert.deepEqual(await boxModeLine(h), {
    check: "boxMode",
    light: "yellow",
    reason: "boxModeNoRoots",
    closes: false,
  });
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
  assert.equal(started(host), null);
});

test("seam 1: a kernel feature missing: the line is red and names it, and the button starts nothing", async (t) => {
  const host = readyHost();
  const { h } = start(t, host, { ...KERNEL_READY, landlock: false });
  assert.deepEqual(await boxModeLine(h), { check: "boxMode", light: "red", reason: "boxModeLandlock", closes: false });
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
  assert.equal(started(host), null);
});

test("seam 1: in box mode the line is green, and the button starts nothing", async (t) => {
  const host = readyHost();
  host.env[DATA_ROOTS_VAR] = "/srv/projects\n/srv/box-homes";
  const { h } = start(t, host);
  assert.deepEqual(await boxModeLine(h), { check: "boxMode", light: "green", reason: "boxModeOn", closes: false });
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
  assert.equal(started(host), null);
});

test("seam 1: in box mode with the box homes as the only data root (no git roots) the line is green", async (t) => {
  const host = readyHost();
  host.env[DATA_ROOTS_VAR] = "";
  host.env.AGENT_VAULT_BOX_HOMES = "/srv/box-homes";
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeOn");
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
});

test("seam 1: a unit in the daemon's cgroup whose main process is not the daemon or above it is not the daemon's: nothing starts", async (t) => {
  const host = readyHost();
  // As a daemon started from a shell inside another user service: that service's main process is someone else.
  writeFileSync(join(host.run, "main-pid"), "999999999\n");
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeNoUnit");
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
  assert.equal(started(host), null);
});

test("seam 1: while the setup runs the line says so and offers nothing; after it failed the button resets the unit and starts again", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  writeFileSync(join(host.run, "unit-state"), "active\n");
  assert.equal((await boxModeLine(h))?.reason, "boxModeSettingUp");
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
  assert.equal(started(host), null);

  writeFileSync(join(host.run, "unit-state"), "failed\n");
  assert.equal((await boxModeLine(h))?.reason, "boxModeFailed");
  assert.deepEqual(await press(h), { ok: true });
  assert.ok(readFileSync(join(host.run, "systemctl"), "utf8").includes(`--user reset-failed ${BOX_MODE_SETUP_UNIT}`));
  assert.ok(started(host));
});

test("seam 1: systemd-run failing is a refusal with a line in the daemon log", async (t) => {
  const host = readyHost();
  writeFileSync(join(host.run, "systemd-run-exit"), "1");
  const { h, logs } = start(t, host);
  assert.deepEqual(await press(h), { ok: false, reason: "failed" });
  assert.ok(
    logs.some((l) => l.includes("box mode setup: could not start (exit 1)")),
    logs.join("\n"),
  );
});

test("seam 1: Paseo's config naming no plugin folder with the setup: the line says so, and the button starts nothing", async (t) => {
  const host = readyHost();
  host.plugin = join(host.plugin, "missing");
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeNoPlugin");
  assert.deepEqual(await press(h), { ok: false, reason: "notOffered" });
});
