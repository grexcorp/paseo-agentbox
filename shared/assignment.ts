import { conflictsWith, HostIndex } from "./hosts";
import type { CatalogService } from "./rpc";
import { assignedServices, setAssignment, type Changed, type OwnListProblem, type Settings } from "./settings";

/**
 * A project's assignment is a list of entries: a service name, or `bundle:<name>` for a whole
 * access bundle. A whole bundle follows the bundle: services added to it later are included.
 */
export const BUNDLE_PREFIX = "bundle:";

export function isBundleEntry(entry: string): boolean {
  return entry.startsWith(BUNDLE_PREFIX);
}

export function bundleEntry(bundle: string): string {
  return BUNDLE_PREFIX + bundle;
}

export function bundleOf(entry: string): string {
  return entry.slice(BUNDLE_PREFIX.length);
}

type Listed = Pick<CatalogService, "name" | "bundles" | "hostPattern">;

/** Infisical allows at most this many named services in one session. */
export const MAX_SESSION_SERVICES = 50;

export interface LeftOut {
  service: string;
  bundle: string;
  /** The service it shares a host with. */
  with: string;
  keys: string[];
}

/**
 * One catalog looked up by name and by bundle, made once per view (a drawing of the picker, the list of project rows,
 * the bundle count) and shared by every call of that view, so each entry, bundle or row costs its own lookups and
 * never a walk of the catalog (CONTRIBUTING.md, "More than linear work on text or lists from outside"; invariant A11).
 * Every function below that takes a catalog also takes its index; given the list, it makes the index itself.
 */
export class CatalogIndex<T extends Listed = CatalogService> {
  /** The services of each name, as positions in `catalog`. */
  private readonly withName = new Map<string, number[]>();
  /** Each bundle's services in the catalog's order, as positions; a service lists a bundle once however often it names it. */
  private readonly byBundle = new Map<string, number[]>();
  /** The services without a bundle, as positions. */
  private readonly loose: number[] = [];
  private readonly sorted = new Map<string, readonly T[]>();
  private readonly onlyIn = new Map<string, ReadonlySet<string>>();
  private grouped: BundleGroup[] | null = null;

  constructor(readonly catalog: readonly T[]) {
    catalog.forEach((service, i) => {
      const named = this.withName.get(service.name);
      if (named) named.push(i);
      else this.withName.set(service.name, [i]);
      if (service.bundles.length === 0) this.loose.push(i);
      for (const b of new Set(service.bundles)) {
        const list = this.byBundle.get(b);
        if (list) list.push(i);
        else this.byBundle.set(b, [i]);
      }
    });
  }

  /** The first service of `name`, as a walk with `find` meets it. */
  first(name: string): T | undefined {
    const at = this.withName.get(name);
    return at ? this.catalog[at[0]!] : undefined;
  }

  /** Every service of `name`, in the catalog's order. */
  all(name: string): T[] {
    return (this.withName.get(name) ?? []).map((i) => this.catalog[i]!);
  }

  /** A bundle's services in the order `expandEntries` takes them: by name, the catalog's order among equal names. */
  members(bundle: string): readonly T[] {
    let list = this.sorted.get(bundle);
    if (!list) {
      list = (this.byBundle.get(bundle) ?? []).map((i) => this.catalog[i]!).sort((a, b) => a.name.localeCompare(b.name));
      this.sorted.set(bundle, list);
    }
    return list;
  }

  /** The names of the services that `bundle` holds and no other bundle does. */
  onlyInBundle(bundle: string): ReadonlySet<string> {
    let own = this.onlyIn.get(bundle);
    if (!own) {
      own = new Set(
        (this.byBundle.get(bundle) ?? []).map((i) => this.catalog[i]!).filter((s) => s.bundles.every((b) => b === bundle)).map((s) => s.name),
      );
      this.onlyIn.set(bundle, own);
    }
    return own;
  }

  /** How many services a group has: a bundle's, or with `null` those without a bundle. */
  size(bundle: string | null): number {
    return bundle === null ? this.loose.length : (this.byBundle.get(bundle)?.length ?? 0);
  }

  /**
   * The bundles (`null` for none) each of the services of `names` is in, each with the positions of those services,
   * so a list's groups cost its own services, not the catalog.
   */
  positionsByGroup(names: Iterable<string>): Map<string | null, number[]> {
    const out = new Map<string | null, number[]>();
    const add = (group: string | null, i: number) => {
      const list = out.get(group);
      if (list) list.push(i);
      else out.set(group, [i]);
    };
    for (const name of names) {
      for (const i of this.withName.get(name) ?? []) {
        const service = this.catalog[i]!;
        if (service.bundles.length === 0) add(null, i);
        for (const b of new Set(service.bundles)) add(b, i);
      }
    }
    return out;
  }

