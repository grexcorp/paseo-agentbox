// Stage 1's decision: Switchboard's decision table for the `agent.turn.after` hook. The rows are checked in
// order and the first match decides. It is the one decision of every stage-1 write: the run record, the
// push, the archive of the run and the archive of its workspace each call it in full, immediately before
// their Paseo call (`writes.ts`). While the part is inactive (the job is turned off), it decides
// nothing, so no write after Turn Off (a document that no longer gives the job here) is made.
import type { PluginHookEvents } from "@getpaseo/plugin/server";
import { enabledSchedule, type Settings } from "../../shared/switchboard/settings";
import type { PaseoCalls } from "../stop";
import { isAgentSchedule } from "./agent-schedules";
import { isSilent, reportLine } from "./answer";
import type { FirstTurn, Listed, Read, Reads, SettingsNow } from "./reads";
import { pushText } from "./texts";

export type TurnAfter = PluginHookEvents["agent.turn.after"];

export const RUN_RECORD_KEY = "switchboard/handled";
export const SCHEDULE_LABEL = "paseo.schedule-id";
const PARENT_LABEL = "paseo.parent-agent-id";

type Snapshot = { background?: boolean; labels: Readonly<Record<string, string>> };

/** Whether Paseo's snapshot shows a background agent or a subagent: neither is a run (GLOSSARY "Run"). */
const backgroundOrSubagent = (snapshot: Snapshot) =>
  snapshot.background === true || snapshot.labels[PARENT_LABEL] !== undefined;

/**
 * The schedule ID of a run as Paseo's snapshot shows the agent (GLOSSARY "Run"): its `paseo.schedule-id`, unless it is
 * a background agent or a subagent or the label is blank; else null.
 */
export function runScheduleOf(snapshot: Snapshot): string | null {
  if (backgroundOrSubagent(snapshot)) return null;
  const id = snapshot.labels[SCHEDULE_LABEL];
  return id === undefined || id.trim() === "" ? null : id;
}

/** Why row 4 applies; fixed words for the log. */
export type SkipReason =
  | "outcome-failed"
  | "outcome-canceled"
  | "outcome-not-completed"
  | "pending-permission"
  | "busy"
  | "archived"
  | "opened-again"
  | "timeline-unreadable"
  | "more-than-one-turn"
  | "no-assistant-text";

/** Why rows 1 to 3 leave an agent alone, or the part is inactive; fixed words for the log. */
type NothingReason =
  | "background-or-subagent"
  | "agent-gone"
  | "no-schedule-label"
  | "settings-invalid"
  | "inactive"
  | "schedule-not-enabled"
  | "already-handled";

/** A read before row 4 that failed or ran over its time limit; fixed words for the log. */
type UnreadReason = "agent-unreadable" | "settings-unreadable" | "schedules-unreadable";

/**
 * Why a write after the run record does not happen: what the decision says now instead of the row the
 * write needs, for the same schedule. Fixed words for the log.
 */
export type KeptReason =
  NothingReason | UnreadReason | SkipReason | "background-work" | "not-silent" | "not-report" | "schedule-changed";

/** A silent run that waited for its background work to end, as it stood when the wait began. */
export interface Waited {
  /** The turn it waited after. */
  turnId: string | null;
  /** When somebody last wrote to it, as Paseo said then: another time since, and it is its owner's. */
  lastUserMessageAt: string | null;
  /** The plugin's own time right before it read the run that first time. */
  readAt: string;
  /** Whether it was already found at rest, or this decision is made at the end of a turn of its own. */
  rested: boolean;
}

/** The list of open agents (`Reads.openAgents`, background ones included), or why it was not read. */
type OpenAgents = Awaited<ReturnType<Reads["openAgents"]>>;

export type RunDecision =
  | { row: "nothing"; reason: NothingReason }
  /** The state is unknown, so nothing is done; `error` is what the read threw. */
  | { row: "unread"; reason: UnreadReason; error: unknown }
  | { row: "skip"; scheduleId: string; reason: SkipReason }
  /**
   * A silent run of which something still runs, or may start by itself (`rested`: nothing was seen to): archived later,
   * once that is over, as the archive would end it (invariant SR12).
   */
  | { row: "wait"; scheduleId: string; lastUserMessageAt: string | null; rested: boolean }
  /**
   * `turn` is the timeline read the row was decided on; `open` the list of open agents it was decided on, read last
   * for the archive of the workspace (stage `archived`, a run with a workspace) only, else null.
   */
  | { row: "archive"; scheduleId: string; workspaceId: string | null; turn: FirstTurn; open: OpenAgents | null }
  | { row: "report"; scheduleId: string; push: { title: string; body: string } | null };

