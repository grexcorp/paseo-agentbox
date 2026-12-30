import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { faintLineColor, meterColor, quietTextColor } from "./colors";
import type { Bar, Figure } from "./resources-view";
import { BARS, ROW_PADDING, SPACE } from "./shapes";
import { typeScale } from "./type-scale";
import { Words } from "./words";

/** The figures of a row, under its line: the memory's first. */
export function Figures({
  figures,
  full,
  beside,
  theme,
}: {
  figures: readonly Figure[];
  /** The memory is nearly full. */
  full: boolean;
  /** Beside each other, else under each other. */
  beside: boolean;
  theme: PluginTheme;
}) {
  return (
    <View
      style={{
        flexDirection: beside ? "row" : "column",
        gap: SPACE.l,
        paddingHorizontal: ROW_PADDING,
        paddingBottom: SPACE.l,
      }}
    >
      {figures.map((figure, i) => (
        <UseFigure key={figure.label} figure={figure} full={full && i === 0} theme={theme} />
      ))}
    </View>
  );
}

/**
 * How much of something is used, now and over the last minutes: its name, the figure in words, and thin bars from old to
 * new. A screen reader hears the figure and what the highest bar is. Where a bar has two parts, what each is now stands
 * under them beside its colour; one whose parts are not known stands in one, as an outline.
 */
function UseFigure({ figure, full, theme }: { figure: Figure; full: boolean; theme: PluginTheme }) {
  const { label, now, bars, most, parts } = figure;
  const { px } = typeScale(theme.fontSize);
  const { colors } = theme;
  const quiet = quietTextColor(colors);
  const [boxes, rest] = [meterColor(full ? "warning" : "ok", colors), meterColor("default", colors)];
  const said = [
    `${label}: ${now}`,
    ...(most === null ? [] : [most]),
    ...parts.map((part) => `${part.word}: ${part.now}`),
  ].join(". ");
  return (
    <View accessible accessibilityLabel={said} style={{ flex: 1, gap: SPACE.xs }}>
      <Words theme={theme} size="small" line="small" style={{ color: quiet }}>
        {label}
      </Words>
      <Words theme={theme} size="base" line="base" weight="medium" style={{ color: colors.foreground }}>
        {now}
      </Words>
      <View
        style={{
          height: px(BARS.height),
          flexDirection: "row",
          alignItems: "flex-end",
          gap: BARS.gap,
          borderBottomWidth: 1,
          borderBottomColor: faintLineColor(colors),
        }}
      >
        {bars.map((bar, i) => (
          // A bar has its place, whatever stands in it.
          <Column key={i} bar={bar} boxes={boxes} rest={rest} />
        ))}
      </View>
      {parts.map((part, i) => (
        <View key={part.word} style={{ flexDirection: "row", alignItems: "center", gap: SPACE.s }}>
          <View
            style={{
              width: BARS.sign,
              height: BARS.sign,
              backgroundColor: i === 0 ? boxes : rest,
              opacity: i === 0 ? 1 : REST,
            }}
          />
          <Words theme={theme} size="small" line="small" style={{ flex: 1, color: quiet }}>
            {part.word}
          </Words>
          <Words theme={theme} size="small" line="small" style={{ color: quiet }}>
            {part.now}
          </Words>
        </View>
      ))}
    </View>
  );
}

/** How strong everything else is drawn beside the boxes' part. */
const REST = 0.45;

const height = (share: number) => `${Math.round(share * 1000) / 10}%` as const;

function Column({ bar, boxes, rest }: { bar: Bar; boxes: string; rest: string }) {
  return (
    <View style={{ flex: 1, height: "100%", justifyContent: "flex-end" }}>
      {bar === null ? null : "whole" in bar ? (
        <View
          style={{ height: height(bar.whole), minHeight: 1, borderWidth: 1, borderBottomWidth: 0, borderColor: rest }}
        />
      ) : (
        <>
          <View style={{ height: height(bar.rest), backgroundColor: rest, opacity: REST }} />
          <View style={{ height: height(bar.boxes), minHeight: 1, backgroundColor: boxes }} />
        </>
      )}
    </View>
  );
}
