// The listener, ported from Switchboard's `test/listener.test.ts`: it runs on the address and port the messages
// document sets while stage 2 is on and the part does the job, refuses 0.0.0.0 and ::, closes when the plugin's stop
// begins and never binds after it. Real HTTP requests to 127.0.0.1 on a port that was free a moment before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { Server as NetServer, connect } from "node:net";
import { join } from "node:path";
import { OWN_CLIENT_AFTER_MS } from "../server/stop";
import { REAL_CLOCK, type Clock } from "../server/time";
import { tokenStatusRpc } from "../shared/switchboard/rpc";
import { createHost } from "./switchboard/harness";
import { addRun, archivedAgents, turnAfter } from "./switchboard/runs";
import {
  assertNoBind,
  bindable,
  handedOverPort,
  heldPort,
  listenOnFreePort,
  listening,
  loggedBindStatus,
  openRequest,
  send,
  start,
  startOnFreePort,
  waitFor,
} from "./switchboard/stage2";

/** Stage 2 on at `address`, the port left to `listenOnFreePort` or `startOnFreePort`. */
const at = (address = "127.0.0.1") => ({ stage2Enabled: true, listenAddress: address });
const on = (port: number, address = "127.0.0.1") => ({ ...at(address), listenPort: port });

test("no port is open while stage 2 is off, even with address and port set", async (t) => {
  const port = await heldPort(t);
  const settings = { stage2Enabled: false, listenAddress: "127.0.0.1", listenPort: port };
  const { host } = await start(t, settings);
  await host.setSettings(settings);
  await assertNoBind(host);
});

test("nothing listens while the job is turned off, also with stage 2 on; turning it on starts the listener, turning it off again closes it", async (t) => {
  const held = await heldPort(t);
  const { host } = await start(t, { ...on(held), activeIn: "not-here" });
  await host.setSettings({ ...on(held), activeIn: "not-here" });
  await assertNoBind(host);
  const { listenPort: port } = await listenOnFreePort(host, at());
  assert.equal(await listening(port), true);
  await host.setSettings({ ...on(port), activeIn: "not-here" });
  assert.equal(await listening(port), false);
});

test("switching stage 2 on starts the listener on the configured address and port", async (t) => {
  const { host } = await start(t);
  const { listenPort: port } = await listenOnFreePort(host, at());
  assert.equal(await listening(port), true);
  assert.ok(
    host.logs.some((line) => line.includes(`127.0.0.1:${port}`)),
    "the address is logged",
  );
});

test("stage 2 on in the settings at start starts the listener", async (t) => {
  const { settings } = await startOnFreePort(t, at());
  await waitFor(() => listening(settings.listenPort), "the listener");
});

test("changing the port moves the listener", async (t) => {
  const {
    host,
    settings: { listenPort: first },
  } = await startOnFreePort(t, at());
  const { listenPort: second } = await listenOnFreePort(host, at());
  assert.equal(await listening(first), false);
  assert.equal(await listening(second), true);
});

test("switching stage 2 off closes the listener", async (t) => {
  const {
    host,
    settings: { listenPort: port },
  } = await startOnFreePort(t, at());
  await host.setSettings({ ...on(port), stage2Enabled: false });
  assert.equal(await listening(port), false);
});

test("an invalid settings document closes the listener", async (t) => {
  const {
    host,
    settings: { listenPort: port },
  } = await startOnFreePort(t, at());
  await host.setSettings({ ...on(port), listenPort: "not a number" });
  assert.equal(await listening(port), false);
});

test("stopping the plugin closes the listener", async (t) => {
  const {
    host,
    stop,
    settings: { listenPort: port },
  } = await startOnFreePort(t, at());
  await stop();
  assert.equal(await listening(port), false);
});

test("the listener closes when the plugin's stop begins, before the part's close() is called", async (t) => {
  const {
    host,
    part,
    settings: { listenPort: port },
  } = await startOnFreePort(t, at());
  assert.equal(await listening(port), true);
  part.stop.begin();
  await waitFor(async () => !(await listening(port)), "the listener closed by the stop's begin");
});

test("stopping the plugin while a connection is open still closes the listener", async (t) => {
  const {
    host,
    stop,
    settings: { listenPort: port },
  } = await startOnFreePort(t, at());
  const idle = connect(port, "127.0.0.1");
  await new Promise((resolve) => idle.once("connect", resolve));
  t.after(() => idle.destroy());
  await stop();
  assert.equal(await listening(port), false);
});

