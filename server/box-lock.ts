import { rmSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CREATE_MISSING, CREATING_FILE } from "../shared/box-record";
import type { BoxOutcome } from "./built-in-boxes";
import { holderOf, holds, SWAP_WORD } from "./lock-reader.mjs";
import { errorCode, logLine, outside } from "./log-text";

/*
 * The lock of a built-in box (spec S5, "What replaces `box-enter`": "Every session holds the box shared; *Set Up
 * Again*, *Stop*, *Delete* take it alone and are refused while a session uses it; a start during such a job is refused").
 * *Set Up Again* takes it only while it swaps the container, not while it builds the image, and a start then waits (B215),
 * as it does for *Restart* and for the stop of an idle box (B48). *Stop* and *Restart* may be forced: then they ask no session and end them all (B47).
 * Two kinds of files in the box's state folder (`boxStateFolder`, server/built-in-boxes.ts), shared by the daemon and
 * every own starter, each a process of its own: `sessions/<pid>`, one per session the own starter holds, and `job`,
 * held by the daemon while one of those jobs runs (with `SWAP_WORD` after it for a swap, a restart or an idle box). Each names its process by pid and start time (`HOLDER`), read by
 * the plugin and the own starter from one source, server/lock-reader.mjs. The own starter writes its session file
 * first and then reads `job`; a job writes `job` first and then reads the session files. Each writes before it
 * reads, so of a start and a job at the same time at least one sees the other and gives way: the job ends in use, the start is
 * refused or, where the job file says `SWAP_WORD`, waits with its session file there until the job file is gone. A forced job does not
 * give way: a start that saw no job goes on beside it (B47). A file whose process is gone
 * counts for nothing (a daemon or starter killed hard leaves it behind, and its pid may later be another process's). A
 * session file is removed only by whom it belongs to, the starter or its watcher, and by *Delete* with data with the
 * whole folder: one that a crash of both, or a starter ended before its watcher ran, left stays until then,
 * or until a starter of its pid writes it anew.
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
export { CREATE_MISSING, CREATING_FILE };
/**
 * A creation pasta refused as too old (B105): as `CREATE_MISSING` for the plugin, but the own starter refuses the
 * start with the sentence naming pasta and its least release.
 */
export const CREATE_PASTA_TOO_OLD = "missing: pasta too old";
/**
 * A creation whose image build failed (B150): as `CREATE_MISSING` for the plugin, but the own starter refuses the start
 * with the sentence that says so and where to build the image.
 */
export const CREATE_IMAGE_FAILED = "missing: image build failed";
/** A creation that built no image as the user never agreed to that (B38): told apart as `CREATE_IMAGE_FAILED` is. */
export const CREATE_NOT_ALLOWED = "missing: image build not allowed yet";
/**
 * A creation for a start whose box ran before and keeps its preview port, which another program holds (B314): told apart as
 * `CREATE_IMAGE_FAILED` is, with that port.
 */
export const createPortTaken = (port: number) => `${CREATE_MISSING}: preview port ${port} taken` as const;
/** That mark in the text of the file, with the port. */
export const CREATE_PORT_TAKEN = /^missing: preview port (\d{1,5}) taken$/;
/**
 * The note of a creation's own `podman run` in a box's state folder: that run's id (`RUN_LABEL`, server/podman-boxes.ts),
 * written before it, gone after the box's creation mark. A creation cut off in between, by the plugin's stop, the daemon's
 * end or the job's limit, leaves it with the container Podman may have made: the next one removes that one first. It also
 * names the preview port people know of the box, as the record names the one of that run, which may be another (B314).
 */
export const RUN_FILE = "run";
/** The marks of a box that is missing, each with its own sentence of the own starter. */
export type MissingMark =
  | typeof CREATE_MISSING
  | typeof CREATE_PASTA_TOO_OLD
  | typeof CREATE_IMAGE_FAILED
  | typeof CREATE_NOT_ALLOWED
  | ReturnType<typeof createPortTaken>;

