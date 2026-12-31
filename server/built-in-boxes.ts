import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  BOX_NAME_TAKEN,
  BUILD_FAILED,
  BUILD_NOT_ALLOWED,
  NO_BOX,
  LANGUAGES_BUILD_FAILED,
  LANGUAGES_UNREAD,
  OWN_BUILD_FAILED,
  OWN_CONTAINERFILE_INVALID,
  OWN_RULES_INVALID,
  PREVIEW_PORT_TAKEN,
  STOPPED_WITH_PLUGIN,
  type HomeChoice,
  type PodmanStep,
  type PortMove,
} from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS, type ImageJobFailure } from "../shared/box-image";
import { DEFAULT_BOX_MEMORY, type BoxMemory } from "../shared/box-memory";
import {
  boxRecordText,
  BOXES_FOLDER,
  parseBoxRecord,
  previewPorts,
  previewSlot,
  PREVIEWS_MAX,
  RECORD_FILE,
  type BoxRecord,
} from "../shared/box-record";
import { BOX_NAME_PATTERN, boxNameOf, MAX_BOXES, PREVIEW_PORTS } from "../shared/boxes";
import type { BoxNotUpdatable } from "../shared/box-updates";
import { gitValue, type ChosenGit } from "../shared/git-identity";
import type { PreviewBase } from "../shared/preview-base";
import { gitIdentityOf } from "./git-identity";
import type { ProjectOwner, ProjectOwnersView } from "../shared/project-owner";
import type { HomeWithoutRecord } from "../shared/rpc";
import { paseoHomeOf, projectWorktrees } from "./paseo-worktrees";
import {
  attachmentIds,
  attachmentIdsOf,
  checkAttachmentFolders,
  closeUploads,
  prepareAttachmentFolders,
  sameAttachments,
  type AttachmentIds,
} from "./attachment-folders";
import {
  aloneOnBox,
  boxRuns,
  CREATE_MISSING,
  CREATE_PASTA_TOO_OLD,
  creationMark,
  CREATING_FILE,
  JOB_FILE,
  markCreating,
  markMissing,
  RUN_FILE,
  type MissingMark,
  networkRenewed,
  NO_NETWORK_FILE,
  sessionHolds,
  SESSIONS_FOLDER,
} from "./box-lock";
import type { BoxCommand, RunFailure, RunLimits, RunResult } from "./box-command";
import type { BoxImage, FreshImage } from "./box-image";
import type { BoxLease } from "./box-work";
import { BOX_TIMEOUT_MS, type BoxSource } from "./box-source";
import { boxSwapText, parseBoxSwap, SWAP_FILE, type BoxSwap } from "./box-swap";
import { BOX_CA_FILE, readCertificates, type CaFileNow } from "./ca-file";
import { signedIn, type SignedIn } from "./box-sign-in";
import { SECCOMP_MISSING, writeSeccompProfile, type SeccompProfilePath } from "./box-seccomp";
import { NotOwnFile, type DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import { worktreesInProject } from "./lock-reader.mjs";
import { logLine, outside, type LogText } from "./log-text";
import { boxFilesExit, podmanExit, type PodmanExit } from "./podman-exit";
import { BOX_HOMES_NOT_USABLE, boxHomesOf, dataRootsOf, type HostProfile } from "./host-profile";
import { OWN_FILES, OwnFiles } from "./own-files";
import { chownRuns, ProjectOwners } from "./project-owner";
import { ProjectRules } from "./project-rules";
import {
  asideName,
  BOX_HOME,
  boxContainers,
  boxPorts,
  podmanBoxContainersArgv,
  podmanRenameArgv,
  podmanStateArgv,
  onlyIdles,
  parseRunNote,
  podmanPauseArgv,
  podmanProcessesArgv,
  podmanUnpauseArgv,
  type BoxContainers,
  CA_COPY_FILE,
  podmanCopyArgv,
  RULES_COPY_FILES,
  mountable,
  podmanCaCopyArgv,
  podmanChownArgv,
  podmanOwnGroupArgv,
  podmanStillOfBoxArgv,
  podmanDropSnapshotsArgv,
  NO_SUCH_VOLUME,
  podmanEndProgramsArgv,
  mountsCa,
  mountSources,
  PROGRAMS_END_MS,
  podmanContainerExistsArgv,
  podmanMountsArgv,
  podmanWorkdirArgv,
  workdirOf,
  podmanGitIdentityArgv,
  podmanImageExistsArgv,
  podmanRemoveHomeArgv,
  podmanRightsArgv,
  podmanRmArgv,
  podmanRmSnapshotsArgv,
  podmanRunArgv,
  podmanTakeBackArgv,
  podmanMadeByArgv,
  podmanRmMadeArgv,
  runNoteText,
  runRefusal,
  takenPort,
  type BoxSetup,
  type PodmanArgv,
  type ReadOnlyMount,
  type RunNote,
  type SnapshotFolders,
} from "./podman-boxes";
import { wallMs } from "./time";

/*
 * Creating and deleting a box in built-in mode (spec S5, "What `agentbox` sets up when creating a box"; invariant B29),
 * as the steps of one job of `server/box-actions.ts`. A box is made only for a Paseo project, named by its id: its
 * folder is that project's folder, never one the plugin makes, and deleting a box with its data never touches it. What
 * the plugin keeps per box lies in `boxes/<name>/` of its data folder: the box's home (`home/`) and a record
 * (`box.json`: the preview port and the project folder), so *Set Up Again* keeps the port and *Delete Box* with data
 * frees it and removes every history link into the box's home. Owners change when the box is made (`podman
 * unshare chown`): the home and the project folder each only while it is the daemon user's, and only after the image
 * check and once no file in the project folder is a hard link any more (`ownFiles`, also in box mode; invariant B37);
 * after that the plugin changes no owner and no rights there, until *Take Project Back* gives the project's files, never
 * the home, back to the daemon user once no box of it is there (`takeBack`, invariant B52). A note says how far each of
 * the two came (`server/project-owner.ts`). The rights the daemon user reads the history through the box sets itself.
 *
 * Box mode (the host profile, `server/host-profile.ts`; docs/setup.md, "Box mode: built-in boxes") differs where the
 * daemon runs as the boxes' user and reaches Podman only over its socket, where `podman unshare` does not work: the
 * home lies in the box homes' folder box mode's starter names (a data root, mounted without following links, outside
 * Paseo's home), and the daemon makes it and removes it itself, as the owner of what the box writes; no owner changes
 * and no rights step are needed. The project folder must lie in a data root. Of Paseo's home a box mounts only Paseo's
 * two attachment folders, read-only, mode 0300, without a list (server/attachment-folders.ts; the owner's exception to
 * spec PN, point 2), and the CA only as the host user's copy (the profile's `caCopyFolder`), made anew at each creation
 * and *Set Up Again*. The folders' identities as the box mounts them stand in `ATTACHMENTS_FILE`; before each start
 * they are checked again (`checkAttachments`), and a box that mounts a folder Paseo has since made anew shows in the
 * tab (`attachmentsOld`). A box made outside box mode has its home in its state folder still (`OLD_HOME`): *Set Up
 * Again* and *Create Box* take a copy of it over (`copyOldHome`), made only while no container of the box runs, as
 * Paseo's home is not mounted `nosymfollow` and a running box could put a link in a folder's place meanwhile.
 *
 * A box with a project also mounts Paseo's worktrees folder of that project on itself (S5 16, `worktreesFolder`), made
 * when it is not there, so worktree setup and teardown, agents and terminals in a worktree run in the box; the own
 * starter takes starts there (server/own-starter.ts). The record names the folder. Each start in a worktree links the
 * history of its working folder as creation links the project folder's (`linkHistory`); a worktree Paseo removes
 * leaves its link, which still points only into the box's home, until *Delete Box* with data.
 */

declare const projectBox: unique symbol;

/**
 * What the plugin keeps of the box `name` (its record with port, project and worktrees folder; its home), handed out
 * only to the project folder it belongs to: `BuiltInBoxes.ofProject` alone makes one, and the start and *Create Box*
 * both take the box's kept state only through it (B29).
 */
export interface ProjectBox {
  readonly [projectBox]: true;
  readonly name: string;
  /** The project folder as the caller named it; null for the neutral box (`NO_BOX`). */
  readonly project: string | null;
  /** The box's record, null when there is none (and then no home kept either, but one the user chose for: `keptHome`). */
  readonly record: BoxRecord | null;
}

/** Why `BuiltInBoxes.ofProject` hands the box's kept state to no one: its fixed kind and why, for the log. */
export interface NotThisProject {
  notThis: "otherProject" | "keptWithoutRecord";
  why: string;
}

/** A Paseo project as the job looks it up: its id and folder. */
export interface ProjectFolder {
  id: string;
  rootPath: string;
}

/** Which project *Take Project Back* is for, and how long it may take. */
export interface TakeBack {
  /** The Paseo project id. */
  project: string;
  projects: () => Promise<readonly ProjectFolder[]>;
  timeoutMs: number;
}

export interface BuiltInBoxesOptions {
  /** The one runner of Podman; it holds the stop check. */
  command: BoxCommand;
  data: DataFolder;
  /**
   * The image line's build, which *Set Up Again* runs first or joins, and *Create Box* when the image is not there yet;
   * and the image a new box starts from.
   */
  image: Pick<BoxImage, "fresh" | "job" | "target" | "standIn" | "recent" | "ready" | "missed" | "tidy" | "work">;
  /** The daemon's environment, for its user's home and Paseo's. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile: box mode with its folders, and the boxes' settings. */
  profile: HostProfile;
  /** The CA file launches get now (the setting, else the one fetched from the proxy), or null for none. */
  caFile: () => Promise<CaFileNow>;
  /** How many preview addresses a box made now gets (`shared/box-settings.ts`); 1 when not given. Never rejects. */
  previews?: (() => Promise<number>) | undefined;
  /** The Git name and e-mail chosen for the boxes; null while that can't be read, none chosen when not given. Never rejects. */
  git?: (() => Promise<ChosenGit | null>) | undefined;
  /** How much memory the box `name` may use, in GB; the default when not given. Never rejects. */
  memory?: ((name: string) => Promise<BoxMemory>) | undefined;
  /** Ends what the plugin itself runs in the box `name` unseen (the app's background fetch), right before its swap. */
  endBackground?: ((name: string) => Promise<void>) | undefined;
  /** Runs `drop`, which removes the box `name`'s snapshots, so that nothing makes them again (`BoxSnapshots.drop`). */
  dropSnapshots?: (name: string, drop: () => Promise<BoxOutcome | null>) => Promise<BoxOutcome | null>;
  /** The user id a folder belongs to, for tests, which have one user only. */
  ownerOf?: ((folder: string) => Promise<number>) | undefined;
  /** Replaces `LOOK_AGAIN_MS`, for tests. */
  lookAgainMs?: number;
  /** Replaces `SESSIONS_GONE_MS`, for tests. */
  sessionsGoneMs?: number;
  log: (text: LogText) => void;
  /** The host's agent rules; by default those the daemon's environment names. */
  own?: Pick<OwnFiles, "read">;
}

/**
 * How long, and how often, a swap looks again when something runs in the box without a session: a session's end is
 * done in the box a moment after its starter's, by its watcher in two calls 5 s apart when the starter was killed, as a
 * background fetch's is (`AppGit.endBackground`).
 */
const LOOK_AGAIN_MS = 10_000;
const LOOK_EVERY_MS = 500;
/** Beyond the time a box's programs have to end (`PROGRAMS_END_MS`): how long the exec that asks them may take. */
const ASK_SPARE_MS = 5_000;
/** How long a forced *Stop* waits for the sessions it ended, and looks whether one of them started the box again. */
const SESSIONS_GONE_MS = 5_000;

/** How long the boxes answer waits for whose the projects' files are (`BuiltInBoxes.projectOwners`). */
export const OWNERS_MS = 2_000;

/** The largest CA file a box gets the certificates of: a system's whole bundle fits. */
const CA_MAX_BYTES = 1024 * 1024;
/** The same in box mode, where the certificates go to the helper container as one argument. */
const CA_MAX_BYTES_BOX_MODE = 64 * 1024;

/** What is kept of what one Podman step prints; its time is what is left of the job's. */
const STEP_LIMITS: Omit<RunLimits, "timeoutMs"> = { maxBytes: 64 * 1024, whenOver: "cut", stderr: true };

/** Claude Code's folder name for the project folder `path`: every character but a letter or a digit becomes `-`. */
export function transcriptsSlug(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

/** Claude Code shortens longer names with a hash of its own; the plugin then makes no history link. */
const SLUG_MAX = 200;

/** The box's state folder in the plugin's data folder: its record, its home outside box mode, its lock files. */
export function boxStateFolder(data: Pick<DataFolder, "dir">, box: string): string {
  return join(boxesFolder(data), box);
}

/**
 * The mark in a box's state folder that its rights step is still to run: written before creation runs the box (outside
 * box mode, with a project folder), gone once the step ended 0, at creation or at *Set Up Again*, which runs it only
 * while the mark is there (B30).
 */
export const RIGHTS_FILE = "rights";

/**
 * The file in a box's state folder, in box mode, with the identities of Paseo's attachment folders as the box mounts
 * them (`AttachmentIds`), written each time the box runs set up, at creation and at *Set Up Again*.
 */
export const ATTACHMENTS_FILE = "attachments.json";

/** The home of a box in its state folder: its home outside box mode, in box mode the one it had before. */
const OLD_HOME = "home";
/** Where *Delete Box* with data puts `OLD_HOME` before it removes it (`removedHomes`). */
const REMOVED_HOME = "home-removed";
/** The Git identity of a new home while it is written: it gets its name once it is whole (`writeGitIdentity`). */
const NEW_IDENTITY = ".gitconfig.agentbox-new";
/** The note of *Delete Box* while Podman removes the container: a swap with nothing to undo, whose container goes. */
const DELETING: BoxSwap = {
  there: true,
  running: true,
  worktrees: undefined,
  home: null,
  done: true,
  deletes: true,
};
/**
 * Whether the note `swap` vouches for the container put aside as the box's own: its *Set Up Again* put that very one
 * there, once none lay there. A note that cannot be read, a deletion's and one of a box without a container know nothing
 * of it. Pure.
 */
const vouches = (swap: BoxSwap | null) => swap !== null && swap.there && swap.worktrees !== undefined;
/** How many folders and files skipped by `ownFiles` the log names, a line each. */
const SKIPPED_NAMED = 10;
/** How long ending a swap may take when *Set Up Again* failed, whose own time may be up, or at the plugin's start. */
const SWAP_BACK_MS = 60_000;
/** The time the plugin's start gives the rest of a deleted box's home; a deletion that comes meanwhile waits for it. */
const HOMES_GONE_MS = 2 * 60_000;
/** How long the plugin's stop may wait for a copy to be cleaned up, in ms; the next try removes the rest. */
const STOP_CLEAN_MS = 500;

/** Without settings no Git name is chosen: the daemon user's own goes into the boxes. */
const noneChosen = (): Promise<ChosenGit> => Promise.resolve({ name: "", email: "" });

/** The folder of all boxes' state folders. */
export function boxesFolder(data: Pick<DataFolder, "dir">): string {
  return join(data.dir, BOXES_FOLDER);
}

/** The transcripts folder of the project folder `project` inside its box; null when Claude's name is too long. */
export function transcriptsInBox(project: string): string | null {
  const slug = transcriptsSlug(project);
  return slug.length > SLUG_MAX ? null : `${BOX_HOME}/.claude/projects/${slug}`;
}

/** The two values as a Git configuration file, each quoted, `\` and `"` escaped. */
function gitConfig(name: string | null, email: string | null): string {
  const quoted = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const lines = ["[user]"];
  if (name !== null) lines.push(`\tname = ${quoted(name)}`);
  if (email !== null) lines.push(`\temail = ${quoted(email)}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Why no history link was made: Claude's name for the folder is too long, something else is at its place, or another
 * box's project has that name or its link (`historyFree`).
 */
type HistoryMissing = "too long" | "taken" | "another box's";

/**
 * How a box action ended (`server/box-actions.ts`): done, refused because a session holds the box (`inUse`), refused
 * otherwise (the step of Podman that ended with another exit code, and that code and why for the log), or failed with a
 * fixed kind and a reason for the log (`build`: its image build failed, whatever the kind). `found`: a creation that made
 * nothing, as the box was there already or came back with the end of what was cut off. `deleted`: a deletion that was to
 * take the project back too, whose box is gone and whose files are not all back. `moved`: the box has another preview port
 * since (B314), however the steps after its run ended, and with it `taken` as `boxJobSchema` has it.
 */
export type BoxOutcome = { moved?: PortMove; taken?: number | null } & (
  | { kind: "done"; found?: true }
  | { kind: "inUse" }
  | { kind: "refused"; step: PodmanStep; why: LogText; deleted?: true }
  | {
      kind: "failed";
      failure: RunFailure;
      reason: LogText;
      build?: true;
      port?: number;
      stays?: true;
      deleted?: true;
    }
);
/** A failed action's outcome. */
export type Failed = Extract<BoxOutcome, { kind: "failed" }>;

/** Why `step` was refused, for the log; a step through a box's files names none of them (`boxFilesExit`). */
function whyRefused(step: PodmanStep, run: PodmanExit): LogText {
  if (step === "rm") return boxFilesExit(run, { own: false });
  return step === "chown" || step === "takeBack" || step === "removeHome"
    ? boxFilesExit(run, { own: true })
    : podmanExit(run);
}
const refused = (step: PodmanStep, run: PodmanExit): BoxOutcome => ({
  kind: "refused",
  step,
  why: whyRefused(step, run),
});
const done = (): BoxOutcome => ({ kind: "done" });
/** A creation that finds its box there, as its outcome. */
const boxFound = (): BoxOutcome => ({ kind: "done", found: true });
/** A run that gave no exit code, as an action's outcome. */
export const failedRun = (run: RunResult & { ok: false }): Failed => ({
  kind: "failed",
  failure: run.kind,
  reason: run.reason,
});
/** *Create Box* for a project folder whose chat history name another box's project has (`historyFree`). */
const historyTaken: Failed = {
  kind: "failed",
  failure: "sharedHistoryName",
  reason: outside("another box's project folder has the project folder's chat history name"),
};
/** What a container of the box mounts could not be read, as an action's outcome. */
const mountsNotRead: Failed = {
  kind: "failed",
  failure: "cannotStart",
  reason: outside("the box's mounts could not be read"),
};
/** A container that mounts the project's folder is there, as the outcome of taking the project back (B52). */
const boxStillThere: Failed = {
  kind: "failed",
  failure: "boxStillThere",
  reason: outside("a container that mounts the project folder is there"),
};
/** Something still changes the project's files, or may, as an action's outcome: no owner is changed beside it (B52). */
const inChange = (why: string): Failed => ({ kind: "failed", failure: "filesInChange", reason: outside(why) });
/** How `chown` ends that was refused at some entries and went through all the rest. */
const REFUSED_SOME = 1;

/** The project folder is another user's, and no box's, as the outcome of taking it back (B52). */
const ofOthers: Failed = {
  kind: "failed",
  failure: "filesOfOthers",
  reason: outside("the project folder is another user's, and nothing in it the box's"),
};
/** In box mode the folders were the boxes' user's before, and no owner ever changes. */
const notInBoxMode: Failed = {
  kind: "failed",
  failure: "cannotStart",
  reason: outside("in box mode no box was given the project's files"),
};
/** A container of the box's name is there already, as an action's outcome. */
const nameTaken: Failed = { kind: "failed", failure: "nameTaken", reason: outside(BOX_NAME_TAKEN) };
/** *Set Up Again* of the box `name` while a container that is not its own has the name its old one is to get (`ownAside`). */
const asideTaken = (name: string): BoxOutcome => ({
  kind: "refused",
  step: "setAside",
  why: logLine`the container ${outside(asideName(name))} is not this box's`,
});
/** A start of a box that mounts a worktrees folder in its project folder (`worktreesInProject`), as an action's outcome. */
const oldWorktrees: Failed = {
  kind: "failed",
  failure: "worktreesInProject",
  reason: outside("the box mounts a worktrees folder in its project folder"),
};
/** An update of a box without a container (B40), as an action's outcome. */
const noContainer: Failed = {
  kind: "failed",
  failure: "noContainer",
  reason: outside("the box has no container"),
};
/** An update that would take the proxy's CA from the box (B40), as an action's outcome. */
const noCa: Failed = {
  kind: "failed",
  failure: "noCa",
  reason: outside("the box has the proxy's CA, and there is none to be had now"),
};
/** What lies at the place of the box's home is a link or a file, as an action's outcome. */
const homeNoFolder: Failed = { kind: "failed", failure: "cannotStart", reason: outside("the box home is no folder") };
/** Why a home without a record is no project's (`BuiltInBoxes.ofProject`), for the log. */
const KEPT_WHY = "the box's kept home has no record that names its project folder";
/** A job past its time limit, as an action's outcome. */
const timedOut = (left: Deadline): Failed => ({
  kind: "failed",
  failure: "timeout",
  reason: logLine`timeout after ${outside(left.ms)} ms`,
});
const noFolder = (why: string): Failed => ({ kind: "failed", failure: "noProjectFolder", reason: outside(why) });

/** How an image build that did not end done ends *Set Up Again* and *Create Box*: its fixed reason as the job's. */
const BUILD_FAILURES: Record<ImageJobFailure | typeof BUILD_NOT_ALLOWED, RunFailure> = {
  [BUILD_NOT_ALLOWED]: "buildNotAllowed",
  [BUILD_FAILED]: "imageBuildFailed",
  "timed out": "timeout",
  "ended by a signal": "signal",
  "could not start": "cannotStart",
  [STOPPED_WITH_PLUGIN]: "stopped",
  [OWN_CONTAINERFILE_INVALID]: "ownContainerfile",
  [OWN_BUILD_FAILED]: "ownBuildFailed",
  [LANGUAGES_BUILD_FAILED]: "languagesBuildFailed",
  [LANGUAGES_UNREAD]: "languagesUnread",
  [OWN_RULES_INVALID]: "ownRules",
};

/**
 * The image *Set Up Again* takes: `build` one built anew, `there` the one that is there (built only while it is
 * missing), `recent` the one that is there while it is younger than `RECENT_IMAGE_MS`, else one built anew.
 */
export type RenewImage = "build" | "there" | "recent";

/** An image that could not be had without a build, as an action's outcome: this one's alone, not a whole *Update All*'s. */
const withoutBuild = (failure: keyof typeof BUILD_FAILURES): Failed => ({
  kind: "failed",
  failure: BUILD_FAILURES[failure],
  reason: logLine`image: ${outside(failure)}`,
});
/** An image build that did not end done, as an action's outcome. */
const buildFailed = (failure: keyof typeof BUILD_FAILURES): Failed => ({
  ...withoutBuild(failure),
  reason: logLine`image build: ${outside(failure)}`,
  build: true,
});

/** What `BuiltInBoxes.port` chose for a box: its first preview port, and the worktrees folder it mounts. */
interface BoxPlace {
  port: number;
  worktrees: string | null;
}
/** What *Create Box* or a start asked of a creation (`BuiltInBoxes.create`). */
interface Creation {
  choice: HomeChoice | null;
  gives: () => void;
  keepsPort: boolean;
}
/** How many preview ports a box tries while other programs hold them. */
const PORT_TRIES = 10;
/** A box's run or start that another program's hold on its preview port `port` ended. */
const portTaken = (port: number): Failed => ({
  kind: "failed",
  failure: "portTaken",
  reason: logLine`${outside(PREVIEW_PORT_TAKEN)}: ${outside(port)}`,
  port,
});
/** Whether a box's run ended as another program holds one of its preview ports. */
const portIsTaken = (ran: BoxOutcome | null): ran is Failed => ran?.kind === "failed" && ran.failure === "portTaken";
/** Whether no container of the box with this record ever ran, so nobody knows its preview address yet. */
const neverMade = (record: BoxRecord | null) => record === null || record.made === false;

/** The proxy's CA for a box that is made now (`BuiltInBoxes.caSource`). */
type CaSource =
  | { kind: "none" }
  /** `why`: the rest of the log line of a box that gets none; null for one without a line. */
  | { kind: "missing"; why: LogText | null }
  /** `copyFolder`: in box mode where the host user's copy goes, else null. */
  | { kind: "file"; file: string; fetched: boolean; pem: string; copyFolder: string | null };
/** Whether a paused box goes on for its swap now, from its `unpause` until its `stop` is done; else it is paused again. */
interface Thaw {
  goesOn: boolean;
}

/**
 * How a swap ended: the box has a container of its own (the new one, or the old one again), or none; `withOld` with the
 * new container there and the old one not yet removed.
 */
type Left = "there" | "gone" | "withOld";

export class BuiltInBoxes {
  /**
   * One record write at a time (`claim`), so two new boxes never take the same port, and no two boxes, made or set up
   * again at once, take folders one inside the other.
   */
  private records: Promise<unknown> = Promise.resolve();
  /**
   * The preview port people knew of each box before its last job changed anything (`knowPort`), and which port that job found
   * taken there (`onFreePort`), for `sayingMove`.
   */
  private readonly movesFrom = new Map<string, { from: number; taken: number | null }>();
  /** The boxes whose container a *Set Up Again* of this plugin swaps now: `settle` leaves their note to it. */
  private readonly swapping = new Set<string>();
  /** The `settle` under way of each box, joined by whoever comes next. */
  private readonly settling = new Map<string, Promise<Left | BoxOutcome | null>>();
  /** The `renewHistoryLinks` under way of each box, joined by whoever comes next. */
  private readonly renewingLinks = new Map<string, Promise<void>>();
  /** The boxes whose removed homes the plugin's start removes the rest of (`clearRemoved`). */
  private readonly clearing = new Map<string, Promise<void>>();

  /** The boxes whose old home could not be copied at the last try (`copyOldHome`). */
  private readonly copyFailed = new Set<string>();

  private readonly own: Pick<OwnFiles, "read">;
  private readonly projectRules: Pick<ProjectRules, "read" | "prune">;
  private readonly owners: ProjectOwners;
  /** The project folder each box's job gives back now, by box name: none of another box, nor in or above one (`reserve`). */
  private readonly takingBack = new Map<string, string>();

  constructor(private readonly options: BuiltInBoxesOptions) {
    this.owners = new ProjectOwners(options.data, options.ownerOf);
    this.own =
      options.own ??
      new OwnFiles({
        command: options.command,
        daemonEnv: options.daemonEnv,
        profile: options.profile,
        dataDir: options.data.dir,
      });
    this.projectRules = new ProjectRules({
      command: options.command,
      daemonEnv: options.daemonEnv,
      profile: options.profile,
      dataDir: options.data.dir,
    });
  }

  private recordPath(name: string): string {
    return join(boxStateFolder(this.options.data, name), RECORD_FILE);
  }

  private homePath(name: string): string {
    const homes = boxHomesOf(this.options.profile);
    return homes === null ? this.oldHomePath(name) : join(homes, name);
  }

  /** The home the box `name` has, or had, outside box mode. */
  private oldHomePath(name: string): string {
    return join(boxStateFolder(this.options.data, name), OLD_HOME);
  }

  /**
   * In box mode, where the copy of the box `name`'s old home grows, beside the home it becomes: no box has a name with a
   * dot. Null outside box mode.
   */
  private homeCopyPath(name: string): string | null {
    const homes = boxHomesOf(this.options.profile);
    return homes === null ? null : join(homes, `.taking-over-${name}`);
  }

  /**
   * Each home the box `name` may have, and where *Delete Box* with data puts it before it removes it, in the same folder
   * and under no box's name. So a removal that fails, is cut off or outlives the plugin leaves nothing at a home's place,
   * and never reaches the home of a box made meanwhile. The one from outside box mode is first: while the box's own is
   * there, no creation takes that one over again (B166).
   */
  private removedHomes(name: string): { home: string; removed: string }[] {
    const old = { home: this.oldHomePath(name), removed: join(boxStateFolder(this.options.data, name), REMOVED_HOME) };
    const homes = boxHomesOf(this.options.profile);
    return homes === null ? [old] : [old, { home: join(homes, name), removed: join(homes, `.removed-${name}`) }];
  }

  /** The base of a new box's `PREVIEW_URL`, the host profile's. */
  private previewBase(): PreviewBase {
    return this.options.profile.settings.preview.base;
  }

  /** Whether the daemon runs in box mode, also one the plugin refuses (`boxHomesProblem` then stops every creation). */
  private get boxMode(): boolean {
    return this.options.profile.kind !== "host";
  }

  /**
   * In box mode, whether the box homes' folder may hold the homes now: a folder reached without links, and neither the
   * daemon user's home, Paseo's home or the plugin's data folder, nor in or above one. That it is a path a box mounts,
   * beside the data roots, the host profile has checked once (`server/host-profile.ts`); this checks only what the file
   * system says at each creation.
   */
  private async boxHomesUsable(): Promise<boolean> {
    const homes = boxHomesOf(this.options.profile);
    if (homes === null) return false;
    try {
      if (!(await lstat(homes)).isDirectory() || (await realpath(homes)) !== homes) return false;
    } catch {
      return false;
    }
    for (const other of await this.ownFolders()) {
      if (other === homes || inside(other, homes) || inside(homes, other)) return false;
    }
    return true;
  }

  /**
   * In box mode, why the box homes' folder holds no homes, for the log: box mode the plugin refuses with its sentence;
   * null when it may, and outside box mode.
   */
  private async boxHomesProblem(): Promise<BoxOutcome | null> {
    const { profile } = this.options;
    if (profile.kind === "refused") return { kind: "failed", failure: "cannotStart", reason: outside(profile.reason) };
    if (profile.kind === "host" || (await this.boxHomesUsable())) return null;
    return {
      kind: "failed",
      failure: "cannotStart",
      reason: outside(BOX_HOMES_NOT_USABLE),
    };
  }

  /** The daemon user's home, Paseo's home and the plugin's data folder, each with its links resolved. */
  private ownFolders(): Promise<string[]> {
    const { daemonEnv, data } = this.options;
    return Promise.all([daemonEnv.HOME || homedir(), this.paseoHome(), data.dir].map(real));
  }

  /** Paseo's home, where its uploads folder lies: `PASEO_HOME`, else Paseo's default. */
  private paseoHome(): string {
    return paseoHomeOf(this.options.daemonEnv);
  }

  /**
   * Paseo's worktrees folder of the project folder `project` (server/paseo-worktrees.ts) when a box may mount it, else
   * why not: a folder reached without links where it is there; never the project folder or above it; never the daemon
   * user's home, Paseo's home or the plugin's data folder, nor above one, nor in the data folder. In box mode the rules
   * of the data roots: in one (mounted `nosymfollow`), not in Paseo's home, nor in, at or above the box homes' folder.
   * Never a folder of another box than `name`, nor in or above one (`othersFolders`). Makes nothing. Never throws.
   */
  private async worktreesCheck(name: string, project: string): Promise<{ folder: string } | { why: string }> {
    const folder = await projectWorktrees(this.options.daemonEnv, project);
    if (folder === null) return { why: "Paseo's config.json could not be read" };
    if (!mountable(folder)) return { why: "its path is not one a box mounts" };
    // The folder, or where it is not there yet the nearest folder above it, reached without links: nothing is made
    // through a link.
    if (!(await linkFree(folder))) return { why: "it is reached through a link" };
    if (folder === project || inside(project, folder)) return { why: "it holds the project folder" };
    if (inside(folder, project)) return { why: "it lies in the project folder" };
    const [home = "", paseoHome = "", dataDir = ""] = await this.ownFolders();
    for (const own of [home, paseoHome, dataDir])
      if (own === folder || inside(own, folder)) return { why: "it holds the daemon's own" };
    if (inside(folder, dataDir)) return { why: "it lies in the plugin's data folder" };
    // As for a project folder: nothing in a hidden folder directly in the home, but in Paseo's home (its default).
    if (inside(folder, home) && folder.slice(home.length + 1).startsWith(".") && !inside(folder, paseoHome))
      return { why: "it lies in a hidden folder of the daemon user's home" };
    const homes = boxHomesOf(this.options.profile);
    if (homes !== null) {
      if (!dataRootsOf(this.options.profile).some((root) => inside(folder, root)))
        return { why: "it lies in no data root" };
      if (inside(folder, paseoHome)) return { why: "it lies in Paseo's home" };
      if (folder === homes || inside(folder, homes) || inside(homes, folder))
        return { why: "it lies in or above the box homes' folder" };
    }
    if (meets(folder, await this.othersFolders(name))) return { why: `it ${OTHER_BOX}` };
    return { folder };
  }

  /**
   * The worktrees folder the box `name` of the project folder `project` mounts: checked (`worktreesCheck`), made when it is not
   * there (and the folders above it), then checked again to be a folder reached without links. Null with a log line
   * when there is none to mount. The own starter takes it for a start while the box is being created, so it takes
   * only a folder the creation can mount. Never throws.
   */
  async worktreesFolder(name: string, project: string): Promise<string | null> {
    const checked = await this.worktreesCheck(name, project);
    let why = "why" in checked ? checked.why : null;
    if ("folder" in checked) {
      const { folder } = checked;
      try {
        await mkdir(folder, { recursive: true });
        if ((await lstat(folder)).isDirectory() && (await realpath(folder)) === folder) return folder;
        why = "it is no folder reached without links";
      } catch (error) {
        why = `it could not be made (${errorCode(error)})`;
      }
    }
    this.options.log(logLine`box: no worktrees folder to mount, ${outside(why ?? "")}`);
    return null;
  }

  /**
   * Whether a box may get the project folder `project` (links resolved): never the daemon user's home, Paseo's home or
   * the plugin's data folder, nor a folder above one; nothing inside Paseo's home or the data folder; inside the home
   * nothing in a hidden folder directly in it (`~/.claude`, `~/.ssh`, `~/.config`, …), so `~/code/shop` may. Each own
   * folder counts with its links resolved (as written, normalized, when it is not there).
   */
  private async mayHold(project: string): Promise<boolean> {
    const [home = "", ...closed] = await this.ownFolders();
    const homes = boxHomesOf(this.options.profile);
    if (homes !== null) {
      // Box mode: only in a data root, never in the box homes' folder (another box's home).
      if (!dataRootsOf(this.options.profile).some((root) => inside(project, root))) return false;
      closed.push(homes);
    }
    for (const own of [home, ...closed]) if (own === project || inside(own, project)) return false;
    if (closed.some((own) => inside(project, own))) return false;
    return !(inside(project, home) && project.slice(home.length + 1).startsWith("."));
  }

  /**
   * The folders every box but `name` mounts writable, from their records (`box.json`): its project folder and its
   * worktrees folder, each with its links resolved, and the worktrees folder the old container of a swap not yet ended
   * mounts (`BoxSwap`); and each project folder that is given back now (`takingBack`), whose box may have no record any
   * more. A box whose record is not one has none. Never throws.
   */
  private async othersFolders(name: string): Promise<string[]> {
    const folders = [...this.takingBack].filter(([other]) => other !== name).map(([, folder]) => folder);
    for (const other of await readdir(boxesFolder(this.options.data)).catch(() => [] as string[])) {
      if (other === name) continue;
      // The note on both sides of the record: a swap writes the note first and removes it last.
      const before = await this.swap(other);
      const record = await this.record(other);
      if (record === null) continue;
      const old = [before, await this.swap(other)].map(
        (swap) => (swap?.done === false ? swap.worktrees : null) ?? null,
      );
      for (const folder of [record.project, record.worktrees, ...old])
        if (folder !== null) folders.push(await real(folder));
    }
    return folders;
  }

  /** The daemon user's history link for a project folder, and where it points; null when Claude's name is too long. */
  private historyLink(name: string, project: string): { path: string; target: string; inBox: string } | null {
    const inBox = transcriptsInBox(project);
    if (inBox === null) return null;
    const slug = transcriptsSlug(project);
    const home = this.options.daemonEnv.HOME || homedir();
    return {
      path: join(home, ".claude", "projects", slug),
      target: join(this.homePath(name), ".claude", "projects", slug),
      inBox,
    };
  }

  /**
   * Links the daemon user's history of the working folder `folder` of a start in a worktree into the box `name`'s home,
   * as creation links the project folder's: none when Claude's name for it is too long or something else is at its
   * place (each a log line); a link that is there already stays. The rights to read it the own starter sets from
   * inside the box (outside box mode). Never throws.
   */
  linkHistory(box: ProjectBox, folder: string): Promise<void> {
    const { name } = box;
    return this.placeHistoryLink(name, folder, (why) =>
      why === "too long"
        ? logLine`box ${outside(name)}: no history link for a worktree, its path is too long`
        : why === "taken"
          ? logLine`box ${outside(name)}: no history link for a worktree, something else is at its place`
          : logLine`box ${outside(name)}: no history link for a worktree, another box's project has its name`,
    );
  }

  /**
   * Makes the daemon user's history link of the folder `folder` into the box `name`'s home; a link that is there
   * already stays. When there is none to make, as Claude's name for the folder is too long or something else is at its
   * place, logs the line `said` gives for why. Never throws.
   */
  private async placeHistoryLink(name: string, folder: string, said: (why: HistoryMissing) => LogText): Promise<void> {
    const history = this.historyLink(name, folder);
    if (history === null) return this.options.log(said("too long"));
    if (!(await this.historyFree(name, folder))) return this.options.log(said("another box's"));
    const linked = await this.options.data.link(history.target, history.path).catch(() => false);
    if (!linked) this.options.log(said("taken"));
  }

  /** The log line of a project folder's history link that `action` (`new`, `renew`) could not make. */
  private projectLinkSaid(action: "new" | "renew", name: string): (why: HistoryMissing) => LogText {
    return (why) =>
      why === "too long"
        ? logLine`box ${outside(action)}: no history link for ${outside(name)}, the project path is too long`
        : why === "taken"
          ? logLine`box ${outside(action)}: no history link for ${outside(name)}, something else is at its place`
          : logLine`box ${outside(action)}: no history link for ${outside(name)}, another box's project has its name`;
  }

  /**
   * Removes every link in the daemon user's Claude projects folder that points into the box `name`'s home, also the one
   * it had outside box mode (its target resolved): the project folder's and those of its worktrees (`linkHistory`), also of worktrees that are gone.
   * Anything else stays. Throws when the folder is there but cannot be read.
   */
  private async unlinkHistory(name: string): Promise<void> {
    const home = this.homePath(name);
    for (const link of await this.historyLinksInto(home, this.oldHomePath(name)))
      await this.options.data.unlink(link.target, link.path);
  }

  /**
   * The links in the daemon user's Claude projects folder that point into one of `homes` (resolved): each link's path,
   * its target as written and the target's path below that home. Throws when the folder is there but cannot be read.
   */
  private async historyLinksInto(...homes: string[]): Promise<{ path: string; target: string; below: string }[]> {
    const folder = join(this.options.daemonEnv.HOME || homedir(), ".claude", "projects");
    const entries = await readdir(folder).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return [] as string[];
      throw error;
    });
    const links: { path: string; target: string; below: string }[] = [];
    for (const entry of entries) {
      const path = join(folder, entry);
      const target = await readlink(path).catch(() => null);
      if (target === null) continue;
      const at = resolve(folder, target);
      const home = homes.find((h) => inside(at, h));
      if (home !== undefined) links.push({ path, target, below: at.slice(home.length + 1) });
    }
    return links;
  }

  /**
   * In box mode, points every history link into the box `name`'s old home (`OLD_HOME`), the project folder's and those of
   * worktrees, to the same place in its home now, which has the chats. One at a time for a box, as starts come at once: a
   * call while one runs joins it. Outside box mode nothing. Never throws.
   */
  private renewHistoryLinks(name: string): Promise<void> {
    if (!this.boxMode) return Promise.resolve();
    const underWay = this.renewingLinks.get(name);
    if (underWay !== undefined) return underWay;
    const { data, log } = this.options;
    const run = (async () => {
      try {
        for (const link of await this.historyLinksInto(this.oldHomePath(name))) {
          await data.relink(link.target, join(this.homePath(name), link.below), link.path);
        }
      } catch (error) {
        log(logLine`box ${outside(name)}: its history links to its old home stay (${outside(errorCode(error))})`);
      }
    })().finally(() => this.renewingLinks.delete(name));
    this.renewingLinks.set(name, run);
    return run;
  }

  /**
   * Before a start in the box `name`, in box mode: the history links a *Set Up Again* or *Create Box* cut off before
   * `renewHistoryLinks` left pointing into the box's old home lead to its home now; not while a swap may still give the
   * box its old home back. Never throws.
   */
  async mendHistoryLinks(name: string): Promise<void> {
    if (!this.boxMode || !(await exists(this.oldHomePath(name))) || !(await exists(this.homePath(name)))) return;
    if ((await this.swap(name))?.done !== false) await this.renewHistoryLinks(name);
  }

  /** Whether the box `name` has a record (a box made, also one deleted without its data). */
  async hasRecord(name: string): Promise<boolean> {
    return (await this.record(name)) !== null;
  }

  /** Whether the box `name` has no record file at all; false also when that can't be told. Never throws. */
  recordGone(name: string): Promise<boolean> {
    return lstat(this.recordPath(name)).then(
      () => false,
      (error: unknown) => errorCode(error) === "ENOENT",
    );
  }

  /**
   * Why the box `name` can't be updated at all, null when it can: without a record or its project folder *Set Up Again*
   * has nothing to go by. Only a first look, `renew` checks all of it. Never throws.
   */
  async notUpdatable(name: string): Promise<BoxNotUpdatable | null> {
    const record = await this.record(name);
    if (record === null) return "noRecord";
    if (record.project === null) return null;
    const there = await lstat(record.project).catch(() => null);
    return there?.isDirectory() === true ? null : "noProjectFolder";
  }

  /**
   * The kept state of the box `name` for the project folder `project` (null: the neutral box), the one comparison of
   * a box's owner (B29): a record that names another folder (links resolved on both sides) or the neutral box's for a
   * project, and a home kept without a readable record, are no project's; the latter in box mode only until the user says
   * in *Create Box* what becomes of it (`choice`, `keptHome`). Never throws.
   */
  async ofProject(
    name: string,
    project: string | null,
    choice: HomeChoice | null = null,
  ): Promise<ProjectBox | NotThisProject> {
    const record = await this.record(name);
    if (record !== null && !(await sameFolder(record.project, project)))
      return { notThis: "otherProject", why: "the box's kept home and record belong to another project folder" };
    const chosen = choice !== null && this.boxMode;
    if (record === null && project !== null && !chosen && (await exists(this.homePath(name))))
      return { notThis: "keptWithoutRecord", why: KEPT_WHY };
    return { name, project, record } as ProjectBox;
  }

  /** Whether Claude Code and Codex have a login in the box's home (`server/box-sign-in.ts`), only a hint. Never throws. */
  signedIn(box: ProjectBox): Promise<SignedIn> {
    return signedIn(this.homePath(box.name));
  }

  /**
   * Whether the history name Claude gives the working folder `folder` of a start in the box `box` is free for it
   * (`historyFree`): else Paseo would read, and on a rewind write, another box's chats as this start's. Never throws.
   */
  historyFreeFor(box: ProjectBox, folder: string): Promise<boolean> {
    return this.historyFree(box.name, folder);
  }

  /**
   * Whether the history name Claude gives the folder `folder` is free for the box `name`: no other box's record names
   * a project folder of the same name (`/code/a-b` and `/code/a/b`), and the daemon user's link of that name, when there
   * is one, points into no other box's home. Never throws.
   */
  private async historyFree(name: string, folder: string): Promise<boolean> {
    const slug = transcriptsSlug(folder);
    for (const other of await readdir(boxesFolder(this.options.data)).catch(() => [] as string[])) {
      if (other === name) continue;
      const project = (await this.record(other))?.project ?? null;
      if (project !== null && transcriptsSlug(project) === slug) return false;
    }
    const history = this.historyLink(name, folder);
    if (history === null) return true;
    const target = await readlink(history.path).catch(() => null);
    if (target === null) return true;
    const owner = this.homeOwner(resolve(dirname(history.path), target));
    return owner === null || owner === name;
  }

  /** The box whose home, in box mode also the one it had outside it, `path` lies in, or null when it lies in none. */
  private homeOwner(path: string): string | null {
    const homes = boxHomesOf(this.options.profile);
    if (homes !== null && inside(path, homes)) return path.slice(homes.length + 1).split("/")[0] ?? null;
    const base = boxesFolder(this.options.data);
    if (!inside(path, base)) return null;
    const [box = "", below] = path.slice(base.length + 1).split("/");
    return below === OLD_HOME ? box : null;
  }

  /**
   * How a creation of the box `name` for the project `projectId` ends when the box is there already, before anything of
   * it is marked or changed: null when it is not (no record, or no container Podman's list gives as the box; one that
   * only has its name is not the box; `source` is the one reader of that list). `nameTaken` for the box's own
   * project, `otherProjectData` for another, and
   * failed when the list or the project cannot be told. Never throws.
   */
  async alreadyThere(
    name: string,
    projectId: string | null,
    projects: () => Promise<readonly ProjectFolder[]>,
    source: Pick<BoxSource, "read">,
  ): Promise<Failed | null> {
    if (!(await this.hasRecord(name))) return null;
    await this.options.image.work.opened();
    const list = await source.read();
    if (!list.available) {
      // The list does not say why: a stop, a refused Podman (B16, B26) or none there ends the next step alike.
      const left = this.options.command.deadline(BOX_TIMEOUT_MS);
      const why = await this.containerThere(name, left);
      left.release();
      if (typeof why !== "boolean" && why.kind === "failed") return why;
      return { kind: "failed", failure: "cannotStart", reason: outside("the box list could not be read") };
    }
    if (!list.boxes.some((box) => box.name === name)) return null;
    let project: string | null = null;
    if (projectId !== null) {
      const left = this.options.command.deadline(BOX_TIMEOUT_MS);
      const all = await left.run(left.ms, projects).catch(() => []);
      left.release();
      const found = all.find((p) => p.id === projectId);
      if (found === undefined) return noFolder("no such project");
      project = found.rootPath;
    }
    const own = await this.ofProject(name, project);
    return "notThis" in own ? { kind: "failed", failure: "otherProjectData", reason: outside(own.why) } : nameTaken;
  }

  /**
   * Creates the box `name` for the Paseo project `projectId`, which `projects` lists, with `choice` for a home no record
   * gives to a project (`keptHome`); with `projectId` null the
   * neutral box (`NO_BOX`, no other name), without a project folder: only its home, which is its working folder. Ends
   * 0 when the box runs set up, 1 when Podman refused a step, `noProjectFolder` when the project is not there or its
   * folder is not one a box takes. Calls `gives` once it is about to give the project's files to the box (B52). With
   * `keepsPort` a box that ran before keeps its preview port also while it is taken (B314). Never throws.
   */
  async create(
    name: string,
    projectId: string | null,
    projects: () => Promise<readonly ProjectFolder[]>,
    timeoutMs: number,
    { choice = null, gives = () => undefined, keepsPort = false }: Partial<Creation> = {},
  ): Promise<BoxOutcome> {
    const lease = await this.options.image.work.begin();
    const deadline = this.options.command.deadline(timeoutMs);
    try {
      return await this.sayingMove(name, () =>
        this.make(name, projectId, projects, deadline, lease, { choice, gives, keepsPort }),
      );
    } catch (error) {
      return { kind: "failed", failure: "cannotStart", reason: logLine`box new: ${outside(errorCode(error))}` };
    } finally {
      deadline.release();
      lease.end();
    }
  }

  private async make(
    name: string,
    projectId: string | null,
    projects: () => Promise<readonly ProjectFolder[]>,
    left: Deadline,
    lease: BoxLease,
    asked: Creation,
  ): Promise<BoxOutcome> {
    const { data } = this.options;
    const { choice } = asked;
    const homesProblem = await this.boxHomesProblem();
    if (homesProblem !== null) return homesProblem;
    let project: string | null = null;
    let ownedByDaemon = false;
    if (projectId === null) {
      if (name !== NO_BOX) return noFolder("no project");
    } else {
      let list: readonly ProjectFolder[];
      try {
        list = await left.run(left.ms, projects);
      } catch {
        return noFolder("the project list could not be read");
      }
      const found = list.find((p) => p.id === projectId);
      if (found === undefined) return noFolder("no such project");
      project = found.rootPath;
      const checked = await this.projectFolder(name, project);
      if ("kind" in checked) return checked;
      ownedByDaemon = checked.ownedByDaemon;
    }
    const own = await this.keptFor(name, project, choice);
    if ("kind" in own) return own;
    await this.knowPort(name);
    // A *Set Up Again* cut off comes to its end first: no new box while the old one can come back (B30).
    const settled = own.record === null ? null : await this.settle(name, left);
    // What vouches for the box, its note, goes last: a creation cut off here leaves a box to start, or the note.
    if (settled === "there") await this.boxRan(name);
    if (settled === "there" || settled === "gone") await data.remove(this.swapPath(name)).catch(() => undefined);
    if (settled === "there" || settled === "withOld") return boxFound();
    if (settled !== null && settled !== "gone") return settled;
    const there = own.record === null || neverMade(own.record) ? null : await this.thereAlready(own.record, name, left);
    if (there !== null) return there;
    // A dialog from before the home became this project's: its box would not begin empty.
    if (this.boxMode && choice === "setAside" && own.record !== null && (await exists(this.homePath(name))))
      return {
        kind: "failed",
        failure: "cannotStart",
        reason: outside("the home to put aside is the project's by now"),
      };
    // Nor does one project's chat history become another box's: Claude names some folders alike (B29).
    if (project !== null && !(await this.historyFree(name, project))) return historyTaken;
    // Without the scope the box's network needs nothing is run or handed over (B154).
    const refusal = await this.options.command.networkRefusal();
    if (refusal !== null) return failedRun(refusal);
    // The profile first: without it nothing is run, no box made (B31).
    const seccomp = await this.seccomp();
    if (typeof seccomp !== "string") return seccomp;

    // The image before anything of the box is made, built when it is not there (B150): a build that fails leaves
    // nothing of the box. The build has a limit of its own: the creation's steps after it get what was left of the
    // job's time when it began.
    const chosen = await this.newImage(name, left, lease);
    if ("kind" in chosen) return chosen;
    const rest = this.options.command.deadline(chosen.left);
    try {
      return await this.makeBox(name, project, ownedByDaemon, seccomp, chosen.image, rest, asked);
    } finally {
      rest.release();
    }
  }

  /**
   * How a creation of the box `name` of `record` ends that meets its container with no swap to end, done with the box
   * there; null when there is none. Either it has the box's name and no run is left to look after (`RUN_FILE`): what
   * ended a cut-off before was itself cut off with only the box's mark still there. Or it lies put aside: Podman went on
   * with that alone and did it only after the plugin's next start had looked; it may run and hold the box's ports, and
   * the box list has no box then. Both only when it is this box's (`isOwn`, `ownAside`).
   */
  private async thereAlready(record: BoxRecord, name: string, left: Deadline): Promise<BoxOutcome | null> {
    const now = await this.containers(name, left);
    if ("kind" in now) return now;
    if (now.box === null) {
      const own = now.aside === null ? false : await this.ownAside(name, null, left);
      if (typeof own !== "boolean") return own;
      return own ? ((await this.step("bringBack", podmanRenameArgv(name, "back"), left)) ?? boxFound()) : null;
    }
    if (await exists(this.runPath(name))) return null;
    const own = await this.isOwn("box", record, name, left);
    if (typeof own !== "boolean") return own;
    return own ? boxFound() : null;
  }

  /**
   * Whether the container put aside under the name of the box `name` is that box's own: asked right before a job removes
   * that container or gives it the box's name back, as no list shows it and nobody chose it; but for a swap that just put
   * it there. The note `swap` vouches for it (`vouches`), else `isOwn` says it by the box's record, or without a readable
   * one by what the box's own container is of (`madeFor`). The home alone never says it: its path comes from the box's
   * name, so another project's box of that name mounted the same. One that is not the box's, or that nothing tells of,
   * stays where it is, with a log line. Else how the job ends, with that container as it is.
   */
  private async ownAside(name: string, swap: BoxSwap | null, left: Deadline): Promise<boolean | BoxOutcome> {
    if (vouches(swap)) return true;
    const of = (await this.record(name)) ?? (await this.madeFor(name, left));
    if (of !== null && "kind" in of) return of;
    const own = of !== null && (await this.isOwn("aside", of, name, left));
    if (own === false) {
      const why =
        of === null
          ? logLine`neither a record nor a container of the box says which project it is of`
          : logLine`it mounts another project folder or home`;
      this.options.log(
        logLine`box ${outside(name)}: the container put aside under its name stays, as ${why}: ${outside(asideName(name))}`,
      );
    }
    return own;
  }

  /**
   * The project folder of the box `name`'s own container, for a box without a readable record: its working folder, which
   * every version set so. Null when there is no such container; else how a job ends that has to know.
   */
  private async madeFor(name: string, left: Deadline): Promise<Pick<BoxRecord, "project"> | BoxOutcome | null> {
    const now = await this.containers(name, left);
    if ("kind" in now) return now;
    if (now.box === null) return null;
    const printed = await this.inspected(podmanWorkdirArgv(name), left);
    if (typeof printed !== "string") return printed;
    const project = workdirOf(printed);
    return project === null ? mountsNotRead : { project };
  }

  /**
   * Whether the box `name`'s container, or the one put aside, is the box's of `record`, by what Podman says it mounts:
   * the record's project folder and the box's home, in box mode also the one it had outside it. Every version mounted both
   * so, and a folder that is gone counts by its path. Its name and label say only how the box is called, as another
   * project's of that name was (B29). Else how a job ends that has to know.
   */
  private async isOwn(
    which: "box" | "aside",
    { project }: Pick<BoxRecord, "project">,
    name: string,
    left: Deadline,
  ): Promise<boolean | BoxOutcome> {
    const printed = await this.inspected(podmanMountsArgv(name, which), left);
    if (typeof printed !== "string") return printed;
    const mounts = mountSources(printed);
    if (mounts === null) return mountsNotRead;
    const home = mounts.get(BOX_HOME) ?? null;
    const homes = [this.homePath(name), this.oldHomePath(name)];
    if (home === null || !(await Promise.all(homes.map((own) => sameFolder(home, own)))).includes(true)) return false;
    return project === null || sameFolder(mounts.get(project) ?? null, project);
  }

  /** What Podman prints for `argv`, a look at one container; else how a job ends that has to know. */
  private async inspected(argv: PodmanArgv, left: Deadline): Promise<string | BoxOutcome> {
    if (left.passed) return timedOut(left);
    const limits = { ...STEP_LIMITS, timeoutMs: left.limit(left.ms) };
    const printed = await this.options.command.podman(argv, limits);
    if (!printed.ok) return failedRun(printed);
    return printed.code === 0 ? printed.stdout : refused("look", printed);
  }

  /**
   * The home the box of `own` had outside box mode, for `copyOldHome`, or null when there is none to take over: only in
   * box mode, only for a box whose record names its project (`ofProject`), only while the box homes' folder has nothing
   * of its name, and only a real folder.
   */
  private async oldHome(own: ProjectBox): Promise<string | null> {
    if (boxHomesOf(this.options.profile) === null || own.record === null) return null;
    const isThere = await lstat(this.homePath(own.name)).then(
      () => true,
      (error: unknown) => errorCode(error) !== "ENOENT",
    );
    if (isThere) return null;
    const old = this.oldHomePath(own.name);
    return lstat(old).then(
      (st) => (st.isDirectory() ? old : null),
      () => null,
    );
  }

  /**
   * Copies the box `name`'s old home `old` (`oldHome`) beside its place in the box homes' folder (`homeCopyPath`), the
   * rest of an earlier try removed first; `useHomeCopy` then makes it the home. Only once Podman said that no container
   * of the box runs: *Set Up Again* has stopped the one there is (`stopped`), *Create Box* has none, and one that is
   * there fails as its name taken. Null when the copy is there; else how the job ends, with no copy left and the old home as it was.
   */
  private async copyOldHome(name: string, old: string, stopped: boolean, left: Deadline): Promise<BoxOutcome | null> {
    const { command, data } = this.options;
    const copy = this.homeCopyPath(name);
    if (copy === null) return null;
    const problem = await this.boxHomesProblem();
    if (problem !== null) return problem;
    if (!stopped) {
      const there = await this.containerThere(name, left);
      if (typeof there !== "boolean") return there;
      if (there) return nameTaken;
    }
    // Writes under way hold the plugin's stop up: the copy ends once it has begun.
    const goesOn = () => !left.passed && !command.stopping;
    try {
      await data.removeTree(copy, goesOn);
      await this.cleaning((cleans) => data.copyTree(old, copy, goesOn, cleans));
      this.copyFailed.delete(name);
      return null;
    } catch (error) {
      if (!command.stopping) this.copyFailed.add(name);
      if (command.stopping) return { kind: "failed", failure: "stopped", reason: outside(STOPPED_WITH_PLUGIN) };
      if (left.passed) return timedOut(left);
      return {
        kind: "failed",
        failure: "cannotStart",
        reason: logLine`the copy of the box's old home: ${outside(errorCode(error))}`,
      };
    }
  }

  /**
   * Replaces each hard link in the `folder` a new box gets with a copy (`DataFolder.ownFiles`, B188): the box could else
   * write the file's other links, in another project or a package store. What another user owns and the daemon cannot read
   * is not checked, and the log names it. Null when done, else how the job ends.
   */
  private async ownFiles(folder: string, left: Deadline): Promise<Failed | null> {
    const { command, data, log } = this.options;
    try {
      const skipped = await data.ownFiles(folder, () => !left.passed && !command.stopping);
      for (const path of skipped.slice(0, SKIPPED_NAMED))
        log(logLine`box: not checked for hard links, as another user's and not readable: ${outside(path)}`);
      if (skipped.length > SKIPPED_NAMED)
        log(logLine`box: not checked for hard links either: ${outside(skipped.length - SKIPPED_NAMED)} more`);
      return null;
    } catch (error) {
      if (command.stopping) return { kind: "failed", failure: "stopped", reason: outside(STOPPED_WITH_PLUGIN) };
      if (left.passed) return timedOut(left);
      const { path, why } = error instanceof NotOwnFile ? error : { path: folder, why: errorCode(error) };
      return {
        kind: "failed",
        failure: "linkedFiles",
        reason: logLine`no copy of its own for ${outside(path)}: ${outside(why)}`,
      };
    }
  }

  /** Whether Podman has a container of the box `name`, or one put aside, running or not; else how a job ends that has to know. */
  private async containerThere(
    name: string,
    left: Deadline,
    which: "box" | "aside" = "box",
  ): Promise<boolean | BoxOutcome> {
    const ended = await this.exit(podmanContainerExistsArgv(name, which), left);
    if ("kind" in ended) return ended;
    if (ended.code === 0 || ended.code === 1) return ended.code === 0;
    return refused(which === "box" ? "stop" : "look", ended);
  }

  /**
   * In box mode, does with a home at the place of the box `name` that no record gives to a project what the user chose
   * (B29): `takeOver` leaves it there, and the record the creation then writes makes it the project's; `setAside` renames
   * it, so the box begins empty. Only a real folder, and only once Podman said that no container of the name is there.
   * Without a choice no home may be there, also none that came since the job's first look. Gives the path a home was put
   * aside to, null when none was, or how the creation ends, with the home as it was.
   */
  private async keptHome(
    name: string,
    choice: HomeChoice | null,
    left: Deadline,
  ): Promise<{ aside: string | null } | BoxOutcome> {
    const home = this.homePath(name);
    if (!this.boxMode || !(await exists(home))) return { aside: null };
    if (choice === null) return this.unasked(name);
    const problem = await this.boxHomesProblem();
    if (problem !== null) return problem;
    if (!(await lstat(home)).isDirectory()) return homeNoFolder;
    const there = await this.containerThere(name, left);
    if (typeof there !== "boolean") return there;
    if (there) return nameTaken;
    if (choice === "takeOver") {
      this.options.log(logLine`box ${outside(name)}: takes over the home without a record, as Create Box was told`);
      return { aside: null };
    }
    // With a dot, which no box name holds: under a box's name the home would be that box's.
    const asideName = `${name}.old-${new Date(wallMs()).toISOString().slice(0, 19).replaceAll(":", "").replace("T", "-")}`;
    const aside = join(dirname(home), asideName);
    await this.options.data.moveFolder(home, aside);
    this.options.log(
      logLine`box ${outside(name)}: put the home without a record aside as ${outside(asideName)}, as Create Box was told`,
    );
    return { aside };
  }

  /**
   * What the box `name` kept, for a creation for `project`, or how that ends. A home and record a deleted box kept come back
   * only to their own project folder (B29): never to another's, and a kept home without a record that names this folder to
   * none, unless the user said what becomes of it (`choice`).
   */
  private async keptFor(
    name: string,
    project: string | null,
    choice: HomeChoice | null,
  ): Promise<ProjectBox | BoxOutcome> {
    const own = await this.ofProject(name, project, choice);
    if (!("notThis" in own)) return own;
    // In box mode a home without a record is most likely the project's own, from before box mode was off and on.
    if (own.notThis === "keptWithoutRecord" && this.boxMode) return this.unasked(name);
    return { kind: "failed", failure: "otherProjectData", reason: outside(own.why) };
  }

  /** How *Create Box* ends at a home no record gives to a project, without a choice: asked about when it is a folder. */
  private async unasked(name: string): Promise<Failed> {
    const st = await lstat(this.homePath(name)).catch(() => null);
    if (st !== null && !st.isDirectory()) return homeNoFolder;
    return { kind: "failed", failure: "keptWithoutRecord", reason: outside(KEPT_WHY) };
  }

  /**
   * In box mode, the homes in the box homes' folder that no record gives to a project: real folders named as a box, but
   * for the neutral box's, which has no project. *Create Box* of such a name asks first (`keptHome`). Only the folder
   * itself is looked at, nothing in it. Never throws.
   */
  async homesWithoutRecord(): Promise<HomeWithoutRecord[]> {
    const homes = boxHomesOf(this.options.profile);
    if (homes === null || !(await this.boxHomesUsable())) return [];
    const found: HomeWithoutRecord[] = [];
    for (const name of (await readdir(homes).catch(() => [] as string[])).sort()) {
      if (found.length === MAX_BOXES) break;
      if (!BOX_NAME_PATTERN.test(name) || name === NO_BOX || (await this.hasRecord(name))) continue;
      const folder = join(homes, name);
      const st = await lstat(folder).catch(() => null);
      if (st === null || !st.isDirectory()) continue;
      // The box could set any time, also one no date holds.
      found.push({ name, folder, changedAt: Number.isNaN(st.mtime.getTime()) ? null : st.mtime.toISOString() });
    }
    return found;
  }

  /** Whether the last copy of the box `name`'s old home failed, since the plugin's start (`copyOldHome`). */
  takeOverFailed(name: string): boolean {
    return this.copyFailed.has(name);
  }

  /**
   * Removes the container a creation of the box `name` left that was cut off in its `podman run` or before the box's mark
   * went, by the note of that run (`RUN_FILE`). No session was ever in it: the mark kept every start out. The record then
   * names the port people know again. Null when none is left, else how the job ends, with the note there for the next one.
   */
  private async dropCutOff(name: string, left: Deadline): Promise<BoxOutcome | null> {
    const note = await this.runNote(name);
    if (note === null) return null;
    const { found, end } = await this.removeMade(note.run, left);
    if (end === null && note.port !== null) await this.recordPort(name, note.port);
    if (found && end === null)
      this.options.log(logLine`box ${outside(name)}: removed the container a creation that was cut off had left`);
    return end;
  }

  /** Runs `work` with the check its clean-up goes on by: without a limit, but `STOP_CLEAN_MS` from the plugin's stop on. */
  private async cleaning(work: (cleans: () => boolean) => Promise<void>): Promise<void> {
    const { command } = this.options;
    let limit: Deadline | null = null;
    const cleans = () => {
      if (!command.stopping) return true;
      limit ??= command.deadline(STOP_CLEAN_MS);
      return !limit.passed;
    };
    try {
      await work(cleans);
    } finally {
      (limit as Deadline | null)?.release();
    }
  }

  /** Makes the copy of `copyOldHome` the box `name`'s home, in one step; else how the job ends, with no copy left. */
  private async useHomeCopy(name: string): Promise<Failed | null> {
    const { data, log } = this.options;
    const copy = this.homeCopyPath(name);
    if (copy === null) return null;
    try {
      await data.moveFolder(copy, this.homePath(name));
    } catch (error) {
      await this.dropHomeCopy(name);
      return { kind: "failed", failure: "cannotStart", reason: logLine`the box home: ${outside(errorCode(error))}` };
    }
    log(logLine`box ${outside(name)}: took over a copy of its home from outside box mode; the old home stays`);
    return null;
  }

  /** Removes the copy of `copyOldHome`, for a job that ends before it is the home; one that stays goes with the next try. */
  private async dropHomeCopy(name: string): Promise<void> {
    const copy = this.homeCopyPath(name);
    if (copy === null) return;
    await this.cleaning((cleans) => this.options.data.removeTree(copy, cleans)).catch(() => undefined);
  }

  /**
   * The creation's steps once its checks passed and its image is there (`make`): the agent rules, the port, the home,
   * the owners, the CA, the box's run, the rights step and the history link, all within `left`.
   */
  private async makeBox(
    name: string,
    project: string | null,
    ownedByDaemon: boolean,
    seccomp: SeccompProfilePath,
    image: string,
    left: Deadline,
    { choice, gives: givesFiles, keepsPort }: Creation,
  ): Promise<BoxOutcome> {
    const { data } = this.options;
    // The agent rules before anything is made: a box never starts without those the daemon names.
    const rules = await this.rules(name, left);
    if (!("mounts" in rules)) return rules;
    const chosen = await this.chosen(name, left);
    if ("kind" in chosen) return chosen;
    const cutOff = await this.dropCutOff(name, left);
    if (cutOff !== null) return cutOff;
    // Read again: what ended an earlier cut may have put the box's port back in its record.
    const own = await this.keptFor(name, project, choice);
    if ("kind" in own) return own;
    const found = project === null ? null : await this.worktreesFolder(name, project);
    // Whose the files are stands in no owner of the folder alone while a change of it was cut off: all comes back first,
    // then goes to the box as from the daemon user (B52).
    let gives = !this.boxMode && ownedByDaemon ? project : null;
    if (!this.boxMode && project !== null) {
      const note = await this.owners.note(project);
      if ((note !== null && note !== "given") || (await this.owners.cutOffAbove(project))) {
        const back = await this.giveBack(project, left);
        // Another user's folder: the box is made as without a note, and gets nothing of it.
        if (back !== null && back !== ofOthers) return back;
        gives = back === null ? project : null;
      }
    }
    // Before anything of the box is made, and only what the box then may write: outside box mode what the `chown` below
    // gives it, in box mode, where the daemon is the boxes' user, the folders of the project it mounts.
    const writable = this.boxMode ? [project, found] : [gives];
    for (const folder of writable) {
      const linked = folder === null ? null : await this.ownFiles(folder, left);
      if (linked !== null) return linked;
    }
    // Before the record is written: from then on the home at its place is the project's.
    const kept = own.record === null && project !== null ? await this.keptHome(name, choice, left) : { aside: null };
    if ("kind" in kept) return kept;

    const place = await this.port(own, found);
    if ("kind" in place) {
      // No record was written: the home comes back, so the next *Create Box* asks again.
      if (kept.aside !== null) await data.moveFolder(kept.aside, this.homePath(name)).catch(() => undefined);
      return place;
    }

    const home = this.homePath(name);
    // The chats the box had outside box mode come along (`own` as it was before the record was written).
    const old = await this.oldHome(own);
    if (old !== null) {
      const copied = (await this.copyOldHome(name, old, false, left)) ?? (await this.useHomeCopy(name));
      if (copied !== null) return copied;
    }
    let fresh: boolean;
    try {
      fresh = this.boxMode ? await data.newFolderOutside(home) : await data.newFolder(home);
    } catch (error) {
      // A record this creation wrote names this project: the next one would take an old home of no known project for its own.
      if (this.boxMode && own.record === null) await data.remove(this.recordPath(name)).catch(() => undefined);
      return { kind: "failed", failure: "cannotStart", reason: logLine`the box home: ${outside(errorCode(error))}` };
    }
    // Owners change once for a box: the home and the project folder each only while it is still the daemon user's (so a
    // step that failed before is made up for), never once the box's user has had it, until it was given back (B52).
    // The identity also into the home of a creation cut off before it had one: empty, and no box ever ran on it.
    if (fresh || (neverMade(own.record) && (await holdsNothing(home)))) await this.writeGitIdentity(home);
    // In box mode the daemon is the boxes' user: what it made is the box's already.
    const give: string[] = [];
    if (!this.boxMode && (await this.owners.isMine(home))) give.push(home);
    if (gives !== null) {
      if (await this.changedElsewhere(gives)) return inChange("a chown on the project folder still runs");
      givesFiles();
      // Without the note no owner changes: one cut off could never be told from one that ended.
      await this.owners.write(gives, "giving");
      give.push(gives);
    }
    if (give.length > 0) {
      const refusal = await this.give(name, give, left);
      if (refusal !== null) return refusal;
    }
    if (gives !== null) await this.owners.write(gives, "given");

    const caSource = await this.caSource();
    this.saidNoCa(caSource);
    const ca = await this.ca(caSource, left);
    if (!Array.isArray(ca)) return ca;
    const paseo = await this.paseoMounts();
    const readOnly = [...paseo.mounts, ...ca, ...rules.mounts];
    // The rights step is due from before the box runs, so a creation cut off after `run` leaves it to Set Up Again.
    const rightsMark = join(boxStateFolder(data, name), RIGHTS_FILE);
    if (project !== null && !this.boxMode) await data.write(rightsMark, "", 0o600);
    const run = async ({ port, worktrees }: BoxPlace) => {
      // The same id until a run of the box succeeds: Podman may make the container of one cut off only once this creation
      // looked for it, and the next one then finds it.
      const id = (await this.runNote(name))?.run ?? randomUUID();
      // Before the record names another port: `port` keeps both from the other boxes, and the next creation finds the one
      // people know.
      const known = own.record === null || neverMade(own.record) ? null : own.record.port;
      await data.write(this.runPath(name), runNoteText({ run: id, port: known }), 0o600);
      return this.runStep(
        {
          name,
          project,
          worktrees,
          home,
          readOnly,
          port,
          ...chosen,
          preview: rules.preview,
          previewBase: this.previewBase(),
          seccomp,
          image,
        },
        left,
        id,
      );
    };
    // Bookmarks and forwarders name the port of a box that ran: only someone's press changes it (B314).
    const ran = await this.onFreePort(own, found, place, neverMade(own.record) || !keepsPort, run);
    if (ran !== null) return ran;
    await this.pruneRules(name, rules.copy, left);
    await this.writeAttachments(name, paseo.ids);
    // The box runs: a step after this that fails leaves it to start, never to be created again.
    await this.boxRan(name);

    // The neutral box keeps no history of a project folder: Paseo has none to read for it.
    if (project === null) return done();
    const rest = await this.historyRights(name, project, left);
    if (rest !== null) return rest;
    await this.renewHistoryLinks(name);
    await this.placeHistoryLink(name, project, this.projectLinkSaid("new", name));
    return done();
  }

  /**
   * `run`s the box of `own` at its `place`, and where `moves` at the next place no box has (`port`) while another program
   * holds one of its ports, `PORT_TRIES` places at most: with the first port the further ones change too, as they follow
   * from it (`previewPorts`). How the last run ended. Without a free place a box that ran keeps its old port, and the
   * outcome names what is taken there. A refused try whose container stays is the last: the next would meet its name. Any
   * other end says nothing of whether the box came up, so the record keeps the port of that run, and what ends it finds the
   * old one in its note: `dropCutOff` or `oneContainer`.
   */
  private async onFreePort(
    own: ProjectBox,
    found: string | null,
    place: BoxPlace,
    moves: boolean,
    run: (at: BoxPlace) => Promise<BoxOutcome | null>,
  ): Promise<BoxOutcome | null> {
    let at = place;
    const first = await run(at);
    let ran = first;
    const known = this.movesFrom.get(own.name);
    if (portIsTaken(ran) && known?.from === place.port) known.taken = ran.port ?? place.port;
    const taken: number[] = [];
    while (moves && portIsTaken(ran) && !ran.stays && taken.length < PORT_TRIES - 1) {
      taken.push(at.port);
      const next = await this.port(own, found, taken);
      if ("kind" in next) break;
      this.options.log(
        logLine`box ${outside(own.name)}: another program holds its preview port ${outside(ran.port ?? at.port)}, so it gets ${outside(next.port)}`,
      );
      at = next;
      ran = await run(at);
    }
    if (neverMade(own.record) || at === place || !portIsTaken(ran) || ran.stays) return ran;
    await this.recordPort(own.name, place.port);
    return first;
  }

  /** Has the record of the box `name` name `port` as its first preview port. */
  private async recordPort(name: string, port: number): Promise<void> {
    const record = await this.record(name);
    if (record !== null && record.port !== port) await this.writeRecord(name, { ...record, port });
  }

  /**
   * `work`, a job that may give the box `name` another preview port: its outcome, with the move where people know the box
   * by another port than its record names since (B314) and what was `taken` there. Nothing is said while a note of that box stays, as it is not known
   * which container it keeps.
   */
  private async sayingMove(name: string, work: () => Promise<BoxOutcome>): Promise<BoxOutcome> {
    this.movesFrom.delete(name);
    const ended = await work();
    const known = this.movesFrom.get(name);
    if (known === undefined || (await this.swap(name))?.done === false || (await this.runNote(name)) !== null)
      return ended;
    const { from, taken } = known;
    const to = (await this.record(name))?.port ?? from;
    if (to === from) return ended;
    return { ...ended, moved: { from, to }, ...(taken === from ? {} : { taken }) };
  }

  /**
   * Notes the first preview port people know of the box `name`, before a job ends what an earlier one left: its record's, or
   * where a run at another one was cut off the one its note names. None before a container of it ran.
   */
  private async knowPort(name: string): Promise<void> {
    const record = await this.record(name);
    if (record === null || neverMade(record)) return;
    const swap = await this.swap(name);
    const from = (await this.runNote(name))?.port ?? (swap?.done === false ? swap.port : undefined) ?? record.port;
    this.movesFrom.set(name, { from, taken: null });
  }

  /**
   * The rights step of the box `name` with the project folder `project`, when its mark says it is still to run
   * (`RIGHTS_FILE`); the mark goes once it ends 0. In box mode the daemon reads the history as its owner: no rights to
   * set. Without the project folder's link the box still opens its Claude projects folder, which the links of its
   * worktrees lead through (`linkHistory`). Null when nothing failed, else how the job ends.
   */
  private async historyRights(name: string, project: string, left: Deadline): Promise<BoxOutcome | null> {
    const { data } = this.options;
    const mark = join(boxStateFolder(data, name), RIGHTS_FILE);
    if (this.boxMode || !(await exists(mark))) return null;
    const history = this.historyLink(name, project);
    const rights = await this.step(
      "rights",
      podmanRightsArgv(name, history?.inBox ?? `${BOX_HOME}/.claude/projects`),
      left,
    );
    if (rights !== null) return rights;
    await data.remove(mark);
    return null;
  }

  /**
   * Whether `project` is a folder the box `name` may take: its last part the box name, mountable, a folder reached
   * without links (it is the box's mount point), none of the daemon's own (`mayHold`), and none of another box's
   * folders, nor in or above one (`othersFolders`); then whether it is still the daemon user's. Never throws.
   */
  private async projectFolder(name: string, project: string): Promise<{ ok: true; ownedByDaemon: boolean } | Failed> {
    if (!mountable(project) || basename(project) !== name) return noFolder("the project folder is not the box's");
    let ownedByDaemon: boolean;
    try {
      const st = await lstat(project);
      if (!st.isDirectory() || (await realpath(project)) !== project)
        return noFolder("the project folder is no folder");
      ownedByDaemon = await this.owners.isMine(project);
    } catch {
      return noFolder("the project folder is not there");
    }
    if (!(await this.mayHold(project))) return noFolder("the project folder holds or lies in the daemon's own");
    if (meets(project, await this.othersFolders(name))) return noFolder(`the project folder ${OTHER_BOX}`);
    return { ok: true, ownedByDaemon };
  }

  /**
   * Sets the box `name` up again (B30): the image `from` says, by default built anew (`BoxImage.fresh`), then the box's container replaced by
   * one of the same port (the next free one where that is taken, but for an update: B314), project folder, home and mounts, from the new image, and the Git identity (chosen, else the
   * daemon user's) read again and written inside the box. Paseo's worktrees folder is taken as it is now (`worktreesFolder`), and the
   * record names it. Then what a creation that failed after its box ran left undone: the rights step, inside the box,
   * while its mark is there (`RIGHTS_FILE`), and a missing history link, as creation makes them. Owners, the rest of
   * the record, rights set once and a history link that is there stay as they are: the plugin never changes them from
   * the host. The old container is stopped and put aside, and goes only once the new one runs (`swapIn`); when that
   * fails it comes back (`endSwap`). In box mode a box without a home there gets a copy of the one it had outside it
   * (`copyOldHome`), made once the old container has stopped. Ends 0 when the box is set up again, running unless it was
   * stopped before; `noProjectFolder`, with nothing run, without the box's record or when its folder is not one a box
   * takes now; `imageBuildFailed` (or the build's other end) with the box left as it was; 1 when Podman refused a later
   * step. The box is held alone only from the built image on (`aloneOnBox`), and a start waits for that; `inUse` for a
   * session at the begin or then, or for a program without one. With `makes` false (an update, B40) a box without a
   * container gets none: `noContainer`, looked for first and decided with the box held alone, so a deleted box never comes back.
   * Nor does an update take the proxy's CA from a box: while there is to be one and none can be had, a box that has it
   * stays as it is (`noCa`), looked for and decided in the same two places. With `force` (B316) what runs in the box, and
   * its sessions, don't end the job but are ended with the container, as a forced *Stop* does it (B47): only once the image is
   * there and every check has passed. Never throws.
   */
  async renew(
    name: string,
    timeoutMs: number,
    from: RenewImage = "build",
    makes: boolean = true,
    force: boolean = false,
  ): Promise<BoxOutcome> {
    const held = force ? null : await sessionHolds(boxStateFolder(this.options.data, name));
    if (held !== null) return held;
    const lease = await this.options.image.work.begin();
    const deadline = this.options.command.deadline(timeoutMs);
    try {
      return await this.sayingMove(name, () => this.remake(name, from, makes, force, deadline, lease));
    } catch (error) {
      return { kind: "failed", failure: "cannotStart", reason: logLine`box renew: ${outside(errorCode(error))}` };
    } finally {
      this.swapping.delete(name);
      deadline.release();
      this.options.image.tidy();
      lease.end();
    }
  }

  private async remake(
    name: string,
    from: RenewImage,
    makes: boolean,
    force: boolean,
    left: Deadline,
    lease: BoxLease,
  ): Promise<BoxOutcome> {
    await this.knowPort(name);
    if (!makes) {
      // First of all, so a deleted box is told from one whose record, folder or image fails; the lock's look decides.
      const ended = await this.settle(name, left);
      if (ended !== null && typeof ended !== "string") return ended;
      const now = await this.containers(name, left);
      if ("kind" in now) return now;
      if (now.box === null) return noContainer;
      if (!(await this.caReady())) {
        const kept = await this.keepsCa(name, left);
        if (kept !== null) return kept;
      }
    }
    if (!(await this.hasRecord(name))) return noFolder("the box has no record");
    // One cut off before comes to its end first; the record is read after it, as that may write it back.
    const settled = await this.settle(name, left);
    if (settled !== null && typeof settled !== "string") return settled;
    const record = await this.record(name);
    if (record === null) return noFolder("the box has no record");
    const { port, project } = record;
    let ownedByDaemon = false;
    if (project !== null) {
      const checked = await this.projectFolder(name, project);
      if ("kind" in checked) return checked;
      ownedByDaemon = checked.ownedByDaemon;
    }
    const home = this.homePath(name);
    const own = await this.ofProject(name, project);
    const old = "notThis" in own ? null : await this.oldHome(own);
    try {
      // The home the box was made with, as a folder; one that is gone is not made again, as that would need its owner set.
      if (old === null && !(await lstat(home)).isDirectory())
        return { kind: "failed", failure: "cannotStart", reason: outside("the box home is no folder") };
    } catch (error) {
      return { kind: "failed", failure: "cannotStart", reason: logLine`the box home: ${outside(errorCode(error))}` };
    }

    // The scope the new box's network needs, before any step: without it the box is left as it was (B154).
    const refusal = await this.options.command.networkRefusal();
    if (refusal !== null) return failedRun(refusal);
    // A project given back has no box: one made here could write none of its files. *Create Box* gives them first (B52).
    const files = this.boxMode || project === null ? "box" : await this.filesOf(project);
    if (files === "yours" || files === "partly") {
      const now = await this.containers(name, left);
      if ("kind" in now) return now;
      if (now.box === null && now.aside === null) return noContainer;
    }
    // The profile before any step: without it the box is left as it was (B31).
    const seccomp = await this.seccomp();
    if (typeof seccomp !== "string") return seccomp;

    // The image first: a build that fails leaves the box as it was. A build under way is joined.
    const build = from === "build" || (from === "recent" && !(await this.options.image.recent(left)));
    const built = build ? await this.build(left, lease) : await this.newImage(name, left, lease);
    if (typeof built !== "string" && "kind" in built) return built;
    const image = typeof built === "string" ? built : built.image;

    // Only now the box alone, so it was free while the image was built (B215): who came in meanwhile stays.
    await this.options.endBackground?.(name);
    const thaw: Thaw = { goesOn: false };
    const swap = async () => {
      try {
        return await this.swapContainer(name, { record, own, home, old, seccomp, image, makes, force }, thaw, left);
      } finally {
        if (thaw.goesOn) await this.pauseAgain(name);
      }
    };
    return aloneOnBox(boxStateFolder(this.options.data, name), swap, {
      starts: "wait",
      sessions: force ? "end" : "keep",
    });
  }

  /**
   * *Set Up Again* from the built image on, with the box held alone: what the new container mounts, the look whether
   * something runs in the box without a session (`inUse`), the swap, and the steps in the new box.
   */
  private async swapContainer(
    name: string,
    from: {
      record: BoxRecord;
      own: ProjectBox | NotThisProject;
      home: string;
      old: string | null;
      seccomp: SeccompProfilePath;
      image: string;
      makes: boolean;
      force: boolean;
    },
    thaw: Thaw,
    left: Deadline,
  ): Promise<BoxOutcome> {
    const { command, data, log } = this.options;
    const { record, own, home, old, seccomp, image } = from;
    const { port, project } = record;
    // The copies of the CA and of the agent rules before the box is touched: one that fails leaves the box as it was.
    const caSource = await this.caSource();
    const ca = await this.ca(caSource, left);
    if (!Array.isArray(ca)) return ca;
    const rules = await this.rules(name, left);
    if (!("mounts" in rules)) return rules;
    const chosen = await this.chosen(name, left);
    if ("kind" in chosen) return chosen;
    // In box mode the box writes a worktrees folder it did not mount before as the daemon's user: no hard link in it either.
    const found = project === null ? null : await this.worktreesFolder(name, project);
    if (this.boxMode && found !== null && found !== record.worktrees) {
      const linked = await this.ownFiles(found, left);
      if (linked !== null) return linked;
    }

    const now = await this.containers(name, left);
    if ("kind" in now) return now;
    if (now.box === null && !from.makes) return noContainer;
    if (!from.makes && caSource.kind === "missing") {
      const kept = await this.keepsCa(name, left);
      if (kept !== null) return kept;
    }
    this.saidNoCa(caSource);
    const used = from.force
      ? await this.thawed(name, now.box, thaw, left)
      : await this.usedWithoutSession(name, now.box, thaw, left);
    if (used !== null) return used;
    if (now.box !== null && now.aside !== null) {
      // A leftover beside the box: it has the name the old container needs now. Another project's stays, and so the box.
      const mine = await this.ownAside(name, await this.swap(name), left);
      if (typeof mine !== "boolean") return mine;
      if (!mine) return asideTaken(name);
      const rest = await this.step("rm", podmanRmArgv(name, "aside"), left);
      if (rest !== null) return rest;
    }
    const swap: BoxSwap = {
      there: now.box !== null,
      running: now.box === "running" || now.box === "paused",
      port,
      worktrees: record.worktrees,
      home: null,
      done: false,
      deletes: false,
    };
    if (this.settling.has(name)) await this.settling.get(name);
    this.swapping.add(name);
    await this.writeSwap(name, swap);
    let paseo: Awaited<ReturnType<BuiltInBoxes["paseoMounts"]>> | null = null;
    const failed = await this.swapIn(name, record, swap, from.force, thaw, found, old, left, async (worktrees) => {
      paseo = await this.paseoMounts();
      const readOnly = [...paseo.mounts, ...ca, ...rules.mounts];
      const run = (at: BoxPlace) =>
        this.runStep(
          {
            name,
            project,
            home,
            readOnly,
            ...at,
            ...chosen,
            preview: rules.preview,
            previewBase: this.previewBase(),
            seccomp,
            image,
          },
          left,
        );
      const place = { port, worktrees };
      // Nobody presses for this one box at an update, which may also come days after the click: it keeps its port (B314).
      const ran = "notThis" in own ? await run(place) : await this.onFreePort(own, found, place, from.makes, run);
      if (ran !== null) return ran;
      const kept = await this.keepNow(name, swap);
      // Without a note nothing would end the mark after a cut: the box is one to start from here on.
      if (kept === null && (await this.swap(name)) === null) await this.boxRan(name);
      return kept;
    }).catch((error: unknown): Failed => ({
      kind: "failed",
      failure: "cannotStart",
      reason: logLine`box renew: ${outside(errorCode(error))}`,
    }));
    if (failed !== null) {
      const tooOld = failed.kind === "failed" && failed.failure === "pastaTooOld";
      const back = this.options.command.deadline(SWAP_BACK_MS);
      try {
        // As noted last: the copied home is in the note since it was made.
        const noted = (await this.swap(name)) ?? swap;
        const ended = await this.endSwap(name, noted, back, true, tooOld ? CREATE_PASTA_TOO_OLD : CREATE_MISSING);
        if (typeof ended !== "string") this.saidNotEnded(name, ended);
      } finally {
        back.release();
      }
      return failed;
    }
    const state = boxStateFolder(data, name);
    const rm = swap.there ? await this.step("rm", podmanRmArgv(name, "aside"), left) : null;
    if (rm !== null) log(logLine`box ${outside(name)}: the old container stays for now, as it could not be removed`);
    await this.pruneRules(name, rules.copy, left);
    await this.writeAttachments(name, (paseo as { ids: AttachmentIds | null } | null)?.ids ?? null);
    const rest = await this.finishRenew(name, project, left).catch((error: unknown): Failed => ({
      kind: "failed",
      failure: "cannotStart",
      reason: logLine`box renew: ${outside(errorCode(error))}`,
    }));

    // A box that was stopped is so again, also when a step after its run failed or used the job's time up.
    let stopped: BoxOutcome | null = null;
    if (swap.there && !swap.running) {
      const back = command.deadline(SWAP_BACK_MS);
      stopped = await this.step("stop", podmanStateArgv("stop", name), back);
      back.release();
      // Not once the plugin stops: its next start does it from the note, and no session comes in before.
      if (stopped !== null && command.stopping) {
        if ((await this.swap(name)) !== null) await markMissing(state);
        return stopped;
      }
    }
    // Only now, so a daemon that ended in one of these steps leaves the rest of them to `settle`.
    await this.boxRan(name);
    if (rm === null) await data.remove(this.swapPath(name)).catch(() => undefined);
    return rest.kind === "done" ? (stopped ?? rest) : rest;
  }

  /**
   * How the job ends when the box `name`, whose container is `state`, runs more than its own idle processes: a program
   * started by hand or one that left its session (OS4) has no session file, and the swap would end it. Null when
   * nothing else runs, looked for `LOOK_AGAIN_MS` long.
   */
  private async usedWithoutSession(
    name: string,
    state: string | null,
    thaw: Thaw,
    left: Deadline,
  ): Promise<BoxOutcome | null> {
    if (state !== "running" && state !== "paused") return null;
    const goesOn = await this.thawed(name, state, thaw, left);
    if (goesOn !== null) return goesOn;
    const again = this.options.command.deadline(this.options.lookAgainMs ?? LOOK_AGAIN_MS);
    try {
      for (;;) {
        const used = await this.runsMore(name, left);
        if (used?.kind !== "inUse" || again.passed) return used;
        await this.pause(LOOK_EVERY_MS);
      }
    } finally {
      again.release();
    }
  }

  /**
   * Lets the box `name` go on when its container, whose state is `state`, is paused (`thaw`): Podman lists no processes
   * of such a one, runs nothing in it and stops none. Null once it goes on, or when it was not paused.
   */
  private async thawed(name: string, state: string | null, thaw: Thaw, left: Deadline): Promise<BoxOutcome | null> {
    if (state !== "paused") return null;
    const goesOn = await this.step("stop", podmanUnpauseArgv(name), left);
    if (goesOn === null) thaw.goesOn = true;
    return goesOn;
  }

  /** Pauses the box `name` again, which only went on for a swap that did not get to its `stop`. */
  private async pauseAgain(name: string): Promise<void> {
    const back = this.options.command.deadline(SWAP_BACK_MS);
    try {
      const paused = await this.step("stop", podmanPauseArgv(name), back);
      if (paused !== null) this.options.log(logLine`box ${outside(name)}: could not be paused again`);
    } finally {
      back.release();
    }
  }

  /** `usedWithoutSession` of a container that runs. */
  private async runsMore(name: string, left: Deadline): Promise<BoxOutcome | null> {
    if (left.passed) return timedOut(left);
    const limits = { ...STEP_LIMITS, timeoutMs: left.limit(left.ms) };
    const listed = await this.options.command.podman(podmanProcessesArgv(name), limits);
    if (!listed.ok) return failedRun(listed);
    if (listed.code !== 0) return refused("look", listed);
    return onlyIdles(listed.stdout) ? null : { kind: "inUse" };
  }

  /**
   * The swap of the box `name`'s container, from the note `swap` on: the new worktrees folder `found` claimed in the
   * record, the old container stopped (with `force` its programs asked to end first, B47), the copy of the old home `old` made (B166), the old container put aside, the
   * copy put in its place, then `run`. Both containers have the same home, and mostly the same ports (`onFreePort`), so they never run at once. The
   * box is marked as being created meanwhile: a daemon that ends here leaves it as missing for its starters, so none
   * comes in before the swap has ended (`settle`). Null when `run` ended so, else how the job ends.
   */
  private async swapIn(
    name: string,
    record: BoxRecord,
    swap: BoxSwap,
    force: boolean,
    thaw: Thaw,
    found: string | null,
    old: string | null,
    left: Deadline,
    run: (worktrees: string | null) => Promise<BoxOutcome | null>,
  ): Promise<BoxOutcome | null> {
    const state = boxStateFolder(this.options.data, name);
    const marked = await markCreating(state);
    if (marked !== null) return marked;
    // Paseo's worktrees folder as it is now, checked and written into the record before the old box goes (`claim`), so
    // a box made after this never takes a folder that holds it. The old box's folder counts on by the note.
    const claimed = await this.claim(name, record.project, found, async (worktrees) => {
      if (worktrees !== record.worktrees) await this.writeRecord(name, { ...record, worktrees });
      return { worktrees };
    });
    if ("kind" in claimed) return claimed;
    if (swap.there) {
      if (force && swap.running) await this.askToEnd(name, left);
      const stopped = await this.step("stop", podmanStateArgv("stop", name), left);
      if (stopped !== null) return stopped;
      thaw.goesOn = false;
      const again = force ? await this.staysStopped(name, left) : null;
      if (again !== null) return again;
      networkRenewed(state);
    }
    const copy = old === null ? null : this.homeCopyPath(name);
    if (old !== null && copy !== null) {
      const copied = await this.copyOldHome(name, old, swap.there, left);
      if (copied !== null) return copied;
      const { ino } = await lstat(copy);
      await this.writeSwap(name, { ...swap, home: { path: this.homePath(name), inode: ino } });
    }
    if (swap.there) {
      const aside = await this.step("setAside", podmanRenameArgv(name, "aside"), left);
      if (aside !== null) return aside;
    }
    const taken = old === null ? null : await this.useHomeCopy(name);
    return taken ?? run(claimed.worktrees);
  }

  /** *Set Up Again*'s steps once the new container runs: what a failed creation left undone, and the Git identity. */
  private async finishRenew(name: string, project: string | null, left: Deadline): Promise<BoxOutcome> {
    // What a creation that failed after its box ran left undone: the rights step, then the history link.
    if (project !== null) {
      const rights = await this.historyRights(name, project, left);
      if (rights !== null) return rights;
      await this.renewHistoryLinks(name);
      await this.placeHistoryLink(name, project, this.projectLinkSaid("renew", name));
    }

    const changes = await this.gitIdentity();
    if (changes.length === 0) return done();
    const git = await this.step("gitIdentity", podmanGitIdentityArgv(name, changes), left);
    // The box runs set up again; an identity it could not take is a log line, as at creation.
    if (git?.kind === "failed") return git;
    if (git !== null) this.options.log(logLine`box renew: the box's Git identity could not be written`);
    return done();
  }

  private swapPath(name: string): string {
    return join(boxStateFolder(this.options.data, name), SWAP_FILE);
  }

  /** The note of a swap of the box `name` that has not ended, or null when there is none. Never throws. */
  private async swap(name: string): Promise<BoxSwap | null> {
    try {
      return parseBoxSwap(await readFile(this.swapPath(name), "utf8"));
    } catch (error) {
      return errorCode(error) === "ENOENT" ? null : parseBoxSwap("");
    }
  }

  private writeSwap(name: string, swap: BoxSwap): Promise<void> {
    return this.options.data.write(this.swapPath(name), boxSwapText(swap), 0o600);
  }

  /** The states of the box `name`'s containers and their `ports` (`boxPorts`), or how a job ends that has to know them. */
  private async containers(
    name: string,
    left: Deadline,
  ): Promise<(BoxContainers & { ports: ReturnType<typeof boxPorts> }) | BoxOutcome> {
    if (left.passed) return timedOut(left);
    const limits = { ...STEP_LIMITS, timeoutMs: left.limit(left.ms) };
    const listed = await this.options.command.podman(podmanBoxContainersArgv(name), limits);
    if (!listed.ok) return failedRun(listed);
    if (listed.code !== 0) return refused("look", listed);
    const states = boxContainers(listed.stdout, name);
    if (states !== null) return { ...states, ports: boxPorts(listed.stdout, name) };
    return { kind: "failed", failure: "cannotStart", reason: outside("the box's containers could not be read") };
  }

  /**
   * At the plugin's start: ends each swap and each deletion an earlier daemon left (`settle`), so each box has one usable
   * container again or is missing, and removes what is left of the homes of deleted boxes (`clearRemoved`).
   * One that cannot be ended is a log line and is tried again by the box's next job, or at the next start. Never throws.
   */
  async settleSwaps(): Promise<void> {
    const names = await readdir(boxesFolder(this.options.data)).catch(() => [] as string[]);
    await Promise.all(
      names.map(async (name) => {
        if (!BOX_NAME_PATTERN.test(name)) return;
        const cleared = this.clearRemoved(name).finally(() => this.clearing.delete(name));
        this.clearing.set(name, cleared);
        await this.settleSwap(name);
        await cleared;
      }),
    );
  }

  /** Ends the swap or deletion of the box `name` an earlier daemon left, if there is one. Never throws. */
  private async settleSwap(name: string): Promise<void> {
    if ((await this.swap(name)) === null || !(await this.hasRecord(name))) return;
    const left = this.options.command.deadline(SWAP_BACK_MS);
    try {
      const ended = await this.settle(name, left);
      if (ended !== null && typeof ended !== "string") this.saidNotEnded(name, ended);
    } finally {
      left.release();
    }
  }

  /** Removes what a *Delete Box* with data left of the homes of the box `name`; what stays goes with the next try. Never throws. */
  private async clearRemoved(name: string): Promise<void> {
    const { command } = this.options;
    const left = command.deadline(HOMES_GONE_MS);
    try {
      if ((await this.boxHomesProblem()) !== null) return;
      const ended = await this.removeRemoved(name, left, () => !left.passed && !command.stopping);
      if (ended !== null)
        this.options.log(logLine`box ${outside(name)}: what a deletion left of its home could not be removed yet`);
    } catch (error) {
      this.options.log(
        logLine`box ${outside(name)}: what a deletion left of its home could not be removed yet (${outside(errorCode(error))})`,
      );
    } finally {
      left.release();
    }
  }

  /**
   * Removes the homes of the box `name` *Delete Box* took out of their places (`removedHomes`), following no link: in box
   * mode the daemon itself, which owns them, while `goesOn`, else Podman in the host user's namespace. Null once none is
   * left.
   */
  private async removeRemoved(name: string, left: Deadline, goesOn: () => boolean): Promise<BoxOutcome | null> {
    for (const { removed } of this.removedHomes(name)) {
      if (!(await exists(removed))) continue;
      if (this.boxMode) await this.options.data.removeTree(removed, goesOn);
      else {
        const gone = await this.step("removeHome", podmanRemoveHomeArgv(removed), left);
        if (gone !== null) return gone;
      }
    }
    return null;
  }

  /** The log line of a swap that could not be ended. */
  private saidNotEnded(name: string, ended: BoxOutcome): void {
    const why =
      ended.kind === "failed"
        ? ended.reason
        : ended.kind === "refused"
          ? logLine`${outside(ended.step)}, ${ended.why}`
          : outside("");
    this.options.log(logLine`box ${outside(name)}: its Set Up Again or Delete Box could not be ended yet (${why})`);
  }

  /**
   * Ends the swap of the box `name` its note tells of (`endSwap`), one at a time: null without a note, or while a *Set
   * Up Again* of this plugin has it in hand. The box's mark changes with it, unless a creation has marked the box, which
   * ends the mark itself. Never throws.
   */
  private settle(name: string, left: Deadline): Promise<Left | BoxOutcome | null> {
    const underWay = this.settling.get(name);
    if (underWay !== undefined) return underWay;
    if (this.swapping.has(name)) return Promise.resolve(null);
    const run = (async () => {
      const swap = await this.swap(name);
      return swap === null ? null : this.endSwap(name, swap, left, false);
    })().finally(() => this.settling.delete(name));
    this.settling.set(name, run);
    return run;
  }

  /**
   * Ends the swap `swap` of the box `name` (`oneContainer`), says so in its note (`keepNow`), then ends its mark
   * (`missing` where no container is left, or none could be brought back) and then removes the note, which stays when
   * Podman did not do its part. `own`: the mark is this swap's; else one of a live process is a creation's and stays,
   * and so does the note, which that creation removes (`make`).
   * Never throws.
   */
  private async endSwap(
    name: string,
    swap: BoxSwap,
    left: Deadline,
    own: boolean,
    missing: MissingMark = CREATE_MISSING,
  ): Promise<Left | BoxOutcome> {
    const state = boxStateFolder(this.options.data, name);
    let ended = await this.oneContainer(name, swap, left).catch((error: unknown): Failed => ({
      kind: "failed",
      failure: "cannotStart",
      reason: outside(errorCode(error)),
    }));
    // The container that is back may be one a refused run left, which never ran; a new one did.
    if (typeof ended === "string" && ended !== "gone" && (swap.done || !swap.there)) await this.keepsPort(name);
    if (typeof ended === "string" && !swap.done) ended = (await this.keepNow(name, swap)) ?? ended;
    const creates = !own && (await creationMark(state)) === "running";
    if (!creates) {
      if (ended === "there" || ended === "withOld") await boxRuns(state);
      // Once the new container ran, a failure only leaves the old one lying there.
      else if (ended === "gone" || !swap.done) await markMissing(state, missing);
    }
    // A note that stays says that nothing is to be undone (`keepNow`): the next start only looks again. The creation that
    // has the box marked may not have come to its look yet, and without the note it would take the box for a missing one.
    if (!creates && (ended === "there" || ended === "gone"))
      await this.options.data.remove(this.swapPath(name)).catch(() => undefined);
    return ended;
  }

  /**
   * Has the note of the box `name`'s swap say that nothing is to be undone any more (`BoxSwap.done`), or removes it where
   * it can't be written, as on a full disk: what a session writes from now on is never taken for the swap's own. Null
   * when either was done, else how the job ends; the box's mark then has to keep every start out.
   */
  private async keepNow(name: string, swap: BoxSwap): Promise<Failed | null> {
    try {
      await this.writeSwap(name, { ...swap, done: true });
      return null;
    } catch {
      return this.options.data.remove(this.swapPath(name)).then(
        () => null,
        (error: unknown): Failed => ({
          kind: "failed",
          failure: "cannotStart",
          reason: logLine`the note of the box's swap: ${outside(errorCode(error))}`,
        }),
      );
    }
  }

  /**
   * Leaves the box `name` with one container, after a deletion with none, but one Podman refuses to remove. Where the new one runs it stays, stopped again when the old one was, and
   * the old one goes. Else the new one goes, the record and the home are as before the swap, and the old one has its
   * name back and runs when it did; one that does not start is a stopped box, with a log line. The record names the port of
   * the one that stays, also where Podman made the new one only after an earlier look. The swap's own copy of
   * a home goes last, as removing a large one takes its time.
   */
  private async oneContainer(name: string, swap: BoxSwap, left: Deadline): Promise<Left | BoxOutcome> {
    const { command, data, log } = this.options;
    let goes: "box" | "both" = "both";
    if (swap.deletes && (await creationMark(boxStateFolder(data, name))) !== "none") {
      // Podman may still be at it, without the plugin that asked for it: a container it is about to remove is none to keep.
      const told = await this.whatGoes(name, left);
      // Without an answer nothing was removed, nor refused: the deletion stays one to end.
      if (typeof told !== "string") return told;
      goes = told;
      const rm = await this.step("rm", podmanRmArgv(name, goes), left);
      if (rm !== null && rm.kind !== "refused") return rm;
    }
    const now = await this.containers(name, left);
    if ("kind" in now) return now;
    // Another project's put aside is none of this swap: it stays, and says nothing of the box's own container.
    const own = now.aside === null || goes === "box" ? false : await this.ownAside(name, swap, left);
    if (typeof own !== "boolean") return own;
    const aside = own ? now.aside : null;
    // Until the old container is put aside, the one of the box's name is the old one.
    const isNew = aside !== null || !swap.there;
    if (swap.done || (isNew && now.box === "running")) {
      if (!swap.done && now.ports.box !== null) await this.recordPort(name, now.ports.box);
      // Said before the old one goes, as only that one tells the new one from it: a cut in between would take the new one
      // for the old and its home, the swap's copy, away from it.
      const kept = swap.done ? null : await this.keepNow(name, swap);
      if (kept !== null) return kept;
      const rm = aside === null ? null : await this.step("rm", podmanRmArgv(name, "aside"), left);
      if (now.box === null) return rm ?? "gone";
      if (rm !== null) log(logLine`box ${outside(name)}: the old container stays for now, as it could not be removed`);
      // With the swap's mark still there no session came in, nor did its user start or stop it.
      const untouched = !swap.done || (await creationMark(boxStateFolder(data, name))) !== "none";
      const stop = untouched && swap.there && !swap.running;
      const stopped = stop ? await this.step("stop", podmanStateArgv("stop", name), left) : null;
      if (stopped !== null && command.stopping) return stopped;
      if (stopped !== null) log(logLine`box ${outside(name)}: could not be stopped again after its Set Up Again`);
      return rm === null ? "there" : "withOld";
    }
    if (isNew && now.box !== null) {
      const rm = await this.step("rm", podmanRmArgv(name, "box"), left);
      if (rm !== null) return rm;
    }
    // Only the very folder this swap copied, on which no session ever ran.
    const copy = this.homeCopyPath(name);
    const usable = copy !== null && (await this.boxHomesUsable());
    if (usable && swap.home?.path === this.homePath(name)) {
      const there = await lstat(swap.home.path).catch(() => null);
      if (there?.isDirectory() && there.ino === swap.home.inode) await data.moveFolder(swap.home.path, copy);
    }
    const record = await this.record(name);
    if (record !== null) {
      const { port = now.ports.aside ?? record.port, worktrees = record.worktrees } = swap;
      if (port !== record.port || worktrees !== record.worktrees)
        await this.writeRecord(name, { ...record, port, worktrees });
    }
    if (aside !== null) {
      const back = await this.step("bringBack", podmanRenameArgv(name, "back"), left);
      if (back !== null) return back;
    }
    const gone = aside === null && (isNew || now.box === null);
    if (!gone && swap.running && (aside ?? now.box) !== "running") {
      const started = await this.startContainer(name, left);
      networkRenewed(boxStateFolder(data, name));
      if (started !== null) log(logLine`box ${outside(name)}: the old container is back, but did not start`);
    }
    // Also a copy the note does not name yet: what lies there is always a swap's.
    if (usable) await this.dropHomeCopy(name);
    return gone ? "gone" : "there";
  }

  /**
   * The Git identity *Set Up Again* writes again: each key with the chosen value, else the daemon user's, or null when it is
   * set in neither (removed in the box, as a new box gets no entry). A key Git could not read, or whose value the box would not
   * take, is left out, so the box keeps its own; each such key and each unset one gets a log line, which names a Git the
   * program check refused with its path and why.
   */
  private async gitIdentity(): Promise<{ key: "name" | "email"; value: string | null }[]> {
    const { command, git = noneChosen, log } = this.options;
    const changes: { key: "name" | "email"; value: string | null }[] = [];
    const chosen = await git();
    if (chosen === null) {
      log(logLine`box renew: the boxes' settings could not be read, the box keeps its own Git name and e-mail`);
      return changes;
    }
    for (const key of ["name", "email"] as const) {
      const gitKey = logLine`the daemon user's Git user.${outside(key)}`;
      (await gitIdentityOf(key, chosen, command)).read({
        refused: (reason) =>
          log(logLine`box renew: ${gitKey} was not read, as Git was refused (${reason}), the box keeps its own`),
        failed: () => log(logLine`box renew: ${gitKey} could not be read, the box keeps its own`),
        answer: (value) => {
          if (value === null) {
            log(logLine`box renew: ${gitKey} is not set, the box gets none`);
            changes.push({ key, value: null });
          } else if (gitValue(value) === null) {
            log(logLine`box renew: ${gitKey} is not a value the box takes, the box keeps its own`);
          } else {
            changes.push({ key, value });
          }
        },
      });
    }
    return changes;
  }

  /**
   * Removes the box `name`: its container, also one a *Set Up Again* put aside; with `withData` also its snapshots, its
   * home (in box mode the one it had outside it too), its history links and its preview port.
   * The project folder stays. With `back` its files are given back to the daemon user after that (`takeBack`), in the
   * same job, so no start comes between and gives them away again; whether they can be is looked at before anything is
   * deleted. A box that is gone while that failed says so (`deleted`). Never throws.
   */
  async remove(name: string, withData: boolean, timeoutMs: number, back: TakeBack | null = null): Promise<BoxOutcome> {
    const lease = await this.options.image.work.begin();
    const deadline = this.options.command.deadline(timeoutMs);
    try {
      const project = back === null ? null : await this.toTakeBack(name, back, deadline);
      if (project !== null && typeof project !== "string") return project;
      const ended = await this.drop(name, withData, deadline);
      if (project === null || back === null || ended.kind !== "done") return ended;
      const given = await this.broughtBack(name, project, back.timeoutMs);
      return given.kind === "failed" || given.kind === "refused" ? { ...given, deleted: true } : given;
    } catch (error) {
      return { kind: "failed", failure: "cannotStart", reason: logLine`box rm: ${outside(errorCode(error))}` };
    } finally {
      this.takingBack.delete(name);
      deadline.release();
      this.options.image.tidy();
      lease.end();
    }
  }

  /**
   * Gives the files of the project `back` names, whose box `name` is gone, from the box's user back to the daemon user
   * (B52): `podman unshare chown` over the project folder, only of what the box's user owns, following no link; never
   * the box's kept home. Ends with nothing changed in box mode, when the project's folder is not one its box may take,
   * while a container that mounts it is there or nobody can tell, and while something else still changes the files. One
   * that is cut off is noted, and the next one, or *Create Box*, finishes it. Never throws.
   */
  async takeBack(name: string, back: TakeBack): Promise<BoxOutcome> {
    const lease = await this.options.image.work.begin();
    const deadline = this.options.command.deadline(back.timeoutMs);
    try {
      const project = await this.toTakeBack(name, back, deadline);
      return typeof project === "string" ? await this.broughtBack(name, project, back.timeoutMs) : project;
    } catch (error) {
      return { kind: "failed", failure: "cannotStart", reason: logLine`box takeBack: ${outside(errorCode(error))}` };
    } finally {
      this.takingBack.delete(name);
      deadline.release();
      lease.end();
    }
  }

  /**
   * The folder of the project `back` names, once it may be given back: outside box mode, and one the box `name` may take
   * (`projectFolder`) and no other project's box has a record of that name for. It is held for this box from here until
   * the job ends (`takingBack`), on the one chain that writes records (`claim`): no box made meanwhile takes a folder in
   * or above it, also once this one's record is gone. Else how the job ends.
   */
  private async toTakeBack(name: string, back: TakeBack, left: Deadline): Promise<string | Failed> {
    if (this.boxMode) return notInBoxMode;
    const list = await left.run(left.ms, back.projects).catch(() => null);
    if (list === null) return noFolder("the project list could not be read");
    const project = list.find((p) => p.id === back.project)?.rootPath;
    if (project === undefined) return noFolder("no such project");
    const record = await this.record(name);
    if (record !== null && !(await sameFolder(record.project, project)))
      return { kind: "failed", failure: "otherProjectData", reason: outside("the box is another project's") };
    const held = this.records.then(async () => {
      const checked = await this.projectFolder(name, project);
      if ("kind" in checked) return checked;
      this.takingBack.set(name, project);
      return project;
    });
    this.records = held.catch(() => undefined);
    return held;
  }

  /** Gives the held folder `project` of the box `name` back once nothing of a box is left that may write it. */
  private async broughtBack(name: string, project: string, timeoutMs: number): Promise<BoxOutcome> {
    const left = this.options.command.deadline(timeoutMs);
    try {
      // A swap or a deletion cut off before comes to its end first.
      const settled = await this.settle(name, left);
      if (settled !== null && typeof settled !== "string") return settled;
      for (const which of ["box", "aside"] as const) {
        const there = await this.containerThere(name, left, which);
        if (typeof there !== "boolean") return there;
        if (!there) continue;
        // One of another project's box of that name doesn't write here.
        const printed = await this.inspected(podmanMountsArgv(name, which), left);
        if (typeof printed !== "string") return printed;
        const mounts = mountSources(printed);
        if (mounts === null) return mountsNotRead;
        if ([...mounts.values()].some((source) => meets(source, [project]))) return boxStillThere;
      }
      // Bringing a snapshot back writes as the box's user: it ends first, and none begins meanwhile.
      const give = async () => {
        await this.exit(podmanRmSnapshotsArgv(name), left);
        const there = await this.exit(podmanContainerExistsArgv(name, "snapshots"), left);
        if ("kind" in there) return there;
        if (there.code !== 1) return inChange("a container at the box's snapshots is there, or nobody can tell");
        return this.giveBack(project, left);
      };
      const given = await left.wait(() => this.options.dropSnapshots?.(name, give) ?? give(), {
        resolve: timedOut(left),
      });
      return given ?? done();
    } finally {
      left.release();
    }
  }

  /** Whether a `chown` outside this job still works on the project folder `project`, or nobody can tell (`chownRuns`). */
  private changedElsewhere(project: string): Promise<boolean> {
    return chownRuns((path) => meets(path, [project]));
  }

  /**
   * The one step that gives the files of `project` back, noted before it begins and until it ended well, so one cut off
   * is known as such. A folder that is another user's after it, though nothing was ever noted of it, held nothing of a
   * box. Only once no container that mounts the folder is there. Null when all is the daemon user's, else how the job ends.
   */
  private async giveBack(project: string, left: Deadline): Promise<BoxOutcome | null> {
    if (await this.changedElsewhere(project)) return inChange("a chown on the project folder still runs");
    await this.owners.notWholeAbove(project);
    await this.owners.write(project, "takingBack");
    const step = await this.step("takeBack", podmanTakeBackArgv(project), left);
    // Another user's folder it could not look into refuses it too: that one stays theirs.
    if (step !== null && (step.kind !== "refused" || (await this.stillOfBox(project, left)))) return step;
    await this.owners.clear(project);
    return (await this.owners.isMine(project)) ? null : ofOthers;
  }

  /**
   * Gives the folders `paths` to the box's user, null once they are; else how the job ends. A `chown` that ends by itself
   * went through all of a folder and changed the folder itself last. So when it is refused somewhere, the host user's own
   * files get his own group first (`podmanOwnGroupArgv`) and it runs once more; what refuses it then too is another
   * user's, or lies where nothing can be changed, and stays as it is.
   */
  private async give(name: string, paths: readonly string[], left: Deadline): Promise<BoxOutcome | null> {
    const first = await this.exit(podmanChownArgv(paths), left);
    if ("kind" in first) return first;
    if (first.code !== REFUSED_SOME) return first.code === 0 ? null : refused("chown", first);
    const group = await this.step("chown", podmanOwnGroupArgv(paths), left);
    if (group !== null && group.kind !== "refused") return group;
    const again = await this.exit(podmanChownArgv(paths), left);
    if ("kind" in again) return again;
    if (again.code === 0) return null;
    // Any other exit, as of one that was killed or of Podman itself, says nothing of how far it came.
    if (again.code !== REFUSED_SOME) return refused("chown", again);
    for (const path of paths) if (await this.owners.isMine(path)) return refused("chown", again);
    this.options.log(logLine`box ${outside(name)}: files in the project folder whose owner can't be changed stay so`);
    return null;
  }

  /** Whether something in `project` is still the box user's (`podmanStillOfBoxArgv`), or nobody can tell. */
  private async stillOfBox(project: string, left: Deadline): Promise<boolean> {
    if (left.passed) return true;
    const limits = { ...STEP_LIMITS, timeoutMs: left.limit(left.ms) };
    const found = await this.options.command.podman(podmanStillOfBoxArgv(project), limits);
    // It ends 1 at a folder it can't look into, having gone through all the rest.
    return !found.ok || found.code > 1 || found.stdout !== "";
  }

  /** Whose the files of the project folder `project` are (`ProjectOwners.of`). Never throws. */
  private async filesOf(project: string): Promise<ProjectOwner> {
    const name = boxNameOf(project);
    const record = name === null ? null : await this.record(name);
    const own = name !== null && record !== null && (await sameFolder(record.project, project));
    return this.owners.of(project, own ? this.homePath(name) : null);
  }

  /**
   * The projects of `projects` whose files are not the daemon user's (B52), null in box mode, where no owner changes and
   * nothing is to be said. Not read when Paseo's list, or a folder, takes longer than `OWNERS_MS`. Never throws.
   */
  async projectOwners(projects: () => Promise<readonly ProjectFolder[]>): Promise<ProjectOwnersView> {
    if (this.boxMode) return null;
    const left = this.options.command.deadline(OWNERS_MS);
    try {
      const read = async () => {
        const found: NonNullable<ProjectOwnersView>["projects"] = [];
        for (const { rootPath: project } of await projects()) {
          const files = await this.filesOf(project);
          if (files !== "yours" && found.length < MAX_BOXES) found.push({ project, files });
        }
        return { read: true, projects: found };
      };
      return await left.run(left.ms, read);
    } catch {
      return { read: false, projects: [] };
    } finally {
      left.release();
    }
  }

  /** Removes the box `name`'s state folder when it holds nothing, as after a job that found no box. Never throws. */
  async tidyState(name: string): Promise<void> {
    await this.options.data.removeFolder(boxStateFolder(this.options.data, name)).catch(() => undefined);
  }

  private async drop(name: string, withData: boolean, left: Deadline): Promise<BoxOutcome> {
    const { data } = this.options;
    // The home to remove is `<box homes>/<name>`: only under a folder that may hold homes, never under another.
    const homesProblem = withData ? await this.boxHomesProblem() : null;
    if (homesProblem !== null) return homesProblem;
    await this.settling.get(name);
    const rm = await this.removeContainer(name, left);
    if (rm !== null) return rm;
    if (!withData) return done();
    await this.clearing.get(name);
    const drop = () => this.removeSnapshots(name, left);
    const dropped = await left.wait(() => this.options.dropSnapshots?.(name, drop) ?? drop(), {
      resolve: timedOut(left),
    });
    if (dropped !== null) return dropped;
    // A box made before the notes of owners were kept: once its home and record are gone, nothing else says whose the
    // files are (B52). On a full disk the box still goes.
    const project = this.boxMode ? null : ((await this.record(name))?.project ?? null);
    if (project !== null && (await this.owners.note(project)) === null && (await this.filesOf(project)) === "box")
      await this.owners.write(project, "given").catch(() => undefined);
    // Each home goes out of its place in one step first, the one the box had outside box mode too (`removedHomes`), and
    // before that what an earlier deletion left there.
    const inTime = () => !left.passed;
    try {
      let gone = await this.removeRemoved(name, left, inTime);
      if (gone !== null) return gone;
      for (const { home, removed } of this.removedHomes(name))
        if (await exists(home)) await data.moveFolder(home, removed);
      gone = await this.removeRemoved(name, left, inTime);
      if (gone !== null) return gone;
      const copy = this.homeCopyPath(name);
      if (copy !== null) await data.removeTree(copy, inTime);
    } catch (error) {
      if (left.passed) return timedOut(left);
      return { kind: "failed", failure: "cannotStart", reason: logLine`the box home: ${outside(errorCode(error))}` };
    }
    try {
      await this.unlinkHistory(name);
      await data.remove(this.recordPath(name));
      // The box's lock goes with it (`server/box-lock.ts`): the files of sessions that are gone, then this job's own. In
      // this order, so a start that finds no job sees whether its session file went with them, and writes it anew.
      const state = boxStateFolder(data, name);
      await data.removeTree(join(state, SESSIONS_FOLDER), () => !left.passed);
      await data.remove(join(state, JOB_FILE));
      await data.remove(
        join(state, CREATING_FILE),
        join(state, RUN_FILE),
        join(state, NO_NETWORK_FILE),
        join(state, RIGHTS_FILE),
        join(state, ATTACHMENTS_FILE),
      );
      await data.removeFolder(state).catch(async (error: unknown) => {
        // A start that came meanwhile may have its session file in it: that folder stays, and the box is deleted.
        const stays = errorCode(error) === "ENOTEMPTY" ? await readdir(state) : [];
        if (stays.length !== 1 || stays[0] !== SESSIONS_FOLDER) throw error;
      });
    } catch (error) {
      return {
        kind: "failed",
        failure: "cannotStart",
        reason: logLine`the box's record: ${outside(errorCode(error))}`,
      };
    }
    return done();
  }

  /**
   * Which containers a *Delete Box* of the box `name` removes: the one of the box's name whatever it mounts, as that is
   * the box the user saw and chose, and the one put aside with it unless that is another project's (`ownAside`). Where
   * none lies there, both all the same: Podman may put the box's own aside only now. Else how the job ends, with nothing
   * removed.
   */
  private async whatGoes(name: string, left: Deadline): Promise<"box" | "both" | BoxOutcome> {
    const there = await this.containerThere(name, left, "aside");
    if (typeof there !== "boolean") return there;
    const own = there ? await this.ownAside(name, await this.swap(name), left) : true;
    if (typeof own !== "boolean") return own;
    return own ? "both" : "box";
  }

  /**
   * Removes the container of the box `name`, also its own one put aside (`whatGoes`): the next start in it then creates
   * it again (`markMissing`), also when a later step of the deletion fails or is cut off. Podman may remove it without the
   * plugin hearing of it, as the plugin's stop, the daemon's end or the job's limit cuts the step off. So the box is
   * marked and a note (`DELETING`) written before, and both stay then: the plugin's next start or the box's next job
   * removes the container (`settle`). A box already marked is never one to start as it is, so its mark and its
   * notes stay as they are. Null once it is gone, else how the job ends.
   */
  private async removeContainer(name: string, left: Deadline): Promise<BoxOutcome | null> {
    const state = boxStateFolder(this.options.data, name);
    const marked = (await creationMark(state)) !== "none";
    this.swapping.add(name);
    try {
      const goes = await this.whatGoes(name, left);
      if (typeof goes !== "string") return goes;
      // On a full disk the box still goes.
      const noted =
        !marked &&
        (await this.writeSwap(name, DELETING).then(
          () => true,
          () => false,
        ));
      if (noted) await markMissing(state);
      const rm = await this.step("rm", podmanRmArgv(name, goes), left);
      if (rm === null) {
        await markMissing(state);
        await this.options.data.remove(this.swapPath(name));
        return null;
      }
      // Podman refused it: the box is there as before, or it went all the same.
      if (rm.kind === "refused" && !marked) {
        const look = this.options.command.deadline(BOX_TIMEOUT_MS);
        await this.endSwap(name, { ...DELETING, deletes: false }, look, true);
        look.release();
      }
      return rm;
    } finally {
      this.swapping.delete(name);
    }
  }

  /**
   * Removes the volume with the box's snapshots; a box that never had any has none. A container left at them goes first,
   * but not one that runs, from before a restart of the daemon: it may be bringing a snapshot back, and is refused.
   */
  private async removeSnapshots(name: string, left: Deadline): Promise<BoxOutcome | null> {
    await this.exit(podmanRmSnapshotsArgv(name), left);
    const ended = await this.exit(podmanDropSnapshotsArgv(name), left);
    if ("kind" in ended) return ended;
    return ended.code === 0 || ended.code === NO_SUCH_VOLUME ? null : refused("removeSnapshots", ended);
  }

  /**
   * The folders the box `name`'s snapshots are of (B46), each checked now as for a new container of the box: its project
   * folder, its home, and the worktrees folder its record names, null when a box may not mount that one now. Null for a
   * box without a record or a project, a text for why its folders may not be mounted. Never throws.
   */
  async snapshotFolders(name: string): Promise<SnapshotFolders | LogText | null> {
    const record = await this.record(name);
    if (record === null || record.project === null) return null;
    const { project } = record;
    for (const why of [await this.projectFolder(name, project), await this.boxHomesProblem()])
      if (why !== null && "kind" in why && why.kind === "failed") return why.reason;
    const home = this.homePath(name);
    if (!(await isFolder(home))) return homeNoFolder.reason;
    const checked = record.worktrees === null ? null : await this.worktreesCheck(name, project);
    const same = checked !== null && "folder" in checked && checked.folder === record.worktrees;
    const worktrees = same && (await isFolder(checked.folder)) ? checked.folder : null;
    return { project, worktrees, home };
  }

  /**
   * The image a new box starts from: this plugin version's, or the last one built on it, with the languages chosen now or
   * from the own Containerfile's text now (`BoxImage.target`). While the languages can't be read it is the one of the
   * last finished build, and nothing is built (`BoxImage.standIn`). When it is not there yet it is built first, as *Set Up Again* builds it (`BoxImage.fresh`, a
   * build under way joined, B150; none before the user agreed to builds, B38): all of them, also when only the last one is missing. When
   * it is there, nothing is built, and it is only made ready for boxes when a build left it without that
   * (`BoxImage.ready`), within a build's limit too. The neutral box joins a build but starts none after a failed one (`Boxes.neutralHeld`
   * says when one does); decided here, right before the build would start, as one under way may fail meanwhile. The
   * build runs within its own limit, not the job's. Ends with the image and the ms that were left of the
   * job's time when that began; or how the job ends.
   */
  private async newImage(
    name: string,
    left: Deadline,
    lease: BoxLease,
  ): Promise<{ image: string; left: number } | BoxOutcome> {
    // The plugin's image first: in box mode the host's own files are read in a container of it.
    const plugin = await this.imageThere(podmanImageExistsArgv(), left);
    if (typeof plugin !== "boolean") return plugin;
    if (plugin) {
      const target = await this.options.image.target(false, left);
      if (!target.ok) {
        const last =
          target.of === "languages" && target.unread ? await this.options.image.standIn(target.detail, left) : null;
        if (last !== null) return this.readyImage(name, last, left, lease);
        // Without the word of a build: an update of this box alone ends, not a whole *Update All*.
        return { kind: "failed", failure: BUILD_FAILURES[target.failure], reason: target.detail };
      }
      if (target.layers.length === 0) return this.readyImage(name, target.image, left, lease);
      const there = await this.imageThere(podmanImageExistsArgv(target.image), left);
      if (typeof there !== "boolean") return there;
      if (there) return this.readyImage(name, target.image, left, lease);
    }
    const last = this.options.image.job();
    if (name === NO_BOX && last?.state === "failed" && last.reason !== null && last.reason !== LANGUAGES_UNREAD)
      return buildFailed(last.reason);
    const ms = left.left();
    const during = this.options.command.deadline(IMAGE_BUILD_TIMEOUT_MS);
    try {
      const image = await this.build(during, lease);
      return typeof image === "string" ? { image, left: ms } : image;
    } finally {
      during.release();
    }
  }

  /** The image `image`, which is there, once boxes start from it at once; `newImage`'s end. */
  private async readyImage(
    name: string,
    image: string,
    left: Deadline,
    lease: BoxLease,
  ): Promise<{ image: string; left: number } | BoxOutcome> {
    // The neutral box starts no such step after one that failed, as it starts no build then.
    const missed = name === NO_BOX ? this.options.image.missed(image) : null;
    if (missed !== null) return buildFailed(missed);
    const ms = left.left();
    const during = this.options.command.deadline(IMAGE_BUILD_TIMEOUT_MS);
    try {
      lease.pause();
      const failure = await this.options.image.ready(image, during);
      await lease.resume();
      return failure === null ? { image, left: ms } : buildFailed(failure);
    } finally {
      during.release();
    }
  }

  /** Whether `podman image exists` finds the image: true for exit 0, false for 1; else how the job ends. */
  private async imageThere(argv: PodmanArgv, left: Deadline): Promise<boolean | BoxOutcome> {
    const ended = await this.exit(argv, left);
    if ("kind" in ended) return ended;
    return ended.code === 0 ? true : ended.code === 1 ? false : refused("imageCheck", ended);
  }

  /**
   * The image line's build (`BoxImage.fresh`) within `left`: a build under way is joined. Ends with the image it made,
   * or how the job ends, the build's fixed reason as the job's; one that was not begun, as what decides the image could
   * not be read, ends this box's job alone.
   */
  private async build(left: Deadline, lease: BoxLease): Promise<string | BoxOutcome> {
    lease.pause();
    const late: FreshImage = { ok: false, failure: "timed out" };
    const built = await left.wait(() => this.options.image.fresh(left.limit(left.ms)), { resolve: late });
    await lease.resume();
    if (built.ok) return built.image;
    return built.unread === true ? withoutBuild(built.failure) : buildFailed(built.failure);
  }

  /**
   * What the boxes' settings give the box `name`, its previews and its memory, read before anything of a box is made or
   * goes; or how the job ends once its time is up.
   */
  private async chosen(name: string, left: Deadline): Promise<Pick<BoxSetup, "previews" | "memory"> | Failed> {
    const { previews, memory } = this.options;
    const read = await left.wait(() => Promise.all([previews?.() ?? 1, memory?.(name) ?? DEFAULT_BOX_MEMORY]), {
      resolve: null,
    });
    return read === null ? timedOut(left) : { previews: read[0], memory: read[1] };
  }

  /** Writes the box's seccomp profile: its path, or how the job ends when it cannot be written (B31). */
  private async seccomp(): Promise<SeccompProfilePath | Failed> {
    const path = await writeSeccompProfile(this.options.data);
    return path ?? { kind: "failed", failure: "cannotStart", reason: outside(SECCOMP_MISSING) };
  }

  /**
   * Runs the Podman step `what`: null when it ended 0, else how the job ends (refused with the step, its exit code
   * and Podman's reason for any other exit).
   */
  private async step(what: PodmanStep, argv: PodmanArgv, left: Deadline): Promise<BoxOutcome | null> {
    const ended = await this.exit(argv, left);
    if ("kind" in ended) return ended;
    return ended.code === 0 ? null : refused(what, ended);
  }

  /** Runs one Podman step within what is left of the job's time: its exit, or how the job ends without one. */
  private async exit(argv: PodmanArgv, left: Deadline): Promise<PodmanExit | Failed> {
    if (left.passed) return timedOut(left);
    const result = await this.options.command.podman(argv, { ...STEP_LIMITS, timeoutMs: left.limit(left.ms) });
    return result.ok ? result : failedRun(result);
  }

  /**
   * The box's own `podman run` as a step: its error output is searched for the refusals the plugin knows
   * (`runRefusal`), each with a fixed reason of its own; any other goes into the log line as every step's (B27).
   * The container a refused run left goes (`removeMade`), so the next try does not meet its name; a name taken left
   * none. `run` is its id: a creation notes it first (`RUN_FILE`); of a *Set Up Again*'s, the swap's note tells.
   */
  private async runStep(
    setup: Omit<BoxSetup, "run">,
    left: Deadline,
    run: string = randomUUID(),
  ): Promise<BoxOutcome | null> {
    if (left.passed) return timedOut(left);
    const limits = { ...STEP_LIMITS, timeoutMs: left.limit(left.ms) };
    const result = await this.options.command.podman(podmanRunArgv({ ...setup, run }), limits);
    if (!result.ok) return failedRun(result);
    if (result.code === 0) return null;
    const why = runRefusal(result.stderr);
    if (why === "nameTaken") return nameTaken;
    const gone = (await this.removeMade(run, left)).end === null;
    if (!gone) this.options.log(logLine`box: the container of a refused run could not be removed`);
    if (why === "pastaTooOld")
      return { kind: "failed", failure: why, reason: logLine`pasta is too old for the box's network` };
    if (why === "portTaken") {
      const port = takenPort(result.stderr, previewPorts(setup.port, setup.previews));
      return { ...portTaken(port), ...(gone ? {} : { stays: true as const }) };
    }
    return refused("run", result);
  }

  private runPath(name: string): string {
    return join(boxStateFolder(this.options.data, name), RUN_FILE);
  }

  /** The note of the run of a creation of the box `name` that has not ended, or null when there is none. Never throws. */
  private async runNote(name: string): Promise<RunNote | null> {
    return parseRunNote(await readFile(this.runPath(name), "utf8").catch(() => ""));
  }

  /**
   * Removes the container the run `run` made, found by that run's own label and removed by its id: never one of the box's
   * name another run made, also when Podman's words for a taken name were not known. Whether it was `found`, and `end` how
   * a job ends that needs it gone, null when none is left.
   */
  private async removeMade(run: string, left: Deadline): Promise<{ found: boolean; end: BoxOutcome | null }> {
    if (left.passed) return { found: false, end: timedOut(left) };
    const limits = { ...STEP_LIMITS, timeoutMs: left.limit(left.ms) };
    const listed = await this.options.command.podman(podmanMadeByArgv(run), limits);
    if (!listed.ok) return { found: false, end: failedRun(listed) };
    if (listed.code !== 0) return { found: false, end: refused("look", listed) };
    if (listed.stdout.trim() === "") return { found: false, end: null };
    const rm = podmanRmMadeArgv(listed.stdout);
    if (rm !== null) return { found: true, end: await this.step("rm", rm, left) };
    const reason = outside("the container of an earlier run could not be read");
    return { found: true, end: { kind: "failed", failure: "cannotStart", reason } };
  }

  /**
   * *Stop*, *Start* or *Restart*: Podman's steps on the box's container, within `timeoutMs`. With `ask` what runs in the
   * box is asked to end first: by a `force`, against its sessions too (B47), or as the box is `idle` and has none (B48).
   * Never throws.
   */
  async setState(
    action: "stop" | "start" | "restart",
    name: string,
    timeoutMs: number,
    ask: "force" | "idle" | null = null,
  ): Promise<BoxOutcome> {
    const begun = this.options.image.work.begin();
    const lease = begun instanceof Promise ? await begun : begun;
    const left = this.options.command.deadline(timeoutMs);
    try {
      if (this.settling.has(name)) await this.settling.get(name);
      // The scope the box's network needs, before it is stopped: without it the box is left as it was (B154).
      const refusal = action === "restart" ? await this.options.command.networkRefusal() : null;
      if (refusal !== null) return failedRun(refusal);
      if (action === "restart" && worktreesInProject(await this.record(name))) return oldWorktrees;
      if (ask !== null) await this.askToEnd(name, left);
      if (action === "restart") {
        const stopped = await this.step("stop", podmanStateArgv("stop", name), left);
        if (stopped !== null) return stopped;
      }
      const starts = action !== "stop";
      const ended = await (starts
        ? this.startContainer(name, left)
        : this.step("stop", podmanStateArgv("stop", name), left));
      if (ended !== null) return ended;
      if (starts) await this.keepsPort(name);
      const again = ask === "force" && action === "stop" ? await this.staysStopped(name, left) : null;
      if (again !== null) return again;
      networkRenewed(boxStateFolder(this.options.data, name));
      return done();
    } finally {
      left.release();
      lease.end();
    }
  }

  /**
   * The one start of a container that is there already: none of a box `worktreesInProject` names. Its port never changes, so
   * a taken one is named (B314). Null once it runs.
   */
  private async startContainer(name: string, left: Deadline): Promise<BoxOutcome | null> {
    const record = await this.record(name);
    if (worktreesInProject(record)) return oldWorktrees;
    const ended = await this.exit(podmanStateArgv("start", name), left);
    if ("kind" in ended) return ended;
    if (ended.code === 0) return null;
    // As many as a box can have: the container may be older than the number set now.
    return record !== null && runRefusal(ended.stderr) === "portTaken"
      ? portTaken(takenPort(ended.stderr, previewPorts(record.port, PREVIEWS_MAX)))
      : refused("start", ended);
  }

  /**
   * Asks what runs in the box `name` to end before it is stopped (B47). How that ends says nothing, also when the box does
   * not answer: what does not end by itself ends with the box.
   */
  private async askToEnd(name: string, left: Deadline): Promise<void> {
    if (left.passed) return;
    const limits = { ...STEP_LIMITS, timeoutMs: left.limit(PROGRAMS_END_MS + ASK_SPARE_MS) };
    await this.options.command.podman(podmanEndProgramsArgv(name), limits);
  }

  /**
   * After a forced *Stop*, or the stop of a forced update: a start that was past the lock as the job began (server/box-lock.ts) starts the box again. So
   * a box that runs is stopped again until no session is left, `SESSIONS_GONE_MS` at most, and no start comes meanwhile.
   * Null once it stays stopped, else why it could not be stopped again. A look that fails says nothing: it is stopped.
   */
  private async staysStopped(name: string, left: Deadline): Promise<BoxOutcome | null> {
    const gone = this.options.command.deadline(this.options.sessionsGoneMs ?? SESSIONS_GONE_MS);
    try {
      for (;;) {
        // Read before the look at the box: whatever started it has ended then.
        const over = gone.passed || (await sessionHolds(boxStateFolder(this.options.data, name))) === null;
        const now = await this.containers(name, left);
        if ("kind" in now) return null;
        const ended = now.box === "running" ? await this.step("stop", podmanStateArgv("stop", name), left) : null;
        if (ended !== null || over) return ended;
        await this.pause(LOOK_EVERY_MS);
      }
    } finally {
      gone.release();
    }
  }

  /** Waits `ms` on the plugin's clock. */
  private async pause(ms: number): Promise<void> {
    const next = this.options.command.deadline(ms);
    await next.wait(() => new Promise<void>(() => undefined), { resolve: undefined });
    next.release();
  }

  /** The box's record, or null when there is none or it is not one. */
  async record(name: string): Promise<BoxRecord | null> {
    try {
      return parseBoxRecord(await readFile(this.recordPath(name), "utf8"), name);
    } catch {
      return null;
    }
  }

  /**
   * `write` of the box `name`'s record, one at a time (`records`), after its folders are checked against the other
   * boxes' once more there: a project folder that meets another box's fails as no project folder, a worktrees folder
   * that does is dropped with a log line, as `worktreesCheck` drops it. `write` gets the worktrees folder the box
   * mounts. Never runs two writes at once, also when one throws.
   */
  private claim<T>(
    name: string,
    project: string | null,
    found: string | null,
    write: (worktrees: string | null) => Promise<T>,
  ): Promise<T | Failed> {
    const claimed = this.records.then(async (): Promise<T | Failed> => {
      const others = await this.othersFolders(name);
      if (project !== null && meets(project, others)) return noFolder(`the project folder ${OTHER_BOX}`);
      let worktrees = found;
      if (worktrees !== null && meets(worktrees, others)) {
        this.options.log(logLine`box: no worktrees folder to mount, ${outside(`it ${OTHER_BOX}`)}`);
        worktrees = null;
      }
      return write(worktrees);
    });
    this.records = claimed.catch(() => undefined);
    return claimed;
  }

  /**
   * The box's preview port: the one its record keeps, else the lowest of `PREVIEW_PORTS` whose slot (`previewSlot`) no
   * other box has and none of `taken`, the ports another program holds, written into its record with the project folder
   * and the worktrees folder it mounts (`claim`). Fails when the project folder meets another box's or another box's
   * project has its chat history name (`historyFree`), when all ports are taken or the record cannot be written.
   */
  private async port(box: ProjectBox, found: string | null, taken: readonly number[] = []): Promise<BoxPlace | Failed> {
    const { name, project } = box;
    const own = box.record;
    const full: Failed = { kind: "failed", failure: "cannotStart", reason: outside("no free preview port") };
    const chosen = this.claim(name, project, found, async (worktrees) => {
      // Checked once more on the one chain that writes records: two creations at once never both take the name.
      if (project !== null && !(await this.historyFree(name, project))) return historyTaken;
      const used = new Set(taken.map(previewSlot));
      for (const other of await readdir(boxesFolder(this.options.data)).catch(() => [] as string[])) {
        if (other === name) continue;
        // The note on both sides of the record, as `othersFolders` reads it: a swap may give the box its old port back.
        const before = await this.swap(other);
        const record = await this.record(other);
        const old = [before, await this.swap(other)].flatMap((swap) => (swap?.done === false ? (swap.port ?? []) : []));
        // Nor the one a creation cut off at another port goes back to.
        const known = (await this.runNote(other))?.port ?? null;
        if (known !== null) old.push(known);
        for (const p of [...(record === null ? [] : [record.port]), ...old]) used.add(previewSlot(p));
      }
      let port: number | null = own !== null && !used.has(previewSlot(own.port)) ? own.port : null;
      for (let p = PREVIEW_PORTS.first; port === null && p <= PREVIEW_PORTS.last; p++)
        if (!used.has(previewSlot(p))) port = p;
      if (port === null) return full;
      try {
        await this.writeRecord(name, { port, project, worktrees, ...(neverMade(own) ? { made: false as const } : {}) });
      } catch {
        return full;
      }
      return { port, worktrees };
    });
    return chosen.catch(() => full);
  }

  /** Notes that a container of the box `name` ran, so its preview port stays its own from now on (`BoxRecord.made`). */
  private async keepsPort(name: string): Promise<void> {
    const record = await this.record(name);
    if (record?.made !== false) return;
    const { port, project, worktrees } = record;
    await this.writeRecord(name, { port, project, worktrees }).catch(() => undefined);
  }

  /** Notes that the box `name` runs: it keeps its port and is no longer one being created (`boxRuns`). */
  private async boxRan(name: string): Promise<void> {
    await this.keepsPort(name);
    await boxRuns(boxStateFolder(this.options.data, name));
  }

  private writeRecord(name: string, record: BoxRecord): Promise<void> {
    return this.options.data.write(this.recordPath(name), boxRecordText(record), 0o600);
  }

  /**
   * Writes the Git name and email chosen in the settings, each else the daemon user's, read with `git config --global
   * --get` (`gitIdentityOf`), into the new home's Git configuration; never the file itself. A missing value gets no entry and a log line, which
   * names a Git the program check refused with its path and why.
   */
  private async writeGitIdentity(home: string): Promise<void> {
    const { command, git = noneChosen, log } = this.options;
    const chosen = await git();
    if (chosen === null)
      log(logLine`box new: the boxes' settings could not be read, the box gets the daemon user's Git name and e-mail`);
    const read = async (key: "name" | "email") => {
      const gitKey = logLine`the daemon user's Git user.${outside(key)}`;
      const without = (line: LogText) => {
        log(line);
        return null;
      };
      const notSet = () => without(logLine`box new: ${gitKey} is not set, the box gets none`);
      return (await gitIdentityOf(key, chosen, command)).read({
        refused: (reason) =>
          without(logLine`box new: ${gitKey} was not read, as Git was refused (${reason}), the box gets none`),
        failed: notSet,
        answer: (value) => gitValue(value) ?? notSet(),
      });
    };
    const name = await read("name");
    const email = await read("email");
    if (name === null && email === null) return;
    // No box ran on the home yet, which is still the daemon user's: no one else can have put a link here.
    const beside = join(home, NEW_IDENTITY);
    try {
      await rm(beside, { force: true });
      await writeFile(beside, gitConfig(name, email), { mode: 0o644, flag: "wx" });
      await rename(beside, join(home, ".gitconfig"));
    } catch {
      log(logLine`box new: the box's Git identity could not be written`);
    }
  }

  /**
   * Paseo's attachment folders as a box mounts them, read-only on their own paths. In box mode both, made and closed to
   * mode 0300 first (`prepareAttachmentFolders`), with their identities for `ATTACHMENTS_FILE`. Outside it `uploads`
   * alone, made and its list closed first (`closeUploads`), and null for the identities.
   */
  private async paseoMounts(): Promise<{ mounts: ReadOnlyMount[]; ids: AttachmentIds | null }> {
    if (this.boxMode) return prepareAttachmentFolders(this.attachmentOptions());
    const uploads = await closeUploads(this.attachmentOptions(), "box new", true);
    return { mounts: uploads === null ? [] : [{ source: uploads, target: uploads }], ids: null };
  }

  private attachmentOptions() {
    return { paseoHome: this.paseoHome(), uid: process.getuid?.(), log: this.options.log };
  }

  private attachmentsFile(name: string): string {
    return join(boxStateFolder(this.options.data, name), ATTACHMENTS_FILE);
  }

  /** In box mode, keeps the attachment folders' identities `ids` the box `name` now mounts; a failure is a log line. */
  private async writeAttachments(name: string, ids: AttachmentIds | null): Promise<void> {
    if (ids === null) return;
    await this.options.data.write(this.attachmentsFile(name), `${JSON.stringify(ids)}\n`, 0o600).catch(() => {
      this.options.log(logLine`box new: the box's attachment folders could not be noted`);
    });
  }

  /** The attachment folders' identities the box `name` was set up with; null without them. Never throws. */
  private async attachmentsOf(name: string): Promise<AttachmentIds | null> {
    return readFile(this.attachmentsFile(name), "utf8").then(attachmentIdsOf, () => null);
  }

  /**
   * Before each start behind the wrap in the box `name`, in box mode: Paseo's attachment folders checked, a mode other
   * than 0300 set back (`checkAttachmentFolders`), and a log line when the box mounts other folders than those there
   * now, so it is to be set up again. Outside box mode only the list of `uploads` is closed again (`closeUploads`).
   * Never throws.
   */
  async checkAttachments(name: string, hook: string): Promise<void> {
    if (!this.boxMode) {
      await closeUploads(this.attachmentOptions(), hook);
      return;
    }
    const now = await checkAttachmentFolders(this.attachmentOptions(), hook);
    if (sameAttachments(await this.attachmentsOf(name), now)) return;
    this.options.log(
      logLine`${outside(hook)}: the box ${outside(name)} mounts Paseo's attachment folders as they were when it was set up: set it up again`,
    );
  }

  /**
   * Of the boxes `names`, in box mode, those that mount other attachment folders than Paseo's now, or none (set up
   * before they were mounted): attachments from the app reach them only once they are set up again. Outside box mode
   * none. Never throws.
   */
  async attachmentsOld(names: readonly string[]): Promise<string[]> {
    if (!this.boxMode) return [];
    const now = await attachmentIds(this.attachmentOptions());
    const old: string[] = [];
    for (const name of names) if (!sameAttachments(await this.attachmentsOf(name), now)) old.push(name);
    return old;
  }

  /**
   * The proxy's CA for a new box: its file with the certificates in it, `none` when launches get none by the settings, or
   * `missing` with why there is to be one but this box can't get it now. Asks nothing of Podman and writes nothing. A CA
   * file a setting names in the data folder is refused, and in box mode one where a box can write (a data root, the box
   * homes). Never throws.
   */
  private async caSource(): Promise<CaSource> {
    const { data, profile } = this.options;
    const missing = (why: LogText | null): CaSource => ({ kind: "missing", why });
    const ca = await this.options.caFile().catch(() => "missing" as const);
    if (ca === null) return { kind: "none" };
    if (ca === "missing") return missing(null);
    const file = ca.path;
    if (!mountable(file) || !(await isFile(file)))
      return missing(logLine`the proxy's CA file is not there, the box gets none`);
    // Where it really lies is checked first, and only that file is read, following no link.
    const where = await real(file);
    if (!ca.fetched && inside(where, await real(data.dir)))
      return missing(logLine`the proxy's CA file lies in the plugin's own data folder, the box gets none`);
    if (this.boxMode) {
      const writable = await Promise.all([boxHomesOf(profile) ?? "/", ...dataRootsOf(profile)].map(real));
      if (writable.some((folder) => inside(where, folder)))
        return missing(logLine`the proxy's CA file lies where a box can write, the box gets none in box mode`);
    }
    const read = await readCertificates(where, this.boxMode ? CA_MAX_BYTES_BOX_MODE : CA_MAX_BYTES);
    if (!read.ok) return missing(logLine`the proxy's CA file ${read.why}, the box gets none`);
    const copyFolder = this.boxMode ? await this.copyFolder() : null;
    if (this.boxMode && copyFolder === null)
      return missing(logLine`no folder for the proxy's CA beside the Podman socket, the box gets none in box mode`);
    return { kind: "file", file, fetched: ca.fetched, pem: read.pem, copyFolder };
  }

  /** The path a box made now has the proxy's CA at; null when it would get none. Never throws. */
  async caPath(): Promise<string | null> {
    const source = await this.caSource();
    return source.kind === "file" ? source.file : null;
  }

  /** The log line of a box that is made without the CA there is to be. */
  private saidNoCa(source: CaSource): void {
    if (source.kind === "missing" && source.why !== null) this.options.log(logLine`box new: ${source.why}`);
  }

  /** Whether an update leaves a box its CA now: there is one, or by the settings none. Never throws. */
  async caReady(): Promise<boolean> {
    return (await this.caSource()).kind !== "missing";
  }

  /** `noCa` when the box `name`'s container has the proxy's CA, null when it has none; else why that is not known. */
  private async keepsCa(name: string, left: Deadline): Promise<BoxOutcome | null> {
    const printed = await this.inspected(podmanMountsArgv(name), left);
    if (typeof printed !== "string") return printed;
    const has = mountsCa(printed);
    if (has === null) return mountsNotRead;
    return has ? noCa : null;
  }

  /**
   * The mounts of `source` (`caSource`), read-only on the path the launches name. The box never mounts the file itself
   * but a copy that holds only its certificates (`readCertificates`): in box mode the host user's (the profile's
   * `caCopyFolder`), which a helper container writes now, else one in the data folder, where the CA the plugin fetched lies
   * as such already. Ends with the mounts, or with why the copy could not be written. Never throws.
   */
  private async ca(source: CaSource, left: Deadline): Promise<ReadOnlyMount[] | BoxOutcome> {
    const { data } = this.options;
    if (source.kind !== "file") return [];
    const { file, fetched, pem, copyFolder } = source;
    if (copyFolder !== null) {
      const copy = await this.step("caCopy", podmanCaCopyArgv(copyFolder, pem), left);
      if (copy !== null) return copy;
      return [{ source: join(copyFolder, CA_COPY_FILE), target: file }];
    }
    // The plugin wrote it as a certificate itself, and a renewed one reaches the box with its next start.
    if (fetched) return [{ source: file, target: file }];
    const copy = join(data.dir, BOX_CA_FILE);
    try {
      await data.write(copy, pem, 0o644);
    } catch (error) {
      const reason = logLine`the copy of the proxy's CA: ${outside(errorCode(error))}`;
      return { kind: "failed", failure: "cannotStart", reason };
    }
    return [{ source: copy, target: file }];
  }

  /**
   * In box mode, the folder of the copies (the profile's `caCopyFolder`) when it may hold them: with the links above it
   * resolved, neither Paseo's home nor a folder a box writes (a data root, the box homes), nor in one; else null.
   */
  private async copyFolder(): Promise<string | null> {
    const { profile } = this.options;
    const folder = profile.kind === "boxMode" ? profile.caCopyFolder : null;
    if (folder === null) return null;
    const copyFolder = join(await real(dirname(folder)), basename(folder));
    const writable = await Promise.all([boxHomesOf(profile) ?? "/", ...dataRootsOf(profile)].map(real));
    const closed = [await real(this.paseoHome()), ...writable];
    return closed.some((c) => c === copyFolder || inside(copyFolder, c)) ? null : folder;
  }

  /** Once the box runs on its rules' copy `keep`, the box's other copies go (`ProjectRules.prune`); a failure is logged. */
  private async pruneRules(name: string, keep: string | null, left: Deadline): Promise<void> {
    if (!this.boxMode) return;
    const problem = await this.projectRules.prune(name, keep, left, await this.copyFolder());
    if (problem !== null) this.options.log(logLine`box: old copies of the rules per box stay: ${problem}`);
  }

  /**
   * The host's agent rules the daemon names (`server/own-files.ts`), each read-only where its agent reads its admin's
   * rules: outside box mode the file itself, in box mode its copy, which a helper container writes now beside the CA's
   * (`copyFolder`). A rules file named that cannot be used ends the job as `ownRules`, so no box starts without the
   * rules; the log names the variable, the path and why. Then the box's own rules (`server/project-rules.ts`), which
   * also say whether it gets its preview. Never throws.
   */
  private async rules(
    name: string,
    left: Deadline,
  ): Promise<{ mounts: ReadOnlyMount[]; preview: boolean; copy: string | null } | BoxOutcome> {
    const { log } = this.options;
    const mounts: ReadOnlyMount[] = [];
    for (const file of ["claudeSettings", "codexRequirements"] as const) {
      const { target } = OWN_FILES[file];
      const { variable } = this.options.profile.settings.ownFiles[file];
      const read = await this.own.read(file, left);
      if (read === null) continue;
      if (!read.ok) {
        log(logLine`box: ${outside(variable)} ${outside(read.path)} ${read.detail}`);
        return read.run !== null
          ? failedRun(read.run)
          : { kind: "failed", failure: "ownRules", reason: logLine`${outside(variable)} is not usable` };
      }
      if (!this.boxMode) {
        mounts.push({ source: read.path, target });
        continue;
      }
      const folder = await this.copyFolder();
      if (folder === null) {
        log(logLine`box: no folder for the copy of ${outside(variable)} beside the Podman socket`);
        return {
          kind: "failed",
          failure: "ownRules",
          reason: logLine`${outside(variable)} has no folder for its copy`,
        };
      }
      const copy = await this.step("rulesCopy", podmanCopyArgv(folder, RULES_COPY_FILES[file], read.text), left);
      if (copy !== null) return copy;
      mounts.push({ source: join(folder, RULES_COPY_FILES[file]), target });
    }
    // The box's own rules after those for every box, which stay (`server/project-rules.ts`).
    const own = await this.projectRules.read(name, left, this.boxMode ? await this.copyFolder() : null);
    if (!own.ok) {
      const { variable } = this.options.profile.settings.projectRules;
      log(logLine`box: ${outside(variable)} ${outside(own.path)} ${own.detail}`);
      return own.run !== null
        ? failedRun(own.run)
        : { kind: "failed", failure: "ownRules", reason: logLine`${outside(variable)} is not usable` };
    }
    return { mounts: [...mounts, ...own.mounts], preview: own.preview, copy: own.copy };
  }
}

