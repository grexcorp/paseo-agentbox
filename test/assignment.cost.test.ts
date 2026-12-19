// The conflict check of an assignment on a catalog at its cap: linear in the members and the services chosen, not a
// walk over every pair of chosen services per member (invariant A9); and the Agent Vault tab's views of a catalog at
// its cap, which look it up through one index per view, not a walk per entry, bundle or row (invariant A11).
// docs/classes/more-than-linear-work.md.
import { test } from "node:test";
import { pickerView } from "../client/bundle-picker-view";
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
import { linearOnLongList, underOnLongList } from "./linear-cost";

/** Catalog sizes up to the cap, each with its budget in milliseconds: tight at the first, so cubic work fails there. */
const SIZES: ReadonlyArray<[number, number]> = [
  [MAX_CATALOG / 4, 15],
  [MAX_CATALOG / 2, 25],
  [MAX_CATALOG, 50],
];

/**
 * One list at the cap for the conflicts of a list, each shape with its budget about midway (by ratio) between the walk
 * over every pair and one pass: none sharing a host, about 25 ms against 1; each two sharing one, about 40 ms against 2.
 */
const NONE_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_CATALOG, 5]];
const PAIRS_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_CATALOG, 10]];

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const name = (prefix: string, i: number) => `${prefix}-${String(i).padStart(5, "0")}`;

/**
 * `n` services named `prefix-…`, all in `bundle`, which each lists twice, the service `i` on the host `host(i)`
 * (several entries when it gives a list). Every tenth has the name of the one before, as the catalog lets a name come
 * twice and the views take the first of a name.
 *
 * Input shapes of this file's cost tests (docs/classes/more-than-linear-work.md): the catalog at `MAX_CATALOG`, the
 * bound `listServices` holds, and past it where no cap holds (a service's hosts, the projects); the lists of entries
 * at `MAX_ENTRIES`, the projects past `MAX_PROJECTS`. The hit at the end: a switch and a hint take the last member of
 * their bundle. Shared keys: bundles on the same hosts, pairs and a whole bundle on one host, and one service on every
 * host. Duplicates: names and bundles twice, from this helper (the chain's members keep names of their own, so the
 * chain runs whole). Chains: a whole bundle whose members clash in a chain.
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

test("A9: the conflict check of a catalog at MAX_CATALOG is made in a fixed budget: a whole bundle of services apart, in pairs on one host, and two bundles on the same hosts, with single entries beside them", () => {
  underOnLongList("a whole bundle, none sharing a host", "services", SIZES, apart, (catalog) =>
    expandEntries([bundleEntry("all")], catalog),
  );
  underOnLongList("a whole bundle, each two sharing a host", "services", SIZES, pairs, (catalog) =>
    expandEntries([bundleEntry("all")], catalog),
  );
  underOnLongList("two bundles on the same hosts", "services", SIZES, rivals, (catalog) =>
    expandEntries(both, catalog),
  );
  underOnLongList("a whole bundle and 49 single entries", "services", SIZES, apart, (catalog) =>
    expandEntries([...range(49).map((i) => name("s", 2 * i)), bundleEntry("all")], catalog),
  );
  underOnLongList("the summary of two bundles on the same hosts", "services", SIZES, rivals, (catalog) =>
    describeAssignment(both, catalog),
  );
});

test("A9: the switches on a catalog at MAX_CATALOG are made in a fixed budget: on, off with every other member waiting, and taking a left-out one", () => {
  // Each switch takes the last member of its bundle, so a lookup that stops at its first hit walks the whole bundle.
  underOnLongList("switching off a member of a bundle left out whole", "services", SIZES, rivals, (catalog) =>
    setSingleService(both, lastIn(catalog, "second"), false, catalog),
  );
  underOnLongList("switching off a member of the bundle that takes every host", "services", SIZES, rivals, (catalog) =>
    setSingleService(both, lastIn(catalog, "first"), false, catalog),
  );
  underOnLongList("whether a left-out member can be switched on", "services", SIZES, rivals, (catalog) =>
    switchOnClash(both, lastIn(catalog, "second"), catalog),
  );
  underOnLongList("taking a left-out member", "services", SIZES, rivals, (catalog) =>
    preferService(both, lastIn(catalog, "second"), catalog),
  );
});

test("A9: the conflicts of a list at MAX_CATALOG are found in a fixed budget when there are none, and when each two share a host", () => {
  underOnLongList("no conflicts", "services", NONE_AT_CAP, apart, findConflicts);
  underOnLongList("each two sharing a host", "services", PAIRS_AT_CAP, pairs, findConflicts);
});

/** A catalog at the cap, `perBundle` services in each bundle (1: each its own bundle), none sharing a host. */
const bundled = (perBundle: number) =>
  services(MAX_CATALOG, "s", "", (i) => `h${i}.example`).map((s, i) => ({
    ...s,
    bundles: [`b-${String(Math.floor(i / perBundle)).padStart(5, "0")}`],
  }));
