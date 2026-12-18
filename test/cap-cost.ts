// What a cap on a settings document costs: whether items are read past it, and how long a refusal takes.
import assert from "node:assert/strict";

/** `n` copies of `item`, as an array or a record, counting how often an item is read. */
export function watched(n: number, item: (i: number) => unknown, as: "array" | "record") {
  let reads = 0;
  const value: unknown[] | Record<string, unknown> = as === "array" ? new Array<unknown>(n) : {};
  for (let i = 0; i < n; i++) {
    Object.defineProperty(value, as === "array" ? i : `box:b${i}`, {
      enumerable: true,
      get: () => {
        reads++;
        return item(i);
      },
    });
  }
  return { value, reads: () => reads };
}

/**
 * Asserts that `refuse` turns `value` down at about the cost of listing its keys once, the least
 * a record's cap can cost: at most twice that plus 10 ms. A parse of every entry costs four to seven
 * times as much. Both are timed in turn and at their best of five, so a busy machine slows both alike.
 */
export function refusedAtKeyCost(name: string, value: object, refuse: () => boolean) {
  assert.equal(refuse(), false, name);
  const timed = (run: () => unknown) => {
    const started = performance.now();
    run();
    return performance.now() - started;
  };
  let [keys, ms] = [Infinity, Infinity];
  for (let i = 0; i < 5; i++) {
    keys = Math.min(
      keys,
      timed(() => Object.keys(value).length),
    );
    ms = Math.min(ms, timed(refuse));
  }
  assert.ok(ms <= 2 * keys + 10, `${name}: ${ms.toFixed(0)} ms, listing its keys ${keys.toFixed(0)} ms`);
}
