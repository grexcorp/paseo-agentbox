import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Animated, PixelRatio, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsRow, TextInput } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { sameData } from "../shared/same-data";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { useBoxList } from "./box-list";
import {
  cardLineColor,
  mapLineColors,
  markColors,
  openCardEdge,
  pillColors,
  routeLineColor,
  strongerColors,
} from "./colors";
import {
  connectionsView,
  type AccountPart,
  type BoxPart,
  type Columns,
  type Jump,
  type MoreView,
  type PickRow,
  type ProjectRow,
  type RouteLine as MoreRoute,
  type RouteRow,
  type Section,
  type Tile,
} from "./connections-list";
import { showProject, START, toggleProject, type TabState } from "./connections-state";
import { VIEWS, shownView, type ConnectionsView } from "./connections-choice";
import {
  columns,
  columnsShown,
  MAP,
  moreColumns,
  PROJECT_CARD,
  projectNodeHeight,
  ROUTE_MARK,
  ROW_PADDING,
  wideMin,
  type CardShape,
  type ColumnSets,
} from "./connections-layout";
import {
  mapLeast,
  mapView,
  placed,
  routesOnce,
  select,
  type MapCard,
  type MapColumn,
  type MapEdge,
  type MapNode,
  type MapView,
  type Placed,
  type Point,
  type Rect,
  type Route,
  type Selection,
  type ColumnKey,
} from "./connections-map";
import { connectionsModel, loaded, readOf, type RouteEnd as End } from "./connections-model";
import { ConnectionsSheet } from "./connections-sheet";
import { useSbLists } from "./connections-sheet-reads";
import { idLabel, removedLines } from "./connections-sheet-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import { SETTINGS_TABS, useNav } from "./nav";
import { useGlide } from "./soft";
import { known, notesRead, useListenerStatus, usePairNotes } from "./sb-route-reads";
import { useJobStatus } from "./sb-job-reads";
import { RoutePill } from "./route-pill";
import { useVaultSettings, useViewChoice } from "./settings-store";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { CARD_RADIUS, PROJECT_MARK, SMALL_RADIUS } from "./shapes";
import { typeScale, type TypeScale } from "./type-scale";
import {
  AccountMark,
  AccountPiece,
  AttentionCard,
  Button,
  CountPill,
  Facts,
  type FactJump,
  ProjectMark,
  ProjectName,
  StateDot,
  StateLine,
  usePhone,
} from "./visuals";

