// The one look of every tab (docs/invariants.md, "Look"): the More panel, the summary line, the card radius, the
// account piece, the pill on a phone and the map's count and names, read from the source as the other source checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { MAP, PROJECT_CARD } from "../client/connections-layout";
import { CARD_RADIUS, MORE_LABEL, MORE_LINE, SMALL_RADIUS } from "../client/shapes";
import { component } from "./connections.fixtures";
import { nodesIn, parseSource } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/** The text size of a row (`BASE` in client/visuals.tsx, which needs React Native and so is read, not imported). */
const BASE = Number(readFileSync(join(ROOT, "client/visuals.tsx"), "utf8").match(/^export const BASE = (\d+);$/m)?.[1]);

test("L1: every More is the one panel: inset by the card's padding, on the card's fill, the label in a MORE_LABEL column, lines MORE_LINE high with a hairline between", () => {
  assert.deepEqual([MORE_LABEL, MORE_LINE], [150, 44]);
  const facts = component("Facts", "visuals.tsx");
  // Inside the card, under the tab's card line, inset by the card's padding, and on no fill of its own: the card's shows.
  assert.match(facts, /<View style=\{\{ marginHorizontal: inset, borderTopWidth: 1, borderTopColor: cardLineColor\(theme\.colors, lines\), paddingVertical: 2 \}\}>/);
  assert.doesNotMatch(facts, /backgroundColor|surface0/);
  // The label in quiet text; in a column of MORE_LABEL where the card's row has no columns to line up with.
  assert.match(facts, /const quiet = strongerColors\(theme\.colors\)\.quietText;\s*const label = \{ color: quiet,/);
  assert.match(facts, /<Text style=\{\{ \.\.\.label, \.\.\.\(columns === null \? \{ width: MORE_LABEL \} : \{ flex: 1, minWidth: 0 \}\) \}\}>\{fact\.label\}<\/Text>/);
  // A hairline in the theme's border between lines, not above the first; every line, wide or stacked, MORE_LINE high.
  assert.match(facts, /const divider = index > 0 \? \{ borderTopWidth: 1, borderTopColor: theme\.colors\.border \} : \{\};/);
  const lines = facts.match(/<View key=\{fact\.label\} style=\{\{[^}]*\}\}>/g) ?? [];
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /^<View key=\{fact\.label\} style=\{\{ \.\.\.divider, [^}]*minHeight: MORE_LINE,/);
  // Boxes' More (with and without a project) and Connections' More draw it; no tab draws a More line of its own.
  assert.equal(component("Row", "boxes-screen.tsx").match(/<Facts facts=\{row\.more\.facts\} lines="strong" theme=\{theme\} \/>/g)?.length, 1);
  assert.equal(component("ProjectFacts", "boxes-screen.tsx").match(/<Facts facts=\{all\} lines="strong" theme=\{theme\} \/>/g)?.length, 1);
  assert.equal(component("MoreDetails").match(/<Facts\b/g)?.length, 1);
  for (const [file, code] of sourcesIn(["client"])) assert.doesNotMatch(code, /function MoreLine\b/, file);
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

/** The radii a style may name: the card's, a project card's, a pill's, a map node's, a map line's, and the named small shapes. */
const RADII = /^(CARD_RADIUS|card\.radius|PROJECT_CARD\.(wide|compact)\.radius|9999|MAP\.node\.radius|MAP\.line\.strong|piece\.size|SMALL_RADIUS\.\w+)$/;

/** Where a file of `client/` writes a radius by hand: a `…Radius` style (also under a computed name) whose value is not one of `RADII`. */
function handRadii(file: string, source: string): string[] {
  const code = parseSource(file, source);
  return nodesIn(code).flatMap((node) => {
    if (!ts.isPropertyAssignment(node)) return [];
    const name = ts.isComputedPropertyName(node.name) ? node.name.expression.getText() : node.name.getText();
    if (!/Radius/.test(name)) return [];
    const value = node.initializer.getText();
    return RADII.test(value) ? [] : [`${file}:${code.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${name}: ${value}`];
  });
}

test("L3: the radius check finds a hand-written radius on a card, a tile or a notice, however it is written", () => {
  const found = (body: string) => handRadii("shape.tsx", body).length;
  assert.equal(found("const a = { borderRadius: CARD_RADIUS, b: { borderRadius: 9999 }, c: { borderRadius: SMALL_RADIUS.dot } };"), 0);
  assert.equal(found("const a = { borderRadius: 10 };"), 1);
  assert.equal(found("const a = { borderRadius: CARD_RADIUS + 4 };"), 1);
  assert.equal(found("const r = 12;\nconst a = { borderRadius: r };"), 1);
  assert.equal(found('const a = { borderTopLeftRadius: 12, "borderBottomRightRadius": 3 };'), 2);
  assert.equal(found("const a = { ...{ borderRadius: 10 } };"), 1);
  assert.equal(found("const a = { [`border${corner}Radius`]: 6 };"), 1);
});

test("L3: every card, tile, notice and the map card has the one radius of 8; a project card, a pill and a map node keep their own, small shapes are named", () => {
  assert.equal(CARD_RADIUS, 8);
  assert.deepEqual([PROJECT_CARD.wide.radius, PROJECT_CARD.compact.radius, MAP.node.radius], [22, 20, 18]);
  // A named small shape is small: a dot, a mark (half its 18 px), a radio, a meter's track, a chip, a text field.
  for (const [name, radius] of Object.entries(SMALL_RADIUS)) assert.ok(radius <= 9, name);
  const findings = sourcesIn(["client"]).flatMap(([file, code]) => handRadii(file, code));
  assert.deepEqual(findings, []);
  // The cards, tiles and notices take CARD_RADIUS by name.
  for (const [name, file] of [["AttentionCard", "visuals.tsx"], ["Tile", "visuals.tsx"], ["TileButton", "connections-screen.tsx"], ["MapCardView", "connections-screen.tsx"], ["MapPanel", "connections-screen.tsx"]]) {
    assert.match(component(name!, file), /borderRadius: CARD_RADIUS/, name);
  }
});

test("L4: an account's name stands as the account piece, with its mark: the Claude accounts card head and the Boxes fact Claude account", () => {
  assert.match(component("AccountHead", "claude-screen.tsx"), /<AccountPiece mark=\{view\.mark\} name=\{view\.title\} how=\{how\} strong theme=\{theme\} \/>/);
  const facts = component("ProjectFacts", "boxes-screen.tsx");
  assert.match(facts, /value: <AccountPiece mark=\{claude\.mark\} name=\{claude\.title\} how=\{claude\.how\} theme=\{theme\} \/>,/);
  assert.doesNotMatch(facts, /value: claude\.title/);
  // The piece draws the mark whenever it has one.
  assert.match(component("AccountPiece", "visuals.tsx"), /\{mark !== null \? <AccountMark mark=\{mark\} theme=\{theme\} \/> : null\}/);
});

test("L5: on a phone a More line and a tile put the pill at the left, under the text and before the action, never at the right end", () => {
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
