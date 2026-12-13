#!/usr/bin/env node
// A box command that notes each run of `ls` in $XDG_RUNTIME_DIR/runs and lists no box (and no
// profile) after 300 ms.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv[2] === "ls") appendFileSync(join(process.env.XDG_RUNTIME_DIR, "runs"), "run\n");
setTimeout(() => process.stdout.write("[]"), 300);
