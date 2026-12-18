// Paseo's own compiler and bundle loader, as the daemon uses them, for `npm run build:check` and `npm run smoke`.
// They come from @getpaseo/server at the version of @getpaseo/plugin in package.json, installed once into their own
// folder (PASEO_COMPILER_DIR, default ~/.cache/paseo-compiler/<version>) so they never enter this package's
// dependencies. The package is compiled as its copy from scripts/package-copy.mjs (why: there). Only node: builtins
// and that module are imported, so `build:check` runs without node_modules.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withPackageCopy } from "./package-copy.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.devDependencies["@getpaseo/plugin"];
const dir = process.env.PASEO_COMPILER_DIR || join(homedir(), ".cache", "paseo-compiler", version);
const plugins = join(dir, "node_modules/@getpaseo/server/dist/server/server/plugins");

/** Installs @getpaseo/server into its folder unless it is there already. */
function install() {
  if (existsSync(join(plugins, "compiler-build.js")) && existsSync(join(plugins, "bundle-evaluator.js"))) return;
  console.log(`installing @getpaseo/server@${version} into ${dir}`);
  execFileSync(
    "npm",
    [
      "install",
      "--prefix",
      dir,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      `@getpaseo/server@${version}`,
    ],
    { stdio: "inherit" },
  );
}

/**
 * Compiles the package copy with Paseo's compiler and returns both bundles, with `problem` saying which is missing
 * (null when both are there).
 * @returns {Promise<{ clientBundle: string; serverBundle: string; problem: string | null }>}
 */
export async function compilePackage() {
  install();
  const { compileDirectoryPlugin } = await import(pathToFileURL(join(plugins, "compiler-build.js")).href);
  const result = await withPackageCopy(root, (copy) => compileDirectoryPlugin(copy, version));
  const clientBundle = result.clientBundle ?? "";
  const serverBundle = result.serverBundle ?? "";
  console.log(`client bundle ${clientBundle.length} bytes, server bundle ${serverBundle.length} bytes`);
  const missing = [clientBundle ? null : "client", serverBundle ? null : "server"].filter(Boolean);
  return { clientBundle, serverBundle, problem: missing.length ? `a bundle is missing: ${missing.join(", ")}` : null };
}

/**
 * The daemon's loader of a server bundle (`evaluateBundle`) from the same installed @getpaseo/server: it runs the
 * bundle and returns its default export.
 * @returns {Promise<(bundle: string) => unknown>}
 */
export async function bundleLoader() {
  install();
  const { evaluateBundle } = await import(pathToFileURL(join(plugins, "bundle-evaluator.js")).href);
  return evaluateBundle;
}
