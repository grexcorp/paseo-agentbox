// B270: a *Store* cut off at any of its steps, by the end of the process or by settings that were not written after it.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { CredentialStore } from "../server/credential-store";
import { DataFolder } from "../server/data-dir";
import { forgetRefusedLogins } from "../server/infisical";
import { createPlugin } from "../server/plugin";
import type { Settings } from "../shared/settings";
import { agreeToBuilds } from "./box-fixtures";
import { workspace } from "./fake-host";
import { boundChecked, builtInEnv, createHarness, openRequest, replaceSettingsRead, until } from "./harness";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical } from "./mock-infisical";
import { tempDir } from "./temp-dir";

const FILES = ["client-id", "client-secret", "fingerprint"];
/** What was stored before, and works; and what the *Store* that is cut off puts in its place. */
const OLD = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
const NEW = { clientId: "new-id-0123456789", clientSecret: "new-secret-0123456789abcdef" };

let mock: MockInfisical;
before(async () => {
  mock = await new MockInfisical().start();
});
after(() => mock.stop());
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [{ name: "test-b", hostPattern: "postman-echo.com" }];
  mock.sessions = [];
});

/** A plugin on the data folder `dataDir`; `names` are the files its settings name (its own by default). */
function start(dataDir: string, names: "own" | "stored" | "none", read = { fails: false }) {
  const h = createHarness({ infisicalUrl: mock.url, proxyUrl: mock.url, caFile: "", defaultServices: ["test-b"] });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  agreeToBuilds(dataDir);
  const dir = join(dataDir, "credentials");
  if (names === "stored")
    h.setSettings({ clientIdFile: join(dir, "client-id"), clientSecretFile: join(dir, "client-secret") });
  if (names === "none") h.setSettings({ clientIdFile: "", clientSecretFile: "" });
  replaceSettingsRead(h, async (real) =>
    read.fails ? { status: "invalid", revision: "r", error: "no settings" } : await real(),
  );
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 50,
    dataDir,
  });
  const works = async () =>
    (await h.runHook("agent.open.before", { request: openRequest() }))?.env.AGENT_VAULT_PROXY !== undefined;
  return { h, stop, logs, dir, works, own: { ...h.settings() } };
}

const named = (dir: string, name: string) => join(dir, "credentials", name);
const text = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/**
 * Stores `NEW` in a data folder that holds `OLD` when `over`, and gives that folder as it was before each of the
 * save's calls on the disk, and at its end: what the end of the process at that moment leaves. Each is set an hour
 * back, as a restart an hour later finds it.
 */
async function cutsOfStore(over: boolean): Promise<{ at: string; dataDir: string }[]> {
  const live = tempDir("agentbox-cut-live-");
  const store = new CredentialStore(new DataFolder(live, { land: (write) => write() }));
  if (over) await store.save(OLD.clientId, OLD.clientSecret, mock.url);
  const cuts: { at: string; dataDir: string }[] = [];
  const keep = (at: string) => {
    if (!existsSync(join(live, "credentials"))) return;
    const dataDir = tempDir("agentbox-cut-");
    cpSync(live, dataDir, { recursive: true });
    const hourAgo = Date.now() / 1000 - 3600;
    for (const name of readdirSync(join(dataDir, "credentials"))) utimesSync(named(dataDir, name), hourAgo, hourAgo);
    cuts.push({ at: `${cuts.length}: ${at}`, dataDir });
  };
  const real = { open: fsp.open, rename: fsp.rename, rm: fsp.rm, readdir: fsp.readdir, stat: fsp.stat };
  const calls = fsp as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const [name, call] of Object.entries(real))
    calls[name] = async (...args: unknown[]) => {
      keep(`before ${name}`);
      const done: unknown = await (call as (...args: unknown[]) => unknown)(...args);
      if (name === "open") keep("an empty file");
      return done;
    };
  syncBuiltinESMExports();
  try {
    await store.save(NEW.clientId, NEW.clientSecret, mock.url);
  } finally {
    Object.assign(fsp, real);
    syncBuiltinESMExports();
  }
  keep("stored");
  return cuts;
}

