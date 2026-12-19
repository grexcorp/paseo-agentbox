// The decisions of the listener's requests and of the owner's delete, ported from Switchboard's
// `server/request-decision.ts`: one per route that writes or gives out Paseo's data, each the whole of the route's
// rules on reads made when it is called. A request's every write calls its route's decision in full, immediately before
// the Paseo or CLI call (`writes.ts`), and the list's answer is built from its decision alone (`decideList`): what the
// owner saved, archived, moved or renamed while the request waited in its project's queue or on another call of its own
// counts. Each decision reads the settings last, so no other call lies between that read and the write or answer, and
// right after that read asks again, from memory, whether the request's token and badge match the keys held now
// (`settingsRead`): a token set while the request waited refuses it. A refusal here is a refusal by rule. Paseo offers
// no compare-and-set, so a change made between a decision's reads and the write itself still slips through. Once the
// plugin's stop has begun, or once the job is turned off, every decision refuses. Every rule about time is
// decided on the decision's own decision time: one read of the clock right after its last read, before anything else is
// awaited. Only the rate limit keeps the time the request was counted, when its turn in its project's queue came
// (`counted`). A decision's refusal names in its detail the write it did not reach, except for the request's own body,
// a list's answer (no write) and, for a delete, a list that cannot be read or an ID that is no agent schedule of the
// project.
import { sameData } from "../../shared/same-data";
import { REPLY_LIMIT } from "../../shared/switchboard/rpc";
import {
  pairRule,
  sameProjectAllowed,
  stage3Rules,
  type AgentScheduleRules,
  type PairRule,
  type PushLanguage,
  type Settings,
} from "../../shared/switchboard/settings";
import type { Deadline } from "../deadline";
import type { LogText } from "../log-text";
import type { CliFailure } from "../paseo-cli";
import type { PluginHost, PaseoCalls } from "../stop";
import {
  agentSchedulesOf,
  everyAgentSchedule,
  type AgentSchedule,
  type CliDeps,
  type UnclearCreates,
} from "./agent-schedules";
import {
  THREAD_KEY,
  THREAD_LIFETIME_MS,
  agentScheduleOf,
  canMark,
  verifyThread,
  type BadgeKey,
  type ThreadRecord,
} from "./keys";
import type { Limits } from "./limits";
import type { Counted } from "./rate";
import type { AgentNow, Reads, ReadsModule } from "./reads";
import { checkRuns, checkSchedule, type CheckedSchedule } from "./schedule-request";
import { messageTargets, PASEO_FIELDS, startRoot } from "./targets";
import type { ThreadState } from "./thread-state";
import { detailText, refusalFor, type DecisionReason, type Response, type WriteKind } from "./texts";
import type { PartTime } from "./within";

/** The limits of a request's writes: a Paseo call, an agent create and a CLI call. */
export type RequestLimits = Pick<Limits, "paseoCallMs" | "paseoCreateMs" | "cliMs" | "cliMaxBufferBytes">;

/** The agent a request comes from, as the part established it. Nothing in the body counts. */
export interface Sender {
  agentId: string;
  /** Paseo's project ID (`prj_…`), read from the placement's `projectKey`. */
  projectId: string;
  projectName: string;
}

// A request's reads are opened only here: they sit behind keys no other module can name, so a route (`requests.ts`)
// gets no read from its context or the listener's deps, nor a request's write (`writes.ts`) from its context, and what
// it answers or writes rests on a decision's reads. A module that builds `Reads` of its own is not held by this (SR10
// names the gap). The settings sit apart from the other reads, so a decision reads them only through
// `jobSettings`, and through it only `settingsRead` (with the credentials right after) and `decidePush`.
const READS = Symbol("the request's reads");
const SETTINGS = Symbol("the request's settings read");

/** The reads of one request with one Paseo API, closed to every module but this one. */
export interface RequestReads {
  readonly [READS]: Reads;
}

/** The request reads of `module` with a Paseo API, for the listener's requests. */
export const requestReads =
  (module: ReadsModule) =>
  (paseo: PaseoCalls): RequestReads => ({ [READS]: module.on(paseo) });

/** What identifies a request's sender as Paseo has it, or why it does not. */
export type SenderFound =
  { sender: Sender } | { refused: "lookup-failed" | "unknown-agent" | "archived-agent" | "no-project" };

