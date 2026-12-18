import { useState, type ReactNode } from "react";
import { Text, View, type TextProps, type TextStyle, type TextInputProps } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { strongerColors } from "./colors";
import { SMALL_RADIUS } from "./shapes";
import { fieldOf, textOf, typeScale, type TextLine, type TextSize, type TypeScale } from "./type-scale";

/*
 * The one way a screen puts text and a text field on the screen: a text's size and line height, a field's text size and
 * height, all from the type scale of Paseo's Interface size (`client/type-scale.ts`), which screens never reach. A
 * screen names a size of the scale (`size="small"`), not a number; the style types refuse a size or a height of its
 * own.
 */

/** A text's style without a size or line height of its own: those come from its `size` and `line`. */
export type WordsStyle = Omit<TextStyle, "fontSize" | "lineHeight"> & { fontSize?: never; lineHeight?: never };

export interface WordsProps extends Omit<TextProps, "style"> {
  theme: PluginTheme;
  size: TextSize;
  line?: TextLine;
  style?: WordsStyle;
  children?: ReactNode;
}

/** A text at a size and line height of the type scale of Paseo's Interface size, so it redraws at a new size. */
export function Words({ theme, size, line, style, ...props }: WordsProps) {
  return <Text {...props} style={{ ...style, ...textOf(size, line, typeScale(theme.fontSize)) }} />;
}

/**
 * A size that grows with the text beside it (a column's least width, an icon's size, a map node's least height) and the
 * scale's factor: what a screen and its layout take from the Interface size, without the text sizes themselves.
 */
export type Grow = Pick<TypeScale, "factor" | "px">;

/** The sizes that grow with the text at Paseo's Interface size (`theme.fontSize`). */
export function grow(theme: PluginTheme): Grow {
  return typeScale(theme.fontSize);
}

/** A text field's style without a size or height of its own: those grow with its text. */
export type FieldStyle = Omit<TextStyle, "fontSize" | "lineHeight" | "height" | "minHeight"> & {
  fontSize?: never;
  lineHeight?: never;
  height?: never;
  minHeight?: never;
};

export interface FieldProps extends Omit<TextInputProps, "style"> {
  theme: PluginTheme;
  /** Outlined in the danger color while what it holds is refused. */
  error: boolean;
  style?: FieldStyle;
}

/** A one-line text field of the dialogs and the Connections sheet; its text size and height grow with the Interface size. */
export function Field({ theme, error, style, ...props }: FieldProps) {
  const { height, fontSize } = fieldOf("field", typeScale(theme.fontSize));
  return (
    <TextInput
      {...props}
      style={{
        height,
        borderRadius: SMALL_RADIUS.field,
        borderWidth: 1,
        borderColor: error ? theme.colors.statusDanger : theme.colors.border,
        backgroundColor: theme.colors.surface1,
        color: theme.colors.foreground,
        paddingHorizontal: 12,
        fontSize,
        ...style,
      }}
    />
  );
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
  const { height, fontSize } = fieldOf("search", scale);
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
        borderColor: focused ? theme.colors.foreground : theme.colors.border,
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
