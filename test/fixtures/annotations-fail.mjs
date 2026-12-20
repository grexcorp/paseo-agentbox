// Run through `node --test` by test/gh-annotations.test.ts, test/gh-durations.test.ts and test/file-lines.test.ts: a passing test, a failing one, and a failing subtest.
import { test } from "node:test";

test("passes", () => {});
test("fails, with a: comma and colon", () => {
  throw new Error("first line 100%\nsecond line");
});
test("parent", async (t) => {
  await t.test("child fails", () => {
    throw new Error("child broke");
  });
});
