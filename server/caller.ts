// Who made a call of Paseo's, as Paseo says it: the one reader of the `account` and `origin` it hands every handler
// (`PluginStop.host` in server/stop.ts gives them on). Paseo 0.22.4 hands neither, and a later one stands `{}` and the
// account `system` in where it knows no caller (`toDaemonCaller` in `packages/server/src/server/authorization`, read in
// 0.22.5-nightly.20261227.1). Each of these, and any form this file does not know, is "unknown": never "from the app".
import { z } from "zod";

const accountSchema = z.object({
  id: z.string().min(1),
  /** Whether it is a program's account, not a person's. */
  service: z.boolean(),
  /** What the account may do on the daemon, in Paseo's words (`daemon.manage`). */
  permissions: z.array(z.string()),
});

const originSchema = z.object({
  sessionId: z.string().min(1).optional(),
  /**
   * The agent Paseo puts the call down to. An origin without one does not show that no agent made the call: Paseo names
   * none for a call over a connection an agent opened itself.
   */
  agentId: z.string().min(1).optional(),
  scheduleId: z.string().min(1).optional(),
  transport: z.string().min(1).optional(),
});

/** Who made a call; a part Paseo did not name, or named in a form not known here, is "unknown". */
export interface Caller {
  readonly account: Readonly<z.output<typeof accountSchema>> | "unknown";
  readonly origin: Readonly<z.output<typeof originSchema>> | "unknown";
}

/** The account Paseo stands in for a caller it does not know. */
const NOBODY = "system";

/** The caller a handler's `context` names. The SDK's types of 0.22.4 have neither field, so both are read as given. */
export function callerOf(context: object): Caller {
  const given = context as { account?: unknown; origin?: unknown };
  const account = accountSchema.safeParse(given.account);
  const origin = originSchema.safeParse(given.origin);
  return {
    account: account.success && account.data.id !== NOBODY ? account.data : "unknown",
    origin: origin.success && Object.keys(origin.data).length > 0 ? origin.data : "unknown",
  };
}
