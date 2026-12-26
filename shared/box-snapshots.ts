import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { BOX_NAME_PATTERN } from "./box-record";

/*
 * The Snapshots screen: what the app may ask about the snapshots of one box, and what it hears back (invariant B46). A
 * snapshot is a copy of the box's project folder, of the project's worktrees and of the box's chats as they were, kept
 * on the host in a Podman volume of the box's own. `server/snapshots.ts` takes them and brings them back.
 */

const GB = 1024 * 1024 * 1024;

/** How much the snapshots of one box may take together, as the owner chooses it, in GB. */
export const SNAPSHOT_LIMITS_GB = [1, 2, 5, 10] as const;
/** What stays free on the disk whatever the limit says. */
export const SNAPSHOT_FREE_MIN = 5 * GB;
/** The largest file a snapshot takes in. */
export const SNAPSHOT_FILE_MAX = 100 * 1024 * 1024;
/** The most entries, files and folders together, a snapshot takes in. */
export const SNAPSHOT_ENTRIES_MAX = 200_000;
/** How many of the user's own there may be. */
export const SNAPSHOTS_OWN_MAX = 10;
/** Of the automatic ones the latest stay, and the last one of each of the latest days. */
export const SNAPSHOTS_LATEST = 6;
export const SNAPSHOTS_DAYS = 7;
/** An automatic one is taken only when the newest is older than this. */
export const SNAPSHOT_YOUNG_MS = 60 * 60 * 1000;

const box = z.string().regex(BOX_NAME_PATTERN);
/** A snapshot's id: when it was taken, and some letters by chance. */
export const snapshotId = z.string().regex(/^[0-9]{8}T[0-9]{6}-[0-9a-f]{8}$/);
/** What can be brought back by itself: the project folder, one worktree, the chats. */
export const snapshotGroup = z.string().regex(/^(?:project|chats|worktree\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127})$/);
const count = z.number().int().nonnegative();

/** Why a snapshot was taken: the user asked for it, by itself, or right before one was brought back. */
export const SNAPSHOT_WHY = ["own", "auto", "restore"] as const;

export const snapshotSchema = z.object({
  id: snapshotId,
  /** When, in ms since 1970, by the host's clock. */
  at: z.number(),
  why: z.enum(SNAPSHOT_WHY),
  files: count,
  /** What its files are together, and what it alone added to what the snapshots take. */
  bytes: count,
  added: count,
  /** How many files it left out as too large, and how many things as it could not read them. */
  big: count,
  unread: count,
});
export type Snapshot = z.output<typeof snapshotSchema>;

/** What bringing a snapshot back would change in one group; `stays` is what it would not touch and is not as it was. */
export const snapshotChangesSchema = z.object({
  name: snapshotGroup,
  /** Files that are there and get their content or rights of then, files made since, and files that are gone. */
  back: count,
  gone: count,
  again: count,
  /** Folders made, removed or given their rights of then; none is counted of the chats. */
  folders: count,
  stays: count,
});
export type SnapshotChanges = z.output<typeof snapshotChangesSchema>;

/** Why nothing was done; `SNAPSHOT_REFUSALS_SAID` in client/snapshots-view.ts has the words. */
export const SNAPSHOT_REFUSALS = [
  /** There is no such box, or it has no container. */
  "noBox",
  /** The project folder is not one a box may take now. */
  "noFolder",
  /** Another run is at the box's snapshots. */
  "busy",
  /** Those under the box's name are of another project folder. */
  "other",
  /** As many of the user's own as there may be. */
  "own",
  /** Too little is free on the disk. */
  "disk",
  /** It does not fit in what the snapshots may take. */
  "full",
  /** Too many files and folders. */
  "many",
  "late",
  /** One of the folders can't be read. */
  "unread",
  /** The snapshot itself can't be read any more. */
  "broken",
  "failed",
] as const;
export type SnapshotRefusal = (typeof SNAPSHOT_REFUSALS)[number];
const refused = z.object({ ok: z.literal(false), why: z.enum(SNAPSHOT_REFUSALS) });

export const SNAPSHOT_JOBS = ["read", "take", "compare", "restore", "remove"] as const;
export type SnapshotJob = (typeof SNAPSHOT_JOBS)[number];

/** What a job came to, for the job's own words. */
const outcome = z.discriminatedUnion("ok", [
  refused,
  z.object({
    ok: z.literal(true),
    /** For `take`: the new one, or the one it would have been the same as. */
    taken: snapshotId.optional(),
    same: snapshotId.optional(),
    /** For `restore`: what was brought back, removed and made again, and what stayed as it is; of all its groups. */
    done: snapshotChangesSchema.omit({ name: true }).optional(),
  }),
]);
export type SnapshotOutcome = z.output<typeof outcome>;

/** The snapshots of one box, and what is being done with them. What was asked for goes on when the app is gone. */
export const snapshotsRpc = defineRpc({
  name: "agentbox.snapshots",
  input: z.object({ box }).strict(),
  output: z.discriminatedUnion("ok", [
    refused,
    z.object({
      ok: z.literal(true),
      /** Newest first; null until they were read once. */
      shots: z.array(snapshotSchema).nullable(),
      /** What they take on the disk together, in bytes, and what they may take; null while that can't be read. */
      used: count.nullable(),
      limit: count.nullable(),
      /** Whether they are taken by themselves too; null while that can't be read. */
      hourly: z.boolean().nullable(),
      doing: z.enum(SNAPSHOT_JOBS).nullable(),
      /** How the last job the user asked for ended, and when, in ms since 1970; null before the first. */
      last: z.object({ does: z.enum(SNAPSHOT_JOBS), at: z.number(), outcome }).nullable(),
      /** Why the last one that was due by itself is none, and when, in ms since 1970; null once there is a newer one. */
      missed: z.object({ why: z.enum(SNAPSHOT_REFUSALS), at: z.number() }).nullable(),
      /** What the last look at `id` found that bringing it back would change; null once something else was done. */
      compared: z.object({ id: snapshotId, groups: z.array(snapshotChangesSchema) }).nullable(),
    }),
  ]),
});
export type SnapshotsAnswer = z.output<typeof snapshotsRpc.output>;

/** Begins one job; how it goes comes with the answer of `snapshotsRpc`. */
export const snapshotsDoRpc = defineRpc({
  name: "agentbox.snapshots.do",
  input: z.discriminatedUnion("does", [
    z.object({ does: z.literal("read"), box }).strict(),
    z.object({ does: z.literal("take"), box }).strict(),
    z.object({ does: z.literal("compare"), box, id: snapshotId }).strict(),
    z
      .object({ does: z.literal("restore"), box, id: snapshotId, groups: z.array(snapshotGroup).min(1).max(1000) })
      .strict(),
    z.object({ does: z.literal("remove"), box, ids: z.array(snapshotId).min(1).max(100) }).strict(),
  ]),
  output: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true) }), refused]),
});
export type SnapshotsDo = z.output<typeof snapshotsDoRpc.input>;
export type SnapshotsDoAnswer = z.output<typeof snapshotsDoRpc.output>;
