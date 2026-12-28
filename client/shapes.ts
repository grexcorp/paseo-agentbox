import type { Grow } from "./words";

/*
 * The shapes every tab shares, so one thing looks one way in every tab: pure numbers, which the layout tests read
 * without React. A size that holds text is written for scale 1 and drawn at the Interface size (`px` of the type
 * scale, `client/type-scale.ts`); paddings, gaps, hairlines and card radii stay.
 */

/**
 * The five gaps of a page (CONTRIBUTING.md, "UI design"): `xs` within one block of text; `s` between an icon and its
 * word and between two buttons; `m` between a mark and its text and between a section's head and its card; `l` inside a
 * card and its rows; `xl` between two sections and above the first. A screen takes its gaps from here (L26), so a page
 * has these five and no others.
 */
export const SPACE = { xs: 4, s: 8, m: 12, l: 16, xl: 24 } as const;

/** The radius of every rectangular card and notice. */
export const CARD_RADIUS = 8;

/** The padding of a row in a card at each side, and the inset of a More panel under it (`Facts`): every tab's lists. */
export const ROW_PADDING = 16;

/** Where something stands from left to right, as it is drawn. */
export interface Placed {
  readonly left: number;
  readonly width: number;
}

/**
 * What a row of Paseo lacks of that padding inside `box`, by where the `mark` at its end stands, which is `size` wide
 * (`client/paseo-rows.tsx`): in a dialog that still grows both are drawn smaller. Null while it is not laid out.
 */
export function missingPadding(box: Placed, mark: Placed, size: number): number | null {
  if (mark.width === 0) return null;
  // A row that breaks into lines has its end at the left.
  const room = Math.min(mark.left - box.left, box.left + box.width - (mark.left + mark.width)) * (size / mark.width);
  return Math.max(0, Math.round(ROW_PADDING - room));
}

/**
 * The radii of the small shapes, each by its name, so no card, tile or notice takes a radius by hand: a state dot (8
 * px), an account's mark (18 px at scale 1) and a radio's ring (16 px at scale 1), each drawn at `px` of its radius as
 * it grows with the text, the radio's dot, a meter's track (6 px high), a service chip, a text field of a dialog.
 */
export const SMALL_RADIUS = { dot: 4, mark: 9, radio: 8, radioDot: 4, meter: 3, chip: 6, field: 8 } as const;

/**
 * The radius of the track pills stand on (`Segments`): half of one line of it at scale 1, drawn at `px`. So it is round
 * around one line, and one that breaks into several keeps those corners, where 9999 would cut into its pills.
 */
export const PILL_TRACK = 16;

/** The width of a More panel's label column at scale 1, where the panel's card has no columns of its own to line up with. */
export const MORE_LABEL = 150;

/** That width at an Interface size: it grows with the labels it holds. */
export function moreLabel(s: Grow): number {
  return s.px(MORE_LABEL);
}

/** The least height of a line of a More panel. */
export const MORE_LINE = 44;

/**
 * The two sizes of a button (`Button` in `client/visuals.tsx`), as Paseo's own `Button` has them: `normal` in a dialog
 * and a form, `small` in the row of a list and in what a row opens.
 */
export type ButtonSize = "normal" | "small";

/** A button's inner shape at each size: its padding at either side, the gap before its icon, the icon's size. */
export const BUTTON: Readonly<Record<ButtonSize, { padding: number; gap: number; icon: number }>> = {
  normal: { padding: 14, gap: SPACE.xs, icon: 13 },
  small: { padding: SPACE.m, gap: SPACE.xs, icon: 12 },
};

/**
 * How Paseo sizes its controls (`controlSizingForLayout` in Paseo's `control-sizing.ts`, 0.21.6): touch-sized in the
 * compact layout (a window narrower than Paseo's `md` breakpoint, 600) or where touch is the device's primary input,
 * pointer-sized otherwise.
 */
export type ControlSizing = "touch" | "pointer";

/** Paseo's `md` breakpoint: a window narrower than this has Paseo's compact layout. */
export const COMPACT_MAX = 600;

export function controlSizing(windowWidth: number, touchPrimary: boolean): ControlSizing {
  return windowWidth < COMPACT_MAX || touchPrimary ? "touch" : "pointer";
}

