import type { BoxAction, BoxJob, BoxJobAction } from "../shared/box-actions";
import type { BoxNotUpdatable, BoxUpdateFailure, BoxUpdatesView } from "../shared/box-updates";
import { boxesForProjects, boxNameOf, type Box } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import type { Known, KnownState } from "./known";

/*
 * A box's one state: its dot and its word, and how it is with its updates (`BoxUpdate`), decided here from the box list
 * (and the actions this tab sent) and nowhere else. The Boxes tab's rows (`boxesView`) and the Connections tab's
 * projects (`connectionsModel`, its list and map) take it from here, so a box shows the same dot and word on both tabs,
 * also while the list loads (being read on both) or can't be read (unreadable on both).
 */

export type Dot = "on" | "off" | "bad" | "busy";

/** A box's state line: its word with its dot. */
export interface BoxLine {
  word: string;
  dot: Dot;
}

/** A project's box: the name it acts on, its box, and its state line or else its hint. */
export type ProjectBox = {
  /** The box name: its folder name, when that is a box name that names one box of one project; else null. */
  name: string | null;
  box: Box | null;
} & ({ line: BoxLine; hint: null } | { line: null; hint: string });

/**
 * How a box is with its updates (B40): it waits for one, and for what (null: asked just now, not in the list yet); it
 * can't be updated as it is now; its last one failed; one is there; or it is up to date. Whichever it is, `failure` is
 * its last update's, until one succeeds.
 */
export type BoxUpdate = { failure: BoxUpdateFailure | null } & (
  | { kind: "waiting"; for: BoxUpdatesView["waiting"][number]["for"] | null }
  | { kind: "cannot"; why: BoxNotUpdatable }
  | { kind: "failed"; failure: BoxUpdateFailure }
  | { kind: "available" }
  | { kind: "current" }
);

/** The box list as each box's state. */
export interface BoxesRead {
  /** In the projects' order. */
  projects: ProjectBox[];
  /** The boxes no project maps to, in the list's order. */
  others: Box[];
  /** The first job of each name in the list, as a walk with `find` would meet it: the one a row tells of. */
  jobs: ReadonlyMap<string, BoxJob>;
  /** The action under way at a box name: its job (`jobs`) while under way, else one this tab sent; null when none is. */
  busy: (name: string) => BoxJobAction | null;
  /** How a box is with its updates. */
  update: (box: Box) => BoxUpdate;
  /** When the list was read, as the server wrote it. */
  checkedAt: string;
}

/** The actions this tab sent, by box name, that the list does not show yet. */
export type Pending = ReadonlyMap<string, BoxAction>;

const NO_PENDING: Pending = new Map();
const NONE_ASKED: ReadonlySet<string> = new Set();

/** Whether what ended at `at` is still under way as the list read at `checkedAt` sees it: until a read that began after. */
const notReadSince = (at: string, checkedAt: string): boolean => Date.parse(at) >= Date.parse(checkedAt);

/** Whether a job is under way as the list read at `checkedAt` sees it. */
function underWay(job: BoxJob, checkedAt: string): boolean {
  return job.state === "running" || job.endedAt === null || notReadSince(job.endedAt, checkedAt);
}

/** The updates that failed and are still under way as the list sees them: they are no job in it any more. */
function failedSince({ updates, checkedAt }: BoxesResult): string[] {
  return (updates?.failures ?? []).flatMap(({ name, at }) => (notReadSince(at, checkedAt) ? [name] : []));
}

/** The names with a job under way in the list. */
export function underWayNames(list: BoxesResult): string[] {
  return [...list.jobs.filter((job) => underWay(job, list.checkedAt)).map((job) => job.name), ...failedSince(list)];
}

/** How a job ended, for its notice; null while it runs. */
export function jobEnded(job: BoxJob): Exclude<BoxJob["state"], "running"> | null {
  return job.state === "running" ? null : job.state;
}

/** Whether a box runs, by its own state (an action under way aside): its row offers *Start* or *Stop* by it. */
export function boxRuns(box: Box): boolean {
  return box.state === "running";
}

/** Whether a box runs without a network, as the last start found it: its word, and its row's notice, say so from here. */
export function boxNoNetwork(box: Box): boolean {
  return boxRuns(box) && box.noNetwork === true;
}

/** Whether *Update All* is under way: it builds its image or has boxes left. */
export function runUnderWay(
  run: BoxUpdatesView["run"],
): run is NonNullable<BoxUpdatesView["run"]> & { phase: "build" | "swap" } {
  return run !== null && (run.phase === "build" || run.phase === "swap");
}

/**
 * Whether an update moves by itself right now: not while boxes only wait until nothing runs in them, or while the queue
 * is on hold.
 */
export function updatesMove(updates: BoxUpdatesView | null): boolean {
  if (updates === null) return false;
  return updates.run?.phase === "build" || updates.waiting.some(({ for: what }) => what === "turn" || what === "build");
}

/** Whether *Update All* moves by itself right now, whatever the boxes do that wait by a click of their own. */
export function runMoves({ run, waiting }: BoxUpdatesView): boolean {
  if (!runUnderWay(run)) return false;
  if (run.phase === "build" || run.updating > 0) return true;
  return run.waiting > run.inUse.length && !waiting.some(({ for: what }) => what === "settings");
}

/** The updates of an answer, and when the server read them. */
interface UpdatesRead {
  updates: BoxUpdatesView | null;
  checkedAt: string;
}

