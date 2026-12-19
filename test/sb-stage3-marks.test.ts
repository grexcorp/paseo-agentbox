// Ported from Switchboard's `test/stage3-marks.test.ts`; the issue, ticket and spec numbers below are Switchboard's.
// Stage 3 without records (ticket #115): Paseo's schedule list is the only truth. An agent schedule
// of project P is a schedule whose name ends in a mark only Switchboard can make for P, a random value
// and the requested expiry signed with the secret over P. The cap, `GET /schedules`, deletes,
// the settings screen and stage 1 read `paseo schedule ls` each time. A create with an unclear outcome
// counts toward the cap in memory for two CLI time limits; nothing is looked for or deleted after it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI_LIMITS } from "../server/paseo-cli";
import { inProcessPaseo, type InProcessCall } from "./switchboard/fake-paseo";
import { createHost } from "./switchboard/harness";
import { archivedAgents, turnAfter } from "./switchboard/runs";
import { NOW, addAgent, dataDir, waitFor } from "./switchboard/stage2";
import {
  ALPHA,
  ALPHA_ON,
  BETA,
  BETA_ON,
  DAY,
  DELETE_RPC,
  LIST_RPC,
  MARK_FORM,
  MINUTE,
  VALID,
  addAlphaRun,
  addRunIn,
  alphaWith,
  callsOf,
  creates,
  nameIn,
  ready,
} from "./switchboard/stage3";

/** A short CLI time limit, for a call meant to meet it; only with the in-process fake, as a process start can take longer. */
const CLI_MS = 400;

/** The names a schedule identical to Alpha's agent schedule `name` would carry without a valid mark. */
function lookalikes(name: string): Array<{ what: string; name: string }> {
  const [whole, project, random, expiry, signed] = MARK_FORM.exec(name)!;
  const plain = name.slice(0, -whole.length);
  const flip = (hex: string) => `${hex.slice(0, -1)}${hex.endsWith("0") ? "1" : "0"}`;
  return [
    { what: "no mark", name: plain },
    { what: "a changed signature", name: `${plain} #${project}.${random}.${expiry}.${flip(signed!)}` },
    { what: "a changed expiry", name: `${plain} #${project}.${random}.${Number(expiry) + 1000}.${signed}` },
    { what: "a changed random value", name: `${plain} #${project}.${flip(random!)}.${expiry}.${signed}` },
    // The same signature, but no project in the mark.
    { what: "a mark without its project", name: `${plain} #${random}.${expiry}.${signed}` },
  ];
}

test("blocker: a schedule identical to an agent schedule but without a valid mark is never counted, listed, deleted or enabled for stage 1", async (t) => {
  const { host, create, list, remove, cli } = await ready(t, {
    schedules: [],
    agentSchedules: { ...alphaWith({ cap: 1 }), ...BETA_ON },
  });
  // One real create gives the name an agent schedule of Alpha carries; Paseo then loses it.
  assert.equal((await create()).status, 202);
  const name = nameIn(creates(cli)[0]!.argv);
  cli.remove("a0000001");
  const fakes = lookalikes(name).map(({ what, name }, i) => ({
    what,
    ...cli.add({ id: `0c00000${i + 1}`, name, cwd: ALPHA.rootPath, prompt: VALID.prompt }),
  }));
  // Another project's agent schedule, and its name copied onto a schedule in Alpha's root.
  assert.equal((await create(VALID, "agent-2")).status, 202);
  const beta = cli.schedules().find((s) => s.id === "a0000002")!;
  fakes.push(
    { what: "Beta's mark", ...beta },
    { what: "Beta's mark, copied", ...cli.add({ id: "0c000009", name: beta.name, cwd: ALPHA.rootPath }) },
  );

  const listed = await list();
  assert.equal(listed.status, 200);
  assert.deepEqual(JSON.parse(listed.body), { schedules: [] }, "nothing listed");
  // On the settings page only Beta's mark verifies, for Beta, also on the copy in Alpha's root.
  assert.deepEqual(
    (await host.rpc(LIST_RPC, {})).schedules.map((s: { id: string; projectId: string }) => [s.id, s.projectId]),
    [
      ["a0000002", BETA.projectId],
      ["0c000009", BETA.projectId],
    ],
  );
  for (const fake of fakes.slice(0, -2)) {
    await assert.rejects(
      host.rpc(DELETE_RPC, { id: fake.id }),
      /not an agent schedule/,
      `${fake.what}: not deleted from the settings page`,
    );
  }
  for (const fake of fakes) {
    assert.equal((await remove(fake.id)).status, 404, `${fake.what}: not deleted`);
    const run = addAlphaRun(host, { id: `run-${fake.id}`, scheduleId: fake.id, says: "silent" });
    await host.fire("agent.turn.after", turnAfter(run));
  }
  assert.deepEqual(callsOf(cli, "delete"), [], "no CLI delete");
  assert.deepEqual(archivedAgents(host), [], "no run archived");
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "none counted toward Alpha's cap of 1");
});

