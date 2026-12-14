import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PixelRatio, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsRow, TextInput } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { sameData } from "../shared/same-data";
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
  type MoreView,
  type PickRow,
  type ProjectRow,
  type Section,
  type TabState,
  type Tile,
} from "./connections-list";
import { VIEWS, shownView, type ConnectionsView } from "./connections-choice";
import { columns, columnsShown, MAP, mapWidth, moreColumns, PROJECT_CARD, ROW_PADDING, wideMin, type CardShape, type ColumnSets } from "./connections-layout";
import { mapView, placed, routesOnce, select, type MapCard, type MapColumn, type MapEdge, type MapNode, type MapView, type Placed, type Point, type Rect, type Selection, type ColumnKey } from "./connections-map";
import { connectionsModel, loaded } from "./connections-model";
import { CONNECTION_TEXTS } from "./connections-texts";
import { SETTINGS_TABS, useNav } from "./nav";
import { useVaultSettings, useViewChoice } from "./settings-store";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { CARD_RADIUS, PROJECT_MARK, SMALL_RADIUS } from "./shapes";
import { typeScale, type TypeScale } from "./type-scale";
import { AccountMark, AccountPiece, AttentionCard, Button, CountPill, Facts, type FactJump, ProjectMark, StateDot, StateLine } from "./visuals";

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

/**
 * The theme, the quiet text a step stronger than the theme's (`strongerColors`), the type scale of Paseo's Interface
 * size (`typeScale`) and the columns' widths at it (`columns`), for every piece of the tab.
 */
interface Look {
  theme: PluginTheme;
  quiet: string;
  scale: TypeScale;
  widths: ColumnSets;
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
  const { projects, refs } = useTabProjects(host.id);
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
  // Paseo's Interface size, worked out once per drawing: the text and every width that holds text follow it.
  const scale = typeScale(theme.fontSize);
  const compact = layout.compact || (width !== null && width < wideMin(scale));
  const fits = width === null || width >= mapWidth(model.accounts.length, model.entries?.length ?? 0, scale);
  const shown = shownView(views.chosen, compact, fits);
  const map = shown === "map" ? mapView(model, selection) : null;
  // A selection whose item has gone is cleared, so it does not come back with the item.
  const gone = map !== null && selection !== null && map.selection === null;
  useEffect(() => {
    if (gone) setSelection(null);
  }, [gone]);
  // The stronger colours and the widths (at the tab's measured width, for the columns the list shows), worked out once per drawing and handed down with the theme.
  const look: Look = { theme, quiet: strongerColors(theme.colors).quietText, scale, widths: columns(scale, width, columnsShown(view.columns)) };
  const { quiet } = look;
  const jump = (target: Jump) => nav.openTab(target.tab);
  const notices = map?.notices ?? view.notices;
  const empty = map !== null ? map.empty : view.empty;

  return (
    <View style={{ gap: 14, marginTop: 8, marginBottom: BOTTOM_SPACE }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, paddingHorizontal: 4 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: scale.title, lineHeight: scale.titleLine, fontWeight: "700" }}>
            {TITLE_TEXT}
          </Text>
          <Text style={{ color: quiet, fontSize: scale.base, lineHeight: scale.baseLine }}>{CONNECTION_TEXTS.intro}</Text>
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
        <AttentionCard theme={theme} lines="strong" tone="neutral">
          <SettingsRow label={empty.label} hint={empty.hint ?? undefined} />
        </AttentionCard>
      ) : null}
      {map !== null && map.empty === null ? (
        <>
          <MapPanel
            map={map}
            refs={refs}
            look={look}
            onSelect={(pressed) => setSelection(select(map.selection, pressed))}
            onClear={() => setSelection(null)}
            onJump={jump}
          />
          {map.card !== null ? (
            <MapCardView card={map.card} columns={view.columns} look={look} onPick={(id) => setSelection({ kind: "project", key: id })} onJump={jump} />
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
                refs={refs}
                compact={compact}
                columns={view.columns}
                look={look}
                onToggle={() => setState((s) => toggleProject(s, row.id))}
                onJump={jump}
              />
            ) : (
              <PickLine key={row.id} row={row} refs={refs} look={look} onPress={() => setState((s) => showProject(s, row.id))} />
            ),
          )}
        </ListSection>
      ))}
    </View>
  );
}

