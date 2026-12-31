// Box mode set up from the app (server/box-mode-setup.ts): the pure parts (the daemon's unit, the setup's argv, the
// unit's state), and through the plugin and the fake Paseo host (seam 1) the setup checklist's box mode line and its
// button, which starts box-mode/setup.sh with arguments from the daemon's environment and process only.
import { after, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createPlugin, SETUP_READ_MS } from "../server/plugin";
import {
  BOX_MODE_BOX_HOMES_VAR,
  BOX_MODE_ROOTS_VAR,
  BOX_MODE_SETUP_UNIT,
  cliPathCommand,
  setupReport,
} from "../shared/setup-checklist";
import { BUILD_CONSENT_FILE } from "../server/build-consent";
import { boxModePlaceRpc, boxModeSetupRpc, setupRpc } from "../shared/rpc";
import {
  BOX_MODE_RUN_MS,
  BoxModeSetup,
  unitRunsDaemon,
  folderInNamespace,
  PLUGIN_ID,
  setupEnd,
  setupPlan,
  setprivVersion,
  setupUnitState,
  type PlanFacts,
} from "../server/box-mode-setup";
import { BoxCommand } from "../server/box-command";
import { daemonUnit } from "../server/daemon-unit";
import { Lifetime } from "../server/lifetime";
import { LOGIN_RUN_MS, pathBetween } from "../server/login-path";
import { netGuardCovers } from "../server/net-guard-reader.mjs";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import type { KernelFacts } from "../server/setup-checklist";
import type { FolderState } from "../shared/box-mode-commands";
import { BOX_HOMES_VAR, DATA_ROOTS_VAR, hostProfile, PREVIEW_BASE_VAR } from "../server/host-profile";
import { boundChecked, createHarness, openRequest } from "./harness";
import { nodeFolder } from "./box-fixtures";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";
import { ROOT } from "./sources";
import { tempDir } from "./temp-dir";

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

test("B105: the guard's rules cover the host user only when every rule names the uid the namespace maps its 0 to", () => {
  const map = "         0       1000          1\n         1     100000      65536\n";
  const rule = (uid: number) => `meta skuid ${uid} ct state new fib daddr type local ip daddr != 127.0.0.0/8 reject`;
  assert.equal(netGuardCovers(`${rule(1000)}\n${rule(1000)}\n`, map), true);
  assert.equal(netGuardCovers(`${rule(1001)}\n`, map), false);
  assert.equal(netGuardCovers(`${rule(1000)}\n${rule(1001)}\n`, map), false);
  assert.equal(netGuardCovers("", map), false);
  assert.equal(netGuardCovers(`${rule(1000)}\n`, ""), false);
  // Outside a user namespace (the whole range mapped): no host user to name.
  assert.equal(netGuardCovers(`${rule(0)}\n`, "         0          0 4294967295\n"), false);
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
  [BOX_MODE_ROOTS_VAR]: "/srv/projects",
  [BOX_MODE_BOX_HOMES_VAR]: "/srv/box-homes",
};
const planFacts = (over: Partial<PlanFacts> = {}): PlanFacts => ({
  daemonEnv: FULL_ENV,
  profile: hostProfile(over.daemonEnv ?? FULL_ENV),
  pluginFolder: "/home/u/.paseo/plugins/agentbox/v/node_modules/paseo-agentbox",
  paseo: "/home/u/.local/lib/node_modules/.bin/paseo",
  unit: "paseo.service",
  systemdRun: true,
  nft: true,
  homeLinked: false,
  worktrees: { folder: "/srv/projects/worktrees" },
  ...over,
});

test("the setup's argv: systemd-run in its own unit, setup.sh from the plugin's folder, the values from the daemon", () => {
  assert.deepEqual(setupPlan(planFacts()), {
    ok: true,
    argv: [
      "--user",
      `--unit=${BOX_MODE_SETUP_UNIT}`,
      "--quiet",
      "--property=RuntimeDirectory=agentbox-box-mode-setup",
      "--property=RuntimeDirectoryMode=0700",
      "--property=RuntimeDirectoryPreserve=yes",
      "--setenv=PATH=/usr/bin:/bin",
      "--",
      "/bin/sh",
      "/home/u/.paseo/plugins/agentbox/v/node_modules/paseo-agentbox/box-mode/setup-from-app.sh",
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
      "--provider",
      "claude",
      "--provider",
      "codex",
    ],
    // The unit `--old-unit` names, for the line and its dialog.
    unit: "paseo.service",
  });
});

test("the setup's argv: the box homes once among the roots, the own files when named", () => {
  const env = {
    ...FULL_ENV,
    [BOX_MODE_ROOTS_VAR]: "/srv/projects:/srv/box-homes:/srv/worktrees",
    AGENTBOX_BOX_CONTAINERFILE: "/etc/agentbox/Containerfile",
    AGENTBOX_BOX_CODEX_REQUIREMENTS: "/etc/agentbox/requirements.toml",
  };
  const plan = setupPlan(planFacts({ daemonEnv: env }));
  assert.ok(plan.ok);
  const setup = plan.argv.slice(plan.argv.indexOf("on"));
  assert.deepEqual(
    setup.filter((_, i) => setup[i - 1] === "--root"),
    ["/srv/projects", "/srv/box-homes", "/srv/worktrees"],
  );
  assert.deepEqual(setup.slice(-8, -4), [
    "--box-containerfile",
    "/etc/agentbox/Containerfile",
    "--box-codex-requirements",
    "/etc/agentbox/requirements.toml",
  ]);
});

test("B95: the setup's argv passes the rules per box folder on as --box-project-rules when the daemon names one", () => {
  const env = { ...FULL_ENV, AGENTBOX_BOX_PROJECT_RULES: "/etc/agentbox/roles" };
  const plan = setupPlan(planFacts({ daemonEnv: env }));
  assert.ok(plan.ok);
  assert.deepEqual(plan.argv.slice(-6, -4), ["--box-project-rules", "/etc/agentbox/roles"]);
  const none = setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, AGENTBOX_BOX_PROJECT_RULES: "" } }));
  assert.ok(none.ok);
  assert.ok(!none.argv.includes("--box-project-rules"), "an empty value counts as none");
});