test("every create's mark names the sender's project", async (t) => {
  const { create, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  assert.equal((await create(VALID, "agent-2")).status, 202);
  assert.deepEqual(
    creates(cli).map((c) => MARK_FORM.exec(nameIn(c.argv))?.[1]),
    [ALPHA.projectId, BETA.projectId],
  );
});

test("blocker: a mark that names Beta but is signed for Alpha verifies for nobody: not for Alpha's agents, not for Beta's, not on the settings page", async (t) => {
  const { host, create, list, remove, cli } = await ready(t, {
    schedules: [],
    agentSchedules: { ...alphaWith({ cap: 1 }), [BETA.projectId]: { ...BETA_ON[BETA.projectId], cap: 1 } },
  });
  assert.equal((await create()).status, 202);
  const name = nameIn(creates(cli)[0]!.argv);
  const [whole, project, random, expiry, signed] = MARK_FORM.exec(name)!;
  assert.equal(project, ALPHA.projectId, "signed for Alpha");
  cli.change("a0000001", { name: `${name.slice(0, -whole.length)} #${BETA.projectId}.${random}.${expiry}.${signed}` });

  for (const agentId of ["agent-1", "agent-2"]) {
    assert.deepEqual(JSON.parse((await list(agentId)).body), { schedules: [] }, `not listed to ${agentId}`);
    assert.equal((await remove("a0000001", agentId)).status, 404, `not deleted by ${agentId}`);
  }
  assert.deepEqual((await host.rpc(LIST_RPC, {})).schedules, [], "not on the settings page");
  await assert.rejects(
    host.rpc(DELETE_RPC, { id: "a0000001" }),
    /not an agent schedule/,
    "not deleted from the settings page",
  );
  for (const [i, project] of [ALPHA, BETA].entries()) {
    const run = addRunIn(host, project, { id: `run-${i}`, scheduleId: "a0000001", says: "silent" });
    await host.fire("agent.turn.after", turnAfter(run));
  }
  assert.deepEqual(archivedAgents(host), [], "no run archived");
  assert.deepEqual(callsOf(cli, "delete"), [], "no CLI delete");
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "not counted toward Alpha's cap of 1");
  assert.equal((await create(VALID, "agent-2")).status, 202, "not counted toward Beta's cap of 1");
});

test("a create with an unclear outcome counts toward the cap: in memory before Paseo's list shows it, through the list after", async (t) => {
  // In the test process, so that only the create meets the short time limit, however loaded the machine is.
  let late: InProcessCall | null = null;
  const paseo = inProcessPaseo({
    now: () => NOW,
    begin: (call) => {
      if (call.argv[1] === "create" && late === null) {
        late = call;
        return new Promise(() => undefined);
      }
      // Paseo makes the late schedule after this list has printed.
      if (call.argv[1] === "ls" && late !== null && !late.done) setImmediate(() => paseo.carryOut(late!));
      return Promise.resolve();
    },
  });
  const { create, list, time } = await ready(
    t,
    { agentSchedules: alphaWith({ cap: 1 }) },
    { limits: { cliMs: CLI_MS } },
    { runner: paseo.runner },
  );
  // The CLI gives up; Paseo makes the schedule only after the next `ls` has printed. Its name and
  // prompt are padded: Paseo's CLI trims both (#82, round trip), and the mark still verifies.
  assert.equal((await create({ ...VALID, name: ` ${VALID.name}\n`, prompt: `${VALID.prompt}\n` })).status, 404);
  assert.equal(
    (await create({ ...VALID, cron: "0 18 * * *" })).status,
    429,
    "counted in memory: the list did not show it",
  );
  assert.deepEqual(
    paseo.schedules.map((s) => [s.id, s.prompt]),
    [["a0000001", VALID.prompt]],
    "Paseo made it now, with the prompt trimmed",
  );
  time.advance(2 * CLI_MS + 1000);
  assert.equal(
    (await create({ ...VALID, cron: "0 19 * * *" })).status,
    429,
    "counted through the list after the window",
  );
  assert.equal(paseo.calls.filter((c) => c.argv[1] === "create").length, 1);
  assert.deepEqual(
    JSON.parse((await list()).body).schedules.map((s: { id: string; name: string }) => [s.id, s.name]),
    [["a0000001", "Switchboard: Daily build check"]],
  );
});

