import type { QueueAnswer, QueueRead, QueueStep } from "../shared/queue-rpc";
import {
  QUEUE_LIMITS,
  type Cause,
  type EntryStatus,
  type QueueStatus,
  type Standstill,
  type WaitReason,
} from "../shared/queue-status";
import { GB } from "../shared/box-memory";
import { behind, movedTo, takenOut, type LineWaits } from "../shared/queue-order";
import { clock, dayClock } from "./clock";
import { listOf } from "./count";
import type { Known } from "./known";
import type { ListRow, RowLine } from "./list";
import type { OverviewPart } from "./overview-view";
import { numberSign, QUEUE_TEXTS } from "./queue-texts";

/*
 * What the Queue tab says of the daemon's status (`QueueStatus` in shared/queue-status.ts), without React. It finds
 * nothing out by itself: each state, cause and reason has its sentence here, and the type checks that none is left out.
 */

const T = QUEUE_TEXTS;
type Press = keyof typeof T.presses;
/** What an entry's row or what it opens can be pressed for. */
export type EntryPress = Extract<
  Press,
  "openChat" | "goOn" | "tryAgain" | "merged" | "done" | "edit" | "move" | "skip" | "remove"
>;
/** What the status row's button does. */
export type StatusPress = Extract<Press, "pause" | "resume" | "turnOn" | "saveAgain" | "readAgain">;

export interface TextFact {
  label: string;
  value: string;
}

/** The names Paseo gives its models and modes, by their IDs; one it doesn't name is said by its ID. */
export interface Names {
  models: ReadonlyMap<string, string>;
  modes: ReadonlyMap<string, string>;
}

/** `bytes` in GB with at most one decimal: what is free rounded down, what is needed up, so the two never look equal. */
const free = (bytes: number) => `${Math.floor((bytes / GB) * 10) / 10} GB`;
const needs = (bytes: number) => `${Math.ceil((bytes / GB) * 10 - 1e-6) / 10} GB`;

const DAY = 24 * 60 * 60_000;
/** A time as a row says it: with its weekday if it is not today's, and with its date once the weekday would say too little. */
const when = (at: number, now: number) => (Math.abs(now - at) < 6 * DAY ? clock(at, now) : dayClock(at));

type Entries = readonly Pick<EntryStatus, "number" | "title">[];
/** An entry as its row names it. */
export const nameOf = ({ number, title }: Pick<EntryStatus, "number" | "title">) => `${numberSign(number)} ${title}`;
const named = (entries: Entries | null, number: number) => {
  const entry = entries?.find((e) => e.number === number);
  return entry === undefined ? numberSign(number) : nameOf(entry);
};

// ---- The status ----

/** What stops the queue, as its status row says it. */
export function causeText(cause: Cause, entries: Entries | null): string {
  if (!("number" in cause)) return T.causes[cause.why];
  if (cause.why === "notStarted") return T.causes.notStarted(named(entries, cause.number));
  return T.causes[cause.why](cause.number);
}

export interface StatusView {
  /** The project's name; `Queue` while it isn't known. */
  title: string;
  /** The project whose mark stands before it, null for the queue's own icon. */
  project: string | null;
  line: RowLine;
  press: StatusPress | null;
  /** Whether that button is the tab's main one. */
  main: boolean;
  facts: TextFact[];
  /** The Claude account's line, whose value is drawn as a piece. */
  account: { name: string | null; title: string; how: string | null } | null;
  notes: string[];
  /** Whether it is open by itself: what its line leaves unsaid has to be read to go on. */
  opens: boolean;
}

/** What stops the queue where the numbers of a start say nothing of it: they are not shown then. */
const NO_NUMBERS: readonly Standstill[] = [
  "settingsUnread",
  "settingsInvalid",
  "choices",
  "unreadable",
  "elsewhere",
  "unsaved",
];

