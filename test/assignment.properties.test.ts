import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  addSingleService,
  switchServiceOn,
  bundleEntry,
  bundleGroups,
  bundleOf,
  bundleState,
  CatalogIndex,
  describeAssignment,
  describeLeftOut,
  describeSwitchOnClash,
  expandEntries,
  isBundleEntry,
  preferService,
  setSingleService,
  setWholeBundle,
  stillAssigned,
  switchOnClash,
} from "../shared/assignment";
import { conflictsWith, findConflicts, hostKeys, type HostConflict } from "../shared/hosts";
import { MAX_PREFER_ROWS, names, pickerView } from "../client/bundle-picker-view";
import { assignedServices, setAssignment, settingsSchema as vaultSettingsSchema } from "../shared/settings";
import type { CatalogService } from "../shared/rpc";
import { nth } from "./harness";
import { propertyOptions } from "./property";

/*
 * Invariants A1-A7 of the assignment logic, checked over generated catalogs and entry lists. Pools
 * are small so that services often share a host and bundles often overlap. The seed is fixed so a
 * run is reproducible; set FC_SEED and FC_RUNS to explore further.
 *
 * Single entries are never left out, so two of them on one host clash in the session. The picker
 * does not let that happen: A1 and A4 start from lists without such a pair, and A4 switches a
 * service on only when the picker would. A4-stale applies a change the picker decided on the list
 * it shows to another list, as saved meanwhile elsewhere.
 */

const params = propertyOptions({ seed: 20261203, numRuns: 400 });

const SERVICE_POOL = ["s0", "s1", "s2", "s3", "s4", "s5", "s6"];
const BUNDLE_POOL = ["b0", "b1", "b2"];
// Spellings that hostKeys treats as one key ("a.example" = "A.example." = "a.example:443"), and one
// that only looks alike (another port).
const HOST_POOL = [
  "a.example",
  "A.example.",
  "a.example:443",
  "a.example:8443",
  "b.example",
  "b.example:443",
  "c.example",
  "d.example",
  "e.example:8080",
];

const serviceArb = (name: string) =>
  fc.record({
    name: fc.constant(name),
    type: fc.constantFrom("http" as const, "mcp" as const),
    description: fc.constant(null),
    hostPattern: fc.uniqueArray(fc.constantFrom(...HOST_POOL), { minLength: 1, maxLength: 3 }).map((h) => h.join(", ")),
    allowedMethods: fc.constant(null),
    allowedPathPrefixes: fc.constant(null),
    bundles: fc.uniqueArray(fc.constantFrom(...BUNDLE_POOL), { maxLength: 2 }),
  });

/** A catalog of 1-6 services from the pool; pool names it leaves out are names that do not exist. */
const catalogArb: fc.Arbitrary<CatalogService[]> = fc
  .shuffledSubarray(SERVICE_POOL.slice(0, 6), { minLength: 1 })
  .chain((names) => fc.tuple(...names.map(serviceArb)));

/** Single services and bundle entries, mixed with names the catalog does not hold. */
const entriesArb = (catalog: readonly CatalogService[]) => {
  const names = catalog.map((s) => s.name);
  const missing = ["gone", bundleEntry("gone"), ...SERVICE_POOL.filter((n) => !names.includes(n))];
  return fc.uniqueArray(
    fc.oneof(
      { weight: 4, arbitrary: fc.constantFrom(...names) },
      { weight: 3, arbitrary: fc.constantFrom(...BUNDLE_POOL.map(bundleEntry)) },
      { weight: 1, arbitrary: fc.constantFrom(...missing) },
    ),
    { maxLength: 7 },
  );
};

const caseArb = catalogArb.chain((catalog) =>
  fc.record({ catalog: fc.constant(catalog), entries: entriesArb(catalog) }),
);

const singles = (entries: readonly string[]) => entries.filter((e) => !isBundleEntry(e));
const wholeBundles = (entries: readonly string[]) => entries.filter(isBundleEntry).map(bundleOf);
const byName = (catalog: readonly CatalogService[], name: string) => catalog.find((s) => s.name === name);
const membersOf = (catalog: readonly CatalogService[], bundle: string) =>
  catalog.filter((s) => s.bundles.includes(bundle)).map((s) => s.name);
const servicesOf = (catalog: readonly CatalogService[], names: readonly string[]) =>
  names.map((n) => byName(catalog, n)).filter((s): s is CatalogService => s !== undefined);

/** Clashes between single entries: those the user chose one by one, which a session cannot hold. */
const singleClashes = (entries: readonly string[], catalog: readonly CatalogService[]) =>
  findConflicts(servicesOf(catalog, singles(entries)));

/** The entries without single entries that clash with an earlier one: a list the UI can produce. */
function valid(entries: readonly string[], catalog: readonly CatalogService[]): string[] {
  const kept: string[] = [];
  for (const entry of [...entries].sort()) {
    const service = isBundleEntry(entry) ? undefined : byName(catalog, entry);
    if (service && conflictsWith(service, servicesOf(catalog, singles(kept))).length > 0) continue;
    kept.push(entry);
  }
  return kept;
}

const validCaseArb = caseArb.map(({ catalog, entries }) => ({ catalog, entries: valid(entries, catalog) }));

const label = (entries: readonly string[], catalog: readonly CatalogService[]) =>
  JSON.stringify({ entries, catalog: catalog.map((s) => ({ n: s.name, h: s.hostPattern, b: s.bundles })) });

