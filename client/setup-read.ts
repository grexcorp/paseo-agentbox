import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { setupRpc } from "../shared/rpc";
import { POLL_FAST_MS, POLL_MS } from "./boxes-view";
import { SETUP_KEY } from "./keys";
import { latest } from "./sb-route-reads";

/**
 * The setup checklist as the Boxes tab reads it (S5, "Setup checklist"): every minute, every 2 s while the image is
 * being built or box mode is being set up; the answer as a `Known`.
 */
export function useSetup() {
  const getSetup = useRpc(setupRpc);
  const query = useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => getSetup({}),
    refetchInterval: (q) =>
      q.state.data?.lines.some((line) => line.reason === "imageBuilding" || line.reason === "boxModeSettingUp")
        ? POLL_FAST_MS
        : POLL_MS,
  });
  return { query, answer: latest(query) };
}
