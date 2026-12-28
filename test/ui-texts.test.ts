// The casing of the client's button, toggle and jump labels (CONTRIBUTING.md, "UI texts"; invariant L6): every
// label is found where it is handed to a button and followed back to the text it is made of, through names, view
// models and the texts modules, with the TypeScript checker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { ROUTE_LOOKS } from "../client/sb-routes";
import { BOX_TEXTS } from "../client/boxes-texts";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { THREADS_TEXTS } from "../client/sb-threads-view";
import { DISCLOSURE_TEXTS, headCount, PILL_WORDS, SAVE_TEXTS, titleCase } from "../client/ui-texts";
import { CLIENT, clientProgram } from "./client-program";
import { functionIn, jsxIn, nodesIn, parseSource, printed } from "./source-code";
import { ROOT } from "./sources";

/** The props that carry a button's, toggle's or jump's label, per piece. */
const LABEL_PROPS: Record<string, readonly string[]> = {
  Button: ["label"],
  SettingsAction: ["actionLabel"],
  Dialog: ["title"],
  DialogButtons: ["confirm"],
};

/**
 * The properties of a type that carry a label handed over in an object, not a prop: what a button says while it works, a
 * More line's jump, which names the tab it opens, a button of a list's row and what a section's head does.
 */
const LABEL_FIELDS: Record<string, readonly string[]> = {
  ButtonWork: ["word"],
  FactJump: ["label"],
  HeadAction: ["label"],
  RowAction: ["label"],
};

/** What a disclosure toggle may say while closed ("UI texts" in CONTRIBUTING.md): More, or the name of what it opens. */
const CLOSED_WORDS = new Set(["More", "Learn More", "Advanced", "Choose", "Details"]);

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
 * its texts with each placeholder followed in turn. A name taken apart from an object (`({ label }: Row) => …`) is that
 * object's property; a piece's own label prop, handed on inside the piece, is checked where the piece is drawn. A label
 * it cannot follow is `null`: a placeholder that is no text (a parameter), a `let` or `var`, a label handed over in a
 * spread, a property of an object literal without a type (neither typed nor `as const`), and a property of an interface
 * that such an object could stand for.
 */
