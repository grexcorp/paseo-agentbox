import { test } from "node:test";
import { hostProfile } from "../server/host-profile";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BoxCommand, boxCommandEnv, type RunResult } from "../server/box-command";
import { PODMAN_LIST_ARGV } from "../server/podman-boxes";
import { CLI_LIMITS, PaseoCli, paseoCliEnv, scheduleListArgv, type CliResult } from "../server/paseo-cli";
import { runInGroup } from "../server/child-run";
import { Lifetime } from "../server/lifetime";
import { paseoFixture, nodeFolder, podmanFolder } from "./box-fixtures";
import { PROCESS_START_MS, until, alive, waitAsLongAgain } from "./harness";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";

/*
 * The contract of a child process (B4, B23, PC2, PC3), checked on the started process, for both runners: the box
 * command's and the one of Paseo's CLI. Both start through server/child-run.ts. Node adds NODE_V8_COVERAGE from the
 * daemon's own environment to a child's even when the env object leaves it out, so these tests set it in the test
 * process, where Node reads it from.
 */

/** A safe folder with node (nodeFolder), so `#!/usr/bin/env node` finds it with the allowed PATH alone. */
const NODE_PATH = `${nodeFolder()}:/usr/bin:/bin`;
const runDir = () => tempDir("av-child-run-");

/** Runs `fn` with NODE_V8_COVERAGE set in the test process, as a daemon run for coverage has it; restores it after. */
async function withCoverageVar<T>(fn: (value: string) => Promise<T>): Promise<T> {
  const before = process.env.NODE_V8_COVERAGE;
  const value = runDir();
  process.env.NODE_V8_COVERAGE = value;
  try {
    return await fn(value);
  } finally {
    if (before === undefined) delete process.env.NODE_V8_COVERAGE;
    else process.env.NODE_V8_COVERAGE = before;
  }
}

test("a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Podman", async () => {
  await withCoverageVar(async (coverage) => {
    const dir = runDir();
    const path = `${podmanFolder()}:${nodeFolder()}`;
    const daemonEnv: NodeJS.ProcessEnv = {
      PATH: path,
      XDG_RUNTIME_DIR: dir,
      NODE_V8_COVERAGE: coverage,
      MY_SECRET: "secret-value",
    };
    const result = await new BoxCommand({
      daemonEnv,
      profile: hostProfile(daemonEnv),
      lifetime: new Lifetime(),
    }).podman(PODMAN_LIST_ARGV, {
      timeoutMs: 10_000,
      maxBytes: 1 << 20,
      whenOver: "fail",
      stderr: false,
    });
    assert.deepEqual(result, { ok: true, code: 0, stdout: "[]", stderr: "" });
    const [seen] = readFileSync(join(dir, "podman-runs"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { env: Record<string, string> });
    assert.deepEqual(seen?.env, boxCommandEnv(daemonEnv));
    assert.deepEqual(seen?.env, { PATH: path, XDG_RUNTIME_DIR: dir });
  });
});

test("a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Paseo's CLI", async () => {
  await withCoverageVar(async (coverage) => {
    const dir = runDir();
    const bin = join(dir, "bin");
    const home = join(dir, "home");
    mkdirSync(bin, { mode: 0o755 });
    mkdirSync(home);
    paseoFixture(bin);
    writeFileSync(join(home, "behavior"), "echo");
    const env: NodeJS.ProcessEnv = {
      PATH: `${bin}:${NODE_PATH}`,
      HOME: dir,
      PASEO_HOME: home,
      NODE_V8_COVERAGE: coverage,
      MY_SECRET: "s",
    };
    const result = await new PaseoCli({ lifetime: new Lifetime(), profile: hostProfile({}), env }).run(
      scheduleListArgv(),
      {
        ...CLI_LIMITS,
        cliMs: 10_000,
      },
    );
    assert.deepEqual(result, { ok: true, output: { id: "a0000001", status: "deleted" } });
    const seen = JSON.parse(readFileSync(join(home, "seen.json"), "utf8")) as { env: Record<string, string> };
    assert.deepEqual(seen.env, paseoCliEnv(env, hostProfile({})));
    assert.deepEqual(seen.env, { PATH: `${bin}:${NODE_PATH}`, HOME: dir, PASEO_HOME: home });
  });
});

/** The pipes the test process holds open now (each a handle that keeps it up). */
const openPipes = () => process.getActiveResourcesInfo().filter((kind) => kind === "PipeWrap").length;

/**
 * A program at `path` that starts a helper in a session of its own (`setsid`), out of reach of the group kill,
 * which inherits the program's output and holds it for a minute and notes its pid in `pidFile`; the program
 * itself ends at once.
 */
function programWithHelper(path: string, pidFile: string): void {
  writeFileSync(path, `#!/bin/sh\nsetsid sh -c 'echo $$ > "${pidFile}"; exec sleep 60' &\nexit 0\n`);
  chmodSync(path, 0o755);
}

/** Ends the helper the program left, once it has noted its pid. */
function endHelper(pidFile: string): void {
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // It has ended already.
  }
}

