// After a read of saved settings that fails, the vault part (server/plugin.ts) and the Claude accounts
// (server/claude-accounts.ts) read them again by themselves (S8, C16) with the building block of
// server/apply-retries.ts, which Messages use too (SL9, `test/sb-settings-retry.test.ts`). The clock is the manual one,
// so a retry runs only when a test moves it on.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { MockInfisical } from "./mock-infisical";
import { boundChecked, builtInEnv, createHarness, openRequest, replaceSettingsRead, settle, until } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { workspace } from "./fake-host";

/** More than the settings retry's time. */
const PAST_RETRY_MS = 10_001;

let mock: MockInfisical;
before(async () => {
  mock = await new MockInfisical().start();
});
after(() => mock.stop());
beforeEach(() => {
  mock.services = [
    { name: "test-a", hostPattern: "a.example" },
    { name: "test-b", hostPattern: "b.example" },
  ];
  mock.sessions = [];
  mock.calls = [];
});

const account = (name: string) => ({ name, label: name, tokenCreated: "", autoSelect: true });

/**
 * The plugin with service test-b assigned and the Claude account a active; `unread`: its settings reads fail from the start;
 * `prepare` changes the host before the plugin starts.
 */
function start({ unread }: { unread: boolean }, prepare: (h: ReturnType<typeof createHarness>) => void = () => {}) {
  const h = createHarness(
    { infisicalUrl: mock.url, defaultServices: ["test-b"] },
    { probe: false, accounts: [account("a"), account("b")], activeAccount: "a" },
  );
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.fail["settings.read"] = unread;
  prepare(h);
  const logs: string[] = [];
  const { clock, advance } = manualClock({ wall: Date.now() });
  const stop = createPlugin(h.server, {
    time: clock,
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000_000,
    dataDir: join(h.dir, "data"),
  });
  let starts = 0;
  /** What a new start gets: whether it has a session, and its Claude account. */
  const open = async () => {
    const request = openRequest({ agentId: `agent-${++starts}`, provider: "claude", cwd: "/projects/prj-a" });
    const env = (await h.runHook("agent.open.before", { request }))?.env ?? {};
    return { session: env.AGENT_VAULT_PROXY !== undefined, account: env.CLAUDE_GATEWAY_ACCOUNT };
  };
  return { h, logs, advance, open, stop: () => stopOnManualClock(stop, advance) };
}

test("S8: after a start whose settings read failed, new starts get their session again once the settings can be read", async () => {
  const { h, open, advance, stop } = start({ unread: true });
  try {
    assert.equal((await open()).session, false, "no session while the settings are not known");
    h.fail["settings.read"] = false;
    assert.equal((await open()).session, false, "a start by itself does not read them again");
    advance(PAST_RETRY_MS);
    await settle();
    assert.equal((await open()).session, true);
  } finally {
    await stop();
  }
});

test("C16: after a start whose settings read failed, new starts get their Claude account again once the settings can be read", async () => {
  const { h, open, advance, stop } = start({ unread: true });
  try {
    assert.equal((await open()).account, undefined);
    h.fail["settings.read"] = false;
    assert.equal((await open()).account, undefined, "a start by itself does not read them again");
    advance(PAST_RETRY_MS);
    await settle();
    assert.equal((await open()).account, "a");
  } finally {
    await stop();
  }
});

test("S8: a service taken away while the settings could not be read leaves the sessions once they can", async () => {
  const { h, open, advance, stop } = start({ unread: false });
  try {
    assert.equal((await open()).session, true);
    h.fail["settings.read"] = true;
    h.setSettings({ defaultServices: [] });
    await settle();
    h.fail["settings.read"] = false;
    assert.equal((await open()).session, true, "the settings applied last go on");
    advance(PAST_RETRY_MS);
    await until(() => mock.sessions.every((s) => s.revokedAt !== null), "the session is revoked");
    assert.equal((await open()).session, false);
  } finally {
    await stop();
  }
});

test("C16: another active account chosen while the settings could not be read counts once they can", async () => {
  const { h, open, advance, stop } = start({ unread: false });
  try {
    assert.equal((await open()).account, "a");
    h.fail["settings.read"] = true;
    h.setClaudeSettings({ activeAccount: "b" });
    await settle();
    h.fail["settings.read"] = false;
    assert.equal((await open()).account, "a", "the settings applied last go on");
    advance(PAST_RETRY_MS);
    await settle();
    assert.equal((await open()).account, "b");
  } finally {
    await stop();
  }
});

/**
 * The plugin with a session given out, its client ID file moved (a new connection) while each apply's third settings
 * read fails: the one after the old connection's sessions were revoked. `works` ends that.
 */
