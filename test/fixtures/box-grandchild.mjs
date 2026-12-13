#!/usr/bin/env node
// A box command that starts a program which keeps its output open and sleeps, writes that
// program's pid to $XDG_RUNTIME_DIR/grandchild-<first argument>.pid, and ends at once.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], {
  stdio: ["ignore", "inherit", "ignore"],
});
writeFileSync(join(process.env.XDG_RUNTIME_DIR, `grandchild-${process.argv[2]}.pid`), String(grandchild.pid));
grandchild.unref();
process.exit(0);
