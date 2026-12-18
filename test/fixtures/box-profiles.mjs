#!/usr/bin/env node
// A box command whose `ls --json` lists one box and whose `profiles --json` behaves by the word in
// $XDG_RUNTIME_DIR/profiles-mode, since the arguments are fixed. Each start and end is noted as one
// JSON line in $XDG_RUNTIME_DIR/times.
//   (no file)   two profiles and one invalid entry   exit-two    exit 2         signal   ends by SIGTERM
//   hang        never ends                           big         over 1 MiB     not-json not JSON
//   object      a JSON object                        over        51 profiles
//   grandchild  starts a program that keeps the output open, writes its pid to grandchild-profiles.pid, never ends
//   slow        both commands answer after 400 ms
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "BOX-OUTPUT-MARKER-5c1e";
const dir = process.env.XDG_RUNTIME_DIR;
const command = process.argv[2];
let mode = "";
try {
  mode = readFileSync(join(dir, "profiles-mode"), "utf8").trim();
} catch {
  // No mode: the valid list.
}
const note = (event) => appendFileSync(join(dir, "times"), JSON.stringify({ command, event, at: Date.now() }) + "\n");
const answer = (text) => {
  const write = () => process.stdout.write(text, () => note("end"));
  if (mode === "slow") setTimeout(write, 400);
  else write();
};
const forever = () => setInterval(() => undefined, 60_000);
note("start");
process.stderr.write(MARKER);
if (command === "ls") {
  answer(
    JSON.stringify([
      { name: "web", state: "running", imageCurrent: true, preview: null, role: null, profile: "lean", memory: "4g" },
    ]),
  );
} else if (mode === "exit-two") process.stdout.write(MARKER, () => process.exit(2));
else if (mode === "signal") process.stdout.write(MARKER, () => process.kill(process.pid, "SIGTERM"));
else if (mode === "hang") {
  process.stdout.write(MARKER);
  forever();
} else if (mode === "big") {
  process.stdout.write(MARKER.repeat(Math.ceil((2 << 20) / MARKER.length)));
  forever();
} else if (mode === "not-json") process.stdout.write(`${MARKER} [`);
else if (mode === "object") process.stdout.write(JSON.stringify({ name: MARKER }));
else if (mode === "over") {
  process.stdout.write(
    JSON.stringify(Array.from({ length: 51 }, (_, i) => ({ name: `p${i}`, title: MARKER, about: "" }))),
  );
} else if (mode === "grandchild") {
  const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], {
    stdio: ["ignore", "inherit", "ignore"],
  });
  writeFileSync(join(dir, "grandchild-profiles.pid"), String(grandchild.pid));
  grandchild.unref();
  forever();
} else {
  answer(
    JSON.stringify([
      { name: "lean", title: "Lean", about: "Fewer tools, faster start." },
      { name: "web", title: "Web", about: "For web projects.", extra: MARKER },
      { name: "Bad", title: MARKER, about: "" },
    ]),
  );
}
