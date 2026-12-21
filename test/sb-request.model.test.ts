// Ported from Switchboard's `test/request.model.test.ts`; the issue numbers below are Switchboard's.
// The event-sequence model for stages 2 and 3 (issue #46): random sequences of requests, settings
// changes, Paseo and CLI calls that are slow, run over their time limit or fail, owner actions and
// restarts, against the real part. The events, the invariants and the model's assumptions are
// described in test/switchboard/request-model.ts. A failure prints the seed, the path, the events and
// what happened. `FC_SEED` and `FC_RUNS` set seed and runs (test/property.ts); runs repeat
// exactly, alone (node --import tsx --test test/sb-request.model.test.ts) and next to other processes, unless
// one of them takes the listen port (the story then says so).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { close, closeSync, constants, mkdtempSync, open, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import net from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import fc from "fast-check";
import { requestText } from "../server/switchboard/texts";
import { propertyOptions } from "./property";
import { firstListenPort } from "./switchboard/stage2";
import {
  MOVED,
  OWNER_AGENTS,
  TARGET_NAMES,
  World,
  describeEvent,
  installModelHooks,
  runModel,
  type Change,
  type Faults,
  type ModelEvent,
} from "./switchboard/request-model";

let uninstall: (() => void) | null = null;
before(() => {
  uninstall = installModelHooks();
});
after(() => uninstall?.());

const project = fc.constantFrom("alpha" as const, "beta" as const, "gamma" as const);
/** Mostly the owner's agents, sometimes an agent a message started. */
const sender = fc.oneof(
  { weight: 3, arbitrary: fc.nat({ max: OWNER_AGENTS.length - 1 }) },
  { weight: 1, arbitrary: fc.nat({ max: 7 }) },
);
/** Half the time the agent the latest message started, so that threads get many replies. */
const holder = fc.oneof(fc.constant(-1), fc.nat({ max: 7 }));
/** Mostly names that exist from the start. */
const target = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("Beta", "Beta", "Gamma", "Alpha") },
  { weight: 1, arbitrary: fc.constantFrom(...TARGET_NAMES) },
);

const changeArb: fc.Arbitrary<Change> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ k: fc.constant("pair" as const), from: project, to: project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("model" as const), from: project, to: project }) },
  { weight: 1, arbitrary: fc.constant({ k: "stage2" as const }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("same" as const), project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("stage3" as const), project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("cap" as const), project, cap: fc.integer({ min: 1, max: 3 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("approve" as const), project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("rate" as const), limit: fc.constantFrom(1, 2, 1000) }) },
);

const bodyArb = fc.oneof(
  { weight: 8, arbitrary: fc.constant("ok" as const) },
  { weight: 1, arbitrary: fc.constantFrom("bad" as const, "big" as const, "huge" as const) },
);

const eventArb: fc.Arbitrary<ModelEvent> = fc.oneof(
  { weight: 7, arbitrary: fc.record({ t: fc.constant("message" as const), from: sender, to: target, body: bodyArb }) },
  { weight: 7, arbitrary: fc.record({ t: fc.constant("reply" as const), from: holder, body: bodyArb }) },
  {
    weight: 5,
    arbitrary: fc.record({
      t: fc.constant("schedule" as const),
      from: sender,
      providerMode: fc.oneof(
        { weight: 4, arbitrary: fc.constant("approved" as const) },
        { weight: 1, arbitrary: fc.constant("other" as const) },
      ),
      cron: fc.oneof(
        { weight: 4, arbitrary: fc.constant("daily" as const) },
        { weight: 1, arbitrary: fc.constant("tight" as const) },
      ),
      expiry: fc.oneof(
        { weight: 4, arbitrary: fc.constant("7d" as const) },
        { weight: 1, arbitrary: fc.constant("60d" as const) },
      ),
      body: fc.oneof(
        { weight: 8, arbitrary: fc.constant("ok" as const) },
        { weight: 1, arbitrary: fc.constantFrom("bad" as const, "huge" as const) },
      ),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("list" as const), from: sender }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant("delete" as const), from: sender, pick: fc.nat({ max: 7 }) }) },
  { weight: 6, arbitrary: fc.record({ t: fc.constant("settings" as const), change: changeArb }) },
  // One Paseo time limit, the create and CLI limit, and eight days (threads and schedules expire).
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant("time" as const),
      ms: fc.constantFrom(10_000, 30_000, 30_000, 8 * 24 * 60 * 60 * 1000),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("owner-delete" as const), pick: fc.nat({ max: 7 }) }) },
  { weight: 1, arbitrary: fc.constant({ t: "owner-list" as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant("rename" as const),
      project: fc.constantFrom("beta" as const, "gamma" as const),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant("remove" as const),
      project: fc.constantFrom("beta" as const, "gamma" as const),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("archive" as const), agent: sender }) },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant("turn" as const),
      agent: fc.nat({ max: OWNER_AGENTS.length - 1 }),
      running: fc.boolean(),
      permission: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ t: "restart" as const }) },
);

