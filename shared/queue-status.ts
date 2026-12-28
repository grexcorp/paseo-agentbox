import { z } from "zod";
import { queueSettingsSchema } from "./queue-settings";

/*
 * What the daemon says of the queue of tasks: every state, cause and reason the Queue tab has a sentence for, as the
 * schema of the RPC that carries them (`shared/queue-rpc.ts`). The daemon alone finds them out
 * (`server/queue/status.ts`); the tab derives none.
 */

/**
 * `entries`: the most open at once, so also the most chats a fault in what starts them could begin. `title` and `text`:
 * the most characters (UTF-16 units) of an entry's title and of its task. `startMs`: how long an entry stays *Starting…*
 * at most.
 */
export const QUEUE_LIMITS = { entries: 50, title: 120, text: 20_000, startMs: 120_000 } as const;

const number = z.number().int().positive();
const at = z.number();

export const answerSchema = z.enum(["room", "none", "unknown"]);

/** What stops the whole queue without an entry of its own to blame. */
export const standstillSchema = z.enum([
  "settingsUnread",
  "settingsInvalid",
  /** The queue is on, but project, model or mode is not chosen. */
  "choices",
  "unreadable",
  /** Another process of the plugin has the queue's file, as for a moment while the plugin is loaded again. */
  "elsewhere",
  "unsaved",
  "setup",
  "gateway",
  /** Paseo no longer has the project. */
  "project",
]);
export type Standstill = z.output<typeof standstillSchema>;

/** Why the whole queue stands still. */
export const causeSchema = z.union([
  z.object({ why: standstillSchema }),
  /** The entry `number` failed to start, it is not clear whether it started, or whether its chat finished. */
  z.object({ why: z.enum(["notStarted", "startUnclear", "unclear"]), number }),
]);
export type Cause = z.output<typeof causeSchema>;

/** What is to be done elsewhere before the queue can start anything. */
export const firstStepSchema = z.enum(["boxMode", "paseo", "setup", "gateway"]);
export type FirstStep = z.output<typeof firstStepSchema>;

/** Why an entry that waits doesn't start: the first that holds, in the order they are told. */
export const waitReasonSchema = z.discriminatedUnion("why", [
  /** Waits for the open entry `number`, or the entry `number` before it was skipped. */
  z.object({ why: z.enum(["after", "skipped"]), number }),
  /** The entry `number` starts first. */
  z.object({ why: z.literal("notFirst"), number }),
  z.object({ why: z.enum(["off", "paused"]) }),
  z.object({ why: z.literal("stopped"), cause: causeSchema }),
  z.object({ why: z.enum(["boxMode", "paseo"]) }),
  /** Another entry's chat is on its way. */
  z.object({ why: z.literal("starting"), number }),
  /** Paseo doesn't say how the chat of the entry `number` is. */
  z.object({ why: z.literal("chatUnknown"), number }),
  /** Paseo didn't say its projects, so it isn't known where a chat would be made. */
  z.object({ why: z.literal("projectUnknown") }),
  z.object({ why: z.enum(["setupUnknown", "chatsUnknown", "hostMemoryUnknown", "boxMemoryUnknown"]) }),
  z.object({ why: z.literal("chats"), most: z.number() }),
  z.object({ why: z.enum(["hostMemory", "boxMemory"]), free: z.number(), needs: z.number() }),
  z.object({ why: z.literal("account"), until: at.nullable() }),
  z.object({ why: z.literal("accountUnknown"), lasting: z.boolean() }),
  z.object({ why: z.literal("rests"), until: at }),
  /** Nothing holds it: it starts at the next look. */
  z.object({ why: z.literal("next") }),
]);
export type WaitReason = z.output<typeof waitReasonSchema>;

/** A number of the memory in bytes: `atRest` is a box that doesn't run, which holds nothing up. */
export const memoryFactSchema = z.discriminatedUnion("is", [
  z.object({ is: z.literal("known"), free: z.number(), needs: z.number(), enough: z.boolean() }),
  z.object({ is: z.literal("atRest"), needs: z.number() }),
  z.object({ is: z.literal("unknown") }),
  z.object({ is: z.literal("notAsked") }),
]);
export type MemoryFact = z.output<typeof memoryFactSchema>;

/** Why it is not known whether the Claude account has room (`AccountRoom` in `server/claude-accounts.ts`, or no answer). */
export const UNKNOWN_ACCOUNT = [
  "settings",
  "noAccount",
  "noGateway",
  "notChecked",
  "noNumbers",
  "modelNotChecked",
  "checkFailed",
  "noAnswer",
] as const;

