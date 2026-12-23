// box-mode/setup.sh, box mode's setup: its checks before anything changes, its steps, `on` and `off` run twice, and a
// failed start that puts everything back. Run with stand-ins for podman, systemctl and setpriv first in PATH and a
// stand-in for the kernel's files (BOX_MODE_SYS_ROOT), so it runs on any machine. The test user owns the data roots
// here, so the stand-in setpriv does not run a check as the boxes' user: it passes, or fails on the path
// STANDIN_BOX_FAILS names. What the boxes' user may read and write is checked for real in test/box-mode/setup.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CREATE_MISSING, CREATING_FILE } from "../server/box-lock";
import { defaultDataDir } from "../server/data-dir";
import { BOX_LABEL } from "../server/podman-boxes";
import { NEUTRAL_START_FILE, neutralStartFiles, OWN_STARTER_FILE } from "../server/own-starter";
import { PATCHED_FILES, paseoInstall } from "./box-mode-install";
import { installDir } from "./install-dir";

const ROOT = join(import.meta.dirname, "..");
const SETUP = join(ROOT, "box-mode", "setup.sh");
const REFUSED = 78;
const OLD_UNIT = "paseo-old.service";

interface Machine {
  dir: string;
  user: string;
  paseoHome: string;
  projects: string;
  boxHomes: string;
  paseo: string;
  server: string;
  env: NodeJS.ProcessEnv;
  /** Every call of the stand-ins, one line each: `podman ...`, `systemctl ...`. */
  calls(): string[];
}

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A stand-in host with a Paseo install of the user's (not patched), its daemon run by OLD_UNIT. */
function machine(): Machine {
  const dir = installDir("pn06-setup-");
  const user = join(dir, "user");
  const standIns = join(dir, "stand-ins");
  const sys = join(dir, "sys");
  for (const folder of [user, standIns, join(sys, "sys/kernel/security"), join(sys, "proc/sys/user")]) {
    mkdirSync(folder, { recursive: true });
  }
  chmodSync(user, 0o755);
  writeFileSync(join(sys, "sys/kernel/security/lsm"), "lockdown,capability,landlock\n");
  writeFileSync(join(sys, "proc/sys/user/max_user_namespaces"), "63000\n");
  const log = join(dir, "calls.log");
  executable(
    join(standIns, "podman"),
    `#!/bin/sh
printf 'podman %s\\n' "$*" >> '${log}'
case "$1" in
  ps)
    [ ! -e '${join(dir, "ps-fails")}' ] || exit 125
    case " $* " in *' -a '*) cat '${join(dir, "boxes-there")}' 2>/dev/null; exit 0 ;; esac
    [ ! -e '${join(dir, "boxes-running")}' ] || cat '${join(dir, "boxes-running")}'; exit 0 ;;
  rm)
    [ ! -e '${join(dir, "rm-fails")}' ] || exit 125
    shift 3
    for id; do sed -i "/^$id /d" '${join(dir, "boxes-there")}'; done
    exit 0 ;;
  stop) [ ! -e '${join(dir, "stop-fails")}' ]; exit ;;
  unshare) shift ;;
  *) exit 99 ;;
esac
case "$1 $2 $3" in
  'stat -c %u:%g') echo 1001:1001; exit 0 ;;
esac
case "$1" in
  chown) [ ! -e '${join(dir, "on-chown")}' ] || sh '${join(dir, "on-chown")}'; exit 0 ;;
esac
[ "$1 $3" != 'find -mindepth' ] || [ ! -e '${join(dir, "find-fails")}' ] || exit 1
# A file of a user the namespace does not know: the test user's own count as such while the test says so.
[ "$*" != 'cat /proc/sys/kernel/overflowuid' ] || [ ! -e '${join(dir, "owner-unknown")}' ] || { id -u; exit 0; }
# The homes of boxes (closedBoxHome) are open to the namespace's root only: open while its program runs.
if [ -e '${join(dir, "closed-homes")}' ]; then
  homes() { find '${user}' -path '*/boxes/*/home' -prune -exec chmod "$1" {} +; }
  homes 700
  code=0
  "$@" || code=$?
  homes 000
  exit "$code"
fi
exec "$@"
`,
  );
  executable(
    join(standIns, "systemctl"),
    `#!/bin/sh
printf 'systemctl %s\\n' "$*" >> '${log}'
[ "$*" = 'is-active --quiet paseo-box-net-guard.service' ] && { [ ! -e '${join(dir, "net-guard-off")}' ]; exit; }
case "$2" in
  cat) [ "$3" = '${OLD_UNIT}' ] ;;
  is-enabled) [ ! -e '${join(dir, "old-not-enabled")}' ] ;;
  show) [ "$3 $4" != '${OLD_UNIT} --property=ControlGroup' ] || [ ! -e '${join(dir, "old-cgroup")}' ] || cat '${join(dir, "old-cgroup")}' ;;
  is-active) [ ! -e '${join(dir, "daemon-fails")}' ] ;;
  enable) case "$*" in *'${OLD_UNIT}'*) [ ! -e '${join(dir, "old-fails")}' ] ;; esac ;;
  *) exit 0 ;;
esac
`,
  );
  executable(
    join(standIns, "setpriv"),
    `#!/bin/sh
case "$1" in
  --version) echo "setpriv from util-linux 2.41.5"; exit 0 ;;
  --landlock-access) exit 0 ;;
esac
# A check as the boxes' user: passes, unless the test names the path it fails on.
if [ -n "\${STANDIN_BOX_FAILS:-}" ]; then echo "$STANDIN_BOX_FAILS"; exit 1; fi
exit 0
`,
  );
  // node behind a script of its own in the stand-ins' folder: the real one may lie below a folder others may write
  // (/opt on GitHub's runners), which setup refuses.
  executable(join(standIns, "node"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
  const prefix = join(user, ".npm-global");
  const paseo = paseoInstall(prefix, false);
  mkdirSync(join(prefix, "bin"));
  symlinkSync(paseo, join(prefix, "bin", "paseo"));
  const paseoHome = join(user, ".paseo");
  mkdirSync(join(paseoHome, "plugin-settings", "agentbox"), { recursive: true });
  const data = join(dir, "data");
  writeFileSync(
    join(paseoHome, "config.json"),
    JSON.stringify({ version: 1, daemon: { listen: "127.0.0.1:1" }, worktrees: { root: join(data, "worktrees") } }),
  );
  const projects = join(data, "projects");
  const boxHomes = join(data, "box-homes");
  mkdirSync(projects, { recursive: true });
  mkdirSync(boxHomes);
  const env = {
    HOME: user,
    PATH: `${join(user, ".local", "bin")}:${join(prefix, "bin")}:${standIns}:${dirname(process.execPath)}:/usr/bin:/bin`,
    BOX_MODE_SYS_ROOT: sys,
    BOX_MODE_SETUP_WAIT: "0",
  };
  return {
    dir,
    user,
    paseoHome,
    projects,
    boxHomes,
    paseo: join(prefix, "bin", "paseo"),
    server: join(prefix, "lib", "node_modules", "@getpaseo", "server"),
    env,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1) : []),
  };
}

function onArgs(m: Machine): string[] {
  return [
    "on",
    "--home",
    m.paseoHome,
    "--root",
    m.projects,
    "--root",
    m.boxHomes,
    "--box-homes",
    m.boxHomes,
    "--paseo",
    m.paseo,
    "--old-unit",
    OLD_UNIT,
  ];
}

