// Every write of the Switchboard part: each call that changes Paseo or reaches the owner (Switchboard's
// GLOSSARY "Write"). `test/sb-rules.test.ts` keeps them out of every other module. The reads the decisions
// make, the workspace protection's agent list included, go through `reads.ts`. Each write function calls its
// decision itself, immediately before its Paseo call, and nothing else is awaited between the decision's
// first read and the write (`test/sb-rules.test.ts` checks the last await before each write); a caller hands in
// the event, never a decision. The decision is the one the
// flow's first decision used, called in full. When it refuses, the flow's existing behaviour holds: a run is
// kept, and the log line carries the reason word. Each stage adds its section.
//
// The writes and what decides each:
//
// Stage 1 (`decideRun`, reads: the run and the settings, for an agent schedule Paseo's schedule list, the run's
// timeline and, for a silent run, what tells of its background work (its list, its workspace), then the run and the
// settings again, last; for the workspace the list of open agents after them, last):
// - the run record (`markRun`): `decideRun` before the run record; none for a silent run that still does something in its
//   background, which is decided again later (`stage1.ts`);
// - the push for a report (`pushReport`): `decideRun` after the run record, which must still say
//   "report" for the same schedule; the push text is the one it builds;
// - the archive of a silent run (`archiveRun`): `decideRun` after the run record, "archive" for the same
//   schedule (the last check);
// - the archive of its workspace (`archiveRunWorkspace`): `decideRun` after the run's archive, again
//   "archive" for the same schedule, with the list of open agents (workspace protection) as its last read,
//   after the run and the settings. Exception: it reads the run and the settings again but not the
//   timeline, and keeps the last check's timeline read; a run no longer archived (opened again) keeps its
//   workspace. A closed, archived run's timeline cannot change, and reading it makes Paseo reload the
//   archived agent and rebuild its timeline from the provider's history (turn IDs may differ, the provider
//   may not replay it), which would keep every such workspace.
// Each of the four then asks whether the plugin's stop has begun (`stopped`), after its decision and right before its
// call, with nothing awaited in between: from then on stage 1 makes no Paseo change and sends no push, and its log
// line says that the stop has begun rather than report the refusal as a failure (invariant SR11). The line
// names the stop only when the decision still wanted the write or rests on a read the stop may have cut off
// (`decideAgain`); a decision that wants no write (push off, no workspace, a workspace kept) is logged as without a
// stop.
//
// Stage 2 (`decideMessage`, `decideReply`; reads: the project list, the sender, the recipient, the settings last):
// - creating a message's agent (`createMessageAgent`): `decideMessage`;
// - its thread record (`writeThreadRecord`): `decideMessage` with the new agent as recipient, which is the
//   placement check; target and rule the same as at the create;
// - sending it the framed text (`sendMessage`): the same again;
// - counting a reply in its record, then in the part's own count (`ThreadState`, a file, no Paseo call)
//   (`countReply`): `decideReply`;
// - sending the reply (`sendReply`): `decideReply` on the record as counted; that it was the last one is noted in the
//   part's own count after that (`ThreadState.markDone`), no Paseo call;
// - archiving a message agent marked done whose turn completed, under its pair rule's archive when done
//   (`archiveDone`): `decideDone` (reads: the agent, the settings last), on the `agent.turn.after` hook.
//
// Stage 3 (`decideSchedule`, `decideDelete`, `decideOwnerDelete`, `decidePush`; reads: Paseo's schedule list, for an
// agent's request the project list and the sender, and the settings last):
// - `paseo schedule create` (`createSchedule`): `decideSchedule`; the name's signed mark is built between the
//   decision and the create without anything awaited; it alone reads Paseo's answer;
// - `paseo schedule delete` of an agent's own schedule (`deleteOwnSchedule`): `decideDelete`;
// - `paseo schedule delete` from the settings screen (`deleteOwnerSchedule`): `decideOwnerDelete`, the list and the
//   settings (the part doing the job) only; the owner's own action needs no other rule;
// - the owner's push about a new agent schedule (`tellOwnerOfSchedule`): `decidePush`, the settings only, read after
//   the create (valid, the part doing the job, and the push language they name). Premise: it reports a create that
//   happened (the owner may have deleted the schedule since), so no other rule the owner can change makes it wrong to
//   tell; settings that cannot be read or are invalid, or Turn Off (a document that no longer gives the job here),
//   send none.
//
// Writes that need no Paseo read, and why:
// - archiving an agent a message created and now discards, and removing its thread record first
//   (`discardMessageAgent`), also when its create or send completed after the time limit. Premise: it only undoes
//   what this request did, and only makes the agent unable to act.
// It still asks whether the plugin's stop has begun, right before each call: from then on the part makes no Paseo
// change and sends no push (invariant SX1), and an agent left so is one SX7 excuses.
import { modelRef } from "../../shared/paseo-values";
import { SCHEDULE_PUSH_KIND } from "../../shared/switchboard/rpc";
import type { Settings } from "../../shared/switchboard/settings";
import type { Deadline } from "../deadline";
import type { LogText } from "../log-text";
import { SCHEDULE_ID, scheduleCreateArgv, scheduleDeleteArgv, type CliFailure } from "../paseo-cli";
import type { PluginHost, PaseoCalls } from "../stop";
import { scheduleName, type CliDeps } from "./agent-schedules";
import { decideDone, type DoneDecision, type DoneDecisionDeps } from "./done-decision";
import { newMark, type BadgeKey } from "./keys";
import type { MetadataWrite, ThreadRecord } from "./thread-state";
import type { AgentNow, Reads } from "./reads";
import {
  decideDelete,
  decideMessage,
  decideOwnerDelete,
  decidePush,
  decideReply,
  decideSchedule,
  refuse,
  type MadeAgent,
  type OwnerDeleteRefusal,
  type Refusal,
  type RequestContext,
} from "./request-decision";
import {
  RUN_RECORD_KEY,
  decideRun,
  type KeptReason,
  type RunDecision,
  type RunDecisionDeps,
  type RunStage,
  type TurnAfter,
} from "./run-decision";
import {
  detailText,
  mayHaveWorked,
  messageText,
  nonceFor,
  paseoError,
  replyText,
  requestError,
  requestText,
  schedulePushText,
  type DecisionReason,
  type LateOutcome,
  type PushResult,
  type WorkspaceResult,
} from "./texts";
import { beginWithin, within, type PartTime } from "./within";

