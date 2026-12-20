import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunResult } from "./box-command";
import { errorCode, logLine, outside } from "./log-text";

/*
 * The lock of a built-in box (spec S5, "What replaces `box-enter`": "Every session holds the box shared; *Set Up
 * Again*, *Stop*, *Delete* take it alone and answer 'is in use' otherwise; a start during such a job is refused").
 * Two kinds of files in the box's state folder (`boxStateFolder`, server/built-in-boxes.ts), shared by the daemon and
 * every own starter, each a process of its own: `sessions/<pid>`, one per session the own starter holds, and `job`,
 * held by the daemon while one of those jobs runs. Each names its process by pid and start time (`HOLDER`). The own
 * starter writes its session file first and then reads `job`; a job writes `job` first and then reads the session
 * files. Each writes before it reads, so of a start and a job at the same time at least one sees the other and gives
 * way. A file whose process is gone counts for nothing (a daemon or starter killed hard leaves it behind, and its
 * pid may later be another process's); a stale session file is removed here.
 */

/** The job file, and the folder of the session files, in a box's state folder. */
export const JOB_FILE = "job";
export const SESSIONS_FOLDER = "sessions";

/**
 * The creation marker in a box's state folder (spec S5, "Own starter", Nachtrag 2026-12-20): while a creation job of
 * the plugin runs it names the daemon (`HOLDER`); once the job ends done it is gone; a creation that failed, or a box
 * deleted without its data, leaves `CREATE_MISSING`. The own starter waits while it names a live process and refuses
 * the start on anything else in it; the hook starts a new creation when it finds `CREATE_MISSING`.
 */
export const CREATING_FILE = "creating";
export const CREATE_MISSING = "missing";

/** What the box command prints when a session runs in the box; the box actions read it as "is in use". */
export const IN_USE = "is in use";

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

/** The start time of the process `pid` from the text of its `/proc/<pid>/stat`; null if the text has none. Pure. */
export function startTimeIn(stat: string): string | null {
  const field = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[START_TIME_FIELD - 3];
  return field !== undefined && /^[0-9]+$/.test(field) ? field : null;
}

/** The process `pid` as a lock file names it (`HOLDER`); null when it is gone. */
export function holderOf(pid: number): string | null {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null;
  }
  const start = startTimeIn(stat);
  return start === null ? null : `${pid} ${start}`;
}

/**
 * Whether the text of a lock file names a live process (`HOLDER`): one with its pid and its start time. A file without
 * a start time counts for nothing; a process the daemon cannot look at (its `/proc` entry there but unreadable) counts
 * as live, so a lock is never taken from a process that may hold it. The own starter reads a file the same way
 * (`OWN_STARTER_SOURCE`, server/own-starter.ts, with `HOLDER` and `START_TIME_FIELD`).
 */
export function holds(text: string): boolean {
  const match = HOLDER.exec(text.trim());
  if (match === null) return false;
  let stat: string;
  try {
    stat = readFileSync(`/proc/${match[1]}/stat`, "utf8");
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return code !== "ENOENT" && code !== "ESRCH";
  }
  return startTimeIn(stat) === match[2];
}

/** This daemon as a lock file names it; throws when its start time cannot be read. */
function ownHolder(): string {
  const own = holderOf(process.pid);
  if (own === null) throw Object.assign(new Error("no start time"), { code: "ENOENT" });
  return own;
}

/** Whether a live session holds the box whose state folder is `state`; drops the files of sessions that are gone. */
async function inUse(state: string): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(join(state, SESSIONS_FOLDER));
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return false;
    throw error;
  }
  let used = false;
  for (const name of names) {
    const file = join(state, SESSIONS_FOLDER, name);
    // A file no starter wrote (another name, or one that is no file) counts for nothing; a session that ended between
    // the listing and the read is gone. Any other error of the read throws: the lock is not taken from a session.
    const content = /^[1-9][0-9]*$/.test(name)
      ? await readFile(file, "utf8").catch((error: unknown) => {
          if (["ENOENT", "EISDIR", "ENOTDIR"].includes(String((error as { code?: unknown }).code))) return "";
          throw error;
        })
      : "";
    if (content.startsWith(`${name} `) && holds(content)) used = true;
    else await unlink(file).catch(() => undefined);
  }
  return used;
}