/**
 * The Connections tab: what each project of this host uses (its box, its Claude account, its
 * Agent Vault services) and which projects may message each other (its routes), as a list sorted by
 * project, by account, by service or by route, or, on a wide screen, as a map. It reads what the
 * other tabs read (the box list with the Boxes tab's query, the settings documents, the notes on the
 * pair rules and the listener's state with the Messages tab's keys, Paseo's project list) and changes
 * which view this device shows; each line jumps to the tab where it is changed. While the job of
 * messages is here, "Change…" opens a project's sheet (`client/connections-sheet.tsx`), the one place
 * the tab writes: its routes, its rules for schedules set by agents and its service list. What it
 * shows comes from the model (`client/connections-model.ts`) and the list and the map made of it
 * (`client/connections-list.ts`, `client/connections-map.ts`), names only, as plain text.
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
  const { answer, pace } = useBoxList();
  const vaultSettings = useVaultSettings();
  const claudeSettings = useSettings(claudeSettingsDefinition);
  // The routes: the messages document, and what a route's state reads besides it, with the Messages tab's keys, as
  // often as the box list is read.
  const messagesDocument = useSettings(messagesDefinition);
  const messages = loaded(messagesDocument);
  const messagesValues = typeof messages === "string" ? null : messages;
  // Where the job is, with the other tabs' key and pace (MT6: where the document does not set it, the part says).
  const jobStatus = known(
    useJobStatus(messagesValues, messagesDocument.status === "ready" ? (messagesDocument.revision ?? null) : null),
  );
  const notes = usePairNotes(messagesValues, pace);
  const listener = useListenerStatus(messagesValues, jobStatus, pace);
  const { projects, refs } = useTabProjects(host.id);
  const [state, setState] = useState<TabState>(START);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const views = useViewChoice();
  // The project whose sheet "Change" is open; null while none is.
  const [sheet, setSheet] = useState<string | null>(null);

  const vaultLoaded = loaded(vaultSettings);
  const vaultKnown = readOf(vaultLoaded);
  const model = connectionsModel({
    projects,
    boxes: answer,
    vault: vaultLoaded,
    claude: loaded(claudeSettings),
    messages,
    notes: notesRead(notes),
    listener: known(listener),
    jobStatus,
    now: Date.now(),
  });
  const view = connectionsView(model, state);
  // Changes are offered only while the job is here (`phaseView`, through the model); Paseo's lists are read only then,
  // for the projects Paseo no longer lists and the sheet's choices.
  const editable = messagesValues !== null && model.job?.settingsWritable === true;
  const { latest } = useSbLists(editable);
  // What is left of each project Paseo no longer lists, as Switchboard's list of removed projects said it.
  const removed = editable
    ? removedLines(messagesValues, latest, projects).map(({ id, left }) => ({ id, label: idLabel(id), left }))
    : [];
  const change = editable ? (id: string) => setSheet(id) : undefined;
  // Paseo's Interface size, worked out once per drawing: the text and every width that holds text follow it.
  const scale = typeScale(theme.fontSize);
  const compact = layout.compact || (width !== null && width < wideMin(scale, view.columns.routes !== null));
  const fits = width === null || width >= mapLeast(model, scale);
  const shown = shownView(views.chosen, compact, fits);
  const map = shown === "map" ? mapView(model, selection) : null;
  // A selection whose item has gone is cleared, so it does not come back with the item.
  const gone = map !== null && selection !== null && map.selection === null;
  useEffect(() => {
    if (gone) setSelection(null);
  }, [gone]);
  // The stronger colours and the widths (at the tab's measured width, for the columns the list shows), worked out once per drawing and handed down with the theme.
  const look: Look = {
    theme,
    quiet: strongerColors(theme.colors).quietText,
    scale,
    widths: columns(scale, width, columnsShown(view.columns)),
  };
  const { quiet } = look;
  const jump = (target: Jump) => nav.openTab(target.tab);
  const notices = map?.notices ?? view.notices;
  const empty = map !== null ? map.empty : view.empty;

  return (
    <View
      style={{ gap: 14, marginTop: 8, marginBottom: BOTTOM_SPACE }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, paddingHorizontal: 4 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text
            accessibilityRole="header"
            style={{
              color: theme.colors.foreground,
              fontSize: scale.title,
              lineHeight: scale.titleLine,
              fontWeight: "700",
            }}
          >
            {TITLE_TEXT}
          </Text>
          <Text style={{ color: quiet, fontSize: scale.base, lineHeight: scale.baseLine }}>
            {CONNECTION_TEXTS.intro}
          </Text>
        </View>
        {compact ? null : <ViewSwitch chosen={views.chosen} look={look} onChoose={views.choose} />}
      </View>
      {!compact && views.chosen === "map" && shown === "list" ? (
        <NoticeCard text={CONNECTION_TEXTS.tooMany} theme={theme} look={look} />
      ) : null}
      {shown === "list" ? (
        <>
          <View accessibilityRole="tablist" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            {view.tiles.map((tile) => (
              <TileButton
                key={tile.pivot}
                tile={tile}
                look={look}
                onPress={() => setState((s) => ({ ...s, pivot: tile.pivot }))}
              />
            ))}
          </View>
          <Search
            value={state.search}
            compact={compact}
            look={look}
            onChange={(search) => setState((s) => ({ ...s, search }))}
          />
        </>
      ) : null}
      {notices.map((notice) => (
        <NoticeCard
          key={notice.key}
          text={notice.text}
          hint={notice.hint}
          jump={notice.jump}
          theme={theme}
          look={look}
          onJump={jump}
        />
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
            <MapCardView
              card={map.card}
              columns={view.columns}
              refs={refs}
              look={look}
              onPick={(id) => setSelection({ kind: "project", key: id })}
              onJump={jump}
              onChange={change}
            />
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
                onChange={change}
                refs={refs}
                compact={compact}
                columns={view.columns}
                look={look}
                onToggle={() => setState((s) => toggleProject(s, row.id))}
                onJump={jump}
              />
            ) : row.kind === "pick" ? (
              <PickLine
                key={row.id}
                row={row}
                refs={refs}
                look={look}
                onPress={() => setState((s) => showProject(s, row.id))}
              />
            ) : (
              <RouteLine key={row.id} row={row} refs={refs} look={look} onChange={change} />
            ),
          )}
        </ListSection>
      ))}
      {(map !== null || state.pivot === "projects") && removed.length > 0 && change !== undefined ? (
        <RemovedCard rows={removed} look={look} onChange={change} />
      ) : null}
      {sheet !== null && messagesValues !== null ? (
        <ConnectionsSheet
          key={sheet}
          projectId={sheet}
          projects={projects}
          messages={messagesValues}
          vault={vaultKnown}
          routes={model.routes ?? []}
          theme={theme}
          close={() => setSheet(null)}
          onJump={(tab) => {
            setSheet(null);
            nav.openTab(tab);
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * The projects Paseo no longer lists that the messages document still holds settings for, below the list by projects
 * and below the map, each by its ID with what is left of it and "Change…", whose sheet offers only Remove Its Settings.
 */
