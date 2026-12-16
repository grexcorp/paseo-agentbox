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
 * The services an assignment reaches with the given catalog, and the entries that reach nothing
 * any more: a service no longer granted, or a bundle with none of its services granted.
 *
 * Services chosen one by one come first. A service a whole bundle brings in is left out when it
 * shares a host with one already chosen, since one session cannot hold both; this keeps a bundle
 * that gains such a service later from blocking the project's sessions.
 */
export function expandEntries(entries: readonly string[], catalog: readonly Listed[]): {
  services: string[];
  dropped: string[];
  leftOut: LeftOut[];
} {
  // One index of the catalog and one of the chosen services' hosts, so each entry and member costs its own lookups.
  const named = firstByName(catalog);
  const members = membersIndex(catalog);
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
    const service = named.get(entry);
    if (!service) dropped.push(entry);
    else if (!has.has(service.name)) choose(service);
  }
  for (const entry of [...entries].sort()) {
    if (!isBundleEntry(entry)) continue;
    const bundle = bundleOf(entry);
    const bundleMembers = members(bundle);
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

/** The first service of each name in `catalog`, as a walk with `find` meets it. */
function firstByName<T extends Listed>(catalog: readonly T[]): Map<string, T> {
  const named = new Map<string, T>();
  for (const service of catalog) if (!named.has(service.name)) named.set(service.name, service);
  return named;
}

/**
 * A bundle's services in the order `expandEntries` takes them, from one pass over `catalog` made on the first ask:
 * each bundle's list is sorted when it is first asked for.
 */
function membersIndex<T extends Listed>(catalog: readonly T[]): (bundle: string) => readonly T[] {
  let byBundle: Map<string, T[]> | null = null;
  const sorted = new Set<string>();
  return (bundle) => {
    if (byBundle === null) {
      byBundle = new Map();
      for (const service of catalog) {
        for (const b of new Set(service.bundles)) {
          const list = byBundle.get(b);
          if (list) list.push(service);
          else byBundle.set(b, [service]);
        }
      }
    }
    const list = byBundle.get(bundle) ?? [];
    if (!sorted.has(bundle)) {
      list.sort((a, b) => a.name.localeCompare(b.name));
      sorted.add(bundle);
    }
    return list;
  };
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
export function bundleGroups(catalog: readonly CatalogService[]): BundleGroup[] {
  const names = [...new Set(catalog.flatMap((s) => s.bundles))].sort();
  const groups: BundleGroup[] = names.map((bundle) => ({
    bundle,
    services: catalog.filter((s) => s.bundles.includes(bundle)),
  }));
  const loose = catalog.filter((s) => s.bundles.length === 0);
  if (loose.length > 0) groups.push({ bundle: null, services: loose });
  return groups;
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
export function describeAssignment(entries: readonly string[], catalog: readonly CatalogService[]): string {
  if (entries.length === 0) return "No services";
  const { services, dropped, leftOut } = expandEntries(entries, catalog);
  const reached = new Set(services);
  const parts: string[] = [];
  for (const group of bundleGroups(catalog)) {
    const { whole, on, total } = bundleState(group, entries, reached);
    if (whole) parts.push(`${group.bundle} (whole bundle)`);
    else if (on.length > 0) {
      parts.push(`${group.bundle ?? "other"}: ${on.length} of ${total} (${on.join(", ")})`);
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
export function setWholeBundle(
  entries: readonly string[],
  bundle: string,
  on: boolean,
  catalog: readonly Listed[],
): string[] {
  // Single entries of services that only this bundle holds are folded into it; a service that is
  // also in another bundle keeps its entry, so that bundle stays as the user set it.
  const own = new Set(
    catalog.filter((s) => s.bundles.includes(bundle) && s.bundles.every((b) => b === bundle)).map((s) => s.name),
  );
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
export function switchOnClash(entries: readonly string[], name: string, catalog: readonly Listed[]): SwitchOnClash | null {
  const service = catalog.find((s) => s.name === name);
  if (!service) return null;
  const { services, leftOut } = expandEntries(entries, catalog);
  const used = new Set(services);
  if (used.has(name)) return null;
  const clashes = conflictsWith(
    service,
    catalog.filter((s) => used.has(s.name)),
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
  catalog: readonly Listed[],
): string[] {
  if (on) return switchOnClash(entries, name, catalog) ? tidy(entries) : tidy([...entries, name]);
  const used = new Set(expandEntries(entries, catalog).services);
  const membersOf = membersIndex(catalog);
  const split = entries
    .filter((e) => isBundleEntry(e) && membersOf(bundleOf(e)).some((s) => s.name === name))
    .sort();
  const splitSet = new Set(split);
  const out = entries.filter((e) => e !== name && !splitSet.has(e));
  const waiting: Listed[] = [];
  for (const entry of split) {
    for (const member of membersOf(bundleOf(entry))) {
      if (member.name === name) continue;
      if (used.has(member.name)) out.push(member.name);
      else waiting.push(member);
    }
  }
  // Each one taken clashes with nothing reached, so it only adds itself to what the list reaches: what the list
  // reaches is expanded once, and each one taken joins it and its index of hosts.
  const inOut = new Set(out);
  const reached = new Set(expandEntries(out, catalog).services);
  const withName = new Map<string, Listed[]>();
  for (const service of catalog) {
    const list = withName.get(service.name);
    if (list) list.push(service);
    else withName.set(service.name, [service]);
  }
  const hosts = new HostIndex(catalog.filter((s) => reached.has(s.name)));
  for (const member of waiting) {
    if (inOut.has(member.name)) continue;
    if (hosts.firstConflict(member) !== null) continue;
    out.push(member.name);
    inOut.add(member.name);
    if (!reached.has(member.name)) {
      reached.add(member.name);
      for (const service of withName.get(member.name) ?? []) hosts.add(service);
    }
  }
  return tidy(out);
}

/**
 * Switches one service on in a list: the one switch-on rule, for the Agent Vault tab's picker and `addSingleService`.
 * The list with it added as a single entry (`setSingleService`), or, when it clashes with a service the list uses
 * (`switchOnClash`), the list as it is with that clash, which the caller says in the picker's words.
 */
export function switchServiceOn(entries: readonly string[], name: string, catalog: readonly Listed[]): { entries: string[]; clash: SwitchOnClash | null } {
  // setSingleService leaves the list as it is on a clash; the clash is handed back so the caller can say it.
  return { entries: setSingleService(entries, name, true, catalog), clash: switchOnClash(entries, name, catalog) };
}

/**
 * Takes a service a bundle leaves out as a single service, so it wins its host. Single entries it
 * clashes with are removed; services from other bundles that clash with it are then left out instead.
 */
export function preferService(entries: readonly string[], name: string, catalog: readonly Listed[]): string[] {
  const service = catalog.find((s) => s.name === name);
  if (!service) return tidy(entries);
  const listed = new Set(entries);
  const rivals = new Set(
    conflictsWith(
      service,
      catalog.filter((s) => listed.has(s.name)),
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
