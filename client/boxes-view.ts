import { entryLabel, NOT_GRANTED } from "../shared/assignment";
import { boxActionArgv, NO_BOX, type BoxAction, type BoxActionAnswer, type BoxActionInput, type BoxJob } from "../shared/box-actions";
import { boxKey, groupOf, OTHER_SECTION, projectKey, type BoxGroups } from "../shared/box-groups";
import { BOX_NAME_PATTERN, boxesForProjects, boxNameOf, safePreview, type Box } from "../shared/boxes";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import type { BoxesResult, ProjectStatus } from "../shared/rpc";
import { BOX_TEXTS, type CallRefusalReason } from "./boxes-texts";
import { accountViews, type AccountView, type MeterView } from "./claude-view";
import { clock } from "./clock";
import type { ButtonKind } from "./colors";

/*
 * What the Boxes tab shows and what it may send, worked out without React, so the tests read it as
 * the owner does. Everything from the box list is shown as plain text; a preview only as an address
 * `safePreview` keeps. The only requests the tab sends are the `TabRequest`s made here: an action
 * and a box name of the box name pattern, and `data: true` only from the delete dialog's option.
 * Own groups only sort the rows into sections: no request takes anything from them.
 */

/** The answer of the boxes call as the tab has it: still loading, failed, or the answer. */
export type BoxesAnswer = BoxesResult | "loading" | "failed";

declare const madeHere: unique symbol;
/** A request for the action call; only this module makes one, and the screen sends nothing else. */
export type TabRequest = Readonly<BoxActionInput> & { readonly [madeHere]: true };

/**
 * The one maker of requests: `{ action, name }`, or with `data: true` for a delete with its data;
 * null for any the daemon's builder (`boxActionArgv`) refuses, by its rules alone.
 */
function request(action: BoxAction, name: string, data = false): TabRequest | null {
  const input = data ? { action, name, data: true } : { action, name };
  return boxActionArgv(input).ok ? (Object.freeze(input) as TabRequest) : null;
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

/** Whether a job still counts as under way: it runs, or it ended after the list in the same answer was read. */
function underWay(job: BoxJob, checkedAt: string): boolean {
  if (job.state === "running" || job.endedAt === null) return true;
  return Date.parse(job.endedAt) >= Date.parse(checkedAt);
}

export function pollMs(answer: BoxesAnswer, tab: TabState): number {
  if (tab.pending.size > 0) return POLL_FAST_MS;
  if (typeof answer === "string") return POLL_MS;
  return answer.jobs.some((job) => underWay(job, answer.checkedAt)) ? POLL_FAST_MS : POLL_MS;
}

export type Dot = "on" | "off" | "bad" | "busy";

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
}

export interface BoxRow {
  /** The project's ID, or `box:NAME` for a box no project maps to. */
  key: string;
  /** The row's key in the groups (`box:NAME` or `project:ID`, see `shared/box-groups.ts`); null without one. */
  group: string | null;
  /** More's button that moves the row to a group; null while the groups cannot be changed, or without a key. */
  move: string | null;
  projectId: string | null;
  title: string;
  /** The box name the row acts on; null when there is none to act on. */
  name: string | null;
  /** The state line with its dot; null without a box. */
  state: { word: string; dot: Dot } | null;
  hint: string | null;
  /** An https address to open, only while the box reads as running; else null. */
  preview: string | null;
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
  /** The saved document; null while it loads; `unreadable` when it cannot be read. */
  saved: BoxGroups | "unreadable" | null;
  collapsed: ReadonlySet<string>;
}

export const NO_GROUPS_STATE: GroupsState = { saved: null, collapsed: new Set() };

export interface BoxesView {
  /** Instead of box data, when the host has no box overview. */
  note: string | null;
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
  /** One plain notice when the saved groups cannot be read, with the button that clears them; else null. */
  groupsNotice: { text: string; clear: string } | null;
  pollMs: number;
}

export interface TabProject {
  id: string;
  rootPath: string;
  title: string;
}

/**
 * Opens a box's preview with `open` (Paseo's `openExternalUrl`), only as the https address
 * `safePreview` gives right now, whatever was checked before. Gives what `open` gave, or null when
 * it opened nothing.
 */
