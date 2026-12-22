// The in-process fake `paseo` (`test/switchboard/fake-paseo.ts`) as the part's `PaseoCli` runs it: the behaviours
// of Paseo that blocker tests rely on, each against the Paseo 0.18.2 source the fake's header names, and what it does
// beyond the contract of the CLI seam (test/sb-cli-contract.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CLI_LIMITS, PaseoCli, scheduleCreateArgv, scheduleDeleteArgv, scheduleListArgv } from "../server/paseo-cli";
import { Lifetime } from "../server/lifetime";
import { fakePaseo, inProcessPaseo, type InProcessCall } from "./switchboard/fake-paseo";
import { hostProfile } from "../server/host-profile";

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

/** The fake `paseo` behind a `PaseoCli`; `run` gives a call's output, which must succeed. */
function fake() {
  const paseo = fakePaseo(() => "2026-12-05T10:00:00.000Z");
  const cli = new PaseoCli({ lifetime: new Lifetime(), profile: hostProfile({}), env: {}, runner: paseo.runner });
  const run = async (argv: Parameters<PaseoCli["run"]>[0] | null) => {
    assert.ok(argv);
    const result = await cli.run(argv, CLI_LIMITS);
    assert.ok(result.ok, JSON.stringify(result));
    return result.output;
  };
  return { paseo, run };
}

test("create keeps the name and the prompt trimmed at both ends and otherwise as given; a blank name is none", async () => {
  const { paseo, run } = fake();
  const mark = " #0123456789abcdef.1767225600000.0123456789abcdef";
  const name = `Switchboard: ${"x".repeat(133 - 13 - mark.length)}${mark}`;
  assert.equal(name.length, 133);
  const made = (await run(createArgv(` ${name}\t`, "\n  Check the build.  \t"))) as { name: string };
  assert.equal(made.name, name);
  await run(createArgv("   ", "Second"));
  assert.deepEqual(
    paseo.schedules().map((s) => [s.name, s.prompt]),
    [
      [name, "Check the build."],
      [null, "Second"],
    ],
  );
});

test("ls prints every new-agent schedule in one answer, without the ones that target an existing agent", async () => {
  const { paseo, run } = fake();
  for (let n = 0; n < 250; n++) paseo.add({ id: `b${String(n).padStart(7, "0")}` });
  paseo.add({ id: "c0000001", target: "agent:agent-1" });
  const rows = (await run(scheduleListArgv())) as Array<{ id: string }>;
  assert.equal(rows.length, 250);
  assert.ok(!rows.some((r) => r.id === "c0000001"));
});

test("delete answers { id, status: deleted }, for an unknown ID too", async () => {
  const { paseo, run } = fake();
  paseo.add({ id: "b0000001" });
  assert.deepEqual(await run(scheduleDeleteArgv("b0000001")), { id: "b0000001", status: "deleted" });
  assert.deepEqual(await run(scheduleDeleteArgv("ffffffff")), { id: "ffffffff", status: "deleted" });
  assert.deepEqual(paseo.schedules(), []);
});

test("the in-process fake answers the part's runner through its runner option: create, list and delete as Paseo", async () => {
  const fake = inProcessPaseo({ now: () => "2026-12-05T10:00:00.000Z", begin: async () => undefined });
  const cli = new PaseoCli({ lifetime: new Lifetime(), profile: hostProfile({}), env: {}, runner: fake.runner });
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
  const cli = new PaseoCli({ lifetime: new Lifetime(), profile: hostProfile({}), env: {}, runner: fake.runner });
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
  const cli = new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: {}, runner: fake.runner });
  const running = cli.run(scheduleListArgv(), CLI_LIMITS);
  stop.begin();
  assert.deepEqual(await running, { ok: false, why: { kind: "stopped" } });
  assert.equal(fake.calls[0]?.killed, true);
});
