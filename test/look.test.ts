// The one look of every tab (invariants L1 to L11): the More panel, the summary line, the card radius, the
// account piece, the pill on a phone, the map's count and names and the type scale, read from the source as the other
// source checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { MAP, PROJECT_CARD } from "../client/connections-layout";
import { CARD_RADIUS, MORE_LABEL, MORE_LINE, SMALL_RADIUS } from "../client/shapes";
import { typeScale } from "../client/type-scale";
import { CLIENT, clientFile, clientProgram, declaredAt, resolved } from "./client-program";
import { component } from "./connections.fixtures";
import { childrenOf, commentedOut, functionIn, importGraph, initializers, jsx, jsxIn, nodesIn, objectOf, parseSource, printed, propertyName, returnedJsx } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/** The type scale at Paseo's default Interface size on the web, where a row's text is 14 px. */
const ONE = typeScale(undefined);

test("L1: every More is the one panel: inset by the card's padding, on the card's fill, the label in a MORE_LABEL column, lines MORE_LINE high with a hairline between", () => {
  assert.deepEqual([MORE_LABEL, MORE_LINE], [150, 44]);
  const facts = functionIn("client/visuals.tsx", "Facts");
  // Inside the card, under the tab's card line, inset by the card's padding, and on no fill of its own: the card's shows.
  const panel = returnedJsx(facts);
  assert.deepEqual(
    panel.map((p) => [p.tag, objectOf(p.values.get("style"))]),
    [["View", new Map([["marginHorizontal", "inset"], ["borderTopWidth", "1"], ["borderTopColor", "cardLineColor(theme.colors, lines)"], ["paddingVertical", "2"]])]],
  );
  const fills = nodesIn(facts).filter((n) => (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && /^(backgroundColor|surface0)$/.test(n.text));
  assert.deepEqual(fills.map(printed), []);
  // The label in quiet text; in a column of MORE_LABEL where the card's row has no columns to line up with.
  assert.deepEqual(initializers(facts, "quiet").map(printed), ["strongerColors(theme.colors).quietText"]);
  assert.equal(objectOf(initializers(facts, "label")[0]).get("color"), "quiet");
  const labels = jsxIn(facts, "Text").filter((t) => t.children.join() === "{fact.label}");
  assert.ok(labels.some((t) => t.attributes.get("style") === "{ ...label, ...(columns === null ? { width: moreLabel(scale) } : { flex: 1, minWidth: 0 }) }"), labels.map((t) => t.attributes.get("style")).join("; "));
  assert.deepEqual(initializers(facts, "scale").map(printed), ["typeScale(theme.fontSize)"]);
  // A hairline in the theme's border between lines, not above the first; every line, wide or stacked, MORE_LINE high.
  assert.deepEqual(initializers(facts, "divider").map(printed), ["index > 0 ? { borderTopWidth: 1, borderTopColor: theme.colors.border } : {}"]);
  const lines = jsxIn(facts, "FactLine");
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.deepEqual([line.attributes.get("jump"), line.attributes.get("theme"), line.attributes.get("spoken")], ["fact.jump", "theme", "spoken"]);
    assert.equal(objectOf(line.values.get("style")).get("minHeight"), "MORE_LINE");
    const around = jsx(line.node.parent);
    // Keyed by its own key where labels repeat (a direction's routes), else by its label.
    assert.deepEqual([around.tag, around.attributes.get("key"), around.attributes.get("style"), around.children], ["View", "fact.id ?? fact.label", "divider", ["<FactLine>"]]);
  }
  // Boxes' More (with and without a project) and Connections' More draw it; no tab draws a More line of its own.
  const drawn = (file: string, name: string) => jsxIn(functionIn(file, name), "Facts").map((f) => f.attributes);
  assert.deepEqual(drawn("client/boxes-screen.tsx", "Row"), [new Map([["facts", "row.more.facts"], ["lines", '"strong"'], ["theme", "theme"]])]);
  assert.deepEqual(drawn("client/boxes-screen.tsx", "ProjectFacts"), [new Map([["facts", "all"], ["lines", '"strong"'], ["theme", "theme"]])]);
  assert.equal(drawn("client/connections-screen.tsx", "MoreDetails").length, 1);
  // Scheduled runs: a run's More and the More of a Needs a look row are the same panel, in the strong line.
  assert.deepEqual(drawn("client/sb-runs-screen.tsx", "RunLine"), [new Map([["facts", "facts"], ["lines", '"strong"'], ["theme", "theme"]])]);
  assert.deepEqual(drawn("client/sb-runs-screen.tsx", "LookLine").map((a) => [a.get("lines"), a.get("theme")]), [['"strong"', "theme"]]);
  // Messages: the takeover card's More is the same panel, in the strong line.
  assert.deepEqual(drawn("client/sb-messages-screen.tsx", "TakeoverCard"), [new Map([["facts", "facts"], ["lines", '"strong"'], ["theme", "theme"]])]);
  for (const [file, code] of sourcesIn(["client"])) {
    const named = nodesIn(parseSource(file, code)).filter((n) => (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) && n.name !== undefined && n.name.getText() === "MoreLine");
    assert.deepEqual(named.map(printed), [], file);
  }
});

test("L1: Learn More's row is at least as high as a More line (MORE_LINE, 44 px), as in the sheet, in every tab that has one", () => {
  const learn = functionIn("client/visuals.tsx", "LearnMore");
  const pressable = jsxIn(learn, "Pressable");
  assert.equal(pressable.length, 1);
  const style = pressable[0]!.values.get("style");
  assert.ok(style !== undefined && ts.isArrowFunction(style), "the row's style is a function of the press");
  assert.equal(objectOf(style.body).get("minHeight"), "MORE_LINE");
});

/** The style keys that size a view. */
const SIZE = /^(minHeight|height|maxHeight|width|minWidth|maxWidth|flexBasis)$/;
const MORE_SHAPES = ["MORE_LINE", "MORE_LABEL", "moreLabel"];

/**
 * Where a file sizes a view by `MORE_LINE`, `MORE_LABEL` or `moreLabel` (that width at the type scale), the shape of a
 * More line: a size style or prop whose value names one, as imported under any name, through a namespace import, or
 * through a const that holds it.
 */
function moreSizes(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const local = new Set<string>();
  const namespaces = new Set<string>();
  for (const node of nodesIn(source)) {
    if (ts.isImportSpecifier(node) && MORE_SHAPES.includes((node.propertyName ?? node.name).text)) local.add(node.name.text);
    if (ts.isNamespaceImport(node)) namespaces.add(node.name.text);
  }
  const names = (e: ts.Node) =>
    nodesIn(e).some(
      (n) =>
        (ts.isIdentifier(n) && local.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) ||
        (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && namespaces.has(n.expression.text) && MORE_SHAPES.includes(n.name.text)),
    );
  for (let size = -1; size !== local.size; ) {
    size = local.size;
    for (const node of nodesIn(source)) if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && names(node.initializer)) local.add(node.name.text);
  }
  return nodesIn(source).flatMap((node) => {
    const key = ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) || ts.isJsxAttribute(node) ? node.name.getText().replace(/["']/g, "") : null;
    if (key === null || !SIZE.test(key)) return [];
    const value = ts.isPropertyAssignment(node) ? node.initializer : ts.isShorthandPropertyAssignment(node) ? node.name : ts.isJsxAttribute(node) ? node.initializer : undefined;
    return value !== undefined && names(value) ? [`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`] : [];
  });
}

/** The pieces a More's lines may be handed to: the panel, and the two that draw it in Boxes and Connections. */
const MORE_PIECES = new Set(["Facts", "ProjectFacts", "MoreDetails"]);

/**
 * Where a client file of the Boxes and Connections screens reads a More's lines (Boxes' `MoreView.facts`, a list of
 * `Fact`, Connections' `MoreView`), found by type, other than to hand them to `Facts`, `ProjectFacts` or `MoreDetails`:
 * a const may hold them, a null check may test them, a list of facts may be built from them (a spread, `push`), and
 * `MoreDetails` reads Connections' More to make its facts. Anything else draws a More of its own.
 */
