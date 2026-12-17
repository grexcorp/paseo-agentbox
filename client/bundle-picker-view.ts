import {
  bundleState,
  catalogIndex,
  expandEntries,
  isBundleEntry,
  preferService,
  setWholeBundle,
  type BundleGroup,
  type Catalog,
  type CatalogIndex,
  type LeftOut,
} from "../shared/assignment";
import { HostIndex } from "../shared/hosts";
import type { Segment } from "./visuals";

/*
 * What the Agent Vault tab's bundle picker works out per drawing, without React, so the cost test measures the code
 * the picker runs (CONTRIBUTING.md, "More than linear work on text or lists from outside").
 */

export function names(list: readonly string[], max = 4): string {
  return list.length > max ? `${list.slice(0, max).join(", ")} and ${list.length - max} more` : list.join(", ");
}

/** A service a whole bundle leaves out, with what "Use … instead" would change. */
export interface PreferView {
  leftOut: LeftOut;
  hint: string;
}

/** One card of the picker: a bundle, or the services without one (`group.bundle` null). */
export interface PickerCard {
  group: BundleGroup;
  whole: boolean;
  on: string[];
  total: number;
  segments: Segment[];
  /** The services of this bundle the list leaves out. */
  leftOut: LeftOut[];
  /** What the whole bundle would leave out if it were switched on now; empty when it is on, or for no bundle. */
  preview: LeftOut[];
  /** One per left-out service, in the order of `leftOut`. */
  prefer: PreferView[];
}

export interface PickerView {
  cards: PickerCard[];
  reached: ReadonlySet<string>;
  dropped: string[];
  /** The chosen services' hosts, so each switch checks its service against them by its hosts alone. */
  chosenHosts: HostIndex;
}

/** What "Use … instead" changes: single entries it removes and services then left out. */
function preferHint(entries: readonly string[], name: string, index: CatalogIndex, before: ReadonlySet<string>): string {
  const after = new Set(preferService(entries, name, index));
  const removed = entries.filter((e) => !isBundleEntry(e) && !after.has(e));
  const nowOut = [...new Set(expandEntries([...after], index).leftOut.map((x) => x.service))].filter((n) => !before.has(n));
  return [
    `Takes ${name} as a single service`,
    removed.length > 0 ? `removes ${names(removed)} from this list` : "",
    nowOut.length > 0 ? `${names(nowOut)} ${nowOut.length === 1 ? "is" : "are"} then left out` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * The picker's cards for `entries` on the catalog, in the order of `bundleGroups`: the catalog's index (made once per
 * catalog by the caller, or here) answers every lookup, so each card costs its own bundle.
 */
export function pickerView(catalog: Catalog, entries: readonly string[]): PickerView {
  const index = catalogIndex(catalog);
  const { services: reachedList, dropped, leftOut } = expandEntries(entries, index);
  const reached = new Set(reachedList);
  const chosenHosts = new HostIndex(index.catalog.filter((s) => reached.has(s.name)));
  const before = new Set(leftOut.map((x) => x.service));
  let allHosts: HostIndex | null = null;
  const catalogHosts = () => (allHosts ??= new HostIndex(index.catalog));
  const leftOutOf = new Map<string, LeftOut[]>();
  for (const l of leftOut) {
    const list = leftOutOf.get(l.bundle);
    if (list) list.push(l);
    else leftOutOf.set(l.bundle, [l]);
  }
  const cards = index.groups().map((group): PickerCard => {
    const { whole, on, total } = bundleState(group, entries, reached);
    const groupLeftOut = group.bundle === null ? [] : (leftOutOf.get(group.bundle) ?? []);
    const outNames = new Set(groupLeftOut.map((l) => l.service));
    const segments: Segment[] = group.services.map((s) => (reached.has(s.name) ? "on" : outNames.has(s.name) ? "left-out" : "off"));
    const bundle = group.bundle;
    // A member is left out only for a service of another name on one of its hosts, so a bundle none of whose members
    // shares a host with any service of the catalog leaves nothing out, and the list is not expanded again for it.
    const preview =
      bundle === null || whole || !group.services.some((s) => catalogHosts().firstConflict(s) !== null)
        ? []
        : expandEntries(setWholeBundle(entries, bundle, true, index), index).leftOut.filter((l) => l.bundle === bundle);
    const prefer =
      bundle === null ? [] : groupLeftOut.map((l) => ({ leftOut: l, hint: preferHint(entries, l.service, index, before) }));
    return { group, whole, on, total, segments, leftOut: groupLeftOut, preview, prefer };
  });
  return { cards, reached, dropped, chosenHosts };
}
