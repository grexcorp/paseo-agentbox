// The List | Map switch of the Connections tab (client/connections-choice.ts, `deviceSettings` in client/nav.tsx):
// invariant N12.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { shownView, type ConnectionsView } from "../client/connections-choice";
import { deviceSettings, deviceValue } from "../client/nav";
import { mapWidth } from "../client/connections-layout";
import { typeScale } from "../client/type-scale";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import {
  commentedOut,
  functionIn,
  initializers,
  jsx,
  jsxIn,
  nodesIn,
  objectOf,
  printed,
  returnedJsx,
} from "./source-code";
import { ROOT } from "./sources";

test("N12: compact always shows the list, whatever was chosen; wide shows the choice", () => {
  for (const chosen of ["list", "map"] as ConnectionsView[]) assert.equal(shownView(chosen, true), "list");
  assert.equal(shownView("list", false), "list");
  assert.equal(shownView("map", false), "map");
});

/**
 * N12's check of the screen, on its code or other code (the mutations), read as the compiler parses it (CONTRIBUTING.md,
 * "Known classes"): a comment or a string is no code to it, an attribute counts by its name and a value as the compiler
 * prints it.
 */
function noticeCheck(screen: string): void {
  const file = "client/connections-screen.tsx";
  const tab = functionIn(file, "Connections", screen);
  // At Paseo's Interface size, from the counts alone (accounts, services, drawn routes: `mapLeast`), against the tab's measured width.
  assert.deepEqual(
    ["scale", "fits", "shown"].map((name) => initializers(tab, name).map(printed)),
    [
      ["typeScale(theme.fontSize)"],
      ["width === null || width >= mapLeast(model, scale)"],
      ["shownView(views.chosen, compact, fits)"],
    ],
  );
  // Said as the tab's other one-sentence notices are, above the list, not as a quiet line.
  const said = nodesIn(tab).filter(
    (n): n is ts.ConditionalExpression =>
      ts.isConditionalExpression(n) &&
      printed(n.condition) === '!compact && views.chosen === "map" && shown === "list"',
  );
  assert.deepEqual(
    said.map((n) => [...jsx(n.whenTrue).attributes]),
    [
      [
        ["text", "CONNECTION_TEXTS.tooMany"],
        ["theme", "theme"],
        ["look", "look"],
      ],
    ],
  );
  assert.deepEqual(
    said.map((n) => jsx(n.whenTrue).tag),
    ["NoticeCard"],
  );
  const tablists = jsxIn(tab).filter((e) => e.attributes.get("accessibilityRole") === '"tablist"');
  assert.equal(tablists.length, 1);
  assert.ok(said[0]!.pos < tablists[0]!.node.pos, "the sentence comes before the list");
  const notices = jsxIn(tab, "NoticeCard").filter((n) => n.attributes.has("key"));
  assert.deepEqual(
    notices.map((n) => ["key", "text", "hint", "jump"].map((name) => n.attributes.get(name))),
    [["notice.key", "notice.text", "notice.hint", "notice.jump"]],
  );
  const card = functionIn(file, "NoticeCard", screen);
  assert.deepEqual(
    returnedJsx(card).map((root) => [root.tag, ...root.attributes]),
    [["AttentionCard", ["theme", "theme"], ["lines", '"strong"'], ["tone", '"warning"']]],
  );
  // The sentence's column wraps the jump under it from a width that grows with its text.
  const column = jsxIn(card, "View").filter(
    (v) => v.children[0] === "<Text>" && v.elements[0]!.children[0] === "{text}",
  );
  assert.deepEqual(
    column.map((v) => objectOf(v.values.get("style")).get("flexBasis")),
    ["look.scale.px(220)"],
  );
  const text = jsxIn(card, "Text").filter((t) => JSON.stringify(t.children) === '["{text}"]');
  assert.deepEqual(
    text.map((t) => [...objectOf(t.values.get("style"))]),
    [
      [
        ["color", "theme.colors.foreground"],
        ["fontSize", "look.scale.base"],
        ["lineHeight", "look.scale.baseLine"],
      ],
    ],
  );
}

test("N12's check of the screen reads code, not text: a rule kept only in a comment and replaced fails it", () => {
  const screen = readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8");
  noticeCheck(screen);
  const line = "const fits = width === null || width >= mapLeast(model, scale);";
  assert.throws(() => noticeCheck(commentedOut(screen, line, "const fits = true;")), assert.AssertionError);
});

test("N12: a map wider than the tab shows the list, and says so in one plain sentence", () => {
  assert.equal(shownView("map", false, false), "list");
  assert.equal(shownView("map", false, true), "map");
  assert.equal(CONNECTION_TEXTS.tooMany, "Too many to draw here; this is the list.");
  // At Paseo's default size, twenty accounts and forty services do not fit a usual settings page (about 1000 px); a few do.
  const one = typeScale(undefined);
  assert.ok(mapWidth(20, 40, one) > 1100, String(mapWidth(20, 40, one)));
  assert.ok(mapWidth(4, 8, one) <= 900, String(mapWidth(4, 8, one)));
  noticeCheck(readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8"));
});

test("N12: the choice is kept on this device only, and an older document (no field, a wrong value) reads as the list", () => {
  assert.equal(deviceSettings.scope, "device");
  assert.equal(deviceValue({}, "connectionsView"), "list");
  for (const wrong of ["grid", "", "MAP", 3, null, ["map"], { view: "map" }])
    assert.equal(deviceValue({ connectionsView: wrong }, "connectionsView"), "list", String(wrong));
  assert.equal(deviceValue({ connectionsView: "map" }, "connectionsView"), "map");
});
