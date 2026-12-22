import { test } from "node:test";
import { hostProfile } from "../server/host-profile";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { BOX_ACTION_TIMEOUT_MS, BoxActions } from "../server/box-actions";
import { BoxCommand, type RunResult } from "../server/box-command";
import { createPlugin } from "../server/plugin";
import {
  BOX_ACTIONS,
  BOX_JOB_FAILURES,
  boxActionArgv,
  NO_BOX,
  STOPPED_WITH_PLUGIN,
  type BoxAction,
  type BoxJob,
} from "../shared/box-actions";
import { BOX_NAME_PATTERN } from "../shared/boxes";
import { boxActionRpc, boxesRpc } from "../shared/rpc";
import { refusalOf } from "../client/boxes-view";
import { builtInBoxesFor, nodeFolder, podmanFolder } from "./box-fixtures";
import { createHarness, until, waitAsLongAgain, boundChecked, alive } from "./harness";
import { manualClock } from "./manual-clock";
import { shippedSources } from "./sources";
import { propertyOptions } from "./property";
import { Lifetime } from "../server/lifetime";

/*
 * Invariants B11 to B16 and B20 of the box actions: the one argv builder, the one module that starts Podman, how an
 * action's outcome is told without passing its output on, the jobs, and the stop.
 * See docs/invariants.md. The seed is fixed so a run is reproducible; set FC_SEED and FC_RUNS to
 * explore further.
 */

const params = propertyOptions({ seed: 20261213, numRuns: 400 });

const nameArb = fc.oneof(
  fc.stringMatching(BOX_NAME_PATTERN),
  fc.constantFrom(NO_BOX, "web-shop", "research-notes", "", "Web", "-x", "a b", "a;rm -rf /", "--data", "a".repeat(64)),
  fc.string(),
);
const actionArb = fc.oneof(
  fc.constantFrom(...BOX_ACTIONS),
  fc.constantFrom("ls", "profile", "memory", "rm --data", "RM", "", "exec"),
  fc.string(),
);
const dataArb = fc.oneof(fc.boolean(), fc.constant(undefined), fc.constantFrom("--data", 1, 0, null, "true"));
const fieldsArb = fc.record(
  {
    action: actionArb,
    name: nameArb,
    data: dataArb,
    extra: fc.oneof(fc.string(), fc.constant(["--data"])),
    program: fc.constantFrom("/bin/sh", "/usr/bin/env"),
  },
  { requiredKeys: ["action", "name"] },
);
/** The same fields, some of them inherited from a prototype instead of the object's own. */
const inheritedArb = fc
  .tuple(
    fc.oneof(
      fc.record(
        { action: fc.constantFrom(...BOX_ACTIONS), name: fc.stringMatching(BOX_NAME_PATTERN), data: fc.boolean() },
        { requiredKeys: [] },
      ),
      fieldsArb,
    ),
    fc.record({ action: actionArb, name: nameArb, data: fc.oneof(fc.constant(true), dataArb) }, { requiredKeys: [] }),
  )
  .map(([own, inherited]) => Object.assign(Object.create(inherited), own) as object);
const inputArb = fc.oneof(fieldsArb, inheritedArb, fc.anything());

/** A property of `input` only when it is its own. */
const own = (input: unknown, key: string): unknown =>
  typeof input === "object" && input !== null && Object.hasOwn(input, key)
    ? (input as Record<string, unknown>)[key]
    : undefined;

test("B11: the argv is exactly [action, name] or [rm, name, --data], or the request is refused", () => {
  fc.assert(
    fc.property(inputArb, (input) => {
      const out = boxActionArgv(input);
      if (!out.ok) return;
      // Read from the input's own properties: nothing inherited counts.
      const [action, name, data] = ["action", "name", "data"].map((key) => own(input, key));
      assert.ok(typeof action === "string" && (BOX_ACTIONS as readonly string[]).includes(action));
      assert.ok(typeof name === "string");
      assert.match(name, BOX_NAME_PATTERN);
      assert.deepEqual(out.argv, data === true ? ["rm", name, "--data"] : [action, name]);
      // Nothing beyond the fields the input allows (`project` only with new, never in the argv).
      assert.deepEqual(
        Object.keys(input as object).filter((k) => !["action", "name", "data", "project"].includes(k)),
        [],
      );
      assert.deepEqual([out.action, out.name, out.data], [action, name, data === true]);
      assert.ok(Object.isFrozen(out.argv));
    }),
    params,
  );
});