/**
 * What a write that completes after its time limit leaves to do: a clean-up run with what the call answered, or why
 * nothing is needed: it only keeps the part from acting (`holds-back`), the push arrives late and is never retried
 * (`late-push`), it was decided before the call (`decided-before`), the caller counts it as written
 * (`counts-as-written`), it only takes rights away (`takes-rights-away`), the reply stays counted (`stays-counted`).
 */
type LateHandling<T> =
  | ((completed: T) => Promise<void>)
  | ("holds-back" | "late-push" | "decided-before" | "counts-as-written" | "takes-rights-away" | "stays-counted");

/**
 * Every timed Paseo write: `write()`, begun only while `open` (the deadline of the turn or RPC it is made in) has not
 * passed, else refused with the time-limit error without a call; once begun it keeps its full `ms` (SR8: the one write
 * under way at the deadline), failed with the time-limit error after them, with its late handling. Paseo cannot cancel
 * a call; a clean-up runs once a call that lost to the limit completes. Detached, so it never rejects: an unhandled
 * rejection would end the daemon's plugin process.
 */
function timedWrite<T>(
  time: PartTime,
  open: Deadline,
  write: () => Promise<T>,
  ms: number,
  late: LateHandling<T>,
): Promise<T> {
  let call: Promise<T>;
  try {
    call = beginWithin(open, write);
  } catch (error) {
    return Promise.reject(error);
  }
  const result = within(time.deadline(Infinity).run(ms, () => call));
  if (typeof late === "function") result.catch(() => call.then(late).catch(() => undefined));
  return result;
}

/**
 * No deadline beyond a write's own limit, on the plugin's clock: for a write that only undoes what its request did
 * (`discardMessageAgent`, the archive of a late agent), made whatever is left of the request's own.
 */
const undoing = (time: PartTime): Deadline => time.deadline(Infinity);

// ---- stage 1 ----

export interface RunWriteDeps extends RunDecisionDeps {
  /** The plugin's way to Paseo, for its notifications. */
  host: Pick<PluginHost, "notify">;
  now: () => Date;
  /** The plugin's lifetime, for each write's own time limit. */
  time: PartTime;
  /** Time limit for one Paseo call; a write over it counts as failed. */
  paseoCallMs: number;
  /** Whether the plugin's stop has begun: from then on no write is made. */
  stopped(): boolean;
}

