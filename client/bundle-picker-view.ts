import {
  bundleState,
  catalogIndex,
  entryLabel,
  expandEntries,
  Expansion,
  isBundleEntry,
  NOT_GRANTED,
  preferService,
  setWholeBundle,
  type BundleGroup,
  type Catalog,
  type CatalogIndex,
  type LeftOut,
} from "../shared/assignment";
import { HostIndex } from "../shared/hosts";
import { ownListWorded, setAssignment, type Changed, type Settings } from "../shared/settings";
import type { RowLine } from "./list";

/*
 * What the Agent Vault tab works out per drawing of a project's services, without React, so the tests run the code the
 * tab runs: the bundle picker (its cost: docs/classes/more-than-linear-work.md), what a project's row says, and what
 * the switch to the defaults takes away.
 */

export function names(list: readonly string[], max = 4): string {
  return list.length > max ? `${list.slice(0, max).join(", ")} and ${list.length - max} more` : list.join(", ");
}

/**
 * The most "Use … instead" rows the picker shows, on one card or on all cards together (in the order of the cards), as
 * each row's hint runs the changed list once; a line below a card's rows says how many more its bundle leaves out.
 */
export const MAX_PREFER_ROWS = 10;

/** A service a whole bundle leaves out, with what "Use … instead" would change. */
export interface PreferView {
  leftOut: LeftOut;
  hint: string;
}

/** How a service stands in its bundle: a new session gets it, a whole bundle leaves it out, or it is not chosen. */
export type Segment = "on" | "off" | "left-out";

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
  /** One per left-out service, in the order of `leftOut`, as far as `MAX_PREFER_ROWS` leaves rows. */
  prefer: PreferView[];
  /** The left-out services without a row in `prefer`. */
  moreLeftOut: number;
}

export interface PickerView {
  cards: PickerCard[];
  reached: ReadonlySet<string>;
  dropped: string[];
  /** The chosen services' hosts, so each switch checks its service against them by its hosts alone. */
  chosenHosts: HostIndex;
  /** The catalog's index, made once for the drawing and what a press on it changes. */
  index: CatalogIndex;
}

/**
 * What "Use … instead" changes: single entries it removes and services then left out that the list as it is leaves
 * out nowhere (`before`), one run of the changed list.
 */
function preferHint(
  entries: readonly string[],
  name: string,
  index: CatalogIndex,
  before: ReadonlySet<string>,
): string {
  const after = new Set(preferService(entries, name, index));
  const removed = entries.filter((e) => !isBundleEntry(e) && !after.has(e));
  const nowOut = [...new Set(expandEntries([...after], index).leftOut.map((x) => x.service))].filter(
    (n) => !before.has(n),
  );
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
  const run = new Expansion(entries, index);
  const { services: reachedList, dropped, leftOut } = run.result();
  const reached = new Set(reachedList);
  const chosenHosts = new HostIndex(index.catalog.filter((s) => reached.has(s.name)));
  const leftOutOf = new Map<string, LeftOut[]>();
  for (const l of leftOut) {
    const list = leftOutOf.get(l.bundle);
    if (list) list.push(l);
    else leftOutOf.set(l.bundle, [l]);
  }
  // Switching a bundle whole folds the single entries of the services only it holds into it (`setWholeBundle`), so for
  // those bundles the preview asks the run of the list without them; for every other one, of the list as it is.
  const folding = new Set<string>();
  for (const entry of entries) {
    if (isBundleEntry(entry)) continue;
    for (const s of index.all(entry))
      if (s.bundles.length > 0 && s.bundles.every((b) => b === s.bundles[0])) folding.add(s.bundles[0]!);
  }
  const before = new Set(leftOut.map((l) => l.service));
  const hints = new Map<string, string>();
  const hint = (name: string) => {
    let text = hints.get(name);
    if (text === undefined) {
      text = preferHint(entries, name, index, before);
      hints.set(name, text);
    }
    return text;
  };
  let rowsLeft = MAX_PREFER_ROWS;
  const cards = index.groups().map((group): PickerCard => {
    const { whole, on, total } = bundleState(group, entries, reached);
    const groupLeftOut = group.bundle === null ? [] : (leftOutOf.get(group.bundle) ?? []);
    const outNames = new Set(groupLeftOut.map((l) => l.service));
    const segments: Segment[] = group.services.map((s) =>
      reached.has(s.name) ? "on" : outNames.has(s.name) ? "left-out" : "off",
    );
    const bundle = group.bundle;
    const preview =
      bundle === null || whole
        ? []
        : run.wouldLeaveOut(folding.has(bundle) ? setWholeBundle(entries, bundle, false, index) : entries, bundle);
    const shown = bundle === null ? [] : groupLeftOut.slice(0, rowsLeft);
    rowsLeft -= shown.length;
    const prefer = shown.map((l) => ({ leftOut: l, hint: hint(l.service) }));
    return {
      group,
      whole,
      on,
      total,
      segments,
      leftOut: groupLeftOut,
      preview,
      prefer,
      moreLeftOut: groupLeftOut.length - shown.length,
    };
  });
  return { cards, reached, dropped, chosenHosts, index };
}

