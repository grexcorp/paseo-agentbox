import { constants } from "node:fs";
import { access, lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, posix } from "node:path";

/*
 * The one module that decides whether the plugin may start a program (invariant B26). `server/child-run.ts` asks it
 * before each start; nothing else judges a program's rights, nor those of the files a login shell runs at
 * its start (`checkStartFile`). The rule: the program file and every folder above it
 * belong to root or the daemon's user and are not writable by group or others; a folder others may write counts only
 * with the sticky bit and owned by root (such as /tmp). It holds along the path as written (a symlink in the last part
 * not followed: its owner counts, its mode means nothing) and along the path after resolving symlinks, the file
 * included, which has to be a regular file; a symlink among the folders as written has to belong to root or the
 * daemon's user too. The answer is the resolved path, the one checked, so the start follows no link again. Every
 * folder of the PATH the program gets is checked first, for an absolute path and a bare name alike: the program
 * searches the whole PATH itself (`#!/usr/bin/env node`), so what it can find
 * there lies in checked folders. An entry itself is held to a stricter rule (no sticky exception), one that is not
 * there passes only when nobody else can make it, and an empty or relative entry anywhere is refused. A bare name the plugin then looks
 * up on that PATH itself like execvp (the first entry with an executable regular file of that name). Anything a stat
 * call refuses is a refusal with its error code; only a program that is not there is no refusal, it cannot start as
 * before.
 *
 * In a user namespace (box mode: the daemon runs in the host user's rootless namespace as the box's uid, PN07) a stat
 * call gives each owner as the namespace sees it, so the module reads the namespace's uid map and judges by the owner
 * on the host. The namespace's root (the host user who made it) stands in for root, sticky exception included, and
 * the daemon's user stays one as before; an owner the map leaves out (root of the host or another user of it, which
 * the namespace cannot tell apart, all shown as the overflow uid) may own a part too, but only one neither group nor
 * others may write, the sticky bit no exception; any other uid of the map is another user. Without a namespace (the identity map, or no map on this system) the rule above
 * holds unchanged.
 */

/** Why a program is refused, in the fixed words the daemon log gives after the path. */
export const REFUSAL = Object.freeze({
  otherUser: "belongs to another user",
  writable: "is writable by group or others",
  notRegular: "is not a regular file",
  notAbsoluteEntry: "is not an absolute PATH entry",
  ownerUnknown: "owner cannot be checked on this system",
} as const);

/** How the refusal of a part a stat call refused begins (`cannotBeChecked`). */
export const NOT_CHECKED = "cannot be checked";

/** The refusal of a part a stat call refused, with its error code when that is a plain word. */
export function cannotBeChecked(code: string): string {
  return `${NOT_CHECKED} (${/^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : "unknown"})`;
}

/** What is to be started: an absolute path, or a bare name looked up on `pathValue`. */
export interface ProgramRequest {
  program: string;
  /** The PATH a bare name is looked up on; unset, a bare name is found nowhere. */
  pathValue?: string;
  /** The daemon's user ID (`process.getuid()`); without one every program is refused. */
  uid: number | undefined;
}

/**
 * The answer: the absolute path to start (`path`, the checked file) with the path as written or, for a bare name, as
 * found on PATH (`found`, the program's argv[0]); a refusal naming the part and why; or a program that is not there.
 */
export type ProgramCheck =
  | {
      ok: true;
      path: string;
      found: string;
    }
  | { ok: false; kind: "refused"; path: string; reason: string }
  | { ok: false; kind: "notFound"; code: string };

/** The facts of one path part, or the code its stat call failed with. */
export type PartFacts =
  | {
      ok: true;
      type: "file" | "directory" | "symlink" | "other";
      uid: number;
      mode: number;
      /** The file's device and inode, `<dev>:<ino>`: the same folder on every path to it (a bind mount). */
      id?: string;
    }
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
  /** The daemon's user namespace: its uid map and the overflow uid. A reader without it reads no namespace. */
  idMap?(): Promise<IdMapFacts>;
}