/** What became of a run at its run record. */
export type Marked =
  /** Rows 1 to 3: not a run to handle. */
  | { kind: "nothing" }
  /** A read failed; nothing done. */
  | { kind: "unread"; error: unknown }
  | { kind: "not-marked"; scheduleId: string; error: unknown }
  /** The plugin's stop had begun: no run record, nothing done. */
  | { kind: "stopped"; scheduleId: string }
  /** Something of the silent run still runs, or may start by itself: no run record, decided again later (SR12). */
  | ({ kind: "waits" } & Omit<Extract<RunDecision, { row: "wait" }>, "row">)
  /** The run record is written; `decision` says what follows. */
  | { kind: "marked"; decision: Exclude<Extract<RunDecision, { scheduleId: string }>, { row: "wait" }> };

type Report = Extract<RunDecision, { row: "report" }>;
type Archive = Extract<RunDecision, { row: "archive" }>;

/**
 * A write after the run record: the row it needs (`pick` gives the decision in that row, else null, and `other` is
 * why not) and whether the decision in that row still wants the write (`wants`).
 */
interface AfterRecord<D extends { scheduleId: string }> {
  pick(now: RunDecision): D | null;
  other: KeptReason;
  wants(now: D): boolean;
}

const PUSH: AfterRecord<Report> = {
  pick: (now) => (now.row === "report" ? now : null),
  other: "not-report",
  wants: (now) => now.push !== null,
};
const RUN_ARCHIVE: AfterRecord<Archive> = {
  pick: (now) => (now.row === "archive" ? now : null),
  other: "not-silent",
  wants: () => true,
};
const WORKSPACE_ARCHIVE: AfterRecord<Archive> = {
  ...RUN_ARCHIVE,
  wants: (now) => workspaceToArchive(now).kind === "archive",
};

/**
 * The run decided again for a write after the run record (`write`) for `scheduleId`: the decision when it is still
 * the write's row for `scheduleId`, otherwise why not (`now`), and whether the plugin's stop, once begun, keeps a
 * write from being made (`cutOff`): the decision still wants the write, or it rests on a read the stop may have cut
 * off (a row before the schedule is known: the stop ends the CLI run that reads Paseo's schedule list). A decision
 * that holds but wants no write (push off, no workspace, a workspace kept), or keeps the run for a reason a read gave
 * in full, stays what it says. The caller asks the stop itself, right before its write, with nothing awaited between.
 */
async function decideAgain<D extends { scheduleId: string }>(
  deps: RunWriteDeps,
  event: TurnAfter,
  paseo: PaseoCalls,
  stage: RunStage,
  scheduleId: string,
  write: AfterRecord<D>,
): Promise<{ now: D | KeptReason; cutOff: boolean }> {
  const decided = await decideRun(deps, event, paseo, stage);
  const now = changed(decided, scheduleId, write);
  return {
    now,
    cutOff: typeof now === "string" ? decided.row === "nothing" || decided.row === "unread" : write.wants(now),
  };
}

/** The run decided now, compared with the row `write` needs: the decision when it is still that row for `scheduleId`, otherwise why not. */
function changed<D extends { scheduleId: string }>(
  now: RunDecision,
  scheduleId: string,
  write: AfterRecord<D>,
): D | KeptReason {
  if (now.row === "nothing" || now.row === "unread" || now.row === "skip") return now.reason;
  if (now.row === "wait") return "background-work";
  const picked = write.pick(now);
  if (picked === null) return write.other;
  return picked.scheduleId === scheduleId ? picked : "schedule-changed";
}

/** Decides the run and writes its run record before any action. */
export async function markRun(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoCalls): Promise<Marked> {
  const decision = await decideRun(deps, event, paseo, "first");
  if (decision.row === "nothing") return { kind: "nothing" };
  if (decision.row === "unread") return { kind: "unread", error: decision.error };
  if (deps.stopped()) return { kind: "stopped", scheduleId: decision.scheduleId };
  if (decision.row === "wait") {
    const { scheduleId, lastUserMessageAt, rested } = decision;
    return { kind: "waits", scheduleId, lastUserMessageAt, rested };
  }
  const outcome = decision.row === "skip" ? "skipped" : decision.row === "archive" ? "archived" : "reported";
  try {
    // One archived later than `at` counts as read before its archive (`schedule-list.ts`, in version 1.1.0 too): so a run
    // that waited, and was archived by hand meanwhile, is recorded with the time it was first read.
    const at = outcome === "skipped" && deps.waited !== null ? deps.waited.readAt : deps.now().toISOString();
    const record = { [RUN_RECORD_KEY]: { outcome, at } };
    await timedWrite(
      deps.time,
      deps.reads(paseo).deadline,
      () => paseo.agents.ref(event.agent.id).setMetadata(record),
      deps.paseoCallMs,
      "holds-back",
    );
  } catch (error) {
    return { kind: "not-marked", scheduleId: decision.scheduleId, error };
  }
  return { kind: "marked", decision };
}

