import { entryLabel, NOT_GRANTED } from "../shared/assignment";
import {
  boxActionPlan,
  HOME_CHOICES,
  NO_BOX,
  BOX_NAME_TAKEN,
  BOX_STILL_THERE,
  FILES_IN_CHANGE,
  FILES_OF_OTHERS,
  KEPT_WITHOUT_RECORD,
  BUILD_NOT_ALLOWED,
  LINKED_FILES,
  OTHER_PROJECTS_DATA,
  PODMAN_STEP_REFUSED,
  PREVIEW_PORT_TAKEN,
  SHARED_HISTORY_NAME,
  STOPPED_WITH_PLUGIN,
  type BoxAction,
  type BoxJobAction,
  type BoxActionInput,
  type BoxJob,
  type Forceable,
  FORCEABLE,
  type HomeChoice,
  WORKTREES_IN_PROJECT,
} from "../shared/box-actions";
import { boxKey, groupsOf, OTHER_SECTION, projectKey, type BoxGroups } from "../shared/box-groups";
import type { IdleStopped } from "../shared/box-idle";
import type { BoxMemoryView } from "../shared/box-memory";
import { MORE_PREVIEW_PORTS } from "../shared/box-record";
import type { BoxHolds } from "../shared/box-programs";
import type { BoxSettings } from "../shared/box-settings";
import type { BoxUpdateFailure, BoxUpdateInput, BoxUpdatesView } from "../shared/box-updates";
import { BOX_NAME_PATTERN, boxNameOf, previewAddress, previewsOf, safePreview, type Box } from "../shared/boxes";
import type { ClaudeStatus } from "../shared/claude-rpc";
import type { PreviewBase } from "../shared/preview-base";
import type { ClaudeSettings } from "../shared/claude-settings";
import type { ProjectOwner } from "../shared/project-owner";
import type { BoxesResult, HomeWithoutRecord, ProjectStatus } from "../shared/rpc";
import type { ResetOffer } from "./settings-update";
import { BOX_TEXTS, IMAGE_UNSURE, type CallRefusalReason, type UpdateRefusalReason } from "./boxes-texts";
import { projectHomes } from "./order-view";
import { previewFacts, tailnetPorts, type RowFact } from "./box-ports-view";
import { programsLine } from "./box-programs-view";
import { idleLine, idleStoppedText } from "./box-idle-view";
import { memoryLine, ranOutLately, ranOutLine } from "./box-memory-view";
import { accountViews, type AccountView, type MeterView } from "./claude-view";
import { clock, dayClock, yearClock } from "./clock";
import { count, listOf } from "./count";
import type { Known } from "./known";
import type { LeadTone, RowLine } from "./list";
import type { ReadAgainView } from "./read-again";
import { SNAPSHOTS_TEXTS } from "./snapshots-view";
import { RAN_OUT, sentences, SUMMARY_TEXTS } from "./ui-texts";
import {
  boxLine,
  boxListRead,
  boxListState,
  imageWorkSince,
  boxNoNetwork,
  boxRuns,
  boxStateFact,
  boxStates,
  jobEnded,
  runHoldsUp,
  runMoves,
  runUnderWay,
  signsOf,
  underWayNames,
  updatesMove,
  updatesOnHold,
  updatesRead,
  type BoxesRead,
  type BoxUpdate,
} from "./box-state";

/*
 * What the Boxes tab shows and what it may send, worked out without React, so the tests read it as
 * the owner does. Everything from the box list is shown as plain text; a preview only as an address
 * `safePreview` keeps. The only requests the tab sends are the `TabRequest`s made here: an action
 * and a box name of the box name pattern, `data: true` only from the delete dialog's option, `force: true` only from
 * the dialog that says what ends with the box. Own
 * groups only sort the rows into sections: no request takes anything from them.
 */

declare const madeHere: unique symbol;
/** A request for the action call; only this module makes one, and the screen sends nothing else. */
export type TabRequest = Readonly<BoxActionInput> & { readonly [madeHere]: true };

/**
 * The one maker of requests: `{ action, name }`, with `data: true` for a delete with its data and `force: true` for a
 * forced stop or restart; frozen, or null for any the daemon's builder
 * (`boxActionPlan`) refuses, by its rules alone.
 */
function request(input: BoxActionInput): TabRequest | null {
  const copy = { ...input };
  return boxActionPlan(copy).ok ? (Object.freeze(copy) as TabRequest) : null;
}

/** In `TabState`'s maps by box name, the entry for all boxes (*Update All* and its waiting); no box has this name. */
export const ALL_BOXES = "";

/** A refused call, kept by the screen per box name until the next one from that row. */
export interface CallRefusal<Reason = CallRefusalReason | UpdateRefusalReason> {
  /** Tells refusals apart, so closing one does not close the next. */
  id: number;
  reason: Reason;
  /** Only when the call itself failed: its error, said in the opened row ("Last error"). */
  details: string | null;
  /** What was asked for, where the call itself may fail though the daemon took it (`withoutTaken`). */
  sent?: Sent;
}

/** What a call asked for, and the signs of it in the list when it was sent (`signsOf`). */
export interface Sent {
  asked: TabRequest | BoxUpdateInput;
  before: readonly string[];
}

/** `asked` as it is sent now, beside the list read last (`last`); undefined where that says nothing of it. */
export function sentNow(asked: Sent["asked"], last: Known<BoxesResult>): Sent | undefined {
  const before = last.state === "read" ? signsOf(asked, last.value) : null;
  return before === null ? undefined : { asked, before };
}

/**
 * The refusals but for each call that only failed on its way back: the list read since says that the daemon took it.
 * The same map when that is none.
 */
export function withoutTaken(refusals: TabState["refusals"], last: Known<BoxesResult>): TabState["refusals"] {
  if (last.state !== "read") return refusals;
  const taken = ({ reason, sent }: CallRefusal) =>
    reason === "error" &&
    sent !== undefined &&
    signsOf(sent.asked, last.value)?.some((sign) => !sent.before.includes(sign)) === true;
  const left = [...refusals].filter(([, refusal]) => !taken(refusal));
  return left.length === refusals.size ? refusals : new Map(left);
}

/** What the screen keeps between answers. */
export interface TabState {
  /** Actions sent whose job the boxes answer does not show yet, by box name. */
  pending: ReadonlyMap<string, BoxAction>;
  /** What was asked of the updates and is not answered yet, by box name (`ALL_BOXES` for all). */
  asked: ReadonlyMap<string, BoxUpdateInput["ask"]>;
  /** The latest refused call per box name (`ALL_BOXES` for all). */
  refusals: ReadonlyMap<string, CallRefusal>;
  /** The preview that did not open last, per box name until the next press there; its number tells it from the next. */
  unopened: ReadonlyMap<string, number>;
  /**
   * The last change of a project's services or account that was not saved, wherever it was made, by `PART:PROJECT` until
   * one of that part is, with the sentence it was refused with; its number tells it from the next.
   */
  unsaved: ReadonlyMap<string, { id: number; said: string }>;
  /** Keys of the notices closed with ✕. */
  dismissed: ReadonlySet<string>;
}

