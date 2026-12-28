import { useEffect, useRef, useState } from "react";
import { View, type ViewStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { accountLineColor, quietTextColor, routeLineColor } from "./colors";
import { connectionKey } from "./connections-change";
import type { Changing } from "./connections-changing";
import type { Group, Link, Middle, Thing } from "./connections-focus";
import { CurvesFrame } from "./connections-frame";
import { curves, up, type Curve, type Division, type End } from "./connections-place";
import { useSpots, type Mark } from "./connections-spots";
import { CONNECTION_TEXTS, leading } from "./connections-texts";
import { openEdge } from "./edges";
import { List, Section, type HeadAction, type ListRow } from "./list";
import type { TabId } from "./nav";
import type { SheetPart } from "./project-sheet-view";
import type { ProjectRefs } from "./tab-projects";

/*
 * The picture of the Connections page: the thing in the middle in a card with its account's colour, at its left who may
 * message it, at its right what it uses and whom it may message, each a list whose rows put their thing in the middle,
 * and the curves between them where the page is wide enough (`Division`). The curves lie behind the cards.
 */

const T = CONNECTION_TEXTS.page;

/** What can be changed from the picture, each at its row of the project's sheet. */
export type Change = Extract<SheetPart, "services" | "account" | "messages">;

/** Rows of a list shown before *Show … more*; one more than these is shown too, since that line is as high as it. */
const SHOWN = 12;

interface PictureProps {
  middle: Middle;
  place: Division;
  refs: ProjectRefs;
  theme: PluginTheme;
  /** The card in the middle, which takes the focus where its thing was pressed beside the list. */
  card(view: View | null): void;
  /** What stands at the end of the card's head: how old the picture is, where nothing above it says so (a phone). */
  action: HeadAction | null;
  /** What changes a connection here: the cross of a row, and the choice of projects. */
  changing: Pick<Changing, "crossOf" | "choose" | "opener" | "landed">;
  onPick(thing: Thing): void;
  onChange(what: Change): void;
  onJump(tab: TabId): void;
}

export function Picture({
  middle,
  place,
  refs,
  theme,
  card,
  action,
  changing,
  onPick,
  onChange,
  onJump,
}: PictureProps) {
  const { frame, spots, mark } = useSpots();
  // The one list shown whole, by its thing too: another thing's lists begin short again.
  const [whole, setWhole] = useState<string | null>(null);
  // The first row *Show … more* brought takes the keyboard's focus, which stood on the line that is gone.
  const added = useRef<View>(null);
  useEffect(() => {
    if (whole !== null) added.current?.focus();
  }, [whole]);
  // After a change the focus goes to the row of its connection, else to the one that took the place of the row that was
  // pressed, else to the card: what was pressed is gone.
  const { landed } = changing;
  const cut = useRef<{ list: string; at: number } | null>(null);
  const next = useRef<View>(null);
  const middleCard = useRef<View>(null);
  useEffect(() => {
    if (landed !== null) (next.current ?? middleCard.current)?.focus();
  }, [landed]);
  const listOf = (group: Group) => `${middle.thing.kind} ${middle.thing.key} ${group.key}`;
  const shownOf = (group: Group) =>
    group.links.length > SHOWN + 1 && whole !== listOf(group) ? group.links.slice(0, SHOWN) : group.links;

  const target = ((): { list: string; at: number } | null => {
    if (landed === null) return null;
    for (const group of [...middle.incoming, ...middle.outgoing]) {
      const at = shownOf(group).findIndex(
        (link) => connectionKey(link.connection) === connectionKey(landed.connection),
      );
      if (at >= 0) return { list: listOf(group), at };
    }
    const left = [...middle.incoming, ...middle.outgoing].find((group) => listOf(group) === cut.current?.list);
    return left === undefined ? null : { list: listOf(left), at: Math.min(cut.current!.at, shownOf(left).length - 1) };
  })();

  const list = (group: Group) => {
    const shown = shownOf(group);
    const first = whole === listOf(group) ? shown.findIndex((link, at) => at >= SHOWN && link.thing !== null) : -1;
    const rows: ListRow[] = shown.map((link, at) => {
      const { thing } = link;
      const cross = changing.crossOf(link.connection);
      const press = listOf(group) === target?.list && at === target.at ? next : at === first ? added : undefined;
      return {
        key: link.key,
        lead: leadOf(link, refs),
        title: link.title,
        line: { look: link.reason, text: link.about },
        spot: place.curves ? <Spot mark={mark(rowKey(group, link))} /> : undefined,
        cross: cross && {
          ...cross,
          onPress: () => {
            cut.current = { list: listOf(group), at };
            cross.onPress();
          },
          ...(thing === null ? { held: press } : {}),
        },
        ...(thing === null ? {} : { press, go: () => onPick(thing) }),
      };
    });
    if (group.empty !== null) rows.push({ key: "empty", title: group.empty });
    if (shown.length < group.links.length)
      rows.push({
        key: "more",
        lead: { icon: "Ellipsis" },
        title: T.showMore(group.links.length - shown.length),
        go: () => setWhole(listOf(group)),
      });
    const { change } = group;
    return (
      <Section
        key={group.key}
        title={T.groupTitle(group.title, group.links.length)}
        action={
          change === null
            ? null
            : {
                label: T.changeSaid(group.title, middle.title),
                said: T.change,
                icon: "Pencil",
                ...(change === "projects" ? { held: changing.opener } : {}),
                onPress: () => (change === "projects" ? changing.choose(middle.thing) : onChange(change)),
              }
        }
        theme={theme}
      >
        <List rows={rows} lines="strong" theme={theme} />
      </Section>
    );
  };

  // Its edge is stronger than a card's and has the colour of its account, as the curves of what it uses.
  const { account } = middle;
  const edge = {
    ...openEdge(theme),
    borderWidth: 2,
    ...(account === null ? {} : { borderColor: accountLineColor(account.mark.slot, theme.colors) }),
  };
  const centre = (
    <Section title={T.middle[middle.thing.kind]} action={action} theme={theme}>
      <View
        ref={(view) => {
          middleCard.current = view;
          card(view);
        }}
        tabIndex={-1}
        role="group"
        accessibilityLabel={middle.title}
      >
        <List rows={cardRows({ middle, refs, onPick, onChange, onJump })} lines="strong" theme={theme} />
        <Spot mark={mark(CARD)} edge={edge} />
      </View>
    </Section>
  );
  if (!place.curves)
    return (
      <View>
        {centre}
        {[...middle.outgoing, ...middle.incoming].map(list)}
      </View>
    );

  const colorOf = ({ line, needsLook }: Link): string => {
    if (needsLook) return routeLineColor("warning", true, theme.colors);
    if ("message" in line) return routeLineColor(line.message, line.message === "success", theme.colors);
    return line.use === null ? quietTextColor(theme.colors) : accountLineColor(line.use, theme.colors);
  };
  const ends = (side: End["side"], groups: readonly Group[]): End[] =>
    groups.flatMap((group) =>
      shownOf(group).flatMap((link) => {
        const at = spots[rowKey(group, link)];
        return at === undefined ? [] : [{ side, at, color: colorOf(link), arrow: "message" in link.line }];
      }),
    );
  const drawn = (): Curve[] => {
    const at = spots[CARD];
    if (at === undefined) return [];
    if (place.incoming !== null)
      return curves(at, [...ends("left", middle.incoming), ...ends("right", middle.outgoing)]);
    // Below the card one arrow stands for them all, in the colour of one that works.
    const under = ends("left", middle.incoming);
    const works = middle.incoming.flatMap(shownOf).find((link) => !link.needsLook);
    return [
      ...curves(at, ends("right", middle.outgoing)),
      ...(under.length === 0 ? [] : [up(at, under[0]!.at, works === undefined ? under[0]!.color : colorOf(works))]),
    ];
  };
  return (
    <View ref={frame} style={{ flexDirection: "row", alignItems: "flex-start", gap: place.gap }}>
      <CurvesFrame curves={drawn()} />
      {place.incoming === null ? null : <View style={{ width: place.incoming }}>{middle.incoming.map(list)}</View>}
      <View style={{ width: place.middle! }}>
        {centre}
        {place.incoming === null ? middle.incoming.map(list) : null}
      </View>
      <View style={{ flex: 1, maxWidth: place.right! }}>{middle.outgoing.map(list)}</View>
    </View>
  );
}

const CARD = "card";
const rowKey = (group: Group, link: Link) => `${group.key} ${link.key}`;

/** Lies over all of what it stands in and says where that is; it lets every press through and draws nothing but `edge`. */
function Spot({ mark, edge = {} }: { mark: Mark; edge?: ViewStyle }) {
  return (
    <View
      ref={mark.ref}
      onLayout={mark.onLayout}
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, pointerEvents: "none", ...edge }}
    />
  );
}

