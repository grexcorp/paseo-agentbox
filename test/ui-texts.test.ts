// The casing of the client's button, toggle and jump labels (CONTRIBUTING.md, "UI texts"; L6 in docs/invariants.md): every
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

/** The words a toggle's label may show, open or closed, by which a `SettingsAction` toggle is told from another action. */
const DISCLOSURE_WORDS = new Set(["More", "Less", "Show", "Hide", "Choose", "Advanced", "Learn More", "Show Less"]);

/**
 * A text a label is made of, where it was handed over; `text` null where the label cannot be followed to its text.
 * `toggle` says which of a disclosure toggle's words it is: shown while open, while closed, or either where the label
 * is not a choice on the toggle's own state (a view model's label).
 */
interface Found {
  text: string | null;
  where: string;
  toggle: "open" | "closed" | "either" | null;
}

/**
 * Every label handed to a piece of `LABEL_PROPS` in the files `inScope` takes, and the default labels those pieces
 * declare, followed back to their texts: literals, both sides of a choice, a `const`'s value, a property to every value
 * given to it in those files (also through an interface of a view model), a call to what its function returns. What
 * `titleCase` makes, and a name kept as written (`asWritten`), count as one word in Title Case ("X"); a template is
 * its texts with each placeholder followed in turn. A label it cannot follow is `null`: a placeholder that is no text
 * (a parameter), a `let` or `var`, a label handed over in a spread, a property of an object literal without a type
 * (neither typed nor `as const`), and a property of an interface that such an object could stand for.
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

  /** Whether an object literal has a type: a contextual one, or `as const` or `satisfies` around it or a literal it is in. */
  const typed = (literal: ts.ObjectLiteralExpression): boolean => {
    if (checker.getContextualType(literal) !== undefined) return true;
    for (let node: ts.Node = literal.parent; ; node = node.parent) {
      if (ts.isSatisfiesExpression(node) || (ts.isAsExpression(node) && node.type.getText() === "const")) return true;
      if (!(ts.isParenthesizedExpression(node) || ts.isPropertyAssignment(node) || ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node))) return false;
    }
  };
  /** Whether an object literal without a type has a property named as `decl` and could stand for the type `decl` is in. */
  const untypedFor = (decl: ts.PropertySignature | ts.PropertyDeclaration): boolean => {
    const holder = checker.getTypeAtLocation(decl.parent);
    return objectProps.some((p) => {
      const literal = p.parent as ts.ObjectLiteralExpression;
      return p.name.getText() === decl.name.getText() && !typed(literal) && checker.isTypeAssignableTo(checker.getTypeAtLocation(literal), holder);
    });
  };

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
      // A `let` or `var` may be given another text later.
      if (ts.isVariableDeclaration(decl) && !(ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const)) out.push(null);
      else if (ts.isVariableDeclaration(decl) && decl.initializer) out.push(...ofExpression(decl.initializer, seen));
      else if (ts.isPropertyAssignment(decl) && ts.isObjectLiteralExpression(decl.parent) && !typed(decl.parent)) out.push(null);
      else if (ts.isPropertyAssignment(decl)) out.push(...ofExpression(decl.initializer, seen));
      else if (ts.isShorthandPropertyAssignment(decl)) out.push(...ofSymbol(checker.getShorthandAssignmentValueSymbol(decl), seen));
      else if (ts.isPropertySignature(decl) || ts.isPropertyDeclaration(decl)) {
        const values = valuesOf(decl);
        out.push(...(values.length === 0 || untypedFor(decl) ? [null] : []), ...values.flatMap((v) => ofExpression(v, seen)));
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
    if (ts.isTemplateExpression(e)) {
      // Each placeholder followed in turn, from what this path has seen; one that is no text leaves the label unknown.
      let texts = [e.head.text];
      for (const span of e.templateSpans) {
        const parts = ofExpression(span.expression, new Set(seen));
        if (parts.length === 0 || parts.includes(null)) return [null];
        texts = texts.flatMap((text) => parts.map((part) => `${text}${part}${span.literal.text}`));
      }
      return texts;
    }
    if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined")) return [];
    if (ts.isConditionalExpression(e)) return [...ofExpression(e.whenTrue, seen), ...ofExpression(e.whenFalse, seen)];
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) {
      return [...ofExpression(e.left, seen), ...ofExpression(e.right, seen)];
    }
    if (ts.isCallExpression(e)) {
      const callee = unwrap(e.expression);
      // What the casing function makes is in Title Case by its own test; a name kept as written stands as one word.
      if (ts.isIdentifier(callee) && (callee.text === "titleCase" || callee.text === "asWritten")) return ["X"];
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
  const add = (node: ts.Node, texts: (string | null)[], toggle: Found["toggle"] = null) => {
    const file = node.getSourceFile();
    const where = `${file.fileName.slice(ROOT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    for (const text of texts) found.push({ text, where, toggle });
  };
  /** A toggle's label: a choice on its state gives the open and the closed words apart, anything else its words either way. */
  const addToggle = (node: ts.Node, value: ts.Expression, state: string | null) => {
    const choice = unwrap(value);
    if (ts.isConditionalExpression(choice) && (state === null || unwrap(choice.condition).getText() === state)) {
      add(node, ofExpression(choice.whenTrue, new Set()), "open");
      add(node, ofExpression(choice.whenFalse, new Set()), "closed");
    } else add(node, ofExpression(value, new Set()), "either");
  };
  const valueOf = (attr: ts.JsxAttribute | undefined): ts.Expression | undefined =>
    attr?.initializer === undefined ? undefined : ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : attr.initializer;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const piece = node.tagName.getText();
      const props = LABEL_PROPS[piece] ?? [];
      const attrOf = (name: string) => node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
      for (const prop of props) {
        const [name, inner] = prop.split(".") as [string, string | undefined];
        const attr = attrOf(name);
        const value = valueOf(attr);
        if (attr === undefined || value === undefined) continue;
        if (inner !== undefined) add(attr, ofSymbol(checker.getTypeAtLocation(value).getProperty(inner), new Set()));
        else if (piece === "Button" && attrOf("expanded") !== undefined) addToggle(attr, value, valueOf(attrOf("expanded"))?.getText() ?? null);
        else if (piece === "LearnMore") add(attr, ofExpression(value, new Set()), name === "less" ? "open" : "closed");
        else if (piece === "SettingsAction" && ts.isConditionalExpression(unwrap(value)) && ofExpression(value, new Set()).some((t) => t !== null && DISCLOSURE_WORDS.has(t))) {
          addToggle(attr, value, null);
        } else add(attr, ofExpression(value, new Set()));
      }
      // A label handed over in a spread cannot be followed.
      for (const spread of node.attributes.properties.filter(ts.isJsxSpreadAttribute)) {
        const type = checker.getTypeAtLocation(spread.expression);
        if (props.some((prop) => type.getProperty(prop.split(".")[0]!) !== undefined)) add(spread, [null]);
      }
    }
    // A piece's own default label: `more = "Learn More"` in its props.
    if (ts.isFunctionDeclaration(node) && node.name && LABEL_PROPS[node.name.text]) {
      const first = node.parameters[0]?.name;
      if (first && ts.isObjectBindingPattern(first)) {
        for (const element of first.elements) {
          const name = element.name.getText();
          if (element.initializer && LABEL_PROPS[node.name.text]!.includes(name)) {
            add(element, ofExpression(element.initializer, new Set()), node.name.text === "LearnMore" ? (name === "less" ? "open" : "closed") : null);
          }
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

test("L6: Title Case as Apple writes it: every word capitalised but a, an, the, and, or, of, in, on, to, for inside", () => {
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

test("L6: the label check follows a label to its text through a view model's interface and a texts module, and finds sentence case", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string }): null;
    declare function SettingsAction(props: { label: string; actionLabel: string }): null;
    declare function titleCase(text: string): string;
    const TEXTS = { again: "Check again", tab: "Boxes", jump: (tab: string) => titleCase(\`open in \${tab}\`), done: "Got It" } as const;
    interface Row { action: { label: string } }
    function row(open: boolean): Row { return { action: { label: open ? TEXTS.again : TEXTS.jump("Boxes") } }; }
    const r = row(true);
    const a = <Button label={r.action.label} />;
    const b = <SettingsAction label="a sentence stays as it is" actionLabel={TEXTS.done} />;
    const c = <Button label={String(r)} />;
    const d = <Button label={\`Open in \${TEXTS.tab}\`} />;
  `);
  const found = labelTexts(program, (name) => name === file);
  assert.deepEqual(found.map((f) => f.text), ["Check again", "X", "Got It", null, "Open in Boxes"]);
});

