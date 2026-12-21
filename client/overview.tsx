import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { catalogRpc } from "../shared/rpc";
import { claudeSettingsDefinition, DEFAULT_CLAUDE_SETTINGS } from "../shared/claude-settings";
import { schedulesRpc } from "../shared/switchboard/rpc";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { claudeTiles, type OverviewTileView } from "./claude-view";
import { useClaudeStatus } from "./claude-screen";
import { CATALOG_KEY, CLAUDE_STATUS_KEY, SB_SCHEDULES_KEY } from "./keys";
import { useMessagesReads } from "./sb-messages-reads";
import { known } from "./sb-route-reads";
import { loaded } from "./known";
import { messagesTile, runsTile, unreadTiles, type SbTile } from "./sb-messages-view";
import { SETTINGS_TABS, useNav, type TabId } from "./nav";
import { useDeviceSetting } from "./settings-store";
import { connectionState } from "./connection-state";
import { useConnectionTest } from "./connection-test";
import { Prose, Tile } from "./visuals";
import { messageOf } from "../shared/one-line";

type TileId = OverviewTileView["id"] | SbTile["id"];

const ICONS: Record<TileId, string> = {
  vault: "KeyRound",
  claude: "Users",
  switching: "ArrowLeftRight",
  runs: "CalendarClock",
  messages: "MessagesSquare",
};

const TARGETS: Record<TileId, TabId> = {
  vault: "vault",
  claude: "claude",
  switching: "claude",
  runs: "runs",
  messages: "messages",
};

/** The welcome, once per device until hidden. */
function Intro({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const intro = useDeviceSetting("introDone");
  if (!intro.ready || intro.value) return null;
  return (
    <SettingsCard>
      <Prose
        title="Welcome"
        lines={[
          "This plugin gives your agents what they need to work without seeing any secret: sessions for the services of Agent Vault, and the Claude account each agent uses.",
          "The tiles below show how each part is doing. Press one to open where it is set.",
        ]}
        theme={theme}
      />
      <SettingsAction label="Shown once on this device" actionLabel="Got It" onPress={() => intro.change(() => true)} />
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

/** The overview tab: the welcome, then one tile per part, each a pill and one short line; and Check Again. */
export function Overview({ theme }: PluginSurfaceProps) {
  const nav = useNav();
  const queryClient = useQueryClient();
  const getCatalog = useRpc(catalogRpc);
  const catalog = useQuery({ queryKey: CATALOG_KEY, queryFn: () => getCatalog({}) });
  const claude = useSettings(claudeSettingsDefinition);
  const status = useClaudeStatus();
  const connectionTest = useConnectionTest();
  const head = connectionState(catalog.data, catalog.isError ? messageOf(catalog.error) : null, connectionTest.result);
  const vault: OverviewTileView = {
    id: "vault",
    title: "Sessions for agents",
    // The setup hint points at the sections of the Agent Vault tab, which the overview does not show.
    line:
      head.tone === "warning"
        ? "Not set up yet. The Agent Vault tab goes through it step by step."
        : `${head.label}. ${head.hint}`,
    tone: head.tone,
    pill: head.pill,
  };
  const settings = claude.status === "ready" && claude.values ? claude.values : DEFAULT_CLAUDE_SETTINGS;
  const sb = useSbTiles();
  const tiles: (OverviewTileView | SbTile)[] = [
    vault,
    ...claudeTiles(settings, status.data ?? null, status.data?.now ?? Date.now()),
    ...sb.tiles,
  ];
  return (
    <>
      <Intro theme={theme} />
      <SettingsSection title="Overview">
        <View style={{ gap: 8 }}>
          {tiles.map((tile) => (
            <Tile
              key={tile.id}
              theme={theme}
              lines="paseo"
              icon={ICONS[tile.id]}
              title={tile.title}
              line={tile.line}
              tone={tile.tone}
              pill={tile.pill}
              hint={`Opens the ${SETTINGS_TABS.find((tab) => tab.id === TARGETS[tile.id])!.title} tab`}
              onPress={() => nav.openTab(TARGETS[tile.id])}
            />
          ))}
        </View>
        <SettingsCard>
          <SettingsAction
            label="Read the state again"
            actionLabel="Check Again"
            onPress={() => {
              void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
              void queryClient.invalidateQueries({ queryKey: CLAUDE_STATUS_KEY });
              sb.refresh();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
