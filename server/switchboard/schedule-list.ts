// The schedule list's read (Switchboard's GLOSSARY "Schedule list"): every schedule Paseo's list shows, with its project and its
// last run. It only reads: one `paseo schedule ls --json`, the agent list back to 35 days, and the project list. No
// prompt reaches the answer: the plugin reads none.
import { paseoTime } from "../../shared/paseo-values";
import {
  RECENT_RUNS,
  RUNS_BACK_MS,
  type ScheduleAgent,
  type ScheduleListRow,
  type ScheduleRun,
} from "../../shared/switchboard/rpc";
import type { CliFailure } from "../paseo-cli";
import { withoutMark } from "./agent-schedules";
import { firstBy } from "../../shared/first-by";
import { MARK_IN_NAME, agentScheduleOf } from "./keys";
import type { Reads } from "./reads";
import { RUN_RECORD_KEY, runScheduleOf } from "./run-decision";
import { working } from "./threads";

type Entry = Extract<Awaited<ReturnType<Reads["recentAgents"]>>, { ok: true }>["value"][number];

/**
 * Whether a run Switchboard skipped was archived when it wrote the record at `at`: archived before it read the run, as
 * Paseo does with "Archive on finish" on. A run skipped for another reason and archived later is not, nor one whose
 * archive time (Paseo's) or record time (the plugin's own) cannot be read.
 */
function archivedBefore(archivedAt: string | null | undefined, at: unknown): boolean {
  if (typeof at !== "string") return false;
  const archived = paseoTime(archivedAt ?? null);
  const recorded = Date.parse(at);
  return archived !== null && Number.isFinite(recorded) && archived <= recorded;
}

/** A run's result: its run record's outcome (with whether it is archived), else what its agent does now; else null. */
function resultOf(agent: Entry["agent"]): ScheduleRun["result"] {
  const record = agent.metadata?.[RUN_RECORD_KEY] as { outcome?: unknown; at?: unknown } | undefined;
  if (record?.outcome === "reported") return "report";
  if (record?.outcome === "archived") return "nothing";
  if (record?.outcome === "skipped" && archivedBefore(agent.archivedAt, record.at)) return "unchecked";
  if (working(agent)) return "running";
  if (agent.status === "error") return "error";
  return null;
}

/**
 * Paseo's schedules at `now`, in its order. `secret` tells agent schedules by their marks (null: a mark can't be checked).
 * Not listed when `ls` fails; runs not read when the agent list cannot be read back far enough.
 */
export async function readScheduleList(
  reads: Reads,
  secret: Buffer | null,
  now: Date,
): Promise<{
  listed: boolean;
  runsRead: boolean;
  schedules: ScheduleListRow[];
  lsFailed: CliFailure | null;
  runsError: unknown;
}> {
  const [listed, agents, projects] = await Promise.all([
    reads.scheduleList(),
    reads.recentAgents(new Date(now.getTime() - RUNS_BACK_MS)),
    reads.projects(),
  ]);
  // One per row, so looked up through one map made once: Paseo's project list has no cap.
  const byId = firstBy(projects.ok ? projects.value : [], (p) => p.projectId);
  const nameOf = (id: string) => byId.get(id)?.projectDisplayName ?? null;
  // The newest runs of each schedule, at most `RECENT_RUNS` of them, and its newest silent run: the list comes newest first.
  const runs = new Map<string, Entry[]>();
  const lastSilentAt = new Map<string, string>();
  for (const entry of agents.ok ? agents.value : []) {
    const id = runScheduleOf(entry.agent);
    if (id === null) continue;
    const of = runs.get(id) ?? [];
    if (of.length < RECENT_RUNS) runs.set(id, [...of, entry]);
    if (!lastSilentAt.has(id) && resultOf(entry.agent) === "nothing") lastSilentAt.set(id, entry.agent.createdAt);
  }
  const runsError = agents.ok ? null : agents.error;
  if (!listed.ok) return { listed: false, runsRead: agents.ok, schedules: [], lsFailed: listed.why, runsError };
  const schedules = [...listed.rows.values()].map((row): ScheduleListRow => {
    const marked = secret === null ? null : agentScheduleOf(secret, row);
    // Without the secret a mark can't be checked: a name that carries one is neither an agent schedule nor the owner's.
    const agent: ScheduleAgent =
      marked !== null ? "yes" : secret === null && MARK_IN_NAME.test(row.name ?? "") ? "unchecked" : "no";
    const recent = runs.get(row.id) ?? [];
    const run = recent[0];
    const projectId = marked?.projectId ?? run?.project?.projectKey ?? null;
    return {
      id: row.id,
      name: row.name === null ? null : agent === "no" ? row.name : withoutMark(row.name),
      agent,
      project: projectId === null ? null : { id: projectId, name: nameOf(projectId) },
      cron: row.cron,
      timezone: row.timezone,
      everyMs: row.everyMs,
      status: row.status,
      nextRunAt: row.nextRunAt,
      recent: recent.map((entry) => resultOf(entry.agent)),
      lastSilentAt: lastSilentAt.get(row.id) ?? null,
      lastRun:
        run !== undefined
          ? { at: run.agent.createdAt, result: resultOf(run.agent) }
          : row.lastRunAt === null
            ? null
            : { at: row.lastRunAt, result: null },
    };
  });
  return { listed: true, runsRead: agents.ok, schedules, lsFailed: null, runsError };
}