function labelTexts(
  program: ts.Program,
  inScope: (file: string) => boolean,
  pieces: Record<string, readonly string[]> = LABEL_PROPS,
  fields: Record<string, readonly string[]> = LABEL_FIELDS,
): Found[] {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((f) => inScope(f.fileName));
  const objectProps: (ts.PropertyAssignment | ts.ShorthandPropertyAssignment)[] = [];
  const collect = (node: ts.Node): void => {
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      ts.isObjectLiteralExpression(node.parent)
    )
      objectProps.push(node);
    ts.forEachChild(node, collect);
  };
  for (const file of files) collect(file);

  /** Whether an object literal has a type: a contextual one, or `as const` or `satisfies` around it or a literal it is in. */
  const typed = (literal: ts.ObjectLiteralExpression): boolean => {
    if (checker.getContextualType(literal) !== undefined) return true;
    for (let node: ts.Node = literal.parent; ; node = node.parent) {
      if (ts.isSatisfiesExpression(node) || (ts.isAsExpression(node) && node.type.getText() === "const")) return true;
      if (!(
        ts.isParenthesizedExpression(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isObjectLiteralExpression(node) ||
        ts.isArrayLiteralExpression(node)
      ))
        return false;
    }
  };
  /** Whether an object literal without a type has a property named as `decl` and could stand for the type `decl` is in. */
  const untypedFor = (decl: ts.PropertySignature | ts.PropertyDeclaration): boolean => {
    const holder = checker.getTypeAtLocation(decl.parent);
    return objectProps.some((p) => {
      const literal = p.parent as ts.ObjectLiteralExpression;
      return (
        p.name.getText() === decl.name.getText() &&
        !typed(literal) &&
        checker.isTypeAssignableTo(checker.getTypeAtLocation(literal), holder)
      );
    });
  };

  /** Where a value is given to the property declared by `decl` in an object literal typed by it, also as a shorthand (`{ label }`). */
  const valuesOf = (decl: ts.Declaration): (ts.PropertyAssignment | ts.ShorthandPropertyAssignment)[] =>
    objectProps.filter((p) => {
      const context = checker.getContextualType(p.parent as ts.ObjectLiteralExpression);
      if (context === undefined) return false;
      const types = context.isUnion() ? context.types : [context];
      return types.some((t) => t.getProperty(p.name.getText())?.declarations?.includes(decl));
    });
  /** The texts a property of an object literal is given: its value, or a shorthand's name followed to what it holds. */
  const ofProperty = (
    p: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
    seen: Set<ts.Node>,
  ): (string | null)[] =>
    ts.isPropertyAssignment(p)
      ? ofExpression(p.initializer, seen)
      : ofSymbol(checker.getShorthandAssignmentValueSymbol(p), seen);

  const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)
      ? unwrap(e.expression)
      : e;

  const ofSymbol = (symbol: ts.Symbol | undefined, seen: Set<ts.Node>): (string | null)[] => {
    if (symbol === undefined) return [null];
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const out: (string | null)[] = [];
    for (const decl of target.declarations ?? []) {
      // A `let` or `var` may be given another text later.
      if (ts.isVariableDeclaration(decl) && !(ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const)) out.push(null);
      else if (ts.isVariableDeclaration(decl) && decl.initializer) out.push(...ofExpression(decl.initializer, seen));
      else if (ts.isPropertyAssignment(decl) && ts.isObjectLiteralExpression(decl.parent) && !typed(decl.parent))
        out.push(null);
      else if (ts.isPropertyAssignment(decl)) out.push(...ofExpression(decl.initializer, seen));
      else if (ts.isShorthandPropertyAssignment(decl))
        out.push(...ofSymbol(checker.getShorthandAssignmentValueSymbol(decl), seen));
      else if (ts.isPropertySignature(decl) || ts.isPropertyDeclaration(decl)) {
        const values = valuesOf(decl);
        out.push(
          ...(values.length === 0 || untypedFor(decl) ? [null] : []),
          ...values.flatMap((v) => ofProperty(v, seen)),
        );
      } else if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent) && !decl.dotDotDotToken) {
        const taken = (decl.propertyName ?? decl.name).getText();
        const piece = decl.parent.parent.parent;
        if (ts.isFunctionDeclaration(piece) && pieces[piece.name?.text ?? ""]?.includes(taken)) return [];
        out.push(...ofSymbol(checker.getTypeAtLocation(decl.parent).getProperty(taken), seen));
        if (decl.initializer !== undefined) out.push(...ofExpression(decl.initializer, seen));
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
    if (
      ts.isBinaryExpression(e) &&
      [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)
    ) {
      return [...ofExpression(e.left, seen), ...ofExpression(e.right, seen)];
    }
    if (ts.isCallExpression(e)) {
      const callee = unwrap(e.expression);
      // What the casing function makes is in Title Case by its own test; a name kept as written stands as one word.
      // Either one given a literal is that literal: a text the label check reads as written (asWritten is for names
      // someone gave, never for the plugin's own words; titleCase is for texts made of others).
      if (ts.isIdentifier(callee) && (callee.text === "titleCase" || callee.text === "asWritten")) {
        const argument = e.arguments[0] === undefined ? undefined : unwrap(e.arguments[0]);
        return argument !== undefined && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))
          ? [argument.text]
          : ["X"];
      }
      const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
      const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const fns = (target?.declarations ?? []).map((d) =>
        ts.isPropertyAssignment(d) || ts.isVariableDeclaration(d) ? d.initializer : d,
      );
      return fns.length === 0 ? [null] : fns.flatMap((fn) => (fn === undefined ? [null] : returned(fn, seen)));
    }
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      // A name whose type is one or more texts already says them (a texts module's entry, `as const`).
      const type = checker.getTypeAtLocation(e);
      const parts = (type.isUnion() ? type.types : [type]).filter(
        (t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)),
      );
      if (parts.length > 0 && parts.every((t) => t.isStringLiteral()))
        return parts.map((t) => (t as ts.StringLiteralType).value);
      if (ts.isElementAccessExpression(e)) {
        // An entry of a texts record picked by a key: every entry of the record.
        const holder = unwrap(e.expression);
        const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(holder) ? holder.name : holder);
        const records = (symbol?.declarations ?? []).map((d) =>
          ts.isPropertyAssignment(d) || ts.isVariableDeclaration(d) ? d.initializer : undefined,
        );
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
  /** A condition without its `!`s, and whether there was an odd number of them. */
  const negated = (e: ts.Expression): { base: string; odd: boolean } => {
    let x = unwrap(e);
    let odd = false;
    while (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) {
      odd = !odd;
      x = unwrap(x.operand);
    }
    return { base: x.getText(), odd };
  };
  /**
   * A toggle's label: a choice gives the open and the closed words apart, on the toggle's state (`expanded`, also
   * negated, `!open ? "More" : "Less"`), or, where the toggle names no state, on the choice's own condition; a choice on
   * anything else than the state is a label the check cannot follow. Anything else (a view model's label) gives its
   * words either way.
   */
  const addToggle = (node: ts.Node, value: ts.Expression, state: ts.Expression | null) => {
    const choice = unwrap(value);
    if (!ts.isConditionalExpression(choice)) return add(node, ofExpression(value, new Set()), "either");
    const condition = negated(choice.condition);
    const on = state === null ? { base: condition.base, odd: false } : negated(state);
    if (condition.base !== on.base) return add(node, [null], "open");
    const [open, closed] =
      condition.odd === on.odd ? [choice.whenTrue, choice.whenFalse] : [choice.whenFalse, choice.whenTrue];
    add(node, ofExpression(open, new Set()), "open");
    add(node, ofExpression(closed, new Set()), "closed");
  };
  /** Whether a label is a choice between two disclosure words (`open ? "Hide" : "Show"`): a toggle, also without `expanded`. */
  const disclosurePair = (value: ts.Expression): boolean => {
    const choice = unwrap(value);
    if (!ts.isConditionalExpression(choice)) return false;
    const sides = [choice.whenTrue, choice.whenFalse].map((side) => ofExpression(side, new Set()));
    return sides.every((texts) => texts.length > 0 && texts.every((t) => t !== null && DISCLOSURE_WORDS.has(t)));
  };
  const valueOf = (attr: ts.JsxAttribute | undefined): ts.Expression | undefined =>
    attr?.initializer === undefined
      ? undefined
      : ts.isJsxExpression(attr.initializer)
        ? attr.initializer.expression
        : attr.initializer;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const piece = node.tagName.getText();
      const props = pieces[piece] ?? [];
      const attrOf = (name: string) =>
        node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
      for (const prop of props) {
        const attr = attrOf(prop);
        const value = valueOf(attr);
        if (attr === undefined || value === undefined) continue;
        if (piece === "Button" && attrOf("expanded") !== undefined)
          addToggle(attr, value, valueOf(attrOf("expanded")) ?? null);
        else if (
          piece === "SettingsAction" &&
          ts.isConditionalExpression(unwrap(value)) &&
          ofExpression(value, new Set()).some((t) => t !== null && DISCLOSURE_WORDS.has(t))
        ) {
          addToggle(attr, value, null);
        } else if (disclosurePair(value)) addToggle(attr, value, null);
        else add(attr, ofExpression(value, new Set()));
      }
      // A label handed over in a spread cannot be followed.
      for (const spread of node.attributes.properties.filter(ts.isJsxSpreadAttribute)) {
        const type = checker.getTypeAtLocation(spread.expression);
        if (props.some((prop) => type.getProperty(prop) !== undefined)) add(spread, [null]);
      }
    }
    // A piece's own default label: `more = "Learn More"` in its props.
    if (ts.isFunctionDeclaration(node) && node.name && pieces[node.name.text]) {
      const first = node.parameters[0]?.name;
      if (first && ts.isObjectBindingPattern(first)) {
        for (const element of first.elements) {
          const name = element.name.getText();
          if (element.initializer && pieces[node.name.text]!.includes(name))
            add(element, ofExpression(element.initializer, new Set()));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(file);
  // A label handed over in an object of a listed type: every value given to that property, also as a shorthand.
  for (const file of files) {
    for (const node of file.statements) {
      if (!ts.isInterfaceDeclaration(node) || fields[node.name.text] === undefined) continue;
      for (const member of node.members) {
        if (!ts.isPropertySignature(member) || !fields[node.name.text]!.includes(member.name.getText())) continue;
        if (untypedFor(member)) add(member, [null]);
        for (const given of valuesOf(member)) {
          // A choice between two disclosure words is a toggle here too (a list row's button).
          if (ts.isPropertyAssignment(given) && disclosurePair(given.initializer))
            addToggle(given, given.initializer, null);
          else add(given, ofProperty(given, new Set()));
        }
      }
    }
  }
  return found;
}

/** A program of one file held in memory, beside the real ones, for checking the check. */
function programOf(source: string): { program: ts.Program; file: string } {
  const file = join(ROOT, "virtual", "screen.tsx");
  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    target: ts.ScriptTarget.ES2020,
    noLib: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, version) =>
    name === file ? ts.createSourceFile(name, source, version, true, ts.ScriptKind.TSX) : getSourceFile(name, version);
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
  assert.deepEqual(
    found.map((f) => f.text),
    ["Check again", "X", "Got It", null, "Open in Boxes"],
  );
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
  assert.deepEqual(
    found.map((f) => [f.where.replace(/^.*:/, ""), f.text]),
    [
      ["5", null],
      ["6", "Group: X…"],
      ["7", null],
      ["10", null],
      ["15", null],
      ["15", "Got It"],
      ["16", null],
    ],
  );
});

