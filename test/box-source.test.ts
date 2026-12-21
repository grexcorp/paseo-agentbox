import { test } from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BOX_LIST_ARGV,
  BoxCommand,
  boxCommandEnv,
  PROFILES_ARGV,
  type BoxCommandArgv,
  type RunLimits,
  type RunResult,
} from "../server/box-command";
import { BOX_TIMEOUT_MS, BoxSource } from "../server/box-source";
import { createPlugin } from "../server/plugin";
import { boxesRpc } from "../shared/rpc";
import { createHarness, PROCESS_START_MS, until, waitAsLongAgain, boundChecked, alive } from "./harness";
import { outside } from "../server/log-text";
import { boxFixture, unsafeLayouts, nodeFolder } from "./box-fixtures";
import { manualClock } from "./manual-clock";
import { Lifetime } from "../server/lifetime";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";

/*
 * Invariants B3, B4, B5, B7, B8, B22 and B23: how the daemon runs the box command. The programs in
 * test/fixtures/box-* each show one behavior, since the arguments are fixed (box-profiles.mjs reads
 * which one from a file). They see only the allowed variables, so
 * every run passes a PATH with node's folder; XDG_RUNTIME_DIR names a folder where a fixture writes
 * what it saw.
 */

/** A copy of a fixture in a folder with known rights, as B26's check wants it (test/box-fixtures.ts). */
const fixture = boxFixture;
/** A safe folder with node (nodeFolder), so `#!/usr/bin/env node` finds it with the allowed PATH alone. */
const PATH = `${nodeFolder()}:/usr/bin:/bin`;
const runDir = () => mkdtempSync(join(tmpdir(), "av-box-"));

function source(daemonEnv: NodeJS.ProcessEnv, timeoutMs?: number) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, lifetime: new Lifetime() });
  const boxes = new BoxSource({ command, log: (m) => logs.push(m), ...(timeoutMs ? { timeoutMs } : {}) });
  return { boxes, command, logs };
}

test("B4: the box command's environment holds only the allowed variables, and only those set", () => {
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
      // Box mode's starter gives the daemon this; the box command sets it itself (docs/setup.md, "Box mode: Podman over its socket").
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

test("B3: without the variable and without Podman on the PATH there is no box list, and nothing is run", async () => {
  for (const value of [undefined, ""]) {
    const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: value });
    const answer = await boxes.read();
    assert.equal(answer.available, false);
    assert.deepEqual(answer.boxes, []);
    assert.equal(answer.skipped, 0);
    assert.equal(answer.profiles, null);
    assert.ok(!Number.isNaN(Date.parse(answer.checkedAt)));
    // The overview is off; that is no fault worth a log line on every look.
    assert.deepEqual(logs, []);
  }
});

test("B91: a preview base applies to built-in boxes alone: a box command's loopback preview stays, at the default base", async () => {
  const { boxes } = source({
    AGENT_VAULT_BOX_COMMAND: fixture("box-loopback.mjs"),
    AGENT_VAULT_PREVIEW_BASE: "https://box.example.com",
    PATH,
  });
  const answer = await boxes.read();
  assert.equal(answer.skipped, 0);
  assert.deepEqual(
    answer.boxes.map((b) => [b.name, b.preview]),
    [["web", "http://127.0.0.1:47100/"]],
  );
  assert.equal(answer.previewBase, DEFAULT_PREVIEW_BASE);
});

test("B4: a box command's list comes back checked: valid boxes kept, the rest counted", async () => {
  const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-list.mjs"), PATH });
  const answer = await boxes.read();
  assert.deepEqual(answer.boxes, [
    {
      name: "web",
      state: "running",
      imageCurrent: true,
      preview: "https://web.example.com/",
      role: "frontend",
      profile: "lean",
      memory: "8g",
    },
    { name: "db", state: "exited", imageCurrent: false, preview: null, role: null, profile: null, memory: null },
  ]);
  assert.equal(answer.available, true);
  assert.equal(answer.skipped, 1);
  assert.deepEqual(answer.profiles, [
    { name: "lean", title: "Lean", about: "Fewer tools, faster start." },
    { name: "web", title: "Web", about: "" },
  ]);
  assert.deepEqual(logs, []);
});

