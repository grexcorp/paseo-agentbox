#!/usr/bin/env node
// A box command for the actions. `ls --json` lists no box, `profiles --json` no profile. Every other start is noted as one JSON
// line in $XDG_RUNTIME_DIR/runs (arguments, folder, environment), prints a marker on both outputs,
// and then behaves by how the box name begins, since the arguments are fixed:
//   in-use-out, in-use-err  print "<name> is in use" on stdout or stderr, exit 1
//   refuse                  exit 1          bad-args   exit 2          exit-three  exit 3
//   signal                  ends by SIGTERM hang       never ends      slow        exit 0 after 400 ms
//   loud                    prints 1 MiB on both outputs, then "is in use" on both, exit 0
//   grandchild              starts a program that sleeps, writes its pid to grandchild.pid, never ends
//   anything else           exit 0
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args[0] === "ls" || args[0] === "profiles") {
  process.stdout.write("[]");
} else {
  const dir = process.env.XDG_RUNTIME_DIR;
  appendFileSync(join(dir, "runs"), JSON.stringify({ argv: args, cwd: process.cwd(), env: process.env }) + "\n");
  const MARKER = "BOX-OUTPUT-MARKER-5c1e";
  process.stdout.write(MARKER);
  process.stderr.write(MARKER);
  const name = args[1] ?? "";
  const is = (prefix) => name.startsWith(prefix);
  const forever = () => setInterval(() => undefined, 60_000);
  if (is("in-use-out")) {
    process.stdout.write(`\n${name} is in use by a chat\n`);
    process.exitCode = 1;
  } else if (is("in-use-err")) {
    process.stderr.write(`\n${name} is in use by a terminal\n`);
    process.exitCode = 1;
  } else if (is("refuse")) process.exitCode = 1;
  else if (is("bad-args")) process.exitCode = 2;
  else if (is("exit-three")) process.exitCode = 3;
  else if (is("signal")) process.kill(process.pid, "SIGTERM");
  else if (is("hang")) forever();
  else if (is("slow")) setTimeout(() => undefined, 400);
  else if (is("loud")) {
    const lots = MARKER.repeat(Math.ceil((1 << 20) / MARKER.length));
    process.stdout.write(lots + " is in use");
    process.stderr.write(lots + " is in use");
  } else if (is("grandchild")) {
    const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], { stdio: "ignore" });
    writeFileSync(join(dir, "grandchild.pid"), String(grandchild.pid));
    grandchild.unref();
    forever();
  }
}
