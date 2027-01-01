import {
  WORKTREES_IN_PROJECT,
  BOX_STILL_THERE,
  FILES_IN_CHANGE,
  FILES_OF_OTHERS,
  NO_BOX,
  NO_CA,
  NO_CONTAINER,
  BUILD_FAILED,
  BUILD_NOT_ALLOWED,
  LANGUAGES_BUILD_FAILED,
  LANGUAGES_UNREAD,
  OWN_BUILD_FAILED,
  OWN_CONTAINERFILE_INVALID,
  OTHER_PROJECTS_DATA,
  SHARED_HISTORY_NAME,
  LINKED_FILES,
  OWN_RULES_INVALID,
  NO_SYSTEMD_RUN,
  PASTA_TOO_OLD,
  KEPT_WITHOUT_RECORD,
  BOX_NAME_TAKEN,
  PREVIEW_PORT_TAKEN,
  PODMAN_STEP_REFUSED,
  boxActionPlan,
  STOPPED_WITH_PLUGIN,
  type BoxAction,
  type BoxActionAnswer,
  type BoxJob,
  type BoxJobAction,
} from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS } from "../shared/box-image";
import type { BoxCommand, RunFailure } from "./box-command";
import {
  aloneOnBox,
  CREATE_IMAGE_FAILED,
  CREATE_NOT_ALLOWED,
  CREATE_MISSING,
  CREATE_PASTA_TOO_OLD,
  createPortTaken,
  creationMark,
  endCreating,
  markCreating,
  type MissingMark,
} from "./box-lock";
import type { BoxSource } from "./box-source";
import type { BoxOutcome, BuiltInBoxes, ProjectFolder, RenewImage } from "./built-in-boxes";
import { logLine, outside, type LogText } from "./log-text";
import { wallMs } from "./time";

/** How long an action may take; then its process group is killed. After a normal end nothing is killed. */
export const BOX_ACTION_TIMEOUT_MS: Readonly<Record<BoxAction, number>> = {
  new: 15 * 60_000,
  renew: 15 * 60_000,
  stop: 2 * 60_000,
  start: 2 * 60_000,
  restart: 4 * 60_000,
  rm: 2 * 60_000,
  takeBack: 15 * 60_000,
};
/**
 * How long *Set Up Again* may take (B30): the image build's limit, then a set up's. A test's own `timeoutMs.renew`
 * replaces it.
 */
export const BUILT_IN_RENEW_TIMEOUT_MS = IMAGE_BUILD_TIMEOUT_MS + BOX_ACTION_TIMEOUT_MS.renew;
/**
 * The most *Create Box* (and a start's creation) takes (B150): a creation's limit (`BOX_ACTION_TIMEOUT_MS.new`), and
 * when the image is not there yet the build's before it, which has a limit of its own (`BuiltInBoxes.create`).
 */
export const BUILT_IN_NEW_TIMEOUT_MS = IMAGE_BUILD_TIMEOUT_MS + BOX_ACTION_TIMEOUT_MS.new;
/** The most actions under way at once, over all boxes. */
export const BOX_JOB_LIMIT = 4;
/** How long a finished job stays in the boxes answer, unless the box's next job replaces it. */
export const BOX_JOB_KEPT_MS = 10 * 60_000;
/** The most finished jobs kept, whatever names the requests bring; the oldest go first. */
export const BOX_JOBS_KEPT = 50;

