// The way back from box mode where the host is not as `on` found it: the old unit's file a link, a shell without the
// user's systemd, a disk that is full, `off` cut off, the network guard still on; and what `on` looks at first so there
// is one. Run on the stand-in host of test/box-mode-machine.ts; `off` cut off at each step: test/box-mode-off-cut.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  config,
  executable,
  libDir,
  type Machine,
  machine,
  OLD_UNIT,
  onArgs,
  patchedTexts,
  REFUSED,
  setup,
  unitsDir,
} from "./box-mode-machine";
import { tempDir } from "./temp-dir";

const state = (m: Machine) => join(libDir(m), "state");
const mark = (m: Machine, name: string, text = "") => writeFileSync(join(m.dir, name), text);
const unmark = (m: Machine, name: string) => rmSync(join(m.dir, name));
/** Calls since call `from` that change what runs. */
const changes = (m: Machine, from: number) =>
  m
    .calls()
    .slice(from)
    .filter((call) =>
      /systemctl --user (start|stop|enable|disable|daemon-reload|reset-failed)|podman (stop|rm)|chown/.test(call),
    );

/** Makes the old unit's file a link in the units' folder to `target`, as `systemctl --user link` or `enable <path>` does. */
function linkedOldUnit(m: Machine, target = join(m.user, "services", OLD_UNIT)): string {
  const link = join(unitsDir(m), OLD_UNIT);
  mkdirSync(join(m.user, "services"));
  mkdirSync(unitsDir(m), { recursive: true });
  writeFileSync(join(m.user, "services", OLD_UNIT), "[Service]\nExecStart=/bin/true\n");
  symlinkSync(target, link);
  mark(m, "old-unit-file", link);
  return link;
}

for (const [what, target] of [
  ["a link", undefined],
  ["a relative link", `../../../services/${OLD_UNIT}`],
] as const)
  test(`setup: off puts back an old unit whose file is ${what}, which its disable took away, and starts it`, () => {
    const m = machine();
    const link = linkedOldUnit(m, target);
    const was = readlinkSync(link);
    assert.equal(setup(m, onArgs(m)).status, 0);
    assert.equal(existsSync(link), false, "disabled while box mode is on");
    const off = setup(m, ["off"]);
    assert.equal(off.status, 0, off.stderr);
    assert.equal(readlinkSync(link), was);
    assert.equal(m.calls().at(-1), `systemctl --user start ${OLD_UNIT}`);
    assert.equal(existsSync(state(m)), false);
  });

test("setup: an on that fails puts back an old unit whose file is a link too", () => {
  const m = machine();
  const link = linkedOldUnit(m);
  mark(m, "daemon-fails");
  const on = setup(m, onArgs(m));
  assert.notEqual(on.status, 0);
  assert.match(on.stderr, /^Box mode setup: everything is back; the daemon runs as paseo-old\.service again\.$/m);
  assert.ok(existsSync(link));
});

test("setup: off starts an old unit that systemd does not enable again, and says so", () => {
  const m = machine();
  assert.equal(setup(m, onArgs(m)).status, 0);
  mark(m, "enable-fails");
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.match(
    off.stdout,
    /^systemctl could not enable paseo-old\.service again, so it does not start by itself after a reboot; .*$/m,
  );
  assert.equal(m.calls().at(-1), `systemctl --user start ${OLD_UNIT}`);
});

test("setup: off refuses, changing nothing, while the old unit is gone, also the file its link led to", () => {
  const m = machine();
  linkedOldUnit(m);
  assert.equal(setup(m, onArgs(m)).status, 0);
  const file = join(m.user, "services", OLD_UNIT);
  const text = readFileSync(file, "utf8");
  rmSync(file);
  const calls = m.calls().length;
  const off = setup(m, ["off"]);
  assert.equal(off.status, REFUSED);
  assert.match(
    off.stderr,
    /^Box mode setup: the user unit paseo-old\.service, which ran the daemon before, is not there any more; put its file back, then run off again; nothing was changed\.$/m,
  );
  assert.deepEqual(changes(m, calls), []);
  writeFileSync(file, text);
  assert.equal(setup(m, ["off"]).status, 0);
});

