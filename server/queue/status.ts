// What the queue says of itself: one value with every fact the Queue tab shows, made from what the planner holds
// (`planner.ts`), so that the tab decides nothing by itself. A pure function: it asks nobody. What is not known says so
// and is never told as full, free or done, and what may stay unknown for good says that too (`AccountFact.lasting`).
import type { QueueSettings } from "../../shared/queue-settings";
import type {
  Cause,
  EntryStatus,
  FirstStep,
  MemoryFact,
  QueueStatus,
  SettingsNow,
  Standstill,
  WaitReason,
} from "../../shared/queue-status";
import type { AccountRoom } from "../claude-accounts";
import { nextUp, placesHeld, whatHolds, type Answer, type Answers, type Hold } from "./rules";
import type { Entry, Queue, StartedEntry, WaitingEntry } from "./format";
import type { MemoryRoom, SlowAnswers } from "./room";
import { START_TEXTS } from "./start";
import type { Held } from "./store";
import type { Doing } from "./watch";

export type { Cause, QueueStatus, SettingsNow, Standstill };

type UnknownAccount = Extract<SlowAnswers["account"], { answer: "unknown" }>["why"];
type StartedFacts = Pick<Exclude<EntryStatus, { state: "waiting" }>, "agentId" | "chat" | "asOf" | "startedWith">;

/** Whether there can be a queue on this host at all, or what it lacks: box mode, or a Paseo that gives the plugin a client. */
export type Here = "here" | "boxMode" | "paseo";

export interface Project {
  id: string;
  name: string;
  folder: string;
}

/** What was asked for a start last, or for a look at the tab. */
export interface Measured {
  /** The wall clock in ms. */
  at: number;
  setup: Answer;
  room: SlowAnswers;
  hostMemory: MemoryRoom;
}

/** What is known of a started entry's chat beside its state. */
export interface ChatFact {
  /** When Paseo last said how the chat is, null for not yet in this process. */
  at: number | null;
  /** Whether it said so at the newest look. */
  known: boolean;
  doing: Doing | null;
}

/** All the planner holds. */
export interface Facts {
  here: Here;
  settings: SettingsNow;
  /** Null: not read, as while the queue is off nobody asked. */
  held: Held | null;
  /** Paseo's projects, null while it did not say. */
  projects: readonly Project[] | null;
  /** What it said of them before the planner went quiet, for their names alone; null once it was asked anew. */
  projectsBefore: readonly Project[] | null;
  /** Whether an address of the Claude gateway is set, null while not known. */
  gateway: boolean | null;
  chats: ReadonlyMap<string, ChatFact>;
  measured: Measured | null;
  /** What the setup answered last where it was asked alone: for a change, or while there is no start to ask for. */
  setup: { at: number; answer: Answer } | null;
  /** Until when the queue rests after a start, on the wall clock in ms, or null. */
  restsUntil: number | null;
  now: number;
}

/** The answers as the rules want them, for what was measured. `on` is what the caller knows of the settings. */
export const answersOf = ({ setup, room, hostMemory }: Measured, on: Answer): Answers => ({
  on,
  setup,
  chats: room.chats.answer,
  hostMemory: hostMemory.answer,
  boxMemory: room.boxMemory.answer,
  account: room.account.answer,
});

/** What of the settings is still to be chosen. */
export function missingChoices({ projectId, model, mode }: QueueSettings): QueueStatus["missing"] {
  return [
    ...(projectId === null ? ["project" as const] : []),
    ...(model === null ? ["model" as const] : []),
    ...(mode === null ? ["mode" as const] : []),
  ];
}

/** How long a measurement that closed all starts counts as why the queue stands still, as nothing may ask anew. */
export const MEASURE_COUNTS_MS = 180_000;

/** The newest answer of the setup, asked alone or with the rest a start needs; null while it was not asked. */
function setupOf({ setup, measured }: Facts): NonNullable<Facts["setup"]> | null {
  if (measured === null || (setup !== null && setup.at > measured.at)) return setup;
  return { at: measured.at, answer: measured.setup };
}

/** Whether the setup closes all starts. While the queue is on, only an answer of the last minutes says so. */
function setupCloses(facts: Facts): boolean {
  const { settings, now } = facts;
  const last = setupOf(facts);
  return (
    last?.answer === "none" && (!(settings.is === "read" && settings.values.on) || now - last.at < MEASURE_COUNTS_MS)
  );
}

/** Whether `why` stops the queue, by `facts`; null where they don't say. */
export function stands(why: Standstill, facts: Facts): boolean | null {
  const { settings, held, gateway, projects } = facts;
  const values = settings.is === "read" ? settings.values : null;
  switch (why) {
    case "settingsUnread":
      return settings.is === "unread";
    case "settingsInvalid":
      return settings.is === "unread" ? null : settings.is === "invalid";
    case "choices":
      return values === null ? null : missingChoices(values).length > 0;
    case "unreadable":
    case "elsewhere":
      return held === null ? null : held.is === why;
    case "unsaved":
      return held?.is === "read" ? held.unsaved : null;
    case "setup":
      return setupCloses(facts) ? true : setupOf(facts)?.answer === "room" ? false : null;
    case "gateway":
      return gateway === null ? null : !gateway;
    case "project":
      return values === null || projects === null ? null : !projects.some(({ id }) => id === values.projectId);
  }
}

