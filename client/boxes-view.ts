import { entryLabel, NOT_GRANTED } from "../shared/assignment";
import {
  boxActionArgv,
  NO_BOX,
  STANDARD_ARG,
  type BoxAction,
  type BoxActionAnswer,
  type BoxActionInput,
  type BoxJob,
} from "../shared/box-actions";
import { boxKey, groupsOf, OTHER_SECTION, projectKey, type BoxGroups } from "../shared/box-groups";
import type { BoxProfile } from "../shared/box-profiles";
import {
  BOX_NAME_PATTERN,
  boxNameOf,
  MEMORY_SIZES,
  PROFILE_NAME_PATTERN,
  safePreview,
  STANDARD_MEMORY,
  type Box,
  type MemorySize,
} from "../shared/boxes";
import type { ClaudeStatus } from "../shared/claude-rpc";
import type { PreviewBase } from "../shared/preview-base";
import { chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import type { BoxesResult, ProjectStatus } from "../shared/rpc";
import type { ResetOffer } from "./settings-update";
import { BOX_TEXTS, type CallRefusalReason } from "./boxes-texts";
import { accountViews, type AccountView, type MeterView } from "./claude-view";
import { clock } from "./clock";
import { count } from "./count";
import type { ButtonKind } from "./colors";
import { SUMMARY_TEXTS, titleCase } from "./ui-texts";
import type { Known } from "./known";
import {
  boxLine,
  boxListState,
  boxRuns,
  boxStateFact,
  boxStates,
  jobEnded,
  underWayNames,
  type BoxesRead,
  type BoxLine,
} from "./box-state";

/*
 * What the Boxes tab shows and what it may send, worked out without React, so the tests read it as
 * the owner does. Everything from the box list is shown as plain text; a preview only as an address
 * `safePreview` keeps. The only requests the tab sends are the `TabRequest`s made here: an action
 * and a box name of the box name pattern, `data: true` only from the delete dialog's option, and a
 * profile or memory size only from a change dialog, for a choice the row's select offers. Own
 * groups only sort the rows into sections: no request takes anything from them.
 */

declare const madeHere: unique symbol;
/** A request for the action call; only this module makes one, and the screen sends nothing else. */
export type TabRequest = Readonly<BoxActionInput> & { readonly [madeHere]: true };

/**
 * The one maker of requests: `{ action, name }`, with `data: true` for a delete with its data, or
 * with `profile` or `memory` for a change; frozen, or null for any the daemon's builder
 * (`boxActionArgv`) refuses, by its rules alone.
 */
function request(input: BoxActionInput): TabRequest | null {
  const copy = { ...input };
  return boxActionArgv(copy).ok ? (Object.freeze(copy) as TabRequest) : null;
}

/** A refused action call, kept by the screen per box name until the next action from that row. */
export interface CallRefusal {
  /** Tells refusals apart, so closing one does not close the next. */
  id: number;
  reason: CallRefusalReason;
  /** Only when the call itself failed: its error, behind "Details". */
  details: string | null;
}

/** What the screen keeps between answers. */
export interface TabState {
  /** Actions sent whose job the boxes answer does not show yet, by box name. */
  pending: ReadonlyMap<string, BoxAction>;
  /** The latest refused call per box name. */
  refusals: ReadonlyMap<string, CallRefusal>;
  /** Keys of the notices closed with ✕. */
  dismissed: ReadonlySet<string>;
}

export const NO_TAB_STATE: TabState = { pending: new Map(), refusals: new Map(), dismissed: new Set() };

/** The refusal an action call's answer (or its error) stands for, or null when the job started. */
export function refusalOf(result: BoxActionAnswer | Error, id: number): CallRefusal | null {
  if (result instanceof Error) return { id, reason: "error", details: result.message };
  return result.ok ? null : { id, reason: result.reason, details: null };
}

/** How often the list is read: every 2 s while a job runs or its end is not in the list yet, else every minute. */
export const POLL_FAST_MS = 2_000;
export const POLL_MS = 60_000;

export function pollMs(answer: Known<BoxesResult>, tab: TabState): number {
  if (tab.pending.size > 0) return POLL_FAST_MS;
  if (answer.state !== "read") return POLL_MS;
  if (answer.value.image?.job?.state === "running") return POLL_FAST_MS;
  return underWayNames(answer.value).length > 0 ? POLL_FAST_MS : POLL_MS;
}

/** The box image line of the built-in Podman way, under the top line. */
export interface ImageLineView {
  label: string;
  hint: string;
  tone: "neutral" | "warning" | "danger";
  /** Opens the build dialog; disabled while a build runs or its call is under way. */
  button: { label: string; disabled: boolean };
}

/**
 * The image line: only with a box list read and an image line in it (built-in mode with Podman there). While a build
 * runs or its call is under way (`sent`) it says so and its button is disabled; a failed build says why in plain words
 * by its fixed reason; else whether the image boxes start from is built, and that it holds this computer's own
 * additions when the daemon names an own Containerfile.
 */
export function imageLine(answer: Known<BoxesResult>, sent: boolean): ImageLineView | null {
  if (answer.state !== "read" || boxListState(answer) !== "read" || answer.value.image === null) return null;
  const { present, own, job } = answer.value.image;
  const words = BOX_TEXTS.image;
  const withOwn = (hint: string) => (own ? `${hint} ${words.own}` : hint);
  const label = words.label;
  if (sent || job?.state === "running") {
    return { label, hint: words.building, tone: "neutral", button: { label: words.buildingButton, disabled: true } };
  }
  const button: ImageLineView["button"] = { label: present === true ? words.buildAgain : words.build, disabled: false };
  if (job?.state === "failed" && job.reason !== null) {
    return { label, hint: words.failed[job.reason], tone: "danger", button };
  }
  if (present === true) return { label, hint: withOwn(words.present), tone: "neutral", button };
  return { label, hint: withOwn(present === false ? words.missing : words.unknown), tone: "warning", button };
}

/**
 * The build dialog: what the build does and about how long it takes, then Cancel or Build Image; with an own
 * Containerfile (`own`) also that it builds this computer's additions on top.
 */
export function imageBuildDialog(own = false): { title: string; text: string; confirm: string } {
  const { what, ownWhat } = BOX_TEXTS.image;
  return { title: BOX_TEXTS.image.title, text: own ? `${what} ${ownWhat}` : what, confirm: BOX_TEXTS.image.confirm };
}

export interface RowNotice {
  /** For closing it with ✕. */
  key: string;
  tone: "success" | "warning" | "danger";
  text: string;
  /** A fixed technical reason, shown only behind "Details". */
  details: string | null;
}

export interface MainButton {
  label: string;
  kind: ButtonKind;
  /** Null while a job runs: then the button is disabled and says what the job does. */
  request: TabRequest | null;
}

export interface MoreView {
  facts: Array<{ label: string; value: string }>;
  /** Opens the Set Up Again dialog; null without a box. */
  setUp: { label: string; disabled: boolean } | null;
  /** Opens the Delete dialog; null without a box and always for the shared box. */
  remove: { label: string; disabled: boolean } | null;
  /** Instead of Delete for the shared box. */
  sharedNote: string | null;
  setUpLine: string | null;
  /** Profile and memory; null unless the box is one the actions take, not the shared box, and the profile list came. */
  choices: BoxChoices | null;
}

/** A select of More: its value is the box's, until the list shows a change. */
export interface ChoiceView {
  label: string;
  /** The option of the box's current value. */
  value: string;
  options: Array<{ label: string; value: string }>;
  /** About the current value; null when there is nothing to say. */
  hint: string | null;
  /** With a role, or while a job runs or was sent. */
  disabled: boolean;
}

export interface BoxChoices {
  profile: ChoiceView;
  /** Behind "Advanced". */
  memory: ChoiceView;
  /** "Set by your admin." for a box with a role; else null. */
  note: string | null;
}

export interface BoxRow {
  /** The project's ID, or `box:NAME` for a box no project maps to (`box:NAME/2` and on for a name the list has twice). */
  key: string;
  /** The row's key in the groups (`box:NAME` or `project:ID`, see `shared/box-groups.ts`); null without one. */
  group: string | null;
  /** More's button that moves the row to a group; null while the groups cannot be changed, or without a key. */
  move: string | null;
  projectId: string | null;
  title: string;
  /** The box name the row acts on; null when there is none to act on. */
  name: string | null;
  /** The state line with its dot (`boxLine`); null without a box and with nothing under way. */
  state: BoxLine | null;
  hint: string | null;
  /** An address `safePreview` keeps at the answer's base, to open only while the box reads as running; else null. */
  preview: PreviewLink | null;
  main: MainButton | null;
  notices: RowNotice[];
  more: MoreView;
}

/** A section of the list: a group, the rows in no group, or without groups "Projects" and "Other boxes". */
export interface Section {
  /** With groups, a group's ID or `other`, for collapsing; null for the two sections without groups. */
  id: string | null;
  title: string;
  /** With groups, the number of rows, shown with the title; else null. */
  count: number | null;
  /** Collapsed on this device: the rows are not drawn. */
  collapsed: boolean;
  rows: BoxRow[];
  /** What the section says without rows; null when it is left out then. */
  empty: { label: string; hint: string | null } | null;
}

/** The owner's groups as the tab has them, and the sections collapsed on this device. */
export interface GroupsState {
  /**
   * The saved document: not readable when it is invalid (then `clear` holds the offer to clear it) or when its read
   * failed (the groups may be fine and are read again, never cleared).
   */
  saved: Known<BoxGroups>;
  /** The offer to clear the saved groups (`resetOffered`: only while they are invalid), else null; opaque here. */
  clear: ResetOffer | null;
  collapsed: ReadonlySet<string>;
}

export const NO_GROUPS_STATE: GroupsState = { saved: { state: "reading" }, clear: null, collapsed: new Set() };

/**
 * The dialog the tab keeps open: the Clear Groups dialog only while the offer to clear the groups holds, so once it
 * is gone (the groups cleared, read again or written by another app) the dialog is dropped, also when it unmounted
 * during its own reset and never closed itself, and it never reopens unasked when the groups turn invalid later.
 * Any other dialog stays.
 */
export function dialogShown<D extends { kind: string }>(dialog: D | null, clear: ResetOffer | null): D | null {
  return dialog?.kind === "clearGroups" && clear === null ? null : dialog;
}

export interface BoxesView {
  /** Instead of box data, when the host has no box overview. */
  note: string | null;
  /**
   * The line about the hardened starter, with the danger tone when nothing starts; null without a starter or before
   * the first answer.
   */
  starter: { text: string; hint: string; tone: "neutral" | "danger" } | null;
  /** "3 running · 2 stopped"; null without box data. */
  counts: string | null;
  /** When the list was read, in the reader's time. */
  updated: string | null;
  /** Entries of the list left out, as a quiet note; null when none were. */
  skipped: string | null;
  /** Whether New Box is offered: only with box data. */
  canCreate: boolean;
  /** One per project, in the order given. */
  projects: BoxRow[];
  /** Boxes no project maps to, in the order of the list, then names only a job or a refusal knows. */
  others: BoxRow[];
  /** The rows of `projects` and `others`, each once, in sections. */
  sections: Section[];
  /** "New Group…" or "Edit Groups…"; null while the groups cannot be changed. */
  groupsButton: string | null;
  /**
   * One plain notice when the saved groups cannot be read: with the button that clears them exactly when the tab
   * holds an offer to clear them (`GroupsState.clear`), with the one that reads them again when their read failed;
   * else null.
   */
  groupsNotice: { text: string; clear: string } | { text: string; reload: string } | null;
  pollMs: number;
}

export interface TabProject {
  id: string;
  rootPath: string;
  title: string;
}

/** A preview to open: the address, and the preview base of the boxes answer it came with (`shared/preview-base.ts`). */
export interface PreviewLink {
  address: string;
  base: PreviewBase;
}

/**
 * Opens a box's preview with `open` (Paseo's `openExternalUrl`), only as the address
 * `safePreview` gives right now at its base, whatever was checked before. Gives what `open` gave,
 * or null when it opened nothing.
 */
export function openPreview<T>(link: PreviewLink | null, open: (url: string) => T): T | null {
  const url = link === null ? null : safePreview(link.address, link.base);
  return url === null ? null : open(url);
}

/** How a box is named in texts: its name, or "Shared box" for `none`. */
const called = (name: string) => (name === NO_BOX ? BOX_TEXTS.shared : name);

/** What the row knows about the box's latest job and the latest refused call. */
interface Activity {
  /** The action under way, from a job or a request sent. */
  busy: BoxAction | null;
  notices: RowNotice[];
}

function activityOf(
  name: string,
  read: BoxesRead,
  tab: TabState,
  atProject: boolean,
  attachmentsOld: ReadonlySet<string>,
): Activity {
  const notices: RowNotice[] = [];
  const refusal = tab.refusals.get(name);
  if (refusal) {
    notices.push({
      key: `call:${name}:${refusal.id}`,
      tone: "danger",
      text: BOX_TEXTS.refusals[refusal.reason](called(name)),
      details: refusal.details,
    });
  }
  const busy = read.busy(name);
  if (busy !== null) return { busy, notices: [] };
  const job = read.jobs.get(name);
  if (job) {
    const key = `job:${name}:${job.startedAt}`;
    const verb = BOX_TEXTS.verbs[job.action];
    const ended = jobEnded(job);
    if (ended === "inUse") notices.push({ key, tone: "warning", text: BOX_TEXTS.inUse(called(name)), details: null });
    if (ended === "refused")
      notices.push({ key, tone: "danger", text: BOX_TEXTS.couldNot(verb, called(name)), details: null });
    if (ended === "failed")
      notices.push({ key, tone: "danger", text: BOX_TEXTS.couldNot(verb, called(name)), details: job.reason });
    if (ended === "done" && job.action === "new" && !atProject) {
      notices.push({ key, tone: "success", text: BOX_TEXTS.ready(called(name)), details: null });
    }
  }
  if (attachmentsOld.has(name))
    notices.push({
      key: `attachments:${name}`,
      tone: "warning",
      text: BOX_TEXTS.attachmentsOld(called(name)),
      details: null,
    });
  return { busy: null, notices: notices.filter((n) => !tab.dismissed.has(n.key)) };
}

const NO_MORE: MoreView = { facts: [], setUp: null, remove: null, sharedNote: null, setUpLine: null, choices: null };

/**
 * The selects for a box, with the box's values; a value no box list could hold reads as Standard.
 * The profile select's value for Standard is `STANDARD_ARG`, never a profile name; a request says null.
 */
function choicesOf(box: Box, profiles: readonly BoxProfile[], disabled: boolean): BoxChoices {
  const offered = new Map<string, BoxProfile>();
  for (const p of profiles) if (PROFILE_NAME_PATTERN.test(p.name) && !offered.has(p.name)) offered.set(p.name, p);
  const options = [
    { label: BOX_TEXTS.standard, value: STANDARD_ARG },
    ...[...offered.values()].map((p) => ({ label: p.title, value: p.name })),
  ];
  const current = typeof box.profile === "string" && PROFILE_NAME_PATTERN.test(box.profile) ? box.profile : null;
  let hint: string | null = BOX_TEXTS.standardAbout;
  if (current !== null) {
    const known = offered.get(current);
    // A profile the list does not offer any more is its own option, so the select shows the truth.
    if (!known) options.push({ label: current, value: current });
    hint = known ? known.about || null : BOX_TEXTS.notOffered;
  }
  const memory = MEMORY_SIZES.find((size) => size === box.memory) ?? STANDARD_MEMORY;
  const locked = box.role !== null;
  return {
    profile: { label: BOX_TEXTS.profile, value: current ?? STANDARD_ARG, options, hint, disabled: disabled || locked },
    memory: {
      label: BOX_TEXTS.memory,
      value: memory,
      options: MEMORY_SIZES.map((size) => ({ label: BOX_TEXTS.memoryOption(size), value: size })),
      hint: BOX_TEXTS.memoryHint,
      disabled: disabled || locked,
    },
    note: locked ? BOX_TEXTS.byAdmin : null,
  };
}

/** Where a row goes in the groups: its key, and More's Move button. */
type Place = Pick<BoxRow, "group" | "move">;

/** A row for the box name `name`, with its box from the list or none, and its hint (`boxStates`'s at a project). */
function boxRow(
  base: Place & { key: string; projectId: string | null; title: string; rootPath: string | null; hint: string | null },
  name: string,
  box: Box | null,
  activity: Activity,
  profiles: readonly BoxProfile[] | null,
  previewBase: PreviewBase,
): BoxRow {
  const actionable = BOX_NAME_PATTERN.test(name);
  const busy = activity.busy;
  const facts: MoreView["facts"] = [];
  if (base.rootPath !== null) facts.push({ label: BOX_TEXTS.facts.folder, value: base.rootPath });
  facts.push({ label: BOX_TEXTS.facts.name, value: name });
  const state = boxLine(box, busy);
  let main: MainButton | null = null;
  let preview: PreviewLink | null = null;
  let more: MoreView = { ...NO_MORE, facts };
  if (box) {
    if (box.role !== null) facts.push({ label: BOX_TEXTS.facts.role, value: box.role });
    facts.push({
      label: BOX_TEXTS.facts.version,
      value: box.imageCurrent ? BOX_TEXTS.upToDate : BOX_TEXTS.updateAvailable,
    });
    const safe = safePreview(box.preview, previewBase);
    if (safe !== null) facts.push({ label: BOX_TEXTS.facts.preview, value: safe });
    facts.push({ label: BOX_TEXTS.facts.state, value: boxStateFact(box) });
    const running = boxRuns(box);
    if (busy === null && running && safe !== null) preview = { address: safe, base: previewBase };
    const next = request({ action: running ? "stop" : "start", name });
    if (next !== null)
      main = {
        label: running ? BOX_TEXTS.stop : BOX_TEXTS.start,
        kind: running ? "default" : "primary",
        request: next,
      };
    if (actionable) {
      const disabled = busy !== null;
      more = {
        facts,
        setUp: { label: BOX_TEXTS.setUp, disabled },
        remove: name === NO_BOX ? null : { label: BOX_TEXTS.remove, disabled },
        sharedNote: name === NO_BOX ? BOX_TEXTS.sharedNoDelete : null,
        setUpLine: BOX_TEXTS.setUpLine(BOX_TEXTS.setUpWhat),
        choices: name === NO_BOX || profiles === null ? null : choicesOf(box, profiles, disabled),
      };
    }
  } else if (base.projectId !== null) {
    // The project by its id: the built-in way makes the box for exactly this project's folder.
    const create = request({ action: "new", name, project: base.projectId });
    if (create !== null) main = { label: BOX_TEXTS.create, kind: "primary", request: create };
  }
  if (busy !== null) {
    main = { label: titleCase(BOX_TEXTS.underWay[busy]), kind: "default", request: null };
    preview = null;
  }
  return { ...base, name: actionable ? name : null, state, preview, main, notices: activity.notices, more };
}

function countsOf(boxes: readonly Box[]): string {
  if (boxes.length === 0) return BOX_TEXTS.noBoxes;
  const running = boxes.filter(boxRuns).length;
  const broken = boxes.filter((b) => boxLine(b, null)?.dot === "bad").length;
  return BOX_TEXTS.counts(running, boxes.length - running - broken, broken);
}

function updatedOf(checkedAt: string, now: number): string | null {
  const at = Date.parse(checkedAt);
  return Number.isNaN(at) ? null : SUMMARY_TEXTS.updated(clock(at, now));
}

/**
 * Each project's key in the groups: `box:NAME` when its folder name is a box name no other project
 * has and the box list does not have twice (then it is the key of its box too), else `project:ID`,
 * as for every project whose box is ambiguous. Taken from the projects and the names the list has
 * twice alone, so a project keeps its group while the box list cannot be read.
 */
function projectKeys(projects: readonly TabProject[], twice: ReadonlySet<string>): Map<string, string | null> {
  const folders = new Map<string, number>();
  for (const p of projects) {
    const name = boxNameOf(p.rootPath);
    if (name !== null) folders.set(name, (folders.get(name) ?? 0) + 1);
  }
  return new Map(
    projects.map((p) => {
      const name = boxNameOf(p.rootPath);
      return [p.id, name !== null && folders.get(name) === 1 && !twice.has(name) ? boxKey(name) : projectKey(p.id)];
    }),
  );
}

/** The box names the list has more than once (only an answer that bypassed the schema has any). */
function namesTwice(boxes: readonly Box[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const box of boxes) (seen.has(box.name) ? twice : seen).add(box.name);
  return twice;
}

/** The rows in sections: without (readable) groups "Projects" and "Other boxes"; with groups one each, then "Other". */
function sectionsOf(
  rows: readonly BoxRow[],
  others: readonly BoxRow[],
  saved: BoxGroups | null,
  collapsed: ReadonlySet<string>,
): Section[] {
  if (saved === null || saved.groups.length === 0) {
    const projects: Section = {
      id: null,
      title: BOX_TEXTS.projects,
      count: null,
      collapsed: false,
      rows: [...rows],
      empty: { label: BOX_TEXTS.noProjects, hint: BOX_TEXTS.noProjectsHint },
    };
    return others.length === 0
      ? [projects]
      : [
          projects,
          { id: null, title: BOX_TEXTS.others, count: null, collapsed: false, rows: [...others], empty: null },
        ];
  }
  const all = [...rows, ...others];
  const section = (id: string, title: string, members: BoxRow[]): Section => ({
    id,
    title,
    count: members.length,
    collapsed: collapsed.has(id),
    rows: members,
    empty: { label: BOX_TEXTS.groupEmpty, hint: null },
  });
  // Each row into its group's list in one pass, in the rows' order: not a walk over all rows per group.
  const groupOf = groupsOf(saved);
  const members = new Map<string, BoxRow[]>(saved.groups.map((g) => [g.id, []]));
  const rest: BoxRow[] = [];
  for (const r of all) {
    const group = groupOf(r.group);
    if (group === null) rest.push(r);
    else members.get(group.id)!.push(r);
  }
  const sections = saved.groups.map((g) => section(g.id, g.name, members.get(g.id)!));
  if (rest.length > 0) sections.push(section(OTHER_SECTION, BOX_TEXTS.other, rest));
  return sections;
}

export function boxesView(
  projects: readonly TabProject[],
  answer: Known<BoxesResult>,
  now: number,
  tab: TabState = NO_TAB_STATE,
  groups: GroupsState = NO_GROUPS_STATE,
): BoxesView {
  // A name the box list has twice is no row's key: the project is ambiguous, the boxes get none.
  const twice =
    answer.state === "read" && boxListState(answer) === "read" ? namesTwice(answer.value.boxes) : new Set<string>();
  const keys = projectKeys(projects, twice);
  const saved = groups.saved.state === "read" ? groups.saved.value : null;
  const groupOf = saved === null ? null : groupsOf(saved);
  const place = (group: string | null): Place => ({
    group,
    move: groupOf === null || group === null ? null : BOX_TEXTS.inGroupOr(groupOf(group)?.name ?? null),
  });
  const projectPlace = (id: string) => place(keys.get(id) ?? null);
  const boxPlace = (name: string) => place(twice.has(name) ? null : boxKey(name));
  /**
   * The key of a row for a box no project maps to. Its name always has the box name form (the box
   * list's schema checks it, and so does the loop over names only a job knows), so `boxKey` gives one.
   * The schema lets a name through twice, so each further row of a name gets `/2`, `/3`, … after it (a box name has no slash).
   */
  const boxRows = new Map<string, number>();
  const boxRowKey = (name: string) => {
    const nth = (boxRows.get(name) ?? 0) + 1;
    boxRows.set(name, nth);
    return nth === 1 ? boxKey(name)! : `${boxKey(name)!}/${nth}`;
  };
  /** The sections of the rows, and what the groups offer. */
  const starter = answer.state === "read" ? answer.value.starter : null;
  const finish = (view: Omit<BoxesView, "sections" | "groupsButton" | "groupsNotice" | "starter">): BoxesView => ({
    ...view,
    starter:
      starter === null ? null : { ...BOX_TEXTS.starter[starter], tone: starter === "refused" ? "danger" : "neutral" },
    sections: sectionsOf(view.projects, view.others, saved, groups.collapsed),
    groupsButton: saved === null ? null : saved.groups.length === 0 ? BOX_TEXTS.newGroup : BOX_TEXTS.editGroups,
    groupsNotice:
      groups.clear !== null
        ? { text: BOX_TEXTS.groupsUnreadable, clear: BOX_TEXTS.clearGroups }
        : groups.saved.state === "failed"
          ? { text: BOX_TEXTS.groupsUnread, reload: BOX_TEXTS.readGroupsAgain }
          : null,
  });
  const states = boxStates(projects, answer, tab.pending);
  if (answer.state !== "read" || states.state !== "read") {
    return finish({
      note: answer.state === "reading" ? null : BOX_TEXTS.noOverview,
      counts: null,
      updated: null,
      skipped: null,
      canCreate: false,
      projects: projects.map(({ id, title, rootPath }) => ({
        key: id,
        ...projectPlace(id),
        projectId: id,
        title,
        name: null,
        state: null,
        hint: null,
        preview: null,
        main: null,
        notices: [],
        more: { ...NO_MORE, facts: [{ label: BOX_TEXTS.facts.folder, value: rootPath }] },
      })),
      others: [],
      pollMs: pollMs(answer, tab),
    });
  }
  const list = answer.value;
  const read = states.value;
  const attachmentsOld = new Set(list.attachmentsOld);
  const rows = read.projects.map((one, index): BoxRow => {
    const { id, title, rootPath } = projects[index]!;
    const base = { key: id, ...projectPlace(id), projectId: id, title, rootPath, hint: one.hint };
    if (one.name !== null) {
      const profiles = one.box === null ? null : list.profiles;
      const activity = activityOf(one.name, read, tab, true, attachmentsOld);
      return boxRow(base, one.name, one.box, activity, profiles, list.previewBase);
    }
    return {
      ...base,
      name: null,
      state: null,
      preview: null,
      main: null,
      notices: [],
      more: { ...NO_MORE, facts: [{ label: BOX_TEXTS.facts.folder, value: rootPath }] },
    };
  });
  const others = read.others.map((box) =>
    boxRow(
      {
        key: boxRowKey(box.name),
        ...boxPlace(box.name),
        projectId: null,
        title: called(box.name),
        rootPath: null,
        hint: box.name === NO_BOX ? BOX_TEXTS.sharedHint : BOX_TEXTS.noProject,
      },
      box.name,
      box,
      activityOf(box.name, read, tab, false, attachmentsOld),
      list.profiles,
      list.previewBase,
    ),
  );
  // A name only a job, a request sent or a refusal knows (a box being made, or one that could not be).
  const shown = new Set([...rows, ...others].map((r) => r.name).filter((n) => n !== null));
  const known = [...read.jobs.keys(), ...tab.pending.keys(), ...tab.refusals.keys()];
  for (const name of new Set(known)) {
    if (shown.has(name) || !BOX_NAME_PATTERN.test(name)) continue;
    const activity = activityOf(name, read, tab, false, attachmentsOld);
    if (activity.busy === null && activity.notices.length === 0) continue;
    others.push(
      boxRow(
        { key: boxRowKey(name), ...boxPlace(name), projectId: null, title: called(name), rootPath: null, hint: null },
        name,
        null,
        activity,
        null,
        list.previewBase,
      ),
    );
  }
  return finish({
    note: null,
    counts: countsOf(list.boxes),
    updated: updatedOf(read.checkedAt, now),
    skipped: list.skipped === 0 ? null : BOX_TEXTS.skipped(list.skipped),
    canCreate: true,
    projects: rows,
    others,
    pollMs: pollMs(answer, tab),
  });
}

/** Names the New Box dialog refuses as taken: boxes in the list and names with a job under way or sent. */
function takenNames(answer: Known<BoxesResult>, tab: TabState): Set<string> {
  const taken = new Set<string>(tab.pending.keys());
  if (answer.state === "read") {
    for (const box of answer.value.boxes) taken.add(box.name);
    for (const name of underWayNames(answer.value)) taken.add(name);
  }
  return taken;
}

export interface NameCheck {
  message: string;
  /** Whether the message says what is wrong. */
  error: boolean;
  /** The request Create Box sends; null until the name is valid. */
  request: TabRequest | null;
}

/** The New Box dialog's check of the name as typed, with the daemon's pattern. */
export function newBoxCheck(
  value: string,
  projects: readonly TabProject[],
  answer: Known<BoxesResult>,
  tab: TabState,
): NameCheck {
  if (value === "") return { message: BOX_TEXTS.nameRule, error: false, request: null };
  if (!BOX_NAME_PATTERN.test(value)) return { message: BOX_TEXTS.nameRule, error: true, request: null };
  if (value === NO_BOX) return { message: BOX_TEXTS.nameShared, error: true, request: null };
  if (takenNames(answer, tab).has(value)) return { message: BOX_TEXTS.nameTaken(value), error: true, request: null };
  const users = projects.filter((p) => boxNameOf(p.rootPath) === value);
  const message =
    users.length === 1
      ? BOX_TEXTS.nameUsedBy(users[0]!.title)
      : users.length > 1
        ? BOX_TEXTS.nameUsedByTwo
        : BOX_TEXTS.nameUnused;
  return { message, error: false, request: request({ action: "new", name: value }) };
}

/** A dialog that asks to confirm one request: Set Up Again, a profile or memory change. */
export interface ConfirmDialog {
  title: string;
  text: string;
  confirm: string;
  request: TabRequest;
}

/**
 * The Set Up Again dialog; null for a name that is no box name. In built-in mode (`builtIn`) it says that the image
 * is built anew first and about how long that takes (B30).
 */
export function setUpDialog(name: string, builtIn = false): ConfirmDialog | null {
  const renew = request({ action: "renew", name });
  if (renew === null) return null;
  return {
    title: BOX_TEXTS.setUpTitle(called(name)),
    text: builtIn ? BOX_TEXTS.builtInSetUpWhat : BOX_TEXTS.setUpWhat,
    confirm: BOX_TEXTS.setUpConfirm,
    request: renew,
  };
}

export interface DeleteDialog {
  title: string;
  text: string;
  option: string;
  optionHint: string;
  /** With the option on: the line naming what to type and the field's accessibility label; null without data. */
  typeName: { hint: string; label: string } | null;
  confirm: string;
  /** Null (the button disabled) while the option is on and `typed` is not exactly the box name. */
  request: TabRequest | null;
}

/** Whether the boxes answer comes from the built-in Podman way: only it has an image line. */
export function builtInBoxes(answer: Known<BoxesResult>): boolean {
  return answer.state === "read" && answer.value.image !== null;
}

/**
 * The delete dialog with its option on or off and what was typed; null for the shared box, which is never deleted.
 * With data, the request exists only when `typed` equals the box name exactly: no trimming, case counts (B25). In
 * built-in mode (`builtIn`) the option names what goes there: the box's chats and settings, never the project folder
 * (B29).
 */
export function deleteDialog(name: string, withData: boolean, typed: string, builtIn = false): DeleteDialog | null {
  const rm = request(withData ? { action: "rm", name, data: true } : { action: "rm", name });
  if (rm === null) return null;
  const own = BOX_TEXTS.builtInRemove;
  return {
    title: BOX_TEXTS.removeTitle(called(name)),
    text: BOX_TEXTS.removeWhat,
    option: builtIn ? own.option : BOX_TEXTS.removeData,
    optionHint: builtIn ? own.optionHint : BOX_TEXTS.removeDataHint,
    typeName: withData
      ? { hint: builtIn ? own.typeName(name) : BOX_TEXTS.removeTypeName(name), label: BOX_TEXTS.removeTypeNameLabel }
      : null,
    confirm: withData ? (builtIn ? own.confirm : BOX_TEXTS.removeAllConfirm) : BOX_TEXTS.removeConfirm,
    request: withData && typed !== name ? null : rm,
  };
}

/**
 * The dialog for choosing `value` in a row's Profile or Memory select; null for the value the box
 * has, a value the select does not offer, a disabled select or a row without the selects. Standard
 * asks for null.
 */
export function changeDialog(row: BoxRow, which: "profile" | "memory", value: string): ConfirmDialog | null {
  const choice = row.more.choices?.[which];
  if (row.name === null || !choice || choice.disabled || value === choice.value) return null;
  const option = choice.options.find((o) => o.value === value);
  if (!option) return null;
  const name = row.name;
  if (which === "profile") {
    const made = request({ action: "profile", name, profile: value === STANDARD_ARG ? null : value });
    if (made === null) return null;
    return {
      title: BOX_TEXTS.profileTitle(called(name)),
      text: BOX_TEXTS.profileWhat(option.label),
      confirm: BOX_TEXTS.profileConfirm,
      request: made,
    };
  }
  const size: MemorySize | undefined = MEMORY_SIZES.find((s) => s === value);
  if (size === undefined) return null;
  const made = request({ action: "memory", name, memory: size === STANDARD_MEMORY ? null : size });
  if (made === null) return null;
  return {
    title: BOX_TEXTS.memoryTitle(called(name)),
    text: BOX_TEXTS.memoryWhat(size),
    confirm: BOX_TEXTS.memoryConfirm,
    request: made,
  };
}

export interface VaultView {
  line: string;
  /** Assigned entries no longer granted to the plugin's identity, as a warning; null when none. */
  dropped: string | null;
}

/** A project's Agent Vault services, from the plugin's status of the project; `failed` is why the status could not be read. */
export function vaultView(status: ProjectStatus | undefined, failed: string | null): VaultView {
  if (!status) return { line: failed !== null ? BOX_TEXTS.servicesFailed(failed) : BOX_TEXTS.checking, dropped: null };
  if (status.assigned.length === 0) return { line: BOX_TEXTS.noServices, dropped: null };
  const n = status.usable.length;
  const gets = n === 0 ? BOX_TEXTS.noService : count(n, "service");
  return {
    line: BOX_TEXTS.services(status.assigned.map(entryLabel).join(", "), gets),
    dropped: status.dropped.length > 0 ? `${NOT_GRANTED}: ${status.dropped.map(entryLabel).join(", ")}` : null,
  };
}

export type ClaudeProjectView =
  | {
      kind: "account";
      title: string;
      /** Its mark, as every tab draws the account. */
      mark: AccountView["mark"];
      /** Whether the project has an account of its own or follows the active one. */
      how: string;
      pill: AccountView["pill"];
      meters: MeterView[];
      notice: AccountView["notice"];
    }
  | { kind: "none"; text: string };

/**
 * The Claude account a project's new agents get, with its usage as the accounts tab shows it;
 * null when the plugin lists no Claude account at all.
 */
export function claudeProjectView(
  settings: ClaudeSettings | null,
  status: ClaudeStatus | null,
  projectId: string,
  now: number,
): ClaudeProjectView | null {
  return claudeProjectViews(settings, status, now)(projectId);
}

/**
 * `claudeProjectView` for many projects: the accounts' cards are made once, at the first project that needs them, and
 * found by name, so a view of every project makes them once, not once per project.
 */
export function claudeProjectViews(
  settings: ClaudeSettings | null,
  status: ClaudeStatus | null,
  now: number,
): (projectId: string) => ClaudeProjectView | null {
  let byName: Map<string, AccountView> | null = null;
  return (projectId) => {
    if (!settings || settings.accounts.length === 0) return null;
    const name = chosenAccount(settings, projectId);
    if (name !== null && byName === null) {
      byName = new Map();
      for (const v of accountViews(settings, status, now)) if (!byName.has(v.name)) byName.set(v.name, v);
    }
    const view = name === null ? undefined : byName!.get(name);
    if (!view) return { kind: "none", text: BOX_TEXTS.noAccount };
    return {
      kind: "account",
      title: view.title,
      mark: view.mark,
      how: settings.projectAccounts[projectId] === name ? BOX_TEXTS.ownAccount : BOX_TEXTS.activeAccount,
      pill: view.pill,
      meters: view.meters,
      notice: view.notice,
    };
  };
}