export const accountFactSchema = z.discriminatedUnion("is", [
  z.object({ is: z.literal("room"), account: z.string(), label: z.string() }),
  z.object({ is: z.literal("none"), account: z.string(), label: z.string(), until: at.nullable() }),
  /** `lasting`: it won't be known by waiting alone, as the gateway's answers lack the numbers or no check can be made. */
  z.object({
    is: z.literal("unknown"),
    account: z.string().nullable(),
    label: z.string().nullable(),
    why: z.enum(UNKNOWN_ACCOUNT),
    lasting: z.boolean(),
  }),
  z.object({ is: z.literal("notAsked") }),
]);
export type AccountFact = z.output<typeof accountFactSchema>;

/**
 * The settings as read last. `revision` is what a change of them names; `unread`: not yet, or the file can't be read;
 * `invalid`: what is saved is no settings.
 */
export const settingsNowSchema = z.discriminatedUnion("is", [
  z.object({ is: z.literal("read"), values: queueSettingsSchema, revision: z.string() }),
  z.object({ is: z.literal("invalid"), revision: z.string() }),
  z.object({ is: z.literal("unread") }),
]);
export type SettingsNow = z.output<typeof settingsNowSchema>;

const entryBase = {
  number,
  title: z.string(),
  text: z.string(),
  /** Since when it is in its state (a waiting one: when it was added), the wall clock in ms. */
  since: at,
  /** The entries that wait for it. */
  waitedForBy: z.array(number),
};
const started = {
  agentId: z.string(),
  /** Whether Paseo has a chat to open: `archived` and `gone` as it said last, `unknown` where a start left it open. */
  chat: z.enum(["open", "archived", "gone", "unknown"]),
  /** Set while Paseo doesn't say how the chat is now: when it last did, or since when the entry is so. */
  asOf: at.nullable(),
  startedWith: z.object({ projectId: z.string(), model: z.string(), mode: z.string() }),
};
/** What it waits for, which says what a move or a deletion makes of the line (`shared/queue-order.ts`). */
const waitsSchema = z.union([
  z.object({ on: z.enum(["none", "settled"]) }),
  z.object({ on: z.enum(["entry", "skipped"]), number }),
]);
/** What Paseo or the plugin said of it. */
const detail = z.string().nullable();

export const entryStatusSchema = z.discriminatedUnion("state", [
  z.object({ ...entryBase, state: z.literal("waiting"), waits: waitsSchema, reason: waitReasonSchema }),
  z.object({ ...entryBase, ...started, state: z.literal("starting") }),
  z.object({ ...entryBase, ...started, state: z.literal("working"), doing: z.enum(["turn", "background", "account"]) }),
  z.object({
    ...entryBase,
    ...started,
    state: z.literal("needsYou"),
    why: z.enum(["question", "failed", "interrupted", "unclear"]),
    detail,
  }),
  z.object({ ...entryBase, ...started, state: z.literal("yourTurn"), why: z.enum(["rests", "archived", "gone"]) }),
  /** It failed for good, or its chat came up in another project. */
  z.object({ ...entryBase, ...started, state: z.literal("notStarted"), why: z.enum(["failed", "elsewhere"]), detail }),
  /** There may be no chat, or the chat may not have its task. */
  z.object({ ...entryBase, ...started, state: z.literal("startUnclear"), why: z.enum(["noChat", "noTask"]), detail }),
]);
export type EntryStatus = z.output<typeof entryStatusSchema>;

/** A closed entry. `text` is null once its chat had the task; else the queue may hold the only copy. */
const closedSchema = z.object({
  number,
  title: z.string(),
  text: z.string().nullable(),
  how: z.enum(["merged", "done", "skipped"]),
  at,
});

export const queueStatusSchema = z.object({
  /** `notHere`: no queue on this host, `first` says what it lacks. */
  state: z.enum(["notHere", "off", "paused", "running", "stopped"]),
  /** What stops it, also while it is paused or off. */
  cause: causeSchema.nullable(),
  first: z.array(firstStepSchema),
  /** What is still to be chosen before it can be turned on. */
  missing: z.array(z.enum(["project", "model", "mode"])),
  settings: settingsNowSchema,
  /** The chosen project; its name is null while Paseo did not say it. */
  project: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  /** What a change names, null while the queue was not read. */
  revision: z.number().nullable(),
  places: z.object({
    most: z.number(),
    /** Held by entries of the queue, and by other chats at work, null while not known. */
    own: z.number(),
    others: z.number().nullable(),
    taken: z.number().nullable(),
  }),
  setup: z.enum([...answerSchema.options, "notAsked"]),
  hostMemory: memoryFactSchema,
  boxMemory: memoryFactSchema,
  account: accountFactSchema,
  /** When the numbers were asked for, the wall clock in ms. */
  measuredAt: at.nullable(),
  /** Whether everything a start needs to know is known. */
  allKnown: z.boolean(),
  /** Null while the queue was not read or can't be. */
  entries: z.array(entryStatusSchema).nullable(),
  closed: z.array(closedSchema).nullable(),
  now: at,
});
export type QueueStatus = z.output<typeof queueStatusSchema>;
