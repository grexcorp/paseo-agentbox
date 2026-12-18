import type { PluginFontSizes } from "@getpaseo/plugin";

/*
 * The plugin's type scale, in one place: every text size and line height in client/, and every pixel size that holds
 * text, follows Paseo's Interface size (Settings > Appearance), as Paseo's own text does. Pure, for the tests.
 */

/** Paseo's base text size at its default Interface size on the web, the size the plugin's numbers are written for. */
export const TYPE_BASE = 14;

/** The Interface sizes Paseo offers, as its base text size: 10 to 21 (its default is 14 on the web, 15 on a phone). */
export const UI_BASE = { min: 10, max: 21 } as const;

/** The plugin's text sizes and line heights at `TYPE_BASE`. */
const SIZES = {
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

/** The plugin's sizes at one Interface size. */
export interface TypeScale {
  /** Paseo's base text size over `TYPE_BASE`: 1 at Paseo's default on the web. */
  readonly factor: number;
  /** Small text (a hint, a label, a chip) and its line height. */
  readonly small: number;
  readonly smallLine: number;
  /** A row's quiet text, a step above small. */
  readonly smallPlus: number;
  /** A row's text and its line height. */
  readonly base: number;
  readonly baseLine: number;
  /** A tab's own title. */
  readonly title: number;
  readonly titleLine: number;
  /** A big number that leads a tile. */
  readonly number: number;
  readonly numberLine: number;
  /** A size written for `TYPE_BASE` (a pixel size that holds text, a text size of its own), at this Interface size. */
  readonly px: (n: number) => number;
}

/**
 * The sizes at Paseo's Interface size (`theme.fontSize`, which Paseo before 0.21 does not give): its base over
 * `TYPE_BASE`, kept within `UI_BASE`, and each size rounded as Paseo rounds its own (`Math.round(X * uiBase / 14)`).
 * Without sizes, or with a base that is no positive number, every size is the one at `TYPE_BASE`.
 */
export function typeScale(fontSize: PluginFontSizes | undefined): TypeScale {
  const given = fontSize?.base;
  const base =
    typeof given === "number" && Number.isFinite(given) && given > 0
      ? Math.min(Math.max(given, UI_BASE.min), UI_BASE.max)
      : TYPE_BASE;
  const px = (n: number) => Math.round((n * base) / TYPE_BASE);
  return {
    factor: base / TYPE_BASE,
    small: px(SIZES.small),
    smallLine: px(SIZES.smallLine),
    smallPlus: px(SIZES.smallPlus),
    base: px(SIZES.base),
    baseLine: px(SIZES.baseLine),
    title: px(SIZES.title),
    titleLine: px(SIZES.titleLine),
    number: px(SIZES.number),
    numberLine: px(SIZES.numberLine),
    px,
  };
}

/** The scale's text sizes a text names. */
export type TextSize = "small" | "smallPlus" | "base" | "title" | "number";

/** The scale's line heights a text names; `smallPlus` is a row's quiet line under its title (19 at scale 1). */
export type TextLine = "small" | "smallPlus" | "base" | "title" | "number";

const LINES: Readonly<Record<TextLine, (scale: TypeScale) => number>> = {
  small: (scale) => scale.smallLine,
  smallPlus: (scale) => scale.px(19),
  base: (scale) => scale.baseLine,
  title: (scale) => scale.titleLine,
  number: (scale) => scale.numberLine,
};

/**
 * The text size and line height a text names, at the type scale `scale`; without a line, no line height at all (the
 * text keeps the one its font gives). Pure, for the tests.
 */
export function textOf(
  size: TextSize,
  line: TextLine | undefined,
  scale: TypeScale,
): { fontSize: number; lineHeight?: number } {
  return line === undefined ? { fontSize: scale[size] } : { fontSize: scale[size], lineHeight: LINES[line](scale) };
}

/** The height of a one-line text field and of the round search field, at scale 1. */
const FIELD_HEIGHTS = { field: 36, search: 34 } as const;

/** A field's text size and height at the type scale `scale`: the base size, and its height grown with it. Pure, for the tests. */
export function fieldOf(kind: keyof typeof FIELD_HEIGHTS, scale: TypeScale): { height: number; fontSize: number } {
  return { height: scale.px(FIELD_HEIGHTS[kind]), fontSize: scale.base };
}

/**
 * A text field's style: the caller's `style`, then the block's own keys (`own`, its frame) and the field's text size and
 * height at the type scale `scale` over it, so a key of the caller never takes the place of one of the block's, not even
 * one set to undefined (which a style type lets through for a key it refuses). Pure, for the tests.
 */
export function fieldStyleOf<S extends object, O extends object>(style: S | undefined, own: O, scale: TypeScale) {
  return { ...style, ...own, ...fieldOf("field", scale) };
}