test("A1: the services of an assignment never share a host:port key", () => {
  fc.assert(
    fc.property(validCaseArb, ({ catalog, entries }) => {
      const { services } = expandEntries(entries, catalog);
      assert.deepEqual(findConflicts(servicesOf(catalog, services)), [], label(entries, catalog));
    }),
    params,
  );
  // With any entries, the only clashes left are between services chosen one by one.
  fc.assert(
    fc.property(caseArb, ({ catalog, entries }) => {
      const { services } = expandEntries(entries, catalog);
      const chosen = new Set(singles(entries));
      for (const c of findConflicts(servicesOf(catalog, services))) {
        assert.ok(chosen.has(c.a) && chosen.has(c.b), `${c.a}/${c.b} in ${label(entries, catalog)}`);
      }
    }),
    params,
  );
});

test("A2: services come from the catalog, entries that reach nothing are dropped", () => {
  fc.assert(
    fc.property(caseArb, ({ catalog, entries }) => {
      const { services, dropped } = expandEntries(entries, catalog);
      const names = new Set(catalog.map((s) => s.name));
      for (const s of services) assert.ok(names.has(s), s);
      assert.equal(new Set(services).size, services.length, "no service twice");
      // Every service is reached by a single entry or a whole bundle.
      for (const s of services) {
        const service = byName(catalog, s)!;
        assert.ok(entries.includes(s) || service.bundles.some((b) => entries.includes(bundleEntry(b))), s);
      }
      // Dropped are exactly the entries with nothing behind them in the catalog.
      const expected = entries.filter((e) =>
        isBundleEntry(e) ? membersOf(catalog, bundleOf(e)).length === 0 : !names.has(e),
      );
      assert.deepEqual([...dropped].sort(), [...expected].sort(), label(entries, catalog));
    }),
    params,
  );
});

test("A2: the order of the entries does not matter", () => {
  fc.assert(
    fc.property(
      caseArb.chain(({ catalog, entries }) =>
        fc.record({
          catalog: fc.constant(catalog),
          entries: fc.constant(entries),
          shuffled: fc.shuffledSubarray(entries, { minLength: entries.length }),
        }),
      ),
      ({ catalog, entries, shuffled }) => {
        const a = expandEntries(entries, catalog);
        const b = expandEntries(shuffled, catalog);
        assert.deepEqual(b.services, a.services);
        assert.deepEqual([...b.dropped].sort(), [...a.dropped].sort());
        assert.deepEqual(b.leftOut, a.leftOut);
      },
    ),
    params,
  );
});

const svc = (name: string, bundles: string[], hostPattern: string): CatalogService => ({
  name,
  type: "http",
  description: null,
  hostPattern,
  allowedMethods: null,
  allowedPathPrefixes: null,
  bundles,
});

test("A3: single entries win; a clashing bundle member is left out, not used", () => {
  fc.assert(
    fc.property(caseArb, ({ catalog, entries }) => {
      const { services, leftOut } = expandEntries(entries, catalog);
      const reached = new Set(services);
      const at = label(entries, catalog);
      for (const s of singles(entries)) if (byName(catalog, s)) assert.ok(reached.has(s), `single ${s} kept: ${at}`);
      for (const l of leftOut) {
        assert.ok(!reached.has(l.service), `${l.service} is left out and used: ${at}`);
        assert.ok(entries.includes(bundleEntry(l.bundle)), `left out from a bundle that is not whole: ${at}`);
        assert.ok(byName(catalog, l.service)!.bundles.includes(l.bundle), at);
        assert.ok(reached.has(l.with), `${l.service} is left out for ${l.with}, which is not used: ${at}`);
        const shared = hostKeys(byName(catalog, l.with)!.hostPattern);
        assert.ok(l.keys.length > 0, at);
        for (const k of l.keys) {
          assert.ok(hostKeys(byName(catalog, l.service)!.hostPattern).includes(k) && shared.includes(k), at);
        }
      }
      // A service used only through a bundle clashes with no other used service.
      for (const s of services) {
        if (entries.includes(s)) continue;
        const clash = conflictsWith(byName(catalog, s)!, servicesOf(catalog, services));
        assert.deepEqual(clash, [], `bundle member ${s} used despite a clash: ${at}`);
      }
      // Every member of a whole bundle is either used or left out from that bundle.
      for (const bundle of wholeBundles(entries)) {
        for (const m of membersOf(catalog, bundle)) {
          const out = leftOut.some((l) => l.service === m && l.bundle === bundle);
          assert.ok(reached.has(m) !== out, `${m} of ${bundle}: used=${reached.has(m)} leftOut=${out}: ${at}`);
        }
      }
    }),
    params,
  );
});

test("review: a bundle member that clashes with a chosen service is left out, not fatal", () => {
  const catalog = [svc("c", [], "api.example"), svc("d", ["one"], "api.example"), svc("e", ["one"], "e.example")];
  const r = expandEntries(["bundle:one", "c"], catalog);
  assert.deepEqual(r.services, ["c", "e"]);
  assert.deepEqual(r.leftOut, [{ service: "d", bundle: "one", with: "c", keys: ["api.example:443"] }]);
  assert.match(describeLeftOut(nth(r.leftOut, 0)), /d \(bundle one\) is left out: it shares api.example:443 with c/);
});

