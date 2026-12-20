// Patches the devDependency's @getpaseo/server for box mode (box-mode/apply-patch.mjs) before the box mode tests: the
// starter starts only a patched Paseo. Run by `npm run test:box-mode`; does nothing when the allocator already is the
// patched one, and fails, writing nothing, when the patch does not fit.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const server = join(root, "node_modules", "@getpaseo", "server");
const allocator = join(server, "dist", "server", "server", "workspace-service-port-allocator.js");
const sum = createHash("sha256").update(readFileSync(allocator)).digest("hex");
const allowed = readFileSync(join(root, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
if (!allowed.includes(sum)) {
  const r = spawnSync(process.execPath, [join(root, "box-mode", "apply-patch.mjs"), server], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
