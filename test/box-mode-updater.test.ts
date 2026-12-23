// box-mode/paseo-updater.mjs, the host user's side of Paseo's update button in box mode: what it takes, what it
// refuses, its limits. Run against a stand-in for npm (its registry is a table, its install copies the files the
// box-mode patch changes from the devDependency's @getpaseo/server) with the real apply-patch.mjs and allowlist, so it
// runs on any machine, offline. Through its user unit, with the real registry and Paseo's own button:
// test/box-mode/paseo-update.test.ts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { createUpdater, FLOOR, LIMITS, type UpdaterOptions } from "../box-mode/paseo-updater.mjs";
import { PATCHED_FILES, READ_FILES } from "./box-mode-install";
import { until } from "./harness";
import { tempDir } from "./temp-dir";

const ROOT = join(import.meta.dirname, "..");
const DEV_SERVER = join(ROOT, "node_modules", "@getpaseo", "server");
const INSTALLED = "0.23.6";
/** The stand-in registry: what `npm view @getpaseo/cli@<spec> version --json` prints; a missing spec is E404. */
const REGISTRY: Record<string, unknown> = {
  latest: "0.24.1",
  "0.24.1": "0.24.1",
  "0.23.6": "0.23.6",
  "0.23.0": "0.23.0",
  "0.18.0": "0.18.0",
  "0.24.2-nightly.20261219.1": "0.24.2-nightly.20261219.1",
};

const dirs: string[] = [];
const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

interface FakeNpm {
  /** Seconds the install waits before it writes anything. */
  installSleep?: number;
  /** The install leaves the allocator unpatchable (its anchor changed). */
  misfit?: boolean;
  /** Another table than REGISTRY. */
  registry?: Record<string, unknown>;
  /** The install starts a program that leaves npm's process group and keeps npm's output open (an install script). */
  escape?: boolean;
  /** The stand-in for worker-copy.mjs fails. */
  copyFails?: boolean;
}

/**
 * A Paseo install as npm -g lays it out under a new prefix, at INSTALLED, and a stand-in npm that logs each call to
 * `calls` (one JSON array per line). Returns the paths.
 */
