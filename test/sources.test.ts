import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sourcesIn } from "./sources";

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
  const scripts = ["server/a.ts", "server/b.tsx", "server/c.mts", "server/d.cts", "server/deep/e.js", "server/f.mjs", "server/g.cjs", "server/h.jsx"];
  const root = tree([...scripts, "server/i.json", "server/j.md", "other/k.ts"]);
  try {
    assert.deepEqual(sourcesIn(["server"], root).map(([file]) => file).sort(), scripts);
    assert.deepEqual(sourcesIn(["server"], root).find(([file]) => file === "server/c.mts"), ["server/c.mts", "server/c.mts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
