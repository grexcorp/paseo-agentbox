// The decisions of the listener's requests, ported from Switchboard's `server/request-decision.ts` as far as stage 2's
// first part needs them: what every decision of a request gets, how it refuses, and the settings read each decision
// ends with. A refusal here is a refusal by rule. Once the plugin's stop has begun, or once Switchboard does the job
// again, every decision refuses. Tasks 08b and 09a add the decisions of their routes.
import type { Settings } from "../../shared/switchboard/settings";
import type { PaseoCalls } from "../stop";
import type { Counted } from "./rate";
import type { Reads } from "./reads";
import { RESPONSES, detailText, type DecisionReason, type Response } from "./texts";

/** The agent a request comes from, as the part established it. Nothing in the body counts. */
export interface Sender {
  agentId: string;
  /** Paseo's project ID (`prj_…`), read from the placement's `projectKey`. */
  projectId: string;
  projectName: string;
}

/** What every decision and write of one request needs, built once the sender is identified and the request counted. */
export interface RequestContext {
  /** The agent the request comes from, as identified; every decision looks it up again. */
  sender: Sender;
  /** The Paseo API the request's writes use: the one a hook or RPC of the part handed over. */
  paseo: PaseoCalls;
  /** Every read of the request's decisions, under the part's limits. */
  reads: Reads;
  /** Whether the plugin's stop has begun. */
  stopped(): boolean;
  /** Whether the part does the job under `settings`. */
  active(settings: Settings): boolean;
  /** This request in its project's rate window, counted when its turn in its project's queue came. */
  counted: Counted;
  /** The part's clock: each decision reads it once, after its last read, for its decision time. */
  clock(): Date;
  /** The secret thread records and marks are signed with. */
  secret: Buffer;
}

/** A request refused, by its route or a decision: the reason and answer, and more for the log line. */
export interface Refusal {
  ok: false;
  reason: DecisionReason;
  response: Response;
  /** More for the log line: a failed read's error code; null when none. */
  detail: string | null;
}

export const refuse = (reason: DecisionReason, response: Response = RESPONSES.notFound, detail: string | null = null): Refusal => ({
  ok: false,
  reason,
  response,
  detail,
});

export const isRefusal = (value: unknown): value is Refusal => typeof value === "object" && value !== null && (value as Refusal).ok === false;

/**
 * The settings as saved, while the part does the job; checked for the plugin's stop after the read, so a read that
 * answers after the stop has begun decides nothing.
 */
export async function settingsRead(ctx: RequestContext): Promise<Settings | Refusal> {
  const settings = await ctx.reads.settings();
  if (ctx.stopped()) return refuse("plugin-stopped");
  if (settings.state === "unread") return refuse("settings-unknown", RESPONSES.notFound, detailText.error(settings.error));
  if (settings.state === "invalid") return refuse("settings-unknown");
  if (!ctx.active(settings.values)) return refuse("inactive");
  return settings.values;
}

/** The settings read every decision of stage 2 ends with: valid, the part doing the job, stage 2 on, the project within its rate limit. */
export async function settingsNow(ctx: RequestContext): Promise<Settings | Refusal> {
  const settings = await settingsRead(ctx);
  if (isRefusal(settings)) return settings;
  if (!settings.stage2Enabled) return refuse("stage2-off");
  if (ctx.counted.over(settings.rateLimitPerHour)) return refuse("rate-limited", RESPONSES.tooMany);
  return settings;
}
