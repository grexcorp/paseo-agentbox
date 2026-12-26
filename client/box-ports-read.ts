import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import type { BoxPort } from "../shared/box-ports";
import { boxPortsRpc } from "../shared/rpc";
import { boxPortsKey } from "./keys";
import type { Known } from "./known";

/** How often an open row looks again: a server is started while its row stands open. */
const LOOK_MS = 10_000;

/**
 * What listens in the box `name`, asked for only as long as the row that says it is open and `asks` (invariant B49); null
 * where the box could not be asked. A window in the background asks for nothing.
 */
export function useBoxPorts(name: string | null, asks: boolean): Known<BoxPort[] | null> {
  const getPorts = useRpc(boxPortsRpc);
  const { data, isError } = useQuery({
    queryKey: boxPortsKey(name),
    queryFn: () => getPorts({ name: name ?? "" }),
    enabled: asks && name !== null,
    refetchInterval: LOOK_MS,
    refetchIntervalInBackground: false,
  });
  if (isError) return { state: "failed" };
  return data === undefined ? { state: "reading" } : { state: "read", value: data.ports };
}
