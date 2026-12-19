import { constants } from "node:fs";
import { access, lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, posix } from "node:path";

/*
 * The one module that decides whether the plugin may start a program (invariant B25). `server/child-run.ts` asks it
 * before each start; nothing else judges a program's rights. The rule: the program file and every folder above it
 * belong to root or the daemon's user and are not writable by group or others; a folder others may write counts only
 * with the sticky bit and owned by root (such as /tmp). It holds along the path as written (a symlink in the last part
 * not followed: its owner counts, its mode means nothing) and along the path after resolving symlinks, the file
 * included, which has to be a regular file. For a bare name, the plugin looks it up on PATH itself like execvp (the
 * first entry with an executable regular file of that name), and every PATH folder searched before the match is
 * checked as a folder; an empty or relative entry before it is refused. Anything a stat call refuses is a refusal
 * with its error code; only a program that is not there is no refusal, it cannot start as before.
 */

/** Why a program is refused, in the fixed words the daemon log gives after the path. */
export const REFUSAL = Object.freeze({
  otherUser: "belongs to another user",
  writable: "is writable by group or others",
  notRegular: "is not a regular file",
  notAbsoluteEntry: "is not an absolute PATH entry",
  ownerUnknown: "owner cannot be checked on this system",
} as const);

/** The refusal of a part a stat call refused, with its error code when that is a plain word. */
export function cannotBeChecked(code: string): string {
  return `cannot be checked (${/^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : "unknown"})`;
}

/** What is to be started: an absolute path, or a bare name looked up on `pathValue`. */
export interface ProgramRequest {
  program: string;
  /** The PATH a bare name is looked up on; unset, a bare name is found nowhere. */
  pathValue?: string;
  /** The daemon's user ID (`process.getuid()`); without one every program is refused. */
  uid: number | undefined;
}

/** The answer: the absolute path to start, a refusal naming the part and why, or a program that is not there. */
export type ProgramCheck =
  | { ok: true; path: string }
  | { ok: false; kind: "refused"; path: string; reason: string }
  | { ok: false; kind: "notFound"; code: string };

/** The facts of one path part, or the code its stat call failed with. */
export type PartFacts =
  | { ok: true; type: "file" | "directory" | "symlink" | "other"; uid: number; mode: number }
  | { ok: false; code: string };

/** Where the facts come from: the disk (`diskFacts`), or a file system in memory in tests. */
export interface FileFacts {
  /** The facts of `path`, symlinks followed. */
  stat(path: string): Promise<PartFacts>;
  /** The facts of `path`, a symlink in its last part not followed. */
  lstat(path: string): Promise<PartFacts>;
  realpath(path: string): Promise<{ ok: true; path: string } | { ok: false; code: string }>;
  /** Whether the daemon may execute `path` (execvp's test). */
  executable(path: string): Promise<boolean>;
}

/** Refused, or ok to go on. */
type Verdict = { ok: true } | { ok: false; check: ProgramCheck };

const OK: Verdict = { ok: true };
const refuse = (path: string, reason: string): Verdict => ({
  ok: false,
  check: { ok: false, kind: "refused", path, reason },
});
const notFound = (code: string): Verdict => ({ ok: false, check: { ok: false, kind: "notFound", code } });
/** A code that says the part is not there (or a part above it is no folder): nothing there to start. */
const absent = (code: string) => code === "ENOENT" || code === "ENOTDIR";

/** Whether `uid` may own a part: root or the daemon's user. */
const ownerOk = (owner: number, uid: number) => owner === 0 || owner === uid;

/** The rule for one folder: owner, and no write for group or others unless sticky and root's. */
function judgeFolder(path: string, facts: Extract<PartFacts, { ok: true }>, uid: number): Verdict {
  if (!ownerOk(facts.uid, uid)) return refuse(path, REFUSAL.otherUser);
  if ((facts.mode & 0o022) !== 0 && !((facts.mode & 0o1000) !== 0 && facts.uid === 0))
    return refuse(path, REFUSAL.writable);
  return OK;
}

/** The rule for the program file: a regular file, its owner, and no write for group or others. */
function judgeFile(path: string, facts: Extract<PartFacts, { ok: true }>, uid: number): Verdict {
  if (facts.type !== "file") return refuse(path, REFUSAL.notRegular);
  if (!ownerOk(facts.uid, uid)) return refuse(path, REFUSAL.otherUser);
  if ((facts.mode & 0o022) !== 0) return refuse(path, REFUSAL.writable);
  return OK;
}