/** What `cause` means and what to do; a queue that is paused or off has its own button in the row, not *Try Again*. */
function causeNotes({ why }: Cause, state: QueueStatus["state"]): string[] {
  const { causeNotes, unsavedAtRest, presses } = T;
  if (why === "unsaved" && (state === "paused" || state === "off"))
    return [causeNotes.unsaved[0], unsavedAtRest(presses[state === "paused" ? "resume" : "turnOn"].label)];
  return [...((causeNotes as Partial<Record<Cause["why"], readonly string[]>>)[why] ?? [])];
}

export function statusView(status: QueueStatus): StatusView {
  const { state, cause, places, project, entries } = status;
  const shown = state === "stopped" ? cause : null;
  const notes = cause === null ? [] : causeNotes(cause, state);
  const numbers = status.measuredAt !== null && !(cause !== null && NO_NUMBERS.some((why) => why === cause.why));
  const { facts, account } = numbers ? roomFacts(status) : { facts: [], account: null };
  if (status.account.is === "unknown" && status.account.lasting && numbers)
    notes.push(T.lasting[status.account.why as keyof typeof T.lasting] ?? T.someUnknown);
  else if (numbers && !status.allKnown) notes.push(T.someUnknown);
  const base = {
    title: project?.name ?? T.queue,
    project: project === null || project.name === null ? null : project.id,
    facts,
    account,
    notes,
    opens: shown !== null && NO_NUMBERS.some((why) => why === shown.why),
  };
  const line = (word: string, dot: "on" | "off" | "bad", text: string | null): RowLine => ({
    state: { word, dot },
    text,
  });
  switch (state) {
    case "running":
      return { ...base, line: line(T.state.running, "on", runningText(status)), press: "pause", main: false };
    case "paused":
      return { ...base, line: line(T.state.paused, "off", T.pausedLine), press: "resume", main: true };
    case "off":
      return { ...base, line: line(T.state.off, "off", T.offLine), press: "turnOn", main: true };
    case "stopped":
    case "notHere": {
      const press = cause?.why === "unsaved" ? "saveAgain" : cause?.why === "unreadable" ? "readAgain" : null;
      const text = cause === null ? null : causeText(cause, entries);
      return { ...base, line: line(T.state.stopped, "bad", text), press, main: press !== null };
    }
  }
  /** Where it runs: how many places are taken, or the first thing that isn't known, once it was asked for. */
  function runningText({ setup, measuredAt }: QueueStatus): string | null {
    if (measuredAt === null) return null;
    if (places.taken === null) return T.placesUnknown;
    return setup === "unknown" ? T.setupUnknown : T.places(places.taken, places.most);
  }
}

function roomFacts(status: QueueStatus): Pick<StatusView, "facts" | "account"> {
  const F = T.facts;
  const { places, hostMemory, boxMemory, account, settings, state, setup, now } = status;
  const { own, others, taken, most } = places;
  // The row says how many are taken, or that it isn't known: then who takes them, else how many.
  const inLine = state === "running" && !(taken !== null && setup === "unknown");
  const asked = needs((settings.is === "read" ? settings.values.memoryGb : 0) * GB);
  const memory = (fact: QueueStatus["hostMemory"]) => {
    if (fact.is === "known") return F.free(free(fact.free), needs(fact.needs));
    return fact.is === "atRest" ? F.atRest : F.freeUnknown(asked);
  };
  const facts = [
    ...(!inLine
      ? [{ label: F.places, value: taken === null ? F.unknown : F.taken(taken, most) }]
      : taken === 0
        ? []
        : [{ label: F.takenBy, value: F.holders(own, others) }]),
    { label: F.memory, value: memory(hostMemory) },
    { label: F.box, value: memory(boxMemory) },
  ];
  switch (account.is) {
    case "room":
      return { facts, account: { name: account.account, title: account.label, how: F.room } };
    case "none": {
      const until = account.until === null ? null : when(account.until, now);
      return { facts, account: { name: account.account, title: account.label, how: F.noRoom(until) } };
    }
    case "unknown":
      if (account.why === "noAccount") return { facts, account: { name: null, title: F.noAccount, how: null } };
      return account.account === null
        ? { facts, account: { name: null, title: F.unknown, how: null } }
        : { facts, account: { name: account.account, title: account.label ?? account.account, how: F.roomUnknown } };
    case "notAsked":
      return { facts, account: { name: null, title: F.unknown, how: null } };
  }
}

