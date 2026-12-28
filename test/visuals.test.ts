// The page's pills and meters (client/colors.ts), drawn as the Switchboard plugin draws them.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import ts from "typescript";
import {
  accountLineColor,
  buttonColors,
  cardLineColor,
  darkTheme,
  dimmedOpacity,
  dotColor,
  faintLineColor,
  luminance,
  mapLineColors,
  markColors,
  meterColor,
  opaque,
  openCardEdge,
  mix,
  mutedTextColor,
  pillColors,
  routeLineColor,
  quietTextColor,
  rowLineColor,
  segmentTrack,
  selectionColors,
  switchColors,
  stateWordColor,
  strongerColors,
  themeLineColor,
  type ButtonKind,
  type Colors,
  type Tone,
} from "../client/colors";
import type { PluginTheme } from "@getpaseo/plugin";
import { CORNERS, cardDivider, cardEdge, openEdge } from "../client/edges";
import { ROW, ROW_PADDING, SWITCH, TARGET } from "../client/shapes";
import { typeScale, UI_BASE } from "../client/type-scale";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CLIENT, clientProgram, resolved } from "./client-program";
import { component } from "./connections.fixtures";
import {
  drawnIn,
  functionIn,
  importGraph,
  initializers,
  jsxIn,
  mounted,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  returnedJsx,
  type Drawn,
} from "./source-code";
import { ROOT } from "./sources";
import { themeColorsAt, unwrap } from "./theme-colors-check";
import { propertyOptions } from "./property";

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

// Paseo's default dark theme in 0.18.2 and 0.20.3 (`styles/theme.ts`), with a hex border; 0.21.2 is below.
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

// Paseo's default light theme in 0.20.3, as measured for the box mockup, with a hex border; 0.21.2 is below.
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

// Paseo 0.20.3's built-in themes (light and the six dark ones), as its web app defines them, all in hex. A dark theme
// without an accent label of its own gets white (`accentForeground ?? "#ffffff"` in the web app).
const LIGHT_STATUS = { statusSuccess: "#3e704a", statusDanger: "#9d433b", statusWarning: "#7b5d39" };
const DARK_STATUS = { statusSuccess: "#6cb17b", statusDanger: "#d8847b", statusWarning: "#c09664" };
const WHITE_LABEL = { accentForeground: "#ffffff" };
const PASEO_THEMES_0_20: Colors[] = [
  {
    surface0: "#ffffff",
    surface1: "#fafafa",
    surface2: "#f4f4f5",
    foreground: "#1a1a1e",
    foregroundMuted: "#71717a",
    border: "#e4e4e7",
    accent: "#20744A",
    ...WHITE_LABEL,
    ...LIGHT_STATUS,
  },
  {
    surface0: "#181B1A",
    surface1: "#1E2120",
    surface2: "#272A29",
    foreground: "#fafafa",
    foregroundMuted: "#A1A5A4",
    border: "#252B2A",
    accent: "#20744A",
    ...WHITE_LABEL,
    ...DARK_STATUS,
  },
  {
    surface0: "#18181b",
    surface1: "#1f1f22",
    surface2: "#27272a",
    foreground: "#fafafa",
    foregroundMuted: "#a1a1aa",
    border: "#27272a",
    accent: "#e4e4e7",
    accentForeground: "#18181b",
    ...DARK_STATUS,
  },
  {
    surface0: "#161820",
    surface1: "#1c1e27",
    surface2: "#252731",
    foreground: "#fafafa",
    foregroundMuted: "#9a9db0",
    border: "#242636",
    accent: "#3b6fcf",
    ...WHITE_LABEL,
    ...DARK_STATUS,
  },
  {
    surface0: "#1f1f1e",
    surface1: "#262523",
    surface2: "#2f2d2b",
    foreground: "#fafafa",
    foregroundMuted: "#ada9a5",
    border: "#2c2a27",
    accent: "#d97757",
    ...WHITE_LABEL,
    ...DARK_STATUS,
  },
  {
    surface0: "#282c34",
    surface1: "#2f333d",
    surface2: "#383c48",
    foreground: "#fafafa",
    foregroundMuted: "#c8ccd8",
    border: "#353a47",
    accent: "#3570e0",
    ...WHITE_LABEL,
    ...DARK_STATUS,
  },
  {
    surface0: "#000000",
    surface1: "#0a0a0a",
    surface2: "#181818",
    foreground: "#fafafa",
    foregroundMuted: "#a1a1aa",
    border: "#1c1c1c",
    accent: "#20744A",
    ...WHITE_LABEL,
    ...DARK_STATUS,
  },
];

// Paseo 0.21.2's eight built-in themes as a plugin gets them (`toPluginTheme` in `packages/app/src/plugins/theme.ts`).
// Their border is derived, a translucent `rgba()` of the text colour measured on `surface0` (`deriveBorderLadder` in
// `packages/app/src/styles/derive-colors.ts`); taken from the web app of 0.21.2's server package.
const PASEO_THEMES_0_21: Colors[] = [
  {
    surface0: "#ffffff",
    surface1: "#fafafa",
    surface2: "#f4f4f5",
    border: "rgba(26, 26, 30, 0.063)",
    foreground: "#1a1a1e",
    foregroundMuted: "#71717a",
    accent: "#20744A",
    accentForeground: "#ffffff",
    ...LIGHT_STATUS,
  },
  {
    surface0: "#181B1A",
    surface1: "#1E2120",
    surface2: "#272A29",
    border: "rgba(250, 250, 250, 0.035)",
    foreground: "#fafafa",
    foregroundMuted: "#A1A5A4",
    accent: "#20744A",
    accentForeground: "#ffffff",
    ...DARK_STATUS,
  },
  {
    surface0: "#18181b",
    surface1: "#1f1f22",
    surface2: "#27272a",
    border: "rgba(250, 250, 250, 0.035)",
    foreground: "#fafafa",
    foregroundMuted: "#a1a1aa",
    accent: "#e4e4e7",
    accentForeground: "#18181b",
    ...DARK_STATUS,
  },
  {
    surface0: "#161820",
    surface1: "#1c1e27",
    surface2: "#252731",
    border: "rgba(250, 250, 250, 0.035)",
    foreground: "#fafafa",
    foregroundMuted: "#9a9db0",
    accent: "#3b6fcf",
    accentForeground: "#ffffff",
    ...DARK_STATUS,
  },
  {
    surface0: "#1f1f1e",
    surface1: "#262523",
    surface2: "#2f2d2b",
    border: "rgba(250, 250, 250, 0.035)",
    foreground: "#fafafa",
    foregroundMuted: "#ada9a5",
    accent: "#d97757",
    accentForeground: "#ffffff",
    ...DARK_STATUS,
  },
  {
    surface0: "#282c34",
    surface1: "#2f333d",
    surface2: "#383c48",
    border: "rgba(250, 250, 250, 0.031)",
    foreground: "#fafafa",
    foregroundMuted: "#c8ccd8",
    accent: "#3570e0",
    accentForeground: "#ffffff",
    ...DARK_STATUS,
  },
  {
    surface0: "#222222",
    surface1: "#262626",
    surface2: "#2f2e2c",
    border: "rgba(218, 215, 203, 0.039)",
    foreground: "#dad7cb",
    foregroundMuted: "#9b968c",
    accent: "#e1cd81",
    accentForeground: "#1e1d1b",
    ...DARK_STATUS,
  },
  {
    surface0: "#000000",
    surface1: "#0a0a0a",
    surface2: "#181818",
    border: "rgba(250, 250, 250, 0.059)",
    foreground: "#fafafa",
    foregroundMuted: "#a1a1aa",
    accent: "#20744A",
    accentForeground: "#ffffff",
    ...DARK_STATUS,
  },
];
// Every built-in theme of the Paseo versions the plugin runs on.
const PASEO_THEMES: Colors[] = [...PASEO_THEMES_0_20, ...PASEO_THEMES_0_21];
// The default light and dark theme of each version.
const LIGHT_AND_DARK: Colors[] = [PASEO_LIGHT, PASEO_DARK, PASEO_THEMES_0_21[0]!, PASEO_THEMES_0_21[1]!];

test("a status pill: its status colour on a tint of it, no visible border, and an icon of its own", () => {
  assert.deepEqual(pillColors("success", LIGHT), {
    text: "#3e704a",
    fill: "#3e704a1f",
    border: "transparent",
    icon: "CircleCheck",
  });
  assert.deepEqual(pillColors("warning", LIGHT), {
    text: "#7b5d39",
    fill: "#7b5d391f",
    border: "transparent",
    icon: "CircleAlert",
  });
  assert.deepEqual(pillColors("danger", LIGHT), {
    text: "#9d433b",
    fill: "#9d433b1f",
    border: "transparent",
    icon: "CircleX",
  });
});

test("in a dark theme the tint is stronger", () => {
  assert.equal(darkTheme(PASEO_DARK), true);
  assert.equal(darkTheme(LIGHT), false);
  assert.deepEqual(pillColors("success", PASEO_DARK), {
    text: "#6cb17b",
    fill: "#6cb17b29",
    border: "transparent",
    icon: "CircleCheck",
  });
});

test("L17: no tone gives a pill an edge: muted, pending and active pills are a tint of their own colour too, each with its own icon", () => {
  // In a light theme a muted pill's word is darker than the quiet text its tint is made of, to read at 7:1 on it (T2).
  assert.deepEqual(pillColors("muted", LIGHT), {
    text: "#434343",
    fill: "#4d4d4d1f",
    border: "transparent",
    icon: "CircleDashed",
  });
  assert.deepEqual(pillColors("pending", LIGHT), {
    text: "#7b5d39",
    fill: "#7b5d391f",
    border: "transparent",
    icon: "CircleDotDashed",
  });
  assert.deepEqual(pillColors("active", LIGHT), {
    text: "#111111",
    fill: "#1111111f",
    border: "transparent",
    icon: "Activity",
  });
  const tones: Tone[] = ["success", "warning", "danger", "muted", "pending", "active"];
  for (const colors of PASEO_THEMES)
    for (const tone of tones) {
      const { fill, border } = pillColors(tone, colors);
      assert.equal(border, "transparent", tone);
      // A tint: the colour itself, seen through, so it lies on whatever holds the pill.
      assert.match(fill, darkTheme(colors) ? /^#[0-9a-f]{6}29$/ : /^#[0-9a-f]{6}1f$/, tone);
    }
  // Nor does the pill draw one, and it is 22 high at scale 1, at every tone.
  const pill = functionIn("client/visuals.tsx", "StatusPill");
  const style = objectOf(jsxIn(pill, "View")[0]!.values.get("style"));
  assert.deepEqual(Object.fromEntries(style), {
    flexDirection: '"row"',
    alignItems: '"center"',
    gap: "4",
    height: "scale.px(PILL_HEIGHT)",
    borderRadius: "9999",
    backgroundColor: "colors.fill",
    paddingHorizontal: "8",
  });
  const source = parseSource("client/visuals.tsx", readFileSync(join(CLIENT, "visuals.tsx"), "utf8"));
  assert.deepEqual(
    initializers(source, "PILL_HEIGHT").map((n) => n.getText()),
    ["22"],
  );
});

test("a status colour in another form gets its tint too; one that cannot be read gets none", () => {
  assert.deepEqual(pillColors("success", { ...LIGHT, statusSuccess: "rgb(62, 112, 74)" }), {
    text: "rgb(62, 112, 74)",
    fill: "#3e704a1f",
    border: "transparent",
    icon: "CircleCheck",
  });
  assert.deepEqual(pillColors("success", { ...LIGHT, statusSuccess: "var(--green)" }), {
    text: "var(--green)",
    fill: "#eeeeee",
    border: "transparent",
    icon: "CircleCheck",
  });
});

test("every tone has an icon of its own, so colour is never the only signal", () => {
  const tones: Tone[] = ["success", "warning", "danger", "muted", "pending", "active"];
  const icons = new Set(tones.map((tone) => pillColors(tone, PASEO_DARK).icon));
  assert.equal(icons.size, tones.length);
});

// The contrast of `a` drawn on `b`: a colour with alpha (a pill's tint, Paseo 0.21's borders) is painted over `b` first.
const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a, b), luminance(b)];
  assert.ok(Number.isFinite(x) && Number.isFinite(y), `${a} on ${b} cannot be read`);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const pillContrast = (tone: Tone, colors: Colors) => {
  const pill = pillColors(tone, colors);
  return ratio(pill.text, opaque(pill.fill, colors.surface1));
};