/** What stands before a row's name; the slot of a project Paseo no longer lists stays empty. */
function leadOf({ thing, within, box }: Link, refs: ProjectRefs): ListRow["lead"] {
  if (thing?.kind === "service") return { icon: "KeyRound" };
  return within ? { icon: "MessagesSquare" } : { project: thing?.key ?? "", refs, box };
}

/**
 * The rows of the card in the middle: a project with its box and its account, a service or an account with what it is. A
 * press on the account puts it in the middle; one that leads to a tab says to which.
 */
function cardRows({
  middle,
  refs,
  onPick,
  onChange,
  onJump,
}: Pick<PictureProps, "middle" | "refs" | "onPick" | "onChange" | "onJump">) {
  const { account, thing, title } = middle;
  const mark = account === null ? undefined : { account: account.mark };
  if (!("box" in middle)) {
    const { about, gone } = middle;
    const tab = thing.kind === "service" ? "vault" : "claude";
    const said = leading(about, tab);
    const row: ListRow = {
      key: "name",
      lead: thing.kind === "service" ? { icon: "KeyRound" } : mark,
      title,
      line: gone ? { look: said } : { text: said },
      go: () => onJump(tab),
    };
    return [row];
  }
  const { box, accountTitle, accountThing, how, choosable } = middle;
  const word = box?.word ?? T.noBox;
  const rows: ListRow[] = [
    { key: "name", lead: { project: thing.key, refs }, title },
    {
      key: "box",
      lead: { icon: "Box" },
      title: T.box,
      line: box?.dot
        ? { state: { word, dot: box.dot }, text: leading(null, "boxes") }
        : { text: leading(word, "boxes") },
      go: () => onJump("boxes"),
    },
    {
      key: "account",
      lead: mark ?? { icon: "User" },
      title: accountTitle,
      line: { text: choosable ? how : leading(how, "claude") },
      ...(choosable ? { action: { label: T.change, onPress: () => onChange("account") } } : {}),
      ...(accountThing !== null ? { go: () => onPick(accountThing) } : choosable ? {} : { go: () => onJump("claude") }),
    },
  ];
  return rows;
}