function morePanels(program: ts.Program, files: readonly ts.SourceFile[]): string[] {
  const checker = program.getTypeChecker();
  const boxesFacts = clientFile(program, "boxes-view.ts");
  const factsDecl = nodesIn(boxesFacts).find((n): n is ts.PropertySignature => ts.isPropertySignature(n) && declaredAt(n) === "boxes-view.ts:MoreView.facts");
  assert.ok(factsDecl, "boxes-view.ts declares MoreView.facts");
  const factsType = checker.getTypeAtLocation(factsDecl);
  const nameOf = (type: ts.Type) => {
    const declaration = (type.aliasSymbol ?? type.getSymbol())?.declarations?.[0];
    return declaration === undefined ? null : declaredAt(declaration);
  };
  const isMore = (node: ts.Expression): boolean => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    if (type === factsType || nameOf(type) === "connections-list.ts:MoreView") return true;
    return checker.isArrayType(type) && nameOf(checker.getTypeArguments(type as ts.TypeReference)[0]!) === "visuals.tsx:Fact";
  };
  const naming = (n: ts.Identifier) => {
    const p = n.parent;
    return (
      ((ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && (p as ts.PropertyAccessExpression).name === n) ||
      ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isFunctionDeclaration(p) || ts.isJsxAttribute(p)) && p.name === n) ||
      (ts.isBindingElement(p) && (p.name === n || p.propertyName === n)) ||
      ts.isTypeReferenceNode(p) ||
      ts.isImportSpecifier(p) ||
      ts.isJsxOpeningElement(p) ||
      ts.isJsxSelfClosingElement(p) ||
      ts.isJsxClosingElement(p)
    );
  };
  const inFunction = (node: ts.Node, name: string) => {
    for (let n: ts.Node | undefined = node; n !== undefined; n = n.parent) if (ts.isFunctionDeclaration(n) && n.name?.text === name) return true;
    return false;
  };
  const isNothing = (e: ts.Expression) => e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");
  const allowed = (read: ts.Expression): boolean => {
    let n: ts.Node = read;
    while (ts.isParenthesizedExpression(n.parent) || ts.isNonNullExpression(n.parent) || ts.isAsExpression(n.parent)) n = n.parent;
    const p = n.parent;
    if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) return MORE_PIECES.has(p.parent.parent.parent.tagName.getText());
    if (ts.isVariableDeclaration(p) && p.initializer === n) return true;
    if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(p.operatorToken.kind)) {
      return isNothing(p.left === n ? p.right : p.left);
    }
    if (ts.isSpreadElement(p) && ts.isArrayLiteralExpression(p.parent)) {
      const context = checker.getContextualType(p.parent);
      return context !== undefined && checker.isArrayType(context) && nameOf(checker.getTypeArguments(context as ts.TypeReference)[0]!) === "visuals.tsx:Fact";
    }
    if (ts.isPropertyAccessExpression(p) && p.expression === n) return p.name.text === "push" || inFunction(p, "MoreDetails");
    return false;
  };
  return files.flatMap((file) =>
    nodesIn(file).flatMap((node) => {
      if (!(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) return [];
      if (ts.isIdentifier(node) && naming(node)) return [];
      if (!isMore(node) || allowed(node)) return [];
      // An inner read of a longer one (`row.more` of `row.more.facts`) is the longer one's.
      const p = node.parent;
      if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === node && isMore(p)) return [];
      const where = file.fileName.slice(CLIENT.length + 1);
      return [`${where}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`];
    }),
  );
}

/** The screens whose More panels the check reads: Boxes, Connections, Scheduled runs, Messages and the threads screen. */
const MORE_SCREENS = ["client/boxes-screen.tsx", "client/connections-screen.tsx", "client/sb-runs-screen.tsx", "client/sb-messages-screen.tsx", "client/sb-threads-screen.tsx"];

/** The client files of the screens with a More that draw (`.tsx`), but for the shared pieces. */
const TAB_DRAWINGS = (): string[] =>
  [...new Set(MORE_SCREENS.flatMap((screen) => [...importGraph(screen).keys()]))]
    .filter((file) => file.startsWith("client/") && file.endsWith(".tsx") && file !== "client/visuals.tsx")
    .map((file) => file.slice("client/".length));

test("L1: the More check finds a hand-drawn More line: a view sized as one, a More's lines drawn by hand or handed elsewhere", () => {
  // A view sized by the More line's shapes, however the name reaches it.
  assert.deepEqual(moreSizes("x.tsx", 'import { MORE_LINE } from "./shapes";\nconst a = { minHeight: MORE_LINE };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import { MORE_LABEL as w } from "./shapes";\nconst a = { width: w };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import * as shapes from "./shapes";\nconst a = { width: shapes.MORE_LABEL - 4 };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import { MORE_LINE } from "./shapes";\nconst tall = MORE_LINE;\nconst minHeight = tall;\nconst a = { minHeight };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import { moreLabel as w } from "./shapes";\nconst a = { width: w(scale) };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import * as shapes from "./shapes";\nconst a = { width: shapes.moreLabel(scale) };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import { MORE_GAP } from "./shapes";\nconst a = { width: MORE_GAP };').length, 0);
  // A More's lines drawn by hand in Boxes, or read outside the panel in Connections.
  const read = (file: string) => readFileSync(join(CLIENT, file), "utf8");
  const boxes = read("boxes-screen.tsx");
  const connections = read("connections-screen.tsx");
  const byHand = '<Facts facts={row.more.facts} lines="strong" theme={theme} />';
  assert.ok(boxes.includes(byHand));
  const outside = "<MoreDetails more={card.more}";
  assert.ok(connections.includes(outside));
  const program = clientProgram(
    new Map([
      [join(CLIENT, "boxes-screen.tsx"), boxes.replace(byHand, "<View>{row.more.facts.map((fact) => <Text key={fact.label}>{fact.label}</Text>)}</View>")],
      [join(CLIENT, "connections-screen.tsx"), connections.replace(outside, "<Text>{card.more.account.how}</Text>\n        " + outside)],
    ]),
  );
  const found = morePanels(program, ["boxes-screen.tsx", "connections-screen.tsx"].map((f) => clientFile(program, f)));
  assert.deepEqual(found.map((f) => f.replace(/:\d+:/, ":")), ["boxes-screen.tsx: row.more.facts", "connections-screen.tsx: card.more"]);
});

test("L1: no hand-drawn More line: no client file but visuals.tsx sizes a view as a More line, and every More panel in Boxes, Connections, Scheduled runs, Messages and the threads screen is a Facts", () => {
  const sized = sourcesIn(["client"]).filter(([file]) => file !== "client/visuals.tsx").flatMap(([file, code]) => moreSizes(file, code));
  assert.deepEqual(sized, []);
  const program = clientProgram();
  const files = TAB_DRAWINGS();
  for (const file of ["boxes-screen.tsx", "connections-screen.tsx", "sb-runs-screen.tsx", "sb-messages-screen.tsx", "sb-threads-screen.tsx"]) assert.ok(files.includes(file), file);
  assert.deepEqual(morePanels(program, files.map((f) => clientFile(program, f))), []);
  // The two pieces that hand a More's lines on draw them as one Facts each.
  assert.equal(component("ProjectFacts", "boxes-screen.tsx").match(/<Facts\b/g)?.length, 1);
  assert.equal(component("MoreDetails").match(/<Facts\b/g)?.length, 1);
});

