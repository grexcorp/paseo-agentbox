import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { boxesRpc, type BoxesResult } from "../shared/rpc";
import { NO_TAB_STATE, pollMs, type TabState } from "./boxes-view";
import type { Known } from "./known";
import { BOXES_KEY } from "./keys";

/**
 * The box list as the Boxes and Connections tabs read it: one query (one key, so both tabs show
 * the same list), read at the Boxes tab's pace (`pollMs`), and its answer as the view models take
 * it: still loading, failed, or the answer. `tab` is the Boxes tab's state, read at each poll, so
 * its actions sent speed the reads up; without it, the pace of a tab that sends none.
 */
export function useBoxList(tab?: { readonly current: TabState }) {
  const getBoxes = useRpc(boxesRpc);
  const paceOf = (data: BoxesResult | undefined) =>
    pollMs(data === undefined ? { state: "reading" } : { state: "read", value: data }, tab?.current ?? NO_TAB_STATE);
  const query = useQuery({
    queryKey: BOXES_KEY,
    queryFn: () => getBoxes({}),
    refetchInterval: (q) => paceOf(q.state.data),
  });
  const answer: Known<BoxesResult> = query.isPending
    ? { state: "reading" }
    : query.isError
      ? { state: "failed" }
      : { state: "read", value: query.data };
  /** How often the list is read now, for a read that goes with it (the Connections tab's route reads). */
  const pace = paceOf(query.data);
  return { query, answer, pace };
}
