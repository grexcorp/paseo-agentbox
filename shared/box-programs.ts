import { z } from "zod";

/*
 * What keeps a running box from its update (invariant B40), as an opened row of the *Boxes* tab and the dialog of
 * *Force Update* get it: each program by its name and start alone. Its arguments never leave the daemon, as they may
 * hold secrets.
 */

/** How many programs one answer names, the oldest first; the others are a number. */
export const PROGRAMS_NAMED = 3;
/** The longest name; the kernel itself keeps 15 characters of one. */
export const PROGRAM_NAME_MAX = 32;

/** What a name may hold: it comes from the box, where any program calls itself what it wants. */
const PROGRAM_NAME = /^[A-Za-z0-9 ._+:@/()~?-]+$/;
/** Any other character. */
export const NOT_IN_A_NAME = /[^A-Za-z0-9 ._+:@/()~?-]/gu;

export const boxProgramsSchema = z
  .object({
    /** Null while it can't be read, or nothing holds the box, or it waits for something else. */
    holds: z
      .object({
        programs: z
          .array(
            z
              .object({
                name: z.string().max(PROGRAM_NAME_MAX).regex(PROGRAM_NAME),
                /** When it began; null where Podman doesn't say. */
                since: z.iso.datetime().nullable(),
              })
              .strict(),
          )
          .max(PROGRAMS_NAMED),
        /** How many more there are. */
        more: z.number().int().nonnegative(),
        /** A session of an agent or a terminal holds the box, whatever runs in it. */
        session: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type BoxProgramsAnswer = z.output<typeof boxProgramsSchema>;
/** What holds a box: at least a program or a session. */
export type BoxHolds = NonNullable<BoxProgramsAnswer["holds"]>;
