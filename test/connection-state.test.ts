// The Agent Vault connection's one state (client/connection-state.ts): the page's status pill, the Overview's tile and
// the test's rows, from the service list and the last connection test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { QueryClient } from "@tanstack/react-query";
import {
  catalogTrouble,
  connectionState,
  credentialsReplaced,
  listedServices,
  storeView,
  testBegins,
  testView,
} from "../client/connection-state";
import { CONNECTION_TEST_KEY } from "../client/keys";
import { DEFAULT_SETTINGS, testedSettings, type Settings } from "../shared/settings";
import type { CatalogResult, ConnectionTestResult, TestStep } from "../shared/rpc";
import { propertyOptions } from "./property";

const RAN_AT = "2026-12-21T10:00:00.000Z";

const CONNECTED: CatalogResult = {
  services: [],
  fetchedAt: "2026-12-21T09:59:00.000Z",
  error: null,
  failure: null,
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
  field: null,
  ranAt: RAN_AT,
  ranWith: {},
  steps: [
    step("settings", "Required settings", "ok"),
    step("login", "Login to Infisical", "ok"),
    step("proxy", "Proxy", "failed", "The proxy answered 404"),
    step("session", "Test session", "skipped"),
  ],
};

test("after a test that failed at the proxy, the status pill is not Ready but the failure, naming the step, as the test's rows say", () => {
  const head = connectionState(CONNECTED, null, PROXY_404, SET_UP);
  assert.notEqual(head.pill, "Ready");
  assert.equal(head.tone, "danger");
  assert.equal(head.pill, "Test failed");
  assert.equal(head.hint, "Proxy: The proxy does not answer as an Agent Vault proxy. Check the proxy URL.");
  // The raw message stands once, behind Details under the failed step's row, not again under the pill.
  assert.equal(head.detail, null);
  const rows = testView(PROXY_404, SET_UP, false, false);
  assert.match(rows.hint, /^Failed at /);
  // Each step a pill of fixed words; the failed one a plain sentence with the raw message behind Details, a step not
  // checked with its reason (F18).
  assert.deepEqual(
    rows.steps.map((s) => [s.label, s.pill, s.hint, s.detail]),
    [
      ["Required settings", "OK", undefined, null],
      ["Login to Infisical", "OK", undefined, null],
      [
        "Proxy",
        "Failed",
        "The proxy does not answer as an Agent Vault proxy. Check the proxy URL.",
        "The proxy answered 404",
      ],
      ["Test session", "Not checked", "Not checked because the proxy failed first.", null],
    ],
  );
  for (const row of rows.steps) assert.doesNotMatch(row.label, /[✓✗–]|^- /);
  // A test that passed leaves the pill to the service list.
  assert.equal(connectionState(CONNECTED, null, { ...PROXY_404, ok: true, steps: [] }, SET_UP).pill, "Ready");
  assert.equal(connectionState(CONNECTED, null, null, SET_UP).pill, "Ready");
});

const anyStatus = fc.constantFrom<TestStep["status"]>("ok", "failed", "skipped");
const anyTest: fc.Arbitrary<ConnectionTestResult | null> = fc.option(
  fc.record({
    ok: fc.boolean(),
    ranAt: fc.constant(RAN_AT),
    field: fc.constant(null),
    ranWith: fc.constant({}),
    steps: fc.array(
      fc
        .tuple(fc.constantFrom("settings", "login", "proxy", "session", "run"), anyStatus, fc.option(fc.string()))
        .map(([id, status, detail]) => step(id, id.toUpperCase(), status, detail)),
      { maxLength: 5 },
    ),
  }),
);
const anyCatalog: fc.Arbitrary<CatalogResult | undefined> = fc.option(
  fc.record({
    services: fc.constant([]),
    fetchedAt: fc.option(fc.constant("2026-12-21T09:59:00.000Z")),
    error: fc.option(fc.constantFrom("Infisical did not answer")),
    failure: fc.option(fc.constant({ kind: "unreachable" as const, status: null })),
    configProblems: fc.array(fc.constantFrom("Set the Infisical URL"), { maxLength: 1 }),
    hostId: fc.constant("host-a"),
  }) as fc.Arbitrary<CatalogResult>,
  { nil: undefined },
);