test("B106: a file variable set to a path a box cannot mount is missing with its name instead, never dropped", () => {
  const variables = [
    "AGENTBOX_BOX_CONTAINERFILE",
    "AGENTBOX_BOX_CLAUDE_SETTINGS",
    "AGENTBOX_BOX_CODEX_REQUIREMENTS",
    "AGENTBOX_BOX_PROJECT_RULES",
  ];
  // Relative, not normalized, with a separator `--volume` reads, the root: `mountable` refuses each, not only the first.
  for (const variable of variables) {
    for (const path of ["etc/agentbox/x", "/etc/agentbox/../x", "/etc/agent:box/x", "/"]) {
      assert.deepEqual(
        setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [variable]: path } })),
        { ok: false, missing: "ownFile", variable },
        `${variable}=${path}`,
      );
    }
  }
});

test("B106: a preview base the plugin refuses is missing with its name instead, never dropped", () => {
  for (const base of ["https://box.example:8080", "http://Box.example"]) {
    assert.deepEqual(
      setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [PREVIEW_BASE_VAR]: base } })),
      { ok: false, missing: "previewBase", variable: PREVIEW_BASE_VAR },
      base,
    );
  }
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
  assert.deepEqual(setupPlan(planFacts({ nft: false })), { ok: false, missing: "nft" });
  assert.deepEqual(setupPlan(planFacts({ homeLinked: true })), { ok: false, missing: "home" });
  // What can't be put right here is said before any folder is given away for it.
  assert.deepEqual(
    setupPlan(planFacts({ daemonEnv: { ...without(BOX_MODE_ROOTS_VAR), AGENTBOX_BOX_CONTAINERFILE: "x" } })),
    { ok: false, missing: "ownFile", variable: "AGENTBOX_BOX_CONTAINERFILE" },
  );
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: without(BOX_MODE_ROOTS_VAR) })), { ok: false, missing: "roots" });
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [BOX_MODE_ROOTS_VAR]: "/srv/a:srv/b" } })), {
    ok: false,
    missing: "roots",
  });
  assert.deepEqual(setupPlan(planFacts({ daemonEnv: without(BOX_MODE_BOX_HOMES_VAR) })), {
    ok: false,
    missing: "boxHomes",
  });
});

test("the setup's argv: --preview-base when the daemon names a base, none when it names none", () => {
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
  for (const base of [undefined, ""]) {
    assert.ok(!withBase(base).includes("--preview-base"), String(base));
  }
});

test("the setup's argv: --provider claude and --provider codex, the providers box mode runs, whatever else Paseo has", () => {
  const plan = setupPlan(planFacts());
  assert.ok(plan.ok);
  assert.deepEqual(plan.argv.slice(-4), ["--provider", "claude", "--provider", "codex"]);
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
  setpriv: "2.41.1",
  landlock: true,
  landlockRefer: true,
  userNamespaces: true,
  release: "6.12.22-amd64",
  seccomp: true,
};

/**
 * A folder (0700) with stand-ins for `systemd-run`, `systemctl` and `paseo`: `systemd-run --pipe` (the login shell)
 * notes a start in $XDG_RUNTIME_DIR/login and runs the command after `--` with the HOME it is given and, as the user
 * manager does, without the daemon's PATH; any other
 * `systemd-run` notes its arguments, one per line, in $XDG_RUNTIME_DIR/systemd-run (and ends by $XDG_RUNTIME_DIR/systemd-run-exit, else 0); `systemctl` notes
 * each start's arguments as a line in $XDG_RUNTIME_DIR/systemctl and answers `--user show` of `MainPID` with
 * $XDG_RUNTIME_DIR/main-pid (else 0), any other `--user show` with $XDG_RUNTIME_DIR/unit-state (else `inactive`).
 */
function hostPrograms(): string {
  const bin = tempDir("av-bm-bin-");
  const script = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  script(
    "systemd-run",
    'if [ "$2" = --pipe ]; then echo x >> "$XDG_RUNTIME_DIR/login"; while [ "$1" != -- ]; do case "$1" in --setenv=HOME=*) HOME=${1#--setenv=HOME=}; export HOME ;; esac; shift; done; shift; PATH=/usr/bin:/bin; exec "$@"; fi\nprintf "%s\\n" "$@" > "$XDG_RUNTIME_DIR/systemd-run"\n[ -f "$XDG_RUNTIME_DIR/systemd-run-exit" ] && exit "$(cat "$XDG_RUNTIME_DIR/systemd-run-exit")"\nexit 0',
  );
  script(
    "systemctl",
    [
      'echo "$*" >> "$XDG_RUNTIME_DIR/systemctl"',
      'if [ "$1" = show ]; then',
      '  [ -f "$XDG_RUNTIME_DIR/net-guard-exit" ] && exit "$(cat "$XDG_RUNTIME_DIR/net-guard-exit")"',
      '  cat "$XDG_RUNTIME_DIR/net-guard-state" 2>/dev/null || echo inactive; exit 0',
      "fi",
      '[ "$2" = show ] || exit 0',
      'if [ "$4" = --property=MainPID ]; then cat "$XDG_RUNTIME_DIR/main-pid" 2>/dev/null || echo 0; exit 0; fi',
      'cat "$XDG_RUNTIME_DIR/unit-state" 2>/dev/null || echo inactive',
    ].join("\n"),
  );
  script("paseo", "exit 0");
  script("nft", "exit 0");
  return bin;
}

interface Host {
  env: NodeJS.ProcessEnv;
  run: string;
  plugin: string;
  bin: string;
  /** Whose each folder of box mode is; the boxes' user's by default, as handed over. */
  folders: Partial<Record<string, FolderState | null>>;
  /** The host user's home folder, whose `.profile` puts the CLI wrapper's folder first in the PATH. */
  home: string;
}

/** The line that puts box mode's own paseo first, as the app's command adds it. */
const PROFILE_LINE = 'export PATH="$HOME/.local/lib/paseo-box/cli:$PATH"\n';

/** Paseo's config in `paseoHome` with `root` as its worktrees folder. */
const worktreesAt = (paseoHome: string, root?: string) =>
  writeFileSync(join(paseoHome, "config.json"), JSON.stringify(root === undefined ? {} : { worktrees: { root } }));

/** A host where everything box mode's setup needs is there. */
function readyHost(): Host {
  const top = tempDir("av-bm-host-");
  const run = join(top, "run");
  const plugin = join(top, "plugin");
  mkdirSync(run);
  mkdirSync(join(plugin, "box-mode"), { recursive: true });
  writeFileSync(join(plugin, "box-mode", "setup-from-app.sh"), "exit 0\n");
  const home = join(top, "home");
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, ".profile"), PROFILE_LINE, { mode: 0o644 });
  mkdirSync(join(top, "paseo-home"));
  worktreesAt(join(top, "paseo-home"), "/srv/projects/worktrees");
  // The daemon's unit runs this process (the test's, which the plugin runs in).
  writeFileSync(join(run, "main-pid"), `${process.pid}\n`);
  const bin = hostPrograms();
  return {
    run,
    plugin,
    bin,
    home,
    folders: {},
    env: {
      PATH: `${bin}:${nodeFolder()}:/usr/bin:/bin`,
      HOME: home,
      PASEO_HOME: join(top, "paseo-home"),
      XDG_RUNTIME_DIR: run,
      [BOX_MODE_ROOTS_VAR]: "/srv/projects",
      [BOX_MODE_BOX_HOMES_VAR]: "/srv/box-homes",
    },
  };
}

