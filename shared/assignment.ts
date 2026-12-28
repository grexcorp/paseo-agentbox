import { conflictsWith, HostIndex, hostKeys } from "./hosts";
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
 * never a walk of the catalog (docs/classes/more-than-linear-work.md; invariant A11).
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
      list = (this.byBundle.get(bundle) ?? [])
        .map((i) => this.catalog[i]!)
        .sort((a, b) => a.name.localeCompare(b.name));
      this.sorted.set(bundle, list);
    }
    return list;
  }

  /** The names of the services that `bundle` holds and no other bundle does. */
  onlyInBundle(bundle: string): ReadonlySet<string> {
    let own = this.onlyIn.get(bundle);
    if (!own) {
      own = new Set(
        (this.byBundle.get(bundle) ?? [])
          .map((i) => this.catalog[i]!)
          .filter((s) => s.bundles.every((b) => b === bundle))
          .map((s) => s.name),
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
      this.grouped = names.map((bundle) => ({
        bundle,
        services: this.byBundle.get(bundle)!.map((i) => this.catalog[i]!),
      }));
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
export function expandEntries<T extends Listed>(
  entries: readonly string[],
  catalog: Catalog<T>,
): {
  services: string[];
  dropped: string[];
  leftOut: LeftOut[];
} {
  return new Expansion(entries, catalogIndex(catalog)).result();
}

/**
 * The services a session in use may go on holding, from what `entries` reach: those, and what was left out only because
 * a service of another whole bundle has its host. Both bundles are assigned whole then, so nothing was taken away; only
 * a new session holds the other service. What a service chosen by name put out was taken away by that choice.
 */
export function stillAssigned(
  entries: readonly string[],
  { services, leftOut }: { services: readonly string[]; leftOut: readonly LeftOut[] },
): Set<string> {
  const named = new Set(entries.filter((entry) => !isBundleEntry(entry)));
  return new Set([...services, ...leftOut.filter((l) => !named.has(l.with)).map((l) => l.service)]);
}

/**
 * A chosen service on a host key in a run of `Expansion`: when it was chosen (its step, -1 for a single entry, those
 * chosen in the order of their names), its name and its keys, as a set: a service on many hosts holds many keys, and
 * each member that clashes with it asks which of its own keys it holds.
 */
interface Holder {
  seq: number;
  name: string;
  keys: ReadonlySet<string>;
}

/** Whether `a` was chosen before `b`. */
const holdsBefore = (a: Holder, b: Holder) => a.seq < b.seq || (a.seq === b.seq && a.name < b.name);

/** A member of a whole bundle as the run met it, in order: its host keys and its fate (met chosen already: skipped). */
interface Step {
  name: string;
  keys: string[];
  fate: "chosen" | "skipped" | "out";
}

/** Another run of a list's whole bundles, from other single entries, as far as it differs from the first run. */
interface Rerun {
  /** Whether a service of `name` is chosen before step `seq`. */
  has(name: string, seq: number): boolean;
  /** The first service chosen before step `seq` on one of `keys` with another name than `name`. */
  firstClash(name: string, keys: readonly string[], seq: number): Holder | null;
}

/**
 * The run of `expandEntries` on one list, the one home of its rule. The picker asks it, per card, what a bundle switched
 * whole would leave out (`wouldLeaveOut`) for a list with the same whole bundles and other single entries: it runs again
 * only the members a changed choice reaches, which a chain of clashes can make every member up to that bundle, so one
 * such question costs at worst one run of the list and the picker's work per drawing is linear in the catalog times a
 * factor that `MAX_ENTRIES` and the picker's `MAX_PREFER_ROWS` bound (docs/classes/more-than-linear-work.md;
 * invariant A11).
 */
export class Expansion<T extends Listed = CatalogService> {
  private readonly chosen: string[] = [];
  /** The steps (-1 for a single entry) at which each name was chosen, ascending. */
  private readonly chosenAt = new Map<string, number[]>();
  private readonly hosts = new HostIndex();
  /** The chosen services on each host key, in the order chosen. */
  private readonly holders = new Map<string, Holder[]>();
  private readonly dropped: string[] = [];
  private readonly leftOut: LeftOut[] = [];
  /** Each member of the list's whole bundles in the order the run meets it. */
  private readonly steps: Step[] = [];
  /** The services chosen as single entries, by name. */
  private readonly singles: Map<string, T>;
  /** The list's whole bundles in the order the run takes them, each with its first step. */
  private readonly bundles: Array<{ bundle: string; start: number }> = [];
  private stepIndex: StepIndex | null = null;

  constructor(
    private readonly entries: readonly string[],
    readonly index: CatalogIndex<T>,
  ) {
    const sorted = [...entries].sort();
    this.singles = this.singlesOf(sorted);
    for (const entry of sorted) if (!isBundleEntry(entry) && !index.first(entry)) this.dropped.push(entry);
    for (const service of this.singles.values()) this.choose(service, -1);
    for (const entry of sorted) {
      if (!isBundleEntry(entry)) continue;
      const bundle = bundleOf(entry);
      this.bundles.push({ bundle, start: this.steps.length });
      const bundleMembers = index.members(bundle);
      if (bundleMembers.length === 0) this.dropped.push(entry);
      for (const member of bundleMembers) {
        const seq = this.steps.length;
        const step: Step = { name: member.name, keys: hostKeys(member.hostPattern), fate: "skipped" };
        this.steps.push(step);
        if (this.chosenAt.has(member.name)) continue;
        const clash = this.hosts.firstConflict(member);
        if (clash) {
          step.fate = "out";
          this.leftOut.push({ service: member.name, bundle, with: clash.b, keys: clash.keys });
        } else {
          step.fate = "chosen";
          this.choose(member, seq);
        }
      }
    }
  }

  /** The services a list's single entries choose, by name in the order chosen: the first of each name. */
  private singlesOf(sorted: readonly string[]): Map<string, T> {
    const singles = new Map<string, T>();
    for (const entry of sorted) {
      if (isBundleEntry(entry)) continue;
      const service = this.index.first(entry);
      if (service && !singles.has(service.name)) singles.set(service.name, service);
    }
    return singles;
  }

  private choose(service: T, seq: number): void {
    this.chosen.push(service.name);
    push(this.chosenAt, service.name, seq);
    this.hosts.add(service);
    const keys = new Set(hostKeys(service.hostPattern));
    for (const key of keys) push(this.holders, key, { seq, name: service.name, keys });
  }

  /** What `expandEntries` answers for the list. */
  result(): { services: string[]; dropped: string[]; leftOut: LeftOut[] } {
    return { services: [...this.chosen].sort(), dropped: [...this.dropped], leftOut: [...this.leftOut] };
  }

  /** Whether `other` names the same whole bundles as this list and `bundle` is not among them. */
  private sameBundles(other: readonly string[], bundle: string): boolean {
    const otherBundles = new Set(other.filter(isBundleEntry).map(bundleOf));
    const own = new Set(this.bundles.map((b) => b.bundle));
    return !own.has(bundle) && otherBundles.size === own.size && [...own].every((b) => otherBundles.has(b));
  }

  /**
   * What the run of `other` with `bundle` added whole leaves out of `bundle`, for a list `other` with this list's whole
   * bundles (`bundle` not among them) and its own single entries: `other` runs only as far as it differs from this
   * list, up to where `bundle` sorts among the whole bundles.
   */
  wouldLeaveOut(other: readonly string[], bundle: string): LeftOut[] {
    if (!this.sameBundles(other, bundle)) {
      return expandEntries([...other, bundleEntry(bundle)], this.index).leftOut.filter((l) => l.bundle === bundle);
    }
    const after = this.bundles.find((b) => bundleEntry(b.bundle) > bundleEntry(bundle));
    const at = after?.start ?? this.steps.length;
    const rerun = this.rerun(other, at);
    const has = new Set<string>();
    const hosts = new HostIndex();
    const out: LeftOut[] = [];
    for (const member of this.index.members(bundle)) {
      if (rerun.has(member.name, at) || has.has(member.name)) continue;
      const keys = hostKeys(member.hostPattern);
      // Every service the run chose before comes before those of this bundle, so its first clash is the run's, if any.
      const first = rerun.firstClash(member.name, keys, at);
      const clash = first
        ? { b: first.name, keys: keys.filter((k) => first.keys.has(k)) }
        : hosts.firstConflict(member);
      if (clash) out.push({ service: member.name, bundle, with: clash.b, keys: clash.keys });
      else {
        has.add(member.name);
        hosts.add(member);
      }
    }
    return out;
  }

  /**
   * The run of `other`'s single entries and this list's whole bundles up to step `until`, as far as it differs from
   * this run. Only the members whose fate a changed choice can change are run again, in their order: a chosen one
   * when a service of another name is chosen before it on one of its keys or one of its name is, a left-out one when
   * a service holding one of its keys before it is no longer chosen and no other holds that key before it, one met
   * chosen already when its name is no longer chosen before it. Any other member meets what it met in this run, so it
   * fares the same.
   */
  private rerun(other: readonly string[], until: number): Rerun {
    const steps = (this.stepIndex ??= stepIndex(this.steps));
    const otherSingles = other === this.entries ? this.singles : this.singlesOf([...other].sort());
    // The other run's holders of each key and choices of each name where they differ from this run's, and the steps
    // still to run again, in order.
    const keyHolders = new Map<string, Holder[]>();
    const nameChosen = new Map<string, number[]>();
    const holdersOf = (key: string) => keyHolders.get(key) ?? this.holders.get(key) ?? [];
    const queue = new MinHeap();
    const queued = new Set<number>();
    /** Queues the steps of `list` (ascending) after `from` and before `to` and `until`. */
    const enqueue = (list: readonly number[] | undefined, from: number, to = Infinity) => {
      if (!list) return;
      for (let i = sortedIndex(list, from + 1); i < list.length && list[i]! < Math.min(to, until); i++) {
        const seq = list[i]!;
        if (!queued.has(seq)) {
          queued.add(seq);
          queue.push(seq);
        }
      }
    };
    const firstEvent = new Set<string>();
    const once = (event: string) => {
      if (firstEvent.has(event)) return false;
      firstEvent.add(event);
      return true;
    };
    const change = (name: string, keys: readonly string[], seq: number, chosen: boolean) => {
      let at = nameChosen.get(name);
      if (!at) nameChosen.set(name, (at = [...(this.chosenAt.get(name) ?? [])]));
      if (chosen) {
        at.splice(sortedIndex(at, seq), 0, seq);
        // Steps are queued from the first change of a kind on; a later one of that kind comes after it.
        if (once(`+name ${name}`)) enqueue(steps.chosenOfName.get(name), seq);
      } else {
        at.splice(at.indexOf(seq), 1);
        if (once(`-name ${name}`)) enqueue(steps.skippedOfName.get(name), seq);
      }
      const holder: Holder = { seq, name, keys: new Set(keys) };
      for (const key of keys) {
        let list = keyHolders.get(key);
        if (!list) keyHolders.set(key, (list = [...(this.holders.get(key) ?? [])]));
        if (chosen) {
          let i = list.length;
          while (i > 0 && holdsBefore(holder, list[i - 1]!)) i--;
          list.splice(i, 0, holder);
          if (once(`+key ${key}`)) enqueue(steps.chosenOnKey.get(key), seq);
        } else {
          list.splice(
            list.findIndex((h) => h.seq === seq && h.name === name),
            1,
          );
          // The left-out steps on the key before its first holder left: no holder there blocks them, and one after
          // it is blocked there or of its name, which is then chosen before it.
          enqueue(steps.outOnKey.get(key), seq, list[0]?.seq ?? Infinity);
        }
      }
    };
    if (otherSingles !== this.singles) {
      for (const [name, service] of this.singles)
        if (!otherSingles.has(name)) change(name, hostKeys(service.hostPattern), -1, false);
      for (const [name, service] of otherSingles)
        if (!this.singles.has(name)) change(name, hostKeys(service.hostPattern), -1, true);
    }
    const has = (name: string, seq: number) =>
      (nameChosen.get(name) ?? this.chosenAt.get(name) ?? []).some((q) => q < seq);
    const firstClash = (name: string, keys: readonly string[], seq: number): Holder | null => {
      let first: Holder | null = null;
      for (const key of keys) {
        for (const h of holdersOf(key)) {
          if (h.seq >= seq) break;
          if (h.name === name) continue;
          if (first === null || holdsBefore(h, first)) first = h;
          if (h.seq >= 0) break;
        }
      }
      return first;
    };
    for (let seq = queue.pop(); seq !== undefined; seq = queue.pop()) {
      const step = this.steps[seq]!;
      let chosen = false;
      if (!has(step.name, seq)) {
        chosen = firstClash(step.name, step.keys, seq) === null;
      }
      if (chosen !== (step.fate === "chosen")) change(step.name, step.keys, seq, chosen);
    }
    return { has, firstClash };
  }
}

/** The steps of a run by fate, each list ascending: on each host key, and of each name. */
interface StepIndex {
  chosenOnKey: Map<string, number[]>;
  outOnKey: Map<string, number[]>;
  chosenOfName: Map<string, number[]>;
  skippedOfName: Map<string, number[]>;
}

function stepIndex(steps: readonly Step[]): StepIndex {
  const index: StepIndex = {
    chosenOnKey: new Map(),
    outOnKey: new Map(),
    chosenOfName: new Map(),
    skippedOfName: new Map(),
  };
  for (const [seq, step] of steps.entries()) {
    if (step.fate === "chosen") push(index.chosenOfName, step.name, seq);
    if (step.fate === "skipped") push(index.skippedOfName, step.name, seq);
    for (const key of step.keys) {
      if (step.fate === "chosen") push(index.chosenOnKey, key, seq);
      if (step.fate === "out") push(index.outOnKey, key, seq);
    }
  }
  return index;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Where `value` goes in the ascending `list` to keep it ascending. */
function sortedIndex(list: readonly number[], value: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The smallest number first. */
class MinHeap {
  private readonly items: number[] = [];
  push(value: number): void {
    const items = this.items;
    items.push(value);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent]! <= value) break;
      items[i] = items[parent]!;
      i = parent;
    }
    items[i] = value;
  }
  pop(): number | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length > 0 && last !== undefined) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= items.length) break;
        const r = l + 1;
        const c = r < items.length && items[r]! < items[l]! ? r : l;
        if (items[c]! >= last) break;
        items[i] = items[c]!;
        i = c;
      }
      items[i] = last;
    }
    return top;
  }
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
 * The summaries made on each index, by their list: the project rows share one index, and every project that follows
 * the defaults (or has the same list) has the same summary, which a run per row would work out once per project.
 */
