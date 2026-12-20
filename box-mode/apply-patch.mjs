// Box-mode patch for @getpaseo/server: the port script of `worktree.servicePorts` never runs as a
// bare program in the daemon. Paseo asks the plugins' `command.run.before` for a wrap and runs the script behind it;
// without a wrap it refuses. Only the allocator decides safety (no wrap, no run); the four other edits hand it the
// hook, so without them the port script is refused, not run.
// Usage: node apply-patch.mjs [--check | --backup <folder>] <path to @getpaseo/server>
// Writes nothing unless every anchor of every file fits exactly and the allocator is the only file of the daemon's
// code that names `portScript`; --check only reports. --backup copies each file as it was into <folder> (its path
// below dist/server/server kept) before it writes any: box mode's setup (setup.sh) puts them back on the way back.
// Exit 1 on any misfit.
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const args = process.argv.slice(2);
const check = args[0] === "--check";
if (check) args.shift();
let backup;
if (args[0] === "--backup") {
  backup = args[1];
  args.splice(0, 2);
}
if (args.length !== 1 || backup === "") {
  console.error("usage: node apply-patch.mjs [--check | --backup <folder>] <path to @getpaseo/server>");
  process.exit(2);
}
const dist = join(args[0], "dist");
const root = join(dist, "server", "server");
const MARKER = "BOX-MODE PATCH";
const ALLOCATOR = "workspace-service-port-allocator.js";

/** Every file of the package's code below `dir` (dist: server, scripts, src): scripts and TypeScript, not types, maps
 * or the app's web bundle (server/web-ui), which runs in the browser. */
function codeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(js|mjs|cjs|ts)$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !relative(dist, file).startsWith("server/web-ui/"));
}

const edits = {
  "workspace-service-port-allocator.js": [
    [
      `        result = await execCommand(options.command, [options.scriptName, options.workspaceId, options.branchName ?? "", options.cwd], {
            cwd: options.cwd,
            envOverlay: {
                PASEO_SCRIPTNAME: options.scriptName,
                PASEO_WORKSPACE_ID: options.workspaceId,
                PASEO_BRANCH_NAME: options.branchName ?? "",
                PASEO_WORKTREE_PATH: options.cwd,
            },`,
      `        // BOX-MODE PATCH: never run the port script in the daemon; only behind a plugin's wrap.
        const scriptEnv = {
            PASEO_SCRIPTNAME: options.scriptName,
            PASEO_WORKSPACE_ID: options.workspaceId,
            PASEO_BRANCH_NAME: options.branchName ?? "",
            PASEO_WORKTREE_PATH: options.cwd,
        };
        const prepared = options.prepareCommand
            ? await options.prepareCommand({ command: options.command, env: scriptEnv })
            : undefined;
        if (!prepared?.wrap?.length) {
            throw new Error("box mode: a port script runs only behind a plugin's launch wrap, and no plugin gave one");
        }
        const [wrapExecutable, ...wrapArgs] = prepared.wrap;
        result = await execCommand(wrapExecutable, [...wrapArgs, options.command, options.scriptName, options.workspaceId, options.branchName ?? "", options.cwd], {
            cwd: options.cwd,
            envOverlay: { ...prepared.env, ...scriptEnv },`,
    ],
    [
      `            reservedPorts: options.reservedPorts,
        });
    }
    if (options.allocation?.range) {`,
      `            reservedPorts: options.reservedPorts,
            prepareCommand: options.prepareCommand,
        });
    }
    if (options.allocation?.range) {`,
    ],
  ],
  "worktree-bootstrap.js": [
    // setupServiceScript: both allocateWorkspaceServicePort calls
    [
      `allocation: servicePortAllocation,`,
      `allocation: servicePortAllocation, prepareCommand: params.prepareCommand,`,
      2,
    ],
    // spawnWorkspaceScript hands its options.prepareCommand to setupServiceScript
    [
      `servicePortAllocation: configResult.config?.worktree?.servicePorts ?? globalServicePorts,`,
      `servicePortAllocation: configResult.config?.worktree?.servicePorts ?? globalServicePorts, prepareCommand: options.prepareCommand,`,
    ],
  ],
  "session/workspace-scripts/workspace-scripts-service.js": [
    [
      `export function createWorkspaceScriptsService(deps) {`,
      `import { commandRunHook } from "../../command-run-hook.js";
export function createWorkspaceScriptsService(deps) {`,
    ],
    [
      `            globalServicePorts,
            logger,
            onLifecycleChanged: () => {`,
      `            globalServicePorts,
            logger,
            // BOX-MODE PATCH: the port script goes through command.run.before (purpose "setup": the hook's schema knows no other)
            prepareCommand: commandRunHook(deps.lifecycle, { workspaceId: workspace.workspaceId, cwd: workspace.cwd, purpose: "setup" }),
            onLifecycleChanged: () => {`,
    ],
  ],
  "session.js": [
    [
      `            spawnWorkspaceScript,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(this.workspaceRegistry, workspaceId),`,
      `            spawnWorkspaceScript,
            lifecycle: this.pluginRuntime,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(this.workspaceRegistry, workspaceId),`,
    ],
  ],
  "bootstrap.js": [
    [
      `            spawnWorkspaceScript,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),`,
      `            spawnWorkspaceScript,
            lifecycle: pluginRuntime,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),`,
    ],
  ],
};

const out = new Map();
let misfit = false;
for (const [file, list] of Object.entries(edits)) {
  let text = readFileSync(join(root, file), "utf8");
  const bad = [];
  if (text.includes(MARKER)) bad.push("already patched");
  for (const [from, to, count = 1] of list) {
    const hits = text.split(from).length - 1;
    if (hits !== count) bad.push(`expected ${count} match(es), found ${hits}: ${JSON.stringify(from.slice(0, 70))}`);
    else text = text.split(from).join(to);
  }
  if (bad.length) misfit = true;
  console.log(`${bad.length ? "MISFIT" : "fits  "} ${file}${bad.length ? ": " + bad.join("; ") : ""}`);
  out.set(file, text);
}
// The patch closes the one place that runs a port script. A version that runs it from a second place too would slip
// past it, so only the allocator may name it.
const naming = codeFiles(dist).filter((file) => readFileSync(file, "utf8").includes("portScript"));
const others = naming.filter((file) => file !== join(root, ALLOCATOR));
if (others.length || naming.length !== 1) {
  misfit = true;
  console.log(
    `MISFIT portScript: only ${ALLOCATOR} may name it, named in: ${naming.map((file) => relative(dist, file)).join(", ") || "none"}`,
  );
}
if (misfit) {
  console.error("box-mode patch does not fit this @getpaseo/server; nothing was written.");
  process.exit(1);
}
if (!check) {
  if (backup !== undefined) for (const file of out.keys()) cpSync(join(root, file), join(backup, file));
  for (const [file, text] of out) writeFileSync(join(root, file), text);
  console.log("patched all files");
}
