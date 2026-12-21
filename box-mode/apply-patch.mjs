// Box-mode patch for @getpaseo/server: nothing a project names starts as a bare program in the daemon. Paseo asks the
// plugins' hooks for a wrap and starts behind it; without a wrap it refuses, at the one place of each kind of start:
// - the port script of `worktree.servicePorts` (the allocator, through `command.run.before`; four more edits hand it
//   the hook, so without them the port script is refused, not run);
// - every terminal (`withTerminalCreateHook`, `terminal.create.before`): the app's, a script's, `worktree.terminals`;
// - every `worktree.setup` and `worktree.teardown` command (`prepareLifecycleCommand`, `command.run.before`), a
//   teardown that no hook was asked for included.
// So a start without the plugin (turned off, reloading, crashed, or no wrap while Podman is missing) fails with a
// message instead of running in the daemon.
// Usage: node apply-patch.mjs [--check | --backup <folder>] <path to @getpaseo/server>
// Writes nothing unless every anchor of every file fits exactly and each name below (ONLY) stands only where it may;
// --check only reports. --backup copies each file as it was into <folder> (its path below dist/server kept) before it
// writes any: box mode's setup (setup.sh) puts them back on the way back.
// Exit 1 on any misfit.
import { createHash } from "node:crypto";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const args = process.argv.slice(2);
const listFiles = args.length === 1 && args[0] === "--files";
const check = args[0] === "--check";
if (check) args.shift();
let backup;
if (args[0] === "--backup") {
  backup = args[1];
  args.splice(0, 2);
}
if (!listFiles && (args.length !== 1 || backup === "")) {
  console.error("usage: node apply-patch.mjs [--check | --backup <folder>] <path to @getpaseo/server> | --files");
  process.exit(2);
}
const dist = join(args[0], "dist");
const root = join(dist, "server");
const MARKER = "BOX-MODE PATCH";
/**
 * The starter and the updater check only the patched allocator's sha256 (allocator-sha256.txt), so it stands for the
 * whole patch: the allocator's text carries a digest of every edit (DIGEST, filled in below), and a Paseo patched by
 * another version of the patch is not taken for one patched by this one.
 */
const DIGEST = "@EDITS-DIGEST@";
const ALLOCATOR = "server/workspace-service-port-allocator.js";
const REFUSED = (what) => `box mode: ${what} runs only behind a plugin's launch wrap, and no plugin gave one`;
/**
 * Each name, with how often each file of the daemon's code names it (true: at least once); every other file must not.
 * A new place that runs a port script, starts a terminal manager or a lifecycle command would slip past the patch's
 * refusals.
 */
const ONLY = {
  portScript: { [ALLOCATOR]: true },
  "startWorkerTerminalManager(": { "server/bootstrap.js": 1, "terminal/worker-terminal-manager.js": 1 },
  "prepareLifecycleCommand(": { "utils/worktree.js": 3 },
  "execLifecycleCommand(": { "utils/worktree.js": 3 },
  "createTerminalManager(": {
    "terminal/terminal-manager.js": 1,
    "terminal/terminal-worker-process.js": 1,
    "terminal-worker/terminal-worker.mjs": 2,
  },
};

/** `text` with its one `from` replaced by `to`; a `from` that is not there exactly once stops the patch. */
function swap(text, from, to) {
  if (text.split(from).length !== 2)
    throw new Error(`box-mode patch: inner anchor not once: ${JSON.stringify(from.slice(0, 70))}`);
  return text.split(from).join(to);
}

/** Every file of the package's code below `dir` (dist: server, scripts, src): scripts and TypeScript, not types, maps
 * or the app's web bundle (server/web-ui), which runs in the browser. */
function codeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(js|mjs|cjs|ts)$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !relative(dist, file).startsWith("server/web-ui/"));
}

/** Paseo's terminal hook's `createTerminal` up to its hook's call, as 0.21.6 to 0.22.3 have it. */
const TERMINAL_HEAD = `        async createTerminal({ origin, ...options }) {
            const args = options.args ?? [];
            const request = await lifecycle.before("terminal.create.before", {`;
/** The same function from the hook's answer to its end, as 0.21.6 to 0.22.3 have it. */
const TERMINAL_TAIL = `            if (!request.wrap)
                return manager.createTerminal({ ...options, env: request.env });
            const command = options.command ?? resolveDefaultTerminalShell({ env: options.baseEnv });
            const launch = applyLaunchWrap({ command, args }, request.wrap);
            return manager.createTerminal({ ...options, env: request.env, ...launch });
        },
    };
}`;
/** Paseo's one step before each `paseo.json` worktree command, whole, as 0.21.6 has it. */
const LIFECYCLE = `async function prepareLifecycleCommand(options) {
    const { prepare, command, signal } = options;
    if (signal?.aborted)
        return null;
    if (!prepare)
        return { env: command.env };
    let stopWaiting = () => { };
    const aborted = new Promise((settle) => {
        const onAbort = () => settle(null);
        signal?.addEventListener("abort", onAbort, { once: true });
        stopWaiting = () => signal?.removeEventListener("abort", onAbort);
    });
    const prepared = prepare(command).catch((error) => {
        throw options.fail(error instanceof Error ? error.message : String(error));
    });
    // A hook that settles after the abort no longer matters; keep its rejection handled.
    prepared.catch(() => { });
    try {
        return await Promise.race([prepared, aborted]);
    }
    finally {
        stopWaiting();
    }
}`;