test("a create that fails without Paseo making anything frees its place after two CLI time limits", async (t) => {
  // The CLI's own time limit: no call is to meet it, so the executable fake's calls may take as long as a process
  // start on a loaded machine does.
  const { create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) });
  cli.answer("create", {
    kind: "exit",
    code: 1,
    stderr: JSON.stringify({ error: { code: "SCHEDULE_CREATE_FAILED", message: "x" } }),
  });
  assert.equal((await create()).status, 404);
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create()).status, 429, "within the window");
  time.advance(2 * CLI_LIMITS.cliMs);
  assert.equal((await create()).status, 202, "after the window, the list alone counts");
});

test("the cap counts a create with an unclear outcome at the decision time: one whose two CLI time limits end during the cap's ls no longer counts", async (t) => {
  let duringList = () => {};
  const paseo = inProcessPaseo({
    now: () => NOW,
    begin: (call) => {
      // The first create fails without Paseo making anything; the plugin cannot tell.
      if (call.argv[1] === "create" && paseo.calls.filter((c) => c.argv[1] === "create").length === 1)
        call.answer = "exit";
      if (call.argv[1] === "ls") duringList();
      return Promise.resolve();
    },
  });
  const { create, time } = await ready(
    t,
    { agentSchedules: alphaWith({ cap: 1 }) },
    { limits: { cliMs: CLI_MS } },
    { runner: paseo.runner },
  );
  assert.equal((await create()).status, 404, "the unclear create");
  // The next request begins inside the window; its `ls` takes until the window's end.
  duringList = () => time.advance(2 * CLI_MS);
  assert.equal((await create()).status, 202, "at the decision time the window has ended");
});

test("a create Paseo carries out at any later time counts toward the cap once Paseo's list shows it (#112, adapted)", async (t) => {
  const host = createHost();
  let held: InProcessCall | null = null;
  const paseo = inProcessPaseo({
    now: () => NOW,
    // The first create never answers: the CLI gives up on it after its time limit.
    begin: (call) => {
      if (call.argv[1] === "create" && held === null) {
        held = call;
        return new Promise(() => undefined);
      }
      return Promise.resolve();
    },
  });
  const { create, list, time } = await ready(
    t,
    { agentSchedules: alphaWith({ cap: 1 }) },
    { limits: { cliMs: CLI_MS } },
    { host, runner: paseo.runner },
  );

  assert.equal((await create()).status, 404, "the create the CLI gave up on");
  time.advance(2 * CLI_MS + 1000);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "the place looked free");
  // Now Paseo carries out the first create.
  paseo.carryOut(held!);
  const listed = await list();
  assert.equal(listed.status, 200);
  assert.equal(JSON.parse(listed.body).schedules.length, 2, "both are Alpha's agent schedules");
  assert.equal((await create({ ...VALID, cron: "0 19 * * *" })).status, 429, "the late one counts");
  const alphas = paseo.schedules.filter((s) => s.cwd === ALPHA.rootPath && s.status !== "completed");
  assert.equal(alphas.length, 2, "Paseo holds the two, and no third was created");
});

