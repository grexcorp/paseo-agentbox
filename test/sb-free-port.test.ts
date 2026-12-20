// The test helpers that hand the part a free listen port (`test/switchboard/stage2.ts`): when another process took
// the port before the part's bind, they move to another one, and the settings they return carry the port the part
// listens on (docs/classes/free-port-race.md).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Server } from "node:net";
import { heldPort, listenOnFreePort, listening, start, startOnFreePort } from "./switchboard/stage2";

const at = () => ({ stage2Enabled: true, listenAddress: "127.0.0.1" });

/**
 * Fails every bind of the first port other than 0 bound in this process with EADDRINUSE, as when another process took
 * the port the helper found free (the part's own retry fails too); the probes that find a free port bind port 0.
 * Returns that port.
 */
function takeFirstPort(t: TestContext): { failed: () => number | undefined } {
  let failed: number | undefined;
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    const first = args[0];
    const port = typeof first === "object" && first !== null ? (first as { port?: unknown }).port : first;
    if (typeof port === "number" && port !== 0 && (failed ?? port) === port) {
      failed = port;
      process.nextTick(() => this.emit("error", Object.assign(new Error("in use"), { code: "EADDRINUSE" })));
      return this;
    }
    return Reflect.apply(listen, this, args);
  });
  return { failed: () => failed };
}

test("listenOnFreePort moves to another free port when the part's bind fails with EADDRINUSE", async (t) => {
  const { host } = await start(t);
  const bind = takeFirstPort(t);
  const { listenPort } = await listenOnFreePort(host, at());
  assert.notEqual(bind.failed(), undefined, "the first bind failed");
  assert.notEqual(listenPort, bind.failed());
  assert.equal(await listening(listenPort), true);
});

test("startOnFreePort moves to another free port when the start's bind fails with EADDRINUSE", async (t) => {
  const bind = takeFirstPort(t);
  const { settings } = await startOnFreePort(t, at());
  assert.notEqual(bind.failed(), undefined, "the first bind failed");
  assert.notEqual(settings.listenPort, bind.failed());
  assert.equal(await listening(settings.listenPort), true);
});

test("a port that stays taken: listenOnFreePort gives up after five binds", async (t) => {
  const { host } = await start(t);
  const taken = await heldPort(t);
  const listen = Server.prototype.listen;
  // Every bind of the part lands on the held port.
  t.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    const first = args[0];
    if (typeof first === "object" && first !== null && (first as { port?: unknown }).port !== 0)
      args[0] = { ...(first as object), port: taken };
    return Reflect.apply(listen, this, args);
  });
  await assert.rejects(listenOnFreePort(host, at()), /no free port after 5 tries/);
});
