import { z } from "zod";
import { BOX_NAME_PATTERN, MAX_BOXES } from "./boxes";
import { cappedArray, cappedRecord } from "./capped";

/*
 * How much memory a built-in box may use: what can be chosen, the choice of one box, and how the running boxes
 * stand to it (`server/box-memory.ts`). A limit is only a ceiling: nothing of it is reserved.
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
 * How much of a lower limit a running box may already use to get it. Never nearly all: the kernel ends programs of a box that
 * comes over its limit, and what is counted leaves out what the kernel itself holds for the box.
 */
export const MEMORY_FITS = 0.8;

/**
 * A running box as the daemon found it, in bytes: its limit, what its programs hold, and how much of that Linux swapped out
 * (none without the number).
 */
const memoryNowSchema = z.object({
  has: z.number().int().nonnegative(),
  uses: z.number().int().nonnegative(),
  swapped: z.number().int().positive().optional(),
});
export type MemoryNow = z.output<typeof memoryNowSchema>;

/**
 * How a running box stands to the limit `wanted`, for the daemon and the app alike: it has it (`set`), or it does not yet,
 * as it uses too much for a lower one (`inUse`), as Podman did not change it (`refused`, the limit it refused), or as the
 * daemon gives it only with its next look (`soon`); `unknown` while what it has can't be read. A limit above the host's
 * memory is as good as the host's. Pure.
 */
export function memoryState(
  { now, refused }: { now: MemoryNow | null; refused: BoxMemory | null },
  wanted: BoxMemory,
  host: number,
): "set" | "unknown" | "inUse" | "refused" | "soon" {
  if (now === null) return "unknown";
  const bytes = wanted * GB;
  if (Math.min(now.has, host) === Math.min(bytes, host)) return "set";
  if (bytes < now.has && now.uses > bytes * MEMORY_FITS) return "inUse";
  return refused === wanted ? "refused" : "soon";
}

/**
 * A running box in which Linux ended programs as memory ran out, its own or the host's: how many since the box started,
 * whether that is still news, and when the plugin first saw the last of them, null where it doesn't know
 * (`server/box-ran-out.ts`).
 */
export const ranOutSchema = z.object({
  programs: z.number().int().positive(),
  lately: z.boolean(),
  at: z.iso.datetime().nullable(),
});
export type RanOut = z.output<typeof ranOutSchema>;

/**
 * The boxes' memory in the boxes answer: the host's own in bytes, and each running box as it is at this answer (`memoryState`
 * says how it stands). `moving` while one of them gets its limit with the daemon's next look, so the app asks again soon.
 */
export const boxMemoryViewSchema = z.object({
  host: z.number().int().positive(),
  running: cappedArray(
    z.object({
      name: z.string().regex(BOX_NAME_PATTERN),
      now: memoryNowSchema.nullable(),
      refused: boxMemorySchema.nullable(),
      ranOut: ranOutSchema.nullable(),
    }),
    MAX_BOXES,
  ),
  moving: z.boolean(),
});
export type BoxMemoryView = z.output<typeof boxMemoryViewSchema>;
export type RunningMemory = BoxMemoryView["running"][number];
