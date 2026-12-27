// box-mode/setup-from-app.sh: runs setup.sh for the app and leaves why it did not finish in the unit's runtime folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliFolder, copyPlugin, executable, libDir, machine, OLD_UNIT, onArgs, type Machine } from "./box-mode-machine";
import { until } from "./harness";
import { ROOT } from "./sources";
import { tempDir } from "./temp-dir";

const WRAPPER = join(ROOT, "box-mode", "setup-from-app.sh");

function run(m: Machine, args: string[], wrapper = WRAPPER) {
  const dir = join(m.dir, "runtime");
  mkdirSync(dir, { recursive: true });
  const env = { ...m.env, RUNTIME_DIRECTORY: dir };
  const r = spawnSync("/bin/sh", [wrapper, ...args], { encoding: "utf8", env, timeout: 60_000 });
  const file = join(dir, "result");
  const result = existsSync(file) ? readFileSync(file, "utf8") : null;
  return { status: r.status, stderr: r.stderr, result, files: readdirSync(dir) };
}

/** Each refusal's sentence, from the script it comes from. */
const REFUSALS: ReadonlyArray<
  [from: string, sentence: RegExp, change: (m: Machine, args: string[]) => string[] | void]
> = [
  [
    "setup.sh",
    /^Box mode setup: the user unit nope\.service, which runs the daemon now, is not there; nothing was changed\.$/,
    (_m, args) => args.map((arg) => (arg === OLD_UNIT ? "nope.service" : arg)),
  ],
  [
    "checks.sh",
    /^Box mode needs Landlock in the kernel .*; nothing was changed\.$/,
    (m) => writeFileSync(join(m.env.BOX_MODE_SYS_ROOT!, "sys/kernel/security/lsm"), "lockdown\n"),
  ],
  [
    "setup-config.mjs",
    /^Box mode setup: .*config\.json.*nothing was changed\.$/,
    (m) => writeFileSync(join(m.paseoHome, "config.json"), "{"),
  ],
  [
    "neutral-start.sh",
    /^Box mode setup: the plugin's neutral start file could not be built .*; nothing was changed\.$/,
    (m) => writeFileSync(join(m.dir, "plugin", "server", "own-starter.ts"), "not ( a module"),
  ],
];
for (const [from, sentence, change] of REFUSALS) {
  test(`B175: a refusal of ${from} is the result, with its sentence, which goes to the journal too`, () => {
    const m = machine();
    const plugin = copyPlugin(join(m.dir, "plugin"));
    const args = change(m, onArgs(m)) ?? onArgs(m);
    const r = run(m, args, join(plugin, "box-mode", "setup-from-app.sh"));
    assert.equal(r.status, 78, r.stderr);
    const [kind, said, end] = r.result!.split("\n");
    assert.equal(kind, "refused");
    assert.match(said!, sentence);
    assert.equal(end, "");
    assert.ok(r.stderr.includes(said!));
    assert.deepEqual(r.files, ["result"]);
  });
}

test("B175: a step that fails is the result with the step, and whether everything was put back; the next try replaces it", () => {
  const m = machine();
  writeFileSync(join(m.dir, "daemon-fails"), "");
  const failed = run(m, onArgs(m));
  assert.notEqual(failed.status, 0);
  assert.equal(failed.result, "back\nstart box mode\n");
  assert.match(failed.stderr, /everything is back/);

  const refused = run(
    m,
    onArgs(m).map((arg) => (arg === OLD_UNIT ? "nope.service" : arg)),
  );
  assert.match(refused.result!, /^refused\n/);
});

test("B175: a step that fails and can't be put back is the result `left`", () => {
  const m = machine();
  writeFileSync(join(m.dir, "daemon-fails"), "");
  writeFileSync(join(m.dir, "old-fails"), "");
  assert.equal(run(m, onArgs(m)).result, "left\nstart box mode\n");
});