const faultsArb: fc.Arbitrary<Faults> = fc.record({
  paseo: fc.array(
    fc.oneof({ weight: 14, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
    { maxLength: 80 },
  ),
  cli: fc.array(
    fc.oneof(
      { weight: 6, arbitrary: fc.constant("paseo" as const) },
      { weight: 1, arbitrary: fc.constantFrom("exit" as const, "made-then-exit" as const) },
    ),
    { maxLength: 30 },
  ),
});

const eventsArb = fc.array(eventArb, { minLength: 1, maxLength: 30, size: "max" });

// Seed -1889897043: a run ended by a violation while the launch hook of an agent a message had just created waited on
// a Paseo call the scheduler held. The stop waits for that hook, so the end of the run must answer the calls already
// waiting, not only later ones.
test(
  "request model: a run cut short while a hook waits on the scheduler still stops",
  { timeout: 60_000 },
  async () => {
    const [s] = fc.sample(fc.scheduler(), { seed: 1, numRuns: 1 });
    const world = new World(s!, { paseo: [], cli: [] });
    const turns = () => new Promise((resolve) => setImmediate(resolve));
    try {
      await world.begin();
      world.run({ t: "message", from: 0, to: "Beta", body: "ok" }, 0);
      for (;;) {
        for (let i = 0; i < 50; i++) await turns();
        const created = world.story.some((line) => /^agents\.create for request #\d+: answers$/.test(line));
        if (created && s!.count() > 0) break;
        assert.ok(s!.count() > 0, `nothing waits once the agent is created:\n${world.story.join("\n")}`);
        await s!.waitNext(1);
      }
    } finally {
      await world.dispose();
    }
    assert.ok(world.story.includes("plugin stopped #1"), world.story.join("\n"));
  },
);

// A stop that does not end leaves the process in a state no later run can trust (it may still run and reach the
// next run's hooks), so the test process ends at once with the stuck run's story: for the end's own stop and for a
// restart's stop still under way.
test(
  "request model: a stop that does not end, its own or a restart's, ends the test process with the run's story",
  { timeout: 60_000 },
  async () => {
    const run = (mode: string) =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const child = spawn(process.execPath, ["--import", "tsx", "test/switchboard/stuck-stop.ts", mode], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("close", (code) => resolve({ code, out }));
      });
    for (const [mode, result] of await Promise.all(
      ["own", "restart"].map(async (mode) => [mode, await run(mode)] as const),
    )) {
      assert.equal(result.code, 1, `${mode}: ${result.out}`);
      assert.match(result.out, /did not stop within \d+ ms/, mode);
      assert.match(result.out, /What happened:\n.*plugin stop #1/s, mode);
      assert.doesNotMatch(result.out, /dispose returned/, mode);
    }
  },
);

/**
 * Another test process's server on a port of its own choosing, as `npm test` runs many at once: it takes `port` (any
 * free one for 0) and drops every connection, or answers each 404 with a body of its own. A plain `net` server that
 * writes the HTTP answer itself, so the model's hooks on this process's HTTP servers never see its requests, as for a
 * server in another process. Returns its port, how many connections reached it, and how to close it.
 */
async function neighbour(
  port: number,
  answer: "drop" | "404" = "drop",
): Promise<{ port: number; reached: () => number; close: () => Promise<void> }> {
  const body = '{"error":"another process"}';
  let reached = 0;
  const server = net.createServer((socket) => {
    reached++;
    if (answer === "drop") return void socket.destroy();
    socket.once("data", () =>
      socket.end(
        "HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\n" +
          `content-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
      ),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    port: (server.address() as net.AddressInfo).port,
    reached: () => reached,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// CI's stress job on 684147e, reproduced under load (seed 418038130): between the model's `firstListenPort()` and the
// part's bind, another test process took the port. The part's bind failed, its requests reached the other server,
// and the run broke off before its first event ("the first agent schedule answered 404"). The model moves to
// another free port, as `listenOnFreePort` does.
test("request model: a listen port another process took before the first bind moves to a free one", async () => {
  const taken = await neighbour(0);
  try {
    let asked = 0;
    const ports = async () => (++asked === 1 ? taken.port : firstListenPort());
    const [s] = fc.sample(fc.scheduler(), { seed: 1, numRuns: 1 });
    const world = await runModel(s!, [{ t: "list", from: 0 }], { paseo: [], cli: [] }, undefined, { ports });
    assert.deepEqual(world.violations, [], world.story.join("\n"));
    assert.equal(asked, 2, world.story.join("\n"));
    assert.equal(taken.reached(), 0, world.story.join("\n"));
    assert.equal(world.outcomes.get("list 200"), 1, world.story.join("\n"));
  } finally {
    await taken.close();
  }
});

// The same between a restart's stop and its start: the port the part held is free for a moment, and another process
// can take it. The model moves to another free port then too.
test("request model: a listen port another process took during a restart moves to a free one", async () => {
  const held: { taken?: Awaited<ReturnType<typeof neighbour>> } = {};
  try {
    const stopped = async (port: number) => void (held.taken = await neighbour(port));
    const [s] = fc.sample(fc.scheduler(), { seed: 1, numRuns: 1 });
    const world = await runModel(s!, [{ t: "restart" }], { paseo: [], cli: [] }, undefined, { stopped });
    assert.ok(held.taken, world.story.join("\n"));
    assert.deepEqual(world.violations, [], world.story.join("\n"));
    assert.ok(world.story.includes(MOVED), world.story.join("\n"));
    assert.notEqual(world.versions.at(-1)!.listenPort, held.taken.port, world.story.join("\n"));
  } finally {
    await held.taken?.close();
  }
});

// A request sent while the restarted part has not moved yet reaches the other process and gets its answer, not the
// plugin's: the model holds it apart from the plugin's answers and excuses it only for a port it found taken.
test("request model: an answer from the process that took the port during a restart is not the plugin's", async () => {
  const held: { taken?: Awaited<ReturnType<typeof neighbour>> } = {};
  try {
    const stopped = async (port: number) => void (held.taken = await neighbour(port, "404"));
    const [s] = fc.sample(fc.scheduler(), { seed: 1, numRuns: 1 });
    const events: ModelEvent[] = [{ t: "restart" }, { t: "list", from: 0 }, { t: "list", from: 0 }];
    const world = await runModel(s!, events, { paseo: [], cli: [] }, undefined, { stopped });
    assert.ok(held.taken !== undefined && held.taken.reached() > 0, world.story.join("\n"));
    assert.deepEqual(world.violations, [], world.story.join("\n"));
    assert.ok(world.outcomes.get("answered by another process")! > 0, world.story.join("\n"));
    assert.ok(world.story.includes(MOVED), world.story.join("\n"));
  } finally {
    await held.taken?.close();
  }
});

test("request model: every invariant holds over random event sequences", async (t) => {
  const options = propertyOptions({ seed: 45, numRuns: 100 });
  const started = Date.now();
  const digest = createHash("sha256");
  const outcomes = new Map<string, number>();
  await fc.assert(
    fc.asyncProperty(eventsArb, faultsArb, fc.scheduler(), async (events, faults, s) => {
      const world = await runModel(s, events, faults);
      digest.update(world.digest());
      for (const [outcome, n] of world.outcomes) outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + n);
      if (world.violations.length > 0) {
        throw new Error(
          [
            "Violations:",
            ...world.violations.map((v) => `  ${v.inv}: ${v.message}`),
            "Events:",
            ...events.map((e, i) => `  ${i + 1}. ${describeEvent(e)}`),
            `Faults: ${JSON.stringify(faults)}`,
            "What happened:",
            ...world.story.map((line) => `  ${line}`),
          ].join("\n"),
        );
      }
    }),
    options,
  );
  t.diagnostic(`seed ${options.seed}, ${options.numRuns} runs, ${Date.now() - started} ms`);
  t.diagnostic(`digest ${digest.digest("hex").slice(0, 16)}`);
  t.diagnostic(`outcomes ${JSON.stringify(Object.fromEntries([...outcomes].sort()))}`);
  assert.ok(outcomes.size > 0);
});

// Ticket B64: right after a restart the new part reads its keys and thread counters from real files, and only then
// the settings. The model went quiet while such a file access was still under way, so the scheduler chose from a
// queue that held the part's `settings.read` or not, by real time: the same inputs told another story in up to a
// quarter of the runs with a restart. The same inputs and the same scheduler seed must tell the same story.
test("request model: the same inputs with a restart tell the same story twice", async () => {
  const withRestart = fc.tuple(eventsArb, faultsArb).filter(([events]) => {
    const restart = events.findIndex((e) => e.t === "restart");
    const requests = ["message", "reply", "schedule", "list", "delete"];
    return restart >= 0 && events.slice(restart + 1).some((e) => requests.includes(e.t));
  });
  const inputs = fc.sample(withRestart, { seed: 64, numRuns: 20 });
  const story = async (events: ModelEvent[], faults: Faults) => {
    const [s] = fc.sample(fc.scheduler(), { seed: 64, numRuns: 1 });
    return runModel(s!, events, faults);
  };
  for (const [i, [events, faults]] of inputs.entries()) {
    const first = await story(events, faults);
    const second = await story(events, faults);
    assert.equal(
      second.digest(),
      first.digest(),
      `input ${i}, first story:\n${first.story.join("\n")}\nsecond story:\n${second.story.join("\n")}`,
    );
  }
});

// Ticket B75: the model waited for a file access for a fixed count of turns of the event loop, 200,000. While the
// process only waits on the disk a turn is short, so a slow `fsync` on a busy CI disk outlasted the count ("the model
// did not go quiet") though the access ended. A file access that ends must be waited for however many turns it takes;
// the wait is bounded by real time, as `until` is. Here a read of a FIFO stays open until 250,000 turns have passed.
test("request model: a file access that outlasts 200,000 turns of the event loop is still waited for", async () => {
  const [s] = fc.sample(fc.scheduler(), { seed: 1, numRuns: 1 });
  const dir = mkdtempSync(join(tmpdir(), "av-slow-read-"));
  const fifo = join(dir, "slow-read");
  execFileSync("mkfifo", [fifo]);
  let released: Promise<void> = Promise.resolve();
  try {
    const world = await runModel(s!, [], { paseo: [], cli: [] }, () => {
      // The read waits in the thread pool until a writer opens the FIFO.
      open(fifo, constants.O_RDONLY, (error, fd) => {
        if (!error) close(fd, () => undefined);
      });
      released = (async () => {
        for (let turn = 0; turn < 250_000; turn++) await new Promise((resolve) => setImmediate(resolve));
        // Without blocking: with no read waiting this fails (ENXIO) rather than hanging the test.
        closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
      })();
    });
    assert.deepEqual(world.violations, []);
    assert.ok(world.story.includes("plugin stopped #1"), world.story.join("\n"));
  } finally {
    await released;
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A scheduler that releases the tasks in `order` (fast-check's task IDs, as a failure prints them), then the
 * longest waiting task each time, so that a replayed path can run on to its end.
 */
function replay(order: number[]): fc.Scheduler {
  const s: fc.Scheduler = fc.schedulerFor(
    new Proxy(order, {
      get(target, key, receiver) {
        if (key === "length") return Number.MAX_SAFE_INTEGER;
        if (typeof key === "string" && /^\d+$/.test(key) && Number(key) >= target.length) {
          return s.report().find((task) => task.status === "pending")?.taskId;
        }
        return Reflect.get(target, key, receiver);
      },
    }),
  );
  return s;
}

// Seed -564625559: request #4's cap check listed two schedules, the owner's delete then removed one, and the
// 429 came after it. The cap was reached when the request read the list; I4 counts what its own list showed.
test("request model: a 429 rests on the count when the request read it, not when it answered", async () => {
  const events: ModelEvent[] = [
    { t: "schedule", from: 0, providerMode: "approved", cron: "daily", expiry: "7d", body: "ok" },
    { t: "schedule", from: 0, providerMode: "approved", cron: "daily", expiry: "7d", body: "ok" },
    { t: "reply", from: 0, body: "ok" },
    { t: "delete", from: 0, pick: 0 },
    { t: "reply", from: -1, body: "ok" },
    { t: "list", from: 0 },
    { t: "owner-delete", pick: 0 },
    { t: "message", from: 0, to: "Alpha", body: "ok" },
    { t: "archive", agent: 0 },
  ];
  const order = [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 15, 19, 22, 23, 21, 24, 20, 26, 27, 29, 28, 31, 25],
    ...[30, 32, 34, 33, 35, 38, 37, 40, 39, 42, 41, 36, 45, 43, 46, 44, 47],
  ];
  const world = await runModel(replay(order), events, { paseo: [], cli: [] });
  assert.ok(world.story.includes('answer #4: 429 {"error":"too many requests"}'), world.story.join("\n"));
  assert.deepEqual(world.violations, []);
});

// Seed -340426024 (ticket B118): Beta's schedule create (request #8) ran over its CLI time limit while eight days
// passed, so its failure reached the plugin only then, and the plugin counts it toward the cap for two time limits
// from that moment. Paseo may still carry it out within one time limit after the kill, so the next schedule
// (request #10) right after is refused at the cap of 1. I4 counts an unclear create from when the plugin can have
// begun to count it (its request settled), not from when it began, also when the create's late answer from Paseo
// comes only after request #10's (the second order: the plugin learns of the failure from the CLI's time limit).
test("request model: an unclear create counts toward the cap from when its failure reached the plugin", async () => {
  const events: ModelEvent[] = [
    { t: "settings", change: { k: "pair", from: "alpha", to: "alpha" } },
    { t: "settings", change: { k: "stage3", project: "gamma" } },
    { t: "schedule", from: 0, providerMode: "other", cron: "daily", expiry: "7d", body: "ok" },
    { t: "reply", from: 0, body: "ok" },
    { t: "schedule", from: 0, providerMode: "approved", cron: "daily", expiry: "7d", body: "ok" },
    { t: "reply", from: -1, body: "ok" },
    { t: "schedule", from: 0, providerMode: "approved", cron: "tight", expiry: "60d", body: "ok" },
    { t: "schedule", from: 2, providerMode: "approved", cron: "daily", expiry: "7d", body: "ok" },
    { t: "message", from: 0, to: "Beta", body: "ok" },
    { t: "time", ms: 691_200_000 },
    { t: "schedule", from: 2, providerMode: "approved", cron: "daily", expiry: "7d", body: "ok" },
    { t: "reply", from: 0, body: "ok" },
  ];
  const start = [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 19, 18, 20, 21, 24, 16, 25, 23, 22, 27, 29, 26, 31, 30],
    ...[35, 32, 34, 37, 28, 38, 36, 40, 41, 33, 39, 42, 45, 47, 48, 44, 43],
  ];
  // Task 49 is Paseo's late answer to request #8's create: in the failing run's place, and after request #10's answer.
  const rest = [51, 52, 53, 46, 50, 56, 57, 58, 59, 54, 55, 62, 61, 60, 64, 65];
  for (const order of [
    [...start, 49, ...rest],
    [...start, ...rest, 49],
  ]) {
    const world = await runModel(replay(order), events, { paseo: [], cli: ["paseo", "paseo", "paseo", "exit"] });
    const story = world.story.join("\n");
    assert.ok(story.includes("cli create for request #8: answers after the CLI gave up"), story);
    assert.ok(story.includes('answer #10: 429 {"error":"too many requests"}'), story);
    assert.deepEqual(world.violations, [], story);
  }
});

// Seeds -849049631 and -1949723660: a message's agent create ran over its time limit, the request was answered 404,
// the plugin's stop began, and only then did the create complete. The late clean-up then leaves the agent open, as the
// stop has begun, and logs so; I7 excuses that agent only by that line, for that agent, written after the stop began.
test("request model: a message agent created only after the stop began is excused from I7 by its log line alone", async () => {
  const events: ModelEvent[] = [
    { t: "message", from: 0, to: "Beta", body: "ok" },
    { t: "time", ms: 30_000 },
    { t: "restart" },
  ];
  // The message's calls up to its create, then the time limit, the restart, and only then the create's answer.
  const order = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20, 15, 22, 21];
  const left = requestText.lateAgent("created-1", { kind: "stopped" });
  const run = (edit: (logs: string[], at: number) => void) =>
    runModel(replay(order), events, { paseo: [], cli: [] }, (world) => {
      const at = world.host.logs.indexOf(left);
      assert.ok(at >= 0, world.host.logs.join("\n"));
      edit(world.host.logs, at);
    });

  const world = await run(() => undefined);
  const story = world.story.join("\n");
  assert.ok(story.indexOf("plugin stop #1") < story.indexOf("agents.create for request #3: answers"), story);
  assert.deepEqual(world.violations, []);
  assert.equal(world.outcomes.get("I7 excused: late create after the stop began"), 1);

  const edits: Array<[string, (logs: string[], at: number) => void]> = [
    ["without the line", (logs, at) => void logs.splice(at, 1)],
    [
      "with the line of another agent",
      (logs, at) => void (logs[at] = requestText.lateAgent("created-2", { kind: "stopped" })),
    ],
    [
      "with a line that says it was archived",
      (logs, at) => void (logs[at] = requestText.lateAgent("created-1", { kind: "archived" })),
    ],
    ["with the line written before the stop began", (logs, at) => void logs.unshift(...logs.splice(at, 1))],
  ];
  for (const [what, edit] of edits) {
    const other = await run(edit);
    assert.deepEqual(
      other.violations.map((v) => v.inv),
      ["I7"],
      `${what}:\n${other.story.join("\n")}`,
    );
    assert.match(other.violations[0]!.message, /^message agent created-1 is open/, what);
  }
});
