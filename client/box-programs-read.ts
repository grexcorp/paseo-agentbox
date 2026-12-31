import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import type { BoxHolds } from "../shared/box-programs";
import { boxProgramsRpc } from "../shared/rpc";
import { useServers } from "./box-ports-read";
import { asksHolds, withHolds } from "./box-programs-view";
import type { BoxRow } from "./boxes-view";
import { boxProgramsKey } from "./keys";
import type { Known } from "./known";

/** How often it is asked again: the box is free once the last program ended. */
const LOOK_MS = 10_000;

/**
 * What keeps the box `name` from its update, asked for only while `asks` (invariant B40): the box waits for that, and
 * its opened row or the dialog of *Force Update* is in sight. A window in the background asks for nothing.
 */
export function useHolds(name: string | null, asks: boolean): Known<BoxHolds | null> {
  const getPrograms = useRpc(boxProgramsRpc);
  const { data, isError } = useQuery({
    queryKey: boxProgramsKey(name),
    queryFn: () => getPrograms({ name: name ?? "" }),
    enabled: name !== null && asks,
    refetchInterval: LOOK_MS,
    refetchIntervalInBackground: false,
  });
  if (isError) return { state: "failed" };
  return data === undefined ? { state: "reading" } : { state: "read", value: data.holds };
}

/** An opened row with what is only read while it is open: what listens at its previews, and what holds up its update. */
export function useOpenedRow(row: BoxRow): BoxRow {
  const opened = useServers(row);
  const holds = useHolds(row.name, asksHolds(row.facts));
  return { ...opened, facts: withHolds(opened.facts, holds, Date.now()) };
}