/** The saved settings: complete, or with one or everything the connection needs missing or not valid. */
const anySettings = fc.constantFrom<Settings>(
  SET_UP,
  DEFAULT_SETTINGS,
  { ...SET_UP, proxyUrl: "" },
  { ...SET_UP, clientSecretFile: "" },
  { ...SET_UP, infisicalUrl: "http://infisical.example.com" },
);

test("one state of the Agent Vault connection: for any settings, service list and last test, the status pill never says Ready while the test's rows say Failed, and a failed test's pill says Test failed over the step that failed", () => {
  fc.assert(
    fc.property(
      anyCatalog,
      fc.option(fc.constant("Cannot reach the daemon")),
      anyTest,
      anySettings,
      (cat, failed, last, settings) => {
        const head = connectionState(cat, failed, last, settings);
        const rows = testView(last, settings, false, false);
        // Not set up exactly when a saved setting is missing or wrong, whatever the list says, as it was read before.
        if (failed === null) assert.equal(head.pill === "Not set up", settings !== SET_UP);
        assert.equal(head.steps, failed === null && settings !== SET_UP);
        const testFailed = rows.hint.startsWith("Failed at ");
        assert.equal(testFailed, last !== null && !last.ok);
        if (testFailed) {
          assert.notEqual(head.pill, "Ready");
          assert.notEqual(head.tone, "success");
          const at = last!.steps.find((s) => s.status === "failed");
          // The pill is one of the fixed words (F16) and the line under it names the step, unless the page could not ask
          // the plugin or the settings are not set up yet.
          if (at !== undefined && failed === null && cat !== undefined && settings === SET_UP) {
            assert.equal(head.pill, "Test failed");
            assert.ok(head.hint.startsWith(`${at.label}: `), head.hint);
          }
        }
      },
    ),
    propertyOptions({ seed: 20261221, numRuns: 300 }),
  );
});

/** The service list as read when Infisical failed: the raw message and its kind. */
const failedCatalog = (failure: NonNullable<CatalogResult["failure"]>, error: string): CatalogResult =>
  ({ ...CONNECTED, fetchedAt: null, error, failure }) as CatalogResult;

test("F19: a failed read of the service list says one plain sentence per kind of failure, the raw message only as the detail", () => {
  const cases: [NonNullable<CatalogResult["failure"]>, string, RegExp][] = [
    [
      { kind: "unavailable", status: 503 },
      "Infisical refused GET /api/v1/agent-vault/services (HTTP 503)",
      /^Infisical is not reachable \(503\)\./,
    ],
    [
      { kind: "denied", status: 401 },
      "Infisical refused GET /api/v1/agent-vault/services: bad token",
      /^Infisical refused the machine identity \(401\)\./,
    ],
    [
      { kind: "denied", status: 403 },
      "Infisical refused GET /api/v1/agent-vault/services: forbidden",
      /^Infisical refused the machine identity \(403\)\./,
    ],
    [
      { kind: "not-granted", status: 400 },
      "Infisical refused GET /api/v1/agent-vault/services: ServiceNotGranted",
      /^A service is no longer granted to this host's identity\./,
    ],
    [
      { kind: "unreachable", status: null },
      "Infisical is not reachable at http://192.0.2.10 (ECONNREFUSED)",
      /^Infisical cannot be reached or did not answer in time\./,
    ],
    [
      { kind: "refused", status: 404 },
      "Infisical refused GET /api/v1/agent-vault/services (HTTP 404)",
      /^Infisical refused the service list \(404\)\. Check the Agent Vault project ID\./,
    ],
    [
      { kind: "other", status: null },
      "Cannot read the client secret file",
      /^The service list could not be read\. Details says why\./,
    ],
  ];
  for (const [failure, raw, sentence] of cases) {
    const head = connectionState(failedCatalog(failure, raw), null, null, SET_UP);
    assert.equal(head.pill, "Error");
    assert.match(head.hint, sentence);
    assert.ok(!head.hint.includes("/api/"), head.hint);
    assert.equal(head.detail, raw);
    assert.equal(catalogTrouble(failure), head.hint);
    // Try Again is named only where a later read can work.
    if (["other", "denied", "refused", "not-granted"].includes(failure.kind))
      assert.doesNotMatch(head.hint, /Try Again/);
  }
});

