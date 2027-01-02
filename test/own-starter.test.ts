import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  containerName,
  MORE_PREVIEW_PORTS_LABEL,
  podmanOpenChatsArgv,
  PREVIEW_PORT_LABEL,
} from "../server/podman-boxes";
import { BUILT_IN_NEW_TIMEOUT_MS } from "../server/box-actions";
import {
  CREATE_IMAGE_FAILED,
  CREATE_NOT_ALLOWED,
  CREATE_MISSING,
  createPortTaken,
  CREATE_PASTA_TOO_OLD,
  NO_NETWORK_FILE,
  CREATING_FILE,
  creationMark,
} from "../server/box-lock";
import { holderOf, holds } from "../server/lock-reader.mjs";
import { LOCK_READER_SOURCE } from "../server/lock-reader-source";
import { NET_GUARD_READER_SOURCE } from "../server/net-guard-reader-source";
import { NET_GUARD_PATHS, netGuardRuns } from "../server/net-guard-reader.mjs";
import {
  AGENT_START_MS,
  CREATE_WAIT_MS,
  HOST_GUARD_FILE,
  NEUTRAL_START_FILE,
  neutralStartScript,
  OWN_STARTER_SENTENCES,
  OWN_STARTER_SOURCE,
  ownStarterWrap,
  SWAP_WAIT_MS,
  TICKET_ENV,
  wrapEnvNames,
} from "../server/own-starter";
import { START_ENV, startEnvRow } from "../server/start-env.mjs";
import { START_ENV_SOURCE } from "../server/start-env-source";
import {
  forwardService,
  SERVICE_CONNECTIONS_MAX,
  SERVICE_PORTS,
  servicePort,
  serviceRelayInBox,
} from "../server/service-forward.mjs";
import { SERVICE_FORWARD_SOURCE } from "../server/service-forward-source";
import { BADGE_VARIABLE } from "../server/switchboard/keys";
import { MORE_PREVIEW_PORTS, OLDER_PREVIEW_PORTS, RECORD_FILE } from "../shared/box-record";
import { PREVIEW_PORTS } from "../shared/boxes";
import { ACCOUNT_ENV } from "../shared/claude-settings";
import { defaultDataDir } from "../server/data-dir";
import { nodeFolder, notes, SCOPE_OPTIONS, systemdRunFolder, systemdRuns } from "./box-fixtures";
import { netGuardFixture, portFree, freeServicePort, until, waitAsLongAgain } from "./harness";
import { BUILD_IMAGE_FIRST } from "../shared/setup-checklist";
import { tempDir } from "./temp-dir";

const ROOT = join(import.meta.dirname, "..");

/*
 * Seam 2 of S5 10a: the own starter as a program, run with the daemon's Node against a stand-in for Podman
 * (test/fixtures/podman-exec.mjs) that runs the box's commands on this machine. What is checked: the fixed options of
 * Podman, the variables by name and never by value, `-t` only with a terminal, the shared lock against a box job, the
 * closed start of a box that does not start, and the end of the session in the box on a signal and on a lost parent.
 */

const SECRET = "secret-value-5c1f";

/** This test's process as a lock file names it (`holderOf`): it stands for the daemon's job or creation. */
const ME = holderOf(process.pid)!;
/** A live process whose pid a file names, with another start time: the pid of a process killed hard, used again. */
const REUSED = `${process.pid} 1`;

interface Box {
  dir: string;
  podman: string;
  script: string;
  state: string;
  work: string;
  env: NodeJS.ProcessEnv;
  runs: () => Array<{ argv: string[]; env: Record<string, string> }>;
}