/**
 * The mark of a box that runs without a network (B154), in its state folder: the own starter writes it as it refuses
 * such a box, and removes it once it finds a network; a box stopped, started or made again has a new one
 * (`networkRenewed`). The box list shows it (`networkLost`).
 */
export const NO_NETWORK_FILE = "no-network";

/** Whether the own starter found the box whose state folder is `state` without a network. Never throws. */
export async function networkLost(state: string): Promise<boolean> {
  return readFile(join(state, NO_NETWORK_FILE)).then(
    () => true,
    () => false,
  );
}

/**
 * The box whose state folder is `state` was stopped or started, so what was said of its network is old. At
 * once, so the job still ends with its Podman step. Never throws.
 */
export function networkRenewed(state: string): void {
  try {
    rmSync(join(state, NO_NETWORK_FILE), { force: true });
  } catch {
    // The mark stays; the next start looks at the network again.
  }
}

/** This daemon as a lock file names it; throws when its start time cannot be read. */
function ownHolder(): string {
  const own = holderOf(process.pid);
  if (own === null) throw Object.assign(new Error("no start time"), { code: "ENOENT" });
  return own;
}

/**
 * Whether a live session holds the box whose state folder is `state`. It removes no file: a starter may be between the
 * open and the write of its own, and the watcher of one that was killed ends the session only while its file is there.
 */
async function inUse(state: string): Promise<boolean> {
  return (await sessionsIn(state)).held;
}

/** The same, and whether the file of a session is there that holds the box no more, as after one that was killed. */
async function sessionsIn(state: string): Promise<{ held: boolean; left: boolean }> {
  let left = false;
  let names: string[];
  try {
    names = await readdir(join(state, SESSIONS_FOLDER));
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { held: false, left };
    throw error;
  }
  for (const name of names) {
    // A file no starter wrote (another name, or one that is no file) counts for nothing; a session that ended between
    // the listing and the read is gone. Any other error of the read throws: the lock is not taken from a session.
    if (!/^[1-9][0-9]*$/.test(name)) continue;
    const content = await readFile(join(state, SESSIONS_FOLDER, name), "utf8").catch((error: unknown) => {
      if (["ENOENT", "EISDIR", "ENOTDIR"].includes(String((error as { code?: unknown }).code))) return "";
      throw error;
    });
    if (!content.startsWith(`${name} `)) continue;
    if (holds(content)) return { held: true, left };
    left = true;
  }
  return { held: false, left };
}

/** How a job ends whose box's lock could not be taken. */
const noLock = (error: unknown): BoxOutcome => ({
  kind: "failed",
  failure: "cannotStart",
  reason: logLine`the box's lock: ${outside(errorCode(error) ?? "error")}`,
});

/**
 * How a job on the box whose state folder is `state` ends for a session that holds the box now, null while none does.
 * Only a look that takes nothing: a session may begin right after it. Never throws.
 */
export async function sessionHolds(state: string): Promise<BoxOutcome | null> {
  try {
    return (await inUse(state)) ? { kind: "inUse" } : null;
  } catch (error) {
    return noLock(error);
  }
}

/**
 * The sessions of the box whose state folder is `state` at a look: whether one holds it now, and when one last began or
 * ended, by the time of their folder (0 without one), which also tells of those between two looks. `left`: the file of one
 * that was killed is still there, and changes that time once more when it goes. Null when that can't be read. Never throws.
 */
export async function sessionsOf(state: string): Promise<{ held: boolean; last: number; left: boolean } | null> {
  try {
    // Read first: a session that comes after it is held, or gone and seen by the next look.
    const last = await stat(join(state, SESSIONS_FOLDER)).then(
      ({ mtimeMs }) => mtimeMs,
      (error: unknown) => {
        if (errorCode(error) === "ENOENT") return 0;
        throw error;
      },
    );
    return { ...(await sessionsIn(state)), last };
  } catch {
    return null;
  }
}

