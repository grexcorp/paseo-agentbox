// The one equality of plain JSON values in the Switchboard part (`server/switchboard/same-json.ts`), which takes the
// place of `isDeepStrictEqual` from `node:util` (LG3 keeps `util` out of the shipped code). It must decide as that did
// for the values the part compares (pair rules, agent schedule rules, thread records).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { sameJson } from "../server/switchboard/same-json";

const PAIRS: ReadonlyArray<readonly [unknown, unknown]> = [
  [null, null],
  [true, true],
  [true, false],
  [1, 1],
  [1, "1"],
  [0, false],
  [null, undefined],
  [undefined, undefined],
  ["", ""],
  ["a", "b"],
  [Number.NaN, Number.NaN],
  [0, -0],
  [[], []],
  [[], {}],
  [{}, {}],
  [[1, 2], [1, 2]],
  [[1, 2], [2, 1]],
  [[1], [1, 2]],
  [[1, [2, { a: 3 }]], [1, [2, { a: 3 }]]],
  [[1, [2, { a: 3 }]], [1, [2, { a: 4 }]]],
  [{ a: 1, b: 2 }, { b: 2, a: 1 }],
  [{ a: 1 }, { a: 1, b: 2 }],
  [{ a: 1, b: 2 }, { a: 1 }],
  [{ a: undefined }, {}],
  [{}, { a: undefined }],
  [{ a: undefined }, { a: undefined }],
  [{ a: undefined, b: 1 }, { c: undefined, b: 1 }],
  [{ a: null }, { a: undefined }],
  [{ a: { b: [true, null] } }, { a: { b: [true, null] } }],
  [{ a: { b: [true, null] } }, { a: { b: [true] } }],
  [{ length: 0 }, []],
  [{ 0: "x" }, ["x"]],
  [Object.assign(Object.create(null), { a: 1 }), { a: 1 }],
];

test("same-json: two plain JSON values are the same exactly when isDeepStrictEqual says so", () => {
  for (const [a, b] of PAIRS) {
    const expected = isDeepStrictEqual(a, b);
    assert.equal(sameJson(a, b), expected, `${JSON.stringify(a)} and ${JSON.stringify(b)}`);
    assert.equal(sameJson(b, a), expected, `${JSON.stringify(b)} and ${JSON.stringify(a)}`);
  }
});

test("same-json: a key set to undefined differs from a missing key", () => {
  assert.equal(sameJson({ done: undefined, replies: 1 }, { replies: 1 }), false);
  assert.equal(sameJson({ replies: 1 }, { done: undefined, replies: 1 }), false);
});

test("same-json: a value that is no plain JSON is the same only as itself", () => {
  const date = new Date(0);
  const map = new Map([["a", 1]]);
  const fn = () => 1;
  assert.equal(sameJson(date, date), true);
  assert.equal(sameJson(date, new Date(0)), false);
  assert.equal(sameJson(map, new Map([["a", 1]])), false);
  assert.equal(sameJson(fn, fn), true);
  assert.equal(sameJson({ a: new Date(0) }, { a: new Date(0) }), false);
  assert.equal(sameJson(new Date(0), {}), false);
  assert.equal(sameJson({}, new Date(0)), false);
});
