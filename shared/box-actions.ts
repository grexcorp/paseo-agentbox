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

declare const builtHere: unique symbol;
/** Arguments only `boxActionArgv` makes; the type keeps any other code from passing its own. */
export type BoxActionArgv = (readonly [BoxAction, string] | readonly ["rm", string, "--data"]) & {
  readonly [builtHere]: true;
};

export type BoxActionPlan =
  | { ok: true; action: BoxAction; name: string; data: boolean; argv: BoxActionArgv }
  | { ok: false };

/**
 * The arguments for a request, or a refusal. Accepts only an object with `action`, `name` and, for
 * `rm` alone, `data` (no other key), a name of the box name pattern, and never `rm` of `none`.
 * The argv is always `[action, name]` or `["rm", name, "--data"]`, frozen. Pure; never throws.
 */
export function boxActionArgv(input: unknown): BoxActionPlan {
  const parsed = boxActionInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  const { action, name } = parsed.data;
  const data = parsed.data.data === true;
  if (data && action !== "rm") return { ok: false };
  if (action === "rm" && name === NO_BOX) return { ok: false };
  const argv = Object.freeze(data ? ["rm", name, "--data"] : [action, name]) as unknown as BoxActionArgv;
  return { ok: true, action, name, data, argv };
}
