// The listener status on the messages screen, ported from Switchboard's `test/listener-status.test.ts`: one value held
// in memory, replaced on every apply of the stage-2 settings, read by an RPC that makes no Paseo call and no CLI
// call. A reason carries at most an error code, never an error message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { Server } from "node:net";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import type { Host } from "./switchboard/harness";
import { bindOnFreePort, heldPort, listenOnFreePort, loggedBindStatus, start } from "./switchboard/stage2";

const status = (host: Host) => host.rpc(listenerStatusRpc.name, {});

/** Stage 2 on at 127.0.0.1, the port left to `listenOnFreePort`. */
const at = () => ({ stage2Enabled: true, listenAddress: "127.0.0.1" });

const on = (port: unknown, address: unknown = "127.0.0.1") => ({
  stage2Enabled: true,
  listenAddress: address,
  listenPort: port,
});

/** The status's state and reason fields, without the display text. */
async function kindOf(host: Host): Promise<Record<string, unknown>> {
  const { text: _text, ...rest } = await status(host);
  return rest;
}

test("stage 2 off: the status is off", async (t) => {
  const { host } = await start(t, { stage2Enabled: false });
  await host.setSettings({ stage2Enabled: false });
  assert.deepEqual(await kindOf(host), { state: "off" });
});

test("A-N5: while the job is not here, the status says so, not off, also with stage 2 on", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(t, { ...on(port), activeIn: "not-here" });
  await host.setSettings({ ...on(port), activeIn: "not-here" });
  const read = await status(host);
  assert.deepEqual({ ...read, text: undefined }, { state: "not-here", text: undefined });
  assert.ok(!read.text.startsWith("Off"), read.text);
});

test("A-N5, A-N7: right after a start the status waits for the first apply: listening, never off or not known yet", async (t) => {
  // Each try is a new start; a try whose port another process took is left for a start on another port.
  let host: Host | undefined;
  let first: Record<string, unknown> = {};
  const { listenPort: port } = await bindOnFreePort(
    { ...at(), activeIn: "agent-vault" },
    {
      begin: async (settings) => {
        ({ host } = await start(t, settings));
      },
      // No settings change and no wait: the first read is the first one after the start.
      status: async () => {
        const { text: _text, ...read } = await status(host!);
        first = read;
        return read;
      },
    },
  );
  assert.deepEqual(first, { state: "listening", address: "127.0.0.1", port });
});

test("stage 2 on with a free port on 127.0.0.1: listening on that address and port", async (t) => {
  const { host } = await start(t);
  const applied = await listenOnFreePort(host, at());
  const read = await status(host);
  assert.deepEqual(
    { ...read, text: undefined },
    { state: "listening", address: "127.0.0.1", port: applied.listenPort, text: undefined },
  );
  assert.ok(read.text.includes(`127.0.0.1:${applied.listenPort}`), read.text);
});

test("a port the test already bound: not listening, bind failed with the code EADDRINUSE only", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(t);
  await host.setSettings(on(port));
  const read = await status(host);
  assert.deepEqual(
    { ...read, text: undefined },
    { state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: undefined },
  );
  assert.ok(read.text.includes("EADDRINUSE"), read.text);
  assert.ok(!read.text.includes("address already in use"), `the error message reached the status: ${read.text}`);
});

for (const [what, settings, reason] of [
  ["no address", { stage2Enabled: true, listenPort: 8787 }, "missing"],
  ["no port", { stage2Enabled: true, listenAddress: "127.0.0.1" }, "missing"],
  ["the wildcard address 0.0.0.0", on(8787, "0.0.0.0"), "address"],
  ["the wildcard address ::", on(8787, "::"), "address"],
  ["port 0", on(0), "port"],
] as const) {
  test(`stage 2 on with ${what}: not listening, reason ${reason}`, async (t) => {
    const { host } = await start(t);
    await host.setSettings(settings);
    assert.deepEqual(await kindOf(host), { state: "not-listening", reason, code: null });
  });
}