/** A fresh folder with the starter written as the plugin writes it, the stand-in Podman and a box state folder. */
function box(): Box {
  const dir = tempDir("av-own-starter-");
  const podman = join(dir, "podman");
  copyFileSync(join(import.meta.dirname, "fixtures", "podman-exec.mjs"), podman);
  chmodSync(podman, 0o755);
  const script = join(dir, "own-starter.mjs");
  writeFileSync(script, OWN_STARTER_SOURCE);
  const state = join(dir, "data", "boxes", "shop");
  const work = join(dir, "project");
  mkdirSync(work);
  const runsFile = join(dir, "podman-runs");
  return {
    dir,
    podman,
    script,
    state,
    work,
    env: {
      PATH: `${nodeFolder()}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: dir,
      AGENT_VAULT_PROXY: SECRET,
      HOME: "/home/daemon",
      PASEO_HOME: "/home/daemon/.paseo",
    },
    runs: () => notes(runsFile),
  };
}

/** The starter's arguments for `b`, as the plugin makes them, then `command`. */
function argv(
  b: Box,
  command: string[],
  over: {
    env?: string[];
    transcripts?: string | null;
    containerHost?: boolean;
    netGuard?: { running: string; rules: string; uidMap: string };
    startThrough?: string[];
    servicePort?: number;
    ask?: string;
  } = {},
): string[] {
  const wrap = ownStarterWrap({
    node: process.execPath,
    script: b.script,
    podman: b.podman,
    startThrough: over.startThrough ?? [],
    box: "shop",
    state: b.state,
    workdir: b.work,
    env: over.env ?? ["AGENT_VAULT_PROXY"],
    transcripts: over.transcripts ?? null,
    containerHost: over.containerHost ?? false,
    ...(over.netGuard ? { netGuard: over.netGuard } : {}),
    ...(over.servicePort === undefined ? {} : { servicePort: over.servicePort }),
    ...(over.ask === undefined ? {} : { ask: over.ask }),
  });
  return [...wrap.slice(1), ...command];
}

function run(b: Box, args: string[]): { status: number | null; stderr: string } {
  const out = spawnSync(process.execPath, args, { env: b.env, encoding: "utf8", timeout: 20_000, stdio: "pipe" });
  return { status: out.status, stderr: out.stderr };
}

const sessions = (b: Box) => (existsSync(join(b.state, "sessions")) ? readdirSync(join(b.state, "sessions")) : []);

const ended = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode);
    else child.on("exit", (code) => resolve(code));
  });

test("OS1: the session runs in the box with Podman's fixed options, in the working folder, the variables by name only, and ends with the command's code", () => {
  const b = box();
  const marker = join(b.dir, "ran");
  const out = run(b, argv(b, ["sh", "-c", `pwd > ${marker}; printf %s "$AGENT_VAULT_PROXY" >> ${marker}; exit 7`]));
  assert.equal(out.status, 7, out.stderr);
  assert.equal(readFileSync(marker, "utf8"), `${b.work}\n${SECRET}`);
  const runs = b.runs();
  assert.deepEqual(runs[0]!.argv, ["start", containerName("shop")]);
  const exec = runs[1]!.argv;
  assert.deepEqual(exec.slice(0, 5), [
    "exec",
    "-i",
    "--user=1000:1000",
    `--workdir=${b.work}`,
    "--env=AGENT_VAULT_PROXY",
  ]);
  assert.equal(exec[5], containerName("shop"));
  assert.ok(!exec.includes("-t"), "no terminal without one");
  for (const { argv: a, env } of runs) {
    assert.ok(!a.some((arg) => arg.includes(SECRET)), `no value in an argument: ${a.join(" ")}`);
    // Podman gets the allowed variables and the named ones, never the daemon's own.
    assert.equal(env.HOME, undefined);
    assert.equal(env.PASEO_HOME, undefined);
  }
  assert.equal(runs[1]!.env.AGENT_VAULT_PROXY, SECRET, "Podman takes the named value from its environment");
  assert.equal(runs[0]!.env.AGENT_VAULT_PROXY, undefined, "`start` gets no session variable");
  assert.deepEqual(sessions(b), [], "the session file is gone after the end");
});

test("OS1: in box mode Podman gets the socket, the daemon's HOME, where rootless Podman finds its configuration, and its TMPDIR, and no other of the daemon's own", () => {
  const b = box();
  const socket = `unix://${join(b.dir, "podman.sock")}`;
  const out = spawnSync(process.execPath, argv(b, ["true"], { containerHost: true, netGuard: netGuardFixture(true) }), {
    env: { ...b.env, CONTAINER_HOST: socket, TMPDIR: b.dir },
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(out.status, 0, out.stderr);
  const runs = b.runs();
  assert.ok(runs.length >= 2);
  for (const { env } of runs) {
    assert.equal(env.CONTAINER_HOST, socket);
    assert.equal(env.HOME, b.env.HOME);
    assert.equal(env.TMPDIR, b.dir);
    assert.equal(env.PASEO_HOME, undefined);
  }
});

test("OS1: with a terminal as its input the session gets `-t`", { skip: !existsSync("/usr/bin/script") }, () => {
  const b = box();
  const line = [process.execPath, ...argv(b, ["true"])].map((a) => `'${a}'`).join(" ");
  const out = spawnSync("/usr/bin/script", ["-qec", line, "/dev/null"], {
    env: b.env,
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(out.status, 0, out.stdout);
  const exec = b.runs().find((r) => r.argv[0] === "exec")!.argv;
  assert.deepEqual(exec.slice(0, 3), ["exec", "-i", "-t"]);
});

test("OS2: a job of a live process on the box refuses the start: the one sentence, no session, no Podman", () => {
  const b = box();
  mkdirSync(b.state, { recursive: true });
  writeFileSync(join(b.state, "job"), ME);
  const out = run(b, argv(b, ["true"]));
  assert.equal(out.status, 1);
  assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.busy}\n`);
  assert.deepEqual(b.runs(), []);
  assert.deepEqual(sessions(b), []);
});

test("OS2: a job file left by a process that is gone, or whose pid a live process of another start time has now, does not refuse the start", () => {
  const b = box();
  mkdirSync(b.state, { recursive: true });
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  for (const content of [`${gone.stdout} 1`, REUSED, String(process.pid)]) {
    writeFileSync(join(b.state, "job"), content);
    assert.equal(run(b, argv(b, ["true"])).status, 0, content);
  }
});

test("OS2: while Set Up Again swaps the box a start says so once and waits with its session file there, runs nothing meanwhile, and goes in once the job file is gone", async () => {
  const b = box();
  mkdirSync(b.state, { recursive: true });
  writeFileSync(join(b.state, "job"), `${ME} swap`);
  const s = background(b, argv(b, ["true"]));
  const said = `Agentbox: ${OWN_STARTER_SENTENCES.swapping}\n`;
  await until(() => s.stderr() === said, "it says that it waits");
  assert.deepEqual(b.runs(), [], "no Podman while the box is swapped");
  assert.equal(sessions(b).length, 1, "it holds the box shared while it waits");
  const [mine] = sessions(b);
  writeFileSync(join(b.dir, "podman-exec-hold"), "");
  rmSync(join(b.state, "job"));
  await until(() => b.runs().some(({ argv: a }) => a[0] === "exec"), "it goes in");
  assert.deepEqual(sessions(b), [mine], "its session file stands while it runs");
  rmSync(join(b.dir, "podman-exec-hold"));
  assert.equal(await ended(s.child), 0, s.stderr());
  assert.equal(b.runs()[0]!.argv[0], "start");
  assert.equal(s.stderr(), said, "said once");
  assert.deepEqual(sessions(b), []);
});

test("OS2: a start whose session file a Delete with its data takes away before it reads the job file never goes in without one", async () => {
  const b = box();
  mkdirSync(b.state, { recursive: true });
  writeFileSync(join(b.dir, "podman-exec-hold"), "");
  // A pipe in place of the job file: the starter stands between its two steps until the other end closes.
  const job = join(b.state, "job");
  spawnSync("mkfifo", [job]);
  const s = background(b, argv(b, ["true"]));
  await until(() => sessions(b).length === 1, "its session file is there");
  const mine = sessions(b);
  // The end of *Delete* (`drop` in server/built-in-boxes.ts), and a box of that name made right after it.
  const end = openSync(job, "r+");
  rmSync(join(b.state, "sessions"), { recursive: true });
  rmSync(job);
  closeSync(end);
  await until(() => b.runs().some(({ argv: a }) => a[0] === "exec"), "it goes in");
  assert.deepEqual(sessions(b), mine, "with its session file there");
  rmSync(join(b.dir, "podman-exec-hold"));
  assert.equal(await ended(s.child), 0, s.stderr());
  assert.deepEqual(sessions(b), []);
});

test("OS2: a start that waits for a swap goes on by the box's mark when the daemon ends midway, and is refused for another job and past its limit", async () => {
  const swapping = `Agentbox: ${OWN_STARTER_SENTENCES.swapping}\n`;
  const waiting = async (b: Box) => {
    mkdirSync(b.state, { recursive: true });
    writeFileSync(join(b.state, "job"), `${ME} swap`);
    const s = background(b, argv(b, ["true"]));
    await until(() => s.stderr() === swapping, "it waits");
    return s;
  };
  for (const [then, sentence] of [
    // The mark of the swap names the same daemon: the box is no longer one to start.
    [(b: Box) => writeFileSync(join(b.state, CREATING_FILE), REUSED), OWN_STARTER_SENTENCES.created],
    [() => undefined, OWN_STARTER_SENTENCES.busy],
  ] as const) {
    const b = box();
    const s = await waiting(b);
    then(b);
    writeFileSync(join(b.state, "job"), sentence === OWN_STARTER_SENTENCES.busy ? ME : `${REUSED} swap`);
    assert.equal(await ended(s.child), 1);
    assert.equal(s.stderr(), `${swapping}Agentbox: ${sentence}\n`);
    assert.deepEqual(b.runs(), []);
    assert.deepEqual(sessions(b), []);
  }
  assert.equal(SWAP_WAIT_MS, 120_000);
  assert.match(OWN_STARTER_SENTENCES.swapping, new RegExp(` ${SWAP_WAIT_MS / 60_000} minutes at most`));
  const b = box();
  const limit = `const SWAP_WAIT_MS = ${SWAP_WAIT_MS};`;
  assert.ok(OWN_STARTER_SOURCE.includes(limit));
  writeFileSync(b.script, OWN_STARTER_SOURCE.replace(limit, "const SWAP_WAIT_MS = 300;"));
  const s = await waiting(b);
  assert.equal(await ended(s.child), 1);
  assert.equal(s.stderr(), `${swapping}Agentbox: ${OWN_STARTER_SENTENCES.busy}\n`);
  assert.deepEqual(b.runs(), []);
});

test("OS2: a box whose record names a worktrees folder in its project folder is not started, also when a swap waited for brings the record back", async () => {
  const b = box();
  mkdirSync(b.state, { recursive: true });
  const record = (worktrees: string | null) =>
    writeFileSync(join(b.state, RECORD_FILE), JSON.stringify({ port: 47100, project: b.work, worktrees }));
  // As the wrap of a chat opened before the update runs it: without the plugin's own look.
  record(join(b.work, "trees", "abcd1234"));
  const out = run(b, argv(b, ["true"]));
  assert.deepEqual([out.status, out.stderr], [1, `Agentbox: ${OWN_STARTER_SENTENCES.worktreesInProject}\n`]);
  // Set Up Again wrote the new box's record, then the new box failed.
  record(null);
  writeFileSync(join(b.state, "job"), `${ME} swap`);
  const s = background(b, argv(b, ["true"]));
  await until(() => s.stderr() !== "", "it waits");
  record(join(b.work, "trees", "abcd1234"));
  rmSync(join(b.state, "job"));
  assert.equal(await ended(s.child), 1);
  assert.equal(
    s.stderr(),
    ["swapping", "worktreesInProject"].map((key) => `Agentbox: ${OWN_STARTER_SENTENCES[key as "swapping"]}\n`).join(""),
  );
  assert.deepEqual([b.runs(), sessions(b)], [[], []]);
  // Beside the project folder, also in one whose name goes on, and with no mount or no record that can be read.
  for (const worktrees of [`${b.work}-trees/abcd1234`, null]) {
    record(worktrees);
    assert.equal(run(b, argv(b, ["true"])).status, 0, String(worktrees));
  }
  writeFileSync(join(b.state, RECORD_FILE), "null");
  assert.equal(run(b, argv(b, ["true"])).status, 0);
});

/** What an agent's starter asks: a socket that takes its line and answers with no variables, or not at all. */
async function plugin(t: TestContext, b: Box, answers = true) {
  const lines: string[] = [];
  const server = createServer((client) =>
    client.setEncoding("utf8").on("data", (line: string) => {
      lines.push(line);
      client.on("error", () => undefined);
      if (answers) client.write(`${JSON.stringify({ env: {} })}\n`);
    }),
  );
  const ask = join(b.dir, answers ? "starts.sock" : "silent.sock");
  await new Promise<void>((resolve) => server.listen(ask, resolve));
  t.after(() => server.close());
  return { ask, lines };
}

/** A box whose starter has another text: each of `changes` (what stands there, what instead) once. */
function boxWith(...changes: Array<[string, string]>): Box {
  const b = box();
  let text = OWN_STARTER_SOURCE;
  for (const [from, to] of changes) {
    assert.equal(text.split(from).length, 2, from);
    text = text.replace(from, to);
  }
  writeFileSync(b.script, text);
  mkdirSync(b.state, { recursive: true });
  return b;
}
/** The start of an agent is out of time from the beginning; the wait for the box's creation gives it all of it again. */
const NO_TIME: [string, string] = ["let endsAt = agentEnd();", "let endsAt = performance.now();"];
const said = (...keys: Array<keyof typeof OWN_STARTER_SENTENCES>) =>
  keys.map((key) => `Agentbox: ${OWN_STARTER_SENTENCES[key]}\n`).join("");

test("S13: an agent's start ends with the reason before Paseo gives up on it, begins no step past its end and leaves room for the box's start after a swap; the wait for the box's creation comes on top", async (t) => {
  assert.ok(AGENT_START_MS + 10_000 <= 120_000, "Paseo's own limit, with room for Claude Code to answer");
  const over = boxWith(NO_TIME);
  const { ask } = await plugin(t, over);
  const late = background(over, argv(over, ["true"], { ask }));
  assert.equal(await ended(late.child), 1);
  assert.equal(late.stderr(), said("slow"));
  assert.deepEqual([over.runs(), sessions(over)], [[], []]);
  // Anything else has nobody who gives up on it.
  const other = boxWith([`const AGENT_START_MS = ${AGENT_START_MS};`, "const AGENT_START_MS = 0;"]);
  const terminal = background(other, argv(other, ["true"]));
  assert.equal(await ended(terminal.child), 0, terminal.stderr());

  // A swap that goes on until too little is left to start the box: here from the beginning, 1 s short of the 20 s kept.
  const swapped = boxWith([`const AGENT_START_MS = ${AGENT_START_MS};`, "const AGENT_START_MS = 19000;"]);
  const swap = await plugin(t, swapped);
  writeFileSync(join(swapped.state, "job"), `${ME} swap`);
  const waits = background(swapped, argv(swapped, ["true"], { ask: swap.ask }));
  t.after(() => waits.child.kill("SIGKILL"));
  assert.equal(await ended(waits.child), 1);
  assert.equal(waits.stderr(), said("swapping", "busy"));
  const { gaveUp, took } = JSON.parse(swap.lines.join("")) as { gaveUp: boolean; took: Record<string, number> };
  assert.ok(gaveUp && took.box! < 15_000, "it does not wait on until its time is over");

  writeFileSync(join(over.state, CREATING_FILE), ME);
  const first = background(over, argv(over, ["true"], { ask }));
  t.after(() => first.child.kill("SIGKILL"));
  await until(() => first.stderr() !== "", "it waits for the creation");
  rmSync(join(over.state, CREATING_FILE));
  assert.equal(await ended(first.child), 0, first.stderr());
});

test("OS9: a Podman that brings the box up and heeds no signal holds no agent's start past its time, and the plugin hears what it waited for; a terminal's waits for its end, which would else end Podman too", async (t) => {
  const b = boxWith(["const STEP_MS = 120000;", "const STEP_MS = 1000;"]);
  const { ask, lines } = await plugin(t, b);
  const hold = join(b.dir, "podman-start-hold");
  t.after(() => rmSync(hold, { force: true }));
  for (const name of [hold, join(b.dir, "podman-start-stubborn")]) writeFileSync(name, "");
  const since = Date.now();
  const hung = background(b, argv(b, ["true"], { ask }));
  assert.equal(await ended(hung.child), 1);
  assert.equal(hung.stderr(), said("slow"));
  assert.deepEqual(sessions(b), []);
  const [told, ...more] = lines.map((line) => JSON.parse(line) as { gaveUp: boolean; took: Record<string, number> });
  assert.deepEqual([told?.gaveUp, told?.took.network, more], [true, 0, []]);
  assert.ok(told!.took.start! >= 1000, JSON.stringify(told));

  const terminal = background(b, argv(b, ["true"]));
  t.after(() => terminal.child.kill("SIGKILL"));
  await waitAsLongAgain(Date.now() - since, { times: 2 });
  assert.deepEqual([terminal.child.exitCode, terminal.stderr()], [null, ""]);
  rmSync(hold);
  assert.equal(await ended(terminal.child), 1);
  assert.equal(terminal.stderr(), said("slow"));
  assert.deepEqual(sessions(b), []);
});

test("S13: an agent's start whose time ends in the look at the network or in its question goes no further and says so, also when the timer fires just before the end", async (t) => {
  const b = boxWith(
    [`const AGENT_START_MS = ${AGENT_START_MS};`, "const AGENT_START_MS = 1500;"],
    ["Math.max(0, Math.min(ms, rest))", "Math.max(0, Math.min(ms, rest) - 50)"],
  );
  const { ask, lines } = await plugin(t, b);
  // The look at the network reads its answer here, and none comes.
  const routes = join(b.dir, "podman-routes");
  assert.equal(spawnSync("mkfifo", [routes]).status, 0);
  const look = background(b, argv(b, ["true"], { ask }));
  assert.equal(await ended(look.child), 1);
  assert.equal(look.stderr(), said("slow"));
  assert.deepEqual(
    lines.map((line) => (JSON.parse(line) as { gaveUp?: boolean }).gaveUp),
    [true],
    "it asks for nothing any more",
  );
  rmSync(routes);
  const question = background(b, argv(b, ["true"], { ask: (await plugin(t, b, false)).ask }));
  assert.equal(await ended(question.child), 1);
  assert.equal(question.stderr(), said("slow"));
  assert.deepEqual(sessions(b), []);
});

test("S13: the plugin hears how long an agent's start took also when the box does not start or has no network", async (t) => {
  const b = box();
  const { ask, lines } = await plugin(t, b);
  for (const [file, text, key] of [
    ["podman-routes", "lo\t0\t0\t3\t0\t0\t0\t0\t0\t0\t0\n", "noNetwork"],
    ["podman-fail", "start\n", "start"],
  ] as const) {
    lines.length = 0;
    writeFileSync(join(b.dir, file), text);
    const start = background(b, argv(b, ["true"], { ask }));
    assert.equal(await ended(start.child), 1);
    assert.equal(start.stderr(), said(key));
    assert.deepEqual(
      lines.map((line) => (JSON.parse(line) as { gaveUp?: boolean }).gaveUp),
      [true],
    );
  }
  // For want of memory Node throws where it starts a program, instead of an event.
  const poor = boxWith(["child = spawn(program, args", 'child = (() => { throw new Error("ENOMEM"); })(program, args']);
  const heard = await plugin(t, poor);
  const start = background(poor, argv(poor, ["true"], { ask: heard.ask }));
  assert.equal(await ended(start.child), 1);
  assert.equal(start.stderr(), said("start"));
  assert.equal(heard.lines.length, 1);
});

test("OS9: a look at the box's network that gives no answer in its time refuses no start, a terminal's or an agent's", async (t) => {
  const b = boxWith(["const LOOK_MS = 120000;", "const LOOK_MS = 0;"]);
  const { ask } = await plugin(t, b);
  for (const over of [{}, { ask }]) {
    const start = background(b, argv(b, ["true"], over));
    assert.equal(await ended(start.child), 0, start.stderr());
  }
});

test("S13: an agent's starter tells the plugin how long each of its steps took", async (t) => {
  const b = box();
  const { ask, lines } = await plugin(t, b);
  const hold = join(b.dir, "podman-start-hold");
  writeFileSync(hold, "");
  const child = spawn(process.execPath, argv(b, ["true"], { ask }), {
    env: { ...b.env, [TICKET_ENV]: "t1" },
    stdio: "ignore",
  });
  const since = Date.now();
  await until(() => b.runs().length === 1, "podman start runs");
  await waitAsLongAgain(Date.now() - since, { atLeastMs: 300 });
  rmSync(hold);
  assert.equal(await ended(child), 0);
  const { ticket, took } = JSON.parse(lines.join("")) as { ticket: string; took: Record<string, number> };
  assert.equal(ticket, "t1");
  assert.deepEqual(Object.keys(took), ["box", "start", "network"]);
  assert.ok(
    Object.values(took).every((ms) => Number.isInteger(ms) && ms >= 0),
    JSON.stringify(took),
  );
  assert.ok(took.start! >= 300 && took.box! < took.start!, JSON.stringify(took));
});

test("OS2: the own starter holds server/lock-reader.mjs as it is: LOCK_READER_SOURCE is that file's text, the starter text holds it once and defines none of its names again", () => {
  assert.equal(
    LOCK_READER_SOURCE,
    readFileSync(join(import.meta.dirname, "..", "server", "lock-reader.mjs"), "utf8"),
    "server/lock-reader-source.ts is made again with node scripts/starter-sources.mjs",
  );
  const names = [...LOCK_READER_SOURCE.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]!);
  assert.deepEqual(names, [
    ...["START_TIME_FIELD", "HOLDER", "SWAP_WORD", "jobIn", "startTimeIn", "holderOf", "holds"],
    "worktreesInProject",
  ]);
  const parts = OWN_STARTER_SOURCE.split(LOCK_READER_SOURCE);
  assert.equal(parts.length, 2, "the starter text holds the source once");
  for (const name of names)
    assert.doesNotMatch(parts.join(""), new RegExp(`\\b(function|const|let|var|class) ${name}\\b`), name);
});

test("B129: the own starter holds server/net-guard-reader.mjs as it is: NET_GUARD_READER_SOURCE is that file's text, the starter text holds it once and defines none of its names again", () => {
  assert.equal(
    NET_GUARD_READER_SOURCE,
    readFileSync(join(import.meta.dirname, "..", "server", "net-guard-reader.mjs"), "utf8"),
    "server/net-guard-reader-source.ts is made again with node scripts/starter-sources.mjs",
  );
  const names = [...NET_GUARD_READER_SOURCE.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]!);
  assert.deepEqual(names, ["NET_GUARD_PATHS", "netGuardCovers", "netGuardRuns"]);
  const parts = OWN_STARTER_SOURCE.split(NET_GUARD_READER_SOURCE);
  assert.equal(parts.length, 2, "the starter text holds the source once");
  for (const name of [...names, "netGuardFs"])
    assert.doesNotMatch(parts.join(""), new RegExp(`\\b(function|const|let|var|class|as) ${name}\\b`), name);
});

test("OS2: a lock file names a live process only by the pid and start time of one that runs, read by the one source of plugin and starter", () => {
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const other = holderOf(1);
  const live = [ME, `${ME}\n`, ...(other === null ? [] : [other])];
  const dead = [REUSED, String(process.pid), `${gone.stdout} 1`, "", "x 1", `0 ${ME.split(" ")[1]}`];
  for (const content of live) assert.equal(holds(content), true, content);
  for (const content of dead) assert.equal(holds(content), false, content);
});

test("OS2: the session file stands while the session runs", async () => {
  const b = box();
  const go = join(b.dir, "go");
  const child = spawn(process.execPath, argv(b, ["sh", "-c", `while [ ! -e ${go} ]; do sleep 0.05; done`]), {
    env: b.env,
    stdio: "ignore",
  });
  await until(() => sessions(b).includes(String(child.pid)), "the session file is written");
  await until(
    () => readFileSync(join(b.state, "sessions", String(child.pid)), "utf8") === holderOf(child.pid!),
    "the session file names the starter's pid and start time",
  );
  writeFileSync(go, "");
  assert.equal(await ended(child), 0);
  assert.deepEqual(sessions(b), []);
});

test("OS3: a box that does not start (or whose image is missing) starts nothing: the one sentence", () => {
  const b = box();
  writeFileSync(join(b.dir, "podman-fail"), "start\n");
  const out = run(b, argv(b, ["true"]));
  assert.equal(out.status, 1);
  assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.start}\n`);
  assert.deepEqual(
    b.runs().map((r) => r.argv[0]),
    ["start"],
  );
  assert.deepEqual(sessions(b), []);
});

test("B154: podman start runs through the words of the wrap, the session itself does not", () => {
  const b = box();
  const systemdRun = join(systemdRunFolder(), "systemd-run");
  const out = run(b, argv(b, ["true"], { startThrough: [systemdRun, ...SCOPE_OPTIONS] }));
  assert.deepEqual([out.status, out.stderr], [0, ""]);
  assert.deepEqual(systemdRuns(b.dir), [`${SCOPE_OPTIONS.join(" ")} ${b.podman} start ${containerName("shop")}`]);
  assert.deepEqual(
    b.runs().map((r) => r.argv[0]),
    // The session, then the look at its end that nothing of it runs on (OS4).
    ["start", "exec", "exec"],
  );
});

/** The kernel's tables of a box, as `cat` prints them: IPv4's head, and what the loopback alone has of IPv6. */
const ROUTE_HEAD = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n";
const ROUTE_V4 = "eth0\t00000000\t0102A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\n";
const ZEROS = "0".repeat(32);
const routeV6 = (iface: string) =>
  `${ZEROS} 00 ${ZEROS} 00 ${ZEROS} ffffffff 00000001 00000000 00200200 ${iface.padStart(8)}\n`;

test("B154: a running box without a route starts no session: the one sentence, the mark, and nothing done to the box", () => {
  for (const routes of [ROUTE_HEAD, "", ROUTE_HEAD + routeV6("lo")]) {
    const b = box();
    writeFileSync(join(b.dir, "podman-routes"), routes);
    const out = run(b, argv(b, ["true"]));
    assert.equal(out.status, 1);
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.noNetwork}\n`);
    assert.deepEqual(
      b.runs().map((r) => r.argv[0]),
      ["start"],
    );
    assert.deepEqual(sessions(b), []);
    assert.equal(existsSync(join(b.state, NO_NETWORK_FILE)), true);
  }
});

test("B154: a box with an IPv4 or only an IPv6 route starts, and the mark goes; a look that fails refuses nothing and leaves the mark", () => {
  for (const [routes, marked] of [
    [ROUTE_HEAD + ROUTE_V4, false],
    [ROUTE_HEAD + routeV6("lo") + routeV6("eth0"), false],
    [null, true],
  ] as const) {
    const b = box();
    mkdirSync(b.state, { recursive: true });
    writeFileSync(join(b.state, NO_NETWORK_FILE), "");
    if (routes !== null) writeFileSync(join(b.dir, "podman-routes"), routes);
    const out = run(b, argv(b, ["true"]));
    assert.deepEqual([out.status, out.stderr], [0, ""]);
    assert.equal(existsSync(join(b.state, NO_NETWORK_FILE)), marked, String(routes));
  }
});

test("OS3: arguments it does not take start nothing", () => {
  const b = box();
  for (const args of [
    [b.script],
    [b.script, "--podman", b.podman, "--", "true"],
    [...argv(b, []).slice(0, -1)],
    [
      b.script,
      ...argv(b, ["true"])
        .slice(1)
        .map((a) => (a === "AGENT_VAULT_PROXY" ? "A=B" : a)),
    ],
    [
      b.script,
      ...argv(b, ["true"])
        .slice(1)
        .map((a) => (a === b.work ? "project" : a)),
    ],
    [b.script, "--other", "x", ...argv(b, ["true"]).slice(1)],
    [b.script, "--ask", "starts.sock", ...argv(b, ["true"]).slice(1)],
  ]) {
    const out = run(b, args);
    assert.equal(out.status, 2, args.join(" "));
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.usage}\n`);
  }
  assert.deepEqual(b.runs(), []);
});

test("OS3: a command that starts with box mode's guard runs in the box without it; the guard alone starts nothing", () => {
  const b = box();
  const marker = join(b.dir, "ran");
  const guard = join(ROOT, "box-mode", HOST_GUARD_FILE);
  const out = run(b, argv(b, [guard, "sh", "-c", `echo "$0 $1" > ${marker}`, "a", "b"]));
  assert.equal(out.status, 0, out.stderr);
  assert.equal(readFileSync(marker, "utf8"), "a b\n");
  assert.ok(!b.runs()[1]!.argv.includes(guard), "the guard never reaches the box");
  const alone = box();
  const refused = run(alone, argv(alone, [guard]));
  assert.equal(refused.status, 2);
  assert.equal(refused.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.usage}\n`);
  assert.deepEqual(alone.runs(), []);
});

test("OS3: a command whose absolute path is no program in the box runs the program of that name on the box's PATH, also behind box mode's guard; one that is there runs as it is", () => {
  const guard = join(ROOT, "box-mode", HOST_GUARD_FILE);
  for (const before of [[], [guard]]) {
    const b = box();
    const marker = join(b.dir, "ran");
    // Every argument arrives as given: also an empty one, one with spaces and a path the box does not have.
    const args = ["-c", `printf '[%s]' "$0" "$@" > ${marker}`, "a b", "", "/home/someone/.local/bin/sh"];
    const seen = "[a b][][/home/someone/.local/bin/sh]";
    const ran = (command: string[]) => {
      rmSync(marker, { force: true });
      const out = run(b, argv(b, [...before, ...command]));
      return { ...out, marker: existsSync(marker) ? readFileSync(marker, "utf8") : null };
    };
    // The path Paseo found on the host is missing in the box, or is a folder or a file nobody may run there.
    const folder = join(b.dir, "folder", "sh");
    mkdirSync(folder, { recursive: true });
    const plain = join(b.dir, "plain", "sh");
    mkdirSync(join(b.dir, "plain"));
    writeFileSync(plain, "", { mode: 0o644 });
    for (const program of [join(b.dir, "missing", "sh"), folder, plain])
      assert.deepEqual(ran([program, ...args]), { status: 0, stderr: "", marker: seen }, program);
    // A program at that path in the box is the one that runs, not the one of its name on the PATH.
    const own = join(b.dir, "own", "sh");
    mkdirSync(join(b.dir, "own"));
    writeFileSync(own, `#!/bin/sh\nprintf 'own %s' "$#" > ${marker}\n`, { mode: 0o755 });
    assert.deepEqual(ran([own, ...args]), { status: 0, stderr: "", marker: "own 5" });
    // A word that is no absolute path stays as it is: a name, or a path from the working folder.
    assert.deepEqual(ran(["sh", ...args]), { status: 0, stderr: "", marker: seen });
    assert.equal(ran(["./missing/sh", ...args]).status, 127);
    // A program the box has nowhere ends as the shell says it.
    const nowhere = ran([join(b.dir, "missing", "no-such-program"), ...args]);
    assert.equal(nowhere.status, 127);
    assert.match(nowhere.stderr, /no-such-program: not found/);
  }
});