export function openPreview<T>(value: string | null, open: (url: string) => T): T | null {
  const url = safePreview(value);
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

function activityOf(name: string, answer: BoxesResult, tab: TabState, atProject: boolean): Activity {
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
  const job = answer.jobs.find((j) => j.name === name);
  const pending = tab.pending.get(name) ?? null;
  if (job && underWay(job, answer.checkedAt)) return { busy: job.action, notices: [] };
  if (pending !== null) return { busy: pending, notices: [] };
  if (job) {
    const key = `job:${name}:${job.startedAt}`;
    const verb = BOX_TEXTS.verbs[job.action];
    if (job.state === "inUse") notices.push({ key, tone: "warning", text: BOX_TEXTS.inUse(called(name)), details: null });
    if (job.state === "refused") notices.push({ key, tone: "danger", text: BOX_TEXTS.couldNot(verb, called(name)), details: null });
    if (job.state === "failed") notices.push({ key, tone: "danger", text: BOX_TEXTS.couldNot(verb, called(name)), details: job.reason });
    if (job.state === "done" && job.action === "new" && !atProject) {
      notices.push({ key, tone: "success", text: BOX_TEXTS.ready(called(name)), details: null });
    }
  }
  return { busy: null, notices: notices.filter((n) => !tab.dismissed.has(n.key)) };
}

const NO_MORE: MoreView = { facts: [], setUp: null, remove: null, sharedNote: null, setUpLine: null };

/** A row for the box name `name`, with its box from the list or none. */
function boxRow(
  base: { key: string; projectId: string | null; title: string; rootPath: string | null; hint: string | null },
  name: string,
  box: Box | null,
  activity: Activity,
): BoxRow {
  const actionable = BOX_NAME_PATTERN.test(name);
  const busy = activity.busy;
  const facts: MoreView["facts"] = [];
  if (base.rootPath !== null) facts.push({ label: BOX_TEXTS.facts.folder, value: base.rootPath });
  facts.push({ label: BOX_TEXTS.facts.name, value: name });
  let state: BoxRow["state"] = null;
  let main: MainButton | null = null;
  let preview: string | null = null;
  let more: MoreView = { ...NO_MORE, facts };
  if (box) {
    if (box.role !== null) facts.push({ label: BOX_TEXTS.facts.role, value: box.role });
    facts.push({ label: BOX_TEXTS.facts.version, value: box.imageCurrent ? BOX_TEXTS.upToDate : BOX_TEXTS.updateAvailable });
    const safe = safePreview(box.preview);
    if (safe !== null) facts.push({ label: BOX_TEXTS.facts.preview, value: safe });
    facts.push({ label: BOX_TEXTS.facts.state, value: box.state });
    const running = box.state === "running";
    state = running
      ? { word: BOX_TEXTS.running, dot: "on" }
      : box.state === "dead"
        ? { word: BOX_TEXTS.broken, dot: "bad" }
        : { word: BOX_TEXTS.stopped, dot: "off" };
    if (busy === null && running) preview = safe;
    const next = running ? request("stop", name) : request("start", name);
    if (next !== null) main = { label: running ? BOX_TEXTS.stop : BOX_TEXTS.start, kind: running ? "default" : "primary", request: next };
    if (actionable) {
      const disabled = busy !== null;
      more = {
        facts,
        setUp: { label: BOX_TEXTS.setUp, disabled },
        remove: name === NO_BOX ? null : { label: BOX_TEXTS.remove, disabled },
        sharedNote: name === NO_BOX ? BOX_TEXTS.sharedNoDelete : null,
        setUpLine: BOX_TEXTS.setUpLine(BOX_TEXTS.setUpWhat),
      };
    }
  } else if (base.projectId !== null) {
    const create = request("new", name);
    if (create !== null) main = { label: BOX_TEXTS.create, kind: "primary", request: create };
  }
  let hint = box || base.projectId === null ? base.hint : BOX_TEXTS.noBox;
  if (busy !== null) {
    state = { word: BOX_TEXTS.underWay[busy], dot: "busy" };
    main = { label: BOX_TEXTS.underWay[busy], kind: "default", request: null };
    preview = null;
    if (!box) hint = null;
  }
  return { ...base, group: boxKey(name), move: null, name: actionable ? name : null, state, hint, preview, main, notices: activity.notices, more };
}

function countsOf(boxes: readonly Box[]): string {
  if (boxes.length === 0) return BOX_TEXTS.noBoxes;
  const running = boxes.filter((b) => b.state === "running").length;
  const broken = boxes.filter((b) => b.state === "dead").length;
  return BOX_TEXTS.counts(running, boxes.length - running - broken, broken);
}

function updatedOf(checkedAt: string, now: number): string | null {
  const at = Date.parse(checkedAt);
  return Number.isNaN(at) ? null : BOX_TEXTS.updated(clock(at, now));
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
function sectionsOf(rows: readonly BoxRow[], others: readonly BoxRow[], saved: BoxGroups | null, collapsed: ReadonlySet<string>): Section[] {
  if (saved === null || saved.groups.length === 0) {
    const projects: Section = {
      id: null,
      title: BOX_TEXTS.projects,
      count: null,
      collapsed: false,
      rows: [...rows],
      empty: { label: BOX_TEXTS.noProjects, hint: BOX_TEXTS.noProjectsHint },
    };
    return others.length === 0 ? [projects] : [projects, { id: null, title: BOX_TEXTS.others, count: null, collapsed: false, rows: [...others], empty: null }];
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
  const sections = saved.groups.map((g) => section(g.id, g.name, all.filter((r) => groupOf(saved, r.group)?.id === g.id)));
  const rest = all.filter((r) => groupOf(saved, r.group) === null);
  if (rest.length > 0) sections.push(section(OTHER_SECTION, BOX_TEXTS.other, rest));
  return sections;
}

export function boxesView(
  projects: readonly TabProject[],
  answer: BoxesAnswer,
  now: number,
  tab: TabState = NO_TAB_STATE,
  groups: GroupsState = NO_GROUPS_STATE,
): BoxesView {
  // A name the box list has twice is no row's key: the project is ambiguous, the boxes get none.
  const twice = typeof answer === "string" || !answer.available ? new Set<string>() : namesTwice(answer.boxes);
  const keys = projectKeys(projects, twice);
  const saved = groups.saved === "unreadable" ? null : groups.saved;
  /** The rows with their group keys and More's Move button, then the sections. */
  const finish = (view: Omit<BoxesView, "sections" | "groupsButton" | "groupsNotice">): BoxesView => {
    const withGroup = (row: BoxRow, group: string | null): BoxRow => {
      const move = saved === null || group === null ? null : BOX_TEXTS.inGroupOr(groupOf(saved, group)?.name ?? null);
      return { ...row, group, move };
    };
    const rows = view.projects.map((r) => withGroup(r, keys.get(r.key) ?? null));
    const others = view.others.map((r) => withGroup(r, r.name !== null && twice.has(r.name) ? null : r.group));
    return {
      ...view,
      projects: rows,
      others,
      sections: sectionsOf(rows, others, saved, groups.collapsed),
      groupsButton: saved === null ? null : saved.groups.length === 0 ? BOX_TEXTS.newGroup : BOX_TEXTS.editGroups,
      groupsNotice: groups.saved === "unreadable" ? { text: BOX_TEXTS.groupsUnreadable, clear: BOX_TEXTS.clearGroups } : null,
    };
  };
  if (answer === "loading" || answer === "failed" || !answer.available) {
    return finish({
      note: answer === "loading" ? null : BOX_TEXTS.noOverview,
      counts: null,
      updated: null,
      skipped: null,
      canCreate: false,
      projects: projects.map(({ id, title, rootPath }) => ({
        key: id,
        group: null,
        move: null,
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
  const overview = boxesForProjects(projects, answer.boxes);
  const rows = overview.projects.map(({ id, match }, index): BoxRow => {
    const { title, rootPath } = projects[index]!;
    const base = { key: id, projectId: id, title, rootPath, hint: null };
    if (match.kind === "box") return boxRow(base, match.box.name, match.box, activityOf(match.box.name, answer, tab, true));
    const name = boxNameOf(rootPath);
    if (match.kind === "none" && name !== null) return boxRow(base, name, null, activityOf(name, answer, tab, true));
    return {
      ...base,
      group: null,
      move: null,
      name: null,
      state: null,
      hint: match.kind === "ambiguous" ? BOX_TEXTS.ambiguous : BOX_TEXTS.noName,
      preview: null,
      main: null,
      notices: [],
      more: { ...NO_MORE, facts: [{ label: BOX_TEXTS.facts.folder, value: rootPath }] },
    };
  });
  const others = overview.unmatched.map((box) =>
    boxRow(
      { key: `box:${box.name}`, projectId: null, title: called(box.name), rootPath: null, hint: box.name === NO_BOX ? BOX_TEXTS.sharedHint : BOX_TEXTS.noProject },
      box.name,
      box,
      activityOf(box.name, answer, tab, false),
    ),
  );
  // A name only a job, a request sent or a refusal knows (a box being made, or one that could not be).
  const shown = new Set([...rows, ...others].map((r) => r.name).filter((n) => n !== null));
  const known = [...answer.jobs.map((j) => j.name), ...tab.pending.keys(), ...tab.refusals.keys()];
  for (const name of new Set(known)) {
    if (shown.has(name) || !BOX_NAME_PATTERN.test(name)) continue;
    const activity = activityOf(name, answer, tab, false);
    if (activity.busy === null && activity.notices.length === 0) continue;
    others.push(boxRow({ key: `box:${name}`, projectId: null, title: called(name), rootPath: null, hint: null }, name, null, activity));
  }
  return finish({
    note: null,
    counts: countsOf(answer.boxes),
    updated: updatedOf(answer.checkedAt, now),
    skipped: answer.skipped === 0 ? null : BOX_TEXTS.skipped(answer.skipped),
    canCreate: true,
    projects: rows,
    others,
    pollMs: pollMs(answer, tab),
  });
}

/** Names the New Box dialog refuses as taken: boxes in the list and names with a job under way or sent. */
function takenNames(answer: BoxesAnswer, tab: TabState): Set<string> {
  const taken = new Set<string>(tab.pending.keys());
  if (typeof answer !== "string") {
    for (const box of answer.boxes) taken.add(box.name);
    for (const job of answer.jobs) if (underWay(job, answer.checkedAt)) taken.add(job.name);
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
export function newBoxCheck(value: string, projects: readonly TabProject[], answer: BoxesAnswer, tab: TabState): NameCheck {
  if (value === "") return { message: BOX_TEXTS.nameRule, error: false, request: null };
  if (!BOX_NAME_PATTERN.test(value)) return { message: BOX_TEXTS.nameRule, error: true, request: null };
  if (value === NO_BOX) return { message: BOX_TEXTS.nameShared, error: true, request: null };
  if (takenNames(answer, tab).has(value)) return { message: BOX_TEXTS.nameTaken(value), error: true, request: null };
  const users = projects.filter((p) => boxNameOf(p.rootPath) === value);
  const message = users.length === 1 ? BOX_TEXTS.nameUsedBy(users[0]!.title) : users.length > 1 ? BOX_TEXTS.nameUsedByTwo : BOX_TEXTS.nameUnused;
  return { message, error: false, request: request("new", value) };
}

export interface SetUpDialog {
  title: string;
  text: string;
  confirm: string;
  request: TabRequest;
}

/** The Set Up Again dialog; null for a name that is no box name. */
export function setUpDialog(name: string): SetUpDialog | null {
  const renew = request("renew", name);
  if (renew === null) return null;
  return { title: BOX_TEXTS.setUpTitle(called(name)), text: BOX_TEXTS.setUpWhat, confirm: BOX_TEXTS.setUpConfirm, request: renew };
}

export interface DeleteDialog {
  title: string;
  text: string;
  option: string;
  optionHint: string;
  confirm: string;
  request: TabRequest;
}

/** The delete dialog with its option on or off; null for the shared box, which is never deleted. */
export function deleteDialog(name: string, withData: boolean): DeleteDialog | null {
  const rm = request("rm", name, withData);
  if (rm === null) return null;
  return {
    title: BOX_TEXTS.removeTitle(called(name)),
    text: BOX_TEXTS.removeWhat,
    option: BOX_TEXTS.removeData,
    optionHint: BOX_TEXTS.removeDataHint,
    confirm: withData ? BOX_TEXTS.removeAllConfirm : BOX_TEXTS.removeConfirm,
    request: rm,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface VaultView {
  line: string;
  /** Assigned entries no longer granted to the plugin's identity, as a warning; null when none. */
  dropped: string | null;
}

/** A project's Agent Vault services, from the plugin's status of the project. */
export function vaultView(status: ProjectStatus | undefined, error: Error | null): VaultView {
  if (!status) return { line: error ? BOX_TEXTS.servicesFailed(error.message) : BOX_TEXTS.checking, dropped: null };
  if (status.assigned.length === 0) return { line: BOX_TEXTS.noServices, dropped: null };
  const n = status.usable.length;
  const gets = n === 0 ? BOX_TEXTS.noService : plural(n, "service", "services");
  return {
    line: BOX_TEXTS.services(status.assigned.map(entryLabel).join(", "), gets),
    dropped: status.dropped.length > 0 ? `${NOT_GRANTED}: ${status.dropped.map(entryLabel).join(", ")}` : null,
  };
}

export type ClaudeProjectView =
  | {
      kind: "account";
      title: string;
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
  if (!settings || settings.accounts.length === 0) return null;
  const name = chosenAccount(settings, projectId);
  const view = name === null ? undefined : accountViews(settings, status, now).find((v) => v.name === name);
  if (!view) return { kind: "none", text: BOX_TEXTS.noAccount };
  return {
    kind: "account",
    title: view.title,
    how: settings.projectAccounts[projectId] === name ? BOX_TEXTS.ownAccount : BOX_TEXTS.activeAccount,
    pill: view.pill,
    meters: view.meters,
    notice: view.notice,
  };
}
