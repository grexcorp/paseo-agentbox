import { z } from "zod";
import { BOX_NAME_PATTERN } from "./boxes";

/*
 * The box actions: what the app may ask the box command to do with one box. One home for the
 * arguments: `boxActionArgv` is the only code that builds them, and its answer is the only argv the
 * daemon passes to an action (`server/box-actions.ts`). Nothing else from the request reaches the
 * program: no setting, no path, no further argument.
 */

/** The box command's subcommands behind the app's buttons. */
export const BOX_ACTIONS = ["new", "renew", "stop", "start", "rm"] as const;
export type BoxAction = (typeof BOX_ACTIONS)[number];

/** The name the box command keeps for "no box"; it refuses to remove it, and the plugin never asks. */
export const NO_BOX = "none";

/** What the app sends: an action, a box name and, only to remove a box, whether its data goes too. */
export const boxActionInputSchema = z
  .object({
    action: z.enum(BOX_ACTIONS),
    name: z.string().regex(BOX_NAME_PATTERN),
    /** Only with `rm`: also delete the box's files and chats. */
    data: z.boolean().optional(),
  })
  .strict();
export type BoxActionInput = z.output<typeof boxActionInputSchema>;
const INPUT_KEYS: ReadonlySet<string> = new Set(Object.keys(boxActionInputSchema.shape));

declare const builtHere: unique symbol;
/** Arguments only `boxActionArgv` makes; the type keeps any other code from passing its own. */
export type BoxActionArgv = (readonly [BoxAction, string] | readonly ["rm", string, "--data"]) & {
  readonly [builtHere]: true;
};

export type BoxActionPlan =
  | { ok: true; action: BoxAction; name: string; data: boolean; argv: BoxActionArgv }
  | { ok: false };

/**
 * The arguments for a request, or a refusal. Accepts only a plain object with `action`, `name` and,
 * for `rm` alone, `data` (no other key), a name of the box name pattern, and never `rm` of `none`.
 * Only the object's own properties count, each read once: an object with another prototype is
 * refused, so nothing inherited (a `data` on the prototype) is read. The argv is always
 * `[action, name]` or `["rm", name, "--data"]`, frozen. Pure; never throws.
 */
export function boxActionArgv(input: unknown): BoxActionPlan {
  if (typeof input !== "object" || input === null) return { ok: false };
  const proto: unknown = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return { ok: false };
  let fields: Record<string, unknown>;
  try {
    const entries = Object.entries(input);
    // Checked here as well as by the schema, which passes over an own key named `__proto__`.
    if (entries.some(([key]) => !INPUT_KEYS.has(key))) return { ok: false };
    fields = Object.fromEntries(entries);
  } catch {
    return { ok: false };
  }
  const parsed = boxActionInputSchema.safeParse(fields);
  if (!parsed.success) return { ok: false };
  const { action, name } = parsed.data;
  const data = parsed.data.data === true;
  if (data && action !== "rm") return { ok: false };
  if (action === "rm" && name === NO_BOX) return { ok: false };
  const argv = Object.freeze(data ? ["rm", name, "--data"] : [action, name]) as unknown as BoxActionArgv;
  return { ok: true, action, name, data, argv };
}

/** Why an action was not started; the call answers at once either way. */
export const BOX_ACTION_REFUSALS = [
  /** The daemon's environment names no box command (not set, or not an absolute path). */
  "unavailable",
  /** The request is not one `boxActionArgv` accepts. */
  "invalid",
  /** The box has a job under way. */
  "busy",
  /** As many jobs as may run at once are under way, for other boxes. */
  "full",
  /**
   * The plugin's stop has begun. Defensive: through the RPC it is not seen, since the stop rejects
   * every call before its handler runs (`PluginStop.host`).
   */
  "stopping",
] as const;

/** The answer to an action request: the job started, or why not. */
export const boxActionAnswerSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.enum(BOX_ACTION_REFUSALS) }),
]);
export type BoxActionAnswer = z.output<typeof boxActionAnswerSchema>;

/**
 * Where a job is: under way, done (exit 0), refused because a chat or terminal runs in the box
 * (exit 1 with "is in use"), refused otherwise (exit 1), or failed (see `BOX_JOB_FAILURES`).
 */
export const BOX_JOB_STATES = ["running", "done", "inUse", "refused", "failed"] as const;

/** Exit 2: the box command did not take the arguments, a bug of the plugin or the command. */
export const BAD_ARGUMENTS = "bad arguments";
/** A run the plugin's stop ended, or that was asked for after it began; also the runner's reason. */
export const STOPPED_WITH_PLUGIN = "stopped with the plugin";

/** Why a job failed: a fixed text, never anything the program printed. */
export const BOX_JOB_FAILURES = [
  BAD_ARGUMENTS,
  /** An exit code other than 0, 1 or 2. */
  "unexpected exit code",
  "timed out",
  "ended by a signal",
  "could not start",
  "too much output",
  STOPPED_WITH_PLUGIN,
] as const;

/** One action and how it went, as the boxes answer lists it. Holds nothing the program printed. */
export const boxJobSchema = z.object({
  action: z.enum(BOX_ACTIONS),
  name: z.string().regex(BOX_NAME_PATTERN),
  data: z.boolean(),
  state: z.enum(BOX_JOB_STATES),
  /** Only for `failed`. */
  reason: z.enum(BOX_JOB_FAILURES).nullable(),
  startedAt: z.string(),
  /** Null while it runs. */
  endedAt: z.string().nullable(),
});
export type BoxJob = z.output<typeof boxJobSchema>;
