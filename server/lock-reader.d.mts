// Types for server/lock-reader.mjs, so the TypeScript code can import it.
export const START_TIME_FIELD: number;
export const HOLDER: RegExp;
/** What a job file says after its holder during a swap. */
export const SWAP_WORD: " swap";
/** The job a job file names: `swap`, `alone`, or null for none. */
export function jobIn(text: string): "swap" | "alone" | null;
export function startTimeIn(stat: string): string | null;
export function holderOf(pid: number): string | null;
export function holds(text: string): boolean;
/** Whether the box of `record` mounts a worktrees folder in its project folder, so it is not started again. */
export declare function worktreesInProject(
  record: { project: string | null; worktrees: string | null } | null,
): boolean;