/** Every style key named `key` under `node`, however quoted. */
const styleKeys = (node: ts.Node, key: string) => nodesIn(node).filter((n) => (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && propertyName(n.name) === key);

/**
 * L2's check, on the code of the visuals and the screens that draw a summary line (Boxes, Scheduled runs, the threads
 * screen), or other code (the mutations), read as the compiler parses it (CONTRIBUTING.md, "Known classes"): a comment
 * or a string is no code to it, an attribute or a style key counts by its name and a value as the compiler prints it.
 */
function summaryCheck(visuals: string, screens: ReadonlyMap<string, string>): void {
  const piece = functionIn("client/visuals.tsx", "SummaryLine", visuals);
  // The counts, Updated, then Refresh as the quiet plain button, in one piece while there are counts.
  const counts = nodesIn(piece).filter((n): n is ts.ConditionalExpression => ts.isConditionalExpression(n) && printed(n.condition) === "counts !== null");
  assert.equal(counts.length, 1);
  const trio = childrenOf(counts[0]!.whenTrue);
  assert.deepEqual(trio.children, ["<Text>", "{updated !== null ? <Text style={quiet}>{updated}</Text> : null}", "<Button>"]);
  assert.deepEqual(trio.elements[0]!.children, ["{counts}"]);
  assert.deepEqual(
    [...trio.elements[1]!.attributes],
    [["kind", '"plain"'], ["label", "refreshing ? SUMMARY_TEXTS.refreshing : SUMMARY_TEXTS.refresh"], ["disabled", "refreshing"], ["onPress", "onRefresh"], ["theme", "theme"]],
  );
  // The tab's own buttons after them, at the end of the line.
  const line = jsxIn(piece, "View").filter((v) => v.children[0] === `{${printed(counts[0]!)}}`);
  assert.deepEqual(line.map((v) => v.children.slice(1)), [["<View>"]]);
  assert.equal(objectOf(line[0]!.elements[0]!.values.get("style")).get("marginLeft"), '"auto"');
  assert.deepEqual(line[0]!.elements[0]!.children, ["{children}"]);
  // Never a text link: nothing underlined, nothing pressed but the button, Refresh said once.
  assert.deepEqual(styleKeys(piece, "textDecorationLine").map(printed), []);
  assert.deepEqual(jsxIn(piece).filter((e) => e.tag === "Pressable" || (e.tag === "Text" && e.attributes.has("onPress"))).map((e) => e.tag), []);
  assert.equal(nodesIn(piece).filter((n) => ts.isPropertyAccessExpression(n) && printed(n) === "SUMMARY_TEXTS.refresh").length, 1);
  // Each tab with a summary line draws it with the one piece, once, and says Refresh nowhere else.
  for (const [file, code] of screens) {
    const source = parseSource(file, code);
    assert.equal(jsxIn(source, "SummaryLine").length, 1, file);
    assert.deepEqual(nodesIn(source).filter((n) => ts.isPropertyAccessExpression(n) && /\.(refresh|refreshing)$/.test(printed(n))).map(printed), [], file);
  }
  // In Boxes the groups button and New Box are the tab's own, at the line's end.
  const top = functionIn("client/boxes-screen.tsx", "TopLine", screens.get("client/boxes-screen.tsx"));
  assert.deepEqual(jsxIn(top, "SummaryLine")[0]!.children.length, 2);
  // The plain button: 14 px, 32 px high at Paseo's default size, growing with its text; no underline.
  assert.deepEqual([ONE.base, ONE.px(32)], [14, 32]);
  const button = functionIn("client/visuals.tsx", "Button", visuals);
  assert.deepEqual(initializers(button, "scale").map(printed), ["typeScale(theme.fontSize)"]);
  const pressable = returnedJsx(button);
  const style = pressable[0]?.values.get("style");
  assert.ok(pressable.length === 1 && style !== undefined && ts.isArrowFunction(style), pressable.map((p) => printed(p.node)).join());
  assert.equal(objectOf(style.body).get("height"), "scale.px(32)");
  const label = jsxIn(button, "Text").filter((t) => JSON.stringify(t.children) === '["{label}"]');
  assert.deepEqual(
    label.map((t) => [t.attributes.get("numberOfLines"), [...objectOf(t.values.get("style"))]]),
    [["1", [["color", "colors.text"], ["fontSize", "scale.base"], ["lineHeight", "scale.baseLine"]]]],
  );
  assert.deepEqual(styleKeys(button, "textDecorationLine").map(printed), []);
}

/** The screens that draw a summary line. */
const SUMMARY_SCREENS = ["client/boxes-screen.tsx", "client/sb-runs-screen.tsx", "client/sb-threads-screen.tsx"];
const L2_FILES = (): [string, Map<string, string>] => [
  readFileSync(join(ROOT, "client/visuals.tsx"), "utf8"),
  new Map(SUMMARY_SCREENS.map((file) => [file, readFileSync(join(ROOT, file), "utf8")])),
];

test("L2's check reads code, not text: a rule kept only in a comment and replaced fails it, and so does a summary line drawn by hand", () => {
  const [visuals, screens] = L2_FILES();
  summaryCheck(visuals, screens);
  assert.throws(() => summaryCheck(commentedOut(visuals, "height: scale.px(32),", "height: 32,"), screens), assert.AssertionError);
  const runs = screens.get("client/sb-runs-screen.tsx")!;
  const drawn = "<SummaryLine counts={view.counts}";
  assert.ok(runs.includes(drawn));
  const byHand = new Map(screens).set("client/sb-runs-screen.tsx", runs.replace(drawn, '<Button label={SUMMARY_TEXTS.refresh} onPress={() => undefined} theme={theme} />\n      <View counts={view.counts}'));
  assert.throws(() => summaryCheck(visuals, byHand), assert.AssertionError);
});

test("L2: the summary line of Boxes, Scheduled runs and the threads screen: the counts, Updated, then Refresh as the quiet plain button, never a text link; the tab's own buttons at the end", () => {
  summaryCheck(...L2_FILES());
});

/**
 * The radii a style may take, by the declaration a name stands for (not by its text): the card's, the named small
 * shapes, a map node's, a map line's (its thickness, and a corner piece's size), a project card's (`CardShape`'s
 * radius, read from `PROJECT_CARD`), and a pill's 9999.
 */
const RADII = new Set(["shapes.ts:CARD_RADIUS", "connections-layout.ts:MAP.node.radius", "connections-layout.ts:MAP.line.strong", "connections-map.ts:Piece.size"]);
const NAMED_SMALL = /^shapes\.ts:SMALL_RADIUS\.\w+$/;

/** Whether `call` is the type scale's `px` (`TypeScale.px`, client/type-scale.ts), by the declaration it stands for. */
function isScalePx(checker: ts.TypeChecker, call: ts.CallExpression): boolean {
  const callee = call.expression;
  const symbol = resolved(checker, checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee));
  const declaration = symbol?.declarations?.[0];
  return call.arguments.length === 1 && declaration !== undefined && declaredAt(declaration) === "type-scale.ts:TypeScale.px";
}

/**
 * Where a file writes a radius by hand: a `…Radius` style (also under a computed name, as a shorthand, or a prop) whose
 * value does not stand for one of `RADII`, followed with the type checker through imports under any name, consts and
 * the properties of objects that hold a radius, both sides of a choice, and the type scale's `px` of one (a small
 * shape that grows with the text).
 */
function handRadii(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) ? unwrap(e.expression) : e;
  const symbolOf = (e: ts.Expression) =>
    resolved(checker, checker.getSymbolAtLocation(ts.isPropertyAccessExpression(e) ? e.name : ts.isElementAccessExpression(e) ? e.argumentExpression : e));
  /** What a declaration holds: a const's or a property's value. */
  const valueOf = (d: ts.Declaration): ts.Expression | undefined =>
    ts.isVariableDeclaration(d) && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? d.initializer : ts.isPropertyAssignment(d) ? d.initializer : undefined;
  const rootIs = (e: ts.Expression, at: string, depth: number): boolean => {
    const x = unwrap(e);
    if (depth > 12) return false;
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) return rootIs(x.expression, at, depth + 1);
    const d = ts.isIdentifier(x) ? symbolOf(x)?.declarations?.[0] : undefined;
    if (d === undefined) return false;
    if (declaredAt(d) === at) return true;
    const value = valueOf(d);
    return value !== undefined && rootIs(value, at, depth + 1);
  };
  const fromSymbol = (symbol: ts.Symbol | undefined, access: ts.Expression | null, depth: number): boolean => {
    const d = symbol?.declarations?.[0];
    if (d === undefined || depth > 12) return false;
    const at = declaredAt(d);
    if (at !== null && (RADII.has(at) || NAMED_SMALL.test(at))) return true;
    if (at === "connections-layout.ts:CardShape.radius") {
      return access !== null && (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) && rootIs(access.expression, "connections-layout.ts:PROJECT_CARD", 0);
    }
    const value = valueOf(d);
    return value !== undefined && named(value, depth + 1);
  };
  const named = (e: ts.Expression, depth: number): boolean => {
    const x = unwrap(e);
    if (ts.isNumericLiteral(x)) return x.text === "9999";
    if (ts.isConditionalExpression(x)) return named(x.whenTrue, depth) && named(x.whenFalse, depth);
    if (ts.isCallExpression(x)) return isScalePx(checker, x) && named(x.arguments[0]!, depth);
    if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) return fromSymbol(symbolOf(x), x, depth);
    return false;
  };
  return nodesIn(file).flatMap((node) => {
    let key: string | null = null;
    let ok = true;
    if (ts.isPropertyAssignment(node)) {
      key = ts.isComputedPropertyName(node.name) ? node.name.expression.getText() : node.name.getText();
      if (/Radius/.test(key)) ok = named(node.initializer, 0);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      key = node.name.text;
      if (/Radius/.test(key)) ok = fromSymbol(resolved(checker, checker.getShorthandAssignmentValueSymbol(node)), null, 0);
    } else if (ts.isJsxAttribute(node)) {
      key = node.name.getText();
      const value = node.initializer === undefined ? undefined : ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (/Radius/.test(key)) ok = value !== undefined && named(value, 0);
    }
    if (key === null || !/Radius/.test(key) || ok) return [];
    return [`${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`];
  });
}