async function startCutConnection() {
  let reads = 0;
  let failing = false;
  const run = start({ unread: false }, (harness) =>
    replaceSettingsRead(harness, async (real) => {
      reads++;
      if (failing && reads % 3 === 0) throw new Error("settings.read failed");
      return real();
    }),
  );
  assert.equal((await run.open()).session, true);
  const original = join(run.h.dir, "client-id");
  const moved = join(run.h.dir, "client-id-moved");
  copyFileSync(original, moved);
  reads = 0;
  failing = true;
  run.h.setSettings({ clientIdFile: moved });
  await until(() => reads === 3, "the read before it connects");
  await settle();
  assert.ok(
    mock.sessions.every((s) => s.revokedAt !== null),
    "the old connection's sessions are revoked",
  );
  return { ...run, original, works: () => (failing = false), reads: () => reads };
}

// In both, the old connection's client never logs in again: a new login is a new connection's.
test("S8: a connection change whose read fails after the old sessions were revoked connects by a retry", async () => {
  const { logs, open, advance, stop, works, reads } = await startCutConnection();
  try {
    for (const read of [6, 9]) {
      advance(PAST_RETRY_MS);
      await until(() => reads() === read, "the retry failed at the same read");
      await settle();
    }
    assert.equal(logs.filter((l) => /settings/.test(l)).length, 1, `one line per outage: ${logs.join(" | ")}`);
    works();
    const logins = mock.loginCount;
    advance(PAST_RETRY_MS);
    await settle();
    assert.equal((await open()).session, true);
    assert.ok(mock.loginCount > logins, "connected anew");
  } finally {
    await stop();
  }
});

test("S8: a connection change taken back after its read failed connects anew, not with the client it set aside", async () => {
  const { h, open, stop, original, works } = await startCutConnection();
  try {
    works();
    const logins = mock.loginCount;
    h.setSettings({ clientIdFile: original });
    await settle();
    assert.equal((await open()).session, true);
    assert.ok(mock.loginCount > logins, "connected anew");
  } finally {
    await stop();
  }
});

test("S8: a retry whose read still answers from before a change does not undo that change", async () => {
  let holding = false;
  let failing = false;
  const held: Array<() => void> = [];
  const { h, open, advance, stop } = start({ unread: false }, (harness) => {
    harness.setSettings({ defaultServices: [] });
    replaceSettingsRead(harness, async (real) => {
      if (failing) throw new Error("settings.read failed");
      const state = await real();
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      return state;
    });
  });
  try {
    await settle();
    failing = true;
    h.setSettings({ defaultServices: ["test-b"] });
    await settle();
    failing = false;
    holding = true;
    advance(PAST_RETRY_MS);
    await until(() => held.length === 1, "the retry reads the settings");
    // The service is taken away again, and the read of that change fails.
    h.setSettings({ defaultServices: [] });
    holding = false;
    failing = true;
    held[0]!();
    await settle();
    assert.equal((await open()).session, false, "the retry's older answer does not count");
  } finally {
    await stop();
  }
});

test("S8, C16: while the settings reads go on failing, each document says it once in the log, and the stop ends the retries", async () => {
  const { h, logs, advance, stop } = start({ unread: true });
  let reads = 0;
  Object.defineProperty(h.fail, "settings.read", { get: () => (reads++, true) });
  for (let i = 0; i < 4; i++) {
    const before = reads;
    advance(PAST_RETRY_MS);
    await until(() => reads >= before + 2, "both read their settings again");
    await settle();
  }
  assert.equal(logs.filter((l) => l.includes("could not read the settings")).length, 1, logs.join("\n"));
  assert.equal(logs.filter((l) => l.includes("could not read the Claude accounts settings")).length, 1);
  await stop();
  const before = reads;
  advance(PAST_RETRY_MS * 3);
  await settle();
  assert.equal(reads, before, "no read after the stop");
});

test("C16: a retry whose read still answers from before a change does not undo that change", async () => {
  /** While set, a read of the Claude accounts settings answers what was saved as it began, only once released. */
  let holding = false;
  const held: Array<() => void> = [];
  const { h, open, advance, stop } = start({ unread: true }, (harness) => {
    const register = harness.server.registerSettings.bind(harness.server);
    harness.server.registerSettings = (definition) => {
      const handle = register(definition);
      if (definition.id !== claudeSettingsDefinition.id) return handle;
      const read = async () => {
        const hold = holding;
        const state = await handle.read();
        if (hold) await new Promise<void>((resolve) => held.push(resolve));
        return state;
      };
      return { ...handle, read: read as typeof handle.read };
    };
  });
  try {
    await settle();
    h.fail["settings.read"] = false;
    holding = true;
    advance(PAST_RETRY_MS);
    await until(() => held.length === 1, "the retry reads the settings");
    holding = false;
    h.setClaudeSettings({ activeAccount: "b" });
    await settle();
    assert.equal((await open()).account, "b");
    held[0]!();
    await settle();
    assert.equal((await open()).account, "b", "the retry's older answer does not count");
  } finally {
    await stop();
  }
});
