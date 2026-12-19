// Run through `node --test` by test/gh-annotations.test.ts: red random tests as fast-check reports them, the failing
// run's error as the cause of fast-check's own error.
import { test } from "node:test";
import fc from "fast-check";

/** fast-check fails at once on the first run: the seed in its message is the one given here. */
const options = { seed: -42, numRuns: 1 };

test("property with violations", () => {
  fc.assert(
    fc.property(fc.constant(0), () => {
      throw new Error(
        [
          "Violations:",
          "  model: the first agent schedule answered 404",
          "  other: a second violation",
          "Events:",
          "  1. start",
        ].join("\n"),
      );
    }),
    options,
  );
});

test("property returning false", async () => {
  await fc.assert(
    fc.asyncProperty(fc.constant(0), async () => false),
    options,
  );
});

test("property with a long violation", () => {
  fc.assert(
    fc.property(fc.constant(0), () => {
      throw new Error(`Violations:\n  model: ${"x".repeat(1000)}\nEvents:`);
    }),
    options,
  );
});
