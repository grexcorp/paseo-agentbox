import { useEffect, useState, type ReactNode } from "react";
import { PixelRatio, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsRow, TextInput } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { useBoxList } from "./box-list";
import { cardLineColor, mapLineColors, markColors, openCardEdge, strongerColors } from "./colors";
import {
  connectionsView,
  showProject,
  START,
  toggleProject,
  type AccountPart,
  type BoxPart,
  type Columns,
  type Jump,
  type Mark,
  type MoreView,
  type PickRow,
  type ProjectRow,
  type Section,
  type TabState,
  type Tile,
} from "./connections-list";
import { VIEWS, shownView, type ConnectionsView } from "./connections-choice";
import { COLUMNS, MAP, mapWidth, MORE_LABEL, PROJECT_CARD, ROW_PADDING, WIDE_MIN, type CardShape } from "./connections-layout";
import { mapView, placed, routes, select, type MapCard, type MapColumn, type MapEdge, type MapNode, type MapView, type Placed, type Point, type Rect, type Selection, type ColumnKey } from "./connections-map";
import { connectionsModel, loaded } from "./connections-model";
import { CONNECTION_TEXTS } from "./connections-texts";
import { SETTINGS_TABS, useNav } from "./nav";
import { useVaultSettings, useViewChoice } from "./settings-store";
import { useTabProjects } from "./tab-projects";
import { AttentionCard, BASE, BASE_LINE, Button, NUMBER, NUMBER_LINE, SMALL, SMALL_LINE, StateDot, StateLine, TITLE, TITLE_LINE } from "./visuals";

/**
 * The Connections tab: what each project of this host uses (its box, its Claude account, its
 * Agent Vault services), as a list sorted by project, by account or by service, or, on a wide
 * screen, as a map. View only: it reads what the other tabs read (the box list with the Boxes tab's
 * query, the two settings documents, Paseo's project list) and changes nothing but which view this
 * device shows; each line jumps to the tab where it is changed. What it shows comes from the model
 * (`client/connections-model.ts`) and the list and the map made of it (`client/connections-list.ts`,
 * `client/connections-map.ts`), names only, as plain text.
 */
export function ConnectionsScreen(props: PluginSurfaceProps) {
  return <Connections key={props.host.id} {...props} />;
}

/** The theme, and the quiet text a step stronger than the theme's (`strongerColors`), for every piece of the tab. */
interface Look {
  theme: PluginTheme;
  quiet: string;
}

const TITLE_TEXT = SETTINGS_TABS.find((tab) => tab.id === "connections")!.title;

/** Room below the last card, before what Paseo draws under the tab. */
const BOTTOM_SPACE = 32;

