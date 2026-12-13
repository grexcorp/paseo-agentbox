// The plugin's source files, read for the tests that check its source text.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export const ROOT = join(import.meta.dirname, "..");

/** Every TypeScript file in `dirs` (relative to the repo root) and their subfolders: path from the root, and text. */
export function sourcesIn(dirs: readonly string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) out.push([relative(ROOT, path), readFileSync(path, "utf8")]);
    }
  };
  for (const dir of dirs) walk(join(ROOT, dir));
  return out;
}
