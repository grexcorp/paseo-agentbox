import { useState, type ReactNode } from "react";
import { Platform, Text, View, type TextProps, type TextStyle, type TextInputProps } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { strongerColors, themeLineColor } from "./colors";
import { SMALL_RADIUS } from "./shapes";
import {
  fieldOf,
  fieldStyleOf,
  textOf,
  typeScale,
  WEIGHTS,
  type TextLine,
  type TextSize,
  type TypeScale,
  type Weight,
} from "./type-scale";
import { useControlSizing } from "./visuals";

/*
 * The one way a screen puts text and a text field on the screen: a text's size and line height, a field's text size and
 * height, all from the type scale of Paseo's Interface size (`client/type-scale.ts`), which screens never reach. A
 * screen names a size of the scale (`size="small"`) and a weight (`weight="semibold"`), not a number; the style types
 * refuse a size, a height, a weight or a font of its own.
 */

/** A text's style without a size, line height, weight or font of its own: those come from its `size`, `line` and `weight`. */
export type WordsStyle = Omit<
  TextStyle,
  "fontSize" | "lineHeight" | "fontWeight" | "fontFamily" | "letterSpacing" | "textTransform"
> & {
  fontSize?: never;
  lineHeight?: never;
  fontWeight?: never;
  fontFamily?: never;
  letterSpacing?: never;
  textTransform?: never;
};

export interface WordsProps extends Omit<TextProps, "style"> {
  theme: PluginTheme;
  size: TextSize;
  line?: TextLine;
  /** Its weight, by Paseo's names (`WEIGHTS`); without one, the font's own. */
  weight?: Weight;
  /** In capitals, a little apart: a column's title over a list. */
  caps?: boolean;
  style?: WordsStyle;
  children?: ReactNode;
}

/**
 * A text at a size and line height of the type scale of Paseo's Interface size, so it redraws at a new size, in the
 * weight it names, in capitals with `caps`; `size="code"` in the code font.
 */
export function Words({ theme, size, line, weight, caps = false, style, ...props }: WordsProps) {
  const text = textOf(size, line, typeScale(theme.fontSize), Platform.OS);
  const bold = weight === undefined ? {} : { fontWeight: WEIGHTS[weight] };
  const capitals = caps ? { letterSpacing: CAPS_SPACING, textTransform: "uppercase" as const } : {};
  return <Text {...props} style={{ ...style, ...text, ...bold, ...capitals }} />;
}

/** The room between the letters of a text in capitals (`caps`). */
const CAPS_SPACING = 0.6;

/**
 * A size that grows with the text beside it (a column's least width, an icon's size, a map node's least height) and the
 * scale's factor: what a screen and its layout take from the Interface size, without the text sizes themselves.
 */
export type Grow = Pick<TypeScale, "factor" | "px">;

/** The sizes that grow with the text at Paseo's Interface size (`theme.fontSize`). */
export function grow(theme: PluginTheme): Grow {
  return typeScale(theme.fontSize);
}

/** A text field's style without a size, a height or a maximum height of its own: those grow with its text. */
export type FieldStyle = Omit<TextStyle, "fontSize" | "lineHeight" | "height" | "minHeight" | "maxHeight"> & {
  fontSize?: never;
  lineHeight?: never;
  height?: never;
  minHeight?: never;
  maxHeight?: never;
};

/** Above and below the text of a field with several lines. */
const LINES_PADDING = 8;
/** What a field of so many lines has over one with one: their height, and where its text starts. */
const tallOf = (lines: number | undefined, { baseLine }: TypeScale) =>
  lines === undefined
    ? {}
    : ({
        height: lines * baseLine + 2 * LINES_PADDING + 2,
        lineHeight: baseLine,
        paddingVertical: LINES_PADDING,
        textAlignVertical: "top",
      } as const);

export interface FieldProps extends Omit<TextInputProps, "style"> {
  theme: PluginTheme;
  /** Outlined in the danger color while what it holds is refused. */
  error: boolean;
  /** So many lines high, for a text of any length, which scrolls inside; without it the field has one line. */
  lines?: number;
  style?: FieldStyle;
}

/**
 * A text field of the dialogs and the Connections sheet, of one line or of several (`lines`); its text size and height
 * grow with the Interface size, and it is as high as a finger needs where touch leads (`fieldOf`).
 */
export function Field({ theme, error, lines, style, ...props }: FieldProps) {
  const scale = typeScale(theme.fontSize);
  const frame = {
    borderRadius: SMALL_RADIUS.field,
    borderWidth: 1,
    borderColor: error ? theme.colors.statusDanger : themeLineColor(theme.colors),
    backgroundColor: theme.colors.surface1,
    color: theme.colors.foreground,
    paddingHorizontal: 12,
  };
  const field = fieldStyleOf(style, frame, scale, useControlSizing());
  return <TextInput {...props} multiline={lines !== undefined} style={{ ...field, ...tallOf(lines, scale) }} />;
}

export interface SearchFieldProps extends Omit<TextInputProps, "style" | "onFocus" | "onBlur"> {
  theme: PluginTheme;
  /** Its width: a share of the row, or a size that grows with the text (`grow`). */
  width: number | `${number}%`;
}

/**
 * A round search field: a magnifier and a text field in a holder whose height grows with the Interface size, its focus
 * shown on the round edge, a step stronger, without moving anything.
 */
export function SearchField({ theme, width, ...props }: SearchFieldProps) {
  const [focused, setFocused] = useState(false);
  const scale = typeScale(theme.fontSize);
  const { height, fontSize } = fieldOf("search", scale, useControlSizing());
  const quiet = strongerColors(theme.colors).quietText;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        alignSelf: "flex-end",
        width,
        maxWidth: "100%",
        height,
        paddingHorizontal: 12,
        borderRadius: 9999,
        borderWidth: 1,
        borderColor: focused ? theme.colors.foreground : themeLineColor(theme.colors),
        // Focus shows on the round edge, a step stronger, without moving anything.
        outlineWidth: focused ? 1 : 0,
        outlineStyle: "solid",
        outlineColor: theme.colors.foreground,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Icon name="Search" size={scale.px(14)} color={quiet} />
      <TextInput
        {...props}
        placeholderTextColor={quiet}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        // No square outline inside the round field on the web; the field shows the focus.
        style={{ flex: 1, color: theme.colors.foreground, fontSize, outlineWidth: 0 }}
      />
    </View>
  );
}