/** Each source held as a file of its own beside the client's, in one program, and the radii the check finds in each. */
function radiiIn(bodies: readonly string[]): number[] {
  const imports = 'import { CARD_RADIUS, SMALL_RADIUS } from "./shapes";\nimport { MAP, PROJECT_CARD, type CardShape } from "./connections-layout";\n';
  const files = bodies.map((body, i) => [join(CLIENT, `l3-case-${i}.tsx`), imports + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) => handRadii(program, program.getSourceFile(path)!).length);
}

test("L3: the radius check finds a hand-written radius on a card, a tile or a notice, however it is written", () => {
  const cases: [string, number][] = [
    ["const a = { borderRadius: CARD_RADIUS, b: { borderRadius: 9999 }, c: { borderRadius: SMALL_RADIUS.dot }, d: { borderRadius: MAP.node.radius } };", 0],
    ['const card = PROJECT_CARD[Math.random() > 0.5 ? "compact" : "wide"];\nconst a = { borderRadius: card.radius, b: { borderRadius: PROJECT_CARD.wide.radius } };', 0],
    ["const borderRadius = CARD_RADIUS;\nconst a = { borderRadius, b: { borderTopLeftRadius: true ? CARD_RADIUS : 9999 } };", 0],
    ["const a = { borderRadius: 10 };", 1],
    ["const a = { borderRadius: CARD_RADIUS + 4 };", 1],
    ["const r = 12;\nconst a = { borderRadius: r };", 1],
    ['const a = { borderTopLeftRadius: 12, "borderBottomRightRadius": 3 };', 2],
    ["const a = { ...{ borderRadius: 10 } };", 1],
    ["declare const corner: string;\nconst a = { [`border${corner}Radius`]: 6 };", 1],
    // A shorthand, a look-alike `card.radius` or `piece.size`, another object typed as a project card, and a prop.
    ["const borderRadius = 12;\nconst a = { borderRadius };", 1],
    ["const card = { radius: 12 };\nconst a = { borderRadius: card.radius };", 1],
    ["const piece = { size: 40 };\nconst a = { borderRadius: piece.size };", 1],
    ["const fake: CardShape = { radius: 12, paddingX: 0, paddingY: 0, minHeight: 0 };\nconst a = { borderRadius: fake.radius };", 1],
    ["declare function Image(props: { borderRadius: number }): null;\nconst a = <Image borderRadius={12} />;", 1],
    ['import { CARD_RADIUS as R } from "./shapes";\nconst a = { borderRadius: R, b: { borderRadius: true ? R : 6 } };', 1],
    // A small shape that grows with the text: the type scale's px of a named radius, and nothing else through px.
    ['import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\nconst a = { borderRadius: scale.px(SMALL_RADIUS.mark), b: { borderRadius: typeScale(undefined).px(MAP.node.radius) } };', 0],
    ['import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\nconst a = { borderRadius: scale.px(9) };', 1],
    ['import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\nconst a = { borderRadius: scale.px(SMALL_RADIUS.mark) + 1 };', 1],
    ["const fake = { px: (n: number) => n };\nconst a = { borderRadius: fake.px(SMALL_RADIUS.mark) };", 1],
    ["declare function px(n: number): number;\nconst a = { borderRadius: px(CARD_RADIUS) };", 1],
  ];
  assert.deepEqual(radiiIn(cases.map(([body]) => body)), cases.map(([, n]) => n));
});

test("L3: every card, tile, notice and the map card has the one radius of 8; a project card, a pill and a map node keep their own, small shapes are named", () => {
  assert.equal(CARD_RADIUS, 8);
  assert.deepEqual([PROJECT_CARD.wide.radius, PROJECT_CARD.compact.radius, MAP.node.radius], [22, 20, 18]);
  // A named small shape is small: a dot, a mark (half its 18 px), a radio, a meter's track, a chip, a text field.
  for (const [name, radius] of Object.entries(SMALL_RADIUS)) assert.ok(radius <= 9, name);
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  assert.ok(files.length > 20, String(files.length));
  assert.deepEqual(files.flatMap((file) => handRadii(program, file)), []);
  // The cards, tiles and notices take CARD_RADIUS by name.
  for (const [name, file] of [["AttentionCard", "visuals.tsx"], ["Tile", "visuals.tsx"], ["TileButton", "connections-screen.tsx"], ["MapCardView", "connections-screen.tsx"], ["MapPanel", "connections-screen.tsx"]]) {
    assert.match(component(name!, file), /borderRadius: CARD_RADIUS/, name);
  }
});

/** Each account piece of a client source drawn without its mark: `mark` left out, or given null or undefined. */
function marklessPieces(file: string, code: string): string[] {
  const source = parseSource(file, code);
  return nodesIn(source).flatMap((node) => {
    if (!(ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) || node.tagName.getText() !== "AccountPiece") return [];
    const mark = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === "mark");
    const value = mark?.initializer !== undefined && ts.isJsxExpression(mark.initializer) ? mark.initializer.expression : undefined;
    const none = value === undefined || value.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(value) && value.text === "undefined");
    return none ? [`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`] : [];
  });
}

test("L4: an account's name stands as the account piece, with its mark: the Claude accounts card head, the Boxes fact Claude account and Connections' More", () => {
  assert.match(component("AccountHead", "claude-screen.tsx"), /<AccountPiece mark=\{view\.mark\} name=\{view\.title\} how=\{how\} strong theme=\{theme\} \/>/);
  const facts = component("ProjectFacts", "boxes-screen.tsx");
  assert.match(facts, /value: <AccountPiece mark=\{claude\.mark\} name=\{claude\.title\} how=\{claude\.how\} theme=\{theme\} \/>,/);
  assert.doesNotMatch(facts, /value: claude\.title/);
  const more = component("MoreDetails");
  assert.match(more, /<AccountPiece mark=\{more\.account\.value\.mark\} name=\{more\.account\.value\.name\} how=\{more\.account\.how\} theme=\{theme\} \/>/);
  // No piece anywhere is drawn without its mark; the check finds one, as in Connections' More.
  assert.deepEqual(sourcesIn(["client"]).flatMap(([file, code]) => marklessPieces(file, code)), []);
  const screen = readFileSync(join(CLIENT, "connections-screen.tsx"), "utf8");
  for (const broken of ["mark={null}", "mark={undefined}", ""]) {
    const code = screen.replace("<AccountPiece mark={more.account.value.mark} ", `<AccountPiece ${broken} `);
    assert.notEqual(code, screen);
    assert.equal(marklessPieces("connections-screen.tsx", code).length, 1, broken);
  }
  // The piece draws the mark whenever it has one.
  assert.match(component("AccountPiece", "visuals.tsx"), /\{mark !== null \? <AccountMark mark=\{mark\} theme=\{theme\} \/> : null\}/);
});

