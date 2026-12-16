// Run by test/gh-annotations.test.ts through `node --test`: one passing and one failing test.
import { test } from "node:test";

test("passes", () => {});
test("fails, with a: comma and colon", () => {
  throw new Error("first line 100%\nsecond line");
});
