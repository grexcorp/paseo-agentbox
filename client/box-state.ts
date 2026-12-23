import type { BoxAction, BoxJob } from "../shared/box-actions";
import { boxesForProjects, boxNameOf, type Box } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import type { Known, KnownState } from "./known";

/*
 * A box's one state: its dot and its word, and whether its image is old (`boxUpdate`), decided here from the box list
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

/** The box list as each box's state. */
export interface BoxesRead {
  /** In the projects' order. */
  projects: ProjectBox[];
  /** The boxes no project maps to, in the list's order. */
  others: Box[];
  /** The first job of each name in the list, as a walk with `find` would meet it: the one a row tells of. */
  jobs: ReadonlyMap<string, BoxJob>;
  /** The action under way at a box name: its job (`jobs`) while under way, else one this tab sent; null when none is. */
  busy: (name: string) => BoxAction | null;
  /** When the list was read, as the server wrote it. */
  checkedAt: string;
}

/** The actions this tab sent, by box name, that the list does not show yet. */
export type Pending = ReadonlyMap<string, BoxAction>;

const NO_PENDING: Pending = new Map();

/** Whether a job is under way as the list read at `checkedAt` sees it: until a read that began after it ended. */
function underWay(job: BoxJob, checkedAt: string): boolean {
  if (job.state === "running" || job.endedAt === null) return true;
  return Date.parse(job.endedAt) >= Date.parse(checkedAt);
}

/** The names with a job under way in the list. */
export function underWayNames(list: BoxesResult): string[] {
  return list.jobs.filter((job) => underWay(job, list.checkedAt)).map((job) => job.name);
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

/**
 * Whether a box runs an older image than this plugin version builds: its row's line and what the opened row says to do
 * both come from here, so neither reads the box list's field on its own.
 */
export function boxUpdate(box: Box): boolean {
  return !box.imageCurrent;
}

/** The states Podman reports that the row's own word says as well: a box that runs, and one that was stopped or never ran. */
const PLAIN_STATES: ReadonlySet<string> = new Set(["running", "exited", "stopped", "created"]);

/** A box's own state as Podman reports it, for the opened row; null where the row's word says it (`PLAIN_STATES`). */
export function boxStateFact(box: Box): string | null {
  return PLAIN_STATES.has(box.state) ? null : box.state;
}

/** A box's state line: the action under way, else the box's state; null without a box and with nothing under way. */
export function boxLine(box: Box | null, busy: BoxAction | null): BoxLine | null {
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

/** How far the box list is known: `none` when the host has no box overview. */
export function boxListState(answer: Known<BoxesResult>): KnownState | "none" {
  if (answer.state !== "read") return answer.state;
  return answer.value.available ? "read" : "none";
}

/**
 * Whether the host shows no box overview: the list can't be read, or Podman did not answer. The projects' rows say
 * their box state is unknown and the setup's step for Podman says why (`setupView`), from this one rule.
 */
export function noBoxOverview(answer: Known<BoxesResult>): boolean {
  const state = boxListState(answer);
  return state === "failed" || state === "none";
}

/**
 * Each box's state from the box list and the actions this tab sent: being read while the list loads, unreadable when
 * it can't be read or the host has no box overview.
 */
export function boxStates(
  projects: ReadonlyArray<{ id: string; rootPath: string }>,
  answer: Known<BoxesResult>,
  pending: Pending = NO_PENDING,
): Known<BoxesRead> {
  if (answer.state === "reading") return { state: "reading" };
  if (answer.state === "failed" || !answer.value.available) return { state: "failed" };
  const { boxes, jobs, checkedAt } = answer.value;
  // One map, not a walk per box.
  const byName = new Map<string, BoxJob>();
  for (const job of jobs) if (!byName.has(job.name)) byName.set(job.name, job);
  const busy = (name: string): BoxAction | null => {
    const job = byName.get(name);
    if (job && underWay(job, checkedAt)) return job.action;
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
  return { state: "read", value: { projects: states, others: overview.unmatched, jobs: byName, busy, checkedAt } };
}
