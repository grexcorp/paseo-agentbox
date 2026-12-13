import { useProjects } from "@getpaseo/plugin/client";
import type { TabProject } from "./boxes-view";

/**
 * The projects of this host as the Boxes and Connections tabs list them: ID, folder and title,
 * ordered by title. Paseo hands a plugin only project references, so the folder and the title
 * come from its grouping by them.
 */
export function useTabProjects(hostId: string): TabProject[] {
  const refs = useProjects({ hosts: [hostId], orderBy: "displayName" });
  const byFolder = useProjects({ hosts: [hostId], groupBy: (p) => p.rootPath });
  const byName = useProjects({ hosts: [hostId], groupBy: (p) => p.displayName });
  const folders = new Map(byFolder.flatMap((group) => group.items.map((ref) => [ref.id, group.key] as const)));
  const names = new Map(byName.flatMap((group) => group.items.map((ref) => [ref.id, group.key] as const)));
  return refs.map((ref) => ({ id: ref.id, rootPath: folders.get(ref.id) ?? "", title: names.get(ref.id) ?? ref.id }));
}
