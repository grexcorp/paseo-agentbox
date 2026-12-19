import type { BoxAction, BoxJob } from "../shared/box-actions";
import { boxesForProjects, boxNameOf, type Box } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import type { Known, KnownState } from "./known";

/*
 * A box's one state: its dot and its word, decided here from the box list (and the actions this tab sent) and nowhere
 * else. The Boxes tab's rows (`boxesView`) and the Connections tab's projects (`connectionsModel`, its list and map)
 * take it from here, so a box shows the same dot and word on both tabs, also while the list loads (being read on
 * both) or can't be read (unreadable on both).
 */

export type Dot = "on" | "off" | "bad" | "busy";

/** A box's state line: its word with its dot. */
export interface BoxLine {
  word: string;
  dot: Dot;
}

/** A project's box: the name it acts on, its box, the action under way, and its state line or else its hint. */
export type ProjectBox = {
  /** The box name: its folder name, when that is a box name that names one box of one project; else null. */
  name: string | null;
  box: Box | null;
  busy: BoxAction | null;
} & ({ line: BoxLine; hint: null } | { line: null; hint: string });

/** The box list as each box's state. */
export interface BoxesRead {
  /** In the projects' order. */
  projects: ProjectBox[];
  /** The boxes no project maps to, in the list's order. */
  others: Box[];
  /** The action under way at a box name: a job of the list, else one this tab sent; null when none is. */
  busy: (name: string) => BoxAction | null;
}

/** The actions this tab sent, by box name, that the list does not show yet. */
export type Pending = ReadonlyMap<string, BoxAction>;

const NO_PENDING: Pending = new Map();

/** Whether a job is under way as the list read at `checkedAt` sees it: until a read that began after it ended. */
export function underWay(job: BoxJob, checkedAt: string): boolean {
  if (job.state === "running" || job.endedAt === null) return true;
  return Date.parse(job.endedAt) >= Date.parse(checkedAt);
}

/** A box's state line: the action under way, else the box's state; null without a box and with nothing under way. */
export function boxLine(box: Box | null, busy: BoxAction | null): BoxLine | null {
  if (busy !== null) return { word: BOX_TEXTS.underWay[busy], dot: "busy" };
  if (box === null) return null;
  if (box.state === "running") return { word: BOX_TEXTS.running, dot: "on" };
  return box.state === "dead" ? { word: BOX_TEXTS.broken, dot: "bad" } : { word: BOX_TEXTS.stopped, dot: "off" };
}

/** How far the box list is known: `none` when the host has no box overview. */
export function boxListState(answer: Known<BoxesResult>): KnownState | "none" {
  if (answer.state !== "read") return answer.state;
  return answer.value.available ? "read" : "none";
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
  // The first job of each name, as a walk with `find` would meet it: one map, not a walk per box.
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
      return { name: null, box: null, busy: null, line: null, hint };
    }
    const now = busy(name);
    const line = boxLine(box, now);
    return line === null
      ? { name, box, busy: now, line: null, hint: BOX_TEXTS.noBox }
      : { name, box, busy: now, line, hint: null };
  });
  return { state: "read", value: { projects: states, others: overview.unmatched, busy } };
}
