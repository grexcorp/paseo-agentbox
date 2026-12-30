import { createContext, useContext, useSyncExternalStore } from "react";
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { cappedArray, cappedRecord } from "../shared/capped";
import { QUEUE_PUSH_KIND } from "../shared/queue-rpc";
import { SCHEDULE_PUSH_KIND } from "../shared/switchboard/rpc";
import { collapsedSchema } from "./collapsed";
import { signInPutAwaySchema } from "./sign-in-away";

/** The Connections page's ID and Lucide icon: a screen of Paseo's main window, not a settings tab. */
export const CONNECTIONS_SCREEN = "connections";
export const CONNECTIONS_ICON = "Network";

/** The Resources screen's ID and Lucide icon: a screen of Paseo's main window, opened from the Overview and the Boxes tab. */
export const RESOURCES_SCREEN = "resources";
export const RESOURCES_ICON = "Gauge";

/** The Box mode screen's ID and Lucide icon: a screen of Paseo's main window, opened from the Boxes tab. */
export const BOX_MODE_SCREEN = "box-mode";
export const BOX_MODE_ICON = "ShieldCheck";

/**
 * The ID of the plugin's one settings page. It holds all the tabs (`client/settings-tabs.tsx`): Paseo draws a bar of its
 * own as soon as a plugin has two such pages, one that is cut off where it does not fit. It was the first tab's before,
 * so a link to it still opens.
 */
export const SETTINGS_PAGE = "settings";

/**
 * The plugin's settings tabs, in their order; the first opens when the plugin's settings open. `connections` is a page
 * of its own (`isPage`): it has no tab, and `openTab("connections")` opens the page, so a line that leads there says
 * and does the same as one that leads to a tab. `find`: the words Paseo's search finds it by besides its title
 * (`client/search.ts`).
 */
export const SETTINGS_TABS = [
  { id: "settings", title: "Overview", icon: "LayoutDashboard", find: ["status", "settings", "setup"] },
  { id: "boxes", title: "Boxes", icon: "Boxes", find: ["box", "container", "image", "setup"] },
  {
    id: "connections",
    title: "Connections",
    icon: CONNECTIONS_ICON,
    find: ["projects", "services", "accounts", "map"],
  },
  { id: "vault", title: "Agent Vault", icon: "KeyRound", find: ["vault", "services", "infisical", "secrets"] },
  { id: "claude", title: "Claude accounts", icon: "Users", find: ["account", "limits", "usage"] },
  { id: "queue", title: "Queue", icon: "ListOrdered", find: ["tasks"] },
  { id: "runs", title: "Scheduled runs", icon: "CalendarClock", find: ["schedule", "schedules", "cron"] },
  { id: "messages", title: "Messages", icon: "MessagesSquare", find: ["message", "routes", "switchboard"] },
] as const;
export type TabId = (typeof SETTINGS_TABS)[number]["id"];

/** Whether an entry of `SETTINGS_TABS` is a page of its own, which gets no tab. */
export const isPage = (id: TabId): id is "connections" => id === "connections";

/** A tab of the settings page: every entry but a page of its own. */
export type SettingsTab = Exclude<TabId, "connections">;
export const settingsTabs: readonly SettingsTab[] = SETTINGS_TABS.flatMap(({ id }) => (isPage(id) ? [] : [id]));

/** What a host's settings page shows: its tab and, where the app has several hosts, whether the host is open. */
export interface ChosenTab {
  get(): SettingsTab;
  choose(id: SettingsTab): void;
  /** Whether the host is open: folded to begin with, and open while its page is the only one (`alone`). */
  isOpen(): boolean;
  setOpen(open: boolean): void;
  /** A way from elsewhere to a tab: chooses it, opens the host and asks a page to show the place (`takeAsked`). */
  lead(id: SettingsTab): void;
  /** Whether a way led here that no page has shown yet; it counts as shown then. */
  takeAsked(): boolean;
  /**
   * A page of the app's only host stands. Such a host is open, and stays so when a second one comes, for which Paseo
   * draws the page anew; once the page was left for longer than that takes, it is as folded as every other. The answer
   * says that the page is gone.
   */
  alone(): () => void;
  subscribe(changed: () => void): () => void;
}

/** How long Paseo may take to draw the settings page anew when a second host comes. */
export const DRAWN_ANEW_MS = 1_000;