/** `/`, `/a`, `/a/b` for `/a/b`, top-down. */
function prefixes(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  return ["/", ...parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`)];
}

/**
 * Every folder in `folders` (top-down), each followed if it is a symlink, by the folder rule. A folder that is not
 * there ends the walk as `missing` gives it: no folder below it can be there either.
 */
async function checkFolders(
  folders: readonly string[],
  uid: number,
  facts: FileFacts,
  missing: (code: string) => Verdict,
) {
  for (const folder of folders) {
    const part = await facts.stat(folder);
    if (!part.ok) return absent(part.code) ? missing(part.code) : refuse(folder, cannotBeChecked(part.code));
    if (part.type !== "directory") return missing("ENOTDIR");
    const verdict = judgeFolder(folder, part, uid);
    if (!verdict.ok) return verdict;
  }
  return OK;
}

/**
 * A PATH folder searched before the match: the folders as written and after resolving symlinks. One that is not
 * there holds nothing to start, and its folders above it were safe, so nobody else can make it.
 */
async function checkSearchedFolder(folder: string, uid: number, facts: FileFacts): Promise<Verdict> {
  const written = await checkFolders(prefixes(folder), uid, facts, () => OK);
  if (!written.ok) return written;
  const real = await facts.realpath(folder);
  if (!real.ok) return absent(real.code) ? OK : refuse(folder, cannotBeChecked(real.code));
  return checkFolders(prefixes(real.path), uid, facts, () => OK);
}

/** The program at the absolute `path`: its folders and its last part as written, then every part resolved. */
async function checkFile(path: string, uid: number, facts: FileFacts): Promise<Verdict> {
  const written = prefixes(path);
  const folders = await checkFolders(written.slice(0, -1), uid, facts, notFound);
  if (!folders.ok) return folders;
  const last = await facts.lstat(path);
  if (!last.ok) return absent(last.code) ? notFound(last.code) : refuse(path, cannotBeChecked(last.code));
  // A symlink's own mode means nothing; who owns it can still replace it in a sticky folder.
  if (last.type === "symlink" && !ownerOk(last.uid, uid)) return refuse(path, REFUSAL.otherUser);
  const real = await facts.realpath(path);
  if (!real.ok) return absent(real.code) ? notFound(real.code) : refuse(path, cannotBeChecked(real.code));
  const resolved = prefixes(real.path);
  const realFolders = await checkFolders(resolved.slice(0, -1), uid, facts, notFound);
  if (!realFolders.ok) return realFolders;
  const file = await facts.stat(real.path);
  if (!file.ok) return absent(file.code) ? notFound(file.code) : refuse(real.path, cannotBeChecked(file.code));
  return judgeFile(real.path, file, uid);
}

/** Whether `name` names a program on PATH: no folder, not empty. */
const bareName = (name: string) => name !== "" && !name.includes("/") && name !== "." && name !== "..";

/**
 * Decides whether `request.program` may be started, and which absolute path to start (for a bare name the one the
 * lookup found, never the name). Never throws: a failing fact reader is a refusal or a program that is not there.
 */
export async function checkProgram(request: ProgramRequest, facts: FileFacts = diskFacts): Promise<ProgramCheck> {
  const { program, uid } = request;
  if (uid === undefined || !Number.isSafeInteger(uid) || uid < 0)
    return { ok: false, kind: "refused", path: program, reason: REFUSAL.ownerUnknown };
  if (isAbsolute(program)) {
    const verdict = await checkFile(program, uid, facts);
    return verdict.ok ? { ok: true, path: program } : verdict.check;
  }
  if (!bareName(program) || request.pathValue === undefined) return { ok: false, kind: "notFound", code: "ENOENT" };
  for (const entry of request.pathValue.split(":")) {
    if (!isAbsolute(entry)) return { ok: false, kind: "refused", path: entry, reason: REFUSAL.notAbsoluteEntry };
    const candidate = posix.join(entry, program);
    const found = await facts.stat(candidate);
    if (found.ok && found.type === "file" && (await facts.executable(candidate))) {
      const verdict = await checkFile(candidate, uid, facts);
      return verdict.ok ? { ok: true, path: candidate } : verdict.check;
    }
    const verdict = await checkSearchedFolder(entry, uid, facts);
    if (!verdict.ok) return verdict.check;
  }
  return { ok: false, kind: "notFound", code: "ENOENT" };
}

/** The code of a failed fs call, or `unknown`. */
const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unknown";
};

const typeOf = (s: import("node:fs").Stats): Extract<PartFacts, { ok: true }>["type"] =>
  s.isFile() ? "file" : s.isDirectory() ? "directory" : s.isSymbolicLink() ? "symlink" : "other";

const partFacts = async (read: () => Promise<import("node:fs").Stats>): Promise<PartFacts> => {
  try {
    const s = await read();
    return { ok: true, type: typeOf(s), uid: s.uid, mode: s.mode & 0o7777 };
  } catch (error) {
    return { ok: false, code: codeOf(error) };
  }
};

/** The facts on the disk, by stat calls; never throws. */
export const diskFacts: FileFacts = {
  stat: (path) => partFacts(() => stat(path)),
  lstat: (path) => partFacts(() => lstat(path)),
  realpath: async (path) => {
    try {
      return { ok: true, path: await realpath(path) };
    } catch (error) {
      return { ok: false, code: codeOf(error) };
    }
  },
  executable: async (path) => {
    try {
      await access(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
};
