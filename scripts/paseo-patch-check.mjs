// The nightly check of a new Paseo (CI's job paseo-upstream): does box mode's patch (box-mode/apply-patch.mjs) fit
// this @getpaseo/server, and is its patched allocator one box-mode/allocator-sha256.txt allows? Patches a copy, never
// the folder it is given. Under GitHub Actions each cause of a red check is one error annotation naming the version
// and the file and anchor, the files naming `portScript`, or the hash. A new hash goes into the allowlist only by hand,
// after a look at the diff of the patched allocator (.claude/skills/upstream-watch/SKILL.md, "Keeping it current").
// Usage: node scripts/paseo-patch-check.mjs <path to @getpaseo/server>. Exit 1 when red.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { escape } from "./gh-annotations.mjs";

const root = join(import.meta.dirname, "..");
const APPLY_PATCH = join(root, "box-mode", "apply-patch.mjs");
const ALLOWLIST = join(root, "box-mode", "allocator-sha256.txt");
const ALLOCATOR = "workspace-service-port-allocator.js";

const args = process.argv.slice(2);
if (args.length !== 1) {
  console.error("usage: node scripts/paseo-patch-check.mjs <path to @getpaseo/server>");
  process.exit(2);
}
const server = args[0];
const version = JSON.parse(readFileSync(join(server, "package.json"), "utf8")).version;

/** Reports one cause of a red check: as an annotation under GitHub Actions, as a plain line elsewhere. */
function red(title, message) {
  process.exitCode = 1;
  const full = `Paseo ${version}: ${title}`;
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=${escape(full, true)}::${escape(message, false)}`);
  else console.log(`RED ${full}: ${message}`);
}

const fit = spawnSync(process.execPath, [APPLY_PATCH, "--check", server], { encoding: "utf8" });
process.stderr.write(fit.stdout + fit.stderr);
const misfits = fit.stdout
  .split("\n")
  .filter((line) => line.startsWith("MISFIT "))
  .map((line) => line.slice("MISFIT ".length));
if (fit.status !== 0) {
  for (const misfit of misfits) red("the box-mode patch does not fit", misfit);
  // An error the check did not report as a misfit (a patched file that moved away): its error line names the cause.
  const error = fit.stderr.split("\n").find((line) => /^\w*Error\b/.test(line));
  if (!misfits.length)
    red("the box-mode patch check failed", `apply-patch.mjs --check exited ${fit.status}${error ? `: ${error}` : ""}`);
  process.exit(1);
}

const copy = mkdtempSync(join(tmpdir(), "paseo-patch-check-"));
try {
  cpSync(join(server, "dist"), join(copy, "dist"), { recursive: true, verbatimSymlinks: true });
  const patched = spawnSync(process.execPath, [APPLY_PATCH, copy], { encoding: "utf8" });
  if (patched.status !== 0) {
    process.stderr.write(patched.stdout + patched.stderr);
    red("the box-mode patch failed", `apply-patch.mjs exited ${patched.status} on a copy`);
  } else {
    const sum = createHash("sha256")
      .update(readFileSync(join(copy, "dist", "server", "server", ALLOCATOR)))
      .digest("hex");
    if (readFileSync(ALLOWLIST, "utf8").split("\n").includes(sum))
      console.log(`Paseo ${version}: the box-mode patch fits, the patched allocator ${sum} is allowed`);
    else
      red(
        "the patched allocator is not allowed",
        `${ALLOCATOR} patched has sha256 ${sum}, which box-mode/allocator-sha256.txt does not list: check its diff by hand before adding it`,
      );
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
}
