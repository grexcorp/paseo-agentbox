// A Paseo install as npm -g lays it out, for the tests of box mode's starter (test/box-mode-starter.test.ts) and
// setup (test/box-mode-setup.test.ts): only the files they and node read, the files the patch changes and reads, copied
// from the devDependency.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
/**
 * The packages setup's neutral-start.sh looks up from Paseo's server: its esbuild and the modules Paseo hands the
 * plugin at run time, as the devDependency's @getpaseo/server finds them. @getpaseo/plugin is copied, not linked: the
 * starter and setup check who may change each of its files (box-mode/checks.sh, paseo_packages_held).
 */
const serverRequire = createRequire(join(ROOT, "node_modules", "@getpaseo", "server", "package.json"));
const SERVER_PACKAGES = ["esbuild", "zod", "@getpaseo/plugin"].map((name) => {
  const folder = (serverRequire.resolve.paths(name) ?? [])
    .map((modules) => join(modules, name))
    .find((at) => existsSync(join(at, "package.json")));
  assert.ok(folder !== undefined, `the devDependency's @getpaseo/server finds no ${name}`);
  return { name, at: realpathSync(folder) };
});
export const APPLY_PATCH = join(ROOT, "box-mode", "apply-patch.mjs");
/** The files of @getpaseo/server the box-mode patch changes, below dist/server, the allocator first, as it names them. */
export const PATCHED_FILES = spawnSync(process.execPath, [APPLY_PATCH, "--files"], { encoding: "utf8" })
  .stdout.split("\n")
  .filter((line) => line !== "");
/** The files the patch only reads (its names may stand only there, apply-patch.mjs's ONLY; its HOLDS), below dist/server. */
export const READ_FILES = [
  "terminal/worker-terminal-manager.js",
  "terminal/terminal-manager.js",
  "terminal/terminal-worker-process.js",
  "terminal-worker/terminal-worker.mjs",
  "utils/launch-wrap.js",
  "server/session/workspace-scripts/workspace-scripts-service.js",
];

/** Files of @getpaseo/server the patch neither changes nor reads, below dist/server: the owner check covers them too. */
export const OTHER_FILES = ["server/command-run-hook.js", "utils/spawn.js"];

/**
 * The server package's files the starter and node read: its package.json (exports) and the module it names, and its
 * packages setup's neutral-start.sh builds the plugin's neutral start file with (links to the devDependency's).
 */
export function serverPackage(server: string): void {
  writeFileSync(
    join(server, "package.json"),
    JSON.stringify({ name: "@getpaseo/server", type: "module", exports: { ".": "./dist/server/server/exports.js" } }),
  );
  writeFileSync(join(server, "dist", "server", "server", "exports.js"), "export {};\n");
  for (const { name, at } of SERVER_PACKAGES) {
    mkdirSync(dirname(join(server, "node_modules", name)), { recursive: true });
    if (name === "@getpaseo/plugin") cpSync(at, join(server, "node_modules", name), { recursive: true });
    else symlinkSync(at, join(server, "node_modules", name));
  }
}

/** Copies of the files the patch changes into `server`, patched with apply-patch.mjs unless `patched` is false. */
export function serverFiles(server: string, patched: boolean): void {
  for (const file of [...PATCHED_FILES, ...READ_FILES, ...OTHER_FILES]) {
    const to = join(server, "dist", "server", file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(ROOT, "node_modules", "@getpaseo", "server", "dist", "server", file), to);
  }
  serverPackage(server);
  if (patched) {
    const r = spawnSync(process.execPath, [APPLY_PATCH, server], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
}

/**
 * A Paseo install under `dir` as npm -g lays it out (lib/node_modules/@getpaseo/{cli,server}), its server holding the
 * files the patch changes, patched unless `patched` is false. Returns the `paseo` program.
 */
export function paseoInstall(dir: string, patched = true): string {
  const scope = join(dir, "lib", "node_modules", "@getpaseo");
  serverFiles(join(scope, "server"), patched);
  mkdirSync(join(scope, "cli", "dist", "chunks"), { recursive: true });
  const paseo = join(scope, "cli", "bin", "paseo");
  mkdirSync(dirname(paseo), { recursive: true });
  writeFileSync(paseo, "#!/bin/sh\nexit 1\n");
  chmodSync(paseo, 0o755);
  return paseo;
}
