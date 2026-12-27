import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc, type CatalogResult } from "../shared/rpc";
import type { Settings } from "../shared/settings";
import { listFor } from "./connection-state";
import { CATALOG_KEY } from "./keys";

/*
 * The service list as the settings tabs read it: one query, one key, one pace. Check Again, which reads it anew from
 * Infisical, is in client/read-again.ts.
 */

/**
 * How long until the service list is asked for again: a few seconds while the plugin still waits for Infisical, whose
 * answer can take longer than the plugin's, and while the list was read with other settings than `saved`, as after a
 * save in another app (`listFor`). So a tab that says Checking does check, and one that shows the list from before soon
 * says what became of the new one. False once that is known.
 */
export function askAgainMs(cat: CatalogResult | undefined, saved: Settings | null = null): number | false {
  if (cat === undefined) return false;
  return cat.waiting || listFor(cat, saved) === undefined ? 3_000 : false;
}

/**
 * The service list as the settings tabs read it, asked for again until Infisical has answered; for a screen that says
 * how the connection is, `saved`, until it was read with the settings saved now.
 */
export function useCatalog(saved: Settings | null = null) {
  const getCatalog = useRpc(catalogRpc);
  return useQuery({
    queryKey: CATALOG_KEY,
    queryFn: () => getCatalog({}),
    refetchInterval: ({ state }) => askAgainMs(state.data, saved),
  });
}