/**
 * The agent `agentId` a request's badge was made for, as Paseo has it: it exists, is not archived and has a project.
 * The one read a request makes before its decisions: it says who the sender is, every decision then reads it again.
 */
export async function senderOf(reads: RequestReads, agentId: string): Promise<SenderFound> {
  // Only the exact agent the badge was made for counts.
  const now = await reads[READS].agent(agentId);
  if (now.state === "unread") return { refused: "lookup-failed" };
  if (now.state === "unknown") return { refused: "unknown-agent" };
  if (now.state === "archived") return { refused: "archived-agent" };
  if (now.project === null) return { refused: "no-project" };
  return { sender: { agentId, projectId: now.project.id, projectName: now.project.name } };
}

/** What a request's context holds besides its reads, which `requestContext` puts in. */
export type ContextFields = Omit<RequestContext, typeof READS | typeof SETTINGS | "deadline">;

/** The context of one request: `fields` and the request's reads, opened for this module's decisions alone. */
export function requestContext(reads: RequestReads, fields: ContextFields): RequestContext {
  const { settings, deadline, ...rest } = reads[READS];
  return { ...fields, deadline, [READS]: rest, [SETTINGS]: settings };
}

/**
 * What every decision and write of one request needs, built once the sender is identified and the request counted
 * (`requestContext`). Its CLI runner and limits are the writes' (`writes.ts`).
 */
export interface RequestContext extends CliDeps {
  /** The agent the request comes from, as identified; every decision looks it up again. */
  sender: Sender;
  /**
   * The request's service token and badge against the part's keys as held now: null while both still match, else the
   * identity refusal's reason. From memory, nothing awaited: every decision asks it right after its last read
   * (`settingsRead`), so a token set or keys changed while the request waited refuse it as a wrong token would.
   */
  credentials(): "service-token" | "badge" | null;
  /** The Paseo API the request's writes use: the one a hook or RPC of the part handed over. */
  paseo: PaseoCalls;
  /** The deadline of the request's reads: a write the decision on them makes begins only while it has not passed. */
  readonly deadline: Deadline;
  /** Every read of the request's decisions but the settings, under the part's limits; only this module opens it. */
  readonly [READS]: Omit<Reads, "settings" | "deadline">;
  /** The settings as saved, unread told apart from invalid; only `jobSettings` reads them. */
  readonly [SETTINGS]: Reads["settings"];
  /** Whether the plugin's stop has begun. */
  stopped(): boolean;
  /** Whether the part does the job under `settings`. */
  active(settings: Settings): boolean;
  /** This request in its project's rate window, counted when its turn in its project's queue came. */
  counted: Counted;
  /** The part's clock: each decision reads it once, after its last read, for its decision time. */
  clock(): Date;
  /** The plugin's lifetime, for each write's own time limit. */
  time: PartTime;
  /** The secret thread records and marks are signed with. */
  secret: Buffer;
  /** The part's count of each thread's replies. */
  threads: ThreadState;
  /** The time limits of a Paseo call, an agent create and a CLI call. */
  limits: RequestLimits;
  /** Stage 3's creates with an unclear outcome, in memory only, shared by every request. */
  unclear: UnclearCreates;
  /** The plugin's way to Paseo, for the owner's push about a new agent schedule. */
  host: Pick<PluginHost, "notify">;
  /** The part's log, for what a write that completes after its time limit leaves behind. */
  log(line: LogText): void;
}

/** A request refused, by its route or a decision: the reason and answer, and more for the log line. */
export interface Refusal {
  ok: false;
  reason: DecisionReason;
  response: Response;
  /** More for the log line: a failed read's error code, the write a decision did not reach; null when none. */
  detail: LogText | null;
}

export const refuse = (reason: DecisionReason, detail: LogText | null = null): Refusal => ({
  ok: false,
  reason,
  response: refusalFor(reason),
  detail,
});

export const isRefusal = (value: unknown): value is Refusal =>
  typeof value === "object" && value !== null && (value as Refusal).ok === false;

/**
 * The settings as saved, while the part does the job; checked for the plugin's stop after the read, so a read that
 * answers after the stop has begun decides nothing. Only the owner's push reads them so alone (`decidePush`).
 */
