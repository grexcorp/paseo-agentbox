// The packages node loads for Paseo's CLI and server, for box mode's owner check (checks.sh, paseo_packages_held):
// the packages given and every package they name in package.json (dependencies, optionalDependencies,
// peerDependencies), and so on, each found where node finds it (the node_modules folders from the package up to /),
// without a list of names by hand.
// Usage: node paseo-packages.mjs <package folder>... Prints one line per path, its kind first:
//   package <folder>  a package, its real folder: every file and folder in it but its node_modules folders' content
//   modules <folder>  a node_modules folder (or a scope folder in one) node looks in for a name, before or where it
//                     finds it: no one but root or the host user may add a package there; also a link that leads
//                     nowhere where node looks for one of these or for a package, which the check refuses
//   closed <folder>   a folder where node looks for a node_modules folder that is missing, before it finds a name or
//                     where it never does: no one but root or the host user may add one there, sticky or not
//   above <folder>    a folder above a package or above a node_modules folder named here, up to /
// A folder the walk through a package checks already (the package's own, not below its node_modules folders) is not
// named as modules, closed or above, nor is a node_modules or closed folder named as above.
// Exits 1 with one line on stderr when a path holds a line break or a package folder cannot be read.
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const roots = process.argv.slice(2);
if (roots.length === 0) fail("usage: paseo-packages.mjs <package folder>...");

const packages = new Set();
const modules = new Set();
const closed = new Set();
const above = new Set();

/** Adds every folder above `path` up to / to `above`. */
function addAbove(path) {
  for (let at = dirname(path); !above.has(at); at = dirname(at)) {
    above.add(at);
    if (at === dirname(at)) break;
  }
}

/**
 * The node_modules folders node looks in for a package name imported from `folder`, nearest first: one in `folder` and
 * in each folder above it up to /, none in a folder named node_modules (node's own order, without the global folders
 * only require() looks in).
 */
function modulesFolders(folder) {
  const folders = [];
  for (let at = folder; ; at = dirname(at)) {
    if (basename(at) !== "node_modules") folders.push(join(at, "node_modules"));
    if (at === dirname(at)) return folders;
  }
}

/**
 * Whether there is an entry at `path`, a link that leads nowhere too: node follows it once someone makes where it leads,
 * so it is no missing node_modules folder, scope or package (the check refuses it as a link).
 */
function present(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The names `folder`'s package.json names as packages it loads; none without a package.json. */
function namesOf(folder) {
  const file = join(folder, "package.json");
  if (!existsSync(file)) return [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    fail(`paseo-packages.mjs: cannot read ${file}`);
  }
  return [
    ...new Set(
      ["dependencies", "optionalDependencies", "peerDependencies"].flatMap((field) =>
        manifest[field] && typeof manifest[field] === "object" ? Object.keys(manifest[field]) : [],
      ),
    ),
  ];
}

const queue = roots.map((root) => {
  try {
    return realpathSync(root);
  } catch {
    return fail(`paseo-packages.mjs: cannot read ${root}`);
  }
});
while (queue.length > 0) {
  const folder = queue.shift();
  if (packages.has(folder)) continue;
  packages.add(folder);
  addAbove(folder);
  for (const name of namesOf(folder)) {
    // The node_modules folders node looks in for `name`, nearest first, as it does: up to the first that holds it.
    for (const folderOfModules of modulesFolders(folder)) {
      if (!present(folderOfModules)) {
        closed.add(dirname(folderOfModules));
        addAbove(folderOfModules);
        continue;
      }
      modules.add(folderOfModules);
      addAbove(folderOfModules);
      if (name.startsWith("@")) {
        const scope = join(folderOfModules, name.split("/")[0]);
        if (present(scope)) modules.add(scope);
      }
      const at = join(folderOfModules, name);
      if (existsSync(at)) {
        queue.push(realpathSync(at));
        break;
      }
      // A link that leads nowhere: others could make where it leads, so it is named, and refused as no folder.
      if (present(at)) modules.add(at);
    }
  }
}

/**
 * Whether the walk through a package checks `path` already, and more strictly: the package's folder or in it, not
 * below one of its node_modules folders (the walk checks that folder, not what lies in it).
 */
const inPackage = (path) =>
  [...packages].some(
    (folder) =>
      path === folder ||
      (path.startsWith(`${folder}/`) &&
        !path
          .slice(folder.length + 1)
          .split("/")
          .slice(0, -1)
          .includes("node_modules")),
  );
const lines = [
  ...[...packages].map((path) => `package ${path}`),
  ...[...modules].filter((path) => !inPackage(path)).map((path) => `modules ${path}`),
  ...[...closed].filter((path) => !inPackage(path)).map((path) => `closed ${path}`),
  ...[...above]
    .filter((path) => !inPackage(path) && !modules.has(path) && !closed.has(path))
    .map((path) => `above ${path}`),
];
if (lines.some((line) => line.includes("\n"))) fail("paseo-packages.mjs: a path holds a line break");
process.stdout.write(lines.map((line) => `${line}\n`).join(""));
