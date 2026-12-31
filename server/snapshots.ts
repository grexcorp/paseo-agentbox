import {
  SNAPSHOT_ENTRIES_MAX,
  SNAPSHOT_FILE_MAX,
  SNAPSHOT_FREE_MIN,
  SNAPSHOT_YOUNG_MS,
  type SnapshotJob,
  type SnapshotOutcome,
  type SnapshotRefusal,
  SNAPSHOTS_DAYS,
  SNAPSHOTS_LATEST,
  SNAPSHOTS_OWN_MAX,
  type SnapshotsAnswer,
  type SnapshotsDo,
  type SnapshotsDoAnswer,
  snapshotsDoRpc,
  snapshotsRpc,
} from "../shared/box-snapshots";
import type { BoxCommand, RunLimits, RunResult } from "./box-command";
import type { SnapshotAsk, SnapshotBounds } from "./box-snapshots.mjs";
import type { Registrar, Registration } from "./lifetime";
import { errorCode, logLine, outside, type LogText } from "./log-text";
import {
  boxImageId,
  podmanBoxContainersArgv,
  podmanRmSnapshotsArgv,
  podmanSnapshotsArgv,
  runRefusal,
  type SnapshotFolders,
  snapshotsRun,
  type SnapshotsRun,
} from "./podman-boxes";
import { boxFilesExit, podmanExit, type PodmanExit } from "./podman-exit";
import { wallMs } from "./time";

/*
 * The snapshots of the boxes (B46): what was asked for, one job at a time per box, and the ones taken by themselves while
 * agents work. All of a job happens in one throwaway container (`podmanSnapshotsArgv`), which has only the box's folders
 * and the box's own snapshots, as the box's user: the plugin itself opens no file of a box on the host, where a link the
 * box plants would lead into the host's own files. How many there may be and how much they may take, the program in it
 * keeps to (server/box-snapshots.mjs) with the numbers from here.
 */

const MINUTE = 60_000;
const GB = 1024 * 1024 * 1024;
/** How often the boxes agents work in are looked at for an automatic one. */
export const SNAPSHOTS_LOOK_MS = 10 * MINUTE;
/** After an automatic one that was refused, none is tried for this long: each try may read all of the box's files. */
export const SNAPSHOTS_AGAIN_MS = 60 * MINUTE;
/** How long after a list of boxes that couldn't be read the next one is asked for: never as if no box were in use. */
export const SNAPSHOTS_LIST_AGAIN_MS = MINUTE;
/** How long the program may take until it changes something in the box, and Podman with it. */
const PROGRAM_MS = 10 * MINUTE;
const RUN_MS: Record<SnapshotJob, number> = {
  read: MINUTE,
  take: PROGRAM_MS + 2 * MINUTE,
  compare: PROGRAM_MS + 2 * MINUTE,
  // Bringing one back is never cut off half done; past this the plugin only stops waiting for its end.
  restore: 60 * MINUTE,
  remove: 5 * MINUTE,
};
/** A read that failed is tried again when the app asks later than this: its answer before then says how it failed. */
export const SNAPSHOTS_READ_AGAIN_MS = 5_000;
/** How many automatic ones never go to make room for another: the way back is never only the last hour. */
const FLOOR = 3;
const ANSWER_BYTES = 1024 * 1024;
const STATE_MS = 10_000;
/** How long Podman may take to end a container: it waits 10 seconds for the program in it. */
const END_MS = 30_000;

/** What the settings say; `gb` is what the snapshots of one box may take. */
export interface SnapshotSettings {
  on: boolean;
  gb: number;
}

export interface BoxSnapshotsOptions {
  command: BoxCommand;
  /** The folders of the box as they may be mounted now; null for no such box, a text for why they may not be. */
  folders: (box: string) => Promise<SnapshotFolders | LogText | null>;
  /** The boxes that run and that a session holds now; null while their list can't be read. Never throws. */
  inUse: () => Promise<string[] | null>;
  /** Read anew each time; null while they can't be read. Never throws. */
  settings: () => Promise<SnapshotSettings | null>;
  lifetime: Registrar;
  log: (line: LogText) => void;
  now?: () => number;
}

type Known = Pick<SnapshotsRun, "shots" | "used">;
type Shown = Extract<SnapshotsAnswer, { ok: true }>;

