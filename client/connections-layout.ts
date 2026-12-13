import { MAX_ENTRIES } from "../shared/settings";
import { BOX_TEXTS } from "./boxes-texts";
import { CONNECTION_TEXTS } from "./connections-texts";
import { BUTTON, MORE_GAP } from "./shapes";

/*
 * The fixed columns of the Connections tab's rows by projects, in one place, so the header line
 * and every row take the same widths and line up: the box (its dot and the longest box word), the
 * account (mark and name, cut to one line), the services count, and More / Less, which keeps its
 * width when its word changes. Pure, for the tests.
 */

/** A generous width per character of the rows' small text, so the longest word fits whatever the font. */
export const GLYPH = 7;
/** The dot before a box word and the gap after it (`StateLine`). */
const DOT = 14;
/** The padding of a row in a shared card (notices, the lists by account and by service). */
export const ROW_PADDING = 16;

/** The edge of a project's card, on each side. */
export const CARD_EDGE = 1;

/** The phone the live check measured, and the narrowest the compact rows are made to fit. */
export const PHONE = 390;
export const SMALL_PHONE = 360;
/** Paseo's padding of a settings page on a phone, each side (measured at 390 px: the search starts at x=16, 358 px wide). */
export const PAGE_PADDING = 16;

/** The shape of a project's own card in the list by projects. */
export interface CardShape {
  readonly radius: number;
  /** The row's padding on each side; the card's edge adds one more. Also the inset of the line above the details. */
  readonly paddingX: number;
  readonly paddingY: number;
  readonly minHeight: number;
}

/** Each project its own card, shaped like a tall pill (taller than the search field), 8 px apart. */
export const PROJECT_CARD: { readonly wide: CardShape; readonly compact: CardShape; readonly gap: number } = {
  wide: { radius: 22, paddingX: 20, paddingY: 12, minHeight: 60 },
  compact: { radius: 20, paddingX: 16, paddingY: 12, minHeight: 60 },
  gap: 8,
};

/** The words the box column shows with a dot or as a short state; longer hints are cut there and shown whole under More. */
export const BOX_WORDS: readonly string[] = [
  BOX_TEXTS.running,
  BOX_TEXTS.stopped,
  BOX_TEXTS.broken,
  BOX_TEXTS.noBox,
  BOX_TEXTS.checking,
  ...Object.values(BOX_TEXTS.underWay),
];
/** What the services column can show. */
export const SERVICE_WORDS: readonly string[] = [CONNECTION_TEXTS.serviceCount(0), CONNECTION_TEXTS.serviceCount(MAX_ENTRIES), CONNECTION_TEXTS.checking];

const widthOf = (words: readonly string[]) => Math.ceil(Math.max(...words.map((w) => w.length)) * GLYPH);
const BOX = DOT + widthOf(BOX_WORDS);
const SERVICES = widthOf(SERVICE_WORDS);
/** More / Less with its chevron, in both layouts. */
const TOGGLE = 88;

/** The widths of one layout, and the gap between its columns. */
export interface ColumnSet {
  readonly box: number;
  readonly account: number;
  /** In the compact layout its least width: the last column there, it takes the rest of its line. */
  readonly services: number;
  readonly toggle: number;
  readonly gap: number;
  /** The narrowest the title may get on the row's one line; 0 where it has a line of its own. */
  readonly title: number;
}

/** What the second line of a compact row may take on the smaller phone: its width less the page's and the card's padding and edge. */
export const COMPACT_BUDGET = SMALL_PHONE - 2 * PAGE_PADDING - 2 * (PROJECT_CARD.compact.paddingX + CARD_EDGE);
const COMPACT_GAP = 10;

export const COLUMNS: { readonly wide: ColumnSet; readonly compact: ColumnSet } = {
  /** One line per row: the title takes what is left, at least `title`. */
  wide: { box: BOX, account: 168, services: SERVICES, toggle: TOGGLE, gap: 16, title: 160 },
  /** The title and More on the first line, the columns on the second; the account gets what box and services leave. */
  compact: {
    box: BOX,
    account: COMPACT_BUDGET - BOX - SERVICES - 2 * COMPACT_GAP,
    services: SERVICES,
    toggle: TOGGLE,
    gap: COMPACT_GAP,
    title: 0,
  },
};

/** Narrower than this, the rows by projects take two lines. */
export const WIDE_MIN =
  2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE) + COLUMNS.wide.title + COLUMNS.wide.box + COLUMNS.wide.account + COLUMNS.wide.services + COLUMNS.wide.toggle + 4 * COLUMNS.wide.gap;

