import { z } from "zod";
import { withoutTrailing } from "./outside-text";
import type { PreviewBase } from "./preview-base";

/*
 * The box overview: the list of built-in boxes the daemon reads from Podman (`server/box-source.ts`,
 * `server/podman-boxes.ts`), and how projects find their box in it. One home for the format:
 * the daemon checks the list with it, the app shows it and checks a preview again before opening it.
 */

/** The longest box name, in characters. */
export const BOX_NAME_MAX = 63;
/** A box name, as the box list names it and as the last segment of a project's folder. */
export const BOX_NAME_PATTERN = new RegExp(`^[a-z0-9][a-z0-9-]{0,${BOX_NAME_MAX - 1}}$`);
/** The most boxes kept from one list; further entries count as skipped. */
export const MAX_BOXES = 1000;
/** The longest preview address kept, before and after URL parsing. */
export const MAX_PREVIEW_LENGTH = 2048;

/**
 * The preview ports of built-in boxes, one per box, published only on 127.0.0.1 (`docs/setup.md`, "Built-in boxes").
 * The one home of the range: the daemon hands a box one of them, and `safePreview` opens http only on one of them.
 */
export const PREVIEW_PORTS = Object.freeze({ first: 47100, last: 47199 });

/**
 * The preview address of a built-in box's preview port at `base` (`shared/preview-base.ts`), `<base>:<port>/` as URL
 * parsing writes it; null for any other number. `PREVIEW_URL` in the box is the same without the last `/`.
 */
export function previewAddress(base: PreviewBase, port: number): string | null {
  if (!Number.isInteger(port) || port < PREVIEW_PORTS.first || port > PREVIEW_PORTS.last) return null;
  return `${base}:${port}/`;
}

/**
 * The preview address to open, or null when it is not one to open: an `https:` address that URL
 * parsing accepts, without user name or password, at most 2048 characters; or, the one exception,
 * a built-in box's preview, exactly `previewAddress` of `base` and a port (http on the base's host,
 * at its root, no user, query or fragment). Gives the address as URL parsing writes it (scheme and
 * host in lower case), so what is opened is what was checked. The app checks again with this, and
 * the base the boxes answer names, before it opens a link.
 */