/** Whether something the tab should show of the queue could not be read, which its head says. */
export const unreadIn = ({ cause, measuredAt, allKnown }: QueueStatus): boolean =>
  cause !== null && NO_NUMBERS.some((why) => why === cause.why)
    ? cause.why === "unreadable" || cause.why === "settingsUnread" || cause.why === "settingsInvalid"
    : measuredAt !== null && !allKnown;

/** The steps to be done elsewhere before anything can start, and where each is done: a tab, or box mode's guide. */
export function firstSteps({ first }: Pick<QueueStatus, "first">) {
  const steps = first.map((step) => ({
    ...T.first[step],
    key: step,
    to: step === "gateway" ? ("claude" as const) : step === "boxMode" ? ("guide" as const) : ("boxes" as const),
  }));
  return { steps, title: T.first.title(steps.length), doFirst: T.first.doFirst(steps.length) };
}

/** Whether the daemon refuses every change now, so nothing that changes the queue can be pressed. */
export const locked = ({ first }: Pick<QueueStatus, "first">): boolean =>
  first.some((step) => step === "boxMode" || step === "setup");

/** Whether the tab leads through setting the queue up instead of showing it as turned off. */
export const setsUp = ({ state, missing, settings, entries, closed }: QueueStatus): boolean =>
  state === "notHere" ||
  (state === "off" &&
    settings.is === "read" &&
    (missing.length > 0 || (entries !== null && closed !== null && entries.length + closed.length === 0)));

/** What stands under *Turn on the queue*, and whether it can be turned on; `model`: whether the tab shows one as chosen. */
export function turnOnView(status: QueueStatus, model: boolean): { hint: string; ready: boolean } {
  const { steps, doFirst } = firstSteps(status);
  const missing = status.missing.filter((what) => what !== "model" || !model);
  if (steps.length > 0) return { hint: doFirst, ready: false };
  if (missing.length > 0) return { hint: T.setUp.choose(missing), ready: false };
  return { hint: onceOn(status), ready: true };
}

/** What starts once the queue is on: *Reset…* leaves the entries, so there may be some already. */
function onceOn({ entries, cause }: QueueStatus): string {
  const { ready, starts, goesOn, waitsForYou, stopped, unread } = T.setUp;
  if (cause !== null) return stopped(causeText(cause, entries));
  if (entries === null) return unread;
  if (entries.length === 0) return ready;
  // Only the next one waits for nothing but the queue.
  const next = entries.find((entry) => entry.state === "waiting" && entry.reason.why === "off");
  if (next !== undefined) return starts(nameOf(next));
  return entries.some(({ state }) => state === "starting" || state === "working") ? goesOn : waitsForYou;
}

// ---- The entries ----

/** Why an entry waits, as its row says it. */
export function reasonText(reason: WaitReason, status: Pick<QueueStatus, "entries" | "now">): string {
  const R = T.reasons;
  const { entries, now } = status;
  switch (reason.why) {
    case "after":
    case "notFirst":
    case "chatUnknown":
      return R[reason.why](named(entries, reason.number));
    case "starting":
      return R.notFirst(named(entries, reason.number));
    case "stopped":
      return "number" in reason.cause || ["unsaved", "unreadable", "elsewhere"].includes(reason.cause.why)
        ? R.stopped
        : causeText(reason.cause, entries);
    case "setupUnknown":
      return T.setupUnknown;
    case "chatsUnknown":
      return T.placesUnknown;
    case "chats":
      return R.chats(reason.most);
    case "hostMemory":
    case "boxMemory":
      return R[reason.why](free(reason.free), needs(reason.needs));
    case "account":
      return R.account(reason.until === null ? null : when(reason.until, now));
    case "accountUnknown":
      return reason.lasting ? R.accountLasting : R.accountUnknown;
    default:
      return R[reason.why];
  }
}