/** The statuses a push answer has up to Paseo 0.21; a later Paseo may add one. */
const PUSH_STATUSES = ["sent", "deduplicated", "rate_limited", "suppressed"] as const;

const knownStatus = (status: unknown): status is (typeof PUSH_STATUSES)[number] =>
  (PUSH_STATUSES as readonly unknown[]).includes(status);

/** A push answer's status as a `PushResult`: one it knows as it is, any other as `unknown-status`. */
function pushStatus(status: unknown): PushResult {
  return knownStatus(status) ? { kind: status } : { kind: "unknown-status" };
}

/**
 * A marked report run's push, sent once when the run is still a report of `scheduleId` with push on;
 * never retried, never throws. Every answer of Paseo's counts as delivered, `suppressed` too.
 */
export async function pushReport(
  deps: RunWriteDeps,
  event: TurnAfter,
  paseo: PaseoCalls,
  scheduleId: string,
): Promise<PushResult> {
  const { now, cutOff } = await decideAgain(deps, event, paseo, "marked", scheduleId, PUSH);
  if (cutOff && deps.stopped()) return { kind: "stopped" };
  if (typeof now === "string") return { kind: "not-sent", reason: now };
  const { push } = now;
  if (push === null) return { kind: "off" };
  const runId = event.agent.id;
  try {
    const result = await timedWrite(
      deps.time,
      deps.reads(paseo).deadline,
      () => deps.host.notify({ ...push, key: `switchboard:run:${runId}`, open: { type: "agent", agentId: runId } }),
      deps.paseoCallMs,
      "late-push",
    );
    if (result === undefined) return { kind: "failed", error: paseoError.noNotifications() };
    return pushStatus(result.status);
  } catch (error) {
    return { kind: "failed", error };
  }
}

export type RunArchived =
  /** `decided` is the last check's decision the run was archived on. */
  | { kind: "archived"; decided: Extract<RunDecision, { row: "archive" }> }
  | { kind: "kept"; reason: KeptReason }
  /** The plugin's stop had begun: not archived. */
  | { kind: "stopped" }
  | { kind: "failed"; error: unknown };

/**
 * The last check and the archive of a marked silent run. The decision reads the run and the settings, the
 * timeline, then the run and the settings again, each up to the time limit for one Paseo call, and Paseo has
 * no lock on an agent: a change made after the last read of its kind is not seen (invariant SR3).
 */
export async function archiveRun(
  deps: RunWriteDeps,
  event: TurnAfter,
  paseo: PaseoCalls,
  scheduleId: string,
): Promise<RunArchived> {
  const { now, cutOff } = await decideAgain(deps, event, paseo, "marked", scheduleId, RUN_ARCHIVE);
  if (cutOff && deps.stopped()) return { kind: "stopped" };
  if (typeof now === "string") return { kind: "kept", reason: now };
  try {
    await timedWrite(
      deps.time,
      deps.reads(paseo).deadline,
      () => paseo.agents.ref(event.agent.id).archive(),
      deps.paseoCallMs,
      "decided-before",
    );
  } catch (error) {
    return { kind: "failed", error };
  }
  return { kind: "archived", decided: now };
}

/**
 * The archive of an archived run's workspace: the run decided on the agent and the settings as they are
 * now, the timeline as the last check read it and the list of open agents read after them, still "archive" for
 * the same schedule; then the workspace only when no open agent, the run included, is in it.
 */
