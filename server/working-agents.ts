// How many of a project's agents work right now, as Paseo lists them, for the project's sheet (S15).
import type { PaseoCalls } from "./stop";

const PAGE_SIZE = 200;
/** The most pages read; a host with more agents than these hold counts as unknown. */
const MAX_PAGES = 10;

/**
 * The agents of the project `projectId` whose turn runs, those in the background too, since they run in its box as well.
 * Rejects when the list can't be read to its end: a number that leaves some out would read as all of them.
 */
export async function workingAgents(paseo: PaseoCalls, projectId: string): Promise<number> {
  let working = 0;
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { entries, pageInfo } = await paseo.agents.list({
      includeBackground: true,
      filter: { includeArchived: false, includeBackground: true },
      page: cursor === undefined ? { limit: PAGE_SIZE } : { limit: PAGE_SIZE, cursor },
    });
    for (const { agent, project } of entries)
      if (project?.projectKey === projectId && !agent.archivedAt && agent.status === "running") working++;
    if (!pageInfo.hasMore) return working;
    if (!pageInfo.nextCursor) break;
    cursor = pageInfo.nextCursor;
  }
  throw new Error("Paseo's agent list could not be read to its end");
}
