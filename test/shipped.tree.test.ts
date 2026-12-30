// The tree checks over the plugin's shipped code (`shippedSources`) and the daemon's (`sourcesIn`): the log sink (LG3),
// the one spawn and the allowed imports, box mode's updater, Podman's and paseo's runners (B13, PC7), the fixed
// reasons, the registrations with Paseo (RB4). Each reads every file of a folder, so `npm run test:touched` runs this
// file beside every change (CONTRIBUTING.md, "Where tests live").
import { test } from "node:test";
import assert from "node:assert/strict";
import { builtinModules, isBuiltin } from "node:module";
import { join, relative } from "node:path";
import ts from "typescript";
import { BOX_JOB_FAILURES, STOPPED_WITH_PLUGIN } from "../shared/box-actions";
import { programOf } from "./program-of";
import { initializers, nodesIn, objectOf, parseSource, printed, propertyName } from "./source-code";
import { ROOT, shippedSources, sourcesIn } from "./sources";

/** Whether `node` lies inside the function declaration `name` of its file. */
function insideFunction(node: ts.Node, name: string): boolean {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name?.text === name) return true;
  }
  return false;
}

/** Modules that hand out the console or the process's output. */
const OUTPUT_MODULES = new Set(["console", "node:console", "process", "node:process"]);
/** Calls that write to a file descriptor given as their first argument. */
const FD_WRITES = new Set([
  "write",
  "writeSync",
  "writev",
  "writevSync",
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
]);
/** Members of `process` that do not write to its output; every other one (`stderr`, `emitWarning`, `_rawDebug`) may. */
const PROCESS_SILENT = new Set([
  "env",
  "kill",
  "getuid",
  "getgid",
  "getgroups",
  "pid",
  "platform",
  "arch",
  "cwd",
  "argv",
  "execPath",
  "versions",
  "hrtime",
  "uptime",
]);
/** Paths that lead to the process's output. */
const OUTPUT_PATH = /^\/dev\/(stdout|stderr|tty)$|^\/(proc\/self|dev)\/fd\/[12]$/;

/** Whether `node` is the number 1 or 2: the file descriptor of the process's output. */
function isOutputFd(node: ts.Node): boolean {
  return ts.isNumericLiteral(node) && ["1", "2"].includes(node.text);
}

/**
 * Whether `node` in server/plugin.ts reads the writer handed in (`deps.log`, `deps["log"]`, or `log`
 * taken out of `deps`) other than as the argument of `logSink`, the only way it may reach the log.
 */
function readsWriterPastSink(node: ts.Node): boolean {
  const isDeps = (e: ts.Node) => ts.isIdentifier(e) && e.text === "deps";
  const read =
    (ts.isPropertyAccessExpression(node) && isDeps(node.expression) && node.name.text === "log") ||
    (ts.isElementAccessExpression(node) &&
      isDeps(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "log");
  if (read) {
    const p = node.parent;
    return !(
      ts.isCallExpression(p) &&
      ts.isIdentifier(p.expression) &&
      p.expression.text === "logSink" &&
      p.arguments.length === 1 &&
      p.arguments[0] === node
    );
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const declaration = node.parent.parent;
    const key = node.propertyName ?? node.name;
    return (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined &&
      isDeps(declaration.initializer) &&
      ts.isIdentifier(key) &&
      key.text === "log"
    );
  }
  return false;
}

/** Whether `node` only names a member of an object literal, a type or a class, and so refers to nothing. */
function isMemberName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    (ts.isPropertyAssignment(p) ||
      ts.isPropertySignature(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isMethodSignature(p)) &&
    p.name === node
  );
}

/** Whether `node` is the global object, through which the console and the process can be reached by name. */
function isGlobalObject(node: ts.Node): boolean {
  return ts.isIdentifier(node) && ["globalThis", "global"].includes(node.text);
}

/** What in `node` reaches the console or the process's output, if anything. */
function reachesOutput(file: string, node: ts.Node): boolean {
  if (ts.isIdentifier(node) && node.text === "console")
    return !(file === "server/plugin.ts" && insideFunction(node, "logSink"));
  if (ts.isIdentifier(node) && node.text === "process" && !isMemberName(node)) {
    let ref: ts.Node = node;
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
      if (!isGlobalObject(node.parent.expression)) return false;
      ref = node.parent;
    }
    // Only a member that does not write may be read: `process.env`, `process.kill`.
    return !(
      ts.isPropertyAccessExpression(ref.parent) &&
      ref.parent.expression === ref &&
      PROCESS_SILENT.has(ref.parent.name.text)
    );
  }
  if (ts.isElementAccessExpression(node) && isGlobalObject(node.expression)) return true;
  if (file === "server/plugin.ts" && readsWriterPastSink(node)) return true;
  if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "fd")
    return isOutputFd(node.initializer);
  if (ts.isStringLiteralLike(node)) {
    const p = node.parent;
    const asModule =
      ts.isImportDeclaration(p) ||
      ts.isExportDeclaration(p) ||
      ts.isExternalModuleReference(p) ||
      ts.isCallExpression(p);
    return (asModule && OUTPUT_MODULES.has(node.text)) || OUTPUT_PATH.test(node.text);
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    const fd = node.arguments[0];
    return FD_WRITES.has(name) && fd !== undefined && ts.isNumericLiteral(fd) && ["1", "2"].includes(fd.text);
  }
  return false;
}

/**
 * The Node built-ins the shipped code may import, by either of their names (with or without `node:`): those it
 * uses. Any other is a finding, in any import form: so also `cluster` and `worker_threads`, whose workers and threads
 * write to the daemon's output by default, `util`, whose `debuglog` writes to its error output, `vm`, which runs code
 * made from a text, and `module`, which makes a `require`. `child_process` is allowed only in `CHILD_RUN`.
 */
