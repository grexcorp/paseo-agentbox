// `setup.sh off` cut off hard (kill -9) before, during and after each step that copies, moves or removes, then run
// again: PASEO_HOME comes back whole, with PASEO_HOME on LIB's file system and on another. Run on the stand-in host of
// test/box-mode-machine.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  executable,
  libDir,
  machine,
  type Machine,
  OLD_UNIT,
  onArgs,
  patchedTexts,
  REFUSED,
  setup,
  SETUP,
} from "./box-mode-machine";
import { tempDir } from "./temp-dir";

/** The files below `folder` with their contents, by path. */
function contents(folder: string): Record<string, string> {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return Object.fromEntries(
    files
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path.slice(folder.length + 1), readFileSync(path, "utf8")]),
  );
}

/** A host with PASEO_HOME in a folder of its own, on another file system than LIB with `other`. */
function host(other: boolean): Machine {
  const m = machine();
  const parent = other ? tempDir("paseo-off-cut-", "/dev/shm") : join(m.user, "data");
  if (!other) mkdirSync(parent);
  const home = join(parent, "paseo");
  cpSync(m.paseoHome, home, { recursive: true });
  m.paseoHome = home;
  mkdirSync(join(home, "agents"));
  for (let i = 0; i < 8; i++) writeFileSync(join(home, "agents", `chat-${i}.json`), `chat ${i}\n`);
  assert.equal(statSync(home).dev !== statSync(m.user).dev, other);
  return m;
}

/**
 * Stand-ins for cp, mv, rm and sync that count their calls and, at the call and moment the file `cut` names (`<call> before`,
 * `during` or `after`), kill setup.sh with all it started. During a copy or a removal half of the files are done.
 */
function cutAt(m: Machine): (point: string | null) => void {
  const [cut, count] = ["cut", "count"].map((name) => join(m.dir, name));
  for (const program of ["cp", "mv", "rm", "sync"])
    executable(
      join(m.dir, "stand-ins", program),
      `#!/bin/sh
[ -e '${cut}' ] || exec /bin/${program} "$@"
n=$(($(cat '${count}') + 1))
echo "$n" >'${count}'
read -r call moment <'${cut}'
echo '${program}' "$@" >>'${count}.met'
[ "$n" = "$call" ] || exec /bin/${program} "$@"
if [ "$moment" = after ]; then /bin/${program} "$@"; fi
if [ "$moment" = during ]; then
  case '${program}' in
    cp)
      /bin/cp "$@"
      for last; do :; done
      find "$last" -type f | sort | awk 'NR % 2' | xargs -d '\\n' /bin/rm -f -- ;;
    rm)
      for path; do
        case "$path" in /*) [ ! -d "$path" ] || find "$path" -type f | sort | awk 'NR % 2' | xargs -d '\\n' /bin/rm -f -- ;; esac
      done ;;
  esac
fi
kill -9 0
`,
    );
  return (point) => {
    rmSync(`${count}.met`, { force: true });
    writeFileSync(count!, "0\n");
    if (point === null) rmSync(cut!, { force: true });
    else writeFileSync(cut!, `${point}\n`);
  };
}

/** The copies of PASEO_HOME a run after a cut left in LIB. */
function keptCopies(m: Machine): string[] {
  const kept = join(libDir(m), "kept");
  if (!existsSync(kept)) return [];
  assert.equal(statSync(kept).mode & 0o077, 0, "the boxes' user reads no copy");
  return readdirSync(kept).map((name) => join(kept, name));
}

/**
 * What a power cut leaves cannot be made here, so the order is held: a copy is on the disk before the only whole one
 * gives up its name, a note before the step it names, and what was put in place before what it came from is removed.
 */
