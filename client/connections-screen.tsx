import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsRow, TextInput } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { boxesRpc } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import { NO_TAB_STATE, pollMs, type BoxesAnswer } from "./boxes-view";
import { markColors, strongerColors } from "./colors";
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
  type PickRow,
  type ProjectRow,
  type Section,
  type TabState,
  type Tile,
} from "./connections-list";
import { connectionsModel, loaded } from "./connections-model";
import { CONNECTION_TEXTS } from "./connections-texts";
import { BOXES_KEY } from "./keys";
import { SETTINGS_TABS, useNav } from "./nav";
import { useVaultSettings } from "./settings-store";
import { useTabProjects } from "./tab-projects";
import { AttentionCard, BASE, BASE_LINE, Button, NUMBER, NUMBER_LINE, SMALL, SMALL_LINE, StateLine, TITLE, TITLE_LINE } from "./visuals";

/**
 * The Connections tab: what each project of this host uses (its box, its Claude account, its
 * Agent Vault services), sorted by project, by account or by service. View only: it reads what the
 * other tabs read (the box list with the Boxes tab's query, the two settings documents, Paseo's
 * project list) and changes nothing; each line jumps to the tab where it is changed. What it shows
 * comes from the model (`client/connections-model.ts`) and the list made of it
 * (`client/connections-list.ts`), names only, as plain text.
 */
export function ConnectionsScreen(props: PluginSurfaceProps) {
  return <Connections key={props.host.id} {...props} />;
}

const TITLE_TEXT = SETTINGS_TABS.find((tab) => tab.id === "connections")!.title;

/** The words the box column shows with a dot or as a short state; longer hints are cut there and shown whole under More. */
const BOX_WORDS = [BOX_TEXTS.running, BOX_TEXTS.stopped, BOX_TEXTS.broken, BOX_TEXTS.noBox, BOX_TEXTS.checking, ...Object.values(BOX_TEXTS.underWay)];
/** A generous width per character of the small text, so the longest of these words fits whatever the font. */
const GLYPH = 7.5;

/**
 * The fixed widths of the columns by projects, shared by the header line and every row so they
 * line up: the box (its dot and the longest box word), the account (mark and name, cut to one
 * line), the services count and More / Less, which keeps its width when its word changes.
 */
const COLUMNS = {
  box: 14 + Math.ceil(Math.max(...BOX_WORDS.map((w) => w.length)) * GLYPH),
  account: 168,
  services: 96,
  toggle: 88,
  gap: 16,
  /** The narrowest a title may get before the rows take two lines. */
  title: 160,
} as const;
/** Row padding on each side, plus the card's edge. */
const ROW_PADDING = 16;
/** Narrower than this, the rows by projects take two lines: the title, then the columns. */
const WIDE_MIN = 2 * (ROW_PADDING + 1) + COLUMNS.title + COLUMNS.box + COLUMNS.account + COLUMNS.services + COLUMNS.toggle + 4 * COLUMNS.gap;

function Connections({ theme, host, layout }: PluginSurfaceProps) {
  const nav = useNav();
  const getBoxes = useRpc(boxesRpc);
  // The Boxes tab's query: the same key and the same pace, so both tabs show one box list.
  const boxes = useQuery({
    queryKey: BOXES_KEY,
    queryFn: () => getBoxes({}),
    refetchInterval: (query) => pollMs(query.state.data ?? "loading", NO_TAB_STATE),
  });
  const vaultSettings = useVaultSettings();
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const projects = useTabProjects(host.id);
  const [state, setState] = useState<TabState>(START);
  const [width, setWidth] = useState<number | null>(null);

  const answer: BoxesAnswer = boxes.isPending ? "loading" : boxes.isError ? "failed" : boxes.data;
  const model = connectionsModel({
    projects,
    boxes: answer,
    vault: loaded(vaultSettings),
    claude: loaded(claudeSettings),
    now: Date.now(),
  });
  const view = connectionsView(model, state);
  const compact = layout.compact || (width !== null && width < WIDE_MIN);
  const quiet = strongerColors(theme.colors).quietText;
  const jump = (target: Jump) => nav.openTab(target.tab);

  return (
    <View style={{ gap: 14, marginTop: 8 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ gap: 4, paddingHorizontal: 4 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: TITLE, lineHeight: TITLE_LINE, fontWeight: "700" }}>
          {TITLE_TEXT}
        </Text>
        <Text style={{ color: quiet, fontSize: BASE, lineHeight: BASE_LINE }}>{CONNECTION_TEXTS.intro}</Text>
      </View>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 10 }}>
        {view.tiles.map((tile) => (
          <TileButton key={tile.pivot} tile={tile} theme={theme} onPress={() => setState((s) => ({ ...s, pivot: tile.pivot }))} />
        ))}
      </View>
      <Search value={state.search} theme={theme} onChange={(search) => setState((s) => ({ ...s, search }))} />
      {view.notices.map((notice) => (
        <AttentionCard key={notice.key} theme={theme} tone="warning">
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, padding: ROW_PADDING }}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, gap: 2 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: BASE, lineHeight: BASE_LINE }}>{notice.text}</Text>
              <Text style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{notice.hint}</Text>
            </View>
            <JumpButton jump={notice.jump} theme={theme} onJump={jump} />
          </View>
        </AttentionCard>
      ))}
      {view.empty !== null ? (
        <AttentionCard theme={theme} tone="neutral">
          <SettingsRow label={view.empty.label} hint={view.empty.hint ?? undefined} />
        </AttentionCard>
      ) : null}
      {view.sections.map((section) => (
        <ListSection
          key={section.key}
          section={section}
          header={section.key === "projects" && !compact ? <ColumnHeader columns={view.columns} theme={theme} /> : null}
          theme={theme}
          onJump={jump}
        >
          {section.rows.map((row) =>
            row.kind === "project" ? (
              <ProjectLine
                key={row.id}
                row={row}
                compact={compact}
                theme={theme}
                onToggle={() => setState((s) => toggleProject(s, row.id))}
                onJump={jump}
              />
            ) : (
              <PickLine key={row.id} row={row} theme={theme} onPress={() => setState((s) => showProject(s, row.id))} />
            ),
          )}
        </ListSection>
      ))}
    </View>
  );
}

