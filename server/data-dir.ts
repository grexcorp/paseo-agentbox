import { randomBytes } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import {
  chmod,
  lstat,
  lutimes,
  mkdir,
  open,
  readdir,
  readlink,
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
  utimes,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DATA_FOLDER } from "../shared/box-record";
import { logLine, outside } from "./log-text";
import { paseoHomeOf } from "./paseo-worktrees";
import { RpcError } from "./stop";

/**
 * The plugin's own folder, `$PASEO_HOME/plugin-data/agentbox`, Paseo's home as Paseo resolves it (`paseoHomeOf`):
 * the folder Paseo hands a plugin as `server.dataDir`. It is worked out here, as box mode's setup and the own starter
 * need it while no plugin runs.
 */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(paseoHomeOf(env), DATA_FOLDER);
}

/** Where writes land: the plugin's stop, which refuses them once it is over. */
export interface Landing {
  /**
   * Runs `write`, or rejects with `PluginStoppedError` without running it once the plugin's stop
   * is over. The stop waits for the writes under way before it returns.
   */
  land<T>(write: () => Promise<T>): Promise<T>;
}

/**
 * How long ago the last write to what a write left beside its file must be before a start takes it for cut off
 * (`DataFolder.removeCutOff`): far longer than a write takes, so one of another process still under way keeps its files.
 */
export const CUT_OFF_AFTER_MS = 10 * 60_000;

/** A file to write: its content and its mode. */
export interface FileWrite {
  path: string;
  content: string;
  mode: number;
}

/**
 * The plugin's own folder, and the one way the plugin changes files: every write and deletion is
 * one landing (see `Landing`), checked as it begins, so none begins once the plugin's stop is over
 * and none still under way outlasts the stop.
 */
export class DataFolder {
  constructor(
    readonly dir: string,
    private readonly landing: Landing,
    /** The daemon's user, by whom `ownFiles` tells another's files; replaced in tests, which have one user only. */
    private readonly uid = process.getuid?.(),
  ) {}

  /**
   * Writes a file through a temporary file in the same folder and a rename, so readers see the old
   * or the new content, never a half-written file. The mode is set before any content is written.
   */
  write(path: string, content: string, mode: number): Promise<void> {
    return this.writeTogether([{ path, content, mode }]);
  }

  /**
   * As `write`, but a file that is so already, this user's own with that mode and content, stays: whoever waits for it
   * then doesn't wait for the disk, on which a write lands before it is moved into place.
   */
  keep(path: string, content: string, mode: number): Promise<void> {
    return this.landing.land(async () => {
      await ensureFolders(this.dir, dirname(path));
      if (await isAlready(path, content, mode, this.uid)) return;
      await (await prepareFile(path, content, mode)).commit();
    });
  }

  /**
   * Writes every file to a temporary file first, then moves them into place right after one
   * another, in the order given. When one cannot be moved, the ones after it are not.
   */
  writeTogether(files: readonly FileWrite[]): Promise<void> {
    return this.landing.land(async () => {
      for (const dir of new Set(files.map((f) => dirname(f.path)))) await ensureFolders(this.dir, dir);
      const prepared: Array<{ commit(): Promise<void>; discard(): Promise<void> }> = [];
      try {
        for (const f of files) prepared.push(await prepareFile(f.path, f.content, f.mode));
      } catch (error) {
        await Promise.all(prepared.map((p) => p.discard()));
        throw error;
      }
      for (const [i, p] of prepared.entries()) {
        try {
          await p.commit();
        } catch (error) {
          await Promise.all(prepared.slice(i + 1).map((rest) => rest.discard()));
          throw error;
        }
      }
    });
  }

  /**
   * Creates the folder `path` (mode 0700) in a private folder of the plugin's, the parents as `write` makes them;
   * true when it made it now, false when a real folder was there already. Refuses anything else at `path`.
   */
  newFolder(path: string): Promise<boolean> {
    return this.landing.land(async () => {
      await ensureFolders(this.dir, dirname(path));
      return makeFolder(path);
    });
  }