export interface EntryView {
  number: number;
  title: string;
  lead: NonNullable<ListRow["lead"]>;
  line: RowLine;
  /** The state's word alone, which a sentence after a press names. */
  word: string;
  press: EntryPress | null;
  facts: TextFact[];
  notes: string[];
  presses: EntryPress[];
  /** Whether it is open by itself: it stops the queue, and what it opens says how to go on. */
  opens: boolean;
  /** Whether it waits for the owner. */
  yours: boolean;
}

export function entryView(entry: EntryStatus, status: QueueStatus, names: Names): EntryView {
  const { entries, now } = status;
  const O = T.opened;
  const { number, text, since, waitedForBy } = entry;
  const task = { label: O.task, value: text };
  const then = waitedForBy.map((n) => named(entries, n));
  const base = { number, title: nameOf(entry), opens: false, yours: false, lead: { icon: "MessageSquare" } };
  if (entry.state === "waiting") {
    const skipped = entry.reason.why === "skipped";
    const text = reasonText(entry.reason, status);
    return {
      ...base,
      lead: { icon: "Clock" },
      line: { state: { word: T.waiting, dot: "off" }, ...(skipped ? { look: text } : { text }) },
      word: T.waiting,
      press: skipped ? "edit" : null,
      facts: [{ label: O.added, value: when(since, now) }, task],
      notes: [],
      presses: skipped ? ["move", "remove"] : ["edit", "move", "remove"],
      yours: skipped,
    };
  }
  const { model, mode } = entry.startedWith;
  const startedWith = {
    label: O.startedWith,
    value: `${names.models.get(model) ?? model}, ${names.modes.get(mode) ?? mode}`,
  };
  const hasChat = entry.chat === "open";
  const open: EntryPress | null = hasChat ? "openChat" : null;
  /** A state's line: what asks for a look in yellow; as it was last where Paseo doesn't say how it is now. */
  const line = (word: string, text: string): RowLine =>
    entry.asOf === null
      ? { look: word, text }
      : { state: { word: T.asOf(word, when(entry.asOf, now)), dot: "off" }, text: T.silent };
  const reason = "detail" in entry && entry.detail !== null ? [{ label: O.reason, value: entry.detail }] : [];
  const close: EntryPress[] = ["merged", "done", "skip"];
  switch (entry.state) {
    case "starting":
      return {
        ...base,
        line: { state: { word: T.starting[0], dot: "busy" }, text: T.starting[1] },
        word: T.starting[0],
        press: null,
        facts: [startedWith, task],
        notes: [],
        presses: [],
      };
    case "working": {
      const W = T.working;
      const known: RowLine =
        entry.doing === "account"
          ? { state: { word: T.forAccount, dot: "off" } }
          : {
              state: { word: W.word, dot: "on" },
              text: entry.doing === "background" ? W.background : W.since(when(since, now)),
            };
      return {
        ...base,
        line: entry.asOf === null ? known : line(W.word, ""),
        word: W.word,
        press: open,
        facts: [startedWith, task],
        notes: [],
        presses: [],
      };
    }
    case "needsYou": {
      const N = T.needsYou;
      const { why } = entry;
      const interrupted = why === "interrupted";
      const at = { label: interrupted ? O.interrupted : O.unclearSince, value: when(since, now) };
      return {
        ...base,
        line: line(N.word, N[why]),
        word: N.word,
        press: interrupted ? "goOn" : open,
        facts: [...(interrupted || why === "unclear" ? [at] : []), ...reason, startedWith],
        notes: [...(interrupted ? [O.continues] : []), ...(why === "unclear" ? [O.holds] : []), O.closes(then)],
        presses: [...(interrupted && hasChat ? (["openChat"] as const) : []), ...close],
        opens: why === "unclear",
        yours: true,
      };
    }
    case "yourTurn": {
      const Y = T.yourTurn;
      return {
        ...base,
        line: line(Y.word, Y[entry.why]),
        word: Y.word,
        press: open,
        facts: [
          { label: O.resting, value: when(since, now) },
          ...(then.length === 0 ? [] : [{ label: O.waitsForIt, value: listOf(then) }]),
          startedWith,
          task,
        ],
        notes: [O.closes(then)],
        presses: close,
        yours: true,
      };
    }
    case "notStarted": {
      const N = T.notStarted;
      return {
        ...base,
        lead: { tone: "danger" },
        line: { state: { word: N.word, dot: "bad" }, text: N[entry.why] },
        word: N.word,
        press: "tryAgain",
        facts: [...reason, startedWith, task],
        notes: [O.until],
        presses: ["skip"],
        opens: true,
        yours: true,
      };
    }
    case "startUnclear": {
      const S = T.startUnclear;
      const looks = entry.why === "noTask" && hasChat;
      return {
        ...base,
        lead: { tone: "warning" },
        line: { look: S.word, text: S[entry.why] },
        word: S.word,
        press: looks ? "openChat" : "tryAgain",
        facts: [...reason, startedWith, task],
        notes: [looks ? O.looksForTask : O.looksForChat, O.until],
        presses: looks ? ["tryAgain", "skip"] : ["skip"],
        opens: true,
        yours: true,
      };
    }
  }
}

