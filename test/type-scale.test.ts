// The plugin's type scale (client/type-scale.ts): its text is drawn in Paseo's own sizes (`theme.fontSize`) and follows
// Paseo's Interface size, as Paseo's own text does (invariant L10).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginFontSizes } from "@getpaseo/plugin";
import {
  codeFont,
  fieldOf,
  fieldStyleOf,
  textOf,
  typeScale,
  TYPE_BASE,
  UI_BASE,
  type TypeScale,
} from "../client/type-scale";

/**
 * Paseo's own sizes at its default Interface size on the web (`fontSize` in its app's theme, Paseo 0.21.6), and the
 * plugin's line heights and mark letter there: what scale 1 must give, exactly.
 */
const PASEO_DEFAULT = { sm: 12, base: 14, lg: 16, xl: 18, "2xl": 20, "3xl": 22, "4xl": 26, content: 15, code: 12 };
const AT_DEFAULT = {
  small: 12,
  smallLine: 18,
  base: 14,
  baseLine: 20,
  title: 26,
  titleLine: 32,
  number: 26,
  numberLine: 32,
  code: 12,
  codeLine: 18,
  markLetter: 10,
} as const;
type Named = keyof typeof AT_DEFAULT;
const NAMES = Object.keys(AT_DEFAULT) as Named[];

/** Which of Paseo's sizes each text size of the scale is. */
const FROM_PASEO = { small: "sm", base: "base", title: "4xl", number: "4xl", code: "code" } as const;
const OWN: readonly Named[] = ["smallLine", "baseLine", "titleLine", "numberLine", "markLetter"];

/**
 * Paseo's sizes at an Interface size: each of its defaults scaled by `Math.round(X * uiBase / 14)`, but the code's,
 * which follows Paseo's Code size alone (9 to 22, 12 by default).
 */
function paseoSizes(uiBase: number, code = PASEO_DEFAULT.code): PluginFontSizes {
  const at = (x: number) => Math.round((x * uiBase) / 14);
  return Object.fromEntries(
    Object.entries(PASEO_DEFAULT).map(([key, size]) => [key, key === "code" ? code : at(size)]),
  ) as unknown as PluginFontSizes;
}

const named = (scale: TypeScale) => Object.fromEntries(NAMES.map((name) => [name, scale[name]]));

/** Every size the scale gives, the named ones and `px` of the plugin's pixel sizes, as they are at scale 1. */
function assertDefault(scale: TypeScale, why: string) {
  assert.equal(scale.factor, 1, why);
  assert.deepEqual(named(scale), { ...AT_DEFAULT }, why);
  for (let n = 0; n <= 400; n++) assert.equal(scale.px(n), n, `${why}: px(${n})`);
}

test("L10: without Paseo's sizes, or with sizes it cannot read, every size is Paseo's default on the web", () => {
  const odd: [string, PluginFontSizes | undefined][] = [
    ["no sizes (Paseo before 0.21)", undefined],
    ["no sizes at all", {} as PluginFontSizes],
  ];
  for (const bad of [Number.NaN, -15, 0, Number.POSITIVE_INFINITY, "15", null])
    odd.push([
      `every size ${String(bad)}`,
      Object.fromEntries(Object.keys(PASEO_DEFAULT).map((key) => [key, bad])) as unknown as PluginFontSizes,
    ]);
  for (const [why, sizes] of odd) assertDefault(typeScale(sizes), why);
});

test("L10: at Paseo's default Interface size on the web (base 14) every text size is Paseo's own: sm, base, 4xl, code", () => {
  assert.equal(TYPE_BASE, 14);
  const sizes = paseoSizes(14);
  assertDefault(typeScale(sizes), "base 14");
  for (const [name, key] of Object.entries(FROM_PASEO)) assert.equal(AT_DEFAULT[name as Named], sizes[key], name);
});

test("L10: for every Interface size Paseo offers (base 10 to 21), every text size is Paseo's own and every other size Paseo's rounding of its default", () => {
  assert.deepEqual(UI_BASE, { min: 10, max: 21 });
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
    const sizes = paseoSizes(base);
    const scale = typeScale(sizes);
    assert.equal(scale.factor, base / 14, String(base));
    for (const [name, key] of Object.entries(FROM_PASEO))
      assert.equal(scale[name as Named], sizes[key], `${base} ${name}`);
    assert.equal(scale.codeLine, 18, String(base));
    for (const name of OWN) assert.equal(scale[name], Math.round((AT_DEFAULT[name] * base) / 14), `${base} ${name}`);
    for (let n = 0; n <= 400; n++) assert.equal(scale.px(n), Math.round((n * base) / 14), `${base} px(${n})`);
  }
  // A phone's default (base 15) is a step larger than the web's.
  assert.deepEqual(named(typeScale(paseoSizes(15))), {
    small: 13,
    smallLine: 19,
    base: 15,
    baseLine: 21,
    title: 28,
    titleLine: 34,
    number: 28,
    numberLine: 34,
    code: 12,
    codeLine: 18,
    markLetter: 11,
  });
});

