import { createContext, useContext } from "react";
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { cappedRecord } from "../shared/capped";
import { QUEUE_PUSH_KIND } from "../shared/queue-rpc";
import { SCHEDULE_PUSH_KIND } from "../shared/switchboard/rpc";
import { collapsedSchema } from "./collapsed";

/** The Connections page's ID and Lucide icon: a screen of Paseo's main window, not a settings tab. */
export const CONNECTIONS_SCREEN = "connections";
export const CONNECTIONS_ICON = "Network";

/** The Resources screen's ID and Lucide icon: a screen of Paseo's main window, opened from the Boxes tab. */
export const RESOURCES_SCREEN = "resources";
export const RESOURCES_ICON = "Gauge";

/**
 * The plugin's settings tabs, in their order; the first opens when the plugin's settings open. `connections` is a page
 * of its own (`isPage`): it has no tab, and `openTab("connections")` opens the page, so a line that leads there says
 * and does the same as one that leads to a tab.
 */
export const SETTINGS_TABS = [
  { id: "settings", title: "Overview", icon: "LayoutDashboard" },
  { id: "connections", title: "Connections", icon: CONNECTIONS_ICON },
  { id: "vault", title: "Agent Vault", icon: "KeyRound" },
  { id: "claude", title: "Claude accounts", icon: "Users" },
  { id: "boxes", title: "Boxes", icon: "Boxes" },
  { id: "queue", title: "Queue", icon: "ListOrdered" },
  { id: "runs", title: "Scheduled runs", icon: "CalendarClock" },
  { id: "messages", title: "Messages", icon: "MessagesSquare" },
] as const;
export type TabId = (typeof SETTINGS_TABS)[number]["id"];

/** Whether an entry of `SETTINGS_TABS` is a page of its own, which gets no tab. */
export const isPage = (id: TabId): id is "connections" => id === "connections";

/** The navigation every surface of the plugin gets: a tab by the client's settings, a page by its screens. */
export const navOf = (client: {
  openSettings(id: string): void;
  openScreen(input: { screenId: string }): void;
}): Omit<Nav, "openThreads" | "openResources" | "openFiles" | "openSnapshots"> => ({
  openTab: (id) => (isPage(id) ? client.openScreen({ screenId: CONNECTIONS_SCREEN }) : client.openSettings(id)),
});

/** A tab's title, as its tab says it: the one name each screen, line and hint uses for it. */
export const tabTitle = (id: TabId): string => SETTINGS_TABS.find((tab) => tab.id === id)!.title;

/** The tab the push about a schedule an agent set up opens: the Messages tab, the home of messages and schedules set by agents. */
export const SCHEDULE_PUSH_TAB: TabId = "messages";

/** The tab a push opens, by the `kind` in its data. */
const PUSH_TABS: ReadonlyMap<unknown, TabId> = new Map([
  [SCHEDULE_PUSH_KIND, SCHEDULE_PUSH_TAB],
  [QUEUE_PUSH_KIND, "queue"],
]);

/**
 * The client's handler of a tapped push (`client.onNotificationOpen`, as Switchboard's): the push about a schedule an
 * agent set up and one of the queue of tasks that has no chat to open lead to their tab, which no declarative target
 * can. Any other push (a report run's, one of the queue with a chat) throws here, so Paseo falls back to its own target
 * (the run's agent).
 */
export function openPushTab({
  event,
  openSettings,
}: {
  event: { data: Readonly<Record<string, unknown>> | undefined };
  openSettings(id: string): void;
}): void {
  const tab = PUSH_TABS.get(event.data?.kind);
  if (tab === undefined) throw new Error("not a push that opens a tab");
  openSettings(tab);
}

/**
 * Where a settings tab or a screen of the plugin can send the owner. Paseo gives settings screens no navigation of their
 * own, so `openTab` is the client's `openSettings`, and `openThreads`, `openResources`, `openFiles` and `openSnapshots` its `openScreen`,
 * set at registration (`index.client.tsx`).
 */
export interface Nav {
  openTab(id: TabId): void;
  openThreads(): void;
  openResources(): void;
  /** The Files screen of the box of this name. */
  openFiles(box: string): void;
  /** Opens the screen of the snapshots of the box `box`. */
  openSnapshots(box: string): void;
}

const NavContext = createContext<Nav | null>(null);

export const NavProvider = NavContext.Provider;

/** The navigation of the tab this is drawn in. */
export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (nav === null) throw new Error("useNav outside a settings tab");
  return nav;
}

/** Most values the device settings hold, of this version and others; a document with more cannot be read. */
export const MAX_DEVICE_KEYS = 64;

/**
 * This device's own settings for the page: whether the welcome was hidden and the sections of the
 * Boxes tab folded away. Never on the
 * host. The document is kept as stored, every value as it is, also those this version does not know
 * (another version of the plugin may have written them): each value is read on its own, as its
 * default when it does not fit (`deviceValue`), and written on its own, leaving the rest as stored
 * (`withDeviceValue`, through `useDeviceSetting` in `client/settings-store.ts`).
 */
export const deviceSettings = defineSettings({
  id: "device",
  scope: "device",
  version: 1,
  schema: cappedRecord(z.string(), z.unknown(), MAX_DEVICE_KEYS),
});
export type DeviceDocument = z.output<typeof deviceSettings.schema>;

/** Each value of the device settings this version reads, with its default. */
const DEVICE_FIELDS = {
  introDone: z.boolean().catch(false).default(false),
  collapsedGroups: collapsedSchema,
};
export type DeviceKey = keyof typeof DEVICE_FIELDS;
export type DeviceValue<K extends DeviceKey> = z.output<(typeof DEVICE_FIELDS)[K]>;

/** One value of the stored document, as this version reads it: its default when it is missing or does not fit. */
export function deviceValue<K extends DeviceKey>(stored: DeviceDocument, key: K): DeviceValue<K> {
  return DEVICE_FIELDS[key].parse(stored[key]) as DeviceValue<K>;
}

/** The stored document with one value set, everything else as stored. */
export function withDeviceValue<K extends DeviceKey>(
  stored: DeviceDocument,
  key: K,
  value: DeviceValue<K>,
): DeviceDocument {
  return { ...stored, [key]: value };
}

/**
 * What a change of a device setting does by the state of the document: written now when it is
 * ready, held while it loads (written once it is), not saved when it cannot be read.
 */
export function deviceWriteStep(status: "loading" | "ready" | "error" | "invalid"): "write" | "hold" | "unsaved" {
  return status === "ready" ? "write" : status === "loading" ? "hold" : "unsaved";
}

/** The changes held while the document loads, as one: each applied after the one before, so none is lost. */
export function heldChange<V>(held: ((current: V) => V) | null, change: (current: V) => V): (current: V) => V {
  return held === null ? change : (current) => change(held(current));
}

export const DEVICE_TEXTS = {
  /** Once per page, when a change of this device's settings could not be saved. */
  unsaved: "This change holds on this page only: this device's settings can't be saved right now.",
} as const;
