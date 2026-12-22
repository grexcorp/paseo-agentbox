// The contract of the CLI seam: the same cases through `PaseoCli` with its two process runners, the real one
// (`runInGroup`, starting test/fixtures/paseo-cli.mjs as `paseo`) and the in-process fake (`inProcessPaseo` in
// test/switchboard/fake-paseo.ts), give the same results. Both answer as Paseo through the one
// test/switchboard/paseo-schedules.ts, so what differs could only be how each runs a call: the fake cannot drift from
// the real runner unnoticed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CLI_LIMITS,
  PaseoCli,
  scheduleCreateArgv,
  scheduleDeleteArgv,
  scheduleListArgv,
  type CliLimits,
  type CliResult,
  type PaseoArgv,
} from "../server/paseo-cli";
import { Lifetime } from "../server/lifetime";
import { paseoFixture, nodeFolder } from "./box-fixtures";
import { alive, PROCESS_START_MS, until } from "./harness";
import { inProcessPaseo, type InProcessAnswer } from "./switchboard/fake-paseo";
import { hostProfile } from "../server/host-profile";

const NODE_DIR = nodeFolder();

/** What `paseo` does in a case, said once for both adapters. */
type Behaviour = "paseo" | "fail" | "not-json" | "flood" | "hang";

/** One adapter at the seam: a `PaseoCli` on it, its lifetime, and how to see a call start and be killed. */
interface Adapter {
  cli: PaseoCli;
  stop: Lifetime;
  /** Resolves once a call has started. */
  started(): Promise<void>;
  /** Resolves once the call under way was killed. */
  killed(): Promise<void>;
}

/** The real process runner, starting the fixture as `paseo` from the PATH, behaving as `behaviour` says. */
function real(behaviour: Behaviour): Adapter {
  const dir = mkdtempSync(join(tmpdir(), "av-cli-contract-"));
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  mkdirSync(bin, { mode: 0o755 });
  mkdirSync(home);
  paseoFixture(bin);
  writeFileSync(join(home, "behavior"), behaviour === "flood" ? "big-stdout" : behaviour);
  const stop = new Lifetime();
  const env = { PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin`, HOME: dir, PASEO_HOME: home };
  const pidFile = join(home, "pid");
  return {
    cli: new PaseoCli({ lifetime: stop, profile: hostProfile({}), env }),
    stop,
    started: () => until(() => existsSync(join(home, "runs")), "the program started"),
    killed: async () => {
      const pid = Number(readFileSync(pidFile, "utf8"));
      await until(() => !alive(pid), `the program ${pid} is killed`);
    },
  };
}

/** The in-process fake, answering as `behaviour` says. */
function fake(behaviour: Behaviour): Adapter {
  const answers: Record<Exclude<Behaviour, "hang">, InProcessAnswer> = {
    paseo: "paseo",
    fail: "exit",
    "not-json": "not-json",
    flood: "flood",
  };
  const paseo = inProcessPaseo({
    now: () => new Date().toISOString(),
    begin: async (call) => {
      if (behaviour === "hang") return new Promise<void>(() => undefined);
      call.answer = answers[behaviour];
    },
  });
  const stop = new Lifetime();
  return {
    cli: new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: {}, runner: paseo.runner }),
    stop,
    started: () => until(() => paseo.calls.length > 0, "the call started"),
    killed: async () => assert.equal(paseo.calls.at(-1)?.killed, true, "the call is killed"),
  };
}

const ADAPTERS = { real, fake };

const CREATE = scheduleCreateArgv({
  cwd: "/projects/alpha",
  cron: "0 9 * * *",
  timeZone: "Europe/Berlin",
  provider: "claude/sonnet",
  mode: "plan",
  expiryMs: 3_600_000,
  name: " Daily check ",
  prompt: "Check the build.",
})!;
const DELETE = scheduleDeleteArgv("a0000001")!;

/** A limit a program's start on a loaded machine does not reach. */
const LONG: CliLimits = { ...CLI_LIMITS, cliMs: 60_000 };

/** Runs `argvs` one after another on a fresh adapter of each kind; both give `expected`. */
async function same(behaviour: Behaviour, argvs: PaseoArgv[], expected: CliResult[], limits = LONG) {
  for (const [name, make] of Object.entries(ADAPTERS)) {
    const { cli } = make(behaviour);
    const results: CliResult[] = [];
    for (const argv of argvs) results.push(await cli.run(argv, limits));
    assert.deepEqual(results, expected, name);
  }
}

const ROW = {
  id: "a0000001",
  name: "Daily check",
  cadence: "cron:0 9 * * * (Europe/Berlin)",
  target: "new-agent:claude/sonnet",
  status: "active",
  nextRunAt: "2026-12-06T09:00:00.000Z",
  lastRunAt: null,
};

test("contract of the CLI seam: list, create and delete give Paseo's answers on both runners", async () => {
  await same(
    "paseo",
    [scheduleListArgv(), CREATE, scheduleListArgv(), DELETE, scheduleListArgv()],
    [
      { ok: true, output: [] },
      { ok: true, output: ROW },
      { ok: true, output: [{ ...ROW, prompt: "Check the build." }] },
      { ok: true, output: { id: "a0000001", status: "deleted" } },
      { ok: true, output: [] },
    ],
  );
});

test("contract of the CLI seam: an error answer, output that is no JSON and too much output fail alike on both runners", async () => {
  await same("fail", [CREATE], [{ ok: false, why: { kind: "exit", code: 1, signal: null, error: "SCHEDULE_FAILED" } }]);
  await same("not-json", [scheduleListArgv()], [{ ok: false, why: { kind: "not-json" } }]);
  await same("flood", [scheduleListArgv()], [{ ok: false, why: { kind: "too-much-output" } }]);
});

test("contract of the CLI seam: a call that never answers ends at its time limit, killed, on both runners", async () => {
  // A limit the program's start does not reach, so it has noted its pid by then; both runners at once.
  const cliMs = PROCESS_START_MS;
  await Promise.all(
    Object.entries(ADAPTERS).map(async ([name, make]) => {
      const adapter = make("hang");
      const result = await adapter.cli.run(scheduleListArgv(), { ...CLI_LIMITS, cliMs });
      assert.deepEqual(result, { ok: false, why: { kind: "timed-out", ms: cliMs } }, name);
      await adapter.started();
      await adapter.killed();
    }),
  );
});

test("contract of the CLI seam: a stop that begins ends the call under way, killed, on both runners", async () => {
  for (const [name, make] of Object.entries(ADAPTERS)) {
    const adapter = make("hang");
    const running = adapter.cli.run(scheduleListArgv(), LONG);
    await adapter.started();
    adapter.stop.begin();
    assert.deepEqual(await running, { ok: false, why: { kind: "stopped" } }, name);
    await adapter.killed();
    assert.deepEqual(await adapter.cli.run(scheduleListArgv(), LONG), { ok: false, why: { kind: "stopped" } }, name);
  }
});