test("OS3: the neutral start file runs the own starter with the plugin's arguments and the command as given, each word as it is", () => {
  const dir = tempDir("av-neutral-start-");
  const printer = join(dir, "printer");
  writeFileSync(printer, `#!/bin/sh\nfor word in "$@"; do printf '[%s]\\n' "$word"; done\n`);
  chmodSync(printer, 0o755);
  const file = join(dir, NEUTRAL_START_FILE);
  writeFileSync(file, neutralStartScript([printer, "it's", "a b", "$HOME", "`x`", "\\", "two\nlines", "--"]));
  const out = spawnSync("sh", [file, "claude", "--version", "it's here"], { encoding: "utf8", timeout: 10_000 });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(
    out.stdout,
    "[it's]\n[a b]\n[$HOME]\n[`x`]\n[\\]\n[two\nlines]\n[--]\n[claude]\n[--version]\n[it's here]\n",
  );
});

test("OS3: a start without the hook goes through box mode's guard and the neutral start file into the box, never on the host", () => {
  const b = box();
  const marker = join(b.dir, "ran");
  const paseoHome = join(b.dir, "paseo");
  const data = defaultDataDir({ PASEO_HOME: paseoHome });
  mkdirSync(data, { recursive: true });
  const wrap = ownStarterWrap({
    node: process.execPath,
    script: b.script,
    podman: b.podman,
    startThrough: [],
    box: "none",
    state: join(b.dir, "data", "boxes", "none"),
    workdir: b.work,
    env: [],
    transcripts: null,
    containerHost: false,
  });
  writeFileSync(join(data, NEUTRAL_START_FILE), neutralStartScript(wrap), { mode: 0o600 });
  const guard = join(ROOT, "box-mode", HOST_GUARD_FILE);
  const out = spawnSync(guard, ["sh", "-c", `pwd > ${marker}; echo "$0" >> ${marker}`, "--version"], {
    env: { ...b.env, PASEO_HOME: paseoHome },
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(readFileSync(marker, "utf8"), `${b.work}\n--version\n`);
  const runs = b.runs();
  assert.deepEqual(runs[0]!.argv, ["start", containerName("none")]);
  assert.equal(runs[1]!.argv[4], containerName("none"));
  assert.ok(!runs[1]!.argv.includes(guard), "the guard never reaches the box");
});

test("B129: a start without the hook in box mode runs only while the network guard covers the host user: missing, for another uid or unreadable, it starts nothing", () => {
  const start = (netGuard: { running: string; rules: string; uidMap: string }) => {
    const b = box();
    const marker = join(b.dir, "ran");
    const paseoHome = join(b.dir, "paseo");
    const data = defaultDataDir({ PASEO_HOME: paseoHome });
    mkdirSync(data, { recursive: true });
    const wrap = ownStarterWrap({
      node: process.execPath,
      script: b.script,
      podman: b.podman,
      startThrough: [],
      box: "none",
      state: join(b.dir, "data", "boxes", "none"),
      workdir: b.work,
      env: [],
      transcripts: null,
      containerHost: false,
      netGuard,
    });
    writeFileSync(join(data, NEUTRAL_START_FILE), neutralStartScript(wrap), { mode: 0o600 });
    const guard = join(ROOT, "box-mode", HOST_GUARD_FILE);
    const out = spawnSync(guard, ["sh", "-c", `echo ran > ${marker}`], {
      env: { ...b.env, PASEO_HOME: paseoHome },
      encoding: "utf8",
      timeout: 20_000,
    });
    return { ...out, ran: existsSync(marker), runs: b.runs() };
  };
  const on = start(netGuardFixture(true));
  assert.equal(on.status, 0, on.stderr);
  assert.ok(on.ran, "with the guard on the start runs in the box");

  const missing = netGuardFixture(false);
  const otherUid = netGuardFixture(true);
  writeFileSync(otherUid.rules, "meta skuid 1001 ct state new fib daddr type local ip daddr != 127.0.0.0/8 reject\n");
  const unreadable = netGuardFixture(true);
  rmSync(unreadable.rules);
  mkdirSync(unreadable.rules);
  for (const [what, paths] of [
    ["missing", missing],
    ["another uid", otherUid],
    ["unreadable", unreadable],
  ] as const) {
    const out = start(paths);
    assert.equal(out.status, 78, `${what}: ${out.stderr}`);
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.netGuard}\n`, what);
    assert.equal(out.ran, false, `${what}: nothing ran`);
    assert.deepEqual(out.runs, [], `${what}: Podman never started`);
  }
});

test(
  "B129: in box mode a wrap without the guard's paths (a neutral start file written before them) still checks the guard where it lies, and without it starts nothing",
  { skip: netGuardRuns(NET_GUARD_PATHS) === true ? "this host runs the network guard" : false },
  () => {
    const b = box();
    const out = run(b, argv(b, ["sh", "-c", "echo ran"], { containerHost: true }));
    assert.equal(out.status, 78, out.stderr);
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.netGuard}\n`);
    assert.deepEqual(b.runs(), []);
  },
);

/** Whether the process `pid` still runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether a process runs whose arguments name `file`: the watcher of the starter whose session file it is. */
function watching(file: string): boolean {
  for (const pid of readdirSync("/proc").filter((name) => /^[0-9]+$/.test(name))) {
    try {
      if (readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(file)) return true;
    } catch {
      // A process that ended while the list was read.
    }
  }
  return false;
}

/** A session that notes its pid in `file` and then waits until it is ended. */
const waiting = (file: string) => ["sh", "-c", `echo $$ > ${file}; exec sleep 600`];

test("OS4: SIGTERM to the starter ends the session in the box, and the starter with it", async () => {
  const b = box();
  const pidFile = join(b.dir, "session-pid");
  const child = spawn(process.execPath, argv(b, waiting(pidFile)), { env: b.env, stdio: "ignore" });
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"), "the session runs");
  const session = Number(readFileSync(pidFile, "utf8"));
  child.kill("SIGTERM");
  const code = await ended(child);
  assert.notEqual(code, 0);
  assert.ok(!alive(session), "the session in the box is gone");
  const kill = b.runs().find((r) => r.argv[0] === "exec" && r.argv.at(-1) === "TERM");
  assert.ok(kill, "the end runs in the box");
  assert.deepEqual(kill.argv.slice(0, 3), ["exec", "--user=1000:1000", containerName("shop")]);
  assert.deepEqual(sessions(b), []);
});

test("OS4: a starter whose parent is gone ends the session in the box", async () => {
  const b = box();
  const pidFile = join(b.dir, "session-pid");
  // A parent that starts the starter, waits until the session runs and then ends, leaving it to another parent.
  const parent = spawnSync(
    process.execPath,
    [
      "-e",
      `const { spawn } = require("node:child_process");
      const { existsSync, readFileSync } = require("node:fs");
      const c = spawn(process.execPath, ${JSON.stringify(argv(b, waiting(pidFile)))}, { stdio: "ignore" });
      const wait = setInterval(() => {
        if (!existsSync(${JSON.stringify(pidFile)}) || !readFileSync(${JSON.stringify(pidFile)}, "utf8").endsWith("\\n")) return;
        clearInterval(wait);
        process.stdout.write(String(c.pid));
        process.exit(0);
      }, 10);`,
    ],
    { env: b.env, encoding: "utf8", timeout: 20_000 },
  );
  const starter = Number(parent.stdout);
  assert.ok(starter > 0, parent.stderr);
  const session = Number(readFileSync(pidFile, "utf8"));
  await until(() => !alive(starter) && !alive(session), "the starter and the session end", { timeoutMs: 10_000 });
  assert.ok(b.runs().some((r) => r.argv[0] === "exec" && r.argv.at(-1) === "TERM"));
});

test("OS4: a starter killed with SIGKILL leaves no session running in the box: its watcher ends it and removes the session file", async () => {
  const b = box();
  const pidFile = join(b.dir, "session-pid");
  const child = spawn(process.execPath, argv(b, waiting(pidFile)), { env: b.env, stdio: "ignore" });
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"), "the session runs");
  const session = Number(readFileSync(pidFile, "utf8"));
  child.kill("SIGKILL");
  await ended(child);
  await until(() => !alive(session), "the session in the box ends", { timeoutMs: 10_000 });
  await until(() => sessions(b).length === 0, "the session file goes", { timeoutMs: 10_000 });
  const kill = b.runs().find((r) => r.argv[0] === "exec" && r.argv.at(-1) === "TERM");
  assert.ok(kill, "the end runs in the box");
  assert.deepEqual(kill.argv.slice(0, 3), ["exec", "--user=1000:1000", containerName("shop")]);
});

/**
 * A starter of `b` with a terminal as its input, as Paseo starts one: an interactive shell, which ignores TERM, and a
 * program in it that ignores HUP, as `nohup` has it. Their pids, and the starter's.
 */
async function terminalOf(b: Box) {
  const rc = join(b.dir, "rc");
  const noted = (name: string) => join(b.dir, name);
  writeFileSync(rc, `(trap "" HUP; exec sleep 600) & echo $! > ${noted("program")}; echo $$ > ${noted("shell")}\n`);
  const line = [process.execPath, ...argv(b, ["bash", "--rcfile", rc, "-i"])].map((a) => `'${a}'`).join(" ");
  const script = spawn("/usr/bin/script", ["-qec", line, "/dev/null"], {
    env: b.env,
    stdio: ["pipe", "ignore", "ignore"],
  });
  const pid = (name: string) => Number(existsSync(noted(name)) ? readFileSync(noted(name), "utf8") : 0);
  await until(() => pid("shell") > 0, "the shell runs");
  await until(() => sessions(b).length === 1, "its session file is there");
  return { script, starter: Number(sessions(b)[0]), pids: [pid("shell"), pid("program")] };
}

test(
  "OS4: the shell of a terminal and what ignores HUP in it end at once, without waiting for KILL, at SIGTERM to the starter and at its SIGKILL",
  { skip: !existsSync("/usr/bin/script") },
  async () => {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const b = box();
      const { script, starter, pids } = await terminalOf(b);
      try {
        process.kill(starter, signal);
        await until(() => !pids.some(runs) || b.runs().some((r) => r.argv.at(-1) === "KILL"), `${signal}: an end`, {
          timeoutMs: 20_000,
        });
        assert.deepEqual(pids.filter(runs), [], signal);
        assert.ok(!b.runs().some((r) => r.argv.at(-1) === "KILL"), `${signal}: before any KILL`);
        await until(() => sessions(b).length === 0, "the session file goes", { timeoutMs: 20_000 });
      } finally {
        for (const pid of pids) if (runs(pid)) process.kill(pid, "SIGKILL");
        await ended(script);
      }
    }
  },
);

