import { z } from "zod";
import { BOX_NAME_PATTERN, isPreviewPort, PREVIEW_PORTS, PREVIEWS_MAX } from "./box-record";
import { withoutTrailing } from "./outside-text";
import type { PreviewBase } from "./preview-base";

/*
 * The box overview: the list of built-in boxes the daemon reads from Podman (`server/box-source.ts`,
 * `server/podman-boxes.ts`), and how projects find their box in it. One home for the format:
 * the daemon checks the list with it, the app shows it and checks a preview again before opening it.
 */

/** A box name, as the box list names it and as the last segment of a project's folder. */
export { BOX_NAME_PATTERN };
/** The most boxes kept from one list; further entries count as skipped. */
export const MAX_BOXES = 1000;
/** The longest preview address kept, before and after URL parsing. */
export const MAX_PREVIEW_LENGTH = 2048;

/**
 * The preview ports of new built-in boxes, one per box, published only on 127.0.0.1 (`docs/setup.md`, "Built-in boxes").
 * The daemon hands a box one of them, its further ones follow from it (`previewPorts`), and `safePreview` opens http
 * only on a box's (`isPreviewPort`, also those of the boxes an earlier version made).
 */
export { PREVIEW_PORTS };

/**
 * The preview address of a built-in box's preview port at `base` (`shared/preview-base.ts`), `<base>:<port>/` as URL
 * parsing writes it; null for any other number. `PREVIEW_URL` in the box is the same without the last `/`.
 */
export function previewAddress(base: PreviewBase, port: number): string | null {
  if (!isPreviewPort(port)) return null;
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
  /** The box's further previews, each as `preview`; only for a box that has some. */
  morePreviews: z
    .array(z.string().max(MAX_PREVIEW_LENGTH))
    .min(1)
    .max(PREVIEWS_MAX - 1)
    .optional(),
  /** Set by the daemon, never read from Podman: the box runs, but the last start found it without a network (B154). */
  noNetwork: z.literal(true).optional(),
});
export type Box = z.output<typeof boxSchema>;

/** `boxSchema` with its previews held to `safePreview` at `base`: an unsafe preview skips the entry. */
export function boxSchemaFor(base: PreviewBase) {
  const safe = z.string().transform((value, ctx) => {
    const address = safePreview(value, base);
    if (address !== null) return address;
    ctx.addIssue({ code: "custom", message: "not a safe preview address" });
    return z.NEVER;
  });
  return boxSchema.extend({
    preview: safe.nullable(),
    morePreviews: z
      .array(safe)
      .min(1)
      .max(PREVIEWS_MAX - 1)
      .optional(),
  });
}

/** A box's preview addresses as the list gives them, its first one first; none for a box without a preview. */
export function previewsOf({ preview, morePreviews = [] }: Pick<Box, "preview" | "morePreviews">): string[] {
  return preview === null ? [] : [preview, ...morePreviews];
}

/** Whether every box's preview is one `safePreview` keeps as it is at `base`. */
export function previewsSafe(boxes: readonly Box[], base: PreviewBase): boolean {
  return boxes.every(({ preview, morePreviews = [] }) =>
    [...(preview === null ? [] : [preview]), ...morePreviews].every(
      (address) => safePreview(address, base) === address,
    ),
  );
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