function Connections({ theme, host, layout }: PluginSurfaceProps) {
  const nav = useNav();
  // The Boxes tab's query, so both tabs show one box list.
  const { answer } = useBoxList();
  const vaultSettings = useVaultSettings();
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const projects = useTabProjects(host.id);
  const [state, setState] = useState<TabState>(START);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const views = useViewChoice();

  const model = connectionsModel({
    projects,
    boxes: answer,
    vault: loaded(vaultSettings),
    claude: loaded(claudeSettings),
    now: Date.now(),
  });
  const view = connectionsView(model, state);
  const compact = layout.compact || (width !== null && width < WIDE_MIN);
  const fits = width === null || width >= mapWidth(model.accounts.length, model.entries?.length ?? 0);
  const shown = shownView(views.chosen, compact, fits);
  const map = shown === "map" ? mapView(model, selection) : null;
  // A selection whose item has gone is cleared, so it does not come back with the item.
  const gone = map !== null && selection !== null && map.selection === null;
  useEffect(() => {
    if (gone) setSelection(null);
  }, [gone]);
  // The stronger colours, worked out once per drawing and handed down with the theme.
  const look: Look = { theme, quiet: strongerColors(theme.colors).quietText };
  const { quiet } = look;
  const jump = (target: Jump) => nav.openTab(target.tab);
  const notices = map?.notices ?? view.notices;
  const empty = map !== null ? map.empty : view.empty;

  return (
    <View style={{ gap: 14, marginTop: 8, marginBottom: BOTTOM_SPACE }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, paddingHorizontal: 4 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: TITLE, lineHeight: TITLE_LINE, fontWeight: "700" }}>
            {TITLE_TEXT}
          </Text>
          <Text style={{ color: quiet, fontSize: BASE, lineHeight: BASE_LINE }}>{CONNECTION_TEXTS.intro}</Text>
        </View>
        {compact ? null : <ViewSwitch chosen={views.chosen} look={look} onChoose={views.choose} />}
      </View>
      {!compact && views.chosen === "map" && shown === "list" ? (
        <NoticeCard text={CONNECTION_TEXTS.tooMany} theme={theme} look={look} />
      ) : null}
      {shown === "list" ? (
        <>
          <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 10 }}>
            {view.tiles.map((tile) => (
              <TileButton key={tile.pivot} tile={tile} look={look} onPress={() => setState((s) => ({ ...s, pivot: tile.pivot }))} />
            ))}
          </View>
          <Search value={state.search} compact={compact} look={look} onChange={(search) => setState((s) => ({ ...s, search }))} />
        </>
      ) : null}
      {notices.map((notice) => (
        <NoticeCard key={notice.key} text={notice.text} hint={notice.hint} jump={notice.jump} theme={theme} look={look} onJump={jump} />
      ))}
      {empty !== null ? (
        <AttentionCard theme={theme} tone="neutral">
          <SettingsRow label={empty.label} hint={empty.hint ?? undefined} />
        </AttentionCard>
      ) : null}
      {map !== null && map.empty === null ? (
        <>
          <MapPanel
            map={map}
            look={look}
            onSelect={(pressed) => setSelection(select(map.selection, pressed))}
            onClear={() => setSelection(null)}
            onJump={jump}
          />
          {map.card !== null ? (
            <MapCardView card={map.card} look={look} onPick={(id) => setSelection({ kind: "project", key: id })} onJump={jump} />
          ) : null}
        </>
      ) : null}
      {(map === null ? view.sections : []).map((section) => (
        <ListSection
          key={section.key}
          section={section}
          header={section.key === "projects" && !compact ? <ColumnHeader columns={view.columns} look={look} /> : null}
          look={look}
          onJump={jump}
        >
          {section.rows.map((row) =>
            row.kind === "project" ? (
              <ProjectLine
                key={row.id}
                row={row}
                compact={compact}
                look={look}
                onToggle={() => setState((s) => toggleProject(s, row.id))}
                onJump={jump}
              />
            ) : (
              <PickLine key={row.id} row={row} look={look} onPress={() => setState((s) => showProject(s, row.id))} />
            ),
          )}
        </ListSection>
      ))}
    </View>
  );
}

/** A big number that also chooses what the list is sorted by: the chosen one filled, the others as cards. */
function TileButton({ tile, look, onPress }: { tile: Tile; look: Look; onPress(): void }) {
  const { theme, quiet } = look;
  const { foreground, surface0, surface1, surface2 } = theme.colors;
  const unreadable = tile.state === "unreadable";
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={CONNECTION_TEXTS.tileLabel(tile)}
      accessibilityState={{ selected: tile.chosen }}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        minWidth: 0,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: tile.chosen ? foreground : cardLineColor(theme.colors),
        backgroundColor: tile.chosen ? foreground : pressed ? surface2 : surface1,
      })}
    >
      <Text
        style={{
          color: tile.chosen ? surface0 : unreadable ? quiet : foreground,
          fontSize: unreadable ? SMALL + 1 : NUMBER, lineHeight: NUMBER_LINE,
          fontWeight: unreadable ? "400" : "700",
        }}
      >
        {tile.value}
      </Text>
      <Text style={{ color: tile.chosen ? surface0 : quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>
        {tile.label}
      </Text>
    </Pressable>
  );
}

