import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { PREVIEWS_MAX } from "./box-record";

/*
 * What the owner chooses for the built-in boxes: a settings document of its own, which the Boxes tab writes and the
 * daemon reads each time it makes a box's container (*Create Box*, *Set Up Again*, a missing box's next start). Paseo's
 * daemon checks it with this schema, whatever an app sends.
 */

export const boxSettingsSchema = z.object({
  /** How many preview addresses a box gets (`previewPorts` in shared/box-record.ts). */
  previews: z.number().int().min(1).max(PREVIEWS_MAX).default(1),
});
export type BoxSettings = z.output<typeof boxSettingsSchema>;

export const boxSettingsDefinition = defineSettings({
  id: "boxes",
  scope: "host",
  version: 1,
  schema: boxSettingsSchema,
});

export const DEFAULT_BOX_SETTINGS: BoxSettings = Object.freeze(boxSettingsSchema.parse({}));
