import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type { ProjectOwner } from "../shared/project-owner";
import type { DataFolder } from "./data-dir";
import { errorCode } from "./log-text";

/*
 * Whose a project's files are outside box mode (B52). Creating a box gives them to the box's user and *Take Project Back*
 * gives them back (`server/built-in-boxes.ts`), each with one recursive `chown` that may end halfway: then neither the
 * project folder's own owner nor anything else on the disk says so. So a note per project folder says what was begun:
 * `giving` before the files are given to a box, `given` once that ended well, `takingBack` before they are given back;
 * it goes once that ended well. It lies beside the boxes' folders and not in one: *Delete Box* with data removes those,
 * and the files stay the box's. A note that can't be read says as little as one of a change cut off.
 */

/** The folder of the notes in the plugin's data folder. */
export const OWNERS_FOLDER = "project-owners";

const noteSchema = z.object({ project: z.string(), files: z.enum(["giving", "given", "takingBack"]) }).strict();
/** What was done to a project's files last; `unread` for a note that is there and says nothing. */
export type OwnerNote = z.output<typeof noteSchema>["files"] | "unread";

/** The note a file of the folder holds, null when it says nothing. */
function noteOf(text: string): z.output<typeof noteSchema> | null {
  try {
    return noteSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export class ProjectOwners {
  constructor(
    private readonly data: DataFolder,
    /** The user id a folder belongs to; replaced in tests, which have one user only. */
    private readonly ownerOf: (folder: string) => Promise<number> = async (folder) => (await lstat(folder)).uid,
  ) {}

  private path(project: string): string {
    return join(this.data.dir, OWNERS_FOLDER, `${createHash("sha256").update(project).digest("hex")}.json`);
  }

  /** What was done to the files of the project folder `project` last, null when the plugin knows of nothing. Never throws. */
  async note(project: string): Promise<OwnerNote | null> {
    let text: string;
    try {
      text = await readFile(this.path(project), "utf8");
    } catch (error) {
      return errorCode(error) === "ENOENT" ? null : "unread";
    }
    const note = noteOf(text);
    return note?.project === project ? note.files : "unread";
  }

  /** Notes what is about to be done to the project's files, or that they are the box's now. */
  write(project: string, files: Exclude<OwnerNote, "unread">): Promise<void> {
    return this.data.write(this.path(project), `${JSON.stringify({ project, files })}\n`, 0o600);
  }

  /**
   * Before the files of `project` are given back: a project folder above it that is its box's is so no longer whole, so
   * its note stops saying so, and the next *Create Box* there gives all of it anew. Throws when the notes can't be read
   * or written.
   */
  async notWholeAbove(project: string): Promise<void> {
    for (const above of await this.notesAbove(project))
      if (above.files === "given" && !(await this.isMine(above.project).catch(() => false)))
        await this.write(above.project, "giving");
  }

  /** Whether a change of owner of a folder above `project` was cut off, which may have ended in the middle of it. */
  async cutOffAbove(project: string): Promise<boolean> {
    return (await this.notesAbove(project)).some(({ files }) => files !== "given");
  }

  /** The notes of the project folders `project` lies in. Throws when the folder of the notes can't be read. */
  private async notesAbove(project: string): Promise<Array<z.output<typeof noteSchema>>> {
    const folder = join(this.data.dir, OWNERS_FOLDER);
    const names = await readdir(folder).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    });
    const notes = await Promise.all(
      names.map(async (name) => noteOf(await readFile(join(folder, name), "utf8").catch(() => ""))),
    );
    return notes.flatMap((note) => (note !== null && project.startsWith(`${note.project}/`) ? [note] : []));
  }

  /** Nothing more to say of the project's files. */
  clear(project: string): Promise<void> {
    return this.data.remove(this.path(project));
  }

  /** Whether the folder `folder` itself is the daemon user's; throws when it can't be looked at. */
  async isMine(folder: string): Promise<boolean> {
    return (await this.ownerOf(folder)) === process.getuid?.();
  }

  /**
   * Whose the files of the project folder `project` are: `yours`, the `box`'s, `partly` while a change of owner did not
   * come to its end, and `other` for a folder that is someone else's with nothing that says why. `home` is the home of
   * the box a record gives to this project, null without one: a box made before these notes were kept has none, but its
   * home and its project folder have the same owner. Never throws; a folder that can't be looked at is `partly` with a
   * note, else `yours`, as there is nothing to say of one that is gone.
   */
  async of(project: string, home: string | null): Promise<ProjectOwner> {
    const note = await this.note(project);
    if (note !== null && note !== "given") return "partly";
    let owner: number;
    try {
      owner = await this.ownerOf(project);
    } catch {
      return "yours";
    }
    // Also with a note: who runs the command of docs/setup.md took the files back by hand.
    if (owner === process.getuid?.()) return "yours";
    if (note === "given") return "box";
    const same = home !== null && (await this.ownerOf(home).catch(() => null)) === owner;
    return same ? "box" : "other";
  }
}

/**
 * Whether a `chown`, or the `chgrp` that goes before one, runs on this computer that names a path `meets` says yes to: one of the plugin's goes on alone when
 * the daemon was killed meanwhile, and would work against the next. True also when nobody can tell. `proc` is replaced
 * in tests. Never throws.
 */
export async function chownRuns(meets: (path: string) => boolean, proc = "/proc"): Promise<boolean> {
  let pids: string[];
  try {
    pids = (await readdir(proc)).filter((name) => /^\d+$/.test(name));
  } catch {
    return true;
  }
  for (const pid of pids) {
    // A process that ended meanwhile has none.
    const args = (await readFile(join(proc, pid, "cmdline"), "utf8").catch(() => "")).split("\0");
    const chown = args.findIndex((arg) => ["chown", "chgrp"].includes(basename(arg)));
    if (chown !== -1 && args.slice(chown + 1).some((arg) => arg.startsWith("/") && meets(arg))) return true;
  }
  return false;
}
