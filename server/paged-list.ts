/** How many entries one page of Paseo's lists holds: the most Paseo gives. */
const PAGE = 200;
/** The most pages read; a longer list counts as unknown. */
const PAGES = 50;

/** One page of a list of Paseo's, as `agents.list` and `workspaces.list` answer. */
interface Page<Entry> {
  entries: readonly Entry[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

/**
 * A list of Paseo's read page by page to its end, or to the first page of which `enough` says so; null when it did not
 * end within `PAGES`, or said that there is more without saying where. What `ask` throws is thrown.
 *
 * `ask` names the order itself, one that nothing changes while the list is read: Paseo's own goes by the last activity,
 * so an entry where something happens between two pages would move to one read already and be missing.
 */
export async function pagedList<Entry>(
  ask: (page: { limit: number; cursor?: string }) => Promise<Page<Entry>>,
  enough: (page: readonly Entry[]) => boolean = () => false,
): Promise<Entry[] | null> {
  const all: Entry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const { entries, pageInfo } = await ask(cursor ? { limit: PAGE, cursor } : { limit: PAGE });
    all.push(...entries);
    if (!pageInfo.hasMore || enough(entries)) return all;
    if (!pageInfo.nextCursor) return null;
    cursor = pageInfo.nextCursor;
  }
  return null;
}