const cliFolderOf = (host: Host) => join(host.home, ".local", "lib", "paseo-box", "cli");
/** How often a login shell was started. */
const logins = (host: Host) =>
  existsSync(join(host.run, "login")) ? readFileSync(join(host.run, "login"), "utf8").length / 2 : 0;
/** Leaves `text` as setup-from-app.sh leaves why a setup did not finish, with its unit failed. */
function setupEnded(host: Host, text: string): void {
  mkdirSync(join(host.run, "agentbox-box-mode-setup"), { recursive: true });
  writeFileSync(join(host.run, "agentbox-box-mode-setup", "result"), text);
  writeFileSync(join(host.run, "unit-state"), "failed\n");
}

/** The ruleset net-guard.sh writes, for `uid`. */
const GUARD_RULES = (uid: number) =>
  `table inet paseo_box_net_guard {\n  chain tailscale {\n    tcp dport 53 return\n    udp dport 53 return\n    reject\n  }\n  chain output {\n    meta skuid ${uid} ct state new fib daddr type local ip daddr != 127.0.0.0/8 reject\n    meta skuid ${uid} ct state new fib daddr type local ip6 daddr != ::1 reject\n    meta skuid ${uid} ct state new ip daddr 100.100.100.100 jump tailscale\n    meta skuid ${uid} ct state new ip6 daddr fd7a:115c:a1e0::53 jump tailscale\n  }\n}\n`;

/** Box mode's network guard as `net-guard.sh on` leaves it, with its rule for `uid`; the namespace maps 0 to 1000. */
function guardOn(host: Host, uid = 1000): void {
  mkdirSync(join(host.run, "net-guard"), { recursive: true });
  writeFileSync(join(host.run, "net-guard.nft"), GUARD_RULES(uid));
  writeFileSync(join(host.run, "uid_map"), "         0       1000          1\n         1     100000      65536\n");
}

function start(
  t: TestContext,
  host: Host,
  kernel: KernelFacts = KERNEL_READY,
  settings: Record<string, unknown> = {},
  standIn = true,
) {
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
    ...(standIn
      ? { boxModeFolder: async (path) => (path in host.folders ? (host.folders[path] ?? null) : "boxes") }
      : {}),
    hostUser: () => ({ shell: "/bin/sh", home: host.home }),
    // The guard's folder, its rules and the namespace's uid map in the host's run folder: `guardOn` writes them.
    netGuardPaths: {
      running: join(host.run, "net-guard"),
      rules: join(host.run, "net-guard.nft"),
      uidMap: join(host.run, "uid_map"),
    },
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
  const argv = started(host)!;
  // The login shell's PATH, for setup.sh's check alone: the daemon's stays the one programs are looked up on.
  assert.equal(argv.at(-2), "--cli-path");
  assert.ok(argv.at(-1)!.startsWith(`${cliFolderOf(host)}:`), argv.at(-1));
  assert.deepEqual(argv.slice(0, -2), [
    "--user",
    `--unit=${BOX_MODE_SETUP_UNIT}`,
    "--quiet",
    "--property=RuntimeDirectory=agentbox-box-mode-setup",
    "--property=RuntimeDirectoryMode=0700",
    "--property=RuntimeDirectoryPreserve=yes",
    `--setenv=PATH=${host.env.PATH}`,
    "--",
    "/bin/sh",
    join(host.plugin, "box-mode", "setup-from-app.sh"),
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
    "--provider",
    "claude",
    "--provider",
    "codex",
  ]);
  assert.doesNotMatch(started(host)!.join("\n"), /elsewhere/);
});

