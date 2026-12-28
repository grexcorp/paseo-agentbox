// scripts/locked.sh, the lock every session's heavy commands go through (CONTRIBUTING.md, the paragraph after the
// commands): run in a repository of its own, with a stand-in for scripts/free-memory.mjs that prints what the test
// wrote, so the real lock and the machine's memory play no part.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alive, PROCESS_START_MS, until } from "./harness";
import { tempDir } from "./temp-dir";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "locked.sh");
/** What the stand-in says one run may take, in MB. */
const NEED_MB = 2200;
/** The side-by-side runs scripts/locked.sh allows. */
const SLOTS = Number(/^SLOTS=(\d+)$/m.exec(readFileSync(SCRIPT, "utf8"))?.[1]);

function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const own = Object.entries(process.env).filter(([name]) => !/^(GIT_|AGENTBOX_LOCK_)/.test(name));
  return { ...Object.fromEntries(own), ...extra };
}

/** A command run through the lock: its process, what it wrote so far and its exit code once it ended. */
interface Run {
  child: ChildProcess;
  stderr: () => string;
  code: () => number | null;
}

/** The runs started, each the head of a process group of its own; what a red test left of them ends with the file. */
const groups: number[] = [];
after(() => {
  for (const pid of groups)
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Ended, as it should.
    }
});

/** A repository with scripts/locked.sh in it and `free` MB of memory by its stand-in. */
function repository(free = 100_000) {
  const root = tempDir("locked-script-");
  mkdirSync(join(root, "scripts"));
  const script = join(root, "scripts", "locked.sh");
  copyFileSync(SCRIPT, script);
  writeFileSync(
    join(root, "scripts", "free-memory.mjs"),
    'import { readFileSync, writeFileSync } from "node:fs";\n' +
      "const at = (name) => new URL(`../${name}`, import.meta.url);\n" +
      'writeFileSync(at("asked"), process.argv.slice(2).join(" "));\n' +
      `console.log(readFileSync(at("free"), "utf8") + " ${NEED_MB}");\n`,
  );
  writeFileSync(join(root, "free"), String(free));
  assert.equal(spawnSync("git", ["init", "-q", root], { env: environment() }).status, 0);

  const start = (args: string[], env: Record<string, string> = {}): Run => {
    const child = spawn(script, args, {
      cwd: root,
      env: environment(env),
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
    });
    groups.push(child.pid!);
    let text = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
    return { child, stderr: () => text, code: () => child.exitCode };
  };
  const path = (name: string) => join(root, name);
  return {
    path,
    start,
    /** A run that notes its pid in the file `name` once it is under way and goes on until `end(name)`. */
    hold: (name: string, options: string[] = []) =>
      start([
        ...options,
        "bash",
        "-c",
        'echo $$ >"$0.new" && mv "$0.new" "$0"; until [ -e "$0.end" ]; do sleep 0.05; done',
        path(name),
      ]),
    end: (name: string) => writeFileSync(path(`${name}.end`), ""),
    started: (name: string) => until(() => existsSync(path(name)), `the run ${name} is under way`),
    ended: (run: Run) => until(() => run.code() !== null, "the run ended"),
    run: (args: string[], env: Record<string, string> = {}, input = "") =>
      spawnSync(script, args, { cwd: root, env: environment(env), encoding: "utf8", input, timeout: 60_000 }),
  };
}

test("runs go side by side up to the slots, one more waits and says so, and starts once a slot is free", async () => {
  const repo = repository();
  const names = Array.from({ length: SLOTS }, (_, index) => `run-${index}`);
  const runs = names.map((name) => repo.hold(name));
  for (const name of names) await repo.started(name);
  const late = repo.hold("late");
  await until(() => late.stderr().includes(`${SLOTS} runs are under way, waiting`), "the late run waits");
  assert.equal(existsSync(repo.path("late")), false);
  repo.end("run-1");
  await repo.started("late");
  for (const name of [...names, "late"]) repo.end(name);
  for (const run of [...runs, late]) {
    await repo.ended(run);
    assert.equal(run.code(), 0, run.stderr());
  }
});

test("a run starts only when the memory not spoken for by the runs under way holds it", async () => {
  const repo = repository();
  const first = repo.hold("first");
  await repo.started("first");
  writeFileSync(repo.path("free"), "300");
  const second = repo.hold("second");
  await until(() => second.stderr().includes("only 300 MB of memory not spoken for, waiting"), "the second run waits");
  assert.equal(existsSync(repo.path("second")), false);
  // Asked with the pid of the run under way, whose child the command is.
  const [, pid] = /^pid:(\d+)$/.exec(readFileSync(repo.path("asked"), "utf8")) ?? [];
  const parent = spawnSync("ps", ["-o", "ppid=", "-p", readFileSync(repo.path("first"), "utf8").trim()]);
  assert.equal(parent.stdout.toString().trim(), pid);
  writeFileSync(repo.path("free"), "100000");
  await repo.started("second");
  repo.end("first");
  repo.end("second");
  await repo.ended(first);
  await repo.ended(second);
});