test("after a stop or the time limit the run's pipes are released, also when a setsid helper holds them", async () => {
  const before = openPipes();
  // The helper is to start before the run ends: at a stop, or at a time limit its start does not reach.
  const limitMs = (end: "stop" | "time limit") => (end === "stop" ? 60_000 : PROCESS_START_MS);
  for (const end of ["stop", "time limit"] as const) {
    // Podman: its output and error output read, as for a list.
    {
      const dir = runDir();
      const pidFile = join(dir, "helper.pid");
      programWithHelper(join(dir, "podman"), pidFile);
      try {
        const box = new BoxCommand({
          daemonEnv: { PATH: `${dir}:/usr/bin:/bin` },
          profile: hostProfile({ PATH: `${dir}:/usr/bin:/bin` }),
          lifetime: new Lifetime(),
        });
        const run = box.podman(PODMAN_LIST_ARGV, {
          timeoutMs: limitMs(end),
          maxBytes: 1 << 20,
          whenOver: "fail",
          stderr: true,
        });
        await until(() => existsSync(pidFile), "the helper started");
        if (end === "stop") box.stop();
        const result: RunResult = await run;
        assert.equal(result.ok ? "ok" : result.kind, end === "stop" ? "stopped" : "timeout");
        await until(
          () => openPipes() === before,
          `Podman, ${end}: the run's pipes are released while the helper holds them`,
          { timeoutMs: 5000 },
        );
      } finally {
        endHelper(pidFile);
      }
    }
    // Paseo's CLI.
    {
      const dir = runDir();
      const bin = join(dir, "bin");
      mkdirSync(bin, { mode: 0o755 });
      const pidFile = join(dir, "helper.pid");
      programWithHelper(join(bin, "paseo"), pidFile);
      try {
        const stop = new Lifetime();
        const cli = new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: { PATH: `${bin}:/usr/bin:/bin` } });
        const run = cli.run(scheduleListArgv(), { ...CLI_LIMITS, cliMs: limitMs(end) });
        await until(() => existsSync(pidFile), "the helper started");
        if (end === "stop") stop.begin();
        const result: CliResult = await run;
        assert.deepEqual(result, {
          ok: false,
          why: end === "stop" ? { kind: "stopped" } : { kind: "timed-out", ms: limitMs(end) },
        });
        await until(
          () => openPipes() === before,
          `Paseo's CLI, ${end}: the run's pipes are released while the helper holds them`,
          { timeoutMs: 5000 },
        );
      } finally {
        endHelper(pidFile);
      }
    }
  }
});

