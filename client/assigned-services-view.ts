import {
  bundleEntry,
  bundleOf,
  changeProjectList,
  describeSwitchOnClash,
  entryLabel,
  isBundleEntry,
  NOT_GRANTED,
  preferService,
  setSingleService,
  setWholeBundle,
  switchServiceOn,
  expandEntries,
  type Catalog,
  type CatalogIndex,
  type SwitchOnClash,
} from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import {
  assignedServices,
  assignmentEntrySchema,
  ownListWorded,
  setDefaultServices,
  type Changed,
  type Settings,
} from "../shared/settings";
import { MAX_PREFER_ROWS, names, pickerView } from "./bundle-picker-view";
import { count } from "./count";
import type { RowLine } from "./list";

/*
 * A project's services as one flat list, without React, so the tests run the code the screens run: a row with a switch
 * per service, on exactly where a new session gets the service, then a row per bundle to take whole. What a press
 * changes is said as data (`ServiceChange`) and made by one function (`changeServices`) from the list as saved by then,
 * so a list changed meanwhile elsewhere is never written over with what stood on the screen.
 */

/** What a press on a row changes. */
export type ServiceChange =
  /** `use`: takes a service that a whole bundle leaves out, so it wins its host. */
  | { kind: "on" | "off" | "use"; service: string }
  /** The bundle as a whole, with what is added to it later, or nothing of it. */
  | { kind: "whole" | "none"; bundle: string }
  /** Drops an entry that is not granted any more. */
  | { kind: "remove"; entry: string };

/** The entries with `change` made, by the rules of the assignment alone; `clash`: why a service was not switched on. */
export function changeServices(
  entries: readonly string[],
  change: ServiceChange,
  index: CatalogIndex,
): { entries: string[]; clash: SwitchOnClash | null } {
  const plain = (next: readonly string[]) => ({ entries: [...next], clash: null });
  switch (change.kind) {
    case "on":
      return switchServiceOn(entries, change.service, index);
    case "off":
      return plain(setSingleService(entries, change.service, false, index));
    case "use":
      // Only while it is still left out in the saved list; another change may have solved it.
      return plain(
        expandEntries(entries, index).leftOut.some((l) => l.service === change.service)
          ? preferService(entries, change.service, index)
          : entries,
      );
    case "whole":
      return plain(setWholeBundle(entries, change.bundle, true, index));
    case "none":
      return plain(setWholeBundle(entries, change.bundle, false, index));
    case "remove":
      return plain(entries.filter((entry) => entry !== change.entry));
  }
}

/**
 * `settings` with `change` made in the project's list. A clash is refused with its reason and writes nothing: a project
 * that follows the defaults still does. `clashed` words it, for a screen that shows no host (the Connections page).
 */
export function changeProjectServices(
  settings: Settings,
  projectId: string,
  change: ServiceChange,
  index: CatalogIndex,
  clashed: (clash: SwitchOnClash) => string = describeSwitchOnClash,
): Changed<Settings> {
  const { entries, clash } = changeServices(assignedServices(settings, projectId), change, index);
  return clash === null
    ? ownListWorded(changeProjectList(settings, projectId, () => entries))
    : { values: settings, problem: clashed(clash) };
}

/** `settings` with `change` made in the defaults for new projects; a clash is refused as `changeProjectServices` does. */
export function changeDefaultServices(
  settings: Settings,
  change: ServiceChange,
  index: CatalogIndex,
): Changed<Settings> {
  const { entries, clash } = changeServices(settings.defaultServices, change, index);
  return clash === null
    ? setDefaultServices(settings, entries)
    : { values: settings, problem: describeSwitchOnClash(clash) };
}

/** One service: its switch, or where a whole bundle leaves it out the button that takes it all the same. */
export interface ServiceRow {
  service: string;
  /** Whether a new session gets it: what the plugin grants, not what the list names. */
  on: boolean;
  line: RowLine;
  /** It can't be switched on, as it shares a host with a service that is on; the line says which. */
  locked: boolean;
  /** What *Use Instead* changes, where it is offered. */
  use: string | null;
}

/** One bundle, to take whole. */
export interface BundleRow {
  bundle: string;
  whole: boolean;
  line: RowLine;
  /** Its name can't be stored, so it can only be picked service by service. */
  locked: boolean;
}