const IN_100_BUNDLES = bundled(MAX_CATALOG / 100);
const EACH_ITS_OWN = bundled(1);

/**
 * The Agent Vault document for `n` projects on `catalog`: the first `MAX_PROJECTS` with a list of their own (a whole
 * bundle and single services up to `MAX_ENTRIES`, each project other ones), the rest following the defaults (as long).
 */
const vault = (catalog: readonly CatalogService[]) => (n: number) => {
  const list = (p: number) => [
    bundleEntry(catalog[(p * 7) % catalog.length]!.bundles[0]!),
    ...range(MAX_ENTRIES - 1).map((s) => catalog[(p * MAX_ENTRIES + s * 3) % catalog.length]!.name),
  ];
  const values = settingsSchema.parse({
    defaultServices: list(MAX_PROJECTS),
    assignments: Object.fromEntries(range(Math.min(n, MAX_PROJECTS)).map((p) => [`p${p}`, list(p)])),
  });
  return { values, ids: range(n).map((p) => `p${p}`), catalog };
};

/** What the Agent Vault tab's list of projects works out per drawing: one index of the catalog, each row's summary. */
const rows = ({ values, ids, catalog }: ReturnType<ReturnType<typeof vault>>) => {
  const index = new CatalogIndex(catalog);
  return ids.map((id) => describeAssignment(assignedServices(values, id), index));
};

/**
 * Budgets in milliseconds for the rows, about midway (by ratio) between one index per list and a walk of the catalog
 * per row, so a CI machine under load (the stress job took 283 ms at 1000) holds them and the walk still fails them by
 * about 3.5 times: with the index about 90 to 140, 330 and 1100 ms, the walk 1400, 4300 and 14200 ms (in 100 bundles;
 * each service its own bundle walked 11500 ms at 1000 projects).
 */
const ROWS: ReadonlyArray<[number, number]> = [
  [1000, 400],
  [3000, 1200],
  [10_000, 4000],
];

test("A11: the Agent Vault tab's project rows on a catalog at MAX_CATALOG are made in a fixed budget: 1000, 3000 and 10000 projects, with the catalog in 100 bundles and with each service its own bundle", () => {
  underOnLongList("the rows, catalog in 100 bundles", "projects", ROWS, vault(IN_100_BUNDLES), rows);
  underOnLongList("the rows, each service its own bundle", "projects", ROWS, vault(EACH_ITS_OWN), rows);
});

/**
 * The bundle count at the cap takes well under a millisecond, too short to time against a fixed budget on a busy
 * machine, so each timed call counts `COUNT_RUNS` times; for the ten runs, about 4 ms against 100 ms for the walk per
 * bundle with each service its own bundle, the budget midway (by ratio).
 */
const COUNT_RUNS = 10;
const AT_CAP: ReadonlyArray<[number, number]> = [[MAX_CATALOG, 20]];
/**
 * The picker per drawing at the cap with nothing assigned and with a list of its own: with each service its own
 * bundle about 6 to 11 ms against 210 to 260 ms for the walk per card, the budget midway (by ratio), four times the
 * measured. In 100 bundles it takes about 3 to 5 ms, and the walk only 19 to 25 ms.
 */
const PICKER_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_CATALOG, 45]];