function RemovedCard({
  rows,
  look,
  onChange,
}: {
  rows: ReadonlyArray<{ id: string; label: string; left: string }>;
  look: Look;
  onChange(id: string): void;
}) {
  const { theme, quiet, scale } = look;
  return (
    <AttentionCard theme={theme} lines="strong" tone="neutral">
      <SettingsRow label={CONNECTION_TEXTS.removedTitle} hint={CONNECTION_TEXTS.removedHint} />
      {rows.map((row) => (
        <View
          key={row.id}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            paddingHorizontal: ROW_PADDING,
            paddingVertical: 8,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: scale.base }}>
              {row.label}
            </Text>
            <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{row.left}</Text>
          </View>
          <ChangeButton title={row.label} theme={theme} onPress={() => onChange(row.id)} />
        </View>
      ))}
    </AttentionCard>
  );
}

/** "Change…", read with the project it changes. */
function ChangeButton({ title, theme, onPress }: { title: string; theme: PluginTheme; onPress(): void }) {
  return (
    <Button
      kind="plain"
      label={CONNECTION_TEXTS.change}
      accessibilityLabel={CONNECTION_TEXTS.changeLabel(title)}
      onPress={onPress}
      theme={theme}
    />
  );
}

/** "Change…" below a project's More panel, at its right end. */
function ChangeLine({ title, card, look, onPress }: { title: string; card: CardShape; look: Look; onPress(): void }) {
  return (
    <View
      style={{ flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: card.paddingX, paddingVertical: 6 }}
    >
      <ChangeButton title={title} theme={look.theme} onPress={onPress} />
    </View>
  );
}

/**
 * A big number that also chooses what the list is sorted by: the chosen one filled, the others as cards; the mark of
 * one that needs a look beside the number. On a phone two to a line, so no label is cut.
 */
function TileButton({ tile, look, onPress }: { tile: Tile; look: Look; onPress(): void }) {
  const { theme, quiet, scale } = look;
  const { foreground, surface0, surface1, surface2 } = theme.colors;
  const unreadable = tile.state === "unreadable";
  const phone = usePhone();
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={CONNECTION_TEXTS.tileLabel(tile)}
      accessibilityState={{ selected: tile.chosen }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: phone ? "40%" : 0,
        minWidth: 0,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: CARD_RADIUS,
        borderWidth: 1,
        borderColor: tile.chosen ? foreground : cardLineColor(theme.colors, "strong"),
        backgroundColor: tile.chosen ? foreground : pressed ? surface2 : surface1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text
          style={{
            color: tile.chosen ? surface0 : unreadable ? quiet : foreground,
            fontSize: unreadable ? scale.smallPlus : scale.number,
            lineHeight: scale.numberLine,
            fontWeight: unreadable ? "400" : "700",
          }}
        >
          {tile.value}
        </Text>
        {tile.attention ? <LookMark size={scale.px(18)} theme={theme} /> : null}
      </View>
      <Text style={{ color: tile.chosen ? surface0 : quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>
        {tile.label}
      </Text>
    </Pressable>
  );
}

/** The mark of something that needs a look (a route that does not work): the warning icon, in the warning colour, read as its words. */
function LookMark({ size, theme }: { size: number; theme: PluginTheme }) {
  const warning = pillColors("warning", theme.colors);
  return (
    <View accessible accessibilityLabel={CONNECTION_TEXTS.needsLook}>
      <Icon name={warning.icon} size={size} color={warning.text} />
    </View>
  );
}

/** The search field's width in the wide layout at scale 1; on a phone it spans the width. */
const SEARCH_WIDTH = 260;

function Search({
  value,
  compact,
  look,
  onChange,
}: {
  value: string;
  compact: boolean;
  look: Look;
  onChange(text: string): void;
}) {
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
    <Text
      numberOfLines={oneLine ? 1 : undefined}
      style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}
    >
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
  const label = (text: string) => (
    <Text style={{ color: quiet, fontSize: scale.small, fontWeight: "600" }}>{text}</Text>
  );
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: wide.gap,
        paddingHorizontal: PROJECT_CARD.wide.paddingX + 1,
      }}
    >
      <View style={{ flex: 1 }} />
      {columns.box !== null ? <Cell width={wide.box}>{label(columns.box)}</Cell> : null}
      {columns.account !== null ? <Cell width={wide.account}>{label(columns.account)}</Cell> : null}
      {columns.services !== null ? <Cell width={wide.services}>{label(columns.services)}</Cell> : null}
      {columns.routes !== null ? (
        <Cell width={wide.routes}>
          <View style={{ width: ROUTE_MARK }} />
          {label(columns.routes)}
        </Cell>
      ) : null}
      <Cell width={wide.toggle} />
    </View>
  );
}

