// The ports of the box mode tests' daemons (test/box-mode/ports.ts), with a stand-in for `podman unshare`: the box mode
// tests themselves run only where Podman is (docs/classes/free-port-race.md).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { connect as connectTo, createServer } from "node:net";
import { join } from "node:path";
import { settlesWithin, until } from "./harness";
import { heldPort } from "./switchboard/stage2";
import { tempDir } from "./temp-dir";
import { connect, firstDaemonPort, giveServerId, socketRelay, startOnDaemonPort } from "./box-mode/ports";

/** Puts a `podman` first on PATH whose `unshare` runs `script`, a line of sh, with the program and its arguments. */
function standInPodman(t: TestContext, script: string): string {
  const folder = tempDir("podman-");
  writeFileSync(join(folder, "podman"), `#!/bin/sh\nshift\n${script}\n`, { mode: 0o755 });
  const { PATH } = process.env;
  process.env.PATH = `${folder}:${PATH}`;
  t.after(() => (process.env.PATH = PATH));
  return folder;
}

/** What `promise` rejects with, within 10 seconds: a daemon that does not answer is waited for 90. */
async function failsAtOnce(promise: Promise<unknown>, what: string): Promise<string> {
  const end = await settlesWithin(promise, what, 10_000);
  assert.ok("error" in end, `${what}: no error`);
  return String(end.error);
}

/** A Node process running `code`, ended after the test. */
function node(t: TestContext, code: string, ...args: string[]): ChildProcess {
  const child = spawn(process.execPath, ["-e", code, ...args], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  return child;
}

test("the relay picks and holds its own port, and relays it to the socket", async (t) => {
  const socket = join(standInPodman(t, 'exec "$@"'), "d.sock");
  const daemon = createServer((client) => client.end("the daemon"));
  daemon.listen(socket);
  await once(daemon, "listening");
  t.after(() => daemon.close());
  const relay = await socketRelay(socket);
  t.after(relay.end);
  let said = "";
  for await (const chunk of connectTo(relay.port, "127.0.0.1")) said += String(chunk);
  assert.equal(said, "the daemon");
});

test("a relay that cannot start fails at once with its output", async (t) => {
  standInPodman(t, "echo 'no user namespace' >&2; exit 125");
  assert.match(
    await failsAtOnce(socketRelay("/nowhere"), "the relay's start"),
    /ended \(exit 125\):\nno user namespace/,
  );
});

test("connect fails at once with the relay's output when the relay is dead", async (t) => {
  const folder = standInPodman(t, "echo 'the last words' >&2; exec \"$@\"");
  const relay = await socketRelay(join(folder, "d.sock"));
  const daemon = node(t, "setInterval(() => {}, 1000)");
  relay.end();
  const error = await failsAtOnce(
    connect(relay.port, daemon, () => "", "srv_own", relay.check),
    "connect without its relay",
  );
  assert.match(error, /the relay to the daemon's socket ended \(exit 0\):\n[^]*the last words/);
});

test("what the relay writes after its start reaches the test output too", async (t) => {
  let written = "";
  const { write } = process.stderr;
  t.mock.method(process.stderr, "write", function (this: typeof process.stderr, ...args: Parameters<typeof write>) {
    written += String(args[0]);
    return write.apply(this, args);
  });
  // `read` returns when `end` closes the relay's stdin.
  standInPodman(t, "echo 'port 1'; read _; echo 'the late words' >&2; exit 7");
  const relay = await socketRelay("/nowhere");
  relay.end();
  await until(() => written.includes("the late words"), "the relay's error in the test output");
  await until(() => {
    try {
      relay.check();
      return false;
    } catch (error) {
      assert.match(String(error), /ended \(exit 7\):\n[^]*the late words/);
      return true;
    }
  }, "check() throws with the relay's output");
});

test("a daemon whose port another process took starts again on another port, which it holds", async (t) => {
  const taken = await heldPort(t);
  const ports: number[] = [];
  let output = "";
  const start = async (port: number): Promise<number> => {
    ports.push(port);
    output = "";
    const daemon = node(
      t,
      `require("node:net").createServer().listen(Number(process.argv[1]), "127.0.0.1", () => console.error("up"))`,
      String(port),
    );
    daemon.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString()));
    await Promise.race([once(daemon, "close"), once(daemon.stderr!, "data")]);
    if (output === "up\n") return port;
    await once(daemon, "close");
    throw new Error("the daemon ended");
  };
  const port = await startOnDaemonPort(taken, start, () => output);
  assert.deepEqual(ports, [taken, port]);
  assert.ok(port < 32_768, `${port} is one Linux hands out itself`);
});

/**
 * A stand-in for Paseo's daemon on port argv[1] (0: one the system picks) and PASEO_HOME argv[2]: it tells a client
 * the id in the home's `server-id`, and one whose port is taken says so and ends a moment later, as Paseo's does.
 */
const STAND_IN_DAEMON = `const http = require("node:http"), { createHash } = require("node:crypto");
  const [port, home] = process.argv.slice(1);
  const serverId = require("node:fs").readFileSync(home + "/server-id", "utf8").trim();
  const info = { type: "session", message: { type: "status", payload: { status: "server_info", serverId } } };
  const server = http.createServer();
  server.on("upgrade", (request, socket) => {
    const key = request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    const said = Buffer.from(JSON.stringify(info));
    if (said.length > 125) throw new Error("too long for a frame's one length byte");
    socket.on("error", () => {});
    socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n" +
      "Sec-WebSocket-Accept: " + createHash("sha1").update(key).digest("base64") + "\\r\\n\\r\\n");
    socket.write(Buffer.concat([Buffer.from([0x81, said.length]), said]));
  });
  server.on("error", (error) => {
    console.error(String(error));
    setTimeout(() => process.exit(1), 300);
  });
  server.listen(Number(port), "127.0.0.1", () => console.error("up on " + server.address().port));`;

test("a daemon whose port another daemon took moves too: that one's answer does not count", async (t) => {
  const otherHome = tempDir("h");
  const other = giveServerId(otherHome);
  const holder = node(t, STAND_IN_DAEMON, "0", otherHome);
  const [said] = (await once(holder.stderr!, "data")) as [Buffer];
  const taken = Number(/^up on (\d+)\n$/.exec(String(said))?.[1]);

  const home = tempDir("h");
  const own = giveServerId(home);
  assert.notEqual(own, other);
  const ports: number[] = [];
  let output = "";
  const start = (port: number) => {
    ports.push(port);
    output = "";
    const daemon = node(t, STAND_IN_DAEMON, String(port), home);
    daemon.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString()));
    return connect(port, daemon, () => output, own);
  };
  const client = await startOnDaemonPort(taken, start, () => output);
  t.after(() => client.close());
  assert.equal(client.getLastServerInfoMessage()?.serverId, own);
  assert.equal(ports.length, 2);
  assert.equal(ports[0], taken);
});

test("a daemon that fails for another reason, or finds five ports taken, is not started again", async () => {
  let starts = 0;
  let port = await firstDaemonPort();
  const start = (now: number): Promise<never> => {
    starts++;
    port = now;
    return Promise.reject(new Error(`start ${starts}`));
  };
  const other = () => `listen EADDRINUSE: address already in use 127.0.0.1:1\nnot :${port}`;
  await assert.rejects(startOnDaemonPort(port, start, other), /start 1$/);
  starts = 0;
  const taken = () => `Error: listen EADDRINUSE: address already in use 127.0.0.1:${port}\n`;
  await assert.rejects(startOnDaemonPort(port, start, taken), /start 5$/);
});
