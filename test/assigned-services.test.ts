// A project's services as one flat list (client/assigned-services-view.ts): what each switch shows and what a press on it
// writes, against the rules of the assignment (shared/assignment.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  assignedView,
  changeDefaultServices,
  changeProjectServices,
  changeServices,
  chosenLine,
  USE_INSTEAD,
  type AssignedView,
  type ServiceChange,
} from "../client/assigned-services-view";
import { MAX_PREFER_ROWS } from "../client/bundle-picker-view";
import type { RowLine } from "../client/list";
import {
  bundleEntry,
  bundleOf,
  CatalogIndex,
  describeSwitchOnClash,
  expandEntries,
  isBundleEntry,
  preferService,
  setSingleService,
  setWholeBundle,
  switchOnClash,
} from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import { settingsSchema } from "../shared/settings";
import { propertyOptions } from "./property";

const NAMES = ["s0", "s1", "s2", "s3", "s4", "s5", "s6"];
const BUNDLES = ["b0", "b1", "b2"];
const HOSTS = ["a.example", "b.example", "c.example", "d.example", "e.example", "f.example"];

const service = (name: string, bundles: string[] = [], hostPattern = `${name}.example`): CatalogService => ({
  name,
  type: "http",
  description: null,
  hostPattern,
  allowedMethods: null,
  allowedPathPrefixes: null,
  bundles,
});

const memberArb = (name: fc.Arbitrary<string>): fc.Arbitrary<CatalogService> =>
  fc
    .record({
      name,
      bundles: fc.uniqueArray(fc.constantFrom(...BUNDLES), { maxLength: 2 }),
      hosts: fc.uniqueArray(fc.constantFrom(...HOSTS), { minLength: 1, maxLength: 2 }),
    })
    .map(({ name: of, bundles, hosts }) => service(of, bundles, hosts.join(", ")));
/** A catalog as the server gives it: each name once, sorted by name. */
const catalogArb = fc
  .uniqueArray(memberArb(fc.constantFrom(...NAMES)), { selector: (s) => s.name, maxLength: NAMES.length })
  .map((list) => list.sort((a, b) => a.name.localeCompare(b.name)));
const entriesArb = fc.uniqueArray(fc.constantFrom(...NAMES, "gone", ...[...BUNDLES, "gone"].map(bundleEntry)), {
  maxLength: 6,
});

/** Every change a press on the list can make, as its rows offer it. */
function offered(view: AssignedView): ServiceChange[] {
  return [
    ...view.services.flatMap((row): ServiceChange[] => [
      ...(row.locked ? [] : [{ kind: row.on ? "off" : "on", service: row.service } as const]),
      ...(row.use === null ? [] : [{ kind: "use", service: row.service } as const]),
    ]),
    ...view.bundles.flatMap((row): ServiceChange[] =>
      row.locked ? [] : [{ kind: row.whole ? "none" : "whole", bundle: row.bundle }],
    ),
    ...view.gone.map((row): ServiceChange => ({ kind: "remove", entry: row.entry })),
  ];
}

const granted = (entries: readonly string[], index: CatalogIndex) => new Set(expandEntries(entries, index).services);
const sorted = (entries: Iterable<string>) => [...new Set(entries)].sort();

test("A12: each service of the catalog is one switch, on exactly where a new session gets it, and one that can't be switched on says which service is in its way", () => {
  fc.assert(
    fc.property(catalogArb, entriesArb, (catalog, entries) => {
      const index = new CatalogIndex(catalog);
      const view = assignedView(index, entries);
      const reached = granted(entries, index);
      assert.deepEqual(
        view.services.map((row) => [row.service, row.on]),
        catalog.map((s) => [s.name, reached.has(s.name)]),
      );
      assert.deepEqual([view.chosen, view.total], [reached.size, catalog.length]);
      for (const row of view.services) {
        const clash = switchOnClash(entries, row.service, index);
        assert.equal(row.locked, clash !== null, row.service);
        const said = `${row.line.look ?? ""} ${row.line.text ?? ""}`;
        if (clash !== null)
          assert.ok(
            clash.with.some((name) => said.includes(name)),
            said,
          );
        // What a whole bundle leaves out can be taken all the same, and only that.
        assert.equal(row.use !== null, clash?.leftOut === true, row.service);
      }
      // What is assigned and not granted is no switch that is on: a row of its own says so.
      assert.deepEqual(
        view.gone.map((row) => row.entry),
        expandEntries(entries, index).dropped,
      );
      const whole = new Set(entries.filter(isBundleEntry).map(bundleOf));
      assert.deepEqual(
        view.bundles.map((row) => [row.bundle, row.whole]),
        sorted(catalog.flatMap((s) => s.bundles)).map((bundle) => [bundle, whole.has(bundle)]),
      );
    }),
    propertyOptions({ seed: 20261228, numRuns: 2000 }),
  );
});

