import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./harness";

/*
 * The test helpers themselves, and the rule that tests wait for what they assert instead of
 * sleeping a fixed time (CONTRIBUTING.md, "Known classes": timing-dependent tests).
 */

test("until resolves once the condition holds, and fails with what it waited for after the timeout", async () => {
  let calls = 0;
  await until(() => ++calls >= 3, "the third call");
  assert.equal(calls, 3);
  await until(async () => true, "an async condition");
  await assert.rejects(until(() => false, "something that never happens", { timeoutMs: 50 }), /waited 50 ms, still not true: something that never happens/);
});

/**
 * Fixed sleeps (`settle(…)`, `wait(…)` or a `setTimeout` with a number of milliseconds as its last
 * argument) per test file, as many as there are today; lower a number when a sleep goes. The rule:
 * CONTRIBUTING.md, "Known classes", the row on tests that sleep a fixed time.
 */
const FIXED_SLEEPS: Readonly<Record<string, number>> = {
  "box-actions.test.ts": 8,
  "box-source.test.ts": 10,
  "claude.plugin.test.ts": 10,
  "connection-test.test.ts": 7,
  "credentials.test.ts": 11,
  "plugin.test.ts": 111,
  "proxy-ca.test.ts": 5,
  "session-model.ts": 9,
  "session.model.test.ts": 2,
  "stop.test.ts": 43,
};

const FIXED_SLEEP = /\b(?:settle|wait|sleep|delay)\(\s*(?:\d[\d_]*)?\s*\)|setTimeout\([^;\n]*?,\s*\d[\d_]*\s*\)/g;

test("a fixed sleep is counted whatever the timer runs, a measured one is not", () => {
  const count = (source: string) => source.match(FIXED_SLEEP)?.length ?? 0;
  // The numbers go in through `ms`, so this file holds no fixed sleep of its own.
  const ms = "1_000";
  assert.equal(count(`await new Promise((r) => setTimeout(() => r(), ${ms}));`), 1);
  assert.equal(count(`await new Promise((r) => setTimeout(r, ${ms})); await settle(${ms}); await wait(${ms});`), 3);
  assert.equal(count("await new Promise((r) => setTimeout(r, ms)); await waitAsLongAgain(Date.now() - started);"), 0);
});

test("no new fixed sleeps in the tests: they wait until what they assert holds", () => {
  const dir = import.meta.dirname;
  const found = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".ts"))
      .sort()
      .map((file) => [file, readFileSync(join(dir, file), "utf8").match(FIXED_SLEEP)?.length ?? 0] as const)
      .filter(([, count]) => count > 0),
  );
  assert.deepEqual(found, FIXED_SLEEPS, "fixed sleeps per test file; wait with until() instead, and lower a number when a sleep goes");
});
