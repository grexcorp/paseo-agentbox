import { z } from "zod";

/*
 * The box overview: the list of boxes an outside program (the box command, see
 * `server/box-source.ts`) prints, and how projects find their box in it. One home for the format:
 * the daemon checks the list with it, the app shows it and checks a preview again before opening it.
 */

/** A box name, as the box command prints it and as the last segment of a project's folder. */
export const BOX_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The most boxes kept from one list; further entries count as skipped. */
export const MAX_BOXES = 1000;
/** The longest preview address kept, before and after URL parsing. */
export const MAX_PREVIEW_LENGTH = 2048;

/**
 * The preview address to open, or null when it is not one to open: only an `https:` address that
 * URL parsing accepts, without user name or password, at most 2048 characters. Gives the address
 * as URL parsing writes it (scheme and host in lower case), so what is opened is what was checked.
 * The app checks again with this before it opens a link.
 */
export function safePreview(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_PREVIEW_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  return url.href.length <= MAX_PREVIEW_LENGTH ? url.href : null;
}

// Control characters (C0, DEL and C1) are not shown in a role.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * One entry of the list the box command prints. Keys beyond these are dropped, not a reason to
 * skip the entry: the program may print more than the overview shows. Every value is checked
 * strictly; an entry with one bad value (an unsafe preview too) is skipped as a whole.
 */
export const boxSchema = z.object({
  name: z.string().regex(BOX_NAME_PATTERN),
  state: z.string().regex(/^[a-z]{1,16}$/),
  imageCurrent: z.boolean(),
  preview: z
    .string()
    .nullable()
    .transform((value, ctx) => {
      if (value === null) return null;
      const safe = safePreview(value);
      if (safe === null) ctx.addIssue({ code: "custom", message: "not a safe https address" });
      return safe;
    }),
  role: z
    .string()
    .min(1)
    .max(64)
    .refine((value) => !CONTROL.test(value), "control character")
    .nullable(),
});
export type Box = z.output<typeof boxSchema>;

export type BoxList =
  | { ok: true; boxes: Box[]; skipped: number }
  | { ok: false; reason: "output is not valid JSON" | "output is not a JSON array" };

/**
 * Reads the box command's output. Invalid entries are skipped and counted; so are all entries of a
 * name that more than one valid entry claims (which of them is right is not guessed), and every
 * entry past the first 1000 boxes. Never throws, and the reason names no part of the output.
 */
export function parseBoxList(stdout: string): BoxList {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "output is not valid JSON" };
  }
  if (!Array.isArray(parsed)) return { ok: false, reason: "output is not a JSON array" };
  const valid: Box[] = [];
  for (const entry of parsed) {
    const result = boxSchema.safeParse(entry);
    if (result.success) valid.push(result.data);
  }
  const claims = new Map<string, number>();
  for (const box of valid) claims.set(box.name, (claims.get(box.name) ?? 0) + 1);
  const boxes = valid.filter((box) => claims.get(box.name) === 1).slice(0, MAX_BOXES);
  return { ok: true, boxes, skipped: parsed.length - boxes.length };
}