test("setup: on, off and update refuse in a shell without your systemd, naming it, and change nothing", () => {
  const m = machine();
  const no = (what: string) =>
    new RegExp(
      `^Box mode setup: this shell does not reach your user's systemd \\(systemctl --user\\), as one opened with sudo or su does not; log in as .+ and run ${what} again there; nothing was changed\\.$`,
      "m",
    );
  mark(m, "no-bus");
  const before = config(m);
  const on = setup(m, onArgs(m));
  assert.equal(on.status, REFUSED);
  assert.match(on.stderr, no("on"));
  assert.equal(existsSync(libDir(m)), false);
  unmark(m, "no-bus");
  assert.equal(setup(m, onArgs(m)).status, 0);
  writeFileSync(join(m.paseoHome, "made-in-box-mode"), "");
  mark(m, "no-bus");
  const calls = m.calls().length;
  for (const how of ["off", "update"]) {
    const r = setup(m, [how]);
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, no(how));
  }
  assert.deepEqual(changes(m, calls), []);
  assert.ok(existsSync(join(m.paseoHome, "made-in-box-mode")), "box mode's PASEO_HOME stays in its place");
  unmark(m, "no-bus");
  assert.equal(setup(m, ["off"]).status, 0);
  assert.equal(config(m), before);
});

test("setup: an on that ran out of room while it copied PASEO_HOME removes that copy first, so everything goes back", () => {
  const m = machine();
  const before = patchedTexts(m);
  const part = join(state(m), "home.new");
  // From the copy of PASEO_HOME on nothing can be written in the home folder, for as long as the part of it lies there.
  executable(
    join(m.dir, "stand-ins", "cp"),
    `#!/bin/sh
for to; do :; done
full() { echo "cp: error writing '$to': No space left on device" >&2; exit 1; }
case "$to" in
  '${part}') mkdir "$to" && echo part >"$to/part"; full ;;
  '${m.user}'/*) [ ! -d '${part}' ] || { : >"$to"; full; } ;;
esac
exec /bin/cp "$@"
`,
  );
  const on = setup(m, onArgs(m));
  assert.notEqual(on.status, 0);
  assert.match(on.stderr, /^Box mode setup failed at: copy PASEO_HOME into \S+\. Putting everything back\.$/m);
  assert.match(on.stderr, /^Box mode setup: everything is back; the daemon runs as paseo-old\.service again\.$/m);
  assert.deepEqual(patchedTexts(m), before);
  assert.equal(existsSync(state(m)), false);
});

/** Moves `m`'s PASEO_HOME to another file system than LIB's. */
function onOtherDisk(m: Machine): string {
  const disk = tempDir("paseo-way-back-", "/dev/shm");
  cpSync(m.paseoHome, join(disk, "paseo"), { recursive: true });
  m.paseoHome = join(disk, "paseo");
  return disk;
}
/** Has df say of every folder below `path` that `free` bytes of the disk `name` are free there. */
function dfSays(m: Machine, disks: [path: string, name: string, free: number][]): void {
  const cases = disks.map(([path, name, free]) => `'${path}'*) echo '${name} 9000000000 0 ${free} 1% /' ;;`).join("\n");
  executable(
    join(m.dir, "stand-ins", "df"),
    `#!/bin/sh\necho 'Filesystem 1-blocks Used Available Capacity Mounted on'\nfor of; do case "$of" in\n-*) ;;\n${cases}\n*) exit 1 ;; esac; done\n`,
  );
}
/** What `on` leaves free beside a copy of PASEO_HOME. */
const SPARE = 32 * 1024 * 1024;