async function jobSettings(ctx: RequestContext): Promise<Settings | Refusal> {
  const settings = await ctx[SETTINGS]();
  if (ctx.stopped()) return refuse("plugin-stopped");
  if (settings.state === "unread") return refuse("settings-unknown", detailText.error(settings.error));
  if (settings.state === "invalid") return refuse("settings-unknown");
  if (!ctx.active(settings.values)) return refuse("inactive");
  return settings.values;
}

/**
 * The settings as saved, while the part does the job (`jobSettings`), and right after their read, with nothing awaited
 * between, the request's token and badge against the keys held now (`RequestContext.credentials`). Every decision of
 * a request reads the settings last through it.
 */
export async function settingsRead(ctx: RequestContext): Promise<Settings | Refusal> {
  const settings = await jobSettings(ctx);
  if (isRefusal(settings)) return settings;
  const refused = ctx.credentials();
  return refused === null ? settings : refuse(refused);
}

/** The settings read every decision of stage 2 ends with: valid, the part doing the job, stage 2 on, the project within its rate limit. */
export async function settingsNow(ctx: RequestContext): Promise<Settings | Refusal> {
  const settings = await settingsRead(ctx);
  if (isRefusal(settings)) return settings;
  if (!settings.stage2Enabled) return refuse("stage2-off");
  if (ctx.counted.over(settings.rateLimitPerHour)) return refuse("rate-limited");
  return settings;
}

/**
 * A stage-3 request on `settings`: the sending project's switch on and the project within its rate limit. With
 * stage 2 off, stage 3 is off too. The first check of every stage-3 route, and part of the decision of each of its
 * writes.
 */
export function admitStage3(settings: Settings, projectId: string, counted: Counted): AgentScheduleRules | Refusal {
  const rules = stage3Rules(settings, projectId);
  if (rules === null) return refuse("stage3-off");
  if (counted.over(settings.rateLimitPerHour)) return refuse("rate-limited");
  return rules;
}

/** A decision's refusal before `write`: the log also says which write it did not reach (not for a refused body). */
const before =
  (write: WriteKind) =>
  (refusal: Refusal): Refusal => ({
    ...refusal,
    detail: detailText.joined([refusal.detail, detailText.refusedAt(write)]),
  });

/** Switchboard's GLOSSARY "Sender": it must still exist, not be archived and be placed in the project it was identified in. */
async function senderNow(ctx: RequestContext): Promise<Extract<AgentNow, { state: "open" }> | Refusal> {
  const { sender } = ctx;
  const now = await ctx[READS].agent(sender.agentId);
  if (now.state === "unread") return refuse("lookup-failed", detailText.error(now.error));
  if (now.state === "unknown") return refuse("sender-unknown");
  if (now.state === "archived") return refuse("sender-archived");
  if (now.project?.id !== sender.projectId) return refuse("sender-moved");
  return now;
}

/** A send's recipient: open and placed in `project`. */
async function recipientNow(ctx: RequestContext, agentId: string, project: string): Promise<Refusal | null> {
  const now = await ctx[READS].agent(agentId);
  if (now.state === "unread") return refuse("lookup-failed", detailText.error(now.error));
  if (now.state !== "open") return refuse("recipient-gone");
  if (now.project?.id !== project) return refuse("recipient-moved");
  return null;
}

