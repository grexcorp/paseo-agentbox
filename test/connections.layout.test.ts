// The fixed columns of the Connections tab's rows by projects (client/connections-layout.ts): invariant N8, at every
// Interface size Paseo offers (the type scale, client/type-scale.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { PluginFontSizes } from "@getpaseo/plugin";
import { BOX_TEXTS } from "../client/boxes-texts";
import { connectionsView } from "../client/connections-list";
import { START } from "../client/connections-state";
import {
  accountLeast,
  BOX_WORDS,
  CARD_EDGE,
  columns,
  wideColumns,
  type ColumnSet,
  COMPACT_BUDGET,
  glyph,
  mapColumnMin,
  mapWidth,
  moreColumns,
  type MoreColumns,
  PAGE_PADDING,
  PHONE,
  PROJECT_CARD,
  ROUTE_MARK,
  ROUTE_WORDS,
  SERVICE_WORDS,
  SMALL_PHONE,
  wideMin,
} from "../client/connections-layout";
import { connectionsModel } from "../client/connections-model";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { ACCOUNT_MARK, MORE_BLEED, MORE_CHEVRON, MORE_GAP, moreLabel, PROJECT_CARD_RADIUS } from "../client/shapes";
import { typeScale, UI_BASE, type TypeScale } from "../client/type-scale";
import { MAX_ENTRIES } from "../shared/settings";
import { MAX_LIST } from "../shared/switchboard/settings";
import { component, INPUTS, inputs, ROUTES } from "./connections.fixtures";
import { functionIn, initializers, nodesIn, parseSource, printed, propertyName } from "./source-code";
import { ROOT } from "./sources";

const longest = (words: readonly string[]) => Math.max(...words.map((w) => w.length));
const inner = (set: ColumnSet) => set.box + set.account + set.services + 2 * set.gap;

/** The type scale at an Interface size (Paseo's base text size); only the base is read. */
const at = (base: number): TypeScale => typeScale({ base } as PluginFontSizes);
/** Every Interface size Paseo offers, smallest first: 14 is the web's default, 15 a phone's. */
const BASES = Array.from({ length: UI_BASE.max - UI_BASE.min + 1 }, (_, i) => UI_BASE.min + i);
const SCALES = BASES.map(at);
/** Scale 1: Paseo's default on the web, and every Paseo without sizes. */
const ONE = typeScale(undefined);

/** The columns of a wide row by projects, in the order `ProjectLine` draws them after the title. */
const ORDER = ["box", "account", "services"] as const;
type Column = (typeof ORDER)[number];
type Shown = Record<Column, boolean>;
/** Every row: with and without a box, an account and a services column. */
const ALL_SHOWN: Shown[] = [true, false].flatMap((box) =>
  [true, false].flatMap((account) => [true, false].map((services) => ({ box, account, services }))),
);
/** A row with every column. */
const EVERY: Shown = { box: true, account: true, services: true };

test("N8: at scale 1 every width is today's", () => {
  assert.deepEqual(columns(ONE, null, EVERY), {
    wide: { box: 91, account: 168, services: 77, routes: 88, toggle: 88, gap: 16, title: 160, servicesBelow: false },
    compact: { box: 91, account: 106, services: 77, routes: 88, toggle: 88, gap: 10, title: 0, servicesBelow: false },
  });
  assert.deepEqual(columns(at(14), null, EVERY), columns(ONE, null, EVERY));
  assert.deepEqual(
    [wideMin(ONE), moreLabel(ONE), mapWidth(3, 7, ONE), glyph(ONE), accountLeast(ONE)],
    [690, 150, 710, 7, 80],
  );
  assert.deepEqual(moreColumns({ box: true, account: true, services: true }, ONE), { values: 168 + 16 + 77 + 16 + 88 });
});

