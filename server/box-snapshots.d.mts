// Types for server/box-snapshots.mjs, so the TypeScript code can import it.
export interface SnapshotPlace {
  place: "project" | "worktrees" | "chats";
  /** Where it is mounted. */
  at: string;
  /** Only these folders of it, and of them only what is missing comes back. */
  only?: readonly string[];
}
/** What a run may take, and how many snapshots there may be. */
export interface SnapshotBounds {
  /** The most ms it may take; bringing one back goes through once there is one of how it is right before. */
  limitMs: number;
  /** The most entries a snapshot may hold, and the most bytes of one file in it. */
  entriesMax: number;
  fileMax: number;
  /** The most bytes the store may hold, and what has to stay free on its disk. */
  limit: number;
  freeMin: number;
  /** An automatic one is taken only when the newest is older than this. */
  youngMs: number;
  /** How far the host's time is ahead of UTC, for its days. */
  offsetMs: number;
  /** How many of the user's own there may be; of the automatic ones the latest, and one of each of the latest days, stay. */
  ownMax: number;
  latest: number;
  days: number;
  /** How many automatic ones never go to make room. */
  floor: number;
}
export type SnapshotAsk =
  | { does: "read" }
  | { does: "take"; why: "own" | "auto" | "restore" }
  | { does: "compare"; id: string }
  | { does: "remove"; ids: readonly string[] }
  | { does: "restore"; id: string; groups: readonly string[] };
export type SnapshotRequest = {
  /** Says which project folder they are of; snapshots of another one are refused. */
  of: string;
  places: readonly SnapshotPlace[];
} & SnapshotBounds &
  SnapshotAsk;
export function boxSnapshots(
  request: SnapshotRequest,
  world: { store: string; now: () => number; free: () => number; sync: () => void },
): Record<string, unknown>;
