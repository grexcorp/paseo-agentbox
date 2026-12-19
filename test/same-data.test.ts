// The one structural compare of plain data in the plugin (`shared/same-data.ts`), in place of `isDeepStrictEqual` from
// `node:util`, which the shipped code does not import (LG3). The Connections map's cache compares its whole input with
// it (N11's `routesOnce`), the Switchboard part its pair rules, agent schedule rules and thread records. On plain data
// it must decide as `isDeepStrictEqual` does, and in linear time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { sameData } from "../shared/same-data";
import { linearOnLongList, type Sizes } from "./linear-cost";

const PAIRS: ReadonlyArray<readonly [unknown, unknown]> = [
  [null, null],
  [null, undefined],
  [true, false],
  [1, 1],
  [1, "1"],
  [0, false],
  ["a", "b"],
  [Number.NaN, Number.NaN],
  [0, -0],
  [[0], [-0]],
  [{ x: Number.NaN }, { x: Number.NaN }],
  // Arrays: by length and order.
  [[], []],
  [[], {}],
  [
    [1, 2],
    [1, 2],
  ],
  [
    [1, 2],
    [2, 1],
  ],
  [[1], [1, 2]],
  [[1, 2], [1]],
  [
    [1, [2, { a: 3 }]],
    [1, [2, { a: 4 }]],
  ],
  [{ length: 0 }, []],
  [{ 0: "x" }, ["x"]],
  // Maps: by size and keys, in any order.
  [new Map(), new Map()],
  [new Map([["a", 1]]), new Map([["a", 1]])],
  [
    new Map([
      ["a", 1],
      ["b", 2],
    ]),
    new Map([
      ["b", 2],
      ["a", 1],
    ]),
  ],
  [
    new Map([["a", 1]]),
    new Map([
      ["a", 1],
      ["b", 2],
    ]),
  ],
  [new Map([["a", 1]]), new Map([["b", 1]])],
  [new Map([["a", undefined]]), new Map([["b", undefined]])],
  [new Map([["a", { rect: { x: 1 } }]]), new Map([["a", { rect: { x: 1 } }]])],
  [new Map([["a", { rect: { x: 1 } }]]), new Map([["a", { rect: { x: 2 } }]])],
  [new Map([[1, "a"]]), new Map([["1", "a"]])],
  [new Map(), {}],
  [new Map(), []],
  // Objects: by all own keys, in any order.
  [{}, {}],
  [
    { a: 1, b: 2 },
    { b: 2, a: 1 },
  ],
  [{ a: 1 }, { a: 1, b: 2 }],
  [{ a: 1, b: 2 }, { a: 1 }],
  [{ a: undefined }, {}],
  [
    { a: undefined, b: 1 },
    { c: undefined, b: 1 },
  ],
  [{ a: null }, { a: undefined }],
  [{}, { a: undefined }],
  [{ a: undefined }, { a: undefined }],
  [{ a: { b: [true, null] } }, { a: { b: [true, null] } }],
  [{ a: { b: [true, null] } }, { a: { b: [true] } }],
  // Primitives and arrays the Switchboard part compares too.
  [true, true],
  [undefined, undefined],
  ["", ""],
  [
    [1, [2, { a: 3 }]],
    [1, [2, { a: 3 }]],
  ],
  [
    { edges: [{ from: "a", slot: null }], nodes: new Map([["a", { column: "accounts" }]]) },
    { edges: [{ from: "a", slot: null }], nodes: new Map([["a", { column: "accounts" }]]) },
  ],
  [
    { edges: [{ from: "a", slot: null }], nodes: new Map([["a", { column: "accounts" }]]) },
    { edges: [{ from: "a", slot: 0 }], nodes: new Map([["a", { column: "accounts" }]]) },
  ],
];