test("N8: on a phone, the second line of a row (box, account, services) fits a 360 px phone, and the account gets all the width the others leave", () => {
  // Measured in the app: on a 390 px phone the search field starts at x=16 and is 358 px wide.
  assert.deepEqual([PHONE, PAGE_PADDING, PHONE - 2 * PAGE_PADDING], [390, 16, 358]);
  // A row loses the page's padding, then the card's padding and edge, on each side: 294 px on a 360 px phone.
  assert.equal(SMALL_PHONE, 360);
  assert.equal(COMPACT_BUDGET, SMALL_PHONE - 2 * PAGE_PADDING - 2 * (PROJECT_CARD.compact.paddingX + CARD_EDGE));
  assert.equal(COMPACT_BUDGET, 294);
  for (const [i, s] of SCALES.entries()) {
    const compact = columns(s, null, EVERY).compact;
    const where = `base ${BASES[i]}: ${JSON.stringify(compact)}`;
    // The account's least width: its mark, the gap after it and eight characters of its name.
    assert.equal(accountLeast(s), s.px(ACCOUNT_MARK.size) + ACCOUNT_MARK.gap + 8 * glyph(s), where);
    const twoLines: number = COMPACT_BUDGET - compact.box - compact.services - 2 * compact.gap;
    // Box and account keep their widths, so the marks line up; services, the last column, takes the rest of its line
    // and needs only its least width, so all the width left goes to the account, which gets at least its least width.
    assert.ok(compact.account >= accountLeast(s), where);
    assert.equal(compact.servicesBelow, twoLines < accountLeast(s), where);
    if (!compact.servicesBelow) {
      assert.equal(inner(compact), COMPACT_BUDGET, where);
      assert.equal(compact.account, twoLines, where);
    } else {
      // Below that the services take a third line of their own, which holds them, and box and account the second.
      assert.equal(compact.box + compact.gap + compact.account, COMPACT_BUDGET, where);
      assert.ok(compact.services <= COMPACT_BUDGET, where);
    }
  }
  // A phone at its own default (base 15) keeps two lines, at the largest size (base 21) the services take a third.
  assert.deepEqual(
    [
      columns(at(14), null, EVERY).compact.servicesBelow,
      columns(at(15), null, EVERY).compact.servicesBelow,
      columns(at(21), null, EVERY).compact.servicesBelow,
    ],
    [false, false, true],
  );
  assert.ok(
    columns(at(15), null, EVERY).compact.account > accountLeast(at(15)),
    String(columns(at(15), null, EVERY).compact.account),
  );
  // Once the services move down they stay down at every larger size.
  const below = SCALES.map((s) => columns(s, null, EVERY).compact.servicesBelow);
  assert.deepEqual(
    below,
    [...below].sort((a, b) => Number(a) - Number(b)),
    JSON.stringify(below),
  );
});

/** A tab's width that is no measure: not measured yet, or a width of none. */
const UNMEASURED = [null, 0, -40, Number.NaN];
/** The tab of the smaller phone: its width less the page's padding. */
const PHONE_TAB = SMALL_PHONE - 2 * PAGE_PADDING;
/**
 * The tabs a compact row is seen in at a scale: before it is measured, a sliver, then from 200 px to the widest compact
 * one, each also with a fraction of a pixel, as a browser measures a tab (392.727 px).
 */
const tabs = (s: TypeScale): (number | null)[] => [
  null,
  1,
  ...Array.from({ length: Math.ceil((wideMin(s) - 200) / 7) }, (_, i) => 200 + 7 * i).flatMap((tab) => [
    tab,
    tab + 0.727,
    tab + 0.25,
  ]),
];
/** What the second line of a compact row may take in a tab: its width less the card's padding and edge, the smaller phone's before it is measured. */
const budgetOf = (tab: number | null) =>
  tab === null ? COMPACT_BUDGET : Math.max(0, tab - 2 * (PROJECT_CARD.compact.paddingX + CARD_EDGE));
/** The second line of a compact row: its shown columns (the services where they stay on it) and the gaps between them. */
function lineTwo(set: ColumnSet, shown: Shown): number {
  const widths = [
    shown.box ? set.box : null,
    shown.account ? set.account : null,
    shown.services && !set.servicesBelow ? set.services : null,
  ].filter((w) => w !== null);
  return widths.reduce((sum, w) => sum + w, 0) + Math.max(0, widths.length - 1) * set.gap;
}

