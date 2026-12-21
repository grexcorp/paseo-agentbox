import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { listenerStatusRpc, pairNotesRpc, type PairNotes } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { SB_LISTENER_KEY, SB_PAIR_NOTES_KEY } from "./keys";
import { phaseView } from "./sb-phase";
import type { Known } from "./known";
import type { JobRead } from "./sb-job-reads";
import type { ListenerStatus } from "./sb-routes";

/*
 * The two reads a route's state needs besides the messages document (the route module, `routes` in client/sb-routes.ts): the notes on
 * the pair rules and the listener's state. One home for both, so the Messages tab and the Connections tab read them with
 * one key each and share what was read. What one read before stays while it is read again, so nothing jumps.
 */

/**
 * How often a read is made again: a fixed pace, one that follows what was read and how many answers its key has had
 * (`answers`), or never by itself.
 */
export type Pace<T> = number | false | ((data: T | undefined, answers: number) => number | false);

/** A query as the view models take it: read (also while it is read again), not readable, or still being read. */
export function known<T>(query: UseQueryResult<T>): Known<T> {
  if (query.data !== undefined) return { state: "read", value: query.data };
  return query.isError ? { state: "failed" } : { state: "reading" };
}

/**
 * A query as a list that decides what is gone takes it (Switchboard's rule for its removed projects): the answer
 * shown, also while it is read again, but none after a read that failed, so nothing counts as gone on a list that
 * could not be read again.
 */
export function latest<T>(query: UseQueryResult<T>): Known<T> {
  if (query.isError) return { state: "failed" };
  return query.data !== undefined ? { state: "read", value: query.data } : { state: "reading" };
}

/**
 * A query as a check that must not act on an old answer takes it: read only once its last read answered and none runs
 * now; an answer shown while it is read again, or kept after a read that failed, is not read here.
 */
export function settled<T>(query: UseQueryResult<T>): Known<T> {
  if (query.isError) return { state: "failed" };
  return query.data !== undefined && !query.isFetching ? { state: "read", value: query.data } : { state: "reading" };
}

/** The notes on the pair rules as the view models take them (`usePairNotes`): the rules' notes, not the answer around them. */
export function notesRead(query: UseQueryResult<{ rules: PairNotes }>): Known<PairNotes> {
  const read = known(query);
  return read.state === "read" ? { state: "read", value: read.value.rules } : read;
}

/** The notes on the pair rules, read again when the rules change. */
export function usePairNotes(
  document: Known<Settings>,
  pace: Pace<{ rules: PairNotes }> = false,
): UseQueryResult<{ rules: PairNotes }> {
  const getNotes = useRpc(pairNotesRpc);
  return useQuery({
    queryKey: [...SB_PAIR_NOTES_KEY, document.state === "read" ? JSON.stringify(document.value.pairs) : null],
    queryFn: () => getNotes({}),
    placeholderData: (previous) => previous,
    refetchInterval: typeof pace === "function" ? (query) => pace(query.state.data, query.state.dataUpdateCount) : pace,
  });
}

/**
 * The listener as the part last applied the settings, read again when a setting it applies changes (whether the job is
 * here, as the one table says it (`settingsWritable`), messages on, the address and the port): the part applies a change a moment after it is saved.
 * A pace that goes by the answers gets those of the settings as now read (`dataUpdateCount`): no settings' answers are
 * kept once nothing reads them (`gcTime` 0), so after a change back to settings read before the count starts again and
 * an answer from before the part applied it never counts as a second one (MT2).
 */
export function useListenerStatus(
  document: Known<Settings>,
  jobStatus: Known<JobRead>,
  pace: Pace<ListenerStatus> = false,
): UseQueryResult<ListenerStatus> {
  const getListener = useRpc(listenerStatusRpc);
  const values = document.state === "read" ? document.value : undefined;
  const phase = values === undefined ? null : phaseView(values, jobStatus);
  const applied =
    values === undefined || phase === null
      ? null
      : [phase.settingsWritable, phase.messagesOn, values.listenAddress, values.listenPort];
  return useQuery({
    queryKey: [...SB_LISTENER_KEY, applied],
    queryFn: () => getListener({}),
    gcTime: 0,
    placeholderData: (previous) => previous,
    refetchInterval: typeof pace === "function" ? (query) => pace(query.state.data, query.state.dataUpdateCount) : pace,
  });
}