type Step =
  { kind: "whole"; bundle: string; on: boolean } | { kind: "single"; name: string } | { kind: "prefer"; name: string };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("whole" as const), bundle: fc.constantFrom(...BUNDLE_POOL), on: fc.boolean() }),
  fc.record({ kind: fc.constant("single" as const), name: fc.constantFrom(...SERVICE_POOL) }),
  fc.record({ kind: fc.constant("prefer" as const), name: fc.constantFrom(...SERVICE_POOL) }),
);

/**
 * One change as the bundle picker offers it: a service switch flips whether the service is used
 * and cannot be switched on while it clashes with a used one; "Use … instead" only exists for a
 * left-out service. Null when the picker does not offer the step.
 */
function apply(entries: readonly string[], step: Step, catalog: readonly CatalogService[]): string[] | null {
  const { services, leftOut } = expandEntries(entries, catalog);
  if (step.kind === "whole") {
    if (membersOf(catalog, step.bundle).length === 0) return null;
    return setWholeBundle(entries, step.bundle, step.on, catalog);
  }
  const service = byName(catalog, step.name);
  if (!service) return null;
  if (step.kind === "prefer") {
    return leftOut.some((l) => l.service === step.name) ? preferService(entries, step.name, catalog) : null;
  }
  if (services.includes(step.name)) return setSingleService(entries, step.name, false, catalog);
  if (conflictsWith(service, servicesOf(catalog, services)).length > 0) return null;
  return setSingleService(entries, step.name, true, catalog);
}

test("A4: no change the picker offers ends in two single entries on one host", () => {
  // From any list the picker can produce, one step.
  fc.assert(
    fc.property(validCaseArb, stepArb, ({ catalog, entries }, step) => {
      const after = apply(entries, step, catalog);
      if (after === null) return;
      assert.deepEqual(singleClashes(after, catalog), [], `${JSON.stringify(step)} on ${label(entries, catalog)}`);
    }),
    params,
  );
  // From an empty list, many steps; the services stay usable in one session throughout.
  fc.assert(
    fc.property(catalogArb, fc.array(stepArb, { maxLength: 25 }), (catalog, steps) => {
      let entries: string[] = [];
      for (const step of steps) {
        entries = apply(entries, step, catalog) ?? entries;
        assert.deepEqual(singleClashes(entries, catalog), [], `${JSON.stringify(step)} -> ${label(entries, catalog)}`);
        assert.deepEqual(findConflicts(servicesOf(catalog, expandEntries(entries, catalog).services)), []);
      }
    }),
    { ...params, numRuns: Math.ceil(params.numRuns / 2) },
  );
});

test("A4: the switches without a pick from the picker", () => {
  // Switching a whole bundle on or off, or any service on or off, adds no single entry that clashes.
  fc.assert(
    fc.property(validCaseArb, fc.constantFrom(...BUNDLE_POOL), fc.boolean(), ({ catalog, entries }, bundle, on) => {
      assert.deepEqual(singleClashes(setWholeBundle(entries, bundle, on, catalog), catalog), []);
    }),
    params,
  );
  fc.assert(
    fc.property(validCaseArb, fc.constantFrom(...SERVICE_POOL), ({ catalog, entries }, name) => {
      assert.deepEqual(singleClashes(setSingleService(entries, name, false, catalog), catalog), []);
      // Switched on whatever it clashes with: the list stays as it is then.
      assert.deepEqual(singleClashes(setSingleService(entries, name, true, catalog), catalog), []);
      if (byName(catalog, name)) assert.deepEqual(singleClashes(preferService(entries, name, catalog), catalog), []);
    }),
    params,
  );
});

/**
 * A step as the picker decides it on the list it shows (`view`) and applies it to the list as saved
 * by then (`latest`), which another window may have changed: whether a switch goes on or off, and
 * whether it is offered at all, comes from `view`; the change runs on `latest`, as in
 * `changeServices` (`client/assigned-services-view.ts`). Null when the picker does not offer the step on `view`.
 */
function applyStale(
  view: readonly string[],
  latest: readonly string[],
  step: Step,
  catalog: readonly CatalogService[],
): string[] | null {
  const { services, leftOut } = expandEntries(view, catalog);
  if (step.kind === "whole") {
    if (membersOf(catalog, step.bundle).length === 0) return null;
    return setWholeBundle(latest, step.bundle, step.on, catalog);
  }
  const service = byName(catalog, step.name);
  if (!service) return null;
  if (step.kind === "prefer") {
    if (!leftOut.some((l) => l.service === step.name)) return null;
    // Taken only while it is still left out in the saved list.
    return expandEntries(latest, catalog).leftOut.some((l) => l.service === step.name)
      ? preferService(latest, step.name, catalog)
      : [...latest];
  }
  const on = !services.includes(step.name);
  if (on && conflictsWith(service, servicesOf(catalog, services)).length > 0) return null;
  return setSingleService(latest, step.name, on, catalog);
}

/** A list the picker shows, and the list as saved by then: another one, or the same plus an entry. */
const staleCaseArb = catalogArb.chain((catalog) =>
  fc
    .record({
      catalog: fc.constant(catalog),
      view: entriesArb(catalog).map((e) => valid(e, catalog)),
      other: entriesArb(catalog),
      same: fc.boolean(),
    })
    .map(({ catalog, view, other, same }) => ({
      catalog,
      view,
      latest: valid(same ? [...new Set([...view, ...other.slice(0, 1)])] : other, catalog),
    })),
);