const edits = {
  [ALLOCATOR]: [
    [
      `        result = await execCommand(options.command, [options.scriptName, options.workspaceId, options.branchName ?? "", options.cwd], {
            cwd: options.cwd,
            envOverlay: {
                PASEO_SCRIPTNAME: options.scriptName,
                PASEO_WORKSPACE_ID: options.workspaceId,
                PASEO_BRANCH_NAME: options.branchName ?? "",
                PASEO_WORKTREE_PATH: options.cwd,
            },`,
      `        // BOX-MODE PATCH ${DIGEST}: never run the port script in the daemon; only behind a plugin's wrap.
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
            throw new Error(${JSON.stringify(REFUSED("a port script"))});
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
  "server/worktree-bootstrap.js": [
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
  "server/session/workspace-scripts/workspace-scripts-service.js": [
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
  "server/session.js": [
    [
      `            spawnWorkspaceScript,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(this.workspaceRegistry, workspaceId),`,
      `            spawnWorkspaceScript,
            lifecycle: this.pluginRuntime,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(this.workspaceRegistry, workspaceId),`,
    ],
  ],
  "server/bootstrap.js": [
    // Every terminal of the daemon goes through the hooked manager (ONLY: no other worker manager).
    [
      `const terminalManager = withTerminalCreateHook(await startWorkerTerminalManager(`,
      `const terminalManager = withTerminalCreateHook(await startWorkerTerminalManager(`,
    ],
    [
      `            spawnWorkspaceScript,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),`,
      `            spawnWorkspaceScript,
            lifecycle: pluginRuntime,
            assertAutomationAllowed: (workspaceId) => assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),`,
    ],
  ],
  // The terminal hook whole but for the hook's arguments, which Paseo reshapes (0.22.3 hands it the caller): its head
  // up to the hook's call (nothing starts before it) and its tail from the start without a wrap (refused here) to the
  // end (the start behind the wrap as it is). The manager is named only in those starts, the parameter and the
  // spread: an alias of it, or another start, is a misfit.
  "terminal/terminal-create-hook.js": [
    ["manager", "manager", 4],
    [TERMINAL_HEAD, TERMINAL_HEAD],
    [
      TERMINAL_TAIL,
      swap(
        TERMINAL_TAIL,
        `            if (!request.wrap)
                return manager.createTerminal({ ...options, env: request.env });`,
        `            // BOX-MODE PATCH: no terminal starts in the daemon; only behind a plugin's wrap.
            if (!request.wrap?.length)
                throw new Error(${JSON.stringify(REFUSED("a terminal"))});`,
      ),
    ],
  ],
  // Whole function: a change anywhere in it (an early run before the hook, say) is a misfit.
  // Setup and teardown, a teardown without a hook (no prepare) included.
  "utils/worktree.js": [
    [
      LIFECYCLE,
      swap(
        swap(
          LIFECYCLE,
          `    if (!prepare)
        return { env: command.env };`,
          `    // BOX-MODE PATCH: no paseo.json command runs in the daemon; only behind a plugin's wrap.
    if (!prepare)
        throw options.fail(${JSON.stringify(REFUSED("a paseo.json command"))});`,
        ),
        `    try {
        return await Promise.race([prepared, aborted]);
    }`,
        `    try {
        const result = await Promise.race([prepared, aborted]);
        if (result && !result.wrap?.length)
            throw options.fail(${JSON.stringify(REFUSED("a paseo.json command"))});
        return result;
    }`,
      ),
    ],
  ],
};

// The digest of every edit goes into the allocator's text, where DIGEST stands.
const digest = createHash("sha256").update(JSON.stringify(edits)).digest("hex").slice(0, 16);
for (const list of Object.values(edits)) for (const edit of list) edit[1] = edit[1].split(DIGEST).join(digest);
if (listFiles) {
  for (const file of Object.keys(edits)) console.log(file);
  process.exit(0);
}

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
const code = codeFiles(dist).map((file) => ({ name: relative(root, file), text: readFileSync(file, "utf8") }));
for (const [name, allowed] of Object.entries(ONLY)) {
  const wrong = code
    .map((file) => ({ file: file.name, hits: file.text.split(name).length - 1 }))
    .filter(({ file, hits }) => (allowed[file] === true ? hits === 0 : hits !== (allowed[file] ?? 0)));
  for (const file of Object.keys(allowed))
    if (!code.some((other) => other.name === file)) wrong.push({ file, hits: 0 });
  if (wrong.length) {
    misfit = true;
    const may = Object.entries(allowed)
      .map(([file, hits]) => (hits === true ? file : `${file} ${hits}x`))
      .join(", ");
    console.log(
      `MISFIT ${name}: only ${may} may name it, found ${wrong.map(({ file, hits }) => `${file} ${hits}x`).join(", ")}`,
    );
  }
}
if (misfit) {
  console.error("box-mode patch does not fit this @getpaseo/server; nothing was written.");
  process.exit(1);
}
if (!check) {
  if (backup !== undefined) for (const file of out.keys()) cpSync(join(root, file), join(backup, file));
  // The allocator last: its sha256 stands for the whole patch, so it is patched only once every other file is.
  const files = [...out.keys()].filter((file) => file !== ALLOCATOR).concat(ALLOCATOR);
  for (const file of files) writeFileSync(join(root, file), out.get(file));
  console.log("patched all files");
}
