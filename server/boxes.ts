import type { ChosenGit } from "../shared/git-identity";
import { NO_BOX, type BoxActionAnswer } from "../shared/box-actions";
import type { FileLimitMb } from "../shared/box-files";
import type { IdleChoice } from "../shared/box-idle";
import { DEFAULT_BOX_MEMORY, memoryOf, type BoxMemoryView, type MemoryChoice } from "../shared/box-memory";
import type { BoxUpdateAnswer, BoxUpdateInput } from "../shared/box-updates";
import type { BoxPorts } from "../shared/box-ports";
import type { BoxProgramsAnswer } from "../shared/box-programs";
import type { Resources } from "../shared/resources";
import type { BoxesResult } from "../shared/rpc";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { boxNameOf } from "../shared/boxes";
import { BOX_JOB_KEPT_MS, BoxActions } from "./box-actions";
import { BoxCommand } from "./box-command";
import { BoxFiles } from "./box-files";
import type { BoxLanguage } from "../shared/box-languages";
import { BoxImage } from "./box-image";
import {
  CREATE_IMAGE_FAILED,
  CREATE_NOT_ALLOWED,
  creationMark,
  markMissing,
  networkLost,
  sessionHolds,
} from "./box-lock";
import { BoxIdle } from "./box-idle";
import { BoxMemoryLimits, type BoxMemoryNow } from "./box-memory";
import { ListeningPorts } from "./box-ports";
import { BoxPrograms } from "./box-programs";
import { BoxResources } from "./box-resources";
import { BoxSnapshots, type SnapshotSettings } from "./snapshots";
import { BoxSource, type BoxList } from "./box-source";
import { BoxUpdates } from "./box-updates";
import { BoxWeekly } from "./box-weekly";
import type { SignedIn } from "./box-sign-in";
import { boxesFolder, boxStateFolder, BuiltInBoxes, inside, OWNERS_MS, type ProjectFolder } from "./built-in-boxes";
import type { CaFileNow } from "./ca-file";
import type { DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import type { HostProfile } from "./host-profile";
import type { Registrar } from "./lifetime";
import { worktreesInProject } from "./lock-reader.mjs";
import { failure, logLine, outside, type LogText } from "./log-text";
import { NewestTools } from "./newest-tools";
import { OwnFiles } from "./own-files";
import { PODMAN, podmanOnPath, podmanOpenChatsArgv } from "./podman-boxes";
import { podmanScope } from "./podman-scope";
import { checkProgram } from "./program-check";
import { wallMs } from "./time";

/*
 * The built-in boxes behind one interface: what callers do with them. Read the Boxes tab's answer, start an action,
 * build the image, read and change the files in a box, and prepare a start in a box (which creates a missing box).
 * Inside: the one Podman runner (`server/box-command.ts`) that takes only Podman's own argvs
 * (`server/podman-boxes.ts`), and the internal seams of the list (`server/box-source.ts`), the jobs
 * (`server/box-actions.ts`), a box's files (`server/box-files.ts`), the steps of a box (`server/built-in-boxes.ts`),
 * its lock (`server/box-lock.ts`), the image (`server/box-image.ts`) and the host's own files (`server/own-files.ts`).
 * Every file outside these imports only this one (`test/boxes-interface.tree.test.ts`); the code that runs the host's
 * own programs (`server/setup-facts.ts`, `server/box-mode-setup.ts`) gets the runner as `Boxes.command`.
 */

export { BOX_COMMAND_ENV, boxCommandEnv, type BoxCommand, type RunLimits, type WrappedRunner } from "./box-command";
export { BUILT_IN_NEW_TIMEOUT_MS } from "./box-actions";
export {
  CREATE_IMAGE_FAILED,
  CREATE_NOT_ALLOWED,
  CREATE_MISSING,
  CREATE_PASTA_TOO_OLD,
  CREATE_PORT_TAKEN,
  CREATING_FILE,
  JOB_FILE,
  NO_NETWORK_FILE,
  SESSIONS_FOLDER,
} from "./box-lock";
export { boxStateFolder, transcriptsInBox, type ProjectFolder } from "./built-in-boxes";
export type { BoxImage } from "./box-image";
export type { SnapshotSettings } from "./snapshots";
export {
  BOX_HOME,
  BOX_USER,
  containerName,
  mountable,
  openChatsWords,
  PODMAN,
  PODMAN_LIST_ARGV,
  PORT_NAMED,
  PORT_TAKEN,
  podmanOnPath,
  MORE_PREVIEW_PORTS_LABEL,
  PREVIEW_PORT_LABEL,
} from "./podman-boxes";

export interface BoxesOptions {
  data: DataFolder;
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile: box mode, also one the plugin refuses, and what Podman gets there. */
  profile: HostProfile;
  /** The runs' deadlines; its stop kills the runs under way and keeps new ones from starting. */
  lifetime: Registrar;
  /** The CA file whose certificates a new box gets: the one launches get now, null for none. */
  caFile: () => Promise<CaFileNow>;
  /** Whether the project's starts get services of Agent Vault, by the settings now; none does when not given. */
  getsServices?: ((projectId: string) => boolean) | undefined;
  /** How many preview addresses a box made now gets (`shared/box-settings.ts`); 1 when not given. Never rejects. */
  previews?: (() => Promise<number>) | undefined;
  /** The Git name and e-mail chosen for the boxes, as saved now; null while that can't be read. Never rejects. */
  git?: (() => Promise<ChosenGit | null>) | undefined;
  /** How much memory the boxes may use, as saved now; null, or left out, while that can't be read. Never rejects. */
  memory?: (() => Promise<MemoryChoice | null>) | undefined;
  /** When an idle box is stopped, as saved now; null, or left out, while that can't be read. Never rejects. */
  idle?: (() => Promise<IdleChoice | null>) | undefined;
  /** The largest file the Files screen takes, in MB, as saved now; null, or left out, while that can't be read. Never rejects. */
  fileLimit?: (() => Promise<FileLimitMb | null>) | undefined;
  /** The host's memory in bytes, for tests; read by default. */
  hostMemory?: (() => number) | undefined;
  /** Where the kernel shows the control groups (`server/box-cgroup.ts`), for tests; its own folder by default. */
  cgroups?: string | undefined;
  /** The languages chosen for the boxes, as saved now; null while that can't be read; none when left out. Never rejects. */
  languages?: (() => Promise<readonly BoxLanguage[] | null>) | undefined;
  /** Whether the boxes are updated every week, as saved now; null, or left out, while that can't be read. */
  weekly?: (() => Promise<boolean | null>) | undefined;
  /** Whether snapshots are taken by themselves and what they may take, as saved now; null while that can't be read. */
  snapshots?: (() => Promise<SnapshotSettings | null>) | undefined;
  /** Ends the app's background fetch in a box, right before *Set Up Again* swaps it (`AppGit.endBackground`). */
  endBackground?: ((name: string) => Promise<void>) | undefined;
  /** Asks npm for the newest tools (B42); without, npm is never asked. */
  npm?: typeof fetch;
  log: (line: LogText) => void;
  now?: () => number;
  /** The user id a folder belongs to (`BuiltInBoxesOptions.ownerOf`), for tests. */
  ownerOf?: ((folder: string) => Promise<number>) | undefined;
  /** `/proc/self/cgroup`'s text, for the scope of a box's network (`podmanScope`); read by default. */
  cgroup?: (() => Promise<string>) | undefined;
}

/**
 * A start the boxes let go on, with the Podman the program check took, what its `podman start` runs through
 * (`podmanScope`) and whether its working folder lies in the
 * project's worktrees folder; or why not (`why` is the log's reason).
 */
export type StartPrepared =
  | { ok: true; podman: string; startThrough: readonly string[]; inWorktree: boolean }
  | { ok: false; refusal: StartRefusal; why: LogText };

/**
 * Why a start in a box cannot go on: the program check refused Podman (`programRefused`), the scope its network needs
 * can't be had (`systemdRun`, `podmanScope`), the user was not asked yet for the image build its box needs
 * (`buildNotAllowed`, B38), or as the own starter says.
 */
export type StartRefusal =
  | "outside"
  | "programRefused"
  | "systemdRun"
  | "otherBox"
  | "homeLeft"
  | "recordUnread"
  | "sharedHistory"
  | "worktreesInProject"
  | "busy"
  | "notCreated"
  | "imageFailed"
  | "buildNotAllowed";

/**
 * How long the opening of a chat's transcript may take (`Boxes.openChats`), the start of a stopped box included: after
 * that its hook has gone on without it.
 */
export const OPEN_CHATS_MS = 10_000;

/** What a start for a git command of the app is called (`Launches.appGit`): it is no agent's work. */
export const APP_GIT = "app git";

/** One start in a box, as `Boxes.prepareStart` checks it. */
export interface StartInBox {
  /** The box the start goes into. */
  box: string;
  /** The start's project folder, or null for a start without one (the neutral box). */
  folder: string | null;
  /** The Paseo project id, or null. */
  projectId: string | null;
  /** The start's working folder as it came, for the log. */
  cwd: string;
  /** The start's working folder, resolved against `folder`. */
  workdir: string;
  /** Paseo's projects, for a creation. */
  projects: () => Promise<readonly ProjectFolder[]>;
  /**
   * The start prepared for the neutral start file, not one that comes now: it is never refused for a failed image
   * build (`neutralHeld`), as its starter says that when it runs.
   */
  forFile: boolean;
}

/** A folder the box of a project mounts, as the box names it (`folder`), and where it lies, links resolved (`at`). */
export interface MountedFolder {
  project: ProjectFolder;
  box: string;
  folder: string;
  at: string;
}

/**
 * The project whose box mounts the folder `real` (links resolved), and that folder as its box names it; the deepest one of
 * `mounted` (`Boxes.mounted`), null for none. Only the folder's own place counts, never what its `.git` says. Pure.
 */
export function projectAt(
  real: string,
  mounted: readonly MountedFolder[],
): { project: ProjectFolder; box: string; cwd: string } | null {
  let found: MountedFolder | null = null;
  for (const one of mounted) {
    if (real !== one.at && !inside(real, one.at)) continue;
    if (found === null || one.at.length > found.at.length) found = one;
  }
  return found && { project: found.project, box: found.box, cwd: join(found.folder, real.slice(found.at.length)) };
}

/** Without Paseo's projects nobody knows whose their files are. */
const notListed = () => Promise.reject(new Error("no project list"));

/** The last list the Boxes tab got, with the jobs ended before it (`BoxActions.ends`) and the memory read with it. */
interface KeptList {
  list: BoxList;
  ends: number;
  memory: BoxMemoryView | null;
}

/** The built-in boxes: one object, made once by the plugin. */
export class Boxes {
  /** The one runner of Podman; only the setup's host programs get it from here. */
  readonly command: BoxCommand;
  /** The box image's line and build; the setup checklist reads it. */
  readonly image: BoxImage;
  /** The files in a box, for the Files screen (B43). */
  readonly files: BoxFiles;
  /** The boxes' snapshots (B46). */
  readonly snapshots: BoxSnapshots;
  private readonly tools: NewestTools | undefined;
  private readonly source: BoxSource;
  private readonly builtIn: BuiltInBoxes;
  private readonly actions: BoxActions;
  private readonly updates: BoxUpdates;
  private readonly weekly: BoxWeekly;
  private readonly resources: BoxResources;
  private readonly ports: ListeningPorts;
  private readonly programs: BoxPrograms;
  private readonly memory: BoxMemoryLimits;
  private readonly idle: BoxIdle;
  private swaps: Promise<void> = Promise.resolve();
  /** The list the last answer gave; null when that had none. */
  private kept: KeptList | null = null;

  constructor(private readonly options: BoxesOptions) {
    const { data, daemonEnv, profile, lifetime, caFile, previews, git, log, now } = options;
    const timing = now === undefined ? {} : { now };
    this.command = new BoxCommand({ daemonEnv, profile, lifetime, cgroup: options.cgroup });
    const command = this.command;
    // The host's own Containerfile and agent rules, from the daemon's environment only (server/own-files.ts).
    const own = new OwnFiles({ command, daemonEnv, profile, dataDir: data.dir, ...timing });
    this.tools = options.npm && new NewestTools({ fetch: options.npm, data, lifetime, log, ...timing });
    const { languages } = options;
    this.image = new BoxImage({ command, data, log, own, languages, tools: this.tools, ...timing });
    this.tools?.begin(() => this.image.comparable());
    // A box is up to date when it runs from the image boxes start from now, with chosen languages or an own Containerfile
    // the last one built for them, unless npm has newer tools than at its build.
    this.source = new BoxSource({
      command,
      currentImage: (failed) => this.image.currentId(failed),
      holdsPodman: () => this.image.holdsPodman(),
      caPath: () => this.builtIn.caPath(),
      log,
      ...timing,
    });
    const choice = options.memory ?? (async () => null);
    this.memory = new BoxMemoryLimits({
      command,
      source: this.source,
      choice,
      data,
      podman: () => podmanOnPath(daemonEnv.PATH).catch(() => false),
      lifetime,
      log,
      hostMemory: options.hostMemory,
      cgroups: options.cgroups,
    });
    const { ranOut } = this.memory;
    this.resources = new BoxResources({ command, source: this.source, log, cgroups: options.cgroups, ranOut });
    this.ports = new ListeningPorts({ command, log });
    this.programs = new BoxPrograms({ command, stateFolder: (name) => boxStateFolder(data, name), log, ...timing });
    // Set Up Again builds the image through the image line's build.
    this.builtIn = new BuiltInBoxes({
      command,
      data,
      image: this.image,
      daemonEnv,
      profile,
      caFile,
      previews,
      git,
      memory: async (name) => {
        const chosen = await choice();
        return chosen === null ? DEFAULT_BOX_MEMORY : memoryOf(chosen, name);
      },
      endBackground: options.endBackground,
      dropSnapshots: (name, drop) => this.snapshots.drop(name, drop),
      ownerOf: options.ownerOf,
      log,
      own,
    });
    this.files = new BoxFiles({
      command,
      record: (name) => this.builtIn.record(name),
      used: (name) => this.idle.used(name),
      limitMb: options.fileLimit ?? (async () => null),
      log,
    });
    this.snapshots = new BoxSnapshots({
      command,
      folders: (name) => this.builtIn.snapshotFolders(name),
      inUse: () => this.inUse(),
      settings: options.snapshots ?? (async () => null),
      lifetime,
      log,
      ...timing,
    });
    this.actions = new BoxActions({
      command,
      source: this.source,
      builtIn: this.builtIn,
      stateFolder: (name) => boxStateFolder(data, name),
      log,
      ended: (job, outcome, idle) => {
        this.updates.ended(job, outcome);
        this.resources.changed();
        this.memory.ended(job.name);
        this.idle.ended(job.name, outcome.kind, idle);
      },
      ...timing,
    });
    this.updates = new BoxUpdates({
      actions: this.actions,
      image: this.image,
      source: this.source,
      builtIn: this.builtIn,
      stateFolder: (name) => boxStateFolder(data, name),
      data,
      lifetime,
      log,
      ...timing,
    });
    this.weekly = new BoxWeekly({
      updates: this.updates,
      consent: this.image.consent,
      setting: options.weekly ?? (async () => null),
      lifetime,
      ...timing,
    });
    this.idle = new BoxIdle({
      source: this.source,
      actions: this.actions,
      boxes: boxesFolder(data),
      stateFolder: (name) => boxStateFolder(data, name),
      choice: options.idle ?? (async () => null),
      lifetime,
      log,
      ...timing,
    });
  }

  /**
   * The Boxes tab's answer. Never an error: without a box list the answer says it is not available, and the log says
   * why; but while the plugin's own work on its image holds Podman it is the last list, for this answer alone (B319).
   * The jobs stand as the list saw them, so an action that ended shows only with a list it left. `projects` lists
   * Paseo's projects, for whose their files are (B52).
   */
  async answer(projects: () => Promise<readonly ProjectFolder[]> = notListed): Promise<BoxesResult> {
    const { ends } = this.actions;
    const [read, builtIn, image, projectOwners] = await Promise.all([
      // Kept as each read ends, so never one from before a newer one.
      this.source.read().then((list) => this.keep({ list, ends, memory: null })),
      podmanOnPath(this.options.daemonEnv.PATH).catch(() => false),
      this.image.read(),
      this.builtIn.projectOwners(projects),
    ]);
    const { list } = read;
    // In built-in mode the Stage 1 line shows only with the box list, which runs the same Podman check as each start:
    // with a Podman the check refuses nothing starts, and the tab says there is no box overview instead.
    const starter = builtIn && list.available;
    // In box mode, the built-in boxes that mount Paseo's attachment folders as they no longer are.
    const attachmentsOld = starter ? await this.builtIn.attachmentsOld(list.boxes.map((b) => b.name)) : [];
    const caMissing = starter ? await this.caMissing(list.caMissing, projects) : [];
    const homesWithoutRecord = await this.builtIn.homesWithoutRecord();
    // A box the own starter found without a network (server/box-lock.ts), while it runs.
    const boxes = await Promise.all(
      list.boxes.map(async (box) =>
        box.state === "running" && (await networkLost(boxStateFolder(this.options.data, box.name)))
          ? { ...box, noNetwork: true as const }
          : box,
      ),
    );
    const weekly = await this.weekly.answer();
    const running = list.boxes.filter((box) => box.state === "running").map((box) => box.name);
    // With a list from before, Podman would not say it in time either.
    const memory = (list.imageWork && read.memory) || (await this.memory.answer(running));
    if (this.kept?.list === list) this.kept.memory = memory;
    // With the jobs in one step, so a box is never shown as waiting beside its running update.
    const updates = await this.updates.answer(list.boxes.map((box) => box.name));
    const jobs = this.actions.list(read.ends);
    const idleStopped = this.idle.answer(list.boxes, list.checkedAt);
    return {
      ...list,
      boxes,
      jobs,
      starter,
      image,
      attachmentsOld,
      caMissing,
      homesWithoutRecord,
      updates,
      weekly,
      memory,
      idleStopped,
      projectOwners,
    };
  }

  /**
   * What the answer goes by after `read`: that read itself, or the last list while only the plugin's own work on its image
   * kept Podman from giving one. No longer than the ended jobs are told that say what became of its boxes since.
   */
  private keep(read: KeptList): KeptList {
    const { kept } = this;
    if (read.list.imageWork && kept !== null) {
      const age = (this.options.now ?? wallMs)() - Date.parse(kept.list.checkedAt);
      if (age >= 0 && age <= BOX_JOB_KEPT_MS) return { ...kept, list: { ...kept.list, imageWork: true } };
    }
    this.kept = read.list.available ? read : null;
    return read;
  }

  /** Of the boxes `names`, which lack the proxy's CA, those whose project gets services: no call of theirs gets through. */
  private async caMissing(
    names: readonly string[],
    projects: () => Promise<readonly ProjectFolder[]>,
  ): Promise<string[]> {
    const { getsServices } = this.options;
    if (names.length === 0 || getsServices === undefined) return [];
    const left = this.command.deadline(OWNERS_MS);
    // Not told in time, as when it can't be read: the box list waits for nobody.
    const listed = await left
      .run(left.ms, projects)
      .catch(() => [])
      .finally(() => left.release());
    const uses = new Set(listed.filter(({ id }) => getsServices(id)).map(({ rootPath }) => boxNameOf(rootPath)));
    return names.filter((name) => uses.has(name));
  }

  /** What the host and each running box use now, for the *Resources* screen. Never throws. */
  resourcesNow(): Promise<Resources> {
    return this.resources.answer();
  }

  /** What the box `name` may use and uses of its memory now, or why that is not known. Changes nothing. Never throws. */
  memoryNow(name: string): Promise<BoxMemoryNow> {
    return this.memory.now(name);
  }

  /**
   * Whether Claude Code and Codex are signed in in the box of the project folder `rootPath` (B294); null without a box
   * of this project, unknown for a box whose record can't be read. Never throws.
   */
  async signedIn(rootPath: string): Promise<SignedIn | null> {
    const name = boxNameOf(rootPath);
    const own = name === null ? null : await this.builtIn.ofProject(name, rootPath);
    if (own === null) return null;
    if ("notThis" in own)
      return own.notThis === "keptWithoutRecord" ? { home: null, claude: "unknown", codex: "unknown" } : null;
    return own.record === null ? null : this.builtIn.signedIn(own);
  }

  /** What listens in the box `name` now, for its opened row. Never throws. */
  portsOf(name: string): Promise<BoxPorts> {
    return this.ports.answer(name);
  }

  /**
   * What keeps the box `name` from its update, while it waits until nothing runs in it: what runs in any other box is no
   * app's to know. Never throws.
   */
  async programsOf(name: string): Promise<BoxProgramsAnswer> {
    return (await this.updates.waitsForUse(name)) ? this.programs.answer(name) : { holds: null };
  }

  /**
   * Starts the action `input` asks for, or says why not; the input goes to the plan builder as it came. `projects`
   * lists Paseo's projects, for a new box. Answers at once; the job's progress comes with the answer.
   */
  act(input: unknown, projects: () => Promise<readonly ProjectFolder[]>): BoxActionAnswer {
    return this.actions.start(input, projects);
  }

  /** *Update*, *Update All* or the end of waiting, or why not (`BoxUpdates.ask`); what follows comes with the answer. */
  update(input: BoxUpdateInput): Promise<BoxUpdateAnswer> {
    return this.updates.ask(input);
  }

  /** Once new boxes get the plugin's settings: goes on with the updates that wait; again, it does nothing. Never throws. */
  goOnUpdating(): Promise<void> {
    return this.updates.begin();
  }

  /**
   * The boxes' settings were saved: the languages and whether the weekly update is on are read anew, and the running
   * boxes get their memory.
   */
  settingsChanged(): void {
    this.image.choiceChanged();
    this.weekly.changed();
    this.memory.changed();
  }

  /**
   * At the plugin's start: ends each *Set Up Again* the daemon's end cut off while it swapped a box's container
   * (`BuiltInBoxes.settleSwaps`). Never throws.
   */
  settleSwaps(): Promise<void> {
    this.swaps = this.builtIn.settleSwaps();
    return this.swaps;
  }

  /** Resolves once every action, image build and swap being ended (`settleSwaps`) is through (the tests wait on it). */
  async settled(): Promise<void> {
    await this.tools?.settled();
    await this.weekly.settled();
    await this.resources.settled();
    await this.ports.settled();
    await this.programs.settled();
    await this.memory.settled();
    await this.idle.settled();
    await this.updates.settled();
    await Promise.all([this.actions.settled(), this.swaps]);
    await this.snapshots.settled();
    // What the ended actions left to the queue; boxes it updates next are not waited for.
    await this.updates.settled();
    // Last: an ended action has the old images go.
    await this.image.settled();
  }

  /** The build the user confirmed (`BoxImage.build`); answers at once, its progress comes with the answer's image line. */
  buildImage(): BoxActionAnswer {
    return this.image.build();
  }

  /** Whether box `name` is missing: no record, or its creation marked missing (deleted, or a creation that failed). */
  async missing(name: string): Promise<boolean> {
    return (
      !(await this.builtIn.hasRecord(name)) ||
      (await creationMark(boxStateFolder(this.options.data, name))) === "missing"
    );
  }

  /** The boxes that run and that a session holds now; null without a list, which is not none. Never throws. */
  private async inUse(): Promise<string[] | null> {
    const { available, boxes } = await this.source.read();
    if (!available) return null;
    const running = boxes.filter((box) => box.state === "running").map((box) => box.name);
    const held = await Promise.all(running.map((name) => sessionHolds(boxStateFolder(this.options.data, name))));
    return running.filter((_, i) => held[i]?.kind === "inUse");
  }

  /** Runs `work`, a fetch Paseo makes by itself in the box `name`: it does not keep an idle box from its stop. */
  fetch<T>(name: string, work: () => Promise<T>): Promise<T> {
    return this.idle.fetch(name, work);
  }

  /** A command the user has the app run in the box `name` begins: its time as an idle one begins anew. */
  used(name: string): void {
    this.idle.used(name);
  }

  /**
   * Whether box `name` runs now, by the box list, and no job stops it: a start would only wait for that and then start it
   * again. False also when there is no list.
   */
  async running(name: string): Promise<boolean> {
    const list = await this.source.read();
    if (this.actions.stops(name)) return false;
    return list.available && list.boxes.some((box) => box.name === name && box.state === "running");
  }

  /**
   * The folders the boxes of `projects` mount: each project's own, and the worktrees folder its box's record names. Reads
   * every record; without those that are not there. Never throws.
   */
  async mounted(projects: readonly ProjectFolder[]): Promise<MountedFolder[]> {
    const mounted: MountedFolder[] = [];
    for (const project of projects) {
      const { rootPath } = project;
      const box = boxNameOf(rootPath);
      if (box === null) continue;
      const own = await this.builtIn.ofProject(box, rootPath);
      const worktrees = "notThis" in own ? null : (own.record?.worktrees ?? null);
      for (const folder of [rootPath, worktrees]) {
        const at = folder === null ? null : await realpath(folder).catch(() => null);
        if (folder !== null && at !== null) mounted.push({ project, box, folder, at });
      }
    }
    return mounted;
  }

  /**
   * Whether the missing neutral box is not to be created now: the image is not there, and the user never agreed to its
   * build (B38), or the last build failed (B150). Before the agreement only the build dialog builds; after a failed build
   * its button, a project's box or a new start of the plugin does, never a start without a project or an upkeep tick. Its creation mark then says so for the starters of the neutral start file.
   */
  async neutralHeld(): Promise<boolean> {
    const image = await this.image.read();
    const asks = image?.present === false && image.askFirst;
    const failed = this.image.failedBuild() !== null && image?.present !== true;
    // An image that is there may not be ready for boxes: each try takes minutes in which Podman answers nothing. Only the
    // one boxes start from now counts, not one of an own Containerfile that has been changed back since.
    const now = await this.image.listImage();
    const missed = now !== null && this.image.missed(now) !== null;
    if (!asks && !failed && !missed) return false;
    const state = boxStateFolder(this.options.data, NO_BOX);
    if ((await creationMark(state)) !== "running")
      await markMissing(state, asks ? CREATE_NOT_ALLOWED : CREATE_IMAGE_FAILED);
    return true;
  }

  /** Whether the last copy of the box `name`'s home from outside box mode failed (`BuiltInBoxes.takeOverFailed`). */
  takeOverFailed(name: string): boolean {
    return this.builtIn.takeOverFailed(name);
  }

  /**
   * Everything of a start in a box the boxes check, in this order: the box is this project's (`BuiltInBoxes.ofProject`,
   * the comparison *Create Box* makes too), it mounts no worktrees folder in its project folder (`worktreesInProject`),
   * a working folder outside the project folder lies in the worktrees folder the
   * box mounts (its record's; while the box is being created, the one its creation mounts) and has a chat history name
   * no other box's project has (`BuiltInBoxes.historyFreeFor`), Podman passes the program
   * check, a missing box whose missing image the user never agreed to have built refuses (B38), any other missing one gets the creation job of *Create
   * Box* (joined when under way; resolves once its mark is written; the neutral box none while `neutralHeld`), history links into the box's old home are renewed (`BuiltInBoxes.mendHistoryLinks`), a worktree's transcripts are linked, and
   * Paseo's attachment folders are closed again (`BuiltInBoxes.checkAttachments`). `hook` names the start in the log.
   */
  async prepareStart(hook: string, start: StartInBox): Promise<StartPrepared> {
    const { data, daemonEnv, log } = this.options;
    const { box, folder, workdir } = start;
    const own = await this.builtIn.ofProject(box, folder);
    if ("notThis" in own)
      return {
        ok: false,
        refusal:
          own.notThis === "otherProject"
            ? "otherBox"
            : (await this.builtIn.recordGone(box))
              ? "homeLeft"
              : "recordUnread",
        why: logLine`the box ${outside(box)}: ${outside(own.why)}`,
      };
    const { record } = own;
    const mark = await creationMark(boxStateFolder(data, box));
    const missing = record === null || mark === "missing";
    // Also for a box that runs now and may stop meanwhile; one that is missing or being made gets no such mount. The
    // starter looks again right before `podman start`.
    if (mark === "none" && worktreesInProject(record))
      return {
        ok: false,
        refusal: "worktreesInProject",
        why: logLine`the box ${outside(box)} mounts a worktrees folder in its project folder`,
      };
    const inWorktree = folder !== null && workdir !== folder && !inside(workdir, folder);
    if (inWorktree) {
      // A worktree of the project: only in the one folder the box mounts, never another one or above it.
      const worktrees = missing ? await this.builtIn.worktreesFolder(box, folder) : record.worktrees;
      if (worktrees === null || (workdir !== worktrees && !inside(workdir, worktrees)))
        return {
          ok: false,
          refusal: "outside",
          why: logLine`${outside(start.cwd)} lies outside ${outside(folder)} and its worktrees folder`,
        };
      // Claude's name for the worktree another box's project has, or its link into another box's home (B29).
      if (!(await this.builtIn.historyFreeFor(own, workdir)))
        return {
          ok: false,
          refusal: "sharedHistory",
          why: logLine`another box's project has the chat history name of ${outside(start.cwd)}`,
        };
    }
    const pathValue = daemonEnv.PATH;
    const podman = await checkProgram({
      program: PODMAN,
      uid: process.getuid?.(),
      ...(pathValue === undefined ? {} : { pathValue }),
    });
    if (!podman.ok)
      return {
        ok: false,
        refusal: "programRefused",
        why:
          podman.kind === "refused"
            ? logLine`${outside(podman.path)} ${outside(podman.reason)}`
            : logLine`podman cannot start (${outside(podman.code)})`,
      };
    const scope = await podmanScope(this.options);
    if (!scope.ok) return { ok: false, refusal: "systemdRun", why: scope.reason };
    // No creation job where it could only end without an image; the neutral start file's starter says it by its mark.
    const image = missing && !start.forFile && mark !== "running" ? await this.image.read() : null;
    if (image?.present === false && image.askFirst)
      return {
        ok: false,
        refusal: "buildNotAllowed",
        why: logLine`the box ${outside(box)} is not created: the image build is not allowed yet`,
      };
    const held = missing && box === NO_BOX && mark !== "running" && (await this.neutralHeld());
    if (held && !start.forFile)
      return {
        ok: false,
        refusal: "imageFailed",
        why: logLine`the box ${outside(box)} is not created: the last image build failed`,
      };
    if (missing && !held) {
      const made = await this.actions.ensure(box, start.projectId, start.projects);
      if (!made.ok)
        return {
          ok: false,
          refusal: made.reason === "busy" ? "busy" : made.reason === "otherProject" ? "otherBox" : "notCreated",
          why: logLine`the box ${outside(box)} could not be created: ${outside(made.reason)}`,
        };
      log(logLine`${outside(hook)}: the box ${outside(box)} is being created, the start waits for it`);
    }
    if (folder !== null) await this.builtIn.mendHistoryLinks(box);
    // Claude keeps a worktree's transcripts under its working folder's name: Paseo finds them through this link.
    if (inWorktree) await this.builtIn.linkHistory(own, workdir);
    // Paseo's attachment folders: a box being created closes them itself.
    if (!missing && mark !== "running") await this.builtIn.checkAttachments(box, hook);
    // The start may start the box, which has its limit of before then.
    this.memory.soon();
    // An agent goes to work: a snapshot of how it finds the box, when they are taken by themselves. The start never waits.
    if (folder !== null && !start.forFile && hook !== APP_GIT) this.snapshots.begun(box);
    return { ok: true, podman: podman.path, startThrough: scope.through, inWorktree };
  }

  /**
   * Opens the folder `transcripts` in the box `box` for the daemon user's reading (`podmanOpenChatsArgv`), for the open of a
   * chat whose transcript Paseo reads next: Claude Code closed it at its last start. With `starts` the chat goes on in the
   * box: one that stands still, which the own starter would start a moment later, is started now, as *Start* does it
   * (`BoxActions.bringUp`). Ends within `OPEN_CHATS_MS` with whether it is open; what kept it from opening is one line in
   * the log, as the start may go on all the same. Never throws.
   */
  async openChats(hook: string, box: string, transcripts: string, starts: boolean): Promise<boolean> {
    const left = this.command.deadline(OPEN_CHATS_MS);
    const late = logLine`timeout after ${outside(OPEN_CHATS_MS)} ms`;
    const why = await left
      .waitOnce(() => this.openedChats(box, transcripts, starts, left), { resolve: late })
      .catch((error: unknown) => failure(error));
    if (why !== null)
      this.options.log(
        logLine`${outside(hook)}: box ${outside(box)}: the chat's transcript could not be opened for Paseo, so the chat may not go on: ${why}`,
      );
    return why === null;
  }

  /** `openChats` within `left`: null once it is done, else why not. */
  private async openedChats(
    box: string,
    transcripts: string,
    starts: boolean,
    left: Deadline,
  ): Promise<LogText | null> {
    for (let started = false; ;) {
      const limits = { timeoutMs: left.limit(left.ms), maxBytes: 1024, whenOver: "cut", stderr: false } as const;
      const ran = await this.command.podman(podmanOpenChatsArgv(box, transcripts), limits);
      if (!ran.ok) return ran.reason;
      if (ran.code === 0) return null;
      const why = logLine`exit code ${outside(ran.code)}`;
      // From 125 on it is Podman's own: it runs nothing in a box that stands still.
      if (ran.code < 125 || !starts || started) return why;
      const up = await this.actions.bringUp(box);
      if (typeof up === "object") return up.why;
      started = up === "started";
    }
  }
}