test("B191: the button notes the agreement to the image build before the setup starts, as its dialog says what is downloaded; a press that is refused notes none", async (t) => {
  const refused = readyHost();
  delete refused.env[BOX_MODE_ROOTS_VAR];
  const no = start(t, refused).h;
  rmSync(join(no.dir, "data", BUILD_CONSENT_FILE));
  assert.deepEqual(await press(no), { ok: false, reason: "unavailable" });
  assert.equal(existsSync(join(no.dir, "data", BUILD_CONSENT_FILE)), false);

  const host = readyHost();
  // The setup copies the data folder as soon as it runs: the stand-in ends well only when the note is there then.
  const { h } = start(t, host);
  const note = join(h.dir, "data", BUILD_CONSENT_FILE);
  rmSync(note);
  const stub = join(host.bin, "systemd-run");
  const check = `[ "$2" = --pipe ] || [ -f "${note}" ] || exit 1`;
  writeFileSync(stub, readFileSync(stub, "utf8").replace("\n", `\n${check}\n`));
  assert.deepEqual(await press(h), { ok: true });
});

test("seam 1: the button passes --provider claude and --provider codex, none of Paseo's other providers", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  h.providers.push(
    { provider: "claude", launchWrap: true },
    { provider: "opencode", launchWrap: true },
    { provider: "acp:my agent", launchWrap: true },
  );
  assert.equal((await boxModeLine(h))?.reason, "boxModeOff");
  assert.deepEqual(await press(h), { ok: true });
  const argv = started(host)!;
  assert.deepEqual(argv.slice(argv.indexOf("--provider"), -2), ["--provider", "claude", "--provider", "codex"]);
  assert.ok(!argv.includes("opencode") && !argv.includes("acp:my agent"));
});

