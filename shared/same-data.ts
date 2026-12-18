// The structural compare of plain data in the plugin, in place of `isDeepStrictEqual` from `node:util`, which the
// shipped code does not import (LG3: `util` can write to the daemon's error output through `debuglog`). The
// Connections map's cache compares its whole input with it, so no field the work reads can be left out of the compare
// (N11's `routesOnce`, docs/classes/more-than-linear-work.md); the Switchboard part compares its pair rules, agent
// schedule rules and thread records with it. Not yet: the device settings' check in `client/settings-store.ts` still
// compares by `JSON.stringify`.

/** Whether `value` is an object made as `{ ... }`: its prototype is `Object.prototype`. */
function isPlainObject(value: object): value is Record<string, unknown> {
  return Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Whether `a` and `b` are the same plain data: the same primitive (by `Object.is`, so `NaN` is `NaN` and `0` is not
 * `-0`), arrays of the same length with the same items in order, `Map`s of the same size with the same value under each
 * key (in any order), or plain objects with the same own string keys (in any order) and the same value under each. A
 * key set to `undefined` differs from a missing key. Any other object (a `Set`, a `Date`, an instance of a class, an
 * object without a prototype) is the same only as itself, so such a value counts as changed. Plain data, for which this
 * decides as `isDeepStrictEqual` does, has arrays without holes or named properties, `Map`s with primitive keys and
 * objects without symbol keys; past that it differs: a hole counts as `undefined`, an array's named properties are not
 * read, a `Map` key that is an object matches only itself, and symbol keys are not read. Linear in the size of the
 * data: each item, entry and key is looked at once. It recurses once per level, so two equal values with a cycle, or
 * nested deeper than the stack holds, throw a `RangeError`; it does not detect cycles. Its callers never give it such
 * a value: each compares data of a fixed shape a few levels deep that the plugin builds or a schema checked (the map's
 * lines and placed nodes, a measured point or rectangle, the pair and agent schedule rules, a thread record), never a
 * value from outside as it came.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    for (const [key, value] of a) if (!b.has(key) || !sameData(value, b.get(key))) return false;
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (!Object.hasOwn(b, key) || !sameData(a[key], b[key])) return false;
  return true;
}
