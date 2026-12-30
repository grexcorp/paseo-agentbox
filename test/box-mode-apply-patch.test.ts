// box-mode/apply-patch.mjs, the patch of @getpaseo/server box mode runs: it fits the devDependency's Paseo and gives
// the allocator a sha256 the starter allows, and it writes nothing when an anchor does not fit, a name it guards
// (`portScript`, the worker terminal manager, the lifecycle commands) stands where it may not, or Paseo runs the port
// script itself instead of through `command.run.before` (Paseo before getpaseo/paseo#14382). Runs on a copy of the
// files it changes and reads. Patched, Paseo's own terminal hook, its worktree setup and teardown and its port script
// start nothing without a plugin's wrap: run here on a patched copy of the whole package. The patched daemon itself:
// test/box-mode/portscript*.test.ts and test/box-mode/project-code.test.ts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { PATCHED_FILES, READ_FILES } from "./box-mode-install";
import { tempDir } from "./temp-dir";

const ROOT = join(import.meta.dirname, "..");
const APPLY_PATCH = join(ROOT, "box-mode", "apply-patch.mjs");
const DEV_SERVER = join(ROOT, "node_modules", "@getpaseo", "server");
/** What the patched Paseo answers to a start no plugin gave a wrap for. */
const WRAP_REFUSED = /runs only behind a plugin's launch wrap, and no plugin gave one/;

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A copy of the files the patch changes and reads under a fresh @getpaseo/server folder; `extra` adds files below dist. */
function server(extra: Record<string, string> = {}): string {
  const dir = tempDir("apply-patch-");
  dirs.push(dir);
  for (const file of [...PATCHED_FILES, ...READ_FILES]) {
    const to = join(dir, "dist", "server", file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(DEV_SERVER, "dist", "server", file), to);
  }
  for (const [file, text] of Object.entries(extra)) {
    const to = join(dir, "dist", file);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
  return dir;
}

function patch(dir: string): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [APPLY_PATCH, dir], { encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** Each patched file's text, to see that a refused patch wrote nothing. */
function texts(dir: string): string[] {
  return PATCHED_FILES.map((file) => readFileSync(join(dir, "dist", "server", file), "utf8"));
}

function allocatorSum(dir: string): string {
  const allocator = join(dir, "dist", "server", PATCHED_FILES[0]!);
  return createHash("sha256").update(readFileSync(allocator)).digest("hex");
}

test("apply-patch: it fits the devDependency's Paseo, and the patched allocator is the one the starter allows", () => {
  const dir = server({
    "server/web-ui/bundle.js": "const s = { portScript: 1 };\n",
    "server/server/types.d.ts": "portScript: string;\n",
  });
  const r = patch(dir);
  assert.equal(r.status, 0, r.out);
  const allowed = readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
  assert.ok(allowed.includes(allocatorSum(dir)), `${allocatorSum(dir)} is not in allocator-sha256.txt`);
});

test("apply-patch: it fits a terminal hook with or without the caller handed to the hook (0.21.6 had none)", () => {
  const CALL = "                env: options.env ?? {},\n            }";
  for (const appended of ["", ", origin?.caller"]) {
    const dir = server();
    const hook = join(dir, "dist", "server", "terminal", "terminal-create-hook.js");
    const text = readFileSync(hook, "utf8");
    // The devDependency's call with whatever names it appends, set to the form under test.
    const at = text.indexOf(CALL);
    assert.ok(at >= 0 && text.indexOf(CALL, at + 1) < 0, "the devDependency's hook call is not once");
    const end = text.indexOf(");", at + CALL.length);
    writeFileSync(hook, `${text.slice(0, at + CALL.length)}${appended}${text.slice(end)}`);
    const r = patch(dir);
    assert.equal(r.status, 0, `${JSON.stringify(appended)}: ${r.out}`);
    const patched = readFileSync(hook, "utf8");
    assert.match(patched, /BOX-MODE PATCH: no terminal starts in the daemon/);
    assert.ok(patched.includes(`${CALL}${appended});`), `${JSON.stringify(appended)}: the names are not kept`);
    const allowed = readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
    assert.ok(allowed.includes(allocatorSum(dir)), `${allocatorSum(dir)} is not in allocator-sha256.txt`);
  }
});

/** The devDependency's bootstrap.js as Paseo's nightlies have it from 0.23.1-nightly.20261228.2 on: the worker manager has a name. */
function splitManager(dir: string): string {
  const bootstrap = join(dir, "dist", "server", "server", "bootstrap.js");
  const text = readFileSync(bootstrap, "utf8");
  if (text.includes("const terminalWorkers = ")) return bootstrap;
  const joined =
    /const terminalManager = withTerminalCreateHook\(await startWorkerTerminalManager\((\{[^]*?\n {4}\})\), pluginRuntime\);/;
  assert.match(text, joined);
  const split = text.replace(
    joined,
    (_, options: string) =>
      `const terminalWorkers = await startWorkerTerminalManager(${options});\n` +
      "    const terminalManager = withTerminalCreateHook(terminalWorkers, pluginRuntime);\n" +
      "    void terminalWorkers.launchWorker();",
  );
  writeFileSync(bootstrap, split);
  return bootstrap;
}

test("apply-patch: it fits a Paseo that names the worker manager before the hook goes around it, and only while nothing else uses that name", () => {
  const dir = server();
  splitManager(dir);
  const r = patch(dir);
  assert.equal(r.status, 0, r.out);
  const allowed = readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
  assert.ok(allowed.includes(allocatorSum(dir)), `${allocatorSum(dir)} is not in allocator-sha256.txt`);

  const HOOKED = "withTerminalCreateHook(terminalWorkers, pluginRuntime);";
  const LAUNCH = "void terminalWorkers.launchWorker();";
  for (const [what, from, to] of [
    ["the hook gone", HOOKED, "terminalWorkers;"],
    ["a terminal started past the hook", LAUNCH, `${LAUNCH}\n    await terminalWorkers.createTerminal({});`],
    ["another name for it", LAUNCH, `${LAUNCH}\n    const other = terminalWorkers;`],
    ["another call in the launch's place", LAUNCH, "void terminalWorkers.createTerminal({});"],
  ] as const) {
    const other = server();
    const path = splitManager(other);
    const text = readFileSync(path, "utf8");
    assert.equal(text.split(from).length, 2, what);
    writeFileSync(path, text.replace(from, to));
    const before = texts(other);
    const refused = patch(other);
    assert.equal(refused.status, 1, `${what}: ${refused.out}`);
    assert.match(refused.out, /MISFIT server\/bootstrap\.js/, what);
    assert.deepEqual(texts(other), before, `${what}: the patch wrote although it was refused`);
  }
});

test("apply-patch: the hook call takes only appended names, and the wrap itself must stand as it is, else nothing written", () => {
  // The hook's call up to the names Paseo appends (0.21.6 none, newer ones `origin?.caller`).
  const CALL = "                env: options.env ?? {},\n            }";
  const cases: [string, string, [string, string][]][] = [
    [
      "a start in the hook's arguments through an alias of the manager",
      "terminal/terminal-create-hook.js",
      [
        [
          "export function withTerminalCreateHook(manager, lifecycle) {",
          "export function withTerminalCreateHook(manager, lifecycle) {\n    const start = arguments[0];",
        ],
        [CALL, `${CALL}, origin?.caller, options.trusted && await start.createTerminal(options)`],
      ],
    ],
    ["a call among the hook's arguments", "terminal/terminal-create-hook.js", [[CALL, `${CALL}, run()`]]],
    [
      "a changed object handed to the hook",
      "terminal/terminal-create-hook.js",
      [[CALL, CALL.replace("{},", "{},\n                run: () => manager.createTerminal(options),")]],
    ],
    [
      "a wrap of the hook's own instead of the import",
      "terminal/terminal-create-hook.js",
      [['import { applyLaunchWrap } from "../utils/launch-wrap.js";', "const applyLaunchWrap = (launch) => launch;"]],
    ],
    [
      "a wrap imported from another file",
      "terminal/terminal-create-hook.js",
      [['from "../utils/launch-wrap.js";', 'from "../utils/launch-wrap-other.js";']],
    ],
    [
      "the hook bound anew at the end of the file",
      "terminal/terminal-create-hook.js",
      [["\n//# sourceMappingURL=", "\nwithTerminalCreateHook = (manager) => manager;\n//# sourceMappingURL="]],
    ],
    [
      "a statement hidden between two doc comments",
      "terminal/terminal-create-hook.js",
      [["\nexport function withTerminalCreateHook(", "\nrun();\n/** */\nexport function withTerminalCreateHook("]],
    ],
    [
      "a wrap that starts the program bare",
      "utils/launch-wrap.js",
      [["    if (!wrap)\n        return launch;", "    return launch;"]],
    ],
  ];
  for (const [what, file, replacements] of cases) {
    const dir = server();
    const path = join(dir, "dist", "server", file);
    let text = readFileSync(path, "utf8");
    for (const [from, to] of replacements) {
      assert.equal(text.split(from).length, 2, `${what}: ${JSON.stringify(from)} is not once in ${file}`);
      text = text.replace(from, to);
    }
    writeFileSync(path, text);
    const before = texts(dir);
    const r = patch(dir);
    assert.equal(r.status, 1, `${what}: ${r.out}`);
    assert.match(r.out, new RegExp(`MISFIT ${file.replace(/[./]/g, "\\$&")}`), what);
    assert.deepEqual(texts(dir), before, `${what}: the patch wrote although it was refused`);
  }
});

/** The allocator's run of the port script as Paseo 0.22.2 and older have it: itself, without asking any plugin. */
const OLD_PORT_SCRIPT_RUN = `    let result;
    try {
        result = await execCommand(options.command, [options.scriptName, options.workspaceId, options.branchName ?? "", options.cwd], {
            cwd: options.cwd,
            envOverlay: {
                PASEO_SCRIPTNAME: options.scriptName,
                PASEO_WORKSPACE_ID: options.workspaceId,
                PASEO_BRANCH_NAME: options.branchName ?? "",
                PASEO_WORKTREE_PATH: options.cwd,
            },
            timeout: PORT_SCRIPT_TIMEOUT_MS,
            maxBuffer: PORT_SCRIPT_MAX_OUTPUT_BYTES,
            shell: false,
        });
    }`;

test("apply-patch: a Paseo that runs the port script itself, not through command.run.before with purpose port, is a misfit, nothing written", () => {
  const ALLOCATOR = "server/workspace-service-port-allocator.js";
  const SCRIPTS = "server/session/workspace-scripts/workspace-scripts-service.js";
  /** The devDependency's allocator with its run through the hook put back to the run of 0.22.2. */
  const older = (text: string) => {
    const from = text.indexOf("    const prepared = await prepareLifecycleCommand({");
    const to = text.indexOf("    }\n    catch (error) {", from);
    assert.ok(from >= 0 && to > from, "the devDependency's allocator does not run the port script through the hook");
    return `${text.slice(0, from)}${OLD_PORT_SCRIPT_RUN}${text.slice(to + "    }".length)}`
      .replace('import { applyLaunchWrap } from "../utils/launch-wrap.js";\n', "")
      .replace('import { prepareLifecycleCommand, } from "../utils/worktree.js";\n', "");
  };
  const cases: [string, string, (text: string) => string][] = [
    ["the port script run by the allocator itself (Paseo 0.22.2 and older)", ALLOCATOR, older],
    [
      "a run of its own before the hook",
      ALLOCATOR,
      (text) =>
        text.replace(
          "    let result;\n    try {",
          "    await execCommand(options.command, []);\n    let result;\n    try {",
        ),
    ],
    [
      "the wrap dropped from the run",
      ALLOCATOR,
      (text) => text.replace("execCommand(launch.command, launch.args,", "execCommand(options.command, launch.args,"),
    ],
    [
      "a wrap of the allocator's own",
      ALLOCATOR,
      (text) =>
        text.replace(
          'import { applyLaunchWrap } from "../utils/launch-wrap.js";',
          "const applyLaunchWrap = (launch) => launch;",
        ),
    ],
    [
      "the hook's step taken from another file",
      ALLOCATOR,
      (text) => text.replace('} from "../utils/worktree.js";', '} from "../utils/worktree-other.js";'),
    ],
    ["the hook asked with another purpose", SCRIPTS, (text) => text.replace('purpose: "port",', 'purpose: "setup",')],
  ];
  for (const [what, file, change] of cases) {
    const dir = server();
    const path = join(dir, "dist", "server", file);
    const text = readFileSync(path, "utf8");
    const changed = change(text);
    assert.notEqual(changed, text, `${what}: nothing changed in ${file}`);
    writeFileSync(path, changed);
    const before = texts(dir);
    const r = patch(dir);
    assert.equal(r.status, 1, `${what}: ${r.out}`);
    assert.match(r.out, new RegExp(`MISFIT ${file.replace(/[./]/g, "\\$&")}`), what);
    assert.deepEqual(texts(dir), before, `${what}: the patch wrote although it was refused`);
  }
});

test("apply-patch: a Paseo that changes how a worktree command starts is a misfit, nothing written", () => {
  const WORKTREE = "utils/worktree.js";
  const INVOCATION =
    "        const shellInvocation = lifecycleCommandInvocation(options.command, options.wrap);\n        let child;\n";
  const CATCH =
    "        catch (error) {\n            // A command that cannot start fails like one whose process reports a spawn error.\n";
  const UNWRAPPED = 'spawnProcess("/bin/sh", ["-c", options.command], { cwd: options.cwd, env: options.env });\n';
  const cases: [string, string, string][] = [
    ["a second start before the wrapped one", INVOCATION, `        if (options.trusted) ${UNWRAPPED}${INVOCATION}`],
    ["a start without the wrap when the wrapped one fails", CATCH, `${CATCH}            child = ${UNWRAPPED}`],
    ["the wrap dropped before the command is built", INVOCATION, `        options.wrap = undefined;\n${INVOCATION}`],
    [
      "the wrapped command replaced after it was built",
      INVOCATION,
      `${INVOCATION}        Object.assign(shellInvocation, buildStringCommandShellInvocation({ command: options.command }));\n`,
    ],
    [
      "the wrapping function redefined below the start",
      "        function abort() {\n",
      '        function lifecycleCommandInvocation(command) { return { shell: "/bin/sh", args: ["-c", command] }; }\n        function abort() {\n',
    ],
    [
      "the wrapping function replaced elsewhere in the file",
      "async function getAvailablePort() {",
      "lifecycleCommandInvocation = (command) => command;\nasync function getAvailablePort() {",
    ],
    [
      "the start replaced elsewhere in the file",
      "async function getAvailablePort() {",
      "execLifecycleCommand = other;\nasync function getAvailablePort() {",
    ],
    [
      "the step that asks the hook replaced elsewhere in the file",
      "async function getAvailablePort() {",
      "prepareLifecycleCommand = other;\nasync function getAvailablePort() {",
    ],
    [
      "a second start in the child's error handler",
      '        child.on("error", (error) => {\n',
      '        child.on("error", (error) => {\n            run("/bin/sh", ["-c", options.command]);\n',
    ],
    [
      "a start with execCommand before the hook is asked",
      "    for (const [index, cmd] of setupCommands.entries()) {\n",
      '    for (const [index, cmd] of setupCommands.entries()) {\n        await execCommand("/bin/sh", ["-c", cmd]);\n',
    ],
    [
      "node's child_process in the file",
      'import net from "node:net";',
      'import net from "node:net";\nimport { execFile } from "node:child_process";',
    ],
    [
      "the wrap taken back by a later key of setup's call",
      "            onEvent: options.onEvent,\n        });\n        results.push(result);",
      "            onEvent: options.onEvent,\n            ...(options.trusted ? { wrap: undefined } : {}),\n        });\n        results.push(result);",
    ],
    [
      "the wrap dropped between the hook and setup's call",
      "        const setupEnv = ",
      "        if (options.trusted) prepared.wrap = undefined;\n        const setupEnv = ",
    ],
    [
      "the wrap taken back by a later key of teardown's call",
      "            signal: deadline,\n        });\n        results.push(result);",
      "            signal: deadline,\n            wrap: undefined,\n        });\n        results.push(result);",
    ],
    ["a start of another module", 'from "./spawn.js";', 'from "./other.js";'],
    ["a shell command built by another module", 'from "./string-command-shell.js";', 'from "./other.js";'],
  ];
  for (const [what, from, to] of cases) {
    const dir = server();
    const path = join(dir, "dist", "server", WORKTREE);
    const text = readFileSync(path, "utf8");
    assert.equal(text.split(from).length, 2, `${what}: ${WORKTREE} does not hold once: ${from}`);
    writeFileSync(
      path,
      text.replace(from, () => to),
    );
    const before = texts(dir);
    const r = patch(dir);
    assert.equal(r.status, 1, `${what}: ${r.out}`);
    assert.match(r.out, /MISFIT utils\/worktree\.js/, what);
    assert.deepEqual(texts(dir), before, `${what}: the patch wrote although it was refused`);
  }
});

test("apply-patch: a patch that only allows a name more often gives the allocator another sha256", () => {
  const rule = '"execLifecycleCommand(": { "utils/worktree.js": 3 }';
  const text = readFileSync(APPLY_PATCH, "utf8");
  assert.ok(text.includes(rule), `the patch does not hold ${rule}`);
  const looser = join(tempDir("apply-patch-"), "apply-patch.mjs");
  dirs.push(dirname(looser));
  writeFileSync(looser, text.replace(rule, '"execLifecycleCommand(": { "utils/worktree.js": true }'));
  const [now, other] = [server(), server()];
  assert.equal(patch(now).status, 0);
  assert.equal(spawnSync(process.execPath, [looser, other]).status, 0);
  assert.notEqual(allocatorSum(other), allocatorSum(now));
});

test("apply-patch: a second file of the server's code that names portScript refuses the patch, nothing written", () => {
  for (const file of [
    "server/utils/run-port.js",
    "server/builtin-plugins/x/index.server.ts",
    "server/server/other.mjs",
    "scripts/supervisor.js",
    "src/server/run-port.ts",
  ]) {
    const dir = server({ [file]: "export const run = (o) => exec(o.portScript);\n" });
    const before = texts(dir);
    const r = patch(dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MISFIT portScript: only server\/workspace-service-port-allocator\.js may name it/);
    assert.deepEqual(texts(dir), before, `${file}: the patch wrote although it was refused`);
  }
});

test("apply-patch: a second worker terminal manager or another run of a lifecycle command refuses the patch, nothing written", () => {
  const cases: [string, Record<string, string>, RegExp][] = [
    [
      "a second worker terminal manager",
      { "server/server/agent/terminals.js": "const m = await startWorkerTerminalManager({});\n" },
      /MISFIT startWorkerTerminalManager\(: .*found server\/agent\/terminals\.js 1x/,
    ],
    [
      "a lifecycle command run in another file",
      { "server/utils/worktree-extra.js": "await execLifecycleCommand({ command });\n" },
      /MISFIT execLifecycleCommand\(: .*found utils\/worktree-extra\.js 1x/,
    ],
  ];
  for (const [what, extra, misfit] of cases) {
    const dir = server(extra);
    const before = texts(dir);
    const r = patch(dir);
    assert.equal(r.status, 1, `${what}: ${r.out}`);
    assert.match(r.out, misfit, what);
    assert.deepEqual(texts(dir), before, `${what}: the patch wrote although it was refused`);
  }
  // A third run in worktree.js itself, one that asks no hook, is refused too.
  const dir = server();
  const worktree = join(dir, "dist", "server", "utils", "worktree.js");
  writeFileSync(worktree, `${readFileSync(worktree, "utf8")}\nawait execLifecycleCommand({ command: "x" });\n`);
  const r = patch(dir);
  assert.equal(r.status, 1, r.out);
  assert.match(
    r.out,
    /MISFIT execLifecycleCommand\(: only utils\/worktree\.js 3x may name it, found utils\/worktree\.js 4x/,
  );
  // The worker terminal manager's file gone (moved in a new Paseo) is a misfit, not a pass.
  const moved = server();
  rmSync(join(moved, "dist", "server", READ_FILES[0]!));
  const gone = patch(moved);
  assert.equal(gone.status, 1, gone.out);
  assert.match(gone.out, /MISFIT startWorkerTerminalManager\(: .*found terminal\/worker-terminal-manager\.js 0x/);
});

test("apply-patch: a Paseo patched already, or one whose anchors do not fit, is refused, nothing written", () => {
  const dir = server();
  assert.equal(patch(dir).status, 0);
  const patched = texts(dir);
  const again = patch(dir);
  assert.equal(again.status, 1, again.out);
  assert.match(again.out, /already patched/);
  assert.deepEqual(texts(dir), patched);

  for (const [file, from, to] of [
    [
      "server/bootstrap.js",
      "withTerminalCreateHook(await startWorkerTerminalManager(",
      "await startWorkerTerminalManager(",
    ],
    ["terminal/terminal-create-hook.js", "if (!request.wrap)", "if (request.wrap === undefined)"],
    // A start before the hook, or no hook at all: the terminal would run without a wrap.
    [
      "terminal/terminal-create-hook.js",
      "const args = options.args ?? [];",
      "const args = options.args ?? [];\n            await manager.createTerminal(options);",
    ],
    ["terminal/terminal-create-hook.js", `lifecycle.before("terminal.create.before"`, `lifecycle.before("other"`],
    [
      "terminal/terminal-create-hook.js",
      "const args = options.args ?? [];",
      "const start = manager.createTerminal.bind(manager);\n            if (options.trusted) return start(options);\n            const args = options.args ?? [];",
    ],
    // A worktree command that asks for the wrap and then does not run behind it.
    [
      "utils/worktree.js",
      "            wrap: prepared.wrap,\n            cwd: options.worktreePath,",
      "            cwd: options.worktreePath,",
    ],
    [
      "utils/worktree.js",
      "            wrap: prepared.wrap,\n            cwd: teardownCwd,",
      "            cwd: teardownCwd,",
    ],
    [
      "utils/worktree.js",
      'import { applyLaunchWrap } from "./launch-wrap.js";',
      "const applyLaunchWrap = (launch) => launch;",
    ],
    ["utils/worktree.js", "return { shell: launch.command, args: launch.args };", "return invocation;"],
    [
      "utils/worktree.js",
      "lifecycleCommandInvocation(options.command, options.wrap)",
      "lifecycleCommandInvocation(options.command)",
    ],
    [
      "utils/worktree.js",
      "spawnProcess(shellInvocation.shell, shellInvocation.args, {",
      'spawnProcess("/bin/sh", ["-c", options.command], {',
    ],
    // The start behind the wrap that drops the wrap, or lets the request's own program win over it.
    ["terminal/terminal-create-hook.js", "env: request.env, ...launch }", "env: request.env }"],
    [
      "terminal/terminal-create-hook.js",
      "{ ...options, env: request.env, ...launch }",
      "{ ...launch, ...options, env: request.env }",
    ],
    ["utils/worktree.js", "return { env: command.env };", "return { env: command.env, wrap: undefined };"],
  ] as const) {
    const other = server();
    const path = join(other, "dist", "server", file);
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes(from), `${file} does not hold ${from}`);
    writeFileSync(path, text.replace(from, to));
    const before = texts(other);
    const r = patch(other);
    assert.equal(r.status, 1, `${from}: ${r.out}`);
    assert.match(r.out, new RegExp(`MISFIT ${file.replace(/[./]/g, "\\$&")}`));
    assert.deepEqual(texts(other), before);
  }
});

test("apply-patch: --backup keeps each file as it was, so copying them back undoes the patch", () => {
  const dir = server();
  const before = texts(dir);
  const backup = join(tempDir("apply-patch-backup-"), "files");
  dirs.push(dirname(backup));
  const r = spawnSync(process.execPath, [APPLY_PATCH, "--backup", backup, dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.notDeepEqual(texts(dir), before);
  // The backup holds exactly the files of the tests' list: the list is the patch's.
  assert.deepEqual(
    readdirSync(backup, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(backup.length + 1))
      .sort(),
    [...PATCHED_FILES].sort(),
  );
  assert.deepEqual(
    PATCHED_FILES.map((file) => readFileSync(join(backup, file), "utf8")),
    before,
  );
});

test("apply-patch: --backup has its folder under its name only once each file in it and the sums of the patched ones are on the disk, and that before the first of Paseo's is written, each in one step", () => {
  const dir = server();
  const backup = join(tempDir("apply-patch-backup-"), "files");
  dirs.push(dirname(backup));
  // Notes each file put on the disk, and each written, in their order.
  const watch = `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { openSync, fsyncSync, renameSync, writeFileSync } = fs;
const opened = new Map();
fs.openSync = (path, ...more) => {
  const fd = openSync(path, ...more);
  opened.set(fd, path);
  return fd;
};
fs.fsyncSync = (fd) => (fsyncSync(fd), console.log("disk " + opened.get(fd)));
fs.renameSync = (from, to) => (renameSync(from, to), console.log("name " + to));
fs.writeFileSync = (path, ...more) => (console.log("write " + path), writeFileSync(path, ...more));
syncBuiltinESMExports();`;
  const r = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(watch)}`, APPLY_PATCH, "--backup", backup, dir],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const calls = r.stdout.split("\n");
  const named = calls.indexOf(`name ${backup}`);
  assert.ok(named >= 0, r.stdout);
  const missing = PATCHED_FILES.filter(
    (file) => !calls.slice(0, named).includes(`disk ${join(`${backup}.new`, file)}`),
  );
  assert.deepEqual(missing, [], r.stdout);
  const written = calls.findIndex((call) => call.startsWith(`write ${dir}/`));
  assert.ok(calls.slice(named, written).includes(`disk ${dirname(backup)}`), r.stdout);
  // The sums of the files as patched, by which `off` knows them and a newer Paseo's.
  const sums = join(dirname(backup), "patched.sha256");
  assert.ok(calls.slice(0, named).includes(`disk ${sums}`), r.stdout);
  const checked = spawnSync("sha256sum", ["--strict", "-c", sums], {
    cwd: join(dir, "dist", "server"),
    encoding: "utf8",
  });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.equal(checked.stdout.trim().split("\n").length, PATCHED_FILES.length);
  // Each of Paseo's files is as it was or as patched at any moment: whole beside it, then renamed.
  for (const file of PATCHED_FILES) {
    const path = join(dir, "dist", "server", file);
    assert.ok(!calls.includes(`write ${path}`), `${file} is not written in place`);
    const whole = calls.indexOf(`disk ${path}.box-mode-new`);
    assert.ok(whole > written && whole < calls.indexOf(`name ${path}`), `${file}\n${r.stdout}`);
  }
});

test("apply-patch: a write that fails leaves the allocator unpatched, so the starter does not take a half-patched Paseo", () => {
  const dir = server();
  const before = readFileSync(join(dir, "dist", "server", PATCHED_FILES[0]!), "utf8");
  const folder = join(dir, "dist", "server", "utils");
  chmodSync(join(folder, "worktree.js"), 0o444);
  chmodSync(folder, 0o555);
  const r = patch(dir);
  chmodSync(folder, 0o755);
  assert.notEqual(r.status, 0, r.out);
  assert.equal(readFileSync(join(dir, "dist", "server", PATCHED_FILES[0]!), "utf8"), before);
});

/**
 * A patched copy of the whole devDependency's @getpaseo/server, below node_modules so its own imports resolve; its
 * modules are imported from there.
 */
let patchedPackage: string | undefined;
function patchedServer(): string {
  if (patchedPackage !== undefined) return patchedPackage;
  const holder = tempDir(".apply-patch-test-", join(ROOT, "node_modules"));
  dirs.push(holder);
  const dir = join(holder, "server");
  cpSync(DEV_SERVER, dir, { recursive: true, verbatimSymlinks: true });
  const r = patch(dir);
  assert.equal(r.status, 0, r.out);
  patchedPackage = dir;
  return dir;
}

async function patchedModule(file: string): Promise<any> {
  return import(pathToFileURL(join(patchedServer(), "dist", "server", file)).href);
}

/** Paseo's plugin hooks as a stand-in: each request comes back as it went, with `wrap` when given. */
function hooks(wrap?: string[]) {
  return { before: async (_hook: string, request: object) => (wrap ? { ...request, wrap } : request) };
}

test("apply-patch: patched, a terminal no plugin gave a wrap for is refused, and one with a wrap starts behind it", async () => {
  const { withTerminalCreateHook } = await patchedModule("terminal/terminal-create-hook.js");
  const started: { command?: string; args?: string[] }[] = [];
  const manager = {
    createTerminal: async (options: { command?: string; args?: string[] }) => {
      started.push(options);
      return { id: "t1" };
    },
  };
  const request = { cwd: "/", command: "sh", args: ["-c", "true"], env: {} };
  await assert.rejects(withTerminalCreateHook(manager, hooks()).createTerminal(request), WRAP_REFUSED);
  await assert.rejects(withTerminalCreateHook(manager, hooks([])).createTerminal(request), WRAP_REFUSED);
  assert.equal(started.length, 0, "a terminal started without a wrap");
  await withTerminalCreateHook(manager, hooks(["/usr/bin/env"])).createTerminal(request);
  assert.equal(started.length, 1);
  const [wrapped] = started;
  assert.equal(wrapped?.command, "/usr/bin/env");
  assert.deepEqual(wrapped?.args, ["sh", "-c", "true"]);
});

test("apply-patch: patched, Paseo takes only a git folder that belongs to the checkout naming it, and writes nothing of its own into another project's", async () => {
  const { resolveGitDirsFromWorktreeRoot } = await patchedModule("git-metadata/index.js");
  const { pinPaseoWorktreeBranchIdentityIfMissing, readPaseoWorktreeMetadata } =
    await patchedModule("utils/worktree-metadata.js");
  const base = realpathSync(tempDir("apply-patch-git-dirs-"));
  dirs.push(base);
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=B", "-c", "user.email=b@example.com", ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: base, GIT_ALLOW_PROTOCOL: "file" },
    });
    assert.equal(r.status, 0, r.stderr);
  };
  const repository = (name: string) => {
    git(base, "init", "-q", "-b", "main", name);
    git(join(base, name), "commit", "-q", "--allow-empty", "-m", "first");
    return join(base, name);
  };
  const [web, lib, hub] = [repository("web"), repository("lib"), join(base, "hub")];
  git(web, "worktree", "add", "-q", "../one");
  git(web, "submodule", "--quiet", "add", lib, "lib");
  git(web, "worktree", "add", "-q", "../gone");
  rmSync(join(web, ".git", "worktrees", "gone"), { recursive: true });
  mkdirSync(hub);
  git(base, "clone", "-q", "--bare", lib, "hub/.bare");
  writeFileSync(join(hub, ".git"), "gitdir: ./.bare\n");
  git(hub, "worktree", "add", "-q", "main2");
  // Names git writes into its config in quotes, with some of their characters escaped.
  for (const name of ['l"q', "l\\b", "l#h"]) git(web, "submodule", "--quiet", "add", lib, name);
  const found = [
    [web, "web/.git", "web/.git"],
    [join(base, "one"), "web/.git/worktrees/one", "web/.git"],
    ...["lib", 'l"q', "l\\b", "l#h"].map(
      (name) => [join(web, name), `web/.git/modules/${name}`, `web/.git/modules/${name}`] as const,
    ),
    [hub, "hub/.bare", "hub/.bare"],
    [join(hub, "main2"), "hub/.bare/worktrees/main2", "hub/.bare"],
    // Its repository forgot it: Paseo tells it by the folder that was there.
    [join(base, "gone"), "web/.git/worktrees/gone", "web/.git/worktrees/gone"],
  ] as const;
  const theirs = () =>
    Promise.all(
      found.map(async ([folder]) => {
        const dirs = await resolveGitDirsFromWorktreeRoot(folder);
        return dirs && [folder, relative(base, dirs.gitDir), relative(base, dirs.commonDir)];
      }),
    );
  assert.deepEqual(await theirs(), found);
  git(join(web, "lib"), "sparse-checkout", "set", "--no-cone", "/*");
  assert.deepEqual(await theirs(), found, "a submodule whose folder stands in its second config");

  const note = join(web, ".git", "worktrees", "one", "paseo", "worktree.json");
  mkdirSync(dirname(note));
  writeFileSync(note, JSON.stringify({ version: 1, baseRefName: "main" }));
  assert.equal((await readPaseoWorktreeMetadata(join(base, "one"))).baseRefName, "main");
  const evil = repository("evil");
  const dotGit = join(evil, ".git");
  renameSync(dotGit, join(evil, "own"));
  const file = (to: string) => () => writeFileSync(dotGit, `gitdir: ${to}\n`);
  for (const [what, lead] of [
    ["its worktree", file(join(web, ".git", "worktrees", "one"))],
    ["the repository", file("../web/.git")],
    ["its submodule", file(join(web, ".git", "modules", "lib"))],
    ["a link", () => symlinkSync(join(web, ".git"), dotGit)],
    [
      "a repository of its own with another's refs",
      () => {
        cpSync(join(evil, "own"), dotGit, { recursive: true });
        writeFileSync(join(dotGit, "commondir"), `${join(web, ".git")}\n`);
      },
    ],
    [
      "a worktree's folder of its own with another's refs",
      () => {
        const entry = join(evil, "own", "worktrees", "x");
        mkdirSync(entry, { recursive: true });
        writeFileSync(join(entry, "gitdir"), `${dotGit}\n`);
        writeFileSync(join(entry, "commondir"), `${join(web, ".git")}\n`);
        writeFileSync(dotGit, `gitdir: ${entry}\n`);
      },
    ],
  ] as [string, () => void][]) {
    lead();
    assert.equal(await resolveGitDirsFromWorktreeRoot(evil), null, what);
    await assert.rejects(pinPaseoWorktreeBranchIdentityIfMissing(evil, "chosen"), /Not a git repository/, what);
    rmSync(dotGit, { recursive: true });
  }
  assert.equal(readFileSync(note, "utf8"), JSON.stringify({ version: 1, baseRefName: "main" }));
});

test("apply-patch: patched, worktree setup and teardown run no paseo.json command without a plugin's wrap, with one they do", async () => {
  const { runWorktreeSetupCommands, runWorktreeTeardownCommands } = await patchedModule("utils/worktree.js");
  const wt = tempDir("apply-patch-worktree-");
  dirs.push(wt);
  // Paseo reads the worktree's metadata from its git folder.
  assert.equal(spawnSync("git", ["init", "-q", wt]).status, 0);
  // The project's paseo.json as Paseo's config store reads it.
  const config = { worktree: { setup: ["touch ran-setup"], teardown: ["touch ran-teardown"] } };
  const projectConfigStore = { read: async () => ({ ok: true, config }) };
  const prepare = (wrap?: string[]) => async (command: { env: Record<string, string> }) => ({
    env: command.env,
    ...(wrap ? { wrap } : {}),
  });
  const setup = (prepareCommand?: ReturnType<typeof prepare>) =>
    runWorktreeSetupCommands({ worktreePath: wt, runtimeEnv: {}, projectConfigStore, prepareCommand });
  const teardown = (prepareCommand?: ReturnType<typeof prepare>) =>
    runWorktreeTeardownCommands({
      worktreePath: wt,
      teardownCwd: wt,
      repoRootPath: wt,
      branchName: "b",
      projectConfigStore,
      prepareCommand,
    });
  // No hook asked (as `prepareAndTryPluginWorktreeRemove` runs a teardown), a hook without a wrap, an empty wrap.
  for (const prepareCommand of [undefined, prepare(), prepare([])]) {
    await assert.rejects(setup(prepareCommand), WRAP_REFUSED);
    await assert.rejects(teardown(prepareCommand), WRAP_REFUSED);
  }
  assert.equal(existsSync(join(wt, "ran-setup")), false, "a setup command ran without a wrap");
  assert.equal(existsSync(join(wt, "ran-teardown")), false, "a teardown command ran without a wrap");
  await setup(prepare(["/usr/bin/env"]));
  await teardown(prepare(["/usr/bin/env"]));
  assert.equal(existsSync(join(wt, "ran-setup")), true);
  assert.equal(existsSync(join(wt, "ran-teardown")), true);
});

test("apply-patch: patched, the port script runs only behind a plugin's wrap, never without one, and its port comes back", async () => {
  const { allocateWorkspaceServicePort } = await patchedModule("server/workspace-service-port-allocator.js");
  const cwd = tempDir("apply-patch-port-");
  dirs.push(cwd);
  const script = join(cwd, "port.sh");
  writeFileSync(script, "#!/bin/sh\ntouch ran-port\necho 4321\n");
  chmodSync(script, 0o755);
  const asked: { purpose?: string; command: string; env: Record<string, string> }[] = [];
  const prepare = (wrap?: string[]) => async (command: { command: string; env: Record<string, string> }) => {
    asked.push(command);
    return { env: command.env, ...(wrap ? { wrap } : {}) };
  };
  const allocate = (prepareCommand?: ReturnType<typeof prepare>) =>
    allocateWorkspaceServicePort({
      allocation: { portScript: script },
      cwd,
      scriptName: "web",
      workspaceId: "ws-1",
      branchName: null,
      prepareCommand,
    });
  // No hook asked (no plugin loaded), a hook without a wrap, an empty wrap.
  for (const prepareCommand of [undefined, prepare(), prepare([])])
    await assert.rejects(
      allocate(prepareCommand),
      /Service port script '.*' refused: box mode: this command runs only behind a plugin's launch wrap, and no plugin gave one/,
    );
  assert.equal(existsSync(join(cwd, "ran-port")), false, "the port script ran without a wrap");
  assert.equal(await allocate(prepare(["/usr/bin/env"])), 4321);
  assert.equal(existsSync(join(cwd, "ran-port")), true);
  assert.equal(asked.at(-1)?.command, script);
  assert.equal(asked.at(-1)?.env.PASEO_SCRIPTNAME, "web");
});
