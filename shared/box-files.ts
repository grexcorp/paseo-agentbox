import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { BOX_NAME_PATTERN } from "./box-record";
import { oneLine } from "./one-line";

/*
 * The Files screen: what the app may ask about the files in one box, and what it hears back (invariant B43). One home
 * of the request's form: `server/box-files.ts` reads a request only with these schemas, so what reaches the program in
 * the box (`server/box-files.mjs`) is a box, one of three places and names, never a path of the app's.
 */

/** The places of a box's files: its project's folder, the project's worktrees and its home. */
export const FILE_PLACES = ["project", "worktrees", "home"] as const;
export type FilePlace = (typeof FILE_PLACES)[number];

/** The largest file that is uploaded or downloaded, in MB: what can be chosen in the boxes' settings, and unless it was. */
export const FILE_LIMITS_MB = Object.freeze([100, 250, 500, 1024, 2048, 5120] as const);
export const fileLimitSchema = z.literal(FILE_LIMITS_MB);
export type FileLimitMb = z.output<typeof fileLimitSchema>;
export const DEFAULT_FILE_LIMIT_MB: FileLimitMb = 100;
export const mbBytes = (mb: number): number => mb * 1024 * 1024;
/** No larger file is asked for or sent, whatever is chosen. */
export const FILE_MAX_BYTES = mbBytes(Math.max(...FILE_LIMITS_MB));
/**
 * How much of a file one call carries: each part is a message of its own, so a slow connection stays alive between two
 * (Paseo drops one that is silent for 45 s), and a run of its own, so none holds the box for longer.
 */
export const FILE_PART_BYTES = 1024 * 1024;
/** The most entries of a folder that are listed. */
export const FILES_LISTED_MAX = 1000;
/** The most folders and files one call puts into a box or looks up there. */
export const TREE_MAX = 500;
/** The longest name Linux takes, in bytes. */
const NAME_MAX_BYTES = 255;
/** How deep below its place a folder may lie, and how long the names on the way may be together. */
const PATH_MAX = 64;
const PATH_MAX_CHARS = 3000;

/** How many bytes `text` takes as UTF-8; the app's engine need not have `TextEncoder`. */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Half a character, which no file name can hold. */
const LONE_SURROGATE = /\p{Cs}/u;

/** Whether `name` can be the name of one entry of a folder: never a path, `.` or `..`. */
export function isEntryName(name: string): boolean {
  return (
    name !== "" &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\0") &&
    !LONE_SURROGATE.test(name) &&
    utf8Bytes(name) <= NAME_MAX_BYTES
  );
}

/** Whether the app may give an entry `name`: one that shows as it is, on one line. */
export const isNewName = (name: string): boolean => isEntryName(name) && oneLine(name) === name;

const entryName = z.string().max(NAME_MAX_BYTES).refine(isEntryName);
const newName = z.string().max(NAME_MAX_BYTES).refine(isNewName);
const namesFit = (path: readonly string[]) => path.reduce((sum, name) => sum + name.length, 0) <= PATH_MAX_CHARS;
/** The names from the place to a folder in it; none for the place itself. */
const folderPath = z.array(entryName).max(PATH_MAX).refine(namesFit);
/** The names from the place to an entry; the place itself is no entry, so nothing is done to it. */
const entryPath = folderPath.refine((path) => path.length > 0);
/** The names from the open folder to something that is to be in it or in a folder of it. */
const belowPath = entryPath.refine((path) => path.every(isNewName));

/** Whether something can get the names `below` in the folder `path`; a request with one that can't is none. */
export const canBeBelow = (path: readonly string[], below: readonly string[]): boolean =>
  belowPath.safeParse(below).success && folderPath.safeParse([...path, ...below]).success;

const box = z.string().regex(BOX_NAME_PATTERN);
const place = z.enum(FILE_PLACES);
/** What an upload's parts have in common, so they come together again; made by the app, by chance. */
const uploadId = z.string().regex(/^[0-9a-f]{16}$/);
const bytes = z.number().int().min(0).max(FILE_MAX_BYTES);

/** Why nothing was done, or not all of it; `REFUSAL_TEXTS` in client/box-files-view.ts has the words. */
export const FILE_REFUSALS = [
  /** There is no such box, or the place is none of its. */
  "noBox",
  "notRunning",
  /** The file or folder is not there any more. */
  "gone",
  /** A link, or another kind of thing than the call is for. */
  "otherKind",
  /** The box's user may not do that there. */
  "denied",
  "exists",
  /** The file changed while it was read, or something else has its place now. */
  "changed",
  /** Larger than the boxes' settings allow (`FILE_LIMITS_MB`). */
  "tooBig",
  /** No room left where the box's files lie. */
  "full",
  /** Claude's or Codex's own files in the home (`KEPT` in server/box-files.mjs). */
  "kept",
  "badName",
  /** What is to be moved lies on another disk than the folder it goes to. */
  "otherDisk",
  /** A folder can't go into itself. */
  "intoItself",
  /** Something in a folder can't be deleted, so the folder is still there; the rest of it may be gone. */
  "partly",
  /** Too much to pack within a call's time; nothing of it is left. */
  "tooMuch",
  /** It took longer than a call may; some of it may be done. */
  "late",
  "failed",
] as const;
export type FileRefusal = (typeof FILE_REFUSALS)[number];
const refused = z.object({ ok: z.literal(false), why: z.enum(FILE_REFUSALS) });

