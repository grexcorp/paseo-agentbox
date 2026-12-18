// Paseo's lists (projects, providers) have no cap, so the Switchboard part and the Connections sheet look an item up in
// one through a map made once, never by a walk of the list per item (docs/classes/more-than-linear-work.md; invariants
// SN7 and SN8).

/** The first entry for each key, as a walk with `find` would meet it. */
export function firstBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const k = key(item);
    if (!map.has(k)) map.set(k, item);
  }
  return map;
}
