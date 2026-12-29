// What the source checks share: code read as the TypeScript compiler parses it, so a check reads
// syntax, not text, one file at a time and without types (docs/classes/pattern-source-checks.md).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { ROOT } from "./sources";

/** `source` of `file` as the compiler parses it (TSX for a `.tsx` or `.jsx` file), with parents set. */
export function parseSource(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** Whether `call` loads a module at run time: `require(...)` or `import(...)`. */
export function loadsAtRunTime(call: ts.CallExpression): boolean {
  return (
    call.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(call.expression) && call.expression.text === "require")
  );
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

/**
 * A property's or attribute's name as the compiler reads it, however it is quoted or written (`flex`, `"flex"`,
 * `['flex']`, `aria-label`); null for a computed name that is not a string.
 */
export function propertyName(name: ts.PropertyName | ts.JsxAttributeName): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isStringLiteralLike(name) ||
    ts.isNumericLiteral(name)
  )
    return name.text;
  if (ts.isComputedPropertyName(name)) return ts.isStringLiteralLike(name.expression) ? name.expression.text : null;
  return name.getText();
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
  for (let size = -1; size !== exported.size;) {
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
          (ts.isBindingElement(parent) &&
            (parent.propertyName === node || (parent.propertyName === undefined && parent.name === node)));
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
      return [
        {
          file: source.fileName,
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          write,
          inside: topLevel(node),
          node,
        },
      ];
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
    assert.ok(
      spec !== undefined && ts.isStringLiteralLike(spec),
      `${file} names a module by more than a string: ${at.getText()}`,
    );
    names.push(spec.text);
  };
  for (const node of nodesIn(parseSource(file, code))) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
      named(node.moduleSpecifier, node);
    if (ts.isExternalModuleReference(node)) named(node.expression, node);
    if (ts.isCallExpression(node) && loadsAtRunTime(node)) named(node.arguments[0], node);
  }
  return names;
}

/** The top-level function `name` of `file` (a path from the root), or of `code` read as that file, as the compiler parses it. */
export function functionIn(
  file: string,
  name: string,
  code = readFileSync(join(ROOT, file), "utf8"),
): ts.FunctionDeclaration {
  const source = parseSource(file, code);
  const found = source.statements.find(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name,
  );
  assert.ok(found, `${file}: function ${name}`);
  return found;
}

/**
 * `code` with `line` kept only in a comment and `instead` written after it: what a check that reads code must
 * tell from the code it checks, and a check that reads text does not.
 */
export function commentedOut(code: string, line: string, instead: string): string {
  assert.ok(code.includes(line), `not in the code: ${line}`);
  return code.replace(line, `// ${line}\n${instead}`);
}

const printer = ts.createPrinter({ removeComments: true });

/**
 * Code as the compiler prints it, on one line and without comments: how it is spaced, broken into lines or
 * commented, and a trailing comma, do not count. A string keeps the quotes it is written in.
 */
export function printed(node: ts.Node): string {
  return printer
    .printNode(ts.EmitHint.Unspecified, node, node.getSourceFile())
    .replace(/\s+/g, " ")
    .replace(/,\s*([}\])])/g, "$1");
}

/** A declaration `const name = …` (or `let`) under `node`, by its initializer; each one found, in source order. */
export function initializers(node: ts.Node, name: string): ts.Expression[] {
  return nodesIn(node).flatMap((n) =>
    ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer !== undefined
      ? [n.initializer]
      : [],
  );
}

/** An object literal written in place (in parentheses or not), by property name however quoted, each value printed; a spread as `...x` with an empty value. */
export function objectOf(node: ts.Node | undefined): Map<string, string> {
  let object = node;
  while (object !== undefined && ts.isParenthesizedExpression(object)) object = object.expression;
  assert.ok(
    object !== undefined && ts.isObjectLiteralExpression(object),
    `no object written in place: ${node === undefined ? "nothing" : printed(node)}`,
  );
  return new Map(
    object.properties.map((p): [string, string] => {
      if (ts.isSpreadAssignment(p)) return [`...${printed(p.expression)}`, ""];
      if (ts.isShorthandPropertyAssignment(p)) return [p.name.text, p.name.text];
      return [
        propertyName(p.name) ?? printed(p.name),
        ts.isPropertyAssignment(p) ? printed(p.initializer) : printed(p),
      ];
    }),
  );
}

