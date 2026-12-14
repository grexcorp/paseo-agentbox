// Every limit of the Switchboard part with its default, in one place. Tests set any of them through
// the part's deps; each module takes the ones it needs. The CLI's two come from the CLI's runner.

import { CLI_LIMITS } from "../paseo-cli";
import type { HookShare } from "../stop";

export interface Limits {
  /** Time for a client to send its headers to the listener. */
  headersTimeoutMs: number;
  /** Time for a client to send its whole request to the listener. */
  requestTimeoutMs: number;
  /** How often Node checks the two timeouts above. */
  checkIntervalMs: number;
  /** Idle time before a kept-alive connection to the listener is closed. */
  keepAliveTimeoutMs: number;
  /**
   * Time limit for one Paseo call: every read (`server/reads.ts`; stage 1's schedule list too) and every
   * write but an agent create. A call over it fails closed.
   */
  paseoCallMs: number;
  /** Time limit for creating an agent; an agent that appears later is archived. */
  paseoCreateMs: number;
  /** Time limit for one CLI call; the call is killed after it. */
  cliMs: number;
  /** The most output read from one CLI call, per stream; more fails the call. */
  cliMaxBufferBytes: number;
  /** Time limit for one RPC, all its calls together; below Paseo's 30 s limit for a plugin request. */
  rpcMs: number;
  /**
   * Time limit for the part's `agent.turn.after` handler, all its reads together (stage 1 and archive when done).
   * A read started after it fails closed, so the handler ends within this and the limit of the one write that may
   * be under way then (`paseoCallMs`). The handler's share of the request budget (`HookShare` in server/stop.ts) is
   * this, one write and `SHARE_MARGIN_MS` (`hookShares`), 20 s, so the part ends before its share runs out. It runs
   * after the Claude accounts' handler of the same request, whose share (`TURN_AFTER_SHARE_MS`, 5 s) and this one
   * together are exactly the 25 s budget, so a longer limit fails the part's registration at start.
   */
  turnAfterMs: number;
  /**
   * Time limit for the reads of the agent instructions, all together, in `agent.open.before`: an agent's
   * start waits at most this long for them, and gets no text when they take longer. With `SHARE_MARGIN_MS` it is
   * the handler's share of the request budget (`hookShares`).
   */
  instructionsMs: number;
  /**
   * How often the part tries the listen port again while another server holds it (Switchboard, until the owner
   * turns it off): the port is the lock between the two plugins, so the part does nothing until it has it.
   */
  portRetryMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  headersTimeoutMs: 5_000,
  requestTimeoutMs: 10_000,
  checkIntervalMs: 1_000,
  keepAliveTimeoutMs: 1_000,
  paseoCallMs: 10_000,
  paseoCreateMs: 30_000,
  cliMs: CLI_LIMITS.cliMs,
  cliMaxBufferBytes: CLI_LIMITS.cliMaxBufferBytes,
  rpcMs: 20_000,
  turnAfterMs: 8_000,
  instructionsMs: 2_000,
  portRetryMs: 2_000,
};

/**
 * How far a hook handler's own time limit (for the turn handler, with the one write that may be under way then) stays
 * below the handler's share of the request budget: room for a timer that fires late on a busy daemon, and for what
 * runs after the limit (the handler only logs and answers).
 */
const SHARE_MARGIN_MS = 2_000;

/**
 * The part's shares of the request budget (`HookShare` in `server/stop.ts`), the one place they come from: each is
 * its handler's own time limit and `SHARE_MARGIN_MS`, and for the turn handler also the limit of the one write that
 * may be under way when its reads' limit ends (`paseoCallMs`), so that write ends within the share and the
 * handler's own failure path (a read that fails closed, a start without the instructions) decides before its share
 * runs out. A limit that does not fit the request budget beside the plugin's other handlers of the hook fails the
 * part's registration.
 */
export function hookShares(
  limits: Pick<Limits, "turnAfterMs" | "paseoCallMs" | "instructionsMs">,
): { turnAfter: HookShare; openBefore: HookShare } {
  return {
    turnAfter: { budgetMs: limits.turnAfterMs + limits.paseoCallMs + SHARE_MARGIN_MS },
    openBefore: { budgetMs: limits.instructionsMs + SHARE_MARGIN_MS },
  };
}
