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
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
/**
 * The packages setup's neutral-start.sh looks up from Paseo's server: its esbuild and the modules Paseo hands the
 * plugin at run time, as the devDependency's @getpaseo/server finds them. @getpaseo/plugin is copied, not linked: the
 * starter and setup check who may change each of its files (box-mode/checks.sh, paseo_packages_held). zod, which the
 * plugin names, is checked as well: it links to one copy per test process in a folder of its own (the checkout's
 * folders may be open to the group), the others to the devDependency's.
 */
const serverRequire = createRequire(join(ROOT, "node_modules", "@getpaseo", "server", "package.json"));
const SERVER_PACKAGES = ["esbuild", "zod", "@getpaseo/plugin"].map((name) => {
  const folder = (serverRequire.resolve.paths(name) ?? [])
    .map((modules) => join(modules, name))
    .find((at) => existsSync(join(at, "package.json")));
  assert.ok(folder !== undefined, `the devDependency's @getpaseo/server finds no ${name}`);
  return { name, at: realpathSync(folder) };
});
/**
 * The folder the installs of the tests lie in: no sticky folder (as the system's temp folder) above them, as box mode
 * refuses a Paseo where someone else could add a node_modules folder node looks in (BM14). In CI the runner's temp
 * folder, else one in the test user's ~/.cache.
 */
const INSTALLS = process.env.RUNNER_TEMP || join(homedir(), ".cache", "paseo-agentbox-tests");
/**
 * A new folder for a test's install, its name starting with `prefix`, in INSTALLS; removed when the test process ends,
 * also after a red test, with the rights of a folder in it the test closed given back first.
 */
export function installDir(prefix: string): string {
  mkdirSync(INSTALLS, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(INSTALLS, prefix));
  process.on("exit", () => {
    spawnSync("chmod", ["-R", "u+rwx", dir]);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
let checkedCopies: string | undefined;
/** The copy of the package at `at` the installs of this process link to, made at the first call. */
function checkedCopy(name: string, at: string): string {
  checkedCopies ??= installDir("paseo-install-");
  const copy = join(checkedCopies, name);
  if (!existsSync(copy)) cpSync(at, copy, { recursive: true });
  return copy;
}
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
    JSON.stringify({
      name: "@getpaseo/server",
      type: "module",
      exports: { ".": "./dist/server/server/exports.js" },
      dependencies: { "@getpaseo/plugin": "*", "@getpaseo/protocol": "*" },
    }),
  );
  writeFileSync(join(server, "dist", "server", "server", "exports.js"), "export {};\n");
  for (const { name, at } of SERVER_PACKAGES) {
    mkdirSync(dirname(join(server, "node_modules", name)), { recursive: true });
    if (name === "@getpaseo/plugin") cpSync(at, join(server, "node_modules", name), { recursive: true });
    else symlinkSync(name === "zod" ? checkedCopy(name, at) : at, join(server, "node_modules", name));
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
 * A stand-in package `name` at `folder`: its package.json with `dependencies` and `optionalDependencies`, and one module
 * at `file`.
 */
function standInPackage(
  folder: string,
  name: string,
  file: string,
  dependencies: Record<string, string> = {},
  optionalDependencies: Record<string, string> = {},
): void {
  mkdirSync(dirname(join(folder, file)), { recursive: true });
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({ name, type: "module", dependencies, optionalDependencies }),
  );
  writeFileSync(join(folder, file), "export {};\n");
}

/**
 * A Paseo install under `dir` as npm -g lays it out (lib/node_modules/@getpaseo/{cli,server}), its server holding the
 * files the patch changes, patched unless `patched` is false. The CLI names the server as its dependency and holds a
 * chunk, and an optional package installed nowhere (bufferutil, as ws names it), which node looks for in every
 * node_modules folder up to /; the server names @getpaseo/plugin and @getpaseo/protocol, a stand-in beside it that
 * holds a package of its own in its node_modules folder (semver). Returns the `paseo` program.
 */
export function paseoInstall(dir: string, patched = true): string {
  const scope = join(dir, "lib", "node_modules", "@getpaseo");
  serverFiles(join(scope, "server"), patched);
  const protocol = join(scope, "protocol");
  standInPackage(protocol, "@getpaseo/protocol", "dist/terminal-input-mode.js", { semver: "*" });
  standInPackage(join(protocol, "node_modules", "semver"), "semver", "index.js");
  standInPackage(
    join(scope, "cli"),
    "@getpaseo/cli",
    "dist/chunks/index.js",
    { "@getpaseo/server": "*" },
    { bufferutil: "*" },
  );
  const paseo = join(scope, "cli", "bin", "paseo");
  mkdirSync(dirname(paseo), { recursive: true });
  writeFileSync(paseo, "#!/bin/sh\nexit 1\n");
  chmodSync(paseo, 0o755);
  return paseo;
}
