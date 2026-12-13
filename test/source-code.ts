// What the source checks share: code read as the TypeScript compiler parses it, so a check reads
// syntax, not text, one file at a time and without types (CONTRIBUTING.md, "Known classes").
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { ROOT } from "./sources";

/** `source` of `file` as the compiler parses it (TSX for a `.tsx` file), with parents set. */
export function parseSource(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** Every node under `node`, itself included, in source order. */
export function nodesIn(node: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (n: ts.Node): void => {
    found.push(n);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** The functions that run (declarations, expressions, arrows, methods, accessors, constructors), not types of functions. */
export function isRunnableFunction(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

/** What a check counts as a write: methods of a document (`save`, `reset`, …) and functions by their exported name. */
export interface Writers {
  methods: readonly string[];
  functions: readonly string[];
}

/** One write a source makes, with the top-level declaration it lies in by name (null at the top level, or in one without a name). */
export interface Write {
  file: string;
  line: number;
  /** The name as it reads in the source, `(` added when it is called there; a method as `.save`. */
  write: string;
  inside: string | null;
  /** The node the write was found at, for a check's named exceptions. */
  node: ts.Node;
}

/**
 * Every write in `files` (path to code), read by the compiler:
 * - a method of `writers.methods` however it is reached: `.save`, `["save"]`, `const { save } = …`,
 *   `({ save: put }) => …`, called or not;
 * - a function of `writers.functions` used anywhere but where it is declared, imported or exported, also
 *   under another name: one an import gives it (`import { updateDocument as stamp }`), one an export gives
 *   it (`export { updateDocument as stamp }`, with or without `from`) and every import of that name in the
 *   files read, followed through any number of steps, and a property or destructured key of that name
 *   (`ns.updateDocument`, `const { updateDocument: f } = ns`).
 * Names are matched, not resolved: a name some file exports for a writer counts as a writer in every
 * file that imports it, whatever module it comes from, so the reader errs towards finding too much.
 * It does not see a method reached by a computed key (`doc[key]`) or a value handed on without its
 * name (`const f = doc.save` is found, the later `f()` is not; the first is enough to fail a check).
 */
export function writesIn(files: ReadonlyMap<string, string>, writers: Writers): Write[] {
  const sources = [...files].map(([file, code]) => parseSource(file, code));
  const importedAs = (source: ts.SourceFile, exported: ReadonlySet<string>): Set<string> => {
    const local = new Set(writers.functions);
    for (const node of nodesIn(source)) {
      if (ts.isImportSpecifier(node) && exported.has((node.propertyName ?? node.name).text)) local.add(node.name.text);
    }
    return local;
  };
  // The names writers are exported under, until no file adds one.
  const exported = new Set(writers.functions);
  for (let size = -1; size !== exported.size; ) {
    size = exported.size;
    for (const source of sources) {
      const local = importedAs(source, exported);
      for (const node of nodesIn(source)) {
        if (!ts.isExportSpecifier(node)) continue;
        const from = node.parent.parent.moduleSpecifier !== undefined;
        if ((from ? exported : local).has((node.propertyName ?? node.name).text)) exported.add(node.name.text);
      }
    }
  }
  const methods = new Set(writers.methods);
  return sources.flatMap((source) => {
    const local = importedAs(source, exported);
    const called = (node: ts.Node) => ts.isCallExpression(node.parent) && node.parent.expression === node;
    const writeOf = (node: ts.Node): string | null => {
      const parent = node.parent;
      if (ts.isIdentifier(node) && local.has(node.text)) {
        const naming =
          ts.isImportSpecifier(parent) ||
          ts.isExportSpecifier(parent) ||
          ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) && parent.name === node) ||
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isBindingElement(parent) && (parent.propertyName === node || (parent.propertyName === undefined && parent.name === node)));
        if (!naming) return `${node.text}${called(node) ? "(" : ""}`;
      }
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
          ? node.argumentExpression.text
          : ts.isBindingElement(node) && ts.isObjectBindingPattern(parent)
            ? (node.propertyName ?? node.name).getText()
            : null;
      if (key === null) return null;
      if (methods.has(key)) return `.${key}${called(node) ? "(" : ""}`;
      return exported.has(key) ? `${key}${called(node) ? "(" : ""}` : null;
    };
    const topLevel = (node: ts.Node): string | null => {
      let statement = node;
      while (statement.parent !== source) statement = statement.parent;
      if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return statement.name?.text ?? null;
      if (!ts.isVariableStatement(statement)) return null;
      const declaration = statement.declarationList.declarations.find((d) => d.pos <= node.pos && node.end <= d.end);
      return declaration && ts.isIdentifier(declaration.name) ? declaration.name.text : null;
    };
    return nodesIn(source).flatMap((node) => {
      const write = node === source ? null : writeOf(node);
      if (write === null) return [];
      return [{ file: source.fileName, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, write, inside: topLevel(node), node }];
    });
  });
}

/**
 * The local modules a file reaches through its imports, itself included, by path from the root, with their code;
 * `override` (path from the root to code) is read instead of a file of that path, or as one that is not on disk.
 */
export function importGraph(entry: string, override: ReadonlyMap<string, string> = new Map()): Map<string, string> {
  const graph = new Map<string, string>();
  const visit = (file: string) => {
    if (graph.has(file)) return;
    const code = override.get(file) ?? readFileSync(join(ROOT, file), "utf8");
    graph.set(file, code);
    for (const spec of moduleNames(file, code).filter((name) => /^\.{1,2}\//.test(name))) {
      const base = join(dirname(file), spec);
      const found = [`${base}.ts`, `${base}.tsx`, base].find((f) => override.has(f) || existsSync(join(ROOT, f)));
      assert.ok(found, `${file} imports ${spec}, which is not found`);
      visit(found);
    }
  };
  visit(entry);
  return graph;
}

/**
 * The modules a source names, read by the compiler: in an import or export, an `import x = require`,
 * a dynamic `import()` or a `require()`. One named by anything but a string fails, as the graph
 * could not follow it.
 */
function moduleNames(file: string, code: string): string[] {
  const names: string[] = [];
  const named = (spec: ts.Node | undefined, at: ts.Node) => {
    assert.ok(spec !== undefined && ts.isStringLiteralLike(spec), `${file} names a module by more than a string: ${at.getText()}`);
    names.push(spec.text);
  };
  for (const node of nodesIn(parseSource(file, code))) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) named(node.moduleSpecifier, node);
    if (ts.isExternalModuleReference(node)) named(node.expression, node);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      named(node.arguments[0], node);
    }
  }
  return names;
}