test("N8: compact, the columns follow the type scale, the tab's measured width and the columns shown: the account gets all the width the others leave, the services take a third line only where it is too little", () => {
  for (const [i, s] of SCALES.entries()) {
    const wide = columns(s, null, EVERY).wide;
    for (const shown of ALL_SHOWN) {
      // A width that is no measure counts as the smaller phone, also when it is measured as that phone.
      for (const tab of [...UNMEASURED, PHONE_TAB])
        assert.deepEqual(columns(s, tab, shown), columns(s, null, shown), `base ${BASES[i]}, tab ${tab}`);
      for (const tab of tabs(s)) {
        const sets = columns(s, tab, shown);
        const set = sets.compact;
        const budget = budgetOf(tab);
        const where = `base ${BASES[i]}, tab ${tab}, ${JSON.stringify(shown)}: ${JSON.stringify(set)}`;
        // The wide set does not depend on the tab or the columns shown.
        assert.deepEqual(sets.wide, wide, where);
        // No width below zero or with a fraction of a pixel (a rounding in Yoga or the browser could push a fractional
        // line two past the tab); box and services keep their least width (fixed words, so the rows line up).
        for (const width of [set.box, set.account, set.services, set.toggle, set.gap])
          assert.ok(Number.isInteger(width) && width >= 0, where);
        assert.deepEqual(
          [set.box, set.services, set.toggle, set.gap, set.title],
          [wide.box, wide.services, wide.toggle, 10, 0],
          where,
        );
        // The second line with every shown column on it, the account at its least.
        const shownOnTwo = [shown.box, shown.account, shown.services].filter(Boolean).length;
        const least =
          (shown.box ? set.box : 0) +
          (shown.account ? accountLeast(s) : 0) +
          (shown.services ? set.services : 0) +
          Math.max(0, shownOnTwo - 1) * set.gap;
        const alone = !shown.services || (!shown.box && !shown.account);
        // Two lines exactly where that fits, or where the services have nothing to stand under.
        assert.equal(set.servicesBelow, !alone && least > budget, where);
        // The account takes all the whole pixels the others on its line leave, never less than none.
        const others =
          (shown.box ? set.box + set.gap : 0) + (shown.services && !set.servicesBelow ? set.services + set.gap : 0);
        assert.equal(set.account, Math.max(0, Math.floor(budget - others)), where);
        // So with an account its line is the budget less its fraction of a pixel, and any line fits where its fixed columns do.
        if (shown.account && budget >= others) {
          const line = lineTwo(set, shown);
          assert.ok(budget - 1 < line && line <= budget, where);
          if (Number.isInteger(budget)) assert.equal(line, budget, where);
        }
        const fixed = lineTwo({ ...set, account: 0 }, { ...shown, account: false });
        if (fixed <= budget) assert.ok(lineTwo(set, shown) <= Math.floor(budget), where);
        if (!set.servicesBelow && shown.account && !alone) assert.ok(set.account >= accountLeast(s), where);
      }
    }
  }
  // A narrow web tab of 760 px, compact at Interface size 16 and more, keeps two lines with every column at every size.
  assert.ok(wideMin(at(16)) > 760, String(wideMin(at(16))));
  for (const [i, s] of SCALES.entries()) {
    const set = columns(s, 760, EVERY).compact;
    assert.equal(set.servicesBelow, false, `base ${BASES[i]}`);
    assert.equal(set.account, budgetOf(760) - set.box - set.services - 2 * set.gap, `base ${BASES[i]}`);
  }
  // Without a box column the account keeps the services beside it where the box would have left it too little.
  const noBox = { box: false, account: true, services: true };
  assert.deepEqual(
    [columns(at(21), null, EVERY).compact.servicesBelow, columns(at(21), null, noBox).compact.servicesBelow],
    [true, false],
  );
});

test("N8: wide, a row is one line from wideMin on, at every Interface size: its padding, a title of at least its least width, the columns and More", () => {
  let last = 0;
  for (const s of SCALES) {
    const wide = wideColumns(s);
    assert.equal(wide.servicesBelow, false);
    assert.equal(
      wideMin(s),
      2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE) + wide.title + inner(wide) + wide.gap + wide.toggle + wide.gap,
    );
    assert.deepEqual([wide.account, wide.title, wide.toggle, wide.gap], [s.px(168), s.px(160), s.px(88), 16]);
    // Larger text, a wider row: the narrowest wide page grows with the scale.
    assert.ok(wideMin(s) > last, String(s.factor));
    last = wideMin(s);
  }
});