test("server/child-run.ts hands out a run's result, its process's end and a cancel, nothing that starts a process", async () => {
  const childRun = await import("../server/child-run");
  assert.deepEqual(Object.keys(childRun).sort(), ["NODE_IMPLICIT_ENV", "allowedVariables", "childEnv", "runInGroup"]);
  const run = childRun.runInGroup({
    program: "/bin/sh",
    argv: ["-c", "printf out; printf err >&2"],
    daemonEnv: { PATH: "/usr/bin:/bin", MY_SECRET: "s" },
    allowedEnv: ["PATH"],
    stderr: true,
    deadline: new Lifetime().deadline(10_000),
    maxBytes: 1 << 20,
    whenOver: "fail",
    killGroup: "always",
  });
  assert.deepEqual(Object.keys(run).sort(), ["cancel", "gone", "result"]);
  const result = await run.result;
  assert.equal(await run.gone, undefined);
  // Plain data, nothing of the process: it survives a copy through JSON unchanged.
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(result, { kind: "exit", code: 0, signal: null, stdout: "out", stderr: "err" });
  run.cancel();
  assert.deepEqual(await run.result, result);
});

test("server/child-run.ts: a run's `gone` comes once the killed program is no process any more, also without a start", async () => {
  const dir = runDir();
  const spec = {
    argv: ["-c", `echo $$ > ${join(dir, "pid")}; exec sleep 60`],
    daemonEnv: { PATH: "/usr/bin:/bin" },
    allowedEnv: ["PATH"],
    stderr: true,
    deadline: new Lifetime().deadline(60_000),
    maxBytes: 1 << 20,
    whenOver: "cut",
    killGroup: "abnormal",
  } as const;
  const run = runInGroup({ ...spec, program: "/bin/sh" });
  const pid = () => (existsSync(join(dir, "pid")) ? readFileSync(join(dir, "pid"), "utf8").trim() : "");
  await until(() => pid() !== "", "the program runs");
  run.cancel();
  await run.gone;
  assert.equal(existsSync(`/proc/${pid()}`), false);
  await runInGroup({ ...spec, program: join(dir, "not-there") }).gone;
});

test("BoxCommand.wrapped answers a cut run only once the starter is gone, whose session file holds the box until then", async () => {
  const dir = runDir();
  const daemonEnv = { PATH: NODE_PATH };
  const lifetime = new Lifetime();
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime });
  const cut = new AbortController();
  const ended = command.wrapped({
    program: "/bin/sh",
    argv: ["-c", `echo $$ > "$PID_FILE"; exec sleep 60`],
    env: { PID_FILE: join(dir, "pid") },
    deadline: lifetime.deadline(60_000, cut.signal),
    maxBytes: 1 << 20,
  });
  const pid = () => (existsSync(join(dir, "pid")) ? readFileSync(join(dir, "pid"), "utf8").trim() : "");
  await until(() => pid() !== "", "the starter runs");
  cut.abort();
  assert.deepEqual(await ended, { kind: "timeout" });
  assert.equal(existsSync(`/proc/${pid()}`), false);
});

test("B26: a stop that begins while the program check runs starts nothing: Podman", async () => {
  const dir = runDir();
  const program = join(dir, "podman");
  // Notes each start in `dir`, then lists no box.
  writeFileSync(program, `#!/bin/sh\necho started >> "${join(dir, "starts")}"\necho '[]'\n`);
  chmodSync(program, 0o755);
  const limits = { timeoutMs: 10_000, maxBytes: 1 << 20, whenOver: "fail", stderr: false } as const;
  // How long a whole run takes now, its check and its start included: the time a start would have had to note itself.
  const started = Date.now();
  const measured = await new BoxCommand({
    daemonEnv: { PATH: `${dir}:/usr/bin:/bin` },
    profile: hostProfile({ PATH: `${dir}:/usr/bin:/bin` }),
    lifetime: new Lifetime(),
  }).podman(PODMAN_LIST_ARGV, limits);
  const runMs = Date.now() - started;
  assert.equal(measured.ok && measured.code, 0, "a run without a stop starts the program");
  assert.equal(readFileSync(join(dir, "starts"), "utf8"), "started\n");
  const box = new BoxCommand({
    daemonEnv: { PATH: `${dir}:/usr/bin:/bin` },
    profile: hostProfile({ PATH: `${dir}:/usr/bin:/bin` }),
    lifetime: new Lifetime(),
  });
  const run = box.podman(PODMAN_LIST_ARGV, limits);
  // The check reads the disk asynchronously: it is under way now, and the stop begins before it answers.
  box.stop();
  const result = await run;
  assert.equal(result.ok ? "ok" : result.kind, "stopped");
  await waitAsLongAgain(runMs, { times: 2 });
  assert.equal(readFileSync(join(dir, "starts"), "utf8"), "started\n", "the stopped run started nothing");
});

