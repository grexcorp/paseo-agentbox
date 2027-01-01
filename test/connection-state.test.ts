// The Agent Vault connection's one state (client/connection-state.ts): the tab's status row and the Overview's tile, from
// the service list and the last connection test; and how the form connects and what it says when it does not.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { QueryClient } from "@tanstack/react-query";
import {
  asksToConnect,
  awayText,
  behaviorLine,
  connect,
  CONNECT_ROWS,
  connectionState,
  connectLacks,
  connectRow,
  dayOf,
  forgetTest,
  listedServices,
  pairSource,
  proxyCaLine,
  statusRow,
  testBegins,
  testFailed,
  unanswered,
  type ConnectSteps,
  type CredentialFiles,
  type PairSource,
  type StatusRowView,
  savedProblem,
} from "../client/connection-state";
import { applyDraft, toDraft } from "../client/draft";
import { CONNECTION_TEST_KEY } from "../client/keys";
import { askAgainMs, listNow } from "../client/service-list";
import { DEFAULT_SETTINGS, testedSettings, type Settings } from "../shared/settings";
import {
  CONNECT_FIELDS,
  TEST_CAUSES,
  type CatalogFailure,
  type CatalogResult,
  type ConnectField,
  type ConnectionTestResult,
  type CredentialsStatus,
  type EnteredConnection,
  type ProxyCaStatus,
  type TestStep,
} from "../shared/rpc";
import { propertyOptions } from "./property";

const RAN_AT = "2026-12-21T10:00:00.000Z";

const CONNECTED: CatalogResult = {
  services: [],
  fetchedAt: "2026-12-21T09:59:00.000Z",
  error: null,
  failure: null,
  waiting: false,
  configProblems: [],
  hostId: "host-a",
};

/** Settings with everything the connection needs. */
const SET_UP: Settings = {
  ...DEFAULT_SETTINGS,
  projectId: "vault-project",
  clientIdFile: "/run/secrets/client-id",
  clientSecretFile: "/run/secrets/secret",
  proxyUrl: "https://192.0.2.10:17323",
};

const step = (id: string, label: string, status: TestStep["status"], detail: string | null = null): TestStep =>
  ({ id, label, status, detail }) as TestStep;

/** The test as the audit met it: every step up to the proxy passed, the proxy answered 404. */
const PROXY_404: ConnectionTestResult = {
  ok: false,
  field: "proxyUrl",
  cause: null,
  ranAt: RAN_AT,
  ranWith: {},
  steps: [
    step("settings", "Required settings", "ok"),
    step("login", "Login to Infisical", "ok"),
    step("proxy", "Proxy", "failed", "The proxy answered 404"),
    step("session", "Test session", "skipped"),
  ],
};

/** The status row for these, idle and with nothing typed. */
const row = (
  cat: CatalogResult | undefined,
  failed: string | null,
  last: ConnectionTestResult | null,
  settings: Settings,
  now: Partial<Parameters<typeof statusRow>[0]> = {},
) =>
  statusRow({
    cat,
    failed,
    last,
    settings,
    proxyWorked: false,
    proxyError: null,
    testing: false,
    reading: false,
    unsaved: false,
    ...now,
  });

test("after a test that failed at the proxy, the Overview's pill says Not working, and the status row says the same reason with the button that puts it right", () => {
  const head = connectionState(CONNECTED, null, PROXY_404, SET_UP);
  assert.deepEqual([head.tone, head.pill], ["danger", "Not working"]);
  assert.equal(head.hint, "No Agent Vault proxy answers at 192.0.2.10:17323");
  const status = row(CONNECTED, null, PROXY_404, SET_UP);
  assert.deepEqual([status.tone, status.title, status.line], ["danger", "Not connected", head.hint]);
  assert.deepEqual(status.button, {
    label: "Change Address",
    does: { kind: "change", field: "proxyUrl" },
    disabled: false,
  });
  // The raw message stands once, where the row is opened.
  assert.equal(status.detail, "The proxy answered 404");
  // A test that passed leaves the verdict to the service list.
  const passed = { ...PROXY_404, ok: true, field: null, steps: [] };
  assert.equal(connectionState(CONNECTED, null, passed, SET_UP).pill, "Active");
  assert.equal(connectionState(CONNECTED, null, null, SET_UP).pill, "Active");
  assert.match(row(CONNECTED, null, passed, SET_UP).line, /^0 services in 0 bundles, test passed at /);
});

test("the connection names the bundles only while every service is in one: a service granted by itself is in none", () => {
  const said = (...of: string[][]) => {
    const services = of.map((bundles, i) => ({ name: `s${i}`, type: "http", bundles }));
    const cat = { ...CONNECTED, services } as unknown as CatalogResult;
    return [row(cat, null, null, SET_UP).line, connectionState(cat, null, null, SET_UP).hint.split(",")[0]];
  };
  const twice = (line: string) => [line, line];
  assert.deepEqual(said(["dev"], ["dev"]), twice("2 services in 1 bundle granted to this host"));
  assert.deepEqual(said([]), twice("1 service granted to this host"));
  assert.deepEqual(said([], ["dev"], ["dev"]), twice("3 services granted to this host"));
});

const anyStatus = fc.constantFrom<TestStep["status"]>("ok", "failed", "skipped");
const anyTest: fc.Arbitrary<ConnectionTestResult | null> = fc.option(
  fc.record({
    ok: fc.boolean(),
    ranAt: fc.constant(RAN_AT),
    field: fc.constantFrom(null, ...CONNECT_FIELDS),
    cause: fc.constantFrom(null, ...TEST_CAUSES),
    ranWith: fc.constant({}),
    steps: fc.array(
      fc
        .tuple(
          fc.constantFrom("settings", "credentials", "login", "catalog", "services", "proxy", "session", "run"),
          anyStatus,
          fc.option(fc.string()),
        )
        .map(([id, status, detail]) => step(id, id.toUpperCase(), status, detail)),
      { maxLength: 5 },
    ),
  }),
);
const anyFailure = fc.constantFrom<CatalogFailure>(
  { kind: "unreachable", status: null },
  { kind: "unavailable", status: 503 },
  { kind: "denied", status: 401 },
  { kind: "denied", status: 403 },
  { kind: "not-granted", status: 400 },
  { kind: "refused", status: 404 },
  { kind: "other-address", status: null },
  { kind: "other", status: null },
);
const anyCatalog: fc.Arbitrary<CatalogResult | undefined> = fc.option(
  fc.record({
    services: fc.constant([]),
    fetchedAt: fc.option(fc.constant("2026-12-21T09:59:00.000Z")),
    error: fc.option(fc.constantFrom("Infisical did not answer")),
    failure: fc.option(anyFailure),
    waiting: fc.boolean(),
    configProblems: fc.array(fc.constantFrom("Set the Infisical URL"), { maxLength: 1 }),
    readWith: fc.constantFrom(undefined, testedSettings(SET_UP), { projectId: "another-project" }),
    hostId: fc.constant("host-a"),
  }) as fc.Arbitrary<CatalogResult>,
  { nil: undefined },
);