test("N8: in both layouts the box column fits the longest box word with its dot, and the services column the longest services text", () => {
  for (const word of [
    BOX_TEXTS.running,
    BOX_TEXTS.stopped,
    BOX_TEXTS.broken,
    BOX_TEXTS.noBox,
    BOX_TEXTS.checking,
    ...Object.values(BOX_TEXTS.underWay),
  ]) {
    assert.ok(BOX_WORDS.includes(word), word);
  }
  for (const words of [
    CONNECTION_TEXTS.serviceCount(0),
    CONNECTION_TEXTS.serviceCount(MAX_ENTRIES),
    CONNECTION_TEXTS.checking,
  ]) {
    assert.ok(SERVICE_WORDS.includes(words), words);
  }
  for (const s of SCALES) {
    const sets = columns(s, null, EVERY);
    assert.equal(glyph(s), 7 * s.factor);
    for (const set of [sets.wide, sets.compact]) {
      assert.ok(set.box >= 14 + longest(BOX_WORDS) * glyph(s), String(set.box));
      assert.ok(set.services >= longest(SERVICE_WORDS) * glyph(s), String(set.services));
    }
    // More and Less keep one width, the same in both layouts, so a row never shifts when its word changes.
    assert.equal(sets.compact.toggle, sets.wide.toggle);
    assert.ok(
      sets.wide.toggle >=
        s.px(14) + 4 + Math.max(CONNECTION_TEXTS.more.length, CONNECTION_TEXTS.less.length) * glyph(s) + 20,
      String(s.factor),
    );
  }
});

test("each project is its own card shaped like a tall pill: the owner's radii, paddings and height, 8 px apart", () => {
  assert.deepEqual(PROJECT_CARD.wide, { paddingX: 20, paddingY: 12, minHeight: 60 });
  assert.deepEqual(PROJECT_CARD.compact, { paddingX: 16, paddingY: 12, minHeight: 60 });
  assert.equal(PROJECT_CARD.gap, 8);
  // Taller than the search field, and round: the radius is at least a third of the height.
  assert.deepEqual(PROJECT_CARD_RADIUS, { wide: 22, compact: 20 });
  for (const shape of ["wide", "compact"] as const)
    assert.ok(PROJECT_CARD_RADIUS[shape] * 3 >= PROJECT_CARD[shape].minHeight, shape);
});

/** The pages the list is seen at wide: the narrowest wide one, then the common widths that are wide at this scale. */
const pages = (s: TypeScale) => [wideMin(s), ...[800, 1000, 1200, 1440].filter((page) => page >= wideMin(s))];

/**
 * Where each column of a wide row starts, from the card's left edge, as `ProjectLine` lays it out: inside the card's
 * edge and its padding (`card.paddingX`, PROJECT_CARD.wide's), More / Less at the right end, each shown column before
 * it with the row's gap, the title taking what is left. The account's mark stands at its column's start.
 */
function rowAt(page: number, shown: Shown, s: TypeScale): Partial<Record<Column, number>> {
  const wide = wideColumns(s);
  let x = page - CARD_EDGE - PROJECT_CARD.wide.paddingX - wide.toggle;
  const where: Partial<Record<Column, number>> = {};
  for (const column of [...ORDER].reverse()) {
    if (!shown[column]) continue;
    x -= wide.gap + wide[column];
    where[column] = x;
  }
  return where;
}

/**
 * A wide More line as `Facts` lays it out in the same card: the panel inset by the card's padding (`inset={card.paddingX}`),
 * the line's fill reaching `MORE_BLEED` past its text, which its padding of `MORE_BLEED` takes back; with columns the
 * values take their width up to the line's right end and the label the rest, without them the label takes
 * `moreLabel`. A jump line keeps the chevron's column (the row's text size, and the gap before it) at the right end; a
 * value's first piece (an account's mark) stands where the values start.
 */
function moreAt(page: number, lined: MoreColumns | null, jump: boolean, s: TypeScale) {
  const panel = { left: CARD_EDGE + PROJECT_CARD.wide.paddingX, right: page - CARD_EDGE - PROJECT_CARD.wide.paddingX };
  const line = { left: panel.left - MORE_BLEED + MORE_BLEED, right: panel.right + MORE_BLEED - MORE_BLEED };
  const valuesAt = lined === null ? line.left + moreLabel(s) + MORE_GAP : line.right - lined.values;
  return {
    label: valuesAt - MORE_GAP - line.left,
    valuesAt,
    value: line.right - valuesAt - (jump ? MORE_GAP + s.px(MORE_CHEVRON) : 0),
    end: line.right,
  };
}