test("B4: the box command gets exactly ls --json and profiles --json, no shell, the root folder and only the allowed variables", async () => {
  const dir = runDir();
  // A shell would split or expand this path; run without one, it is just a file name.
  const odd = join(dir, "a dir; echo $(id) 'q'");
  mkdirSync(odd);
  const command = join(odd, "box command*");
  copyFileSync(fixture("box-echo.mjs"), command);
  const { boxes, logs } = source({
    AGENT_VAULT_BOX_COMMAND: command,
    PATH,
    LANG: "C.UTF-8",
    XDG_RUNTIME_DIR: dir,
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus-test",
    INFISICAL_TOKEN: "token-value",
    MY_SECRET: "secret-value",
    API_KEY: "key-value",
    HTTPS_PROXY: "http://proxy.example.com:3128",
    HOME: dir,
  });
  const answer = await boxes.read();
  assert.deepEqual(logs, []);
  assert.equal(answer.available, true);
  assert.deepEqual(answer.profiles, []);
  for (const argv of [
    ["ls", "--json"],
    ["profiles", "--json"],
  ]) {
    const seen = JSON.parse(readFileSync(join(dir, `seen-${argv[0]}.json`), "utf8"));
    assert.deepEqual(seen.argv, argv);
    assert.equal(seen.cwd, "/");
    assert.deepEqual(seen.env, {
      PATH,
      LANG: "C.UTF-8",
      XDG_RUNTIME_DIR: dir,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus-test",
    });
  }
  assert.deepEqual(PROFILES_ARGV, ["profiles", "--json"]);
  assert.ok(Object.isFrozen(PROFILES_ARGV));
});

const MARKER = "BOX-OUTPUT-MARKER-5c1e";

/**
 * A short deadline, for a run meant to meet it: only a program that never ends gets it. A program's start on a loaded
 * machine can take longer, so a run not meant to meet a deadline keeps the read's own, `BOX_TIMEOUT_MS`.
 */
const HANG_MS = 1000;

test("B3: a box command that fails gives no box list, no error, and a log line without its output", async () => {
  const dir = runDir();
  const notExecutable = join(dir, "not-executable.mjs");
  copyFileSync(fixture("box-list.mjs"), notExecutable);
  chmodSync(notExecutable, 0o644);
  const cases: Array<[string, string]> = [
    ["test/fixtures/box-list.mjs", "box command: AGENT_VAULT_BOX_COMMAND is not an absolute path"],
    ["box-list.mjs", "box command: AGENT_VAULT_BOX_COMMAND is not an absolute path"],
    [join(dir, "missing"), "box command: cannot start (ENOENT)"],
    [notExecutable, "box command: cannot start (EACCES)"],
    [dir, `box command: ${dir} is not a regular file`],
    [fixture("box-exit.mjs"), "box command: exit 2"],
    [fixture("box-signal.mjs"), "box command: ended by SIGTERM"],
    [fixture("box-hang.mjs"), `box command: timeout after ${HANG_MS} ms`],
    [fixture("box-big.mjs"), "box command: output over 1 MiB"],
    [fixture("box-not-json.mjs"), "box command: output is not valid JSON"],
    [fixture("box-object.mjs"), "box command: output is not a JSON array"],
  ];
  for (const [command, line] of cases) {
    // A short deadline only for the program that never ends; the others keep the read's own.
    const timeoutMs = command === fixture("box-hang.mjs") ? HANG_MS : undefined;
    const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: command, PATH, XDG_RUNTIME_DIR: dir }, timeoutMs);
    const answer = await boxes.read();
    // The profiles run fails alike; without a box list it is not looked at, and not logged.
    assert.deepEqual(
      { ...answer, checkedAt: "" },
      { available: false, boxes: [], skipped: 0, profiles: null, checkedAt: "", previewBase: DEFAULT_PREVIEW_BASE },
      command,
    );
    assert.deepEqual(logs, [line], command);
    assert.ok(!JSON.stringify(answer).includes(MARKER));
  }
});

