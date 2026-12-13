import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { boxesRpc } from "../shared/rpc";
import { NO_TAB_STATE, pollMs, type BoxesAnswer, type TabState } from "./boxes-view";
import { BOXES_KEY } from "./keys";

/**
 * The box list as the Boxes and Connections tabs read it: one query (one key, so both tabs show
 * the same list), read at the Boxes tab's pace (`pollMs`), and its answer as the view models take
 * it: still loading, failed, or the answer. `tab` is the Boxes tab's state, read at each poll, so
 * its actions sent speed the reads up; without it, the pace of a tab that sends none.
 */
export function useBoxList(tab?: { readonly current: TabState }) {
  const getBoxes = useRpc(boxesRpc);
  const query = useQuery({
    queryKey: BOXES_KEY,
    queryFn: () => getBoxes({}),
    refetchInterval: (q) => pollMs(q.state.data ?? "loading", tab?.current ?? NO_TAB_STATE),
  });
  const answer: BoxesAnswer = query.isPending ? "loading" : query.isError ? "failed" : query.data;
  return { query, answer };
}
