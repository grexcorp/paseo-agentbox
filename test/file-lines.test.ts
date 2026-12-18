// The reporter of `npm run test:touched` (scripts/file-lines.mjs): one line per file, then only the failing tests with
// their message, and for a file that fails as a whole its exit and its output to stderr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("one line per file with its count, then each failing test with its file and message, and no parent failing only by its subtest; a file failing as a whole shows its exit and stderr", () => {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const { stdout } = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-reporter=./scripts/file-lines.mjs",
      "--test-reporter-destination=stdout",
      "test/fixtures/file-lines-pass.mjs",
      "test/fixtures/annotations-fail.mjs",
      "test/fixtures/file-lines-crash.mjs",
    ],
    { encoding: "utf8", env },
  );
  assert.equal(
    stdout,
    [
      "FAIL test/fixtures/annotations-fail.mjs (3 tests, 2 failed)",
      "FAIL test/fixtures/file-lines-crash.mjs (1 tests, 1 failed)",
      "pass test/fixtures/file-lines-pass.mjs (2 tests)",
      "",
      "✖ test/fixtures/annotations-fail.mjs: fails, with a: comma and colon",
      "  first line 100%",
      "  second line",
      "✖ test/fixtures/annotations-fail.mjs: child fails",
      "  child broke",
      "✖ test/fixtures/file-lines-crash.mjs: test/fixtures/file-lines-crash.mjs",
      "  test failed (exit code 3)",
      "  out of memory, say",
      "",
    ].join("\n"),
  );
});
