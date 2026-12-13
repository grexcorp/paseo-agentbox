#!/usr/bin/env node
// A box command that notes each start in $XDG_RUNTIME_DIR/runs (its first argument) and never ends.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

appendFileSync(join(process.env.XDG_RUNTIME_DIR, "runs"), `${process.argv[2]}\n`);
setInterval(() => undefined, 60_000);
