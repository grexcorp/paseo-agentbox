// What `npm test` (scripts/test.mjs) and `npm run test:touched` (scripts/test-touched.mjs) share: two runs of Node's
// test runner. First the files without a cost check, several at once; then the files with one (those that import
// test/linear-cost.ts), one at a time and with no other file beside them, so a busy neighbour (a file that builds a
// whole TypeScript program) does not slow the work a cost check times (docs/classes/more-than-linear-work.md). The
// second run runs also when the first fails, so one run shows every failure. A caller may run one of the two alone
// (`HALVES`): CI runs each in jobs of its own, the first in several parts side by side (`partOf`).
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const DIR = "test";
const COST_IMPORT = /from\s+["']\.\/linear-cost(?:\.ts)?["']/;

/** Every test file of test/, sorted. */
export function testFiles() {
  return readdirSync(DIR)
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => join(DIR, name));
}

/** Whether the test file `file` holds a cost check. */
export function hasCostCheck(file) {
  return COST_IMPORT.test(readFileSync(file, "utf8"));
}

/**
 * Part `index` (from 1) of `total` parts of `files`: the largest file first, each to the part with the least in it so
 * far. Every file is in exactly one part. The size stands for the time a file takes, so there is no list of times to
 * keep; Node's own `--test-shard` deals the files out by name, which put most of the slow ones into one part.
 */
export function partOf(files, index, total, sizeOf = (file) => statSync(file).size) {
  const parts = Array.from({ length: total }, () => ({ size: 0, files: [] }));
  const sized = files.map((file) => ({ file, size: sizeOf(file) })).sort((a, b) => b.size - a.size);
  for (const { file, size } of sized) {
    const least = parts.reduce((a, b) => (b.size < a.size ? b : a));
    least.size += size;
    least.files.push(file);
  }
  return parts[index - 1].files.sort();
}

/**
 * Runs `node --test` on `list` with `options`: whether it passes, and its stdout when `capture` is set (else it goes
 * to this process's).
 */
function run(list, options, capture) {
  if (list.length === 0) return { pass: true, stdout: "" };
  const { status, error, stdout } = spawnSync(process.execPath, ["--import", "tsx", "--test", ...options, ...list], {
    stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (error) console.error(`scripts/test-run.mjs: ${error.message}`);
  return { pass: status === 0, stdout: stdout ?? "" };
}

/** The two runs by name: `others` (the files without a cost check) and `costs` (those with one). */
export const HALVES = ["others", "costs"];

/**
 * Runs `files` in the two runs, each with `options`, or only in those `halves` names: whether all pass, and the
 * stdout of each when `capture` is set.
 */
export function runSplit(files, options, capture = false, halves = HALVES) {
  const costs = files.filter(hasCostCheck);
  const runs = [];
  if (halves.includes("others")) {
    runs.push(
      run(
        files.filter((file) => !costs.includes(file)),
        options,
        capture,
      ),
    );
  }
  if (halves.includes("costs")) runs.push(run(costs, [...options, "--test-concurrency=1"], capture));
  return { pass: runs.every((one) => one.pass), outputs: runs.map((one) => one.stdout) };
}
