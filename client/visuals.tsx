import { Children, createContext, isValidElement, useContext, useState, type ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { ProjectRef } from "@getpaseo/plugin/client";
import { ExternalLink, Icon, Modal, ProjectIcon, SettingsRow } from "@getpaseo/plugin/client/ui";
import type { BoxSign } from "./box-state";
import type { Mark } from "./claude-view";
import {
  buttonColors,
  dotColor,
  markColors,
  meterColor,
  pillColors,
  quietTextColor,
  segmentTrack,
  selectionColors,
  mutedTextColor,
  stateWordColor,
  strongerColors,
  switchColors,
  type ButtonKind,
  type CardLines,
  type Tone,
} from "./colors";
import {
  ACCOUNT_MARK,
  BUTTON,
  BUTTON_HEIGHT,
  type ButtonSize,
  controlSizing,
  type ControlSizing,
  SWITCH,
  MORE_BLEED,
  MORE_CHEVRON,
  MORE_GAP,
  MORE_LINE,
  moreLabel,
  PHONE_MAX,
  PROJECT_MARK,
  ROW,
  ROW_PADDING,
  SMALL_RADIUS,
  SPACE,
  TARGET,
} from "./shapes";
import { cardDivider, cardEdge, CORNERS } from "./edges";
import { fieldOf, textOf, typeScale, WEIGHTS, type TypeScale } from "./type-scale";
import { DIALOG_TEXTS, DISCLOSURE_TEXTS, SAVE_TEXTS, spokenLine, SUMMARY_TEXTS, type PillWord } from "./ui-texts";
import { SoftPart } from "./soft";

export type { ButtonKind, CardLines, Tone };

/**
 * The plugin's own pieces of a settings page, drawn like the Switchboard plugin's (spacing, type
 * scale, pills) so the two read as one. Every text size comes from the type scale of Paseo's
 * Interface size (`typeScale` of `theme.fontSize`, `client/type-scale.ts`), so a piece redraws at
 * the new size with the theme; Paseo's row padding is not part of `PluginTheme`.
 */
const NOTICE_PADDING = 12;

/** The height of a state pill at scale 1 (`StatusPill`), the same at every tone; it grows with its word. */
const PILL_HEIGHT = 22;

const PhoneContext = createContext(false);

/**
 * The edge of the card around a piece (`CardLines`), which its own inner lines follow: what an `AttentionCard` holds
 * reads it here, so no screen can hand on another. Paseo's own cards and dialogs have Paseo's border.
 */
const CardLinesContext = createContext<CardLines>("paseo");

/**
 * A tab's page: measures its width and tells the pieces drawn in it whether it is a phone's (narrower than
 * `PHONE_MAX`), so every row and More line with a pill follows one phone rule. Until measured, Paseo's compact
 * layout says it. It also keeps the room above what every tab starts with, on top of the 16 Paseo gives a settings page.
 */
export function Page({ compact, children }: { compact: boolean; children: ReactNode }) {
  const [width, setWidth] = useState<number | null>(null);
  const phone = width === null ? compact : width < PHONE_MAX;
  return (
    <View style={{ paddingTop: SPACE.s }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <PhoneContext.Provider value={phone}>{children}</PhoneContext.Provider>
    </View>
  );
}

/** Whether the page this is drawn in is a phone's (`Page`). */
export function usePhone(): boolean {
  return useContext(PhoneContext);
}

/**
 * A short state word with an icon on a pill, coloured as Paseo's status badges: a tint of the state's colour, never an
 * edge (L17). The word and the icon carry the state, so colour is never the only signal.
 */
export function StatusPill({ tone, label, theme }: { tone: Tone; label: PillWord; theme: PluginTheme }) {
  const colors = pillColors(tone, theme.colors);
  const scale = typeScale(theme.fontSize);
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        height: scale.px(PILL_HEIGHT),
        borderRadius: 9999,
        backgroundColor: colors.fill,
        paddingHorizontal: 8,
      }}
    >
      <Icon name={colors.icon} size={scale.small} color={colors.text} />
      <Text style={{ color: colors.text, fontSize: scale.small }}>{label}</Text>
    </View>
  );
}

/**
 * A state's icon without its pill, in the pill's text colour of `tone` (`pillColors`): the tone's own icon, or `name`
 * where the icon says something of its own. It carries no words; what holds it says them.
 */
export function ToneIcon({ tone, name, size, theme }: { tone: Tone; name?: string; size: number; theme: PluginTheme }) {
  const colors = pillColors(tone, theme.colors);
  return <Icon name={name ?? colors.icon} size={size} color={colors.text} />;
}

/**
 * Whether touch is the device's primary input, read once as Paseo reads it (`hasTouchPrimaryPointer` in Paseo's
 * `pointer-capabilities.ts`): always in a native build, on the web where the primary pointer is coarse.
 */
const TOUCH_PRIMARY = Platform.OS !== "web" || touchPrimaryOnWeb();

function touchPrimaryOnWeb(): boolean {
  const { matchMedia } = globalThis as { matchMedia?: (query: string) => { matches: boolean } };
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

/** How Paseo sizes its controls on this device and window (`controlSizing`). */
export function useControlSizing(): ControlSizing {
  const { width } = useWindowDimensions();
  return controlSizing(width, TOUCH_PRIMARY);
}

/** The least height of what a press hits here (`TARGET`), for a line a screen draws itself (L13 names which). */
export function usePressHeight(): number {
  return TARGET[useControlSizing()];
}

/**
 * The plugin's one switch, drawn as Paseo's own (its sizes `SWITCH`, its colours `switchColors`), for a line of the
 * plugin's where Paseo's `SettingsSwitch`, a whole settings row, does not fit; Paseo hands plugins no bare switch.
 * Locked, it is drawn at half strength as Paseo's. It changes at once: a move belongs to `client/soft.tsx` (L11).
 */
export function Toggle({
  on,
  label,
  disabled = false,
  onChange,
  theme,
}: {
  on: boolean;
  label: string;
  disabled?: boolean;
  onChange(on: boolean): void;
  theme: PluginTheme;
}) {
  const sizing = useControlSizing();
  const size = SWITCH[sizing];
  // What a finger hits is higher than the track; that room takes none in the layout.
  const room = (TARGET[sizing] - size.height) / 2;
  const colors = switchColors(on, theme.colors);
  const inset = (size.height - size.thumb) / 2;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled }}
      aria-checked={on}
      disabled={disabled}
      onPress={() => onChange(!on)}
      style={{ paddingVertical: room, marginVertical: -room, opacity: disabled ? 0.5 : 1 }}
    >
      <View
        style={{
          width: size.width,
          height: size.height,
          borderRadius: 9999,
          padding: inset,
          justifyContent: "center",
          alignItems: on ? "flex-end" : "flex-start",
          backgroundColor: colors.track,
        }}
      >
        <View
          style={{
            width: size.thumb,
            height: size.thumb,
            borderRadius: 9999,
            backgroundColor: colors.thumb,
            boxShadow: colors.shadow,
          }}
        />
      </View>
    </Pressable>
  );
}

