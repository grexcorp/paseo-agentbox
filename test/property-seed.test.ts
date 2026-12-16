// The seed CI draws for the random tests (`randomSeed`) and the seeds `propertyOptions` takes are one range, so a
// seed CI draws is never refused; fast-check runs at both ends of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { SEED_MAX, SEED_MIN, propertyOptions, randomSeed } from "./switchboard/property";

test("FC_SEED is taken at each end of the seed range and refused one past it", () => {
  assert.deepEqual([SEED_MIN, SEED_MAX], [-(2 ** 31), 2 ** 31 - 1]);
  for (const seed of [SEED_MIN, SEED_MAX]) {
    assert.equal(propertyOptions({ FC_SEED: String(seed) }).seed, seed);
    fc.assert(fc.property(fc.integer(), (n) => Number.isInteger(n)), { seed, numRuns: 10 });
  }
  for (const seed of [SEED_MIN - 1, SEED_MAX + 1, 3_000_000_000]) {
    assert.throws(() => propertyOptions({ FC_SEED: String(seed) }), /must be a whole number/, String(seed));
  }
});

test("the seed CI draws lies in the range propertyOptions takes", () => {
  for (let i = 0; i < 1000; i++) {
    const seed = randomSeed();
    assert.ok(Number.isInteger(seed) && seed >= SEED_MIN && seed <= SEED_MAX, String(seed));
    assert.equal(propertyOptions({ FC_SEED: String(seed) }).seed, seed);
  }
});
