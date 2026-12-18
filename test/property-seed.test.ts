// The seed and runs of the random tests have one reader, `propertyOptions` in `test/property.ts`: the seed CI draws
// (`randomSeed`) and the seeds it takes are one range, so a seed CI draws is never refused; fast-check runs at both
// ends of it. The lint rule invariant/seed-range (lint-rules/seed-range.mjs) holds that single reader: it reports every
// other read of `FC_SEED` or `FC_RUNS` in `test/` and `scripts/`. The tests here check the reader and the range.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { SEED_MAX, SEED_MIN, propertyOptions, randomSeed } from "./property";

test("FC_SEED and FC_RUNS set seed and runs; unset or empty they keep the defaults the file names", () => {
  const defaults = { seed: 45, numRuns: 100 };
  assert.deepEqual(propertyOptions(defaults, {}), { seed: 45, numRuns: 100 });
  assert.deepEqual(propertyOptions({ seed: 20261215, numRuns: 200 }, {}), { seed: 20261215, numRuns: 200 });
  assert.deepEqual(propertyOptions(defaults, { FC_SEED: "", FC_RUNS: " " }), { seed: 45, numRuns: 100 });
  assert.deepEqual(propertyOptions(defaults, { FC_SEED: "-7", FC_RUNS: "1000" }), { seed: -7, numRuns: 1000 });
  for (const env of [
    { FC_SEED: "1.5" },
    { FC_SEED: "x" },
    { FC_SEED: "abc" },
    { FC_SEED: "4294967296" },
    { FC_RUNS: "0" },
    { FC_RUNS: "1e3" },
  ]) {
    assert.throws(() => propertyOptions(defaults, env), /must be a whole number/, JSON.stringify(env));
  }
});

test("FC_SEED is taken at each end of the seed range and refused one past it", () => {
  const defaults = { seed: 45, numRuns: 100 };
  assert.deepEqual([SEED_MIN, SEED_MAX], [-(2 ** 31), 2 ** 31 - 1]);
  for (const seed of [SEED_MIN, SEED_MAX]) {
    assert.equal(propertyOptions(defaults, { FC_SEED: String(seed) }).seed, seed);
    fc.assert(
      fc.property(fc.integer(), (n) => Number.isInteger(n)),
      { seed, numRuns: 10 },
    );
  }
  for (const seed of [SEED_MIN - 1, SEED_MAX + 1, 3_000_000_000]) {
    assert.throws(() => propertyOptions(defaults, { FC_SEED: String(seed) }), /must be a whole number/, String(seed));
  }
});

test("the seed CI draws lies in the range propertyOptions takes", () => {
  for (let i = 0; i < 1000; i++) {
    const seed = randomSeed();
    assert.ok(Number.isInteger(seed) && seed >= SEED_MIN && seed <= SEED_MAX, String(seed));
    assert.equal(propertyOptions({ seed: 45, numRuns: 100 }, { FC_SEED: String(seed) }).seed, seed);
  }
});