/** The facts with each symlink's text, for a check that follows links one by one (`checkStartFile`). */
export interface LinkFacts extends FileFacts {
  /** The text of the symlink `path`; null when it cannot be read. */
  readlink(path: string): Promise<string | null>;
}

/** The text of `/proc/self/uid_map` and of `/proc/sys/kernel/overflowuid`, or the code reading the map failed with. */
export type IdMapFacts = { ok: true; uidMap: string; overflowUid: string } | { ok: false; code: string };

/** One line of a uid map: `count` uids from `inside` in the namespace are `outside` and on, one level out. */
interface IdRange {
  inside: number;
  outside: number;
  count: number;
}

/** How the check tells owners apart: as they are (no namespace), or by the host's view of the namespace's map. */
type Owners = { namespace: false } | { namespace: true; ranges: readonly IdRange[]; overflow: number };

const UID_COUNT = 4294967295;
const uidField = (word: string | undefined): number | null =>
  word !== undefined && /^[0-9]{1,10}$/.test(word) && Number(word) <= UID_COUNT ? Number(word) : null;

/**
 * The owners' view from what reading the uid map gave: no namespace for the identity map (the initial namespace) or
 * no map on this system (`ENOENT`), null when it cannot be read or makes no sense.
 */
function ownersOf(facts: IdMapFacts): Owners | null {
  if (!facts.ok) return facts.code === "ENOENT" ? { namespace: false } : null;
  const ranges: IdRange[] = [];
  for (const line of facts.uidMap.split("\n")) {
    if (line.trim() === "") continue;
    const [inside, outside, count, ...rest] = line.trim().split(/\s+/).map(uidField);
    if (inside == null || outside == null || count == null || count === 0 || rest.length > 0) return null;
    ranges.push({ inside, outside, count });
  }
  const only = ranges.length === 1 ? ranges[0]! : null;
  if (only && only.inside === 0 && only.outside === 0 && only.count === UID_COUNT) return { namespace: false };
  // Only a namespace needs the overflow uid: the initial one never shows it.
  const overflow = uidField(facts.overflowUid.trim());
  if (ranges.length === 0 || overflow === null) return null;
  return { namespace: true, ranges, overflow };
}

/** Refused, or ok to go on. */
type Verdict = { ok: true } | { ok: false; check: ProgramCheck };

const OK: Verdict = { ok: true };
const refused = (path: string, reason: string): ProgramCheck => ({ ok: false, kind: "refused", path, reason });
const refuse = (path: string, reason: string): Verdict => ({
  ok: false,
  check: { ok: false, kind: "refused", path, reason },
});
const notFound = (code: string): Verdict => ({ ok: false, check: { ok: false, kind: "notFound", code } });
/** A code that says the part is not there (or a part above it is no folder): nothing there to start. */
const absent = (code: string) => code === "ENOENT" || code === "ENOTDIR";
/** Why a part a stat call failed on with `code` can't be taken: it is not there, or it can't be looked at. */
export const notSeen = (code: string): string => (absent(code) ? "is not there" : cannotBeChecked(code));

/** A part a stat call failed on: not there (a program that cannot start), else a refusal with the code. */
const partFailed = (path: string, code: string): ProgramCheck =>
  absent(code) ? { ok: false, kind: "notFound", code } : refused(path, cannotBeChecked(code));

/** Who the check runs for, and how it tells owners apart. */
interface Judge {
  /** The daemon's user ID. */
  uid: number;
  owners: Owners;
}

/**
 * Who `owner` is: root of the host; the namespace's root, the host user who made it; the daemon's user; an owner the
 * map leaves out (or the overflow uid, which stands for one); or another user.
 */
type OwnerClass = "root" | "namespaceRoot" | "daemon" | "unmapped" | "other";

function ownerClass(owner: number, judge: Judge): OwnerClass {
  const { owners } = judge;
  if (!owners.namespace) return owner === 0 ? "root" : owner === judge.uid ? "daemon" : "other";
  if (owner === owners.overflow) return "unmapped";
  const range = owners.ranges.find((r) => owner >= r.inside && owner - r.inside < r.count);
  if (range === undefined) return "unmapped";
  if (range.outside + (owner - range.inside) === 0) return "root";
  return owner === 0 ? "namespaceRoot" : owner === judge.uid ? "daemon" : "other";
}