const GIT_WRONG: Settings = { ...SET_UP, gitUrls: ["ssh://git.example.com"] };

/** The saved settings: complete, or with one or everything the connection needs missing or not valid. */
const anySettings = fc.constantFrom<Settings>(
  SET_UP,
  GIT_WRONG,
  DEFAULT_SETTINGS,
  { ...SET_UP, proxyUrl: "" },
  { ...SET_UP, clientSecretFile: "" },
  { ...SET_UP, infisicalUrl: "http://infisical.example.com" },
);

test("one state of the Agent Vault connection: for any settings, service list and last test, the Overview's pill and the tab's status row agree, and neither says it works after a failed test", () => {
  fc.assert(
    fc.property(
      anyCatalog,
      fc.option(fc.constant("Cannot reach the daemon")),
      anyTest,
      anySettings,
      fc.record({
        testing: fc.boolean(),
        reading: fc.boolean(),
        unsaved: fc.boolean(),
        proxyWorked: fc.boolean(),
        proxyError: fc.constantFrom(null, "The proxy is not reachable"),
      }),
      (cat, failed, last, settings, now) => {
        const head = connectionState(cat, failed, last, settings);
        // Not set up exactly when a saved setting is missing or wrong, whatever the list says, as it was read before.
        if (failed === null) assert.equal(head.pill === "Not set up", settings !== SET_UP);
        assert.equal(head.steps, failed === null && settings !== SET_UP);
        // The form stands in the status row's place while the test could not even run.
        if (asksToConnect(settings)) return;
        const status = row(cat, failed, last, settings, now);
        assert.equal(status.tone === "success", head.tone === "success");
        assert.equal(
          status.title,
          head.tone === "success" ? "Connected" : head.tone === "muted" ? "Checking the connection" : "Not connected",
        );
        if (head.tone === "danger") assert.equal(status.line, head.hint);
        if (last !== null && !last.ok && failed === null) assert.equal(status.tone, "danger");
        // One short thought, its button in reach unless something runs or, for a test, a typed value waits to be saved.
        assert.ok(status.line.length <= 80 && !/[.!]$/.test(status.line), status.line);
        const waits = now.testing || now.reading || (now.unsaved && status.button.label === "Test");
        assert.equal(status.button.disabled, waits);
        assert.equal(status.busy !== null, now.testing || now.reading);
      },
    ),
    propertyOptions({ seed: 20261221, numRuns: 1000 }),
  );
});

test("B296: a saved proxy at localhost shows as not set up, with the reason at its field until it is edited, and stays as saved", () => {
  const saved = { ...SET_UP, proxyUrl: "http://localhost:17323" };
  assert.equal(asksToConnect(saved), true);
  const said = "No box reaches localhost; enter the proxy's address in your network";
  assert.equal(savedProblem("proxyUrl", saved, saved), said);
  assert.equal(savedProblem("proxyUrl", { ...saved, proxyUrl: "http://localhost:1732" }, saved), null, "while typing");
  for (const field of ["infisicalUrl", "projectId"] as const) assert.equal(savedProblem(field, saved, saved), null);
  assert.equal(savedProblem("proxyUrl", DEFAULT_SETTINGS, DEFAULT_SETTINGS), null, "an empty one is no wrong one");
});

test("B296: a proxy that answers at an address of this computer is put right by its address, also once it has answered before", () => {
  for (const proxyWorked of [false, true]) {
    const last: ConnectionTestResult = { ...PROXY_404, cause: "own-address" };
    const said = row(CONNECTED, null, last, SET_UP, { proxyWorked });
    assert.equal(said.line, "This address leads to this computer, where no box reaches the proxy");
    assert.deepEqual(said.button?.does, { kind: "change", field: "proxyUrl" });
  }
});

