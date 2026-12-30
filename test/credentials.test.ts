import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { CredentialStore } from "../server/credential-store";
import { DataFolder } from "../server/data-dir";
import { createPlugin, CREDENTIALS_LOOK_MS } from "../server/plugin";
import { forgetRefusedLogins, InfisicalClient } from "../server/infisical";
import type { Settings } from "../shared/settings";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical } from "./mock-infisical";
import { createHarness, openRequest, settle, until, boundChecked, mockClient, builtInEnv } from "./harness";
import { workspace } from "./fake-host";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { messageOf } from "../shared/one-line";
import { tempDir } from "./temp-dir";

const CA_A = readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8");

let mock: MockInfisical;

before(async () => {
  mock = await new MockInfisical().start();
});
after(async () => {
  await mock.stop();
});
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [{ name: "test-b", hostPattern: "postman-echo.com" }];
  mock.sessions = [];
  mock.calls = [];
  mock.caPem = CA_A;
  mock.delays = {};
  mock.loginStatus = null;
});

/** A host where nothing is set up yet but the addresses: the credential paths are empty. */
function start(settings: Record<string, unknown> = {}, deps: Parameters<typeof createPlugin>[1] = {}) {
  const h = createHarness({
    infisicalUrl: mock.url,
    proxyUrl: mock.proxyUrl,
    caFile: "",
    clientIdFile: "",
    clientSecretFile: "",
    defaultServices: ["test-b"],
    ...settings,
  });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const dataDir = join(h.dir, "data");
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir,
    ...deps,
  });
  const open = async () => (await h.runHook("agent.open.before", { request: openRequest() }))?.env;
  return { h, stop, logs, dataDir, open };
}

test("stored credentials land in private files and only their paths come back", async () => {
  const { h, stop, dataDir, logs } = start();
  assert.equal((await h.rpc("agentbox.credentials", {})).storedAt, null);
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: ` ${CLIENT_ID} `,
    clientSecret: CLIENT_SECRET + "\n",
    infisicalUrl: mock.url,
  });
  const dir = join(dataDir, "credentials");
  assert.deepEqual(Object.keys(stored).sort(), ["clientIdFile", "clientSecretFile", "storedAt", "unrevoked"]);
  assert.equal(stored.clientIdFile, join(dir, "client-id"));
  assert.equal(readFileSync(stored.clientIdFile, "utf8"), CLIENT_ID + "\n");
  assert.equal(readFileSync(stored.clientSecretFile, "utf8"), CLIENT_SECRET + "\n");
  assert.equal(statSync(dataDir).mode & 0o777, 0o700);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(stored.clientIdFile).mode & 0o777, 0o600);
  assert.equal(statSync(stored.clientSecretFile).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir).sort(), ["client-id", "client-secret", "fingerprint"], "no temporary files left");

  const status = await h.rpc("agentbox.credentials", {});
  assert.ok(status.storedAt);
  assert.equal(status.inUse, false);
  const text = JSON.stringify(stored) + JSON.stringify(status) + logs.join("\n");
  assert.ok(!text.includes(CLIENT_SECRET));
  assert.ok(!text.includes(CLIENT_ID));
  await stop();
});

test("from an empty host: store, point the settings at the files, test, launch", async () => {
  const { h, stop, open } = start();
  assert.equal((await open())?.AGENT_VAULT_PROXY, undefined, "nothing set up: a launch gets no session");
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  assert.equal((await h.rpc("agentbox.credentials", {})).inUse, true);
  const result = await h.rpc("agentbox.test-connection", {});
  assert.equal(result.ok, true, JSON.stringify(result.steps));
  const env = await open();
  assert.ok(env.AGENT_VAULT_PROXY);
  assert.ok(env.AGENT_VAULT_CA_FILE);
  assert.ok(!JSON.stringify(h.settings()).includes(CLIENT_SECRET));
  await stop();
});

