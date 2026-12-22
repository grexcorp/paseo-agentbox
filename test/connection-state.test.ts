// The Agent Vault connection's one state (client/connection-state.ts): the page's status pill, the Overview's tile and
// the test's rows, from the service list and the last connection test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { catalogTrouble, connectionState, testView } from "../client/connection-state";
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

const step = (id: string, label: string, status: TestStep["status"], detail: string | null = null): TestStep =>
  ({ id, label, status, detail }) as TestStep;

/** The test as the audit met it: every step up to the proxy passed, the proxy answered 404. */
const PROXY_404: ConnectionTestResult = {
  ok: false,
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
  const head = connectionState(CONNECTED, null, PROXY_404, DEFAULT_SETTINGS);
  assert.notEqual(head.pill, "Ready");
  assert.equal(head.tone, "danger");
  assert.equal(head.pill, "Test failed");
  assert.equal(head.hint, "Proxy: The proxy does not answer as an Agent Vault proxy. Check the proxy URL.");
  // The raw message stands once, behind Details under the failed step's row, not again under the pill.
  assert.equal(head.detail, null);
  const rows = testView(PROXY_404, DEFAULT_SETTINGS, false, false);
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
  assert.equal(connectionState(CONNECTED, null, { ...PROXY_404, ok: true, steps: [] }, DEFAULT_SETTINGS).pill, "Ready");
  assert.equal(connectionState(CONNECTED, null, null, DEFAULT_SETTINGS).pill, "Ready");
});

const anyStatus = fc.constantFrom<TestStep["status"]>("ok", "failed", "skipped");
const anyTest: fc.Arbitrary<ConnectionTestResult | null> = fc.option(
  fc.record({
    ok: fc.boolean(),
    ranAt: fc.constant(RAN_AT),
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

test("one state of the Agent Vault connection: for any service list and last test, the status pill never says Ready while the test's rows say Failed, and a failed test's pill says Test failed over the step that failed", () => {
  fc.assert(
    fc.property(anyCatalog, fc.option(fc.constant("Cannot reach the daemon")), anyTest, (cat, failed, last) => {
      const head = connectionState(cat, failed, last, DEFAULT_SETTINGS);
      const rows = testView(last, DEFAULT_SETTINGS, false, false);
      const testFailed = rows.hint.startsWith("Failed at ");
      assert.equal(testFailed, last !== null && !last.ok);
      if (testFailed) {
        assert.notEqual(head.pill, "Ready");
        assert.notEqual(head.tone, "success");
        const at = last!.steps.find((s) => s.status === "failed");
        // The pill is one of the fixed words (F16) and the line under it names the step, unless the page could not ask
        // the plugin or the settings are not set up yet.
        if (at !== undefined && failed === null && cat !== undefined && cat.configProblems.length === 0) {
          assert.equal(head.pill, "Test failed");
          assert.ok(head.hint.startsWith(`${at.label}: `), head.hint);
        }
      }
    }),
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
    const head = connectionState(failedCatalog(failure, raw), null, null, DEFAULT_SETTINGS);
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
    ...DEFAULT_SETTINGS,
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
    steps: [],
  });
  // A setting the test does not read leaves it standing; before the settings are read, no test holds.
  assert.equal(
    connectionState(CONNECTED, null, ran, { ...before, generalProxy: !before.generalProxy }).pill,
    "Test failed",
  );
  assert.equal(connectionState(CONNECTED, null, ran, null).pill, "Ready");
});

test("F19, F20: the state says what the Agent Vault page opens: only the steps while not set up, the setup folded and Try Again when the services cannot be read", () => {
  const notSetUp = connectionState(
    { ...CONNECTED, configProblems: ["Set the project ID"] },
    null,
    null,
    DEFAULT_SETTINGS,
  );
  assert.deepEqual([notSetUp.steps, notSetUp.retry], [true, false]);
  assert.doesNotMatch(notSetUp.hint, /Projects/);
  const unreadable = connectionState(
    failedCatalog({ kind: "unavailable", status: 503 }, "Infisical refused GET /x (HTTP 503)"),
    null,
    null,
    DEFAULT_SETTINGS,
  );
  assert.deepEqual([unreadable.steps, unreadable.retry], [false, true]);
  const noPlugin = connectionState(undefined, "Cannot reach the daemon", null, DEFAULT_SETTINGS);
  assert.deepEqual([noPlugin.steps, noPlugin.retry], [false, true]);
  const connected = connectionState(CONNECTED, null, null, DEFAULT_SETTINGS);
  assert.deepEqual([connected.steps, connected.retry], [false, false]);
  const reading = connectionState(undefined, null, null, DEFAULT_SETTINGS);
  assert.deepEqual([reading.steps, reading.retry], [false, false]);
});