test("a stop while the listener is opening resolves only once the port is free: a new bind succeeds and no connection is accepted", async (t) => {
  // The test holds the port until the part's bind of it, so no other process takes it before.
  const { port, release } = await handedOverPort(t);
  // The plugin is stopped the moment its listener calls `listen` on the port. The bind goes ahead; the part
  // hears of it only once the stop has ended, so a bind under way is still under way when the stop begins.
  const listen = NetServer.prototype.listen;
  t.after(() => {
    NetServer.prototype.listen = listen;
  });
  let stopping: Promise<void> | null = null;
  let stop: () => Promise<void> = async () => undefined;
  let heard: () => void = () => undefined;
  NetServer.prototype.listen = function (this: NetServer, ...args: unknown[]) {
    const options = args[0] as { port?: unknown } | undefined;
    const done = args.at(-1);
    if (stopping === null && options?.port === port && typeof done === "function") {
      NetServer.prototype.listen = listen;
      stopping = stop();
      release();
      args[args.length - 1] = (...a: unknown[]) => {
        heard = () => (done as (...b: unknown[]) => void)(...a);
      };
    }
    return (listen as (...a: unknown[]) => NetServer).apply(this, args);
  } as typeof listen;
  const started = await start(t);
  stop = started.stop;
  void started.host.setSettings(on(port));
  await waitFor(() => stopping !== null, "the listener to open");
  // The bind has landed; the part hears of it now, while the stop waits for the move under way.
  await waitFor(() => bindable(port).then((free) => !free), "the bind under way");
  heard();
  await stopping;
  assert.equal(await listening(port), false, "a connection was accepted after the stop");
  assert.equal(await bindable(port), true, "the port is still bound after the stop");
});

test("a busy port leaves the listener off with a log entry; the part keeps running", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(t);
  await host.setSettings(on(port));
  assert.ok(
    host.logs.some((line) => line.includes(`127.0.0.1:${port}`) && line.includes("EADDRINUSE")),
    "the busy port is logged",
  );
  assert.equal((await loggedBindStatus(host)(port)).code, "EADDRINUSE", "loggedBindStatus reads the logged failure");
  // Still running: a free port works afterwards, and hooks still answer.
  const { listenPort: next } = await listenOnFreePort(host, at());
  assert.equal(await listening(next), true);
  assert.ok((await host.open(openRequest("agent-1"))).env.SWITCHBOARD_BADGE);
});

for (const address of ["not-an-address", "localhost", "0.0.0.0", "::", ""]) {
  test(`the invalid address ${JSON.stringify(address)} leaves the listener off with a log entry`, async (t) => {
    const port = await heldPort(t);
    const { host } = await start(t);
    const before = host.logs.length;
    await host.setSettings(on(port, address));
    await assertNoBind(host);
    assert.ok(host.logs.length > before, "the refusal is logged");
  });
}

test("an address that is not on this host leaves the listener off with a log entry", async (t) => {
  // The bind fails on that address whatever the port.
  const port = 8787;
  const { host } = await start(t);
  await host.setSettings(on(port, "192.0.2.1"));
  assert.ok(
    host.logs.some((line) => line.includes(`192.0.2.1:${port}`)),
    "the failure is logged",
  );
});

for (const port of [0, -1, 65536, 1.5, null]) {
  test(`the invalid port ${port} leaves the listener off with a log entry`, async (t) => {
    const { host } = await start(t);
    const before = host.logs.length;
    await host.setSettings({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });
    assert.ok(host.logs.length > before, "the refusal is logged");
  });
}