test("hand-set credential paths: the form stores nothing", async () => {
  const { h, stop, dataDir } = start({ clientIdFile: "/etc/paseo/id", clientSecretFile: "" });
  await assert.rejects(
    h.rpc("agentbox.credentials.save", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, infisicalUrl: mock.url }),
    /set by hand/,
  );
  assert.equal(existsSync(join(dataDir, "credentials")), false);
  assert.equal((await h.rpc("agentbox.credentials", {})).setByHand, true);
  await stop();
});

test("a pair stored beside files set by hand: only when the app says so, and those files stay in use with their sessions until the settings name the stored ones", async () => {
  const { h, stop, open } = start();
  h.setSettings({ clientIdFile: join(h.dir, "client-id"), clientSecretFile: join(h.dir, "client-secret") });
  await open();
  assert.equal(mock.activeSessions().length, 1);
  const pair = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, infisicalUrl: mock.url };
  await assert.rejects(h.rpc("agentbox.credentials.save", pair), /set by hand/);
  const logins = () => mock.calls.filter((c) => c.path.endsWith("/login")).length;
  const had = logins();
  const stored = await h.rpc("agentbox.credentials.save", { ...pair, besideOwnFiles: true });
  // A store that connects anew has revoked by its answer, and the next launch has to log in again.
  assert.equal(mock.activeSessions().length, 1, "nothing is revoked yet");
  assert.ok((await open()).AGENT_VAULT_PROXY);
  assert.deepEqual([mock.activeSessions().length, logins()], [1, had], "nor connected anew");
  assert.equal((await h.rpc("agentbox.credentials", {})).inUse, false);

  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await until(() => mock.activeSessions().length === 0, "the settings revoke, as any change of the connection does");
  assert.ok((await open()).AGENT_VAULT_PROXY, "the stored pair works");
  await stop();
});

test("replacing or deleting the credentials revokes this host's sessions", async () => {
  const { h, stop, open } = start();
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await open();
  assert.equal(mock.activeSessions().length, 1);

  await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  await settle(100);
  assert.equal(mock.activeSessions().length, 0, "replace revokes");
  const again = await open();
  assert.ok(again.AGENT_VAULT_PROXY, "the new credentials work");
  assert.equal(mock.activeSessions().length, 1);

  assert.deepEqual(await h.rpc("agentbox.credentials.delete", {}), { removed: true, unrevoked: 0 });
  await settle(100);
  assert.equal(mock.activeSessions().length, 0, "delete revokes");
  assert.equal(existsSync(stored.clientSecretFile), false);
  assert.equal((await h.rpc("agentbox.credentials", {})).storedAt, null);
  assert.deepEqual(await h.rpc("agentbox.credentials.delete", {}), { removed: false, unrevoked: 0 });
  await stop();
});

test("malformed values are refused without repeating them", async () => {
  const { h, stop } = start();
  await assert.rejects(
    h.rpc("agentbox.credentials.save", { clientId: CLIENT_ID, clientSecret: "two words", infisicalUrl: mock.url }),
    (error: Error) => /client secret looks wrong/.test(error.message) && !error.message.includes("two words"),
  );
  await assert.rejects(
    h.rpc("agentbox.credentials.save", { clientId: "", clientSecret: CLIENT_SECRET, infisicalUrl: mock.url }),
    /client ID/,
  );
  await stop();
});

test("review: deleting revokes even when the access token has expired meanwhile", async () => {
  const { h, stop, open } = start();
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await open();
  assert.equal(mock.activeSessions().length, 1);
  mock.expireAccessTokens();
  await h.rpc("agentbox.credentials.delete", {});
  assert.equal(mock.activeSessions().length, 0, "revoked while the files were still there");
  await stop();
});

test("review: a rate-limited login is not remembered as refused credentials", async () => {
  const client = () =>
    new InfisicalClient({
      baseUrl: mock.url,
      projectId: "p",
      readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
    });
  mock.loginStatus = 429;
  await assert.rejects(client().checkLogin(), /Rate limit/);
  mock.loginStatus = null;
  await client().checkLogin();
});

