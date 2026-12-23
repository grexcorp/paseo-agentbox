import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc, type CatalogResult } from "../shared/rpc";
import { CATALOG_KEY } from "./keys";

/*
 * The service list as the settings tabs read it: one query, one key, one pace. Check Again, which reads it anew from
 * Infisical, is in client/read-again.ts.
 */

/**
 * How long until the service list is asked for again: a few seconds while Infisical has not answered yet, as its first
 * read can take longer than the plugin waits for it, so a tab that says Checking does check; false once it is there,
 * failed or can't be read.
 */
export function askAgainMs(cat: CatalogResult | undefined): number | false {
  const waiting = cat !== undefined && cat.fetchedAt === null && cat.error === null && cat.configProblems.length === 0;
  return waiting ? 3_000 : false;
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
