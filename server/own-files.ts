import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { BoxCommand, RunResult } from "./box-command";
import type { Deadline } from "./deadline";
import { errorCode, logLine, outside, type LogText } from "./log-text";
import { paseoHomeOf } from "./paseo-worktrees";
import { boxHomesOf, dataRootsOf, type HostProfile, type OwnFile } from "./host-profile";
import { mountable, podmanOwnReadArgv } from "./podman-boxes";
import { checkProgram, NOT_CHECKED, notSeen } from "./program-check";
import { wallMs } from "./time";

/*
 * The host's own files for every built-in box (docs/setup.md, "Built-in boxes: own Containerfile and agent rules"):
 * a Containerfile built on the plugin's image, and the agents' rules, Claude Code's managed settings and Codex's
 * requirements, mounted read-only where each agent reads its admin's rules. One home for where they come from, the
 * rules their paths keep and how each is read. The paths come only from the daemon's environment, never from the
 * settings, which any connected app may change (docs/security.md, "Box overview and actions"); in box mode the starter
 * passes them on and checks them outside the namespace, as the host user (`box-mode/paseo-daemon.sh`).
 */

/**
 * The three files, each with, for the rules, the path in the box; the daemon variable naming each is the host profile's
 * (`server/host-profile.ts`, `BoxSettings.ownFiles`).
 */
export const OWN_FILES = Object.freeze({
  containerfile: { target: null },
  claudeSettings: { target: "/etc/claude-code/managed-settings.json" },
  codexRequirements: { target: "/etc/codex/requirements.toml" },
} as const satisfies Record<OwnFile, { target: string | null }>);
export type { OwnFile };

/** The largest own file read; in box mode a rules file's text goes to the helper container as one argument. */
export const OWN_FILE_MAX_BYTES = 64 * 1024;

/** How long box mode keeps an own file it read for the box list, as each read starts a helper container. */
export const OWN_LIST_CACHE_MS = 30_000;
/** How long the helper that reads a file in box mode may take, at most. */
const READ_TIMEOUT_MS = 30_000;
/** How long the read for the box list may take, so the boxes answer stays within Paseo's time for a request. */
const LIST_READ_TIMEOUT_MS = 5_000;
/** Why a file is over `OWN_FILE_MAX_BYTES`, in the log. */
const TOO_LARGE = `is larger than ${OWN_FILE_MAX_BYTES / 1024} KiB`;

/**
 * Whether `text` begins as an own Containerfile must: its first two instructions, after blank lines and comments, are
 * `ARG BOX_IMAGE` and `FROM ${BOX_IMAGE}`, so the own image is always built on the plugin's. Pure.
 */
export function containerfileStartsRight(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  return /^ARG\s+BOX_IMAGE$/i.test(lines[0] ?? "") && /^FROM\s+\$\{BOX_IMAGE\}$/i.test(lines[1] ?? "");
}

/** Whether `text` is a JSON object, as Claude Code needs its managed settings to start at all. Pure. */
export function jsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** An own file as read and checked: its path and text, or why it cannot be used (for the log only). */
export type OwnRead =
  | { ok: true; path: string; text: string }
  /**
   * `run` is the helper's run when the runner ended it (the stop, the time), so a job ends as that run did. `unread`: it
   * gave no text, so whether the file can be used is not known; else it can't.
   */
  | { ok: false; path: string; detail: LogText; run: (RunResult & { ok: false }) | null; unread: boolean };

export interface OwnFilesOptions {
  /** The runner of Podman, for box mode's helper container. */
  command: Pick<BoxCommand, "podman">;
  /** The daemon's environment, for Paseo's home. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile, with the files' paths and box mode. */
  profile: HostProfile;
  /** The plugin's data folder, where no own file may lie. */
  dataDir: string;
  now?: () => number;
}

export class OwnFiles {
  /** The last read of each file for the box list. */
  private readonly listed = new Map<OwnFile, { at: number; read: Promise<OwnRead | null> }>();
  private readonly now: () => number;

  constructor(private readonly options: OwnFilesOptions) {
    this.now = options.now ?? wallMs;
  }

  /** The path the daemon names for `file`, or null when it names none. */
  path(file: OwnFile): string | null {
    return this.options.profile.settings.ownFiles[file].path;
  }

  /** Whether the daemon names a file for `file`. */
  named(file: OwnFile): boolean {
    return this.path(file) !== null;
  }

  /**
   * The file `file` for the box list, read at most every `OWN_LIST_CACHE_MS` in box mode, where each read starts a
   * helper container; outside box mode as `read`. A read Podman only did not end in time is not kept: the next one asks
   * anew (B238). Never throws.
   */
  list(file: OwnFile): Promise<OwnRead | null> {
    if (this.options.profile.kind === "host") return this.read(file);
    const now = this.now();
    const last = this.listed.get(file);
    if (last !== undefined && now - last.at < OWN_LIST_CACHE_MS) return last.read;
    const listed = { at: now, read: this.read(file, undefined, LIST_READ_TIMEOUT_MS) };
    this.listed.set(file, listed);
    void listed.read.then((read) => {
      if (read?.ok === false && read.run?.kind === "timeout" && this.listed.get(file) === listed)
        this.listed.delete(file);
    });
    return listed.read;
  }

  /** The next `list` of each file reads anew: an image build ended, whose image the helper container runs from. */
  forgetList(): void {
    this.listed.clear();
  }

  /** Whether the files are read through a helper container of the plugin's image, so none can be read before it is built. */
  get readInImage(): boolean {
    return this.options.profile.kind === "boxMode";
  }