/**
 * The least height of a button at each size, the height of Paseo's own (`CONTROL_HEIGHTS` in Paseo's
 * `control-geometry.ts`, 0.21.6): `normal` as its `SettingsAction` (size `md`), 44 touch-sized and 32 pointer-sized;
 * `small` as its size `sm`, 32 and 28. A least height, as Paseo's, so a label at a large Interface size still fits.
 */
export const BUTTON_HEIGHT: Readonly<Record<ButtonSize, Readonly<Record<ControlSizing, number>>>> = {
  normal: { touch: 44, pointer: 32 },
  small: { touch: 32, pointer: 28 },
};

/**
 * The least height of what a press hits, also where what is drawn is lower (a small button, a section head's action):
 * 44 touch-sized (Apple's default control), 24 pointer-sized (WCAG 2.5.8).
 */
export const TARGET: Readonly<Record<ControlSizing, number>> = { touch: 44, pointer: 24 };

/**
 * A row of a list (`List` in `client/list.tsx`), as Paseo draws its own settings row (`createCardRowGeometry` in Paseo's
 * `control-geometry.ts`, 0.21.6): `SPACE.l` inside at every side and at least this high, so a row with one line of text
 * is 52 high pointer-sized and one with two is 67. Before the text stands its mark in a slot of `lead`, so the text of
 * every row starts at one edge; the text is at most `text` wide and keeps `apart` to the row's button; the chevron at
 * the row's end is `chevron` big and stands `chevronOut` further right, so its tip, not its box, ends at the edge; the
 * cross of a note under the row, as big, stands `crossOut` further right for the same reason.
 */
export const ROW = {
  minHeight: { touch: 58, pointer: 52 },
  lead: 16,
  text: 560,
  apart: { touch: SPACE.l, pointer: SPACE.xl },
  chevron: 14,
  chevronOut: 4,
  crossOut: 3,
} as const;

/**
 * The plugin's one switch (`Toggle` in `client/visuals.tsx`), as Paseo draws its own (`SWITCH_TOUCH`, `SWITCH_POINTER`
 * in Paseo's `control-geometry.ts`, 0.21.6): its track's width and height and its thumb's size, the thumb inset
 * evenly in the track.
 */
export const SWITCH: Readonly<Record<ControlSizing, { width: number; height: number; thumb: number }>> = {
  touch: { width: 44, height: 26, thumb: 22 },
  pointer: { width: 34, height: 20, thumb: 16 },
};

/** A figure's thin bars (`UseFigure` in `client/use-figure.tsx`): their height at scale 1, the gap between two, and the size of a part's colour before its word. */
export const BARS = { height: 32, gap: 2, sign: 8 } as const;

/** The gap between a More line's label and its value, and between the value and its action. */
export const MORE_GAP = 12;

/** The column of a More line that leads to another tab at scale 1: its chevron (›) at the line's right end, the row's text size (`px`). */
export const MORE_CHEVRON = 14;

/**
 * How far a More line's pressed fill reaches past its text at each side: the line's padding, which its margin takes
 * back, so the text stands where the panel's inset puts it.
 */
export const MORE_BLEED = 8;

/** A page narrower than this is a phone's: a row or More line with a pill puts the pill on a line of its own. */
export const PHONE_MAX = 600;

/** How high the names a dialog asks about stand before they scroll by themselves: its buttons stay in sight. */
export const DIALOG_NAMES = 220;

/**
 * A project's mark before its name (`ProjectMark` in `client/visuals.tsx`): Paseo's project icon at `size` (at scale 1,
 * drawn at `px` of it), at `head` in the head of the project's sheet, and the gap between it and the name. One constant, so the icon and every layout that makes
 * room for it agree.
 */
export const PROJECT_MARK = { size: 16, head: 28, gap: 8 } as const;

/**
 * An account's mark before its name (`AccountMark` and `AccountPiece` in `client/visuals.tsx`): its round mark at
 * `size` (at scale 1, drawn at `px` of it), and the gap between it and the name.
 */
export const ACCOUNT_MARK = { size: 18, gap: 6 } as const;