test("OS4: a starter killed with SIGKILL before the session in the box noted its pid still ends that session: its watcher waits for the pid", async () => {
  const b = box();
  // Noted by Podman, not by the command: the TERM may meet the session between its shell's note and the command.
  const pidFile = join(b.dir, "podman-exec-pid");
  const hold = join(b.dir, "podman-exec-hold");
  writeFileSync(hold, "");
  const child = spawn(process.execPath, argv(b, ["sleep", "600"]), { env: b.env, stdio: "ignore" });
  await until(() => b.runs().some((r) => r.argv[0] === "exec"), "the session is being started");
  child.kill("SIGKILL");
  await ended(child);
  await until(() => b.runs().some((r) => r.argv.at(-1) === "TERM"), "the watcher sends TERM");
  rmSync(hold);
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"), "the session starts");
  const session = Number(readFileSync(pidFile, "utf8"));
  await until(() => !alive(session), "the session in the box ends", { timeoutMs: 10_000 });
  assert.ok(!b.runs().some((r) => r.argv.at(-1) === "KILL"), "it ended by the TERM, which waited for its pid");
  await until(() => sessions(b).length === 0, "the session file goes", { timeoutMs: 10_000 });
});

test("OS4: the watcher of a starter killed hard removes only its own session file, never one a later starter of the same pid wrote", async () => {
  const b = box();
  const pidFile = join(b.dir, "session-pid");
  const child = spawn(process.execPath, argv(b, waiting(pidFile)), { env: b.env, stdio: "ignore" });
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"), "the session runs");
  const session = Number(readFileSync(pidFile, "utf8"));
  const mine = join(b.state, "sessions", String(child.pid));
  child.kill("SIGKILL");
  await ended(child);
  await until(() => !alive(session), "the session in the box ends", { timeoutMs: 10_000 });
  // Another starter got the pid and wrote its file while the watcher waited out its grace.
  const later = `${child.pid} 1`;
  writeFileSync(mine, later);
  await until(() => !watching(mine), "the watcher ends", { timeoutMs: 15_000 });
  assert.ok(
    b.runs().some((r) => r.argv.at(-1) === "KILL"),
    "the watcher ended the session",
  );
  assert.equal(readFileSync(mine, "utf8"), later);
});

/** The processes whose arguments hold `word`, that are children of `parent`. */
function childrenOf(parent: number, word: string): number[] {
  return readdirSync("/proc")
    .filter((name) => /^[0-9]+$/.test(name))
    .map(Number)
    .filter((pid) => {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        if (Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) !== parent) return false;
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(word);
      } catch {
        return false;
      }
    });
}

/** Whether `pid` runs: also not a process that ended and nobody has waited for yet. */
function runs(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch {
    return false;
  }
}

/**
 * A session's script: two background commands, each in a session and process group of its own, one a child of the
 * session's shell and one whose parent has ended, then `rest`. Each notes its pid beside `file`, the session last.
 */
const withBackground = (file: string, rest: string, before = "") => [
  "sh",
  "-c",
  `${before}
  setsid sh -c 'echo $$ > ${file}.child; exec sleep 600' &
  (setsid sh -c 'echo $$ > ${file}.orphan; exec sleep 600' &)
  while [ ! -s ${file}.child ] || [ ! -s ${file}.orphan ]; do sleep 0.02; done
  echo $$ > ${file}
  ${rest}`,
];
const DEAF = `trap "" TERM HUP;`;
const FOREVER = "while :; do sleep 0.1; done";

/** A session of `b` that runs `command`, with the pids of its starter, Podman's client, watcher and processes. */
async function sessionOf(b: Box, name: string, command: (file: string) => string[]) {
  const file = join(b.dir, name);
  const child = spawn(process.execPath, argv(b, command(file)), { env: b.env, stdio: "ignore" });
  const noted = (path: string) => existsSync(path) && readFileSync(path, "utf8").endsWith("\n");
  await until(() => noted(file), "the session runs");
  const pids = [file, `${file}.child`, `${file}.orphan`].filter(noted).map((f) => Number(readFileSync(f, "utf8")));
  const mine = join(b.state, "sessions", String(child.pid));
  const [client] = childrenOf(child.pid!, "-i");
  const [watcher] = childrenOf(child.pid!, mine);
  assert.ok(client && watcher, "Podman's client and the watcher run");
  return { child, file, pids, mine, client, watcher };
}
type Session = Awaited<ReturnType<typeof sessionOf>>;

/** `end` on a session that runs `command` ends all of it, and nothing of a second session of the same box. */
async function endsWhole(command: (file: string) => string[], end: (s: Session) => unknown) {
  const b = box();
  const other = await sessionOf(b, "other", (file) => withBackground(file, FOREVER));
  const s = await sessionOf(b, "session", command);
  try {
    await end(s);
    const code = await ended(s.child);
    // The starter ends only after the session; after its SIGKILL the watcher does the same.
    if (s.child.signalCode !== "SIGKILL")
      assert.deepEqual(
        [s.pids.filter(runs), existsSync(s.mine)],
        [[], false],
        "nothing runs, the session file is gone",
      );
    await until(() => !existsSync(s.mine), "the session file goes", { timeoutMs: 20_000 });
    assert.deepEqual(s.pids.filter(runs), [], "nothing of the session runs");
    assert.deepEqual(other.pids.filter(runs), other.pids, "the other session runs on");
    assert.ok(existsSync(other.mine) && other.child.exitCode === null);
    return { code, signals: b.runs().map((r) => r.argv.at(-1)) };
  } finally {
    for (const pid of [...s.pids, ...other.pids]) if (runs(pid)) process.kill(pid, "SIGKILL");
    await ended(other.child);
  }
}
const termAll = (s: Session) => {
  for (const pid of [s.child.pid!, s.client!, s.watcher!]) process.kill(pid, "SIGTERM");
};

test("OS4 B161: TERM to the starter, Podman's client and the watcher at once, as systemd ends the daemon's unit, ends a session that ignores TERM by KILL, and only then the starter", async () => {
  const { signals } = await endsWhole((file) => withBackground(file, FOREVER, DEAF), termAll);
  assert.ok(signals.includes("TERM") && signals.includes("KILL"));
});

test("OS4 B161: the end of Podman's client alone ends the session in the box", async () => {
  const { code } = await endsWhole(
    (file) => withBackground(file, FOREVER),
    (s) => process.kill(s.client!, "SIGKILL"),
  );
  assert.equal(code, 137);
});

test("OS4 B161: background commands in process groups of their own, also with their parent gone, end with the session: at a signal, and at its normal end, whose code stays the command's", async () => {
  await endsWhole(
    (file) => withBackground(file, FOREVER),
    (s) => s.child.kill("SIGTERM"),
  );
  const { code } = await endsWhole(
    (file) => withBackground(file, `while [ ! -e ${file}.quit ]; do sleep 0.02; done; exit 7`),
    (s) => writeFileSync(`${s.file}.quit`, ""),
  );
  assert.equal(code, 7);
});

test("OS4 B161: a child in the session's own process group ends with it, also where the box's sh is dash", async () => {
  await endsWhole(
    (file) => ["sh", "-c", `sleep 600 & echo $! > ${file}.child; echo $$ > ${file}; wait; ${FOREVER}`],
    (s) => s.child.kill("SIGTERM"),
  );
});

test("OS4 B161: a process that cleared its environment ends with the session while its parent, or its kernel session, is the session's", async () => {
  await endsWhole(
    (file) => [
      "sh",
      "-c",
      `env -i setsid sleep 600 & echo $! > ${file}.child
      (env -i sleep 600 & echo $! > ${file}.orphan)
      echo $$ > ${file}; ${FOREVER}`,
    ],
    (s) => s.child.kill("SIGTERM"),
  );
});

test("OS4 B161: a process that starts another and ends while the look at the box's processes runs does not hide it", async () => {
  const b = box();
  const file = join(b.dir, "session-pid");
  const bin = join(b.dir, "bin");
  mkdirSync(bin);
  // The first look at the processes' states, then the orphan starts another and is gone before the look at the marks.
  writeFileSync(
    join(bin, "cat"),
    `#!/bin/sh
    /usr/bin/cat "$@"
    case "$*" in */status*) ;; *) exit ;; esac
    [ ! -e ${file}.go ] || exit 0
    : > ${file}.go
    while [ ! -s ${file}.next ] || kill -0 "$(/usr/bin/cat ${file}.orphan)"; do sleep 0.02; done 2>/dev/null
    `,
    { mode: 0o755 },
  );
  b.env.PATH = `${bin}:${b.env.PATH}`;
  const orphan = `echo $$ > ${file}.orphan; while [ ! -e ${file}.go ]; do sleep 0.02; done; setsid sh -c "echo \\$\\$ > ${file}.next; exec sleep 600" &`;
  const command = `(setsid sh -c '${orphan}' &); while [ ! -s ${file}.orphan ]; do sleep 0.02; done; exit 3`;
  assert.equal(run(b, argv(b, ["sh", "-c", command])).status, 3);
  const next = Number(readFileSync(`${file}.next`, "utf8"));
  const left = runs(next);
  if (left) process.kill(next, "SIGKILL");
  assert.ok(!left, "the one it started has ended");
});