/** Where More's values start in a wide row with columns: under its account column; without one where the box column stands in a row with every column. */
const valuesStart = (page: number, shown: Shown, s: TypeScale): number | undefined =>
  shown.account ? rowAt(page, shown, s).account : rowAt(page, EVERY, s).box;

test("N8: in every row, More's values start at the row's account column, without one where a full row's box column stands, without any at moreLabel", () => {
  for (const s of SCALES) {
    for (const shown of ALL_SHOWN) {
      const lined = moreColumns(shown, s);
      if (!ORDER.some((column) => shown[column])) {
        assert.equal(lined, null, "a row without columns keeps the label column of moreLabel");
        continue;
      }
      assert.ok(lined !== null, JSON.stringify(shown));
      for (const page of pages(s)) {
        for (const jump of [true, false]) {
          const more = moreAt(page, lined, jump, s);
          const where = `${s.factor} ${page} ${JSON.stringify(shown)}`;
          // The value's first piece (the account's mark and name) stands under the row's account column; without one
          // the values take the room of the columns the row leaves out, from where the box column of a full row stands.
          assert.equal(more.valuesAt, valuesStart(page, shown, s), where);
          // The label gets what is before it, at the narrowest wide row too: at least moreLabel.
          assert.ok(more.label >= moreLabel(s), `${where}: ${more.label}`);
        }
      }
    }
    // moreLabel holds every label of More, and grows with the text.
    assert.equal(moreLabel(s), s.px(150));
    for (const label of [CONNECTION_TEXTS.box, CONNECTION_TEXTS.claude, CONNECTION_TEXTS.services])
      assert.ok(label.length * glyph(s) <= moreLabel(s), label);
  }
});

test("N8: a More line without an action runs its value to the panel's right edge; a jump line keeps only the chevron's column", () => {
  for (const s of SCALES) {
    for (const shown of ALL_SHOWN) {
      const lined = moreColumns(shown, s);
      for (const page of pages(s)) {
        const plain = moreAt(page, lined, false, s);
        assert.equal(plain.valuesAt + plain.value, plain.end);
        const jump = moreAt(page, lined, true, s);
        assert.equal(jump.valuesAt + jump.value + MORE_GAP + s.px(MORE_CHEVRON), jump.end);
      }
    }
  }
  // The chevron's column holds the chevron (the row's text size) and nothing else: no jump words.
  assert.equal(MORE_CHEVRON, 14);
});

/** The widest piece of a More fact that never wraps: a box word with its dot, an account's mark and name, a service chip. */
function widestPieces(s: TypeScale): { piece: string; width: number; chip: boolean }[] {
  const model = connectionsModel(INPUTS);
  const view = connectionsView(model, { ...START, opened: new Set(model.projects.map((p) => p.id)) });
  const pieces: { piece: string; width: number; chip: boolean }[] = [];
  for (const row of view.sections.flatMap((section) => section.rows)) {
    if (row.kind !== "project" || row.more === null) continue;
    const { box, account, services } = row.more;
    if (box !== null)
      pieces.push({
        piece: box.value.word,
        width: (box.value.dot === null ? 0 : 14) + box.value.word.length * glyph(s),
        chip: false,
      });
    // The mark and the gap after it, then the name, cut to one line; how it is used wraps under it.
    if (account.value !== null)
      pieces.push({
        piece: account.value.name,
        width: s.px(ACCOUNT_MARK.size) + ACCOUNT_MARK.gap + account.value.name.length * glyph(s),
        chip: false,
      });
    // A chip: its words, its padding (8 px each side) and its edge.
    for (const chip of services.chips)
      pieces.push({ piece: chip, width: chip.length * glyph(s) + 2 * 8 + 2, chip: true });
  }
  return pieces;
}

