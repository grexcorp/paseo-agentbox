// Box-mode patch for @getpaseo/server: nothing a project names starts as a bare program in the daemon. Paseo asks the
// plugins' hooks for a wrap and starts behind it; without a wrap it refuses, at the one place of each kind of start:
// - every terminal (`withTerminalCreateHook`, `terminal.create.before`): the app's, a script's, `worktree.terminals`;
// - every `worktree.setup` and `worktree.teardown` command and the port script of `worktree.servicePorts`
//   (`prepareLifecycleCommand`, `command.run.before`), a teardown that no hook was asked for included. Paseo itself
//   sends the port script through that step, with purpose "port" (getpaseo/paseo#14382); the patch only reads that the
//   allocator does (PORT_SCRIPT), and a Paseo without it is a misfit: box mode takes no older Paseo.
// Paseo's own reading of a repository, without git, takes no git folder that belongs to another checkout than the one it
// looks at (`resolveGitDirsFromWorktreeRoot`): a box writes the `.git` of its project.
// And Paseo's terminal worker runs only from the copy box mode's starter made as the host user (worker-copy.mjs),
// never from a copy in PASEO_HOME, which the boxes' user can change (`resolveTerminalWorkerEntry`).
// So a start without the plugin (turned off, reloading, crashed, or no wrap while Podman is missing) fails with a
// message instead of running in the daemon.
// Usage: node apply-patch.mjs [--check | --backup <folder>] <path to @getpaseo/server>
// Writes nothing unless every anchor of every file fits exactly and each name below (ONLY) stands only where it may;
// --check only reports. --backup copies each file as it was into <folder> (its path below dist/server kept), and notes
// the sums of the patched ones in patched.sha256 beside it, before it writes any: box mode's setup (setup.sh) puts them
// back on the way back, and tells by the sums a Paseo updated since. Each file is replaced in one step, so a cut leaves
// it as it was or patched.
// Exit 1 on any misfit.
// The pieces of Paseo's code in here, quoted or changed, are from @getpaseo/server, Copyright (c) 2025-present Mohamed
// Boudra, and stay under the Apache License 2.0; source and changes: THIRD_PARTY_NOTICES.
import { createHash } from "node:crypto";
import {
  closeSync,
  cpSync,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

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
 * whole patch: the allocator's text carries a digest of every edit and rule (DIGEST, filled in below), and a Paseo patched by
 * another version of the patch is not taken for one patched by this one. The allocator itself is not changed beyond
 * that line, so its sha256 also pins how Paseo runs the port script.
 */
const DIGEST = "@EDITS-DIGEST@";
const ALLOCATOR = "server/workspace-service-port-allocator.js";
const WORKER_REFUSED = (why) => `box mode: the terminal worker runs only from box mode's copy, and ${why}`;
const REFUSED = (what) => `box mode: ${what} runs only behind a plugin's launch wrap, and no plugin gave one`;
/**
 * Each name, with how often each file of the daemon's code names it (true: at least once; a list: one of these counts,
 * the file may be missing when 0 is one); every other file must not.
 * A new place that runs a port script, starts a terminal manager or a lifecycle command would slip past the patch's
 * refusals.
 */
const ONLY = {
  portScript: { [ALLOCATOR]: true },
  "startWorkerTerminalManager(": { "server/bootstrap.js": 1, "terminal/worker-terminal-manager.js": 1 },
  "prepareLifecycleCommand(": { "utils/worktree.js": 3, [ALLOCATOR]: 1 },
  "execLifecycleCommand(": { "utils/worktree.js": 3 },
  // The worker's entry comes only from the patched resolveTerminalWorkerEntry (the copy into PASEO_HOME only from
  // there); the copy of the module under dist/src, which the daemon does not load, may be there or not.
  "prepareTerminalWorkerRuntime(": {
    "terminal/terminal-worker-runtime.js": 2,
    "../src/terminal/terminal-worker-runtime.js": [0, 2],
  },
  "resolveTerminalWorkerEntry(": {
    "terminal/terminal-worker-runtime.js": 1,
    "terminal/terminal-worker-launch.js": 1,
    "../src/terminal/terminal-worker-runtime.js": [0, 1],
  },
  "createTerminalManager(": {
    "terminal/terminal-manager.js": 1,
    "terminal/terminal-worker-process.js": 1,
    "terminal-worker/terminal-worker.mjs": 2,
  },
};

/** Whether `hits` names of a file fit its entry in ONLY (undefined: none). */
const fitsCount = (rule, hits) =>
  rule === true ? hits > 0 : Array.isArray(rule) ? rule.includes(hits) : hits === (rule ?? 0);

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

/**
 * Paseo's terminal hook, the whole function, as 0.21.6 to 0.23.0 have it. Only where @ARGS@ stands may Paseo append
 * arguments to the hook's call (0.22.3 hands it `origin?.caller`), and only names and their properties: no call, no
 * `await`, nothing that could start a terminal before the hook answers.
 */
const TERMINAL_HOOK = `export function withTerminalCreateHook(manager, lifecycle) {
    return {
        ...manager,
        async createTerminal({ origin, ...options }) {
            const args = options.args ?? [];
            const request = await lifecycle.before("terminal.create.before", {
                workspaceId: options.workspaceId,
                cwd: options.cwd,
                source: origin?.source ?? "client",
                name: options.name ?? null,
                command: options.command ?? null,
                args,
                input: origin?.input ?? null,
                env: options.env ?? {},
            }@ARGS@);
            if (!request.wrap)
                return manager.createTerminal({ ...options, env: request.env });
            const command = options.command ?? resolveDefaultTerminalShell({ env: options.baseEnv });
            const launch = applyLaunchWrap({ command, args }, request.wrap);
            return manager.createTerminal({ ...options, env: request.env, ...launch });
        },
    };
}`;
/**
 * The rest of the hook's file, whole: the imports above the hook (its `applyLaunchWrap` is Paseo's, LAUNCH_WRAP) and the
 * source map line below it. Between the imports and the hook only one doc comment (`/** ... *\/`) may stand, or none:
 * a statement there, a wrap of the file's own or the hook bound anew below it would pass the hook's anchor alone.
 */
const TERMINAL_HOOK_FILE = [
  `import { applyLaunchWrap } from "../utils/launch-wrap.js";
import { resolveDefaultTerminalShell } from "./default-terminal-shell.js";
`,
  `
//# sourceMappingURL=terminal-create-hook.js.map`,
];
/** Whether `text` is nothing or one doc comment on lines of its own: a comment ends at its first `*\/`. */
const onlyDocComment = (text) => text === "" || /^\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n$/.test(text);
/** One name or path of names (`origin?.caller`) Paseo may append to the hook's call: no call, no `await`. */
const HOOK_ARG = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*$/;
/** Whether `gap` is nothing or only appended names (`, origin?.caller, x`). */
const onlyNames = (gap) =>
  gap === "" ||
  (gap.startsWith(", ") &&
    gap
      .slice(2)
      .split(", ")
      .every((arg) => HOOK_ARG.test(arg)));
/**
 * Where `around` (the text before and after @ARGS@) stands once in `text` with only names between: the two ends and
 * what stands between, or undefined.
 */
function fitAround(text, [before, after]) {
  if (text.split(before).length !== 2 || text.split(after).length !== 2) return undefined;
  const start = text.indexOf(before);
  const gapStart = start + before.length;
  const gapEnd = text.indexOf(after, gapStart);
  if (gapEnd < 0 || !onlyNames(text.slice(gapStart, gapEnd))) return undefined;
  return { start, end: gapEnd + after.length, gap: text.slice(gapStart, gapEnd) };
}
/**
 * fitAround, and when `file` (the text above and below) is given, the whole of `text`: `file`'s top, one doc comment
 * or none, the fit, `file`'s bottom.
 */
function fitFile(text, { around, file }) {
  const fit = fitAround(text, around);
  if (fit === undefined || file === undefined) return fit;
  const [top, bottom] = file;
  const above = text.slice(0, fit.start);
  if (!above.startsWith(top) || !onlyDocComment(above.slice(top.length)) || text.slice(fit.end) !== bottom)
    return undefined;
  return fit;
}
/** Paseo's `applyLaunchWrap`, whole, as 0.21.6 to 0.23.0 have it: the patch relies on it putting the wrap first. */
const LAUNCH_WRAP = `export function applyLaunchWrap(launch, wrap) {
    if (!wrap)
        return launch;
    const [executable, ...wrapArgs] = wrap;
    return { command: executable, args: [...wrapArgs, launch.command, ...launch.args] };
}`;
/**
 * Paseo's one step before each `paseo.json` worktree command and each port script, whole, as 0.21.6 has it (the port
 * script's allocator calls it too since getpaseo/paseo#14382, which exports it).
 */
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

/**
 * How Paseo runs the port script since getpaseo/paseo#14382, the allocator's function up to its run: through
 * `prepareLifecycleCommand` (`command.run.before`, purpose "port", refused by the patch without a wrap), then behind the
 * wrap with `applyLaunchWrap`, and only then `execCommand`. A Paseo without it (older ones run the port script
 * themselves) is a misfit.
 */
const PORT_SCRIPT = `async function allocatePortFromScript(options) {
    const prepared = await prepareLifecycleCommand({
        prepare: options.prepareCommand,
        command: {
            command: options.command,
            env: {
                PASEO_SCRIPTNAME: options.scriptName,
                PASEO_WORKSPACE_ID: options.workspaceId,
                PASEO_BRANCH_NAME: options.branchName ?? "",
                PASEO_WORKTREE_PATH: options.cwd,
            },
        },
        fail: (message) => new Error(\`Service port script '\${options.command}' refused: \${message}\`),
    });
    const launch = applyLaunchWrap({
        command: options.command,
        args: [options.scriptName, options.workspaceId, options.branchName ?? "", options.cwd],
    }, prepared.wrap);
    let result;
    try {
        result = await execCommand(launch.command, launch.args, {
            cwd: options.cwd,
            envOverlay: prepared.env,
            timeout: PORT_SCRIPT_TIMEOUT_MS,
            maxBuffer: PORT_SCRIPT_MAX_OUTPUT_BYTES,
            shell: false,
        });
    }`;
/** The allocator's imports of the three steps: the names each stand only here and in PORT_SCRIPT (edits below). */
const PORT_SCRIPT_IMPORTS = `import { execCommand } from "../utils/spawn.js";
import { applyLaunchWrap } from "../utils/launch-wrap.js";
import { prepareLifecycleCommand, } from "../utils/worktree.js";`;

/**
 * How Paseo starts a worktree command, the whole function, as 0.22.4 and 0.23.0 have it: nothing in it may start the command another
 * way, or change the wrap, what was built from it or the function that builds it (one declared below the start counts
 * above it too).
 */
const LIFECYCLE_START = `async function execLifecycleCommand(options) {
    return new Promise((resolvePromise) => {
        const startedAt = Date.now();
        const output = {
            stdout: new OutputTail(MAX_LIFECYCLE_COMMAND_OUTPUT_CHARS_PER_STREAM),
            stderr: new OutputTail(MAX_LIFECYCLE_COMMAND_OUTPUT_CHARS_PER_STREAM),
        };
        let settled = false;
        let termination = null;
        const emitOutput = (stream, chunk) => {
            const text = stripAnsi(chunk);
            if (!text) {
                return;
            }
            output[stream].append(text);
            options.onEvent?.({
                type: "output",
                index: options.index,
                total: options.total,
                command: options.command,
                cwd: options.cwd,
                stream,
                chunk: text,
            });
        };
        const finish = async (exitCode) => {
            if (settled) {
                return;
            }
            settled = true;
            options.signal?.removeEventListener("abort", abort);
            if (termination) {
                await termination;
                // A descendant can keep these pipes open after the shell exits.
                child.stdout?.destroy();
                child.stderr?.destroy();
            }
            const result = {
                command: options.command,
                cwd: options.cwd,
                stdout: output.stdout.toString(),
                stderr: output.stderr.toString(),
                exitCode,
                durationMs: Date.now() - startedAt,
            };
            options.onEvent?.({
                type: "command_completed",
                index: options.index,
                total: options.total,
                command: options.command,
                cwd: options.cwd,
                exitCode: result.exitCode,
                durationMs: result.durationMs,
                stdout: result.stdout,
                stderr: result.stderr,
            });
            resolvePromise(result);
        };
        options.onEvent?.({
            type: "command_started",
            index: options.index,
            total: options.total,
            command: options.command,
            cwd: options.cwd,
        });
        const shellInvocation = lifecycleCommandInvocation(options.command, options.wrap);
        let child;
        try {
            child = spawnProcess(shellInvocation.shell, shellInvocation.args, {
                cwd: options.cwd,
                env: options.env,
                shell: false,
                stdio: ["ignore", "pipe", "pipe"],
            });
        }
        catch (error) {
            // A command that cannot start fails like one whose process reports a spawn error.
            emitOutput("stderr", error instanceof Error ? error.message : String(error));
            void finish(null);
            return;
        }
        function abort() {
            termination ?? (termination = terminateWithTreeKill(child, {
                gracefulTimeoutMs: 1000,
                forceTimeoutMs: 1000,
            }));
            void finish(null);
        }
        if (options.signal?.aborted) {
            abort();
        }
        else {
            options.signal?.addEventListener("abort", abort, { once: true });
        }
        child.stdout?.on("data", (chunk) => {
            emitOutput("stdout", chunk.toString());
        });
        child.stderr?.on("data", (chunk) => {
            emitOutput("stderr", chunk.toString());
        });
        child.on("error", (error) => {
            emitOutput("stderr", error instanceof Error ? error.message : String(error));
            void finish(null);
        });
        child.on("close", (code) => {
            void finish(typeof code === "number" ? code : null);
        });
    });
}`;

/** Setup's run of its commands and teardown's, each from its loop's head through the start: the wrap the hook gave is
 * the one handed on. */
const SETUP_RUN = `    for (const [index, cmd] of setupCommands.entries()) {
        const prepared = await prepareLifecycleCommand({
            prepare: options.prepareCommand,
            command: { command: cmd, env: { ...runtimeEnv } },
            signal: options.signal,
            fail: (message) => new WorktreeSetupError(\`Worktree setup command refused: \${cmd}\\n\${message}\`, results),
        });
        if (!prepared) {
            throw new WorktreeSetupError(\`Worktree setup canceled before: \${cmd}\`, results);
        }
        const setupEnv = createStringCommandShellEnv(createExternalProcessEnv(process.env, prepared.env));
        const result = await execLifecycleCommand({
            command: cmd,
            wrap: prepared.wrap,
            cwd: options.worktreePath,
            env: setupEnv,
            index: index + 1,
            total: setupCommands.length,
            signal: options.signal,
            onEvent: options.onEvent,
        });`;
const TEARDOWN_RUN = `    for (const [index, cmd] of teardownCommands.entries()) {
        const prepared = await prepareLifecycleCommand({
            prepare: options.prepareCommand,
            command: { command: cmd, env: { ...runtimeEnv } },
            signal: deadline,
            fail: (message) => new WorktreeTeardownError(\`Worktree teardown command refused: \${cmd}\\n\${message}\`, results),
        });
        if (!prepared) {
            throw new WorktreeTeardownError(\`Worktree teardown command failed: \${cmd}\\nTimed out after \${timeoutMs / 1000}s\`, results);
        }
        const result = await execLifecycleCommand({
            command: cmd,
            wrap: prepared.wrap,
            cwd: teardownCwd,
            env: createStringCommandShellEnv(createExternalProcessEnv(process.env, prepared.env)),
            index: index + 1,
            total: teardownCommands.length,
            signal: deadline,
        });`;

/**
 * What holds each worktree command behind the wrap `prepareLifecycleCommand` gave: only read, each text as often as the
 * number says. Whole are setup's and teardown's runs, the start, the function that puts a command behind the wrap, and
 * the imports of what builds the command, wraps it and starts it. The numbers leave the file no further use of these
 * functions, nor of `prepareLifecycleCommand`, and none of `execCommand` and node's `child_process`. Not checked: a
 * start by another name, outside these texts.
 */
const LIFECYCLE_RUN = [
  [`import { applyLaunchWrap } from "./launch-wrap.js";`, 1],
  [`import { spawnProcess } from "./spawn.js";`, 1],
  [`import { buildStringCommandShellInvocation, createStringCommandShellEnv, } from "./string-command-shell.js";`, 1],
  [
    `function lifecycleCommandInvocation(command, wrap) {
    const invocation = buildStringCommandShellInvocation({ command });
    const launch = applyLaunchWrap({ command: invocation.shell, args: invocation.args }, wrap);
    return { shell: launch.command, args: launch.args };
}`,
    1,
  ],
  [LIFECYCLE_START, 1],
  [SETUP_RUN, 1],
  [TEARDOWN_RUN, 1],
  ["prepareLifecycleCommand", 3],
  ["execLifecycleCommand", 3],
  ["applyLaunchWrap", 2],
  ["lifecycleCommandInvocation", 2],
  ["buildStringCommandShellInvocation", 2],
  ["spawnProcess", 2],
  ["execCommand", 0],
  ["child_process", 0],
];

/**
 * Every terminal of the daemon goes through the hooked manager (ONLY: no other worker manager), in one of two forms: the
 * manager made inside the hook's call (in releases, so far up to 0.23.2), or named first, to launch its worker once the daemon listens. The
 * name then stands only in these three places, so no terminal starts through it past the hook. The first form can go
 * once FLOOR (paseo-updater.mjs) has the second.
 */
const HOOKED_MANAGER = [
  [
    ["const terminalManager = withTerminalCreateHook(await startWorkerTerminalManager(", 1],
    ["terminalWorkers", 0],
  ],
  [
    ["const terminalWorkers = await startWorkerTerminalManager({", 1],
    ["const terminalManager = withTerminalCreateHook(terminalWorkers, pluginRuntime);", 1],
    ["void terminalWorkers.launchWorker();", 1],
    ["terminalWorkers", 3],
  ],
];

const edits = {
  // The allocator carries the patch's digest (its sha256 stands for the whole patch) and is otherwise only read: the
  // port script's run as PORT_SCRIPT has it, the three steps from Paseo's own modules, no second use of any of them.
  [ALLOCATOR]: [
    [
      PORT_SCRIPT,
      `// BOX-MODE PATCH ${DIGEST}: the port script runs only through command.run.before, behind a plugin's wrap.\n${PORT_SCRIPT}`,
    ],
    [PORT_SCRIPT_IMPORTS, PORT_SCRIPT_IMPORTS],
    ["execCommand", "execCommand", 2],
    ["applyLaunchWrap", "applyLaunchWrap", 2],
    ["prepareLifecycleCommand", "prepareLifecycleCommand", 2],
  ],
  "server/bootstrap.js": [[{ forms: HOOKED_MANAGER }, ""]],
  // The terminal hook's file whole (TERMINAL_HOOK_FILE), the factory that holds the manager included (no alias of it
  // outside the hook), but for its doc comment and the names Paseo appends to the hook's call (TERMINAL_HOOK), which
  // the patched text keeps where @ARGS@ stands.
  "terminal/terminal-create-hook.js": [
    [
      { around: TERMINAL_HOOK.split("@ARGS@"), file: TERMINAL_HOOK_FILE },
      swap(
        TERMINAL_HOOK,
        `            if (!request.wrap)
                return manager.createTerminal({ ...options, env: request.env });`,
        `            // BOX-MODE PATCH: no terminal starts in the daemon; only behind a plugin's wrap.
            if (!request.wrap?.length)
                throw new Error(${JSON.stringify(REFUSED("a terminal"))});`,
      ),
    ],
  ],
  // The worker's entry from the starter's copy (BOX_MODE_TERMINAL_WORKER_COPIES, worker-copy.mjs), named as Paseo
  // names its own copy, so the name the starter's copy got from prepareTerminalWorkerRuntime is the one looked for.
  "terminal/terminal-worker-runtime.js": [
    [
      `    const name = runtimeName(input);
    const directory = path.join(root, name);`,
      `    const name = runtimeName(input);
    const directory = path.join(root, name);`,
    ],
    [
      `function isCompleteRuntime(directory) {
    return existsSync(path.join(directory, RUNTIME_MARKER));
}`,
      `function isCompleteRuntime(directory) {
    return existsSync(path.join(directory, RUNTIME_MARKER));
}`,
    ],
    [
      `    return prepareTerminalWorkerRuntime({
        paseoHome: input.paseoHome,
        paseoVersion: input.paseoVersion,
        bundleDirectory,
        nodePtyDirectory,
    });
}`,
      `    // BOX-MODE PATCH: the worker runs only from the copy box mode's starter made as the host user, never from one in PASEO_HOME.
    const copies = process.env.BOX_MODE_TERMINAL_WORKER_COPIES;
    if (!copies?.startsWith("/"))
        throw new TerminalWorkerRuntimeError(${JSON.stringify(WORKER_REFUSED("no folder of copies was given"))});
    // The version as on disk, as box mode's copy is named: a daemon still running after an update finds the new one.
    const paseoVersion = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version;
    const name = runtimeName({ paseoVersion, bundleDirectory, nodePtyDirectory });
    const directory = path.join(copies, name);
    if (!isCompleteRuntime(directory))
        throw new TerminalWorkerRuntimeError(${JSON.stringify(WORKER_REFUSED("the starter made no copy of this one"))} + \` (\${directory}); restart the daemon\`);
    return { scriptPath: path.join(directory, TERMINAL_WORKER_BUNDLE_NAME), execArgv: [], runtime: name };
}`,
    ],
  ],
  // No caller hands the launch an entry of its own: every worker starts from resolveTerminalWorkerEntry's.
  "terminal/terminal-worker-launch.js": [
    [
      `    const entry = input.entry ?? resolveTerminalWorkerEntry(input);`,
      `    // BOX-MODE PATCH: the worker starts only from box mode's copy (resolveTerminalWorkerEntry), never an entry handed in.
    const entry = resolveTerminalWorkerEntry(input);`,
    ],
  ],
  // Every way of Paseo's to a git folder without git ends here: its notes of a worktree (`paseo/worktree.json`), the
  // branches it shows and what it watches. As git's wrapper (bin/git) has it: the folder lies in the checkout, or names
  // it back, as a worktree's and a submodule's do. One that is gone stays named, as Paseo tells a worktree by it whose
  // repository forgot it, and writes nothing there. Only `resolveWorkspaceGitRefsRoot` (server/workspace-git-service.js)
  // goes past it, to watch refs where Paseo has no facts of the repository yet.
  "git-metadata/internal/git-dir-layout.js": [
    [
      `    return { gitDir, commonDir };
}`,
      `    // BOX-MODE PATCH: a box writes the .git of its project; one that names another project's git folder counts as none.
    if (!(await belongsTo(normalizedRoot, gitDir, commonDir))) {
        return null;
    }
    return { gitDir, commonDir };
}
async function belongsTo(worktreeRoot, gitDir, commonDir) {
    const real = (path) => realpath(path).catch(() => null);
    const [root, own, shared] = [await real(worktreeRoot), await real(gitDir), await real(commonDir)];
    if (own === null) {
        return true;
    }
    if (own === shared && own.startsWith(root + "/")) {
        return true;
    }
    const textOf = async (name) => {
        const read = await readSafeUtf8File(join(own, name), { maxBytes: MAX_GITFILE_BYTES });
        return read.kind === "ok" ? read.text : "";
    };
    if (own !== shared) {
        const back = (await textOf("gitdir")).trim();
        const entries = dirname(own);
        return (entries === join(dirname(entries), "worktrees") &&
            dirname(entries) === shared &&
            back.endsWith("/.git") &&
            (await real(dirname(resolve(own, back)))) === root);
    }
    // core.worktree, which git moves into the second config with a sparse checkout.
    const configs = (await textOf("config")) + "\\n" + (await textOf("config.worktree"));
    for (const [, tree] of configs.matchAll(/^[ \\t]*worktree[ \\t]*=[ \\t]*"?((?:[^"\\\\\\r\\n]|\\\\["\\\\])*?)"?[ \\t]*\\r?$/gm)) {
        if ((await real(resolve(own, tree.replace(/\\\\(["\\\\])/g, "$1")))) === root) {
            return true;
        }
    }
    return false;
}`,
    ],
  ],
  // Whole function: a change anywhere in it (an early run before the hook, say) is a misfit.
  // Setup, teardown and the port script, a teardown without a hook (no prepare) included.
  "utils/worktree.js": [
    [
      LIFECYCLE,
      swap(
        swap(
          LIFECYCLE,
          `    if (!prepare)
        return { env: command.env };`,
          `    // BOX-MODE PATCH: no paseo.json command and no port script runs in the daemon; only behind a plugin's wrap.
    if (!prepare)
        throw options.fail(${JSON.stringify(REFUSED("this command"))});`,
        ),
        `    try {
        return await Promise.race([prepared, aborted]);
    }`,
        `    try {
        const result = await Promise.race([prepared, aborted]);
        if (result && !result.wrap?.length)
            throw options.fail(${JSON.stringify(REFUSED("this command"))});
        return result;
    }`,
      ),
    ],
    ...LIFECYCLE_RUN.map(([text, count]) => [text, text, count]),
  ],
};

/**
 * Text each file the patch only reads must hold exactly once: the edits above rely on it, and Paseo asks the plugins
 * about the port script with purpose "port" (without it the hook is never asked, and every port script is refused).
 */
const HOLDS = {
  "utils/launch-wrap.js": [LAUNCH_WRAP],
  "server/session/workspace-scripts/workspace-scripts-service.js": [`                purpose: "port",`],
};

// The digest of every edit (and of HOLDS and ONLY, so a stricter rule is another patch too) goes into the allocator's text, where DIGEST stands.
const digest = createHash("sha256").update(JSON.stringify({ edits, HOLDS, ONLY })).digest("hex").slice(0, 16);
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
    if (from.forms) {
      // Only read: the file as it is in exactly one of the forms, each text as often as its form says.
      const fits = from.forms.filter((form) => form.every(([held, hits]) => text.split(held).length - 1 === hits));
      if (fits.length !== 1)
        bad.push(
          `expected one of ${from.forms.length} forms, found ${fits.length}: ${from.forms.map((form) => JSON.stringify(form[0][0].slice(0, 70))).join(" or ")}`,
        );
      continue;
    }
    if (typeof from !== "string") {
      // Text around a gap of appended names: once (with `file`, the file whole), and the names kept where @ARGS@
      // stands in `to`.
      const fit = fitFile(text, from);
      if (fit === undefined)
        bad.push(
          `expected 1 match with only names between${from.file ? ", the file whole" : ""}, found none: ${JSON.stringify(from.around[0].slice(0, 70))}`,
        );
      else text = text.slice(0, fit.start) + to.split("@ARGS@").join(fit.gap) + text.slice(fit.end);
      continue;
    }
    const hits = text.split(from).length - 1;
    if (hits !== count) bad.push(`expected ${count} match(es), found ${hits}: ${JSON.stringify(from.slice(0, 70))}`);
    else text = text.split(from).join(to);
  }
  if (bad.length) misfit = true;
  console.log(`${bad.length ? "MISFIT" : "fits  "} ${file}${bad.length ? ": " + bad.join("; ") : ""}`);
  out.set(file, text);
}
for (const [file, texts] of Object.entries(HOLDS)) {
  const path = join(root, file);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const bad = texts.filter((held) => text.split(held).length !== 2);
  if (bad.length) {
    misfit = true;
    console.log(`MISFIT ${file}: expected once: ${bad.map((held) => JSON.stringify(held.slice(0, 70))).join("; ")}`);
  } else console.log(`fits   ${file}`);
}
const code = codeFiles(dist).map((file) => ({ name: relative(root, file), text: readFileSync(file, "utf8") }));
for (const [name, allowed] of Object.entries(ONLY)) {
  const wrong = code
    .map((file) => ({ file: file.name, hits: file.text.split(name).length - 1 }))
    .filter(({ file, hits }) => !fitsCount(allowed[file], hits));
  for (const file of Object.keys(allowed))
    if (!code.some((other) => other.name === file) && !fitsCount(allowed[file], 0)) wrong.push({ file, hits: 0 });
  if (wrong.length) {
    misfit = true;
    const may = Object.entries(allowed)
      .map(([file, hits]) => (hits === true ? file : `${file} ${[hits].flat().join(" or ")}x`))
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
  const onDisk = (path) => {
    const fd = openSync(path, "r");
    fsyncSync(fd);
    closeSync(fd);
  };
  if (backup !== undefined) {
    // On the disk, and whole, before it has its name, and that before Paseo's own files are written: `off` puts back
    // what it finds there, and after a cut a file in it could be empty. The sums before that name, so there is never a
    // backup without them.
    const whole = `${backup}.new`;
    rmSync(whole, { recursive: true, force: true });
    for (const file of out.keys()) {
      cpSync(join(root, file), join(whole, file));
      onDisk(join(whole, file));
    }
    const sums = join(dirname(backup), "patched.sha256");
    const sum = (text) => createHash("sha256").update(text).digest("hex");
    writeFileSync(sums, [...out].map(([file, text]) => `${sum(text)}  ./${file}\n`).join(""));
    onDisk(sums);
    onDisk(dirname(backup));
    renameSync(whole, backup);
    onDisk(dirname(backup));
  }
  // Whole and on the disk beside the file first, under the name `off` puts it back by (setup.sh, put_paseo_back).
  const replace = (path, text) => {
    const whole = `${path}.box-mode-new`;
    writeFileSync(whole, text, { mode: statSync(path).mode & 0o777 });
    onDisk(whole);
    renameSync(whole, path);
  };
  // The allocator last: its sha256 stands for the whole patch, so it is patched only once every other file is.
  const files = [...out.keys()].filter((file) => file !== ALLOCATOR).concat(ALLOCATOR);
  for (const file of files) replace(join(root, file), out.get(file));
  console.log("patched all files");
}