/** The same row in an app that gives a tab no way to a chat: nothing in it can be pressed for one. */
export const withoutChat = (view: EntryView): EntryView => ({
  ...view,
  press: view.press === "openChat" ? null : view.press,
  presses: view.presses.filter((press) => press !== "openChat"),
});

/**
 * The entry whose button is the main one of the list: the one that stops the queue, else the first that waits for the
 * owner; none while something above the list is to be done first.
 */
export function nextOf(status: QueueStatus, views: readonly EntryView[]): number | null {
  if (firstSteps(status).steps.length > 0 || statusView(status).main) return null;
  const { cause } = status;
  const pressed = views.filter(({ press }) => press !== null);
  const stops = cause !== null && "number" in cause ? pressed.find((v) => v.number === cause.number) : undefined;
  return (stops ?? pressed.find(({ yours }) => yours))?.number ?? null;
}

// ---- The closed ones ----

type ClosedStatus = NonNullable<QueueStatus["closed"]>[number];
export interface ClosedView {
  number: number;
  title: string;
  icon: string;
  line: string;
  /** Whether the queue still has its task, which the opened row shows. */
  kept: boolean;
}

/** The newest first. */
export function closedViews({ closed, now }: Pick<QueueStatus, "closed" | "now">): ClosedView[] {
  const icons = { merged: "GitMerge", done: "Check", skipped: "SkipForward" } as const;
  return [...(closed ?? [])].reverse().map((entry: ClosedStatus) => {
    const kept = entry.text !== null;
    const line = T.closedAs[entry.how === "skipped" && kept ? "kept" : entry.how](when(entry.at, now));
    return { number: entry.number, title: nameOf(entry), icon: icons[entry.how], line, kept };
  });
}

// ---- What became of a press ----

export interface Said {
  tone: "warning" | "danger";
  text: string;
  /** The press of the status row it asks for once more: with that button it goes too. */
  again?: StatusPress;
}

