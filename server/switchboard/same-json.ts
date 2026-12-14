// The one equality of plain JSON values in the Switchboard part, in place of `isDeepStrictEqual` from `node:util`,
// which the shipped code does not import (LG3: `util` can write to the daemon's error output through `debuglog`).

/** Whether `value` is an object made as `{ ... }`: its prototype is `Object.prototype`. */
function isPlainObject(value: object): value is Record<string, unknown> {
  return Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Whether `a` and `b` are the same plain JSON value: the same primitive (by `Object.is`), arrays of the same length
 * with the same items in order, or plain objects with the same own keys (in any order) and the same value under each.
 * A key set to `undefined` differs from a missing key. Any other object (a `Date`, a `Map`, an object without
 * `Object.prototype`) is the same only as itself, so such a value counts as changed.
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameJson(item, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
}