test("B11: rm of none is always refused, and data with any action but rm", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...BOX_ACTIONS),
      fc.stringMatching(BOX_NAME_PATTERN),
      fc.option(fc.boolean(), { nil: undefined }),
      (action, name, data) => {
        const out = boxActionArgv({ action, name, ...(data === undefined ? {} : { data }) });
        const refused = (action === "rm" && name === NO_BOX) || (data === true && action !== "rm");
        // A well-formed request is refused for these two rules only.
        assert.equal(out.ok, !refused, JSON.stringify({ action, name, data }));
      },
    ),
    params,
  );
  for (const data of [undefined, false, true])
    assert.equal(boxActionArgv({ action: "rm", name: NO_BOX, data }).ok, false);
});

test("B11: examples", () => {
  const argv = (input: unknown) => {
    const out = boxActionArgv(input);
    return out.ok ? [...out.argv] : null;
  };
  assert.deepEqual(argv({ action: "new", name: "web-shop" }), ["new", "web-shop"]);
  assert.deepEqual(argv({ action: "renew", name: "research-notes", data: false }), ["renew", "research-notes"]);
  assert.deepEqual(argv({ action: "rm", name: "web-shop" }), ["rm", "web-shop"]);
  assert.deepEqual(argv({ action: "rm", name: "web-shop", data: true }), ["rm", "web-shop", "--data"]);
  assert.deepEqual(argv({ action: "stop", name: NO_BOX }), ["stop", NO_BOX]);
  for (const refused of [
    { action: "rm", name: "none" },
    { action: "rm", name: "none", data: true },
    { action: "start", name: "web-shop", data: true },
    { action: "rm", name: "web-shop", data: "--data" },
    { action: "rm", name: "Web-Shop" },
    { action: "rm", name: "web-shop --data" },
    { action: "ls", name: "web-shop" },
    { action: "rm", name: "web-shop", program: "/bin/sh" },
    { action: "profile", name: "web-shop", profile: "lean" },
    { action: "memory", name: "web-shop", memory: "8g" },
    { action: "renew", name: "web-shop", profile: "lean" },
    { action: "new", name: "web-shop", memory: "8g" },
    { action: "rm" },
    null,
    "rm web-shop",
    ["rm", "web-shop"],
  ]) {
    assert.equal(argv(refused), null, JSON.stringify(refused));
  }
  // Nothing is read through the prototype: an inherited data never adds --data.
  const inherited = (fields: object, proto: object) => Object.assign(Object.create(proto), fields) as object;
  for (const input of [
    inherited({ action: "rm", name: "web-shop" }, { data: true }),
    inherited({ action: "stop", name: "web-shop" }, { data: true }),
    inherited({ name: "web-shop" }, { action: "rm" }),
    JSON.parse('{"action":"rm","name":"web-shop","__proto__":{"data":true}}'),
  ]) {
    assert.ok(argv(input)?.includes("--data") !== true, JSON.stringify(input));
  }
  // An own key named __proto__ is a key beyond the three, too.
  assert.equal(argv(JSON.parse('{"action":"rm","name":"web-shop","__proto__":{"data":true}}')), null);
  // A plain object without a prototype is taken like any plain object.
  assert.deepEqual(argv(Object.assign(Object.create(null), { action: "stop", name: "web-shop" })), [
    "stop",
    "web-shop",
  ]);
  // A proxy that throws wherever it is looked at is refused, not a throw: a revoked one, one whose
  // prototype cannot be read, one whose keys cannot be listed.
  const fail = () => {
    throw new Error("trap");
  };
  const revocable = Proxy.revocable({ action: "rm", name: "web-shop" }, {});
  revocable.revoke();
  for (const input of [
    revocable.proxy,
    new Proxy({ action: "rm", name: "web-shop" }, { getPrototypeOf: fail }),
    new Proxy({ action: "rm", name: "web-shop" }, { ownKeys: fail }),
  ]) {
    assert.equal(argv(input), null);
  }
});

