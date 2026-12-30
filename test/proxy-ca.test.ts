import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { ProxyCaStore, type FetchedCa } from "../server/proxy-ca";
import { DataFolder } from "../server/data-dir";
import { PluginStop } from "../server/stop";
import { Lifetime } from "../server/lifetime";
import { fetchProxyCa } from "../server/proxy-ca";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { forgetRefusedLogins } from "../server/infisical";
import { MockInfisical } from "./mock-infisical";
import { createHarness, nth, openRequest, settle, boundChecked, builtInEnv, until } from "./harness";
import { workspace } from "./fake-host";
import { tempDir } from "./temp-dir";
import { OTHER_LOCAL_HOST } from "./local-host";

/** The plugin's folder at `dir`, written to as while the plugin runs. */
const folder = (dir: string) => new DataFolder(dir, new PluginStop());

const CA_A = readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8");
const CA_B = readFileSync(join(import.meta.dirname, "fixtures/ca-b.pem"), "utf8");
const LEAF = readFileSync(join(import.meta.dirname, "fixtures/leaf.pem"), "utf8");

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
  mock.delays = {};
  mock.caPem = CA_A;
});

function start(settings: Record<string, unknown> = {}, dataDir?: string) {
  const h = createHarness({
    infisicalUrl: mock.url,
    proxyUrl: mock.proxyUrl,
    caFile: "",
    defaultServices: ["test-b"],
    ...settings,
  });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const dir = dataDir ?? join(h.dir, "data");
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: dir,
  });
  const open = async () => (await h.runHook("agent.open.before", { request: openRequest() })).env;
  const ca = (input: Record<string, unknown> = {}) => h.rpc("agentbox.proxy-ca", input);
  return { h, stop, logs, dir, open, ca };
}

const caCalls = () => mock.calls.filter((c) => c.path === "/_agent-vault/ca").length;

test("empty CA setting: the proxy's CA is fetched, stored privately and handed to launches", async () => {
  const { stop, dir, open, ca } = start();
  const env = await open();
  const path = join(dir, "proxy-ca.pem");
  assert.equal(env.AGENT_VAULT_CA_FILE, path);
  assert.equal(readFileSync(path, "utf8").trim(), CA_A.trim());
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(path).mode & 0o777, 0o644);
  const status = await ca();
  assert.equal(status.mode, "fetched");
  assert.match(status.fingerprint, /^SHA256:29:C7:93:22:/);
  assert.equal(status.validTo.slice(0, 4), "2126");
  assert.equal(status.changed, null);
  assert.equal(status.plainHttp, true);
  await stop();
});

test("a proxy without TLS is told as one however its URL is typed", () => {
  const dir = join(tempDir("av-ca-"), "store");
  const store = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
  for (const url of ["http://a:1", " HTTP://a:1", "http:192.0.2.10:1"])
    assert.equal(store.status("", url).plainHttp, true, url);
  assert.equal(store.status("", "https://a:1").plainHttp, false);
});

test("a configured CA path is used unchanged and nothing is fetched", async () => {
  const { stop, dir, open, ca } = start({ caFile: "/etc/agent-vault/ca.pem" });
  const env = await open();
  await settle();
  assert.equal(env.AGENT_VAULT_CA_FILE, "/etc/agent-vault/ca.pem");
  assert.equal(caCalls(), 0);
  const status = await ca({ refresh: true });
  assert.equal(status.mode, "configured");
  assert.equal(caCalls(), 0);
  assert.throws(() => statSync(join(dir, "proxy-ca.pem")));
  await stop();
});

test("a changed CA is renewed under the same path and flagged until dismissed", async () => {
  const { stop, dir, open, ca } = start();
  const first = await open();
  mock.caPem = CA_B;
  const status = await ca({ refresh: true });
  assert.ok(status.changed, "change notice");
  assert.match(status.changed.previous, /^SHA256:29:C7:93:22:/);
  assert.notEqual(status.fingerprint, status.changed.previous);
  assert.equal(readFileSync(join(dir, "proxy-ca.pem"), "utf8").trim(), CA_B.trim());
  const second = await open();
  assert.deepEqual(second, first, "launches keep identical variables");
  assert.equal((await ca({ dismissChange: true })).changed, null);
  await stop();
});

