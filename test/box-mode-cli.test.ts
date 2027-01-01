// box-mode/paseo-cli.sh, Paseo's CLI for the host user in box mode: what it hands to `paseo`. Run with stand-ins for
// podman (enters no namespace, runs the rest), setpriv (writes down its options, runs the rest) and paseo (writes its
// arguments and environment as JSON) first in PATH, so it runs on any machine, also without Podman. Against the real
// daemon in a real box: "box mode: the host user's paseo ..." in test/box-mode/files.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "./temp-dir";

const WRAPPER = join(import.meta.dirname, "..", "box-mode", "paseo-cli.sh");
/** The exit code of every refused run (EX_CONFIG), as the daemon's starter. */
const REFUSED = 78;
/** An argument a shell would split, expand or glob, if any shell read it. */
const AWKWARD = ["send", "agent 1", "costs $HOME and $(id) and `id`", "*", "", "--home", "/elsewhere", "a\nb", "'\""];

interface Machine {
  dir: string;
  bin: string;
  home: string;
  record: string;
  setprivLog: string;
}

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A stand-in machine: podman, setpriv and paseo in `bin`, a PASEO_HOME of this test's user. */
function machine(): Machine {
  assert.ok(existsSync(WRAPPER), `the wrapper ${WRAPPER} is missing`);
  const dir = tempDir("pn04-cli-");
  const bin = join(dir, "bin");
  const home = join(dir, "paseo-home");
  mkdirSync(bin);
  mkdirSync(home);
  const record = join(dir, "paseo-saw.json");
  const setprivLog = join(dir, "setpriv-saw");
  // Real podman puts variables of its own in the environment: one stands for them.
  executable(
    join(bin, "podman"),
    `#!/bin/sh\n[ "$1" = unshare ] || exit 99\nshift\nexport _CONTAINERS_USERNS_CONFIGURED=done\nexec "$@"\n`,
  );
  executable(
    join(bin, "setpriv"),
    [
      "#!/bin/sh",
      `: > '${setprivLog}'`,
      "while [ $# -gt 0 ]; do",
      '  case "$1" in',
      `    --reuid | --regid) printf '%s %s\\n' "$1" "$2" >> '${setprivLog}'; shift 2 ;;`,
      `    --*) printf '%s\\n' "$1" >> '${setprivLog}'; shift ;;`,
      "    *) break ;;",
      "  esac",
      "done",
      'exec "$@"',
      "",
    ].join("\n"),
  );
  executable(
    join(bin, "paseo"),
    `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env }));\n`,
  );
  return { dir, bin, home, record, setprivLog };
}

