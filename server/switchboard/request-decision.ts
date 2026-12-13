// The decisions of the listener's requests, ported from Switchboard's `server/request-decision.ts` as far as stage 2
// needs them: one per write of a message or a reply, each the whole of the route's rules on reads made when it is
// called. A request's every write calls its route's decision in full, immediately before the Paseo call
// (`writes.ts`): what the owner saved, archived, moved or renamed while the request waited in its project's queue or
// on another call of its own counts. Each decision reads the settings last, so no other call lies between that read
// and the write. A refusal here is a refusal by rule. Paseo offers no compare-and-set, so a change made between a
// decision's reads and the write itself still slips through. Once the plugin's stop has begun, or once Switchboard
// does the job again, every decision refuses. Every rule about time is decided on the decision's own decision time:
// one read of the clock right after its last read, before anything else is awaited. Only the rate limit keeps the
// time the request was counted, when its turn in its project's queue came (`counted`). A decision's refusal names in
// its detail the write it did not reach, except for the request's own body. Task 09a adds the schedules' decisions.
import { isDeepStrictEqual } from "node:util";
import { REPLY_LIMIT } from "../../shared/switchboard/rpc";
import { pairRule, sameProjectAllowed, type PairRule, type Settings } from "../../shared/switchboard/settings";
import type { PaseoCalls } from "../stop";
import { THREAD_KEY, THREAD_LIFETIME_MS, verifyThread, type ThreadRecord } from "./keys";
import type { Limits } from "./limits";
import type { Counted } from "./rate";
import type { AgentNow, Reads } from "./reads";
import type { ThreadState } from "./thread-state";
import { RESPONSES, detailText, type DecisionReason, type Response, type WriteKind } from "./texts";

/** The limits of a request's writes: a Paseo call and an agent create. */
export type RequestLimits = Pick<Limits, "paseoCallMs" | "paseoCreateMs">;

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
  /** The part's count of each thread's replies. */
  threads: ThreadState;
  /** The time limits of a Paseo call and an agent create. */
  limits: RequestLimits;
  /** The part's log, for what a write that completes after its time limit leaves behind. */
  log(line: string): void;
}