/** One box's snapshots, as this daemon knows them: only its own jobs change them, so what one answered holds. */
interface BoxState {
  known: Known | null;
  doing: { job: SnapshotJob; ended: Promise<void> } | null;
  last: Shown["last"];
  /** When the last job the user asked for, or that read them, ended. */
  endedAt: number | null;
  missed: Shown["missed"];
  compared: Shown["compared"];
  /** Until when no automatic one is tried. */
  notBefore: number;
  /** The refusal of an automatic one the log has said already. */
  said: SnapshotRefusal | null;
}

const refused = (why: SnapshotRefusal) => ({ ok: false as const, why });
/** A run that was none. */
const none = (why: SnapshotRefusal): SnapshotsRun => ({ ...refused(why), code: "", shots: [], used: 0 });

export class BoxSnapshots {
  private readonly boxes = new Map<string, BoxState>();
  /** The boxes that wait for a look whether an automatic one is due, and whether all that agents work in do. */
  private readonly waiting = new Set<string>();
  private allWait = false;
  /** Whether the list of boxes is asked for again soon, as it couldn't be read. */
  private listAgain = false;
  private looking: Promise<void> | null = null;
  /** The boxes being deleted with their snapshots. */
  private readonly dropping = new Set<string>();
  private readonly registration: Registration;
  private readonly now: () => number;

  constructor(private readonly options: BoxSnapshotsOptions) {
    this.now = options.now ?? wallMs;
    this.registration = options.lifetime.own("begin", () => this.waiting.clear());
    this.registration.every(SNAPSHOTS_LOOK_MS, () => {
      this.allWait = true;
      this.look();
    });
  }

  /** The box's snapshots and what is being done with them. The first time they are being read, so the app asks again. */
  async answer(input: unknown): Promise<SnapshotsAnswer> {
    const asked = snapshotsRpc.input.safeParse(input);
    if (!asked.success) return refused("noBox");
    const { box } = asked.data;
    if ((await this.options.folders(box)) === null) return refused("noBox");
    const state = this.state(box);
    const since = state.endedAt === null ? Infinity : this.now() - state.endedAt;
    if (state.known === null && state.doing === null && (since < 0 || since > SNAPSHOTS_READ_AGAIN_MS))
      this.begin(box, { does: "read", box });
    const { known, doing, last, missed, compared } = state;
    const settings = await this.options.settings();
    return {
      ok: true,
      shots: known?.shots ?? null,
      used: known?.used ?? null,
      limit: settings === null ? null : settings.gb * GB,
      hourly: settings?.on ?? null,
      doing: doing?.job ?? null,
      last,
      missed,
      compared,
    };
  }

  /** Begins what the app asks for, one job of a box at a time; how it goes comes with `answer`. */
  async ask(input: unknown): Promise<SnapshotsDoAnswer> {
    const asked = snapshotsDoRpc.input.safeParse(input);
    if (!asked.success) return refused("failed");
    if ((await this.options.folders(asked.data.box)) === null) return refused("noBox");
    return this.begin(asked.data.box, asked.data) ? { ok: true } : refused("busy");
  }

  /** A session begins in the box: an automatic one is due when the newest is old enough. Answers at once. */
  begun(box: string): void {
    this.waiting.add(box);
    this.look();
  }

  /**
   * The box is being deleted with its snapshots: `drop` removes them, once nothing is at them any more, and none makes
   * them again. One being brought back goes through first: cut off, the project folder, which stays, would be half of
   * then and half of now, and what it had removed would be gone with the snapshots. Any other job is ended. What `drop`
   * answers goes through.
   */
  async drop<T>(box: string, drop: () => Promise<T>): Promise<T> {
    this.dropping.add(box);
    try {
      const under = this.boxes.get(box)?.doing ?? null;
      if (under !== null && under.job !== "restore")
        await this.options.command.podman(podmanRmSnapshotsArgv(box, true), limitsOf(END_MS));
      await under?.ended;
      return await drop();
    } finally {
      this.boxes.delete(box);
      this.dropping.delete(box);
    }
  }

  /** Resolves once nothing is under way (the tests wait on it). */
  async settled(): Promise<void> {
    for (;;) {
      const under = [this.looking, ...[...this.boxes.values()].map((state) => state.doing?.ended)].filter(Boolean);
      if (under.length === 0) return;
      await Promise.all(under);
    }
  }

  private state(box: string): BoxState {
    let state = this.boxes.get(box);
    if (state === undefined) {
      state = {
        known: null,
        doing: null,
        last: null,
        endedAt: null,
        missed: null,
        compared: null,
        notBefore: 0,
        said: null,
      };
      this.boxes.set(box, state);
    }
    return state;
  }

