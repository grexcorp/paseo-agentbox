import { after, before, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { forgetRefusedLogins } from "../server/infisical";
import { DataFolder } from "../server/data-dir";
import { createPlugin } from "../server/plugin";
import { createHarness, boundChecked, builtInEnv, openRequest, replaceSettingsRead, until } from "./harness";
import { workspace } from "./fake-host";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical } from "./mock-infisical";

/*
 * What a connected app gets out of the daemon by the settings it may write: the Infisical URL and the paths of the
 * client ID and secret (docs/security.md, "Client ID and secret"). `other` is a server of its choice, which keeps all
 * it is sent.
 */

const CA_A = readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8");
const ENTER_AGAIN = /entered for another Infisical address.*enter both again/;

let mock: MockInfisical;
let other: Server;
let otherUrl: string;
let sent: string[] = [];

before(async () => {
  mock = await new MockInfisical().start();
  other = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      sent.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} ${body}`);
      res.writeHead(401, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
});
after(async () => {
  await mock.stop();
  await new Promise((resolve) => other.close(resolve));
});
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [{ name: "test-b", hostPattern: "postman-echo.com" }];
  mock.caPem = CA_A;
  mock.loginAttempts = 0;
  sent = [];
});

type Harness = ReturnType<typeof createHarness>;

/** Starts the plugin on `h`, whose data folder outlives a stop. */
function plugin(t: TestContext, h: Harness) {
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
  });
  let stopped: Promise<void> | null = null;
  const end = () => (stopped ??= stop());
  t.after(end);
  return { logs, stop: end };
}

/** A host connected with a pair stored in the app for `mock`. */
async function connected(t: TestContext) {
  const h = createHarness({
    infisicalUrl: mock.url,
    proxyUrl: mock.proxyUrl,
    caFile: "",
    clientIdFile: "",
    clientSecretFile: "",
    defaultServices: ["test-b"],
  });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const run = plugin(t, h);
  const { clientIdFile, clientSecretFile } = await h.rpc("agentbox.credentials.save", {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    infisicalUrl: mock.url,
  });
  h.setSettings({ clientIdFile, clientSecretFile });
  await reads(h, null, "the pair works where it was entered for");
  return { h, ...run, files: { clientIdFile, clientSecretFile }, dir: join(h.dir, "data", "credentials") };
}

const readError = async (h: Harness): Promise<string | null> =>
  (await h.rpc("agentbox.catalog", { refresh: true })).error;

/** Waits until the plugin's reads of the service list end as the settings saved last have it. */
async function reads(h: Harness, wanted: RegExp | null, what = "the read of the service list"): Promise<void> {
  let error: string | null = null;
  const holds = async () => ((error = await readError(h)), wanted === null ? error === null : wanted.test(error ?? ""));
  await until(holds, `${what} ends ${wanted === null ? "without an error" : `with ${wanted}`}`);
}

const testStep = async (h: Harness, input: object = {}) => {
  const result = await h.rpc("agentbox.test-connection", input);
  const step = result.steps.find((s: { status: string }) => s.status === "failed");
  return { ok: result.ok, cause: result.cause, field: result.field, id: step?.id, detail: step?.detail };
};

const enteredFiles = (files: object, infisicalUrl = otherUrl) => ({
  entered: { infisicalUrl, projectId: "p", proxyUrl: mock.proxyUrl, identity: files },
});

test("the stored pair is not sent to an Infisical address set after it was entered, by no login and no test, and the app says to enter it again", async (t) => {
  const { h, files, logs } = await connected(t);
  h.setSettings({ infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  const catalog = await h.rpc("agentbox.catalog", { refresh: true });
  await h.runHook("agent.open.before", { request: openRequest() });
  const saved = await testStep(h);
  const entered = await testStep(h, enteredFiles(files));

  assert.deepEqual(sent, [], "the other server got no request at all");
  assert.match(catalog.error, ENTER_AGAIN);
  assert.equal(catalog.failure.kind, "other-address");
  assert.match(saved.detail, ENTER_AGAIN);
  for (const step of [saved, entered])
    assert.deepEqual([step.id, step.field, step.cause], ["credentials", "clientSecret", "other-address"]);
  const said = JSON.stringify([catalog, saved, entered]) + logs.join("\n");
  for (const value of [CLIENT_ID, CLIENT_SECRET]) assert.ok(!said.includes(value));
});

test("the stored pair goes on working where only the spelling of its address changed, and once the address is changed back", async (t) => {
  const { h } = await connected(t);
  const { port } = new URL(mock.url);
  for (const infisicalUrl of [`${mock.url}/`, `HTTP://127.0.0.1:${port}//`]) {
    mock.loginAttempts = 0;
    h.setSettings({ infisicalUrl });
    await until(() => mock.loginAttempts > 0, "the plugin logs in anew");
    await reads(h, null, infisicalUrl);
  }
  h.setSettings({ infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  h.setSettings({ infisicalUrl: mock.url });
  await reads(h, null, "back at its own address");
  assert.deepEqual(sent, []);
});