test("after a restart the stored CA is used right away, also while the proxy is down", async () => {
  const one = start();
  await one.open();
  await one.stop();
  mock.caPem = null;
  const two = start({}, one.dir);
  const env = await two.open();
  assert.equal(env.AGENT_VAULT_CA_FILE, join(one.dir, "proxy-ca.pem"));
  const status = await two.ca();
  assert.equal(status.mode, "fetched");
  await two.stop();
});

test("a launch right after start waits for the first CA fetch", async () => {
  mock.delays = { "/_agent-vault/ca": 300 };
  const { stop, dir, open } = start();
  const env = await open();
  assert.equal(env.AGENT_VAULT_CA_FILE, join(dir, "proxy-ca.pem"));
  await stop();
});

test("a launch right after a start that finds only the CA before the changed one waits for the changed one, and keeps the one before when the proxy hands out none", async () => {
  const one = start();
  await one.open();
  mock.caPem = CA_B;
  await one.ca({ refresh: true });
  await one.stop();
  const pem = join(one.dir, "proxy-ca.pem");
  assert.equal(readFileSync(pem, "utf8").trim(), CA_B.trim());
  for (const answers of [false, true]) {
    // As if the process had ended once the new record was in place, and before its file was.
    writeFileSync(pem, CA_A);
    mock.caPem = answers ? CA_B : null;
    mock.delays = { "/_agent-vault/ca": answers ? 500 : 0 };
    const two = start({}, one.dir);
    assert.equal((await two.open()).AGENT_VAULT_CA_FILE, pem);
    assert.equal(readFileSync(pem, "utf8").trim(), (answers ? CA_B : CA_A).trim());
    await two.stop();
  }
});

test("a proxy without a CA endpoint: launches get no CA variable, the status says why", async () => {
  mock.caPem = null;
  const { stop, open, ca } = start();
  const env = await open();
  assert.equal(env.AGENT_VAULT_CA_FILE, undefined);
  assert.ok(env.AGENT_VAULT_PROXY);
  const status = await ca();
  assert.equal(status.mode, "missing");
  assert.match(status.error, /HTTP 404/);
  await stop();
});

test("the connection test keeps the CA it fetched", async () => {
  mock.caPem = null;
  const { stop, dir, ca, h } = start();
  await settle();
  mock.caPem = CA_A;
  const result = await h.rpc("agentbox.test-connection", {});
  assert.equal(result.ok, true);
  assert.equal((await ca()).mode, "fetched");
  assert.equal(readFileSync(join(dir, "proxy-ca.pem"), "utf8").trim(), CA_A.trim());
  await stop();
});

test("review: a CA from a proxy that is no longer configured is dropped", async () => {
  const dir = join(tempDir("av-ca-"), "store");
  let current = "http://a:1";
  const releases: Array<() => void> = [];
  const store = new ProxyCaStore(
    folder(dir),
    new Lifetime(),
    async (url) => {
      await new Promise<void>((r) => releases.push(r));
      return fetchProxyCa(mock.url).then((ca) => ({ ...ca, fingerprint: `${ca.fingerprint}-${url}` }) as FetchedCa);
    },
    Date.now,
    () => {},
    () => current,
  );
  const a = store.refresh("http://a:1");
  current = "http://b:1";
  const b = store.refresh("http://b:1");
  nth(releases, 1)();
  await b;
  nth(releases, 0)();
  await a;
  assert.equal(store.pathFor("http://b:1"), join(dir, "proxy-ca.pem"));
  assert.equal(store.pathFor("http://a:1"), "");
});

