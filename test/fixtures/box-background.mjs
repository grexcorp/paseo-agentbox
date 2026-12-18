#!/usr/bin/env node
// A box command that starts a program in its process group without handing it the output, as Podman
// leaves a container's helpers running after its command ended; writes "<that program's pid> <its own pid>" to
// $XDG_RUNTIME_DIR/background-<first argument>.pid, prints an empty list and ends with exit 0.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const background = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], { stdio: "ignore" });
writeFileSync(
  join(process.env.XDG_RUNTIME_DIR, `background-${process.argv[2]}.pid`),
  `${background.pid} ${process.pid}`,
);
background.unref();
process.stdout.write("[]");
