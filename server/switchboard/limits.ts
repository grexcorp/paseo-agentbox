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
   * Time limit for the part's `agent.turn.after` handler, all its reads together (stage 1 and archive when done):
   * Paseo runs the plugin's turn handlers one after another, so this is the longest the part holds the next. A
   * read started after it fails closed, so the handler ends within this and the limit of the one write that may be
   * under way then. With `ANSWER_MS` it is the handler's share of the request budget (`hookShares`).
   */
  turnAfterMs: number;
  /**
   * Time limit for the reads of the agent instructions, all together, in `agent.open.before`: an agent's
   * start waits at most this long for them, and gets no text when they take longer. With `ANSWER_MS` it is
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
  // 14 s and `ANSWER_MS` are the 15 s the Claude accounts' turn handler (10 s, registered first) leaves of the
  // request budget (25 s); a longer limit fails the part's registration.
  turnAfterMs: 14_000,
  instructionsMs: 2_000,
  portRetryMs: 2_000,
};

/**
 * How long a hook handler of the part takes at most beyond its own time limit to answer: once its last read has
 * failed closed, it only logs and answers.
 */
const ANSWER_MS = 1_000;

/**
 * The part's shares of the request budget (`HookShare` in `server/stop.ts`), the one place they come from: each is
 * its handler's own time limit and `ANSWER_MS`, so the handler's own failure path (a read that fails closed, a
 * start without the instructions) decides before its share runs out, and a limit that does not fit the request
 * budget beside the plugin's other handlers of the hook fails the part's registration. A write under way when
 * the turn handler's limit ends may run past its share: Paseo then gets `undefined`, as from the handler itself,
 * and the write ends as work the stop counts.
 */
export function hookShares(limits: Pick<Limits, "turnAfterMs" | "instructionsMs">): { turnAfter: HookShare; openBefore: HookShare } {
  return {
    turnAfter: { budgetMs: limits.turnAfterMs + ANSWER_MS },
    openBefore: { budgetMs: limits.instructionsMs + ANSWER_MS },
  };
}