test("L6: the label check cannot be passed by a placeholder, a spread, a reassigned let or an untyped object: each is a label it cannot follow", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string }): null;
    declare function asWritten(name: string): string;
    const TEXTS = { jump: (tab: string) => \`Open in \${tab}\`, group: (name: string) => \`Group: \${asWritten(name)}…\` } as const;
    const a = <Button label={TEXTS.jump("Boxes")} />;
    const b = <Button label={TEXTS.group("work")} />;
    const c = <Button {...{ label: "check again" }} />;
    let d = "Check Again";
    d = "check again";
    const e = <Button label={d} />;
    interface Row { label: string }
    const typed: Row = { label: "Got It" };
    const loose = { label: "got it" };
    const via: Row = loose;
    const f = <Button label={via.label} />;
    const g = <Button label={loose.label} />;
  `);
  const found = labelTexts(program, (name) => name === file);
  // A placeholder of a parameter is not a text; a name kept as written (\`asWritten\`) stands as one word.
  assert.deepEqual(found.map((f) => [f.where.replace(/^.*:/, ""), f.text]), [
    ["5", null],
    ["6", "Group: X…"],
    ["7", null],
    ["10", null],
    ["15", null],
    ["15", "Got It"],
    ["16", null],
  ]);
});

test("L6: every button, toggle and jump label in client/ is in Title Case, and each can be followed to its text", () => {
  const found = labelTexts(clientProgram(), (name) => name.startsWith(CLIENT));
  const texts = new Set(found.map((f) => f.text));
  // The check reaches the labels made in the view models and the texts modules, not only literals at the button.
  // "X" is a label made by `titleCase`, as the jumps that name their tab.
  for (const text of ["Set Up Again…", "Move to Group…", "Group: X…", "X", "Less", "More", "Show All", "Learn More", "Hide Details", "Check Again"]) {
    assert.ok(texts.has(text), text);
  }
  assert.deepEqual(found.filter((f) => f.text === null).map((f) => f.where), [], "labels the check cannot follow to their text");
  assert.deepEqual(found.filter((f) => f.text !== null && titleCase(f.text) !== f.text).map((f) => `${f.where}: ${f.text}`), []);
});