/** What to say of `answer` to a press of an entry's button, null for nothing: its row shows what became of it. */
export function entrySaid(
  answer: QueueAnswer,
  press: EntryPress,
  { word, press: inRow }: Pick<EntryView, "word" | "press">,
  status: Pick<QueueStatus, "entries" | "now">,
): Said | null {
  const A = T.after;
  const { label } = T.presses[press];
  const again = (text: string) => `${text}${press === inRow ? "." : " below."}`;
  switch (answer.is) {
    case "done":
      return null;
    case "held":
      return { tone: "warning", text: heldText(answer.reason, status) };
    case "refused":
      return { tone: "warning", text: answer.why === "stale" ? again(A.stale(label)) : T.refused[answer.why] };
    case "unsaved":
      // Paseo had the message by then: only that it goes on was not noted.
      if (press === "goOn") return { tone: "warning", text: A.continueUnknown };
      return { tone: "danger", text: press === inRow ? A.unsavedHere(label) : A.unsaved(label) };
    case "unknown":
      return { tone: "warning", text: press === "goOn" ? A.continueUnknown : again(A.unknown(label, word)) };
    default:
      return { tone: "warning", text: A[answer.is] };
  }
}

/** What waiting alone, or a chat that ends, may give a start. */
const ROOM: readonly WaitReason["why"][] = ["chats", "hostMemory", "boxMemory", "account"];

function heldText(reason: WaitReason, status: Pick<QueueStatus, "entries" | "now">): string {
  if (reason.why === "paused") return T.after.heldPaused;
  const text = reasonText(reason, status);
  // A name or a number at its beginning stays as it is written.
  const inside = /^(The|It|All|No|Box|Setup|Free|Paseo)\b/.test(text) && !text.startsWith("Paseo") ? lower(text) : text;
  return ROOM.includes(reason.why) ? T.after.held(inside) : T.after.heldElse(inside);
}
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** What to say of `answer` to a press of the status row's button, or of *Turn Off*. */
export function statusSaid(answer: QueueAnswer, press: StatusPress | "turnOff"): Said | null {
  const A = T.after;
  const { label } = T.presses[press];
  switch (answer.is) {
    case "done":
      return null;
    case "held":
      return { tone: "warning", text: T.refused.changed };
    case "refused":
      return { tone: "warning", text: T.refused[answer.why] };
    case "unsaved":
      return press === "saveAgain"
        ? { tone: "danger", text: A.stillUnsaved, again: press }
        : { tone: "danger", text: A.unsavedHere(label) };
    case "unknown":
      return { tone: "warning", text: A.unknownHere(label) };
    case "unreadable":
      return press === "readAgain"
        ? { tone: "warning", text: A.stillUnread, again: press }
        : { tone: "warning", text: A.unreadable };
    default:
      return { tone: "warning", text: A[answer.is] };
  }
}

/** Whether `said` still holds where the status row now offers `press`: the queue is read and saved again by itself too. */
export const saidHolds = ({ again }: Said, press: StatusPress | null): boolean =>
  again === undefined || again === press;

/** What a dialog says of an `answer` that left it open; `typed`: something the owner typed stands in it. */
export function dialogSaid(answer: QueueAnswer, dialog: "add" | "edit" | "other"): string | null {
  const D = T.dialog;
  const typed = dialog !== "other";
  switch (answer.is) {
    case "done":
      return null;
    case "held":
      return T.refused.changed;
    case "refused":
      if (answer.why === "stale") return typed ? D.staleText : D.stale;
      return T.refused[answer.why];
    case "unsaved":
      return typed ? D.unsavedText : D.unsaved;
    case "unknown":
      return dialog === "add" ? D.unknownAdd : D.unknown;
    default:
      return T.after[answer.is];
  }
}

/** What stands under the settings after a change of them that did not go through. */
export function settingSaid(answer: QueueAnswer): Said | null {
  const S = T.setting;
  if (answer.is === "unsaved") return { tone: "danger", text: S.unsaved };
  if (answer.is === "unknown") return { tone: "warning", text: S.unknown };
  return statusSaid(answer, "turnOn");
}

// ---- The dialogs ----

type Line = readonly { number: number; title: string; waits?: LineWaits }[];
const lineOf = (entries: readonly EntryStatus[]): Line => entries;

/** When an entry is to start: `now` as it is set now, or what the step names (`QueueStep`). */
export type StartChoice = "now" | "above" | "none";

