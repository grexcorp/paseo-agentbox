import { useEffect, useState } from "react";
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
import { useDeviceSetting, useVaultSettings } from "./settings-store";
import { connectionState } from "./connection-state";
import { useConnectionTest } from "./connection-test";
import { SPACE } from "./shapes";
import { Prose } from "./visuals";
import { messageOf } from "../shared/one-line";

/** Every query the rows read, by its key: what Check Again reads again. */
const OVERVIEW_KEYS = [...MESSAGES_KEYS, SB_SCHEDULES_KEY, CLAUDE_STATUS_KEY, SETUP_KEY, BOXES_KEY];

/** The welcome, once per device until hidden. */
function Intro({ onDone, theme }: { onDone(): void } & Pick<PluginSurfaceProps, "theme">) {
  return (
    <SettingsCard>
      <Prose title={OVERVIEW_TEXTS.welcome} lines={OVERVIEW_TEXTS.welcomeLines} theme={theme} />
      <SettingsAction label={OVERVIEW_TEXTS.shownOnce} actionLabel={OVERVIEW_TEXTS.gotIt} onPress={onDone} />
    </SettingsCard>
  );
}

/**
 * The tiles of Scheduled runs and Messages: what each tab would say first, from the messages document, Paseo's schedule
 * list (read as the Scheduled runs tab reads it, so the two share it) and the Messages tab's reads; and whether one of
 * these has neither answered nor failed yet (`reading`).
 */
function useSbTiles(): { tiles: SbTile[]; reading: boolean } {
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
  const { reads } = useMessagesReads(
    messagesDocument,
    settings.status === "ready" ? (settings.revision ?? null) : null,
  );
  if (messagesDocument.state !== "read")
    return { tiles: unreadTiles(messagesDocument.state), reading: messagesDocument.state === "reading" };
  const { status, listener, token, notes, threads } = reads;
  return {
    tiles: [
      runsTile(messagesDocument.value, known(list), status, new Date()),
      messagesTile(messagesDocument.value, reads),
    ],
    reading: !list.isFetched || [status, listener, token, notes, threads].some((read) => read.state === "reading"),
  };
}

/** A row as `overviewRows` gives it. */
type Row = ReturnType<typeof overviewRows>[number];

/**
 * What has to be done next, above all else: one line with the tab's one main button; the button and the whole line lead
 * where it is done.
 */
function NextStep({ row, theme }: { row: Row } & Pick<PluginSurfaceProps, "theme">) {
  const nav = useNav();
  if (row.next === null) return null;
  const open = () => nav.openTab(row.tab);
  const line: ListRow = {
    key: row.tab,
    lead: { icon: row.icon },
    title: row.next.title,
    line: { text: row.next.why },
    action: { label: CONNECTION_TEXTS.openIn(row.tab), onPress: open },
    go: open,
  };
  return <List rows={[line]} next={row.tab} lines="paseo" theme={theme} />;
}

/** What the Claude accounts row says until the accounts and their state were read. */
const CLAUDE_READING: OverviewPart = { line: OVERVIEW_TEXTS.checking, tone: "muted", pill: "Checking" };

/** The hosts whose rows were read once: there they are not grey again, also when the tab is left and opened anew (L28). */
const readOnce = new Set<string>();

/**
 * The overview tab: what has to be done next, from the first answer that says that something needed is missing, then the
 * welcome, then one row per tab with what it would say first (F23), how old that is and reading it again in the
 * section's head. The rows are grey until each read they go by has answered or failed once (L28).
 */
export function Overview({ theme, host }: PluginSurfaceProps) {
  const nav = useNav();
  const again = useReadAgain(OVERVIEW_KEYS);
  const catalog = useCatalog();
  const claude = useSettings(claudeSettingsDefinition);
  const status = useClaudeStatus();
  const connectionTest = useConnectionTest();
  const saved = loaded(useVaultSettings());
  const setup = useSetup();
  const boxes = useBoxList(host.id);
  const { projects } = useTabProjects(host.id);
  const intro = useDeviceSetting("introDone");
  const vault = connectionState(
    catalog.data,
    catalog.isError ? messageOf(catalog.error) : null,
    connectionTest.result,
    connectionTest.settings,
  );
  const settings = claude.status === "ready" && claude.values ? claude.values : DEFAULT_CLAUDE_SETTINGS;
  const claudeRead = claude.status !== "loading" && status.isFetched;
  const sb = useSbTiles();
  const [runs, messages] = sb.tiles;
  const reading =
    !readOnce.has(host.id) &&
    (saved.state === "reading" ||
      sb.reading ||
      !claudeRead ||
      ![catalog, setup.query, boxes.query].every((read) => read.isFetched));
  useEffect(() => {
    if (!reading) readOnce.add(host.id);
  }, [reading, host.id]);
  // The welcome stands as soon as this device's settings are read, never above rows that stand already without it.
  const [without, setWithout] = useState(false);
  if (!reading && !intro.ready && !without) setWithout(true);
  const rows = overviewRows(
    {
      connections: connectionsPart(projects.length),
      vault: vaultPart(vault),
      claude: claudeRead ? claudeTile(settings, status.data ?? null, status.data?.now ?? Date.now()) : CLAUDE_READING,
      boxes: boxesPart(setupView(setup.answer, boxes.answer), setup.answer.state, boxes.answer),
      runs: runs!,
      messages: messages!,
    },
    // By the last answers that could be read, so neither reading again nor a read that fails moves the step; only the
    // saved settings say that Agent Vault is not connected, since a service list read before them can say so wrongly.
    saved.state === "reading"
      ? null
      : {
          vault: saved.state === "read" ? vault : null,
          vaultNewer: catalog.dataUpdatedAt > setup.query.dataUpdatedAt,
          setup: setupView(setup.last, boxes.last),
        },
  );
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
      {step === undefined ? null : <NextStep row={step} theme={theme} />}
      {intro.ready && !intro.value && !without ? <Intro onDone={() => intro.change(() => true)} theme={theme} /> : null}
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
