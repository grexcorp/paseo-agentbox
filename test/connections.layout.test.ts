// The fixed columns of the Connections tab's rows by projects (client/connections-layout.ts): invariant N8.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { BOX_TEXTS } from "../client/boxes-texts";
import { connectionsView, START } from "../client/connections-list";
import {
  BOX_WORDS,
  CARD_EDGE,
  COLUMNS,
  type ColumnSet,
  COMPACT_BUDGET,
  GLYPH,
  moreColumns,
  type MoreColumns,
  PAGE_PADDING,
  PHONE,
  PROJECT_CARD,
  SERVICE_WORDS,
  SMALL_PHONE,
  WIDE_MIN,
} from "../client/connections-layout";
import { connectionsModel } from "../client/connections-model";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { MORE_BLEED, MORE_CHEVRON, MORE_GAP, MORE_LABEL } from "../client/shapes";
import { MAX_ENTRIES } from "../shared/settings";
import { component, INPUTS } from "./connections.fixtures";
import { nodesIn, parseSource } from "./source-code";
import { ROOT } from "./sources";

const longest = (words: readonly string[]) => Math.max(...words.map((w) => w.length));
const inner = (set: ColumnSet) => set.box + set.account + set.services + 2 * set.gap;

test("N8: on a phone, the second line of a row (box, account, services) fits a 360 px phone, and the account gets all the width the others leave", () => {
  // Measured in the app: on a 390 px phone the search field starts at x=16 and is 358 px wide.
  assert.deepEqual([PHONE, PAGE_PADDING, PHONE - 2 * PAGE_PADDING], [390, 16, 358]);
  // A row loses the page's padding, then the card's padding and edge, on each side: 294 px on a 360 px phone.
  assert.equal(SMALL_PHONE, 360);
  assert.equal(COMPACT_BUDGET, SMALL_PHONE - 2 * PAGE_PADDING - 2 * (PROJECT_CARD.compact.paddingX + CARD_EDGE));
  // Box and account keep their widths, so the marks line up; services, the last column, takes the rest of the line
  // and needs only its least width here, so all the width left goes to the account.
  assert.equal(inner(COLUMNS.compact), COMPACT_BUDGET);
  assert.ok(COLUMNS.compact.account > 100, String(COLUMNS.compact.account));
  // Wide, a row is one line from WIDE_MIN on: its padding, a title of at least `title`, the columns and More.
  const wide = COLUMNS.wide;
  assert.equal(WIDE_MIN, 2 * (PROJECT_CARD.wide.paddingX + 1) + wide.title + inner(wide) + wide.gap + wide.toggle + wide.gap);
});

test("N8: in both layouts the box column fits the longest box word with its dot, and the services column the longest services text", () => {
  for (const word of [BOX_TEXTS.running, BOX_TEXTS.stopped, BOX_TEXTS.broken, BOX_TEXTS.noBox, BOX_TEXTS.checking, ...Object.values(BOX_TEXTS.underWay)]) {
    assert.ok(BOX_WORDS.includes(word), word);
  }
  for (const words of [CONNECTION_TEXTS.serviceCount(0), CONNECTION_TEXTS.serviceCount(MAX_ENTRIES), CONNECTION_TEXTS.checking]) {
    assert.ok(SERVICE_WORDS.includes(words), words);
  }
  for (const set of [COLUMNS.wide, COLUMNS.compact]) {
    assert.ok(set.box >= 14 + longest(BOX_WORDS) * GLYPH, String(set.box));
    assert.ok(set.services >= longest(SERVICE_WORDS) * GLYPH, String(set.services));
  }
  // More and Less keep one width, the same in both layouts, so a row never shifts when its word changes.
  assert.equal(COLUMNS.compact.toggle, COLUMNS.wide.toggle);
  assert.ok(COLUMNS.wide.toggle >= 14 + 4 + Math.max(CONNECTION_TEXTS.more.length, CONNECTION_TEXTS.less.length) * GLYPH + 20);
});

test("each project is its own card shaped like a tall pill: the owner's radii, paddings and height, 8 px apart", () => {
  assert.deepEqual(PROJECT_CARD.wide, { radius: 22, paddingX: 20, paddingY: 12, minHeight: 60 });
  assert.deepEqual(PROJECT_CARD.compact, { radius: 20, paddingX: 16, paddingY: 12, minHeight: 60 });
  assert.equal(PROJECT_CARD.gap, 8);
  // Taller than the search field, and round: the radius is at least a third of the height.
  for (const card of [PROJECT_CARD.wide, PROJECT_CARD.compact]) assert.ok(card.radius * 3 >= card.minHeight);
});


