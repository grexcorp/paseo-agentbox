import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BoxCommand, boxCommandEnv } from "../server/box-command";
import { BoxSource } from "../server/box-source";
import { createPlugin } from "../server/plugin";
import { boxesRpc } from "../shared/rpc";
import { createHarness } from "./harness";

/*
 * Invariants B3, B4 and B5: how the daemon runs the box command. The programs in test/fixtures/box-*
 * each show one behavior, since the arguments are fixed. They see only the allowed variables, so
 * every run passes a PATH with node's folder; XDG_RUNTIME_DIR names a folder where a fixture writes
 * what it saw.
 */

const FIXTURES = join(import.meta.dirname, "fixtures");
const fixture = (name: string) => join(FIXTURES, name);
/** Node's folder, so `#!/usr/bin/env node` finds it with the allowed PATH alone. */
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
const runDir = () => mkdtempSync(join(tmpdir(), "av-box-"));

function source(daemonEnv: NodeJS.ProcessEnv, timeoutMs?: number) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv });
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

test("B3: without the variable there is no box list, and nothing is run", async () => {
  for (const value of [undefined, ""]) {
    const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: value });
    const answer = await boxes.read();
    assert.equal(answer.available, false);
    assert.deepEqual(answer.boxes, []);
    assert.equal(answer.skipped, 0);
    assert.ok(!Number.isNaN(Date.parse(answer.checkedAt)));
    // The overview is off; that is no fault worth a log line on every look.
    assert.deepEqual(logs, []);
  }
});

test("B4: a box command's list comes back checked: valid boxes kept, the rest counted", async () => {
  const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-list.mjs"), PATH });
  const answer = await boxes.read();
  assert.deepEqual(answer.boxes, [
    { name: "web", state: "running", imageCurrent: true, preview: "https://web.example.com/", role: "frontend" },
    { name: "db", state: "exited", imageCurrent: false, preview: null, role: null },
  ]);
  assert.equal(answer.available, true);
  assert.equal(answer.skipped, 1);
  assert.deepEqual(logs, []);
});

test("B4: the box command gets exactly ls --json, no shell, the root folder and only the allowed variables", async () => {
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
  const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8"));
  assert.deepEqual(seen.argv, ["ls", "--json"]);
  assert.equal(seen.cwd, "/");
  assert.deepEqual(seen.env, { PATH, LANG: "C.UTF-8", XDG_RUNTIME_DIR: dir, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus-test" });
});

const MARKER = "BOX-OUTPUT-MARKER-5c1e";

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
    [FIXTURES, "box command: cannot start (EACCES)"],
    [fixture("box-exit.mjs"), "box command: exit 2"],
    [fixture("box-signal.mjs"), "box command: ended by SIGTERM"],
    [fixture("box-hang.mjs"), "box command: timeout after 1000 ms"],
    [fixture("box-big.mjs"), "box command: output over 1 MiB"],
    [fixture("box-not-json.mjs"), "box command: output is not valid JSON"],
    [fixture("box-object.mjs"), "box command: output is not a JSON array"],
  ];
  for (const [command, line] of cases) {
    const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: command, PATH, XDG_RUNTIME_DIR: dir }, 1000);
    const answer = await boxes.read();
    assert.deepEqual({ ...answer, checkedAt: "" }, { available: false, boxes: [], skipped: 0, checkedAt: "" }, command);
    assert.deepEqual(logs, [line], command);
    assert.ok(!JSON.stringify(answer).includes(MARKER));
  }
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("B5: a program left holding the output open cannot hold up the answer, and is killed", async () => {
  const dir = runDir();
  const timeoutMs = 1000;
  const { boxes, logs } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-grandchild.mjs"), PATH, XDG_RUNTIME_DIR: dir }, timeoutMs);
  const started = Date.now();
  const answer = await boxes.read();
  const took = Date.now() - started;
  assert.equal(answer.available, false);
  assert.deepEqual(logs, [`box command: timeout after ${timeoutMs} ms`]);
  assert.ok(took < timeoutMs + 500, `answered after ${took} ms`);
  const pid = Number(readFileSync(join(dir, "grandchild.pid"), "utf8"));
  assert.ok(pid > 0);
  // Killed with the group; its new parent reaps it a moment later.
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(alive(pid), false, `the program ${pid} still runs`);
});

