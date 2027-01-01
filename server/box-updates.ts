import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { BoxJob } from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS } from "../shared/box-image";
import { BOX_NAME_PATTERN } from "../shared/boxes";
import {
  boxSkippedSchema,
  boxUpdateFailureSchema,
  UPDATE_RUN_PHASES,
  weeklyLastSchema,
  type BoxUpdateAnswer,
  type BoxUpdateFailure,
  type BoxUpdateInput,
  type BoxUpdatesView,
  type WeeklyLast,
} from "../shared/box-updates";
import type { BoxActions } from "./box-actions";
import type { BoxImage } from "./box-image";
import { sessionHolds } from "./box-lock";
import type { BoxSource } from "./box-source";
import type { BoxOutcome, BuiltInBoxes } from "./built-in-boxes";
import type { DataFolder } from "./data-dir";
import type { Registrar, Registration } from "./lifetime";
import { errorCode, logLine, outside, type LogText } from "./log-text";
import { wallMs } from "./time";

/** The queue's file in the plugin's data folder. */
export const UPDATES_FILE = "box-updates.json";
/** How often the boxes that wait are looked at: their session files are read, Podman is not asked. */
export const UPDATE_LOOK_MS = 10_000;
/**
 * How long a box waits for its next try when something without a session runs in it (B32), found so twice in a row (once
 * may be a session that just ended): only Podman can tell that, under the box's lock, so it is asked seldom.
 */
export const UPDATE_TRY_AGAIN_MS = 5 * 60_000;
/** The most boxes of *Update All* updated at once, and with those a click asked for: one job stays free (`BOX_JOB_LIMIT`). */
export const RUN_UPDATES_AT_ONCE = 2;
export const UPDATES_AT_ONCE = 3;
/** How long an answer waits to learn which boxes can't be updated; then it says what was found last. */
export const CANNOT_WAIT_MS = 1_000;

const runBoxStates = ["waiting", "updated", "failed", "left"] as const;
type RunBoxState = (typeof runBoxStates)[number];
type Skipped = z.output<typeof boxSkippedSchema>;

/** An *Update All*: its boxes as they were at the click, each with how far it is. */
interface Run {
  id: string;
  phase: (typeof UPDATE_RUN_PHASES)[number];
  reason: BoxUpdateFailure["reason"] | null;
  startedAt: string;
  endedAt: string | null;
  boxes: ReadonlyMap<string, RunBoxState>;
  skipped: Skipped[];
  /** While it builds: the boxes that waited before it, each as it did. Without a new image they go on so. */
  waited: ReadonlyMap<string, Click>;
}

/**
 * An *Update* of one box that waits; the object tells it from a later click on the same box. `there`: it takes the image
 * that is there, which an *Update All* built for it.
 */
interface Click {
  since: string;
  there: boolean;
}

/**
 * How far the weekly update is (B41, `server/box-weekly.ts`): whether it is on, the date of the last Sunday that is
 * dealt with, by the host's calendar (kept while it is off; null before it was ever on), and what became of the last one. It lies in the queue's file, so a run and its mark are one write.
 */
export interface WeeklyMark {
  on: boolean;
  done: string | null;
  last: WeeklyLast | null;
}

/** What the queue knows and its file holds; never changed, only replaced. A box waits by a click or in the run, not both. */
interface State {
  run: Run | null;
  clicks: ReadonlyMap<string, Click>;
  failures: ReadonlyMap<string, BoxUpdateFailure>;
  weekly: WeeklyMark;
}

const NEVER_WEEKLY: WeeklyMark = { on: false, done: null, last: null };
const EMPTY: State = { run: null, clicks: new Map(), failures: new Map(), weekly: NEVER_WEEKLY };

const nameSchema = z.string().regex(BOX_NAME_PATTERN);
/**
 * The queue's file. Another version of the plugin may have written it, with a reason or a state this one doesn't know:
 * that costs at most the entry it stands in, never the waiting of the other boxes. `unknown` is called for each.
 */