/** Why the queue stands still until someone does something, the first that holds; null while nothing does. */
export function causeOf(facts: Facts): Cause | null {
  const { settings, held } = facts;
  const first = (...of: Standstill[]) => of.find((why) => stands(why, facts) === true);
  const file = first("settingsUnread", "settingsInvalid", "unreadable", "elsewhere", "unsaved");
  if (file !== undefined) return { why: file };
  for (const entry of held?.is === "read" ? held.queue.entries : []) {
    const { number } = entry;
    if (entry.state === "notStarted")
      return { why: entry.outcome === "unclear" ? "startUnclear" : "notStarted", number };
    if (entry.state === "needsYou" && entry.why === "unclear") return { why: "unclear", number };
  }
  if (settings.is === "read" && !settings.values.on) return null;
  const why = first("choices", "setup", "gateway", "project");
  return why === undefined ? null : { why };
}

/** A Claude account's answer that waiting alone doesn't change. */
const LASTING: readonly UnknownAccount[] = ["noAccount", "noGateway", "noNumbers", "modelNotChecked"];

function accountFact(room: AccountRoom | { answer: "unknown"; why: "noAnswer" }, label: (name: string) => string) {
  const named =
    "account" in room ? { account: room.account, label: label(room.account) } : { account: null, label: null };
  if (room.answer === "unknown")
    return { is: "unknown", ...named, why: room.why, lasting: LASTING.includes(room.why) } as const;
  const known = { account: room.account, label: label(room.account) };
  if (room.answer === "room") return { is: "room", ...known } as const;
  return { is: "none", ...known, until: room.why === "atLimit" ? room.until : null } as const;
}

function memoryFact(room: MemoryRoom): MemoryFact {
  if (room.answer === "unknown") return { is: "unknown" };
  const { free, needs } = room;
  if (free === null) return { is: "atRest", needs };
  return { is: "known", free, needs, enough: room.answer === "room" };
}

/** Whether every started chat was seen at the newest look, else the number of the first entry that was not. */
export function unseen(queue: Queue, chats: Facts["chats"]): number | null {
  const entry = queue.entries.find(
    (e) => "start" in e && e.state !== "starting" && e.state !== "notStarted" && !chats.get(e.start.agentId)?.known,
  );
  return entry?.number ?? null;
}

/** What `hold` of a start says to a reader, with the numbers of `facts`; null for a queue that was just being changed. */
export function holdReason(facts: Facts, hold: Hold): WaitReason | null {
  const { measured } = facts;
  switch (hold.by) {
    case "changed":
      return null;
    case "paused":
    case "projectUnknown":
      return { why: hold.by };
    case "starting":
      return { why: "starting", number: hold.number };
    case "notStarted":
    case "unclear":
      return { why: "stopped", cause: { why: hold.by, number: hold.number } };
    case "unsaved":
    case "choices":
    case "project":
      return { why: "stopped", cause: { why: hold.by } };
    case "on":
      // Not known is a setting that changed meanwhile, or can't be read, which the status says by itself.
      return hold.answer === "none" ? { why: "off" } : null;
    case "setup":
      return hold.answer === "none" ? { why: "stopped", cause: { why: "setup" } } : { why: "setupUnknown" };
    case "chats":
      return hold.answer === "none" ? { why: "chats", most: most(facts) } : { why: "chatsUnknown" };
    case "account": {
      const account = measured?.room.account;
      if (hold.answer === "none")
        return {
          why: "account",
          until: account?.answer === "none" && account.why === "atLimit" ? account.until : null,
        };
      return { why: "accountUnknown", lasting: account?.answer === "unknown" && LASTING.includes(account.why) };
    }
    case "hostMemory":
    case "boxMemory": {
      const memory = hold.by === "hostMemory" ? measured?.hostMemory : measured?.room.boxMemory;
      return memory?.answer === "none"
        ? { why: hold.by, free: memory.free, needs: memory.needs }
        : { why: `${hold.by}Unknown` };
    }
  }
}

/** Why the waiting `entry` doesn't start. */
function reasonOf(facts: Facts, queue: Queue, entry: WaitingEntry, cause: Cause | null): WaitReason {
  if (entry.waits.on === "entry") return { why: "after", number: entry.waits.number };
  if (entry.waits.on === "skipped") return { why: "skipped", number: entry.waits.number };
  const first = nextUp(queue);
  if (first !== null && first.number !== entry.number) return { why: "notFirst", number: first.number };
  if (facts.here !== "here") return { why: facts.here };
  const { settings, measured } = facts;
  if (settings.is === "read" && !settings.values.on) return { why: "off" };
  if (queue.paused) return { why: "paused" };
  if (cause !== null) return { why: "stopped", cause };
  const starting = queue.entries.find((e) => e.state === "starting");
  if (starting !== undefined) return { why: "starting", number: starting.number };
  const hidden = unseen(queue, facts.chats);
  if (hidden !== null) return { why: "chatUnknown", number: hidden };
  if ((facts.projects ?? facts.projectsBefore) === null) return { why: "projectUnknown" };
  if (measured !== null)
    for (const hold of whatHolds(queue, false, answersOf(measured, "room"))) {
      const reason = "answer" in hold ? holdReason(facts, hold) : null;
      if (reason !== null) return reason;
    }
  if (facts.restsUntil !== null && facts.restsUntil > facts.now) return { why: "rests", until: facts.restsUntil };
  return { why: "next" };
}