test("L5: on a phone a More line, a tile and the Claude account head put the pill at the left, under the text and before the action, never at the right end", () => {
  const facts = component("Facts", "visuals.tsx");
  const stacked = facts.slice(facts.indexOf("if (stacked)"), facts.search(/\n {8}return \(/));
  assert.match(
    stacked,
    /<Text style=\{label\}>\{fact\.label\}<\/Text>\s*\{value\}\s*\{fact\.pill !== undefined \|\| fact\.action !== undefined \? \(\s*<View style=\{\{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 \}\}>\s*\{fact\.pill\}\s*<View style=\{\{ marginLeft: "auto" \}\}>\{fact\.action\}<\/View>/,
  );
  const tile = component("Tile", "visuals.tsx");
  assert.match(tile, /const phone = usePhone\(\);/);
  // Under the line, at the left, on a phone; at the right end only wide.
  assert.match(tile, /\{line\}<\/Text>\s*\{phone \? <View style=\{\{ flexDirection: "row", marginTop: 6 \}\}>\{pillShown\}<\/View> : null\}\s*<\/View>\s*\{phone \? null : pillShown\}/);
  assert.equal(tile.match(/\{pillShown\}|\? null : pillShown/g)?.length, 2);
  // The Claude account card's head: the account piece across the width, then its pills at the left, under it.
  const head = component("AccountHead", "claude-screen.tsx");
  assert.match(head, /const phone = usePhone\(\);/);
  assert.match(head, /flexDirection: phone \? "column" : "row",\s*alignItems: phone \? "flex-start" : "center",/);
  assert.match(
    head,
    /<View style=\{\{ flex: phone \? undefined : 1, minWidth: 0, alignSelf: phone \? "stretch" : "auto" \}\}>\s*<AccountPiece [^>]*\/>\s*<\/View>\s*<View style=\{\{ flexDirection: "row", gap: 6 \}\}>\s*\{view\.active \? <StatusPill [^>]*\/> : null\}\s*<StatusPill [^>]*\/>\s*<\/View>\s*<\/View>/,
  );
  assert.doesNotMatch(head, /marginLeft|flex-end|space-between|row-reverse/);
  // Connections: a More line's route pill is the line's pill (never in its value), at the left where the lines stack;
  // a row of the list by routes takes the width on a phone and puts its pill at the left of its own line.
  const details = functionIn("client/connections-screen.tsx", "MoreDetails");
  const routeFacts = nodesIn(details).filter(ts.isObjectLiteralExpression).map(objectOf).filter((p) => p.has("pill"));
  assert.deepEqual(routeFacts.map((p) => [p.get("pill"), (p.get("value") ?? "").includes("RoutePill")]), [['line.pill === null ? undefined : <RoutePill pill={line.pill} align={compact ? "flex-start" : "flex-end"} theme={theme}/>', false]]);
  const route = functionIn("client/connections-screen.tsx", "RouteLine");
  assert.deepEqual(initializers(route, "phone").map(printed), ["usePhone()"]);
  assert.deepEqual(jsxIn(route, "RoutePill").map((e) => e.attributes.get("align")), ['phone ? "flex-start" : "flex-end"']);
  const holder = jsxIn(route, "View").filter((v) => v.children.includes("<RoutePill>"));
  assert.deepEqual(holder.map((v) => v.attributes.get("style")), ['phone ? { marginRight: "auto" } : {}']);
});

test("L8: the map card's count and a list section's count are the count pill, and a project's name on a map node is exactly the base size (14 at Paseo's default)/600", () => {
  // A section of the list (Projects, an account, a service, Routes): its count is the pill after its title, read as
  // its words ("2 projects"), and what follows the count stays quiet text after the pill.
  const section = functionIn("client/connections-screen.tsx", "ListSection");
  assert.deepEqual(
    jsxIn(section, "CountPill").map((e) => [e.attributes.get("count"), e.attributes.get("accessibilityLabel")]),
    [["section.rows.length", "section.count"]],
  );
  assert.ok(!nodesIn(section).some((n) => ts.isIdentifier(n) && n.text === "countLine"), "no count as plain text");
  const card = component("MapCardView");
  assert.match(card, /<CountPill count=\{card\.chips\.length\} accessibilityLabel=\{card\.count\} theme=\{theme\} \/>/);
  assert.doesNotMatch(card, />\s*\{card\.count\}\s*</);
  // A group's count after its title is the same pill.
  assert.match(component("FoldingSection", "visuals.tsx"), /<CountPill count=\{count\} theme=\{theme\} \/>/);
  // The node's name: one fontSize (the scale's base, 14 at Paseo's default), weight 600 but for a service, and nothing
  // spread in to change it.
  const screen = parseSource("connections-screen.tsx", component("MapNodeButton"));
  const named = nodesIn(screen).filter((n): n is ts.JsxElement => ts.isJsxElement(n) && n.openingElement.tagName.getText() === "Text" && n.children.some((c) => c.getText() === "{node.label}"));
  assert.equal(named.length, 1);
  const style = named[0]!.openingElement.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === "style");
  const value = style?.initializer !== undefined && ts.isJsxExpression(style.initializer) ? style.initializer.expression : undefined;
  assert.ok(value !== undefined && ts.isObjectLiteralExpression(value), "the name's style is one object");
  const props = value.properties.map((p) => (ts.isPropertyAssignment(p) ? `${p.name.getText()}: ${p.initializer.getText()}` : p.getText()));
  assert.deepEqual(props.filter((p) => /^(fontSize|fontWeight|\.\.\.)/.test(p)), ["fontSize: scale.base", 'fontWeight: node.kind === "service" ? "400" : "600"']);
  assert.equal(ONE.base, 14);
});

/** The text sizes `client/visuals.tsx` exported before the type scale; no client file declares or imports one again. */
const REMOVED = ["SMALL", "BASE", "SMALL_LINE", "BASE_LINE", "TITLE", "TITLE_LINE", "NUMBER", "NUMBER_LINE"];

/**
 * Where a client file writes a text size or a line height by hand: a `fontSize` or `lineHeight` (a style key however
 * quoted or computed, a shorthand, a JSX attribute) whose value holds a number other than as the one argument of the
 * type scale's `px` (`TypeScale.px`, found with the type checker by the declaration it stands for), or names one of the
 * removed sizes, followed through the variables it names, in any file, as far as they are written. And where a client
 * file declares one of the removed sizes in `client/visuals.tsx` or imports one from it.
 */
function handTypeSizes(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const at = (node: ts.Node) => `${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`;
  // A name that is not read here: a property's name, a declaration's or an attribute's.
  const naming = (n: ts.Identifier) => {
    const p = n.parent;
    return (
      (ts.isPropertyAccessExpression(p) && p.name === n) ||
      ((ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) || ts.isFunctionDeclaration(p) || ts.isJsxAttribute(p)) && p.name === n) ||
      (ts.isBindingElement(p) && p.propertyName === n)
    );
  };
  const byHand = (value: ts.Node, depth: number): boolean =>
    depth <= 12 &&
    nodesIn(value).some((n) => {
      if (ts.isNumericLiteral(n)) {
        let arg: ts.Node = n;
        while (ts.isParenthesizedExpression(arg.parent)) arg = arg.parent;
        return !(ts.isCallExpression(arg.parent) && arg.parent.arguments[0] === arg && isScalePx(checker, arg.parent));
      }
      if (!ts.isIdentifier(n) || naming(n)) return false;
      if (REMOVED.includes(n.text)) return true;
      const symbol = ts.isShorthandPropertyAssignment(n.parent) ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n);
      // A removed size imported under another name.
      const imported = symbol?.declarations?.[0];
      if (imported !== undefined && ts.isImportSpecifier(imported) && REMOVED.includes((imported.propertyName ?? imported.name).text)) return true;
      const declaration = resolved(checker, symbol)?.declarations?.[0];
      return declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined && byHand(declaration.initializer, depth + 1);
    });
  const found: string[] = [];
  for (const node of nodesIn(file)) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && /\/visuals$/.test(node.moduleSpecifier.text)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) for (const s of bindings.elements) if (REMOVED.includes((s.propertyName ?? s.name).text)) found.push(at(s));
    }
    if (file.fileName.endsWith("/visuals.tsx") && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && REMOVED.includes(node.name.text)) found.push(at(node));
    let key: string | null = null;
    let value: ts.Node | undefined;
    if (ts.isPropertyAssignment(node)) [key, value] = [propertyName(node.name), node.initializer];
    else if (ts.isShorthandPropertyAssignment(node)) [key, value] = [node.name.text, node.name];
    else if (ts.isJsxAttribute(node)) [key, value] = [propertyName(node.name), node.initializer];
    if (key !== null && /^(fontSize|lineHeight)$/.test(key) && value !== undefined && byHand(value, 0)) found.push(at(node));
  }
  return found;
}

/** Each source held as a file of its own beside the client's, in one program, and what the type size check finds in each. */
function typeSizesIn(bodies: readonly string[]): string[][] {
  const imports = 'import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\n';
  const files = bodies.map((body, i) => [join(CLIENT, `l10-case-${i}.tsx`), imports + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) => handTypeSizes(program, program.getSourceFile(path)!).map((f) => f.replace(/^[^:]*:\d+: /, "")));
}