/** Paseo's project list; refused when it cannot be read in time or is not a list. */
async function projectsNow(ctx: RequestContext) {
  const projects = await ctx[READS].projects();
  if (!projects.ok) return refuse("projects-unread", detailText.error(projects.error));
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
  const found = messageTargets(projects, PASEO_FIELDS).byName(to);
  if (!found.ok) return { ...no(refuse(found.reason)), targetProject: null };
  const target = found.project;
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
  const root = startRoot(target.projectRootPath);
  if (root === null) return refusedIn(refuse("no-root-path"));
  if (at.write !== "create-agent") {
    if (targetProject !== at.made.targetProject) return refusedIn(refuse("target-changed"));
    if (!sameData(rule, at.made.rule)) return refusedIn(refuse("rule-changed"));
  }
  return { ok: true, targetProject, root, rule, decisionTime };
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
  if (counted !== null && !sameData(record, counted)) return refusedOn(refuse("thread-changed"));
  if (record.toProject !== ctx.sender.projectId) return refusedOn(refuse("thread-elsewhere"));
  if ((counted === null ? record.replies : record.replies - 1) >= REPLY_LIMIT)
    return refusedOn(refuse("thread-used-up"));

  const origin = await ctx[READS].agent(record.fromAgent);
  if (origin.state === "unread") return refusedOn(refuse("lookup-failed", detailText.error(origin.error)));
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

/** A schedule create decided, with the prompt's length once the body was checked, refused or not. */
export type ScheduleDecision = (
  | {
      ok: true;
      checked: CheckedSchedule;
      /** The sender's project root: the schedule's working directory. */
      root: string;
      /** The clock after the decision's last read: the expiry in the mark is this plus the requested duration. */
      decisionTime: Date;
    }
  | Refusal
) & { promptBytes: number | null };

/**
 * A schedule create: the settings (the part doing the job), the project's stage-3 rules and the rate limit; the body
 * against those rules; one `ls` for the cap; the sender project's root path; the sender; then the settings again,
 * last, with the same rules. At the decision time after that read: the body's runs (first run, minimum interval) and
 * the cap.
 */
export async function decideSchedule(ctx: RequestContext, fields: Record<string, unknown>): Promise<ScheduleDecision> {
  const { projectId } = ctx.sender;
  let promptBytes: number | null = null;
  const no = before("create-schedule");
  const refused = (refusal: Refusal): ScheduleDecision => ({ ...no(refusal), promptBytes });
  /** The body refused: no write is named for it. */
  const badBody = (refusal: Refusal): ScheduleDecision => ({ ...refusal, promptBytes });
  if (ctx.stopped()) return refused(refuse("plugin-stopped"));
  const first = await settingsRead(ctx);
  if (isRefusal(first)) return refused(first);
  const rules = admitStage3(first, projectId, ctx.counted);
  if (isRefusal(rules)) return refused(rules);
  // A schedule whose mark could not name its project would be no agent schedule: never counted.
  if (!canMark(projectId)) return refused(refuse("project-not-markable"));
  const check = checkSchedule(fields, rules);
  promptBytes = check.promptBytes;
  if (!check.ok) return badBody(refuse(check.reason));

  // Paseo's list for the cap. A list that cannot be read refuses (fail closed).
  const listed = await ctx[READS].scheduleList();
  if (!listed.ok) return refused(refuse("cli-failed", detailText.cli("ls", listed.why)));

  // The project and its root come from the sender's placement, never from the body.
  const projects = await projectsNow(ctx);
  if (isRefusal(projects)) return refused(projects);
  const root = projects.find((p) => p.projectId === projectId)?.projectRootPath;
  if (typeof root !== "string" || !root.startsWith("/")) return refused(refuse("no-root-path"));

  const own = await senderNow(ctx);
  if (isRefusal(own)) return refused(own);
  const last = await settingsRead(ctx);
  const decisionTime = ctx.clock();
  if (isRefusal(last)) return refused(last);
  const rulesNow = admitStage3(last, projectId, ctx.counted);
  if (isRefusal(rulesNow)) return refused(rulesNow);
  if (!sameData(rulesNow, rules)) return refused(refuse("rule-changed"));

  const runs = checkRuns(check, rules.minIntervalMinutes, decisionTime.getTime(), ctx.limits.cliMs);
  if (runs !== null) return badBody(refuse(runs));
  // The cap: the project's agent schedules in Paseo's list, and its creates with an unclear outcome the list does
  // not show yet. Runs in the project's queue, so two requests cannot both take the last place.
  const shown = new Set<string>();
  for (const row of listed.rows.values()) {
    const marked = agentScheduleOf(ctx.secret, row);
    if (marked?.projectId === projectId) shown.add(marked.random);
  }
  const count =
    agentSchedulesOf(ctx.secret, listed.rows, projectId).length + ctx.unclear.count(projectId, decisionTime, shown);
  if (count >= rules.cap) return refused(refuse("over-cap"));
  return { ok: true, checked: check.checked, promptBytes: check.promptBytes, root, decisionTime };
}

/**
 * The owner's push about a schedule this request created, decided after the create: the settings as saved then,
 * while the part does the job, and the push language they name. Nothing else: the schedule exists whatever its
 * project's rules say now.
 */
export async function decidePush(ctx: RequestContext): Promise<{ ok: true; language: PushLanguage } | Refusal> {
  if (ctx.stopped()) return refuse("plugin-stopped");
  const settings = await jobSettings(ctx);
  if (isRefusal(settings)) return settings;
  return { ok: true, language: settings.pushLanguage };
}

/**
 * One `ls`, then the sender (it exists, is not archived and is placed in the project it was identified in), then the
 * settings (the part doing the job, stage 3 on for its project, the rate limit), read last: the sender project's agent
 * schedules in that list. The list is read first, so the sender and the settings are read after it: what it gives
 * out or deletes goes only to an agent still placed in the project it lists, while the owner still lets it (SS1, SS9).
 * `no` names, for a refusal after the list was read, the write it did not reach.
 */
async function ownSchedulesNow(
  ctx: RequestContext,
  no: (refusal: Refusal) => Refusal,
): Promise<AgentSchedule[] | Refusal> {
  if (ctx.stopped()) return no(refuse("plugin-stopped"));
  const listed = await ctx[READS].scheduleList();
  if (!listed.ok) return refuse("cli-failed", detailText.cli("ls", listed.why));
  const own = await senderNow(ctx);
  if (isRefusal(own)) return no(own);
  const settings = await settingsRead(ctx);
  if (isRefusal(settings)) return no(settings);
  const rules = admitStage3(settings, ctx.sender.projectId, ctx.counted);
  if (isRefusal(rules)) return no(rules);
  return agentSchedulesOf(ctx.secret, listed.rows, ctx.sender.projectId);
}

export type ListDecision = { ok: true; schedules: AgentSchedule[] } | Refusal;

/**
 * `GET /schedules`: the sender project's agent schedules, decided after the list (`ownSchedulesNow`); the answer gives
 * out only these. A list's refusal names no write.
 */
export async function decideList(ctx: RequestContext): Promise<ListDecision> {
  const own = await ownSchedulesNow(ctx, (refusal) => refusal);
  return isRefusal(own) ? own : { ok: true, schedules: own };
}

export type DeleteDecision = { ok: true; schedule: AgentSchedule } | Refusal;

/**
 * `DELETE /schedules/<id>`: the sender project's agent schedules, decided after the list (`ownSchedulesNow`), and among
 * them the schedule: only one whose mark names the sender's project and verifies, and that Paseo has not completed. A
 * list that cannot be read, and an ID that is no agent schedule of the project, need no word on which write they missed.
 */
export async function decideDelete(ctx: RequestContext, id: string): Promise<DeleteDecision> {
  const own = await ownSchedulesNow(ctx, before("delete-schedule"));
  if (isRefusal(own)) return own;
  const schedule = own.find((s) => s.listed.id === id);
  if (schedule === undefined) return refuse("unknown-schedule");
  return { ok: true, schedule };
}

/** Why the owner's delete was refused: the list or the settings unread, the part not doing the job, or no agent schedule. */
export type OwnerDeleteRefusal =
  | { ok: false; why: "unlisted"; failure: CliFailure }
  | { ok: false; why: "settings-unread"; error: unknown }
  | { ok: false; why: "settings-invalid" }
  | { ok: false; why: "inactive" }
  | { ok: false; why: "unknown" };

/**
 * The owner's delete on the settings screen: one `ls`, then the settings, last: only while the part does the job
 * (fail closed when they cannot be read), and then the schedule: only one whose mark, signed with the secret `keys`
 * hold after that read, verifies for the project it names, whichever that is, and that Paseo has not completed. It
 * reads no project list and no project's rules: the owner's own action needs no other rule.
 */
export async function decideOwnerDelete(
  keys: BadgeKey,
  reads: Reads,
  active: (settings: Settings) => boolean,
  id: string,
): Promise<{ ok: true; schedule: AgentSchedule } | OwnerDeleteRefusal> {
  const listed = await reads.scheduleList();
  if (!listed.ok) return { ok: false, why: "unlisted", failure: listed.why };
  const settings = await reads.settings();
  if (settings.state === "unread") return { ok: false, why: "settings-unread", error: settings.error };
  if (settings.state === "invalid") return { ok: false, why: "settings-invalid" };
  if (!active(settings.values)) return { ok: false, why: "inactive" };
  // The secret as held now, after the last read: keys changed while the reads ran sign the marks that count.
  const schedule = everyAgentSchedule(keys.secret, listed.rows).find((s) => s.listed.id === id);
  return schedule === undefined ? { ok: false, why: "unknown" } : { ok: true, schedule };
}