/**
 * Runs `work` with the box whose state folder is `state` held alone: `inUse` while a session holds it, and no session
 * starts while `work` runs: with `starts` `wait` one waits until it has ended, else it is refused. The job file goes
 * once `work` ends, also when it removed the whole state folder. A lock that cannot be taken runs nothing (failed,
 * `cannotStart`). With `sessions` `end` the sessions that hold the box are not asked: `work` ends them with the box
 * (B47). One of them that had read the job file before it was there may still start the box: `work` looks for that. Never
 * throws when `work` does not.
 */
export async function aloneOnBox(
  state: string,
  work: () => Promise<BoxOutcome>,
  { starts = "refused", sessions = "keep" }: { starts?: "refused" | "wait"; sessions?: "keep" | "end" } = {},
): Promise<BoxOutcome> {
  const job = join(state, JOB_FILE);
  try {
    await mkdir(state, { recursive: true, mode: 0o700 });
    await writeFile(job, ownHolder() + (starts === "wait" ? SWAP_WORD : ""), { mode: 0o600 });
  } catch (error) {
    return noLock(error);
  }
  try {
    return (sessions === "keep" ? await sessionHolds(state) : null) ?? (await work());
  } finally {
    await rm(job, { force: true }).catch(() => undefined);
  }
}

/**
 * Marks the box whose state folder is `state` as being created by this daemon; null once marked, else why not (the
 * creation then runs nothing). Written before the job runs, so a start that finds no box record waits for it.
 */
export async function markCreating(state: string): Promise<BoxOutcome | null> {
  try {
    await mkdir(state, { recursive: true, mode: 0o700 });
    await writeFile(join(state, CREATING_FILE), ownHolder(), { mode: 0o600 });
    return null;
  } catch (error) {
    return {
      kind: "failed",
      failure: "cannotStart",
      reason: logLine`the box's creation mark: ${outside(errorCode(error) ?? "error")}`,
    };
  }
}

/**
 * Ends the creation mark of the box whose state folder is `state` at the end of its job: gone when the box was made
 * (`made`); else `missing` (`CREATE_MISSING`, or a mark that says why), so the starters waiting refuse and the next start creates it again, but only while
 * the mark is still there: a creation that ran its box (`boxRuns`) and failed after that leaves the box to start.
 * Never throws.
 */
export async function endCreating(state: string, made: boolean, missing: MissingMark = CREATE_MISSING): Promise<void> {
  const file = join(state, CREATING_FILE);
  if (made) return boxRuns(state);
  try {
    await readFile(file);
  } catch {
    return;
  }
  await writeFile(file, missing, { mode: 0o600 }).catch(() => undefined);
}

/**
 * The box whose state folder is `state` runs (made or set up again): its marks go, the note of its run last, as a
 * creation cut off that leaves the mark needs it. Never throws.
 */
export async function boxRuns(state: string): Promise<void> {
  for (const file of [CREATING_FILE, RUN_FILE]) await rm(join(state, file), { force: true }).catch(() => undefined);
  networkRenewed(state);
}

/**
 * The box whose state folder is `state` is gone (deleted without its data, or its *Set Up Again* ended with neither the
 * new container nor the old one, or a neutral box not created while the image build failed): the next start creates it
 * again, and the own starter says why (`mark`). Never throws.
 */
export async function markMissing(state: string, mark: MissingMark = CREATE_MISSING): Promise<void> {
  try {
    await mkdir(state, { recursive: true, mode: 0o700 });
    await writeFile(join(state, CREATING_FILE), mark, { mode: 0o600 });
  } catch {
    // Without the mark the starter finds no box to start and says so.
  }
}

/**
 * The creation mark of the box whose state folder is `state`: `none` without one, `running` while it names a live
 * process (`holds`), `missing` otherwise (a creation failed or was cut off with its daemon, also one whose pid another
 * process has now, or the box was deleted): never "made", also when it was cut off after its `podman run`, as the next one
 * removes what that left (`RUN_FILE`).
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