export async function archiveRunWorkspace(
  deps: RunWriteDeps,
  event: TurnAfter,
  paseo: PaseoCalls,
  archived: Extract<RunArchived, { kind: "archived" }>,
): Promise<WorkspaceResult> {
  const { scheduleId } = archived.decided;
  const { now, cutOff } = await decideAgain(
    deps,
    event,
    paseo,
    { archived: archived.decided },
    scheduleId,
    WORKSPACE_ARCHIVE,
  );
  if (cutOff && deps.stopped()) return { kind: "stopped" };
  if (typeof now === "string") return { kind: "kept-decided", reason: now };
  const workspace = workspaceToArchive(now);
  if (workspace.kind !== "archive") return workspace;
  const { workspaceId } = workspace;
  try {
    const result = await timedWrite(
      deps.time,
      deps.reads(paseo).deadline,
      () => paseo.workspaces.ref(workspaceId).archive(),
      deps.paseoCallMs,
      "decided-before",
    );
    if (result.error) return { kind: "failed", workspaceId, error: paseoError.workspaceNotArchived() };
    return { kind: "archived", workspaceId };
  } catch (error) {
    return { kind: "failed", workspaceId, error };
  }
}

/**
 * What an archived run's decision says of its workspace: the workspace to archive when no open agent, the run
 * included, is in it, else how it fares instead.
 */
function workspaceToArchive(
  now: Archive,
):
  | { kind: "archive"; workspaceId: string }
  | Extract<WorkspaceResult, { kind: "none" | "kept-unknown" | "kept-shared" }> {
  const { workspaceId, open } = now;
  if (workspaceId === null) return { kind: "none" };
  if (open === null || !open.ok) return { kind: "kept-unknown", workspaceId };
  if (open.value.some((e) => e.agent.workspaceId === workspaceId)) return { kind: "kept-shared", workspaceId };
  return { kind: "archive", workspaceId };
}

// ---- stage 2 ----

const failed = (reason: DecisionReason, detail: LogText | null): Refusal => refuse(reason, detail);

/** The label on every agent a message started; its value is the sending project's ID. */
export const FROM_PROJECT_LABEL = "switchboard.from-project";

/** The fixed label on every agent a message started, for filtering by label: `switchboard=message`. */
const MESSAGE_LABEL = { switchboard: "message" } as const;

/** The ID of the agent `create` answered with; throws when the answer has none. */
function idOf(created: unknown): string {
  const id = (created as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || id === "") throw requestError.noAgentId();
  return id;
}

/**
 * Creates the agent for a message to `to`: idle, without a prompt, in the target project's root with the pair
 * rule's provider, model and mode. Neither the record nor the text is part of the create call: the record's MAC
 * binds the new agent's ID, known only after, and the text goes only to an agent placed in the target project. An
 * agent that appears after the time limit is archived.
 */
export async function createMessageAgent(
  ctx: RequestContext,
  to: unknown,
  messageSubject: string | null,
): Promise<({ ok: true; made: MadeAgent } | Refusal) & { targetProject: string | null }> {
  const decided = await decideMessage(ctx, to, { write: "create-agent" });
  if (!decided.ok) return decided;
  const { targetProject, rule } = decided;
  try {
    const late = (created: unknown) => archiveLate(ctx, idOf(created), requestText.lateAgent);
    const creating = timedWrite(
      ctx.time,
      ctx.deadline,
      () =>
        ctx.paseo.agents.create({
          cwd: decided.root,
          config: { provider: modelRef(rule.provider, rule.model), modeId: rule.mode },
          title: messageText.title(ctx.sender.projectName, messageSubject),
          labels: { [FROM_PROJECT_LABEL]: ctx.sender.projectId, ...MESSAGE_LABEL },
        }),
      ctx.limits.paseoCreateMs,
      late,
    );
    return { ok: true, made: { agentId: idOf(await creating), targetProject, rule }, targetProject };
  } catch (error) {
    return { ...failed("create-failed", detailText.error(error)), targetProject };
  }
}

/**
 * The clean-up of a message agent's create or send that completed after its time limit, when the request was
 * already refused: archives the agent and logs the outcome with `line`. Premise of archiving without a read: the
 * agent is one this request made and was refused.
 */
async function archiveLate(
  ctx: RequestContext,
  agentId: string,
  line: (agentId: string, outcome: LateOutcome) => LogText,
): Promise<void> {
  if (ctx.stopped()) {
    ctx.log(line(agentId, { kind: "stopped" }));
    return;
  }
  try {
    await timedWrite(
      ctx.time,
      undoing(ctx.time),
      () => ctx.paseo.agents.ref(agentId).archive(),
      ctx.limits.paseoCallMs,
      "takes-rights-away",
    );
    ctx.log(line(agentId, { kind: "archived" }));
  } catch (error) {
    ctx.log(line(agentId, { kind: "failed", error }));
  }
}

