import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { PORT_RETRY_MS, takeoverStatusRpc } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { SB_TAKEOVER_KEY } from "./keys";
import { statusPollMs } from "./sb-phase";

/*
 * The one read of where the job is (the takeover's status), for every surface that shows or allows something by it:
 * the Messages tab and the Overview's tiles, Scheduled runs, Threads and Connections, with one key and one pace.
 */

/**
 * Where the job is, read again on every saved change of the document (`revision`: what changed since the copy follows
 * it), and every `PORT_RETRY_MS`, as often as the part tries the port, while the job is here and the part waits
 * (`statusPollMs`).
 */
export function useTakeoverStatus(values: Settings | null, revision: string | null) {
  const status = useRpc(takeoverStatusRpc);
  return useQuery({
    queryKey: [...SB_TAKEOVER_KEY, revision],
    queryFn: () => status({}),
    placeholderData: (previous) => previous,
    refetchInterval: (query) => statusPollMs(values, query.state.data, PORT_RETRY_MS),
  });
}
