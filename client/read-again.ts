import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { notifyManager, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc, type BoxesResult, type CatalogResult } from "../shared/rpc";
import { boxListRead } from "./box-state";
import { clock } from "./clock";
import { BOXES_KEY, CATALOG_KEY } from "./keys";
import type { HeadAction } from "./list";
import { SUMMARY_TEXTS } from "./ui-texts";

/*
 * Reading again what a tab shows (Check Again), and saying so: the button says it reads and cannot be pressed until
 * every answer is there, and beside it stands how old the oldest answer shown is. A screen takes all of it from
 * `useReadAgain`, so none reads again without a sign. Also how the service list is read anew; how a tab reads it by
 * itself is in client/service-list.ts.
 */

/** Its label while it can be pressed; the one place it stands (`test/honest-actions.tree.test.ts`). */
const LABEL = "Check Again";

/** What Check Again shows: its label, whether it can be pressed, and when what is shown was read. */
export interface ReadAgainView {
  label: string;
  disabled: boolean;
  /** Null while something shown was never read and nothing has failed: then it is still being read. */
  hint: string | null;
  /** What the hint is made of: when the oldest answer shown was read, and whether it says that something could not be. */
  at: number | null;
  failed: boolean;
}

/** `at`: when the oldest answer shown was read (`oldestRead`); `failed`: something shown could not be read (`readFailed`). */
export function readAgainView(reading: boolean, at: number | null, failed: boolean, now: number): ReadAgainView {
  const said = [
    ...(at === null ? [] : [SUMMARY_TEXTS.updated(clock(at, now))]),
    ...(failed && !reading ? [SUMMARY_TEXTS.notAllRead] : []),
  ];
  return {
    label: reading ? SUMMARY_TEXTS.checking : LABEL,
    disabled: reading,
    // One thought stands without its full stop, two sentences each with it (L27).
    hint: said.length === 0 ? null : said.length === 1 ? said[0]! : `${said.join(". ")}.`,
    at,
    failed: failed && !reading,
  };
}

/**
 * Check Again as what stands at the right end of a section's head (`Section` in client/list.tsx): how old what the
 * section shows is, in its place that it is being read, and one press that reads it again.
 */
export function readAgainHead({
  disabled,
  hint,
  press,
}: Pick<ReadAgainView, "disabled" | "hint"> & { press(): void }): HeadAction {
  const reading = disabled || hint === null;
  const said = reading ? SUMMARY_TEXTS.checking : hint;
  return { label: LABEL, said, icon: "RotateCw", busy: reading, onPress: press };
}

/**
 * The `meta` of a query that was never answered and whose screen goes on saying that it can't be read while it is read once
 * more; any other says then that it is read, as its screen does.
 */
export const STAYS_UNREAD = { staysUnread: true } as const;

/**
 * The state of each shown query under `keys`, with the service list's answer for the one that holds it. `readAt`: when
 * what it shows was read, 0 while it never was; the service list and the box list can be older than the plugin's answer.
 */
function shownReads(client: QueryClient, keys: readonly QueryKey[]) {
  return keys.flatMap((queryKey) =>
    client
      .getQueryCache()
      .findAll({ queryKey, type: "active" })
      .map(({ state, meta }) => ({
        failed:
          state.status === "error" ||
          (meta?.staysUnread === true && state.dataUpdatedAt === 0 && state.errorUpdateCount > 0),
        readAt: readAt(queryKey, state.data, state.dataUpdatedAt),
        catalog: queryKey === CATALOG_KEY ? (state.data as CatalogResult | undefined) : undefined,
      })),
  );
}

function readAt(queryKey: QueryKey, data: unknown, answeredAt: number): number {
  if (data === undefined) return answeredAt;
  if (queryKey === CATALOG_KEY) return catalogRead(data as CatalogResult, answeredAt);
  return queryKey === BOXES_KEY ? boxListRead(data as BoxesResult, answeredAt) : answeredAt;
}

/** When the oldest answer among the shown queries under `keys` was read; null while one of them never was. */
export function oldestRead(client: QueryClient, keys: readonly QueryKey[]): number | null {
  const at = shownReads(client, keys).map((read) => read.readAt);
  return at.length === 0 || at.includes(0) ? null : Math.min(...at);
}

/**
 * Whether the last read of something shown failed: the query's, or Infisical's behind the plugin's answer. What it read
 * before stays shown, so nothing jumps, and only this says that it is not as things are now. `kept`: when the service
 * list was read that the last Check Again could not read anew (`readAgain`), null for none; while that one is shown, it
 * failed too.
 */
export function readFailed(client: QueryClient, keys: readonly QueryKey[], kept: number | null = null): boolean {
  return (
    shownReads(client, keys).some(({ failed, catalog }) => failed || (catalog?.error ?? null) !== null) ||
    (kept !== null && kept === oldestRead(client, [CATALOG_KEY]))
  );
}

