import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { BOX_ACTION_TIMEOUT_MS, BoxActions } from "../server/box-actions";
import { BoxCommand, type RunResult } from "../server/box-command";
import { createPlugin } from "../server/plugin";
import {
  BAD_ARGUMENTS,
  BOX_ACTIONS,
  BOX_JOB_FAILURES,
  boxActionArgv,
  NO_BOX,
  STOPPED_WITH_PLUGIN,
  type BoxAction,
  type BoxJob,
} from "../shared/box-actions";
import { BOX_NAME_PATTERN, MEMORY_SIZES, PROFILE_NAME_PATTERN } from "../shared/boxes";
import { boxActionRpc, boxesRpc } from "../shared/rpc";
import { refusalOf } from "../client/boxes-view";
import { boxFixture, unsafeLayouts } from "./box-fixtures";
import { createHarness, until, waitAsLongAgain, boundChecked, alive } from "./harness";
import { manualClock } from "./manual-clock";
import { shippedSources } from "./sources";
import { propertyOptions } from "./property";
import { Lifetime } from "../server/lifetime";

/*
 * Invariants B11 to B16 and B20 of the box actions: the one argv builder, the one module that starts the box
 * command, how an action's outcome is told without passing its output on, the jobs, and the stop.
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
  fc.constantFrom("ls", "profiles", "rm --data", "RM", "", "exec", "Profile"),
  fc.string(),
);
const dataArb = fc.oneof(fc.boolean(), fc.constant(undefined), fc.constantFrom("--data", 1, 0, null, "true"));
const profileArb = fc.oneof(
  fc.stringMatching(PROFILE_NAME_PATTERN),
  fc.constant(null),
  fc.constantFrom<unknown>(
    "lean",
    "-",
    "--json",
    "--data",
    "none",
    "../x",
    "Lean",
    "",
    "a".repeat(33),
    "lean --data",
    "le\u200ban",
    undefined,
    5,
    false,
    ["lean"],
  ),
  fc.string(),
);
const memoryArb = fc.oneof(
  fc.constantFrom(...MEMORY_SIZES),
  fc.constant(null),
  fc.constantFrom<unknown>("-", "6G", "12g", "4", "4gb", " 8g", "", "--data", undefined, 4, 8, true),
  fc.string(),
);
const fieldsArb = fc.record(
  {
    action: actionArb,
    name: nameArb,
    data: dataArb,
    profile: profileArb,
    memory: memoryArb,
    extra: fc.oneof(fc.string(), fc.constant(["--data"])),
    program: fc.constantFrom("/bin/sh", "/usr/bin/env"),
  },
  { requiredKeys: ["action", "name"] },
);
/** Requests close to the profile and memory shapes, so the generator reaches them often. */
const shapedArb = fc.oneof(
  fc.record({ action: fc.constant("profile"), name: nameArb, profile: profileArb }),
  fc.record({ action: fc.constant("memory"), name: nameArb, memory: memoryArb }),
  fc.record(
    { action: fc.constantFrom(...BOX_ACTIONS), name: nameArb, profile: profileArb, memory: memoryArb, data: dataArb },
    { requiredKeys: ["action", "name"] },
  ),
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
const inputArb = fc.oneof(fieldsArb, shapedArb, inheritedArb, fc.anything());

/** The actions that take a box name alone (`rm` also `data`). */
const NAME_ONLY = ["new", "renew", "stop", "start", "rm"] as const;
/** A request each action takes, for the box `name`. */
const requestFor = (action: BoxAction, name: string): Record<string, unknown> =>
  action === "profile"
    ? { action, name, profile: "lean" }
    : action === "memory"
      ? { action, name, memory: "8g" }
      : { action, name };

/** A property of `input` only when it is its own. */
const own = (input: unknown, key: string): unknown =>
  typeof input === "object" && input !== null && Object.hasOwn(input, key)
    ? (input as Record<string, unknown>)[key]
    : undefined;

test("B11: the argv is exactly [action, name], [rm, name, --data], [profile, name, profile or -] or [memory, name, size or -], or the request is refused", () => {
  fc.assert(
    fc.property(inputArb, (input) => {
      const out = boxActionArgv(input);
      if (!out.ok) return;
      // Read from the input's own properties: nothing inherited counts.
      const [action, name, data, profile, memory] = ["action", "name", "data", "profile", "memory"].map((key) =>
        own(input, key),
      );
      assert.ok(typeof action === "string" && (BOX_ACTIONS as readonly string[]).includes(action));
      assert.ok(typeof name === "string");
      assert.match(name, BOX_NAME_PATTERN);
      const keys = Object.keys(input as object)
        .sort()
        .join(",");
      switch (action) {
        case "profile":
          // Never the shared box; the value from the request is a profile name, so never "-" or an option.
          assert.notEqual(name, NO_BOX);
          assert.equal(keys, "action,name,profile");
          assert.ok(
            profile === null || (typeof profile === "string" && PROFILE_NAME_PATTERN.test(profile)),
            JSON.stringify(profile),
          );
          assert.deepEqual(out.argv, ["profile", name, profile ?? "-"]);
          break;
        case "memory":
          assert.notEqual(name, NO_BOX);
          assert.equal(keys, "action,memory,name");
          assert.ok(memory === null || (MEMORY_SIZES as readonly unknown[]).includes(memory), JSON.stringify(memory));
          assert.deepEqual(out.argv, ["memory", name, memory ?? "-"]);
          break;
        default:
          assert.deepEqual(out.argv, data === true ? ["rm", name, "--data"] : [action, name]);
          // Nothing beyond the fields the input allows.
          assert.deepEqual(
            Object.keys(input as object).filter((k) => !["action", "name", "data"].includes(k)),
            [],
          );
      }
      assert.deepEqual([out.action, out.name, out.data], [action, name, data === true]);
      assert.ok(Object.isFrozen(out.argv));
    }),
    params,
  );
});

test("B11: rm of none is always refused, and data with any action but rm", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...NAME_ONLY),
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

test("B11: a profile or memory change needs its one value key, takes no other, and is never for none", () => {
  const option = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });
  fc.assert(
    fc.property(
      fc.constantFrom(...BOX_ACTIONS),
      fc.oneof(fc.stringMatching(BOX_NAME_PATTERN), fc.constant(NO_BOX)),
      option(fc.boolean()),
      option(fc.oneof(fc.constant(null), fc.stringMatching(PROFILE_NAME_PATTERN))),
      option(fc.oneof(fc.constant(null), fc.constantFrom(...MEMORY_SIZES))),
      (action, name, data, profile, memory) => {
        const input = {
          action,
          name,
          ...(data === undefined ? {} : { data }),
          ...(profile === undefined ? {} : { profile }),
          ...(memory === undefined ? {} : { memory }),
        };
        const accepted =
          action === "profile"
            ? profile !== undefined && memory === undefined && data === undefined && name !== NO_BOX
            : action === "memory"
              ? memory !== undefined && profile === undefined && data === undefined && name !== NO_BOX
              : profile === undefined &&
                memory === undefined &&
                !(data === true && action !== "rm") &&
                !(action === "rm" && name === NO_BOX);
        // A well-formed request is refused for these rules only.
        assert.equal(boxActionArgv(input).ok, accepted, JSON.stringify(input));
      },
    ),
    params,
  );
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
  assert.deepEqual(argv({ action: "profile", name: "web-shop", profile: "lean" }), ["profile", "web-shop", "lean"]);
  assert.deepEqual(argv({ action: "profile", name: "web-shop", profile: "a".repeat(32) }), [
    "profile",
    "web-shop",
    "a".repeat(32),
  ]);
  assert.deepEqual(argv({ action: "profile", name: "web-shop", profile: null }), ["profile", "web-shop", "-"]);
  for (const memory of ["4g", "6g", "8g", "10g"])
    assert.deepEqual(argv({ action: "memory", name: "web-shop", memory }), ["memory", "web-shop", memory]);
  assert.deepEqual(argv({ action: "memory", name: "web-shop", memory: null }), ["memory", "web-shop", "-"]);
  for (const refused of [
    { action: "profile", name: NO_BOX, profile: "lean" },
    { action: "profile", name: NO_BOX, profile: null },
    { action: "memory", name: NO_BOX, memory: "8g" },
    { action: "memory", name: NO_BOX, memory: null },
    ...[
      "-",
      "--json",
      "--data",
      "-lean",
      "Lean",
      "LEAN",
      "../x",
      "a/b",
      "",
      "a".repeat(33),
      "lean --data",
      "lean\n",
      "le\u200ban",
      "\u202elean",
      5,
      false,
      ["lean"],
      { name: "lean" },
    ].map((profile) => ({ action: "profile", name: "web-shop", profile })),
    ...["-", "6G", "12g", "2g", "4", "4gb", " 8g", "8g ", "", "--data", 4, 8, true, ["8g"]].map((memory) => ({
      action: "memory",
      name: "web-shop",
      memory,
    })),
    { action: "profile", name: "web-shop" },
    { action: "profile", name: "web-shop", profile: undefined },
    { action: "memory", name: "web-shop" },
    { action: "profile", name: "web-shop", memory: "8g" },
    { action: "memory", name: "web-shop", profile: "lean" },
    { action: "profile", name: "web-shop", profile: "lean", memory: "8g" },
    { action: "profile", name: "web-shop", profile: "lean", data: false },
    { action: "memory", name: "web-shop", memory: "8g", data: true },
    { action: "renew", name: "web-shop", profile: "lean" },
    { action: "renew", name: "web-shop", profile: null },
    { action: "rm", name: "web-shop", memory: null },
    { action: "new", name: "web-shop", memory: "8g" },
    { action: "profile", name: "Web-Shop", profile: "lean" },
    { action: "profile", name: "web-shop lean", profile: "lean" },
  ]) {
    assert.equal(argv(refused), null, JSON.stringify(refused));
  }
  for (const refused of [
    { action: "rm", name: "none" },
    { action: "rm", name: "none", data: true },
    { action: "start", name: "web-shop", data: true },
    { action: "rm", name: "web-shop", data: "--data" },
    { action: "rm", name: "Web-Shop" },
    { action: "rm", name: "web-shop --data" },
    { action: "ls", name: "web-shop" },
    { action: "rm", name: "web-shop", program: "/bin/sh" },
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
  // Nor is a profile or memory value read through the prototype, or from an own __proto__ key.
  for (const input of [
    inherited({ action: "profile", name: "web-shop" }, { profile: "lean" }),
    inherited({ action: "profile", name: "web-shop", profile: null }, { profile: "lean" }),
    inherited({ action: "memory", name: "web-shop" }, { memory: "8g" }),
    inherited({ name: "web-shop", profile: "lean" }, { action: "profile" }),
    JSON.parse('{"action":"profile","name":"web-shop","__proto__":{"profile":"lean"}}'),
    JSON.parse('{"action":"profile","name":"web-shop","profile":null,"__proto__":{"profile":"lean"}}'),
    JSON.parse('{"action":"memory","name":"web-shop","memory":"8g","__proto__":{"memory":"10g"}}'),
  ]) {
    assert.equal(argv(input), null, JSON.stringify(input));
  }
  // A plain object without a prototype is taken like any plain object.
  assert.deepEqual(argv(Object.assign(Object.create(null), { action: "profile", name: "web-shop", profile: "lean" })), [
    "profile",
    "web-shop",
    "lean",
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

test("B13: one module starts the box command, with the program from the daemon's environment and the builder's argv", () => {
  const files = shippedSources();
  const where = (pattern: RegExp) =>
    files
      .filter(([, text]) => pattern.test(text))
      .map(([file]) => file)
      .sort();
  // Only this module and the runner of Paseo's CLI, which starts only `paseo` (PC7), use server/child-run.ts, where
  // every program starts: LG3's check of the shipped code in test/plugin.test.ts, the one home of that rule.
  // The program is named only by the variable, read there from the daemon's environment.
  assert.deepEqual(where(/AGENT_VAULT_BOX_COMMAND|BOX_COMMAND_VAR/), ["server/box-command.ts"]);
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
  // The command is run by the list (with ls --json and profiles --json) and the jobs (with the
  // builder's argv), nothing else; the two fixed argv are made only next to the runner.
  assert.deepEqual(where(/\.run\(\s*(BOX_LIST_ARGV|PROFILES_ARGV|plan\.argv)/), [
    "server/box-actions.ts",
    "server/box-source.ts",
  ]);
  assert.deepEqual(where(/\.run\(\s*BOX_LIST_ARGV/), ["server/box-source.ts"]);
  assert.deepEqual(where(/\.run\(\s*PROFILES_ARGV/), ["server/box-source.ts"]);
  assert.deepEqual(where(/\.run\(\s*plan\.argv/), ["server/box-actions.ts"]);
  assert.deepEqual(where(/\[\s*"(ls|profiles)",\s*"--json"\s*\]/), ["server/box-command.ts"]);
  assert.deepEqual(where(/\bnew BoxCommand\(/), ["server/plugin.ts"]);
});

test("the fixed reasons also used as log text are each written once in the sources", () => {
  const files = shippedSources();
  for (const reason of [STOPPED_WITH_PLUGIN, BAD_ARGUMENTS]) {
    assert.ok((BOX_JOB_FAILURES as readonly string[]).includes(reason), reason);
    const uses = files.flatMap(([file, text]) => (text.match(new RegExp(`["\`]${reason}`, "g")) ?? []).map(() => file));
    assert.deepEqual(uses, ["shared/box-actions.ts"], reason);
  }
});

/** A copy in a folder with known rights, as B25's check wants it (test/box-fixtures.ts). */
const FIXTURE = boxFixture("box-act.mjs");
/** Node's folder, so `#!/usr/bin/env node` finds it with the allowed PATH alone. */
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
const MARKER = "BOX-OUTPUT-MARKER-5c1e";
const runDir = () => mkdtempSync(join(tmpdir(), "av-box-act-"));
const env = (dir: string, program = FIXTURE): NodeJS.ProcessEnv => ({
  AGENT_VAULT_BOX_COMMAND: program,
  PATH,
  XDG_RUNTIME_DIR: dir,
});

/** What box-act.mjs was started with, one entry per start (the list's `ls` is not noted). */
function runs(dir: string): Array<{ argv: string[]; cwd: string; env: Record<string, string> }> {
  const file = join(dir, "runs");
  if (!existsSync(file)) return [];
  // Programs may still be writing: only lines ended by a newline are complete, the tail is dropped.
  const lines = readFileSync(file, "utf8").split("\n");
  lines.pop();
  return lines.filter(Boolean).map((line) => JSON.parse(line));
}

function jobsWith(
  daemonEnv: NodeJS.ProcessEnv,
  options: { timeoutMs?: Partial<Record<BoxAction, number>>; limit?: number; keptMs?: number; now?: () => number } = {},
) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, lifetime: new Lifetime() });
  const actions = new BoxActions({ command, log: (m) => logs.push(m), ...options });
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

test("B12: an action runs the program the variable names with exactly the builder's argv, no shell, in /, with only the allowed variables", async () => {
  const dir = runDir();
  // A shell would split or expand this path; run without one, it is just a file name.
  const odd = join(dir, "a dir; echo $(id) 'q'");
  mkdirSync(odd);
  const program = join(odd, "box command*");
  copyFileSync(FIXTURE, program);
  const { actions, logs } = jobsWith(
    {
      ...env(dir, program),
      LANG: "C.UTF-8",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus-test",
      INFISICAL_TOKEN: "token-value",
      MY_SECRET: "secret-value",
      HTTPS_PROXY: "http://proxy.example.com:3128",
      HOME: dir,
    },
    { limit: 32 },
  );
  const requests: unknown[] = [
    { action: "new", name: "web-shop" },
    { action: "renew", name: "research-notes", data: false },
    { action: "stop", name: "web-shop-2" },
    { action: "start", name: NO_BOX },
    { action: "rm", name: "web-shop-3" },
    { action: "rm", name: "web-shop-4", data: true },
    { action: "profile", name: "web-shop-5", profile: "lean" },
    { action: "profile", name: "web-shop-6", profile: null },
    { action: "memory", name: "web-shop-7", memory: "10g" },
    { action: "memory", name: "web-shop-8", memory: null },
    ...fc.sample(
      fc
        .record({
          action: fc.constantFrom(...BOX_ACTIONS),
          name: fc.stringMatching(BOX_NAME_PATTERN).filter((n) => n !== NO_BOX),
        })
        .map(({ action, name }) => requestFor(action, name)),
      { numRuns: 8, seed: params.seed },
    ),
  ];
  const expected: string[][] = [];
  const names = new Set<string>();
  for (const request of requests) {
    const plan = boxActionArgv(request);
    assert.ok(plan.ok);
    // One job per box at a time: a sampled name may repeat.
    if (names.has(plan.name)) continue;
    names.add(plan.name);
    assert.deepEqual(actions.start(request), { ok: true });
    expected.push([...plan.argv]);
  }
  await actions.settled();
  const seen = runs(dir);
  assert.deepEqual(seen.map((r) => r.argv).sort(), expected.sort());
  for (const run of seen) {
    assert.equal(run.cwd, "/");
    assert.deepEqual(run.env, {
      PATH,
      LANG: "C.UTF-8",
      XDG_RUNTIME_DIR: dir,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus-test",
    });
  }
  assert.equal(logs.length, expected.length);
});

test("B12: a request the builder refuses, or a host without the program, starts nothing", async () => {
  const dir = runDir();
  const { actions } = jobsWith(env(dir));
  for (const refused of [
    { action: "rm", name: NO_BOX },
    { action: "rm", name: NO_BOX, data: true },
    { action: "stop", name: "web-shop", data: true },
    { action: "rm", name: "web-shop", program: "/bin/sh" },
    { action: "rm", name: "../web-shop" },
    { action: "exec", name: "web-shop" },
    { action: "profile", name: NO_BOX, profile: "lean" },
    { action: "memory", name: NO_BOX, memory: null },
    { action: "profile", name: "web-shop", profile: "--json" },
    { action: "profile", name: "web-shop", profile: "-" },
    { action: "memory", name: "web-shop", memory: "6G" },
    { action: "profile", name: "web-shop" },
    { action: "renew", name: "web-shop", profile: "lean" },
  ]) {
    assert.deepEqual(actions.start(refused), { ok: false, reason: "invalid" }, JSON.stringify(refused));
  }
  for (const daemonEnv of [{ PATH, XDG_RUNTIME_DIR: dir }, env(dir, "box-act.mjs"), env(dir, "")]) {
    const other = jobsWith(daemonEnv);
    assert.deepEqual(other.actions.start({ action: "new", name: "web-shop" }), { ok: false, reason: "unavailable" });
    assert.deepEqual(other.actions.list(), []);
  }
  await actions.settled();
  // Long enough for a program started by a refused request to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.deepEqual(runs(dir), []);
  assert.deepEqual(actions.list(), []);
});

test("B14: each outcome gives its kind; neither log nor answer nor job holds the program's output", async () => {
  const dir = runDir();
  const cases: Array<[string, BoxJob["state"], BoxJob["reason"], string]> = [
    ["web-shop", "done", null, "box action: stop web-shop: done"],
    ["in-use-out", "inUse", null, "box action: stop in-use-out: in use"],
    ["in-use-err", "inUse", null, "box action: stop in-use-err: in use"],
    ["refuse", "refused", null, "box action: stop refuse: refused"],
    ["bad-args", "failed", "bad arguments", "box action: stop bad-args: failed (bad arguments, exit 2)"],
    ["exit-three", "failed", "unexpected exit code", "box action: stop exit-three: failed (exit 3)"],
    ["signal", "failed", "ended by a signal", "box action: stop signal: failed (ended by SIGTERM)"],
    ["hang", "failed", "timed out", "box action: start hang: failed (timeout after 700 ms)"],
    // Output past 64 KiB is read and dropped: no failure, and what follows the cut is not looked at.
    ["loud", "done", null, "box action: stop loud: done"],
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
  const missing = jobsWith(env(dir, join(dir, "missing")));
  assert.deepEqual(missing.actions.start({ action: "start", name: "web-shop" }), { ok: true });
  await missing.actions.settled();
  assert.deepEqual(
    missing.actions.list().map((j) => [j.state, j.reason]),
    [["failed", "could not start"]],
  );
  assert.deepEqual(missing.logs, ["box action: start web-shop: failed (cannot start (ENOENT))"]);
  for (const text of [JSON.stringify(list), JSON.stringify(missing.actions.list()), ...logs, ...missing.logs]) {
    assert.ok(!text.includes(MARKER) && !text.includes("is in use by"), text);
  }
});

test("B25: an action of a box command whose file or folder is unsafe fails as could not start, starts nothing, and logs its path and why once; once repaired it runs", async () => {
  for (const layout of unsafeLayouts("box-act.mjs")) {
    const dir = runDir();
    const { actions, logs } = jobsWith(env(dir, layout.program));
    assert.deepEqual(actions.start({ action: "stop", name: "web-shop" }), { ok: true }, layout.what);
    await actions.settled();
    const list = actions.list();
    assert.deepEqual(
      list.map((job) => [job.state, job.reason]),
      [["failed", "could not start"]],
      layout.what,
    );
    assert.deepEqual(logs, [`box action: stop web-shop: failed (${layout.refusal})`], layout.what);
    // box-act.mjs notes each start of an action in `dir`.
    assert.deepEqual(runs(dir), [], layout.what);
    // Neither the path nor the reason nor anything the program prints in the jobs.
    assert.ok(!JSON.stringify(list).includes(layout.program), layout.what);
    assert.ok(!JSON.stringify(list).includes("writable") && !JSON.stringify(list).includes("regular"), layout.what);
    for (const text of [JSON.stringify(list), ...logs]) assert.ok(!text.includes(MARKER), layout.what);
    layout.repair();
    assert.deepEqual(actions.start({ action: "stop", name: "web-shop" }), { ok: true }, `${layout.what}: repaired`);
    await actions.settled();
    assert.deepEqual(
      actions.list().map((job) => job.state),
      ["done"],
      `${layout.what}: repaired`,
    );
    assert.equal(runs(dir).length, 1, `${layout.what}: repaired, it started`);
  }
});

test("B14: a profile or memory change is told like the other actions, also when the box is in use", async () => {
  const dir = runDir();
  const cases: Array<[Record<string, unknown>, BoxJob["state"], BoxJob["reason"], string]> = [
    [{ action: "profile", name: "web-shop", profile: "lean" }, "done", null, "box action: profile web-shop lean: done"],
    [
      { action: "profile", name: "in-use-out", profile: null },
      "inUse",
      null,
      "box action: profile in-use-out -: in use",
    ],
    [
      { action: "memory", name: "in-use-err", memory: "10g" },
      "inUse",
      null,
      "box action: memory in-use-err 10g: in use",
    ],
    [{ action: "memory", name: "refuse", memory: null }, "refused", null, "box action: memory refuse -: refused"],
    [
      { action: "profile", name: "bad-args", profile: "web" },
      "failed",
      "bad arguments",
      "box action: profile bad-args web: failed (bad arguments, exit 2)",
    ],
  ];
  const { actions, logs } = jobsWith(env(dir), { limit: cases.length });
  for (const [request] of cases) assert.deepEqual(actions.start(request), { ok: true });
  await actions.settled();
  const list = actions.list();
  for (const [request, state, reason] of cases) {
    const job = list.find((j) => j.name === request.name);
    assert.deepEqual(
      job && [job.action, job.data, job.state, job.reason],
      [request.action, false, state, reason],
      JSON.stringify(request),
    );
  }
  assert.deepEqual([...logs].sort(), cases.map(([, , , line]) => line).sort());
  for (const text of [JSON.stringify(list), ...logs])
    assert.ok(!text.includes(MARKER) && !text.includes("is in use by"), text);
});

test("box actions: a profile or memory change may take 15 minutes, like renew", () => {
  assert.equal(BOX_ACTION_TIMEOUT_MS.profile, 15 * 60_000);
  assert.equal(BOX_ACTION_TIMEOUT_MS.memory, 15 * 60_000);
  assert.equal(BOX_ACTION_TIMEOUT_MS.renew, 15 * 60_000);
});

test("B15: a second action for a box with a job under way is busy and starts nothing; past four at once, full", async () => {
  const dir = runDir();
  const { actions, command } = jobsWith(env(dir));
  try {
    // Every program is started inside the call that accepts it, so the clock starts before the first.
    const started = Date.now();
    assert.deepEqual(actions.start({ action: "new", name: "hang-web-shop" }), { ok: true });
    for (const action of BOX_ACTIONS) {
      assert.deepEqual(actions.start(requestFor(action, "hang-web-shop")), { ok: false, reason: "busy" }, action);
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
  assert.deepEqual(actions.start({ action: "rm", name: "refuse-web", data: true }), { ok: true });
  assert.deepEqual(actions.list(), [
    {
      action: "rm",
      name: "refuse-web",
      data: true,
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
  assert.deepEqual(actions.start({ action: "rm", name: "refuse-web" }), { ok: true });
  assert.deepEqual(
    actions.list().map((j) => [j.data, j.state]),
    [[false, "running"]],
  );
  await actions.settled();
  clock += 60_001;
  assert.deepEqual(actions.list(), []);
});

/** A box command whose runs end only when the test ends them; it starts no program. */
class HeldCommand extends BoxCommand {
  readonly held: Array<(result: RunResult) => void> = [];

  constructor() {
    super({ daemonEnv: { AGENT_VAULT_BOX_COMMAND: "/bin/false" }, lifetime: new Lifetime() });
  }

  override run(): Promise<RunResult> {
    return new Promise((resolve) => this.held.push(resolve));
  }
}

const tick = () => new Promise((r) => setImmediate(r));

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
      arbitrary: fc.record({ op: fc.constant("end" as const), which: fc.nat(), code: fc.constantFrom(0, 1, 2) }),
      weight: 3,
    },
    { arbitrary: fc.record({ op: fc.constant("wait" as const), ms: fc.integer({ min: 0, max: 30_000 }) }), weight: 1 },
  );
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 200 }), async (steps) => {
      let clock = Date.UTC(2026, 11, 13, 12, 0);
      const command = new HeldCommand();
      const actions = new BoxActions({ command, log: () => undefined, now: () => clock, limit, kept, keptMs });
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
  const command = new HeldCommand();
  const actions = new BoxActions({ command, log: () => undefined });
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
  let answer = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
  await until(async () => {
    answer = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
    return !answer.jobs.some((j) => j.state === "running");
  }, "no job runs");
  return answer;
}

test("B15: the action call answers before a slow program ends; the boxes answer shows the job, then its outcome", async () => {
  const dir = runDir();
  const { h, stop, logs } = startPlugin(env(dir));
  const started = Date.now();
  const answer = boxActionRpc.output.parse(
    await h.rpc("agent-vault.boxes.action", { action: "renew", name: "slow-web-shop" }),
  );
  assert.deepEqual(answer, { ok: true });
  assert.ok(Date.now() - started < 300, `answered after ${Date.now() - started} ms`);
  const during = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
  assert.deepEqual(
    during.jobs.map((j) => [j.action, j.name, j.state]),
    [["renew", "slow-web-shop", "running"]],
  );
  const after = await untilIdle(h);
  assert.deepEqual(
    after.jobs.map((j) => [j.action, j.name, j.data, j.state, j.reason]),
    [["renew", "slow-web-shop", false, "done", null]],
  );
  assert.deepEqual(boxActionRpc.output.parse(await h.rpc("agent-vault.boxes.action", { action: "rm", name: NO_BOX })), {
    ok: false,
    reason: "invalid",
  });
  assert.ok(logs.includes("box action: renew slow-web-shop: done"));
  assert.ok(!JSON.stringify(after).includes(MARKER) && !logs.some((m) => m.includes(MARKER)));
  await stop();
});

test("B15: without the variable, the action call answers unavailable and runs nothing", async () => {
  const dir = runDir();
  const { h, stop } = startPlugin({ PATH, XDG_RUNTIME_DIR: dir });
  assert.deepEqual(await h.rpc("agent-vault.boxes.action", { action: "new", name: "web-shop" }), {
    ok: false,
    reason: "unavailable",
  });
  assert.deepEqual(boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {})).jobs, []);
  await stop();
  assert.deepEqual(runs(dir), []);
});

test("B16: once the stop has begun no action starts a program; a job under way is killed with its group", async () => {
  const dir = runDir();
  const { actions, command, logs } = jobsWith(env(dir));
  assert.deepEqual(actions.start({ action: "new", name: "grandchild-web" }), { ok: true });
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
  assert.deepEqual(logs, ["box action: new grandchild-web: failed (stopped with the plugin)"]);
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
  const error = await h.rpc("agent-vault.boxes.action", { action: "start", name: "web-shop" }).then(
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
  assert.deepEqual(await h.rpc("agent-vault.boxes.action", { action: "new", name: "hang-web-shop" }), { ok: true });
  await until(() => runs(dir).length === 1, "the job's program noted its start");
  const started = Date.now();
  await stop();
  assert.ok(Date.now() - started < 2000);
  await assert.rejects(
    Promise.resolve().then(() => h.rpc("agent-vault.boxes.action", { action: "start", name: "web-shop" })),
    /The plugin stopped/,
  );
  // Long enough for a program started by the rejected call to note its start: twice a whole action, measured now.
  await waitAsLongAgain(await oneRunMs());
  assert.equal(runs(dir).length, 1);
  assert.ok(logs.includes("box action: new hang-web-shop: failed (stopped with the plugin)"));
});
