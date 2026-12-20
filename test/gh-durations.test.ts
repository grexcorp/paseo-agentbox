// The reporter `npm run test:box-mode` runs beside `spec` (scripts/gh-durations.mjs): under GitHub Actions one notice
// annotation with the time of each test file and of each of its top-level tests, so the checks API shows where a
// slow run spends its time where the job log cannot be read; elsewhere it writes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

/** Fixtures under `node --test` with only this reporter, as their own run (not a child of this test run). */
function run(env: NodeJS.ProcessEnv): string {
  const args = [
    "--test",
    "--test-reporter=./scripts/gh-durations.mjs",
    "--test-reporter-destination=stdout",
    "test/fixtures/annotations-fail.mjs",
    "test/fixtures/durations-slow.mjs",
  ];
  return spawnSync(process.execPath, args, { encoding: "utf8", env }).stdout;
}

/** This process's environment without GitHub Actions and without the test runner's mark for its child processes. */
function plainEnv(): NodeJS.ProcessEnv {
  const { GITHUB_ACTIONS: _actions, NODE_TEST_CONTEXT: _context, ...env } = process.env;
  return env;
}

test("under GitHub Actions one notice names each file's time, slowest first, and under it each top-level test's, the first with the file's before hook", () => {
  const out = run({ ...plainEnv(), GITHUB_ACTIONS: "true" });
  const match = /^::notice title=Test durations::(.*)\n$/.exec(out);
  assert.ok(match?.[1], out);
  const lines = match[1].split("%0A");
  assert.deepEqual(
    lines.map((line) => line.replace(/\d+\.\d s/, "N s")),
    [
      "N s test/fixtures/durations-slow.mjs",
      "  N s waits after a slow before",
      "  N s waits too",
      "N s test/fixtures/annotations-fail.mjs",
      "  N s passes",
      "  N s fails, with a: comma and colon",
      "  N s parent",
    ],
  );
  const seconds = (index: number) => Number(lines[index]?.trim().split(" ")[0]);
  // The before hook waits 0.4 s, the two tests 0.1 s each.
  assert.ok(seconds(1) >= 0.5, lines[1]);
  assert.ok(seconds(0) >= 0.6, lines[0]);
});

test("outside GitHub Actions the duration reporter writes nothing", () => {
  assert.equal(run(plainEnv()), "");
});