test("L10: the type size check finds a text size or line height written by hand, however it is written", () => {
  const cases: [string, string[]][] = [
    ["const a = { fontSize: 12 };", ["fontSize: 12"]],
    ['const a = { "lineHeight": 18, ["fontSize"]: 12 };', ['"lineHeight": 18', '["fontSize"]: 12']],
    ["const a = { fontSize: scale.small + 1, lineHeight: scale.px(19) + 1 };", ["fontSize: scale.small + 1", "lineHeight: scale.px(19) + 1"]],
    ["declare const odd: boolean;\nconst a = { fontSize: odd ? scale.small : 12 };", ["fontSize: odd ? scale.small : 12"]],
    ["const fontSize = 13;\nconst big = 28;\nconst a = { fontSize, b: { fontSize: big } };", ["fontSize", "fontSize: big"]],
    ["const a = { ...{ lineHeight: 18 } };", ["lineHeight: 18"]],
    ["declare function Label(props: { fontSize: number }): null;\nconst a = <Label fontSize={12} />;", ["fontSize={12}"]],
    ["const a = { fontSize: scale.px(10 + 1) };", ["fontSize: scale.px(10 + 1)"]],
    // A px that is not the type scale's, and a removed size by its name.
    ["const fake = { px: (n: number) => n };\nconst a = { fontSize: fake.px(12) };", ["fontSize: fake.px(12)"]],
    ["declare function px(n: number): number;\nconst a = { fontSize: px(12) };", ["fontSize: px(12)"]],
    ['import { SMALL as S } from "./visuals";\nconst a = { fontSize: S };', ["SMALL as S", "fontSize: S"]],
    ["declare const BASE: number;\nconst a = { fontSize: BASE };", ["fontSize: BASE"]],
    // The scale's sizes, and px of a size at scale 1, through a const or a new scale; a comment or a string is no code.
    [
      'declare const theme: { fontSize?: import("@getpaseo/plugin").PluginFontSizes };\nconst label = { fontSize: scale.smallPlus, lineHeight: scale.smallLine };\nconst a = { ...label, fontSize: scale.px(10), lineHeight: typeScale(theme.fontSize).px((16)) };\n// fontSize: 12\nconst b = "fontSize: 12";',
      [],
    ],
  ];
  assert.deepEqual(typeSizesIn(cases.map(([body]) => body)), cases.map(([, found]) => found));
});

test("L10: every text size and line height in client/ comes from the type scale of Paseo's Interface size, and the old fixed sizes are gone", () => {
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  assert.ok(files.length > 20, String(files.length));
  assert.deepEqual(files.flatMap((file) => handTypeSizes(program, file)), []);
  // The pieces and screens that draw text read the scale from the theme they are given, so they redraw at a new size.
  for (const file of ["visuals.tsx", "boxes-screen.tsx", "connections-screen.tsx", "sb-runs-screen.tsx", "sb-messages-screen.tsx", "sb-threads-screen.tsx"]) {
    const code = readFileSync(join(CLIENT, file), "utf8");
    assert.ok(code.includes("typeScale(theme.fontSize)"), file);
    assert.ok(nodesIn(parseSource(file, code)).some((n) => ts.isPropertyAssignment(n) && propertyName(n.name) === "fontSize"), file);
  }
});

/**
 * Where a client file gives a text field a height that does not grow with its text: a `height` or `minHeight` of a
 * `TextInput`'s style or of the style of the element that holds it, that holds a number or a name of a fixed one
 * outside the type scale's `px` (`TypeScale.px`, by the declaration it stands for). A style is followed with the type
 * checker through spreads, both sides of a choice, a style returned by a function of the press state, a const and a
 * function that returns one (`fieldStyle`); a name of a number through the variables it names. Anything inside `px`
 * grows.
 */
function fixedFieldHeights(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const at = (node: ts.Node) => `${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`;
  const declarationOf = (n: ts.Node) => resolved(checker, checker.getSymbolAtLocation(n))?.declarations?.[0];
  const fixed = (value: ts.Node, depth: number): boolean => {
    if (depth > 12) return false;
    if (ts.isCallExpression(value) && isScalePx(checker, value)) return false;
    if (ts.isNumericLiteral(value)) return true;
    if (ts.isIdentifier(value) && !(ts.isPropertyAccessExpression(value.parent) && value.parent.name === value)) {
      const declaration = declarationOf(value);
      if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) return fixed(declaration.initializer, depth + 1);
    }
    return ts.forEachChild(value, (child) => fixed(child, depth) || undefined) ?? false;
  };
  const styles = (value: ts.Node | undefined, depth: number): ts.ObjectLiteralExpression[] => {
    if (value === undefined || depth > 12) return [];
    if (ts.isParenthesizedExpression(value) || ts.isJsxExpression(value)) return styles(value.expression, depth);
    if (ts.isObjectLiteralExpression(value)) return [value, ...value.properties.flatMap((p) => (ts.isSpreadAssignment(p) ? styles(p.expression, depth + 1) : []))];
    if (ts.isConditionalExpression(value)) return [...styles(value.whenTrue, depth + 1), ...styles(value.whenFalse, depth + 1)];
    if (ts.isArrayLiteralExpression(value)) return value.elements.flatMap((e) => styles(e, depth + 1));
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isFunctionDeclaration(value)) {
      const body = value.body;
      if (body === undefined) return [];
      if (!ts.isBlock(body)) return styles(body, depth + 1);
      return nodesIn(body).flatMap((n) => (ts.isReturnStatement(n) ? styles(n.expression, depth + 1) : []));
    }
    if (ts.isIdentifier(value) || ts.isCallExpression(value)) {
      const declaration = declarationOf(ts.isCallExpression(value) ? value.expression : value);
      if (declaration === undefined) return [];
      if (ts.isVariableDeclaration(declaration)) return styles(declaration.initializer, depth + 1);
      if (ts.isFunctionDeclaration(declaration)) return styles(declaration, depth + 1);
    }
    return [];
  };
  const found: string[] = [];
  for (const field of jsxIn(file, "TextInput")) {
    const holder = field.node.parent;
    const held = ts.isJsxElement(holder) ? jsx(holder).values.get("style") : undefined;
    for (const style of [...styles(field.values.get("style"), 0), ...styles(held, 0)]) {
      for (const p of style.properties) {
        const key = p.name === undefined ? null : propertyName(p.name);
        const value = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
        if ((key === "height" || key === "minHeight") && value !== undefined && fixed(value, 0) && !found.includes(at(p))) found.push(at(p));
      }
    }
  }
  return found;
}

/** Each source held as a file of its own beside the client's, in one program, and what the field height check finds in each. */
function fieldHeightsIn(bodies: readonly string[]): string[][] {
  const imports = 'import { View } from "react-native";\nimport { TextInput } from "@getpaseo/plugin/client/ui";\nimport { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\n';
  const files = bodies.map((body, i) => [join(CLIENT, `l10-field-${i}.tsx`), imports + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) => fixedFieldHeights(program, program.getSourceFile(path)!).map((f) => f.replace(/^[^:]*:\d+: /, "")));
}

test("L10: the field height check finds a text field whose height does not grow with its text, however its style is written", () => {
  const cases: [string, string[]][] = [
    ["const a = <View style={{ height: 34 }}><TextInput style={{ fontSize: scale.base }} /></View>;", ["height: 34"]],
    ['const a = <TextInput style={{ "minHeight": 36 }} />;', ['"minHeight": 36']],
    ["function field() {\n  return { height: 36, fontSize: scale.base };\n}\nconst a = <TextInput style={{ ...field(), flex: 1 }} />;", ["height: 36"]],
    ["const H = 36;\nconst style = { height: H };\nconst a = <TextInput style={style} />;", ["height: H"]],
    ["declare const odd: boolean;\nconst a = <TextInput style={odd ? { height: scale.px(36) } : { height: 36 + 0 }} />;", ["height: 36 + 0"]],
    ["const a = <View style={({ pressed }: { pressed: boolean }) => ({ height: pressed ? 34 : 35 })}><TextInput /></View>;", ["height: pressed ? 34 : 35"]],
    // Through the type scale's px, also of a name; a px that is not the scale's does not grow; a comment is no code.
    ["const H = 36;\nconst a = <View style={{ height: scale.px(34) }}><TextInput style={{ height: scale.px(H), minHeight: typeScale(undefined).px(H + 2) }} /></View>;\n// height: 34", []],
    ["const fake = { px: (n: number) => n };\nconst a = <TextInput style={{ height: fake.px(36) }} />;", ["height: fake.px(36)"]],
  ];
  assert.deepEqual(fieldHeightsIn(cases.map(([body]) => body)), cases.map(([, found]) => found));
});

test("L10: every text field in client/ grows with its text: its height and its holder's come from the type scale", () => {
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  assert.deepEqual(files.flatMap((file) => fixedFieldHeights(program, file)), []);
  // The fields the check read (their parents set by the checker): the search and the Boxes dialogs'.
  assert.ok(files.reduce((sum, file) => sum + jsxIn(file, "TextInput").length, 0) >= 5);
});

/** Pieces a person can press or focus. */
const LIVE = new Set(["Button", "MoreToggle", "Pressable", "Switch", "Toggle", "TextInput"]);

/**
 * The sizers handed to `WordSlot` in `code` of `file` that a person could press or focus: every element of a piece in
 * `LIVE` without a bare `disabled`, found in the `sizers` expression and in every const of the file it names, however
 * deep (a list of pieces, an arrow that draws one).
 */
