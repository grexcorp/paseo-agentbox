import { z } from "zod";
import { BOX_NAME_PATTERN, MAX_BOXES } from "./boxes";
import { cappedArray, cappedRecord } from "./capped";

/*
 * Stopping boxes nothing runs in (invariant B48): what can be chosen, the boxes that run on all the same, and which boxes
 * the daemon stopped so (`server/box-idle.ts`).
 */

/** After how many hours without a session a running box is stopped; 0 is never. The settings document takes no other. */
export const IDLE_HOURS = Object.freeze([0, 1, 2, 4, 8, 24] as const);
/**
 * What holds until the user chooses: long enough for a preview left running overnight, and what was forgotten in a box
 * still ends within a day.
 */
export const DEFAULT_IDLE_HOURS: IdleHours = 24;
export const idleHoursSchema = z.literal(IDLE_HOURS);
export type IdleHours = z.output<typeof idleHoursSchema>;

/** The boxes that are never stopped so, by name. */
export const keepRunningSchema = cappedRecord(z.string().regex(BOX_NAME_PATTERN), z.literal(true), MAX_BOXES);

/** The two choices of the settings document `boxes` (`shared/box-settings.ts`). */
export interface IdleChoice {
  idleHours: IdleHours;
  keepRunning: Readonly<Record<string, true>>;
}

/** After how many hours without a session the box `name` is stopped; 0 for never. Pure. */
export function idleHoursOf({ idleHours, keepRunning }: IdleChoice, name: string): IdleHours {
  return Object.hasOwn(keepRunning, name) ? 0 : idleHours;
}

/** The boxes that stand still as nothing ran in them: when each was stopped, and after how many hours. */
export const idleStoppedSchema = cappedArray(
  z.object({ name: z.string().regex(BOX_NAME_PATTERN), at: z.iso.datetime(), hours: idleHoursSchema }),
  MAX_BOXES,
);
export type IdleStopped = z.output<typeof idleStoppedSchema>;