test("L10: the scale reads each of Paseo's sizes: one it cannot read is its default at the base, the code's Paseo's default", () => {
  assert.equal(typeScale({ ...paseoSizes(14), "4xl": 28 }).title, 28);
  for (const bad of [Number.NaN, 0, -1, "12", null]) {
    const at18 = paseoSizes(18);
    const scale = typeScale({ ...at18, sm: bad as unknown as number, code: bad as unknown as number });
    // The code follows the Code size alone, so without one it is Paseo's default, not grown with the Interface size.
    assert.deepEqual([scale.small, scale.code, scale.codeLine, scale.base], [at18.sm, 12, 18, 18], String(bad));
  }
});

test("L10: code follows Paseo's Code size (9 to 22) apart from the Interface size, its line height grown with it, never below its size", () => {
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++)
    for (let code = 9; code <= 22; code++) {
      const scale = typeScale(paseoSizes(base, code));
      const text = textOf("code", "code", scale, "web");
      assert.deepEqual(
        text,
        { fontSize: code, lineHeight: Math.round(code * 1.5), fontFamily: codeFont("web") },
        `${base} ${code}`,
      );
      assert.ok(text.lineHeight! >= text.fontSize, `${base} ${code}`);
    }
  // A Code size beyond Paseo's range is kept at its end.
  assert.deepEqual(
    [0.5, 8, 23, 1e6].map((code) => typeScale(paseoSizes(14, code)).code),
    [9, 9, 22, 22],
  );
});

test("L10: an Interface size outside Paseo's range clamps to its end, and so does each of Paseo's sizes", () => {
  const at = (base: number) => typeScale(paseoSizes(base));
  for (const base of [9, 5, 0.5])
    assert.deepEqual([at(base).factor, named(at(base))], [10 / 14, named(at(10))], String(base));
  for (const base of [22, 40, 1e6])
    assert.deepEqual([at(base).factor, named(at(base))], [21 / 14, named(at(21))], String(base));
  // One size beyond what Paseo's range makes of it is kept at that end, at any base.
  const big = typeScale({ ...paseoSizes(14), sm: 1e6, "4xl": 1 });
  assert.deepEqual([big.small, big.title], [18, 19]);
});

test("L10: at every Interface size Paseo offers, a text's named size and line are the scale's, a text without a line has no line height, and code is in the code font", () => {
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
    const scale = typeScale(paseoSizes(base));
    for (const size of ["small", "base", "title", "number"] as const) {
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
    }
    for (const os of ["web", "ios", "android"])
      assert.deepEqual(
        textOf("code", "code", scale, os),
        { fontSize: scale.code, lineHeight: scale.codeLine, fontFamily: codeFont(os) },
        `${base} code ${os}`,
      );
  }
  // Paseo's own code font on the web; on a phone the system's monospaced font, never a list of fonts.
  assert.match(codeFont("web"), /^SFMono-Regular, .*monospace$/);
  assert.deepEqual([codeFont("ios"), codeFont("android")], ["Menlo", "monospace"]);
});

test("L10: at every Interface size Paseo offers, a text field's height and the search field's grow with its text, at the scale's base size, and are 44 or more where a finger presses them", () => {
  for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
    const scale = typeScale(paseoSizes(base));
    const grown = (n: number) => Math.round((n * base) / TYPE_BASE);
    for (const [kind, height] of [
      ["field", grown(36)],
      ["search", grown(34)],
    ] as const) {
      assert.deepEqual(fieldOf(kind, scale, "pointer"), { height, fontSize: scale.base }, `${kind} ${base}`);
      const touch = { height: Math.max(44, height), fontSize: scale.base };
      assert.deepEqual(fieldOf(kind, scale, "touch"), touch, `${kind} ${base} touch`);
    }
  }
  assert.deepEqual(
    [fieldOf("field", typeScale(undefined), "pointer"), fieldOf("search", typeScale(undefined), "pointer")],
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
    for (const sizing of ["pointer", "touch"] as const)
      assert.deepEqual(
        fieldStyleOf(style, { borderColor: "red" }, scale, sizing),
        { flex: 1, minHeight: undefined, borderColor: "red", ...fieldOf("field", scale, sizing) },
        `${base} ${sizing}`,
      );
  }
});
