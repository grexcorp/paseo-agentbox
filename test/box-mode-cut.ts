// Box mode's setup (box-mode/setup.sh) cut off hard at any of its steps, on the stand-in host of
// test/box-mode-machine.ts: what test/box-mode-off-cut.test.ts and test/box-mode-on-cut.test.ts share.
// Lists its folders with find, not readdir: they lie on the stand-in host alone, and a helper that calls readdir makes
// each test that imports it a tree check (scripts/tree-checks.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { executable, libDir, machine, type Machine, SETUP } from "./box-mode-machine";
import { tempDir } from "./temp-dir";

/** The paths below `folder` that find's `tests` take, sorted. */
export function pathsIn(folder: string, ...tests: string[]): string[] {
  const found = spawnSync("find", [folder, "-mindepth", "1", ...tests, "-print0"], { encoding: "utf8" });
  assert.equal(found.status, 0, found.stderr);
  return found.stdout.split("\0").slice(0, -1).sort();
}

/** The files below `folder` with their contents, by path. */
export function contents(folder: string): Record<string, string> {
  return Object.fromEntries(
    pathsIn(folder, "-type", "f").map((path) => [path.slice(folder.length + 1), readFileSync(path, "utf8")]),
  );
}

/** A host with PASEO_HOME in a folder of its own, on another file system than LIB with `other`. */
export function host(other: boolean): Machine {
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

/** The copies of PASEO_HOME a run after a cut left in LIB. */
export function keptCopies(m: Machine): string[] {
  const kept = join(libDir(m), "kept");
  if (!existsSync(kept)) return [];
  assert.equal(statSync(kept).mode & 0o077, 0, "the boxes' user reads no copy");
  return pathsIn(kept, "-maxdepth", "1");
}

/** setup.sh in a process group of its own, so a cut ends it and what it started, not the test. */
export const setupToCut = (m: Machine, args: string[]) =>
  spawnSync("setsid", ["-w", SETUP, ...args], { encoding: "utf8", env: m.env, timeout: 60_000 });

/** What a kill at one moment of one call leaves, kept while the run goes on. */
export interface Left {
  /** `<call> <moment>`, as `at` takes it, and the call itself. */
  point: string;
  call: string;
  /** What setup changes of the home folder (`changing`), as it was then. */
  folder: string;
  /** Podman's boxes (`boxes-there`), and how many calls the stand-ins of podman and systemctl had met. */
  boxes: string;
  met: number;
}

export interface Cuts {
  /** The next runs end by a kill at `point` (`<call> before`, `during` or `after`); null: they run through. */
  at(point: string | null): void;
  /** The calls since the last `at`, one line each. */
  calls(): string[];
  /**
   * Runs `run` once, uncut, and keeps what a kill would leave at every moment of each call from the first one with
   * LIB/state; the first of the list is the host before it.
   */
  keep(run: () => void): Left[];
  /** Makes the host as `left` was. */
  restore(left: Left): void;
}

/** What setup changes in the home folder of a host with PASEO_HOME in it (`host(false)`). */
export const changing = (m: Machine) => [
  ".config",
  ".local",
  relative(m.user, join(m.paseoHome, "..")),
  relative(m.user, join(m.server, "dist", "server")),
];

/**
 * Stand-ins for the programs of `counted` that count their calls, those whose arguments match the shell pattern given,
 * and cut setup.sh off at one of them: they kill it with all it started, or keep what the kill would leave. A kill loses
 * nothing a process wrote, so both leave the same files. During a copy or a removal half of the files are done. node's
 * own writes in the home folder are moments of its call too (`during.<n>`, a file half written, and `after.<n>`).
 * sync is counted and does nothing: only a power cut would need it.
 */
export function cuts(m: Machine, counted: Record<string, string> = { cp: "*", mv: "*", rm: "*", sync: "*" }): Cuts {
  const [cut, count, kept, moment, writes] = ["cut", "count", "kept", "moment.sh", "node-writes.mjs"].map((name) =>
    join(m.dir, name),
  ) as [string, string, string, string, string];
  const [met, boxes, log] = [`${count}.met`, join(m.dir, "boxes-there"), join(m.dir, "calls.log")];
  // moment.sh <call> <moment> <program> <its arguments>: what happens at a moment of a call.
  executable(
    moment,
    `#!/bin/sh
n=$1 moment=$2 program=$3 into=
shift 3
if [ -d '${kept}' ]; then
  [ "$n" = 0 ] || [ -d '${join(libDir(m), "state")}' ] || exit 0
  into='${kept}'/$n-$moment
  mkdir "$into"
  (cd '${m.user}' && /bin/cp -a --parents -- ${changing(m)
    .map((path) => `'${path}'`)
    .join(" ")} "$into")
  [ ! -e '${boxes}' ] || /bin/cp -- '${boxes}' "$into.boxes"
  wc -l <'${log}' >"$into.met"
  echo "$n $moment" >>'${kept}/points'
elif [ "$n $moment" != "$(cat '${cut}' 2>/dev/null)" ]; then
  exit 0
fi
if [ "$moment" = during ]; then
  [ "$program" != cp ] || { for last; do :; done; set -- "$last"; }
  for path; do
    # In what is kept, only what lies in the home folder.
    [ -z "$into" ] || case "$path" in '${m.user}'/*) path=$into\${path#'${m.user}'} ;; *) continue ;; esac
    case "$path" in /*) [ ! -e "$path" ] || find "$path" -type f | sort | awk 'NR % 2' | xargs -d '\\n' /bin/rm -f -- ;; esac
  done
fi
[ -n "$into" ] || kill -9 0
`,
  );
  writeFileSync(
    writes,
    `import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const { writeFileSync, readFileSync } = fs;
let steps = 0;
let inside = false;
const at = (moment) => {
  const done = spawnSync(${JSON.stringify(moment)}, [process.env.CUT_CALL, moment + "." + steps, "node"], { stdio: "inherit" });
  if (done.status !== 0) throw new Error("the moment " + moment + " was not met");
};
for (const name of ["writeFileSync", "cpSync", "renameSync", "rmSync"]) {
  const real = fs[name];
  fs[name] = (...args) => {
    const path = String(name === "cpSync" || name === "renameSync" ? args[1] : args[0]);
    if (inside || !path.startsWith(${JSON.stringify(`${m.user}/`)})) return real(...args);
    inside = true;
    steps++;
    real(...args);
    if (name === "writeFileSync" || name === "cpSync") {
      const whole = readFileSync(path);
      writeFileSync(path, whole.subarray(0, whole.length >> 1));
      at("during");
      writeFileSync(path, whole);
    }
    at("after");
    inside = false;
  };
}
syncBuiltinESMExports();
`,
  );
  for (const [program, pattern] of Object.entries(counted)) {
    const standIn = join(m.dir, "stand-ins", program);
    let real = `/bin/${program}`;
    if (existsSync(standIn)) renameSync(standIn, (real = `${standIn}-uncut`));
    if (program === "sync") real = ":";
    else real = `'${real}'`;
    executable(
      standIn,
      `#!/bin/sh
run() { ${real} "$@"; }
[ -e '${cut}' ] || [ -d '${kept}' ] || { run "$@"; exit; }
case "$*" in ${pattern}) ;; *) run "$@"; exit ;; esac
n=$(($(cat '${count}') + 1))
echo "$n" >'${count}'
echo '${program}' "$@" >>'${met}'
'${moment}' "$n" before '${program}' "$@"
case '${program}' in rm) '${moment}' "$n" during rm "$@" ;; esac
${program === "node" ? `export CUT_CALL="$n"\nset -- --import '${writes}' "$@"\n` : ""}run "$@"
code=$?
case '${program}' in cp) '${moment}' "$n" during cp "$@" ;; esac
'${moment}' "$n" after '${program}' "$@"
exit "$code"
`,
    );
  }
  const at = (point: string | null) => {
    rmSync(met, { force: true });
    writeFileSync(count, "0\n");
    if (point === null) rmSync(cut, { force: true });
    else writeFileSync(cut, `${point}\n`);
  };
  const calls = () => readFileSync(met, "utf8").trim().split("\n");
  return {
    at,
    calls,
    keep(run) {
      at(null);
      mkdirSync(kept);
      assert.equal(spawnSync(moment, ["0", "before", "setup.sh"]).status, 0);
      run();
      const done = `${kept}-done`;
      renameSync(kept, done);
      const all = calls();
      return readFileSync(join(done, "points"), "utf8")
        .trim()
        .split("\n")
        .map((point) => {
          const folder = join(done, point.replace(" ", "-"));
          return {
            point,
            call: all[Number(point.split(" ")[0]) - 1] ?? "the start",
            folder,
            boxes: existsSync(`${folder}.boxes`) ? readFileSync(`${folder}.boxes`, "utf8") : "",
            met: Number(readFileSync(`${folder}.met`, "utf8")),
          };
        });
    },
    restore({ folder, boxes: there }) {
      for (const path of changing(m)) rmSync(join(m.user, path), { recursive: true, force: true });
      assert.equal(spawnSync("/bin/cp", ["-a", "--", `${folder}/.`, m.user]).status, 0);
      writeFileSync(boxes, there);
    },
  };
}
