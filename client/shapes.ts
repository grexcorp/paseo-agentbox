import type { Grow } from "./words";

/*
 * The shapes every tab shares, so one thing looks one way in every tab: pure numbers, which the layout tests read
 * without React. A size that holds text is written for scale 1 and drawn at the Interface size (`px` of the type
 * scale, `client/type-scale.ts`); paddings, gaps, hairlines and card radii stay.
 */

/** The radius of every rectangular card, tile, notice, stat tile and map card. */
export const CARD_RADIUS = 8;

/** The padding of a row in a card at each side, and the inset of a More panel under it (`Facts`): every tab's lists. */
export const ROW_PADDING = 16;

/** A row of a list in a card, in Boxes and in Connections alike: that padding at each side, 12 px above and below, at least 56 px high. */
export const LIST_ROW = { paddingX: ROW_PADDING, paddingY: 12, minHeight: 56 } as const;

/**
 * The radii of the small shapes, each by its name, so no card, tile or notice takes a radius by hand: a state dot (8
 * px), an account's mark (18 px at scale 1) and a radio's ring (16 px at scale 1), each drawn at `px` of its radius as
 * it grows with the text, the radio's dot, a meter's track (6 px high), a service chip, a text field of a dialog.
 */
export const SMALL_RADIUS = { dot: 4, mark: 9, radio: 8, radioDot: 4, meter: 3, chip: 6, field: 8 } as const;

/** The radius of a map node (`MAP.node`) at scale 1, half its least height, drawn at `px` of it as it grows with the text. */
export const MAP_NODE_RADIUS = 18;

/** The width of a More panel's label column at scale 1, where the panel's card has no columns of its own to line up with. */
export const MORE_LABEL = 150;

/** That width at an Interface size: it grows with the labels it holds. */
export function moreLabel(s: Grow): number {
  return s.px(MORE_LABEL);
}

/** The least height of a line of a More panel. */
export const MORE_LINE = 44;

/** A button's inner shape (`Button` in `client/visuals.tsx`): its padding at either side, the gap before its icon, the icon's size. */
export const BUTTON = { padding: 14, gap: 4, icon: 13 } as const;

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
 * The least height of every button of the plugin, the height of Paseo's `SettingsAction` (Paseo's `Button` at size
 * `md`: `CONTROL_HEIGHTS.md` in Paseo's `control-geometry.ts`, 0.21.6): 44 touch-sized, Apple's default control, 32
 * pointer-sized. A least height, as Paseo's, so a label at a large Interface size still fits.
 */
export const BUTTON_HEIGHT: Readonly<Record<ControlSizing, number>> = { touch: 44, pointer: 32 };

/**
 * The plugin's one switch (`Toggle` in `client/visuals.tsx`), as Paseo draws its own (`SWITCH_TOUCH`, `SWITCH_POINTER`
 * in Paseo's `control-geometry.ts`, 0.21.6): its track's width and height and its thumb's size, the thumb inset
 * evenly in the track.
 */
export const SWITCH: Readonly<Record<ControlSizing, { width: number; height: number; thumb: number }>> = {
  touch: { width: 44, height: 26, thumb: 22 },
  pointer: { width: 34, height: 20, thumb: 16 },
};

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

/**
 * A project's mark before its name (`ProjectMark` in `client/visuals.tsx`): Paseo's project icon at `size` (at scale 1,
 * drawn at `px` of it), and the gap between it and the name. One constant, so the icon and every layout that makes
 * room for it agree.
 */
export const PROJECT_MARK = { size: 16, gap: 8 } as const;

/**
 * An account's mark before its name (`AccountMark` and `AccountPiece` in `client/visuals.tsx`): its round mark at
 * `size` (at scale 1, drawn at `px` of it), and the gap between it and the name.
 */
export const ACCOUNT_MARK = { size: 18, gap: 6 } as const;

/** The room an account's mark takes before its name at an Interface size: the mark and the gap after it. */
export function accountMarkRoom(s: Grow): number {
  return s.px(ACCOUNT_MARK.size) + ACCOUNT_MARK.gap;
}