test("L25: after a save in another app, a service list the plugin read with the settings before says neither Connected nor which address failed: the connection is Checking, and the list is asked for until it was read with those saved now", () => {
  const readWith = testedSettings(SET_UP);
  const connected: CatalogResult = { ...CONNECTED, readWith };
  const refused: CatalogResult = {
    ...connected,
    fetchedAt: null,
    error: "connect ECONNREFUSED",
    failure: { kind: "unreachable", status: null },
  };
  const nothingSetUp: CatalogResult = {
    ...CONNECTED,
    fetchedAt: null,
    configProblems: ["Set the proxy URL"],
    readWith: testedSettings({ ...SET_UP, proxyUrl: "" }),
  };
  const moved: Settings = { ...SET_UP, infisicalUrl: "https://infisical.example.com" };
  const gitWrong: CatalogResult = { ...connected, configProblems: ["x: Use https://"] };
  for (const [name, cat, saved] of [
    ["connected before, another address saved since", connected, moved],
    ["no answer at the address before, a right one saved since", refused, moved],
    ["not set up before, set up since", nothingSetUp, SET_UP],
    ["an address for Git was wrong and is right since", gitWrong, SET_UP],
  ] as const) {
    assert.equal(connectionState(cat, null, null, saved).pill, "Checking", name);
    assert.equal(row(cat, null, null, saved).title, "Checking the connection", name);
    assert.equal(typeof askAgainMs(cat, saved), "number", name);
    // A screen that shows or offers services has none to go by yet, so it takes none as gone and names no lack.
    assert.deepEqual(listNow({ state: "read", value: cat }, saved), { state: "reading" }, name);
    // A test of the settings saved now says how they do, whatever the old list says.
    const now = connectionState(cat, null, { ...PROXY_404, ranWith: testedSettings(saved) }, saved);
    assert.equal(now.pill, "Not working", name);
  }
  // Read with the settings saved now, also when others than the connection's changed; or by a plugin that does not say
  // with which, or by a newer one that names a setting this app doesn't know.
  const newer: CatalogResult = { ...connected, readWith: { ...readWith, settingOfLater: "x" } };
  for (const [cat, saved] of [
    [connected, SET_UP],
    [connected, { ...SET_UP, sessionTtlHours: 5 }],
    [CONNECTED, moved],
    [newer, SET_UP],
  ] as const) {
    assert.equal(connectionState(cat, null, null, saved).label, "Connected");
    assert.equal(askAgainMs(cat, saved), false);
    assert.deepEqual(listNow({ state: "read", value: cat }, saved), { state: "read", value: cat });
  }
  for (const cat of [{ state: "reading" }, { state: "failed" }] as const) assert.deepEqual(listNow(cat, moved), cat);
  // Something is missing in what is saved now: the tab asks for it whatever the list says. The list from before counts as
  // none there too, until the plugin's own says that something is missing.
  const noProxy: Settings = { ...SET_UP, proxyUrl: "" };
  const wrongGit: Settings = { ...SET_UP, gitUrls: ["ftp://git.example/"] };
  for (const [before, saved, since] of [
    [connected, noProxy, nothingSetUp],
    [connected, wrongGit, gitWrong],
  ] as const) {
    assert.equal(connectionState(before, null, null, saved).label, "Not set up yet");
    assert.equal(typeof askAgainMs(before, saved), "number");
    assert.deepEqual(listNow({ state: "read", value: before }, saved), { state: "reading" });
    assert.equal(askAgainMs(since, saved), false);
    assert.deepEqual(listNow({ state: "read", value: since }, saved), { state: "read", value: since });
  }
  // A screen that has not read the saved settings goes by the list's own word.
  assert.equal(connectionState(connected, null, null, null).label, "Connected");
  assert.equal(askAgainMs(connected, null), false);
});

/** The service list as read when Infisical failed: the raw message and its kind. */
const failedCatalog = (failure: CatalogFailure, error: string, fetchedAt: string | null = null): CatalogResult =>
  ({ ...CONNECTED, fetchedAt, error, failure }) as CatalogResult;

test("F19: a failed read of the service list says one plain sentence per kind of failure and the one button that helps, the raw message only as the detail", () => {
  const retry = { label: "Try Again", does: { kind: "read" } };
  const test = { label: "Try Again", does: { kind: "test" } };
  const project = { label: "Change Project ID", does: { kind: "change", field: "projectId" } };
  const noProject = "No Agent Vault project with this ID that the identity is a member of";
  const cases: [CatalogFailure, string, string, object][] = [
    [
      { kind: "unavailable", status: 503 },
      "Infisical refused GET /api/v1/agent-vault/services (HTTP 503)",
      "Infisical doesn't answer right now (503)",
      retry,
    ],
    [
      { kind: "denied", status: 401 },
      "Infisical refused GET /api/v1/agent-vault/services: bad token",
      "Infisical refused this ID and secret; repeated failures lock it for minutes",
      { label: "Change Credentials", does: { kind: "credentials" } },
    ],
    [
      { kind: "denied", status: 403 },
      "Infisical refused GET /api/v1/agent-vault/services: ProjectMembershipNotFound",
      noProject,
      project,
    ],
    [
      { kind: "not-granted", status: 400 },
      "Infisical refused GET /api/v1/agent-vault/services: ServiceNotGranted",
      "A service is no longer granted; grant it or its bundle again in Infisical",
      retry,
    ],
    [
      { kind: "other-address", status: null },
      "The stored client ID and secret were entered for another Infisical address",
      "This client ID and secret are for another Infisical address; enter both again",
      { label: "Change Credentials", does: { kind: "credentials" } },
    ],
    [
      { kind: "certificate", status: null },
      "Infisical is not reachable at https://192.0.2.10 (SELF_SIGNED_CERT_IN_CHAIN)",
      "This host doesn't trust the certificate at app.infisical.com",
      retry,
    ],
    [
      { kind: "unreachable", status: null },
      "Infisical is not reachable at http://192.0.2.10 (ECONNREFUSED)",
      "No Infisical answers at app.infisical.com",
      { label: "Change Address", does: { kind: "change", field: "infisicalUrl" } },
    ],
    // Infisical's own limit, and answers that may come from the address, the project or a gateway before Infisical: the
    // list can't say which value is to blame, so its button runs the test, which can.
    [
      { kind: "refused", status: 429 },
      "Infisical refused GET /api/v1/agent-vault/services (HTTP 429)",
      "Infisical asks to wait after too many requests",
      retry,
    ],
    [
      { kind: "refused", status: 404 },
      "Infisical refused GET /api/v1/agent-vault/services (HTTP 404)",
      "The service list can't be read (404)",
      test,
    ],
    [{ kind: "other", status: null }, "Cannot read the client secret file", "The service list can't be read", test],
  ];
  for (const [failure, raw, sentence, button] of cases) {
    const cat = failedCatalog(failure, raw);
    const head = connectionState(cat, null, null, SET_UP);
    assert.deepEqual([head.pill, head.hint], ["Not working", sentence]);
    const status = row(cat, null, null, SET_UP);
    assert.deepEqual([status.line, status.detail], [sentence, raw]);
    assert.deepEqual(status.button, { ...button, disabled: false });
  }
});

