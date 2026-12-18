import { useProjects, type ProjectRef } from "@getpaseo/plugin/client";
import type { TabProject } from "./boxes-view";

/** Paseo's reference of each project, by the project's ID, for what draws Paseo's own pieces of it (its icon). */
export type ProjectRefs = ReadonlyMap<string, ProjectRef>;

/** The projects as plain data for the view models, and their references beside them. */
export interface TabProjects {
  projects: TabProject[];
  refs: ProjectRefs;
}

/** Projects grouped by one of their values, as `useProjects` with `groupBy` gives them. */
type Grouped = readonly { readonly key: string; readonly items: readonly ProjectRef[] }[];

/**
 * The projects in the order given, each with the folder and the title its groups give (none and its ID without), and
 * each reference by its project's ID. Pure, for the tests.
 */
export function tabProjectsOf(ordered: readonly ProjectRef[], byFolder: Grouped, byName: Grouped): TabProjects {
  const folders = new Map(byFolder.flatMap((group) => group.items.map((ref) => [ref.id, group.key] as const)));
  const names = new Map(byName.flatMap((group) => group.items.map((ref) => [ref.id, group.key] as const)));
  return {
    projects: ordered.map((ref) => ({
      id: ref.id,
      rootPath: folders.get(ref.id) ?? "",
      title: names.get(ref.id) ?? ref.id,
    })),
    refs: new Map(ordered.map((ref) => [ref.id, ref] as const)),
  };
}

/**
 * The projects of this host as the Boxes and Connections tabs list them: ID, folder and title,
 * ordered by title, and Paseo's reference of each. Paseo hands a plugin only project references, so
 * the folder and the title come from its grouping by them.
 */
export function useTabProjects(hostId: string): TabProjects {
  const ordered = useProjects({ hosts: [hostId], orderBy: "displayName" });
  const byFolder = useProjects({ hosts: [hostId], groupBy: (p) => p.rootPath });
  const byName = useProjects({ hosts: [hostId], groupBy: (p) => p.displayName });
  return tabProjectsOf(ordered, byFolder, byName);
}