export const NO_TAB_STATE: TabState = {
  pending: new Map(),
  asked: new Map(),
  refusals: new Map(),
  unopened: new Map(),
  unsaved: new Map(),
  dismissed: new Set(),
};

/** The refusal a call's answer (or its error) stands for, or null when it did what it was asked for. */
export function refusalOf<Reason extends CallRefusal["reason"] = never>(
  result: { ok: true } | { ok: false; reason: Reason } | Error,
  id: number,
  sent?: Sent,
): CallRefusal<Reason | "error"> | null {
  if (result instanceof Error)
    return { id, reason: "error", details: result.message, ...(sent === undefined ? {} : { sent }) };
  return result.ok ? null : { id, reason: result.reason, details: null };
}

/**
 * How often the list is read: every 2 s while a job is under way (`underWayNames`), an update moves
 * (`updatesMove`), a running box gets its new memory limit soon or the box image is worked on, else every minute.
 */
export const POLL_FAST_MS = 2_000;
export const POLL_MS = 60_000;

export function pollMs(answer: Known<BoxesResult>, tab: TabState): number {
  if (tab.pending.size > 0) return POLL_FAST_MS;
  if (answer.state !== "read") return POLL_MS;
  const { image, updates, memory } = answer.value;
  if (imageWorkSince(answer) !== undefined) return POLL_FAST_MS;
  if (image?.job?.state === "running" || updatesMove(updates) || memory.moving) return POLL_FAST_MS;
  return underWayNames(answer.value).length > 0 ? POLL_FAST_MS : POLL_MS;
}

/**
 * What the list's head says of how old the tab is (`again`), at `now`: while the box image is worked on, the list shown
 * counts with when it was read, and beside what else the head says stands that this is why it is not read anew (B319).
 * What was never read and has not failed is still being read, as without that work.
 */
export function duringImageWork<T extends Pick<ReadAgainView, "hint" | "at" | "failed">>(
  again: T,
  answer: Known<BoxesResult>,
  now: number,
): T {
  if (answer.state !== "read" || imageWorkSince(answer) === undefined || again.hint === null) return again;
  const at = imageWorkSince(answer) === null || again.at === null ? null : boxListRead(answer.value, again.at);
  const read = at === null ? [] : [SUMMARY_TEXTS.updated(clock(at, now))];
  const failed = again.failed ? [SUMMARY_TEXTS.notAllRead] : [];
  return { ...again, at, hint: sentences([...read, ...failed, BOX_TEXTS.imageWork]) };
}

/** What happened to a row's box, under the row until it is dismissed. */
export interface RowNotice {
  /** For dismissing it. */
  key: string;
  tone: "warning" | "danger";
  text: string;
  /** What of the project it is about, where that is not its box. */
  of?: ProjectPart;
}

/** What a press on a button of a row does: sends a request, opens a preview, opens a dialog, or reads the groups again. */
export type RowAct =
  | { kind: "send"; request: TabRequest }
  | { kind: "preview"; name: string; link: PreviewLink }
  /** The command that opens the previews at `ports` to the other devices in the tailnet, to copy (B49). */
  | { kind: "otherDevices"; title: string; ports: readonly number[] }
  | { kind: "setUp" | "update"; name: string }
  /** `back`: the project whose files are the box's, which can be taken back with it (B52). */
  | { kind: "delete"; name: string; back: FilesAfter | null }
  /** Outside box mode: a new box, said what becomes of the project's files; and the files of one without a box (B52). */
  | { kind: "give" | "takeBack"; name: string; project: string }
  /** Stop or restart a box in which something runs (B47). */
  | { kind: "force"; action: Forceable; name: string }
  /** Update a box that waits until nothing runs in it all the same, which ends what does (B316). */
  | { kind: "forceUpdate"; name: string }
  /** The Files screen of the box (client/box-files-screen.tsx). */
  | { kind: "files"; name: string }
  /** The Snapshots screen of the box (client/snapshots-screen.tsx). */
  | { kind: "snapshots"; name: string }
  /** *Update All*'s dialog. */
  | { kind: "updateAll" }
  /** Asks the updates for something that takes no dialog: to end the waiting of a box or of all. */
  | { kind: "ask"; input: BoxUpdateInput }
  | { kind: "create"; project: string; home: HomeWithoutRecord }
  | { kind: "move"; group: string; title: string }
  /** The memory the box may use. */
  | { kind: "memory"; name: string; title: string }
  /** Whether the box runs on while nothing runs in it (B48). */
  | { kind: "keepRunning"; name: string; keep: boolean }
  /** The image's build dialog, which a new box's button opens while the user was not asked yet (B38). */
  | { kind: "image" }
  | { kind: "clearGroups" }
  | { kind: "readGroups" };

/** A button of a row. Without an act (null) it only says its word: its box is busy, and it can't be pressed. */
export interface RowButton {
  label: string;
  act: RowAct | null;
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
  /** The box's state with its dot (`boxLine`), how it is with its updates (`BoxUpdate`), or why there is no box. */
  line: RowLine;
  /**
   * What comes next for the box: Create Box, Update, Start, its preview, Restart while it runs without a network, or to
   * force what it was just too much in use for.
   */
  button: RowButton | null;
  notices: RowNotice[];
  /** Whether the box is there, running or not. */
  there: boolean;
  /** In the opened row: only what the row does not say already. */
  facts: RowFact[];
  /** In the opened row: what else can be done with the box. */
  buttons: RowButton[];
}

