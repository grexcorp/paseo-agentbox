import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { connect, type ConnectSteps } from "../client/connection-state";
import { runConnectionTest, type ConnectionTestDeps } from "../server/connection-test";
import { createPlugin } from "../server/plugin";
import { InfisicalClient, InfisicalError, forgetRefusedLogins } from "../server/infisical";
import { fetchProxyCa } from "../server/proxy-ca";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "./mock-infisical";
import { createHarness, nth, openRequest, settle, boundChecked, builtInEnv, until } from "./harness";
import { workspace } from "./fake-host";
import { manualClock } from "./manual-clock";
import { Lifetime } from "../server/lifetime";
import { MAX_CATALOG } from "../shared/rpc";
import { onlyHere, testedSettings } from "../shared/settings";
import { LOCAL_HOST } from "./local-host";

const CA_A = readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8");

/** Of a client secret's form, and not the one that logs in. */
const WRONG_SECRET = "0".repeat(64);

let mock: MockInfisical;

before(async () => {
  mock = await new MockInfisical().start();
});
after(async () => {
  await mock.stop();
});
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [
    { name: "test-a", hostPattern: "httpbin.org" },
    { name: "test-b", hostPattern: "postman-echo.com" },
  ];
  mock.sessions = [];
  mock.calls = [];
  mock.loginAttempts = 0;
  mock.lockedOut = false;
  mock.caPem = CA_A;
  mock.failAll = null;
  mock.delays = {};
});

function start(settings: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const h = createHarness({ infisicalUrl: mock.url, proxyUrl: mock.proxyUrl, caFile: "", ...settings });
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    ...extra,
  });
  const test = () => h.rpc("agentbox.test-connection", {});
  return { h, stop, logs, test };
}

/** Waits until the plugin's start-up cleanup has listed its leftovers, or gave up. */
async function startedUp(): Promise<void> {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    if (mock.calls.some((c) => c.method === "GET" && c.path === "/api/v1/agent-vault/sessions")) break;
    await settle(10);
  }
  await settle(20);
}

function stepsOf(result: any): Record<string, string> {
  return Object.fromEntries(result.steps.map((s: any) => [s.id, s.status]));
}

function failed(result: any): any {
  return result.steps.find((s: any) => s.status === "failed");
}

test("connection test: all steps pass, one login, the test session is revoked", async () => {
  const { h, stop, test } = start();
  await startedUp();
  mock.loginAttempts = 0;
  mock.calls = [];
  const result = await test();
  assert.equal(result.ok, true, JSON.stringify(result.steps));
  assert.ok(Object.values(stepsOf(result)).every((s) => s === "ok"));
  assert.equal(mock.loginAttempts, 1);
  const probe = mock.sessions.find((s) => s.metadata["paseo-probe"]);
  assert.ok(probe, "a probe session was fetched");
  assert.equal(probe!.label, "paseo connection test");
  assert.equal(probe!.metadata["paseo-host"], "testhost-1234");
  assert.ok(Date.parse(probe!.expiresAt!) - Date.parse(probe!.createdAt) <= 60_000);
  assert.ok(probe!.revokedAt, "the probe session is revoked");
  assert.equal(mock.activeSessions().length, 0);
  // The answer names the settings it read, so its result holds only while they are saved (B112).
  assert.deepEqual(result.ranWith, testedSettings(h.settings()));
  await stop();
});

test("connection test: missing settings stop before any request", async () => {
  const { stop, test } = start({ projectId: "", clientSecretFile: "" });
  await settle();
  mock.calls = [];
  const result = await test();
  assert.equal(result.ok, false);
  assert.equal(failed(result).id, "settings");
  assert.match(failed(result).detail, /project ID/);
  assert.match(failed(result).detail, /client secret file/);
  assert.equal(stepsOf(result).login, "skipped");
  assert.equal(mock.calls.length, 0);
  await stop();
});

test("connection test: unreadable or empty credential files name the file, never a value", async () => {
  const { h, stop, test } = start({ clientSecretFile: "/nonexistent/client-secret" });
  await settle();
  mock.loginAttempts = 0;
  let result = await test();
  assert.equal(failed(result).id, "credentials");
  assert.match(failed(result).detail, /\/nonexistent\/client-secret \(ENOENT\)/);
  assert.equal(mock.loginAttempts, 0);

  const empty = join(h.dir, "empty");
  writeFileSync(empty, "\n");
  h.setSettings({ clientSecretFile: empty });
  result = await test();
  assert.match(failed(result).detail, /is empty/);
  assert.equal(mock.loginAttempts, 0);
  await stop();
});

