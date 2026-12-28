// The conflict check of an assignment: linear in the members and the services chosen, not a walk over every pair of
// chosen services per member (invariant A9); and the Agent Vault tab's views of a catalog, which look it up through one
// index per view, not a walk per entry, bundle or row (invariant A11), the picker as the flat list draws it
// (`assignedView`, which makes `pickerView` once; A12). docs/classes/more-than-linear-work.md.
import { test } from "node:test";
import { assignedView } from "../client/assigned-services-view";
import {
  bundleEntry,
  bundleGroups,
  CatalogIndex,
  describeAssignment,
  expandEntries,
  preferService,
  setSingleService,
  switchOnClash,
} from "../shared/assignment";
import { conflictsWith, findConflicts } from "../shared/hosts";
import { MAX_CATALOG, type CatalogService } from "../shared/rpc";
import { assignedServices, MAX_ENTRIES, MAX_PROJECTS, settingsSchema } from "../shared/settings";
import { linearOnLongList } from "./linear-cost";

/**
 * The catalog sizes, `MAX_CATALOG` and thirty times it. The cap holds where the catalog is read (`listServices`,
 * invariant A10) and in the catalog RPC's schema, not in the conflict check and the views timed here, which take any
 * catalog: so the catalog grows past it. Two sizes far apart: a walk whose step is one comparison (a name or a bundle
 * against each service) shows only from some thousand services on, and the check stops at the first size over its
 * bound, so a size between them would fail such a walk by little.
 */
const CATALOGS = [MAX_CATALOG, 30 * MAX_CATALOG];
/**
 * The sizes for the chain of clashes, a fifth of `MAX_CATALOG` and twice it: each of its runs is a whole run of the
 * list, so a run per member there is heavy and fails at these sizes already.
 */
const CHAIN_CATALOGS = [MAX_CATALOG / 5, 2 * MAX_CATALOG];
/**
 * The sizes for the picker's walk per card over the services it reaches, whose step is one comparison of a name the
 * catalog already holds, beside some microseconds of work per card: such a walk shows only from about a hundred
 * thousand services on.
 */
const LONG_CATALOGS = [3 * MAX_CATALOG, 100 * MAX_CATALOG];

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const name = (prefix: string, i: number) => `${prefix}-${String(i).padStart(5, "0")}`;

/**
 * `n` services named `prefix-…`, all in `bundle`, which each lists twice, the service `i` on the host `host(i)`
 * (several entries when it gives a list). Every tenth has the name of the one before, as the catalog lets a name come
 * twice and the views take the first of a name.
 *
 * Input shapes of this file's cost tests (docs/classes/more-than-linear-work.md): the catalog grows past `MAX_CATALOG`
 * in every test (`CATALOGS`), as do a service's hosts (without a cap), the projects and their lists of their own (past
 * `MAX_PROJECTS`), and the single entries beside a whole bundle in the conflict check. A list the tab reads stays at
 * `MAX_ENTRIES` entries: the settings' schema holds that cap, and the picker relies on it by design (one preview per
 * folded card, and each card looks its bundle up in the list), so a longer list grows its work by the design, not by a
 * walk. The accounts are not read here. The hit at the end: a switch and a hint take the last member of their bundle.
 * Shared keys: bundles on the same hosts, pairs and a whole bundle on one host, and one service on every host.
 * Duplicates: names and bundles twice, from this helper (the chain's members keep names of their own, so the chain runs
 * whole). Chains: a whole bundle whose members clash in a chain.
 */
const services = (n: number, prefix: string, bundle: string, host: (i: number) => string): CatalogService[] =>
  range(n).map((i) => ({
    name: name(prefix, i % 10 === 9 ? i - 1 : i),
    type: "http",
    description: null,
    hostPattern: host(i),
    allowedMethods: null,
    allowedPathPrefixes: null,
    bundles: [bundle, bundle],
  }));
/** The name of the last service `catalog` lists in `bundle`. */
const lastIn = (catalog: readonly CatalogService[], bundle: string) =>
  catalog.findLast((s) => s.bundles.includes(bundle))!.name;

