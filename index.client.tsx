import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
  PluginSurfaceProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { VaultBadge } from "./client/badge";
import { BoxFilesPanel } from "./client/box-files-panel";
import { BoxFilesScreen } from "./client/box-files-screen";
import { FILES_PANEL, FILES_SCREEN, FILES_TEXTS } from "./client/box-files-view";
import { SnapshotsScreen } from "./client/snapshots-screen";
import { SNAPSHOTS_SCREEN, SNAPSHOTS_TEXTS } from "./client/snapshots-view";
import { BoxModeScreen } from "./client/box-mode-screen";
import { BOX_MODE_TEXTS } from "./client/box-mode-texts";
import { BoxesScreen } from "./client/boxes-screen";
import { ClaudeScreen } from "./client/claude-screen";
import { sayConnected } from "./client/connected";
import { ConnectionsPage, ConnectionsSidebarRow } from "./client/connections-page";
import { speakForHost } from "./client/hosts";
import {
  BOX_MODE_SCREEN,
  chosenTab,
  CONNECTIONS_SCREEN,
  NavProvider,
  navOf,
  openPushTab,
  RESOURCES_SCREEN,
  SETTINGS_PAGE,
  tabTitle,
  type Nav,
} from "./client/nav";
import { Overview } from "./client/overview";
import { VaultPanel } from "./client/panel";
import { QueueScreen } from "./client/queue-screen";
import { ResourcesScreen } from "./client/resources-screen";
import { RESOURCES_TEXTS } from "./client/resources-texts";
import { SbMessagesScreen } from "./client/sb-messages-screen";
import { SbRunsScreen } from "./client/sb-runs-screen";
import { THREADS_SCREEN } from "./client/sb-threads-place";
import { SbThreadsScreen, ThreadsSidebarRow } from "./client/sb-threads-screen";
import { THREADS_TEXTS } from "./client/sb-threads-view";
import { addToSearch, threadsInSearch } from "./client/search";
import { SettingsScreen } from "./client/settings-screen";
import { SettingsTabs, type TabScreens } from "./client/settings-tabs";

const TAB_SCREENS: TabScreens = {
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
  const chosen = chosenTab();
  const nav: Nav = {
    ...navOf(client, chosen),
    openThreads: () => client.openScreen({ screenId: THREADS_SCREEN }),
    openResources: () => client.openScreen({ screenId: RESOURCES_SCREEN }),
    openBoxMode: () => client.openScreen({ screenId: BOX_MODE_SCREEN }),
    openFiles: (box) => client.openScreen({ screenId: FILES_SCREEN, params: { box } }),
    openSnapshots: (box) => client.openScreen({ screenId: SNAPSHOTS_SCREEN, params: { box } }),
  };
  const removers = [
    client.addSettingsScreen({
      id: SETTINGS_PAGE,
      title: "Settings",
      icon: "Settings",
      Component: (props: PluginSurfaceProps) => (
        <SettingsTabs {...props} chosen={chosen} screens={TAB_SCREENS} nav={nav} />
      ),
    }),
  ];
  removers.push(
    client.addWorkspacePanel({
      id: "services",
      title: "Agent Vault",
      icon: "KeyRound",
      locations: ["workspace", "explorer"],
      Component: (props: PluginWorkspacePanelProps) => (
        <VaultPanel {...props} openSettings={() => nav.openTab("vault")} />
      ),
    }),
  );
  // What Paseo's search finds: every tab, the Connections page and the screens Resources and Box mode; Threads as it comes and goes.
  removers.push(...addToSearch(client, chosen));
  const threads = threadsInSearch(client);
  // The threads screen, opened from a row in the sidebar's footer and from the search.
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
    client.addSidebarFooterItem({
      id: THREADS_SCREEN,
      title: THREADS_TEXTS.entry,
      Component: (props: PluginSidebarItemProps) => <ThreadsSidebarRow {...props} onThere={threads.set} />,
    }),
    threads.stop,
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
  // The same as a tab beside Paseo's Files and Changes: the files in the box of the workspace's project.
  removers.push(
    client.addWorkspacePanel({
      id: FILES_PANEL,
      title: FILES_TEXTS.panel,
      icon: "FolderUp",
      locations: ["explorer", "workspace"],
      Component: (props: PluginWorkspacePanelProps) => (
        <NavProvider value={nav}>
          <BoxFilesPanel {...props} />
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
  // The Connections page: from the sidebar's footer, the search and every line that leads to Connections.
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
  );
  // The Resources screen, opened from a row of the Boxes tab and from the search.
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
  );
  // The Box mode screen, opened from the Boxes tab, the Queue tab and the search.
  removers.push(
    client.addScreen({
      id: BOX_MODE_SCREEN,
      title: BOX_MODE_TEXTS.title,
      Component: (props: PluginScreenProps) => (
        <NavProvider value={nav}>
          <BoxModeScreen {...props} />
        </NavProvider>
      ),
    }),
  );
  // The pushes that open a tab (`PUSH_TABS` in client/nav.tsx); any other push throws there, so Paseo falls back to its
  // own target.
  removers.push(
    client.onNotificationOpen((push) => openPushTab({ event: push.event, openSettings: navOf(push, chosen).openTab })),
  );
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