test(
  "OS4 B161: a program whose first thread has ended while another runs on ends with the session",
  { skip: existsSync("/usr/bin/python3") ? false : "no python3 here" },
  async () => {
    const b = box();
    const file = join(b.dir, "session-pid");
    const program = `import ctypes, os, threading, time
threading.Thread(target=time.sleep, args=(600,)).start()
open("${file}", "w").write(str(os.getpid()) + "\\n")
ctypes.CDLL(None).pthread_exit(None)`;
    const child = spawn(process.execPath, argv(b, ["/usr/bin/python3", "-c", program]), {
      env: b.env,
      stdio: "ignore",
    });
    await until(() => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"), "the session runs");
    const pid = Number(readFileSync(file, "utf8"));
    await until(() => !runs(pid), "its first thread has ended");
    const threads = () => (existsSync(`/proc/${pid}/task`) ? readdirSync(`/proc/${pid}/task`).length : 0);
    assert.equal(threads(), 2);
    child.kill("SIGTERM");
    await ended(child);
    const left = threads();
    if (left > 1) process.kill(pid, "SIGKILL");
    assert.ok(left <= 1, "no thread runs on");
  },
);

test("OS4 B161: TERM to all three, then SIGKILL to the starter before the grace is over: the watcher ends the session and removes its file", async () => {
  await endsWhole(
    (file) => withBackground(file, FOREVER, DEAF),
    async (s) => {
      termAll(s);
      await until(() => !runs(s.client!), "Podman's client is gone");
      s.child.kill("SIGKILL");
    },
  );
});

test("OS4 B161: when a process above the starter's parent ends (the daemon above its terminal worker), the session runs on and takes input", async () => {
  const b = box();
  const file = join(b.dir, "session-pid");
  const said = join(b.dir, "said");
  const fifo = join(b.dir, "input");
  spawnSync("mkfifo", [fifo]);
  const command = ["sh", "-c", `echo $$ > ${file}; read -r line; echo "$line" > ${said}`];
  // The daemon starts the worker, which starts the starter and stays; the worker reads its input from the fifo.
  const worker = `const { spawn } = require("node:child_process");
    const c = spawn(process.execPath, ${JSON.stringify(argv(b, command))}, { stdio: ["inherit", "ignore", "ignore"] });
    c.on("exit", (code) => process.exit(code));`;
  const daemon = spawn(
    "/bin/sh",
    ["-c", '"$1" -e "$2" <> "$3" & echo $!; wait', "sh", process.execPath, worker, fifo],
    { env: b.env, stdio: ["ignore", "pipe", "ignore"] },
  );
  const workerPid = Number(await new Promise<string>((done) => daemon.stdout.once("data", (d) => done(String(d)))));
  await until(() => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"), "the session runs");
  const session = Number(readFileSync(file, "utf8"));
  const [starter] = childrenOf(workerPid, b.script);
  assert.ok(starter);
  daemon.kill("SIGKILL");
  await ended(daemon);
  // As long again as a starter takes in this run to see that its own parent is gone.
  const lost = box();
  const parent = spawn("/bin/sh", ["-c", '"$@" & wait', "sh", process.execPath, ...argv(lost, ["sleep", "600"])], {
    env: lost.env,
    stdio: "ignore",
  });
  await until(() => lost.runs().some((r) => r.argv.includes("-i")), "the other session starts");
  const since = Date.now();
  parent.kill("SIGKILL");
  await until(() => lost.runs().some((r) => r.argv.at(-1) === "TERM"), "a lost parent is seen", { timeoutMs: 10_000 });
  await until(() => sessions(lost).length === 0, "the other session ends", { timeoutMs: 20_000 });
  await waitAsLongAgain(Date.now() - since);
  assert.ok(runs(starter) && runs(session), "the session runs on");
  assert.ok(!b.runs().some((r) => r.argv.at(-1) === "TERM"));
  writeFileSync(fifo, "hello\n");
  await until(() => !runs(starter), "the session ends by itself", { timeoutMs: 10_000 });
  assert.equal(readFileSync(said, "utf8"), "hello\n");
});

test("OS4 B161: while Podman does not answer, the starter still ends, well below the 90 s systemd waits for a unit", async () => {
  const b = box();
  // The limits as shipped; the run has a grace of 1 s in place of 5, which the limit of each call follows.
  const grace = "const GRACE_MS = 5000;";
  assert.equal(OWN_STARTER_SOURCE.split(grace).length, 2);
  assert.match(OWN_STARTER_SOURCE, /^const END_MS = 30000;$/m);
  writeFileSync(b.script, OWN_STARTER_SOURCE.replace(grace, "const GRACE_MS = 1000;"));
  const s = await sessionOf(b, "session", (file) => withBackground(file, FOREVER));
  writeFileSync(join(b.dir, "podman-silent"), "");
  const since = Date.now();
  termAll(s);
  await ended(s.child);
  assert.ok(Date.now() - since < 15_000, `${Date.now() - since} ms`);
  assert.ok(existsSync(s.mine), "the session file stays for the watcher, as something may still run");
  // Podman answers again: the watcher ends what the starter could not.
  rmSync(join(b.dir, "podman-silent"));
  await until(() => !existsSync(s.mine), "the watcher removes the file", { timeoutMs: 30_000 });
  assert.deepEqual(s.pids.filter(runs), []);
});

test("OS5: outside box mode the starter opens Claude's chats folder, the start's own folder in it and new transcripts in the box for reading while the session runs, and no other project's", async () => {
  const b = box();
  const go = join(b.dir, "go");
  const inBox = "/home/node/.claude/projects/-p-shop";
  const home = join(b.dir, "box-home");
  const at = (path: string) => join(home, ".claude", "projects", path);
  // As Claude Code leaves them at its start: every folder closed to others, a new transcript too.
  const other = at("-p-other");
  for (const folder of [at("-p-shop/chat/subagents"), other]) mkdirSync(folder, { recursive: true });
  const files = [at("-p-shop/chat.jsonl"), at("-p-shop/chat/subagents/agent-1.jsonl"), join(other, "chat.jsonl")];
  for (const file of files) writeFileSync(file, "{}\n", { mode: 0o600 });
  // A link in the folder leads nowhere, and neither does one in its place.
  const outside = join(b.dir, "outside");
  mkdirSync(outside, { mode: 0o700 });
  symlinkSync(outside, at("-p-shop/link"));
  const closed = [at(""), at("-p-shop"), at("-p-shop/chat"), at("-p-shop/chat/subagents"), other];
  for (const folder of closed) chmodSync(folder, 0o700);
  const forOthers = (path: string) => statSync(path).mode & 0o007;
  const child = spawn(
    process.execPath,
    argv(b, ["sh", "-c", `while [ ! -e ${go} ]; do sleep 0.05; done`], { transcripts: inBox }),
    { env: b.env, stdio: "ignore" },
  );
  try {
    await until(() => forOthers(at("")) !== 0, "the chats folder is opened", { timeoutMs: 10_000 });
    await until(() => forOthers(files[1]!) !== 0, "the transcripts are opened", { timeoutMs: 10_000 });
    for (const folder of closed.slice(0, 4)) assert.equal(forOthers(folder), 5, folder);
    for (const file of files.slice(0, 2)) assert.equal(forOthers(file), 4, file);
    for (const path of [other, files[2]!, outside]) assert.equal(forOthers(path), 0, path);
    // Another start of Claude closes the chats folder again.
    chmodSync(at(""), 0o700);
    await until(() => forOthers(at("")) === 5, "the chats folder is opened again", { timeoutMs: 10_000 });
  } finally {
    writeFileSync(go, "");
    await ended(child);
  }
  const find = b.runs().find((r) => r.argv.includes("find"))!.argv;
  assert.deepEqual(find, [...podmanOpenChatsArgv("shop", inBox)]);
  assert.deepEqual(find.slice(0, 5), ["exec", "--user=1000:1000", containerName("shop"), "find", "-P"]);
});

test("OS6: the variables passed by name: the plugin's list only, present ones only, Git's entries up to their count, the account name only checked", () => {
  const env = {
    AGENT_VAULT_PROXY: "p",
    HTTPS_PROXY: "p",
    PATH: "/bin",
    PASEO_HOME: "/x",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "k",
    GIT_CONFIG_VALUE_0: "v",
    GIT_CONFIG_KEY_1: "k",
    GIT_CONFIG_VALUE_1: "v",
    GIT_CONFIG_KEY_2: "k",
    [ACCOUNT_ENV]: "work",
  };
  assert.deepEqual(wrapEnvNames(env, {}, NEUTRAL), [
    "AGENT_VAULT_PROXY",
    "HTTPS_PROXY",
    "GIT_CONFIG_COUNT",
    ACCOUNT_ENV,
    "TZ",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_VALUE_0",
    "GIT_CONFIG_KEY_1",
    "GIT_CONFIG_VALUE_1",
  ]);
  assert.equal(wrapEnvNames({ [ACCOUNT_ENV]: "Work; rm" }, {}, CLAUDE), null);
  for (const own of ["PATH", "HOME", "PASEO_HOME", "LANG", "CONTAINER_HOST"]) assert.equal(startEnvRow(own), null, own);
});

test("OS8: Claude's route and token are named only together, with an account and the placeholder, never another token", () => {
  const route = { ANTHROPIC_BASE_URL: "https://gateway.example/account/work", ANTHROPIC_AUTH_TOKEN: "placeholder" };
  const claude = (env: Record<string, string>) =>
    wrapEnvNames(env, {}, CLAUDE)!.filter((name) => name.startsWith("ANTHROPIC_"));
  assert.deepEqual(claude({ [ACCOUNT_ENV]: "work", ...route }), ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"]);
  assert.deepEqual(claude(route), [], "no account");
  assert.deepEqual(claude({ [ACCOUNT_ENV]: "work", ...route, ANTHROPIC_AUTH_TOKEN: SECRET }), []);
  assert.deepEqual(claude({ [ACCOUNT_ENV]: "work", ANTHROPIC_BASE_URL: route.ANTHROPIC_BASE_URL }), []);
  assert.deepEqual(claude({ [ACCOUNT_ENV]: "work", ANTHROPIC_AUTH_TOKEN: "placeholder" }), []);
  assert.deepEqual(claude({ [ACCOUNT_ENV]: "work", ANTHROPIC_API_KEY: "placeholder" }), []);
});

test("OS8: the starter passes a named Claude route and token only while the token is the placeholder", () => {
  const b = box();
  const marker = join(b.dir, "claude-route");
  const script = `printf '%s|%s' "\${ANTHROPIC_BASE_URL-none}" "\${ANTHROPIC_AUTH_TOKEN-none}" > '${marker}'`;
  const url = "https://gateway.example/account/work";
  b.env.ANTHROPIC_BASE_URL = url;
  for (const [token, passed] of [
    [SECRET, "none|none"],
    ["placeholder", `${url}|placeholder`],
  ] as const) {
    b.env.ANTHROPIC_AUTH_TOKEN = token;
    const env = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"];
    const out = run(b, argv(b, ["sh", "-c", script], { env }));
    assert.equal(out.status, 0, out.stderr);
    assert.equal(readFileSync(marker, "utf8"), passed);
  }
});

test("S13: the plugin's answer replaces the plugin's own variables and no others, and each only in the form of the table", async () => {
  const b = box();
  const marker = join(b.dir, "env");
  const tickets: string[] = [];
  const plugin = createServer((client) => {
    client.once("data", (line) => {
      tickets.push(JSON.parse(String(line)).ticket);
      const route = { ANTHROPIC_BASE_URL: "https://gateway.example/account/work", ANTHROPIC_AUTH_TOKEN: SECRET };
      const others = { LD_PRELOAD: "/tmp/x.so", PASEO_AGENT_ID: "other", [TICKET_ENV]: "again", AGENTBOX_SERVICES: 7 };
      client.write(`${JSON.stringify({ env: { AGENT_VAULT_PROXY: "now", ...route, ...others } })}\n`);
    });
  });
  const ask = join(b.dir, "starts.sock");
  await new Promise<void>((done) => plugin.listen(ask, done));
  Object.assign(b.env, { [TICKET_ENV]: "ticket-1", AGENT_VAULT_CA_FILE: "/ca.pem", PASEO_AGENT_ID: "a1" });
  const env = ["AGENT_VAULT_PROXY", "AGENT_VAULT_CA_FILE", "PASEO_AGENT_ID"];
  const args = argv(b, ["sh", "-c", `env > '${marker}'`], { env, ask });
  const child = spawn(process.execPath, args, { env: b.env, stdio: ["pipe", "ignore", "inherit"] });
  assert.equal(await ended(child), 0);
  plugin.close();
  assert.deepEqual(tickets, ["ticket-1"]);
  const got = readFileSync(marker, "utf8").split("\n");
  for (const line of ["AGENT_VAULT_PROXY=now", "PASEO_AGENT_ID=a1"]) assert.ok(got.includes(line), line);
  for (const name of ["AGENT_VAULT_CA_FILE", "ANTHROPIC_", "LD_PRELOAD", TICKET_ENV, "AGENTBOX_SERVICES"])
    assert.ok(!got.some((line) => line.startsWith(name)), name);
});

test("OS6: TZ is named in every wrap, and the Switchboard badge too unless the daemon's environment holds one: their values come later", () => {
  const envs: Array<Record<string, string>> = [
    {},
    { AGENT_VAULT_PROXY: "p" },
    { TZ: "Europe/Berlin", [BADGE_VARIABLE]: "b" },
  ];
  for (const env of envs) {
    const names = wrapEnvNames(env, {}, CLAUDE)!;
    assert.ok(names.includes("TZ"), JSON.stringify(env));
    assert.ok(names.includes(BADGE_VARIABLE), JSON.stringify(env));
    assert.equal(new Set(names).size, names.length, `each name once: ${JSON.stringify(env)}`);
    // The starter would find the daemon's badge where the part set none: never named then.
    const daemons = wrapEnvNames(env, { [BADGE_VARIABLE]: "daemon" }, CLAUDE)!;
    assert.ok(daemons.includes("TZ"), JSON.stringify(env));
    assert.ok(!daemons.includes(BADGE_VARIABLE), JSON.stringify(env));
  }
});

/** The kinds of start, each with a workspace. */
const CLAUDE = { kind: "claude", workspace: true } as const;
const AGENT = { kind: "agent", workspace: true } as const;
const TERMINAL = { kind: "terminal", workspace: true } as const;
const COMMAND = { kind: "command", workspace: true } as const;
const SERVICE = { kind: "service", workspace: true } as const;
const NEUTRAL = { kind: "neutral", workspace: false } as const;

/** What Paseo and the Agent SDK set for Claude once the hook has run, in Paseo 0.23.0. */
const CLAUDE_LATE = {
  CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "true",
  CLAUDE_AGENT_SDK_VERSION: "0.3.354",
  CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
  CLAUDE_CODE_SDK_READS_SESSION_STATE: "1",
  BUN_ENABLE_CRASH_REPORTING: "0",
};

/** The variables of the command the starter runs for a start whose hook saw `hooked` and Paseo then set `late`. */
function reaching(
  start: Parameters<typeof wrapEnvNames>[2],
  late: Record<string, string>,
  { hooked = {}, daemon = {} }: { hooked?: Record<string, string>; daemon?: Record<string, string> } = {},
): Record<string, string> {
  const b = box();
  const marker = join(b.dir, "env");
  Object.assign(b.env, daemon, hooked, late);
  const names = wrapEnvNames(hooked, daemon, start)!;
  const out = run(b, argv(b, ["sh", "-c", `env > '${marker}'`], { env: names }));
  assert.equal(out.status, 0, out.stderr);
  for (const { argv: args } of b.runs())
    assert.ok(!args.some((arg) => /^--env=.*=/.test(arg)), "no value in an argument");
  return Object.fromEntries(
    readFileSync(marker, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

test("OS10 B165: what the Agent SDK and Paseo set for Claude after the hook reaches the box, and no other kind of start", () => {
  const got = reaching(CLAUDE, CLAUDE_LATE);
  for (const [name, value] of Object.entries(CLAUDE_LATE)) assert.equal(got[name], value, name);
  for (const start of [AGENT, TERMINAL, SERVICE, COMMAND, NEUTRAL]) {
    const other = reaching(start, CLAUDE_LATE);
    for (const name of Object.keys(CLAUDE_LATE)) assert.equal(other[name], undefined, `${start.kind}: ${name}`);
  }
});

test("OS10 B165: a value of another form does not reach the box, whoever set it", () => {
  const foreign = Object.fromEntries(Object.keys(CLAUDE_LATE).map((name) => [name, "/home/daemon/x"]));
  const got = reaching(CLAUDE, {}, { daemon: foreign });
  for (const name of Object.keys(foreign)) assert.equal(got[name], undefined, name);
  const terminal = reaching(
    TERMINAL,
    {},
    { daemon: { TERM: "screen", TERM_PROGRAM: "x", COLORTERM: "x", COLORFGBG: "x" } },
  );
  for (const name of ["TERM", "TERM_PROGRAM", "COLORTERM", "COLORFGBG"]) assert.equal(terminal[name], undefined, name);
});

test("OS10 B165: what Paseo says of its terminal's colors reaches a terminal and a service, and no other kind of start", () => {
  // Up to Paseo 0.23.3, and from 0.23.4 on.
  const releases: Array<Record<string, string>> = [
    { TERM_PROGRAM: "kitty" },
    { TERM_PROGRAM: "paseo", COLORTERM: "truecolor" },
  ];
  for (const colors of releases) {
    for (const start of [TERMINAL, SERVICE]) {
      const got = reaching(start, colors);
      for (const [name, value] of Object.entries(colors)) assert.equal(got[name], value, `${start.kind}: ${name}`);
    }
    for (const start of [CLAUDE, AGENT, COMMAND, NEUTRAL]) {
      const got = reaching(start, colors);
      for (const name of Object.keys(colors)) assert.equal(got[name], undefined, `${start.kind}: ${name}`);
    }
  }
});

test("OS10 B165: an empty TZ of the daemon, UTC to its programs, reaches the box as it is", () => {
  assert.equal(reaching(TERMINAL, {}, { daemon: { TZ: "" } }).TZ, "");
});

test("OS10 B165: a path or an id reaches its kind of start, and never the daemon's own", () => {
  const worktree = {
    PASEO_SOURCE_CHECKOUT_PATH: "/projects/shop",
    PASEO_ROOT_PATH: "/projects/shop",
    PASEO_WORKTREE_PATH: "/worktrees/shop/x",
    PASEO_BRANCH_NAME: "x",
    PASEO_WORKTREE_PORT: "4711",
  };
  const identity = { PASEO_AGENT_ID: "agent-1", PASEO_AGENT_CWD: "/projects/shop", PASEO_WORKSPACE_ID: "ws-1" };
  const colors = { TERM: "xterm-256color", TERM_PROGRAM: "kitty", COLORFGBG: "15;0", PASEO_WORKSPACE_ID: "ws-1" };
  const port = { PASEO_SCRIPTNAME: "web", PASEO_WORKSPACE_ID: "ws-1" };
  const cases = [
    [CLAUDE, identity],
    [AGENT, identity],
    [TERMINAL, { ...worktree, ...colors }],
    [SERVICE, { ...worktree, ...colors }],
    [COMMAND, { ...worktree, ...port }],
  ] as const;
  const all = { ...worktree, ...identity, ...colors, ...port };
  const ids = { ...worktree, ...identity, ...port };
  for (const [start, own] of cases) {
    const got = reaching(start, all);
    for (const name of Object.keys(all))
      assert.equal(got[name], (own as Record<string, string>)[name], `${start.kind}: ${name}`);
    const held = reaching(start, {}, { daemon: ids });
    for (const name of Object.keys(ids)) assert.equal(held[name], undefined, `${start.kind}: the daemon's ${name}`);
  }
  assert.equal(reaching({ ...TERMINAL, workspace: false }, all).PASEO_WORKSPACE_ID, undefined);
});

test("OS10 B165: no token, key or omitted name reaches the box at any kind of start; the starter takes no name outside the table", () => {
  const secret = {
    PASEO_ACTIVITY_TOKEN: SECRET,
    PASEO_TERMINAL_ACTIVITY_URL: SECRET,
    ANTHROPIC_API_KEY: SECRET,
    CLAUDE_CODE_OAUTH_TOKEN: SECRET,
    OPENAI_API_KEY: SECRET,
    CLAUDE_CONFIG_DIR: SECRET,
    CODEX_HOME: SECRET,
    PASEO_SERVICE_WEB: SECRET,
    PASEO_SERVICE_web_PORT: SECRET,
    PASEO_SERVICE__PORT: SECRET,
    INVENTED: SECRET,
  };
  for (const start of [CLAUDE, AGENT, TERMINAL, SERVICE, COMMAND, NEUTRAL])
    for (const given of [{ hooked: secret }, { daemon: secret }]) {
      const got = reaching(start, secret, given);
      for (const name of Object.keys(secret)) assert.equal(got[name], undefined, `${start.kind}: ${name}`);
    }
  for (const name of Object.keys(secret)) {
    const b = box();
    assert.equal(run(b, argv(b, ["true"], { env: [name] })).status, 2, name);
    assert.deepEqual(b.runs(), []);
  }
});

test("OS10 B165: a start without a hook names only the time zone", () => {
  assert.deepEqual(wrapEnvNames({}, {}, NEUTRAL), ["TZ"]);
});

test("OS10 B165: the own starter holds server/start-env.mjs as it is, and every row says what it is for", () => {
  assert.equal(START_ENV_SOURCE, readFileSync(join(ROOT, "server", "start-env.mjs"), "utf8"));
  assert.equal(OWN_STARTER_SOURCE.split(START_ENV_SOURCE).length, 2, "once");
  for (const name of [ACCOUNT_ENV, BADGE_VARIABLE, "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"])
    assert.ok(startEnvRow(name)?.starts.length, name);
  const names = START_ENV.map((row) => row.name);
  assert.equal(new Set(names).size, names.length, "each name once");
  for (const row of START_ENV) {
    assert.ok(row.why.length > 0, row.name);
    assert.equal(startEnvRow(row.name.replace("*", "1")), row, row.name);
  }
});

/** The time zone Node finds on this machine without `TZ`: the one of `/etc/localtime`. */
function hostZone(): string {
  const out = spawnSync(
    process.execPath,
    ["-e", "process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone)"],
    {
      env: { PATH: `${nodeFolder()}:/usr/bin:/bin` },
      encoding: "utf8",
    },
  );
  return out.stdout;
}

test("OS6: the starter passes a named variable only when its own environment holds it; the badge reaches the box when set, TZ always: its own, or else the host's zone", () => {
  const b = box();
  const marker = join(b.dir, "ran");
  const names = ["AGENT_VAULT_PROXY", "TZ", BADGE_VARIABLE];
  const script = `printf '%s|%s|%s' "$TZ" "\${${BADGE_VARIABLE}-unset}" "$AGENT_VAULT_PROXY" > ${marker}`;
  const without = run(b, argv(b, ["sh", "-c", script], { env: names }));
  assert.equal(without.status, 0, without.stderr);
  assert.ok(hostZone() !== "", "Node names the host's zone");
  assert.equal(readFileSync(marker, "utf8"), `${hostZone()}|unset|${SECRET}`);
  assert.deepEqual(
    b.runs()[1]!.argv.filter((arg) => arg.startsWith("--env=")),
    ["--env=AGENT_VAULT_PROXY", "--env=TZ"],
    "no name Podman would find unset",
  );
  b.env.TZ = "Pacific/Chatham";
  b.env[BADGE_VARIABLE] = SECRET;
  const set = run(b, argv(b, ["sh", "-c", script], { env: names }));
  assert.equal(set.status, 0, set.stderr);
  assert.equal(readFileSync(marker, "utf8"), `Pacific/Chatham|${SECRET}|${SECRET}`);
  for (const { argv: a } of b.runs()) assert.ok(!a.some((arg) => arg.includes(SECRET)), a.join(" "));
});

/** The creation marker of `b`'s box (`server/box-lock.ts`), as the creation job writes it: its pid, or `missing`. */
function creating(b: Box, content: string, ageMs = 0): void {
  mkdirSync(b.state, { recursive: true });
  const file = join(b.state, CREATING_FILE);
  writeFileSync(file, content);
  if (ageMs > 0) {
    const then = new Date(Date.now() - ageMs);
    utimesSync(file, then, then);
  }
}

/** A starter run in the background, with its error output collected. */
function background(b: Box, args: string[]): { child: ChildProcess; stderr: () => string } {
  const child = spawn(process.execPath, args, { env: b.env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  return { child, stderr: () => stderr };
}

test("OS7: while the box is being created, two starters each say so once, wait for the job and run nothing; once it ends done both go in", async () => {
  const b = box();
  creating(b, ME);
  const starters = [background(b, argv(b, ["true"])), background(b, argv(b, ["true"]))];
  const said = `Agentbox: ${OWN_STARTER_SENTENCES.creating}\n`;
  await until(() => starters.every((s) => s.stderr() === said), "both say the box is being created");
  assert.deepEqual(b.runs(), [], "no Podman while the job runs");
  assert.equal(sessions(b).length, 2, "each holds the box shared while it waits");
  rmSync(join(b.state, CREATING_FILE));
  for (const s of starters) assert.equal(await ended(s.child), 0, s.stderr());
  assert.deepEqual(
    b
      .runs()
      .map((r) => r.argv[0])
      .sort(),
    // For each its start, its session and the look at its end that nothing of it runs on (OS4).
    ["exec", "exec", "exec", "exec", "start", "start"],
  );
  for (const s of starters) assert.equal(s.stderr(), said, "said once");
  assert.deepEqual(sessions(b), []);
});

test("OS7: a creation that fails while starters wait refuses both: the one sentence, nothing run in the box", async () => {
  const b = box();
  creating(b, ME);
  const starters = [background(b, argv(b, ["true"])), background(b, argv(b, ["true"]))];
  await until(() => starters.every((s) => s.stderr() !== ""), "both wait");
  creating(b, CREATE_MISSING);
  for (const s of starters) {
    assert.equal(await ended(s.child), 1);
    assert.equal(
      s.stderr(),
      `Agentbox: ${OWN_STARTER_SENTENCES.creating}\nAgentbox: ${OWN_STARTER_SENTENCES.created}\n`,
    );
  }
  assert.deepEqual(b.runs(), []);
  assert.deepEqual(sessions(b), []);
});

test("B314 OS3: a box whose preview port another program holds starts nothing; the sentence names that port, one of the boxes', and says where the box gets another one", () => {
  const words = (port: number | string) =>
    `Error: pasta failed with exit code 1:\nFailed to bind port ${port} (Address already in use) for option (-t 127.0.0.1/${port})\nSECRET-77`;
  const [first, further, older] = [27500, MORE_PREVIEW_PORTS.first + 1, OLDER_PREVIEW_PORTS.first];
  for (const [said, port] of [
    [words(first), first],
    [words(further), further],
    [words(older), older],
    // Named without its number, or with one no box has: the box's first one.
    ["Error: address already in use", 27503],
    [words(8080), 27503],
  ] as const) {
    const b = box();
    mkdirSync(b.state, { recursive: true });
    writeFileSync(join(b.state, RECORD_FILE), JSON.stringify({ port: 27503, project: b.work, worktrees: null }));
    writeFileSync(join(b.dir, "podman-start-error"), said);
    const out = run(b, argv(b, ["true"]));
    assert.equal(out.status, 1);
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.portInUse.replace("<port>", String(port))}\n`);
    assert.deepEqual(sessions(b), []);
    assert.ok(!readdirSync(b.state).some((file) => file.startsWith("start-errors")), "nothing Podman said is kept");
  }
  assert.match(OWN_STARTER_SENTENCES.portInUse, /Boxes tab and choose Set Up Again…/);
  assert.match(OWN_STARTER_SENTENCES.portInUse, /row in the Boxes tab.*for a project under More/, "where it stands");
  // Any other error of Podman's is the sentence as before.
  const b = box();
  writeFileSync(join(b.dir, "podman-start-error"), "Error: no space left on device");
  assert.equal(run(b, argv(b, ["true"])).stderr, `Agentbox: ${OWN_STARTER_SENTENCES.start}\n`);
});

test("B314: a creation for a start that left the box its taken preview port refuses the start with the sentence that names it", async () => {
  const b = box();
  creating(b, createPortTaken(27500));
  const out = run(b, argv(b, ["true"]));
  assert.deepEqual(
    [out.status, out.stderr],
    [1, `Agentbox: ${OWN_STARTER_SENTENCES.madePortTaken.replace("<port>", "27500")}\n`],
  );
  assert.match(OWN_STARTER_SENTENCES.madePortTaken, /choose Create Box/);
  assert.equal(await creationMark(b.state), "missing", "the next start tries again");
  assert.deepEqual(b.runs(), []);
});

test("B150: a creation whose image build failed refuses the start with the sentence that says so and where to build it", async () => {
  const b = box();
  creating(b, CREATE_IMAGE_FAILED);
  const out = run(b, argv(b, ["true"]));
  assert.equal(out.status, 1);
  assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.imageFailed}\n`);
  assert.match(OWN_STARTER_SENTENCES.imageFailed, /could not be built.*press Build Image/);
  assert.equal(await creationMark(b.state), "missing", "the box still counts as missing");
  assert.deepEqual(b.runs(), []);
});

test("B191: a box not made as the user never agreed to the image build refuses the start with the sentence that leads to Build Image", async () => {
  const b = box();
  creating(b, CREATE_NOT_ALLOWED);
  const out = run(b, argv(b, ["true"]));
  assert.equal(out.status, 1);
  assert.equal(out.stderr, `${BUILD_IMAGE_FIRST}\n`);
  assert.match(BUILD_IMAGE_FIRST, /Open the Boxes tab and press Build Image/);
  assert.equal(await creationMark(b.state), "missing", "the box still counts as missing");
  assert.deepEqual(b.runs(), []);
});

test("B105: a creation that pasta refused as too old refuses the start with the sentence naming pasta and its least release", async () => {
  const b = box();
  creating(b, CREATE_PASTA_TOO_OLD);
  const out = run(b, argv(b, ["true"]));
  assert.equal(out.status, 1);
  assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.pasta}\n`);
  assert.match(OWN_STARTER_SENTENCES.pasta, /pasta \(the package passt\).*after 9 April 2025/);
  assert.equal(await creationMark(b.state), "missing", "the next start creates the box again");
  assert.deepEqual(b.runs(), []);
});

test("OS7: a creation that failed before, or whose job is gone or its pid used again, refuses the start at once; the plugin reads each such mark as missing", async () => {
  const b = box();
  creating(b, ME);
  assert.equal(await creationMark(b.state), "running", "the plugin and the starter read a live mark alike");
  // A pid alone, or one a live process of another start time has now: the mark of a creation cut off, never one running.
  for (const content of [CREATE_MISSING, "999999999 1", "", String(process.pid), REUSED]) {
    creating(b, content);
    const out = run(b, argv(b, ["true"]));
    assert.equal(out.status, 1, content);
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.created}\n`, content);
    assert.equal(await creationMark(b.state), "missing", content);
  }
  assert.deepEqual(b.runs(), []);
  assert.deepEqual(sessions(b), []);
});

test("OS7: the wait has a fixed limit: a job that runs past it refuses the start", () => {
  const b = box();
  creating(b, ME, CREATE_WAIT_MS + 1000);
  const out = run(b, argv(b, ["true"]));
  assert.equal(out.status, 1);
  assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.waited}\n`);
  assert.deepEqual(b.runs(), []);
  // The job ends first, also when it builds the image (B150).
  assert.ok(CREATE_WAIT_MS > BUILT_IN_NEW_TIMEOUT_MS, "longer than the job may run, its image build included");
  assert.ok(CREATE_WAIT_MS <= BUILT_IN_NEW_TIMEOUT_MS + 5 * 60_000, "and not much longer");
});

test("OS7: a starter that waits for the box and loses its parent, or gets a signal, ends without a session", async () => {
  const b = box();
  creating(b, ME);
  const s = background(b, argv(b, ["true"]));
  await until(() => s.stderr() !== "", "it waits");
  s.child.kill("SIGTERM");
  assert.notEqual(await ended(s.child), 0);
  assert.deepEqual(sessions(b), []);
  assert.deepEqual(b.runs(), []);
});

/** The variables Paseo puts into a service's request, for a service `web` at `port` beside one `api`. */
const serviceEnv = (port: number | string) => ({
  HOST: "127.0.0.1",
  PASEO_PORT: String(port),
  PASEO_URL: `http://localhost:${port}`,
  PASEO_SERVICE_WEB_PORT: String(port),
  PASEO_SERVICE_WEB_URL: `http://localhost:${port}`,
  PASEO_SERVICE_API_PORT: "4712",
  PASEO_SERVICE_API_URL: "http://localhost:4712",
});

const listening = (server: Server, port = 0, host = "127.0.0.1") =>
  new Promise<number>((done, failed) => {
    server.once("error", failed);
    server.listen(port, host, () => done((server.address() as AddressInfo).port));
  });

/** Podman's box list: each box with its preview port, null for one without a preview. */
const boxList = (b: Box, ports: Record<string, number | null>, more: readonly number[] = []) =>
  writeFileSync(
    join(b.dir, "podman-ps"),
    JSON.stringify(
      Object.entries(ports).map(([name, port]) => ({
        Names: [containerName(name)],
        Labels: {
          ...(port === null ? {} : { [PREVIEW_PORT_LABEL]: String(port) }),
          ...(more.length === 0 ? {} : { [MORE_PREVIEW_PORTS_LABEL]: more.join(",") }),
        },
      })),
    ),
  );

/** A service's start at `port` that runs `command`; in the box it is reached at `inBox`. */
async function service(inBox: number, command = (file: string) => waiting(file), at?: number) {
  const b = box();
  const port = at ?? (await freeServicePort());
  boxList(b, { shop: 47_100, other: 47_101 });
  writeFileSync(join(b.dir, "podman-port"), String(inBox));
  Object.assign(b.env, serviceEnv(port));
  const pidFile = join(b.dir, "session-pid");
  const started = background(b, argv(b, command(pidFile), { env: Object.keys(serviceEnv(port)), servicePort: port }));
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"), `the session runs`).catch(
    (error: unknown) => {
      throw new Error(`${String(error)}: ${started.stderr()}`);
    },
  );
  return { b, port, session: Number(readFileSync(pidFile, "utf8")), ...started };
}

/** Sends `data` to `port`, ends its side and gives all that comes back; null when the connection breaks. */
const exchange = (port: number, data: Buffer) =>
  new Promise<Buffer | null>((done) => {
    const parts: Buffer[] = [];
    const socket = connect({ port, host: "127.0.0.1" });
    socket.on("data", (part: Buffer) => parts.push(part));
    socket.on("error", () => done(null));
    socket.on("close", () => done(Buffer.concat(parts)));
    socket.end(data);
  });

/** Echoes each connection, and says goodbye once the other side has ended its own. */
const echo = () =>
  createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => {});
    socket.on("end", () => socket.end("bye"));
    socket.pipe(socket, { end: false });
  });

