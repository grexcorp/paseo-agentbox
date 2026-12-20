import { z } from "zod";
import { BOX_NAME_PATTERN, MEMORY_SIZES, PROFILE_NAME_PATTERN, type MemorySize } from "./boxes";

/*
 * The box actions: what the app may ask the box command to do with one box. One home for the
 * arguments: `boxActionArgv` is the only code that builds them, and its answer is the only argv the
 * daemon passes to an action (`server/box-actions.ts`). Nothing else from the request reaches the
 * program: no setting, no path, no further argument.
 */

/** The actions that take a box name alone (`rm` also whether the data goes too). */
const NAME_ONLY_ACTIONS = ["new", "renew", "stop", "start", "rm"] as const;
/** The box command's subcommands behind the app's buttons and choices. */
export const BOX_ACTIONS = [...NAME_ONLY_ACTIONS, "profile", "memory"] as const;
export type BoxAction = (typeof BOX_ACTIONS)[number];

/**
 * The name the box command keeps for "no box", the box shared by projects without their own. It
 * refuses to remove it, and the plugin never asks; nor does it ask to change its profile or memory.
 */
export const NO_BOX = "none";

/** What the box command gets for "back to Standard" in a profile or memory change; a request says null. */
export const STANDARD_ARG = "-";

const nameSchema = z.string().regex(BOX_NAME_PATTERN);

/**
 * A Paseo project id as a request may carry it (Paseo makes `prj_<hex>`; older ones may differ): 1 to 512 characters,
 * none a control character. It is only compared with Paseo's own list, never passed to a program.
 */
const projectIdSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((id) => [...id].every((char) => char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) !== 0x7f));

/**
 * What the app sends: an action and a box name; to remove a box, whether its data goes too
 * (`data`, only with `rm`); to change a box's profile, the profile (`profile`, only and always with
 * `profile`); to change its memory, the size (`memory`, only and always with `memory`). Null in
 * `profile` or `memory` means back to Standard. No other key.
 */
export const boxActionInputSchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.enum(["renew", "stop", "start"]), name: nameSchema, data: z.literal(false).optional() })
    .strict(),
  /**
   * `project`: the Paseo project the box is for, by its id; the built-in way needs it (else `noProject`), a box command
   * never gets it.
   */
  z
    .object({
      action: z.literal("new"),
      name: nameSchema,
      data: z.literal(false).optional(),
      project: projectIdSchema.optional(),
    })
    .strict(),
  /** `data`: also delete the box's files and chats. */
  z.object({ action: z.literal("rm"), name: nameSchema, data: z.boolean().optional() }).strict(),
  z
    .object({
      action: z.literal("profile"),
      name: nameSchema,
      profile: z.string().regex(PROFILE_NAME_PATTERN).nullable(),
    })
    .strict(),
  z.object({ action: z.literal("memory"), name: nameSchema, memory: z.enum(MEMORY_SIZES).nullable() }).strict(),
]);
export type BoxActionInput = z.output<typeof boxActionInputSchema>;
const INPUT_KEYS: ReadonlySet<string> = new Set(
  boxActionInputSchema.options.flatMap((option) => Object.keys(option.shape)),
);
/** The actions never asked for the shared box: removing it, or changing what other projects use. */
const NOT_FOR_NO_BOX: ReadonlySet<BoxAction> = new Set(["rm", "profile", "memory"]);

declare const builtHere: unique symbol;
/** Arguments only `boxActionArgv` makes; the type keeps any other code from passing its own. */
export type BoxActionArgv = (
  | readonly [(typeof NAME_ONLY_ACTIONS)[number], string]
  | readonly ["rm", string, "--data"]
  | readonly ["profile", string, string]
  | readonly ["memory", string, MemorySize | typeof STANDARD_ARG]
) & {
  readonly [builtHere]: true;
};

