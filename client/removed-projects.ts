import { entryLabel } from "../shared/assignment";
import type { Settings } from "../shared/settings";
import { count } from "./count";
import type { RemoveDialog } from "./remove-row";

/*
 * The Agent Vault tab's row for projects Paseo no longer has but whose own list of services is still saved: one row for
 * all of them, and what its Clean Up asks. Without React.
 */

/** How many of them the dialog names, each on a line; the rest is counted. */
const NAMED = 8;

/** The projects with a list of their own that are not among `known`, Paseo's projects; none while Paseo lists none. */
export function removedProjects(settings: Settings, known: ReadonlySet<string>): string[] {
  return known.size === 0 ? [] : Object.keys(settings.assignments).filter((id) => !known.has(id));
}

/** The row and its dialog for the projects `ids` (at least one). */
export function removedProjectsView(
  settings: Settings,
  ids: readonly string[],
): { label: string; hint: string; dialog: RemoveDialog } {
  const one = ids.length === 1;
  const named = ids.slice(0, NAMED).map((id) => {
    const entries = settings.assignments[id] ?? [];
    return `${id}: ${entries.map(entryLabel).join(", ") || "no services"}`;
  });
  const more = ids.length - named.length;
  return {
    label: `${count(ids.length, "removed project")} ${one ? "is" : "are"} still saved here`,
    hint: `With the services chosen for ${one ? "it" : "them"}. Nothing uses ${one ? "it" : "them"} any more.`,
    dialog: {
      open: "Clean Up…",
      title: one ? "Clean Up the Removed Project?" : "Clean Up the Removed Projects?",
      text: [
        `The services chosen for ${one ? "it" : "them"} are forgotten. A project you add again gets the defaults.`,
      ],
      items: [...named, ...(more > 0 ? [`and ${more} more`] : [])],
      confirm: "Clean Up",
    },
  };
}