/** Whether a part of `owner` may be one (see ownerClass). */
function ownerOk(owner: number, judge: Judge): boolean {
  return ownerClass(owner, judge) !== "other";
}

/** Whether a folder of `owner` that others may write passes with the sticky bit: root's, or the namespace's root's. */
const stickyOwner = (owner: number, judge: Judge) => {
  const kind = ownerClass(owner, judge);
  return kind === "root" || kind === "namespaceRoot";
};

/** The rule for one folder: owner, and no write for group or others unless sticky and root's. */
function judgeFolder(path: string, facts: Extract<PartFacts, { ok: true }>, judge: Judge): Verdict {
  if (!ownerOk(facts.uid, judge)) return refuse(path, REFUSAL.otherUser);
  if ((facts.mode & 0o022) !== 0 && !((facts.mode & 0o1000) !== 0 && stickyOwner(facts.uid, judge)))
    return refuse(path, REFUSAL.writable);
  return OK;
}

/** The rule for the program file: a regular file, its owner, and no write for group or others. */
function judgeFile(path: string, facts: Extract<PartFacts, { ok: true }>, judge: Judge): Verdict {
  if (facts.type !== "file") return refuse(path, REFUSAL.notRegular);
  if (!ownerOk(facts.uid, judge)) return refuse(path, REFUSAL.otherUser);
  if ((facts.mode & 0o022) !== 0) return refuse(path, REFUSAL.writable);
  return OK;
}