test("B26: a box command whose file or folder is unsafe gives no box list, starts nothing, and logs its path and why once; once repaired the next read lists", async () => {
  for (const layout of unsafeLayouts("box-echo.mjs")) {
    const dir = runDir();
    const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: layout.program, PATH, XDG_RUNTIME_DIR: dir });
    const answer = await boxes.read();
    assert.deepEqual(
      { ...answer, checkedAt: "" },
      { available: false, boxes: [], skipped: 0, profiles: null, checkedAt: "", previewBase: DEFAULT_PREVIEW_BASE },
      layout.what,
    );
    // One line for the read, though its list run and its profiles run were both refused.
    assert.deepEqual(logs, [`box command: ${layout.refusal}`], layout.what);
    // box-echo.mjs notes each start in `dir`: nothing started, so nothing it printed can be anywhere.
    assert.deepEqual(readdirSync(dir), [], layout.what);
    // Nothing of the path or the reason in the answer.
    assert.ok(!JSON.stringify(answer).includes(layout.program), layout.what);
    layout.repair();
    const repaired = await boxes.read();
    assert.equal(repaired.available, true, `${layout.what}: repaired`);
    assert.deepEqual(repaired.boxes, [], `${layout.what}: repaired`);
    assert.ok(existsSync(join(dir, "seen-ls.json")), `${layout.what}: repaired, it started`);
    assert.deepEqual(logs, [`box command: ${layout.refusal}`], `${layout.what}: repaired, no new line`);
  }
});

test("B5: a program left holding the output open cannot hold up the answer, and is killed", async () => {
  const dir = runDir();
  // The program is to start its own before the deadline: a deadline its start does not reach.
  const timeoutMs = PROCESS_START_MS;
  const { boxes, logs } = source(
    { AGENT_VAULT_BOX_COMMAND: fixture("box-grandchild.mjs"), PATH, XDG_RUNTIME_DIR: dir },
    timeoutMs,
  );
  const started = Date.now();
  const answer = await boxes.read();
  const took = Date.now() - started;
  assert.equal(answer.available, false);
  assert.deepEqual(logs, [`box command: timeout after ${timeoutMs} ms`]);
  assert.ok(took < timeoutMs + 500, `answered after ${took} ms`);
  // Both runs, ls and profiles, started one; each is killed with its group, and its new parent reaps it a moment later.
  for (const run of ["ls", "profiles"]) {
    const pid = Number(readFileSync(join(dir, `grandchild-${run}.pid`), "utf8"));
    assert.ok(pid > 0);
    await until(() => !alive(pid), `the program ${pid} of ${run} is killed`);
  }
});

test("B5: a program that never ends is killed at the deadline", async () => {
  const { boxes } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-hang.mjs"), PATH }, 500);
  const started = Date.now();
  const answer = await boxes.read();
  assert.equal(answer.available, false);
  assert.ok(Date.now() - started < 1000);
});

test("B23: after a normal end the program's process group is not killed; what it started there runs on", async () => {
  const dir = runDir();
  // The read's own deadline: the runs are to end normally, however long their start takes on a loaded machine.
  const timeoutMs = BOX_TIMEOUT_MS;
  const { boxes, logs } = source(
    { AGENT_VAULT_BOX_COMMAND: fixture("box-background.mjs"), PATH, XDG_RUNTIME_DIR: dir },
    timeoutMs,
  );
  const answer = await boxes.read();
  const started: { pid: number; program: number }[] = [];
  try {
    // Each run, ls and profiles, started one program and ended with exit 0.
    for (const run of ["ls", "profiles"]) {
      const [pid = 0, program = 0] = readFileSync(join(dir, `background-${run}.pid`), "utf8")
        .split(" ")
        .map(Number);
      started.push({ pid, program });
    }
    assert.deepEqual([answer.available, answer.boxes, answer.profiles, logs], [true, [], [], []]);
    // Past the deadline too, so no timer of the runs kills the group later: a run with the same deadline,
    // begun after both ended, must have been killed at its deadline first, and so after theirs.
    const later = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-hang.mjs"), PATH }, timeoutMs);
    assert.equal((await later.boxes.read()).available, false);
    assert.deepEqual(later.logs, [`box command: timeout after ${timeoutMs} ms`]);
    for (const { pid, program } of started) {
      assert.ok(pid > 0 && program > 0, `pid file holds ${pid} ${program}`);
      const group = Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim());
      assert.equal(group, program, `the program ${pid} is in the process group of the box command ${program}`);
      assert.ok(alive(pid), `the program ${pid} the box command left running was killed`);
    }
  } finally {
    // Only a real pid: 0 or a negative one would kill a whole process group, the test runner's among them.
    for (const { pid } of started.filter(({ pid }) => Number.isInteger(pid) && pid > 0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    }
  }
});

