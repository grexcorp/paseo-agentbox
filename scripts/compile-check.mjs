// Builds the plugin with Paseo's own compiler, as the daemon does at install, and fails when a bundle is missing.
// The compiler and the package copy it compiles: scripts/paseo-compiler.mjs. `npm run smoke` compiles the same way
// and also runs the server bundle; this script stays for the CI job that builds without node_modules.
import { compilePackage } from "./paseo-compiler.mjs";

const { problem } = await compilePackage();
if (problem) {
  console.error(problem);
  process.exitCode = 1;
}
