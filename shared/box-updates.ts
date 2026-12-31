import { z } from "zod";
import { BOX_JOB_FAILURES } from "./box-actions";
import { BOX_NAME_PATTERN, isPreviewPort } from "./box-record";

/*
 * *Update* of a box and *Update All* (invariant B40), as the app asks for them and the boxes answer shows them. The
 * queue behind it: `server/box-updates.ts`.
 */

const nameSchema = z.string().regex(BOX_NAME_PATTERN);

/**
 * What the app may ask: update one box or all, update one that waits for what runs in it and end that (`force`, B47), or
 * end the waiting of one box or of all. No other key.
 */
export const boxUpdateInputSchema = z.discriminatedUnion("ask", [
  z.object({ ask: z.literal("update"), name: nameSchema }).strict(),
  z.object({ ask: z.literal("updateAll") }).strict(),
  z.object({ ask: z.literal("force"), name: nameSchema }).strict(),
  z.object({ ask: z.literal("stopWaiting"), name: nameSchema }).strict(),
  z.object({ ask: z.literal("stopWaitingAll") }).strict(),
]);
export type BoxUpdateInput = z.output<typeof boxUpdateInputSchema>;

/** Why a box can't be updated at all: the plugin has no record of it, or its project folder is gone. */
export const BOX_NOT_UPDATABLE = ["noRecord", "noProjectFolder"] as const;
export type BoxNotUpdatable = (typeof BOX_NOT_UPDATABLE)[number];

/** Why nothing was changed. */
export const BOX_UPDATE_REFUSALS = [
  ...BOX_NOT_UPDATABLE,
  /** *Update All*: the box list could not be read, so it is not known which boxes there are. */
  "noList",
  /** *Update All*: there is no box that can be updated. */
  "noBoxes",
  /** *Update All*: one is updating boxes, or waits for the settings, so none was begun. */
  "underWay",
  /** A forced update: the box waits for nothing that runs in it (any more), so there is nothing to end. */
  "notInUse",
  /** The queue's file could not be read or written: what waits would not outlive a restart. */
  "notSaved",
  /** The plugin's stop has begun. */
  "stopping",
] as const;

/** `ok` also when there was nothing to change: the box waits already, or an *Update All* builds its image now. */
export const boxUpdateAnswerSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.enum(BOX_UPDATE_REFUSALS) }),
]);
export type BoxUpdateAnswer = z.output<typeof boxUpdateAnswerSchema>;

/** A box's last update that failed: a fixed text as a job's, the port with `PREVIEW_PORT_TAKEN`, and when. */
export const boxUpdateFailureSchema = z.object({
  name: nameSchema,
  reason: z.enum(BOX_JOB_FAILURES),
  port: z.number().refine(isPreviewPort).optional(),
  at: z.string(),
});
export type BoxUpdateFailure = z.output<typeof boxUpdateFailureSchema>;

/** A box that can't be updated, and why: one *Update All* passed over, or one of the list. */
export const boxSkippedSchema = z.object({ name: nameSchema, why: z.enum(BOX_NOT_UPDATABLE) });

/**
 * Where *Update All* is: `build` its one image build, `swap` the boxes one after another (also while some only wait),
 * `done` no box waits any more, `failed` the build failed and no further box is touched.
 */
export const UPDATE_RUN_PHASES = ["done", "failed", "build", "swap"] as const;

const count = z.number().int().nonnegative();

/**
 * The updates in the boxes answer. A box being updated right now is a running job (`action` `update` in the answer's
 * `jobs`) and is not in `waiting`; one that found its box in use while the answer was put together is in both.
 */
export const boxUpdatesSchema = z.object({
  /** The *Update All* under way, else the last one; null before the first. */
  run: z
    .object({
      phase: z.enum(UPDATE_RUN_PHASES),
      /** Only for `failed`: why the build failed. */
      reason: z.enum(BOX_JOB_FAILURES).nullable(),
      startedAt: z.string(),
      /** Null while it is under way. */
      endedAt: z.string().nullable(),
      /** The boxes of the run: `updated + failed + left + waiting + updating`. A box deleted meanwhile is in none. */
      total: count,
      updated: count,
      failed: count,
      /** Boxes whose waiting the user ended, or that a failed build left as they were. */
      left: count,
      waiting: count,
      updating: count,
      /** Of those waiting, the ones something runs in. */
      inUse: z.array(nameSchema),
      skipped: z.array(boxSkippedSchema),
    })
    .nullable(),
  /**
   * The boxes that wait, by a click or in the run: for the run's image (`build`), until nothing runs in the box any more
   * (`use`: an agent, a terminal, a service or another program), for their turn (`turn`), until the
   * proxy's CA can be had, which the box has now and an update would take away (`ca`), or, while the queue is on hold,
   * until the plugin's settings were read and applied (`settings`), also a run that is not built yet.
   */
  waiting: z.array(z.object({ name: nameSchema, for: z.enum(["use", "turn", "build", "ca", "settings"]) })),
  /** The boxes of the list that can't be updated as they are now: the app offers them no update and says why. */
  cannot: z.array(boxSkippedSchema),
  /** Each box's failed update, until one succeeds. */
  failures: z.array(boxUpdateFailureSchema),
});
export type BoxUpdatesView = z.output<typeof boxUpdatesSchema>;

/** The hour of the weekly update on a Sunday, in the time zone of the host. */
export const WEEKLY_HOUR = 3;
/** How long after the plugin's start it begins at the earliest, also one whose time passed while the plugin was off. */
export const WEEKLY_AFTER_START_MS = 10 * 60_000;

/**
 * What became of the weekly update's last time (invariant B41): its run began (`started`), and its image build failed
 * (`buildFailed`, only in an answer and while that run is the last one); an *Update All* was still under way; as
 * *Update All* refuses (`noList`, `noBoxes`); or the user never agreed to an image build (`notAllowed`).
 */
export const weeklyLastSchema = z.object({
  at: z.iso.datetime(),
  result: z.enum(["started", "buildFailed", "underWay", "noList", "noBoxes", "notAllowed"]),
});
export type WeeklyLast = z.output<typeof weeklyLastSchema>;

/** The weekly update in the boxes answer: its last time, and its next one while the setting says *Weekly*. */
export const boxWeeklySchema = z.object({ last: weeklyLastSchema.nullable(), next: z.iso.datetime() });
export type BoxWeeklyView = z.output<typeof boxWeeklySchema>;