function fileSchema(unknown: () => void) {
  const known = <T extends z.ZodType>(schema: T, otherwise: z.output<T>) =>
    schema.catch(() => {
      unknown();
      return otherwise;
    });
  const each = <T extends z.ZodType>(entry: T) =>
    known(
      z.array(z.unknown()).transform((all) =>
        all.flatMap((one): z.output<T>[] => {
          const read = entry.safeParse(one);
          if (!read.success) unknown();
          return read.success ? [read.data] : [];
        }),
      ),
      [],
    );
  const { reason, port } = boxUpdateFailureSchema.shape;
  const click = z.object({ name: nameSchema, since: z.string(), there: known(z.boolean().default(false), false) });
  return z.object({
    run: known(
      z
        .object({
          id: z.string(),
          /** Null: not known. */
          phase: known(z.enum(UPDATE_RUN_PHASES).nullable(), null),
          reason: known(reason.nullable(), null),
          startedAt: z.string(),
          endedAt: z.string().nullable(),
          boxes: each(z.object({ name: nameSchema, state: known(z.enum(runBoxStates), "left") })),
          skipped: each(boxSkippedSchema),
          waited: each(click).default([]),
        })
        .nullable(),
      null,
    ),
    clicks: each(click),
    // One whose reason is not known still says that the box's update failed.
    failures: each(
      boxUpdateFailureSchema.extend({ reason: known(reason, "could not start"), port: known(port, undefined) }),
    ),
    /** Not in a file from before the weekly update. Not known, it is as if it was never on, so it begins with the next Sunday. */
    weekly: known(
      z.object({ on: z.boolean(), done: z.iso.date().nullable(), last: known(weeklyLastSchema.nullable(), null) }),
      NEVER_WEEKLY,
    ).default(NEVER_WEEKLY),
  });
}

const clickEntries = (clicks: ReadonlyMap<string, Click>) => [...clicks].map(([name, click]) => ({ name, ...click }));
const clicksOf = (entries: readonly ({ name: string } & Click)[]) =>
  new Map(entries.map(({ name, ...click }) => [name, click]));

function stateText({ run, clicks, failures, weekly }: State): string {
  const file: z.output<ReturnType<typeof fileSchema>> = {
    run:
      run === null
        ? null
        : {
            ...run,
            boxes: [...run.boxes].map(([name, state]) => ({ name, state })),
            waited: clickEntries(run.waited),
          },
    clicks: clickEntries(clicks),
    failures: [...failures.values()],
    weekly,
  };
  return `${JSON.stringify(file)}\n`;
}

/** The state in the text of its file, and whether all of it was understood; throws when the text is no such file. */
function parseState(text: string): { state: State; whole: boolean } {
  let whole = true;
  const { run, clicks, failures, weekly } = fileSchema(() => (whole = false)).parse(JSON.parse(text));
  const state: State = {
    run:
      run === null
        ? null
        : {
            ...run,
            // One under way begins anew with its build, as after a restart.
            phase: run.phase ?? (run.endedAt === null ? "build" : "done"),
            boxes: new Map(run.boxes.map(({ name, state }) => [name, state])),
            waited: clicksOf(run.waited),
          },
    clicks: clicksOf(clicks),
    failures: new Map(failures.map((failure) => [failure.name, failure])),
    weekly,
  };
  return { state, whole };
}

const underWay = (run: Run | null): run is Run => run !== null && (run.phase === "build" || run.phase === "swap");
/** Whether the box `name` waits in the run, also for the run's image. */
const inRun = ({ run }: State, name: string): boolean => underWay(run) && run.boxes.get(name) === "waiting";

function without<T>(map: ReadonlyMap<string, T>, name: string): ReadonlyMap<string, T> {
  if (!map.has(name)) return map;
  const rest = new Map(map);
  rest.delete(name);
  return rest;
}

/** `run` with its waiting boxes left as they are. */
const allLeft = (run: Run): Run => ({
  ...run,
  boxes: new Map([...run.boxes].map(([name, state]) => [name, state === "waiting" ? "left" : state])),
});

/** `run` as if the box `name` had not waited before it. */
const notWaited = (run: Run | null, name: string): Run | null =>
  run?.waited.has(name) ? { ...run, waited: without(run.waited, name) } : run;

const withBox = (run: Run, name: string, state: RunBoxState): Run => ({
  ...run,
  boxes: new Map(run.boxes).set(name, state),
});

/** `state` without the box `name`'s waiting. */
function stopped(state: State, name: string): State {
  const { run, clicks } = state;
  if (!clicks.has(name) && !inRun(state, name)) return state;
  return {
    ...state,
    clicks: without(clicks, name),
    run: run !== null && inRun(state, name) ? withBox(run, name, "left") : run,
  };
}

/** A time of the weekly update as it is dealt with: its Sunday's date, and when that is. */
interface Week {
  done: string;
  at: string;
}

/** `state` with `week` dealt with, and what became of it. */
const weekDone = (state: State, { done, at }: Week, result: WeeklyLast["result"]): State => ({
  ...state,
  weekly: { ...state.weekly, done, last: { at, result } },
});