/** The search field's width in the wide layout; on a phone it spans the width. */
const SEARCH_WIDTH = 260;

function Search({ value, compact, look, onChange }: { value: string; compact: boolean; look: Look; onChange(text: string): void }) {
  const { theme, quiet } = look;
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        alignSelf: "flex-end",
        width: compact ? "100%" : SEARCH_WIDTH,
        maxWidth: "100%",
        height: 34,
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
      <Icon name="Search" size={SMALL + 2} color={quiet} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={CONNECTION_TEXTS.search}
        placeholderTextColor={quiet}
        accessibilityLabel={CONNECTION_TEXTS.search}
        autoCapitalize="none"
        autoCorrect={false}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        // No square outline inside the round field on the web; the field shows the focus.
        style={{ flex: 1, color: theme.colors.foreground, fontSize: BASE, outlineWidth: 0 }}
      />
    </View>
  );
}

/** An account: its mark (initial on its colour) and its name, which is always written, so colour is never the only signal. */
function AccountTag({ part, look, strong = false }: { part: AccountPart; look: Look; strong?: boolean }) {
  const { theme, quiet } = look;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
      {part.mark !== null ? <AccountMark mark={part.mark} theme={theme} /> : null}
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          color: part.mark === null ? quiet : theme.colors.foreground,
          fontSize: strong ? BASE : SMALL + 1,
          fontWeight: strong ? "600" : "400",
        }}
      >
        {part.name}
      </Text>
    </View>
  );
}

function AccountMark({ mark, theme }: { mark: Mark; theme: PluginTheme }) {
  const { fill, text } = markColors(mark.slot, theme.colors);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: fill, alignItems: "center", justifyContent: "center" }}
    >
      <Text style={{ color: text, fontSize: SMALL - 2, lineHeight: SMALL, fontWeight: "700" }}>{mark.initial}</Text>
    </View>
  );
}

/** A box's state word with its dot, as the Boxes tab draws it; without a dot, quiet words (cut to one line in a column). */
function BoxTag({ box, look, oneLine = false }: { box: BoxPart; look: Look; oneLine?: boolean }) {
  const { theme, quiet } = look;
  if (box.dot !== null) return <StateLine word={box.word} dot={box.dot} theme={theme} />;
  return (
    <Text numberOfLines={oneLine ? 1 : undefined} style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>
      {box.word}
    </Text>
  );
}

/** A cell of a fixed width, the same in the header line and in every row; one that grows takes the rest of its line, from that width on. */
function Cell({ width, grow = false, children }: { width: number; grow?: boolean; children?: ReactNode }) {
  const size = grow ? { flexGrow: 1, flexBasis: width, minWidth: width } : { width };
  return <View style={{ ...size, flexDirection: "row", alignItems: "center", overflow: "hidden" }}>{children}</View>;
}

/** The quiet line naming the columns above the rows, wide layout only; a column left out is left out here too. */
function ColumnHeader({ columns, look }: { columns: Columns; look: Look }) {
  const { theme, quiet } = look;
  const label = (text: string) => <Text style={{ color: quiet, fontSize: SMALL, fontWeight: "600" }}>{text}</Text>;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", alignItems: "center", gap: COLUMNS.wide.gap, paddingHorizontal: PROJECT_CARD.wide.paddingX + 1 }}
    >
      <View style={{ flex: 1 }} />
      {columns.box !== null ? <Cell width={COLUMNS.wide.box}>{label(columns.box)}</Cell> : null}
      {columns.account !== null ? <Cell width={COLUMNS.wide.account}>{label(columns.account)}</Cell> : null}
      {columns.services !== null ? <Cell width={COLUMNS.wide.services}>{label(columns.services)}</Cell> : null}
      <Cell width={COLUMNS.wide.toggle} />
    </View>
  );
}