/** Each file's disclosure toggles and the words they show while open, from the label check's findings. */
function openWords(found: readonly Found[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (where: string, words: string) => (out[where.replace(/:\d+$/, "")] ??= []).push(`${where.replace(/^.*:/, "")}: ${words}`);
  const either = new Map<string, Set<string | null>>();
  for (const f of found) {
    if (f.toggle === "open") add(f.where, String(f.text));
    if (f.toggle === "either") either.set(f.where, (either.get(f.where) ?? new Set()).add(f.text));
  }
  // A label from a view model says both words; it must hold Less (the view model's test says when).
  for (const [where, texts] of either) add(where, texts.has("Less") ? "Less" : [...texts].join(" | "));
  return out;
}

test("L6: the toggle check finds each toggle's open word: on its state, from LearnMore, and in a Paseo settings row", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string; expanded?: boolean }): null;
    declare function SettingsAction(props: { label: string; actionLabel: string }): null;
    declare function LearnMore(props: { less?: string }): null;
    const TEXTS = { more: "More", less: "Less", advanced: "Advanced" } as const;
    declare const open: boolean;
    const a = <Button label={open ? TEXTS.less : TEXTS.more} expanded={open} />;
    const b = <Button label={open ? TEXTS.more : TEXTS.advanced} expanded={open} />;
    const c = <SettingsAction label="Single services" actionLabel={open ? "Hide" : "Choose"} />;
    const d = <SettingsAction label="Run" actionLabel={open ? "Running..." : "Run"} />;
    const e = <LearnMore less="Show Less" />;
  `);
  assert.deepEqual(openWords(labelTexts(program, (name) => name === file)), { "virtual/screen.tsx": ["7: Less", "8: More", "9: Hide", "11: Show Less"] });
});

test("L6: every disclosure toggle says Less while open, checked in each screen: Boxes' More and Advanced too", () => {
  const found = labelTexts(clientProgram(), (name) => name.startsWith(CLIENT));
  const words = openWords(found);
  const lessOnly = Object.fromEntries(Object.entries(words).map(([file, list]) => [file, list.map((w) => w.replace(/^\d+: /, ""))]));
  assert.deepEqual(lessOnly, {
    "client/boxes-screen.tsx": ["Less", "Less"],
    "client/bundle-picker.tsx": ["Less"],
    "client/connections-screen.tsx": ["Less"],
    "client/settings-screen.tsx": ["Less"],
    "client/visuals.tsx": ["Less"],
  });
});