export interface BoxUpdatesOptions {
  /** Runs an update as a job of the box, so at most one job works on a box. */
  actions: Pick<BoxActions, "update">;
  image: Pick<BoxImage, "fresh">;
  source: Pick<BoxSource, "read">;
  builtIn: Pick<BuiltInBoxes, "notUpdatable" | "caReady">;
  stateFolder: (name: string) => string;
  data: DataFolder;
  lifetime: Registrar;
  log: (text: LogText) => void;
  now?: () => number;
}

/**
 * The queue of *Update* and *Update All* (B40). Which boxes wait, how far the run is and each box's failed update lie in
 * one file (`UPDATES_FILE`), so they outlive a restart. A box that waits is looked at every `UPDATE_LOOK_MS`: while a
 * session holds it (`sessionHolds`) nothing is asked of Podman; else it gets a job (`BoxActions.update`), and only that
 * job's lock decides whether the box is free (B32). *Update All* builds once, then its boxes take the image that is
 * there. What the user asks for counts once it is written; what happened to a box counts at once and is written until
 * that works.
 */
export class BoxUpdates {
  private state: State = EMPTY;
  /** The read of the file; null before it and after one that failed, so the next caller reads again. */
  private loading: Promise<boolean> | null = null;
  private loaded = false;
  /** Whether the file is older than `state`, and the writes, one after another. */
  private unsaved = false;
  private writes: Promise<unknown> = Promise.resolve();
  /** The updates under way: for which run (null for a click) and which click. */
  private readonly active = new Map<string, { run: string | null; click: Click | null }>();
  /**
   * The boxes whose update is to end what runs in them (B316), each with what it waited by as someone asked for that: its
   * click, or the id of the run. Only in memory, and gone once that wait ends (`become`), so nothing ends in a box for
   * an old word: not after a restart of the plugin, nor by a later click or a new run. One of a box whose update is under
   * way counts for the next try, and only if this one ends as in use.
   */
  private readonly forced = new Map<string, Click | string>();
  /**
   * The boxes that wait and in which something ran at their last look or try, also while the next try begins or runs: what
   * the app shows then is from before it.
   */
  private readonly foundInUse = new Set<string>();
  /** The boxes a session held at the last look, and those that wait for their next try, each with what ends that. */
  private held: ReadonlySet<string> = new Set();
  private readonly later = new Map<string, () => void>();
  /** The boxes whose last try found something without a session. */
  private readonly usedOnce = new Set<string>();
  /** The boxes whose last try found that it would take the proxy's CA from them: not tried while there is none. */
  private readonly wantCa = new Set<string>();
  /** Whether the queue goes on (`begin`), a look is under way, and another one is to follow it. */
  private open = false;
  private wentOn = false;
  /** The run whose build was begun last. */
  private building: string | null = null;
  /** Whether the next look is set. */
  private next = false;
  private looking = false;
  private again = false;
  /** The boxes that can't be updated as the last look found them, and the look under way. */
  private cannot: Skipped[] = [];
  private checking: Promise<void> | null = null;
  /** What the queue does by itself now, for `settled`. */
  private readonly work = new Set<Promise<unknown>>();
  private readonly registration: Registration;
  private readonly now: () => number;

  constructor(private readonly options: BoxUpdatesOptions) {
    this.now = options.now ?? wallMs;
    this.registration = options.lifetime.own("begin", () => undefined);
    // What was not written yet is tried once more, so the next start knows it.
    options.lifetime.own("write", async () => {
      this.save();
      await this.writes;
    });
  }

  /**
   * Goes on with what waited when the plugin ended: a run cut off in its build builds anew, the boxes that wait are
   * looked at from now on. Called once a new box gets the plugin's settings; again, it does nothing. Never throws.
   */
  async begin(): Promise<void> {
    if (this.open) return;
    this.open = true;
    if (await this.load()) this.goOn();
    else this.lookLater();
  }

  /** Does what `input` asks for, or says why not. Never waits for a build or a box. Never throws. */
  async ask(input: BoxUpdateInput): Promise<BoxUpdateAnswer> {
    if (this.registration.begun) return { ok: false, reason: "stopping" };
    if (!(await this.load())) return { ok: false, reason: "notSaved" };
    if (input.ask === "update") return this.updateOne(input.name);
    if (input.ask === "updateAll") return this.updateAll();
    if (input.ask === "force") return this.force(input.name);
    const { ask } = input;
    const name = ask === "stopWaiting" ? input.name : null;
    return this.asked((state) => {
      const { run } = state;
      if (name === null)
        return state.clicks.size === 0 && !underWay(run)
          ? state
          : { ...state, clicks: new Map(), run: underWay(run) ? allLeft(run) : run };
      return stopped(state, name);
    });
  }