test("an address that worked before is not to blame when Infisical or the proxy is down: the status row offers to try again, in the list's failure and in the test's", () => {
  const read = "2026-12-21T09:59:00.000Z";
  const down = failedCatalog({ kind: "unreachable", status: null }, "raw", read);
  const status = row(down, null, null, SET_UP);
  assert.deepEqual([status.line, status.button.does], ["Infisical doesn't answer right now", { kind: "read" }]);
  const login: ConnectionTestResult = {
    ...PROXY_404,
    field: "infisicalUrl",
    steps: [step("login", "Login to Infisical", "failed", "raw")],
  };
  for (const cat of [down, CONNECTED, failedCatalog({ kind: "unavailable", status: 503 }, "raw")]) {
    const tested = row(cat, null, login, SET_UP);
    assert.deepEqual(
      [tested.line, tested.button],
      ["Infisical doesn't answer right now", { label: "Try Again", does: { kind: "test" }, disabled: false }],
    );
  }
  // The proxy's CA was fetched from this address before: the proxy is down, and the button tests again.
  const proxyDown = row(CONNECTED, null, PROXY_404, SET_UP, { proxyWorked: true });
  assert.deepEqual(
    [proxyDown.line, proxyDown.button, proxyDown.saysProxy],
    [
      "No Agent Vault proxy answers at 192.0.2.10:17323",
      { label: "Try Again", does: { kind: "test" }, disabled: false },
      true,
    ],
  );
  assert.deepEqual(row(CONNECTED, null, login, SET_UP, { proxyWorked: true }).saysProxy, false);
  // One that never gave a list is: its row opens the address.
  const wrong = row(failedCatalog({ kind: "unreachable", status: null }, "raw"), null, login, SET_UP);
  assert.deepEqual(
    [wrong.line, wrong.button.does],
    ["No Infisical answers at app.infisical.com", { kind: "change", field: "infisicalUrl" }],
  );
});

/** The proxy's CA as fetched, its last check failed. */
const CA: ProxyCaStatus = {
  mode: "fetched",
  path: "/data/proxy-ca.pem",
  fingerprint: "SHA256:00",
  validTo: "2126-01-02T00:00:00.000Z",
  fetchedAt: RAN_AT,
  changed: null,
  error: "The proxy answered 404",
  plainHttp: false,
};

test("each kind of failure is one line with one button, and its reason stands once in the tab: the Proxy CA's row does not say again that the proxy does not answer", () => {
  const listed = (failure: CatalogFailure) => row(failedCatalog(failure, "raw"), null, null, SET_UP);
  const kinds: [string, StatusRowView, string, string][] = [
    [
      "a wrong address",
      listed({ kind: "unreachable", status: null }),
      "No Infisical answers at app.infisical.com",
      "Change Address",
    ],
    [
      "the proxy",
      row(CONNECTED, null, PROXY_404, SET_UP),
      "No Agent Vault proxy answers at 192.0.2.10:17323",
      "Change Address",
    ],
    [
      "Infisical is down",
      listed({ kind: "unavailable", status: 503 }),
      "Infisical doesn't answer right now (503)",
      "Try Again",
    ],
    [
      "the plugin is silent",
      row(undefined, "Request timed out", null, SET_UP),
      "The plugin didn't answer",
      "Try Again",
    ],
  ];
  for (const [kind, status, line, button] of kinds) {
    assert.deepEqual([status.title, status.line, status.button.label], ["Not connected", line, button], kind);
    assert.equal(status.saysProxy, kind === "the proxy", kind);
  }
  const valid = `Fetched from the proxy, valid until ${dayOf(CA.validTo)}`;
  assert.deepEqual(proxyCaLine(CA, false), { look: "The last check failed", text: valid });
  assert.deepEqual(proxyCaLine(CA, true), { look: null, text: valid });
  const missing: ProxyCaStatus = { ...CA, mode: "missing", path: null, fingerprint: null, validTo: null };
  const none = "Launches get no CA file until it is";
  assert.deepEqual(proxyCaLine(missing, false), { look: "Could not be fetched", text: none });
  assert.deepEqual(proxyCaLine(missing, true), { look: "Not fetched yet", text: none });
  // Read or not: a row that waits says so, and one that could not be read does not wait for ever.
  assert.deepEqual(proxyCaLine({ ...CA, error: null }, false), { look: null, text: valid });
  assert.deepEqual(proxyCaLine({ ...CA, mode: "configured" }, false), { text: "Launches get your own file" });
  assert.deepEqual(
    [proxyCaLine(undefined, false), proxyCaLine(null, false)],
    [{ text: "Loading…" }, { text: "Can't be read right now" }],
  );
});

test("the proxy's last check failed while the services are there: the status row asks for a look with the reason behind it, and the Proxy CA's row does not say it again", () => {
  const error = "The proxy is not reachable at http://192.0.2.10:17323 (ECONNREFUSED)";
  const asks = row(CONNECTED, null, null, SET_UP, { proxyError: error });
  assert.deepEqual(asks, {
    tone: "success",
    title: "Connected",
    busy: null,
    line: "The last check of the proxy failed",
    look: true,
    button: { label: "Test", does: { kind: "test" }, disabled: false },
    detail: error,
    saysProxy: true,
  });
  // The row has another thing to say first: then the Proxy CA's own row says this one.
  const typed = row(CONNECTED, null, null, SET_UP, { proxyError: error, unsaved: true });
  const down = row(failedCatalog({ kind: "unavailable", status: 503 }, "raw"), null, null, SET_UP, {
    proxyError: error,
  });
  assert.deepEqual([typed.look, typed.detail, typed.saysProxy], [false, null, false]);
  assert.deepEqual([down.look, down.detail, down.saysProxy], [false, "raw", false]);
  // A test that failed at the proxy says it in red, once.
  const red = row(CONNECTED, null, PROXY_404, SET_UP, { proxyError: error });
  assert.deepEqual([red.tone, red.look, red.detail, red.saysProxy], ["danger", false, "The proxy answered 404", true]);
});

test("a plugin that does not answer, and an address for Git that is not valid: one line, one button each", () => {
  const silent = row(undefined, "Request timed out", null, SET_UP);
  assert.deepEqual([silent.button.does, silent.detail], [{ kind: "read" }, "Request timed out"]);
  const git = row(CONNECTED, null, null, GIT_WRONG);
  assert.deepEqual(
    [git.line, git.button.label, git.button.does],
    ["ssh://git.example.com: Use https:// or http://", "Change Address", { kind: "change", field: "gitUrls" }],
  );
});