test("A12: a press writes exactly what the assignment's rules make of the list as saved by then", () => {
  fc.assert(
    fc.property(catalogArb, entriesArb, entriesArb, (catalog, shown, latest) => {
      const index = new CatalogIndex(catalog);
      const rules = (change: ServiceChange): readonly string[] => {
        switch (change.kind) {
          case "on":
            return setSingleService(latest, change.service, true, index);
          case "off":
            return setSingleService(latest, change.service, false, index);
          case "use":
            return switchOnClash(latest, change.service, index)?.leftOut === true
              ? preferService(latest, change.service, index)
              : latest;
          case "whole":
            return setWholeBundle(latest, change.bundle, true, index);
          case "none":
            return setWholeBundle(latest, change.bundle, false, index);
          case "remove":
            return latest.filter((entry) => entry !== change.entry);
        }
      };
      for (const change of offered(assignedView(index, shown))) {
        const made = changeServices(latest, change, index);
        assert.deepEqual(sorted(made.entries), sorted(rules(change)), JSON.stringify(change));
        assert.deepEqual(made.clash, change.kind === "on" ? switchOnClash(latest, change.service, index) : null);
      }
    }),
    propertyOptions({ seed: 20261229, numRuns: 1500 }),
  );
});

test("A12: a press refused for a clash writes nothing, so a project that follows the defaults still does; any other is saved as the project's own list, or as the defaults", () => {
  fc.assert(
    fc.property(catalogArb, entriesArb, entriesArb, fc.boolean(), (catalog, shown, latest, follows) => {
      const index = new CatalogIndex(catalog);
      const saved = settingsSchema.parse(
        follows ? { defaultServices: latest } : { assignments: { p1: latest, p2: ["s1"] } },
      );
      for (const change of offered(assignedView(index, shown))) {
        const { entries, clash } = changeServices(latest, change, index);
        const project = changeProjectServices(saved, "p1", change, index);
        const defaults = changeDefaultServices({ ...saved, defaultServices: latest }, change, index);
        if (clash === null) {
          assert.deepEqual([project.problem, project.values.assignments.p1], [null, sorted(entries)]);
          assert.deepEqual([defaults.problem, defaults.values.defaultServices], [null, entries]);
          assert.deepEqual({ ...project.values, assignments: {} }, { ...saved, assignments: {} });
        } else {
          assert.equal(project.values, saved);
          assert.deepEqual([project.problem, defaults.problem], Array(2).fill(describeSwitchOnClash(clash)));
          assert.deepEqual(defaults.values.defaultServices, latest);
        }
      }
    }),
    propertyOptions({ seed: 20270101, numRuns: 1000 }),
  );
});

test("A12: a press changes the service it stands at, and takes another away only for one a whole bundle then gives its host to; a bundle is taken apart only by switching off one of its services", () => {
  fc.assert(
    fc.property(catalogArb, entriesArb, (catalog, entries) => {
      const index = new CatalogIndex(catalog);
      const before = granted(entries, index);
      const whole = entries.filter(isBundleEntry);
      for (const change of offered(assignedView(index, entries))) {
        const { entries: next } = changeServices(entries, change, index);
        const after = granted(next, index);
        const at = JSON.stringify([change, next]);
        if (change.kind === "on" || change.kind === "off") {
          assert.equal(after.has(change.service), change.kind === "on", at);
          // Another one goes only where the rules of a whole bundle give its host to a service that came with this press.
          const { leftOut } = expandEntries(next, index);
          for (const name of before)
            if (name !== change.service && !after.has(name))
              assert.ok(
                change.kind === "off" &&
                  leftOut.some((l) => l.service === name && after.has(l.with) && !before.has(l.with)),
                `${name} stays: ${at}`,
              );
        }
        const gone = whole.filter((entry) => !next.includes(entry));
        const mayGo =
          change.kind === "off"
            ? whole.filter((entry) => index.members(bundleOf(entry)).some((s) => s.name === change.service))
            : change.kind === "none"
              ? [bundleEntry(change.bundle)]
              : change.kind === "remove"
                ? [change.entry]
                : [];
        assert.deepEqual(
          gone,
          whole.filter((entry) => mayGo.includes(entry)),
          at,
        );
      }
    }),
    propertyOptions({ seed: 20261230, numRuns: 1500 }),
  );
});