test("N8: with and without a box, an account or a services column, at every Interface size and page, More's account mark stands at the row's and every jump line's value holds the fixtures' widest chip and widest fact", () => {
  for (const s of SCALES) {
    const pieces = widestPieces(s);
    const chip = Math.max(...pieces.filter((p) => p.chip).map((p) => p.width));
    const widest = Math.max(...pieces.map((p) => p.width));
    const wide = wideColumns(s);
    // The widest chip of the fixtures, "bundle observability", is wider than a services column with its gap and More
    // at scale 1 (larger text widens the columns more than the chip's fixed padding).
    assert.equal(pieces.find((p) => p.chip && p.width === chip)?.piece, "bundle observability", JSON.stringify(pieces));
    if (s.factor === 1)
      assert.ok(chip > wide.services + wide.gap + wide.toggle - MORE_GAP - s.px(MORE_CHEVRON), String(chip));
    for (const shown of ALL_SHOWN) {
      const lined = moreColumns(shown, s);
      for (const page of pages(s)) {
        // A jump line's value: the values less the gap before the chevron and the chevron's column, as the screen lays it out.
        const more = moreAt(page, lined, true, s);
        const where = `${s.factor} ${page} ${JSON.stringify(shown)}`;
        if (lined !== null) assert.equal(more.valuesAt, valuesStart(page, shown, s), where);
        if (shown.account) assert.equal(more.valuesAt, rowAt(page, shown, s).account, where);
        assert.ok(more.value >= chip, `${where}: ${more.value} < ${chip}`);
        assert.ok(more.value >= widest, `${where}: ${more.value} < ${widest}`);
      }
    }
  }
});

test("N8: the map's least width grows with the scale and comes from the counts alone, never from names", () => {
  // Numbers only: the accounts, the services, the scale and the routes (none unless given); a name has no way in.
  assert.equal(mapWidth.length, 3);
  assert.equal(mapWidth(3, 7, ONE), mapWidth(3, 7, ONE, 0));
  for (const [i, s] of SCALES.entries()) {
    // A column's least width: today's at scale 1 and below (a node's padding and its dot's slot do not shrink), larger with larger text.
    assert.equal(mapColumnMin(s), BASES[i]! <= 14 ? 140 : s.px(140), String(BASES[i]));
  }
  for (const [accounts, services] of [
    [0, 0],
    [3, 7],
    [20, 40],
  ] as const) {
    let last = 0;
    for (const [i, s] of SCALES.entries()) {
      const width = mapWidth(accounts, services, s);
      assert.equal(width, mapWidth(accounts, services, ONE) + 3 * (mapColumnMin(s) - 140));
      assert.ok(
        BASES[i]! <= 14 ? width === mapWidth(accounts, services, ONE) : width > last,
        `${accounts} ${services} ${s.factor}`,
      );
      last = width;
    }
  }
});

test("N8: the routes column holds its mark's slot and the longest routes text in both layouts, at every Interface size; compact it takes a line of its own, which holds it", () => {
  for (const words of [
    CONNECTION_TEXTS.routeCount(0),
    CONNECTION_TEXTS.routeCount(MAX_LIST),
    CONNECTION_TEXTS.checking,
  ])
    assert.ok(ROUTE_WORDS.includes(words), words);
  // The most a project can show: every rule of the messages document.
  assert.equal(CONNECTION_TEXTS.routeCount(MAX_LIST), `${MAX_LIST} routes`);
  for (const s of SCALES) {
    const sets = columns(s, null, { ...EVERY, routes: true });
    for (const set of [sets.wide, sets.compact])
      assert.ok(set.routes >= ROUTE_MARK + longest(ROUTE_WORDS) * glyph(s), `${s.factor} ${set.routes}`);
    assert.equal(sets.compact.routes, sets.wide.routes);
    assert.ok(sets.compact.routes <= COMPACT_BUDGET, String(s.factor));
    // The routes' own line leaves the other columns as they were.
    assert.deepEqual({ ...sets.compact, routes: 0 }, { ...columns(s, null, EVERY).compact, routes: 0 });
    // Wide, a row with the routes column needs that column and its gap more.
    assert.equal(wideMin(s, true), wideMin(s) + sets.wide.routes + sets.wide.gap);
    assert.equal(wideMin(s, false), wideMin(s));
  }
  // Every routes text of the fixtures' rows fits the column with its mark: routes between web-shop and research-notes,
  // one to a removed project, a doubled rule.
  const model = connectionsModel(inputs(ROUTES));
  const view = connectionsView(model, START);
  assert.notEqual(view.columns.routes, null);
  const words = view.sections
    .flatMap((section) => section.rows)
    .flatMap((row) => (row.kind === "project" && row.routes !== null ? [row.routes.word] : []));
  assert.ok(words.length > 0);
  for (const s of SCALES)
    for (const word of words) assert.ok(ROUTE_MARK + word.length * glyph(s) <= wideColumns(s).routes, word);
});

