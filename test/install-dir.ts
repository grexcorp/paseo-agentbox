// Where the tests install a Paseo box mode checks (test/box-mode-install.ts, test/box-mode/host.ts,
// test/box-mode/paseo-update.test.ts): no sticky folder (as the system's temp folder) above it, as box mode refuses a
// Paseo where someone else could add a node_modules folder node looks in (BM14).
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { tempDir } from "./temp-dir";

/**
 * The folder the installs lie in, made at the first call: in CI the runner's temp folder, else one in the test user's
 * ~/.cache. Others may pass through it (a box's uid reads the Paseo it runs) but not write it.
 */
export function installsFolder(): string {
  const folder = process.env.RUNNER_TEMP || join(homedir(), ".cache", "paseo-agentbox-tests");
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  return folder;
}

/**
 * A new folder for a test's install, its name starting with `prefix`, in installsFolder(); removed when the test
 * process ends, as every folder of tempDir (test/temp-dir.ts) is.
 */
export function installDir(prefix: string): string {
  return tempDir(prefix, installsFolder());
}