test("B112: a test's result holds only for the settings it ran with: once corrected settings are saved, the old failure is gone", () => {
  const before: Settings = {
    ...SET_UP,
    infisicalUrl: "https://infisical.example.com",
    proxyUrl: "https://192.0.2.10:1",
  };
  const ran: ConnectionTestResult = { ...PROXY_404, ranWith: testedSettings(before) };
  assert.equal(connectionState(CONNECTED, null, ran, before).pill, "Not working");
  assert.equal(row(CONNECTED, null, ran, before).title, "Not connected");
  assert.equal(testFailed(ran, before), true);
  // The proxy URL corrected and saved, the service list read: the old failure is gone, from the Overview and the row.
  const saved: Settings = { ...before, proxyUrl: "https://192.0.2.10:17323" };
  assert.equal(connectionState(CONNECTED, null, ran, saved).pill, "Active");
  assert.equal(testFailed(ran, saved), false);
  assert.deepEqual(row(CONNECTED, null, ran, saved), {
    tone: "success",
    title: "Connected",
    busy: null,
    line: "0 services in 0 bundles granted to this host",
    look: false,
    button: { label: "Test", does: { kind: "test" }, disabled: false },
    detail: null,
    saysProxy: false,
  });
  // A setting the test does not read leaves it standing; before the settings are read, no test holds.
  assert.equal(
    connectionState(CONNECTED, null, ran, { ...before, generalProxy: !before.generalProxy }).pill,
    "Not working",
  );
  assert.equal(connectionState(CONNECTED, null, ran, null).pill, "Active");
});

/** The service list as read before the client ID and secret were stored: it names what was missing then. */
const BEFORE_STORE: CatalogResult = {
  ...CONNECTED,
  fetchedAt: null,
  configProblems: ["Set the client ID and secret", "Set the proxy URL"],
};

test("the status names what the saved settings lack, not what the service list read before them says: with the client ID and secret stored only the proxy URL is left, and with that saved too it is set up", () => {
  const stored = connectionState(BEFORE_STORE, null, null, { ...SET_UP, proxyUrl: "" });
  assert.deepEqual([stored.pill, stored.hint, stored.steps], ["Not set up", "Set the proxy URL.", true]);
  const all = connectionState(BEFORE_STORE, null, null, SET_UP);
  assert.deepEqual([all.pill, all.steps], ["Checking", false]);
  // Known from the settings alone, before the list is read; and only while they are not read does the list's word hold.
  assert.deepEqual([connectionState(undefined, null, null, DEFAULT_SETTINGS).steps], [true]);
  assert.equal(connectionState(BEFORE_STORE, null, null, null).pill, "Not set up");
});

test("F20: the tab shows the form exactly while the connection test could only fail for what the settings lack; a failure to read the services or a wrong address for Git does not bring it back", () => {
  assert.equal(asksToConnect(DEFAULT_SETTINGS), true);
  for (const lacks of ["infisicalUrl", "projectId", "clientIdFile", "clientSecretFile", "proxyUrl"] as const)
    assert.equal(asksToConnect({ ...SET_UP, [lacks]: "" }), true, lacks);
  assert.equal(asksToConnect({ ...SET_UP, infisicalUrl: "http://infisical.example.com" }), true);
  assert.equal(asksToConnect(SET_UP), false);
  assert.equal(asksToConnect(GIT_WRONG), false);
  const unreadable = failedCatalog({ kind: "unavailable", status: 503 }, "Infisical refused GET /x (HTTP 503)");
  const state = connectionState(unreadable, null, null, SET_UP);
  assert.deepEqual([state.steps, state.complete], [false, true]);
  const noPlugin = connectionState(undefined, "Cannot reach the daemon", null, SET_UP);
  assert.deepEqual([noPlugin.steps, noPlugin.complete], [false, true]);
  for (const cat of [CONNECTED, undefined]) {
    const fine = connectionState(cat, null, null, SET_UP);
    assert.deepEqual([fine.steps], [false]);
  }
  for (const failed of [null, "Cannot reach the daemon"])
    assert.equal(connectionState(CONNECTED, failed, null, { ...SET_UP, projectId: "" }).complete, false, `${failed}`);
});

const ADDRESSES = {
  infisicalUrl: "https://infisical.example.com",
  projectId: "vault-project",
  proxyUrl: "http://192.0.2.10:17323",
};
const FILES = { clientIdFile: "/data/client-id", clientSecretFile: "/data/client-secret" };
const PASSED: ConnectionTestResult = {
  ok: true,
  field: null,
  cause: null,
  steps: [],
  ranAt: RAN_AT,
  ranWith: {},
};
const failedAt = (
  id: string,
  field: ConnectField | null,
  cause: ConnectionTestResult["cause"] = null,
): ConnectionTestResult => ({ ...PASSED, ok: false, field, cause, steps: [step(id, id, "failed")] });

test("a failed test is over once the services were read after it, as far as that read proves it: an outage, the project, the identity's services; never the client ID and secret, as the plugin reads with the login it holds, nor the proxy or a session", () => {
  const service = { name: "github", type: "http", bundles: ["dev"] } as unknown as CatalogResult["services"][number];
  const later: CatalogResult = { ...CONNECTED, services: [service], fetchedAt: "2026-12-21T10:01:00.000Z" };
  const titles = (cat: CatalogResult, last: ConnectionTestResult) => [
    row(cat, null, last, SET_UP).title,
    connectionState(cat, null, last, SET_UP).pill,
  ];
  const works = ["Connected", "Active"];
  const failed = ["Not connected", "Not working"];
  const over: [string, ConnectField | null][] = [
    ["run", null],
    ["login", "infisicalUrl"],
    ["login", null],
    ["catalog", "infisicalUrl"],
    ["catalog", "projectId"],
    ["catalog", null],
    ["services", "clientId"],
  ];
  for (const [id, field] of over) {
    const last = failedAt(id, field);
    assert.deepEqual(titles(later, last), works, `${id} ${field}`);
    // Read before the test, or the read after it failed too: the test stands.
    assert.deepEqual(titles({ ...later, fetchedAt: CONNECTED.fetchedAt }, last), failed, `${id} ${field}`);
    const failure: CatalogFailure = { kind: "unavailable", status: 503 };
    assert.deepEqual(titles({ ...later, error: "raw", failure }, last), failed, `${id} ${field}`);
  }
  const stands: [string, ConnectField | null][] = [
    ["settings", "projectId"],
    ["credentials", "clientSecret"],
    ["login", "clientSecret"],
    ["proxy", "proxyUrl"],
    ["session", null],
  ];
  for (const [id, field] of stands) assert.deepEqual(titles(later, failedAt(id, field)), failed, `${id} ${field}`);
  // Still no service in the newer list: the identity has none, as the test said.
  assert.deepEqual(titles({ ...later, services: [] }, failedAt("services", "clientId")), failed);
});

