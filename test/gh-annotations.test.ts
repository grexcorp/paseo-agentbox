// The reporter `npm test` runs beside `spec` (scripts/gh-annotations.mjs): under GitHub Actions each failing test
// becomes an error annotation at its file; elsewhere it writes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

/** The fixture under `node --test` with only this reporter, as its own run (not a child of this test run). */
function run(env: NodeJS.ProcessEnv): string {
  const args = [
    "--test",
    "--test-reporter=./scripts/gh-annotations.mjs",
    "--test-reporter-destination=stdout",
    "test/fixtures/annotations-fail.mjs",
  ];
  return spawnSync(process.execPath, args, { encoding: "utf8", env }).stdout;
}

/** This process's environment without GitHub Actions and without the test runner's mark for its child processes. */
function plainEnv(): NodeJS.ProcessEnv {
  const { GITHUB_ACTIONS: _actions, NODE_TEST_CONTEXT: _context, ...env } = process.env;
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