  private async updateOne(name: string): Promise<BoxUpdateAnswer> {
    const why = await this.options.builtIn.notUpdatable(name);
    if (why !== null) return { ok: false, reason: why };
    const click: Click = { since: this.time(), there: false };
    const answer = await this.asked((state) =>
      state.clicks.has(name) || inRun(state, name)
        ? state
        : { ...state, clicks: new Map(state.clicks).set(name, click) },
    );
    // A new click tries at once, also a box that waits for its next try.
    if (answer.ok) this.tryNow(name);
    return answer;
  }

  /**
   * The box `name`, which waits until nothing runs in it, is updated all the same, which ends what does (`BoxActions.update`).
   * Its image comes first there, so nothing has ended when its build fails. While the queue itself tries the box again,
   * the force waits for how that ends (`ended`). Asked for again while it is kept for the same wait, it stays as it is.
   */
  private force(name: string): BoxUpdateAnswer {
    const wait = this.waitOf(this.state, name);
    if (wait !== null && this.forced.get(name) === wait) return { ok: true };
    if (wait === null || !(this.isForUse(name) || this.foundInUse.has(name))) return { ok: false, reason: "notInUse" };
    this.forced.set(name, wait);
    this.tryNow(name);
    return { ok: true };
  }

  /** What the box `name` waits by in `state` once there is an image for it: its click, or the id of the run; null when it doesn't. */
  private waitOf({ run, clicks }: State, name: string): Click | string | null {
    return clicks.get(name) ?? (run?.phase === "swap" && run.boxes.get(name) === "waiting" ? run.id : null);
  }

  /** How far the weekly update is; null while the file can't be read. Never throws. */
  async weekly(): Promise<WeeklyMark | null> {
    if (!(await this.load())) return null;
    const { run, weekly } = this.state;
    const { last } = weekly;
    // The run the week began, while it is the last one.
    const failed = last?.result === "started" && run?.phase === "failed" && run.startedAt === last.at;
    return { ...weekly, last: failed ? { at: last.at, result: "buildFailed" } : last };
  }

  /** Notes whether the weekly update is on and the last Sunday dealt with; false when that can't be kept. */
  async noteWeekly(mark: Pick<WeeklyMark, "on" | "done">): Promise<boolean> {
    return (await this.asked((state) => ({ ...state, weekly: { ...state.weekly, ...mark } }))).ok;
  }

  /**
   * The time of the weekly update on the Sunday `done` has come: *Update All* as a click starts it, or with `skipped` nothing but the note of why
   * not. Whatever becomes of it, the week is dealt with in the same write; not written, nothing began.
   */
  async updateWeekly(done: string, skipped: "notAllowed" | null): Promise<void> {
    if (!(await this.load())) return;
    const week = { done, at: this.time() };
    if (skipped === null) await this.updateAll(week);
    else await this.asked((state) => weekDone(state, week, skipped));
  }

  /** `weekly`: the time of the weekly update that began it, which the state then notes with what became of it. */
  private async updateAll(weekly: Week | null = null): Promise<BoxUpdateAnswer> {
    const noted = (state: State, result: WeeklyLast["result"]) =>
      weekly === null ? state : weekDone(state, weekly, result);
    const nothing = async (reason: "noList" | "noBoxes"): Promise<BoxUpdateAnswer> => {
      const kept = await this.asked((state) => noted(state, reason));
      return kept.ok ? { ok: false, reason } : kept;
    };
    // To a press a run that builds is as good as its own; one further on may be done with some boxes already.
    const notBegun = (kept: BoxUpdateAnswer): BoxUpdateAnswer =>
      !kept.ok || weekly !== null || this.state.run?.phase === "build" ? kept : { ok: false, reason: "underWay" };
    if (this.holdsUp(this.state.run)) return notBegun(await this.asked((state) => noted(state, "underWay")));
    const list = await this.options.source.read();
    if (!list.available) return nothing("noList");
    const checked = await Promise.all(
      list.boxes.map(async ({ name }) => ({ name, why: await this.options.builtIn.notUpdatable(name) })),
    );
    const boxes = checked.filter(({ why }) => why === null).map(({ name }) => name);
    if (boxes.length === 0) return nothing("noBoxes");
    const run: Run = {
      id: randomUUID(),
      phase: "build",
      reason: null,
      startedAt: weekly?.at ?? this.time(),
      endedAt: null,
      boxes: new Map(boxes.map((name) => [name, "waiting"])),
      skipped: checked.flatMap(({ name, why }) => (why === null ? [] : [{ name, why }])),
      waited: new Map(),
    };
    // The run this one takes the place of, decided once: what waits in it waits in this one.
    const before = this.holdsUp(this.state.run) ? undefined : this.state.run?.id;
    const answer = await this.asked((state) => {
      if (underWay(state.run) && state.run.id !== before) return noted(state, "underWay");
      // The run takes a box over that waits by a click, or in the run before it for that one's image.
      const waited = new Map(state.clicks);
      if (underWay(state.run))
        for (const name of this.waitingIn(state.run)) waited.set(name, { since: state.run.startedAt, there: true });
      const clicks = new Map([...state.clicks].filter(([name]) => !run.boxes.has(name)));
      return noted({ ...state, run: { ...run, waited }, clicks }, "started");
    });
    if (this.state.run?.id !== run.id) return notBegun(answer);
    if (answer.ok) this.build(run.id);
    return answer;
  }

