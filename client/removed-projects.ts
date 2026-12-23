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

/** The row and its dialog for the projects `ids` (at least one). The dialog names all that goes, however many there are. */
export function removedProjectsView(
  settings: Settings,
  ids: readonly string[],
): { label: string; hint: string; dialog: RemoveDialog } {
  const one = ids.length === 1;
  // By what they had, those with the same together: a deleted project has no name left, and its ID says nothing.
  const lists = ids.map((id) => [...(settings.assignments[id] ?? [])].sort().map(entryLabel).join(", "));
  const alike = new Map<string, number>();
  for (const list of lists) alike.set(list, (alike.get(list) ?? 0) + 1);
  const serving = !alike.has("");
  const label = count(ids.length, "deleted project");
  return {
    label: serving
      ? `${label} still ${one ? "has" : "have"} services`
      : `${label} ${one ? "is" : "are"} still saved here`,
    hint: serving
      ? `Nothing uses ${one ? "them" : "their services"} any more`
      : `Nothing uses what was chosen for ${one ? "it" : "them"} any more`,
    dialog: {
      open: "Clean Up…",
      title: one ? "Clean Up the Deleted Project?" : "Clean Up the Deleted Projects?",
      text: [
        `The services chosen for ${one ? "it" : "them"} are forgotten. A project you add again gets the defaults.`,
      ],
      items: [...alike].map(([list, projects]) => `${count(projects, "project")}: ${list || "no services"}`),
      confirm: "Clean Up",
      working: "Cleaning Up…",
    },
  };
}
