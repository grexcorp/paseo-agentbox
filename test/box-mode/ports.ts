// The host ports of the box mode tests' daemons and the connection to them (docs/classes/free-port-race.md): a relay
// holds the port it bound itself, a daemon whose port another process took starts again on another one, and a
// connection counts only when the daemon that answers is the test's own. test/box-mode-test-ports.test.ts covers them
// without Podman.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createHostClient } from "@getpaseo/client/node";
import { MORE_PREVIEW_PORTS } from "../../shared/box-record";
import { until } from "../harness";

/** How long the relay may take to listen, `podman unshare` on a fresh CI machine included. */
const RELAY_START_MS = 30_000;

/** How long the daemon may take to start in the box, a fresh CI machine included. */
const DAEMON_START_MS = 90_000;

export type Client = ReturnType<typeof createHostClient>;

/** The daemons' ports: below the previews' and below those Linux hands out itself (from 32768). */
const DAEMON_PORTS = { first: 20_000, last: MORE_PREVIEW_PORTS.first - 1 };

/**
 * A port of the range that nothing on the host listens on now: tried from a random start, so test files running side
 * by side do not pick the same one (a port from the pid collided across files). Another process can still take it.
 */
export async function freePortOf({ first, last }: { first: number; last: number }): Promise<number> {
  const size = last - first + 1;
  const start = randomInt(size);
  for (let i = 0; i < size; i++) {
    const port = first + ((start + i) % size);
    const free = await new Promise<boolean>((done) => {
      const server = createServer();
      server.once("error", () => done(false));
      server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new Error(`no free port from ${first} to ${last}`);
}

/** The first port for a daemon that then starts through `startOnDaemonPort`. */
export const firstDaemonPort = (): Promise<number> => freePortOf(DAEMON_PORTS);

/**
 * Starts a daemon on `port` with `start`, which resolves once it answers, and again on another free port while `start`
 * fails and `output`, what the daemon wrote since its last start, says that `port` was in use; at most five starts.
 */
export async function startOnDaemonPort<T>(
  port: number,
  start: (port: number) => Promise<T>,
  output: () => string,
): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await start(port);
    } catch (error) {
      if (tries === 5 || !new RegExp(`EADDRINUSE.*:${port}\\b`).test(output())) throw error;
    }
    port = await firstDaemonPort();
  }
}

export interface SocketRelay {
  /** The port it listens on, held until it ends. */
  port: number;
  /** Throws with what the relay wrote when it has ended. */
  check(): void;
  end(): void;
}

/**
 * Relays a port of 127.0.0.1 to the daemon's Unix socket `path`, which only the box's uid may use: run as root of the
 * user's namespace. It binds a port the system picks and holds it, so no other process can have it. A connection ends
 * at once while the daemon does not listen yet. Ends with its stdin.
 */
export async function socketRelay(path: string): Promise<SocketRelay> {
  const code = `const net = require("node:net");
    process.stdin.on("end", () => process.exit(0)).resume();
    const server = net.createServer((client) => {
      const daemon = net.connect(process.argv[1]);
      for (const [from, to] of [[client, daemon], [daemon, client]])
        from.on("error", () => to.destroy()).on("close", () => to.destroy()).pipe(to);
    }).listen(0, "127.0.0.1", () => console.log("port " + server.address().port));`;
  const relay = spawn("podman", ["unshare", process.execPath, "-e", code, path], { stdio: "pipe" });
  let output = "";
  for (const stream of [relay.stdout, relay.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
  relay.stderr.on("data", (chunk: Buffer) => process.stderr.write(chunk)); // also once nobody calls `check` any more
  let ended: string | undefined;
  relay.once("error", (error) => (ended ??= String(error)));
  relay.once("close", (exitCode, signal) => (ended ??= `exit ${signal ?? exitCode}`));
  const check = () => {
    if (ended !== undefined) throw new Error(`the relay to the daemon's socket ended (${ended}):\n${output}`);
  };
  const end = () => void relay.stdin.end();
  let port: number | undefined;
  try {
    await until(
      () => {
        check();
        const said = /^port (\d+)\n/m.exec(output);
        if (said) port = Number(said[1]);
        return port !== undefined;
      },
      "the relay to the daemon's socket listens",
      { timeoutMs: RELAY_START_MS, everyMs: 20 },
    );
  } catch (error) {
    end();
    throw error;
  }
  return { port: port!, check, end };
}

/** Gives the daemon that will start on the new PASEO_HOME `home` its server id, by which `connect` knows it. */
export function giveServerId(home: string): string {
  const serverId = `srv_${randomBytes(9).toString("base64url")}`;
  writeFileSync(join(home, "server-id"), `${serverId}\n`, { mode: 0o600 });
  return serverId;
}

/**
 * The daemon answers only once its worker is ready (`/ws` says 503 until then): tries until it does, or the starter
 * ends, or `check` throws (a relay between them that ended). Another daemon on `port`, one without `serverId`
 * (`giveServerId`), does not count: the test's own then ends, as its port is in use.
 */
export async function connect(
  port: number,
  daemon: ChildProcess,
  output: () => string,
  serverId: string,
  check?: () => void,
): Promise<Client> {
  let connected: Client | undefined;
  let last: unknown;
  const answers = until(
    async () => {
      check?.();
      if (daemon.exitCode !== null) {
        throw new Error(`the starter exited ${daemon.exitCode} before the daemon answered:\n${output()}`);
      }
      const attempt = createHostClient(`127.0.0.1:${port}`, {
        clientId: "cid_boxmodetest",
        clientType: "cli",
        reconnect: { enabled: false },
      });
      try {
        await attempt.connect();
        const answered = attempt.getLastServerInfoMessage()?.serverId;
        if (answered !== serverId) throw new Error(`another daemon (${answered}) answers on port ${port}`);
        connected = attempt;
        return true;
      } catch (error) {
        last = error;
        await attempt.close().catch(() => {});
        return false;
      }
    },
    "the daemon answers",
    { timeoutMs: DAEMON_START_MS, everyMs: 500 },
  );
  await answers.catch((error: unknown) => {
    throw new Error(`${String(error)}; last error: ${String(last)}\n${output()}`);
  });
  assert.ok(connected);
  return connected;
}
