import { pagedList } from "./paged-list";
import type { PaseoCalls } from "./stop";

/** One agent of Paseo's list, with its placement. */
export type AgentEntry = Awaited<ReturnType<PaseoCalls["agents"]["list"]>>["entries"][number];

/**
 * Every agent of the host that Paseo lists and that isn't archived, from the oldest to the newest; null when the list
 * did not end (`pagedList`). `call` makes each call of Paseo under the caller's time limit, and what it throws is
 * thrown.
 */
export async function openAgents(
  paseo: Pick<PaseoCalls, "agents">,
  includeBackground: boolean,
  call: <T>(ask: () => Promise<T>) => Promise<T>,
): Promise<AgentEntry[] | null> {
  const entries = await pagedList((page) =>
    call(() =>
      paseo.agents.list({
        includeBackground,
        // Paseo 0.18.2 ignores `includeInternal`; asked anyway, in case a later Paseo lists them.
        filter: { includeArchived: false, includeBackground, includeInternal: true },
        sort: [{ key: "created_at", direction: "asc" }],
        page,
      }),
    ),
  );
  return entries && entries.filter((e) => !e.agent.archivedAt);
}