/**
 * A button that is only an icon, for a line with several of them, such as an account's place in an order: `label` says
 * the whole deed with its thing, as nothing else on it does. `held` gets its view, to move the focus to it.
 */
export function IconButton({
  icon,
  label,
  disabled,
  onPress,
  held,
  theme,
}: {
  icon: string;
  label: string;
  disabled: boolean;
  onPress(): void;
  held?: (view: View | null) => void;
  theme: PluginTheme;
}) {
  const target = Math.max(TARGET[useControlSizing()], SPACE.xl + SPACE.s);
  return (
    <Pressable
      ref={held}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{ width: target, height: target, alignItems: "center", justifyContent: "center" }}
    >
      <Icon
        name={icon}
        size={typeScale(theme.fontSize).px(ROW.lead)}
        color={disabled ? mutedTextColor(theme.colors) : theme.colors.foreground}
      />
    </Pressable>
  );
}

/** What a button says in its label's place while what it does is under way, and whether it is now. */
export interface ButtonWork {
  /** In Title Case, as the label is: "Saving…". */
  word: string;
  now: boolean;
}

/** How long (ms) a red button takes no press after it came up: as long as systems wait for the second one of a double click. */
const ASKED_AFTER = 500;

/**
 * A button's press by its kind: a red one confirms what another press just asked, and may come up under that very press.
 * The second one of a double click then answers nothing: who confirms has had the time to see the question.
 */
function usePress(kind: ButtonKind, onPress: () => void): () => void {
  const [since] = useState(() => Date.now());
  if (kind !== "delete") return onPress;
  return () => {
    if (Date.now() - since >= ASKED_AFTER) onPress();
  };
}

/**
 * A round button with a verb on it, of one of two kinds and the delete confirmation (`ButtonKind`), in the colours of
 * its kind (`buttonColors`), with an optional icon after the label, in one of Paseo's two sizes (`BUTTON`,
 * `BUTTON_HEIGHT`): `small` in the row of a list and in what a row opens, else as high as Paseo's `SettingsAction`. A
 * finger hits at least `TARGET` of it, also where the button drawn is lower; that room takes none in the layout. With
 * `outside` it opens something outside Paseo: it carries Paseo's ↗ and is read as a link. Disabled, it takes the
 * disabled colours (`buttonColors`) and does nothing. With `work` it says itself that it works, where no row does: it
 * can't be pressed then, and is as wide as the longer of its two words at all times, so nothing moves.
 * Paseo's `SettingsAction` draws its button with an edge, so it stands only in a card without one of these (L13).
 */
export function Button({
  label,
  kind = "side",
  size = "normal",
  icon,
  outside = false,
  disabled: off = false,
  work = null,
  expanded,
  accessibilityLabel,
  onPress,
  theme,
}: {
  label: string;
  kind?: ButtonKind;
  size?: ButtonSize;
  icon?: string;
  /** Opens outside Paseo, such as a box's preview in the browser. */
  outside?: boolean;
  disabled?: boolean;
  work?: ButtonWork | null;
  /** For a button that shows or hides something: whether it is shown. */
  expanded?: boolean;
  accessibilityLabel?: string;
  onPress(): void;
  theme: PluginTheme;
}) {
  const press = usePress(kind, onPress);
  const working = work?.now === true;
  const disabled = off || working;
  const colors = buttonColors(kind, theme.colors, disabled);
  const scale = typeScale(theme.fontSize);
  const sizing = useControlSizing();
  const shape = BUTTON[size];
  const height = BUTTON_HEIGHT[size][sizing];
  const target = Math.max(height, TARGET[sizing]);
  const drawn = outside ? "ExternalLink" : icon;
  const words = (text: string) => (
    <Text
      key={text}
      numberOfLines={1}
      style={{
        color: colors.text,
        fontWeight: WEIGHTS.medium,
        ...(size === "small" ? textOf("small", "small", scale) : textOf("base", "base", scale)),
      }}
    >
      {text}
    </Text>
  );
  return (
    <Pressable
      accessibilityRole={outside ? "link" : "button"}
      accessibilityLabel={working ? work.word : (accessibilityLabel ?? label)}
      accessibilityState={{ disabled, busy: working, ...(expanded === undefined ? {} : { expanded }) }}
      aria-expanded={expanded}
      disabled={disabled}
      onPress={press}
      style={{ minHeight: target, marginVertical: (height - target) / 2, justifyContent: "center" }}
    >
      {({ pressed }) => (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: shape.gap,
            minHeight: height,
            paddingHorizontal: shape.padding,
            borderRadius: 9999,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.fill,
            opacity: pressed && !disabled ? 0.85 : 1,
          }}
        >
          {work === null ? (
            words(label)
          ) : (
            <WordSlot
              sizers={[words(label), words(work.word)]}
              shown={words(working ? work.word : label)}
              align="center"
            />
          )}
          {drawn === undefined ? null : <Icon name={drawn} size={scale.px(shape.icon)} color={colors.text} />}
        </View>
      )}
    </Pressable>
  );
}

/**
 * One of a few tiles of which one is chosen (a big number that chooses how a list is sorted), in the colours of a choice
 * (`selectionColors`): chosen, Paseo's accent as its edge over a light tint of it; unchosen, a card with the tab's
 * edge (`lines`), a step darker while pressed. `layout` places it (its share of the line), never its colours; `children`
 * draws its content in the words' colours it is handed.
 */
