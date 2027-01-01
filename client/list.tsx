import { useState, type ReactNode, type Ref } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { ProjectRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { BoxSign } from "./box-state";
import type { Mark } from "./claude-view";
import { mutedTextColor, pillColors, quietTextColor, stateWordColor, type CardLines, type Tone } from "./colors";
import { buttonRoom, type ButtonWords } from "./list-room";
import { cardDivider } from "./edges";
import { ROW, ROW_PADDING, SMALL_RADIUS, SPACE, TARGET } from "./shapes";
import { SoftPart } from "./soft";
import { textOf, typeScale } from "./type-scale";
import { LIST_TEXTS, SUMMARY_TEXTS, titleCase, type PillWord } from "./ui-texts";
import {
  AccountMark,
  AttentionCard,
  BoxDot,
  Button,
  IconButton,
  LearnMore,
  ProjectMark,
  Prose,
  StateDot,
  StatusPill,
  TickBox,
  Toggle,
  ToneIcon,
  useCardLines,
  useControlSizing,
  WordSlot,
} from "./visuals";
import { grow, Words } from "./words";

/*
 * The one list of the plugin (L26): sections, each a head and a card, and in the card one row per thing. A row is drawn
 * from its data alone, so no screen gives one a padding, a height or a place for its button of its own, and every list
 * reads the same: a mark, the thing's name, one quiet line under it, a pill where its state asks for one, at most one
 * button, and a chevron where a press on the row opens more. Its measures are Paseo's own settings row's (`ROW` in client/shapes.ts).
 */

/**
 * What stands before a row's text, in a slot of one width: a project's mark, an account's, a state's icon, or the plain
 * icon of a thing that has no mark of its own. `box` puts the state of the project's box on its mark, where the row does
 * not say it in words.
 */
export type RowLead =
  | { project: string; refs: ReadonlyMap<string, ProjectRef>; box?: BoxSign | null }
  | { account: Mark }
  | { tone: LeadTone }
  | { icon: string };

/** The states a row's icon can show, each with a word read aloud (`LIST_TEXTS.tones`). */
export type LeadTone = keyof typeof LIST_TEXTS.tones;

/** The quiet line under a row's name: a state with its dot, what asks for a look, then what else there is to say. */
export interface RowLine {
  state?: { word: string; dot: "on" | "off" | "bad" | "busy" } | null;
  /** In the warning colour ("Update available"). */
  look?: string | null;
  text?: string | null;
}

/** A row's one button. */
export interface RowAction {
  /**
   * What a press does, in Title Case. The button keeps its word while that is under way and only cannot be pressed
   * (`disabled`); what runs stands in the row's line, so nothing jumps.
   */
  label: string;
  /** Opens outside Paseo, such as the preview in the browser: the button carries ↗. */
  outside?: boolean;
  disabled?: boolean;
  onPress(): void;
}

/** A row's switch, in the place of its button. */
export interface RowSwitch {
  on: boolean;
  /** Read aloud in full, what it switches and for which row: the word over the column (`over`) is not repeated beside it. */
  label: string;
  disabled?: boolean;
  onChange(on: boolean): void;
}

/** A cross at a row's end, before its chevron: a press takes at once what the row stands for, and the page offers *Undo*. */
export interface RowCross {
  /** Read aloud in full, what goes from whom, as nothing else on it says so. */
  label: string;
  /** It takes no press now, while a change is under way: it stays where it is, with the keyboard's focus on it. */
  busy: boolean;
  onPress(): void;
  /** The cross itself, for a screen that moves the keyboard's focus there. */
  held?: Ref<View>;
}

/** Whether a row is marked for what is done with several at once: a tick at its end, in the chevron's place. */
export interface RowTick {
  on: boolean;
  /** Not to be changed now, such as while its dialog saves. */
  disabled?: boolean;
  onToggle(): void;
}

/** What happened to a row's thing, under the row until it is dismissed. */
export interface RowNote {
  key: string;
  tone: "success" | "warning" | "danger";
  text: string;
  onDismiss(): void;
}

/** One thing of a list. A row opens a part under it (`more`), leads elsewhere (`go`) or is marked (`tick`), never two. */
export type ListRow = {
  key: string;
  lead?: RowLead;
  title: string;
  line?: RowLine | null;
  /** Its state in a pill at the right, before its button and its chevron: only where there is something to say. */
  pill?: { word: PillWord; tone: Tone } | null;
  action?: RowAction | null;
  toggle?: RowSwitch | null;
  cross?: RowCross | null;
  /**
   * Always shown under the row, also while it is closed, such as an account's limits; it brings its own padding. A
   * press on it is one on the row, but on what takes one itself.
   */
  below?: ReactNode;
  /** Lies over the whole row, right in its box, so what measures it measures the row; it takes no press. */
  spot?: ReactNode;
  notes?: readonly RowNote[];
  /** What is pressed, for a screen that moves the keyboard's focus there. */
  press?: Ref<View>;
} & (
  | { more?: ReactNode; opened?: RowOpened; go?: undefined; tick?: undefined }
  | { more?: undefined; opened?: undefined; go(): void; tick?: undefined }
  | { more?: undefined; opened?: undefined; go?: undefined; tick?: RowTick }
);

/** Whether a row is open, where the screen says so instead of the row itself. */
export interface RowOpened {
  open: boolean;
  /** It holds something not saved: shown, and closed by no press, so nothing typed is ever out of sight. */
  held: boolean;
  onToggle(): void;
}

/** An explanation behind the info sign after a section's title, shown between the head and the card while open. */
export interface HeadInfo {
  /** What the sign opens, in Title Case, read aloud. */
  label: string;
  open: boolean;
  onToggle(): void;
  children: ReactNode;
}

/** A card of grey rows: how many rows will most likely stand there, and the line of their card. */
interface GreyCard {
  rows: number;
  lines: CardLines;
}

/** What stands at the right end of a section's head: one press for the whole section, such as reading it again. */
export interface HeadAction {
  /** What a press does, in Title Case, shown unless `said` stands there and always read out. */
  label: string;
  /** Shown in the label's place: how old what the section shows is ("Updated 10:02 PM"), or that it is being read. */
  said?: string;
  icon: string;
  /** While it is under way a spinner stands in the icon's place, and it cannot be pressed. */
  busy?: boolean;
  /** What takes the keyboard's focus back once what it opened is closed. */
  held?: Ref<View>;
  onPress(): void;
}

/**
 * A section of a page: its head, as quiet as Paseo's own, then its card. Where the section folds away (`fold`), a
 * chevron follows its title, as in Paseo's sidebar, and all of the head left of `action` is pressed. What there is to
 * explain stands behind an info sign after the title (`info`). At the right end
 * stands what a press does for the whole section (`action`), where the rows of the card end. While nothing it shows was
 * read yet (`reading`) grey rows stand in its card's place, as many and as high as the rows to come, so nothing moves
 * once they are there; what was read once stays shown while it is read again.
 */
export function Section({
  title,
  action = null,
  before = null,
  fold = null,
  info = null,
  reading = null,
  theme,
  children,
}: {
  title: string;
  action?: HeadAction | null;
  /** A second press for the whole section, left of `action`, such as updating every box of the list. */
  before?: HeadAction | null;
  fold?: { open: boolean; onToggle(): void } | null;
  info?: HeadInfo | null;
  /** While it is read for the first time: the grey rows in its card's place. */
  reading?: GreyCard | null;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const scale = typeScale(theme.fontSize);
  const sizing = useControlSizing();
  const quiet = quietTextColor(theme.colors);
  const words = { color: quiet, ...textOf("small", undefined, scale) };
  // What a finger hits is higher than the head's line, which is as high as its icon; that room takes none in the layout.
  const target = {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.s,
    minHeight: TARGET[sizing],
    marginVertical: (scale.px(ROW.chevron) - TARGET[sizing]) / 2,
  } as const;
  const heads = [before, action].filter((head) => head !== null);
  // Beside an info sign the title is as wide as its words, so the sign follows them.
  const flexGrow = info === null ? 1 : 0;
  const name =
    fold === null ? (
      <Text accessibilityRole="header" style={{ flexGrow, flexShrink: 1, ...words }}>
        {title}
      </Text>
    ) : (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: fold.open }}
        aria-expanded={fold.open}
        onPress={fold.onToggle}
        style={{ flexGrow, flexShrink: 1, ...target }}
      >
        <Text style={{ flexShrink: 1, ...words }}>{title}</Text>
        <Chevron down={fold.open} theme={theme} />
      </Pressable>
    );
  const body =
    // Cards of one section stand apart alike, however many it holds.
    reading === null ? <View style={{ gap: SPACE.m }}>{children}</View> : <GreyRows {...reading} theme={theme} />;
  return (
    <View style={{ marginBottom: SPACE.xl }}>
      <View
        style={{
          flexDirection: "row",
          // Where both don't fit beside each other (a phone), what is said goes under the title; no word is cut.
          flexWrap: "wrap",
          alignItems: "center",
          rowGap: SPACE.m,
          marginLeft: SPACE.xs,
          marginBottom: SPACE.m,
          // Where a finger's room reaches over the edge of the card below, the head is hit, not the card's first row.
          zIndex: 1,
        }}
      >
        {info === null ? (
          name
        ) : (
          // The sign stays beside the title where what `action` says goes under them.
          <View style={{ flexDirection: "row", alignItems: "center", flexGrow: 1, flexShrink: 1 }}>
            {name}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={info.label}
              accessibilityState={{ expanded: info.open }}
              aria-expanded={info.open}
              onPress={info.onToggle}
              style={({ pressed }) => ({
                ...target,
                minWidth: TARGET[sizing],
                justifyContent: "center",
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Icon name="Info" size={scale.px(ROW.chevron)} color={quiet} />
            </Pressable>
          </View>
        )}
        {heads.length === 0 ? null : (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              flexShrink: 1,
              justifyContent: "flex-end",
              columnGap: SPACE.l,
              // Where they break into lines, what a finger hits of one ends where that of the next begins.
              rowGap: TARGET[sizing] - scale.px(ROW.chevron),
              marginLeft: "auto",
              marginRight: ROW_PADDING + 1,
            }}
          >
            {heads.map((head) => (
              <HeadPress key={head.label} action={head} words={words} target={target} theme={theme} />
            ))}
          </View>
        )}
      </View>
      {info === null ? null : (
        <SoftPart open={info.open}>
          <View style={{ marginBottom: SPACE.m }}>{info.children}</View>
        </SoftPart>
      )}
      {fold === null ? body : <SoftPart open={fold.open}>{body}</SoftPart>}
    </View>
  );
}

/**
 * One press at the right end of a section's head (`HeadAction`): its words, then its icon. While it is under way a press
 * does nothing, but it is not `disabled`: a browser takes the keyboard's focus off a button that is, and whoever pressed
 * it would start again at the top of the page.
 */
function HeadPress({
  action,
  words,
  target,
  theme,
}: {
  action: HeadAction;
  words: TextStyle;
  target: ViewStyle;
  theme: PluginTheme;
}) {
  const icon = typeScale(theme.fontSize).px(ROW.chevron);
  const busy = action.busy === true;
  return (
    <Pressable
      ref={action.held}
      accessibilityRole="button"
      accessibilityLabel={action.said === undefined ? action.label : `${action.label}. ${action.said}`}
      accessibilityState={{ disabled: busy, busy }}
      aria-busy={busy}
      onPress={busy ? undefined : action.onPress}
      style={({ pressed }) => ({ ...target, flexShrink: 1, opacity: pressed && !busy ? 0.6 : 1 })}
    >
      <Text style={{ flexShrink: 1, textAlign: "right", ...words }}>{action.said ?? action.label}</Text>
      <View style={{ width: icon, alignItems: "center" }}>
        {busy ? (
          <ActivityIndicator size={12} color={mutedTextColor(theme.colors)} />
        ) : (
          <Icon name={action.icon} size={icon} color={quietTextColor(theme.colors)} />
        )}
      </View>
    </Pressable>
  );
}

/**
 * A tab, or a part of a page, of which nothing was read yet: the section that will stand there first, its head saying
 * that it is read, with as many grey rows as will most likely come.
 */
export function ReadingSection({ title, theme, ...reading }: { title: string; theme: PluginTheme } & GreyCard) {
  const action: HeadAction = { label: SUMMARY_TEXTS.checking, icon: "RotateCw", busy: true, onPress: nothing };
  return (
    <Section title={title} action={action} reading={reading} theme={theme}>
      {null}
    </Section>
  );
}

/** A section with sentences to explain it behind the info sign after its title, in a card of their own. */
export function InfoSection({
  title,
  info,
  lines,
  theme,
  ...rest
}: {
  title: string;
  info: readonly string[];
  /** The tab's card line (L7). */
  lines: CardLines;
  action?: HeadAction | null;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const about: HeadInfo = {
    label: titleCase(LIST_TEXTS.about(title)),
    open,
    onToggle: () => setOpen(!open),
    children: (
      <AttentionCard theme={theme} lines={lines}>
        <Prose lines={info} theme={theme} />
      </AttentionCard>
    ),
  };
  return <Section title={title} info={about} theme={theme} {...rest} />;
}

/** The edge of the text of a list's row with a mark, for what the row shows under it. */
export function underText(theme: PluginTheme): number {
  return ROW_PADDING + typeScale(theme.fontSize).px(ROW.lead) + SPACE.m;
}

/** The rows of a section while they are read (`Section`): one card of grey rows, read out as one word. */
function GreyRows({ rows, lines, theme }: GreyCard & { theme: PluginTheme }) {
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={SUMMARY_TEXTS.checking}
      accessibilityState={{ busy: true }}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        <AttentionCard theme={theme} lines={lines}>
          {Array.from({ length: rows }, (_, index) => (
            <GreyRow key={index} theme={theme} />
          ))}
        </AttentionCard>
      </View>
    </View>
  );
}

/** A row with nothing to read in it: a name and a quiet line of one space each, which are as high as words. */
const BLANK: ListRow = { key: "blank", title: "\u00a0", line: { text: "\u00a0" } };

/** One grey row: as high as a list's row because an empty one lies under it, with a bar for its mark, name and line. */
function GreyRow({ theme }: { theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  const bar = (width: number, height: number) => (
    <View
      style={{
        width: scale.px(width),
        maxWidth: "100%",
        height: scale.px(height),
        borderRadius: SMALL_RADIUS.meter,
        backgroundColor: theme.colors.surface2,
      }}
    />
  );
  return (
    <View>
      <Row row={BLANK} main={false} widths={[]} chevrons={false} theme={theme} />
      <View
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.m,
          paddingHorizontal: ROW_PADDING,
        }}
      >
        {bar(ROW.lead, ROW.lead)}
        <View style={{ flexShrink: 1, gap: SPACE.s }}>
          {bar(120, 10)}
          {bar(240, 8)}
        </View>
      </View>
    </View>
  );
}