// #85, recognised by resemblance; decision (d): Switchboard must never act on a schedule of the
// owner's as its own. Before #115, a pending clean-up recognised its schedule by name, cadence, target,
// prompt MAC, working directory, mode and creation time, and took a schedule the owner made later in
// the app with the same fields for the left-behind one and deleted it. Since #115 nothing is looked
// for after a failed create, and only a mark signed for the project makes a schedule an agent
// schedule: the owner's is never listed, counted, deleted or enabled for stage 1.
test("a schedule the owner makes after a failed create, with the same fields, is never deleted, listed, counted or enabled as an agent schedule", async (t) => {
  // The CLI's own time limit: no call is to meet it, and its two limits end before the owner's schedule appears.
  const { host, create, list, remove, cli, time } = await ready(t, {
    schedules: [],
    agentSchedules: alphaWith({ cap: 1 }),
  });
  // Paseo refuses the create and makes nothing.
  cli.answer("create", {
    kind: "exit",
    code: 1,
    stderr: JSON.stringify({ error: { code: "SCHEDULE_CREATE_FAILED", message: "daemon unavailable" } }),
  });
  assert.equal((await create()).status, 404);
  assert.deepEqual(cli.schedules(), [], "Paseo made nothing");

  // Two minutes later the owner sets the schedule up in the app, with the request's fields.
  time.advance(2 * MINUTE);
  cli.add({
    id: "0c000001",
    name: "Switchboard: Daily build check",
    cadence: `cron:${VALID.cron}`,
    target: `new-agent:${VALID.provider}`,
    prompt: VALID.prompt,
    cwd: ALPHA.rootPath,
  });

  time.advance(MINUTE);
  assert.deepEqual(JSON.parse((await list()).body), { schedules: [] }, "not listed");
  assert.equal((await remove("0c000001")).status, 404);
  const run = addAlphaRun(host, { scheduleId: "0c000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), [], "its run is not tidied up");
  assert.deepEqual(callsOf(cli, "delete"), [], "Switchboard deleted a schedule it never made");
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "not counted toward the cap of 1");
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["0c000001", "a0000001"],
  );
});

// A `paseo schedule create` under way when the plugin stops. Paseo's runtime sends `shutdown`, then
// SIGTERM and SIGKILL to the plugin process after 2 s each (packages/server/src/server/plugins/runtime.ts);
// the CLI child is not killed with it and Paseo makes the schedule. Here the first instance's create is
// still waiting when the second instance starts on the same host and data, as after that kill. Since #115 the
// second instance keeps nothing about the create either: Paseo's list shows the schedule with its mark,
// signed with the same secret, and that is what counts (#83, lost intent).
test("a create under way when the plugin stops: after the restart the schedule Paseo made still counts toward the cap", async (t) => {
  const over = { agentSchedules: alphaWith({ cap: 1 }) };
  // The CLI's own time limit: no call is to meet it, the stop ends the create under way.
  const first = await ready(t, over);
  // Paseo makes the schedule; the CLI's answer never reaches the plugin.
  first.cli.answer("create", { kind: "created-then", then: "hang" });
  const under = first.create().catch(() => null);
  await waitFor(() => first.cli.schedules().length === 1, "Paseo made the schedule");
  await first.stop();
  await under;

  const again = await ready(t, over, {}, { host: first.host, cli: first.cli });
  first.cli.answer("create", { kind: "paseo" });
  const second = await again.create({ ...VALID, cron: "0 18 * * *" });
  const alpha = first.cli
    .schedules()
    .filter((s) => s.cwd === ALPHA.rootPath)
    .map((s) => s.id);
  assert.ok(
    !(second.status === 202 && alpha.length > 1),
    `cap 1 exceeded: status ${second.status}, Paseo holds ${alpha.join(", ")} for Alpha`,
  );
});

test("fail closed: when Paseo's list cannot be read, a create and a delete are refused and stage 1 leaves an agent schedule's run alone", async (t) => {
  const { host, create, remove, cli } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  cli.answer("ls", {
    kind: "exit",
    code: 1,
    stderr: JSON.stringify({ error: { code: "DAEMON_UNAVAILABLE", message: "x" } }),
  });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 404);
  assert.equal(creates(cli).length, 1, "no second create");
  assert.equal((await remove("a0000001")).status, 404);
  assert.deepEqual(callsOf(cli, "delete"), []);
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal(host.agents.get("run-1")!.metadata["switchboard/handled"], undefined, "not even marked");
});

test("GET /schedules shows the name without the mark and the expiry from the mark, also after a restart", async (t) => {
  const first = await ready(t);
  assert.equal((await first.create({ ...VALID, expiresIn: "7d" })).status, 202);
  const expected = [
    {
      id: "a0000001",
      name: "Switchboard: Daily build check",
      cron: VALID.cron,
      timezone: null,
      nextRunAt: "2026-12-06T09:00:00.000Z",
      expiresAt: new Date(Date.parse(NOW) + 7 * DAY).toISOString(),
    },
  ];
  assert.deepEqual(JSON.parse((await first.list()).body), { schedules: expected });
  await first.stop();

  // A new part on the same host and data, as after a restart of the plugin.
  const again = await ready(t, {}, {}, { host: first.host, cli: first.cli });
  assert.deepEqual(JSON.parse((await again.list()).body), { schedules: expected });
});

