// The Agent Vault connection's one state (client/connection-state.ts): the page's status pill, the Overview's tile and
// the test's rows, from the service list and the last connection test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { connectionState, testView } from "../client/connection-state";
import type { CatalogResult, ConnectionTestResult, TestStep } from "../shared/rpc";
import { propertyOptions } from "./property";

const RAN_AT = "2026-12-21T10:00:00.000Z";

const CONNECTED: CatalogResult = {
  services: [],
  fetchedAt: "2026-12-21T09:59:00.000Z",
  error: null,
  configProblems: [],
  hostId: "host-a",
};

const step = (id: string, label: string, status: TestStep["status"], detail: string | null = null): TestStep =>
  ({ id, label, status, detail }) as TestStep;

/** The test as the audit met it: every step up to the proxy passed, the proxy answered 404. */
const PROXY_404: ConnectionTestResult = {
  ok: false,
  ranAt: RAN_AT,
  steps: [
    step("settings", "Required settings", "ok"),
    step("login", "Login to Infisical", "ok"),
    step("proxy", "Proxy", "failed", "The proxy answered 404"),
    step("session", "Test session", "skipped"),
  ],
};

test("after a test that failed at the proxy, the status pill is not Ready but the failure, naming the step, as the test's rows say", () => {
  const head = connectionState(CONNECTED, null, PROXY_404);
  assert.notEqual(head.pill, "Ready");
  assert.equal(head.tone, "danger");
  assert.equal(head.pill, "Test failed");
  assert.match(head.hint, /^Proxy: /);
  assert.match(head.hint, /The proxy answered 404/);
  const rows = testView(PROXY_404, false, false);
  assert.match(rows.hint, /^Failed at /);
  assert.deepEqual(
    rows.steps.map((s) => [s.label, s.error]),
    [
      ["✓  Required settings", null],
      ["✓  Login to Infisical", null],
      ["✗  Proxy", "The proxy answered 404"],
      ["-  Test session", null],
    ],
  );
  // A test that passed leaves the pill to the service list.
  assert.equal(connectionState(CONNECTED, null, { ...PROXY_404, ok: true, steps: [] }).pill, "Ready");
  assert.equal(connectionState(CONNECTED, null, null).pill, "Ready");
});

const anyStatus = fc.constantFrom<TestStep["status"]>("ok", "failed", "skipped");
const anyTest: fc.Arbitrary<ConnectionTestResult | null> = fc.option(
  fc.record({
    ok: fc.boolean(),
    ranAt: fc.constant(RAN_AT),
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
    configProblems: fc.array(fc.constantFrom("Set the Infisical URL"), { maxLength: 1 }),
    hostId: fc.constant("host-a"),
  }) as fc.Arbitrary<CatalogResult>,
  { nil: undefined },
);

test("one state of the Agent Vault connection: for any service list and last test, the status pill never says Ready while the test's rows say Failed, and a failed test's pill says Test failed over the step that failed", () => {
  fc.assert(
    fc.property(anyCatalog, fc.option(fc.constant("Cannot reach the daemon")), anyTest, (cat, failed, last) => {
      const head = connectionState(cat, failed, last);
      const rows = testView(last, false, false);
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