/** One bundle of `n` services, none sharing a host. */
const apart = (n: number) => services(n, "s", "all", (i) => `h${i}.example`);
/** One bundle of `n` services, each two sharing a host, each with a second host of its own. */
const pairs = (n: number) => services(n, "s", "all", (i) => `h${Math.floor(i / 2)}.example, own${i}.example:8443`);
/** Two bundles of `n / 2` services each on the same hosts: the first takes each host, the second is left out whole. */
const rivals = (n: number) => [
  ...services(n / 2, "a", "first", (i) => `h${i}.example`),
  ...services(n / 2, "b", "second", (i) => `h${i}.example`),
];
const both = [bundleEntry("first"), bundleEntry("second")];
/** Bundle `b`: `a-00000` on all `n` hosts, first by name, then `n - 1` members each on one of them, all left out. */
const leftOutByFirst = (n: number): CatalogService[] => [
  ...services(1, "a", "b", () =>
    range(n)
      .map((i) => `h${i}.example`)
      .join(", "),
  ),
  ...services(n - 1, "m", "b", (i) => `h${i}.example`),
];

test("A9: the conflict check is made in linear time: 1000 and 30000 services, a whole bundle of services apart, in pairs on one host, and two bundles on the same hosts, with a single entry for each of its services beside them", () => {
  linearOnLongList(
    "a whole bundle, none sharing a host",
    "services",
    { at: CATALOGS, ceilingMs: 3000 },
    apart,
    (catalog) => expandEntries([bundleEntry("all")], catalog),
  );
  linearOnLongList(
    "a whole bundle, each two sharing a host",
    "services",
    { at: CATALOGS, ceilingMs: 2000 },
    pairs,
    (catalog) => expandEntries([bundleEntry("all")], catalog),
  );
  linearOnLongList("two bundles on the same hosts", "services", { at: CATALOGS, ceilingMs: 2000 }, rivals, (catalog) =>
    expandEntries(both, catalog),
  );
  // `expandEntries` takes any list (the settings' schema holds `MAX_ENTRIES`), so the single entries grow too.
  linearOnLongList(
    "a whole bundle and a single entry for each of its services",
    "services",
    { at: CATALOGS, ceilingMs: 2000 },
    (n) => {
      const catalog = apart(n);
      return { catalog, entries: [...catalog.map((s) => s.name), bundleEntry("all")] };
    },
    ({ catalog, entries }) => expandEntries(entries, catalog),
  );
  linearOnLongList(
    "the summary of two bundles on the same hosts",
    "services",
    { at: CATALOGS, ceilingMs: 2000 },
    rivals,
    (catalog) => describeAssignment(both, catalog),
  );
});

test("A9: the switches are made in linear time: 1000 and 30000 services, on, off with every other member waiting, off with every other member taken in, and taking a left-out one", () => {
  // Each switch takes the last member of its bundle, so a lookup that stops at its first hit walks the whole bundle.
  linearOnLongList(
    "switching off a member of a bundle left out whole",
    "services",
    { at: CATALOGS, ceilingMs: 3000 },
    rivals,
    (catalog) => setSingleService(both, lastIn(catalog, "second"), false, catalog),
  );
  linearOnLongList(
    "switching off a member of the bundle that takes every host",
    "services",
    { at: CATALOGS, ceilingMs: 3000 },
    rivals,
    (catalog) => setSingleService(both, lastIn(catalog, "first"), false, catalog),
  );
  // Switching off the member that left every other one out takes each of them in, and looks each one's services up.
  linearOnLongList(
    "switching off the member that leaves every other one out",
    "services",
    { at: CATALOGS, ceilingMs: 3000 },
    leftOutByFirst,
    (catalog) => setSingleService([bundleEntry("b")], name("a", 0), false, catalog),
  );
  linearOnLongList(
    "whether a left-out member can be switched on",
    "services",
    { at: CATALOGS, ceilingMs: 1000 },
    rivals,
    (catalog) => switchOnClash(both, lastIn(catalog, "second"), catalog),
  );
  linearOnLongList("taking a left-out member", "services", { at: CATALOGS, ceilingMs: 90 }, rivals, (catalog) =>
    preferService(both, lastIn(catalog, "second"), catalog),
  );
});

test("A9: the conflicts of a list are found in linear time: 1000 and 30000 services, when there are none, and when each two share a host", () => {
  linearOnLongList("no conflicts", "services", { at: CATALOGS, ceilingMs: 900 }, apart, findConflicts);
  linearOnLongList("each two sharing a host", "services", { at: CATALOGS, ceilingMs: 700 }, pairs, findConflicts);
});

/** A catalog of `n` services, `perBundle(n)` in each bundle (1: each its own bundle), none sharing a host. */
const bundled = (perBundle: (n: number) => number) => (n: number) =>
  services(n, "s", "", (i) => `h${i}.example`).map((s, i) => ({
    ...s,
    bundles: [`b-${String(Math.floor(i / perBundle(n))).padStart(5, "0")}`],
  }));
const in100Bundles = bundled((n) => n / 100);
const eachItsOwn = bundled(() => 1);