  /**
   * Creates the folder `path` (mode 0700) in a folder outside the plugin's that is there already and stays as it is;
   * true when it made it now, false when a real folder was there already. Refuses anything else at `path`.
   */
  newFolderOutside(path: string): Promise<boolean> {
    return this.landing.land(() => makeFolder(path));
  }

  /**
   * Removes the folder `path` with all in it, never following a link (a link itself is removed), also folders its owner
   * made read-only (each gets 0700 first, as `rm -rf` of the owner could not empty it); a missing one is no error.
   * Rejects with `ETIMEDOUT` once `inTime` says false, checked before each entry.
   */
  removeTree(path: string, inTime: () => boolean): Promise<void> {
    return this.landing.land(() => removeAll(Buffer.from(path), inTime));
  }

  /**
   * Copies the folder `from` with all in it to `to`, which must not be there yet, in a folder that is: following no link
   * (a link is copied as one, its target as written), modes and times kept, sockets, pipes and devices left out. `from`
   * must be one nothing else writes meanwhile: a folder in it put aside for a link would be followed. Rejects with
   * `ETIMEDOUT` once `goesOn` says false, checked before each entry and each piece of a file. A copy that fails leaves
   * nothing at `to`, but what `cleans`, checked before each entry it removes, leaves once it says false (the plugin's stop
   * waits for the whole call); `from` never changes.
   */
  copyTree(from: string, to: string, goesOn: () => boolean, cleans: () => boolean): Promise<void> {
    return this.landing.land(async () => {
      if (!(await lstat(from)).isDirectory()) throw Object.assign(new Error("no folder"), { code: "ENOTDIR" });
      await mkdir(to, { mode: 0o700 });
      try {
        await copyInto(Buffer.from(from), Buffer.from(to), goesOn, Buffer.allocUnsafe(COPY_PIECE));
      } catch (error) {
        await removeAll(Buffer.from(to), cleans).catch(() => undefined);
        throw error;
      }
    });
  }

  /**
   * Makes every regular file in the folder `path` that has more than one link a file of its own (`ownCopy`), so nothing
   * done to the folder's files reaches one outside it. Follows no link: each folder is opened without following one
   * and its entries are reached through that open folder, so one swapped meanwhile leads nowhere else. Goes over the
   * folder again until nothing was left to copy or had gone away meanwhile, at most `OWN_PASSES` times. A folder or linked file of another user that the
   * daemon cannot read is skipped, and its path given back (a rootless database's data). Throws `NotOwnFile` at what cannot get
   * a copy, with that file as it was; the copies made until then stay, as each has the content of its file. Rejects
   * with `ETIMEDOUT` once `goesOn` says false, checked before each entry and each piece of a file.
   */
  ownFiles(path: string, goesOn: () => boolean): Promise<string[]> {
    return this.landing.land(async () => {
      const piece = Buffer.allocUnsafe(COPY_PIECE);
      for (let pass = 0; pass < OWN_PASSES; pass++) {
        const over: Pass = { goesOn, piece, uid: this.uid, skipped: [], gone: false };
        const root = await openEntry(Buffer.from(path), Buffer.from(path), constants.O_DIRECTORY);
        if (root === null) throw new NotOwnFile(path, "changed meanwhile");
        try {
          // A folder above it was put aside for a link.
          if ((await readlink(throughFd(root))) !== path) throw new NotOwnFile(path, "changed meanwhile");
          if ((await ownFilesIn(root, Buffer.from(path), over, 0)) === 0 && !over.gone) return over.skipped;
        } finally {
          await root.close();
        }
      }
      throw new NotOwnFile(path, "changed meanwhile");
    });
  }

