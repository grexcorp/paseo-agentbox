import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { idleHoursSchema, keepRunningSchema } from "./box-idle";
import { boxMemorySchema, DEFAULT_BOX_MEMORY, ownMemorySchema } from "./box-memory";
import { PREVIEWS_MAX } from "./box-record";
import { DEFAULT_FILE_LIMIT_MB, fileLimitSchema } from "./box-files";
import { SNAPSHOT_LIMITS_GB } from "./box-snapshots";

/*
 * What the owner chooses for the built-in boxes: a settings document of its own, which the Boxes tab writes and the
 * daemon reads each time it makes a box's container (*Create Box*, *Set Up Again*, a missing box's next start),
 * before each weekly update and each snapshot, and at each look at the running boxes' memory (`server/box-memory.ts`) or
 * at the boxes nothing runs in (`server/box-idle.ts`), and where a large file is uploaded or downloaded. Paseo's daemon
 * checks it with this schema, whatever an app sends.
 */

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
  idleHours: idleHoursSchema.default(0),
  keepRunning: keepRunningSchema.default({}),
  /** The largest file the Files screen uploads or downloads, in MB; not in a document from before it. */
  fileLimitMb: fileLimitSchema.default(DEFAULT_FILE_LIMIT_MB),
});
export type BoxSettings = z.output<typeof boxSettingsSchema>;

export const boxSettingsDefinition = defineSettings({
  id: "boxes",
  scope: "host",
  version: 1,
  schema: boxSettingsSchema,
});

export const DEFAULT_BOX_SETTINGS: BoxSettings = Object.freeze(boxSettingsSchema.parse({}));