  /**
   * Whether `run` keeps another from beginning: while it builds, swaps or waits for the settings. One whose boxes left
   * only wait for something the queue can't hasten, that nothing runs in them or for the proxy's CA, gives way: a box
   * always in use would else hold up the updates of all others.
   */
  private holdsUp(run: Run | null): boolean {
    if (!underWay(run)) return false;
    const moves = (name: string) => this.active.has(name) || this.waitsFor(name) === "turn";
    return run.phase === "build" || !this.open || this.waitingIn(run).some(moves);
  }

  /**
   * How a job on a box ended (`BoxActions`, for every action, called in the same step that ends the job): what waits for
   * the box follows from it. Never throws.
   */
  ended(job: BoxJob, outcome: BoxOutcome): void {
    if (!this.loaded) {
      // Nothing is written over a file that is not read yet.
      void this.track(this.load().then((there) => (there ? this.ended(job, outcome) : undefined)));
      return;
    }
    const { name, action } = job;
    const mine = action === "update" ? (this.active.get(name) ?? null) : null;
    if (action === "update") {
      this.active.delete(name);
      // Only a try that found something in the box leaves a force, asked for meanwhile, anything to end.
      if (outcome.kind !== "inUse") {
        this.forced.delete(name);
        this.foundInUse.delete(name);
      }
    }
    if (outcome.kind !== "inUse") this.usedOnce.delete(name);
    // A creation that found the box there made nothing: what waits for the box, and why its last update failed, stay.
    if (outcome.kind === "done" && outcome.found !== true) {
      this.wantCa.delete(name);
      if (action === "rm" || action === "new") this.forget(name);
      else if (action === "update") this.updated(name, mine);
      else if (action === "renew") this.updated(name, null);
    } else if ("deleted" in outcome && outcome.deleted === true) {
      // Only the project's files did not all come back (B52): the box itself is gone.
      this.wantCa.delete(name);
      this.forget(name);
    } else if (action === "rm" && outcome.kind !== "inUse" && !this.registration.begun) {
      // A delete that ended halfway: no update takes its place, neither in the box nor in the job list.
      this.leave(name);
    } else if (action === "update" && !this.registration.begun) {
      // Once the stop has begun a job ends for that alone: the box still waits, and the next start goes on.
      if (outcome.kind === "inUse") {
        // A forced one has its turn at once.
        if (!this.forced.has(name)) this.tryLater(name);
      } else if (outcome.kind === "failed" && outcome.failure === "noContainer") this.forget(name);
      else if (outcome.kind === "failed" && outcome.failure === "noCa") this.wantCa.add(name);
      else
        this.failed(
          job,
          mine,
          outcome.kind === "failed" && (outcome.build === true || outcome.failure === "ownContainerfile"),
        );
    }
    this.look();
  }

  /** A box of this name was deleted or made: nothing of the one before counts for it (docs/classes/state-per-box-name.md). */
  private forget(name: string): void {
    this.tryNow(name);
    this.happened((state) => ({
      ...state,
      run:
        state.run === null
          ? null
          : {
              ...state.run,
              boxes: without(state.run.boxes, name),
              skipped: state.run.skipped.filter((box) => box.name !== name),
            },
      clicks: without(state.clicks, name),
      failures: without(state.failures, name),
    }));
  }

  /** The box doesn't wait any more and stays as it is. */
  private leave(name: string): void {
    this.happened((state) => stopped(state, name));
  }

  /** The box runs a new image: by the update `mine`, or by *Set Up Again* (null). */
  private updated(name: string, mine: { run: string | null; click: Click | null } | null): void {
    this.happened((state) => {
      const { run, clicks } = state;
      // A click made since, or a run begun since, is still to be done: it may be for a newer image.
      const clicked = mine === null || clicks.get(name) === mine.click;
      const counts = run !== null && run.phase !== "build" && run.boxes.has(name);
      const ran = counts && (mine === null || mine.run === run.id || run.boxes.get(name) !== "waiting");
      return {
        ...state,
        run: ran ? withBox(run, name, "updated") : notWaited(run, name),
        clicks: clicked ? without(clicks, name) : clicks,
        failures: without(state.failures, name),
      };
    });
  }

