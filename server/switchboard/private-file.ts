// How the part reads its own files in `<data dir>/switchboard/` (the keys, the thread counts): only a real folder and
// real files of the plugin's user that no one else can open. Writes go through `DataFolder`, which makes them so.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { storeError } from "./texts";

/**
 * Checks that `dir` is a real folder of `uid`, or does not exist (false). Refuses a symlink, anything
 * but a folder, a folder of another user and, with `strict`, one others can open.
 */
export async function checkFolder(dir: string, uid: number | undefined, strict: boolean): Promise<boolean> {
  let st;
  try {
    st = await lstat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw storeError.notAFolder(dir);
  if (uid !== undefined && st.uid !== uid) throw storeError.otherUser(dir, st.uid);
  if (strict && (st.mode & 0o077) !== 0) throw storeError.openToOthers(dir);
  return true;
}

/**
 * Reads a file of `uid`, null when it does not exist. Refuses a symlink, anything but a plain file (opened
 * without blocking, so a FIFO is refused rather than waited on), a file of another user, one others can open,
 * and one larger than `maxBytes` (with `tooLarge`, malformed unless the caller names another): before reading it
 * by its size, and while reading it by what it holds, so a file that grows after the size check is read no further
 * than `maxBytes` and one byte. The caller checks the content.
 */
export async function readPrivateFile(
  path: string,
  uid: number | undefined,
  maxBytes: number,
  tooLarge: (path: string) => Error = storeError.malformed,
): Promise<string | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") throw storeError.symlink(path);
    throw error;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw storeError.notAFile(path);
    if (uid !== undefined && st.uid !== uid) throw storeError.otherUser(path, st.uid);
    if ((st.mode & 0o077) !== 0) throw storeError.openToOthers(path);
    if (st.size > maxBytes) throw tooLarge(path);
    // At most the limit and one byte (`end` counts the byte it names), so a file that grew since the check shows it.
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of handle.createReadStream({ start: 0, end: maxBytes, autoClose: false })) {
      chunks.push(chunk as Buffer);
      length += (chunk as Buffer).length;
    }
    if (length > maxBytes) throw tooLarge(path);
    return Buffer.concat(chunks, length).toString("utf8");
  } finally {
    await handle.close();
  }
}