test("B270: Store cut off at any step leaves no secret beside the files after the next start, and no pair out of sight or taken away", async (t) => {
  for (const names of ["own", "stored", "none"] as const)
    for (const over of [true, false])
      await t.test(`settings name ${names} files, ${over ? "over an earlier pair" : "the first pair"}`, async () => {
        const cuts = await cutsOfStore(over);
        const first = cuts[0]!.dataDir;
        const unsaid: string[] = [];
        const seen = { left: 0, old: 0, whole: 0 };
        for (const { at, dataDir } of cuts) {
          const dir = join(dataDir, "credentials");
          const placed = FILES.map((name) => text(join(dir, name)));
          const left = readdirSync(dir).filter((name) => !FILES.includes(name));
          if (left.length > 0) seen.left++;
          const { h, stop, logs, works } = start(dataDir, names);
          await until(() => readdirSync(dir).every((name) => FILES.includes(name)), `${at}: nothing beside the files`);
          assert.deepEqual(
            FILES.map((name) => text(join(dir, name))),
            placed,
            `${at}: what is in its place stays, whoever uses it`,
          );
          const [id, secret, print] = placed as [string, string, string];
          // The secret has its place only once the client ID and the fingerprint have theirs.
          if (secret.includes(NEW.clientSecret)) {
            seen.whole++;
            assert.ok(id.includes(NEW.clientId) && print !== "", at);
          }
          if (names === "own") assert.equal(await works(), true, `${at}: the user's own files go on`);
          if (names === "stored") {
            const old = over && placed.every((content, i) => content === text(join(first, "credentials", FILES[i]!)));
            assert.equal(
              await works(),
              old,
              `${at}: the earlier pair is used until the first file of the new one has its place`,
            );
            if (old) seen.old++;
          }
          const status = await h.rpc("agentbox.credentials", {});
          if (status.unused !== (names !== "stored" && id !== "" && secret !== "")) unsaid.push(at);
          assert.ok(![...logs, JSON.stringify(status)].some((line) => line.includes(NEW.clientSecret)), at);
          await stop();
        }
        assert.deepEqual(unsaid, [], "a whole pair no setting names is said to be unused, and no other");
        assert.ok(seen.left >= 6 && seen.whole >= 2, JSON.stringify(seen));
        if (names === "stored" && over) assert.ok(seen.old >= 6, JSON.stringify(seen));
      });
});

test("B270: what a save of another process may still be writing stays until it is old", async () => {
  const dataDir = tempDir("agentbox-cut-");
  mkdirSync(join(dataDir, "credentials"), { recursive: true, mode: 0o700 });
  /** A file as a save leaves it, last written `minutes` ago. */
  const left = (name: string, minutes: number) => {
    const path = named(dataDir, name);
    const at = Date.now() / 1000 - minutes * 60;
    writeFileSync(path, NEW.clientSecret, { mode: 0o600 });
    utimesSync(path, at, at);
    return path;
  };
  const young = left(".client-secret.0123456789ab.tmp", 9);
  const old = left(".fingerprint.0123456789ab.tmp", 11);
  const { stop, logs } = start(dataDir, "own");
  await until(() => !existsSync(old), "an old one goes");
  assert.ok(existsSync(young), "looked at in the same run, before the old one");
  left(".client-secret.0123456789ab.tmp", 11);
  await until(() => !existsSync(young), "it goes in the upkeep once it is old, without another start");
  await until(
    () => logs.some((line) => line.includes("a cut-off save of the credentials left")),
    "and the log says so",
  );
  await stop();
});

test("B270: a pair stored beside the user's own files is taken back when the settings were not written, and those files go on", async () => {
  const { h, stop, dir, works } = start(tempDir("agentbox-cut-"), "own");
  assert.equal(await works(), true);
  const save = () => h.rpc("agentbox.credentials.save", { ...OLD, infisicalUrl: mock.url, besideOwnFiles: true });
  const { storedAt } = await save();
  assert.equal((await h.rpc("agentbox.credentials", {})).unused, true);
  assert.deepEqual(await h.rpc("agentbox.credentials.delete-unused", { storedAt }), { removed: true });
  assert.deepEqual(readdirSync(dir), []);
  assert.deepEqual([(await h.rpc("agentbox.credentials", {})).unused, await works()], [false, true]);
  assert.equal(mock.activeSessions().length, 1, "no session is revoked");
  // Another app stored a pair meanwhile: it is not the one to take back.
  await save();
  assert.deepEqual(await h.rpc("agentbox.credentials.delete-unused", { storedAt }), { removed: false });
  assert.deepEqual(readdirSync(dir).sort(), FILES);
  await stop();
});