export function SelectTile({
  chosen,
  lines,
  accessibilityLabel,
  layout,
  onPress,
  theme,
  children,
}: {
  chosen: boolean;
  /** The tab's card lines (L7): its unchosen edge. */
  lines: CardLines;
  accessibilityLabel: string;
  layout: Pick<ViewStyle, "flexGrow" | "flexShrink" | "flexBasis" | "minWidth">;
  onPress(): void;
  theme: PluginTheme;
  children(words: { text: string; quiet: string }): ReactNode;
}) {
  const colors = selectionColors("tile", chosen, theme.colors);
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: chosen }}
      onPress={onPress}
      style={({ pressed }) => ({
        ...layout,
        paddingHorizontal: 14,
        paddingVertical: 12,
        ...cardEdge(theme, lines),
        ...(chosen ? { borderColor: colors.edge } : null),
        backgroundColor: pressed && !chosen ? theme.colors.surface2 : colors.fill,
      })}
    >
      {children({ text: colors.text, quiet: colors.quiet })}
    </Pressable>
  );
}

/**
 * A row of a few segments of which one is chosen (Projects, Services or Accounts), drawn as Paseo's segmented control:
 * the chosen one a light pill on the grey track, its word in the text colour, the others quiet (`selectionColors`,
 * `segmentTrack`). Paseo's `SettingsSelect` is the choice wherever a whole settings row fits (the Connections sheet,
 * Messages, Claude accounts); this one stands where none does, above the Connections page's list and above the hosts of
 * the Resources screen, since Paseo hands plugins no bare segmented control.
 */