  /** The service at a position of `catalog`. */
  at(i: number): T {
    return this.catalog[i]!;
  }

  /** The catalog grouped by bundle (see `bundleGroups`), made on the first ask. */
  groups(this: CatalogIndex<CatalogService>): BundleGroup[] {
    if (this.grouped === null) {
      const names = [...this.byBundle.keys()].sort();
      this.grouped = names.map((bundle) => ({ bundle, services: this.byBundle.get(bundle)!.map((i) => this.catalog[i]!) }));
      if (this.loose.length > 0) this.grouped.push({ bundle: null, services: this.loose.map((i) => this.catalog[i]!) });
    }
    return this.grouped;
  }
}

/** A catalog, or its index made once for a view. */
export type Catalog<T extends Listed = CatalogService> = readonly T[] | CatalogIndex<T>;

/** The index of `catalog`: the one given, or one made now. */
export function catalogIndex<T extends Listed>(catalog: Catalog<T>): CatalogIndex<T> {
  return catalog instanceof CatalogIndex ? catalog : new CatalogIndex(catalog);
}

/**
 * The services an assignment reaches with the given catalog, and the entries that reach nothing
 * any more: a service no longer granted, or a bundle with none of its services granted.
 *
 * Services chosen one by one come first. A service a whole bundle brings in is left out when it
 * shares a host with one already chosen, since one session cannot hold both; this keeps a bundle
 * that gains such a service later from blocking the project's sessions.
 */
export function expandEntries<T extends Listed>(entries: readonly string[], catalog: Catalog<T>): {
  services: string[];
  dropped: string[];
  leftOut: LeftOut[];
} {
  // The catalog's index and one of the chosen services' hosts, so each entry and member costs its own lookups.
  const index = catalogIndex(catalog);
  const chosen: string[] = [];
  const has = new Set<string>();
  const hosts = new HostIndex();
  const choose = (service: Listed) => {
    chosen.push(service.name);
    has.add(service.name);
    hosts.add(service);
  };
  const dropped: string[] = [];
  const leftOut: LeftOut[] = [];
  for (const entry of [...entries].sort()) {
    if (isBundleEntry(entry)) continue;
    const service = index.first(entry);
    if (!service) dropped.push(entry);
    else if (!has.has(service.name)) choose(service);
  }
  for (const entry of [...entries].sort()) {
    if (!isBundleEntry(entry)) continue;
    const bundle = bundleOf(entry);
    const bundleMembers = index.members(bundle);
    if (bundleMembers.length === 0) dropped.push(entry);
    for (const member of bundleMembers) {
      if (has.has(member.name)) continue;
      const clash = hosts.firstConflict(member);
      if (clash) leftOut.push({ service: member.name, bundle, with: clash.b, keys: clash.keys });
      else choose(member);
    }
  }
  return { services: chosen.sort(), dropped, leftOut };
}

export function describeLeftOut(l: LeftOut): string {
  return `${l.service} (bundle ${l.bundle}) is left out: it shares ${l.keys.join(", ")} with ${l.with}.`;
}

export interface BundleGroup {
  /** Null for services that reach the identity without a named bundle. */
  bundle: string | null;
  services: CatalogService[];
}

/** The catalog grouped by bundle; a service in two bundles shows up in both. */
export function bundleGroups(catalog: Catalog): BundleGroup[] {
  return catalogIndex(catalog).groups();
}

/** How much of a bundle an assignment reaches. */
export function bundleState(
  group: BundleGroup,
  entries: readonly string[],
  reached: ReadonlySet<string>,
): { whole: boolean; on: string[]; total: number } {
  const whole = group.bundle !== null && entries.includes(bundleEntry(group.bundle));
  const on = group.services.filter((s) => reached.has(s.name)).map((s) => s.name);
  return { whole, on, total: group.services.length };
}

/** Said of assigned entries the plugin's identity is no longer granted; one text for every view. */
export const NOT_GRANTED = "Not granted any more";

/**
 * A one-line summary that also shows single services, so a collapsed view never reads as
 * "nothing assigned" when some services are.
 */