test("A4-stale: a change decided on the list shown and applied to the list saved by then adds no clash", () => {
  fc.assert(
    fc.property(staleCaseArb, stepArb, ({ catalog, view, latest }, step) => {
      const after = applyStale(view, latest, step, catalog);
      if (after === null) return;
      assert.deepEqual(
        singleClashes(after, catalog),
        [],
        `${JSON.stringify(step)} decided on ${JSON.stringify(view)}, applied to ${label(latest, catalog)}`,
      );
    }),
    params,
  );
});

/** A list and a service to switch off: mostly one the list uses. */
const switchOffArb = caseArb.chain(({ catalog, entries }) => {
  const { services } = expandEntries(entries, catalog);
  return fc.record({
    catalog: fc.constant(catalog),
    entries: fc.constant(entries),
    name: services.length > 0 ? fc.constantFrom(...services) : fc.constantFrom(...SERVICE_POOL),
  });
});

test("A5: switching a service off removes it and keeps the rest of its bundles", () => {
  fc.assert(
    fc.property(switchOffArb, ({ catalog, entries, name }) => {
      const before = expandEntries(entries, catalog);
      const after = expandEntries(setSingleService(entries, name, false, catalog), catalog);
      const at = `${name} off in ${label(entries, catalog)}`;
      assert.ok(!after.services.includes(name), at);
      const split = wholeBundles(entries).filter((b) => membersOf(catalog, b).includes(name));
      for (const bundle of split) {
        for (const m of membersOf(catalog, bundle)) {
          if (m !== name && before.services.includes(m)) assert.ok(after.services.includes(m), `${m} kept: ${at}`);
        }
      }
      for (const s of singles(entries)) {
        if (s !== name && byName(catalog, s)) assert.ok(after.services.includes(s), `${s} kept: ${at}`);
      }
    }),
    params,
  );
});

test("S7: an added entry takes a service away only when it is a service chosen by name for the same host", () => {
  const addArb = caseArb.chain(({ catalog, entries }) =>
    fc.record({
      catalog: fc.constant(catalog),
      entries: fc.constant(entries),
      added: fc.constantFrom(...catalog.map((s) => s.name), ...BUNDLE_POOL.map(bundleEntry)),
    }),
  );
  fc.assert(
    fc.property(addArb, ({ catalog, entries, added }) => {
      fc.pre(!entries.includes(added));
      const after = [...entries, added];
      const kept = stillAssigned(after, expandEntries(after, catalog));
      const chosen = isBundleEntry(added) ? undefined : byName(catalog, added)!;
      for (const name of expandEntries(entries, catalog).services) {
        // A service chosen by name stays, whatever is chosen beside it (A3).
        const out =
          chosen !== undefined &&
          !after.includes(name) &&
          conflictsWith(byName(catalog, name)!, [chosen]).length > 0 &&
          name !== added;
        assert.equal(kept.has(name), !out, `${name} after adding ${added} to ${label(entries, catalog)}`);
      }
    }),
    params,
  );
});

test("S7: what is switched off, or in no entry any more, is not assigned", () => {
  fc.assert(
    fc.property(switchOffArb, ({ catalog, entries, name }) => {
      const after = setSingleService(entries, name, false, catalog);
      const kept = stillAssigned(after, expandEntries(after, catalog));
      assert.ok(!kept.has(name), `${name} off in ${label(entries, catalog)}`);
      const named = new Set([...singles(after), ...wholeBundles(after).flatMap((b) => membersOf(catalog, b))]);
      for (const s of kept) assert.ok(named.has(s), `${s} in ${label(after, catalog)}`);
    }),
    params,
  );
});

test("A5b: switching a service off brings in the members of its bundles that clash with nothing", () => {
  fc.assert(
    fc.property(switchOffArb, ({ catalog, entries, name }) => {
      const after = expandEntries(setSingleService(entries, name, false, catalog), catalog);
      const used = servicesOf(catalog, after.services);
      const at = `${name} off in ${label(entries, catalog)}`;
      for (const bundle of wholeBundles(entries).filter((b) => membersOf(catalog, b).includes(name))) {
        for (const m of membersOf(catalog, bundle)) {
          if (m === name || conflictsWith(byName(catalog, m)!, used).length > 0) continue;
          assert.ok(after.services.includes(m), `${m} of ${bundle} clashes with nothing and is not used: ${at}`);
        }
      }
    }),
    params,
  );
});

test("a member left out only for the service switched off comes in", () => {
  const catalog = [
    svc("api-read", ["b"], "api.example"),
    svc("api-write", ["b"], "api.example"),
    svc("docs", ["b"], "docs.example"),
  ];
  assert.deepEqual(
    expandEntries(["bundle:b"], catalog).leftOut.map((l) => l.service),
    ["api-write"],
  );
  const after = setSingleService(["bundle:b"], "api-read", false, catalog);
  assert.deepEqual(after, ["api-write", "docs"]);
  assert.deepEqual(expandEntries(after, catalog), { services: ["api-write", "docs"], dropped: [], leftOut: [] });
});

test("switching off keeps the members used before over what another bundle could now bring", () => {
  // x leaves p out; m shares a host with p. Without x, m stays and p stays left out.
  const catalog = [
    svc("x", ["a0", "b"], "h1.example"),
    svc("p", ["a1"], "h1.example, h2.example"),
    svc("m", ["b"], "h2.example"),
  ];
  const entries = ["bundle:a0", "bundle:a1", "bundle:b"];
  assert.deepEqual(expandEntries(entries, catalog).services, ["m", "x"]);
  const after = setSingleService(entries, "x", false, catalog);
  assert.deepEqual(after, ["bundle:a1", "m"]);
  const r = expandEntries(after, catalog);
  assert.deepEqual(r.services, ["m"]);
  assert.deepEqual(
    r.leftOut.map((l) => `${l.service}/${l.with}`),
    ["p/m"],
  );
});