/**
 * When the service list of the plugin's answer was read from Infisical; the plugin hands out the list it keeps, so its
 * answer (`answeredAt`) can be much newer. 0 while Infisical never gave one; a connection not set up has none to read,
 * so there the answer itself is what is shown.
 */
function catalogRead(cat: CatalogResult, answeredAt: number): number {
  if (cat.fetchedAt !== null) return Date.parse(cat.fetchedAt);
  return cat.configProblems.length > 0 ? answeredAt : 0;
}

/**
 * Calls `changed` after every change of a query, also of one whose new answer is the same as before, which draws no
 * screen anew by itself. Answers what ends it.
 */
export function onReads(client: QueryClient, changed: () => void): () => void {
  return client.getQueryCache().subscribe(notifyManager.batchCalls(changed));
}

/**
 * Shows under `queryKey` what `read` answers, a press that has the plugin read something anew, unless it no longer
 * counts by then (`counts`). A read of the tab's own that began before is ended: its answer could only be the older one.
 * With one that began meanwhile, answered or not, nobody can tell here which of the two answers is newer: the plugin
 * hands out at once what it has, and an answer can be overtaken on its way. So neither is taken, and the plugin is asked
 * once more as the tab does by itself; what it says then is newer than both. Throws what `read` or that question threw.
 */
export async function showAnew<T>(
  client: QueryClient,
  queryKey: QueryKey,
  read: () => Promise<T>,
  counts: () => boolean = () => true,
): Promise<void> {
  const queries = client.getQueryCache();
  let meanwhile = false;
  const end = queries.subscribe((event) => {
    if (event.type === "updated" && event.action.type === "fetch" && event.query === queries.find({ queryKey }))
      meanwhile = true;
  });
  const answer = await read().finally(end);
  if (!counts()) return;
  // Also one that began meanwhile: a tab without an answer so far would join it instead of asking once more.
  await client.cancelQueries({ queryKey, exact: true });
  if (!counts()) return;
  if (meanwhile) return client.refetchQueries({ queryKey, exact: true }, { throwOnError: true });
  client.setQueryData(queryKey, answer);
}

/** The number of the latest read of the service list anew, per client; only that one is shown. */
const latestCatalog = new WeakMap<QueryClient, number>();

/**
 * Reads the service list anew with `read` and shows it in every tab. Only the latest such read counts: one that ends
 * later than a newer one, such as one still reading with the settings before a save, is dropped. Answers the error to
 * say, or null.
 */
export async function readCatalogAnew(client: QueryClient, read: () => Promise<CatalogResult>): Promise<unknown> {
  const mine = (latestCatalog.get(client) ?? 0) + 1;
  latestCatalog.set(client, mine);
  const latest = () => latestCatalog.get(client) === mine;
  try {
    await showAnew(client, CATALOG_KEY, read, latest);
    return null;
  } catch (error) {
    return latest() ? error : null;
  }
}

/**
 * Reads every shown query under `keys` again and ends once each has answered, also one that failed (`readFailed`). The
 * daemon answers the service list of the last minute unless asked anew (`readCatalog`); when that fails, the list is
 * asked for as the tabs do, so the query holds the error. The daemon may well answer that, with the list from before:
 * then this answers when that one was read, as it is not what the press asked for; else null.
 */
export async function readAgain(
  client: QueryClient,
  keys: readonly QueryKey[],
  readCatalog: () => Promise<CatalogResult>,
): Promise<number | null> {
  let kept: number | null = null;
  const before = oldestRead(client, [CATALOG_KEY]);
  await Promise.all(
    keys.map(async (queryKey) => {
      if (queryKey === CATALOG_KEY && (await readCatalogAnew(client, readCatalog)) === null) return;
      await client.invalidateQueries({ queryKey });
      // Another list than before: the daemon read it, though its answer to the press was lost.
      if (queryKey === CATALOG_KEY && oldestRead(client, [CATALOG_KEY]) === before) kept = before;
    }),
  );
  return kept;
}

/**
 * Check Again for a screen that shows the queries under `keys`: what it says, and its press. `lacking`: an answer that was
 * read says itself that something it should tell could not be read.
 */
export function useReadAgain(keys: readonly QueryKey[], lacking = false): ReadAgainView & { press(): void } {
  const client = useQueryClient();
  const getCatalog = useRpc(catalogRpc);
  const reads = useCallback((changed: () => void) => onReads(client, changed), [client]);
  const at = useSyncExternalStore(reads, () => oldestRead(client, keys));
  const [reading, setReading] = useState(false);
  /** When the list was read that the last press could not read anew (`readAgain`). */
  const [kept, setKept] = useState<number | null>(null);
  const failed = useSyncExternalStore(reads, () => readFailed(client, keys, kept));
  const running = useRef(false);
  const press = () => {
    if (running.current) return;
    running.current = true;
    setReading(true);
    void readAgain(client, keys, () => getCatalog({ refresh: true }))
      .then(setKept)
      .finally(() => {
        running.current = false;
        setReading(false);
      });
  };
  return { ...readAgainView(reading, at, failed || lacking, Date.now()), press };
}