test("a test the plugin did not answer stands until the services are read after it, also where this device's clock is behind the daemon's", () => {
  const daemonTime = (ms: number) => new Date(Date.now() + 600_000 + ms).toISOString();
  const known: CatalogResult = { ...CONNECTED, fetchedAt: daemonTime(0) };
  const last = unanswered("Request timed out", testedSettings(SET_UP), known);
  const now = row(known, null, last, SET_UP);
  assert.deepEqual(
    [now.title, now.line, now.detail],
    ["Not connected", "The plugin didn't answer", "Request timed out"],
  );
  assert.equal(row({ ...known, fetchedAt: daemonTime(60_000) }, null, last, SET_UP).title, "Connected");
  // Where no list is known, or an older one, it is of now.
  for (const cat of [undefined, { ...CONNECTED, fetchedAt: null }, CONNECTED]) {
    const before = Date.now();
    const ranAt = Date.parse(unanswered(null, {}, cat).ranAt);
    const after = Date.now();
    assert.ok(before <= ranAt && ranAt <= after, `${before} <= ${ranAt} <= ${after}`);
  }
});

/** What `connect` runs, with each call noted in order. */
function daemon(result: ConnectionTestResult, { stores = true, writes = true } = {}) {
  const calls: string[] = [];
  const seen: { entered: EnteredConnection[]; written: object[] } = { entered: [], written: [] };
  const steps: ConnectSteps = {
    test: async (entered) => {
      calls.push("test");
      seen.entered.push(entered);
      return result;
    },
    passed: () => void calls.push("passed"),
    store: async () => {
      calls.push("store");
      if (!stores) throw new Error("The folder can't be written");
      return FILES;
    },
    write: async (files) => {
      calls.push("write");
      seen.written.push(files);
      return writes;
    },
    takeBack: async () => void calls.push("takeBack"),
  };
  return { calls, seen, steps };
}
const typedPair = () => ({ clientId: "typed-id", clientSecret: "typed-secret" });

test("Connect tests first, then stores the client ID and secret, then writes the settings; the typed pair is emptied once it is in its files", async () => {
  const { calls, seen, steps } = daemon(PASSED);
  const pair = typedPair();
  assert.deepEqual(await connect(ADDRESSES, pair, steps), { trouble: null, stored: FILES });
  assert.deepEqual(calls, ["test", "passed", "store", "write"]);
  assert.deepEqual(seen, { entered: [{ ...ADDRESSES, identity: typedPair() }], written: [FILES] });
  assert.deepEqual(pair, { clientId: "", clientSecret: "" });
  // Files the user manages, or stored before, are tested and kept: nothing is stored.
  const files = daemon(PASSED);
  assert.deepEqual(await connect(ADDRESSES, FILES, files.steps), { trouble: null, stored: FILES });
  assert.deepEqual(files.calls, ["test", "passed", "write"]);
});

test("Connect: while a step fails nothing is stored or written, and what was typed stays; each failure stands under the one field to blame, in one short line, and beside the button only when none is", async () => {
  /** The same said away from its field, where that names the value itself. */
  const named = (text: string, field: ConnectField | null) =>
    text.replace("this address", field === "proxyUrl" ? "192.0.2.10:17323" : "infisical.example.com");
  const cases: [string, ConnectField | null, string][] = [
    ["login", "infisicalUrl", "No Infisical answers at this address"],
    ["catalog", "infisicalUrl", "No Infisical answers at this address"],
    ["catalog", "projectId", "No Agent Vault project with this ID that the identity is a member of"],
    ["services", "clientId", "This identity has no services; grant it a bundle or a service in Infisical"],
    ["credentials", "clientId", "This is no client ID; paste it without spaces or line breaks"],
    ["credentials", "clientSecret", "This is no client secret; paste it without spaces or line breaks"],
    ["login", "clientSecret", "Infisical refused this ID and secret; repeated failures lock it for minutes"],
    ["proxy", "proxyUrl", "No Agent Vault proxy answers at this address"],
    ["session", null, "Only the test session failed; try again, else check what the identity is granted"],
    ["login", null, "Infisical asks to wait after too many requests"],
    ["run", null, "The plugin didn't answer"],
  ];
  for (const [id, field, text] of cases) {
    const { calls, steps } = daemon(failedAt(id, field));
    const pair = typedPair();
    const { trouble, stored } = await connect(ADDRESSES, pair, steps);
    assert.deepEqual(calls, ["test"], id);
    assert.deepEqual([pair, stored], [typedPair(), null]);
    assert.deepEqual(trouble, { at: "test", field, text, alone: named(text, field) });
    assert.ok(text.length <= 80, text);
    const last = connectRow(trouble, null);
    assert.deepEqual(last, {
      title: "Nothing is saved until every step works",
      line: field === null ? text : null,
      wrong: field === null,
      button: "Try Again",
      disabled: false,
    });
  }
  // The daemon's own check of the addresses, in the words the settings say them with.
  const wrong: [Partial<typeof ADDRESSES>, ConnectField, string, string?][] = [
    [
      { infisicalUrl: "infisical" },
      "infisicalUrl",
      "Enter a URL such as https://app.infisical.com",
      "Check the Infisical URL: Enter a URL such as https://app.infisical.com",
    ],
    [
      { infisicalUrl: "http://infisical.example.com" },
      "infisicalUrl",
      "Use https://; plain http only for localhost",
      "Check the Infisical URL: Use https://; plain http only for localhost",
    ],
    [
      { proxyUrl: "ftp://192.0.2.10" },
      "proxyUrl",
      "Use http:// or https://",
      "Check the proxy URL: Use http:// or https://",
    ],
    [{ projectId: "" }, "projectId", "Enter the project ID"],
  ];
  for (const [values, field, text, alone = text] of wrong) {
    const { trouble } = await connect(
      { ...ADDRESSES, ...values },
      typedPair(),
      daemon(failedAt("settings", field)).steps,
    );
    assert.deepEqual(trouble, { at: "test", field, text, alone });
  }
  // Files the daemon can't read are no value typed wrong.
  const { trouble } = await connect(ADDRESSES, FILES, daemon(failedAt("credentials", "clientSecret")).steps);
  assert.equal(trouble?.text, "The daemon can't read the files with the client ID and secret");
});