function machine(fake: FakeNpm = {}) {
  const dir = tempDir("pn09-updater-");
  dirs.push(dir);
  chmodSync(dir, 0o755);
  const prefix = join(dir, "prefix");
  const cli = join(prefix, "lib", "node_modules", "@getpaseo", "cli");
  mkdirSync(cli, { recursive: true });
  writeFileSync(join(cli, "package.json"), JSON.stringify({ name: "@getpaseo/cli", version: INSTALLED }));
  const calls = join(dir, "calls");
  const done = join(dir, "install-done");
  const pid = join(dir, "install-pid");
  const escaped = join(dir, "escaped-pid");
  const npm = join(dir, "npm");
  const script = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
const registry = ${JSON.stringify(fake.registry ?? REGISTRY)};
const CLI = "@getpaseo/cli@";
const target = args.find((arg) => arg.startsWith(CLI)) ?? "";
const spec = target.slice(CLI.length);
if (args[0] === "view") {
  if (!(spec in registry)) {
    process.stderr.write("npm error code E404\\nnpm error 404 No match found for version " + spec + "\\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify(registry[spec]) + "\\n");
  process.exit(0);
}
if (args[0] === "install") {
  fs.writeFileSync(${JSON.stringify(pid)}, String(process.pid));
  if (${String(fake.escape === true)}) {
    const child = require("node:child_process").spawn("setsid", ["sleep", "30"], { stdio: ["ignore", "inherit", "inherit"] });
    fs.writeFileSync(${JSON.stringify(escaped)}, String(child.pid));
  }
  const prefix = args[args.indexOf("--prefix") + 1];
  const finish = () => {
    const cli = path.join(prefix, "lib", "node_modules", "@getpaseo", "cli");
    const server = path.join(cli, "node_modules", "@getpaseo", "server");
    for (const file of ${JSON.stringify([...PATCHED_FILES, ...READ_FILES])}) {
      const to = path.join(server, "dist", "server", file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      let text = fs.readFileSync(path.join(${JSON.stringify(DEV_SERVER)}, "dist", "server", file), "utf8");
      if (${String(fake.misfit === true)} && file === ${JSON.stringify(PATCHED_FILES[0])}) text = text.replace("execCommand(", "execCommand (");
      fs.writeFileSync(to, text);
    }
    fs.writeFileSync(path.join(server, "package.json"), JSON.stringify({ name: "@getpaseo/server", version: spec }));
    fs.writeFileSync(path.join(cli, "package.json"), JSON.stringify({ name: "@getpaseo/cli", version: spec }));
    fs.writeFileSync(${JSON.stringify(done)}, spec);
  };
  setTimeout(finish, ${(fake.installSleep ?? 0) * 1000});
} else {
  process.stderr.write("unexpected npm call\\n");
  process.exit(2);
}
`;
  writeFileSync(npm, script);
  chmodSync(npm, 0o755);
  const allowlist = join(dir, "allocator-sha256.txt");
  writeFileSync(allowlist, readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt")));
  // A stand-in for worker-copy.mjs (the stand-in npm installs no terminal worker): it logs its arguments, the version
  // of the install (swapped in yet or not) and whether the folder of copies is locked (flock) while it runs.
  const copies = join(dir, "copies");
  mkdirSync(copies);
  const copyCalls = join(dir, "copy-calls");
  const workerCopy = join(dir, "worker-copy.mjs");
  writeFileSync(
    workerCopy,
    `import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const installed = JSON.parse(readFileSync(${JSON.stringify(join(cli, "package.json"))}, "utf8")).version;
const locked = spawnSync("flock", ["-n", "-E", "9", ${JSON.stringify(copies)}, "true"]).status === 9;
appendFileSync(${JSON.stringify(copyCalls)}, JSON.stringify([process.argv.slice(2), installed, locked]) + "\\n");
if (${String(fake.copyFails === true)}) {
  process.stderr.write("box mode: no copy of Paseo's terminal worker (stand-in)\\n");
  process.exit(1);
}
`,
  );
  return { dir, prefix, cli, npm, calls, done, pid, escaped, allowlist, copies, copyCalls, workerCopy };
}

type Machine = ReturnType<typeof machine>;

/** Starts the updater for `m` on a socket of its own; returns the socket. */
async function updater(m: Machine, options: Partial<UpdaterOptions> = {}): Promise<string> {
  const socket = join(m.dir, "update.sock");
  const server = createUpdater({
    prefix: m.prefix,
    npm: m.npm,
    allowlist: m.allowlist,
    workerCopy: m.workerCopy,
    copies: m.copies,
    log: () => {},
    ...options,
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return socket;
}

interface Answer {
  code: number;
  stdout: string;
  stderr: string;
}

/** Sends `data` on one connection and returns the updater's answer. */
function send(socket: string, data: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const conn = connect(socket);
    let reply = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk: string) => (reply += chunk));
    conn.on("error", reject);
    conn.on("end", () => {
      try {
        resolve(JSON.parse(reply) as Answer);
      } catch {
        reject(new Error(`no JSON answer: ${JSON.stringify(reply)}`));
      }
    });
    conn.write(data);
  });
}

const ask = (socket: string, line: string) => send(socket, `${line}\n`);
const version = (m: Machine) =>
  (JSON.parse(readFileSync(join(m.cli, "package.json"), "utf8")) as { version: string }).version;
const stages = (m: Machine) => readdirSync(m.prefix).filter((name) => name.startsWith(".paseo-update-"));
const calls = (m: Machine): string[][] =>
  existsSync(m.calls)
    ? readFileSync(m.calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[])
    : [];
const installs = (m: Machine) => calls(m).filter((args) => args[0] === "install");
const allocatorOf = (m: Machine) =>
  join(m.cli, "node_modules", "@getpaseo", "server", "dist", "server", PATCHED_FILES[0] ?? "");
/** Whether a process `pid` still runs (a zombie left to its parent counts as gone). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return !/^\d+ \(.*\) Z /.test(stat);
}
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

test("updater: ls answers what npm -g ls prints for the install, which Paseo's update reads", async () => {
  const m = machine();
  const reply = await ask(await updater(m), "ls");
  assert.equal(reply.code, 0, reply.stderr);
  const list = JSON.parse(reply.stdout) as {
    path: string;
    dependencies: Record<string, { version: string; path: string }>;
  };
  assert.deepEqual(list.dependencies["@getpaseo/cli"], { version: INSTALLED, path: m.cli });
  assert.equal(list.path, join(m.prefix, "lib"));
  assert.deepEqual(calls(m), []);
});

test("updater: install latest installs the exact version into a stage, patches it, checks its hash and swaps it in", async () => {
  const m = machine();
  const reply = await ask(await updater(m), "install latest");
  assert.equal(reply.code, 0, reply.stderr);
  assert.match(reply.stdout, /0\.23\.6 -> 0\.24\.1/);
  assert.equal(version(m), "0.24.1");
  const allowed = readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), "utf8");
  assert.ok(allowed.split("\n").includes(sha(allocatorOf(m))), "the swapped-in allocator is not the patched one");
  assert.equal(statSync(allocatorOf(m)).mode & 0o022, 0, "group or others may write the new install");
  const [install] = installs(m);
  assert.ok(install);
  assert.ok(
    install.includes("@getpaseo/cli@0.24.1"),
    `npm installed ${JSON.stringify(install)}, not the exact version`,
  );
  assert.ok(install.includes("--registry=https://registry.npmjs.org/"));
  assert.deepEqual(stages(m), []);
});

test("updater: right after the swap the new install's terminal worker is copied into the folder of copies, under flock", async () => {
  const m = machine();
  const reply = await ask(await updater(m), "install latest");
  assert.equal(reply.code, 0, reply.stderr);
  const lines = readFileSync(m.copyCalls, "utf8").trim().split("\n");
  assert.equal(lines.length, 1, lines.join("\n"));
  const [args, installed, locked] = JSON.parse(lines[0]!) as [string[], string, boolean];
  assert.deepEqual(
    args,
    ["copy", join(m.cli, "node_modules", "@getpaseo", "server"), m.copies],
    "the copy of the swapped-in install, without --prune: the updater cannot read the worker records",
  );
  assert.equal(installed, "0.24.1", "the copy ran before the swap: a start of the daemon in between would prune it");
  assert.equal(locked, true, "the folder of copies was not locked while the copy ran");
});

test("updater: a terminal worker that cannot be copied after the swap says so in one sentence, the install swapped in, no stage left", async () => {
  const m = machine({ copyFails: true });
  const reply = await ask(await updater(m), "install latest");
  assert.equal(reply.code, 1);
  assert.equal(
    reply.stderr,
    "Box mode: Paseo 0.24.1 is installed, but its terminal worker could not be copied (box mode: no copy of Paseo's terminal worker (stand-in)); terminals start again after a restart of the daemon.\n",
  );
  assert.equal(version(m), "0.24.1");
  assert.deepEqual(stages(m), []);
});

test("updater: the installed version again changes nothing and says it is up to date", async () => {
  const m = machine();
  const reply = await ask(await updater(m), `install ${INSTALLED}`);
  assert.equal(reply.code, 0, reply.stderr);
  assert.match(reply.stdout, /up to date/);
  assert.deepEqual(installs(m), []);
});

test("updater: anything but ls and a version ends with code 1, a sentence, nothing changed and no stage left", async () => {
  const m = machine();
  const socket = await updater(m, { limits: { perMinute: 1000 } });
  const refused: [string, RegExp][] = [
    ["install ../../evil", /only "latest" or a release/],
    ["install file:/tmp/evil.tgz", /only "latest" or a release/],
    ["install https://example.com/evil.tgz", /only "latest" or a release/],
    ["install 1.2.3;touch /tmp/pwn", /takes only "ls" or "install <version>"/],
    ["install 1.2.3;id", /only "latest" or a release/],
    ["install lat\\0145st", /only "latest" or a release/],
    ["install latest --prefix /tmp", /takes only "ls" or "install <version>"/],
    ["install @getpaseo/cli@1.0.0", /only "latest" or a release/],
    ["install 0.24.2-nightly.20261219.1", /is a nightly/],
    ["install 0.18.0", new RegExp(`older than ${FLOOR.replaceAll(".", "\\.")}`)],
    ["install 0.23.0", /older than the installed 0\.23\.6, no downgrade/],
    ["install 99.0.0", /the registry names no Paseo 99\.0\.0 \(npm error code E404\)/],
    [`install ${"9".repeat(40)}`, /only "latest" or a release/],
    ["install 10000.0.0", /only "latest" or a release/],
    ["rm -rf /", /takes only "ls" or "install <version>"/],
    ["install\tlatest", /takes only "ls" or "install <version>"/],
    ["", /takes only "ls" or "install <version>"/],
    [`install ${"1".repeat(200)}`, new RegExp(`longer than ${LIMITS.lineBytes} bytes`)],
  ];
  for (const [line, why] of refused) {
    const reply = await ask(socket, line);
    assert.equal(reply.code, 1, `${JSON.stringify(line)}: ${reply.stdout}`);
    assert.match(reply.stderr, /^Box mode: .*; nothing was changed\.\n$/, JSON.stringify(line));
    assert.match(reply.stderr, why, JSON.stringify(line));
  }
  assert.equal(version(m), INSTALLED);
  assert.deepEqual(installs(m), []);
  assert.deepEqual(stages(m), []);
});

test("updater: a registry that names a nightly or no single version for latest is refused, nothing installed", async () => {
  for (const latest of ["0.24.2-nightly.20261219.1", ["0.24.0", "0.24.1"], "1.0.0-beta.1"]) {
    const m = machine({ registry: { latest } });
    const reply = await ask(await updater(m), "install latest");
    assert.equal(reply.code, 1, JSON.stringify(latest));
    assert.match(reply.stderr, /is a nightly|names no single Paseo/, JSON.stringify(latest));
    assert.deepEqual(installs(m), []);
    assert.equal(version(m), INSTALLED);
  }
});

test("updater: a nightly is taken only when the unit allows nightlies, and still no downgrade", async () => {
  const m = machine();
  const socket = await updater(m, { allowNightly: true });
  const reply = await ask(socket, "install 0.24.2-nightly.20261219.1");
  assert.equal(reply.code, 0, reply.stderr);
  assert.equal(version(m), "0.24.2-nightly.20261219.1");
  const back = await ask(socket, "install 0.24.1");
  assert.equal(back.code, 1);
  assert.match(back.stderr, /older than the installed 0\.24\.2-nightly\.20261219\.1, no downgrade/);
  assert.equal(version(m), "0.24.2-nightly.20261219.1");
});

test("updater: a patched allocator not on the allowlist is refused in one sentence, the install unchanged, no stage left", async () => {
  const m = machine();
  writeFileSync(m.allowlist, `${"0".repeat(64)}\n`);
  const reply = await ask(await updater(m), "install latest");
  assert.equal(reply.code, 1);
  assert.match(
    reply.stderr,
    /^Box mode: the patched port allocator of Paseo 0\.24\.1 \([0-9a-f]{12}\) is not on box mode's allowlist; nothing was changed\.\n$/,
  );
  assert.equal(version(m), INSTALLED);
  assert.deepEqual(stages(m), []);
});

test("updater: a version the patch does not fit is refused, the install unchanged, no stage left", async () => {
  const m = machine({ misfit: true });
  const reply = await ask(await updater(m), "install latest");
  assert.equal(reply.code, 1);
  assert.match(reply.stderr, /the box-mode patch does not fit Paseo 0\.24\.1/);
  assert.equal(version(m), INSTALLED);
  assert.deepEqual(stages(m), []);
});

test("updater: a second request while an install runs is refused; the first completes", async () => {
  const m = machine({ installSleep: 1.5 });
  const socket = await updater(m);
  const first = ask(socket, "install latest");
  await until(() => existsSync(m.pid), "npm's install started");
  for (const line of ["install latest", "ls"]) {
    const second = await ask(socket, line);
    assert.equal(second.code, 1, line);
    assert.match(second.stderr, /busy with another request/, line);
  }
  const reply = await first;
  assert.equal(reply.code, 0, reply.stderr);
  assert.equal(version(m), "0.24.1");
  assert.equal(installs(m).length, 1);
});

test("updater: an install past the deadline is stopped, npm killed, the install unchanged, no stage left", async (t) => {
  const m = machine({ installSleep: 30 });
  // The deadline's timer, told by its length, runs out once the install is under way, however long npm takes to start.
  const requestMs = 1_234;
  const real = globalThis.setTimeout;
  let runOut: (() => void) | undefined;
  t.mock.method(globalThis, "setTimeout", ((run: () => void, ms?: number) => {
    if (ms !== requestMs) return real(run, ms);
    runOut = run;
    return real(() => undefined, 0);
  }) as typeof setTimeout);
  const asked = ask(await updater(m, { limits: { requestMs } }), "install latest");
  // Its pid whole: the file is there before its text is.
  await until(() => existsSync(m.pid) && readFileSync(m.pid, "utf8") !== "", "the install is under way");
  assert.ok(runOut, "the request has its deadline");
  runOut();
  const reply = await asked;
  assert.equal(reply.code, 1);
  assert.match(reply.stderr, /the update took longer than 1 s/);
  assert.equal(version(m), INSTALLED);
  assert.deepEqual(stages(m), []);
  const npmPid = Number(readFileSync(m.pid, "utf8"));
  await until(() => !alive(npmPid), "npm is killed at the deadline", { timeoutMs: 2_000 });
  assert.equal(existsSync(m.done), false, "npm went on after the deadline");
});

test("updater: more requests in a minute than the limit are refused", async () => {
  const m = machine();
  const socket = await updater(m, { limits: { perMinute: 3 } });
  for (let i = 0; i < 3; i++) assert.equal((await ask(socket, "ls")).code, 0);
  const over = await ask(socket, "ls");
  assert.equal(over.code, 1);
  assert.match(over.stderr, /at most 3 requests a minute/);
});

test("updater: a connection that sends no line in time, or none at all, gets a refusal", async () => {
  const m = machine();
  const socket = await updater(m, { limits: { readMs: 200 } });
  const silent = await send(socket, "");
  assert.equal(silent.code, 1);
  assert.match(silent.stderr, /no request came in time/);
  const unended = await new Promise<Answer>((resolve, reject) => {
    const conn = connect(socket);
    let reply = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk: string) => (reply += chunk));
    conn.on("error", reject);
    conn.on("end", () => resolve(JSON.parse(reply) as Answer));
    conn.end("ls");
  });
  assert.equal(unended.code, 1);
  assert.match(unended.stderr, /^Box mode: a request must end with a line break; nothing was changed\.\n$/);
});

test("updater: a stage left by a stop in between is removed when it starts", async () => {
  const m = machine();
  mkdirSync(join(m.prefix, ".paseo-update-left", "lib"), { recursive: true });
  await updater(m);
  assert.deepEqual(stages(m), []);
});

test("updater: a program of the install that leaves npm's process group holds neither the deadline nor the next request", async () => {
  const m = machine({ escape: true, installSleep: 30 });
  try {
    const socket = await updater(m, { limits: { requestMs: 500 } });
    const started = Date.now();
    const reply = await ask(socket, "install latest");
    assert.equal(reply.code, 1);
    assert.match(reply.stderr, /the update took longer than/);
    assert.ok(Date.now() - started < 3_000, `the answer came after ${Date.now() - started} ms`);
    const next = await ask(socket, "ls");
    assert.equal(next.code, 0, next.stderr);
    assert.equal(version(m), INSTALLED);
    assert.deepEqual(stages(m), []);
  } finally {
    if (existsSync(m.escaped)) process.kill(Number(readFileSync(m.escaped, "utf8")), "SIGKILL");
  }
});

test("updater: connections left half-open after their answer do not use up the connection limit", async () => {
  const m = machine();
  const socket = await updater(m, { limits: { connections: 2, readMs: 100 } });
  const held = await Promise.all(
    [1, 2].map(
      () =>
        new Promise<Socket>((resolve, reject) => {
          // A client that gets its answer and never closes its own side.
          const conn = connect({ path: socket, allowHalfOpen: true });
          conn.on("error", reject);
          conn.on("end", () => resolve(conn));
          conn.resume();
        }),
    ),
  );
  try {
    const reply = await ask(socket, "ls");
    assert.equal(reply.code, 0, reply.stderr);
  } finally {
    for (const conn of held) conn.destroy();
  }
});