export interface BoxActionsOptions {
  /** The one runner of Podman, shared with the list; it holds the stop check. */
  command: BoxCommand;
  /** The box list, by which a creation knows a box that is there. */
  source: Pick<BoxSource, "read">;
  /** Creating, setting up again and deleting a box: the built-in steps. */
  builtIn: BuiltInBoxes;
  /**
   * A built-in box's state folder, where its lock lies (`server/box-lock.ts`): *Stop*, *Restart* and *Delete* take the
   * box alone and end `inUse` while a session holds it, the first two unless they are forced; *Set Up Again* does so itself, once the image is built.
   */
  stateFolder: (name: string) => string;
  log: (text: LogText) => void;
  /**
   * Called in the same step that ends a job, before the box's next one can start: the queue of updates follows from it.
   * `idle` for the stop of a box nothing ran in (`stopIdle`).
   */
  ended?: ((job: BoxJob, outcome: BoxOutcome, idle: boolean) => void) | undefined;
  now?: () => number;
  /** Replace the deadlines of `BOX_ACTION_TIMEOUT_MS`, for tests. */
  timeoutMs?: Partial<Record<BoxAction, number>>;
  /** Replaces `BOX_JOB_LIMIT`, for tests. */
  limit?: number;
  /** Replaces `BOX_JOB_KEPT_MS`, for tests. */
  keptMs?: number;
  /** Replaces `BOX_JOBS_KEPT`, for tests. */
  kept?: number;
}

/**
 * The box actions as jobs. A request is answered at once (Paseo gives up on a plugin call after
 * 30 s, and creating a box takes minutes); the job runs on and shows in the boxes answer. At most
 * one job per box at a time and `BOX_JOB_LIMIT` over all boxes. Of the finished jobs, those that
 * ended within `BOX_JOB_KEPT_MS` are kept, at most `BOX_JOBS_KEPT`: the bound holds wherever a job is
 * added or ends, so no run of requests grows memory or the boxes answer. The request is read only by
 * `boxActionPlan`. A job ends with a typed outcome (`BoxOutcome`); nothing a program printed reaches the log, an answer
 * or a job. One log line per finished job.
 */
export class BoxActions {
  /**
   * The latest job of each box, under way or finished; finished ones in the order they ended. `marked`: for a creation
   * in built-in mode, once its creation mark is written or the box is there without one (null), or why neither. `began`:
   * the job as it began. `nth`: its place among the jobs that ended, null while it is under way.
   */
  private readonly jobs = new Map<
    string,
    {
      job: BoxJob;
      began: BoxJob;
      nth: number | null;
      done: Promise<void>;
      marked: Promise<BoxOutcome | null>;
      project: string | null;
      idle: boolean;
    }
  >();
  private ended = 0;
  private readonly now: () => number;

  constructor(private readonly options: BoxActionsOptions) {
    this.now = options.now ?? wallMs;
  }

  /**
   * Starts the action `input` asks for, or says why not. `projects` lists Paseo's projects, for a new built-in box.
   * Never throws, never waits for the program.
   */
  start(input: unknown, projects: () => Promise<readonly ProjectFolder[]> = noProjects): BoxActionAnswer {
    return this.begin(input, projects, false);
  }

  /**
   * For a start in built-in mode whose box `name` is missing (spec S5, "Own starter", Nachtrag 2026-12-20): the same
   * creation job as *Create Box*, for the Paseo project `projectId`, or for none the neutral box (`NO_BOX`). The job
   * per box is the lock: a creation of the box under way is joined, never a second one started. Resolves once the
   * job's creation mark is written (server/box-lock.ts) or the box is found there, which needs none, so the own
   * starter that comes next waits for the job; `busy`
   * while another job runs on the box, and why else no job could start. Never throws.
   */
  async ensure(
    name: string,
    projectId: string | null,
    projects: () => Promise<readonly ProjectFolder[]>,
  ): Promise<
    | { ok: true }
    | {
        ok: false;
        reason: Exclude<BoxActionAnswer, { ok: true }>["reason"] | "lock" | "otherProject";
      }
  > {
    let entry = this.jobs.get(name);
    if (entry?.job.state === "running" && entry.job.action !== "new") return { ok: false, reason: "busy" };
    // A creation of the same name for another project (or the neutral box) makes a box this start must not enter.
    if (entry?.job.state === "running" && entry.project !== projectId) return { ok: false, reason: "otherProject" };
    if (entry?.job.state !== "running") {
      const answer = this.begin(
        { action: "new", name, ...(projectId === null ? {} : { project: projectId }) },
        projects,
        true,
      );
      if (!answer.ok) return answer;
      entry = this.jobs.get(name);
    }
    const marked = await entry?.marked;
    return marked === null ? { ok: true } : { ok: false, reason: "lock" };
  }

