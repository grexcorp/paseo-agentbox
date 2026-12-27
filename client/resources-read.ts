import { useQueries, useQueryClient } from "@tanstack/react-query";
import { getPaseoClient, useRpc } from "@getpaseo/plugin/client";
import type { Resources } from "../shared/resources";
import { resourcesRpc } from "../shared/rpc";
import type { TabProject } from "./boxes-view";
import { resourcesOf } from "./hosts";
import { hostProjectsKey, resourcesKey } from "./keys";
import { resourcesPace, withAnswer, type HostRead, type ShownHost } from "./resources-view";

type Held = Omit<HostRead, "failed">;

/**
 * What each of `hosts` and its running boxes use, asked for as long as the screen shows it and is `seen`, with the answers
 * of the last minutes, which nobody else keeps (invariant B45): this host's by the plugin's own call, another's in the app
 * (B50). A window in the background asks for nothing, and nobody asks a host the app is not connected with.
 */
export function useResources(hosts: readonly ShownHost[], seen: boolean): readonly HostRead[] {
  const getResources = useRpc(resourcesRpc);
  const queryClient = useQueryClient();
  const reads = useQueries({
    queries: hosts.map(({ id, own, link }) => {
      const queryKey = resourcesKey(id);
      return {
        queryKey,
        queryFn: async (): Promise<Held> => {
          const answers = queryClient.getQueryData<Held>(queryKey)?.answers ?? [];
          // Nobody is asked where the app has no connection; that is what the screen then says, as of now.
          if (link !== "on") return { answers, none: null };
          const next: Resources | "missing" | "version" = own ? await getResources({}) : await resourcesOf(id);
          return typeof next === "string"
            ? { answers: [], none: next }
            : { answers: withAnswer(answers, next), none: null };
        },
        enabled: seen,
        refetchInterval: ({ state }: { state: { data: Held | undefined } }) => resourcesPace(state.data),
        refetchIntervalInBackground: false,
        // Gone with the screen, or with the choice of another host.
        gcTime: 0,
      };
    }),
  });
  return reads.map(({ data, isError }) => ({
    answers: data?.answers ?? [],
    none: data?.none ?? null,
    failed: isError,
  }));
}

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
