import { entryLabel, NOT_GRANTED } from "../shared/assignment";
import {
  boxActionPlan,
  HOME_CHOICES,
  NO_BOX,
  BOX_NAME_TAKEN,
  KEPT_WITHOUT_RECORD,
  BUILD_NOT_ALLOWED,
  LINKED_FILES,
  OTHER_PROJECTS_DATA,
  PREVIEW_PORT_TAKEN,
  SHARED_HISTORY_NAME,
  type BoxAction,
  type BoxActionAnswer,
  type BoxActionInput,
  type BoxJob,
  type HomeChoice,
} from "../shared/box-actions";
import { boxKey, groupsOf, OTHER_SECTION, projectKey, type BoxGroups } from "../shared/box-groups";
import { BOX_NAME_PATTERN, boxNameOf, previewsOf, safePreview, type Box } from "../shared/boxes";
import type { ClaudeStatus } from "../shared/claude-rpc";
import type { PreviewBase } from "../shared/preview-base";
import { chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import type { BoxesResult, HomeWithoutRecord, ProjectStatus } from "../shared/rpc";
import type { ResetOffer } from "./settings-update";
import { BOX_TEXTS, type CallRefusalReason } from "./boxes-texts";
import { accountViews, type AccountView, type MeterView } from "./claude-view";
import { yearClock } from "./clock";
import { count } from "./count";
import type { Known } from "./known";
import type { RowLine } from "./list";
import {
  boxLine,
  boxListState,
  boxNoNetwork,
  boxRuns,
  boxStateFact,
  boxStates,
  boxUpdate,
  jobEnded,
  underWayNames,
  type BoxesRead,
} from "./box-state";

/*
 * What the Boxes tab shows and what it may send, worked out without React, so the tests read it as
 * the owner does. Everything from the box list is shown as plain text; a preview only as an address
 * `safePreview` keeps. The only requests the tab sends are the `TabRequest`s made here: an action
 * and a box name of the box name pattern, `data: true` only from the delete dialog's option. Own
 * groups only sort the rows into sections: no request takes anything from them.
 */

declare const madeHere: unique symbol;
/** A request for the action call; only this module makes one, and the screen sends nothing else. */
export type TabRequest = Readonly<BoxActionInput> & { readonly [madeHere]: true };

/**
 * The one maker of requests: `{ action, name }`, with `data: true` for a delete with its data; frozen, or null for any the daemon's builder
 * (`boxActionPlan`) refuses, by its rules alone.
 */
function request(input: BoxActionInput): TabRequest | null {
  const copy = { ...input };
  return boxActionPlan(copy).ok ? (Object.freeze(copy) as TabRequest) : null;
}

/** A refused action call, kept by the screen per box name until the next action from that row. */
export interface CallRefusal {
  /** Tells refusals apart, so closing one does not close the next. */
  id: number;
  reason: CallRefusalReason;
  /** Only when the call itself failed: its error, said in the opened row ("Last error"). */
  details: string | null;
}

/** What the screen keeps between answers. */
export interface TabState {
  /** Actions sent whose job the boxes answer does not show yet, by box name. */
  pending: ReadonlyMap<string, BoxAction>;
  /** The latest refused call per box name. */
  refusals: ReadonlyMap<string, CallRefusal>;
  /** The preview that did not open last, per box name until the next press there; its number tells it from the next. */
  unopened: ReadonlyMap<string, number>;
  /** Keys of the notices closed with ✕. */
  dismissed: ReadonlySet<string>;
}

export const NO_TAB_STATE: TabState = {
  pending: new Map(),
  refusals: new Map(),
  unopened: new Map(),
  dismissed: new Set(),
};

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

/** What happened to a row's box, under the row until it is dismissed. */
export interface RowNotice {
  /** For dismissing it. */
  key: string;
  tone: "warning" | "danger";
  text: string;
}

/** What a press on a button of a row does: sends a request, opens a preview, opens a dialog, or reads the groups again. */
export type RowAct =
  | { kind: "send"; request: TabRequest }
  | { kind: "preview"; name: string; link: PreviewLink }
  | { kind: "setUp" | "delete"; name: string }
  | { kind: "create"; project: string; home: HomeWithoutRecord }
  | { kind: "move"; group: string; title: string }
  /** The image's build dialog, which a new box's button opens while the user was not asked yet (B38). */
  | { kind: "image" }
  | { kind: "clearGroups" }
  | { kind: "readGroups" };

/** A button of a row. Without an act (null) it only says its word: its box is busy, and it can't be pressed. */
export interface RowButton {
  label: string;
  act: RowAct | null;
}

/** A line of an opened row; `button`: a further preview's, which opens it as the row's own button opens the first. */
export interface BoxFact {
  label: string;
  value: string;
  button?: RowButton & { spoken: string };
}

/** A project or a box: one row, with at most one button, and what the row opens. */
export interface BoxRow {
  /** The project's ID, or `box:NAME` for a box no project maps to (`box:NAME/2` and on for a name the list has twice). */
  key: string;
  /** The row's key in the groups (`box:NAME` or `project:ID`, see `shared/box-groups.ts`); null without one. */
  group: string | null;
  projectId: string | null;
  title: string;
  /** The box name the row acts on; null when there is none to act on. */
  name: string | null;
  /** The box's state with its dot (`boxLine`), that it can be updated (`boxUpdate`), or why there is no box. */
  line: RowLine;
  /** What comes next for the box: Create Box, Start, its preview, or Stop while it runs without a network. */
  button: RowButton | null;
  notices: RowNotice[];
  /** In the opened row: only what the row does not say already. */
  facts: BoxFact[];
  /** In the opened row: what else can be done with the box. */
  buttons: RowButton[];
}

/** A row that is no box: what the list says of itself (no projects yet, groups not readable, entries left out). */
export interface SaidRow {
  key: string;
  tone: "warning" | null;
  title: string;
  line: RowLine;
  button: RowButton | null;
}

/** A section of the list: a group, the rows in no group, or without groups "Projects" and "Other boxes". */
export interface BoxSection {
  /** With groups, a group's ID or `other`, for folding; null for the two sections without groups. */
  id: string | null;
  title: string;
  /** Folded away on this device: the rows are not drawn. */
  collapsed: boolean;
  /** Before the rows. */
  said: SaidRow[];
  rows: BoxRow[];
}

/** The owner's groups as the tab has them, and the sections collapsed on this device. */
export interface GroupsState {
  /**
   * The saved document: not readable when it is invalid (then `clear` holds the offer to clear it) or when its read
   * failed (the groups may be fine and are read again, never cleared).
   */
  saved: Known<BoxGroups>;
  /** Whether they are being read again after *Try Again*: their row stays and says so until then. */
  again: boolean;
  /** The offer to clear the saved groups (`resetOffered`: only while they are invalid), else null; opaque here. */
  clear: ResetOffer | null;
  collapsed: ReadonlySet<string>;
}

export const NO_GROUPS_STATE: GroupsState = {
  saved: { state: "reading" },
  again: false,
  clear: null,
  collapsed: new Set(),
};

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
  /** One per project, in the order given. */
  projects: BoxRow[];
  /** Boxes no project maps to, in the order of the list, then names only a job or a refusal knows. */
  others: BoxRow[];
  /** The rows of `projects` and `others`, each once, in sections; never empty. */
  sections: BoxSection[];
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
  /** The technical reason of what went wrong last: a refused call's error, else a job's fixed reason; null for none. */
  error: string | null;
}

