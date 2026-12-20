// box-mode/setup.sh, box mode's setup: its checks before anything changes, its steps, `on` and `off` run twice, and a
// failed start that puts everything back. Run with stand-ins for podman, systemctl and setpriv first in PATH and a
// stand-in for the kernel's files (BOX_MODE_SYS_ROOT), so it runs on any machine. The test user owns the data roots
// here, so the stand-in setpriv does not run a check as the boxes' user: it passes, or fails on the path
// STANDIN_BOX_FAILS names. What the boxes' user may read and write is checked for real in test/box-mode/setup.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PATCHED_FILES, paseoInstall } from "./box-mode-install";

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
  starter: string;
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
  const dir = mkdtempSync(join(tmpdir(), "pn06-setup-"));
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
[ "$1" = unshare ] || exit 99
shift
case "$1 $2 $3" in
  'stat -c %u:%g') echo 1001:1001; exit 0 ;;
esac
case "$1" in
  chown) [ ! -e '${join(dir, "on-chown")}' ] || sh '${join(dir, "on-chown")}'; exit 0 ;;
esac
exec "$@"
`,
  );
  executable(
    join(standIns, "systemctl"),
    `#!/bin/sh
printf 'systemctl %s\\n' "$*" >> '${log}'
case "$2" in
  cat) [ "$3" = '${OLD_UNIT}' ] ;;
  is-enabled) [ ! -e '${join(dir, "old-not-enabled")}' ] ;;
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
  mkdirSync(join(paseoHome, "plugin-settings", "agent-vault"), { recursive: true });
  writeFileSync(join(paseoHome, "config.json"), JSON.stringify({ version: 1, daemon: { listen: "127.0.0.1:1" } }));
  const data = join(dir, "data");
  const projects = join(data, "projects");
  const boxHomes = join(data, "box-homes");
  mkdirSync(projects, { recursive: true });
  mkdirSync(boxHomes);
  const starter = join(user, "box-enter");
  executable(starter, "#!/bin/sh\nexit 0\n");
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
    starter,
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
    "--box-starter",
    m.starter,
  ];
}

function setup(m: Machine, args: string[], env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(SETUP, args, { encoding: "utf8", env: { ...m.env, ...env }, timeout: 60_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** A copy of the plugin (box-mode/ and the program check) in `m`'s folder, to run setup.sh from. */
function pluginCopy(m: Machine): string {
  const copy = join(m.dir, "plugin");
  mkdirSync(join(copy, "server"), { recursive: true });
  cpSync(join(ROOT, "box-mode"), join(copy, "box-mode"), { recursive: true });
  cpSync(join(ROOT, "server", "program-check.ts"), join(copy, "server", "program-check.ts"));
  return copy;
}

const unitsDir = (m: Machine) => join(m.user, ".config", "systemd", "user");
const allocator = (m: Machine) => readFileSync(join(m.server, "dist", "server", "server", PATCHED_FILES[0]!), "utf8");
const patchedTexts = (m: Machine) =>
  PATCHED_FILES.map((file) => readFileSync(join(m.server, "dist", "server", "server", file), "utf8"));
const config = (m: Machine) => readFileSync(join(m.paseoHome, "config.json"), "utf8");

test("setup: on checks, copies, patches, writes the units, stops the old unit, hands PASEO_HOME over and starts box mode, in that order", () => {
  const m = machine();
  const r = setup(m, onArgs(m));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Box mode is on: the daemon runs as paseo-box-daemon\.service; /m);
  const lib = join(m.user, ".local", "lib", "paseo-box");
  // The copies and the CLI link.
  for (const file of [
    "paseo-daemon.sh",
    "paseo-daemon-ns.sh",
    "checks.sh",
    "paseo-cli.sh",
    "paseo-cli-ns.sh",
    "bin/git",
  ]) {
    assert.ok(existsSync(join(lib, "box-mode", file)), file);
  }
  assert.ok(existsSync(join(lib, "server", "program-check.ts")));
  assert.equal(readlinkSync(join(m.user, ".local", "bin", "paseo")), join(lib, "box-mode", "paseo-cli.sh"));
  assert.match(allocator(m), /BOX-MODE PATCH/);
  // The daemon's unit names the starter's arguments and the way into the box.
  const unit = readFileSync(join(unitsDir(m), "paseo-box-daemon.service"), "utf8");
  assert.match(
    unit,
    new RegExp(
      `^ExecStart=${lib}/box-mode/paseo-daemon\\.sh --home ${m.paseoHome} --root ${m.projects} --root ${m.boxHomes} --box-homes ${m.boxHomes} --paseo ${m.paseo} --podman-socket ${m.user}/\\.local/share/paseo-box/podman\\.sock --update-socket ${m.user}/\\.local/share/paseo-box/update\\.sock$`,
      "m",
    ),
  );
  assert.match(unit, new RegExp(`^Environment=AGENT_VAULT_BOX_STARTER=${m.starter}$`, "m"));
  for (const name of [
    "paseo-box-podman.socket",
    "paseo-box-podman.service",
    "paseo-box-updater.socket",
    "paseo-box-updater.service",
  ]) {
    assert.doesNotMatch(readFileSync(join(unitsDir(m), name), "utf8"), /@[A-Z]+@/, name);
  }
  const provider = JSON.parse(config(m)).agents.providers.claude;
  assert.deepEqual(provider.command, [m.starter, "--wrap", "--", "claude"]);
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
  assert.equal(config(m), `${JSON.stringify(JSON.parse(before.config), null, 2)}\n`);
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
  assert.equal(config(m), `${JSON.stringify(JSON.parse(before.config), null, 2)}\n`);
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
  (_m, args) => [...args, "--box-command", "/a b"],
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
    /^Box mode setup: \S+open-box-mode is not root's or yours alone to change, and setup runs as you; run the copy in ~\/\.local\/lib\/paseo-box\/box-mode; nothing was changed\.$/m,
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
    /^Box mode setup: \S+\/plugin\/box-mode is not root's or yours alone to change, and setup runs as you; install the plugin as your own user and run chmod -R go-w \S+\/plugin; nothing was changed\.$/m,
  );
  assert.equal(existsSync(join(m.user, ".local", "lib", "paseo-box")), false);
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
  // An update leaves the allocator as box mode patches it and changes another of the five files.
  const other = join(m.server, "dist", "server", "server", PATCHED_FILES[1]!);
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
  const other = join(m.server, "dist", "server", "server", PATCHED_FILES[1]!);
  writeFileSync(other, readFileSync(other, "utf8") + "\n// a newer Paseo\n");
  const reinstalled = [...before];
  reinstalled[1] = readFileSync(other, "utf8");
  PATCHED_FILES.forEach((file, i) => writeFileSync(join(m.server, "dist", "server", "server", file), reinstalled[i]!));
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
      "for (const [file, text] of out) writeFileSync(join(root, file), text);",
      "for (const [file, text] of out) { writeFileSync(join(root, file), text); process.exit(1); }",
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
refuses(
  "a credential file it cannot read",
  /^Box mode setup: cannot read the credential file \/nonexistent\/id; nothing was changed\.$/m,
  (m) =>
    writeFileSync(
      join(m.paseoHome, "plugin-settings", "agent-vault", "agent-vault.json"),
      JSON.stringify({ version: 1, values: { clientIdFile: "/nonexistent/id" } }),
    ),
);