test("Connect: when only the settings can't be written the row says so, and another try needs nothing typed again: the stored files stand in", async () => {
  const { steps } = daemon(PASSED, { writes: false });
  const pair = typedPair();
  const first = await connect(ADDRESSES, pair, steps);
  assert.deepEqual(first.stored, FILES);
  assert.deepEqual(pair, { clientId: "", clientSecret: "" });
  assert.deepEqual(connectRow(first.trouble, null), {
    title: "Everything works, but it isn't saved yet",
    line: "The settings couldn't be written",
    wrong: true,
    button: "Try Again",
    disabled: false,
  });
  const again = daemon(PASSED);
  assert.deepEqual(await connect(ADDRESSES, first.stored!, again.steps), { trouble: null, stored: FILES });
  assert.deepEqual(again.calls, ["test", "passed", "write"]);
  // A pair the daemon could not put into files stays typed, and no setting is written.
  const full = daemon(PASSED, { stores: false });
  const kept = typedPair();
  const end = await connect(ADDRESSES, kept, full.steps);
  assert.deepEqual([full.calls, kept, end.stored], [["test", "passed", "store"], typedPair(), null]);
  const text = "The folder can't be written";
  assert.deepEqual(end.trouble, { at: "save", field: null, text, alone: text });
});

test("Connect tests the addresses as a save writes them, so no field is blamed for a blank pasted along with its value", async () => {
  const blank = fc.constantFrom("", " ", "\n", " \t");
  const pasted = (value: string, ...ends: string[]) =>
    fc.tuple(blank, fc.constantFrom("", ...ends), blank).map(([before, end, after]) => before + value + end + after);
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        infisicalUrl: pasted(ADDRESSES.infisicalUrl, "/"),
        projectId: pasted(ADDRESSES.projectId),
        proxyUrl: pasted(ADDRESSES.proxyUrl, "/"),
      }),
      async (typed) => {
        const { seen, steps } = daemon(PASSED);
        await connect(typed, typedPair(), steps);
        const { infisicalUrl, projectId, proxyUrl } = applyDraft(
          DEFAULT_SETTINGS,
          { ...toDraft(DEFAULT_SETTINGS), ...typed },
          ["infisicalUrl", "projectId", "proxyUrl"],
        );
        assert.deepEqual(seen.entered, [{ infisicalUrl, projectId, proxyUrl, identity: typedPair() }]);
        assert.deepEqual({ infisicalUrl, projectId, proxyUrl }, ADDRESSES);
      },
    ),
    propertyOptions({ seed: 20261223, numRuns: 200 }),
  );
});

test("a pair typed in place of files the user manages stays typed until the settings name the stored one: till then those files hold, what was stored is taken back, and another try needs nothing typed again", async () => {
  const locked = daemon(PASSED, { writes: false });
  const pair = typedPair();
  const first = await connect(ADDRESSES, pair, locked.steps, true);
  assert.deepEqual([locked.calls, pair], [["test", "passed", "store", "write", "takeBack"], typedPair()]);
  assert.deepEqual([first.trouble?.text, first.stored], ["The settings couldn't be written", null]);
  const again = daemon(PASSED);
  assert.deepEqual(await connect(ADDRESSES, pair, again.steps, true), { trouble: null, stored: FILES });
  assert.deepEqual([again.calls, pair], [["test", "passed", "store", "write"], { clientId: "", clientSecret: "" }]);
});

test("where the field alone does not say why, the test's cause does: a certificate this host does not trust, and more services than the plugin reads; neither is put right by another address", async () => {
  const cases: [string, ConnectField, ConnectionTestResult["cause"], string, string][] = [
    [
      "login",
      "infisicalUrl",
      "certificate",
      "This host doesn't trust the certificate at this address",
      "This host doesn't trust the certificate at infisical.example.com",
    ],
    [
      "proxy",
      "proxyUrl",
      "certificate",
      "This host doesn't trust the certificate at this address",
      "This host doesn't trust the certificate at 192.0.2.10:17323",
    ],
    [
      "catalog",
      "clientId",
      "many-services",
      "This identity has more than 1000 services; grant it fewer in Infisical",
      "This identity has more than 1000 services; grant it fewer in Infisical",
    ],
  ];
  const saved: Settings = { ...SET_UP, ...ADDRESSES };
  for (const [id, field, cause, text, alone] of cases) {
    const last = failedAt(id, field, cause);
    const { trouble } = await connect(ADDRESSES, typedPair(), daemon(last).steps);
    assert.deepEqual(trouble, { at: "test", field, text, alone });
    // Also where the address gave the list before: its certificate has run out since.
    for (const cat of [CONNECTED, failedCatalog({ kind: "unreachable", status: null }, "raw")]) {
      const status = row(cat, null, last, saved);
      assert.deepEqual([status.line, status.button.label, status.button.does], [alone, "Try Again", { kind: "test" }]);
    }
  }
});

test("a press that fails after its tab was left is told in a toast: what did not happen and why, in full sentences that name the value themselves", async () => {
  const told = async (row: (typeof CONNECT_ROWS)[keyof typeof CONNECT_ROWS], result: ConnectionTestResult, does = {}) =>
    awayText(row, (await connect(ADDRESSES, typedPair(), daemon(result, does).steps)).trouble!);
  assert.equal(
    await told(CONNECT_ROWS.connect, failedAt("login", "infisicalUrl")),
    "Agent Vault isn't connected. No Infisical answers at infisical.example.com.",
  );
  assert.equal(
    await told(CONNECT_ROWS.replace, failedAt("login", "clientSecret")),
    "The new client ID and secret aren't in use. Infisical refused this ID and secret; repeated failures lock it for minutes.",
  );
  assert.equal(
    await told(CONNECT_ROWS.instead, PASSED, { writes: false }),
    "The new client ID and secret aren't in use. The settings couldn't be written.",
  );
  // A message of the daemon that is a sentence already keeps its one full stop.
  const own = { at: "save", field: null, text: "It failed.", alone: "It failed." } as const;
  assert.equal(awayText(CONNECT_ROWS.connect, own), "Agent Vault isn't connected. It failed.");
});