/**
 * What a job that failed for a reason with a way out of its own says: why, and what to do, so the opened row needs no
 * reason apart; null for every other one.
 */
function knownFailure(name: string, { action, reason, port }: BoxJob): string | null {
  switch (reason) {
    case OTHER_PROJECTS_DATA:
      return BOX_TEXTS.otherProjectsData(called(name));
    case KEPT_WITHOUT_RECORD:
      return BOX_TEXTS.keptWithoutRecord(called(name));
    case BOX_NAME_TAKEN:
      return BOX_TEXTS.boxThere(called(name), name === NO_BOX);
    case PREVIEW_PORT_TAKEN:
      return BOX_TEXTS.portTaken(BOX_TEXTS.verbs[action], called(name), port ?? null);
    case SHARED_HISTORY_NAME:
      return BOX_TEXTS.sharedHistoryName(called(name));
    case BUILD_NOT_ALLOWED:
      return BOX_TEXTS.buildNotAllowed(BOX_TEXTS.verbs[action], called(name));
    case LINKED_FILES:
      return BOX_TEXTS.linkedFiles(BOX_TEXTS.verbs[action], called(name));
    default:
      return null;
  }
}

function activityOf(
  name: string,
  read: BoxesRead,
  tab: TabState,
  attachmentsOld: ReadonlySet<string>,
  box: Box | null,
): Activity {
  const busy = read.busy(name);
  if (busy !== null) return { busy, notices: [], error: null };
  const notices: RowNotice[] = [];
  let error: string | null = null;
  const refusal = tab.refusals.get(name);
  if (refusal) {
    const text = BOX_TEXTS.refusals[refusal.reason](called(name));
    notices.push({ key: `call:${name}:${refusal.id}`, tone: "danger", text });
    error = refusal.details;
  }
  const job = read.jobs.get(name);
  if (job) {
    const key = `job:${name}:${job.startedAt}`;
    const ended = jobEnded(job);
    if (ended === "inUse") notices.push({ key, tone: "warning", text: BOX_TEXTS.inUse(called(name)) });
    else if (ended === "failed" || ended === "refused") {
      const known = knownFailure(name, job);
      const text = known ?? BOX_TEXTS.couldNot(BOX_TEXTS.verbs[job.action], called(name), job.reason !== null);
      notices.push({ key, tone: "danger", text });
      if (known === null) error ??= job.reason;
    }
  }
  const unopened = tab.unopened.get(name);
  if (unopened !== undefined)
    notices.push({ key: `preview:${name}:${unopened}`, tone: "danger", text: BOX_TEXTS.previewFailed });
  if (box !== null && boxNoNetwork(box))
    notices.push({ key: `network:${name}`, tone: "danger", text: BOX_TEXTS.noNetworkNotice(called(name)) });
  if (attachmentsOld.has(name))
    notices.push({ key: `attachments:${name}`, tone: "warning", text: BOX_TEXTS.attachmentsOld(called(name)) });
  return { busy: null, notices: notices.filter((n) => !tab.dismissed.has(n.key)), error };
}

