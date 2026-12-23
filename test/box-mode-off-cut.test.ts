// `setup.sh off` cut off hard (kill -9) before, during and after each step that copies, moves or removes, then run
// again: PASEO_HOME comes back whole, with PASEO_HOME on LIB's file system and on another. Run on the stand-in host of
// test/box-mode-machine.ts.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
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
function host(t: TestContext, other: boolean): Machine {
  const m = machine();
  const parent = other ? mkdtempSync("/dev/shm/paseo-off-cut-") : join(m.user, "data");
  if (other) t.after(() => rmSync(parent, { recursive: true, force: true }));
  else mkdirSync(parent);
  const home = join(parent, "paseo");
  cpSync(m.paseoHome, home, { recursive: true });
  m.paseoHome = home;
  mkdirSync(join(home, "agents"));
  for (let i = 0; i < 8; i++) writeFileSync(join(home, "agents", `chat-${i}.json`), `chat ${i}\n`);
  assert.equal(statSync(home).dev !== statSync(m.user).dev, other);
  return m;
}

/**
 * Stand-ins for cp, mv and rm that count their calls and, at the call and moment the file `cut` names (`<call> before`,
 * `during` or `after`), kill setup.sh with all it started. During a copy or a removal half of the files are done.
 */
function cutAt(m: Machine): (point: string | null) => void {
  const [cut, count] = ["cut", "count"].map((name) => join(m.dir, name));
  for (const program of ["cp", "mv", "rm"])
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

for (const other of [false, true])
  test(`setup B189: off cut off at any step and run again puts PASEO_HOME back whole and names the folder aside, with it on ${other ? "another" : "the same"} file system`, (t) => {
    const m = host(t, other);
    const parent = dirname(m.paseoHome);
    const before = { home: contents(m.paseoHome), paseo: patchedTexts(m) };
    assert.equal(setup(m, onArgs(m)).status, 0);
    writeFileSync(join(m.paseoHome, "agents", "in-box-mode.json"), "a chat of box mode\n");
    // Box mode as `on` left it, put back before each cut.
    const kept = `${parent}-kept`;
    if (other) t.after(() => rmSync(kept, { recursive: true, force: true }));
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
    for (const [i, call] of calls.entries()) {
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

test("setup B189: off without the room for the copy beside PASEO_HOME refuses, naming both sizes, and changes nothing", (t) => {
  const m = host(t, true);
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
    [],
  );
});
