import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc } from "../shared/rpc";
import { takeoverStatusRpc, threadsRpc, tokenStatusRpc, type ThreadRow } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { CATALOG_KEY, SB_LISTENER_KEY, SB_PAIR_NOTES_KEY, SB_TAKEOVER_KEY, SB_THREADS_KEY, SB_TOKEN_KEY, tokenKey } from "./keys";
import { listenerPollMs, type MessagesReads } from "./sb-messages-view";
import type { Known } from "./sb-phase";
import { threadsRead } from "./sb-threads-view";
import { known, notesRead, useListenerStatus, usePairNotes } from "./sb-route-reads";
import { useVaultSettings } from "./settings-store";

/*
 * The reads of the Messages tab and the Overview's Messages tile, each through the Switchboard part's RPCs, read again
 * when what it depends on in the document changes, and the Agent Vault document (for a route's projects' services).
 * What one read before stays while it is read again, so nothing jumps; a read that failed and has nothing before it
 * is not readable.
 */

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

/** Every read of the Messages tab and of the Overview's Messages tile, and how to read them all again. */
export function useMessagesReads(values: Settings | null, revision: string | null) {
  const queryClient = useQueryClient();
  const getToken = useRpc(tokenStatusRpc);
  const getThreads = useRpc(threadsRpc);
  const getCatalog = useRpc(catalogRpc);
  const status = useTakeoverStatus(values, revision);
  // The listener follows what the part last applied: read again while what was read differs from what the document
  // asks for, since the part applies a change a moment after it is saved.
  const listener = useListenerStatus(values, (data) => (values === null ? false : listenerPollMs(values, data)));
  // A copy from Switchboard may take its token over: read again after each.
  const token = useQuery({ queryKey: tokenKey(status.data), queryFn: () => getToken({}), placeholderData: (previous) => previous });
  const notes = usePairNotes(values);
  const threads = useQuery({ queryKey: SB_THREADS_KEY, queryFn: () => getThreads({}) });
  const catalog = useQuery({ queryKey: CATALOG_KEY, queryFn: () => getCatalog({}) });
  const services = known(catalog);
  // The Agent Vault document every connected app gets (no request): whether a route's projects have the messages service.
  const vault = useVaultSettings();
  const reads: MessagesReads & { threads: Known<readonly ThreadRow[]> } = {
    status: known(status),
    listener: known(listener),
    token: known(token),
    notes: notesRead(notes),
    services: services.state === "read" ? { state: "read", value: services.value.services.map((s) => s.name) } : services,
    vault: vault.status === "loading" ? { state: "reading" } : vault.status === "ready" && vault.values ? { state: "read", value: vault.values } : { state: "failed" },
    // A read that failed hides the list read before it (`threadsRead`).
    threads: threadsRead(threads),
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