/** The columns of a wide row by projects, in the order `ProjectLine` draws them after the title. */
const ORDER = ["box", "account", "services"] as const;
type Column = (typeof ORDER)[number];
type Shown = Record<Column, boolean>;
/** Every row: with and without a box, an account and a services column. */
const ALL_SHOWN: Shown[] = [true, false].flatMap((box) => [true, false].flatMap((account) => [true, false].map((services) => ({ box, account, services }))));
/** The pages the list is seen at: the narrowest wide one, then common widths. */
const PAGES = [WIDE_MIN, 800, 1000, 1200, 1440];

/**
 * Where each column of a wide row starts, from the card's left edge, as `ProjectLine` lays it out: inside the card's
 * edge and its padding (`card.paddingX`, PROJECT_CARD.wide's), More / Less at the right end, each shown column before
 * it with the row's gap, the title taking what is left. The account's mark stands at its column's start.
 */
function rowAt(page: number, shown: Shown): Partial<Record<Column, number>> {
  const wide = COLUMNS.wide;
  let x = page - CARD_EDGE - PROJECT_CARD.wide.paddingX - wide.toggle;
  const at: Partial<Record<Column, number>> = {};
  for (const column of [...ORDER].reverse()) {
    if (!shown[column]) continue;
    x -= wide.gap + wide[column];
    at[column] = x;
  }
  return at;
}

/**
 * A wide More line as `Facts` lays it out in the same card: the panel inset by the card's padding (`inset={card.paddingX}`),
 * the line's fill reaching `MORE_BLEED` past its text, which its padding of `MORE_BLEED` takes back; with columns the
 * values take their width up to the line's right end and the label the rest, without them the label takes
 * `MORE_LABEL`. A jump line keeps the chevron's column (and the gap before it) at the right end; a value's first piece
 * (an account's mark) stands where the values start.
 */
function moreAt(page: number, columns: MoreColumns | null, jump: boolean) {
  const panel = { left: CARD_EDGE + PROJECT_CARD.wide.paddingX, right: page - CARD_EDGE - PROJECT_CARD.wide.paddingX };
  const line = { left: panel.left - MORE_BLEED + MORE_BLEED, right: panel.right + MORE_BLEED - MORE_BLEED };
  const valuesAt = columns === null ? line.left + MORE_LABEL + MORE_GAP : line.right - columns.values;
  return { label: valuesAt - MORE_GAP - line.left, valuesAt, value: line.right - valuesAt - (jump ? MORE_GAP + MORE_CHEVRON : 0), end: line.right };
}

test("N8: in every row, More's values start at the row's account column, without one at the row's first column, without any at MORE_LABEL", () => {
  for (const shown of ALL_SHOWN) {
    const columns = moreColumns(shown);
    const first = shown.account ? "account" : ORDER.find((column) => shown[column]);
    if (first === undefined) {
      assert.equal(columns, null, "a row without columns keeps the label column of MORE_LABEL");
      continue;
    }
    assert.ok(columns !== null, JSON.stringify(shown));
    for (const page of PAGES) {
      const row = rowAt(page, shown);
      for (const jump of [true, false]) {
        const more = moreAt(page, columns, jump);
        // The value's first piece (the account's mark and name, else the box word) stands under the row's column.
        assert.equal(more.valuesAt, row[first], `${page} ${JSON.stringify(shown)}`);
        // The label gets what is before it, at the narrowest wide row too: at least MORE_LABEL.
        assert.ok(more.label >= MORE_LABEL, `${page} ${JSON.stringify(shown)}: ${more.label}`);
      }
    }
  }
  // MORE_LABEL holds every label of More.
  for (const label of [CONNECTION_TEXTS.box, CONNECTION_TEXTS.claude, CONNECTION_TEXTS.services]) assert.ok(label.length * GLYPH <= MORE_LABEL, label);
});

