import { MAX_ENTRIES } from "../shared/settings";
import { MAX_LIST } from "../shared/switchboard/settings";
import { BOX_TEXTS } from "./boxes-texts";
import type { Columns } from "./connections-list";
import { CONNECTION_TEXTS } from "./connections-texts";
import { ACCOUNT_MARK } from "./shapes";
import type { TypeScale } from "./type-scale";

/*
 * The fixed columns of the Connections tab's rows by projects, in one place, so the header line
 * and every row take the same widths and line up: the box (its dot and the longest box word), the
 * account (mark and name, cut to one line), the services count, and More / Less, which keeps its
 * width when its word changes. Each width that holds text grows with Paseo's Interface size (the
 * type scale, `client/type-scale.ts`); paddings, gaps and the phone's budget stay. Pure, for the tests.
 */

/** A generous width per character of the rows' small text at scale 1, so the longest word fits whatever the font. */
export const GLYPH = 7;
/** That width at an Interface size: it grows with the text. */
export function glyph(s: TypeScale): number {
  return GLYPH * s.factor;
}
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
export const SERVICE_WORDS: readonly string[] = [
  CONNECTION_TEXTS.serviceCount(0),
  CONNECTION_TEXTS.serviceCount(MAX_ENTRIES),
  CONNECTION_TEXTS.checking,
];
/** What the routes column can show: a project has at most every rule of the messages document. */
export const ROUTE_WORDS: readonly string[] = [
  CONNECTION_TEXTS.routeCount(0),
  CONNECTION_TEXTS.routeCount(MAX_LIST),
  CONNECTION_TEXTS.checking,
];
/** The slot before a route count that holds the mark of a route needing a look, and the gap after it (as `DOT`). */
export const ROUTE_MARK = 18;

const widthOf = (words: readonly string[], s: TypeScale) =>
  Math.ceil(Math.max(...words.map((w) => w.length)) * glyph(s));
/** The widths at scale 1 that hold text of their own: the account's mark and name, the title's least, More / Less with its chevron. */
const ACCOUNT = 168;
const TITLE = 160;
const TOGGLE = 88;

/** The widths of one layout, and the gap between its columns. */
export interface ColumnSet {
  readonly box: number;
  readonly account: number;
  /** In the compact layout its least width: the last column there, it takes the rest of its line. */
  readonly services: number;
  /** The routes count with its mark slot; in the compact layout on a line of its own, so its least width there. */
  readonly routes: number;
  readonly toggle: number;
  readonly gap: number;
  /** The narrowest the title may get on the row's one line; 0 where it has a line of its own. */
  readonly title: number;
  /**
   * Compact only: the services take a third line of their own, where the second leaves the account less than
   * `accountLeast` or, without an account column, the shown columns do not fit.
   */
  readonly servicesBelow: boolean;
}

/** What the second line of a compact row may take on the smaller phone: its width less the page's and the card's padding and edge. */
export const COMPACT_BUDGET = SMALL_PHONE - 2 * PAGE_PADDING - 2 * (PROJECT_CARD.compact.paddingX + CARD_EDGE);
const COMPACT_GAP = 10;

/** The least an account column of a compact row gets: the account's mark, the gap after it and eight characters of its name. */
export function accountLeast(s: TypeScale): number {
  return s.px(ACCOUNT_MARK.size) + ACCOUNT_MARK.gap + 8 * glyph(s);
}

/** Which of the columns a row of the list by projects has; each is left out without its data. */
export interface ColumnsShown {
  readonly box: boolean;
  readonly account: boolean;
  readonly services: boolean;
  /** Left out (undefined) counts as not shown. */
  readonly routes?: boolean;
}

/** The columns the list shows: those it names in its header line (`Columns`, null for one left out). */
export function columnsShown(named: Columns): ColumnsShown {
  return {
    box: named.box !== null,
    account: named.account !== null,
    services: named.services !== null,
    routes: named.routes !== null,
  };
}