test("B112: a test's result holds only for the settings it ran with: once corrected settings are saved, the pill no longer shows the old failure", () => {
  const before: Settings = {
    ...SET_UP,
    infisicalUrl: "https://infisical.example.com",
    proxyUrl: "https://192.0.2.10:1",
  };
  const ran: ConnectionTestResult = { ...PROXY_404, ranWith: testedSettings(before) };
  assert.equal(connectionState(CONNECTED, null, ran, before).pill, "Test failed");
  assert.equal(testView(ran, before, false, false).steps.length, 4);
  // The proxy URL corrected and saved, the service list read: the old failure is gone, from the pill and the rows.
  const saved: Settings = { ...before, proxyUrl: "https://192.0.2.10:17323" };
  assert.equal(connectionState(CONNECTED, null, ran, saved).pill, "Ready");
  assert.deepEqual(testView(ran, saved, false, false), {
    hint: "One login and a test session that is revoked right away",
    disabled: false,
    steps: [],
  });
  // A setting the test does not read leaves it standing; before the settings are read, no test holds.
  assert.equal(
    connectionState(CONNECTED, null, ran, { ...before, generalProxy: !before.generalProxy }).pill,
    "Test failed",
  );
  assert.equal(connectionState(CONNECTED, null, ran, null).pill, "Ready");
});

/** The service list as read before the client ID and secret were stored: it names what was missing then. */
const BEFORE_STORE: CatalogResult = {
  ...CONNECTED,
  fetchedAt: null,
  configProblems: ["Set the client ID and secret", "Set the proxy URL"],
};

test("the status names what the saved settings lack, not what the service list read before them says: with the client ID and secret stored only the proxy URL is left, and with that saved too it is set up", () => {
  const stored = connectionState(BEFORE_STORE, null, null, { ...SET_UP, proxyUrl: "" });
  assert.deepEqual(
    [stored.pill, stored.hint, stored.steps],
    ["Not set up", "Set the proxy URL. The sections below go in order.", true],
  );
  const all = connectionState(BEFORE_STORE, null, null, SET_UP);
  assert.deepEqual([all.pill, all.steps], ["Checking", false]);
  // Known from the settings alone, before the list is read; and only while they are not read does the list's word hold.
  assert.deepEqual([connectionState(undefined, null, null, DEFAULT_SETTINGS).steps], [true]);
  assert.equal(connectionState(BEFORE_STORE, null, null, null).pill, "Not set up");
});

test("Store tests the connection only when nothing else it needs is missing; else it names what is missing, as that test could only fail", () => {
  const fresh: Settings = { ...SET_UP, clientIdFile: "", clientSecretFile: "" };
  assert.deepEqual(storeView(fresh, false), {
    label: "Store and test",
    hint: "Stores both values, then tests the connection",
    tests: true,
  });
  // As the audit met it: the steps go Infisical, Machine identity, Proxy, so the proxy URL is still missing at Store.
  assert.deepEqual(storeView({ ...fresh, proxyUrl: "" }, false), {
    label: "Store both values",
    hint: "The connection can be tested once the proxy URL is set too",
    tests: false,
  });
  assert.equal(
    storeView({ ...fresh, projectId: "", proxyUrl: "" }, false).hint,
    "The connection can be tested once the Agent Vault project ID and the proxy URL are set too",
  );
  assert.equal(
    storeView({ ...fresh, infisicalUrl: "http://infisical.example.com" }, false).hint,
    "The connection can be tested once the wrong settings are corrected too",
  );
  // Replacing says what goes; with the setup complete the test follows.
  assert.deepEqual(storeView(SET_UP, true), {
    label: "Store the new credentials",
    hint: "Replaces the stored ones and revokes this host's sessions, then tests the connection",
    tests: true,
  });
  assert.equal(
    storeView({ ...SET_UP, proxyUrl: "" }, true).hint,
    "Replaces the stored ones and revokes this host's sessions. The connection can be tested once the proxy URL is set too",
  );
});