  /**
   * Updates the box `name` for the queue of updates (`server/box-updates.ts`): *Set Up Again*'s steps with the image
   * `from` says, as a job of the box like any other; with `force` it ends what runs in the box. Answers at once; `ended`
   * says how it went. Never throws.
   */
  update(name: string, from: RenewImage, force: boolean = false): BoxActionAnswer {
    if (this.options.command.stopping) return { ok: false, reason: "stopping" };
    const refusal = this.noJob(name);
    if (refusal !== null) return refusal;
    const job = this.newJob("update", name);
    this.enter(
      job,
      this.options.builtIn.renew(name, BUILT_IN_RENEW_TIMEOUT_MS, from, false, force),
      Promise.resolve(null),
      null,
      force ? "force" : null,
    );
    return { ok: true };
  }

  /**
   * *Stop* for the box `name`, in which nothing has run for a while (`server/box-idle.ts`, B48): what programs left over are
   * asked to end first. A session that holds the box by now ends the job `inUse`, which `list` leaves out, as nobody asked
   * for it; one that comes later waits and starts the box again. Answers at once; `ended` says how it went. Never throws.
   */
  stopIdle(name: string): BoxActionAnswer {
    if (this.options.command.stopping) return { ok: false, reason: "stopping" };
    // Several may be due at once: one job stays free for what someone asks for.
    const refusal = this.noJob(name, 1);
    if (refusal !== null) return refusal;
    const timeoutMs = this.options.timeoutMs?.stop ?? BOX_ACTION_TIMEOUT_MS.stop;
    const stop = () => this.options.builtIn.setState("stop", name, timeoutMs, "idle");
    this.enter(
      this.newJob("stop", name),
      aloneOnBox(this.options.stateFolder(name), stop, { starts: "wait" }),
      Promise.resolve(null),
      null,
      "idle",
    );
    return { ok: true };
  }

  /**
   * For the open of a chat in the box `name`, in which Podman runs nothing now (`Boxes.openChats`): `started` once *Start*
   * has run it, `waited` once a job under way has ended that may leave it running, such as another open's *Start* or the
   * swap of an update. Else why it stays as it is: a job stops or deletes it, as the user wants, and nothing is started
   * behind that, or beside any other job. Never throws.
   */
  async bringUp(name: string): Promise<"started" | "waited" | { why: LogText }> {
    const entry = this.jobs.get(name);
    if (entry?.job.state === "running") {
      const { action } = entry.job;
      if ((action === "stop" && !entry.idle) || action === "rm" || action === "takeBack")
        return { why: logLine`the box is being stopped or deleted` };
      await entry.done;
      return "waited";
    }
    const answer = this.start({ action: "start", name });
    if (answer.ok) {
      const own = this.jobs.get(name);
      await own?.done;
      return own?.job.state === "done" ? "started" : { why: logLine`the box did not start` };
    }
    if (answer.reason !== "full") return { why: logLine`the box could not be started: ${outside(answer.reason)}` };
    await Promise.race([...this.jobs.values()].filter(({ job }) => job.state === "running").map(({ done }) => done));
    return "waited";
  }

  /** Whether a job stops the box `name` now. */
  stops(name: string): boolean {
    const job = this.jobs.get(name)?.job;
    return job?.state === "running" && job.action === "stop";
  }

  /** Why no job can start on the box `name` now, or null; `free` is how many more there has to be room for. */
  private noJob(name: string, free = 0): (BoxActionAnswer & { ok: false }) | null {
    if (this.jobs.get(name)?.job.state === "running") return { ok: false, reason: "busy" };
    if (this.running() >= (this.options.limit ?? BOX_JOB_LIMIT) - free) return { ok: false, reason: "full" };
    return null;
  }

  private newJob(action: BoxJobAction, name: string, data = false): BoxJob {
    const startedAt = new Date(this.now()).toISOString();
    return { action, name, data, state: "running", reason: null, startedAt, endedAt: null };
  }

