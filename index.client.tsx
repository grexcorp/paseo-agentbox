import type { PluginClientContext, PluginSurfaceProps, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { VaultBadge } from "./client/badge";
import { BoxesScreen } from "./client/boxes-screen";
import { ClaudeScreen } from "./client/claude-screen";
import { ConnectionsScreen } from "./client/connections-screen";
import { NavProvider, openPushTab, SETTINGS_TABS, type Nav, type TabId } from "./client/nav";
import { Overview } from "./client/overview";
import { Page } from "./client/visuals";
import { VaultPanel } from "./client/panel";
import { SbMessagesScreen } from "./client/sb-messages-screen";
import { SbRunsScreen } from "./client/sb-runs-screen";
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
  const nav: Nav = { openTab: (id) => client.openSettings(id) };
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
  // The push about a schedule an agent set up opens the tab `SCHEDULE_PUSH_TAB` (client/nav.tsx); any other push
  // throws there, so Paseo falls back to its own target.
  removers.push(client.onNotificationOpen(openPushTab));
  // Apps older than this API have no row badges.
  if (client.addWorkspaceRowBadgeItem) {
    removers.push(
      client.addWorkspaceRowBadgeItem({ id: "services", title: "Agent Vault services", icon: "KeyRound", Component: VaultBadge }),
    );
  }
  return () => {
    for (const remove of removers) remove();
  };
}