/**
 * Where the run stands when it is decided: `first` before the run record; `marked` after this handler
 * wrote the run record itself, so row 3 is left out; `archived` after this handler archived the run
 * itself on the last check's decision, so row 4's check for an archived agent turns around (the run must
 * still be archived, `opened-again` otherwise), the timeline is not read again (the last check's read
 * stands for it), and the list of open agents is read for its workspace, last. A closed, archived run's timeline
 * cannot change, and Paseo answers a timeline read of an archived agent by reloading it in history
 * mode and rebuilding the timeline from the provider's history, with turn IDs that may differ, or not
 * at all.
 */
export type RunStage = "first" | "marked" | { archived: Extract<RunDecision, { row: "archive" }> };

export interface RunDecisionDeps {
  /** Stage 1's reads with `paseo`: each, Paseo's schedule list too, under the time limit for one Paseo call. */
  reads(paseo: PaseoCalls): Reads;
  /** The secret schedule marks are signed with, as the keys hold it now; null without them (no agent schedule then). */
  secret(): Buffer | null;
  /** Whether the part does the job under `settings` (not while the job is turned off). */
  active(settings: Settings): boolean;
  /** The wait of the run decided on; null for one that didn't wait. */
  waited: Waited | null;
  /** Whether the run is to be decided on the end of another of its turns than `event`, told of meanwhile. */
  overtaken(event: TurnAfter): boolean;
}

function hasRunRecord(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[RUN_RECORD_KEY] !== undefined && metadata[RUN_RECORD_KEY] !== null;
}

/**
 * The reads of a decision that may take long (Paseo's schedule list, the run's timeline, the list of its background
 * work, its workspace, the list of open agents), kept for its later rounds; the list of open agents is the last read, so no round
 * follows it.
 */
interface SlowReads {
  listed?: Listed;
  turn?: FirstTurn;
  daemons?: Read<number>;
  /** `counted`: whether the run's snapshot had a count as the workspace was read. */
  rests?: { counted: boolean; found: Read<boolean> };
  open?: OpenAgents;
}

/** A decision, or the read it needs next to go on. */
type Step = RunDecision | { need: "settings" | "list" | "timeline" | "background" | "open-agents" } | WorkspaceStep;
type WorkspaceStep = { need: "workspace"; workspaceId: string; counted: boolean };

/** The reads after which the run and the settings are read again. */
const SLOW: ReadonlySet<string> = new Set(["list", "timeline", "background", "workspace"]);

/**
 * Rows 1 to 6 for the run as it is now. The decision rests on the agent and the settings read after every
 * other read it makes but the list of open agents: it reads the agent, then the settings, and then, while the
 * rows need them, Paseo's schedule list (for a schedule the owner did not list in a project with settings for
 * schedules set by agents), the timeline and, for a silent run, what tells of its background work (`backgroundWork`; neither
 * for an archived run, see `RunStage`); after any of these it reads the agent and the settings again and decides on those,
 * with the slow reads it made. For an archived run's
 * workspace it then reads the list of open agents, last, in a round with no other slow read: the workspace's
 * archive rests on it most (another open agent in the workspace, the run opened again among them), so nothing is
 * read after it. So a change to the agent or the settings while a slow read is made is seen; what changes after
 * the last read of its kind is not (invariants SR3 and SR10). An agent Paseo answers for with another ID
 * counts as gone.
 */