test("B7: box reads asked during a run share the next run, never one that began before they asked", async () => {
  const dir = runDir();
  let clock = 1_000_000;
  const logs: string[] = [];
  const boxes = new BoxSource({
    command: new BoxCommand({
      daemonEnv: { AGENT_VAULT_BOX_COMMAND: fixture("box-slow.mjs"), PATH, XDG_RUNTIME_DIR: dir },
      lifetime: new Lifetime(),
    }),
    log: (m) => logs.push(m),
    now: () => clock++,
  });
  const runs = () => readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean).length;
  // The first read starts a run; the two asked while it runs share the one after it.
  const [a, b, c] = await Promise.all([boxes.read(), boxes.read(), boxes.read()]);
  assert.equal(runs(), 2);
  assert.notEqual(a, b);
  assert.equal(b, c);
  const first = boxes.read();
  await until(() => runs() === 3, "the first read's ls run noted its start");
  const asked = clock;
  const second = boxes.read();
  const [x, y] = await Promise.all([first, second]);
  assert.equal(runs(), 4);
  assert.ok(Date.parse(y.checkedAt) >= asked, "the later read began after it was asked for");
  assert.ok(Date.parse(x.checkedAt) < asked);
  assert.deepEqual(logs, []);
});

test("B8: a stop ends a box command under way at once", async () => {
  const dir = runDir();
  // The programs are stopped, not meant to meet a limit: one their start does not reach.
  const { boxes, command, logs } = source(
    { AGENT_VAULT_BOX_COMMAND: fixture("box-hang-noted.mjs"), PATH, XDG_RUNTIME_DIR: dir },
    60_000,
  );
  const reading = boxes.read();
  // Each read starts two runs: ls and profiles.
  await until(() => starts(dir) === 2, "both runs of the read noted their start");
  const stopped = Date.now();
  command.stop();
  const answer = await reading;
  assert.equal(answer.available, false);
  assert.ok(Date.now() - stopped < 1000, `answered ${Date.now() - stopped} ms after the stop`);
  assert.deepEqual(logs, ["box command: stopped with the plugin"]);
});

