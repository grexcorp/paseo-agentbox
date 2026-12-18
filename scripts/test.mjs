// `npm test`: every test file of test/, in two runs of Node's test runner. First the files without a cost check, several
// at once; then the files with one (those that import test/linear-cost.ts), one at a time and with no other file
// beside them, so a busy neighbour (a file that builds a whole TypeScript program) does not slow the work a cost check
// times (CONTRIBUTING.md, "More than linear work on text or lists from outside"). The second run runs also when the
// first fails, so one run shows every failure. Arguments are passed to both runs as options of `node --test`.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = "test";
const COST_IMPORT = /from\s+["']\.\/linear-cost(?:\.ts)?["']/;
const REPORTERS = [
  "--test-reporter=spec",
  "--test-reporter-destination=stdout",
  "--test-reporter=./scripts/gh-annotations.mjs",
  "--test-reporter-destination=stdout",
];

const files = readdirSync(DIR)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => join(DIR, name));
const costs = files.filter((file) => COST_IMPORT.test(readFileSync(file, "utf8")));
const others = files.filter((file) => !costs.includes(file));
if (costs.length === 0) {
  console.error(`scripts/test.mjs: no test file in ${DIR}/ imports ./linear-cost; the cost checks would not run alone`);
  process.exit(1);
}

/** Runs `node --test` on `list` with `options`; true when it passes. */
function run(list, options) {
  const { status, error } = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", ...REPORTERS, ...options, ...process.argv.slice(2), ...list],
    { stdio: "inherit" },
  );
  if (error) console.error(`scripts/test.mjs: ${error.message}`);
  return status === 0;
}

const othersPass = run(others, []);
const costsPass = run(costs, ["--test-concurrency=1"]);
process.exitCode = othersPass && costsPass ? 0 : 1;
