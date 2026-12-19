// The fake `paseo` executable's behaviours that blocker tests rely on, each against the Paseo 0.18.2
// source its doc comment in `test/switchboard/fake-paseo.ts` names (ported from Switchboard), and the
// in-process fake as the part's `PaseoCli` runs it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_LIMITS, PaseoCli, scheduleCreateArgv, scheduleDeleteArgv, scheduleListArgv } from "../server/paseo-cli";
import { Lifetime } from "../server/lifetime";
import { inProcessPaseo, installFakePaseo, type InProcessCall } from "./switchboard/fake-paseo";
import { PROCESS_START_MS, until } from "./harness";
import { CLI_BOUNDS, openPart } from "./switchboard/harness";

function fake(_t: TestContext) {
  const cli = installFakePaseo(mkdtempSync(join(tmpdir(), "av-sb-fake-paseo-")));
  const run = (...args: string[]) => JSON.parse(execFileSync(join(cli.bin, "paseo"), args, { encoding: "utf8" }));
  return { cli, run };
}

const CREATE = [
  "schedule",
  "create",
  "--cron",
  "0 9 * * *",
  "--provider",
  "claude/sonnet",
  "--cwd",
  "/projects/alpha",
  "--json",
];

test("create keeps the name and the prompt trimmed at both ends and otherwise as given; a blank name is none", (t) => {
  const { cli, run } = fake(t);
  const mark = " #0123456789abcdef.1767225600000.0123456789abcdef";
  const name = `Switchboard: ${"x".repeat(133 - 13 - mark.length)}${mark}`;
  assert.equal(name.length, 133);
  const made = run(...CREATE, "--name", ` ${name}\n`, "--", "\n  Check the build.  \t");
  assert.equal(made.name, name);
  run(...CREATE, "--name", "   ", "--", "Second");
  assert.deepEqual(
    cli.schedules().map((s) => [s.name, s.prompt]),
    [
      [name, "Check the build."],
      [null, "Second"],
    ],
  );
});

test("ls prints every new-agent schedule in one answer, without the ones that target an existing agent", (t) => {
  const { cli, run } = fake(t);
  for (let n = 0; n < 250; n++) cli.add({ id: `b${String(n).padStart(7, "0")}` });
  cli.add({ id: "c0000001", target: "agent:agent-1" });
  const rows = run("schedule", "ls", "--json") as Array<{ id: string }>;
  assert.equal(rows.length, 250);
  assert.ok(!rows.some((r) => r.id === "c0000001"));
});

test("delete answers { id, status: deleted }, for an unknown ID too", (t) => {
  const { cli, run } = fake(t);
  cli.add({ id: "b0000001" });
  assert.deepEqual(run("schedule", "delete", "b0000001", "--json"), { id: "b0000001", status: "deleted" });
  assert.deepEqual(run("schedule", "delete", "ffffffff", "--json"), { id: "ffffffff", status: "deleted" });
  assert.deepEqual(cli.schedules(), []);
});

test("a create the CLI gave up on lands later: after the next ls has printed", async (t) => {
  const { cli, run } = fake(t);
  cli.answer("create", { kind: "late" });
  // The CLI gives up once the daemon has taken the create, not after a fixed time a slow start could run past.
  const create = spawn(join(cli.bin, "paseo"), [...CREATE, "--name", "Late", "--", "Prompt"], { stdio: "ignore" });
  const ended = once(create, "exit");
  await until(() => existsSync(join(cli.bin, "late.json")), "the fake took the create");
  create.kill("SIGTERM");
  assert.deepEqual(await ended, [null, "SIGTERM"]);
  assert.deepEqual(run("schedule", "ls", "--json"), []);
  assert.deepEqual(
    cli.schedules().map((s) => s.name),
    ["Late"],
  );
});

/** A create as the part builds it, with `name` and `prompt`. */
function createArgv(name: string, prompt: string) {
  const argv = scheduleCreateArgv({
    cwd: "/projects/alpha",
    cron: "0 9 * * *",
    timeZone: null,
    provider: "claude/sonnet",
    mode: "plan",
    expiryMs: 3_600_000,
    name,
    prompt,
  });
  assert.ok(argv);
  return argv;
}