  /** Begins the job the user asked for, unless one of the box is under way. */
  private begin(box: string, asked: SnapshotsDo): boolean {
    const state = this.state(box);
    if (state.doing !== null || this.registration.begun) return false;
    void this.job(box, asked.does, async () => {
      state.compared = null;
      const run = await this.run(box, askOf(asked));
      state.endedAt = this.now();
      // The app reads them by itself after a job that failed; how that one ended stays what it hears.
      if (asked.does !== "read" || state.last === null || state.last.does === "read")
        state.last = { does: asked.does, at: state.endedAt, outcome: outcomeOf(asked.does, run) };
      if (!run.ok) return;
      // Bringing one back takes one of now first.
      if (asked.does === "take" || asked.does === "restore") state.missed = null;
      if (asked.does === "compare") state.compared = { id: asked.id, groups: run.groups ?? [] };
      this.note(box, asked, run);
    });
    return true;
  }

  private job(box: string, job: SnapshotJob, work: () => Promise<void>): Promise<void> {
    const state = this.state(box);
    const ended = work().finally(() => (state.doing = null));
    state.doing = { job, ended };
    return ended;
  }

  // ---- By themselves ----

  private look(): void {
    if (this.registration.begun) return;
    this.looking ??= this.goThrough().finally(() => {
      this.looking = null;
      // One may have come in the moment the last was through.
      if (this.allWait || this.waiting.size > 0) this.look();
    });
  }

  /** Goes through the boxes that wait, one after another, so never two of them read their files at a time. */
  private async goThrough(): Promise<void> {
    while (this.allWait || this.waiting.size > 0) {
      if (this.allWait) {
        this.allWait = false;
        if (await this.turnedOn()) {
          const inUse = await this.options.inUse();
          if (inUse === null) this.listLater();
          for (const box of inUse ?? []) this.waiting.add(box);
        }
      }
      for (const box of this.waiting) {
        this.waiting.delete(box);
        if (this.registration.begun) return;
        if (await this.turnedOn()) await this.automatic(box);
      }
      if (this.registration.begun) return;
    }
  }

  private listLater(): void {
    if (this.listAgain) return;
    this.listAgain = true;
    this.registration.later(SNAPSHOTS_LIST_AGAIN_MS, () => {
      this.listAgain = false;
      this.allWait = true;
      this.look();
    });
  }

  private async turnedOn(): Promise<boolean> {
    return (await this.options.settings())?.on === true;
  }

  private async automatic(box: string): Promise<void> {
    const state = this.state(box);
    const [now, newest] = [this.now(), state.known?.shots[0]];
    if (state.doing !== null || now < state.notBefore) return;
    if (newest !== undefined && newest.at <= now && now - newest.at < SNAPSHOT_YOUNG_MS) return;
    await this.job(box, "take", async () => {
      const run = await this.run(box, { does: "take", why: "auto" });
      // A box that is not there yet, or no more, is no fault.
      if (!run.ok && run.why === "noBox") return;
      if (!run.ok) {
        state.notBefore = now + SNAPSHOTS_AGAIN_MS;
        state.missed = { why: run.why, at: now };
        if (state.said !== run.why)
          this.options.log(logLine`snapshots: ${outside(box)}: none taken by itself (${outside(run.why)})`);
        state.said = run.why;
        return;
      }
      state.said = state.missed = null;
      // Nothing changed: the next look comes with the timer, not with each program that starts in the box meanwhile.
      if (run.taken === undefined) return void (state.notBefore = now + SNAPSHOTS_LOOK_MS);
      state.compared = null;
      this.note(box, { does: "take", box }, run);
    });
  }

  // ---- One run ----

  /** Does `ask` in the box's container for its snapshots. Never throws. */
  private async run(box: string, ask: SnapshotAsk): Promise<SnapshotsRun> {
    const failed = (reason: LogText): SnapshotsRun => {
      this.options.log(logLine`snapshots: ${outside(box)}: ${outside(ask.does)} failed (${reason})`);
      return none("failed");
    };
    try {
      return await this.runOnce(box, ask, failed);
    } catch (error) {
      return failed(outside(errorCode(error) ?? "error"));
    }
  }