test("B13: one module starts Podman for the box list and the actions, with the builder's argv", () => {
  const files = shippedSources();
  const where = (pattern: RegExp) =>
    files
      .filter(([, text]) => pattern.test(text))
      .map(([file]) => file)
      .sort();
  // Only this module and the runner of Paseo's CLI, which starts only `paseo` (PC7), use server/child-run.ts, where
  // every program starts: LG3's check of the shipped code in test/plugin.test.ts, the one home of that rule.
  // An action's argv is made only by the builder, and handed on only by the jobs. The tab asks the
  // builder too, only whether it accepts a request; no client file touches an argv.
  assert.deepEqual(where(/as (unknown as )?BoxActionArgv/), ["shared/box-actions.ts"]);
  assert.deepEqual(where(/\bboxActionArgv\(/), [
    "client/boxes-view.ts",
    "server/box-actions.ts",
    "shared/box-actions.ts",
  ]);
  assert.deepEqual(
    files
      .filter(([file, text]) => file.startsWith("client/") && /\.argv\b|BoxActionArgv/.test(text))
      .map(([file]) => file),
    [],
  );
  // The runner is asked by the list (with the fixed list argv) and the jobs (with the builder's argv); the list argv
  // is made only next to the runner.
  assert.deepEqual(where(/\.run\(\s*BOX_LIST_ARGV/), ["server/box-source.ts"]);
  assert.deepEqual(where(/\.run\(\s*plan\.argv/), ["server/box-actions.ts"]);
  assert.deepEqual(where(/\[\s*"ls",\s*"--json"\s*\]/), ["server/box-command.ts"]);
  assert.deepEqual(where(/\bnew BoxCommand\(/), ["server/plugin.ts"]);
});

test("the fixed reasons also used as log text are each written once in the sources", () => {
  const files = shippedSources();
  for (const reason of [STOPPED_WITH_PLUGIN]) {
    assert.ok((BOX_JOB_FAILURES as readonly string[]).includes(reason), reason);
    const uses = files.flatMap(([file, text]) => (text.match(new RegExp(`["\`]${reason}`, "g")) ?? []).map(() => file));
    assert.deepEqual(uses, ["shared/box-actions.ts"], reason);
  }
});

/*
 * The jobs below run the stand-in for Podman (test/fixtures/podman.mjs) from the PATH: it notes each start in
 * $XDG_RUNTIME_DIR/podman-runs and behaves by how its container's name begins (refuse, hang, slow, signal,
 * grandchild). Stop and Start run Podman on the box's container; New, Set Up Again and Delete are the built-in steps
 * (test/built-in-boxes.test.ts).
 */
const PATH = `${podmanFolder()}:${nodeFolder()}`;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const runDir = () => mkdtempSync(join(tmpdir(), "av-box-act-"));
const env = (dir: string): NodeJS.ProcessEnv => ({ PATH, XDG_RUNTIME_DIR: dir });

/** The actions Podman was started for (stop and start), one entry per start; the list's `ps` is not counted. */
function runs(dir: string): Array<{ argv: string[] }> {
  const file = join(dir, "podman-runs");
  if (!existsSync(file)) return [];
  // Programs may still be writing: only lines ended by a newline are complete, the tail is dropped.
  const lines = readFileSync(file, "utf8").split("\n");
  lines.pop();
  return lines
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { argv: string[] })
    .filter((run) => run.argv[0] === "stop" || run.argv[0] === "start");
}

function jobsWith(
  daemonEnv: NodeJS.ProcessEnv,
  options: { timeoutMs?: Partial<Record<BoxAction, number>>; limit?: number; keptMs?: number; now?: () => number } = {},
) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const builtIn = builtInBoxesFor(command, daemonEnv);
  const actions = new BoxActions({ command, builtIn, log: (m) => logs.push(m), ...options });
  return { actions, command, logs };
}

/**
 * How long an action whose program ends at once takes now, from its start to its end: the time a program started
 * before it has had to note its start, on a machine as busy as now. For `waitAsLongAgain`, after a step that is to
 * start no program.
 */
async function oneRunMs(): Promise<number> {
  const dir = runDir();
  const { actions } = jobsWith(env(dir));
  const started = Date.now();
  assert.deepEqual(actions.start({ action: "stop", name: "measured" }), { ok: true });
  await actions.settled();
  assert.equal(runs(dir).length, 1, "the measured action noted its start");
  return Date.now() - started;
}

test("B12: a request the builder refuses starts nothing", async () => {
  const dir = runDir();
  const { actions } = jobsWith(env(dir));
  for (const refused of [
    { action: "rm", name: NO_BOX },
    { action: "rm", name: NO_BOX, data: true },
    { action: "stop", name: "web-shop", data: true },
    { action: "rm", name: "web-shop", program: "/bin/sh" },
    { action: "profile", name: "web-shop", profile: "lean" },
    { action: "memory", name: "web-shop", memory: "8g" },
    { action: "renew", name: "web-shop", profile: "lean" },
    { action: "new", name: "web-shop", memory: "8g" },
    { action: "rm", name: "../web-shop" },
    { action: "exec", name: "web-shop" },
  ]) {
    assert.deepEqual(actions.start(refused), { ok: false, reason: "invalid" }, JSON.stringify(refused));
  }
  await actions.settled();
  // Long enough for a program started by a refused request to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.deepEqual(runs(dir), []);
  assert.deepEqual(actions.list(), []);
});

test("B14: each outcome gives its kind; neither log nor answer nor job holds Podman's output", async () => {
  // The limits B14 names: 15 minutes for new and renew, 2 for the others.
  assert.deepEqual(BOX_ACTION_TIMEOUT_MS, {
    new: 15 * 60_000,
    renew: 15 * 60_000,
    stop: 120_000,
    start: 120_000,
    rm: 120_000,
  });
  const dir = runDir();
  const cases: Array<[string, BoxJob["state"], BoxJob["reason"], string]> = [
    ["web-shop", "done", null, "box action: stop web-shop: done"],
    ["refuse", "refused", null, "box action: stop refuse: refused"],
    ["signal", "failed", "ended by a signal", "box action: stop signal: failed (ended by SIGTERM)"],
    ["hang", "failed", "timed out", "box action: start hang: failed (timeout after 700 ms)"],
  ];
  // Only the program that never ends gets the short deadline (as a start); the others keep the
  // stop's own, so a slow start on a busy machine cannot run into it.
  const { actions, logs } = jobsWith(env(dir), { timeoutMs: { start: 700 }, limit: cases.length });
  for (const [name] of cases)
    assert.deepEqual(actions.start({ action: name === "hang" ? "start" : "stop", name }), { ok: true });
  await actions.settled();
  const list = actions.list();
  for (const [name, state, reason] of cases) {
    const job = list.find((j) => j.name === name);
    assert.ok(job, name);
    assert.deepEqual({ state: job.state, reason: job.reason }, { state, reason }, name);
    assert.ok(job.endedAt !== null && Date.parse(job.endedAt) >= Date.parse(job.startedAt));
  }
  assert.deepEqual([...logs].sort(), cases.map(([, , , line]) => line).sort());
  // Without Podman on the PATH an action could not start.
  const missing = jobsWith({ PATH: nodeFolder(), XDG_RUNTIME_DIR: dir });
  assert.deepEqual(missing.actions.start({ action: "start", name: "web-shop" }), { ok: true });
  await missing.actions.settled();
  assert.deepEqual(
    missing.actions.list().map((j) => [j.state, j.reason]),
    [["failed", "could not start"]],
  );
  assert.deepEqual(missing.logs, ["box action: start web-shop: failed (podman is not on the PATH)"]);
  for (const text of [JSON.stringify(list), JSON.stringify(missing.actions.list()), ...logs, ...missing.logs]) {
    assert.ok(!text.includes(MARKER), text);
  }
});

test("B15: a second action for a box with a job under way is busy and starts nothing; past four at once, full", async () => {
  const dir = runDir();
  const { actions, command } = jobsWith(env(dir));
  try {
    // Every program is started inside the call that accepts it, so the clock starts before the first.
    const started = Date.now();
    assert.deepEqual(actions.start({ action: "stop", name: "hang-web-shop" }), { ok: true });
    for (const action of BOX_ACTIONS) {
      // A new box is made only for a project.
      const request =
        action === "new" ? { action, name: "hang-web-shop", project: "prj-web" } : { action, name: "hang-web-shop" };
      assert.deepEqual(actions.start(request), { ok: false, reason: "busy" }, action);
    }
    for (const name of ["hang-a", "hang-b", "hang-c"])
      assert.deepEqual(actions.start({ action: "start", name }), { ok: true });
    assert.deepEqual(actions.start({ action: "start", name: "hang-d" }), { ok: false, reason: "full" });
    // A box with a job under way is busy, also when the cap is reached.
    assert.deepEqual(actions.start({ action: "stop", name: "hang-a" }), { ok: false, reason: "busy" });
    // A refused program would note itself about as soon as the four did, so after they have, the
    // test waits as long again as they took from the first call, for a fifth.
    await until(() => runs(dir).length >= 4, "the four accepted programs have started");
    await waitAsLongAgain(Date.now() - started);
    assert.equal(runs(dir).length, 4);
    assert.deepEqual(
      actions
        .list()
        .map((j) => [j.name, j.state])
        .sort(),
      [
        ["hang-a", "running"],
        ["hang-b", "running"],
        ["hang-c", "running"],
        ["hang-web-shop", "running"],
      ],
    );
  } finally {
    command.stop();
    await actions.settled();
  }
});

test("B15: a finished job stays visible for a while, or until the next job for its box", async () => {
  const dir = runDir();
  let clock = Date.UTC(2026, 11, 13, 12, 0);
  const { actions } = jobsWith(env(dir), { keptMs: 60_000, now: () => clock });
  assert.deepEqual(actions.start({ action: "stop", name: "refuse-web" }), { ok: true });
  assert.deepEqual(actions.list(), [
    {
      action: "stop",
      name: "refuse-web",
      data: false,
      state: "running",
      reason: null,
      startedAt: new Date(clock).toISOString(),
      endedAt: null,
    },
  ]);
  await actions.settled();
  assert.deepEqual(
    actions.list().map((j) => j.state),
    ["refused"],
  );
  clock += 59_000;
  assert.equal(actions.list().length, 1);
  // The next job for the box replaces the finished one.
  assert.deepEqual(actions.start({ action: "start", name: "refuse-web" }), { ok: true });
  assert.deepEqual(
    actions.list().map((j) => [j.action, j.state]),
    [["start", "running"]],
  );
  await actions.settled();
  clock += 60_001;
  assert.deepEqual(actions.list(), []);
});

/** A runner whose runs end only when the test ends them; it starts no program. */
class HeldCommand extends BoxCommand {
  readonly held: Array<(result: RunResult) => void> = [];

  constructor() {
    super({ daemonEnv: {}, profile: hostProfile({}), lifetime: new Lifetime() });
  }

  override run(): Promise<RunResult> {
    return new Promise((resolve) => this.held.push(resolve));
  }
}

const tick = () => new Promise((r) => setImmediate(r));

/** Jobs on a held runner, with the built-in steps on it. */
function heldJobs(options: { now?: () => number; limit?: number; kept?: number; keptMs?: number } = {}) {
  const command = new HeldCommand();
  const actions = new BoxActions({ command, builtIn: builtInBoxesFor(command, {}), log: () => undefined, ...options });
  return { command, actions };
}

test("B20: however many actions come, the finished jobs kept never exceed the cap, and the oldest go first", async () => {
  const kept = 5;
  const limit = 3;
  const keptMs = 60_000;
  const step = fc.oneof(
    {
      arbitrary: fc.record({
        op: fc.constant("start" as const),
        name: fc.oneof(
          fc.integer({ min: 0, max: 4 }).map((i) => `box-${i}`),
          fc.nat().map((i) => `n-${i}`),
        ),
      }),
      weight: 4,
    },
    {
      arbitrary: fc.record({ op: fc.constant("end" as const), which: fc.nat(), code: fc.constantFrom(0, 1) }),
      weight: 3,
    },
    { arbitrary: fc.record({ op: fc.constant("wait" as const), ms: fc.integer({ min: 0, max: 30_000 }) }), weight: 1 },
  );
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 200 }), async (steps) => {
      let clock = Date.UTC(2026, 11, 13, 12, 0);
      const { command, actions } = heldJobs({ now: () => clock, limit, kept, keptMs });
      // The model: the names with a job under way, and for each finished latest job its end, in order.
      const running = new Map<string, (result: RunResult) => void>();
      const ended = new Map<string, { seq: number; at: number }>();
      let seq = 0;
      for (const s of steps) {
        if (s.op === "start") {
          const answer = actions.start({ action: "stop", name: s.name });
          const expected = running.has(s.name)
            ? { ok: false, reason: "busy" }
            : running.size >= limit
              ? { ok: false, reason: "full" }
              : { ok: true };
          assert.deepEqual(answer, expected, s.name);
          if (answer.ok) {
            running.set(s.name, command.held.at(-1)!);
            ended.delete(s.name);
          }
        } else if (s.op === "end" && running.size > 0) {
          const [name, end] = [...running][s.which % running.size]!;
          running.delete(name);
          end({ ok: true, code: s.code, stdout: "", stderr: "" });
          await tick();
          ended.set(name, { seq: ++seq, at: clock });
        } else if (s.op === "wait") {
          clock += s.ms;
        }
        // Bounded where jobs are added and end, not only when the list is read.
        assert.ok(actions.size <= kept + limit, `${actions.size} jobs kept`);
        const list = actions.list();
        const finished = list.filter((j) => j.state !== "running");
        assert.ok(finished.length <= kept, `${finished.length} finished jobs listed`);
        assert.deepEqual(
          list
            .filter((j) => j.state === "running")
            .map((j) => j.name)
            .sort(),
          [...running.keys()].sort(),
        );
        // A finished job listed is the latest of its box and ended within keptMs.
        for (const job of finished) {
          const end = ended.get(job.name);
          assert.ok(end && clock - end.at <= keptMs, job.name);
        }
        // Dropped for the cap: only jobs that ended before every one kept.
        const listed = new Set(finished.map((j) => j.name));
        const candidates = [...ended].filter(([, e]) => clock - e.at <= keptMs);
        const keptSeqs = candidates.filter(([n]) => listed.has(n)).map(([, e]) => e.seq);
        const droppedSeqs = candidates.filter(([n]) => !listed.has(n)).map(([, e]) => e.seq);
        if (keptSeqs.length > 0 && droppedSeqs.length > 0) assert.ok(Math.max(...droppedSeqs) < Math.min(...keptSeqs));
        if (droppedSeqs.length > 0) assert.equal(finished.length, kept);
      }
    }),
    { ...params, numRuns: Math.min(params.numRuns, 200) },
  );
});

