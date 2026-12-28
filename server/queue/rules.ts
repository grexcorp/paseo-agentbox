// What may happen to the queue, and what is next: pure functions over a queue as the store read it. `applyStep` is
// every change but a start: what the owner asks for in the app, and what the planner saw of a chat. `applyStart` is the
// one way to a start, and `whatHolds` the one answer to why none begins now. The store (`store.ts`) decides with them in
// its own turn, right before it writes.
//
// What is not listed here is refused. Only the owner's steps close an entry or change what one waits for: nothing seen
// of a chat does, whatever it says of itself, as an agent decides what its chat shows
// (docs/classes/agent-writable-state.md).
import { oneLine } from "../../shared/one-line";
import { boundText, trimAscii } from "../../shared/outside-text";
import { sameData } from "../../shared/same-data";
import {
  CLOSED_KEPT,
  DETAIL_MAX,
  MAX_ENTRIES,
  orderSchema,
  TEXT_MAX,
  TITLE_MAX,
  type Entry,
  type Order,
  type Queue,
  type Start,
  type StartedEntry,
  type Told,
  type WaitingEntry,
  type Waits,
} from "./format";

// ---- What is next, and what holds it up ----

/**
 * What is asked before every start beside the queue itself, each by the part that knows it: whether the queue is turned
 * on and the plugin not stopping, the setup, the number of chats, the free memory of the host and of the box, and the
 * Claude account.
 */
export const QUESTIONS = ["on", "setup", "chats", "hostMemory", "boxMemory", "account"] as const;
export type Question = (typeof QUESTIONS)[number];
/** An answer: only `room` lets a start through. `unknown` is an answer of its own, never told as `none`. */
export type Answer = "room" | "none" | "unknown";
export type Answers = Readonly<Record<Question, Answer>>;

/** Why nothing starts now. */
export type Hold =
  /** The owner paused the queue. */
  | { by: "paused" }
  /** The last write of the queue failed, so a start could not be noted either. */
  | { by: "unsaved" }
  /** The start of entry `number` is under way (`starting`), failed or unclear (`notStarted`), or it is not known whether its chat finished (`unclear`). */
  | { by: "starting" | "notStarted" | "unclear"; number: number }
  /** The queue changed, or was about to, while the start was reserved. */
  | { by: "changed" }
  /**
   * A start with new IDs takes the order of the settings, and there is none: project, model or mode is not chosen, Paseo
   * no longer has the project, or it didn't say its projects.
   */
  | { by: "choices" | "project" | "projectUnknown" }
  | { by: Question; answer: "none" | "unknown" };

/** The entry whose turn it is: the first in the list that waits for none before it, or null. */
export function nextUp(queue: Queue): WaitingEntry | null {
  for (const entry of queue.entries)
    if (entry.state === "waiting" && (entry.waits.on === "none" || entry.waits.on === "settled")) return entry;
  return null;
}

/** What of `answers` holds a start up; anything but `room` does. */
export function noRoom(answers: Answers): Hold[] {
  return QUESTIONS.flatMap((by) => {
    const answer = answers[by];
    return answer === "room" ? [] : [{ by, answer: answer === "none" ? ("none" as const) : ("unknown" as const) }];
  });
}

/** What of the queue itself holds every start of the planner up: what the owner has to look at first, too. */
function held(queue: Queue): Hold[] {
  const holds: Hold[] = queue.paused ? [{ by: "paused" }] : [];
  for (const entry of queue.entries) {
    const { state, number } = entry;
    if (state === "starting" || state === "notStarted") holds.push({ by: state, number });
    else if (state === "needsYou" && entry.why === "unclear") holds.push({ by: "unclear", number });
  }
  return holds;
}

/** All that holds up the start of the entry whose turn it is (`nextUp`); none: it may start. */
export function whatHolds(queue: Queue, unsaved: boolean, answers: Answers): Hold[] {
  return [...held(queue), ...(unsaved ? [{ by: "unsaved" } as const] : []), ...noRoom(answers)];
}

