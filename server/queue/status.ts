// What the queue says of itself: one value with every fact the Queue tab shows, made from what the planner holds
// (`planner.ts`), so that the tab decides nothing by itself. A pure function: it asks nobody. What is not known says so
// and is never told as full, free or done, and what may stay unknown for good says that too (`AccountFact.lasting`).
import type { QueueSettings } from "../../shared/queue-settings";
import type { AccountRoom } from "../claude-accounts";
import { nextUp, placesHeld, whatHolds, type Answer, type Answers } from "./rules";
import type { Closed, Entry, Queue, StartedEntry, WaitingEntry } from "./format";
import type { MemoryRoom, SlowAnswers } from "./room";
import { START_TEXTS } from "./start";
import type { Held } from "./store";
import type { Doing } from "./watch";

/** Whether there can be a queue on this host at all, or what it lacks: box mode, or a Paseo that gives the plugin a client. */
export type Here = "here" | "boxMode" | "paseo";

/** The settings as read last; `unread`: not yet, or Paseo gave none. */
export type SettingsNow = { is: "read"; values: QueueSettings } | { is: "unread" } | { is: "invalid" };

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
  /** Whether an address of the Claude gateway is set, null while not known. */
  gateway: boolean | null;
  chats: ReadonlyMap<string, ChatFact>;
  measured: Measured | null;
  /** Until when the queue rests after a start, on the wall clock in ms, or null. */
  restsUntil: number | null;
  now: number;
}

/** What stops the whole queue without an entry of its own to blame. */
export type Standstill =
  | "settingsUnread"
  | "settingsInvalid"
  /** The queue is on, but project, model or mode is not chosen. */
  | "choices"
  | "unreadable"
  /** Another process of the plugin has the queue's file, as for a moment while the plugin is loaded again. */
  | "elsewhere"
  | "unsaved"
  | "setup"
  | "gateway"
  /** Paseo no longer has the project. */
  | "project";

/** Why the whole queue stands still. */
export type Cause =
  | { why: Standstill }
  /** The entry `number` failed to start, it is not clear whether it started, or whether its chat finished. */
  | { why: "notStarted" | "startUnclear" | "unclear"; number: number };

/** What is to be done elsewhere before the queue can start anything. */
export type FirstStep = "boxMode" | "paseo" | "setup" | "gateway";

/** Why an entry that waits doesn't start: the first that holds, in the order they are told. */
export type WaitReason =
  /** Waits for the open entry `number`, or the entry `number` before it was skipped. */
  | { why: "after" | "skipped"; number: number }
  /** The entry `number` starts first. */
  | { why: "notFirst"; number: number }
  | { why: "off" | "paused" }
  | { why: "stopped"; cause: Cause }
  | { why: "boxMode" | "paseo" }
  /** Another entry's chat is on its way. */
  | { why: "starting"; number: number }
  /** Paseo doesn't say how the chat of the entry `number` is. */
  | { why: "chatUnknown"; number: number }
  /** Paseo didn't say its projects, so it isn't known where a chat would be made. */
  | { why: "projectUnknown" }
  | { why: "setupUnknown" | "chatsUnknown" | "hostMemoryUnknown" | "boxMemoryUnknown" }
  | { why: "chats"; most: number }
  | { why: "hostMemory" | "boxMemory"; free: number; needs: number }
  | { why: "account"; until: number | null }
  | { why: "accountUnknown"; lasting: boolean }
  | { why: "rests"; until: number }
  /** Nothing holds it: it starts at the next look. */
  | { why: "next" };

/** A number of the memory in bytes: `atRest` is a box that doesn't run, which holds nothing up. */
export type MemoryFact =
  | { is: "known"; free: number; needs: number; enough: boolean }
  | { is: "atRest"; needs: number }
  | { is: "unknown" }
  | { is: "notAsked" };

export type AccountFact =
  | { is: "room"; account: string; label: string }
  | { is: "none"; account: string; label: string; until: number | null }
  /** `lasting`: it won't be known by waiting alone, as the gateway's answers lack the numbers or no check can be made. */
  | { is: "unknown"; account: string | null; label: string | null; why: UnknownAccount; lasting: boolean }
  | { is: "notAsked" };
export type UnknownAccount = Extract<SlowAnswers["account"], { answer: "unknown" }>["why"];

/** Whether Paseo has a chat to open: `archived` and `gone` as it said last, `unknown` where a start left it open. */
export type ChatState = "open" | "archived" | "gone" | "unknown";

