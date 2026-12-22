import { test } from "node:test";
import { hostProfile } from "../server/host-profile";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoxCommand, boxCommandEnv } from "../server/box-command";
import { BOX_TIMEOUT_MS, BoxSource } from "../server/box-source";
import { createPlugin } from "../server/plugin";
import { boxesRpc } from "../shared/rpc";
import { createHarness, PROCESS_START_MS, until, waitAsLongAgain, boundChecked, alive } from "./harness";
import { nodeFolder, podmanFolder } from "./box-fixtures";
import { manualClock } from "./manual-clock";
import { Lifetime } from "../server/lifetime";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";

/*
 * Invariants B3, B4, B5, B7, B8 and B23: how the daemon reads the box list from Podman. The stand-in for Podman
 * (test/fixtures/podman.mjs) is `podman` on the PATH; $XDG_RUNTIME_DIR/podman-ps says how its `ps` behaves, and it
 * notes each start in $XDG_RUNTIME_DIR/podman-runs.
 */

const PATH = `${podmanFolder()}:${nodeFolder()}`;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const runDir = () => mkdtempSync(join(tmpdir(), "av-box-"));

/** A run folder whose `podman ps` behaves as `behavior` says (test/fixtures/podman.mjs). */
function psDir(behavior: string): string {
  const dir = runDir();
  writeFileSync(join(dir, "podman-ps"), behavior);
  return dir;
}

function source(dir: string, timeoutMs?: number) {
  const logs: string[] = [];
  const command = new BoxCommand({
    daemonEnv: { PATH, XDG_RUNTIME_DIR: dir },
    profile: hostProfile({ PATH, XDG_RUNTIME_DIR: dir }),
    lifetime: new Lifetime(),
  });
  const boxes = new BoxSource({ command, log: (m) => logs.push(m), ...(timeoutMs ? { timeoutMs } : {}) });
  return { boxes, command, logs };
}

/** How many times the stand-in's `ps` started with `dir` as XDG_RUNTIME_DIR. */
function starts(dir: string): number {
  const file = join(dir, "podman-runs");
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .filter((line) => (JSON.parse(line) as { argv: string[] }).argv[0] === "ps").length;
}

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

test("B3: a Podman list that fails gives no box list, no error, and a log line without its output", async () => {
  const cases: Array<[string, string]> = [
    ["fail", "box list: exit 125"],
    ["signal", "box list: ended by SIGTERM"],
    ["hang", `box list: timeout after ${HANG_MS} ms`],
    ["big", "box list: output over 1 MiB"],
  ];
  for (const [behavior, line] of cases) {
    // A short deadline only for the program that never ends; the others keep the read's own.
    const { boxes, logs } = source(psDir(behavior), behavior === "hang" ? HANG_MS : undefined);
    const answer = await boxes.read();
    assert.deepEqual(
      { ...answer, checkedAt: "" },
      { available: false, boxes: [], skipped: 0, checkedAt: "", previewBase: DEFAULT_PREVIEW_BASE },
      behavior,
    );
    assert.deepEqual(logs, [line], behavior);
    assert.ok(!JSON.stringify(answer).includes(MARKER));
  }
});

test("B5: a program left holding the output open cannot hold up the answer, and is killed", async () => {
  const dir = psDir("grandchild");
  // The program is to start its own before the deadline: a deadline its start does not reach.
  const timeoutMs = PROCESS_START_MS;
  const { boxes, logs } = source(dir, timeoutMs);
  const started = Date.now();
  const answer = await boxes.read();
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
  const { boxes } = source(psDir("hang"), 500);
  const started = Date.now();
  const answer = await boxes.read();
  assert.equal(answer.available, false);
  assert.ok(Date.now() - started < 1000);
});

test("B23: after a normal end the program's process group is not killed; what it started there runs on", async () => {
  const dir = psDir("background");
  // The read's own deadline: the run is to end normally, however long its start takes on a loaded machine.
  const timeoutMs = BOX_TIMEOUT_MS;
  const { boxes, logs } = source(dir, timeoutMs);
  const answer = await boxes.read();
  let pid = 0;
  try {
    const [started = 0, program = 0] = readFileSync(join(dir, "background-ps.pid"), "utf8").split(" ").map(Number);
    pid = started;
    assert.deepEqual([answer.available, answer.boxes, logs], [true, [], []]);
    // Past the deadline too, so no timer of the run kills the group later: a run with the same deadline, begun after
    // it ended, must have been killed at its deadline first, and so after its.
    const later = source(psDir("hang"), timeoutMs);
    assert.equal((await later.boxes.read()).available, false);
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
  const boxes = new BoxSource({
    command: new BoxCommand({
      daemonEnv: { PATH, XDG_RUNTIME_DIR: dir },
      profile: hostProfile({ PATH, XDG_RUNTIME_DIR: dir }),
      lifetime: new Lifetime(),
    }),
    log: (m) => logs.push(m),
    now: () => clock++,
  });
  // The first read starts a run; the two asked while it runs share the one after it.
  const [a, b, c] = await Promise.all([boxes.read(), boxes.read(), boxes.read()]);
  assert.equal(starts(dir), 2);
  assert.notEqual(a, b);
  assert.equal(b, c);
  const first = boxes.read();
  await until(() => starts(dir) === 3, "the first read's run noted its start");
  const asked = clock;
  const second = boxes.read();
  const [x, y] = await Promise.all([first, second]);
  assert.equal(starts(dir), 4);
  assert.ok(Date.parse(y.checkedAt) >= asked, "the later read began after it was asked for");
  assert.ok(Date.parse(x.checkedAt) < asked);
  assert.deepEqual(logs, []);
});

test("B8: a stop ends a Podman list under way at once", async () => {
  const dir = psDir("hang");
  // The program is stopped, not meant to meet a limit: one its start does not reach.
  const { boxes, command, logs } = source(dir, 60_000);
  const reading = boxes.read();
  await until(() => starts(dir) === 1, "the read's run noted its start");
  const stopped = Date.now();
  command.stop();
  const answer = await reading;
  assert.equal(answer.available, false);
  assert.ok(Date.now() - stopped < 1000, `answered ${Date.now() - stopped} ms after the stop`);
  assert.deepEqual(logs, ["box list: stopped with the plugin"]);
});

/**
 * How long a read whose program ends at once takes now, from the read to its answer: the time a program started
 * before it has had to note its start, on a machine as busy as now. For `waitAsLongAgain`, after a step that is to
 * start no program.
 */
async function oneReadMs(): Promise<number> {
  const { boxes, logs } = source(runDir());
  const started = Date.now();
  assert.equal((await boxes.read()).available, true, logs.join(" | "));
  return Date.now() - started;
}

test("B8: after a stop, a read queued behind the run under way starts no program", async () => {
  const dir = psDir("hang");
  // The program is stopped, not meant to meet a limit: one its start does not reach.
  const { boxes, command, logs } = source(dir, 60_000);
  const first = boxes.read();
  await until(() => starts(dir) >= 1, "the first read's run noted its start");
  assert.equal(starts(dir), 1);
  const queued = boxes.read();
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
  const { boxes, command, logs } = source(dir, 60_000);
  command.stop();
  const answer = await boxes.read();
  assert.equal(answer.available, false);
  // Long enough for a program started by the read to note its start: twice a whole read, measured now.
  await waitAsLongAgain(await oneReadMs());
  assert.equal(starts(dir), 0, "a read after the stop started the program");
  assert.deepEqual(logs, ["box list: stopped with the plugin"]);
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
