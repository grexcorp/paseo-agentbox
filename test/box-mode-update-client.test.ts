// box-mode/update-client.mjs, the client half of box mode's npm shim: what it sends to the updater, and how it takes
// an answer, a broken answer and a missing socket, against a stand-in socket. The shim around it:
// test/box-mode-npm-shim.test.ts; the updater itself: test/box-mode-updater.test.ts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { tempDir } from "./temp-dir";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "update-client.mjs");

const dir = tempDir("box-mode-update-client-");
const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in updater on a socket of its own: it notes what it got up to the first line break and answers `reply`. */
async function updater(name: string, reply: string) {
  const socket = join(dir, `${name}.sock`);
  const got: string[] = [];
  let gone = () => {};
  const closed = new Promise<void>((resolve) => (gone = resolve));
  const server = createServer((conn) => {
    conn.on("close", gone);
    let buffer = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.includes("\n")) {
        got.push(buffer);
        conn.end(reply);
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return { socket, got, closed };
}

function client(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("update-client.mjs: sends its one line to the updater and makes the answer its output and exit code", async () => {
  const u = await updater("answer", JSON.stringify({ code: 3, stdout: "out\n", stderr: "err\n" }));
  const line = JSON.stringify({ call: "install", spec: "@getpaseo/cli@latest" });
  assert.deepEqual(await client([u.socket, line]), { code: 3, stdout: "out\n", stderr: "err\n" });
  assert.deepEqual(u.got, [`${line}\n`]);
});

test("update-client.mjs: an answer without its parts writes nothing and exits 1 without a whole exit code", async () => {
  const u = await updater("bare", JSON.stringify({ code: 0 }));
  assert.deepEqual(await client([u.socket, "ls"]), { code: 0, stdout: "", stderr: "" });
  const odd = await updater("odd", JSON.stringify({ code: 1.5, stdout: 7, stderr: null }));
  assert.deepEqual(await client([odd.socket, "ls"]), { code: 1, stdout: "", stderr: "" });
});

test("update-client.mjs: a broken answer, a missing socket or a missing argument ends in one sentence and 1", async () => {
  const broken = await updater("broken", "not json");
  assert.deepEqual(await client([broken.socket, "ls"]), {
    code: 1,
    stdout: "",
    stderr: "Box mode: Paseo's updater gave no answer; nothing was changed.\n",
  });
  const silent = await updater("silent", "");
  assert.equal(
    (await client([silent.socket, "ls"])).stderr,
    "Box mode: Paseo's updater gave no answer; nothing was changed.\n",
  );
  assert.deepEqual(await client([join(dir, "missing.sock"), "ls"]), {
    code: 1,
    stdout: "",
    stderr: "Box mode: Paseo's updater is not reachable (ENOENT); nothing was changed.\n",
  });
  for (const args of [[], [broken.socket], [broken.socket, ""]]) {
    assert.deepEqual(await client(args), {
      code: 1,
      stdout: "",
      stderr: "Box mode: the npm shim named no updater socket or no request; nothing was changed.\n",
    });
  }
});

test("update-client.mjs: a long answer comes whole, also when its reader begins late", async () => {
  const stderr = `${"x".repeat(900_000)}FINAL\n`;
  const u = await updater("long", JSON.stringify({ code: 1, stdout: "y".repeat(200_000), stderr }));
  const child = spawn(process.execPath, [SCRIPT, u.socket, "ls"], { stdio: ["ignore", "pipe", "pipe"] });
  const ended = new Promise((resolve) => child.on("close", resolve));
  // The client has the whole answer once it lets go of the connection; only then its output is read.
  await u.closed;
  const texts = [child.stdout, child.stderr].map(async (stream) => {
    let text = "";
    for await (const chunk of stream) text += String(chunk);
    return text;
  });
  const [out, err] = await Promise.all(texts);
  assert.equal(out?.length, 200_000);
  assert.equal(err?.length, stderr.length);
  assert.ok(err?.endsWith("FINAL\n"));
  assert.equal(await ended, 1);
});

test("update-client.mjs: a reader that is gone ends it with the answer's exit code and no error of its own", async () => {
  const u = await updater("gone", JSON.stringify({ code: 3, stdout: "y".repeat(200_000), stderr: "err\n" }));
  const child = spawn(process.execPath, [SCRIPT, u.socket, "ls"], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.destroy();
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  assert.equal(await new Promise((resolve) => child.on("close", resolve)), 3);
  assert.equal(stderr, "err\n");
});