export async function decideRun(
  deps: RunDecisionDeps,
  event: TurnAfter,
  paseo: PaseoCalls,
  stage: RunStage,
): Promise<RunDecision> {
  // Row 1: background agents and subagents are not runs.
  if (event.agent.background || event.agent.parentAgentId !== null)
    return { row: "nothing", reason: "background-or-subagent" };
  const reads = deps.reads(paseo);
  const slow: SlowReads = typeof stage === "string" ? {} : { turn: stage.archived.turn };
  // Each round reads the agent and, when the rows get that far, the settings. A round that had to read the schedule
  // list, the timeline, the list of background work or the workspace is followed by another; each of those is read once,
  // the workspace a second time at most, so the rounds end. The list of open agents is read only in a round that made no
  // other slow read, and the decision follows it without another read.
  for (;;) {
    const now = await reads.agent(event.agent.id);
    let settings: SettingsNow | undefined;
    let slowRead = false;
    for (;;) {
      const step = decideOn(deps, event, stage, now, settings, slow);
      if (!("need" in step)) {
        if (slowRead) break;
        return step;
      }
      if (step.need === "settings") settings = await reads.settings();
      else if (step.need === "list") slow.listed = await reads.scheduleList();
      else if (step.need === "timeline")
        slow.turn = await (deps.waited === null
          ? reads.firstTurn(event.agent.id, event.turnId)
          : reads.turnsSince(event.agent.id, deps.waited.turnId));
      else if (step.need === "background") slow.daemons = await reads.daemonsWork(event.agent.id);
      else if (step.need === "workspace")
        slow.rests = { counted: step.counted, found: await reads.workspaceRests(step.workspaceId) };
      else if (slowRead) break;
      else slow.open = await reads.openAgents(true);
      slowRead ||= SLOW.has(step.need);
    }
  }
}

/**
 * Whether something of the run itself runs in its background, or the read that tells. What Paseo's daemon does for it
 * (heartbeats, watches on a pull request) goes on without it and does not count: the snapshot names the heartbeats, only
 * the list the others, so it is read once the count holds more. The count never holds subagents and workflows, of which
 * only the state of the run's workspace tells. What can't be read counts as running. A snapshot without a count (another
 * provider's, or an older Claude Code's, which tells of none) says nothing of the work, so the workspace is asked then too,
 * and once more when a count has come since: Claude Code before 2.1.292 has one only from the first work on.
 */
function backgroundWork(
  agent: { workspaceId?: string; backgroundWork?: { count: number; heartbeatCount?: number } },
  { daemons, rests }: SlowReads,
): "none" | "runs" | { need: "background" } | WorkspaceStep {
  const { backgroundWork: work, workspaceId } = agent;
  if (work !== undefined && !(work.count <= (work.heartbeatCount ?? 0))) {
    if (daemons === undefined) return { need: "background" };
    if (!daemons.ok || !(work.count <= daemons.value)) return "runs";
  }
  if (workspaceId === undefined) return "none";
  const counted = work !== undefined;
  if (rests === undefined || (counted && !rests.counted)) return { need: "workspace", workspaceId, counted };
  return rests.found.ok && rests.found.value ? "none" : "runs";
}