  /** Renames the folder `from` to `to` in one step; rejects with `EEXIST` when anything is at `to`, which stays. */
  moveFolder(from: string, to: string): Promise<void> {
    return this.landing.land(async () => {
      const there = await lstat(to).then(
        () => true,
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return false;
          throw error;
        },
      );
      // A rename alone would replace an empty folder.
      if (there) throw Object.assign(new Error("there already"), { code: "EEXIST" });
      await rename(from, to);
    });
  }

  /**
   * Makes `path` a link to `target`, in a folder of the daemon user's outside the plugin's (made 0700 when missing);
   * true when the link is there now, false when something else is at `path`, which stays as it is.
   */
  link(target: string, path: string): Promise<boolean> {
    return this.landing.land(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try {
        await symlink(target, path);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code !== "EEXIST") throw error;
      }
      return (await readlink(path).catch(() => null)) === target;
    });
  }

  /**
   * Makes the link `path` to `from` one to `to`, in one step: written beside it, then renamed over it, so no moment is
   * without a link. Anything else at `path` stays. One call at a time for a `path`: two would share the name beside it.
   */
  relink(from: string, to: string, path: string): Promise<void> {
    return this.landing.land(async () => {
      if ((await readlink(path).catch(() => null)) !== from) return;
      // One name for every try, so what a cut left goes with the next.
      const beside = `${path}.agentbox-new`;
      await rm(beside, { force: true });
      await symlink(to, beside);
      await rename(beside, path);
    });
  }

  /** Removes the link `path` when it is a link to `target`; anything else at `path` stays. */
  unlink(target: string, path: string): Promise<void> {
    return this.landing.land(async () => {
      if ((await readlink(path).catch(() => null)) === target) await unlink(path);
    });
  }

  /** Removes the empty folder `path` of the plugin's; a missing one is no error. */
  removeFolder(path: string): Promise<void> {
    return this.landing.land(async () => {
      await rmdir(path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw error;
      });
    });
  }

  /** Deletes the files, in the order given, each with what `removeCutOff` deletes; a missing one is no error. */
  remove(...paths: string[]): Promise<void> {
    return this.landing.land(async () => {
      for (const path of paths) {
        await rm(path, { force: true });
        await removeCutOff(path, this.uid);
      }
    });
  }

  /**
   * Deletes what a write of each file left beside it, whole or in part, when the process ended in the middle; with
   * `before` (epoch ms) only what was last written before it, as a newer one may be a write another process is still at.
   * Returns how many it deleted, and how many newer ones it left.
   */
  removeCutOff(paths: readonly string[], before = Infinity): Promise<{ removed: number; left: number }> {
    return this.landing.land(async () => {
      const sum = { removed: 0, left: 0 };
      for (const path of paths) {
        const { removed, left } = await removeCutOff(path, this.uid, before);
        sum.removed += removed;
        sum.left += left;
      }
      return sum;
    });
  }
}

/** The files `prepareFile` writes now, by path: each lies beside the one it is for until it is moved into place. */
const underWay = new Set<string>();

/** Whether `name` is one `prepareFile` gives a file while it writes the one named `base`. */
const isWrittenFor = (base: string, name: string): boolean =>
  name.startsWith(`.${base}.`) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(base.length + 2));

/**
 * The names `ownCopy` gives a copy while it is written. One job at a time goes over a box's folders; should two go over
 * the same files (projects one inside the other), one may take the other's copy, whose job then fails; every
 * file keeps its content.
 */
const COPY_BEFORE_PLACED = /^\.agentbox-[0-9a-f]{16}\.tmp$/;

/** `DataFolder.removeCutOff` for one file: only plain files of the daemon's user `uid`. */
async function removeCutOff(
  path: string,
  uid: number | undefined,
  before = Infinity,
): Promise<{ removed: number; left: number }> {
  const sum = { removed: 0, left: 0 };
  const names = await readdir(dirname(path)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names) {
    const left = join(dirname(path), name);
    if (!isWrittenFor(basename(path), name) || underWay.has(left)) continue;
    const st = await lstat(left).catch(() => null);
    if (!st?.isFile() || st.uid !== (uid ?? st.uid)) continue;
    if (st.mtimeMs >= before) {
      sum.left++;
      continue;
    }
    await rm(left, { force: true });
    sum.removed++;
  }
  return sum;
}

/** The most bytes of a file one step of a copy moves. */
const COPY_PIECE = 1024 * 1024;

/** Throws `ETIMEDOUT` once `goesOn` says false. */
function inTimeOnly(goesOn: () => boolean): void {
  if (!goesOn()) throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
}

/** How often `ownFiles` goes over a folder whose files get new links meanwhile. */
const OWN_PASSES = 5;
/** How many folders deep `ownFiles` goes, with each one above open: far more than a project has. */
const OWN_DEPTH = 200;
/** How many entries of a folder `ownFiles` looks at at once. */
const LOOKS_AT_ONCE = 64;