test("A12: a service added to an assigned bundle later comes by itself, unless a service that is on has its host", () => {
  fc.assert(
    fc.property(catalogArb, entriesArb, fc.constantFrom(...BUNDLES), (catalog, entries, bundle) => {
      const list = sorted([...entries, bundleEntry(bundle)]);
      const later = [...catalog, service("s9", [bundle], "later.example")];
      const view = assignedView(later, list);
      assert.equal(view.services.find((row) => row.service === "s9")?.on, true);
      // Beside it nothing changes, and nothing was written for it.
      const known = assignedView(catalog, list);
      assert.deepEqual(
        view.services.filter((row) => row.service !== "s9").map((row) => [row.service, row.on]),
        known.services.map((row) => [row.service, row.on]),
      );
    }),
    propertyOptions({ seed: 20261231, numRuns: 500 }),
  );
});

/** How long a line is without the names someone gave (L27). */
const length = (line: RowLine, given: readonly string[]) => {
  let said = [line.look, line.text].filter((part) => part).join(" · ");
  for (const name of [...given].sort((a, b) => b.length - a.length)) said = said.replaceAll(name, "");
  return said.length;
};

test("the flat list says where a service comes from, what switching it off does to its bundle, and what a whole bundle leaves out", () => {
  const catalog = [
    service("chat"),
    service("github", ["dev"]),
    service("mirror", ["dev"], "npm.example"),
    service("npm", ["dev", "web"]),
  ];
  const view = assignedView(catalog, ["bundle:dev", "npm", "old", "bundle:past"]);
  const line = (name: string) => view.services.find((row) => row.service === name)!.line;
  assert.deepEqual(line("chat"), { text: "chat.example" });
  assert.deepEqual(line("github"), { text: "From the whole bundle dev. Off picks the rest one by one." });
  assert.deepEqual(line("mirror"), { look: "Left out: shares npm.example:443 with npm" });
  assert.equal(
    view.services.find((row) => row.service === "mirror")!.use,
    "Takes mirror as a single service; removes npm from this list; npm is then left out",
  );
  assert.deepEqual(view.bundles, [
    {
      bundle: "dev",
      whole: true,
      locked: false,
      line: { look: null, text: "2 of 3 services usable, and what is added to it later" },
    },
    {
      bundle: "web",
      whole: false,
      locked: false,
      line: { look: null, text: "1 service, and what is added to it later" },
    },
  ]);
  assert.deepEqual(
    view.gone.map((row) => [row.title, row.line.look]),
    [
      ["old", "Not granted any more"],
      ["Bundle past", "Not granted any more"],
    ],
  );
  assert.deepEqual(assignedView(catalog, ["npm"]).services.find((row) => row.service === "mirror")!.line, {
    text: "Shares npm.example:443 with npm; one session can't hold both",
  });
  assert.equal(assignedView(catalog, ["npm"]).bundles[0]!.line.look, "Leaves out mirror: its host is taken");
  const given = [...catalog.map((s) => s.name), "dev", "web", "npm.example:443", "chat.example"];
  for (const entries of [[], ["npm"], ["bundle:dev", "npm"], ["bundle:dev", "bundle:web"]]) {
    const { services, bundles, gone } = assignedView(catalog, entries);
    for (const row of [...services, ...bundles, ...gone]) assert.ok(length(row.line, given) <= 80, JSON.stringify(row));
  }
});

test("a bundle whose name can't be stored is picked service by service, and the first 10 left out can be taken instead", () => {
  const long = "x".repeat(500);
  const [row] = assignedView([service("a", [long])], []).bundles;
  assert.equal(row!.locked, true);
  assert.match(row!.line.look ?? "", /can't be stored; pick its services one by one/);
  const many = Array.from({ length: 13 }, (_, i) => service(`m${String(i).padStart(2, "0")}`, ["b"], "one.example"));
  const view = assignedView(many, ["bundle:b"]);
  assert.equal(view.services.filter((one) => one.use !== null).length, MAX_PREFER_ROWS);
  assert.equal(view.more, `2 more services left out. “${USE_INSTEAD}” is offered for the first 10.`);
});

test("the row of a project's services says how many of the host's it gets, that they are the defaults', and what is not granted any more", () => {
  const catalog = ["github", "messages", "npm", "openai"].map((name) => service(name));
  const line = (entries: string[], defaults = false) => chosenLine(assignedView(catalog, entries), entries, defaults);
  assert.deepEqual(line(["github", "messages", "npm"]), { look: null, text: "3 of 4 chosen" });
  assert.deepEqual(line(["github", "old"], true), {
    look: "1 not granted any more",
    text: "1 of 4 chosen · the defaults",
  });
  assert.deepEqual(chosenLine(null, ["bundle:dev", "github"], false), { text: "bundle dev, github" });
  assert.deepEqual(chosenLine(null, [], true), { text: "None chosen · the defaults" });
});
