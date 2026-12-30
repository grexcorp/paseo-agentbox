import type { PluginClientContext } from "@getpaseo/plugin/client";
import { threadsThereRpc } from "../shared/switchboard/rpc";
import { navOf, RESOURCES_ICON, RESOURCES_SCREEN, SETTINGS_TABS, type ChosenTab } from "./nav";
import { RESOURCES_TEXTS } from "./resources-texts";
import { THREADS_ICON, THREADS_SCREEN } from "./sb-threads-place";
import { THREADS_TEXTS } from "./sb-threads-view";

/*
 * What Paseo's search (its command center) finds of the plugin (B302): every tab, the Connections page and the screens,
 * each by its title, by words of its own and by the plugin's name, which finds them all.
 */

/** The word that finds every entry of the plugin. */
export const PLUGIN_WORD = "agentbox";

type Client = Pick<PluginClientContext, "addCommandCenterItem" | "rpc">;
/** What ends an entry; Paseo's may answer with a promise. */
type Remove = ReturnType<Client["addCommandCenterItem"]>;

/** Adds the entries that always stand, the tabs in their order; answers what removes each. */
export function addToSearch(client: Pick<Client, "addCommandCenterItem">, chosen: ChosenTab): Remove[] {
  const tabs = SETTINGS_TABS.map(({ id, title, icon, find }) =>
    client.addCommandCenterItem({
      id,
      context: "global",
      title,
      icon,
      keywords: [PLUGIN_WORD, ...find],
      onSelect: (context) => navOf(context, chosen).openTab(id),
    }),
  );
  const resources = client.addCommandCenterItem({
    id: RESOURCES_SCREEN,
    context: "global",
    title: RESOURCES_TEXTS.title,
    icon: RESOURCES_ICON,
    keywords: [PLUGIN_WORD, "memory", "processor", "usage", "monitor", "boxes"],
    onSelect: ({ openScreen }) => openScreen({ screenId: RESOURCES_SCREEN }),
  });
  return [...tabs, resources];
}

/** The entry *Threads*, which comes and goes. */
export interface ThreadsEntry {
  /** Whether there is something to see there now (`threadsThereRpc`), as the sidebar's row was answered. */
  set(there: boolean): void;
  stop: Remove;
}

/**
 * The entry *Threads*: there while messages are on or a thread of the last days is left (B304). It asks once itself, as
 * the sidebar's row, which tells it from then on, is not drawn where the user has hidden it. Until something is known
 * there is none, and a read that fails changes nothing.
 */
export function threadsInSearch(client: Client): ThreadsEntry {
  let remove: Remove | null = null;
  let told = false;
  let stopped = false;
  const show = (there: boolean): ReturnType<Remove> => {
    if (stopped || there === (remove !== null)) return undefined;
    if (!there) {
      const gone = remove!;
      remove = null;
      return gone();
    }
    remove = client.addCommandCenterItem({
      id: THREADS_SCREEN,
      context: "global",
      title: THREADS_TEXTS.entry,
      icon: THREADS_ICON,
      keywords: [PLUGIN_WORD, "messages", "switchboard"],
      onSelect: ({ openScreen }) => openScreen({ screenId: THREADS_SCREEN }),
    });
    return undefined;
  };
  const set = (there: boolean): void => void Promise.resolve(show(there)).catch(() => undefined);
  void client.rpc(threadsThereRpc, {}).then(
    // What the row was told meanwhile is newer.
    ({ there }) => (told ? undefined : set(there)),
    () => undefined,
  );
  return {
    set: (there) => {
      told = true;
      set(there);
    },
    stop: () => {
      const gone = show(false);
      stopped = true;
      return gone;
    },
  };
}
