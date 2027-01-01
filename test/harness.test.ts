import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "./harness";

/* The test helpers themselves. */

test("until resolves once the condition holds, and fails with what it waited for after the timeout", async () => {
  let calls = 0;
  await until(() => ++calls >= 3, "the third call");
  assert.equal(calls, 3);
  await until(async () => true, "an async condition");
  await assert.rejects(
    until(() => false, "something that never happens", { timeoutMs: 50 }),
    /waited 50 ms, still not true: something that never happens/,
  );
});
