import { createContext, useContext } from "react";
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { collapsedSchema } from "./collapsed";
import { viewChoiceSchema } from "./connections-choice";

/** The plugin's settings tabs, in their order; the first opens when the plugin's settings open. */
export const SETTINGS_TABS = [
  { id: "settings", title: "Overview", icon: "LayoutDashboard" },
  { id: "connections", title: "Connections", icon: "Network" },
  { id: "vault", title: "Agent Vault", icon: "KeyRound" },
  { id: "claude", title: "Claude accounts", icon: "Users" },
  { id: "boxes", title: "Boxes", icon: "Boxes" },
] as const;
export type TabId = (typeof SETTINGS_TABS)[number]["id"];

/**
 * Where a settings tab can send the owner. Paseo gives settings screens no navigation of their
 * own, so `openTab` is the client's `openSettings`, set at registration (`index.client.tsx`).
 */
export interface Nav {
  openTab(id: TabId): void;
}

const NavContext = createContext<Nav | null>(null);

export const NavProvider = NavContext.Provider;

/** The navigation of the tab this is drawn in. */
export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (nav === null) throw new Error("useNav outside a settings tab");
  return nav;
}

/**
 * This device's own settings for the page: whether the welcome was hidden, the sections of the
 * Boxes tab folded away, and whether the Connections tab shows the list or the map. Never on the host.
 */
export const deviceSettings = defineSettings({
  id: "device",
  scope: "device",
  version: 1,
  schema: z.object({
    introDone: z.boolean().catch(false).default(false),
    collapsedGroups: collapsedSchema,
    connectionsView: viewChoiceSchema,
  }),
});
export type DeviceSettings = z.output<typeof deviceSettings.schema>;