test("A6: taking a left-out service makes it used", () => {
  fc.assert(
    fc.property(
      caseArb.chain(({ catalog, entries }) => {
        const out = expandEntries(entries, catalog).leftOut.map((l) => l.service);
        return fc.record({
          catalog: fc.constant(catalog),
          entries: fc.constant(entries),
          name: out.length > 0 ? fc.constantFrom(...out) : fc.constant(null),
        });
      }),
      ({ catalog, entries, name }) => {
        if (name === null) return;
        const after = expandEntries(preferService(entries, name, catalog), catalog);
        assert.ok(after.services.includes(name), `${name} in ${label(entries, catalog)}`);
        assert.ok(!after.leftOut.some((l) => l.service === name));
      },
    ),
    params,
  );
});

test("a left-out service can be taken instead of the one it clashes with", () => {
  const catalog = [
    svc("c", ["alpha"], "api.example"),
    svc("d", ["beta"], "api.example"),
    svc("e", ["beta"], "e.example"),
    svc("f", ["alpha"], "f.example"),
  ];
  assert.match(describeAssignment(["bundle:beta", "c"], catalog), / · 1 service left out$/);

  // The rival is a single entry: it goes, d takes its place.
  const swapped = preferService(["bundle:beta", "c"], "d", catalog);
  assert.deepEqual(swapped, ["bundle:beta", "d"]);
  assert.deepEqual(expandEntries(swapped, catalog), { services: ["d", "e"], dropped: [], leftOut: [] });

  // The rival comes with a whole bundle: that bundle stays, and leaves c out instead.
  const both = ["bundle:alpha", "bundle:beta"];
  assert.deepEqual(
    expandEntries(both, catalog).leftOut.map((l) => l.service),
    ["d"],
  );
  const preferred = preferService(both, "d", catalog);
  assert.deepEqual(preferred, ["bundle:alpha", "bundle:beta", "d"]);
  const r = expandEntries(preferred, catalog);
  assert.deepEqual(r.services, ["d", "e", "f"]);
  assert.deepEqual(
    r.leftOut.map((l) => `${l.service}/${l.with}`),
    ["c/d"],
  );

  // Switching off another member keeps the left-out one out, rather than making it a clashing single.
  const rest = setSingleService(["bundle:beta", "c"], "e", false, catalog);
  assert.deepEqual(rest, ["c"]);
  assert.deepEqual(expandEntries(rest, catalog).services, ["c"]);

  // A service on two hosts displaces a single entry and leaves a bundle member out.
  const wide = [
    svc("c", [], "h1.example"),
    svc("d", ["beta"], "h1.example, h2.example"),
    svc("a-x", ["beta"], "h2.example"),
  ];
  const taken = preferService(["bundle:beta", "c"], "d", wide);
  assert.deepEqual(taken, ["bundle:beta", "d"]);
  assert.deepEqual(
    expandEntries(taken, wide).leftOut.map((l) => l.service),
    ["a-x"],
  );
});

test("A7: the summary mentions left-out services exactly when there are some", () => {
  fc.assert(
    fc.property(caseArb, ({ catalog, entries }) => {
      const { leftOut } = expandEntries(entries, catalog);
      const summary = describeAssignment(entries, catalog);
      const out = new Set(leftOut.map((l) => l.service)).size;
      assert.equal(/left out/.test(summary), leftOut.length > 0, `${summary}: ${label(entries, catalog)}`);
      if (out > 0) assert.match(summary, new RegExp(`(^| · )${out} services? left out$`));
    }),
    params,
  );
});

/*
 * A11: the Agent Vault tab's views look the catalog up through one `CatalogIndex` per view. The walks they replace,
 * kept here only as the reference: `find` and `filter` over the catalog per entry, bundle and row.
 */
