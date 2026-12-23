import type { PluginTheme } from "@getpaseo/plugin";

/**
 * The colours of status pills and meters, from Paseo's theme only, as Paseo's own status badges
 * are drawn; ported from Switchboard's. Pure, for the tests.
 */

/**
 * A pill's colour family, each on a tint of its colour without an edge: `success`, `warning` and `danger` in their
 * status colour, `muted` (off, waiting, unknown) in the quiet text's, `pending` (begun, not finished) in the warning's,
 * `active` (at work) in the text's.
 */
export type Tone = "success" | "warning" | "danger" | "muted" | "pending" | "active";

export type Colors = PluginTheme["colors"];

const TONE_ICONS: Record<Tone, string> = {
  success: "CircleCheck",
  warning: "CircleAlert",
  danger: "CircleX",
  muted: "CircleDashed",
  pending: "CircleDotDashed",
  active: "Activity",
};

/*
 * The one reader of theme colours. Paseo hands plugins its theme colours as CSS strings, and their form
 * changes between versions: up to 0.20 all six-digit hex, from 0.21 the built-in themes' `border` an
 * `rgba()` colour (translucent, derived from the text colour), and a theme another plugin contributes
 * may give any colour alpha (`#rrggbbaa`). Every function here reads colours through `solid`; no other
 * code in `client/` parses, builds or compares a colour by hand.
 */

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUMBER = String.raw`(\d+(?:\.\d+)?|\.\d+)`;
// `rgb(1, 2, 3)`, `rgba(1, 2, 3, 0.5)` and `rgb(1 2 3 / 50%)`; channels as numbers, alpha as a number or a percentage.
const COMMAS = new RegExp(
  String.raw`^rgba?\(\s*${NUMBER}\s*,\s*${NUMBER}\s*,\s*${NUMBER}\s*(?:,\s*${NUMBER}(%?)\s*)?\)$`,
  "i",
);
const SPACES = new RegExp(
  String.raw`^rgba?\(\s*${NUMBER}\s+${NUMBER}\s+${NUMBER}\s*(?:\/\s*${NUMBER}(%?)\s*)?\)$`,
  "i",
);

/**
 * A colour's red, green and blue (0 to 255) and its alpha (0 to 1); null when it is in no form read here,
 * or not a string at all (a host that breaks its type).
 */
function parse(color: unknown): { rgb: number[]; alpha: number } | null {
  if (typeof color !== "string") return null;
  const text = color.trim();
  const hex = HEX.exec(text);
  if (hex) {
    const digits = hex[1]!.length <= 4 ? [...hex[1]!].map((d) => d + d).join("") : hex[1]!;
    const bytes = digits.match(/../g)!.map((pair) => parseInt(pair, 16));
    return { rgb: bytes.slice(0, 3), alpha: bytes.length === 4 ? bytes[3]! / 255 : 1 };
  }
  const call = COMMAS.exec(text) ?? SPACES.exec(text);
  if (!call) return null;
  const rgb = call.slice(1, 4).map(Number);
  const alpha = call[4] === undefined ? 1 : Number(call[4]) / (call[5] ? 100 : 1);
  return rgb.every((c) => c <= 255) && alpha <= 1 ? { rgb, alpha } : null;
}

/**
 * The colour as it shows, in whole channels: one with alpha painted over `under`, the surface it sits
 * on. Null when either cannot be read, or when the colour has alpha and `under` is missing or has
 * alpha itself, since what shows through is then unknown.
 */
function solid(color: string, under?: string): number[] | null {
  const read = parse(color);
  if (!read) return null;
  if (read.alpha === 1) return read.rgb.map(Math.round);
  const base = under === undefined ? null : parse(under);
  if (!base || base.alpha !== 1) return null;
  return read.rgb.map((c, i) => Math.round(read.alpha * c + (1 - read.alpha) * base.rgb[i]!));
}

