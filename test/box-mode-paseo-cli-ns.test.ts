// box-mode/paseo-cli-ns.sh, the half of box mode's CLI that runs in the user's namespace: the arguments and the
// environment it starts `paseo` with, against a stand-in setpriv that runs the rest of its command line as it is and a
// stand-in paseo that writes down what it got, without a namespace. paseo-cli.sh around it: test/box-mode-cli.test.ts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./temp-dir";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "paseo-cli-ns.sh");

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function standIn(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/**
 * A box's PASEO_HOME, a stand-in setpriv first on PATH (writes down its own options, then runs what follows them) and a
 * stand-in paseo that writes its arguments and environment as JSON, beside a stand-in node.
 */
function setup() {
  const dir = tempDir("box-mode-cli-ns-");
  dirs.push(dir);
  const home = join(dir, "home");
  mkdirSync(home);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const setprivLog = join(dir, "setpriv-args");
  standIn(
    join(bin, "setpriv"),
    `: > '${setprivLog}'
while [ "$#" -gt 0 ]; do
  case "$1" in
    --reuid | --regid) printf '%s %s\\n' "$1" "$2" >> '${setprivLog}'; shift 2 ;;
    --*) printf '%s\\n' "$1" >> '${setprivLog}'; shift ;;
    *) break ;;
  esac
done
exec "$@"`,
  );
  const nodeDir = join(dir, "node-bin");
  mkdirSync(nodeDir);
  const node = join(nodeDir, "node");
  standIn(node, "exit 0");
  const paseo = join(dir, "paseo");
  const paseoLog = join(dir, "paseo-got");
  standIn(
    paseo,
    `${JSON.stringify(process.execPath)} -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), env: process.env }))' '${paseoLog}' "$@"`,
  );
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync("/bin/sh", [SCRIPT, ...args], {
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
    });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const got = () => JSON.parse(readFileSync(paseoLog, "utf8")) as { args: string[]; env: Record<string, string> };
  const setpriv = () => readFileSync(setprivLog, "utf8");
  return { dir, home, node, paseo, run, got, setpriv };
}

test("paseo-cli-ns.sh: starts paseo as the owner of PASEO_HOME, no new privileges, a clean environment and the arguments as given", () => {
  const s = setup();
  const r = s.run([s.home, s.paseo, s.node, "ls", "--json", "two words", "TERM=not-a-variable", "-x"], {
    TERM: "xterm-256color",
    LANG: "de_DE.UTF-8",
    TZ: "Europe/Berlin",
    INFISICAL_TOKEN: "secret",
    HOME: "/home/someone",
  });
  assert.deepEqual(r, { code: 0, stdout: "", stderr: "" });
  assert.equal(
    s.setpriv(),
    `--reuid ${process.getuid!()}\n--regid ${process.getgid!()}\n--clear-groups\n--no-new-privs\n`,
  );
  const { args, env } = s.got();
  assert.deepEqual(args, ["ls", "--json", "two words", "TERM=not-a-variable", "-x"]);
  // env -i also hands on nothing but these: a token the caller exported, its HOME and the rest stay behind.
  const { PWD: _pwd, SHLVL: _shlvl, _: _last, ...rest } = env;
  // HOME is fixed: without it Paseo's CLI needs a passwd entry for the box's uid (B159).
  assert.deepEqual(rest, {
    HOME: "/nonexistent",
    PASEO_HOME: s.home,
    // Nor does its node load compiled code from PASEO_HOME, which the box's user can write (BM37).
    NODE_DISABLE_COMPILE_CACHE: "1",
    PATH: `${join(s.dir, "node-bin")}:/usr/bin:/bin`,
    TERM: "xterm-256color",
    LANG: "de_DE.UTF-8",
    TZ: "Europe/Berlin",
  });
});

test("paseo-cli-ns.sh: hands on each terminal and language variable the caller set, also an empty one, and no other", () => {
  const s = setup();
  const set = { TERM: "dumb", COLORTERM: "truecolor", NO_COLOR: "", LANG: "C", LC_ALL: "C.UTF-8", TZ: "UTC" };
  assert.equal(s.run([s.home, s.paseo, s.node], { ...set, LC_CTYPE: "C", PASEO_LISTEN: "0.0.0.0:1" }).code, 0);
  const { args, env } = s.got();
  assert.deepEqual(args, []);
  for (const [name, value] of Object.entries(set)) assert.equal(env[name], value, name);
  assert.equal(env.LC_CTYPE, undefined);
  assert.equal(env.PASEO_LISTEN, undefined);
});

test("paseo-cli-ns.sh: refuses with one sentence and 78, running nothing, without its three first arguments or a box's PASEO_HOME", () => {
  const s = setup();
  const refused = (args: string[], sentence: RegExp, path = `${join(s.dir, "bin")}:/usr/bin:/bin`) => {
    const r = spawnSync("/bin/sh", [SCRIPT, ...args], { encoding: "utf8", env: { PATH: path } });
    assert.equal(r.status, 78, r.stderr);
    assert.match(r.stderr, sentence);
    assert.equal(r.stderr.trim().split("\n").length, 1, r.stderr);
    assert.match(r.stderr, /nothing was run\.\n$/);
  };
  refused([s.home, s.paseo], /needs PASEO_HOME, paseo and node/);
  symlinkSync(s.home, join(s.dir, "link"));
  refused([join(s.dir, "link"), s.paseo, s.node], /is not a folder reached without links/);
  refused([join(s.dir, "missing"), s.paseo, s.node], /is not a folder reached without links/);
  refused(["/", s.paseo, s.node], /belongs to you, not to a box's user/);
  const overflow = readFileSync("/proc/sys/kernel/overflowuid", "utf8").trim();
  const statBin = join(s.dir, "stat-bin");
  mkdirSync(statBin);
  standIn(join(statBin, "stat"), `echo '${overflow}:${overflow}'`);
  refused([s.home, s.paseo, s.node], /belongs to no user of your namespace/, `${statBin}:/usr/bin:/bin`);
  const noSetpriv = join(s.dir, "no-setpriv");
  mkdirSync(noSetpriv);
  for (const tool of ["dirname", "realpath", "stat", "cat"]) {
    const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    symlinkSync(found, join(noSetpriv, tool));
  }
  refused([s.home, s.paseo, s.node], /no setpriv on PATH/, noSetpriv);
  assert.throws(() => s.got(), /ENOENT/, "paseo never ran");
});