function liveSizers(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const consts = new Map<string, ts.Node[]>();
  for (const n of nodesIn(source)) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined) consts.set(n.name.text, [...(consts.get(n.name.text) ?? []), n.initializer]);
  }
  const found: string[] = [];
  for (const slot of jsxIn(source, "WordSlot")) {
    const sizers = slot.values.get("sizers");
    if (sizers === undefined) continue;
    const seen = new Set<string>();
    const reach = (node: ts.Node): ts.Node[] =>
      nodesIn(node).flatMap((n) => {
        if (!ts.isIdentifier(n) || seen.has(n.text) || !consts.has(n.text)) return [n];
        seen.add(n.text);
        return [n, ...consts.get(n.text)!.flatMap(reach)];
      });
    for (const n of reach(sizers)) {
      if (!ts.isJsxElement(n) && !ts.isJsxSelfClosingElement(n)) continue;
      const element = jsx(n);
      if (LIVE.has(element.tag) && element.attributes.get("disabled") !== "true") found.push(`${file}: ${printed(n)}`);
    }
  }
  return found;
}

test("a WordSlot's sizers are hidden on the web (aria-hidden), on iOS and on Android, and none of them can be pressed or focused", () => {
  const hidden = initializers(functionIn("client/visuals.tsx", "WordSlot"), "hidden");
  assert.equal(hidden.length, 1);
  const keys = objectOf(hidden[0]);
  assert.deepEqual(
    ["accessibilityElementsHidden", "importantForAccessibility", "aria-hidden", "pointerEvents"].map((name) => keys.get(name)),
    ["true", '"no-hide-descendants" as const', "true", '"none" as const'],
  );
  const files = sourcesIn(["client"]).filter(([file]) => file.endsWith(".tsx"));
  assert.deepEqual(files.flatMap(([file, code]) => liveSizers(file, code)), []);
  // The check finds a live button among the sizers, also drawn by an arrow the slot's list calls.
  const shape = `const t = (o: boolean) => <MoreToggle open={o} onPress={f} />;\nconst x = <WordSlot sizers={[t(false)]} shown={null} align="flex-end" />;\n`;
  assert.equal(liveSizers("client/x.tsx", shape).length, 1);
  assert.deepEqual(liveSizers("client/x.tsx", shape.replace("<MoreToggle open={o}", "<MoreToggle disabled open={o}")), []);
});

// L11: the soft transitions. One home moves a value (client/soft.tsx, with client/motion.ts's length and curve);
// the five places use it, and each part that opens keeps its spacing inside, so closing ends without a jump.

const ANIMATED_MOVES = /^(timing|spring|decay|parallel|sequence|stagger|loop|delay)$/;
const readClient = (file: string) => readFileSync(join(ROOT, file), "utf8");

/**
 * Where `code` (the file `file`) starts an Animated move or names React Native's Easing or LayoutAnimation, each as
 * `file: code`. Animated counts under its own name, an import under another, a namespace import's `.Animated` and a
 * const that holds one of these; a move counts as a property, by a quoted key, or destructured from it.
 */
function movesIn(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const animated = new Set(["Animated"]);
  for (const n of nodesIn(source)) {
    if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === "Animated") animated.add(n.name.text);
    if (ts.isNamespaceImport(n)) animated.add(`${n.name.text}.Animated`);
  }
  const consts = nodesIn(source).filter((n): n is ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.Expression } => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined);
  for (let grown = true; grown; ) {
    grown = false;
    for (const c of consts) {
      if (!animated.has(printed(c.initializer)) || animated.has(c.name.text)) continue;
      animated.add(c.name.text);
      grown = true;
    }
  }
  const isAnimated = (e: ts.Expression) => animated.has(printed(e));
  return nodesIn(source).flatMap((n) => {
    if (ts.isPropertyAccessExpression(n) && ANIMATED_MOVES.test(n.name.text) && isAnimated(n.expression)) return [`${file}: ${printed(n)}`];
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && ANIMATED_MOVES.test(n.argumentExpression.text) && isAnimated(n.expression)) return [`${file}: ${printed(n)}`];
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer !== undefined && isAnimated(n.initializer)) {
      const moves = n.name.elements.some((e) => {
        const key = e.propertyName ?? e.name;
        return !ts.isObjectBindingPattern(key) && !ts.isArrayBindingPattern(key) && ANIMATED_MOVES.test(propertyName(key) ?? "");
      });
      return moves ? [`${file}: ${printed(n)}`] : [];
    }
    if (ts.isIdentifier(n) && (n.text === "Easing" || n.text === "LayoutAnimation")) return [`${file}: ${n.text}`];
    return [];
  });
}

/** What opens each SoftPart under `node`, in source order. */
const softParts = (node: ts.Node) => jsxIn(node, "SoftPart").map((p) => p.attributes.get("open"));

/** Parts under `node` drawn only while `flag` holds or does not (`flag ? <…> : …`, `flag && <…>`): opened at once. */
function shownOnlyWhen(node: ts.Node, flag: string): string[] {
  const conditions = new Set([flag, `!${flag}`]);
  const isJsx = (e: ts.Expression): boolean => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e);
  };
  return nodesIn(node).flatMap((n) => {
    if (ts.isConditionalExpression(n) && conditions.has(printed(n.condition)) && (isJsx(n.whenTrue) || isJsx(n.whenFalse))) return [printed(n).slice(0, 80)];
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && conditions.has(printed(n.left)) && isJsx(n.right)) return [printed(n).slice(0, 80)];
    return [];
  });
}

/**
 * Each element of `code` (the file `file`) that holds a SoftPart and spaces its children with a gap, as `file: <Tag
 * style>`. The style is followed through a const of the file, a spread, a key of an object (`StyleSheet.create`'s
 * too), a list, both sides of a choice and the right of `&&`; a key counts however it is quoted.
 */
function softPartsInGaps(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const consts = new Map<string, ts.Expression[]>();
  for (const n of nodesIn(source)) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined) consts.set(n.name.text, [...(consts.get(n.name.text) ?? []), n.initializer]);
  }
  const objects = (value: ts.Expression | undefined, depth: number): ts.ObjectLiteralExpression[] => {
    if (value === undefined || depth > 12) return [];
    if (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) return objects(value.expression, depth);
    if (ts.isObjectLiteralExpression(value)) return [value, ...value.properties.flatMap((p) => (ts.isSpreadAssignment(p) ? objects(p.expression, depth + 1) : []))];
    if (ts.isArrayLiteralExpression(value)) return value.elements.flatMap((e) => objects(e, depth + 1));
    if (ts.isConditionalExpression(value)) return [...objects(value.whenTrue, depth + 1), ...objects(value.whenFalse, depth + 1)];
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return objects(value.right, depth + 1);
    if (ts.isIdentifier(value)) return (consts.get(value.text) ?? []).flatMap((v) => objects(v, depth + 1));
    if (ts.isCallExpression(value) && printed(value.expression) === "StyleSheet.create") return objects(value.arguments[0], depth + 1);
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const key = ts.isPropertyAccessExpression(value) ? value.name.text : ts.isStringLiteralLike(value.argumentExpression) ? value.argumentExpression.text : null;
      return objects(value.expression, depth + 1).flatMap((o) =>
        o.properties.flatMap((p) => (ts.isPropertyAssignment(p) && propertyName(p.name) === key ? objects(p.initializer, depth + 1) : [])),
      );
    }
    return [];
  };
  const gapped = (style: ts.Expression | undefined) =>
    objects(style, 0).some((o) => o.properties.some((p) => p.name !== undefined && /^(gap|rowGap)$/.test(propertyName(p.name) ?? "")));
  return jsxIn(source).flatMap((element) =>
    element.elements.some((child) => child.tag === "SoftPart") && gapped(element.values.get("style")) ? [`${file}: <${element.tag} style={${element.attributes.get("style")}}>`] : [],
  );
}

