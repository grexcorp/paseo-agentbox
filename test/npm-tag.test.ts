// scripts/npm-tag.mjs, the one choice of the npm tag the publish workflow stages a version under: a prerelease goes
// to `next`, so `latest` moves only with a version without a prerelease part (CONTRIBUTING.md, "Releasing").
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { npmTag } from "../scripts/npm-tag.mjs";

test("a version with a prerelease part is staged under next", () => {
  for (const version of ["1.0.0-rc.1", "1.0.0-rc1", "1.0.0-rc.2"]) assert.equal(npmTag(version), "next", version);
});

test("a version without a prerelease part is staged under latest", () => {
  for (const version of ["1.0.0", "1.0.1", "10.20.30"]) assert.equal(npmTag(version), "latest", version);
});

test("build metadata alone is no prerelease", () => {
  assert.equal(npmTag("1.0.0+build.5"), "latest");
  assert.equal(npmTag("1.0.0-rc.1+build.5"), "next");
});

test("a string that is no version is refused, so no tag is guessed", () => {
  for (const version of ["", "v1.0.0", "1.0", "latest", "1.0.0-"]) assert.throws(() => npmTag(version), /version/);
});

test("run as a command, it prints the tag of package.json's version", () => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
  const run = spawnSync(process.execPath, ["scripts/npm-tag.mjs"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, `${npmTag(version)}\n`);
});
