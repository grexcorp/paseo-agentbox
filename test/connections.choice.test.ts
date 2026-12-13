// The List | Map switch of the Connections tab (client/connections-choice.ts, `deviceSettings` in client/nav.tsx):
// invariant N12.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shownView, type ConnectionsView } from "../client/connections-choice";
import { deviceSettings, deviceValue } from "../client/nav";
import { mapWidth } from "../client/connections-layout";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { component } from "./connections.fixtures";

test("N12: compact always shows the list, whatever was chosen; wide shows the choice", () => {
  for (const chosen of ["list", "map"] as ConnectionsView[]) assert.equal(shownView(chosen, true), "list");
  assert.equal(shownView("list", false), "list");
  assert.equal(shownView("map", false), "map");
});

test("N12: a map wider than the tab shows the list, and says so in one plain sentence", () => {
  assert.equal(shownView("map", false, false), "list");
  assert.equal(shownView("map", false, true), "map");
  assert.equal(CONNECTION_TEXTS.tooMany, "Too many to draw here; this is the list.");
  // Twenty accounts and forty services do not fit a usual settings page (about 1000 px); a few do.
  assert.ok(mapWidth(20, 40) > 1100, String(mapWidth(20, 40)));
  assert.ok(mapWidth(4, 8) <= 900, String(mapWidth(4, 8)));
  const tab = component("Connections");
  assert.match(tab, /const fits = width === null \|\| width >= mapWidth\(model\.accounts\.length, model\.entries\?\.length \?\? 0\);/);
  assert.match(tab, /const shown = shownView\(views\.chosen, compact, fits\);/);
  assert.match(tab, /\{!compact && views\.chosen === "map" && shown === "list" \? \(/);
  // Said as the tab's other one-sentence notices are, above the list, not as a quiet line.
  assert.match(tab, /<NoticeCard text=\{CONNECTION_TEXTS\.tooMany\} theme=\{theme\} look=\{look\} \/>/);
  assert.ok(tab.indexOf("CONNECTION_TEXTS.tooMany") < tab.indexOf('accessibilityRole="tablist"'), "the sentence comes before the list");
  assert.match(tab, /<NoticeCard key=\{notice\.key\} text=\{notice\.text\} hint=\{notice\.hint\} jump=\{notice\.jump\}/);
  const card = component("NoticeCard");
  assert.match(card, /<AttentionCard theme=\{theme\} lines="strong" tone="warning">/);
  assert.match(card, /<Text style=\{\{ color: theme\.colors\.foreground, fontSize: BASE, lineHeight: BASE_LINE \}\}>\{text\}<\/Text>/);
});

test("N12: the choice is kept on this device only, and an older document (no field, a wrong value) reads as the list", () => {
  assert.equal(deviceSettings.scope, "device");
  assert.equal(deviceValue({}, "connectionsView"), "list");
  for (const wrong of ["grid", "", "MAP", 3, null, ["map"], { view: "map" }]) assert.equal(deviceValue({ connectionsView: wrong }, "connectionsView"), "list", String(wrong));
  assert.equal(deviceValue({ connectionsView: "map" }, "connectionsView"), "map");
});
