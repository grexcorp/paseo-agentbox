import type { PluginTheme } from "@getpaseo/plugin";
import { cardLineColor, openCardEdge, rowLineColor, themeLineColor, type CardLines } from "./colors";
import { CARD_RADIUS, MAP_NODE_RADIUS, SMALL_RADIUS } from "./shapes";
import { typeScale } from "./type-scale";

/*
 * The edges of the plugin's cards, the one way a screen gives a card, a tile, a notice, the map card or a map node its
 * radius and its line (invariants L3 and L7): screens reach neither a radius nor a card line's
 * colour themselves (the import allowlist, L12). Pure, for the tests.
 */

/**
 * Which card an edge goes round: `card` for every rectangular card, tile, notice and the map card; `node` for a map
 * node, whose radius grows with its text.
 */
export type EdgeShape = "card" | "node";

/** A card's edge: one pixel, its shape's radius, its colour. */
export interface Edge {
  readonly borderWidth: 1;
  readonly borderRadius: number;
  readonly borderColor: string;
}

/** The radius of `shape` at the theme's Interface size. */
function corner(theme: PluginTheme, shape: EdgeShape): { readonly borderRadius: number } {
  return {
    borderRadius: shape === "card" ? CARD_RADIUS : typeScale(theme.fontSize).px(MAP_NODE_RADIUS),
  };
}

/** The edge of a card the plugin draws, in the tab's line (`cardLineColor`). */
export function cardEdge(theme: PluginTheme, lines: CardLines, shape: EdgeShape = "card"): Edge {
  return { borderWidth: 1, ...corner(theme, shape), borderColor: cardLineColor(theme.colors, lines) };
}

/** The edge of an opened card, so it is plain which card the details shown belong to (`openCardEdge`). */
export function openEdge(theme: PluginTheme, shape: EdgeShape = "card"): Edge {
  return { borderWidth: 1, ...corner(theme, shape), borderColor: openCardEdge(theme.colors) };
}

/** A divider inside a card with an edge of `lines`, between its rows and the lines of what a row opens (`rowLineColor`). */
export function cardDivider(
  theme: PluginTheme,
  lines: CardLines,
): { readonly borderTopWidth: 1; readonly borderTopColor: string } {
  return { borderTopWidth: 1, borderTopColor: rowLineColor(theme.colors, lines) };
}

/** The edge of a chip (a service or bundle name as a small tag): the theme's border as the plugin draws a line. */
export function chipEdge(theme: PluginTheme): {
  readonly borderWidth: 1;
  readonly borderRadius: number;
  readonly borderColor: string;
} {
  return { borderWidth: 1, borderRadius: SMALL_RADIUS.chip, borderColor: themeLineColor(theme.colors) };
}

/** The corners of the small shapes a screen draws itself: a chip (and a tick's box, a quiet text box), a field's. */
export const CORNERS = {
  chip: { borderRadius: SMALL_RADIUS.chip },
  field: { borderRadius: SMALL_RADIUS.field },
} as const;
