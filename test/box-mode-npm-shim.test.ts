// box-mode/bin/npm, the npm shim first in the daemon's PATH in box mode: only Paseo's two update calls go to the
// updater's socket (BOX_MODE_UPDATE_SOCKET), every other npm call runs the next npm on PATH unchanged. Run with a
// stand-in for the real npm and for the updater, so it runs on any machine. The updater itself:
// test/box-mode-updater.test.ts; both with Paseo's own button: test/box-mode/paseo-update.test.ts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SHIM_DIR = join(ROOT, "box-mode", "bin");
/** Paseo's two calls (session/daemon/npm-global-cli.js of @getpaseo/server), with the prefix it passes. */
const PASEO_LS = ["-g", "ls", "@getpaseo/cli", "--json", "--depth=0", "--long", "--prefix", "/opt/paseo"];
const PASEO_INSTALL = ["install", "-g", "@getpaseo/cli@latest", "--prefix", "/opt/paseo"];
/** What the stand-in npm exits with, so its exit code is seen to pass through. */
const REAL_EXIT = 7;

const dirs: string[] = [];
const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A folder with a stand-in npm that logs its arguments and exits REAL_EXIT, and a stand-in updater's socket. */
async function setup(
  answer: { code: number; stdout: string; stderr: string } = { code: 0, stdout: "OUT\n", stderr: "" },
) {
  const dir = mkdtempSync(join(tmpdir(), "pn09-shim-"));
  dirs.push(dir);
  const real = join(dir, "real");
  const log = join(dir, "real-npm-args");
  writeFileSync(
    join(dir, "npm"),
    `#!/bin/sh\nnode -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@" > '${log}'\necho real\nexit ${REAL_EXIT}\n`,
  );
  chmodSync(join(dir, "npm"), 0o755);
  const lines: string[] = [];
  const socket = join(dir, "update.sock");
  const server = createServer((conn) => {
    let buffer = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.includes("\n")) {
        lines.push(buffer);
        conn.end(JSON.stringify(answer));
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return { dir, real, log, socket, lines };
}

/** Runs the shim as Paseo would, by PATH lookup, with the shim's folder first. */
function npm(
  args: string[],
  dir: string,
  socket: string | undefined,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env: Record<string, string> = { PATH: `${SHIM_DIR}:${dir}:${dirname(process.execPath)}:/usr/bin:/bin` };
    if (socket !== undefined) env.BOX_MODE_UPDATE_SOCKET = socket;
    const child = spawn("npm", args, { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const realArgs = (log: string) => (existsSync(log) ? (JSON.parse(readFileSync(log, "utf8")) as string[]) : null);

test("npm shim: Paseo's ls and install go to the updater as one line each, its answer is npm's output and exit code", async () => {
  const s = await setup();
  const ls = await npm(PASEO_LS, s.dir, s.socket);
  assert.equal(ls.status, 0, ls.stderr);
  assert.equal(ls.stdout, "OUT\n");
  const install = await npm(PASEO_INSTALL, s.dir, s.socket);
  assert.equal(install.status, 0, install.stderr);
  assert.deepEqual(s.lines, ["ls\n", "install latest\n"]);
  assert.equal(realArgs(s.log), null, "the real npm ran");
});

test("npm shim: a version with backslashes reaches the updater unchanged, as its own line", async () => {
  const s = await setup();
  for (const spec of ["lat\\0145st", "1.0\\c.0", "\\n"]) {
    s.lines.length = 0;
    const r = await npm(["install", "-g", `@getpaseo/cli@${spec}`, "--prefix", "/opt/paseo"], s.dir, s.socket);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(s.lines, [`install ${spec}\n`], spec);
  }
  assert.equal(realArgs(s.log), null, "the real npm ran");
});

test("npm shim: the updater's refusal reaches Paseo as npm's error and exit code", async () => {
  const s = await setup({ code: 1, stdout: "", stderr: "Box mode: no; nothing was changed.\n" });
  const r = await npm(PASEO_INSTALL, s.dir, s.socket);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "Box mode: no; nothing was changed.\n");
});

test("npm shim: every other npm call runs the next npm on PATH unchanged, with its exit code", async () => {
  const s = await setup();
  const others = [
    ["--version"],
    ["-g", "ls"],
    ["-g", "ls", "@getpaseo/server", "--json"],
    ["-g", "ls", "@getpaseo/cli", "--json", "--all"],
    ["ls", "@getpaseo/cli", "--json"],
    ["install", "@getpaseo/cli@latest"],
    ["install", "-g", "@getpaseo/cli@latest", "--registry=https://example.com/"],
    ["install", "-g", "@getpaseo/cli@latest", "left-pad"],
    ["install", "-g", "left-pad"],
    ["install", "-g", "@getpaseo/cli@latest", "--prefix"],
    ["uninstall", "-g", "@getpaseo/cli"],
  ];
  for (const args of others) {
    rmSync(s.log, { force: true });
    const r = await npm(args, s.dir, s.socket);
    assert.equal(r.status, REAL_EXIT, JSON.stringify(args));
    assert.equal(r.stdout, "real\n", JSON.stringify(args));
    assert.deepEqual(realArgs(s.log), args);
  }
  assert.deepEqual(s.lines, []);
});

test("npm shim: without BOX_MODE_UPDATE_SOCKET, Paseo's install runs the next npm on PATH unchanged", async () => {
  const s = await setup();
  for (const socket of [undefined, ""]) {
    rmSync(s.log, { force: true });
    const r = await npm(PASEO_INSTALL, s.dir, socket);
    assert.equal(r.status, REAL_EXIT);
    assert.deepEqual(realArgs(s.log), PASEO_INSTALL);
  }
  assert.deepEqual(s.lines, []);
});

test("npm shim: an updater that is not reachable fails visibly, the real npm not run", async () => {
  const s = await setup();
  const r = await npm(PASEO_INSTALL, s.dir, join(s.dir, "missing.sock"));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^Box mode: Paseo's updater is not reachable \(ENOENT\); nothing was changed\.\n$/);
  assert.equal(realArgs(s.log), null);
});
