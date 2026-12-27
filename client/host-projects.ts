import { useQueries } from "@tanstack/react-query";
import { getPaseoClient } from "@getpaseo/plugin/client";
import type { TabProject } from "./boxes-view";
import { hostProjectsKey } from "./keys";

/** How often another host's projects are listed again while the screen names its boxes by them. */
const PROJECTS_MS = 60_000;

/**
 * The projects of the other hosts `ids`, in that order, as Paseo lists them there; none while it does not answer. A plugin
 * gets references of its own host's projects only (`useTabProjects`).
 */
export function useProjectsOf(ids: readonly string[], seen: boolean): readonly (readonly TabProject[])[] {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: hostProjectsKey(id),
      queryFn: async (): Promise<TabProject[]> =>
        (await getPaseoClient(id).projects.list()).projects.map((project) => ({
          id: project.projectId,
          rootPath: project.projectRootPath,
          title: project.projectCustomName ?? project.projectDisplayName,
        })),
      enabled: seen,
      refetchInterval: PROJECTS_MS,
      refetchIntervalInBackground: false,
    })),
  }).map(({ data }) => data ?? []);
}
