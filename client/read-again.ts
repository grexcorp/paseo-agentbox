import { useRef, useState } from "react";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc, type CatalogResult } from "../shared/rpc";
import { clock } from "./clock";
import { CATALOG_KEY } from "./keys";
import { SUMMARY_TEXTS } from "./ui-texts";

/*
 * Reading again what a tab shows (Check Again), and saying so: the button says it reads and cannot be pressed until
 * every answer is there, and beside it stands how old the oldest answer shown is. A screen takes all of it from
 * `useReadAgain`, so none reads again without a sign. Also the one way to read the service list anew.
 */

/** What Check Again shows: its label, whether it can be pressed, and when what is shown was read. */
export interface ReadAgainView {
  label: string;
  disabled: boolean;
  /** Null while something shown was never read: its own row says why. */
  hint: string | null;
}

export function readAgainView(reading: boolean, at: number | null, now: number): ReadAgainView {
  return {
    label: reading ? "Checking…" : "Check Again",
    disabled: reading,
    hint: at === null ? null : SUMMARY_TEXTS.updated(clock(at, now)),
  };
}

/** When the oldest answer among the shown queries under `keys` was read; null while one of them never was. */
export function oldestRead(client: QueryClient, keys: readonly QueryKey[]): number | null {
  const at = keys.flatMap((queryKey) =>
    client
      .getQueryCache()
      .findAll({ queryKey, type: "active" })
      .map((query) => query.state.dataUpdatedAt),
  );
  return at.length === 0 || at.includes(0) ? null : Math.min(...at);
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
    const next = await read();
    if (latest()) client.setQueryData(CATALOG_KEY, next);
    return null;
  } catch (error) {
    return latest() ? error : null;
  }
}

/**
 * Reads every shown query under `keys` again and ends once each has answered, also one that failed (its own row says
 * so). The daemon answers the service list of the last minute unless asked anew (`readCatalog`); when that fails, the
 * list is asked for as the tabs do, so the query holds the error.
 */
export async function readAgain(
  client: QueryClient,
  keys: readonly QueryKey[],
  readCatalog: () => Promise<CatalogResult>,
): Promise<void> {
  await Promise.all(
    keys.map(async (queryKey) => {
      if (queryKey === CATALOG_KEY && (await readCatalogAnew(client, readCatalog)) === null) return;
      await client.invalidateQueries({ queryKey });
    }),
  );
}

/** Check Again for a screen that shows the queries under `keys`: what it says, and its press. */
export function useReadAgain(keys: readonly QueryKey[]): ReadAgainView & { press(): void } {
  const client = useQueryClient();
  const getCatalog = useRpc(catalogRpc);
  const [reading, setReading] = useState(false);
  const running = useRef(false);
  const press = () => {
    if (running.current) return;
    running.current = true;
    setReading(true);
    void readAgain(client, keys, () => getCatalog({ refresh: true })).finally(() => {
      running.current = false;
      setReading(false);
    });
  };
  return { ...readAgainView(reading, oldestRead(client, keys), Date.now()), press };
}