export function safePreview(value: unknown, base: PreviewBase): string | null {
  if (typeof value !== "string" || value.length > MAX_PREVIEW_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === "http:") {
    // The whole address is compared, so no host spelling, user, path, query or fragment gets through.
    return url.port !== "" && url.href === previewAddress(base, Number(url.port)) ? url.href : null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  return url.href.length <= MAX_PREVIEW_LENGTH ? url.href : null;
}

/**
 * Characters not taken in a group's name: control characters
 * (Cc: C0, DEL, C1), format characters (Cf: zero-width characters, bidi overrides and isolates, the
 * soft hyphen) and the line and paragraph separators (Zl, Zp), invisible or able to turn the text
 * around it; and half of a surrogate pair alone (Cs; with the `u` flag a proper pair is one code
 * point and never matches), which is no text at all.
 */
export const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

/**
 * How many characters `text` has, as a limit "in characters" counts them: code points, not the
 * UTF-16 code units `length` counts. An emoji of one code point (such as U+1F600) is one; one made
 * of several (a flag, a skin tone, a ZWJ sequence) counts each of them.
 */
export function characterCount(text: string): number {
  return [...text].length;
}

/**
 * One entry of the box list. Keys beyond these are dropped, not a reason to skip the entry. Every value is checked
 * strictly; an entry with one bad value (an unsafe preview too) is skipped as a whole.
 */
export const boxSchema = z.object({
  name: z.string().regex(BOX_NAME_PATTERN),
  state: z.string().regex(/^[a-z]{1,16}$/),
  imageCurrent: z.boolean(),
  /**
   * Any string here: whether it is safe depends on the base it is read with. The list is read with `boxSchemaFor`, and
   * the boxes answer holds each preview to its own `previewBase` (`shared/rpc.ts`).
   */
  preview: z.string().max(MAX_PREVIEW_LENGTH).nullable(),
});
export type Box = z.output<typeof boxSchema>;

/** `boxSchema` with its preview held to `safePreview` at `base`: an unsafe preview skips the entry. */
export function boxSchemaFor(base: PreviewBase) {
  return boxSchema.extend({
    preview: z
      .string()
      .nullable()
      .transform((value, ctx) => {
        if (value === null) return null;
        const safe = safePreview(value, base);
        if (safe === null) ctx.addIssue({ code: "custom", message: "not a safe preview address" });
        return safe;
      }),
  });
}

/** Whether every box's preview is one `safePreview` keeps as it is at `base`. */
export function previewsSafe(boxes: readonly Box[], base: PreviewBase): boolean {
  return boxes.every((box) => box.preview === null || safePreview(box.preview, base) === box.preview);
}

/** Why a list gives nothing; never names any part of the output. */
export type ListRefusal = "output is not valid JSON" | "output is not a JSON array";

/** A list of named entries, as `readNamedList` reads it. */
export type NamedList<Item> = { ok: true; items: Item[]; skipped: number } | { ok: false; reason: ListRefusal };

/**
 * Reads a JSON array of named entries (the box list).
 * Entries `schema` does not take are skipped and counted; so are all entries of a name that more
 * than one valid entry claims (which of them is right is not guessed). Only the first `keepFirst` of the entries
 * left are kept and the rest count as skipped. Kept plus skipped is the number of entries. Never throws.
 */
export function readNamedList<Schema extends z.ZodType<{ name: string }>>(
  stdout: string,
  schema: Schema,
  limit: { keepFirst: number },
): NamedList<z.output<Schema>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "output is not valid JSON" };
  }
  if (!Array.isArray(parsed)) return { ok: false, reason: "output is not a JSON array" };
  const valid: Array<z.output<Schema>> = [];
  for (const entry of parsed) {
    const result = schema.safeParse(entry);
    if (result.success) valid.push(result.data);
  }
  const claims = new Map<string, number>();
  for (const item of valid) claims.set(item.name, (claims.get(item.name) ?? 0) + 1);
  const once = valid.filter((item) => claims.get(item.name) === 1);
  const items = once.slice(0, limit.keepFirst);
  return { ok: true, items, skipped: parsed.length - items.length };
}

export type BoxList = { ok: true; boxes: Box[]; skipped: number } | { ok: false; reason: ListRefusal };

/**
 * Reads the box list (`readNamedList`): invalid entries and all entries of a name
 * given twice are skipped and counted, and so is every entry past the first 1000 boxes. Never throws.
 */
export function parseBoxList(stdout: string, base: PreviewBase): BoxList {
  const list = readNamedList(stdout, boxSchemaFor(base), { keepFirst: MAX_BOXES });
  return list.ok ? { ok: true, boxes: list.items, skipped: list.skipped } : list;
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
  const segment = withoutTrailing(rootPath, "/").split("/").at(-1) ?? "";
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
  // A name the list has once, the only one that reaches the lookup, has one box: found once, not by a walk per project.
  const byName = new Map(boxes.map((b) => [b.name, b]));
  const shown = new Set<Box>();
  const matched = projects.map(({ id, rootPath }): { id: string; match: BoxMatch } => {
    const name = boxNameOf(rootPath);
    if (name === null) return { id, match: { kind: "noName" } };
    if ((folders.get(name) ?? 0) > 1 || (names.get(name) ?? 0) > 1) return { id, match: { kind: "ambiguous" } };
    const box = byName.get(name);
    if (!box) return { id, match: { kind: "none" } };
    shown.add(box);
    return { id, match: { kind: "box", box } };
  });
  return { projects: matched, unmatched: boxes.filter((b) => !shown.has(b)) };
}