/** Writes the thread record, sealed for the agent the message created, into its metadata (`ThreadState.start`). */
export async function writeThreadRecord(ctx: RequestContext, to: unknown, made: MadeAgent): Promise<Refusal | null> {
  const decided = await decideMessage(ctx, to, { write: "write-record", made });
  if (!decided.ok) return decided;
  const thread = {
    fromAgent: ctx.sender.agentId,
    fromProject: ctx.sender.projectId,
    toProject: made.targetProject,
    created: decided.decisionTime.toISOString(),
  };
  const write: MetadataWrite = (patch) =>
    timedWrite(
      ctx.time,
      ctx.deadline,
      () => ctx.paseo.agents.ref(made.agentId).setMetadata(patch),
      ctx.limits.paseoCallMs,
      "counts-as-written",
    );
  try {
    await ctx.threads.start(made.agentId, thread, write);
    return null;
  } catch (error) {
    // Without its record the agent could never reply; it is not kept.
    return failed("record-failed", detailText.error(error));
  }
}

/**
 * Sends the framed text into the agent the message created, through Paseo's queue without a sending agent ID,
 * which never touches a pending permission. A send that completes after its time limit may have reached the agent
 * the caller then discards: it is archived again.
 */
export async function sendMessage(
  ctx: RequestContext,
  to: unknown,
  made: MadeAgent,
  text: string,
): Promise<Refusal | null> {
  const decided = await decideMessage(ctx, to, { write: "send-message", made });
  if (!decided.ok) return decided;
  const { agentId } = made;
  try {
    const prompt = messageText.prompt(
      ctx.sender.projectName,
      nonceFor(text),
      text,
      decided.rule.archiveWhenDone === true,
    );
    const late = () => archiveLate(ctx, agentId, requestText.lateSend);
    await timedWrite(
      ctx.time,
      ctx.deadline,
      () => ctx.paseo.agents.ref(agentId).send(prompt, { activeTurnBehavior: "queue" }),
      ctx.limits.paseoCallMs,
      late,
    );
    return null;
  } catch (error) {
    return failed("send-failed", detailText.error(error));
  }
}

/**
 * Archives an agent this message created but must not keep; the outcome for the log. Never throws. An agent that
 * holds its thread record loses it first: Paseo may open an archived agent again (a send that completes after its
 * time limit), and without the record it can never reply.
 */
export async function discardMessageAgent(
  ctx: RequestContext,
  agentId: string,
  recorded: boolean,
): Promise<LogText | null> {
  if (ctx.stopped()) return detailText.notArchivedAtStop(agentId);
  let removal: LogText | null = null;
  if (recorded) {
    try {
      await ctx.threads.remove((patch) =>
        timedWrite(
          ctx.time,
          undoing(ctx.time),
          () => ctx.paseo.agents.ref(agentId).setMetadata(patch),
          ctx.limits.paseoCallMs,
          "takes-rights-away",
        ),
      );
    } catch (error) {
      // The archive below still runs.
      removal = detailText.recordNotRemoved(agentId, error);
    }
    if (ctx.stopped()) return detailText.joined([removal, detailText.notArchivedAtStop(agentId)]);
  }
  try {
    await timedWrite(
      ctx.time,
      undoing(ctx.time),
      () => ctx.paseo.agents.ref(agentId).archive(),
      ctx.limits.paseoCallMs,
      "takes-rights-away",
    );
    return detailText.joined([removal, detailText.archived(agentId)]);
  } catch (error) {
    return detailText.joined([removal, detailText.notArchived(agentId, error)]);
  }
}

/**
 * Counts a reply before anything is sent: in the replying agent's thread record, sealed again for the same agent,
 * then in the part's own count, in one step (`ThreadState.countReply`). A failure after the count costs a reply but
 * can never let a sixth one through, and a record the agent puts back later counts for no more than the part's count.
 */
export async function countReply(
  ctx: RequestContext,
): Promise<
  { ok: true; counted: ThreadRecord; origin: AgentNow; thread: string } | (Refusal & { thread: string | null })
> {
  const decided = await decideReply(ctx, null);
  if (!decided.ok) return decided;
  const thread = ctx.sender.agentId;
  const write: MetadataWrite = (patch) =>
    timedWrite(
      ctx.time,
      ctx.deadline,
      () => ctx.paseo.agents.ref(thread).setMetadata(patch),
      ctx.limits.paseoCallMs,
      "stays-counted",
    );
  const result = await ctx.threads.countReply(thread, decided.record, write, () => ctx.clock());
  // Counted in memory even when the file write fails: then the reply is not sent, as after a failed send.
  if (!result.ok)
    return {
      ...failed(result.step === "record" ? "record-failed" : "thread-unrecorded", detailText.error(result.error)),
      thread,
    };
  return { ok: true, counted: result.counted, origin: decided.origin, thread };
}