/** The updates of an answer, also of one without a box list; null while there is no answer. */
export function updatesRead(answer: Known<BoxesResult>): UpdatesRead | null {
  if (answer.state !== "read") return null;
  const { updates, checkedAt } = answer.value;
  return { updates, checkedAt };
}

/**
 * How each box is with its updates: its row's line, its button and what the opened row says all come from here. A box
 * that waits again after a failure waits; one being updated is up to date as far as its row says more than that.
 * `asked`: the boxes this tab just asked to update.
 */
function updateStates(
  updates: BoxUpdatesView | null,
  busy: BoxesRead["busy"],
  asked: ReadonlySet<string>,
): BoxesRead["update"] {
  const waiting = new Map(updates?.waiting.map((entry) => [entry.name, entry.for]));
  const cannot = new Map(updates?.cannot.map((entry) => [entry.name, entry.why]));
  const failures = new Map(updates?.failures.map((failure) => [failure.name, failure]));
  return ({ name, imageCurrent }) => {
    const failure = failures.get(name) ?? null;
    if (busy(name) === "update") return { kind: "current", failure };
    const waits = waiting.get(name) ?? null;
    if (waits !== null || asked.has(name)) return { kind: "waiting", for: waits, failure };
    const why = cannot.get(name);
    if (why !== undefined) return { kind: "cannot", why, failure };
    if (failure !== null) return { kind: "failed", failure };
    return { kind: imageCurrent ? "current" : "available", failure };
  };
}

/** The states Podman reports that the row's own word says as well: a box that runs, and one that was stopped or never ran. */
const PLAIN_STATES: ReadonlySet<string> = new Set(["running", "exited", "stopped", "created"]);

/** A box's own state as Podman reports it, for the opened row; null where the row's word says it (`PLAIN_STATES`). */
export function boxStateFact(box: Box): string | null {
  return PLAIN_STATES.has(box.state) ? null : box.state;
}

/** A box's state line: the action under way, else the box's state; null without a box and with nothing under way. */
export function boxLine(box: Box | null, busy: BoxJobAction | null): BoxLine | null {
  if (busy !== null) return { word: BOX_TEXTS.underWay[busy], dot: "busy" };
  if (box === null) return null;
  if (boxNoNetwork(box)) return { word: BOX_TEXTS.noNetwork, dot: "bad" };
  if (boxRuns(box)) return { word: BOX_TEXTS.running, dot: "on" };
  return box.state === "dead" ? { word: BOX_TEXTS.broken, dot: "bad" } : { word: BOX_TEXTS.stopped, dot: "off" };
}

/** "3 running · 2 stopped", with those not working when there are any; the Boxes tab's and the overview's counts. */
export function boxCounts(boxes: readonly Box[]): string {
  if (boxes.length === 0) return BOX_TEXTS.noBoxes;
  const running = boxes.filter((b) => boxLine(b, null)?.dot === "on").length;
  const broken = boxes.filter((b) => boxLine(b, null)?.dot === "bad").length;
  return BOX_TEXTS.counts(running, boxes.length - running - broken, broken);
}

/**
 * How far the box list is known: `none` when the host has no box overview, as Podman did not answer. While it is `none`
 * or `failed` the projects' rows say that their box's state is not known, and the setup says why (`setupView`).
 */
export function boxListState(answer: Known<BoxesResult>): KnownState | "none" {
  if (answer.state !== "read") return answer.state;
  return answer.value.available ? "read" : "none";
}

/**
 * Each box's state from the box list, the actions this tab sent and the boxes it asked to update: being read while the
 * list loads, unreadable when it can't be read or the host has no box overview.
 */
export function boxStates(
  projects: ReadonlyArray<{ id: string; rootPath: string }>,
  answer: Known<BoxesResult>,
  pending: Pending = NO_PENDING,
  asked: ReadonlySet<string> = NONE_ASKED,
): Known<BoxesRead> {
  if (answer.state === "reading") return { state: "reading" };
  if (answer.state === "failed" || !answer.value.available) return { state: "failed" };
  const { boxes, jobs, updates, checkedAt } = answer.value;
  const failed = new Set(failedSince(answer.value));
  // One map, not a walk per box.
  const byName = new Map<string, BoxJob>();
  for (const job of jobs) if (!byName.has(job.name)) byName.set(job.name, job);
  const busy = (name: string): BoxJobAction | null => {
    const job = byName.get(name);
    if (job && underWay(job, checkedAt)) return job.action;
    if (failed.has(name)) return "update";
    return pending.get(name) ?? null;
  };
  const overview = boxesForProjects(projects, boxes);
  const states = overview.projects.map(({ match }, index): ProjectBox => {
    const box = match.kind === "box" ? match.box : null;
    const name = box?.name ?? (match.kind === "none" ? boxNameOf(projects[index]!.rootPath) : null);
    if (name === null) {
      const hint = match.kind === "ambiguous" ? BOX_TEXTS.ambiguous : BOX_TEXTS.noName;
      return { name: null, box: null, line: null, hint };
    }
    const line = boxLine(box, busy(name));
    return line === null ? { name, box, line: null, hint: BOX_TEXTS.noBox } : { name, box, line, hint: null };
  });
  const update = updateStates(updates, busy, asked);
  return {
    state: "read",
    value: { projects: states, others: overview.unmatched, jobs: byName, busy, update, checkedAt },
  };
}