test("final review: a CA whose write waits while the proxy changes is dropped", async () => {
  // The proxy is still a when its CA arrives, but the write waits behind another one; the proxy
  // changes to b meanwhile. Before the fix, the check ran when the CA arrived, and a's CA was
  // stored after the change.
  const dir = join(tempDir("av-ca-"), "store");
  let current = "http://a:1";
  const ca = await fetchProxyCa(mock.url);
  let arrived!: () => void;
  const fetched = new Promise<void>((r) => (arrived = r));
  const store = new ProxyCaStore(
    folder(dir),
    new Lifetime(),
    async () => {
      arrived();
      return ca;
    },
    Date.now,
    () => {},
    () => current,
  );
  const earlier = store.store("http://z:1", ca); // keeps the write queue busy with file access
  const a = store.refresh("http://a:1");
  await fetched;
  for (let i = 0; i < 5; i++) await Promise.resolve();
  current = "http://b:1";
  await earlier;
  await a;
  assert.equal(store.pathFor("http://a:1"), "", "not stored for a proxy no longer in use");
  assert.equal(store.pathFor("http://z:1"), join(dir, "proxy-ca.pem"));
});

test("review: switching back to a proxy fetches its CA at once; a failure waits", async () => {
  const dir = join(tempDir("av-ca-"), "store");
  let fail = false;
  let calls = 0;
  const store = new ProxyCaStore(folder(dir), new Lifetime(), async () => {
    calls++;
    if (fail) throw new Error("down");
    return fetchProxyCa(mock.url);
  });
  await store.refresh("http://a:1");
  await store.refresh("http://b:1");
  assert.equal(store.due("http://a:1"), true, "replaced, not failed");
  fail = true;
  await store.refresh("http://a:1").catch(() => undefined);
  assert.equal(store.due("http://a:1"), false, "failed just now");
  assert.equal(store.due("http://b:1"), false, "an error of another URL does not make b due");
  assert.equal(calls, 3);
});

test("review: a deleted CA file is written again on the next fetch", async () => {
  const { stop, dir, open, ca } = start();
  await open();
  rmSync(join(dir, "proxy-ca.pem"));
  await ca({ refresh: true });
  assert.equal(readFileSync(join(dir, "proxy-ca.pem"), "utf8").trim(), CA_A.trim());
  await stop();
});

test("review: a certificate that is not a CA is refused", async () => {
  mock.caPem = LEAF;
  await assert.rejects(fetchProxyCa(mock.url), /not a CA certificate/);
});

test("a proxy that sends the request for its CA elsewhere hands out none", async (t) => {
  const asked: string[] = [];
  const at = async (listener: RequestListener) => {
    const server = createServer(listener);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const other = await at((req, res) => {
    asked.push(req.url ?? "");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ certificate: CA_B }));
  });
  let sentOn = 0;
  const proxy = await at((req, res) => {
    sentOn++;
    res.writeHead(307, { location: `${other}${req.url}` }).end();
  });
  await assert.rejects(fetchProxyCa(proxy));
  assert.equal(sentOn, 1);
  assert.deepEqual(asked, []);
});

test("review: a hanging CA fetch does not cost a launch its session", async () => {
  mock.delays = { "/_agent-vault/ca": 4000 };
  const { stop, open } = start();
  const started = Date.now();
  const env = await open();
  assert.ok(env.AGENT_VAULT_PROXY, "the launch still gets its session");
  assert.equal(env.AGENT_VAULT_CA_FILE, undefined);
  assert.ok(Date.now() - started < 3500);
  await stop();
});

test("review 2: a proxy change while a start waits for the CA: that start keeps one snapshot, the next gets the new proxy", async () => {
  // The CA fetch begins as the plugin starts; it lasts past the start's setup check and wrap (Podman's stand-in runs).
  mock.delays = { "/_agent-vault/ca": 1500 };
  const { h, stop } = start();
  const sessions = () =>
    mock.calls.filter((c) => c.method === "POST" && c.path === "/api/v1/agent-vault/sessions").length;
  const pending = h.runHook("agent.open.before", { request: openRequest() });
  // The start has taken its settings with its session; the change comes while the CA still loads.
  await until(() => sessions() > 0, "the start makes its session");
  const other = mock.url.replace("127.0.0.1", OTHER_LOCAL_HOST);
  h.setSettings({ proxyUrl: other });
  const out = (await pending).env;
  assert.ok(out.AGENT_VAULT_PROXY.endsWith(`@${new URL(mock.proxyUrl).host}`), "the proxy of its own settings");
  assert.equal(out.AGENT_VAULT_CA_FILE, undefined, "the old proxy's CA, fetched after the change, is not kept");
  await settle(400);
  const next = (await h.runHook("agent.open.before", { request: openRequest({ agentId: "a2" }) })).env;
  assert.ok(next.AGENT_VAULT_PROXY.endsWith(`@${new URL(other).host}`));
  await stop();
});

