// box-mode/apply-patch.mjs, the patch of @getpaseo/server box mode runs: it fits the devDependency's Paseo and gives
// the allocator a sha256 the starter allows, and it writes nothing when an anchor does not fit or a name it guards
// (`portScript`, the worker terminal manager, the lifecycle commands) stands where it may not. Runs on a copy of the
// files it changes and reads. Patched, Paseo's own terminal hook and its worktree setup and teardown start nothing
// without a plugin's wrap: run here on a patched copy of the whole package. The patched daemon itself:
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
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PATCHED_FILES, READ_FILES } from "./box-mode-install";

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
  const dir = mkdtempSync(join(tmpdir(), "apply-patch-"));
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

test("apply-patch: it fits a terminal hook that hands the hook a caller (Paseo 0.22.3-nightly.20261221.1)", () => {
  const dir = server();
  const hook = join(dir, "dist", "server", "terminal", "terminal-create-hook.js");
  const text = readFileSync(hook, "utf8");
  const from = "                env: options.env ?? {},\n            });";
  assert.equal(text.split(from).length, 2, "the devDependency's hook call is not as 0.21.6 has it");
  writeFileSync(hook, text.replace(from, "                env: options.env ?? {},\n            }, origin?.caller);"));
  const r = patch(dir);
  assert.equal(r.status, 0, r.out);
  assert.match(readFileSync(hook, "utf8"), /BOX-MODE PATCH: no terminal starts in the daemon/);
  const allowed = readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
  assert.ok(allowed.includes(allocatorSum(dir)), `${allocatorSum(dir)} is not in allocator-sha256.txt`);
  assert.match(readFileSync(hook, "utf8"), /\}, origin\?\.caller\);/);
});

test("apply-patch: the hook call takes only appended names, and the wrap itself must stand as it is, else nothing written", () => {
  const CALL = "                env: options.env ?? {},\n            });";
  const cases: [string, string, [string, string][]][] = [
    [
      "a start in the hook's arguments through an alias of the manager",
      "terminal/terminal-create-hook.js",
      [
        [
          "export function withTerminalCreateHook(manager, lifecycle) {",
          "export function withTerminalCreateHook(manager, lifecycle) {\n    const start = arguments[0];",
        ],
        [CALL, CALL.replace("});", "}, origin?.caller, options.trusted && await start.createTerminal(options));")],
      ],
    ],
    [
      "a call among the hook's arguments",
      "terminal/terminal-create-hook.js",
      [[CALL, CALL.replace("});", "}, run());")]],
    ],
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
    ["server/session.js", "spawnWorkspaceScript,", "spawnScript,"],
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
    writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
    const before = texts(other);
    const r = patch(other);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, new RegExp(`MISFIT ${file.replace(/[./]/g, "\\$&")}`));
    assert.deepEqual(texts(other), before);
  }
});

test("apply-patch: --backup keeps each file as it was, so copying them back undoes the patch", () => {
  const dir = server();
  const before = texts(dir);
  const backup = join(mkdtempSync(join(tmpdir(), "apply-patch-backup-")), "files");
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

test("apply-patch: a write that fails leaves the allocator unpatched, so the starter does not take a half-patched Paseo", () => {
  const dir = server();
  const before = readFileSync(join(dir, "dist", "server", PATCHED_FILES[0]!), "utf8");
  chmodSync(join(dir, "dist", "server", "utils", "worktree.js"), 0o444);
  const r = patch(dir);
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
  const holder = mkdtempSync(join(ROOT, "node_modules", ".apply-patch-test-"));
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

test("apply-patch: patched, worktree setup and teardown run no paseo.json command without a plugin's wrap, with one they do", async () => {
  const { runWorktreeSetupCommands, runWorktreeTeardownCommands } = await patchedModule("utils/worktree.js");
  const wt = mkdtempSync(join(tmpdir(), "apply-patch-worktree-"));
  dirs.push(wt);
  // Paseo reads the worktree's metadata from its git folder.
  assert.equal(spawnSync("git", ["init", "-q", wt]).status, 0);
  writeFileSync(
    join(wt, "paseo.json"),
    JSON.stringify({ worktree: { setup: ["touch ran-setup"], teardown: ["touch ran-teardown"] } }),
  );
  const prepare = (wrap?: string[]) => async (command: { env: Record<string, string> }) => ({
    env: command.env,
    ...(wrap ? { wrap } : {}),
  });
  const setup = (prepareCommand?: ReturnType<typeof prepare>) =>
    runWorktreeSetupCommands({ worktreePath: wt, runtimeEnv: {}, prepareCommand });
  const teardown = (prepareCommand?: ReturnType<typeof prepare>) =>
    runWorktreeTeardownCommands({
      worktreePath: wt,
      teardownCwd: wt,
      repoRootPath: wt,
      branchName: "b",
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