test("a run alone waits for the runs under way, and one that comes after it starts only when it has ended", async () => {
  const repo = repository();
  const before = repo.hold("before");
  await repo.started("before");
  const alone = repo.hold("alone", ["--alone"]);
  await until(() => alone.stderr().includes("waiting for the runs under way to end"), "the run alone waits");
  const after = repo.hold("after");
  await until(() => after.stderr().includes("other runs are ahead, waiting"), "the later run waits behind it");
  repo.end("before");
  await repo.started("alone");
  await until(() => after.stderr().includes("runs are under way, waiting"), "the later run sees no free slot");
  assert.equal(existsSync(repo.path("after")), false);
  repo.end("alone");
  await repo.started("after");
  repo.end("after");
  for (const run of [before, alone, after]) await repo.ended(run);
});

test("the one lock of the version before the slots is the first slot: a run beside it takes another, one alone waits", async () => {
  const repo = repository();
  mkdirSync(repo.path("tmp"));
  const old = spawn("flock", [repo.path("tmp/test.lock"), "bash", "-c", 'touch "$0"; read -r', repo.path("old")], {
    stdio: ["pipe", "ignore", "ignore"],
  });
  await repo.started("old");
  assert.equal(repo.run(["true"]).status, 0);
  assert.match(readFileSync(repo.path("asked"), "utf8"), /^pid:$/, "its need counts in full");
  const alone = repo.start(["--alone", "true"]);
  await until(() => alone.stderr().includes("waiting for the runs under way to end"), "the run alone waits");
  old.stdin.end("\n");
  await repo.ended(alone);
  assert.equal(alone.code(), 0);
});

test("a run alone that is ended while it waits leaves nothing taken", async () => {
  const repo = repository();
  const before = repo.hold("before");
  await repo.started("before");
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    const alone = repo.start(["--alone", "true"]);
    await until(() => alone.stderr().includes("waiting for the runs under way to end"), "the run alone waits");
    alone.child.kill(signal);
    await until(() => alone.child.signalCode === signal, "the run alone is ended");
    // Starts while the first run still goes on, so the door and the other slots are free again.
    assert.equal(repo.run(["true"]).status, 0);
  }
  assert.equal(before.code(), null);
  repo.end("before");
  await repo.ended(before);
});

test("a run over its time limit is ended with everything it started, says so and frees its slot", async () => {
  const repo = repository();
  const seconds = PROCESS_START_MS / 1000;
  // One program as any, one that ignores SIGTERM, and one in a group of its own that does too.
  const command =
    'sleep 600 & echo $! >"$0/plain"; (trap "" TERM; exec sleep 600) & echo $! >"$0/deaf"; ' +
    `setsid bash -c 'trap "" TERM; echo $$ >"$0/apart"; while :; do sleep 1; done' "$0" & wait`;
  const result = repo.run(["bash", "-c", command, repo.path(".")], { AGENTBOX_LOCK_SECONDS: String(seconds) });
  assert.equal(result.status, 124);
  assert.match(result.stderr, new RegExp(`ended after its time limit of ${seconds} s`));
  for (const name of ["plain", "deaf", "apart"])
    assert.equal(alive(Number(readFileSync(repo.path(name), "utf8"))), false, name);
  assert.equal(repo.run(["--alone", "true"]).status, 0);
});

test("a command that itself exits 124 or 137 is not said to have met the lock's limit", () => {
  const repo = repository();
  for (const code of [124, 137]) {
    const result = repo.run(["bash", "-c", `exit ${code}`]);
    assert.equal(result.status, code);
    assert.equal(result.stderr, "");
  }
});

test("the command gets none of the lock's descriptors, and a signal it does not catch still ends it", () => {
  const repo = repository();
  const listed = repo.run(["--alone", "bash", "-c", "ls -l /proc/$$/fd"]);
  assert.equal(listed.status, 0);
  assert.doesNotMatch(listed.stdout, /\.lock/);
  // A shell may ignore SIGINT for what it starts in the background; a test under the lock must see it as without the lock.
  assert.equal(repo.run(["bash", "-c", "kill -INT $$; echo ignored"]).stdout, "");
});

test("a signal to the whole group, also a second one, ends every program of the run, also one that ignores it", async () => {
  // Ctrl-C reaches the group once; a caller's `timeout` or an impatient one sends SIGTERM, perhaps twice.
  for (const signals of [["SIGINT"], ["SIGTERM"], ["SIGTERM", "SIGTERM", "SIGINT"]] as const) {
    const repo = repository();
    const command =
      '(trap "" TERM INT; exec sleep 600) & echo $! >"$0/child"; ' +
      'trap "" INT; echo $$ >"$0/new"; mv "$0/new" "$0/under-way"; while :; do sleep 0.1; done';
    const run = repo.start(["bash", "-c", command, repo.path(".")]);
    await repo.started("under-way");
    const pids = ["child", "under-way"].map((name) => Number(readFileSync(repo.path(name), "utf8")));
    for (const signal of signals) {
      process.kill(-run.child.pid!, signal);
      await until(() => !alive(pids[1]!), "the command itself is gone");
    }
    // Nobody else gets in before the last program of the run is gone.
    assert.equal(repo.run(["--alone", "true"]).status, 0);
    assert.deepEqual(
      pids.map((pid) => alive(pid)),
      [false, false],
      signals.join(),
    );
    await repo.ended(run);
    assert.notEqual(run.code(), 0);
  }
});