/** A section: its head (an account's mark, the title, the count and what follows it), then its rows in one card. */
function ListSection({
  section,
  header,
  look,
  onJump,
  children,
}: {
  section: Section;
  header: ReactNode;
  look: Look;
  onJump(jump: Jump): void;
  children: ReactNode;
}) {
  const { theme, quiet } = look;
  const count = section.extra === null ? section.count : `${section.count} · ${section.extra}`;
  return (
    <View style={{ gap: 10, marginTop: 6 }}>
      <View accessibilityRole="header" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4, paddingHorizontal: 4 }}>
        {section.mark !== null ? (
          <AccountTag part={{ mark: section.mark, name: section.title }} look={look} strong />
        ) : (
          <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{section.title}</Text>
        )}
        <Text style={{ color: quiet, fontSize: SMALL + 1 }}>{count}</Text>
      </View>
      {section.notice !== null ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, paddingHorizontal: 4 }}>
          <Text style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE, flexShrink: 1 }}>{section.notice.text}</Text>
          <View style={{ marginLeft: "auto" }}>
            <JumpButton jump={section.notice.jump} theme={theme} onJump={onJump} />
          </View>
        </View>
      ) : null}
      {section.rows.length > 0 ? (
        <>
          {header}
          {section.key === "projects" ? (
            <View style={{ gap: PROJECT_CARD.gap }}>{children}</View>
          ) : (
            <AttentionCard theme={theme} tone="neutral">
              {children}
            </AttentionCard>
          )}
        </>
      ) : section.empty !== null ? (
        <AttentionCard theme={theme} tone="neutral">
          <SettingsRow label={section.empty} />
        </AttentionCard>
      ) : null}
    </View>
  );
}

function JumpButton({ jump, theme, onJump }: { jump: Jump; theme: PluginTheme; onJump(jump: Jump): void }) {
  return <Button kind="plain" label={jump.label} icon="ChevronRight" onPress={() => onJump(jump)} theme={theme} />;
}

/**
 * A project by projects, in fixed columns that line up from row to row: wide, one line (title,
 * box, account, services, More); compact, the title and More on the first line and the columns, at
 * the same widths, on the second. More opens the three lines in place.
 */
function ProjectLine({
  row,
  compact,
  look,
  onToggle,
  onJump,
}: {
  row: ProjectRow;
  compact: boolean;
  look: Look;
  onToggle(): void;
  onJump(jump: Jump): void;
}) {
  const { theme, quiet } = look;
  const more = row.more;
  const cols = COLUMNS[compact ? "compact" : "wide"];
  const card = PROJECT_CARD[compact ? "compact" : "wide"];
  const title = (
    <Text numberOfLines={compact ? 2 : 1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>
      {row.title}
    </Text>
  );
  const cells = (
    <>
      {row.box !== null ? (
        <Cell width={cols.box}>
          <BoxTag box={row.box} look={look} oneLine />
        </Cell>
      ) : null}
      {row.account !== null ? (
        <Cell width={cols.account}>
          <AccountTag part={row.account} look={look} />
        </Cell>
      ) : null}
      {row.services !== null ? (
        <Cell width={cols.services} grow={compact}>
          <Text numberOfLines={1} style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>
            {row.services}
          </Text>
        </Cell>
      ) : null}
    </>
  );
  const toggle = (
    <View style={{ width: cols.toggle, alignItems: "flex-end" }}>
      <Button
        kind="plain"
        label={row.toggle.label}
        icon={row.open ? "ChevronUp" : "ChevronDown"}
        expanded={row.open}
        accessibilityLabel={row.toggle.accessibilityLabel}
        onPress={onToggle}
        theme={theme}
      />
    </View>
  );
  return (
    <View
      style={{
        borderWidth: 1,
        borderRadius: card.radius,
        borderColor: row.open ? openCardEdge(theme.colors) : cardLineColor(theme.colors),
        backgroundColor: theme.colors.surface1,
        overflow: "hidden",
      }}
    >
      {compact ? (
        <View style={{ paddingHorizontal: card.paddingX, paddingVertical: card.paddingY, minHeight: card.minHeight, justifyContent: "center", gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: cols.gap }}>
            {title}
            {toggle}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: cols.gap, rowGap: 4 }}>{cells}</View>
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: cols.gap, paddingHorizontal: card.paddingX, paddingVertical: card.paddingY, minHeight: card.minHeight }}>
          {title}
          {cells}
          {toggle}
        </View>
      )}
      {more !== null ? <MoreDetails more={more} card={card} compact={compact} look={look} onJump={onJump} /> : null}
    </View>
  );
}