/** A section: its head (an account's mark, the title, the count pill and what follows it), then its rows in one card. */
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
  return (
    <View style={{ gap: 10, marginTop: 6 }}>
      <View
        accessibilityRole="header"
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: 8,
          rowGap: 4,
          paddingHorizontal: 4,
        }}
      >
        {section.mark !== null ? (
          <AccountTag part={{ mark: section.mark, name: section.title }} look={look} strong />
        ) : (
          <Text style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>
            {section.title}
          </Text>
        )}
        <CountPill count={section.rows.length} accessibilityLabel={section.count} theme={theme} />
        {section.extra !== null ? (
          <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{section.extra}</Text>
        ) : null}
      </View>
      {section.notice !== null ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            columnGap: 12,
            rowGap: 6,
            paddingHorizontal: 4,
          }}
        >
          <Text style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine, flexShrink: 1 }}>
            {section.notice.text}
          </Text>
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
 * mark and title, box, account, services, routes, More); compact, the mark, title and More on the first line
 * and the columns, at the same widths, on the second, the services on a third where large text leaves
 * the account too little beside them (`servicesBelow`), and the routes on a line of their own. More opens
 * the project's lines in place.
 */
function ProjectLine({
  row,
  refs,
  compact,
  columns,
  look,
  onToggle,
  onJump,
  onChange,
}: {
  row: ProjectRow;
  refs: ProjectRefs;
  compact: boolean;
  columns: Columns;
  look: Look;
  onToggle(): void;
  onJump(jump: Jump): void;
  /** Opens a project's sheet "Change"; absent while nothing can be changed here. */
  onChange?(id: string): void;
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
      <Text
        numberOfLines={compact ? 2 : 1}
        style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}
      >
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
  // The routes' count after the slot of the mark of a route that needs a look, kept empty without one.
  const routesCell =
    row.routes !== null ? (
      <Cell width={cols.routes} grow={compact}>
        <View style={{ width: ROUTE_MARK }}>{row.routes.attention ? <LookMark size={12} theme={theme} /> : null}</View>
        <Text
          numberOfLines={1}
          style={{ flexShrink: 1, color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}
        >
          {row.routes.word}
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
        <View
          style={{
            paddingHorizontal: card.paddingX,
            paddingVertical: card.paddingY,
            minHeight: card.minHeight,
            justifyContent: "center",
            gap: 4,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: cols.gap }}>
            {title}
            {toggle}
          </View>
          <View
            style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: cols.gap, rowGap: 4 }}
          >
            {cells}
          </View>
          {below && services !== null ? (
            <View style={{ flexDirection: "row", alignItems: "center" }}>{services}</View>
          ) : null}
          {routesCell !== null ? (
            <View style={{ flexDirection: "row", alignItems: "center" }}>{routesCell}</View>
          ) : null}
        </View>
      ) : (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: cols.gap,
            paddingHorizontal: card.paddingX,
            paddingVertical: card.paddingY,
            minHeight: card.minHeight,
          }}
        >
          {title}
          {cells}
          {routesCell}
          {toggle}
        </View>
      )}
      {more !== null ? (
        <MoreDetails
          more={more}
          card={card}
          compact={compact}
          columns={columns}
          refs={refs}
          look={look}
          onJump={onJump}
        />
      ) : null}
      {more !== null && onChange !== undefined ? (
        <ChangeLine title={row.title} card={card} look={look} onPress={() => onChange(row.id)} />
      ) : null}
    </View>
  );
}

/**
 * What More shows of a project, the one More panel (`Facts`) inside its card: in the list's row and in the map's card.
 * Wide, the values start at the row's account column (without one, where a full row's box column stands:
 * `moreColumns`), so the account's mark and name stand under the row's; each line leads to the tab where it is
 * changed: pressed as a whole, it shows only a chevron at its right end and is read as its label, its value (the view
 * model's `spoken`) and the tab it opens. Then its routes out, its routes in and the one within it, each a line with
 * the other project, why it does not work, and its pill in the line's pill slot (at the left of its own line where
 * the lines stack, as on a phone).
 */
function MoreDetails({
  more,
  card,
  compact,
  columns,
  refs,
  look,
  onJump,
}: {
  more: MoreView;
  card: CardShape;
  compact: boolean;
  /** The columns of the list's rows, which the values line up with. */
  columns: Columns;
  refs: ProjectRefs;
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
        ...(more.box !== null
          ? [
              {
                label: more.box.label,
                value: <BoxTag box={more.box.value} look={look} />,
                spoken: more.box.spoken,
                jump: open(more.box.jump),
              },
            ]
          : []),
        {
          label: more.account.label,
          value:
            more.account.value !== null ? (
              <AccountPiece
                mark={more.account.value.mark}
                name={more.account.value.name}
                how={more.account.how}
                theme={theme}
              />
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
              {more.services.none !== null ? (
                <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{more.services.none}</Text>
              ) : null}
            </>
          ),
          spoken: more.services.spoken,
          jump: open(more.services.jump),
        },
        ...more.routes.map((line) => ({
          id: line.key,
          label: line.label,
          value: <RouteValue line={line} refs={refs} look={look} />,
          pill:
            line.pill === null ? undefined : (
              <RoutePill pill={line.pill} align={compact ? "flex-start" : "flex-end"} theme={theme} />
            ),
        })),
      ]}
    />
  );
}

