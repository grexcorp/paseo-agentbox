// A Paseo install as npm -g lays it out, for the tests of box mode's starter (test/box-mode-starter.test.ts) and
// setup (test/box-mode-setup.test.ts): only the files they and node read, the files the patch changes and reads, copied
// from the devDependency.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
export const APPLY_PATCH = join(ROOT, "box-mode", "apply-patch.mjs");
/**
 * The files of @getpaseo/server the box-mode patch changes, below dist/server, the allocator first: the one list the
 * tests share (test/box-mode-apply-patch.test.ts checks it against what the patch writes).
 */
export const PATCHED_FILES = [
  "server/workspace-service-port-allocator.js",
  "server/worktree-bootstrap.js",
  "server/session/workspace-scripts/workspace-scripts-service.js",
  "server/session.js",
  "server/bootstrap.js",
  "terminal/terminal-create-hook.js",
  "utils/worktree.js",
];
/** The files the patch only reads (its names may stand only there, apply-patch.mjs's ONLY), below dist/server. */
export const READ_FILES = ["terminal/worker-terminal-manager.js"];

/** The server package's files the starter and node read: its package.json (exports) and the module it names. */
export function serverPackage(server: string): void {
  writeFileSync(
    join(server, "package.json"),
    JSON.stringify({ name: "@getpaseo/server", type: "module", exports: { ".": "./dist/server/server/exports.js" } }),
  );
  writeFileSync(join(server, "dist", "server", "server", "exports.js"), "export {};\n");
}

/** Copies of the files the patch changes into `server`, patched with apply-patch.mjs unless `patched` is false. */
export function serverFiles(server: string, patched: boolean): void {
  for (const file of [...PATCHED_FILES, ...READ_FILES]) {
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