test("ci: launches get the CA path only once its record is written, so a restart finds it", async () => {
  const dir = join(tempDir("av-ca-"), "store");
  const store = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
  let done = false;
  const refresh = store.refresh("http://a:1").finally(() => (done = true));
  let early = false;
  while (!done) {
    if (store.pathFor("http://a:1") && !existsSync(join(dir, "proxy-ca.json"))) early = true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  await refresh;
  assert.equal(early, false, "the path was handed out before the record was written");
  const again = new ProxyCaStore(folder(dir), new Lifetime(), async () => {
    throw new Error("down");
  });
  await again.load();
  assert.equal(again.pathFor("http://a:1"), join(dir, "proxy-ca.pem"));
});

test("a CA file its record does not describe is not used after a restart", async () => {
  // A stop that ends the process after the new proxy-ca.pem landed and before its record leaves a
  // CA next to a record of another one.
  const dir = join(tempDir("av-ca-"), "store");
  const store = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
  await store.refresh("http://a:1");
  assert.equal(store.pathFor("http://a:1"), join(dir, "proxy-ca.pem"));
  writeFileSync(join(dir, "proxy-ca.pem"), CA_B);
  const again = new ProxyCaStore(folder(dir), new Lifetime(), async () => {
    throw new Error("down");
  });
  await again.load();
  assert.equal(again.pathFor("http://a:1"), "", "a CA and a record that do not match are not used");
});

test("a changed CA whose record cannot be written leaves the file launches use as it was", async (t) => {
  const dir = join(tempDir("av-ca-"), "store");
  const store = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
  await store.refresh("http://a:1");
  const write = DataFolder.prototype.writeTogether;
  // As on a full disk: a file that does not fit keeps every file of the same call from being moved into place.
  const full = t.mock.method(
    DataFolder.prototype,
    "writeTogether",
    function (this: DataFolder, files: Parameters<typeof write>[0]) {
      if (files.some((f) => f.path.endsWith("proxy-ca.json")))
        return Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" }));
      return write.call(this, files);
    },
  );
  mock.caPem = CA_B;
  await assert.rejects(store.refresh("http://a:1"));
  const fingerprint = () =>
    `SHA256:${new X509Certificate(readFileSync(store.pathFor("http://a:1"), "utf8")).fingerprint256}`;
  assert.equal(fingerprint(), store.status("", "http://a:1").fingerprint, "the file is the CA the status names");
  full.mock.restore();
  await store.refresh("http://a:1");
  assert.equal(fingerprint(), store.status("", "http://a:1").fingerprint);
  assert.ok(store.status("", "http://a:1").changed, "the change is told once it is stored");
});

test("a CA whose write failed, also one of the connection test, is fetched again after a few minutes", async (t) => {
  const dir = join(tempDir("av-ca-"), "store");
  let now = Date.now();
  const store = new ProxyCaStore(
    folder(dir),
    new Lifetime(),
    () => fetchProxyCa(mock.url),
    () => now,
  );
  await store.refresh("http://a:1");
  mock.caPem = CA_B;
  const tested = await fetchProxyCa(mock.url);
  const full = t.mock.method(DataFolder.prototype, "writeTogether", () =>
    Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" })),
  );
  await assert.rejects(store.store("http://a:1", tested));
  full.mock.restore();
  now += 6 * 60_000;
  assert.equal(store.due("http://a:1"), true);
});

test("a changed CA whose record cannot be moved into place leaves the file launches use as it was", async () => {
  const dir = join(tempDir("av-ca-"), "store");
  const store = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
  await store.refresh("http://a:1");
  // Nothing can be renamed over a folder.
  rmSync(join(dir, "proxy-ca.json"));
  mkdirSync(join(dir, "proxy-ca.json"));
  mock.caPem = CA_B;
  await assert.rejects(store.refresh("http://a:1"));
  const { fingerprint256 } = new X509Certificate(readFileSync(store.pathFor("http://a:1"), "utf8"));
  assert.equal(`SHA256:${fingerprint256}`, store.status("", "http://a:1").fingerprint);
});

test("a changed CA whose file could not be moved into place is still told as changed after a restart", async () => {
  const dir = join(tempDir("av-ca-"), "store");
  const pem = join(dir, "proxy-ca.pem");
  const first = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
  await first.refresh("http://a:1");
  const before = first.status("", "http://a:1").fingerprint;
  // Nothing can be renamed over a folder: the file's move fails, its record's does not.
  renameSync(pem, `${pem}.a`);
  mkdirSync(pem);
  mock.caPem = CA_B;
  await assert.rejects(first.refresh("http://a:1"));
  rmSync(pem, { recursive: true });
  renameSync(`${pem}.a`, pem);

  const again = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
  await again.load();
  assert.equal(
    again.status("", "http://a:1").fingerprint,
    before,
    "the file and its record are both the CA from before",
  );
  await again.refresh("http://a:1");
  assert.equal(again.status("", "http://a:1").changed?.previous, before, "the change is told");
});

test("a changed CA whose file did not land beside its record is told as changed after a restart, also when the record from before could not be brought back or the process ended in between", async (t) => {
  for (const ended of [false, true]) {
    const dir = join(tempDir("av-ca-"), "store");
    const pem = join(dir, "proxy-ca.pem");
    mock.caPem = CA_A;
    const first = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
    await first.refresh("http://a:1");
    const before = first.status("", "http://a:1");
    mock.caPem = CA_B;
    if (ended) {
      await first.refresh("http://a:1");
      // As if the process had ended once the new record was in place, and before its file was.
      writeFileSync(pem, CA_A);
    } else {
      const write = DataFolder.prototype.writeTogether;
      const failing = t.mock.method(
        DataFolder.prototype,
        "writeTogether",
        function (this: DataFolder, files: Parameters<typeof write>[0]) {
          // Of the two files only the record lands; bringing the one from before back fails, too.
          const [record, file] = files;
          const lands = file === undefined ? Promise.resolve() : write.call(this, [record!]);
          return lands.then(() => Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" })));
        },
      );
      await assert.rejects(first.refresh("http://a:1"));
      failing.mock.restore();
    }

    const again = new ProxyCaStore(folder(dir), new Lifetime(), () => fetchProxyCa(mock.url));
    await again.load();
    assert.equal(again.pathFor("http://a:1"), pem, "launches still get the CA from before");
    const now = again.status("", "http://a:1");
    assert.deepEqual([now.fingerprint, now.validTo, now.changed], [before.fingerprint, before.validTo, null]);
    assert.ok(Math.abs(Date.parse(now.fetchedAt!) - Date.now()) < 60_000, `${now.fetchedAt}`);
    assert.ok(again.due("http://a:1"), "the proxy's is fetched again at once");
    await again.refresh("http://a:1");
    assert.equal(again.status("", "http://a:1").changed?.previous, before.fingerprint, `the change is told: ${ended}`);
  }
});

test("ci: a stop waits for a CA write under way", async () => {
  const one = start();
  await one.open();
  mock.caPem = CA_B;
  const refreshing = one.ca({ refresh: true });
  await settle(5);
  await one.stop();
  await refreshing.catch(() => undefined);
  const pem = readFileSync(join(one.dir, "proxy-ca.pem"), "utf8");
  const record = JSON.parse(readFileSync(join(one.dir, "proxy-ca.json"), "utf8")) as { fingerprint: string };
  assert.equal(record.fingerprint, `SHA256:${new X509Certificate(pem).fingerprint256}`, "file and record match");
  mock.caPem = null;
  const two = start({}, one.dir);
  const env = await two.open();
  assert.equal(env.AGENT_VAULT_CA_FILE, join(one.dir, "proxy-ca.pem"));
  await two.stop();
});
