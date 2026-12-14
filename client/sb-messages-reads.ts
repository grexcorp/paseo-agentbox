import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc } from "../shared/rpc";
import { listenerStatusRpc, pairNotesRpc, takeoverStatusRpc, threadsRpc, tokenStatusRpc, type ThreadRow } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { CATALOG_KEY, SB_LISTENER_KEY, SB_PAIR_NOTES_KEY, SB_TAKEOVER_KEY, SB_THREADS_KEY, SB_TOKEN_KEY, tokenKey } from "./keys";
import { listenerPollMs, type MessagesReads } from "./sb-messages-view";
import type { Known } from "./sb-phase";

/*
 * The reads of the Messages tab and the Overview's Messages tile, each through the Switchboard part's RPCs, read again
 * when what it depends on in the document changes. What one read before stays while it is read again, so nothing
 * jumps; a read that failed and has nothing before it is not readable.
 */

/** A query as the view models take it: read (also while it is read again), not readable, or still being read. */
export function known<T>(query: UseQueryResult<T>): Known<T> {
  if (query.data !== undefined) return { state: "read", value: query.data };
  return query.isError ? { state: "failed" } : { state: "reading" };
}

/** How often the takeover's state is read again while the part waits for Switchboard: the part tries every 2 s. */
const WAITING_POLL_MS = 2000;

/**
 * Where the job is, read again on every saved change of the document (`revision`: what changed since the copy follows
 * it), and every 2 s while the part waits for Switchboard to stop.
 */
export function useTakeoverStatus(values: Settings | null, revision: string | null) {
  const status = useRpc(takeoverStatusRpc);
  return useQuery({
    queryKey: [...SB_TAKEOVER_KEY, revision],
    queryFn: () => status({}),
    placeholderData: (previous) => previous,
    refetchInterval: (query) => (values?.activeIn === "agent-vault" && query.state.data?.state !== "active" ? WAITING_POLL_MS : false),
  });
}

/** Every read of the Messages tab (and, with `threads`, of the Overview's tile), and how to read them all again. */
export function useMessagesReads(values: Settings | null, revision: string | null, { threads: withThreads }: { threads: boolean }) {
  const queryClient = useQueryClient();
  const getListener = useRpc(listenerStatusRpc);
  const getToken = useRpc(tokenStatusRpc);
  const getNotes = useRpc(pairNotesRpc);
  const getThreads = useRpc(threadsRpc);
  const getCatalog = useRpc(catalogRpc);
  const status = useTakeoverStatus(values, revision);
  // The listener follows what the part last applied: read again when a setting it applies changes, and while what was
  // read differs from what the document asks for, since the part applies a change a moment after it is saved.
  const applied = values === null ? null : [values.activeIn, values.stage2Enabled, values.listenAddress, values.listenPort];
  const listener = useQuery({
    queryKey: [...SB_LISTENER_KEY, applied],
    queryFn: () => getListener({}),
    placeholderData: (previous) => previous,
    refetchInterval: (query) => (values === null ? false : listenerPollMs(values, query.state.data)),
  });
  // A copy from Switchboard may take its token over: read again after each.
  const token = useQuery({ queryKey: tokenKey(status.data), queryFn: () => getToken({}), placeholderData: (previous) => previous });
  const notes = useQuery({
    queryKey: [...SB_PAIR_NOTES_KEY, values === null ? null : JSON.stringify(values.pairs)],
    queryFn: () => getNotes({}),
    placeholderData: (previous) => previous,
  });
  const threads = useQuery({ queryKey: SB_THREADS_KEY, queryFn: () => getThreads({}), enabled: withThreads });
  const catalog = useQuery({ queryKey: CATALOG_KEY, queryFn: () => getCatalog({}) });
  const services = known(catalog);
  const reads: MessagesReads & { threads: Known<readonly ThreadRow[]> } = {
    status: known(status),
    listener: known(listener),
    token: known(token),
    notes: (() => {
      const read = known(notes);
      return read.state === "read" ? { state: "read", value: read.value.rules } : read;
    })(),
    services: services.state === "read" ? { state: "read", value: services.value.services.map((s) => s.name) } : services,
    threads: (() => {
      const read = known(threads);
      return read.state === "read" ? { state: "read", value: read.value.threads } : read;
    })(),
  };
  return {
    reads,
    /** The status alone, after a write that moves the job. */
    refreshStatus: () => void queryClient.invalidateQueries({ queryKey: SB_TAKEOVER_KEY }),
    /** The token's status alone, after a token was stored (every key of it). */
    refreshToken: () => void queryClient.invalidateQueries({ queryKey: SB_TOKEN_KEY }),
    /** Every read above again (Check Again), the catalog of the messages service included. */
    refresh: () => {
      for (const key of [SB_TAKEOVER_KEY, SB_LISTENER_KEY, SB_TOKEN_KEY, SB_PAIR_NOTES_KEY, SB_THREADS_KEY, CATALOG_KEY]) void queryClient.invalidateQueries({ queryKey: key });
    },
  };
}
