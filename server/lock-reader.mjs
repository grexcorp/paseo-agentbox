// How a lock file of a built-in box names a process: its pid and its start time (server/box-lock.ts); and which box is
// not started again by its record (`worktreesInProject`). The one source
// for the plugin, which imports this file, and for the own starter, whose text holds it as it is
// (`LOCK_READER_SOURCE`, server/lock-reader-source.ts, made from this file by scripts/starter-sources.mjs). So it is
// plain JavaScript: no import but node:fs's readFileSync (the starter imports it from here), and none of its names
// defined again in the starter.
import { readFileSync } from "node:fs";

/**
 * The field of `/proc/<pid>/stat` with the process's start time (in clock ticks since boot): 22 counted from 1, the
 * pid; counted from the field after the name, which ends with the last ")", it is the 20th.
 */
export const START_TIME_FIELD = 22;

/**
 * A process as the lock files name it: its pid and its start time, `<pid> <start time>`. A pid alone is not enough: a
 * process killed hard leaves its file, and the kernel may give its pid to another process later.
 */
export const HOLDER = /^([1-9][0-9]*) ([0-9]+)$/;

/** What a job file says after its holder where a start waits for that job (server/box-lock.ts says which). */
export const SWAP_WORD = " swap";

/**
 * The job the text of a box's job file names (server/box-lock.ts): `swap` for one a start waits for, `alone` for any
 * other, null when it names no live process (`holds`).
 */
export function jobIn(text) {
  const swap = text.endsWith(SWAP_WORD);
  if (!holds(swap ? text.slice(0, -SWAP_WORD.length) : text)) return null;
  return swap ? "swap" : "alone";
}

/** The start time of a process from the text of its `/proc/<pid>/stat`; null if the text has none. Pure. */
export function startTimeIn(stat) {
  const field = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[START_TIME_FIELD - 3];
  return field !== undefined && /^[0-9]+$/.test(field) ? field : null;
}

/** The process `pid` as a lock file names it (`HOLDER`); null when it is gone. */
export function holderOf(pid) {
  let stat;
  try {
    stat = readFileSync("/proc/" + pid + "/stat", "utf8");
  } catch {
    return null;
  }
  const start = startTimeIn(stat);
  return start === null ? null : pid + " " + start;
}

/**
 * Whether the text of a lock file names a live process (`HOLDER`): one with its pid and its start time. A file without
 * a start time counts for nothing; a process whose `/proc` entry is there but unreadable counts as live, so a lock is
 * never taken from a process that may hold it.
 */
export function holds(text) {
  const match = HOLDER.exec(text.trim());
  if (match === null) return false;
  let stat;
  try {
    stat = readFileSync("/proc/" + match[1] + "/stat", "utf8");
  } catch (error) {
    return error.code !== "ENOENT" && error.code !== "ESRCH";
  }
  return startTimeIn(stat) === match[2];
}

/**
 * Whether the box of `record` (its `box.json`) mounts a worktrees folder in its project folder, as versions before 1.0.2
 * made one. The box can put a link in the place of a folder above that one while it runs, and Podman follows it at the
 * next start: so such a box is not started again. *Set Up Again* mounts none, as the project folder holds the worktrees
 * (`worktreesCheck`, server/built-in-boxes.ts). Pure.
 */
export function worktreesInProject(record) {
  if (typeof record?.project !== "string" || typeof record.worktrees !== "string") return false;
  return record.worktrees.startsWith(record.project + "/");
}