type Leftover = { service: string; bundle: string; with: string; keys: string[] };
function walkedExpand(entries: readonly string[], catalog: readonly CatalogService[]) {
  const chosen: string[] = [];
  const dropped: string[] = [];
  const leftOut: Leftover[] = [];
  const chosenServices: CatalogService[] = [];
  const choose = (s: CatalogService) => {
    chosen.push(s.name);
    chosenServices.push(s);
  };
  for (const entry of [...entries].sort()) {
    if (isBundleEntry(entry)) continue;
    const service = catalog.find((s) => s.name === entry);
    if (!service) dropped.push(entry);
    else if (!chosen.includes(service.name)) choose(service);
  }
  for (const entry of [...entries].sort()) {
    if (!isBundleEntry(entry)) continue;
    const bundle = bundleOf(entry);
    const members = catalog.filter((s) => s.bundles.includes(bundle)).sort((a, b) => a.name.localeCompare(b.name));
    if (members.length === 0) dropped.push(entry);
    for (const member of members) {
      if (chosen.includes(member.name)) continue;
      const clash = conflictsWith(member, chosenServices)[0];
      if (clash) leftOut.push({ service: member.name, bundle, with: clash.b, keys: clash.keys });
      else choose(member);
    }
  }
  return { services: chosen.sort(), dropped, leftOut };
}
function walkedGroups(catalog: readonly CatalogService[]) {
  const names = [...new Set(catalog.flatMap((s) => s.bundles))].sort();
  const groups: Array<{ bundle: string | null; services: CatalogService[] }> = names.map((bundle) => ({
    bundle,
    services: catalog.filter((s) => s.bundles.includes(bundle)),
  }));
  const loose = catalog.filter((s) => s.bundles.length === 0);
  if (loose.length > 0) groups.push({ bundle: null, services: loose });
  return groups;
}
function walkedDescribe(entries: readonly string[], catalog: readonly CatalogService[]): string {
  if (entries.length === 0) return "No services";
  const { services, dropped, leftOut } = walkedExpand(entries, catalog);
  const reached = new Set(services);
  const parts: string[] = [];
  for (const group of walkedGroups(catalog)) {
    const { whole, on, total } = bundleState(group, entries, reached);
    if (whole) parts.push(`${group.bundle} (whole bundle)`);
    else if (on.length > 0) parts.push(`${group.bundle ?? "other"}: ${on.length} of ${total} (${on.join(", ")})`);
  }
  if (dropped.length > 0)
    parts.push(
      `not granted any more: ${dropped.map((e) => (isBundleEntry(e) ? `bundle ${bundleOf(e)}` : e)).join(", ")}`,
    );
  const out = new Set(leftOut.map((l) => l.service)).size;
  if (out > 0) parts.push(`${out} ${out === 1 ? "service" : "services"} left out`);
  return parts.length > 0 ? parts.join(" · ") : "No services";
}
function walkedWholeBundle(
  entries: readonly string[],
  bundle: string,
  on: boolean,
  catalog: readonly CatalogService[],
): string[] {
  const own = new Set(
    catalog.filter((s) => s.bundles.includes(bundle) && s.bundles.every((b) => b === bundle)).map((s) => s.name),
  );
  const rest = entries.filter((e) => e !== bundleEntry(bundle) && !own.has(e));
  return [...new Set(on ? [...rest, bundleEntry(bundle)] : rest)].sort();
}
function walkedPrefer(entries: readonly string[], name: string, catalog: readonly CatalogService[]): string[] {
  const service = catalog.find((s) => s.name === name);
  if (!service) return [...new Set(entries)].sort();
  const listed = new Set(entries);
  const rivals = new Set(
    conflictsWith(
      service,
      catalog.filter((s) => listed.has(s.name)),
    ).map((c) => c.b),
  );
  return [...new Set([...entries.filter((e) => !rivals.has(e)), name])].sort();
}
function walkedHint(
  entries: readonly string[],
  name: string,
  catalog: readonly CatalogService[],
  before: ReadonlySet<string>,
): string {
  const after = walkedPrefer(entries, name, catalog);
  const removed = entries.filter((e) => !isBundleEntry(e) && !after.includes(e));
  const nowOut = [...new Set(walkedExpand(after, catalog).leftOut.map((x) => x.service))].filter((n) => !before.has(n));
  return [
    `Takes ${name} as a single service`,
    removed.length > 0 ? `removes ${names(removed)} from this list` : "",
    nowOut.length > 0 ? `${names(nowOut)} ${nowOut.length === 1 ? "is" : "are"} then left out` : "",
  ]
    .filter(Boolean)
    .join("; ");
}
/**
 * The picker's cards as it worked them out per drawing before the index, its "Use … instead" rows cut to the first
 * `MAX_PREFER_ROWS` of the drawing.
 */
function walkedPicker(catalog: readonly CatalogService[], entries: readonly string[]) {
  const { services: reachedList, dropped, leftOut } = walkedExpand(entries, catalog);
  const reached = new Set(reachedList);
  const before = new Set(leftOut.map((x) => x.service));
  let rows = 0;
  const cards = walkedGroups(catalog).map((group) => {
    const { whole, on, total } = bundleState(group, entries, reached);
    const groupLeftOut = leftOut.filter((l) => l.bundle === group.bundle);
    const segments = group.services.map((s) =>
      reached.has(s.name) ? "on" : groupLeftOut.some((l) => l.service === s.name) ? "left-out" : "off",
    );
    const bundle = group.bundle;
    const preview =
      bundle === null || whole
        ? []
        : walkedExpand(walkedWholeBundle(entries, bundle, true, catalog), catalog).leftOut.filter(
            (l) => l.bundle === bundle,
          );
    const all =
      bundle === null
        ? []
        : groupLeftOut.map((l) => ({ leftOut: l, hint: walkedHint(entries, l.service, catalog, before) }));
    const prefer = all.filter(() => rows++ < MAX_PREFER_ROWS);
    return {
      group,
      whole,
      on,
      total,
      segments,
      leftOut: groupLeftOut,
      preview,
      prefer,
      moreLeftOut: all.length - prefer.length,
    };
  });
  const chosen = catalog.filter((s) => reached.has(s.name));
  return { cards, reached, dropped, conflicts: catalog.map((s) => conflictsWith(s, chosen)) };
}

/** A catalog whose names and bundles come twice (a name in two services, a bundle twice in one service), some services without a bundle. */
const twiceCatalogArb: fc.Arbitrary<CatalogService[]> = fc.array(
  fc.record({
    name: fc.constantFrom(...SERVICE_POOL),
    type: fc.constant("http" as const),
    description: fc.constant(null),
    hostPattern: fc.uniqueArray(fc.constantFrom(...HOST_POOL), { minLength: 1, maxLength: 2 }).map((h) => h.join(", ")),
    allowedMethods: fc.constant(null),
    allowedPathPrefixes: fc.constant(null),
    bundles: fc.array(fc.constantFrom(...BUNDLE_POOL), { maxLength: 3 }),
  }),
  { maxLength: 8 },
);
const someEntriesArb = fc.uniqueArray(
  fc.constantFrom(...SERVICE_POOL, "gone", ...[...BUNDLE_POOL, "gone"].map(bundleEntry)),
  { maxLength: 7 },
);

