// The page's pills and meters (client/colors.ts), drawn as the Switchboard plugin draws them.
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import {
  buttonColors,
  cardLineColor,
  darkTheme,
  dotColor,
  luminance,
  mapLineColors,
  markColors,
  meterColor,
  openCardEdge,
  mix,
  pillColors,
  stateWordColor,
  strongerColors,
  type ButtonKind,
  type Colors,
  type Tone,
} from "../client/colors";

const LIGHT: Colors = {
  surface0: "#ffffff",
  surface1: "#f7f7f7",
  surface2: "#eeeeee",
  border: "#dddddd",
  foreground: "#111111",
  foregroundMuted: "#666666",
  accent: "#2f6feb",
  accentForeground: "#ffffff",
  statusSuccess: "#3e704a",
  statusWarning: "#7b5d39",
  statusDanger: "#9d433b",
};

// Paseo's default dark theme (0.18.2 and 0.20.3, `styles/theme.ts`).
const PASEO_DARK: Colors = {
  surface0: "#181B1A",
  surface1: "#1E2120",
  surface2: "#272A29",
  border: "#252B2A",
  foreground: "#FAFAFA",
  foregroundMuted: "#A1A5A4",
  accent: "#20744A",
  accentForeground: "#ffffff",
  statusSuccess: "#6cb17b",
  statusWarning: "#c09664",
  statusDanger: "#d8847b",
};

test("a status pill: its status colour on a tint of it, no visible border, and an icon of its own", () => {
  assert.deepEqual(pillColors("success", LIGHT), { text: "#3e704a", fill: "#3e704a1f", border: "transparent", icon: "CircleCheck" });
  assert.deepEqual(pillColors("warning", LIGHT), { text: "#7b5d39", fill: "#7b5d391f", border: "transparent", icon: "CircleAlert" });
  assert.deepEqual(pillColors("danger", LIGHT), { text: "#9d433b", fill: "#9d433b1f", border: "transparent", icon: "CircleX" });
});

test("in a dark theme the tint is stronger", () => {
  assert.equal(darkTheme(PASEO_DARK), true);
  assert.equal(darkTheme(LIGHT), false);
  assert.deepEqual(pillColors("success", PASEO_DARK), { text: "#6cb17b", fill: "#6cb17b29", border: "transparent", icon: "CircleCheck" });
});

test("muted, pending and active pills sit on the raised surface with a border, each with its own icon", () => {
  assert.deepEqual(pillColors("muted", LIGHT), { text: "#666666", fill: "#eeeeee", border: "#dddddd", icon: "CircleDashed" });
  assert.deepEqual(pillColors("pending", LIGHT), { text: "#7b5d39", fill: "#eeeeee", border: "#dddddd", icon: "CircleDotDashed" });
  assert.deepEqual(pillColors("active", LIGHT), { text: "#111111", fill: "#eeeeee", border: "#dddddd", icon: "Activity" });
});

test("a status colour that is no six-digit hex colour gets no tint", () => {
  assert.deepEqual(pillColors("success", { ...LIGHT, statusSuccess: "rgb(62, 112, 74)" }), {
    text: "rgb(62, 112, 74)",
    fill: "#eeeeee",
    border: "#dddddd",
    icon: "CircleCheck",
  });
});

