import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { View } from "react-native";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { schedulesRpc } from "../shared/switchboard/rpc";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { claudeTile } from "./claude-view";
import { useBoxList } from "./box-list";
import { CONNECTION_TEXTS } from "./connections-texts";
import { List, Section, type ListRow } from "./list";
import {
  boxesPart,
  overviewRows,
  OVERVIEW_TEXTS,
  READING_PART,
  vaultPart,
  type OverviewPart,
  type OverviewRow,
} from "./overview-view";
import { SettingsRow } from "./paseo-rows";
import { useSetup } from "./setup-read";
import { setupView } from "./setup-view";
import { useTabProjects } from "./tab-projects";
import { useClaudeStatus } from "./claude-status";
import { BOXES_KEY, CLAUDE_STATUS_KEY, QUEUE_KEY, SB_SCHEDULES_KEY, SETUP_KEY } from "./keys";
import { useQueueAsItIs } from "./queue-read";
import { queuePart } from "./queue-view";
import { readAgainHead, useReadAgain } from "./read-again";
import { useCatalog } from "./service-list";
import { MESSAGES_KEYS, useMessagesReads } from "./sb-messages-reads";
import { known, latest } from "./sb-route-reads";
import { loaded, type Known } from "./known";
import { messagesTile, runsTile, unreadTiles, type SbTile } from "./sb-messages-view";
import { CONNECTIONS_ICON, RESOURCES_ICON, tabTitle, useNav } from "./nav";
import { useDeviceSetting, useVaultSettings } from "./settings-store";
import { connectionState } from "./connection-state";
import { useConnectionTest } from "./connection-test";
import { useResources } from "./resources-read";
import { RESOURCES_TEXTS } from "./resources-texts";
import { resourcesGlance } from "./resources-view";
import { SPACE } from "./shapes";
import { Figures } from "./use-figure";
import { AttentionCard, Button, Prose } from "./visuals";
import { messageOf } from "../shared/one-line";

/** Every query the rows read, by its key: what Check Again reads again. */
const OVERVIEW_KEYS = [...MESSAGES_KEYS, SB_SCHEDULES_KEY, CLAUDE_STATUS_KEY, SETUP_KEY, BOXES_KEY, QUEUE_KEY];

/** The welcome, once per device until hidden. */
function Intro({ onDone, theme }: { onDone(): void } & Pick<PluginSurfaceProps, "theme">) {
  return (
    <AttentionCard lines="paseo" theme={theme}>
      <Prose title={OVERVIEW_TEXTS.welcome} lines={OVERVIEW_TEXTS.welcomeLines} theme={theme} />
      <SettingsRow label={OVERVIEW_TEXTS.shownOnce}>
        <Button size="small" label={OVERVIEW_TEXTS.gotIt} onPress={onDone} theme={theme} />
      </SettingsRow>
    </AttentionCard>
  );
}

/**
 * A read as a row takes it: once it has failed it stays failed while it is asked for again, so the row does not go back
 * to Checking each time.
 */
function steady<T>(query: { isFetched: boolean }, read: Known<T>): Known<T> {
  return read.state === "reading" && query.isFetched ? { state: "failed" } : read;
}

/** Whether a tile still says nothing for one of `reads`; one that says something needs none of them for it. */
function waits({ pill }: SbTile, reads: readonly Known<unknown>[]): boolean {
  return pill === "Checking" && reads.some((read) => read.state === "reading");
}

/**
 * The tiles of Scheduled runs and Messages: what each tab would say first, from the messages document, Paseo's schedule
 * list (read as the Scheduled runs tab reads it, so the two share it) and the Messages tab's reads; and whether one of
 * the two still waits for these (`reading`; the reads the other rows share are theirs to wait for).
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
  const { status, listener, token, notes } = reads;
  const schedules = steady(list, known(list));
  const runs = runsTile(messagesDocument.value, schedules, status, new Date());
  const messages = messagesTile(messagesDocument.value, reads);
  return {
    tiles: [runs, messages],
    reading: waits(runs, [schedules, status]) || waits(messages, [status, listener, token, notes]),
  };
}

/**
 * What has to be done next, above all else: one line with the tab's one main button; the button and the whole line lead
 * where it is done.
 */
