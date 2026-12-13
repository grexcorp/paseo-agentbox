// The List | Map switch of the Connections tab (client/connections-choice.ts, `deviceSettings` in client/nav.tsx):
// invariant N12.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { shownView, withView, type ConnectionsLook } from "../client/connections-choice";
import { deviceSettings } from "../client/nav";
import { mapWidth } from "../client/connections-layout";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { component, params } from "./connections.fixtures";

const parse = (values: unknown) => deviceSettings.schema.parse(values);

test("N12: compact always shows the list, whatever was chosen; wide shows the choice", () => {
  for (const chosen of ["list", "map"] as ConnectionsLook[]) assert.equal(shownView(chosen, true), "list");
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
  assert.match(tab, /CONNECTION_TEXTS\.tooMany/);
});

test("N12: the choice is kept on this device only, and an older document (no field, a wrong value) reads as the list", () => {
  assert.equal(deviceSettings.scope, "device");
  assert.equal(parse({}).connectionsView, "list");
  for (const wrong of ["grid", "", "MAP", 3, null, ["map"], { view: "map" }]) assert.equal(parse({ connectionsView: wrong }).connectionsView, "list", String(wrong));
  // The other values of an older document are kept as they were.
  const old = parse({ introDone: true, collapsedGroups: [{ host: "h1", section: "other" }] });
  assert.deepEqual(old, { introDone: true, collapsedGroups: [{ host: "h1", section: "other" }], connectionsView: "list" });
  assert.equal(parse({ ...old, connectionsView: "map" }).connectionsView, "map");
});

test("N12: choosing a view changes that one value of the device settings and nothing else, and reads back as chosen", () => {
  const anyDoc = fc.record(
    {
      introDone: fc.boolean(),
      collapsedGroups: fc.array(fc.record({ host: fc.constantFrom("h1", "h2"), section: fc.constantFrom("other", "g1", "bad id") }), { maxLength: 4 }),
      connectionsView: fc.constantFrom<unknown>("list", "map", "grid", 7),
    },
    { requiredKeys: [] },
  );
  fc.assert(
    fc.property(anyDoc, fc.constantFrom<ConnectionsLook>("list", "map"), (doc, view) => {
      const values = parse(doc);
      const next = withView(values, view);
      assert.deepEqual(next, { ...values, connectionsView: view });
      assert.deepEqual(parse(next), next);
    }),
    params,
  );
});