/** *Update All* in a row of its own above the boxes: how far it is, what became of the last one, or why it did not start. */
export interface RunRow {
  tone: LeadTone | null;
  title: string;
  line: RowLine;
  button: RowButton | null;
  notices: RowNotice[];
  /** In the opened row; it opens nothing while there are none. */
  facts: Array<{ label: string; value: string }>;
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
 * The dialog that is drawn, null for none: the Clear Groups dialog only while the offer to clear the groups holds, and
 * one that changes a document (the groups, or a box's memory or the languages in the boxes' settings) only while that is readable. Once
 * that is over (the groups cleared, a read that failed, or written by another app) the dialog is dropped, also when it
 * unmounted during its own write and never closed itself, and it never reopens unasked later. Any other dialog stays.
 */
export function dialogShown<D extends { kind: string }>(
  dialog: D | null,
  { clear, groups, settings }: { clear: ResetOffer | null; groups: BoxGroups | null; settings: BoxSettings | null },
): D | null {
  switch (dialog?.kind) {
    case "clearGroups":
      return clear === null ? null : dialog;
    case "move":
    case "groups":
      return groups === null ? null : dialog;
    case "memory":
    case "languages":
      return settings === null ? null : dialog;
    default:
      return dialog;
  }
}

export interface BoxesView {
  /** One per project, in the order given. */
  projects: BoxRow[];
  /** Boxes no project maps to, in the order of the list, then names only a job or a refusal knows. */
  others: BoxRow[];
  /** The rows of `projects` and `others`, each once, in sections; never empty. */
  sections: BoxSection[];
  /** *Update All* under way or just over; null while there is nothing to say of it. */
  run: RunRow | null;
  /** The press at the list's head that updates all boxes; null while it could change nothing (`runHoldsUp`), or for no box. */
  updateAll: RowButton | null;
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
export const called = (name: string) => (name === NO_BOX ? BOX_TEXTS.shared : name);

/** What the row knows about the box's latest job and the latest refused call. */
interface Activity {
  /** The action under way, from a job or a request sent. */
  busy: BoxJobAction | null;
  notices: RowNotice[];
  /** The technical reason of what went wrong last: a refused call's error, else a job's fixed reason; null for none. */
  error: string | null;
  /** What was asked for last and found the box in use, where it can be forced; null once its notice is closed. */
  force: Forceable | null;
}

/** How a *Take Project Back* ends that may have begun: then some files are back and some may not be. */
const STOPS_MIDWAY: ReadonlySet<NonNullable<BoxJob["reason"]>> = new Set([
  PODMAN_STEP_REFUSED.takeBack,
  STOPPED_WITH_PLUGIN,
  "timed out",
  "ended by a signal",
]);

/**
 * What a job that failed for a reason with a way out of its own says: why, and what to do, so the opened row needs no
 * reason apart; null for every other one.
 */
function knownFailure(
  name: string,
  { action, reason, port, back }: Pick<BoxJob, "action" | "reason" | "port" | "back">,
  inPlace: boolean,
): string | null {
  // The box is gone, whatever kept its project's files from coming back.
  if (back === "files") return BOX_TEXTS.notAllBack(called(name), true);
  if (action === "takeBack" && reason !== null && STOPS_MIDWAY.has(reason))
    return BOX_TEXTS.notAllBack(called(name), false);
  switch (reason) {
    case OTHER_PROJECTS_DATA:
      return BOX_TEXTS.otherProjectsData(called(name));
    case KEPT_WITHOUT_RECORD:
      return BOX_TEXTS.keptWithoutRecord(called(name));
    case BOX_NAME_TAKEN:
      return BOX_TEXTS.boxThere(called(name), name === NO_BOX, inPlace);
    case PREVIEW_PORT_TAKEN:
      return BOX_TEXTS.portTaken(
        action,
        called(name),
        port ?? null,
        port !== undefined && port <= MORE_PREVIEW_PORTS.last,
        inPlace,
      );
    case SHARED_HISTORY_NAME:
      return BOX_TEXTS.sharedHistoryName(called(name));
    case BUILD_NOT_ALLOWED:
      return BOX_TEXTS.buildNotAllowed(BOX_TEXTS.verbs[action], called(name));
    case LINKED_FILES:
      return BOX_TEXTS.linkedFiles(BOX_TEXTS.verbs[action], called(name));
    case BOX_STILL_THERE:
      return BOX_TEXTS.boxStillThere(called(name));
    case FILES_IN_CHANGE:
      return BOX_TEXTS.filesInChange(BOX_TEXTS.verbs[action], called(name));
    case FILES_OF_OTHERS:
      return BOX_TEXTS.filesOfOthers(called(name));
    case WORKTREES_IN_PROJECT:
      return BOX_TEXTS.worktreesInProject(BOX_TEXTS.verbs[action], called(name), inPlace);
    default:
      return null;
  }
}

const isActionRefusal = (reason: CallRefusal["reason"]): reason is CallRefusalReason => reason in BOX_TEXTS.refusals;

/** What a refused call says under the row of `name` (`ALL_BOXES`: of all). */
function refused(name: string, { id, reason }: CallRefusal): RowNotice {
  const text = isActionRefusal(reason)
    ? BOX_TEXTS.refusals[reason](called(name))
    : BOX_TEXTS.updateRefusals[reason](called(name), name === NO_BOX);
  return { key: `call:${name}:${id}`, tone: "danger", text };
}

/** What a box's failed update says under its row; when it was and the fixed reason stand in the opened row. */
function updateFailed(name: string, { reason, port, at }: BoxUpdateFailure, inPlace: boolean): RowNotice {
  const text =
    knownFailure(name, { action: "update", reason, port }, inPlace) ??
    BOX_TEXTS.couldNot(BOX_TEXTS.verbs.update, called(name), true);
  return { key: `update:${name}:${at}`, tone: "danger", text };
}

/** The boxes that lack something until they are set up again, as the daemon's answer names them. */
interface SetUpAgain {
  attachmentsOld: ReadonlySet<string>;
  caMissing: ReadonlySet<string>;
}

/**
 * `inPlace`: the box has no project, so its row opens in the list; a project's opens the project's sheet. `base`: of the
 * preview addresses.
 */
function activityOf(
  name: string,
  base: PreviewBase,
  read: BoxesRead,
  tab: TabState,
  { attachmentsOld, caMissing }: SetUpAgain,
  box: Box | null,
  inPlace: boolean,
): Activity {
  const busy = read.busy(name);
  if (busy !== null) return { busy, notices: [], error: null, force: null };
  const notices: RowNotice[] = [];
  let error: string | null = null;
  let force: Forceable | null = null;
  const refusal = tab.refusals.get(name);
  if (refusal) {
    notices.push(refused(name, refusal));
    error = refusal.details;
  }
  const job = read.jobs.get(name);
  if (job) {
    const key = `job:${name}:${job.startedAt}`;
    const ended = jobEnded(job);
    if (ended === "inUse") {
      const asked = FORCEABLE.find((action) => action === job.action) ?? null;
      if (box !== null && boxRuns(box) && !tab.dismissed.has(key)) force = asked;
      const text =
        force === null ? BOX_TEXTS.inUse(called(name)) : BOX_TEXTS.inUseForce(called(name), BOX_TEXTS.force[force]);
      notices.push({ key, tone: "warning", text });
    } else if (ended === "failed" || ended === "refused") {
      const known = knownFailure(name, job, inPlace);
      const text = known ?? BOX_TEXTS.couldNot(BOX_TEXTS.verbs[job.action], called(name), job.reason !== null);
      notices.push({ key, tone: "danger", text });
      if (known === null) error ??= job.reason;
    }
    const address = job.moved === undefined ? null : previewAddress(base, job.moved.to);
    if (job.moved !== undefined && address !== null)
      notices.push({
        key: `${key}:moved`,
        tone: "warning",
        text: BOX_TEXTS.portMoved(called(name), address, job.moved.from, job.taken),
      });
  }
  const update = box === null ? null : read.update(box);
  if (update?.kind === "failed") notices.push(updateFailed(name, update.failure, inPlace));
  const unopened = tab.unopened.get(name);
  if (unopened !== undefined)
    notices.push({ key: `preview:${name}:${unopened}`, tone: "danger", text: BOX_TEXTS.previewFailed });
  if (box !== null && boxNoNetwork(box))
    notices.push({ key: `network:${name}`, tone: "danger", text: BOX_TEXTS.noNetworkNotice(called(name)) });
  if (caMissing.has(name))
    notices.push({ key: `ca:${name}`, tone: "danger", text: BOX_TEXTS.caMissing(called(name), inPlace) });
  if (attachmentsOld.has(name))
    notices.push({
      key: `attachments:${name}`,
      tone: "warning",
      text: BOX_TEXTS.attachmentsOld(called(name), inPlace),
    });
  return { busy: null, notices: notices.filter((n) => !tab.dismissed.has(n.key)), error, force };
}

/** What of a project is written on its own, and said at its row when it was not saved, also after its sheet was closed. */
export const PROJECT_PARTS = ["services", "account", "messages", "schedules"] as const;
export type ProjectPart = (typeof PROJECT_PARTS)[number];

function unsavedOf(projectId: string, { unsaved, dismissed }: TabState): RowNotice[] {
  return PROJECT_PARTS.flatMap((of): RowNotice[] => {
    const held = unsaved.get(`${of}:${projectId}`);
    const key = `unsaved:${of}:${projectId}:${held?.id}`;
    if (held === undefined || dismissed.has(key)) return [];
    return [{ key, tone: "danger", text: BOX_TEXTS.unsaved[of](held.said), of }];
  });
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
 * record gives to a project (`home`), *Create Box* asks first (`createDialog`), and so it does where the box gets the
 * project's files, which are not its own yet (`files`, `giveDialog`); `asked`: the job under way did. While
 * the image has to be built and the user has not agreed to that (`needsAsk`), it opens the build dialog (B38).
 */
function nextButton(
  { projectId }: RowBase,
  name: string,
  box: Box | null,
  busy: BoxJobAction | null,
  preview: PreviewLink | null,
  home: HomeWithoutRecord | null,
  asked: boolean,
  needsAsk: boolean,
  files: RowFiles,
): RowButton | null {
  // Another user's stay theirs, so nothing changes hands.
  const gives = files === "yours" || files === "partly" || files === "unknown";
  const restarts = box !== null && boxNoNetwork(box);
  if (busy === "new")
    return projectId === null
      ? null
      : { label: home !== null || asked || gives ? BOX_TEXTS.createAsk : BOX_TEXTS.create, act: null };
  if (busy === "start") return { label: BOX_TEXTS.start, act: null };
  if (busy === "restart") return { label: BOX_TEXTS.restart, act: null };
  if (busy === "update") return { label: BOX_TEXTS.update, act: null };
  if (busy !== null) return null;
  if (box === null && projectId !== null && needsAsk) return { label: BOX_TEXTS.createAsk, act: { kind: "image" } };
  // The project by its id: the plugin makes the box for exactly this project's folder.
  if (box === null && projectId !== null && home !== null)
    return { label: BOX_TEXTS.createAsk, act: { kind: "create", project: projectId, home } };
  if (box === null && projectId !== null && gives)
    return { label: BOX_TEXTS.createAsk, act: { kind: "give", name, project: projectId } };
  if (box === null)
    return projectId === null ? null : sends({ label: BOX_TEXTS.create }, { action: "new", name, project: projectId });
  if (restarts) return sends({ label: BOX_TEXTS.restart }, { action: "restart", name });
  if (!boxRuns(box)) return sends({ label: BOX_TEXTS.start }, { action: "start", name });
  return preview === null ? null : { label: BOX_TEXTS.preview, act: { kind: "preview", name, link: preview } };
}

/** Whose the files of a row's project are (B52); null in box mode, where nothing is said of them, and without a project. */
type RowFiles = ProjectOwner | "unknown" | null;

/** What *Delete Box* says of the project's files: `project` can be taken back with it; null where that can't be offered. */
export interface FilesAfter {
  project: string | null;
}

/** What the delete dialog of a box says of its project's files; null where they are the user's anyway. */
function filesAfter(owned: RowFiles, project: string | null): FilesAfter | null {
  if (owned === null || owned === "yours") return null;
  return { project: owned === "box" || owned === "partly" ? project : null };
}

/** Whose the files of the project folder `rootPath` are, by the daemon's answer. */
function filesIn({ projectOwners }: Pick<BoxesResult, "projectOwners">, rootPath: string): RowFiles {
  if (projectOwners === null) return null;
  if (!projectOwners.read) return "unknown";
  return projectOwners.projects.find(({ project }) => project === rootPath)?.files ?? "yours";
}

/** A row without a box to act on: `line` says why. */
function plainRow({ move, rootPath, ...base }: RowBase, line: RowLine): BoxRow {
  return {
    ...base,
    name: null,
    line,
    button: null,
    there: false,
    notices: [],
    facts: rootPath === null ? [] : [{ label: BOX_TEXTS.facts.folder, value: rootPath }],
    buttons: move === null ? [] : [move],
  };
}

/**
 * What the opened row says of the box's updates (`known`: the plugin can read what waits): how it is with them, unless it
 * is up to date, or why it can't be updated, and its last one's failure until one succeeds, also while it waits for the
 * next. `shared`: it is the shared box.
 */
function updateFacts(update: BoxUpdate, known: boolean, shared: boolean): BoxRow["facts"] {
  const { update: label, updateLast } = BOX_TEXTS.facts;
  const { failure, cannot } = update;
  const failed = failure === null ? null : BOX_TEXTS.updateFailedAt(dayClock(Date.parse(failure.at)), failure.reason);
  const last = failed === null ? [] : [{ label: updateLast, value: failed }];
  if (cannot !== null && update.kind !== "waiting")
    return [{ label, value: BOX_TEXTS.updateCannot(cannot, shared) }, ...last];
  switch (update.kind) {
    case "current":
      return last;
    case "failed":
      return last.map(({ value }) => ({ label, value }));
    case "waiting": {
      const value = BOX_TEXTS.updateWaitsFor[update.for ?? "turn"];
      return [{ label, value, ...(update.for === "use" ? { waits: true as const } : {}) }, ...last];
    }
    case "available":
      return [{ label, value: known ? BOX_TEXTS.updateHow : BOX_TEXTS.updateUnknown }, ...last];
  }
}

/** A box's updates for its row: how it is with them, and whether this tab just asked to end its waiting, or to force it. */
interface RowUpdate {
  update: BoxUpdate;
  /** Whether the plugin can read what waits; while it can't, no update is offered, as it could only fail. */
  known: boolean;
  ending: boolean;
  forcing: boolean;
}

const UP_TO_DATE: RowUpdate = {
  update: { kind: "current", failure: null, cannot: null },
  known: false,
  ending: false,
  forcing: false,
};

/** What asks for the user's agreement to the image build first (B38): any `build`, and the `make`ing of a box. */
interface Asks {
  build: boolean;
  make: boolean;
}

const NO_ASKS: Asks = { build: false, make: false };

/** A box is made from the image that is there, so only a missing one asks then. */
function asksOf({ image }: Pick<BoxesResult, "image">): Asks {
  const build = image?.askFirst === true;
  return { build, make: build && image?.present !== true };
}

/**
 * What `boxesView` found once for all rows: the settings as saved, or null while they can't be read, how the daemon found
 * the running boxes' memory (`shared/box-memory.ts`), and the boxes stopped as idle.
 */
interface ForAll {
  saved: BoxSettings | null;
  memory: BoxMemoryView | null;
  idle: ReadonlyMap<string, IdleStopped[number]>;
}
const NOTHING: ForAll = { saved: null, memory: null, idle: new Map() };

/** A row for the box name `name`, with its box from the list or none, and what else its line says (`hint`). */
function boxRow(
  base: RowBase,
  hint: string | null,
  name: string,
  box: Box | null,
  { busy, notices, error, force }: Activity,
  previewBase: PreviewBase,
  home: HomeWithoutRecord | null = null,
  asked = false,
  { build: askBuild, make: askMake }: Asks = NO_ASKS,
  { saved, memory: held, idle }: ForAll = NOTHING,
  { update, known, ending, forcing }: RowUpdate = UP_TO_DATE,
  owned: RowFiles = null,
): BoxRow {
  const acts = BOX_NAME_PATTERN.test(name);
  const running = box !== null && boxRuns(box);
  const addresses = (box === null ? [] : previewsOf(box)).flatMap((value) => safePreview(value, previewBase) ?? []);
  const reported = box === null ? null : boxStateFact(box);
  const [preview = null, ...more] = running ? addresses.map((address) => ({ address, base: previewBase })) : [];
  // The first one is the row's own button; like it, none while the box is busy or without a network.
  const further = (busy !== null || (box !== null && boxNoNetwork(box)) ? [] : more).map((link, index): RowButton => ({
    label: BOX_TEXTS.previewNth(index + 2),
    act: { kind: "preview", name, link },
  }));
  const tailnet = tailnetPorts(addresses, previewBase);
  const waits = update.kind === "waiting";
  const updateLook =
    update.kind === "failed" ? BOX_TEXTS.updateFailed : update.kind === "available" ? BOX_TEXTS.updateAvailable : null;
  const ranOut = held === null ? null : ranOutLine(held, name, saved !== null);
  const news = held !== null && ranOutLately(held, name);
  const looks = [news ? RAN_OUT : null, updateLook];
  // Only of a box that stands still, and not while something is done with it.
  const stopped = running || busy !== null ? null : (idle.get(name) ?? null);
  // In place of the hint, for which its line has no room then, nor beside what happened to its memory.
  const says = stopped !== null ? idleStoppedText(stopped) : news ? null : hint;
  // While the box is made or its files change hands, how it was before is over.
  const notYours = owned === "yours" || owned === "unknown" || busy !== null ? null : owned;
  const filesSay = notYours === null ? null : box === null ? BOX_TEXTS.filesLine[notYours] : BOX_TEXTS.filesOfBox;
  const plain = plainRow(base, {
    state:
      waits && ending
        ? { word: BOX_TEXTS.endingWait, dot: "busy" }
        : waits && forcing
          ? { word: BOX_TEXTS.underWay.update, dot: "busy" }
          : boxLine(box, busy),
    look: looks.filter((look) => look !== null).join(" · ") || null,
    text:
      box === null && filesSay !== null
        ? filesSay
        : [waits && !ending && !forcing ? BOX_TEXTS.updateWaits : null, says]
            .filter((part) => part !== null)
            .join(" · ") || null,
  });
  /** What a button that opens a dialog does: its box busy, it only says its word. */
  const free = (act: RowAct) => (busy === null ? act : null);
  const updates: RowButton = {
    label: BOX_TEXTS.update,
    // While the user has not agreed to builds, an update could only fail (B38).
    act: free(askBuild ? { kind: "image" } : { kind: "update", name }),
  };
  const canUpdate = box !== null && acts && known && !waits && update.cannot === null;
  // The row's own button while there is one to get, but for a box without a network, which has to be restarted first.
  const updateNext =
    canUpdate && busy === null && !boxNoNetwork(box) && (update.kind === "available" || update.kind === "failed");
  const next = nextButton(base, name, box, busy, preview, home, asked, askMake, owned);
  const forced: RowButton | null =
    force === null ? null : { label: BOX_TEXTS.force[force], act: { kind: "force", action: force, name } };
  const button = forced ?? (updateNext ? updates : next);
  const stopWaiting: RowButton = {
    label: BOX_TEXTS.stopWaiting,
    act:
      ending || forcing || update.kind !== "waiting" || update.for === null
        ? null
        : { kind: "ask", input: { ask: "stopWaiting", name } },
  };
  // Only of a box that waits for that: nothing else that holds up an update goes with what runs in the box (B316).
  const forceUpdate: RowButton[] =
    update.kind === "waiting" && update.for === "use"
      ? [{ label: BOX_TEXTS.forceUpdate, act: ending || forcing ? null : { kind: "forceUpdate", name } }]
      : [];
  const setUp: RowButton = {
    label: BOX_TEXTS.setUp,
    act: free(askBuild ? { kind: "image" } : { kind: "setUp", name }),
  };
  const files: RowButton = { label: BOX_TEXTS.files, act: free({ kind: "files", name }) };
  const snapshots: RowButton = { label: SNAPSHOTS_TEXTS.open, act: free({ kind: "snapshots", name }) };
  const remove: RowButton = {
    label: BOX_TEXTS.remove,
    act: free({ kind: "delete", name, back: name === NO_BOX ? null : filesAfter(owned, base.projectId) }),
  };
  const { projectId } = base;
  // Its box goes first: *Delete Box* takes the files back with it.
  const takeBack: RowButton[] =
    box !== null || projectId === null || name === NO_BOX || owned === null || owned === "yours" || owned === "unknown"
      ? []
      : [{ label: BOX_TEXTS.takeBack, act: free({ kind: "takeBack", name, project: projectId }) }];
  const memory: RowButton = { label: BOX_TEXTS.memory.open, act: { kind: "memory", name, title: base.title } };
  const whenIdle = saved === null || box === null || !acts ? null : idleLine(saved, stopped, name);
  const keeps = saved !== null && Object.hasOwn(saved.keepRunning, name);
  const keepRunning: RowButton = {
    label: keeps ? BOX_TEXTS.idle.stop : BOX_TEXTS.idle.keep,
    act: { kind: "keepRunning", name, keep: !keeps },
  };
  // Restart stands in the row while it runs, and without a network, as what comes next: once is enough.
  // Stop stays until its job ends, though the box may not run any more.
  const states =
    box === null || !(running || busy === "stop")
      ? []
      : [
          sends({ label: BOX_TEXTS.stop }, { action: "stop", name }),
          boxNoNetwork(box) || busy === "restart"
            ? null
            : sends({ label: BOX_TEXTS.restart }, { action: "restart", name }),
        ].flatMap((one) => (one === null ? [] : [busy === null ? one : { ...one, act: null }]));
  return {
    ...plain,
    name: acts ? name : null,
    button,
    there: box !== null,
    notices,
    facts: [
      ...plain.facts,
      ...(name === base.title ? [] : [{ label: BOX_TEXTS.facts.name, value: name }]),
      ...updateFacts(update, known, name === NO_BOX),
      ...previewFacts(addresses, previewBase, running && acts),
      ...(saved === null || addresses.length === 0 || addresses.length === saved.previews
        ? []
        : [
            {
              label: BOX_TEXTS.facts.previews,
              value: BOX_TEXTS.previewsDiffer(addresses.length, saved.previews),
            },
          ]),
      ...(saved === null || held === null || box === null || !acts
        ? []
        : [{ label: BOX_TEXTS.facts.memory, value: memoryLine(saved, held, name) }]),
      ...(ranOut === null ? [] : [{ label: BOX_TEXTS.facts.ranOut, value: ranOut }]),
      ...(whenIdle === null ? [] : [{ label: BOX_TEXTS.facts.idle, value: whenIdle }]),
      ...(reported === null ? [] : [{ label: BOX_TEXTS.facts.state, value: reported }]),
      ...(box === null || owned !== "box" || filesSay === null
        ? []
        : [{ label: BOX_TEXTS.facts.files, value: filesSay }]),
      ...(error === null ? [] : [{ label: BOX_TEXTS.facts.error, value: error }]),
    ],
    buttons: [
      ...(button !== next && next !== null ? [next] : []),
      ...further,
      ...(tailnet.length === 0
        ? []
        : [
            {
              label: BOX_TEXTS.servers.otherDevices.open,
              act: { kind: "otherDevices", title: base.title, ports: tailnet },
            } as const,
          ]),
      // Its files are the box's to give, so only while it runs.
      ...(running && acts ? [files] : []),
      // The shared box has no project folder to take one of.
      ...(box !== null && acts && name !== NO_BOX ? [snapshots] : []),
      ...states,
      ...(waits && acts
        ? [stopWaiting, ...forceUpdate]
        : canUpdate && button?.label !== updates.label
          ? [updates]
          : []),
      ...(box !== null && acts ? [setUp] : []),
      // Only settings: a box that is busy can have them chosen too.
      ...(saved !== null && box !== null && acts ? [memory, ...(saved.idleHours === 0 ? [] : [keepRunning])] : []),
      ...plain.buttons,
      ...takeBack,
      // The shared box is never deleted: starts without a project run in it.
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

/** How long the row of an *Update All* that is through stays; one whose build failed stays until the next begins. */
export const RUN_SHOWN_MS = 24 * 60 * 60_000;

/** *Update All* in its row, from the updates of the list read at `checkedAt` and what this tab asked; null while there is nothing to say. */
function runRow(updates: BoxUpdatesView | null, checkedAt: string, tab: TabState): RunRow | null {
  const T = BOX_TEXTS.updateAll;
  const asked = tab.asked.get(ALL_BOXES);
  const refusal = tab.refusals.get(ALL_BOXES);
  const sent = refusal?.sent?.asked;
  const endsWaiting = sent !== undefined && "ask" in sent && sent.ask === "stopWaitingAll";
  const row = (patch: Partial<RunRow>): RunRow => {
    const { facts = [], notices = [] } = patch;
    const details = refusal?.details ?? null;
    return {
      tone: null,
      title: T.title,
      line: { text: refusal?.reason !== "error" ? T.refused : endsWaiting ? T.lostStop : T.lost },
      button: null,
      ...patch,
      notices: [...notices, ...(refusal === undefined ? [] : [refused(ALL_BOXES, refusal)])].filter(
        ({ key }) => !tab.dismissed.has(key),
      ),
      facts: details === null ? facts : [...facts, { label: BOX_TEXTS.facts.error, value: details }],
    };
  };
  if (updates === null) return row({ tone: "warning", title: T.unread, line: { text: T.unreadHint } });
  const { run, waiting } = updates;
  if (asked === "updateAll" && !runHoldsUp(updates)) return row({ line: { state: { word: T.starting, dot: "busy" } } });
  const button: RowButton = {
    label: BOX_TEXTS.stopWaiting,
    act: asked === undefined ? { kind: "ask", input: { ask: "stopWaitingAll" } } : null,
  };
  const ending: RowLine | null =
    asked === "stopWaitingAll" ? { state: { word: BOX_TEXTS.endingWait, dot: "busy" } } : null;
  const skipped = (run?.skipped ?? []).map(({ name, why }) => `${called(name)} (${T.skippedFor[why]})`);
  const facts = skipped.length === 0 ? [] : [{ label: T.skipped, value: listOf(skipped) }];
  const inUse = (names: readonly string[]) =>
    names.length === 0 ? [] : [{ label: T.inUse, value: listOf(names.map(called)) }];
  if (runUnderWay(run)) {
    const stop = waiting.length > 0 || run.waiting > 0 ? button : null;
    const hold = updatesOnHold(updates) ? [{ label: T.onHold, value: BOX_TEXTS.updateWaitsFor.settings }] : [];
    if (run.phase === "build" && hold.length > 0)
      return row({ line: ending ?? { text: T.held }, button: stop, facts: [...hold, ...facts] });
    if (run.phase === "build")
      return row({
        line: ending ?? { state: { word: T.building, dot: "busy" }, text: T.follow(run.waiting) },
        button: stop,
        facts,
      });
    const progress = T.progress(run);
    // Nothing spins while all that is left is to wait until boxes are free, which may take days.
    return row({
      line: ending ?? (runMoves(updates) ? { state: { word: progress, dot: "busy" } } : { text: progress }),
      button: stop,
      facts: [...hold, ...inUse(run.inUse), ...facts],
    });
  }
  // Several boxes that wait by a click each: their waiting ends at once here, that of one in its own row.
  const several = waiting.length > 1;
  const stop = several ? button : null;
  const beside = (text: string) => ending ?? { text: several ? `${text} · ${T.waitsToo(waiting.length)}` : text };
  if (run?.phase === "failed") {
    const { reason, updated, failed } = run;
    const at = run.endedAt ?? run.startedAt;
    const why =
      reason === BUILD_NOT_ALLOWED ? T.notAllowed : `${buildFailure(reason)} ${T.untouched(updated + failed > 0)}`;
    return row({
      tone: "danger",
      line: beside(T.buildFailed(dayClock(Date.parse(at)))),
      button: stop,
      notices: [{ key: `run:${at}`, tone: "danger", text: why }],
      facts: [...(reason === null ? [] : [{ label: BOX_TEXTS.facts.error, value: reason }]), ...facts],
    });
  }
  const ended = run === null || run.endedAt === null || run.total === 0 ? null : Date.parse(run.endedAt);
  if (run !== null && ended !== null && Date.parse(checkedAt) - ended < RUN_SHOWN_MS)
    return row({ line: beside(T.ended(T.progress(run), dayClock(ended))), button: stop, facts });
  if (several)
    return row({
      line: ending ?? { text: T.waits(waiting.length) },
      button: stop,
      facts: inUse(waiting.flatMap((box) => (box.for === "use" ? [box.name] : []))),
    });
  return refusal === undefined || tab.dismissed.has(refused(ALL_BOXES, refusal).key) ? null : row({});
}

/** Why *Update All*'s image build failed, in plain words. */
function buildFailure(reason: NonNullable<BoxUpdatesView["run"]>["reason"]): string {
  const says: Partial<Record<string, string>> = BOX_TEXTS.image.failed;
  return (reason === null ? undefined : says[reason]) ?? BOX_TEXTS.updateAll.failed;
}

/**
 * What stands under the setting *Update boxes automatically* (B41): with *Weekly* its last and its next time, or what is
 * missing before it can run. `answer`: the boxes answer, whose times are the daemon's.
 */
export function weeklyHint(updates: BoxSettings["updates"], answer: Known<BoxesResult>): string {
  const T = BOX_TEXTS.settings.weekly;
  if (updates === "off") return T.off;
  if (answer.state === "reading") return BOX_TEXTS.checking;
  if (answer.state !== "read" || answer.value.weekly === null) return T.unknown;
  if (asksOf(answer.value).build) return T.notAllowed;
  const { last, next } = answer.value.weekly;
  const follows = T.next(dayClock(Date.parse(next)));
  return last === null ? follows : `${T.last[last.result](dayClock(Date.parse(last.at)))}. ${follows}.`;
}

/**
 * What stands under the boxes' settings while they can't be read. `resetOffer`: held only while they are invalid, for the
 * daemon too. Else a read failed, of the app (the daemon goes on with what is saved) or of the daemon's file (it takes the
 * defaults), and the app can't tell which.
 */
export const unreadSettingsHint = (resetOffer: ResetOffer | null): string =>
  BOX_TEXTS.settings.unreadHint[resetOffer === null ? "error" : "invalid"];

/** The press that updates all boxes of the list read (`BoxesView.updateAll`); null where it could only fail. */
function updateAllButton(
  { boxes, updates, image }: Pick<BoxesResult, "boxes" | "updates" | "image">,
  tab: TabState,
): RowButton | null {
  if (updates === null) return null;
  const cannot = new Set(updates.cannot.map(({ name }) => name));
  if (boxes.every(({ name }) => cannot.has(name))) return null;
  if (runHoldsUp(updates) || tab.asked.has(ALL_BOXES)) return null;
  return {
    label: BOX_TEXTS.updateAll.open,
    act: asksOf({ image }).build ? { kind: "image" } : { kind: "updateAll" },
  };
}

export function boxesView(
  projects: readonly TabProject[],
  answer: Known<BoxesResult>,
  tab: TabState = NO_TAB_STATE,
  groups: GroupsState = NO_GROUPS_STATE,
  /** The boxes' settings as saved (`shared/box-settings.ts`); null while they are not read. */
  settings: BoxSettings | null = null,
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
  const finish = (
    rows: BoxRow[],
    others: BoxRow[],
    left: readonly SaidRow[],
    all: Pick<BoxesView, "run" | "updateAll"> = { run: null, updateAll: null },
  ): BoxesView => ({
    projects: rows,
    others,
    sections: sectionsOf(rows, others, saved, groups.collapsed, saidFirst(projects, groups), left),
    ...all,
    pollMs: pollMs(answer, tab),
  });
  /** A project's row with what of the project itself was not saved. */
  const told = (row: BoxRow, projectId: string): BoxRow => {
    const unsaved = unsavedOf(projectId, tab);
    return unsaved.length === 0 ? row : { ...row, notices: [...unsaved, ...row.notices] };
  };
  const asked = new Set([...tab.asked].flatMap(([name, ask]) => (ask === "update" ? [name] : [])));
  const states = boxStates(projects, answer, tab.pending, asked);
  if (answer.state !== "read" || states.state !== "read") {
    // The setup says why a list can't be read and the section's head that it is read; a row only what it does not know.
    const line: RowLine = { text: states.state === "reading" ? BOX_TEXTS.checking : BOX_TEXTS.unread };
    // An answer without the box list still says how far the updates are.
    const still = updatesRead(answer);
    return finish(
      projects.map((project) => told(plainRow(projectBase(project), line), project.id)),
      [],
      [],
      { run: still === null ? null : runRow(still.updates, still.checkedAt, tab), updateAll: null },
    );
  }
  const list = answer.value;
  const forAll: ForAll = {
    saved: settings,
    memory: list.memory,
    idle: new Map(list.idleStopped.map((one) => [one.name, one])),
  };
  const read = states.value;
  const again = { attachmentsOld: new Set(list.attachmentsOld), caMissing: new Set(list.caMissing) };
  const asks = asksOf(list);
  const updateOf = (box: Box | null): RowUpdate =>
    box === null
      ? UP_TO_DATE
      : {
          update: read.update(box),
          known: list.updates !== null,
          ending: tab.asked.get(box.name) === "stopWaiting" || tab.asked.get(ALL_BOXES) === "stopWaitingAll",
          forcing: tab.asked.get(box.name) === "force",
        };
  const homes = new Map(list.homesWithoutRecord.map((home) => [home.name, home]));
  const rows = read.projects.map(({ name, box, hint }, index): BoxRow => {
    const project = projects[index]!;
    const base = projectBase(project);
    if (name === null) return told(plainRow(base, { text: hint }), project.id);
    const activity = activityOf(name, list.previewBase, read, tab, again, box, false);
    const row = boxRow(
      base,
      hint,
      name,
      box,
      activity,
      list.previewBase,
      homes.get(name) ?? null,
      read.jobs.get(name)?.asked === true,
      asks,
      forAll,
      updateOf(box),
      filesIn(list, project.rootPath),
    );
    return told(row, project.id);
  });
  const others = read.others.map((box) =>
    boxRow(
      boxBase(box.name),
      box.name === NO_BOX ? BOX_TEXTS.sharedHint : BOX_TEXTS.noProject,
      box.name,
      box,
      activityOf(box.name, list.previewBase, read, tab, again, box, true),
      list.previewBase,
      null,
      false,
      asks,
      forAll,
      updateOf(box),
      // Its project is not in Paseo's list, so nothing was looked up: outside box mode the files are a box's user's.
      list.projectOwners === null ? null : "unknown",
    ),
  );
  // A name only a job, a request sent or a refusal knows (a box being made, or one that could not be).
  const shown = new Set([...rows, ...others].map((r) => r.name).filter((n) => n !== null));
  const known = [...read.jobs.keys(), ...tab.pending.keys(), ...tab.refusals.keys()];
  for (const name of new Set(known)) {
    if (shown.has(name) || !BOX_NAME_PATTERN.test(name)) continue;
    const activity = activityOf(name, list.previewBase, read, tab, again, null, true);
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
  return finish(rows, others, list.skipped === 0 ? [] : [left], {
    run: runRow(list.updates, read.checkedAt, tab),
    updateAll: updateAllButton(list, tab),
  });
}

/** A dialog that says what happens and what more there is to know, a line each, before its verb is pressed. */
interface TellingDialog {
  title: string;
  text: string;
  /** What it takes, what stays and what goes, a line each. */
  facts: ReadonlyArray<{ label: string; value: string }>;
  confirm: string;
}

/** A dialog that asks to confirm one request: Set Up Again, Force Stop and Force Restart. */
export interface ConfirmDialog extends TellingDialog {
  request: TabRequest;
}

/**
 * What an update or a Set Up Again sets a box up from (B53): a `new` image; the `last` one, as the boxes' settings are
 * invalid, for the daemon too, so it builds none; or `unsure`, as the app's read failed and it can't tell whether the
 * daemon's does (`unreadSettingsHint`).
 */
export type NextImage = "new" | "last" | "unsure";

/** Which image comes next, by the boxes' settings as read; `resetOffer`: held only while they are invalid. */
export const nextImage = (saved: Known<BoxSettings>, resetOffer: ResetOffer | null): NextImage =>
  saved.state !== "failed" ? "new" : resetOffer !== null ? "last" : "unsure";

/** `facts`, and while it is unsure whether an image is built, that, before what stays and what goes. */
const withImage = (facts: TellingDialog["facts"], image: NextImage): TellingDialog["facts"] =>
  image === "unsure" ? [...facts.slice(0, -2), IMAGE_UNSURE, ...facts.slice(-2)] : facts;

/**
 * The dialog of *Update*, for the box `name`, or of *Update All* (null), and what its verb asks for (B40), with the
 * `image` it takes.
 */
export function updateDialog(name: string | null, image: NextImage = "new"): TellingDialog & { input: BoxUpdateInput } {
  const T = BOX_TEXTS.updateAll;
  if (name === null) {
    const { what, facts } = image === "last" ? T.noImage : T;
    return {
      title: T.dialog,
      text: what,
      facts: withImage(facts, image),
      confirm: T.confirm,
      input: { ask: "updateAll" },
    };
  }
  const { what, facts } =
    image === "last" ? BOX_TEXTS.updateNoImage : { what: BOX_TEXTS.updateWhat, facts: BOX_TEXTS.updateFacts };
  return {
    title: BOX_TEXTS.updateTitle(called(name)),
    text: what,
    facts: withImage(facts, image),
    confirm: BOX_TEXTS.updateConfirm,
    input: { ask: "update", name },
  };
}

/**
 * The dialog of *Force Update* for the box `name`, which waits until nothing runs in it (B316): what ends, named as far as
 * `known` says what holds the box, and what its verb asks for; `image` as in `updateDialog`.
 */
export function forceUpdateDialog(
  name: string,
  known: Known<BoxHolds | null>,
  now: number,
  image: NextImage = "new",
): TellingDialog & { input: BoxUpdateInput } {
  const holds = known.state === "read" ? known.value : null;
  const { what, facts } =
    image === "last"
      ? BOX_TEXTS.forceUpdateNoImage
      : { what: BOX_TEXTS.forceUpdateWhat, facts: BOX_TEXTS.forceUpdateFacts };
  return {
    title: BOX_TEXTS.forceUpdateTitle(called(name)),
    text: what,
    facts: withImage(facts(holds === null ? null : programsLine(holds, now)), image),
    confirm: BOX_TEXTS.forceUpdateConfirm,
    input: { ask: "force", name },
  };
}

/**
 * The Set Up Again dialog; null for a name that is no box name. It says that the image
 * is built anew first and about how long that takes (B30), or what else `image` says, as in `updateDialog`.
 */
export function setUpDialog(name: string, image: NextImage = "new"): ConfirmDialog | null {
  const renew = request({ action: "renew", name });
  if (renew === null) return null;
  const { what, facts } =
    image === "last" ? BOX_TEXTS.setUpNoImage : { what: BOX_TEXTS.setUpWhat, facts: BOX_TEXTS.setUpFacts };
  return {
    title: BOX_TEXTS.setUpTitle(called(name)),
    text: what,
    facts: withImage(facts, image),
    confirm: BOX_TEXTS.setUpConfirm,
    request: renew,
  };
}

/** The dialog that stops or restarts the box `name` with what runs in it (B47); null for a name that is no box name. */
export function forceDialog(action: Forceable, name: string): ConfirmDialog | null {
  const forced = request({ action, name, force: true });
  if (forced === null) return null;
  return {
    title: BOX_TEXTS.forceTitle(action, called(name)),
    text: BOX_TEXTS.forceWhat[action],
    facts: BOX_TEXTS.forceFacts,
    confirm: BOX_TEXTS.forceConfirm[action],
    request: forced,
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

/** The dialog of *Create Box* for a project whose files the box gets (B52); null for a name that is no box name. */
export function giveDialog(name: string, project: string): ConfirmDialog | null {
  const make = request({ action: "new", name, project });
  if (make === null) return null;
  return {
    title: BOX_TEXTS.createTitle(called(name)),
    text: BOX_TEXTS.giveWhat,
    facts: BOX_TEXTS.giveFacts,
    confirm: BOX_TEXTS.create,
    request: make,
  };
}

/** The dialog of *Take Project Back* (B52); null for a name that is no box name. */
export function takeBackDialog(name: string, project: string): ConfirmDialog | null {
  const back = request({ action: "takeBack", name, project });
  if (back === null) return null;
  return {
    title: BOX_TEXTS.takeBackTitle(called(name)),
    text: BOX_TEXTS.takeBackWhat,
    facts: BOX_TEXTS.takeBackFacts,
    confirm: BOX_TEXTS.takeBackConfirm,
    request: back,
  };
}

export interface DeleteDialog {
  title: string;
  text: string;
  /** Whose the project's files are after it, and the option to take them back too (B52); null where they are not the box's. */
  back: {
    facts: ReadonlyArray<{ label: string; value: string }>;
    option: { label: string; hint: string } | null;
  } | null;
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
 * option names what goes: the box's chats and settings, never the project folder (B29). `back`: the project whose files
 * are the box's, and whether they are to be taken back too (`takes`).
 */
export function deleteDialog(
  name: string,
  withData: boolean,
  typed: string,
  back: (FilesAfter & { takes: boolean }) | null = null,
): DeleteDialog | null {
  const takes = back?.takes === true ? back.project : null;
  const project = takes === null ? {} : { project: takes };
  const rm = request({ action: "rm", name, ...(withData ? { data: true } : {}), ...project });
  if (rm === null) return null;
  return {
    title: BOX_TEXTS.removeTitle(called(name)),
    text: withData ? BOX_TEXTS.removeAllWhat : BOX_TEXTS.removeWhat,
    back:
      back === null
        ? null
        : {
            facts: back.project === null ? [BOX_TEXTS.removeFilesMaybe] : takes !== null ? [] : [BOX_TEXTS.removeFiles],
            option: back.project === null ? null : { label: BOX_TEXTS.removeBack, hint: BOX_TEXTS.removeBackHint },
          },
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
  const homeOf = settings === null ? null : projectHomes(settings, status);
  return (projectId) => {
    if (!settings || homeOf === null || settings.accounts.length === 0) return null;
    const { account: name, moved } = homeOf(projectId);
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
      how:
        moved !== null
          ? BOX_TEXTS.movedAccount
          : settings.projectAccounts[projectId] === name
            ? BOX_TEXTS.ownAccount
            : BOX_TEXTS.activeAccount,
      pill: view.pill,
      meters: view.meters,
      notice: view.notice,
    };
  };
}