/** A big number that also chooses what the list is sorted by: the chosen one filled, the others as cards. */
function TileButton({ tile, theme, onPress }: { tile: Tile; theme: PluginTheme; onPress(): void }) {
  const { foreground, surface0, surface1, surface2, border } = theme.colors;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={CONNECTION_TEXTS.tileLabel(tile.value, tile.label)}
      accessibilityState={{ selected: tile.chosen }}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        minWidth: 0,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: tile.chosen ? foreground : border,
        backgroundColor: tile.chosen ? foreground : pressed ? surface2 : surface1,
      })}
    >
      <Text style={{ color: tile.chosen ? surface0 : foreground, fontSize: NUMBER, lineHeight: NUMBER_LINE, fontWeight: "700" }}>{tile.value}</Text>
      <Text numberOfLines={1} style={{ color: tile.chosen ? surface0 : strongerColors(theme.colors).quietText, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>
        {tile.label}
      </Text>
    </Pressable>
  );
}

function Search({ value, theme, onChange }: { value: string; theme: PluginTheme; onChange(text: string): void }) {
  const quiet = strongerColors(theme.colors).quietText;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        alignSelf: "flex-end",
        width: 260,
        maxWidth: "100%",
        height: 34,
        paddingHorizontal: 12,
        borderRadius: 9999,
        borderWidth: 1,
        borderColor: theme.colors.border,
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
        style={{ flex: 1, color: theme.colors.foreground, fontSize: BASE }}
      />
    </View>
  );
}