/** What a press opens: to the right while closed and where it leads elsewhere, down while open. */
function Chevron({ down, theme }: { down: boolean; theme: PluginTheme }) {
  return (
    <Icon
      name={down ? "ChevronDown" : "ChevronRight"}
      size={typeScale(theme.fontSize).px(ROW.chevron)}
      color={quietTextColor(theme.colors)}
    />
  );
}

/**
 * A list: one card with a row per thing. Its buttons are as wide as its widest, also as wide as those of `room` (the
 * other words a button of this list may have, so lists beside each other agree and a changed word moves nothing). At
 * most one button is the main one, the next thing to do: that of the row `next` names. Where its rows have switches, the
 * word for all of them stands once over their column (`over`); each switch is read with its full name (`RowSwitch`).
 */
export function List({
  rows,
  next = null,
  room = [],
  over = null,
  first = null,
  last = null,
  lines,
  theme,
}: {
  rows: readonly ListRow[];
  next?: string | null;
  room?: readonly ButtonWords[];
  over?: string | null;
  /** Stands first in the card, such as what a press on its rows does to agents that run (`RowMore`). */
  first?: ReactNode;
  /** Stands last in the card, such as the save line of what its rows hold. */
  last?: ReactNode;
  lines: CardLines;
  theme: PluginTheme;
}) {
  const { widths, chevrons } = endsOf(rows, room);
  return (
    <AttentionCard theme={theme} lines={lines}>
      {first}
      {over === null ? null : <Over key="over" word={over} chevrons={chevrons} theme={theme} />}
      {rows.map((row) => (
        <Row key={row.key} row={row} main={row.key === next} widths={widths} chevrons={chevrons} theme={theme} />
      ))}
      {last}
    </AttentionCard>
  );
}

