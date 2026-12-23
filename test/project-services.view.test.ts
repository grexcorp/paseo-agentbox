// What the Agent Vault tab says of a project's services, and what its switch to the defaults may take away
// (client/bundle-picker-view.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import ts from "typescript";
import { followDefaults, ownListLoss, serviceLines } from "../client/bundle-picker-view";
import { CatalogIndex } from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings";
import { updateChanged } from "../client/settings-update";
import { propertyOptions } from "./property";
import { functionIn, initializers, jsxIn, nodesIn, printed } from "./source-code";

const service = (name: string, bundles: string[] = []): CatalogService => ({
  name,
  type: "http",
  description: null,
  hostPattern: `${name}.example.com`,
  allowedMethods: null,
  allowedPathPrefixes: null,
  bundles,
});

const CATALOG = new CatalogIndex([
  service("github", ["dev"]),
  service("npm", ["dev"]),
  service("messages"),
  service("search"),
]);

const withLists = (defaultServices: string[], assignments: Record<string, string[]>): Settings => ({
  ...DEFAULT_SETTINGS,
  defaultServices,
  assignments,
});

/** A settings document that counts its writes, as the screens write one. */
function store(values: Settings) {
  const doc = { values, writes: 0 };
  const update = async (change: (v: Settings) => Settings) => {
    const next = change(doc.values);
    if (next !== doc.values) doc.writes++;
    doc.values = next;
    return true;
  };
  return { doc, write: (change: Parameters<typeof updateChanged<Settings>>[1]) => updateChanged(update, change, "") };
}

test("Use the defaults: a list that differs is never deleted without the confirmation of what goes; it writes nothing and says why", async () => {
  const lists = fc.uniqueArray(fc.constantFrom("bundle:dev", "github", "npm", "messages", "search", "gone"));
  await fc.assert(
    fc.asyncProperty(lists, lists, async (own, defaults) => {
      const { doc, write } = store(withLists(defaults, { shop: own }));
      const before = doc.values;
      const differs = [...own].sort().join() !== [...defaults].sort().join();
      const said = await write((v) => followDefaults(v, "shop", null, CATALOG));
      if (differs) {
        assert.equal(doc.values, before);
        assert.equal(doc.writes, 0);
        assert.notEqual(said, null);
      } else assert.deepEqual([doc.values.assignments, said], [{}, null]);
      const loss = ownListLoss(before, "shop", CATALOG);
      assert.equal(loss !== null, differs);
      if (loss === null) return;
      // Confirmed as shown, it goes, and only this project's.
      assert.equal(await write((v) => followDefaults(v, "shop", loss, CATALOG)), null);
      assert.deepEqual(doc.values, { ...before, assignments: {} });
    }),
    propertyOptions({ seed: 20261223, numRuns: 300 }),
  );
});