export function Segments<T extends string>({
  options,
  chosen,
  label,
  onChoose,
  theme,
}: {
  options: readonly T[];
  chosen: T;
  label(option: T): string;
  onChoose(option: T): void;
  theme: PluginTheme;
}) {
  const scale = typeScale(theme.fontSize);
  const sizing = useControlSizing();
  // What a finger hits is higher than the pill (its word with 5 above and below); that room takes none in the layout.
  const room = Math.max(0, (TARGET[sizing] - scale.smallLine - 10) / 2);
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        padding: 2,
        gap: 2,
        borderRadius: 9999,
        backgroundColor: segmentTrack(theme.colors),
      }}
    >
      {options.map((option) => {
        const on = option === chosen;
        const colors = selectionColors("segment", on, theme.colors);
        return (
          <Pressable
            key={option}
            accessibilityRole="tab"
            accessibilityLabel={label(option)}
            accessibilityState={{ selected: on }}
            aria-selected={on}
            onPress={() => onChoose(option)}
            style={{ paddingVertical: room, marginVertical: -room }}
          >
            <View
              style={{
                paddingHorizontal: 14,
                paddingVertical: 4,
                borderRadius: 9999,
                borderWidth: 1,
                borderColor: colors.edge,
                backgroundColor: colors.fill,
              }}
            >
              <Text
                style={{
                  color: on ? colors.text : colors.quiet,
                  fontSize: scale.small,
                  lineHeight: scale.smallLine,
                  fontWeight: on ? WEIGHTS.semibold : WEIGHTS.normal,
                }}
              >
                {label(option)}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * A tab's summary line, the same in every tab: its counts, when what they count was read ("Updated …"), then Refresh
 * right after it as a side button (`Button`), never a text link, saying so while it reads again; the tab's own buttons
 * (`children`) at the line's end. Without `counts` (a tab with nothing to count) only the tab's own buttons stand.
 */
export function SummaryLine({
  counts,
  updated,
  refreshing,
  onRefresh,
  theme,
  children,
}: {
  counts: string | null;
  updated: string | null;
  refreshing: boolean;
  onRefresh(): void;
  theme: PluginTheme;
  children?: ReactNode;
}) {
  const scale = typeScale(theme.fontSize);
  const quiet = { color: strongerColors(theme.colors).quietText, fontSize: scale.small };
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 18,
        rowGap: 8,
        paddingHorizontal: 4,
      }}
    >
      {counts !== null ? (
        <>
          <Text style={{ ...quiet, color: theme.colors.foreground }}>{counts}</Text>
          {updated !== null ? <Text style={quiet}>{updated}</Text> : null}
          <Button
            label={refreshing ? SUMMARY_TEXTS.refreshing : SUMMARY_TEXTS.refresh}
            disabled={refreshing}
            onPress={onRefresh}
            theme={theme}
          />
        </>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" }}>{children}</View>
    </View>
  );
}

/**
 * A slot as wide as the widest of `sizers` (each drawn without height, hidden from screen readers on the web, iOS and
 * Android, and from touches; a button among them is drawn disabled, so it cannot be focused either), so a
 * word or pill that changes in it never moves what stands beside it. Empty (`shown` null), it keeps the height of the
 * first sizer too, so a line that holds only it does not shrink or jump. With `align="stretch"` what is shown is as
 * wide as the slot, so buttons under each other are equally wide.
 */
export function WordSlot({
  sizers,
  shown,
  align,
}: {
  sizers: readonly ReactNode[];
  shown: ReactNode | null;
  align: "flex-start" | "center" | "flex-end" | "stretch";
}) {
  const hidden = {
    accessibilityElementsHidden: true,
    importantForAccessibility: "no-hide-descendants" as const,
    "aria-hidden": true,
    pointerEvents: "none" as const,
  };
  return (
    <View style={{ alignItems: align, flexShrink: 0 }}>
      {sizers.map((sizer, index) => (
        <View key={index} {...hidden} style={{ height: 0, overflow: "hidden" }}>
          {sizer}
        </View>
      ))}
      {shown ?? (
        <View {...hidden} style={{ opacity: 0 }}>
          {sizers[0]}
        </View>
      )}
    </View>
  );
}

/**
 * A box's state: a dot (or a spinner while something is under way) and the word, which carries the
 * state, so colour is never the only signal.
 */
export function StateLine({
  word,
  dot,
  theme,
}: {
  word: string;
  dot: "on" | "off" | "bad" | "busy";
  theme: PluginTheme;
}) {
  return (
    <View accessible accessibilityLabel={word} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <StateDot dot={dot} theme={theme} />
      <Text style={{ color: stateWordColor(dot, theme.colors), fontSize: typeScale(theme.fontSize).small }}>
        {word}
      </Text>
    </View>
  );
}

/** The dot of a box's state, or a spinner while something is under way; `StateLine` writes the word beside it. */
export function StateDot({ dot, theme }: { dot: "on" | "off" | "bad" | "busy"; theme: PluginTheme }) {
  if (dot === "busy") return <ActivityIndicator size={12} color={mutedTextColor(theme.colors)} />;
  return (
    <View
      style={{ width: 8, height: 8, borderRadius: SMALL_RADIUS.dot, backgroundColor: dotColor(dot, theme.colors) }}
    />
  );
}

/** The box of a tick, filled while it is set. It is no button: the whole line it stands in is pressed and says it is set. */
export function TickBox({ on, theme }: { on: boolean; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View
      style={{
        width: scale.px(18),
        height: scale.px(18),
        ...CORNERS.chip,
        borderWidth: 1.5,
        borderColor: on ? theme.colors.foreground : quietTextColor(theme.colors),
        backgroundColor: on ? theme.colors.foreground : "transparent",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {on ? <Icon name="Check" size={scale.px(14)} color={theme.colors.surface1} /> : null}
    </View>
  );
}

/** Where a line of a More panel leads: another tab, named for a screen reader. */
export interface FactJump {
  /** The tab it opens, in Title Case ("Open in Claude Accounts", `openIn`); the line says it after its label and value (`spokenLine`). */
  label: string;
  onPress(): void;
}

/** What every line of a More panel has besides its value. */
interface FactParts {
  label: string;
  /** What tells the line apart where labels repeat or are empty (a direction's routes after its first); its label else. */
  id?: string;
  /** A pill after the value, in a slot of its own. */
  pill?: ReactNode;
  /** A button that does something here ("Change…", "Copy"), with its words, at the line's right end. */
  action?: ReactNode;
}

/**
 * One line of a More panel: its label, its value (a text, or a piece such as an account's), a pill, and an action or a
 * jump to the tab this line leads to (the whole line is pressed to go there, and it shows only a chevron at its right
 * end). A line with a jump is read as its label, its value and the tab (`spokenLine`), so a value drawn as a piece
 * carries its words in `spoken`: the type needs them wherever a piece has a jump, and no line is read as the tab alone.
 */
export type Fact = FactParts &
  (
    | { value: string; spoken?: undefined; jump?: FactJump }
    | { value: ReactNode; spoken: string; jump?: FactJump }
    | { value: ReactNode; spoken?: undefined; jump?: undefined }
  );

/**
 * The one More panel of every tab: inside the card, under a hairline inset by the card's padding, on the card's own
 * fill. Each fact is a line at least `MORE_LINE` high, a hairline (`cardDivider`) between lines: the label in
 * quiet text in a column of `moreLabel` (`MORE_LABEL` at scale 1), then the value, its pill and its action, which
 * ends at the line's right end. A line that leads to another tab is pressed as a whole (`FactLine`) and shows only a
 * chevron there, in a column of `MORE_CHEVRON` at scale 1, and is read as its label, its value and the tab it opens
 * (`spokenLine`), wide and stacked alike. The values take the width from there to the line's right end, so a line
 * without an action or a jump gives its value all of it; every tab's values start at the same place. On a phone (or
 * `narrow`) the label, then the value across the width, then one line with the pill at the left and the action at the
 * right; a jump's chevron stays at the line's right end.
 */
export function Facts({
  facts,
  inset = ROW_PADDING,
  narrow,
  theme,
}: {
  facts: readonly Fact[];
  /** The card's padding, by which the panel is inset. */
  inset?: number;
  /** The lines one under the other, as on a phone; the page decides when not given. */
  narrow?: boolean;
  theme: PluginTheme;
}) {
  const phone = usePhone();
  const stacked = narrow ?? phone;
  const quiet = strongerColors(theme.colors).quietText;
  const scale = typeScale(theme.fontSize);
  const label = { color: quiet, fontSize: scale.small, lineHeight: scale.smallLine };
  const line = cardDivider(theme, useContext(CardLinesContext));
  return (
    <View style={{ marginHorizontal: inset, ...line, paddingVertical: 2 }}>
      {facts.map((fact, index) => {
        const spoken = spokenLine(fact);
        const divider = index > 0 ? line : {};
        const value = (
          <View
            style={{
              flex: stacked ? undefined : 1,
              minWidth: 0,
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
            }}
          >
            {typeof fact.value === "string" ? (
              <Text
                selectable
                style={{
                  flexShrink: 1,
                  color: theme.colors.foreground,
                  fontSize: scale.small,
                  lineHeight: scale.smallLine,
                }}
              >
                {fact.value}
              </Text>
            ) : (
              fact.value
            )}
          </View>
        );
        // A piece handed in as null is none: a line of its own for it would be empty.
        const under = (fact.pill ?? null) !== null || (fact.action ?? null) !== null;
        const chevron = fact.jump !== undefined ? <JumpChevron color={quiet} scale={scale} /> : null;
        if (stacked) {
          return (
            <View key={fact.id ?? fact.label} style={divider}>
              <FactLine
                jump={fact.jump}
                theme={theme}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: MORE_GAP,
                  minHeight: MORE_LINE,
                  paddingVertical: 8,
                }}
                spoken={spoken}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <Text style={label}>{fact.label}</Text>
                  {value}
                  {under ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                      {fact.pill}
                      <View style={{ marginLeft: "auto" }}>{fact.action}</View>
                    </View>
                  ) : null}
                </View>
                {chevron}
              </FactLine>
            </View>
          );
        }
        return (
          <View key={fact.id ?? fact.label} style={divider}>
            <FactLine
              jump={fact.jump}
              theme={theme}
              style={{
                flexDirection: "row",
                alignItems: "center",
                columnGap: MORE_GAP,
                minHeight: MORE_LINE,
                paddingVertical: 6,
              }}
              spoken={spoken}
            >
              <Text style={{ ...label, width: moreLabel(scale) }}>{fact.label}</Text>
              <View
                style={{
                  flex: 1,
                  minWidth: 0,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: MORE_GAP,
                }}
              >
                {value}
                {fact.pill}
                {fact.action}
                {chevron}
              </View>
            </FactLine>
          </View>
        );
      })}
    </View>
  );
}

/**
 * A line of a More panel, its fill reaching `MORE_BLEED` past its text at each side. One that leads to another tab is a
 * button as a whole, read as `spoken`: its label, its value and the tab it opens ("Box: Running. Open in Boxes"), with
 * the raised surface while pressed, on which every text of the line still reads at 4.5:1.
 */
function FactLine({
  jump,
  spoken,
  theme,
  style,
  children,
}: {
  jump: FactJump | undefined;
  spoken: string;
  theme: PluginTheme;
  style: ViewStyle;
  children: ReactNode;
}) {
  const frame: ViewStyle = { ...style, marginHorizontal: -MORE_BLEED, paddingHorizontal: MORE_BLEED };
  if (jump === undefined) return <View style={frame}>{children}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      onPress={jump.onPress}
      style={({ pressed }) => ({ ...frame, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}
    >
      {children}
    </Pressable>
  );
}

/** The chevron at the right end of a More line that leads to another tab, in its own column, with no words. */
function JumpChevron({ color, scale }: { color: string; scale: TypeScale }) {
  return (
    <View style={{ width: scale.px(MORE_CHEVRON), alignItems: "flex-end" }}>
      <Icon name="ChevronRight" size={scale.base} color={color} />
    </View>
  );
}

/**
 * A line inside a card that asks or warns, with an icon before it: in the warning colour, or the
 * danger colour for something that stops agents from working.
 */
export function Notice({
  text,
  theme,
  tone = "warning",
  under = false,
}: {
  text: string;
  theme: PluginTheme;
  tone?: "warning" | "danger";
  /** It belongs to the list row with a mark above it: its icon stands under the mark, its text under the row's own. */
  under?: boolean;
}) {
  const { text: color, icon } = pillColors(tone, theme.colors);
  const scale = typeScale(theme.fontSize);
  const place = under
    ? { gap: SPACE.m, marginTop: -SPACE.xs, paddingBottom: SPACE.m }
    : { gap: 8, paddingVertical: NOTICE_PADDING };
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", paddingHorizontal: ROW_PADDING, ...place }}>
      <View style={under ? { width: scale.px(ROW.lead), alignItems: "center", paddingTop: 2 } : { paddingTop: 2 }}>
        <Icon name={icon} size={scale.base} color={color} />
      </View>
      <Text style={{ flex: 1, color, fontSize: scale.small, lineHeight: scale.smallLine }}>{text}</Text>
    </View>
  );
}

/**
 * Sentences inside a card, padded as a settings row. Without a title they are the card's main
 * text; with one, the title reads as a row title and the sentences as muted text under it.
 */
export function Prose({
  title,
  lines,
  theme,
  children,
}: {
  title?: string;
  lines: readonly string[];
  theme: PluginTheme;
  children?: ReactNode;
}) {
  const scale = typeScale(theme.fontSize);
  const body = {
    color: title === undefined ? theme.colors.foreground : mutedTextColor(theme.colors),
    fontSize: scale.base,
    lineHeight: scale.baseLine,
  };
  return (
    <View style={{ padding: ROW_PADDING, gap: 8 }}>
      {title === undefined ? null : (
        <Text style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: WEIGHTS.semibold }}>
          {title}
        </Text>
      )}
      {lines.map((line, index) => (
        <Text key={index} style={body}>
          {line}
        </Text>
      ))}
      {children}
    </View>
  );
}