test("in every dark Paseo theme every pill is at least as readable as Paseo's own weakest status badge", () => {
  for (const colors of PASEO_THEMES.filter(darkTheme)) {
    const floor = Math.min(
      pillContrast("success", colors),
      pillContrast("warning", colors),
      pillContrast("danger", colors),
    );
    for (const tone of ["active", "muted", "pending"] as const) {
      const contrast = pillContrast(tone, colors);
      assert.ok(
        contrast >= floor,
        `${tone} on ${colors.surface1} ${contrast.toFixed(2)}:1, floor ${floor.toFixed(2)}:1`,
      );
    }
  }
});

test("in every dark Paseo theme a meter's fill stands out from its track at 3:1 or more (WCAG non-text contrast)", () => {
  for (const colors of PASEO_THEMES.filter(darkTheme)) {
    for (const tone of ["ok", "warning", "danger", "default"] as const) {
      const contrast = ratio(meterColor(tone, colors), colors.surface2);
      assert.ok(contrast >= 3, `${tone} on ${colors.surface2} ${contrast.toFixed(2)}:1`);
    }
  }
});

test("buttons take their colours from the theme only: main in the accent, side filled grey, delete in the danger colour", () => {
  assert.deepEqual(buttonColors("main", LIGHT), { text: "#ffffff", fill: "#2f6feb", border: "#2f6feb" });
  assert.deepEqual(buttonColors("side", LIGHT), { text: "#111111", fill: "#dcdcdc", border: "#dcdcdc" });
  assert.deepEqual(buttonColors("side", PASEO_DARK), { text: "#FAFAFA", fill: "#424544", border: "#424544" });
  assert.deepEqual(buttonColors("delete", LIGHT), { text: "#ffffff", fill: "#9d433b", border: "#9d433b" });
  // In a dark theme the danger color is light, so the label takes the dark base surface.
  assert.deepEqual(buttonColors("delete", PASEO_DARK), { text: "#181B1A", fill: "#d8847b", border: "#d8847b" });
});

test("T3: in every Paseo theme every button's label is readable on what is behind it (4.5:1 or more)", () => {
  const kinds: ButtonKind[] = ["main", "side", "delete"];
  for (const colors of PASEO_THEMES) {
    for (const kind of kinds) {
      const { text, fill } = buttonColors(kind, colors);
      // A button without a fill sits on a card.
      const contrast = ratio(text, fill === "transparent" ? colors.surface1 : fill);
      assert.ok(contrast >= 4.5, `${kind} on ${colors.surface0}: ${text} on ${fill} ${contrast.toFixed(2)}:1`);
    }
  }
});

