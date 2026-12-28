// Whether npm last installed into a folder exactly what a package-lock.json asks for, for scripts/worktree.sh, which
// then copies its node_modules instead of installing again. Compares the record npm keeps of an install
// (node_modules/.package-lock.json) with the lock file, package by package: a folder pulled since its last install has
// a newer lock file than install. It does not look at the packages themselves. Optional packages may be missing, as npm
// leaves out those of other platforms. Usage:
// node scripts/installed-as-locked.mjs <folder with node_modules> <package-lock.json>; exits 0 when it does, else 1.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [folder, lockFile] = process.argv.slice(2);
const packages = (path) => JSON.parse(readFileSync(path, "utf8")).packages;

function installedAsLocked() {
  let installed, locked;
  try {
    installed = packages(join(folder, "node_modules", ".package-lock.json"));
    locked = packages(lockFile);
  } catch {
    // Not installed, or not by npm: nothing to copy.
    return false;
  }
  delete locked[""];
  const same = Object.keys(installed).every((key) => JSON.stringify(installed[key]) === JSON.stringify(locked[key]));
  return same && Object.keys(locked).every((key) => key in installed || locked[key].optional === true);
}

process.exitCode = installedAsLocked() ? 0 : 1;
