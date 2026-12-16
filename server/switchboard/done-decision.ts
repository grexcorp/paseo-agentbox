// Stage 2's decision for archive when done (GLOSSARY "Archive when done"), on the `agent.turn.after`
// hook: the one decision of the archive of a message agent whose turn completed. The write calls it in
// full, immediately before its Paseo call. It reads the agent again and the settings last, and verifies the
// agent's record again with the secret held after that last read; the event's snapshot only keeps agents
// without a thread record from being read at all. While the part is inactive (Switchboard still does the job),
// it archives nothing.
import { pairRule, type Settings } from "../../shared/switchboard/settings";
import type { PaseoCalls } from "../stop";
import { THREAD_KEY, verifyThread } from "./keys";
import type { AgentNow, Reads } from "./reads";
import type { ThreadState } from "./thread-state";
import type { TurnAfter } from "./run-decision";

/**
 * Why an agent is not archived when done; fixed words for the log. `quiet` reasons are every agent's
 * normal case (no message agent, the switch off, the job still Switchboard's) and get no log line.
 */
export type DoneReason =
  | "outcome-not-completed"
  | "no-store"
  | "agent-gone"
  | "archived"
  | "busy"
  | "no-thread"
  | "not-done"
  | "switch-off"
  | "plugin-stopped"
  | "thread-elsewhere"
  | "settings-unknown"
  | "inactive"
  | "stage2-off"
  | "pair-not-allowed";

const QUIET: ReadonlySet<DoneReason> = new Set<DoneReason>([
  "outcome-not-completed",
  "no-store",
  "agent-gone",
  "archived",
  "no-thread",
  "not-done",
  "switch-off",
  "inactive",
]);

export type DoneDecision =
  | { archive: true }
  | { archive: false; reason: DoneReason; quiet: boolean }
  /** The agent, whose snapshot holds a thread record, could not be read again: it is kept. */
  | { archive: false; reason: "agent-unreadable"; quiet: false; error: unknown }
  /** The settings could not be read: it is kept, and the log line says why. */
  | { archive: false; reason: "settings-unreadable"; quiet: false; error: unknown };

export interface DoneDecisionDeps {
  /** Stage 2's reads with `paseo`, each under the time limit for one Paseo call. */
  reads(paseo: PaseoCalls): Reads;
  /** The secret thread records are sealed with, as the keys hold it now; null without them. */
  secret(): Buffer | null;
  /** The part's count of thread replies; null without it. */
  threads(): ThreadState | null;
  /** Whether the plugin has begun to stop. */
  stopped(): boolean;
  /** Whether the part does the job under `settings` (Switchboard does it while not). */
  active(settings: Settings): boolean;
}

const keep = (reason: DoneReason): DoneDecision => ({ archive: false, reason, quiet: QUIET.has(reason) });

/**
 * The thread record `now` holds for `agentId`, verified with the secret and taken as fresh as the count knows it,
 * done and placed in its target project; else why not. Null keys or count: `no-store`.
 */
function doneRecord(
  secret: Buffer | null,
  threads: ThreadState | null,
  agentId: string,
  now: Extract<AgentNow, { state: "open" }>,
): { fromProject: string; toProject: string } | DoneReason {
  if (secret === null || threads === null) return "no-store";
  const held = verifyThread(secret, agentId, now.metadata[THREAD_KEY]);
  if (held === null) return "no-thread";
  // A record the agent put back without `done` is still done once the part counted a reply that said so.
  const record = threads.fresh(secret, agentId, held);
  if (record.done !== true) return "not-done";
  if (now.project?.id !== record.toProject) return "thread-elsewhere";
  return record;
}

/**
 * Archive when done, decided now: the turn completed; the agent, read again, open, idle and holding a thread
 * record that verifies for it and, as fresh as the part knows it (`ThreadState.fresh`), is marked done by a reply, placed in the record's target project; then the
 * settings: valid, the part doing the job, stage 2 on, the record's pair allowed by its one rule, and that
 * rule's switch on. An agent whose snapshot in the event holds no verifying record (done or not) is left alone
 * without a read. Premise: a message agent's thread record is written before its message is sent, so before
 * its first turn, and is only ever removed after that; a snapshot taken at a turn's end has it. The snapshot
 * only holds back, it never decides an archive.
 */
export async function decideDone(deps: DoneDecisionDeps, event: TurnAfter, paseo: PaseoCalls): Promise<DoneDecision> {
  // Anything but `completed` counts, including outcome kinds a later Paseo adds.
  const kind: string = event.outcome.kind;
  if (kind !== "completed") return keep("outcome-not-completed");
  // The keys before the reads only hold back: an agent whose snapshot holds no record they verify is not read.
  const before = deps.secret();
  if (before === null || deps.threads() === null) return keep("no-store");
  const agentId = event.agent.id;
  if (verifyThread(before, agentId, event.agent.metadata?.[THREAD_KEY]) === null) return keep("no-thread");
  if (deps.stopped()) return keep("plugin-stopped");
  const reads = deps.reads(paseo);
  const now = await reads.agent(agentId);
  if (now.state === "unread") return { archive: false, reason: "agent-unreadable", quiet: false, error: now.error };
  if (now.state === "unknown") return keep("agent-gone");
  if (now.state === "archived") return keep("archived");
  // Paseo sets an agent idle before it reports the turn's end; anything else means a next turn (a message
  // queued behind this one) or an error, and archiving would end it. Premise of archiving after this read: no
  // next turn starts before the archive, one Paseo call later; accepted (GLOSSARY "Archive when done").
  if (now.agent.status !== "idle") return keep("busy");
  // Checked before the settings read, so an agent whose record says no costs no more read.
  const read = doneRecord(deps.secret(), deps.threads(), agentId, now);
  if (typeof read === "string") return keep(read);
  const settings = await reads.settings();
  if (deps.stopped()) return keep("plugin-stopped");
  if (settings.state === "unread") return { archive: false, reason: "settings-unreadable", quiet: false, error: settings.error };
  if (settings.state === "invalid") return keep("settings-unknown");
  // What decides is the record verified with the keys held after the last read: keys taken over while the reads ran
  // count, as in every other decision.
  const record = doneRecord(deps.secret(), deps.threads(), agentId, now);
  if (typeof record === "string") return keep(record);
  if (!deps.active(settings.values)) return keep("inactive");
  if (!settings.values.stage2Enabled) return keep("stage2-off");
  const rule = pairRule(settings.values, record.fromProject, record.toProject);
  if (rule === null) return keep("pair-not-allowed");
  if (rule.archiveWhenDone !== true) return keep("switch-off");
  return { archive: true };
}