test("every tone has an icon of its own, so colour is never the only signal", () => {
  const tones: Tone[] = ["success", "warning", "danger", "muted", "pending", "active"];
  const icons = new Set(tones.map((tone) => pillColors(tone, PASEO_DARK).icon));
  assert.equal(icons.size, tones.length);
});

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const over = (fill: string, base: string) => {
  const alpha = fill.length === 9 ? parseInt(fill.slice(7), 16) / 255 : 1;
  const [f, b] = [rgb(fill), rgb(base)];
  const mixed = f.map((c, i) => Math.round(alpha * c + (1 - alpha) * b[i]!));
  return `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const pillContrast = (tone: Tone) => {
  const pill = pillColors(tone, PASEO_DARK);
  return ratio(pill.text, over(pill.fill, PASEO_DARK.surface1));
};

test("in Paseo's dark theme every pill is at least as readable as Paseo's own weakest status badge", () => {
  const floor = Math.min(pillContrast("success"), pillContrast("warning"), pillContrast("danger"));
  for (const tone of ["active", "muted", "pending"] as const) {
    assert.ok(pillContrast(tone) >= floor, `${tone} ${pillContrast(tone).toFixed(2)}:1, floor ${floor.toFixed(2)}:1`);
  }
});

test("in Paseo's dark theme a meter's fill stands out from its track at 3:1 or more (WCAG non-text contrast)", () => {
  for (const tone of ["ok", "warning", "danger", "default"] as const) {
    const contrast = ratio(meterColor(tone, PASEO_DARK), PASEO_DARK.surface2);
    assert.ok(contrast >= 3, `${tone} ${contrast.toFixed(2)}:1`);
  }
});

// Paseo's default light theme (0.20.3), as measured for the box mockup.
const PASEO_LIGHT: Colors = {
  surface0: "#ffffff",
  surface1: "#fafafa",
  surface2: "#f4f4f5",
  border: "#e4e4e7",
  foreground: "#1a1a1e",
  foregroundMuted: "#71717a",
  accent: "#20744a",
  accentForeground: "#ffffff",
  statusSuccess: "#3e704a",
  statusWarning: "#7b5d39",
  statusDanger: "#9d433b",
};

test("buttons take their colours from the theme only: primary in the accent, red text and red fill in the danger colour", () => {
  assert.deepEqual(buttonColors("primary", LIGHT), { text: "#ffffff", fill: "#2f6feb", border: "#2f6feb" });
  assert.deepEqual(buttonColors("default", LIGHT), { text: "#111111", fill: "#ffffff", border: "#aaaaaa" });
  assert.deepEqual(buttonColors("plain", LIGHT), { text: "#4d4d4d", fill: "transparent", border: "transparent" });
  assert.deepEqual(buttonColors("redText", LIGHT), { text: "#9d433b", fill: "transparent", border: "transparent" });
  assert.deepEqual(buttonColors("danger", LIGHT), { text: "#ffffff", fill: "#9d433b", border: "#9d433b" });
  // In a dark theme the danger color is light, so the label takes the dark base surface.
  assert.deepEqual(buttonColors("danger", PASEO_DARK), { text: "#181B1A", fill: "#d8847b", border: "#d8847b" });
});

test("in Paseo's light and dark themes every button's label is readable on what is behind it (4.5:1 or more)", () => {
  const kinds: ButtonKind[] = ["primary", "default", "plain", "redText", "danger"];
  for (const colors of [PASEO_LIGHT, PASEO_DARK]) {
    for (const kind of kinds) {
      const { text, fill } = buttonColors(kind, colors);
      // A button without a fill sits on a card.
      const contrast = ratio(text, fill === "transparent" ? colors.surface1 : fill);
      assert.ok(contrast >= 4.5, `${kind} on ${colors.surface0}: ${contrast.toFixed(2)}:1`);
    }
  }
});

test("a state dot: running in the success colour, not working in the danger colour, stopped muted", () => {
  assert.equal(dotColor("on", LIGHT), "#3e704a");
  assert.equal(dotColor("bad", LIGHT), "#9d433b");
  assert.equal(dotColor("off", LIGHT), "#666666");
});

test("a colour mixed toward another by a share, channel by channel; no hex colour stays as it is", () => {
  assert.equal(mix("#000000", "#ffffff", 0), "#000000");
  assert.equal(mix("#000000", "#ffffff", 1), "#ffffff");
  assert.equal(mix("#dddddd", "#111111", 0.25), "#aaaaaa");
  assert.equal(mix("rgb(0, 0, 0)", "#ffffff", 0.5), "rgb(0, 0, 0)");
  assert.equal(mix("#000000", "white", 0.5), "#000000");
});

test("the stronger colours are mixed from the theme: quiet text toward the foreground, lines and outlines from the border", () => {
  assert.deepEqual(strongerColors(LIGHT), { quietText: "#4d4d4d", line: "#c5c5c5", outline: "#aaaaaa" });
});

test("in Paseo's light and dark themes the stronger quiet text is readable on the page and on a card (4.5:1 or more) and stronger than the muted one", () => {
  for (const colors of [PASEO_LIGHT, PASEO_DARK]) {
    const { quietText } = strongerColors(colors);
    for (const base of [colors.surface0, colors.surface1]) {
      assert.ok(ratio(quietText, base) >= 4.5, `${quietText} on ${base}: ${ratio(quietText, base).toFixed(2)}:1`);
      assert.ok(ratio(quietText, base) > ratio(colors.foregroundMuted, base));
    }
  }
});

test("in Paseo's light and dark themes dividers and card edges stand out more than the border, and a button's outline more still", () => {
  for (const colors of [PASEO_LIGHT, PASEO_DARK]) {
    const { line, outline } = strongerColors(colors);
    const border = ratio(colors.border, colors.surface1);
    assert.ok(ratio(line, colors.surface1) >= 1.4 && ratio(line, colors.surface1) > border, `line ${ratio(line, colors.surface1).toFixed(2)}:1`);
    assert.ok(ratio(outline, colors.surface1) >= 2 && ratio(outline, colors.surface1) > ratio(line, colors.surface1), `outline ${ratio(outline, colors.surface1).toFixed(2)}:1`);
  }
});

// Paseo 0.20.3's built-in themes (light and the six dark ones), as its web app defines them.
const LIGHT_STATUS = { statusSuccess: "#3e704a", statusDanger: "#9d433b", statusWarning: "#7b5d39" };
const DARK_STATUS = { statusSuccess: "#6cb17b", statusDanger: "#d8847b", statusWarning: "#c09664" };
const theme = (status: typeof LIGHT_STATUS, colors: Omit<Colors, keyof typeof LIGHT_STATUS | "accent" | "accentForeground">): Colors => ({
  ...colors,
  ...status,
  accent: "#20744a",
  accentForeground: "#ffffff",
});
const PASEO_THEMES: Colors[] = [
  theme(LIGHT_STATUS, { surface0: "#ffffff", surface1: "#fafafa", surface2: "#f4f4f5", foreground: "#1a1a1e", foregroundMuted: "#71717a", border: "#e4e4e7" }),
  theme(DARK_STATUS, { surface0: "#181b1a", surface1: "#1e2120", surface2: "#272a29", foreground: "#fafafa", foregroundMuted: "#a1a5a4", border: "#252b2a" }),
  theme(DARK_STATUS, { surface0: "#18181b", surface1: "#1f1f22", surface2: "#27272a", foreground: "#fafafa", foregroundMuted: "#a1a1aa", border: "#27272a" }),
  theme(DARK_STATUS, { surface0: "#161820", surface1: "#1c1e27", surface2: "#252731", foreground: "#fafafa", foregroundMuted: "#9a9db0", border: "#242636" }),
  theme(DARK_STATUS, { surface0: "#1f1f1e", surface1: "#262523", surface2: "#2f2d2b", foreground: "#fafafa", foregroundMuted: "#ada9a5", border: "#2c2a27" }),
  theme(DARK_STATUS, { surface0: "#282c34", surface1: "#2f333d", surface2: "#383c48", foreground: "#fafafa", foregroundMuted: "#c8ccd8", border: "#353a47" }),
  theme(DARK_STATUS, { surface0: "#000000", surface1: "#0a0a0a", surface2: "#181818", foreground: "#fafafa", foregroundMuted: "#a1a1aa", border: "#1c1c1c" }),
];

test("in every Paseo theme the state words and the quiet text read at 5:1 or more on the page and on a card", () => {
  for (const colors of PASEO_THEMES) {
    for (const base of [colors.surface0, colors.surface1]) {
      for (const dot of ["on", "off", "bad", "busy"] as const) {
        const contrast = ratio(stateWordColor(dot, colors), base);
        assert.ok(contrast >= 5, `${dot} on ${base}: ${contrast.toFixed(2)}:1`);
      }
    }
  }
});

test("a mix keeps its share between 0 and 1, so it always gives a colour", () => {
  assert.equal(mix("#000000", "#ffffff", 1.5), "#ffffff");
  assert.equal(mix("#000000", "#ffffff", -1), "#000000");
});

test("a card's lines: the stronger line, not the theme's border, in every theme", () => {
  for (const colors of [LIGHT, ...PASEO_THEMES]) {
    assert.equal(cardLineColor(colors), strongerColors(colors).line);
    assert.notEqual(cardLineColor(colors), colors.border);
  }
});

type Bound = "theme" | "colors" | "border" | "other";

/**
 * The lines of a source where a `border…Color` style takes the theme's border: `theme.colors.border`,
 * also through a name bound to the theme's colours or to their border (`const { colors } = theme`,
 * `const c = theme.colors`, `const { border } = theme.colors`, a parameter `colors: Colors`), each
 * branch of a condition apart. A name is looked up in the scopes around its use, so a `colors` bound
 * to a pill's or a button's colour set (`pillColors`, `buttonColors`: any call) is not the theme's
 * colours, even in a file where another function binds `colors` to them.
 */
function themeBorders(file: string, source: string): number[] {
  const code = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const step = (bound: Bound, key: string | null): Bound =>
    bound === "other" && key === "theme" ? "theme" : bound === "theme" && key === "colors" ? "colors" : bound === "colors" && key === "border" ? "border" : "other";
  const names = (name: ts.BindingName, owner: ts.Declaration): [string, ts.Declaration][] =>
    ts.isIdentifier(name)
      ? [[name.text, owner]]
      : name.elements.flatMap((e) => (ts.isBindingElement(e) ? names(e.name, e) : []));
  const declared = (scope: ts.Node): [string, ts.Declaration][] => {
    if (ts.isFunctionLike(scope)) return scope.parameters.flatMap((p) => names(p.name, p));
    const lists = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope)
      ? scope.statements.filter(ts.isVariableStatement).map((s) => s.declarationList)
      : (ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && scope.initializer && ts.isVariableDeclarationList(scope.initializer)
        ? [scope.initializer]
        : [];
    return lists.flatMap((l) => l.declarations.flatMap((d) => names(d.name, d)));
  };
  const resolve = (id: ts.Identifier): ts.Declaration | undefined => {
    for (let scope = id.parent; scope !== undefined; scope = scope.parent) {
      const found = declared(scope).find(([name]) => name === id.text);
      if (found) return found[1];
    }
    return undefined;
  };
  const keyOf = (e: ts.BindingElement): string | null => {
    const key = e.propertyName ?? e.name;
    return ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : null;
  };
  const ofDeclaration = (d: ts.Declaration, depth: number): Bound => {
    if (ts.isVariableDeclaration(d)) return d.initializer ? ofExpression(d.initializer, depth + 1) : "other";
    if (ts.isParameter(d)) {
      if (ts.isIdentifier(d.name) && d.name.text === "theme") return "theme";
      return d.type?.getText() === "Colors" ? "colors" : "other";
    }
    if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent)) {
      const holder = d.parent.parent;
      const from = ts.isVariableDeclaration(holder) || ts.isBindingElement(holder) ? ofDeclaration(holder, depth + 1) : "other";
      return step(from, keyOf(d));
    }
    return "other";
  };
  const ofExpression = (e: ts.Expression, depth: number): Bound => {
    if (depth > 20) return "other";
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) return ofExpression(e.expression, depth + 1);
    if (ts.isPropertyAccessExpression(e)) return step(ofExpression(e.expression, depth + 1), e.name.text);
    if (ts.isIdentifier(e)) {
      const d = resolve(e);
      return d ? ofDeclaration(d, depth + 1) : e.text === "theme" ? "theme" : "other";
    }
    return "other";
  };
  const branches = (e: ts.Expression): ts.Expression[] =>
    ts.isParenthesizedExpression(e)
      ? branches(e.expression)
      : ts.isConditionalExpression(e)
        ? [...branches(e.whenTrue), ...branches(e.whenFalse)]
        : ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(e.operatorToken.kind)
          ? [...branches(e.left), ...branches(e.right)]
          : [e];
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    const value = ts.isPropertyAssignment(node) ? node.initializer : ts.isShorthandPropertyAssignment(node) ? node.name : null;
    if (value !== null && /^border(?:Top|Bottom|Left|Right)?Color$/.test(node.getChildAt(0).getText())) {
      for (const branch of branches(value)) {
        if (ofExpression(branch, 0) === "border") lines.push(code.getLineAndCharacterOfPosition(branch.getStart()).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(code);
  return lines;
}

test("the card line check finds the theme's border however it is written, and only the theme's", () => {
  const found = (body: string) => themeBorders("shape.tsx", body).length;
  assert.equal(found("const a = <View style={{ borderWidth: 1, borderColor: theme.colors.border }} />;"), 1);
  assert.equal(found("const a = <View style={{ borderTopColor: shared.theme.colors.border }} />;"), 1);
  assert.equal(found("const { colors } = theme;\nconst a = <View style={{ borderWidth: 1, borderColor: colors.border }} />;"), 1);
  assert.equal(found("function Card({ theme }: Props) {\n  const colors = theme.colors;\n  return <View style={{ borderColor: colors.border }} />;\n}"), 1);
  assert.equal(found("const { colors: c } = theme;\nconst a = { borderColor: open ? c.foreground : c.border };"), 1);
  assert.equal(found("const { foreground, border } = theme.colors;\nconst a = { borderColor: focused ? foreground : border };"), 1);
  assert.equal(found("const { colors: { border } } = theme;\nconst a = { borderLeftColor: border };"), 1);
  assert.equal(found("function edge(colors: Colors) {\n  return { borderColor: colors.border };\n}"), 1);
  // A pill's or a button's colour set has a border of its own; a name bound to it is not the theme's
  // colours, also next to a function that binds the same name to them.
  assert.equal(found("function Pill({ theme }: Props) {\n  const colors = pillColors(tone, theme.colors);\n  return <View style={{ borderColor: colors.border }} />;\n}"), 0);
  assert.equal(
    found(
      "function A({ theme }: Props) {\n  const { colors } = theme;\n  return <View style={{ borderColor: colors.border }} />;\n}\n" +
        "function B({ theme }: Props) {\n  const colors = buttonColors(kind, theme.colors);\n  return <View style={{ borderColor: colors.border }} />;\n}",
    ),
    1,
  );
  assert.equal(found("const a = { borderColor: cardLineColor(theme.colors), borderTopColor: openCardEdge(theme.colors) };"), 0);
});

test("every tab's cards take the card line: the theme's border is left to controls and to rows inside Paseo's own cards", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  // The text fields of the Boxes dialogs and the Connections search, the List | Map switch, a
  // service chip, and the rows Learn more opens inside a settings card of Paseo's.
  const kept: Record<string, number> = { "boxes-screen.tsx": 1, "connections-screen.tsx": 3, "visuals.tsx": 1 };
  const found: Record<string, number> = {};
  const files = (await readdir("client", { recursive: true })).filter((file) => /\.tsx?$/.test(file));
  assert.ok(files.includes("colors.ts") && files.includes("visuals.tsx"));
  for (const file of files) {
    const lines = themeBorders(file, await readFile(`client/${file}`, "utf8"));
    if (lines.length > 0) found[file] = lines.length;
  }
  assert.deepEqual(found, kept);
});

test("a state word: running in the success colour, not working in the danger colour, stopped and under way quiet; each readable on a card", () => {
  assert.equal(stateWordColor("on", LIGHT), "#355d3f");
  assert.equal(stateWordColor("bad", LIGHT), "#813933");
  assert.equal(stateWordColor("off", LIGHT), "#4d4d4d");
  assert.equal(stateWordColor("busy", LIGHT), "#4d4d4d");
  for (const colors of [PASEO_LIGHT, PASEO_DARK]) {
    for (const dot of ["on", "off", "bad", "busy"] as const) {
      const contrast = ratio(stateWordColor(dot, colors), colors.surface1);
      assert.ok(contrast >= 4.5, `${dot} on ${colors.surface1}: ${contrast.toFixed(2)}:1`);
    }
  }
});

test("an account's mark: in every Paseo theme its letter reads at 4.5:1 or more on its fill, and the fill stands out from the page and a card at 3:1 or more", () => {
  for (const colors of PASEO_THEMES) {
    for (let slot = 0; slot < 6; slot++) {
      const { fill, text } = markColors(slot, colors);
      assert.ok(ratio(text, fill) >= 4.5, `letter on ${fill}: ${ratio(text, fill).toFixed(2)}:1`);
      for (const base of [colors.surface0, colors.surface1]) assert.ok(ratio(fill, base) >= 3, `${fill} on ${base}: ${ratio(fill, base).toFixed(2)}:1`);
    }
  }
});

test("an account's mark: each of the first six accounts has a colour of its own, then the colours repeat", () => {
  for (const colors of [PASEO_LIGHT, PASEO_DARK]) {
    const fills = [0, 1, 2, 3, 4, 5].map((slot) => markColors(slot, colors).fill);
    assert.equal(new Set(fills).size, 6);
    assert.deepEqual(markColors(6, colors), markColors(0, colors));
  }
  assert.notDeepEqual(markColors(0, PASEO_LIGHT), markColors(0, PASEO_DARK));
});

test("one home for counting words: count comes from client/count.ts only, re-exported nowhere, copied nowhere", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  for (const file of await readdir("client")) {
    const code = await readFile(`client/${file}`, "utf8");
    assert.doesNotMatch(code, /export \{[^}]*\bcount\b[^}]*\} from/, file);
    assert.doesNotMatch(code, /import \{[^}]*\bcount\b[^}]*\} from "\.\/visuals"/, file);
    assert.doesNotMatch(code, /const plural = |function plural\(/, file);
  }
});

test("an opened card's edge: the text colour in a light theme, a light grey in a dark one; in every Paseo theme clearly stronger than a card's border", () => {
  for (const colors of PASEO_THEMES) {
    const edge = openCardEdge(colors);
    if (darkTheme(colors)) assert.notEqual(edge, colors.foreground);
    else assert.equal(edge, colors.foreground);
    for (const base of [colors.surface0, colors.surface1]) {
      assert.ok(ratio(edge, base) >= 4.5, `${edge} on ${base}: ${ratio(edge, base).toFixed(2)}:1`);
      assert.ok(ratio(edge, base) >= 2 * ratio(colors.border, base), `${edge} against the border ${colors.border}`);
    }
  }
});

test("the map's lines: faint ones faint but there, strong ones in the text colour or an account's mark, clearly apart in every Paseo theme", () => {
  for (const colors of PASEO_THEMES) {
    const { faint, strong } = mapLineColors(colors);
    assert.equal(strong, colors.foreground);
    const card = colors.surface1;
    // Faint: still seen on the card, but weaker than the card's own lines.
    assert.ok(ratio(faint, card) >= 1.15, `faint ${faint} on ${card}: ${ratio(faint, card).toFixed(2)}:1`);
    assert.ok(ratio(faint, card) < ratio(cardLineColor(colors), card), `faint ${faint} weaker than a line`);
    // Strong: reads like text on the card, and far from the faint ones beside it.
    assert.ok(ratio(strong, card) >= 4.5, `strong ${strong} on ${card}`);
    assert.ok(ratio(strong, faint) >= 4.5, `strong ${strong} against faint ${faint}: ${ratio(strong, faint).toFixed(2)}:1`);
    // An account's strong line, in its mark's colour: 3:1 or more on the card (a graphic, not text), and apart from
    // the faint lines.
    for (let slot = 0; slot < 6; slot++) {
      const { fill } = markColors(slot, colors);
      assert.ok(ratio(fill, card) >= 3, `mark ${slot} ${fill} on ${card}: ${ratio(fill, card).toFixed(2)}:1`);
      assert.ok(ratio(fill, faint) >= 2.5, `mark ${slot} ${fill} against faint ${faint}: ${ratio(fill, faint).toFixed(2)}:1`);
    }
  }
});