test("the in-process fake answers the part's runner through its runner option: create, list and delete as Paseo", async () => {
  const fake = inProcessPaseo({ now: () => "2026-12-05T10:00:00.000Z", begin: async () => undefined });
  const cli = new PaseoCli({ lifetime: new Lifetime(), env: {}, runner: fake.runner });
  const made = await cli.run(createArgv(" Daily check ", "Check the build."), CLI_LIMITS);
  assert.ok(made.ok);
  const id = (made.output as { id: string }).id;
  const listed = await cli.run(scheduleListArgv(), CLI_LIMITS);
  assert.ok(listed.ok);
  assert.deepEqual(
    (listed.output as Array<{ id: string; name: string }>).map((row) => [row.id, row.name]),
    [[id, "Daily check"]],
  );
  assert.equal(fake.schedules[0]?.expiresAt, "2026-12-05T11:00:00.000Z");
  const deleteArgv = scheduleDeleteArgv(id);
  assert.ok(deleteArgv);
  assert.deepEqual((await cli.run(deleteArgv, CLI_LIMITS)).ok, true);
  assert.deepEqual(fake.schedules, []);
  assert.deepEqual(
    fake.calls.map((call) => [call.argv[1], call.timeoutMs, call.killed]),
    [
      ["create", CLI_LIMITS.cliMs, false],
      ["ls", CLI_LIMITS.cliMs, false],
      ["delete", CLI_LIMITS.cliMs, false],
    ],
  );
});

test("a call the runner gives up on at its time limit is killed, and Paseo still carries it out when released", async () => {
  let release!: () => void;
  const fake = inProcessPaseo({
    now: () => "2026-12-05T10:00:00.000Z",
    begin: () => new Promise<void>((resolve) => (release = resolve)),
  });
  const cli = new PaseoCli({ lifetime: new Lifetime(), env: {}, runner: fake.runner });
  const result = await cli.run(createArgv("Late", "Prompt"), { ...CLI_LIMITS, cliMs: 50 });
  assert.deepEqual(result, { ok: false, why: { kind: "timed-out", ms: 50 } });
  const call: InProcessCall | undefined = fake.calls[0];
  assert.equal(call?.killed, true);
  assert.equal(fake.schedules.length, 0);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([call?.done, fake.schedules.map((s) => s.name)], [true, ["Late"]]);
});

test("a call under way when the stop begins is killed as the CLI's kill does", async () => {
  const fake = inProcessPaseo({
    now: () => "2026-12-05T10:00:00.000Z",
    begin: () => new Promise<void>(() => undefined),
  });
  const stop = new Lifetime();
  const cli = new PaseoCli({ lifetime: stop, env: {}, runner: fake.runner });
  const running = cli.run(scheduleListArgv(), CLI_LIMITS);
  stop.begin();
  assert.deepEqual(await running, { ok: false, why: { kind: "stopped" } });
  assert.equal(fake.calls[0]?.killed, true);
});

test("the part's harness refuses a time limit below PROCESS_START_MS on a CLI call while a real paseo would start; the in-process fake takes any", async () => {
  const dir = mkdtempSync(join(tmpdir(), "av-sb-fake-paseo-"));
  const executable = { env: { PASEO_HOME: dir, PATH: installFakePaseo(dir).path } };
  assert.ok(CLI_BOUNDS.includes("cliMs"), "the time limit of one CLI call is among the limits that bound a CLI call");
  for (const limit of CLI_BOUNDS) {
    const limits = { [limit]: PROCESS_START_MS - 1 };
    await assert.rejects(
      openPart({ ...executable, deps: { limits } }),
      new RegExp(`${limit} of ${PROCESS_START_MS - 1} ms`),
      limit,
    );
    for (const options of [
      { ...executable, deps: { limits: { [limit]: PROCESS_START_MS } } },
      {
        ...executable,
        deps: { limits },
        runner: inProcessPaseo({ now: () => "2026-12-05T10:00:00.000Z", begin: async () => undefined }).runner,
      },
      { env: { PASEO_HOME: dir, PATH: mkdtempSync(join(tmpdir(), "av-sb-no-paseo-")) }, deps: { limits } },
    ]) {
      const part = await openPart(options);
      await part.close();
    }
  }
});
