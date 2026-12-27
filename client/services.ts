import type { CatalogResult } from "../shared/rpc";
import { loaded, type Known } from "./known";
import { known } from "./sb-route-reads";
import { listNow, useCatalog } from "./service-list";
import { useVaultSettings } from "./settings-store";

/** The service list for a screen that shows or offers services: never one read with other settings than those saved now. */
export function useServices(): Known<CatalogResult> {
  const vault = loaded(useVaultSettings());
  const saved = vault.state === "read" ? vault.value : null;
  return listNow(known(useCatalog(saved)), saved);
}