  /**
   * The file `file` as read now, checked (`check`); null when the daemon names none. Outside box mode its path keeps
   * the rules (`pathProblem`) and the plugin reads it, following no link; in box mode the starter has checked the path
   * and a helper container reads it as the host user, within `left` when given. Never throws.
   */
  async read(file: OwnFile, left?: Deadline, capMs = READ_TIMEOUT_MS): Promise<OwnRead | null> {
    const path = this.path(file);
    if (path === null) return null;
    const fail = (
      detail: LogText,
      run: (RunResult & { ok: false }) | null = null,
      unread: boolean = run !== null,
    ): OwnRead => ({ ok: false, path, detail, run, unread });
    // Box mode the plugin refuses reads nothing: no box gets the file.
    const { profile } = this.options;
    if (profile.kind === "refused") return fail(outside(profile.reason));
    let text: string;
    if (profile.kind === "host") {
      const problem = await this.pathProblem(path, file !== "containerfile").catch(() =>
        notLooked("cannot be checked"),
      );
      if (problem !== null) return fail(outside(problem.why), null, problem.unread);
      const read = await readFile(path).catch(() => null);
      if (read === null) return fail(outside("cannot be read"), null, true);
      if (read.length > OWN_FILE_MAX_BYTES) return fail(outside(TOO_LARGE));
      text = read.toString("utf8");
    } else {
      if (!mountable(path)) return fail(outside("is not an absolute path a box can mount"));
      if (left?.passed) return fail(logLine`timeout`, { ok: false, kind: "timeout", reason: logLine`timeout` });
      const timeoutMs = left === undefined ? capMs : left.limit(capMs);
      const run = await this.options.command.podman(podmanOwnReadArgv(path, OWN_FILE_MAX_BYTES), {
        timeoutMs,
        maxBytes: OWN_FILE_MAX_BYTES,
        whenOver: "fail",
        stderr: false,
      });
      if (!run.ok && run.kind === "tooMuchOutput") return fail(outside(TOO_LARGE));
      if (!run.ok) return fail(logLine`the helper container: ${run.reason}`, run);
      if (run.code !== 0)
        return fail(logLine`the helper container could not read it (exit ${outside(run.code)})`, null, true);
      text = run.stdout;
    }
    if (file === "containerfile" && !containerfileStartsRight(text))
      return fail(outside("does not begin with ARG BOX_IMAGE and FROM ${BOX_IMAGE}"));
    if (file === "claudeSettings" && !jsonObject(text)) return fail(outside("is not a JSON object"));
    return { ok: true, path, text };
  }

  /**
   * Outside box mode, why `path` may not be an own file, or null: an absolute path a box can mount, reached without
   * links, of a regular file; neither in Paseo's home nor in the plugin's data folder (links resolved), which hold
   * what boxes write; and nobody but root and the daemon's user may change it or a folder above it, by the rule of
   * `server/program-check.ts` (B26). A rules file (`boxReads`), which the box mounts as it is and reads as another
   * user, has to be readable by others (Podman reaches the mount's source as the host user, so the folders above it
   * need not be). In box mode the starter's check outside
   * the namespace stands for it, and the box reads a copy.
   */
  private async pathProblem(path: string, boxReads: boolean): Promise<PathProblem | null> {
    if (!mountable(path)) return refused("is not an absolute path a box can mount");
    let real: string;
    try {
      real = await realpath(path);
    } catch (error) {
      return notLooked(notSeen(errorCode(error) ?? ""));
    }
    if (real !== path) return refused("is not reached without links");
    const closed = await closedProblem(path, this.options.daemonEnv, this.options.profile, this.options.dataDir);
    if (closed !== null) return refused(closed);
    const check = await checkProgram({ program: path, uid: process.getuid?.() });
    if (!check.ok) {
      if (check.kind === "notFound") return notLooked("is not there");
      const why = check.path === path ? check.reason : `${check.path} ${check.reason}`;
      return check.reason.startsWith(NOT_CHECKED) ? notLooked(why) : refused(why);
    }
    if (boxReads) {
      if (((await stat(path)).mode & 0o004) === 0) return refused("is not readable by others, as the box reads it");
    }
    return null;
  }
}

/** Why a path may not be an own file; `unread` when that was not to be seen now, so what the file says is not known. */
interface PathProblem {
  why: string;
  unread: boolean;
}

const refused = (why: string): PathProblem => ({ why, unread: false });
const notLooked = (why: string): PathProblem => ({ why, unread: true });

/**
 * Why `path` (links resolved) may not hold the admin's own files, or null: it is Paseo's home, the plugin's data
 * folder, a data root or the box homes' folder, or lies in one, all of which hold what boxes and the daemon write.
 */
export async function closedProblem(
  path: string,
  daemonEnv: NodeJS.ProcessEnv,
  profile: HostProfile,
  dataDir: string,
): Promise<string | null> {
  const homes = boxHomesOf(profile);
  const closed = [paseoHomeOf(daemonEnv), dataDir, ...dataRootsOf(profile), ...(homes === null ? [] : [homes])];
  for (const folder of await Promise.all(closed.map((c) => realpath(c).catch(() => resolve(c))))) {
    if (path === folder || path.startsWith(`${folder}/`)) return "lies in Paseo's home or the plugin's data folder";
  }
  return null;
}

/** The file `path` read without following a link or waiting on a FIFO, at most one byte over the limit. */
async function readFile(path: string): Promise<Buffer | null> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) return null;
    const buffer = Buffer.alloc(OWN_FILE_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