/** What `ownFiles` could not make the folder's own: the file or folder, and an error's code or a fixed word. */
export class NotOwnFile extends Error {
  constructor(
    readonly path: string,
    readonly why: string,
  ) {
    super("not a file of its own");
  }
}

/** One time `ownFiles` goes over a folder: its checks, its buffer, the daemon's user, and what it skipped. */
interface Pass {
  goesOn: () => boolean;
  piece: Buffer;
  uid: number | undefined;
  skipped: string[];
  /** An entry went away since its folder was read: it may be where this pass looked already, so another one follows. */
  gone: boolean;
}

/** Rethrows `error` unless it says that the entry `shown`, another user's, cannot be read: that one is skipped. */
function skipUnreadable(error: unknown, shown: Buffer, st: BigIntStats, over: Pass): void {
  const path = shown.toString();
  const unreadable = error instanceof NotOwnFile && error.path === path && error.why === "EACCES";
  if (!unreadable || over.uid === undefined || Number(st.uid) === over.uid) throw error;
  over.skipped.push(path);
}

/** `error`, met at `shown`, as `NotOwnFile`; the end of the time stays what it is. */
function notOwn(shown: Buffer, error: unknown, doing = ""): unknown {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (error instanceof NotOwnFile || code === "ETIMEDOUT") return error;
  // No folder any more, or a link: it was swapped since it was looked at.
  const swapped = code === "ELOOP" || code === "ENOTDIR" || code === "ENOENT";
  return new NotOwnFile(shown.toString(), swapped ? "changed meanwhile" : `${doing}${code ?? "unknown"}`);
}

/** The path through which the open `handle` is reached whatever its own path leads to by now. */
const throughFd = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;

/** Opens `path` to read, never a link, with `kind`'s flags too; `shown` is its path for a message. Null when it is gone. */
async function openEntry(path: Buffer, shown: Buffer, kind: number): Promise<FileHandle | null> {
  try {
    return await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | kind);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return null;
    throw notOwn(shown, error);
  }
}

/**
 * Gives the files in the open `folder`, and in every folder below, copies of their own; how many it made (`ownFiles`).
 * A copy the end of a process left beside its file goes.
 */
async function ownFilesIn(folder: FileHandle, shown: Buffer, over: Pass, depth: number): Promise<number> {
  if (depth > OWN_DEPTH) throw new NotOwnFile(shown.toString(), "too deep");
  const at = Buffer.from(throughFd(folder));
  const names = await readdir(at, { encoding: "buffer" }).catch((error: unknown) => {
    throw notOwn(shown, error);
  });
  let copies = 0;
  for (let i = 0; i < names.length; i += LOOKS_AT_ONCE) {
    inTimeOnly(over.goesOn);
    const some = names.slice(i, i + LOOKS_AT_ONCE);
    // An entry that cannot be looked at is the folder's: it has no right to be entered.
    const looks = await Promise.all(some.map((name) => lookAt(below(at, name), shown)));
    for (const [n, name] of some.entries()) {
      inTimeOnly(over.goesOn);
      const st = looks[n];
      const path = below(at, name);
      const entry = below(shown, name);
      if (!st) {
        over.gone = true;
        continue;
      }
      const own = Number(st.uid) === (over.uid ?? Number(st.uid));
      if (st.isFile() && own && COPY_BEFORE_PLACED.test(name.toString("latin1"))) {
        const gone = await unlink(path).then(
          () => true,
          () => false,
        );
        if (gone) continue;
      }
      const linked = st.nlink > 1n && !st.isSymbolicLink();
      if (!st.isDirectory() && !linked) continue;
      // A socket, pipe or device has no content to copy. A link's own owner opens nothing.
      if (!st.isDirectory() && !st.isFile()) throw new NotOwnFile(entry.toString(), "no regular file");
      try {
        copies += await ownEntry(at, name, entry, st, over, depth);
      } catch (error) {
        skipUnreadable(error, entry, st, over);
      }
    }
  }
  return copies;
}

