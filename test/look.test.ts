// The one look of every tab (invariants L1 to L28): the More panel, the summary line, the card radius, the
// account piece, the pill on a phone, the map's count and names, the type scale and the one list, read from the source
// as the other source checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import type { ReactElement } from "react";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import {
  BUTTON_HEIGHT,
  CARD_RADIUS,
  controlSizing,
  MORE_BLEED,
  MORE_CHEVRON,
  MORE_LABEL,
  MORE_LINE,
  PILL_TRACK,
  ROW,
  ROW_PADDING,
  SMALL_RADIUS,
  SPACE,
  TARGET,
} from "../client/shapes";
import { typeScale } from "../client/type-scale";
import { spokenLine } from "../client/ui-texts";
import type { Fact } from "../client/visuals";
import { CLIENT, clientFile, clientProgram, declaredAt, resolved } from "./client-program";
import { component } from "./connections.fixtures";
import {
  childrenOf,
  commentedOut,
  drawnIn,
  functionIn,
  holderOf,
  importGraph,
  initializers,
  jsx,
  jsxIn,
  mounted,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  propertyName,
  returnedJsx,
  type Drawn,
} from "./source-code";
import { ROOT, sourcesIn } from "./sources";
import { themeColorsAt } from "./theme-colors-check";

/** The type scale at Paseo's default Interface size on the web, where a row's text is 14 px. */
const ONE = typeScale(undefined);

test("L1: every More is the one panel: inset by the card's padding, on the card's fill, the label in a MORE_LABEL column, lines MORE_LINE high with a hairline between", () => {
  assert.deepEqual([MORE_LABEL, MORE_LINE], [150, 44]);
  const facts = functionIn("client/visuals.tsx", "Facts");
  // Inside the card, under a faint line, inset by the card's padding, and on no fill of its own: the card's shows.
  const panel = returnedJsx(facts);
  assert.deepEqual(
    panel.map((p) => [p.tag, objectOf(p.values.get("style"))]),
    [
      [
        "View",
        new Map([
          ["marginHorizontal", "inset"],
          ["...line", ""],
          ["paddingVertical", "2"],
        ]),
      ],
    ],
  );
  const fills = nodesIn(facts).filter(
    (n) => (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && /^(backgroundColor|surface0)$/.test(n.text),
  );
  assert.deepEqual(fills.map(printed), []);
  // The label in quiet text, in a column of MORE_LABEL in every tab.
  assert.deepEqual(initializers(facts, "quiet").map(printed), ["strongerColors(theme.colors).quietText"]);
  assert.equal(objectOf(initializers(facts, "label")[0]).get("color"), "quiet");
  const labels = jsxIn(facts, "Text").filter((t) => t.children.join() === "{fact.label}");
  assert.ok(
    labels.some((t) => t.attributes.get("style") === "{ ...label, width: moreLabel(scale) }"),
    labels.map((t) => t.attributes.get("style")).join("; "),
  );
  assert.deepEqual(initializers(facts, "scale").map(printed), ["typeScale(theme.fontSize)"]);
  // The same faint line between lines, not above the first, that of the card around it (L7); every line, wide or
  // stacked, MORE_LINE high.
  assert.deepEqual(initializers(facts, "line").map(printed), ["cardDivider(theme, useContext(CardLinesContext))"]);
  assert.deepEqual(initializers(facts, "divider").map(printed), ["index > 0 ? line : {}"]);
  const lines = jsxIn(facts, "FactLine");
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.deepEqual(
      [line.attributes.get("jump"), line.attributes.get("theme"), line.attributes.get("spoken")],
      ["fact.jump", "theme", "spoken"],
    );
    assert.equal(objectOf(line.values.get("style")).get("minHeight"), "MORE_LINE");
    const around = jsx(line.node.parent);
    // Keyed by its own key where labels repeat (a direction's routes), else by its label.
    assert.deepEqual(
      [around.tag, around.attributes.get("key"), around.attributes.get("style"), around.children],
      ["View", "fact.id ?? fact.label", "divider", ["<FactLine>"]],
    );
  }
  // Boxes' More (with and without a project) draws it; no tab draws a More line of its own.
  const drawn = (file: string, name: string) => jsxIn(functionIn(file, name), "Facts").map((f) => f.attributes);
  const panelOf = (lines: string, theme = "theme") => [
    new Map([
      ["facts", lines],
      ["theme", theme],
    ]),
  ];
  assert.deepEqual(drawn("client/boxes-screen.tsx", "Opened"), panelOf("row.facts"));
  assert.deepEqual(drawn("client/project-sheet.tsx", "Sheet"), [
    ...panelOf("facts"),
    ...panelOf("newAgents(account, theme)"),
  ]);
  // Scheduled runs: what a schedule's row opens, with something to look at or without; Messages: what works, and the
  // faint line over each line of Settings, a panel without a fact.
  assert.deepEqual(drawn("client/sb-runs-screen.tsx", "RunFacts"), panelOf("facts"));
  assert.deepEqual(drawn("client/sb-messages-screen.tsx", "Messages"), panelOf("facts"));
  assert.deepEqual(drawn("client/sb-messages-screen.tsx", "Lines"), panelOf("[]"));
  for (const [file, code] of sourcesIn(["client"])) {
    const named = nodesIn(parseSource(file, code)).filter(
      (n) =>
        (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) &&
        n.name !== undefined &&
        n.name.getText() === "MoreLine",
    );
    assert.deepEqual(named.map(printed), [], file);
  }
});

test("L1: the Details row is at least as high as a More line (MORE_LINE, 44 px), as in the sheet, in every tab that has one", () => {
  const learn = functionIn("client/visuals.tsx", "Details");
  const pressable = jsxIn(learn, "Pressable");
  assert.equal(pressable.length, 1);
  const style = pressable[0]!.values.get("style");
  assert.ok(style !== undefined && ts.isArrowFunction(style), "the row's style is a function of the press");
  assert.equal(objectOf(style.body).get("minHeight"), "MORE_LINE");
});

test("L1: a More line that leads to another tab is pressed as a whole, read with its label, its value and the tab it opens, and shows only a chevron at its right end", () => {
  // Each jump's label names its tab in Title Case, through openIn, whichever tab draws the line.
  const jumps = [...sourcesIn(["client"])].flatMap(([file, code]) =>
    nodesIn(parseSource(file, code))
      .filter(ts.isPropertyAssignment)
      .filter((p) => propertyName(p.name) === "jump" && ts.isObjectLiteralExpression(p.initializer))
      .map((p) => [file, objectOf(p.initializer).get("label"), objectOf(p.parent).get("label")]),
  );
  assert.deepEqual(jumps, [
    ["client/queue-screen.tsx", "CONNECTION_TEXTS.openIn(T.facts.openIn)", "T.facts.account"],
    ["client/sb-runs-screen.tsx", 'CONNECTION_TEXTS.openIn("connections")', "RUNS_TEXTS.facts.setUpBy"],
  ]);
  assert.equal(CONNECTION_TEXTS.openIn("connections"), "Open in Connections");

  // The line, in Facts: one component draws every line, a button as a whole where it leads to a tab, with the raised
  // surface while pressed; the chevron, in its own column at the line's right end, is an icon with no words.
  const facts = functionIn("client/visuals.tsx", "Facts");
  const factLines = jsxIn(facts, "FactLine");
  assert.deepEqual(
    factLines.map((l) => [l.attributes.get("jump"), l.attributes.get("theme"), l.values.has("style")]),
    [
      ["fact.jump", "theme", true],
      ["fact.jump", "theme", true],
    ],
  );
  assert.deepEqual(initializers(facts, "chevron").map(printed), [
    "fact.jump !== undefined ? <JumpChevron color={quiet} scale={scale}/> : null",
  ]);
  const jumpLabel = nodesIn(facts).filter(
    (n) =>
      (ts.isPropertyAccessExpression(n) && n.name.text === "label" && /\bjump$/.test(printed(n.expression))) ||
      (ts.isElementAccessExpression(n) &&
        ts.isStringLiteralLike(n.argumentExpression) &&
        n.argumentExpression.text === "label" &&
        /\bjump$/.test(printed(n.expression))),
  );
  assert.deepEqual([...jumpLabel.map(printed), ...jsxIn(facts, "Pressable").map((p) => p.tag)], []);
  const line = functionIn("client/visuals.tsx", "FactLine");
  const plain = nodesIn(line).filter(ts.isIfStatement);
  assert.deepEqual(
    plain.map((i) => printed(i.expression)),
    ["jump === undefined"],
  );
  const [own, pressed] = returnedJsx(line);
  assert.deepEqual([own?.tag, own?.attributes, own?.children], ["View", new Map([["style", "frame"]]), ["{children}"]]);
  assert.ok(
    own !== undefined && nodesIn(plain[0]!.thenStatement).includes(own.node),
    "the line without a jump is the if's",
  );
  assert.deepEqual(
    [pressed?.tag, pressed?.attributes],
    [
      "Pressable",
      new Map([
        ["accessibilityRole", '"button"'],
        ["accessibilityLabel", "spoken"],
        ["onPress", "jump.onPress"],
        ["style", '({ pressed }) => ({ ...frame, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })'],
      ]),
    ],
  );
  // The fill reaches past the text at both sides and the padding takes it back, so a line's text stands where that of a
  // line without a jump does, in every tab at the panel's default inset, the rows' own padding.
  assert.deepEqual(
    initializers(line, "frame").map((frame) => objectOf(frame)),
    [
      new Map([
        ["...style", ""],
        ["marginHorizontal", "-MORE_BLEED"],
        ["paddingHorizontal", "MORE_BLEED"],
      ]),
    ],
  );
  assert.deepEqual([MORE_BLEED, MORE_CHEVRON], [8, 14]);
  assert.match(facts.parameters.map(printed).join(), /inset = ROW_PADDING/);
  const chevron = functionIn("client/visuals.tsx", "JumpChevron");
  const column = returnedJsx(chevron);
  assert.deepEqual(
    column.map((c) => [c.tag, objectOf(c.values.get("style")), c.elements.map((e) => [e.tag, e.attributes])]),
    [
      [
        "View",
        new Map([
          ["width", "scale.px(MORE_CHEVRON)"],
          ["alignItems", '"flex-end"'],
        ]),
        [
          [
            "Icon",
            new Map([
              ["name", '"ChevronRight"'],
              ["size", "scale.base"],
              ["color", "color"],
            ]),
          ],
        ],
      ],
    ],
  );
  assert.equal(column[0]!.children.length, 1);
  assert.deepEqual(jsxIn(chevron, "Text").length, 0);

  // In Facts the value wraps inside its own box, which grows; a wide line itself never wraps: the value, its pill,
  // an action that does something here, then the chevron, at the line's right end.
  const flexWraps = (node: ts.Node) =>
    nodesIn(node)
      .filter((n) => ts.isPropertyAssignment(n) && propertyName(n.name) === "flexWrap")
      .map(printed);
  const values = initializers(facts, "value");
  assert.equal(values.length, 1);
  const valueBox = objectOf(jsx(values[0]).values.get("style"));
  assert.deepEqual(
    ["flex", "minWidth", "flexDirection", "flexWrap"].map((name) => valueBox.get(name)),
    ["stacked ? undefined : 1", "0", '"row"', '"wrap"'],
  );
  assert.deepEqual(flexWraps(values[0]!), ['flexWrap: "wrap"']);
  // The wide line is what each fact's line returns after the stacked one, at the end of the map's function.
  const stackedIf = nodesIn(facts).filter(
    (n): n is ts.IfStatement => ts.isIfStatement(n) && printed(n.expression) === "stacked",
  );
  assert.equal(stackedIf.length, 1);
  const block = stackedIf[0]!.parent;
  assert.ok(ts.isBlock(block));
  const after = block.statements.slice(block.statements.indexOf(stackedIf[0]!) + 1);
  assert.ok(after.length === 1 && ts.isReturnStatement(after[0]!), after.map(printed).join());
  const wide = jsx((after[0] as ts.ReturnStatement).expression);
  assert.deepEqual(flexWraps(wide.node), []);
  assert.deepEqual([wide.tag, wide.children], ["View", ["<FactLine>"]]);
  const wideLine = wide.elements[0]!;
  assert.deepEqual(wideLine.children, ["<Text>", "<View>"]);
  const [labelText, valuesBox] = wideLine.elements;
  assert.deepEqual(valuesBox!.children, ["{value}", "{fact.pill}", "{fact.action}", "{chevron}"]);
  // The label takes the label column every tab's More has, the values the rest up to the right end.
  assert.equal(labelText!.attributes.get("style"), "{ ...label, width: moreLabel(scale) }");
  assert.equal(
    valuesBox!.attributes.get("style"),
    '{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: MORE_GAP}',
  );
  // On a phone the chevron stays at the line's right end, after the label, the value and the pill's line.
  const stacked = nodesIn(stackedIf[0]!.thenStatement).filter(ts.isReturnStatement);
  assert.equal(stacked.length, 1);
  const stackedLine = jsx(stacked[0]!.expression).elements;
  assert.deepEqual(
    stackedLine.map((l) => [l.tag, l.children]),
    [["FactLine", ["<View>", "{chevron}"]]],
  );
});

test("L1: a More line that leads to another tab says its label, its value and the tab it opens, wide and stacked alike", () => {
  const jump = { label: CONNECTION_TEXTS.openIn("connections"), onPress() {} };
  // A value drawn as a piece says the words it carries, a text says itself; one that ends a sentence by itself
  // ("Checking…", a sentence with its stop) gets no second stop.
  const piece = {} as ReactElement;
  const said: [string, string][] = [
    ["You, in Paseo", "Set up by: You, in Paseo. Open in Connections"],
    ["Work, the active account", "Set up by: Work, the active account. Open in Connections"],
    ["Checking…", "Set up by: Checking… Open in Connections"],
    [
      "An agent of Alpha. Delete it in Connections.",
      "Set up by: An agent of Alpha. Delete it in Connections. Open in Connections",
    ],
  ];
  for (const [words, line] of said) {
    assert.equal(spokenLine({ label: "Set up by", value: words, jump }), line);
    assert.equal(spokenLine({ label: "Set up by", value: piece, spoken: words, jump }), line);
  }
  // Without a jump the line leads nowhere, and says so to nobody.
  assert.equal(spokenLine({ label: "Set up by", value: "You, in Paseo" }), "Set up by: You, in Paseo");

  // Facts works the text out once per line, with spokenLine, and the wide and the stacked line both say it.
  const facts = functionIn("client/visuals.tsx", "Facts");
  assert.deepEqual(initializers(facts, "spoken").map(printed), ["spokenLine(fact)"]);
  const factLines = jsxIn(facts, "FactLine");
  assert.equal(factLines.length, 2);
  for (const line of factLines)
    assert.deepEqual([line.attributes.get("jump"), line.attributes.get("spoken")], ["fact.jump", "spoken"]);
  // The pressed line is read as that text, and nothing else in it is read apart from it.
  const pressables = jsxIn(functionIn("client/visuals.tsx", "FactLine"), "Pressable");
  assert.equal(pressables.length, 1);
  assert.equal(pressables[0]!.attributes.get("accessibilityLabel"), "spoken");
});

test("L1: a More line whose value is a piece cannot lead to another tab without its spoken value: the type needs it", () => {
  const piece = {} as ReactElement;
  const jump = { label: "Open in Boxes", onPress() {} };
  const lines: Fact[] = [
    { label: "Box", value: "Running", jump },
    { label: "Box", value: piece, spoken: "Running", jump },
    { label: "Box", value: piece },
  ];
  // @ts-expect-error a piece with a jump and no spoken value would be read as the tab alone
  const silent: Fact = { label: "Box", value: piece, jump };
  assert.equal(silent.label, "Box");
  assert.deepEqual(lines.map(spokenLine), ["Box: Running. Open in Boxes", "Box: Running. Open in Boxes", "Box"]);
});

test("the search field shows focus on its round edge, not as a square outline inside it", () => {
  const search = component("SearchField", "words.tsx");
  // The input itself draws no outline on the web ...
  assert.match(search, /<TextInput[^]*?style=\{\{[^}]*outlineWidth: 0[^}]*\}\}/);
  // ... the round field does, while the input has focus.
  assert.match(search, /onFocus=\{\(\) => setFocused\(true\)\}/);
  assert.match(search, /onBlur=\{\(\) => setFocused\(false\)\}/);
  assert.match(search, /borderColor: focused \? theme\.colors\.foreground : themeLineColor\(theme\.colors\)/);
  assert.match(search, /outlineWidth: focused \? 1 : 0/);
});

test("L26: the web announces what is open and what is closed: whatever tells a native reader so by accessibilityState says it by aria-expanded too", () => {
  // React Native Web drops `accessibilityState`; it makes aria-expanded of the aria prop alone.
  const given = ({ node }: { node: ts.Node }) =>
    printed((ts.isJsxElement(node) ? node.openingElement : (node as ts.JsxSelfClosingElement)).attributes);
  const silent = sourcesIn(["client"]).flatMap(([file, code]) =>
    jsxIn(parseSource(file, code))
      .filter((element) => /accessibilityState[^>]*\bexpanded\b/.test(given(element)))
      .filter((element) => !/aria-expanded/.test(given(element)))
      .map((element) => `${file}: ${element.tag}`),
  );
  assert.deepEqual(silent, []);
});

test("the web announces what is selected and what is checked: a switch of several sets aria-selected, a toggle, a choice and a row's tick aria-checked, as native gets accessibilityState", () => {
  // React Native Web makes no aria-selected and no aria-checked of accessibilityState; it does of the aria prop.
  const toggle = component("Segments", "visuals.tsx");
  // A tab is where aria-selected belongs: the switch is a tab list.
  assert.match(toggle, /accessibilityRole="tablist"/);
  assert.match(toggle, /accessibilityRole="tab"/);
  assert.match(toggle, /aria-selected=\{on\}/);
  assert.match(toggle, /accessibilityState=\{\{ selected: on \}\}/);
  // Every radio, checkbox and switch the client draws says so.
  const checked = sourcesIn(["client"]).flatMap(([file, code]) =>
    jsxIn(parseSource(file, code))
      .filter(({ attributes }) => /\bchecked\b/.test(attributes.get("accessibilityState") ?? ""))
      .map(({ attributes }) => [attributes.get("accessibilityRole"), attributes.get("aria-checked")]),
  );
  assert.deepEqual(checked.map(String).sort(), ['"checkbox",tick.on', '"radio",chosen', '"switch",on']);
});

