import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { boxPortsRpc } from "../shared/rpc";
import { asksPorts, withServers } from "./box-ports-view";
import type { BoxRow } from "./boxes-view";
import { boxPortsKey } from "./keys";

/** How often an open row looks again: a server is started while its row stands open. */
const LOOK_MS = 10_000;

/**
 * An opened row with what listens at its box's previews, asked for only as long as the row is open (invariant B49). A
 * window in the background asks for nothing.
 */
export function useServers(row: BoxRow): BoxRow {
  const { name, facts } = row;
  const getPorts = useRpc(boxPortsRpc);
  const { data, isError } = useQuery({
    queryKey: boxPortsKey(name),
    queryFn: () => getPorts({ name: name ?? "" }),
    enabled: name !== null && asksPorts(facts),
    refetchInterval: LOOK_MS,
    refetchIntervalInBackground: false,
  });
  const ports = data === undefined ? ({ state: "reading" } as const) : ({ state: "read", value: data.ports } as const);
  return { ...row, facts: withServers(facts, isError ? { state: "failed" } : ports) };
}