test("A11: the Agent Vault tab's views from one index of the catalog are exactly what a walk over the catalog finds: for any catalog, with names and bundles twice and services without a bundle, and any lists of entries", () => {
  fc.assert(
    fc.property(twiceCatalogArb, fc.array(someEntriesArb, { minLength: 1, maxLength: 4 }), (catalog, lists) => {
      const index = new CatalogIndex(catalog);
      const at = label(lists[0]!, catalog);
      assert.deepEqual(bundleGroups(index), walkedGroups(catalog), at);
      assert.deepEqual(bundleGroups(catalog), walkedGroups(catalog), at);
      // One index for every list, as the project rows share it.
      for (const entries of lists) {
        const at = label(entries, catalog);
        assert.deepEqual(expandEntries(entries, index), walkedExpand(entries, catalog), at);
        assert.equal(describeAssignment(entries, index), walkedDescribe(entries, catalog), at);
        assert.equal(describeAssignment(entries, catalog), walkedDescribe(entries, catalog), at);
        for (const bundle of [...BUNDLE_POOL, "gone"]) {
          for (const on of [true, false])
            assert.deepEqual(
              setWholeBundle(entries, bundle, on, index),
              walkedWholeBundle(entries, bundle, on, catalog),
              `${bundle} ${on} ${at}`,
            );
        }
        for (const name of [...SERVICE_POOL, "gone"])
          assert.deepEqual(preferService(entries, name, index), walkedPrefer(entries, name, catalog), `${name} ${at}`);
        const view = pickerView(index, entries);
        const walked = walkedPicker(catalog, entries);
        assert.deepEqual(view.cards, walked.cards, at);
        assert.deepEqual(view.reached, walked.reached, at);
        assert.deepEqual(view.dropped, walked.dropped, at);
        assert.deepEqual(
          catalog.map((s): HostConflict[] => view.chosenHosts.conflicts(s)),
          walked.conflicts,
          at,
        );
      }
    }),
    params,
  );
});

/**
 * A catalog of up to 14 services of six names on a few hosts, each with up to three, in up to three of four bundles,
 * so names come twice often: members that clash in chains, so taking one service or switching one bundle whole changes what others meet.
 */
const chainCatalogArb: fc.Arbitrary<CatalogService[]> = fc.array(
  fc.record({
    name: fc.constantFrom(...SERVICE_POOL.slice(0, 6)),
    type: fc.constant("http" as const),
    description: fc.constant(null),
    hostPattern: fc
      .uniqueArray(fc.constantFrom("a.example", "b.example", "c.example", "d.example", "e.example"), {
        minLength: 1,
        maxLength: 3,
      })
      .map((h) => h.join(", ")),
    allowedMethods: fc.constant(null),
    allowedPathPrefixes: fc.constant(null),
    bundles: fc.uniqueArray(fc.constantFrom(...BUNDLE_POOL, "b3"), { maxLength: 3 }),
  }),
  { maxLength: 14 },
);
const chainEntriesArb = fc.array(
  fc.constantFrom(...SERVICE_POOL, "gone", ...[...BUNDLE_POOL, "b3", "gone"].map(bundleEntry)),
  { maxLength: 8 },
);

test("A11: the picker's previews, worked out from one run of the list, and its hints are exactly what a run of each changed list finds: for any catalog whose members clash in chains, and any list, entries twice included", () => {
  fc.assert(
    fc.property(chainCatalogArb, chainEntriesArb, (catalog, entries) => {
      const at = label(entries, catalog);
      const before = new Set(walkedExpand(entries, catalog).leftOut.map((l) => l.service));
      for (const card of pickerView(catalog, entries).cards) {
        const bundle = card.group.bundle;
        const preview =
          bundle === null || card.whole
            ? []
            : expandEntries(setWholeBundle(entries, bundle, true, catalog), catalog).leftOut.filter(
                (l) => l.bundle === bundle,
              );
        assert.deepEqual(card.preview, preview, `${bundle} ${at}`);
        for (const p of card.prefer)
          assert.equal(p.hint, walkedHint(entries, p.leftOut.service, catalog, before), `${p.leftOut.service} ${at}`);
        assert.deepEqual(
          card.prefer.map((p) => p.leftOut),
          card.leftOut.slice(0, card.prefer.length),
          `${bundle} ${at}`,
        );
        assert.equal(card.moreLeftOut, card.leftOut.length - card.prefer.length, `${bundle} ${at}`);
      }
    }),
    propertyOptions({ seed: 20261217, numRuns: 2000 }),
  );
});

test("A11: the hint to take a service whose name a bundle also uses on another host says what that frees and then leaves out", () => {
  // b0 takes s0 on a.example after leaving out s0 on d.example for s6; taking s0 singly (on d.example) removes s6, so
  // b0 meets s0 chosen already, s2 gets a.example and s4 is left out on c.example. Taking s2 singly leaves both s0
  // and s4 out, s0 as before.
  const catalog = [
    svc("s0", ["b0"], "d.example"),
    svc("s0", ["b0"], "a.example"),
    svc("s2", ["b0"], "a.example, c.example"),
    svc("s4", ["b0"], "c.example"),
    svc("s6", [], "d.example"),
  ];
  const card = pickerView(catalog, [bundleEntry("b0"), "s6"]).cards.find((c) => c.group.bundle === "b0")!;
  assert.deepEqual(
    card.prefer.map((p) => p.hint),
    [
      "Takes s0 as a single service; removes s6 from this list; s4 is then left out",
      "Takes s2 as a single service; s4 is then left out",
    ],
  );
});

