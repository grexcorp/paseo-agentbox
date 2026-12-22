// box-mode/node-paths.cjs, which box mode's starter (paseo-daemon-ns.sh) puts into the daemon's NODE_OPTIONS: Node's
// module search of the daemon and of every Node process it starts with its environment holds neither HOME's
// `.node_modules` and `.node_libraries` nor NODE_PATH, while HOME itself stays as it was (PASEO_HOME in box mode, which
// the boxes' user can write). Without Podman; the real daemon in test/box-mode/node-paths.test.ts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PRELOAD = join(import.meta.dirname, "..", "box-mode", "node-paths.cjs");

const dir = mkdtempSync(join(tmpdir(), "box-mode-node-paths-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A module `name` in `folder` that leaves a mark beside the test's files when it is loaded. */
function plant(folder: string, name: string): string {
  const mark = join(dir, `loaded-${name}`);
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, "index.js"), `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "");\n`);
  return mark;
}

const home = join(dir, "home");
const nodePath = join(dir, "node-path");
const marks = [
  plant(join(home, ".node_modules"), "bufferutil"),
  plant(join(home, ".node_libraries"), "utf-8-validate"),
  plant(nodePath, "planted"),
];

/** What a Node process started with this environment sees: its search, its HOME, and which planted module loaded. */
const PROBE = `
const tried = {};
for (const name of ["bufferutil", "utf-8-validate", "planted"]) {
  try { require(name); tried[name] = "loaded"; } catch (error) { tried[name] = error.code; }
}
process.stdout.write(JSON.stringify({ paths: require.resolve.paths("bufferutil"), home: process.env.HOME, tried }));
`;

/** Runs the probe in node, then once more in a child it starts with its own environment, as Paseo starts its worker. */
function probe(env: NodeJS.ProcessEnv) {
  const child = `${PROBE}; process.stdout.write("\\n");
require("node:child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(PROBE)}], { env: process.env, stdio: "inherit" });`;
  const r = spawnSync(process.execPath, ["-e", child], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\n").map((line) => JSON.parse(line) as { paths: string[]; home: string; tried: object });
}

test("node paths: with the preload no Node process of the daemon searches HOME or NODE_PATH, and HOME stays", () => {
  const seen = probe({
    PATH: process.env.PATH,
    HOME: home,
    NODE_PATH: nodePath,
    NODE_OPTIONS: `--require "${PRELOAD}"`,
  });
  assert.equal(seen.length, 2);
  for (const { paths, home: seenHome, tried } of seen) {
    for (const path of paths) {
      assert.ok(
        ![home, nodePath].some((folder) => path === folder || path.startsWith(`${folder}/`)),
        `${path} is in the search: ${paths.join(", ")}`,
      );
    }
    assert.equal(seenHome, home);
    assert.deepEqual(tried, {
      bufferutil: "MODULE_NOT_FOUND",
      "utf-8-validate": "MODULE_NOT_FOUND",
      planted: "MODULE_NOT_FOUND",
    });
  }
  for (const mark of marks) assert.ok(!existsSync(mark), `${mark} was loaded`);
});

test("node paths: without the preload node finds what lies in HOME and NODE_PATH (what the preload takes away)", () => {
  const paths = probe({ PATH: process.env.PATH, HOME: home, NODE_PATH: nodePath })[0]?.paths ?? [];
  assert.ok(paths.includes(join(home, ".node_modules")), paths.join(", "));
  assert.ok(paths.includes(join(home, ".node_libraries")), paths.join(", "));
  assert.ok(paths.includes(nodePath), paths.join(", "));
  for (const mark of marks) rmSync(mark, { force: true });
});
