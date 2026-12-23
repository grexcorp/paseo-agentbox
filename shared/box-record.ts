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
export const BOX_NAME_MAX = 63;
/** A box name, the same rule for the name and for a project folder's last part. */
export const BOX_NAME_PATTERN = new RegExp(`^[a-z0-9][a-z0-9-]{0,${BOX_NAME_MAX - 1}}$`);
/**
 * The name of the neutral box, for starts without a project (`server/built-in-boxes.ts`). The plugin never asks to
 * remove it.
 */
export const NO_BOX = "none";
/** The ports a box's preview gets, one of its own per box. */
export const PREVIEW_PORTS = Object.freeze({ first: 47100, last: 47199 });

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
  const { port, project, worktrees = null } = raw;
  if (typeof port !== "number" || !Number.isInteger(port)) return null;
  if (typeof project !== "string" && !(project === null && name === NO_BOX)) return null;
  if (port < PREVIEW_PORTS.first || port > PREVIEW_PORTS.last) return null;
  // A record from before worktrees were mounted names none.
  if (worktrees !== null && (typeof worktrees !== "string" || project === null)) return null;
  return { port, project, worktrees };
}

/** `record` as its file holds it. Pure. */
export function boxRecordText(record: BoxRecord): string {
  return `${JSON.stringify(record)}\n`;
}