  private begin(input: unknown, projects: () => Promise<readonly ProjectFolder[]>, forStart: boolean): BoxActionAnswer {
    const { command } = this.options;
    if (command.stopping) return { ok: false, reason: "stopping" };
    const plan = boxActionPlan(input);
    if (!plan.ok) return { ok: false, reason: "invalid" };
    const builtIn = this.options.builtIn;
    // The plugin makes a box only for a Paseo project; the neutral one only for a start without a project.
    if (plan.action === "new" && plan.project === null && !(forStart && plan.name === NO_BOX))
      return { ok: false, reason: "noProject" };
    // The neutral box's name is never a project's box.
    if (plan.action === "new" && plan.project !== null && plan.name === NO_BOX) return { ok: false, reason: "invalid" };
    const refusal = this.noJob(plan.name);
    if (refusal !== null) return refusal;
    const job: BoxJob = {
      ...this.newJob(plan.action, plan.name, plan.data),
      ...(plan.home === null ? {} : { asked: true as const }),
      ...(plan.action === "rm" && plan.project !== null ? { back: "box" as const } : {}),
    };
    const timeoutMs =
      this.options.timeoutMs?.[plan.action] ??
      (plan.action === "renew" ? BUILT_IN_RENEW_TIMEOUT_MS : BOX_ACTION_TIMEOUT_MS[plan.action]);
    const { action, name, project } = plan;
    const backMs = this.options.timeoutMs?.takeBack ?? BOX_ACTION_TIMEOUT_MS.takeBack;
    const back = project === null ? null : { project, projects, timeoutMs: backMs };
    const act = (): Promise<BoxOutcome> => {
      switch (action) {
        case "new":
          // From here on the files are not known as the user's any more, by which the app says that it asked.
          return builtIn.create(name, project, projects, timeoutMs, {
            choice: plan.home,
            gives: () => {
              for (const one of [job, this.jobs.get(name)?.began]) if (one !== undefined) one.asked = true;
            },
            // A box people know gets another address only as someone presses for it (B314).
            keepsPort: forStart,
          });
        case "rm":
          return builtIn.remove(name, plan.data, timeoutMs, back);
        case "takeBack":
          // The plan has a project for every `takeBack` (`boxActionInputSchema`).
          return back === null ? Promise.resolve(NO_PROJECT) : builtIn.takeBack(name, back);
        case "renew":
          return builtIn.renew(name, timeoutMs);
        case "stop":
        case "start":
        case "restart":
          return builtIn.setState(action, name, timeoutMs, plan.force ? "force" : null);
      }
    };
    const stateFolder = this.options.stateFolder;
    const alone = takesAlone(plan.action);
    // A creation marks the box as being created first: a start waits for it (server/box-lock.ts).
    const creates = plan.action === "new";
    // Not a box that is there: it stays as it is, without a mark.
    const there = creates ? this.madeAlready(plan.name, plan.project, projects, forStart) : Promise.resolve(null);
    const marked = there.then((end) => {
      if (end !== null) return end.kind === "done" ? null : end;
      return creates ? markCreating(stateFolder(plan.name)) : null;
    });
    const held = alone
      ? aloneOnBox(stateFolder(plan.name), act, {
          // The box is there again in a moment: a start waits for it.
          starts: plan.action === "restart" ? "wait" : "refused",
          sessions: plan.force ? "end" : "keep",
        })
      : creates
        ? marked.then(async (unmarked) => {
            const end = (await there) ?? unmarked;
            if (end !== null) return end;
            const result = await act();
            await endCreating(stateFolder(plan.name), result.kind === "done", missingMark(result));
            return result;
          })
        : act();
    // The lock made the box's folder, where a project whose box is gone has none.
    const run = action !== "takeBack" ? held : held.finally(() => builtIn.tidyState(name));
    this.enter(job, run, marked, plan.action === "new" ? plan.project : null, plan.force ? "force" : null);
    return { ok: true };
  }