/** A route's line in More: the other project with its mark (or what the line says without one), and why the route does not work under it. */
function RouteValue({ line, refs, look }: { line: MoreRoute; refs: ProjectRefs; look: Look }) {
  const { theme, quiet, scale } = look;
  return (
    <>
      {line.partner !== null ? (
        <ProjectName project={{ id: line.partner.id, name: line.partner.title }} refs={refs} theme={theme} value />
      ) : (
        <Text
          style={{
            flexShrink: 1,
            color: line.pill === null ? quiet : theme.colors.foreground,
            fontSize: scale.smallPlus,
            lineHeight: scale.smallLine,
          }}
        >
          {line.text}
        </Text>
      )}
      {line.reason !== null ? (
        <Text style={{ flexBasis: "100%", color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>
          {line.reason}
        </Text>
      ) : null}
    </>
  );
}

/** A service or bundle name as a small tag, on one line: it never shrinks, so its words never wrap inside it. */
function Chip({ text, theme }: { text: string; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View
      style={{
        flexShrink: 0,
        borderRadius: SMALL_RADIUS.chip,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
        paddingHorizontal: 8,
        paddingVertical: 2,
      }}
    >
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
          <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>
            {row.title}
          </Text>
        </View>
        {row.services !== null ? (
          <Text style={{ color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}>{row.services}</Text>
        ) : null}
        {row.account !== null ? <AccountTag part={row.account} look={look} /> : null}
      </View>
      <Icon name="ChevronRight" size={scale.base} color={quiet} />
    </Pressable>
  );
}

/**
 * A route in the list by routes: its two projects (from, then to; one within a project says so), what it allows or why
 * it does not work, and its pill at the right; on a phone the text across the width, then the pill at the left of its
 * own line.
 */
function RouteLine({
  row,
  refs,
  look,
  onChange,
}: {
  row: RouteRow;
  refs: ProjectRefs;
  look: Look;
  onChange?(id: string): void;
}) {
  const { theme, quiet, scale } = look;
  const phone = usePhone();
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 12,
        rowGap: 10,
        paddingHorizontal: ROW_PADDING,
        paddingVertical: 12,
      }}
    >
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: phone ? "100%" : scale.px(200), gap: 3 }}>
        <View
          accessible
          accessibilityLabel={row.title}
          style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}
        >
          <RouteEnd end={row.from} refs={refs} look={look} />
          {row.within ? (
            <Text
              numberOfLines={1}
              style={{ flexShrink: 0, color: quiet, fontSize: scale.smallPlus, lineHeight: scale.smallLine }}
            >
              {CONNECTION_TEXTS.within.toLowerCase()}
            </Text>
          ) : (
            <>
              <Icon name="ArrowRight" size={scale.px(14)} color={quiet} />
              <RouteEnd end={row.to} refs={refs} look={look} />
            </>
          )}
        </View>
        <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{row.hint}</Text>
      </View>
      <View style={phone ? { marginRight: "auto" } : {}}>
        <RoutePill pill={row.pill} align={phone ? "flex-start" : "flex-end"} theme={theme} />
      </View>
      {onChange !== undefined ? (
        <ChangeButton title={row.from.title} theme={theme} onPress={() => onChange(row.from.id)} />
      ) : null}
    </View>
  );
}

/** One project of a route: its mark and its name in 14/600, cut to one line (a project Paseo no longer lists by its ID, its mark's slot empty). */
function RouteEnd({ end, refs, look }: { end: End; refs: ProjectRefs; look: Look }) {
  const { theme, scale } = look;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: PROJECT_MARK.gap, flexShrink: 1, minWidth: 0 }}>
      <ProjectMark id={end.id} refs={refs} theme={theme} />
      <Text
        numberOfLines={1}
        style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}
      >
        {end.title}
      </Text>
    </View>
  );
}