export type BoxActionPlan =
  | {
      ok: true;
      action: BoxAction;
      name: string;
      data: boolean;
      /** The Paseo project id a `new` names, else null; never part of the argv. */
      project: string | null;
      argv: BoxActionArgv;
    }
  | { ok: false };

/**
 * The arguments for a request, or a refusal. Accepts only a plain object of one of the shapes of
 * `boxActionInputSchema` (no other key), with a name of the box name pattern, a profile of the
 * profile name pattern and a memory size of the fixed list; never `rm`, `profile` or `memory` of
 * `none`. Only the object's own properties count, each read once: an object with another prototype
 * is refused, so nothing inherited (a `data` or `profile` on the prototype) is read. The argv is
 * always `[action, name]`, `["rm", name, "--data"]`, `["profile", name, profile or "-"]` or
 * `["memory", name, size or "-"]`, frozen. Pure; never throws.
 */
export function boxActionArgv(input: unknown): BoxActionPlan {
  if (typeof input !== "object" || input === null) return { ok: false };
  let fields: Record<string, unknown>;
  // A proxy can throw at any of these steps (revoked, or a trap that throws): that is a refusal.
  try {
    const proto: unknown = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) return { ok: false };
    const entries = Object.entries(input);
    // Checked here as well as by the schema, which passes over an own key named `__proto__`.
    if (entries.some(([key]) => !INPUT_KEYS.has(key))) return { ok: false };
    fields = Object.fromEntries(entries);
  } catch {
    return { ok: false };
  }
  const parsed = boxActionInputSchema.safeParse(fields);
  if (!parsed.success) return { ok: false };
  const request = parsed.data;
  const { action, name } = request;
  if (name === NO_BOX && NOT_FOR_NO_BOX.has(action)) return { ok: false };
  const data = request.action === "rm" && request.data === true;
  const args =
    request.action === "profile"
      ? ["profile", name, request.profile ?? STANDARD_ARG]
      : request.action === "memory"
        ? ["memory", name, request.memory ?? STANDARD_ARG]
        : data
          ? ["rm", name, "--data"]
          : [action, name];
  const argv = Object.freeze(args) as unknown as BoxActionArgv;
  const project = request.action === "new" ? (request.project ?? null) : null;
  return { ok: true, action, name, data, project, argv };
}

/** Why an action was not started; the call answers at once either way. */
export const BOX_ACTION_REFUSALS = [
  /** The daemon's environment names a box command that is not an absolute path. */
  "unavailable",
  /** The request is not one `boxActionArgv` accepts. */
  "invalid",
  /** The built-in way makes a box only for a Paseo project: a `new` without `project`. */
  "noProject",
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
/** Podman's image build ended with an exit code other than 0: of the image build, and of *Set Up Again*'s first step. */
export const BUILD_FAILED = "build failed";
/** Built-in way: the host's own Containerfile (`AGENT_VAULT_BOX_CONTAINERFILE`) cannot be used; nothing of it built. */
export const OWN_CONTAINERFILE_INVALID = "own Containerfile not usable";
/** Built-in way: Podman's build of the own image from the host's Containerfile ended with an exit code other than 0. */
export const OWN_BUILD_FAILED = "own build failed";
/** Built-in way: an agent rules file of the host (`AGENT_VAULT_BOX_CLAUDE_SETTINGS`, ..._CODEX_REQUIREMENTS) cannot be used. */
export const OWN_RULES_INVALID = "agent rules not usable";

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
  /** Built-in way: the project is gone, its last folder is not the box name, or its folder is not one a box takes. */
  "no project folder",
  /** Built-in way: *Set Up Again*'s image build failed; the box is left as it was. */
  BUILD_FAILED,
  OWN_CONTAINERFILE_INVALID,
  OWN_BUILD_FAILED,
  /** Built-in way: *Create Box* and *Set Up Again* start no box without the host's agent rules. */
  OWN_RULES_INVALID,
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
