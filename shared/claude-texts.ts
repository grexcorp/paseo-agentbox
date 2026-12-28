import { CHECK_EVERY_MS, MINUTE, SWITCH_COOLDOWN_MS, type CheckError } from "./claude-model";

/** How often the plugin checks each account, in words: "10 minutes". */
export const CHECK_EVERY = `${CHECK_EVERY_MS / MINUTE} minutes`;

/**
 * The texts the owner reads about Claude accounts, on the settings page, in Paseo's usage cards
 * and in notifications: everyday words and the next step. One place for all of them, so the page,
 * the cards and the notifications say the same. Status codes only where `detail` asks for them.
 * The words to use and to avoid are in docs/claude-accounts.md ("Words").
 */

/**
 * How long until something, such as "in 2 h 5 min". Texts made on the daemon say how long, never
 * at what time: the daemon's time zone is not the reader's. Clock times are written in the app
 * (`client/clock.ts`).
 */
export function inTime(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / MINUTE));
  if (minutes < 1) return "in less than a minute";
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const rest = minutes % 60;
  if (days > 0) return `in ${days} ${days === 1 ? "day" : "days"}${hours ? ` ${hours} h` : ""}`;
  return `in ${hours ? `${hours} h ` : ""}${rest ? `${rest} min` : ""}`.trimEnd();
}

/**
 * How the owner has an account checked at once while the timed checks are off. Paseo's usage list is no sure way to it:
 * a check of the last `CHECK_EVERY_MS`, also a failed one, answers it.
 */
const WHEN_ASKED = "when you press Check Again under Settings, Claude accounts";
/** When else an account is checked then: as an agent opens, once one stopped, and while one waits for an account. */
export const FOR_AN_AGENT = "as agents open or reach a limit";

/** Why an account shows no numbers, and what to do about it; `timed`: whether the timed checks are on. */
export function checkErrorText(error: CheckError, status: number | null, timed: boolean): string {
  const next = `The plugin checks again ${timed ? `in ${CHECK_EVERY}` : WHEN_ASKED}.`;
  switch (error) {
    case "unreachable":
    case "timeout":
      return "Can't reach the Claude gateway. Check its address under Gateway, and whether the gateway runs.";
    case "unknown-account":
      return "The gateway doesn't know this account. The name has to match the gateway's list of accounts.";
    case "route-broken":
      return "The way to this account is interrupted: its Agent Vault session is no longer valid, or the Agent Vault proxy behind the gateway is off.";
    case "session-invalid":
      return "This account's Agent Vault session is no longer valid. Create a new session for the gateway.";
    case "service-missing":
      return "The Claude service is missing from this account's access bundle in Infisical.";
    case "token-rejected":
      return "Claude no longer accepts this account's token. Run claude setup-token and store the new token in Agent Vault.";
    case "limited":
      return "This account is at its limit.";
    case "anthropic":
      return `Claude answered with an error${status ? ` (${status})` : ""}. ${next}`;
    case "gateway":
      return `The gateway answered with an error${status ? ` (${status})` : ""}. ${next}`;
  }
}

/** A short state for a notification's title or a pill's line. */
export function checkErrorShort(error: CheckError): string {
  switch (error) {
    case "unreachable":
    case "timeout":
      return "gateway not reachable";
    case "unknown-account":
      return "unknown to the gateway";
    case "route-broken":
      return "way to the account interrupted";
    case "session-invalid":
      return "session no longer valid";
    case "service-missing":
      return "Claude service missing";
    case "token-rejected":
      return "token no longer works";
    case "limited":
      return "at its limit";
    case "anthropic":
      return "Claude answered with an error";
    case "gateway":
      return "gateway answered with an error";
  }
}

/** A limit reached, without when it ends: the usage card shows the reset beside it, in the reader's time. */
export const LIMIT_REACHED = "Limit reached";

/**
 * A limit reached, with when it is free again (`free`: "at 14:00" in the app, "in 3 days" on the
 * daemon), and the failed check after it, if any: the limit holds, and the failure is still told.
 */
export function limitNotice(
  free: string,
  failed: { error: CheckError; status: number | null } | null,
  timed: boolean,
): string {
  return `${LIMIT_REACHED}, free again ${free}.${failed ? ` ${checkErrorText(failed.error, failed.status, timed)}` : ""}`;
}

/** Adding an account: the field on the Claude accounts tab, and the jump to it from a list with none. */
export const ADD_ACCOUNT = "Add an account";

/** An account without a check that still counts; `timed`: whether the timed checks are on. */
export const notChecked = (timed: boolean): string =>
  `Not checked yet. ${timed ? `The plugin checks every account every ${CHECK_EVERY}` : `The plugin checks it ${WHEN_ASKED}`}.`;

export const NO_GATEWAY =
  "Set the gateway address under Settings, Claude accounts, Gateway, so the plugin can check this account.";

/**
 * The token's end in words; `write` writes its day: the app passes the reader's language (`utcDay` of clock.ts), the
 * daemon its fixed day (`day` in server/claude-usage.ts), so no shared text writes a date itself (L15).
 */
