// `npm run test:box-mode`: every test file of test/box-mode/, against a real Podman. `-- --part=<index>/<total>` runs only
// that part of them (scripts/test-parts.mjs), as CI's jobs `box-mode-tests-part` do.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { chosenPart } from "./test-parts.mjs";

const DIR = "test/box-mode";
const REPORTERS = ["spec", "./scripts/gh-annotations.mjs", "./scripts/gh-durations.mjs"];

const all = readdirSync(DIR)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => join(DIR, name));
const args = process.argv.slice(2);
const files = args.length === 0 ? all : args.length === 1 ? chosenPart(all, args[0]) : null;
if (!files || files.length === 0) {
  console.error(
    `scripts/test-box-mode.mjs: takes --part=<index>/<total> such as 1/2 or nothing, not "${args.join(" ")}"`,
  );
  process.exit(2);
}
const reporters = REPORTERS.flatMap((name) => [`--test-reporter=${name}`, "--test-reporter-destination=stdout"]);
const { status, error } = spawnSync(process.execPath, ["--import", "tsx", "--test", ...reporters, ...files], {
  stdio: "inherit",
});
if (error) console.error(`scripts/test-box-mode.mjs: ${error.message}`);
process.exitCode = status ?? 1;
