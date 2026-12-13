import { Children, isValidElement, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { buttonColors, cardLineColor, dotColor, meterColor, pillColors, stateWordColor, strongerColors, type ButtonKind, type Tone } from "./colors";

export type { ButtonKind, Tone };

/**
 * The plugin's own pieces of a settings page, drawn like the Switchboard plugin's (spacing, type
 * scale, pills) so the two read as one. Paseo's type scale and row padding are not part of
 * `PluginTheme`.
 */
const ROW_PADDING = 16;
const NOTICE_PADDING = 12;
/** The type scale, for screens that draw text of their own beside these pieces. */
export const SMALL = 12;
export const BASE = 14;
export const SMALL_LINE = 18;
export const BASE_LINE = 20;
/** A tab's own title, and a big number that leads a tile. */
export const TITLE = 24;
export const TITLE_LINE = 30;
export const NUMBER = 28;
export const NUMBER_LINE = 32;

/**
 * A short state word with an icon on a pill, coloured as Paseo's status badges. The word and the
 * icon carry the state, so colour is never the only signal.
 */
export function StatusPill({ tone, label, theme }: { tone: Tone; label: string; theme: PluginTheme }) {
  const colors = pillColors(tone, theme.colors);
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        borderRadius: 9999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.fill,
        paddingHorizontal: 8,
        paddingVertical: 3,
      }}
    >
      <Icon name={colors.icon} size={SMALL} color={colors.text} />
      <Text style={{ color: colors.text, fontSize: SMALL }}>{label}</Text>
    </View>
  );
}

/**
 * A small round button with a verb on it, in the colours of its kind (`buttonColors`), with an
 * optional icon after the label. Disabled, it is faded and does nothing.
 */
/** The padding at either side of a quiet button (no fill, such as "plain"). */
const QUIET_PADDING = 10;
/**
 * From a quiet button's edge to its text: its padding and its 1 px border. A quiet button pulled in
 * by this lines its text up with the edge of what is above or below it.
 */
export const QUIET_INSET = QUIET_PADDING + 1;

export function Button({
  label,
  kind = "default",
  icon,
  disabled = false,
  expanded,
  accessibilityLabel,
  onPress,
  theme,
}: {
  label: string;
  kind?: ButtonKind;
  icon?: string;
  disabled?: boolean;
  /** For a button that shows or hides something: whether it is shown. */
  expanded?: boolean;
  accessibilityLabel?: string;
  onPress(): void;
  theme: PluginTheme;
}) {
  const colors = buttonColors(kind, theme.colors);
  const quiet = colors.fill === "transparent";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, ...(expanded === undefined ? {} : { expanded }) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        height: 32,
        paddingHorizontal: quiet ? QUIET_PADDING : 14,
        borderRadius: 9999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed && !disabled ? (quiet ? theme.colors.surface2 : colors.fill) : colors.fill,
        opacity: disabled ? 0.5 : pressed && !quiet ? 0.85 : 1,
      })}
    >
      <Text numberOfLines={1} style={{ color: colors.text, fontSize: BASE, lineHeight: BASE_LINE }}>
        {label}
      </Text>
      {icon === undefined ? null : <Icon name={icon} size={SMALL + 1} color={colors.text} />}
    </Pressable>
  );
}

/**
 * A box's state: a dot (or a spinner while something is under way) and the word, which carries the
 * state, so colour is never the only signal.
 */
export function StateLine({ word, dot, theme }: { word: string; dot: "on" | "off" | "bad" | "busy"; theme: PluginTheme }) {
  return (
    <View accessible accessibilityLabel={word} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <StateDot dot={dot} theme={theme} />
      <Text style={{ color: stateWordColor(dot, theme.colors), fontSize: SMALL + 1 }}>{word}</Text>
    </View>
  );
}

/** The dot of a box's state, or a spinner while something is under way; `StateLine` writes the word beside it. */
export function StateDot({ dot, theme }: { dot: "on" | "off" | "bad" | "busy"; theme: PluginTheme }) {
  if (dot === "busy") return <ActivityIndicator size={12} color={theme.colors.foregroundMuted} />;
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor(dot, theme.colors) }} />;
}

/**
 * A sentence under a row about how something went, on a tint of its colour, with a button that
 * closes it and, when there is one, a technical reason folded behind a "Details" toggle.
 */
export function RowNotice({
  text,
  tone,
  details,
  labels,
  onDismiss,
  theme,
}: {
  text: string;
  tone: "success" | "warning" | "danger";
  details: string | null;
  labels: { details: string; hide: string; dismiss: string };
  onDismiss(): void;
  theme: PluginTheme;
}) {
  const [open, setOpen] = useState(false);
  const colors = pillColors(tone, theme.colors);
  return (
    <View
      accessibilityRole="alert"
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: ROW_PADDING, paddingVertical: NOTICE_PADDING, backgroundColor: colors.fill }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={colors.icon} size={BASE} color={colors.text} />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: colors.text, fontSize: SMALL + 1, lineHeight: SMALL_LINE + 1 }}>{text}</Text>
        {open && details !== null ? <Text style={{ color: strongerColors(theme.colors).quietText, fontSize: SMALL, fontFamily: "monospace" }}>{details}</Text> : null}
        {details === null ? null : (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
            <Text style={{ color: colors.text, fontSize: SMALL, textDecorationLine: "underline" }}>{open ? labels.hide : labels.details}</Text>
          </Pressable>
        )}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={labels.dismiss} onPress={onDismiss} hitSlop={8} style={{ padding: 2 }}>
        <Icon name="X" size={BASE} color={colors.text} />
      </Pressable>
    </View>
  );
}