test("Connect waits and names what is still empty; blanks count as empty", () => {
  const none = { clientId: false, clientSecret: false };
  const all = { clientId: true, clientSecret: true };
  const empty = { infisicalUrl: "https://app.infisical.com", projectId: " ", proxyUrl: "" };
  const lacks = connectLacks(empty, none);
  assert.equal(lacks, "Still missing: project ID, client ID, client secret and proxy URL");
  assert.deepEqual(connectRow(null, lacks), {
    title: "Tests everything once, then saves",
    line: lacks,
    wrong: false,
    button: "Connect",
    disabled: true,
  });
  assert.ok(connectLacks({ ...empty, infisicalUrl: "" }, none)!.length <= 80);
  assert.equal(connectLacks(ADDRESSES, { ...all, clientSecret: false }), "Still missing: client secret");
  assert.equal(connectLacks(ADDRESSES, all), null);
  assert.equal(connectRow(null, null).disabled, false);
  // A value emptied after a failed try is named too, and the button waits for it.
  const after = connectRow({ at: "test", field: "proxyUrl", text: "x", alone: "x" }, "Still missing: proxy URL");
  assert.deepEqual([after.button, after.disabled, after.line], ["Try Again", true, "Still missing: proxy URL"]);
});

test("a new client ID and secret say before the press what becomes of the stored ones, and after one that failed that nothing changed", () => {
  const said = (...of: [Parameters<typeof connectRow>[0], string | null]) => connectRow(...of, CONNECT_ROWS.replace);
  assert.deepEqual(said(null, null), {
    title: "Tests both once, then stores them",
    line: "Replaces the stored ones and revokes this host's sessions",
    wrong: false,
    button: "Store",
    disabled: false,
  });
  const lacks = connectLacks(ADDRESSES, { clientId: true, clientSecret: false });
  assert.deepEqual([said(null, lacks).line, said(null, lacks).disabled], ["Still missing: client secret", true]);
  // In place of the user's own files nothing stored is replaced.
  assert.equal(
    connectRow(null, null, CONNECT_ROWS.instead).line,
    "Takes the place of your files and revokes this host's sessions",
  );
  const failed = said({ at: "test", field: "clientSecret", text: "x", alone: "x" }, null);
  assert.deepEqual(
    [failed.title, failed.line, failed.button],
    ["Nothing is saved until every step works", null, "Try Again"],
  );
});

/** Where the daemon says the client ID and secret are; `storedAt` null while none are stored in the app. */
const storedIn = (storedAt: string | null): CredentialsStatus => ({
  ...FILES,
  dir: "/data",
  storedAt,
  inUse: storedAt !== null,
  setByHand: false,
  unused: false,
});

test("the client ID and secret are asked for only where they are typed: never while the settings name files of the user's own, nor over stored ones until new ones are typed", () => {
  const none: CredentialFiles = { clientIdFile: "", clientSecretFile: "" };
  const own: CredentialFiles = { clientIdFile: "/run/secrets/client-id", clientSecretFile: "/run/secrets/secret" };
  const cases: [CredentialFiles, CredentialsStatus | undefined, boolean, PairSource][] = [
    [none, storedIn(null), false, "typed"],
    [FILES, storedIn(RAN_AT), false, "stored"],
    [FILES, storedIn(RAN_AT), true, "typed"],
    // Stored, but the settings could not be written after that: nothing is typed again.
    [none, storedIn(RAN_AT), false, "stored"],
    // Deleted, while the settings still name them.
    [FILES, storedIn(null), false, "typed"],
    [own, storedIn(null), false, "files"],
    [own, storedIn(RAN_AT), true, "files"],
    [{ ...own, clientSecretFile: "" }, storedIn(null), false, "files"],
    // Before the daemon has answered, files the settings name are asked for by nobody.
    [FILES, undefined, false, "files"],
  ];
  for (const [paths, status, typing, source] of cases)
    assert.equal(pairSource(paths, status, typing), source, JSON.stringify([paths, status?.storedAt, typing]));
});

test("a new client ID and secret drop the last test's result, and that of a test still running, as it was for the ones before though no setting shows it", () => {
  const client = new QueryClient();
  const shown = () => client.getQueryData(CONNECTION_TEST_KEY);
  const failed: ConnectionTestResult = { ...PROXY_404, ranWith: testedSettings(SET_UP) };
  const first = testBegins(client);
  assert.equal(first(failed), true);
  assert.equal(shown(), failed);
  const before = testBegins(client);
  forgetTest(client);
  assert.equal(shown(), null);
  // The test that began with the ones before ends only now: it says nothing about the new ones.
  assert.equal(before(failed), false);
  assert.equal(shown(), null);
  const after = testBegins(client);
  const passed: ConnectionTestResult = { ...failed, ok: true, steps: [] };
  assert.equal(after(passed), true);
  assert.equal(shown(), passed);
  client.clear();
});

test("the services of the list Infisical gave: an answer of the plugin before Infisical's first one is no empty list", () => {
  const read = (cat: Partial<CatalogResult>) => listedServices({ state: "read", value: { ...CONNECTED, ...cat } });
  assert.deepEqual(read({}), { state: "read", value: [] });
  // An older list is kept while a newer read fails.
  assert.deepEqual(read({ error: "Infisical did not answer" }), { state: "read", value: [] });
  assert.deepEqual(read({ fetchedAt: null }), { state: "reading" });
  assert.deepEqual(read({ fetchedAt: null, error: "Infisical did not answer" }), { state: "failed" });
  // Not set up: nothing is read, now or later.
  assert.deepEqual(read({ fetchedAt: null, configProblems: ["Set the proxy URL"] }), { state: "failed" });
  assert.deepEqual(listedServices({ state: "reading" }), { state: "reading" });
  assert.deepEqual(listedServices({ state: "failed" }), { state: "failed" });
});

test("the Behavior row asks for the proxy's address for SSH only when an SSH service is granted and connect has no address", () => {
  const tls: Settings = { ...DEFAULT_SETTINGS, proxyUrl: "https://vault.example.com:17324" };
  const asked = { look: "SSH services need the proxy's address for SSH" };
  assert.deepEqual(behaviorLine(tls, [{ type: "http" }, { type: "ssh" }]), asked);
  const usual = { text: "Sessions of 24 hours, 0 Git addresses" };
  assert.deepEqual(behaviorLine(tls, [{ type: "http" }]), usual);
  assert.deepEqual(behaviorLine({ ...tls, sshProxy: "192.0.2.10:17323" }, [{ type: "ssh" }]), usual);
  assert.deepEqual(behaviorLine({ ...tls, proxyUrl: "http://vault.example.com:17323" }, [{ type: "ssh" }]), usual);
});
