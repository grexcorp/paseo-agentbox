// Run by test/file-lines.test.ts through `node --test`: two passing tests, one with a subtest.
import { test } from "node:test";

test("passes", () => {});
test("parent", async (t) => {
  await t.test("child passes", () => {});
});