test("A11: the picker offers to take a left-out service instead for the first 10 of a drawing, in the order of the cards, and counts the rest per card", () => {
  const catalog = [
    svc("r", [], "h.example"),
    ...Array.from({ length: 12 }, (_, i) => svc(`a${String(i).padStart(2, "0")}`, ["first"], "h.example")),
    ...Array.from({ length: 3 }, (_, i) => svc(`b${i}`, ["second"], "h.example")),
  ];
  const cards = pickerView(catalog, ["r", bundleEntry("first"), bundleEntry("second")]).cards;
  const first = cards.find((c) => c.group.bundle === "first")!;
  const second = cards.find((c) => c.group.bundle === "second")!;
  assert.deepEqual(
    first.prefer.map((p) => p.leftOut.service),
    ["a00", "a01", "a02", "a03", "a04", "a05", "a06", "a07", "a08", "a09"],
  );
  assert.equal(first.moreLeftOut, 2);
  assert.deepEqual(second.prefer, []);
  assert.equal(second.moreLeftOut, 3);
  assert.equal(first.prefer[0]!.hint, "Takes a00 as a single service; removes r from this list");
});

test("final review: switching on a service that clashes with one saved meanwhile leaves the list as it is", () => {
  // The picker showed an empty list, so svc-api2's switch was on offer; meanwhile another window
  // saved svc-api, on the same host. Before the fix both ended up as single entries, and every
  // launch of the project failed with "Conflicting services".
  const catalog = [svc("svc-api", ["core"], "api.example"), svc("svc-api2", ["extra"], "api.example")];
  assert.equal(conflictsWith(nth(catalog, 1), servicesOf(catalog, expandEntries([], catalog).services)).length, 0);
  const latest = ["svc-api"];
  assert.deepEqual(setSingleService(latest, "svc-api2", true, catalog), ["svc-api"]);
  const clash = switchOnClash(latest, "svc-api2", catalog);
  assert.deepEqual(clash, { service: "svc-api2", with: ["svc-api"], keys: ["api.example:443"], leftOut: false });
  assert.match(
    describeSwitchOnClash(clash!),
    /svc-api2 wasn't switched on: it shares api.example:443 with svc-api.*Switch svc-api off first/,
  );
  // A member a whole bundle leaves out can be taken with "Use … instead".
  const whole = ["bundle:extra", "svc-api"];
  assert.equal(switchOnClash(whole, "svc-api2", catalog)?.leftOut, true);
  assert.match(describeSwitchOnClash(switchOnClash(whole, "svc-api2", catalog)!), /Use “Use Instead” at svc-api2/);
  // Without a clash it is switched on as before.
  assert.deepEqual(setSingleService([], "svc-api2", true, catalog), ["svc-api2"]);
});

test("A8: Add the Service (the Connections tab) is the picker's switch-on applied to the project's list: the same list, refused by its code on a clash (naming the services it clashes with), when the catalog does not list it or past a cap of the list, and no write when the project has it already", () => {
  const vaultArb = validCaseArb.chain(({ catalog, entries }) =>
    fc.record({
      catalog: fc.constant(catalog),
      own: fc.boolean(),
      entries: fc.constant(entries),
      name: fc.constantFrom(...SERVICE_POOL),
    }),
  );
  fc.assert(
    fc.property(vaultArb, ({ catalog, own, entries, name }) => {
      const vault = vaultSettingsSchema.parse(own ? { assignments: { p: entries } } : { defaultServices: entries });
      const added = addSingleService(vault, "p", name, catalog);
      const listed = assignedServices(vault, "p");
      const clash = switchOnClash(listed, name, catalog);
      if (catalog.every((s) => s.name !== name)) {
        assert.deepEqual(added, { values: vault, problem: { kind: "not-in-catalog", service: name } });
      } else if (expandEntries(listed, catalog).services.includes(name)) {
        assert.deepEqual(added, { values: vault, problem: null });
        assert.equal(added.values, vault);
      } else if (clash !== null) {
        assert.deepEqual(added, { values: vault, problem: { kind: "clash", service: name, with: clash.with } });
        // The picker's switch-on on a clash: the list reaches what it reached, with the clash to say.
        const switched = switchServiceOn(listed, name, catalog);
        assert.deepEqual(switched.clash, clash);
        assert.deepEqual(expandEntries(switched.entries, catalog).services, expandEntries(listed, catalog).services);
      } else {
        const set = setAssignment(vault, "p", setSingleService(listed, name, true, catalog));
        assert.deepEqual(added, {
          values: set.values,
          problem: set.problem === null ? null : { kind: set.problem.kind, service: name },
        });
        // The picker's switch-on, the one rule both take.
        assert.deepEqual(switchServiceOn(listed, name, catalog), {
          entries: setSingleService(listed, name, true, catalog),
          clash: null,
        });
        assert.ok(expandEntries(assignedServices(added.values, "p"), catalog).services.includes(name));
      }
    }),
    params,
  );
});