/** What More shows of a project, inside its card under a line inset by the card's padding: in the list's row and in the map's card. */
function MoreDetails({
  more,
  card,
  compact,
  look,
  onJump,
}: {
  more: MoreView;
  card: CardShape;
  compact: boolean;
  look: Look;
  onJump(jump: Jump): void;
}) {
  const { theme, quiet } = look;
  return (
    <View style={{ marginHorizontal: card.paddingX, borderTopWidth: 1, borderTopColor: cardLineColor(theme.colors), paddingVertical: 4 }}>
      {more.box !== null ? (
        <MoreLine label={more.box.label} jump={more.box.jump} compact={compact} look={look} onJump={onJump}>
          <BoxTag box={more.box.value} look={look} />
        </MoreLine>
      ) : null}
      <MoreLine label={more.account.label} jump={more.account.jump} compact={compact} look={look} onJump={onJump}>
        {more.account.value !== null ? <AccountTag part={more.account.value} look={look} /> : null}
        <Text style={{ color: quiet, fontSize: SMALL, lineHeight: SMALL_LINE, flexShrink: 1 }}>{more.account.how}</Text>
      </MoreLine>
      <MoreLine label={more.services.label} jump={more.services.jump} compact={compact} look={look} onJump={onJump}>
        {more.services.chips.map((chip) => (
          <Chip key={chip} text={chip} theme={theme} />
        ))}
        {more.services.none !== null ? <Text style={{ color: quiet, fontSize: SMALL + 1 }}>{more.services.none}</Text> : null}
      </MoreLine>
    </View>
  );
}

/**
 * One line of More: the label, then the value and the jump to the tab where it is changed, at the
 * right end in both layouts. Wide, the label has a column of its own; on a phone it takes a line.
 */
function MoreLine({
  label,
  jump,
  compact,
  look,
  onJump,
  children,
}: {
  label: string;
  jump: Jump;
  compact: boolean;
  look: Look;
  onJump(jump: Jump): void;
  children: ReactNode;
}) {
  const { theme, quiet } = look;
  return (
    <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: compact ? 2 : 16, paddingVertical: 8 }}>
      <Text style={{ width: compact ? undefined : MORE_LABEL, color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{label}</Text>
      <View style={{ flex: compact ? undefined : 1, flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>{children}</View>
        <JumpButton jump={jump} theme={theme} onJump={onJump} />
      </View>
    </View>
  );
}

/** A service or bundle name as a small tag. */
function Chip({ text, theme }: { text: string; theme: PluginTheme }) {
  return (
    <View style={{ borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface2, paddingHorizontal: 8, paddingVertical: 2 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: SMALL, lineHeight: SMALL_LINE }}>{text}</Text>
    </View>
  );
}

/** A project in the lists by account and by service: pressing it shows the project opened in the list by projects. */
function PickLine({ row, look, onPress }: { row: PickRow; look: Look; onPress(): void }) {
  const { theme, quiet } = look;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.title}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: ROW_PADDING,
        paddingVertical: 12,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: BASE }}>{row.title}</Text>
        {row.services !== null ? <Text style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{row.services}</Text> : null}
        {row.account !== null ? <AccountTag part={row.account} look={look} /> : null}
      </View>
      <Icon name="ChevronRight" size={BASE} color={quiet} />
    </Pressable>
  );
}