test("B175: a setup that goes through, or ends without saying why, leaves no result, also of an earlier try", () => {
  const m = machine();
  run(m, ["on"]);
  const r = run(m, onArgs(m));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.files, []);
  assert.ok(existsSync(join(cliFolder(m), "paseo")));

  const dir = tempDir("av-bm-wrap-");
  mkdirSync(join(dir, "box-mode"));
  executable(join(dir, "box-mode", "setup-from-app.sh"), readFileSync(WRAPPER, "utf8"));
  writeFileSync(join(dir, "box-mode", "setup.sh"), "echo no idea >&2\nexit 3\n");
  const odd = run(m, [], join(dir, "box-mode", "setup-from-app.sh"));
  assert.deepEqual({ status: odd.status, result: odd.result }, { status: 3, result: null });
});

test("B175: a signal to the unit reaches setup.sh, and the result still says what it did", async () => {
  const dir = tempDir("av-bm-wrap-");
  mkdirSync(join(dir, "box-mode"));
  const wrapper = join(dir, "box-mode", "setup-from-app.sh");
  executable(wrapper, readFileSync(WRAPPER, "utf8"));
  writeFileSync(
    join(dir, "box-mode", "setup.sh"),
    `trap 'printf "back\\nwait\\n" >"$BOX_MODE_SETUP_RESULT"; exit 143' TERM\necho ready\nwhile :; do sleep 0.05; done\n`,
  );
  const child = spawn("/bin/sh", [wrapper], {
    env: { PATH: process.env.PATH, RUNTIME_DIRECTORY: dir },
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  await new Promise((done) => child.stdout.once("data", done));
  const ended = new Promise((done) => child.once("exit", done));
  // As systemd stops a unit: every process of it hears the signal.
  process.kill(-child.pid!, "SIGTERM");
  assert.equal(await ended, 143);
  assert.equal(readFileSync(join(dir, "result"), "utf8"), "back\nwait\n");
});

test("B175: a setup killed before it had its files in LIB begins anew at the next try; killed later, the next one is refused with the way back, which works", async () => {
  for (const [stopAt, again] of [
    ["state/setup.env", 0],
    ["box-mode/setup.sh", 78],
  ] as const) {
    const m = machine();
    const args = onArgs(m);
    const dir = join(m.dir, "runtime");
    mkdirSync(dir);
    // `cp` and `ln` wait here for the kill, so it comes at a known step: before the files are copied, or right after. The
    // `ln` of a check before that, the probe whether two folders are one mount, goes through.
    const slow = join(m.dir, "slow");
    mkdirSync(slow);
    const tool = again === 0 ? "cp" : "ln";
    executable(
      join(slow, tool),
      `#!/bin/sh\ncase "$*" in *box-mode-probe-*) exec env PATH="${m.env.PATH}" ${tool} "$@" ;; esac\n: >"${dir}/waits"\nwhile :; do sleep 0.05; done\n`,
    );
    const env = { ...m.env, PATH: `${slow}:${m.env.PATH}`, RUNTIME_DIRECTORY: dir };
    const child = spawn("/bin/sh", [WRAPPER, ...args], { env, detached: true, stdio: "ignore" });
    const ended = new Promise((done) => child.once("exit", done));
    await until(() => existsSync(join(dir, "waits")) || child.exitCode !== null, "the setup waits at its step");
    process.kill(-child.pid!, "SIGKILL");
    await ended;
    assert.ok(existsSync(join(libDir(m), stopAt)), stopAt);
    assert.equal(existsSync(join(libDir(m), "box-mode", "setup.sh")), again !== 0);

    const next = run(m, args);
    assert.equal(next.status, again, next.stderr);
    if (again !== 0) {
      assert.match(
        next.result!,
        /^refused\nBox mode setup: an earlier setup stopped halfway; run .*setup\.sh off first/,
      );
      const off = spawnSync(join(libDir(m), "box-mode", "setup.sh"), ["off"], { encoding: "utf8", env: m.env });
      assert.equal(off.status, 0, off.stderr);
      assert.equal(run(m, args).status, 0);
    }
    assert.ok(!existsSync(join(libDir(m), "state", "halfway")));
  }
});
