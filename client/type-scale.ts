import type { PluginFontSizes } from "@getpaseo/plugin";
import { TARGET, type ControlSizing } from "./shapes";

/*
 * The plugin's type scale, in one place: every text size is one of Paseo's theme (`theme.fontSize`), and every line
 * height and pixel size that holds text follows Paseo's Interface size (Settings > Appearance), as Paseo's own text
 * does. Pure, for the tests.
 */

/** Paseo's base text size at its default Interface size on the web, the size the plugin's numbers are written for. */
export const TYPE_BASE = 14;

/** The Interface sizes Paseo offers, as its base text size: 10 to 21 (its default is 14 on the web, 15 on a phone). */
export const UI_BASE = { min: 10, max: 21 } as const;

/**
 * The sizes of Paseo's theme (`theme.fontSize`) the plugin draws its text in, at `TYPE_BASE`, as Paseo's own theme
 * gives them there: `sm` for small text, `base` for a row's text, `4xl` for a tab's title and a tile's number (Paseo's
 * own titles). No other text size stands in `client/` but `code` and `markLetter`.
 */
const PASEO_SIZES = { sm: 12, base: 14, "4xl": 26 } as const;

/**
 * Paseo's code size (`theme.fontSize.code`), for a command to copy: it follows Paseo's Code size (Settings >
 * Appearance) alone, not its Interface size: 12 by default, 9 to 22 (Paseo's `MIN_CODE_FONT_SIZE` and
 * `MAX_CODE_FONT_SIZE`). Its line height is Paseo's line height factor (1.5) of it.
 */
const CODE = { size: 12, min: 9, max: 22, line: 1.5 } as const;

/**
 * The plugin's own sizes, where Paseo hands plugins none: the line heights (Paseo's theme gives plugins none), and the
 * letter in an account's mark, sized to the mark (`ACCOUNT_MARK` in `client/shapes.ts`) as Paseo sizes a project
 * icon's letter to its icon. Each at `TYPE_BASE`, grown with the Interface size as Paseo grows its own.
 */
const OWN = { smallLine: 18, baseLine: 20, bigLine: 32, markLetter: 10 } as const;

/** The plugin's sizes at one Interface size. */
export interface TypeScale {
  /** Paseo's base text size over `TYPE_BASE`: 1 at Paseo's default on the web. */
  readonly factor: number;
  /** Small text (a hint, a label, a chip): Paseo's `sm`, and its line height. */
  readonly small: number;
  readonly smallLine: number;
  /** A row's text: Paseo's `base`, and its line height. */
  readonly base: number;
  readonly baseLine: number;
  /** A tab's own title: Paseo's `4xl`, as Paseo's own titles. */
  readonly title: number;
  readonly titleLine: number;
  /** A big number that leads a tile: Paseo's `4xl`. */
  readonly number: number;
  readonly numberLine: number;
  /** A command to copy: Paseo's `code`, which follows its Code size alone (`CODE`), and its line height. */
  readonly code: number;
  readonly codeLine: number;
  /** The letter in an account's mark, sized to the mark. */
  readonly markLetter: number;
  /** A size written for `TYPE_BASE` (a pixel size that holds text, a line height), at this Interface size. */
  readonly px: (n: number) => number;
}

/** A size of Paseo's theme as given, when it is a positive number, kept within `min` to `max`; else `fallback`. */
function given(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.max(value, min), max);
}

/**
 * The sizes at Paseo's Interface size (`theme.fontSize`, which Paseo before 0.21 does not give): each text size is
 * Paseo's own (`sm`, `base`, `4xl`, `code`); the base over `TYPE_BASE`, kept within `UI_BASE`, scales the rest, each
 * rounded as Paseo rounds its own (`Math.round(X * uiBase / 14)`). A size Paseo does not give, or gives as no positive
 * number, is Paseo's default at that base (the code's at any base, `CODE`); a size beyond Paseo's range is kept at its
 * end.
 */