test("stage 1: a silent run of a schedule with a valid mark for the run's project is archived", async (t) => {
  const { host, create } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

// Tidying up gives no new rights, it only archives silent runs: an agent schedule's runs are tidied up as long as Paseo
// lists the schedule with its mark, whether its project still allows schedules set by agents or not (GLOSSARY "Enabled
// schedule").
test("stage 1: a silent run of an agent schedule is archived also once stage 3 is off for its project", async (t) => {
  const { host, create, settle } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  await settle({ agentSchedules: alphaWith({ enabled: false }) });
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("stage 1: a run of a schedule the owner did not enable, in a project without settings for schedules set by agents, reads no schedule list", async (t) => {
  const { host, cli, settle } = await ready(t, { schedules: [] });
  await settle({ agentSchedules: {} });
  const before = callsOf(cli, "ls").length;
  const run = addAlphaRun(host, { scheduleId: "a0000009", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal(
    callsOf(cli, "ls").length,
    before,
    "no ls: agent schedules exist only in projects that had settings for them",
  );
});

test("stage 1: a report run of an agent schedule sends its push also once messages between projects are off", async (t) => {
  const { host, create, settle } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  await settle({ stage2Enabled: false });
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "2" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal((host.notifications.at(-1) as { key?: string } | undefined)?.key, "switchboard:run:run-1");
});

test("stage 1: a run of an agent schedule placed in another project than the mark's is left alone", async (t) => {
  const { host, create } = await ready(t, { schedules: [], agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create(VALID, "agent-2")).status, 202, "Beta's agent schedule");
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
});

test("stage 3 writes nothing into the private folder", async (t) => {
  const host = createHost();
  const { create, list, remove } = await ready(t, {}, {}, { host });
  const before = readdirSync(dataDir(host)).sort();
  assert.ok(before.includes("secret") && before.includes("token-sha256"), before.join(", "));
  assert.equal((await create()).status, 202);
  assert.equal((await list()).status, 200);
  assert.equal((await remove("a0000001")).status, 202);
  assert.deepEqual(readdirSync(dataDir(host)).sort(), before);
});

test("a name or prompt sent with an unpaired surrogate reaches the CLI with U+FFFD in its place; the mark arrives whole and the schedule is an agent schedule", async (t) => {
  const { create, list, cli } = await ready(t);
  const replacement = String.fromCodePoint(0xfffd);
  // A lone high surrogate at the end of the name, a lone low one inside the prompt, written as JSON escapes.
  const body = JSON.stringify({ ...VALID, name: "Build check X", prompt: "Check the build Y and report." })
    .replace("check X", "check \\ud83d")
    .replace("build Y and", "build \\udc00 and");
  assert.equal((await create(body)).status, 202);
  const argv = creates(cli)[0]!.argv;
  assert.match(nameIn(argv), MARK_FORM);
  assert.ok(nameIn(argv).startsWith(`Switchboard: Build check ${replacement} #`), nameIn(argv));
  assert.equal(argv.at(-1), `Check the build ${replacement} and report.`);
  assert.deepEqual(
    JSON.parse((await list()).body).schedules.map((s: { name: string }) => s.name),
    [`Switchboard: Build check ${replacement}`],
  );
});

// ---- Schedules made with a stored secret ----------------------------------------------------------------------------
// The mark format is the product's: a schedule made earlier carries a mark signed with the secret stored in the part's
// data folder. The fixture is a mark computed once with Switchboard's code (`test/sb-keys.test.ts`, `MARKS`), on a part
// whose data folder holds that secret.

/** The secret Switchboard signed the fixture's mark with (`SECRET_A` in `test/sb-keys.test.ts`). */
const SWITCHBOARD_SECRET = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
const WEB_SHOP = { projectId: "prj_0123456789abcdef", name: "web-shop", rootPath: "/projects/web-shop" };
/** A schedule name as Switchboard made it for the web-shop project, expiring 2026-12-20T09:00:00Z. */
const SWITCHBOARD_NAME = "Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f9.1797757200000.795e15ffdf8c7929";
const SWITCHBOARD_ID = "0d000001";

/** The part's data folder holding the fixture's secret. */
function switchboardSecret(data: string): void {
  const dir = join(data, "switchboard");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "secret"), SWITCHBOARD_SECRET, { mode: 0o600 });
  const fingerprint = createHash("sha256").update(`${SWITCHBOARD_SECRET}\nnone`, "utf8").digest("hex");
  writeFileSync(join(dir, "fingerprint"), fingerprint, { mode: 0o600 });
}

/** Stage 3 on for Alpha and for web-shop with `cap`, web-shop's agent-3, and the fixture's schedule in Paseo's list. */
async function withSwitchboardSchedule(t: TestContext, cap: number) {
  const rules = {
    ...ALPHA_ON,
    [WEB_SHOP.projectId]: { enabled: true, cap, allowed: [{ provider: VALID.provider, mode: VALID.mode }] },
  };
  const started = await ready(t, { agentSchedules: rules }, {}, { seed: switchboardSecret });
  started.host.projects.set(WEB_SHOP.projectId, WEB_SHOP);
  addAgent(started.host, "agent-3", { id: WEB_SHOP.projectId, name: WEB_SHOP.name });
  started.cli.add({ id: SWITCHBOARD_ID, name: SWITCHBOARD_NAME, cwd: WEB_SHOP.rootPath });
  return started;
}

test("a schedule made with the stored secret is listed, counted and deletable here: its mark verifies", async (t) => {
  const { host, create, list, remove, cli } = await withSwitchboardSchedule(t, 1);
  assert.deepEqual(JSON.parse((await list("agent-3")).body), {
    schedules: [
      {
        id: SWITCHBOARD_ID,
        name: "Switchboard: daily",
        cron: "0 7 * * *",
        timezone: null,
        nextRunAt: "2026-12-06T07:00:00.000Z",
        expiresAt: "2026-12-20T09:00:00.000Z",
      },
    ],
  });
  assert.deepEqual(
    (await host.rpc(LIST_RPC, {})).schedules.map((s: { id: string; projectId: string; stage3On: boolean }) => [
      s.id,
      s.projectId,
      s.stage3On,
    ]),
    [[SWITCHBOARD_ID, WEB_SHOP.projectId, true]],
  );
  assert.equal((await create(VALID, "agent-3")).status, 429, "counted toward web-shop's cap of 1");
  assert.deepEqual(JSON.parse((await list()).body), { schedules: [] }, "not one of Alpha's");
  assert.equal((await remove(SWITCHBOARD_ID)).status, 404, "not deleted by Alpha's agent");
  assert.equal((await remove(SWITCHBOARD_ID, "agent-3")).status, 202, "deleted by web-shop's agent");
  assert.deepEqual(
    callsOf(cli, "delete").map((c) => c.argv),
    [["schedule", "delete", SWITCHBOARD_ID, "--json"]],
  );
  assert.equal((await create(VALID, "agent-3")).status, 202, "its place is free again");
});

test("a schedule made with the stored secret can be deleted on the settings screen", async (t) => {
  const { host, cli } = await withSwitchboardSchedule(t, 1);
  assert.deepEqual(await host.rpc(DELETE_RPC, { id: SWITCHBOARD_ID }), { deleted: true });
  assert.deepEqual(cli.schedules(), []);
});

test("blocker: a schedule with Switchboard's name but no valid mark is never deleted, by an agent or on the settings screen", async (t) => {
  const { host, list, remove, cli } = await withSwitchboardSchedule(t, 1);
  const flipped = `${SWITCHBOARD_NAME.slice(0, -1)}${SWITCHBOARD_NAME.endsWith("0") ? "1" : "0"}`;
  const unsigned = SWITCHBOARD_NAME.replace(/ #.*$/, "");
  cli.add({ id: "0d000002", name: flipped, cwd: WEB_SHOP.rootPath });
  cli.add({ id: "0d000003", name: unsigned, cwd: WEB_SHOP.rootPath });
  for (const id of ["0d000002", "0d000003"]) {
    assert.equal((await remove(id, "agent-3")).status, 404, id);
    await assert.rejects(host.rpc(DELETE_RPC, { id }), /not an agent schedule/, id);
  }
  assert.deepEqual(
    JSON.parse((await list("agent-3")).body).schedules.map((s: { id: string }) => s.id),
    [SWITCHBOARD_ID],
  );
  assert.deepEqual(callsOf(cli, "delete"), [], "no CLI delete");
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    [SWITCHBOARD_ID, "0d000002", "0d000003"],
  );
});