  /** Keeps `job`, whose steps are `run`, as its box's latest, and ends it as `run` ends. */
  private enter(
    job: BoxJob,
    run: Promise<BoxOutcome>,
    marked: Promise<BoxOutcome | null>,
    project: string | null,
    how: "force" | "idle" | null = null,
  ): void {
    const { log, ended } = this.options;
    const label = `${job.action} ${job.name}${job.data ? " --data" : ""}${how === null ? "" : ` --${how}`}`;
    const done = run.then((result) => {
      const { state, reason, detail } = jobEnd(result);
      const port = result.kind === "failed" && result.port !== undefined ? { port: result.port } : {};
      const back = "deleted" in result && result.deleted === true ? { back: "files" as const } : {};
      const moved = result.moved === undefined ? {} : { moved: result.moved };
      const taken = result.taken === undefined ? {} : { taken: result.taken };
      Object.assign(job, {
        state,
        reason,
        ...port,
        ...moved,
        ...taken,
        ...back,
        endedAt: new Date(this.now()).toISOString(),
      });
      entry.nth = ++this.ended;
      log(
        // A refused program (B26): the one line names the path and why, in the check's form `<runner>: <path> <reason>`.
        result.kind === "failed" && result.failure === "refused"
          ? logLine`box action: ${result.reason}`
          : detail
            ? logLine`box action: ${outside(label)}: ${outside(state === "inUse" ? "in use" : state)} (${detail})`
            : logLine`box action: ${outside(label)}: ${outside(state === "inUse" ? "in use" : state)}`,
      );
      // Moved to the end, so the finished jobs stay in the order they ended.
      this.jobs.delete(job.name);
      this.jobs.set(job.name, entry);
      this.trim();
      ended?.({ ...job }, result, entry.idle);
    });
    const entry = { job, began: { ...job }, nth: null as number | null, done, marked, project, idle: how === "idle" };
    this.jobs.delete(job.name);
    this.jobs.set(job.name, entry);
    this.trim();
  }

  /**
   * How a creation ends whose box is there, not marked missing (`BuiltInBoxes.alreadyThere`): done for a start of its
   * project (`forStart`), as another start's creation made it meanwhile; null when it is not there.
   */
  private async madeAlready(
    name: string,
    project: string | null,
    projects: () => Promise<readonly ProjectFolder[]>,
    forStart: boolean,
  ): Promise<BoxOutcome | null> {
    if ((await creationMark(this.options.stateFolder(name))) !== "none") return null;
    const end = await this.options.builtIn.alreadyThere(name, project, projects, this.options.source);
    return forStart && end?.failure === "nameTaken" ? { kind: "done", found: true } : end;
  }

  /** How many jobs have ended so far: what `list` takes as the moment a box list was read. */
  get ends(): number {
    return this.ended;
  }

  /**
   * The jobs under way and those that ended within `BOX_JOB_KEPT_MS`, at most `BOX_JOBS_KEPT` of them, as copies;
   * without an update that ended other than done: the queue of updates says that the box waits or why it failed; and without
   * the stop of an idle box a session kept (`stopIdle`).
   * `since`: the jobs ended (`ends`) before the box list was read that they stand beside. One that ended after that is
   * under way as that list sees it, whatever it came to: the list may show its box halfway. By this count and not by the
   * host's clock, which may be set back (B19).
   */
  list(since: number = this.ended): BoxJob[] {
    this.trim();
    return [...this.jobs.values()]
      .map(({ job, began, nth, idle }) => ({ job: nth === null || nth <= since ? job : began, idle }))
      .filter(({ job }) => job.action !== "update" || job.state === "running" || job.state === "done")
      .filter(({ job, idle }) => !(idle && job.state === "inUse"))
      .map(({ job }) => ({ ...job }));
  }

  /** How many jobs are kept, under way and finished. */
  get size(): number {
    return this.jobs.size;
  }

  /** Resolves once no job is under way. */
  async settled(): Promise<void> {
    await Promise.all([...this.jobs.values()].map(({ done }) => done));
  }