/** What the rows of one list share at their right end: how wide their buttons are, and whether a chevron follows. */
function endsOf(rows: readonly ListRow[], room: readonly ButtonWords[]): { widths: ButtonWords[]; chevrons: boolean } {
  return {
    widths: buttonRoom([...rows.flatMap((row) => (row.action ? [row.action] : [])), ...room]),
    // Where a row of the list has a chevron too, what ends the rows without one keeps its room, so all end at one edge.
    chevrons: rows.some((row) => (row.action || row.pill || row.toggle || row.cross) && opens(row)),
  };
}

/** Rows of a list in what a row opens: the same rows, each under a line in the card's own colour, without a card in the card. */
export function MoreRows({ rows, theme }: { rows: readonly ListRow[]; theme: PluginTheme }) {
  const line = cardDivider(theme, useCardLines());
  const { widths, chevrons } = endsOf(rows, []);
  return (
    <View style={{ marginTop: SPACE.m }}>
      {rows.map((row) => (
        <View key={row.key} style={line}>
          <Row row={row} main={false} widths={widths} chevrons={chevrons} theme={theme} />
        </View>
      ))}
    </View>
  );
}

/** The word over a list's switches (`over`), ending where they do; not read aloud, as each switch says its full name. */
function Over({ word, chevrons, theme }: { word: string; chevrons: boolean; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{
        flexDirection: "row",
        justifyContent: "flex-end",
        paddingHorizontal: ROW_PADDING,
        paddingVertical: SPACE.s,
      }}
    >
      <Text style={{ color: quietTextColor(theme.colors), ...textOf("small", "small", scale) }}>{word}</Text>
      {chevrons ? <View style={{ width: SPACE.m + scale.px(ROW.chevron) - ROW.chevronOut }} /> : null}
    </View>
  );
}

