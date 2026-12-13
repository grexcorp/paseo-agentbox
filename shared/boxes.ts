import { z } from "zod";

/*
 * The box overview: the list of boxes an outside program (the box command, see
 * `server/box-source.ts`) prints, and how projects find their box in it. One home for the format:
 * the daemon checks the list with it, the app shows it and checks a preview again before opening it.
 */

/** The longest box name, in characters. */
export const BOX_NAME_MAX = 63;
/** A box name, as the box command prints it and as the last segment of a project's folder. */
export const BOX_NAME_PATTERN = new RegExp(`^[a-z0-9][a-z0-9-]{0,${BOX_NAME_MAX - 1}}$`);
/** The most boxes kept from one list; further entries count as skipped. */
export const MAX_BOXES = 1000;
/** The longest preview address kept, before and after URL parsing. */
export const MAX_PREVIEW_LENGTH = 2048;

/**
 * A profile name, as the box list reports a box's profile, the profile list (`profiles --json`)
 * names one, and a profile change asks for one. Never `-` (back to Standard) or an option.
 */
export const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** The memory sizes a box can have, in the box command's words, smallest first. */
export const MEMORY_SIZES = ["4g", "6g", "8g", "10g"] as const;
export type MemorySize = (typeof MEMORY_SIZES)[number];
/** The memory a box has when none was chosen (Standard); the box list reports it as null. */
export const STANDARD_MEMORY = "6g" satisfies MemorySize;
/** A memory size the box list reports: every size but Standard. */
export type BoxMemory = Exclude<MemorySize, typeof STANDARD_MEMORY>;
export const BOX_MEMORIES = MEMORY_SIZES.filter((size): size is BoxMemory => size !== STANDARD_MEMORY);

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

/**
 * Characters not taken in a role or a group's name: control characters (Cc: C0, DEL, C1), format
 * characters (Cf: zero-width characters, bidi overrides and isolates, the soft hyphen) and the
 * line and paragraph separators (Zl, Zp). Invisible, or able to turn the text around it.
 */
export const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * One entry of the list the box command prints. Keys beyond these are dropped, not a reason to
 * skip the entry: the program may print more than the overview shows. Every value is checked
 * strictly; an entry with one bad value (an unsafe preview too) is skipped as a whole. Only
 * `profile` and `memory`, which older box commands do not print, are never a reason to skip: a
 * missing, invalid or unknown value reads as null (Standard).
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
  // An empty role is no role.
  role: z
    .string()
    .max(64)
    .refine((value) => !CONTROL.test(value), "control character")
    .nullable()
    .transform((value) => (value === "" ? null : value)),
  /** The box's profile, or null for Standard. */
  profile: z.string().regex(PROFILE_NAME_PATTERN).nullable().catch(null),
  /** The box's memory, or null for Standard (`STANDARD_MEMORY`, which itself reads as null too). */
  memory: z.enum(BOX_MEMORIES).nullable().catch(null),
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

/** What the overview shows at a project. */
export type BoxMatch =
  /** The box named like the project's folder. */
  | { kind: "box"; box: Box }
  /** The folder name is a box name, but there is no such box. */
  | { kind: "none" }
  /** Another project's folder has the same name (or the list has the name twice): no box is shown. */
  | { kind: "ambiguous" }
  /** The folder name is not a box name. */
  | { kind: "noName" };

export interface BoxOverview {
  /** One per project, in the order given. */
  projects: Array<{ id: string; match: BoxMatch }>;
  /** Boxes shown at no project, in the order of the list. */
  unmatched: Box[];
}

/** The box name a project's folder stands for: its last path segment, or null when that is no box name. */
export function boxNameOf(rootPath: string): string | null {
  const segment = rootPath.replace(/\/+$/, "").split("/").at(-1) ?? "";
  return BOX_NAME_PATTERN.test(segment) ? segment : null;
}

/**
 * Finds each project's box by the last segment of its folder. A name two projects share shows no
 * box at either, since which one the box belongs to cannot be told. Every box is shown once: at its
 * one project, or among the unmatched.
 */
export function boxesForProjects(
  projects: ReadonlyArray<{ id: string; rootPath: string }>,
  boxes: readonly Box[],
): BoxOverview {
  const count = <T>(items: readonly T[], key: (item: T) => string | null) => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const k = key(item);
      if (k !== null) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  };
  const folders = count(projects, (p) => boxNameOf(p.rootPath));
  const names = count(boxes, (b) => b.name);
  const shown = new Set<Box>();
  const matched = projects.map(({ id, rootPath }): { id: string; match: BoxMatch } => {
    const name = boxNameOf(rootPath);
    if (name === null) return { id, match: { kind: "noName" } };
    if ((folders.get(name) ?? 0) > 1 || (names.get(name) ?? 0) > 1) return { id, match: { kind: "ambiguous" } };
    const box = boxes.find((b) => b.name === name);
    if (!box) return { id, match: { kind: "none" } };
    shown.add(box);
    return { id, match: { kind: "box", box } };
  });
  return { projects: matched, unmatched: boxes.filter((b) => !shown.has(b)) };
}