/** What an entry is; a link is shown and never followed. */
export const FILE_KINDS = ["folder", "file", "link", "other"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

const fileEntrySchema = z.object({
  name: entryName,
  kind: z.enum(FILE_KINDS),
  size: z.number().min(0),
  /** When it was last changed, in ms. */
  at: z.number(),
});
export type FileEntry = z.output<typeof fileEntrySchema>;

/** What a folder holds, as the program in the box answers it. */
export const fileListSchema = z.object({
  ok: z.literal(true),
  entries: z.array(fileEntrySchema).max(FILES_LISTED_MAX),
  /** How many more there are than are listed. */
  more: z.number().int().min(0),
  /** How many have a name that is no text, so nothing can be done with them here. */
  unnamable: z.number().int().min(0),
  /** How many of Claude's and Codex's own files are left out, at the home's top. */
  kept: z.number().int().min(0),
});
export const filePartSchema = z.object({
  ok: z.literal(true),
  size: bytes,
  /** Which file, as it is now: the next part is read only from the same. */
  stamp: z.string().max(200),
  /** The part, as base64. */
  data: z.base64().max(2 * FILE_PART_BYTES),
});
export const fileDoneSchema = z.object({ ok: z.literal(true) });
/** What tells the file an upload's parts go into from every other, once it is in its place too. */
const uploadMark = z.string().max(100);
/** `mark`: none after the last part (nor from a daemon from before it). */
export const fileWrittenSchema = fileDoneSchema.extend({ mark: uploadMark.optional() });
/**
 * Of a call sent again, as its answer did not come: what it asks for may be done, in part or whole. `since`: how long ago
 * it was first sent, in milliseconds, so the box knows by its own clock what was changed after that.
 */
const again = z
  .object({ mark: uploadMark.nullable(), since: z.number().int().min(0) })
  .strict()
  .optional();
/** The most names of an archive's lacks an answer holds for each reason, the rest counted; and how much of the end of each. */
export const PACK_NAMED_MAX = 5;
export const PACK_NAME_CHARS = 300;
/** Why an archive that was made is not whole, as the box's `tar` says it. */
const NOT_WHOLE = [
  /** A socket, which `tar` leaves out. */
  "socket",
  /** Gone before `tar` came to it, so not in it. */
  "gone",
  /** Changed while `tar` read it: in it as it was read, a shorter file filled up with zeros. */
  "changed",
] as const;
const notWholeSchema = z.object({
  why: z.enum(NOT_WHOLE),
  /** Each with its folders, from the one packed on; a long one with "…" in place of its beginning. */
  names: z.array(z.string().max(2 * PACK_NAME_CHARS + 1)).max(PACK_NAMED_MAX),
  /** How many more there are than are named. */
  more: z.number().int().min(0),
});
export type NotWhole = z.output<typeof notWholeSchema>;
/** What was changed is done; `notWhole` only of an archive that lacks something (a daemon from before it says nothing). */
export const fileChangedSchema = fileDoneSchema.extend({
  notWhole: z.array(notWholeSchema).max(NOT_WHOLE.length).optional(),
});
/** How far a request for many entries came: a call has only so much time, and the app asks again for the rest. */
export const fileEachSchema = z.object({
  ok: z.literal(true),
  /** How many it came to, from the first on. */
  did: z.number().int().min(1).max(FILES_LISTED_MAX),
  /** Which of those were not done, and why; they are as they were, but a folder that is `partly` gone. */
  stayed: z.array(z.object({ name: entryName, why: z.enum(FILE_REFUSALS) })).max(FILES_LISTED_MAX),
});
/** `fileEachSchema` where what is dealt with lies in several folders: each by its place in the request. */
export const fileTreeSchema = fileEachSchema.extend({
  did: z.number().int().min(1).max(TREE_MAX),
  stayed: z
    .array(
      z.object({
        nth: z
          .number()
          .int()
          .min(0)
          .max(TREE_MAX - 1),
        why: z.enum(FILE_REFUSALS),
      }),
    )
    .max(TREE_MAX),
});
/** What is there of the paths that were asked for, as far as it came. */
export const fileThereSchema = fileTreeSchema.extend({
  found: z
    .array(
      z.object({
        nth: z
          .number()
          .int()
          .min(0)
          .max(TREE_MAX - 1),
        kind: z.enum(FILE_KINDS),
      }),
    )
    .max(TREE_MAX),
});
export const fileRefusedSchema = refused;

/** The places of a box, each with its folder as the box names it. */
export const filePlacesRpc = defineRpc({
  name: "agentbox.files.places",
  input: z.object({ box }).strict(),
  output: z.union([
    z.object({ ok: z.literal(true), places: z.array(z.object({ place, folder: z.string() })) }),
    refused,
  ]),
});

export const fileListRpc = defineRpc({
  name: "agentbox.files.list",
  input: z.object({ box, place, path: folderPath }).strict(),
  output: z.union([fileListSchema, refused]),
});

export const fileReadRpc = defineRpc({
  name: "agentbox.files.read",
  /** `stamp`: the first part's, for every further one. */
  input: z
    .object({ box, place, path: entryPath, offset: bytes, stamp: z.string().max(200).nullable() })
    .strict()
    .refine(({ offset, stamp }) => (offset === 0) === (stamp === null)),
  output: z.union([filePartSchema, refused]),
});

export const fileWriteRpc = defineRpc({
  name: "agentbox.files.write",
  input: z
    .object({
      box,
      place,
      path: entryPath.refine((path) => isNewName(path.at(-1)!)),
      id: uploadId,
      offset: bytes,
      /** The whole file's; it is put in its place once all of it is there. */
      size: bytes,
      /** Whether it takes the place of a file of its name; without it that file stays and the upload is refused. */
      replace: z.boolean(),
      /** With the mark the part before was answered with. */
      again,
      data: z.base64().max(2 * FILE_PART_BYTES),
    })
    .strict(),
  output: z.union([fileWrittenSchema, refused]),
});

/** Which of `paths`, each from the folder `path` on, are there; none behind a link is. */
export const fileThereRpc = defineRpc({
  name: "agentbox.files.there",
  input: z.object({ box, place, path: folderPath, paths: z.array(belowPath).min(1).max(TREE_MAX) }).strict(),
  output: z.union([fileThereSchema, refused]),
});

/**
 * Puts folders and whole small files into the folder `path` and folders of it, in turn: a folder comes before what is in
 * it, and one that is there already is as good as made.
 */
export const filePutRpc = defineRpc({
  name: "agentbox.files.put",
  input: z
    .object({
      box,
      place,
      path: folderPath,
      things: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("folder"), path: belowPath }).strict(),
            /** `size`: its share of `data`; `replace` as for a write. */
            z
              .object({
                kind: z.literal("file"),
                path: belowPath,
                size: z.number().int().min(0).max(FILE_PART_BYTES),
                replace: z.boolean(),
              })
              .strict(),
          ]),
        )
        .min(1)
        .max(TREE_MAX),
      /** The batch's, the same when it is sent again; none from an app from before it. */
      id: uploadId.optional(),
      again,
      /** The files' bytes, one after the other, together at most one part. */
      data: z.base64().max(2 * FILE_PART_BYTES),
    })
    .strict(),
  output: z.union([fileTreeSchema, refused]),
});