test("B26: a cancel while the program check runs ends the run with nothing started", async () => {
  const dir = runDir();
  const program = join(dir, "box");
  writeFileSync(program, `#!/bin/sh\necho started >> "${join(dir, "starts")}"\n`);
  chmodSync(program, 0o755);
  const lifetime = new Lifetime();
  const spec = (deadline: ReturnType<Lifetime["deadline"]>) => ({
    program,
    argv: [],
    daemonEnv: {},
    allowedEnv: [],
    stderr: false,
    deadline,
    maxBytes: 1024,
    whenOver: "fail" as const,
    killGroup: "abnormal" as const,
  });
  const started = Date.now();
  const whole = runInGroup(spec(lifetime.deadline(10_000)));
  assert.equal((await whole.result).kind, "exit");
  const runMs = Date.now() - started;
  const run = runInGroup(spec(lifetime.deadline(10_000)));
  run.cancel();
  assert.deepEqual(await run.result, { kind: "cancelled" });
  await waitAsLongAgain(runMs, { times: 2 });
  assert.equal(readFileSync(join(dir, "starts"), "utf8"), "started\n", "the cancelled run started nothing");
});

test("B26: a stop that begins while the program check runs starts nothing: Paseo's CLI", async () => {
  const dir = runDir();
  const bin = join(dir, "bin");
  mkdirSync(bin, { mode: 0o755 });
  paseoFixture(bin);
  writeFileSync(join(dir, "behavior"), "echo");
  const env = { PATH: `${bin}:${NODE_PATH}`, HOME: dir, PASEO_HOME: dir };
  const starts = () =>
    existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").split("\n").length - 1 : 0;
  // How long a whole run takes now, its check and its start included: the time a start would have had to note itself.
  const started = Date.now();
  const measured = await new PaseoCli({ lifetime: new Lifetime(), profile: hostProfile({}), env }).run(
    scheduleListArgv(),
    CLI_LIMITS,
  );
  const runMs = Date.now() - started;
  assert.equal(measured.ok, true, "a run without a stop starts the program");
  assert.equal(starts(), 1);
  const stop = new Lifetime();
  const run = new PaseoCli({ lifetime: stop, profile: hostProfile({}), env }).run(scheduleListArgv(), CLI_LIMITS);
  // The check reads the disk asynchronously: it is under way now, and the stop begins before it answers.
  stop.begin();
  assert.deepEqual(await run, { ok: false, why: { kind: "stopped" } });
  await waitAsLongAgain(runMs, { times: 2 });
  assert.equal(starts(), 1, "the stopped run started nothing");
});

test("B26, PC8: a program behind a symlink starts as the checked file and gets the path as written, or as found on the PATH, as its argv[0]: an absolute path and a name on the PATH", async () => {
  const dir = runDir();
  const bin = join(dir, "bin");
  mkdirSync(bin, { mode: 0o755 });
  // A link to the shell, which names its argv[0] as `$0` with `-c` and its started file in /proc (it lies in root's
  // folders on every host, where Node may not). A script's interpreter gets the script's path instead, from the
  // system, whatever argv[0] is.
  const shell = realpathSync("/bin/sh");
  const link = join(bin, "paseo");
  symlinkSync(shell, link);
  const lifetime = new Lifetime();
  for (const [form, program, PATH] of [
    ["an absolute path", link, "/usr/bin:/bin"],
    ["a name on the PATH", "paseo", `${bin}:/usr/bin:/bin`],
  ] as const) {
    const end = await runInGroup({
      program,
      argv: ["-c", 'printf "%s\\n%s" "$0" "$(readlink /proc/$$/exe)"'],
      daemonEnv: { PATH },
      allowedEnv: ["PATH"],
      stderr: false,
      deadline: lifetime.deadline(10_000),
      maxBytes: 4096,
      whenOver: "fail",
      killGroup: "always",
    }).result;
    assert.equal(end.kind === "exit" && end.code, 0, `${form}: ${JSON.stringify(end)}`);
    assert.deepEqual(end.kind === "exit" ? end.stdout.split("\n") : null, [link, shell], form);
  }
});

