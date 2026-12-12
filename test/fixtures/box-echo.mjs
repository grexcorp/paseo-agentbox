#!/usr/bin/env node
// A box command that writes what it was started with (arguments, parent, environment) to
// $XDG_RUNTIME_DIR/seen.json and lists no box.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const seen = { argv: process.argv.slice(2), ppid: process.ppid, cwd: process.cwd(), env: process.env };
writeFileSync(join(process.env.XDG_RUNTIME_DIR, "seen.json"), JSON.stringify(seen));
process.stdout.write("[]");