  /** The update `mine` failed as `job` says; `image`: for want of an image, which ends the whole run it belongs to. */
  private failed(job: BoxJob, mine: { run: string | null; click: Click | null } | null, image: boolean): void {
    const { name, reason, port } = job;
    const why = reason ?? "could not start";
    this.happened((state) => {
      const { run, clicks, failures } = state;
      const ofRun = run !== null && mine !== null && mine.run === run.id;
      if (ofRun && image) return underWay(run) ? { ...state, run: this.buildFailed(run, why) } : state;
      const failure: BoxUpdateFailure = { name, reason: why, ...(port === undefined ? {} : { port }), at: this.time() };
      return {
        ...state,
        // Not tried again by itself, also when it waited before the run that builds now.
        run: ofRun && run.boxes.has(name) ? withBox(run, name, "failed") : notWaited(run, name),
        clicks: mine !== null && clicks.get(name) === mine.click ? without(clicks, name) : clicks,
        failures: new Map(failures).set(name, failure),
      };
    });
  }

  private buildFailed(run: Run, reason: BoxUpdateFailure["reason"]): Run {
    return { ...allLeft(run), phase: "failed", reason, endedAt: this.time() };
  }

  /**
   * The updates as the answer with the boxes `names` gives them; null while the file can't be read, so what waits is not
   * known.
   */
  async answer(names: readonly string[]): Promise<BoxUpdatesView | null> {
    if (!(await this.load())) return null;
    await this.registration.within(CANNOT_WAIT_MS, this.checkCannot(names), { resolve: undefined });
    const { run, clicks, failures } = this.state;
    const waiting: BoxUpdatesView["waiting"] = [];
    const add = (name: string, build: boolean) => {
      if (!this.active.has(name)) waiting.push({ name, for: build && this.open ? "build" : this.waitsFor(name) });
    };
    for (const name of clicks.keys()) add(name, false);
    if (underWay(run)) for (const name of this.waitingIn(run)) add(name, run.phase === "build");
    const cannot = this.cannot.filter(({ name }) => names.includes(name));
    return { run: run === null ? null : this.runView(run), waiting, cannot, failures: [...failures.values()] };
  }

  /**
   * Looks which of the boxes `names` can't be updated. One look at a time, and in it one box after another: a project
   * folder on a drive that doesn't answer then holds one look and one thread for files, not each answer.
   */
  private checkCannot(names: readonly string[]): Promise<void> {
    this.checking ??= (async () => {
      const cannot: Skipped[] = [];
      for (const name of names) {
        const why = await this.options.builtIn.notUpdatable(name);
        if (why !== null) cannot.push({ name, why });
      }
      this.cannot = cannot;
    })().finally(() => (this.checking = null));
    return this.checking;
  }

  /** Whether the box `name` waits until nothing runs in it, as the answer says it; false while what waits can't be read. */
  async waitsForUse(name: string): Promise<boolean> {
    return (await this.load()) && this.isForUse(name);
  }

  private isForUse(name: string): boolean {
    return !this.active.has(name) && this.waitOf(this.state, name) !== null && this.waitsFor(name) === "use";
  }

  /** What the box `name` waits for, once there is an image for it. */
  private waitsFor(name: string): Exclude<BoxUpdatesView["waiting"][number]["for"], "build"> {
    if (!this.open) return "settings";
    if (this.wantCa.has(name)) return "ca";
    if (this.forced.has(name)) return "turn";
    return this.held.has(name) || this.later.has(name) ? "use" : "turn";
  }

  private runView(run: Run): NonNullable<BoxUpdatesView["run"]> {
    const counts: Record<RunBoxState | "updating", number> = {
      waiting: 0,
      updated: 0,
      failed: 0,
      left: 0,
      updating: 0,
    };
    for (const [name, state] of run.boxes) counts[state === "waiting" && this.active.has(name) ? "updating" : state]++;
    const { phase, reason, startedAt, endedAt, skipped } = run;
    const waiting = phase === "swap" ? this.waitingIn(run).filter((name) => !this.active.has(name)) : [];
    const inUse = waiting.filter((name) => this.waitsFor(name) === "use");
    return { phase, reason, startedAt, endedAt, total: run.boxes.size, ...counts, inUse, skipped };
  }