/**
 * The chats that take a place: every entry started and not closed, whatever its chat does, as only the owner knows when
 * it is done. By their agent IDs, to be counted once with the host's open chats. `leaveOut` is the number of the entry a
 * start is asked for, null when for none: its own place (held already once it is reserved, or not started) is the one it
 * is to take, so counted it would refuse every *Try Again* at the limit. Its chat, when the host lists one, is left out
 * there by who counts.
 */
export const placesHeld = (queue: Queue, leaveOut: number | null): string[] =>
  queue.entries.flatMap((e) => (e.state === "waiting" || e.number === leaveOut ? [] : [e.start.agentId]));

// ---- The changes ----

/** Why a change is refused; nothing changed then. */
export type Refusal =
  /** It was decided on another queue than the one there now: read it again first. */
  | { why: "stale" }
  | { why: "badTitle" }
  | { why: "badText" }
  | { why: "badOrder" }
  /** `MAX_ENTRIES` are open. */
  | { why: "full" }
  /** No open entry has this number, or this chat. */
  | { why: "unknownEntry" }
  /** The entry is in no state this can be done in. */
  | { why: "wrongState"; state: Entry["state"] }
  /** Another entry is before it, or it waits for one. */
  | { why: "notNext" }
  | { why: "held"; holds: Hold[] };

/** What an entry is to wait for: nothing (*Doesn't wait*), or the entry right above it. */
export type WaitChoice = "none" | "above";

/** What the owner asks for. */
export type OwnerStep =
  /** A new entry at the end. */
  | { do: "add"; title: string; text: string; waits: WaitChoice }
  /** Changes an entry that waits; what is left out stays. */
  | { do: "edit"; number: number; title?: string; text?: string; waits?: WaitChoice }
  /** Puts an entry that waits right above the entry `before`, or at the end (null). */
  | { do: "move"; number: number; before: number | null }
  | { do: "remove"; number: number }
  | { do: "pause"; paused: boolean }
  /** Closes an entry; what waits for it may start. */
  | { do: "close"; number: number; how: "merged" | "done" }
  /** Closes an entry; what waits for it stays until the owner changes it (`stay`), or may start all the same. */
  | { do: "skip"; number: number; others: "stay" | "start" };

/** What was seen of an entry's chat, known by the agent ID the queue itself gave it. */
export type SeenStep =
  /** It has its task: it works. After an unclear start only on proof, the task in the chat's history. */
  | { do: "works"; agentId: string }
  | { do: "needsYou"; agentId: string; why: "question" | "failed" | "interrupted" | "unclear"; detail: string | null }
  | { do: "yourTurn"; agentId: string; why: "rests" | "archived" | "gone" }
  | {
      do: "notStarted";
      agentId: string;
      outcome: "failed" | "spent" | "unclear";
      /** Whether Paseo has a chat of it, as far as it said; not where left out. */
      chat?: boolean;
      detail: string | null;
    };

/** The task is about to be sent into the chat: in the file before Paseo is asked to (`Start.sent`). */
export type SendStep = { do: "sends"; agentId: string };

/** The owner is about to be told `what` of entries that wait for him: in the file before he is, of all or of none. */
export type ToldStep = { do: "told"; numbers: readonly number[]; what: Told };

export type Step = OwnerStep | SeenStep | SendStep | ToldStep;

/**
 * What a start is whose chat can come to nothing more: `spent`, so that *Try Again* takes new IDs and sends the task into
 * another chat. Never once a send into this one has begun: its chat may have had the task, and not even a history
 * without it shows that a send still under way won't put it there.
 */
export const spentOutcome = ({ sent }: Start): "spent" | "unclear" => (sent ? "unclear" : "spent");

/** A change decided: the new queue (the same one when there is nothing to change), its revision not yet counted up. */
export type Decided = { ok: true; queue: Queue } | { ok: false; refusal: Refusal };

const refused = (refusal: Refusal): { ok: false; refusal: Refusal } => ({ ok: false, refusal });