test("A11: the Agent Vault tab's bundle count and picker on a catalog at MAX_CATALOG are made in a fixed budget: in 100 bundles and each service its own bundle, the picker with nothing assigned and with a list of its own", () => {
  const count = (catalog: readonly CatalogService[]) => bundleGroups(catalog).filter((g) => g.bundle !== null).length;
  const counted = (catalog: readonly CatalogService[]) => {
    for (let i = 0; i < COUNT_RUNS; i++) count(catalog);
  };
  underOnLongList(
    `the bundle count, catalog in 100 bundles, ${COUNT_RUNS} times`,
    "services",
    AT_CAP,
    () => IN_100_BUNDLES,
    counted,
  );
  underOnLongList(
    `the bundle count, each service its own bundle, ${COUNT_RUNS} times`,
    "services",
    AT_CAP,
    () => EACH_ITS_OWN,
    counted,
  );
  for (const [shape, catalog] of [
    ["in 100 bundles", IN_100_BUNDLES],
    ["each service its own bundle", EACH_ITS_OWN],
  ] as const) {
    const { values } = vault(catalog)(1);
    underOnLongList(
      `the picker, nothing assigned, catalog ${shape}`,
      "services",
      PICKER_AT_CAP,
      () => catalog,
      (c) => pickerView(c, []),
    );
    underOnLongList(
      `the picker, a list of its own, catalog ${shape}`,
      "services",
      PICKER_AT_CAP,
      () => catalog,
      (c) => pickerView(c, assignedServices(values, "p0")),
    );
  }
});

/**
 * Catalogs at the cap whose bundles share hosts, so each card's preview (what its whole bundle would leave out) is
 * worked out: half the services each in a bundle of its own and in bundle `all`, the other half without a bundle on
 * the same hosts; and each service its own bundle, each two sharing a host.
 */
const ownAndAll = () =>
  range(MAX_CATALOG).map((i) => ({
    ...services(1, name("s", i), "", () => `h${i % (MAX_CATALOG / 2)}.example`)[0]!,
    name: name("s", i),
    bundles: i < MAX_CATALOG / 2 ? [`b-${name("s", i)}`, "all"] : [],
  }));
const ownInPairs = () => bundled(1).map((s, i) => ({ ...s, hostPattern: `h${Math.floor(i / 2)}.example` }));

/**
 * The picker per drawing at the cap on bundles that share hosts: each card's preview about 4 to 9 ms, the hints
 * (at most ten, one short run of the list each) about 10 to 18 ms, against 280 to 890 ms for the walk per card and per
 * service before (commit cae5359; 270 to 310 ms for the hints before their cap, commit c59363f). The budget holds four
 * times the slowest measured (the CI stress job took 42 ms on the 49 bundles) and the walk fails it by 3.5 times or
 * more. Where the members clash in a chain each hint and folded preview is a whole run, timed against `CHAIN_AT_CAP`.
 */
const SHARED_HOSTS_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_CATALOG, 80]];

test("A11: the Agent Vault tab's picker on a catalog at MAX_CATALOG whose bundles share hosts is made in a fixed budget: each card's preview, for a whole bundle beside a bundle of its own per service and for a list of 50 single services, and the hints to take a left-out service instead, for two whole bundles on the same hosts, a whole bundle on one host, and a single service beside a whole bundle on its host, half on each of its two hosts, and 49 whole bundles on its host", () => {
  underOnLongList(
    "the picker, bundle all beside a bundle of its own per service",
    "services",
    SHARED_HOSTS_AT_CAP,
    ownAndAll,
    (c) => pickerView(c, [bundleEntry("all")]),
  );
  underOnLongList(
    "the picker, 50 single services, each service its own bundle in pairs on one host",
    "services",
    SHARED_HOSTS_AT_CAP,
    ownInPairs,
    (c) =>
      pickerView(
        c,
        range(MAX_ENTRIES).map((i) => name("s", 2 * i)),
      ),
  );
  underOnLongList(
    "the picker's hints, two whole bundles on the same hosts",
    "services",
    SHARED_HOSTS_AT_CAP,
    () => rivals(MAX_CATALOG),
    (c) => pickerView(c, both),
  );
  underOnLongList(
    "the picker's hints, a whole bundle on one host",
    "services",
    SHARED_HOSTS_AT_CAP,
    () => services(MAX_CATALOG, "s", "all", () => "h.example"),
    (c) => pickerView(c, [bundleEntry("all")]),
  );
  // One single service and a whole bundle that leaves out every other service: one "Use … instead" row each.
  const leftOutBy = (hosts: string, members: (n: number) => CatalogService[]) => (n: number) => [
    ...services(1, "r", "", () => hosts).map((s) => ({ ...s, bundles: [] })),
    ...members(n - 1),
  ];
  underOnLongList(
    "the picker's hints, a single service on one host and a whole bundle on that host",
    "services",
    SHARED_HOSTS_AT_CAP,
    leftOutBy("h.example", (n) => services(n, "m", "all", () => "h.example")),
    (c) => pickerView(c, ["r-00000", bundleEntry("all")]),
  );
  underOnLongList(
    "the picker's hints, a single service on two hosts and a whole bundle half on each",
    "services",
    SHARED_HOSTS_AT_CAP,
    leftOutBy("h1.example, h2.example", (n) => [
      ...services(Math.ceil(n / 2), "p", "all", () => "h1.example"),
      ...services(Math.floor(n / 2), "q", "all", () => "h2.example"),
    ]),
    (c) => pickerView(c, ["r-00000", bundleEntry("all")]),
  );
  // As many whole bundles as a list holds beside the single service, each leaving out every one of its services.
  const cards = MAX_ENTRIES - 1;
  const bundleNames = range(cards).map((b) => name("b", b));
  underOnLongList(
    `the picker's hints, a single service on one host and ${cards} whole bundles on that host`,
    "services",
    SHARED_HOSTS_AT_CAP,
    leftOutBy("h.example", (n) =>
      services(n, "m", "", () => "h.example").map((s, i) => ({ ...s, bundles: [bundleNames[i % cards]!] })),
    ),
    (c) => pickerView(c, ["r-00000", ...bundleNames.map(bundleEntry)]),
  );
});

