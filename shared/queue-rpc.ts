import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { queueSettingsSchema } from "./queue-settings";
import { queueStatusSchema, waitReasonSchema } from "./queue-status";

/*
 * The calls of the Queue tab: the plugin's only way into the queue of tasks. What each may do, and what a change is checked by
 * before anything is decided: `server/queue/calls.ts` and docs/security.md, "Queue of tasks".
 */

/** The `kind` in the data of a push of the queue that has no chat to open: a tap on it opens the Queue tab. */
export const QUEUE_PUSH_KIND = "queue";

/** The right a caller of these needs on the daemon, in Paseo's words. */
export const QUEUE_RIGHT = "daemon.manage";

/**
 * The right as Paseo reads it off a contract, which it checks before the plugin hears of the call. It is also Paseo's
 * default; the types of 0.22.4 don't know the field, so it is put in by a spread, and `calls.ts` checks the right anew.
 */
const GUARDED = { permissions: [QUEUE_RIGHT] };

/** The most characters of a task the list carries; the whole one is read by `queueTextRpc`. */
export const TASK_SHOWN = 300;

const number = z.number().int().positive();

/**
 * All there is to show, of what the daemon knows now. With `look` it also looks at every chat and measures anew, in the
 * background: `looking` says that this goes on. With `again` a queue file that could not be read is read again first.
 */
export const queueRpc = defineRpc({
  ...GUARDED,
  name: "agentbox.queue",
  input: z.object({ look: z.boolean(), again: z.boolean() }),
  output: queueStatusSchema.extend({ looking: z.boolean() }),
});
export type QueueRead = z.output<typeof queueRpc.output>;

/** The whole task of the entry `number`, open or closed; null when no entry has the number or its text is gone. */
export const queueTextRpc = defineRpc({
  ...GUARDED,
  name: "agentbox.queue.text",
  input: z.object({ number }),
  output: z.object({ text: z.string().nullable() }),
});

const waits = z.enum(["none", "above"]);

/** What the owner asks for. A title and a text are taken as they come and refused in the answer where they don't fit. */
export const queueStepSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("add"), title: z.string(), text: z.string(), waits }),
  z.object({
    do: z.literal("edit"),
    number,
    title: z.string().optional(),
    text: z.string().optional(),
    waits: waits.optional(),
  }),
  z.object({ do: z.literal("move"), number, before: number.nullable() }),
  z.object({ do: z.literal("remove"), number }),
  z.object({ do: z.literal("pause"), paused: z.boolean() }),
  z.object({ do: z.literal("close"), number, how: z.enum(["merged", "done"]) }),
  z.object({ do: z.literal("skip"), number, others: z.enum(["stay", "start"]) }),
  /** *Try Again* of an entry that did not start, or whose start is unclear. */
  z.object({ do: z.literal("tryAgain"), number }),
  /** *Continue* of an entry a restart interrupted. */
  z.object({ do: z.literal("goOn"), number }),
  /** *Try Again* of a queue that couldn't be saved. */
  z.object({ do: z.literal("saveAgain") }),
]);
export type QueueStep = z.output<typeof queueStepSchema>;

/** Why nothing was changed. The first five are the checks of every change (`calls.ts`), told in their order. */
export const queueRefusalSchema = z.enum([
  "boxMode",
  "paseo",
  "setup",
  "setupUnknown",
  /** The call is not from an app of a person: from an agent, a schedule or a plugin, or Paseo doesn't say from whom. */
  "caller",
  /** The account may not manage the daemon. */
  "right",
  /** It was decided on another state than the one there now. */
  "stale",
  "badTitle",
  "badText",
  "badOrder",
  "full",
  "unknownEntry",
  "wrongState",
  "notNext",
  /** The queue was being changed at the same moment. */
  "changed",
  /** Turned on without a project, a model or a mode. */
  "choices",
  "gateway",
  /** Paseo has no such project, or didn't say which it has. */
  "project",
  "projectUnknown",
  /** The settings can't be used as they are, so nothing of them can be changed but all at once. */
  "settingsInvalid",
]);
export type QueueRefusal = z.output<typeof queueRefusalSchema>;

/** What came of a change. */
export const queueAnswerSchema = z.discriminatedUnion("is", [
  z.object({ is: z.literal("done") }),
  z.object({ is: z.literal("refused"), why: queueRefusalSchema }),
  /** *Try Again* found no room, or something else in the way. */
  z.object({ is: z.literal("held"), reason: waitReasonSchema }),
  /** It couldn't be saved, and nothing changed. */
  z.object({ is: z.literal("unsaved") }),
  /** Nobody knows whether it was saved, or whether Paseo took *Continue*. */
  z.object({ is: z.literal("unknown") }),
  /** The file can't be read, or is another process's; the plugin has stopped. Nothing changed. */
  z.object({ is: z.enum(["unreadable", "elsewhere", "stopped"]) }),
]);
export type QueueAnswer = z.output<typeof queueAnswerSchema>;

/** Changes the queue of `revision`, the one the owner saw. */
export const queueChangeRpc = defineRpc({
  ...GUARDED,
  name: "agentbox.queue.change",
  input: z.object({ revision: z.number().int().nonnegative(), step: queueStepSchema }),
  output: queueAnswerSchema,
});

const { projectId, model, mode, chats, memoryGb } = queueSettingsSchema.shape;

export const queueSettingSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("project"), projectId: projectId.unwrap().unwrap() }),
  z.object({ do: z.literal("model"), model: model.unwrap().unwrap() }),
  z.object({ do: z.literal("mode"), mode: mode.unwrap().unwrap() }),
  z.object({ do: z.literal("chats"), chats: chats.unwrap() }),
  z.object({ do: z.literal("memoryGb"), memoryGb: memoryGb.unwrap() }),
  /** `model`: what the tab showed as chosen, Paseo's own default, while none was saved; it is saved with it. */
  z.object({ do: z.literal("on"), on: z.boolean(), model: model.unwrap().unwrap().optional() }),
  /** Back to the defaults, which are off. */
  z.object({ do: z.literal("defaults") }),
]);
export type QueueSetting = z.output<typeof queueSettingSchema>;

/** Changes one of the settings, those of `revision` that the owner saw. */
export const queueSettingsRpc = defineRpc({
  ...GUARDED,
  name: "agentbox.queue.settings",
  input: z.object({ revision: z.string().min(1).max(128), change: queueSettingSchema }),
  output: queueAnswerSchema,
});
