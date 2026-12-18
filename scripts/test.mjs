// `npm test`: every test file of test/, in the two runs of scripts/test-run.mjs. Arguments are passed to both runs as
// options of `node --test`.
import { DIR, hasCostCheck, runSplit, testFiles } from "./test-run.mjs";

const REPORTERS = [
  "--test-reporter=spec",
  "--test-reporter-destination=stdout",
  "--test-reporter=./scripts/gh-annotations.mjs",
  "--test-reporter-destination=stdout",
];

const files = testFiles();
if (!files.some(hasCostCheck)) {
  console.error(`scripts/test.mjs: no test file in ${DIR}/ imports ./linear-cost; the cost checks would not run alone`);
  process.exit(1);
}
process.exitCode = runSplit(files, [...REPORTERS, ...process.argv.slice(2)]).pass ? 0 : 1;
