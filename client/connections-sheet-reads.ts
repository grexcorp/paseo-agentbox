import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import {
  agentSchedulesRpc,
  deleteAgentScheduleRpc,
  instructionsRpc,
  listsRpc,
  type Lists,
} from "../shared/switchboard/rpc";
import { listedServices } from "./connection-state";
import { CONNECTION_TEXTS } from "./connections-texts";
import { SB_AGENT_SCHEDULES_KEY, SB_LISTS_KEY, sbInstructionsKey } from "./keys";
import type { Known } from "./known";
import { known, latest, settled } from "./sb-route-reads";
import { useServices } from "./services";

/*
 * What a project's sheet, whichever screen opened it, reads for its messages, in one place, each one of the
 * plugin's own RPCs as it is: Paseo's lists (which projects Paseo lists and which have a root path, the providers
 * with their models and modes), for its choices while one of its two rows of messages is open, also with the job turned
 * off, and read too by the Connections page while the job is here and by the Agent Vault tab, for their removed
 * projects; and, only while a sheet is open, the agent schedules, the project's
 * instructions, Agent Vault's catalog for Add the Service (client/service-list.ts), and the delete of one agent
 * schedule. Names and fixed words reach the screen; a root path only as whether there is one.
 */

/**
 * Paseo's lists, while `on` (the page: the job is here; the Agent Vault tab: a saved project the app does not hold; the
 * sheet: one of its two rows of messages is open); not read otherwise. `again` reads
 * them again when the caller mounts or `on` comes back (the sheet, each time a row opens), so a project made since is listed and never counts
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
    // Never fresh enough: read anew also where it is switched on again (`on`) in a caller that stays mounted.
    ...(again ? { refetchOnMount: "always" as const, staleTime: 0 } : {}),
  });
  return { lists: known(query), latest: latest(query), settled: settled(query) };
}

/**
 * What an open sheet reads: the agent schedules and the project's instructions (again when the document changes), each
 * while what shows it is open (`on`) and again each time that opens, and the catalog.
 */
export function useSheetReads(projectId: string, revision: string | null, on: { schedules: boolean; told: boolean }) {
  const getSchedules = useRpc(agentSchedulesRpc);
  const getInstructions = useRpc(instructionsRpc);
  const deleteSchedule = useRpc(deleteAgentScheduleRpc);
  const queryClient = useQueryClient();
  const schedules = useQuery({
    queryKey: SB_AGENT_SCHEDULES_KEY,
    queryFn: () => getSchedules({}),
    enabled: on.schedules,
    staleTime: 0,
  });
  const instructions = useQuery({
    queryKey: sbInstructionsKey(projectId, revision),
    queryFn: () => getInstructions({ projectId }),
    enabled: on.told,
    staleTime: 0,
    placeholderData: (previous) => previous,
  });
  const services = listedServices(useServices());
  return {
    schedules: known(schedules),
    /** The schedule list as Remove Its Settings needs it: never an answer from before shown while it is read again. */
    schedulesSettled: settled(schedules),
    instructions: known(instructions),
    services,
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