test("sameData: on plain data (arrays without holes, Maps with primitive keys, objects by their string keys) it decides as isDeepStrictEqual: arrays by length and order, Maps by size and keys, objects by all own keys, primitives by Object.is", () => {
  for (const pair of PAIRS) {
    const [a, b] = pair;
    const expected = isDeepStrictEqual(a, b);
    const what = `pair ${PAIRS.indexOf(pair)}`;
    assert.equal(sameData(a, b), expected, what);
    assert.equal(sameData(b, a), expected, `${what}, turned`);
    assert.equal(sameData(a, structuredClone(a)), true, `${what}, the first and its copy`);
  }
  assert.equal(sameData(Number.NaN, Number.NaN), true);
  assert.equal(sameData(0, -0), false);
  assert.equal(sameData(-0, -0), true);
});

test("sameData: any other object (a Set, a Date, an instance of a class, one without a prototype, a function) is the same only as itself", () => {
  class Box {
    constructor(readonly x: number) {}
  }
  const others: [string, () => object][] = [
    ["a Set", () => new Set([1])],
    ["a Date", () => new Date(0)],
    ["a Box", () => new Box(1)],
    ["no prototype", () => Object.assign(Object.create(null) as object, { a: 1 })],
    ["a function", () => () => 1],
  ];
  for (const [what, make] of others) {
    const one = make();
    assert.equal(sameData(one, one), true, what);
    assert.equal(sameData(one, make()), false, what);
    assert.equal(sameData({ a: one }, { a: make() }), false, what);
    assert.equal(sameData(one, {}), false, what);
    assert.equal(sameData({}, one), false, what);
  }
  // As isDeepStrictEqual: an object without a prototype differs from a plain one with the same keys.
  const bare = Object.assign(Object.create(null) as object, { a: 1 });
  assert.equal(sameData(bare, { a: 1 }), false);
  assert.equal(sameData({ a: 1 }, bare), false);
  assert.equal(isDeepStrictEqual(bare, { a: 1 }), false);
});

test("sameData: a key set to undefined differs from a missing key", () => {
  assert.equal(sameData({ done: undefined, replies: 1 }, { replies: 1 }), false);
  assert.equal(sameData({ replies: 1 }, { done: undefined, replies: 1 }), false);
});

test("sameData: a Map is compared by its entries, not by itself", () => {
  const map = new Map([["a", 1]]);
  assert.equal(sameData(map, map), true);
  assert.equal(sameData(map, new Map([["a", 1]])), true);
  assert.equal(sameData({ rules: map }, { rules: new Map([["a", 1]]) }), true);
  assert.equal(sameData(map, new Map([["a", 2]])), false);
});

/**
 * Lines and placed nodes as many, compared as two equal copies: up to twice a map's at the schema's limits (1000
 * projects with 50 services each are about 51,000 of each). With its Maps compared entry against entry, 10,000 took
 * 4.8 s: so the sizes start at 1000, where such a walk is still quick, and it fails at 10,000 rather than running for
 * minutes at 100,000.
 */
const SIZES: Sizes = { at: [1000, 10_000, 100_000], ceilingMs: 2_000 };

/*
 * Input shapes of the sameData cost test (docs/classes/more-than-linear-work.md). Every list grows: the list and the
 * Map together, as a walk over one per entry of the other is slow only when both are long. The hit is at the end: the
 * two data are equal, so every entry is compared and every key of one Map is looked up in the other. Shared keys: the
 * edges share their kind and one of three slots. Duplicates do not apply: a Map holds each key once, and a list is
 * compared by position, with no lookup. Chains do not apply: no entry refers to another.
 */
test("sameData: its work is linear in the size of the data: two equal lists and Maps of 100,000 entries each, twice a map's at the schema's limits", () => {
  const data = (n: number) => {
    const edges = Array.from({ length: n }, (_, i) => ({
      from: `a${i}`,
      to: `p${i}`,
      kind: "account",
      slot: i % 3,
      strong: false,
    }));
    const nodes = new Map(
      Array.from({ length: n }, (_, i): [string, unknown] => [
        `p${i}`,
        { column: "projects", rect: { x: 0, y: i, width: 200, height: 32 } },
      ]),
    );
    return [{ edges, nodes, ratio: 2 }, structuredClone({ edges, nodes, ratio: 2 })] as const;
  };
  linearOnLongList("sameData", "entries in each list", SIZES, data, ([a, b]) => assert.ok(sameData(a, b)));
});
