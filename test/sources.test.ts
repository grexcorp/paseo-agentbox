import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { shippedSources, sourcesIn } from "./sources";

/** A folder with `files` in it, each holding its own path. */
function tree(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "av-sources-"));
  for (const file of files) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), file);
  }
  return root;
}

test("the source checks read every script file in a folder, whatever its module kind", () => {
  const scripts = [
    "server/a.ts",
    "server/b.tsx",
    "server/c.mts",
    "server/d.cts",
    "server/deep/e.js",
    "server/f.mjs",
    "server/g.cjs",
    "server/h.jsx",
  ];
  const root = tree([...scripts, "server/i.json", "server/j.md", "other/k.ts"]);
  try {
    assert.deepEqual(
      sourcesIn(["server"], root)
        .map(([file]) => file)
        .sort(),
      scripts,
    );
    assert.deepEqual(
      sourcesIn(["server"], root).find(([file]) => file === "server/c.mts"),
      ["server/c.mts", "server/c.mts"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the plugin's shipped code is every script file its package lists, in a folder or by name", () => {
  const files = ["paseo-plugin.json", "index.client.tsx", "index.server.ts", "assets/", "server/"];
  const shipped = ["index.client.tsx", "index.server.ts", "server/a.ts", "server/deep/b.mts"];
  const root = tree([
    ...shipped,
    "paseo-plugin.json",
    "assets/icon.svg",
    "index.other.ts",
    "test/c.ts",
    "scripts/d.ts",
  ]);
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ files }));
    assert.deepEqual(
      shippedSources(root)
        .map(([file]) => file)
        .sort(),
      shipped,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the plugin's shipped code takes a folder named without a trailing slash, and fails on an entry it cannot read", () => {
  const shipped = ["index.server.ts", "server/a.ts", "shared/deep/b.ts"];
  const root = tree([...shipped, "README.md"]);
  try {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ files: ["README.md", "index.server.ts", "server", "shared/"] }),
    );
    assert.deepEqual(
      shippedSources(root)
        .map(([file]) => file)
        .sort(),
      shipped,
    );
    for (const entry of ["client/", "missing.ts", "dist/*.js"]) {
      writeFileSync(join(root, "package.json"), JSON.stringify({ files: ["server/", entry] }));
      assert.throws(() => shippedSources(root), new RegExp(entry.replace(/[.*]/g, "\\$&")), entry);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