/** A big number that also chooses what the list is sorted by: the chosen one filled, the others as cards. */
function TileButton({ tile, look, onPress }: { tile: Tile; look: Look; onPress(): void }) {
  const { theme, quiet, scale } = look;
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
        borderRadius: CARD_RADIUS,
        borderWidth: 1,
        borderColor: tile.chosen ? foreground : cardLineColor(theme.colors, "strong"),
        backgroundColor: tile.chosen ? foreground : pressed ? surface2 : surface1,
      })}
    >
      <Text
        style={{
          color: tile.chosen ? surface0 : unreadable ? quiet : foreground,
          fontSize: unreadable ? scale.smallPlus : scale.number, lineHeight: scale.numberLine,
          fontWeight: unreadable ? "400" : "700",
        }}
      >
        {tile.value}
      </Text>
      <Text style={{ color: tile.chosen ? surface0 : quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>
        {tile.label}
      </Text>
    </Pressable>
  );
}

/** The search field's width in the wide layout at scale 1; on a phone it spans the width. */
const SEARCH_WIDTH = 260;

function Search({ value, compact, look, onChange }: { value: string; compact: boolean; look: Look; onChange(text: string): void }) {
  const { theme, quiet, scale } = look;
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        alignSelf: "flex-end",
        width: compact ? "100%" : scale.px(SEARCH_WIDTH),
        maxWidth: "100%",
        height: scale.px(34),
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
        style={{ flex: 1, color: theme.colors.foreground, fontSize: scale.base, outlineWidth: 0 }}
      />
    </View>
  );
}

/** An account as a row's column, a section's head or a pick line shows it: the shared account piece. */
function AccountTag({ part, look, strong = false }: { part: AccountPart; look: Look; strong?: boolean }) {
  return <AccountPiece mark={part.mark} name={part.name} strong={strong} theme={look.theme} />;
}

