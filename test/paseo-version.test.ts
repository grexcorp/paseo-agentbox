// The least Paseo the plugin runs on: one fact, named in the manifest and said the same in the docs a user reads first.
// And the Paseo the tests build and run against: every @getpaseo package on the SDK's exact version, so none drifts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FLOOR } from "../box-mode/paseo-updater.mjs";
import { ROOT } from "./sources";

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

test("the least Paseo is 0.22.4 (its hook before the port script), and README, OVERVIEW, the guide and the setup name that version and no other", () => {
  const manifest = JSON.parse(read("paseo-plugin.json")) as { requirements?: { paseo?: string } };
  assert.equal(manifest.requirements?.paseo, ">=0.22.4");
  const least = manifest.requirements!.paseo!.slice(">=".length);
  // Box mode's floor is the first nightly of that release with the hook (getpaseo/paseo#14382).
  assert.equal(FLOOR.split("-")[0], least);
  for (const file of ["README.md", "OVERVIEW.md", "docs/setup.md", "docs/guide/which-setup.md"]) {
    const named = [...read(file).matchAll(/Paseo (\d+\.\d+\.\d+) or later/g)].map((m) => m[1]);
    assert.ok(named.length > 0, `${file} names no least Paseo`);
    assert.deepEqual(new Set(named), new Set([least]), file);
  }
});

test("every @getpaseo package among the devDependencies is pinned to one exact version, the SDK's", () => {
  const manifest = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> };
  const paseo = Object.entries(manifest.devDependencies).filter(([name]) => name.startsWith("@getpaseo/"));
  assert.deepEqual(
    paseo.map(([name]) => name),
    ["@getpaseo/cli", "@getpaseo/client", "@getpaseo/plugin"],
  );
  const sdk = manifest.devDependencies["@getpaseo/plugin"];
  assert.match(sdk!, /^\d+\.\d+\.\d+$/, "the SDK is pinned to an exact version");
  for (const [name, version] of paseo) assert.equal(version, sdk, name);
});