test("review: a test asked for after a change does not join a run that started before it", async () => {
  const { h, stop } = start();
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await settle();
  mock.delays = { "/api/v1/agent-vault/services": 300 };
  mock.loginAttempts = 0;
  const first = h.rpc("agentbox.test-connection", {});
  await settle(50);
  const joined = h.rpc("agentbox.test-connection", {});
  await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  const fresh = h.rpc("agentbox.test-connection", {});
  const [a, b, c] = await Promise.all([first, joined, fresh]);
  assert.equal(a, b, "same settings: same run");
  assert.notEqual(a, c, "new credentials: a run of its own");
  assert.equal(c.ok, true);
  await stop();
});

test("hardening: deleting while Infisical is down reports the sessions it could not revoke", async () => {
  const { h, stop, open } = start();
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await open();
  mock.failAll = 503;
  const r = await h.rpc("agentbox.credentials.delete", {});
  mock.failAll = null;
  assert.deepEqual(r, { removed: true, unrevoked: 1 });
  await stop();
});

test("backlog 33: a revocation refused with undefined counts as failed, is logged and stays queued", async () => {
  let revocations = 0;
  const { h, stop, logs, open } = start(
    {},
    {
      createApi: (s) =>
        mockClient(s, () => ({
          revokeSession: () => {
            revocations++;
            return Promise.reject(undefined);
          },
        })),
    },
  );
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await open();
  const r = await h.rpc("agentbox.credentials.delete", {});
  assert.deepEqual(r, { removed: true, unrevoked: 1 });
  assert.ok(
    logs.some((l) => /could not revoke a session/.test(l)),
    `the failure is logged: ${logs.join(" | ")}`,
  );
  const before = revocations;
  await stop();
  assert.ok(revocations > before, "the session stayed queued and the stop tried again");
});

/** A host whose settings name the stored pair as `name` gives each file's path, with one session. */
async function storedAndNamed(name: (h: ReturnType<typeof start>["h"], file: string) => string) {
  mock.sessions = [];
  const run = start();
  const pair = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, infisicalUrl: mock.url, besideOwnFiles: true };
  const save = () => run.h.rpc("agentbox.credentials.save", pair);
  const { clientIdFile, clientSecretFile } = await save();
  run.h.setSettings({ clientIdFile: name(run.h, clientIdFile), clientSecretFile: name(run.h, clientSecretFile) });
  assert.ok((await run.open())?.AGENT_VAULT_PROXY);
  assert.equal(mock.activeSessions().length, 1);
  return { ...run, save, remove: () => run.h.rpc("agentbox.credentials.delete", {}) };
}

/** The ways the settings lead to the place of a stored file. */
const WAYS: Record<string, Parameters<typeof storedAndNamed>[0]> = {
  directly: (_h, file) => file,
  "through a linked folder": (h, file) => {
    const linked = join(h.dir, "linked");
    if (!existsSync(linked)) symlinkSync(dirname(file), linked);
    return join(linked, basename(file));
  },
  "through a link to each file": (h, file) => {
    const linked = join(h.dir, `my-${basename(file)}`);
    symlinkSync(file, linked);
    return linked;
  },
  "one file directly, the other through a link": (h, file) => {
    if (basename(file) === "client-id") return file;
    symlinkSync(file, join(h.dir, "my-secret"));
    return join(h.dir, "my-secret");
  },
};

test("B278: a Store or a deletion over a pair the settings name through a link revokes its sessions, or says which it could not, as over one named directly", async (t) => {
  for (const [way, name] of Object.entries(WAYS))
    for (const act of ["save", "remove"] as const)
      await t.test(`${act}, named ${way}`, async () => {
        const up = await storedAndNamed(name);
        assert.equal((await up[act]()).unrevoked, 0);
        assert.deepEqual(mock.activeSessions(), [], "the old sessions are revoked");
        const again = (await up.open())?.AGENT_VAULT_PROXY !== undefined;
        assert.equal(again, act === "save", "what is stored now is what a start uses");
        await up.stop();

        const down = await storedAndNamed(name);
        mock.failAll = 503;
        const { unrevoked } = await down[act]();
        mock.failAll = null;
        assert.equal(unrevoked, 1, "the answer names the session that stays");
        await down.stop();
        assert.ok(![...up.logs, ...down.logs].join("\n").includes(CLIENT_SECRET));
      });
});