/**
 * The save line (L20): the last row of the card whose typed values it saves, never a card of its own between others, and
 * there only while something is typed that is not saved. It says Not saved yet with what is not (`unsaved`, the fields'
 * labels) as the row's error, with Save as the card's main button and, where the screen can go back, Discard beside it.
 */
export function SaveLine({
  unsaved,
  saving,
  locked = false,
  hint,
  onSave,
  onDiscard,
  theme,
}: {
  /** What is typed but not saved yet, as the fields' labels; null while everything is saved, and then there is no line. */
  unsaved: string | null;
  /** Whether a save runs: Save says so, and neither button can be pressed. */
  saving: boolean;
  /** Whether Save cannot be pressed for another reason (a value refused, the tab locked). */
  locked?: boolean;
  hint?: string;
  onSave(): void;
  onDiscard?: () => void;
  theme: PluginTheme;
}) {
  if (unsaved === null) return null;
  return (
    <SettingsRow label={SAVE_TEXTS.unsaved} hint={hint} error={unsaved}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {onDiscard !== undefined ? (
          <Button label={SAVE_TEXTS.discard} disabled={saving} onPress={onDiscard} theme={theme} />
        ) : null}
        <Button
          kind="main"
          label={SAVE_TEXTS.saveButton}
          work={{ word: SAVE_TEXTS.saving, now: saving }}
          disabled={locked}
          onPress={onSave}
          theme={theme}
        />
      </View>
    </SettingsRow>
  );
}

/** Whether a card's child is a save line with nothing to save, which draws nothing, so the card keeps no row for it. */
function isSaved(child: ReactNode): boolean {
  return isValidElement<{ unsaved?: string | null }>(child) && child.type === SaveLine && child.props.unsaved === null;
}

/**
 * A dialog of the plugin (F24): Paseo's own dialog with its head (title, icon, close), the title in Title Case (L6
 * checks it as a label), and the body below. `close` runs when Paseo closes it; a caller that must stay open (a write
 * under way) ignores it there. The one place the client opens Paseo's `Modal` (L12).
 */
export function Dialog({
  title,
  icon,
  open = true,
  close,
  children,
}: {
  title: string;
  icon?: ReactNode;
  open?: boolean;
  close(): void;
  children: ReactNode;
}) {
  return (
    <Modal title={title} icon={icon} open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <Modal.Content>{children}</Modal.Content>
    </Modal>
  );
}

