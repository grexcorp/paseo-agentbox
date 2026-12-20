import { chmod, lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { logLine, outside, type LogText } from "./log-text";
import { mountable, type ReadOnlyMount } from "./podman-boxes";

/*
 * Paseo's two folders of attachments in box mode (invariant BM28; docs/security.md, "Box mode: the boundary between daemon and boxes"): `uploads`, where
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
 * Each folder as a box mounts it: its device and inode (`<dev>:<ino>`), or null where it is not one a box mounts (a
 * link, no folder, another owner, missing). A box set up with other values than the folders have now mounts what is
 * no longer Paseo's folder.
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
  return { ok: true, id: `${st.dev}:${st.ino}`, mode: st.mode & 0o7777 };
}

/** The mode as a log line writes it: four octal digits. */
const octal = (mode: number) => outside(mode.toString(8).padStart(4, "0"));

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
  const ids: Record<AttachmentFolder, string | null> = { uploads: null, "paseo-attachments": null };
  for (const name of ATTACHMENT_FOLDERS) {
    const folder = join(paseoHome, name);
    let seen = await look(paseoHome, name, uid);
    if (!seen.ok && seen.why === "missing") {
      // Not recursive: Paseo's home is there, and only the folder itself is made.
      await mkdir(folder, { mode: ATTACHMENT_FOLDER_MODE }).catch(() => undefined);
      seen = await look(paseoHome, name, uid);
    }
    if (seen.ok && seen.mode !== ATTACHMENT_FOLDER_MODE) {
      await chmod(folder, ATTACHMENT_FOLDER_MODE).catch(() => undefined);
      seen = await look(paseoHome, name, uid);
    }
    if (!seen.ok || seen.mode !== ATTACHMENT_FOLDER_MODE) {
      const why = seen.ok ? "not to be closed" : seen.why === "missing" ? "not to be made" : seen.why;
      log(logLine`box new: Paseo's ${outside(name)} folder is ${outside(why)}, no box mounts it`);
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
  const ids: Record<AttachmentFolder, string | null> = { uploads: null, "paseo-attachments": null };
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
        ? logLine`${outside(hook)}: Paseo's ${outside(name)} folder had mode ${octal(seen.mode)}, set back to 0300`
        : logLine`${outside(hook)}: Paseo's ${outside(name)} folder has mode ${octal(seen.mode)} and could not be set back to 0300`,
    );
  }
  return ids;
}

/** The folders' identities now, changing nothing. Never throws. */
export async function attachmentIds(paseoHome: string, uid: number | undefined): Promise<AttachmentIds> {
  const [uploads, images] = await Promise.all(ATTACHMENT_FOLDERS.map((name) => look(paseoHome, name, uid)));
  return {
    uploads: uploads?.ok ? uploads.id : null,
    "paseo-attachments": images?.ok ? images.id : null,
  };
}

/** Whether a box set up with the folders `recorded` (null: before it mounted them) mounts them as they are `now`. */
export function sameAttachments(recorded: AttachmentIds | null, now: AttachmentIds): boolean {
  return recorded !== null && ATTACHMENT_FOLDERS.every((name) => recorded[name] === now[name]);
}

/** The identities a box's state keeps, read from its JSON text; null when it is not one. Pure. */
export function attachmentIdsOf(text: string): AttachmentIds | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const ids: Record<AttachmentFolder, string | null> = { uploads: null, "paseo-attachments": null };
    for (const name of ATTACHMENT_FOLDERS) {
      const value = raw[name];
      if (value !== null && (typeof value !== "string" || !/^[0-9]{1,20}:[0-9]{1,20}$/.test(value))) return null;
      ids[name] = value;
    }
    return ids;
  } catch {
    return null;
  }
}
