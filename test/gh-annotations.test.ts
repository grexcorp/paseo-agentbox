// The reporter `npm test` runs beside `spec` (scripts/gh-annotations.mjs): under GitHub Actions each failing test
// becomes an error annotation at its file; elsewhere it writes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

/** A fixture under `node --test` with only this reporter, as its own run (not a child of this test run). */
function run(env: NodeJS.ProcessEnv, fixture = "test/fixtures/annotations-fail.mjs"): string {
  const args = [
    "--test",
    "--test-reporter=./scripts/gh-annotations.mjs",
    "--test-reporter-destination=stdout",
    fixture,
  ];
  return spawnSync(process.execPath, args, { encoding: "utf8", env }).stdout;
}

/**
 * This process's environment without GitHub Actions, without the test runner's mark for its child processes and
 * without the stress job's round (this file runs in that job too).
 */
function plainEnv(): NodeJS.ProcessEnv {
  const { GITHUB_ACTIONS: _actions, NODE_TEST_CONTEXT: _context, SEED_SWEEP_ROUND: _round, ...env } = process.env;
  return env;
}

test("under GitHub Actions each failing test is one error annotation at its file, with the reserved characters escaped; a parent failing only by its subtest is none", () => {
  assert.equal(
    run({ ...plainEnv(), GITHUB_ACTIONS: "true" }),
    [
      "::error file=test/fixtures/annotations-fail.mjs,title=fails%2C with a%3A comma and colon::first line 100%25",
      "::error file=test/fixtures/annotations-fail.mjs,title=child fails::child broke",
      "",
    ].join("\n"),
  );
});

test("outside GitHub Actions the reporter writes nothing", () => {
  assert.equal(run(plainEnv()), "");
});

test("a red random test's annotation names fast-check's seed, the stress job's round and the first violation", () => {
  const where = "::error file=test/fixtures/annotations-property.mjs,";
  const fixture = "test/fixtures/annotations-property.mjs";
  // A long violation is cut to 200 characters in all, its last one an ellipsis.
  const start = "Property failed after 1 tests, seed -42, round 2: model: ";
  const long = start + "x".repeat(200 - start.length - 1) + "…";
  assert.equal(
    run({ ...plainEnv(), GITHUB_ACTIONS: "true", SEED_SWEEP_ROUND: "2" }, fixture),
    [
      `${where}title=property with violations::Property failed after 1 tests, seed -42, round 2: model: the first agent schedule answered 404`,
      `${where}title=property returning false::Property failed after 1 tests, seed -42, round 2: Property failed by returning false`,
      `${where}title=property with a long violation::${long}`,
      "",
    ].join("\n"),
  );
});

test("outside the stress job a red random test's annotation names no round", () => {
  assert.match(
    run({ ...plainEnv(), GITHUB_ACTIONS: "true" }, "test/fixtures/annotations-property.mjs"),
    /^::error [^\n]*title=property with violations::Property failed after 1 tests, seed -42: model: the first agent schedule answered 404\n/,
  );
});