test("B270: a stored pair the settings name by any path to one of its files, or may name, is never taken for unused", async () => {
  const { h, stop, dir, own } = start(tempDir("agentbox-cut-"), "own");
  const { storedAt } = await h.rpc("agentbox.credentials.save", {
    ...OLD,
    infisicalUrl: mock.url,
    besideOwnFiles: true,
  });
  const folder = join(h.dir, "linked");
  symlinkSync(dir, folder);
  const hard = join(h.dir, "hard-link");
  linkSync(join(dir, "client-secret"), hard);
  // A path that can't be followed: nobody knows where it leads.
  const loop = join(h.dir, "loop");
  symlinkSync(loop, loop);
  const stored = { clientIdFile: join(dir, "client-id"), clientSecretFile: join(dir, "client-secret") };
  const used: Partial<Settings>[] = [
    stored,
    { ...own, clientIdFile: stored.clientIdFile },
    { ...own, clientSecretFile: stored.clientSecretFile },
    { clientIdFile: join(folder, "client-id"), clientSecretFile: join(folder, "client-secret") },
    { ...own, clientSecretFile: hard },
    { ...own, clientSecretFile: loop },
  ];
  for (const { clientIdFile, clientSecretFile } of used) {
    h.setSettings({ clientIdFile, clientSecretFile });
    const at = `${clientIdFile} ${clientSecretFile}`;
    assert.equal((await h.rpc("agentbox.credentials", {})).unused, false, at);
    assert.deepEqual(await h.rpc("agentbox.credentials.delete-unused", { storedAt }), { removed: false }, at);
    assert.deepEqual(readdirSync(dir).sort(), FILES, at);
  }
  // Nothing at the path: it leads to no stored file.
  h.setSettings({ clientIdFile: join(h.dir, "gone"), clientSecretFile: join(h.dir, "gone") });
  assert.equal((await h.rpc("agentbox.credentials", {})).unused, true);
  await stop();
});

test("B270: a path with $CREDENTIALS_DIRECTORY leads to no stored file while the daemon has none, and to the one it names else", async (t) => {
  const outside = process.env.CREDENTIALS_DIRECTORY;
  const set = (value: string | undefined) => {
    if (value === undefined) delete process.env.CREDENTIALS_DIRECTORY;
    else process.env.CREDENTIALS_DIRECTORY = value;
  };
  t.after(() => set(outside));
  const { h, stop, dir } = start(tempDir("agentbox-cut-"), "own");
  const { storedAt } = await h.rpc("agentbox.credentials.save", {
    ...OLD,
    infisicalUrl: mock.url,
    besideOwnFiles: true,
  });
  h.setSettings({
    clientIdFile: "$CREDENTIALS_DIRECTORY/client-id",
    clientSecretFile: "${CREDENTIALS_DIRECTORY}/client-secret",
  });
  set(dir);
  assert.equal((await h.rpc("agentbox.credentials", {})).unused, false);
  assert.deepEqual(await h.rpc("agentbox.credentials.delete-unused", { storedAt }), { removed: false });
  assert.deepEqual(readdirSync(dir).sort(), FILES);
  set(undefined);
  assert.equal((await h.rpc("agentbox.credentials", {})).unused, true);
  assert.deepEqual(await h.rpc("agentbox.credentials.delete-unused", { storedAt }), { removed: true });
  assert.deepEqual(readdirSync(dir), []);
  await stop();
});

test("B270: a stored pair stays where the settings can't be read", async () => {
  const read = { fails: false };
  const { h, stop, dir } = start(tempDir("agentbox-cut-"), "own", read);
  const { storedAt } = await h.rpc("agentbox.credentials.save", {
    ...OLD,
    infisicalUrl: mock.url,
    besideOwnFiles: true,
  });
  read.fails = true;
  assert.equal((await h.rpc("agentbox.credentials", {})).unused, false, "not said to be unused");
  assert.deepEqual(await h.rpc("agentbox.credentials.delete-unused", { storedAt }), { removed: false });
  assert.deepEqual(readdirSync(dir).sort(), FILES);
  await stop();
});
