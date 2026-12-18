import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BOX_LIST_ARGV, BoxCommand, boxCommandEnv, type RunResult } from "../server/box-command";
import { CLI_LIMITS, PaseoCli, paseoCliEnv, scheduleListArgv, type CliResult } from "../server/paseo-cli";
import { PluginStop } from "../server/stop";
import { PROCESS_START_MS, until } from "./harness";

/*
 * The contract of a child process (B4, B23, PC2, PC3), checked on the started process, for both runners: the box
 * command's and the one of Paseo's CLI. Both start through server/child-run.ts. Node adds NODE_V8_COVERAGE from the
 * daemon's own environment to a child's even when the env object leaves it out, so these tests set it in the test
 * process, where Node reads it from.
 */

const FIXTURES = join(import.meta.dirname, "fixtures");
/** Node's folder, so `#!/usr/bin/env node` finds it with the allowed PATH alone. */
const NODE_PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
const runDir = () => mkdtempSync(join(tmpdir(), "av-child-run-"));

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

test("a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: the box command", async () => {
  await withCoverageVar(async (coverage) => {
    const dir = runDir();
    const daemonEnv: NodeJS.ProcessEnv = {
      AGENT_VAULT_BOX_COMMAND: join(FIXTURES, "box-echo.mjs"),
      PATH: NODE_PATH,
      XDG_RUNTIME_DIR: dir,
      NODE_V8_COVERAGE: coverage,
      MY_SECRET: "secret-value",
    };
    const result = await new BoxCommand({ daemonEnv }).run(BOX_LIST_ARGV, {
      timeoutMs: 10_000,
      maxBytes: 1 << 20,
      whenOver: "fail",
      stderr: false,
    });
    assert.deepEqual(result, { ok: true, code: 0, stdout: "[]", stderr: "" });
    const seen = JSON.parse(readFileSync(join(dir, "seen-ls.json"), "utf8")) as { env: Record<string, string> };
    assert.deepEqual(seen.env, boxCommandEnv(daemonEnv));
    assert.deepEqual(seen.env, { PATH: NODE_PATH, XDG_RUNTIME_DIR: dir });
  });
});

test("a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Paseo's CLI", async () => {
  await withCoverageVar(async (coverage) => {
    const dir = runDir();
    const bin = join(dir, "bin");
    const home = join(dir, "home");
    mkdirSync(bin);
    mkdirSync(home);
    symlinkSync(join(FIXTURES, "paseo-cli.mjs"), join(bin, "paseo"));
    writeFileSync(join(home, "behavior"), "echo");
    const env: NodeJS.ProcessEnv = {
      PATH: `${bin}:${NODE_PATH}`,
      HOME: dir,
      PASEO_HOME: home,
      NODE_V8_COVERAGE: coverage,
      MY_SECRET: "s",
    };
    const result = await new PaseoCli({ stop: new PluginStop(), env }).run(scheduleListArgv(), {
      ...CLI_LIMITS,
      cliMs: 10_000,
    });
    assert.deepEqual(result, { ok: true, output: { id: "a0000001", status: "deleted" } });
    const seen = JSON.parse(readFileSync(join(home, "seen.json"), "utf8")) as { env: Record<string, string> };
    assert.deepEqual(seen.env, paseoCliEnv(env));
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
    // The box command: its output and error output read, as for a list.
    {
      const dir = runDir();
      const program = join(dir, "box");
      const pidFile = join(dir, "helper.pid");
      programWithHelper(program, pidFile);
      try {
        const box = new BoxCommand({ daemonEnv: { AGENT_VAULT_BOX_COMMAND: program, PATH: "/usr/bin:/bin" } });
        const run = box.run(BOX_LIST_ARGV, {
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
          `box command, ${end}: the run's pipes are released while the helper holds them`,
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
      mkdirSync(bin);
      const pidFile = join(dir, "helper.pid");
      programWithHelper(join(bin, "paseo"), pidFile);
      try {
        const stop = new PluginStop();
        const cli = new PaseoCli({ stop, env: { PATH: `${bin}:/usr/bin:/bin` } });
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

test("server/child-run.ts hands out a run's result and a cancel, nothing that starts a process", async () => {
  const childRun = await import("../server/child-run");
  assert.deepEqual(Object.keys(childRun).sort(), ["NODE_IMPLICIT_ENV", "allowedVariables", "childEnv", "runInGroup"]);
  const run = childRun.runInGroup({
    program: "/bin/sh",
    argv: ["-c", "printf out; printf err >&2"],
    daemonEnv: { PATH: "/usr/bin:/bin", MY_SECRET: "s" },
    allowedEnv: ["PATH"],
    stderr: true,
    timeoutMs: 10_000,
    maxBytes: 1 << 20,
    whenOver: "fail",
    killGroup: "always",
  });
  assert.deepEqual(Object.keys(run).sort(), ["cancel", "result"]);
  const result = await run.result;
  // Plain data, nothing of the process: it survives a copy through JSON unchanged.
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(result, { kind: "exit", code: 0, signal: null, stdout: "out", stderr: "err" });
  run.cancel();
  assert.deepEqual(await run.result, result);
});
