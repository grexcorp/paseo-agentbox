// scripts/test-parts.mjs: the parts CI's jobs `test-others-part` run side by side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chosenPart, partOf } from "../scripts/test-parts.mjs";

const SIZES: Record<string, number> = { a: 5, b: 90, c: 40, d: 5, e: 60, f: 1, g: 5 };
const files = Object.keys(SIZES);
const parts = (total: number) =>
  Array.from({ length: total }, (_, i) => partOf(files, i + 1, total, (file) => SIZES[file] ?? 0));

test("the parts of a test run hold every file exactly once, however many parts there are", () => {
  for (let total = 1; total <= files.length + 1; total++) assert.deepEqual(parts(total).flat().sort(), files);
});

test("the parts of a test run are about as large as each other", () => {
  const sizes = parts(2).map((part) => part.reduce((sum, file) => sum + (SIZES[file] ?? 0), 0));
  assert.deepEqual(sizes, [105, 101]);
});

test("a part is chosen by its index and the number of parts; one that is not there is none, never every file", () => {
  const own = ["test/harness.ts", "test/test-parts.test.ts"];
  assert.deepEqual([chosenPart(own, "--part=1/2"), chosenPart(own, "--part=2/2")].flat().sort(), own);
  for (const wrong of ["--part=3/2", "--part=0/2", "--part=1", "--part=", "--half=others", "--part=1/2/3"])
    assert.equal(chosenPart(own, wrong), null, wrong);
});