function assertOnDiskFirst(m: Machine, calls: string[], other: boolean) {
  const [state, parent] = [join(libDir(m), "state"), dirname(m.paseoHome)];
  const at = (what: string, matches: (call: string) => boolean, from = 0) => {
    const found = calls.findIndex((call, i) => i >= from && matches(call));
    assert.ok(found >= 0, `${what}, from call ${from} of:\n${calls.join("\n")}`);
    return found;
  };
  const synced = (folder: string) => (call: string) => call.startsWith("sync -f ") && call.split(" ").includes(folder);
  const between = (folder: string, from: number, to: number) => {
    const found = at(`sync of ${folder}`, synced(folder), from);
    assert.ok(found < to, `sync of ${folder} between call ${from} and ${to} of:\n${calls.join("\n")}`);
  };
  const aside = at("PASEO_HOME goes aside", (call) => call.startsWith(`mv -T -- ${m.paseoHome} `));
  between(state, 0, aside);
  const placed = at("PASEO_HOME comes back", (call) => call.startsWith("mv ") && call.endsWith(` ${m.paseoHome}`));
  if (other) {
    const copied = at("the copy beside", (call) => call.startsWith(`cp -a -- ${state}/home `));
    between(state, 0, copied);
    const went = at("the whole one gives up its name", (call) => call.endsWith(` ${state}/home.went`));
    // The note of which folder the copy is, before PASEO_HOME goes aside.
    between(parent, copied, aside);
    between(state, copied, aside);
    between(parent, placed, went);
    const removed = (call: string) => call.startsWith("rm ") && call.includes("home.went");
    assert.ok(at("home.went removed", removed) > went);
  }
  const patched = join(m.server, "dist", "server");
  const last = calls.findLastIndex((call) => call.startsWith("mv ") && call.includes(".box-mode-new"));
  assert.ok(last >= 0);
  between(
    patched,
    last,
    at("patch-backup removed", (call) => call.startsWith("rm ") && call.includes("patch-backup")),
  );
}

test("setup B189: on has what off puts PASEO_HOME back from on the disk before it changes PASEO_HOME", () => {
  const m = host(false);
  const config = readFileSync(join(m.paseoHome, "config.json"), "utf8");
  const met = join(m.dir, "count.met");
  cutAt(m)("0 never");
  // Each sync notes whether PASEO_HOME is still as it was.
  copyFileSync(join(m.paseoHome, "config.json"), join(m.dir, "config-before"));
  executable(
    join(m.dir, "stand-ins", "sync"),
    `#!/bin/sh\ncmp -s '${m.paseoHome}/config.json' '${m.dir}/config-before' && as=was || as=changed\necho "sync $* $as" >>'${met}'\n`,
  );
  const on = setup(m, onArgs(m));
  assert.equal(on.status, 0, on.stderr);
  assert.notEqual(readFileSync(join(m.paseoHome, "config.json"), "utf8"), config, "on changes PASEO_HOME");
  const calls = readFileSync(met, "utf8").trim().split("\n");
  const state = join(libDir(m), "state");
  const at = (call: string) => {
    const found = calls.indexOf(call);
    assert.ok(found >= 0, `${call} in:\n${calls.join("\n")}`);
    return found;
  };
  const synced = (from: number, to: number) =>
    assert.ok(
      calls.slice(from + 1, to).includes(`sync -f ${state} was`),
      `sync of ${state} between call ${from} and ${to} of:\n${calls.join("\n")}`,
    );
  // The state and the files `off` runs, before the first step only `off` puts back.
  synced(
    at(`mv -- ${state}/setup.env.new ${state}/setup.env`),
    at(`mv -- ${libDir(m)}/new/server ${libDir(m)}/server`),
  );
  // The list `off` tells the boxes of box mode by, before it gets its name: an empty one would make every box one of them.
  assert.equal(calls[at(`mv -- ${state}/boxes.new ${state}/boxes`) - 1], `sync -f ${state} was`, calls.join("\n"));
  // The copy, before it gets the name of the whole one, and that name, before anything in PASEO_HOME changes.
  const placed = at(`mv -T -- ${state}/home.new ${state}/home`);
  synced(at(`cp -a -- ${m.paseoHome} ${state}/home.new`), placed);
  synced(placed, calls.length);
});

