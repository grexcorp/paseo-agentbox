// Checks the package copy from scripts/package-copy.mjs (why `npm run build:check` compiles it: there): it holds
// exactly the files npm publishes, no node_modules lies in it or above it, and it is removed afterwards. Runs
// `npm pack --dry-run`, which needs no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { packageCopy, withPackageCopy } from "../scripts/package-copy.mjs";

const root = join(import.meta.dirname, "..");

/** The files `npm pack` lists for the package, computed here apart from the module under test. */
function packList(): string[] {
  const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return (JSON.parse(out) as { files: { path: string }[] }[])[0]!.files.map((file) => file.path).sort();
}

/** Every entry below `dir`, as paths relative to it with `/` between parts. */
function entries(dir: string): { path: string; file: boolean; link: boolean }[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
    const full = join(entry.parentPath, entry.name);
    return {
      path: relative(dir, full).split(sep).join("/"),
      file: entry.isFile(),
      link: lstatSync(full).isSymbolicLink(),
    };
  });
}

test("the copy holds exactly the files npm pack lists, as plain files with the same content, so no tests and no scripts", async () => {
  const copy = await packageCopy(root);
  try {
    const all = entries(copy);
    assert.deepEqual(
      all.filter((entry) => entry.link),
      [],
    );
    const files = all
      .filter((entry) => entry.file)
      .map((entry) => entry.path)
      .sort();
    assert.deepEqual(files, packList());
    assert.ok(!files.some((path) => path.startsWith("test/") || path.startsWith("scripts/")));
    for (const path of files) assert.ok(readFileSync(join(copy, path)).equals(readFileSync(join(root, path))), path);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("no node_modules lies in the copy or in any folder above it", async () => {
  const copy = await packageCopy(root);
  try {
    assert.deepEqual(
      entries(copy).filter((entry) => entry.path.split("/").includes("node_modules")),
      [],
    );
    for (let dir = dirname(copy); ; dir = dirname(dir)) {
      assert.equal(existsSync(join(dir, "node_modules")), false, `node_modules in ${dir}`);
      if (dirname(dir) === dir) break;
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("withPackageCopy hands the copy to its function, returns its result and removes the copy afterwards", async () => {
  let seen = "";
  const result = await withPackageCopy(root, async (copy) => {
    seen = copy;
    assert.ok(existsSync(join(copy, "package.json")));
    return 42;
  });
  assert.equal(result, 42);
  assert.notEqual(seen, "");
  assert.equal(existsSync(seen), false);
});

test("withPackageCopy removes the copy also when its function throws, and passes the error on", async () => {
  let seen = "";
  await assert.rejects(
    withPackageCopy(root, async (copy) => {
      seen = copy;
      throw new Error("compile broke");
    }),
    /compile broke/,
  );
  assert.notEqual(seen, "");
  assert.equal(existsSync(seen), false);
});
