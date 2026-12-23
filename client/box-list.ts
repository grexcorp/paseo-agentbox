import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { BoxAction } from "../shared/box-actions";
import { boxesRpc, type BoxesResult } from "../shared/rpc";
import type { Pending } from "./box-state";
import { NO_TAB_STATE, pollMs } from "./boxes-view";
import { known, latest } from "./sb-route-reads";
import { BOXES_KEY } from "./keys";

/*
 * The box list as the Boxes and Connections tabs read it: one query (one key, so both tabs show the same list) and
 * the actions sent that the list does not show yet (one store, so both tabs show a box as busy alike), read at the
 * Boxes tab's pace (`pollMs`).
 */

/**
 * The actions sent, per host and box name, whose job the list does not show yet: one store for the whole app, so every
 * tab of a host sees it; by host, as each host has boxes of its own (two hosts can each have a box of the same name).
 */
let sent: ReadonlyMap<string, Pending> = new Map();
const listeners = new Set<() => void>();
const NONE_SENT: Pending = new Map();

/** The actions sent on the host `hostId`: the same map while nothing is sent or ended there. */
export function sentOn(hostId: string): Pending {
  return sent.get(hostId) ?? NONE_SENT;
}

/**
 * Notes an action sent at the box `name` on the host `hostId` (`action`), or that its call ended (`null`), for every
 * tab that shows the box.
 */
export function boxSent(hostId: string, name: string, action: BoxAction | null): void {
  const next = new Map(sentOn(hostId));
  if (action === null) next.delete(name);
  else next.set(name, action);
  const hosts = new Map(sent);
  if (next.size === 0) hosts.delete(hostId);
  else hosts.set(hostId, next);
  sent = hosts;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * The box list and the actions sent on the host `hostId`, as the view models take them: the answer still loading, failed, or read, the
 * last one that could be read (`last`), which a read that failed does not take away, and the actions sent (`pending`),
 * which speed the reads up.
 */
export function useBoxList(hostId: string) {
  const getBoxes = useRpc(boxesRpc);
  const pending = useSyncExternalStore(subscribe, () => sentOn(hostId));
  const paceOf = (data: BoxesResult | undefined) =>
    pollMs(data === undefined ? { state: "reading" } : { state: "read", value: data }, {
      ...NO_TAB_STATE,
      pending: sentOn(hostId),
    });
  const query = useQuery({
    queryKey: BOXES_KEY,
    queryFn: () => getBoxes({}),
    refetchInterval: (q) => paceOf(q.state.data),
  });
  const answer = latest(query);
  /** How often the list is read now, for a read that goes with it (the Connections tab's route reads). */
  const pace = paceOf(query.data);
  return { query, answer, last: known(query), pending, pace };
}