/** An account: its mark (initial on its colour) and its name, which is always written, so colour is never the only signal. */
function AccountTag({ part, theme, strong = false }: { part: AccountPart; theme: PluginTheme; strong?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
      {part.mark !== null ? <AccountMark mark={part.mark} theme={theme} /> : null}
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          color: part.mark === null ? strongerColors(theme.colors).quietText : theme.colors.foreground,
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
function BoxTag({ box, theme, oneLine = false }: { box: BoxPart; theme: PluginTheme; oneLine?: boolean }) {
  if (box.dot !== null) return <StateLine word={box.word} dot={box.dot} theme={theme} />;
  return (
    <Text numberOfLines={oneLine ? 1 : undefined} style={{ color: strongerColors(theme.colors).quietText, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>
      {box.word}
    </Text>
  );
}

/** A cell of a fixed width, the same in the header line and in every row. */
function Cell({ width, children }: { width: number; children?: ReactNode }) {
  return <View style={{ width, flexDirection: "row", alignItems: "center", overflow: "hidden" }}>{children}</View>;
}

/** The quiet line naming the columns above the rows, wide layout only; a column left out is left out here too. */
function ColumnHeader({ columns, theme }: { columns: Columns; theme: PluginTheme }) {
  const label = (text: string) => <Text style={{ color: strongerColors(theme.colors).quietText, fontSize: SMALL, fontWeight: "600" }}>{text}</Text>;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", alignItems: "center", gap: COLUMNS.gap, paddingHorizontal: ROW_PADDING + 1 }}
    >
      <View style={{ flex: 1 }} />
      {columns.box !== null ? <Cell width={COLUMNS.box}>{label(columns.box)}</Cell> : null}
      {columns.account !== null ? <Cell width={COLUMNS.account}>{label(columns.account)}</Cell> : null}
      {columns.services !== null ? <Cell width={COLUMNS.services}>{label(columns.services)}</Cell> : null}
      <Cell width={COLUMNS.toggle} />
    </View>
  );
}

/** A section: its head (an account's mark, the title, the count and what follows it), then its rows in one card. */
function ListSection({
  section,
  header,
  theme,
  onJump,
  children,
}: {
  section: Section;
  header: ReactNode;
  theme: PluginTheme;
  onJump(jump: Jump): void;
  children: ReactNode;
}) {
  const quiet = strongerColors(theme.colors).quietText;
  const count = section.extra === null ? section.count : `${section.count} · ${section.extra}`;
  return (
    <View style={{ gap: 10, marginTop: 6 }}>
      <View accessibilityRole="header" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4, paddingHorizontal: 4 }}>
        {section.mark !== null ? (
          <AccountTag part={{ mark: section.mark, name: section.title }} theme={theme} strong />
        ) : (
          <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{section.title}</Text>
        )}
        <Text style={{ color: quiet, fontSize: SMALL + 1 }}>{count}</Text>
      </View>
      {section.notice !== null ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, paddingHorizontal: 4 }}>
          <Text style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE, flexShrink: 1 }}>{section.notice.text}</Text>
          <JumpButton jump={section.notice.jump} theme={theme} onJump={onJump} />
        </View>
      ) : null}
      {section.rows.length > 0 ? (
        <>
          {header}
          <AttentionCard theme={theme} tone="neutral">
            {children}
          </AttentionCard>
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
  theme,
  onToggle,
  onJump,
}: {
  row: ProjectRow;
  compact: boolean;
  theme: PluginTheme;
  onToggle(): void;
  onJump(jump: Jump): void;
}) {
  const quiet = strongerColors(theme.colors).quietText;
  const more = row.more;
  const title = (
    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>
      {row.title}
    </Text>
  );
  const cells = (
    <>
      {row.box !== null ? (
        <Cell width={COLUMNS.box}>
          <BoxTag box={row.box} theme={theme} oneLine />
        </Cell>
      ) : null}
      {row.account !== null ? (
        <Cell width={COLUMNS.account}>
          <AccountTag part={row.account} theme={theme} />
        </Cell>
      ) : null}
      {row.services !== null ? (
        <Cell width={COLUMNS.services}>
          <Text numberOfLines={1} style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>
            {row.services}
          </Text>
        </Cell>
      ) : null}
    </>
  );
  const toggle = (
    <View style={{ width: COLUMNS.toggle, alignItems: "flex-end" }}>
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
    <View>
      {compact ? (
        <View style={{ paddingHorizontal: ROW_PADDING, paddingVertical: 10, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: COLUMNS.gap }}>
            {title}
            {toggle}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: COLUMNS.gap, rowGap: 4 }}>{cells}</View>
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: COLUMNS.gap, paddingHorizontal: ROW_PADDING, paddingVertical: 10, minHeight: 52 }}>
          {title}
          {cells}
          {toggle}
        </View>
      )}
      {more !== null ? (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, backgroundColor: theme.colors.surface0, paddingHorizontal: ROW_PADDING, paddingVertical: 4 }}>
          {more.box !== null ? (
            <MoreLine label={more.box.label} jump={more.box.jump} theme={theme} onJump={onJump}>
              <BoxTag box={more.box.value} theme={theme} />
            </MoreLine>
          ) : null}
          <MoreLine label={more.account.label} jump={more.account.jump} theme={theme} onJump={onJump}>
            {more.account.value !== null ? <AccountTag part={more.account.value} theme={theme} /> : null}
            <Text style={{ color: quiet, fontSize: SMALL, lineHeight: SMALL_LINE, flexShrink: 1 }}>{more.account.how}</Text>
          </MoreLine>
          <MoreLine label={more.services.label} jump={more.services.jump} theme={theme} onJump={onJump}>
            {more.services.chips.map((chip) => (
              <Chip key={chip} text={chip} theme={theme} />
            ))}
            {more.services.none !== null ? <Text style={{ color: quiet, fontSize: SMALL + 1 }}>{more.services.none}</Text> : null}
          </MoreLine>
        </View>
      ) : null}
    </View>
  );
}

/** One line of More: the label, the value, and the jump to the tab where it is changed on the right. */
function MoreLine({ label, jump, theme, onJump, children }: { label: string; jump: Jump; theme: PluginTheme; onJump(jump: Jump): void; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 4, paddingVertical: 8 }}>
      <Text style={{ width: 150, color: strongerColors(theme.colors).quietText, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{label}</Text>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>{children}</View>
      <JumpButton jump={jump} theme={theme} onJump={onJump} />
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
function PickLine({ row, theme, onPress }: { row: PickRow; theme: PluginTheme; onPress(): void }) {
  const quiet = strongerColors(theme.colors).quietText;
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
        {row.account !== null ? <AccountTag part={row.account} theme={theme} /> : null}
      </View>
      <Icon name="ChevronRight" size={BASE} color={quiet} />
    </Pressable>
  );
}