/** List or Map, at the right of the title line on a wide screen: the chosen one filled, as a chosen tile. */
function ViewSwitch({
  chosen,
  look,
  onChoose,
}: {
  chosen: ConnectionsView;
  look: Look;
  onChoose(view: ConnectionsView): void;
}) {
  const { theme, quiet, scale } = look;
  const { foreground, surface0, surface1, border } = theme.colors;
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        padding: 2,
        gap: 2,
        borderRadius: 9999,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: surface1,
      }}
    >
      {VIEWS.map((view) => (
        <Pressable
          key={view}
          accessibilityRole="tab"
          accessibilityLabel={CONNECTION_TEXTS.views[view]}
          accessibilityState={{ selected: chosen === view }}
          aria-selected={chosen === view}
          onPress={() => onChoose(view)}
          style={{
            paddingHorizontal: 14,
            paddingVertical: 4,
            borderRadius: 9999,
            backgroundColor: chosen === view ? foreground : "transparent",
          }}
        >
          <Text
            style={{
              color: chosen === view ? surface0 : quiet,
              fontSize: scale.smallPlus,
              lineHeight: scale.smallLine,
              fontWeight: chosen === view ? "600" : "400",
            }}
          >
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
  const nodeAt = (id: string, rect: Rect) =>
    setMeasured((m) => (sameData(m.nodes[id], rect) ? m : { ...m, nodes: { ...m.nodes, [id]: rect } }));
  return (
    <View
      style={{
        gap: 14,
        padding: card.paddingX,
        borderRadius: CARD_RADIUS,
        borderWidth: 1,
        borderColor: cardLineColor(theme.colors, "strong"),
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row" }}>
        {map.columns.map((column) => (
          <Text
            key={column.key}
            accessibilityRole="header"
            style={{
              flex: MAP.share[column.key],
              marginLeft: gaps[column.key],
              color: quiet,
              fontSize: scale.small,
              lineHeight: scale.smallLine,
              fontWeight: "600",
              letterSpacing: 0.6,
              textTransform: "uppercase",
            }}
          >
            {column.title}
          </Text>
        ))}
      </View>
      <View>
        <MapLines edges={map.edges} nodes={placed(map.columns, measured.columns, measured.nodes)} look={look} />
        <View
          role="radiogroup"
          accessibilityLabel={CONNECTION_TEXTS.views.map}
          style={{ flexDirection: "row", alignItems: "flex-start" }}
        >
          {map.columns.map((column) => (
            <View
              key={column.key}
              onLayout={(event) =>
                columnAt(column.key, { x: event.nativeEvent.layout.x, y: event.nativeEvent.layout.y })
              }
              style={{ flex: MAP.share[column.key], marginLeft: gaps[column.key], minWidth: 0, gap: MAP.nodeGap }}
            >
              {column.note !== null ? <ColumnNote column={column} look={look} onJump={onJump} /> : null}
              {column.nodes.map((node) => (
                <MapNodeButton
                  key={node.id}
                  node={node}
                  height={column.key === "projects" ? projectNodeHeight(map.ports, scale) : null}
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
        <LegendLine color={quiet} label={map.legend.uses} look={look} />
        <LegendLine color={routeLineColor("success", false, theme.colors)} label={map.legend.route} look={look} />
        <LegendLine color={routeLineColor("warning", false, theme.colors)} label={map.legend.notWorking} look={look} />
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

/** A line of the map's legend: a short stroke in a line's colour and what it means; nothing without words (no route drawn). */
function LegendLine({ color, label, look }: { color: string; label: string | null; look: Look }) {
  const { quiet, scale } = look;
  if (label === null) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 18, height: MAP.line.strong, borderRadius: MAP.line.strong, backgroundColor: color }} />
      <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{label}</Text>
    </View>
  );
}

/**
 * The lines of the map, as plain views (plugins get no SVG): bars across and down along each
 * owner's lane, with a rounded corner where a line turns (two borders of a square, one end round),
 * the strong ones drawn last; a route in its state's colour. Behind the nodes, never pressed, and
 * hidden from screen readers: every node says what it relates to. A line whose strength changes fades
 * from the one to the other (MapLine).
 */
function MapLines({ edges, nodes, look }: { edges: MapEdge[]; nodes: ReadonlyMap<string, Placed>; look: Look }) {
  const { theme } = look;
  // Where the lines run, on whole device pixels of this screen, worked out again only when what it reads changed, not
  // on every drawing: the map and its nodes are made anew on each, so one `routesOnce` is kept and compares them by
  // content (CONTRIBUTING.md, "Known classes"). Strong lines last, over the faint ones.
  const [routesOf] = useState(() => routesOnce());
  const routed = routesOf(edges, nodes, PixelRatio.get());
  const lines = useMemo(() => [...routed].sort((a, b) => Number(a.strong) - Number(b.strong)), [routed]);
  // Each line at the other strength, which a line fades from or to: the same lanes and points, since where one line
  // runs depends on no line's strength; only its thickness does.
  const [flippedOf] = useState(() => routesOnce());
  const flipped = flippedOf(
    edges.map((e) => ({ ...e, strong: !e.strong })),
    nodes,
    PixelRatio.get(),
  );
  const others = useMemo(() => new Map(flipped.map((line) => [`${line.from} ${line.to}`, line])), [flipped]);
  const colors = mapLineColors(theme.colors);
  const colorOf = (line: MapEdge) =>
    line.route !== undefined
      ? routeLineColor(line.route.tone, line.strong, theme.colors)
      : !line.strong
        ? colors.faint
        : line.slot !== null
          ? markColors(line.slot, theme.colors).fill
          : colors.strong;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}
    >
      {lines.map((line) => {
        const other = others.get(`${line.from} ${line.to}`);
        return (
          <MapLine
            key={`${line.from} ${line.to}`}
            line={line}
            color={colorOf(line)}
            other={other === undefined ? null : { line: other, color: colorOf(other) }}
          />
        );
      })}
    </View>
  );
}

/**
 * One line of the map. At rest it is drawn as it is; when its strength changed, its faint and its strong drawing
 * cross-fade with the shared move (client/soft.tsx), and once the move ends only its own drawing is left.
 */
function MapLine({ line, color, other }: { line: Route; color: string; other: { line: Route; color: string } | null }) {
  const strength = useGlide(line.strong ? 1 : 0);
  if (!strength.moving || other === null) return <LinePieces line={line} color={color} />;
  const [faint, strong] = line.strong ? [other, { line, color }] : [{ line, color }, other];
  const layer = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" } as const;
  return (
    <>
      <Animated.View
        style={{ ...layer, opacity: strength.value.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }}
      >
        <LinePieces line={faint.line} color={faint.color} />
      </Animated.View>
      <Animated.View style={{ ...layer, opacity: strength.value }}>
        <LinePieces line={strong.line} color={strong.color} />
      </Animated.View>
    </>
  );
}

/** A line's pieces: bars, and corners of two borders with one round end, on whole device pixels, nothing turned. */
function LinePieces({ line, color }: { line: Route; color: string }) {
  return (
    <>
      {line.pieces.map((piece, i) =>
        piece.kind === "bar" ? (
          <View
            key={i}
            style={{
              position: "absolute",
              left: piece.left,
              top: piece.top,
              width: piece.width,
              height: piece.height,
              backgroundColor: color,
            }}
          />
        ) : (
          <View
            key={i}
            style={{
              position: "absolute",
              left: piece.left,
              top: piece.top,
              width: piece.size,
              height: piece.size,
              borderColor: color,
              ...Object.fromEntries(CORNER_SIDES[piece.corner].map((side) => [`border${side}Width`, line.stroke])),
              [`border${piece.corner}Radius`]: piece.size,
            }}
          />
        ),
      )}
    </>
  );
}

/** The two sides of a corner piece that carry the line: those that meet at its round end. */
const CORNER_SIDES = {
  TopLeft: ["Top", "Left"],
  TopRight: ["Top", "Right"],
  BottomLeft: ["Bottom", "Left"],
  BottomRight: ["Bottom", "Right"],
} as const;

/**
 * A node of the map: an account with its mark and count, a project with its box dot, its mark, the mark of a route
 * within it (in its state's colour) and the Needs a look mark when one of its routes does not work (said by the node's
 * label), a service with its count; pressing it selects it. A project is as tall as its route ports need (`height`).
 */
function MapNodeButton({
  node,
  height,
  dots,
  refs,
  look,
  onPress,
  onPlaced,
}: {
  node: MapNode;
  /** A project's height for its ports (`projectNodeHeight`); null for the others, which keep their least height. */
  height: number | null;
  /** Whether a project keeps a place for its box dot, so the titles line up. */
  dots: boolean;
  refs: ProjectRefs;
  look: Look;
  onPress(): void;
  onPlaced(rect: Rect): void;
}) {
  const { theme, quiet, scale } = look;
  // Dimming and the highlight fade with the shared move; at rest the node looks as without it.
  const dim = useGlide(node.dimmed ? 1 : 0);
  const ring = useGlide(node.selected ? 1 : 0);
  return (
    <Animated.View
      onLayout={(event) => onPlaced(event.nativeEvent.layout)}
      style={{ opacity: dim.value.interpolate({ inputRange: [0, 1], outputRange: [1, MAP.dimmed] }) }}
    >
      <Pressable
        role="radio"
        accessibilityLabel={node.accessibilityLabel}
        accessibilityState={{ checked: node.selected }}
        aria-checked={node.selected}
        onPress={onPress}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: MAP.node.gap,
          minHeight: scale.px(MAP.node.minHeight),
          height: height ?? undefined,
          paddingHorizontal: MAP.node.paddingX,
          borderRadius: scale.px(MAP.node.radius),
          borderWidth: 1,
          borderColor: cardLineColor(theme.colors, "strong"),
          backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        })}
      >
        {node.mark !== null ? <AccountMark mark={node.mark} theme={theme} /> : null}
        {dots ? node.dot !== null ? <StateDot dot={node.dot} theme={theme} /> : <View style={{ width: 8 }} /> : null}
        {node.kind === "project" ? <ProjectMark id={node.key} refs={refs} theme={theme} /> : null}
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            minWidth: 0,
            color: theme.colors.foreground,
            fontSize: scale.base,
            fontWeight: node.kind === "service" ? "400" : "600",
          }}
        >
          {node.label}
        </Text>
        {node.count !== null ? (
          <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{node.count}</Text>
        ) : null}
        {node.within !== null ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Icon name="Repeat" size={scale.px(14)} color={pillColors(node.within.tone, theme.colors).text} />
          </View>
        ) : null}
        {node.look ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <LookMark size={scale.px(14)} theme={theme} />
          </View>
        ) : null}
        {/* The selected node's edge, over its own: an opaque colour, so at rest it is the edge alone. */}
        {node.selected || ring.moving ? (
          <Animated.View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
            style={{
              position: "absolute",
              left: -1,
              top: -1,
              right: -1,
              bottom: -1,
              borderWidth: 1,
              borderColor: openCardEdge(theme.colors),
              borderRadius: scale.px(MAP.node.radius),
              opacity: ring.value,
              pointerEvents: "none",
            }}
          />
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

/** What a column says instead of its nodes: still loading, the list's sentence with its jump, or that there is none. */
function ColumnNote({ column, look, onJump }: { column: MapColumn; look: Look; onJump(jump: Jump): void }) {
  const { theme, quiet, scale } = look;
  const note = column.note!;
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      <Text
        style={{
          color: note.jump === null ? quiet : theme.colors.foreground,
          fontSize: scale.smallPlus,
          lineHeight: scale.smallLine,
        }}
      >
        {note.text}
      </Text>
      {note.hint !== null ? (
        <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{note.hint}</Text>
      ) : null}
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
function NoticeCard({
  text,
  hint,
  jump,
  theme,
  look,
  onJump,
}: {
  text: string;
  hint?: string;
  jump?: Jump;
  theme: PluginTheme;
  look: Look;
  onJump?(jump: Jump): void;
}) {
  return (
    <AttentionCard theme={theme} lines="strong" tone="warning">
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: 12,
          rowGap: 6,
          padding: ROW_PADDING,
        }}
      >
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: look.scale.px(220), gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: look.scale.base, lineHeight: look.scale.baseLine }}>
            {text}
          </Text>
          {hint !== undefined ? (
            <Text style={{ color: look.quiet, fontSize: look.scale.smallPlus, lineHeight: look.scale.smallLine }}>
              {hint}
            </Text>
          ) : null}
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

function MapCardView({
  card,
  columns,
  refs,
  look,
  onPick,
  onJump,
  onChange,
}: {
  card: MapCard;
  columns: Columns;
  refs: ProjectRefs;
  look: Look;
  onPick(id: string): void;
  onJump(jump: Jump): void;
  onChange?(id: string): void;
}) {
  const { theme, quiet, scale } = look;
  const shape = PROJECT_CARD.wide;
  const head = (children: ReactNode) => (
    <View
      accessibilityRole="header"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 10,
        rowGap: 4,
        paddingHorizontal: shape.paddingX,
        paddingVertical: shape.paddingY,
      }}
    >
      {children}
    </View>
  );
  const title = (
    <Text style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>{card.title}</Text>
  );
  const frame = {
    borderWidth: 1,
    borderRadius: CARD_RADIUS,
    borderColor: openCardEdge(theme.colors),
    backgroundColor: theme.colors.surface1,
    overflow: "hidden" as const,
  };
  if (card.kind === "project") {
    return (
      <View style={frame}>
        {head(title)}
        <MoreDetails
          more={card.more}
          card={shape}
          compact={false}
          columns={columns}
          refs={refs}
          look={look}
          onJump={onJump}
        />
        {onChange !== undefined ? (
          <ChangeLine title={card.title} card={shape} look={look} onPress={() => onChange(card.id)} />
        ) : null}
      </View>
    );
  }
  return (
    <View style={frame}>
      {head(
        <>
          {card.mark !== null ? <AccountTag part={{ mark: card.mark, name: card.title }} look={look} strong /> : title}
          <CountPill count={card.chips.length} accessibilityLabel={card.count} theme={theme} />
          {card.extra !== null ? <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{card.extra}</Text> : null}
          <View style={{ marginLeft: "auto" }}>
            <JumpButton jump={card.jump} theme={theme} onJump={onJump} />
          </View>
        </>,
      )}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: shape.paddingX,
          paddingBottom: shape.paddingY + 2,
        }}
      >
        {card.chips.map((chip) => (
          <Pressable
            key={chip.id}
            accessibilityRole="button"
            accessibilityLabel={chip.title}
            onPress={() => onPick(chip.id)}
          >
            <Chip text={chip.title} theme={theme} />
          </Pressable>
        ))}
        {card.empty !== null ? <Text style={{ color: quiet, fontSize: scale.smallPlus }}>{card.empty}</Text> : null}
      </View>
    </View>
  );
}