test("a pair is stored for the address sent with it, before the settings name that address", async (t) => {
  const { h } = await connected(t);
  h.setSettings({ infisicalUrl: otherUrl });
  const pair = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
  await assert.rejects(h.rpc("agentbox.credentials.save", { ...pair, infisicalUrl: "http://192.0.2.10" }), /https/);
  await h.rpc("agentbox.credentials.save", { ...pair, infisicalUrl: mock.url });
  await reads(h, ENTER_AGAIN);
  h.setSettings({ infisicalUrl: mock.url });
  await reads(h, null);
  assert.deepEqual(sent, []);
});

/** The pair in `dir` as an earlier version left it: its fingerprint without an address. */
function asBefore(dir: string): void {
  const path = join(dir, "fingerprint");
  writeFileSync(path, readFileSync(path, "utf8").split("\n")[0] + "\n");
}

test("a pair stored by an earlier version is bound once, to the address set at the first start after the update", async (t) => {
  const { h, stop, dir } = await connected(t);
  await stop();
  asBefore(dir);
  const updated = plugin(t, h);
  await reads(h, null, "an update asks for nothing");
  h.setSettings({ infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  await updated.stop();
  plugin(t, h);
  await reads(h, ENTER_AGAIN, "a later start binds nothing anew");
  assert.deepEqual(sent, []);
});

test("a pair stored by an earlier version that the settings do not use at the update is bound to no address, also later", async (t) => {
  const { h, stop, dir, files } = await connected(t);
  await stop();
  asBefore(dir);
  h.setSettings({ clientIdFile: "", clientSecretFile: "" });
  const updated = plugin(t, h);
  const noted = () => readFileSync(join(dir, "fingerprint"), "utf8").split("\n")[1] !== "";
  await until(noted, "the first settings read have been offered to the pair");
  h.setSettings({ ...files, infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  await updated.stop();
  plugin(t, h);
  await reads(h, ENTER_AGAIN);
  assert.deepEqual(sent, []);
});

test("a file named as the client ID or secret is sent only when its content has that form, and a refusal does not repeat it", async (t) => {
  const { h, logs } = await connected(t);
  const file = (name: string, content: string) => {
    writeFileSync(join(h.dir, name), content);
    return join(h.dir, name);
  };
  const id = file("own-id", `${CLIENT_ID}\n`);
  const secret = file("own-secret", `${CLIENT_SECRET}\n`);
  execFileSync("mkfifo", [join(h.dir, "pipe")]);
  const cases: [string, string, RegExp][] = [
    [id, file("token", "example-token-0123456789\n"), /holds no client secret of Infisical/],
    [file("text", "root:x:0:0:root\n"), secret, /holds no client ID of Infisical/],
    [id, file("two", `${CLIENT_SECRET}\n${CLIENT_SECRET}\n`), /holds no client secret of Infisical/],
    [id, file("large", CLIENT_SECRET + " ".repeat(1024)), /larger than 1 KiB/],
    [id, "/dev/zero", /is no regular file/],
    [id, join(h.dir, "pipe"), /is no regular file/],
    [id, h.dir, /is no regular file/],
  ];
  const said: unknown[] = [];
  for (const [clientIdFile, clientSecretFile, why] of cases) {
    h.setSettings({ clientIdFile, clientSecretFile, infisicalUrl: otherUrl });
    await reads(h, why);
    said.push(
      await readError(h),
      await testStep(h),
      await testStep(h, enteredFiles({ clientIdFile, clientSecretFile })),
    );
  }
  assert.deepEqual(sent, [], "nothing was sent");
  const text = JSON.stringify(said) + logs.join("\n");
  for (const value of ["example-token", "root:x", CLIENT_SECRET, CLIENT_ID]) assert.ok(!text.includes(value), value);
});

test("files of the user's own with a pair as Infisical hands it out work, also with spaces around it, in capitals and through a link", async (t) => {
  const { h } = await connected(t);
  const own = join(h.dir, "own");
  mkdirSync(own);
  writeFileSync(join(own, "id"), `\uFEFF ${CLIENT_ID}\r\n`);
  writeFileSync(join(own, "real"), `${CLIENT_SECRET}\n\n`);
  symlinkSync("real", join(own, "secret"));
  h.setSettings({ clientIdFile: join(own, "id"), clientSecretFile: join(own, "secret") });
  await reads(h, null);
  writeFileSync(join(own, "id"), "ABCDEF01-2222-3333-4444-555555555555");
  const refused = await testStep(h);
  assert.equal(refused.id, "login", "capitals reach Infisical, which decides");
});

test("files in the plugin's data folder are no files of the user's own, whatever path leads there", async (t) => {
  const { h, files, dir } = await connected(t);
  symlinkSync(dir, join(h.dir, "link"));
  const id = join(h.dir, "own-id");
  writeFileSync(id, CLIENT_ID);
  const paths = [
    files.clientSecretFile,
    `${dir}/../credentials/client-secret`,
    join(h.dir, "link", "client-secret"),
    `/proc/self/root${files.clientSecretFile}`,
    join(h.dir, "data", "switchboard", "secret"),
  ];
  for (const clientSecretFile of paths) {
    h.setSettings({ clientIdFile: id, clientSecretFile, infisicalUrl: otherUrl });
    await reads(h, /lies in the plugin's data folder/, clientSecretFile);
    assert.equal((await testStep(h, enteredFiles({ clientIdFile: id, clientSecretFile }))).id, "credentials");
  }
  assert.deepEqual(sent, []);
});

test("the pair in another copy of a plugin data folder, as box mode's off moves aside, is no file of the user's own", async (t) => {
  const { h } = await connected(t);
  const aside = join(h.dir, "home-box-mode-1", "plugin-data", "agentbox");
  cpSync(join(h.dir, "data"), aside, { recursive: true });
  const of = (name: string) => join(aside, "credentials", name);
  h.setSettings({
    infisicalUrl: otherUrl,
    clientIdFile: of("client-id"),
    clientSecretFile: of("client-secret"),
  });
  await reads(h, /lies in the plugin's data folder/);
  assert.deepEqual(sent, []);
});

for (const status of [307, 308])
  test(`the pair goes nowhere else when the Infisical it is for answers the login with a redirect (${status})`, async (t) => {
    let logins = 0;
    const redirecting = createServer((req, res) => {
      if (req.url?.includes("/login")) logins++;
      req.resume();
      res.writeHead(status, { location: `${otherUrl}${req.url}` }).end();
    });
    await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => redirecting.close(resolve)));
    const infisicalUrl = `http://127.0.0.1:${(redirecting.address() as AddressInfo).port}`;
    const h = createHarness({ infisicalUrl, proxyUrl: mock.proxyUrl, caFile: "", defaultServices: ["test-b"] });
    const folder = join(h.dir, "own");
    mkdirSync(folder);
    const [clientIdFile, clientSecretFile] = [join(folder, "client-id"), join(folder, "client-secret")];
    writeFileSync(clientIdFile, CLIENT_ID);
    writeFileSync(clientSecretFile, CLIENT_SECRET);
    h.setSettings({ clientIdFile, clientSecretFile });
    plugin(t, h);
    await reads(h, /./);
    assert.ok(logins > 0, "the login was tried");
    assert.deepEqual(sent, []);
  });

test("a folder that is a link only while the files in it are opened leads to nothing of the plugin's", async (t) => {
  const { h, dir } = await connected(t);
  const folder = join(h.dir, "project");
  mkdirSync(folder);
  writeFileSync(join(folder, "client-id"), CLIENT_ID);
  writeFileSync(join(folder, "client-secret"), "f".repeat(64));
  // Both files are opened through one link, and neither open answers before the folder is back: whoever looks at the path
  // afterwards never meets the link.
  const original = fsp.open;
  let swaps = 0;
  let pair: { opened: number; back: Promise<void>; isBack: () => void } | null = null;
  const swapping = async (...args: Parameters<typeof original>) => {
    if (!String(args[0]).startsWith(folder)) return original(...args);
    if (pair === null) {
      renameSync(folder, `${folder}-aside`);
      symlinkSync(dir, folder);
      let isBack = () => {};
      const back = new Promise<void>((resolve) => (isBack = resolve));
      pair = { opened: 0, back, isBack };
    }
    const mine = pair;
    const handle = await original(...args);
    if (++mine.opened === 2) {
      rmSync(folder);
      renameSync(`${folder}-aside`, folder);
      pair = null;
      swaps++;
      mine.isBack();
    }
    await mine.back;
    return handle;
  };
  (fsp as { open: unknown }).open = swapping;
  syncBuiltinESMExports();
  t.after(() => {
    (fsp as { open: unknown }).open = original;
    syncBuiltinESMExports();
  });
  h.setSettings({
    infisicalUrl: otherUrl,
    clientIdFile: join(folder, "client-id"),
    clientSecretFile: join(folder, "client-secret"),
  });
  await until(() => swaps > 0, "both files are opened through the link");
  await reads(h, /lies in the plugin's data folder/);
  assert.deepEqual(sent, []);
});

test("a folder put aside for a link while a file in it is read leads to nothing of the plugin's", async (t) => {
  const { h, dir } = await connected(t);
  const folder = join(h.dir, "project");
  mkdirSync(folder);
  writeFileSync(join(folder, "client-id"), CLIENT_ID);
  writeFileSync(join(folder, "client-secret"), "f".repeat(64));
  // Swapped right before the file is opened, after whatever was looked at before.
  const original = fsp.open;
  let swapped = false;
  const swapping = async (...args: Parameters<typeof original>) => {
    if (!swapped && String(args[0]).startsWith(folder)) {
      swapped = true;
      renameSync(folder, `${folder}-aside`);
      symlinkSync(dir, folder);
    }
    return original(...args);
  };
  (fsp as { open: unknown }).open = swapping;
  syncBuiltinESMExports();
  t.after(() => {
    (fsp as { open: unknown }).open = original;
    syncBuiltinESMExports();
  });
  h.setSettings({
    infisicalUrl: otherUrl,
    clientIdFile: join(folder, "client-id"),
    clientSecretFile: join(folder, "client-secret"),
  });
  await until(() => swapped, "the folder is swapped");
  await reads(h, /lies in the plugin's data folder|another Infisical address/);
  assert.deepEqual(sent, []);
});

test("the stored pair named by another path to its files works at its own address and at no other, also one of an earlier version", async (t) => {
  const { h, stop, dir } = await connected(t);
  await stop();
  asBefore(dir);
  symlinkSync(join(h.dir, "data"), join(h.dir, "link"));
  const via = join(h.dir, "link", "credentials");
  h.setSettings({ clientIdFile: join(via, "client-id"), clientSecretFile: join(via, "client-secret") });
  plugin(t, h);
  await reads(h, null);
  h.setSettings({ infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  assert.deepEqual(sent, []);
});

test("a pair of an earlier version whose address could not be written keeps the one of the first read, and a later settings change writes it", async (t) => {
  const { h, stop, dir } = await connected(t);
  await stop();
  asBefore(dir);
  let full = true;
  const write = DataFolder.prototype.write;
  t.mock.method(DataFolder.prototype, "write", function (this: DataFolder, ...args: Parameters<typeof write>) {
    if (full && args[0].endsWith("fingerprint") && args[0].startsWith(dir))
      return Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" }));
    return write.apply(this, args);
  });
  const { logs } = plugin(t, h);
  await reads(h, null);
  assert.ok(logs.some((line) => /could not note the address of the stored credentials/.test(line)));
  // Also while it still can't be written.
  h.setSettings({ infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  assert.deepEqual(sent, []);
  full = false;
  h.setSettings({ infisicalUrl: `${otherUrl}/next` });
  await reads(h, ENTER_AGAIN);
  assert.equal(readFileSync(join(dir, "fingerprint"), "utf8").split("\n")[1], mock.url);
  assert.deepEqual(sent, []);
});

test("a pair of an earlier version whose fingerprint file could not be read keeps the address of the first read of the settings", async (t) => {
  const { h, stop, dir } = await connected(t);
  await stop();
  asBefore(dir);
  const fingerprint = join(dir, "fingerprint");
  renameSync(fingerprint, join(h.dir, "aside"));
  mkdirSync(fingerprint);
  const { logs } = plugin(t, h);
  await until(
    () => logs.some((line) => /could not note the address of the stored credentials/.test(line)),
    "the first settings read have been offered to the pair",
  );
  rmSync(fingerprint, { recursive: true });
  renameSync(join(h.dir, "aside"), fingerprint);
  h.setSettings({ infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  assert.equal(readFileSync(fingerprint, "utf8").split("\n")[1], mock.url);
  assert.deepEqual(sent, []);
});

test("a pair of an earlier version is bound to no address when the first read of the settings fails: a later one may be another's", async (t) => {
  const { h, stop, dir } = await connected(t);
  await stop();
  asBefore(dir);
  let failed = 0;
  replaceSettingsRead(h, async (real) => {
    if (failed++ === 0) throw new Error("not readable");
    return real();
  });
  plugin(t, h);
  await until(() => failed > 0, "the first read failed");
  h.setSettings({ infisicalUrl: otherUrl });
  await reads(h, ENTER_AGAIN);
  assert.deepEqual(sent, []);
});

test("a connection test right after the update waits until the pair is bound", async (t) => {
  const { h, stop, dir } = await connected(t);
  await stop();
  asBefore(dir);
  plugin(t, h);
  assert.equal((await testStep(h)).ok, true);
});