/** Facts as label and value, two columns where there is room and one under the other where not. */
export function Facts({
  facts,
  theme,
}: {
  /** `after` follows the value on its line, such as a pill. */
  facts: ReadonlyArray<{ label: string; value: string; after?: ReactNode }>;
  theme: PluginTheme;
}) {
  return (
    <View style={{ paddingHorizontal: ROW_PADDING, paddingVertical: 14, gap: 8 }}>
      {facts.map((fact) => (
        <View key={fact.label} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 2 }}>
          <Text style={{ width: 170, color: strongerColors(theme.colors).quietText, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{fact.label}</Text>
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Text selectable style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>
              {fact.value}
            </Text>
            {fact.after}
          </View>
        </View>
      ))}
    </View>
  );
}

/**
 * A line inside a card that asks or warns, with an icon before it: in the warning colour, or the
 * danger colour for something that stops agents from working.
 */
export function Notice({ text, theme, tone = "warning" }: { text: string; theme: PluginTheme; tone?: "warning" | "danger" }) {
  const { text: color, icon } = pillColors(tone, theme.colors);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: ROW_PADDING, paddingVertical: NOTICE_PADDING }}>
      <View style={{ paddingTop: 2 }}>
        <Icon name={icon} size={BASE} color={color} />
      </View>
      <Text style={{ flex: 1, color, fontSize: SMALL, lineHeight: SMALL_LINE }}>{text}</Text>
    </View>
  );
}

/**
 * Sentences inside a card, padded as a settings row. Without a title they are the card's main
 * text; with one, the title reads as a row title and the sentences as muted text under it.
 */
export function Prose({ title, lines, theme, children }: { title?: string; lines: readonly string[]; theme: PluginTheme; children?: ReactNode }) {
  const body = { color: title === undefined ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: BASE, lineHeight: BASE_LINE };
  return (
    <View style={{ padding: ROW_PADDING, gap: 8 }}>
      {title === undefined ? null : <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{title}</Text>}
      {lines.map((line, index) => (
        <Text key={index} style={body}>
          {line}
        </Text>
      ))}
      {children}
    </View>
  );
}

/** More explanation behind a button, folded by default. */
export function LearnMore({
  theme,
  more = "Learn more",
  less = "Show less",
  children,
}: {
  theme: PluginTheme;
  more?: string;
  less?: string;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: shown }}
        onPress={() => setShown(!shown)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: ROW_PADDING,
          paddingVertical: NOTICE_PADDING,
          backgroundColor: pressed ? theme.colors.surface2 : "transparent",
        })}
      >
        <Icon name={shown ? "ChevronUp" : "ChevronDown"} size={BASE} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL, fontWeight: "600" }}>{shown ? less : more}</Text>
      </Pressable>
      {shown
        ? Children.toArray(children).map((child, index) => (
            <View
              key={isValidElement(child) && child.key !== null ? child.key : index}
              style={{ borderTopWidth: 1, borderTopColor: theme.colors.border }}
            >
              {child}
            </View>
          ))
        : null}
    </View>
  );
}

/**
 * One task on the overview as a card that can be pressed: its icon and title, one short line, a
 * status pill and a chevron, since pressing it opens the tab where it is set.
 */
export function Tile({
  theme,
  icon,
  title,
  line,
  tone,
  pill,
  hint,
  onPress,
}: {
  theme: PluginTheme;
  icon: string;
  title: string;
  line: string;
  tone: Tone;
  pill: string;
  hint: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}: ${pill}. ${line}`}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: ROW_PADDING,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <Icon name={icon} size={20} color={theme.colors.foreground} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{title}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL, lineHeight: SMALL_LINE }}>{line}</Text>
      </View>
      <StatusPill tone={tone} label={pill} theme={theme} />
      <Icon name="ChevronRight" size={BASE} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/**
 * A limit as a row: its name, a bar filled to the share used, and a line under it (reset, how
 * long it lasts). The percent and the line say it in words, so the bar is never the only signal.
 */
export function Meter({
  label,
  percent,
  line,
  tone,
  theme,
}: {
  label: string;
  percent: number;
  line: string;
  tone: "ok" | "warning" | "danger" | "default";
  theme: PluginTheme;
}) {
  const shown = Math.max(0, Math.min(100, percent));
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${Math.round(percent)} percent used. ${line}`}
      style={{ paddingHorizontal: ROW_PADDING, paddingVertical: 10, gap: 6 }}
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ color: theme.colors.foreground, fontSize: BASE }}>{label}</Text>
        <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{Math.round(percent)} %</Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
        <View style={{ width: `${shown}%`, height: 6, backgroundColor: meterColor(tone, theme.colors) }} />
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL, lineHeight: SMALL_LINE }}>{line}</Text>
    </View>
  );
}

