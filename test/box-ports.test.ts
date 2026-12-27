import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import type { BoxCommand, RunResult } from "../server/box-command";
import { ListeningPorts, portsFrom } from "../server/box-ports";
import { logLine } from "../server/log-text";
import { containerName, podmanPortsArgv, type PodmanArgv } from "../server/podman-boxes";
import { boxPortsSchema, PORTS_MAX, type BoxPort } from "../shared/box-ports";
import { PREVIEW_PORTS } from "../shared/box-record";

/*
 * What listens in a box (invariant B49): `server/box-ports.ts` against a Podman the test holds and the kernel's own list
 * of this machine. Through the plugin with the stand-in for Podman: test/boxes-interface.test.ts.
 */

const HEAD = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const ANY = "00000000";
const LOOPBACK = "0100007F";
const ANY6 = "0".repeat(32);
const LOOPBACK6 = "00000000000000000000000001000000";
/** A line of the kernel's list for a socket at `address`, in `state`. */
const socket = (address: string, port: number, state = "0A") =>
  `   0: ${address}:${port.toString(16).toUpperCase().padStart(4, "0")} ${"0".repeat(address.length)}:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 1 1 0 100 0 0 10 0`;
const list = (...lines: string[]) => [HEAD, ...lines, ""].join("\n");

test("B49: a port is reached from outside when anything in the box listens on it beyond the loopback, by IPv4 or IPv6", () => {
  for (const [lines, expected] of [
    [[], []],
    [[socket(ANY, 3000)], [{ port: 3000, inside: false }]],
    [[socket(ANY6, 3000)], [{ port: 3000, inside: false }]],
    // An address of the box's own, by either.
    [[socket("0202000A", 3000)], [{ port: 3000, inside: false }]],
    [[socket("0000000000000000FFFF00000202000A", 3000)], [{ port: 3000, inside: false }]],
    [[socket(LOOPBACK, 3000)], [{ port: 3000, inside: true }]],
    [[socket("0101007F", 3000)], [{ port: 3000, inside: true }]],
    [[socket(LOOPBACK6, 3000)], [{ port: 3000, inside: true }]],
    [[socket(`0000000000000000FFFF0000${LOOPBACK}`, 3000)], [{ port: 3000, inside: true }]],
    [[socket(LOOPBACK, 3000), socket(ANY6, 3000)], [{ port: 3000, inside: false }]],
    [[socket(ANY, 3000), socket(LOOPBACK, 3000)], [{ port: 3000, inside: false }]],
    // A connection, or one that ended, is no program that listens.
    [[socket(ANY, 3000, "01"), socket(ANY, 3001, "06")], []],
  ] as [string[], BoxPort[]][])
    assert.deepEqual(portsFrom(list(...lines)), expected, lines.join("\n"));
});

test("B49: the ports previews can have come first, what a program opened for itself on a port Linux gave it is left out, and the answer holds PORTS_MAX", () => {
  const { first } = PREVIEW_PORTS;
  const lines = [
    socket(ANY, 9000),
    socket(LOOPBACK, 5173),
    socket(LOOPBACK, 32767),
    socket(LOOPBACK, 32768),
    socket(LOOPBACK, 41234),
    socket(ANY, 41235),
    // An older box's preview lies among those Linux gives.
    socket(LOOPBACK, 47100),
    socket(ANY, first),
  ];
  const ports = portsFrom(list(...lines))!;
  assert.deepEqual(
    ports.map(({ port }) => port),
    [first, 47100, 5173, 9000, 32767, 41235],
  );
  const many = Array.from({ length: 3 * PORTS_MAX }, (_, i) => socket(ANY, 1024 + i));
  const cut = portsFrom(list(...many, socket(ANY, first)))!;
  assert.equal(cut.length, PORTS_MAX);
  assert.equal(cut[0]!.port, first);
  assert.ok(boxPortsSchema.safeParse({ ports: cut }).success);
});

