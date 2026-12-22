import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { catalogRpc } from "../shared/rpc";
import { claudeSettingsDefinition, DEFAULT_CLAUDE_SETTINGS } from "../shared/claude-settings";
import { schedulesRpc } from "../shared/switchboard/rpc";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { claudeTile } from "./claude-view";
import { useBoxList } from "./box-list";
import { boxesPart, connectionsPart, overviewRows, OVERVIEW_TEXTS } from "./overview-view";
import { useSetup } from "./setup-read";
import { setupView } from "./setup-view";
import { useTabProjects } from "./tab-projects";
import { useClaudeStatus } from "./claude-screen";
import { BOXES_KEY, CATALOG_KEY, CLAUDE_STATUS_KEY, SB_SCHEDULES_KEY, SETUP_KEY } from "./keys";
import { useMessagesReads } from "./sb-messages-reads";
import { known } from "./sb-route-reads";
import { loaded } from "./known";
import { messagesTile, runsTile, unreadTiles, type SbTile } from "./sb-messages-view";
import { useNav } from "./nav";
import { useDeviceSetting } from "./settings-store";
import { connectionState } from "./connection-state";
import { useConnectionTest } from "./connection-test";
import { Prose, Tile } from "./visuals";
import { messageOf } from "../shared/one-line";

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
function useSbTiles(): { tiles: SbTile[]; refresh(): void } {
  const queryClient = useQueryClient();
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
  const refresh = () => {
    messages.refresh();
    void queryClient.invalidateQueries({ queryKey: SB_SCHEDULES_KEY });
  };
  if (messagesDocument.state !== "read") return { tiles: unreadTiles(messagesDocument.state), refresh };
  return {
    tiles: [
      runsTile(messagesDocument.value, known(list), messages.reads.status, new Date()),
      messagesTile(messagesDocument.value, messages.reads),
    ],
    refresh,
  };
}

/** The overview tab: the welcome, then one row per tab, each a pill and one short line (F23); and Check Again. */
export function Overview({ theme, host }: PluginSurfaceProps) {
  const nav = useNav();
  const queryClient = useQueryClient();
  const getCatalog = useRpc(catalogRpc);
  const catalog = useQuery({ queryKey: CATALOG_KEY, queryFn: () => getCatalog({}) });
  const claude = useSettings(claudeSettingsDefinition);
  const status = useClaudeStatus();
  const connectionTest = useConnectionTest();
  const setup = useSetup();
  const boxes = useBoxList(host.id);
  const { projects } = useTabProjects(host.id);
  const head = connectionState(
    catalog.data,
    catalog.isError ? messageOf(catalog.error) : null,
    connectionTest.result,
    connectionTest.settings,
  );
  const settings = claude.status === "ready" && claude.values ? claude.values : DEFAULT_CLAUDE_SETTINGS;
  const sb = useSbTiles();
  const [runs, messages] = sb.tiles;
  const rows = overviewRows({
    connections: connectionsPart(projects.length),
    vault: {
      // The setup hint points at the sections of the Agent Vault tab, which the overview does not show.
      line:
        head.tone === "warning"
          ? "Not set up yet. The Agent Vault tab goes through it step by step."
          : `${head.label}. ${head.hint}`,
      tone: head.tone,
      pill: head.pill,
    },
    claude: claudeTile(settings, status.data ?? null, status.data?.now ?? Date.now()),
    boxes: boxesPart(setupView(setup.answer, boxes.answer, false), setup.answer.state, boxes.answer),
    runs: runs!,
    messages: messages!,
  });
  return (
    <View style={{ gap: 16 }}>
      <Intro theme={theme} />
      <View style={{ gap: 8 }}>
        {rows.map((row) => (
          <Tile
            key={row.tab}
            theme={theme}
            lines="paseo"
            icon={row.icon}
            title={row.title}
            line={row.line}
            tone={row.tone}
            pill={row.pill}
            hint={OVERVIEW_TEXTS.opens(row.title)}
            onPress={() => nav.openTab(row.tab)}
          />
        ))}
      </View>
      <SettingsCard>
        <SettingsAction
          label={OVERVIEW_TEXTS.readAgain}
          actionLabel={OVERVIEW_TEXTS.checkAgain}
          onPress={() => {
            void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
            void queryClient.invalidateQueries({ queryKey: CLAUDE_STATUS_KEY });
            void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
            void queryClient.invalidateQueries({ queryKey: BOXES_KEY });
            sb.refresh();
          }}
        />
      </SettingsCard>
    </View>
  );
}