test("seam 1: the button passes the daemon's preview base", async (t) => {
  const host = readyHost();
  host.env[PREVIEW_BASE_VAR] = "https://box.example";
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeOff");
  assert.deepEqual(await press(h), { ok: true });
  const argv = started(host)!;
  assert.deepEqual(argv.slice(argv.indexOf("--old-unit"), argv.indexOf("--cli-path")), [
    "--old-unit",
    "paseo.service",
    "--preview-base",
    "https://box.example",
    "--provider",
    "claude",
    "--provider",
    "codex",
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
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
  assert.equal(started(host), null);
});

test("B106: a file variable box mode cannot mount, or a refused preview base: the line names the variable, and the button starts nothing", async (t) => {
  const cases: [string, string, string][] = [
    ["AGENTBOX_BOX_CLAUDE_SETTINGS", "managed-settings.json", "boxModeOwnFileRefused"],
    [PREVIEW_BASE_VAR, "https://box.example:8080", "boxModePreviewBaseRefused"],
  ];
  for (const [variable, value, reason] of cases) {
    const host = readyHost();
    host.env[variable] = value;
    const { h } = start(t, host);
    assert.deepEqual(await boxModeLine(h), { check: "boxMode", light: "yellow", reason, closes: false, variable });
    assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
    assert.equal(started(host), null);
  }
});

test("seam 1: a kernel feature missing: the line is red and names it, and the button starts nothing", async (t) => {
  const host = readyHost();
  const { h } = start(t, host, { ...KERNEL_READY, landlock: false });
  assert.deepEqual(await boxModeLine(h), { check: "boxMode", light: "red", reason: "boxModeLandlock", closes: false });
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
  assert.equal(started(host), null);
});

test("seam 1: in box mode with its network guard on the line is green, and the button starts nothing", async (t) => {
  const host = readyHost();
  host.env[DATA_ROOTS_VAR] = "/srv/projects\n";
  host.env[BOX_HOMES_VAR] = "/srv/box-homes";
  host.env.BOX_MODE_FILES_VERSION = PLUGIN_VERSION;
  guardOn(host);
  const { h } = start(t, host);
  assert.deepEqual(await boxModeLine(h), { check: "boxMode", light: "green", reason: "boxModeOn", closes: false });
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
  assert.equal(started(host), null);
});

test("B171: in box mode the line says when the host's files are older than the plugin: by the starter's version, or without one; not when they are the same or newer, nor outside box mode", async (t) => {
  const line = async (version: string | undefined, boxMode = true) => {
    const host = readyHost();
    if (boxMode) Object.assign(host.env, { [DATA_ROOTS_VAR]: "/srv/projects\n", [BOX_HOMES_VAR]: "/srv/box-homes" });
    if (version !== undefined) host.env.BOX_MODE_FILES_VERSION = version;
    guardOn(host);
    return boxModeLine(start(t, host).h);
  };
  const on = { check: "boxMode", light: "green", reason: "boxModeOn", closes: false };
  const old = { check: "boxMode", light: "yellow", reason: "boxModeHostFilesOld", closes: false };
  assert.deepEqual(await line(PLUGIN_VERSION), on);
  assert.deepEqual(await line("999.0.0"), on);
  // The final release is newer than its prereleases.
  for (const version of ["0.0.1", `${PLUGIN_VERSION.split("-")[0]}-0`])
    assert.deepEqual(await line(version), old, version);
  // Set up before the starter passed it on, or a note that names no version.
  for (const version of [undefined, "", "latest"]) assert.deepEqual(await line(version), old, String(version));
  assert.equal((await line("0.0.1", false))?.reason, (await line(undefined, false))?.reason);
  assert.notEqual((await line("0.0.1", false))?.reason, old.reason);
});

test("seam 1: in box mode with the box homes as the only data root (no git roots) the line is green", async (t) => {
  const host = readyHost();
  host.env[DATA_ROOTS_VAR] = "";
  host.env[BOX_HOMES_VAR] = "/srv/box-homes";
  host.env.BOX_MODE_FILES_VERSION = PLUGIN_VERSION;
  guardOn(host);
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeOn");
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
});

test("B105: in box mode without its network guard the line is red, names it and closes starts: no guard folder, or no rules", async (t) => {
  const host = readyHost();
  host.env[DATA_ROOTS_VAR] = "/srv/projects\n";
  host.env[BOX_HOMES_VAR] = "/srv/box-homes";
  host.env.BOX_MODE_FILES_VERSION = PLUGIN_VERSION;
  const { h } = start(t, host);
  const red = { check: "boxMode", light: "red", reason: "boxModeNoNetGuard", closes: true };
  assert.deepEqual(await boxModeLine(h), red);
  guardOn(host);
  rmSync(join(host.run, "net-guard"), { recursive: true });
  assert.deepEqual(await boxModeLine(h), red, "rules without the unit's folder (the unit stopped)");
  guardOn(host);
  rmSync(join(host.run, "net-guard.nft"));
  assert.deepEqual(await boxModeLine(h), red, "the unit's folder without rules");
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
  assert.equal(started(host), null);
});

test("B105: in box mode with the guard on but its rule for another user than the one whose namespace the daemon runs in, the line is red", async (t) => {
  const host = readyHost();
  host.env[DATA_ROOTS_VAR] = "/srv/projects\n";
  host.env[BOX_HOMES_VAR] = "/srv/box-homes";
  host.env.BOX_MODE_FILES_VERSION = PLUGIN_VERSION;
  guardOn(host, 1001);
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeNoNetGuard");
});

test("B105: in box mode, when the guard's rules cannot be read, the line is red and closes starts, never green", async (t) => {
  const host = readyHost();
  host.env[DATA_ROOTS_VAR] = "/srv/projects\n";
  host.env[BOX_HOMES_VAR] = "/srv/box-homes";
  host.env.BOX_MODE_FILES_VERSION = PLUGIN_VERSION;
  guardOn(host);
  rmSync(join(host.run, "net-guard.nft"));
  mkdirSync(join(host.run, "net-guard.nft"));
  const { h } = start(t, host);
  assert.deepEqual(await boxModeLine(h), {
    check: "boxMode",
    light: "red",
    reason: "boxModeNetGuardUnknown",
    closes: true,
  });
});

test("seam 1: a unit in the daemon's cgroup whose main process is not the daemon or above it is not the daemon's: nothing starts", async (t) => {
  const host = readyHost();
  // As a daemon started from a shell inside another user service: that service's main process is someone else.
  writeFileSync(join(host.run, "main-pid"), "999999999\n");
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeNoUnit");
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
  assert.equal(started(host), null);
});

test("seam 1: while the setup runs the line says so and offers nothing; after it failed the button resets the unit and starts again", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  writeFileSync(join(host.run, "unit-state"), "active\n");
  assert.equal((await boxModeLine(h))?.reason, "boxModeSettingUp");
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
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

/**
 * Makes the program check (B26) refuse `program` alone: npm's link in a safe folder of the PATH, the program itself in a
 * folder the group can write (`~/.local/lib` of an installation under umask 002). Gives that folder.
 */
function refuseAlone(host: Host, program: string): string {
  const lib = tempDir("av-bm-lib-");
  renameSync(join(host.bin, program), join(lib, program));
  symlinkSync(join(lib, program), join(host.bin, program));
  chmodSync(lib, 0o775);
  return lib;
}

test("B153: paseo, systemd-run or systemctl refused alone: the line is red with the refusal's sentence, closes no start and offers nothing; the log names program, path and why, the line and the report no path", async (t) => {
  for (const program of ["paseo", "systemd-run", "systemctl"]) {
    const host = readyHost();
    const lib = refuseAlone(host, program);
    const { h, logs } = start(t, host);
    const lines = setupRpc.output.parse(await h.rpc(setupRpc.name, {})).lines;
    assert.deepEqual(
      lines.find((l) => l.check === "boxMode"),
      { check: "boxMode", light: "red", reason: "programRefused", closes: false },
      program,
    );
    const line = `box mode setup: ${program}: ${lib} is writable by group or others`;
    assert.equal(logs.filter((l) => l.includes(line)).length, 1, `${program}, once per read: ${logs.join(" | ")}`);
    assert.ok(!JSON.stringify(lines).includes(lib) && !setupReport(lines, "0.0.0").includes(lib), program);
    assert.deepEqual(await press(h), { ok: false, reason: "unavailable" }, program);
    assert.equal(started(host), null, program);
  }
});

test("B153: while the setup runs the line says so, also with paseo refused", async (t) => {
  const host = readyHost();
  refuseAlone(host, "paseo");
  writeFileSync(join(host.run, "unit-state"), "active\n");
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeSettingUp");
});

test("B153: paseo or systemd-run not on the PATH keeps its own sentence", async (t) => {
  for (const [program, reason] of [
    ["paseo", "boxModeNoPaseo"],
    ["systemd-run", "boxModeNoSystemdRun"],
  ] as const) {
    const host = readyHost();
    rmSync(join(host.bin, program));
    // Only the stand-ins' folder, with the one tool they run: the machine may have the program itself.
    symlinkSync("/usr/bin/cat", join(host.bin, "cat"));
    host.env.PATH = host.bin;
    const { h } = start(t, host);
    assert.equal((await boxModeLine(h))?.reason, reason);
  }
});

test("seam 1: Paseo's config naming no plugin folder with the setup: the line says so, and the button starts nothing", async (t) => {
  const host = readyHost();
  host.plugin = join(host.plugin, "missing");
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeNoPlugin");
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
});

test("BM44: folders that are not the boxes' user's start no setup, nor one that can't be told, and a config without a worktrees folder is said", async (t) => {
  for (const [path, owner, reason] of [
    ["/srv/projects", "yours", "boxModeFoldersYours"],
    ["/srv/box-homes", "missing", "boxModeFoldersYours"],
    ["/srv/projects", "link", "boxModeFoldersOthers"],
    ["/srv/box-homes", "others", "boxModeFoldersOthers"],
    ["/srv/box-homes", null, "boxModeFoldersUnknown"],
    ["/srv/box-homes", "boxes", "boxModeOff"],
  ] as const) {
    const host = readyHost();
    host.folders[path] = owner;
    const { h } = start(t, host);
    assert.equal((await boxModeLine(h))?.reason, reason, `${path} ${owner}`);
    assert.equal((await press(h)).ok, reason === "boxModeOff");
    assert.equal(started(host) !== null, reason === "boxModeOff");
    if (reason !== "boxModeOff") assert.equal(logins(host), 0, "the PATH is asked for only once the folders are right");
  }
  for (const root of [undefined, "~/worktrees", "worktrees"]) {
    const host = readyHost();
    worktreesAt(host.env.PASEO_HOME!, root);
    const { h } = start(t, host);
    // In box mode the daemon's HOME is Paseo's home, so a root below ~ would lie in it, which setup.sh refuses.
    assert.equal((await boxModeLine(h))?.reason, "boxModeNoWorktreesRoot", String(root));
    assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
  }
  // setup.sh takes neither the home nor Paseo's own folder behind a link: said before any folder is given away.
  const linked = readyHost();
  symlinkSync(linked.home, `${linked.home}-link`);
  linked.home = `${linked.home}-link`;
  assert.equal((await boxModeLine(start(t, linked).h))?.reason, "boxModeHomeLinked");
  const unread = readyHost();
  writeFileSync(join(unread.env.PASEO_HOME!, "config.json"), "{");
  assert.equal((await boxModeLine(start(t, unread).h))?.reason, "boxModeOff", "setup.sh says so itself");
});

test("BM44: what a folder is comes from the computer and the user's namespace, by the rule setup.sh takes a data root by", async (t) => {
  assert.deepEqual(
    ["1001:1001", "5:1001", "0:0", "0:1001", "1001:0", "65534:65534", "65534:0", "", "x:1"].map((owner) =>
      folderInNamespace(owner, "65534"),
    ),
    ["boxes", "boxes", "yours", "yours", "yours", "others", "others", null, null],
  );
  const host = readyHost();
  const at = (name: string) => join(dirname(host.home), name);
  mkdirSync(at("mine"));
  symlinkSync(at("mine"), at("linked"));
  writeFileSync(at("file"), "");
  // Folders of root, for whom the stand-in speaks as the namespace.
  host.env[BOX_MODE_ROOTS_VAR] = [at("mine"), at("linked"), at("file"), at("gone"), "/usr", "/etc"].join(":");
  host.env[BOX_MODE_BOX_HOMES_VAR] = at("mine");
  const states = async (podman: string) => {
    writeFileSync(join(host.bin, "podman"), `#!/bin/sh\n${podman}\n`, { mode: 0o755 });
    const { h } = start(t, host, KERNEL_READY, {}, false);
    const { place } = boxModePlaceRpc.output.parse(await h.rpc(boxModePlaceRpc.name, {}));
    return place!.states.map(({ state }) => state);
  };
  const here = ["yours", "link", "link", "missing"];
  const asked = '[ "$*" = "unshare stat -c %u:%g -- /usr /etc" ] || exit 1';
  assert.deepEqual(await states(`${asked}; echo 1001:1001; echo 65534:65534`), [...here, "boxes", "others"]);
  assert.deepEqual(await states(`${asked}; echo 1001:1001; exit 1`), [...here, null, null]);
});

test("BM44: the guide's folders and service come from the daemon's environment, Paseo's config and the daemon's unit, only as a command can name them, and nothing in box mode", async (t) => {
  const place = async (h: ReturnType<typeof createHarness>) =>
    boxModePlaceRpc.output.parse(await h.rpc(boxModePlaceRpc.name, {})).place;
  const host = readyHost();
  host.env[BOX_MODE_ROOTS_VAR] = "/srv/projects/:/srv/my code:/srv/$(id)";
  host.folders["/srv/projects"] = "yours";
  const { h } = start(t, host);
  const named = {
    unit: "paseo.service",
    home: host.home,
    paseoHome: host.env.PASEO_HOME,
    roots: ["/srv/projects"],
    boxHomes: "/srv/box-homes",
    worktrees: "/srv/projects/worktrees",
    states: [
      { path: "/srv/projects", state: "yours" },
      { path: "/srv/box-homes", state: "boxes" },
    ],
  };
  assert.deepEqual(await place(h), { ...named, left: { guard: false, service: false } });
  assert.equal(started(host), null, "it starts nothing");
  assert.equal(logins(host), 0);

  // What a finished `setup.sh off` leaves: the guard's program, the folders, the guide's file in the service.
  const lib = join(host.home, ".local", "lib", "paseo-box");
  mkdirSync(join(lib, "box-mode"), { recursive: true });
  writeFileSync(join(lib, "box-mode", "net-guard.sh"), "");
  const dropIns = join(host.home, ".config", "systemd", "user", "paseo.service.d");
  mkdirSync(dropIns, { recursive: true });
  writeFileSync(join(dropIns, "zz-agentbox-box-mode.conf"), "[Service]\n");
  assert.deepEqual((await place(h))?.left, { guard: true, service: true });
  // While a setup is noted the way back is `setup.sh off`, which needs all of it.
  mkdirSync(join(lib, "state"));
  writeFileSync(join(lib, "state", "setup.env"), "");
  assert.deepEqual((await place(h))?.left, { guard: false, service: false });

  // Outside a service, without any folder named, and with a config that can't be read.
  const bare = readyHost();
  rmSync(join(bare.run, "main-pid"));
  delete bare.env[BOX_MODE_ROOTS_VAR];
  delete bare.env[BOX_MODE_BOX_HOMES_VAR];
  writeFileSync(join(bare.env.PASEO_HOME!, "config.json"), "{");
  assert.deepEqual(await place(start(t, bare).h), {
    unit: null,
    home: bare.home,
    paseoHome: bare.env.PASEO_HOME,
    roots: [],
    boxHomes: null,
    worktrees: null,
    states: [],
    left: { guard: false, service: false },
  });

  const boxMode = readyHost();
  Object.assign(boxMode.env, { [BOX_HOMES_VAR]: "/srv/box-homes", [DATA_ROOTS_VAR]: "/srv/projects" });
  assert.equal(await place(start(t, boxMode).h), null);
});

test("the seccomp filter is tried from the plugin's folder as setup.sh tries it, and not at all while the folder is not known", async () => {
  const host = readyHost();
  const noted = join(host.run, "setpriv");
  writeFileSync(
    join(host.bin, "setpriv"),
    `#!/bin/sh\necho "$*" >> "${noted}"\n[ "$1" != --no-new-privs ] || [ ! -f "${join(host.run, "no-seccomp")}" ]\n`,
    { mode: 0o755 },
  );
  const setup = new BoxModeSetup({
    daemonEnv: host.env,
    profile: hostProfile(host.env),
    command: new BoxCommand({ daemonEnv: host.env, profile: hostProfile(host.env), lifetime: new Lifetime() }),
    consent: { give: async () => undefined },
    log: () => undefined,
    cgroup: async () => V2,
    folder: async () => "others",
    hostUser: () => ({ shell: "/bin/sh", home: host.home }),
  });
  const seccomp = async (path: string) => {
    const paseo = { config: { get: async () => ({ config: { plugins: { [PLUGIN_ID]: { path } } } }) } };
    const facts = await setup.facts(paseo as unknown as Parameters<BoxModeSetup["facts"]>[0], () => false);
    return facts.on ? undefined : facts.kernel.seccomp;
  };
  assert.equal(await seccomp(host.plugin), true);
  const machine = process.arch === "arm64" ? "aarch64" : "x86_64";
  const filter = join(host.plugin, "box-mode", `git-seccomp.${machine}.bpf`);
  assert.ok(readFileSync(noted, "utf8").includes(`--no-new-privs --seccomp-filter ${filter} true\n`));
  writeFileSync(join(host.run, "no-seccomp"), "");
  assert.equal(await seccomp(host.plugin), false);
  rmSync(noted);
  assert.equal(await seccomp(join(host.plugin, "missing")), null);
  assert.doesNotMatch(readFileSync(noted, "utf8"), /seccomp/);
});

test("B111: a data root or box homes' folder a box cannot mount is missing as such, never in the plan", () => {
  for (const roots of ["/srv/a,b", "/srv/../x", "/srv/a:/", "/srv/my code", "/srv/a$b"]) {
    assert.deepEqual(setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [BOX_MODE_ROOTS_VAR]: roots } })), {
      ok: false,
      missing: "roots",
    });
  }
  for (const boxHomes of ["/srv/a,b", "/srv/../x", "/"]) {
    assert.deepEqual(setupPlan(planFacts({ daemonEnv: { ...FULL_ENV, [BOX_MODE_BOX_HOMES_VAR]: boxHomes } })), {
      ok: false,
      missing: "boxHomes",
    });
  }
});