test("L6: the label check reads a literal given to titleCase or asWritten as written, follows a shorthand, and follows a More line's jump", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string }): null;
    declare function asWritten(name: string): string;
    declare function titleCase(text: string): string;
    interface Row { label: string }
    interface FactJump { label: string; onPress(): void }
    const label = "got it";
    const r1: Row = { label: "Got It" };
    const r2: Row = { label };
    const a = <Button label={asWritten("check again")} />;
    const b = <Button label={titleCase("check again")} />;
    const c = <Button label={r2.label} />;
    declare const name: string;
    const d = <Button label={asWritten(name)} />;
    const open = (tab: string): FactJump => ({ label: tab === "a" ? "open in Boxes" : titleCase(\`Open in \${tab}\`), onPress() {} });
  `);
  const found = labelTexts(program, (name) => name === file).map((f) => [f.where.replace(/^.*:/, ""), f.text]);
  assert.deepEqual(found, [
    ["10", "check again"],
    ["11", "check again"],
    ["12", "Got It"],
    ["12", "got it"],
    ["14", "X"],
    ["15", "open in Boxes"],
    ["15", "X"],
  ]);
});

test("L6: the label check follows a label taken apart from an object to that object's values, and one a piece hands on to where the piece is drawn", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string }): null;
    interface Row { label: string }
    interface RowAction { label: string; onPress(): void }
    const one: Row = { label: "Check again" };
    const two: Row = { label: "Got It" };
    const actionOf = ({ label }: Row): RowAction => ({ label, onPress() {} });
    const a = <Button label={actionOf(one).label} />;
    function DialogButtons({ confirm, back: other }: { confirm: string; back: string }) {
      return <><Button label={confirm} /><Button label={other} /></>;
    }
    const b = <DialogButtons confirm="Delete box" back="x" />;
  `);
  const found = labelTexts(program, (name) => name === file).map((f) => [f.where.replace(/^.*:/, ""), f.text]);
  assert.deepEqual(found, [
    ["8", "Check again"],
    ["8", "Got It"],
    // A prop of a piece that is not listed as a label is one the check cannot follow; the listed one counts where drawn.
    ["10", null],
    ["12", "Delete box"],
    ["7", "Check again"],
    ["7", "Got It"],
  ]);
});

test("L6: every button, toggle and jump label in client/ is in Title Case, and each can be followed to its text", () => {
  const found = labelTexts(clientProgram(), (name) => name.startsWith(CLIENT));
  const texts = new Set(found.map((f) => f.text));
  // The check reaches the labels made in the view models and the texts modules, not only literals at the button.
  // "X" is a label made by `titleCase`, as the jumps that name their tab.
  for (const text of [
    "Set Up Again…",
    "Move to Group…",
    "X",
    "Less",
    "More",
    "Change…",
    "Details",
    "Check Again",
    "Create Box",
    "Show How",
    "Copy the Sentence",
    "Hide Question",
    "Refresh",
  ]) {
    assert.ok(texts.has(text), text);
  }
  assert.deepEqual(
    found.filter((f) => f.text === null).map((f) => f.where),
    [],
    "labels the check cannot follow to their text",
  );
  assert.deepEqual(
    found.filter((f) => f.text !== null && titleCase(f.text) !== f.text).map((f) => `${f.where}: ${f.text}`),
    [],
  );
});

/** Each file's disclosure toggles and the words they show while open, from the label check's findings. */
function openWords(found: readonly Found[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (where: string, words: string) =>
    (out[where.replace(/:\d+$/, "")] ??= []).push(`${where.replace(/^.*:/, "")}: ${words}`);
  const either = new Map<string, Set<string | null>>();
  for (const f of found) {
    if (f.toggle === "open") add(f.where, String(f.text));
    if (f.toggle === "either") either.set(f.where, (either.get(f.where) ?? new Set()).add(f.text));
  }
  // A label from a view model says both words; it must hold Less (the view model's test says when).
  for (const [where, texts] of either) add(where, texts.has("Less") ? "Less" : [...texts].join(" | "));
  return out;
}

test("L6: the toggle check finds each toggle's open word: on its state and in a Paseo settings row", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string; expanded?: boolean }): null;
    declare function SettingsAction(props: { label: string; actionLabel: string }): null;
    const TEXTS = { more: "More", less: "Less", advanced: "Advanced" } as const;
    declare const open: boolean;
    const a = <Button label={open ? TEXTS.less : TEXTS.more} expanded={open} />;
    const b = <Button label={open ? TEXTS.more : TEXTS.advanced} expanded={open} />;
    const c = <SettingsAction label="Single services" actionLabel={open ? "Hide" : "Choose"} />;
    const d = <SettingsAction label="Run" actionLabel={open ? "Running..." : "Run"} />;
  `);
  assert.deepEqual(openWords(labelTexts(program, (name) => name === file)), {
    "virtual/screen.tsx": ["6: Less", "7: More", "8: Hide"],
  });
});