test("connection test: a wrong secret fails the login once, with a hint", async () => {
  const { h, stop, test } = start();
  await startedUp();
  writeFileSync(join(h.dir, "client-secret"), WRONG_SECRET + "\n");
  mock.loginAttempts = 0;
  const result = await test();
  assert.equal(failed(result).id, "login");
  assert.match(failed(result).detail, /client ID and secret/);
  assert.doesNotMatch(JSON.stringify(result), /wrong-secret/);
  assert.equal(mock.loginAttempts, 1, "never more than one login per run");
  await stop();
});

test("connection test: refused credentials are not tried again within a minute", async () => {
  const { h, stop, test } = start();
  await startedUp();
  writeFileSync(join(h.dir, "client-secret"), WRONG_SECRET + "\n");
  mock.loginAttempts = 0;
  await test();
  const again = await test();
  assert.equal(mock.loginAttempts, 1, "the second run does not log in");
  assert.match(failed(again).detail, /Not tried again .* for a minute/);
  writeFileSync(join(h.dir, "client-secret"), CLIENT_SECRET + "\n");
  assert.equal((await test()).ok, true, "other credentials are tried right away");
  await stop();
});

test("connection test: a locked identity says to wait", async () => {
  const { stop, test } = start();
  await startedUp();
  mock.lockedOut = true;
  mock.loginAttempts = 0;
  const result = await test();
  assert.equal(failed(result).id, "login");
  assert.match(failed(result).detail, /wait a few minutes/);
  assert.equal(mock.loginAttempts, 1);
  await stop();
});

test("connection test: a project the identity is no member of", async () => {
  const { stop, test } = start({ projectId: "00000000-0000-0000-0000-000000000000" });
  await settle();
  const result = await test();
  assert.equal(failed(result).id, "catalog");
  assert.match(failed(result).detail, /role Member/);
  await stop();
});

test("connection test: no granted services", async () => {
  const { stop, test } = start();
  await startedUp();
  mock.services = [];
  const result = await test();
  assert.equal(failed(result).id, "services");
  assert.match(failed(result).detail, /access bundle/);
  await stop();
});

test("B296: a proxy whose name leads to this computer alone fails with its own cause: by the loopback everywhere, by any address of it in box mode; a name nobody can look up says nothing", async () => {
  const own = Object.values(networkInterfaces())
    .flatMap((at) => at ?? [])
    .map(({ address }) => address);
  const at = async (addresses: readonly string[] | null, boxMode: boolean) => {
    const kept: string[] = [];
    const addressesOf = async () => addresses ?? Promise.reject(new Error("no such name"));
    const onCa = () => void kept.push("ca");
    const { stop, test } = start({}, { connectionTest: { boxMode, addressesOf, onCa } });
    const result = await test();
    await stop();
    if (result.ok) return "ok";
    assert.deepEqual([failed(result).id, result.field, kept], ["proxy", "proxyUrl", []]);
    return result.cause;
  };
  for (const boxMode of [false, true]) {
    assert.equal(await at(["127.0.1.1"], boxMode), "own-address", "as Debian names the computer itself");
    assert.equal(await at(["127.0.1.1", "192.0.2.10"], boxMode), "ok", "one of them may be another's");
    assert.equal(await at(["192.0.2.10"], boxMode), "ok");
    assert.equal(await at(null, boxMode), "ok");
  }
  assert.equal(await at(own, true), "own-address");
  const lan = own.filter((address) => !onlyHere(address));
  if (lan.length > 0) assert.equal(await at(lan, false), "ok", "outside box mode the boxes reach it");
});

test("connection test: proxy not reachable or not an Agent Vault proxy; no session fetched", async () => {
  const port = await new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
  const { h, stop, test } = start({ proxyUrl: `http://${LOCAL_HOST}:${port}` });
  await settle();
  let result = await test();
  assert.equal(failed(result).id, "proxy");
  assert.match(failed(result).detail, /not reachable at http:\/\/this-computer\.example:\d+ \(ECONNREFUSED\)/);
  assert.equal(stepsOf(result).session, "skipped");

  h.setSettings({ proxyUrl: mock.proxyUrl });
  mock.caPem = null;
  result = await test();
  assert.match(failed(result).detail, /HTTP 404.*Agent Vault proxy/);
  assert.equal(mock.sessions.length, 0);
  await stop();
});

