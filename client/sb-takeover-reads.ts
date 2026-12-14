import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { takeoverStatusRpc } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { SB_TAKEOVER_KEY } from "./keys";
import { statusPollMs } from "./sb-phase";

/*
 * The one read of where the job is (the takeover's status), for every surface that shows or allows something by it:
 * the Messages tab and the Overview's tiles, Scheduled runs, Threads and Connections, with one key and one pace.
 */

/** How often the takeover's state is read again while the part waits for Switchboard: the part tries every 2 s. */
const WAITING_POLL_MS = 2000;

/**
 * Where the job is, read again on every saved change of the document (`revision`: what changed since the copy follows
 * it), and every 2 s while the job is here and the part waits (`statusPollMs`).
 */
export function useTakeoverStatus(values: Settings | null, revision: string | null) {
  const status = useRpc(takeoverStatusRpc);
  return useQuery({
    queryKey: [...SB_TAKEOVER_KEY, revision],
    queryFn: () => status({}),
    placeholderData: (previous) => previous,
    refetchInterval: (query) => statusPollMs(values, query.state.data, WAITING_POLL_MS),
  });
}
