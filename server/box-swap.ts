/*
 * The note of a *Set Up Again* that swaps the box's container (B30): written into the box's state folder before the old
 * container is touched, gone once the swap has ended either way. With it the next start of the plugin, or the box's next
 * job, ends a swap the daemon's end cut off: `BuiltInBoxes.settleSwaps`.
 */

/** The note's file name in a box's state folder. */
export const SWAP_FILE = "swap.json";

/** How the box was before the swap, and how far the swap got. */
export interface BoxSwap {
  /** Whether the box had a container; without one there is none to bring back. */
  there: boolean;
  /** Whether that container ran. */
  running: boolean;
  /** The worktrees folder the box's record named; undefined where the note cannot be read: the record stays as it is. */
  worktrees: string | null | undefined;
  /** In box mode, the home a copy of the old one becomes in this swap (B166); null when the box has its home. */
  home: string | null;
  /** Whether the new container ran: from then on only the old one is left to remove. */
  done: boolean;
}

/** A note that cannot be read: only what the containers themselves say is known. */
const UNREAD: BoxSwap = Object.freeze({ there: true, running: false, worktrees: undefined, home: null, done: false });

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
  const { there, running, worktrees, home, done } = raw;
  if (typeof there !== "boolean" || typeof running !== "boolean" || typeof done !== "boolean") return UNREAD;
  if (worktrees !== undefined && worktrees !== null && typeof worktrees !== "string") return UNREAD;
  if (home !== null && typeof home !== "string") return UNREAD;
  return { there, running, worktrees, home, done };
}
