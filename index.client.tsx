import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSurfaceProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { VaultBadge } from "./client/badge";
import { BoxesScreen } from "./client/boxes-screen";
import { ClaudeScreen } from "./client/claude-screen";
import { sayConnected } from "./client/connected";
import { ConnectionsScreen } from "./client/connections-screen";
import { NavProvider, openPushTab, SETTINGS_TABS, type Nav, type TabId } from "./client/nav";
import { Overview } from "./client/overview";
import { Page } from "./client/visuals";
import { VaultPanel } from "./client/panel";
import { SbMessagesScreen } from "./client/sb-messages-screen";
import { SbRunsScreen } from "./client/sb-runs-screen";
import { SbThreadsScreen, THREADS_ICON, THREADS_SCREEN, ThreadsSidebarRow } from "./client/sb-threads-screen";
import { THREADS_TEXTS } from "./client/sb-threads-view";
import { SettingsScreen } from "./client/settings-screen";

const TAB_SCREENS: Record<TabId, (props: PluginSurfaceProps) => React.JSX.Element> = {
  settings: Overview,
  connections: ConnectionsScreen,
  vault: SettingsScreen,
  claude: ClaudeScreen,
  boxes: BoxesScreen,
  runs: SbRunsScreen,
  messages: SbMessagesScreen,
};

export default function contribute(client: PluginClientContext) {
  // Paseo gives settings screens no navigation, so the tabs get the client's.
  const nav: Nav = {
    openTab: (id) => client.openSettings(id),
    openThreads: () => client.openScreen({ screenId: THREADS_SCREEN }),
  };
  const removers = SETTINGS_TABS.map(({ id, title, icon }) => {
    const Screen = TAB_SCREENS[id];
    return client.addSettingsScreen({
      id,
      title,
      icon,
      Component: (props: PluginSurfaceProps) => (
        <NavProvider value={nav}>
          <Page compact={props.layout.compact}>
            <Screen {...props} />
          </Page>
        </NavProvider>
      ),
    });
  });
  removers.push(
    client.addWorkspacePanel({
      id: "services",
      title: "Agent Vault",
      icon: "KeyRound",
      locations: ["workspace", "explorer"],
      Component: (props: PluginWorkspacePanelProps) => (
        <VaultPanel {...props} openSettings={() => client.openSettings("vault")} />
      ),
    }),
  );
  // The threads screen, opened from a row in the sidebar's footer and from the command center.
  removers.push(
    client.addScreen({
      id: THREADS_SCREEN,
      title: THREADS_TEXTS.title,
      Component: (props: PluginScreenProps) => (
        <NavProvider value={nav}>
          <SbThreadsScreen {...props} />
        </NavProvider>
      ),
    }),
    client.addSidebarFooterItem({ id: THREADS_SCREEN, title: THREADS_TEXTS.entry, Component: ThreadsSidebarRow }),
    client.addCommandCenterItem({
      id: THREADS_SCREEN,
      context: "global",
      title: THREADS_TEXTS.entry,
      icon: THREADS_ICON,
      keywords: ["threads", "messages", "switchboard"],
      onSelect: ({ openScreen }) => openScreen({ screenId: THREADS_SCREEN }),
    }),
  );
  // The push about a schedule an agent set up opens the tab `SCHEDULE_PUSH_TAB` (client/nav.tsx); any other push
  // throws there, so Paseo falls back to its own target.
  removers.push(client.onNotificationOpen(openPushTab));
  // Apps older than this API have no row badges.
  if (client.addWorkspaceRowBadgeItem) {
    removers.push(
      client.addWorkspaceRowBadgeItem({
        id: "services",
        title: "Agent Vault services",
        icon: "KeyRound",
        Component: VaultBadge,
      }),
    );
  }
  removers.push(sayConnected(client));
  // A remover may answer with a promise; Paseo gets them all, so a failed removal is not lost.
  return () => Promise.all(removers.map((remove) => remove())).then(() => undefined);
}