/** A request refused, by its route or a decision: the reason and answer, and more for the log line. */
export interface Refusal {
  ok: false;
  reason: DecisionReason;
  response: Response;
  /** More for the log line: a failed read's error code, the write a decision did not reach; null when none. */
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

/** A decision's refusal before `write`: the log also says which write it did not reach (not for a refused body). */
const before =
  (write: WriteKind) =>
  (refusal: Refusal): Refusal => ({ ...refusal, detail: detailText.joined([refusal.detail, detailText.refusedAt(write)]) });

/** Switchboard's GLOSSARY "Sender": it must still exist, not be archived and be placed in the project it was identified in. */
async function senderNow(ctx: RequestContext): Promise<Extract<AgentNow, { state: "open" }> | Refusal> {
  const { sender } = ctx;
  const now = await ctx.reads.agent(sender.agentId);
  if (now.state === "unread") return refuse("lookup-failed", RESPONSES.notFound, detailText.error(now.error));
  if (now.state === "unknown") return refuse("sender-unknown");
  if (now.state === "archived") return refuse("sender-archived");
  if (now.project?.id !== sender.projectId) return refuse("sender-moved");
  return now;
}

/** A send's recipient: open and placed in `project`. */
async function recipientNow(ctx: RequestContext, agentId: string, project: string): Promise<Refusal | null> {
  const now = await ctx.reads.agent(agentId);
  if (now.state === "unread") return refuse("lookup-failed", RESPONSES.notFound, detailText.error(now.error));
  if (now.state !== "open") return refuse("recipient-gone");
  if (now.project?.id !== project) return refuse("recipient-moved");
  return null;
}

/** Paseo's project list; refused when it cannot be read in time or is not a list. */
async function projectsNow(ctx: RequestContext) {
  const projects = await ctx.reads.projects();
  if (!projects.ok) return refuse("projects-unread", RESPONSES.notFound, detailText.error(projects.error));
  if (!Array.isArray(projects.value)) return refuse("projects-unread");
  return projects.value;
}

/** An agent a message created: its ID, and the target project and rule its create was decided on. */
export interface MadeAgent {
  agentId: string;
  targetProject: string;
  rule: PairRule;
}

/** Which write of a message is decided: the create, or a write into the agent it created. */
export type MessageWrite = { write: "create-agent" } | { write: "write-record" | "send-message"; made: MadeAgent };

/** A message decided, with the target project once the decision found it, refused or not. */
export type MessageDecision = (
  | {
      ok: true;
      targetProject: string;
      root: string;
      rule: PairRule;
      /** The clock after the decision's last read: a thread record's `created`. */
      decisionTime: Date;
    }
  | Refusal
) & { targetProject: string | null };

/**
 * A new message: the target `to` (as the sender sent it) by its exact Paseo project name, the sender, for a write
 * into the agent the message created that agent open and placed in the target project, then the settings: the part
 * doing the job, stage 2 on, the rate limit, the own-project switch, the pair rule, the target's root path. For such
 * a write, target and rule must still be the ones the agent was created on.
 */
export async function decideMessage(ctx: RequestContext, to: unknown, at: MessageWrite): Promise<MessageDecision> {
  const no = before(at.write);
  if (ctx.stopped()) return { ...no(refuse("plugin-stopped")), targetProject: null };
  if (typeof to !== "string") return { ...refuse("unknown-target"), targetProject: null };
  const projects = await projectsNow(ctx);
  if (isRefusal(projects)) return { ...no(projects), targetProject: null };
  const matches = projects.filter((project) => project.projectDisplayName === to);
  if (matches.length === 0) return { ...no(refuse("unknown-target")), targetProject: null };
  if (matches.length > 1) return { ...no(refuse("ambiguous-target")), targetProject: null };
  const target = matches[0]!;
  const targetProject = target.projectId;
  const refusedIn = (refusal: Refusal): MessageDecision => ({ ...no(refusal), targetProject });

  const sender = await senderNow(ctx);
  if (isRefusal(sender)) return refusedIn(sender);
  if (at.write !== "create-agent") {
    const placed = await recipientNow(ctx, at.made.agentId, targetProject);
    if (placed !== null) return refusedIn(placed);
  }
  const settings = await settingsNow(ctx);
  const decisionTime = ctx.clock();
  if (isRefusal(settings)) return refusedIn(settings);
  const from = ctx.sender.projectId;
  // `pairRule` decides; this only tells the log that the own-project switch is what is missing.
  if (targetProject === from && !sameProjectAllowed(settings, targetProject)) return refusedIn(refuse("same-project"));
  const rule = pairRule(settings, from, targetProject);
  if (rule === null) return refusedIn(refuse("pair-not-allowed"));
  if (!target.projectRootPath) return refusedIn(refuse("no-root-path"));
  if (at.write !== "create-agent") {
    if (targetProject !== at.made.targetProject) return refusedIn(refuse("target-changed"));
    if (!isDeepStrictEqual(rule, at.made.rule)) return refusedIn(refuse("rule-changed"));
  }
  return { ok: true, targetProject, root: target.projectRootPath, rule, decisionTime };
}

/** A reply decided, with the thread once a valid thread record was found, refused or not. */
export type ReplyDecision = (
  | {
      ok: true;
      /** The replying agent's thread record as fresh as the part knows it (`ThreadState.fresh`). */
      record: ThreadRecord;
      /** The thread's origin agent, as Paseo has it now. */
      origin: AgentNow;
    }
  | Refusal
) & { thread: string | null };

/**
 * A reply: the sender and the thread record it holds, which must verify for it, be bound to its project and, as
 * fresh as the part knows it, be below 5 replies, then the thread's origin agent (when open, still placed in the
 * sending project), then the settings: the part doing the job, stage 2 on, the rate limit; the thread younger than
 * 7 days at the decision time, the pair still allowed. `counted` null: the decision of the reply's count. Otherwise
 * the decision of its send, after this request counted the reply: `counted` is the record it wrote, the record must
 * still be that one, and the limit holds for the count before it.
 */
export async function decideReply(ctx: RequestContext, counted: ThreadRecord | null): Promise<ReplyDecision> {
  const no = before(counted === null ? "count-reply" : "send-reply");
  if (ctx.stopped()) return { ...no(refuse("plugin-stopped")), thread: null };
  const own = await senderNow(ctx);
  if (isRefusal(own)) return { ...no(own), thread: null };
  const held = verifyThread(ctx.secret, ctx.sender.agentId, own.metadata[THREAD_KEY]);
  if (held === null) return { ...no(refuse("no-thread")), thread: null };
  const thread = ctx.sender.agentId;
  // A record the agent put back counts for no more than the part last counted.
  const record = ctx.threads.fresh(ctx.secret, thread, held);
  const refusedOn = (refusal: Refusal): ReplyDecision => ({ ...no(refusal), thread });
  if (counted !== null && !isDeepStrictEqual(record, counted)) return refusedOn(refuse("thread-changed"));
  if (record.toProject !== ctx.sender.projectId) return refusedOn(refuse("thread-elsewhere"));
  if ((counted === null ? record.replies : record.replies - 1) >= REPLY_LIMIT) return refusedOn(refuse("thread-used-up"));

  const origin = await ctx.reads.agent(record.fromAgent);
  if (origin.state === "unread") return refusedOn(refuse("lookup-failed", RESPONSES.notFound, detailText.error(origin.error)));
  // A reply is bound to the pair: an open origin agent placed outside the sending project, or nowhere, is
  // refused. An archived or unknown one is not: the reply is counted and dropped.
  if (origin.state === "open" && origin.project?.id !== record.fromProject) return refusedOn(refuse("recipient-moved"));

  const settings = await settingsNow(ctx);
  const decisionTime = ctx.clock();
  if (isRefusal(settings)) return refusedOn(settings);
  const age = decisionTime.getTime() - Date.parse(record.created);
  if (!(age < THREAD_LIFETIME_MS)) return refusedOn(refuse("thread-expired"));
  // A pair the owner no longer allows takes no more replies either.
  if (pairRule(settings, record.fromProject, record.toProject) === null) return refusedOn(refuse("pair-not-allowed"));
  return { ok: true, thread, record, origin };
}