test("F7: in every Paseo theme, light and dark, a pill of every tone reads at 4.5:1 or more on its own fill", () => {
  const tones: Tone[] = ["success", "warning", "danger", "muted", "pending", "active"];
  const low: string[] = [];
  for (const colors of PASEO_THEMES) {
    for (const tone of tones) {
      const { text, fill } = pillColors(tone, colors);
      // A pill's fill may be a tint with alpha: it shows over the card it stands on.
      const contrast = ratio(text, opaque(fill, colors.surface1));
      if (!(contrast >= 4.5)) low.push(`${tone} on ${colors.surface0}: ${text} on ${fill} ${contrast.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(low, []);
});

test("F7: in every Paseo theme, light and dark, a disabled button's label reads at 4.5:1 or more on its fill, and it is drawn without fading", () => {
  const kinds: ButtonKind[] = ["main", "side", "delete"];
  const low: string[] = [];
  for (const colors of PASEO_THEMES) {
    for (const kind of kinds) {
      const { text, fill } = buttonColors(kind, colors, true);
      const contrast = ratio(text, fill === "transparent" ? colors.surface1 : opaque(fill, colors.surface1));
      if (!(contrast >= 4.5))
        low.push(`disabled ${kind} on ${colors.surface0}: ${text} on ${fill} ${contrast.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(low, []);
  // An opacity over the button would put the label's contrast on what lies behind it: the colours say disabled.
  assert.doesNotMatch(component("Button", "visuals.tsx"), /opacity: disabled/);
});

test("T3: a button's fill keeps the theme's colour where its label already reads, and is moved away from the label only where it does not", () => {
  for (const colors of PASEO_THEMES) {
    for (const kind of ["main", "delete"] as const) {
      const { text, fill, border } = buttonColors(kind, colors);
      const theirs = kind === "main" ? colors.accent : colors.statusDanger;
      assert.equal(border, fill);
      if (ratio(text, opaque(theirs, colors.surface0)) >= 4.5)
        assert.equal(fill, theirs, `${kind} on ${colors.surface0}`);
      else
        assert.ok(
          luminance(fill) < luminance(theirs, colors.surface0) === ratio(text, "#000000") > ratio(text, "#ffffff"),
          `${kind} on ${colors.surface0}: ${fill} moved the wrong way from ${theirs}`,
        );
    }
  }
  // Paseo's Claude theme: white on its orange accent reads 3.12:1, so the orange is darkened, as little as it takes.
  const claude = PASEO_THEMES_0_21[4]!;
  const { fill } = buttonColors("main", claude);
  assert.notEqual(fill, claude.accent);
  assert.ok(ratio("#ffffff", fill) >= 4.5 && ratio("#ffffff", mix(claude.accent, fill, 0.9)) < 4.5, fill);
});

test("F8: in every Paseo theme a chosen tile has Paseo's accent as its edge, standing out from the card at 3:1 or more, and its words read at 4.5:1 on its fill; in Midnight it is blue", () => {
  const low: string[] = [];
  for (const colors of PASEO_THEMES) {
    for (const chosen of [true, false]) {
      const { fill, edge, text, quiet } = selectionColors("tile", chosen, colors);
      for (const [name, color] of [
        ["text", text],
        ["quiet", quiet],
      ] as const) {
        const contrast = ratio(color, opaque(fill, colors.surface0));
        if (!(contrast >= 4.5)) low.push(`tile ${chosen} ${name} on ${colors.surface0}: ${contrast.toFixed(2)}:1`);
      }
      if (chosen) {
        // The accent as it is where it stands out on the card; else moved toward the text colour, never another hue.
        const card = opaque(colors.surface1, colors.surface0);
        if (ratio(opaque(colors.accent, colors.surface0), card) >= 3) assert.equal(edge, colors.accent);
        else {
          const [a, e, f] = [colors.accent, edge, colors.foreground].map((c) => luminance(c, colors.surface0));
          assert.ok(Math.min(a!, f!) <= e! && e! <= Math.max(a!, f!), `${colors.surface0}: ${edge}`);
        }
        const stands = ratio(opaque(edge, colors.surface0), opaque(colors.surface1, colors.surface0));
        if (!(stands >= 3)) low.push(`tile edge on ${colors.surface0}: ${stands.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(low, []);
  // Midnight (Paseo 0.21's dark blue theme): the chosen tile is blue, not the text colour.
  const midnight = PASEO_THEMES_0_21[3]!;
  const tile = selectionColors("tile", true, midnight);
  assert.equal(tile.edge, "#3b6fcf");
  assert.notEqual(tile.fill, midnight.foreground);
});

test("F8: in every Paseo theme a chosen segment is a light pill on the grey track, as Paseo's segmented control, its word at 4.5:1 and the others' on the track", () => {
  const low: string[] = [];
  for (const colors of PASEO_THEMES) {
    const track = segmentTrack(colors);
    const chosen = selectionColors("segment", true, colors);
    const other = selectionColors("segment", false, colors);
    // The pill is lighter than the track, light theme or dark, and never the text colour.
    assert.ok(luminance(chosen.fill) > luminance(track), `${colors.surface0}: ${chosen.fill} on ${track}`);
    assert.notEqual(chosen.fill, colors.foreground);
    assert.equal(other.fill, "transparent");
    for (const [name, color, under] of [
      ["chosen", chosen.text, chosen.fill],
      ["other", other.quiet, track],
    ] as const) {
      const contrast = ratio(color, under);
      if (!(contrast >= 4.5)) low.push(`segment ${name} on ${colors.surface0}: ${contrast.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(low, []);
  // In a light theme the pill is the base surface, as Paseo's thumb.
  assert.equal(selectionColors("segment", true, PASEO_LIGHT).fill, PASEO_LIGHT.surface0.toLowerCase());
});

test("F6: the plugin's one switch is sized as Paseo's and drawn by Toggle alone: on, the thumb reads on the accent track at 4.5:1; off, a white thumb on a grey track that shows on a card, in every Paseo theme", () => {
  // Paseo 0.21.6's SWITCH_TOUCH and SWITCH_POINTER.
  assert.deepEqual(SWITCH, {
    touch: { width: 44, height: 26, thumb: 22 },
    pointer: { width: 34, height: 20, thumb: 16 },
  });
  const low: string[] = [];
  for (const colors of PASEO_THEMES) {
    const on = switchColors(true, colors);
    const off = switchColors(false, colors);
    assert.deepEqual([on.track, on.thumb], [buttonColors("main", colors).fill, buttonColors("main", colors).text]);
    const reads = ratio(on.thumb, opaque(on.track, colors.surface0));
    if (!(reads >= 4.5)) low.push(`on ${colors.surface0}: ${reads.toFixed(2)}:1`);
    // The off track shows on a card, so the switch is a track with its thumb, not a lone circle (B87, F6).
    const track = ratio(off.track, opaque(colors.surface1, colors.surface0));
    if (!(track >= 1.25)) low.push(`off track on ${colors.surface0}: ${track.toFixed(2)}:1`);
    assert.equal(off.thumb, "#ffffff");
  }
  assert.deepEqual(low, []);
  const toggle = component("Toggle", "visuals.tsx");
  assert.match(toggle, /const sizing = useControlSizing\(\);\s*const size = SWITCH\[sizing\];/);
  assert.match(toggle, /const colors = switchColors\(on, theme\.colors\);/);
  assert.match(toggle, /accessibilityRole="switch"/);
});

test("L20: the save line stands only while something is not saved, with Save and Discard, and leaves no empty row in the plugin's card", () => {
  const line = functionIn("client/visuals.tsx", "SaveLine");
  const first = line.body!.statements[0]!;
  assert.equal(first.getText(), "if (unsaved === null) return null;", "nothing typed, or all saved: no line");
  const row = jsxIn(line, "SettingsRow")[0]!;
  assert.deepEqual(
    [row.attributes.get("label"), row.attributes.get("error")],
    ["SAVE_TEXTS.unsaved", "unsaved"],
    "what is not saved, by the fields' labels",
  );
  assert.deepEqual(
    jsxIn(line, "Button").map((b) => [b.attributes.get("label"), b.attributes.get("disabled")]),
    [
      ["SAVE_TEXTS.discard", "saving"],
      ["SAVE_TEXTS.saveButton", "locked"],
    ],
  );
  // The card puts a line above each row it draws: none above a save line that draws nothing.
  const card = functionIn("client/visuals.tsx", "AttentionCard");
  assert.match(card.getText(), /Children\.toArray\(children\)\s*\.filter\(\(child\) => !isSaved\(child\)\)\s*\.map\(/);
  assert.match(
    component("isSaved", "visuals.tsx"),
    /isValidElement<\{ unsaved\?: string \| null \}>\(child\) && child\.type === SaveLine && child\.props\.unsaved === null/,
  );
});

test("L13: the second press of a double click on what asks answers nothing: a red button takes none in its first half second, every other one at once", () => {
  let now = 1_000;
  const pressed: ButtonKind[] = [];
  const shown = (kind: ButtonKind) => {
    const press = mounted<[ButtonKind, () => void], () => void>("client/visuals.tsx", "usePress", {
      ASKED_AFTER: 500,
      Date: { now: () => now },
    });
    return () => press(kind, () => pressed.push(kind))();
  };
  const [red, side] = [shown("delete"), shown("side")];
  for (const wait of [0, 499]) {
    now = 1_000 + wait;
    red();
    side();
  }
  assert.deepEqual(pressed.splice(0), ["side", "side"]);
  now = 1_500;
  red();
  assert.deepEqual(pressed, ["delete"]);
  // The button's press is that one, whatever its place: a dialog's end or a row that asks in itself.
  assert.deepEqual(
    jsxIn(functionIn("client/visuals.tsx", "Button"), "Pressable").map((e) => e.attributes.get("onPress")),
    ["press"],
  );
});

test("L13: what a press hits of the switch, of a segment and of a section's head is room of its own, at least 44 touch-sized and 24 pointer-sized, never a hitSlop, takes none in the layout and lies above the card under it", () => {
  const visuals = parseSource("client/visuals.tsx", readFileSync(join(CLIENT, "visuals.tsx"), "utf8"));
  assert.deepEqual(
    nodesIn(visuals)
      .filter((n) => ts.isJsxAttribute(n) && n.name.getText() === "hitSlop")
      .map((n) => n.getText()),
    [],
  );
  const styleOf = (name: string) =>
    objectOf(jsxIn(functionIn("client/visuals.tsx", name), "Pressable")[0]!.values.get("style"));
  const roomOf = (name: string) => initializers(functionIn("client/visuals.tsx", name), "room").map(printed);
  for (const name of ["Toggle", "Segments", "FoldingSection"])
    assert.deepEqual(
      initializers(functionIn("client/visuals.tsx", name), "sizing").map(printed),
      ["useControlSizing()"],
      name,
    );
  assert.deepEqual(roomOf("Toggle"), ["(TARGET[sizing] - size.height) / 2"]);
  const toggle = styleOf("Toggle");
  assert.deepEqual([toggle.get("paddingVertical"), toggle.get("marginVertical")], ["room", "-room"]);
  // Its padding and its track are the target's height, and its track alone as wide.
  for (const sizing of ["touch", "pointer"] as const) {
    assert.ok(SWITCH[sizing].height <= TARGET[sizing], sizing);
    assert.ok(SWITCH[sizing].width >= TARGET[sizing], sizing);
  }
  // A segment's pill is as high as its word, with 4 of its own and its edge above and below.
  assert.deepEqual(roomOf("Segments"), ["Math.max(0, (TARGET[sizing] - scale.smallLine - 10) / 2)"]);
  const segment = styleOf("Segments");
  assert.deepEqual([segment.get("paddingVertical"), segment.get("marginVertical")], ["room", "-room"]);
  const [pill] = jsxIn(functionIn("client/visuals.tsx", "Segments"), "View").slice(1);
  const drawn = objectOf(pill!.values.get("style"));
  assert.deepEqual([drawn.get("paddingVertical"), drawn.get("borderWidth")], ["4", "1"]);
  // The head is as high as its count (`CountPill`), or higher with an account's mark.
  assert.deepEqual(roomOf("FoldingSection"), ["Math.max(0, (TARGET[sizing] - scale.px(16)) / 2)"]);
  const head = styleOf("FoldingSection");
  assert.deepEqual(
    [head.get("paddingVertical"), head.get("marginTop"), head.get("marginBottom")],
    ["room", "-room", "12 - room"],
  );
  // Touch-sized it reaches 2 px over the card under it, 12 px away: there it stands above the card, so they are its own.
  assert.equal(head.get("zIndex"), "1");
  assert.match(component("CountPill", "visuals.tsx"), /lineHeight: scale\.px\(16\)/);
  // The head of a list's section, for what folds it and what it does (Check Again): the whole head stands above the card.
  const section = functionIn("client/list.tsx", "Section");
  const line = returnedJsx(section)[0]!.elements[0]!;
  assert.equal(objectOf(line.values.get("style")).get("zIndex"), "1");
  // What folds it (`name`), its info sign and what it does (`HeadPress`) stand in it.
  assert.equal(jsxIn(section, "Pressable").length, 2);
  assert.equal(jsxIn(line.node, "Pressable").length, 1);
  assert.match(printed(line.node), /\{name\}/);
  const does = jsxIn(section, "HeadPress");
  assert.deepEqual([does.length, jsxIn(line.node, "HeadPress").length], [1, 1]);
  assert.equal(does[0]!.values.get("target")?.getText(), "target");
  const [press, ...more] = jsxIn(functionIn("client/list.tsx", "HeadPress"), "Pressable");
  assert.equal(more.length, 0);
  assert.match(printed(press!.node), /\.\.\.target\b/);
  const [target] = initializers(section, "target");
  assert.ok(target !== undefined && ts.isAsExpression(target));
  const room = objectOf(target.expression);
  assert.deepEqual(
    [room.get("minHeight"), room.get("marginVertical")],
    ["TARGET[sizing]", "(scale.px(ROW.chevron) - TARGET[sizing]) / 2"],
  );
});

test("L26: a press at the right end of a section's head keeps the keyboard's focus while it runs: it is not disabled, says that it is busy, and a press does nothing until it is done", () => {
  const presses: string[] = [];
  const draw = mounted<[object], Drawn>("client/list.tsx", "HeadPress", {
    ...{ ROW, mutedTextColor: () => "", quietTextColor: () => "", typeScale: () => ({ px: (size: number) => size }) },
  });
  const press = (busy: boolean) =>
    draw({
      action: { label: "Check Again", icon: "RotateCw", busy, onPress: () => presses.push("read") },
      ...{ words: {}, target: {}, theme: { colors: {}, fontSize: {} } },
    }).props as { onPress?: () => void; disabled?: boolean; "aria-disabled"?: boolean; "aria-busy": boolean };
  const [running, rests] = [press(true), press(false)];
  // A browser takes the focus off a button that gets disabled, and it does not come back.
  assert.deepEqual([running.disabled, running["aria-disabled"], running["aria-busy"]], [undefined, undefined, true]);
  assert.equal(rests["aria-busy"], false);
  running.onPress?.();
  assert.deepEqual(presses, []);
  rests.onPress?.();
  assert.deepEqual(presses, ["read"]);
});

test("a More line on a phone has no empty line under its value where its pill or its action is handed in as null", () => {
  const draw = mounted<[object], Drawn>("client/visuals.tsx", "Facts", {
    ...{ ROW_PADDING, MORE_GAP: 8, MORE_LINE: 24, CardLinesContext: null },
    ...{ usePhone: () => true, useContext: () => "strong", cardDivider: () => ({}), spokenLine: () => undefined },
    ...{ strongerColors: () => ({ quietText: "" }), typeScale: () => ({ small: 12, smallLine: 16 }) },
  });
  /** The views under the value's own, in the column a phone stacks a line in. */
  const lines = (fact: object) => {
    const [line] = drawnIn(
      draw({ facts: [{ label: "Account", value: "Work", ...fact }], theme: { colors: {} } }),
      "FactLine",
    );
    return line!.children[0]!.children.filter((child) => child.tag === "View").length - 1;
  };
  assert.deepEqual([lines({}), lines({ pill: null }), lines({ pill: null, action: null })], [0, 0, 0]);
  assert.deepEqual([lines({ pill: "Off" }), lines({ action: "Change" })], [1, 1]);
});

test("the dot of a project's box lies on its mark and takes no room, in the colour of its state, grey while something is under way; without a state there is none", () => {
  const draw = mounted<[object], Drawn>("client/visuals.tsx", "BoxDot", {
    ...{ dotColor, mutedTextColor, typeScale: () => ({ px: (size: number) => size }) },
  });
  const dot = (box: object | null) => drawnIn(draw({ box, on: "#fff", theme: { colors: LIGHT } }), "View").slice(1);
  const styleOf = (state: string) => dot({ dot: state, said: "" })[0]!.props.style as Record<string, unknown>;
  assert.deepEqual(dot(null), []);
  for (const state of ["on", "off", "bad"] as const)
    assert.deepEqual(
      [styleOf(state).position, styleOf(state).borderColor, styleOf(state).backgroundColor],
      ["absolute", "#fff", dotColor(state, LIGHT)],
    );
  assert.equal(styleOf("busy").backgroundColor, mutedTextColor(LIGHT));
});

test("L26: where the presses of a section's head break into lines, what a finger hits of two of them does not overlap", () => {
  const section = functionIn("client/list.tsx", "Section");
  const [presses] = jsxIn(section, "View").filter(
    (view) =>
      printed(view.node).startsWith("<View") &&
      /heads\.map/.test(printed(view.node)) &&
      objectOf(view.values.get("style")).has("columnGap"),
  );
  assert.ok(presses !== undefined, "the row of the head's presses was found");
  const style = objectOf(presses.values.get("style"));
  assert.equal(style.get("flexWrap"), '"wrap"');
  // All of the room each has beyond its line, above and below: its negative margins (`target`, L13).
  assert.equal(style.get("rowGap"), "TARGET[sizing] - scale.px(ROW.chevron)");
});

test("a state dot: running in the success colour, not working in the danger colour, stopped muted", () => {
  assert.equal(dotColor("on", LIGHT), "#3e704a");
  assert.equal(dotColor("bad", LIGHT), "#9d433b");
  assert.equal(dotColor("off", LIGHT), "#666666");
});

test("a colour mixed toward another by a share, channel by channel; a colour that cannot be read stays as it is", () => {
  assert.equal(mix("#000000", "#ffffff", 0), "#000000");
  assert.equal(mix("#000000", "#ffffff", 1), "#ffffff");
  assert.equal(mix("#dddddd", "#111111", 0.25), "#aaaaaa");
  assert.equal(mix("rgb(0, 0, 0)", "#fff", 0.5), "#808080");
  assert.equal(mix("#000000", "white", 0.5), "#000000");
  assert.equal(mix("var(--line)", "#ffffff", 0.5), "var(--line)");
  // A colour with alpha is painted over the surface below first; without one it cannot be read.
  assert.equal(mix("rgba(255, 255, 255, 0.5)", "#000000", 0.5, "#000000"), "#404040");
  assert.equal(mix("rgba(255, 255, 255, 0.5)", "#000000", 0.5), "rgba(255, 255, 255, 0.5)");
});

test("the stronger colours are mixed from the theme: quiet text toward the foreground, the line from the border", () => {
  // A dark theme by fixed shares alone; a light one further, to its floors (T2).
  assert.deepEqual(strongerColors(PASEO_DARK), { quietText: "#bcbfbe", line: "#3f4443" });
  assert.deepEqual(strongerColors(LIGHT), { quietText: "#4d4d4d", line: "#8f8f8f" });
});

test("in every Paseo theme the stronger quiet text is readable on the page and on a card (4.5:1 or more) and stronger than the muted one", () => {
  for (const colors of PASEO_THEMES) {
    const { quietText } = strongerColors(colors);
    for (const base of [colors.surface0, colors.surface1]) {
      assert.ok(ratio(quietText, base) >= 4.5, `${quietText} on ${base}: ${ratio(quietText, base).toFixed(2)}:1`);
      assert.ok(ratio(quietText, base) > ratio(colors.foregroundMuted, base));
    }
  }
});

test("in every Paseo theme a count pill's quiet text is readable on the pill's raised surface (4.5:1 or more)", () => {
  // `CountPill` in client/visuals.tsx: the stronger quiet text on `surface2`, after a group's title and on the map card.
  const pill = component("CountPill", "visuals.tsx");
  assert.match(pill, /backgroundColor: theme\.colors\.surface2/);
  assert.match(pill, /color: strongerColors\(theme\.colors\)\.quietText/);
  for (const colors of PASEO_THEMES) {
    const { quietText } = strongerColors(colors);
    assert.ok(
      ratio(quietText, colors.surface2) >= 4.5,
      `${quietText} on ${colors.surface2}: ${ratio(quietText, colors.surface2).toFixed(2)}:1`,
    );
  }
});

test("L1: a pressed More line: in every Paseo theme each text on it reads at 4.5:1 or more on the raised surface it takes", () => {
  // `FactLine` in client/visuals.tsx: a line that leads to another tab takes `surface2` while pressed.
  assert.match(
    component("FactLine", "visuals.tsx"),
    /backgroundColor: pressed \? theme\.colors\.surface2 : "transparent"/,
  );
  for (const colors of PASEO_THEMES) {
    const texts = {
      value: colors.foreground,
      "label and chevron": strongerColors(colors).quietText,
      ...Object.fromEntries(
        (["on", "off", "bad", "busy"] as const).map((dot) => [`state ${dot}`, stateWordColor(dot, colors)]),
      ),
    };
    for (const [what, color] of Object.entries(texts)) {
      const contrast = ratio(color, colors.surface2);
      assert.ok(contrast >= 4.5, `${what} ${color} on ${colors.surface2}: ${contrast.toFixed(2)}:1`);
    }
  }
});

test("in every Paseo theme a card's edge stands out more than the border, and the lines between its rows less than its edge", () => {
  for (const colors of PASEO_THEMES) {
    const card = colors.surface1;
    const { line } = strongerColors(colors);
    assert.ok(
      ratio(line, card) >= 1.4 && ratio(line, card) > ratio(colors.border, card),
      `line ${ratio(line, card).toFixed(2)}:1`,
    );
    const faint = faintLineColor(colors);
    assert.ok(
      ratio(faint, card) >= 1.15 && ratio(faint, card) < ratio(line, card),
      `faint ${ratio(faint, card).toFixed(2)}:1`,
    );
  }
});

test("in every Paseo theme a grey button shows as one by its fill: it stands out from the page, a card and a row under the mouse", () => {
  for (const colors of PASEO_THEMES) {
    const { fill, border } = buttonColors("side", colors);
    assert.equal(border, fill);
    for (const base of [colors.surface0, colors.surface1, colors.surface2])
      assert.ok(ratio(fill, base) >= 1.15, `${fill} on ${base}: ${ratio(fill, base).toFixed(2)}:1`);
  }
});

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

test("a card's lines: in a tab of strong lines the stronger line, not the theme's border; in a tab beside Paseo's cards the theme's border in a dark theme and the stronger line in a light one", () => {
  for (const colors of [LIGHT, ...PASEO_THEMES]) {
    assert.equal(cardLineColor(colors, "strong"), strongerColors(colors).line);
    assert.notEqual(cardLineColor(colors, "strong"), colors.border);
    assert.equal(cardLineColor(colors, "paseo"), darkTheme(colors) ? colors.border : strongerColors(colors).line);
  }
});

test("L7: the line between a card's rows is there and never stronger than the card's edge, in every Paseo theme, in a tab of strong lines and beside Paseo's own cards", () => {
  for (const colors of [LIGHT, ...PASEO_THEMES])
    for (const lines of ["strong", "paseo"] as const) {
      const card = opaque(colors.surface1, colors.surface0);
      const [inner, edge] = [ratio(rowLineColor(colors, lines), card), ratio(cardLineColor(colors, lines), card)];
      assert.ok(inner <= edge, `${lines}: ${inner.toFixed(2)}:1 in a card whose edge is ${edge.toFixed(2)}:1`);
      assert.ok(inner > 1.05, `${lines}: ${inner.toFixed(2)}:1 is no line`);
    }
});

/** The lines of a source where a `border…Color` style (or prop) takes the theme's border (`themeColorsAt`). */
function themeBorders(program: ts.Program, file: ts.SourceFile): number[] {
  return themeColorsAt(program, file, /^border(?:Top|Bottom|Left|Right)?Color$/, new Set(["border"]));
}

/** Each source held as a client file of its own, in one program, and how many theme borders the check finds in each. */
function bordersIn(bodies: readonly string[]): number[] {
  const head = [
    'import type { PluginTheme } from "@getpaseo/plugin";',
    'import { View } from "react-native";',
    'import { buttonColors, cardLineColor, openCardEdge, pillColors, type ButtonKind, type Colors, type Tone } from "./colors";',
    "declare const theme: PluginTheme;",
    "declare const shared: { theme: PluginTheme };",
    "declare const open: boolean, focused: boolean, tone: Tone, kind: ButtonKind;",
    "type Props = { theme: PluginTheme };",
    "",
  ].join("\n");
  const files = bodies.map((body, i) => [join(CLIENT, `l7-case-${i}.tsx`), head + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) => themeBorders(program, program.getSourceFile(path)!).length);
}

test("the card line check finds the theme's border however it is written, and only the theme's", () => {
  const cases: [string, number][] = [
    ["const a = <View style={{ borderWidth: 1, borderColor: theme.colors.border }} />;", 1],
    ["const a = <View style={{ borderTopColor: shared.theme.colors.border }} />;", 1],
    ["const { colors } = theme;\nconst a = <View style={{ borderWidth: 1, borderColor: colors.border }} />;", 1],
    [
      "function Card({ theme }: Props) {\n  const colors = theme.colors;\n  return <View style={{ borderColor: colors.border }} />;\n}",
      1,
    ],
    ["const { colors: c } = theme;\nconst a = { borderColor: open ? c.foreground : c.border };", 1],
    ["const { foreground, border } = theme.colors;\nconst a = { borderColor: focused ? foreground : border };", 1],
    ["const { colors: { border } } = theme;\nconst a = { borderLeftColor: border };", 1],
    ["function edge(colors: Colors) {\n  return { borderColor: colors.border };\n}", 1],
    // A prop that holds the theme's colours, a function they are passed to, a const, a shorthand and a copy.
    [
      'function Piece({ colors }: { colors: PluginTheme["colors"] }) {\n  return <View style={{ borderColor: colors.border }} />;\n}',
      1,
    ],
    [
      "function edge(c: typeof theme.colors) {\n  return { borderTopColor: c.border };\n}\nconst a = edge(theme.colors);",
      1,
    ],
    ["const b = theme.colors.border;\nconst a = { borderColor: b };", 1],
    ["const { border: borderColor } = theme.colors;\nconst a = { borderColor };", 1],
    ['const c = { ...theme.colors, accent: "#000" };\nconst a = { borderColor: c["border"] };', 1],
    // A pill's or a button's colour set has a border of its own; a name bound to it is not the theme's colours, also
    // next to a function that binds the same name to them.
    [
      "function Pill({ theme }: Props) {\n  const colors = pillColors(tone, theme.colors);\n  return <View style={{ borderColor: colors.border }} />;\n}",
      0,
    ],
    [
      "function A({ theme }: Props) {\n  const { colors } = theme;\n  return <View style={{ borderColor: colors.border }} />;\n}\n" +
        "function B({ theme }: Props) {\n  const colors = buttonColors(kind, theme.colors);\n  return <View style={{ borderColor: colors.border }} />;\n}",
      1,
    ],
    [
      'const a = { borderColor: cardLineColor(theme.colors, "strong"), borderTopColor: openCardEdge(theme.colors) };',
      0,
    ],
  ];
  assert.deepEqual(
    bordersIn(cases.map(([body]) => body)),
    cases.map(([, n]) => n),
  );
});

/** The line a client file's cards take (L7): the strong line, Paseo's border, or, in a file both kinds reach, the tab's as passed on. */
type LineKind = "strong" | "paseo" | "shared";

/** The tab screens, each with the line its cards take: Boxes, a box's files and snapshots, Connections, Scheduled runs, Messages, the threads screen and Resources are made of plugin cards alone. */
const SCREENS: Record<string, "strong" | "paseo"> = {
  "client/boxes-screen.tsx": "strong",
  "client/box-files-screen.tsx": "strong",
  "client/snapshots-screen.tsx": "strong",
  "client/connections-page.tsx": "strong",
  "client/sb-runs-screen.tsx": "strong",
  "client/sb-messages-screen.tsx": "strong",
  "client/sb-threads-screen.tsx": "strong",
  "client/resources-screen.tsx": "strong",
  "client/claude-screen.tsx": "paseo",
  "client/settings-screen.tsx": "paseo",
  "client/overview.tsx": "paseo",
  "client/panel.tsx": "paseo",
  "client/badge.tsx": "paseo",
};
/**
 * What index.client.tsx imports that is no screen: the app's word that it is connected, who speaks for the host, the
 * navigation, the shared pieces (`Page`) and the texts of the threads screen, the Files and the Snapshots screen and Resources (their titles).
 */
const NOT_SCREENS = new Set([
  "client/connected.ts",
  "client/hosts.ts",
  "client/nav.tsx",
  "client/visuals.tsx",
  "client/sb-threads-view.ts",
  "client/resources-texts.ts",
  "client/box-files-view.ts",
  "client/snapshots-view.ts",
]);

/**
 * Each client file's line, from the screens' import graphs: a screen's own; a file only Boxes and Connections reach,
 * however deep, is theirs (strong); one only the other screens reach takes Paseo's border; one both reach is shared and
 * passes the tab's line on (`lines`). `override` adds or replaces files (path from the root to code).
 */
function lineKinds(override: ReadonlyMap<string, string> = new Map()): Map<string, LineKind> {
  const reach = new Map<string, Set<"strong" | "paseo">>();
  for (const [screen, kind] of Object.entries(SCREENS)) {
    for (const file of importGraph(screen, override).keys()) {
      if (!reach.has(file)) reach.set(file, new Set());
      reach.get(file)!.add(kind);
    }
  }
  const kinds = new Map<string, LineKind>();
  for (const [file, by] of reach) {
    if (!file.startsWith("client/")) continue;
    kinds.set(file, SCREENS[file] ?? (by.size === 2 ? "shared" : [...by][0]!));
  }
  return kinds;
}

/** The pieces that draw a card, a tile or a card's More panel, and so take the tab's `lines`. */
const CARD_PIECES = new Set(["AttentionCard", "Tile", "List"]);
/**
 * The functions that give a card's line, an opened card's edge and the stronger colours: client/colors.ts's, and the
 * edges block's (client/edges.ts), of which `cardEdge` takes the line as its second argument as `cardLineColor` does.
 * The lines between a card's rows follow the card they stand in by themselves (`CardLinesContext` in
 * client/visuals.tsx).
 */
const LINE_FUNCTIONS = new Set(["cardLineColor", "openCardEdge", "strongerColors", "cardEdge", "openEdge"]);
/** The functions whose second argument is the tab's line. */
const LINED = new Set(["cardLineColor", "cardEdge"]);

/**
 * Where a file of `client/` breaks L7, one finding per place: a card piece or a `cardLineColor` call in a tab's file that
 * does not name its line as a literal ("strong" in Boxes and Connections, "paseo" elsewhere); one in a shared file
 * that names a line at all instead of passing its `lines` prop on; the stronger colours' `line` or the opened card's
 * edge read anywhere but in a strong tab. A piece or function counts under any name it is imported as, through a
 * namespace import, or a const that stands for it (`const Card = AttentionCard`). Outside a strong tab the stronger
 * colours may only be read for a key other than `line`, also through a const; handed on (an argument, a return, a
 * property, a spread), they are refused as untraceable.
 */
function cardLineFindings(file: string, source: string, kind: LineKind): string[] {
  // The modules that define the line functions; their callers are checked, and `edges.ts` by its own test.
  if (file === "colors.ts" || file === "edges.ts") return [];
  const code = parseSource(file, source);
  const original = new Map<string, string>([...CARD_PIECES, ...LINE_FUNCTIONS].map((name) => [name, name]));
  const namespaces = new Set<string>();
  for (const node of nodesIn(code)) {
    if (ts.isImportSpecifier(node) && original.has((node.propertyName ?? node.name).text))
      original.set(node.name.text, (node.propertyName ?? node.name).text);
    if (ts.isNamespaceImport(node)) namespaces.add(node.name.text);
  }
  const originalOf = (e: ts.Node): string | undefined => {
    if (ts.isIdentifier(e)) return original.get(e.text);
    if (
      ts.isPropertyAccessExpression(e) &&
      ts.isIdentifier(e.expression) &&
      namespaces.has(e.expression.text) &&
      original.has(e.name.text)
    )
      return e.name.text;
    return undefined;
  };
  for (let size = -1; size !== original.size;) {
    size = original.size;
    for (const node of nodesIn(code)) {
      if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || node.initializer === undefined) continue;
      const stands = originalOf(unwrap(node.initializer));
      if (stands !== undefined) original.set(node.name.text, stands);
    }
  }
  const want = kind === "strong" ? "strong" : "paseo";
  const findings: string[] = [];
  const at = (node: ts.Node, what: string) =>
    findings.push(`${file}:${code.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${what}`);
  const check = (node: ts.Node, value: ts.Expression | undefined, what: string) => {
    if (kind === "shared") {
      if (value === undefined || !ts.isIdentifier(value) || value.text !== "lines")
        at(node, `${what} chooses a line in a shared file`);
    } else if (value === undefined || !ts.isStringLiteral(value) || value.text !== want) {
      at(node, `${what} without lines "${want}"`);
    }
  };
  /** Whether the stronger colours `node` gives may be read for their line: read so, or handed on where the check cannot follow. */
  const mayReadLine = (node: ts.Expression, depth: number): boolean => {
    const parent = node.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent)
    )
      return mayReadLine(parent, depth);
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return parent.name.text === "line";
    if (ts.isElementAccessExpression(parent) && parent.expression === node) {
      return !ts.isStringLiteralLike(parent.argumentExpression) || parent.argumentExpression.text === "line";
    }
    if (!ts.isVariableDeclaration(parent) || parent.initializer !== node) return true;
    if (ts.isObjectBindingPattern(parent.name)) {
      return parent.name.elements.some((e) => {
        const key = e.propertyName ?? e.name;
        return (
          e.dotDotDotToken !== undefined || !(ts.isIdentifier(key) || ts.isStringLiteral(key)) || key.text === "line"
        );
      });
    }
    if (!ts.isIdentifier(parent.name) || depth > 8) return true;
    const held = parent.name;
    let scope: ts.Node = parent;
    while (!ts.isSourceFile(scope) && !ts.isBlock(scope) && !ts.isFunctionLike(scope)) scope = scope.parent;
    return nodesIn(scope).some((n) => {
      if (!ts.isIdentifier(n) || n === held || n.text !== held.text) return false;
      if (
        (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) ||
        (ts.isPropertyAssignment(n.parent) && n.parent.name === n)
      )
        return false;
      return ts.isShorthandPropertyAssignment(n.parent) || mayReadLine(n, depth + 1);
    });
  };
  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      CARD_PIECES.has(originalOf(node.tagName) ?? "")
    ) {
      const attr = node.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === "lines",
      );
      const init = attr?.initializer;
      const value = init === undefined ? undefined : ts.isJsxExpression(init) ? init.expression : init;
      check(node, value, originalOf(node.tagName)!);
    }
    if (ts.isCallExpression(node)) {
      const name = originalOf(unwrap(node.expression));
      if (name !== undefined && LINED.has(name)) check(node, node.arguments[1], name);
      if ((name === "openCardEdge" || name === "openEdge") && want !== "strong")
        at(node, "an opened card's edge outside a strong tab");
      if (name === "strongerColors" && want !== "strong" && mayReadLine(node, 0))
        at(node, "the stronger line outside a strong tab, or handed on where it cannot be followed");
    }
    ts.forEachChild(node, visit);
  };
  visit(code);
  return findings;
}

test("L7: the card line check finds a card in Boxes or Connections without the strong line, and a card elsewhere with it", () => {
  const kinds: Record<string, LineKind> = {
    "boxes-screen.tsx": "strong",
    "connections-page.tsx": "strong",
    "visuals.tsx": "shared",
  };
  const found = (file: string, body: string) => cardLineFindings(file, body, kinds[file] ?? "paseo").length;
  // A strong tab: its cards name "strong"; "paseo", a name or nothing is found.
  assert.equal(found("boxes-screen.tsx", '<AttentionCard theme={theme} lines="strong" tone="neutral" />'), 0);
  assert.equal(found("boxes-screen.tsx", '<AttentionCard theme={theme} lines="paseo" tone="neutral" />'), 1);
  assert.equal(found("connections-page.tsx", "<List theme={theme} lines={kind} rows={[]} />"), 1);
  assert.equal(found("connections-page.tsx", "<AttentionCard theme={theme}>x</AttentionCard>"), 1);
  assert.equal(found("connections-page.tsx", 'const a = { borderColor: cardLineColor(theme.colors, "strong") };'), 0);
  assert.equal(found("connections-page.tsx", 'const a = { borderColor: cardLineColor(theme.colors, "paseo") };'), 1);
  assert.equal(
    found(
      "connections-page.tsx",
      "const a = { borderColor: openCardEdge(theme.colors), b: strongerColors(theme.colors).line };",
    ),
    0,
  );
  assert.equal(
    found("boxes-screen.tsx", 'import { AttentionCard as Card } from "./visuals";\nconst a = <Card theme={theme} />;'),
    1,
  );
  // A tab beside Paseo's cards: its cards name "paseo"; the strong line in any form is found.
  assert.equal(found("claude-screen.tsx", '<AttentionCard theme={theme} lines="paseo" tone="warning" />'), 0);
  assert.equal(found("claude-screen.tsx", '<AttentionCard theme={theme} lines="strong" tone="warning" />'), 1);
  assert.equal(found("overview.tsx", '<Tile theme={theme} lines="strong" />'), 1);
  assert.equal(found("settings-screen.tsx", 'const a = { borderColor: cardLineColor(theme.colors, "strong") };'), 1);
  assert.equal(found("settings-screen.tsx", "const a = { borderColor: strongerColors(theme.colors).line };"), 1);
  assert.equal(found("settings-screen.tsx", "const { line } = strongerColors(theme.colors);"), 1);
  assert.equal(found("settings-screen.tsx", "const { quietText } = strongerColors(theme.colors);"), 0);
  // Also through a name that holds the stronger colours, however the line is read from it.
  assert.equal(
    found("settings-screen.tsx", "const s = strongerColors(theme.colors);\nconst a = { borderColor: s.line };"),
    1,
  );
  assert.equal(found("settings-screen.tsx", "const s = strongerColors(theme.colors);\nconst { line } = s;"), 1);
  assert.equal(
    found("settings-screen.tsx", 'const s = strongerColors(theme.colors);\nconst a = { borderColor: s["line"] };'),
    1,
  );
  assert.equal(
    found("settings-screen.tsx", "const s = strongerColors(theme.colors);\nconst a = { color: s.quietText };"),
    0,
  );
  assert.equal(found("settings-screen.tsx", 'const a = { borderColor: strongerColors(theme.colors)["line"] };'), 1);
  assert.equal(found("panel.tsx", "const a = { borderColor: openCardEdge(theme.colors) };"), 1);
  // Under another name: an import alias, a renamed piece, a namespace import.
  assert.equal(
    found(
      "claude-screen.tsx",
      'import { cardLineColor as edge } from "./colors";\nconst a = { borderColor: edge(theme.colors, "strong") };',
    ),
    1,
  );
  assert.equal(
    found("claude-screen.tsx", 'const Card = AttentionCard;\nconst x = <Card theme={theme} lines="strong" />;'),
    1,
  );
  assert.equal(
    found(
      "claude-screen.tsx",
      'import * as v from "./visuals";\nconst x = <v.AttentionCard theme={theme} lines="strong" />;',
    ),
    1,
  );
  assert.equal(
    found(
      "claude-screen.tsx",
      'import { strongerColors as s } from "./colors";\nconst a = { borderColor: s(theme.colors).line };',
    ),
    1,
  );
  // The stronger colours handed on, where the check cannot see what reads them: refused.
  assert.equal(
    found(
      "claude-screen.tsx",
      "const pick = (s: { line: string }) => s.line;\nconst a = { borderColor: pick(strongerColors(theme.colors)) };",
    ),
    1,
  );
  assert.equal(
    found("claude-screen.tsx", "const s = strongerColors(theme.colors);\nconst a = { borderColor: pick(s) };"),
    1,
  );
  assert.equal(found("claude-screen.tsx", "const s = strongerColors(theme.colors);\nconst a = { s };"), 1);
  assert.equal(found("claude-screen.tsx", "function f() {\n  return strongerColors(theme.colors);\n}"), 1);
  // The edges block counts as the line functions do: its line named in a tab, passed on in a shared file.
  assert.equal(found("connections-page.tsx", 'const a = { ...cardEdge(theme, "strong", "node") };'), 0);
  assert.equal(found("boxes-screen.tsx", 'const a = cardEdge(theme, "paseo");'), 1);
  assert.equal(found("claude-screen.tsx", 'const a = { ...cardEdge(theme, "strong") };'), 1);
  assert.equal(found("claude-screen.tsx", 'const a = { ...cardEdge(theme, "paseo") };'), 0);
  assert.equal(
    found("claude-screen.tsx", 'import { cardEdge as e } from "./edges";\nconst a = { ...e(theme, "strong") };'),
    1,
  );
  assert.equal(found("connections-page.tsx", 'const a = { ...openEdge(theme, "node") };'), 0);
  assert.equal(found("overview.tsx", "const a = { ...openEdge(theme) };"), 1);
  assert.equal(found("visuals.tsx", "const a = cardEdge(theme, lines);"), 0);
  assert.equal(found("visuals.tsx", 'const a = cardEdge(theme, "strong");'), 1);
  // The shared pieces pass the tab's line on and never choose one.
  assert.equal(found("visuals.tsx", "const line = cardLineColor(theme.colors, lines);"), 0);
  assert.equal(found("visuals.tsx", 'const line = cardLineColor(theme.colors, "strong");'), 1);
  assert.equal(found("visuals.tsx", 'const line = cardLineColor(theme.colors, "paseo");'), 1);
});

test("L7: the strong tabs are the import graphs of the Boxes, Connections, Scheduled runs, Messages and threads screens: a file only they import is theirs, one both kinds import is shared", () => {
  // Every client file index.client.tsx imports is a screen or a known piece that is no screen, and every screen is imported.
  const entry = parseSource("index.client.tsx", readFileSync(join(ROOT, "index.client.tsx"), "utf8"));
  const imported = entry.statements
    .filter(ts.isImportDeclaration)
    .map((d) => (d.moduleSpecifier as ts.StringLiteral).text)
    .filter((m) => m.startsWith("./client/"))
    .map((m) => [`${m.slice(2)}.tsx`, `${m.slice(2)}.ts`].find((file) => existsSync(join(ROOT, file)))!);
  assert.deepEqual(
    imported.filter((f) => SCREENS[f] === undefined && !NOT_SCREENS.has(f)),
    [],
  );
  assert.deepEqual(
    Object.keys(SCREENS).filter((f) => !imported.includes(f)),
    [],
  );
  const kinds = lineKinds();
  assert.equal(kinds.get("client/setup-section.tsx"), "strong");
  assert.equal(kinds.get("client/connections-list.ts"), "strong");
  assert.equal(kinds.get("client/sb-runs-screen.tsx"), "strong");
  assert.equal(kinds.get("client/sb-messages-screen.tsx"), "strong");
  assert.equal(kinds.get("client/sb-threads-screen.tsx"), "strong");
  // The Overview's rows read the view models of Scheduled runs, Messages and the threads, and the box list (whose hook
  // reads the Boxes view model's pace), so they are shared.
  assert.equal(kinds.get("client/boxes-view.ts"), "shared");
  assert.equal(kinds.get("client/sb-runs-view.ts"), "shared");
  assert.equal(kinds.get("client/sb-messages-view.ts"), "shared");
  assert.equal(kinds.get("client/sb-threads-view.ts"), "shared");
  assert.equal(kinds.get("client/claude-screen.tsx"), "paseo");
  assert.equal(kinds.get("client/visuals.tsx"), "shared");
  // A new file imported by boxes-screen.tsx alone counts as Boxes: a card in it without the strong line is found.
  const boxes = readFileSync(join(ROOT, "client/boxes-screen.tsx"), "utf8");
  const card =
    'import { AttentionCard } from "./visuals";\nexport const Cards = () => <AttentionCard theme={theme} lines="paseo" />;\n';
  const added = lineKinds(
    new Map([
      ["client/boxes-screen.tsx", `import "./boxes-cards";\n${boxes}`],
      ["client/boxes-cards.tsx", card],
    ]),
  );
  assert.equal(added.get("client/boxes-cards.tsx"), "strong");
  assert.equal(cardLineFindings("boxes-cards.tsx", card, added.get("client/boxes-cards.tsx")!).length, 1);
});

test("L7: the strong card line only in Boxes, Connections, Scheduled runs, Messages and the threads screen, Paseo's border on the plugin's cards in every other tab", async () => {
  const { readdir } = await import("node:fs/promises");
  const files = (await readdir("client", { recursive: true })).filter((file) => /\.tsx?$/.test(file));
  const kinds = lineKinds();
  for (const file of [...Object.keys(SCREENS), "client/visuals.tsx"])
    assert.ok(files.includes(file.slice("client/".length)), file);
  const findings: string[] = [];
  for (const file of files)
    findings.push(
      ...cardLineFindings(
        file,
        readFileSync(join(ROOT, "client", file), "utf8"),
        kinds.get(`client/${file}`) ?? "paseo",
      ),
    );
  assert.deepEqual(findings, []);
});

test("L3, L7: the edges block gives each card the radius and line it had, in every Paseo theme and Interface size: 8 in the tab's line or an opened card's edge, a map node's 18 grown with the text", () => {
  for (const colors of PASEO_THEMES)
    for (let base = UI_BASE.min; base <= UI_BASE.max; base++) {
      const theme = { colors, fontSize: { base } } as PluginTheme;
      const node = typeScale(theme.fontSize).px(18);
      for (const lines of ["strong", "paseo"] as const) {
        const line = cardLineColor(colors, lines);
        assert.deepEqual(cardEdge(theme, lines), { borderWidth: 1, borderRadius: 8, borderColor: line });
        assert.deepEqual(cardEdge(theme, lines, "node"), { borderWidth: 1, borderRadius: node, borderColor: line });
        const inner = { borderTopWidth: 1, borderTopColor: rowLineColor(colors, lines) };
        assert.deepEqual(cardDivider(theme, lines), inner);
      }
      const open = openCardEdge(colors);
      assert.deepEqual(openEdge(theme), { borderWidth: 1, borderRadius: 8, borderColor: open });
      assert.deepEqual(openEdge(theme, "node"), { borderWidth: 1, borderRadius: node, borderColor: open });
      assert.equal(quietTextColor(colors), strongerColors(colors).quietText);
    }
  assert.deepEqual(CORNERS, { chip: { borderRadius: 6 }, field: { borderRadius: 8 } });
});

test("the strong tabs draw no card edge in the theme's border by hand, in any client file they import", () => {
  const graph = new Map([
    ...importGraph("client/boxes-screen.tsx"),
    ...importGraph("client/claude-screen.tsx"),
    ...importGraph("client/connections-page.tsx"),
    ...importGraph("client/sb-runs-screen.tsx"),
    ...importGraph("client/sb-messages-screen.tsx"),
    ...importGraph("client/sb-threads-screen.tsx"),
  ]);
  const files = [...graph.keys()].filter((file) => file.startsWith("client/"));
  // Every client file the two screens reach, however deep, not only the screens and the shared pieces.
  for (const file of [
    "client/boxes-screen.tsx",
    "client/connections-page.tsx",
    "client/sb-runs-screen.tsx",
    "client/sb-messages-screen.tsx",
    "client/sb-threads-screen.tsx",
    "client/visuals.tsx",
    "client/colors.ts",
    "client/claude-screen.tsx",
  ]) {
    assert.ok(files.includes(file), file);
  }
  // None is kept: the text fields, a service chip, the rows Learn More opens and the More panel's hairline take the
  // theme's border as the plugin draws a line (`themeLineColor`, T2).
  const kept: Record<string, number> = {};
  const program = clientProgram();
  const found: Record<string, number> = {};
  for (const file of files) {
    const lines = themeBorders(program, program.getSourceFile(join(ROOT, file))!);
    if (lines.length > 0) found[file] = lines.length;
  }
  assert.deepEqual(found, kept);
});

test("a state word: running in the success colour, not working in the danger colour, stopped and under way quiet; each readable on a card", () => {
  assert.equal(stateWordColor("on", LIGHT), "#355d3f");
  assert.equal(stateWordColor("bad", LIGHT), "#813933");
  assert.equal(stateWordColor("off", LIGHT), "#4d4d4d");
  assert.equal(stateWordColor("busy", LIGHT), "#4d4d4d");
  for (const colors of PASEO_THEMES) {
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
      for (const base of [colors.surface0, colors.surface1])
        assert.ok(ratio(fill, base) >= 3, `${fill} on ${base}: ${ratio(fill, base).toFixed(2)}:1`);
    }
  }
});

test("an account's mark: each of the first six accounts has a colour of its own, then the colours repeat", () => {
  for (const colors of LIGHT_AND_DARK) {
    const fills = [0, 1, 2, 3, 4, 5].map((slot) => markColors(slot, colors).fill);
    assert.equal(new Set(fills).size, 6);
    assert.deepEqual(markColors(6, colors), markColors(0, colors));
  }
  assert.notDeepEqual(markColors(0, PASEO_LIGHT), markColors(0, PASEO_DARK));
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
    assert.ok(ratio(faint, card) < ratio(cardLineColor(colors, "strong"), card), `faint ${faint} weaker than a line`);
    // In a light theme darker (T2), as far as the marks below still stand apart from it.
    if (!darkTheme(colors)) assert.ok(ratio(faint, card) >= 1.6, `faint ${faint}: ${ratio(faint, card).toFixed(2)}:1`);
    // Strong: reads like text on the card, and far from the faint ones beside it.
    assert.ok(ratio(strong, card) >= 4.5, `strong ${strong} on ${card}`);
    assert.ok(
      ratio(strong, faint) >= 4.5,
      `strong ${strong} against faint ${faint}: ${ratio(strong, faint).toFixed(2)}:1`,
    );
    // An account's strong line, in its mark's colour: 3:1 or more on the card (a graphic, not text), and apart from
    // the faint lines.
    for (let slot = 0; slot < 6; slot++) {
      const { fill } = markColors(slot, colors);
      assert.ok(ratio(fill, card) >= 3, `mark ${slot} ${fill} on ${card}: ${ratio(fill, card).toFixed(2)}:1`);
      assert.ok(
        ratio(fill, faint) >= 2.5,
        `mark ${slot} ${fill} against faint ${faint}: ${ratio(fill, faint).toFixed(2)}:1`,
      );
    }
  }
});

// T1: one colour parser for every theme colour, whatever CSS form Paseo hands it in.
test("T1: the colour parser reads #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(), and paints a colour with alpha over the surface below", () => {
  assert.equal(opaque("#abc", "#000000"), "#aabbcc");
  assert.equal(opaque("#fff8", "#000000"), "#888888");
  assert.equal(opaque("#AABBCC", "#000000"), "#aabbcc");
  assert.equal(opaque("#ffffff80", "#000000"), "#808080");
  assert.equal(opaque("#ffffff00", "#123456"), "#123456");
  assert.equal(opaque("rgb(62, 112, 74)", "#000000"), "#3e704a");
  assert.equal(opaque("rgb(62,112,74)", "#000000"), "#3e704a");
  assert.equal(opaque("RGBA(62, 112, 74, 1)", "#000000"), "#3e704a");
  assert.equal(opaque(" rgb(62 112 74 / 50%) ", "#ffffff"), "#9fb8a5");
  // Paseo 0.21.2's derived borders of its default dark and light theme, on their base surface.
  assert.equal(opaque("rgba(250, 250, 250, 0.035)", "#181B1A"), "#202322");
  assert.equal(opaque("rgba(26, 26, 30, 0.063)", "#ffffff"), "#f1f1f1");
  // An opaque colour needs no surface; a surface that cannot be read or is itself see-through leaves alpha unknown.
  assert.equal(opaque("#000000", "var(--page)"), "#000000");
  assert.equal(opaque("rgba(0, 0, 0, 0.5)", "var(--page)"), "rgba(0, 0, 0, 0.5)");
  assert.equal(opaque("rgba(0, 0, 0, 0.5)", "rgba(255, 255, 255, 0.5)"), "rgba(0, 0, 0, 0.5)");
  // Luminance and the dark-theme test read every form too.
  assert.equal(luminance("rgb(255, 255, 255)"), 1);
  assert.equal(luminance("rgba(255, 255, 255, 0.5)", "#000000"), luminance("#808080"));
  assert.equal(darkTheme({ ...LIGHT, surface0: "rgb(24, 27, 26)" }), true);
  assert.equal(darkTheme({ ...LIGHT, surface0: "#000" }), true);
});

test("T1: a colour the parser cannot read stays as it is, and nothing throws", () => {
  const garbage = [
    "",
    "white",
    "transparent",
    "#12",
    "#12345",
    "#1234567",
    "#gggggg",
    "rgb(1, 2)",
    "rgba(1, 2, 3, 0.5, 1)",
    "rgb(256, 0, 0)",
    "rgb(-1, 0, 0)",
    "rgba(0, 0, 0, 1.5)",
    "rgba(0, 0, 0, 101%)",
    "rgb(1, 2, 3",
    "rgb(1,, 2, 3)",
    "rgb(1 2, 3)",
    "rgb(NaN, 1, 2)",
    "hsl(0, 0%, 0%)",
    "var(--line)",
    "rgb(1, 2, 3) x",
  ];
  for (const color of garbage) {
    assert.equal(opaque(color, "#ffffff"), color, color);
    assert.equal(mix(color, "#000000", 0.5, "#ffffff"), color, color);
    assert.equal(mix("#ffffff", color, 0.5, "#ffffff"), "#ffffff", color);
    assert.ok(Number.isNaN(luminance(color, "#ffffff")), color);
    assert.equal(darkTheme({ ...PASEO_DARK, surface0: color }), false, color);
    const stronger = strongerColors({ ...PASEO_DARK, border: color });
    assert.deepEqual([stronger.line, mapLineColors({ ...PASEO_DARK, border: color }).faint], [color, color]);
    assert.equal(buttonColors("side", { ...PASEO_DARK, surface2: color }).fill, color);
    assert.deepEqual(pillColors("success", { ...PASEO_DARK, statusSuccess: color }).fill, PASEO_DARK.surface2, color);
  }
});

// Code that reads or builds a colour by hand: hex digits read or written, a hex digit class, a pattern for rgb() and
// rgba(), an alpha byte put after a colour, a colour written out or put together in a string, a CSS colour function in
// a string, and a theme colour (`colors.border`, `colors?.border`, `colors["border"]`) compared, indexed, tested with a
// pattern, taken apart as text or its parts read. A theme colour first put into a name of its own
// (`const { border } = theme.colors`) is beyond a check by text; the destructured names are handed on as they are.
const THEME_KEYS = String.raw`surface\d|border|foreground(?:Muted)?|accent(?:Foreground)?|status(?:Success|Warning|Danger)`;
const THEME_KEY = String.raw`colors\s*(?:\??\.\s*(?:${THEME_KEYS})\b|\??\.?\[\s*["'${"`"}](?:${THEME_KEYS})["'${"`"}]\s*\])`;
const BY_HAND: RegExp[] = [
  /parseInt\(.*,\s*16\s*\)/,
  /toString\(\s*16\s*\)/,
  /\[[^\]\n]*a-f[^\]\n]*\]/i,
  /["'`]0x/i,
  /rgba?\??\\\(/,
  /\$\{[^}]*\}[0-9a-f]{2}(?![0-9a-z])/i,
  /\+\s*["'`][0-9a-f]{2}["'`]/i,
  /["'`]#[0-9a-f]{0,8}["'`]/i,
  /#\$\{/,
  /["'`]\s*(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i,
  new RegExp(String.raw`${THEME_KEY}\s*(?:\??\.\s*\w+|\[|[!=]==?|\+|\}\s*\$\{)`),
  new RegExp(String.raw`(?:[!=]==?|\+|\.(?:test|exec)\()\s*(?:\w+\s*\??\.\s*)*${THEME_KEY}`),
];
const byHand = (code: string) => BY_HAND.some((pattern) => pattern.test(code));

test("T1: the source check knows every way a colour is read or built by hand, and leaves colours handed on as they are", () => {
  const caught = [
    "const n = parseInt(hex.slice(1, 3), 16);",
    "const pair = c.toString(16);",
    "const HEX = /^#[0-9a-f]{6}$/;",
    "const RGB = /^rgba?\\(/;",
    // The shape the class came from: an alpha byte after a theme colour (`rgba(...)29` on Paseo 0.21).
    "const fill = `${theme.colors.statusSuccess}29`;",
    "const fill = `${colors.statusSuccess}1f`;",
    'const tint = colors.accent + "33";',
    "const shadow = `rgba(0, 0, 0, ${alpha})`;",
    'const shadow = "rgb(0 0 0 / 20%)";',
    'const dark = colors.surface0 === "#000000";',
    'const dark = "#000" == theme.colors.surface0;',
    "const flat = colors.border.slice(0, 7);",
    'const translucent = border.startsWith("rgba(");',
    'const hex = border.startsWith("#");',
    "const first = colors.border[0];",
    "const same = line !== theme.colors.border;",
    'const edge = colors.border + "";',
    // A hex-only test before reading, the other shape the class came from, and a colour's length or form tested.
    "const isHex = /^#/.test(theme.colors.border);",
    "const flat = theme.colors.border.length === 7;",
    "const translucent = colors.border.length > 7;",
    "const flat = colors?.border.slice(0, 7);",
    "const flat = theme.colors?.border?.slice(0, 7);",
    'const flat = theme.colors["border"].slice(0, 7);',
    // A colour built from parts, an alpha byte from a constant, hex digits read another way.
    "const css = `#${hex}`;",
    "const fill = `${colors.accent}${TINT}`;",
    "const HEX = /^#[\\da-f]{6}$/i;",
    "const HEX = /^#[a-f\\d]{6}$/i;",
    'const n = Number("0x" + pair);',
  ];
  const handedOn = [
    "<View style={{ borderColor: colors.border, backgroundColor: theme.colors.surface1 }} />",
    'const quiet = colors.fill === "transparent";',
    "const edge = cardLineColor(theme.colors, strong);",
    "const { line } = strongerColors(theme.colors);",
    "const label = `${count} boxes`;",
    "const edge = `1px solid ${colors.border}`;",
    "const { foreground, surface0, border } = theme.colors;",
    "<Line stroke={border} fill={colors?.surface1} />",
    "const anchor = `/settings#section-${id}`;",
    "const mixed = mix(colors.border, colors.foreground, 0.12);",
    "const key = `${project}:${box}`;",
  ];
  assert.deepEqual(
    caught.filter((code) => !byHand(code)),
    [],
  );
  assert.deepEqual(handedOn.filter(byHand), []);
});

test("T1: one reader of theme colours: no file of the app but client/colors.ts parses or builds a colour by hand", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const files = [...(await readdir("client")).map((file) => `client/${file}`), "index.client.tsx"].filter(
    (file) => file !== "client/colors.ts",
  );
  for (const file of files) {
    const code = await readFile(file, "utf8");
    for (const pattern of BY_HAND)
      assert.doesNotMatch(code, pattern, `${file} reads or builds colours itself; use client/colors.ts`);
  }
});

test("T1: a theme value that is not a string (a host breaking its type) counts as a colour that cannot be read, and nothing throws", () => {
  for (const value of [undefined, null, 0, {}]) {
    const own = { border: value, surface0: value, surface2: value, statusSuccess: value };
    const broken = { ...PASEO_DARK, ...own } as unknown as Colors;
    assert.equal(darkTheme(broken), false);
    assert.equal(strongerColors(broken).line, value);
    assert.equal(mapLineColors(broken).faint, value);
    assert.equal(pillColors("success", broken).text, value);
    assert.equal(buttonColors("side", broken).fill, value);
    assert.equal(stateWordColor("on", broken), broken.statusSuccess);
    assert.deepEqual(markColors(0, broken), markColors(0, PASEO_LIGHT));
    assert.equal(opaque(value as unknown as string, "#ffffff"), value);
    assert.equal(mix(value as unknown as string, "#000000", 0.5), value);
    assert.equal(mix("#ffffff", value as unknown as string, 0.5), "#ffffff");
    assert.ok(Number.isNaN(luminance(value as unknown as string)));
  }
});

// A theme another plugin contributes (Paseo's `addTheme`, `plugins/themes/` in its app): its colours are checked by
// `HexColorSchema` (`#rgb`, `#rrggbb`, `#rrggbbaa`), so the base surface itself may have alpha.
const CONTRIBUTED_DARK: Colors = {
  surface0: "#1e1e2ef2",
  surface1: "#181825",
  surface2: "#313244",
  border: "#ffffff14",
  foreground: "#cdd6f4",
  foregroundMuted: "#a6adc8",
  accent: "#cba6f7",
  accentForeground: "#1e1e2e",
  ...DARK_STATUS,
};
const CONTRIBUTED_LIGHT: Colors = { ...PASEO_LIGHT, surface0: "#fffffff0", border: "#0000001a" };

test("T1: a contributed theme whose base surface has alpha counts by the surface's own colour, since what lies under the page is unknown", () => {
  assert.equal(darkTheme(CONTRIBUTED_DARK), true);
  assert.equal(darkTheme(CONTRIBUTED_LIGHT), false);
  assert.equal(markColors(0, CONTRIBUTED_DARK).text, "#111111");
  for (const colors of [CONTRIBUTED_DARK, CONTRIBUTED_LIGHT]) {
    const { quietText, line } = strongerColors(colors);
    const { faint } = mapLineColors(colors);
    const { fill } = buttonColors("side", colors);
    const card = colors.surface1;
    for (const color of [quietText, line, faint, fill, stateWordColor("on", colors)])
      assert.match(color, /^#[0-9a-f]{6}$/);
    assert.ok(ratio(line, card) >= 1.4, `line ${line} on ${card}: ${ratio(line, card).toFixed(2)}:1`);
    assert.ok(ratio(fill, card) >= 1.15, `grey button ${fill} on ${card}: ${ratio(fill, card).toFixed(2)}:1`);
    assert.ok(ratio(faint, card) < ratio(line, card), `faint ${faint} on ${card}: ${ratio(faint, card).toFixed(2)}:1`);
    assert.notEqual(pillColors("success", colors).border, colors.border);
  }
});

// Property tests with their own seed: FC_SEED and FC_RUNS (docs/invariants.md).
const params = propertyOptions({ seed: 20261216, numRuns: 400 });
const channel = fc.integer({ min: 0, max: 255 });
const hexOf = (rgb: number[]) => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
const surface = fc.tuple(channel, channel, channel);
// Painted the way a browser composes a see-through colour over an opaque one, rounded to whole channels.
const painted = (rgb: number[], alpha: number, under: number[]) =>
  hexOf(rgb.map((c, i) => Math.round(alpha * c + (1 - alpha) * under[i]!)));

test("T1: random colours with alpha over random surfaces: painted channel by channel, the same in every form, and measured and mixed as painted", () => {
  fc.assert(
    fc.property(
      surface,
      surface,
      fc.integer({ min: 0, max: 1000 }),
      channel,
      fc.boolean(),
      (rgb, under, thousandths, alphaByte, upper) => {
        const base = hexOf(under);
        const alpha = thousandths / 1000;
        const functional = `rgba(${rgb.join(", ")}, ${alpha})`;
        const expected = painted(rgb, alpha, under);
        assert.equal(opaque(functional, base), expected);
        let hex = `${hexOf(rgb)}${alphaByte.toString(16).padStart(2, "0")}`;
        if (upper) hex = hex.toUpperCase();
        assert.equal(opaque(hex, upper ? base.toUpperCase() : base), painted(rgb, alphaByte / 255, under));
        assert.equal(
          opaque(`rgb(${rgb.join(" ")} / ${thousandths / 10}%)`, base),
          painted(rgb, thousandths / 10 / 100, under),
        );
        for (const color of [functional, hex]) {
          const solid = opaque(color, base);
          assert.match(solid, /^#[0-9a-f]{6}$/);
          assert.equal(luminance(color, base), luminance(solid));
          assert.equal(mix(color, "#000000", 0, base), solid);
          // Each channel lies between the colour's and the surface's.
          solid
            .slice(1)
            .match(/../g)!
            .forEach((pair, i) => {
              const c = parseInt(pair, 16);
              assert.ok(
                c >= Math.min(rgb[i]!, under[i]!) && c <= Math.max(rgb[i]!, under[i]!),
                `${color} over ${base}: ${solid}`,
              );
            });
        }
      },
    ),
    params,
  );
});

test("T1: any text given as a colour comes back unchanged or as a six-digit hex colour, never an error", () => {
  const text = fc.oneof(
    fc.string(),
    fc
      .tuple(
        fc.constantFrom("#", "rgb(", "rgba(", "RGB(", "rgba( "),
        fc.string({ unit: fc.constantFrom(..."0123456789abcdefABCDEF ,./%()-e+") }),
      )
      .map(([a, b]) => a + b),
  );
  fc.assert(
    fc.property(text, text, (color, under) => {
      const solid = opaque(color, under);
      assert.ok(
        solid === color || /^#[0-9a-f]{6}$/.test(solid),
        `${JSON.stringify(color)} over ${JSON.stringify(under)}: ${solid}`,
      );
      const theme = { ...PASEO_DARK, border: color, surface0: under };
      for (const value of [...Object.values(strongerColors(theme)), mapLineColors(theme).faint]) {
        assert.ok(value === color || /^#[0-9a-f]{6}$/.test(value), value);
      }
      darkTheme(theme);
      luminance(color, under);
    }),
    params,
  );
});

test("T3: a main button's label reads at 4.5:1 or more on its fill for any accent and any opaque label, the fill kept where the label already reads, else moved toward black under a light label and toward white under a dark one", () => {
  // The accent with or without alpha, as a contributed theme may give it; the label opaque.
  const accent = fc.oneof(
    surface.map(hexOf),
    fc.tuple(surface, channel).map(([rgb, a]) => `${hexOf(rgb)}${a.toString(16).padStart(2, "0")}`),
  );
  fc.assert(
    fc.property(accent, surface.map(hexOf), surface, (accent, label, under) => {
      const colors = { ...PASEO_DARK, surface0: hexOf(under), accent, accentForeground: label };
      const { text, fill } = buttonColors("main", colors);
      assert.equal(text, label);
      const before = ratio(label, opaque(accent, colors.surface0));
      const after = ratio(label, opaque(fill, colors.surface0));
      assert.ok(after >= 4.5, `${label} on ${accent} over ${colors.surface0}: ${fill} ${after.toFixed(2)}:1`);
      if (before >= 4.5) assert.equal(fill, accent);
      else
        assert.equal(
          luminance(label) > luminance(fill),
          ratio(label, "#000000") > ratio(label, "#ffffff"),
          `${label} on ${fill}`,
        );
    }),
    params,
  );
});

test("T3: a label with alpha that cannot read at 4.5:1 on any fill keeps the theme's fill, so a danger button stays red", () => {
  // A contributed theme's accentForeground is its background, and a dark theme's danger label is its surface0; both
  // may carry alpha. Painted over black or white, #1e1e2e80 reads at most 3.25:1 and #1e1e2e40 at most 1.69:1.
  for (const label of ["#1e1e2e80", "#1e1e2e40", "#80808080"]) {
    const colors: Colors = {
      ...PASEO_DARK,
      surface0: label,
      accentForeground: label,
      accent: "#cba6f7",
      statusDanger: "#d8847b",
    };
    assert.ok(Math.max(ratio(label, "#000000"), ratio(label, "#ffffff")) < 4.5, label);
    assert.deepEqual(buttonColors("main", colors), { text: label, fill: colors.accent, border: colors.accent });
    assert.deepEqual(buttonColors("delete", colors), {
      text: label,
      fill: colors.statusDanger,
      border: colors.statusDanger,
    });
  }
});

test("T3: for any label with alpha, the fill is moved only when that makes the label read at 4.5:1, else it stays the theme's", () => {
  const label = fc.tuple(surface, channel).map(([rgb, a]) => `${hexOf(rgb)}${a.toString(16).padStart(2, "0")}`);
  fc.assert(
    fc.property(surface.map(hexOf), label, surface.map(hexOf), (accent, label, under) => {
      const colors = { ...PASEO_DARK, surface0: under, accent, accentForeground: label };
      const { text, fill } = buttonColors("main", colors);
      assert.equal(text, label);
      const reachable = Math.max(ratio(label, "#000000"), ratio(label, "#ffffff")) >= 4.5;
      if (ratio(label, accent) >= 4.5 || !reachable) assert.equal(fill, accent, `${label} on ${accent}: ${fill}`);
      else assert.ok(ratio(label, fill) >= 4.5, `${label} on ${accent}: ${fill} ${ratio(label, fill).toFixed(2)}:1`);
    }),
    params,
  );
});

// T2: the plugin's own lines in Paseo 0.21.2's themes, whose borders are rgba() colours.
test("T2: in each of Paseo 0.21.2's themes the card lines and the faint lines are mixed from the real border and reach their targets", () => {
  assert.deepEqual(PASEO_THEMES_0_21.map(darkTheme), [false, true, true, true, true, true, true, true]);
  for (const colors of PASEO_THEMES_0_21) {
    const { line } = strongerColors(colors);
    const { faint } = mapLineColors(colors);
    const card = colors.surface1;
    for (const color of [line, faint]) {
      assert.match(color, /^#[0-9a-f]{6}$/);
      assert.notEqual(color, colors.border);
      assert.notEqual(color, opaque(colors.border, colors.surface0), `${color} is the border itself`);
    }
    const border = ratio(colors.border, card);
    assert.ok(
      ratio(line, card) >= 1.4 && ratio(line, card) > border,
      `line ${line} on ${card}: ${ratio(line, card).toFixed(2)}:1`,
    );
    assert.ok(
      ratio(faint, card) >= 1.15 && ratio(faint, card) < ratio(line, card),
      `faint ${faint} on ${card}: ${ratio(faint, card).toFixed(2)}:1`,
    );
    assert.equal(cardLineColor(colors, "strong"), line);
    assert.equal(faintLineColor(colors), faint);
  }
});

test("T2: in Paseo 0.20.3's dark themes the fixed share alone reaches the floor, so the card lines look as before", () => {
  for (const colors of PASEO_THEMES_0_20.filter(darkTheme)) {
    const { line } = strongerColors(colors);
    assert.equal(line, mix(colors.border, colors.foreground, 0.12, colors.surface0), `line on ${colors.surface0}`);
  }
});

test("T4: every colour written in client/colors.ts is one of the plugin's own, each named with its reason: the accounts' marks and their letters, the switch's thumb and its shadow, the line of a route that does not work", () => {
  const OWN = ["MARKS", "MARK_LETTERS", "THUMB_OFF", "THUMB_SHADOW", "WARNING_LINES"];
  const file = "client/colors.ts";
  const source = parseSource(file, readFileSync(join(ROOT, file), "utf8"));
  // A colour: a hex colour, or a CSS colour function, anywhere in a string.
  const colour = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i;
  const stray: string[] = [];
  const owned = new Set<string>();
  for (const node of nodesIn(source)) {
    if (!(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) || !colour.test(node.text)) continue;
    let up: ts.Node = node;
    while (!ts.isSourceFile(up.parent) && !(ts.isVariableDeclaration(up) && ts.isIdentifier(up.name))) up = up.parent;
    const name = ts.isVariableDeclaration(up) && ts.isIdentifier(up.name) ? up.name.text : null;
    // A colour stands in the declaration of one of the own colours, at the top of the module, never in a function.
    if (name !== null && OWN.includes(name) && ts.isSourceFile(up.parent.parent.parent)) owned.add(name);
    else stray.push(`${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`);
  }
  assert.deepEqual(stray, []);
  assert.deepEqual([...owned].sort(), [...OWN].sort());
});

/**
 * Every colour `client/colors.ts` gives for `colors`, by the call that gives it: what the dark themes are held to (T2).
 */
function colorSheet(colors: Colors): Record<string, unknown> {
  const tones: Tone[] = ["success", "warning", "danger", "muted", "pending", "active"];
  const dots = ["on", "off", "bad"] as const;
  const sheet: Record<string, unknown> = {
    strongerColors: strongerColors(colors),
    quietTextColor: quietTextColor(colors),
    segmentTrack: segmentTrack(colors),
    openCardEdge: openCardEdge(colors),
    mapLineColors: mapLineColors(colors),
  };
  for (const tone of tones) {
    sheet[`pillColors ${tone}`] = pillColors(tone, colors);
    for (const strong of [false, true])
      sheet[`routeLineColor ${tone} ${strong}`] = routeLineColor(tone, strong, colors);
  }
  for (const tone of ["ok", "warning", "danger", "default"] as const)
    sheet[`meterColor ${tone}`] = meterColor(tone, colors);
  for (const kind of ["main", "side", "delete"] as const)
    for (const disabled of [false, true])
      sheet[`buttonColors ${kind} ${disabled}`] = buttonColors(kind, colors, disabled);
  for (const shape of ["tile", "segment"] as const)
    for (const chosen of [false, true])
      sheet[`selectionColors ${shape} ${chosen}`] = selectionColors(shape, chosen, colors);
  for (const on of [false, true]) sheet[`switchColors ${on}`] = switchColors(on, colors);
  for (const dot of dots) sheet[`dotColor ${dot}`] = dotColor(dot, colors);
  for (const dot of [...dots, "busy"] as const) sheet[`stateWordColor ${dot}`] = stateWordColor(dot, colors);
  for (const lines of ["strong", "paseo"] as const) sheet[`cardLineColor ${lines}`] = cardLineColor(colors, lines);
  for (let slot = 0; slot < 6; slot++) {
    sheet[`markColors ${slot}`] = markColors(slot, colors);
    sheet[`accountLineColor ${slot}`] = accountLineColor(slot, colors);
  }
  return sheet;
}

test("T2: in every dark Paseo theme each colour of client/colors.ts is the one it was before the light theme got more contrast", () => {
  // test/fixtures/dark-theme-colors.json holds `colorSheet` of each dark built-in theme as main gave it at 0242c64;
  // newer are the grey button's (framed there), and with it the frame's colour is gone from the stronger ones, and the
  // muted, pending and active pills', a tint without an edge as the others' (L17), and the line of a route that does not work.
  const before = JSON.parse(readFileSync(join(ROOT, "test/fixtures/dark-theme-colors.json"), "utf8")) as unknown[];
  const dark = PASEO_THEMES.filter(darkTheme);
  assert.equal(before.length, dark.length);
  dark.forEach((colors, i) => assert.deepEqual(colorSheet(colors), before[i], `dark theme ${i}`));
  // The views drew the muted text and the border straight from the theme, and a locked line at 0.6.
  for (const colors of dark) {
    assert.equal(mutedTextColor(colors), colors.foregroundMuted);
    assert.equal(themeLineColor(colors), colors.border);
    assert.deepEqual(dimmedOpacity(colors), { words: 0.6, pill: 0.6 });
  }
});

const LIGHT_THEMES = PASEO_THEMES.filter((colors) => !darkTheme(colors));

test("T2: in every light Paseo theme the plugin's quiet text reads at 7:1 or more on the page, a card and the raised surface, and its lines at 3:1 or more on a card", () => {
  assert.equal(LIGHT_THEMES.length, 2);
  for (const colors of LIGHT_THEMES) {
    const quiet = {
      quietText: strongerColors(colors).quietText,
      quietTextColor: quietTextColor(colors),
      mutedTextColor: mutedTextColor(colors),
      "muted pill": pillColors("muted", colors).text,
      "state off": stateWordColor("off", colors),
      "state busy": stateWordColor("busy", colors),
    };
    for (const [what, color] of Object.entries(quiet))
      for (const base of [colors.surface0, colors.surface1, colors.surface2])
        assert.ok(ratio(color, base) >= 7, `${what} ${color} on ${base}: ${ratio(color, base).toFixed(2)}:1`);
    // A muted pill's word stands on the pill's own tint, wherever the pill is.
    const pill = pillColors("muted", colors);
    for (const base of [colors.surface0, colors.surface1, colors.surface2]) {
      const fill = opaque(pill.fill, base);
      assert.ok(ratio(pill.text, fill) >= 7, `${pill.text} on ${fill}: ${ratio(pill.text, fill).toFixed(2)}:1`);
    }
    const card = colors.surface1;
    const lines = {
      line: strongerColors(colors).line,
      "strong tab": cardLineColor(colors, "strong"),
      "paseo tab": cardLineColor(colors, "paseo"),
      themeLineColor: themeLineColor(colors),
      "unchosen tile": selectionColors("tile", false, colors).edge,
      "route that does not work": routeLineColor("warning", true, colors),
    };
    for (const [what, color] of Object.entries(lines))
      assert.ok(ratio(color, card) >= 3, `${what} ${color} on ${card}: ${ratio(color, card).toFixed(2)}:1`);
  }
});

test("T2: a locked line, drawn dimmed, still reads in every light Paseo theme: its quiet text and its title at 4.5:1 or more on the page, a card and the raised surface, its pill's word on the page and a card, where a pill stands", () => {
  // `TickRow` in client/connections-sheet.tsx dims its parts, never the whole line with its pill.
  const row = component("TickRow", "connections-sheet.tsx");
  assert.deepEqual(row.match(/opacity: [\w.]+/g), [
    "opacity: dimmed.words",
    "opacity: dimmed.words",
    "opacity: dimmed.pill",
  ]);
  for (const colors of LIGHT_THEMES) {
    const { words: opacity, pill: pillOpacity } = dimmedOpacity(colors);
    assert.ok(opacity > 0 && opacity < 1, `${opacity}`);
    for (const tone of ["success", "warning", "danger", "muted", "pending", "active"] as const) {
      const pill = pillColors(tone, colors);
      for (const base of [colors.surface0, colors.surface1]) {
        const fill = opaque(pill.fill, base);
        const contrast = ratio(mix(base, pill.text, pillOpacity), mix(base, fill, pillOpacity));
        assert.ok(contrast >= 4.5, `${tone} pill at ${pillOpacity} on ${base}: ${contrast.toFixed(2)}:1`);
      }
    }
    for (const text of [strongerColors(colors).quietText, mutedTextColor(colors), colors.foreground])
      for (const base of [colors.surface0, colors.surface1, colors.surface2]) {
        const shown = mix(base, text, opacity, colors.surface0);
        assert.ok(ratio(shown, base) >= 4.5, `${text} at ${opacity} on ${base}: ${ratio(shown, base).toFixed(2)}:1`);
      }
  }
});

/** The lines of a source where a colour style or prop takes the theme's muted text or border (`themeColorsAt`). */
function quietByHand(program: ts.Program, file: ts.SourceFile): number[] {
  return themeColorsAt(program, file, /(?:^c|C)olor$/, new Set(["foregroundMuted", "border"]));
}

test("T2: the quiet-by-hand check finds the theme's muted text and border on a colour style or prop, and not what client/colors.ts gives", () => {
  const head = [
    'import type { PluginTheme } from "@getpaseo/plugin";',
    'import { mutedTextColor, themeLineColor } from "./colors";',
    "declare const theme: PluginTheme;",
    "",
  ].join("\n");
  const cases: [string, number][] = [
    ["export const a = { color: theme.colors.foregroundMuted };", 1],
    ["export const a = { placeholderTextColor: theme.colors.foregroundMuted };", 1],
    ["const { border } = theme.colors;\nexport const a = { borderTopColor: border };", 1],
    ['export const a = (colors: PluginTheme["colors"]) => ({ borderColor: colors.border });', 1],
    ["export const a = { color: mutedTextColor(theme.colors), borderColor: themeLineColor(theme.colors) };", 0],
    ["export const a = { backgroundColor: theme.colors.surface2, color: theme.colors.foreground };", 0],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `b156-case-${i}.tsx`), head + body] as const);
  const program = clientProgram(new Map(files));
  files.forEach(([path], i) =>
    assert.equal(quietByHand(program, program.getSourceFile(path)!).length, cases[i]![1], cases[i]![0]),
  );
});

test("T2: no client file but client/colors.ts draws text or a line in the theme's muted text or border: the views take mutedTextColor, quietTextColor, themeLineColor or a building block", () => {
  const program = clientProgram();
  const found: Record<string, number[]> = {};
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(CLIENT) || file.fileName === join(CLIENT, "colors.ts")) continue;
    const lines = quietByHand(program, file);
    if (lines.length > 0) found[file.fileName.slice(ROOT.length + 1)] = lines;
  }
  assert.deepEqual(found, {});
});
