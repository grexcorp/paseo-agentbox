import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc, type CatalogResult } from "../shared/rpc";
import { CATALOG_KEY } from "./keys";

/*
 * The service list as the settings tabs read it: one query, one key, one pace. Check Again, which reads it anew from
 * Infisical, is in client/read-again.ts.
 */

/**
 * How long until the service list is asked for again: a few seconds while the plugin still waits for Infisical, whose
 * answer can take longer than the plugin's. So a tab that says Checking does check, and one that shows the list from
 * before soon says what became of the new one. False once that is known.
 */
export function askAgainMs(cat: CatalogResult | undefined): number | false {
  return cat?.waiting === true ? 3_000 : false;
}

/** The service list as the settings tabs read it, asked for again until Infisical has answered. */
export function useCatalog() {
  const getCatalog = useRpc(catalogRpc);
  return useQuery({
    queryKey: CATALOG_KEY,
    queryFn: () => getCatalog({}),
    refetchInterval: ({ state }) => askAgainMs(state.data),
  });
}
