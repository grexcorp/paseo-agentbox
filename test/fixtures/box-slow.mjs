#!/usr/bin/env node
// A box command that notes each run in $XDG_RUNTIME_DIR/runs and lists no box after 300 ms.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

appendFileSync(join(process.env.XDG_RUNTIME_DIR, "runs"), "run\n");
setTimeout(() => process.stdout.write("[]"), 300);