/** Which of the columns a row of the list by projects has; each is left out without its data. */
export interface ColumnsShown {
  readonly box: boolean;
  readonly account: boolean;
  readonly services: boolean;
}

/** A generous width per character of a button's text (14 px), for the column a jump stands in. */
export const BASE_GLYPH = 8;
/** What a quiet button with a chevron adds to its text: padding and edge on each side, the gap and the icon. */
const JUMP_CHROME = 2 * (BUTTON.quietPadding + 1) + BUTTON.gap + BUTTON.icon;
/** The least width of a More line's action column: the longest jump of More (to Boxes, Claude accounts, Agent Vault). */
export const MORE_ACTION =
  Math.ceil(Math.max(...(["boxes", "claude", "vault"] as const).map((tab) => CONNECTION_TEXTS.openIn(tab).length)) * BASE_GLYPH) + JUMP_CHROME;

/** The least width a More line's value gets beside its action where the values line up with the row's columns. */
export const MORE_VALUE_MIN = 120;

/** Where a wide row's More lines put their values and actions (`Facts`). */
export interface MoreColumns {
  /** From the row's account column to the end of the row's content: a value takes all of it on a line without an action. */
  readonly values: number;
  /** The least width of the action column at the right end, on a line that has an action. */
  readonly action: number;
}

/**
 * Where a wide row's More lines start their values: at the row's account column, so the account's mark and name in
 * More stand under the row's; the label takes what is before it, as the title and the box do in the row. A line with
 * an action keeps the action column at the right end, so every action ends at one edge; a line without one gives its
 * value the width up to that edge. Null for a row without an account column, and for one whose columns from there
 * leave a value less than `MORE_VALUE_MIN` beside the action column (no services column): its More keeps the label
 * column of `MORE_LABEL`, as a row without columns does.
 */
export function moreColumns(shown: ColumnsShown): MoreColumns | null {
  if (!shown.account) return null;
  const wide = COLUMNS.wide;
  const values = wide.account + wide.gap + (shown.services ? wide.services + wide.gap : 0) + wide.toggle;
  return values - MORE_GAP - MORE_ACTION < MORE_VALUE_MIN ? null : { values, action: MORE_ACTION };
}

/**
 * The map's shapes: pill nodes (the radius half the height, as round as a project card), the lanes
 * in the gaps between the columns, the lines' thickness, how far an unrelated node fades, how the
 * width is shared by the three columns and the least width of each.
 */
export const MAP = {
  node: { minHeight: 36, radius: 18, paddingX: 14 },
  /** Between the nodes of a column. */
  nodeGap: 8,
  /** The least gap before the projects and before the services; `mapGaps` widens it for more lanes. */
  gapMin: { projects: 96, services: 152 },
  /**
   * A lane keeps `margin` from the nodes on each side, and the services' lanes `lead` more from the
   * projects, so they lie near the services; lanes stand at least `spacing` apart (a corner and a
   * stroke, with room to spare); a line turns with a `radius`.
   */
  lanes: { margin: 16, lead: 24, spacing: 12, radius: 6 },
  /**
   * Where lines leave and reach a node: near its middle, on rows `step` apart, lines leaving on even
   * rows and lines arriving on odd ones, so where rows of two columns line up a line leaving one
   * node never runs on a line arriving at another. A step of at least the strong line keeps them apart.
   */
  ports: { step: 4 },
  line: { faint: 1.5, strong: 2.5 },
  dimmed: 0.35,
  share: { accounts: 1, projects: 1.3, services: 1 },
  /** The least width of a column; a map that cannot give each this shows as the list. */
  columnMin: 140,
} as const;

/** The gap before each column: wide enough for a lane per account before the projects and per service before the services. */
export function mapGaps(accounts: number, services: number): { accounts: number; projects: number; services: number } {
  const { margin, lead, spacing } = MAP.lanes;
  return {
    accounts: 0,
    projects: Math.max(MAP.gapMin.projects, 2 * margin + accounts * spacing),
    services: Math.max(MAP.gapMin.services, 2 * margin + lead + services * spacing),
  };
}

/** The least width the map needs: the card's padding and edge, three columns of their least width, and the gaps. */
export function mapWidth(accounts: number, services: number): number {
  const gaps = mapGaps(accounts, services);
  return 2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE) + 3 * MAP.columnMin + gaps.projects + gaps.services;
}