test("N8: a More line without an action runs its value to the panel's right edge; a jump line keeps only the chevron's column", () => {
  for (const shown of ALL_SHOWN) {
    const columns = moreColumns(shown);
    for (const page of PAGES) {
      const plain = moreAt(page, columns, false);
      assert.equal(plain.valuesAt + plain.value, plain.end);
      const jump = moreAt(page, columns, true);
      assert.equal(jump.valuesAt + jump.value + MORE_GAP + MORE_CHEVRON, jump.end);
    }
  }
  // The chevron's column holds the chevron (the row's text size) and nothing else: no jump words.
  assert.equal(MORE_CHEVRON, 14);
});

/** The widest piece of a More fact that never wraps: a box word with its dot, an account's mark and name, a service chip. */
function widestPieces(): { piece: string; width: number }[] {
  const model = connectionsModel(INPUTS);
  const view = connectionsView(model, { ...START, opened: new Set(model.projects.map((p) => p.id)) });
  const pieces: { piece: string; width: number }[] = [];
  for (const row of view.sections.flatMap((s) => s.rows)) {
    if (row.kind !== "project" || row.more === null) continue;
    const { box, account, services } = row.more;
    if (box !== null) pieces.push({ piece: box.value.word, width: (box.value.dot === null ? 0 : 14) + box.value.word.length * GLYPH });
    // The mark (18 px) and the gap after it, then the name, cut to one line; how it is used wraps under it.
    if (account.value !== null) pieces.push({ piece: account.value.name, width: 18 + 6 + account.value.name.length * GLYPH });
    // A chip: its words, its padding (8 px each side) and its edge.
    for (const chip of services.chips) pieces.push({ piece: chip, width: chip.length * GLYPH + 2 * 8 + 2 });
  }
  return pieces;
}

test("N8: with and without a box or services column, at 800 to 1440 px, More's account mark stands at the row's and every value gets the width of the fixtures' widest fact", () => {
  const pieces = widestPieces();
  assert.ok(pieces.some((p) => p.piece === "bundle observability"), JSON.stringify(pieces));
  const widest = Math.max(...pieces.map((p) => p.width));
  for (const shown of ALL_SHOWN.filter((s) => s.account)) {
    const columns = moreColumns(shown);
    for (const page of [800, 1000, 1200, 1440]) {
      const more = moreAt(page, columns, true);
      assert.equal(more.valuesAt, rowAt(page, shown).account, `${page} ${JSON.stringify(shown)}`);
      assert.ok(more.value >= widest, `${page} ${JSON.stringify(shown)}: ${more.value} < ${widest}`);
    }
  }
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
      if (ts.isPropertyAssignment(node) && HORIZONTAL.test(node.name.getText().replace(/["']/g, ""))) out.push({ inside, key: node.name.getText(), value: node.initializer });
      if (ts.isShorthandPropertyAssignment(node) && HORIZONTAL.test(node.name.text)) out.push({ inside, key: node.name.text, value: node.name });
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
  const wrong = [...row, ...facts].filter((h) => !allowed[h.inside]!.includes(h.value.getText())).map((h) => `${h.inside}: ${h.key}: ${h.value.getText()}`);
  assert.deepEqual(wrong, []);
  // And each is set where the layout above reads it.
  const at = (list: typeof row, inside: string, key: string) => list.filter((h) => h.inside === inside && h.key === key).map((h) => h.value.getText());
  assert.ok(at(row, "ProjectLine", "paddingHorizontal").length >= 2, "the wide and the compact row take the card's padding");
  assert.match(component("ProjectLine"), /<View style=\{\{ flexDirection: "row", alignItems: "center", gap: cols\.gap, paddingHorizontal: card\.paddingX, paddingVertical: card\.paddingY, minHeight: card\.minHeight \}\}>/);
  assert.match(component("ProjectLine"), /const card = PROJECT_CARD\[compact \? "compact" : "wide"\];/);
  assert.match(component("MoreDetails"), /inset=\{card\.paddingX\}/);
  assert.deepEqual(at(facts, "Facts", "marginHorizontal"), ["inset"]);
  assert.deepEqual(at(facts, "FactLine", "marginHorizontal"), ["-MORE_BLEED"]);
  assert.deepEqual(at(facts, "FactLine", "paddingHorizontal"), ["MORE_BLEED"]);
  // The check finds a literal however it is set: the counter-check's 8 on a More line and 24 on the wide row.
  const literal = (h: { value: ts.Expression }) => nodesIn(h.value).some((n) => ts.isNumericLiteral(n));
  assert.equal([...row, ...facts].filter(literal).length, 0);
});