/** List or Map, at the right of the title line on a wide screen: the chosen one filled, as a chosen tile. */
function ViewSwitch({ chosen, look, onChoose }: { chosen: ConnectionsView; look: Look; onChoose(view: ConnectionsView): void }) {
  const { theme, quiet } = look;
  const { foreground, surface0, surface1, border } = theme.colors;
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", padding: 2, gap: 2, borderRadius: 9999, borderWidth: 1, borderColor: border, backgroundColor: surface1 }}>
      {VIEWS.map((view) => (
        <Pressable
          key={view}
          accessibilityRole="tab"
          accessibilityLabel={CONNECTION_TEXTS.views[view]}
          accessibilityState={{ selected: chosen === view }}
          aria-selected={chosen === view}
          onPress={() => onChoose(view)}
          style={{ paddingHorizontal: 14, paddingVertical: 4, borderRadius: 9999, backgroundColor: chosen === view ? foreground : "transparent" }}
        >
          <Text style={{ color: chosen === view ? surface0 : quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE, fontWeight: chosen === view ? "600" : "400" }}>
            {CONNECTION_TEXTS.views[view]}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Where a node lies in its column, by node ID, and where each column lies in the map, as last measured. */
interface Measured {
  columns: Partial<Record<ColumnKey, Point>>;
  nodes: Record<string, Rect>;
}

const same = (a: Rect | Point | undefined, b: Rect | Point) => a !== undefined && Object.entries(b).every(([k, v]) => (a as unknown as Record<string, number>)[k] === v);

/**
 * The map: three columns of nodes in one card, the lines between them drawn behind, then the
 * legend and what to do. The lines run between the nodes as measured on screen.
 */
function MapPanel({
  map,
  look,
  onSelect,
  onClear,
  onJump,
}: {
  map: MapView;
  look: Look;
  onSelect(pressed: Selection): void;
  onClear(): void;
  onJump(jump: Jump): void;
}) {
  const { theme, quiet } = look;
  const card = PROJECT_CARD.wide;
  const [measured, setMeasured] = useState<Measured>({ columns: {}, nodes: {} });
  const gaps = map.gaps;
  const columnAt = (key: ColumnKey, at: Point) =>
    setMeasured((m) => (same(m.columns[key], at) ? m : { ...m, columns: { ...m.columns, [key]: at } }));
  const nodeAt = (id: string, rect: Rect) => setMeasured((m) => (same(m.nodes[id], rect) ? m : { ...m, nodes: { ...m.nodes, [id]: rect } }));
  return (
    <View style={{ gap: 14, padding: card.paddingX, borderRadius: card.radius, borderWidth: 1, borderColor: cardLineColor(theme.colors), backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row" }}>
        {map.columns.map((column) => (
          <Text
            key={column.key}
            accessibilityRole="header"
            style={{ flex: MAP.share[column.key], marginLeft: gaps[column.key], color: quiet, fontSize: SMALL, lineHeight: SMALL_LINE, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" }}
          >
            {column.title}
          </Text>
        ))}
      </View>
      <View>
        <MapLines edges={map.edges} nodes={placed(map.columns, measured.columns, measured.nodes)} look={look} />
        <View role="radiogroup" accessibilityLabel={CONNECTION_TEXTS.views.map} style={{ flexDirection: "row", alignItems: "flex-start" }}>
          {map.columns.map((column) => (
            <View
              key={column.key}
              onLayout={(event) => columnAt(column.key, { x: event.nativeEvent.layout.x, y: event.nativeEvent.layout.y })}
              style={{ flex: MAP.share[column.key], marginLeft: gaps[column.key], minWidth: 0, gap: MAP.nodeGap }}
            >
              {column.note !== null ? <ColumnNote column={column} look={look} onJump={onJump} /> : null}
              {column.nodes.map((node) => (
                <MapNodeButton
                  key={node.id}
                  node={node}
                  dots={map.dots && column.key === "projects"}
                  look={look}
                  onPress={() => onSelect({ kind: node.kind, key: node.key })}
                  onPlaced={(rect) => nodeAt(node.id, rect)}
                />
              ))}
            </View>
          ))}
        </View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 6 }}>
        {map.legend.box !== null ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <StateDot dot="on" theme={theme} />
            <Text style={{ color: quiet, fontSize: SMALL, lineHeight: SMALL_LINE }}>{map.legend.box}</Text>
          </View>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 18, height: MAP.line.strong, borderRadius: MAP.line.strong, backgroundColor: quiet }} />
          <Text style={{ color: quiet, fontSize: SMALL, lineHeight: SMALL_LINE }}>{map.legend.uses}</Text>
        </View>
        <View style={{ marginLeft: "auto" }}>
          {map.clear !== null ? (
            <Button kind="plain" label={map.clear} onPress={onClear} theme={theme} />
          ) : (
            <Text style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{map.hint}</Text>
          )}
        </View>
      </View>
    </View>
  );
}

/**
 * The lines of the map, as plain views (plugins get no SVG): bars across and down along each
 * owner's lane, with a rounded corner where a line turns (two borders of a square, one end round),
 * the strong ones drawn last. Behind the nodes, never pressed, and hidden from screen readers:
 * every node says what it relates to.
 */
function MapLines({ edges, nodes, look }: { edges: MapEdge[]; nodes: ReadonlyMap<string, Placed>; look: Look }) {
  const { theme } = look;
  const lines = routes(edges, nodes, PixelRatio.get()).sort((a, b) => Number(a.strong) - Number(b.strong));
  const colors = mapLineColors(theme.colors);
  const colorOf = (line: MapEdge) => (!line.strong ? colors.faint : line.slot !== null ? markColors(line.slot, theme.colors).fill : colors.strong);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}
    >
      {lines.flatMap((line) => {
        const color = colorOf(line);
        return line.pieces.map((piece, i) =>
          piece.kind === "bar" ? (
            <View
              key={`${line.from} ${line.to} ${i}`}
              style={{ position: "absolute", left: piece.left, top: piece.top, width: piece.width, height: piece.height, backgroundColor: color }}
            />
          ) : (
            <View
              key={`${line.from} ${line.to} ${i}`}
              style={{
                position: "absolute",
                left: piece.left, top: piece.top, width: piece.size, height: piece.size,
                borderColor: color,
                ...Object.fromEntries(CORNER_SIDES[piece.corner].map((side) => [`border${side}Width`, line.stroke])),
                [`border${piece.corner}Radius`]: piece.size,
              }}
            />
          ),
        );
      })}
    </View>
  );
}

/** The two sides of a corner piece that carry the line: those that meet at its round end. */
const CORNER_SIDES = {
  TopLeft: ["Top", "Left"],
  TopRight: ["Top", "Right"],
  BottomLeft: ["Bottom", "Left"],
  BottomRight: ["Bottom", "Right"],
} as const;

/** A node of the map: an account with its mark and count, a project with its box dot, a service with its count; pressing it selects it. */
function MapNodeButton({
  node,
  dots,
  look,
  onPress,
  onPlaced,
}: {
  node: MapNode;
  /** Whether a project keeps a place for its box dot, so the titles line up. */
  dots: boolean;
  look: Look;
  onPress(): void;
  onPlaced(rect: Rect): void;
}) {
  const { theme, quiet } = look;
  return (
    <Pressable
      role="radio"
      accessibilityLabel={node.accessibilityLabel}
      accessibilityState={{ checked: node.selected }}
      aria-checked={node.selected}
      onPress={onPress}
      onLayout={(event) => onPlaced(event.nativeEvent.layout)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: MAP.node.minHeight,
        paddingHorizontal: MAP.node.paddingX,
        borderRadius: MAP.node.radius,
        borderWidth: 1,
        borderColor: node.selected ? openCardEdge(theme.colors) : cardLineColor(theme.colors),
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        opacity: node.dimmed ? MAP.dimmed : 1,
      })}
    >
      {node.mark !== null ? <AccountMark mark={node.mark} theme={theme} /> : null}
      {dots ? node.dot !== null ? <StateDot dot={node.dot} theme={theme} /> : <View style={{ width: 8 }} /> : null}
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: BASE, fontWeight: node.kind === "account" ? "600" : "400" }}>
        {node.label}
      </Text>
      {node.count !== null ? <Text style={{ color: quiet, fontSize: SMALL, lineHeight: SMALL_LINE }}>{node.count}</Text> : null}
    </Pressable>
  );
}

