import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import type { Login } from "../shared/sign-in";
import { errorCode } from "./log-text";

/*
 * Whether Claude Code and Codex are signed in in a box (B294), told by one thing alone: whether the file each keeps its
 * login in stands in the box's home. The file is never opened, and neither its size nor its age leaves this module. The
 * box writes that home, so the way there is opened folder by folder and never through a link, and the answer is only a
 * hint for the user: nothing may ever be allowed or refused by it.
 */

/** Where each keeps its login, below the box's home. */
const LOGINS = {
  claude: [".claude", ".credentials.json"],
  codex: [".codex", "auth.json"],
} as const;

/** Opens only the place itself, whatever its rights are: the box's folders may let others pass but not read. */
const O_PATH = 0o10000000;
/** Opens a folder, never a link to one. */
const FOLDER = O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW;

/** What stands in one home; `home` tells it from every other, null when that can't be told. */
export interface SignedIn {
  home: string | null;
  claude: Login;
  codex: Login;
}

/** Whether each has a login in the box home `home`. Never throws. */
export async function signedIn(home: string): Promise<SignedIn> {
  let at: FileHandle;
  try {
    at = await open(home, FOLDER);
  } catch (error) {
    const none = missing(error) ? "missing" : "unknown";
    return { home: null, claude: none, codex: none };
  }
  try {
    const st = await at.stat({ bigint: true }).catch(() => null);
    const [claude, codex] = await Promise.all([login(at, LOGINS.claude), login(at, LOGINS.codex)]);
    return { home: st === null ? null : `${st.ino}-${st.birthtimeNs}`, claude, codex };
  } finally {
    await at.close().catch(() => undefined);
  }
}

async function login(home: FileHandle, [folder, file]: readonly [string, string]): Promise<Login> {
  let at: FileHandle | null = null;
  try {
    at = await open(`/proc/self/fd/${home.fd}/${folder}`, FOLDER);
    const st = await lstat(`/proc/self/fd/${at.fd}/${file}`);
    // An empty file holds no login; anything but a file was not put there by the tool.
    return !st.isFile() ? "unknown" : st.size === 0 ? "missing" : "there";
  } catch (error) {
    return missing(error) ? "missing" : "unknown";
  } finally {
    await at?.close().catch(() => undefined);
  }
}

const missing = (error: unknown): boolean => errorCode(error) === "ENOENT";
