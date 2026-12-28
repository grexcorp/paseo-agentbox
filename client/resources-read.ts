import { useQueries, useQueryClient, type QueryClient, type QueryObserverResult } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { Resources } from "../shared/resources";
import { resourcesRpc } from "../shared/rpc";
import { ANSWER_MS, inTime, resourcesOf } from "./hosts";
import { resourcesKey } from "./keys";
import { STAYS_UNREAD } from "./read-again";
import { resourcesPace, withAnswer, type AppHost, type HostRead, type ShownHost } from "./resources-view";

/** Since when, in epoch ms, a host was seen being tried, by its ID; null once it says *Not connected* until it is connected. */
export type Tries = ReadonlyMap<string, number | null>;

/**
 * The hosts as the screen takes them. The app tries one it can't reach again and again, each time as `connecting`: here it
 * is so only in the first try seen, for at most `ANSWER_MS`, and then `offline` until it is connected. What failed before
 * the first look is not known: the app gives only the state of now. `tries` is what to hand in as `before` the next time,
 * `left` in how many ms the first of the tries is over; null while there is none.
 */
export function hostsTried(
  known: readonly AppHost[],
  before: Tries,
  now: number,
): { hosts: readonly AppHost[]; tries: Tries; left: number | null } {
  const tries = new Map<string, number | null>();
  let left: number | null = null;
  const hosts = known.map((host): AppHost => {
    if (host.status === "online") return host;
    const since = before.get(host.serverId);
    const began = since === undefined ? now : since;
    // A clock set back would make it longer: then it is over too.
    const over = host.status !== "connecting" || began === null || now < began || now - began >= ANSWER_MS;
    tries.set(host.serverId, over ? null : began);
    if (over) return host.status === "connecting" ? { ...host, status: "offline" } : host;
    left = Math.min(left ?? ANSWER_MS, began + ANSWER_MS - now);
    return host;
  });
  return { hosts, tries, left };
}

/** The tries once the screen is closed: nobody sees then whether one under way fails, so none is taken for the first again. */
export const triesLeft = (tries: Tries): Tries => new Map([...tries.keys()].map((id) => [id, null]));

// The app runs the plugin once for each connected host: one place of the realm for all, as in `client/hosts.ts`.
const PLACE = Symbol.for("paseo-agentbox.tries");
const realm = globalThis as { [PLACE]?: unknown };
/** The tries by what the screen of any host saw last; none when another version of the plugin keeps another form there. */
export function keptTries(): Tries {
  const kept = realm[PLACE];
  const known = ([id, since]: [unknown, unknown]) =>
    typeof id === "string" && (since === null || Number.isFinite(since));
  return kept instanceof Map && [...kept].every(known) ? (kept as Tries) : new Map();
}
export const keepTries = (tries: Tries): void => void (realm[PLACE] = tries);

/**
 * The hosts `known` to the app (`useHosts`), one it can't reach as not connected (`hostsTried`). While the screen is `seen`
 * it is drawn again when the time of a try is up, as the app says nothing then.
 */
export function useHostsTried(known: readonly AppHost[], seen: boolean): readonly AppHost[] {
  const [, setLooked] = useState(0);
  const { hosts, tries, left } = hostsTried(known, keptTries(), Date.now());
  useEffect(() => keepTries(tries));
  useEffect(() => () => keepTries(triesLeft(keptTries())), []);
  // Set anew each time the screen is drawn, for what is left then.
  useEffect(() => {
    if (!seen || left === null) return;
    const end = setTimeout(() => setLooked((n) => n + 1), left);
    return () => clearTimeout(end);
  });
  return hosts;
}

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
