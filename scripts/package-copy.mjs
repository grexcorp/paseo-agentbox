// A copy of exactly the files npm publishes for a package (the `npm pack` list), in a fresh folder under the
// system's temp folder, so no node_modules lies in it or above it. `npm run build:check` compiles this copy: an
// import that only a devDependency provides then fails there, as it does on the host.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The files `npm pack` lists for the package in `root`, as paths relative to it. */
function packList(root) {
  const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out)[0].files.map((file) => file.path);
}

/**
 * Copies the files of the package in `root` into a new folder under the temp folder and returns that folder.
 * @param {string} root
 * @returns {Promise<string>}
 */
export async function packageCopy(root) {
  const files = packList(root);
  const copy = await mkdtemp(join(tmpdir(), "paseo-build-check-"));
  try {
    for (const path of files) {
      await mkdir(dirname(join(copy, path)), { recursive: true });
      await copyFile(join(root, path), join(copy, path));
    }
    return copy;
  } catch (error) {
    await rm(copy, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Runs `fn` on a copy of the package in `root` (see packageCopy) and removes the copy afterwards, also when `fn` throws.
 * @template T
 * @param {string} root
 * @param {(copy: string) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withPackageCopy(root, fn) {
  const copy = await packageCopy(root);
  try {
    return await fn(copy);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}