test("B278: a Store over a pair the settings name through a link revokes its sessions also while the stored files are missing or links themselves, as over one named directly", async (t) => {
  const byHand: Record<string, (dir: string, h: ReturnType<typeof start>["h"]) => void> = {
    "the files deleted": (dir) => {
      for (const name of ["client-id", "client-secret"]) rmSync(join(dir, name));
    },
    "the folder deleted": (dir) => rmSync(dir, { recursive: true }),
    "the files moved away, links to them in their place": (dir, h) => {
      mkdirSync(join(h.dir, "mine"));
      for (const name of ["client-id", "client-secret"]) {
        const mine = join(h.dir, "mine", `the-${name}`);
        renameSync(join(dir, name), mine);
        symlinkSync(mine, join(dir, name));
      }
    },
  };
  for (const [way, name] of Object.entries(WAYS))
    for (const [what, change] of Object.entries(byHand))
      await t.test(`named ${way}, ${what} by hand`, async () => {
        const { h, stop, dataDir, open, save } = await storedAndNamed(name);
        change(join(dataDir, "credentials"), h);
        assert.equal((await save()).unrevoked, 0);
        assert.deepEqual(mock.activeSessions(), [], "the old sessions are revoked");
        assert.ok((await open())?.AGENT_VAULT_PROXY, "what is stored now is what a start uses");
        await stop();
      });
});

/** While `work` runs, every read below `folder` does what `instead` says, as on a mount whose server is gone. */
async function withDeadMount(folder: string, instead: () => Promise<never>, work: () => Promise<void>): Promise<void> {
  const calls = fsp as unknown as Record<string, (...args: unknown[]) => unknown>;
  const real = Object.fromEntries(
    ["realpath", "stat", "lstat", "readlink", "open", "readFile"].map((call) => [call, calls[call]!]),
  );
  for (const [call, run] of Object.entries(real))
    calls[call] = (...args) => (String(args[0]).startsWith(folder) ? instead() : run(...args));
  syncBuiltinESMExports();
  try {
    await work();
  } finally {
    Object.assign(calls, real);
    syncBuiltinESMExports();
  }
}

test("B278: a Store beside own files on a mount that is gone ends, revokes the sessions as it can't know whether they change, and starts go on with the stored pair", async (t) => {
  const estale = () => Promise.reject(Object.assign(new Error("ESTALE: stale file handle"), { code: "ESTALE" }));
  for (const [what, instead, waits] of [
    ["never answers", () => new Promise<never>(() => undefined), true],
    ["answers with an error", estale, false],
  ] as const)
    await t.test(what, async () => {
      mock.sessions = [];
      const time = manualClock({ wall: Date.now() });
      const { h, stop, open } = start({}, { time: time.clock });
      const own = join(h.dir, "mount");
      mkdirSync(own);
      for (const name of ["client-id", "client-secret"]) copyFileSync(join(h.dir, name), join(own, name));
      h.setSettings({ clientIdFile: join(own, "client-id"), clientSecretFile: join(own, "client-secret") });
      assert.ok((await open())?.AGENT_VAULT_PROXY);
      assert.equal(mock.activeSessions().length, 1);
      await withDeadMount(own, instead, async () => {
        const mark = time.mark();
        const saving = h.rpc("agentbox.credentials.save", {
          clientId: CLIENT_ID,
          clientSecret: CLIENT_SECRET,
          infisicalUrl: mock.url,
          besideOwnFiles: true,
        });
        if (waits) {
          await until(
            () => time.setSince(mark).includes(CREDENTIALS_LOOK_MS),
            "the look at the files has a time limit",
          );
          time.advance(CREDENTIALS_LOOK_MS);
        }
        const { unrevoked, clientIdFile, clientSecretFile } = await saving;
        assert.equal(unrevoked, 0);
        assert.deepEqual(mock.activeSessions(), [], "nothing stays active unsaid");
        h.setSettings({ clientIdFile, clientSecretFile });
        assert.ok((await open())?.AGENT_VAULT_PROXY, "a start uses the stored pair");
      });
      await stopOnManualClock(stop, time.advance);
    });
});