/** A box's state word with its dot, as the Boxes tab draws it; without a dot, quiet words (cut to one line in a column). */
function BoxTag({ box, look, oneLine = false }: { box: BoxPart; look: Look; oneLine?: boolean }) {
  const { theme, quiet, scale } = look;
  if (box.dot !== null) return <StateLine word={box.word} dot={box.dot} theme={theme} />;
  return (
    <Text numberOfLines={oneLine ? 1 : undefined} style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>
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
  const { quiet, scale } = look;
  const wide = look.widths.wide;
  const label = (text: string) => <Text style={{ color: quiet, fontSize: scale.small, fontWeight: "600" }}>{text}</Text>;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", alignItems: "center", gap: wide.gap, paddingHorizontal: PROJECT_CARD.wide.paddingX + 1 }}
    >
      <View style={{ flex: 1 }} />
      {columns.box !== null ? <Cell width={wide.box}>{label(columns.box)}</Cell> : null}
      {columns.account !== null ? <Cell width={wide.account}>{label(columns.account)}</Cell> : null}
      {columns.services !== null ? <Cell width={wide.services}>{label(columns.services)}</Cell> : null}
      <Cell width={wide.toggle} />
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
  const { theme, quiet, scale } = look;
  const count = CONNECTION_TEXTS.countLine(section.count, section.extra);
  return (
    <View style={{ gap: 10, marginTop: 6 }}>
      <View accessibilityRole="header" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4, paddingHorizontal: 4 }}>
        {section.mark !== null ? (
          <AccountTag part={{ mark: section.mark, name: section.title }} look={look} strong />
        ) : (
          <Text style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>{section.title}</Text>
        )}
        <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{count}</Text>
      </View>
      {section.notice !== null ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, paddingHorizontal: 4 }}>
          <Text style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine, flexShrink: 1 }}>{section.notice.text}</Text>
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
            <AttentionCard theme={theme} lines="strong" tone="neutral">
              {children}
            </AttentionCard>
          )}
        </>
      ) : section.empty !== null ? (
        <AttentionCard theme={theme} lines="strong" tone="neutral">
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
 * A project by projects, in fixed columns that line up from row to row: wide, one line (the project's
 * mark and title, box, account, services, More); compact, the mark, title and More on the first line
 * and the columns, at the same widths, on the second, the services on a third where large text leaves
 * the account too little beside them (`servicesBelow`). More opens the three lines in place.
 */
function ProjectLine({
  row,
  refs,
  compact,
  columns,
  look,
  onToggle,
  onJump,
}: {
  row: ProjectRow;
  refs: ProjectRefs;
  compact: boolean;
  columns: Columns;
  look: Look;
  onToggle(): void;
  onJump(jump: Jump): void;
}) {
  const { theme, quiet, scale } = look;
  const more = row.more;
  const cols = look.widths[compact ? "compact" : "wide"];
  const card = PROJECT_CARD[compact ? "compact" : "wide"];
  // The services on a line of their own when the layout says so, and only below a box or an account.
  const below = cols.servicesBelow && (row.box !== null || row.account !== null);
  const title = (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: PROJECT_MARK.gap }}>
      <ProjectMark id={row.id} refs={refs} theme={theme} />
      <Text numberOfLines={compact ? 2 : 1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>
        {row.title}
      </Text>
    </View>
  );
  const services =
    row.services !== null ? (
      <Cell width={cols.services} grow={compact}>
        <Text numberOfLines={1} style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>
          {row.services}
        </Text>
      </Cell>
    ) : null;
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
      {below ? null : services}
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
        borderColor: row.open ? openCardEdge(theme.colors) : cardLineColor(theme.colors, "strong"),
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
          {below && services !== null ? <View style={{ flexDirection: "row", alignItems: "center" }}>{services}</View> : null}
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: cols.gap, paddingHorizontal: card.paddingX, paddingVertical: card.paddingY, minHeight: card.minHeight }}>
          {title}
          {cells}
          {toggle}
        </View>
      )}
      {more !== null ? <MoreDetails more={more} card={card} compact={compact} columns={columns} look={look} onJump={onJump} /> : null}
    </View>
  );
}

/**
 * What More shows of a project, the one More panel (`Facts`) inside its card: in the list's row and in the map's card.
 * Wide, the values start at the row's account column (without one, where a full row's box column stands:
 * `moreColumns`), so the account's mark and name stand under the row's; each line leads to the tab where it is
 * changed: pressed as a whole, it shows only a chevron at its right end and is read as its label, its value (the view
 * model's `spoken`) and the tab it opens.
 */
function MoreDetails({
  more,
  card,
  compact,
  columns,
  look,
  onJump,
}: {
  more: MoreView;
  card: CardShape;
  compact: boolean;
  /** The columns of the list's rows, which the values line up with. */
  columns: Columns;
  look: Look;
  onJump(jump: Jump): void;
}) {
  const { theme, quiet, scale } = look;
  const open = (target: Jump): FactJump => ({ label: target.label, onPress: () => onJump(target) });
  const lined = moreColumns(columnsShown(columns), scale);
  return (
    <Facts
      lines="strong"
      inset={card.paddingX}
      columns={lined}
      narrow={compact}
      theme={theme}
      facts={[
        ...(more.box !== null ? [{ label: more.box.label, value: <BoxTag box={more.box.value} look={look} />, spoken: more.box.spoken, jump: open(more.box.jump) }] : []),
        {
          label: more.account.label,
          value:
            more.account.value !== null ? (
              <AccountPiece mark={more.account.value.mark} name={more.account.value.name} how={more.account.how} theme={theme} />
            ) : (
              more.account.how
            ),
          spoken: more.account.spoken,
          jump: open(more.account.jump),
        },
        {
          label: more.services.label,
          value: (
            <>
              {more.services.chips.map((chip) => (
                <Chip key={chip} text={chip} theme={theme} />
              ))}
              {more.services.none !== null ? <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{more.services.none}</Text> : null}
            </>
          ),
          spoken: more.services.spoken,
          jump: open(more.services.jump),
        },
      ]}
    />
  );
}

