import { isFirstPreviewPort } from "../shared/box-record";

/*
 * The note of a *Set Up Again* that swaps the box's container (B30), or of a *Delete Box* that removes it (B33): written
 * into the box's state folder before the old container is touched, gone once that has ended either way. With it the next
 * start of the plugin, or the box's next job, ends what the daemon's end cut off: `BuiltInBoxes.settleSwaps`.
 */

/** The note's file name in a box's state folder. */
export const SWAP_FILE = "swap.json";

/** How the box was before the swap, and how far the swap got. */
export interface BoxSwap {
  /** Whether the box had a container; without one there is none to bring back. */
  there: boolean;
  /** Whether that container ran. */
  running: boolean;
  /** The first preview port the box's record named, which the swap may change (B314); undefined in an earlier version's note. */
  port?: number | undefined;
  /** The worktrees folder the box's record named; undefined where the note cannot be read: the record stays as it is. */
  worktrees: string | null | undefined;
  /**
   * In box mode, the home a copy of the old one becomes in this swap (B166), and the copy's inode, which it keeps as it
   * moves there: only that folder is the swap's to remove. Null while there is no such copy.
   */
  home: { path: string; inode: number } | null;
  /**
   * Whether the box has the container it keeps: from then on nothing is undone, only one put aside is left to remove. No
   * start gets into the box before the note says so or is gone, so what is undone was never used.
   */
  done: boolean;
  /**
   * Whether *Delete Box* was removing the box's container: it goes then, unless Podman refuses. Only while the box is
   * marked: without its mark a start may be in the container.
   */
  deletes: boolean;
}

/** A note that cannot be read: only what the containers themselves say is known. */
const UNREAD: BoxSwap = Object.freeze({
  there: true,
  running: false,
  worktrees: undefined,
  home: null,
  done: false,
  deletes: false,
});

/** `swap` as its file holds it. Pure. */
export function boxSwapText(swap: BoxSwap): string {
  return `${JSON.stringify(swap)}\n`;
}

/** The note in the text of its file; `UNREAD` when it is not one, as the swap it stood for still has to end. Pure. */
export function parseBoxSwap(text: string): BoxSwap {
  let raw: Partial<BoxSwap> | null;
  try {
    raw = JSON.parse(text) as Partial<BoxSwap> | null;
  } catch {
    return UNREAD;
  }
  if (typeof raw !== "object" || raw === null) return UNREAD;
  const { there, running, port, worktrees, home, done } = raw;
  if (typeof there !== "boolean" || typeof running !== "boolean" || typeof done !== "boolean") return UNREAD;
  if (port !== undefined && (typeof port !== "number" || !isFirstPreviewPort(port))) return UNREAD;
  if (worktrees !== undefined && worktrees !== null && typeof worktrees !== "string") return UNREAD;
  if (home !== null && (typeof home?.path !== "string" || typeof home.inode !== "number")) return UNREAD;
  return { there, running, port, worktrees, home, done, deletes: raw.deletes === true };
}
