import { mkdir, readdir, rm, unlink, writeFile } from "node:fs/promises";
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
