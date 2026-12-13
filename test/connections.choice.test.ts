// The List | Map switch of the Connections tab (client/connections-choice.ts, `deviceSettings` in client/nav.tsx):
// invariant N12.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { shownView, withView, type ConnectionsLook } from "../client/connections-choice";
import { deviceSettings } from "../client/nav";
import { params } from "./connections.fixtures";

const parse = (values: unknown) => deviceSettings.schema.parse(values);

test("N12: compact always shows the list, whatever was chosen; wide shows the choice", () => {
  for (const chosen of ["list", "map"] as ConnectionsLook[]) assert.equal(shownView(chosen, true), "list");
  assert.equal(shownView("list", false), "list");
  assert.equal(shownView("map", false), "map");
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
