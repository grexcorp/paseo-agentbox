// The plugin's source files, read for the tests that check its source text.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export const ROOT = join(import.meta.dirname, "..");

/** A script file Node or a bundler may load: TypeScript or JavaScript, ES module or CommonJS, with or without JSX. */
const SCRIPT = /\.[cm]?[jt]sx?$/;

/**
 * Every script file (`SCRIPT`) in `dirs` (relative to `root`, the repo's) and their subfolders: path from the root,
 * and text. Not only `.ts` and `.tsx`: a checked file can import any of them, so a check that skipped one would not
 * read all the code.
 */
export function sourcesIn(dirs: readonly string[], root = ROOT): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (SCRIPT.test(entry.name)) out.push([relative(root, path), readFileSync(path, "utf8")]);
    }
  };
  for (const dir of dirs) walk(join(root, dir));
  return out;
}

/**
 * Every script file the plugin ships (`SCRIPT`, by the `files` of `root`'s package.json: a folder's, and one named
 * there), with its text. The one list for the checks that hold for all of the plugin's code, such as LG3's of child
 * processes.
 */
export function shippedSources(root = ROOT): Array<[string, string]> {
  const { files } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files: string[] };
  const folders = files.filter((entry) => entry.endsWith("/")).map((entry) => entry.slice(0, -1));
  const named = files.filter((entry) => !entry.endsWith("/") && SCRIPT.test(entry));
  return [...named.map((file): [string, string] => [file, readFileSync(join(root, file), "utf8")]), ...sourcesIn(folders, root)];
}