export interface AssignedView {
  /** Each service of the catalog once, in its order. */
  services: ServiceRow[];
  bundles: BundleRow[];
  /** Entries of the list that are not granted any more, as they are named. */
  gone: { entry: string; title: string; line: RowLine }[];
  /** Said under the services: how many more are left out than have a button. */
  more: string | null;
  chosen: number;
  total: number;
}

/** Where a service comes from and what it reaches, in the quiet line of its row. */
function about(service: CatalogService): string {
  return [
    service.bundles.length === 0 ? null : `Bundle ${[...new Set(service.bundles)].join(", ")}`,
    service.type === "mcp" ? "MCP" : service.type === "ssh" ? "SSH" : null,
    service.hostPattern || null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

export function assignedView(catalog: Catalog, entries: readonly string[]): AssignedView {
  const { cards, reached, dropped, chosenHosts, index } = pickerView(catalog, entries);
  const listed = new Set(entries);
  const leftOut = new Map(cards.flatMap((card) => card.leftOut.map((l) => [l.service, l] as const)));
  const uses = new Map(cards.flatMap((card) => card.prefer.map((p) => [p.leftOut.service, p.hint] as const)));
  const services = [...new Set(index.catalog.map((s) => s.name))].map((name): ServiceRow => {
    const service = index.first(name)!;
    const on = reached.has(name);
    const out = on ? undefined : leftOut.get(name);
    const conflicts = on ? [] : chosenHosts.conflicts(service);
    const whole = [...new Set(service.bundles)].filter((bundle) => listed.has(bundleEntry(bundle)));
    const line: RowLine =
      out !== undefined
        ? { look: `Left out: shares ${out.keys.join(", ")} with ${out.with}` }
        : conflicts[0] !== undefined
          ? {
              text: `Shares ${conflicts[0].keys.join(", ")} with ${conflicts.map((c) => c.b).join(", ")}; one session can't hold both`,
            }
          : on && whole.length > 0
            ? { text: `From the whole bundle ${whole.join(", ")}. Off picks the rest one by one.` }
            : { text: about(service) };
    return {
      service: name,
      on,
      line,
      locked: conflicts.length > 0,
      use: out === undefined ? null : (uses.get(name) ?? null),
    };
  });
  const bundles = cards.flatMap(({ group, whole, on, total, preview, leftOut: out }): BundleRow[] => {
    const { bundle } = group;
    if (bundle === null) return [];
    const storable = assignmentEntrySchema.safeParse(bundleEntry(bundle)).success;
    return [
      {
        bundle,
        whole,
        locked: !whole && !storable,
        line:
          !whole && !storable
            ? { look: "Its name can't be stored; pick its services one by one" }
            : {
                look:
                  preview.length === 0 ? null : `Leaves out ${names(preview.map((l) => l.service))}: its host is taken`,
                text: !whole
                  ? `${count(total, "service")}, and what is added to it later`
                  : out.length > 0
                    ? `${on.length} of ${total} services usable, and what is added to it later`
                    : "Also services added to it later",
              },
      },
    ];
  });
  const buttonless = services.filter((row) => row.use === null && leftOut.has(row.service) && !row.on).length;
  return {
    services,
    bundles,
    gone: dropped.map((entry) => ({
      entry,
      title: isBundleEntry(entry) ? `Bundle ${bundleOf(entry)}` : entry,
      line: { look: NOT_GRANTED, text: "New sessions leave it out" },
    })),
    more:
      buttonless === 0
        ? null
        : `${count(buttonless, "more service")} left out. “${USE_INSTEAD}” is offered for the first ${MAX_PREFER_ROWS}.`,
    chosen: services.filter((row) => row.on).length,
    total: services.length,
  };
}

/** Takes a service a whole bundle leaves out. */
export const USE_INSTEAD = "Use Instead";

/**
 * The quiet line of a project's *Services* row: how many of the host's services it gets, whether they are the defaults',
 * and what is not granted any more. Without a catalog (null) the entries as they are stored.
 */
export function chosenLine(
  view: Pick<AssignedView, "chosen" | "total" | "gone"> | null,
  entries: readonly string[],
  defaults: boolean,
): RowLine {
  const follows = defaults ? "the defaults" : null;
  if (view === null)
    return {
      text: [entries.length === 0 ? "None chosen" : names(entries.map(entryLabel)), follows]
        .filter(Boolean)
        .join(" · "),
    };
  return {
    look: view.gone.length === 0 ? null : `${view.gone.length} ${NOT_GRANTED.toLowerCase()}`,
    text: [`${view.chosen} of ${view.total} chosen`, follows].filter(Boolean).join(" · "),
  };
}
