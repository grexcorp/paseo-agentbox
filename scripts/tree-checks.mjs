// The tree checks: the test files that read the repo's folders, not one module, so a change anywhere can break them
// (the fixed waits, the test names in the docs, the import allowlist and every other check of that kind).
// `npm run test:touched` runs them beside the files a change touches. Found from the code, with no list to keep: a
// test file is one when it imports a function from a helper that lists folders (a module of test/ or scripts/ that
// calls `readdirSync` or the like, as test/sources.ts and test/client-program.ts do, or that imports a function of
// such a helper), or when it lists a folder itself whose path points into the repo: from the repo's place
// (`import.meta`, `__dirname`, a name imported from such a helper) or the working folder the tests run in
// (`process.cwd()`, a relative path), also through a path made from it, the variables of its file, or a parameter of
// a function of its file at the calls of it. A test listing only a temporary folder is none.
import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, posix, relative } from "node:path";
import ts from "typescript";

const DIR = "test";
/** The folders whose modules a test may import as a helper that lists folders. */
const HELPERS = [DIR, "scripts"];
const LISTS = new Set(["readdirSync", "readdir", "opendirSync", "opendir", "globSync", "glob"]);
/** The calls that make a path from their first argument. */
const PATHS = new Set(["join", "resolve", "normalize", "dirname", "fileURLToPath"]);
const SCRIPT = /\.[cm]?[jt]sx?$/;

/** Every node under `node`, itself included. */
function nodesIn(node) {
  const found = [];
  const visit = (n) => {
    found.push(n);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** The name a call calls: the identifier, or the member's name (`fs.readdirSync`, `process.cwd`). */
function calleeName(call) {
  const callee = call.expression;
  return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
}

/** The calls in `nodes` that list a folder: the first argument of each. */
function listedFolders(nodes) {
  return nodes.flatMap((node) =>
    ts.isCallExpression(node) && node.arguments.length > 0 && LISTS.has(calleeName(node)) ? [node.arguments[0]] : [],
  );
}

/** The module key of an import from `from` (a file of the repo): its path from the root without the extension. */
function moduleKey(from, specifier) {
  if (!specifier.startsWith(".")) return null;
  return posix.normalize(posix.join(posix.dirname(from), specifier)).replace(SCRIPT, "");
}

/** The names `file` imports, each with the module key it comes from (`*` for a namespace). */
function importsOf(file, nodes) {
  return nodes.flatMap((node) => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return [];
    const key = moduleKey(file, node.moduleSpecifier.text);
    const bindings = node.importClause?.namedBindings;
    if (key === null || bindings === undefined) return [];
    if (ts.isNamespaceImport(bindings)) return [{ key, name: "*", local: bindings.name.text }];
    return bindings.elements.map((element) => ({
      key,
      name: (element.propertyName ?? element.name).text,
      local: element.name.text,
    }));
  });
}

/** The functions a module exports by name (declarations, and consts set to a function). */
function exportedFunctions(nodes) {
  const exported = (node) => ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
  return new Set(
    nodes.flatMap((node) => {
      if (ts.isFunctionDeclaration(node) && node.name && exported(node)) return [node.name.text];
      if (!ts.isVariableStatement(node) || !exported(node)) return [];
      return node.declarationList.declarations
        .filter((d) => ts.isIdentifier(d.name) && d.initializer && ts.isFunctionLike(d.initializer))
        .map((d) => d.name.text);
    }),
  );
}

/** Whether `uses` (imports) take a function of a helper in `walkers`, or a whole one. */
function usesWalker(uses, walkers) {
  return uses.some(({ key, name }) => walkers.has(key) && (name === "*" || walkers.get(key).has(name)));
}

/** What a file declares, by name: each variable's values, each parameter's function and place, each name's calls. */
function declarations(nodes) {
  const values = new Map();
  const parameters = new Map();
  const calls = new Map();
  const add = (map, key, value) => map.set(key, [...(map.get(key) ?? []), value]);
  for (const node of nodes) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      add(values, node.name.text, node.initializer);
    if (ts.isCallExpression(node)) add(calls, calleeName(node), node);
    const fn =
      ts.isFunctionDeclaration(node) && node.name
        ? { name: node.name.text, node }
        : ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer &&
            ts.isFunctionLike(node.initializer)
          ? { name: node.name.text, node: node.initializer }
          : null;
    fn?.node.parameters.forEach((parameter, index) => {
      if (ts.isIdentifier(parameter.name)) add(parameters, parameter.name.text, { fn: fn.name, index });
    });
  }
  return { values, parameters, calls };
}

