import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { BoxAction } from "../shared/box-actions";
import { boxesRpc, type BoxesResult } from "../shared/rpc";
import type { Pending } from "./box-state";
import { NO_TAB_STATE, pollMs } from "./boxes-view";
import { latest } from "./sb-route-reads";
import { BOXES_KEY } from "./keys";

/*
 * The box list as the Boxes and Connections tabs read it: one query (one key, so both tabs show the same list) and
 * the actions sent that the list does not show yet (one store, so both tabs show a box as busy alike), read at the
 * Boxes tab's pace (`pollMs`).
 */

/** The actions sent, by box name, whose job the list does not show yet: one for the whole app, so every tab sees it. */
let sent: Pending = new Map();
const listeners = new Set<() => void>();

/** Notes an action sent at the box `name` (`action`), or that its call ended (`null`), for every tab that shows the box. */
export function boxSent(name: string, action: BoxAction | null): void {
  const next = new Map(sent);
  if (action === null) next.delete(name);
  else next.set(name, action);
  sent = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * The box list and the actions sent, as the view models take them: the answer still loading, failed, or read, and
 * the actions sent (`pending`), which speed the reads up.
 */
export function useBoxList() {
  const getBoxes = useRpc(boxesRpc);
  const pending = useSyncExternalStore(subscribe, () => sent);
  const paceOf = (data: BoxesResult | undefined) =>
    pollMs(data === undefined ? { state: "reading" } : { state: "read", value: data }, {
      ...NO_TAB_STATE,
      pending: sent,
    });
  const query = useQuery({
    queryKey: BOXES_KEY,
    queryFn: () => getBoxes({}),
    refetchInterval: (q) => paceOf(q.state.data),
  });
  const answer = latest(query);
  /** How often the list is read now, for a read that goes with it (the Connections tab's route reads). */
  const pace = paceOf(query.data);
  return { query, answer, pending, pace };
}