/**
 * Sends a counted reply into the thread's origin agent, through Paseo's queue for non-agent senders, which waits for
 * the running turn to end and never touches an open permission. An origin agent archived or gone meanwhile gets
 * nothing: the reply is dropped (`dropped` says why). Paseo answers only once it has opened an agent whose process it had
 * ended, so the send gets the time a create gets. One without an answer by then, or whose connection to Paseo was lost
 * meanwhile, may still arrive, which is no refusal: `send-unclear` tells the replying agent not to send it again.
 */
export async function sendReply(
  ctx: RequestContext,
  counted: ThreadRecord,
  text: string,
): Promise<{ ok: true; dropped: "archived" | "unknown" | null } | Refusal> {
  const decided = await decideReply(ctx, counted);
  if (!decided.ok) return decided;
  if (decided.origin.state !== "open") return { ok: true, dropped: decided.origin.state };
  let began = false;
  try {
    await timedWrite(
      ctx.time,
      ctx.deadline,
      () => {
        began = true;
        return ctx.paseo.agents
          .ref(counted.fromAgent)
          .send(replyText.prompt(ctx.sender.projectName, ctx.sender.agentId, nonceFor(text), text), {
            activeTurnBehavior: "queue",
          });
      },
      ctx.limits.paseoCreateMs,
      "stays-counted",
    );
    return { ok: true, dropped: null };
  } catch (error) {
    // The reply stays counted either way.
    return failed(began && mayHaveWorked(error) ? "send-unclear" : "send-failed", detailText.error(error));
  }
}

export interface DoneWriteDeps extends DoneDecisionDeps {
  /** The plugin's lifetime, for the write's own time limit. */
  time: PartTime;
  /** Time limit for one Paseo call; a write over it counts as failed. */
  paseoCallMs: number;
}

export type DoneResult =
  | { kind: "kept"; decided: Extract<DoneDecision, { archive: false }> }
  | { kind: "archived" }
  | { kind: "failed"; error: unknown };

/** Archive when done: the message agent of `event` archived when `decideDone` says so now. Never throws. */
export async function archiveDone(deps: DoneWriteDeps, event: TurnAfter, paseo: PaseoCalls): Promise<DoneResult> {
  const decided = await decideDone(deps, event, paseo);
  if (!decided.archive) return { kind: "kept", decided };
  try {
    await timedWrite(
      deps.time,
      deps.reads(paseo).deadline,
      () => paseo.agents.ref(event.agent.id).archive(),
      deps.paseoCallMs,
      "decided-before",
    );
    return { kind: "archived" };
  } catch (error) {
    return { kind: "failed", error };
  }
}

// ---- stage 3 ----

/**
 * A schedule create: refused by its decision, or decided and run, with what Paseo's answer means. The prompt's length
 * once the body was checked, either way.
 */
export type ScheduleCreated = (
  | Refusal
  /** Paseo answered with the new schedule's ID. */
  | { ok: true; outcome: "created"; id: string }
  /** Paseo may have made the schedule, also later: `random` is the value of the create's mark. */
  | { ok: true; outcome: "unclear"; random: string; failure: LogText }
  /** No CLI ran, so Paseo makes nothing. */
  | { ok: true; outcome: "not-started"; failure: LogText }
) & { promptBytes: number | null };

/**
 * Runs `paseo schedule create` in the sender's own project root, and decides from its answer whether it created a
 * schedule: only an answer with a schedule ID counts. The name ends in a new mark, signed for the sender's project
 * with the requested expiry. Premise of building it after the decision: nothing is awaited between the decision and
 * the create. The prompt reaches the CLI only as the last argument, after `--` (`scheduleCreateArgv`).
 */
