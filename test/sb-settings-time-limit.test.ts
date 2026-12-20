// The settings read that switches stage 2, ported from Switchboard's `test/settings-time-limit.test.ts`: it has the
// part's time limit for Paseo calls, and a read over it counts as unread (fail closed: stage 2 off, no badge,
// listener closed, one log line). The next settings change is applied normally; a late result of the abandoned
// read is ignored. The limit is injected small.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { waitAsLongAgain } from "./harness";
import type { Host } from "./switchboard/harness";
import { BADGE_VARIABLE, bindOnFreePort, listening, openRequest, startOnFreePort, waitFor } from "./switchboard/stage2";

const LIMIT_MS = 40;

/** Stage 2 on at 127.0.0.1, the port left to `bindOnFreePort`. */
const at = () => ({ stage2Enabled: true, listenAddress: "127.0.0.1" });
const on = (port: number) => ({ ...at(), listenPort: port });

const badge = async (host: Host): Promise<string | undefined> =>
  (await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE];

/** Starts the part with stage 2 on and waits until the badge is handed out and the listener answers. */
async function startOn(t: TestContext): Promise<{ host: Host; port: number }> {
  const {
    host,
    settings: { listenPort: port },
  } = await startOnFreePort(t, at(), { limits: { paseoCallMs: LIMIT_MS } });
  await waitFor(async () => (await badge(host)) !== undefined, "the badge");
  await waitFor(() => listening(port), "the listener");
  return { host, port };
}

/**
 * Stores stage 2 on with a free port without waiting for the store (a read may still hang), waits until the part has
 * applied it, and moves the port while the bind fails with EADDRINUSE (`bindOnFreePort`). Returns the port.
 */
async function switchOn(host: Host): Promise<number> {
  const bindStatus = () => host.rpc(listenerStatusRpc.name, {});
  const { listenPort } = await bindOnFreePort(at(), {
    begin: async (settings) => {
      void host.setSettings(settings);
      await waitFor(async () => {
        const now = await bindStatus();
        return (
          (now.state === "listening" && now.port === settings.listenPort) ||
          (now.state === "not-listening" && now.reason === "bind-failed")
        );
      }, "the settings applied");
    },
    status: bindStatus,
  });
  return listenPort;
}

/**
 * Makes the settings read hang, stores a settings change and waits until stage 2 is off: no badge and nothing
 * listening. Returns the settings log lines written meanwhile and how long it took.
 */
async function changeWhileReadHangs(
  host: Host,
  port: number,
  settings: unknown,
): Promise<{ lines: string[]; tookMs: number }> {
  const from = host.logs.length;
  const started = Date.now();
  host.late["settings.read"] = true;
  void host.setSettings(settings);
  await waitFor(async () => (await badge(host)) === undefined, "no badge");
  await waitFor(async () => !(await listening(port)), "the listener to close");
  return { lines: host.logs.slice(from).filter((line) => line.includes("settings")), tookMs: Date.now() - started };
}

test("a settings read over the time limit switches stage 2 off: no badge, the listener closed, one log line", async (t) => {
  const { host, port } = await startOn(t);
  const { lines } = await changeWhileReadHangs(host, port, on(port));
  assert.equal(lines.length, 1, `one log line, got ${JSON.stringify(lines)}`);
  assert.ok(lines[0]?.includes("stage 2 is off"), lines[0]);
  assert.ok(!/no answer from Paseo|within \d+ ms/.test(lines[0] ?? ""), `error message in the log: ${lines[0]}`);
  host.release("settings.read");
});

test("after a settings read over the time limit, the next settings change with a working read switches stage 2 back on", async (t) => {
  const { host, port } = await startOn(t);
  await changeWhileReadHangs(host, port, on(port));
  host.late["settings.read"] = false;
  const next = await switchOn(host);
  assert.equal(await listening(next), true, "the listener on the new port");
  assert.notEqual(await badge(host), undefined);
  host.release("settings.read");
});

test("a settings read that settles late, after the time limit, with stage 2 on does not switch stage 2 back on", async (t) => {
  const { host, port } = await startOn(t);
  const { tookMs } = await changeWhileReadHangs(host, port, on(port));
  host.late["settings.read"] = false;
  host.release("settings.read");
  // As long again as the switch off took: a late result that counted would have switched stage 2 on by then.
  await waitAsLongAgain(tookMs, { atLeastMs: LIMIT_MS * 3 });
  assert.equal(await badge(host), undefined);
  assert.equal(await listening(port), false);
});

test("a settings change stored while a read hangs is applied once that read is abandoned", async (t) => {
  const { host, port } = await startOn(t);
  host.late["settings.read"] = true;
  void host.setSettings({ stage2Enabled: false });
  // The read starts within the change's microtasks; only then does the next read work again.
  await new Promise((resolve) => setImmediate(resolve));
  host.late["settings.read"] = false;
  const next = await switchOn(host);
  assert.equal(await listening(next), true, "the listener on the new port");
  assert.notEqual(await badge(host), undefined);
  assert.equal(await listening(port), false);
  host.release("settings.read");
});