test("B278: a stored pair beside own files on a mount that never answers is not taken back nor called unused, and starts go on", async () => {
  const time = manualClock({ wall: Date.now() });
  const { h, stop, open } = start({}, { time: time.clock });
  const own = join(h.dir, "mount");
  mkdirSync(own);
  for (const name of ["client-id", "client-secret"]) copyFileSync(join(h.dir, name), join(own, name));
  h.setSettings({ clientIdFile: join(own, "client-id"), clientSecretFile: join(own, "client-secret") });
  assert.ok((await open())?.AGENT_VAULT_PROXY);
  const { storedAt, clientIdFile, clientSecretFile } = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
    besideOwnFiles: true,
  });
  const never = () => new Promise<never>(() => undefined);
  await withDeadMount(own, never, async () => {
    /** What `call` answers once its look at the files has run out of time. */
    const outOfTime = async <Answer>(call: () => Promise<Answer>): Promise<Answer> => {
      const mark = time.mark();
      const answer = call();
      await until(() => time.setSince(mark).includes(CREDENTIALS_LOOK_MS), "the look at the files has a time limit");
      time.advance(CREDENTIALS_LOOK_MS);
      return answer;
    };
    assert.equal((await outOfTime(() => h.rpc("agentbox.credentials", {}))).unused, false);
    const taken = await outOfTime(() => h.rpc("agentbox.credentials.delete-unused", { storedAt }));
    assert.deepEqual(taken, { removed: false });
    assert.ok(existsSync(clientIdFile) && existsSync(clientSecretFile), "the pair stays");
    h.setSettings({ clientIdFile, clientSecretFile });
    assert.ok((await open())?.AGENT_VAULT_PROXY, "a start uses the stored pair");
  });
  await stopOnManualClock(stop, time.advance);
});

test("B278: a daemon start while own files lie on a mount that never answers applies the settings, and a Store beside them and the starts go on", async (t) => {
  for (const [what, earlier] of [
    ["nothing stored", false],
    ["beside a pair of an earlier version", true],
  ] as const)
    await t.test(what, async () => {
      const { h, stop: stopFirst, dataDir, open } = start({ onFailure: "block" });
      const pair = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, infisicalUrl: mock.url, besideOwnFiles: true };
      const own = join(h.dir, "mount");
      mkdirSync(own);
      for (const name of ["client-id", "client-secret"]) copyFileSync(join(h.dir, name), join(own, name));
      h.setSettings({ clientIdFile: join(own, "client-id"), clientSecretFile: join(own, "client-secret") });
      const fingerprint = join(dataDir, "credentials", "fingerprint");
      const line = (n: number) => readFileSync(fingerprint, "utf8").split("\n")[n];
      if (earlier) {
        await h.rpc("agentbox.credentials.save", pair);
        writeFileSync(fingerprint, line(0) + "\n");
      }
      await stopFirst();
      const time = manualClock({ wall: Date.now() });
      const looks = () => time.setSince(0).filter((ms) => ms === CREDENTIALS_LOOK_MS).length;
      const hookBudgetMs = 2_345;
      const never = () => new Promise<never>(() => undefined);
      await withDeadMount(own, never, async () => {
        const stop = createPlugin(h.server, {
          hostId: "testhost-1234",
          daemonEnv: builtInEnv(),
          log: boundChecked(() => {}),
          pruneIntervalMs: 60_000,
          dataDir,
          hookBudgetMs,
          time: time.clock,
        });
        if (earlier) {
          await until(() => looks() === 1, "the start's look at the files has a time limit");
          time.advance(CREDENTIALS_LOOK_MS);
          await until(() => line(1) === "none", "whether the pair was used is not known, so it gets no address");
        }
        const before = looks();
        const saving = h.rpc("agentbox.credentials.save", pair);
        await until(() => looks() > before, "the Store has its turn");
        assert.equal(looks(), earlier ? 2 : 1, "a start looks at the own files only for a pair of an earlier version");
        time.advance(CREDENTIALS_LOOK_MS);
        const { clientIdFile, clientSecretFile } = await saving;

        const mark = time.mark();
        const refused = assert.rejects(open(), "a start keeps to the settings, which block it without a session");
        await until(() => time.setSince(mark).includes(hookBudgetMs), "the start has its time limit");
        time.advance(hookBudgetMs);
        await refused;
        h.setSettings({ clientIdFile, clientSecretFile });
        assert.ok((await open())?.AGENT_VAULT_PROXY, "a start uses the stored pair");
        await stopOnManualClock(stop, time.advance);
      });
    });
});