/** A paragraph of a dialog; `quiet` for what stands under a field or a list: a rule, what goes, or what is wrong. */
export function DialogText({
  text,
  tone = "plain",
  theme,
}: {
  text: string;
  tone?: "plain" | "quiet" | "wrong";
  theme: PluginTheme;
}) {
  const scale = typeScale(theme.fontSize);
  const { foreground, statusDanger } = theme.colors;
  const color = { plain: foreground, quiet: quietTextColor(theme.colors), wrong: statusDanger }[tone];
  return (
    <Text style={{ color, ...(tone === "plain" ? textOf("base", "base", scale) : textOf("small", "small", scale)) }}>
      {text}
    </Text>
  );
}

/**
 * What more a dialog says before the press, under its sentences: how long it takes, what stays, what goes, as the lines
 * of a More panel at the dialog's own edge. Paseo draws a dialog outside the page, where `usePhone` says nothing, and on
 * a phone as wide as the window, so the window says whether each label stands above its value; `stacked` has it there
 * always, for a value of many lines, beside whose middle the label would stand.
 */
export function DialogFacts({
  facts,
  stacked = false,
  theme,
}: {
  facts: readonly Fact[];
  stacked?: boolean;
  theme: PluginTheme;
}) {
  const { width } = useWindowDimensions();
  return <Facts facts={facts} inset={0} narrow={stacked || width < PHONE_MAX} theme={theme} />;
}

/**
 * The end of every dialog that does something (F24): *Cancel*, always there to press, then the verb, in the accent or,
 * where something goes for good, red, which says so while the dialog stays open for what it does (`work`). `aside` is a
 * way to another dialog, at the left.
 */
export function DialogButtons({
  confirm,
  kind = "main",
  disabled = false,
  work = null,
  onConfirm,
  close,
  aside = null,
  theme,
}: {
  confirm: string;
  kind?: "main" | "delete";
  disabled?: boolean;
  work?: ButtonWork | null;
  onConfirm(): void;
  close(): void;
  aside?: { label: string; disabled: boolean; onPress(): void } | null;
  theme: PluginTheme;
}) {
  return (
    // With the gap of Paseo's dialog body above it, SPACE.xl.
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s, marginTop: SPACE.s }}>
      {aside === null ? null : (
        <Button label={aside.label} disabled={aside.disabled} onPress={aside.onPress} theme={theme} />
      )}
      <View style={{ flexDirection: "row", gap: SPACE.s, marginLeft: "auto" }}>
        <Button label={DIALOG_TEXTS.cancel} onPress={close} theme={theme} />
        {kind === "delete" ? (
          <Button kind="delete" label={confirm} work={work} disabled={disabled} onPress={onConfirm} theme={theme} />
        ) : (
          <Button kind="main" label={confirm} work={work} disabled={disabled} onPress={onConfirm} theme={theme} />
        )}
      </View>
    </View>
  );
}

/**
 * The title of a screen of its own in Paseo's main window (the threads screen), with the sentence that says what it
 * shows under it: the only text at the title size (L18). A settings tab has none, since Paseo names the tab.
 */
export function ScreenTitle({ title, lead, theme }: { title: string; lead: string; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View style={{ gap: 4, paddingHorizontal: 4 }}>
      <Text
        accessibilityRole="header"
        style={{ color: theme.colors.foreground, fontWeight: WEIGHTS.medium, ...textOf("title", "title", scale) }}
      >
        {title}
      </Text>
      <Text style={{ color: strongerColors(theme.colors).quietText, ...textOf("base", "base", scale) }}>{lead}</Text>
    </View>
  );
}

/**
 * What tells more, in one of two forms (L19). With `href`, a link out of Paseo: "Learn More" with ↗, read with what it
 * is `about`. With `children`, more explanation behind a row that says Details while closed and Less while open, as high
 * as a More line (`MORE_LINE`), folded by default.
 */
export function LearnMore(props: { theme: PluginTheme } & ({ href: string; about: string } | { children: ReactNode })) {
  if ("href" in props)
    return (
      <ExternalLink href={props.href} accessibilityLabel={`${DISCLOSURE_TEXTS.learnMore}: ${props.about}`}>
        {DISCLOSURE_TEXTS.learnMore}
      </ExternalLink>
    );
  return <Details theme={props.theme}>{props.children}</Details>;
}

function Details({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  const scale = typeScale(theme.fontSize);
  const line = cardDivider(theme, useContext(CardLinesContext));
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: shown }}
        aria-expanded={shown}
        onPress={() => setShown(!shown)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          minHeight: MORE_LINE,
          paddingHorizontal: ROW_PADDING,
          paddingVertical: NOTICE_PADDING,
          backgroundColor: pressed ? theme.colors.surface2 : "transparent",
        })}
      >
        <Icon name={shown ? "ChevronUp" : "ChevronDown"} size={scale.base} color={mutedTextColor(theme.colors)} />
        <Text style={{ color: mutedTextColor(theme.colors), fontSize: scale.small, fontWeight: WEIGHTS.semibold }}>
          {shown ? DISCLOSURE_TEXTS.less : DISCLOSURE_TEXTS.details}
        </Text>
      </Pressable>
      {shown
        ? Children.toArray(children).map((child, index) => (
            <View key={isValidElement(child) && child.key !== null ? child.key : index} style={line}>
              {child}
            </View>
          ))
        : null}
    </View>
  );
}

/**
 * A tab as a card that can be pressed: its icon at the title's line, title, one short line, a status pill where the tab
 * has a state, and a chevron, since pressing it opens the tab. No screen draws it: the Overview is a list (L2).
 */