interface EntryBase {
  number: number;
  title: string;
  text: string;
  /** Since when it is in its state (a waiting one: when it was added), the wall clock in ms. */
  since: number;
  /** The entries that wait for it. */
  waitedForBy: number[];
}
export type EntryStatus = EntryBase &
  (
    | { state: "waiting"; reason: WaitReason }
    | ({ state: "starting" } & StartedFacts)
    | ({ state: "working"; doing: Doing } & StartedFacts)
    | ({
        state: "needsYou";
        why: Extract<Entry, { state: "needsYou" }>["why"];
        detail: string | null;
      } & StartedFacts)
    | ({ state: "yourTurn"; why: Extract<Entry, { state: "yourTurn" }>["why"] } & StartedFacts)
    /** It failed for good, or its chat came up in another project. */
    | ({ state: "notStarted"; why: "failed" | "elsewhere"; detail: string | null } & StartedFacts)
    /** There may be no chat, or the chat may not have its task. */
    | ({ state: "startUnclear"; why: "noChat" | "noTask"; detail: string | null } & StartedFacts)
  );
interface StartedFacts {
  agentId: string;
  chat: ChatState;
  /** Set while Paseo doesn't say how the chat is now: when it last did, or since when the entry is so. */
  asOf: number | null;
  startedWith: { projectId: string; model: string; mode: string };
}

export interface QueueStatus {
  /** `notHere`: no queue on this host, `first` says what it lacks. */
  state: "notHere" | "off" | "paused" | "running" | "stopped";
  /** What stops it, also while it is paused or off. */
  cause: Cause | null;
  first: FirstStep[];
  /** What is still to be chosen before it can be turned on. */
  missing: ("project" | "model" | "mode")[];
  settings: SettingsNow;
  /** The chosen project; its name is null while Paseo did not say it. */
  project: { id: string; name: string | null } | null;
  /** What a change names, null while the queue was not read. */
  revision: number | null;
  places: {
    most: number;
    /** Held by entries of the queue, and by other chats at work, null while not known. */
    own: number;
    others: number | null;
    taken: number | null;
  };
  setup: Answer | "notAsked";
  hostMemory: MemoryFact;
  boxMemory: MemoryFact;
  account: AccountFact;
  /** When the numbers were asked for, the wall clock in ms. */
  measuredAt: number | null;
  /** Whether everything a start needs to know is known. */
  allKnown: boolean;
  /** Null while the queue was not read or can't be. */
  entries: EntryStatus[] | null;
  closed: Closed[] | null;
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

/** Whether the setup closes all starts. While the queue is on, only an answer of the last minutes says so. */
const setupCloses = ({ settings, measured, now }: Facts): boolean =>
  measured?.setup === "none" &&
  (!(settings.is === "read" && settings.values.on) || now - measured.at < MEASURE_COUNTS_MS);

/** Whether `why` stops the queue, by `facts`; null where they don't say. */
export function stands(why: Standstill, facts: Facts): boolean | null {
  const { settings, held, measured, gateway, projects } = facts;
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
      return setupCloses(facts) ? true : measured?.setup === "room" ? false : null;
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
  if (facts.projects === null) return { why: "projectUnknown" };
  if (measured !== null) {
    for (const hold of whatHolds(queue, false, answersOf(measured, "room"))) {
      if (!("answer" in hold)) continue;
      const { room, hostMemory } = measured;
      const none = hold.answer === "none";
      if (hold.by === "setup") return { why: "setupUnknown" };
      if (hold.by === "chats") return none ? { why: "chats", most: most(facts) } : { why: "chatsUnknown" };
      if (hold.by === "account") {
        const { account } = room;
        if (account.answer === "none")
          return { why: "account", until: account.why === "atLimit" ? account.until : null };
        return { why: "accountUnknown", lasting: account.answer === "unknown" && LASTING.includes(account.why) };
      }
      if (hold.by === "on") continue;
      const memory = hold.by === "hostMemory" ? hostMemory : room.boxMemory;
      if (memory.answer === "none") return { why: hold.by, free: memory.free, needs: memory.needs };
      return { why: `${hold.by}Unknown` };
    }
  }
  if (facts.restsUntil !== null && facts.restsUntil > facts.now) return { why: "rests", until: facts.restsUntil };
  return { why: "next" };
}

const most = ({ settings }: Facts): number => (settings.is === "read" ? settings.values.chats : 0);

function startedFacts(entry: StartedEntry, chats: Facts["chats"]): StartedFacts {
  const { agentId, projectId, model, mode } = entry.start;
  const fact = chats.get(agentId);
  const watched = entry.state === "working" || entry.state === "needsYou" || entry.state === "yourTurn";
  const chat = (): ChatState => {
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
  if (entry.state === "waiting") return { ...base, state: "waiting", reason: reasonOf(facts, queue, entry, cause) };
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
  const { here, settings, held, projects, gateway, measured, now } = facts;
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
    setup: measured?.setup ?? "notAsked",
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
