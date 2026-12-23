import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { catalogRpc } from "../shared/rpc";
import { threadsRpc, tokenStatusRpc, type ThreadRow } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { listedServices } from "./connection-state";
import { CATALOG_KEY, SB_LISTENER_KEY, SB_PAIR_NOTES_KEY, SB_JOB_KEY, SB_THREADS_KEY, SB_TOKEN_KEY } from "./keys";
import { listenerPollMs, type MessagesReads } from "./sb-messages-view";
import { loaded, type Known } from "./known";
import { threadsRead } from "./sb-threads-view";
import { known, notesRead, useListenerStatus, usePairNotes } from "./sb-route-reads";
import { useJobStatus } from "./sb-job-reads";
import { useVaultSettings } from "./settings-store";

/*
 * The reads of the Messages tab and the Overview's Messages tile, each through the Switchboard part's RPCs, read again
 * when what it depends on in the document changes, and the Agent Vault document (for a route's projects' services).
 * What one read before stays while it is read again, so nothing jumps; a read that failed and has nothing before it
 * is not readable.
 */

/** Every query below, by its key: what Check Again reads again, the catalog of the messages service included. */
export const MESSAGES_KEYS = [
  SB_JOB_KEY,
  SB_LISTENER_KEY,
  SB_TOKEN_KEY,
  SB_PAIR_NOTES_KEY,
  SB_THREADS_KEY,
  CATALOG_KEY,
];

/** Every read of the Messages tab and of the Overview's Messages tile (`MESSAGES_KEYS`). */
export function useMessagesReads(document: Known<Settings>, revision: string | null) {
  const queryClient = useQueryClient();
  const getToken = useRpc(tokenStatusRpc);
  const getThreads = useRpc(threadsRpc);
  const getCatalog = useRpc(catalogRpc);
  const status = useJobStatus(document, revision);
  // The listener follows what the part last applied: read again while what was read differs from what the document
  // asks for (`listenerFit`), since the part applies a change a moment after it is saved.
  const listener = useListenerStatus(document, status, (data, answers) =>
    document.state === "read" ? listenerPollMs(document.value, status, data, answers) : false,
  );
  const token = useQuery({ queryKey: SB_TOKEN_KEY, queryFn: () => getToken({}) });
  const notes = usePairNotes(document);
  const threads = useQuery({ queryKey: SB_THREADS_KEY, queryFn: () => getThreads({}) });
  const catalog = useQuery({ queryKey: CATALOG_KEY, queryFn: () => getCatalog({}) });
  const services = listedServices(known(catalog));
  // The Agent Vault document every connected app gets (no request): whether a route's projects have the messages service.
  const vault = useVaultSettings();
  const reads: MessagesReads & { threads: Known<readonly ThreadRow[]> } = {
    status,
    listener: known(listener),
    token: known(token),
    notes: notesRead(notes),
    services: services.state === "read" ? { state: "read", value: services.value.map((s) => s.name) } : services,
    vault: loaded(vault),
    // A read that failed hides the list read before it (`threadsRead`).
    threads: threadsRead(threads),
  };
  return {
    reads,
    /** The status alone, after a write that moves the job. */
    refreshStatus: () => void queryClient.invalidateQueries({ queryKey: SB_JOB_KEY }),
    /** The token's status alone, after a token was stored (every key of it). */
    refreshToken: () => void queryClient.invalidateQueries({ queryKey: SB_TOKEN_KEY }),
  };
}