test("L6: the toggle check finds a toggle without expanded, an inverted one and one on another state", () => {
  const { program, file } = programOf(`
    declare function Button(props: { label: string; expanded?: boolean }): null;
    declare const open: boolean;
    declare const collapsed: boolean;
    const a = <Button label={open ? "Hide" : "Show"} />;
    const b = <Button label={!open ? "Less" : "More"} expanded={open} />;
    const c = <Button label={!collapsed ? "Less" : "More"} expanded={!collapsed} />;
    const d = <Button label={collapsed ? "Less" : "More"} expanded={open} />;
    const f = <Button label={open ? "Saving…" : "Save"} />;
    interface RowAction { label: string }
    const g: RowAction = { label: open ? "Hide" : "More" };
    const h: RowAction = { label: open ? "Stop" : "Start" };
  `);
  const found = labelTexts(program, (name) => name === file);
  assert.deepEqual(openWords(found), {
    "virtual/screen.tsx": ["5: Hide", "6: More", "7: Less", "8: null", "11: Hide"],
  });
  // One on another state is a label the check cannot follow.
  assert.deepEqual(
    found.filter((f) => f.text === null).map((f) => f.where.replace(/^.*:/, "")),
    ["8"],
  );
});

test("L6: every disclosure toggle says Less while open, checked in each screen: the Connections sheet's Details and its text too", () => {
  const found = labelTexts(clientProgram(), (name) => name.startsWith(CLIENT));
  const words = openWords(found);
  const lessOnly = Object.fromEntries(
    Object.entries(words).map(([file, list]) => [file, list.map((w) => w.replace(/^\d+: /, ""))]),
  );
  assert.deepEqual(lessOnly, {
    "client/bundle-picker.tsx": ["Less"],
    "client/connections-sheet.tsx": ["Less", "Less"],
  });
  // Closed, a toggle says More, or names what it opens; never a bare Show.
  const closed = new Set(found.filter((f) => f.toggle === "closed").map((f) => f.text));
  assert.deepEqual(
    [...closed].filter((word) => !CLOSED_WORDS.has(word!)),
    [],
  );
});