export function describeAssignment(entries: readonly string[], catalog: Catalog): string {
  if (entries.length === 0) return "No services";
  const index = catalogIndex(catalog);
  const { services, dropped, leftOut } = expandEntries(entries, index);
  // Only the groups the list touches, in the order of `bundleGroups`: its whole bundles and those of its services.
  const listed = new Set(entries);
  const reachedIn = index.positionsByGroup(services);
  const touched = new Set<string | null>(reachedIn.keys());
  for (const entry of listed) if (isBundleEntry(entry) && index.size(bundleOf(entry)) > 0) touched.add(bundleOf(entry));
  const named = [...touched].filter((b): b is string => b !== null).sort();
  const parts: string[] = [];
  for (const bundle of touched.has(null) ? [...named, null] : named) {
    if (bundle !== null && listed.has(bundleEntry(bundle))) parts.push(`${bundle} (whole bundle)`);
    else {
      const on = (reachedIn.get(bundle) ?? []).sort((a, b) => a - b).map((i) => index.at(i).name);
      if (on.length > 0) parts.push(`${bundle ?? "other"}: ${on.length} of ${index.size(bundle)} (${on.join(", ")})`);
    }
  }
  if (dropped.length > 0) parts.push(`${NOT_GRANTED.toLowerCase()}: ${dropped.map(entryLabel).join(", ")}`);
  const out = new Set(leftOut.map((l) => l.service)).size;
  if (out > 0) parts.push(`${out} ${out === 1 ? "service" : "services"} left out`);
  return parts.length > 0 ? parts.join(" · ") : "No services";
}

export function entryLabel(entry: string): string {
  return isBundleEntry(entry) ? `bundle ${bundleOf(entry)}` : entry;
}

function tidy(entries: Iterable<string>): string[] {
  return [...new Set(entries)].sort();
}

/**
 * Switches a whole bundle on or off. On replaces single entries of its own services with the
 * bundle; off removes the bundle and those single entries.
 */
export function setWholeBundle<T extends Listed>(
  entries: readonly string[],
  bundle: string,
  on: boolean,
  catalog: Catalog<T>,
): string[] {
  // Single entries of services that only this bundle holds are folded into it; a service that is
  // also in another bundle keeps its entry, so that bundle stays as the user set it.
  const own = catalogIndex(catalog).onlyInBundle(bundle);
  const rest = entries.filter((e) => e !== bundleEntry(bundle) && !own.has(e));
  return tidy(on ? [...rest, bundleEntry(bundle)] : rest);
}

/** Why a service cannot be switched on in a list: it shares a host with a service the list uses. */
export interface SwitchOnClash {
  service: string;
  /** The used services it shares a host with. */
  with: string[];
  keys: string[];
  /** It is a member of a whole bundle that leaves it out, so "Use … instead" can take it. */
  leftOut: boolean;
}

/**
 * Whether switching `name` on in `entries` would clash with a service the list uses; null when it
 * can be switched on (or is used already).
 */
export function switchOnClash<T extends Listed>(entries: readonly string[], name: string, catalog: Catalog<T>): SwitchOnClash | null {
  const index = catalogIndex(catalog);
  const service = index.first(name);
  if (!service) return null;
  const { services, leftOut } = expandEntries(entries, index);
  const used = new Set(services);
  if (used.has(name)) return null;
  const clashes = conflictsWith(
    service,
    index.catalog.filter((s) => used.has(s.name)),
  );
  if (clashes.length === 0) return null;
  return {
    service: name,
    with: clashes.map((c) => c.b),
    keys: [...new Set(clashes.flatMap((c) => c.keys))],
    leftOut: leftOut.some((l) => l.service === name),
  };
}

export function describeSwitchOnClash(c: SwitchOnClash): string {
  return (
    `${c.service} was not switched on: it shares ${c.keys.join(", ")} with ${c.with.join(", ")}, which this list ` +
    `now uses. ${c.leftOut ? `Use “Use ${c.service} instead” to take it.` : `Switch ${c.with.join(", ")} off first.`}`
  );
}

/**
 * Switches one service on or off. On adds it as a single entry, unless it would clash with a
 * service the list uses (see `switchOnClash`): the list then stays as it is, so a change decided
 * on an older view of the list never makes two single entries on one host. Off also turns every
 * whole bundle that holds it into single entries for its other services, so the rest of that
 * bundle stays assigned. Members the bundle used stay. Members it left out come in, in the
 * bundle's order, where they clash with nothing the new list reaches, for example when they only
 * shared a host with the service switched off; the others are not taken over, since as single
 * entries they would clash for real.
 */
