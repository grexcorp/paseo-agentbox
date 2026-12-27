// Log lines of stage 2 that describe an error, ported from Switchboard's `test/log-error-text.test.ts`: each gives the
// error's code, or else its class name, when that is a plain word, and otherwise just "error". Nothing from the
// error's message reaches the log, so every error here carries a canary in its message: a fixed string where the
// test raises the error itself, the private folder's path where the file system raises it. The keys' own refusals
// are in `test/sb-core.test.ts`, the schedule list's in its tests.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { Server } from "node:net";
import { join } from "node:path";
import {
  agentSchedulesRpc,
  instructionsRpc,
  listenerStatusRpc,
  listsRpc,
  pairNotesRpc,
  setTokenRpc,
  tokenStatusRpc,
} from "../shared/switchboard/rpc";
import { createHost, type Host } from "./switchboard/harness";
import { TOKEN, bindOnFreePort, dataDir, heldPort, start, type Started } from "./switchboard/stage2";

/** The log lines that carry `canary`; a test expects none. */
const carrying = (host: Host, canary: string) => host.logs.filter((line) => line.includes(canary));

/** The one log line that contains `words`. */
function lineWith(host: Host, words: string): string {
  const lines = host.logs.filter((line) => line.includes(words));
  assert.equal(lines.length, 1, `one log line with ${JSON.stringify(words)}: ${JSON.stringify(host.logs)}`);
  return lines[0]!;
}

test("the token RPC when the hash cannot be stored: the log line gives the error's code, not its message", async (t) => {
  const { host } = await start(t);
  // Once the status answers, the keys are open. A folder that is not empty where the hash file belongs: the write
  // cannot replace it, and the file system's message names both paths.
  await host.rpc(tokenStatusRpc.name, {});
  mkdirSync(join(dataDir(host), "token-sha256", "in-the-way"), { recursive: true });
  await assert.rejects(host.rpc(setTokenRpc.name, { token: TOKEN }), /could not be stored/);
  assert.match(
    lineWith(host, "agentbox.sb.token.set failed"),
    /^switchboard: agentbox\.sb\.token\.set failed: error \(E[A-Z]+\)$/,
  );
  assert.deepEqual(carrying(host, host.dir), [], "log lines with the private folder's path");
});

const CANARY = "canary-4d1e8b72-from-the-error";

/**
 * Starts the part with stage 2 off and waits for the apply at the start, so that the settings change a test makes
 * next is applied once and writes one line.
 */
async function settled(t: TestContext, host: Host = createHost()): Promise<Started> {
  const started = await start(t, {}, {}, { host });
  await host.setSettings({});
  return started;
}

/** An error as Paseo or Node might raise it: the canary in its message, and a code when given. */
const marked = (code?: string) =>
  Object.assign(new Error(`something failed, ${CANARY}`), code === undefined ? {} : { code });

test("settings that cannot be applied: the log line gives the error's code, not its message", async (t) => {
  const host = createHost();
  // A settings read that answers with a state the part cannot even look at.
  const register = host.server.registerSettings.bind(host.server);
  const broken = { on: false };
  host.server.registerSettings = ((definition: Parameters<typeof register>[0]) => {
    const settings = register(definition);
    const unreadable = {
      get status(): never {
        throw marked("E_STATE");
      },
    };
    return { ...settings, read: async () => (broken.on ? unreadable : settings.read()) };
  }) as typeof host.server.registerSettings;
  await settled(t, host);
  broken.on = true;
  // The part never binds with the settings unreadable; the test holds the port, so no other process takes it either.
  await host.setSettings({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: await heldPort(t) });
  assert.equal(
    lineWith(host, "the settings could not be applied"),
    "switchboard: the settings could not be applied, stage 2 is off: error (E_STATE)",
  );
  assert.deepEqual(carrying(host, CANARY), [], "log lines with the canary");
  // The status the screen shows: the reason, no code.
  const { text: _text, ...status } = await host.rpc(listenerStatusRpc.name, {});
  assert.deepEqual(status, { state: "not-listening", reason: "apply-failed", code: null });
});

const on = (port: number) => ({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });

for (const [what, code, logged] of [
  ["a plain code", "EACCES", ", the listener stays off: error (EACCES)"],
  ["a code the part tries again", "EADDRNOTAVAIL", " yet, tried again until it can: error (EADDRNOTAVAIL)"],
  ["a code that is not a plain word", `E ${CANARY}`, " yet, tried again until it can: error (Error)"],
  ["no code", undefined, " yet, tried again until it can: error (Error)"],
] as const) {
  test(`a bind that fails with ${what}: the log line ends in "${logged}"`, async (t) => {
    // Every bind fails below, so the port is never bound.
    const port = 8787;
    const { host } = await settled(t);
    // Every bind in this process fails while the settings are applied.
    const listen = t.mock.method(Server.prototype, "listen", function (this: Server) {
      process.nextTick(() => this.emit("error", marked(code)));
      return this;
    });
    await host.setSettings(on(port));
    listen.mock.restore();
    assert.equal(lineWith(host, "cannot listen"), `switchboard: cannot listen on 127.0.0.1:${port}${logged}`);
    assert.deepEqual(carrying(host, CANARY), [], "log lines with the canary");
  });
}

test("an error of the running listener: the log line gives the error's code, not its message", async (t) => {
  const { host } = await settled(t);
  // The servers that start to listen while the settings with the port the part listens on are applied: the part's
  // listener.
  const servers: Server[] = [];
  const realListen = Server.prototype.listen;
  const listen = t.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    servers.push(this);
    return Reflect.apply(realListen, this, args);
  });
  const { listenPort: port } = await bindOnFreePort(
    { stage2Enabled: true, listenAddress: "127.0.0.1" },
    {
      begin: (settings) => {
        servers.length = 0;
        return host.setSettings(settings);
      },
      status: () => host.rpc(listenerStatusRpc.name, {}),
    },
  );
  listen.mock.restore();
  assert.equal(servers.length, 1, "the part's listener");
  lineWith(host, `listening on 127.0.0.1:${port}`);
  servers[0]!.emit("error", marked("EMFILE"));
  assert.equal(
    lineWith(host, `listener on 127.0.0.1:${port}`),
    `switchboard: listener on 127.0.0.1:${port}: error (EMFILE)`,
  );
  assert.deepEqual(carrying(host, CANARY), [], "log lines with the canary");
});

// A Paseo error can carry anything, here the service token: it must not reach the log.
const LEAK = `upstream diagnostic, token ${TOKEN}`;

test("the instructions RPC with Paseo's project list failing: the log line carries no part of the upstream message", async (t) => {
  const { host } = await start(t, { stage2Enabled: true });
  await host.rpc(setTokenRpc.name, { token: TOKEN });
  host.paseo.projects.list = async () => {
    throw new Error(LEAK);
  };
  await assert.rejects(host.rpc(instructionsRpc.name, { projectId: "prj_aaaaaaaaaaaaaaaa" }));
  const leaked = host.logs.filter((line) => line.includes(LEAK) || line.includes(TOKEN));
  assert.deepEqual(leaked, [], "log lines with the upstream message");
});

const RPC_FAILURES: Array<{ rpc: string; breaks: string; fail(host: Host): void; message: string }> = [
  {
    rpc: listsRpc.name,
    breaks: "providers.snapshot",
    fail: (host) => {
      host.paseo.providers.snapshot = async () => {
        throw new Error(LEAK);
      };
    },
    message: LEAK,
  },
  {
    rpc: pairNotesRpc.name,
    breaks: "projects.list",
    fail: (host) => {
      host.paseo.projects.list = async () => {
        throw new Error(LEAK);
      };
    },
    message: LEAK,
  },
  {
    rpc: agentSchedulesRpc.name,
    breaks: "the settings read",
    fail: (host) => {
      host.fail["settings.read"] = true;
    },
    // The fake's fixed message; it must not appear either.
    message: "settings.read failed",
  },
];

for (const c of RPC_FAILURES) {
  test(`${c.rpc} with ${c.breaks} failing: the log line carries no part of the upstream message`, async (t) => {
    const { host } = await start(t, {});
    await host.rpc(setTokenRpc.name, { token: TOKEN });
    c.fail(host);
    await assert.rejects(host.rpc(c.rpc, {}));
    const leaked = host.logs.filter((line) => line.includes(c.message) || line.includes(TOKEN));
    assert.deepEqual(leaked, [], "log lines with the upstream message");
  });
}
