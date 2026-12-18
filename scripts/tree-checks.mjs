// The tree checks: the test files that read the repo's folders, not one module, so a change anywhere can break them
// (the fixed waits, the test names in the docs, the import allowlist and every other check of that kind).
// `npm run test:touched` runs them beside the files a change touches. Found from the code, with no list to keep: a
// test file is one when it imports a function from a helper of test/ that lists folders (calls `readdirSync`, as
// test/sources.ts and test/client-program.ts do), or when it lists a folder itself whose path comes from the repo's
// place (`import.meta.dirname`, `import.meta.url`, `__dirname`, or a name imported from such a helper, also through
// the variables of its own file). A test listing only a temporary folder is none.
import { readdirSync, readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import ts from "typescript";

const DIR = "test";
const LISTS = new Set(["readdirSync", "readdir", "opendirSync", "opendir", "globSync", "glob"]);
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

/** The calls in `nodes` that list a folder: the first argument of each. */
function listedFolders(nodes) {
  return nodes.flatMap((node) => {
    if (!ts.isCallExpression(node) || node.arguments.length === 0) return [];
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    return LISTS.has(name) ? [node.arguments[0]] : [];
  });
}

/** The module key of an import from `from` (a file of test/, relative to it): its path without the extension. */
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

/** The functions a helper exports by name (declarations, and consts set to a function). */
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

/** Whether `expression` comes from the repo's place, through the variables of its file (`declared`, by name). */
function fromTheRepo(expression, declared, repoNames, seen = new Set()) {
  return nodesIn(expression).some((node) => {
    if (ts.isMetaProperty(node) || (ts.isIdentifier(node) && node.text === "__dirname")) return true;
    if (!ts.isIdentifier(node) || seen.has(node.text)) return false;
    if (repoNames.has(node.text)) return true;
    seen.add(node.text);
    return (declared.get(node.text) ?? []).some((value) => fromTheRepo(value, declared, repoNames, seen));
  });
}

/** Whether the test file `file` (with `nodes`) is a tree check, given the helpers that list folders (`walkers`). */
function readsTheRepo(file, nodes, walkers) {
  const imports = importsOf(file, nodes).filter(({ key }) => walkers.has(key));
  if (imports.some(({ key, name }) => name === "*" || walkers.get(key).has(name))) return true;
  const declared = new Map();
  for (const node of nodes)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      declared.set(node.name.text, [...(declared.get(node.name.text) ?? []), node.initializer]);
  const repoNames = new Set(imports.map(({ local }) => local));
  return listedFolders(nodes).some((folder) => fromTheRepo(folder, declared, repoNames));
}

/** The tree checks among the test files of `root`'s test/ folder, as paths from `root`, sorted. */
export function treeChecks(root = process.cwd()) {
  const parsed = readdirSync(join(root, DIR), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SCRIPT.test(entry.name))
    .map((entry) => {
      const path = relative(root, join(entry.parentPath, entry.name)).split("\\").join("/");
      const source = ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), ts.ScriptTarget.Latest, true);
      return { path, nodes: nodesIn(source) };
    })
    .filter(({ path }) => !path.startsWith(`${DIR}/fixtures/`));
  const walkers = new Map(
    parsed
      .filter(({ path, nodes }) => !path.endsWith(".test.ts") && listedFolders(nodes).length > 0)
      .map(({ path, nodes }) => [path.replace(SCRIPT, ""), exportedFunctions(nodes)]),
  );
  return parsed
    .filter(({ path }) => posix.dirname(path) === DIR && path.endsWith(".test.ts"))
    .filter(({ path, nodes }) => readsTheRepo(path, nodes, walkers))
    .map(({ path }) => path)
    .sort();
}
