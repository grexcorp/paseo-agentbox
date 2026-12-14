/** React Query keys shared by the plugin's screens. */
export const CATALOG_KEY = ["agent-vault", "catalog"];
/** Every project's status; `statusKey` is one project's. */
export const STATUS_KEY = ["agent-vault", "status"];
export const statusKey = (projectId: string) => [...STATUS_KEY, projectId];
export const CLAUDE_STATUS_KEY = ["agent-vault", "claude-status"];
export const BOXES_KEY = ["agent-vault", "boxes"];
/** Paseo's schedule list as the Switchboard part reads it, for the Scheduled runs tab. */
export const SB_SCHEDULES_KEY = ["agent-vault", "sb", "schedules"];