/** Whether `path` (a link followed) is a regular file. Never throws. */
function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (st) => st.isFile(),
    () => false,
  );
}

/** Whether `path` is a folder, itself and not through a link; what stands above it was checked before. Never throws. */
async function isFolder(path: string): Promise<boolean> {
  return lstat(path).then(
    (st) => st.isDirectory(),
    () => false,
  );
}

/** Whether `path`, or the nearest folder above it that is there, is reached without links. Never throws. */
async function linkFree(path: string): Promise<boolean> {
  for (let at = path; ; at = dirname(at)) {
    try {
      return (await realpath(at)) === at;
    } catch (error) {
      if (errorCode(error) !== "ENOENT" || at === "/") return false;
    }
  }
}

/** Whether two project folders, either null for none, are the same: both none, or the same with links resolved. */
async function sameFolder(a: string | null, b: string | null): Promise<boolean> {
  if (a === null || b === null) return a === b;
  return (await real(a)) === (await real(b));
}

/** `folder` with its links resolved; as written, normalized, when it is not there. */
function real(folder: string): Promise<string> {
  return realpath(folder).catch(() => resolve(folder));
}

/** Why a folder of one box is refused when it is, holds or lies in a folder of another box (`meets`). */
const OTHER_BOX = "holds or lies in another box's folder";

/**
 * Whether `folder` is one of `others`, or lies in or above one: two boxes never mount writable folders one inside the
 * other, so neither box writes into what the other runs (its `.git/config`, its hooks).
 */
function meets(folder: string, others: readonly string[]): boolean {
  return others.some((other) => other === folder || inside(folder, other) || inside(other, folder));
}

/** Whether `folder` lies inside `outer`. */
export function inside(folder: string, outer: string): boolean {
  return folder.startsWith(`${outer}/`);
}

/** Whether the home `home` holds nothing but what a cut left of its Git identity; not when it cannot be read. */
async function holdsNothing(home: string): Promise<boolean> {
  return readdir(home).then(
    (names) => names.every((name) => name === NEW_IDENTITY),
    () => false,
  );
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? "error";
}
