import { z } from "zod";
import { CONTROL, PROFILE_NAME_PATTERN } from "./boxes";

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

const text = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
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
  | { ok: true; profiles: BoxProfile[]; skipped: number }
  | { ok: false; reason: "output is not valid JSON" | "output is not a JSON array" | `output has more than ${typeof MAX_PROFILES} entries` };

/**
 * Reads the output of `profiles --json`. An array of more than 50 entries is refused before any
 * entry is read, so a huge list costs no check per entry. Invalid entries are skipped and counted,
 * so are all entries of a name that more than one valid entry claims. Never throws, and the reason
 * names no part of the output.
 */
export function parseProfiles(stdout: string): ProfileList {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "output is not valid JSON" };
  }
  if (!Array.isArray(parsed)) return { ok: false, reason: "output is not a JSON array" };
  if (parsed.length > MAX_PROFILES) return { ok: false, reason: `output has more than ${MAX_PROFILES} entries` };
  const valid: BoxProfile[] = [];
  for (const entry of parsed) {
    const result = boxProfileSchema.safeParse(entry);
    if (result.success) valid.push(result.data);
  }
  const claims = new Map<string, number>();
  for (const profile of valid) claims.set(profile.name, (claims.get(profile.name) ?? 0) + 1);
  const profiles = valid.filter((profile) => claims.get(profile.name) === 1);
  return { ok: true, profiles, skipped: parsed.length - profiles.length };
}