export type Segment = "on" | "off" | "left-out";

/**
 * The bar along a bundle card's top edge, filled from the left like a meter: 2 of 9 services fill
 * 2/9 of it, a whole bundle fills all of it. A service the session leaves out follows in the warning
 * color. With nothing assigned the bar stays empty.
 */
export function CoverageBand({
  segments,
  whole,
  theme,
}: {
  segments: readonly Segment[];
  whole: boolean;
  theme: PluginTheme;
}) {
  const hidden = { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };
  // The same height in every state, so switching a bundle does not move the card's rows.
  const height = 3;
  const on = segments.filter((s) => s === "on").length;
  const out = segments.filter((s) => s === "left-out").length;
  if (whole && out === 0) return <View {...hidden} style={{ height, backgroundColor: theme.colors.accent }} />;
  return (
    <View {...hidden} style={{ height, flexDirection: "row" }}>
      <View style={{ flex: on, backgroundColor: theme.colors.accent }} />
      <View style={{ flex: out, backgroundColor: theme.colors.statusWarning }} />
      <View style={{ flex: Math.max(segments.length - on - out, 0) }} />
    </View>
  );
}

/**
 * A section of a settings page whose rows can be folded away, like a folder: a chevron, the title
 * and a count, drawn like Paseo's section headings (muted, small, the same margins). Pressing the
 * heading folds or opens it; the count shows either way.
 */
export function FoldingSection({
  title,
  count,
  collapsed,
  label,
  onToggle,
  theme,
  children,
}: {
  title: string;
  count: number;
  collapsed: boolean;
  /** Read out for the heading, such as the title with the count. */
  label: string;
  onToggle(): void;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const quiet = strongerColors(theme.colors).quietText;
  return (
    <View style={{ marginBottom: 24 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: !collapsed }}
        onPress={onToggle}
        hitSlop={6}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", marginBottom: 12, marginLeft: 4 }}
      >
        <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={SMALL + 2} color={quiet} />
        <Text style={{ color: quiet, fontSize: SMALL, fontWeight: "600" }}>{title}</Text>
        <View style={{ borderRadius: 9999, paddingHorizontal: 6, backgroundColor: theme.colors.surface2 }}>
          <Text style={{ color: quiet, fontSize: SMALL - 1, lineHeight: SMALL + 4 }}>{count}</Text>
        </View>
      </Pressable>
      {collapsed ? null : <View style={{ gap: 12 }}>{children}</View>}
    </View>
  );
}

/** One choice of several, as a radio: a ring with a dot in it when chosen, the label, and what may follow it. */
export function Choice({
  label,
  chosen,
  onChoose,
  theme,
  children,
}: {
  label: string;
  chosen: boolean;
  onChoose(): void;
  theme: PluginTheme;
  /** After the label on its line, such as a name field. */
  children?: ReactNode;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36 }}>
      <Pressable
        accessibilityRole="radio"
        accessibilityLabel={label}
        accessibilityState={{ checked: chosen }}
        onPress={onChoose}
        hitSlop={4}
        style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
      >
        <View
          style={{
            width: 16,
            height: 16,
            borderRadius: 8,
            borderWidth: 1.5,
            borderColor: chosen ? theme.colors.foreground : theme.colors.foregroundMuted,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {chosen ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.foreground }} /> : null}
        </View>
        <Text style={{ color: theme.colors.foreground, fontSize: BASE, lineHeight: BASE_LINE }}>{label}</Text>
      </Pressable>
      {children}
    </View>
  );
}

/**
 * A settings card outlined in the danger color, for state that is lost unless the user acts, such
 * as unsaved changes, or in the warning color for something that needs a look. Rows inside get the
 * same dividers as in a settings card.
 */
export function AttentionCard({
  theme,
  tone = "danger",
  strongLines = false,
  children,
}: {
  theme: PluginTheme;
  /** "neutral" draws it like a settings card, so a card that switches tone keeps its size. */
  tone?: "danger" | "warning" | "neutral";
  /** A stronger edge and dividers than the theme's border; only for a tab whose cards are all the plugin's own. */
  strongLines?: boolean;
  children: ReactNode;
}) {
  const line = cardLineColor(theme.colors, strongLines);
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: tone === "danger" ? theme.colors.statusDanger : tone === "warning" ? theme.colors.statusWarning : line,
        borderRadius: 8,
        overflow: "hidden",
        backgroundColor: theme.colors.surface1,
      }}
    >
      {Children.toArray(children).map((child, index) => (
        <View
          key={isValidElement(child) && child.key !== null ? child.key : index}
          style={index ? { borderTopWidth: 1, borderTopColor: line } : undefined}
        >
          {child}
        </View>
      ))}
    </View>
  );
}
