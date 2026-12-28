import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSurfaceProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { VaultBadge } from "./client/badge";
import { BoxFilesScreen } from "./client/box-files-screen";
import { FILES_SCREEN, FILES_TEXTS } from "./client/box-files-view";
import { SnapshotsScreen } from "./client/snapshots-screen";
import { SNAPSHOTS_SCREEN, SNAPSHOTS_TEXTS } from "./client/snapshots-view";
import { BoxesScreen } from "./client/boxes-screen";
import { ClaudeScreen } from "./client/claude-screen";
import { sayConnected } from "./client/connected";
import { ConnectionsPage, ConnectionsSidebarRow } from "./client/connections-page";
import { speakForHost } from "./client/hosts";
import {
  CONNECTIONS_ICON,
  CONNECTIONS_SCREEN,
  isPage,
  NavProvider,
  navOf,
  openPushTab,
  RESOURCES_ICON,
  RESOURCES_SCREEN,
  SETTINGS_TABS,
  tabTitle,
  type Nav,
  type TabId,
} from "./client/nav";
import { Overview } from "./client/overview";
import { Page } from "./client/visuals";
import { VaultPanel } from "./client/panel";
import { QueueScreen } from "./client/queue-screen";
import { ResourcesScreen } from "./client/resources-screen";
import { RESOURCES_TEXTS } from "./client/resources-texts";
import { SbMessagesScreen } from "./client/sb-messages-screen";
import { SbRunsScreen } from "./client/sb-runs-screen";
import { SbThreadsScreen, THREADS_ICON, THREADS_SCREEN, ThreadsSidebarRow } from "./client/sb-threads-screen";
import { THREADS_TEXTS } from "./client/sb-threads-view";
import { SettingsScreen } from "./client/settings-screen";

const TAB_SCREENS: Record<Exclude<TabId, "connections">, (props: PluginSurfaceProps) => React.JSX.Element> = {
  settings: Overview,
  vault: SettingsScreen,
  claude: ClaudeScreen,
  boxes: BoxesScreen,
  queue: QueueScreen,
  runs: SbRunsScreen,
  messages: SbMessagesScreen,
};

export default function contribute(client: PluginClientContext) {
  // Paseo gives settings screens no navigation, so the tabs get the client's.
  const nav: Nav = {
    ...navOf(client),
    openThreads: () => client.openScreen({ screenId: THREADS_SCREEN }),
    openResources: () => client.openScreen({ screenId: RESOURCES_SCREEN }),
    openFiles: (box) => client.openScreen({ screenId: FILES_SCREEN, params: { box } }),
    openSnapshots: (box) => client.openScreen({ screenId: SNAPSHOTS_SCREEN, params: { box } }),
  };
  const removers = SETTINGS_TABS.flatMap(({ id, title, icon }) => {
    if (isPage(id)) return [];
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
  // The files of one box, opened from its row in the Boxes tab.
  removers.push(
    client.addScreen({
      id: FILES_SCREEN,
      title: ({ box = "" }) => FILES_TEXTS.title(box),
      Component: (props: PluginScreenProps) => (
        <NavProvider value={nav}>
          <BoxFilesScreen {...props} />
        </NavProvider>
      ),
    }),
  );
  // The snapshots of one box, opened from its row in the Boxes tab.
  removers.push(
    client.addScreen({
      id: SNAPSHOTS_SCREEN,
      title: ({ box = "" }) => SNAPSHOTS_TEXTS.title(box),
      Component: (props: PluginScreenProps) => (
        <NavProvider value={nav}>
          <SnapshotsScreen {...props} />
        </NavProvider>
      ),
    }),
  );
  // The Connections page: from the sidebar's footer, the command center and every line that leads to Connections.
  removers.push(
    client.addScreen({
      id: CONNECTIONS_SCREEN,
      title: tabTitle("connections"),
      Component: (props: PluginScreenProps) => (
        <NavProvider value={nav}>
          <ConnectionsPage {...props} />
        </NavProvider>
      ),
    }),
    client.addSidebarFooterItem({
      id: CONNECTIONS_SCREEN,
      title: tabTitle("connections"),
      Component: ConnectionsSidebarRow,
    }),
    client.addCommandCenterItem({
      id: CONNECTIONS_SCREEN,
      context: "global",
      title: tabTitle("connections"),
      icon: CONNECTIONS_ICON,
      keywords: ["connections", "projects", "services", "accounts", "map"],
      onSelect: ({ openScreen }) => openScreen({ screenId: CONNECTIONS_SCREEN }),
    }),
  );
  // The Resources screen, opened from a row of the Boxes tab and from the command center.
  removers.push(
    client.addScreen({
      id: RESOURCES_SCREEN,
      title: RESOURCES_TEXTS.title,
      Component: (props: PluginScreenProps) => (
        <NavProvider value={nav}>
          <ResourcesScreen {...props} />
        </NavProvider>
      ),
    }),
    client.addCommandCenterItem({
      id: RESOURCES_SCREEN,
      context: "global",
      title: RESOURCES_TEXTS.title,
      icon: RESOURCES_ICON,
      keywords: ["resources", "memory", "processor", "usage", "monitor", "boxes"],
      onSelect: ({ openScreen }) => openScreen({ screenId: RESOURCES_SCREEN }),
    }),
  );
  // The pushes that open a tab (`PUSH_TABS` in client/nav.tsx); any other push throws there, so Paseo falls back to its
  // own target.
  removers.push(client.onNotificationOpen(openPushTab));
  // Apps older than this API have no row badges.
  if (client.addWorkspaceRowBadgeItem) {
    removers.push(
      client.addWorkspaceRowBadgeItem({
        id: "services",
        title: "Blocked from Agent Vault",
        icon: "KeyRound",
        Component: VaultBadge,
      }),
    );
  }
  removers.push(
    sayConnected(client),
    speakForHost(client, () => nav.openTab("boxes")),
  );
  // A remover may answer with a promise; Paseo gets them all, so a failed removal is not lost.
  return () => Promise.all(removers.map((remove) => remove())).then(() => undefined);
}