const most = ({ settings }: Facts): number => (settings.is === "read" ? settings.values.chats : 0);

function startedFacts(entry: StartedEntry, chats: Facts["chats"]): StartedFacts {
  const { agentId, projectId, model, mode } = entry.start;
  const fact = chats.get(agentId);
  const watched = entry.state === "working" || entry.state === "needsYou" || entry.state === "yourTurn";
  const chat = (): StartedFacts["chat"] => {
    if (entry.state === "yourTurn" && entry.why !== "rests") return entry.why;
    if (entry.state === "notStarted") return entry.chat ? "open" : "unknown";
    return entry.state === "starting" ? "unknown" : "open";
  };
  return {
    agentId,
    chat: chat(),
    asOf: watched && fact?.known !== true ? (fact?.at ?? entry.since) : null,
    startedWith: { projectId, model, mode },
  };
}

function entryStatus(facts: Facts, queue: Queue, entry: Entry, cause: Cause | null): EntryStatus {
  const { number, title, text, since } = entry;
  const waitedForBy = queue.entries.flatMap((e) =>
    e.state === "waiting" && e.waits.on === "entry" && e.waits.number === number ? [e.number] : [],
  );
  const base = { number, title, text, since, waitedForBy };
  if (entry.state === "waiting")
    return { ...base, state: "waiting", waits: entry.waits, reason: reasonOf(facts, queue, entry, cause) };
  const started = startedFacts(entry, facts.chats);
  switch (entry.state) {
    case "starting":
      return { ...base, ...started, state: "starting" };
    case "working":
      return { ...base, ...started, state: "working", doing: facts.chats.get(entry.start.agentId)?.doing ?? "turn" };
    case "needsYou":
      return { ...base, ...started, state: "needsYou", why: entry.why, detail: entry.detail };
    case "yourTurn":
      return { ...base, ...started, state: "yourTurn", why: entry.why };
    case "notStarted": {
      const { outcome, detail } = entry;
      if (outcome === "unclear")
        return { ...base, ...started, state: "startUnclear", why: entry.chat ? "noTask" : "noChat", detail };
      const why = detail === START_TEXTS.elsewhere ? "elsewhere" : "failed";
      return { ...base, ...started, state: "notStarted", why, detail };
    }
  }
}

/** All the tab shows, of `facts`; `label` names a Claude account for a reader. */
export function queueStatus(facts: Facts, label: (account: string) => string): QueueStatus {
  const { here, settings, held, gateway, measured, now } = facts;
  const projects = facts.projects ?? facts.projectsBefore;
  const values = settings.is === "read" ? settings.values : null;
  const queue = held?.is === "read" ? held.queue : null;
  const cause = here === "here" ? causeOf(facts) : null;
  const first: FirstStep[] = [];
  if (here !== "here") first.push(here);
  else if (setupCloses(facts)) first.push("setup");
  if (gateway === false) first.push("gateway");
  const state = (): QueueStatus["state"] => {
    if (here !== "here") return "notHere";
    if (values?.on === false) return "off";
    if (queue?.paused === true) return "paused";
    return cause === null ? "running" : "stopped";
  };
  const own = queue === null ? 0 : placesHeld(queue, null).length;
  const chats = measured?.room.chats;
  const others = chats === undefined || chats.answer === "unknown" ? null : chats.others;
  const projectId = values?.projectId ?? null;
  const known = measured === null ? null : answersOf(measured, "room");
  return {
    state: state(),
    cause,
    first,
    missing: values === null ? [] : missingChoices(values),
    settings,
    project:
      projectId === null ? null : { id: projectId, name: projects?.find((p) => p.id === projectId)?.name ?? null },
    revision: queue?.revision ?? null,
    places: { most: most(facts), own, others, taken: others === null ? null : own + others },
    setup: setupOf(facts)?.answer ?? "notAsked",
    hostMemory: measured === null ? { is: "notAsked" } : memoryFact(measured.hostMemory),
    boxMemory: measured === null ? { is: "notAsked" } : memoryFact(measured.room.boxMemory),
    account: measured === null ? { is: "notAsked" } : accountFact(measured.room.account, label),
    measuredAt: measured?.at ?? null,
    allKnown:
      known !== null &&
      projects !== null &&
      !Object.values(known).includes("unknown") &&
      (queue === null || unseen(queue, facts.chats) === null),
    entries: queue?.entries.map((entry) => entryStatus(facts, queue, entry, cause)) ?? null,
    closed: queue === null ? null : [...queue.closed],
    now,
  };
}