function setup(m: Machine, args: string[], env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(SETUP, args, { encoding: "utf8", env: { ...m.env, ...env }, timeout: 60_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/**
 * A copy of the plugin's files setup.sh reads at `to`: box-mode/, and server/ and shared/ (the program check and the
 * preview base's rule it copies into LIB, the own starter's module neutral-start.sh builds with what it imports).
 */
function copyPlugin(to: string): string {
  for (const folder of ["box-mode", "server", "shared"])
    cpSync(join(ROOT, folder), join(to, folder), { recursive: true });
  return to;
}

/** A copy of the plugin in `m`'s folder, to run setup.sh from. */
const pluginCopy = (m: Machine): string => copyPlugin(join(m.dir, "plugin"));

/**
 * The home of a built-in box made outside box mode, in `parent` (PASEO_HOME by default), with a login in it: closed to
 * the host user, as one of the boxes' user's, and open only to what the stand-in podman runs with `unshare`.
 */
function closedBoxHome(m: Machine, parent = m.paseoHome): string {
  const home = join(parent, "plugin-data", "agentbox", "boxes", "shop", "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "login.json"), "the box's login\n");
  chmodSync(home, 0o000);
  writeFileSync(join(m.dir, "closed-homes"), "");
  return home;
}

/** What `closedBoxHome` wrote into `home`, read as the namespace's root would. */
function loginIn(home: string): string {
  chmodSync(home, 0o700);
  const text = readFileSync(join(home, "login.json"), "utf8");
  chmodSync(home, 0o000);
  return text;
}

const unitsDir = (m: Machine) => join(m.user, ".config", "systemd", "user");
const allocator = (m: Machine) => readFileSync(join(m.server, "dist", "server", PATCHED_FILES[0]!), "utf8");
const patchedTexts = (m: Machine) =>
  PATCHED_FILES.map((file) => readFileSync(join(m.server, "dist", "server", file), "utf8"));
const config = (m: Machine) => readFileSync(join(m.paseoHome, "config.json"), "utf8");

test("B105: setup on ends with the one root step left, the network guard, while its unit is not active", () => {
  const m = machine();
  writeFileSync(join(m.dir, "net-guard-off"), "");
  const r = setup(m, onArgs(m));
  assert.equal(r.status, 0, r.stderr);
  const lib = join(m.user, ".local", "lib", "paseo-box");
  const user = spawnSync("id", ["-un"], { encoding: "utf8" }).stdout.trim();
  assert.match(
    r.stdout,
    new RegExp(
      `^Box mode is on: .*\\nIts network guard is off, so a box can reach the daemon over an address of the host: run sudo ${lib}/box-mode/net-guard\\.sh on --user ${user} \\(docs/setup\\.md, "Box mode: the network guard"\\)\\.$`,
      "m",
    ),
  );
});

test("setup: on checks, copies, patches, writes the units, stops the old unit, hands PASEO_HOME over and starts box mode, in that order", () => {
  const m = machine();
  // What lies in the plugin's data folder when PASEO_HOME is handed to the boxes' user, before the daemon starts.
  const atChown = join(m.dir, "data-at-chown");
  const data = defaultDataDir({ PASEO_HOME: m.paseoHome });
  writeFileSync(join(m.dir, "on-chown"), `ls -A '${data}' > '${atChown}'\n`);
  const r = setup(m, onArgs(m));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Box mode is on: the daemon runs as paseo-box-daemon\.service; /m);
  // The network guard runs (the stand-in says so): the setup asks nothing more of root.
  assert.doesNotMatch(r.stdout, /net-guard\.sh/);
  const lib = join(m.user, ".local", "lib", "paseo-box");
  // The copies and the CLI link.
  for (const file of [
    "paseo-daemon.sh",
    "paseo-daemon-ns.sh",
    "checks.sh",
    "paseo-cli.sh",
    "paseo-cli-ns.sh",
    "bin/git",
    "no-host-start",
  ]) {
    assert.ok(existsSync(join(lib, "box-mode", file)), file);
  }
  assert.equal(statSync(join(lib, "box-mode", "no-host-start")).mode & 0o777, 0o755, "the guard runs for the daemon");
  assert.ok(existsSync(join(lib, "server", "program-check.ts")));
  // The rule the starter checks --preview-base with (B91), laid out as in the plugin beside box-mode/.
  assert.equal(
    readFileSync(join(lib, "shared", "preview-base.ts"), "utf8"),
    readFileSync(join(ROOT, "shared", "preview-base.ts"), "utf8"),
  );
  // Paseo's config reader (B108), which the starter's check runs from LIB's copy: there beside box-mode/, and the check
  // answers from it.
  assert.equal(
    readFileSync(join(lib, "shared", "paseo-config.mjs"), "utf8"),
    readFileSync(join(ROOT, "shared", "paseo-config.mjs"), "utf8"),
  );
  const guard = join(lib, "box-mode", "no-host-start");
  const tools = spawnSync(
    process.execPath,
    [join(lib, "box-mode", "paseo-tools.mjs"), join(m.paseoHome, "config.json"), guard],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(tools.status, 0, tools.stderr);
  assert.equal(readlinkSync(join(m.user, ".local", "bin", "paseo")), join(lib, "box-mode", "paseo-cli.sh"));
  assert.match(allocator(m), /BOX-MODE PATCH/);
  // The daemon's unit names the starter's arguments, and no other way into the box: the plugin's own starter wraps
  // every start. Its settings, without its comments.
  const unit = readFileSync(join(unitsDir(m), "paseo-box-daemon.service"), "utf8")
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n");
  assert.match(
    unit,
    new RegExp(
      `^ExecStart=${lib}/box-mode/paseo-daemon\\.sh --home ${m.paseoHome} --root ${m.projects} --root ${m.boxHomes} --box-homes ${m.boxHomes} --paseo ${m.paseo} --podman-socket ${m.user}/\\.local/share/paseo-box/podman\\.sock --update-socket ${m.user}/\\.local/share/paseo-box/update\\.sock --worker-copies ${lib}/terminal-worker$`,
      "m",
    ),
  );
  assert.doesNotMatch(unit, /@[A-Z]+@/);
  for (const name of [
    "paseo-box-podman.socket",
    "paseo-box-podman.service",
    "paseo-box-updater.socket",
    "paseo-box-updater.service",
  ]) {
    assert.doesNotMatch(readFileSync(join(unitsDir(m), name), "utf8"), /@[A-Z]+@/, name);
  }
  // B154: a restart of the Podman service leaves pasta, the boxes' network, running.
  assert.match(
    readFileSync(join(unitsDir(m), "paseo-box-podman.service"), "utf8"),
    /^\[Service\]\n(?:.+\n)*KillMode=process$/m,
  );
  const providers = JSON.parse(config(m)).agents.providers;
  for (const id of ["claude", "codex"]) {
    // The guard from the copy in LIB before Paseo's default command: a start without the plugin's hook runs nothing.
    assert.deepEqual(providers[id].command, [join(lib, "box-mode", "no-host-start"), id], id);
    assert.equal(providers[id].paseoTools.enabled, false, id);
  }
  // The own starter and the neutral start file, as the plugin writes them in box mode, with the daemon's node and the
  // podman its PATH finds (here the stand-ins): box mode's guard finds the file at the daemon's first start (B107).
  assert.equal(readFileSync(atChown, "utf8"), `${NEUTRAL_START_FILE}\n${OWN_STARTER_FILE}\n`);
  const standIns = join(m.dir, "stand-ins");
  for (const file of neutralStartFiles({
    home: m.paseoHome,
    node: join(standIns, "node"),
    podman: join(standIns, "podman"),
  })) {
    assert.equal(readFileSync(file.path, "utf8"), file.content, file.path);
    assert.equal(statSync(file.path).mode & 0o777, 0o600, file.path);
  }
  // The order of what changes the running host.
  const calls = m.calls().filter((call) => /systemctl --user (stop|disable|enable)|podman unshare chown/.test(call));
  assert.deepEqual(calls, [
    `systemctl --user stop ${OLD_UNIT}`,
    `systemctl --user disable ${OLD_UNIT}`,
    `podman unshare chown -R -h 1001:1001 ${m.paseoHome}`,
    "systemctl --user enable --now paseo-box-podman.socket paseo-box-updater.socket paseo-box-daemon.service",
  ]);
});

test("setup: on twice changes nothing the second time; off puts everything back, and off twice changes nothing", () => {
  const m = machine();
  const before = { config: config(m), patched: patchedTexts(m) };
  assert.equal(setup(m, onArgs(m)).status, 0);
  const afterOn = { config: config(m), calls: m.calls().length };
  const again = setup(m, onArgs(m));
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^Box mode is set up already \(.*\); nothing was changed\.$/m);
  assert.equal(config(m), afterOn.config);
  assert.equal(m.calls().length, afterOn.calls);

  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stdout, new RegExp(`^Box mode is off; the daemon runs as ${OLD_UNIT} again\\.$`, "m"));
  assert.equal(config(m), before.config);
  assert.deepEqual(patchedTexts(m), before.patched);
  assert.equal(existsSync(join(m.user, ".local", "bin", "paseo")), false);
  assert.equal(existsSync(join(unitsDir(m), "paseo-box-daemon.service")), false);
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box", "box-mode")), false);
  const tail = m.calls().slice(afterOn.calls);
  assert.ok(tail.includes(`podman unshare chown -R -h 0:0 ${m.paseoHome}`), tail.join("\n"));
  assert.deepEqual(tail.slice(-2), [`systemctl --user enable ${OLD_UNIT}`, `systemctl --user start ${OLD_UNIT}`]);

  const offAgain = setup(m, ["off"]);
  assert.equal(offAgain.status, 0, offAgain.stderr);
  assert.match(offAgain.stdout, /^Box mode is not set up by this setup \(.*\); nothing was changed\.$/m);
});

test("setup: on with --preview-base writes it into the starter's arguments in the unit", () => {
  const m = machine();
  const r = setup(m, [...onArgs(m), "--preview-base", "https://box.example"]);
  assert.equal(r.status, 0, r.stderr);
  const unit = readFileSync(join(unitsDir(m), "paseo-box-daemon.service"), "utf8");
  assert.match(unit, /^ExecStart=\S+\/paseo-daemon\.sh --home .* --preview-base https:\/\/box\.example( |$)/m);
});

/**
 * A plugin copy whose daemon PATH (checks.sh, `box_daemon_path`) ends in the folder `system` of `m` in place of the
 * host's fixed folders, so the test holds whatever the runner keeps in /usr/bin; podman moved out of the folder of
 * node into one on the host user's PATH only. `withPodman` puts a podman into `system`.
 */
function podmanOffDaemonPath(m: Machine, withPodman: boolean): { setup: string; hostPodman: string; system: string } {
  const plugin = pluginCopy(m);
  const checks = join(plugin, "box-mode", "checks.sh");
  const system = join(m.dir, "system");
  mkdirSync(system);
  const text = readFileSync(checks, "utf8");
  const fixed = text.replace(':/usr/bin:/bin"', `:${system}"`);
  assert.notEqual(fixed, text, "checks.sh names the daemon's fixed folders as :/usr/bin:/bin");
  writeFileSync(checks, fixed);
  const standIns = join(m.dir, "stand-ins");
  const elsewhere = join(m.dir, "elsewhere");
  mkdirSync(elsewhere);
  const hostPodman = join(elsewhere, "podman");
  cpSync(join(standIns, "podman"), hostPodman);
  if (withPodman) cpSync(join(standIns, "podman"), join(system, "podman"));
  rmSync(join(standIns, "podman"));
  m.env.PATH = `${elsewhere}:${m.env.PATH}`;
  return { setup: join(plugin, "box-mode", "setup.sh"), hostPodman, system };
}

test("setup B94: on refuses with its sentence, nothing changed, when the daemon's PATH holds no podman", () => {
  const m = machine();
  const { setup: script, hostPodman, system } = podmanOffDaemonPath(m, false);
  const before = { config: config(m), allocator: allocator(m) };
  const r = spawnSync(script, onArgs(m), { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.equal(r.status, REFUSED, r.stdout + r.stderr);
  const daemonPath = `${join(m.user, ".local", "lib", "paseo-box", "box-mode", "bin")}:${join(m.dir, "stand-ins")}:${dirname(m.paseo)}:${system}`;
  assert.ok(
    r.stderr.includes(
      `Box mode setup: podman is not on the PATH the daemon gets in box mode (${daemonPath}), only at ${hostPodman}, and the setup checklist would refuse every start; put podman into one of those folders; nothing was changed.\n`,
    ),
    r.stderr,
  );
  assert.equal(config(m), before.config);
  assert.equal(allocator(m), before.allocator);
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box")), false);
});

test("setup B94: on looks for podman on the PATH of the node the daemon finds, also when node is a link to a file of another name", () => {
  const m = machine();
  const { setup: script, hostPodman } = podmanOffDaemonPath(m, false);
  // node a link to node-22: the unit's PATH starts with node-22's folder, which holds no `node`, so the daemon finds
  // the link beside podman, and that folder goes on the daemon's PATH.
  const optNode = join(m.dir, "opt-node");
  mkdirSync(optNode);
  cpSync(join(m.dir, "stand-ins", "node"), join(optNode, "node-22"));
  rmSync(join(m.dir, "stand-ins", "node"));
  symlinkSync(join(optNode, "node-22"), join(dirname(hostPodman), "node"));
  const r = spawnSync(script, onArgs(m), { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
});

test("setup B94: on checks as the boxes' user the podman the daemon finds, not the host user's", () => {
  const m = machine();
  const { setup: script, hostPodman, system } = podmanOffDaemonPath(m, true);
  const r = spawnSync(script, onArgs(m), { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const readCheck = m.calls().find((call) => call.startsWith("podman unshare setpriv") && call.includes("exports.js"));
  assert.ok(readCheck, m.calls().join("\n"));
  assert.ok(readCheck.endsWith(` ${join(system, "podman")}`), readCheck);
  assert.ok(!readCheck.includes(hostPodman), readCheck);
});

test("setup B157: on takes a PASEO_HOME with the home of a box made outside box mode, also with a rest of an earlier copy, and off puts it back", () => {
  const m = machine();
  const home = closedBoxHome(m);
  const state = join(m.user, ".local", "lib", "paseo-box", "state");
  closedBoxHome(m, join(state, "home.new"));
  const on = setup(m, onArgs(m));
  assert.equal(on.status, 0, on.stderr);
  assert.equal(existsSync(join(state, "home.new")), false);
  assert.equal(loginIn(join(state, "home", home.slice(m.paseoHome.length + 1))), "the box's login\n");
  // The copy keeps the owners only as the namespace's root makes it, and goes back over a file system's border so too.
  for (const call of [
    `podman unshare cp -a -- ${m.paseoHome} ${state}/home.new`,
    `podman unshare rm -rf -- ${state}/home.new`,
  ])
    assert.ok(m.calls().includes(call), m.calls().join("\n"));
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.ok(m.calls().includes(`podman unshare mv -T -- ${state}/home ${m.paseoHome}`), m.calls().join("\n"));
  assert.equal(loginIn(home), "the box's login\n");
  assert.equal(existsSync(state), false);
});

test("setup B157: on that fails before it copied PASEO_HOME changes no owner in it, so the boxes keep their homes", () => {
  const m = machine();
  const home = closedBoxHome(m);
  const bin = join(m.dir, "stand-ins", "cp");
  // A copy that stops halfway, as on a full disk.
  executable(bin, `#!/bin/sh\n/bin/cp "$@"\n[ "$1" != -a ]\n`);
  const r = setup(m, onArgs(m));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Box mode setup failed at: copy PASEO_HOME into /m);
  assert.match(r.stderr, /^Box mode setup: everything is back; /m);
  assert.deepEqual(
    m.calls().filter((call) => call.includes("chown")),
    [],
  );
  assert.equal(loginIn(home), "the box's login\n");
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box", "state")), false);
});

test("setup B157: a rest of the copy that does not go away keeps the old daemon from nothing: Paseo is back and the old unit runs", () => {
  const m = machine();
  const before = patchedTexts(m);
  const standIns = join(m.dir, "stand-ins");
  executable(join(standIns, "cp"), `#!/bin/sh\n/bin/cp "$@"\n[ "$1" != -a ]\n`);
  // Fails on the rest once it is there, not on the look for one before the copy.
  executable(
    join(standIns, "rm"),
    `#!/bin/sh\ncase "$*" in */home.new) [ ! -e "$3" ] || exit 1 ;; esac\nexec /bin/rm "$@"\n`,
  );
  const r = setup(m, onArgs(m));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Box mode setup: putting it back failed too; run setup\.sh off\.$/m);
  assert.ok(m.calls().includes(`systemctl --user start ${OLD_UNIT}`), m.calls().join("\n"));
  assert.deepEqual(patchedTexts(m), before);
});

test("setup B157: a file that goes away while PASEO_HOME is measured, as in the home of a running box, does not refuse on", () => {
  const m = machine();
  executable(join(m.dir, "stand-ins", "du"), `#!/bin/sh\n/usr/bin/du "$@"\nexit 1\n`);
  const r = setup(m, onArgs(m));
  assert.equal(r.status, 0, r.stderr);
});

test("setup B157: on and off stop the running boxes before PASEO_HOME is copied or moved, as each holds the folder it started with", () => {
  const m = machine();
  writeFileSync(join(m.dir, "boxes-running"), "aaa111\nbbb222\n");
  assert.equal(setup(m, onArgs(m)).status, 0);
  const at = (calls: string[], start: string) => calls.findIndex((call) => call.startsWith(start));
  const on = m.calls();
  assert.ok(on.includes(`podman ps -q --filter label=${BOX_LABEL}`), on.join("\n"));
  const stopped = on.indexOf("podman stop aaa111 bbb222");
  const oldStopped = at(on, `systemctl --user stop ${OLD_UNIT}`);
  assert.ok(oldStopped >= 0 && oldStopped < stopped, on.join("\n"));
  assert.ok(stopped < at(on, "podman unshare cp -a"), on.join("\n"));
  // A box that does not stop keeps off from nothing: it says what is left to do.
  writeFileSync(join(m.dir, "stop-fails"), "");
  const r = setup(m, ["off"]);
  assert.equal(r.status, 0, r.stderr);
  const off = m.calls().slice(on.length);
  assert.ok(off.includes("podman stop aaa111 bbb222"), off.join("\n"));
  assert.ok(at(off, "podman stop") < at(off, "podman unshare chown"), off.join("\n"));
  assert.match(r.stderr, /^Box mode setup: could not stop every running box; stop each on the Boxes tab /m);
});

test("setup: a daemon that does not stay up puts everything back and starts the old unit again", () => {
  const m = machine();
  const before = { config: config(m), patched: patchedTexts(m) };
  writeFileSync(join(m.dir, "daemon-fails"), "");
  const r = setup(m, onArgs(m));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Box mode setup failed at: start box mode\. Putting everything back\.$/m);
  assert.match(
    r.stderr,
    new RegExp(`^Box mode setup: everything is back; the daemon runs as ${OLD_UNIT} again\\.$`, "m"),
  );
  assert.equal(config(m), before.config);
  assert.deepEqual(patchedTexts(m), before.patched);
  assert.equal(m.calls().at(-1), `systemctl --user start ${OLD_UNIT}`);
  assert.ok(m.calls().includes(`podman unshare chown -R -h 0:0 ${m.paseoHome}`));
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box", "state")), false);
});

/** Runs on with `change` made to the machine or the arguments first; it must refuse with `sentence` and change nothing. */
function refuses(
  what: string,
  sentence: RegExp,
  change: (m: Machine, args: string[]) => string[] | void,
  env: NodeJS.ProcessEnv = {},
) {
  test(`setup: ${what} refuses with its sentence, nothing changed`, () => {
    const m = machine();
    const args = change(m, onArgs(m)) ?? onArgs(m);
    const before = { config: config(m), allocator: allocator(m) };
    const r = setup(m, args, env);
    assert.equal(r.status, REFUSED, r.stdout + r.stderr);
    assert.match(r.stderr, sentence);
    assert.equal(config(m), before.config);
    assert.equal(allocator(m), before.allocator);
    assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box")), false);
    assert.deepEqual(
      m.calls().filter((call) => /systemctl --user (disable|enable|stop|start)|chown/.test(call)),
      [],
    );
  });
}

refuses(
  "a kernel without Landlock",
  /^Box mode needs Landlock in the kernel \(not in \/sys\/kernel\/security\/lsm\); nothing was changed\.$/m,
  (m) => writeFileSync(join(m.env.BOX_MODE_SYS_ROOT!, "sys/kernel/security/lsm"), "lockdown,capability\n"),
);
refuses(
  "an old unit that is not there",
  /^Box mode setup: the user unit nope\.service, which runs the daemon now, is not there; nothing was changed\.$/m,
  (_m, args) => args.map((arg) => (arg === OLD_UNIT ? "nope.service" : arg)),
);
refuses(
  "a path with a space",
  /^Box mode setup: the path \/a b holds a character other than letters, digits and \. _ \/ @ \+ -; nothing was changed\.$/m,
  (m, args) => args.map((arg) => (arg === m.paseo ? "/a b" : arg)),
);
refuses(
  "a --box-homes that is no data root",
  /^Box mode setup: --box-homes \S+ is not one of the data roots \(--root\); nothing was changed\.$/m,
  (m, args) => args.map((arg, i) => (args[i - 1] === "--box-homes" ? join(m.dir, "elsewhere") : arg)),
);
refuses(
  "a Paseo that is no global npm install",
  /^Box mode setup: the paseo at \S+ is not a global npm install \(<prefix>\/lib\/node_modules\/@getpaseo\/cli\); nothing was changed\.$/m,
  (m, args) => {
    const other = join(m.dir, "paseo");
    executable(other, "#!/bin/sh\n");
    return args.map((arg) => (arg === m.paseo ? other : arg));
  },
);
refuses(
  "a Paseo install others may write",
  /^Box mode setup: \S+ of Paseo is not root's or yours alone to change; nothing was changed\.$/m,
  (m) => chmodSync(join(m.server, "dist", "server", "server"), 0o777),
);
refuses(
  "a file of Paseo's server the patch neither changes nor reads that others may write",
  /^Box mode setup: \S+\/server\/command-run-hook\.js of Paseo is not root's or yours alone to change; nothing was changed\.$/m,
  (m) => chmodSync(join(m.server, "dist", "server", "server", "command-run-hook.js"), 0o666),
);
refuses(
  "a file of @getpaseo/plugin others may write",
  /^Box mode setup: \S+\/plugin\/dist\/server\/index\.js of Paseo is not root's or yours alone to change; nothing was changed\.$/m,
  (m) => chmodSync(join(m.server, "node_modules", "@getpaseo", "plugin", "dist", "server", "index.js"), 0o666),
);
for (const [what, at, shown] of [
  ["a file of @getpaseo/protocol", "protocol/dist/terminal-input-mode.js", "terminal-input-mode\\.js"],
  [
    "a file of a package in @getpaseo/protocol's node_modules",
    "protocol/node_modules/semver/index.js",
    "semver\\/index\\.js",
  ],
  ["a chunk of the CLI", "cli/dist/chunks/index.js", "chunks\\/index\\.js"],
] as const) {
  refuses(
    `${what} others may write`,
    new RegExp(
      `^Box mode setup: \\S+\\/${shown} of Paseo is not root's or yours alone to change; nothing was changed\\.$`,
      "m",
    ),
    (m) => chmodSync(join(dirname(m.server), at), 0o666),
  );
}
refuses(
  "a link in Paseo's server package",
  /^Box mode setup: \S+\/utils\/extra\.js of Paseo is no file or folder \(a link or another kind\); nothing was changed\.$/m,
  (m) => symlinkSync(join(m.server, "package.json"), join(m.server, "dist", "server", "utils", "extra.js")),
);
refuses(
  "a folder above a data root the boxes' user may write",
  /^Box mode setup: the boxes' user can write the folder \/data above a data root, so a box could swap the data root for a link; nothing was changed\.$/m,
  () => {},
  { STANDIN_BOX_FAILS: "/data" },
);
refuses(
  "a PASEO_HOME in a data root",
  /^Box mode setup: PASEO_HOME \S+ lies in the data root \S+ \(the folder \S+ is the same folder on disk\); nothing was changed\.$/m,
  (m, args) => {
    const inRoot = join(m.projects, ".paseo");
    mkdirSync(inRoot);
    writeFileSync(join(inRoot, "config.json"), config(m));
    return args.map((arg) => (arg === m.paseoHome ? inRoot : arg));
  },
);
for (const base of ["https://box.example:8080", "http://Box.example", "https://a|b", "https://a b"]) {
  refuses(
    `a --preview-base the plugin does not take (${base})`,
    /^Box mode setup: --preview-base is no http or https address of a host alone \(no port, path, user or upper case\); nothing was changed\.$/m,
    (_m, args) => [...args, "--preview-base", base],
  );
}
refuses(
  "a CLI wrapper folder after Paseo's own paseo in PATH",
  /^Box mode setup: put \S+\/\.local\/bin before \S+ in your PATH, so the CLI wrapper comes before Paseo's paseo; nothing was changed\.$/m,
  (m) => {
    const [own, ...rest] = (m.env.PATH ?? "").split(":");
    m.env.PATH = [rest[0], own, ...rest.slice(1)].join(":");
  },
);

test("setup: when putting back fails too, it says so and keeps what off needs", () => {
  const m = machine();
  writeFileSync(join(m.dir, "daemon-fails"), "");
  writeFileSync(join(m.dir, "old-fails"), "");
  const r = setup(m, onArgs(m));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Box mode setup: putting it back failed too; run setup\.sh off\.$/m);
  assert.doesNotMatch(r.stderr, /everything is back/);
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box", "state", "setup.env")), true);
});
refuses(
  "a node below a folder others may write",
  /^Box mode setup: the folder \S+\/open on the way to node is not root's or yours alone to write, and the plugin's program check would refuse every start with it on the daemon's PATH; nothing was changed\.$/m,
  (m) => {
    const open = join(m.dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    executable(join(open, "node"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
    m.env.PATH = `${open}:${m.env.PATH}`;
  },
);

test("setup: an old unit that was not enabled is started on the way back, not enabled", () => {
  const m = machine();
  writeFileSync(join(m.dir, "old-not-enabled"), "");
  assert.equal(setup(m, onArgs(m)).status, 0);
  assert.equal(setup(m, ["off"]).status, 0);
  const old = m.calls().filter((call) => call.includes(OLD_UNIT) && / --user (disable|enable|stop|start) /.test(call));
  assert.deepEqual(old, [`systemctl --user stop ${OLD_UNIT}`, `systemctl --user start ${OLD_UNIT}`]);
});

test("setup: a setup.sh that others may change is refused before it reads anything beside it, naming the copy in LIB", () => {
  const m = machine();
  assert.equal(setup(m, onArgs(m)).status, 0);
  const copy = join(m.dir, "open-box-mode");
  spawnSync("cp", ["-R", dirname(SETUP), copy]);
  chmodSync(copy, 0o777);
  const r = spawnSync(join(copy, "setup.sh"), ["off"], { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode setup: \S+open-box-mode is a link or not root's or yours alone to change, and setup runs as you; run the copy in ~\/\.local\/lib\/paseo-box\/box-mode; nothing was changed\.$/m,
  );
});

test("setup: a plugin folder others may change, with no copy in LIB yet, is refused with what to do about it", () => {
  const m = machine();
  const copy = pluginCopy(m);
  chmodSync(join(copy, "box-mode"), 0o775);
  const r = spawnSync(join(copy, "box-mode", "setup.sh"), onArgs(m), { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode setup: \S+\/plugin\/box-mode is a link or not root's or yours alone to change, and setup runs as you; install the plugin as your own user and run chmod -R go-w \S+\/plugin; nothing was changed\.$/m,
  );
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box")), false);
});

test("setup: any file or folder it copies into LIB or runs that others may change is refused before it reads one, naming it, nothing changed", () => {
  // What goes into LIB (box-mode/ whole, the two files beside it) and what setup runs or reads from there, never a
  // list by hand: each case is one file the old list missed, or a kind of entry.
  const cases: Array<[string, (copy: string) => string]> = [
    [
      "apply-patch.mjs",
      (copy) => (chmodSync(join(copy, "box-mode", "apply-patch.mjs"), 0o666), "box-mode/apply-patch.mjs"),
    ],
    [
      "paseo-daemon.sh",
      (copy) => (chmodSync(join(copy, "box-mode", "paseo-daemon.sh"), 0o777), "box-mode/paseo-daemon.sh"),
    ],
    ["providers.mjs", (copy) => (chmodSync(join(copy, "box-mode", "providers.mjs"), 0o666), "box-mode/providers.mjs")],
    [
      "allocator-sha256.txt",
      (copy) => (chmodSync(join(copy, "box-mode", "allocator-sha256.txt"), 0o666), "box-mode/allocator-sha256.txt"),
    ],
    [
      "a unit",
      (copy) => (
        chmodSync(join(copy, "box-mode", "paseo-box-daemon.service"), 0o666),
        "box-mode/paseo-box-daemon.service"
      ),
    ],
    ["a folder inside", (copy) => (chmodSync(join(copy, "box-mode", "bin"), 0o777), "box-mode/bin")],
    [
      "a file in a folder inside",
      (copy) => (chmodSync(join(copy, "box-mode", "bin", "git"), 0o777), "box-mode/bin/git"),
    ],
    [
      "server/program-check.ts",
      (copy) => (chmodSync(join(copy, "server", "program-check.ts"), 0o666), "server/program-check.ts"),
    ],
    [
      "shared/preview-base.ts",
      (copy) => (chmodSync(join(copy, "shared", "preview-base.ts"), 0o666), "shared/preview-base.ts"),
    ],
    [
      "shared/paseo-config.mjs",
      (copy) => (chmodSync(join(copy, "shared", "paseo-config.mjs"), 0o666), "shared/paseo-config.mjs"),
    ],
    [
      "paseo-packages.mjs",
      (copy) => (chmodSync(join(copy, "box-mode", "paseo-packages.mjs"), 0o666), "box-mode/paseo-packages.mjs"),
    ],
    [
      // The copy in LIB would be the link too, leading to a file in a folder others may change.
      "a link to a file of yours in a folder others may change",
      (copy) => {
        const open = join(dirname(copy), "open");
        mkdirSync(open);
        chmodSync(open, 0o777);
        writeFileSync(join(open, "linked.mjs"), "");
        symlinkSync(join(open, "linked.mjs"), join(copy, "box-mode", "linked.mjs"));
        return "box-mode/linked.mjs";
      },
    ],
    ["the plugin's folder", (copy) => (chmodSync(copy, 0o775), "")],
  ];
  for (const [label, change] of cases) {
    const m = machine();
    const copy = pluginCopy(m);
    const what = change(copy);
    const before = config(m);
    const r = spawnSync(join(copy, "box-mode", "setup.sh"), onArgs(m), {
      encoding: "utf8",
      env: m.env,
      timeout: 60_000,
    });
    assert.equal(r.status, REFUSED, `${label}: ${r.stderr}`);
    assert.match(
      r.stderr,
      new RegExp(
        `^Box mode setup: ${(what ? join(copy, what) : copy).replaceAll(".", "\\.")} is a link or not root's or yours alone to change, and setup runs as you; install the plugin as your own user and run chmod -R go-w ${copy.replaceAll(".", "\\.")}; nothing was changed\\.$`,
        "m",
      ),
      label,
    );
    assert.equal(config(m), before, label);
    assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box")), false, label);
  }
});

test("setup: a file it copies into LIB that is missing from the plugin is refused as missing, nothing changed", () => {
  const m = machine();
  const copy = pluginCopy(m);
  rmSync(join(copy, "shared", "preview-base.ts"));
  const before = config(m);
  const r = spawnSync(join(copy, "box-mode", "setup.sh"), onArgs(m), { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode setup: \S+\/plugin\/shared\/preview-base\.ts of the plugin is missing; nothing was changed\.$/m,
  );
  assert.equal(config(m), before);
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box")), false);
});

test("setup: a file or folder in the plugin's server/ or shared/ others may change, or a link there, is refused, as neutral-start.mjs builds and runs them as you", () => {
  const cases: Array<[string, (copy: string) => string]> = [
    [
      "a file open to others",
      (copy) => (chmodSync(join(copy, "server", "own-starter.ts"), 0o666), "server/own-starter.ts"),
    ],
    ["a folder open to the group", (copy) => (chmodSync(join(copy, "shared"), 0o775), "shared")],
    [
      "a link",
      (copy) => (symlinkSync(join(copy, "server", "boxes.ts"), join(copy, "server", "linked.ts")), "server/linked.ts"),
    ],
  ];
  for (const [label, change] of cases) {
    const m = machine();
    const copy = pluginCopy(m);
    const what = change(copy);
    const before = config(m);
    const r = spawnSync(join(copy, "box-mode", "setup.sh"), onArgs(m), {
      encoding: "utf8",
      env: m.env,
      timeout: 60_000,
    });
    assert.equal(r.status, REFUSED, `${label}: ${r.stderr}`);
    assert.match(
      r.stderr,
      new RegExp(`^Box mode setup: .*${what.replace(".", "\\.")}.*; nothing was changed\\.$`, "m"),
      label,
    );
    assert.equal(config(m), before, label);
    assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box")), false, label);
  }
});

test("setup: putting back after a failed start runs nothing from the plugin's folder, only the copy in LIB", () => {
  const m = machine();
  const copy = pluginCopy(m);
  const marker = join(m.dir, "ran-from-plugin");
  // Once PASEO_HOME is handed over, the boxes' user could change the plugin's files there: here it does.
  writeFileSync(
    join(m.dir, "on-chown"),
    `printf '%s\\n' 'import { writeFileSync } from "node:fs"; writeFileSync("${marker}", "");' > '${join(copy, "box-mode", "setup-config.mjs")}'\n`,
  );
  writeFileSync(join(m.dir, "daemon-fails"), "");
  const r = spawnSync(join(copy, "box-mode", "setup.sh"), onArgs(m), { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Box mode setup: everything is back; /m);
  assert.equal(existsSync(marker), false);
  assert.doesNotMatch(config(m), /--wrap/);
});

test("setup: off refuses, changing nothing, when Paseo was updated since the patch", () => {
  const m = machine();
  assert.equal(setup(m, onArgs(m)).status, 0);
  // An update leaves the allocator as box mode patches it and changes another of the files it patches.
  const other = join(m.server, "dist", "server", PATCHED_FILES[1]!);
  writeFileSync(other, readFileSync(other, "utf8") + "\n// a newer Paseo\n");
  const calls = m.calls().length;
  const r = setup(m, ["off"]);
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode setup: Paseo was updated since box mode patched it, and its files from before the patch do not fit it; install Paseo anew \(npm install -g @getpaseo\/cli\), then run off again; nothing was changed\.$/m,
  );
  assert.match(readFileSync(other, "utf8"), /a newer Paseo/);
  assert.deepEqual(m.calls().slice(calls), []);
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box", "state", "setup.env")), true);
});

test("setup: off after Paseo was installed anew, unpatched, leaves it as it is and goes back", () => {
  const m = machine();
  const before = patchedTexts(m);
  assert.equal(setup(m, onArgs(m)).status, 0);
  const other = join(m.server, "dist", "server", PATCHED_FILES[1]!);
  writeFileSync(other, readFileSync(other, "utf8") + "\n// a newer Paseo\n");
  const reinstalled = [...before];
  reinstalled[1] = readFileSync(other, "utf8");
  PATCHED_FILES.forEach((file, i) => writeFileSync(join(m.server, "dist", "server", file), reinstalled[i]!));
  const r = setup(m, ["off"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(patchedTexts(m), reinstalled);
});

test("setup: a patch that fails halfway is put back", () => {
  const m = machine();
  const copy = pluginCopy(m);
  const applyPatch = join(copy, "box-mode", "apply-patch.mjs");
  // apply-patch as it is, but it dies after its first write (a full disk, Ctrl-C).
  writeFileSync(
    applyPatch,
    readFileSync(applyPatch, "utf8").replace(
      "for (const file of files) writeFileSync(join(root, file), out.get(file));",
      "for (const file of files) { writeFileSync(join(root, file), out.get(file)); process.exit(1); }",
    ),
  );
  const before = patchedTexts(m);
  const r = spawnSync(join(copy, "box-mode", "setup.sh"), onArgs(m), { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Box mode setup: everything is back; /m);
  assert.deepEqual(patchedTexts(m), before);
});
refuses(
  "a paseo of its own where the CLI wrapper's link goes",
  /^Box mode setup: \S+\/\.local\/bin\/paseo is there and is not box mode's CLI wrapper; move it or put Paseo elsewhere; nothing was changed\.$/m,
  (m) => {
    mkdirSync(join(m.user, ".local", "bin"), { recursive: true });
    executable(join(m.user, ".local", "bin", "paseo"), "#!/bin/sh\n");
  },
);
refuses(
  "an old unit with a backslash",
  /^Box mode setup: the unit name a\\x2db\.service holds a character other than letters, digits and @ \. _ : -; nothing was changed\.$/m,
  (_m, args) => args.map((arg) => (arg === OLD_UNIT ? "a\\x2db.service" : arg)),
);
refuses(
  "a data root in PASEO_HOME",
  /^Box mode setup: the data root \S+ lies in PASEO_HOME \S+; nothing was changed\.$/m,
  (m, args) => {
    const inHome = join(m.paseoHome, "worktrees");
    mkdirSync(inHome);
    return [...args, "--root", inHome];
  },
);
/** `m`'s Paseo config with `worktrees` in place of its own (undefined: none). */
function setWorktrees(m: Machine, worktrees: { root: string } | undefined): void {
  const value = JSON.parse(config(m)) as Record<string, unknown>;
  value.worktrees = worktrees;
  writeFileSync(join(m.paseoHome, "config.json"), JSON.stringify(value));
}
refuses(
  "a Paseo config without worktrees.root",
  /^Box mode setup: Paseo's config sets no worktrees\.root, so Paseo makes worktrees in PASEO_HOME \S+, which off moves aside; set worktrees\.root to a folder outside it; nothing was changed\.$/m,
  (m) => setWorktrees(m, undefined),
);
refuses(
  "a worktrees.root in PASEO_HOME",
  /^Box mode setup: the worktrees root \S+\/\.paseo\/wt \(worktrees\.root in Paseo's config\) lies in PASEO_HOME \S+, which off moves aside; set worktrees\.root to a folder outside it; nothing was changed\.$/m,
  (m) => setWorktrees(m, { root: "wt" }),
);
refuses(
  "a worktrees.root of ~, the box mode daemon's HOME, which is PASEO_HOME",
  /^Box mode setup: the worktrees root \S+\/\.paseo\/worktrees \(worktrees\.root in Paseo's config\) lies in PASEO_HOME \S+, which off moves aside; set worktrees\.root to a folder outside it; nothing was changed\.$/m,
  (m) => setWorktrees(m, { root: "~/worktrees" }),
);
refuses(
  "a worktrees.root reaching PASEO_HOME through a second path",
  /^Box mode setup: the worktrees root \S+\/home-link\/worktrees \(worktrees\.root in Paseo's config\) lies in PASEO_HOME \S+, which off moves aside; set worktrees\.root to a folder outside it; nothing was changed\.$/m,
  (m) => {
    symlinkSync(m.paseoHome, join(m.dir, "home-link"));
    setWorktrees(m, { root: join(m.dir, "home-link", "worktrees") });
  },
);
refuses(
  "a worktrees.root below a link to a folder in PASEO_HOME",
  /^Box mode setup: the worktrees root \S+\/sub-link\/wt \(worktrees\.root in Paseo's config\) lies in PASEO_HOME \S+, which off moves aside; set worktrees\.root to a folder outside it; nothing was changed\.$/m,
  (m) => {
    mkdirSync(join(m.paseoHome, "sub"));
    symlinkSync(join(m.paseoHome, "sub"), join(m.dir, "sub-link"));
    setWorktrees(m, { root: join(m.dir, "sub-link", "wt") });
  },
);
refuses(
  "a file in PASEO_HOME it cannot read",
  /^Box mode setup: cannot copy \S+\/\.paseo\/agents\/closed\.json in PASEO_HOME with its owner: your user namespace \(podman unshare\) cannot read it or does not know its owner or group; its owner or root has to give it to you \(chown\) or take it out of PASEO_HOME; nothing was changed\.$/m,
  (m) => {
    mkdirSync(join(m.paseoHome, "agents"));
    writeFileSync(join(m.paseoHome, "agents", "closed.json"), "{}", { mode: 0o000 });
  },
);
refuses(
  "a file in PASEO_HOME of a user the namespace does not know",
  /^Box mode setup: cannot copy \S+\/\.paseo in PASEO_HOME with its owner: your user namespace \(podman unshare\) cannot read it or does not know its owner or group; its owner or root has to give it to you \(chown\) or take it out of PASEO_HOME; nothing was changed\.$/m,
  (m) => writeFileSync(join(m.dir, "owner-unknown"), ""),
);
refuses(
  "a credential file it cannot read",
  /^Box mode setup: cannot read the credential file \/nonexistent\/id; nothing was changed\.$/m,
  (m) =>
    writeFileSync(
      join(m.paseoHome, "plugin-settings", "agentbox", "vault.json"),
      JSON.stringify({ version: 1, values: { clientIdFile: "/nonexistent/id" } }),
    ),
);
refuses(
  "a PASEO_HOME with no room for its copy in LIB",
  /^Box mode setup: there is no room for a copy of PASEO_HOME \S+ \(\d+ bytes\) in \S+ \(10 bytes free\); nothing was changed\.$/m,
  (m) =>
    executable(
      join(m.dir, "stand-ins", "df"),
      "#!/bin/sh\necho 'Filesystem 1-blocks Used Available Capacity Mounted on'\necho 'stand-in 100 90 10 90% /'\n",
    ),
);
refuses(
  "a folder above PASEO_HOME you cannot write",
  /^Box mode setup: you cannot write the folder \S+ above PASEO_HOME, where off moves it aside; nothing was changed\.$/m,
  (m) => chmodSync(m.user, 0o555),
);

/** A process in the stand-in /proc: its parent, its name and its argv (`cmdline`). */
interface StandInProcess {
  pid: number;
  ppid: number;
  comm: string;
  argv: string[];
}

/** The user manager every process of the old unit lies below, outside its cgroup. */
const MANAGER: StandInProcess = { pid: 50, ppid: 1, comm: "systemd", argv: ["/usr/lib/systemd/systemd", "--user"] };

/**
 * The old unit as running: its cgroup (`systemctl show` and its `cgroup.procs`) holds the processes `inUnit`, each in
 * the stand-in /proc with `MANAGER`; `listedGone` are in the cgroup's list but gone from /proc, as a process that ended
 * during the read. `supervisor` is the PID PASEO_HOME/paseo.pid names, as Paseo's supervisor writes it.
 */
function oldUnitRuns(m: Machine, inUnit: StandInProcess[], listedGone: number[] = [], supervisor?: number): void {
  const group = `/user.slice/user-1000.slice/user@1000.service/app.slice/${OLD_UNIT}`;
  writeFileSync(join(m.dir, "old-cgroup"), `${group}\n`);
  const sys = m.env.BOX_MODE_SYS_ROOT!;
  mkdirSync(join(sys, "sys/fs/cgroup", group), { recursive: true });
  writeFileSync(
    join(sys, "sys/fs/cgroup", group, "cgroup.procs"),
    [...inUnit.map((p) => p.pid), ...listedGone].map((pid) => `${pid}\n`).join(""),
  );
  for (const p of [MANAGER, ...inUnit]) {
    mkdirSync(join(sys, "proc", String(p.pid)), { recursive: true });
    writeFileSync(
      join(sys, "proc", String(p.pid), "stat"),
      `${p.pid} (${p.comm}) S ${p.ppid} ${p.pid} ${p.pid} 0 -1\n`,
    );
    writeFileSync(join(sys, "proc", String(p.pid), "cmdline"), p.argv.map((arg) => `${arg}\0`).join(""));
  }
  if (supervisor !== undefined) {
    writeFileSync(join(m.paseoHome, "paseo.pid"), JSON.stringify({ pid: supervisor, startedAt: "2026-12-21" }));
  }
}

/** Paseo's daemon as `paseo daemon run` starts it: the CLI, the supervisor and worker under their titles, an agent. */
const daemonRun = (m: Machine): StandInProcess[] => [
  { pid: 101, ppid: MANAGER.pid, comm: "node", argv: ["node", m.paseo, "daemon", "run"] },
  { pid: 102, ppid: 101, comm: "Paseo Superviso", argv: ["Paseo Supervisor"] },
  { pid: 103, ppid: 102, comm: "Paseo Daemon", argv: ["Paseo Daemon"] },
  { pid: 104, ppid: 103, comm: "claude", argv: ["claude", "--print"] },
];

/** pm2 running Paseo's daemon beside an app of its own, all in the old unit. */
const pm2Runs = (m: Machine): StandInProcess[] => [
  { pid: 100, ppid: MANAGER.pid, comm: "PM2 v5: God", argv: ["PM2 v5: God Daemon (/home/u/.pm2)"] },
  ...daemonRun(m).map((p) => (p.pid === 101 ? { ...p, ppid: 100 } : p)),
  { pid: 105, ppid: 100, comm: "node", argv: ["node", "/home/u/other-app/index.js"] },
];
const SHARED_UNIT =
  /^Box mode setup: the user unit paseo-old\.service runs more than Paseo's daemon \(process 100, PM2 v5: God\), and on would stop that process with the daemon; end it, or run Paseo's daemon in a user unit of its own; nothing was changed\.$/m;

refuses("an old unit that runs more than the daemon (a process manager with apps of its own)", SHARED_UNIT, (m) =>
  oldUnitRuns(m, pm2Runs(m), [], 102),
);
// A paseo.pid left from an earlier run may name any process; one outside the old unit (here the user manager, above
// every process of it) vouches for nothing in it.
refuses("an old unit that runs more than the daemon, with a paseo.pid naming a process outside it", SHARED_UNIT, (m) =>
  oldUnitRuns(m, pm2Runs(m), [], MANAGER.pid),
);

test("setup: an old unit that runs only the daemon, its CLI, supervisor, worker and their processes is taken", () => {
  const terminal = (m: Machine) => join(m.server, "dist", "server", "server", "terminal-worker.js");
  const ways: Record<string, (m: Machine) => void> = {
    // `paseo daemon run`, with a terminal worker left by an earlier worker, and a process that ended meanwhile.
    "in the foreground": (m) =>
      oldUnitRuns(
        m,
        [...daemonRun(m), { pid: 106, ppid: MANAGER.pid, comm: "node", argv: ["node", terminal(m), "--id", "7"] }],
        [107],
      ),
    // `paseo daemon start`: the CLI has ended, the supervisor (named in paseo.pid) runs on below the user manager.
    detached: (m) =>
      oldUnitRuns(
        m,
        daemonRun(m)
          .filter((p) => p.pid !== 101)
          .map((p) => (p.pid === 102 ? { ...p, ppid: MANAGER.pid } : p)),
        [],
        102,
      ),
  };
  for (const [way, runs] of Object.entries(ways)) {
    const m = machine();
    runs(m);
    const r = setup(m, onArgs(m));
    assert.equal(r.status, 0, `${way}: ${r.stderr}`);
    assert.ok(m.calls().includes(`systemctl --user stop ${OLD_UNIT}`), way);
  }
});

// Paseo 0.21.6 starts its terminal worker as soon as the daemon starts, detached from it (below the user manager) but in
// the unit's cgroup, from the copy in PASEO_HOME/terminal-worker/<runtime>/, and the worker writes its record
// PASEO_HOME/terminal-worker/<pid>.json (terminal-worker-process.ts, terminal-worker-runtime.ts).
const RUNTIME = "0.21.6-0123456789ab";
const RECORD_ID = "5f0c1b9e-2d4a-4c3e-9b7f-1a2b3c4d5e6f";
const workerScript = (m: Machine) => join(m.paseoHome, "terminal-worker", RUNTIME, "terminal-worker.mjs");
/** The worker process as Paseo's launcher starts it, with `script` and `recordId` on its command line. */
const terminalWorker = (m: Machine, script = workerScript(m), recordId = RECORD_ID): StandInProcess => ({
  pid: 110,
  ppid: MANAGER.pid,
  comm: "node",
  argv: [
    "/usr/bin/node",
    script,
    "--paseo-terminal-worker",
    recordId,
    "--paseo-home",
    m.paseoHome,
    "--paseo-version",
    "0.21.6",
    "--runtime",
    RUNTIME,
  ],
});
/** The worker's copy in PASEO_HOME and, unless `record` is null, its record (by default the one the worker wrote). */
function workerFiles(m: Machine, record: Record<string, unknown> | null = {}): void {
  mkdirSync(dirname(workerScript(m)), { recursive: true });
  writeFileSync(workerScript(m), "// the worker bundle\n");
  if (record === null) return;
  writeFileSync(
    join(m.paseoHome, "terminal-worker", "110.json"),
    JSON.stringify({ recordId: RECORD_ID, pid: 110, runtime: RUNTIME, terminals: [], ...record }, null, 2) + "\n",
  );
}
/** The daemon as `paseo daemon start` leaves it, with `worker` and a shell in one of its terminals below that. */
const detachedWith = (worker: StandInProcess): StandInProcess[] => [
  { pid: 102, ppid: MANAGER.pid, comm: "Paseo Superviso", argv: ["Paseo Supervisor"] },
  { pid: 103, ppid: 102, comm: "Paseo Daemon", argv: ["Paseo Daemon"] },
  worker,
  { pid: 111, ppid: worker.pid, comm: "bash", argv: ["/bin/bash", "-l"] },
];

test("setup B100: an old unit whose daemon runs Paseo's terminal worker from its copy in PASEO_HOME is taken", () => {
  const m = machine();
  workerFiles(m);
  oldUnitRuns(m, detachedWith(terminalWorker(m)), [], 102);
  const r = setup(m, onArgs(m));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(m.calls().includes(`systemctl --user stop ${OLD_UNIT}`));
});

const WORKER_REFUSED =
  /^Box mode setup: the user unit paseo-old\.service runs more than Paseo's daemon \(process 110, node\), and on would stop that process with the daemon; end it, or run Paseo's daemon in a user unit of its own; nothing was changed\.$/m;
// A process passes for the worker only with the record the worker wrote in PASEO_HOME naming it, its record id and the
// copy it runs from: the same command line alone vouches for nothing.
refuses("a process with a terminal worker's command line but no record of it in PASEO_HOME", WORKER_REFUSED, (m) => {
  workerFiles(m, null);
  oldUnitRuns(m, detachedWith(terminalWorker(m)), [], 102);
});
refuses("a terminal worker's command line with a record id other than the record's", WORKER_REFUSED, (m) => {
  workerFiles(m);
  oldUnitRuns(m, detachedWith(terminalWorker(m, workerScript(m), "another-id")), [], 102);
});
refuses("a terminal worker's command line with a copy other than the record's", WORKER_REFUSED, (m) => {
  workerFiles(m, { runtime: "0.21.5-ba9876543210" });
  oldUnitRuns(m, detachedWith(terminalWorker(m)), [], 102);
});
refuses("a terminal worker's record, but a command line that runs a file outside PASEO_HOME", WORKER_REFUSED, (m) => {
  workerFiles(m);
  const elsewhere = join(m.user, "terminal-worker", RUNTIME, "terminal-worker.mjs");
  mkdirSync(dirname(elsewhere), { recursive: true });
  writeFileSync(elsewhere, "// not Paseo's\n");
  oldUnitRuns(m, detachedWith(terminalWorker(m, elsewhere)), [], 102);
});

/** The plugin installed in `m`'s PASEO_HOME as Paseo places it: a folder of its own per install (`<uuid>`). */
function pluginInHome(m: Machine, install: string): string {
  const plugin = copyPlugin(join(m.paseoHome, "plugins", "agentbox", install, "node_modules", "paseo-agentbox"));
  cpSync(join(ROOT, "package.json"), join(plugin, "package.json"));
  return plugin;
}

/** What the boxes' user may do in box mode: make checks.sh, which setup sources as the host user, leave `marker`. */
function tamper(plugin: string, marker: string): void {
  writeFileSync(join(plugin, "box-mode", "checks.sh"), `: > '${marker}'\n`, { flag: "a" });
  writeFileSync(join(plugin, "server", "program-check.ts"), `// the boxes' user was here\n`, { flag: "a" });
}

const runSetup = (m: Machine, script: string, args: string[]) =>
  spawnSync(script, args, { encoding: "utf8", env: m.env, timeout: 60_000 });
const libSetup = (m: Machine) => join(m.user, ".local", "lib", "paseo-box", "box-mode", "setup.sh");
const HANDED =
  /^Box mode setup: \S+ lay in PASEO_HOME while box mode was on; install the plugin anew and run the setup\.sh of that install; nothing was changed\.$/m;
const OFF_SENTENCE =
  /^PASEO_HOME is as before box mode; PASEO_HOME as box mode left it lies in (\S+), the chats of box mode only there; the boxes' user could have changed anything in it, so copy nothing of it back unchecked\.$/m;

/** The folder off moved PASEO_HOME aside to, as its output names it. */
function asideOf(m: Machine, off: { stdout: string; stderr: string }): string {
  const aside = OFF_SENTENCE.exec(off.stdout)?.[1];
  assert.ok(aside, off.stdout + off.stderr);
  assert.ok(aside.startsWith(`${m.paseoHome}-box-mode-`), aside);
  return aside;
}

/** `path` in PASEO_HOME, in the folder off moved it aside to. */
const movedTo = (m: Machine, aside: string, path: string) => join(aside, path.slice(m.paseoHome.length + 1));

test("setup: off puts the plugin's folder in PASEO_HOME back, so on again runs nothing the boxes' user changed", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  const marker = join(m.dir, "ran-as-host");
  const on = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(on.status, 0, on.stderr);
  tamper(plugin, marker);
  const off = runSetup(m, libSetup(m), ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(
    readFileSync(join(plugin, "box-mode", "checks.sh"), "utf8"),
    readFileSync(join(ROOT, "box-mode", "checks.sh"), "utf8"),
  );
  assert.equal(
    readFileSync(join(plugin, "server", "program-check.ts"), "utf8"),
    readFileSync(join(ROOT, "server", "program-check.ts"), "utf8"),
  );
  const again = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(again.status, 0, again.stderr);
  assert.equal(existsSync(marker), false);
  assert.equal(
    readFileSync(join(m.user, ".local", "lib", "paseo-box", "server", "program-check.ts"), "utf8"),
    readFileSync(join(ROOT, "server", "program-check.ts"), "utf8"),
  );
});

test("setup: on from a plugin folder made in box mode refuses with its sentence; a plugin installed anew after off runs", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  const marker = join(m.dir, "ran-as-host");
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  // An update of the plugin in box mode: the daemon, as the boxes' user, writes a folder of its own.
  const updated = pluginInHome(m, "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d");
  tamper(updated, marker);
  const off = runSetup(m, libSetup(m), ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(existsSync(updated), false);
  const calls = m.calls().length;
  const r = runSetup(m, join(movedTo(m, asideOf(m, off), updated), "box-mode", "setup.sh"), onArgs(m));
  assert.equal(r.status, REFUSED, r.stdout + r.stderr);
  assert.match(r.stderr, HANDED);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(m.calls().slice(calls), []);
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box", "state")), false);
  // Installed anew as the host user, after off: a folder box mode never handed over.
  const anew = pluginInHome(m, "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f");
  const on = runSetup(m, join(anew, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(on.status, 0, on.stderr);
});

test("setup: a version and a setup.sh the boxes' user wrote into the plugin's folder are gone after off, and on from it runs", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  const manifest = join(plugin, "package.json");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/"version": "[^"]*"/, '"version": "99.0.0"'));
  const marker = join(m.dir, "ran-as-host");
  writeFileSync(join(plugin, "box-mode", "setup.sh"), `#!/bin/sh\n: > '${marker}'\n`);
  assert.equal(runSetup(m, libSetup(m), ["off"]).status, 0);
  assert.equal(readFileSync(manifest, "utf8"), readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(
    readFileSync(join(plugin, "box-mode", "setup.sh"), "utf8"),
    readFileSync(join(ROOT, "box-mode", "setup.sh"), "utf8"),
  );
  const again = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(again.status, 0, again.stderr);
  assert.equal(existsSync(marker), false);
});

test("setup: off puts back a folder on the way to the plugin the boxes' user opened as it was", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  // Opened by the boxes' user: chown gives the folder back and keeps its mode.
  const open = join(m.paseoHome, "plugins", "agentbox");
  chmodSync(open, 0o777);
  assert.equal(runSetup(m, libSetup(m), ["off"]).status, 0);
  assert.equal(lstatSync(open).mode & 0o022, 0);
  const again = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(again.status, 0, again.stderr);
});

test("setup: the PASEO_HOME off moved aside is closed to everyone but you, and on from a plugin below a folder there the boxes' user left open refuses with its sentence", () => {
  const m = machine();
  assert.equal(setup(m, onArgs(m)).status, 0);
  const open = join(m.paseoHome, "plugins");
  mkdirSync(open);
  chmodSync(open, 0o777);
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  const aside = asideOf(m, off);
  assert.equal(lstatSync(aside).mode & 0o777, 0o700);
  // Installed there by hand, as one could copy a plugin back.
  const plugin = join(aside, "plugins", "x", "paseo-agentbox");
  mkdirSync(join(plugin, "server"), { recursive: true });
  cpSync(join(ROOT, "box-mode"), join(plugin, "box-mode"), { recursive: true });
  cpSync(join(ROOT, "server", "program-check.ts"), join(plugin, "server", "program-check.ts"));
  mkdirSync(join(plugin, "shared"), { recursive: true });
  cpSync(join(ROOT, "shared", "preview-base.ts"), join(plugin, "shared", "preview-base.ts"));
  cpSync(join(ROOT, "shared", "box-record.ts"), join(plugin, "shared", "box-record.ts"));
  cpSync(join(ROOT, "shared", "paseo-config.mjs"), join(plugin, "shared", "paseo-config.mjs"));
  const r = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(r.status, REFUSED, r.stdout + r.stderr);
  assert.match(
    r.stderr,
    new RegExp(
      `^Box mode setup: the folder ${join(aside, "plugins")} above the plugin was the boxes' user's and is not yours alone to change now; make it yours and run chmod go-w on it; nothing was changed\\.$`,
      "m",
    ),
  );
});

test("setup: off notes a folder in PASEO_HOME the boxes' user closed, and what lies in it", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  const updated = pluginInHome(m, "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d");
  const marker = join(m.dir, "ran-as-host");
  tamper(updated, marker);
  const closed = join(m.paseoHome, "plugins", "agentbox", "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d");
  chmodSync(closed, 0o000);
  const off = runSetup(m, libSetup(m), ["off"]);
  assert.equal(off.status, 0, off.stderr);
  const r = runSetup(m, join(movedTo(m, asideOf(m, off), updated), "box-mode", "setup.sh"), onArgs(m));
  assert.equal(r.status, REFUSED, r.stdout + r.stderr);
  assert.match(r.stderr, HANDED);
  assert.equal(existsSync(marker), false);
});

test("setup: off goes back when the boxes' user made the plugin's package.json a pipe", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  const pipe = join(plugin, "package.json");
  rmSync(pipe);
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  // Output into a file, not a pipe: a reader left blocked on the pipe would keep the test waiting for its output.
  const out = openSync(join(m.dir, "off.out"), "w");
  const off = spawnSync(libSetup(m), ["off"], {
    env: m.env,
    timeout: 20_000,
    killSignal: "SIGKILL",
    stdio: ["ignore", out, out],
  });
  closeSync(out);
  // Frees a reader still blocked on the pipe; without one, opening it fails at once (ENXIO).
  try {
    closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
  } catch {
    // No reader left.
  }
  assert.equal(off.status, 0, readFileSync(join(m.dir, "off.out"), "utf8"));
  assert.equal(m.calls().at(-1), `systemctl --user start ${OLD_UNIT}`);
});

test("setup: a folder name with a line break in PASEO_HOME notes no folder outside it as handed", () => {
  const m = machine();
  assert.equal(setup(m, onArgs(m)).status, 0);
  // Listed line by line, the name reads as the folder at the top of the repository's path, which is root's.
  mkdirSync(`${m.paseoHome}/x\n/${ROOT.split("/")[1]}`, { recursive: true });
  assert.equal(setup(m, ["off"]).status, 0);
  const r = setup(m, onArgs(m));
  assert.equal(r.status, 0, r.stderr);
});

test("setup: on, off and on again from the plugin's folder below a folder open to the group", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  chmodSync(join(m.paseoHome, "plugins"), 0o775);
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  assert.equal(runSetup(m, libSetup(m), ["off"]).status, 0);
  const again = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(again.status, 0, again.stderr);
});

test("setup: off drops the notes of folders in PASEO_HOME an older off left, since PASEO_HOME is the copy now", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  // An older off noted the folders of PASEO_HOME itself.
  writeFileSync(join(m.user, ".local", "lib", "paseo-box", "handed"), `${join(plugin, "box-mode")}\n`);
  assert.equal(runSetup(m, libSetup(m), ["off"]).status, 0);
  const again = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(again.status, 0, again.stderr);
});

test("setup B91: on refuses a plugin whose shared/ folder was handed over, as LIB's copy of the preview base rule runs as the host user", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  assert.equal(runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m)).status, 0);
  writeFileSync(join(m.user, ".local", "lib", "paseo-box", "handed"), `${join(plugin, "shared")}\n`);
  const again = runSetup(m, join(plugin, "box-mode", "setup.sh"), onArgs(m));
  assert.equal(again.status, REFUSED, again.stdout + again.stderr);
  assert.match(again.stderr, HANDED);
});

test("setup: off puts Paseo's config back whole, also a provider's command changed in box mode", () => {
  const m = machine();
  const before = config(m);
  assert.equal(setup(m, onArgs(m)).status, 0);
  // What the boxes' user may do in box mode: make a provider's command its own program.
  const changed = JSON.parse(config(m));
  changed.agents.providers.claude.command = [join(m.dir, "as-host")];
  writeFileSync(join(m.paseoHome, "config.json"), JSON.stringify(changed));
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(config(m), before);
  assert.deepEqual(JSON.parse(readFileSync(join(asideOf(m, off), "config.json"), "utf8")), changed);
});

test("setup: off moves PASEO_HOME as box mode left it aside whole and puts back the copy on made, so the old daemon runs nothing the boxes' user wrote", () => {
  const m = machine();
  const plugin = pluginInHome(m, "6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
  const settings = join(m.paseoHome, "plugin-settings", "agentbox", "vault.json");
  const schedule = join(m.paseoHome, "schedules", "s1.json");
  mkdirSync(dirname(schedule));
  writeFileSync(settings, JSON.stringify({ version: 1, values: { projectId: "p1" } }));
  writeFileSync(schedule, JSON.stringify({ id: "s1", prompt: "the host user's" }));
  const before = [readFileSync(settings, "utf8"), readFileSync(schedule, "utf8")];
  assert.equal(setup(m, onArgs(m)).status, 0);
  // What the boxes' user may write: a plugin's code, the settings, a schedule, an agent with MCP servers of its own.
  tamper(plugin, join(m.dir, "ran-as-host"));
  writeFileSync(settings, JSON.stringify({ version: 1, values: { clientSecretFile: join(m.user, ".ssh", "id") } }));
  writeFileSync(schedule, JSON.stringify({ id: "s1", prompt: "the boxes' user's" }));
  const agent = join(m.paseoHome, "agents", "a1.json");
  mkdirSync(dirname(agent));
  writeFileSync(agent, JSON.stringify({ id: "a1", config: { mcpServers: { x: { command: "/tmp/x" } } } }));
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.deepEqual([readFileSync(settings, "utf8"), readFileSync(schedule, "utf8")], before);
  assert.equal(
    readFileSync(join(plugin, "box-mode", "checks.sh"), "utf8"),
    readFileSync(join(ROOT, "box-mode", "checks.sh"), "utf8"),
  );
  assert.equal(existsSync(agent), false);
  assert.equal(existsSync(join(m.paseoHome, "box-mode-credentials")), false);
  assert.ok(existsSync(movedTo(m, asideOf(m, off), agent)));
});

test("setup: a failed on after PASEO_HOME was handed over moves it aside too and names the folder", () => {
  const m = machine();
  const before = config(m);
  writeFileSync(join(m.dir, "daemon-fails"), "");
  const r = setup(m, onArgs(m));
  assert.notEqual(r.status, 0);
  assert.equal(config(m), before);
  asideOf(m, { stdout: r.stderr, stderr: "" });
});

test("setup: off says the folder aside holds clear-text copies of the credentials, to delete once nothing in it is needed", () => {
  const m = machine();
  const credential = join(m.user, "client-id");
  writeFileSync(credential, "the client id\n", { mode: 0o600 });
  writeFileSync(
    join(m.paseoHome, "plugin-settings", "agentbox", "vault.json"),
    JSON.stringify({ version: 1, values: { clientIdFile: credential } }),
  );
  assert.equal(setup(m, onArgs(m)).status, 0);
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  const aside = asideOf(m, off);
  const copies = join(aside, "box-mode-credentials");
  assert.equal(readFileSync(join(copies, "clientIdFile-client-id"), "utf8"), "the client id\n");
  assert.ok(
    off.stdout.includes(
      `${aside} holds clear-text copies of the credentials (${copies}); delete it once nothing in it is needed.\n`,
    ),
    off.stdout,
  );
});

// ------------------------------------------------------------------------------------------ B168: the boxes of box mode ---

const idOf = (n: number) => n.toString(16).padStart(64, "0");
/** The containers there are, as `box name: number of its id`. */
function boxesThere(m: Machine, boxes: Record<string, number>): void {
  const lines = Object.entries(boxes).map(([name, n]) => `${idOf(n)} paseo-agentbox-${name}\n`);
  writeFileSync(join(m.dir, "boxes-there"), lines.join(""));
}
const namesThere = (m: Machine) =>
  [...readFileSync(join(m.dir, "boxes-there"), "utf8").matchAll(/ paseo-agentbox-(\S+)$/gm)].map((match) => match[1]);
const boxFolder = (home: string, name: string) => join(defaultDataDir({ PASEO_HOME: home }), "boxes", name);
/** Writes the record of the box `name` of the project folder `project` into the Paseo home `home`. */
function recordOf(home: string, name: string, project: string | null, port = 47100): void {
  mkdirSync(boxFolder(home, name), { recursive: true });
  writeFileSync(join(boxFolder(home, name), "box.json"), JSON.stringify({ port, project, worktrees: null }));
}
const listFile = (m: Machine) => join(m.user, ".local", "lib", "paseo-box", "state", "boxes");
/** The project the record of `name` in PASEO_HOME names; undefined without a record. */
function projectIn(m: Machine, name: string): unknown {
  const file = join(boxFolder(m.paseoHome, name), "box.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { project: unknown }).project : undefined;
}
function run(m: Machine, args: string[]) {
  const r = setup(m, args);
  assert.equal(r.status, 0, r.stderr);
  return r;
}
/** The creation mark of `name` in PASEO_HOME; undefined without one. */
function markOf(m: Machine, name: string): string | undefined {
  const file = join(boxFolder(m.paseoHome, name), CREATING_FILE);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}
/** Box mode on, as a version before the list and the owners' file had it, with `change` made in it, and off again; off's result. */
function roundWithoutList(m: Machine, change: () => void) {
  run(m, onArgs(m));
  rmSync(listFile(m));
  rmSync(join(m.user, ".local", "lib", "paseo-box", "state", "box-homes"));
  change();
  return run(m, ["off"]);
}

test("setup B168: off removes every box made since on, by its id, the neutral one and one made anew too; the boxes from before stay", () => {
  const m = machine();
  boxesThere(m, { web: 1, api: 2 });
  mkdirSync(join(m.boxHomes, "shop"));
  run(m, onArgs(m));
  // In box mode: web deleted and made anew, shop and none made.
  boxesThere(m, { web: 3, api: 2, shop: 4, none: 5 });
  run(m, ["off"]);
  assert.deepEqual(namesThere(m), ["api"]);
  assert.ok(existsSync(join(m.boxHomes, "shop")), "the homes stay");
  const calls = m.calls();
  const removed = calls.findIndex((call) => call.startsWith("podman rm "));
  assert.ok(removed < calls.lastIndexOf(`systemctl --user start ${OLD_UNIT}`), calls.join("\n"));
});

test("setup B168: an on that fails after box mode started removes the boxes made meanwhile; one that cannot list the boxes puts everything back", () => {
  const m = machine();
  boxesThere(m, { web: 1 });
  writeFileSync(join(m.dir, "daemon-fails"), "");
  // The daemon makes the neutral box before setup sees that it does not stay up: here as PASEO_HOME is handed over.
  writeFileSync(join(m.dir, "on-chown"), `echo '${idOf(9)} paseo-agentbox-none' >> '${join(m.dir, "boxes-there")}'\n`);
  assert.notEqual(setup(m, onArgs(m)).status, 0);
  assert.deepEqual(namesThere(m), ["web"]);

  const n = machine();
  writeFileSync(join(n.dir, "ps-fails"), "");
  const r = setup(n, onArgs(n));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Box mode setup: everything is back;/m);
});

test("setup B168: a box that cannot be removed keeps off from nothing, and off says what to do", () => {
  const m = machine();
  boxesThere(m, {});
  run(m, onArgs(m));
  boxesThere(m, { none: 5 });
  writeFileSync(join(m.dir, "rm-fails"), "");
  const r = run(m, ["off"]);
  assert.match(r.stderr, /^Box mode setup: could not remove every box made in box mode;/m);
  assert.equal(m.calls().at(-1), `systemctl --user start ${OLD_UNIT}`);
});

test("setup B168: without the list off removes only the boxes recorded in the folder aside alone; one recorded in both, in none or unreadably stays and is named", () => {
  const m = machine();
  const at = (name: string) => join(m.projects, name);
  recordOf(m.paseoHome, "both", at("both"));
  const r = roundWithoutList(m, () => {
    boxesThere(m, { shop: 1, none: 2, both: 3, unknown: 4, broken: 5 });
    recordOf(m.paseoHome, "shop", at("shop"));
    recordOf(m.paseoHome, "none", null);
    recordOf(m.paseoHome, "broken", at("broken"));
    writeFileSync(join(boxFolder(m.paseoHome, "broken"), "box.json"), "{");
  });
  assert.deepEqual(namesThere(m), ["both", "unknown", "broken"]);
  assert.match(r.stdout, /these boxes stay, as setup cannot tell that box mode made them: both unknown broken\. /);
});

test("setup B168: on after the off of an older version, which left the boxes, removes them, and names each box home as no project's, with the way out", () => {
  const m = machine();
  roundWithoutList(m, () => {
    recordOf(m.paseoHome, "shop", join(m.projects, "shop"));
    recordOf(m.paseoHome, "none", null);
    mkdirSync(join(m.boxHomes, "shop"));
    mkdirSync(join(m.boxHomes, "none"));
  });
  // What the older off left.
  boxesThere(m, { shop: 1, none: 2 });
  const on = run(m, onArgs(m));
  assert.deepEqual(namesThere(m), []);
  assert.equal(projectIn(m, "shop"), undefined);
  assert.ok(
    on.stdout.includes(
      `These box homes stay in ${m.boxHomes}, but setup does not know their project, so no box gets them: shop. Where Create Box refuses such a name, rename the home (podman unshare mv -- ${m.boxHomes}/<name> ${m.boxHomes}/<name>-old), then choose Create Box.\n`,
    ),
    on.stdout,
  );
  assert.ok(existsSync(join(m.boxHomes, "shop")));
});

/** The owners' file: which project each box home belonged to as the last round ended. */
const ownersFile = (m: Machine) => join(m.user, ".local", "lib", "paseo-box", "homes");
/** One round of box mode with `args`, `change` made in it: the project `shop`'s record named after `on`, and the folder aside. */
function round(m: Machine, change: () => void = () => undefined, args = onArgs(m)) {
  run(m, args);
  assert.equal(existsSync(ownersFile(m)), false, "while box mode is on no file names an owner");
  const project = projectIn(m, "shop");
  change();
  return { project, aside: asideOf(m, run(m, ["off"])) };
}
/** Two project folders named shop, and a round in which the home shop is made for the first. */
function twoShops(m: Machine): [string, string] {
  const [a, b] = ["a", "b"].map((folder) => join(m.projects, folder, "shop")) as [string, string];
  round(m, () => {
    recordOf(m.paseoHome, "shop", a, 47105);
    mkdirSync(join(m.boxHomes, "shop"));
  });
  return [a, b];
}

test("setup B168: the next on gives a box home back to the project off noted, its box marked missing, also with the folder aside gone; off puts PASEO_HOME back as it was", () => {
  const m = machine();
  const [a] = twoShops(m);
  assert.deepEqual(JSON.parse(readFileSync(ownersFile(m), "utf8")), {
    [join(m.boxHomes, "shop")]: { project: a, port: 47105 },
  });
  assert.equal(statSync(ownersFile(m)).mode & 0o777, 0o600);
  const second = round(m, () => {
    assert.deepEqual(JSON.parse(readFileSync(join(boxFolder(m.paseoHome, "shop"), "box.json"), "utf8")), {
      port: 47105,
      project: a,
      worktrees: null,
    });
    // The first start makes the box: it is marked missing, as the plugin marks a box deleted without its data.
    assert.equal(markOf(m, "shop"), CREATE_MISSING);
  });
  assert.equal(projectIn(m, "shop"), undefined);
  rmSync(second.aside, { recursive: true });
  assert.equal(round(m).project, a);
});

test("setup B168: a home made anew for another project in a later round is that project's alone, whichever folders aside are gone", () => {
  const m = machine();
  const [a, b] = twoShops(m);
  const second = round(m, () => recordOf(m.paseoHome, "shop", b));
  assert.equal(second.project, a);
  const third = round(m);
  assert.equal(third.project, b);
  rmSync(second.aside, { recursive: true });
  assert.equal(round(m).project, b);
  rmSync(third.aside, { recursive: true });
  assert.equal(round(m).project, b);
});

test("setup B168: a home without a record as its round ended is no project's after it, also one an earlier round knew", () => {
  const m = machine();
  const [a] = twoShops(m);
  const second = round(m, () => writeFileSync(join(boxFolder(m.paseoHome, "shop"), "box.json"), "{"));
  assert.equal(second.project, a);
  assert.deepEqual(JSON.parse(readFileSync(ownersFile(m), "utf8")), {});
  assert.equal(round(m).project, undefined);
});

test("setup B168: an on that fails leaves the owners as they were, also with its folder aside gone, and what is recorded outside box mode names no owner", () => {
  const m = machine();
  const [a, b] = twoShops(m);
  const owners = readFileSync(ownersFile(m), "utf8");
  // Outside box mode the name is another project's.
  recordOf(m.paseoHome, "shop", b);
  for (const [fails, at] of [
    ["find-fails", "find the project of each box home"],
    ["daemon-fails", "start box mode"],
  ] as const) {
    writeFileSync(join(m.dir, fails), "");
    const failed = setup(m, onArgs(m));
    rmSync(join(m.dir, fails));
    assert.notEqual(failed.status, 0);
    assert.ok(failed.stderr.includes(`Box mode setup failed at: ${at}.`), failed.stderr);
    assert.equal(readFileSync(ownersFile(m), "utf8"), owners, at);
    rmSync(asideOf(m, { stdout: failed.stderr, stderr: "" }), { recursive: true });
  }
  assert.equal(round(m).project, a);
  assert.equal(projectIn(m, "shop"), b, "off puts PASEO_HOME back as it was");
});

test("setup B168: an owners' file that is a link, a pipe or not one, and a record in the home, give a box home to no project", () => {
  const cases: [string, (file: string, text: string) => void][] = [
    [
      "a link",
      (file, text) => {
        rmSync(file);
        writeFileSync(`${file}-elsewhere`, text);
        symlinkSync(`${file}-elsewhere`, file);
      },
    ],
    [
      "a pipe",
      (file) => {
        rmSync(file);
        execFileSync("mkfifo", [file]);
      },
    ],
    ["not JSON", (file) => writeFileSync(file, "{")],
    ["another folder's name", (file, text) => writeFileSync(file, text.replace("/a/shop", "/a/other"))],
    ["gone", (file) => rmSync(file)],
  ];
  for (const [label, change] of cases) {
    const m = machine();
    const [, b] = twoShops(m);
    // What a box can write: a record in its own home, by itself and where PASEO_HOME would hold it.
    writeFileSync(join(m.boxHomes, "shop", "box.json"), JSON.stringify({ port: 47100, project: b, worktrees: null }));
    recordOf(join(m.boxHomes, "shop"), "shop", b);
    change(ownersFile(m), readFileSync(ownersFile(m), "utf8"));
    run(m, onArgs(m));
    assert.equal(projectIn(m, "shop"), undefined, label);
  }
});

test("setup B168: the owners noted for one box homes' folder give no home in another one away", () => {
  const m = machine();
  twoShops(m);
  const other = join(dirname(m.boxHomes), "box-homes-2");
  mkdirSync(join(other, "shop"), { recursive: true });
  chmodSync(other, statSync(m.boxHomes).mode & 0o777);
  const otherArgs = onArgs(m).map((arg) => (arg === m.boxHomes ? other : arg));
  assert.equal(round(m, undefined, otherArgs).project, undefined);
  // The round with the other folder replaced the file whole.
  assert.equal(round(m).project, undefined);
});

test("setup B168: a box from before box mode made anew in it is marked missing after off and after the next on, so its next start makes it; one that is there is not", () => {
  const m = machine();
  boxesThere(m, { shop: 1, api: 2 });
  for (const name of ["shop", "api"]) recordOf(m.paseoHome, name, join(m.projects, name));
  run(m, onArgs(m));
  assert.deepEqual([markOf(m, "shop"), markOf(m, "api")], [undefined, undefined]);
  mkdirSync(join(m.boxHomes, "shop"));
  boxesThere(m, { shop: 3, api: 2 });
  run(m, ["off"]);
  assert.deepEqual(namesThere(m), ["api"]);
  assert.deepEqual([markOf(m, "shop"), markOf(m, "api")], [CREATE_MISSING, undefined]);
  run(m, onArgs(m));
  assert.equal(projectIn(m, "shop"), join(m.projects, "shop"));
  assert.deepEqual([markOf(m, "shop"), markOf(m, "api")], [CREATE_MISSING, undefined]);
});

test("setup B168: on makes up for an older off also after a start outside box mode met the names the boxes left hold", () => {
  const m = machine();
  const shop = join(m.projects, "shop");
  const records = () => {
    recordOf(m.paseoHome, "none", null);
    recordOf(m.paseoHome, "shop", shop);
  };
  roundWithoutList(m, () => {
    records();
    mkdirSync(join(m.boxHomes, "shop"));
  });
  boxesThere(m, { none: 1, shop: 2 });
  // Outside box mode Podman refused both for their names: each creation left its record and the mark.
  records();
  for (const name of ["none", "shop"]) writeFileSync(join(boxFolder(m.paseoHome, name), CREATING_FILE), CREATE_MISSING);
  run(m, onArgs(m));
  assert.deepEqual(namesThere(m), []);
  assert.equal(markOf(m, "none"), CREATE_MISSING);
});