for (const other of [false, true])
  test(`setup B189: off cut off at any step and run again puts PASEO_HOME back whole and names the folder aside, with it on ${other ? "another" : "the same"} file system`, () => {
    const m = host(other);
    const parent = dirname(m.paseoHome);
    const before = { home: contents(m.paseoHome), paseo: patchedTexts(m) };
    assert.equal(setup(m, onArgs(m)).status, 0);
    writeFileSync(join(m.paseoHome, "agents", "in-box-mode.json"), "a chat of box mode\n");
    // Box mode as `on` left it, put back before each cut.
    const kept = other ? join(tempDir("paseo-off-cut-kept-", "/dev/shm"), "kept") : "";
    const [user, keptUser] = [m.user, join(m.dir, "user-kept")];
    const copy = (from: string, to: string) => {
      rmSync(to, { recursive: true, force: true });
      assert.equal(spawnSync("/bin/cp", ["-a", "--", from, to]).status, 0);
    };
    copy(user, keptUser);
    if (other) copy(parent, kept);
    const cut = cutAt(m);
    const restore = () => {
      copy(keptUser, user);
      if (other) copy(kept, parent);
    };
    // One run that is not cut off names every call there is.
    cut("0 never");
    assert.equal(setup(m, ["off"]).status, 0);
    const calls = readFileSync(join(m.dir, "count.met"), "utf8").trim().split("\n");
    assert.ok(calls.length > 10, calls.join("\n"));
    assertOnDiskFirst(m, calls, other);
    for (const [i, call] of calls.entries()) {
      if (call.startsWith("sync ")) continue;
      // A rename has no middle.
      for (const moment of call.startsWith("mv ") ? ["before", "after"] : ["before", "during", "after"]) {
        const at = `${moment} ${call}`;
        restore();
        cut(`${i + 1} ${moment}`);
        // A group of its own, so the cut ends setup.sh and what it started, not the test.
        const first = spawnSync("setsid", ["-w", SETUP, "off"], { encoding: "utf8", env: m.env, timeout: 60_000 });
        assert.notEqual(first.status, 0, `${at}: cut off`);
        cut(null);
        const again = setup(m, ["off"]);
        assert.equal(again.status, 0, `${at}: ${again.stderr}`);
        const aside = readdirSync(parent).filter((name) => name !== basename(m.paseoHome) && name !== ".paseo");
        const found = { ...contents(m.paseoHome) };
        assert.deepEqual(found, before.home, `${at}: PASEO_HOME`);
        assert.equal(aside.length, 1, `${at}: beside PASEO_HOME: ${aside.join(", ")}`);
        const folder = join(parent, aside[0]!);
        assert.equal(readFileSync(join(folder, "agents", "in-box-mode.json"), "utf8"), "a chat of box mode\n", at);
        assert.ok(`${first.stdout}${again.stdout}`.includes(`lies in ${folder},`), `${at}: names ${folder}`);
        const handed = readFileSync(join(libDir(m), "handed"), "utf8").split("\n");
        assert.ok(handed.includes(join(folder, "agents")), `${at}: notes the folder aside`);
        assert.equal(statSync(folder).mode & 0o077, 0, `${at}: the folder aside is closed`);
        assert.deepEqual(patchedTexts(m), before.paseo, `${at}: Paseo's files`);
        for (const left of keptCopies(m)) assert.ok(again.stdout.includes(` ${left}:`), `${at}: names ${left}`);
        assert.equal(
          m
            .calls()
            .filter((call) => call.startsWith("systemctl"))
            .at(-1),
          `systemctl --user start ${OLD_UNIT}`,
        );
      }
    }
  });