/**
 * Runs `work` with the box whose state folder is `state` held alone: refused as "is in use" (exit 1, the box
 * command's form) while a session holds it, and no session starts while `work` runs. The job file goes once `work`
 * ends, also when it removed the whole state folder. A lock that cannot be taken runs nothing (`cannotStart`). Never
 * throws when `work` does not.
 */
export async function aloneOnBox(state: string, work: () => Promise<RunResult>): Promise<RunResult> {
  const job = join(state, JOB_FILE);
  const noLock = (error: unknown): RunResult => ({
    ok: false,
    kind: "cannotStart",
    reason: logLine`the box's lock: ${outside(errorCode(error) ?? "error")}`,
  });
  try {
    await mkdir(state, { recursive: true, mode: 0o700 });
    await writeFile(job, ownHolder(), { mode: 0o600 });
  } catch (error) {
    return noLock(error);
  }
  try {
    let used: boolean;
    try {
      used = await inUse(state);
    } catch (error) {
      return noLock(error);
    }
    if (used) return { ok: true, code: 1, stdout: IN_USE, stderr: "" };
    return await work();
  } finally {
    await rm(job, { force: true }).catch(() => undefined);
  }
}

/**
 * Marks the box whose state folder is `state` as being created by this daemon; null once marked, else why not (the
 * creation then runs nothing). Written before the job runs, so a start that finds no box record waits for it.
 */
export async function markCreating(state: string): Promise<RunResult | null> {
  try {
    await mkdir(state, { recursive: true, mode: 0o700 });
    await writeFile(join(state, CREATING_FILE), ownHolder(), { mode: 0o600 });
    return null;
  } catch (error) {
    return {
      ok: false,
      kind: "cannotStart",
      reason: logLine`the box's creation mark: ${outside(errorCode(error) ?? "error")}`,
    };
  }
}

/**
 * Ends the creation mark of the box whose state folder is `state` at the end of its job: gone when the box was made
 * (`made`); else `CREATE_MISSING`, so the starters waiting refuse and the next start creates it again, but only while
 * the mark is still there: a creation that ran its box (`boxRuns`) and failed after that leaves the box to start.
 * Never throws.
 */
export async function endCreating(state: string, made: boolean): Promise<void> {
  const file = join(state, CREATING_FILE);
  if (made) return boxRuns(state);
  try {
    await readFile(file);
  } catch {
    return;
  }
  await writeFile(file, CREATE_MISSING, { mode: 0o600 }).catch(() => undefined);
}

/** The box whose state folder is `state` runs (made or set up again): its creation mark goes. Never throws. */
export async function boxRuns(state: string): Promise<void> {
  await rm(join(state, CREATING_FILE), { force: true }).catch(() => undefined);
}

/** The box whose state folder is `state` is gone (deleted without its data): the next start creates it again. */
export async function markMissing(state: string): Promise<void> {
  await writeFile(join(state, CREATING_FILE), CREATE_MISSING, { mode: 0o600 }).catch(() => undefined);
}

/**
 * The creation mark of the box whose state folder is `state`: `none` without one, `running` while it names a live
 * process (`holds`), `missing` otherwise (a creation failed or was cut off with its daemon, also one whose pid another
 * process has now, or the box was deleted): never "made", as such a creation never got to `podman run`.
 */
export async function creationMark(state: string): Promise<"none" | "running" | "missing"> {
  let mark: string;
  try {
    mark = (await readFile(join(state, CREATING_FILE), "utf8")).trim();
  } catch {
    return "none";
  }
  return mark !== CREATE_MISSING && holds(mark) ? "running" : "missing";
}
