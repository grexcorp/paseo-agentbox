import { entryLabel } from "../shared/assignment";
import type { Settings } from "../shared/settings";
import type { Lists } from "../shared/switchboard/rpc";
import { count } from "./count";
import type { Known } from "./known";
import type { RemoveDialog } from "./remove-row";

/*
 * Projects Paseo no longer has: the one rule for which those are, and the Agent Vault tab's row for the ones whose own
 * list of services is still saved, with what its Clean Up asks. Without React.
 */

/**
 * Those of the project IDs `ids` that Paseo no longer has, sorted: neither its project list, as read (`listsRpc`,
 * `latest`), nor the app's projects (Paseo's `useProjects`) hold them. None while that list is not read or its last
 * read failed, so projects the app has not loaded yet, or a list older than a project made since, never make one look
 * removed: its settings would be deleted. The Connections tab's removed projects are told by it too.
 */
export function goneProjects(
  ids: Iterable<string>,
  lists: Known<Lists>,
  projects: readonly { id: string }[],
): string[] {
  if (lists.state !== "read") return [];
  const listed = new Set([...lists.value.projects.map((p) => p.projectId), ...projects.map((p) => p.id)]);
  return [...ids].filter((id) => !listed.has(id)).sort();
}

/** How many of them the dialog names, each by its services on a line; the rest is counted. */
const NAMED = 8;

/** The row and its dialog for the projects `ids` (at least one). */
export function removedProjectsView(
  settings: Settings,
  ids: readonly string[],
): { label: string; hint: string; dialog: RemoveDialog } {
  const one = ids.length === 1;
  // By what they had: a deleted project has no name left, and its ID says nothing to a reader.
  const named = ids.slice(0, NAMED).map((id, index) => {
    const entries = settings.assignments[id] ?? [];
    return `${index + 1}. ${entries.map(entryLabel).join(", ") || "No services"}`;
  });
  const more = ids.length - named.length;
  return {
    label: `${count(ids.length, "deleted project")} still ${one ? "has" : "have"} services`,
    hint: `Nothing uses ${one ? "them" : "their services"} any more`,
    dialog: {
      open: "Clean Up…",
      title: one ? "Clean Up the Deleted Project?" : "Clean Up the Deleted Projects?",
      text: [
        `The services chosen for ${one ? "it" : "them"} are forgotten. A project you add again gets the defaults.`,
      ],
      items: [...named, ...(more > 0 ? [`and ${more} more`] : [])],
      confirm: "Clean Up",
      working: "Cleaning Up…",
    },
  };
}