export function setSingleService(
  entries: readonly string[],
  name: string,
  on: boolean,
  catalog: Catalog<Listed>,
): string[] {
  const index = catalogIndex(catalog);
  if (on) return switchOnClash(entries, name, index) ? tidy(entries) : tidy([...entries, name]);
  const used = new Set(expandEntries(entries, index).services);
  const split = entries
    .filter((e) => isBundleEntry(e) && index.members(bundleOf(e)).some((s) => s.name === name))
    .sort();
  const splitSet = new Set(split);
  const out = entries.filter((e) => e !== name && !splitSet.has(e));
  const waiting: Listed[] = [];
  for (const entry of split) {
    for (const member of index.members(bundleOf(entry))) {
      if (member.name === name) continue;
      if (used.has(member.name)) out.push(member.name);
      else waiting.push(member);
    }
  }
  // Each one taken clashes with nothing reached, so it only adds itself to what the list reaches: what the list
  // reaches is expanded once, and each one taken joins it and its index of hosts.
  const inOut = new Set(out);
  const reached = new Set(expandEntries(out, index).services);
  const hosts = new HostIndex(index.catalog.filter((s) => reached.has(s.name)));
  for (const member of waiting) {
    if (inOut.has(member.name)) continue;
    if (hosts.firstConflict(member) !== null) continue;
    out.push(member.name);
    inOut.add(member.name);
    if (!reached.has(member.name)) {
      reached.add(member.name);
      for (const service of index.all(member.name)) hosts.add(service);
    }
  }
  return tidy(out);
}

/**
 * Switches one service on in a list: the one switch-on rule, for the Agent Vault tab's picker and `addSingleService`.
 * The list with it added as a single entry (`setSingleService`), or, when it clashes with a service the list uses
 * (`switchOnClash`), the list as it is with that clash, which the caller says in the picker's words.
 */
export function switchServiceOn(entries: readonly string[], name: string, catalog: Catalog<Listed>): { entries: string[]; clash: SwitchOnClash | null } {
  // setSingleService leaves the list as it is on a clash; the clash is handed back so the caller can say it.
  return { entries: setSingleService(entries, name, true, catalog), clash: switchOnClash(entries, name, catalog) };
}

/**
 * Takes a service a bundle leaves out as a single service, so it wins its host. Single entries it
 * clashes with are removed; services from other bundles that clash with it are then left out instead.
 */
export function preferService(entries: readonly string[], name: string, catalog: Catalog<Listed>): string[] {
  const index = catalogIndex(catalog);
  const service = index.first(name);
  if (!service) return tidy(entries);
  // The services the list names singly, looked up by name: which of them clash is all that counts, not their order.
  const rivals = new Set(
    conflictsWith(
      service,
      [...new Set(entries)].flatMap((e) => index.all(e)),
    ).map((c) => c.b),
  );
  return tidy([...entries.filter((e) => !rivals.has(e)), name]);
}

/**
 * Why Add the Service can't switch a service on in a project's list: the catalog does not list it, it clashes with a
 * service the list uses (`with`, by name: never the host), or the list can't be the project's own (`OwnListProblem`).
 * A code, not a sentence, so the type checker makes the sheet word it with its own controls, for its preview and its
 * toast alike.
 */
export type AddServiceProblem =
  | { kind: "not-in-catalog"; service: string }
  | { kind: "clash"; service: string; with: string[] }
  | { kind: OwnListProblem["kind"]; service: string };

/**
 * The settings with `name` switched on in `projectId`'s list, as the Agent Vault tab's picker switches it on
 * (`switchServiceOn` on the list the project has now, the defaults without its own, saved through `changeProjectList`):
 * the one way another tab adds a service to a project (the Connections tab's "Add the Service", whose preview is this
 * write on the document as read). Refused by its code when the catalog does not list the service, it clashes with a
 * service the list uses, or the list would pass a cap; a service the list reaches already changes nothing.
 */
export function addSingleService(settings: Settings, projectId: string, name: string, catalog: readonly Listed[]): Changed<Settings, AddServiceProblem> {
  if (!catalog.some((s) => s.name === name)) return { values: settings, problem: { kind: "not-in-catalog", service: name } };
  if (expandEntries(assignedServices(settings, projectId), catalog).services.includes(name)) return { values: settings, problem: null };
  const { clash } = switchServiceOn(assignedServices(settings, projectId), name, catalog);
  if (clash !== null) return { values: settings, problem: { kind: "clash", service: name, with: clash.with } };
  const changed = changeProjectList(settings, projectId, (list) => switchServiceOn(list, name, catalog).entries);
  return { values: changed.values, problem: changed.problem === null ? null : { kind: changed.problem.kind, service: name } };
}

/**
 * The settings with `projectId`'s own list made `next` of the list it has now (its own, or the defaults it follows):
 * the one place a project's list is changed from what it is, for the Agent Vault tab's picker and `addSingleService`.
 */
export function changeProjectList(settings: Settings, projectId: string, next: (entries: string[]) => readonly string[]): Changed<Settings, OwnListProblem> {
  return setAssignment(settings, projectId, next(assignedServices(settings, projectId)));
}