/** Whether a helper of the forwarding to `inBox` runs. */
const helping = (inBox: number) =>
  readdirSync("/proc")
    .filter((name) => /^[0-9]+$/.test(name))
    .some((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(
          `\nserviceRelayInBox(${inBox}, process, setInterval);`,
        );
      } catch {
        return false;
      }
    });

test("OS12 B160: a service gets its own names, by the rule and from its request alone; no other start does", () => {
  const request = serviceEnv(4711);
  const names = Object.keys(request);
  const odd = { PASEO_SERVICE_WEB: "x", PASEO_SERVICE_web_PORT: "x", PASEO_SERVICE__PORT: "x", PASEO_PORTS: "x" };
  const named = (start: Parameters<typeof wrapEnvNames>[2], env = {}, daemon = {}) =>
    wrapEnvNames(env, daemon, start)!.filter((name) => name in request || name in odd);
  assert.deepEqual(named(SERVICE, { ...request, ...odd }, request).sort(), [...names].sort());
  assert.deepEqual(named(SERVICE, { PASEO_PORT: "4711" }, request), ["PASEO_PORT"], "never the daemon's");
  for (const start of [CLAUDE, AGENT, TERMINAL, COMMAND, NEUTRAL])
    assert.deepEqual(named(start, request, request), [], start.kind);
});

