// `npm run test:touched -- test/<file>.test.ts ...`: the test files a change touches and every tree check
// (scripts/tree-checks.mjs), in the two runs of scripts/test-run.mjs, under the shared lock (the npm script starts it
// through scripts/locked.sh). Prints one line per file, then only the failing tests (scripts/file-lines.mjs), the
// two runs' output joined into one list. Runs as many files at once as the free memory holds: the tree checks
// gather the files that each build a TypeScript program, and too many of them side by side are killed for memory. Outside CI it
// refuses to start with too little memory at all (scripts/many-tests-guard.mjs).
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { posix } from "node:path";
import { freeMemory } from "./free-memory.mjs";
import { refuseOnLowMemory } from "./many-tests-guard.mjs";
import { DIR, runSplit } from "./test-run.mjs";
import { treeChecks } from "./tree-checks.mjs";

const touched = process.argv.slice(2).map((arg) => posix.normalize(arg.split("\\").join("/")));
const wrong = touched.filter((file) => !(file.startsWith(`${DIR}/`) && file.endsWith(".test.ts") && existsSync(file)));
if (wrong.length > 0) {
  console.error(`scripts/test-touched.mjs: not a test file of ${DIR}/: ${wrong.join(", ")}`);
  process.exit(2);
}
refuseOnLowMemory();

/** What one test file may take at most: one that builds a whole TypeScript program takes about 1.2 GB. */
const PER_FILE = 1.5 * 2 ** 30;

/** As many files at once as the free memory holds, at least one and no more than Node's own default. */
const concurrency = Math.max(1, Math.min(Math.floor(freeMemory() / PER_FILE), availableParallelism() - 1));
const trees = treeChecks();
const files = [...new Set([...touched, ...trees])].sort();
console.log(`${touched.length} touched, ${trees.length} tree checks, ${files.length} files, ${concurrency} at once`);
const { pass, outputs } = runSplit(
  files,
  [
    "--test-reporter=./scripts/file-lines.mjs",
    "--test-reporter-destination=stdout",
    `--test-concurrency=${concurrency}`,
  ],
  true,
);
// Each run's output is its file lines, then after a blank line its failures (scripts/file-lines.mjs).
const parts = outputs.map((out) => {
  const blank = out.indexOf("\n\n");
  return blank === -1 ? [out, ""] : [out.slice(0, blank + 1), out.slice(blank + 2)];
});
/** The file a line names (after its `pass ` or `FAIL `). */
const fileOf = (line) => line.slice(line.indexOf(" ") + 1);
const lines = parts
  .flatMap(([head]) => head.split("\n").filter(Boolean))
  .sort((a, b) => (fileOf(a) < fileOf(b) ? -1 : 1));
const failures = parts.map(([, tail]) => tail).join("");
console.log(lines.join("\n"));
if (failures) console.log(`\n${failures.trimEnd()}`);
process.exitCode = pass ? 0 : 1;