/**
 * A whole bundle at the cap whose members clash in a chain (member `i` on hosts `k{i}` and `k{i+1}`), so a changed
 * choice reaches every later member and each hint, and each folded card's preview, is a whole run of the list. The
 * bound per drawing is one run for the reach, one per folded card's preview (at most `MAX_ENTRIES` - 1) and one per
 * hint row (at most `MAX_PREFER_ROWS`), not one per member or bundle: about 40 to 50 ms with ten hints and 105 to 110 ms
 * with 49 folded cards, against 1050 to 1140 ms for the walk per card and per service before (commits ecc5754 and
 * cae5359). Each budget is about midway (by ratio): three to four times the measured, so a busy CI machine holds it,
 * and the walk fails it by about three times (49 folded cards) to six (ten hints).
 */
const CHAIN_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_CATALOG, 170]];
const CHAIN_FOLDED_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_CATALOG, 340]];

/** `n` services of bundle `a` in a chain, `i-…` on `k{i}` and `k{i+1}`, from `first` on. */
const chain = (n: number, first = 0) =>
  range(n).map((i) => ({
    ...services(1, "i", "a", () => "")[0]!,
    name: name("i", first + i),
    hostPattern: `k${first + i}.example, k${first + i + 1}.example`,
  }));

test("A11: the Agent Vault tab's picker on a catalog at MAX_CATALOG whose whole bundle is a chain of clashes is made in a fixed budget: ten hints each running the chain, and 49 single services each folding into a bundle of its own while its head clashes with the start of the chain", () => {
  underOnLongList("the picker's hints, a whole bundle in a chain of clashes", "services", CHAIN_AT_CAP, chain, (c) =>
    pickerView(c, [bundleEntry("a")]),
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
  underOnLongList(
    `the picker, ${heads} single services each folding into a bundle of its own, a whole bundle in a chain of clashes`,
    "services",
    CHAIN_FOLDED_AT_CAP,
    folded,
    (c) => pickerView(c, [bundleEntry("a"), ...range(heads).map((j) => name("r", j))]),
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
  linearOnLongList("findConflicts, one service on every host", "hosts", HOST_SIZES, wide, findConflicts);
  linearOnLongList("conflictsWith, a service on every host against the others", "hosts", HOST_SIZES, wide, (c) =>
    conflictsWith(c[0]!, c.slice(1)),
  );
});

test("A11: the Agent Vault tab's picker for a single service on every host beside a bundle whose members are each on one of them is made in linear time: 500, 1500 and 5000 hosts and members", () => {
  linearOnLongList("the picker, a single service on every host of a bundle", "hosts", HOST_SIZES, wide, (c) =>
    pickerView(c, [name("x", 0)]),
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

test("A11: the Agent Vault tab's project rows are made in linear time when every project follows defaults of one whole bundle: 1000, 3000 and 10000 projects with the bundle at a tenth of them", () => {
  linearOnLongList(
    "the rows, all following one whole bundle",
    "projects",
    [1000, 3000, 10_000],
    followingOneBundle,
    rows,
  );
});
