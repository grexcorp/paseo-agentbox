import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { claudeSettingsDefinition, DEFAULT_CLAUDE_SETTINGS } from "../shared/claude-settings";
import { schedulesRpc } from "../shared/switchboard/rpc";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { claudeTile } from "./claude-view";
import { useBoxList } from "./box-list";
import { CONNECTION_TEXTS } from "./connections-texts";
import { List, Section, type ListRow } from "./list";
import {
  boxesPart,
  connectionsPart,
  overviewRows,
  OVERVIEW_TEXTS,
  vaultPart,
  type OverviewPart,
} from "./overview-view";
import { useSetup } from "./setup-read";
import { setupView } from "./setup-view";
import { useTabProjects } from "./tab-projects";
import { useClaudeStatus } from "./claude-screen";
import { BOXES_KEY, CLAUDE_STATUS_KEY, SB_SCHEDULES_KEY, SETUP_KEY } from "./keys";
import { readAgainHead, useReadAgain } from "./read-again";
import { useCatalog } from "./service-list";
import { MESSAGES_KEYS, useMessagesReads } from "./sb-messages-reads";
import { known } from "./sb-route-reads";
import { loaded } from "./known";
import { messagesTile, runsTile, unreadTiles, type SbTile } from "./sb-messages-view";
import { useNav } from "./nav";
import { useDeviceSetting } from "./settings-store";
import { connectionState } from "./connection-state";
import { useConnectionTest } from "./connection-test";
import { SPACE } from "./shapes";
import { Prose } from "./visuals";
import { messageOf } from "../shared/one-line";

/** Every query the rows read, by its key: what Check Again reads again. */
const OVERVIEW_KEYS = [...MESSAGES_KEYS, SB_SCHEDULES_KEY, CLAUDE_STATUS_KEY, SETUP_KEY, BOXES_KEY];

/** The welcome, once per device until hidden. */
function Intro({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const intro = useDeviceSetting("introDone");
  if (!intro.ready || intro.value) return null;
  return (
    <SettingsCard>
      <Prose title={OVERVIEW_TEXTS.welcome} lines={OVERVIEW_TEXTS.welcomeLines} theme={theme} />
      <SettingsAction
        label={OVERVIEW_TEXTS.shownOnce}
        actionLabel={OVERVIEW_TEXTS.gotIt}
        onPress={() => intro.change(() => true)}
      />
    </SettingsCard>
  );
}

/**
 * The tiles of Scheduled runs and Messages: what each tab would say first, from the messages document, Paseo's schedule
 * list (read as the Scheduled runs tab reads it, so the two share it) and the Messages tab's reads.
 */
function useSbTiles(): SbTile[] {
  const settings = useSettings(messagesDefinition);
  const messagesDocument = loaded(settings);
  const fetchSchedules = useRpc(schedulesRpc);
  const ids =
    messagesDocument.state === "read" ? messagesDocument.value.schedules.map((s) => s.scheduleId).join("\n") : "";
  const list = useQuery({
    queryKey: [...SB_SCHEDULES_KEY, ids],
    queryFn: () => fetchSchedules({}),
    placeholderData: (previous) => previous,
    enabled: messagesDocument.state === "read",
  });
  const messages = useMessagesReads(messagesDocument, settings.status === "ready" ? (settings.revision ?? null) : null);
  if (messagesDocument.state !== "read") return unreadTiles(messagesDocument.state);
  return [
    runsTile(messagesDocument.value, known(list), messages.reads.status, new Date()),
    messagesTile(messagesDocument.value, messages.reads),
  ];
}

/** A row as `overviewRows` gives it. */
type Row = ReturnType<typeof overviewRows>[number];

/** What has to be done next, above all else: one line with the tab's one main button, which leads where it is done. */
function NextStep({ row, theme }: { row: Row } & Pick<PluginSurfaceProps, "theme">) {
  const nav = useNav();
  if (row.next === null) return null;
  const line: ListRow = {
    key: row.tab,
    lead: { icon: row.icon },
    title: row.next.title,
    line: { text: row.next.why },
    action: { label: CONNECTION_TEXTS.openIn(row.tab), onPress: () => nav.openTab(row.tab) },
  };
  return <List rows={[line]} next={row.tab} lines="paseo" theme={theme} />;
}

/** What the Claude accounts row says until the accounts and their state were read. */
const CLAUDE_READING: OverviewPart = { line: OVERVIEW_TEXTS.checking, tone: "muted", pill: "Checking" };

/**
 * The overview tab: what has to be done next, where something needed is missing, then the welcome, then one row per tab
 * with what it would say first (F23), how old that is and reading it again in the section's head. Until each row has
 * said something first, only the grey section stands, so nothing on the page moves meanwhile.
 */
export function Overview({ theme, host }: PluginSurfaceProps) {
  const nav = useNav();
  const again = useReadAgain(OVERVIEW_KEYS);
  const catalog = useCatalog();
  const claude = useSettings(claudeSettingsDefinition);
  const status = useClaudeStatus();
  const connectionTest = useConnectionTest();
  const setup = useSetup();
  const boxes = useBoxList(host.id);
  const { projects } = useTabProjects(host.id);
  const vault = connectionState(
    catalog.data,
    catalog.isError ? messageOf(catalog.error) : null,
    connectionTest.result,
    connectionTest.settings,
  );
  const settings = claude.status === "ready" && claude.values ? claude.values : DEFAULT_CLAUDE_SETTINGS;
  const claudeRead = claude.status !== "loading" && !status.isPending;
  const [runs, messages] = useSbTiles();
  const rows = overviewRows(
    {
      connections: connectionsPart(projects.length),
      vault: vaultPart(vault),
      claude: claudeRead ? claudeTile(settings, status.data ?? null, status.data?.now ?? Date.now()) : CLAUDE_READING,
      boxes: boxesPart(setupView(setup.answer, boxes.answer), setup.answer.state, boxes.answer),
      runs: runs!,
      messages: messages!,
    },
    // By the last answers that could be read, so neither reading again nor a read that fails moves the step.
    { vault, setup: setupView(setup.last, boxes.last) },
  );
  const [shown, setShown] = useState(false);
  const reading = !shown && rows.some((row) => row.pill === "Checking");
  if (!shown && !reading) setShown(true);
  const step = rows.find((row) => row.next !== null);
  const rowOf = (row: Row): ListRow => ({
    key: row.tab,
    lead: { icon: row.icon },
    title: row.title,
    line: { text: row.line },
    pill: row.pill === null ? null : { word: row.pill, tone: row.tone },
    go: () => nav.openTab(row.tab),
  });
  return (
    <View style={{ gap: SPACE.xl }}>
      {reading || step === undefined ? null : <NextStep row={step} theme={theme} />}
      {reading ? null : <Intro theme={theme} />}
      <Section
        title={OVERVIEW_TEXTS.section}
        action={readAgainHead(again)}
        reading={reading ? { rows: rows.length, lines: "paseo" } : null}
        theme={theme}
      >
        <List rows={rows.map(rowOf)} lines="paseo" theme={theme} />
      </Section>
    </View>
  );
}
