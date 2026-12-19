/**
 * Infisical refuses one session holding two services that share a host pattern entry
 * (`ServiceHostConflict`). An entry is `host` or `host:port` (port 443 when omitted), the pattern
 * a comma-separated list. Only identical `host:port` keys conflict; a wildcard covering a host is
 * not a conflict.
 */

const DEFAULT_PORT = "443";

export function hostKeys(hostPattern: string | null | undefined): string[] {
  if (!hostPattern) return [];
  const keys = new Set<string>();
  for (const raw of hostPattern.split(",")) {
    let entry = raw.trim().toLowerCase();
    if (!entry) continue;
    let host: string;
    let port = DEFAULT_PORT;
    if (entry.startsWith("[")) {
      const end = entry.indexOf("]");
      if (end < 0) continue;
      host = entry.slice(0, end + 1);
      const rest = entry.slice(end + 1);
      if (rest.startsWith(":") && rest.length > 1) port = rest.slice(1);
    } else {
      const colon = entry.lastIndexOf(":");
      if (colon > 0 && entry.indexOf(":") === colon) {
        port = entry.slice(colon + 1) || DEFAULT_PORT;
        entry = entry.slice(0, colon);
      }
      host = entry.replace(/\.$/, "");
    }
    keys.add(`${host}:${port}`);
  }
  return [...keys];
}

export interface HostConflict {
  a: string;
  b: string;
  keys: string[];
}

type Hosted = { name: string; hostPattern: string | null };

/** A service as `HostIndex` holds it: where it was added, its name and its keys. */
interface Held {
  at: number;
  name: string;
  keys: ReadonlySet<string>;
}

/**
 * Services by host key, for checking a candidate against all of them at a cost of its keys and the services that
 * share one, never a walk over all of them: made once per list, then asked once per candidate.
 */
export class HostIndex {
  private readonly holders = new Map<string, Held[]>();
  private added = 0;

  constructor(services: Iterable<Hosted> = []) {
    for (const service of services) this.add(service);
  }

  add(service: Hosted): void {
    const held: Held = { at: this.added++, name: service.name, keys: new Set(hostKeys(service.hostPattern)) };
    for (const key of held.keys) {
      const list = this.holders.get(key);
      if (list) list.push(held);
      else this.holders.set(key, [held]);
    }
  }

  /** The services added that conflict with `candidate`, in the order added (what `conflictsWith` answers). */
  conflicts(candidate: Hosted): HostConflict[] {
    const partners = new Map<number, Shared>();
    for (const key of hostKeys(candidate.hostPattern)) {
      for (const held of this.holders.get(key) ?? []) {
        if (held.name !== candidate.name) sharedKey(partners, held, key);
      }
    }
    return conflictsOf(candidate.name, partners);
  }

  /** The first of `conflicts(candidate)`, or null: each key's list is read up to its first service of another name. */
  firstConflict(candidate: Hosted): HostConflict | null {
    const keys = hostKeys(candidate.hostPattern);
    let first: Held | null = null;
    for (const key of keys) {
      const held = this.holders.get(key)?.find((h) => h.name !== candidate.name);
      if (held && (first === null || held.at < first.at)) first = held;
    }
    return first === null ? null : conflictOf(candidate.name, keys, first);
  }
}

function conflictOf(a: string, keys: readonly string[], b: Held): HostConflict {
  return { a, b: b.name, keys: keys.filter((k) => b.keys.has(k)) };
}

/** A partner met in a walk over a service's keys, with the keys it shares, in the order of that service's keys. */
type Shared = { held: Held; keys: string[] };

/**
 * Notes that `held` shares `key`: the walk over a service's keys collects each partner's keys as it meets them, so a
 * service on many hosts beside many partners costs its keys and the partners met, not its keys once per partner.
 */
function sharedKey(partners: Map<number, Shared>, held: Held, key: string): void {
  const met = partners.get(held.at);
  if (met) met.keys.push(key);
  else partners.set(held.at, { held, keys: [key] });
}

/** The conflicts of `a` with the partners its walk met, in the order they were added. */
function conflictsOf(a: string, partners: ReadonlyMap<number, Shared>): HostConflict[] {
  return [...partners.values()].sort((x, y) => x.held.at - y.held.at).map((p) => ({ a, b: p.held.name, keys: p.keys }));
}

/**
 * Every pair of the given services that cannot share a session, in the order of the first and then the second. Each
 * service is checked only against those that share one of its keys, so a list without conflicts costs one pass.
 */
export function findConflicts(services: ReadonlyArray<Hosted>): HostConflict[] {
  const keyed = services.map((s, at): Held => ({ at, name: s.name, keys: new Set(hostKeys(s.hostPattern)) }));
  const holders = new Map<string, Held[]>();
  for (const held of keyed) {
    for (const key of held.keys) {
      const list = holders.get(key);
      if (list) list.push(held);
      else holders.set(key, [held]);
    }
  }
  const conflicts: HostConflict[] = [];
  for (const a of keyed) {
    const later = new Map<number, Shared>();
    for (const key of a.keys) for (const b of holders.get(key)!) if (b.at > a.at) sharedKey(later, b, key);
    for (const conflict of conflictsOf(a.name, later)) conflicts.push(conflict);
  }
  return conflicts;
}

/** Services that conflict with `candidate` when added to `chosen`, in their order there; one pass over `chosen`. */
export function conflictsWith(candidate: Hosted, chosen: ReadonlyArray<Hosted>): HostConflict[] {
  return new HostIndex(chosen).conflicts(candidate);
}

export function describeConflict(conflict: HostConflict): string {
  return `${conflict.a} and ${conflict.b} both cover ${conflict.keys.join(", ")}; one session cannot hold both.`;
}

/** The `host:port` key of a URL: port 443 for https and 80 for http when omitted. */
export function urlHostKey(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const port = url.port || (url.protocol === "http:" ? "80" : "443");
  return `${url.hostname.toLowerCase().replace(/\.$/, "")}:${port}`;
}

/** Whether one of the keys covers `key`; `*.example.com` covers every subdomain of example.com. */
export function keyCovered(key: string, keys: readonly string[]): boolean {
  if (keys.includes(key)) return true;
  const colon = key.lastIndexOf(":");
  const host = key.slice(0, colon);
  const port = key.slice(colon + 1);
  return keys.some((k) => {
    if (!k.startsWith("*.")) return false;
    const c = k.lastIndexOf(":");
    if (k.slice(c + 1) !== port) return false;
    const suffix = k.slice(1, c); // ".example.com"
    return host.endsWith(suffix) && host.length > suffix.length;
  });
}