/** A service or bundle name as a small tag, on one line: it never shrinks, so its words never wrap inside it. */
function Chip({ text, theme }: { text: string; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View style={{ flexShrink: 0, borderRadius: SMALL_RADIUS.chip, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface2, paddingHorizontal: 8, paddingVertical: 2 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: scale.small, lineHeight: scale.smallLine }}>{text}</Text>
    </View>
  );
}

/** A project in the lists by account and by service: pressing it shows the project opened in the list by projects. */
function PickLine({ row, refs, look, onPress }: { row: PickRow; refs: ProjectRefs; look: Look; onPress(): void }) {
  const { theme, quiet, scale } = look;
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: PROJECT_MARK.gap }}>
          <ProjectMark id={row.id} refs={refs} theme={theme} />
          <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: scale.base }}>{row.title}</Text>
        </View>
        {row.services !== null ? <Text style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>{row.services}</Text> : null}
        {row.account !== null ? <AccountTag part={row.account} look={look} /> : null}
      </View>
      <Icon name="ChevronRight" size={scale.base} color={quiet} />
    </Pressable>
  );
}

/** List or Map, at the right of the title line on a wide screen: the chosen one filled, as a chosen tile. */
function ViewSwitch({ chosen, look, onChoose }: { chosen: ConnectionsView; look: Look; onChoose(view: ConnectionsView): void }) {
  const { theme, quiet, scale } = look;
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
          <Text style={{ color: chosen === view ? surface0 : quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine, fontWeight: chosen === view ? "600" : "400" }}>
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

/**
 * The map: three columns of nodes in one card, the lines between them drawn behind, then the
 * legend and what to do. The lines run between the nodes as measured on screen.
 */
function MapPanel({
  map,
  refs,
  look,
  onSelect,
  onClear,
  onJump,
}: {
  map: MapView;
  refs: ProjectRefs;
  look: Look;
  onSelect(pressed: Selection): void;
  onClear(): void;
  onJump(jump: Jump): void;
}) {
  const { theme, quiet, scale } = look;
  const card = PROJECT_CARD.wide;
  const [measured, setMeasured] = useState<Measured>({ columns: {}, nodes: {} });
  const gaps = map.gaps;
  const columnAt = (key: ColumnKey, at: Point) =>
    setMeasured((m) => (sameData(m.columns[key], at) ? m : { ...m, columns: { ...m.columns, [key]: at } }));
  const nodeAt = (id: string, rect: Rect) => setMeasured((m) => (sameData(m.nodes[id], rect) ? m : { ...m, nodes: { ...m.nodes, [id]: rect } }));
  return (
    <View style={{ gap: 14, padding: card.paddingX, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: cardLineColor(theme.colors, "strong"), backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row" }}>
        {map.columns.map((column) => (
          <Text
            key={column.key}
            accessibilityRole="header"
            style={{ flex: MAP.share[column.key], marginLeft: gaps[column.key], color: quiet, fontSize: scale.small, lineHeight: scale.smallLine, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" }}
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
                  refs={refs}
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
            <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{map.legend.box}</Text>
          </View>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 18, height: MAP.line.strong, borderRadius: MAP.line.strong, backgroundColor: quiet }} />
          <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{map.legend.uses}</Text>
        </View>
        <View style={{ marginLeft: "auto" }}>
          {map.clear !== null ? (
            <Button kind="plain" label={map.clear} onPress={onClear} theme={theme} />
          ) : (
            <Text style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>{map.hint}</Text>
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
  // Where the lines run, on whole device pixels of this screen, worked out again only when what it reads changed, not
  // on every drawing: the map and its nodes are made anew on each, so one `routesOnce` is kept and compares them by
  // content (CONTRIBUTING.md, "Known classes"). Strong lines last, over the faint ones.
  const [routesOf] = useState(() => routesOnce());
  const routed = routesOf(edges, nodes, PixelRatio.get());
  const lines = useMemo(() => [...routed].sort((a, b) => Number(a.strong) - Number(b.strong)), [routed]);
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

/** A node of the map: an account with its mark and count, a project with its box dot and its mark, a service with its count; pressing it selects it. */
function MapNodeButton({
  node,
  dots,
  refs,
  look,
  onPress,
  onPlaced,
}: {
  node: MapNode;
  /** Whether a project keeps a place for its box dot, so the titles line up. */
  dots: boolean;
  refs: ProjectRefs;
  look: Look;
  onPress(): void;
  onPlaced(rect: Rect): void;
}) {
  const { theme, quiet, scale } = look;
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
        gap: MAP.node.gap,
        minHeight: scale.px(MAP.node.minHeight),
        paddingHorizontal: MAP.node.paddingX,
        borderRadius: scale.px(MAP.node.radius),
        borderWidth: 1,
        borderColor: node.selected ? openCardEdge(theme.colors) : cardLineColor(theme.colors, "strong"),
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        opacity: node.dimmed ? MAP.dimmed : 1,
      })}
    >
      {node.mark !== null ? <AccountMark mark={node.mark} theme={theme} /> : null}
      {dots ? node.dot !== null ? <StateDot dot={node.dot} theme={theme} /> : <View style={{ width: 8 }} /> : null}
      {node.kind === "project" ? <ProjectMark id={node.key} refs={refs} theme={theme} /> : null}
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: scale.base, fontWeight: node.kind === "service" ? "400" : "600" }}>
        {node.label}
      </Text>
      {node.count !== null ? <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{node.count}</Text> : null}
    </Pressable>
  );
}

/** What a column says instead of its nodes: still loading, the list's sentence with its jump, or that there is none. */
function ColumnNote({ column, look, onJump }: { column: MapColumn; look: Look; onJump(jump: Jump): void }) {
  const { theme, quiet, scale } = look;
  const note = column.note!;
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      <Text style={{ color: note.jump === null ? quiet : theme.colors.foreground, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>{note.text}</Text>
      {note.hint !== null ? <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{note.hint}</Text> : null}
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
    <AttentionCard theme={theme} lines="strong" tone="warning">
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, padding: ROW_PADDING }}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: look.scale.px(220), gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: look.scale.base, lineHeight: look.scale.baseLine }}>{text}</Text>
          {hint !== undefined ? <Text style={{ color: look.quiet, fontSize: look.scale.smallPlus, lineHeight: look.scale.smallLine }}>{hint}</Text> : null}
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

function MapCardView({ card, columns, look, onPick, onJump }: { card: MapCard; columns: Columns; look: Look; onPick(id: string): void; onJump(jump: Jump): void }) {
  const { theme, quiet, scale } = look;
  const shape = PROJECT_CARD.wide;
  const head = (children: ReactNode) => (
    <View accessibilityRole="header" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 4, paddingHorizontal: shape.paddingX, paddingVertical: shape.paddingY }}>
      {children}
    </View>
  );
  const title = <Text style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>{card.title}</Text>;
  const frame = { borderWidth: 1, borderRadius: CARD_RADIUS, borderColor: openCardEdge(theme.colors), backgroundColor: theme.colors.surface1, overflow: "hidden" as const };
  if (card.kind === "project") {
    return (
      <View style={frame}>
        {head(title)}
        <MoreDetails more={card.more} card={shape} compact={false} columns={columns} look={look} onJump={onJump} />
      </View>
    );
  }
  return (
    <View style={frame}>
      {head(
        <>
          {card.mark !== null ? (
            <AccountTag part={{ mark: card.mark, name: card.title }} look={look} strong />
          ) : (
            title
          )}
          <CountPill count={card.chips.length} accessibilityLabel={card.count} theme={theme} />
          {card.extra !== null ? <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{card.extra}</Text> : null}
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
        {card.empty !== null ? <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{card.empty}</Text> : null}
      </View>
    </View>
  );
}
