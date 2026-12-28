import type { PaseoCalls } from "./stop";

/** One agent of Paseo's list, with its placement. */
export type AgentEntry = Awaited<ReturnType<PaseoCalls["agents"]["list"]>>["entries"][number];

/** How many agents one page of Paseo's list holds: the most Paseo gives. */
export const AGENTS_A_PAGE = 200;
/** The most pages read; a host with more agents than this counts as unknown. */
export const AGENT_PAGES = 50;

/**
 * Every agent of the host that Paseo lists and that isn't archived, all pages of the list; null when it did not end within
 * `AGENT_PAGES`, or said that there is more without saying where. `call` makes each call of Paseo under the caller's time
 * limit, and what it throws is thrown.
 *
 * The list is asked for from the oldest to the newest: Paseo's own order goes by the last activity, so an agent that does
 * something between two pages would move to one read already and be missing.
 */
export async function openAgents(
  paseo: Pick<PaseoCalls, "agents">,
  includeBackground: boolean,
  call: <T>(ask: () => Promise<T>) => Promise<T>,
): Promise<AgentEntry[] | null> {
  const entries: AgentEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < AGENT_PAGES; page++) {
    const result = await call(() =>
      paseo.agents.list({
        includeBackground,
        // Paseo 0.18.2 ignores `includeInternal`; asked anyway, in case a later Paseo lists them.
        filter: { includeArchived: false, includeBackground, includeInternal: true },
        sort: [{ key: "created_at", direction: "asc" }],
        page: cursor ? { limit: AGENTS_A_PAGE, cursor } : { limit: AGENTS_A_PAGE },
      }),
    );
    entries.push(...result.entries.filter((e) => !e.agent.archivedAt));
    if (!result.pageInfo.hasMore) return entries;
    if (!result.pageInfo.nextCursor) return null;
    cursor = result.pageInfo.nextCursor;
  }
  return null;
}
