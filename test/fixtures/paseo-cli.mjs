#!/usr/bin/env node
// A stand-in for Paseo's CLI, started as `paseo` from a test's PATH. It notes each start in
// $PASEO_HOME/runs (its arguments, one line), writes its pid to $PASEO_HOME/pid and behaves as
// $PASEO_HOME/behavior says (default echo). With `paseo` it answers as Paseo, through the same
// test/switchboard/paseo-schedules.ts as the in-process fake, its schedules kept in $PASEO_HOME/paseo.json.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Module from "node:module";

const MARKER = "PASEO-OUTPUT-MARKER-7d2a";
const home = process.env.PASEO_HOME;
writeFileSync(join(home, "pid"), String(process.pid));
appendFileSync(join(home, "runs"), `${JSON.stringify(process.argv.slice(2))}\n`);
let behavior = "echo";
try {
  behavior = readFileSync(join(home, "behavior"), "utf8").trim();
} catch {
  // The default.
}
const forever = () => setInterval(() => undefined, 60_000);

switch (behavior) {
  case "echo":
    // What it was started with (`program`: the file the system ran; `moduleFolders`: the folders node searches for a
    // module beside the program's own), and an answer as `schedule delete` gives it.
    writeFileSync(
      join(home, "seen.json"),
      JSON.stringify({
        program: process.argv[1],
        argv: process.argv.slice(2),
        cwd: process.cwd(),
        env: process.env,
        moduleFolders: Module.globalPaths,
      }),
    );
    process.stdout.write(JSON.stringify({ id: "a0000001", status: "deleted" }));
    break;
  case "paseo": {
    // Node strips the types of the shared module itself: this program runs outside the test runner.
    const { carryOutAsPaseo } = await import("../switchboard/paseo-schedules.ts");
    const file = join(home, "paseo.json");
    let state = { schedules: [], counter: 0 };
    try {
      state = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // No schedules yet.
    }
    const output = carryOutAsPaseo(state, process.argv.slice(2), new Date().toISOString());
    writeFileSync(file, JSON.stringify(state));
    process.stderr.write(output.stderr);
    process.stdout.write(output.stdout);
    process.exitCode = output.code;
    break;
  }
  case "hang":
    process.stdout.write(MARKER);
    process.stderr.write(MARKER);
    forever();
    break;
  case "grandchild": {
    // Starts a program that keeps the output open and sleeps, notes its pid, and ends at once.
    const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], {
      stdio: ["ignore", "inherit", "ignore"],
    });
    writeFileSync(join(home, "grandchild.pid"), String(grandchild.pid));
    grandchild.unref();
    process.exit(0);
    break;
  }
  case "orphan-ok":
  case "orphan-exit":
  case "orphan-not-json": {
    // Starts a program that lets go of the output and sleeps, notes its pid, then answers and ends.
    const orphan = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], { stdio: "ignore" });
    writeFileSync(join(home, "grandchild.pid"), String(orphan.pid));
    orphan.unref();
    if (behavior === "orphan-ok") process.stdout.write("[]");
    else if (behavior === "orphan-exit") process.exitCode = 1;
    else process.stdout.write("not json");
    break;
  }
  case "big-stdout":
  case "big-stderr": {
    // More than 1 MiB on one stream, then waits, with a program of its own holding the output.
    const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    writeFileSync(join(home, "grandchild.pid"), String(grandchild.pid));
    grandchild.unref();
    const stream = behavior === "big-stdout" ? process.stdout : process.stderr;
    stream.write(MARKER.repeat(Math.ceil((2 << 20) / MARKER.length)));
    forever();
    break;
  }
  case "fail":
    // Paseo's error shape on the error output, with the marker in its message; the marker on the output.
    process.stdout.write(MARKER);
    process.stderr.write(JSON.stringify({ error: { code: "SCHEDULE_FAILED", message: MARKER } }));
    process.exitCode = 1;
    break;
  case "fail-odd-code":
    // An error code that is not of Paseo's shape: the marker itself.
    process.stderr.write(JSON.stringify({ error: { code: MARKER, message: MARKER } }));
    process.exitCode = 3;
    break;
  case "not-json":
    process.stdout.write(`${MARKER} {`);
    process.stderr.write(MARKER);
    break;
  case "signal":
    process.stdout.write(MARKER);
    process.kill(process.pid, "SIGTERM");
    forever();
    break;
  default:
    process.exitCode = 9;
}
