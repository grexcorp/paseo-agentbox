// After a read of saved settings that fails, the vault part (server/plugin.ts) and the Claude accounts
// (server/claude-accounts.ts) read them again by themselves (S8, C16) with the building block of
// server/apply-retries.ts, which Messages use too (SL9, `test/sb-settings-retry.test.ts`). The clock is the manual one,
// so a retry runs only when a test moves it on.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_RETRY_MS } from "../server/apply-retries";
import { createPlugin } from "../server/plugin";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical } from "./mock-infisical";
import { boundChecked, builtInEnv, createHarness, openRequest, replaceSettingsRead, until } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { workspace } from "./fake-host";

/** More than the settings retry's time. */
const PAST_RETRY_MS = SETTINGS_RETRY_MS + 1;

/** The log line of each document's outage, written once. */
const UNREAD_LINES = {
  vault: "could not read the settings,",
  claude: "could not read the Claude accounts settings,",
};

/** Resolves once what the code does without waiting for a timer or for I/O has run. */
const flushed = () => new Promise<void>((resolve) => setImmediate(resolve));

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
 * The plugin with service test-b assigned and the Claude account a active; `failing`: its settings reads fail from the start;
 * `prepare` changes the host before the plugin starts.
 */
function start({ failing }: { failing: boolean }, prepare: (h: ReturnType<typeof createHarness>) => void = () => {}) {
  const h = createHarness(
    { infisicalUrl: mock.url, defaultServices: ["test-b"] },
    { probe: false, accounts: [account("a"), account("b")], activeAccount: "a" },
  );
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.fail["settings.read"] = failing;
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
  /** Waits until `document` could not be read for the first time in this outage; its retry is set by then. */
  const unread = (document: keyof typeof UNREAD_LINES) =>
    until(() => logs.some((line) => line.includes(UNREAD_LINES[document])), `${document}: could not be read`);
  let starts = 0;
  /** What a new start gets: whether it has a session, and its Claude account. */
  const open = async () => {
    const request = openRequest({ agentId: `agent-${++starts}`, provider: "claude", cwd: "/projects/prj-a" });
    const env = (await h.runHook("agent.open.before", { request }))?.env ?? {};
    return { session: env.AGENT_VAULT_PROXY !== undefined, account: env.CLAUDE_GATEWAY_ACCOUNT };
  };
  return { h, logs, advance, unread, open, stop: () => stopOnManualClock(stop, advance) };
}

test("S8: after a start whose settings read failed, new starts get their session again once the settings can be read", async () => {
  const { h, open, advance, unread, stop } = start({ failing: true });
  try {
    await unread("vault");
    assert.equal((await open()).session, false, "no session while the settings are not known");
    h.fail["settings.read"] = false;
    assert.equal((await open()).session, false, "a start by itself does not read them again");
    advance(PAST_RETRY_MS);
    await until(async () => (await open()).session, "a new start gets its session");
  } finally {
    await stop();
  }
});

test("C16: after a start whose settings read failed, new starts get their Claude account again once the settings can be read", async () => {
  const { h, open, advance, unread, stop } = start({ failing: true });
  try {
    await unread("claude");
    assert.equal((await open()).account, undefined);
    h.fail["settings.read"] = false;
    assert.equal((await open()).account, undefined, "a start by itself does not read them again");
    advance(PAST_RETRY_MS);
    await until(async () => (await open()).account === "a", "a new start gets its account");
  } finally {
    await stop();
  }
});