test("B175: only the CLI wrapper's folder is missing from the login shell's PATH: no button, the profile the line goes into, and a press starts nothing", async (t) => {
  const host = readyHost();
  writeFileSync(join(host.home, ".profile"), "# nothing\n");
  // In the daemon's PATH alone it does not count: the terminal's paseo is the login shell's.
  host.env.PATH = `${cliFolderOf(host)}:${host.env.PATH}`;
  const { h } = start(t, host);
  const line = await boxModeLine(h);
  assert.deepEqual(line, {
    check: "boxMode",
    light: "yellow",
    reason: "boxModeNoCliPath",
    closes: false,
    profile: ".profile",
  });
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
  assert.equal(started(host), null);

  // The command the app copies, run as the user would: the next read offers the setup.
  execFileSync("/bin/sh", ["-c", cliPathCommand(".profile")], { env: { HOME: host.home, PATH: "/usr/bin:/bin" } });
  assert.equal((await boxModeLine(h))?.reason, "boxModeOff");
  assert.deepEqual(await press(h), { ok: true });
  assert.equal(logins(host), 4, "a login shell at each read and each press");
});

test("B175: a start file that is a link into a data folder, or that the group may write, starts no login shell; the log says why once a read, and the daemon's PATH counts", async (t) => {
  for (const [change, why] of [
    [
      (host: Host, data: string) => {
        renameSync(join(host.home, ".profile"), join(data, "profile"));
        symlinkSync(join(data, "profile"), join(host.home, ".profile"));
      },
      "is a folder boxes write",
    ],
    [(host: Host) => chmodSync(join(host.home, ".profile"), 0o664), "is writable by group or others"],
  ] as const) {
    const host = readyHost();
    const data = tempDir("av-bm-data-");
    host.env[BOX_MODE_ROOTS_VAR] = data;
    change(host, data);
    const { h, logs } = start(t, host);
    assert.equal((await boxModeLine(h))?.reason, "boxModeNoCliPathUnit");
    assert.equal(
      logs.filter((l) => l.includes("the login shell's PATH could not be read") && l.includes(why)).length,
      1,
    );
    assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
    assert.equal(logins(host), 0);
  }
  const host = readyHost();
  host.env.PATH = `${cliFolderOf(host)}:${host.env.PATH}`;
  chmodSync(join(host.home, ".profile"), 0o664);
  const { h } = start(t, host);
  assert.equal((await boxModeLine(h))?.reason, "boxModeOff");
  assert.deepEqual(await press(h), { ok: true });
  assert.ok(!started(host)!.includes("--cli-path"), "setup.sh judges its own PATH, the daemon's, then");
});

