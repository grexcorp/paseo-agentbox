// The least Paseo the plugin runs on: one fact, named in the manifest and said the same in the docs a user reads first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./sources";

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

test("the least Paseo is 0.21.0 (its ProjectIcon), and README, OVERVIEW and the setup name that version and no other", () => {
  const manifest = JSON.parse(read("paseo-plugin.json")) as { requirements?: { paseo?: string } };
  assert.equal(manifest.requirements?.paseo, ">=0.21.0");
  const least = manifest.requirements!.paseo!.slice(">=".length);
  for (const file of ["README.md", "OVERVIEW.md", "docs/setup.md"]) {
    const named = [...read(file).matchAll(/Paseo (\d+\.\d+\.\d+) or later/g)].map((m) => m[1]);
    assert.ok(named.length > 0, `${file} names no least Paseo`);
    assert.deepEqual(new Set(named), new Set([least]), file);
  }
});