export function tokenText(expiresAt: number, daysLeft: number, now: number, write: (at: number) => string): string {
  if (expiresAt <= now) return `ended on ${write(expiresAt)}: run claude setup-token`;
  return `valid until ${write(expiresAt)} (${daysLeft === 1 ? "1 day" : `${daysLeft} days`})`;
}

/** The message an agent gets after it was moved to another account, so it goes on where it stopped. */
export const CONTINUE_PROMPT = "Continue.";

/**
 * A window's name from its key in the headers: `5h` the 5-hour limit, `7d` the weekly one, and a
 * further window by its length with what it counts for, such as "Weekly limit (oi)" for `7d_oi`.
 */
export function windowLabel(key: string): { label: string; short: string } {
  const [, size, unit, scope] = /^([0-9]+)([hd])(?:_(.+))?$/.exec(key) ?? [];
  const weekly = unit === "d" && size === "7";
  const label = weekly ? "Weekly limit" : `${size}-${unit === "h" ? "hour" : "day"} limit`;
  const short = weekly ? "wk" : `${size}${unit}`;
  return scope ? { label: `${label} (${scope})`, short: `${short} ${scope}` } : { label, short };
}

/** When an agent is moved back to an account at the earliest (`SWITCH_COOLDOWN_MS`), for the tab's text on moving agents. */
export const NOT_MOVED_BACK = `An agent moved off an account isn't moved back to it for ${SWITCH_COOLDOWN_MS / MINUTE} minutes.`;

/** What an agent left waiting at the limit does, for the notification and the tab alike. */
export const GOES_ON_BY_ITSELF = "goes on by itself once an account has room.";

/** What brings an agent to an account with room, with automatic switching off (`notifications.hint`). */
const HINT_WAYS = {
  choose: "choose it under Settings, Claude accounts",
  /** Its project was moved off that account and stays where it is until someone puts it back. */
  back: "go back to it under Settings, Claude accounts",
  /** Its next open gives it its project's account: it alone was moved off that, or its project moved without it. */
  reopen: "close this agent and open it again",
  /** A move from before there were orders outlives another choice, until the agent closes. */
  "choose and reopen": "choose it under Settings, Claude accounts, then close this agent and open it again",
} as const;
export type HintWay = keyof typeof HINT_WAYS;

/** Why an agent left `from`: its limit, or the check that failed (`Move.failed`). */
const whyLeft = (from: string, failed?: CheckError) =>
  failed ? `The last check of ${from} failed (${checkErrorShort(failed)})` : `${from} is at its limit`;

/** Notifications, made on the daemon: they say how long, not at what time (see `inTime`). */
export const notifications = {
  /** `stays`: its project was moved with it, and stays there. */
  switched: (from: string, to: string, until: number, now: number, stays: boolean) => ({
    title: `Agent moved to Claude account ${to}`,
    body: `${from} is at its limit, free again ${inTime(until - now)}. The agent goes on with ${to}${stays ? ", and its project stays on it" : ""}.`,
  }),
  moveFailed: (from: string, to: string, failed?: CheckError) => ({
    title: `Agent couldn't go on with Claude account ${to}`,
    body: `${whyLeft(from, failed)}, so the agent was moved to ${to}, but it couldn't be opened again and told to go on: open it and send a message.`,
  }),
  allFull: (from: string, firstFree: { name: string; at: number } | null, now: number) => ({
    title: "All Claude accounts are at their limit",
    body: firstFree
      ? `${from} is at its limit. ${firstFree.name} is free first, ${inTime(firstFree.at - now)}. The agent ${GOES_ON_BY_ITSELF}`
      : `${from} is at its limit, and it isn't known yet which account has room first. The agent ${GOES_ON_BY_ITSELF}`,
  }),
  /** `other`: an account with room, and what brings the agent there (`HintWay`). */
  hint: (from: string, until: number, other: { name: string; way: HintWay } | null, now: number) => ({
    title: `Claude account ${from} is at its limit`,
    body: `Free again ${inTime(until - now)}. ${other ? `${other.name} has room: ${HINT_WAYS[other.way]}.` : "No other account has room right now."}`,
  }),
  resumed: (account: string) => ({
    title: `Agent goes on with Claude account ${account}`,
    body: `${account} has room again, so the agent was opened again and told to go on.`,
  }),
  /** It waited, and goes on with `to`, as the account it would have got, `from`, is refused. */
  resumedElsewhere: (from: string, to: string, failed: CheckError) => ({
    title: `Agent goes on with Claude account ${to}`,
    body: `${whyLeft(from, failed)}, so the agent was opened again with ${to}, which has room, and told to go on. See Settings, Claude accounts.`,
  }),
  resumeFailed: (account: string) => ({
    title: `Agent couldn't go on with Claude account ${account}`,
    body: `${account} has room again, but the agent couldn't be opened again: open it and send a message.`,
  }),
  openWarning: (account: string, error: CheckError) => ({
    title: `Claude account ${account}: ${checkErrorShort(error)}`,
    body: `The last check of ${account} failed, so this agent may not get answers. See Settings, Claude accounts.`,
  }),
};