/** `ownFilesIn` for the entry `name` of the folder `at`, seen as `st`: a folder, or a file with more than one link. */
async function ownEntry(
  at: Buffer,
  name: Buffer,
  shown: Buffer,
  st: BigIntStats,
  over: Pass,
  depth: number,
): Promise<number> {
  const kind = st.isDirectory() ? constants.O_DIRECTORY : constants.O_NONBLOCK;
  const handle = await openEntry(below(at, name), shown, kind);
  if (handle === null) {
    over.gone = true;
    return 0;
  }
  try {
    if (st.isDirectory()) return await ownFilesIn(handle, shown, over, depth + 1);
    return (await ownCopy(at, name, handle, st, over)) ? 1 : 0;
  } catch (error) {
    // Read already: what fails now is the copy, so it is never skipped as unreadable.
    throw st.isDirectory() ? error : notOwn(shown, error, "no copy: ");
  } finally {
    await handle.close();
  }
}

/** The entry at `path` itself, null when it is gone. */
async function lookAt(path: Buffer, shown: Buffer): Promise<BigIntStats | null> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return null;
    throw notOwn(shown, error);
  }
}

/** The error of a file that is another by now, or another's; `notOwn` names the file. */
const swappedMeanwhile = () => Object.assign(new Error("changed meanwhile"), { code: "ENOENT" });

/** Whether `a` and `b` are the same file with the same content, as far as its size and time tell. */
const sameFile = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

/**
 * Puts a copy of the file `name` in the folder `at`, open as `source` and seen as `seen`, in its place, with its mode and times: written beside
 * it, then renamed over it. Throws, with nothing left beside it, when another file took its place or it changed while
 * it was copied. False when its other links are gone by now.
 */