test("B175: no login shell in box mode, nor while anything else is missing", async (t) => {
  const boxMode = readyHost();
  Object.assign(boxMode.env, { [BOX_HOMES_VAR]: "/srv/box-homes", [DATA_ROOTS_VAR]: "/srv/projects" });
  boxMode.env.BOX_MODE_FILES_VERSION = PLUGIN_VERSION;
  guardOn(boxMode);
  assert.equal((await boxModeLine(start(t, boxMode).h))?.reason, "boxModeOn");
  assert.equal(logins(boxMode), 0);
  const kernel = readyHost();
  assert.equal(
    (await boxModeLine(start(t, kernel, { ...KERNEL_READY, landlock: false }).h))?.reason,
    "boxModeLandlock",
  );
  assert.equal(logins(kernel), 0);
});

test("B175: no start of an agent starts a login shell", async (t) => {
  const host = readyHost();
  // Only the stand-ins' folder: without Podman, which the machine may have, the setup is not complete for a start. One
  // that goes through: test/launch-wrap.test.ts.
  symlinkSync("/usr/bin/cat", join(host.bin, "cat"));
  host.env.PATH = host.bin;
  const { h } = start(t, host);
  await assert.rejects(h.runHook("agent.open.before", { request: openRequest() }), /setup is not complete/);
  assert.equal(logins(host), 0);
  assert.equal((await boxModeLine(h))?.reason, "boxModeOff");
  assert.equal(logins(host), 1);
});

