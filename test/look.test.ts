// The one look of every tab (docs/invariants.md, "Look"): the More panel, the summary line, the card radius, the
// account piece, the pill on a phone and the map's count and names, read from the source as the other source checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { MAP, PROJECT_CARD } from "../client/connections-layout";
import { CARD_RADIUS, MORE_LABEL, MORE_LINE, SMALL_RADIUS } from "../client/shapes";
import { CLIENT, clientFile, clientProgram, declaredAt, resolved } from "./client-program";
import { component } from "./connections.fixtures";
import { functionIn, importGraph, initializers, jsx, jsxIn, nodesIn, objectOf, parseSource, printed, returnedJsx } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/** The text size of a row (`BASE` in client/visuals.tsx, which needs React Native and so is read, not imported). */
const BASE = Number(readFileSync(join(ROOT, "client/visuals.tsx"), "utf8").match(/^export const BASE = (\d+);$/m)?.[1]);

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
  assert.ok(labels.some((t) => t.attributes.get("style") === "{ ...label, ...(columns === null ? { width: MORE_LABEL } : { flex: 1, minWidth: 0 }) }"), labels.map((t) => t.attributes.get("style")).join("; "));
  // A hairline in the theme's border between lines, not above the first; every line, wide or stacked, MORE_LINE high.
  assert.deepEqual(initializers(facts, "divider").map(printed), ["index > 0 ? { borderTopWidth: 1, borderTopColor: theme.colors.border } : {}"]);
  const lines = jsxIn(facts, "FactLine");
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.deepEqual([line.attributes.get("jump"), line.attributes.get("theme"), line.attributes.get("spoken")], ["fact.jump", "theme", "spoken"]);
    assert.equal(objectOf(line.values.get("style")).get("minHeight"), "MORE_LINE");
    const around = jsx(line.node.parent);
    assert.deepEqual([around.tag, around.attributes.get("key"), around.attributes.get("style"), around.children], ["View", "fact.label", "divider", ["<FactLine>"]]);
  }
  // Boxes' More (with and without a project) and Connections' More draw it; no tab draws a More line of its own.
  const drawn = (file: string, name: string) => jsxIn(functionIn(file, name), "Facts").map((f) => f.attributes);
  assert.deepEqual(drawn("client/boxes-screen.tsx", "Row"), [new Map([["facts", "row.more.facts"], ["lines", '"strong"'], ["theme", "theme"]])]);
  assert.deepEqual(drawn("client/boxes-screen.tsx", "ProjectFacts"), [new Map([["facts", "all"], ["lines", '"strong"'], ["theme", "theme"]])]);
  assert.equal(drawn("client/connections-screen.tsx", "MoreDetails").length, 1);
  for (const [file, code] of sourcesIn(["client"])) {
    const named = nodesIn(parseSource(file, code)).filter((n) => (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) && n.name !== undefined && n.name.getText() === "MoreLine");
    assert.deepEqual(named.map(printed), [], file);
  }
});

/** The style keys that size a view. */
const SIZE = /^(minHeight|height|maxHeight|width|minWidth|maxWidth|flexBasis)$/;
const MORE_SHAPES = ["MORE_LINE", "MORE_LABEL"];

/**
 * Where a file sizes a view by `MORE_LINE` or `MORE_LABEL`, the shape of a More line: a size style or prop whose value
 * names one, as imported under any name, through a namespace import, or through a const that holds it.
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

/** The client files of the Boxes and Connections screens that draw (`.tsx`), but for the shared pieces. */
const TAB_DRAWINGS = (): string[] =>
  [...new Set([...importGraph("client/boxes-screen.tsx").keys(), ...importGraph("client/connections-screen.tsx").keys()])]
    .filter((file) => file.startsWith("client/") && file.endsWith(".tsx") && file !== "client/visuals.tsx")
    .map((file) => file.slice("client/".length));

