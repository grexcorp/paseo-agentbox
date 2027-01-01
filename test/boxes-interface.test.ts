import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { totalmem } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { SETTINGS_RETRY_MS } from "../server/apply-retries";
import { BOX_ACTION_TIMEOUT_MS, BOX_JOB_KEPT_MS, BoxActions } from "../server/box-actions";
import { BoxCommand, boxCommandEnv, type RunResult } from "../server/box-command";
import { BOX_IMAGE } from "../server/box-image";
import { UPDATE_LOOK_MS } from "../server/box-updates";
import { weeklyAfter } from "../server/box-weekly";
import { IDLE_LOOK_MS } from "../server/box-idle";
import { MEMORY_LOOK_MS } from "../server/box-memory";
import { BUILD_CONSENT_FILE } from "../server/build-consent";
import { GB } from "../shared/box-memory";
import { boxSettingsSchema } from "../shared/box-settings";
import { SESSIONS_FOLDER } from "../server/box-lock";
import { BOX_TIMEOUT_MS, BoxSource } from "../server/box-source";
import { APP_GIT, Boxes, type BoxesOptions, boxStateFolder, NO_NETWORK_FILE } from "../server/boxes";
import { DataFolder } from "../server/data-dir";
import { hostProfile, PREVIEW_BASE_VAR } from "../server/host-profile";
import { RAN_OUT_FILE } from "../server/box-ran-out";
import { Lifetime } from "../server/lifetime";
import { holderOf } from "../server/lock-reader.mjs";
import { BUILT_IN_REFUSED, OwnStarter } from "../server/own-starter";
import { createPlugin } from "../server/plugin";
import { SNAPSHOTS_LOOK_MS } from "../server/snapshots";
import { BOX_LABEL, containerName, PODMAN_LIST_ARGV, PREVIEW_PORT_LABEL } from "../server/podman-boxes";
import {
  BOX_ACTIONS,
  boxActionPlan,
  NO_BOX,
  PODMAN_STEP_REFUSED,
  type BoxAction,
  type BoxJob,
} from "../shared/box-actions";
import { BOX_NAME_PATTERN, previewsOf } from "../shared/boxes";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import { boxActionRpc, boxesRpc, boxPortsRpc, boxUpdateRpc, resourcesRpc } from "../shared/rpc";
import { snapshotsDoRpc, snapshotsRpc } from "../shared/box-snapshots";
import { refusalOf } from "../client/boxes-view";
import {
  agreeToBuilds,
  builtInBoxesFor,
  IN_UNIT,
  NO_UNIT,
  nodeFolder,
  notes,
  podmanFolder,
  SCOPE_OPTIONS,
  systemdRunFolder,
} from "./box-fixtures";
import { cgroupOf, limitIn, putCgroup } from "./box-cgroups";
import { alive, boundChecked, createHarness, PROCESS_START_MS, until, waitAsLongAgain } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";
import { LOCAL_HOST } from "./local-host";

/*
 * The built-in boxes at their one interface, `Boxes` (server/boxes.ts): invariants B3 to B5, B7, B8, B11 to B16, B20,
 * B23, B27 and B34. The stand-in for Podman (test/fixtures/podman.mjs) is `podman` on the PATH, never a real Podman:
 * it notes each start in $XDG_RUNTIME_DIR/podman-runs, prints $XDG_RUNTIME_DIR/podman-ps.json for `ps`, behaves for
 * `ps` as $XDG_RUNTIME_DIR/podman-ps says, and for stop and start by how the container's name begins (refuse, hang,
 * slow, signal, grandchild). Tests that need only the interface build a `Boxes`; tests of a deadline, a cap or a
 * runner the test holds build the internal seam whose knob they set (the list's `BoxSource`, the jobs' `BoxActions`),
 * since the interface takes no such knob. The seed is fixed so a run is reproducible; set FC_SEED and FC_RUNS to
 * explore further.
 */

const params = propertyOptions({ seed: 20261213, numRuns: 400 });

const PATH = `${podmanFolder()}:${nodeFolder()}`;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const runDir = () => tempDir("av-boxes-");
const env = (dir: string): NodeJS.ProcessEnv => ({ PATH, XDG_RUNTIME_DIR: dir });
/** With variables Podman is not to get (HOME) and one it is (LANG). */
const fullEnv = (dir: string): NodeJS.ProcessEnv => ({ PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8", HOME: "/root" });
const noProjects = async () => [];

type Run = { argv: string[]; cwd: string; env: Record<string, string> };

/** What the stand-in was started with, one entry per start. */
function podmanRuns(dir: string): Run[] {
  return notes(join(dir, "podman-runs"));
}

/** The actions Podman was started for (stop and start); the list's `ps` and the image's check are not counted. */
const actionRuns = (dir: string): Run[] =>
  podmanRuns(dir).filter((run) => run.argv[0] === "stop" || run.argv[0] === "start");

/** How many times the stand-in's `ps` started with `dir` as XDG_RUNTIME_DIR. */
const starts = (dir: string): number => podmanRuns(dir).filter((run) => run.argv[0] === "ps").length;

/** A run folder whose `podman ps` behaves as `behavior` says (test/fixtures/podman.mjs). */
function psDir(behavior: string): string {
  const dir = runDir();
  writeFileSync(join(dir, "podman-ps"), behavior);
  return dir;
}

/** The id of the image boxes start from now. */
const CURRENT = "c".repeat(64);

/** A container as `podman ps --format json` prints it, a built-in box unless the fields say otherwise. */
const CA_PEM = readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8");

const container = (box: string, fields: Record<string, unknown> = {}) => ({
  Names: [containerName(box)],
  Labels: { [BOX_LABEL]: box, other: "x" },
  State: "running",
  ImageID: CURRENT,
  Id: "0123abc",
  ...fields,
});

/** The interface on `daemonEnv`, with a data folder of its own, no CA, and its log lines. */
function boxesWith(
  daemonEnv: NodeJS.ProcessEnv,
  cgroup = NO_UNIT,
  options: Partial<Pick<BoxesOptions, "lifetime" | "now" | "snapshots">> = {},
) {
  const logs: string[] = [];
  const data = new DataFolder(tempDir("av-boxes-data-"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    lifetime: new Lifetime(),
    caFile: async () => null,
    log: (m) => logs.push(m),
    cgroup: async () => cgroup,
    ...options,
  });
  return { boxes, logs, data };
}

/** The jobs listed once every one under way has ended. */
async function settledJobs(boxes: Boxes): Promise<BoxJob[]> {
  await boxes.settled();
  return (await boxes.answer()).jobs;
}

/** The list's seam on `daemonEnv`, with a deadline of the test's own. */
function listWith(daemonEnv: NodeJS.ProcessEnv, timeoutMs?: number) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const list = new BoxSource({
    command,
    currentImage: async () => CURRENT,
    log: (m) => logs.push(m),
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  return { list, command, logs };
}

const source = (dir: string, timeoutMs?: number) => listWith(env(dir), timeoutMs);

/** The jobs' seam on `daemonEnv`, with deadlines, cap or kept window of the test's own. */
function jobsWith(
  daemonEnv: NodeJS.ProcessEnv,
  options: { timeoutMs?: Partial<Record<BoxAction, number>>; limit?: number; keptMs?: number; now?: () => number } = {},
) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const builtIn = builtInBoxesFor(command, daemonEnv);
  const state = tempDir("av-box-state-");
  const actions = new BoxActions({
    command,
    source: new BoxSource({ command, log: () => undefined }),
    builtIn,
    stateFolder: (name) => join(state, name),
    log: (m) => logs.push(m),
    ...options,
  });
  return { actions, command, logs };
}

/**
 * How long an action whose program ends at once takes now, from its start to its end: the time a program started
 * before it has had to note its start, on a machine as busy as now. For `waitAsLongAgain`, after a step that is to
 * start no program.
 */
async function oneRunMs(): Promise<number> {
  const dir = runDir();
  const { boxes } = boxesWith(env(dir));
  const started = Date.now();
  assert.deepEqual(boxes.act({ action: "stop", name: "measured" }, noProjects), { ok: true });
  await boxes.settled();
  assert.equal(actionRuns(dir).length, 1, "the measured action noted its start");
  return Date.now() - started;
}

/**
 * How long a read whose program ends at once takes now, from the read to its answer. For `waitAsLongAgain`, after a
 * step that is to start no program.
 */
async function oneReadMs(): Promise<number> {
  const { list, logs } = source(runDir());
  const started = Date.now();
  assert.equal((await list.read()).available, true, logs.join(" | "));
  return Date.now() - started;
}

/** The plugin without a vault (no project set), so nothing reaches out to Infisical. */
function startPlugin(daemonEnv: NodeJS.ProcessEnv, settingsUnread = false, settings: Record<string, unknown> = {}) {
  const h = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "", ...settings });
  if (settingsUnread) h.fail["settings.read"] = true;
  const time = manualClock();
  const logs: string[] = [];
  // On a manual clock that never moves: the upkeep never runs, and the stop waits for its owners (the box runs it
  // kills) with no time limit, so an RPC under way at the stop ends by the stop, not by its budget.
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    dataDir: join(h.dir, "data"),
    time: time.clock,
    boxCgroups: join(daemonEnv.XDG_RUNTIME_DIR ?? h.dir, "cgroup"),
  });
  return { h, stop, logs, advance: time.advance };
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

// The plan builder and the interface's input (B11, B12).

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
const forceArb = fc.oneof(fc.boolean(), fc.constant(undefined), fc.constantFrom("--force", 1, 0, null, "true"));
const fieldsArb = fc.record(
  {
    action: actionArb,
    name: nameArb,
    data: dataArb,
    force: forceArb,
    project: fc.constantFrom("prj_a", ""),
    home: fc.constantFrom("takeOver", "setAside", "", "keep", true, null),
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
        {
          action: fc.constantFrom(...BOX_ACTIONS),
          name: fc.stringMatching(BOX_NAME_PATTERN),
          data: fc.boolean(),
          force: fc.boolean(),
        },
        { requiredKeys: [] },
      ),
      fieldsArb,
    ),
    fc.record(
      {
        action: actionArb,
        name: nameArb,
        data: fc.oneof(fc.constant(true), dataArb),
        force: fc.oneof(fc.constant(true), forceArb),
      },
      { requiredKeys: [] },
    ),
  )
  .map(([own, inherited]) => Object.assign(Object.create(inherited), own) as object);
const inputArb = fc.oneof(fieldsArb, inheritedArb, fc.anything());

/** A property of `input` only when it is its own. */
const own = (input: unknown, key: string): unknown =>
  typeof input === "object" && input !== null && Object.hasOwn(input, key)
    ? (input as Record<string, unknown>)[key]
    : undefined;

test("B11: a plan is the request's own action, name, data (only for rm) and force (only for stop and restart), or the request is refused", () => {
  fc.assert(
    fc.property(inputArb, (input) => {
      const out = boxActionPlan(input);
      if (!out.ok) return;
      // Read from the input's own properties: nothing inherited counts.
      const [action, name, data, force] = ["action", "name", "data", "force"].map((key) => own(input, key));
      assert.ok(typeof action === "string" && (BOX_ACTIONS as readonly string[]).includes(action));
      assert.ok(typeof name === "string");
      assert.match(name, BOX_NAME_PATTERN);
      assert.ok(data !== true || action === "rm");
      assert.ok(force === undefined || action === "stop" || action === "restart");
      // Nothing beyond the fields the input allows (`home` only with new).
      assert.deepEqual(
        Object.keys(input as object).filter((k) => !["action", "name", "data", "force", "project", "home"].includes(k)),
        [],
      );
      // What becomes of a home without a record is only what the input says itself, and only for a new box.
      const home = own(input, "home");
      assert.ok(home === undefined || (action === "new" && (home === "takeOver" || home === "setAside")));
      assert.equal(out.home, home ?? null);
      // The project it is for only with these three: with rm its files are taken back too, and takeBack is nothing without.
      const project = own(input, "project");
      assert.ok(project === undefined || (project === "prj_a" && ["new", "rm", "takeBack"].includes(action)));
      assert.ok(action !== "takeBack" || project === "prj_a");
      assert.equal(out.project, project ?? null);
      assert.deepEqual([out.action, out.name, out.data, out.force], [action, name, data === true, force === true]);
    }),
    params,
  );
});