/** The piece a More's lines may be handed to: the panel. */
const MORE_PIECES = new Set(["Facts"]);

/**
 * Where a client file of the screens with a More reads a More's lines (Boxes' `BoxRow.facts`, a list of `Fact`), found
 * by type, other than to hand them to `Facts`: a const may hold them, a null check may test them, their
 * number may be read and a list of facts may be built from them (a spread, `push`). Anything else draws a More of its own.
 */
function morePanels(program: ts.Program, files: readonly ts.SourceFile[]): string[] {
  const checker = program.getTypeChecker();
  const boxesFacts = clientFile(program, "boxes-view.ts");
  const factsDecl = nodesIn(boxesFacts).find(
    (n): n is ts.PropertySignature => ts.isPropertySignature(n) && declaredAt(n) === "boxes-view.ts:BoxRow.facts",
  );
  assert.ok(factsDecl, "boxes-view.ts declares BoxRow.facts");
  const factsType = checker.getTypeAtLocation(factsDecl);
  const nameOf = (type: ts.Type) => {
    const declaration = (type.aliasSymbol ?? type.getSymbol())?.declarations?.[0];
    return declaration === undefined ? null : declaredAt(declaration);
  };
  const isMore = (node: ts.Expression): boolean => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    if (type === factsType) return true;
    return (
      checker.isArrayType(type) && nameOf(checker.getTypeArguments(type as ts.TypeReference)[0]!) === "visuals.tsx:Fact"
    );
  };
  const naming = (n: ts.Identifier) => {
    const p = n.parent;
    return (
      ((ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && (p as ts.PropertyAccessExpression).name === n) ||
      ((ts.isVariableDeclaration(p) ||
        ts.isParameter(p) ||
        ts.isPropertyAssignment(p) ||
        ts.isPropertySignature(p) ||
        ts.isFunctionDeclaration(p) ||
        ts.isJsxAttribute(p)) &&
        p.name === n) ||
      (ts.isBindingElement(p) && (p.name === n || p.propertyName === n)) ||
      ts.isTypeReferenceNode(p) ||
      ts.isImportSpecifier(p) ||
      ts.isJsxOpeningElement(p) ||
      ts.isJsxSelfClosingElement(p) ||
      ts.isJsxClosingElement(p)
    );
  };
  const isNothing = (e: ts.Expression) =>
    e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");
  const allowed = (read: ts.Expression): boolean => {
    let n: ts.Node = read;
    while (ts.isParenthesizedExpression(n.parent) || ts.isNonNullExpression(n.parent) || ts.isAsExpression(n.parent))
      n = n.parent;
    const p = n.parent;
    if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent))
      return MORE_PIECES.has(p.parent.parent.parent.tagName.getText());
    if (ts.isVariableDeclaration(p) && p.initializer === n) return true;
    if (
      ts.isBinaryExpression(p) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(p.operatorToken.kind)
    ) {
      return isNothing(p.left === n ? p.right : p.left);
    }
    if (ts.isSpreadElement(p) && ts.isArrayLiteralExpression(p.parent)) {
      const context = checker.getContextualType(p.parent);
      return (
        context !== undefined &&
        checker.isArrayType(context) &&
        nameOf(checker.getTypeArguments(context as ts.TypeReference)[0]!) === "visuals.tsx:Fact"
      );
    }
    return ts.isPropertyAccessExpression(p) && p.expression === n && ["push", "length"].includes(p.name.text);
  };
  return files.flatMap((file) =>
    nodesIn(file).flatMap((node) => {
      if (!(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)))
        return [];
      if (ts.isIdentifier(node) && naming(node)) return [];
      if (!isMore(node) || allowed(node)) return [];
      // An inner read of a longer one (`card.more` of `card.more.account`) is the longer one's.
      const p = node.parent;
      if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === node && isMore(p))
        return [];
      const where = file.fileName.slice(CLIENT.length + 1);
      return [`${where}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`];
    }),
  );
}

/** The screens whose More panels the check reads: Boxes, Queue, a box's files and snapshots, Connections, Scheduled runs, Messages and the threads screen. */
const MORE_SCREENS = [
  "client/boxes-screen.tsx",
  "client/queue-screen.tsx",
  "client/box-files-screen.tsx",
  "client/snapshots-screen.tsx",
  "client/connections-page.tsx",
  "client/sb-runs-screen.tsx",
  "client/sb-messages-screen.tsx",
  "client/sb-threads-screen.tsx",
];

/** The client files of the screens with a More that draw (`.tsx`), but for the shared pieces. */
const TAB_DRAWINGS = (): string[] =>
  [...new Set(MORE_SCREENS.flatMap((screen) => [...importGraph(screen).keys()]))]
    .filter((file) => file.startsWith("client/") && file.endsWith(".tsx") && file !== "client/visuals.tsx")
    .map((file) => file.slice("client/".length));

test("L1: the More check finds a More's lines drawn by hand or handed elsewhere", () => {
  // A More's lines drawn by hand in Boxes, or one of them read beside the panel.
  const boxes = readFileSync(join(CLIENT, "boxes-screen.tsx"), "utf8");
  const byHand = "<Facts facts={row.facts} theme={theme} />";
  assert.ok(boxes.includes(byHand));
  const outside = "{facts.length > 0 ? <Facts facts={facts} theme={theme} /> : null}";
  const sheet = readFileSync(join(CLIENT, "project-sheet.tsx"), "utf8");
  assert.ok(sheet.includes(outside));
  const program = clientProgram(
    new Map([
      [
        join(CLIENT, "boxes-screen.tsx"),
        boxes.replace(byHand, "<View>{row.facts.map((fact) => <Text key={fact.label}>{fact.label}</Text>)}</View>"),
      ],
      [join(CLIENT, "project-sheet.tsx"), sheet.replace(outside, "<Text>{facts[0]?.label}</Text>\n      " + outside)],
    ]),
  );
  const found = morePanels(program, [
    clientFile(program, "boxes-screen.tsx"),
    clientFile(program, "project-sheet.tsx"),
  ]);
  assert.deepEqual(
    found.map((f) => f.replace(/:\d+:/, ":")),
    ["boxes-screen.tsx: row.facts", "project-sheet.tsx: facts"],
  );
});

test("L1: no hand-drawn More line: every More panel in Boxes, Connections, Scheduled runs, Messages and the threads screen is a Facts", () => {
  const program = clientProgram();
  const files = TAB_DRAWINGS();
  for (const file of [
    "boxes-screen.tsx",
    "connections-page.tsx",
    "sb-runs-screen.tsx",
    "sb-messages-screen.tsx",
    "sb-threads-screen.tsx",
  ])
    assert.ok(files.includes(file), file);
  assert.deepEqual(
    morePanels(
      program,
      files.map((f) => clientFile(program, f)),
    ),
    [],
  );
  // A project's sheet draws the lines of a box, shared over two of its rows, as one Facts, and its account as another.
  assert.ok(files.includes("project-sheet.tsx"));
  assert.equal(component("Sheet", "project-sheet.tsx").match(/<Facts\b/g)?.length, 2);
});

