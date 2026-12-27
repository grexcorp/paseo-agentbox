import { useQueries, useQueryClient, type QueryClient, type QueryObserverResult } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import type { Resources } from "../shared/resources";
import { resourcesRpc } from "../shared/rpc";
import { inTime, resourcesOf } from "./hosts";
import { resourcesKey } from "./keys";
import { STAYS_UNREAD } from "./read-again";
import { resourcesPace, withAnswer, type HostRead, type ShownHost } from "./resources-view";

/** `before`: what was measured before the app lost the connection, for the bars once it is back. */
type Held = Omit<HostRead, "failed"> & { before: readonly Resources[] };
const NOTHING: Held = { answers: [], none: null, before: [] };

/**
 * The query of one host's numbers, asked with `ask` every two seconds while the screen is `seen` and the app is connected
 * with the host. The numbers of the last minutes are held in it alone (invariant B45).
 */
export function hostQuery(
  queryClient: QueryClient,
  { id, link }: Pick<ShownHost, "id" | "link">,
  seen: boolean,
  ask: () => Promise<Resources | "missing" | "version">,
) {
  const queryKey = resourcesKey(id);
  return {
    queryKey,
    queryFn: async (): Promise<Held> => {
      const { answers, before } = queryClient.getQueryData<Held>(queryKey) ?? NOTHING;
      const measured = answers.length > 0 ? answers : before;
      // Nobody is asked where the app has no connection. The screen says so as of now, so it shows no older numbers.
      if (link !== "on") return { ...NOTHING, before: measured };
      const next = await ask();
      return typeof next === "string"
        ? { ...NOTHING, none: next }
        : { ...NOTHING, answers: withAnswer(measured, next) };
    },
    enabled: seen,
    refetchInterval: ({ state }: { state: { data: Held | undefined } }) => resourcesPace(state.data),
    refetchIntervalInBackground: false,
    // The next read is the retry, and one that failed is said at once.
    retry: false,
    meta: STAYS_UNREAD,
    // Gone with the screen, or with the choice of another host.
    gcTime: 0,
  };
}

/** What `hostQuery` read. */
export const hostRead = ({
  data,
  isError,
  errorUpdateCount,
}: Pick<QueryObserverResult<Held>, "data" | "isError" | "errorUpdateCount">): HostRead => ({
  answers: data?.answers ?? [],
  none: data?.none ?? null,
  // One never answered stands as pending again while it is read once more.
  failed: isError || (data === undefined && errorUpdateCount > 0),
});

/**
 * What each of `hosts` and its running boxes use, for as long as the screen shows it and is `seen`: this host's by the
 * plugin's own call, another's in the app (B50). A window in the background asks for nothing.
 */
export function useResources(hosts: readonly ShownHost[], seen: boolean): readonly HostRead[] {
  const getResources = useRpc(resourcesRpc);
  const queryClient = useQueryClient();
  return useQueries({
    queries: hosts.map((host) =>
      hostQuery(queryClient, host, seen, () => (host.own ? inTime(() => getResources({})) : resourcesOf(host.id))),
    ),
  }).map(hostRead);
}
