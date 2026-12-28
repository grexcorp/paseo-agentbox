// A stand-in host for box mode's setup (box-mode/setup.sh): a Paseo install, stand-ins for podman, systemctl, setpriv and
// node, and what the tests read from it. Shared by test/box-mode-setup.test.ts and test/box-mode-update.test.ts.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BOX_HOME } from "../server/podman-boxes";
import { PATCHED_FILES, paseoInstall } from "./box-mode-install";
import { installDir } from "./install-dir";

export const ROOT = join(import.meta.dirname, "..");
export const SETUP = join(ROOT, "box-mode", "setup.sh");
export const REFUSED = 78;
export const OLD_UNIT = "paseo-old.service";

export interface Machine {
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

export function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/**
 * A stand-in host with a Paseo install of the user's (not patched) under `npmPrefix` in the home folder, its daemon run
 * by OLD_UNIT.
 */
export function machine(npmPrefix = ".npm-global"): Machine {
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
    case " $* " in *' -a '*) cut -d' ' -f1,2 '${join(dir, "boxes-there")}' 2>/dev/null; exit 0 ;; esac
    [ ! -e '${join(dir, "boxes-running")}' ] || cat '${join(dir, "boxes-running")}'; exit 0 ;;
  rm)
    [ ! -e '${join(dir, "rm-fails")}' ] || exit 125
    shift 3
    for id; do sed -i "/^$id /d" '${join(dir, "boxes-there")}'; done
    exit 0 ;;
  # The home on the host the container of the last argument mounts, the third word of its line: empty without one.
  container)
    [ ! -e '${join(dir, "inspect-fails")}' ] || exit 125
    case "$2 $*" in inspect*'"${BOX_HOME}"'*) ;; *) exit 99 ;; esac
    for id; do :; done
    grep -q "^$id " '${join(dir, "boxes-there")}' || exit 125
    sed -n "s/^$id [^ ]* *//p" '${join(dir, "boxes-there")}'; exit 0 ;;
  stop) [ ! -e '${join(dir, "stop-fails")}' ]; exit ;;
  unshare) shift ;;
  *) exit 99 ;;
esac
# Paseo's CLI as the boxes' user (paseo-cli.sh), which the real one refuses in the test user's own PASEO_HOME.
case "$1" in */paseo-cli-ns.sh) shift 4; exec sh '${join(dir, "plugin-cli")}' "$@" ;; esac
case "$1 $2 $3" in
  'stat -c %u:%g') echo 1001:1001; exit 0 ;;
esac
case "$1" in
  chown) [ ! -e '${join(dir, "on-chown")}' ] || sh '${join(dir, "on-chown")}'; exit 0 ;;
esac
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
# A shell without the user's systemd: no call reaches it.
[ ! -e '${join(dir, "no-bus")}' ] || { echo 'Failed to connect to bus: No medium found' >&2; exit 1; }
# The old unit's file as systemd has it once the test names its place in old-unit-file: without it nothing finds the
# unit, and disable takes away a link to it.
if [ -e '${join(dir, "old-unit-file")}' ]; then
  file=$(cat '${join(dir, "old-unit-file")}')
  case "$2 $*" in
    'disable '*'${OLD_UNIT}'*) [ ! -L "$file" ] || rm -- "$file" ;;
    'cat '*'${OLD_UNIT}'* | 'enable '*'${OLD_UNIT}'* | 'start '*'${OLD_UNIT}'*)
      [ -e "$file" ] || { echo "Unit ${OLD_UNIT} does not exist." >&2; exit 1; } ;;
  esac
fi
case "$2" in
  cat) [ "$3" = '${OLD_UNIT}' ] ;;
  is-enabled) [ ! -e '${join(dir, "old-not-enabled")}' ] ;;
  show) [ "$3 $4" != '${OLD_UNIT} --property=ControlGroup' ] || [ ! -e '${join(dir, "old-cgroup")}' ] || cat '${join(dir, "old-cgroup")}' ;;
  is-active) [ ! -e '${join(dir, "daemon-fails")}' ] && [ ! -e '${join(dir, "daemon-down")}' ] ;;
  enable)
    # A daemon that does not run (daemon-down) does once box mode's units are started.
    case "$*" in *paseo-box-daemon.service*) rm -f -- '${join(dir, "daemon-down")}' ;; esac
    case "$*" in *'${OLD_UNIT}'*) [ ! -e '${join(dir, "enable-fails")}' ] ;; esac ;;
  start) case "$*" in *'${OLD_UNIT}'*) [ ! -e '${join(dir, "old-fails")}' ] ;; esac ;;
  *) exit 0 ;;
esac
`,
  );
  executable(
    join(standIns, "setpriv"),
    `#!/bin/sh
case "$1" in
  --version) echo "setpriv from util-linux 2.41.5"; exit 0 ;;
  --landlock-access | --no-new-privs) exit 0 ;;
esac
# The starter's check of Paseo's config, as the boxes' user: for real.
case "$*" in *paseo-tools.mjs*) shift 5; exec "$@" ;; esac
# A check as the boxes' user: passes, unless the test names the path it fails on.
if [ -n "\${STANDIN_BOX_FAILS:-}" ]; then echo "$STANDIN_BOX_FAILS"; exit 1; fi
exit 0
`,
  );
  // node behind a script of its own in the stand-ins' folder: the real one may lie below a folder others may write
  // (/opt on GitHub's runners), which setup refuses.
  executable(join(standIns, "node"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
  const prefix = join(user, npmPrefix);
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
    PATH: `${join(user, ".local", "lib", "paseo-box", "cli")}:${join(prefix, "bin")}:${standIns}:${dirname(process.execPath)}:/usr/bin:/bin`,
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

export function onArgs(m: Machine): string[] {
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

export function setup(m: Machine, args: string[], env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(SETUP, args, { encoding: "utf8", env: { ...m.env, ...env }, timeout: 60_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/**
 * A copy of the plugin's files setup.sh reads at `to`: box-mode/, and server/ and shared/ (the program check and the
 * preview base's rule it copies into LIB, the own starter's module neutral-start.sh builds with what it imports).
 */
export function copyPlugin(to: string): string {
  for (const folder of ["box-mode", "server", "shared"])
    cpSync(join(ROOT, folder), join(to, folder), { recursive: true });
  for (const file of ["package.json", "paseo-plugin.json"]) cpSync(join(ROOT, file), join(to, file));
  return to;
}

export const libDir = (m: Machine) => join(m.user, ".local", "lib", "paseo-box");
/** The folder of the CLI wrapper's link, and nothing else. */
export const cliFolder = (m: Machine) => join(libDir(m), "cli");
export const unitsDir = (m: Machine) => join(m.user, ".config", "systemd", "user");
export const allocator = (m: Machine) => readFileSync(join(m.server, "dist", "server", PATCHED_FILES[0]!), "utf8");
export const patchedTexts = (m: Machine) =>
  PATCHED_FILES.map((file) => readFileSync(join(m.server, "dist", "server", file), "utf8"));
export const config = (m: Machine) => readFileSync(join(m.paseoHome, "config.json"), "utf8");
