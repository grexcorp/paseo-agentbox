import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import type { BoxCommand, RunResult } from "../server/box-command";
import { holderOf } from "../server/lock-reader.mjs";
import { BoxPrograms, holdsFrom } from "../server/box-programs";
import { logLine } from "../server/log-text";
import {
  containerName,
  onlyIdles,
  podmanProcessesArgv,
  podmanProgramsArgv,
  type PodmanArgv,
} from "../server/podman-boxes";
import { boxProgramsSchema, PROGRAM_NAME_MAX, PROGRAMS_NAMED } from "../shared/box-programs";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * What keeps a box from its update (invariant B40): `server/box-programs.ts` against a Podman the test holds. Through
 * the plugin with the stand-in for Podman: test/boxes-interface.test.ts; with a real Podman: test/box-mode/set-up-again.test.ts.
 */

const NOW = Date.parse("2026-01-05T09:30:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const [MINUTE, HOUR] = [60_000, 3_600_000];
/** Podman's list of each process and its words, with what a box runs by itself first. */
const words = (...lines: string[]) =>
  [
    "PID         COMMAND",
    "1           /run/podman-init -- sleep infinity",
    "2           sleep infinity",
    ...lines,
    "",
  ].join("\n");
/** Podman's list of each process, how long it runs and its name. */
const times = (...lines: string[]) =>
  [
    "PID         ELAPSED           COMMAND",
    "1           80h0m0.5s         podman-init",
    "2           80h0m0.4s         sleep",
    ...lines,
    "",
  ].join("\n");

const SECRET = "SECRET-MARKER-51c0";

test("B316: what holds a box is named by each program's name and start alone, the oldest first, and the rest as a number; never an argument", () => {
  const holds = holdsFrom(
    words(
      `57          claude --api-key ${SECRET}`,
      `60          bash -c while :; do sleep 0.1; done`,
      `61          node /home/dev/${SECRET}.js`,
      `70          sleep 0.1`,
      `71          vim notes`,
    ),
    times(
      "57          10m0.5s           claude",
      "60          72h3m2.123456789s bash",
      "61          1h0m0s            MainThread",
      "70          93.5ms            sleep",
      "71          5s                vim",
    ),
    false,
    NOW,
  );
  assert.deepEqual(holds, {
    programs: [
      { name: "bash", since: ago(72 * HOUR + 3 * MINUTE + 2_123) },
      // Node calls its first thread so, whatever it runs.
      { name: "node", since: ago(HOUR) },
      { name: "claude", since: ago(10 * MINUTE + 500) },
    ],
    more: 2,
    session: false,
  });
  assert.ok(!JSON.stringify(holds).includes(SECRET));
});

test("B316: what a program calls itself in the box is cut and holds no character that isn't plain; a start that can't be read is none", () => {
  const named = (name: string, elapsed = "5s") =>
    holdsFrom(words("57 x"), times(`57 ${elapsed} ${name}`), false, NOW)!.programs[0]!;
  for (const [comm, name] of [
    ["tmux: server", "tmux: server"],
    ["\u001b[31mred", "??31mred"],
    ["a\u202eb", "a?b"],
    ["<b>x</b>", "?b?x?/b?"],
    ["x".repeat(500), "x".repeat(PROGRAM_NAME_MAX)],
    ["\u0007", "?"],
  ] as const)
    assert.equal(named(comm).name, name, JSON.stringify(comm));
  for (const [elapsed, ms] of [
    ["0s", 0],
    ["1.5s", 1_500],
    ["2m0s", 2 * MINUTE],
    ["120h0m1s", 120 * HOUR + 1_000],
    ["250µs", 0],
  ] as const)
    assert.equal(named("x", elapsed).since, ago(ms), elapsed);
  for (const elapsed of ["-5s", "?", "5", "09:20", "h", `${"9".repeat(30)}h0m0s`])
    assert.equal(named("x", elapsed).since, null, elapsed);
});

test("B316: whatever Podman prints, a box is held as `onlyIdles` judges it and by nothing else, and the answer keeps its form", () => {
  const line = fc.oneof(
    fc.constantFrom("2 sleep infinity", "57 claude -p x", "58 bash", "?", "", "1 /run/podman-init -- sleep infinity"),
    fc.string(),
  );
  fc.assert(
    fc.property(fc.array(line), fc.array(line), fc.boolean(), (first, second, session) => {
      const list = ["PID COMMAND", ...first].join("\n");
      const holds = holdsFrom(list, ["PID ELAPSED COMMAND", ...second].join("\n"), session, NOW);
      boxProgramsSchema.parse({ holds });
      if (onlyIdles(list)) assert.deepEqual(holds, session ? { programs: [], more: 0, session } : null);
      else if (holds !== null) assert.ok(holds.programs.length + holds.more > 0);
    }),
    propertyOptions({ seed: 316, numRuns: 500 }),
  );
});

/** What holds the box `web`, whose Podman answers each of the two lists as `answers` does. */
function asking(answers: Partial<Record<"words" | "times", RunResult>>, session = false) {
  const state = tempDir("av-programs-");
  if (session) {
    mkdirSync(join(state, "sessions"));
    writeFileSync(join(state, "sessions", String(process.pid)), holderOf(process.pid)!);
  }
  const logs: string[] = [];
  const asked: PodmanArgv[] = [];
  const done = (stdout: string): RunResult => ({ ok: true, code: 0, stdout, stderr: SECRET });
  const command: Pick<BoxCommand, "podman" | "stopping"> = {
    stopping: false,
    podman: async (argv) => {
      asked.push(argv);
      return argv.includes("args")
        ? (answers.words ?? done(words(`57 claude ${SECRET}`)))
        : (answers.times ?? done(times("57 10m0s claude")));
    },
  };
  const programs = new BoxPrograms({
    command,
    stateFolder: () => state,
    log: (line) => logs.push(line),
    now: () => NOW,
  });
  return { programs, logs, asked, done };
}

test("B316: a box is asked with fixed words but for its name, all windows share one look, and what only a session holds is said so", async () => {
  const w = asking({});
  const one = { holds: { programs: [{ name: "claude", since: ago(10 * MINUTE) }], more: 0, session: false } };
  assert.deepEqual(await Promise.all([w.programs.answer("web"), w.programs.answer("web")]), [one, one]);
  assert.deepEqual(w.asked, [podmanProcessesArgv("web"), podmanProgramsArgv("web")]);
  assert.deepEqual([...podmanProgramsArgv("web")], ["top", containerName("web"), "pid", "etime", "comm"]);
  assert.deepEqual(w.logs, []);

  const idle: RunResult = { ok: true, code: 0, stdout: words(), stderr: "" };
  assert.deepEqual(await asking({ words: idle }, true).programs.answer("web"), {
    holds: { programs: [], more: 0, session: true },
  });
  assert.deepEqual(await asking({ words: idle }).programs.answer("web"), { holds: null });
});

test("B316: a list that can't be read says nothing of the box, never that nothing runs, and the log says why once, without what Podman printed", async () => {
  const refused: RunResult = { ok: true, code: 125, stdout: SECRET, stderr: SECRET };
  for (const answers of [
    { words: refused },
    { times: refused },
    { words: { ok: false, kind: "timeout", reason: logLine`timed out` } as const },
    { words: { ok: true, code: 0, stdout: "", stderr: "" } as const },
  ]) {
    for (const session of [false, true]) {
      const w = asking(answers, session);
      for (let i = 0; i < 3; i++) assert.deepEqual(await w.programs.answer("web"), { holds: null });
      assert.equal(w.logs.length, 1, w.logs.join("\n"));
      assert.match(w.logs[0]!, /^box web: what runs in it could not be read \(/);
      assert.ok(!w.logs[0]!.includes(SECRET));
    }
  }
  assert.equal(PROGRAMS_NAMED, 3);
});