/** The states each step on a started entry may find it in. */
const FROM = {
  close: ["needsYou", "yourTurn"],
  skip: ["needsYou", "yourTurn", "notStarted"],
  sends: ["starting"],
  works: ["starting", "notStarted", "working", "needsYou", "yourTurn"],
  needsYou: ["working", "needsYou", "yourTurn"],
  yourTurn: ["working", "needsYou", "yourTurn"],
  notStarted: ["starting"],
  told: ["needsYou", "yourTurn", "notStarted"],
  again: ["notStarted"],
} as const satisfies Record<string, readonly StartedEntry["state"][]>;

/** `entry` when `step` may find it so, else the refusal. */
function startedIn(
  entry: Entry | undefined,
  step: keyof typeof FROM,
): { ok: true; entry: StartedEntry } | { ok: false; refusal: Refusal } {
  if (entry === undefined) return refused({ why: "unknownEntry" });
  const from: readonly Entry["state"][] = FROM[step];
  if (entry.state === "waiting" || !from.includes(entry.state))
    return refused({ why: "wrongState", state: entry.state });
  return { ok: true, entry };
}

function waitingIn(queue: Queue, number: number): { ok: true; entry: WaitingEntry } | { ok: false; refusal: Refusal } {
  const entry = queue.entries.find((e) => e.number === number);
  if (entry === undefined) return refused({ why: "unknownEntry" });
  if (entry.state !== "waiting") return refused({ why: "wrongState", state: entry.state });
  return { ok: true, entry };
}

/** A title on one line, or null when it is empty or too long: it is refused, never cut. */
function titleOf(text: string): string | null {
  if (text.length > TITLE_MAX) return null;
  const title = oneLine(text);
  return title === "" ? null : title;
}

const goodText = (text: string): boolean => text.length <= TEXT_MAX && trimAscii(text) !== "";

const detailOf = (detail: string | null): string | null =>
  detail === null ? null : boundText(oneLine(boundText(detail, 4 * DETAIL_MAX)), DETAIL_MAX);

/** What an entry waits for that is to wait for the one right above it, `above`: for nothing yet when none is there. */
const behind = (above: Entry | undefined): Waits =>
  above === undefined ? { on: "settled" } : { on: "entry", number: above.number };

/** `entries` with every entry that waited for `number` waiting for `waits` instead. */
function rewaited(entries: readonly Entry[], number: number, waits: Waits): Entry[] {
  return entries.map((e) =>
    e.state === "waiting" && e.waits.on === "entry" && e.waits.number === number ? { ...e, waits } : e,
  );
}

/**
 * `entries` without the waiting `entry`: what waited for it waits for what it waited for itself, or for the one above it
 * when it didn't wait by choice, as that choice was made for this entry alone.
 */
function takenOut(entries: readonly Entry[], entry: WaitingEntry): Entry[] {
  const waits = entry.waits.on === "none" ? behind(entries[entries.indexOf(entry) - 1]) : entry.waits;
  return rewaited(
    entries.filter((e) => e !== entry),
    entry.number,
    waits,
  );
}

/**
 * Puts the waiting `entry` at `index` of `entries`, which no longer hold it. Unless it doesn't wait by choice, it joins
 * the line there: it waits for the entry right above it, and the one right below waits for it, if that waited for the
 * same one or for none any more. One that waits for the owner's word after a skip goes on waiting for it.
 */
function putIn(entries: readonly Entry[], entry: WaitingEntry, index: number): Entry[] {
  const above = entries[index - 1];
  const below = entries[index];
  const rest = entries.slice(index);
  if (entry.waits.on === "none") return [...entries.slice(0, index), entry, ...rest];
  const waits = entry.waits.on === "skipped" ? entry.waits : behind(above);
  if (below?.state === "waiting" && (below.waits.on === "settled" || sameData(below.waits, behind(above))))
    rest[0] = { ...below, waits: { on: "entry", number: entry.number } };
  return [...entries.slice(0, index), { ...entry, waits }, ...rest];
}

