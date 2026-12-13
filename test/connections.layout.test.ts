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
  GLYPH,
  moreValues,
  PAGE_PADDING,
  PHONE,
  PROJECT_CARD,
  SERVICE_WORDS,
  SMALL_PHONE,
  WIDE_MIN,
} from "../client/connections-layout";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { MORE_LABEL } from "../client/shapes";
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

test("O1: a wide row's More lines start their values at the row's first column (the box, or the account without a box column), from one width", () => {
  const wide = COLUMNS.wide;
  const all = { box: true, account: true, services: true };
  // From the row's first column to the end of its content: the columns, the gaps after them and More / Less. The title
  // takes the rest, as the label of a More line does, so the value stands where the row's column starts.
  assert.equal(moreValues(all), wide.box + wide.account + wide.services + 3 * wide.gap + wide.toggle);
  assert.equal(moreValues({ box: false, account: true, services: true }), wide.account + wide.services + 2 * wide.gap + wide.toggle);
  assert.equal(moreValues({ box: true, account: false, services: false }), wide.box + wide.gap + wide.toggle);
  // At the narrowest wide row the label gets what the title gets, which holds every label of More, at least MORE_LABEL.
  const content = WIDE_MIN - 2 * (PROJECT_CARD.wide.paddingX + CARD_EDGE);
  assert.equal(content - moreValues(all)! - wide.gap, wide.title);
  assert.ok(wide.title >= MORE_LABEL);
  for (const label of [CONNECTION_TEXTS.box, CONNECTION_TEXTS.claude, CONNECTION_TEXTS.services]) assert.ok(label.length * GLYPH <= wide.title, label);
  // A row without any column has no column to start at: its More keeps the label column of MORE_LABEL.
  assert.equal(moreValues({ box: false, account: false, services: false }), null);
});
