// The agent schedules as Paseo has them (Switchboard's tickets #115, #129). The part keeps no file about them: an
// agent schedule is a schedule in `paseo schedule ls --json` whose name ends in a mark only the part can make,
// naming the project it was signed for: a random value and the requested expiry signed with the secret over that
// project. It belongs to the project its mark names. The mark is built and checked in `keys.ts`; this module reads
// Paseo's list with it. The cap, `GET /schedules`, deletes, the settings screen and stage 1 read the list each time
// (`reads.ts`). Only schedule IDs reach the CLI, and never anything an agent sent. Deletes are writes, in
// `writes.ts`.
import type { CliLimits, CliResult, PaseoArgv } from "../paseo-cli";
import { agentScheduleOf, MARK_IN_NAME, type MarkedSchedule } from "./keys";
import { oneLine, type ListedForAgent } from "./texts";

/** One row of `paseo schedule ls --json`, reduced to what the part uses. Never a prompt. */
export interface ListedSchedule {
  id: string;
  name: string | null;
  /**
   * The cron expression of the cadence (`cron:0 9 * * *` or `cron:0 9 * * * (Etc/GMT-1)`) without
   * the `cron:` prefix and the time zone; null for any other cadence.
   */
  cron: string | null;
  timezone: string | null;
  /** The interval of an interval cadence (`every:1h30m`), in milliseconds; null for any other cadence. */
  everyMs: number | null;
  status: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

/** The part's one runner of Paseo's CLI, as a write uses it: arguments only its builders make. */
export interface CliRunner {
  run(argv: PaseoArgv, limits: CliLimits): Promise<CliResult>;
}

/** What a CLI call started now needs: the part's one runner and its limits. */
export interface CliDeps {
  cli: CliRunner;
  limits: CliLimits;
}

/** A schedule whose mark verifies: Paseo's row, the project the mark names, its random value and its expiry. */
export type AgentSchedule = MarkedSchedule<ListedSchedule>;

/**
 * The name a schedule an agent created gets in Paseo: "Switchboard: " and the agent's name on one
 * line, or the cron expression when it gave none, then " #" and the create's mark. Never the prompt's
 * start: names are listed back to agents, prompts never are, and prompt text goes to no argument but
 * the last. Paseo trims a name at both ends and stores it otherwise as given; this one begins and
 * ends in visible characters, so the mark arrives whole.
 */
export function scheduleName(name: string | null, cron: string, mark: string): string {
  const own = name === null ? "" : oneLine(name);
  return `Switchboard: ${own === "" ? cron : own} #${mark}`;
}

/** A schedule's name as agents and the settings page see it: without the mark at its end. */
export function withoutMark(name: string): string {
  return name.replace(MARK_IN_NAME, "");
}

/** The agent schedules among `rows` that Paseo has not completed, of every project, in Paseo's order. */
export function everyAgentSchedule(secret: Buffer, rows: ReadonlyMap<string, ListedSchedule>): AgentSchedule[] {
  const marked: AgentSchedule[] = [];
  for (const row of rows.values()) {
    if (row.status === "completed") continue;
    const schedule = agentScheduleOf(secret, row);
    if (schedule !== null) marked.push(schedule);
  }
  return marked;
}

/** The agent schedules of `projectId` among `rows`, in Paseo's order. Completed schedules do not count. */
export function agentSchedulesOf(
  secret: Buffer,
  rows: ReadonlyMap<string, ListedSchedule>,
  projectId: string,
): AgentSchedule[] {
  return everyAgentSchedule(secret, rows).filter((schedule) => schedule.projectId === projectId);
}

/**
 * What both lists show of an agent schedule, to agents and on the settings screen: Paseo's ID, name
 * (without the mark), cron, time zone and next run, and the expiry from the mark. Built from fixed
 * fields only, so no prompt can be among them.
 */
export function scheduleRow(schedule: AgentSchedule): ListedForAgent {
  const { listed } = schedule;
  return {
    id: listed.id,
    name: listed.name === null ? null : withoutMark(listed.name),
    cron: listed.cron,
    timezone: listed.timezone,
    nextRunAt: listed.nextRunAt,
    expiresAt: schedule.expiresAt,
  };
}

/**
 * Whether `scheduleId` is an agent schedule of `projectId` in Paseo's list `rows`: shown with a mark that
 * names that project and verifies (also once completed, so the run of its last turn is still its own).
 */
export function isAgentSchedule(
  secret: Buffer,
  rows: ReadonlyMap<string, ListedSchedule>,
  scheduleId: string,
  projectId: string,
): boolean {
  const row = rows.get(scheduleId);
  return row !== undefined && agentScheduleOf(secret, row)?.projectId === projectId;
}

/**
 * The creates with an unclear outcome (no answer in time, no usable ID, an error exit after which
 * Paseo may still create), in memory only. Each counts toward its project's cap until its window ends
 * or Paseo's list shows a schedule with its mark, whichever comes first; after that, the list alone
 * counts. A restart forgets them.
 */
export interface UnclearCreates {
  /** A create of `projectId` whose mark carried `random`, counted until `until` (ms on the part's clock). */
  add(projectId: string, random: string, until: number): void;
  /** How many of `projectId`'s unclear creates count at `now` that the list does not show (`listed`: their random values). */
  count(projectId: string, now: Date, listed: ReadonlySet<string>): number;
}

export function createUnclearCreates(): UnclearCreates {
  let entries: Array<{ projectId: string; random: string; until: number }> = [];
  const prune = (now: number) => {
    entries = entries.filter((entry) => entry.until > now);
  };
  return {
    add(projectId, random, until) {
      entries.push({ projectId, random, until });
    },
    count(projectId, now, listed) {
      prune(now.getTime());
      return entries.filter((entry) => entry.projectId === projectId && !listed.has(entry.random)).length;
    },
  };
}