/** What is typed of an entry. `start` null: not chosen yet. */
export interface Typed {
  title: string;
  text: string;
  start: StartChoice | null;
}

const waitsIn = (entries: readonly EntryStatus[], number: number | null): LineWaits | undefined =>
  lineOf(entries).find((e) => e.number === number)?.waits;

/**
 * What is chosen of the entry `number` as its dialog opens, or of a new one (null). Null after a skip: when it starts is
 * the owner's word.
 */
export const startOf = (entries: readonly EntryStatus[], number: number | null): StartChoice | null =>
  number === null ? "above" : waitsIn(entries, number)?.on === "skipped" ? null : "now";

/**
 * What there is to choose of when the entry `number` starts, or a new one (null). How it is now is one of them, by the
 * entry it really waits for, which another one may stand below by now. None where there is nothing to choose.
 */
export function startOptions(
  entries: readonly EntryStatus[],
  number: number | null,
): { is: StartChoice; label: string }[] {
  const D = T.dialog;
  const at = number === null ? entries.length : entries.findIndex((e) => e.number === number);
  const above = at < 1 ? undefined : entries[at - 1];
  const waits = waitsIn(entries, number);
  const afterAbove = above === undefined ? [] : [{ is: "above" as const, label: T.reasons.after(nameOf(above)) }];
  if (waits?.on === "entry")
    return [
      { is: "now", label: T.reasons.after(named(entries, waits.number)) },
      ...(above?.number === waits.number ? [] : afterAbove),
      { is: "none", label: D.beside },
    ];
  // With nothing above it to wait for, only its owner's word was lacking.
  if (above === undefined) return waits?.on === "skipped" ? [{ is: "above", label: D.mayStart(false) }] : [];
  return [...afterAbove, { is: number === null || waits?.on === "skipped" ? "none" : "now", label: D.beside }];
}

/** Whether the title, and the task, is longer than it may be. */
export const tooLong = ({ title, text }: Typed) =>
  [title.trim().length > QUEUE_LIMITS.title, text.length > QUEUE_LIMITS.text] as const;

/** Whether an entry can be made of what is typed, with these to choose from. */
export const whole = (typed: Typed, options: ReturnType<typeof startOptions>): boolean =>
  typed.title.trim() !== "" &&
  typed.text.trim() !== "" &&
  !tooLong(typed).includes(true) &&
  (options.length === 0 || options.some(({ is }) => is === typed.start));

/** What *Add Entry* sends. A title goes without the spaces around it, so the daemon counts what `tooLong` counts. */
export const addStep = ({ title, text, start }: Typed): QueueStep => ({
  do: "add",
  title: title.trim(),
  text,
  waits: start === "none" ? "none" : "above",
});

/** What *Save* sends of the entry `number`, of what differs from what the queue has; null where nothing does. */
export function editStep(
  number: number,
  { title: typed, text, start }: Typed,
  was: { title: string; text: string | null },
): QueueStep | null {
  const title = typed.trim();
  const changed = {
    ...(title === was.title ? {} : { title }),
    ...(text === was.text ? {} : { text }),
    ...(start === null || start === "now" ? {} : { waits: start }),
  };
  return Object.keys(changed).length === 0 ? null : { do: "edit", number, ...changed };
}

export interface MoveView {
  rows: { number: number; title: string; line: string; moves: boolean }[];
  /** What the step names: the entry it is to stand above, null for the end. */
  before: number | null;
  /** Whether it stands elsewhere than now. */
  moved: boolean;
  /** Where one press up or down puts it, null at an end: the entry it then stands above, `null` for the end. */
  up: { before: number | null } | null;
  down: { before: number | null } | null;
  facts: TextFact[];
}