  private async runOnce(
    box: string,
    ask: SnapshotAsk,
    failed: (reason: LogText) => SnapshotsRun,
  ): Promise<SnapshotsRun> {
    const { command } = this.options;
    const folders = await this.options.folders(box);
    if (folders === null) return none("noBox");
    if (typeof folders === "string") {
      this.options.log(logLine`snapshots: ${outside(box)}: ${folders}`);
      return none("noFolder");
    }
    const listed = await command.podman(podmanBoxContainersArgv(box), limitsOf(STATE_MS));
    if (!listed.ok) return failed(listed.reason);
    const image = listed.code === 0 ? boxImageId(listed.stdout, box) : undefined;
    if (image === undefined) return failed(podmanExit(listed));
    if (image === null) return none("noBox");
    // Never by another limit than the one that was chosen: older snapshots would go to keep to it.
    const settings = await this.options.settings();
    if (settings === null) return failed(outside("the settings could not be read"));
    if (this.dropping.has(box)) return none("noBox");
    const argv = podmanSnapshotsArgv(box, image, folders, ask, this.bounds(settings.gb));
    const start = () => command.podman(argv, limitsOf(RUN_MS[ask.does]));
    let ended = await start();
    if (isTaken(ended)) {
      // One of the name is there: it runs still, from before the daemon's restart, or Podman could not remove it.
      const gone = await command.podman(podmanRmSnapshotsArgv(box), limitsOf(STATE_MS));
      if (!gone.ok || gone.code !== 0) return none("busy");
      ended = await start();
      if (isTaken(ended)) return none("busy");
    }
    const state = this.state(box);
    if (!ended.ok) {
      state.known = null;
      return ended.kind === "timeout" ? none("late") : failed(ended.reason);
    }
    const answer = ended.code === 0 ? snapshotsRun(ended.stdout) : null;
    if (answer === null) return failed(ended.code === 0 ? outside("no answer") : exitOf(ended));
    state.known = { shots: answer.shots, used: answer.used };
    if (!answer.ok && answer.why === "failed")
      return { ...failed(outside(answer.code || "no reason")), ...state.known };
    return answer;
  }

  private bounds(gb: number): SnapshotBounds {
    return {
      limitMs: PROGRAM_MS,
      entriesMax: SNAPSHOT_ENTRIES_MAX,
      fileMax: SNAPSHOT_FILE_MAX,
      limit: gb * GB,
      freeMin: SNAPSHOT_FREE_MIN,
      youngMs: SNAPSHOT_YOUNG_MS,
      // The days are the host's.
      offsetMs: -new Date(this.now()).getTimezoneOffset() * MINUTE,
      ownMax: SNAPSHOTS_OWN_MAX,
      latest: SNAPSHOTS_LATEST,
      days: SNAPSHOTS_DAYS,
      floor: FLOOR,
    };
  }

  /** One line for what was changed, with numbers only: never a name of the box's files. */
  private note(box: string, { does, ...asked }: SnapshotsDo, run: Extract<SnapshotsRun, { ok: true }>): void {
    const line = (what: LogText) => this.options.log(logLine`snapshots: ${outside(box)}: ${what}`);
    const shot = run.shots.find(({ id }) => id === run.taken);
    if (shot !== undefined)
      line(logLine`taken, ${outside(shot.files)} files, ${outside(Math.ceil(shot.added / 1e6))} MB more`);
    if (does === "remove" && "ids" in asked) line(logLine`${outside(asked.ids.length)} removed`);
    if (does === "restore" && run.done !== undefined) {
      const [back, gone, again, stays] = [run.done.back, run.done.gone, run.done.again, run.done.stays].map((n) =>
        outside(n),
      ) as [LogText, LogText, LogText, LogText];
      line(logLine`brought back: ${back} files, ${again} made again, ${gone} removed, ${stays} left as they are`);
    }
  }
}

function askOf(asked: SnapshotsDo): SnapshotAsk {
  const { box: _, ...rest } = asked;
  return rest.does === "take" ? { ...rest, why: "own" } : rest;
}

/** What of a run's end the app hears for the job `does`. */
function outcomeOf(does: SnapshotJob, run: SnapshotsRun): SnapshotOutcome {
  if (!run.ok) return refused(run.why);
  const { taken, same, done } = run;
  return { ok: true, ...(does === "take" ? { taken, same } : {}), ...(does === "restore" ? { done } : {}) };
}

const limitsOf = (timeoutMs: number): RunLimits => ({
  timeoutMs,
  maxBytes: ANSWER_BYTES,
  whenOver: "fail",
  stderr: true,
});

/** Podman's own exit codes begin here: below, the program ended with one, and its words may name the box's files. */
const PODMANS_OWN = 125;
const exitOf = (run: PodmanExit): LogText =>
  run.code >= PODMANS_OWN ? podmanExit(run) : boxFilesExit(run, { own: false });

const isTaken = (run: RunResult): boolean => run.ok && run.code !== 0 && runRefusal(run.stderr) === "nameTaken";