/**
 * The Agent Vault document for `n` projects on `catalog`: the first `own` with a list of their own (a whole bundle and
 * single services up to `MAX_ENTRIES`, each project other ones), the rest following the defaults (as long). The
 * settings' schema refuses more than `MAX_PROJECTS` lists of their own when it reads a document; the rows take any
 * document, so their lists of their own grow past it, set after the read.
 */
const vault = (catalog: readonly CatalogService[], n: number, own = Math.min(n, MAX_PROJECTS)) => {
  const list = (p: number) => [
    bundleEntry(catalog[(p * 7) % catalog.length]!.bundles[0]!),
    ...range(MAX_ENTRIES - 1).map((s) => catalog[(p * MAX_ENTRIES + s * 3) % catalog.length]!.name),
  ];
  const values = {
    ...settingsSchema.parse({ defaultServices: list(n) }),
    assignments: Object.fromEntries(range(own).map((p) => [`p${p}`, list(p)])),
  };
  return { values, ids: range(n).map((p) => `p${p}`), catalog };
};

/** What the Agent Vault tab's list of projects works out per drawing: one index of the catalog, each row's summary. */
const rows = ({ values, ids, catalog }: ReturnType<typeof vault>) => {
  const index = new CatalogIndex(catalog);
  return ids.map((id) => describeAssignment(assignedServices(values, id), index));
};

/**
 * The project counts of the rows, half of them with a list of their own; the catalog grows with them, as long, so
 * every list of its own differs from the others and a walk of the catalog per row or per list is slow.
 */
const PROJECTS = [1000, 10_000];

test("A11: the Agent Vault tab's project rows are made in linear time: 1000 and 10000 projects, half with a list of their own, on a catalog as long, in 100 bundles and with each service its own bundle", () => {
  linearOnLongList(
    "the rows, catalog in 100 bundles",
    "projects",
    { at: PROJECTS, ceilingMs: 20_000 },
    (n) => vault(in100Bundles(n), n, n / 2),
    rows,
  );
  linearOnLongList(
    "the rows, each service its own bundle",
    "projects",
    { at: PROJECTS, ceilingMs: 10_000 },
    (n) => vault(eachItsOwn(n), n, n / 2),
    rows,
  );
});

test("A11: the Agent Vault tab's bundle count and picker are made in linear time: 1000 and 30000 services in 100 bundles and each its own bundle, the picker with nothing assigned and with a list of its own", () => {
  const count = (catalog: readonly CatalogService[]) => bundleGroups(catalog).filter((g) => g.bundle !== null).length;
  // The ceilings of each shape: the bundle count, the picker with nothing assigned, with a list of its own.
  for (const [shape, catalog, ceilingMs] of [
    ["in 100 bundles", in100Bundles, [100, 1000, 900]],
    ["each service its own bundle", eachItsOwn, [400, 3000, 5000]],
  ] as const) {
    linearOnLongList(
      `the bundle count, catalog ${shape}`,
      "services",
      { at: CATALOGS, ceilingMs: ceilingMs[0] },
      catalog,
      count,
    );
    linearOnLongList(
      `the picker, nothing assigned, catalog ${shape}`,
      "services",
      { at: CATALOGS, ceilingMs: ceilingMs[1] },
      catalog,
      (c) => assignedView(c, []),
    );
    linearOnLongList(
      `the picker, a list of its own, catalog ${shape}`,
      "services",
      { at: CATALOGS, ceilingMs: ceilingMs[2] },
      (n) => {
        const c = catalog(n);
        return { c, entries: assignedServices(vault(c, 1).values, "p0") };
      },
      ({ c, entries }) => assignedView(c, entries),
    );
  }
});

/**
 * Catalogs of `n` services whose bundles share hosts, so each card's preview (what its whole bundle would leave out) is
 * worked out: half the services each in a bundle of its own and in bundle `all`, the other half without a bundle on
 * the same hosts; and each service its own bundle, each two sharing a host.
 */
const ownAndAll = (n: number) =>
  range(n).map((i) => ({
    ...services(1, name("s", i), "", () => `h${i % (n / 2)}.example`)[0]!,
    name: name("s", i),
    bundles: i < n / 2 ? [`b-${name("s", i)}`, "all"] : [],
  }));
const ownInPairs = (n: number) => eachItsOwn(n).map((s, i) => ({ ...s, hostPattern: `h${Math.floor(i / 2)}.example` }));
/** Each service its own bundle and in bundle `all`, each two sharing a host: `all` leaves out every second service. */
const pairsInAll = (n: number) => ownInPairs(n).map((s) => ({ ...s, bundles: [...s.bundles, "all"] }));

