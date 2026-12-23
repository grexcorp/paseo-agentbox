import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc } from "../shared/rpc";
import {
  agentSchedulesRpc,
  deleteAgentScheduleRpc,
  instructionsRpc,
  listsRpc,
  type Lists,
} from "../shared/switchboard/rpc";
import { listedServices } from "./connection-state";
import { CONNECTION_TEXTS } from "./connections-texts";
import { CATALOG_KEY, SB_AGENT_SCHEDULES_KEY, SB_LISTS_KEY, sbInstructionsKey } from "./keys";
import type { Known } from "./known";
import { known, latest, settled } from "./sb-route-reads";

/*
 * The Connections tab's reads beyond the list's (client/sb-route-reads.ts and the box list), in one place, each one of
 * the plugin's own RPCs as it is: Paseo's lists (which projects Paseo lists and which have a root path, the providers
 * with their models and modes), read while the job is here so the tab knows its removed projects and the sheet its
 * choices, and by the Agent Vault tab for its own; and, only while a sheet is open, the agent schedules, the project's
 * instructions, Agent Vault's catalog for Add the Service, and the delete of one agent schedule. Names and fixed words
 * reach the screen; a root path only as whether there is one.
 */

/**
 * Paseo's lists, while `on` (the job here, or a saved project the app does not hold); not read otherwise. `again` reads
 * them again when the caller mounts (the sheet, each time it opens), so a project made since is listed and never counts
 * as removed. `lists` for the choices; `latest` for what is gone (none after a read that failed); `settled` for what
 * deletes a removed project's settings.
 */
export function useSbLists(
  on: boolean,
  again = false,
): { lists: Known<Lists>; latest: Known<Lists>; settled: Known<Lists> } {
  const getLists = useRpc(listsRpc);
  const query = useQuery({
    queryKey: SB_LISTS_KEY,
    queryFn: () => getLists({}),
    enabled: on,
    ...(again ? { refetchOnMount: "always" as const } : {}),
  });
  return { lists: known(query), latest: latest(query), settled: settled(query) };
}

/** What an open sheet reads: the agent schedules, the project's instructions (again when the document changes) and the catalog. */
export function useSheetReads(projectId: string, revision: string | null) {
  const getSchedules = useRpc(agentSchedulesRpc);
  const getInstructions = useRpc(instructionsRpc);
  const getCatalog = useRpc(catalogRpc);
  const deleteSchedule = useRpc(deleteAgentScheduleRpc);
  const queryClient = useQueryClient();
  const schedules = useQuery({ queryKey: SB_AGENT_SCHEDULES_KEY, queryFn: () => getSchedules({}) });
  const instructions = useQuery({
    queryKey: sbInstructionsKey(projectId, revision),
    queryFn: () => getInstructions({ projectId }),
    placeholderData: (previous) => previous,
  });
  const catalog = useQuery({ queryKey: CATALOG_KEY, queryFn: () => getCatalog({}) });
  return {
    schedules: known(schedules),
    /** The schedule list as Remove Its Settings needs it: never an answer from before shown while it is read again. */
    schedulesSettled: settled(schedules),
    instructions: known(instructions),
    services: listedServices(known(catalog)),
    /**
     * Deletes one agent schedule through the plugin's server, which deletes only an agent schedule Paseo lists; answers
     * null once it did, else the server's one sentence why not, and reads the list again either way.
     */
    remove: async (id: string): Promise<string | null> => {
      try {
        await deleteSchedule({ id });
        return null;
      } catch (error) {
        return error instanceof Error && error.message !== "" ? error.message : CONNECTION_TEXTS.sheet.notDeleted;
      } finally {
        void queryClient.invalidateQueries({ queryKey: SB_AGENT_SCHEDULES_KEY });
      }
    },
  };
}
