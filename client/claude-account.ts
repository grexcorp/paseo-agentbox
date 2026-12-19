import { failedCheck, stateFor, usedTone, type AccountState } from "../shared/claude-model";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { gatewayUrlProblem, type ClaudeSettings } from "../shared/claude-settings";
import { checkErrorText, limitNotice, NO_GATEWAY, NOT_CHECKED } from "../shared/claude-texts";
import { clock } from "./clock";
import type { Tone } from "./colors";

/**
 * A Claude account's standing: the one place that judges an account for every tab (the accounts tab's card, the
 * overview's tile, Boxes), so they all say the same. It goes by `stateFor` of the shared model, the rule the
 * recommendation and the switch judge by, and like the recommendation without a model (C10): a model at its own limit
 * is a line on the card, not the account's standing.
 */

/** An account's state as the tabs tell it, in one word on its pill. */
export type Standing = "unchecked" | "problem" | "limited" | "low" | "room";

const PILLS: Record<Standing, { tone: Tone; word: string }> = {
  unchecked: { tone: "muted", word: "Not checked" },
  problem: { tone: "danger", word: "Problem" },
  limited: { tone: "danger", word: "At limit" },
  low: { tone: "warning", word: "Running low" },
  room: { tone: "success", word: "Has room" },
};

export interface AccountJudgement {
  /** The account as its checks show it, by `stateFor` without a model. */
  state: AccountState;
  standing: Standing;
  pill: { tone: Tone; word: string };
  /** What went wrong and what to do, when a limit ends, or why there are no numbers; null while it has none to tell. */
  reason: { text: string; tone: "warning" | "danger" } | null;
  /** Below 70 percent of both limits and lasting until their resets at the recent pace, by the checks alone. */
  room: boolean;
}

/** Whether accounts are checked at all: a gateway address is set and usable. */
function gatewaySet(settings: ClaudeSettings): boolean {
  return settings.gatewayUrl !== "" && gatewayUrlProblem(settings.gatewayUrl) === null;
}

function hasRoom(state: AccountState): boolean {
  if (state.kind !== "ok") return false;
  const used = Math.max(state.reading.fiveHour?.used ?? 0, state.reading.week?.used ?? 0);
  return usedTone(used * 100) === "ok" && state.lastsUntil === null;
}

function standingOf(state: AccountState, gateway: boolean): Standing {
  if (!gateway) return "unchecked";
  switch (state.kind) {
    case "unknown":
      return "unchecked";
    case "error":
      return "problem";
    case "limited":
      // A failed check after the limit is a problem to see, as without the limit.
      return failedCheck(state) ? "problem" : "limited";
    case "ok":
      return hasRoom(state) ? "room" : "low";
  }
}

function reasonOf(state: AccountState, gateway: boolean, now: number): AccountJudgement["reason"] {
  if (!gateway) return { text: NO_GATEWAY, tone: "warning" };
  switch (state.kind) {
    case "limited":
      return { text: limitNotice(`at ${clock(state.until, now)}`, failedCheck(state)), tone: "danger" };
    case "error":
      return { text: checkErrorText(state.error, state.status), tone: "danger" };
    case "unknown":
      return { text: NOT_CHECKED, tone: "warning" };
    case "ok":
      return null;
  }
}

/** The judge of the settings' accounts by the server's status (null: not read yet); the gateway is looked at once. */
export function accountJudge(
  settings: ClaudeSettings,
  status: ClaudeStatus | null,
  now: number,
): (name: string) => AccountJudgement {
  const gateway = gatewaySet(settings);
  const histories = status?.histories ?? {};
  return (name) => {
    const state = stateFor(histories, name, now);
    const standing = standingOf(state, gateway);
    return { state, standing, pill: PILLS[standing], reason: reasonOf(state, gateway, now), room: hasRoom(state) };
  };
}
