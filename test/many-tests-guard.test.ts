// scripts/many-tests-guard.mjs: when a run of many test files is refused for too little memory, with the memory and
// the environment passed in, so it runs the same on any machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { refusal } from "../scripts/many-tests-guard.mjs";

const GB = 2 ** 30;

test("below 8 GB of available memory a run of many test files is refused, from 8 GB on it starts", () => {
  assert.equal(refusal(8 * GB, {}), null);
  const why = refusal(8 * GB - 1, {});
  assert.match(why ?? "", /need 8\.0 GB of available memory, there are 7\.9 GB/);
  assert.match(why ?? "", /run only the test file you changed .* leave the rest to CI/);
});

test("in CI, or with the switch set to 1, the run starts with any memory", () => {
  assert.equal(refusal(GB, { CI: "true" }), null);
  assert.equal(refusal(GB, { TESTS_DESPITE_LOW_MEMORY: "1" }), null);
  assert.notEqual(refusal(GB, { TESTS_DESPITE_LOW_MEMORY: "0" }), null);
});