/** The column widths of both layouts at one Interface size. */
export interface ColumnSets {
  readonly wide: ColumnSet;
  readonly compact: ColumnSet;
}

/** The fixed words' columns at an Interface size: the box (its dot and the longest box word), the services and the routes (their mark slot and the longest count). */
const fixedColumns = (s: TypeScale) => ({
  box: DOT + widthOf(BOX_WORDS, s),
  services: widthOf(SERVICE_WORDS, s),
  routes: ROUTE_MARK + widthOf(ROUTE_WORDS, s),
});

/** The wide layout's columns at an Interface size, one line per row: the title takes what is left, at least `title`. */
export function wideColumns(s: TypeScale): ColumnSet {
  return {
    ...fixedColumns(s),
    account: s.px(ACCOUNT),
    toggle: s.px(TOGGLE),
    gap: 16,
    title: s.px(TITLE),
    servicesBelow: false,
  };
}

/**
 * What the second line of a compact row may take in a tab `tab` px wide (the cards span it): its width less the card's
 * padding and edge, never below none. A tab that is not measured yet (null) or has no width counts as the smaller
 * phone (`COMPACT_BUDGET`).
 */
function compactBudget(tab: number | null): number {
  if (tab === null || !Number.isFinite(tab) || tab <= 0) return COMPACT_BUDGET;
  return Math.max(0, tab - 2 * (PROJECT_CARD.compact.paddingX + CARD_EDGE));
}

/**
 * The compact layout's columns, from all they depend on: the Interface size, the tab's measured width (null before it
 * is measured) and the columns the list shows. The title and More take the first line, the shown columns the second:
 * box and services keep their least width (fixed words, so the rows line up), and the account gets all the width the
 * others leave, in whole pixels. Where that leaves the account less than `accountLeast`, or the shown columns do not fit
 * (a row without an account column), and the services have a box or an account to stand under, the services take a
 * third line of their own and the account gets what the box leaves; never less than none (its name is then cut). The
 * routes always take a line of their own, after those, at their least width.
 */
function compactColumns(s: TypeScale, tab: number | null, shown: ColumnsShown): ColumnSet {
  const { box, services, routes } = fixedColumns(s);
  const budget = compactBudget(tab);
  const beforeAccount = shown.box ? box + COMPACT_GAP : 0;
  const afterAccount = shown.services ? services + COMPACT_GAP : 0;
  const onTwo = [shown.box, shown.account, shown.services].filter(Boolean).length;
  // The second line with every shown column on it and the account at its least.
  const least =
    (shown.box ? box : 0) +
    (shown.account ? accountLeast(s) : 0) +
    (shown.services ? services : 0) +
    Math.max(0, onTwo - 1) * COMPACT_GAP;
  const servicesBelow = shown.services && (shown.box || shown.account) && least > budget;
  // Whole pixels: a measured tab is often fractional, and a rounding in the layout could push a fractional line past it.
  const account = Math.max(0, Math.floor(budget - beforeAccount - (servicesBelow ? 0 : afterAccount)));
  return { box, account, services, routes, toggle: s.px(TOGGLE), gap: COMPACT_GAP, title: 0, servicesBelow };
}

/**
 * The columns of both layouts, so the header line and every row take the same widths and line up: wide at the
 * Interface size alone (`wideColumns`), compact also from the tab's measured width and the columns shown
 * (`compactColumns`). The one place a column's width is worked out.
 */
export function columns(s: TypeScale, tab: number | null, shown: ColumnsShown): ColumnSets {
  return { wide: wideColumns(s), compact: compactColumns(s, tab, shown) };
}

/** Narrower than this, the rows by projects take two lines or more (`servicesBelow`, the routes' own line); `routes` whether the rows show the routes column. */
export function wideMin(s: TypeScale, routes = false): number {
  const wide = wideColumns(s);
  const columns = wide.title + wide.box + wide.account + wide.services + wide.toggle + 4 * wide.gap;
  return 2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE) + columns + (routes ? wide.routes + wide.gap : 0);
}

