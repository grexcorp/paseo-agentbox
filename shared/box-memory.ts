import { z } from "zod";
import { BOX_NAME_PATTERN, MAX_BOXES } from "./boxes";
import { cappedArray, cappedRecord } from "./capped";

/*
 * How much memory a built-in box may use: what can be chosen, the choice of one box, and how the daemon's last look at the
 * running boxes found it (`server/box-memory.ts`). A limit is only a ceiling: nothing of it is reserved.
 */

/** One GB as Podman counts its `g`. */
export const GB = 1024 ** 3;

/** The limits to choose from, in GB: the settings document and the daemon take no other. */
export const BOX_MEMORY = Object.freeze([2, 4, 6, 8, 12, 16, 24, 32, 48, 64] as const);
export const boxMemorySchema = z.literal(BOX_MEMORY);
export type BoxMemory = z.output<typeof boxMemorySchema>;

/** What a box gets while nothing is chosen, or the choice can't be read. */
export const DEFAULT_BOX_MEMORY: BoxMemory = 6;

/** The limits of single boxes, by box name; the others have the one for all. */
export const ownMemorySchema = cappedRecord(z.string().regex(BOX_NAME_PATTERN), boxMemorySchema, MAX_BOXES);

/** The two choices of the settings document `boxes` (`shared/box-settings.ts`). */
export interface MemoryChoice {
  memory: BoxMemory;
  ownMemory: Readonly<Record<string, BoxMemory>>;
}

/** The own limit of the box `name`, null for one that has the limit for all. Pure. */
export function ownMemoryOf({ ownMemory }: Pick<MemoryChoice, "ownMemory">, name: string): BoxMemory | null {
  return Object.hasOwn(ownMemory, name) ? (ownMemory[name] ?? null) : null;
}

/** The limit chosen for the box `name`. Pure. */
export function memoryOf(choice: MemoryChoice, name: string): BoxMemory {
  return ownMemoryOf(choice, name) ?? choice.memory;
}

/**
 * The boxes' memory in the boxes answer: the host's own in bytes, and the running boxes that do not have the limit chosen
 * for them yet. `has` is the limit such a box has, `uses` what its programs use, both in bytes at the last look; `why`:
 * it uses too much for the new one (`inUse`, tried again until it fits), or Podman did not change it (`refused`).
 */
export const boxMemoryViewSchema = z.object({
  host: z.number().int().positive(),
  held: cappedArray(
    z.object({
      name: z.string().regex(BOX_NAME_PATTERN),
      has: z.number().int().nonnegative(),
      uses: z.number().int().nonnegative(),
      why: z.enum(["inUse", "refused"]),
    }),
    MAX_BOXES,
  ),
});
export type BoxMemoryView = z.output<typeof boxMemoryViewSchema>;
export type HeldMemory = BoxMemoryView["held"][number];
