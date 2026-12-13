/*
 * The shapes every tab shares, so one thing looks one way in every tab: pure numbers, which the layout tests read
 * without React.
 */

/** The radius of every rectangular card, tile, notice, stat tile and map card; a project's own card keeps `PROJECT_CARD`'s. */
export const CARD_RADIUS = 8;

/** The width of a More panel's label column, where the panel's card has no columns of its own to line up with. */
export const MORE_LABEL = 150;

/** The least height of a line of a More panel. */
export const MORE_LINE = 44;

/** A page narrower than this is a phone's: a row or More line with a pill puts the pill on a line of its own. */
export const PHONE_MAX = 600;