/** Where a wide row's More lines put their values (`Facts`). */
export interface MoreColumns {
  /** From where the values start (`moreColumns`) to the end of the row's content: a value takes all of it on a line without an action. */
  readonly values: number;
}

/**
 * Where a wide row's More lines start their values: at the row's account column, so the account's mark and name in
 * More stand under the row's. Without an account column there is nothing to line up with, so the values take the room
 * of the columns the row leaves out too: they start where the box column of a row with every column stands, and take
 * box, account and services (and the routes where the row shows them), their gaps and More / Less, whether or not the
 * row shows box or services (a service chip, wider than the services column, then fits on one line). The label takes what is before the values, as the
 * title does in the row. The values reach the row's end, so a line without an action gives its value all of that
 * width, and a line that leads to another tab keeps only its chevron's column (`MORE_CHEVRON`). Null for a row without
 * columns: its More keeps the label column of `moreLabel`.
 */
export function moreColumns(shown: ColumnsShown, s: TypeScale): MoreColumns | null {
  const wide = wideColumns(s);
  const all: readonly ("box" | "account" | "services" | "routes")[] =
    shown.routes === true ? ["box", "account", "services", "routes"] : ["box", "account", "services"];
  if (!all.some((column) => shown[column] === true)) return null;
  const lined = shown.account ? all.filter((column) => column !== "box" && shown[column] === true) : all;
  return { values: lined.reduce((sum, column) => sum + wide[column] + wide.gap, 0) + wide.toggle };
}

/**
 * The map's shapes: pill nodes (the radius half the height, as round as a project card), the lanes
 * in the gaps between the columns, the lines' thickness, how far an unrelated node fades, how the
 * width is shared by the three columns and the least width of each.
 */
export const MAP = {
  /** A pill; `gap` between its pieces (a mark, a box dot, the name, a count); its height and radius at scale 1 (`px`). */
  node: { minHeight: 36, radius: 18, paddingX: 14, gap: 8 },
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
  /** The least width of a column at scale 1 (`px`); a map that cannot give each this shows as the list. */
  columnMin: 140,
} as const;

/**
 * The gap before each column: wide enough for a lane per account before the projects and per service before the
 * services, and with routes a lane per route between the accounts' lanes and the projects, a margin from them.
 */
export function mapGaps(
  accounts: number,
  services: number,
  routes = 0,
): { accounts: number; projects: number; services: number } {
  const { margin, lead, spacing } = MAP.lanes;
  return {
    accounts: 0,
    projects: Math.max(
      MAP.gapMin.projects,
      2 * margin + accounts * spacing + (routes > 0 ? margin + routes * spacing : 0),
    ),
    services: Math.max(MAP.gapMin.services, 2 * margin + lead + services * spacing),
  };
}

/**
 * The least height of a project's node on the map with `ports` ports on the busier side of where its account's line
 * arrives (routes out above it, routes in below), a row of `MAP.ports` apart each: the node's least height and those
 * rows above and below, so every port stays on its left edge, clear of its round ends. From counts alone.
 */
export function projectNodeHeight(ports: number, s: TypeScale): number {
  return s.px(MAP.node.minHeight) + 2 * ports * 2 * MAP.ports.step;
}

/**
 * The least width of a map column at an Interface size: `MAP.columnMin`, growing with larger text and never below it,
 * since a node's padding and the slot of a box's dot do not shrink with smaller text.
 */
export function mapColumnMin(s: TypeScale): number {
  return Math.max(MAP.columnMin, s.px(MAP.columnMin));
}

/**
 * The least width the map needs at an Interface size: the card's padding and edge, three columns of their least width
 * (`mapColumnMin`), and the gaps with a lane per account, service and route. From the counts alone, never from names.
 */
export function mapWidth(accounts: number, services: number, s: TypeScale, routes = 0): number {
  const gaps = mapGaps(accounts, services, routes);
  return 2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE) + 3 * mapColumnMin(s) + gaps.projects + gaps.services;
}
