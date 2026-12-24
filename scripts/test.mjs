// `npm test`: every test file of test/, in the two runs of scripts/test-run.mjs. `--half=others` or `--half=costs`
// (first argument) runs only that run, as CI's test jobs do; without it both run. `--part=<index>/<total>` after
// `--half=others` runs only that part of its files. The other arguments are passed to the runs as options of
// `node --test`. Outside CI it refuses to start with too little memory
// (scripts/many-tests-guard.mjs).
import { refuseOnLowMemory } from "./many-tests-guard.mjs";
import { partOf } from "./test-parts.mjs";
import { DIR, HALVES, hasCostCheck, runSplit, testFiles } from "./test-run.mjs";

const REPORTERS = [
  "--test-reporter=spec",
  "--test-reporter-destination=stdout",
  "--test-reporter=./scripts/gh-annotations.mjs",
  "--test-reporter-destination=stdout",
];

let args = process.argv.slice(2);
let halves = HALVES;
const chosen = /^--half=(.*)$/.exec(args[0] ?? "");
if (chosen) {
  if (!HALVES.includes(chosen[1])) {
    console.error(`scripts/test.mjs: --half takes ${HALVES.join(" or ")}, not "${chosen[1]}"`);
    process.exit(2);
  }
  halves = [chosen[1]];
  args = args.slice(1);
}

let files = testFiles();
if (!files.some(hasCostCheck)) {
  console.error(`scripts/test.mjs: no test file in ${DIR}/ imports ./linear-cost; the cost checks would not run alone`);
  process.exit(1);
}
const part = /^--part=(.*)$/.exec(args[0] ?? "");
if (part) {
  const [, index, total] = (/^([1-9]\d*)\/([1-9]\d*)$/.exec(part[1]) ?? []).map(Number);
  if (!(index <= total) || halves.join() !== "others") {
    console.error(`scripts/test.mjs: --part takes <index>/<total> such as 1/3, after --half=others, not "${part[1]}"`);
    process.exit(2);
  }
  files = partOf(
    files.filter((file) => !hasCostCheck(file)),
    index,
    total,
  );
  args = args.slice(1);
}
refuseOnLowMemory();
process.exitCode = runSplit(files, [...REPORTERS, ...args], false, halves).pass ? 0 : 1;
