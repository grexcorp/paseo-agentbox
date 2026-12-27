import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { threadsRpc, tokenStatusRpc, type ThreadRow } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { CATALOG_KEY, SB_LISTENER_KEY, SB_PAIR_NOTES_KEY, SB_JOB_KEY, SB_THREADS_KEY, SB_TOKEN_KEY } from "./keys";
import { listenerPollMs, serviceNames, type MessagesReads } from "./sb-messages-view";
import { loaded, type Known } from "./known";
import { threadsRead } from "./sb-threads-view";
import { known, notesRead, useListenerStatus, usePairNotes } from "./sb-route-reads";
import { useJobStatus } from "./sb-job-reads";
import { useServices } from "./services";
import { useVaultSettings } from "./settings-store";

/*
 * The reads of the Messages tab and the Overview's Messages tile, each through the Switchboard part's RPCs, read again
 * when what it depends on in the document changes, and the Agent Vault document (for a route's projects' services).
 * What one read before stays while it is read again, so nothing jumps; a read that failed and has nothing before it
 * is not readable, also where the document changed since, as what was read before may not hold any more.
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
  const status = useJobStatus(document, revision);
  // The listener follows what the part last applied: read again while what was read differs from what the document
  // asks for (`listenerFit`), since the part applies a change a moment after it is saved.
  const listener = useListenerStatus(document, status, (data, answers) =>
    document.state === "read" ? listenerPollMs(document.value, status, data, answers) : false,
  );
  // The form stores the secret before it saves the document, so this read, also in another open app, finds it.
  const token = useQuery({
    queryKey: [...SB_TOKEN_KEY, revision],
    queryFn: () => getToken({}),
    placeholderData: (previous) => previous,
  });
  const notes = usePairNotes(document);
  const threads = useQuery({ queryKey: SB_THREADS_KEY, queryFn: () => getThreads({}) });
  const services = serviceNames(useServices());
  // The Agent Vault document every connected app gets (no request): whether a route's projects have the messages service.
  const vault = useVaultSettings();
  const reads: MessagesReads & { threads: Known<readonly ThreadRow[]> } = {
    status,
    listener: known(listener),
    token: known(token),
    notes: notesRead(notes),
    services,
    vault: loaded(vault),
    // A read that failed hides the list read before it (`threadsRead`).
    threads: threadsRead(threads),
  };
  return {
    reads,
    /** Reads the status alone again, after a write that moves the job; ends once it has answered or failed. */
    refreshStatus: () => queryClient.invalidateQueries({ queryKey: SB_JOB_KEY }),
    /** Reads again whether a secret is stored, after one was sent; ends once that has answered or failed. */
    refreshToken: () => queryClient.invalidateQueries({ queryKey: SB_TOKEN_KEY }),
  };
}