export async function createSchedule(ctx: RequestContext, fields: Record<string, unknown>): Promise<ScheduleCreated> {
  const decided = await decideSchedule(ctx, fields);
  if (!decided.ok) return decided;
  const { checked, root, decisionTime, promptBytes } = decided;
  const { mark, random } = newMark(
    ctx.secret,
    ctx.sender.projectId,
    new Date(decisionTime.getTime() + checked.expiryMs),
  );
  const argv = scheduleCreateArgv({
    cwd: root,
    cron: checked.cron,
    timeZone: checked.timeZone,
    provider: checked.provider,
    mode: checked.mode,
    expiryMs: checked.expiryMs,
    name: scheduleName(checked.name, checked.cron, mark),
    prompt: checked.prompt,
  });
  if (argv === null) return { ok: true, outcome: "not-started", failure: detailText.notBuilt, promptBytes };
  const result = await ctx.cli.run(argv, ctx.limits);
  if (!result.ok) {
    const failure = detailText.cli("create", result.why);
    // Only a CLI that never started leaves Paseo without the create; one stopped as the plugin stops may have reached it.
    if (result.why.kind === "not-started") return { ok: true, outcome: "not-started", failure, promptBytes };
    return { ok: true, outcome: "unclear", random, failure, promptBytes };
  }
  const id = (result.output as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !SCHEDULE_ID.test(id))
    return { ok: true, outcome: "unclear", random, failure: detailText.noScheduleId, promptBytes };
  return { ok: true, outcome: "created", id, promptBytes };
}

export type Deleted = { ok: true } | { ok: false; why: CliFailure };

/**
 * The part's one `paseo schedule delete`: one answer counts as deleted for every delete, Paseo's own
 * `{ status: "deleted" }`. Any other answer, also exit 0 with other JSON, did not delete as far as the part can tell
 * (fail closed). Only a schedule ID reaches the CLI.
 */
async function deleteInPaseo(cli: CliDeps, id: string): Promise<Deleted> {
  const argv = scheduleDeleteArgv(id);
  if (argv === null) return { ok: false, why: { kind: "unexpected-output" } };
  const result = await cli.cli.run(argv, cli.limits);
  if (!result.ok) return { ok: false, why: result.why };
  if ((result.output as { status?: unknown } | null)?.status !== "deleted")
    return { ok: false, why: { kind: "unexpected-output" } };
  return { ok: true };
}

/** `DELETE /schedules/<id>`: only an agent schedule of the sender's project, as Paseo's list shows it now, reaches the CLI. */
export async function deleteOwnSchedule(
  ctx: RequestContext,
  id: string,
): Promise<Refusal | { ok: true; deleted: Deleted }> {
  const decided = await decideDelete(ctx, id);
  if (!decided.ok) return decided;
  return { ok: true, deleted: await deleteInPaseo(ctx, decided.schedule.listed.id) };
}

/**
 * The owner's delete on the settings screen: only an agent schedule of any project, whether or not stage 3 is on for
 * it, as Paseo's list shows it now, and only while the part does the job, reaches the CLI. Premise of leaving the
 * project's rules out: the owner's own action needs no rule. `reads` and `cli` give each read and the CLI call what is
 * left of the screen's one time limit when it starts.
 */
export async function deleteOwnerSchedule(
  keys: BadgeKey,
  reads: Reads,
  active: (settings: Settings) => boolean,
  cli: () => CliDeps,
  id: string,
): Promise<OwnerDeleteRefusal | { ok: true; deleted: Deleted }> {
  const decided = await decideOwnerDelete(keys, reads, active, id);
  if (!decided.ok) return decided;
  return { ok: true, deleted: await deleteInPaseo(cli(), decided.schedule.listed.id) };
}

/**
 * The owner's push about the agent schedule `id`, once the create happened (premise), decided again right before it
 * is sent (`decidePush`): Turn Off (a document that no longer gives the job here), or the plugin's stop, while the
 * create ran sends none. Never retried, never throws.
 */
export async function tellOwnerOfSchedule(ctx: RequestContext, id: string): Promise<PushResult> {
  const decided = await decidePush(ctx);
  if (!decided.ok)
    return decided.reason === "plugin-stopped" ? { kind: "stopped" } : { kind: "refused", reason: decided.reason };
  try {
    const result = await timedWrite(
      ctx.time,
      ctx.deadline,
      () =>
        ctx.host.notify({
          ...schedulePushText(decided.language, ctx.sender.projectName),
          key: `switchboard:schedule:${id}`,
          data: { kind: SCHEDULE_PUSH_KIND },
        }),
      ctx.limits.paseoCallMs,
      "late-push",
    );
    if (result === undefined) return { kind: "failed", error: paseoError.noNotifications() };
    return pushStatus(result.status);
  } catch (error) {
    return { kind: "failed", error };
  }
}