/** A JSX element as the compiler reads it. */
export interface Jsx {
  tag: string;
  node: ts.JsxElement | ts.JsxSelfClosingElement;
  /** Each attribute by name, its value printed: a string in its quotes, `{x}` as `x`, one without a value as `true`; a spread as `...x`. */
  attributes: Map<string, string>;
  /** Each attribute's value as an expression (a string as its literal); none for one without a value or a spread. */
  values: Map<string, ts.Expression>;
  /** Its children in order: an element as `<Tag>`, `{x}` as `{x}` printed, text trimmed; whitespace and empty `{}` left out. */
  children: string[];
  /** The children that are elements, in order. */
  elements: Jsx[];
}

/** The JSX element `node` is, in parentheses or not. */
export function jsx(node: ts.Node | undefined): Jsx {
  let element = node;
  while (element !== undefined && ts.isParenthesizedExpression(element)) element = element.expression;
  assert.ok(
    element !== undefined && (ts.isJsxElement(element) || ts.isJsxSelfClosingElement(element)),
    `no JSX element: ${node === undefined ? "nothing" : printed(node)}`,
  );
  const opening = ts.isJsxElement(element) ? element.openingElement : element;
  const attributes = new Map<string, string>();
  const values = new Map<string, ts.Expression>();
  for (const a of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(a)) {
      attributes.set(`...${printed(a.expression)}`, "");
      continue;
    }
    const name = propertyName(a.name) ?? a.name.getText();
    const init = a.initializer;
    const value =
      init === undefined
        ? undefined
        : ts.isJsxExpression(init)
          ? init.expression
          : ts.isStringLiteral(init)
            ? init
            : undefined;
    attributes.set(name, init === undefined ? "true" : value === undefined ? printed(init) : printed(value));
    if (value !== undefined) values.set(name, value);
  }
  const { children, elements } = childrenOf(ts.isJsxElement(element) ? element : null);
  return { tag: opening.tagName.getText(), node: element, attributes, values, children, elements };
}

/**
 * The children of an element or a fragment (`<>…</>`, in parentheses or not) as `Jsx.children` reads them, and those
 * that are elements; none for null.
 */
export function childrenOf(node: ts.Node | null): { children: string[]; elements: Jsx[] } {
  let parent = node;
  while (parent !== null && ts.isParenthesizedExpression(parent)) parent = parent.expression;
  assert.ok(
    parent === null || ts.isJsxElement(parent) || ts.isJsxFragment(parent),
    `no JSX element or fragment: ${parent === null ? "nothing" : printed(parent)}`,
  );
  const kids = parent === null ? [] : [...parent.children];
  const children: string[] = [];
  const elements: Jsx[] = [];
  for (const child of kids) {
    if (ts.isJsxText(child)) {
      if (child.text.trim() !== "") children.push(child.text.trim());
    } else if (ts.isJsxExpression(child)) {
      if (child.expression !== undefined) children.push(`{${printed(child.expression)}}`);
    } else if (ts.isJsxFragment(child)) {
      children.push("<>");
    } else {
      const inner = jsx(child);
      children.push(`<${inner.tag}>`);
      elements.push(inner);
    }
  }
  return { children, elements };
}

/** Every JSX element under `node`, itself included, in source order; only those named `tag` when given. */
export function jsxIn(node: ts.Node, tag?: string): Jsx[] {
  return nodesIn(node)
    .filter((n): n is ts.JsxElement | ts.JsxSelfClosingElement => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))
    .map(jsx)
    .filter((element) => tag === undefined || element.tag === tag);
}

/** The JSX elements `fn` itself returns (not a function inside it), each in parentheses or not. */
export function returnedJsx(fn: ts.FunctionLikeDeclaration): Jsx[] {
  const own = (n: ts.Node): boolean => {
    let at = n.parent;
    while (!isRunnableFunction(at)) at = at.parent;
    return at === fn;
  };
  return nodesIn(fn).flatMap((n) =>
    ts.isReturnStatement(n) && own(n) && n.expression !== undefined ? [jsx(n.expression)] : [],
  );
}