/**
 * What a row opens (`more`): its facts (`children`), then what there is to explain (`notes`, with a link out of Paseo to
 * where more stands), then what else can be done with the thing, each a button as small as the row's own and all equally
 * wide. A button that opens a dialog ends with "…".
 */
export function RowMore({
  notes = [],
  link = null,
  actions,
  theme,
  children,
}: {
  notes?: readonly string[];
  link?: { href: string; about: string } | null;
  actions: readonly RowAction[];
  theme: PluginTheme;
  children?: ReactNode;
}) {
  const scale = typeScale(theme.fontSize);
  const sizing = useControlSizing();
  const block = { paddingHorizontal: ROW_PADDING, paddingTop: SPACE.m } as const;
  const widths = buttonRoom(actions);
  return (
    <View style={{ paddingBottom: notes.length + actions.length === 0 ? 0 : SPACE.l }}>
      {children}
      {notes.length === 0 ? null : (
        <View style={{ ...block, gap: SPACE.xs, maxWidth: scale.px(ROW.text) + 2 * ROW_PADDING }}>
          {notes.map((note) => (
            <Text key={note} style={{ color: quietTextColor(theme.colors), ...textOf("small", "small", scale) }}>
              {note}
            </Text>
          ))}
          {link === null ? null : (
            <View style={{ flexDirection: "row" }}>
              <LearnMore href={link.href} about={link.about} theme={theme} />
            </View>
          )}
        </View>
      )}
      {actions.length === 0 ? null : (
        <View
          style={{
            ...block,
            flexDirection: "row",
            flexWrap: "wrap",
            columnGap: SPACE.s,
            // Where they break into lines, what a finger hits of one ends where that of the next begins.
            rowGap: sizing === "touch" ? SPACE.m : SPACE.s,
          }}
        >
          {actions.map((action) => (
            <WordSlot
              key={action.label}
              sizers={sizersOf(widths, theme)}
              shown={
                <Button
                  size="small"
                  label={action.label}
                  outside={action.outside}
                  disabled={action.disabled}
                  onPress={action.onPress}
                  theme={theme}
                />
              }
              align="stretch"
            />
          ))}
        </View>
      )}
    </View>
  );
}