test("B20: a flood of actions for new names keeps at most 50 finished jobs", async () => {
  const { command, actions } = heldJobs();
  for (let i = 0; i < 2000; i++) {
    assert.deepEqual(actions.start({ action: "stop", name: `b${i}` }), { ok: true });
    command.held.at(-1)!({ ok: true, code: 1, stdout: "", stderr: "" });
    await tick();
  }
  assert.equal(actions.size, 50);
  assert.deepEqual(
    actions.list().map((j) => j.name),
    Array.from({ length: 50 }, (_, i) => `b${1950 + i}`),
  );
});

/** The plugin without a vault (no project set), so nothing reaches out to Infisical. */
function startPlugin(daemonEnv: NodeJS.ProcessEnv) {
  const h = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "" });
  const logs: string[] = [];
  // On a manual clock that never moves: the upkeep never runs, and the stop waits for its owners (the box runs it
  // kills) with no time limit, so an RPC under way at the stop ends by the stop, not by its budget.
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    dataDir: join(h.dir, "data"),
    time: manualClock().clock,
  });
  return { h, stop, logs };
}

/** The boxes answer once no job runs. */
async function untilIdle(h: ReturnType<typeof createHarness>) {
  let answer = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  await until(async () => {
    answer = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
    return !answer.jobs.some((j) => j.state === "running");
  }, "no job runs");
  return answer;
}