test("Use the defaults: the question names the services that go and those that come, and a list changed since it was asked is kept", async () => {
  const { doc, write } = store(withLists(["bundle:dev"], { shop: ["messages", "github"], blog: ["search"] }));
  const seen = ownListLoss(doc.values, "shop", CATALOG);
  assert.deepEqual(seen, { own: ["github", "messages"], goes: ["messages"], comes: ["npm"] });
  const loss = (defaults: string[], own: string[], catalog: CatalogIndex<CatalogService> | null = CATALOG) => {
    const { goes, comes } = ownListLoss(withLists(defaults, { shop: own }), "shop", catalog)!;
    return { goes, comes };
  };
  // An empty list is a list of its own: it says none, and the defaults would bring some.
  assert.deepEqual(loss(["search"], []), { goes: [], comes: ["search"] });
  // The same services by other entries: nothing falls away, but the list still goes.
  assert.deepEqual(loss(["bundle:dev"], ["github", "npm"]), { goes: [], comes: [] });
  // Without a readable catalog the entries themselves are named.
  assert.deepEqual(loss(["bundle:dev"], ["github", "messages"], null), {
    goes: ["github", "messages"],
    comes: ["bundle dev"],
  });
  // What is not granted right now goes with the list too, unless the defaults hold it as well; it is nothing they bring.
  assert.deepEqual(loss([], ["bundle:deploy"]), { goes: ["bundle deploy (not granted any more)"], comes: [] });
  assert.deepEqual(loss(["bundle:deploy", "old"], ["bundle:deploy", "github"]), { goes: ["github"], comes: [] });
  // The same names by another list: the whole bundle also gives what is added to it later, so it is asked about anew.
  const single = store(withLists(["search"], { shop: ["github", "npm"] }));
  const asked = ownListLoss(single.doc.values, "shop", CATALOG)!;
  single.doc.values = withLists(["search"], { shop: ["bundle:dev"] });
  const whole = ownListLoss(single.doc.values, "shop", CATALOG)!;
  assert.deepEqual([whole.goes, whole.comes], [asked.goes, asked.comes]);
  assert.match((await single.write((v) => followDefaults(v, "shop", asked, CATALOG))) ?? "", /changed meanwhile/);
  assert.equal(single.doc.writes, 0);
  // Another app changed the list since the question: what it did not name does not go.
  for (const now of [
    ["github", "messages", "search"],
    ["github", "messages", "bundle:deploy"],
    ["github", "messages", "npm"],
  ]) {
    doc.values = withLists(["bundle:dev"], { shop: now, blog: ["search"] });
    assert.match((await write((v) => followDefaults(v, "shop", seen, CATALOG))) ?? "", /changed meanwhile/);
    assert.deepEqual([doc.writes, doc.values.assignments.shop], [0, now]);
  }
});

test("Use the defaults: the switch has one way to delete a list, the one that wants what the question named, and only the question's button hands it that", () => {
  const editor = functionIn("client/project-services.tsx", "ProjectServicesEditor");
  const calls = (name: string) =>
    nodesIn(editor)
      .filter((n) => ts.isCallExpression(n) && printed(n.expression) === name)
      .map(printed);
  assert.deepEqual(calls("followDefaults"), ["followDefaults(v, projectId, seen, catalog)"]);
  for (const other of ["setAssignment", "withoutAssignments"]) assert.deepEqual(calls(other), [], other);
  assert.deepEqual(calls("follow"), ["follow(null)", "follow(loss)"]);
  assert.deepEqual(
    jsxIn(editor, "DefaultsQuestion").map((q) => [q.attributes.get("loss"), q.attributes.get("write")]),
    [["loss", "() => follow(loss)"]],
  );
});

test("Use the defaults: the question tells what goes by the last list Infisical gave, also while it can't be read, and names all of it", () => {
  const editor = functionIn("client/project-services.tsx", "ProjectServicesEditor");
  assert.deepEqual(initializers(editor, "catalog").map(printed), ["services.length === 0 ? null : services"]);
  const facts = jsxIn(functionIn("client/project-services.tsx", "DefaultsQuestion"), "DialogFacts");
  assert.match(facts[0]!.attributes.get("facts") ?? "", /value: goes\.join\(", "\) \|\| "Nothing falls away"/);
});

test("a project's row names its services and nothing else, those not granted any more apart, and says when it has none", () => {
  const line = serviceLines(CATALOG);
  assert.deepEqual(line([]), { text: "No services yet" });
  assert.deepEqual(line(["bundle:dev", "messages"]), { look: null, text: "github, messages, npm" });
  assert.deepEqual(line(["github", "old"]), { look: "old not granted any more", text: "github" });
  assert.deepEqual(line(["bundle:gone", "old"]), { look: "old, bundle gone not granted any more", text: null });
  assert.deepEqual(serviceLines(null)(["bundle:dev", "npm"]), { text: "bundle dev, npm" });
  // Projects with the same list share one line, so a thousand that follow the defaults cost one run of the list.
  assert.equal(line(["bundle:dev", "messages"]), line(["bundle:dev", "messages"]));
  // Many are counted, so a row stays a row.
  const many = Array.from({ length: 12 }, (_, i) => `service-${String(i).padStart(2, "0")}`);
  const text = serviceLines(many.map((name) => service(name)))(many).text ?? "";
  assert.match(text, /^service-00, .*service-07 and 4 more$/);
});
