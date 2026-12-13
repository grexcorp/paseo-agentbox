import type { PluginTheme } from "@getpaseo/plugin";

/**
 * The colours of status pills and meters, from Paseo's theme only, as Paseo's own status badges
 * are drawn; the same as the Switchboard plugin's, so the two read alike. Pure, for the tests.
 */

/**
 * A pill's colour family: `success`, `warning` and `danger` in their status colour on a tint of it;
 * `muted` (off, waiting, unknown), `pending` (begun, not finished) and `active` (at work) on the
 * raised surface with a border.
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

const HEX = /^#[0-9a-fA-F]{6}$/;

function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** Relative luminance (WCAG) of a six-digit hex colour. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Whether the theme is dark, told by its base surface; a colour that is no hex counts as light. */
export function darkTheme(colors: Colors): boolean {
  return HEX.test(colors.surface0) && luminance(colors.surface0) < 0.2;
}

/** The colours and icon of a pill of `tone`. */
export function pillColors(tone: Tone, colors: Colors): { text: string; fill: string; border: string; icon: string } {
  const icon = TONE_ICONS[tone];
  const shell = { fill: colors.surface2, border: colors.border, icon };
  if (tone === "muted") return { text: colors.foregroundMuted, ...shell };
  // Paseo's accent is too dark for text in its dark theme, and plugins get no brighter one.
  if (tone === "active") return { text: colors.foreground, ...shell };
  if (tone === "pending") return { text: colors.statusWarning, ...shell };
  const text = { success: colors.statusSuccess, warning: colors.statusWarning, danger: colors.statusDanger }[tone];
  if (!HEX.test(text)) return { text, ...shell };
  return { text, fill: `${text}${darkTheme(colors) ? "29" : "1f"}`, border: "transparent", icon };
}

/** The fill of a meter whose share has `tone`: the status colour, or the muted text colour while unknown. */
export function meterColor(tone: "ok" | "warning" | "danger" | "default", colors: Colors): string {
  if (tone === "ok") return colors.statusSuccess;
  if (tone === "warning") return colors.statusWarning;
  if (tone === "danger") return colors.statusDanger;
  return colors.foregroundMuted;
}

/**
 * How a button reads: `primary` for the one thing to do next, `default` for other actions, `plain`
 * for quiet links (Preview, More), `redText` for the quietest destructive entry and `danger` for the
 * button that confirms a deletion.
 */
export type ButtonKind = "primary" | "default" | "plain" | "redText" | "danger";

/** A button's colours of `kind`, from the theme only. Pure, for the tests. */
export function buttonColors(kind: ButtonKind, colors: Colors): { text: string; fill: string; border: string } {
  const none = "transparent";
  if (kind === "primary") return { text: colors.accentForeground, fill: colors.accent, border: colors.accent };
  if (kind === "default") return { text: colors.foreground, fill: colors.surface0, border: strongerColors(colors).outline };
  if (kind === "plain") return { text: strongerColors(colors).quietText, fill: none, border: none };
  if (kind === "redText") return { text: colors.statusDanger, fill: none, border: none };
  // The danger colour is light in a dark theme, so the label takes the base surface there.
  return { text: darkTheme(colors) ? colors.surface0 : colors.accentForeground, fill: colors.statusDanger, border: colors.statusDanger };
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
  if (dot === "on") return mix(colors.statusSuccess, colors.foreground, 0.2);
  if (dot === "bad") return mix(colors.statusDanger, colors.foreground, 0.2);
  return strongerColors(colors).quietText;
}

/** `from` moved toward `to` by `share` (held to 0 to 1), channel by channel; `from` as is when either is no six-digit hex colour. */
export function mix(from: string, to: string, share: number): string {
  if (!HEX.test(from) || !HEX.test(to)) return from;
  share = Math.min(1, Math.max(0, share));
  const [a, b] = [rgb(from), rgb(to)];
  return `#${a.map((c, i) => Math.round(c + (b[i]! - c) * share).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * A step more contrast than the theme's quiet colours, mixed from the theme by fixed shares, so it
 * follows every theme, light or dark: `quietText` for quiet lines that still say something (hints,
 * fact labels, group titles), `line` for dividers and card edges, `outline` for a button's edge.
 */
export function strongerColors(colors: Colors): { quietText: string; line: string; outline: string } {
  return {
    quietText: mix(colors.foregroundMuted, colors.foreground, 0.3),
    line: mix(colors.border, colors.foreground, 0.12),
    outline: mix(colors.border, colors.foreground, 0.25),
  };
}

/**
 * The edge and dividers of a card: the theme's border, so a card matches Paseo's own cards, or the
 * stronger `line` for a card that asks for it (the Boxes tab, whose cards are all the plugin's own).
 */
export function cardLineColor(colors: Colors, strong: boolean): string {
  return strong ? strongerColors(colors).line : colors.border;
}

/**
 * The marks of the Claude accounts, by the account's position in the settings, so an account has
 * the same colour in every list. Light themes get deeper colours with a white letter, dark themes
 * lighter ones with a dark letter. The account's name is always written beside its mark, so colour
 * is never the only signal.
 */
const MARKS = {
  light: ["#2f6fde", "#c2410c", "#7c3aed", "#0f766e", "#be185d", "#4d7c0f"],
  dark: ["#6ea0ff", "#f0a45a", "#b192ff", "#4fd1c5", "#f472b6", "#a3e635"],
};

/** The fill and letter colour of the mark in `slot` (a position in the account list; the palette repeats). */
export function markColors(slot: number, colors: Colors): { fill: string; text: string } {
  const dark = darkTheme(colors);
  const list = dark ? MARKS.dark : MARKS.light;
  return { fill: list[((slot % list.length) + list.length) % list.length]!, text: dark ? "#111111" : "#ffffff" };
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
 * The lines of the Connections tab's map: faint ones a little off the theme's border, so many of
 * them stay quiet, and strong ones (what belongs to the selection) in the text colour, so they stand
 * out in a dark theme too. An account's strong line takes its mark's colour instead.
 */
export interface LineColors {
  faint: string;
  strong: string;
}

export function mapLineColors(colors: Colors): LineColors {
  return { faint: mix(colors.border, colors.foreground, 0.06), strong: colors.foreground };
}
