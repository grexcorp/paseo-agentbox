#!/usr/bin/env node
// A stand-in for Git, started as `git` from the PATH (test/box-fixtures.ts, `podmanFolder`), only for
// `git config --global --get KEY`: prints the file $HOME/git-KEY as it is and ends 0, or ends 1 without it (as Git for
// a key that is not set). With the file $HOME/git-fail it ends 128 for every key, as Git that cannot read its
// configuration. Every start is noted as one JSON line in $HOME/git-runs (arguments, environment).
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const home = process.env.HOME;
appendFileSync(join(home, "git-runs"), JSON.stringify({ argv: args, env: process.env }) + "\n");
const file = join(home, `git-${args.at(-1)}`);
if (existsSync(join(home, "git-fail"))) {
  process.exitCode = 128;
} else if (
  args.length === 4 &&
  args[0] === "config" &&
  args[1] === "--global" &&
  args[2] === "--get" &&
  existsSync(file)
) {
  process.stdout.write(readFileSync(file, "utf8"));
} else {
  process.exitCode = 1;
}
