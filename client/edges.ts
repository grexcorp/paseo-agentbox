import type { PluginTheme } from "@getpaseo/plugin";
import { cardLineColor, openCardEdge, type CardLines } from "./colors";
import { CARD_RADIUS, MAP_NODE_RADIUS, PROJECT_CARD_RADIUS, SMALL_RADIUS } from "./shapes";
import { typeScale } from "./type-scale";

/*
 * The edges of the plugin's cards, the one way a screen gives a card, a tile, a notice, the map card, a project's own
 * card or a map node its radius and its line (invariants L3 and L7): screens reach neither a radius nor a card line's
 * colour themselves (the import allowlist, L12). Pure, for the tests.
 */

/**
 * Which card an edge goes round: `card` for every rectangular card, tile, notice and the map card; `wide` and
 * `compact` for a project's own card in the list by projects; `node` for a map node, whose radius grows with its text.
 */
export type EdgeShape = "card" | "wide" | "compact" | "node";

/** A card's edge: one pixel, its shape's radius, its colour. */
export interface Edge {
  readonly borderWidth: 1;
  readonly borderRadius: number;
  readonly borderColor: string;
}

/** The radius of `shape` at the theme's Interface size. */
function corner(theme: PluginTheme, shape: EdgeShape): { readonly borderRadius: number } {
  return {
    borderRadius:
      shape === "card"
        ? CARD_RADIUS
        : shape === "wide"
          ? PROJECT_CARD_RADIUS.wide
          : shape === "compact"
            ? PROJECT_CARD_RADIUS.compact
            : typeScale(theme.fontSize).px(MAP_NODE_RADIUS),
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

/** A divider inside a card, in the tab's line. */
export function cardDivider(
  theme: PluginTheme,
  lines: CardLines,
): { readonly borderTopWidth: 1; readonly borderTopColor: string } {
  return { borderTopWidth: 1, borderTopColor: cardLineColor(theme.colors, lines) };
}

/** The corners of the small shapes a screen draws itself: a chip (and a tick's box, a quiet text box), a field's. */
export const CORNERS = {
  chip: { borderRadius: SMALL_RADIUS.chip },
  field: { borderRadius: SMALL_RADIUS.field },
} as const;