test("B175: why the last setup ended is said with the setup's own words, which the report leaves out; the next press takes it away", async (t) => {
  const host = readyHost();
  const { h } = start(t, host);
  setupEnded(host, "refused\nBox mode setup: no room in /home/u; nothing was changed.\n");
  const line = await boxModeLine(h);
  assert.equal(line?.reason, "boxModeSetupRefused");
  assert.equal(line.said, "Box mode setup: no room in /home/u; nothing was changed.");
  assert.doesNotMatch(setupReport([line], "1.0.0"), /home/);
  assert.deepEqual(await press(h), { ok: true });
  assert.ok(!existsSync(join(host.run, "agentbox-box-mode-setup", "result")));
  setupEnded(host, "back\nstart box mode\n");
  assert.equal((await boxModeLine(h))?.reason, "boxModeSetupPutBack");
  mkdirSync(join(host.home, ".local", "lib", "paseo-box", "state"), { recursive: true });
  writeFileSync(join(host.home, ".local", "lib", "paseo-box", "state", "setup.env"), "");
  assert.equal((await boxModeLine(h))?.reason, "boxModeSetUpAlready");
  // A note that the setup stopped before its end, without its files yet: the next one begins anew.
  writeFileSync(join(host.home, ".local", "lib", "paseo-box", "state", "halfway"), "");
  assert.equal((await boxModeLine(h))?.reason, "boxModeSetupPutBack");
  mkdirSync(join(host.home, ".local", "lib", "paseo-box", "box-mode"));
  writeFileSync(join(host.home, ".local", "lib", "paseo-box", "box-mode", "setup.sh"), "");
  setupEnded(host, "left\nstart box mode\n");
  assert.equal((await boxModeLine(h))?.reason, "boxModeSetupStuck");
  assert.deepEqual(await press(h), { ok: false, reason: "unavailable" });
});

test("B175: what the setup said is one line of at most 400 plain characters; an unknown kind is nothing", () => {
  assert.deepEqual(setupEnd("refused\na\tb\u001b[31m\u202ec\n"), { kind: "refused", said: "a b [31m c" });
  assert.equal(setupEnd(`refused\n${"x".repeat(399)}\u{1f600}\n`)?.said, "x".repeat(399));
  assert.deepEqual(setupEnd("back\n"), { kind: "back", said: null });
  assert.equal(setupEnd("done\nx\n"), null);
  assert.equal(setupEnd(""), null);
});

test("B175: the PATH stands between the two marks, whatever the profile prints around them", () => {
  assert.equal(pathBetween("hello M\n/a:/b c\nM\nbye", "M"), "/a:/b c");
  for (const output of ["", "M\nM\n", "M\n/a\n", "M\n/a\u0007\nM\n", "M\n/a\n/b\nM\n", "M\n/a\nM\nM\n"])
    assert.equal(pathBetween(output, "M"), null, JSON.stringify(output));
});

test("B175: the button's four runs in a row end before the app is told that the setup did not start", () => {
  // The reads, the login shell, reset-failed and systemd-run.
  assert.ok(BOX_MODE_RUN_MS + LOGIN_RUN_MS + BOX_MODE_RUN_MS + BOX_MODE_RUN_MS < SETUP_READ_MS);
});

test("B175: a dollar sign in the login shell's PATH is doubled for systemd", () => {
  const plan = setupPlan(planFacts({ cliPath: "/a$b:/c" }));
  assert.ok(plan.ok);
  assert.deepEqual(plan.argv.slice(-2), ["--cli-path", "/a$$b:/c"]);
});