test("L11: the soft transitions have one home: only client/soft.tsx moves a value, with client/motion.ts's length and curve, and Reduce Motion turns it off", () => {
  assert.deepEqual(sourcesIn(["client"]).flatMap(([file, code]) => movesIn(file, code)), ["client/soft.tsx: Animated.timing"]);
  const soft = parseSource("client/soft.tsx", readClient("client/soft.tsx"));
  const timing = nodesIn(soft).find((n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "Animated.timing");
  assert.ok(timing, "client/soft.tsx: Animated.timing(value, config)");
  const config = objectOf(timing.arguments[1]);
  assert.deepEqual([...config.keys()].sort(), ["duration", "easing", "toValue", "useNativeDriver"]);
  assert.equal(config.get("easing"), "motionEasing");
  assert.equal(config.get("useNativeDriver"), "false");
  // The move is the one client/motion.ts works out (test/motion.test.ts checks it): its end and its length.
  assert.equal(config.get("toValue"), "move.toValue");
  assert.equal(config.get("duration"), "move.duration");
  assert.deepEqual(initializers(soft, "move").map(printed), ["glideFrom(now, target, reduced || still)"]);
  const calls = nodesIn(soft).filter(ts.isCallExpression).map(printed);
  assert.ok(calls.some((c) => c.startsWith("AccessibilityInfo.isReduceMotionEnabled(")), "reads Reduce Motion");
  assert.ok(calls.some((c) => c.startsWith('AccessibilityInfo.addEventListener("reduceMotionChanged"')), "follows a change of Reduce Motion");
  // A part on its way closed is neither reached nor read: hidden on iOS, Android and the web.
  const hidden = jsxIn(soft).filter((e) => e.attributes.has("accessibilityElementsHidden"));
  assert.ok(hidden.length > 0 && hidden.every((e) => e.attributes.has("importantForAccessibility") && e.attributes.has("aria-hidden")), "a closing part is hidden from screen readers");
});

test("L11: the move check finds a move however it is reached: destructured, by a quoted key, under an import alias or a namespace, and LayoutAnimation", () => {
  const cases: [string, string[]][] = [
    ['import { Animated } from "react-native";\nconst { timing } = Animated;\n', ["client/a.tsx: { timing } = Animated"]],
    ['import { Animated } from "react-native";\nconst { spring: glide } = Animated;\n', ["client/a.tsx: { spring: glide } = Animated"]],
    ['import { Animated } from "react-native";\nAnimated["timing"](v, c).start();\n', ['client/a.tsx: Animated["timing"]']],
    ['import { Animated as A } from "react-native";\nA.timing(v, c).start();\n', ["client/a.tsx: A.timing"]],
    ['import * as RN from "react-native";\nRN.Animated.decay(v, c).start();\n', ["client/a.tsx: RN.Animated.decay"]],
    ['import { Animated } from "react-native";\nconst Moves = Animated;\nMoves.sequence([]).start();\n', ["client/a.tsx: Moves.sequence"]],
    ['import { LayoutAnimation as L } from "react-native";\nL.easeInEaseOut();\n', ["client/a.tsx: LayoutAnimation"]],
    // A value and a view that moves are no move of their own; a comment or a string is no code.
    ['import { Animated as A } from "react-native";\nconst v = new A.Value(0);\nconst w = <A.View style={{ opacity: v }} />;\n// A.timing\nconst s = "LayoutAnimation";\n', []],
  ];
  for (const [code, found] of cases) {
    assert.deepEqual(movesIn("client/a.tsx", code), found, code);
    // The same file reaching Animated.event or Keyboard instead, neither of which moves: nothing found.
    const still = code.replace(/\b(timing|spring|decay|sequence)\b/g, "event").replaceAll("LayoutAnimation", "Keyboard");
    assert.deepEqual(movesIn("client/a.tsx", still), [], still);
  }
});

test("L11: a Boxes row's More and its Advanced open and close as a SoftPart, not at once", () => {
  const row = functionIn("client/boxes-screen.tsx", "Row");
  assert.deepEqual(softParts(row), ["open", "advanced"]);
  assert.deepEqual(shownOnlyWhen(row, "open"), []);
  assert.deepEqual(shownOnlyWhen(row, "advanced"), []);
});

test("L11: an own group of the Boxes tab opens and closes softly, the folding sections of Scheduled runs and the threads screen at once", () => {
  const folding = functionIn("client/visuals.tsx", "FoldingSection");
  assert.deepEqual(
    jsxIn(folding, "SoftPart").map((p) => [p.attributes.get("open"), p.attributes.get("still")]),
    [["!collapsed", "!soft"]],
  );
  assert.deepEqual(shownOnlyWhen(folding, "collapsed"), []);
  const softOf = (file: string) => jsxIn(parseSource(file, readClient(file)), "FoldingSection").map((s) => s.attributes.get("soft") ?? "none");
  assert.deepEqual(softOf("client/boxes-screen.tsx"), ["true"]);
  assert.deepEqual(softOf("client/sb-runs-screen.tsx"), ["none"]);
  assert.deepEqual(softOf("client/sb-threads-screen.tsx"), ["none"]);
});

test("L11: the Agent Vault tab's Connection settings open and close as a SoftPart, not at once", () => {
  const source = parseSource("client/settings-screen.tsx", readClient("client/settings-screen.tsx"));
  assert.deepEqual(softParts(source), ["setupOpen"]);
  assert.deepEqual(shownOnlyWhen(source, "setupOpen"), []);
});

test("L11: on the Connections map a node's highlight and dimming and each line's strength fade with the shared move", () => {
  const file = "client/connections-screen.tsx";
  const glides = (fn: ts.Node) => nodesIn(fn).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "useGlide").map(printed);
  const node = functionIn(file, "MapNodeButton");
  assert.equal(glides(node).length, 2, `the node's dimming and its highlight: ${glides(node).join(", ")}`);
  // No longer set at once: a dimmed node's opacity and a selected node's edge colour.
  const atOnce = nodesIn(node)
    .filter((n): n is ts.PropertyAssignment => ts.isPropertyAssignment(n) && /^(opacity|borderColor)$/.test(propertyName(n.name) ?? ""))
    .map(printed)
    .filter((p) => /node\.(dimmed|selected)/.test(p));
  assert.deepEqual(atOnce, []);
  assert.equal(jsxIn(functionIn(file, "MapLines"), "MapLine").length, 1, "MapLines draws each line as a MapLine");
  assert.equal(glides(functionIn(file, "MapLine")).length, 1, "a line's strength fades");
});

test("L11: the gap check finds a SoftPart in a container that spaces its children with a gap", () => {
  const code = 'const A = ({ a }: { a: boolean }) => (\n  <View style={{ padding: 4, gap: 8 }}>\n    <Text>x</Text>\n    <SoftPart open={a}>\n      <Text>y</Text>\n    </SoftPart>\n  </View>\n);\n';
  assert.deepEqual(softPartsInGaps("client/a.tsx", code), ["client/a.tsx: <View style={{ padding: 4, gap: 8 }}>"]);
  assert.deepEqual(softPartsInGaps("client/a.tsx", code.replace("gap: 8", "marginTop: 8")), []);
});

test("L11: the gap check finds a gap however the container's style is written: a const, a spread, a StyleSheet entry, a list, a quoted key", () => {
  const part = '    <SoftPart open={a}>\n      <Text>y</Text>\n    </SoftPart>\n';
  const at = (style: string) => `const A = ({ a }: { a: boolean }) => (\n  <View style={${style}}>\n${part}  </View>\n);\n`;
  const cases: [string, string, string][] = [
    // [the styles the file declares, the container's style, the finding]
    ["const box = { padding: 4, gap: 8 };\n", "box", "client/a.tsx: <View style={box}>"],
    ["const box = { padding: 4, rowGap: 8 };\n", "{ ...box, margin: 0 }", "client/a.tsx: <View style={{ ...box, margin: 0 }}>"],
    ['const styles = StyleSheet.create({ row: { padding: 4, gap: 8 } });\n', "styles.row", "client/a.tsx: <View style={styles.row}>"],
    ["const box = { padding: 4 };\nconst spaced = { ...box, gap: 8 };\n", "[box, a ? spaced : null]", "client/a.tsx: <View style={[box, a ? spaced : null]}>"],
    ['const box = { padding: 4, "gap": 8 };\n', "box", "client/a.tsx: <View style={box}>"],
  ];
  for (const [styles, style, finding] of cases) {
    const code = styles + at(style);
    assert.deepEqual(softPartsInGaps("client/a.tsx", code), [finding], code);
    // The same file with the gap turned into a margin: nothing found.
    assert.deepEqual(softPartsInGaps("client/a.tsx", code.replace(/(["']?)(gap|rowGap)\1:/, "marginTop:")), [], code);
  }
});

test("L11: no SoftPart stands in a container with a gap, so closing ends without a jump: the spacing is inside the part", () => {
  const files = sourcesIn(["client"]);
  assert.ok(files.flatMap(([file, code]) => jsxIn(parseSource(file, code), "SoftPart")).length >= 4, "the four parts that open: More, Advanced, an own group, Connection settings");
  assert.deepEqual(files.flatMap(([file, code]) => softPartsInGaps(file, code)), []);
});