/** What every row has before its box is known: its key, its place in the groups and its name. */
interface RowBase {
  key: string;
  group: string | null;
  /** Its button that moves it to a group; null while the groups cannot be changed, or without a key. */
  move: RowButton | null;
  projectId: string | null;
  title: string;
  /** The project's folder; null for a box no project maps to. */
  rootPath: string | null;
}

/** A button that sends `input`; null where that is no request the daemon takes. */
function sends(button: Pick<RowButton, "label">, input: BoxActionInput): RowButton | null {
  const made = request(input);
  return made === null ? null : { ...button, act: { kind: "send", request: made } };
}

/**
 * The one button of a row: what comes next for its box. While that is under way it keeps its word and can't be
 * pressed, so nothing jumps; while something else is, the row has none. Where a home of the name is there that no
 * record gives to a project (`home`), *Create Box* asks first (`createDialog`); `asked`: the job under way did. While
 * the image has to be built and the user never agreed to that (`askFirst`), it opens the build dialog (B38).
 */
function nextButton(
  { projectId }: RowBase,
  name: string,
  box: Box | null,
  busy: BoxAction | null,
  preview: PreviewLink | null,
  home: HomeWithoutRecord | null,
  asked: boolean,
  askFirst: boolean,
): RowButton | null {
  const stops = box !== null && boxNoNetwork(box);
  if (busy === "new")
    return projectId === null
      ? null
      : { label: home !== null || asked ? BOX_TEXTS.createAsk : BOX_TEXTS.create, act: null };
  if (busy === "start") return { label: BOX_TEXTS.start, act: null };
  if (busy === "stop" && stops) return { label: BOX_TEXTS.stop, act: null };
  if (busy !== null) return null;
  if (box === null && projectId !== null && askFirst) return { label: BOX_TEXTS.createAsk, act: { kind: "image" } };
  // The project by its id: the plugin makes the box for exactly this project's folder.
  if (box === null && projectId !== null && home !== null)
    return { label: BOX_TEXTS.createAsk, act: { kind: "create", project: projectId, home } };
  if (box === null)
    return projectId === null ? null : sends({ label: BOX_TEXTS.create }, { action: "new", name, project: projectId });
  if (stops) return sends({ label: BOX_TEXTS.stop }, { action: "stop", name });
  if (!boxRuns(box)) return sends({ label: BOX_TEXTS.start }, { action: "start", name });
  return preview === null ? null : { label: BOX_TEXTS.preview, act: { kind: "preview", name, link: preview } };
}