/** What makes a button's slot (`WordSlot`) as wide as the widest of `widths`, so buttons beside and under each other agree. */
function sizersOf(widths: readonly ButtonWords[], theme: PluginTheme): ReactNode[] {
  return widths.map((words) => (
    <Button
      key={`${words.label} ${words.outside === true}`}
      size="small"
      label={words.label}
      outside={words.outside}
      disabled
      onPress={nothing}
      theme={theme}
    />
  ));
}

/** Whether a press on the row opens something. */
const opens = (row: ListRow) => row.more !== undefined || row.go !== undefined;

/** A row's button read out with the name of its row: a list holds many of one word. */
const spoken = (action: RowAction, row: ListRow) => LIST_TEXTS.actionOn(action.label, row.title);

/**
 * `pointerEvents` of what lies over a row's press area and takes no press itself, only the button or switch in it, whose
 * own view says "auto". A style knows no "box-none" on the web: it is dropped there, and what lies over the row then takes
 * every press meant for it. There "none" does the same, as "auto" lifts it for what stands within.
 */
export const OVER_ROW = Platform.OS === "web" ? "none" : "box-none";

/**
 * A row, built as Paseo's own (`PressRow` in its `components/ui/press-row.tsx`): what is pressed lies under the row's
 * content and fills it, and the button is its sibling above it, since a button in a button is no valid markup and a
 * press on it would press the row too. A row that opens nothing is no button.
 */