test("connection test: a test session whose answer got lost is found by its marker and revoked", async () => {
  let createCalls = 0;
  const { stop, test } = start(
    {},
    {
      connectionTest: {
        createApi: (s: any, id: string, secret: string) => {
          const real = new InfisicalClient({
            baseUrl: s.infisicalUrl,
            projectId: s.projectId,
            readCredentials: async () => ({ id, secret }),
            relogin: false,
          });
          return Object.assign(Object.create(real), {
            createSession: async (input: any, signal?: AbortSignal) => {
              createCalls++;
              await real.createSession(input, signal);
              // As the client fails when the answer does not come: an error of Infisical, which the step shows.
              throw new InfisicalError("the answer got lost", null, null);
            },
          });
        },
      },
    },
  );
  await settle();
  const result = await test();
  assert.equal(createCalls, 1);
  assert.equal(failed(result).id, "session");
  assert.match(failed(result).detail, /answer got lost/);
  assert.equal(mock.sessions.length, 1);
  assert.equal(mock.activeSessions().length, 0, "the lost session is revoked");
  await stop();
});

test("connection test: two clicks at once share one run", async () => {
  const { stop, test } = start();
  await startedUp();
  mock.loginAttempts = 0;
  const [a, b] = await Promise.all([test(), test()]);
  assert.equal(a.ok && b.ok, true);
  assert.equal(mock.loginAttempts, 1);
  await stop();
});

test("connection test: nothing secret in the result or the log", async () => {
  const { stop, test, logs } = start();
  await startedUp();
  const result = await test();
  const token = nth(mock.sessions, 0).token;
  const text = JSON.stringify(result) + logs.join("\n");
  assert.ok(!text.includes(token));
  assert.ok(!text.includes(CLIENT_SECRET));
  assert.ok(!text.includes("BEGIN CERTIFICATE"));
  await stop();
});

const ENTERED = () => ({
  infisicalUrl: mock.url,
  projectId: PROJECT_ID,
  proxyUrl: mock.proxyUrl,
  identity: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
});

/** Every file of the plugin's folder with its content. */
function filesIn(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path, readFileSync(path, "utf8")]),
  );
}

/** A plugin that is not set up, and a test of values entered in the app. `options`: as `start` takes them. */
async function notSetUp(options?: Parameters<typeof start>[1]) {
  const s = start(
    {
      infisicalUrl: "https://app.infisical.com",
      projectId: "",
      clientIdFile: "",
      clientSecretFile: "",
      proxyUrl: "",
    },
    options,
  );
  // The plugin makes its messages part's keys right after its start; what a test compares starts after them.
  const keys = ["secret", "fingerprint"].map((name) => join(s.h.dir, "data", "switchboard", name));
  await until(() => keys.every((path) => existsSync(path)), "the start has written its keys");
  return {
    ...s,
    enter: (values: object) => s.h.rpc("agentbox.test-connection", { entered: { ...ENTERED(), ...values } }),
  };
}

test("connection test of entered values: each mistake names its field, and no file, setting, log line or answer holds what was entered", async () => {
  const { h, stop, logs, enter } = await notSetUp();
  const before = { files: filesIn(h.dir), settings: h.settings() };
  const cases: [string, object, string | null, string | null][] = [
    ["nothing wrong", {}, null, null],
    ["a wrong secret", { identity: { clientId: CLIENT_ID, clientSecret: "wrong-secret" } }, "login", "clientSecret"],
    [
      "a secret with a space",
      { identity: { clientId: CLIENT_ID, clientSecret: "wrong secret" } },
      "credentials",
      "clientSecret",
    ],
    [
      "a client ID with a space",
      { identity: { clientId: "wrong id", clientSecret: CLIENT_SECRET } },
      "credentials",
      "clientId",
    ],
    ["no client ID", { identity: { clientId: " ", clientSecret: CLIENT_SECRET } }, "settings", "clientId"],
    ["no secret", { identity: { clientId: CLIENT_ID, clientSecret: "" } }, "settings", "clientSecret"],
    ["a wrong project ID", { projectId: "wrong-project" }, "catalog", "projectId"],
    ["no project ID", { projectId: "" }, "settings", "projectId"],
    ["an address that is none", { infisicalUrl: "wrong-address" }, "settings", "infisicalUrl"],
    ["no Infisical there", { infisicalUrl: "http://127.0.0.1:9" }, "login", "infisicalUrl"],
    ["a proxy address that is none", { proxyUrl: "wrong-proxy" }, "settings", "proxyUrl"],
    ["a dead proxy", { proxyUrl: `http://${LOCAL_HOST}:9` }, "proxy", "proxyUrl"],
  ];
  const answers: unknown[] = [];
  for (const [name, values, step, field] of cases) {
    const result = await enter(values);
    answers.push(result);
    assert.equal(result.ok, step === null, name);
    assert.equal(failed(result)?.id ?? null, step, name);
    assert.equal(result.field, field, name);
  }
  mock.services = [];
  const none = await enter({});
  assert.deepEqual([failed(none).id, none.field], ["services", "clientId"]);
  assert.deepEqual({ files: filesIn(h.dir), settings: h.settings() }, before, "nothing is saved");
  const said = JSON.stringify(answers) + logs.join("\n");
  for (const value of [
    CLIENT_ID,
    CLIENT_SECRET,
    PROJECT_ID,
    mock.url,
    "wrong-",
    "wrong id",
    "wrong secret",
    "127.0.0.1:9",
    LOCAL_HOST,
  ])
    assert.ok(!said.includes(value), `${value} is not repeated`);
  assert.equal(mock.activeSessions().length, 0);
  await stop();
});