/** `/`, `/a`, `/a/b` for `/a/b`, top-down. */
function prefixes(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  return ["/", ...parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`)];
}

/**
 * Every folder in `folders` (top-down) by the folder rule; one that is a symlink has to belong to root or the
 * daemon's user too (whoever owns a link can point it elsewhere), and is judged by the folder it points to. A folder
 * that is not there ends the walk as `missing` gives it: no folder below it can be there either.
 */
async function checkFolders(
  folders: readonly string[],
  judge: Judge,
  facts: FileFacts,
  missing: (code: string) => Verdict,
) {
  for (const folder of folders) {
    const own = await facts.lstat(folder);
    if (!own.ok) return absent(own.code) ? missing(own.code) : refuse(folder, cannotBeChecked(own.code));
    if (own.type === "symlink" && !ownerOk(own.uid, judge)) return refuse(folder, REFUSAL.otherUser);
    const part = own.type === "symlink" ? await facts.stat(folder) : own;
    if (!part.ok) return absent(part.code) ? missing(part.code) : refuse(folder, cannotBeChecked(part.code));
    if (part.type !== "directory") return missing("ENOTDIR");
    const verdict = judgeFolder(folder, part, judge);
    if (!verdict.ok) return verdict;
  }
  return OK;
}

/**
 * A PATH entry. The program may look any name up in it, so the folder itself lets nobody else add a file: not writable
 * by group or others, the sticky bit no exception (it only keeps others from removing one). Its folders as written
 * pass the folder rule (a sticky folder above it is fine), and so does the folder it resolves to with every folder
 * above that. An entry that is not there holds nothing to start as long as nobody else can make it: the nearest folder
 * above it that is there is held to the entry's rule instead. A symlink on the way that points nowhere or to no
 * folder is refused, as whoever may make or replace its target could fill it.
 */
async function checkPathEntry(entry: string, judge: Judge, facts: FileFacts): Promise<Verdict> {
  if (!isAbsolute(entry)) return refuse(entry, REFUSAL.notAbsoluteEntry);
  // The deepest folder of the entry as written that is there: the entry itself, or the nearest one above it.
  let nearest = "/";
  for (const folder of prefixes(entry)) {
    const own = await facts.lstat(folder);
    if (!own.ok) {
      if (absent(own.code)) break;
      return refuse(folder, cannotBeChecked(own.code));
    }
    if (own.type === "symlink" && !ownerOk(own.uid, judge)) return refuse(folder, REFUSAL.otherUser);
    const part = own.type === "symlink" ? await facts.stat(folder) : own;
    if (!part.ok) {
      // A symlink that points nowhere: its target could be made by anybody who may write where it points.
      if (absent(part.code) && own.type !== "symlink") break;
      return refuse(folder, cannotBeChecked(part.code));
    }
    if (part.type !== "directory") {
      // A symlink to a file: whoever may replace the file with a folder could fill the entry.
      if (own.type === "symlink") return refuse(folder, cannotBeChecked("ENOTDIR"));
      break;
    }
    const verdict = judgeFolder(folder, part, judge);
    if (!verdict.ok) return verdict;
    nearest = folder;
  }
  const real = await facts.realpath(nearest);
  if (!real.ok) return refuse(nearest, cannotBeChecked(real.code));
  const folders = await checkFolders(prefixes(real.path), judge, facts, (code) =>
    refuse(real.path, cannotBeChecked(code)),
  );
  if (!folders.ok) return folders;
  const self = await facts.stat(real.path);
  if (!self.ok) return refuse(real.path, cannotBeChecked(self.code));
  return (self.mode & 0o022) !== 0 ? refuse(real.path, REFUSAL.writable) : OK;
}

/**
 * The program at the absolute `path`: its folders and its last part as written, then every part resolved. Answers
 * the resolved path, the one checked, so the start follows no link again (a link between two links on the way is
 * never looked at, and need not be).
 */
async function checkFile(path: string, judge: Judge, facts: FileFacts): Promise<ProgramCheck> {
  const folders = await checkFolders(prefixes(path).slice(0, -1), judge, facts, notFound);
  if (!folders.ok) return folders.check;
  const last = await facts.lstat(path);
  if (!last.ok) return partFailed(path, last.code);
  // A symlink's own mode means nothing; who owns it can still replace it in a sticky folder.
  if (last.type === "symlink" && !ownerOk(last.uid, judge)) return refused(path, REFUSAL.otherUser);
  const real = await facts.realpath(path);
  if (!real.ok) return partFailed(path, real.code);
  const realFolders = await checkFolders(prefixes(real.path).slice(0, -1), judge, facts, notFound);
  if (!realFolders.ok) return realFolders.check;
  const file = await facts.lstat(real.path);
  if (!file.ok) return partFailed(real.path, file.code);
  const judged = judgeFile(real.path, file, judge);
  return judged.ok ? { ok: true, path: real.path, found: path } : judged.check;
}

/** Whether `name` names a program on PATH: no folder, not empty. */
const bareName = (name: string) => name !== "" && !name.includes("/") && name !== "." && name !== "..";

/**
 * Decides whether `request.program` may be started, and which absolute path to start: the file it resolves to (for a
 * bare name, the one the lookup found resolves to; never the name). Never throws: a failing fact reader is a refusal or a program that is not there.
 */
export async function checkProgram(request: ProgramRequest, facts: FileFacts = diskFacts): Promise<ProgramCheck> {
  const { program } = request;
  if (request.uid === undefined || !Number.isSafeInteger(request.uid) || request.uid < 0)
    return { ok: false, kind: "refused", path: program, reason: REFUSAL.ownerUnknown };
  const owners = facts.idMap ? ownersOf(await facts.idMap()) : { namespace: false as const };
  if (owners === null) return { ok: false, kind: "refused", path: program, reason: REFUSAL.ownerUnknown };
  const judge: Judge = { uid: request.uid, owners };
  // An empty PATH is one empty entry, as execvp reads it.
  const entries = request.pathValue === undefined ? [] : request.pathValue.split(":");
  for (const entry of entries) {
    const verdict = await checkPathEntry(entry, judge, facts);
    if (!verdict.ok) return verdict.check;
  }
  if (isAbsolute(program)) return checkFile(program, judge, facts);
  if (!bareName(program)) return { ok: false, kind: "notFound", code: "ENOENT" };
  for (const entry of entries) {
    const candidate = posix.join(entry, program);
    const found = await facts.stat(candidate);
    if (found.ok && found.type === "file" && (await facts.executable(candidate))) {
      return checkFile(candidate, judge, facts);
    }
  }
  return { ok: false, kind: "notFound", code: "ENOENT" };
}

/**
 * A folder the plugin hands to a box as it is (an admin's project rules, `server/project-rules.ts`), by the same judge:
 * every folder above it by the folder rule, the folder itself as a PATH entry's (no sticky exception, no link), so
 * nobody but root and the daemon's user can add, remove or replace what lies in it. Never throws.
 */
export async function checkFolder(
  request: { folder: string; uid: number | undefined },
  facts: FileFacts = diskFacts,
): Promise<{ ok: true } | { ok: false; path: string; reason: string }> {
  const { folder } = request;
  const no = (path: string, reason: string) => ({ ok: false as const, path, reason });
  if (!isAbsolute(folder)) return no(folder, REFUSAL.notAbsoluteEntry);
  if (request.uid === undefined || !Number.isSafeInteger(request.uid) || request.uid < 0)
    return no(folder, REFUSAL.ownerUnknown);
  const owners = facts.idMap ? ownersOf(await facts.idMap()) : { namespace: false as const };
  if (owners === null) return no(folder, REFUSAL.ownerUnknown);
  const judge: Judge = { uid: request.uid, owners };
  const above = await checkFolders(prefixes(folder).slice(0, -1), judge, facts, notFound);
  if (!above.ok) {
    const check = above.check;
    return check.ok || check.kind !== "refused" ? no(folder, "is not there") : no(check.path, check.reason);
  }
  const own = await facts.lstat(folder);
  if (!own.ok) return no(folder, notSeen(own.code));
  if (own.type !== "directory") return no(folder, "is not a folder reached without links");
  if (!ownerOk(own.uid, judge)) return no(folder, REFUSAL.otherUser);
  if ((own.mode & 0o022) !== 0) return no(folder, REFUSAL.writable);
  return { ok: true };
}

/** Why a file a login shell runs at its start is refused, besides `REFUSAL`. */
export const START_FILE_REFUSAL = Object.freeze({
  deadLink: "is not there, and a link leads to it",
  boxFolder: "is a folder boxes write",
} as const);

/** The most symlinks followed on the way to one file, as the kernel's own limit. */
const MOST_LINKS = 40;

/**
 * A file a login shell reads and runs at its start (`server/login-path.ts`), by the same judge, before the plugin starts
 * that shell: every folder and link on the way, link by link, belongs to root or the daemon's user, no folder is
 * writable by group or others (a sticky one of root's as in the folder rule, but not as the folder the file lies in),
 * and none is one of the folders `closed`, the ones boxes write, compared by device and inode. The file is a regular
 * one nobody else may write. One that is not there passes when its folder does, as then nobody else can make it; a link
 * that leads to nothing is refused. Never throws.
 */
export async function checkStartFile(
  request: { file: string; uid: number | undefined; closed: readonly string[] },
  facts: LinkFacts = diskFacts,
): Promise<{ ok: true; there: boolean } | { ok: false; path: string; reason: string }> {
  const { file } = request;
  const no = (path: string, reason: string) => ({ ok: false as const, path, reason });
  if (!isAbsolute(file)) return no(file, REFUSAL.notAbsoluteEntry);
  if (request.uid === undefined || !Number.isSafeInteger(request.uid) || request.uid < 0)
    return no(file, REFUSAL.ownerUnknown);
  const owners = facts.idMap ? ownersOf(await facts.idMap()) : { namespace: false as const };
  if (owners === null) return no(file, REFUSAL.ownerUnknown);
  const judge: Judge = { uid: request.uid, owners };
  const closed = new Set<string>();
  for (const folder of request.closed) {
    const own = await facts.stat(folder);
    // A folder that is not there holds no file.
    if (!own.ok && absent(own.code)) continue;
    if (!own.ok || own.id === undefined) return no(folder, cannotBeChecked(own.ok ? "unknown" : own.code));
    closed.add(own.id);
  }

  // The folder reached so far, every link in it followed, and the parts still to go, each with whether a link's text
  // gave it; `..` leaves that folder.
  const partsOf = (path: string, linked: boolean) =>
    path
      .split("/")
      .filter(Boolean)
      .map((name) => ({ name, linked }));
  let folder = "/";
  let left = partsOf(posix.normalize(file), false);
  let links = 0;
  let own = await facts.lstat(folder);
  for (;;) {
    if (!own.ok) return no(folder, cannotBeChecked(own.code));
    const verdict = judgeFolder(folder, own, judge);
    if (!verdict.ok) return no(folder, ownerOk(own.uid, judge) ? REFUSAL.writable : REFUSAL.otherUser);
    if (own.id !== undefined && closed.has(own.id)) return no(folder, START_FILE_REFUSAL.boxFolder);
    const [next, ...rest] = left;
    // The path, or a link on it, names a folder.
    if (next === undefined) return no(folder, REFUSAL.notRegular);
    const { name, linked } = next;
    if (name === ".." || name === ".") {
      if (name === "..") folder = posix.dirname(folder);
      left = rest;
      own = await facts.lstat(folder);
      continue;
    }
    // Who may add a file to the folder it lies in could make or, but for the sticky bit, replace it.
    if (rest.length === 0 && (own.mode & 0o022) !== 0) return no(folder, REFUSAL.writable);
    const path = posix.join(folder, name);
    const part = await facts.lstat(path);
    if (!part.ok) {
      if (!absent(part.code)) return no(path, cannotBeChecked(part.code));
      if (linked) return no(path, START_FILE_REFUSAL.deadLink);
      // Nobody else may make what is missing: the nearest folder that is there is held to the last folder's rule.
      return (own.mode & 0o022) !== 0 ? no(folder, REFUSAL.writable) : { ok: true, there: false };
    }
    if (!ownerOk(part.uid, judge)) return no(path, REFUSAL.otherUser);
    if (part.type === "symlink") {
      const target = await facts.readlink(path);
      if (target === null || ++links > MOST_LINKS) return no(path, cannotBeChecked("ELOOP"));
      left = [...partsOf(target, true), ...rest];
      if (target.startsWith("/")) folder = "/";
      own = await facts.lstat(folder);
      continue;
    }
    if (rest.length > 0) {
      if (part.type !== "directory") return no(path, cannotBeChecked("ENOTDIR"));
      folder = path;
      left = rest;
      own = part;
      continue;
    }
    const judged = judgeFile(path, part, judge);
    if (judged.ok) return { ok: true, there: true };
    return no(path, part.type === "file" ? REFUSAL.writable : REFUSAL.notRegular);
  }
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
    return { ok: true, type: typeOf(s), uid: s.uid, mode: s.mode & 0o7777, id: `${s.dev}:${s.ino}` };
  } catch (error) {
    return { ok: false, code: codeOf(error) };
  }
};

/** The facts on the disk, by stat calls; never throws. */
export const diskFacts: LinkFacts = {
  stat: (path) => partFacts(() => stat(path)),
  lstat: (path) => partFacts(() => lstat(path)),
  realpath: async (path) => {
    try {
      return { ok: true, path: await realpath(path) };
    } catch (error) {
      return { ok: false, code: codeOf(error) };
    }
  },
  readlink: (path) => readlink(path).catch(() => null),
  executable: async (path) => {
    try {
      await access(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  idMap: async () => {
    let uidMap: string;
    try {
      uidMap = await readFile("/proc/self/uid_map", "utf8");
    } catch (error) {
      return { ok: false, code: codeOf(error) };
    }
    // An overflow uid that cannot be read leaves it empty, which no map passes with: never "no namespace".
    const overflowUid = await readFile("/proc/sys/kernel/overflowuid", "utf8").catch(() => "");
    return { ok: true, uidMap, overflowUid };
  },
};