/** The named function a node stands in. */
export function holderOf(node: ts.Node): string {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name !== undefined) return at.name.text;
    if (
      ts.isVariableDeclaration(at) &&
      ts.isIdentifier(at.name) &&
      at.initializer !== undefined &&
      (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))
    )
      return at.name.text;
  }
  return "(top)";
}

/** What a component run by `mounted` draws: a tag's name with its properties, and the elements in it. */
export interface Drawn {
  tag: string;
  props: Readonly<Record<string, unknown>>;
  children: readonly Drawn[];
}

/** The elements named `tag` in `drawn`, itself included, in their order. */
export const drawnIn = (drawn: Drawn, tag: string): Drawn[] => [
  ...(drawn.tag === tag ? [drawn] : []),
  ...drawn.children.flatMap((child) => drawnIn(child, tag)),
];

/**
 * The component or hook `name` of `file`, run as the function it is although Paseo's parts load only in Paseo: its code,
 * compiled, with `around` for every name it takes from outside. The tags it draws are not run, each stands for itself
 * (`Drawn`). Its state, refs and effects are kept from one call to the next, by the order they are asked for in, as React
 * keeps them; a state set by an effect calls it again. `leave` ends its effects, as when the component goes.
 */
export function mounted<Given extends unknown[], Result>(
  file: string,
  name: string,
  around: Readonly<Record<string, unknown>>,
): ((...given: Given) => Result) & { leave(): void } {
  const fn = functionIn(file, name);
  const js = ts.transpile(
    fn.getText().replace(/^export /, ""),
    {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.React,
      jsxFactory: "element",
      jsxFragmentFactory: "fragment",
    },
    file,
  );
  const held: unknown[] = [];
  let at = 0;
  let effects: Array<() => void> = [];
  /** What each effect left to be done before it runs again, and once the component goes (`leave`). */
  const ends = new Map<object, () => void>();
  let changed = false;
  /** What this call of a hook keeps, made the first time. */
  const slot = <T>(make: () => T): { value: T } => {
    if (at === held.length) held.push({ value: make() });
    return held[at++] as { value: T };
  };
  const made = (value: unknown, before?: unknown): unknown =>
    typeof value === "function" ? (value as (before: unknown) => unknown)(before) : value;
  const scope: Record<string, unknown> = {
    ...Object.fromEntries(jsxIn(fn).map(({ tag }) => [tag, tag])),
    fragment: "fragment",
    element: (tag: string, props: Drawn["props"] | null, ...children: unknown[]): Drawn => ({
      tag,
      props: props ?? {},
      children: children.flat(Infinity).filter((c): c is Drawn => typeof c === "object" && c !== null),
    }),
    useState: (first: unknown) => {
      const state = slot(() => made(first));
      const set = (next: unknown) => {
        state.value = made(next, state.value);
        changed = true;
      };
      return [state.value, set];
    },
    useRef: (first: unknown) => slot(() => ({ current: first })).value,
    useEffect: (effect: () => unknown, reads?: unknown[]) => {
      const before = slot((): unknown[] | null => null);
      // One that names nothing it reads runs after every call.
      const same = before.value !== null && reads?.every((read, i) => Object.is(read, before.value![i])) === true;
      const run = () => {
        ends.get(before)?.();
        ends.delete(before);
        const end = effect();
        if (typeof end === "function") ends.set(before, end as () => void);
      };
      if (!same) effects.push(run);
      before.value = reads ?? null;
    },
    ...around,
  };
  const run = (
    runInThisContext(`(({ ${Object.keys(scope).join(", ")} }) => (${js.trim()}))`) as (s: object) => unknown
  )(scope) as (...given: Given) => Result;
  const draw = (...given: Given): Result => {
    for (let calls = 0; calls < 10; calls++) {
      [at, effects, changed] = [0, [], false];
      const result = run(...given);
      for (const effect of effects) effect();
      if (!changed) return result;
    }
    assert.fail(`${name} sets its state in every call`);
  };
  const leave = () => {
    for (const end of ends.values()) end();
    ends.clear();
  };
  return Object.assign(draw, { leave });
}