function run(
  m: Machine,
  args: string[],
  env: Record<string, string | undefined>,
): { status: number | null; stderr: string; saw?: { argv: string[]; env: Record<string, string> }; setpriv: string } {
  const r = spawnSync(WRAPPER, args, {
    encoding: "utf8",
    env: { PATH: `${m.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: m.dir, ...env },
  });
  const saw = existsSync(m.record)
    ? (JSON.parse(readFileSync(m.record, "utf8")) as { argv: string[]; env: Record<string, string> })
    : undefined;
  const setpriv = existsSync(m.setprivLog) ? readFileSync(m.setprivLog, "utf8") : "";
  return { status: r.status, stderr: r.stderr, saw, setpriv };
}

test("paseo cli: every argument reaches paseo unchanged, a space, a $ and an empty one too", () => {
  const m = machine();
  const r = run(m, AWKWARD, { PASEO_HOME: m.home });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.saw?.argv, AWKWARD);
});

test("paseo cli: paseo runs as the owner of PASEO_HOME, with no new privileges and no other groups", () => {
  const m = machine();
  const r = run(m, ["ls", "--json"], { PASEO_HOME: m.home });
  assert.equal(r.status, 0, r.stderr);
  const owner = statSync(m.home);
  assert.equal(r.setpriv, `--reuid ${owner.uid}\n--regid ${owner.gid}\n--clear-groups\n--no-new-privs\n`);
});

test("paseo cli: paseo gets PASEO_HOME, PATH, HOME=/nonexistent and the terminal's variables, no other variable of the caller", () => {
  const m = machine();
  const r = run(m, ["ls"], {
    PASEO_HOME: m.home,
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    NO_COLOR: "",
    GITHUB_TOKEN: "secret $X",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.saw?.env, {
    HOME: "/nonexistent",
    PASEO_HOME: m.home,
    NODE_DISABLE_COMPILE_CACHE: "1",
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    NO_COLOR: "",
  });
});

test("paseo cli: a PASEO_HOME with a trailing slash or a doubled one is taken as Paseo takes it", () => {
  const m = machine();
  const r = run(m, ["ls"], { PASEO_HOME: `${m.dir}//paseo-home/` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.saw?.env.PASEO_HOME, m.home);
});

test("paseo cli: starting the daemon through it is refused, as it would skip box mode's starter", () => {
  for (const args of [
    ["daemon", "start"],
    ["daemon", "run"],
    ["start"],
    ["onboard"],
    ["--home", "/x", "daemon", "--json", "start"],
    ["-o", "json", "start"],
    // A group of short options that ends in -o takes the next word too; a value attached to its option takes none.
    ["-qo", "json", "start"],
    ["daemon", "-qo", "json", "start"],
    ["-ojson", "start"],
    ["-qojson", "start"],
    ["-oo", "start"],
    ["--format=json", "start"],
    ["--host=x", "start"],
    ["--home=/x", "daemon", "start"],
    // Paseo's CLI runs onboard for no arguments and for a first --relay or --no-relay.
    [],
    ["--relay"],
    ["--no-relay", "--port", "1"],
  ]) {
    const m = machine();
    const r = run(m, args, { PASEO_HOME: m.home });
    assert.equal(r.status, REFUSED, args.join(" "));
    assert.match(
      r.stderr,
      /^paseo \(box mode\): the daemon starts only through box mode's own service, not through this wrapper; nothing was run\.$/m,
    );
    assert.equal(r.saw, undefined, args.join(" "));
  }
  const m = machine();
  const status = run(m, ["daemon", "status"], { PASEO_HOME: m.home });
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(status.saw?.argv, ["daemon", "status"]);
});

test("paseo cli: with PASEO_HOST set it refuses, as the CLI refuses PASEO_HOST next to PASEO_HOME", () => {
  const m = machine();
  const r = run(m, ["ls"], { PASEO_HOME: m.home, PASEO_HOST: "127.0.0.1:6767" });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^paseo \(box mode\): PASEO_HOST is set, and the wrapper is only for the local daemon: run paseo by its own path, with NODE_DISABLE_COMPILE_CACHE=1; nothing was run\.$/m,
  );
  assert.equal(r.saw, undefined);
});

test("paseo cli: a second half or its checks that others may write are refused, as they run as the host user", () => {
  const m = machine();
  const own = join(m.dir, "own");
  mkdirSync(own, { mode: 0o755 });
  copyFileSync(WRAPPER, join(own, "paseo-cli.sh"));
  chmodSync(join(own, "paseo-cli.sh"), 0o755);
  for (const file of ["paseo-cli-ns.sh", "checks.sh"]) {
    for (const other of ["paseo-cli-ns.sh", "checks.sh"]) {
      rmSync(join(own, other), { force: true });
      copyFileSync(join(dirname(WRAPPER), other), join(own, other));
      chmodSync(join(own, other), 0o644);
    }
    // 0o003: no bit for owner and group, so `stat %a` prints a single digit.
    for (const mode of [0o757, 0o775, 0o003]) {
      chmodSync(join(own, file), mode);
      const r = spawnSync(join(own, "paseo-cli.sh"), ["ls"], {
        encoding: "utf8",
        env: { PATH: `${m.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: m.dir, PASEO_HOME: m.home },
      });
      assert.equal(r.status, REFUSED, `${file} ${mode.toString(8)}`);
      assert.ok(
        r.stderr.includes(
          `paseo (box mode): ${join(own, file)} must be yours and writable by no one else; nothing was run.`,
        ),
        r.stderr,
      );
    }
  }
  assert.equal(existsSync(m.record), false);
});

test("paseo cli: without node on PATH it refuses with its sentence and runs nothing", () => {
  const m = machine();
  // Only the tools the wrapper uses before it looks for node, so a node in /usr/bin stays out of reach too.
  const tools = join(m.dir, "tools");
  mkdirSync(tools);
  for (const tool of ["readlink", "dirname", "stat", "id", "realpath"]) {
    const found = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    symlinkSync(found, join(tools, tool));
  }
  const r = spawnSync("/bin/sh", [WRAPPER, "ls"], {
    encoding: "utf8",
    env: { PATH: `${m.bin}:${tools}`, HOME: m.dir, PASEO_HOME: m.home },
  });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^paseo \(box mode\): no node on PATH; nothing was run\.$/m);
});

test("paseo cli: without PASEO_HOME it takes Paseo's default, ~/.paseo", () => {
  const m = machine();
  mkdirSync(join(m.dir, ".paseo"));
  const r = run(m, ["ls"], { PASEO_HOME: undefined });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.saw?.env.PASEO_HOME, join(m.dir, ".paseo"));
});

test("paseo cli: linked as paseo first in PATH, it skips itself and runs the paseo after it", () => {
  const m = machine();
  const front = join(m.dir, "front");
  mkdirSync(front);
  symlinkSync(WRAPPER, join(front, "paseo"));
  const r = spawnSync(join(front, "paseo"), ["ls", "--json"], {
    encoding: "utf8",
    env: { PATH: `${front}:${m.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: m.dir, PASEO_HOME: m.home },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual((JSON.parse(readFileSync(m.record, "utf8")) as { argv: string[] }).argv, ["ls", "--json"]);
});

test("paseo cli B158: linked in a folder before npm's ~/.local/bin, it runs the paseo npm's link there leads to", () => {
  const m = machine();
  const front = join(m.dir, ".local", "lib", "paseo-box", "cli");
  const npmBin = join(m.dir, ".local", "bin");
  for (const folder of [front, npmBin]) mkdirSync(folder, { recursive: true });
  symlinkSync(WRAPPER, join(front, "paseo"));
  symlinkSync(join(m.bin, "paseo"), join(npmBin, "paseo"));
  // The stand-in podman's folder comes last of the three: npm's link is the first paseo after the wrapper.
  const r = spawnSync("paseo", ["ls", "--json"], {
    encoding: "utf8",
    env: {
      PATH: `${front}:${npmBin}:${m.bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: m.dir,
      PASEO_HOME: m.home,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual((JSON.parse(readFileSync(m.record, "utf8")) as { argv: string[] }).argv, ["ls", "--json"]);
});

test("paseo cli: copied as paseo first in PATH, with its second half and its checks beside it, it skips itself too", () => {
  const m = machine();
  const front = join(m.dir, "front");
  mkdirSync(front);
  copyFileSync(WRAPPER, join(front, "paseo"));
  copyFileSync(join(dirname(WRAPPER), "paseo-cli-ns.sh"), join(front, "paseo-cli-ns.sh"));
  copyFileSync(join(dirname(WRAPPER), "checks.sh"), join(front, "checks.sh"));
  const r = spawnSync(join(front, "paseo"), ["ls", "--json"], {
    encoding: "utf8",
    timeout: 10_000,
    env: { PATH: `${front}:${m.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: m.dir, PASEO_HOME: m.home },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual((JSON.parse(readFileSync(m.record, "utf8")) as { argv: string[] }).argv, ["ls", "--json"]);
});

test("paseo cli: without a paseo on PATH it refuses with its sentence and runs nothing", () => {
  const m = machine();
  const r = spawnSync(WRAPPER, ["ls"], {
    encoding: "utf8",
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: m.dir, PASEO_HOME: m.home },
  });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^paseo \(box mode\): no paseo on PATH besides this wrapper; nothing was run\.$/m);
});

test("paseo cli: a PASEO_HOME that is no folder refuses the run with its sentence, paseo not started", () => {
  const m = machine();
  const r = run(m, ["ls"], { PASEO_HOME: join(m.dir, "missing") });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^paseo \(box mode\): PASEO_HOME .*missing is not a folder reached without links; nothing was run\.$/m,
  );
  assert.equal(r.saw, undefined);
});

test("paseo cli: a PASEO_HOME of the host user itself refuses the run, as it is no box mode home", () => {
  const m = machine();
  // In the namespace the host user is root: a stand-in stat answers as for a folder of the host user.
  // Only the question for PASEO_HOME's owner (%u:%g) is answered so; the wrapper's check of its own files gets the real one.
  const realStat = spawnSync("/bin/sh", ["-c", "command -v stat"], { encoding: "utf8" }).stdout.trim();
  executable(join(m.bin, "stat"), `#!/bin/sh\n[ "$2" = %u:%g ] && { echo 0:0; exit 0; }\nexec ${realStat} "$@"\n`);
  const r = run(m, ["ls"], { PASEO_HOME: m.home });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^paseo \(box mode\): PASEO_HOME .* belongs to you, not to a box's user: run paseo itself; nothing was run\.$/m,
  );
  assert.equal(r.saw, undefined);
});