test("B11: rm and takeBack of none are always refused, data with any action but rm, and force with any but stop and restart", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...BOX_ACTIONS),
      fc.stringMatching(BOX_NAME_PATTERN),
      fc.option(fc.boolean(), { nil: undefined }),
      fc.option(fc.boolean(), { nil: undefined }),
      (action, name, data, force) => {
        const request = {
          action,
          name,
          ...(data === undefined ? {} : { data }),
          ...(force === undefined ? {} : { force }),
          ...(action === "takeBack" ? { project: "prj_a" } : {}),
        };
        const refused =
          ((action === "rm" || action === "takeBack") && name === NO_BOX) ||
          (data === true && action !== "rm") ||
          (force !== undefined && action !== "stop" && action !== "restart");
        // A well-formed request is refused for these three rules only.
        assert.equal(boxActionPlan(request).ok, !refused, JSON.stringify(request));
      },
    ),
    params,
  );
  for (const data of [undefined, false, true])
    assert.equal(boxActionPlan({ action: "rm", name: NO_BOX, data }).ok, false);
});

test("B11: examples", () => {
  const plan = (input: unknown) => {
    const out = boxActionPlan(input);
    return out.ok ? [out.action, out.name, out.data] : null;
  };
  assert.deepEqual(plan({ action: "new", name: "web-shop" }), ["new", "web-shop", false]);
  assert.deepEqual(plan({ action: "renew", name: "research-notes", data: false }), ["renew", "research-notes", false]);
  assert.deepEqual(plan({ action: "rm", name: "web-shop" }), ["rm", "web-shop", false]);
  assert.deepEqual(plan({ action: "rm", name: "web-shop", data: true }), ["rm", "web-shop", true]);
  assert.deepEqual(plan({ action: "stop", name: NO_BOX }), ["stop", NO_BOX, false]);
  for (const refused of [
    { action: "rm", name: "none" },
    { action: "rm", name: "none", data: true },
    { action: "start", name: "web-shop", data: true },
    { action: "rm", name: "web-shop", force: true },
    { action: "takeBack", name: "web-shop" },
    { action: "takeBack", name: "web-shop", project: "" },
    { action: "takeBack", name: "web-shop", project: "prj_a", data: true },
    { action: "stop", name: "web-shop", project: "prj_a" },
    { action: "stop", name: "web-shop", force: "--force" },
    { action: "restart", name: "web-shop", data: true, force: true },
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
    assert.equal(plan(refused), null, JSON.stringify(refused));
  }
  // Nothing is read through the prototype: an inherited data never sets the plan's data.
  const forced = (input: unknown) => {
    const out = boxActionPlan(input);
    return out.ok ? out.force : null;
  };
  assert.deepEqual(
    [{}, { force: false }, { force: true }].map((more) => forced({ action: "restart", name: "web-shop", ...more })),
    [false, false, true],
  );
  const inherited = (fields: object, proto: object) => Object.assign(Object.create(proto), fields) as object;
  for (const input of [
    inherited({ action: "rm", name: "web-shop" }, { data: true }),
    inherited({ action: "stop", name: "web-shop" }, { data: true }),
    inherited({ name: "web-shop" }, { action: "rm" }),
    JSON.parse('{"action":"rm","name":"web-shop","__proto__":{"data":true}}'),
  ]) {
    assert.ok(plan(input)?.[2] !== true, JSON.stringify(input));
  }
  assert.ok(forced(inherited({ action: "stop", name: "web-shop" }, { force: true })) !== true);
  // An own key named __proto__ is a key beyond the three, too.
  assert.equal(plan(JSON.parse('{"action":"rm","name":"web-shop","__proto__":{"data":true}}')), null);
  // A plain object without a prototype is taken like any plain object.
  assert.deepEqual(plan(Object.assign(Object.create(null), { action: "stop", name: "web-shop" })), [
    "stop",
    "web-shop",
    false,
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
    assert.equal(plan(input), null);
  }
});

test("B11: the interface refuses as invalid the inputs the plan builder refuses, and only those", async () => {
  // Without Podman on the PATH: an input the builder takes starts a job that cannot start Podman, never a program.
  const { boxes } = boxesWith({ PATH: nodeFolder(), XDG_RUNTIME_DIR: runDir() });
  try {
    fc.assert(
      fc.property(inputArb, (input) => {
        const answer = boxes.act(input, noProjects);
        const invalid = !answer.ok && answer.reason === "invalid";
        const plan = boxActionPlan(input);
        // A plan the builder takes is invalid only as a new box for a project under the neutral box's name.
        assert.equal(invalid, !plan.ok || (plan.action === "new" && plan.project !== null && plan.name === NO_BOX));
      }),
      params,
    );
  } finally {
    boxes.command.stop();
    await boxes.settled();
  }
});

// The jobs (B12 to B16, B20): New, Set Up Again and Delete are the built-in steps (test/built-in-boxes*.test.ts).

test("B12: a request the builder refuses starts nothing", async () => {
  const dir = runDir();
  const { boxes } = boxesWith(env(dir));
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
    assert.deepEqual(boxes.act(refused, noProjects), { ok: false, reason: "invalid" }, JSON.stringify(refused));
  }
  await boxes.settled();
  // Long enough for a program started by a refused request to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.deepEqual(actionRuns(dir), []);
  assert.deepEqual((await boxes.answer()).jobs, []);
});

test("B14: each outcome gives its kind; neither answer nor job holds Podman's output, the log only why Podman refused", async () => {
  // The limits B14 names: 15 minutes for new, renew and takeBack, 4 for a restart, 2 for the others.
  assert.deepEqual(BOX_ACTION_TIMEOUT_MS, {
    new: 15 * 60_000,
    renew: 15 * 60_000,
    stop: 120_000,
    start: 120_000,
    restart: 240_000,
    rm: 120_000,
    takeBack: 15 * 60_000,
  });
  const dir = runDir();
  const cases: Array<[string, BoxJob["state"], BoxJob["reason"], string]> = [
    ["web-shop", "done", null, "box action: stop web-shop: done"],
    [
      "refuse",
      "refused",
      PODMAN_STEP_REFUSED.stop,
      `box action: stop refuse: refused (${PODMAN_STEP_REFUSED.stop}, exit 125: ${MARKER})`,
    ],
    ["signal", "failed", "ended by a signal", "box action: stop signal: failed (ended by SIGTERM)"],
    ["hang", "failed", "timed out", "box action: start hang: failed (timeout after at most 700 ms)"],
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
  // A start reads the box's record first, within the same deadline.
  const said = logs.map((line) =>
    line.replace(/after (\d+) ms/, (all, ms) => (ms <= 700 ? "after at most 700 ms" : all)),
  );
  assert.deepEqual(said.sort(), cases.map(([, , , line]) => line).sort());
  // Without Podman on the PATH an action could not start.
  const missing = jobsWith({ PATH: nodeFolder(), XDG_RUNTIME_DIR: dir });
  assert.deepEqual(missing.actions.start({ action: "start", name: "web-shop" }), { ok: true });
  await missing.actions.settled();
  assert.deepEqual(
    missing.actions.list().map((j) => [j.state, j.reason]),
    [["failed", "could not start"]],
  );
  assert.deepEqual(missing.logs, ["box action: start web-shop: failed (podman is not on the PATH)"]);
  for (const text of [JSON.stringify(list), JSON.stringify(missing.actions.list()), ...missing.logs]) {
    assert.ok(!text.includes(MARKER), text);
  }
});

test("B15: a second action for a box with a job under way is busy and starts nothing; past four at once, full", async () => {
  const dir = runDir();
  const { boxes } = boxesWith(env(dir));
  try {
    // Every program is started inside the call that accepts it, so the clock starts before the first.
    const started = Date.now();
    assert.deepEqual(boxes.act({ action: "stop", name: "hang-web-shop" }, noProjects), { ok: true });
    for (const action of BOX_ACTIONS) {
      // A new box is made only for a project, and one is taken back.
      const request =
        action === "new" || action === "takeBack"
          ? { action, name: "hang-web-shop", project: "prj-web" }
          : { action, name: "hang-web-shop" };
      assert.deepEqual(boxes.act(request, noProjects), { ok: false, reason: "busy" }, action);
    }
    for (const name of ["hang-a", "hang-b", "hang-c"])
      assert.deepEqual(boxes.act({ action: "start", name }, noProjects), { ok: true });
    assert.deepEqual(boxes.act({ action: "start", name: "hang-d" }, noProjects), { ok: false, reason: "full" });
    // A box with a job under way is busy, also when the cap is reached.
    assert.deepEqual(boxes.act({ action: "stop", name: "hang-a" }, noProjects), { ok: false, reason: "busy" });
    // A refused program would note itself about as soon as the four did, so after they have, the
    // test waits as long again as they took from the first call, for a fifth.
    await until(() => actionRuns(dir).length >= 4, "the four accepted programs have started");
    await waitAsLongAgain(Date.now() - started);
    assert.equal(actionRuns(dir).length, 4);
    assert.deepEqual((await boxes.answer()).jobs.map((j) => [j.name, j.state]).sort(), [
      ["hang-a", "running"],
      ["hang-b", "running"],
      ["hang-c", "running"],
      ["hang-web-shop", "running"],
    ]);
  } finally {
    boxes.command.stop();
    await boxes.settled();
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

  override podman(): Promise<RunResult> {
    return new Promise((resolve) => this.held.push(resolve));
  }
}

const tick = () => new Promise((r) => setImmediate(r));

/** Jobs on a held runner, with the built-in steps on it. */
function heldJobs(options: { now?: () => number; limit?: number; kept?: number; keptMs?: number } = {}) {
  const command = new HeldCommand();
  const stateRoot = tempDir("av-box-held-");
  const actions = new BoxActions({
    command,
    source: new BoxSource({ command, log: () => undefined }),
    builtIn: builtInBoxesFor(command, {}),
    stateFolder: (name) => join(stateRoot, name),
    log: () => undefined,
    ...options,
  });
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
          const held = command.held.length;
          const answer = actions.start({ action: "start", name: s.name });
          const expected = running.has(s.name)
            ? { ok: false, reason: "busy" }
            : running.size >= limit
              ? { ok: false, reason: "full" }
              : { ok: true };
          assert.deepEqual(answer, expected, s.name);
          if (answer.ok) {
            await until(() => command.held.length > held, `${s.name} is being started`, { everyMs: 0 });
            running.set(s.name, command.held.at(-1)!);
            ended.delete(s.name);
          }
        } else if (s.op === "end" && running.size > 0) {
          const [name, end] = [...running][s.which % running.size]!;
          running.delete(name);
          end({ ok: true, code: s.code, stdout: "", stderr: "" });
          // A start that worked also reads the box's record before its job ends.
          const listed = () => actions.list().find((j) => j.name === name)?.state;
          await until(() => listed() !== "running", `the job of ${name} ended`, { everyMs: 0 });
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
    assert.deepEqual(actions.start({ action: "start", name: `b${i}` }), { ok: true });
    await until(() => command.held.length > i, `b${i} is being started`, { everyMs: 0 });
    command.held.at(-1)!({ ok: true, code: 1, stdout: "", stderr: "" });
    await tick();
  }
  assert.equal(actions.size, 50);
  assert.deepEqual(
    actions.list().map((j) => j.name),
    Array.from({ length: 50 }, (_, i) => `b${1950 + i}`),
  );
});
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
  const { boxes, logs } = boxesWith(env(dir));
  assert.deepEqual(boxes.act({ action: "stop", name: "grandchild-web" }, noProjects), { ok: true });
  const pidFile = join(dir, "grandchild.pid");
  const pidIn = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
  await until(() => pidIn() > 0, "the job's program started its own");
  const pid = pidIn();
  assert.ok(alive(pid));
  boxes.command.stop();
  await boxes.settled();
  // The log before the answer: after the stop, the answer's list logs that it was stopped too.
  assert.deepEqual(logs, ["box action: stop grandchild-web: failed (stopped with the plugin)"]);
  assert.deepEqual(
    (await boxes.answer()).jobs.map((j) => [j.state, j.reason]),
    [["failed", "stopped with the plugin"]],
  );
  await until(() => !alive(pid), `the program ${pid} the job started is killed`);
  assert.deepEqual(boxes.act({ action: "start", name: "web-shop" }, noProjects), { ok: false, reason: "stopping" });
  // Long enough for a program started by the refused action to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.equal(actionRuns(dir).length, 1);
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
  assert.deepEqual(actionRuns(dir), []);
});

