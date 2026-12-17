// The conflict check of an assignment on a catalog at its cap: linear in the members and the services chosen, not a
// walk over every pair of chosen services per member (CONTRIBUTING.md, "More than linear work on text or lists from
// outside"; invariant A9).
import { test } from "node:test";
import { bundleEntry, describeAssignment, expandEntries, preferService, setSingleService, switchOnClash } from "../shared/assignment";
import { findConflicts } from "../shared/hosts";
import { MAX_CATALOG, type CatalogService } from "../shared/rpc";
import { underOnLongList } from "./linear-cost";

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
 * `n` services named `prefix-…`, all in `bundle`, the service `i` on the host `host(i)` (several entries when it
 * gives a list).
 */
const services = (n: number, prefix: string, bundle: string, host: (i: number) => string): CatalogService[] =>
  range(n).map((i) => ({
    name: name(prefix, i),
    type: "http",
    description: null,
    hostPattern: host(i),
    allowedMethods: null,
    allowedPathPrefixes: null,
    bundles: [bundle],
  }));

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
  underOnLongList("a whole bundle, none sharing a host", "services", SIZES, apart, (catalog) => expandEntries([bundleEntry("all")], catalog));
  underOnLongList("a whole bundle, each two sharing a host", "services", SIZES, pairs, (catalog) => expandEntries([bundleEntry("all")], catalog));
  underOnLongList("two bundles on the same hosts", "services", SIZES, rivals, (catalog) => expandEntries(both, catalog));
  underOnLongList("a whole bundle and 49 single entries", "services", SIZES, apart, (catalog) =>
    expandEntries([...range(49).map((i) => name("s", 2 * i)), bundleEntry("all")], catalog),
  );
  underOnLongList("the summary of two bundles on the same hosts", "services", SIZES, rivals, (catalog) => describeAssignment(both, catalog));
});

test("A9: the switches on a catalog at MAX_CATALOG are made in a fixed budget: on, off with every other member waiting, and taking a left-out one", () => {
  underOnLongList("switching off a member of a bundle left out whole", "services", SIZES, rivals, (catalog) =>
    setSingleService(both, name("b", 0), false, catalog),
  );
  underOnLongList("switching off a member of the bundle that takes every host", "services", SIZES, rivals, (catalog) =>
    setSingleService(both, name("a", 0), false, catalog),
  );
  underOnLongList("whether a left-out member can be switched on", "services", SIZES, rivals, (catalog) => switchOnClash(both, name("b", 0), catalog));
  underOnLongList("taking a left-out member", "services", SIZES, rivals, (catalog) => preferService(both, name("b", 0), catalog));
});

test("A9: the conflicts of a list at MAX_CATALOG are found in a fixed budget when there are none, and when each two share a host", () => {
  underOnLongList("no conflicts", "services", NONE_AT_CAP, apart, findConflicts);
  underOnLongList("each two sharing a host", "services", PAIRS_AT_CAP, pairs, findConflicts);
});