  /** Drops the finished jobs older than `BOX_JOB_KEPT_MS`, then the oldest finished past `BOX_JOBS_KEPT`. */
  private trim(): void {
    const keptMs = this.options.keptMs ?? BOX_JOB_KEPT_MS;
    const now = this.now();
    const finished: string[] = [];
    for (const [name, { job }] of this.jobs) {
      if (job.endedAt === null) continue;
      if (now - Date.parse(job.endedAt) > keptMs) this.jobs.delete(name);
      else finished.push(name);
    }
    const over = finished.length - (this.options.kept ?? BOX_JOBS_KEPT);
    for (const name of finished.slice(0, Math.max(0, over))) this.jobs.delete(name);
  }

  private running(): number {
    let n = 0;
    for (const { job } of this.jobs.values()) if (job.state === "running") n++;
    return n;
  }
}

/**
 * The actions that take the box alone from their begin to their end (spec S5): a session in the box makes them end
 * `inUse`, unless they are forced. *Set Up Again* takes it only for its swap (`BuiltInBoxes.renew`).
 */
const takesAlone = (action: BoxAction): boolean =>
  action === "stop" || action === "restart" || action === "rm" || action === "takeBack";

const NO_PROJECT: BoxOutcome = { kind: "failed", failure: "noProjectFolder", reason: outside("no project") };
const noProjects = (): Promise<readonly ProjectFolder[]> => Promise.resolve([]);

/** The text of a failed run's kind, as a job keeps it. */
const FAILURES: Record<RunFailure, NonNullable<BoxJob["reason"]>> = {
  unavailable: "could not start",
  noProjectFolder: "no project folder",
  noContainer: NO_CONTAINER,
  noCa: NO_CA,
  otherProjectData: OTHER_PROJECTS_DATA,
  keptWithoutRecord: KEPT_WITHOUT_RECORD,
  nameTaken: BOX_NAME_TAKEN,
  portTaken: PREVIEW_PORT_TAKEN,
  sharedHistoryName: SHARED_HISTORY_NAME,
  linkedFiles: LINKED_FILES,
  worktreesInProject: WORKTREES_IN_PROJECT,
  boxStillThere: BOX_STILL_THERE,
  filesInChange: FILES_IN_CHANGE,
  filesOfOthers: FILES_OF_OTHERS,
  imageBuildFailed: BUILD_FAILED,
  buildNotAllowed: BUILD_NOT_ALLOWED,
  ownContainerfile: OWN_CONTAINERFILE_INVALID,
  ownBuildFailed: OWN_BUILD_FAILED,
  languagesBuildFailed: LANGUAGES_BUILD_FAILED,
  languagesUnread: LANGUAGES_UNREAD,
  ownRules: OWN_RULES_INVALID,
  pastaTooOld: PASTA_TOO_OLD,
  noSystemdRun: NO_SYSTEMD_RUN,
  cannotStart: "could not start",
  refused: "could not start",
  timeout: "timed out",
  signal: "ended by a signal",
  tooMuchOutput: "too much output",
  stopped: STOPPED_WITH_PLUGIN,
};

/** The mark a creation that ended as `result`, not done, leaves for its starters: why, where they have a sentence. */
function missingMark(result: BoxOutcome): MissingMark {
  if (result.kind !== "failed") return CREATE_MISSING;
  if (result.failure === "buildNotAllowed") return CREATE_NOT_ALLOWED;
  if (result.build === true) return CREATE_IMAGE_FAILED;
  if (result.failure === "portTaken" && result.port !== undefined) return createPortTaken(result.port);
  return result.failure === "pastaTooOld" ? CREATE_PASTA_TOO_OLD : CREATE_MISSING;
}

/**
 * How an action ended, as a job state, a fixed reason and a detail for the log: a failure's reason, or a refused step
 * with its exit code and Podman's reason (B150, B221).
 */
function jobEnd(result: BoxOutcome): { state: BoxJob["state"]; reason: BoxJob["reason"]; detail: LogText | null } {
  if (result.kind === "failed") return { state: "failed", reason: FAILURES[result.failure], detail: result.reason };
  if (result.kind === "refused") {
    const reason = PODMAN_STEP_REFUSED[result.step];
    return { state: "refused", reason, detail: logLine`${outside(reason)}, ${result.why}` };
  }
  return { state: result.kind, reason: null, detail: null };
}