const SHIPPED_BUILTINS = new Set([
  "crypto",
  "dns/promises",
  "fs",
  "fs/promises",
  "http",
  "https",
  "net",
  "os",
  "path",
  "zlib",
]);
/**
 * The packages (a module name that is neither the plugin's own, `./` or `../`, nor a built-in) the shipped code may
 * import values from, by their exact name: those it uses. Any other only by `import type` or `export type`: so not
 * Paseo's server SDK (`@getpaseo/plugin/server` and the entries under it), whose `spawnProcess`, `execCommand` and
 * `runAcpProvider` start a program with Node's defaults, so with the daemon's output and its whole environment.
 */
const SHIPPED_PACKAGES = new Set([
  "@getpaseo/plugin",
  "@getpaseo/plugin/client",
  "@getpaseo/plugin/client/ui",
  "@tanstack/react-query",
  "react",
  "react-native",
  "zod",
]);
/** The one module that starts a program: the only one that imports `child_process`, as a named `spawn` and nothing else. */
const CHILD_RUN = "server/child-run.ts";
/** The only modules that use `CHILD_RUN`: the box runner (B13) and the runner of Paseo's CLI (PC7). */
const CHILD_RUN_USERS = new Set(["server/box-command.ts", "server/paseo-cli.ts"]);
/**
 * The one shipped file that may import `child_process` besides `CHILD_RUN`: box mode's updater, which runs never in the
 * daemon but as the host user's own program (a systemd user unit), and must start npm. The daemon's code never loads
 * it ("source check: no file of the daemon's code loads box mode's updater or its copy of the terminal worker").
 */
const HOST_UPDATER = "box-mode/paseo-updater.mjs";
/**
 * The one shipped file that may import `module`: box mode's preload, which Node loads before Paseo's program in every
 * process of the daemon in box mode (box-mode/paseo-daemon-ns.sh, its NODE_OPTIONS), never as the plugin's code. It
 * builds Node's module search again without HOME and NODE_PATH (`_initPaths`, which only `module` offers; BM37).
 */
const NODE_PATHS_PRELOAD = "box-mode/node-paths.cjs";
/**
 * The one shipped file that may import `module` and `url` and load a module by a name made at run time: box mode's copy
 * of Paseo's terminal worker, which box mode's starter (paseo-daemon-ns.sh) and its updater run as the host user, never
 * in the daemon. It loads Paseo's own copy function from the install they checked, by its path (B140).
 */
const WORKER_COPY = "box-mode/worker-copy.mjs";
/** A module name that leads to `HOST_UPDATER` or `WORKER_COPY`, which run as the host user, never in the daemon. */
const HOST_UPDATER_MODULE = /(^|\/)(paseo-updater|worker-copy)(\.[cm]?[jt]sx?)?$/;
/** A module name that leads to `CHILD_RUN`. */
const CHILD_RUN_MODULE = /(^|\/)child-run(\.[cm]?[jt]sx?)?$/;
/** Names that run code made from a text (`eval`, `Function`) or load a built-in past the allowlist (`getBuiltinModule`). */
const DYNAMIC_CODE = new Set(["eval", "Function", "getBuiltinModule"]);
/** What a child may get for a stream: nothing, or a pipe its run reads. Never the daemon's output. */
const CHILD_STDIO = new Set(["ignore", "pipe"]);

/** Whether `node`, a stream in a child's `stdio` array, is `"ignore"` or `"pipe"`, or a choice between such. */
function isChildStdio(node: ts.Expression): boolean {
  if (ts.isStringLiteralLike(node)) return CHILD_STDIO.has(node.text);
  if (ts.isParenthesizedExpression(node)) return isChildStdio(node.expression);
  if (ts.isConditionalExpression(node)) return isChildStdio(node.whenTrue) && isChildStdio(node.whenFalse);
  return false;
}

/** Whether `node` is a call that loads a module: `require(…)` or `import(…)`. */
function isModuleLoad(node: ts.CallExpression): boolean {
  return (
    node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require")
  );
}

