// The casing of the client's button, toggle and jump labels (CONTRIBUTING.md, "UI texts"; U6 of the UI rules): every
// label is found where it is handed to a button and followed back to the text it is made of, through names, view
// models and the texts modules, with the TypeScript checker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { titleCase } from "../client/ui-texts";
import { ROOT } from "./sources";

/** The props that carry a button's, toggle's or jump's label, per piece; `labels.hide` is a prop of the object in `labels`. */
const LABEL_PROPS: Record<string, readonly string[]> = {
  Button: ["label"],
  SettingsAction: ["actionLabel"],
  LearnMore: ["more", "less"],
  RowNotice: ["labels.details", "labels.hide"],
};

/** A text a label is made of, where it was handed over; `text` null where the label cannot be followed to its text. */
interface Found {
  text: string | null;
  where: string;
}

/**
 * Every label handed to a piece of `LABEL_PROPS` in the files `inScope` takes, and the default labels those pieces
 * declare, followed back to their texts: literals, both sides of a choice, a name's value, a property to every value
 * given to it in those files (also through an interface of a view model), a call to what its function returns. A
 * placeholder in a template counts as one word in Title Case ("Open in X").
 */
function labelTexts(program: ts.Program, inScope: (file: string) => boolean): Found[] {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((f) => inScope(f.fileName));
  const objectProps: ts.PropertyAssignment[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) objectProps.push(node);
    ts.forEachChild(node, collect);
  };
  for (const file of files) collect(file);

  /** The values given to the property declared by `decl` in an object literal typed by it. */
  const valuesOf = (decl: ts.Declaration): ts.Expression[] =>
    objectProps
      .filter((p) => {
        const context = checker.getContextualType(p.parent as ts.ObjectLiteralExpression);
        if (context === undefined) return false;
        const types = context.isUnion() ? context.types : [context];
        return types.some((t) => t.getProperty(p.name.getText())?.declarations?.includes(decl));
      })
      .map((p) => p.initializer);

  const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) ? unwrap(e.expression) : e;

  const ofSymbol = (symbol: ts.Symbol | undefined, seen: Set<ts.Node>): (string | null)[] => {
    if (symbol === undefined) return [null];
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const out: (string | null)[] = [];
    for (const decl of target.declarations ?? []) {
      if ((ts.isVariableDeclaration(decl) || ts.isPropertyAssignment(decl)) && decl.initializer) out.push(...ofExpression(decl.initializer, seen));
      else if (ts.isShorthandPropertyAssignment(decl)) out.push(...ofSymbol(checker.getShorthandAssignmentValueSymbol(decl), seen));
      else if (ts.isPropertySignature(decl) || ts.isPropertyDeclaration(decl)) {
        const values = valuesOf(decl);
        out.push(...(values.length === 0 ? [null] : values.flatMap((v) => ofExpression(v, seen))));
      } else out.push(null);
    }
    return out.length === 0 ? [null] : out;
  };

  /** What a function returns: an arrow's expression body, or each `return` of its block. */
  const returned = (fn: ts.Node, seen: Set<ts.Node>): (string | null)[] => {
    if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) return ofExpression(fn.body, seen);
    if (ts.isFunctionLike(fn) && "body" in fn && fn.body !== undefined && ts.isBlock(fn.body)) {
      const out: (string | null)[] = [];
      const visit = (n: ts.Node): void => {
        if (ts.isReturnStatement(n) && n.expression) out.push(...ofExpression(n.expression, seen));
        else if (!ts.isFunctionLike(n)) ts.forEachChild(n, visit);
      };
      visit(fn.body);
      return out;
    }
    return [null];
  };

  const ofExpression = (expression: ts.Expression, seen: Set<ts.Node>): (string | null)[] => {
    const e = unwrap(expression);
    if (seen.has(e)) return [];
    seen.add(e);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
    if (ts.isTemplateExpression(e)) return [e.head.text + e.templateSpans.map((s) => `X${s.literal.text}`).join("")];
    if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined")) return [];
    if (ts.isConditionalExpression(e)) return [...ofExpression(e.whenTrue, seen), ...ofExpression(e.whenFalse, seen)];
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) {
      return [...ofExpression(e.left, seen), ...ofExpression(e.right, seen)];
    }
    if (ts.isCallExpression(e)) {
      const callee = unwrap(e.expression);
      // What the casing function makes is in Title Case by its own test.
      if (ts.isIdentifier(callee) && callee.text === "titleCase") return ["X"];
      const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
      const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const fns = (target?.declarations ?? []).map((d) => (ts.isPropertyAssignment(d) || ts.isVariableDeclaration(d) ? d.initializer : d));
      return fns.length === 0 ? [null] : fns.flatMap((fn) => (fn === undefined ? [null] : returned(fn, seen)));
    }
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      // A name whose type is one or more texts already says them (a texts module's entry, `as const`).
      const type = checker.getTypeAtLocation(e);
      const parts = (type.isUnion() ? type.types : [type]).filter((t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
      if (parts.length > 0 && parts.every((t) => t.isStringLiteral())) return parts.map((t) => (t as ts.StringLiteralType).value);
      if (ts.isElementAccessExpression(e)) {
        // An entry of a texts record picked by a key: every entry of the record.
        const holder = unwrap(e.expression);
        const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(holder) ? holder.name : holder);
        const records = (symbol?.declarations ?? []).map((d) => (ts.isPropertyAssignment(d) || ts.isVariableDeclaration(d) ? d.initializer : undefined));
        const entries = records.flatMap((r) => {
          const record = r === undefined ? undefined : unwrap(r);
          return record !== undefined && ts.isObjectLiteralExpression(record) ? record.properties : [];
        });
        if (records.length === 0 || entries.length === 0 || !entries.every(ts.isPropertyAssignment)) return [null];
        return (entries as ts.PropertyAssignment[]).flatMap((p) => ofExpression(p.initializer, seen));
      }
      return ofSymbol(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(e) ? e.name : e), seen);
    }
    return [null];
  };

  const found: Found[] = [];
  const add = (node: ts.Node, texts: (string | null)[]) => {
    const file = node.getSourceFile();
    const where = `${file.fileName.slice(ROOT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    for (const text of texts) found.push({ text, where });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const props = LABEL_PROPS[node.tagName.getText()] ?? [];
      for (const prop of props) {
        const [name, inner] = prop.split(".") as [string, string | undefined];
        const attr = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
        if (attr?.initializer === undefined) continue;
        const value = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : attr.initializer;
        if (value === undefined) continue;
        if (inner === undefined) add(attr, ofExpression(value, new Set()));
        else add(attr, ofSymbol(checker.getTypeAtLocation(value).getProperty(inner), new Set()));
      }
    }
    // A piece's own default label: `more = "Learn More"` in its props.
    if (ts.isFunctionDeclaration(node) && node.name && LABEL_PROPS[node.name.text]) {
      const first = node.parameters[0]?.name;
      if (first && ts.isObjectBindingPattern(first)) {
        for (const element of first.elements) {
          if (element.initializer && LABEL_PROPS[node.name.text]!.includes(element.name.getText())) add(element, ofExpression(element.initializer, new Set()));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(file);
  return found;
}

const CLIENT = join(ROOT, "client");

function clientProgram(): ts.Program {
  const files = readdirSync(CLIENT).filter((f) => /\.tsx?$/.test(f)).map((f) => join(CLIENT, f));
  const config = ts.getParsedCommandLineOfConfigFile(join(ROOT, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })!;
  return ts.createProgram(files, config.options);
}

/** A program of one file held in memory, beside the real ones, for checking the check. */
function programOf(source: string): { program: ts.Program; file: string } {
  const file = join(ROOT, "virtual", "screen.tsx");
  const options: ts.CompilerOptions = { jsx: ts.JsxEmit.ReactJSX, strict: true, target: ts.ScriptTarget.ES2020, noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, version) => (name === file ? ts.createSourceFile(name, source, version, true, ts.ScriptKind.TSX) : getSourceFile(name, version));
  host.fileExists = (name) => name === file || ts.sys.fileExists(name);
  return { program: ts.createProgram([file], options, host), file };
}

test("U6: Title Case as Apple writes it: every word capitalised but a, an, the, and, or, of, in, on, to, for inside", () => {
  assert.equal(titleCase("check again"), "Check Again");
  assert.equal(titleCase("Use the stored credentials"), "Use the Stored Credentials");
  assert.equal(titleCase("Delete Box, files and chats"), "Delete Box, Files and Chats");
  assert.equal(titleCase("Open in Claude accounts"), "Open in Claude Accounts");
  assert.equal(titleCase("Move to Group…"), "Move to Group…");
  // The first and the last word are capitalised whatever they are.
  assert.equal(titleCase("the way in"), "The Way In");
  assert.equal(titleCase("Checking..."), "Checking...");
  assert.equal(titleCase(""), "");
});

test("U6: the label check follows a label to its text through a view model's interface and a texts module, and finds sentence case", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string }): null;
    declare function SettingsAction(props: { label: string; actionLabel: string }): null;
    const TEXTS = { again: "Check again", jump: (tab: string) => \`Open in \${tab}\`, done: "Got It" } as const;
    interface Row { action: { label: string } }
    function row(open: boolean): Row { return { action: { label: open ? TEXTS.again : TEXTS.jump("Boxes") } }; }
    const r = row(true);
    const a = <Button label={r.action.label} />;
    const b = <SettingsAction label="a sentence stays as it is" actionLabel={TEXTS.done} />;
    const c = <Button label={String(r)} />;
  `);
  const found = labelTexts(program, (name) => name === file);
  assert.deepEqual(found.map((f) => f.text), ["Check again", "Open in X", "Got It", null]);
});

test("U6: every button, toggle and jump label in client/ is in Title Case, and each can be followed to its text", () => {
  const found = labelTexts(clientProgram(), (name) => name.startsWith(CLIENT));
  const texts = new Set(found.map((f) => f.text));
  // The check reaches the labels made in the view models and the texts modules, not only literals at the button.
  for (const text of ["Set Up Again…", "Move to Group…", "Group: X…", "Open in X", "Less", "More", "Show All", "Learn More", "Hide Details", "Check Again"]) {
    assert.ok(texts.has(text), text);
  }
  assert.deepEqual(found.filter((f) => f.text === null).map((f) => f.where), [], "labels the check cannot follow to their text");
  assert.deepEqual(found.filter((f) => f.text !== null && titleCase(f.text) !== f.text).map((f) => `${f.where}: ${f.text}`), []);
});
