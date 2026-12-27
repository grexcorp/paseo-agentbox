import {
  failedCheck,
  hasRoom,
  historyOf,
  modelState,
  recommend,
  stateFor,
  type AccountState,
  type CheckError,
  type Reading,
  type Recommendation,
} from "../shared/claude-model";
import type { ClaudeStatus } from "../shared/claude-rpc";
import {
  gatewayUrlProblem,
  type AccountOrder,
  type ClaudeAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import { checkErrorText, limitNotice, NO_GATEWAY, notChecked } from "../shared/claude-texts";
import { clock } from "./clock";
import type { Tone } from "./colors";
import type { PillWord } from "./ui-texts";

/**
 * A Claude account's standing: the one place that judges an account for every tab (the accounts tab's row, the
 * overview's tile, Boxes), so they all say the same. It goes by `stateFor` of the shared model, the rule the
 * recommendation and the switch judge by, and like the recommendation without a model (C10): a model at its own limit
 * is a line under the row, not the account's standing.
 */

/** An account's state as the tabs tell it, in one word on its pill; one with room has none, as all that is fine. */
export type Standing = "unchecked" | "problem" | "limited" | "low" | "room";

const PILLS: Record<Standing, { tone: Tone; word: PillWord } | null> = {
  unchecked: { tone: "muted", word: "Not checked" },
  problem: { tone: "danger", word: "Not working" },
  limited: { tone: "warning", word: "At limit" },
  low: { tone: "warning", word: "Needs a look" },
  room: null,
};

export interface AccountJudgement {
  /** The account as its checks show it, by `stateFor` without a model. */
  state: AccountState;
  standing: Standing;
  pill: { tone: Tone; word: PillWord } | null;
  /** What went wrong and what to do, when a limit ends, or why there are no numbers; null while it has none to tell. */
  reason: { text: string; tone: "warning" | "danger" } | null;
  /** Below 70 percent of both limits and lasting until their resets at the recent pace, by the checks alone. */
  room: boolean;
  /** When the account was last checked; null while it has no check. */
  checkedAt: number | null;
  /** The numbers of the latest check, which the row's meters show; null while it has none with numbers. */
  numbers: Extract<Reading, { kind: "ok" }> | null;
  /** Why the latest check found no numbers; null while it found some or there is none. */
  checkError: CheckError | null;
  /** The models at a limit of their own while the account is not, by name, with when each is free again. */
  limitedModels: Array<{ model: string; until: number }>;
}

/** Whether accounts are checked at all: a gateway address is set and usable. */
export function gatewaySet(settings: ClaudeSettings): boolean {
  return settings.gatewayUrl !== "" && gatewayUrlProblem(settings.gatewayUrl) === null;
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

function reasonOf(state: AccountState, gateway: boolean, timed: boolean, now: number): AccountJudgement["reason"] {
  if (!gateway) return { text: NO_GATEWAY, tone: "warning" };
  switch (state.kind) {
    case "limited": {
      // In the pill's colour: red only where a failed check came after the limit (`standingOf`).
      const failed = failedCheck(state);
      return { text: limitNotice(`at ${clock(state.until, now)}`, failed, timed), tone: failed ? "danger" : "warning" };
    }
    case "error":
      return { text: checkErrorText(state.error, state.status, timed), tone: "danger" };
    case "unknown":
      return { text: notChecked(timed), tone: "warning" };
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
    const latest = historyOf(histories, name).at(-1);
    const checks = status?.models[name] ?? {};
    // The general state once per account, not once per model: the models and the checks have no cap.
    const limitedModels =
      state.kind === "limited"
        ? []
        : Object.keys(checks)
            .sort()
            .flatMap((model) => {
              const own = modelState(state, checks[model] ?? [], now);
              return own.kind === "limited" ? [{ model, until: own.until }] : [];
            });
    return {
      state,
      standing,
      pill: PILLS[standing],
      reason: reasonOf(state, gateway, settings.probe, now),
      room: hasRoom(state),
      checkedAt: latest?.at ?? null,
      numbers: latest?.kind === "ok" ? latest : null,
      checkError: latest?.kind === "error" ? latest.error : null,
      limitedModels,
    };
  };
}

/**
 * The account new agents had best get now, by the shared model's recommendation over the accounts' checks: in the `order`
 * for all while one is set, as the daemon moves agents.
 */
export function recommendation(
  accounts: readonly ClaudeAccount[],
  order: AccountOrder["names"],
  status: ClaudeStatus,
  now: number,
): Recommendation {
  return recommend(accounts, status.histories, now, [], null, order);
}