/** A program at `path` that notes its pid in `pidFile` and never ends. */
function programThatHangs(path: string, pidFile: string): void {
  writeFileSync(path, `#!/bin/sh\necho $$ > "${pidFile}.tmp" && mv "${pidFile}.tmp" "${pidFile}"\nexec sleep 60\n`);
  chmodSync(path, 0o755);
}

/** Lets the event loop run once, so whatever a clock step settled has answered. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a child that runs past its deadline ends at it, not before, on the lifetime's clock: both runners", async () => {
  const limitMs = 5000;
  const runners = {
    Podman: (lifetime: Lifetime, program: string) =>
      new BoxCommand({
        daemonEnv: { PATH: `${dirname(program)}:/usr/bin:/bin` },
        profile: hostProfile({ PATH: `${dirname(program)}:/usr/bin:/bin` }),
        lifetime,
      })
        .podman(PODMAN_LIST_ARGV, { timeoutMs: limitMs, maxBytes: 1 << 20, whenOver: "fail", stderr: false })
        .then((r) => (r.ok ? "ok" : r.kind)),
    "Paseo's CLI": (lifetime: Lifetime, program: string) =>
      new PaseoCli({ lifetime, profile: hostProfile({}), env: { PATH: `${dirname(program)}:/usr/bin:/bin` } })
        .run(scheduleListArgv(), { ...CLI_LIMITS, cliMs: limitMs })
        .then((r) => (r.ok ? "ok" : r.why.kind)),
  };
  for (const [name, start] of Object.entries(runners)) {
    const { clock, advance } = manualClock();
    const lifetime = new Lifetime({ clock });
    const dir = runDir();
    mkdirSync(join(dir, "bin"), { mode: 0o755 });
    const program = join(dir, "bin", name === "Podman" ? "podman" : "paseo");
    const pidFile = join(dir, "pid");
    programThatHangs(program, pidFile);
    let ended: string | undefined;
    const run = start(lifetime, program).then((kind) => (ended = kind));
    await until(() => existsSync(pidFile), `${name}: the program started`);
    const pid = Number(readFileSync(pidFile, "utf8"));
    advance(limitMs - 1);
    await turn();
    assert.equal(ended, undefined, `${name}: the run is still under way before its deadline`);
    assert.ok(alive(pid), `${name}: the program still runs before its deadline`);
    advance(1);
    assert.equal(await run, name === "Podman" ? "timeout" : "timed-out", name);
    await until(() => !alive(pid), `${name}: the program ${pid} is killed at its deadline`);
  }
});

test("Paseo's CLI runner ends a run whose process runner never answers at the run's deadline: its one limit", async () => {
  const { clock, advance, pending } = manualClock();
  const lifetime = new Lifetime({ clock });
  let killed = 0;
  const cli = new PaseoCli({
    lifetime,
    profile: hostProfile({}),
    env: {},
    runner: () => ({ result: new Promise(() => undefined), cancel: () => void killed++ }),
  });
  let result: CliResult | undefined;
  const run = cli.run(scheduleListArgv(), { ...CLI_LIMITS, cliMs: 1000 }).then((r) => (result = r));
  advance(999);
  await turn();
  assert.equal(result, undefined, "still under way before its deadline");
  advance(1);
  assert.deepEqual(await run, { ok: false, why: { kind: "timed-out", ms: 1000 } });
  assert.equal(killed, 1, "the run is killed once");
  assert.equal(pending(), 0, "no timer is left once the run has ended");
});
