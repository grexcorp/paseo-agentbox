// The Paseo the box mode tests run (`npm run test:box-mode`): a copy of the devDependency's @getpaseo/cli and
// @getpaseo/server under node_modules/.box-mode-paseo, its server patched for box mode (box-mode/apply-patch.mjs), as
// the starter starts only a patched Paseo. The devDependency itself stays as npm installed it, for the other tests.
// Copies again when the devDependency's version changed or the copy's patched allocator is not one
// box-mode/allocator-sha256.txt allows (an older patch); fails, starting no test, when the patch does not fit.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const from = join(root, "node_modules", "@getpaseo");
const to = join(root, "node_modules", ".box-mode-paseo", "node_modules", "@getpaseo");
const version = (dir) => JSON.parse(readFileSync(join(dir, "server", "package.json"), "utf8")).version;
const patched = join(to, "server", "dist", "server", "server", "workspace-service-port-allocator.js");
const allowed = readFileSync(join(root, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
const sum = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

if (!existsSync(patched) || version(to) !== version(from) || !allowed.includes(sum(patched))) {
  rmSync(to, { recursive: true, force: true });
  for (const name of ["cli", "server"])
    cpSync(join(from, name), join(to, name), { recursive: true, verbatimSymlinks: true });
  const r = spawnSync(process.execPath, [join(root, "box-mode", "apply-patch.mjs"), join(to, "server")], {
    stdio: "inherit",
  });
  if (r.status !== 0) {
    rmSync(to, { recursive: true, force: true });
    process.exit(r.status ?? 1);
  }
}
