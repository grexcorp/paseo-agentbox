import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * What the owner chooses for the queue of tasks: a settings document of its own, which the daemon reads before each
 * start (`server/queue/planner.ts`). The tasks themselves are not in it, as Paseo sends a settings document to every
 * connected app; they stand in the queue's own file (`server/queue/store.ts`).
 */

/** The limits the owner may set: how many chats at once, and how much memory in GB has to be free before a start. */
export const QUEUE_CHATS = { min: 1, max: 5 } as const;
export const QUEUE_MEMORY_GB = { min: 1, max: 16 } as const;

const chosen = z.string().min(1).max(200).nullable();

export const queueSettingsSchema = z.object({
  on: z.boolean().default(false),
  /** The one project whose tasks the queue starts, by Paseo's ID; null until one is chosen. */
  projectId: z.string().min(1).max(512).nullable().default(null),
  /** The Claude model of the chats, as Paseo names it. */
  model: chosen.default(null),
  /** What the chats may do without asking, by Paseo's ID of the mode: never preselected, so null until it is chosen. */
  mode: chosen.default(null),
  /** How many chats may be at work on the host at once, those the owner started counted. */
  chats: z.number().int().min(QUEUE_CHATS.min).max(QUEUE_CHATS.max).default(3),
  /** How much memory has to be free on the host and in the box before a start, in GB. */
  memoryGb: z.number().int().min(QUEUE_MEMORY_GB.min).max(QUEUE_MEMORY_GB.max).default(3),
});
export type QueueSettings = z.output<typeof queueSettingsSchema>;

export const queueSettingsDefinition = defineSettings({
  id: "queue",
  scope: "host",
  version: 1,
  schema: queueSettingsSchema,
});
