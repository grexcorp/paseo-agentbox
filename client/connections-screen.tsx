import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsRow, TextInput } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { useBoxList } from "./box-list";
import { markColors, openCardEdge, strongerColors } from "./colors";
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
import { COLUMNS, MORE_LABEL, PROJECT_CARD, ROW_PADDING, WIDE_MIN } from "./connections-layout";
import { connectionsModel, loaded } from "./connections-model";
import { CONNECTION_TEXTS } from "./connections-texts";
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
  const [width, setWidth] = useState<number | null>(null);

  const model = connectionsModel({
    projects,
    boxes: answer,
    vault: loaded(vaultSettings),
    claude: loaded(claudeSettings),
    now: Date.now(),
  });
  const view = connectionsView(model, state);
  const compact = layout.compact || (width !== null && width < WIDE_MIN);
  // The stronger colours, worked out once per drawing and handed down with the theme.
  const look: Look = { theme, quiet: strongerColors(theme.colors).quietText };
  const { quiet } = look;
  const jump = (target: Jump) => nav.openTab(target.tab);

  return (
    <View style={{ gap: 14, marginTop: 8, marginBottom: BOTTOM_SPACE }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ gap: 4, paddingHorizontal: 4 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: TITLE, lineHeight: TITLE_LINE, fontWeight: "700" }}>
          {TITLE_TEXT}
        </Text>
        <Text style={{ color: quiet, fontSize: BASE, lineHeight: BASE_LINE }}>{CONNECTION_TEXTS.intro}</Text>
      </View>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 10 }}>
        {view.tiles.map((tile) => (
          <TileButton key={tile.pivot} tile={tile} look={look} onPress={() => setState((s) => ({ ...s, pivot: tile.pivot }))} />
        ))}
      </View>
      <Search value={state.search} compact={compact} look={look} onChange={(search) => setState((s) => ({ ...s, search }))} />
      {view.notices.map((notice) => (
        <AttentionCard key={notice.key} theme={theme} tone="warning">
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, padding: ROW_PADDING }}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, gap: 2 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: BASE, lineHeight: BASE_LINE }}>{notice.text}</Text>
              <Text style={{ color: quiet, fontSize: SMALL + 1, lineHeight: SMALL_LINE }}>{notice.hint}</Text>
            </View>
            <View style={{ marginLeft: "auto" }}>
              <JumpButton jump={notice.jump} theme={theme} onJump={jump} />
            </View>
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
  const { foreground, surface0, surface1, surface2, border } = theme.colors;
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
        borderColor: tile.chosen ? foreground : border,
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
        borderColor: row.open ? openCardEdge(theme.colors) : theme.colors.border,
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
      {more !== null ? (
        <View style={{ marginHorizontal: card.paddingX, borderTopWidth: 1, borderTopColor: theme.colors.border, paddingVertical: 4 }}>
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
      ) : null}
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