/**
 * What the settings page shows: the first tab to begin with, and the host folded, kept for as long as the app keeps the
 * plugin. Paseo runs the plugin once for each host, and each run makes one, so no host changes the tab of another.
 */
export function chosenTab(): ChosenTab {
  let chosen = settingsTabs[0]!;
  let open = false;
  let asked = false;
  // Pages of the only host that stand, and whether the host is open for them alone, not by the user.
  let pagesAlone = 0;
  let lent = false;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const choose = (id: SettingsTab) => {
    chosen = id;
    changed();
  };
  return {
    get: () => chosen,
    choose,
    isOpen: () => open,
    setOpen: (now) => {
      open = now;
      lent = false;
      changed();
    },
    lead: (id) => {
      open = true;
      asked = true;
      choose(id);
    },
    takeAsked: () => {
      const was = asked;
      asked = false;
      return was;
    },
    alone: () => {
      pagesAlone += 1;
      open = lent = true;
      return () => {
        pagesAlone -= 1;
        setTimeout(() => {
          if (pagesAlone > 0 || !lent) return;
          open = lent = false;
        }, DRAWN_ANEW_MS);
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The tab `chosen` holds, drawn anew when it is another. */
export const useChosenTab = (chosen: ChosenTab): SettingsTab =>
  useSyncExternalStore(chosen.subscribe, chosen.get, chosen.get);

/** Whether the host is open (`isOpen`), drawn anew when it changes. */
export const useHostOpen = (chosen: ChosenTab): boolean =>
  useSyncExternalStore(chosen.subscribe, chosen.isOpen, chosen.isOpen);

/**
 * The navigation every surface of the plugin gets: a tab by the settings page with that tab chosen and this host open, a
 * page by its screens.
 */
export const navOf = (
  client: { openSettings(id: string): void; openScreen(input: { screenId: string }): void },
  chosen: ChosenTab,
): Omit<Nav, "openThreads" | "openResources" | "openBoxMode" | "openFiles" | "openSnapshots"> => ({
  openTab: (id) => {
    if (isPage(id)) return client.openScreen({ screenId: CONNECTIONS_SCREEN });
    chosen.lead(id);
    client.openSettings(SETTINGS_PAGE);
  },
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
  openSettings(id: TabId): void;
}): void {
  const tab = PUSH_TABS.get(event.data?.kind);
  if (tab === undefined) throw new Error("not a push that opens a tab");
  openSettings(tab);
}

/**
 * Where a settings tab or a screen of the plugin can send the owner. Paseo gives settings screens no navigation of their
 * own, so `openTab` is the client's `openSettings` (`navOf`), and `openThreads`, `openResources`, `openBoxMode`, `openFiles` and `openSnapshots` its `openScreen`,
 * set at registration (`index.client.tsx`).
 */
export interface Nav {
  openTab(id: TabId): void;
  openThreads(): void;
  openResources(): void;
  /** The screen that leads through box mode's setup. */
  openBoxMode(): void;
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
 * This device's own settings: whether the welcome was hidden, the sections of the Boxes tab folded away and the hosts
 * whose *Threads* stands in the sidebar. Never on the host. The document is kept as stored, every value as it is, also those this version does not know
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

/** Most hosts this device remembers for *Threads*; the oldest goes first. */
export const MAX_THREADS_HOSTS = 100;

/** Each value of the device settings this version reads, with its default. */
const DEVICE_FIELDS = {
  introDone: z.boolean().catch(false).default(false),
  collapsedGroups: collapsedSchema,
  signInPutAway: signInPutAwaySchema,
  /** The hosts whose sidebar showed *Threads* last (`ThreadsSidebarRow`), so the row stands there before they answer. */
  threadsHosts: cappedArray(z.string().max(128), MAX_THREADS_HOSTS).catch([]).default([]),
};
export type DeviceKey = keyof typeof DEVICE_FIELDS;
export type DeviceValue<K extends DeviceKey> = z.output<(typeof DEVICE_FIELDS)[K]>;

/** The hosts whose sidebar shows *Threads* (`threadsHosts`), with `host` among them or not. */
export function threadsHostsWith(hosts: readonly string[], host: string, there: boolean): string[] {
  const others = hosts.filter((id) => id !== host);
  return there ? [...others, host].slice(-MAX_THREADS_HOSTS) : others;
}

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
