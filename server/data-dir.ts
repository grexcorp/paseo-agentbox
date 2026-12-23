import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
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
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DATA_FOLDER } from "../shared/box-record";
import { logLine, outside } from "./log-text";
import { paseoHomeOf } from "./paseo-worktrees";
import { RpcError } from "./stop";

/**
 * The plugin's own folder. Paseo has no data folder API for plugins, so this sits next to
 * Paseo's plugin settings: `$PASEO_HOME/plugin-data/agentbox`, Paseo's home as Paseo resolves it (`paseoHomeOf`).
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
  ) {}

  /**
   * Writes a file through a temporary file in the same folder and a rename, so readers see the old
   * or the new content, never a half-written file. The mode is set before any content is written.
   */
  write(path: string, content: string, mode: number): Promise<void> {
    return this.writeTogether([{ path, content, mode }]);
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

  /** Deletes the files, in the order given; a missing one is no error. */
  remove(...paths: string[]): Promise<void> {
    return this.landing.land(async () => {
      for (const path of paths) await rm(path, { force: true });
    });
  }
}

/** The most bytes of a file one step of a copy moves. */
const COPY_PIECE = 1024 * 1024;

/** Throws `ETIMEDOUT` once `goesOn` says false. */
function inTimeOnly(goesOn: () => boolean): void {
  if (!goesOn()) throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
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
      for (;;) {
        const { bytesRead } = await source.read(piece, 0, piece.length, null);
        if (bytesRead === 0) break;
        await target.writeFile(piece.subarray(0, bytesRead));
        inTimeOnly(goesOn);
      }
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
  const handle = await open(temp, "wx", mode);
  try {
    await handle.chmod(mode);
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(temp, { force: true });
    throw error;
  }
  await handle.close();
  return {
    commit: async () => {
      try {
        await rename(temp, path);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
    },
    discard: () => rm(temp, { force: true }),
  };
}