export function Tile({
  theme,
  lines,
  icon,
  title,
  line,
  tone,
  pill,
  hint,
  onPress,
}: {
  theme: PluginTheme;
  lines: CardLines;
  icon: string;
  title: string;
  line: string;
  tone: Tone;
  pill: PillWord | null;
  hint: string;
  onPress(): void;
}) {
  // On a phone the pill goes under the line, so the line keeps the width whatever the pill says.
  const phone = usePhone();
  const scale = typeScale(theme.fontSize);
  const iconSize = scale.px(20);
  const pillShown = pill === null ? null : <StatusPill tone={tone} label={pill} theme={theme} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={pill === null ? `${title}. ${line}` : `${title}: ${pill}. ${line}`}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: ROW_PADDING,
        ...cardEdge(theme, lines),
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      {/* At the title's line, not in the middle of the card (F11). */}
      <View style={{ alignSelf: "flex-start", marginTop: Math.max(0, (scale.baseLine - iconSize) / 2) }}>
        <Icon name={icon} size={iconSize} color={theme.colors.foreground} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: scale.base,
            lineHeight: scale.baseLine,
            fontWeight: WEIGHTS.semibold,
          }}
        >
          {title}
        </Text>
        <Text style={{ color: mutedTextColor(theme.colors), fontSize: scale.small, lineHeight: scale.smallLine }}>
          {line}
        </Text>
        {phone && pillShown !== null ? <View style={{ flexDirection: "row", marginTop: 6 }}>{pillShown}</View> : null}
      </View>
      {phone ? null : pillShown}
      <Icon name="ChevronRight" size={scale.base} color={mutedTextColor(theme.colors)} />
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
  const scale = typeScale(theme.fontSize);
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${Math.round(percent)} percent used. ${line}`}
      style={{ paddingHorizontal: ROW_PADDING, paddingVertical: 10, gap: 6 }}
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ color: theme.colors.foreground, fontSize: scale.base }}>{label}</Text>
        <Text style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: WEIGHTS.semibold }}>
          {Math.round(percent)} %
        </Text>
      </View>
      <View
        style={{
          height: 6,
          borderRadius: SMALL_RADIUS.meter,
          backgroundColor: theme.colors.surface2,
          overflow: "hidden",
        }}
      >
        <View style={{ width: `${shown}%`, height: 6, backgroundColor: meterColor(tone, theme.colors) }} />
      </View>
      <Text style={{ color: mutedTextColor(theme.colors), fontSize: scale.small, lineHeight: scale.smallLine }}>
        {line}
      </Text>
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
 * heading folds or opens it; the count shows either way. With `soft`, the rows open and close softly. A `lead` (an
 * account's mark) stands before the title and a `note` after the count, both part of the pressed heading.
 */
export function FoldingSection({
  title,
  count,
  collapsed,
  label,
  onToggle,
  soft = false,
  lead,
  note,
  theme,
  children,
}: {
  title: string;
  /** Before the title, such as an account's mark. */
  lead?: ReactNode;
  /** After the count, in quiet text, such as that the account is the active one. */
  note?: string | null;
  count: number;
  collapsed: boolean;
  /** Read out for the heading, such as the title with the count. */
  label: string;
  onToggle(): void;
  /** Opens and closes softly (the sections of Connections' list); else at once. */
  soft?: boolean;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const quiet = strongerColors(theme.colors).quietText;
  const scale = typeScale(theme.fontSize);
  const sizing = useControlSizing();
  // What a finger hits is higher than the heading, which is as high as its count (`CountPill`); that room takes none in
  // the layout, and where it reaches over the edge of the card below, the heading is hit, not the card.
  const room = Math.max(0, (TARGET[sizing] - scale.px(16)) / 2);
  return (
    <View style={{ marginBottom: 24 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: !collapsed }}
        onPress={onToggle}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          alignSelf: "flex-start",
          paddingVertical: room,
          marginTop: -room,
          marginBottom: 12 - room,
          marginLeft: 4,
          zIndex: 1,
        }}
      >
        <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={scale.px(14)} color={quiet} />
        {lead}
        <Text style={{ color: quiet, fontSize: scale.small, fontWeight: WEIGHTS.semibold }}>{title}</Text>
        <CountPill count={count} theme={theme} />
        {note !== undefined && note !== null ? (
          <Text style={{ color: quiet, fontSize: scale.small }}>{note}</Text>
        ) : null}
      </Pressable>
      <SoftPart open={!collapsed} still={!soft}>
        <View style={{ gap: 12 }}>{children}</View>
      </SoftPart>
    </View>
  );
}

/** A group's count as a small pill after its title: a folding section's, the map card's. */
export function CountPill({
  count,
  accessibilityLabel,
  theme,
}: {
  count: number;
  accessibilityLabel?: string;
  theme: PluginTheme;
}) {
  const scale = typeScale(theme.fontSize);
  return (
    <View
      accessible={accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
      style={{ borderRadius: 9999, paddingHorizontal: 6, backgroundColor: theme.colors.surface2 }}
    >
      <Text
        style={{
          color: strongerColors(theme.colors).quietText,
          fontSize: scale.small,
          lineHeight: scale.px(16),
        }}
      >
        {count}
      </Text>
    </View>
  );
}

/**
 * One choice of several, as a radio: a ring with a dot in it when chosen, the label, and what may follow it. All of its
 * line left of that is pressed, as high as the text field that may stand there (`fieldOf`).
 */
export function Choice({
  label,
  chosen,
  disabled = false,
  onChoose,
  theme,
  children,
}: {
  label: string;
  chosen: boolean;
  /** Not to be chosen now, such as while the dialog's write runs. */
  disabled?: boolean;
  onChoose(): void;
  theme: PluginTheme;
  /** After the label on its line, such as a name field. */
  children?: ReactNode;
}) {
  const scale = typeScale(theme.fontSize);
  const field = fieldOf("field", scale, useControlSizing());
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.l }}>
      <Pressable
        accessibilityRole="radio"
        accessibilityLabel={label}
        accessibilityState={{ checked: chosen, disabled }}
        aria-checked={chosen}
        disabled={disabled}
        onPress={onChoose}
        style={{
          flexGrow: children === undefined ? 1 : 0,
          flexShrink: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.s,
          minHeight: field.height,
        }}
      >
        <View
          style={{
            width: scale.px(16),
            height: scale.px(16),
            borderRadius: scale.px(SMALL_RADIUS.radio),
            borderWidth: 1.5,
            borderColor: chosen ? theme.colors.foreground : mutedTextColor(theme.colors),
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {chosen ? (
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: SMALL_RADIUS.radioDot,
                backgroundColor: theme.colors.foreground,
              }}
            />
          ) : null}
        </View>
        <Text
          style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: scale.base, lineHeight: scale.baseLine }}
        >
          {label}
        </Text>
      </Pressable>
      {children}
    </View>
  );
}

/**
 * A settings card of the plugin, its edge in the tab's card line: no card has a coloured edge, colour stands only in
 * pills (L23). The lines between its rows and in what they hold are never stronger than its edge (`cardDivider`).
 */
export function AttentionCard({
  theme,
  lines,
  children,
}: {
  theme: PluginTheme;
  lines: CardLines;
  children: ReactNode;
}) {
  return (
    <CardLinesContext.Provider value={lines}>
      <View style={{ ...cardEdge(theme, lines), overflow: "hidden", backgroundColor: theme.colors.surface1 }}>
        {Children.toArray(children)
          .filter((child) => !isSaved(child))
          .map((child, index) => (
            <View
              key={isValidElement(child) && child.key !== null ? child.key : index}
              style={index ? cardDivider(theme, lines) : undefined}
            >
              {child}
            </View>
          ))}
      </View>
    </CardLinesContext.Provider>
  );
}

/**
 * An account's mark: its initial on its colour, round, `ACCOUNT_MARK.size` at scale 1; the name is always written
 * beside it, so colour is never the only signal.
 */
export function AccountMark({ mark, theme }: { mark: Mark; theme: PluginTheme }) {
  const { fill, text } = markColors(mark.slot, theme.colors);
  const scale = typeScale(theme.fontSize);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: scale.px(ACCOUNT_MARK.size),
        height: scale.px(ACCOUNT_MARK.size),
        borderRadius: scale.px(SMALL_RADIUS.mark),
        backgroundColor: fill,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: text, fontSize: scale.markLetter, lineHeight: scale.small, fontWeight: WEIGHTS.bold }}>
        {mark.initial}
      </Text>
    </View>
  );
}

/**
 * A project's mark, before its name in every list of the Boxes and Connections tabs: Paseo's own icon of the project
 * (its icon, or a coloured initial while it has none), as Paseo's sidebar shows it, found by the project's ID in
 * `refs`. Hidden from screen readers, since the name stands beside it and the initial would be read as a word. Without
 * a reference (a box no project maps to, a project Paseo no longer lists) the slot stays empty at the same size, so the
 * names line up and a row never shifts. It grows with the text (`PROJECT_MARK.size` at scale 1).
 */
export function ProjectMark({
  id,
  refs,
  theme,
}: {
  id: string | null;
  refs: ReadonlyMap<string, ProjectRef>;
  theme: PluginTheme;
}) {
  const project = id === null ? undefined : refs.get(id);
  const size = typeScale(theme.fontSize).px(PROJECT_MARK.size);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{ width: size, height: size, flexShrink: 0 }}
    >
      {project !== undefined ? <ProjectIcon project={project} size={size} /> : null}
    </View>
  );
}

/**
 * The state of a project's box as a dot on the lower right corner of its mark (`children`), ringed in the fill it
 * stands on (`on`) so it reads on a mark of any colour. It takes no room and grows with the mark; what is under way is
 * as grey as a box that is off, a spinner is too large here. Whoever draws it says `BoxSign.said` where it reads the name.
 */
export function BoxDot({
  box,
  on,
  theme,
  children,
}: {
  box: BoxSign | null;
  on: string;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const { px } = typeScale(theme.fontSize);
  return (
    <View>
      {children}
      {box === null ? null : (
        <View
          style={{
            position: "absolute",
            right: -px(4),
            bottom: -px(4),
            width: px(10),
            height: px(10),
            borderRadius: 9999,
            borderWidth: 1.5,
            borderColor: on,
            backgroundColor: box.dot === "busy" ? mutedTextColor(theme.colors) : dotColor(box.dot, theme.colors),
          }}
        />
      )}
    </View>
  );
}

/**
 * A project's mark and name, cut to one line: quiet in a row's hint (a schedule's project, a thread's two), as a value
 * under More (`value`).
 */
export function ProjectName({
  project,
  refs,
  theme,
  value = false,
  title = false,
}: {
  project: { id: string; name: string };
  refs: ReadonlyMap<string, ProjectRef>;
  theme: PluginTheme;
  value?: boolean;
  /** The name as a row's title: the base size, semibold, as the Connections tab's rows have it. */
  title?: boolean;
}) {
  const scale = typeScale(theme.fontSize);
  const style = title
    ? { color: theme.colors.foreground, fontSize: scale.base, lineHeight: scale.baseLine, fontWeight: WEIGHTS.semibold }
    : value
      ? { color: theme.colors.foreground, fontSize: scale.small, lineHeight: scale.smallLine }
      : { color: strongerColors(theme.colors).quietText, fontSize: scale.small, lineHeight: scale.smallLine };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: PROJECT_MARK.gap, flexShrink: 1, minWidth: 0 }}>
      <ProjectMark id={project.id} refs={refs} theme={theme} />
      <Text numberOfLines={1} style={{ flexShrink: 1, ...style }}>
        {project.name}
      </Text>
    </View>
  );
}

/**
 * The account piece, wherever an account's name stands: its mark, its name (quiet without a mark, such as "No
 * account"), then how it is used in quiet text after it ("The active account"). `strong` for a name that heads a
 * card or a section.
 */
export function AccountPiece({
  mark,
  name,
  how = null,
  strong = false,
  theme,
}: {
  mark: Mark | null;
  name: string;
  how?: string | null;
  strong?: boolean;
  theme: PluginTheme;
}) {
  const quiet = strongerColors(theme.colors).quietText;
  const scale = typeScale(theme.fontSize);
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: how === null ? "nowrap" : "wrap",
        alignItems: "center",
        columnGap: ACCOUNT_MARK.gap,
        rowGap: 2,
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      {mark !== null ? <AccountMark mark={mark} theme={theme} /> : null}
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          color: mark === null ? quiet : theme.colors.foreground,
          fontSize: strong ? scale.base : scale.small,
          fontWeight: strong ? WEIGHTS.semibold : WEIGHTS.normal,
        }}
      >
        {name}
      </Text>
      {how !== null ? (
        <Text style={{ flexShrink: 1, color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{how}</Text>
      ) : null}
    </View>
  );
}