async function ownCopy(
  at: Buffer,
  name: Buffer,
  source: FileHandle,
  seen: BigIntStats,
  { goesOn, piece }: Pass,
): Promise<boolean> {
  const path = below(at, name);
  const temp = below(at, Buffer.from(`.agentbox-${randomBytes(8).toString("hex")}.tmp`));
  const before = await source.stat({ bigint: true });
  if (!sameFile(before, seen)) throw swappedMeanwhile();
  if (before.nlink === 1n) return false;
  const target = await open(temp, "wx", 0o600);
  try {
    try {
      await copyContent(source, target, goesOn, piece);
      await target.chmod(Number(before.mode & 0o7777n));
      await target.utimes(Number(before.atimeNs) / 1e9, Number(before.mtimeNs) / 1e9);
      // On the disk before it takes the file's name: after a power cut some file systems would show it empty there.
      await target.sync();
    } finally {
      await target.close();
    }
    const now = await lstat(path, { bigint: true });
    if (!sameFile(await source.stat({ bigint: true }), before) || !sameFile(now, before)) throw swappedMeanwhile();
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  return true;
}

/** Writes what the open file `source` holds from where it stands into `target`, piece by piece. */
async function copyContent(
  source: FileHandle,
  target: FileHandle,
  goesOn: () => boolean,
  piece: Buffer,
): Promise<void> {
  for (;;) {
    const { bytesRead } = await source.read(piece, 0, piece.length, null);
    if (bytesRead === 0) return;
    await target.writeFile(piece.subarray(0, bytesRead));
    inTimeOnly(goesOn);
  }
}

/** The entries of `folder`, each with its path; as bytes, as a file name need not be UTF-8. */
async function entriesOf(folder: Buffer): Promise<{ name: Buffer; path: Buffer }[]> {
  const names = await readdir(folder, { encoding: "buffer" });
  return names.map((name) => ({ name, path: below(folder, name) }));
}

function below(folder: Buffer, name: Buffer): Buffer {
  return Buffer.concat([folder, Buffer.from("/"), name]);
}

/** Copies what is in the folder `from` into the folder `to`, then gives it `from`'s mode and times (`copyTree`). */
async function copyInto(from: Buffer, to: Buffer, goesOn: () => boolean, piece: Buffer): Promise<void> {
  const folder = await lstat(from);
  for (const { name, path } of await entriesOf(from)) {
    inTimeOnly(goesOn);
    const target = below(to, name);
    const st = await lstat(path);
    if (st.isSymbolicLink()) {
      await symlink(await readlink(path, { encoding: "buffer" }), target);
      await lutimes(target, st.atimeMs / 1000, st.mtimeMs / 1000);
    } else if (st.isDirectory()) {
      await mkdir(target, { mode: 0o700 });
      await copyInto(path, target, goesOn, piece);
    } else if (st.isFile()) await copyFile(path, target, goesOn, piece);
  }
  // Last, as a read-only folder takes no entry and each entry changes the folder's time.
  await chmod(to, folder.mode & 0o7777);
  await utimes(to, folder.atimeMs / 1000, folder.mtimeMs / 1000);
}

/** Copies the file `from`, opened without following a link, to `to`, piece by piece, with its mode and times. */
async function copyFile(from: Buffer, to: Buffer, goesOn: () => boolean, piece: Buffer): Promise<void> {
  const source = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await source.stat();
    if (!st.isFile()) return;
    const target = await open(to, "wx", 0o600);
    try {
      await copyContent(source, target, goesOn, piece);
      await target.chmod(st.mode & 0o7777);
      await target.utimes(st.atimeMs / 1000, st.mtimeMs / 1000);
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

/** Removes `path` and all in it (see `DataFolder.removeTree`). */
async function removeAll(path: Buffer, inTime: () => boolean): Promise<void> {
  inTimeOnly(inTime);
  let st;
  try {
    st = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return;
    throw error;
  }
  if (!st.isDirectory()) {
    await unlink(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw error;
    });
    return;
  }
  // A folder, as lstat saw it: in box mode the data roots are mounted `nosymfollow`, so a link put in its place since
  // is not followed by chmod either.
  if ((st.mode & 0o700) !== 0o700) await chmod(path, 0o700);
  for (const entry of await entriesOf(path)) await removeAll(entry.path, inTime);
  await rmdir(path);
}

/** Makes the folder `path` (0700) in a folder that is there: true when made now, false when a real folder was there. */
async function makeFolder(path: string): Promise<boolean> {
  try {
    await mkdir(path, { mode: 0o700 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "EEXIST") throw error;
  }
  const st = await lstat(path);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new RpcError(logLine`${outside(path)} is not a folder`);
  return false;
}

/** The plugin's folder `root` and `dir` in it, both private. */
async function ensureFolders(root: string, dir: string): Promise<void> {
  await ensurePrivateDir(root);
  if (dir !== root) await ensurePrivateDir(dir);
}

/**
 * Creates `dir` (and its parents) and makes sure it is a real folder of this user that only this
 * user can open. Refuses a symlink or a folder of another user rather than writing into it.
 */
async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new RpcError(logLine`${outside(dir)} is not a folder`);
  const uid = process.getuid?.();
  if (uid !== undefined && st.uid !== uid) {
    throw new RpcError(
      logLine`${outside(dir)} belongs to another user (uid ${outside(st.uid)}); the daemon runs as uid ${outside(uid)}`,
    );
  }
  if ((st.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
}

/** Whether `path` is a file of the user `uid`, no link, with just that `mode` and `content`. One that can't be read is not. */
async function isAlready(path: string, content: string, mode: number, uid: number | undefined): Promise<boolean> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (handle === null) return false;
  try {
    const st = await handle.stat();
    const bytes = Buffer.from(content);
    const alike = st.isFile() && st.uid === (uid ?? st.uid) && (st.mode & 0o7777) === mode && st.size === bytes.length;
    return alike && bytes.equals(await handle.readFile());
  } catch {
    return false;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Writes `content` to a temporary file next to `path` and returns a function that moves it into place. */
async function prepareFile(
  path: string,
  content: string,
  mode: number,
): Promise<{
  commit(): Promise<void>;
  discard(): Promise<void>;
}> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  const discard = () => rm(temp, { force: true }).finally(() => underWay.delete(temp));
  underWay.add(temp);
  try {
    const handle = await open(temp, "wx", mode);
    try {
      await handle.chmod(mode);
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await discard();
    throw error;
  }
  return {
    commit: async () => {
      try {
        await rename(temp, path);
        underWay.delete(temp);
      } catch (error) {
        await discard();
        throw error;
      }
    },
    discard,
  };
}
