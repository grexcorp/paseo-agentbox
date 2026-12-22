// Where the tests install a Paseo box mode checks (test/box-mode-install.ts, test/box-mode/host.ts,
// test/box-mode/paseo-update.test.ts): no sticky folder (as the system's temp folder) above it, as box mode refuses a
// Paseo where someone else could add a node_modules folder node looks in (BM14).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The folder the installs lie in, made at the first call: in CI the runner's temp folder, else one in the test user's
 * ~/.cache. Others may pass through it (a box's uid reads the Paseo it runs) but not write it.
 */
export function installsFolder(): string {
  const folder = process.env.RUNNER_TEMP || join(homedir(), ".cache", "paseo-agentbox-tests");
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  return folder;
}

/** The folders installDir made in this process, removed when it ends. */
const made: string[] = [];

/**
 * A new folder for a test's install, its name starting with `prefix`, in installsFolder(); removed when the test
 * process ends, also after a red test, with the rights of a folder in it the test closed given back first.
 */
export function installDir(prefix: string): string {
  const dir = mkdtempSync(join(installsFolder(), prefix));
  if (made.length === 0) {
    process.on("exit", () => {
      for (const each of made) {
        spawnSync("chmod", ["-R", "u+rwx", each]);
        rmSync(each, { recursive: true, force: true });
      }
    });
  }
  made.push(dir);
  return dir;
}
