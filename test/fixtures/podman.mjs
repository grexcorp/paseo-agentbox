#!/usr/bin/env node
// A stand-in for Podman, started as `podman` from the PATH (test/box-fixtures.ts, `podmanFolder`). Every start is noted
// as one JSON line in $XDG_RUNTIME_DIR/podman-runs (arguments, folder, environment). `ps` prints the file
// $XDG_RUNTIME_DIR/podman-ps.json as it is (`[]` without it); any other start prints a marker on both outputs and
// behaves by how its last argument (the container) begins:
//   agent-vault-refuse   exit 125, as Podman for a container it does not know
//   agent-vault-hang     never ends
//   anything else        exit 0
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = process.env.XDG_RUNTIME_DIR;
appendFileSync(join(dir, "podman-runs"), JSON.stringify({ argv: args, cwd: process.cwd(), env: process.env }) + "\n");
if (args[0] === "ps") {
  const list = join(dir, "podman-ps.json");
  process.stdout.write(existsSync(list) ? readFileSync(list, "utf8") : "[]");
} else {
  const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
  process.stdout.write(MARKER);
  process.stderr.write(MARKER);
  const container = args.at(-1) ?? "";
  if (container.startsWith("agent-vault-refuse")) process.exitCode = 125;
  else if (container.startsWith("agent-vault-hang")) setInterval(() => undefined, 60_000);
}