/** How many times box-hang-noted.mjs started with `dir` as XDG_RUNTIME_DIR (ls and profiles alike). */
function starts(dir: string): number {
  try {
    return readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

/**
 * How long a read whose two programs end at once takes now, from the read to its answer: the time a program started
 * before it has had to note its start, on a machine as busy as now. For `waitAsLongAgain`, after a step that is to
 * start no program.
 */
async function oneReadMs(): Promise<number> {
  const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-list.mjs"), PATH });
  const started = Date.now();
  assert.equal((await boxes.read()).available, true, logs.join(" | "));
  return Date.now() - started;
}

test("B8: after a stop, a read queued behind the run under way starts no program", async () => {
  const dir = runDir();
  // The programs are stopped, not meant to meet a limit: one their start does not reach.
  const { boxes, command, logs } = source(
    { AGENT_VAULT_BOX_COMMAND: fixture("box-hang-noted.mjs"), PATH, XDG_RUNTIME_DIR: dir },
    60_000,
  );
  const first = boxes.read();
  // Each read starts two runs: ls and profiles.
  await until(() => starts(dir) >= 2, "both runs of the first read noted their start");
  assert.equal(starts(dir), 2);
  const queued = boxes.read();
  command.stop();
  const [a, b] = await Promise.all([first, queued]);
  assert.equal(a.available, false);
  assert.equal(b.available, false);
  // Long enough for a program started by the queued read to note its start: twice a whole read, measured now.
  await waitAsLongAgain(await oneReadMs());
  assert.equal(starts(dir), 2, "the queued read started the program after the stop");
  assert.deepEqual(logs, ["box command: stopped with the plugin", "box command: stopped with the plugin"]);
});

test("B8: a read after a stop starts no program", async () => {
  const dir = runDir();
  const { boxes, command, logs } = source(
    { AGENT_VAULT_BOX_COMMAND: fixture("box-hang-noted.mjs"), PATH, XDG_RUNTIME_DIR: dir },
    60_000,
  );
  command.stop();
  const answer = await boxes.read();
  assert.equal(answer.available, false);
  // Long enough for a program started by the read to note its start: twice a whole read, measured now.
  await waitAsLongAgain(await oneReadMs());
  assert.equal(starts(dir), 0, "a read after the stop started the program");
  assert.deepEqual(logs, ["box command: stopped with the plugin"]);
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

test("boxes rpc: no box list without the variable and without Podman; with a box command, its checked list", async () => {
  const off = startPlugin({});
  const none = await off.h.rpc("agent-vault.boxes", {});
  assert.deepEqual(
    { ...boxesRpc.output.parse(none), checkedAt: "" },
    {
      available: false,
      boxes: [],
      skipped: 0,
      profiles: null,
      checkedAt: "",
      jobs: [],
      starter: null,
      image: null,
      attachmentsOld: [],
      previewBase: DEFAULT_PREVIEW_BASE,
    },
  );
  assert.ok(!off.logs.some((m) => m.startsWith("box command")));
  await off.stop();

  const on = startPlugin({ AGENT_VAULT_BOX_COMMAND: fixture("box-list.mjs"), PATH });
  const answer = boxesRpc.output.parse(await on.h.rpc("agent-vault.boxes", {}));
  assert.equal(answer.available, true);
  assert.deepEqual(
    answer.boxes.map((b) => b.name),
    ["web", "db"],
  );
  assert.equal(answer.skipped, 1);
  assert.deepEqual(
    answer.profiles?.map((p) => p.name),
    ["lean", "web"],
  );
  assert.ok(Date.parse(answer.checkedAt) > 0);
  await on.stop();
});

test("B8: a stop of the plugin ends a box command under way", async () => {
  const dir = runDir();
  const { h, stop, logs } = startPlugin({
    AGENT_VAULT_BOX_COMMAND: fixture("box-hang-noted.mjs"),
    PATH,
    XDG_RUNTIME_DIR: dir,
  });
  const reading = h.rpc("agent-vault.boxes", {});
  await until(() => starts(dir) === 2, "both runs of the read noted their start");
  const stopped = Date.now();
  await stop();
  const answer = await reading;
  assert.equal(answer.available, false);
  assert.ok(Date.now() - stopped < 2000, `answered ${Date.now() - stopped} ms after the stop began`);
  assert.ok(logs.includes("box command: stopped with the plugin"));
});

// ---- The profiles (`profiles --json`), read with each box list ---------------------------------

const PROFILES = fixture("box-profiles.mjs");
const ONE_BOX = [
  { name: "web", state: "running", imageCurrent: true, preview: null, role: null, profile: "lean", memory: "4g" },
];

/** A source over box-profiles.mjs, whose `profiles --json` behaves by `mode`. */
function withProfiles(mode: string | null, timeoutMs?: number) {
  const dir = runDir();
  if (mode !== null) writeFileSync(join(dir, "profiles-mode"), mode);
  return { dir, ...source({ AGENT_VAULT_BOX_COMMAND: PROFILES, PATH, XDG_RUNTIME_DIR: dir }, timeoutMs) };
}

test("B22: each read runs ls --json and profiles --json at the same time; the profiles come back checked", async () => {
  const { dir, boxes, logs } = withProfiles("slow");
  const answer = await boxes.read();
  assert.deepEqual(answer.boxes, ONE_BOX);
  assert.deepEqual(answer.profiles, [
    { name: "lean", title: "Lean", about: "Fewer tools, faster start." },
    { name: "web", title: "Web", about: "For web projects." },
  ]);
  assert.deepEqual(logs, []);
  assert.ok(!JSON.stringify(answer).includes(MARKER));
  // Each answers after 400 ms; run one after the other, one would start after the other ended.
  const times = readFileSync(join(dir, "times"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const at = (command: string, event: string) =>
    times.find((t) => t.command === command && t.event === event)?.at as number;
  assert.ok(
    at("profiles", "start") < at("ls", "end") && at("ls", "start") < at("profiles", "end"),
    JSON.stringify(times),
  );
});

test("B22: a profiles run that fails gives no profiles, the box list still, and one log line without its output", async () => {
  const cases: Array<[string, string]> = [
    ["exit-two", "box command: profiles: exit 2"],
    ["signal", "box command: profiles: ended by SIGTERM"],
    ["hang", `box command: profiles: timeout after ${BOX_TIMEOUT_MS} ms`],
    ["big", "box command: profiles: output over 1 MiB"],
    ["not-json", "box command: profiles: output is not valid JSON"],
    ["object", "box command: profiles: output is not a JSON array"],
    ["over", "box command: profiles: output has more than 50 entries"],
  ];
  for (const [mode, line] of cases) {
    // The read's own deadline, also for the profiles run that never ends: the box list's run beside it is to answer.
    const { boxes, logs } = withProfiles(mode);
    const answer = await boxes.read();
    assert.equal(answer.available, true, mode);
    assert.deepEqual(answer.boxes, ONE_BOX, mode);
    assert.equal(answer.profiles, null, mode);
    assert.deepEqual(logs, [line], mode);
    assert.ok(!JSON.stringify(answer).includes(MARKER), mode);
  }
});

test("B22: a profiles run that cannot start gives no profiles and one log line; the box list stays", async () => {
  /** The real runner, except that the profiles run cannot start. */
  class NoProfiles extends BoxCommand {
    override run(argv: BoxCommandArgv, limits: RunLimits): Promise<RunResult> {
      if (argv === PROFILES_ARGV)
        return Promise.resolve({ ok: false, kind: "cannotStart", reason: outside("cannot start (ENOENT)") });
      return super.run(argv, limits);
    }
  }
  const logs: string[] = [];
  const dir = runDir();
  const boxes = new BoxSource({
    command: new NoProfiles({
      daemonEnv: { AGENT_VAULT_BOX_COMMAND: PROFILES, PATH, XDG_RUNTIME_DIR: dir },
      lifetime: new Lifetime(),
    }),
    log: (m) => logs.push(m),
  });
  const answer = await boxes.read();
  assert.deepEqual([answer.available, answer.boxes, answer.profiles], [true, ONE_BOX, null]);
  assert.deepEqual(logs, ["box command: profiles: cannot start (ENOENT)"]);
});

test("B22: a profiles run that fails the same way on every read logs once; another reason, or a failure after working again, logs again", async () => {
  const { dir, boxes, logs } = withProfiles("exit-two");
  const readAs = async (mode: string) => {
    writeFileSync(join(dir, "profiles-mode"), mode);
    const answer = await boxes.read();
    assert.deepEqual([answer.available, answer.boxes], [true, ONE_BOX], mode);
    return answer.profiles;
  };
  for (let i = 0; i < 3; i++) assert.equal(await readAs("exit-two"), null);
  assert.deepEqual(logs, ["box command: profiles: exit 2"]);
  for (let i = 0; i < 2; i++) assert.equal(await readAs("not-json"), null);
  assert.deepEqual(logs, ["box command: profiles: exit 2", "box command: profiles: output is not valid JSON"]);
  assert.equal((await readAs(""))?.length, 2);
  assert.equal(await readAs("not-json"), null);
  assert.deepEqual(logs, [
    "box command: profiles: exit 2",
    "box command: profiles: output is not valid JSON",
    "box command: profiles: output is not valid JSON",
  ]);
});

test("B8: a stop ends a profiles run under way at once, with what it started", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "profiles-mode"), "grandchild");
  /** The runs whose end the runner has handed back. */
  const ended = new Set<BoxCommandArgv>();
  /** The real runner, noting each run whose end it hands back. */
  class Noting extends BoxCommand {
    override async run(argv: BoxCommandArgv, limits: RunLimits): Promise<RunResult> {
      const result = await super.run(argv, limits);
      ended.add(argv);
      return result;
    }
  }
  const logs: string[] = [];
  // The profiles run is stopped, not meant to meet a limit: one its start does not reach.
  const command = new Noting({
    daemonEnv: { AGENT_VAULT_BOX_COMMAND: PROFILES, PATH, XDG_RUNTIME_DIR: dir },
    lifetime: new Lifetime(),
  });
  const boxes = new BoxSource({ command, log: (m) => logs.push(m), timeoutMs: 60_000 });
  const reading = boxes.read();
  const pidFile = join(dir, "grandchild-profiles.pid");
  const pidIn = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
  await until(() => pidIn() > 0, "the profiles run started its program");
  // The daemon has seen the ls run end, so the stop finds only the profiles run under way.
  await until(() => ended.has(BOX_LIST_ARGV), "the runner handed back the ls run's end");
  const pid = pidIn();
  assert.ok(alive(pid));
  const stopped = Date.now();
  command.stop();
  const answer = await reading;
  assert.ok(Date.now() - stopped < 1000, `answered ${Date.now() - stopped} ms after the stop`);
  assert.deepEqual([answer.available, answer.profiles], [true, null]);
  assert.deepEqual(logs, ["box command: profiles: stopped with the plugin"]);
  await until(() => !alive(pid), `the program ${pid} the profiles run started is killed`);
});