test("B278: a Store beside a pair the settings name by hard links, which keep it, revokes nothing", async () => {
  const { h, stop, open, save } = await storedAndNamed((h, file) => {
    const hard = join(h.dir, `hard-${basename(file)}`);
    linkSync(file, hard);
    return hard;
  });
  const [session] = mock.activeSessions();
  assert.equal((await save()).unrevoked, 0);
  assert.deepEqual(mock.activeSessions(), [session]);
  assert.notEqual(
    statSync(h.settings().clientIdFile as string).ino,
    statSync(join(h.dir, "data/credentials/client-id")).ino,
  );
  assert.ok((await open())?.AGENT_VAULT_PROXY, "the pair in use goes on");
  await stop();
});

test("final review: a refused save changes nothing, and revokes nothing", async () => {
  const { h, stop, logs, open } = start();
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await settle(200);
  assert.ok((await open())?.AGENT_VAULT_PROXY);
  assert.equal(mock.activeSessions().length, 1);
  // A space inside the secret: the app's form lets it through, the daemon refuses it.
  await assert.rejects(
    h.rpc("agentbox.credentials.save", {
      clientId: CLIENT_ID,
      clientSecret: "pasted with a space",
      infisicalUrl: mock.url,
    }),
    /client secret looks wrong/,
  );
  await settle(200);
  assert.equal(mock.activeSessions().length, 1, "the session in use stays");
  assert.equal(readFileSync(stored.clientSecretFile, "utf8").trim(), CLIENT_SECRET);
  assert.equal((await h.rpc("agentbox.status", { projectId: "prj-a" })).restartNeeded, null);
  assert.ok(!logs.some((l) => /before changing the credentials/.test(l)));
  assert.ok((await open())?.AGENT_VAULT_PROXY, "and launches go on with it");
  assert.equal(mock.activeSessions().length, 1);
  await stop();
});