function Row({
  row,
  main,
  widths,
  chevrons,
  theme,
}: {
  row: ListRow;
  main: boolean;
  widths: readonly ButtonWords[];
  chevrons: boolean;
  theme: PluginTheme;
}) {
  const [own, setOwn] = useState(false);
  const [over, setOver] = useState(false);
  const { open, held, onToggle } = row.opened ?? { open: own, held: false, onToggle: () => setOwn(!own) };
  const shown = open || held;
  const scale = typeScale(theme.fontSize);
  const sizing = useControlSizing();
  const { action, pill, toggle, cross, tick } = row;
  const pressed = opens(row) || tick !== undefined;
  const press = (state: { pressed: boolean }) =>
    ({
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      outlineOffset: -2,
      backgroundColor: state.pressed ? theme.colors.surface2 : "transparent",
    }) as const;
  return (
    <View>
      <View
        onPointerEnter={() => setOver(true)}
        onPointerLeave={() => setOver(false)}
        style={{ backgroundColor: pressed && over ? theme.colors.surface2 : "transparent" }}
      >
        {tick ? (
          <Pressable
            ref={row.press}
            accessibilityRole="checkbox"
            accessibilityLabel={row.title}
            accessibilityState={{ checked: tick.on, disabled: tick.disabled === true }}
            aria-checked={tick.on}
            disabled={tick.disabled}
            onPress={tick.onToggle}
            style={press}
          />
        ) : pressed ? (
          <Pressable
            ref={row.press}
            accessibilityRole="button"
            accessibilityLabel={row.title}
            {...(row.go === undefined
              ? { accessibilityState: { expanded: shown, disabled: held }, "aria-expanded": shown }
              : {})}
            disabled={held}
            onPress={row.go ?? onToggle}
            style={press}
          />
        ) : null}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            padding: ROW_PADDING,
            minHeight: ROW.minHeight[sizing],
            pointerEvents: pressed ? OVER_ROW : "auto",
          }}
        >
          <View
            style={{
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              pointerEvents: pressed ? "none" : "auto",
            }}
          >
            {row.lead === undefined ? null : <LeadSlot lead={row.lead} theme={theme} />}
            <View style={{ flexShrink: 1, minWidth: 0, maxWidth: scale.px(ROW.text) }}>
              <Text
                // The name of the button the row is; read once.
                accessibilityElementsHidden={pressed}
                importantForAccessibility={pressed ? "no" : "auto"}
                aria-hidden={pressed}
                style={{ color: theme.colors.foreground, ...textOf("base", undefined, scale) }}
              >
                {row.title}
              </Text>
              {row.line ? <Line line={row.line} theme={theme} /> : null}
            </View>
          </View>
          {pill ? (
            // A press on it is one on the row, as on the text.
            <View style={{ flexShrink: 0, marginLeft: ROW.apart[sizing], pointerEvents: "none" }}>
              <StatusPill tone={pill.tone} label={pill.word} theme={theme} />
            </View>
          ) : null}
          {action ? (
            // The button's own room above and below makes no row higher.
            <View
              style={{
                marginVertical: -ROW_PADDING,
                marginLeft: pill ? SPACE.s : ROW.apart[sizing],
                pointerEvents: "auto",
              }}
            >
              <WordSlot
                sizers={sizersOf(widths, theme)}
                shown={
                  main ? (
                    <Button
                      kind="main"
                      size="small"
                      label={action.label}
                      outside={action.outside}
                      disabled={action.disabled}
                      accessibilityLabel={spoken(action, row)}
                      onPress={action.onPress}
                      theme={theme}
                    />
                  ) : (
                    <Button
                      size="small"
                      label={action.label}
                      outside={action.outside}
                      disabled={action.disabled}
                      accessibilityLabel={spoken(action, row)}
                      onPress={action.onPress}
                      theme={theme}
                    />
                  )
                }
                align="stretch"
              />
            </View>
          ) : null}
          {toggle ? (
            <View style={{ marginLeft: ROW.apart[sizing], pointerEvents: "auto" }}>
              <Toggle
                on={toggle.on}
                label={toggle.label}
                disabled={toggle.disabled}
                onChange={toggle.onChange}
                theme={theme}
              />
            </View>
          ) : null}
          {cross ? (
            // What a finger hits of it makes no row higher.
            <View style={{ marginVertical: -ROW_PADDING, marginLeft: SPACE.s, pointerEvents: "auto" }}>
              <Cross cross={cross} theme={theme} />
            </View>
          ) : null}
          {tick ? (
            <View style={{ marginLeft: SPACE.m, pointerEvents: "none" }}>
              <TickBox on={tick.on} theme={theme} />
            </View>
          ) : pressed ? (
            // Its ink ends where a button would, not its box.
            <View style={{ marginLeft: SPACE.m, marginRight: -ROW.chevronOut, pointerEvents: "none" }}>
              <Chevron down={shown} theme={theme} />
            </View>
          ) : (action || pill || toggle || cross) && chevrons ? (
            <View style={{ width: SPACE.m + scale.px(ROW.chevron) - ROW.chevronOut }} />
          ) : null}
        </View>
        {row.below ? <View style={{ pointerEvents: pressed ? OVER_ROW : "auto" }}>{row.below}</View> : null}
        {row.spot}
      </View>
      {(row.notes ?? []).map((note) => (
        <Note key={note.key} note={note} led={row.lead !== undefined} theme={theme} />
      ))}
      {row.more === undefined ? null : <SoftPart open={shown}>{row.more}</SoftPart>}
    </View>
  );
}