/** Every style key named `key` under `node`, however quoted. */
const styleKeys = (node: ts.Node, key: string) =>
  nodesIn(node).filter(
    (n) => (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && propertyName(n.name) === key,
  );

/**
 * L2's check, on the code of the visuals and of the screens that say in a section's head how old they are (Messages,
 * Scheduled runs, the threads screen), or other code (the mutations), read as the compiler parses it
 * (docs/classes/pattern-source-checks.md): a comment or a string is no code to it, an attribute or a style key counts by
 * its name and a value as the compiler prints it.
 */
function summaryCheck(visuals: string, screens: ReadonlyMap<string, string>): void {
  const piece = functionIn("client/visuals.tsx", "SummaryLine", visuals);
  // The counts, Updated, then Refresh as the quiet plain button, in one piece while there are counts.
  const counts = nodesIn(piece).filter(
    (n): n is ts.ConditionalExpression => ts.isConditionalExpression(n) && printed(n.condition) === "counts !== null",
  );
  assert.equal(counts.length, 1);
  const trio = childrenOf(counts[0]!.whenTrue);
  assert.deepEqual(trio.children, [
    "<Text>",
    "{updated !== null ? <Text style={quiet}>{updated}</Text> : null}",
    "<Button>",
  ]);
  assert.deepEqual(trio.elements[0]!.children, ["{counts}"]);
  assert.deepEqual(
    [...trio.elements[1]!.attributes],
    [
      ["label", "refreshing ? SUMMARY_TEXTS.refreshing : SUMMARY_TEXTS.refresh"],
      ["disabled", "refreshing"],
      ["onPress", "onRefresh"],
      ["theme", "theme"],
    ],
  );
  // The tab's own buttons after them, at the end of the line.
  const line = jsxIn(piece, "View").filter((v) => v.children[0] === `{${printed(counts[0]!)}}`);
  assert.deepEqual(
    line.map((v) => v.children.slice(1)),
    [["<View>"]],
  );
  assert.equal(objectOf(line[0]!.elements[0]!.values.get("style")).get("marginLeft"), '"auto"');
  assert.deepEqual(line[0]!.elements[0]!.children, ["{children}"]);
  // Never a text link: nothing underlined, nothing pressed but the button, Refresh said once.
  assert.deepEqual(styleKeys(piece, "textDecorationLine").map(printed), []);
  assert.deepEqual(
    jsxIn(piece)
      .filter((e) => e.tag === "Pressable" || (e.tag === "Text" && e.attributes.has("onPress")))
      .map((e) => e.tag),
    [],
  );
  assert.equal(
    nodesIn(piece).filter((n) => ts.isPropertyAccessExpression(n) && printed(n) === "SUMMARY_TEXTS.refresh").length,
    1,
  );
  // No screen draws it: each says how old it is and reads again in the head of its first section, once, and says
  // neither anywhere else.
  for (const [file, code] of screens) {
    const source = parseSource(file, code);
    assert.equal(jsxIn(source, "SummaryLine").length, 0, file);
    assert.deepEqual(
      jsxIn(source, "Section").map((section) => section.attributes.get("action")),
      [
        "readAgainHead(again)",
        ...jsxIn(source, "Section")
          .slice(1)
          .map(() => undefined),
      ],
      file,
    );
    assert.deepEqual(
      initializers(source, "again")
        .map(printed)
        .join()
        .replace(/\w+_KEYS/, "KEYS"),
      "useReadAgain(KEYS)",
    );
    assert.deepEqual(
      nodesIn(source)
        .filter(
          (n) => ts.isPropertyAccessExpression(n) && /\.(refresh|refreshing|updated|notAllRead)$/.test(printed(n)),
        )
        .map(printed),
      [],
      file,
    );
  }
  // The side button: 14 px, at least as high as Paseo's SettingsAction (BUTTON_HEIGHT); no underline.
  assert.equal(ONE.base, 14);
  const button = functionIn("client/visuals.tsx", "Button", visuals);
  assert.deepEqual(initializers(button, "scale").map(printed), ["typeScale(theme.fontSize)"]);
  assert.deepEqual(initializers(button, "height").map(printed), ["BUTTON_HEIGHT[size][sizing]"]);
  assert.deepEqual(styleKeys(button, "minHeight").map(printed), ["minHeight: target", "minHeight: height"]);
  assert.deepEqual(styleKeys(button, "height").map(printed), []);
  // One text, that of its label or of what it says while it works.
  assert.deepEqual(
    jsxIn(button, "Text").map((t) => [
      t.children.join(),
      t.attributes.get("numberOfLines"),
      [...objectOf(t.values.get("style")).keys()],
    ]),
    [
      [
        "{text}",
        "1",
        [
          "color",
          "fontWeight",
          '...(size === "small" ? textOf("small", "small", scale) : textOf("base", "base", scale))',
        ],
      ],
    ],
  );
  assert.deepEqual(styleKeys(button, "textDecorationLine").map(printed), []);
}

/** The screens whose first section says how old they are, but Boxes, whose first section changes (below). */
const HEAD_SCREENS = [
  "client/sb-messages-screen.tsx",
  "client/sb-runs-screen.tsx",
  "client/sb-threads-screen.tsx",
  "client/resources-screen.tsx",
];
const L2_FILES = (): [string, Map<string, string>] => [
  readFileSync(join(ROOT, "client/visuals.tsx"), "utf8"),
  new Map(HEAD_SCREENS.map((file) => [file, readFileSync(join(ROOT, file), "utf8")])),
];

test("L2's check reads code, not text: a rule kept only in a comment and replaced fails it, and so does reading again by hand beside a head that does not", () => {
  const [visuals, screens] = L2_FILES();
  summaryCheck(visuals, screens);
  assert.throws(
    () => summaryCheck(commentedOut(visuals, "minHeight: height,", "minHeight: 32,"), screens),
    assert.AssertionError,
  );
  const runs = screens.get("client/sb-runs-screen.tsx")!;
  const inHead = "action={readAgainHead(again)}";
  assert.ok(runs.includes(inHead));
  const without = (code: string) => new Map(screens).set("client/sb-runs-screen.tsx", code);
  for (const code of [
    commentedOut(runs, inHead, "action={null}"),
    runs.replace("<Section\n", "<Text>{SUMMARY_TEXTS.updated(again.hint)}</Text>\n      <Section\n"),
    runs.replace("<Section\n", "<SummaryLine counts={null} />\n      <Section\n"),
  ]) {
    assert.notEqual(code, runs);
    assert.throws(() => summaryCheck(visuals, without(code)), assert.AssertionError);
  }
});

test("L2: Messages, Scheduled runs and the threads screen say how old they are and read again once, in the head of their first section, and nowhere else; the summary line, which no screen draws, keeps the counts, Updated, then Refresh as a side button", () => {
  summaryCheck(...L2_FILES());
});

test("L2: Boxes says how old it is and reads it again once, in the head of its first section, whichever that is, and nowhere else", () => {
  const boxes = functionIn("client/boxes-screen.tsx", "Boxes");
  assert.deepEqual(initializers(boxes, "head").map(printed), ["readAgainHead(again)"]);
  // The same head says why the list is not read anew while the box image is worked on (B319).
  assert.deepEqual(initializers(boxes, "again").map(printed), [
    "duringImageWork(useReadAgain(BOXES_TAB_KEYS), answer, Date.now())",
  ]);
  assert.deepEqual(
    jsxIn(boxes, "Section").map((section) => section.attributes.get("action")),
    // Update All's own section, above the list while there is something to say of it, has none.
    [undefined, "index === 0 ? head : null"],
  );
  const source = parseSource("client/boxes-screen.tsx", readFileSync(join(CLIENT, "boxes-screen.tsx"), "utf8"));
  assert.deepEqual(
    nodesIn(source).filter((n) => ts.isIdentifier(n) && n.text === "SUMMARY_TEXTS"),
    [],
  );
});

test("L2: Agent Vault says how old its services are and reads them again once, in the head of Status", () => {
  const file = "client/settings-screen.tsx";
  const source = parseSource(file, readFileSync(join(ROOT, file), "utf8"));
  const heads = jsxIn(source, "Section").flatMap((section) => {
    const action = section.attributes.get("action");
    return action === undefined ? [] : [[holderOf(section.node), section.attributes.get("title"), action]];
  });
  assert.deepEqual(heads, [["Connected", '"Status"', "readAgainHead({ ...again, press: readAll })"]]);
  // All the tab asks the plugin for, so nothing it could not read stays unread after the press.
  assert.deepEqual(initializers(source, "again").map(printed), ["useReadAgain(STATUS_KEYS)"]);
  assert.deepEqual(initializers(source, "STATUS_KEYS").map(printed), ["[CATALOG_KEY, ...TEST_READS]"]);
  assert.deepEqual(initializers(source, "TEST_READS").map(printed), ["[CREDENTIALS_KEY, PROXY_CA_KEY]"]);
  // A test that passed reads the services anew too, never the plugin's answer of the last minute: that one still names a
  // failure that is over, so the row would stay red after a Try Again that worked.
  assert.deepEqual(
    nodesIn(functionIn("client/connection-test.tsx", "useConnectionTest"))
      .filter((n) => ts.isIfStatement(n) && printed(n.expression).includes("testPassed"))
      .map(printed),
    [
      "if (show(result) && testPassed(result)) await readAgain(queryClient, [CATALOG_KEY], () => getCatalog({ refresh: true }));",
    ],
  );
  assert.deepEqual(
    nodesIn(source).filter((n) => ts.isIdentifier(n) && n.text === "SUMMARY_TEXTS"),
    [],
  );
});

/**
 * What a JSX tag stands for, as `file:Name` of its declaration: followed with the type checker through imports under any
 * name, a namespace's member and a const that holds another component.
 */
function tagOf(checker: ts.TypeChecker, tag: ts.JsxTagNameExpression, depth = 0): string | null {
  const symbol = resolved(checker, checker.getSymbolAtLocation(ts.isPropertyAccessExpression(tag) ? tag.name : tag));
  const d = symbol?.declarations?.[0];
  if (d === undefined || depth > 8) return null;
  if (
    ts.isVariableDeclaration(d) &&
    d.initializer !== undefined &&
    (ts.isIdentifier(d.initializer) || ts.isPropertyAccessExpression(d.initializer))
  )
    return tagOf(checker, d.initializer as ts.JsxTagNameExpression, depth + 1);
  return declaredAt(d);
}

/** Whether `node` stands in a function handed to a call (a `map`'s callback): drawn once per item. */
function repeated(node: ts.Node, until: ts.Node): boolean {
  for (let at = node.parent; at !== undefined && at !== until; at = at.parent)
    if ((ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && ts.isCallExpression(at.parent)) return true;
  return false;
}

/** The function declared at the top of its file that `node` stands in, by name. */
function topFunction(node: ts.Node): ts.FunctionDeclaration | null {
  let found: ts.FunctionDeclaration | null = null;
  for (let at = node.parent; at !== undefined; at = at.parent) if (ts.isFunctionDeclaration(at)) found = at;
  return found;
}

/**
 * The cards of the client (L13 counts main buttons per card, L22 wants every action in one): the blocks `AttentionCard`,
 * a `List` (with what its rows open, `RowMore`), a More panel's `Facts`, the `SummaryLine` (a line of its own above the
 * cards) and a `Dialog`; Paseo's `SettingsCard`; and a view drawn by hand with the card's frame (`cardEdge` or
 * `openEdge` of client/edges.ts) in its style, written in place or held in a const.
 */
const CARDS = new Set([
  "list.tsx:List",
  "list.tsx:RowMore",
  "visuals.tsx:AttentionCard",
  "visuals.tsx:Facts",
  "visuals.tsx:SummaryLine",
  "visuals.tsx:Dialog",
]);
const PASEO_CARDS = new Set(["SettingsCard"]);
const FRAMES = new Set(["edges.ts:cardEdge", "edges.ts:openEdge"]);
/** Whether a JSX tag draws a card (`CARDS`, `PASEO_CARDS`, a view framed by one of `FRAMES`). */
function isCardOf(checker: ts.TypeChecker): (tag: ts.JsxTagNameExpression) => boolean {
  return (tag) => {
    // A card drawn by hand takes the card's frame (`cardEdge` or `openEdge` of client/edges.ts) in its style.
    const style = (tag.parent as ts.JsxOpeningLikeElement).attributes.properties.find(
      (a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === "style",
    );
    const framed = (node: ts.Node, depth: number): boolean =>
      nodesIn(node).some((n) => {
        const d = resolved(checker, checker.getSymbolAtLocation(ts.isCallExpression(n) ? n.expression : n))
          ?.declarations?.[0];
        if (d === undefined) return false;
        if (ts.isCallExpression(n)) return FRAMES.has(declaredAt(d) ?? "");
        // A const the style reads (`style={frame}`), with its frame in its value.
        return (
          ts.isIdentifier(n) &&
          depth < 3 &&
          ts.isVariableDeclaration(d) &&
          d.initializer !== undefined &&
          framed(d.initializer, depth + 1)
        );
      });
    if (style !== undefined && framed(style, 0)) return true;
    const name = tagOf(checker, tag);
    if (name !== null && CARDS.has(name)) return true;
    const symbol = resolved(checker, checker.getSymbolAtLocation(ts.isPropertyAccessExpression(tag) ? tag.name : tag));
    const declared = symbol?.declarations?.[0]?.getSourceFile();
    return declared !== undefined && declared.isDeclarationFile && PASEO_CARDS.has(symbol!.name);
  };
}

/**
 * The card `node` stands in, up its JSX parents inside the function declared at the top of its file; without one there,
 * that function (whose card is where it is drawn), or null at the file's top.
 */
function cardAround(node: ts.Node, isCard: (tag: ts.JsxTagNameExpression) => boolean): ts.Node | null {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if ((ts.isJsxElement(at) || ts.isJsxSelfClosingElement(at)) && at !== node)
      if (isCard(ts.isJsxElement(at) ? at.openingElement.tagName : at.tagName)) return at;
    if (ts.isFunctionDeclaration(at) && at.parent !== undefined && ts.isSourceFile(at.parent)) return at;
  }
  return null;
}

/**
 * Where a client file breaks the button rule (L13): a `Button` whose kind is not written as a literal or that takes a
 * spread (so a main one can be counted), a main one drawn once per item of a list, two main ones in one card
 * (`cardAround`), a function holding a main one outside a card of its own drawn per item, and a text link by hand (a
 * `Text` that takes a press). A function whose main button no card of its own holds counts as a main one where it is
 * drawn, so it and another main one in the card it is drawn in are two: also a dialog's buttons (`DialogButtons`).
 * `client/visuals.tsx` and `client/list.tsx`, where the blocks are, are left out: a list's one main button is that of
 * the row it names (L26).
 */
const BLOCK_FILES = new Set([join(CLIENT, "visuals.tsx"), join(CLIENT, "list.tsx")]);
function buttonFindings(program: ts.Program): string[] {
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter((f) => f.fileName.startsWith(CLIENT + "/") && f.fileName.endsWith(".tsx") && !BLOCK_FILES.has(f.fileName));
  const at = (node: ts.Node) =>
    `${node.getSourceFile().fileName.slice(CLIENT.length + 1)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const found: string[] = [];
  const isCard = isCardOf(checker);
  const elements = files.flatMap((file) =>
    jsxIn(file).map((e) => ({
      e,
      tag: tagOf(checker, ts.isJsxElement(e.node) ? e.node.openingElement.tagName : e.node.tagName),
    })),
  );
  const named = (fn: ts.FunctionDeclaration) => `${fn.getSourceFile().fileName.split("/").pop()}:${fn.name?.text}`;
  /** Each card's main buttons: written in it, or drawn in it inside a function that holds one outside its own card. */
  const mains = new Map<ts.Node | null, ts.Node[]>();
  const count = (node: ts.Node) => {
    const card = cardAround(node, isCard);
    mains.set(card, [...(mains.get(card) ?? []), node]);
    return card;
  };
  const holders = new Set<string>(["visuals.tsx:DialogButtons"]);
  for (const { e, tag } of elements) {
    if (tag === "visuals.tsx:Button") {
      if ([...e.attributes.keys()].some((k) => k.startsWith("..."))) found.push(`${at(e.node)}: a spread on a Button`);
      const kind = e.values.get("kind");
      if (kind !== undefined && !ts.isStringLiteral(kind)) found.push(`${at(e.node)}: kind={${printed(kind)}}`);
      if (kind !== undefined && ts.isStringLiteral(kind) && kind.text === "main") {
        if (repeated(e.node, e.node.getSourceFile())) found.push(`${at(e.node)}: a main button per item`);
        const card = count(e.node);
        if (card !== null && ts.isFunctionDeclaration(card)) holders.add(named(card));
      }
    }
    if (e.tag === "Text" && e.attributes.has("onPress")) found.push(`${at(e.node)}: a text link by hand`);
  }
  // A holder drawn outside a card of the drawing function makes that function a holder too.
  for (let seen = -1; seen !== holders.size;) {
    seen = holders.size;
    for (const { e, tag } of elements) {
      if (tag === null || !holders.has(tag)) continue;
      const card = cardAround(e.node, isCard);
      if (card !== null && ts.isFunctionDeclaration(card)) holders.add(named(card));
    }
  }
  for (const { e, tag } of elements) {
    if (tag === null || !holders.has(tag)) continue;
    if (repeated(e.node, e.node.getSourceFile()))
      found.push(`${at(e.node)}: ${tag}, which holds a main button, per item`);
    count(e.node);
  }
  for (const [card, nodes] of mains)
    if (card !== null && !ts.isFunctionDeclaration(card) && nodes.length > 1)
      found.push(`${at(card)}: ${nodes.length} main buttons in one card`);
    else if (card !== null && ts.isFunctionDeclaration(card) && nodes.length > 1)
      found.push(`${at(card)}: ${nodes.length} main buttons in ${card.name?.text}, outside a card of its own`);
  return found;
}

/** The button findings in the client with each source held as a file of its own beside it. */
function buttonsIn(bodies: readonly string[]): string[][] {
  const imports =
    'import { AttentionCard, Button, Dialog, DialogButtons } from "./visuals";\nimport * as v from "./visuals";\nimport { Text } from "react-native";\nimport type { PluginTheme } from "@getpaseo/plugin";\ndeclare const theme: PluginTheme;\ndeclare const items: string[];\n';
  const files = bodies.map((body, i) => [join(CLIENT, `l13-case-${i}.tsx`), imports + body] as const);
  const all = buttonFindings(clientProgram(new Map(files)));
  return files.map((_, i) => all.filter((f) => f.startsWith(`l13-case-${i}.tsx:`)));
}

test("L13: the button check finds a kind it cannot count, a spread, a main button per item or twice in a card (and lets one in each of two cards of a function pass), and a text link by hand, however the button is named", () => {
  const cases: [string, number][] = [
    [
      'export function A() { return <><Button kind="main" label="Go" onPress={() => {}} theme={theme} /><Button label="Back" onPress={() => {}} theme={theme} /><Button kind="delete" label="Delete" onPress={() => {}} theme={theme} /><Button label="Preview" outside onPress={() => {}} theme={theme} /></>; }',
      0,
    ],
    [
      'export function A(p: { last: boolean }) { return <Button kind={p.last ? "main" : "side"} label="Go" onPress={() => {}} theme={theme} />; }',
      1,
    ],
    [
      'const props = { label: "Go", onPress() {}, theme };\nexport function A() { return <Button kind="side" {...props} />; }',
      1,
    ],
    [
      'export function A() { return <>{items.map((i) => <Button key={i} kind="main" label="Go" onPress={() => {}} theme={theme} />)}</>; }',
      1,
    ],
    [
      'export function A() { return <><Button kind="main" label="Go" onPress={() => {}} theme={theme} /><Button kind="main" label="Run" onPress={() => {}} theme={theme} /></>; }',
      1,
    ],
    [
      'export function A() { return <v.Button kind="main" label="Go" onPress={() => {}} theme={theme} />; }\nexport function B() { return <><A /><A /></>; }',
      1,
    ],
    [
      'const Knob = Button;\nexport function A() { return <>{items.map((i) => <Knob key={i} kind="main" label="Go" onPress={() => {}} theme={theme} />)}</>; }',
      1,
    ],
    [
      'export function A() { return <Button kind="main" label="Go" onPress={() => {}} theme={theme} />; }\nexport function B() { return <>{items.map((i) => <A key={i} />)}</>; }',
      1,
    ],
    ["export function A() { return <Text onPress={() => {}}>Open</Text>; }", 1],
    [
      'export function A() { return <><AttentionCard theme={theme} lines="strong"><Button kind="main" label="Go" onPress={() => {}} theme={theme} /></AttentionCard><AttentionCard theme={theme} lines="strong"><Button kind="main" label="Run" onPress={() => {}} theme={theme} /></AttentionCard></>; }',
      0,
    ],
    [
      'export function A() { return <AttentionCard theme={theme} lines="strong"><Button kind="main" label="Go" onPress={() => {}} theme={theme} /><Button kind="main" label="Run" onPress={() => {}} theme={theme} /></AttentionCard>; }',
      1,
    ],
    [
      'function Go() { return <Button kind="main" label="Go" onPress={() => {}} theme={theme} />; }\nexport function A() { return <AttentionCard theme={theme} lines="strong"><Go /><Button kind="main" label="Run" onPress={() => {}} theme={theme} /></AttentionCard>; }',
      1,
    ],
    [
      'function Go() { return <AttentionCard theme={theme} lines="strong"><Button kind="main" label="Go" onPress={() => {}} theme={theme} /></AttentionCard>; }\nexport function A() { return <><Go /><Go /></>; }',
      0,
    ],
    // A dialog's buttons hold its main one.
    [
      'export function A() { return <Dialog title="Go" close={() => {}}><DialogButtons confirm="Go" onConfirm={() => {}} close={() => {}} theme={theme} /></Dialog>; }',
      0,
    ],
    [
      'export function A() { return <Dialog title="Go" close={() => {}}><Button kind="main" label="Run" onPress={() => {}} theme={theme} /><DialogButtons confirm="Go" onConfirm={() => {}} close={() => {}} theme={theme} /></Dialog>; }',
      1,
    ],
  ];
  assert.deepEqual(
    buttonsIn(cases.map(([body]) => body)).map((f) => f.length),
    cases.map(([, n]) => n),
  );
});

test("L13: every button of the client is a main, a side or the delete confirmation, at most one main in a card and none per item, and no text link by hand", () => {
  assert.deepEqual(buttonFindings(clientProgram()), []);
});

test("L13: every button is at least as high as Paseo's own at its size, and what a press hits at least 44 touch-sized and 24 pointer-sized, read from client/shapes.ts", () => {
  // Paseo 0.21.6's control sizes: md is 44 touch-sized, 32 pointer-sized, sm is 32 and 28; touch-sized below 600 or
  // where touch leads.
  assert.deepEqual(BUTTON_HEIGHT, { normal: { touch: 44, pointer: 32 }, small: { touch: 32, pointer: 28 } });
  assert.deepEqual(TARGET, { touch: 44, pointer: 24 });
  assert.deepEqual(
    [controlSizing(599, false), controlSizing(600, false), controlSizing(1200, true)],
    ["touch", "pointer", "touch"],
  );
  const visuals = readFileSync(join(ROOT, "client/visuals.tsx"), "utf8");
  const sizing = functionIn("client/visuals.tsx", "useControlSizing", visuals);
  assert.deepEqual(
    nodesIn(sizing)
      .filter(ts.isReturnStatement)
      .map((r) => printed(r.expression!)),
    ["controlSizing(width, TOUCH_PRIMARY)"],
  );
  // What a line that a screen draws itself takes.
  assert.deepEqual(
    nodesIn(functionIn("client/visuals.tsx", "usePressHeight", visuals))
      .filter(ts.isReturnStatement)
      .map((r) => printed(r.expression!)),
    ["TARGET[useControlSizing()]"],
  );
  const button = functionIn("client/visuals.tsx", "Button", visuals);
  assert.deepEqual(initializers(button, "sizing").map(printed), ["useControlSizing()"]);
  assert.deepEqual(initializers(button, "height").map(printed), ["BUTTON_HEIGHT[size][sizing]"]);
  assert.deepEqual(initializers(button, "target").map(printed), ["Math.max(height, TARGET[sizing])"]);
  // What is pressed is the target's height and gives what is more than the button's back to the layout; what is drawn
  // in it is the button's.
  const pressable = returnedJsx(button);
  assert.deepEqual(
    pressable.map((p) => p.tag),
    ["Pressable"],
  );
  const pressed = objectOf(pressable[0]!.values.get("style"));
  assert.deepEqual([pressed.get("minHeight"), pressed.get("marginVertical")], ["target", "(height - target) / 2"]);
  assert.deepEqual(
    jsxIn(button, "View").map((v) => objectOf(v.values.get("style")).get("minHeight")),
    ["height"],
  );
});

/** Whether a JSX tag stands for react-native's `Pressable`, by its declaration, under any name. */
function isPressable(checker: ts.TypeChecker, tag: ts.JsxTagNameExpression): boolean {
  const symbol = resolved(checker, checker.getSymbolAtLocation(ts.isPropertyAccessExpression(tag) ? tag.name : tag));
  return (
    symbol?.declarations?.some(
      (d) => d.getSourceFile().fileName.includes("/node_modules/react-native/") && symbol.name === "Pressable",
    ) ?? false
  );
}

/** The fill and edge styles of a pressable a choice or a button would take. */
const FILL_KEYS = /^(?:backgroundColor|border(?:Top|Bottom|Left|Right)?Color)$/;

/**
 * Where a client file fills a pressable by hand with the theme's text colour or accent (L14), as a chosen tile or a
 * main button would be drawn: a `Pressable`'s style, written in place or held in a const, that takes `foreground` or
 * `accent` of the theme's colours (`themeColorsAt`). `client/visuals.tsx`, where the blocks draw them, is left out.
 */
function handFills(program: ts.Program): string[] {
  const checker = program.getTypeChecker();
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(CLIENT + "/") || file.fileName === join(CLIENT, "visuals.tsx")) continue;
    for (const e of jsxIn(file)) {
      const tag = ts.isJsxElement(e.node) ? e.node.openingElement.tagName : e.node.tagName;
      const style = e.values.get("style");
      if (style === undefined || !isPressable(checker, tag)) continue;
      const held = ts.isIdentifier(style) ? checker.getSymbolAtLocation(style)?.declarations?.[0] : undefined;
      const roots: ts.Node[] = [style];
      if (held !== undefined && ts.isVariableDeclaration(held) && held.initializer !== undefined)
        roots.push(held.initializer);
      for (const root of roots)
        for (const line of themeColorsAt(program, root, FILL_KEYS, new Set(["foreground", "accent"])))
          found.push(`${file.fileName.slice(CLIENT.length + 1)}:${line}`);
    }
  }
  return found;
}

test("L14: the fill check finds a pressable filled by hand with the theme's text colour or accent, however the colour is reached, and lets the blocks and other colours pass", () => {
  const head =
    'import { Pressable, Pressable as Press, View } from "react-native";\nimport type { PluginTheme } from "@getpaseo/plugin";\ndeclare const theme: PluginTheme;\ndeclare const on: boolean;\n';
  const cases: [string, number][] = [
    ["export const a = <Pressable onPress={() => {}} style={{ backgroundColor: theme.colors.surface1 }} />;", 0],
    ["export const a = <View style={{ backgroundColor: theme.colors.foreground }} />;", 0],
    [
      "export const a = <Pressable onPress={() => {}} style={{ backgroundColor: on ? theme.colors.foreground : theme.colors.surface1 }} />;",
      1,
    ],
    [
      "const { accent } = theme.colors;\nexport const a = <Press onPress={() => {}} style={() => ({ borderColor: accent })} />;",
      1,
    ],
    [
      'const fill = { backgroundColor: theme.colors["accent"] };\nexport const a = <Pressable onPress={() => {}} style={fill} />;',
      1,
    ],
    [
      "const c = theme.colors;\nexport const a = <Pressable onPress={() => {}} style={({ pressed }) => ({ backgroundColor: pressed ? c.surface2 : c.foreground })} />;",
      1,
    ],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `l14-case-${i}.tsx`), head + body] as const);
  const all = handFills(clientProgram(new Map(files)));
  assert.deepEqual(
    files.map((_, i) => all.filter((f) => f.startsWith(`l14-case-${i}.tsx:`)).length),
    cases.map(([, n]) => n),
  );
});

test("L14: no pressable of the client is filled by hand with the theme's text colour or accent: a choice is Segments, a filled button is Button", () => {
  assert.deepEqual(handFills(clientProgram()), []);
});

/**
 * The pressables of the client that are a whole row or a chip, not a button: a press opens what they name, so they take
 * the button role for a screen reader but no look of Button. Each with the function it stands in.
 */
const PRESS_ROWS = new Map([
  ["connections-picks.tsx:Line", "a line of the Connections page's list, putting its thing in the middle"],
]);
const PRESS_ROLES = /^(?:button|switch)$/;

/**
 * Where a client file builds a button or a switch by hand (L13): a `Pressable` (under any name) whose
 * `accessibilityRole` or `role` is "button" or "switch", or not written as a literal, outside `client/visuals.tsx`,
 * where `Button` and `Toggle` draw them, and `client/list.tsx`, whose rows and section heads are pressed (L26). The rows
 * of `PRESS_ROWS` are named and left out.
 */
function handButtons(program: ts.Program): string[] {
  const checker = program.getTypeChecker();
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(CLIENT + "/") || BLOCK_FILES.has(file.fileName)) continue;
    for (const e of jsxIn(file)) {
      if (!isPressable(checker, ts.isJsxElement(e.node) ? e.node.openingElement.tagName : e.node.tagName)) continue;
      const fn = topFunction(e.node);
      const where = `${file.fileName.slice(CLIENT.length + 1)}:${fn?.name?.text ?? "(top)"}`;
      for (const key of ["accessibilityRole", "role"]) {
        const role = e.values.get(key);
        if (role === undefined) continue;
        const literal = ts.isStringLiteral(role) ? role.text : null;
        if ((literal === null || PRESS_ROLES.test(literal)) && !PRESS_ROWS.has(where))
          found.push(`${where}: ${key}=${literal ?? `{${printed(role)}}`}`);
      }
    }
  }
  return found;
}

test("L13: the hand-made button check finds a pressable with the button or switch role outside visuals.tsx, under any name or with a role it cannot read, and lets other roles pass", () => {
  const head =
    'import { Pressable, Pressable as Press } from "react-native";\nimport * as RN from "react-native";\ndeclare const role: "button" | "link";\n';
  const cases: [string, number][] = [
    ['export function A() { return <Pressable accessibilityRole="link" onPress={() => {}} />; }', 0],
    ["export function A() { return <Pressable onPress={() => {}} />; }", 0],
    ['export function A() { return <Pressable accessibilityRole="button" onPress={() => {}} />; }', 1],
    ['export function A() { return <Press role="switch" onPress={() => {}} />; }', 1],
    ['export function A() { return <RN.Pressable accessibilityRole="switch" onPress={() => {}} />; }', 1],
    ["export function A() { return <Pressable accessibilityRole={role} onPress={() => {}} />; }", 1],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `l13-press-${i}.tsx`), head + body] as const);
  const all = handButtons(clientProgram(new Map(files)));
  assert.deepEqual(
    files.map((_, i) => all.filter((f) => f.startsWith(`l13-press-${i}.tsx:`)).length),
    cases.map(([, n]) => n),
  );
});

test("L13: no button or switch of the client is a pressable built by hand: Button, Toggle and the list draw them, and only the named rows and chips take the button role", () => {
  assert.deepEqual(handButtons(clientProgram()), []);
  // Each named row still stands where it is named, so the list cannot keep a name that lets a new one through.
  const program = clientProgram();
  const checker = program.getTypeChecker();
  const pressing = new Set(
    program
      .getSourceFiles()
      .filter((f) => f.fileName.startsWith(CLIENT + "/"))
      .flatMap((f) =>
        jsxIn(f)
          .filter((e) => isPressable(checker, ts.isJsxElement(e.node) ? e.node.openingElement.tagName : e.node.tagName))
          .filter((e) => e.values.has("accessibilityRole"))
          .map((e) => `${f.fileName.slice(CLIENT.length + 1)}:${topFunction(e.node)?.name?.text}`),
      ),
  );
  assert.deepEqual(
    [...PRESS_ROWS.keys()].filter((k) => !pressing.has(k)),
    [],
  );
});

/** The shared folder: its files the client reaches are read by the time check too. */
const SHARED = join(ROOT, "shared");

/**
 * The ways of writing a date or clock time the language's library has: a `Date`'s `toLocale…String`, `Intl.DateTimeFormat`,
 * and a `Date`'s parts, from which a clock is built by hand (`${h}:${mm}`).
 */
const DATE_METHODS = new Set(["toLocaleTimeString", "toLocaleDateString", "toLocaleString"]);

/** A `Date`'s parts, from which a clock is built by hand (`${h}:${mm}`) when one reaches a text (`inText`). */
const DATE_PARTS = new Set(
  ["Hours", "Minutes", "Seconds", "Date", "Day", "Month", "FullYear"].flatMap((part) => [
    `get${part}`,
    `getUTC${part}`,
  ]),
);

/**
 * Whether `node` (a `Date` part) is written into a text within its statement: in a template, through `String(…)`, or
 * by `.padStart`/`.toString` on it. A part used to reckon with (a year added to a date) is no clock and passes.
 */
function inText(node: ts.Node): boolean {
  for (let at: ts.Node = node; !ts.isStatement(at) && at.parent !== undefined; at = at.parent) {
    if (ts.isTemplateSpan(at) || ts.isTemplateExpression(at)) return true;
    if (ts.isCallExpression(at) && ts.isIdentifier(at.expression) && at.expression.text === "String") return true;
    if (ts.isPropertyAccessExpression(at.parent) && at.parent.expression === at) {
      const member = at.parent.name.text;
      if (member === "padStart" || member === "toString") return true;
    }
  }
  return false;
}

/** Whether `declaration`, in the language's library, is one of the ways of writing a time (`DATE_METHODS`). */
function writesTime(program: ts.Program, declaration: ts.Declaration): boolean {
  if (!program.isSourceFileDefaultLibrary(declaration.getSourceFile())) return false;
  const name = ts.getNameOfDeclaration(declaration);
  const text = name !== undefined && ts.isIdentifier(name) ? name.text : null;
  if (text !== null && (DATE_METHODS.has(text) || DATE_PARTS.has(text)))
    return ts.isInterfaceDeclaration(declaration.parent) && declaration.parent.name.text === "Date";
  if (text !== "DateTimeFormat") return false;
  for (let at: ts.Node = declaration; at !== undefined; at = at.parent)
    if (ts.isModuleDeclaration(at) && at.name.text === "Intl") return true;
  return false;
}

/**
 * Where a client file writes a date or clock time itself rather than through `client/clock.ts` (L15): a `Date`'s
 * `toLocaleTimeString`, `toLocaleDateString` or `toLocaleString` and `Intl.DateTimeFormat`, by the declaration a name
 * stands for, however it is reached: called, held, renamed, destructured, by a string key or through `prototype`; and a
 * clock built by hand from a `Date`'s parts (`getHours`, `getUTCMinutes`, …): any part in `client/` (the client reckons
 * with dates only in clock.ts), a part written into a text in `shared/` (`inText`). A number's `toLocaleString` is another
 * declaration and passes. Every file of `client/` and each file of `shared/` the client reaches is read (a shared text
 * reaches the screen too); `client/clock.ts` is left out.
 */
function timeFormats(program: ts.Program): string[] {
  const checker = program.getTypeChecker();
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    const inShared = file.fileName.startsWith(SHARED + "/");
    const reached = file.fileName.startsWith(CLIENT + "/") || inShared;
    if (!reached || file.fileName === join(CLIENT, "clock.ts")) continue;
    for (const node of nodesIn(file)) {
      let symbols: Array<ts.Symbol | undefined> = [];
      if (ts.isIdentifier(node) || (ts.isStringLiteral(node) && ts.isElementAccessExpression(node.parent)))
        symbols = [resolved(checker, checker.getSymbolAtLocation(node))];
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (ts.isIdentifier(key) || ts.isStringLiteral(key))
          symbols = [checker.getTypeAtLocation(node.parent).getProperty(key.text)];
      }
      const writes = (d: ts.Declaration) =>
        writesTime(program, d) &&
        (!DATE_PARTS.has(ts.getNameOfDeclaration(d)?.getText() ?? "") || !inShared || inText(node));
      if (symbols.some((symbol) => symbol?.declarations?.some(writes) ?? false))
        found.push(
          `${relative(CLIENT, file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`,
        );
    }
  }
  return found;
}

test("L15: the time check finds a date or clock time written outside clock.ts, however it is reached, and lets a number's toLocaleString pass", () => {
  const cases: [string, number][] = [
    ["export const a = (n: number) => n.toLocaleString();", 0],
    ["export const a = (d: Date) => d.toLocaleTimeString();", 1],
    ['export const a = (d: Date) => d.toLocaleDateString("en-GB");', 1],
    ['export const a = (d: Date) => d["toLocaleString"]();', 1],
    ["export const a = (d: Date) => { const { toLocaleString: f } = d; return f; };", 1],
    ["export const a = (d: Date) => Date.prototype.toLocaleString.call(d);", 1],
    ['export const a = new Intl.DateTimeFormat(undefined, { hour: "numeric" });', 1],
    ["const I = Intl;\nexport const a = I.DateTimeFormat;", 1],
    ["const { DateTimeFormat: F } = Intl;\nexport const a = new F();", 1],
    ['export const a = (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;', 2],
    ["export const a = (at: number) => String(new Date(at).getUTCDate());", 1],
    ["export const a = (d: Date) => d.getUTCHours().toString();", 1],
    ["export const a = (d: Date) => { const h = d.getHours(); return `${h} h`; };", 1],
    ["export const a = (d: Date) => d.getTime();", 0],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `l15-case-${i}.ts`), body] as const);
  const all = timeFormats(clientProgram(new Map(files)));
  assert.deepEqual(
    files.map((_, i) => all.filter((f) => f.startsWith(`l15-case-${i}.ts:`)).length > 0),
    cases.map(([, n]) => n > 0),
  );
  // A file of shared/ the client reaches is read too (a shared text reaches the screen); one it does not reach is not.
  const shared = timeFormats(
    clientProgram(
      new Map([
        [join(SHARED, "l15-reached.ts"), "export const day = (d: Date) => d.toLocaleDateString();"],
        [join(SHARED, "l15-reckons.ts"), "export const year = (d: Date) => d.setUTCFullYear(d.getUTCFullYear() + 1);"],
        [
          join(CLIENT, "l15-reaches.ts"),
          'export { day } from "../shared/l15-reached";\nexport { year } from "../shared/l15-reckons";',
        ],
      ]),
    ),
  );
  assert.deepEqual(
    shared.filter((f) => f.includes("l15-")),
    ["../shared/l15-reached.ts:1: toLocaleDateString"],
  );
});

test("L15: every date and clock time of the client is written by client/clock.ts, nowhere else", () => {
  assert.deepEqual(timeFormats(clientProgram()), []);
});

/**
 * The radii a style may take, by the declaration a name stands for (not by its text): the card's, the named small
 * shapes, a pill's 9999 and the one of the track pills stand on.
 */
const RADII = new Set(["shapes.ts:CARD_RADIUS", "shapes.ts:PILL_TRACK"]);
const NAMED_RADII = /^shapes\.ts:SMALL_RADIUS\.\w+$/;

/** Whether `call` is the type scale's `px` (`TypeScale.px`, client/type-scale.ts), by the declaration it stands for. */
function isScalePx(checker: ts.TypeChecker, call: ts.CallExpression): boolean {
  const callee = call.expression;
  const symbol = resolved(
    checker,
    checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee),
  );
  const declaration = symbol?.declarations?.[0];
  return (
    call.arguments.length === 1 && declaration !== undefined && declaredAt(declaration) === "type-scale.ts:TypeScale.px"
  );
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
    ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)
      ? unwrap(e.expression)
      : e;
  const symbolOf = (e: ts.Expression) =>
    resolved(
      checker,
      checker.getSymbolAtLocation(
        ts.isPropertyAccessExpression(e) ? e.name : ts.isElementAccessExpression(e) ? e.argumentExpression : e,
      ),
    );
  /** What a declaration holds: a const's or a property's value. */
  const valueOf = (d: ts.Declaration): ts.Expression | undefined =>
    ts.isVariableDeclaration(d) && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const
      ? d.initializer
      : ts.isPropertyAssignment(d)
        ? d.initializer
        : undefined;
  const fromSymbol = (symbol: ts.Symbol | undefined, depth: number): boolean => {
    const d = symbol?.declarations?.[0];
    if (d === undefined || depth > 12) return false;
    const at = declaredAt(d);
    if (at !== null && (RADII.has(at) || NAMED_RADII.test(at))) return true;
    const value = valueOf(d);
    return value !== undefined && named(value, depth + 1);
  };
  const named = (e: ts.Expression, depth: number): boolean => {
    const x = unwrap(e);
    if (ts.isNumericLiteral(x)) return x.text === "9999";
    if (ts.isConditionalExpression(x)) return named(x.whenTrue, depth) && named(x.whenFalse, depth);
    if (ts.isCallExpression(x)) return isScalePx(checker, x) && named(x.arguments[0]!, depth);
    if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x))
      return fromSymbol(symbolOf(x), depth);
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
      if (/Radius/.test(key)) ok = fromSymbol(resolved(checker, checker.getShorthandAssignmentValueSymbol(node)), 0);
    } else if (ts.isJsxAttribute(node)) {
      key = node.name.getText();
      const value =
        node.initializer === undefined
          ? undefined
          : ts.isJsxExpression(node.initializer)
            ? node.initializer.expression
            : node.initializer;
      if (/Radius/.test(key)) ok = value !== undefined && named(value, 0);
    }
    if (key === null || !/Radius/.test(key) || ok) return [];
    return [
      `${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`,
    ];
  });
}

/** Each source held as a file of its own beside the client's, in one program, and the radii the check finds in each. */
function radiiIn(bodies: readonly string[]): number[] {
  const imports = 'import { CARD_RADIUS, SMALL_RADIUS } from "./shapes";\n';
  const files = bodies.map((body, i) => [join(CLIENT, `l3-case-${i}.tsx`), imports + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) => handRadii(program, program.getSourceFile(path)!).length);
}

test("L3: the radius check finds a hand-written radius on a card or a notice, however it is written", () => {
  const cases: [string, number][] = [
    ["const a = { borderRadius: CARD_RADIUS, b: { borderRadius: 9999 }, c: { borderRadius: SMALL_RADIUS.dot } };", 0],
    ['const a = { borderRadius: SMALL_RADIUS.chip, b: { borderRadius: SMALL_RADIUS["field"] } };', 0],
    [
      "const borderRadius = CARD_RADIUS;\nconst a = { borderRadius, b: { borderTopLeftRadius: true ? CARD_RADIUS : 9999 } };",
      0,
    ],
    ["const a = { borderRadius: 10 };", 1],
    ["const a = { borderRadius: CARD_RADIUS + 4 };", 1],
    ["const r = 12;\nconst a = { borderRadius: r };", 1],
    ['const a = { borderTopLeftRadius: 12, "borderBottomRightRadius": 3 };', 2],
    ["const a = { ...{ borderRadius: 10 } };", 1],
    ["declare const corner: string;\nconst a = { [`border${corner}Radius`]: 6 };", 1],
    // A shorthand, a look-alike `card.radius`, `piece.size` or named radius, and a prop.
    ["const borderRadius = 12;\nconst a = { borderRadius };", 1],
    ["const card = { radius: 12 };\nconst a = { borderRadius: card.radius };", 1],
    ["const piece = { size: 40 };\nconst a = { borderRadius: piece.size };", 1],
    ["const fake: { wide: number } = { wide: 12 };\nconst a = { borderRadius: fake.wide };", 1],
    ["declare function Image(props: { borderRadius: number }): null;\nconst a = <Image borderRadius={12} />;", 1],
    [
      'import { CARD_RADIUS as R } from "./shapes";\nconst a = { borderRadius: R, b: { borderRadius: true ? R : 6 } };',
      1,
    ],
    // A small shape that grows with the text: the type scale's px of a named radius, and nothing else through px.
    [
      'import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\nconst a = { borderRadius: scale.px(SMALL_RADIUS.mark), b: { borderRadius: typeScale(undefined).px(SMALL_RADIUS.radio) } };',
      0,
    ],
    [
      'import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\nconst a = { borderRadius: scale.px(9) };',
      1,
    ],
    [
      'import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\nconst a = { borderRadius: scale.px(SMALL_RADIUS.mark) + 1 };',
      1,
    ],
    ["const fake = { px: (n: number) => n };\nconst a = { borderRadius: fake.px(SMALL_RADIUS.mark) };", 1],
    ["declare function px(n: number): number;\nconst a = { borderRadius: px(CARD_RADIUS) };", 1],
  ];
  assert.deepEqual(
    radiiIn(cases.map(([body]) => body)),
    cases.map(([, n]) => n),
  );
});

test("L3: every card, notice and the card in the middle of Connections has the one radius of 8; a pill keeps its own, small shapes are named", () => {
  assert.equal(CARD_RADIUS, 8);
  // No project card keeps a radius of its own: the list by projects draws its rows in its section's card.
  assert.doesNotMatch(readFileSync(join(CLIENT, "shapes.ts"), "utf8"), /PROJECT_CARD/);
  // A named small shape is small: a dot, a mark (half its 18 px), a radio, a meter's track, a chip, a text field.
  for (const [name, radius] of Object.entries(SMALL_RADIUS)) assert.ok(radius <= 9, name);
  // The track of pills: half of one line of it, a word with 5 above and below and the 2 around the pill.
  assert.equal(PILL_TRACK, (typeScale(undefined).smallLine + 2 * 5 + 2 * 2) / 2);
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  assert.ok(files.length > 20, String(files.length));
  assert.deepEqual(
    files.flatMap((file) => handRadii(program, file)),
    [],
  );
  // The cards and notices take the card's edge from the edges block (CARD_RADIUS, `test/visuals.test.ts`) and
  // write no radius of their own.
  for (const [name, file, edge] of [
    ["AttentionCard", "visuals.tsx", "cardEdge(theme, lines)"],
    ["Picture", "connections-picture.tsx", "openEdge(theme)"],
  ] as const) {
    const nodes = nodesIn(functionIn(`client/${file}`, name));
    assert.ok(
      nodes.some((n) => ts.isCallExpression(n) && printed(n) === edge),
      `${name}: ${edge}`,
    );
    const radii = nodes.filter(
      (n) =>
        (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isJsxAttribute(n)) &&
        /Radius/.test(propertyName(n.name) ?? printed(n.name)),
    );
    assert.deepEqual(radii.map(printed), [], name);
  }
});

/** Each account piece of a client source drawn without its mark: `mark` left out, or given null or undefined. */
function marklessPieces(file: string, code: string): string[] {
  const source = parseSource(file, code);
  return nodesIn(source).flatMap((node) => {
    if (
      !(ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) ||
      node.tagName.getText() !== "AccountPiece"
    )
      return [];
    const mark = node.attributes.properties.find(
      (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === "mark",
    );
    const value =
      mark?.initializer !== undefined && ts.isJsxExpression(mark.initializer) ? mark.initializer.expression : undefined;
    const none =
      value === undefined ||
      value.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(value) && value.text === "undefined");
    return none ? [`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`] : [];
  });
}

test("L4: an account's name stands with its mark: as a row's mark on the Claude accounts tab, and as the account piece in what a project's sheet says of its account", () => {
  // Each account's row: its own mark in the list's slot for it, its name beside it, both from the account's view.
  const accounts = nodesIn(functionIn("client/claude-screen.tsx", "Accounts"))
    .filter(ts.isObjectLiteralExpression)
    .map(objectOf)
    .filter((row) => row.get("title") === "row.title");
  assert.deepEqual(
    accounts.map((row) => row.get("lead")),
    ["{ account: row.mark }"],
  );
  assert.deepEqual(
    jsxIn(functionIn("client/list.tsx", "LeadSlot"), "AccountMark").map((e) => Object.fromEntries(e.attributes)),
    [{ mark: "lead.account", theme: "theme" }],
  );
  const facts = component("newAgents", "project-sheet.tsx");
  assert.match(facts, /value: <AccountPiece mark=\{mark\} name=\{title\} how=\{how\} theme=\{theme\} \/>/);
  assert.match(facts, /const \{ mark, title, how \} = account;/);
  assert.doesNotMatch(facts, /value: title/);
  // The sheet's closed row has its mark in the list's slot too, as its line names it.
  assert.match(
    component("Sheet", "project-sheet.tsx"),
    /account\.kind === "account" \? \{ account: account\.mark \} :/,
  );
  // No piece anywhere is drawn without its mark; the check finds one, as in the sheet's facts.
  assert.deepEqual(
    sourcesIn(["client"]).flatMap(([file, code]) => marklessPieces(file, code)),
    [],
  );
  const screen = readFileSync(join(CLIENT, "project-sheet.tsx"), "utf8");
  for (const broken of ["mark={null}", "mark={undefined}", ""]) {
    const code = screen.replace("<AccountPiece mark={mark} ", `<AccountPiece ${broken} `);
    assert.notEqual(code, screen);
    assert.equal(marklessPieces("project-sheet.tsx", code).length, 1, broken);
  }
  // The piece draws the mark whenever it has one.
  assert.match(
    component("AccountPiece", "visuals.tsx"),
    /\{mark !== null \? <AccountMark mark=\{mark\} theme=\{theme\} \/> : null\}/,
  );
});

test("L5: the rows of a project's sheet take a phone's lines where the window is a phone's, as no page around a dialog says so", () => {
  const page = functionIn("client/visuals.tsx", "DialogPage");
  assert.deepEqual(
    jsxIn(page, "PhoneContext.Provider").map((p) => p.attributes.get("value")),
    ["width < PHONE_MAX"],
  );
  assert.match(printed(page), /const \{ width \} = useWindowDimensions\(\)/);
  const pages = jsxIn(functionIn("client/project-sheet.tsx", "Sheet"), "DialogPage");
  assert.deepEqual(
    pages.map((p) => jsxIn(p.node, "List").length),
    [1],
  );
});

test("L5: on a phone a More line puts the pill at the left, under the text and before the action, never at the right end", () => {
  const facts = component("Facts", "visuals.tsx");
  const stacked = facts.slice(facts.indexOf("if (stacked)"), facts.search(/\n {8}return \(/));
  assert.match(
    stacked,
    /<Text style=\{label\}>\{fact\.label\}<\/Text>\s*\{value\}\s*\{under \? \(\s*<View style=\{\{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 \}\}>\s*\{fact\.pill\}\s*<View style=\{\{ marginLeft: "auto" \}\}>\{fact\.action\}<\/View>/,
  );
});

/** The text sizes `client/visuals.tsx` exported before the type scale; no client file declares or imports one again. */
const REMOVED = ["SMALL", "BASE", "SMALL_LINE", "BASE_LINE", "TITLE", "TITLE_LINE", "NUMBER", "NUMBER_LINE"];

/**
 * Where a client file writes a text size or a line height by hand: a `fontSize` or `lineHeight` (a style key however
 * quoted or computed, a shorthand, a JSX attribute) whose value holds a number other than as the one argument of the
 * type scale's `px` (`TypeScale.px`, found with the type checker by the declaration it stands for), a `fontSize` that
 * holds `px` at all (a text size is one of Paseo's, named by the scale), or names one of the removed sizes, followed through the variables it names, in any file, as far as they are written. And where a client
 * file declares one of the removed sizes in `client/visuals.tsx` or imports one from it.
 */
function handTypeSizes(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const at = (node: ts.Node) =>
    `${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`;
  // A name that is not read here: a property's name, a declaration's or an attribute's.
  const naming = (n: ts.Identifier) => {
    const p = n.parent;
    return (
      (ts.isPropertyAccessExpression(p) && p.name === n) ||
      ((ts.isPropertyAssignment(p) ||
        ts.isVariableDeclaration(p) ||
        ts.isParameter(p) ||
        ts.isBindingElement(p) ||
        ts.isFunctionDeclaration(p) ||
        ts.isJsxAttribute(p)) &&
        p.name === n) ||
      (ts.isBindingElement(p) && p.propertyName === n)
    );
  };
  const byHand = (value: ts.Node, depth: number, size: boolean): boolean =>
    depth <= 12 &&
    nodesIn(value).some((n) => {
      if (size && ts.isCallExpression(n) && isScalePx(checker, n)) return true;
      if (ts.isNumericLiteral(n)) {
        let arg: ts.Node = n;
        while (ts.isParenthesizedExpression(arg.parent)) arg = arg.parent;
        return !(ts.isCallExpression(arg.parent) && arg.parent.arguments[0] === arg && isScalePx(checker, arg.parent));
      }
      if (!ts.isIdentifier(n) || naming(n)) return false;
      if (REMOVED.includes(n.text)) return true;
      const symbol = ts.isShorthandPropertyAssignment(n.parent)
        ? checker.getShorthandAssignmentValueSymbol(n.parent)
        : checker.getSymbolAtLocation(n);
      // A removed size imported under another name.
      const imported = symbol?.declarations?.[0];
      if (
        imported !== undefined &&
        ts.isImportSpecifier(imported) &&
        REMOVED.includes((imported.propertyName ?? imported.name).text)
      )
        return true;
      const declaration = resolved(checker, symbol)?.declarations?.[0];
      return (
        declaration !== undefined &&
        ts.isVariableDeclaration(declaration) &&
        declaration.initializer !== undefined &&
        byHand(declaration.initializer, depth + 1, size)
      );
    });
  const found: string[] = [];
  for (const node of nodesIn(file)) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      /\/visuals$/.test(node.moduleSpecifier.text)
    ) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings))
        for (const s of bindings.elements) if (REMOVED.includes((s.propertyName ?? s.name).text)) found.push(at(s));
    }
    if (
      file.fileName.endsWith("/visuals.tsx") &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      REMOVED.includes(node.name.text)
    )
      found.push(at(node));
    let key: string | null = null;
    let value: ts.Node | undefined;
    if (ts.isPropertyAssignment(node)) [key, value] = [propertyName(node.name), node.initializer];
    else if (ts.isShorthandPropertyAssignment(node)) [key, value] = [node.name.text, node.name];
    else if (ts.isJsxAttribute(node)) [key, value] = [propertyName(node.name), node.initializer];
    if (
      key !== null &&
      /^(fontSize|lineHeight)$/.test(key) &&
      value !== undefined &&
      byHand(value, 0, key === "fontSize")
    )
      found.push(at(node));
  }
  return found;
}

/** Each source held as a file of its own beside the client's, in one program, and what the type size check finds in each. */
function typeSizesIn(bodies: readonly string[]): string[][] {
  const imports = 'import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\n';
  const files = bodies.map((body, i) => [join(CLIENT, `l10-case-${i}.tsx`), imports + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) =>
    handTypeSizes(program, program.getSourceFile(path)!).map((f) => f.replace(/^[^:]*:\d+: /, "")),
  );
}

test("L10: the type size check finds a text size or line height written by hand, however it is written", () => {
  const cases: [string, string[]][] = [
    ["const a = { fontSize: 12 };", ["fontSize: 12"]],
    ['const a = { "lineHeight": 18, ["fontSize"]: 12 };', ['"lineHeight": 18', '["fontSize"]: 12']],
    [
      "const a = { fontSize: scale.small + 1, lineHeight: scale.px(19) + 1 };",
      ["fontSize: scale.small + 1", "lineHeight: scale.px(19) + 1"],
    ],
    [
      "declare const odd: boolean;\nconst a = { fontSize: odd ? scale.small : 12 };",
      ["fontSize: odd ? scale.small : 12"],
    ],
    [
      "const fontSize = 13;\nconst big = 28;\nconst a = { fontSize, b: { fontSize: big } };",
      ["fontSize", "fontSize: big"],
    ],
    ["const a = { ...{ lineHeight: 18 } };", ["lineHeight: 18"]],
    [
      "declare function Label(props: { fontSize: number }): null;\nconst a = <Label fontSize={12} />;",
      ["fontSize={12}"],
    ],
    ["const a = { fontSize: scale.px(10 + 1) };", ["fontSize: scale.px(10 + 1)"]],
    // A text size is one of Paseo's: px of any size is a size of the plugin's own, a line height may grow by it.
    [
      "const n = 11;\nconst a = { fontSize: scale.px(n), lineHeight: scale.px(16) };\nconst b = { fontSize: scale.px(11) };",
      ["fontSize: scale.px(n)", "fontSize: scale.px(11)"],
    ],
    // A px that is not the type scale's, and a removed size by its name.
    ["const fake = { px: (n: number) => n };\nconst a = { fontSize: fake.px(12) };", ["fontSize: fake.px(12)"]],
    ["declare function px(n: number): number;\nconst a = { fontSize: px(12) };", ["fontSize: px(12)"]],
    ['import { SMALL as S } from "./visuals";\nconst a = { fontSize: S };', ["SMALL as S", "fontSize: S"]],
    ["declare const BASE: number;\nconst a = { fontSize: BASE };", ["fontSize: BASE"]],
    // The scale's sizes, and px of a size at scale 1, through a const or a new scale; a comment or a string is no code.
    [
      'declare const theme: { fontSize?: import("@getpaseo/plugin").PluginFontSizes };\nconst label = { fontSize: scale.small, lineHeight: scale.smallLine };\nconst a = { ...label, fontSize: scale.markLetter, lineHeight: typeScale(theme.fontSize).px((16)) };\n// fontSize: 12\nconst b = "fontSize: 12";',
      [],
    ],
  ];
  assert.deepEqual(
    typeSizesIn(cases.map(([body]) => body)),
    cases.map(([, found]) => found),
  );
});

test("L10: every text size and line height in client/ comes from the type scale of Paseo's Interface size, and the old fixed sizes are gone", () => {
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  assert.ok(files.length > 20, String(files.length));
  assert.deepEqual(
    files.flatMap((file) => handTypeSizes(program, file)),
    [],
  );
  // The pieces that draw text read the scale from the theme they are given, so they redraw at a new size; the screens
  // draw their text through the text block (`Words`), which does the same.
  for (const file of ["visuals.tsx", "words.tsx"]) {
    const code = readFileSync(join(CLIENT, file), "utf8");
    assert.ok(code.includes("typeScale(theme.fontSize)"), file);
    assert.ok(
      nodesIn(parseSource(file, code)).some(
        (n) =>
          (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && propertyName(n.name) === "fontSize",
      ),
      file,
    );
  }
  for (const file of ["connections-page.tsx", "sb-runs-screen.tsx"])
    assert.ok(
      jsxIn(clientFile(program, file), "Words").some((text) => text.attributes.get("theme") === "theme"),
      file,
    );
  // Messages and the threads screen draw no text of their own: the list, the shared pieces and Paseo's rows do.
  for (const file of ["sb-messages-screen.tsx", "sb-threads-screen.tsx"])
    assert.deepEqual(
      ["Words", "Text"].flatMap((tag) => jsxIn(clientFile(program, file), tag).map((text) => printed(text.node))),
      [],
      file,
    );
});

/** The text field and the field blocks a screen draws instead. */
const FIELDS = ["TextInput", "Field", "SearchField"];

/**
 * Where a client file gives a text field a height that does not grow with its text: a `height`, `minHeight` or
 * `maxHeight` of the style of a `TextInput` or of a field block (`Field`, `SearchField`, `client/words.tsx`) or of the
 * element that holds it, that holds a number or a name of a fixed one outside the type scale's `px` (`TypeScale.px`,
 * by the declaration it stands for). A style is followed with the type checker through spreads, both sides of a
 * choice, a style returned by a function of the press state, a const and a function that returns one; a name of a
 * number through the variables it names. Anything inside `px` grows, and so does the larger (`Math.max`) of that and a
 * fixed one, which is a floor under it and clamps nothing.
 */
function fixedFieldHeights(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const at = (node: ts.Node) =>
    `${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`;
  const declarationOf = (n: ts.Node) => resolved(checker, checker.getSymbolAtLocation(n))?.declarations?.[0];
  const fixed = (value: ts.Node, depth: number): boolean => {
    if (depth > 12) return false;
    if (ts.isCallExpression(value) && isScalePx(checker, value)) return false;
    if (ts.isCallExpression(value) && printed(value.expression) === "Math.max")
      return value.arguments.every((argument) => fixed(argument, depth + 1));
    if (ts.isNumericLiteral(value)) return true;
    if (ts.isIdentifier(value) && !(ts.isPropertyAccessExpression(value.parent) && value.parent.name === value)) {
      const declaration = declarationOf(value);
      if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined)
        return fixed(declaration.initializer, depth + 1);
    }
    return ts.forEachChild(value, (child) => fixed(child, depth) || undefined) ?? false;
  };
  const styles = (value: ts.Node | undefined, depth: number): ts.ObjectLiteralExpression[] => {
    if (value === undefined || depth > 12) return [];
    if (ts.isParenthesizedExpression(value) || ts.isJsxExpression(value)) return styles(value.expression, depth);
    if (ts.isObjectLiteralExpression(value))
      return [
        value,
        ...value.properties.flatMap((p) => (ts.isSpreadAssignment(p) ? styles(p.expression, depth + 1) : [])),
      ];
    if (ts.isConditionalExpression(value))
      return [...styles(value.whenTrue, depth + 1), ...styles(value.whenFalse, depth + 1)];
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
  for (const field of FIELDS.flatMap((tag) => jsxIn(file, tag))) {
    const holder = field.node.parent;
    const held = ts.isJsxElement(holder) ? jsx(holder).values.get("style") : undefined;
    for (const style of [...styles(field.values.get("style"), 0), ...styles(held, 0)]) {
      for (const p of style.properties) {
        const key = p.name === undefined ? null : propertyName(p.name);
        const value = ts.isPropertyAssignment(p)
          ? p.initializer
          : ts.isShorthandPropertyAssignment(p)
            ? p.name
            : undefined;
        if (
          (key === "height" || key === "minHeight" || key === "maxHeight") &&
          value !== undefined &&
          fixed(value, 0) &&
          !found.includes(at(p))
        )
          found.push(at(p));
      }
    }
  }
  return found;
}

/** Each source held as a file of its own beside the client's, in one program, and what the field height check finds in each. */
function fieldHeightsIn(bodies: readonly string[]): string[][] {
  const imports =
    'import { View } from "react-native";\nimport { TextInput } from "@getpaseo/plugin/client/ui";\nimport { typeScale } from "./type-scale";\nimport { Field, SearchField } from "./words";\nconst scale = typeScale(undefined);\ndeclare const theme: import("@getpaseo/plugin").PluginTheme;\n';
  const files = bodies.map((body, i) => [join(CLIENT, `l10-field-${i}.tsx`), imports + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) =>
    fixedFieldHeights(program, program.getSourceFile(path)!).map((f) => f.replace(/^[^:]*:\d+: /, "")),
  );
}

test("L10: the field height check finds a text field whose height does not grow with its text, however its style is written", () => {
  const cases: [string, string[]][] = [
    ["const a = <View style={{ height: 34 }}><TextInput style={{ fontSize: scale.base }} /></View>;", ["height: 34"]],
    ['const a = <TextInput style={{ "minHeight": 36 }} />;', ['"minHeight": 36']],
    [
      "function field() {\n  return { height: 36, fontSize: scale.base };\n}\nconst a = <TextInput style={{ ...field(), flex: 1 }} />;",
      ["height: 36"],
    ],
    ["const H = 36;\nconst style = { height: H };\nconst a = <TextInput style={style} />;", ["height: H"]],
    [
      "declare const odd: boolean;\nconst a = <TextInput style={odd ? { height: scale.px(36) } : { height: 36 + 0 }} />;",
      ["height: 36 + 0"],
    ],
    [
      "const a = <View style={({ pressed }: { pressed: boolean }) => ({ height: pressed ? 34 : 35 })}><TextInput /></View>;",
      ["height: pressed ? 34 : 35"],
    ],
    // Through the type scale's px, also of a name; a px that is not the scale's does not grow; a comment is no code.
    [
      "const H = 36;\nconst a = <View style={{ height: scale.px(34) }}><TextInput style={{ height: scale.px(H), minHeight: typeScale(undefined).px(H + 2) }} /></View>;\n// height: 34",
      [],
    ],
    [
      "const fake = { px: (n: number) => n };\nconst a = <TextInput style={{ height: fake.px(36) }} />;",
      ["height: fake.px(36)"],
    ],
    // The larger of a height that grows and a floor under it grows; of two fixed ones, or the smaller, does not.
    [
      "const FLOOR = { touch: 44 };\nconst a = <TextInput style={{ height: Math.max(scale.px(36), FLOOR.touch) }} />;",
      [],
    ],
    [
      "const a = <TextInput style={{ height: Math.max(36, 44), minHeight: Math.min(scale.px(36), 44) }} />;",
      ["height: Math.max(36, 44)", "minHeight: Math.min(scale.px(36), 44)"],
    ],
    // A maximum height that does not grow clamps the field at a large Interface size.
    [
      'const a = <View style={{ maxHeight: 34 }}><TextInput style={{ "maxHeight": 36 }} /></View>;',
      ['"maxHeight": 36', "maxHeight: 34"],
    ],
    // A field block held by a view of a fixed height.
    [
      'const a = <View style={{ height: 34 }}><Field theme={theme} error={false} /></View>;\nconst b = <View style={{ minHeight: 30 }}><SearchField theme={theme} width="100%" /></View>;',
      ["height: 34", "minHeight: 30"],
    ],
  ];
  assert.deepEqual(
    fieldHeightsIn(cases.map(([body]) => body)),
    cases.map(([, found]) => found),
  );
});

test("L10: every text field in client/ grows with its text: its height and its holder's come from the type scale", () => {
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  assert.deepEqual(
    files.flatMap((file) => fixedFieldHeights(program, file)),
    [],
  );
  // The fields the check read (their parents set by the checker): the two text fields of the field blocks, and the
  // search and the fields of the Boxes dialogs and the Connections sheet, drawn with them.
  const count = (tag: string) => files.reduce((sum, file) => sum + jsxIn(file, tag).length, 0);
  assert.deepEqual([count("TextInput"), count("Field") + count("SearchField") >= 6], [2, true]);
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
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined)
      consts.set(n.name.text, [...(consts.get(n.name.text) ?? []), n.initializer]);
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

/** Every "box-none" and "box-only" the client writes, with what stands around it. */
function boxOnly(file: string, code: string): string[] {
  return nodesIn(parseSource(file, code))
    .filter((n) => ts.isStringLiteralLike(n) && /^box-(none|only)$/.test(n.text))
    .map((n) => `${file}: ${printed(n.parent)}`);
}

test("L26: a press on a row's words reaches the row on the web too: a style there knows no box-none, so what lies over the row takes none and its button and switch take theirs", () => {
  assert.deepEqual(boxOnly("client/x.tsx", 'const x = <View style={{ pointerEvents: on ? "box-none" : "auto" }} />;'), [
    'client/x.tsx: on ? "box-none" : "auto"',
  ]);
  assert.deepEqual(
    sourcesIn(["client"]).flatMap(([file, code]) => boxOnly(file, code)),
    ['client/list.tsx: Platform.OS === "web" ? "none" : "box-none"'],
  );
  // On the web "none" holds for all that stands in it, until a part says "auto".
  const taking = (fn: ts.Node, tag: string) =>
    jsxIn(fn, "View")
      .filter((view) => view.elements.some((e) => e.tag === tag))
      .map((view) => objectOf(view.values.get("style")).get("pointerEvents"));
  assert.deepEqual(taking(functionIn("client/list.tsx", "Row"), "WordSlot"), ['"auto"']);
  assert.deepEqual(taking(functionIn("client/list.tsx", "Row"), "Toggle"), ['"auto"']);
  assert.deepEqual(taking(functionIn("client/list.tsx", "Row"), "Cross"), ['"auto"']);
  assert.deepEqual(taking(functionIn("client/claude-screen.tsx", "KeptAgents"), "Button"), ['"auto"']);
});

test("a WordSlot's sizers are hidden on the web (aria-hidden), on iOS and on Android, and none of them can be pressed or focused", () => {
  const hidden = initializers(functionIn("client/visuals.tsx", "WordSlot"), "hidden");
  assert.equal(hidden.length, 1);
  const keys = objectOf(hidden[0]);
  assert.deepEqual(
    ["accessibilityElementsHidden", "importantForAccessibility", "aria-hidden", "pointerEvents"].map((name) =>
      keys.get(name),
    ),
    ["true", '"no-hide-descendants" as const', "true", '"none" as const'],
  );
  const files = sourcesIn(["client"]).filter(([file]) => file.endsWith(".tsx"));
  assert.deepEqual(
    files.flatMap(([file, code]) => liveSizers(file, code)),
    [],
  );
  // The check finds a live button among the sizers, also drawn by an arrow the slot's list calls.
  const shape = `const t = (o: boolean) => <MoreToggle open={o} onPress={f} />;\nconst x = <WordSlot sizers={[t(false)]} shown={null} align="flex-end" />;\n`;
  assert.equal(liveSizers("client/x.tsx", shape).length, 1);
  assert.deepEqual(
    liveSizers("client/x.tsx", shape.replace("<MoreToggle open={o}", "<MoreToggle disabled open={o}")),
    [],
  );
});

// L11: the soft transitions. One home moves a value (client/soft.tsx, with client/motion.ts's length and curve; the
// import allowlist keeps Animated to it, test/import-allowlist.test.ts); the five places use it, and each part that
// opens keeps its spacing inside, so closing ends without a jump.

const ANIMATED_MOVES = /^Animated\.(timing|spring|decay|parallel|sequence|stagger|loop|delay)$/;
const readClient = (file: string) => readFileSync(join(ROOT, file), "utf8");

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
    if (
      ts.isConditionalExpression(n) &&
      conditions.has(printed(n.condition)) &&
      (isJsx(n.whenTrue) || isJsx(n.whenFalse))
    )
      return [printed(n).slice(0, 80)];
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      conditions.has(printed(n.left)) &&
      isJsx(n.right)
    )
      return [printed(n).slice(0, 80)];
    return [];
  });
}

/** Each element of `code` (the file `file`) that holds a SoftPart and spaces its children with a gap, as `file: <Tag style>`. */
function softPartsInGaps(file: string, code: string): string[] {
  return jsxIn(parseSource(file, code)).flatMap((element) =>
    element.elements.some((child) => child.tag === "SoftPart") &&
    /\b(gap|rowGap)\s*:/.test(element.attributes.get("style") ?? "")
      ? [`${file}: <${element.tag} style={${element.attributes.get("style")}}>`]
      : [],
  );
}

test("L11: client/soft.tsx moves a value by one Animated.timing, with client/motion.ts's length and curve, and Reduce Motion turns it off", () => {
  const soft = parseSource("client/soft.tsx", readClient("client/soft.tsx"));
  // Inside the one home, one move: a single Animated.timing, no other kind of move and no Easing of React Native's.
  assert.deepEqual(
    nodesIn(soft).flatMap((n) =>
      (ts.isPropertyAccessExpression(n) && ANIMATED_MOVES.test(printed(n))) ||
      (ts.isIdentifier(n) && n.text === "Easing")
        ? [printed(n)]
        : [],
    ),
    ["Animated.timing"],
  );
  const timing = nodesIn(soft).find(
    (n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "Animated.timing",
  );
  assert.ok(timing, "client/soft.tsx: Animated.timing(value, config)");
  const config = objectOf(timing.arguments[1]);
  assert.deepEqual([...config.keys()].sort(), ["duration", "easing", "toValue", "useNativeDriver"]);
  assert.equal(config.get("easing"), "motionEasing");
  assert.equal(config.get("useNativeDriver"), "false");
  // The move is the one client/motion.ts works out (test/motion.test.ts checks it): its end and its length.
  assert.equal(config.get("toValue"), "move.toValue");
  assert.equal(config.get("duration"), "move.duration");
  assert.deepEqual(initializers(soft, "move").map(printed), ["glideFrom(now, target, reduced)"]);
  const calls = nodesIn(soft).filter(ts.isCallExpression).map(printed);
  assert.ok(
    calls.some((c) => c.startsWith("AccessibilityInfo.isReduceMotionEnabled(")),
    "reads Reduce Motion",
  );
  assert.ok(
    calls.some((c) => c.startsWith('AccessibilityInfo.addEventListener("reduceMotionChanged"')),
    "follows a change of Reduce Motion",
  );
  // A part on its way closed is neither reached nor read: hidden on iOS, Android and the web.
  const hidden = jsxIn(soft).filter((e) => e.attributes.has("accessibilityElementsHidden"));
  assert.ok(
    hidden.length > 0 &&
      hidden.every((e) => e.attributes.has("importantForAccessibility") && e.attributes.has("aria-hidden")),
    "a closing part is hidden from screen readers",
  );
});

test("L11: what a list's row opens, and a section that folds away, open and close as a SoftPart, not at once", () => {
  const row = functionIn("client/list.tsx", "Row");
  assert.deepEqual(softParts(row), ["shown"]);
  assert.deepEqual(shownOnlyWhen(row, "shown"), []);
  // Where a screen holds the row's state (`opened`), it goes by that, and stays open while what it holds is not saved.
  assert.deepEqual(initializers(row, "shown").map(printed), ["open || held"]);
  const section = functionIn("client/list.tsx", "Section");
  assert.deepEqual(softParts(section), ["info.open", "fold.open"]);
  assert.deepEqual(shownOnlyWhen(section, "info.open"), []);
  assert.deepEqual(shownOnlyWhen(section, "fold.open"), []);
});

test("L11: what needs a look opens and closes softly under the Connections page's head; no tab has a folding section of its own, Scheduled runs, Messages and the threads screen take the list's", () => {
  const head = functionIn("client/connections-page.tsx", "Head");
  assert.deepEqual(softParts(head), ["fold?.open === true"]);
  assert.deepEqual(shownOnlyWhen(head, "fold"), []);
  const folding = sourcesIn(["client"]).filter(([file, code]) => softParts(parseSource(file, code)).length > 0);
  assert.deepEqual(folding.map(([file]) => file).sort(), ["client/connections-page.tsx", "client/list.tsx"]);
});

test("L11: the Agent Vault tab's settings, and More settings under its form while not connected, open and close as a SoftPart, not at once", () => {
  const file = "client/settings-screen.tsx";
  const source = parseSource(file, readClient(file));
  // One home for every row of the tab that opens, which the list opens softly.
  assert.deepEqual(softParts(source), []);
  const [row] = nodesIn(functionIn(file, "openingRow")).filter(ts.isReturnStatement);
  const drawn = objectOf(row!.expression);
  assert.deepEqual([drawn.get("more"), drawn.get("opened")], ["part", "{ open, held: held !== null, onToggle }"]);
  assert.deepEqual(shownOnlyWhen(source, "open"), []);
  const opening = (fn: string) =>
    nodesIn(functionIn(file, fn)).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "openingRow");
  assert.deepEqual([opening("NotConnected").length, opening("Connected").length], [1, 1]);
});

/** What shows `node`: each conditional it stands in (`flag` or `!flag` by its branch) and each SoftPart's `open`, outermost first. */
function shownUnder(node: ts.Node): string[] {
  const under: string[] = [];
  for (let child = node, at = node.parent; at !== undefined; child = at, at = at.parent) {
    if (ts.isConditionalExpression(at) && child !== at.condition)
      under.unshift(child === at.whenTrue ? printed(at.condition) : `!${printed(at.condition)}`);
    if (ts.isJsxElement(at) && jsx(at).tag === "SoftPart") under.unshift(`SoftPart ${jsx(at).attributes.get("open")}`);
  }
  return under;
}

/** What the Agent Vault tab draws in `fn`, in order: each piece with its title and what it is shown under. */
function vaultPieces(fn: string): string[][] {
  const pieces = new Set(["ConnectForm", "Section", "InfoSection", "List", "ProjectsSection", "RemoveRow"]);
  return jsxIn(functionIn("client/settings-screen.tsx", fn))
    .filter((e) => pieces.has(e.tag))
    .map((e) => [e.tag, ...(e.attributes.has("title") ? [e.attributes.get("title")!] : []), ...shownUnder(e.node)]);
}

test("F20: the Agent Vault tab shows what comes next first: not connected the form and one closed row under it, connected the status, the projects and then the settings, each row closed", () => {
  const file = "client/settings-screen.tsx";
  // One view or the other, by what the settings lack alone (`asksToConnect`, test/connection-state.test.ts); it changes
  // once what is written has ended, never in the middle of it.
  const host = functionIn(file, "HostSettings");
  assert.deepEqual(
    ["NotConnected", "Connected"].map((view) => jsxIn(host, view).map((e) => shownUnder(e.node))),
    [[["form"]], [["!form"]]],
  );
  assert.deepEqual(initializers(host, "asks").map(printed), ["values !== null && asksToConnect(values)"]);
  assert.deepEqual(
    nodesIn(host)
      .filter((n) => ts.isIfStatement(n) && printed(n).includes("setForm"))
      .map(printed),
    ["if (!saving && form !== asks) setForm(asks);"],
  );
  assert.deepEqual(vaultPieces("NotConnected"), [["ConnectForm"], ["List"]]);
  assert.deepEqual(vaultPieces("Connected"), [
    ["Section", '"Status"'],
    ["List"],
    ["InfoSection", '"Projects"'],
    ["ProjectsSection"],
    ["RemoveRow", "stale.length > 0"],
    ["Section", '"Settings"'],
    ["List"],
  ]);
  // Closed until asked for; a row that holds something not saved is open whatever was pressed.
  const states = (fn: string) => nodesIn(functionIn(file, fn)).filter(ts.isVariableDeclaration).map(printed);
  assert.ok(states("NotConnected").includes("[open, setOpen] = useState(false)"));
  assert.ok(states("Connected").includes("[opened, setOpened] = useState<ReadonlySet<Part>>(new Set())"));
  // The form says first what has to be there, asks in the order one finds the values, the setup guide in its head and what a press does as its last line.
  const [form] = jsxIn(functionIn("client/credentials.tsx", "ConnectForm"), "Section");
  assert.equal(form!.attributes.get("title"), '"Connect Agent Vault"');
  assert.deepEqual(
    [...objectOf(form!.values.get("action"))],
    [
      ["label", '"Setup Guide"'],
      ["icon", '"ExternalLink"'],
      ["onPress", "openGuide"],
    ],
  );
  assert.deepEqual(
    jsxIn(form!.node, "AttentionCard").map((card) => card.children),
    [
      [
        "<Prose>",
        '{address("infisicalUrl")}',
        '{address("projectId")}',
        '{pairLines(pair, connecting, { size: "normal", ownHint: "Client ID and secret are read from the files named under More settings", overOwn: false, help, lock, locked, theme})}',
        '{address("proxyUrl")}',
        "<ConnectLine>",
      ],
    ],
  );
});

test("L13: the Agent Vault tab has one main button at a time: the form's in every state of it, and connected the status row's while something is wrong, or Save while something typed is not saved", () => {
  const [screen, credentials] = ["client/settings-screen.tsx", "client/credentials.tsx"];
  const mains = (node: ts.Node) =>
    jsxIn(node, "Button")
      .filter((b) => b.attributes.get("kind") === '"main"')
      .map((b) => [holderOf(b.node), b.attributes.get("label"), ...shownUnder(b.node)]);
  // Drawn whatever the state, and its word is the view's (`connectRow`); no other button of either file is one.
  const both = [screen, credentials].flatMap((file) => mains(parseSource(file, readClient(file))));
  assert.deepEqual(both, [["ConnectForm", "row.button"]]);
  // A list's main button is that of the row it names.
  const next = (fn: string) => jsxIn(functionIn(screen, fn), "List").map((l) => l.attributes.get("next"));
  assert.deepEqual(next("NotConnected"), [undefined]);
  assert.deepEqual(next("Connected"), ['status.tone === "danger" && !unsaved ? "status" : null', undefined]);
  // Save is the save line's.
  const lines = (fn: string) => jsxIn(functionIn(screen, fn), "SaveLine").map((l) => shownUnder(l.node));
  assert.deepEqual([lines("NotConnected"), lines("Connected")], [[], [["unsaved"]]]);
});

test("L11: the gap check finds a SoftPart in a container that spaces its children with a gap", () => {
  const code =
    "const A = ({ a }: { a: boolean }) => (\n  <View style={{ padding: 4, gap: 8 }}>\n    <Text>x</Text>\n    <SoftPart open={a}>\n      <Text>y</Text>\n    </SoftPart>\n  </View>\n);\n";
  assert.deepEqual(softPartsInGaps("client/a.tsx", code), ["client/a.tsx: <View style={{ padding: 4, gap: 8 }}>"]);
  assert.deepEqual(softPartsInGaps("client/a.tsx", code.replace("gap: 8", "marginTop: 8")), []);
});

test("L11: no SoftPart stands in a container with a gap, so closing ends without a jump: the spacing is inside the part", () => {
  const files = sourcesIn(["client"]);
  assert.ok(
    files.flatMap(([file, code]) => jsxIn(parseSource(file, code), "SoftPart")).length >= 3,
    "the three parts that open: a list's row, a section, Connection settings",
  );
  assert.deepEqual(
    files.flatMap(([file, code]) => softPartsInGaps(file, code)),
    [],
  );
});

/**
 * Where a client file outside `client/visuals.tsx` draws text at the title size (L18): a string "title" handed where a
 * size or line of the type scale goes (`size="title"`, `textOf("title")`), or the scale's `title` or `titleLine` read,
 * found by the type the place takes, however it is written. No tab and no screen has a page title of its own: Paseo
 * names both. `ScreenTitle` is the only text at that size.
 */
const OWN_TITLE_SIZE = new Set(["visuals.tsx", "type-scale.ts"]);

function titleSizes(program: ts.Program): string[] {
  const checker = program.getTypeChecker();
  const scaleKeys = (type: ts.Type | undefined) => {
    const parts = type === undefined ? [] : type.isUnion() ? type.types : [type];
    const words = new Set(parts.filter((t) => t.isStringLiteral()).map((t) => (t as ts.StringLiteralType).value));
    return words.has("title") && words.has("base") && words.has("small");
  };
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(CLIENT + "/") || OWN_TITLE_SIZE.has(file.fileName.slice(CLIENT.length + 1))) continue;
    for (const node of nodesIn(file)) {
      let hit = false;
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === "title")
        hit = scaleKeys(checker.getContextualType(node));
      const key = ts.isIdentifier(node) || (ts.isStringLiteral(node) && ts.isElementAccessExpression(node.parent));
      if (key && (node.text === "title" || node.text === "titleLine")) {
        const symbol =
          ts.isIdentifier(node) && ts.isBindingElement(node.parent) && node.parent.propertyName === node
            ? checker.getTypeAtLocation(node.parent.parent).getProperty(node.text)
            : checker.getSymbolAtLocation(node);
        hit = symbol?.declarations?.some((d) => d.getSourceFile().fileName === join(CLIENT, "type-scale.ts")) ?? false;
      }
      if (hit)
        found.push(
          `${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.parent.getText()}`,
        );
    }
  }
  return found;
}

test("L18: the title check finds text at the title size outside visuals.tsx, however it is written, and lets a title prop pass", () => {
  const cases: [string, number][] = [
    ['import { Words } from "./words";\nexport const a = (t: any) => <Words theme={t} size="title">A</Words>;', 1],
    [
      'import { Words } from "./words";\nexport const a = (t: any) => <Words theme={t} size="base" line="title">A</Words>;',
      1,
    ],
    ['import { Words } from "./words";\nexport const a = (t: any) => <Words theme={t} size={"title"}>A</Words>;', 1],
    ['import { typeScale } from "./type-scale";\nexport const a = typeScale(16).title;', 1],
    ['import { typeScale } from "./type-scale";\nexport const a = typeScale(16)["titleLine"];', 1],
    ['import { typeScale } from "./type-scale";\nexport const { title: a } = typeScale(16);', 1],
    [
      'import { textOf, typeScale } from "./type-scale";\nexport const a = textOf("title", undefined, typeScale(16));',
      1,
    ],
    ['import { Words } from "./words";\nexport const a = (t: any) => <Words theme={t} size="base">title</Words>;', 0],
    ['export const a = { title: "title" };', 0],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `l18-case-${i}.tsx`), body] as const);
  const all = titleSizes(clientProgram(new Map(files)));
  assert.deepEqual(
    files.map((_, i) => all.filter((f) => f.startsWith(`l18-case-${i}.tsx:`)).length),
    cases.map(([, n]) => n),
  );
});

test("L18: no tab or screen draws a page title: no text of the client outside visuals.tsx is at the title size, and none takes ScreenTitle", () => {
  assert.deepEqual(titleSizes(clientProgram()), []);
  const users = sourcesIn(["client"])
    .filter(([file, code]) => !file.endsWith("visuals.tsx") && /<ScreenTitle\b/.test(code))
    .map(([file]) => file);
  assert.deepEqual(users, []);
});

/**
 * Where an action of the client stands outside a card (L22): a `Button` none of whose places is inside a card
 * (`AttentionCard`, a `List`, Paseo's `SettingsCard`, a More panel's `Facts`, or a view framed by
 * client/edges.ts's `cardEdge` or `openEdge`, such as a project's own card). Its place is followed through
 * the code, not the text: up its JSX parents; through a const that holds it (`const toggle = <Button …/>`) to each
 * place the const is read; through the function it stands in to each place that function is drawn or called. One
 * place no card holds (a function nobody draws, such as a tab's root) is a finding. The blocks that are a line of their
 * own above the cards (`SummaryLine`) and a `Dialog`, a card of its own, end the walk too (`isCardOf`). Handed to a
 * component as a prop (or as its children), the action's place is where that component draws the prop; in what a
 * `ListRow` shows under it or opens, it stands in the list's card.
 */
function looseActions(program: ts.Program): string[] {
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter((f) => f.fileName.startsWith(CLIENT + "/") && f.fileName.endsWith(".tsx"));
  const at = (node: ts.Node) =>
    `${node.getSourceFile().fileName.slice(CLIENT.length + 1)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const references = new Map<ts.Symbol, ts.Identifier[]>();
  for (const file of program.getSourceFiles().filter((f) => !f.isDeclarationFile))
    for (const node of nodesIn(file)) {
      // An import names a component, it does not draw it.
      if (!ts.isIdentifier(node) || ts.isImportSpecifier(node.parent)) continue;
      const symbol = resolved(checker, checker.getSymbolAtLocation(node));
      if (symbol === undefined || symbol.declarations?.some((d) => (d as ts.NamedDeclaration).name === node)) continue;
      references.set(symbol, [...(references.get(symbol) ?? []), node]);
    }
  const isCard = isCardOf(checker);
  /** What a list's row always shows under it or opens: the list draws it in its card. */
  const isRowPart = (node: ts.Node): boolean =>
    ts.isPropertyAssignment(node) &&
    ["below", "more"].includes(node.name.getText()) &&
    // By where the property is declared: a union narrowed to one of its kinds no longer has its name.
    (checker.getContextualType(node.parent)?.getProperty(node.name.getText())?.declarations ?? []).some(
      (d) => d.getSourceFile().fileName === join(CLIENT, "list.tsx"),
    );
  type Place = "card" | "loose" | "edge";
  /** All places as one: loose if one is, a card if all are (and there is one), else at the edge. */
  const all = (places: Place[]): Place =>
    places.length === 0 || places.includes("loose") ? "loose" : places.every((p) => p === "card") ? "card" : "edge";
  const held = new Map<ts.Node, Map<ts.Node | null, Place>>();
  /** Every place `name` (a declaration's name) is read, climbed up to `edge`; one read nowhere is loose. */
  const everyRead = (declaration: ts.Node, name: ts.Identifier, edge: ts.Node | null): Place => {
    const memo = held.get(declaration) ?? new Map<ts.Node | null, Place>();
    held.set(declaration, memo);
    const known = memo.get(edge);
    if (known !== undefined) return known;
    memo.set(edge, "card"); // a place that leads back to itself adds nothing
    const symbol = checker.getSymbolAtLocation(name);
    const answer = all((symbol === undefined ? [] : (references.get(symbol) ?? [])).map((r) => climb(r, edge)));
    memo.set(edge, answer);
    return answer;
  };
  /** The prop `prop` as the component drawn by `tag` takes it apart from its first parameter, with that component. */
  const propOf = (tag: ts.JsxTagNameExpression, prop: string): { binding: ts.BindingElement; fn: ts.Node } | null => {
    const symbol = resolved(checker, checker.getSymbolAtLocation(ts.isPropertyAccessExpression(tag) ? tag.name : tag));
    const d = symbol?.declarations?.[0];
    const fn =
      d !== undefined && ts.isFunctionDeclaration(d)
        ? d
        : d !== undefined &&
            ts.isVariableDeclaration(d) &&
            d.initializer !== undefined &&
            ts.isArrowFunction(d.initializer)
          ? d.initializer
          : null;
    const first = fn?.parameters[0]?.name;
    if (fn === null || first === undefined || !ts.isObjectBindingPattern(first)) return null;
    const binding = first.elements.find(
      (b) => ((b.propertyName ?? b.name) as ts.Identifier).text === prop && ts.isIdentifier(b.name),
    );
    return binding === undefined ? null : { binding, fn };
  };
  /**
   * Where `node` stands, climbed up to `edge` (a component whose prop it is read as, or null for the whole client):
   * in a card, loose, or at the edge, where the component's place decides.
   */
  const climb = (node: ts.Node, edge: ts.Node | null): Place => {
    let prop: string | null = null;
    for (let prev = node, up = node.parent; up !== undefined; prev = up, up = up.parent) {
      if (up === edge) return "edge";
      if (isRowPart(up)) return "card";
      if (ts.isJsxAttribute(up)) prop = up.name.getText();
      if (ts.isJsxElement(up) && prev !== up.openingElement) prop = "children";
      if (ts.isJsxElement(up) || ts.isJsxSelfClosingElement(up)) {
        const tag = ts.isJsxElement(up) ? up.openingElement.tagName : up.tagName;
        if (isCard(tag)) return "card";
        // Handed to a component as a prop: where that component draws it, and where this element stands if it
        // draws it outside a card of its own.
        const taken = prop === null ? null : propOf(tag, prop);
        if (taken !== null) {
          const inside = everyRead(taken.binding, taken.binding.name as ts.Identifier, taken.fn);
          if (inside !== "edge") return inside;
        }
        prop = null;
      }
      if (
        (ts.isVariableDeclaration(up) || ts.isFunctionDeclaration(up)) &&
        up.name !== undefined &&
        ts.isIdentifier(up.name)
      )
        return everyRead(up, up.name, edge);
    }
    return "loose";
  };
  const found: string[] = [];
  for (const file of files)
    for (const e of jsxIn(file)) {
      const tag = tagOf(checker, ts.isJsxElement(e.node) ? e.node.openingElement.tagName : e.node.tagName);
      if (tag === "visuals.tsx:Button" && !BLOCK_FILES.has(file.fileName))
        if (climb(e.node, null) !== "card") found.push(`${at(e.node)}: ${e.attributes.get("label") ?? "?"}`);
    }
  return found;
}

test("L22: the card check finds an action no card holds, however it reaches its place, and lets one in a card pass", () => {
  const head =
    'import { View } from "react-native";\nimport { SettingsSection } from "@getpaseo/plugin/client/ui";\nimport { AttentionCard, Button } from "./visuals";\nimport { cardEdge } from "./edges";\nimport type { ListRow } from "./list";\ndeclare const t: any;\n';
  const go = '<Button label="Go" onPress={() => {}} theme={t} />';
  const cases: [string, number][] = [
    [`export const A = () => <AttentionCard theme={t} lines="strong" tone="neutral">${go}</AttentionCard>;`, 0],
    [`export const A = () => <View>${go}</View>;`, 1],
    [`export function A() { const b = ${go}; return <View>{b}</View>; }`, 1],
    [
      `export function A() { const b = ${go}; return <AttentionCard theme={t} lines="strong" tone="neutral">{b}</AttentionCard>; }`,
      0,
    ],
    [
      `function Row({ end }: { end: any }) { return <View>{end}</View>; }\nexport const A = () => <AttentionCard theme={t} lines="strong" tone="neutral"><Row end={${go}} /></AttentionCard>;`,
      0,
    ],
    [
      `function Row({ end }: { end: any }) { return <View>{end}</View>; }\nexport const A = () => <Row end={${go}} />;`,
      1,
    ],
    [
      `function Card({ children }: { children: any }) { return <AttentionCard theme={t} lines="strong" tone="neutral">{children}</AttentionCard>; }\nexport const A = () => <View><Card>${go}</Card></View>;`,
      0,
    ],
    [
      `function Soft({ children }: { children: any }) { return <View>{children}</View>; }\nexport const A = () => <AttentionCard theme={t} lines="strong" tone="neutral"><Soft>${go}</Soft></AttentionCard>;\nexport const B = () => <Soft>${go}</Soft>;`,
      1,
    ],
    [`export const A = () => <View style={{ ...cardEdge(t, "strong") }}>${go}</View>;`, 0],
    [`const frame = { ...cardEdge(t, "strong") };\nexport const A = () => <View style={frame}>${go}</View>;`, 0],
    [
      `function Lost() { return ${go}; }\nexport const A = () => <AttentionCard theme={t} lines="strong" tone="neutral"><View /></AttentionCard>;`,
      1,
    ],
    [`export function Part() { return <SettingsSection title="A" trailing={${go}}>{null}</SettingsSection>; }`, 1],
    // What a list's row shows under it and opens is drawn in the list's card; the same words elsewhere are not.
    [`const row = (): ListRow => ({ key: "a", title: "A", below: ${go}, more: <View>${go}</View> });`, 0],
    [`const row = () => ({ key: "a", title: "A", below: ${go} });`, 1],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `l22-case-${i}.tsx`), head + body] as const);
  const all = looseActions(clientProgram(new Map(files)));
  assert.deepEqual(
    files.map((_, i) => all.filter((f) => f.startsWith(`l22-case-${i}.tsx:`)).length),
    cases.map(([, n]) => n),
  );
});

test("L22: every action of the client stands in a card", () => {
  assert.deepEqual(looseActions(clientProgram()), []);
});

/**
 * Where a client file draws an edge in a state's colour (L23): a `border…Color` whose value reads one of Paseo's
 * theme colours `status…` (`statusDanger`, `statusWarning`, …), however it is reached (a member, an element access,
 * a destructured name, a choice). No card has a coloured edge; colour stands in pills alone, whose edge comes from
 * `pillColors` in client/colors.ts, no style. A text field is no card: `Field` (client/words.tsx) draws its edge in
 * the danger colour while its value is wrong, as Paseo's own inputs do, and is left out.
 */
const FIELD_EDGE = "words.tsx:Field";
const EDGE_KEYS = /^border(?:Top|Bottom|Left|Right)?Color$/;
const STATE_COLOUR = /^status[A-Z]/;

function colouredEdges(program: ts.Program): string[] {
  const checker = program.getTypeChecker();
  const fromPaseo = (symbol: ts.Symbol | undefined) =>
    symbol?.declarations?.some((d) => d.getSourceFile().isDeclarationFile) ?? false;
  const stateColour = (node: ts.Node): boolean => {
    if (ts.isPropertyAccessExpression(node))
      return STATE_COLOUR.test(node.name.text) && fromPaseo(checker.getSymbolAtLocation(node.name));
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      return (
        STATE_COLOUR.test(node.argumentExpression.text) &&
        fromPaseo(checker.getTypeAtLocation(node.expression).getProperty(node.argumentExpression.text))
      );
    if (ts.isIdentifier(node)) {
      const d = checker.getSymbolAtLocation(node)?.declarations?.[0];
      if (d === undefined || !ts.isBindingElement(d)) return false;
      const key = (d.propertyName ?? d.name) as ts.Identifier;
      return STATE_COLOUR.test(key.text) && fromPaseo(checker.getTypeAtLocation(d.parent).getProperty(key.text));
    }
    return false;
  };
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(CLIENT + "/")) continue;
    for (const node of nodesIn(file))
      if (
        ts.isPropertyAssignment(node) &&
        EDGE_KEYS.test(propertyName(node.name) ?? "") &&
        `${file.fileName.slice(CLIENT.length + 1)}:${topFunction(node)?.name?.text}` !== FIELD_EDGE &&
        nodesIn(node.initializer).some(stateColour)
      )
        found.push(
          `${file.fileName.slice(CLIENT.length + 1)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`,
        );
  }
  return found;
}

test("L23: the edge check finds an edge in a state's colour, however the colour is reached, and lets a fill and the card line pass", () => {
  const head =
    'import type { PluginTheme } from "@getpaseo/plugin";\ndeclare const theme: PluginTheme;\ndeclare const on: boolean;\n';
  const cases: [string, number][] = [
    ["export const a = { borderColor: theme.colors.statusDanger };", 1],
    ["export function Field() { return { borderColor: theme.colors.statusDanger }; }", 1],
    ['export const a = { borderTopColor: theme.colors["statusWarning"] };', 1],
    ["const { statusDanger: red } = theme.colors;\nexport const a = { borderColor: red };", 1],
    ["export const a = { borderLeftColor: on ? theme.colors.statusSuccess : theme.colors.border };", 1],
    ["export const a = { borderColor: theme.colors.border };", 0],
    ["export const a = { backgroundColor: theme.colors.statusDanger };", 0],
    ['const statusDanger = "#f00";\nexport const a = { borderColor: statusDanger };', 0],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `l23-case-${i}.tsx`), head + body] as const);
  const all = colouredEdges(clientProgram(new Map(files)));
  assert.deepEqual(
    files.map((_, i) => all.filter((f) => f.startsWith(`l23-case-${i}.tsx:`)).length),
    cases.map(([, n]) => n),
  );
});

test("L23: no card of the client has an edge in a state's colour: AttentionCard takes no tone, colour stands only in pills", () => {
  assert.deepEqual(colouredEdges(clientProgram()), []);
});

/** The building blocks that set how text looks beside its size: the shared pieces, the text block and the scale (L24). */
const TEXT_BLOCKS = ["client/visuals.tsx", "client/words.tsx", "client/type-scale.ts"];
/** The style keys of a text's look beside its size and line height (those are L10's). */
const TEXT_LOOK =
  /^(fontWeight|fontFamily|fontStyle|letterSpacing|textTransform|textDecorationLine|textDecorationStyle)$/;

/**
 * Where a client file sets a text's look by hand (L24): a key of `TEXT_LOOK` (a style key however quoted or computed, a
 * shorthand, a JSX attribute) outside `TEXT_BLOCKS`; inside them, a `fontWeight` or `fontFamily` whose value holds a
 * literal of its own rather than one of `WEIGHTS` or the code font of `textOf`.
 */
function handTextLooks(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const block = TEXT_BLOCKS.includes(file);
  const found: string[] = [];
  for (const node of nodesIn(source)) {
    let key: string | null = null;
    let value: ts.Node | undefined;
    if (ts.isPropertyAssignment(node)) [key, value] = [propertyName(node.name), node.initializer];
    else if (ts.isShorthandPropertyAssignment(node)) [key, value] = [node.name.text, node.name];
    else if (ts.isJsxAttribute(node)) [key, value] = [propertyName(node.name), node.initializer];
    if (key === null || !TEXT_LOOK.test(key)) continue;
    const literal =
      value !== undefined &&
      nodesIn(value).some(
        (n) => ts.isStringLiteral(n) || ts.isNumericLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n),
      );
    if (!block || (/^(fontWeight|fontFamily)$/.test(key) && literal))
      found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`);
  }
  return found;
}

test("L24: the text look check finds a weight, a font or another look of a text set by hand, however it is written", () => {
  const cases: [string, string, number][] = [
    ["client/a-screen.tsx", 'const a = { fontWeight: "600" };', 1],
    ["client/a-screen.tsx", 'const a = { "fontFamily": "monospace", ["letterSpacing"]: 1 };', 2],
    ["client/a-screen.tsx", "const fontWeight = WEIGHTS.bold;\nconst a = { fontWeight };", 1],
    ["client/a-screen.tsx", 'const a = <Label textTransform="uppercase" />;', 1],
    ["client/a-screen.tsx", 'const a = { fontStyle: "italic", textDecorationLine: "underline" };', 2],
    // A screen names a weight to `Words`; a comment or a string is no code.
    [
      "client/a-screen.tsx",
      'const a = <Words weight="semibold" caps />;\n// fontWeight: "600"\nconst b = "fontWeight";',
      0,
    ],
    // In the building blocks: a weight of `WEIGHTS` and the code font of `textOf`, never a literal of their own.
    ["client/visuals.tsx", 'const a = { fontWeight: on ? WEIGHTS.semibold : "400" };', 1],
    ["client/visuals.tsx", 'const a = { fontFamily: "monospace", fontWeight: 700 };', 2],
    ["client/words.tsx", "const a = { fontWeight: WEIGHTS[weight], letterSpacing: CAPS_SPACING };", 0],
    [
      "client/visuals.tsx",
      'const a = { ...textOf("code", undefined, scale, Platform.OS), textDecorationLine: "underline" };',
      0,
    ],
  ];
  assert.deepEqual(
    cases.map(([file, code]) => handTextLooks(file, code).length),
    cases.map(([, , n]) => n),
  );
});

test("L24: no screen sets a text's weight, font or look of its own: only the building blocks do, from Paseo's names", () => {
  assert.deepEqual(
    sourcesIn(["client"]).flatMap(([file, code]) => handTextLooks(file, code)),
    [],
  );
});

// L26: the one list (client/list.tsx) and the five distances of a page (`SPACE`, client/shapes.ts). A row's measures and
// the line between two rows reach no screen (the import allowlist, L12), so what is left to check here is the block
// itself and the distances a screen writes.

test("L26: a list's row is as Paseo's settings row, with one place each for its mark, its texts, its pill, its button and its chevron, and one main button at most, that of the row the list names", () => {
  // `createCardRowGeometry` of Paseo 0.21.6: 16 inside, 52 high pointer-sized and 58 touch-sized, the control 24 or 16 away.
  assert.deepEqual(SPACE, { xs: 4, s: 8, m: 12, l: 16, xl: 24 });
  assert.equal(ROW_PADDING, SPACE.l);
  assert.deepEqual(ROW.minHeight, { touch: 58, pointer: 52 });
  assert.deepEqual(ROW.apart, { touch: SPACE.l, pointer: SPACE.xl });
  const list = functionIn("client/list.tsx", "List");
  assert.deepEqual(
    jsxIn(list, "Row").map((row) => row.attributes.get("main")),
    ["row.key === next"],
  );
  const kinds = (name: string) =>
    jsxIn(functionIn("client/list.tsx", name), "Button").map((b) => [
      b.attributes.get("size"),
      b.attributes.get("kind") ?? "side",
    ]);
  // The row's own, as the main one or not; those of what a row opens; and the hidden ones both are as wide as.
  assert.deepEqual(kinds("Row"), [
    ['"small"', '"main"'],
    ['"small"', "side"],
  ]);
  assert.deepEqual([kinds("RowMore"), kinds("sizersOf")], [[['"small"', "side"]], [['"small"', "side"]]]);
  for (const name of ["Row", "RowMore"])
    assert.deepEqual(
      jsxIn(functionIn("client/list.tsx", name), "WordSlot").map((slot) => [
        slot.attributes.get("sizers"),
        slot.attributes.get("align"),
      ]),
      [["sizersOf(widths, theme)", '"stretch"']],
      name,
    );
  const file = parseSource("client/list.tsx", readFileSync(join(CLIENT, "list.tsx"), "utf8"));
  // One pill, the row's own, drawn by the shared piece in the colours of its tone; no count pill in a head.
  assert.deepEqual(
    jsxIn(file, "StatusPill").map((p) => Object.fromEntries(p.attributes)),
    [{ tone: "pill.tone", label: "pill.word", theme: "theme" }],
  );
  // At the right in this order: the pill, the button, the chevron; under the row what it always shows (`below`), then
  // its notes, and last what it opens.
  const row = functionIn("client/list.tsx", "Row").getText();
  const places = ["<StatusPill", "<WordSlot", "<Chevron", "{row.below}", "<Note", "{row.more}"].map((part) =>
    row.indexOf(part),
  );
  assert.ok(!places.includes(-1), String(places));
  assert.deepEqual(
    places,
    [...places].sort((a, b) => a - b),
  );
  // Rows without a chevron keep its room beside a pill or a switch as beside a button, so all of them end at one edge.
  assert.match(
    functionIn("client/list.tsx", "endsOf").getText(),
    /\(row\.action \|\| row\.pill \|\| row\.toggle \|\| row\.cross\) && opens\(row\)/,
  );
  assert.match(row, /\(action \|\| pill \|\| toggle \|\| cross\) && chevrons/);
  // The chevron points right while closed and where a press leads elsewhere, down while open.
  assert.deepEqual(
    jsxIn(functionIn("client/list.tsx", "Chevron"), "Icon").map((i) => i.attributes.get("name")),
    ['down ? "ChevronDown" : "ChevronRight"'],
  );
});

test("L26: a list's switch stands at the row's end with its full name read aloud, its word once over the column and never read; an explanation stands behind the info sign after a section's title", () => {
  const row = functionIn("client/list.tsx", "Row");
  assert.deepEqual(
    jsxIn(row, "Toggle").map((t) => [t.attributes.get("label"), t.attributes.get("disabled")]),
    [["toggle.label", "toggle.disabled"]],
  );
  assert.deepEqual(
    jsxIn(functionIn("client/list.tsx", "List"), "Over").map((o) => o.attributes.get("word")),
    ["over"],
  );
  const [over] = jsxIn(functionIn("client/list.tsx", "Over"), "View");
  assert.ok(over!.attributes.has("aria-hidden") && over!.attributes.has("accessibilityElementsHidden"));
  const head = functionIn("client/list.tsx", "Section");
  const sign = (within: ReturnType<typeof jsxIn>) =>
    within.filter((p) => p.tag === "Pressable" && p.attributes.get("accessibilityLabel") === "info.label");
  assert.deepEqual(
    sign(jsxIn(head)).map((p) => [p.attributes.get("aria-expanded"), p.attributes.get("onPress")]),
    [["info.open", "info.onToggle"]],
  );
  // The sign and the title share a row that never breaks: on a phone the head's own row does.
  const beside = jsxIn(head, "View").filter((v) => sign(childrenOf(v.node).elements).length > 0);
  assert.deepEqual(
    beside.map((v) => [childrenOf(v.node).children[0], v.attributes.get("style")?.includes("flexWrap")]),
    [["{name}", false]],
  );
});

test("L26: a row that is marked for what is done with several is one checkbox, its tick at the row's end where a chevron stands else", () => {
  const row = functionIn("client/list.tsx", "Row");
  assert.deepEqual(
    jsxIn(row, "Pressable").map((p) => [p.attributes.get("accessibilityRole"), p.attributes.get("onPress")]),
    [
      ['"checkbox"', "tick.onToggle"],
      ['"button"', "row.go ?? onToggle"],
    ],
  );
  // The chevron's place holds the tick instead of it, never both.
  const text = row.getText();
  assert.match(text, /\{tick \? \([^]*?<TickBox on=\{tick\.on\}[^]*?\) : pressed \? \([^]*?<Chevron/);
  // One box for every tick the client draws: a row's.
  const boxes = sourcesIn(["client"]).flatMap(([file, code]) =>
    jsxIn(parseSource(file, code), "TickBox").map((b) => `${file} ${b.attributes.get("on")}`),
  );
  assert.deepEqual(boxes, ["client/list.tsx tick.on"]);
});

test("L26: a tick that can't be changed now, as its dialog saves, takes no press and says so", () => {
  const [tick] = jsxIn(functionIn("client/list.tsx", "Row"), "Pressable");
  assert.equal(tick?.attributes.get("accessibilityRole"), '"checkbox"');
  assert.equal(tick?.attributes.get("disabled"), "tick.disabled");
  assert.match(tick?.attributes.get("accessibilityState") ?? "", /\bdisabled: tick\.disabled === true\b/);
});

test("L26: a row's cross stands before the chevron, says in full what goes, is as big as a finger needs, and keeps the keyboard's focus while it takes no press", () => {
  const row = functionIn("client/list.tsx", "Row").getText();
  assert.ok(row.indexOf("<Toggle") < row.indexOf("<Cross") && row.indexOf("<Cross") < row.indexOf("<Chevron"));
  const theme = { colors: { foregroundMuted: "muted" }, fontSize: {} };
  const cross = mounted<[object], Drawn>("client/list.tsx", "Cross", {
    ...{ TARGET, ROW, useControlSizing: () => "touch" },
    typeScale: () => ({ px: (size: number) => size }),
    ...{ quietTextColor: () => "quiet", mutedTextColor: () => "muted" },
  });
  let pressed = 0;
  const drawn = (busy: boolean) =>
    drawnIn(cross({ cross: { label: "Take x from y", busy, onPress: () => pressed++ }, theme }), "Pressable")[0]!.props;
  const free = drawn(false);
  assert.equal(free.accessibilityLabel, "Take x from y");
  const style = (free.style as (state: { pressed: boolean }) => Record<string, unknown>)({ pressed: false });
  assert.deepEqual([style.width, style.height], [44, 44]);
  (free.onPress as () => void)();
  const busy = drawn(true);
  assert.equal(busy.onPress, undefined);
  assert.deepEqual([busy["aria-disabled"], "disabled" in busy], [true, false]);
  assert.equal(pressed, 1);
});

const DISTANCE =
  /^(?:(?:padding|margin)(?:Top|Bottom|Left|Right|Start|End|Horizontal|Vertical)?|gap|rowGap|columnGap|minHeight)$/;

/**
 * Each distance `code` writes itself (L26): a padding, a margin, a gap or a least height, by which a line gets its air
 * too (a style key however quoted, or a shorthand), whose value is or holds a number other than 0, in place, on either side of a choice, in a sum, or through a const of
 * the file or a field of one. A name from another file is no number of this one: the import allowlist says which.
 */
function ownDistances(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const consts = new Map<string, ts.Expression>();
  for (const n of nodesIn(source))
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined)
      consts.set(n.name.text, n.initializer);
  const bare = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) ? bare(e.expression) : e;
  const holds = (expression: ts.Expression, depth: number): boolean => {
    const e = bare(expression);
    if (depth > 6) return true;
    if (ts.isNumericLiteral(e)) return Number(e.text) !== 0;
    if (ts.isPrefixUnaryExpression(e)) return holds(e.operand, depth + 1);
    if (ts.isConditionalExpression(e)) return holds(e.whenTrue, depth + 1) || holds(e.whenFalse, depth + 1);
    if (ts.isBinaryExpression(e)) return holds(e.left, depth + 1) || holds(e.right, depth + 1);
    if (ts.isCallExpression(e)) return e.arguments.some((a) => holds(a, depth + 1));
    if (ts.isIdentifier(e)) return consts.has(e.text) && holds(consts.get(e.text)!, depth + 1);
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      const held = consts.get(e.expression.text);
      const object = held === undefined ? undefined : bare(held);
      if (object === undefined || !ts.isObjectLiteralExpression(object)) return false;
      const field = object.properties.find((p) => p.name !== undefined && propertyName(p.name) === e.name.text);
      return field !== undefined && ts.isPropertyAssignment(field) && holds(field.initializer, depth + 1);
    }
    return false;
  };
  return nodesIn(source).flatMap((n) => {
    const value = ts.isPropertyAssignment(n) ? n.initializer : ts.isShorthandPropertyAssignment(n) ? n.name : null;
    if (value === null || !DISTANCE.test(propertyName((n as ts.PropertyAssignment).name) ?? "")) return [];
    return holds(value, 0)
      ? [`${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${n.getText()}`]
      : [];
  });
}

test("L26: the distance check finds a padding, a margin, a gap or a least height a file writes itself, however it is written, and lets SPACE and 0 pass", () => {
  const cases: [string, number][] = [
    ["const a = { gap: SPACE.s, marginTop: 0, paddingHorizontal: -SPACE.m };", 0],
    ["const a = { width: 10, borderWidth: 1, flex: 1 };", 0],
    ["const a = { gap: rows.length > 1 ? SPACE.s : 0 };", 0],
    ["const a = { gap: 10 };", 1],
    ['const a = { "marginLeft": -4, ["paddingTop"]: 2 };', 2],
    ["const a = { paddingVertical: phone ? SPACE.s : 6 };", 1],
    ["const a = { marginTop: SPACE.s + 2 };", 1],
    ["const GAP = 10;\nconst a = { rowGap: GAP };", 1],
    ["const OWN = { gap: 0, wide: 10 } as const;\nconst a = { columnGap: OWN.wide, rowGap: OWN.gap };", 1],
    ["const gap = 6;\nconst a = { gap };", 1],
    ["const a = { marginBottom: scale.px(10) };", 1],
    ["const a = { minHeight: 52 };", 1],
    ["const a = { minHeight: 0, minWidth: 120, height: 8 };", 0],
  ];
  assert.deepEqual(
    cases.map(([code]) => ownDistances("client/a.tsx", code).length),
    cases.map(([, n]) => n),
  );
});

/**
 * The texts `file` writes under these names, as a property or an attribute (`hint: "…"`, `label={open ? "…" : "…"}`),
 * each with the code between a template's texts as "…"; not those of a list (a dialog's sentences) or inside a call.
 */
function textsUnder(file: string, names: readonly string[]): string[] {
  const texts = (node: ts.Expression): string[] => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isTemplateExpression(node))
      return [[node.head, ...node.templateSpans.map((s) => s.literal)].map((t) => t.text).join("…")];
    if (ts.isParenthesizedExpression(node)) return texts(node.expression);
    if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
    return [];
  };
  return nodesIn(parseSource(file, readClient(file))).flatMap((node) => {
    if (!(ts.isPropertyAssignment(node) || ts.isJsxAttribute(node)) || node.initializer === undefined) return [];
    if (!names.includes(propertyName(node.name) ?? "")) return [];
    const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
    return value === undefined || ts.isJsxElement(value) ? [] : texts(value as ts.Expression);
  });
}

test("L27: a row of the Agent Vault tab is short: its name has at most 40 characters, its quiet line at most 80; one thought stands without its full stop, two sentences each with it", () => {
  // Each file with the names its quiet lines go by: a view model's, a typed value's, a row's while it is held open.
  const files: Record<string, string[]> = {
    "client/settings-screen.tsx": ["hint", "text", "held"],
    "client/credentials.tsx": ["hint"],
    "client/connection-state.ts": ["line", "text", "reason"],
    "client/removed-projects.ts": ["hint"],
  };
  const names = Object.keys(files).flatMap((file) => textsUnder(file, ["title", "label"]));
  const lines = Object.entries(files).flatMap(([file, under]) => textsUnder(file, under));
  assert.ok(names.length > 50 && lines.length > 30, `${names.length}, ${lines.length}`);
  for (const name of names) assert.ok(name.length <= 40, `${name}: ${name.length}`);
  for (const line of lines) {
    assert.ok(line.length <= 80, `${line}: ${line.length}`);
    assert.equal(/\.$/.test(line), /[.!?] /.test(line), line);
  }
});

test("L28: a section being read shows its title and grey rows, each as high as a list's row, and a screen reader hears one word instead of them", () => {
  const section = functionIn("client/list.tsx", "Section");
  // The head stands either way; only what is under it waits.
  assert.deepEqual(initializers(section, "body").map(printed), [
    "reading === null ? <View style={{ gap: SPACE.m }}>{children}</View> : <GreyRows {...reading} theme={theme}/>",
  ]);
  assert.equal(jsxIn(section, "Text").filter((t) => t.children.join() === "{title}").length, 2);
  const grey = functionIn("client/list.tsx", "GreyRows");
  const [outer] = returnedJsx(grey);
  assert.deepEqual(
    ["accessible", "accessibilityRole", "accessibilityLabel", "accessibilityState"].map((a) =>
      outer!.attributes.get(a),
    ),
    ["true", '"progressbar"', "SUMMARY_TEXTS.checking", "{ busy: true }"],
  );
  assert.deepEqual(
    outer!.elements.map((inner) =>
      ["accessibilityElementsHidden", "importantForAccessibility", "aria-hidden"].map((a) => inner.attributes.get(a)),
    ),
    [["true", '"no-hide-descendants"', "true"]],
  );
  assert.deepEqual(
    jsxIn(grey, "AttentionCard").map((c) => c.attributes.get("lines")),
    ["lines"],
  );
  // As many as the rows to come.
  assert.deepEqual(
    nodesIn(grey)
      .filter(ts.isCallExpression)
      .filter((call) => call.expression.getText() === "Array.from")
      .map((call) => call.arguments.map(printed)),
    [["{ length: rows }", "(_, index) => (<GreyRow key={index} theme={theme}/>)"]],
  );
  // The height is a row's own by being one: a list's row with a name and a quiet line, unseen under the grey, which
  // lies over it and so adds none.
  const greyRow = functionIn("client/list.tsx", "GreyRow");
  const [whole] = returnedJsx(greyRow);
  assert.deepEqual(
    whole!.elements.map((e) => e.tag),
    ["Row", "View"],
  );
  assert.equal(whole!.elements[0]!.attributes.get("row"), "BLANK");
  assert.equal(objectOf(whole!.elements[1]!.values.get("style")).get("position"), '"absolute"');
  const file = parseSource("client/list.tsx", readFileSync(join(CLIENT, "list.tsx"), "utf8"));
  const blank = objectOf(initializers(file, "BLANK")[0]);
  assert.deepEqual([blank.get("title"), blank.get("line")], ['"\\u00a0"', '{ text: "\\u00a0" }']);
  assert.deepEqual([blank.has("go"), blank.has("more"), blank.has("action")], [false, false, false]);
});

test("L27: a dialog's facts are the lines of a More panel at the dialog's own edge, the label above its value where the window is a phone's, as no page around a dialog says so, and above a long list of names or commands for several addresses", () => {
  const facts = jsxIn(functionIn("client/visuals.tsx", "DialogFacts"), "Facts");
  assert.deepEqual(
    facts.map((f) => Object.fromEntries(f.attributes)),
    [{ facts: "facts", inset: "0", narrow: "stacked || width < PHONE_MAX", theme: "theme" }],
  );
  assert.deepEqual(initializers(functionIn("client/visuals.tsx", "Facts"), "stacked").map(printed), [
    "narrow ?? phone",
  ]);
  // Only a list of names is always stacked, and commands once they cover several addresses: beside the middle of many
  // lines the label would stand out of sight.
  const stacked = [...sourcesIn(["client"])].flatMap(([file, code]) =>
    jsxIn(parseSource(file, code), "DialogFacts")
      .filter((f) => f.attributes.has("stacked"))
      .map((f) => [file, printed(f.node).match(/ stacked(?:=\{[^}]*\})?/)?.[0]]),
  );
  assert.deepEqual(stacked, [
    ["client/box-files-screen.tsx", " stacked"],
    ["client/box-work.tsx", " stacked={ports.length > 1}"],
  ]);
});

test("L26: a choice of a dialog is pressed over its whole line, as high as the text field that may stand beside it", () => {
  const choice = functionIn("client/visuals.tsx", "Choice");
  assert.deepEqual(initializers(choice, "field").map(printed), ['fieldOf("field", scale, useControlSizing())']);
  const [pressable] = jsxIn(choice, "Pressable");
  const style = objectOf(pressable!.values.get("style"));
  assert.deepEqual([style.get("minHeight"), style.get("flexGrow")], ["field.height", "children === undefined ? 1 : 0"]);
});

/** The building blocks, whose pieces have inner shapes of their own (a pill's padding, a field's, half a height). */
const OWN_SHAPES = new Set(
  ["badge.tsx", "list.tsx", "soft.tsx", "use-figure.tsx", "visuals.tsx", "words.tsx"].map((f) => `client/${f}`),
);

test("L26: a screen takes its distances from SPACE and writes none of its own", () => {
  const more = sourcesIn(["client"])
    .filter(([file]) => file.endsWith(".tsx") && !OWN_SHAPES.has(file))
    .map(([file, code]) => [file, ownDistances(file, code).length] as const)
    .filter(([, count]) => count > 0);
  assert.deepEqual(more, []);
});