const summaries = new WeakMap<CatalogIndex, Map<string, string>>();

/**
 * A one-line summary that also shows single services, so a collapsed view never reads as
 * "nothing assigned" when some services are. Made once per list on an index: a list of summaries that passes the
 * catalog's index (made once for the list) costs one run per different list, not one per row.
 */
export function describeAssignment(entries: readonly string[], catalog: Catalog): string {
  if (entries.length === 0) return "No services";
  const index = catalogIndex(catalog);
  let made = summaries.get(index);
  if (!made) summaries.set(index, (made = new Map()));
  const key = JSON.stringify(entries);
  let summary = made.get(key);
  if (summary === undefined) made.set(key, (summary = summaryOf(entries, index)));
  return summary;
}

function summaryOf(entries: readonly string[], index: CatalogIndex): string {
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
export function switchOnClash<T extends Listed>(
  entries: readonly string[],
  name: string,
  catalog: Catalog<T>,
): SwitchOnClash | null {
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
    `${c.service} wasn't switched on: it shares ${c.keys.join(", ")} with ${c.with.join(", ")}, which this list ` +
    `now uses. ${c.leftOut ? `Use “Use Instead” at ${c.service} to take it.` : `Switch ${c.with.join(", ")} off first.`}`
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
export function switchServiceOn(
  entries: readonly string[],
  name: string,
  catalog: Catalog<Listed>,
): { entries: string[]; clash: SwitchOnClash | null } {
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
export function addSingleService(
  settings: Settings,
  projectId: string,
  name: string,
  catalog: readonly Listed[],
): Changed<Settings, AddServiceProblem> {
  if (!catalog.some((s) => s.name === name))
    return { values: settings, problem: { kind: "not-in-catalog", service: name } };
  if (expandEntries(assignedServices(settings, projectId), catalog).services.includes(name))
    return { values: settings, problem: null };
  const { clash } = switchServiceOn(assignedServices(settings, projectId), name, catalog);
  if (clash !== null) return { values: settings, problem: { kind: "clash", service: name, with: clash.with } };
  const changed = changeProjectList(settings, projectId, (list) => switchServiceOn(list, name, catalog).entries);
  return {
    values: changed.values,
    problem: changed.problem === null ? null : { kind: changed.problem.kind, service: name },
  };
}

/**
 * The settings with `projectId`'s own list made `next` of the list it has now (its own, or the defaults it follows):
 * the one place a project's list is changed from what it is, for the Agent Vault tab's picker and `addSingleService`.
 */
export function changeProjectList(
  settings: Settings,
  projectId: string,
  next: (entries: string[]) => readonly string[],
): Changed<Settings, OwnListProblem> {
  return setAssignment(settings, projectId, next(assignedServices(settings, projectId)));
}