test("a pair whose save was cut off between its two files is not used, and says so", async () => {
  // A stop that kills the plugin while it moves the new files into place leaves one file of the
  // new pair next to one of the old pair. Either file may be the one that was replaced.
  for (const replaced of ["client-secret", "client-id"]) {
    const { h, stop, dataDir, open } = start();
    const stored = await h.rpc("agentbox.credentials.save", {
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      infisicalUrl: mock.url,
    });
    h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
    await settle(200);
    assert.ok((await open())?.AGENT_VAULT_PROXY, "the pair as stored works");
    await stop();

    const newValue = `new-${replaced}-0123456789abcdef`;
    writeFileSync(join(dataDir, "credentials", replaced), newValue + "\n", { mode: 0o600 });
    mock.loginAttempts = 0;
    const logs: string[] = [];
    const again = createPlugin(h.server, {
      hostId: "testhost-1234",
      daemonEnv: builtInEnv(),
      log: boundChecked((m) => logs.push(m)),
      pruneIntervalMs: 60_000,
      dataDir,
    });
    await settle(200);

    assert.equal((await open())?.AGENT_VAULT_PROXY, undefined, `${replaced}: no session from a mixed pair`);
    const catalog = await h.rpc("agentbox.catalog", { refresh: true });
    assert.match(
      catalog.error ?? "",
      /The stored client ID and secret do not belong together; store them again/,
      replaced,
    );
    const test = await h.rpc("agentbox.test-connection", {});
    const step = test.steps.find((s: { id: string }) => s.id === "credentials");
    assert.equal(step.status, "failed", replaced);
    assert.match(step.detail, /do not belong together; store them again/, replaced);
    assert.equal(mock.loginAttempts, 0, `${replaced}: no login with a mixed pair`);

    const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
    assert.match(
      status.lastError?.message ?? "",
      /do not belong together; store them again/,
      `${replaced}: the panel says so`,
    );
    const text = JSON.stringify([catalog, test, status, await h.rpc("agentbox.credentials", {})]) + logs.join("\n");
    for (const secret of [CLIENT_SECRET, CLIENT_ID, newValue])
      assert.ok(!text.includes(secret), `${replaced}: nothing secret shown`);
    await again();
  }
});

test("a deletion cut off between the two files leaves nothing that logs in", async () => {
  const { h, stop, dataDir, open } = start();
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await settle(200);
  assert.ok((await open())?.AGENT_VAULT_PROXY);
  await stop();

  // The deletion removes the secret first; the plugin ended right after it.
  rmSync(stored.clientSecretFile);
  mock.loginAttempts = 0;
  const again = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => {}),
    pruneIntervalMs: 60_000,
    dataDir,
  });
  await settle(200);
  assert.equal((await open())?.AGENT_VAULT_PROXY, undefined);
  const catalog = await h.rpc("agentbox.catalog", { refresh: true });
  assert.match(catalog.error ?? "", /Cannot read the client secret file .* \(ENOENT\)/);
  assert.equal((await h.rpc("agentbox.credentials", {})).storedAt, null, "the form shows nothing stored");
  assert.equal(mock.loginAttempts, 0);
  await again();
});

test("what a save cut off by the end of the process left beside the files goes with the next save and with a deletion, and nothing else there does", async () => {
  const { h, stop, dataDir } = start();
  const dir = join(dataDir, "credentials");
  const pair = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, infisicalUrl: mock.url };
  await h.rpc("agentbox.credentials.save", pair);
  const files = readdirSync(dir).sort();
  // As a write names its file until it is whole.
  const left = [".client-secret.0123456789ab.tmp", ".client-id.ba9876543210.tmp", ".fingerprint.00ff00ff00ff.tmp"];
  const others = [".client-secret.tmp", ".client-secret.0123456789ab.tmp.old", ".mine.0123456789ab.tmp"];
  const plant = () => {
    for (const name of [...left, ...others]) writeFileSync(join(dir, name), CLIENT_SECRET, { mode: 0o600 });
  };
  plant();
  await h.rpc("agentbox.credentials.save", pair);
  assert.deepEqual(readdirSync(dir).sort(), [...others, ...files].sort());
  plant();
  assert.deepEqual(await h.rpc("agentbox.credentials.delete", {}), { removed: true, unrevoked: 0 });
  assert.deepEqual(readdirSync(dir).sort(), [...others].sort());
  await stop();
});

