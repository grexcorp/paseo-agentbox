// Every limit of the Switchboard part with its default, in one place. Tests set any of them through
// the part's deps; each module takes the ones it needs. The CLI's two come from the CLI's runner. The port
// retry's default is `PORT_RETRY_MS` in shared/switchboard/rpc.ts, because the tab's wait text shows it too, and the
// settings retry's `SETTINGS_RETRY_MS` in server/apply-retries.ts, which every part that applies settings uses.

import { PORT_RETRY_MS } from "../../shared/switchboard/rpc";
import { SETTINGS_RETRY_MS } from "../apply-retries";
import { CLI_LIMITS } from "../paseo-cli";
import { HOOK_MARGIN_MS, type HookShare } from "../stop";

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
   * write but the two below. A call over it fails closed.
   */
  paseoCallMs: number;
  /**
   * Time limit for creating an agent; an agent that appears later is archived. A reply's send has it too: Paseo opens a
   * closed origin agent again before it answers.
   */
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
   * be under way then (`paseoCallMs`). The two together are the handler's own bound (`HookShare.boundMs`), and with
   * `HOOK_MARGIN_MS` its share of the request budget (`hookShares`), so a longer limit can fail the part's
   * registration at start (invariant RB2).
   */
  turnAfterMs: number;
  /**
   * Time limit for the reads of the agent instructions, all together, in `agent.open.before`: an agent's
   * start waits at most this long for them, and gets no text when they take longer. It is the handler's own bound,
   * and with `HOOK_MARGIN_MS` its share of the request budget (`hookShares`).
   */
  instructionsMs: number;
  /**
   * How often the part tries a failed bind again (`bindRetried`): while another program holds the listen port, the lock
   * against any other program, so that the part does nothing until it has it; and while the host does not have the
   * listen address.
   */
  portRetryMs: number;
  /**
   * How long after a settings read that failed or ran over its limit the part reads the settings again to apply them:
   * until it can read them, stage 2 is off.
   */
  settingsRetryMs: number;
}

/**
 * From one look at the runs that wait for their background work to end (invariant SR12) to the next. One found at rest is
 * acted on at the look after that, so this is also how long Claude has to begin its own turn on the end of the work.
 */
export const BACKGROUND_LOOK_MS = 60_000;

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
  portRetryMs: PORT_RETRY_MS,
  settingsRetryMs: SETTINGS_RETRY_MS,
};

/**
 * The part's hook handlers' shares of the request budget (`HookShare` in `server/stop.ts`), the one place they come
 * from: each handler's own bound (`boundMs`) is its own time limit, for the turn handler with the limit of the one
 * write that may be under way when its reads' limit ends (`paseoCallMs`), and its share is that bound and
 * `HOOK_MARGIN_MS`, so that write ends within the share and the handler's own failure path (a read that fails closed,
 * a start without the instructions) decides before its share runs out. A limit that does not fit the request budget
 * beside the plugin's other handlers of the hook fails the part's registration.
 */
export function hookShares(limits: Pick<Limits, "turnAfterMs" | "paseoCallMs" | "instructionsMs">): {
  turnAfter: HookShare;
  openBefore: HookShare;
} {
  const share = (boundMs: number): HookShare => ({ budgetMs: boundMs + HOOK_MARGIN_MS, boundMs });
  return {
    turnAfter: share(limits.turnAfterMs + limits.paseoCallMs),
    openBefore: share(limits.instructionsMs),
  };
}