test("connection test of entered values: two at once with different values each get their own result", async () => {
  const { stop, enter } = await notSetUp();
  const [good, bad, same] = await Promise.all([enter({}), enter({ projectId: "wrong-project" }), enter({})]);
  assert.deepEqual([good.field, good.ok, bad.field, bad.ok, same.ok], [null, true, "projectId", false, true]);
  await stop();
});

test("connection test of entered values: credential files named in the app are read as entered, before any setting names them", async () => {
  const { h, stop, enter } = await notSetUp();
  const before = h.settings();
  const files = { clientIdFile: join(h.dir, "client-id"), clientSecretFile: join(h.dir, "client-secret") };
  const passed = await enter({ identity: files });
  assert.equal(passed.ok, true, JSON.stringify(passed.steps));
  const missing = await enter({ identity: { ...files, clientSecretFile: join(h.dir, "not-there") } });
  assert.deepEqual([failed(missing).id, missing.field, failed(missing).detail], ["credentials", "clientSecret", null]);
  const none = await enter({ identity: { ...files, clientIdFile: "" } });
  assert.deepEqual([failed(none).id, none.field], ["settings", "clientId"]);
  assert.deepEqual(h.settings(), before);
  assert.equal(mock.activeSessions().length, 0);
  await stop();
});

test("a pair typed in place of files the user manages: tested, stored beside them and only then named by the settings; one that can't be stored leaves the user's files in use", async () => {
  const { h, stop } = await notSetUp();
  const own = { clientIdFile: join(h.dir, "client-id"), clientSecretFile: join(h.dir, "client-secret") };
  const { identity: _, ...addresses } = ENTERED();
  h.setSettings({ ...addresses, ...own });
  const status = await h.rpc("agentbox.credentials", {});
  assert.equal(status.setByHand, true);
  const named = () => ({ clientIdFile: h.settings().clientIdFile, clientSecretFile: h.settings().clientSecretFile });
  const namedAtStore: object[] = [];
  const steps: ConnectSteps = {
    test: (entered) => h.rpc("agentbox.test-connection", { entered }),
    passed: () => {},
    store: (typed, infisicalUrl) => {
      namedAtStore.push(named());
      return h.rpc("agentbox.credentials.save", { ...typed, infisicalUrl, besideOwnFiles: true });
    },
    write: async ({ clientIdFile, clientSecretFile }) => {
      h.setSettings({ clientIdFile, clientSecretFile });
      return true;
    },
    takeBack: async () => assert.fail("the settings were written"),
  };
  const typed = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
  // A file stands where the daemon's folder for them would be.
  writeFileSync(status.dir, "");
  const full = await connect(addresses, typed, steps, true);
  assert.deepEqual([full.trouble?.at, full.stored, named()], ["save", null, own]);
  rmSync(status.dir);
  assert.equal((await connect(addresses, typed, steps, true)).trouble, null);
  assert.deepEqual(namedAtStore, [own, own]);
  assert.deepEqual(named(), { clientIdFile: status.clientIdFile, clientSecretFile: status.clientSecretFile });
  assert.equal(readFileSync(status.clientSecretFile, "utf8").trim(), CLIENT_SECRET);
  assert.equal((await h.rpc("agentbox.credentials", {})).inUse, true);
  await stop();
});