test("a port that is not a whole number only keeps the listener off: the rest of the settings stays valid and stage 1 keeps archiving", async (t) => {
  const port = await heldPort(t);
  const settings = { schedules: [{ scheduleId: "sched-1", push: true }], ...on(port), listenPort: port + 0.5 };
  const { host } = await start(t, settings);
  await host.setSettings(settings);
  await assertNoBind(host);
  assert.ok(
    host.logs.some((line) => line.includes("the listen port is not a number from 1 to 65535")),
    "the bad port is logged",
  );
  assert.ok(!host.logs.some((line) => line.includes("settings document is invalid")), "the document stays valid");
  const run = addRun(host, { says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

/** Resolves once the socket closes, with what it received. */
const closed = (socket: ReturnType<typeof connect>) =>
  new Promise<string>((resolve) => {
    let seen = "";
    socket.on("data", (chunk) => (seen += chunk.toString("latin1")));
    socket.on("close", () => resolve(seen));
  });

test(
  "request and header timeouts are set: a client that never finishes its headers is cut off",
  { timeout: 10_000 },
  async (t) => {
    const { host } = await start(
      t,
      {},
      { limits: { headersTimeoutMs: 100, requestTimeoutMs: 200, checkIntervalMs: 20 } },
    );
    const { listenPort: port } = await listenOnFreePort(host, at());
    const socket = connect(port, "127.0.0.1");
    t.after(() => socket.destroy());
    await new Promise((resolve) => socket.once("connect", resolve));
    const ended = closed(socket);
    socket.write("POST /message HTTP/1.1\r\nHost: 127.0.0.1\r\n");
    await ended;
  },
);

test("a client that never finishes its body is cut off", { timeout: 10_000 }, async (t) => {
  const { host } = await start(
    t,
    {},
    { limits: { headersTimeoutMs: 100, requestTimeoutMs: 200, checkIntervalMs: 20 } },
  );
  const { listenPort: port } = await listenOnFreePort(host, at());
  await host.open(openRequest("agent-1"));
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  await new Promise((resolve) => socket.once("connect", resolve));
  const ended = closed(socket);
  socket.write(
    "POST /message HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{",
  );
  await ended;
});

test("until a hook handed the part a Paseo API, every request gets 503", async (t) => {
  const { host } = await start(t);
  const { listenPort: port } = await listenOnFreePort(host, at(), loggedBindStatus(host));
  for (const request of [{}, { method: "GET", path: "/" }, { path: "/reply" }]) {
    assert.equal((await send(port, request)).status, 503);
  }
  await host.open(openRequest("agent-1"));
  assert.equal((await send(port)).status, 404);
});

test("an RPC call hands the part the Paseo API too", async (t) => {
  const { host } = await start(t);
  const { listenPort: port } = await listenOnFreePort(host, at(), loggedBindStatus(host));
  await host.rpc(tokenStatusRpc.name, {});
  assert.equal((await send(port)).status, 404);
});

test("with a client of the plugin's own the listener answers with no hook and no app, once that client counts", async (t) => {
  const own = createHost();
  own.giveOwnClient();
  let counts = () => {};
  const timer: Clock["timer"] = (ms, fire) => {
    if (ms !== OWN_CLIENT_AFTER_MS) return REAL_CLOCK.timer(ms, fire);
    counts = fire;
    return () => undefined;
  };
  const { host } = await start(t, {}, {}, { host: own, time: { ...REAL_CLOCK, timer } });
  const { listenPort: port } = await listenOnFreePort(host, at(), loggedBindStatus(host));
  assert.equal((await send(port)).status, 503);
  counts();
  assert.equal((await send(port)).status, 404);
});

test("only POST /message, POST /reply, POST /schedules, GET /schedules and DELETE /schedules/<id> are routed; every other method and path gets the same 404", async (t) => {
  const { host } = await start(t);
  const { listenPort: port } = await listenOnFreePort(host, at());
  await host.open(openRequest("agent-1"));
  const routed = await Promise.all([
    send(port, { path: "/message" }),
    send(port, { path: "/reply" }),
    send(port, { path: "/schedules" }),
    send(port, { method: "GET", path: "/schedules" }),
    send(port, { method: "DELETE", path: "/schedules/a0000001" }),
  ]);
  const replies = await Promise.all([
    send(port, { method: "DELETE", path: "/schedules/a0000001/" }),
    send(port, { method: "DELETE", path: "/schedules/%61000001" }),
    send(port, { method: "GET", path: "/schedules/a0000001" }),
    send(port, { method: "PUT", path: "/schedules/a0000001" }),
    send(port, { method: "GET", path: "/message" }),
    send(port, { method: "PUT", path: "/message" }),
    send(port, { method: "DELETE", path: "/message" }),
    send(port, { path: "/" }),
    send(port, { path: "/message/" }),
    send(port, { path: "/message?x=1" }),
    send(port, { path: "/MESSAGE" }),
    send(port, { method: "GET", path: "/reply" }),
    send(port, { method: "PUT", path: "/reply" }),
    send(port, { path: "/reply/" }),
    send(port, { path: "/reply?thread=x" }),
    send(port, { path: "/replies" }),
    send(port, { path: "/REPLY" }),
    send(port, { method: "PUT", path: "/schedules" }),
    send(port, { method: "PATCH", path: "/schedules" }),
    send(port, { method: "DELETE", path: "/schedules" }),
    send(port, { path: "/schedules/" }),
    send(port, { path: "/schedules?x=1" }),
    send(port, { method: "GET", path: "/schedules?x=1" }),
    send(port, { path: "/schedule" }),
    send(port, { path: "/SCHEDULES" }),
  ]);
  for (const reply of [...routed, ...replies]) assert.equal(reply.status, 404);
  for (const reply of [...routed, ...replies]) assert.equal(reply.body, replies[0]!.body);
  // Without a token every request is refused; the log tells a route from no route.
  assert.equal(host.logs.filter((l) => l.includes("request refused (no-route)")).length, replies.length);
  assert.equal(host.logs.filter((l) => l.includes("request refused (service-token)")).length, routed.length);
});

test("with the private folder refused, stage 2 on opens no port", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(
    t,
    on(port),
    {},
    {
      seed: (data) => {
        mkdirSync(data, { mode: 0o700 });
        symlinkSync(join(data, "nowhere"), join(data, "switchboard"));
      },
    },
  );
  await host.setSettings(on(port));
  await assertNoBind(host);
});