function hexOf(rgb: number[]): string {
  return `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** `color` in any form read here, as the six-digit hex colour it shows as over `under`; `color` as is when it cannot be read. */
export function opaque(color: string, under: string): string {
  const rgb = solid(color, under);
  return rgb ? hexOf(rgb) : color;
}

function luminanceOf(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Relative luminance (WCAG) of a colour, painted over `under` when it has alpha; NaN when it cannot be read. */
export function luminance(color: string, under?: string): number {
  const rgb = solid(color, under);
  return rgb ? luminanceOf(rgb) : NaN;
}

function contrast(a: number[], b: number[]): number {
  const [x, y] = [luminanceOf(a), luminanceOf(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * The base surface (`surface0`), the one every other colour sits on, as six-digit hex. A theme another plugin
 * contributes may give it alpha; what lies under the page is unknown to a plugin, so the surface counts by its own
 * colour, alpha dropped. `surface0` as is when it cannot be read.
 */
function ground(colors: Colors): string {
  const read = parse(colors.surface0);
  return read ? hexOf(read.rgb.map(Math.round)) : colors.surface0;
}

/** Whether the theme is dark, told by its base surface; a surface that cannot be read counts as light. */
export function darkTheme(colors: Colors): boolean {
  const surface = solid(ground(colors));
  return surface !== null && luminanceOf(surface) < 0.2;
}

/**
 * The colours and icon of a pill of `tone`; its text reads at `LABEL_FLOOR`:1 on its fill on a card (`legible`), a muted
 * one's in a light theme as all quiet text there (`LIGHT_FLOORS.quietText`), also on the raised surface.
 */
export function pillColors(tone: Tone, colors: Colors): { text: string; fill: string; border: string; icon: string } {
  const icon = TONE_ICONS[tone];
  const border = "transparent";
  const own = {
    success: colors.statusSuccess,
    warning: colors.statusWarning,
    danger: colors.statusDanger,
    muted: quietTextColor(colors),
    pending: colors.statusWarning,
    // Paseo's accent is too dark for text in its dark theme, and plugins get no brighter one.
    active: colors.foreground,
  }[tone];
  const shown = solid(own, ground(colors));
  if (!shown) return { text: own, fill: colors.surface2, border, icon };
  const dark = darkTheme(colors);
  const fill = `${hexOf(shown)}${dark ? "29" : "1f"}`;
  const text =
    tone === "muted" && !dark
      ? legible(own, fill, colors, LIGHT_FLOORS.quietText, [colors.surface2])
      : legible(own, fill, colors);
  return { text, fill, border, icon };
}

/**
 * `text` as it reads on `fill` where a pill or a button stands, on a card (`surface1`) or the page (`surface0`), and on
 * the surfaces `also`: as it is where it reads at `floor`:1 or more on each, else moved toward the theme's text colour, a
 * hundredth at a time, only as far as it takes, so a status word keeps its colour as far as it can. A colour that cannot
 * be read stays as it is.
 */
function legible(
  text: string,
  fill: string,
  colors: Colors,
  floor: number = LABEL_FLOOR,
  also: readonly string[] = [],
): string {
  const grounds = [colors.surface1, colors.surface0, ...also].map((s) => solid(fill, opaque(s, ground(colors))));
  const [from, to] = [solid(text, ground(colors)), solid(colors.foreground, ground(colors))];
  if (!from || !to || grounds.some((g) => g === null)) return text;
  const reads = (rgb: number[]) => grounds.every((g) => contrast(rgb, g!) >= floor);
  if (reads(from)) return text;
  return hexOf(moveUntil(from, to, 0, reads));
}

/** The fill of a meter whose share has `tone`: the status colour, or the muted text colour while unknown. */
export function meterColor(tone: "ok" | "warning" | "danger" | "default", colors: Colors): string {
  if (tone === "ok") return colors.statusSuccess;
  if (tone === "warning") return colors.statusWarning;
  if (tone === "danger") return colors.statusDanger;
  return colors.foregroundMuted;
}

/**
 * How a button reads, of two kinds and one exception: `main` filled in Paseo's accent for the one thing to do next (at
 * most one in a card), `side` filled grey, as Paseo's own (`secondary`), for every other action (Start, Stop, a delete
 * entry too: the confirmation says the danger), and `delete` filled red only for the button that confirms a deletion.
 */
export type ButtonKind = "main" | "side" | "delete";

/**
 * A button's colours of `kind`, from the theme only; `disabled`, every kind the same: the quiet text on the raised
 * surface, readable at `LABEL_FLOOR`:1, never faded (an opacity would put the label's contrast on what lies behind).
 * Pure, for the tests.
 */
export function buttonColors(
  kind: ButtonKind,
  colors: Colors,
  disabled = false,
): { text: string; fill: string; border: string } {
  if (disabled) {
    const fill = colors.surface2;
    return { text: legible(strongerColors(colors).quietText, fill, colors), fill, border: fill };
  }
  if (kind === "main") return filled(colors.accentForeground, colors.accent, colors);
  if (kind === "side") {
    const fill = mix(
      opaque(colors.surface2, ground(colors)),
      colors.foreground,
      SIDE_FILL[tint(colors)],
      ground(colors),
    );
    return { text: legible(colors.foreground, fill, colors), fill, border: fill };
  }
  // The danger colour is light in a dark theme, so the label takes the base surface there.
  return filled(darkTheme(colors) ? colors.surface0 : colors.accentForeground, colors.statusDanger, colors);
}

// The least contrast of a button's label on its fill (WCAG AA for text); test/visuals.test.ts checks it in every
// built-in theme.
const LABEL_FLOOR = 4.5;

/**
 * How far a grey button's fill lies from the raised surface toward the text colour: the grey Paseo fills its own with
 * (its `surface3`, which plugins do not get).
 */
const SIDE_FILL = { light: 0.08, dark: 0.13 } as const;

/** Which of a pair of values for light and dark themes counts. */
const tint = (colors: Colors) => (darkTheme(colors) ? "dark" : "light");

/**
 * A filled button: the theme's label on the theme's fill, where the label reads at `LABEL_FLOOR`:1 on it. Where it
 * does not (white on the orange accent of Paseo's Claude theme reads 3.12:1), the label stays and the fill moves
 * toward black or white, whichever the label stands out from more, a hundredth at a time, only as far as it takes.
 * An opaque label always gets there. A label with alpha (a contributed theme may give one) may read below the floor
 * even on black and white; the fill then stays the theme's, since moving it would cost the button its colour (a
 * danger button its red) and still not make the label read. A fill or label that cannot be read stays as it is.
 */
function filled(label: string, fill: string, colors: Colors): { text: string; fill: string; border: string } {
  const theirs = solid(fill, ground(colors));
  // The label as it shows on `rgb`: painted over it when the label has alpha.
  const reads = (rgb: number[]) => {
    const text = solid(label, hexOf(rgb));
    return text ? contrast(text, rgb) : NaN;
  };
  if (!theirs || !(reads(theirs) < LABEL_FLOOR)) return { text: label, fill, border: fill };
  const away = reads([0, 0, 0]) >= reads([255, 255, 255]) ? [0, 0, 0] : [255, 255, 255];
  if (!(reads(away) >= LABEL_FLOOR)) return { text: label, fill, border: fill };
  let step = 0;
  let rgb = theirs;
  while (step < 1 && reads(rgb) < LABEL_FLOOR) {
    step = Math.min(1, step + 0.01);
    rgb = mixOf(theirs, away, step);
  }
  const moved = hexOf(rgb);
  return { text: label, fill: moved, border: moved };
}

/**
 * The colours of a choice among a few (`SelectTile` and `Segments` in `client/visuals.tsx`), from the theme only, so
 * no screen fills a choice by hand. A `tile` chosen takes Paseo's accent as its edge (`standingOut`) over a light tint
 * of it, unchosen the card's; a `segment` is drawn as Paseo's segmented control: the chosen one a light pill (`thumb`) on the grey
 * track, the base surface in a light theme, a step lighter than the track in a dark one (Paseo's own thumb colours are
 * not handed to plugins). `text` and `quiet` read at `LABEL_FLOOR`:1 on the fill they stand on (`legible`). Pure, for
 * the tests.
 */
export function selectionColors(
  shape: "tile" | "segment",
  chosen: boolean,
  colors: Colors,
): { fill: string; edge: string; text: string; quiet: string } {
  const quiet = strongerColors(colors).quietText;
  const on = (fill: string) => ({
    text: legible(colors.foreground, fill, colors),
    quiet: legible(quiet, fill, colors),
  });
  if (shape === "tile") {
    if (!chosen) return { fill: colors.surface1, edge: strongerColors(colors).line, ...on(colors.surface1) };
    const fill = mix(colors.surface1, colors.accent, darkTheme(colors) ? 0.18 : 0.1, ground(colors));
    return { fill, edge: standingOut(colors.accent, colors), ...on(fill) };
  }
  const track = segmentTrack(colors);
  if (!chosen) return { fill: "transparent", edge: "transparent", ...on(track) };
  const thumb = darkTheme(colors) ? mix(track, colors.foreground, 0.12) : ground(colors);
  return { fill: thumb, edge: darkTheme(colors) ? mix(track, colors.foreground, 0.2) : thumb, ...on(thumb) };
}

// The least contrast of a chosen tile's edge on a card (WCAG non-text contrast); test/visuals.test.ts checks it in
// every built-in theme.
const EDGE_FLOOR = 3;

/**
 * `color` as an edge on a card (`surface1`): as it is where it stands out at `EDGE_FLOOR`:1, else moved toward the
 * theme's text colour, a hundredth at a time, only as far as it takes (a dark green accent on a dark card). A colour
 * that cannot be read stays as it is.
 */
function standingOut(color: string, colors: Colors): string {
  const [from, to, card] = [color, colors.foreground, colors.surface1].map((c) => solid(c, ground(colors)));
  if (!from || !to || !card || contrast(from, card) >= EDGE_FLOOR) return color;
  return hexOf(moveUntil(from, to, 0, (rgb) => contrast(rgb, card) >= EDGE_FLOOR));
}

/**
 * The colours of the plugin's one switch (`Toggle` in `client/visuals.tsx`), as Paseo's: on, the track in the accent
 * and the thumb in the accent's text colour, as a main button (`buttonColors`, so the thumb reads on any accent); off,
 * a white thumb on a grey track a step darker than a pill's raised surface (Paseo's `surface3`, which plugins do not
 * get), so the track shows on a card. Pure, for the tests.
 */
export function switchColors(on: boolean, colors: Colors): { track: string; thumb: string; shadow: string } {
  if (on) {
    const main = buttonColors("main", colors);
    return { track: main.fill, thumb: main.text, shadow: THUMB_SHADOW };
  }
  const track = mix(opaque(colors.surface2, ground(colors)), colors.foreground, 0.18);
  return { track, thumb: THUMB_OFF, shadow: THUMB_SHADOW };
}

/*
 * Own colours (T4): Paseo draws its switch's thumb white, off, in every theme, with a shadow under it, and hands
 * plugins neither colour; so they stand here, once, as Paseo's.
 */
/** The thumb of a switch that is off, as Paseo's: white in every theme. */
const THUMB_OFF = "#ffffff";

/** The shadow under a switch's thumb, as Paseo's (`styles.thumb` in Paseo's `switch.tsx`). */
const THUMB_SHADOW = "0px 1px 2px rgba(0, 0, 0, 0.25)";

/** The track a row of segments lies on (`Segments` in `client/visuals.tsx`): Paseo's segmented control's grey. */
export function segmentTrack(colors: Colors): string {
  return opaque(colors.surface2, ground(colors));
}

/** The dot before a box's state word: running, stopped or not working. */
export function dotColor(dot: "on" | "off" | "bad", colors: Colors): string {
  if (dot === "on") return colors.statusSuccess;
  if (dot === "bad") return colors.statusDanger;
  return colors.foregroundMuted;
}

/** The word of a box's state: running and not working in their status colour, the rest quiet. */
export function stateWordColor(dot: "on" | "off" | "bad" | "busy", colors: Colors): string {
  // A fifth of the way to the text colour: still green or red, and never weaker than quiet text
  // in any Paseo theme, light or dark.
  if (dot === "on") return mix(colors.statusSuccess, colors.foreground, 0.2, ground(colors));
  if (dot === "bad") return mix(colors.statusDanger, colors.foreground, 0.2, ground(colors));
  return strongerColors(colors).quietText;
}

/**
 * `from` moved toward `to` by `share` (held to 0 to 1), channel by channel, both as they show over
 * `under` when they have alpha; a six-digit hex colour, or `from` as is when either cannot be read.
 */
export function mix(from: string, to: string, share: number, under?: string): string {
  const [a, b] = [solid(from, under), solid(to, under)];
  if (!a || !b) return from;
  return hexOf(mixOf(a, b, share));
}

function mixOf(a: number[], b: number[], share: number): number[] {
  share = Math.min(1, Math.max(0, share));
  return a.map((c, i) => Math.round(c + (b[i]! - c) * share));
}

/**
 * `from` moved toward `to` by `share`, then further, a hundredth at a time, until `enough` holds or it is `to`: the one
 * way a colour here is moved only as far as it takes.
 */
function moveUntil(from: number[], to: number[], share: number, enough: (rgb: number[]) => boolean): number[] {
  let step = share;
  let rgb = mixOf(from, to, step);
  while (step < 1 && !enough(rgb)) {
    step = Math.min(1, step + 0.01);
    rgb = mixOf(from, to, step);
  }
  return rgb;
}

// The least contrast on a card (`surface1`) of the card lines; test/visuals.test.ts checks it in every built-in theme.
// A light theme asks more (`LIGHT_FLOORS`).
const LINE_FLOOR = 1.4;

/**
 * What a light theme asks of the plugin's quiet text and lines, so they read clearly on white: quiet text at 7:1 (WCAG
 * AAA) on the page, a card and the raised surface (`surface0` to `surface2`), card lines at 3:1 on a card (WCAG
 * non-text contrast). The faint lines (`faintLineColor`) go only to 1.6:1: any darker, and the lines inside a card
 * stand out more than what they divide, and on the map a selected line in an account's colour no longer stands out from
 * the many beside it. A dark theme keeps the shares and floors above as they are.
 */
const LIGHT_FLOORS = { quietText: 7, line: 3, faint: 1.6 } as const;

/**
 * The theme's border moved toward the text colour by `share`, or further, a hundredth at a time, until
 * it reads at `floor`:1 on a card. Paseo 0.21 derives its border fainter than before (in its light
 * theme a fixed share no longer reaches the floor); in the dark themes of 0.20 the share alone reaches it.
 */
function fromBorder(colors: Colors, share: number, floor: number): string {
  const [border, text, card] = [colors.border, colors.foreground, colors.surface1].map((c) => solid(c, ground(colors)));
  if (!border || !text) return colors.border;
  return hexOf(moveUntil(border, text, share, (rgb) => !card || contrast(rgb, card) >= floor));
}

/**
 * The theme's muted text moved toward the text colour by `share`; in a light theme further, a hundredth at a time,
 * until it reads at `LIGHT_FLOORS.quietText`:1 on the page, a card and the raised surface.
 */
function fromMuted(colors: Colors, share: number): string {
  const [muted, text] = [colors.foregroundMuted, colors.foreground].map((c) => solid(c, ground(colors)));
  if (!muted || !text) return mix(colors.foregroundMuted, colors.foreground, share, ground(colors));
  if (darkTheme(colors)) return hexOf(mixOf(muted, text, share));
  const surfaces = surfacesOf(colors);
  const reads = (rgb: number[]) => surfaces.every((s) => contrast(rgb, s) >= LIGHT_FLOORS.quietText);
  return hexOf(moveUntil(muted, text, share, reads));
}

/** The page, a card and the raised surface (`surface0` to `surface2`) as they show; those that cannot be read left out. */
function surfacesOf(colors: Colors): number[][] {
  return [colors.surface0, colors.surface1, colors.surface2]
    .map((c) => solid(c, ground(colors)))
    .filter((rgb): rgb is number[] => rgb !== null);
}

/**
 * A step more contrast than the theme's quiet colours, mixed from the theme by fixed shares, so it
 * follows every theme, light or dark: `quietText` for quiet lines that still say something (hints,
 * fact labels, group titles), `line` for card edges (taken as `cardLineColor` in a tab of strong lines), at least
 * `LINE_FLOOR` on a card. In a light theme each goes on until it reaches its floor of `LIGHT_FLOORS`.
 * A border with alpha is taken as it shows on the base surface.
 */
export function strongerColors(colors: Colors): { quietText: string; line: string } {
  return {
    quietText: fromMuted(colors, 0.3),
    line: fromBorder(colors, 0.12, darkTheme(colors) ? LINE_FLOOR : LIGHT_FLOORS.line),
  };
}

/** The quiet text a step stronger than the theme's (`strongerColors`), for screens, which never read the stronger line. */
export function quietTextColor(colors: Colors): string {
  return strongerColors(colors).quietText;
}

/**
 * The theme's muted text as the plugin draws it (a placeholder, a quiet icon, a quiet label): as the theme gives it in a
 * dark theme, the stronger quiet text (`LIGHT_FLOORS.quietText`) in a light one. No view takes `foregroundMuted` itself.
 */
export function mutedTextColor(colors: Colors): string {
  return darkTheme(colors) ? colors.foregroundMuted : strongerColors(colors).quietText;
}

/**
 * The theme's border as the plugin draws a line (a field's edge, a chip's, a card's in a tab beside Paseo's own
 * cards): as the theme gives it in a dark theme, the stronger `line` (`LIGHT_FLOORS.line`) in a light one, also
 * where Paseo's own cards beside it stay pale. No view takes `border` itself.
 */
export function themeLineColor(colors: Colors): string {
  return darkTheme(colors) ? colors.border : strongerColors(colors).line;
}

// How strong a locked line is drawn (an opacity), in a dark theme and as the least in a light one.
const DIMMED = 0.6;

/**
 * The opacities of a line drawn dimmed while it is locked: `DIMMED` in a dark theme; in a light one its words as much
 * more as it takes, a hundredth at a time, for quiet text to read at `LABEL_FLOOR`:1 on the page, a card and the raised
 * surface, and its pill in full, since a status word reads barely above that floor undimmed.
 */
export function dimmedOpacity(colors: Colors): { words: number; pill: number } {
  const quiet = solid(strongerColors(colors).quietText, ground(colors));
  if (darkTheme(colors) || !quiet) return { words: DIMMED, pill: DIMMED };
  const surfaces = surfacesOf(colors);
  const reads = (opacity: number) => surfaces.every((s) => contrast(mixOf(s, quiet, opacity), s) >= LABEL_FLOOR);
  let opacity = DIMMED;
  while (opacity < 1 && !reads(opacity)) opacity = Math.min(1, Math.round((opacity + 0.01) * 100) / 100);
  return { words: opacity, pill: 1 };
}

/**
 * Which line a tab's plugin cards take (invariant L7): `strong` in a tab made of plugin cards alone (Boxes,
 * Connections), `paseo` where plugin cards stand beside Paseo's own settings cards (Overview, Agent Vault, Claude
 * accounts), so one tab shows one border in a dark theme. In a light theme both are the stronger line, also beside
 * Paseo's pale cards, so the plugin's lines read on white. The tab decides; a shared piece takes it as a prop.
 */
export type CardLines = "strong" | "paseo";

/**
 * The edge of a card the plugin draws: the stronger `line`, a step more contrast than the theme's
 * border, in a tab of `strong` lines; in a tab of `paseo` lines the theme's border as the plugin draws a line
 * (`themeLineColor`): as Paseo's own cards keep it in a dark theme, the stronger line in a light one.
 */
export function cardLineColor(colors: Colors, lines: CardLines): string {
  return lines === "strong" ? strongerColors(colors).line : themeLineColor(colors);
}

/**
 * The line between the rows inside a card with an edge of `lines`, never stronger than that edge (invariant L7): the
 * faint line, and in a dark theme beside Paseo's own cards the theme's border, the edge there and the line between the
 * rows of Paseo's cards.
 */
export function rowLineColor(colors: Colors, lines: CardLines): string {
  return lines === "paseo" && darkTheme(colors) ? colors.border : faintLineColor(colors);
}

/**
 * The marks of the Claude accounts, by the account's position in the settings, so an account has
 * the same colour in every list. Light themes get deeper colours with a white letter, dark themes
 * lighter ones with a dark letter. The account's name is always written beside its mark, so colour
 * is never the only signal.
 * Own colours (T4): Paseo's theme has one accent and three status colours, and a status colour on a mark would say a
 * state it does not have; Paseo hands plugins no palette to tell six things apart (its project icons' colours are its
 * own). So the six colours and their letters stand here, once, each letter reading at 4.5:1 on its mark.
 */
const MARKS = {
  light: ["#2f6fde", "#c2410c", "#7c3aed", "#0f766e", "#be185d", "#4d7c0f"],
  dark: ["#6ea0ff", "#f0a45a", "#b192ff", "#4fd1c5", "#f472b6", "#a3e635"],
};

/** The letter on a mark: white on the deep colours of a light theme, near black on the light ones of a dark theme. */
const MARK_LETTERS = { light: "#ffffff", dark: "#111111" } as const;

/** The fill and letter colour of the mark in `slot` (a position in the account list; the palette repeats). */
export function markColors(slot: number, colors: Colors): { fill: string; text: string } {
  const dark = darkTheme(colors);
  const list = dark ? MARKS.dark : MARKS.light;
  return {
    fill: list[((slot % list.length) + list.length) % list.length]!,
    text: MARK_LETTERS[dark ? "dark" : "light"],
  };
}

/** An account's strong line on the Connections map: the fill of its mark (`markColors`). */
export function accountLineColor(slot: number, colors: Colors): string {
  return markColors(slot, colors).fill;
}

/**
 * The edge of an opened card, so it is plain which card the details shown belong to: the text
 * colour in a light theme, the muted text colour (a light grey) in a dark one, where the text
 * colour would glare.
 */
export function openCardEdge(colors: Colors): string {
  return darkTheme(colors) ? colors.foregroundMuted : colors.foreground;
}

/**
 * A faint line, a little off the theme's border (in a light theme at `LIGHT_FLOORS.faint`), so many of them stay quiet:
 * between the rows inside a card (`rowLineColor`), and on the map.
 */
export function faintLineColor(colors: Colors): string {
  return darkTheme(colors)
    ? mix(colors.border, colors.foreground, 0.06, ground(colors))
    : fromBorder(colors, 0.06, LIGHT_FLOORS.faint);
}

/**
 * The lines of the Connections tab's map: faint ones (`faintLineColor`), and strong ones (what belongs to the
 * selection) in the text colour, so they stand out in a dark theme too. An account's strong line takes its mark's
 * colour instead.
 */
export interface LineColors {
  faint: string;
  strong: string;
}

export function mapLineColors(colors: Colors): LineColors {
  return { faint: faintLineColor(colors), strong: colors.foreground };
}

/**
 * The line of a route that does not work: a yellow. Paseo's warning colour is made for words; drawn as a line a pixel
 * or two wide among grey ones, its brown can't be told from them.
 */
const WARNING_LINES = { light: "#b58900", dark: "#ffe066" } as const;

/**
 * A route's line on the map, by its state's tone (the route module, `routes`): one that does not work in a yellow of its own, also
 * faint, so it shows without a selection; a working one in the muted text colour, and one that waits (off, or the job
 * turned off) as faint as a line of use; strong (the selection's), each but the warning one in the text colour.
 */
export function routeLineColor(tone: Tone, strong: boolean, colors: Colors): string {
  if (tone === "warning") return WARNING_LINES[tint(colors)];
  if (strong) return mapLineColors(colors).strong;
  return tone === "success" ? colors.foregroundMuted : mapLineColors(colors).faint;
}
