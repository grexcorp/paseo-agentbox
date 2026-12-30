import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

/*
 * Whether the agents of a project's box are signed in (B294): what the daemon says of it, and how a user signs in.
 */

/**
 * `there` and `missing` say whether the file with the login stands in the box; `unknown` that this can't be told, which
 * never counts as signed in; `off` that Paseo starts no agent of this kind on the host.
 */
export const LOGINS = ["there", "missing", "unknown", "off"] as const;
export type Login = (typeof LOGINS)[number];

export const signInSchema = z.object({
  /** Tells this box's home from one made later; null when that can't be told. */
  home: z.string().max(80).nullable(),
  claude: z.enum(LOGINS),
  codex: z.enum(LOGINS),
});
export type SignIn = z.output<typeof signInSchema>;

/** What each project's box says of its logins; null without a box of this project. */
export const signInRpc = defineRpc({
  name: "agentbox.logins",
  input: z.object({ projectId: z.string().min(1) }),
  output: signInSchema.nullable(),
});

/** What signs in, in a terminal of the project: Claude Code asks once it runs, by `/login`. */
export const SIGN_IN_COMMANDS = { claude: "claude", claudeThen: "/login", codex: "codex login --device-auth" } as const;
