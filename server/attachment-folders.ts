import { chmod, lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { logLine, outside, type LogText } from "./log-text";
import { mountable, type ReadOnlyMount } from "./podman-boxes";

/*
 * Paseo's folders of attachments. Outside box mode only `uploads`, which no box can list (`closeUploads`, invariant
 * B29). In box mode both (invariant BM28; docs/security.md, "Box mode: the boundary between daemon and boxes"): `uploads`, where
 * Paseo keeps every file attached in the app and hands an agent its path (`uploads/upload_<UUID>/<name>`), and
 * `paseo-attachments`, where it writes an image for Codex (and for pi and omp with a model without image input) as
 * `<sha256>.<ext>` and hands the agent that path. Every built-in box mounts both read-only on their own paths, each
 * folder with mode 0300 exactly: the daemon, their owner, writes and enters them, and a box, which has the daemon's uid
 * on disk but no capability, no write on a read-only mount and no user namespace of its own (B31), opens a file only by
 * its path and lists nothing. Paseo writes its images only into a folder of the daemon closed to group and others
 * (`provider-image-output.js`, `(stats.mode & 0o077) !== 0`), so 0300, never 0311 or 0711. Nothing else of
 * `PASEO_HOME` and never `PASEO_HOME` itself is mounted.
 */

/** The two folders, by their name in `PASEO_HOME`. */
export const ATTACHMENT_FOLDERS = Object.freeze(["uploads", "paseo-attachments"] as const);
export type AttachmentFolder = (typeof ATTACHMENT_FOLDERS)[number];

/** Their mode: write and enter for the daemon, nothing for group and others, no read (no list) for anyone. */
export const ATTACHMENT_FOLDER_MODE = 0o300;

/**
 * Each folder as a box mounts it: its inode (as a string), or null where it is not one a box mounts (a link, no
 * folder, another owner, missing). A box set up with other values than the folders have now mounts what is no longer
 * Paseo's folder: while it runs its mount keeps the old folder, so the new one cannot get the same inode. The device
 * is left out, as some file systems (btrfs, device mapper) number it anew at each boot.
 */
export type AttachmentIds = Readonly<Record<AttachmentFolder, string | null>>;

/** What one folder is now. */
type Seen = { ok: true; id: string; mode: number } | { ok: false; why: "missing" | Why };
type Why = "a link" | "no folder" | "another owner's" | "reached through a link" | "not readable";

/** The folder `name` of `paseoHome` as the daemon `uid` finds it, changing nothing. Never throws. */
async function look(paseoHome: string, name: AttachmentFolder, uid: number | undefined): Promise<Seen> {
  const folder = join(paseoHome, name);
  let st;
  try {
    st = await lstat(folder);
  } catch (error) {
    return { ok: false, why: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "not readable" };
  }
  if (st.isSymbolicLink()) return { ok: false, why: "a link" };
  if (!st.isDirectory()) return { ok: false, why: "no folder" };
  if (st.uid !== uid) return { ok: false, why: "another owner's" };
  const real = await realpath(folder).catch(() => null);
  if (!mountable(folder) || real !== folder) return { ok: false, why: "reached through a link" };
  return { ok: true, id: String(st.ino), mode: st.mode & 0o7777 };
}

/** `look`, with the folder made with `mode` first when it is missing. */
async function lookOrMake(
  paseoHome: string,
  name: AttachmentFolder,
  uid: number | undefined,
  mode: number,
): Promise<Seen> {
  const seen = await look(paseoHome, name, uid);
  if (seen.ok || seen.why !== "missing") return seen;
  // Not recursive: Paseo's home is there, and only the folder itself is made.
  await mkdir(join(paseoHome, name), { mode }).catch(() => undefined);
  return look(paseoHome, name, uid);
}

/** The log line of a folder no box mounts, for what was seen there last. */
function notMounted(hook: string, name: AttachmentFolder, seen: Seen): LogText {
  const why = seen.ok ? "not to be closed" : seen.why === "missing" ? "not to be made" : seen.why;
  return logLine`${outside(hook)}: Paseo's ${outside(name)} folder is ${outside(why)}, no box mounts it`;
}

/** A mode as a log line writes it: four octal digits. */
export const octalMode = (mode: number): string => mode.toString(8).padStart(4, "0");
const octal = (mode: number) => outside(octalMode(mode));

/** No folder a box mounts. */
const noIds = (): Record<AttachmentFolder, string | null> => ({ uploads: null, "paseo-attachments": null });

export interface AttachmentFoldersOptions {
  /** Paseo's home: `PASEO_HOME`, else Paseo's default. */
  paseoHome: string;
  /** The daemon's uid, the folders' owner. */
  uid: number | undefined;
  log: (line: LogText) => void;
}

/**
 * At Create Box and Set Up Again in box mode: each folder made when it is missing and set to mode 0300 exactly, then
 * mounted read-only on its own path. A link, no folder or another owner's folder is neither followed nor changed nor
 * mounted, with one log line. Ends with the mounts and the folders' identities, which the box's state keeps.
 */
export async function prepareAttachmentFolders(
  options: AttachmentFoldersOptions,
): Promise<{ mounts: ReadOnlyMount[]; ids: AttachmentIds }> {
  const { paseoHome, uid, log } = options;
  const mounts: ReadOnlyMount[] = [];
  const ids = noIds();
  for (const name of ATTACHMENT_FOLDERS) {
    const folder = join(paseoHome, name);
    let seen = await lookOrMake(paseoHome, name, uid, ATTACHMENT_FOLDER_MODE);
    if (seen.ok && seen.mode !== ATTACHMENT_FOLDER_MODE) {
      await chmod(folder, ATTACHMENT_FOLDER_MODE).catch(() => undefined);
      seen = await look(paseoHome, name, uid);
    }
    if (!seen.ok || seen.mode !== ATTACHMENT_FOLDER_MODE) {
      log(notMounted("box new", name, seen));
      continue;
    }
    mounts.push({ source: folder, target: folder });
    ids[name] = seen.id;
  }
  return { mounts, ids };
}

/**
 * Before each start behind the wrap in box mode: a folder whose mode is not 0300 gets it back, with a log line; one
 * that is a link, no folder or another owner's is left as it is, with a log line. Ends with the folders' identities
 * now. Never throws.
 */
export async function checkAttachmentFolders(options: AttachmentFoldersOptions, hook: string): Promise<AttachmentIds> {
  const { paseoHome, uid, log } = options;
  const ids = noIds();
  for (const name of ATTACHMENT_FOLDERS) {
    const seen = await look(paseoHome, name, uid);
    if (!seen.ok) {
      log(logLine`${outside(hook)}: Paseo's ${outside(name)} folder is ${outside(seen.why)}`);
      continue;
    }
    ids[name] = seen.id;
    if (seen.mode === ATTACHMENT_FOLDER_MODE) continue;
    const reset = await chmod(join(paseoHome, name), ATTACHMENT_FOLDER_MODE).then(
      () => true,
      () => false,
    );
    log(
      reset
        ? logLine`${outside(hook)}: Paseo's ${outside(name)} folder had mode ${octal(seen.mode)}, set back to ${octal(ATTACHMENT_FOLDER_MODE)}`
        : logLine`${outside(hook)}: Paseo's ${outside(name)} folder has mode ${octal(seen.mode)} and could not be set back to ${octal(ATTACHMENT_FOLDER_MODE)}`,
    );
  }
  return ids;
}

/** What group and others lose on `uploads` outside box mode: the list. */
const OTHERS_READ = 0o044;
/** What of it lets a box list `uploads`: a box is neither the folder's owner nor in its group. */
const BOXES_READ = 0o004;

/**
 * Outside box mode, when a box is made or set up again (`make`): Paseo's `uploads` as the box mounts it, made when it
 * is missing (Paseo makes it only with the first file attached, too late for the box), or null with a log line where it
 * is a link, no folder or another owner's, which is left as it is. Before each start only the look, with the same line,
 * and none where it is missing. A box reads there as another user than the daemon, so with the list taken from group and
 * others it opens a file only by its path, as in box mode. Nothing else of the mode changes: the daemon, its owner,
 * still lists it, and what Paseo closed stays closed. `paseo-attachments` is not mounted: Paseo keeps it at 0700, so no
 * box could read there. Never throws.
 */
export async function closeUploads(
  options: AttachmentFoldersOptions,
  hook: string,
  make = false,
): Promise<string | null> {
  const { paseoHome, uid, log } = options;
  const folder = join(paseoHome, "uploads");
  let seen = make ? await lookOrMake(paseoHome, "uploads", uid, 0o711) : await look(paseoHome, "uploads", uid);
  if (seen.ok && listable(seen)) {
    await chmod(folder, seen.mode & ~OTHERS_READ).catch(() => undefined);
    // Looked at again: a file system may take the call and keep its mode.
    seen = await look(paseoHome, "uploads", uid);
    if (seen.ok && (seen.mode & BOXES_READ) !== 0)
      log(logLine`${outside(hook)}: Paseo's uploads folder keeps mode ${octal(seen.mode)}, so every box can list it`);
  }
  if (seen.ok) return folder;
  if (make) log(notMounted(hook, "uploads", seen));
  else if (seen.why !== "missing") log(logLine`${outside(hook)}: Paseo's uploads folder is ${outside(seen.why)}`);
  return null;
}

const listable = (seen: { mode: number }): boolean => (seen.mode & OTHERS_READ) !== 0;

/** The folders' identities now, changing nothing. Never throws. */
export async function attachmentIds(options: Omit<AttachmentFoldersOptions, "log">): Promise<AttachmentIds> {
  const ids = noIds();
  for (const name of ATTACHMENT_FOLDERS) {
    const seen = await look(options.paseoHome, name, options.uid);
    if (seen.ok) ids[name] = seen.id;
  }
  return ids;
}

/** Whether a box set up with the folders `recorded` (null: before it mounted them) mounts them as they are `now`. */
export function sameAttachments(recorded: AttachmentIds | null, now: AttachmentIds): boolean {
  return recorded !== null && ATTACHMENT_FOLDERS.every((name) => recorded[name] === now[name]);
}

/** The identities a box's state keeps, read from its JSON text; null when it is not one. Pure. */
export function attachmentIdsOf(text: string): AttachmentIds | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const ids = noIds();
    for (const name of ATTACHMENT_FOLDERS) {
      const value = raw[name];
      if (value !== null && (typeof value !== "string" || !/^[0-9]{1,20}$/.test(value))) return null;
      ids[name] = value;
    }
    return ids;
  } catch {
    return null;
  }
}