test("B5: a program that never ends is killed at the deadline", async () => {
  const { boxes } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-hang.mjs"), PATH }, 500);
  const started = Date.now();
  const answer = await boxes.read();
  assert.equal(answer.available, false);
  assert.ok(Date.now() - started < 1000);
});

test("B7: box reads asked during a run share the next run, never one that began before they asked", async () => {
  const dir = runDir();
  let clock = 1_000_000;
  const logs: string[] = [];
  const boxes = new BoxSource({
    command: new BoxCommand({ daemonEnv: { AGENT_VAULT_BOX_COMMAND: fixture("box-slow.mjs"), PATH, XDG_RUNTIME_DIR: dir } }),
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
  await new Promise((r) => setTimeout(r, 100));
  const asked = clock;
  const second = boxes.read();
  const [x, y] = await Promise.all([first, second]);
  assert.equal(runs(), 4);
  assert.ok(Date.parse(y.checkedAt) >= asked, "the later read began after it was asked for");
  assert.ok(Date.parse(x.checkedAt) < asked);
  assert.deepEqual(logs, []);
});

test("B8: a stop ends a box command under way at once", async () => {
  const { boxes, command, logs } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-hang.mjs"), PATH }, 60_000);
  const started = Date.now();
  const reading = boxes.read();
  await new Promise((r) => setTimeout(r, 200));
  command.stop();
  const answer = await reading;
  assert.equal(answer.available, false);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(logs, ["box command: stopped with the plugin"]);
});

/** How many times box-hang-noted.mjs started with `dir` as XDG_RUNTIME_DIR. */
function starts(dir: string): number {
  try {
    return readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

test("B8: after a stop, a read queued behind the run under way starts no program", async () => {
  const dir = runDir();
  const { boxes, command, logs } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-hang-noted.mjs"), PATH, XDG_RUNTIME_DIR: dir }, 2000);
  const first = boxes.read();
  for (let i = 0; i < 100 && starts(dir) === 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(starts(dir), 1);
  const queued = boxes.read();
  command.stop();
  const [a, b] = await Promise.all([first, queued]);
  assert.equal(a.available, false);
  assert.equal(b.available, false);
  // Long enough for a program started by the queued read to note its start.
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(starts(dir), 1, "the queued read started the program after the stop");
  assert.deepEqual(logs, ["box command: stopped with the plugin", "box command: stopped with the plugin"]);
});

test("B8: a read after a stop starts no program", async () => {
  const dir = runDir();
  const { boxes, command, logs } = source({ AGENT_VAULT_BOX_COMMAND: fixture("box-hang-noted.mjs"), PATH, XDG_RUNTIME_DIR: dir }, 2000);
  command.stop();
  const answer = await boxes.read();
  assert.equal(answer.available, false);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(starts(dir), 0, "a read after the stop started the program");
  assert.deepEqual(logs, ["box command: stopped with the plugin"]);
});

/** The plugin without a vault (no project set), so nothing reaches out to Infisical. */
function startPlugin(daemonEnv: NodeJS.ProcessEnv) {
  const h = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "" });
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: (m) => logs.push(m),
    dataDir: join(h.dir, "data"),
    every: () => () => undefined,
  });
  return { h, stop, logs };
}

test("boxes rpc: no box list without the variable; with a box command, its checked list", async () => {
  const off = startPlugin({});
  const none = await off.h.rpc("agent-vault.boxes", {});
  assert.deepEqual({ ...boxesRpc.output.parse(none), checkedAt: "" }, { available: false, boxes: [], skipped: 0, checkedAt: "", jobs: [] });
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
  assert.ok(Date.parse(answer.checkedAt) > 0);
  await on.stop();
});

test("B8: a stop of the plugin ends a box command under way", async () => {
  const { h, stop, logs } = startPlugin({ AGENT_VAULT_BOX_COMMAND: fixture("box-hang.mjs"), PATH });
  const started = Date.now();
  const reading = h.rpc("agent-vault.boxes", {});
  await new Promise((r) => setTimeout(r, 200));
  await stop();
  const answer = await reading;
  assert.equal(answer.available, false);
  assert.ok(Date.now() - started < 2000);
  assert.ok(logs.includes("box command: stopped with the plugin"));
});
