import { z } from "zod";
import { cappedArray } from "../shared/capped";

/*
 * Which steps *Sign in* the user has put away (B294): this device's own, in its device settings (`client/nav.tsx`),
 * never on the host.
 */

/** Most steps put away on a device, over all hosts; the oldest go first. */
export const MAX_SIGN_IN_PUT_AWAY = 200;
const HOST_ID_MAX = 256;
const HOME_MAX = 80;

const entrySchema = z
  .object({ host: z.string().min(1).max(HOST_ID_MAX), home: z.string().min(1).max(HOME_MAX) })
  .strict();

/** The steps put away on this device, by host and box home: a box made anew has a new home, and asks again. */
export const signInPutAwaySchema = cappedArray(
  z.union([entrySchema, z.unknown().transform(() => null)]),
  MAX_SIGN_IN_PUT_AWAY,
)
  .transform((list) => list.filter((entry): entry is z.output<typeof entrySchema> => entry !== null))
  .catch([])
  .default([]);
export type SignInPutAway = z.output<typeof signInPutAwaySchema>;

export const isPutAway = (list: SignInPutAway, host: string, home: string): boolean =>
  list.some((entry) => entry.host === host && entry.home === home);

export function withPutAway(list: SignInPutAway, host: string, home: string): SignInPutAway {
  const entry = entrySchema.safeParse({ host, home });
  if (!entry.success || isPutAway(list, host, home)) return list;
  return [...list, entry.data].slice(-MAX_SIGN_IN_PUT_AWAY);
}