/** What a column says instead of its nodes: still loading, the list's sentence with its jump, or that there is none. */
function ColumnNote({ column, look, onJump }: { column: MapColumn; look: Look; onJump(jump: Jump): void }) {
  const { theme, quiet } = look;
  const note = column.note!;
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      <Text style={{ color: note.jump === null ? quiet : theme.colors.foreground, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{note.text}</Text>
      {note.hint !== null ? <Text style={{ color: quiet, fontSize: SMALL, lineHeight: SMALL_LINE }}>{note.hint}</Text> : null}
      {note.jump !== null ? <JumpButton jump={note.jump} theme={theme} onJump={onJump} /> : null}
    </View>
  );
}

/**
 * What is selected, below the map, in a card with the opened card's edge: for a project the list's
 * More; for an account or a service its name, its projects (pressing one selects it) and the jump
 * to the tab where it is changed.
 */
/** One sentence the tab says above what it shows, with where to look and a jump when it has them. */
function NoticeCard({ text, hint, jump, theme, look, onJump }: { text: string; hint?: string; jump?: Jump; theme: PluginTheme; look: Look; onJump?(jump: Jump): void }) {
  return (
    <AttentionCard theme={theme} tone="warning">
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, padding: ROW_PADDING }}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: BASE, lineHeight: BASE_LINE }}>{text}</Text>
          {hint !== undefined ? <Text style={{ color: look.quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{hint}</Text> : null}
        </View>
        {jump !== undefined && onJump !== undefined ? (
          <View style={{ marginLeft: "auto" }}>
            <JumpButton jump={jump} theme={theme} onJump={onJump} />
          </View>
        ) : null}
      </View>
    </AttentionCard>
  );
}

