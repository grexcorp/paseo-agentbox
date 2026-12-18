// The seed and runs of the random tests have one reader, `propertyOptions` in `test/property.ts`: the seed CI draws
// (`randomSeed`) and the seeds it takes are one range, so a seed CI draws is never refused; fast-check runs at both
// ends of it. The source check below finds every other read of `FC_SEED` or `FC_RUNS` in `test/` and `scripts/`, read
// as the compiler parses the code, in these shapes: a property `x.FC_SEED`, a key `x["FC_SEED"]` written as a string,
// a destructured key (`const { FC_SEED } = process.env`), and `"FC_SEED" in x`. An object literal that sets the
// variable (`propertyOptions({ FC_SEED: "7" })`) is no read; comments and texts are not code. It does not see a key
// built at run time (`env[name]`), the module's own way of reading.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import ts from "typescript";
import { SEED_MAX, SEED_MIN, propertyOptions, randomSeed } from "./property";
import { nodesIn, parseSource, propertyName } from "./source-code";
import { sourcesIn } from "./sources";

const READER = "test/property.ts";
const NAMES = new Set(["FC_SEED", "FC_RUNS"]);

/** The reads of `FC_SEED` or `FC_RUNS` in `code` of `file` outside the reader, as `file:line: name`. */
function directReads(file: string, code: string): string[] {
  if (file === READER) return [];
  const source = parseSource(file, code);
  return nodesIn(source).flatMap((node) => {
    const name = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
          ? node.propertyName
            ? propertyName(node.propertyName)
            : ts.isIdentifier(node.name)
              ? node.name.text
              : null
          : ts.isBinaryExpression(node) &&
              node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
              ts.isStringLiteralLike(node.left)
            ? node.left.text
            : null;
    if (name === null || !NAMES.has(name)) return [];
    return [`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${name}`];
  });
}

test("seed source check: outside test/property.ts, nothing in test/ or scripts/ reads FC_SEED or FC_RUNS", () => {
  const found = sourcesIn(["test", "scripts"]).flatMap(([file, code]) => directReads(file, code));
  assert.deepEqual(found, []);
});

test("seed source check: it finds a direct read of FC_SEED or FC_RUNS in each shape, and leaves comments, texts and an object that sets them alone", () => {
  assert.deepEqual(
    directReads(
      "test/a.test.ts",
      "const params = { seed: Number(process.env.FC_SEED ?? 1), numRuns: Number(process.env.FC_RUNS ?? 2) };\n",
    ),
    ["test/a.test.ts:1: FC_SEED", "test/a.test.ts:1: FC_RUNS"],
  );
  assert.deepEqual(directReads("test/a.test.ts", 'const seed = process.env["FC_SEED"];\n'), [
    "test/a.test.ts:1: FC_SEED",
  ]);
  assert.deepEqual(directReads("test/a.test.ts", "const { FC_RUNS } = process.env;\n"), ["test/a.test.ts:1: FC_RUNS"]);
  assert.deepEqual(directReads("test/a.test.ts", 'const { "FC_SEED": seed } = process.env;\n'), [
    "test/a.test.ts:1: FC_SEED",
  ]);
  assert.deepEqual(directReads("test/a.test.ts", 'const { ["FC_SEED"]: seed } = process.env;\n'), [
    "test/a.test.ts:1: FC_SEED",
  ]);
  assert.deepEqual(directReads("scripts/a.mjs", 'const set = "FC_RUNS" in process.env;\n'), [
    "scripts/a.mjs:1: FC_RUNS",
  ]);
  assert.deepEqual(
    directReads(
      "test/a.test.ts",
      '// set FC_SEED and FC_RUNS to explore further\nconst text = "FC_SEED=7";\npropertyOptions({ seed: 1, numRuns: 2 }, { FC_SEED: "7", "FC_RUNS": "3" });\n',
    ),
    [],
  );
  assert.deepEqual(directReads(READER, "const seed = process.env.FC_SEED;\n"), []);
});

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