function NextStep({ row, theme }: { row: OverviewRow } & Pick<PluginSurfaceProps, "theme">) {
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

/**
 * The two pages that show the whole at once, with a glimpse of each: *Connections*, and *Resources* with this host's use
 * live (B45). A part of its own, so its reads hold back no row under it, nor those of a folded host.
 */
function Glance({ theme, host }: Pick<PluginSurfaceProps, "theme" | "host">) {
  const nav = useNav();
  // Folded away, or behind another screen, it has no width: then it asks for nothing.
  const [seen, setSeen] = useState(true);
  const { projects } = useTabProjects(host.id);
  // The app draws this page from this host; one it loses meanwhile fails to answer, which the row says.
  const [read] = useResources([{ id: host.id, title: host.label, own: true, link: "on" }], seen);
  const { line, figures } = resourcesGlance(read!);
  const rows: ListRow[] = [
    {
      key: "connections",
      lead: { icon: CONNECTIONS_ICON },
      title: tabTitle("connections"),
      line: { text: OVERVIEW_TEXTS.connections(projects.length) },
      go: () => nav.openTab("connections"),
    },
    {
      key: "resources",
      lead: { icon: RESOURCES_ICON },
      title: RESOURCES_TEXTS.title,
      line,
      below: <Figures figures={figures} full={false} beside theme={theme} />,
      go: nav.openResources,
    },
  ];
  return (
    <View onLayout={(event) => setSeen(event.nativeEvent.layout.width > 0)}>
      <Section title={OVERVIEW_TEXTS.glance} theme={theme}>
        <List rows={rows} lines="paseo" theme={theme} />
      </Section>
    </View>
  );
}

/** Where the query cache keeps that the rows stood (`useStood`); nothing is asked for under it. */
const STOOD_KEY = ["agentbox", "overview-stood"];

/**
 * Whether the rows stood once, from `read` on: kept in the query cache like the answers they show, which drops both
 * some minutes after the tab was left. So opened again before that it shows its rows at once, and later it reads them
 * for the first time again (L28).
 */
function useStood(read: boolean): boolean {
  const client = useQueryClient();
  const { data: stood } = useQuery({
    queryKey: STOOD_KEY,
    queryFn: () => false,
    enabled: false,
    staleTime: Infinity,
    initialData: false,
  });
  useEffect(() => {
    if (read && !stood) client.setQueryData(STOOD_KEY, true);
  }, [client, read, stood]);
  return stood;
}

/**
 * The rows of a host's overview by everything they read, and whether they are still read for the first time (`reading`):
 * the Overview draws them, and a folded host goes by the same (`client/settings-tabs.tsx`), so the two never disagree.
 */
export function useOverview(host: PluginSurfaceProps["host"]): { rows: OverviewRow[]; reading: boolean } {
  const connectionTest = useConnectionTest();
  const catalog = useCatalog(connectionTest.settings);
  const claude = useSettings(claudeSettingsDefinition);
  const status = useClaudeStatus();
  const saved = loaded(useVaultSettings());
  const setup = useSetup();
  const setupNow = steady(setup.query, setup.answer);
  const boxes = useBoxList(host.id);
  const boxesNow = steady(boxes.query, boxes.answer);
  const queue = useQueueAsItIs();
  const vault = connectionState(
    catalog.data,
    catalog.isError ? messageOf(catalog.error) : null,
    connectionTest.result,
    connectionTest.settings,
  );
  const settings = loaded(claude);
  // Without an account the row says so whatever the plugin answers about them.
  const claudeRead =
    settings.state === "failed" ||
    (settings.state === "read" && (settings.value.accounts.length === 0 || status.isFetched));
  const sb = useSbTiles();
  const [runs, messages] = sb.tiles;
  const read =
    saved.state !== "reading" &&
    claudeRead &&
    !sb.reading &&
    [catalog, setup.query, boxes.query, queue].every((query) => query.isFetched);
  const stood = useStood(read);
  const reading = !read && !stood;
  const rows = overviewRows(
    {
      // Until the saved settings are read the connection's state goes by a list that can be older than they are.
      vault: saved.state === "reading" ? READING_PART : vaultPart(vault, saved.state),
      claude: claudeRead ? claudeTile(settings, status.data ?? null, status.data?.now ?? Date.now()) : READING_PART,
      boxes: boxesPart(setupView(setupNow, boxesNow), setupNow.state, boxesNow),
      queue: queuePart(steady(queue, latest(queue))),
      runs: runs!,
      messages: messages!,
    },
    // By the last answers that could be read, so neither reading again nor a read that fails moves the step.
    saved.state === "reading"
      ? null
      : {
          vault: saved.state === "read" ? vault : null,
          vaultNewer: catalog.dataUpdatedAt > setup.query.dataUpdatedAt,
          setup: setupView(setup.last, boxes.last),
          setupRead: setup.query.isFetched,
        },
  );
  return { rows, reading };
}

/**
 * The overview tab: what has to be done next, from the first answer that says that something needed is missing, then the
 * welcome, then the two pages that show the whole at once, then one row per tab with what it would say first (F23), how
 * old that is and reading it again in the section's head. The rows are grey until each read they go by has answered or
 * failed once (L28).
 */
export function Overview({ theme, host }: PluginSurfaceProps) {
  const nav = useNav();
  const again = useReadAgain(OVERVIEW_KEYS);
  const intro = useDeviceSetting("introDone");
  const { rows, reading } = useOverview(host);
  // The welcome stands as soon as this device's settings are read, never above rows that stand already without it.
  const [without, setWithout] = useState(false);
  if (!reading && !intro.ready && !without) setWithout(true);
  const step = rows.find((row) => row.next !== null);
  const rowOf = (row: OverviewRow): ListRow => ({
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
      {/* Each section brings the room under it. */}
      <View>
        <Glance theme={theme} host={host} />
        <Section
          title={OVERVIEW_TEXTS.section}
          action={readAgainHead(again)}
          reading={reading ? { rows: rows.length, lines: "paseo" } : null}
          theme={theme}
        >
          <List rows={rows.map(rowOf)} lines="paseo" theme={theme} />
        </Section>
      </View>
    </View>
  );
}
