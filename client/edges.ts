import type { PluginTheme } from "@getpaseo/plugin";
import { cardLineColor, openCardEdge, rowLineColor, type CardLines } from "./colors";
import { CARD_RADIUS, SMALL_RADIUS } from "./shapes";

/*
 * The edges of the plugin's cards, the one way a screen gives a card or a notice its
 * radius and its line (invariants L3 and L7): screens reach neither a radius nor a card line's
 * colour themselves (the import allowlist, L12). Pure, for the tests.
 */

/** A card's edge: one pixel, the one radius of a card, its colour. */
export interface Edge {
  readonly borderWidth: 1;
  readonly borderRadius: number;
  readonly borderColor: string;
}

/** The edge of a card the plugin draws, in the tab's line (`cardLineColor`). */
export function cardEdge(theme: PluginTheme, lines: CardLines): Edge {
  return { borderWidth: 1, borderRadius: CARD_RADIUS, borderColor: cardLineColor(theme.colors, lines) };
}

/** The edge of an opened card, so it is plain which card the details shown belong to (`openCardEdge`). */
export function openEdge(theme: PluginTheme): Edge {
  return { borderWidth: 1, borderRadius: CARD_RADIUS, borderColor: openCardEdge(theme.colors) };
}

/** A divider inside a card with an edge of `lines`, between its rows and the lines of what a row opens (`rowLineColor`). */
export function cardDivider(
  theme: PluginTheme,
  lines: CardLines,
): { readonly borderTopWidth: 1; readonly borderTopColor: string } {
  return { borderTopWidth: 1, borderTopColor: rowLineColor(theme.colors, lines) };
}

/** The corners of the small shapes a screen draws itself: a chip (and a tick's box, a quiet text box), a field's. */
export const CORNERS = {
  chip: { borderRadius: SMALL_RADIUS.chip },
  field: { borderRadius: SMALL_RADIUS.field },
} as const;