test("B15: the action call answers before a slow program ends; the boxes answer shows the job, then its outcome", async () => {
  const dir = runDir();
  const { h, stop, logs } = startPlugin(env(dir));
  const started = Date.now();
  const answer = boxActionRpc.output.parse(
    await h.rpc("agentbox.boxes.action", { action: "stop", name: "slow-web-shop" }),
  );
  assert.deepEqual(answer, { ok: true });
  assert.ok(Date.now() - started < 300, `answered after ${Date.now() - started} ms`);
  const during = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  assert.deepEqual(
    during.jobs.map((j) => [j.action, j.name, j.state]),
    [["stop", "slow-web-shop", "running"]],
  );
  const after = await untilIdle(h);
  assert.deepEqual(
    after.jobs.map((j) => [j.action, j.name, j.data, j.state, j.reason]),
    [["stop", "slow-web-shop", false, "done", null]],
  );
  assert.deepEqual(boxActionRpc.output.parse(await h.rpc("agentbox.boxes.action", { action: "rm", name: NO_BOX })), {
    ok: false,
    reason: "invalid",
  });
  assert.ok(logs.includes("box action: stop slow-web-shop: done"));
  assert.ok(!JSON.stringify(after).includes(MARKER) && !logs.some((m) => m.includes(MARKER)));
  await stop();
});