/** Whether the path `expression` points into the repo (the file's comment says how), by what its file `declared`. */
function inTheRepo(expression, declared, repoNames, seen = new Set()) {
  const next = (e) => inTheRepo(e, declared, repoNames, seen);
  let e = expression;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertionExpression(e)
  )
    e = e.expression;
  if (ts.isMetaProperty(e) || (ts.isPropertyAccessExpression(e) && ts.isMetaProperty(e.expression))) return true;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text !== "" && !isAbsolute(e.text);
  if (ts.isTemplateExpression(e))
    return e.head.text === "" ? next(e.templateSpans[0].expression) : !isAbsolute(e.head.text);
  if (ts.isCallExpression(e)) {
    const name = calleeName(e);
    return name === "cwd" || (PATHS.has(name) && e.arguments.length > 0 && next(e.arguments[0]));
  }
  if (ts.isNewExpression(e)) return (e.arguments ?? []).some(next);
  if (!ts.isIdentifier(e)) return false;
  if (e.text === "__dirname" || repoNames.has(e.text)) return true;
  if (seen.has(e.text)) return false;
  seen.add(e.text);
  if ((declared.values.get(e.text) ?? []).some(next)) return true;
  return (declared.parameters.get(e.text) ?? []).some(({ fn, index }) =>
    (declared.calls.get(fn) ?? []).some((call) => index < call.arguments.length && next(call.arguments[index])),
  );
}

/** Whether the test file `file` (with `nodes`) is a tree check, given the helpers that list folders (`walkers`). */
function readsTheRepo(file, nodes, walkers) {
  const imports = importsOf(file, nodes);
  if (usesWalker(imports, walkers)) return true;
  const declared = declarations(nodes);
  const repoNames = new Set(imports.filter(({ key }) => walkers.has(key)).map(({ local }) => local));
  return listedFolders(nodes).some((folder) => inTheRepo(folder, declared, repoNames));
}

/** The helpers among `modules` that list folders, by module key, each with the functions it exports. */
function walkersAmong(modules) {
  const walkers = new Map();
  for (let grown = true; grown;) {
    grown = false;
    for (const { path, nodes } of modules) {
      const key = path.replace(SCRIPT, "");
      if (walkers.has(key) || (listedFolders(nodes).length === 0 && !usesWalker(importsOf(path, nodes), walkers)))
        continue;
      walkers.set(key, exportedFunctions(nodes));
      grown = true;
    }
  }
  return walkers;
}

/** The tree checks among the test files of `root`'s test/ folder, as paths from `root`, sorted. */
export function treeChecks(root = process.cwd()) {
  const parsed = HELPERS.flatMap((dir) => readdirSync(join(root, dir), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && SCRIPT.test(entry.name))
    .map((entry) => {
      const path = relative(root, join(entry.parentPath, entry.name)).split("\\").join("/");
      const source = ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), ts.ScriptTarget.Latest, true);
      return { path, nodes: nodesIn(source) };
    })
    .filter(({ path }) => !path.startsWith(`${DIR}/fixtures/`));
  const isTest = ({ path }) => posix.dirname(path) === DIR && path.endsWith(".test.ts");
  const walkers = walkersAmong(parsed.filter((file) => !isTest(file)));
  return parsed
    .filter(isTest)
    .filter(({ path, nodes }) => readsTheRepo(path, nodes, walkers))
    .map(({ path }) => path)
    .sort();
}