test("A11: the Agent Vault tab's picker on a catalog whose bundles share hosts is made in linear time: 1000 and 30000 services, each card's preview, for a whole bundle beside a bundle of its own per service and for a list of 50 single services, and the hints to take a left-out service instead, for two whole bundles on the same hosts, a whole bundle on one host, and a single service beside a whole bundle on its host, half on each of its two hosts, and 49 whole bundles on its host, and 3000 and 100000 services for a whole bundle in pairs on one host whose services each have a bundle of their own", () => {
  // A card per service and half the services left out: a walk of the reached or the left-out ones per card.
  linearOnLongList(
    "the picker, bundle all in pairs on one host, each service also its own bundle",
    "services",
    { at: LONG_CATALOGS, ceilingMs: 60_000 },
    pairsInAll,
    (c) => assignedView(c, [bundleEntry("all")]),
  );
  linearOnLongList(
    "the picker, bundle all beside a bundle of its own per service",
    "services",
    { at: CATALOGS, ceilingMs: 3000 },
    ownAndAll,
    (c) => assignedView(c, [bundleEntry("all")]),
  );
  linearOnLongList(
    "the picker, 50 single services, each service its own bundle in pairs on one host",
    "services",
    { at: CATALOGS, ceilingMs: 3000 },
    ownInPairs,
    (c) =>
      assignedView(
        c,
        range(MAX_ENTRIES).map((i) => name("s", 2 * i)),
      ),
  );
  linearOnLongList(
    "the picker's hints, two whole bundles on the same hosts",
    "services",
    { at: CATALOGS, ceilingMs: 20_000 },
    rivals,
    (c) => assignedView(c, both),
  );
  linearOnLongList(
    "the picker's hints, a whole bundle on one host",
    "services",
    { at: CATALOGS, ceilingMs: 6000 },
    (n) => services(n, "s", "all", () => "h.example"),
    (c) => assignedView(c, [bundleEntry("all")]),
  );
  // One single service and a whole bundle that leaves out every other service: one "Use … instead" row each.
  const leftOutBy = (hosts: string, members: (n: number) => CatalogService[]) => (n: number) => [
    ...services(1, "r", "", () => hosts).map((s) => ({ ...s, bundles: [] })),
    ...members(n - 1),
  ];
  linearOnLongList(
    "the picker's hints, a single service on one host and a whole bundle on that host",
    "services",
    { at: CATALOGS, ceilingMs: 5000 },
    leftOutBy("h.example", (n) => services(n, "m", "all", () => "h.example")),
    (c) => assignedView(c, ["r-00000", bundleEntry("all")]),
  );
  linearOnLongList(
    "the picker's hints, a single service on two hosts and a whole bundle half on each",
    "services",
    { at: CATALOGS, ceilingMs: 5000 },
    leftOutBy("h1.example, h2.example", (n) => [
      ...services(Math.ceil(n / 2), "p", "all", () => "h1.example"),
      ...services(Math.floor(n / 2), "q", "all", () => "h2.example"),
    ]),
    (c) => assignedView(c, ["r-00000", bundleEntry("all")]),
  );
  // As many whole bundles as a list holds beside the single service, each leaving out every one of its services.
  const cards = MAX_ENTRIES - 1;
  const bundleNames = range(cards).map((b) => name("b", b));
  linearOnLongList(
    `the picker's hints, a single service on one host and ${cards} whole bundles on that host`,
    "services",
    { at: CATALOGS, ceilingMs: 6000 },
    leftOutBy("h.example", (n) =>
      services(n, "m", "", () => "h.example").map((s, i) => ({ ...s, bundles: [bundleNames[i % cards]!] })),
    ),
    (c) => assignedView(c, ["r-00000", ...bundleNames.map(bundleEntry)]),
  );
});

/** `n` services of bundle `a` in a chain, `i-…` on `k{i}` and `k{i+1}`, from `first` on. */
const chain = (n: number, first = 0) =>
  range(n).map((i) => ({
    ...services(1, "i", "a", () => "")[0]!,
    name: name("i", first + i),
    hostPattern: `k${first + i}.example, k${first + i + 1}.example`,
  }));

/**
 * A whole bundle whose members clash in a chain (member `i` on hosts `k{i}` and `k{i+1}`), so a changed choice reaches
 * every later member and each hint, and each folded card's preview, is a whole run of the list. The work per drawing
 * is one run for the reach, one per folded card's preview (at most `MAX_ENTRIES` - 1) and one per hint row (at most
 * `MAX_PREFER_ROWS`), so it grows with the catalog, never one run per member or bundle.
 */