/** A row without a box to act on: `line` says why. */
function plainRow({ move, rootPath, ...base }: RowBase, line: RowLine): BoxRow {
  return {
    ...base,
    name: null,
    line,
    button: null,
    notices: [],
    facts: rootPath === null ? [] : [{ label: BOX_TEXTS.facts.folder, value: rootPath }],
    buttons: move === null ? [] : [move],
  };
}

/** A row for the box name `name`, with its box from the list or none, and what else its line says (`hint`). */
function boxRow(
  base: RowBase,
  hint: string | null,
  name: string,
  box: Box | null,
  { busy, notices, error }: Activity,
  previewBase: PreviewBase,
  home: HomeWithoutRecord | null = null,
  asked = false,
  askFirst = false,
  previewsSet: number | null = null,
): BoxRow {
  const acts = BOX_NAME_PATTERN.test(name);
  const update = box !== null && boxUpdate(box);
  const running = box !== null && boxRuns(box);
  const addresses = (box === null ? [] : previewsOf(box)).flatMap((value) => safePreview(value, previewBase) ?? []);
  const reported = box === null ? null : boxStateFact(box);
  const [preview = null, ...more] = running ? addresses.map((address) => ({ address, base: previewBase })) : [];
  const opens = busy === null && !(box !== null && boxNoNetwork(box));
  const button = nextButton(base, name, box, busy, preview, home, asked, askFirst);
  const plain = plainRow(base, {
    state: boxLine(box, busy),
    look: update ? BOX_TEXTS.updateAvailable : null,
    text: hint,
  });
  /** What a button that opens a dialog does: its box busy, it only says its word. */
  const free = (act: RowAct) => (busy === null ? act : null);
  const setUp: RowButton = { label: BOX_TEXTS.setUp, act: free({ kind: "setUp", name }) };
  const remove: RowButton = { label: BOX_TEXTS.remove, act: free({ kind: "delete", name }) };
  const stop = running && !boxNoNetwork(box!) ? sends({ label: BOX_TEXTS.stop }, { action: "stop", name }) : null;
  return {
    ...plain,
    name: acts ? name : null,
    button,
    notices,
    facts: [
      ...plain.facts,
      ...(name === base.title ? [] : [{ label: BOX_TEXTS.facts.name, value: name }]),
      ...(update ? [{ label: BOX_TEXTS.facts.update, value: BOX_TEXTS.updateHow }] : []),
      ...addresses.map((value, index): BoxFact => {
        const link = index === 0 || !opens ? undefined : more[index - 1];
        const fact = { label: BOX_TEXTS.previewLine(index + 1), value };
        if (link === undefined) return fact;
        const act: RowAct = { kind: "preview", name, link };
        return { ...fact, button: { label: BOX_TEXTS.preview, spoken: BOX_TEXTS.previewSpoken(index + 1), act } };
      }),
      ...(previewsSet === null || addresses.length === 0 || addresses.length === previewsSet
        ? []
        : [{ label: BOX_TEXTS.facts.previews, value: BOX_TEXTS.previewsDiffer(addresses.length, previewsSet) }]),
      ...(reported === null ? [] : [{ label: BOX_TEXTS.facts.state, value: reported }]),
      ...(error === null ? [] : [{ label: BOX_TEXTS.facts.error, value: error }]),
    ],
    buttons: [
      ...(stop === null ? [] : [busy === null ? stop : { ...stop, act: null }]),
      ...(box !== null && acts ? [setUp] : []),
      ...plain.buttons,
      // The shared box is never deleted: other projects need it.
      ...(box !== null && acts && name !== NO_BOX ? [remove] : []),
    ],
  };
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

/**
 * The rows in sections: "Projects" and "Other boxes", or, once a row is in one of the owner's groups, a section per
 * group that holds one, then "Other". What the list says of itself stands where it belongs: `first` before the
 * projects, `left` (entries left out) with the boxes no project maps to, or no group holds.
 */
function sectionsOf(
  rows: readonly BoxRow[],
  others: readonly BoxRow[],
  saved: BoxGroups | null,
  collapsed: ReadonlySet<string>,
  first: readonly SaidRow[],
  left: readonly SaidRow[],
): BoxSection[] {
  // Each row into its group's list in one pass, in the rows' order: not a walk over all rows per group.
  const groupOf = saved === null ? () => null : groupsOf(saved);
  const members = new Map<string, BoxRow[]>((saved?.groups ?? []).map((g) => [g.id, []]));
  const rest: BoxRow[] = [];
  for (const row of [...rows, ...others]) {
    const group = groupOf(row.group);
    if (group === null) rest.push(row);
    else members.get(group.id)!.push(row);
  }
  const held = (saved?.groups ?? []).filter((g) => members.get(g.id)!.length > 0);
  if (held.length === 0) {
    const plain = (title: string, said: readonly SaidRow[], of: readonly BoxRow[]): BoxSection => ({
      id: null,
      title,
      collapsed: false,
      said: [...said],
      rows: [...of],
    });
    const apart = others.length > 0 || left.length > 0 ? [plain(BOX_TEXTS.others, left, others)] : [];
    return [plain(BOX_TEXTS.projects, first, rows), ...apart];
  }
  const section = (id: string, name: string, said: readonly SaidRow[], of: BoxRow[]): BoxSection => ({
    id,
    title: BOX_TEXTS.groupHead(name, of.length),
    collapsed: collapsed.has(id),
    said: [...said],
    rows: of,
  });
  const sections = held.map((g) => section(g.id, g.name, [], members.get(g.id)!));
  if (rest.length > 0 || left.length > 0) sections.push(section(OTHER_SECTION, BOX_TEXTS.other, left, rest));
  return sections;
}

/** What the list says before its projects: that the saved groups can't be read, with the one way out, and that there are none. */
function saidFirst(projects: readonly TabProject[], groups: GroupsState): SaidRow[] {
  const missing: RowLine = { text: BOX_TEXTS.groupsMissing };
  const unread = (title: string, button: RowButton, line = missing): SaidRow => ({
    key: "groups",
    tone: "warning",
    title,
    line,
    button,
  });
  const none: SaidRow = {
    key: "none",
    tone: null,
    title: BOX_TEXTS.noProjects,
    line: { text: BOX_TEXTS.noProjectsHint },
    button: null,
  };
  const { saved, again } = groups;
  const checking: RowLine = { state: { word: BOX_TEXTS.checking, dot: "busy" } };
  return [
    // Only invalid groups are cleared; a read that failed is tried again, as the groups may be fine (D5).
    ...(groups.clear !== null
      ? [unread(BOX_TEXTS.groupsUnreadable, { label: BOX_TEXTS.clearGroups, act: { kind: "clearGroups" } })]
      : again && saved.state !== "read"
        ? [unread(BOX_TEXTS.groupsUnread, { label: BOX_TEXTS.readGroupsAgain, act: null }, checking)]
        : saved.state === "failed"
          ? [unread(BOX_TEXTS.groupsUnread, { label: BOX_TEXTS.readGroupsAgain, act: { kind: "readGroups" } })]
          : []),
    ...(projects.length === 0 ? [none] : []),
  ];
}

export function boxesView(
  projects: readonly TabProject[],
  answer: Known<BoxesResult>,
  tab: TabState = NO_TAB_STATE,
  groups: GroupsState = NO_GROUPS_STATE,
  /** How many previews a box made now gets (`shared/box-settings.ts`); null while that is not read. */
  previewsSet: number | null = null,
): BoxesView {
  // A name the box list has twice is no row's key: the project is ambiguous, the boxes get none.
  const twice =
    answer.state === "read" && boxListState(answer) === "read" ? namesTwice(answer.value.boxes) : new Set<string>();
  const keys = projectKeys(projects, twice);
  const saved = groups.saved.state === "read" ? groups.saved.value : null;
  const placed = (row: Omit<RowBase, "move">): RowBase => ({
    ...row,
    move:
      saved === null || row.group === null
        ? null
        : { label: BOX_TEXTS.moveToGroup, act: { kind: "move", group: row.group, title: row.title } },
  });
  const projectBase = ({ id, title, rootPath }: TabProject) =>
    placed({ key: id, group: keys.get(id) ?? null, projectId: id, title, rootPath });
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
  const boxBase = (name: string) =>
    placed({
      key: boxRowKey(name),
      group: twice.has(name) ? null : boxKey(name),
      projectId: null,
      title: called(name),
      rootPath: null,
    });
  const finish = (rows: BoxRow[], others: BoxRow[], left: readonly SaidRow[]): BoxesView => ({
    projects: rows,
    others,
    sections: sectionsOf(rows, others, saved, groups.collapsed, saidFirst(projects, groups), left),
    pollMs: pollMs(answer, tab),
  });
  const states = boxStates(projects, answer, tab.pending);
  if (answer.state !== "read" || states.state !== "read") {
    // The setup says why a list can't be read and the section's head that it is read; a row only what it does not know.
    const line: RowLine = { text: states.state === "reading" ? BOX_TEXTS.checking : BOX_TEXTS.unread };
    return finish(
      projects.map((project) => plainRow(projectBase(project), line)),
      [],
      [],
    );
  }
  const list = answer.value;
  const read = states.value;
  const attachmentsOld = new Set(list.attachmentsOld);
  const homes = new Map(list.homesWithoutRecord.map((home) => [home.name, home]));
  const rows = read.projects.map(({ name, box, hint }, index): BoxRow => {
    const base = projectBase(projects[index]!);
    if (name === null) return plainRow(base, { text: hint });
    const activity = activityOf(name, read, tab, attachmentsOld, box);
    return boxRow(
      base,
      hint,
      name,
      box,
      activity,
      list.previewBase,
      homes.get(name) ?? null,
      read.jobs.get(name)?.asked === true,
      list.image?.askFirst === true,
      previewsSet,
    );
  });
  const others = read.others.map((box) =>
    boxRow(
      boxBase(box.name),
      box.name === NO_BOX ? BOX_TEXTS.sharedHint : BOX_TEXTS.noProject,
      box.name,
      box,
      activityOf(box.name, read, tab, attachmentsOld, box),
      list.previewBase,
      null,
      false,
      false,
      previewsSet,
    ),
  );
  // A name only a job, a request sent or a refusal knows (a box being made, or one that could not be).
  const shown = new Set([...rows, ...others].map((r) => r.name).filter((n) => n !== null));
  const known = [...read.jobs.keys(), ...tab.pending.keys(), ...tab.refusals.keys()];
  for (const name of new Set(known)) {
    if (shown.has(name) || !BOX_NAME_PATTERN.test(name)) continue;
    const activity = activityOf(name, read, tab, attachmentsOld, null);
    if (activity.busy === null && activity.notices.length === 0) continue;
    others.push(boxRow(boxBase(name), null, name, null, activity, list.previewBase));
  }
  const left: SaidRow = {
    key: "skipped",
    tone: "warning",
    title: BOX_TEXTS.skipped(list.skipped),
    line: {},
    button: null,
  };
  return finish(rows, others, list.skipped === 0 ? [] : [left]);
}

/** A dialog that asks to confirm one request: Set Up Again. */
export interface ConfirmDialog {
  title: string;
  text: string;
  /** What it takes, what stays and what goes, a line each. */
  facts: ReadonlyArray<{ label: string; value: string }>;
  confirm: string;
  request: TabRequest;
}

/**
 * The Set Up Again dialog; null for a name that is no box name. It says that the image
 * is built anew first and about how long that takes (B30).
 */
export function setUpDialog(name: string): ConfirmDialog | null {
  const renew = request({ action: "renew", name });
  if (renew === null) return null;
  return {
    title: BOX_TEXTS.setUpTitle(called(name)),
    text: BOX_TEXTS.setUpWhat,
    facts: BOX_TEXTS.setUpFacts,
    confirm: BOX_TEXTS.setUpConfirm,
    request: renew,
  };
}

export interface CreateDialog {
  title: string;
  text: string;
  /** The folder found and when it last changed, then what each choice means. */
  facts: ReadonlyArray<{ label: string; value: string }>;
  choices: ReadonlyArray<{ id: HomeChoice; label: string }>;
  confirm: string;
  /** Null (the button disabled) until one is chosen. */
  request: TabRequest | null;
}

/**
 * The dialog of *Create Box* for the project `project` where the box home `home` is there that no record gives to a
 * project (B29): the user says whether it is this project's, and nothing is chosen for them (`choice` null).
 */
export function createDialog(project: string, home: HomeWithoutRecord, choice: HomeChoice | null): CreateDialog {
  const { name, folder, changedAt } = home;
  return {
    title: BOX_TEXTS.createTitle(name),
    text: BOX_TEXTS.createWhat,
    facts: [
      { label: BOX_TEXTS.createFolder, value: folder },
      {
        label: BOX_TEXTS.createChanged,
        value: changedAt === null ? BOX_TEXTS.createChangedUnknown : yearClock(Date.parse(changedAt)),
      },
      ...BOX_TEXTS.createFacts,
    ],
    choices: HOME_CHOICES.map((id) => ({ id, label: BOX_TEXTS.createChoices[id] })),
    confirm: BOX_TEXTS.create,
    request: choice === null ? null : request({ action: "new", name, project, home: choice }),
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

/**
 * The delete dialog with its option on or off and what was typed; null for the shared box, which is never deleted.
 * With data, the request exists only when `typed` equals the box name exactly: no trimming, case counts (B25). The
 * option names what goes: the box's chats and settings, never the project folder (B29).
 */
export function deleteDialog(name: string, withData: boolean, typed: string): DeleteDialog | null {
  const rm = request(withData ? { action: "rm", name, data: true } : { action: "rm", name });
  if (rm === null) return null;
  return {
    title: BOX_TEXTS.removeTitle(called(name)),
    text: withData ? BOX_TEXTS.removeAllWhat : BOX_TEXTS.removeWhat,
    option: BOX_TEXTS.removeData,
    optionHint: BOX_TEXTS.removeDataHint,
    typeName: withData ? { hint: BOX_TEXTS.removeTypeName(name), label: BOX_TEXTS.removeTypeNameLabel } : null,
    confirm: withData ? BOX_TEXTS.removeAllConfirm : BOX_TEXTS.removeConfirm,
    request: withData && typed !== name ? null : rm,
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
