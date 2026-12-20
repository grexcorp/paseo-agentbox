import { mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunResult } from "./box-command";
import { errorCode, logLine, outside } from "./log-text";

/*
 * The lock of a built-in box (spec S5, "What replaces `box-enter`": "Every session holds the box shared; *Set Up
 * Again*, *Stop*, *Delete* take it alone and answer 'is in use' otherwise; a start during such a job is refused").
 * Two kinds of files in the box's state folder (`boxStateFolder`, server/built-in-boxes.ts), shared by the daemon and
 * every own starter, each a process of its own: `sessions/<pid>`, one per session the own starter holds, and `job`,
 * holding the pid of the daemon while one of those jobs runs. The own starter writes its session file first and then
 * reads `job`; a job writes `job` first and then reads the session files. Each writes before it reads, so of a start
 * and a job at the same time at least one sees the other and gives way. A file whose process is gone counts for
 * nothing (a daemon or starter killed hard leaves it behind); a stale session file is removed here.
 */

/** The job file, and the folder of the session files, in a box's state folder. */
export const JOB_FILE = "job";
export const SESSIONS_FOLDER = "sessions";

/**
 * The creation marker in a box's state folder (spec S5, "Own starter", Nachtrag 2026-12-20): while a creation job of
 * the plugin runs it holds the daemon's pid; once the job ends done it is gone; a creation that failed, or a box
 * deleted without its data, leaves `CREATE_MISSING`. The own starter waits while it holds a live pid and refuses
 * the start on anything else in it; the hook starts a new creation when it finds `CREATE_MISSING`.
 */
export const CREATING_FILE = "creating";
export const CREATE_MISSING = "missing";

/** What the box command prints when a session runs in the box; the box actions read it as "is in use". */
export const IN_USE = "is in use";

/** Whether the process `pid` runs (also one of another user). */
function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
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
    if (/^[1-9][0-9]*$/.test(name) && alive(Number(name))) used = true;
    else await unlink(join(state, SESSIONS_FOLDER, name)).catch(() => undefined);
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
    await writeFile(job, String(process.pid), { mode: 0o600 });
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
    await writeFile(join(state, CREATING_FILE), String(process.pid), { mode: 0o600 });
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
 * The creation mark of the box whose state folder is `state`: `none` without one, `running` while it holds a live
 * pid, `missing` otherwise (a creation failed or was cut off with its daemon, or the box was deleted).
 */
export async function creationMark(state: string): Promise<"none" | "running" | "missing"> {
  let mark: string;
  try {
    mark = (await readFile(join(state, CREATING_FILE), "utf8")).trim();
  } catch {
    return "none";
  }
  return mark !== CREATE_MISSING && alive(Number(mark)) ? "running" : "missing";
}