/** Whether `node`, a string, names the module of an import, an export, an `import x = require`, a `require` or an `import()`. */
function isModuleName(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if ((ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === node) return true;
  if (ts.isExternalModuleReference(p)) return true;
  return ts.isCallExpression(p) && p.arguments[0] === node && isModuleLoad(p);
}

/** Whether `node`, the module name of an import of `child_process`, imports a named `spawn` and nothing else (no type either). */
function importsOnlySpawn(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if (!ts.isImportDeclaration(p)) return false;
  const clause = p.importClause;
  if (
    clause === undefined ||
    clause.isTypeOnly ||
    clause.name !== undefined ||
    clause.namedBindings === undefined ||
    !ts.isNamedImports(clause.namedBindings)
  )
    return false;
  const [only, ...more] = clause.namedBindings.elements;
  return (
    only !== undefined &&
    more.length === 0 &&
    !only.isTypeOnly &&
    only.propertyName === undefined &&
    only.name.text === "spawn"
  );
}

/**
 * Whether `options`, the third argument of a `spawn`, is an object literal of plain named properties (no spread, no
 * name computed at run time, no getter) with one `env`, a call of `childEnv`, and one `stdio`, an array literal of
 * `"ignore"` and `"pipe"`.
 */
function isChildOptions(options: ts.Expression | undefined): boolean {
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return false;
  const named = options.properties.filter((p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p));
  if (named.length !== options.properties.length || named.some((p) => propertyName(p.name) === null)) return false;
  const value = (name: string) => {
    const found = named.filter((p) => propertyName(p.name) === name);
    return found.length === 1 && ts.isPropertyAssignment(found[0]!) ? found[0].initializer : undefined;
  };
  const env = value("env");
  const stdio = value("stdio");
  return (
    env !== undefined &&
    ts.isCallExpression(env) &&
    ts.isIdentifier(env.expression) &&
    env.expression.text === "childEnv" &&
    stdio !== undefined &&
    ts.isArrayLiteralExpression(stdio) &&
    stdio.elements.every(isChildStdio)
  );
}

/** Whether `node`, a module name, is that of an `import type` or an `export type`, which loads nothing. */
function importsTypesOnly(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if (ts.isImportDeclaration(p)) return p.importClause?.isTypeOnly === true;
  if (ts.isExportDeclaration(p)) return p.isTypeOnly;
  return false;
}

/**
 * Whether `node`, the module name of an import of `CHILD_RUN` in one of `CHILD_RUN_USERS`, imports by name only (no
 * namespace, no default, no re-export, no `require` or `import()`, each of which hands the whole module on), and
 * `runInGroup` under its own name.
 */
function importsChildRunByName(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if (!ts.isImportDeclaration(p)) return false;
  const clause = p.importClause;
  if (
    clause === undefined ||
    clause.name !== undefined ||
    clause.namedBindings === undefined ||
    !ts.isNamedImports(clause.namedBindings)
  )
    return false;
  return clause.namedBindings.elements.every(
    (e) => e.propertyName === undefined || e.propertyName.text !== "runInGroup",
  );
}

/** Whether `node` is a name in an import from or an export from `CHILD_RUN`: judged at the module's name. */
function isChildRunImportName(node: ts.Identifier): boolean {
  const p = node.parent;
  const from = ts.isImportSpecifier(p)
    ? p.parent.parent.parent.moduleSpecifier
    : ts.isExportSpecifier(p)
      ? p.parent.parent.moduleSpecifier
      : undefined;
  return from !== undefined && ts.isStringLiteral(from) && CHILD_RUN_MODULE.test(from.text);
}

/**
 * Whether `node`, a `runInGroup` outside `CHILD_RUN`, breaks the rule: anywhere but in one of `CHILD_RUN_USERS`, and
 * there anything but a direct call (so no re-export, no other name, no value handed on); its name in an import or
 * export from `CHILD_RUN` is judged at the module's name, and a member of an object, a type or a class named so is
 * none of it.
 */
function runInGroupBreaks(file: string, node: ts.Identifier): boolean {
  if (isMemberName(node) || isChildRunImportName(node)) return false;
  const p = node.parent;
  return !(CHILD_RUN_USERS.has(file) && ts.isCallExpression(p) && p.expression === node);
}

/** Whether `node` is a name in an import or in an export from a module: judged at the module's name. */
function isImportedName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    ts.isImportSpecifier(p) ||
    ts.isImportClause(p) ||
    ts.isNamespaceImport(p) ||
    (ts.isExportSpecifier(p) && p.parent.parent.moduleSpecifier !== undefined)
  );
}

/** Whether `node` names code made from a text, or a built-in loaded past the allowlist (`DYNAMIC_CODE`), as a value. */
function isDynamicCode(node: ts.Identifier): boolean {
  if (!DYNAMIC_CODE.has(node.text) || isMemberName(node)) return false;
  const p = node.parent;
  if (ts.isTypeReferenceNode(p) || ts.isExpressionWithTypeArguments(p)) return false;
  // A member of something else named so is none of these; `getBuiltinModule` is one on any object.
  if (ts.isPropertyAccessExpression(p) && p.name === node)
    return node.text === "getBuiltinModule" || isGlobalObject(p.expression);
  return true;
}

/**
 * What in `code`, a file the plugin ships, breaks the rule of the shipped code: a Node built-in imported other than
 * from `SHIPPED_BUILTINS` (so `child_process` anywhere but in `CHILD_RUN`, and there other than as a named `spawn`, and
 * `module` anywhere but in `NODE_PATHS_PRELOAD` and `WORKER_COPY`, `url` anywhere but in `WORKER_COPY`),
 * a package imported for more than its types other than from `SHIPPED_PACKAGES`, a module loaded by a name made at
 * run time (but in `WORKER_COPY`), `CHILD_RUN` used outside `CHILD_RUN_USERS` (by its module's name or by `runInGroup`) or in them other
 * than by named imports (`importsChildRunByName`) and direct calls of `runInGroup` (`runInGroupBreaks`), in
 * `CHILD_RUN` a `spawn` other than one called directly with the options `isChildOptions` takes, or a second one, and
 * code made from a text (`isDynamicCode`). An allowlist, so no starter of children is within reach outside
 * `CHILD_RUN`: Node's defaults (`fork` without `silent`, `execSync` without `stdio`) hand a child the daemon's error
 * output, and its `env` the daemon's NODE_V8_COVERAGE.
 */
function shippedCodeBreaks(file: string, code: string): string[] {
  const source = parseSource(file, code);
  let spawns = 0;
  const breaks = (node: ts.Node): boolean => {
    if (ts.isStringLiteralLike(node) && isModuleName(node)) {
      if (CHILD_RUN_MODULE.test(node.text)) return !CHILD_RUN_USERS.has(file) || !importsChildRunByName(node);
      if (node.text.startsWith("./") || node.text.startsWith("../")) return false;
      if (!isBuiltin(node.text)) return !SHIPPED_PACKAGES.has(node.text) && !importsTypesOnly(node);
      const name = node.text.replace(/^node:/, "");
      if (name === "child_process") return (file !== CHILD_RUN && file !== HOST_UPDATER) || !importsOnlySpawn(node);
      if (name === "module") return file !== NODE_PATHS_PRELOAD && file !== WORKER_COPY;
      if (name === "url") return file !== WORKER_COPY;
      return !SHIPPED_BUILTINS.has(name);
    }
    if (ts.isCallExpression(node) && isModuleLoad(node))
      return file !== WORKER_COPY && !(node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!));
    if (!ts.isIdentifier(node)) return false;
    if (isDynamicCode(node)) return true;
    if (node.text === "runInGroup") return file !== CHILD_RUN && runInGroupBreaks(file, node);
    if (file !== CHILD_RUN || node.text !== "spawn" || isMemberName(node) || isImportedName(node)) return false;
    const p = node.parent;
    // A member named spawn is none of the module's; a name declared by its use, or a type, starts nothing.
    const declares =
      (ts.isBindingElement(p) || ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p)) &&
      p.name === node;
    if ((ts.isPropertyAccessExpression(p) && p.name === node) || declares || ts.isTypeQueryNode(p)) return false;
    if (ts.isCallExpression(p) && p.expression === node && isChildOptions(p.arguments[2])) return ++spawns > 1;
    return true;
  };
  return nodesIn(source)
    .filter(breaks)
    .map((node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`);
}

/**
 * What breaks the log rule in `code` (a file of the daemon's code): a way to the console or the process's
 * output anywhere but in the sink `logSink` of server/plugin.ts (by name, through the global object, an
 * import of `console` or `process`, a member of `process` not in `PROCESS_SILENT`, a write to file
 * descriptor 1 or 2 or a path to them or a stream opened on them by its `fd`, and in server/plugin.ts a read of
 * the writer handed in, `deps.log`, other than as `logSink`'s argument; a child: `shippedCodeBreaks`). What a log
 * line holds is the type's to hold: the sink and every `log` take only a `LogText` (server/log-text.ts).
 */
function logRuleBreaks(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const found: string[] = [];
  for (const node of nodesIn(source)) {
    const at = () => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`;
    if (reachesOutput(file, node)) found.push(at());
  }
  return found;
}