test("setup B189: off without the room for the copy beside PASEO_HOME refuses, naming both sizes, and changes nothing", () => {
  const m = host(true);
  assert.equal(setup(m, onArgs(m)).status, 0);
  const calls = m.calls().length;
  const before = contents(m.paseoHome);
  executable(
    join(m.dir, "stand-ins", "df"),
    "#!/bin/sh\necho 'Filesystem 1-blocks Used Available Capacity Mounted on'\necho 'stand-in 100 90 10 90% /'\n",
  );
  const off = setup(m, ["off"]);
  assert.equal(off.status, REFUSED, off.stderr);
  assert.match(
    off.stderr,
    /^Box mode setup: there is no room to put PASEO_HOME back \(\d+ bytes\) in \/dev\/shm\/\S+ \(10 bytes free\); nothing was changed\.$/m,
  );
  assert.deepEqual(contents(m.paseoHome), before);
  assert.deepEqual(
    m
      .calls()
      .slice(calls)
      .filter((call) => call.startsWith("systemctl")),
    // Read alone: whether this shell reaches the user's systemd.
    ["systemctl --user show-environment"],
  );
});

/** Kills `off` at its first call of `program` with arguments matching the shell pattern, after the command `first`. */
function cutOff(m: Machine, program: string, pattern: string, first = ":") {
  const standIn = join(m.dir, "stand-ins", program);
  const met = join(m.dir, "cut-met");
  executable(
    standIn,
    `#!/bin/sh\ncase "$*" in ${pattern}) : >'${met}'; ${first}; kill -9 0 ;; esac\nexec /bin/${program} "$@"\n`,
  );
  const off = spawnSync("setsid", ["-w", SETUP, "off"], { encoding: "utf8", env: m.env, timeout: 60_000 });
  assert.notEqual(off.status, 0);
  assert.ok(existsSync(met), `${program} ${pattern} was met`);
  rmSync(standIn);
}

const [OLD_BOX, NEW_BOX] = ["a".repeat(64), "b".repeat(64)];

/** A host with box mode on and one box from before it. */
function withBox(): Machine {
  const m = host(true);
  writeFileSync(join(m.dir, "boxes-there"), `${OLD_BOX} paseo-old\n`);
  assert.equal(setup(m, onArgs(m)).status, 0);
  return m;
}

test("setup B189: off has its note that the boxes of box mode are gone on the disk before the old daemon runs, so a box made from then on is never taken for one of them", () => {
  const m = withBox();
  writeFileSync(join(m.dir, "boxes-there"), `${OLD_BOX} paseo-old\n${NEW_BOX} paseo-new\n`);
  const state = join(libDir(m), "state");
  // Each sync is a call among podman's and systemctl's, and says whether the note is there by then.
  executable(
    join(m.dir, "stand-ins", "sync"),
    `#!/bin/sh\n[ -e '${state}/boxes-went' ] && as=noted || as=not-yet\necho "sync $* $as" >>'${m.dir}/calls.log'\n`,
  );
  const before = m.calls().length;
  assert.equal(setup(m, ["off"]).status, 0);
  const calls = m.calls().slice(before);
  const removed = calls.findIndex((call) => call.startsWith("podman rm ") && call.includes(NEW_BOX));
  const started = calls.indexOf(`systemctl --user start ${OLD_UNIT}`);
  assert.ok(removed >= 0 && started > removed, calls.join("\n"));
  assert.ok(calls.slice(removed, started).includes(`sync -f ${state} noted`), calls.join("\n"));
});