const nothing = () => undefined;

/** A row's cross (`RowCross`). While it is busy it is not `disabled`, which would take the keyboard's focus off it (`HeadPress`). */
function Cross({ cross, theme }: { cross: RowCross; theme: PluginTheme }) {
  const target = TARGET[useControlSizing()];
  return (
    <Pressable
      ref={cross.held}
      accessibilityRole="button"
      accessibilityLabel={cross.label}
      accessibilityState={{ disabled: cross.busy }}
      aria-disabled={cross.busy}
      onPress={cross.busy ? undefined : cross.onPress}
      style={({ pressed }) => ({
        width: target,
        height: target,
        alignItems: "center",
        justifyContent: "center",
        opacity: pressed && !cross.busy ? 0.6 : 1,
      })}
    >
      <Icon
        name="X"
        size={typeScale(theme.fontSize).px(ROW.chevron)}
        color={cross.busy ? mutedTextColor(theme.colors) : quietTextColor(theme.colors)}
      />
    </Pressable>
  );
}

/** A row's mark in its slot, so the text of every row starts at one edge, whatever the mark's own size. */
function LeadSlot({ lead, theme }: { lead: RowLead; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View style={{ width: scale.px(ROW.lead), marginRight: SPACE.m, alignItems: "center", flexShrink: 0 }}>
      {"tone" in lead ? (
        <View accessible accessibilityRole="image" accessibilityLabel={LIST_TEXTS.tones[lead.tone]}>
          <ToneIcon tone={lead.tone} size={scale.px(ROW.lead)} theme={theme} />
        </View>
      ) : "account" in lead ? (
        <AccountMark mark={lead.account} theme={theme} />
      ) : "icon" in lead ? (
        <Icon name={lead.icon} size={scale.px(ROW.lead)} color={quietTextColor(theme.colors)} />
      ) : (
        <View
          {...(lead.box ? { accessible: true, accessibilityRole: "image", accessibilityLabel: lead.box.said } : {})}
        >
          <BoxDot box={lead.box ?? null} on={theme.colors.surface1} theme={theme}>
            <ProjectMark id={lead.project} refs={lead.refs} theme={theme} />
          </BoxDot>
        </View>
      )}
    </View>
  );
}