test("A11: the Agent Vault tab's picker on a catalog whose whole bundle is a chain of clashes is made in linear time: 200 and 2000 services, ten hints each running the chain, and 49 single services each folding into a bundle of its own while its head clashes with the start of the chain", () => {
  linearOnLongList(
    "the picker's hints, a whole bundle in a chain of clashes",
    "services",
    { at: CHAIN_CATALOGS, ceilingMs: 2000 },
    chain,
    (c) => assignedView(c, [bundleEntry("a")]),
  );
  // Single service `r-j` alone in bundle `f-j` on `x{j}`; bundle `a` first has a head `h-j` on `x{j}` and `y{j}`, then
  // the chain whose first member is on every `y{j}`, so each folded card's preview runs the chain again.
  const heads = MAX_ENTRIES - 1;
  const folded = (n: number): CatalogService[] => {
    return [
      ...range(heads).map((j) => ({
        ...services(1, "r", name("f", j), () => `x${j}.example`)[0]!,
        name: name("r", j),
      })),
      ...range(heads).map((j) => ({
        ...services(1, "h", "a", () => `x${j}.example, y${j}.example`)[0]!,
        name: name("h", j),
      })),
      { ...chain(1)[0]!, hostPattern: [...range(heads).map((j) => `y${j}.example`), "k1.example"].join(", ") },
      ...chain(n - 2 * heads - 1, 1),
    ];
  };
  linearOnLongList(
    `the picker, ${heads} single services each folding into a bundle of its own, a whole bundle in a chain of clashes`,
    "services",
    { at: CHAIN_CATALOGS, ceilingMs: 3000 },
    folded,
    (c) => assignedView(c, [bundleEntry("a"), ...range(heads).map((j) => name("r", j))]),
  );
});

/**
 * A service's host list has no cap (the catalog's `hostPattern` is a text without a limit), so these sizes grow past
 * `MAX_CATALOG`, which the conflict check and the picker do not hold themselves: the shape where the keys are shared,
 * one service on all `n` hosts and `n` others each on one of them, so a walk over the wide service's keys per partner
 * costs `n` times `n`.
 */
const HOST_SIZES = [500, 1500, 5000];

/** Service `x-00000` (no bundle) on `n` hosts, and `n` services of bundle `b`, each on one of those hosts. */
const wide = (n: number): CatalogService[] => [
  ...services(1, "x", "", () =>
    range(n)
      .map((i) => `h${i}.example`)
      .join(", "),
  ).map((s) => ({ ...s, bundles: [] })),
  ...services(n, "m", "b", (i) => `h${i}.example`),
];

test("A9: the conflicts of one service on every host of a list with each other service on one of them are found in linear time: 500, 1500 and 5000 hosts and services", () => {
  linearOnLongList(
    "findConflicts, one service on every host",
    "hosts",
    { at: HOST_SIZES, ceilingMs: 200 },
    wide,
    findConflicts,
  );
  linearOnLongList(
    "conflictsWith, a service on every host against the others",
    "hosts",
    { at: HOST_SIZES, ceilingMs: 200 },
    wide,
    (c) => conflictsWith(c[0]!, c.slice(1)),
  );
});

test("A11: the Agent Vault tab's picker for a single service on every host beside a bundle whose members are each on one of them is made in linear time: 500, 1500 and 5000 hosts and members", () => {
  linearOnLongList(
    "the picker, a single service on every host of a bundle",
    "hosts",
    { at: HOST_SIZES, ceilingMs: 300 },
    wide,
    (c) => assignedView(c, [name("x", 0)]),
  );
});

/**
 * The Agent Vault document for `n` projects, every one following the defaults, which are the whole of the one bundle of
 * a catalog of `n / 10` services (at 10,000 projects, `MAX_CATALOG`): so each row's summary is the same run of that
 * bundle. Both lists grow, as a run per row costs projects times members.
 */
const followingOneBundle = (n: number) => {
  const catalog = services(n / 10, "s", "all", (i) => `h${i}.example`);
  const values = settingsSchema.parse({ defaultServices: [bundleEntry("all")] });
  return { values, ids: range(n).map((p) => `p${p}`), catalog };
};

test("A11: the Agent Vault tab's project rows are made in linear time when every project follows defaults of one whole bundle: 1000 and 10000 projects with the bundle at a tenth of them", () => {
  linearOnLongList(
    "the rows, all following one whole bundle",
    "projects",
    { at: PROJECTS, ceilingMs: 200 },
    followingOneBundle,
    rows,
  );
});