test("setup B189: a box made after off was cut off at its end stays, also when off runs again or an on after it fails", () => {
  for (const gone of ["boxes-went", "setup.env"]) {
    const m = withBox();
    const lib = libDir(m);
    // The removal of LIB/state, wherever it lies by then, cut off once it took one of its files.
    const took = `for d in '${lib}'/state*; do /bin/rm -f "$d/${gone}"; done`;
    cutOff(m, "rm", `*'${join(lib, "server")}'*`, took);
    writeFileSync(join(m.dir, "boxes-there"), `${OLD_BOX} paseo-old\n${NEW_BOX} paseo-new\n`);
    assert.equal(setup(m, ["off"]).status, 0);
    writeFileSync(join(m.dir, "boxes-running"), `${NEW_BOX}\n`);
    writeFileSync(join(m.dir, "stop-fails"), "");
    assert.notEqual(setup(m, onArgs(m)).status, 0);
    assert.match(readFileSync(join(m.dir, "boxes-there"), "utf8"), new RegExp(NEW_BOX), gone);
  }
});

test("setup B189: off run again whose copy beside PASEO_HOME is gone puts the whole one back, and a PASEO_HOME made since aside", () => {
  for (const made of [false, true]) {
    const m = withBox();
    const [state, parent] = [join(libDir(m), "state"), dirname(m.paseoHome)];
    const before = contents(join(state, "home"));
    cutOff(m, "mv", `*-box-mode-back-*' ${m.paseoHome}'`);
    const copy = readdirSync(parent).find((name) => name.includes("-box-mode-back-"));
    rmSync(join(parent, copy!), { recursive: true });
    if (made) {
      mkdirSync(m.paseoHome);
      writeFileSync(join(m.paseoHome, "since.json"), "made since\n");
    }
    const off = setup(m, ["off"]);
    assert.equal(off.status, 0, off.stderr);
    assert.deepEqual(contents(m.paseoHome), before);
    const aside = readdirSync(parent).filter((name) => name.startsWith("paseo-box-mode-"));
    assert.equal(aside.length, made ? 2 : 1, aside.join(", "));
    for (const name of aside) assert.ok(off.stdout.includes(`lies in ${join(parent, name)},`), off.stdout);
    assert.equal(aside.filter((name) => existsSync(join(parent, name, "since.json"))).length, made ? 1 : 0);
  }
});

test("setup B189: off run again removes no copy in LIB it did not put back itself, and refuses while PASEO_HOME is not the one put back", () => {
  const m = withBox();
  const [state, parent] = [join(libDir(m), "state"), dirname(m.paseoHome)];
  const before = contents(join(state, "home"));
  cutOff(m, "rm", "*home.went*");
  // The disk of PASEO_HOME is not connected, then there is another PASEO_HOME.
  renameSync(parent, `${parent}-off`);
  for (const other of [false, true]) {
    if (other) mkdirSync(m.paseoHome, { recursive: true });
    const off = setup(m, ["off"]);
    assert.equal(off.status, REFUSED, off.stderr);
    assert.ok(off.stderr.includes(join(state, "home.went")), off.stderr);
    assert.deepEqual(contents(join(state, "home.went")), before);
  }
  rmSync(parent, { recursive: true });
  renameSync(`${parent}-off`, parent);
  writeFileSync(join(m.paseoHome, "since.json"), "a chat since\n");
  const off = setup(m, ["off"]);
  assert.equal(off.status, 0, off.stderr);
  assert.deepEqual(contents(m.paseoHome), { ...before, "since.json": "a chat since\n" });
  const kept = keptCopies(m);
  assert.equal(kept.length, 1);
  assert.deepEqual(contents(kept[0]!), before);
  assert.ok(off.stdout.includes(` ${kept[0]}:`), off.stdout);
});

test("setup B189: off run again once the old daemon runs stops none of its boxes", () => {
  const m = withBox();
  cutOff(m, "rm", "*home.went*");
  writeFileSync(join(m.dir, "boxes-running"), `${OLD_BOX}\n`);
  const calls = m.calls().length;
  assert.equal(setup(m, ["off"]).status, 0);
  assert.deepEqual(
    m
      .calls()
      .slice(calls)
      .filter((call) => call.startsWith("podman stop")),
    [],
  );
});
