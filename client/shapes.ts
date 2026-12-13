/*
 * The shapes every tab shares, so one thing looks one way in every tab: pure numbers, which the layout tests read
 * without React.
 */

/** The radius of every rectangular card, tile, notice, stat tile and map card; a project's own card keeps `PROJECT_CARD`'s. */
export const CARD_RADIUS = 8;

/**
 * The radii of the small shapes, each by its name, so no card, tile or notice takes a radius by hand: a state dot (8
 * px), an account's mark (18 px), a radio's ring (16 px) and its dot, a meter's track (6 px high), a service chip, a
 * text field of a dialog.
 */
export const SMALL_RADIUS = { dot: 4, mark: 9, radio: 8, radioDot: 4, meter: 3, chip: 6, field: 8 } as const;

/** The width of a More panel's label column, where the panel's card has no columns of its own to line up with. */
export const MORE_LABEL = 150;

/** The least height of a line of a More panel. */
export const MORE_LINE = 44;

/** A button's inner shape (`Button` in `client/visuals.tsx`): a quiet one's padding at either side, the gap before its icon, the icon's size. */
export const BUTTON = { quietPadding: 10, gap: 4, icon: 13 } as const;

/** The gap between a More line's label and its value, and between the value and its action. */
export const MORE_GAP = 12;

/** The column of a More line that leads to another tab: its chevron (›) at the line's right end, the row's text size. */
export const MORE_CHEVRON = 14;

/**
 * How far a More line's pressed fill reaches past its text at each side: the line's padding, which its margin takes
 * back, so the text stands where the panel's inset puts it.
 */
export const MORE_BLEED = 8;

/** A page narrower than this is a phone's: a row or More line with a pill puts the pill on a line of its own. */
export const PHONE_MAX = 600;

/**
 * A project's mark before its name (`ProjectMark` in `client/visuals.tsx`): Paseo's project icon at `size`, and the
 * gap between it and the name. One constant, so the icon and every layout that makes room for it agree.
 */
export const PROJECT_MARK = { size: 16, gap: 8 } as const;
