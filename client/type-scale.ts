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