/** The line with the entry `number` above `before` (undefined: where it stands), and what then waits for what. */
export function moveView(
  entries: readonly EntryStatus[],
  number: number,
  before: number | null | undefined,
  words: ReadonlyMap<number, string>,
): MoveView | null {
  const D = T.dialog;
  const line = lineOf(entries);
  const entry = line.find((e) => e.number === number);
  if (entry?.waits === undefined) return null;
  const here = line[line.indexOf(entry) + 1]?.number ?? null;
  // One that it was put above has gone since: it stands where it is.
  const wanted = before === undefined || (before !== null && !line.some((e) => e.number === before)) ? here : before;
  const after = movedTo(line, number, wanted) ?? line;
  const at = after.findIndex((e) => e.number === number);
  const waits = after[at]?.waits ?? { on: "none" };
  const waitFor = after.filter((e) => e.waits?.on === "entry" && e.waits.number === number);
  const numberAt = (index: number) => after[index]?.number ?? null;
  return {
    rows: after.map((e) => ({
      number: e.number,
      title: nameOf(e),
      line: words.get(e.number) ?? "",
      moves: e.number === number,
    })),
    before: wanted,
    moved: wanted !== here,
    up: at === 0 ? null : { before: numberAt(at - 1) },
    down: at === after.length - 1 ? null : { before: numberAt(at + 2) },
    facts: [
      {
        label: D.thenWaitsFor,
        value:
          waits.on === "entry"
            ? named(line, waits.number)
            : waits.on === "skipped"
              ? D.yourWord
              : waits.on === "none"
                ? D.asChosen
                : D.nothing,
      },
      { label: D.waitsForIt, value: waitFor.length === 0 ? D.none : listOf(waitFor.map(nameOf)) },
    ],
  };
}

/** Who waits for the entry `number`, and what each waits for once it is deleted. */
export function removeFacts(entries: readonly EntryStatus[], number: number): TextFact[] {
  const D = T.dialog;
  const line = lineOf(entries);
  const left = takenOut(line, number);
  return line
    .filter((e) => e.waits?.on === "entry" && e.waits.number === number)
    .map((e) => {
      const waits = left.find((other) => other.number === e.number)?.waits ?? behind(undefined);
      const value =
        waits.on === "entry"
          ? D.thenFor(nameOf(e), named(line, waits.number))
          : waits.on === "skipped"
            ? D.thenForWord(nameOf(e))
            : D.thenForNothing(nameOf(e));
      return { label: D.waitsForIt, value };
    });
}

/** What the *Skip* dialog says of the entry, by whether a chat has its task. */
export function skipText(entry: EntryStatus): { text: string; facts: readonly TextFact[] } {
  const D = T.dialog;
  if (entry.state === "startUnclear") return { text: D.skipUnclear, facts: D.unclearFacts };
  return { text: entry.state === "notStarted" ? D.skipFailed : D.skipChat, facts: [] };
}

// ---- The Overview ----

/** The Overview's row: what the tab would say first. */
export function queuePart(answer: Known<QueueRead>): OverviewPart {
  const O = T.overview;
  if (answer.state === "reading") return { line: O.checking, tone: "muted", pill: "Checking" };
  if (answer.state === "failed") return { line: O.unread, tone: "danger", pill: "Not working" };
  const status = answer.value;
  const { state, entries, settings } = status;
  if (settings.is === "read" ? setsUp(status) : state === "notHere")
    return { line: O.notSetUp, tone: "muted", pill: "Not set up" };
  switch (state) {
    case "notHere":
    case "off":
      return { line: T.state.off, tone: "muted", pill: "Off" };
    case "paused":
      return { line: O.paused, tone: "success", pill: null };
    case "stopped":
      return { line: O.stopped, tone: "danger", pill: "Not working" };
    case "running": {
      const names: Names = { models: new Map(), modes: new Map() };
      const yours = (entries ?? []).filter((entry) => entryView(entry, status, names).yours).length;
      if (yours > 0) return { line: O.waits(yours), tone: "warning", pill: "Needs a look" };
      const { taken, most } = status.places;
      const line = taken === null ? O.runningOnly : O.running(T.places(taken, most));
      return { line, tone: "success", pill: null };
    }
  }
}
