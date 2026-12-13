// Every write of the Switchboard part: each call that changes Paseo or reaches the owner (Switchboard's
// GLOSSARY "Write"). `test/sb-rules.test.ts` keeps them out of every other module. The reads the decisions
// make, the workspace protection's agent list included, go through `reads.ts`. Each write function calls its
// decision itself, immediately before its Paseo call, and nothing else is awaited between the decision's
// first read and the write; a caller hands in the event, never a decision. The decision is the one the
// flow's first decision used, called in full. When it refuses, the flow's existing behaviour holds: a run is
// kept, and the log line carries the reason word. Each stage adds its section.
//
// The writes and what decides each:
//
// Stage 1 (`decideRun`, reads: the run, the settings, for an agent schedule Paseo's schedule list, the
// run's timeline):
// - the run record (`markRun`): `decideRun` before the run record;
// - the push for a report (`pushReport`): `decideRun` after the run record, which must still say
//   "report" for the same schedule; the push text is the one it builds;
// - the archive of a silent run (`archiveRun`): `decideRun` after the run record, "archive" for the same
//   schedule (the last check);
// - the archive of its workspace (`archiveRunWorkspace`): `decideRun` after the run's archive, again
//   "archive" for the same schedule, then the list of open agents (workspace protection). Exception:
//   it reads the run and the settings again but not the timeline, and keeps the last check's timeline
//   read. Premise: the run is still archived. A closed, archived run's timeline cannot change, and
//   reading it makes Paseo reload the archived agent and rebuild its timeline from the provider's
//   history (turn IDs may differ, the provider may not replay it), which would keep every such workspace.
import type { PluginHost, PaseoCalls } from "../stop";
import { RUN_RECORD_KEY, decideRun, type KeptReason, type RunDecision, type RunDecisionDeps, type TurnAfter } from "./run-decision";
import { paseoError, type PushResult, type WorkspaceResult } from "./texts";
import { within } from "./within";

/**
 * What a write that completes after its time limit leaves to do: a clean-up run with what the call answered, or why
 * nothing is needed: it only keeps the part from acting (`holds-back`), the push arrives late and is never retried
 * (`late-push`), it was decided before the call (`decided-before`).
 */
type LateHandling<T> = ((completed: T) => Promise<void>) | ("holds-back" | "late-push" | "decided-before");

/**
 * Every timed Paseo write: `call`, failed with the time-limit error after `ms`, and its late handling. Paseo
 * cannot cancel a call; a clean-up runs once a call that lost to the limit completes. Detached, so it never
 * rejects: an unhandled rejection would end the daemon's plugin process.
 */
function timedWrite<T>(call: Promise<T>, ms: number, late: LateHandling<T>): Promise<T> {
  const result = within(call, ms);
  if (typeof late === "function") result.catch(() => call.then(late).catch(() => undefined));
  return result;
}

// ---- stage 1 ----

export interface RunWriteDeps extends RunDecisionDeps {
  /** The plugin's way to Paseo, for its notifications. */
  host: Pick<PluginHost, "notify">;
  now: () => Date;
  /** Time limit for one Paseo call; a write over it counts as failed. */
  paseoCallMs: number;
}

/** What became of a run at its run record. */
export type Marked =
  /** Rows 1 to 3: not a run to handle. */
  | { kind: "nothing" }
  /** A read failed; nothing done. */
  | { kind: "unread"; error: unknown }
  | { kind: "not-marked"; scheduleId: string; error: unknown }
  /** The run record is written; `decision` says what follows. */
  | { kind: "marked"; decision: Extract<RunDecision, { scheduleId: string }> };

/**
 * The run decided now, compared with the row a write after the run record needs: the decision when it
 * is still that row for `scheduleId`, otherwise why not.
 */
function changed(now: RunDecision, scheduleId: string, row: "archive"): Extract<RunDecision, { row: "archive" }> | KeptReason;
function changed(now: RunDecision, scheduleId: string, row: "report"): Extract<RunDecision, { row: "report" }> | KeptReason;
function changed(now: RunDecision, scheduleId: string, row: "archive" | "report"): RunDecision | KeptReason {
  if (now.row === "nothing" || now.row === "unread" || now.row === "skip") return now.reason;
  if (now.row !== row) return row === "archive" ? "not-silent" : "not-report";
  return now.scheduleId === scheduleId ? now : "schedule-changed";
}

