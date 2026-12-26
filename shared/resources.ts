import { z } from "zod";
import { BOX_NAME_PATTERN, MAX_BOXES } from "./boxes";
import { cappedArray } from "./capped";

/*
 * What the host and each running box use right now (invariant B45), as the *Resources* screen gets it: numbers, the box
 * names, and whether memory ran out in a box lately, nothing else. Processor time is a count that only grows (`ran`), so
 * two answers and the time between them (`at`) say how busy the processor was.
 */

const amount = z.number().int().nonnegative();

export const resourcesSchema = z.object({
  /** Another number for each start of the plugin: only answers with the same one can be compared. */
  start: amount,
  /** When this was measured, in ms on a clock of the daemon's that never goes back; of use only beside another answer's. */
  at: amount,
  host: z.object({
    /** Bytes in use, without what the kernel gives back by itself, and all there are. */
    memory: z.object({ uses: amount, all: amount }),
    cores: z.number().int().positive(),
    /** How long the host's cores were busy since it started, all together, in ms. */
    ran: amount,
  }),
  /** The running boxes, as Podman said last; null while it never did, or not for a while. */
  boxes: cappedArray(
    z.object({
      name: z.string().regex(BOX_NAME_PATTERN),
      /** Null while it can't be read. */
      use: z
        .object({
          /** Bytes its programs hold. */
          uses: amount,
          /** The most it may use, never more than the host has. */
          limit: amount,
          /** How long its programs ran since it started, all cores together, in ms. */
          ran: amount,
          /** Memory ran out in it, which is still news (`ranOutSchema`). */
          ranOut: z.boolean(),
        })
        .nullable(),
    }),
    MAX_BOXES,
  ).nullable(),
});
export type Resources = z.output<typeof resourcesSchema>;
export type ResourceBox = NonNullable<Resources["boxes"]>[number];
