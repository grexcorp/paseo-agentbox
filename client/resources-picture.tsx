import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { meterColor, routeLineColor } from "./colors";
import { CurvesFrame } from "./connections-frame";
import { curves, type End } from "./connections-place";
import { useSpots, type Mark } from "./connections-spots";
import { List, type ListRow } from "./list";
import { RESOURCES_TEXTS } from "./resources-texts";
import { inSides, type BoxView, type Figure, type ResourcesPlace, type ResourcesView } from "./resources-view";
import { ROW_PADDING, SPACE } from "./shapes";
import type { ProjectRefs } from "./tab-projects";
import { UseFigure } from "./use-figure";

/*
 * The picture of the *Resources* screen: the host in a card, the running boxes beside it, each a row with its figures, and
 * a line to each where the page is wide enough (`ResourcesPlace`). The lines lie behind the cards, and what they show
 * stands in the rows too.
 */

const T = RESOURCES_TEXTS;

interface PictureProps {
  view: ResourcesView;
  /** The host's name. */
  title: string;
  place: ResourcesPlace;
  /** Paseo's marks of the projects, null for another host's: Paseo gives a plugin those of its own host only. */
  refs: ProjectRefs | null;
  theme: PluginTheme;
  /** A press on a box, or on why there is none. */
  onBox(): void;
}

export function ResourcesPicture({ view, title, place, refs, theme, onBox }: PictureProps) {
  const { frame, spots, mark } = useSpots();
  const { host } = view;
  const lines = place.sides !== 0;
  const boxRow = (box: BoxView): ListRow => ({
    key: box.name,
    lead: box.project === null || !refs?.has(box.project) ? { icon: "Box" } : { project: box.project, refs },
    title: box.title,
    line: box.line,
    below: box.figures === null ? null : <Figures figures={box.figures} full={box.full} beside theme={theme} />,
    spot: lines ? <Spot mark={mark(spotOf(box.name))} /> : undefined,
    go: onBox,
  });
  const list = (boxes: readonly BoxView[]) => <List rows={boxes.map(boxRow)} lines="strong" theme={theme} />;
  const hostCard = (
    <View>
      <List
        rows={[
          {
            key: "host",
            lead: { icon: "Server" },
            title,
            line: host.full ? { look: T.full } : null,
            below: <Figures figures={host.figures} full={false} beside={false} theme={theme} />,
          },
        ]}
        lines="strong"
        theme={theme}
      />
      {lines ? <Spot mark={mark(HOST)} /> : null}
    </View>
  );
  const none =
    view.boxes === null
      ? { key: "none", title: T.noList.title, line: { look: T.noList.why }, go: onBox }
      : view.boxes.length === 0
        ? { key: "none", title: T.noBoxes }
        : null;
  if (place.sides === 0)
    return (
      <View style={{ gap: SPACE.m }}>
        {hostCard}
        {none === null ? list(view.boxes!) : <List rows={[none]} lines="strong" theme={theme} />}
      </View>
    );

  const { left, right } = inSides(view.boxes!, place.sides);
  const ends = (side: End["side"], boxes: readonly BoxView[]): End[] =>
    boxes.flatMap(({ name, full, stream }) => {
      const at = spots[spotOf(name)];
      if (at === undefined) return [];
      return [
        {
          side,
          at,
          color: lineColor(full, theme.colors),
          arrow: false,
          stream,
        },
      ];
    });
  const card = spots[HOST];
  const drawn = card === undefined ? [] : curves(card, [...ends("left", left), ...ends("right", right)]);
  const column = { flex: 1, maxWidth: place.boxes };
  // Halfway up its boxes the host's lines fan out evenly; beside a long column it stays at the top, in sight.
  const long = Math.max(left.length, right.length) > LONG;
  return (
    <View
      ref={frame}
      style={{
        flexDirection: "row",
        alignItems: long ? "flex-start" : "center",
        justifyContent: "center",
        gap: place.gap,
      }}
    >
      <CurvesFrame curves={drawn} />
      {left.length === 0 ? null : <View style={column}>{list(left)}</View>}
      <View style={{ width: place.host }}>{hostCard}</View>
      <View style={column}>{list(right)}</View>
    </View>
  );
}

/** A box's line has the colour of its bars; one whose memory is nearly full a line's own yellow, as on Connections. */
const lineColor = (full: boolean, colors: PluginTheme["colors"]): string =>
  full ? routeLineColor("warning", true, colors) : meterColor("ok", colors);

/** The most boxes of a column the host stands halfway up of. */
const LONG = 4;

/** The host's card among the marked views, and a box: named apart, also from what every object has (`constructor`). */
const HOST = "host";
const spotOf = (box: string) => `box:${box}`;

function Figures({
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
      {figures.map((figure) => (
        <UseFigure key={figure.label} figure={figure} full={full && figure.label === T.memory} theme={theme} />
      ))}
    </View>
  );
}

/** Lies over all of what it stands in and says where that is; it lets every press through and draws nothing. */
function Spot({ mark }: { mark: Mark }) {
  return (
    <View
      ref={mark.ref}
      onLayout={mark.onLayout}
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, pointerEvents: "none" }}
    />
  );
}