  private waitingIn(run: Run): string[] {
    return [...run.boxes].filter(([, state]) => state === "waiting").map(([name]) => name);
  }

  /** Resolves once the queue does nothing by itself any more: only looks, builds and writes, not the boxes' jobs. */
  async settled(): Promise<void> {
    while (this.work.size > 0 || this.unsaved) {
      const before = this.writes;
      await Promise.all(this.work);
      await this.writes;
      // A write that failed waits for the next look.
      if (this.work.size === 0 && this.writes === before) return;
    }
    await this.writes;
  }

  /** Has the next look come in `UPDATE_LOOK_MS`, while there is something to do: a box, a write or the first read. */
  private lookLater(): void {
    if (this.next || (this.loaded && !this.unsaved && this.due().length === 0)) return;
    this.next = true;
    this.registration.later(UPDATE_LOOK_MS, () => {
      this.next = false;
      this.tick();
    });
  }

  private tick(): void {
    void this.track(
      this.load().then((there) => {
        if (!there) return this.lookLater();
        this.save();
        this.look();
      }),
    );
  }

  /** What the file said to go on with, once it is read. */
  private goOn(): void {
    if (this.wentOn || !this.open) return;
    this.wentOn = true;
    const { run } = this.state;
    if (run?.phase === "build") this.build(run.id);
    this.look();
  }

  /** The run's one image build (`BoxImage.fresh`: one under way is joined), then its boxes. */
  private build(id: string): void {
    // While the queue is on hold nothing is built; `goOn` begins it, and only once for a run.
    if (!this.wentOn || this.state.run?.id !== id || this.building === id) return;
    this.building = id;
    void this.track(
      this.options.image.fresh(IMAGE_BUILD_TIMEOUT_MS).then((built) => {
        // Ended with the plugin: the next start builds anew.
        if (this.registration.begun) return;
        this.happened((state) => {
          const { run } = state;
          if (run?.id !== id || run.phase !== "build") return state;
          const waited = new Map<string, Click>();
          // The choice of languages not read is no build that failed: each box asks again and ends for itself (B53).
          if (built.ok || built.unread === true) return { ...state, run: { ...run, phase: "swap", waited } };
          // What waited before the run goes on waiting: a week without a network ends no click, and leaves no finished image.
          const goOn = [...run.waited].filter(([name]) => run.boxes.get(name) === "waiting");
          const clicks = new Map([...state.clicks, ...goOn]);
          return { ...state, clicks, run: { ...this.buildFailed(run, built.failure), waited } };
        });
        this.look();
      }),
    );
  }

  /** Looks at the boxes that wait, one look at a time; one asked for meanwhile follows. */
  private look(): void {
    if (!this.open) return;
    this.again = true;
    if (this.looking) return;
    this.looking = true;
    void this.track(
      (async () => {
        try {
          while (this.again) {
            this.again = false;
            await this.lookOnce();
          }
        } finally {
          this.looking = false;
          this.lookLater();
        }
      })(),
    );
  }

  private async lookOnce(): Promise<void> {
    const held = new Set<string>();
    if (this.due().some((name) => this.wantCa.has(name)) && (await this.options.builtIn.caReady())) this.wantCa.clear();
    for (const name of this.due()) {
      if (this.registration.begun) return;
      if (this.active.has(name) || this.later.has(name) || this.wantCa.has(name)) continue;
      // Only a look that saves a job: whether the box is free is decided under its lock. An unreadable one gets the job.
      if (!this.forced.has(name) && (await sessionHolds(this.options.stateFolder(name)))?.kind === "inUse") {
        held.add(name);
        this.foundInUse.add(name);
      } else this.start(name);
    }
    this.held = held;
  }

  /** The boxes whose turn may be now: those a click asked for, then the run's once its image is there. */
  private due(): string[] {
    const { run, clicks } = this.state;
    return [...clicks.keys(), ...(run?.phase === "swap" ? this.waitingIn(run) : [])];
  }

  /** Starts the update of the box `name` when it still waits and there is room, without a step in between. */
  private start(name: string): void {
    const { run, clicks } = this.state;
    const click = clicks.get(name) ?? null;
    const ofRun = run?.phase === "swap" && run.boxes.get(name) === "waiting" ? run.id : null;
    if ((click === null && ofRun === null) || this.registration.begun || this.active.has(name)) return;
    const runs = [...this.active.values()].filter((update) => update.run !== null).length;
    if (this.active.size >= UPDATES_AT_ONCE || (ofRun !== null && runs >= RUN_UPDATES_AT_ONCE)) return;
    const from = ofRun !== null || click?.there === true ? "there" : "recent";
    // Refused while another job works on the box or no job is free: the next look tries again.
    if (!this.options.actions.update(name, from, this.forced.has(name)).ok) return;
    this.active.set(name, { run: ofRun, click });
    // Once: a box that waits again after this try waits as any other.
    if (this.forced.delete(name)) this.foundInUse.delete(name);
  }