test("F19, F20: the state says what the Agent Vault page opens: only the steps while not set up, the setup folded and Try Again when the services cannot be read", () => {
  const notSetUp = connectionState(CONNECTED, null, null, { ...SET_UP, projectId: "" });
  assert.deepEqual([notSetUp.steps, notSetUp.retry], [true, false]);
  assert.doesNotMatch(notSetUp.hint, /Projects/);
  const unreadable = connectionState(
    failedCatalog({ kind: "unavailable", status: 503 }, "Infisical refused GET /x (HTTP 503)"),
    null,
    null,
    SET_UP,
  );
  assert.deepEqual([unreadable.steps, unreadable.retry], [false, true]);
  const noPlugin = connectionState(undefined, "Cannot reach the daemon", null, SET_UP);
  assert.deepEqual([noPlugin.steps, noPlugin.retry], [false, true]);
  const connected = connectionState(CONNECTED, null, null, SET_UP);
  assert.deepEqual([connected.steps, connected.retry], [false, false]);
  const reading = connectionState(undefined, null, null, SET_UP);
  assert.deepEqual([reading.steps, reading.retry], [false, false]);
});

test("F20: Projects wait for the settings, not for the last request: a connection that lacks something is not complete, also while the plugin cannot be asked", () => {
  for (const failed of [null, "Cannot reach the daemon"]) {
    assert.equal(connectionState(CONNECTED, failed, null, { ...SET_UP, projectId: "" }).complete, false, `${failed}`);
    assert.equal(connectionState(CONNECTED, failed, null, SET_UP).complete, true, `${failed}`);
  }
});

test("Store and test whenever the test can pass: an address for Git that is not valid keeps the connection from being set up, but the test does not read it", () => {
  const git: Settings = { ...SET_UP, gitUrls: ["ssh://git.example.com"] };
  assert.equal(connectionState(CONNECTED, null, null, git).pill, "Not set up");
  assert.equal(storeView({ ...git, clientIdFile: "", clientSecretFile: "" }, false).tests, true);
  assert.equal(testView(null, git, false, false).disabled, false);
});

test("Test waits until the settings it reads are set, as it could only fail before, and names them itself, also while the row above says something else", () => {
  const waits = (settings: Settings) => {
    const { hint, disabled } = testView(null, settings, false, false);
    assert.equal(disabled, true);
    return hint;
  };
  assert.equal(waits({ ...SET_UP, proxyUrl: "" }), "Once the proxy URL is set");
  assert.equal(
    waits({ ...SET_UP, projectId: "", proxyUrl: "" }),
    "Once the Agent Vault project ID and the proxy URL are set",
  );
  assert.equal(waits({ ...SET_UP, proxyUrl: "ftp://192.0.2.10" }), "Once the wrong settings are corrected");
  assert.equal(testView(null, SET_UP, false, false).disabled, false);
  // Locked while it runs and while typed values are not saved, as it reads the saved ones.
  assert.equal(testView(null, SET_UP, true, false).disabled, true);
  assert.equal(testView(null, SET_UP, false, true).disabled, true);
});

test("a new client ID and secret drop the last test's result, and that of a test still running, as it was for the ones before though no setting shows it", () => {
  const client = new QueryClient();
  const shown = () => client.getQueryData(CONNECTION_TEST_KEY);
  const failed: ConnectionTestResult = { ...PROXY_404, ranWith: testedSettings(SET_UP) };
  const first = testBegins(client);
  assert.equal(first(failed), true);
  assert.equal(shown(), failed);
  const before = testBegins(client);
  credentialsReplaced(client);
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