export function typeScale(fontSize: PluginFontSizes | undefined): TypeScale {
  const read = fontSize?.base;
  const base =
    typeof read === "number" && Number.isFinite(read) && read > 0
      ? Math.min(Math.max(read, UI_BASE.min), UI_BASE.max)
      : TYPE_BASE;
  const px = (n: number) => Math.round((n * base) / TYPE_BASE);
  const at = (n: number, uiBase: number) => Math.round((n * uiBase) / TYPE_BASE);
  const paseo = (key: keyof typeof PASEO_SIZES) => {
    const size = PASEO_SIZES[key];
    return given(fontSize?.[key], px(size), at(size, UI_BASE.min), at(size, UI_BASE.max));
  };
  const code = given(fontSize?.code, CODE.size, CODE.min, CODE.max);
  const big = paseo("4xl");
  return {
    factor: base / TYPE_BASE,
    small: paseo("sm"),
    smallLine: px(OWN.smallLine),
    base: px(PASEO_SIZES.base),
    baseLine: px(OWN.baseLine),
    title: big,
    titleLine: px(OWN.bigLine),
    number: big,
    numberLine: px(OWN.bigLine),
    code,
    codeLine: Math.round(code * CODE.line),
    markLetter: px(OWN.markLetter),
    px,
  };
}

/** The scale's text sizes a text names; `code` also sets the code font (`textOf`). */
export type TextSize = "small" | "base" | "title" | "number" | "code";

/** The scale's line heights a text names. */
export type TextLine = "small" | "base" | "title" | "number" | "code";

const LINES: Readonly<Record<TextLine, (scale: TypeScale) => number>> = {
  small: (scale) => scale.smallLine,
  base: (scale) => scale.baseLine,
  title: (scale) => scale.titleLine,
  number: (scale) => scale.numberLine,
  code: (scale) => scale.codeLine,
};

/**
 * The weights of text, by the names of Paseo's theme (`fontWeight`, which Paseo hands plugins not): `medium` for a
 * tab's title (as Paseo's own titles), `semibold` for a row's name and a section's title, `bold` for a big number and a
 * mark's letter. The one place a weight
 * is written; a screen names one (`Words`' `weight`).
 */
export const WEIGHTS = { normal: "400", medium: "500", semibold: "600", bold: "700" } as const;
export type Weight = keyof typeof WEIGHTS;

/**
 * The font of code (a command to copy), as Paseo's own `fontFamily.mono`, which Paseo hands plugins not: its list of
 * fonts on the web; on a phone the system's monospaced font (Menlo on iOS, `monospace` on Android), since a list of
 * fonts is no font name there. Pure, for the tests.
 */
export function codeFont(os: string): string {
  if (os === "ios") return "Menlo";
  if (os === "web") return "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";
  return "monospace";
}

/**
 * The text size and line height a text names, at the type scale `scale`; without a line, no line height at all (the
 * text keeps the one its font gives); `code` in the code font of `os` (`codeFont`). Pure, for the tests.
 */
export function textOf(
  size: TextSize,
  line: TextLine | undefined,
  scale: TypeScale,
  os = "web",
): { fontSize: number; lineHeight?: number; fontFamily?: string } {
  const font = size === "code" ? { fontFamily: codeFont(os) } : {};
  return line === undefined
    ? { fontSize: scale[size], ...font }
    : { fontSize: scale[size], lineHeight: LINES[line](scale), ...font };
}

/** The height of a one-line text field and of the round search field, at scale 1. */
const FIELD_HEIGHTS = { field: 36, search: 34 } as const;

/**
 * A field's text size and height at the type scale `scale`: the base size, and its height grown with it, no lower than
 * what a finger or a pointer hits (`TARGET`). Pure, for the tests.
 */
export function fieldOf(
  kind: keyof typeof FIELD_HEIGHTS,
  scale: TypeScale,
  sizing: ControlSizing,
): { height: number; fontSize: number } {
  return { height: Math.max(scale.px(FIELD_HEIGHTS[kind]), TARGET[sizing]), fontSize: scale.base };
}

/**
 * A text field's style: the caller's `style`, then the block's own keys (`own`, its frame) and the field's text size and
 * height at the type scale `scale` and for `sizing` over it, so a key of the caller never takes the place of one of the
 * block's, not even one set to undefined (which a style type lets through for a key it refuses). Pure, for the tests.
 */
export function fieldStyleOf<S extends object, O extends object>(
  style: S | undefined,
  own: O,
  scale: TypeScale,
  sizing: ControlSizing,
) {
  return { ...style, ...own, ...fieldOf("field", scale, sizing) };
}