test("source check: in the daemon's code only the log sink reaches the console or process output", () => {
  const daemon = shippedSources().filter(
    ([file]) => file.startsWith("server/") || file.startsWith("shared/") || file === "index.server.ts",
  );
  assert.ok(daemon.some(([file]) => file === "index.server.ts"));
  assert.deepEqual(
    daemon.flatMap(([file, code]) => logRuleBreaks(file, code)),
    [],
  );
});

test("source check: the shipped code imports only the allowed built-ins and packages, starts a program only by the one spawn in server/child-run.ts, and runs no code made from a text", () => {
  const shipped = shippedSources();
  assert.ok(
    shipped.some(([file]) => file === "index.server.ts") && shipped.some(([file]) => file === "index.client.tsx"),
  );
  assert.deepEqual(
    shipped.flatMap(([file, code]) => shippedCodeBreaks(file, code)),
    [],
  );
  // The one spawn is there: a run starts nowhere else.
  const [, childRun] = shipped.find(([file]) => file === CHILD_RUN)!;
  const spawns = nodesIn(parseSource(CHILD_RUN, childRun)).filter(
    (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "spawn",
  );
  assert.equal(spawns.length, 1);
});

test("source check: no file of the daemon's code loads box mode's updater or its copy of the terminal worker", () => {
  const daemon = shippedSources().filter(
    ([file]) => file.startsWith("server/") || file.startsWith("shared/") || file === "index.server.ts",
  );
  assert.ok(daemon.some(([file]) => file === "index.server.ts"));
  const loads = daemon.flatMap(([file, code]) => {
    const source = parseSource(file, code);
    return (
      nodesIn(source)
        // A module loaded by a name made at run time is refused by the check of the shipped code already.
        .filter((node) => ts.isStringLiteralLike(node) && isModuleName(node) && HOST_UPDATER_MODULE.test(node.text))
        .map((node) => `${file}: ${node.getText()}`)
    );
  });
  assert.deepEqual(loads, []);
  // The check finds each way to load it.
  const found = (code: string) =>
    nodesIn(parseSource("server/x.ts", code)).filter(
      (node) => ts.isStringLiteralLike(node) && isModuleName(node) && HOST_UPDATER_MODULE.test(node.text),
    ).length;
  assert.equal(found('import { createUpdater } from "../box-mode/paseo-updater.mjs";'), 1);
  assert.equal(found('export * from "../box-mode/paseo-updater";'), 1);
  assert.equal(found('const u = await import("../box-mode/paseo-updater.mjs");'), 1);
  assert.equal(found('const u = require("../box-mode/paseo-updater.mjs");'), 1);
  assert.equal(found('await import("../box-mode/worker-copy.mjs");'), 1);
  assert.equal(found('import { x } from "./paseo-updater-text";'), 0);
});

test("source check of the log lines: it finds each way to the console or process output", () => {
  const breaks = (code: string, file = "server/x.ts") => logRuleBreaks(file, code).length;
  // The console, by any way to it.
  assert.equal(breaks('console.error("a");'), 1);
  assert.equal(breaks("const { log: say } = console;"), 1);
  assert.equal(breaks("globalThis.console.log(m);"), 1);
  assert.equal(breaks('globalThis["console"].log(m);'), 1);
  assert.equal(breaks('import { log as say } from "node:console";'), 1);
  assert.equal(breaks('const c = require("console");'), 1);
  assert.equal(breaks('console.log("a");', "shared/x.ts"), 1);
  assert.equal(breaks('console.log("a");', "index.server.ts"), 1);
  assert.equal(breaks("function logSink() { return console.log; }"), 1);
  assert.equal(breaks("function logSink() { return (m) => console.log(`[agentbox] ${m}`); }", "server/plugin.ts"), 0);
  assert.equal(breaks("function other() { console.log(m); }", "server/plugin.ts"), 1);
  // The process's output, by any way to it; only its members on the list of those that do not write stay open.
  assert.equal(breaks('process.stderr.write("a");'), 1);
  assert.equal(breaks('process["stdout"].write("a");'), 1);
  assert.equal(breaks("const { stdout } = process;"), 1);
  assert.equal(breaks("const p = process; p.stdout.write(m);"), 1);
  assert.equal(breaks("globalThis.process.stdout.write(m);"), 1);
  assert.equal(breaks('import { stderr } from "node:process";'), 1);
  assert.equal(breaks('import * as proc from "process";'), 1);
  assert.equal(breaks("writeSync(2, m);"), 1);
  assert.equal(breaks("fs.writeSync(1, m);"), 1);
  assert.equal(breaks('createWriteStream("/dev/stderr");'), 1);
  assert.equal(breaks("process.emitWarning(m);"), 1);
  assert.equal(breaks("process._rawDebug(m);"), 1);
  assert.equal(breaks('process.emit("warning", m);'), 1);
  assert.equal(breaks("process.kill(-pid); const env = process.env; const uid = process.getuid?.();"), 0);
  assert.equal(breaks("child.stdout.on(m); const o = { process: 1 }; interface I { process: number }"), 0);
  // A stream opened on the daemon's output by its file descriptor. A child: the next test.
  assert.equal(breaks("createWriteStream(null, { fd: 2 });"), 1);
  assert.equal(breaks("createWriteStream(null, { fd: 1 });"), 1);
  assert.equal(breaks("createWriteStream(null, { fd: handle });"), 0);
  assert.equal(breaks('createWriteStream("/dev/fd/1");'), 1);
  assert.equal(breaks('appendFileSync("/dev/fd/2", m);'), 1);
  // The writer handed in reaches the log only through the sink.
  assert.equal(breaks("const log = logSink(deps.log);", "server/plugin.ts"), 0);
  assert.equal(breaks('deps.log?.("a");', "server/plugin.ts"), 1);
  assert.equal(breaks("const write = deps.log;", "server/plugin.ts"), 1);
  assert.equal(breaks('deps["log"]("a");', "server/plugin.ts"), 1);
  assert.equal(breaks("const { log: write } = deps;", "server/plugin.ts"), 1);
  assert.equal(breaks("const log = logSink(other(deps.log));", "server/plugin.ts"), 1);
});

/** Every file kind the plugin ships, and the modules that start or use child processes. */
const SHIPPED_FILES = [
  "server/x.ts",
  "server/switchboard/x.ts",
  "shared/x.ts",
  "client/x.tsx",
  "index.server.ts",
  "index.client.tsx",
  "server/box-command.ts",
  "server/paseo-cli.ts",
  "server/child-run.ts",
];

test("source check of the shipped code: a Node built-in only from the allowlist, child_process only in server/child-run.ts as a named spawn", () => {
  const breaks = (code: string, file = "server/x.ts") => shippedCodeBreaks(file, code).length;
  // The built-ins the plugin uses, by either name and any form, in any file.
  const allowed = ["crypto", "dns/promises", "fs", "fs/promises", "http", "https", "net", "os", "path", "zlib"];
  for (const file of SHIPPED_FILES) {
    assert.equal(
      breaks(
        'import { join } from "node:path"; import { readFile } from "node:fs/promises"; import { readFileSync } from "fs";',
        file,
      ),
      0,
      file,
    );
    assert.equal(
      breaks(
        'import { createHash } from "crypto"; import * as os from "node:os"; import http from "node:http"; const p = await import("node:path");',
        file,
      ),
      0,
      file,
    );
    assert.equal(breaks('import { BlockList, isIP } from "node:net";', file), 0, file);
    // The connection test asks where the proxy's name leads (B296).
    assert.equal(breaks('import { lookup } from "node:dns/promises";', file), 0, file);
  }
  // Every other built-in Node has, by either name and any import form: so also cluster and worker_threads, whose
  // workers write to the daemon's output, util, whose debuglog writes to its error output, vm, wasi and module.
  const forms = (name: string) => [
    `import m from "${name}";`,
    `import * as m from "${name}";`,
    `import { x } from "${name}";`,
    `const m = require("${name}");`,
    `const m = await import("${name}");`,
    `export * from "${name}";`,
    `export { x } from "${name}";`,
    `import m = require("${name}");`,
  ];
  const others = builtinModules.filter(
    (name) => !allowed.includes(name.replace(/^node:/, "")) && name.replace(/^node:/, "") !== "child_process",
  );
  for (const name of [
    "cluster",
    "worker_threads",
    "util",
    "vm",
    "wasi",
    "module",
    "inspector",
    "node:test",
    "node:sqlite",
  ])
    assert.ok(builtinModules.includes(name), name);
  for (const name of others) {
    for (const spelled of name.startsWith("node:") ? [name] : [name, `node:${name}`]) {
      for (const form of forms(spelled)) assert.equal(breaks(form), 1, form);
    }
  }
  for (const name of ["cluster", "node:worker_threads", "node:util", "node:vm", "wasi"]) {
    for (const file of SHIPPED_FILES) assert.equal(breaks(`import m from "${name}";`, file), 1, `${name} in ${file}`);
  }
  // child_process, anywhere else, by any form.
  for (const file of SHIPPED_FILES.filter((f) => f !== "server/child-run.ts")) {
    for (const name of ["child_process", "node:child_process"]) {
      for (const form of [...forms(name), `import { spawn } from "${name}";`])
        assert.equal(breaks(form, file), 1, `${form} in ${file}`);
    }
  }
  // In server/child-run.ts, only a named spawn: Node's defaults (fork without silent, execSync without stdio) hand a
  // child the daemon's output, and the module hands out no process (no type of it either).
  const inChildRun = (code: string) => breaks(code, "server/child-run.ts");
  assert.equal(inChildRun('import { spawn } from "node:child_process";'), 0);
  assert.equal(inChildRun('import { spawn } from "child_process";'), 0);
  assert.equal(inChildRun('import { spawn, type ChildProcess } from "node:child_process";'), 1);
  assert.equal(inChildRun('import type { ChildProcess } from "node:child_process";'), 1);
  assert.equal(inChildRun('import { fork } from "node:child_process"; fork("m.js");'), 1);
  assert.equal(inChildRun('import { execSync } from "child_process"; execSync("ls");'), 1);
  assert.equal(inChildRun('import { execFile } from "node:child_process";'), 1);
  assert.equal(inChildRun('import { spawnSync } from "node:child_process";'), 1);
  assert.equal(inChildRun('import { spawn as run } from "node:child_process";'), 1);
  assert.equal(inChildRun('import cp from "node:child_process";'), 1);
  assert.equal(inChildRun('import * as cp from "node:child_process";'), 1);
  assert.equal(inChildRun('const cp = require("child_process");'), 1);
  assert.equal(inChildRun('const { spawn } = await import("node:child_process");'), 1);
  assert.equal(inChildRun('export * from "node:child_process";'), 1);
  assert.equal(inChildRun('export { spawn } from "node:child_process";'), 1);
});

test("source check of the shipped code: one spawn, in server/child-run.ts, with the env of childEnv and ignore or pipe; only the two runners use that module", () => {
  const breaks = (code: string, file = "server/child-run.ts") => shippedCodeBreaks(file, code).length;
  const allowed = 'import { spawn } from "node:child_process"; ';
  const env = "env: childEnv(daemonEnv, names)";
  // As it is: one spawn, its env made by childEnv, its stdio an array of "ignore" and "pipe", or a choice between the two.
  assert.equal(
    breaks(
      `${allowed}spawn(p, a, { cwd: "/", ${env}, detached: true, stdio: ["ignore", "pipe", s ? "pipe" : "ignore"] });`,
    ),
    0,
  );
  assert.equal(breaks(`${allowed}spawn(p, a, { "env": childEnv(e, n), "stdio": ["pipe", "pipe", "pipe"] });`), 0);
  // The env only as childEnv makes it: Node adds a variable of the daemon's to any other.
  const io = 'stdio: ["ignore", "pipe", "pipe"]';
  assert.equal(breaks(`${allowed}spawn(p, a, { ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: process.env, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: options.env, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: { PATH: p }, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: childEnv, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env: wrap(childEnv(e, n)), ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { env, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, env: process.env });`), 1);
  // Exactly one spawn.
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io} }); spawn(q, a, { ${env}, ${io} });`), 1);
  // The stdio a literal array of "ignore" and "pipe", in an options object of plain named properties.
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, "stdio": "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "inherit", "pipe"] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "pipe", 2] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: [0, 1, "pipe"] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "pipe", s ? "pipe" : "inherit"] });`), 1);
  assert.equal(breaks(`${allowed}const io = ["ignore", "pipe", "inherit"]; spawn(p, a, { ${env}, stdio: io });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, stdio: ["ignore", "pipe", ...rest] });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ...options, ${env}, ${io} });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, ...options });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, [key]: "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, ${io}, "stdio": "inherit" });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, options);`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a, { ${env}, detached: true });`), 1);
  assert.equal(breaks(`${allowed}spawn(p, a);`), 1);
  assert.equal(breaks(`${allowed}spawn(p, { ${env}, ${io} });`), 1);
  // A spawn handed on is a spawn called elsewhere, without the check.
  assert.equal(breaks(`${allowed}const run = spawn;`), 1);
  assert.equal(breaks(`${allowed}export { spawn };`), 1);
  assert.equal(breaks(`${allowed}spawn.call(null, p, a, { ${env}, stdio: "inherit" });`), 1);
  // Only the two runners use the module, and only they name its runInGroup.
  for (const file of ["server/box-command.ts", "server/paseo-cli.ts"]) {
    assert.equal(
      breaks('import { runInGroup, allowedVariables } from "./child-run"; runInGroup(spec);', file),
      0,
      file,
    );
  }
  for (const file of SHIPPED_FILES.filter(
    (f) => !["server/box-command.ts", "server/paseo-cli.ts", "server/child-run.ts"].includes(f),
  )) {
    assert.equal(breaks('import { runInGroup } from "./child-run";', file), 1, file);
    assert.equal(breaks('import { childEnv } from "../server/child-run.ts";', file), 1, file);
    assert.equal(breaks('const m = await import("./child-run");', file), 1, file);
    assert.equal(breaks('export { runInGroup as run } from "./child-run";', file), 1, file);
    assert.equal(breaks("runInGroup(spec);", file), 1, file);
    assert.equal(breaks('import * as c from "./child-run"; c.runInGroup(spec);', file), 2, file);
  }
});

test("source check of the shipped code: the two runners call runInGroup directly and hand it to no other module", () => {
  const named = 'import { runInGroup } from "./child-run"; ';
  for (const file of ["server/box-command.ts", "server/paseo-cli.ts"]) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    // As they do: the module by named imports, runInGroup under its own name, called directly.
    assert.equal(breaks(`${named}const run = runInGroup(spec);`), 0, file);
    assert.equal(
      breaks(
        'import { runInGroup, allowedVariables, type GroupRunEnd } from "../server/child-run.ts"; runInGroup(spec);',
      ),
      0,
      file,
    );
    // Handed on: re-exported, renamed, or a value under a name of its own.
    assert.equal(breaks('export { runInGroup } from "./child-run";'), 1, file);
    assert.equal(breaks('export { runInGroup as start } from "./child-run";'), 1, file);
    assert.equal(breaks('import { runInGroup as start } from "./child-run"; start(spec);'), 1, file);
    assert.equal(breaks(`${named}export { runInGroup };`), 1, file);
    assert.equal(breaks(`${named}export { runInGroup as start };`), 1, file);
    assert.equal(breaks(`${named}export const start = runInGroup;`), 1, file);
    assert.equal(breaks(`${named}export default runInGroup;`), 1, file);
    assert.equal(breaks(`${named}const start = runInGroup; start(spec);`), 1, file);
    assert.equal(breaks(`${named}const o = { runInGroup };`), 1, file);
    assert.equal(breaks(`${named}go(runInGroup);`), 1, file);
    assert.equal(breaks(`${named}runInGroup.call(null, spec);`), 1, file);
    // The module by named imports only: a namespace, a default, a run-time import or a re-export hands on all of it.
    assert.equal(breaks('import * as c from "./child-run"; export { c };'), 1, file);
    assert.equal(breaks('import * as c from "./child-run"; c.runInGroup(spec);'), 2, file);
    assert.equal(breaks('import c from "./child-run";'), 1, file);
    assert.equal(breaks('const c = await import("./child-run");'), 1, file);
    assert.equal(breaks('import c = require("./child-run");'), 1, file);
    assert.equal(breaks('export * from "./child-run";'), 1, file);
  }
  // Any other module, also through a runner.
  for (const file of SHIPPED_FILES.filter(
    (f) => !["server/box-command.ts", "server/paseo-cli.ts", "server/child-run.ts"].includes(f),
  )) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    assert.equal(breaks('import { runInGroup as start } from "./box-command"; start(spec);'), 1, file);
    assert.equal(breaks('import { runInGroup } from "./paseo-cli";'), 1, file);
    assert.equal(breaks('export { runInGroup } from "./box-command";'), 1, file);
    assert.equal(breaks('import runInGroup from "./paseo-cli";'), 1, file);
  }
});

test("source check of the shipped code: a package only from the allowlist, any other only for its types, so no starter of Paseo's server SDK", () => {
  for (const file of SHIPPED_FILES) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    // The packages the plugin uses, the plugin's own modules, and any module for its types alone.
    assert.equal(
      breaks(
        'import { defineRpc } from "@getpaseo/plugin"; import { usePaseo } from "@getpaseo/plugin/client"; import { Modal } from "@getpaseo/plugin/client/ui"; import { useQuery } from "@tanstack/react-query"; import { useState } from "react"; import { View } from "react-native"; import { z } from "zod";',
      ),
      0,
      file,
    );
    assert.equal(
      breaks(
        'import type { PluginServerContext } from "@getpaseo/plugin/server"; import type { UsageReport } from "@getpaseo/plugin/server/usage"; export type { X } from "@getpaseo/plugin/server";',
      ),
      0,
      file,
    );
    assert.equal(breaks('import { a } from "./a"; import { b } from "../shared/b"; export * from "./c";'), 0, file);
    // Paseo's server SDK starts programs with Node's defaults (spawnProcess, execCommand, runAcpProvider): none of its
    // values, in any form; and no package off the list.
    for (const form of [
      'import { spawnProcess, execCommand } from "@getpaseo/plugin/server";',
      'import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";',
      'import * as sdk from "@getpaseo/plugin/server";',
      'import { runAcpProvider } from "@getpaseo/plugin/server/acp";',
      'export { spawnProcess } from "@getpaseo/plugin/server";',
      'export * from "@getpaseo/plugin/server";',
      'const { execCommand } = await import("@getpaseo/plugin/server");',
      'const sdk = require("@getpaseo/plugin/server");',
      'import sdk = require("@getpaseo/plugin/server");',
      'import "@getpaseo/plugin/internal/windows-command";',
      'import { execa } from "execa";',
      'import spawn from "cross-spawn";',
      'import { z } from "zod/v4";',
    ]) {
      assert.equal(breaks(form), 1, `${form} in ${file}`);
    }
  }
});

test("source check of the shipped code: no dynamic code: eval, Function, process.getBuiltinModule, vm, a module loaded by a name made at run time", () => {
  for (const file of SHIPPED_FILES) {
    const breaks = (code: string) => shippedCodeBreaks(file, code).length;
    assert.equal(breaks("eval(code);"), 1, file);
    assert.equal(breaks("globalThis.eval(code);"), 1, file);
    assert.equal(breaks("const run = eval;"), 1, file);
    assert.equal(breaks("(0, eval)(code);"), 1, file);
    assert.equal(breaks('new Function("a", "return a");'), 1, file);
    assert.equal(breaks('Function("return 1")();'), 1, file);
    assert.equal(breaks("const F = Function;"), 1, file);
    assert.equal(breaks('new globalThis.Function("return 1");'), 1, file);
    assert.equal(breaks("process.getBuiltinModule(name);"), 1, file);
    assert.equal(breaks('globalThis.process.getBuiltinModule("fs");'), 1, file);
    assert.equal(breaks("const { getBuiltinModule } = process;"), 1, file);
    assert.equal(breaks('import vm from "node:vm"; vm.runInThisContext(code);'), 1, file);
    assert.equal(breaks("const m = await import(name);"), 1, file);
    assert.equal(breaks("const m = require(name);"), 1, file);
    assert.equal(breaks("const m = await import(`node:${name}`);"), 1, file);
    // The same names as members of something else, or as a type, are no code.
    assert.equal(
      breaks(
        "const o = { eval: true, Function: 1 }; interface I { eval: boolean; getBuiltinModule(): void } let f: Function; x.eval(); y.Function;",
      ),
      0,
      file,
    );
  }
});

test("PC7: one module starts paseo, names the program and makes its argv", () => {
  const files = shippedSources();
  const where = (pattern: RegExp) =>
    files
      .filter(([, text]) => pattern.test(text))
      .map(([file]) => file)
      .sort();
  // A runner per program: the box runner and this one, the only users of server/child-run.ts, where every
  // program starts (LG3's check of the shipped code above, the one home of that rule).
  assert.deepEqual(where(/\bPASEO_PROGRAM\b/), ["server/paseo-cli.ts"]);
  // The argv type is made only by the builders, with one cast.
  assert.deepEqual(where(/as (unknown as )?PaseoArgv/), ["server/paseo-cli.ts"]);
  const own = files.find(([file]) => file === "server/paseo-cli.ts")![1];
  assert.equal(own.match(/as unknown as PaseoArgv/g)?.length, 1);
  // One run, of the real runner or the one put in its place, on one spec: the program is the constant, the argv the
  // builder's, the environment only the allowed variables. Read as the compiler parses it.
  const code = parseSource("server/paseo-cli.ts", own);
  const runs = nodesIn(code).filter(
    (n): n is ts.CallExpression =>
      ts.isCallExpression(n) && /^(runInGroup|this\.options\.runner)$/.test(printed(n.expression)),
  );
  assert.deepEqual(runs.map(printed), ["this.options.runner(spec)", "runInGroup(spec)"]);
  const specs = initializers(code, "spec");
  assert.equal(specs.length, 1);
  const spec = objectOf(specs[0]);
  assert.deepEqual(
    [spec.get("program"), spec.get("argv"), spec.get("daemonEnv"), spec.get("allowedEnv")],
    ["PASEO_PROGRAM", "argv", "paseoCliEnv(this.options.env, this.options.profile)", "RUN_ENV"],
  );
});

test("B13: one module starts Podman for the box list and the actions, with Podman argvs made next to it", () => {
  const files = shippedSources();
  const where = (pattern: RegExp) =>
    files
      .filter(([, text]) => pattern.test(text))
      .map(([file]) => file)
      .sort();
  // Only this module and the runner of Paseo's CLI, which starts only `paseo` (PC7), use server/child-run.ts, where
  // every program starts: LG3's check of the shipped code above, the one home of that rule.
  // A Podman argv is made only next to Podman's translation; its type cannot be made elsewhere without a cast.
  assert.deepEqual(where(/as (unknown as )?PodmanArgv/), ["server/podman-boxes.ts"]);
  assert.deepEqual(where(/"ps",\s*"--all"/), ["server/podman-boxes.ts"]);
  // An action's plan is made only by the builder. The tab asks the builder too, only whether it accepts a request;
  // no client file touches an argv.
  assert.deepEqual(where(/\bboxActionPlan\(/), [
    "client/boxes-view.ts",
    "server/box-actions.ts",
    "shared/box-actions.ts",
  ]);
  assert.deepEqual(
    files
      .filter(([file, text]) => file.startsWith("client/") && /\.argv\b|PodmanArgv/.test(text))
      .map(([file]) => file),
    [],
  );
  // The list asks the runner with the fixed list argv.
  assert.deepEqual(where(/\.podman\(\s*PODMAN_LIST_ARGV/), ["server/box-source.ts"]);
  assert.deepEqual(where(/\bnew BoxCommand\(/), ["server/boxes.ts"]);
});

test("the fixed reasons also used as log text are each written once in the sources", () => {
  // The one such reason: a job the plugin's stop ended.
  assert.ok((BOX_JOB_FAILURES as readonly string[]).includes(STOPPED_WITH_PLUGIN));
  const uses = shippedSources().flatMap(([file, text]) =>
    (text.match(new RegExp(`["\`]${STOPPED_WITH_PLUGIN}`, "g")) ?? []).map(() => file),
  );
  assert.deepEqual(uses, ["shared/box-actions.ts"]);
});