test("OS12 B160: a forwarded port is a whole number from 1024 to 65535, and the one in the service's variables", () => {
  assert.deepEqual(SERVICE_PORTS, { first: 1024, last: 65535 });
  for (const good of ["1024", "4711", "65535"]) assert.equal(servicePort(good), Number(good));
  for (const bad of [
    "",
    "0",
    "80",
    "1023",
    "65536",
    "99999",
    "04711",
    "4711.5",
    " 4711",
    "4711\n",
    "1e4",
    "x",
    undefined,
  ])
    assert.equal(servicePort(bad), null, String(bad));
  for (const [option, env] of [
    ["80", "80"],
    ["4711", "4712"],
    ["4711", undefined],
  ] as const) {
    const b = box();
    if (env !== undefined) b.env.PASEO_PORT = env;
    const out = run(b, argv(b, ["true"], { servicePort: Number(option) }));
    assert.deepEqual([out.status, b.runs()], [2, []], `${option} ${env}`);
  }
});

test("OS12 B160: connections to the service's port reach the service in the box, many at once and large, each side ending on its own, through one helper", async () => {
  const inBox = echo();
  const s = await service(await listening(inBox));
  try {
    const sent = Array.from({ length: 12 }, (_, i) => randomBytes(i === 0 ? 6_000_000 : 50_000 + i));
    const got = await Promise.all(sent.map((data) => exchange(s.port, data)));
    got.forEach((data, i) => assert.ok(data?.equals(Buffer.concat([sent[i]!, Buffer.from("bye")])), `connection ${i}`));
    const helpers = s.b.runs().filter((r) => r.argv.includes("node"));
    assert.equal(helpers.length, 1);
    assert.deepEqual(helpers[0]!.argv.slice(0, 5), [
      "exec",
      "-i",
      "--user=1000:1000",
      "--workdir=/",
      containerName("shop"),
    ]);
    assert.equal(helpers[0]!.env.PASEO_PORT, undefined, "the helper gets no variable of the session");
  } finally {
    s.child.kill("SIGTERM");
    await ended(s.child);
    inBox.close();
  }
});

test("OS12 B160: HTTP and a connection upgraded to WebSocket go through, both ways", async () => {
  const http = createHttpServer((_, res) => res.end("page"));
  http.on("upgrade", (_, socket: Socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (data: Buffer) => socket.write(`<${data.toString()}>`));
  });
  const s = await service(await listening(http));
  const socket = connect({ port: s.port, host: "127.0.0.1" });
  try {
    assert.equal(await (await fetch(`http://127.0.0.1:${s.port}/`)).text(), "page");
    let text = "";
    socket.setEncoding("utf8").on("data", (part: string) => (text += part));
    socket.write("GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    await until(() => text.includes("\r\n\r\n"), "the upgrade");
    socket.write("one");
    await until(() => text.endsWith("<one>"), "the first answer");
    socket.write("two");
    await until(() => text.endsWith("<two>"), "the second answer");
  } finally {
    socket.destroy();
    s.child.kill("SIGTERM");
    await ended(s.child);
    http.closeAllConnections();
    http.close();
  }
});

test("OS12 B160: while the service does not listen a connection ends and the port stays; once it listens the next goes through, also on ::1 alone, and after its helper was killed", async (t) => {
  const inBox = await freeServicePort();
  const s = await service(inBox);
  const answer = Buffer.from("hibye");
  try {
    assert.notDeepEqual(await exchange(s.port, Buffer.from("hi")), answer);
    const late = echo();
    await listening(late, inBox);
    assert.deepEqual(await exchange(s.port, Buffer.from("hi")), answer);
    await new Promise((done) => late.close(done));
    const six = echo();
    const has6 = await listening(six, inBox, "::1").then(
      () => true,
      () => false,
    );
    if (has6) assert.deepEqual(await exchange(s.port, Buffer.from("hi")), answer, "on ::1");
    else t.diagnostic("no IPv6 here");
    six.close();
    const again = echo();
    await listening(again, inBox);
    spawnSync("pkill", ["-f", `serviceRelayInBox\\(${inBox},`]);
    await until(() => !helping(inBox), "the helper is gone");
    await until(async () => (await exchange(s.port, Buffer.from("hi")))?.equals(answer) === true, "a new helper");
    again.close();
  } finally {
    s.child.kill("SIGTERM");
    await ended(s.child);
  }
});

test("OS12 B160: a taken port, a preview port not the box's own and an unreadable box list start nothing in the box, and the other listener keeps its connections", async () => {
  const other = echo();
  const taken = await listening(other, await freeServicePort());
  const said = (key: "portTaken" | "previewPort", port: number) =>
    `Agentbox: ${OWN_STARTER_SENTENCES[key].replace("<port>", String(port))}\n`;
  const unread = `Agentbox: ${OWN_STARTER_SENTENCES.previewUnread}\n`;
  for (const [port, list, sentence] of [
    [taken, { shop: 47_100 }, said("portTaken", taken)],
    // Another box's, also one of the older range, and one no box has a container for: the next box made may get it.
    [27_501, { shop: 47_100, other: 27_501 }, said("previewPort", 27_501)],
    [47_101, { shop: 47_100, other: 47_101 }, said("previewPort", 47_101)],
    [PREVIEW_PORTS.first, { shop: 47_100 }, said("previewPort", PREVIEW_PORTS.first)],
    [PREVIEW_PORTS.last, { shop: 47_100 }, said("previewPort", PREVIEW_PORTS.last)],
    // The further ones too (B197), of whichever box they are.
    [MORE_PREVIEW_PORTS.first, { shop: 47_100 }, said("previewPort", MORE_PREVIEW_PORTS.first)],
    [MORE_PREVIEW_PORTS.last, { shop: 47_100 }, said("previewPort", MORE_PREVIEW_PORTS.last)],
    [4711, null, unread],
    [4711, { other: 47_101 }, unread],
  ] as const) {
    const b = box();
    if (list !== null) boxList(b, list);
    Object.assign(b.env, serviceEnv(port));
    const child = background(b, argv(b, ["true"], { env: ["PASEO_PORT"], servicePort: port }));
    assert.equal(await ended(child.child), 1);
    await until(() => child.stderr() === sentence, `the sentence "${sentence}", not "${child.stderr()}"`);
    assert.ok(!b.runs().some((r) => r.argv[0] === "exec"), "nothing ran in the box");
    assert.deepEqual(sessions(b), []);
  }
  assert.deepEqual(await exchange(taken, Buffer.from("hi")), Buffer.from("hibye"));
  other.close();
});