/** Moves the waiting `entry` right above the entry `before`, or to the end (null). */
function moved(queue: Queue, entry: WaitingEntry, before: number | null): Decided {
  const at = queue.entries.findIndex((e) => e.number === entry.number);
  if (before === entry.number || (queue.entries[at + 1]?.number ?? null) === before) return { ok: true, queue };
  const rest = takenOut(queue.entries, entry);
  const index = before === null ? rest.length : rest.findIndex((e) => e.number === before);
  if (index === -1) return refused({ why: "unknownEntry" });
  return { ok: true, queue: { ...queue, entries: putIn(rest, entry, index) } };
}

/** The queue with the entry `number` closed, and what waited for it waiting for `waits`. */
function closed(
  queue: Queue,
  entry: StartedEntry,
  how: "merged" | "done" | "skipped",
  waits: Waits,
  now: number,
): Decided {
  const { number, title, start } = entry;
  const text = entry.state === "notStarted" ? entry.text : null;
  const entries = rewaited(
    queue.entries.filter((e) => e.number !== number),
    number,
    waits,
  );
  const past = [...queue.closed, { number, title, text, how, at: now, agentId: start.agentId }].slice(-CLOSED_KEPT);
  return { ok: true, queue: { ...queue, entries, closed: past } };
}

/**
 * `queue` with `next` in the place of the entry of its number; unchanged when only its time would differ, and what the
 * owner was told of it: that goes with the state.
 */
function replaced(queue: Queue, before: Entry, next: Entry): Decided {
  const told = "told" in before && "told" in next ? { told: before.told } : {};
  if (sameData({ ...next, since: before.since, ...told }, before)) return { ok: true, queue };
  return { ok: true, queue: { ...queue, entries: queue.entries.map((e) => (e === before ? next : e)) } };
}

/** What `step` makes of `queue` at `now`, the wall clock in ms, or why it is refused. */
export function applyStep(queue: Queue, step: Step, now: number): Decided {
  switch (step.do) {
    case "add": {
      const title = titleOf(step.title);
      if (title === null) return refused({ why: "badTitle" });
      if (!goodText(step.text)) return refused({ why: "badText" });
      if (queue.entries.length >= MAX_ENTRIES) return refused({ why: "full" });
      const waits: Waits = step.waits === "none" ? { on: "none" } : behind(queue.entries.at(-1));
      const entry: Entry = { state: "waiting", number: queue.next, title, text: step.text, since: now, waits };
      return { ok: true, queue: { ...queue, next: queue.next + 1, entries: [...queue.entries, entry] } };
    }
    case "edit": {
      const found = waitingIn(queue, step.number);
      if (!found.ok) return found;
      const { entry } = found;
      const title = step.title === undefined ? entry.title : titleOf(step.title);
      if (title === null) return refused({ why: "badTitle" });
      const text = step.text ?? entry.text;
      if (!goodText(text)) return refused({ why: "badText" });
      const above = () => behind(queue.entries[queue.entries.indexOf(entry) - 1]);
      const waits: Waits = step.waits === undefined ? entry.waits : step.waits === "none" ? { on: "none" } : above();
      return replaced(queue, entry, { ...entry, title, text, waits });
    }
    case "move": {
      const found = waitingIn(queue, step.number);
      return found.ok ? moved(queue, found.entry, step.before) : found;
    }
    case "remove": {
      const found = waitingIn(queue, step.number);
      if (!found.ok) return found;
      return { ok: true, queue: { ...queue, entries: takenOut(queue.entries, found.entry) } };
    }
    case "pause":
      return { ok: true, queue: queue.paused === step.paused ? queue : { ...queue, paused: step.paused } };
    case "close":
    case "skip": {
      const found = startedIn(
        queue.entries.find((e) => e.number === step.number),
        step.do,
      );
      if (!found.ok) return found;
      if (step.do === "close") return closed(queue, found.entry, step.how, { on: "settled" }, now);
      const waits: Waits = step.others === "start" ? { on: "settled" } : { on: "skipped", number: step.number };
      return closed(queue, found.entry, "skipped", waits, now);
    }
    case "told": {
      const told = new Map<Entry, Entry>();
      for (const number of step.numbers) {
        const found = startedIn(
          queue.entries.find((e) => e.number === number),
          step.do,
        );
        if (!found.ok) return found;
        const { entry } = found;
        if ("told" in entry && !entry.told.includes(step.what))
          told.set(entry, { ...entry, told: [...entry.told, step.what] });
      }
      if (told.size === 0) return { ok: true, queue };
      return { ok: true, queue: { ...queue, entries: queue.entries.map((e) => told.get(e) ?? e) } };
    }
    case "sends":
    case "works":
    case "needsYou":
    case "yourTurn":
    case "notStarted": {
      const found = startedIn(
        queue.entries.find((e) => e.state !== "waiting" && e.start.agentId === step.agentId),
        step.do,
      );
      if (!found.ok) return found;
      const { entry } = found;
      if (step.do === "sends") return replaced(queue, entry, { ...entry, start: { ...entry.start, sent: true } });
      const { number, title, text, start } = entry;
      return replaced(queue, entry, { number, title, text, start, since: now, ...seenAs(step, start) });
    }
  }
}