/** Decides the run and writes its run record before any action. */
export async function markRun(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoCalls): Promise<Marked> {
  const decision = await decideRun(deps, event, paseo, "first");
  if (decision.row === "nothing") return { kind: "nothing" };
  if (decision.row === "unread") return { kind: "unread", error: decision.error };
  const outcome = decision.row === "skip" ? "skipped" : decision.row === "archive" ? "archived" : "reported";
  try {
    const record = { [RUN_RECORD_KEY]: { outcome, at: deps.now().toISOString() } };
    await timedWrite(paseo.agents.ref(event.agent.id).setMetadata(record), deps.paseoCallMs, "holds-back");
  } catch (error) {
    return { kind: "not-marked", scheduleId: decision.scheduleId, error };
  }
  return { kind: "marked", decision };
}

/**
 * A marked report run's push, sent once when the run is still a report of `scheduleId` with push on;
 * never retried, never throws. Every answer of Paseo's counts as delivered, `suppressed` too.
 */
/** The statuses a push answer has up to Paseo 0.21; a later Paseo may add one. */
const PUSH_STATUSES = ["sent", "deduplicated", "rate_limited", "suppressed"] as const;

const knownStatus = (status: unknown): status is (typeof PUSH_STATUSES)[number] => (PUSH_STATUSES as readonly unknown[]).includes(status);

/** A push answer's status as a `PushResult`: one it knows as it is, any other as `unknown-status`. */
function pushStatus(status: unknown): PushResult {
  return knownStatus(status) ? { kind: status } : { kind: "unknown-status" };
}

export async function pushReport(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoCalls, scheduleId: string): Promise<PushResult> {
  const now = changed(await decideRun(deps, event, paseo, "marked"), scheduleId, "report");
  if (typeof now === "string") return { kind: "not-sent", reason: now };
  if (now.push === null) return { kind: "off" };
  const runId = event.agent.id;
  try {
    const result = await timedWrite(
      deps.host.notify({ ...now.push, key: `switchboard:run:${runId}`, open: { type: "agent", agentId: runId } }),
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
  | { kind: "failed"; error: unknown };

/**
 * The last check and the archive of a marked silent run. The decision is three reads in a row (agent,
 * settings, timeline), each up to the time limit for one Paseo call, and Paseo has no lock on an
 * agent: a change to what an earlier read saw, made during a later read or after the timeline read
 * answered, is not seen. The run's window is from the moment this check begins to read until the
 * archive call.
 */
export async function archiveRun(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoCalls, scheduleId: string): Promise<RunArchived> {
  const now = changed(await decideRun(deps, event, paseo, "marked"), scheduleId, "archive");
  if (typeof now === "string") return { kind: "kept", reason: now };
  try {
    await timedWrite(paseo.agents.ref(event.agent.id).archive(), deps.paseoCallMs, "decided-before");
  } catch (error) {
    return { kind: "failed", error };
  }
  return { kind: "archived", decided: now };
}

/**
 * The archive of an archived run's workspace: the run decided again on the agent and the settings as
 * they are now and the timeline as the last check read it, still "archive" for the same schedule, then
 * the workspace only when no other non-archived agent is in it.
 */
export async function archiveRunWorkspace(
  deps: RunWriteDeps,
  event: TurnAfter,
  paseo: PaseoCalls,
  archived: Extract<RunArchived, { kind: "archived" }>,
): Promise<WorkspaceResult> {
  const { scheduleId } = archived.decided;
  const now = changed(await decideRun(deps, event, paseo, { archived: archived.decided }), scheduleId, "archive");
  if (typeof now === "string") return { kind: "kept-decided", reason: now };
  const { workspaceId } = now;
  if (workspaceId === null) return { kind: "none" };
  const runId = event.agent.id;
  const open = await deps.reads(paseo).openAgents(true);
  if (!open.ok) return { kind: "kept-unknown", workspaceId };
  if (open.value.some((e) => e.agent.workspaceId === workspaceId && e.agent.id !== runId)) return { kind: "kept-shared", workspaceId };
  try {
    const result = await timedWrite(paseo.workspaces.ref(workspaceId).archive(), deps.paseoCallMs, "decided-before");
    if (result.error) return { kind: "failed", workspaceId, error: paseoError.workspaceNotArchived() };
    return { kind: "archived", workspaceId };
  } catch (error) {
    return { kind: "failed", workspaceId, error };
  }
}