test("a settings read that fails: not listening, the settings could not be read", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(t);
  host.fail["settings.read"] = true;
  await host.setSettings(on(port));
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "settings-unread", code: null });
});

test("a settings read over its time limit: not listening, the settings could not be read", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(t, {}, { limits: { paseoCallMs: 40 } });
  host.late["settings.read"] = true;
  await host.setSettings(on(port));
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "settings-unread", code: null });
  host.release("settings.read");
});

test("an invalid settings document: not listening, the settings document is invalid", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(t);
  await host.setSettings({ ...on(port), listenPort: "not a number" });
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "settings-invalid", code: null });
});

test("a refused private folder with stage 2 on: not listening, the private folder cannot be used", async (t) => {
  const port = await heldPort(t);
  const { host } = await start(
    t,
    {},
    {},
    {
      seed: (data) => {
        mkdirSync(data, { recursive: true, mode: 0o700 });
        writeFileSync(`${data}/switchboard`, "not a folder");
      },
    },
  );
  // With a listen target set the part does none of the job (TK4), and the line says so; what to do is the Messages
  // tab's phase, which knows whether Switchboard is on the host (MT1).
  await host.setSettings(on(port));
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "keys-refused", code: null });
  assert.equal(
    (await status(host)).text,
    "Not listening: the plugin's private folder cannot be used, so this plugin does none of the job while a listen address and port are set",
  );
  // Without one (port 0 is none), stage 1 still runs: the line says only why nothing listens.
  await host.setSettings(on(0));
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "store-refused", code: null });
  assert.equal((await status(host)).text, "Not listening: the plugin's private folder cannot be used");
});

test("a settings change that removes the cause: listening once applied, no earlier reason left", async (t) => {
  const { host } = await start(t);
  await host.setSettings(on(8787, "0.0.0.0"));
  assert.equal((await kindOf(host)).reason, "address");
  const applied = await listenOnFreePort(host, at());
  const read = await status(host);
  assert.deepEqual(Object.keys(read).sort(), ["address", "port", "state", "text"]);
  assert.deepEqual(
    { ...read, text: undefined },
    { state: "listening", address: "127.0.0.1", port: applied.listenPort, text: undefined },
  );
  assert.ok(!read.text.includes("not accepted"), read.text);
});

test("the status RPC makes no Paseo call and no CLI call", async (t) => {
  const fake = inProcessPaseo({ now: () => new Date().toISOString(), begin: async () => undefined });
  const { host } = await start(t, {}, {}, { runner: fake.runner });
  // No status RPC before the one measured: the first RPC hands the part the Paseo API.
  await listenOnFreePort(host, at(), loggedBindStatus(host));
  const paseoBefore = host.calls.length;
  const cliBefore = fake.calls.length;
  await status(host);
  assert.equal(host.calls.length, paseoBefore, "a Paseo call");
  assert.equal(fake.calls.length, cliBefore, "a CLI call");
});

const CANARY = "canary-7f3c9e1a-from-the-error";

for (const [what, code, shown] of [
  ["a plain code", "EACCES", "EACCES"],
  ["a code that is not a plain word", `E ${CANARY}`, null],
] as const) {
  test(`a bind error whose message carries a canary, with ${what}: the canary is not in the RPC's output`, async (t) => {
    // Every bind fails below, so the port is never bound.
    const port = 8787;
    const { host } = await start(t);
    // Every bind in this process fails while the settings are applied, with the canary in the message.
    const listen = t.mock.method(Server.prototype, "listen", function (this: Server) {
      process.nextTick(() => this.emit("error", Object.assign(new Error(`listen failed ${CANARY}`), { code })));
      return this;
    });
    await host.setSettings(on(port));
    listen.mock.restore();
    const read = await status(host);
    assert.ok(!JSON.stringify(read).includes(CANARY), `the canary reached the RPC's output: ${JSON.stringify(read)}`);
    assert.deepEqual(
      { ...read, text: undefined },
      { state: "not-listening", reason: "bind-failed", code: shown, text: undefined },
    );
  });
}