test("S8: a service taken away while the settings could not be read leaves the sessions once they can", async () => {
  const { h, open, advance, unread, stop } = start({ failing: false });
  try {
    assert.equal((await open()).session, true);
    h.fail["settings.read"] = true;
    h.setSettings({ defaultServices: [] });
    await unread("vault");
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
  const { h, open, advance, unread, stop } = start({ failing: false });
  try {
    assert.equal((await open()).account, "a");
    h.fail["settings.read"] = true;
    h.setClaudeSettings({ activeAccount: "b" });
    await unread("claude");
    h.fail["settings.read"] = false;
    assert.equal((await open()).account, "a", "the settings applied last go on");
    advance(PAST_RETRY_MS);
    await until(async () => (await open()).account === "b", "a new start gets the account chosen");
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
  const run = start({ failing: false }, (harness) =>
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
  await run.unread("vault");
  assert.ok(
    mock.sessions.every((s) => s.revokedAt !== null),
    "the old connection's sessions are revoked",
  );
  const logins = mock.loginCount;
  /** Waits until a start logged in to Infisical again, and says whether the last one got its session. */
  const connectedAnew = async () => {
    let session = false;
    await until(async () => {
      ({ session } = await run.open());
      return mock.loginCount > logins;
    }, "connected anew");
    return session;
  };
  return { ...run, original, connectedAnew, works: () => (failing = false), reads: () => reads };
}

// In both, the old connection's client never logs in again: a new login is a new connection's.
test("S8: a connection change whose read fails after the old sessions were revoked connects by a retry", async () => {
  const { logs, advance, connectedAnew, stop, works, reads } = await startCutConnection();
  try {
    for (const read of [6, 9]) {
      advance(PAST_RETRY_MS);
      await until(() => reads() === read, "the retry failed at the same read");
      await flushed();
    }
    assert.equal(logs.filter((l) => /settings/.test(l)).length, 1, `one line per outage: ${logs.join(" | ")}`);
    works();
    advance(PAST_RETRY_MS);
    assert.equal(await connectedAnew(), true);
  } finally {
    await stop();
  }
});

test("S8: a connection change taken back after its read failed connects anew, not with the client it set aside", async () => {
  const { h, connectedAnew, stop, original, works } = await startCutConnection();
  try {
    works();
    h.setSettings({ clientIdFile: original });
    assert.equal(await connectedAnew(), true);
  } finally {
    await stop();
  }
});

/** The plugin with a session given out from the pair stored in the app, and settings that cannot be read any more. */
async function startStoredUnread() {
  const run = start({ failing: false });
  const { h } = run;
  const pair = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, infisicalUrl: mock.url };
  const stored = (await h.rpc("agentbox.credentials.save", { ...pair, besideOwnFiles: true })) as {
    clientIdFile: string;
    clientSecretFile: string;
  };
  assert.equal((await run.open()).session, true);
  const { clientIdFile, clientSecretFile } = stored;
  h.setSettings({ clientIdFile, clientSecretFile });
  await until(() => mock.sessions.every((s) => s.revokedAt !== null), "the connection with the first files ended");
  assert.equal((await run.open()).session, true);
  return { ...run, pair };
}

const activeSessions = () => mock.sessions.filter((s) => s.revokedAt === null).length;

/** The client set aside answers no start and asks Infisical for nothing, also over a retry that fails. */
async function assertNoNewSession({
  open,
  advance,
}: Pick<Awaited<ReturnType<typeof startStoredUnread>>, "open" | "advance">) {
  assert.equal(activeSessions(), 0, "every session of the old connection was revoked");
  const made = mock.sessions.length;
  for (let i = 0; i < 2; i++) {
    assert.equal((await open()).session, false, "no session from the client set aside");
    advance(PAST_RETRY_MS);
    await flushed();
  }
  assert.equal(mock.sessions.length, made, "nor one Infisical made");
}

test("S8: after the stored credentials were deleted while the settings cannot be read, no start gets a session", async () => {
  const run = await startStoredUnread();
  try {
    // The deletion reads the settings only to connect anew, once the files are gone.
    run.h.fail["settings.read"] = true;
    await assert.rejects(run.h.rpc("agentbox.credentials.delete", {}));
    await assertNoNewSession(run);
    run.h.fail["settings.read"] = false;
    run.advance(PAST_RETRY_MS);
    await flushed();
    assert.equal((await run.open()).session, false, "nor once the settings can be read: there are no credentials");
  } finally {
    await run.stop();
  }
});

test("S8: after new credentials were stored while the settings cannot be read, starts wait for the new connection", async () => {
  let reads = 0;
  let failing = false;
  const run = await startStoredUnread();
  try {
    // The save reads the settings first; the read after the old sessions were revoked fails, and so do the retries.
    Object.defineProperty(run.h.fail, "settings.read", { configurable: true, get: () => failing && ++reads > 1 });
    failing = true;
    await assert.rejects(run.h.rpc("agentbox.credentials.save", run.pair));
    await assertNoNewSession(run);
    failing = false;
    run.advance(PAST_RETRY_MS);
    await until(async () => (await run.open()).session, "a start gets a session of the new connection");
  } finally {
    await run.stop();
  }
});

test("S8: after a connection change whose last read fails, no start gets a session of the client set aside", async () => {
  const run = await startCutConnection();
  try {
    await assertNoNewSession(run);
    run.works();
    run.advance(PAST_RETRY_MS);
    assert.equal(await run.connectedAnew(), true);
  } finally {
    await run.stop();
  }
});

test("S8: a retry whose read still answers from before a change does not undo that change, whichever of its reads it is", async () => {
  // A change of the connection reads three times: at its turn, with the launches held up, and before it connects.
  for (const nth of [1, 2, 3]) {
    let failing = false;
    let failed = 0;
    /** The reads until the one held; none is while 0. */
    let untilHeld = 0;
    let release: (() => void) | null = null;
    const { h, open, advance, unread, stop } = start({ failing: false }, (harness) => {
      harness.setSettings({ defaultServices: [] });
      replaceSettingsRead(harness, async (real) => {
        if (failing) {
          failed++;
          throw new Error("settings.read failed");
        }
        const state = await real();
        if (untilHeld > 0 && --untilHeld === 0) await new Promise<void>((resolve) => (release = resolve));
        return state;
      });
    });
    try {
      assert.equal((await open()).session, false, "no service assigned");
      const original = join(h.dir, "client-id");
      const moved = join(h.dir, "client-id-moved");
      copyFileSync(original, moved);
      failing = true;
      h.setSettings({ defaultServices: ["test-b"], clientIdFile: moved });
      await unread("vault");
      failing = false;
      untilHeld = nth;
      advance(PAST_RETRY_MS);
      await until(() => release !== null, `read ${nth} of the retry is under way`);
      // The change is taken back, and the read of that fails.
      h.setSettings({ defaultServices: [], clientIdFile: original });
      failing = true;
      release!();
      await until(() => failed >= 2, "the change's own read failed");
      await flushed();
      assert.equal((await open()).session, false, `the older answer of read ${nth} does not count`);
      failing = false;
      advance(PAST_RETRY_MS);
      await flushed();
      assert.equal((await open()).session, false, "nor once the settings can be read");
    } finally {
      await stop();
    }
  }
});

test("S8, C16: while the settings reads go on failing, each document says it once in the log, and the stop ends the retries", async () => {
  let reads = 0;
  // Every settings document of the plugin fails here, that of Messages (SL9) too.
  const { logs, advance, stop } = start({ failing: true }, (harness) =>
    Object.defineProperty(harness.fail, "settings.read", { get: () => (reads++, true) }),
  );
  await until(() => reads === 3, "each document read once");
  await flushed();
  for (const inAll of [6, 9, 12]) {
    advance(PAST_RETRY_MS);
    await until(() => reads === inAll, "each document read once more");
    await flushed();
  }
  for (const line of Object.values(UNREAD_LINES))
    assert.equal(logs.filter((l) => l.includes(line)).length, 1, logs.join("\n"));
  await stop();
  advance(PAST_RETRY_MS * 3);
  await flushed();
  assert.equal(reads, 12, "no read after the stop");
});

/**
 * `start` with reads of the Claude accounts settings a test can hold: one made while `hold(true)`, or from the start with
 * `holding`, answers what was saved as it began, only once released.
 */
function startHolding(options: { failing: boolean }, holding = false) {
  const held: Array<() => void> = [];
  const run = start(options, (harness) => {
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
  return { ...run, held, hold: (on: boolean) => void (holding = on) };
}

test("C16: a retry whose read still answers from before a change does not undo that change", async () => {
  const { h, open, advance, unread, stop, held, hold } = startHolding({ failing: true });
  try {
    await unread("claude");
    h.fail["settings.read"] = false;
    hold(true);
    advance(PAST_RETRY_MS);
    await until(() => held.length === 1, "the retry reads the settings");
    hold(false);
    h.setClaudeSettings({ activeAccount: "b" });
    await until(async () => (await open()).account === "b", "the change is applied");
    held[0]!();
    // The start answers only after programs have run, long after the retry went on with its answer.
    await open();
    assert.equal((await open()).account, "b", "the retry's older answer does not count");
  } finally {
    await stop();
  }
});

test("C16: of two changes the one saved last counts, also when the read of the earlier one answers after its own", async () => {
  const { h, open, stop, held, hold } = startHolding({ failing: false });
  try {
    assert.equal((await open()).account, "a");
    hold(true);
    h.setClaudeSettings({ activeAccount: "b" });
    await until(() => held.length === 1, "the first change is read");
    hold(false);
    h.setClaudeSettings({ accounts: [account("a"), account("c")], activeAccount: "c" });
    await until(async () => (await open()).account === "c", "the second change is applied");
    held[0]!();
    await open();
    assert.equal((await open()).account, "c", "the older answer does not count");
  } finally {
    await stop();
  }
});

test("C16: a change saved while the plugin's start still reads the settings leaves no agent's start without an account", async () => {
  const { h, open, stop, held } = startHolding({ failing: false }, true);
  try {
    await until(() => held.length === 1, "the plugin's start reads the settings");
    h.setClaudeSettings({ accounts: [account("a"), account("b"), account("c")] });
    const opening = open();
    held[0]!();
    assert.equal((await opening).account, "a");
  } finally {
    held.forEach((release) => release());
    await stop();
  }
});
