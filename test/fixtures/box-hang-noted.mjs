#!/usr/bin/env node
// A box command that notes each start in $XDG_RUNTIME_DIR/runs and never ends.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

appendFileSync(join(process.env.XDG_RUNTIME_DIR, "runs"), "run\n");
setInterval(() => undefined, 60_000);