test("N8: with the routes column, More's values still start at the row's account column, without one where a full row's box column stands", () => {
  for (const s of SCALES) {
    const wide = wideColumns(s);
    for (const shown of ALL_SHOWN) {
      const withRoutes = moreColumns({ ...shown, routes: true }, s);
      assert.ok(withRoutes !== null, JSON.stringify(shown));
      // The routes column stands between the services and More, so the values take it and its gap more than without it.
      const without = moreColumns(shown, s);
      const expected =
        without === null
          ? wide.box + wide.account + wide.services + wide.routes + 4 * wide.gap + wide.toggle
          : without.values + wide.routes + wide.gap;
      assert.equal(withRoutes.values, expected, `${s.factor} ${JSON.stringify(shown)}`);
    }
  }
});

/**
 * What lets the service chip of `code` (client/connections-screen.tsx) shrink or wrap inside itself: the view `Chip`
 * returns, with its style written in place, has to set `flexShrink: 0`, and nothing inside it may set `flex`,
 * `flexShrink`, `flexBasis`, `width` or `maxWidth`. Names are read as the compiler reads them, however they are quoted.
 */
function chipShrinks(code: string): string[] {
  const source = parseSource("connections-screen.tsx", code);
  const chip = source.statements.find(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "Chip",
  );
  if (chip === undefined) return ["no Chip"];
  // The view the chip returns, its outermost element.
  const statement = nodesIn(chip).find(ts.isReturnStatement)?.expression;
  const returned =
    statement !== undefined && ts.isParenthesizedExpression(statement) ? statement.expression : statement;
  if (returned === undefined || !ts.isJsxElement(returned) || returned.openingElement.tagName.getText() !== "View")
    return ["Chip returns no single View"];
  const style = returned.openingElement.attributes.properties.find(
    (a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === "style",
  );
  const object =
    style?.initializer !== undefined && ts.isJsxExpression(style.initializer)
      ? style.initializer.expression
      : undefined;
  if (object === undefined || !ts.isObjectLiteralExpression(object))
    return ["the chip's style is no object written in place"];
  const found: string[] = [];
  const shrink = object.properties.filter(
    (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyName(p.name) === "flexShrink",
  );
  if (shrink.map((p) => p.initializer.getText()).join() !== "0")
    found.push(`the chip's flexShrink: ${shrink.map((p) => p.initializer.getText()).join() || "none"}`);
  // Nothing in the chip lets its words wrap or shrink back: no other flexShrink, flex or width set inside it.
  const inside = nodesIn(returned).filter(
    (n): n is ts.PropertyAssignment =>
      ts.isPropertyAssignment(n) && /^(flex|flexShrink|flexBasis|width|maxWidth)$/.test(propertyName(n.name) ?? ""),
  );
  for (const p of inside) if (!shrink.includes(p)) found.push(`inside the chip: ${p.getText()}`);
  return found;
}

const SCREEN = readFileSync(join(ROOT, "client", "connections-screen.tsx"), "utf8");

test("N8: a service chip never shrinks or wraps inside itself: its view does not shrink, and nothing inside it shrinks or sizes it", () => {
  assert.deepEqual(chipShrinks(SCREEN), []);
});

test("N8: the chip check reads a name however it is quoted: a quoted flex or width inside the chip, a quoted flexShrink on it", () => {
  const chipView = "<View\n      style={{\n        flexShrink: 0,";
  const chipText =
    "<Text style={{ color: theme.colors.foreground, fontSize: scale.small, lineHeight: scale.smallLine }}>{text}</Text>";
  // Each is the chip's alone, so a change below is made inside the chip.
  for (const shape of [chipView, chipText]) assert.equal(SCREEN.split(shape).length, 2, shape);
  const inText = (style: string) => SCREEN.replace(chipText, chipText.replace("{{ ", `{{ ${style}, `));
  assert.deepEqual(chipShrinks(inText('"flex": 1')), ['inside the chip: "flex": 1']);
  assert.deepEqual(chipShrinks(inText("'maxWidth': 40")), ["inside the chip: 'maxWidth': 40"]);
  assert.deepEqual(chipShrinks(inText('["width"]: 40')), ['inside the chip: ["width"]: 40']);
  assert.deepEqual(chipShrinks(inText("flexShrink: 1")), ["inside the chip: flexShrink: 1"]);
  assert.deepEqual(chipShrinks(SCREEN.replace(chipView, chipView.replace("flexShrink: 0", '"flexShrink": 0'))), []);
  assert.deepEqual(chipShrinks(SCREEN.replace(chipView, chipView.replace("flexShrink: 0", "flexShrink: 1"))), [
    "the chip's flexShrink: 1",
  ]);
});

const HORIZONTAL = /^(padding|margin)(Horizontal|Left|Right|Start|End)?$/;

/**
 * The horizontal paddings and margins set in the named functions of a client file, as written: every object literal
 * in them, a style or a value it is built from.
 */
function horizontalIn(file: string, names: readonly string[]): { inside: string; key: string; value: ts.Expression }[] {
  const code = parseSource(file, readFileSync(join(ROOT, "client", file), "utf8"));
  const out: { inside: string; key: string; value: ts.Expression }[] = [];
  for (const fn of code.statements.filter(ts.isFunctionDeclaration)) {
    const inside = fn.name?.text ?? "";
    if (!names.includes(inside)) continue;
    for (const node of nodesIn(fn)) {
      if (ts.isPropertyAssignment(node) && HORIZONTAL.test(node.name.getText().replace(/["']/g, "")))
        out.push({ inside, key: node.name.getText(), value: node.initializer });
      if (ts.isShorthandPropertyAssignment(node) && HORIZONTAL.test(node.name.text))
        out.push({ inside, key: node.name.text, value: node.name });
    }
  }
  return out;
}

test("N8: the alignment above is the screen's own: the wide row's padding and a More line's padding are the named constants it reads, never a literal", () => {
  const row = horizontalIn("connections-screen.tsx", ["ProjectLine", "MoreDetails"]);
  const facts = horizontalIn("visuals.tsx", ["Facts", "FactLine", "JumpChevron"]);
  // Only these names set a horizontal padding or margin there: the card's padding in the row, the inset of the panel,
  // a line's fill reaching past its text and its padding taking it back, and a pill row's push to the right end.
  const allowed: Record<string, readonly string[]> = {
    ProjectLine: ["card.paddingX"],
    MoreDetails: [],
    Facts: ["inset", '"auto"'],
    FactLine: ["-MORE_BLEED", "MORE_BLEED"],
    JumpChevron: [],
  };
  const wrong = [...row, ...facts]
    .filter((h) => !allowed[h.inside]!.includes(h.value.getText()))
    .map((h) => `${h.inside}: ${h.key}: ${h.value.getText()}`);
  assert.deepEqual(wrong, []);
  // And each is set where the layout above reads it.
  const at = (list: typeof row, inside: string, key: string) =>
    list.filter((h) => h.inside === inside && h.key === key).map((h) => h.value.getText());
  assert.ok(
    at(row, "ProjectLine", "paddingHorizontal").length >= 2,
    "the wide and the compact row take the card's padding",
  );
  assert.match(
    component("ProjectLine"),
    /<View\s+style=\{\{\s*flexDirection: "row",\s*alignItems: "center",\s*gap: cols\.gap,\s*paddingHorizontal: card\.paddingX,\s*paddingVertical: card\.paddingY,\s*minHeight: card\.minHeight,?\s*\}\}\s*>/,
  );
  const project = functionIn("client/connections-screen.tsx", "ProjectLine");
  assert.deepEqual(initializers(project, "shape").map(printed), ['compact ? "compact" : "wide"']);
  assert.deepEqual(initializers(project, "card").map(printed), ["PROJECT_CARD[shape]"]);
  assert.match(component("MoreDetails"), /inset=\{card\.paddingX\}/);
  assert.deepEqual(at(facts, "Facts", "marginHorizontal"), ["inset"]);
  assert.deepEqual(at(facts, "FactLine", "marginHorizontal"), ["-MORE_BLEED"]);
  assert.deepEqual(at(facts, "FactLine", "paddingHorizontal"), ["MORE_BLEED"]);
  // The check finds a literal however it is set: the counter-check's 8 on a More line and 24 on the wide row.
  const literal = (h: { value: ts.Expression }) => nodesIn(h.value).some((n) => ts.isNumericLiteral(n));
  assert.equal([...row, ...facts].filter(literal).length, 0);
});
