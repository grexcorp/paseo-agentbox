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
  podmanTimesArgv,
  type PodmanArgv,
} from "../server/podman-boxes";
import { boxProgramsSchema, PROGRAM_NAME_MAX, PROGRAMS_NAMED } from "../shared/box-programs";
import { linearOnLongList } from "./linear-cost";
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
/** Podman's lists of how long each process runs and of its name, from `<pid> <elapsed> <name>` for each process. */
const times = (...programs: string[]) => {
  const all = ["1 80h0m0.5s podman-init", "2 80h0m0.4s sleep", ...programs].map((program) =>
    /^(\S+)\s+(\S+)\s([^]*)$/.exec(program)!,
  );
  const list = (head: string, part: number) =>
    [`PID         ${head}`, ...all.map((program) => `${program[1]!.padEnd(12)}${program[part]!.trimStart()}`), ""].join(
      "\n",
    );
  return { times: list("ELAPSED", 2), names: list("COMMAND", 3) };
};
/** `holdsFrom` for a box that runs these programs, given as `words` and `times` take them. */
const held = (list: string, programs: ReturnType<typeof times>, session: boolean) =>
  holdsFrom({ words: list, ...programs }, session, NOW);

const SECRET = "SECRET-MARKER-51c0";

test("B316: what holds a box is named by each program's name and start alone, the oldest first, and the rest as a number; never an argument", () => {
  const holds = held(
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
    held(words("57 x"), times(`57 ${elapsed} ${name}`), false)!.programs[0]!;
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

test("B316: one program is one, whatever line breaks its words or its name hold and whatever other program they look like, and none hides another", () => {
  const counted = (list: string, ...programs: string[]) => {
    const holds = held(list, times(...programs), false);
    return holds && [holds.programs.map(({ name }) => name), holds.more];
  };
  const script = "for i in 1 2 3\ndo\n  make test\n\ndone";
  assert.deepEqual(counted(words(`57          bash -c ${script}`), "57 10m0s bash"), [["bash"], 0]);
  // Lines that name the box's own programs, the program itself, one there is not, and one there is.
  for (const line of ["1 x", "2 make", "57 sleep infinity", "99 make", "60 sleep infinity", "60 make"]) {
    const list = words(`57 bash -c x\n${line}`, "60 node server.js", "61 vim\r");
    const all = ["57 10m0s bash", "60 5m0s node", "61 967.981109ms vim"];
    assert.deepEqual(counted(list, ...all), [["bash", "node", "vim"], 0], line);
  }
  assert.deepEqual(counted(words("57 bash"), "57 10m0s a\n58 1s b"), [["a"], 0]);
  // Words that begin as the box's own program do not make one of it, nor do empty ones.
  for (const own of ["sleep infinity\nx", "sleep infinity\n99 x", "", "\nsleep infinity"])
    assert.deepEqual(counted(words(`57 ${own}`), "57 5s x"), [["x"], 0], JSON.stringify(own));
  // One that began after the first list is not among them, and by the time of the second another had ended.
  assert.deepEqual(counted(words("57 bash", "58 git fetch"), "56 5s node", "57 5s bash"), [["bash"], 0]);
  assert.equal(counted(words("58 git fetch"), "57 5s bash"), null, "what holds it is not known, never nothing");
});

test("B316: whatever Podman prints, a box is held as `onlyIdles` judges it and by nothing else, and the answer keeps its form", () => {
  const line = fc.oneof(
    fc.constantFrom("2 sleep infinity", "57 claude -p x", "58 bash", "?", "", "1 /run/podman-init -- sleep infinity"),
    fc.constantFrom("1 80h0m0.5s", "2 80h0m0.4s", "57 967.991654ms", "58 5s"),
    fc.string(),
  );
  fc.assert(
    fc.property(fc.array(line), fc.array(line), fc.array(line), fc.boolean(), (first, second, third, session) => {
      const list = ["PID COMMAND", ...first].join("\n");
      const [began, names] = [second, third].map((lines) => ["PID", ...lines].join("\n")) as [string, string];
      const holds = holdsFrom({ times: began, words: list, names }, session, NOW);
      boxProgramsSchema.parse({ holds });
      if (onlyIdles(list)) assert.deepEqual(holds, session ? { programs: [], more: 0, session } : null);
      else if (holds !== null) assert.ok(holds.programs.length + holds.more > 0);
    }),
    propertyOptions({ seed: 316, numRuns: 500 }),
  );
});

test("B316 B32: what runs in a box is told in time linear in Podman's lists, whatever a program's words or name hold", () => {
  const pids = (n: number) => Array.from({ length: n }, (_, i) => i + 3);
  const same = (n: number) => times(...pids(n).map((pid) => `${pid} 5s x`));
  const at = { at: [100, 1000, 4000], ceilingMs: 3000 };
  // One program's words name another a hundred times per program there is: always the same one, each in turn, or itself.
  for (const [what, named] of [
    ["one other", () => 9],
    ["each other", (i: number, n: number) => 3 + (i % n)],
    ["itself", (_: number, n: number) => n + 2],
  ] as const)
    linearOnLongList(
      `holdsFrom, a program's words that name ${what}`,
      "programs",
      at,
      (n) => ({
        words: words(
          ...pids(n).map((pid) => `${pid} x`),
          Array.from({ length: n * 100 }, (_, i) => named(i, n)).join("\n"),
        ),
        lists: same(n),
      }),
      (list) => held(list.words, list.lists, false),
    );
  // Words of white space before a line break other than the list's own.
  const sizes = { at: [2_000, 20_000, 200_000], ceilingMs: 10 };
  const spaced = (n: number) => words(`57 ${" ".repeat(n)}x\ry`);
  linearOnLongList("onlyIdles, words after white space", "characters", sizes, spaced, onlyIdles);
});

/** What holds the box `web`, whose Podman answers each of the two lists as `answers` does. */
function asking(answers: Partial<Record<"words" | "times" | "names", RunResult>>, session = false) {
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
      if (argv.includes("args")) return answers.words ?? done(words(`57 claude ${SECRET}`));
      const list = argv.includes("comm") ? "names" : "times";
      return answers[list] ?? done(times("57 10m0s claude")[list]);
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
  assert.deepEqual(w.asked, [podmanTimesArgv("web"), podmanProcessesArgv("web"), podmanProgramsArgv("web")]);
  assert.deepEqual([...podmanTimesArgv("web")], ["top", containerName("web"), "pid", "etime"]);
  assert.deepEqual([...podmanProgramsArgv("web")], ["top", containerName("web"), "pid", "comm"]);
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
    { names: refused },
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