test("B16: a stop of the plugin kills a job under way, and the action call starts nothing after it", async () => {
  const dir = runDir();
  const { h, stop, logs } = startPlugin(env(dir));
  assert.deepEqual(await h.rpc("agentbox.boxes.action", { action: "stop", name: "hang-web-shop" }), { ok: true });
  await until(() => actionRuns(dir).length === 1, "the job's program noted its start");
  const started = Date.now();
  await stop();
  assert.ok(Date.now() - started < 2000);
  await assert.rejects(
    Promise.resolve().then(() => h.rpc("agentbox.boxes.action", { action: "start", name: "web-shop" })),
    /The plugin stopped/,
  );
  // Long enough for a program started by the rejected call to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.equal(actionRuns(dir).length, 1);
  assert.ok(logs.includes("box action: stop hang-web-shop: failed (stopped with the plugin)"));
});

// The built-in Podman way (B27) and the preview base (B34).

test("B27: the list is Podman's boxes in the box list's form, with no log line", async () => {
  const dir = runDir();
  const port = (box: string, value: unknown) => ({ Labels: { [BOX_LABEL]: box, [PREVIEW_PORT_LABEL]: value } });
  writeFileSync(
    join(dir, "podman-ps.json"),
    JSON.stringify([
      container("web", port("web", "47100")),
      container("db", { State: "exited", ImageID: "f".repeat(64), ...port("db", "27599") }),
      // A preview port label outside the first ports' ranges, or not written as the plugin writes one, gives no preview.
      container("low", port("low", "47099")),
      container("high", port("high", "47200")),
      container("further", port("further", "27499")),
      container("zero", port("zero", "047100")),
      container("space", port("space", " 47100")),
      container("num", port("num", 47100)),
      container("text", port("text", "4710a")),
      container("none"),
      // Not a built-in box: a name that is not the label's container, no label, a state the list does not take.
      container("odd", { Names: ["odd"] }),
      container("two", { Names: [containerName("two"), "alias"] }),
      { ...container("bare"), Labels: {} },
      container("loud", { State: "Running Now" }),
      "not an object",
    ]),
  );
  const { list, logs } = listWith(fullEnv(dir));
  const answer = await list.read();
  assert.equal(answer.available, true);
  assert.deepEqual(answer.boxes, [
    {
      name: "web",
      state: "running",
      imageCurrent: true,
      preview: "http://127.0.0.1:47100/",
    },
    {
      name: "db",
      state: "exited",
      imageCurrent: false,
      preview: "http://127.0.0.1:27599/",
    },
    ...["low", "high", "further", "zero", "space", "num", "text", "none"].map((name) => ({
      name,
      state: "running",
      imageCurrent: true,
      preview: null,
    })),
  ]);
  assert.equal(answer.skipped, 5);
  assert.deepEqual(logs, []);
  // Only the list ran, with exactly its argv, no shell, in /, with only the allowed variables.
  const seen = podmanRuns(dir);
  assert.deepEqual(
    seen.map((r) => r.argv),
    [[...PODMAN_LIST_ARGV]],
  );
  assert.equal(seen[0]?.cwd, "/");
  assert.deepEqual(seen[0]?.env, { PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8" });
});

test("B220: in box mode Podman gets the daemon's TMPDIR, so its client never takes /tmp/storage-run-<uid>, which another user may own; outside box mode it does not", async () => {
  const dir = runDir();
  const daemonEnv = { ...fullEnv(dir), TMPDIR: dir };
  await listWith(daemonEnv).list.read();
  const boxMode = {
    AGENTBOX_BOX_HOMES: "/srv/box-homes",
    CONTAINER_HOST: "unix:///home/user/.local/share/paseo-box/podman.sock",
  };
  await listWith({ ...daemonEnv, ...boxMode }).list.read();
  const outside = { PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8" };
  assert.deepEqual(
    podmanRuns(dir).map((run) => run.env),
    [outside, { ...outside, CONTAINER_HOST: boxMode.CONTAINER_HOST, HOME: "/root", TMPDIR: dir }],
  );
});

test("B154: the list names a running box the own starter found without a network; one that stopped is not named", async () => {
  const dir = runDir();
  writeFileSync(
    join(dir, "podman-ps.json"),
    JSON.stringify([container("web"), container("api"), container("old", { State: "exited" })]),
  );
  const { boxes, data } = boxesWith(env(dir));
  for (const name of ["web", "old"]) {
    mkdirSync(boxStateFolder(data, name), { recursive: true });
    writeFileSync(join(boxStateFolder(data, name), NO_NETWORK_FILE), "");
  }
  const answer = await boxes.answer();
  assert.deepEqual(
    answer.boxes.map((b) => [b.name, b.noNetwork]),
    [
      ["web", true],
      ["api", undefined],
      ["old", undefined],
    ],
  );
});

test("B154: a start in a systemd user unit gets its scope in the wrap, elsewhere none; in a unit without systemd-run it is refused with the sentence and nothing is created", async () => {
  const scopes = systemdRunFolder();
  for (const [cgroup, systemdRun] of [
    [IN_UNIT, true],
    [NO_UNIT, true],
    [NO_UNIT, false],
    [IN_UNIT, false],
  ] as const) {
    const dir = runDir();
    writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
    const home = tempDir("av-boxes-home-");
    const daemonEnv = {
      ...env(dir),
      PATH: systemdRun ? `${scopes}:${PATH}` : PATH,
      HOME: home,
      PASEO_HOME: join(home, ".paseo"),
    };
    const { boxes, data, logs } = boxesWith(daemonEnv, cgroup);
    const starter = new OwnStarter({
      data,
      daemonEnv,
      profile: hostProfile(daemonEnv),
      boxes,
      log: (m) => logs.push(m),
    });
    const folder = join(home, "code", "web");
    mkdirSync(folder, { recursive: true });
    const project = { id: "prj_web", rootPath: folder };
    const prepared = starter.prepare("hook", {
      cwd: folder,
      startOf: async () => ({ kind: "claude", workspace: true }),
      project: async () => project,
      projects: async () => [project],
    });
    if (cgroup === IN_UNIT && !systemdRun) {
      await assert.rejects(prepared, (error: Error) => error.message === String(BUILT_IN_REFUSED.systemdRun));
      assert.ok(
        logs.some((line) => line.includes("systemd-run is not on the daemon's PATH")),
        logs.join("\n"),
      );
      assert.deepEqual(podmanRuns(dir), []);
      continue;
    }
    const wrap = (await prepared)({});
    const words = wrap.filter((_, i) => wrap[i - 1] === "--start-through");
    assert.deepEqual(words, cgroup === IN_UNIT ? [join(scopes, "systemd-run"), ...SCOPE_OPTIONS] : []);
    await boxes.settled();
  }
});

test("B27: without Podman on the PATH there is no box list and no log line; a Podman that fails gives one without its output", async () => {
  const dir = runDir();
  const absent = listWith({ PATH: nodeFolder(), XDG_RUNTIME_DIR: dir });
  const none = await absent.list.read();
  assert.deepEqual(
    { ...none, checkedAt: "" },
    { available: false, boxes: [], skipped: 0, caMissing: [], checkedAt: "", previewBase: DEFAULT_PREVIEW_BASE },
  );
  assert.deepEqual(absent.logs, []);

  writeFileSync(join(dir, "podman-ps.json"), `${MARKER} not json`);
  const failing = listWith(fullEnv(dir));
  assert.equal((await failing.list.read()).available, false);
  assert.deepEqual(failing.logs, ["box list: output is not valid JSON"]);

  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify({ marker: MARKER }));
  failing.logs.length = 0;
  assert.equal((await failing.list.read()).available, false);
  assert.deepEqual(failing.logs, ["box list: output is not a JSON array"]);
});

test("B27: without Podman, a PATH folder the program check would refuse gives no log line either", async () => {
  const dir = runDir();
  const open = tempDir("av-podman-open-");
  chmodSync(open, 0o777);
  const daemonEnv = { PATH: `${open}:${nodeFolder()}`, XDG_RUNTIME_DIR: dir };
  const { list, logs } = listWith(daemonEnv);
  assert.equal((await list.read()).available, false);
  assert.deepEqual(logs, []);
  const { boxes } = boxesWith(daemonEnv);
  assert.deepEqual(boxes.act({ action: "stop", name: "web" }, noProjects), { ok: true });
  assert.deepEqual(
    (await settledJobs(boxes)).map((j) => [j.state, j.reason]),
    [["failed", "could not start"]],
  );
});

test("B27: a Podman the program check refuses starts nothing, and the log names its path and why", async () => {
  const dir = runDir();
  const unsafe = tempDir("av-podman-unsafe-");
  copyFileSync(join(podmanFolder(), "podman"), join(unsafe, "podman"));
  chmodSync(join(unsafe, "podman"), 0o757);
  const daemonEnv = { PATH: `${unsafe}:${nodeFolder()}`, XDG_RUNTIME_DIR: dir };
  const listed = listWith(daemonEnv);
  assert.equal((await listed.list.read()).available, false);
  assert.deepEqual(listed.logs, [`box list: ${join(unsafe, "podman")} is writable by group or others`]);
  const { boxes, logs } = boxesWith(daemonEnv);
  assert.deepEqual(boxes.act({ action: "stop", name: "web" }, noProjects), { ok: true });
  await boxes.settled();
  assert.deepEqual(logs, [`box action: ${join(unsafe, "podman")} is writable by group or others`]);
  assert.deepEqual(
    (await boxes.answer()).jobs.map((j) => [j.state, j.reason]),
    [["failed", "could not start"]],
  );
  assert.deepEqual(podmanRuns(dir), []);
});

test("B27: Stop and Start run Podman on the box's container as jobs; a refusal says refused, with Podman's reason only in the log", async () => {
  const dir = runDir();
  const { boxes, logs } = boxesWith(fullEnv(dir));
  assert.deepEqual(boxes.act({ action: "stop", name: "web" }, noProjects), { ok: true });
  assert.deepEqual(boxes.act({ action: "start", name: "db" }, noProjects), { ok: true });
  assert.deepEqual(boxes.act({ action: "stop", name: "refuse-web" }, noProjects), { ok: true });
  await boxes.settled();
  // The log as the actions left it, before the answer's list and image line run.
  const logged = [...logs];
  const jobs = (await boxes.answer()).jobs;
  assert.deepEqual(jobs.map((j) => [j.action, j.name, j.state, j.reason]).sort(), [
    ["start", "db", "done", null],
    ["stop", "refuse-web", "refused", PODMAN_STEP_REFUSED.stop],
    ["stop", "web", "done", null],
  ]);
  assert.deepEqual(
    actionRuns(dir)
      .map((r) => r.argv)
      .sort(),
    [
      ["start", containerName("db")],
      ["stop", containerName("refuse-web")],
      ["stop", containerName("web")],
    ],
  );
  // Each action ran with no shell, in /, with only the allowed variables (B12).
  for (const run of actionRuns(dir)) {
    assert.equal(run.cwd, "/");
    assert.deepEqual(run.env, { PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8" });
  }
  assert.deepEqual(logged.sort(), [
    "box action: start db: done",
    `box action: stop refuse-web: refused (${PODMAN_STEP_REFUSED.stop}, exit 125: ${MARKER})`,
    "box action: stop web: done",
  ]);
  assert.ok(!JSON.stringify(jobs).includes(MARKER));
});

test("B19: a job that ends while the box list is read is under way in that answer, whatever the host's clock says; the next one shows its outcome", async () => {
  const dir = runDir();
  writeFileSync(
    join(dir, "podman-containers"),
    `${JSON.stringify({ name: containerName("web"), state: "running" })}\n`,
  );
  writeFileSync(join(dir, "podman-ps.json"), "live");
  writeFileSync(join(dir, "podman-ps-gate"), "");
  const { boxes, logs } = boxesWith(fullEnv(dir));
  const reading = boxes.answer();
  await until(() => starts(dir) > 0, "the list is being read");
  assert.deepEqual(boxes.act({ action: "stop", name: "web" }, noProjects), { ok: true });
  await until(() => logs.includes("box action: stop web: done"), "the stop is done");
  writeFileSync(join(dir, "podman-ps-go"), "");
  const shown = ({ boxes, jobs }: Awaited<typeof reading>) => [
    boxes.map(({ state }) => state),
    jobs.map(({ action, state, endedAt }) => [action, state, endedAt === null]),
  ];
  // The list is of before the stop, so its box still runs, and the job is not over.
  assert.deepEqual(shown(await reading), [["running"], [["stop", "running", true]]]);
  assert.deepEqual(shown(await boxes.answer()), [["exited"], [["stop", "done", false]]]);
});

test("B27: busy and full hold for Podman's jobs, and the plugin's stop ends them", async () => {
  const dir = runDir();
  // Jobs under way: a second action for a box is busy; past four at once, full; the plugin's stop ends them.
  const hanging = boxesWith(fullEnv(dir));
  try {
    for (const name of ["hang-a", "hang-b", "hang-c", "hang-d"]) {
      assert.deepEqual(hanging.boxes.act({ action: "stop", name }, noProjects), { ok: true });
    }
    assert.deepEqual(hanging.boxes.act({ action: "start", name: "hang-a" }, noProjects), { ok: false, reason: "busy" });
    assert.deepEqual(hanging.boxes.act({ action: "start", name: "web" }, noProjects), { ok: false, reason: "full" });
    await until(() => actionRuns(dir).length === 4, "the jobs' Podman noted their starts");
  } finally {
    // Also when an assert or the wait fails, so the stand-ins that never end do not outlive the test.
    hanging.boxes.command.stop();
  }
  const jobs = await settledJobs(hanging.boxes);
  assert.ok(jobs.every((j) => j.state === "failed" && j.reason === "stopped with the plugin"));
  assert.equal(jobs.length, 4);
});

test("B91: through the plugin, the boxes answer names the preview base of the daemon's environment and lists each preview at it", async () => {
  const dir = runDir();
  const ported = { Labels: { [BOX_LABEL]: "web", [PREVIEW_PORT_LABEL]: "47100" } };
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web", ported)]));
  const { h, stop, logs } = startPlugin({ ...env(dir), [PREVIEW_BASE_VAR]: "https://box.example.com" });
  const answer = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  await stop();
  assert.equal(answer.previewBase, "https://box.example.com");
  assert.deepEqual(
    answer.boxes.map((b) => [b.name, b.preview]),
    [["web", "https://box.example.com:47100/"]],
  );
  assert.deepEqual(
    logs.filter((line) => line.includes("preview base")),
    [],
  );
});

test("B197: the setting's number is checked on the daemon: a box gets what is saved and valid, else one preview with a log line, and the answer lists them all", async () => {
  for (const [saved, urls] of [
    [undefined, null],
    [{ previews: 1 }, null],
    [{ previews: 3 }, "http://127.0.0.1:27500 http://127.0.0.1:27100 http://127.0.0.1:27101"],
    ...[0, 6, 2.5, "3", null].map((previews) => [{ previews }, null] as const),
  ] as const) {
    const said = JSON.stringify(saved);
    const dir = runDir();
    writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
    const { h, stop, logs } = startPlugin({ ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") });
    if (saved !== undefined) h.setBoxSettings(saved);
    const rootPath = join(dir, "web");
    mkdirSync(rootPath);
    h.projects.set("prj-web", { projectId: "prj-web", name: "Web", rootPath });
    assert.deepEqual(await h.rpc("agentbox.boxes.action", { action: "new", name: "web", project: "prj-web" }), {
      ok: true,
    });
    const { jobs } = await untilIdle(h);
    assert.deepEqual([jobs[0]?.state, jobs[0]?.reason], ["done", null], `${said}: ${logs.join("\n")}`);
    const run = podmanRuns(dir).find(({ argv }) => argv[0] === "run" && argv[1] === "--detach")!.argv;
    assert.deepEqual(
      run.filter((arg) => arg.startsWith("--env=PREVIEW_URLS=")),
      urls === null ? [] : [`--env=PREVIEW_URLS=${urls}`],
      said,
    );
    const valid = saved === undefined || saved.previews === 1 || saved.previews === 3;
    // Said once for the preview, and once more for the box's Git name, which such settings may hold too (B298).
    const unread = logs.filter((line) =>
      line.includes("the boxes' settings could not be read; the box gets 1 preview"),
    );
    assert.equal(unread.length, valid ? 0 : 1, said);
    // The list as Podman gives it with the labels of that run.
    const labels = Object.fromEntries(
      run.filter((arg) => arg.startsWith("--label=")).map((arg) => arg.slice("--label=".length).split("=")),
    ) as Record<string, string>;
    writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web", { Labels: labels })]));
    const answer = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
    assert.deepEqual(
      previewsOf(answer.boxes[0]!).map((address) => address.replace(/\/$/, "")),
      urls?.split(" ") ?? ["http://127.0.0.1:27500"],
      said,
    );
    await stop();
  }
});

test("B53 B39: through the plugin, a settings document that can't be read or is not valid makes a new box from the last build's image with the chosen languages, builds nothing and calls no box out of date; readable again, all is as before", async () => {
  for (const unread of ["invalid", "throws"] as const) {
    const dir = runDir();
    writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
    writeFileSync(join(dir, "podman-ps.json"), "live");
    const { h, stop, logs } = startPlugin({ ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") });
    const says = (more: Record<string, unknown>) => h.setBoxSettings({ languages: ["go"], ...more });
    says({});
    const create = async (name: string) => {
      const rootPath = join(dir, name);
      mkdirSync(rootPath);
      h.projects.set(`prj-${name}`, { projectId: `prj-${name}`, name, rootPath });
      const input = { action: "new", name, project: `prj-${name}` };
      assert.deepEqual(await h.rpc("agentbox.boxes.action", input), { ok: true });
      const { jobs, boxes } = await untilIdle(h);
      const job = jobs.find((one) => one.name === name);
      assert.deepEqual([job?.state, job?.reason], ["done", null], `${unread}: ${logs.join("\n")}`);
      const run = podmanRuns(dir).findLast(({ argv }) => argv[0] === "run" && argv[1] === "--detach")!;
      return { image: run.argv.at(-1)!, current: boxes.map(({ imageCurrent }) => imageCurrent) };
    };
    const builds = () => podmanRuns(dir).filter(({ argv }) => argv[0] === "build").length;
    const first = await create("web");
    assert.match(first.image, /^localhost\/paseo-agentbox-box-languages:/, "a box with Go");
    assert.deepEqual([first.current, builds()], [[true], 2]);

    if (unread === "invalid") says({ previews: 0 });
    else h.fail["settings.read"] = true;
    assert.deepEqual(await create("api"), { image: first.image, current: [true, true] }, unread);
    assert.equal(builds(), 2, "nothing was built");

    h.fail["settings.read"] = false;
    says({ languages: ["go", "python"] });
    const { boxes } = await untilIdle(h);
    assert.deepEqual(
      boxes.map(({ imageCurrent }) => imageCurrent),
      [false, false],
    );
    await stop();
  }
});

test("B53: through the plugin, the languages saved right before the first build are in it: one job builds the plugin's image and the languages, and one first container runs, of the last", async () => {
  const dir = runDir();
  const { h, stop, logs } = startPlugin({ ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") });
  // A host whose user was never asked.
  rmSync(join(h.dir, "data", BUILD_CONSENT_FILE));
  const image = async () => boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).image;
  assert.deepEqual([(await image())?.present, (await image())?.askFirst], [false, true]);
  h.setBoxSettings({ languages: ["python", "go"] });
  assert.deepEqual(await h.rpc("agentbox.boxes.image.build", {}), { ok: true });
  await until(async () => (await image())?.job?.state !== "running", "the build is over");
  const line = await image();
  await stop();
  assert.deepEqual([line?.job?.state, line?.present, line?.askFirst], ["done", true, false], logs.join("\n"));
  assert.equal(line?.languagesMissing, undefined);
  const runs = podmanRuns(dir).map(({ argv }) => argv);
  const tags = runs.flatMap((argv) =>
    argv[0] === "build" ? [argv.find((a) => a.startsWith("--tag="))!.slice(6)] : [],
  );
  assert.equal(tags.length, 2);
  assert.equal(tags[0], BOX_IMAGE);
  assert.match(tags[1]!, /^localhost\/paseo-agentbox-box-languages:/);
  const first = notes<{ argv: string[] }>(join(dir, "podman-upkeep")).filter(({ argv }) => argv[0] === "run");
  assert.deepEqual(
    first.map(({ argv }) => argv.at(-1)),
    [tags[1]],
  );
});

test("B45: through the plugin, what the host and the running boxes use comes from the kernel's files; Podman only says which run", async () => {
  const dir = runDir();
  const [web, api] = [containerName("web"), containerName("api")];
  writeFileSync(
    join(dir, "podman-ps.json"),
    JSON.stringify([container("web"), container("api"), { ...container("off"), State: "exited" }]),
  );
  // Podman says of one of them only where it stands.
  writeFileSync(join(dir, "podman-cgroups"), `${web} ${cgroupOf(web)}\n`);
  putCgroup(join(dir, "cgroup"), web, { own: 3 * 1024 ** 3, limit: 6 * 1024 ** 3, ran: 4_200, ended: 1 });
  const { h, stop, logs } = startPlugin(env(dir));
  // The plugin knew before that nothing had run out: without its note it couldn't say that this is news (B316).
  const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  mkdirSync(join(h.dir, "data"), { recursive: true });
  writeFileSync(join(h.dir, "data", RAN_OUT_FILE), JSON.stringify({ boot, boxes: [] }));
  const read = resourcesRpc.output.parse(await h.rpc("agentbox.resources", {}));
  assert.deepEqual(read.boxes, [
    { name: "web", use: { uses: 3 * 1024 ** 3, limit: Math.min(6 * 1024 ** 3, totalmem()), ran: 4_200, ranOut: true } },
    { name: "api", use: null },
  ]);
  const { memory, cores, ran } = read.host;
  assert.equal(memory.all, totalmem());
  assert.ok(memory.uses > 0 && memory.uses < memory.all && cores >= 1 && ran > 0, JSON.stringify(read.host));
  const asked = podmanRuns(dir).flatMap(({ argv }) => (argv[0] === "container" ? [argv] : []));
  assert.deepEqual(asked, [["container", "inspect", "--format={{.Name}} {{.State.CgroupPath}}", web, api]]);
  assert.deepEqual(
    logs.filter((line) => line.includes("box")),
    [],
  );
  assert.equal(resourcesRpc.input.safeParse({ name: "web" }).success, false, "it takes no input");
  await stop();
});

test("B49: through the plugin, what listens in a box is read in it with the same words but for its name, and only when an app asks", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web")]));
  writeFileSync(
    join(dir, "podman-ports"),
    `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:6B6C 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0 100 0 0 10 0
   1: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2 1 0 100 0 0 10 0
`,
  );
  const { h, stop, logs } = startPlugin(env(dir));
  await h.rpc("agentbox.boxes", {});
  const inBoxes = () => podmanRuns(dir).flatMap(({ argv }) => (argv[0] === "exec" ? [argv] : []));
  assert.deepEqual(inBoxes(), [], "the list alone looks into no box");
  assert.deepEqual(boxPortsRpc.output.parse(await h.rpc("agentbox.boxes.ports", { name: "web" })), {
    ports: [
      { port: 27500, inside: false },
      { port: 5173, inside: true },
    ],
  });
  const lists = ["/proc/net/tcp", "/proc/net/tcp6"];
  assert.deepEqual(inBoxes(), [
    [
      "exec",
      "--user=1000:1000",
      "--workdir=/",
      containerName("web"),
      "grep",
      "-hs",
      "-e",
      "local_address",
      "-e",
      "[[:space:]]0A[[:space:]]",
      ...lists,
    ],
  ]);
  for (const name of ["Web", "../web", "web x", "--all", ""])
    assert.equal(boxPortsRpc.input.safeParse({ name }).success, false, name);
  assert.deepEqual(
    logs.filter((line) => line.includes("listens")),
    [],
  );
  await stop();
});

test("B246: through the plugin, a box is made with the memory chosen for it, a new choice reaches it while it runs, and settings that can't be read change nothing", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  const { h, stop, logs, advance } = startPlugin({ ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") });
  h.setBoxSettings({ memory: 4, ownMemory: { web: 2 } });
  const rootPath = join(dir, "web");
  mkdirSync(rootPath);
  h.projects.set("prj-web", { projectId: "prj-web", name: "Web", rootPath });
  await h.rpc("agentbox.boxes.action", { action: "new", name: "web", project: "prj-web" });
  const { jobs } = await untilIdle(h);
  assert.deepEqual([jobs[0]?.state, jobs[0]?.reason], ["done", null], logs.join("\n"));
  const run = podmanRuns(dir).find(({ argv }) => argv[0] === "run" && argv[1] === "--detach")!.argv;
  assert.equal(run[run.indexOf("--memory") + 1], "2g");

  const [web, cgroups] = [containerName("web"), join(dir, "cgroup")];
  writeFileSync(join(dir, "podman-cgroups"), `${web} ${cgroupOf(web)}\n`);
  const kernel = (limit: number, own: number) => putCgroup(cgroups, web, { own, limit: limit * GB });
  const updates = () =>
    podmanRuns(dir).flatMap(({ argv }) => (argv[0] === "update" ? [argv[argv.indexOf("--memory") + 1]] : []));
  const memory = async () => boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).memory;
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web")]));
  kernel(2, GB / 2);
  h.setBoxSettings({ memory: 4 });
  await until(() => updates().length === 1, "the running box gets the new limit");
  assert.deepEqual(updates(), ["4g"]);
  await until(() => limitIn(cgroups, web) === String(4 * GB), "Podman changed it");
  assert.deepEqual(await memory(), {
    host: totalmem(),
    running: [{ name: "web", now: { has: 4 * GB, uses: GB / 2 }, refused: null, ranOut: null }],
    moving: false,
  });
  // Started again, Podman before 5.1 gives it the limit of before: a look after the action, and after a start in the
  // box, sets it.
  await h.rpc("agentbox.boxes.action", { action: "stop", name: "web" });
  await untilIdle(h);
  kernel(2, GB / 2);
  advance(MEMORY_LOOK_MS);
  await until(() => updates().length === 2, "the look after the action");
  await until(() => limitIn(cgroups, web) === String(4 * GB), "Podman changed it again");
  // Too full for a lower one.
  kernel(4, 3 * GB);
  h.setBoxSettings({ memory: 2 });
  await h.rpc("agentbox.boxes", {});
  assert.deepEqual((await memory()).running, [
    { name: "web", now: { has: 4 * GB, uses: 3 * GB }, refused: null, ranOut: null },
  ]);
  // An app may send anything: a document that is none is no choice.
  h.setBoxSettings({ memory: 5 });
  await h.rpc("agentbox.boxes", {});
  await stop();
  assert.deepEqual(updates(), ["4g", "4g"]);
});

test("B246: after a start in a box and after an action at one a look comes, as a box started again may have its limit of before", async () => {
  const dir = runDir();
  const root = join(dir, "web");
  mkdirSync(root);
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  const [web, cgroups] = [containerName("web"), join(dir, "cgroup")];
  writeFileSync(join(dir, "podman-cgroups"), `${web} ${cgroupOf(web)}\n`);
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web")]));
  const daemonEnv = { ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") };
  const data = new DataFolder(tempDir("av-boxes-data-"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  const time = manualClock();
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    lifetime: new Lifetime({ clock: time.clock }),
    caFile: async () => null,
    memory: async () => ({ memory: 4, ownMemory: {} }),
    cgroups,
    log: () => undefined,
  });
  const projects = async () => [{ id: "prj-web", rootPath: root }];
  /** The box has 2 GB again, then `after` happens: whether it has its 4 GB after the time of a look. */
  const given = async (after: () => Promise<unknown>) => {
    putCgroup(cgroups, web, { own: GB, limit: 2 * GB });
    await after();
    await boxes.settled();
    time.advance(MEMORY_LOOK_MS);
    await boxes.settled();
    return limitIn(cgroups, web) === String(4 * GB);
  };
  // The look after the plugin's start; with nothing done since, none comes.
  assert.equal(await given(async () => undefined), true);
  assert.equal(await given(async () => undefined), false);
  assert.equal(await given(async () => boxes.act({ action: "new", name: "web", project: "prj-web" }, projects)), true);
  const start = { box: "web", folder: root, projectId: "prj-web", cwd: root, workdir: root, projects, forFile: false };
  const prepared = await given(async () => assert.equal((await boxes.prepareStart("test", start)).ok, true));
  assert.equal(prepared, true);
});

test("B48: through the plugin's boxes, one nothing runs in is stopped after the hours chosen, not one just used or looked into, and the answer says so", async () => {
  const dir = runDir();
  const root = join(dir, "web");
  mkdirSync(root);
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  writeFileSync(join(dir, "podman-ps.json"), "live");
  const daemonEnv = { ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") };
  const data = new DataFolder(tempDir("av-boxes-data-"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  const time = manualClock();
  const logs: string[] = [];
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    lifetime: new Lifetime({ clock: time.clock }),
    caFile: async () => null,
    idle: async () => ({ idleHours: 1, keepRunning: {} }),
    log: (line) => logs.push(line),
    now: () => time.clock.wall().getTime(),
  });
  const projects = async () => [{ id: "prj-web", rootPath: root }];
  boxes.act({ action: "new", name: "web", project: "prj-web" }, projects);
  await boxes.settled();
  const stops = () => logs.filter((line) => line.startsWith("box action: stop"));
  /** `minutes` pass at once, then a look comes. */
  const pass = async (minutes: number) => {
    time.advance(minutes * IDLE_LOOK_MS);
    await boxes.settled();
  };
  const session = join(data.dir, "boxes", "web", SESSIONS_FOLDER, String(process.pid));
  mkdirSync(dirname(session), { recursive: true });
  await pass(1);
  for (const use of [
    async () => {
      writeFileSync(session, holderOf(process.pid)!);
      rmSync(session);
    },
    () => boxes.files.list({ box: "web", place: "project", path: [] }),
  ]) {
    await pass(59);
    await use();
    await pass(1);
    assert.deepEqual(stops(), []);
  }
  await pass(59);
  assert.deepEqual(stops(), []);
  await pass(1);
  assert.deepEqual(stops(), ["box action: stop web --idle: done"]);
  assert.ok(logs.includes("box web: stopped, as no session was in it for 1 hour"), logs.join("\n"));
  const answer = await boxes.answer();
  assert.equal(answer.boxes[0]?.state, "exited");
  assert.deepEqual(
    answer.idleStopped.map(({ name, hours }) => ({ name, hours })),
    [{ name: "web", hours: 1 }],
  );
  assert.ok(boxesRpc.output.safeParse(answer).success);
  boxes.act({ action: "start", name: "web" }, projects);
  await boxes.settled();
  assert.deepEqual((await boxes.answer()).idleStopped, []);
});

test("B48: through the plugin, the hours saved in the settings stop a box, and Keep Running saved for it leaves it", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  writeFileSync(join(dir, "podman-ps.json"), "live");
  const { h, stop, logs, advance } = startPlugin({ ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") });
  const rootPath = join(dir, "web");
  mkdirSync(rootPath);
  h.projects.set("prj-web", { projectId: "prj-web", name: "Web", rootPath });
  h.setBoxSettings({ idleHours: 1, keepRunning: { web: true } });
  await h.rpc("agentbox.boxes.action", { action: "new", name: "web", project: "prj-web" });
  await untilIdle(h);
  const stops = () => logs.filter((line) => line.startsWith("box web: stopped"));
  // Each look has read the sessions before the next minute begins: a boxes answer takes a program's time.
  for (const minutes of [1, 90]) {
    advance(minutes * IDLE_LOOK_MS);
    await untilIdle(h);
  }
  assert.deepEqual(stops(), []);
  h.setBoxSettings({ idleHours: 1, keepRunning: {} });
  await untilIdle(h);
  // The clock then stands, so the stop meets no limit.
  advance(IDLE_LOOK_MS);
  await until(() => stops().length > 0, "the box is stopped");
  const { boxes, idleStopped } = await untilIdle(h);
  assert.deepEqual([boxes[0]?.state, idleStopped.map(({ name }) => name)], ["exited", ["web"]]);
  await stop();
});

test("B48: the stops of idle boxes that are due at once leave a job free for what someone asks for", async () => {
  const dir = runDir();
  const { actions } = jobsWith(env(dir), { limit: 3 });
  assert.deepEqual(
    ["a", "b", "c"].map((name) => actions.stopIdle(name)),
    [{ ok: true }, { ok: true }, { ok: false, reason: "full" }],
  );
  assert.deepEqual([actions.stops("a"), actions.stops("c")], [true, false]);
  assert.deepEqual(actions.start({ action: "restart", name: "c" }), { ok: true });
  await actions.settled();
  assert.equal(actions.stops("a"), false);
});

test("B246: the boxes answer comes also while the read of the settings hangs, with a running box and without", async () => {
  for (const running of [[], [container("web")]]) {
    const dir = runDir();
    writeFileSync(join(dir, "podman-ps.json"), JSON.stringify(running));
    const { h, stop, advance } = startPlugin(env(dir));
    await h.rpc("agentbox.boxes", {});
    h.hang["settings.read"] = true;
    // The time never goes on here, so a wait for the settings would not end.
    const answer = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
    assert.equal(answer.boxes.length, running.length);
    // A look waits for the settings now: the answer waits for that one no longer than its bound.
    advance(MEMORY_LOOK_MS);
    let later: unknown;
    void h.rpc("agentbox.boxes", {}).then((read: unknown) => (later = read));
    await until(() => {
      advance(100);
      return later !== undefined;
    }, "the answer comes beside a look");
    assert.equal(boxesRpc.output.parse(later).available, true);
    await stopOnManualClock(stop, advance);
  }
});

test("B91: a preview base the plugin does not take is logged once at the start, and the default stands", async () => {
  const dir = runDir();
  const ported = { Labels: { [BOX_LABEL]: "web", [PREVIEW_PORT_LABEL]: "47100" } };
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web", ported)]));
  const { h, stop, logs } = startPlugin({ ...env(dir), [PREVIEW_BASE_VAR]: "http://user@box.example.com/path" });
  const first = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  const again = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  await stop();
  for (const answer of [first, again]) {
    assert.equal(answer.previewBase, "http://127.0.0.1");
    assert.equal(answer.boxes[0]?.preview, "http://127.0.0.1:47100/");
  }
  const lines = logs.filter((line) => line.includes("preview base"));
  assert.equal(lines.length, 1, logs.join("\n"));
  assert.match(lines[0]!, /AGENTBOX_PREVIEW_BASE .*previews use http:\/\/127\.0\.0\.1/);
  assert.doesNotMatch(lines[0]!, /user@/);
});

test("B27: through the plugin, the boxes answer lists the built-in boxes and Stop runs as a job", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web")]));
  const { h, stop } = startPlugin(env(dir));
  const answer = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  assert.equal(answer.available, true);
  assert.deepEqual(
    answer.boxes.map((b) => [b.name, b.state]),
    [["web", "running"]],
  );
  assert.deepEqual(await h.rpc("agentbox.boxes.action", { action: "stop", name: "web" }), { ok: true });
  await until(async () => {
    const jobs = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).jobs;
    return jobs.some((j) => j.state === "done");
  }, "the stop job is done");
  await stop();
  assert.ok(podmanRuns(dir).some((r) => r.argv.join(" ") === `stop ${containerName("web")}`));
});

test("B43: through the plugin, each call of the Files screen reaches the box it names, and one that names none runs nothing", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-containers"), `${JSON.stringify({ id: "1", name: containerName("web") })}\n`);
  const { h, logs, stop } = startPlugin(env(dir));
  // Without a record the box has its home alone.
  assert.deepEqual(await h.rpc("agentbox.files.places", { box: "web" }), {
    ok: true,
    places: [{ place: "home", folder: "/home/node" }],
  });
  const id = "0123456789abcdef";
  const file = { place: "home", path: ["a.txt"] };
  const calls: Array<[string, Record<string, unknown>]> = [
    ["list", { place: "home", path: [] }],
    ["read", { ...file, offset: 0, stamp: null }],
    ["write", { ...file, id, offset: 0, size: 0, replace: false, data: "" }],
    ["entries", { does: "remove", place: "home", path: [], entries: [{ name: "a.txt", kind: "file" }] }],
    ["change", { does: "rename", ...file, to: "b.txt" }],
    ["there", { place: "home", path: [], paths: [["a.txt"]] }],
    ["put", { place: "home", path: [], things: [{ kind: "folder", path: ["a.txt"] }], data: "" }],
  ];
  const execs = () => podmanRuns(dir).filter((run) => run.argv[0] === "exec");
  for (const [call, rest] of calls) {
    const before = execs().length;
    assert.deepEqual(await h.rpc(`agentbox.files.${call}`, { box: "../web", ...rest }), { ok: false, why: "badName" });
    assert.equal(execs().length, before, `${call} for no box`);
    // The stand-in prints its marker, which is no answer.
    assert.deepEqual(await h.rpc(`agentbox.files.${call}`, { box: "web", ...rest }), { ok: false, why: "failed" });
    assert.ok(execs().at(-1)!.argv.includes(containerName("web")), call);
    assert.equal(execs().length, before + 1, call);
  }
  assert.doesNotMatch(logs.join("\n"), new RegExp(`${MARKER}|\\.txt`));
  await stop();
});

test("B46: through the plugin, a box's project folder comes back from a snapshot, one is taken by itself for a box in use once the setting is on, and they go with the box's data", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  writeFileSync(join(dir, "podman-ps.json"), "live");
  const { h, stop, logs, advance } = startPlugin({ ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") });
  const rootPath = join(dir, "web");
  mkdirSync(rootPath);
  const file = join(rootPath, "a.txt");
  writeFileSync(file, "first");
  h.projects.set("prj-web", { projectId: "prj-web", name: "Web", rootPath });
  await h.rpc("agentbox.boxes.action", { action: "new", name: "web", project: "prj-web" });
  await untilIdle(h);
  const read = async () => {
    const answer = snapshotsRpc.output.parse(await h.rpc("agentbox.snapshots", { box: "web" }));
    assert.ok(answer.ok, JSON.stringify([answer, logs]));
    return answer;
  };
  const once = async (seen: (answer: Awaited<ReturnType<typeof read>>) => boolean, what: string) => {
    let answer = await read();
    await until(async () => {
      answer = await read();
      return answer.doing === null && seen(answer);
    }, what);
    return answer;
  };
  /** Asks for a job of the box and answers how it ended. */
  const does = async (ask: Record<string, unknown>) => {
    assert.deepEqual(await h.rpc("agentbox.snapshots.do", { box: "web", ...ask }), { ok: true });
    return once(({ last }) => last?.does === ask.does, `${String(ask.does)} ended`);
  };
  const volume = join(dir, "podman-volumes", `${containerName("web")}.snapshots`);
  const { shots, limit, hourly } = await once((answer) => answer.shots !== null, "they are read");
  assert.deepEqual([shots, limit, hourly], [[], 2 * GB, false]);
  const [shot] = (await does({ does: "take" })).shots!;
  writeFileSync(file, "second");
  writeFileSync(join(rootPath, "made.txt"), "since");
  const { compared } = await does({ does: "compare", id: shot!.id });
  assert.deepEqual(compared?.groups[0], { name: "project", back: 1, gone: 1, again: 0, folders: 0, stays: 0 });
  const { last } = await does({ does: "restore", id: shot!.id, groups: ["project"] });
  assert.deepEqual(last?.outcome, { ok: true, done: { back: 1, gone: 1, again: 0, folders: 0, stays: 0 } });
  assert.deepEqual([readFileSync(file, "utf8"), readdirSync(rootPath)], ["first", ["a.txt"]]);

  // What no app would ask for runs nothing.
  const runs = podmanRuns(dir).length;
  for (const input of [{ box: "../web" }, { box: "shop" }]) {
    assert.deepEqual(await h.rpc("agentbox.snapshots", input), { ok: false, why: "noBox" });
    const answer = snapshotsDoRpc.output.parse(await h.rpc("agentbox.snapshots.do", { does: "take", ...input }));
    assert.equal(answer.ok, false);
  }
  assert.equal(podmanRuns(dir).length, runs);

  h.setBoxSettings({ snapshots: "on", snapshotGb: 5 });
  const sessions = join(
    boxStateFolder(new DataFolder(join(h.dir, "data"), { land: (write) => write() }), "web"),
    "sessions",
  );
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, String(process.pid)), holderOf(process.pid)!);
  // The clock of the snapshots is the wall's, which no test moves: only the user's own is there, and it is young.
  await does({ does: "remove", ids: (await read()).shots!.map(({ id }) => id) });
  writeFileSync(file, "third");
  // Once: the same clock ends a run that takes too long.
  advance(SNAPSHOTS_LOOK_MS);
  const own = await once(({ shots }) => (shots ?? []).length > 0, "one is taken by itself");
  assert.deepEqual([own.shots!.map(({ why }) => why), own.limit, own.hourly], [["auto"], 5 * GB, true]);

  rmSync(sessions, { recursive: true });
  assert.ok(existsSync(volume));
  await h.rpc("agentbox.boxes.action", { action: "rm", name: "web", data: true });
  await untilIdle(h);
  assert.equal(existsSync(volume), false);
  assert.doesNotMatch(logs.join("\n"), /\.txt/);
  await stop();
});

test("B29: a deleted box whose record is kept with a worktrees folder in the project folder is made anew by the next start, without that mount", async () => {
  const dir = runDir();
  const root = join(dir, "web");
  mkdirSync(root);
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  writeFileSync(join(dir, "podman-ps.json"), "live");
  const daemonEnv = { ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") };
  const data = new DataFolder(tempDir("av-boxes-data-"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    lifetime: new Lifetime(),
    caFile: async () => null,
    log: () => undefined,
  });
  const projects = async () => [{ id: "prj-web", rootPath: root }];
  const act = async (request: unknown) => {
    assert.equal(boxes.act(request, projects).ok, true);
    await boxes.settled();
  };
  await act({ action: "new", name: "web", project: "prj-web" });
  const file = join(data.dir, "boxes", "web", "box.json");
  const record = () => JSON.parse(readFileSync(file, "utf8")) as { worktrees: string | null };
  writeFileSync(file, JSON.stringify({ ...record(), worktrees: join(root, "trees", "abcd1234") }));
  const start = { box: "web", folder: root, projectId: "prj-web", cwd: root, workdir: root, projects, forFile: false };
  const refused = await boxes.prepareStart("terminal.create.before", start);
  assert.equal(refused.ok ? "started" : refused.refusal, "worktreesInProject", "while the box is there");
  await act({ action: "rm", name: "web", data: false });
  // A second start comes while the first one's creation builds the image: the record is still the old one.
  rmSync(join(dir, "podman-images"));
  writeFileSync(join(dir, "podman-build"), "gate");
  assert.equal((await boxes.prepareStart("terminal.create.before", start)).ok, true);
  assert.ok(record().worktrees?.startsWith(`${root}/`));
  assert.equal((await boxes.prepareStart("terminal.create.before", start)).ok, true);
  writeFileSync(join(dir, "podman-ready-go"), "");
  writeFileSync(join(dir, "podman-build-go"), "");
  await boxes.settled();
  assert.ok(!record().worktrees?.startsWith(`${root}/`), "the new box mounts none in its project folder");
});

test("B46: a snapshot by itself is asked for when an agent, a terminal or a command begins in a box, not for the app's own Git", async () => {
  const dir = runDir();
  const root = join(dir, "web");
  mkdirSync(root);
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  const daemonEnv = { ...env(dir), HOME: dir, PASEO_HOME: join(dir, "paseo") };
  const data = new DataFolder(tempDir("av-boxes-data-"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    lifetime: new Lifetime(),
    caFile: async () => null,
    log: () => undefined,
  });
  const begun: string[] = [];
  boxes.snapshots.begun = (box) => void begun.push(box);
  const projects = async () => [{ id: "prj-web", rootPath: root }];
  const start = { box: "web", folder: root, projectId: "prj-web", cwd: root, workdir: root, projects, forFile: false };
  for (const [hook, n] of [
    [APP_GIT, 0],
    ["agent.open.before", 1],
    ["terminal.create.before", 2],
  ] as const) {
    assert.equal((await boxes.prepareStart(hook, start)).ok, true, hook);
    assert.deepEqual(
      begun,
      Array.from({ length: n }, () => "web"),
      hook,
    );
  }
  await boxes.settled();
});

// The list (B3 to B5, B7, B8, B23) and Podman's environment.

test("B4: Podman's environment holds only the allowed variables, and only those set", () => {
  assert.deepEqual(
    boxCommandEnv({
      PATH: "/usr/bin:/bin",
      LANG: "C.UTF-8",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      INFISICAL_TOKEN: "t",
      MY_SECRET: "s",
      API_KEY: "k",
      HTTPS_PROXY: "http://proxy.example.com:3128",
      HOME: "/var/lib/daemon",
      // Box mode's starter gives the daemon this; Podman's run adds it itself (docs/setup.md, "Box mode: Podman over its socket").
      CONTAINER_HOST: "unix:///home/user/.local/share/paseo-box/podman.sock",
    }),
    {
      PATH: "/usr/bin:/bin",
      LANG: "C.UTF-8",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    },
  );
  const partial = boxCommandEnv({ PATH: "/bin", LANG: undefined, HOME: "/root" });
  assert.deepEqual(partial, { PATH: "/bin" });
  assert.deepEqual(Object.keys(partial), ["PATH"]);
  assert.deepEqual(boxCommandEnv({}), {});
});

/**
 * A short deadline, for a run meant to meet it: only a program that never ends gets it. A program's start on a loaded
 * machine can take longer, so a run not meant to meet a deadline keeps the read's own, `BOX_TIMEOUT_MS`.
 */
const HANG_MS = 1000;

test("B3: a Podman list that fails gives no box list, no error, and a log line with the reason, without the list's output", async () => {
  const cases: Array<[string, string]> = [
    ["fail", "box list: exit 125"],
    ["signal", "box list: ended by SIGTERM"],
    ["hang", `box list: timeout after ${HANG_MS} ms`],
    ["big", "box list: output over 1 MiB"],
  ];
  for (const [behavior, line] of cases) {
    // A short deadline only for the program that never ends; the others keep the read's own.
    const { list, logs } = source(psDir(behavior), behavior === "hang" ? HANG_MS : undefined);
    const answer = await list.read();
    assert.deepEqual(
      { ...answer, checkedAt: "" },
      { available: false, boxes: [], skipped: 0, caMissing: [], checkedAt: "", previewBase: DEFAULT_PREVIEW_BASE },
      behavior,
    );
    assert.deepEqual(logs, [line], behavior);
    assert.ok(!JSON.stringify(answer).includes(MARKER));
  }
});

/** What a boxes answer says of the list itself. */
const listOf = ({ available, boxes, checkedAt, imageWork }: Awaited<ReturnType<Boxes["answer"]>>) => ({
  available,
  boxes: boxes.map(({ name }) => name),
  checkedAt,
  imageWork,
});

/** The interface on a clock of the test's own, with the box `web-shop`. */
function boxesOnClock() {
  const dir = runDir();
  const time = manualClock();
  const says = (file: string, text: string) => writeFileSync(join(dir, file), text);
  says("podman-images", `${BOX_IMAGE}\n`);
  says("podman-ps.json", JSON.stringify([container("web-shop")]));
  const lifetime = new Lifetime({ clock: time.clock });
  const { boxes, logs } = boxesWith(env(dir), NO_UNIT, { lifetime, now: () => time.clock.wall().getTime() });
  /** What `ask` answers a second later, with Podman giving no list of `of` until the time of each read is over. */
  const late = async <T>(ask: () => Promise<T>, of: "boxes" | "images" = "boxes"): Promise<T> => {
    const file = of === "boxes" ? "podman-ps" : "podman-images-list";
    const asks = () => (of === "boxes" ? starts(dir) : notes(join(dir, "podman-images-hangs")).length);
    says(file, "hang");
    time.advance(1_000);
    let seen = asks();
    let done = false;
    const asked = ask().finally(() => (done = true));
    // The answer's own read may wait behind one of the plugin's own.
    while (!done) {
      await until(() => done || asks() > seen, `Podman is asked for the ${of}`);
      seen = asks();
      if (!done) time.advance(BOX_TIMEOUT_MS);
    }
    says(file, "");
    return asked;
  };
  /** Work that holds Podman until `end`, as an image's first container and the clean-up of old ones do (B28). */
  const hold = () => {
    let end = (): void => undefined;
    const gone = new Promise<void>((resolve) => (end = resolve));
    const held = boxes.image.work.alone(
      () => gone,
      () => Promise.resolve(),
    );
    return () => (end(), held);
  };
  return { dir, boxes, logs, says, late, hold, advance: time.advance };
}

test("B319: while the plugin builds its image, a list Podman does not give in time is the last one read, with its time and the word of the work; what acts gets none, and without such work it is an error", async () => {
  const { boxes, logs, says, late } = boxesOnClock();
  says("podman-build", "gate");
  assert.deepEqual(boxes.buildImage(), { ok: true });
  try {
    // None read yet: not known, and never that there is no box.
    const none = await late(() => boxes.answer());
    assert.deepEqual([none.available, none.boxes, none.imageWork], [false, [], true]);
    const read = await boxes.answer();
    assert.deepEqual([listOf(read).boxes, read.imageWork], [["web-shop"], undefined]);
    const kept = await late(() => boxes.answer());
    assert.deepEqual(listOf(kept), { ...listOf(read), imageWork: true });
    assert.deepEqual([kept.starter, kept.memory, kept.image?.job?.state], [read.starter, read.memory, "running"]);
    // An app takes an older daemon's answer, which never has the word, and drops a word it does not know, as an older app does this one.
    for (const said of [read, kept, { ...kept, later: true }]) {
      const taken = boxesRpc.output.parse(said);
      assert.deepEqual([taken.boxes, "later" in taken], [read.boxes, false]);
    }
    // What acts reads for itself.
    assert.equal(await late(() => boxes.running("web-shop")), false);
    assert.equal((await late(() => boxes.memoryNow("web-shop"))).is, "unknown");
    assert.deepEqual([await boxes["inUse"](), await late(() => boxes["inUse"]())], [[], null]);
    assert.deepEqual(await late(() => boxes.update({ ask: "updateAll" })), { ok: false, reason: "noList" });
  } finally {
    says("podman-build-go", "");
  }
  await boxes.settled();
  assert.equal((await boxes.answer()).available, true);
  logs.length = 0;
  const error = await late(() => boxes.answer());
  assert.deepEqual([error.available, error.boxes, "imageWork" in error], [false, [], false]);
  assert.deepEqual(logs, [`box list: timeout after ${BOX_TIMEOUT_MS} ms`]);
});

test("B319: the last list stands also while an image's first container or the clean-up after a build holds Podman, when that ends or begins during the read, and when only the images are not listed in time", async () => {
  const { boxes, late, hold } = boxesOnClock();
  const read = { ...listOf(await boxes.answer()), imageWork: true };
  const end = hold();
  assert.deepEqual(listOf(await late(() => boxes.answer())), read);
  assert.deepEqual(listOf(await late(() => boxes.answer(), "images")), read);
  const during = async (change: () => void) =>
    listOf(
      await late(() => {
        const asked = boxes.answer();
        change();
        return asked;
      }),
    );
  assert.deepEqual(await during(() => void end()), read);
  await end();
  let endNext = end;
  assert.deepEqual(await during(() => (endNext = hold())), read);
  await endNext();
});

test("B319: an action that ended after the last list was read is under way beside it, so a box deleted meanwhile takes no press, until a list shows what became of it", async () => {
  const { boxes, says, late, hold } = boxesOnClock();
  await boxes.answer();
  assert.deepEqual(boxes.act({ action: "stop", name: "web-shop" }, noProjects), { ok: true });
  assert.deepEqual(boxes.act({ action: "rm", name: "gone" }, noProjects), { ok: true });
  await boxes.settled();
  const end = hold();
  const states = ({ jobs }: { jobs: BoxJob[] }) => jobs.map(({ name, state }) => [name, state]).sort();
  const kept = await late(() => boxes.answer());
  assert.deepEqual(states(kept), [
    ["gone", "running"],
    ["web-shop", "running"],
  ]);
  says("podman-ps.json", "[]");
  const read = await boxes.answer();
  assert.deepEqual([read.boxes, states(read).every(([, state]) => state !== "running")], [[], true]);
  // That list counts from now on.
  assert.deepEqual((await late(() => boxes.answer())).boxes, []);
  await end();
});

test("B319: the last list goes once it is older than the ended actions told beside it, and with an answer that says there is no list", async () => {
  const { boxes, says, late, hold, advance } = boxesOnClock();
  const end = hold();
  const none = [false, [], true];
  const answer = async () => {
    const { available, boxes: of, imageWork } = listOf(await late(() => boxes.answer()));
    return [available, of, imageWork];
  };
  await boxes.answer();
  advance(BOX_JOB_KEPT_MS - 60_000);
  assert.deepEqual(await answer(), [true, ["web-shop"], true]);
  advance(60_000);
  assert.deepEqual(await answer(), none);
  await boxes.answer();
  assert.deepEqual(await answer(), [true, ["web-shop"], true]);
  // Not late: Podman says itself that it gives no list, whatever holds it.
  says("podman-ps", "fail");
  const failed = await boxes.answer();
  assert.deepEqual([failed.available, "imageWork" in failed], [false, false]);
  assert.deepEqual(await answer(), none);
  await end();
});

test("B221: a list that fails says Podman's reason once, and again only after a list or for another reason; a long error output changes nothing", async () => {
  const dir = psDir("fail");
  const { list, logs } = source(dir);
  const says = (text: string) => writeFileSync(join(dir, "podman-error"), text);
  says("Error: /tmp/storage-run-1001 exists and it is not writeable only by the current user\n");
  const line = "box list: exit 125: /tmp/storage-run-1001 exists and it is not writeable only by the current user";
  for (let n = 0; n < 3; n++) assert.equal((await list.read()).available, false);
  assert.deepEqual(logs, [line]);
  // More of it than a list may print.
  says(`${"warning\n".repeat(200_000)}Error: no space left on device\n`);
  await list.read();
  assert.deepEqual(logs.splice(0), [line, "box list: exit 125: no space left on device"]);
  writeFileSync(join(dir, "podman-ps"), "");
  assert.equal((await list.read()).available, true);
  writeFileSync(join(dir, "podman-ps"), "fail");
  await list.read();
  assert.deepEqual(logs, ["box list: exit 125: no space left on device"]);
});

test("B5: a program left holding the output open cannot hold up the answer, and is killed", async () => {
  const dir = psDir("grandchild");
  // The program is to start its own before the deadline: a deadline its start does not reach.
  const timeoutMs = PROCESS_START_MS;
  const { list, logs } = source(dir, timeoutMs);
  const started = Date.now();
  const answer = await list.read();
  const took = Date.now() - started;
  assert.equal(answer.available, false);
  assert.deepEqual(logs, [`box list: timeout after ${timeoutMs} ms`]);
  assert.ok(took < timeoutMs + 500, `answered after ${took} ms`);
  // The run started one; it is killed with its group, and its new parent reaps it a moment later.
  const pid = Number(readFileSync(join(dir, "grandchild-ps.pid"), "utf8"));
  assert.ok(pid > 0);
  await until(() => !alive(pid), `the program ${pid} is killed`);
});

test("B5: a program that never ends is killed at the deadline", async () => {
  const { list } = source(psDir("hang"), 500);
  const started = Date.now();
  const answer = await list.read();
  assert.equal(answer.available, false);
  assert.ok(Date.now() - started < 1000);
});

test("B23: after a normal end the program's process group is not killed; what it started there runs on", async () => {
  const dir = psDir("background");
  // The read's own deadline: the run is to end normally, however long its start takes on a loaded machine.
  const timeoutMs = BOX_TIMEOUT_MS;
  const { list, logs } = source(dir, timeoutMs);
  const answer = await list.read();
  let pid = 0;
  try {
    const [started = 0, program = 0] = readFileSync(join(dir, "background-ps.pid"), "utf8").split(" ").map(Number);
    pid = started;
    assert.deepEqual([answer.available, answer.boxes, logs], [true, [], []]);
    // Past the deadline too, so no timer of the run kills the group later: a run with the same deadline, begun after
    // it ended, must have been killed at its deadline first, and so after its.
    const later = source(psDir("hang"), timeoutMs);
    assert.equal((await later.list.read()).available, false);
    assert.deepEqual(later.logs, [`box list: timeout after ${timeoutMs} ms`]);
    assert.ok(pid > 0 && program > 0, `pid file holds ${pid} ${program}`);
    const group = Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim());
    assert.equal(group, program, `the program ${pid} is in the process group of Podman's run ${program}`);
    assert.ok(alive(pid), `the program ${pid} Podman's run left running was killed`);
  } finally {
    // Only a real pid: 0 or a negative one would kill a whole process group, the test runner's among them.
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    }
  }
});

test("B7: box reads asked during a run share the next run, never one that began before they asked", async () => {
  const dir = psDir("slow");
  let clock = 1_000_000;
  const logs: string[] = [];
  const list = new BoxSource({
    command: new BoxCommand({
      daemonEnv: { PATH, XDG_RUNTIME_DIR: dir },
      profile: hostProfile({ PATH, XDG_RUNTIME_DIR: dir }),
      lifetime: new Lifetime(),
    }),
    log: (m) => logs.push(m),
    now: () => clock++,
  });
  // The first read starts a run; the two asked while it runs share the one after it.
  const [a, b, c] = await Promise.all([list.read(), list.read(), list.read()]);
  assert.equal(starts(dir), 2);
  assert.notEqual(a, b);
  assert.equal(b, c);
  const first = list.read();
  await until(() => starts(dir) === 3, "the first read's run noted its start");
  const asked = clock;
  const second = list.read();
  const [x, y] = await Promise.all([first, second]);
  assert.equal(starts(dir), 4);
  assert.ok(Date.parse(y.checkedAt) >= asked, "the later read began after it was asked for");
  assert.ok(Date.parse(x.checkedAt) < asked);
  assert.deepEqual(logs, []);
});

test("B8: a stop ends a Podman list under way at once", async () => {
  const dir = psDir("hang");
  // The program is stopped, not meant to meet a limit: one its start does not reach.
  const { list, command, logs } = source(dir, 60_000);
  const reading = list.read();
  await until(() => starts(dir) === 1, "the read's run noted its start");
  const stopped = Date.now();
  command.stop();
  const answer = await reading;
  assert.equal(answer.available, false);
  assert.ok(Date.now() - stopped < 1000, `answered ${Date.now() - stopped} ms after the stop`);
  assert.deepEqual(logs, ["box list: stopped with the plugin"]);
});

test("B8: after a stop, a read queued behind the run under way starts no program", async () => {
  const dir = psDir("hang");
  // The program is stopped, not meant to meet a limit: one its start does not reach.
  const { list, command, logs } = source(dir, 60_000);
  const first = list.read();
  await until(() => starts(dir) >= 1, "the first read's run noted its start");
  assert.equal(starts(dir), 1);
  const queued = list.read();
  command.stop();
  const [a, b] = await Promise.all([first, queued]);
  assert.equal(a.available, false);
  assert.equal(b.available, false);
  // Long enough for a program started by the queued read to note its start: twice a whole read, measured now.
  await waitAsLongAgain(await oneReadMs());
  assert.equal(starts(dir), 1, "the queued read started the program after the stop");
  assert.deepEqual(logs, ["box list: stopped with the plugin", "box list: stopped with the plugin"]);
});

test("B8: a read after a stop starts no program", async () => {
  const dir = psDir("hang");
  const { list, command, logs } = source(dir, 60_000);
  command.stop();
  const answer = await list.read();
  assert.equal(answer.available, false);
  // Long enough for a program started by the read to note its start: twice a whole read, measured now.
  await waitAsLongAgain(await oneReadMs());
  assert.equal(starts(dir), 0, "a read after the stop started the program");
  assert.deepEqual(logs, ["box list: stopped with the plugin"]);
});

test("B40: the update RPC takes only its five requests, and the plugin's start goes on with a box that waited", async () => {
  const dir = runDir();
  const { h, stop, logs } = startPlugin(fullEnv(dir));
  // As an earlier plugin left it: a box that waits, whose project folder is gone meanwhile.
  const kept = join(h.dir, "data");
  mkdirSync(join(kept, "boxes", "web"), { recursive: true });
  const record = { port: 47100, project: join(dir, "web"), worktrees: null };
  writeFileSync(join(kept, "boxes", "web", "box.json"), JSON.stringify(record));
  writeFileSync(
    join(dir, "podman-containers"),
    `${JSON.stringify({ name: containerName("web"), state: "running" })}\n`,
  );
  const clicks = [{ name: "web", since: "2026-01-01T00:00:00.000Z" }];
  writeFileSync(join(kept, "box-updates.json"), JSON.stringify({ run: null, clicks, failures: [] }));
  const updates = async () => boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).updates;
  await until(async () => (await updates())?.failures.length === 1, "the box that waited had its try");
  const { waiting, failures } = (await updates())!;
  assert.deepEqual([waiting, failures.map(({ name, reason }) => [name, reason])], [[], [["web", "no project folder"]]]);
  // The tab is told so before any press.
  writeFileSync(join(dir, "podman-ps.json"), "live");
  assert.deepEqual((await updates())?.cannot, [{ name: "web", why: "noProjectFolder" }]);

  const ask = async (input: unknown) => boxUpdateRpc.output.parse(await h.rpc("agentbox.boxes.update", input));
  assert.deepEqual(await ask({ ask: "update", name: "web" }), { ok: false, reason: "noProjectFolder" });
  assert.deepEqual(await ask({ ask: "update", name: "api" }), { ok: false, reason: "noRecord" });
  assert.deepEqual(await ask({ ask: "updateAll" }), { ok: false, reason: "noBoxes" });
  assert.deepEqual(await ask({ ask: "stopWaiting", name: "web" }), { ok: true });
  assert.deepEqual(await ask({ ask: "stopWaitingAll" }), { ok: true });
  assert.deepEqual(await ask({ ask: "force", name: "web" }), { ok: false, reason: "notInUse" });
  for (const bad of [
    {},
    { ask: "renew" },
    { ask: "update" },
    { ask: "update", name: "../x" },
    { ask: "updateAll", name: "web" },
    { ask: "updateAll", force: true },
    { ask: "update", name: "web", force: true },
    { ask: "force" },
  ])
    assert.equal(boxUpdateRpc.input.safeParse(bad).success, false, JSON.stringify(bad));
  assert.ok(logs.includes("box action: update web: failed (the project folder is not there)"), logs.join("\n"));
  await stop();
});

test("B40: while the settings can't be read a box that waits is not updated, as it would lose the proxy's CA", async () => {
  const dir = runDir();
  const { h, stop, logs, advance } = startPlugin(fullEnv(dir), true);
  const kept = join(h.dir, "data");
  mkdirSync(join(kept, "boxes", "web"), { recursive: true });
  const record = { port: 47100, project: join(dir, "web"), worktrees: null };
  writeFileSync(join(kept, "boxes", "web", "box.json"), JSON.stringify(record));
  writeFileSync(
    join(dir, "podman-containers"),
    `${JSON.stringify({ name: containerName("web"), state: "running" })}\n`,
  );
  const clicks = [{ name: "web", since: "2026-01-01T00:00:00.000Z" }];
  writeFileSync(join(kept, "box-updates.json"), JSON.stringify({ run: null, clicks, failures: [] }));
  const updates = async () => boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).updates!;
  await until(() => logs.some((line) => line.startsWith("could not read the settings")), "the settings read failed");
  const { waiting, failures } = await updates();
  assert.deepEqual([waiting, failures], [[{ name: "web", for: "settings" }], []]);
  h.fail["settings.read"] = false;
  advance(SETTINGS_RETRY_MS);
  // Its project folder is gone, so its try ends at once.
  await until(async () => (await updates()).failures.length === 1, "the box had its try once the settings were read");
  await stop();
});

test("B41: a settings document from before the weekly update is valid and has it off; one saved with Weekly begins it, and its answer says when", async () => {
  assert.deepEqual(boxSettingsSchema.parse({ previews: 3 }), {
    previews: 3,
    updates: "off",
    snapshots: "off",
    snapshotGb: 2,
    memory: 6,
    ownMemory: {},
    idleHours: 24,
    keepRunning: {},
    fileLimitMb: 100,
    languages: [],
    gitName: "",
    gitEmail: "",
  });
  assert.equal(boxSettingsSchema.safeParse({ previews: 3, updates: "daily" }).success, false);
  const { h, stop } = startPlugin(fullEnv(runDir()));
  const file = join(h.dir, "data", "box-updates.json");
  const on = () => (JSON.parse(readFileSync(file, "utf8")) as { weekly: { on: boolean } }).weekly.on;
  h.setBoxSettings({ previews: 1, updates: "weekly" });
  await until(() => existsSync(file) && on(), "the setting was taken up");
  const { weekly } = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  assert.equal(weekly?.last, null);
  assert.equal(new Date(weekly!.next).getDay(), 0);
  h.setBoxSettings({ previews: 1 });
  await until(() => !on(), "it is off again");
  await stop();
});

test("B40: while the proxy can't be reached and its CA was never fetched, a box that has a CA waits for one and is updated once there is one", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  writeFileSync(join(dir, "podman-ps.json"), "live");
  const { h, stop, logs, advance } = startPlugin(fullEnv(dir), false, {
    proxyUrl: `http://${LOCAL_HOST}:9`,
    caFile: "",
  });
  const kept = join(h.dir, "data");
  const project = join(dir, "web");
  for (const folder of [project, join(kept, "boxes", "web", "home")]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(kept, "boxes", "web", "box.json"), JSON.stringify({ port: 47100, project, worktrees: null }));
  const mounts = [{ Type: "bind", Source: join(kept, "proxy-ca.pem"), Destination: join(kept, "proxy-ca.pem") }];
  const before = `${JSON.stringify({ name: containerName("web"), state: "running", mounts })}\n`;
  writeFileSync(join(dir, "podman-containers"), before);
  const clicks = [{ name: "web", since: "2026-01-01T00:00:00.000Z" }];
  writeFileSync(join(kept, "box-updates.json"), JSON.stringify({ run: null, clicks, failures: [] }));
  const updates = async () => boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).updates!;
  await until(() => logs.some((line) => line.startsWith("box action: update web")), "the box had its try");
  const { waiting, failures } = await updates();
  assert.deepEqual([waiting, failures], [[{ name: "web", for: "ca" }], []]);
  assert.equal(readFileSync(join(dir, "podman-containers"), "utf8"), before);

  const own = join(dir, "own-ca.pem");
  copyFileSync(join(import.meta.dirname, "fixtures", "ca-a.pem"), own);
  h.setSettings({ caFile: own });
  await until(async () => {
    advance(UPDATE_LOOK_MS);
    return (await updates()).waiting.length === 0;
  }, "the box is updated");
  // The clock stands from here on, so no deadline of the job passes.
  await until(() => logs.includes("box action: update web: done"), "the update ended");
  const { waiting: rest, failures: failed } = await updates();
  assert.deepEqual([rest, failed], [[], []]);
  assert.match(readFileSync(join(dir, "podman-containers"), "utf8"), /box-proxy-ca\.pem/);
  await stop();
});

test("B29: the answer names the boxes without the proxy's CA whose project gets services, not while a new box would get none either", async () => {
  const dir = runDir();
  const ca = join(dir, "proxy-ca.pem");
  writeFileSync(ca, CA_PEM);
  const mounts = (...paths: string[]) => ({ Mounts: ["/home/node", ...paths] });
  writeFileSync(
    join(dir, "podman-ps.json"),
    JSON.stringify([
      container("with", mounts(ca)),
      container("without", mounts()),
      container("asleep", { ...mounts(), State: "exited" }),
      container("no-services", mounts()),
      container("no-project", mounts()),
      // A list that doesn't say what the box mounts accuses none.
      container("untold"),
    ]),
  );
  const given = { path: ca as string | null };
  const daemonEnv = env(dir);
  const boxes = new Boxes({
    data: new DataFolder(tempDir("av-boxes-data-"), { land: (write) => write() }),
    daemonEnv,
    profile: hostProfile(daemonEnv),
    lifetime: new Lifetime(),
    caFile: async () => (given.path === null ? null : { path: given.path, fetched: false }),
    getsServices: (id) => id !== "no-services",
    log: () => undefined,
  });
  const names = ["with", "without", "asleep", "no-services", "untold"];
  const projects = async () => names.map((id) => ({ id, rootPath: join(dir, id) }));
  assert.deepEqual((await boxes.answer(projects)).caMissing, ["without", "asleep"]);
  // Paseo doesn't say which projects there are: nothing is claimed.
  assert.deepEqual((await boxes.answer(() => Promise.reject(new Error("no answer")))).caMissing, []);
  const silent = await boxes.answer(() => new Promise(() => undefined));
  assert.deepEqual([silent.available, silent.caMissing], [true, []], "nor does the box list wait for it");
  // No CA by the settings, or a file that is none: Set Up Again would change nothing.
  given.path = null;
  assert.deepEqual((await boxes.answer(projects)).caMissing, []);
  given.path = join(dir, "gone.pem");
  assert.deepEqual((await boxes.answer(projects)).caMissing, []);
});

test("boxes rpc: without Podman on the PATH, no box list and no log line", async () => {
  const off = startPlugin({});
  const none = await off.h.rpc("agentbox.boxes", {});
  assert.deepEqual(
    { ...boxesRpc.output.parse(none), checkedAt: "" },
    {
      available: false,
      boxes: [],
      skipped: 0,
      checkedAt: "",
      jobs: [],
      starter: false,
      image: null,
      attachmentsOld: [],
      caMissing: [],
      homesWithoutRecord: [],
      updates: { run: null, waiting: [], cannot: [], failures: [] },
      // The manual clock stands at the start of 2026.
      weekly: { last: null, next: new Date(weeklyAfter(Date.parse("2026-01-01T00:00:00Z"))).toISOString() },
      memory: { host: totalmem(), running: [], moving: false },
      idleStopped: [],
      projectOwners: { read: true, projects: [] },
      previewBase: DEFAULT_PREVIEW_BASE,
    },
  );
  assert.ok(!off.logs.some((m) => m.startsWith("box list")));
  await off.stop();
});

test("B8: a stop of the plugin ends a Podman list under way", async () => {
  const dir = psDir("hang");
  const { h, stop, logs } = startPlugin({ PATH, XDG_RUNTIME_DIR: dir });
  const reading = h.rpc("agentbox.boxes", {});
  await until(() => starts(dir) === 1, "the read's run noted its start");
  const stopped = Date.now();
  await stop();
  const answer = await reading;
  assert.equal(answer.available, false);
  assert.ok(Date.now() - stopped < 2000, `answered ${Date.now() - stopped} ms after the stop began`);
  assert.ok(logs.includes("box list: stopped with the plugin"));
});