/** Rows 1 to 6 on the reads given, or the read the rows need next. Makes no read itself. */
function decideOn(
  deps: RunDecisionDeps,
  event: TurnAfter,
  stage: RunStage,
  now: Awaited<ReturnType<Reads["agent"]>>,
  settings: SettingsNow | undefined,
  slow: SlowReads,
): Step {
  const nothing = (reason: NothingReason): RunDecision => ({ row: "nothing", reason });
  if (now.state === "unread") return { row: "unread", reason: "agent-unreadable", error: now.error };
  if (now.state === "unknown") return nothing("agent-gone");
  const snapshot = now.agent;
  if (backgroundOrSubagent(snapshot)) return nothing("background-or-subagent");

  // Row 2: only runs of enabled schedules.
  const scheduleId = snapshot.labels[SCHEDULE_LABEL];
  if (scheduleId === undefined) return nothing("no-schedule-label");
  if (settings === undefined) return { need: "settings" };
  if (settings.state === "unread") return { row: "unread", reason: "settings-unreadable", error: settings.error };
  if (settings.state === "invalid") return nothing("settings-invalid");
  if (!deps.active(settings.values)) return nothing("inactive");
  // A schedule the owner did not list is enabled as an agent schedule of the run's project while Paseo's list, read
  // for this case only, shows it with its mark, whatever the project allows now: tidying up gives no new rights. Only a
  // project with settings for schedules set by agents can have one (they are created only while it allows them, and its
  // settings are removed only once Paseo lists none still running), so no other run costs a list read.
  const projectId = now.project?.id;
  // Asked anew at every call: this makes no read, and every read is followed by another call, so the decision verifies
  // the mark with the secret held after its last read (keys changed meanwhile count).
  const secret = deps.secret();
  let agentSchedule = false;
  if (
    enabledSchedule(settings.values, scheduleId) === null &&
    projectId !== undefined &&
    Object.hasOwn(settings.values.agentSchedules, projectId) &&
    secret !== null
  ) {
    if (slow.listed === undefined) return { need: "list" };
    // A run that waits waits on until the list tells whether its schedule still is.
    if (!slow.listed.ok && deps.waited !== null)
      return { row: "unread", reason: "schedules-unreadable", error: slow.listed.why };
    // False when the list cannot be read.
    agentSchedule = slow.listed.ok && isAgentSchedule(secret, slow.listed.rows, scheduleId, projectId);
  }
  const schedule = enabledSchedule(settings.values, scheduleId, agentSchedule ? new Set([scheduleId]) : undefined);
  if (!schedule) return nothing("schedule-not-enabled");

  // Row 3: every run is handled at most once, also one Switchboard marked. Premise of leaving it out after the run
  // record: this handler wrote the run record itself (another writer replacing it within the same moment is accepted).
  if (stage === "first" && (hasRunRecord(event.agent.metadata) || hasRunRecord(now.metadata)))
    return nothing("already-handled");

  // Row 4: anything but a plain, finished first turn is left to the owner.
  const skip = (reason: SkipReason): RunDecision => ({ row: "skip", scheduleId, reason });
  // Anything but `completed` counts, including outcome kinds a later Paseo adds.
  const kind: string = event.outcome.kind;
  if (kind !== "completed") {
    return skip(
      kind === "failed" ? "outcome-failed" : kind === "canceled" ? "outcome-canceled" : "outcome-not-completed",
    );
  }
  if (snapshot.pendingPermissions.length > 0) return skip("pending-permission");
  if (typeof stage === "string" && now.state === "archived") return skip("archived");
  const { waited } = deps;
  const lastUserMessageAt = snapshot.lastUserMessageAt ?? null;
  const wait = (rested: boolean): RunDecision => ({ row: "wait", scheduleId, lastUserMessageAt, rested });
  // Whoever wrote to it meanwhile has it, whatever turn of its own came after.
  if (waited !== null && lastUserMessageAt !== waited.lastUserMessageAt) return skip("more-than-one-turn");
  // Paseo sets an agent idle before it reports the turn's end, so one at work is in its next turn: for a message queued
  // behind this one, which the timeline shows only once the provider took it. Not `error`: Paseo ends a completed turn so
  // when it could not save the chat's history, and its answer stands.
  // One that waited begins its next turn by itself, and that turn's end decides.
  if (typeof stage === "string" && (snapshot.status === "running" || snapshot.status === "initializing"))
    return waited === null ? skip("busy") : wait(false);
  // For `archived`, the timeline is not read again, which holds only while the run is still archived: one opened
  // again is left to the owner, its workspace too.
  if (typeof stage !== "string" && now.state === "open") return skip("opened-again");
  if (slow.turn === undefined) return { need: "timeline" };
  const turn = slow.turn;
  if (turn.kind === "unreadable") return waited === null ? skip("timeline-unreadable") : wait(false);
  if (turn.kind === "more-than-one-turn") return skip("more-than-one-turn");
  if (turn.answer === null) return skip("no-assistant-text");

  // Rows 5 and 6.
  if (isSilent(turn.answer)) {
    if (deps.overtaken(event)) return wait(false);
    if (typeof stage === "string") {
      // Another turn ended since the one decided on: how, only the hook tells, which may still be on its way.
      if (waited !== null && snapshot.lastSettledTurnId !== event.turnId) return wait(false);
      const work = backgroundWork(snapshot, slow);
      if (work === "runs") return wait(false);
      if (work !== "none") return work;
      // Claude may begin a turn of its own a moment after the work has ended.
      if (waited?.rested === false) return wait(true);
    }
    const workspaceId = snapshot.workspaceId ?? null;
    if (typeof stage === "string" || workspaceId === null)
      return { row: "archive", scheduleId, workspaceId, turn, open: null };
    if (slow.open === undefined) return { need: "open-agents" };
    return { row: "archive", scheduleId, workspaceId, turn, open: slow.open };
  }
  // What it says by itself after a silent answer is its owner's to read.
  if (waited !== null) return skip("more-than-one-turn");
  const push = schedule.push
    ? pushText(settings.values.pushLanguage, now.project?.name ?? null, reportLine(turn.answer))
    : null;
  return { row: "report", scheduleId, push };
}