  /**
   * Something was in the box when its update wanted it. One with a session is found by the looks; without one the box is
   * tried again at the next look, then every `UPDATE_TRY_AGAIN_MS`.
   */
  private tryLater(name: string): void {
    this.foundInUse.add(name);
    this.later.get(name)?.();
    this.later.set(
      name,
      this.registration.later(this.usedOnce.has(name) ? UPDATE_TRY_AGAIN_MS : UPDATE_LOOK_MS, () => this.tryNow(name)),
    );
    void this.track(
      sessionHolds(this.options.stateFolder(name)).then((held) => {
        if (held === null) return;
        this.usedOnce.delete(name);
        this.tryNow(name);
      }),
    );
    this.usedOnce.add(name);
  }

  private tryNow(name: string): void {
    this.later.get(name)?.();
    this.later.delete(name);
    this.wantCa.delete(name);
    this.look();
  }

  /** What the user asks for: it counts once it is written, and not at all when that fails. */
  private async asked(change: (state: State) => State): Promise<BoxUpdateAnswer> {
    const written = this.writes.then(async () => {
      const next = this.ending(change(this.state));
      if (next === this.state) return true;
      if (!(await this.write(next))) return false;
      // Anew on what happened meanwhile, which writes itself after this.
      this.become(this.ending(change(this.state)));
      return true;
    });
    this.writes = written;
    const ok = await written;
    if (ok) this.look();
    return ok ? { ok: true } : { ok: false, reason: this.registration.begun ? "stopping" : "notSaved" };
  }

  /** From here on `next` is what the queue knows: a force whose box doesn't wait any more as it did goes with that. */
  private become(next: State): void {
    this.state = next;
    for (const [name, wait] of this.forced) if (this.waitOf(next, name) !== wait) this.forced.delete(name);
    for (const name of this.foundInUse) if (!next.clicks.has(name) && !inRun(next, name)) this.foundInUse.delete(name);
  }

  /** What happened to a box or the build: it counts at once, and is written again until that works. */
  private happened(change: (state: State) => State): void {
    const next = this.ending(change(this.state));
    if (next === this.state) return;
    this.become(next);
    this.unsaved = true;
    this.save();
  }

  /** `state` with its run ended when none of its boxes waits any more. */
  private ending(state: State): State {
    const { run } = state;
    if (!underWay(run) || this.waitingIn(run).length > 0) return state;
    return { ...state, run: { ...run, phase: "done", endedAt: this.time() } };
  }

  private save(): void {
    if (!this.unsaved) return;
    this.writes = this.writes.then(async () => {
      if (!this.unsaved) return;
      this.unsaved = false;
      if (await this.write(this.state)) return;
      this.unsaved = true;
      this.lookLater();
    });
  }

  private async write(state: State): Promise<boolean> {
    try {
      await this.options.data.write(this.path, stateText(state), 0o600);
      return true;
    } catch (error) {
      if (!this.registration.begun)
        this.options.log(
          logLine`box updates: the queue could not be written (${outside(errorCode(error) ?? "error")})`,
        );
      return false;
    }
  }

  /** Reads the file, once; false while it can't be read, and then the next call reads it again. Never throws. */
  private load(): Promise<boolean> {
    this.loading ??= this.read().then((there) => {
      if (!there) this.loading = null;
      // Also when an earlier read failed, whoever asked for this one.
      else this.goOn();
      return there;
    });
    return this.loading;
  }

  private async read(): Promise<boolean> {
    const { log } = this.options;
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return (this.loaded = true);
      log(logLine`box updates: the queue could not be read (${outside(errorCode(error) ?? "error")})`);
      return false;
    }
    try {
      const { state, whole } = parseState(text);
      // A run whose waiting boxes were all left out has ended.
      this.state = this.ending(state);
      if (!whole)
        log(logLine`box updates: the queue's file has something this version doesn't know, which is left out`);
    } catch {
      log(logLine`box updates: the queue's file is not one, so no box waits any more`);
      return (this.loaded = true);
    }
    return (this.loaded = true);
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.work.add(work);
    return work.finally(() => this.work.delete(work));
  }

  private get path(): string {
    return join(this.options.data.dir, UPDATES_FILE);
  }

  private time(): string {
    return new Date(this.now()).toISOString();
  }
}