function MapCardView({ card, look, onPick, onJump }: { card: MapCard; look: Look; onPick(id: string): void; onJump(jump: Jump): void }) {
  const { theme, quiet } = look;
  const shape = PROJECT_CARD.wide;
  const head = (children: ReactNode) => (
    <View accessibilityRole="header" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 4, paddingHorizontal: shape.paddingX, paddingVertical: shape.paddingY }}>
      {children}
    </View>
  );
  const title = <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{card.title}</Text>;
  const frame = { borderWidth: 1, borderRadius: shape.radius, borderColor: openCardEdge(theme.colors), backgroundColor: theme.colors.surface1, overflow: "hidden" as const };
  if (card.kind === "project") {
    return (
      <View style={frame}>
        {head(title)}
        <MoreDetails more={card.more} card={shape} compact={false} look={look} onJump={onJump} />
      </View>
    );
  }
  const count = card.extra === null ? card.count : `${card.count} · ${card.extra}`;
  return (
    <View style={frame}>
      {head(
        <>
          {card.mark !== null ? (
            <AccountTag part={{ mark: card.mark, name: card.title }} look={look} strong />
          ) : (
            title
          )}
          <Text style={{ color: quiet, fontSize: SMALL + 1 }}>{count}</Text>
          <View style={{ marginLeft: "auto" }}>
            <JumpButton jump={card.jump} theme={theme} onJump={onJump} />
          </View>
        </>,
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingHorizontal: shape.paddingX, paddingBottom: shape.paddingY + 2 }}>
        {card.chips.map((chip) => (
          <Pressable key={chip.id} accessibilityRole="button" accessibilityLabel={chip.title} onPress={() => onPick(chip.id)}>
            <Chip text={chip.title} theme={theme} />
          </Pressable>
        ))}
        {card.empty !== null ? <Text style={{ color: quiet, fontSize: SMALL + 1 }}>{card.empty}</Text> : null}
      </View>
    </View>
  );
}