/** The quiet line under a row's name (`RowLine`). The spinner of what is under way takes the dot's room, so no word moves. */
function Line({ line, theme }: { line: RowLine; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  const { state = null } = line;
  const parts = [
    ...(state === null ? [] : [{ text: state.word, color: stateWordColor(state.dot, theme.colors) }]),
    ...(line.look ? [{ text: line.look, color: pillColors("warning", theme.colors).text }] : []),
    ...(line.text ? [{ text: line.text, color: quietTextColor(theme.colors) }] : []),
  ];
  if (parts.length === 0) return null;
  return (
    // As high as Paseo's own line under a row's name, with more air where it breaks.
    <View style={{ flexDirection: "row", marginTop: 2, marginBottom: -2 }}>
      {state === null ? null : (
        <View
          style={{
            width: 8,
            height: scale.smallLine,
            marginRight: SPACE.s,
            // The spinner is wider than the dot: it starts where the dot would, at the edge of the text above.
            alignItems: "flex-start",
            justifyContent: "center",
          }}
        >
          <StateDot dot={state.dot} theme={theme} />
        </View>
      )}
      <Text style={{ flexShrink: 1, color: quietTextColor(theme.colors), ...textOf("small", "small", scale) }}>
        {parts.map((part, index) => (
          <Text key={part.text} style={{ color: part.color }}>
            {index === 0 ? part.text : ` · ${part.text}`}
          </Text>
        ))}
      </Text>
    </View>
  );
}

/**
 * What happened to a row's thing (`RowNote`), under the row on a tint of its colour, its text at the edge of the row's
 * own (`led`: the row has a mark), with a button that dismisses it.
 */
function Note({ note, led, theme }: { note: RowNote; led: boolean; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  const colors = pillColors(note.tone, theme.colors);
  const target = TARGET[useControlSizing()];
  const icon = scale.px(ROW.lead);
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        padding: ROW_PADDING,
        backgroundColor: colors.fill,
      }}
    >
      <View style={{ height: scale.smallLine, justifyContent: "center", marginRight: led ? SPACE.m : SPACE.s }}>
        <Icon name={colors.icon} size={icon} color={colors.text} />
      </View>
      <Text style={{ flex: 1, color: colors.text, ...textOf("small", "small", scale) }}>{note.text}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={LIST_TEXTS.dismiss}
        onPress={note.onDismiss}
        style={{
          width: target,
          height: target,
          alignItems: "flex-end",
          justifyContent: "center",
          marginVertical: (scale.smallLine - target) / 2,
          marginRight: -ROW.crossOut,
        }}
      >
        <Icon name="X" size={scale.px(ROW.chevron)} color={colors.text} />
      </Pressable>
    </View>
  );
}

/** One of the icon buttons that move a row of a `PlaceList`. */
export type PlaceButton = Omit<Parameters<typeof IconButton>[0], "theme">;

/** A row of a `PlaceList`. */
export interface PlaceRow {
  key: string;
  /** Its place in the order, from 1; null for what stands outside it, left out where the rows have numbers of their own. */
  place?: number | null;
  /** The account's; a row without one starts at the dialog's edge. */
  mark?: Mark;
  title: string;
  /** In bold, such as the one row that is moved among others that stand still. */
  strong?: boolean;
  line: string | null;
  buttons: readonly PlaceButton[];
}

/**
 * The rows of a dialog that puts things in order: each with its place and its mark where it has them, its name over a
 * quiet line, and icon buttons that move it. Its rows have the height and the lines of a `List`'s, without its card, as the dialog is one.
 */
export function PlaceList({ rows, theme }: { rows: readonly PlaceRow[]; theme: PluginTheme }) {
  const minHeight = ROW.minHeight[useControlSizing()];
  const { px } = grow(theme);
  const quiet = quietTextColor(theme.colors);
  return (
    <View>
      {rows.map(({ key, place, mark, title, strong = false, line, buttons }, i) => (
        <View
          key={key}
          style={{
            flexDirection: "row",
            alignItems: "center",
            minHeight,
            ...(i > 0 ? cardDivider(theme, "paseo") : {}),
          }}
        >
          {place === undefined ? null : (
            <Words
              theme={theme}
              size="small"
              line="small"
              style={{ width: px(24), color: quiet, fontVariant: ["tabular-nums"] }}
            >
              {place === null ? "" : String(place)}
            </Words>
          )}
          {mark === undefined ? null : <AccountMark mark={mark} theme={theme} />}
          <View
            style={{
              flex: 1,
              minWidth: 0,
              marginLeft: mark === undefined ? 0 : SPACE.m,
              paddingVertical: SPACE.s,
            }}
          >
            <Words
              theme={theme}
              size="base"
              line="base"
              weight={strong ? "semibold" : undefined}
              style={{ color: theme.colors.foreground }}
            >
              {title}
            </Words>
            {line === null ? null : (
              <Words theme={theme} size="small" line="small" style={{ color: quiet }}>
                {line}
              </Words>
            )}
          </View>
          {buttons.map((button) => (
            <IconButton key={button.icon} {...button} theme={theme} />
          ))}
        </View>
      ))}
    </View>
  );
}
