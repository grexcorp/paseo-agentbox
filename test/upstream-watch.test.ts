// The upstream watch builds the plugin in a throwaway copy against the newest @getpaseo/plugin
// (.claude/skills/upstream-watch/collect.sh). What it installs there comes from install-specs.mjs, run here as
// collect.sh runs it, without network, and collect.sh is checked to install nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", ".claude/skills/upstream-watch/install-specs.mjs");

/** The packages the watch installs for `latest`, given the copy's package.json and the SDK's peers as npm prints them. */
function specs(latest: string, pkg: object, peers: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "av-watch-"));
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
    writeFileSync(join(dir, "peers.json"), peers);
    const out = execFileSync(process.execPath, [SCRIPT, latest, join(dir, "package.json"), join(dir, "peers.json")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.split("\n").filter(Boolean);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PLUGIN = { devDependencies: { "@getpaseo/plugin": "0.21.2", react: "19.1.0", zod: "4.6.7" } };

test("the watch installs the newest SDK with each exact peer the plugin pins, so an SDK on another zod builds", () => {
  const peers = { "@getpaseo/client": "0.20.3", react: ">=19.1.0 <20", zod: "4.4.3" };
  assert.deepEqual(specs("0.20.3", PLUGIN, JSON.stringify(peers)), ["@getpaseo/plugin@0.20.3", "zod@4.4.3"]);
});

test("the watch installs only the SDK when it has no peers", () => {
  assert.deepEqual(specs("0.22.0", PLUGIN, ""), ["@getpaseo/plugin@0.22.0"]);
});

test("the watch passes on no peer and no SDK version that is not a plain version", () => {
  const peers = { zod: "4.4.3 --foreground-scripts", react: "file:../react" };
  assert.deepEqual(specs("0.22.0", PLUGIN, JSON.stringify(peers)), ["@getpaseo/plugin@0.22.0"]);
  assert.throws(() => specs("0.22.0 --foreground-scripts", PLUGIN, ""));
});

test("collect.sh installs into the copy only what install-specs.mjs gives, with no package of its own", () => {
  const collect = readFileSync(join(import.meta.dirname, "..", ".claude/skills/upstream-watch/collect.sh"), "utf8");
  // Commands as the shell reads them: continued lines joined, comments left out.
  const commands = collect
    .replace(/\\\n/g, " ")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));
  const installs = commands.filter((line) => /\bnpm\s+(install|i|add)\b/.test(line));
  assert.equal(installs.length, 1, installs.join("\n"));
  const words = installs[0]!.slice(installs[0]!.search(/\bnpm\s+install\b/)).split(/\s+/).filter(Boolean);
  const packages = words.slice(2).filter((word) => !word.startsWith("--"));
  assert.deepEqual(packages.slice(0, packages.indexOf("||")), ["$specs"], installs[0]);
  const assigned = commands.filter((line) => /\bspecs=/.test(line));
  assert.deepEqual(
    assigned.map((line) => line.trim().split(/\s+/).slice(0, 5).join(" ")),
    ['specs=$(node "$skill/install-specs.mjs" "$latest" "$copy/package.json" "$run/sdk-peers.json")'],
  );
});