/** The state a seen step puts its entry in. */
function seenAs(step: SeenStep, start: Start) {
  switch (step.do) {
    case "works":
      return { state: "working" as const };
    case "needsYou":
      return { state: "needsYou" as const, why: step.why, detail: detailOf(step.detail), told: [] };
    case "yourTurn":
      return { state: "yourTurn" as const, why: step.why, told: [] };
    case "notStarted":
      return {
        state: "notStarted" as const,
        outcome: step.outcome === "spent" ? spentOutcome(start) : step.outcome,
        chat: step.chat ?? false,
        detail: detailOf(step.detail),
        told: [],
      };
  }
}

// ---- The start ----

/**
 * A start asked for: of the entry whose turn it is (`next`, the planner), or of one not started once more (`again`, the
 * owner's *Try Again*). `order` is what the settings say now.
 */
export type StartStep = { do: "next" | "again"; number: number; order: Order };

/** The IDs a new reservation takes, made for it. */
export type NewIds = Pick<Start, "agentId" | "key">;

export type StartDecided =
  { ok: true; queue: Queue; entry: Extract<Entry, { state: "starting" }> } | { ok: false; refusal: Refusal };

/**
 * The queue with the start of `step` reserved, or why it is refused. A start once more keeps its ID, its key and all it
 * was asked with, so Paseo knows it for the first one and makes no second chat. Only when no chat with the task can come of
 * the old IDs any more (`spent`) does it get new ones (`ids`), and with them the order of now: so a model that is gone since is no
 * dead end. As the owner's own press it is held by a pause and by missing room, not by a chat nobody knows finished,
 * which holds only the planner.
 */
export function applyStart(
  queue: Queue,
  unsaved: boolean,
  answers: Answers,
  step: StartStep,
  ids: NewIds,
  now: number,
): StartDecided {
  const reserved = (before: Entry, start: Start): StartDecided => {
    const { number, title, text } = before;
    const entry = { state: "starting" as const, number, title, text, start, since: now };
    return { ok: true, entry, queue: { ...queue, entries: queue.entries.map((e) => (e === before ? entry : e)) } };
  };
  const reservedAnew = (before: Entry): StartDecided => {
    const order = orderSchema.safeParse(step.order);
    return order.success ? reserved(before, { ...order.data, ...ids, sent: false }) : refused({ why: "badOrder" });
  };
  if (step.do === "again") {
    const found = startedIn(
      queue.entries.find((e) => e.number === step.number),
      "again",
    );
    if (!found.ok) return found;
    const holds: Hold[] = [...(queue.paused ? [{ by: "paused" } as const] : []), ...noRoom(answers)];
    if (holds.length > 0) return refused({ why: "held", holds });
    const { entry } = found;
    const spent = entry.state === "notStarted" && entry.outcome === "spent";
    return spent ? reservedAnew(entry) : reserved(entry, entry.start);
  }
  const found = waitingIn(queue, step.number);
  if (!found.ok) return found;
  const holds = whatHolds(queue, unsaved, answers);
  if (holds.length > 0) return refused({ why: "held", holds });
  if (nextUp(queue) !== found.entry) return refused({ why: "notNext" });
  return reservedAnew(found.entry);
}