test("B16: once the stop has begun no action starts a program; a job under way is killed with its group", async () => {
  const dir = runDir();
  const { actions, command, logs } = jobsWith(env(dir));
  assert.deepEqual(actions.start({ action: "stop", name: "grandchild-web" }), { ok: true });
  const pidFile = join(dir, "grandchild.pid");
  const pidIn = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
  await until(() => pidIn() > 0, "the job's program started its own");
  const pid = pidIn();
  assert.ok(alive(pid));
  command.stop();
  await actions.settled();
  assert.deepEqual(
    actions.list().map((j) => [j.state, j.reason]),
    [["failed", "stopped with the plugin"]],
  );
  assert.deepEqual(logs, ["box action: stop grandchild-web: failed (stopped with the plugin)"]);
  await until(() => !alive(pid), `the program ${pid} the job started is killed`);
  assert.deepEqual(actions.start({ action: "start", name: "web-shop" }), { ok: false, reason: "stopping" });
  // Long enough for a program started by the refused action to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.equal(runs(dir).length, 1);
});

test("B16: while the plugin's stop runs, the action call is rejected before it reaches the jobs, and the tab says it did not work", async () => {
  const dir = runDir();
  const { h, stop } = startPlugin(env(dir));
  const stopping = stop();
  const error = await h.rpc("agentbox.boxes.action", { action: "start", name: "web-shop" }).then(
    () => assert.fail("the call was answered"),
    (e: unknown) => e,
  );
  assert.ok(error instanceof Error, "the call rejects with an Error");
  assert.equal(error.message, "The plugin stopped");
  assert.deepEqual(refusalOf(error, 1), { id: 1, reason: "error", details: "The plugin stopped" });
  await stopping;
  // Long enough for a program started by the rejected call to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.deepEqual(runs(dir), []);
});

test("B16: a stop of the plugin kills a job under way, and the action call starts nothing after it", async () => {
  const dir = runDir();
  const { h, stop, logs } = startPlugin(env(dir));
  assert.deepEqual(await h.rpc("agentbox.boxes.action", { action: "stop", name: "hang-web-shop" }), { ok: true });
  await until(() => runs(dir).length === 1, "the job's program noted its start");
  const started = Date.now();
  await stop();
  assert.ok(Date.now() - started < 2000);
  await assert.rejects(
    Promise.resolve().then(() => h.rpc("agentbox.boxes.action", { action: "start", name: "web-shop" })),
    /The plugin stopped/,
  );
  // Long enough for a program started by the rejected call to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.equal(runs(dir).length, 1);
  assert.ok(logs.includes("box action: stop hang-web-shop: failed (stopped with the plugin)"));
});
