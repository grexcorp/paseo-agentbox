import type { TakeoverStatus } from "../shared/switchboard/rpc";
import { copiedAt } from "./sb-phase";

/** React Query keys shared by the plugin's screens. */
export const CATALOG_KEY = ["agent-vault", "catalog"];
/** Every project's status; `statusKey` is one project's. */
export const STATUS_KEY = ["agent-vault", "status"];
export const statusKey = (projectId: string) => [...STATUS_KEY, projectId];
export const CLAUDE_STATUS_KEY = ["agent-vault", "claude-status"];
export const BOXES_KEY = ["agent-vault", "boxes"];
/** Paseo's schedule list as the Switchboard part reads it, for the Scheduled runs tab. */
export const SB_SCHEDULES_KEY = ["agent-vault", "sb", "schedules"];
/** The Switchboard part's reads for the Messages tab and the Overview (the threads also for the threads screen): where the job is, the listener, the token, the routes' notes, the threads. */
export const SB_TAKEOVER_KEY = ["agent-vault", "sb", "takeover"];
export const SB_LISTENER_KEY = ["agent-vault", "sb", "listener"];
export const SB_TOKEN_KEY = ["agent-vault", "sb", "token"];
export const SB_PAIR_NOTES_KEY = ["agent-vault", "sb", "pair-notes"];
export const SB_THREADS_KEY = ["agent-vault", "sb", "threads"];
/**
 * The token's state, read again after every copy from Switchboard (`imported.at` changes), since the copy may take
 * Switchboard's token over; nothing else of the takeover's status changes it.
 */
export const tokenKey = (status: Pick<TakeoverStatus, "imported"> | undefined) => [...SB_TOKEN_KEY, status === undefined ? null : copiedAt(status)];
/** The Switchboard part's reads for the Connections tab's sheet: Paseo's lists (projects with root paths, providers), the agent schedules, a project's instructions. */
export const SB_LISTS_KEY = ["agent-vault", "sb", "lists"];
export const SB_AGENT_SCHEDULES_KEY = ["agent-vault", "sb", "agent-schedules"];
export const sbInstructionsKey = (projectId: string, revision: string | null) => ["agent-vault", "sb", "instructions", projectId, revision];
