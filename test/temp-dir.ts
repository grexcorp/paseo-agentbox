// The one home of the tests' temporary folders (docs/classes/test-temp-folders.md): every test file and helper in
// test/ makes a temporary folder here and nowhere else, so each is removed when its process ends, also after a red
// test or a throw. "no file in test/ makes a temporary folder or names the system's temp folder past
// test/temp-dir.ts" (test/temp-dir.tree.test.ts) holds every other file to it.
// Lists no folder itself (no readdir here): a test that imports it does not become a tree check (scripts/tree-checks.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The folders tempDir made in this process and has not removed yet. */
const made: string[] = [];
/** Whether this process hands its folders over to a later one (handTempDirsOver), so removes none. */
let handedOver = false;

/**
 * Removes `dir` whole: first gives the user back the rights to every folder in it a test closed (a folder of mode 0311
 * or 0000 cannot be listed or entered, so not emptied), then removes it; what a box's uid owns there (box mode's tests
 * under rootless Podman) goes through `podman unshare`, as the host user maps to its root. Says on stderr when a
 * folder stays, as the process ends anyway.
 */
function remove(dir: string): void {
  spawnSync("chmod", ["-R", "u+rwx", dir]);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    spawnSync("podman", ["unshare", "rm", "-rf", dir]);
  }
  if (existsSync(dir)) process.stderr.write(`test/temp-dir.ts: could not remove ${dir}\n`);
}

/**
 * A new folder, its name starting with `prefix`, in `parent` (the system's temp folder unless given), removed when
 * this process ends (on `exit`, so also after a red test or an uncaught throw; not when a signal kills the process).
 */
export function tempDir(prefix: string, parent: string = tmpdir()): string {
  const dir = mkdtempSync(join(parent, prefix));
  if (handedOver) return dir;
  if (made.length === 0) process.once("exit", () => made.splice(0).reverse().forEach(remove));
  made.push(dir);
  return dir;
}

/**
 * From now on this process removes none of its folders, made before or after: for a process that sets up what later
 * processes use and one of them removes (test/box-mode/moved-on.ts, whose host test/box-mode/moved-off.ts removes).
 */
export function handTempDirsOver(): void {
  handedOver = true;
  made.length = 0;
}