/**
 * Every text of `source` that reads as "..." or "(s)": its string literals, the text of its templates and its JSX text
 * ("UI texts" in CONTRIBUTING.md: "…" and the plural written out). Code (a spread, a parameter `(s)`) is no text.
 */
function looseTexts(file: string, source: string, pattern = /\.\.\.|\(s\)/): string[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      if (pattern.test(node.text)) {
        const { line } = parsed.getLineAndCharacterOfPosition(node.getStart(parsed));
        found.push(`${file}:${line + 1}: ${node.text.trim()}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

test("F17: the text check finds three dots and a plural in brackets in a literal, a template and JSX text, never in code", () => {
  const source = [
    'const a = "Loading...";',
    "const b = `${n} service(s)`;",
    "const c = <Words>Wait...</Words>;",
    "const d = [...list].map((s) => s);",
    'const e = "Checking…";',
  ].join("\n");
  assert.deepEqual(looseTexts("screen.tsx", source), [
    "screen.tsx:1: Loading...",
    "screen.tsx:2: service(s)",
    "screen.tsx:3: Wait...",
  ]);
});

test("F17: no text of the client writes three dots or a plural in brackets: the ellipsis and the plural written out", () => {
  const found = readdirSync(CLIENT)
    .filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) => looseTexts(`client/${f}`, readFileSync(join(CLIENT, f), "utf8")));
  assert.deepEqual(found, []);
});

/**
 * The props that carry a text field's placeholder (L21); the search field's says what it finds and is left out. A piece
 * that draws a field and hands its caller's placeholder on (`WideField`) stands here too, so each caller's is checked.
 */
const PLACEHOLDER_PROPS: Record<string, readonly string[]> = {
  SettingsInput: ["placeholder"],
  Field: ["placeholder"],
  FieldRow: ["placeholder"],
  TextInput: ["placeholder"],
  WideField: ["placeholder"],
};

/** Each placeholder of `found` that does not read as an example ("e.g. …"), or that cannot be followed to its text. */
const notExamples = (found: readonly Found[]) =>
  found.filter((f) => f.text === null || !/^e\.g\. \S/.test(f.text)).map((f) => `${f.where}: ${f.text}`);

test("L21: the placeholder check follows a placeholder to its text through a texts module and a view model, and one a piece hands on to where the piece is drawn, and finds one without e.g.", () => {
  const { program, file } = programOf(`
    declare function SettingsInput(props: { label: string; placeholder?: string }): null;
    declare function SearchField(props: { placeholder?: string }): null;
    const TEXTS = { port: { placeholder: "e.g. 8787" }, name: { placeholder: "for example: web-shop" } } as const;
    declare const field: "port" | "name";
    const a = <SettingsInput label="Port" placeholder="e.g. 8787" />;
    const b = <SettingsInput label="Name" placeholder={TEXTS[field].placeholder} />;
    const c = <SettingsInput label="ID" placeholder="00000000-0000" />;
    const d = <SearchField placeholder="Find a project" />;
    function WideField({ placeholder }: { placeholder: string }) {
      return <SettingsInput label="Address" placeholder={placeholder} />;
    }
    const e = <WideField placeholder="e.g. http://gw:8080" />;
    const f = <WideField placeholder="http://gw:8080" />;
    function OtherField({ placeholder }: { placeholder: string }) {
      return <SettingsInput label="Address" placeholder={placeholder} />;
    }
  `);
  const found = labelTexts(program, (name) => name === file, PLACEHOLDER_PROPS, {});
  assert.deepEqual(notExamples(found), [
    "virtual/screen.tsx:7: for example: web-shop",
    "virtual/screen.tsx:8: 00000000-0000",
    "virtual/screen.tsx:14: http://gw:8080",
    // A piece not listed that hands a placeholder on is one the check cannot follow.
    "virtual/screen.tsx:16: null",
  ]);
});

test("L21: every placeholder of a text field in client/ reads as an example: e.g. and the example", () => {
  // The field blocks of words.tsx hand their caller's placeholder on; the caller's is checked.
  const blocks = join(CLIENT, "words.tsx");
  const found = labelTexts(
    clientProgram(),
    (name) => name.startsWith(CLIENT) && name !== blocks,
    PLACEHOLDER_PROPS,
    {},
  );
  assert.ok(found.length >= 10, String(found.length));
  assert.deepEqual(notExamples(found), []);
});

/** A text that names what tells more (L19): Learn More anywhere in it, or Details as a whole label. */
const DISCLOSURE_WORD = /Learn More|^\s*Details\s*$/;

test("L19: the word check finds Learn More and Details as a label in a literal, a template and JSX text, and lets other texts pass", () => {
  const source = [
    'const a = "Learn More";',
    "const b = `${DOCS} Learn More`;",
    "const c = <Words>Details</Words>;",
    'const d = "Details";',
    'const e = "Show the details of the box.";',
  ].join("\n");
  assert.deepEqual(looseTexts("screen.tsx", source, DISCLOSURE_WORD), [
    "screen.tsx:1: Learn More",
    "screen.tsx:2: Learn More",
    "screen.tsx:3: Details",
    "screen.tsx:4: Details",
  ]);
});

test("L19: Learn More and Details stand only in DISCLOSURE_TEXTS: no other text of the client says them, LearnMore says them", () => {
  const found = readdirSync(CLIENT)
    .filter((f) => /\.tsx?$/.test(f) && f !== "ui-texts.ts")
    .flatMap((f) => looseTexts(`client/${f}`, readFileSync(join(CLIENT, f), "utf8"), DISCLOSURE_WORD));
  assert.deepEqual(found, []);
  assert.deepEqual(DISCLOSURE_TEXTS, { details: "Details", less: "Less", learnMore: "Learn More" });
  // The folding form says Details while closed and Less while open; the link form says Learn More, read with its subject.
  const folding = jsxIn(functionIn("client/visuals.tsx", "Details")).flatMap((e) => e.children);
  assert.ok(folding.includes("{shown ? DISCLOSURE_TEXTS.less : DISCLOSURE_TEXTS.details}"), folding.join(" "));
  const links = jsxIn(functionIn("client/visuals.tsx", "LearnMore"), "ExternalLink");
  assert.deepEqual(
    links.map((e) => [e.attributes.get("accessibilityLabel"), e.children]),
    [["`${DISCLOSURE_TEXTS.learnMore}: ${props.about}`", ["{DISCLOSURE_TEXTS.learnMore}"]]],
  );
});

/** A text that says whether typed values are saved (L20): only the save line says it. */
const SAVE_WORD = /^\s*(Saved|Not saved yet)\s*$|changes saved|unsaved change/;

test("L20: the save word check finds Saved, Not saved yet and the old words in a literal, a template and JSX text, and lets other texts pass", () => {
  const source = [
    'const a = "Saved";',
    "const b = `You have ${n} unsaved changes`;",
    "const c = <Words>All changes saved</Words>;",
    'const d = "Not saved yet";',
    'const e = "Could not be saved.";',
  ].join("\n");
  assert.deepEqual(
    looseTexts("screen.tsx", source, SAVE_WORD).map((f) => f.replace(/: .*$/, "")),
    ["screen.tsx:1", "screen.tsx:2", "screen.tsx:3", "screen.tsx:4"],
  );
});

test("L20: one save line says whether typed values are saved: its words stand only in SAVE_TEXTS, and Agent Vault, Claude and Messages take SaveLine", () => {
  const found = readdirSync(CLIENT)
    .filter((f) => /\.tsx?$/.test(f) && f !== "ui-texts.ts")
    .flatMap((f) => looseTexts(`client/${f}`, readFileSync(join(CLIENT, f), "utf8"), SAVE_WORD));
  assert.deepEqual(found, []);
  assert.deepEqual([SAVE_TEXTS.saved, SAVE_TEXTS.unsaved], ["Saved", "Not saved yet"]);
  for (const screen of ["settings-screen.tsx", "claude-screen.tsx", "sb-messages-screen.tsx"]) {
    const source = parseSource(screen, readFileSync(join(CLIENT, screen), "utf8"));
    assert.ok(jsxIn(source, "SaveLine").length > 0, screen);
  }
});

test("F16: a pill says one of eleven words, in sentence case; what is fine has none, and whatever doesn't work says Not working", () => {
  assert.deepEqual(PILL_WORDS, [
    "Active",
    "Archived",
    "At limit",
    "Blocked",
    "Busy",
    "Checking",
    "Needs a look",
    "Not checked",
    "Not set up",
    "Not working",
    "Off",
  ]);
  for (const word of PILL_WORDS) assert.equal(word.slice(1), word.slice(1).toLowerCase(), `${word}: sentence case`);
  // The states shared by the tabs, by their tone: a fine one has no pill. The other states of a tab are in its own test.
  const { working, "not-working": broken } = ROUTE_LOOKS;
  assert.deepEqual([working.word, broken.word], [null, "Not working"]);
  // Green is only Active: the account new agents get, one of several, and a part's own state, whose pill the Overview
  // leaves out while the part is fine (`overviewRows`).
  const green = readdirSync(CLIENT)
    .filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) =>
      nodesIn(parseSource(f, readFileSync(join(CLIENT, f), "utf8")))
        .filter(ts.isObjectLiteralExpression)
        .map(
          (node) =>
            new Map(
              node.properties.flatMap((p) =>
                ts.isPropertyAssignment(p) ? [[printed(p.name), printed(p.initializer)] as const] : [],
              ),
            ),
        )
        .filter((of) => of.get("tone") === '"success"')
        .flatMap((of) => [of.get("word"), of.get("pill")])
        .filter((said) => said !== undefined && said !== "null")
        .map((said) => `${f}: ${said}`),
    );
  assert.ok(green.length > 0);
  assert.deepEqual(
    green.filter((said) => !said.endsWith('"Active"')),
    [],
  );
});

test("L8: the number after a section's title never stands alone on a line: it is held to the title's last word, and without anything under it there is none", () => {
  assert.equal(headCount("Customer portal", 13), "Customer portal\u00a0·\u00a013");
  assert.equal(headCount("Customer portal", 0), "Customer portal");
  // Every head with a number is written by it.
  assert.deepEqual(
    [CONNECTION_TEXTS.page.groupTitle, THREADS_TEXTS.section, BOX_TEXTS.groupHead],
    Array(3).fill(headCount),
  );
});

test("F16: every pill takes its word from the list: a word outside it, or any string, does not compile in StatusPill, RoutePill or a view's pill", () => {
  const file = join(CLIENT, "pill-check.tsx");
  const errorsOf = (body: string) => {
    const source = [
      'import type { PluginTheme } from "@getpaseo/plugin";',
      'import { StatusPill, Tile } from "./visuals";',
      'import { RoutePill } from "./route-pill";',
      'import type { RoutePill as Pill } from "./connections-list";',
      'import type { ConnectionState } from "./connection-state";',
      "declare const theme: PluginTheme;",
      "declare const text: string;",
      body,
    ].join("\n");
    const program = clientProgram(new Map([[file, source]]));
    return ts
      .getPreEmitDiagnostics(program, program.getSourceFile(file))
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  };
  assert.deepEqual(errorsOf('export const a = <StatusPill tone="muted" label="Not set up" theme={theme} />;'), []);
  for (const wrong of [
    'export const a = <StatusPill tone="muted" label="Setup needed" theme={theme} />;',
    'export const a = <StatusPill tone="muted" label={text} theme={theme} />;',
    'export const a: Pill = { tone: "muted", word: "Closes starts" };',
    'export const a = <RoutePill pill={{ tone: "muted", word: text }} align="flex-start" theme={theme} />;',
    'export const a: ConnectionState["pill"] = "Setup needed";',
    'export const a = <Tile theme={theme} lines="paseo" icon="X" title="T" line="L" tone="muted" pill="Waits" hint="H" onPress={() => {}} />;',
  ]) {
    assert.notDeepEqual(errorsOf(wrong), [], wrong);
  }
});
