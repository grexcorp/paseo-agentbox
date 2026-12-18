import { z } from "zod";
import { characterCount, CONTROL, PROFILE_NAME_PATTERN, readNamedList, type ListRefusal } from "./boxes";

/*
 * The profiles a box can be given besides Standard: the list the box command prints for
 * `profiles --json` (`server/box-source.ts`). One home for the format: the daemon checks the list
 * with it, the app shows it.
 */

/** The most profiles one list may have; a longer list is refused as a whole, unread. */
export const MAX_PROFILES = 50;
/** The longest title of a profile, in characters. */
export const PROFILE_TITLE_MAX = 40;
/** The longest description of a profile, in characters. */
export const PROFILE_ABOUT_MAX = 200;

/** Text of `min` to `max` characters (code points, `characterCount`), without control or format characters (`CONTROL`). */
const text = (min: number, max: number) =>
  z
    .string()
    .refine((value) => {
      const count = characterCount(value);
      return count >= min && count <= max;
    }, `${min} to ${max} characters`)
    .refine((value) => !CONTROL.test(value), "control character");

/** One profile. Keys beyond these are dropped; every value is checked strictly. */
export const boxProfileSchema = z.object({
  name: z.string().regex(PROFILE_NAME_PATTERN),
  /** What the app shows to choose it; not blank. */
  title: text(1, PROFILE_TITLE_MAX).refine((value) => value.trim() !== "", "blank"),
  /** One line about it, shown under the choice; may be empty. */
  about: text(0, PROFILE_ABOUT_MAX),
});
export type BoxProfile = z.output<typeof boxProfileSchema>;

export type ProfileList =
  { ok: true; profiles: BoxProfile[]; skipped: number } | { ok: false; reason: ListRefusal<typeof MAX_PROFILES> };

/**
 * Reads the output of `profiles --json` (`readNamedList`). An array of more than 50 entries is
 * refused before any entry is read, so a huge list costs no check per entry. Invalid entries and
 * all entries of a name given twice are skipped and counted. Never throws.
 */
export function parseProfiles(stdout: string): ProfileList {
  const list = readNamedList(stdout, boxProfileSchema, { refuseOver: MAX_PROFILES });
  return list.ok ? { ok: true, profiles: list.items, skipped: list.skipped } : list;
}