test("B49: only the kernel's list says that nothing listens: anything else a box prints says nothing", () => {
  assert.deepEqual(portsFrom(list()), []);
  for (const text of ["", "\n", "grep: not found\n", socket(ANY, 3000)]) assert.equal(portsFrom(text), null, text);
  // Lines that are none of the kernel's, or name no port, are passed over.
  assert.deepEqual(portsFrom(list("0: 00000000:0BB8", socket(ANY, 0), socket("ZZ", 3000), "x".repeat(100_000))), []);
});

test("B49: the kernel's own list is read as it writes it", async () => {
  const [open, inside] = [createServer(), createServer()];
  // The first free one of the ports from `from` on, below those Linux gives, as only such a one inside the box is named.
  const listening = (server: typeof open, host: string, from: number) =>
    new Promise<number>((resolve, reject) => {
      let port = from;
      const next = () => void server.listen(port, host);
      server.on("listening", () => resolve(port));
      server.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EADDRINUSE" || ++port === from + 100) reject(error);
        else next();
      });
      next();
    });
  try {
    const from = 20_000 + (process.pid % 5_000);
    const [out, only] = [await listening(open, "0.0.0.0", from), await listening(inside, "127.0.0.1", from + 5_000)];
    const [program, ...args] = podmanPortsArgv("web").slice(4) as [string, ...string[]];
    const read = spawnSync(program, args, { encoding: "utf8" });
    const ports = portsFrom(read.stdout);
    assert.deepEqual(
      [out, only].map((port) => ports?.find((one) => one.port === port)),
      [
        { port: out, inside: false },
        { port: only, inside: true },
      ],
    );
  } finally {
    for (const server of [open, inside]) server.close();
  }
});

test("B49: all windows share one look into a box, a box that can't be asked answers null, and the log says why once for each box", async () => {
  const asked: PodmanArgv[] = [];
  const logs: string[] = [];
  let answer: RunResult = { ok: true, code: 0, stdout: list(socket(ANY, 3000)), stderr: "" };
  const command: { -readonly [K in "podman" | "stopping"]: BoxCommand[K] } = {
    stopping: false,
    podman: async (argv) => {
      asked.push(argv);
      return answer;
    },
  };
  const ports = new ListeningPorts({ command, log: (line) => logs.push(line) });
  const web = { ports: [{ port: 3000, inside: false }] };
  assert.deepEqual(await Promise.all([ports.answer("web"), ports.answer("web"), ports.answer("api")]), [web, web, web]);
  assert.deepEqual(asked.map((argv) => argv[3]).sort(), [containerName("api"), containerName("web")]);
  assert.deepEqual(await ports.answer("web"), web);
  assert.equal(asked.length, 3, "nothing is kept: the next look asks again");

  answer = { ok: true, code: 255, stdout: "", stderr: "Error: can only create exec sessions on running containers" };
  // Two rows open at a time: each box is named once, whichever is asked in between.
  for (let i = 0; i < 3; i++)
    for (const name of ["web", "api"]) assert.deepEqual(await ports.answer(name), { ports: null });
  assert.deepEqual(
    logs,
    ["web", "api"].map((name) => `box ${name}: what listens in it could not be read (exit 255)`),
  );
  answer = { ok: false, kind: "timeout", reason: logLine`timeout` };
  assert.deepEqual(await ports.answer("web"), { ports: null });
  answer = { ok: true, code: 1, stdout: list(), stderr: "" };
  assert.deepEqual(await ports.answer("web"), { ports: [] });
  answer = { ok: false, kind: "timeout", reason: logLine`timeout` };
  await ports.answer("web");
  assert.deepEqual(logs.slice(2), Array(2).fill("box web: what listens in it could not be read (timeout)"));

  // The plugin's own stop ends a look under way: that is no news of the box.
  command.stopping = true;
  assert.deepEqual(await ports.answer("api"), { ports: null });
  assert.equal(logs.length, 4);
  await ports.settled();
});