test("signals that keep coming to the whole group do not hide a program of the run that still goes on", async () => {
  for (const signal of ["SIGTERM", "SIGQUIT"] as const) {
    const repo = repository();
    const command =
      '(trap "" TERM INT QUIT; echo $BASHPID >"$0/new"; mv "$0/new" "$0/child"; exec sleep 600) & ' +
      'trap "" INT; while :; do sleep 0.1; done';
    const run = repo.start(["bash", "-c", command, repo.path(".")]);
    await repo.started("child");
    const group = -run.child.pid!;
    process.kill(group, "SIGTERM");
    // One after the other until the group is empty, so some fall into a look at what still runs.
    const ended = () => {
      try {
        return !process.kill(group, signal);
      } catch {
        return true;
      }
    };
    await until(ended, `${signal}: every program of the run is gone`, { everyMs: 1 });
    assert.equal(alive(Number(readFileSync(repo.path("child"), "utf8"))), false);
    assert.equal(repo.run(["--alone", "true"]).status, 0);
  }
});

test("a signal right after the run began is not lost", async () => {
  const repo = repository();
  // A supervisor that is slow between its first steps, so the signal surely falls between them.
  const script = repo.path("scripts/locked.sh");
  const begun = "  command=$!\n";
  const text = readFileSync(script, "utf8");
  assert.equal(text.split(begun).length, 2);
  writeFileSync(script, text.replace(begun, `${begun}  sleep 1\n`));
  const run = repo.hold("begun");
  await repo.started("begun");
  const named = () => Number(readFileSync(repo.path("tmp/test.lock"), "utf8"));
  await until(() => named() > 1, "the slot names its run");
  process.kill(named(), "SIGTERM");
  await repo.ended(run);
  assert.equal(run.code(), 143);
});

test("Ctrl-C ends a child in a group of its own too, however fast the command itself goes", async () => {
  const repo = repository();
  const slow = repo.path("scripts/locked.sh");
  // The script passes the signal on late, so the supervisor sees the command's end first.
  const passed = 'trap \'stopped=1; [ -z "$run" ] ||';
  const text = readFileSync(slow, "utf8");
  assert.equal(text.split(passed).length, 2);
  writeFileSync(slow, text.replace(passed, 'trap \'stopped=1; sleep 2; [ -z "$run" ] ||'));
  const command = `setsid bash -c 'echo $$ >"$0/new"; mv "$0/new" "$0/apart"; while :; do sleep 0.1; done' "$0" & wait`;
  const run = repo.start(["bash", "-c", command, repo.path(".")]);
  await repo.started("apart");
  process.kill(-run.child.pid!, "SIGINT");
  await repo.ended(run);
  assert.equal(alive(Number(readFileSync(repo.path("apart"), "utf8"))), false);
});

test("a signal to the lock ends the run; when the lock itself is killed, the run keeps its slot until it ends", async () => {
  const repo = repository();
  const stopped = repo.hold("stopped");
  await repo.started("stopped");
  const pid = Number(readFileSync(repo.path("stopped"), "utf8"));
  stopped.child.kill("SIGTERM");
  await repo.ended(stopped);
  assert.notEqual(stopped.code(), 0);
  assert.equal(alive(pid), false);

  const killed = repo.hold("killed");
  await repo.started("killed");
  killed.child.kill("SIGKILL");
  await until(() => killed.child.signalCode === "SIGKILL", "the lock is killed");
  const alone = repo.start(["--alone", "true"]);
  await until(() => alone.stderr().includes("waiting for the runs under way to end"), "its run still holds the slot");
  repo.end("killed");
  await repo.ended(alone);
  assert.equal(alone.code(), 0);
});

test("the command's exit code, output and input pass through, and a wrong call is refused", () => {
  const repo = repository();
  const result = repo.run(["bash", "-c", "cat; exit 7"], {}, "typed");
  assert.equal(result.status, 7);
  assert.equal(result.stdout, "typed");
  assert.equal(repo.run([]).status, 2);
  assert.equal(repo.run(["--alone"]).status, 2);
  assert.equal(repo.run(["true"], { AGENTBOX_LOCK_SECONDS: "5m" }).status, 2);
});

test("a command that locks again under the lock runs at once, but never alone inside a run beside others", () => {
  const repo = repository();
  const script = repo.path("scripts/locked.sh");
  assert.equal(repo.run([script, "true"]).status, 0);
  assert.equal(repo.run(["--alone", script, "--alone", "true"]).status, 0);
  const refused = repo.run([script, "--alone", "true"]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /start it without scripts\/locked\.sh before it/);
});
