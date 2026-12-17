import {
  bundleGroups,
  bundleState,
  expandEntries,
  isBundleEntry,
  preferService,
  setWholeBundle,
  type BundleGroup,
  type LeftOut,
} from "../shared/assignment";
import { HostIndex } from "../shared/hosts";
import type { CatalogService } from "../shared/rpc";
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
function preferHint(entries: readonly string[], name: string, services: readonly CatalogService[], before: ReadonlySet<string>): string {
  const after = preferService(entries, name, services);
  const removed = entries.filter((e) => !isBundleEntry(e) && !after.includes(e));
  const nowOut = [...new Set(expandEntries(after, services).leftOut.map((x) => x.service))].filter((n) => !before.has(n));
  return [
    `Takes ${name} as a single service`,
    removed.length > 0 ? `removes ${names(removed)} from this list` : "",
    nowOut.length > 0 ? `${names(nowOut)} ${nowOut.length === 1 ? "is" : "are"} then left out` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** The picker's cards for `entries` on the catalog `services`, in the order of `bundleGroups`. */
export function pickerView(services: readonly CatalogService[], entries: readonly string[]): PickerView {
  const groups = bundleGroups(services);
  const { services: reachedList, dropped, leftOut } = expandEntries(entries, services);
  const reached = new Set(reachedList);
  const chosenHosts = new HostIndex(services.filter((s) => reached.has(s.name)));
  const before = new Set(leftOut.map((x) => x.service));
  const cards = groups.map((group): PickerCard => {
    const { whole, on, total } = bundleState(group, entries, reached);
    const groupLeftOut = leftOut.filter((l) => l.bundle === group.bundle);
    const segments: Segment[] = group.services.map((s) =>
      reached.has(s.name) ? "on" : groupLeftOut.some((l) => l.service === s.name) ? "left-out" : "off",
    );
    const bundle = group.bundle;
    const preview =
      bundle === null || whole
        ? []
        : expandEntries(setWholeBundle(entries, bundle, true, services), services).leftOut.filter((l) => l.bundle === bundle);
    const prefer =
      bundle === null ? [] : groupLeftOut.map((l) => ({ leftOut: l, hint: preferHint(entries, l.service, services, before) }));
    return { group, whole, on, total, segments, leftOut: groupLeftOut, preview, prefer };
  });
  return { cards, reached, dropped, chosenHosts };
}