test("OS12 B205: a service the system gave a port of the older boxes' range starts as long as no box has it", async () => {
  let port = OLDER_PREVIEW_PORTS.last;
  while (!(await portFree(port))) port--;
  const inBox = echo();
  const s = await service(await listening(inBox), undefined, port);
  try {
    assert.deepEqual(await exchange(port, Buffer.from("hi")), Buffer.from("hibye"));
  } finally {
    s.child.kill("SIGTERM");
    await ended(s.child);
    inBox.close();
  }
});

test("OS12 B160: the box's own preview port is not forwarded, and HOST is 0.0.0.0 there; a box without a preview gets no listener, its variables, and the sentence that says so", async () => {
  const port = await freeServicePort();
  for (const [preview, host, stderr, more] of [
    [port, "0.0.0.0", "", []],
    // One of the box's further ones (B197).
    [47_100, "0.0.0.0", "", [27_100, port]],
    [null, "127.0.0.1", `Agentbox: ${OWN_STARTER_SENTENCES.noPreview}\n`, []],
  ] as const) {
    const b = box();
    boxList(b, { shop: preview }, more);
    Object.assign(b.env, serviceEnv(port));
    const marker = join(b.dir, "ran");
    // The service binds the port itself: with a listener of the starter it could not.
    const bind = `require("node:net").createServer().listen(+process.env.PASEO_PORT, "127.0.0.1", () => {
      require("node:fs").writeFileSync(process.argv[1], process.env.HOST + " " + process.env.PASEO_PORT); process.exit(0); })`;
    const names = Object.keys(serviceEnv(port));
    const out = run(b, argv(b, ["node", "-e", bind, marker], { env: names, servicePort: port }));
    assert.deepEqual([out.status, out.stderr], [0, stderr]);
    assert.equal(readFileSync(marker, "utf8"), `${host} ${port}`);
  }
});

test("OS12 B160: at any end of the starter the port is free, and its connections and its helper are gone; at a signal at once, before the session has ended", async () => {
  // A session that ignores the signals it is ended with, so it lives until the KILL after the grace.
  const deaf = (file: string) => ["sh", "-c", `trap "" HUP TERM; echo $$ > ${file}; while :; do sleep 0.1; done`];
  const quits = (file: string) => ["sh", "-c", `echo $$ > ${file}; while [ ! -e ${file}.quit ]; do sleep 0.05; done`];
  for (const [what, command, end] of [
    ["SIGTERM", deaf, (s: { child: ChildProcess }) => s.child.kill("SIGTERM")],
    ["SIGHUP", waiting, (s: { child: ChildProcess }) => s.child.kill("SIGHUP")],
    ["SIGKILL", waiting, (s: { child: ChildProcess }) => s.child.kill("SIGKILL")],
    ["the session's end", quits, (s: { b: Box }) => writeFileSync(join(s.b.dir, "session-pid.quit"), "")],
  ] as const) {
    const inBox = echo();
    const target = await listening(inBox);
    const s = await service(target, command);
    const open = connect({ port: s.port, host: "127.0.0.1" });
    open.on("error", () => {});
    const closed = new Promise((done) => open.on("close", done));
    open.write("hi");
    await new Promise((done) => open.once("data", done));
    assert.ok(helping(target), what);
    end(s);
    await until(() => portFree(s.port), `${what}: the port is free`, { timeoutMs: 4000, everyMs: 10 });
    if (what === "SIGTERM") assert.ok(alive(s.session), "the session still runs");
    await closed;
    await until(() => !helping(target), `${what}: the helper is gone`, { timeoutMs: 10_000 });
    await ended(s.child);
    await until(() => !alive(s.session), `${what}: the session is gone`, { timeoutMs: 10_000 });
    inBox.close();
  }
});

/**
 * The program of a helper that, once the first connection is opened, writes the frames `frames` lists, which break the
 * rules: `id` is that connection's number.
 */
const brokenHelper = (frames: string) => `
const frame = (type, id, data, length = data.length) => {
  const head = Buffer.alloc(9);
  head[0] = type; head.writeUInt32BE(id, 1); head.writeUInt32BE(length, 5);
  return Buffer.concat([head, data]);
};
process.stdin.once("data", (data) => { const id = data.readUInt32BE(1); process.stdout.write(Buffer.concat([${frames}])); });
process.stdin.on("end", () => process.exit(0)).resume();`;

test("OS12 B160: a helper that breaks the frames' rules loses its connections, never the port or the starter, and connections past the limit are closed", async () => {
  for (const frames of [
    "frame(1, id + 1, Buffer.alloc(0))",
    "frame(9, id, Buffer.alloc(0))",
    "frame(2, id, Buffer.alloc(0), 0xffffffff)",
    "frame(5, id, Buffer.alloc(1))",
    "frame(3, id, Buffer.alloc(0)), frame(2, id, Buffer.alloc(1))",
  ]) {
    let starts = 0;
    const port = await freeServicePort();
    const forward = await forwardService(
      port,
      () => {
        starts++;
        return spawn(process.execPath, ["-e", brokenHelper(frames)], { stdio: ["pipe", "pipe", "ignore", "pipe"] });
      },
      setInterval,
    );
    assert.ok(forward);
    for (const _ of [1, 2]) await exchange(port, Buffer.from("hi"));
    assert.equal(starts, 2, frames);
    forward.close();
    assert.equal(await portFree(port), true);
  }
  const port = await freeServicePort();
  const silent = () => spawn(process.execPath, ["-e", brokenHelper("")], { stdio: ["pipe", "pipe", "ignore", "pipe"] });
  const forward = await forwardService(port, silent, setInterval);
  assert.ok(forward);
  let closed = 0;
  const sockets = Array.from({ length: SERVICE_CONNECTIONS_MAX + 3 }, () =>
    connect({ port, host: "127.0.0.1" })
      .on("error", () => {})
      .on("close", () => closed++)
      .resume(),
  );
  await until(() => closed === 3, "the connections past the limit are closed");
  forward.close();
  await until(() => closed === sockets.length, "all are closed at the end");
});

/** One frame, as server/service-forward.mjs writes them. */
const frame = (type: number, id: number, data = Buffer.alloc(0)) => {
  const head = Buffer.alloc(9);
  head[0] = type;
  head.writeUInt32BE(id, 1);
  head.writeUInt32BE(data.length, 5);
  return Buffer.concat([head, data]);
};

/** A connection to a forwarded port whose helper is the test: `output` is what the helper sends. */
async function byHand() {
  const port = await freeServicePort();
  const input = new PassThrough();
  const output = new PassThrough();
  const forward = await forwardService(
    port,
    () =>
      Object.assign(new EventEmitter(), {
        stdin: input,
        stdout: output,
        stdio: [input, output, null, new PassThrough()],
      }),
    setInterval,
  );
  assert.ok(forward);
  const client = connect({ port, host: "127.0.0.1" }).on("error", () => {});
  await until(() => input.readableLength > 0, "the connection is opened");
  return { forward, client, input, output, cut: () => input.destroyed };
}

test("OS12 B160: what a helper makes the starter keep is bounded: empty frames, many small ones for a slow client, and grants it never reads the data of end its connections", async () => {
  const empty = await byHand();
  empty.output.write(frame(2, 1));
  await until(empty.cut, "an empty frame ends it");
  empty.forward.close();

  // A client that does not read: once its buffers are full each small frame waits, and counts more than its data.
  const small = await byHand();
  small.client.pause();
  let sent = 0;
  const full = Buffer.concat([frame(2, 1, Buffer.alloc(65_536)), frame(2, 1, Buffer.alloc(1))]);
  while (!small.cut() && sent < 1000) {
    small.output.write(
      sent < 200 ? full : Buffer.concat(Array.from({ length: 100 }, () => frame(2, 1, Buffer.alloc(1)))),
    );
    sent++;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(small.cut(), "it ends");
  small.forward.close();
  small.client.destroy();

  // A helper that takes nothing, but grants more room again and again, while the client sends on.
  const grants = await byHand();
  const room = Buffer.alloc(4);
  room.writeUInt32BE(0xffffffff);
  const data = Buffer.alloc(1_000_000);
  const more = () => void (grants.cut() || grants.client.write(data, () => setImmediate(more)));
  more();
  let most = 0;
  await until(
    () => {
      for (let i = 0; i < 20; i++) grants.output.write(frame(5, 1, room));
      most = Math.max(most, grants.input.writableLength);
      return grants.cut();
    },
    "it ends",
    { timeoutMs: 20_000, everyMs: 1 },
  );
  assert.ok(most < 100_000_000, `${most} bytes waited`);
  grants.forward.close();
  grants.client.destroy();
});

test("OS12 B160: small pieces keep no more memory than they count: many of one byte for a client that does not take them, and the answers to a helper that does not read", async () => {
  // The flag for this process alone, so what is kept is measured and not what waits for a collection.
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const kept = async () => {
    for (let i = 0; i < 3; i++) {
      collect();
      await new Promise((resolve) => setImmediate(resolve));
    }
    return process.memoryUsage().arrayBuffers;
  };
  // Beside each piece a frame for a connection that is not there, which costs nothing and uses up what Node shares
  // among small buffers.
  const pieces = (n: number) =>
    Buffer.concat(
      Array.from({ length: n }, () => [frame(2, 1, Buffer.alloc(1)), frame(2, 9, Buffer.alloc(4000))]).flat(),
    );

  const slow = await byHand();
  slow.client.pause();
  let answers = 0;
  slow.input.on("data", () => answers++);
  // Until the system's buffers to the client are full: from then on nothing more is taken.
  let written = 0;
  let quiet = 0;
  await until(
    () => {
      if (written > answers) return ++quiet >= 10;
      quiet = 0;
      written++;
      slow.output.write(frame(2, 1, Buffer.alloc(65_536)));
      return false;
    },
    "the client's buffers are full",
    { timeoutMs: 20_000, everyMs: 20 },
  );
  let base = await kept();
  for (let i = 0; i < 10; i++) {
    slow.output.write(pieces(80));
    await new Promise((resolve) => setImmediate(resolve));
  }
  let grown = (await kept()) - base;
  assert.ok(!slow.cut(), "within what one connection may keep");
  assert.ok(grown < 1_000_000, `800 pieces of one byte keep ${grown} bytes`);
  slow.forward.close();
  slow.client.destroy();

  const deaf = await byHand();
  let taken = 0;
  deaf.client.on("data", (data: Buffer) => (taken += data.length));
  base = await kept();
  for (let i = 1; i <= 30; i++) {
    deaf.output.write(pieces(100));
    await until(() => taken === i * 100, "the client has them");
  }
  grown = (await kept()) - base;
  assert.ok(!deaf.cut(), "within what may wait for the helper");
  assert.ok(grown < 1_000_000, `3000 answers keep ${grown} bytes`);
  deaf.forward.close();
  deaf.client.destroy();
});

test("OS12 B160: the helper in the box ends when the starter says so, at its input's end, or once the starter is silent", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const helper = () => {
    const own = {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      ended: false,
      exit: () => void (own.ended = true),
    };
    serviceRelayInBox(4711, own as unknown as NodeJS.Process, setInterval);
    return own;
  };
  const told = helper();
  told.stdin.emit("data", frame(6, 0));
  assert.ok(told.ended, "told");
  const closed = helper();
  closed.stdin.emit("end");
  assert.ok(closed.ended, "the input's end");
  const silent = helper();
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(8000);
    silent.stdin.emit("data", frame(7, 0));
    assert.ok(!silent.ended, "a sign of life keeps it");
  }
  t.mock.timers.tick(12_000);
  assert.ok(silent.ended, "silence");
});

test("OS12 B160: no process of the forwarding stays on the host, whatever the helper does: after a broken frame, and after the starter's SIGKILL", async () => {
  for (const [what, program] of [
    ["a broken frame", "process.stdout.write(Buffer.alloc(9, 255)); setInterval(() => {}, 1000);"],
    ["SIGKILL", "setInterval(() => {}, 1000);"],
  ] as const) {
    const s = await service(1, (file) => waiting(file));
    writeFileSync(join(s.b.dir, "podman-node"), program);
    const pids = join(s.b.dir, "podman-node-pid");
    const socket = connect({ port: s.port, host: "127.0.0.1" }).on("error", () => {});
    const closed = new Promise((done) => socket.on("close", done).resume());
    await until(() => existsSync(pids) && readFileSync(pids, "utf8") !== "", "the helper runs");
    const helper = Number(readFileSync(pids, "utf8"));
    if (what === "SIGKILL") s.child.kill("SIGKILL");
    await closed;
    await until(() => !alive(helper), `${what}: Podman's exec is gone`, { timeoutMs: 10_000 });
    s.child.kill("SIGTERM");
    await ended(s.child);
    await until(() => !alive(s.session), "the session is gone", { timeoutMs: 10_000 });
  }
});

test("OS12 B160: the own starter holds server/service-forward.mjs as it is, and defines none of its names again", () => {
  assert.equal(
    SERVICE_FORWARD_SOURCE,
    readFileSync(join(ROOT, "server", "service-forward.mjs"), "utf8"),
    "server/service-forward-source.ts is made again with node scripts/starter-sources.mjs",
  );
  const parts = OWN_STARTER_SOURCE.split(SERVICE_FORWARD_SOURCE);
  assert.equal(parts.length, 2, "once");
  for (const [, name] of SERVICE_FORWARD_SOURCE.matchAll(/^(?:export )?(?:const|function) (\w+)/gm))
    assert.doesNotMatch(parts.join(""), new RegExp(`^\\s*(function|const|let|var|class) ${name}\\b`, "m"), name);
});