/** The calls that register with Paseo for a request: they belong only on the `PluginHost` of server/stop.ts. */
const REGISTRATIONS = ["handle", "addHook"];
const STOP = join(ROOT, "server", "stop.ts");

/**
 * Every place in the server's code (index.server.ts, server/ and shared/, and `held` files) where a registration
 * of `REGISTRATIONS` is reached on anything but the `PluginHost` of server/stop.ts: as a property (`x.handle`,
 * `x["handle"]`) or by destructuring (`const { handle } = x`). server/stop.ts itself is the choke point.
 */
function registrationsOffHost(held: ReadonlyMap<string, string> = new Map()): string[] {
  const roots = [
    join(ROOT, "index.server.ts"),
    ...sourcesIn(["server", "shared"]).map(([path]) => join(ROOT, path)),
  ].filter((f) => /\.tsx?$/.test(f));
  const program = programOf([...roots, ...held.keys()], held);
  const checker = program.getTypeChecker();
  const ours = new Set([...roots, ...held.keys()]);
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!ours.has(file.fileName) || file.fileName === STOP) continue;
    for (const node of nodesIn(file)) {
      let name: string | undefined;
      let receiver: ts.Node | undefined;
      if (ts.isPropertyAccessExpression(node)) [name, receiver] = [node.name.text, node.expression];
      else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
        [name, receiver] = [node.argumentExpression.text, node.expression];
      else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        name = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
        receiver = node.parent;
      }
      if (name === undefined || receiver === undefined || !REGISTRATIONS.includes(name)) continue;
      const type = checker.getTypeAtLocation(receiver);
      const symbol = type.aliasSymbol ?? type.getSymbol();
      if (
        symbol?.name === "PluginHost" &&
        symbol.declarations?.some((d: ts.Declaration) => d.getSourceFile().fileName === STOP)
      )
        continue;
      const { line } = file.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${relative(ROOT, file.fileName)}:${line + 1}: ${name} on ${checker.typeToString(type)}`);
    }
  }
  return found;
}

test("RB4: RPCs and hooks are registered only on the PluginHost of server/stop.ts, where every one gets its budget", () => {
  assert.deepEqual(registrationsOffHost(), []);
});

test("RB4: the source check finds a registration on Paseo's own context, as a call, by key and by destructuring", () => {
  const file = join(ROOT, "server", "held-registration.ts");
  const held = new Map([
    [
      file,
      [
        'import type { PluginServerContext } from "@getpaseo/plugin/server";',
        'import type { PluginHost } from "./stop";',
        "export function register(server: PluginServerContext, host: PluginHost) {",
        '  server.addHook("agent.turn.after", async () => undefined);',
        '  const late = server["handle"];',
        "  const { addHook, handle: answer } = server;",
        '  host.addHook("agent.turn.after", async () => undefined);',
        "  const { handle } = host;",
        "  return [late, addHook, answer, handle];",
        "}",
      ].join("\n"),
    ],
  ]);
  assert.deepEqual(
    registrationsOffHost(held).map((line) => line.replace(/ on .*/, "")),
    [
      "server/held-registration.ts:4: addHook",
      "server/held-registration.ts:5: handle",
      "server/held-registration.ts:6: addHook",
      "server/held-registration.ts:6: handle",
    ],
  );
});