test("connection test: a certificate this host does not trust and a catalog past the plugin's cap have their own cause, so neither reads as a wrong address, saved or entered", async () => {
  const codes = [
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "CERT_HAS_EXPIRED",
    "CERT_NOT_YET_VALID",
    "ERR_TLS_CERT_ALTNAME_INVALID",
  ];
  /** A fetch that fails as Node's does, with this code. */
  const failing = (code: string) =>
    (() => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code } }))) as typeof fetch;
  let code = "";
  const createApi: ConnectionTestDeps["createApi"] = (s, id, secret) =>
    new InfisicalClient({
      baseUrl: s.infisicalUrl,
      projectId: s.projectId,
      readCredentials: async () => ({ id, secret }),
      relogin: false,
      fetch: failing(code),
    });
  const fetchCa: ConnectionTestDeps["fetchCa"] = (url, signal) => fetchProxyCa(url, signal, failing(code));
  const said = (result: any) => [failed(result).id, result.field, result.cause];
  const [noInfisical, noProxy] = [
    await notSetUp({ connectionTest: { createApi } }),
    await notSetUp({ connectionTest: { fetchCa } }),
  ];
  for (code of codes) {
    assert.deepEqual(said(await noInfisical.enter({})), ["login", "infisicalUrl", "certificate"], code);
    assert.deepEqual(said(await noProxy.enter({})), ["proxy", "proxyUrl", "certificate"], code);
  }
  // Not there at all: the address is to blame.
  for (code of ["ECONNREFUSED", "ENOTFOUND"]) {
    assert.deepEqual(said(await noInfisical.enter({})), ["login", "infisicalUrl", null], code);
    assert.deepEqual(said(await noProxy.enter({})), ["proxy", "proxyUrl", null], code);
  }
  await noInfisical.stop();
  await noProxy.stop();

  mock.services = Array.from({ length: MAX_CATALOG + 1 }, (_, i) => ({ name: `s-${i}`, hostPattern: `s${i}.test` }));
  const saved = start();
  await startedUp();
  const entered = await notSetUp();
  for (const result of [await saved.test(), await entered.enter({})])
    assert.deepEqual(said(result), ["catalog", "clientId", "many-services"]);
  await saved.stop();
  await entered.stop();
});

test("the services read again after a save are those of the connection as saved, also while the sessions of the one before are still being revoked", async () => {
  const { h, stop } = start({ defaultServices: ["test-a"] });
  await startedUp();
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const opened = await h.runHook("agent.open.before", { request: openRequest() });
  assert.ok(opened?.env?.AGENT_VAULT_PROXY);
  assert.equal((await h.rpc("agentbox.catalog", { refresh: true })).services.length, 2);
  // Infisical takes its time with the revoke, so the daemon still holds the old connection when it is asked.
  mock.delays = { "/api/v1/agent-vault/sessions/": 300 };
  h.setSettings({ infisicalUrl: "http://localhost:1" });
  const cat = await h.rpc("agentbox.catalog", { refresh: true });
  assert.deepEqual([cat.services, cat.fetchedAt, cat.failure], [[], null, { kind: "unreachable", status: null }]);
  await stop();
});

test("connection test of entered values: a stop of the plugin in the middle leaves no session", async () => {
  // Infisical has made the session, but its answer reaches the test only once the stop has begun.
  let fetched = () => {};
  const created = new Promise<void>((resolve) => (fetched = resolve));
  let answer = () => {};
  const stopping = new Promise<void>((resolve) => (answer = resolve));
  const { stop, enter } = await notSetUp({
    connectionTest: {
      createApi: (s: any, id: string, secret: string) => {
        const real = new InfisicalClient({
          baseUrl: s.infisicalUrl,
          projectId: s.projectId,
          readCredentials: async () => ({ id, secret }),
          relogin: false,
        });
        return Object.assign(Object.create(real), {
          createSession: async (input: any, signal?: AbortSignal) => {
            const session = await real.createSession(input, signal);
            fetched();
            await stopping;
            return session;
          },
        });
      },
    },
  });
  const run = enter({}).catch(() => null);
  await created;
  assert.equal(mock.activeSessions().length, 1);
  const stopped = stop();
  answer();
  await stopped;
  await run;
  assert.equal(mock.activeSessions().length, 0);
});