test("a pair without a fingerprint is not used, and says so", async () => {
  // A save writes the fingerprint first and a deletion removes it last, so a pair without one
  // comes only from data of the old package.
  const { h, stop, dataDir, open } = start();
  const stored = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile: stored.clientIdFile, clientSecretFile: stored.clientSecretFile });
  await stop();
  rmSync(join(dataDir, "credentials", "fingerprint"));
  mock.loginAttempts = 0;
  const logs: string[] = [];
  const again = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir,
  });
  await settle(200);

  assert.equal((await open())?.AGENT_VAULT_PROXY, undefined, "no session from a pair without a fingerprint");
  const catalog = await h.rpc("agentbox.catalog", { refresh: true });
  assert.match(catalog.error ?? "", /The stored client ID and secret do not belong together; store them again/);
  const test = await h.rpc("agentbox.test-connection", {});
  const step = test.steps.find((s: { id: string }) => s.id === "credentials");
  assert.equal(step.status, "failed");
  assert.match(step.detail, /do not belong together; store them again/);
  const status = await h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.match(status.lastError?.message ?? "", /do not belong together; store them again/, "the panel says so");
  assert.equal(mock.loginAttempts, 0, "no login with a pair without a fingerprint");
  const text = JSON.stringify([catalog, test, status, await h.rpc("agentbox.credentials", {})]) + logs.join("\n");
  for (const secret of [CLIENT_SECRET, CLIENT_ID]) assert.ok(!text.includes(secret), "nothing secret shown");
  await again();
});

test("a login never sends a client ID and secret that were not stored together, wherever a save lands", async () => {
  // The catalog, the leftover checks and the revocation queue log in without the host lock, so a
  // save may land while a login reads the stored pair. Each run holds back another set of the
  // login's file reads until a save is done, as a busy thread pool may; the login then sends the
  // old pair, the new one, or nothing, never one of each.
  const original = fsp.readFile;
  const dir = tempDir("agentbox-login-");
  let reads = 0;
  let held = new Set<number>();
  let saved: Promise<void> = Promise.resolve();
  (fsp as { readFile: unknown }).readFile = async (...args: Parameters<typeof original>) => {
    if (String(args[0]).startsWith(dir) && held.has(++reads)) await saved;
    return original(...args);
  };
  syncBuiltinESMExports();
  try {
    const infisicalUrl = "http://localhost";
    const store = new CredentialStore(new DataFolder(dir, { land: (write) => write() }));
    const s = { clientIdFile: store.clientIdFile, clientSecretFile: store.clientSecretFile, infisicalUrl } as Settings;
    const pairs = [
      JSON.stringify(["old-id-0123", "old-secret-0123"]),
      JSON.stringify(["new-id-4567", "new-secret-4567"]),
    ];
    // Every set of the login's first six reads of these files (a read of the pair takes three: the
    // two files and the fingerprint), so a login that read the pair twice would be caught too.
    for (let mask = 1; mask < 1 << 6; mask++) {
      await store.save("old-id-0123", "old-secret-0123", infisicalUrl);
      let sent: string | null = null;
      const client = new InfisicalClient({
        baseUrl: "http://192.0.2.10",
        projectId: "p",
        fetch: (async (_url: string, init: { body: string }) => {
          const body = JSON.parse(init.body);
          sent = JSON.stringify([body.clientId, body.clientSecret]);
          return new Response(JSON.stringify({ accessToken: "t", expiresIn: 600 }), { status: 200 });
        }) as unknown as typeof fetch,
        // As the plugin passes the stored pair.
        readCredentials: () => store.read(s),
      });
      reads = 0;
      held = new Set([1, 2, 3, 4, 5, 6].filter((n) => mask & (1 << (n - 1))));
      let done!: () => void;
      saved = new Promise((resolve) => (done = resolve));
      const login = client.checkLogin().catch((error: unknown) => {
        assert.match(messageOf(error), /do not belong together/, `holding reads ${[...held]}`);
      });
      await store.save("new-id-4567", "new-secret-4567", infisicalUrl);
      done();
      await login;
      if (sent !== null) assert.ok(pairs.includes(sent), `holding reads ${[...held]}: sent ${sent}`);
    }
  } finally {
    (fsp as { readFile: unknown }).readFile = original;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});
