// After a settings read that fails, stage 2 is off and nothing listens (SL3), and the part reads the settings again by
// itself (SL9) until it can. The clock is the manual one, so a retry runs only when a test moves it on.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { createHost, type Host } from "./switchboard/harness";
import { BADGE_VARIABLE, bindOnFreePort, listening, openRequest, start, startOnFreePort } from "./switchboard/stage2";

/** The settings retry's time in these tests. */
const RETRY_MS = 7_777;

const at = () => ({ stage2Enabled: true, listenAddress: "127.0.0.1" });

/** The listener's status once the applies under way have ended. */
const status = (host: Host) => host.rpc(listenerStatusRpc.name, {});
const badge = async (host: Host) => (await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE];
const unreadLines = (host: Host) => host.logs.filter((line) => line.includes("the settings could not be read"));

/** Counts the settings reads begun on `host`, which its `calls` do not record; `fails` makes each fail. */
function countReads(host: Host) {
  const settingsReads = { begun: 0, fails: false };
  Object.defineProperty(host.fail, "settings.read", {
    get: () => {
      settingsReads.begun++;
      return settingsReads.fails;
    },
  });
  return settingsReads;
}

/** The part listening, then a saved change whose settings read fails: nothing listens. */
async function startUnread(t: TestContext) {
  const { clock, advance } = manualClock();
  const { host, settings, stop } = await startOnFreePort(
    t,
    at(),
    { limits: { settingsRetryMs: RETRY_MS } },
    { time: clock },
  );
  assert.equal((await status(host)).state, "listening");
  const settingsReads = countReads(host);
  settingsReads.fails = true;
  await host.setSettings(settings);
  assert.equal((await status(host)).reason, "settings-unread");
  assert.equal(await listening(settings.listenPort), false, "closed while the settings are not known");
  return {
    host,
    settings,
    stop,
    advance,
    settingsReads,
    /** Moves the clock on by one retry time, and answers how many settings reads that brought, once applied. */
    async retry(): Promise<number> {
      const before = settingsReads.begun;
      advance(RETRY_MS);
      await status(host);
      return settingsReads.begun - before;
    },
  };
}

test("SL9: after a settings read that failed, the part listens again by itself once the settings can be read", async (t) => {
  const { host, settingsReads, retry } = await startUnread(t);
  settingsReads.fails = false;
  await retry();
  assert.equal((await status(host)).state, "listening");
  assert.notEqual(await badge(host), undefined);
  assert.equal(await retry(), 0, "no further retry once the settings were read");
});

test("SL9: while the settings reads go on failing, nothing listens, each retry time brings one read, and the log says it once", async (t) => {
  const { host, settings, settingsReads, retry } = await startUnread(t);
  for (let i = 0; i < 5; i++) {
    assert.equal(await retry(), 1, "one read per retry time");
    assert.equal((await status(host)).reason, "settings-unread");
    assert.equal(await listening(settings.listenPort), false);
    assert.equal(await badge(host), undefined);
  }
  assert.equal(unreadLines(host).length, 1, host.logs.join("\n"));
  settingsReads.fails = false;
  await retry();
  assert.equal((await status(host)).state, "listening");
  // The next outage is a new one.
  settingsReads.fails = true;
  await host.setSettings(settings);
  await status(host);
  assert.equal(unreadLines(host).length, 2, host.logs.join("\n"));
});

test("SL9: messages turned off while the settings cannot be read stay off once they can", async (t) => {
  const { host, settings, settingsReads, retry } = await startUnread(t);
  await host.setSettings({ ...settings, stage2Enabled: false });
  assert.equal((await status(host)).reason, "settings-unread", "the change could not be read either");
  settingsReads.fails = false;
  await retry();
  assert.equal((await status(host)).state, "off");
  assert.equal(await listening(settings.listenPort), false);
  assert.equal(await retry(), 0);
});

test("SL9: a retry whose read still saw messages on opens nothing once a change was saved meanwhile", async (t) => {
  const { host, settings, settingsReads, advance } = await startUnread(t);
  const listened = () => host.logs.filter((line) => line.includes("listening on")).length;
  const before = listened();
  assert.ok(before > 0, "the log tells each time the listener opens");
  settingsReads.fails = false;
  host.late["settings.read"] = true;
  const begun = settingsReads.begun;
  advance(RETRY_MS);
  await until(() => settingsReads.begun > begun, "the retry reads the settings");
  // Turned off, and the retry's read still answers with the document from before.
  const off = host.setSettings({ ...settings, stage2Enabled: false });
  const stale = host.setSettings(settings);
  host.release("settings.read");
  // The changes' own applies read next: the retry has ended by then.
  await until(() => settingsReads.begun > begun + 1, "the change's own read");
  assert.equal(listened(), before, "the retry opened nothing");
  assert.equal(await listening(settings.listenPort), false);
  const last = host.setSettings({ ...settings, stage2Enabled: false });
  host.late["settings.read"] = false;
  host.release("settings.read");
  await Promise.all([off, stale, last]);
  assert.equal((await status(host)).state, "off");
  assert.equal(listened(), before);
});

test("SL9: the plugin's stop ends the retries", async (t) => {
  const { settings, settingsReads, stop, advance } = await startUnread(t);
  settingsReads.fails = false;
  const begun = settingsReads.begun;
  await stop();
  advance(RETRY_MS * 5);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settingsReads.begun, begun, "no read after the stop");
  assert.equal(await listening(settings.listenPort), false);
});

test("SL9: a start whose settings read fails listens once a retry can read them", async (t) => {
  const { clock, advance } = manualClock();
  const host = createHost();
  const settingsReads = countReads(host);
  settingsReads.fails = true;
  const { listenPort } = await bindOnFreePort(at(), {
    begin: async (first) => {
      await start(t, first, { limits: { settingsRetryMs: RETRY_MS } }, { host, time: clock });
      assert.equal((await status(host)).reason, "settings-unread");
      settingsReads.fails = false;
      advance(RETRY_MS);
    },
    apply: (moved) => host.setSettings(moved),
    status: () => status(host),
  });
  assert.deepEqual(await status(host).then(({ state, port }) => ({ state, port })), {
    state: "listening",
    port: listenPort,
  });
});