/** The entries of one folder something is done to, as the app showed them. */
const entries = z
  .array(z.object({ name: entryName, kind: z.enum(FILE_KINDS) }).strict())
  .min(1)
  .max(FILES_LISTED_MAX);

/** Deletes or moves entries of the folder `path`. */
export const fileEntriesRpc = defineRpc({
  name: "agentbox.files.entries",
  input: z.discriminatedUnion("does", [
    /** An entry goes only while it is of the kind the app asked about. */
    z.object({ does: z.literal("remove"), box, place, path: folderPath, entries }).strict(),
    /** `into`: the folder they go to, of the same place. */
    z.object({ does: z.literal("move"), box, place, path: folderPath, entries, into: folderPath }).strict(),
  ]),
  output: z.union([fileEachSchema, refused]),
});

/**
 * What else is done: `path` names the entry, for `makeFolder` the one to be, for `drop` the upload given up, for `pack`
 * the folder whose `entries` go into one archive `as` in it.
 */
export const fileChangeRpc = defineRpc({
  name: "agentbox.files.change",
  input: z.discriminatedUnion("does", [
    z
      .object({ does: z.literal("makeFolder"), box, place, path: entryPath.refine((p) => isNewName(p.at(-1)!)) })
      .strict(),
    z.object({ does: z.literal("rename"), box, place, path: entryPath, to: newName }).strict(),
    z.object({ does: z.literal("pack"), box, place, path: folderPath, entries, as: newName }).strict(),
    z.object({ does: z.literal("drop"), box, place, path: entryPath, id: uploadId }).strict(),
  ]),
  output: z.union([fileChangedSchema, refused]),
});
