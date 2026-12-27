import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { claudeStatusRpc } from "../shared/claude-rpc";
import { CLAUDE_STATUS_KEY } from "./keys";

/** The server's view of the accounts, read again every minute while the tab is open. */
export function useClaudeStatus() {
  const getStatus = useRpc(claudeStatusRpc);
  return useQuery({ queryKey: CLAUDE_STATUS_KEY, queryFn: () => getStatus({}), refetchInterval: 60_000 });
}