/** What a project loses and gets when its own list goes and it follows the defaults: the names of the services. */
export interface OwnListLoss {
  /** The list that goes, as stored: another one is another question, though it names the same services. */
  own: string[];
  /** With what the list holds that is not granted right now, marked so: it goes with it. */
  goes: string[];
  comes: string[];
}

/**
 * The names of what `entries` gives on `catalog`, and beside them those that are not granted right now; while there is
 * no catalog to tell them by (null) the entries as they are stored.
 */
function given(entries: readonly string[], catalog: Catalog | null): { services: string[]; gone: string[] } {
  if (catalog === null) return { services: [...entries].sort().map(entryLabel), gone: [] };
  const { services, dropped } = expandEntries(entries, catalog);
  return { services, gone: dropped.map((entry) => `${entryLabel(entry)} (${NOT_GRANTED.toLowerCase()})`) };
}

/**
 * What *Use the defaults for new projects* takes from the project; null when no list of its own goes: it has none, or
 * one with just the defaults' entries.
 */
export function ownListLoss(settings: Settings, projectId: string, catalog: Catalog | null): OwnListLoss | null {
  const own = settings.assignments[projectId];
  if (own === undefined) return null;
  const defaults = new Set(settings.defaultServices);
  if (new Set(own).size === defaults.size && own.every((entry) => defaults.has(entry))) return null;
  const before = given(own, catalog);
  const after = given(settings.defaultServices, catalog);
  const had = new Set(before.services);
  const stays = new Set([...after.services, ...after.gone]);
  return {
    own: [...own].sort(),
    goes: [...before.services, ...before.gone].filter((name) => !stays.has(name)),
    comes: after.services.filter((name) => !had.has(name)),
  };
}

/** Why the switch wrote nothing: what goes is not what the reader confirmed, such as after a change made elsewhere. */
const LIST_CHANGED = "This project's own list has changed meanwhile. Look at what goes and confirm again.";

/**
 * The project follows the defaults again. A list of its own that differs from them is deleted only as confirmed: `seen`
 * is what the question named (`ownListLoss`), null when none was asked. Applied to the settings as saved by then, so a
 * list changed since the question is kept.
 */
export function followDefaults(
  settings: Settings,
  projectId: string,
  seen: OwnListLoss | null,
  catalog: Catalog | null,
): Changed<Settings> {
  const loss = ownListLoss(settings, projectId, catalog);
  if (loss !== null && JSON.stringify(loss) !== JSON.stringify(seen))
    return { values: settings, problem: LIST_CHANGED };
  return ownListWorded(setAssignment(settings, projectId, null));
}

/** How many services a project's row names, and how many that are gone; the rest is counted. */
const NAMED = { services: 8, gone: 3 } as const;

/**
 * What a project's row says of its services: their names alone, and before them, as what asks for a look, those that
 * are not granted any more. Each list is worked out once: the projects that follow the defaults share theirs, and
 * there are as many rows as Paseo has projects (docs/classes/more-than-linear-work.md). Without a catalog (null) it
 * names the entries as they are stored.
 */
export function serviceLines(catalog: Catalog | null): (entries: readonly string[]) => RowLine {
  const made = new Map<string, RowLine>();
  const lineOf = (entries: readonly string[]): RowLine => {
    if (entries.length === 0) return { text: "No services yet" };
    if (catalog === null) return { text: names(given(entries, null).services, NAMED.services) };
    const { services, dropped } = expandEntries(entries, catalog);
    return {
      look: dropped.length === 0 ? null : `${names(dropped.map(entryLabel), NAMED.gone)} ${NOT_GRANTED.toLowerCase()}`,
      text: services.length === 0 ? null : names(services, NAMED.services),
    };
  };
  return (entries) => {
    const key = JSON.stringify(entries);
    let line = made.get(key);
    if (line === undefined) made.set(key, (line = lineOf(entries)));
    return line;
  };
}
