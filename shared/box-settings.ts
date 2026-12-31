import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { DEFAULT_IDLE_HOURS, idleHoursSchema, keepRunningSchema } from "./box-idle";
import { BOX_LANGUAGES } from "./box-languages";
import { boxMemorySchema, DEFAULT_BOX_MEMORY, ownMemorySchema } from "./box-memory";
import { PREVIEWS_MAX } from "./box-record";
import { DEFAULT_FILE_LIMIT_MB, fileLimitSchema } from "./box-files";
import { SNAPSHOT_LIMITS_GB } from "./box-snapshots";
import { cappedArray } from "./capped";
import { gitProblem, type GitKey } from "./git-identity";

/*
 * What the owner chooses for the built-in boxes: a settings document of its own, which the Boxes tab writes and the
 * daemon reads each time it makes a box's container (*Create Box*, *Set Up Again*, a missing box's next start),
 * before each weekly update and each snapshot, and at each look at the running boxes' memory (`server/box-memory.ts`) or
 * at the boxes nothing runs in (`server/box-idle.ts`), and where a large file is uploaded or downloaded. Paseo's daemon
 * checks it with this schema, whatever an app sends.
 */

/** A Git value as the form saves it: none, or one it takes. */
const gitSchema = (key: GitKey) =>
  z.string().refine((value) => value === "" || (gitProblem(key, value) === null && value === value.trim()));

/** Languages by their fixed names, each once: never a version, an address or a path, as every connected app may write it. */
const languagesSchema = cappedArray(z.enum(BOX_LANGUAGES), BOX_LANGUAGES.length).refine(
  (languages) => new Set(languages).size === languages.length,
);

export const boxSettingsSchema = z.object({
  /** How many preview addresses a box gets (`previewPorts` in shared/box-record.ts). */
  previews: z.number().int().min(1).max(PREVIEWS_MAX).default(1),
  /** Whether *Update All* runs by itself every week (`server/box-weekly.ts`); not in a document from before it. */
  updates: z.enum(["off", "weekly"]).default("off"),
  /** How much memory a box may use, in GB, and the boxes with a limit of their own; not in a document from before them. */
  memory: boxMemorySchema.default(DEFAULT_BOX_MEMORY),
  ownMemory: ownMemorySchema.default({}),
  /** Whether snapshots are taken by themselves while agents work (`server/snapshots.ts`), and what a box's may take. */
  snapshots: z.enum(["off", "on"]).default("off"),
  snapshotGb: z.union(SNAPSHOT_LIMITS_GB.map((gb) => z.literal(gb))).default(2),
  /** After how many hours without a session a box is stopped, 0 never, and the boxes that run on; not in one from before them. */
  idleHours: idleHoursSchema.default(DEFAULT_IDLE_HOURS),
  keepRunning: keepRunningSchema.default({}),
  /** The largest file the Files screen uploads or downloads, in MB; not in a document from before it. */
  fileLimitMb: fileLimitSchema.default(DEFAULT_FILE_LIMIT_MB),
  /** The languages whose tools and language servers the box image gets; not in a document from before them. */
  languages: languagesSchema.default([]),
  /** The Git name and e-mail of commits in the boxes; empty for the daemon user's own (`shared/git-identity.ts`). */
  gitName: gitSchema("name").default(""),
  gitEmail: gitSchema("email").default(""),
});
export type BoxSettings = z.output<typeof boxSettingsSchema>;

export const boxSettingsDefinition = defineSettings({
  id: "boxes",
  scope: "host",
  version: 1,
  schema: boxSettingsSchema,
});

export const DEFAULT_BOX_SETTINGS: BoxSettings = Object.freeze(boxSettingsSchema.parse({}));
