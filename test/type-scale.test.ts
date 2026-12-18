// The plugin's type scale (client/type-scale.ts): its text follows Paseo's Interface size (`theme.fontSize`), as
// Paseo's own text does (invariant L10).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginFontSizes } from "@getpaseo/plugin";
import { fieldOf, fieldStyleOf, textOf, typeScale, TYPE_BASE, UI_BASE, type TypeScale } from "../client/type-scale";

/** The sizes the plugin drew before it followed Paseo's Interface size: what scale 1 must give, exactly. */
const TODAY = {
  small: 12,
  smallLine: 18,
  smallPlus: 13,
  base: 14,
  baseLine: 20,
  title: 24,
  titleLine: 30,
  number: 28,
  numberLine: 32,
} as const;
type Named = keyof typeof TODAY;
const NAMES = Object.keys(TODAY) as Named[];

/** Paseo's sizes at an Interface size: each of its defaults scaled by `Math.round(X * uiBase / 14)`. */
function paseoSizes(uiBase: number): PluginFontSizes {
  const at = (x: number) => Math.round((x * uiBase) / 14);
  return {
    sm: at(12),
    base: at(14),
    lg: at(16),
    xl: at(18),
    "2xl": at(20),
    "3xl": at(22),
    "4xl": at(26),
    content: at(14),
    code: at(13),
  };
}

const named = (scale: TypeScale) => Object.fromEntries(NAMES.map((name) => [name, scale[name]]));

/** Every size the scale gives, the named ones and `px` of the plugin's pixel sizes, as they are at scale 1. */
function assertToday(scale: TypeScale, why: string) {
  assert.equal(scale.factor, 1, why);
  assert.deepEqual(named(scale), { ...TODAY }, why);
  for (let n = 0; n <= 400; n++) assert.equal(scale.px(n), n, `${why}: px(${n})`);
}

test("L10: without Paseo's sizes, or with sizes it cannot read, every size is today's", () => {
  const odd: [string, PluginFontSizes | undefined][] = [
    ["no sizes (Paseo before 0.21)", undefined],
    ["no base", {} as PluginFontSizes],
    ["NaN", { ...paseoSizes(14), base: Number.NaN }],
    ["negative", { ...paseoSizes(14), base: -15 }],
    ["zero", { ...paseoSizes(14), base: 0 }],
    ["infinite", { ...paseoSizes(14), base: Number.POSITIVE_INFINITY }],
    ["a string", { ...paseoSizes(14), base: "15" as unknown as number }],
    ["null", { ...paseoSizes(14), base: null as unknown as number }],
  ];
  for (const [why, sizes] of odd) assertToday(typeScale(sizes), why);
});

test("L10: at Paseo's default Interface size on the web (base 14) every size is today's", () => {
  assert.equal(TYPE_BASE, 14);
  assertToday(typeScale(paseoSizes(14)), "base 14");
});

test("L10: for every Interface size Paseo offers (base 10 to 21), every size is Paseo's own rounding of today's", () => {
  assert.deepEqual(UI_BASE, { min: 10, max: 21 });
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
    const sizes = paseoSizes(base);
    const scale = typeScale(sizes);
    assert.equal(scale.factor, base / 14, String(base));
    for (const name of NAMES) assert.equal(scale[name], Math.round((TODAY[name] * base) / 14), `${base} ${name}`);
    for (let n = 0; n <= 400; n++) assert.equal(scale.px(n), Math.round((n * base) / 14), `${base} px(${n})`);
    // The plugin's small and base text are exactly Paseo's own sm and base at that size.
    assert.deepEqual([scale.small, scale.base], [sizes.sm, sizes.base], String(base));
  }
  // A phone's default (base 15) is a step larger than the web's.
  assert.deepEqual(named(typeScale(paseoSizes(15))), {
    small: 13,
    smallLine: 19,
    smallPlus: 14,
    base: 15,
    baseLine: 21,
    title: 26,
    titleLine: 32,
    number: 30,
    numberLine: 34,
  });
});

test("L10: an Interface size outside Paseo's range clamps to its end", () => {
  const at = (base: number) => typeScale({ ...paseoSizes(14), base });
  for (const base of [9, 5, 0.5])
    assert.deepEqual([at(base).factor, named(at(base))], [10 / 14, named(at(10))], String(base));
  for (const base of [22, 40, 1e6])
    assert.deepEqual([at(base).factor, named(at(base))], [21 / 14, named(at(21))], String(base));
  // Only the base is read: Paseo's other sizes do not change the scale.
  assert.deepEqual(named(typeScale({ ...paseoSizes(21), base: 14 })), { ...TODAY });
});

test("L10: at every Interface size Paseo offers, a text's named size and line are the scale's, and a text without a line has no line height", () => {
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
    const scale = typeScale(paseoSizes(base));
    for (const size of ["small", "smallPlus", "base", "title", "number"] as const) {
      assert.deepEqual(textOf(size, undefined, scale), { fontSize: scale[size] }, `${base} ${size}`);
      assert.deepEqual(
        (["small", "base", "title", "number"] as const).map((line) => textOf(size, line, scale)),
        [
          { fontSize: scale[size], lineHeight: scale.smallLine },
          { fontSize: scale[size], lineHeight: scale.baseLine },
          { fontSize: scale[size], lineHeight: scale.titleLine },
          { fontSize: scale[size], lineHeight: scale.numberLine },
        ],
        `${base} ${size}`,
      );
      // A row's quiet line under its title: 19 at scale 1, grown as every size is.
      assert.deepEqual(textOf(size, "smallPlus", scale), { fontSize: scale[size], lineHeight: scale.px(19) });
    }
  }
  assert.deepEqual(textOf("smallPlus", "smallPlus", typeScale(undefined)), { fontSize: 13, lineHeight: 19 });
});

test("L10: at every Interface size Paseo offers, a text field's height and the search field's grow with its text, at the scale's base size", () => {
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
    const scale = typeScale(paseoSizes(base));
    const grown = (n: number) => Math.round((n * base) / TYPE_BASE);
    assert.deepEqual(fieldOf("field", scale), { height: grown(36), fontSize: scale.base }, String(base));
    assert.deepEqual(fieldOf("search", scale), { height: grown(34), fontSize: scale.base }, String(base));
  }
  assert.deepEqual(
    [fieldOf("field", typeScale(undefined)), fieldOf("search", typeScale(undefined))],
    [
      { height: 36, fontSize: 14 },
      { height: 34, fontSize: 14 },
    ],
  );
});

test("L10: a text field's style keeps the scale's text size and height and the block's border over its caller's style, also where that style sets them to undefined", () => {
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
    const scale = typeScale(paseoSizes(base));
    // Undefined is what the style type lets through for a key it refuses (`height?: never`).
    const style = { flex: 1, height: undefined, minHeight: undefined, fontSize: undefined, borderColor: undefined };
    assert.deepEqual(
      fieldStyleOf(style, { borderColor: "red" }, scale),
      { flex: 1, minHeight: undefined, borderColor: "red", ...fieldOf("field", scale) },
      String(base),
    );
  }
});
