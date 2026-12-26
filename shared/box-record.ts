/*
 * What the plugin keeps of a built-in box in its data folder, `boxes/<name>/`: the record (`box.json`) and the mark of
 * a box that is missing. The one home of their form, for the plugin (server/built-in-boxes.ts, server/box-lock.ts) and
 * for box mode's setup, which reads and writes them with node alone (box-mode/box-records.mjs), so it imports nothing.
 */

/** The plugin's data folder in Paseo's home, from it (server/data-dir.ts). */
export const DATA_FOLDER = "plugin-data/agentbox";
/** The boxes' folder in the plugin's data folder. */
export const BOXES_FOLDER = "boxes";
/** The record's file name in a box's folder there. */
export const RECORD_FILE = "box.json";

/** The longest box name, in characters. */
const BOX_NAME_MAX = 63;
/** A box name, the same rule for the name and for a project folder's last part. */
export const BOX_NAME_PATTERN = new RegExp(`^[a-z0-9][a-z0-9-]{0,${BOX_NAME_MAX - 1}}$`);
/**
 * The name of the neutral box, for starts without a project (`server/built-in-boxes.ts`). The plugin never asks to
 * remove it.
 */
export const NO_BOX = "none";
/**
 * The ports a new box's preview gets, one of its own per box; its record keeps it. Below the ports Linux hands out by
 * itself (from 32768), so no service or connection with a port of the system's choosing sits on one.
 */
export const PREVIEW_PORTS = Object.freeze({ first: 27500, last: 27599 });
/**
 * Those of the boxes an earlier version made, which keep theirs: bookmarks and forwarders name it. Linux hands these out
 * too, so no new box gets one. The n-th of them has the same further ports as the n-th of `PREVIEW_PORTS` (`previewSlot`).
 */
export const OLDER_PREVIEW_PORTS = Object.freeze({ first: 47100, last: 47199 });
/** The most preview addresses one box has (`shared/box-settings.ts`). */
export const PREVIEWS_MAX = 5;
/** The ports of a box's further previews: `PREVIEWS_MAX - 1` for each slot (`previewSlot`), right below `PREVIEW_PORTS`. */
export const MORE_PREVIEW_PORTS = Object.freeze({ first: 27100, last: 27499 });

/** Whether `port` lies within `range`. Pure. */
const within = (port: number, range: { first: number; last: number }) =>
  Number.isInteger(port) && port >= range.first && port <= range.last;

/** Whether `port` is one a box can have as its first preview port, the one its record keeps. Pure. */
export function isFirstPreviewPort(port: number): boolean {
  return within(port, PREVIEW_PORTS) || within(port, OLDER_PREVIEW_PORTS);
}

/** Whether `port` is one of the previews' ports, a box's first or a further one. Pure. */
export function isPreviewPort(port: number): boolean {
  return isFirstPreviewPort(port) || within(port, MORE_PREVIEW_PORTS);
}

/**
 * The place of a box's first preview port in its range, 0 to 99, which its further ports follow from. No two boxes get the
 * same one, whichever range their ports are of, so they share no port. Throws for a port that is no box's first. Pure.
 */
export function previewSlot(port: number): number {
  if (!isFirstPreviewPort(port)) throw new Error("not a preview port");
  return port - (within(port, PREVIEW_PORTS) ? PREVIEW_PORTS : OLDER_PREVIEW_PORTS).first;
}

/**
 * The preview ports of a box whose record keeps `port`, when it has `count` of them: that port, then the first of the
 * further ones, which follow from it alone. So they need no record, no other box has them, and a box gets the same ones
 * back whenever the number goes down and up again. Throws for a port or a number that is none. Pure.
 */
export function previewPorts(port: number, count: number): number[] {
  if (!Number.isInteger(count) || count < 1 || count > PREVIEWS_MAX) throw new Error("not a number of previews");
  const more = MORE_PREVIEW_PORTS.first + previewSlot(port) * (PREVIEWS_MAX - 1);
  return [port, ...Array.from({ length: count - 1 }, (_, i) => more + i)];
}

/** The prefix of a built-in box's container name, so a box never acts on a container of the user's own name. */
export const CONTAINER_PREFIX = "paseo-agentbox-";

/** The creation mark's file name in a box's folder, and its content for a missing box (server/box-lock.ts). */
export const CREATING_FILE = "creating";
/** Every mark of a missing box starts with it (`MissingMark`). */
export const CREATE_MISSING = "missing";

/** What the plugin keeps of a box, beside its home. */
export interface BoxRecord {
  port: number;
  /** The project folder the box was made for; null only for the neutral box (`NO_BOX`), made without one. */
  project: string | null;
  /**
   * Paseo's worktrees folder of the project the box mounts on itself (`worktreesFolder`), as of its creation or last
   * *Set Up Again*; null when it mounts none.
   */
  worktrees: string | null;
  /**
   * Only as `false`: no container of the box ever ran, so nobody knows its preview address and its port may still change
   * (`BuiltInBoxes.makeBox`). Every other record names none, one of an earlier version too.
   */
  made?: false;
}

/** The record of the box `name` in the text of its file, or null when it is not one. Pure. */
export function parseBoxRecord(text: string, name: string): BoxRecord | null {
  let raw: Partial<BoxRecord> | null;
  try {
    raw = JSON.parse(text) as Partial<BoxRecord> | null;
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { port, project, worktrees = null, made } = raw;
  if (typeof port !== "number" || !isFirstPreviewPort(port)) return null;
  if (typeof project !== "string" && !(project === null && name === NO_BOX)) return null;
  // A record from before worktrees were mounted names none.
  if (worktrees !== null && (typeof worktrees !== "string" || project === null)) return null;
  return { port, project, worktrees, ...(made === false ? { made } : {}) };
}

/** `record` as its file holds it. Pure. */
export function boxRecordText(record: BoxRecord): string {
  return `${JSON.stringify(record)}\n`;
}
