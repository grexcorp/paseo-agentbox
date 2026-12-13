// The fixed columns of the Connections tab's rows by projects (client/connections-layout.ts): invariant N8.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOX_TEXTS } from "../client/boxes-texts";
import {
  BOX_WORDS,
  CARD_EDGE,
  COLUMNS,
  type ColumnSet,
  COMPACT_BUDGET,
  BASE_GLYPH,
  GLYPH,
  MORE_ACTION,
  moreColumns,
  type MoreColumns,
  MORE_VALUE_MIN,
  PAGE_PADDING,
  PHONE,
  PROJECT_CARD,
  SERVICE_WORDS,
  SMALL_PHONE,
  WIDE_MIN,
} from "../client/connections-layout";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { BUTTON, MORE_GAP, MORE_LABEL } from "../client/shapes";
import { MAX_ENTRIES } from "../shared/settings";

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

/** Where a wide row's account column starts, from the content's left edge: the title takes what the columns and More leave. */
function accountColumnAt(content: number, shown: { box: boolean; account: boolean; services: boolean }): number {
  const wide = COLUMNS.wide;
  const columns = [shown.box ? wide.box : null, shown.account ? wide.account : null, shown.services ? wide.services : null].filter((w) => w !== null);
  const title = content - columns.reduce((sum, w) => sum + w, 0) - wide.toggle - (columns.length + 1) * wide.gap;
  return title + wide.gap + (shown.box ? wide.box + wide.gap : 0);
}

/** A More line as `Facts` lays it out with columns: the label takes the rest, a gap, then the values' width to the right end. */
function moreLine(content: number, columns: MoreColumns, action: boolean) {
  const valuesAt = content - columns.values;
  return {
    label: valuesAt - MORE_GAP,
    valueAt: valuesAt,
    value: action ? columns.values - MORE_GAP - columns.action : columns.values,
    actionEnd: action ? valuesAt + columns.values : null,
  };
}

/** The rows whose More lines up with their columns: those with an account and a services column, with a box column or without. */
const SHOWN = [
  { box: true, account: true, services: true },
  { box: false, account: true, services: true },
];

test("N8: a wide row's More lines start their values at the row's account column, so the account's mark and name stand under the row's", () => {
  const wide = COLUMNS.wide;
  const content = (width: number) => width - 2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE);
  for (const shown of SHOWN) {
    const columns = moreColumns(shown)!;
    // One width, from the account column to the row's end: the columns after it, their gaps and More / Less.
    assert.equal(columns.values, wide.account + wide.services + 2 * wide.gap + wide.toggle, JSON.stringify(shown));
    for (const width of [WIDE_MIN, 900, 1440]) {
      const line = moreLine(content(width), columns, true);
      assert.equal(line.valueAt, accountColumnAt(content(width), shown), `${width} ${JSON.stringify(shown)}`);
      // The label gets what is before it, at the narrowest wide row too: at least MORE_LABEL, which holds every label of More.
      assert.ok(line.label >= MORE_LABEL, `${width}: ${line.label}`);
    }
  }
  for (const label of [CONNECTION_TEXTS.box, CONNECTION_TEXTS.claude, CONNECTION_TEXTS.services]) assert.ok(label.length * GLYPH <= MORE_LABEL, label);
  // Without an account column there is nothing to stand under, and without a services column the account column and
  // More leave a value too little room beside a jump: More keeps the label column of MORE_LABEL there, as a row
  // without columns does.
  assert.equal(moreColumns({ box: true, account: false, services: true }), null);
  assert.equal(moreColumns({ box: false, account: false, services: false }), null);
  for (const box of [true, false]) {
    assert.ok(wide.account + wide.gap + wide.toggle - MORE_GAP - MORE_ACTION < MORE_VALUE_MIN);
    assert.equal(moreColumns({ box, account: true, services: false }), null);
  }
});

test("N8: a More line without an action gives its value the width up to the panel's right edge", () => {
  for (const shown of SHOWN) {
    const columns = moreColumns(shown)!;
    for (const width of [WIDE_MIN, 1440]) {
      const content = width - 2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE);
      const line = moreLine(content, columns, false);
      assert.equal(line.valueAt + line.value, content);
    }
  }
});

test("N8: a More line with an action keeps the action column, which holds every jump of More, and every action ends at one right edge", () => {
  const jumps = (["boxes", "claude", "vault"] as const).map((tab) => CONNECTION_TEXTS.openIn(tab));
  for (const shown of SHOWN) {
    const columns = moreColumns(shown)!;
    assert.equal(columns.action, MORE_ACTION);
    for (const width of [WIDE_MIN, 1440]) {
      const content = width - 2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE);
      const line = moreLine(content, columns, true);
      // The value ends a gap before the action column, and the action at the panel's right edge, on every line.
      assert.equal(line.valueAt + line.value + MORE_GAP + columns.action, content);
      assert.equal(line.actionEnd, content);
      assert.ok(line.value >= MORE_VALUE_MIN, `${width}: ${line.value}`);
    }
  }
  // The column fits the longest jump: its words at the button's text size, the chevron and the button's padding.
  for (const jump of jumps) assert.ok(MORE_ACTION >= jump.length * BASE_GLYPH + 2 * (BUTTON.quietPadding + 1) + BUTTON.gap + BUTTON.icon, jump);
});