test("setup: on refuses without some room left once PASEO_HOME is copied, which its last steps and the way back need", () => {
  const m = machine();
  const says = (free: number) => dfSays(m, [[m.dir, "/dev/one", free]]);
  const size = Number(/\((\d+) bytes/.exec((says(1), setup(m, onArgs(m)).stderr))![1]);
  says(size + SPARE);
  const on = setup(m, onArgs(m));
  assert.equal(on.status, REFUSED);
  assert.match(on.stderr, /^Box mode setup: there is no room for a copy of PASEO_HOME /m);
  says(size + SPARE + 1);
  const again = setup(m, onArgs(m));
  assert.equal(again.status, 0, again.stderr);
});

test("setup: on refuses without the room beside a PASEO_HOME on another disk that off needs to put it back", () => {
  const m = machine();
  const disk = onOtherDisk(m);
  dfSays(m, [
    [m.user, "/dev/one", 8_000_000_000],
    [disk, "/dev/two", 10],
  ]);
  const refuses = () => {
    const on = setup(m, onArgs(m));
    assert.equal(on.status, REFUSED);
    assert.match(
      on.stderr,
      /^Box mode setup: there is no room beside PASEO_HOME \S+ for a copy of it \(\d+ bytes, and 32 MiB to spare; 10 bytes free\), which off needs to put it back, as it lies on another file system than \S+; nothing was changed\.$/m,
    );
    assert.equal(existsSync(libDir(m)), false);
  };
  refuses();
  // Two file systems without an id are not one.
  executable(
    join(m.dir, "stand-ins", "stat"),
    `#!/bin/sh\nPATH=/usr/bin:/bin\ncase "$1 $3" in '-f %i') echo 0 ;; *) exec stat "$@" ;; esac\n`,
  );
  refuses();
});

test("setup: on refuses without the room for two copies where PASEO_HOME and LIB are two mounts of one disk, also a bind mount", () => {
  const m = machine();
  const disk = join(m.dir, "bound");
  mkdirSync(disk);
  cpSync(m.paseoHome, join(disk, "paseo"), { recursive: true });
  m.paseoHome = join(disk, "paseo");
  // What the kernel answers across two mounts, also of one disk.
  executable(
    join(m.dir, "stand-ins", "ln"),
    `#!/bin/sh
for to; do :; done
case "$1 $to" in
  -s*) ;;
  *' ${disk}/'*) echo "ln: failed to create hard link '$to': Invalid cross-device link" >&2; exit 1 ;;
esac
exec /bin/ln "$@"
`,
  );
  const says = (free: number) => dfSays(m, [[m.dir, "/dev/one", free]]);
  const size = Number(/\((\d+) bytes/.exec((says(1), setup(m, onArgs(m)).stderr))![1]);
  says(2 * size + SPARE + 1);
  const checked = setup(m, onArgs(m));
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(setup(m, ["off"]).status, 0);
  says(size + SPARE + 1);
  const on = setup(m, onArgs(m));
  assert.equal(on.status, REFUSED);
  assert.match(
    on.stderr,
    /^Box mode setup: there is no room for two copies of PASEO_HOME \S+ \(\d+ bytes each, and 32 MiB to spare; \d+ bytes free\), one in \S+ and the one off puts back beside it; nothing was changed\.$/m,
  );
});

test("setup: after an off that was cut off, on and update name the way out, and off ends it", () => {
  const m = machine();
  mark(m, "boxes-running", "abc123\n");
  assert.equal(setup(m, onArgs(m)).status, 0);
  const podman = join(m.dir, "stand-ins", "podman");
  const text = readFileSync(podman, "utf8");
  // Ctrl+C while off stops a box.
  writeFileSync(podman, text.replace("  stop) ", "  stop) kill -INT $PPID; exit 0 ;;\n  never) "));
  assert.notEqual(setup(m, ["off"]).status, 0);
  writeFileSync(podman, text);
  for (const args of [onArgs(m), ["update"]]) {
    const r = setup(m, args);
    assert.equal(r.status, REFUSED, r.stdout);
    assert.match(
      r.stderr,
      /^Box mode setup: an earlier setup stopped halfway; run \S+\/box-mode\/setup\.sh off first; nothing was changed\.$/m,
    );
  }
  assert.ok(existsSync(join(state(m), "halfway")), "the app reads this");
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(existsSync(state(m)), false);
  assert.equal(setup(m, onArgs(m)).status, 0);
});

test("setup: off keeps the network guard's script while the guard is on, and names the command that ends it", () => {
  const m = machine();
  const script = join(libDir(m), "box-mode", "net-guard.sh");
  assert.equal(setup(m, onArgs(m)).status, 0);
  const text = readFileSync(script, "utf8");
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.match(
    off.stdout,
    new RegExp(
      `^Box mode's network guard is still on: end it with sudo ${script} off, then remove ${libDir(m)}/box-mode\\.$`,
      "m",
    ),
  );
  assert.equal(readFileSync(script, "utf8"), text);
  assert.equal(existsSync(join(libDir(m), "box-mode", "setup.sh")), false, "nothing else of box mode stays");
  assert.match(setup(m, ["off"]).stdout, /^Box mode is not set up by this setup /m);
  // With the guard off nothing stays.
  assert.equal(setup(m, onArgs(m)).status, 0);
  mark(m, "net-guard-off");
  const again = setup(m, ["off"]);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /network guard/);
  assert.equal(existsSync(join(libDir(m), "box-mode")), false);
});