test("proxy CA: fingerprint computed locally, bad answers refused", async () => {
  const ca = await fetchProxyCa(mock.url);
  assert.match(ca.fingerprint, /^SHA256:29:C7:93:22:/);
  assert.equal(ca.isCa, true);
  assert.equal(ca.validTo.slice(0, 4), "2126");
  mock.caPem = "-----BEGIN CERTIFICATE-----\nnot base64\n-----END CERTIFICATE-----\n";
  await assert.rejects(fetchProxyCa(mock.url), /cannot be read/);
});

// Class B of the final review: once the test's total had run out, each later step still got 500 ms, so the test ran
// on past its total and fetched a session after it.
const TEST_SETTINGS = {
  infisicalUrl: "https://example.com",
  projectId: "prj",
  clientIdFile: "/x/id",
  clientSecretFile: "/x/secret",
  proxyUrl: "http://192.0.2.10:8080",
} as never;

/** Infisical and the proxy as the connection test calls them, each call recorded as `<name>@<ms>` by `at()`. */
function outside(answer: <T>(name: string, value: T, signal: AbortSignal) => Promise<T>) {
  return {
    createApi: () =>
      ({
        checkLogin: (signal: AbortSignal) => answer("login", undefined, signal),
        listServices: (signal: AbortSignal) => answer("catalog", [{ name: "svc", hostPattern: "example.com" }], signal),
        createSession: (_input: unknown, signal: AbortSignal) => answer("createSession", { id: "s1" }, signal),
        revokeSession: (_id: string, signal: AbortSignal) => answer("revoke", undefined, signal),
        listOwnActiveSessions: (_marker: unknown, signal: AbortSignal) => answer("list", [], signal),
      }) as never,
    fetchCa: (_url: string, signal: AbortSignal) => answer("fetchCa", { pem: "x" } as never, signal),
  } satisfies Partial<ConnectionTestDeps>;
}

/** The calls of `calls` (`<name>@<ms>`) begun after `ms`, the revoke of the test session (its clean-up) left out. */
const begunAfter = (calls: string[], ms: number) =>
  calls.filter((c) => !/^(revoke|list)@/.test(c) && Number(c.split("@")[1]) > ms);

test("connection test: no step begins after the test's total, while each call answers within its step's limit", async () => {
  const TOTAL = 300;
  const CALL_MS = 250;
  const started = performance.now();
  const calls: string[] = [];
  const result = await runConnectionTest(TEST_SETTINGS, {
    hostId: "host-a",
    lifetime: new Lifetime(),
    totalBudgetMs: TOTAL,
    stepTimeoutMs: 280,
    readCredentials: async () => ({ id: "id", secret: "secret" }),
    ...outside((name, value, signal) => {
      calls.push(`${name}@${Math.round(performance.now() - started)}`);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(value), CALL_MS);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error(`${name} aborted`));
          },
          { once: true },
        );
      });
    }),
  });
  const took = performance.now() - started;
  assert.deepEqual(begunAfter(calls, TOTAL), [], `calls began after the total of ${TOTAL} ms: ${calls.join(", ")}`);
  assert.equal(result.ok, false);
  assert.ok(took <= TOTAL + 100, `the test took ${Math.round(took)} ms, its total is ${TOTAL} ms`);
});

for (const { name, credentialsMs, durations } of [
  {
    name: "the credential read takes longer than the total",
    credentialsMs: 26_000,
    durations: {} as Record<string, number>,
  },
  {
    name: "the login answers just before the total",
    credentialsMs: 0,
    durations: { login: 24_900, catalog: 50 } as Record<string, number>,
  },
]) {
  test(`connection test with the default limits on a clock the test moves: no step begins after the total (${name})`, async () => {
    const { clock, advance } = manualClock();
    const at = clock.now;
    const calls: string[] = [];
    const result = await runConnectionTest(TEST_SETTINGS, {
      hostId: "host-a",
      lifetime: new Lifetime({ clock }),
      readCredentials: async () => {
        advance(credentialsMs);
        return { id: "id", secret: "secret" };
      },
      ...outside(async (call, value) => {
        calls.push(`${call}@${at()}`);
        advance(durations[call] ?? 100);
        return value;
      }),
    });
    assert.deepEqual(begunAfter(calls, 25_000), [], `calls began after the total of 25 s: ${calls.join(", ")}`);
    assert.equal(result.ok, false);
    assert.ok(!calls.some((c) => c.startsWith("createSession@")), "no test session fetched");
  });
}