test("L1: the More check finds a hand-drawn More line: a view sized as one, a More's lines drawn by hand or handed elsewhere", () => {
  // A view sized by the More line's shapes, however the name reaches it.
  assert.deepEqual(moreSizes("x.tsx", 'import { MORE_LINE } from "./shapes";\nconst a = { minHeight: MORE_LINE };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import { MORE_LABEL as w } from "./shapes";\nconst a = { width: w };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import * as shapes from "./shapes";\nconst a = { width: shapes.MORE_LABEL - 4 };').length, 1);
  assert.deepEqual(moreSizes("x.tsx", 'import { MORE_LINE } from "./shapes";\nconst tall = MORE_LINE;\nconst minHeight = tall;\nconst a = { minHeight };').length, 1);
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

test("L1: no hand-drawn More line: no client file but visuals.tsx sizes a view as a More line, and every More panel in Boxes and Connections is a Facts", () => {
  const sized = sourcesIn(["client"]).filter(([file]) => file !== "client/visuals.tsx").flatMap(([file, code]) => moreSizes(file, code));
  assert.deepEqual(sized, []);
  const program = clientProgram();
  const files = TAB_DRAWINGS();
  for (const file of ["boxes-screen.tsx", "connections-screen.tsx"]) assert.ok(files.includes(file), file);
  assert.deepEqual(morePanels(program, files.map((f) => clientFile(program, f))), []);
  // The two pieces that hand a More's lines on draw them as one Facts each.
  assert.equal(component("ProjectFacts", "boxes-screen.tsx").match(/<Facts\b/g)?.length, 1);
  assert.equal(component("MoreDetails").match(/<Facts\b/g)?.length, 1);
});

test("L2: Boxes' summary line: the counts, Updated, then Refresh as the quiet plain button, never a text link; the tab's own buttons at the end", () => {
  const top = component("TopLine", "boxes-screen.tsx");
  assert.match(
    top,
    /\{view\.updated !== null \? <Text style=\{quiet\}>\{view\.updated\}<\/Text> : null\}\s*<Button kind="plain" label=\{refreshing \? BOX_TEXTS\.refreshing : BOX_TEXTS\.refresh\} disabled=\{refreshing\} onPress=\{onRefresh\} theme=\{theme\} \/>/,
  );
  const at = ["view.counts", "view.updated", "BOX_TEXTS.refresh", 'marginLeft: "auto"'].map((s) => top.indexOf(s));
  assert.ok(at[0]! >= 0 && at.every((place, i) => i === 0 || at[i - 1]! < place), String(at));
  assert.doesNotMatch(top, /textDecorationLine|<Pressable\b|onPress=\{onRefresh\}[^/]*<\/Text>/);
  assert.equal(top.match(/BOX_TEXTS\.refresh\b/g)?.length, 1);
  // The plain button: 14 px, 32 px high, no underline.
  const button = component("Button", "visuals.tsx");
  assert.equal(BASE, 14);
  assert.match(button, /height: 32,/);
  assert.match(button, /<Text numberOfLines=\{1\} style=\{\{ color: colors\.text, fontSize: BASE, lineHeight: BASE_LINE \}\}>/);
  assert.doesNotMatch(button, /textDecorationLine/);
});

/**
 * The radii a style may take, by the declaration a name stands for (not by its text): the card's, the named small
 * shapes, a map node's, a map line's (its thickness, and a corner piece's size), a project card's (`CardShape`'s
 * radius, read from `PROJECT_CARD`), and a pill's 9999.
 */
const RADII = new Set(["shapes.ts:CARD_RADIUS", "connections-layout.ts:MAP.node.radius", "connections-layout.ts:MAP.line.strong", "connections-map.ts:Piece.size"]);
const NAMED_SMALL = /^shapes\.ts:SMALL_RADIUS\.\w+$/;

/**
 * Where a file writes a radius by hand: a `…Radius` style (also under a computed name, as a shorthand, or a prop) whose
 * value does not stand for one of `RADII`, followed with the type checker through imports under any name, consts and
 * the properties of objects that hold a radius, and both sides of a choice.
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
});

test("L8: the map card's count is the count pill, and a project's name on a map node is exactly 14/600", () => {
  const card = component("MapCardView");
  assert.match(card, /<CountPill count=\{card\.chips\.length\} accessibilityLabel=\{card\.count\} theme=\{theme\} \/>/);
  assert.doesNotMatch(card, />\s*\{card\.count\}\s*</);
  // A group's count after its title is the same pill.
  assert.match(component("FoldingSection", "visuals.tsx"), /<CountPill count=\{count\} theme=\{theme\} \/>/);
  // The node's name: one fontSize (BASE, 14), weight 600 but for a service, and nothing spread in to change it.
  const screen = parseSource("connections-screen.tsx", component("MapNodeButton"));
  const named = nodesIn(screen).filter((n): n is ts.JsxElement => ts.isJsxElement(n) && n.openingElement.tagName.getText() === "Text" && n.children.some((c) => c.getText() === "{node.label}"));
  assert.equal(named.length, 1);
  const style = named[0]!.openingElement.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === "style");
  const value = style?.initializer !== undefined && ts.isJsxExpression(style.initializer) ? style.initializer.expression : undefined;
  assert.ok(value !== undefined && ts.isObjectLiteralExpression(value), "the name's style is one object");
  const props = value.properties.map((p) => (ts.isPropertyAssignment(p) ? `${p.name.getText()}: ${p.initializer.getText()}` : p.getText()));
  assert.deepEqual(props.filter((p) => /^(fontSize|fontWeight|\.\.\.)/.test(p)), ["fontSize: BASE", 'fontWeight: node.kind === "service" ? "400" : "600"']);
  assert.equal(BASE, 14);
});
