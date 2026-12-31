// Every read the Switchboard part makes of Paseo: an agent, the agent list, the project list, the providers,
// a run's first turn, the settings and Paseo's schedule list. Each read has its time limit inside;
// Paseo has no way to cancel a call, so a late result is ignored. `test/sb-rules.test.ts` keeps these
// reads out of every other module of the part. Paseo is reached only through `PaseoCalls` and its CLI
// only through the part's one `PaseoCli`. The module is created once with the part's limits; a caller
// whose reads share one deadline (the turn handler, an RPC) or have other limits (stage 1's schedule list)
// hands in a `ReadTime`: a read begun after its deadline fails closed without calling Paseo.
import type { PluginSettings } from "@getpaseo/plugin/server";
import { boundText } from "../../shared/outside-text";
import { paseoTime } from "../../shared/paseo-values";
import type { Lists } from "../../shared/switchboard/rpc";
import type { Settings, settingsDefinition } from "../../shared/switchboard/settings";
import { isDaemons, workspaceRests } from "../agent-reopen";
import type { Deadline } from "../deadline";
import { openAgents, type AgentEntry } from "../open-agents";
import { pagedList } from "../paged-list";
import { SCHEDULE_ID, scheduleListArgv, type CliFailure, type PaseoCli } from "../paseo-cli";
import type { PaseoCalls } from "../stop";
import type { ListedSchedule } from "./agent-schedules";
import { ANSWER_MAX, isSilent } from "./answer";
import type { Limits } from "./limits";
import { agentListError } from "./texts";
import { limitWithin, within, type PartTime } from "./within";

type SettingsDocument = PluginSettings<typeof settingsDefinition.schema>;
type Found = NonNullable<Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["refresh"]>>>;
type TimelinePage = Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["timeline"]["refetch"]>>;
/** One project of Paseo's project list. */
export type PaseoProject = Awaited<ReturnType<PaseoCalls["projects"]["list"]>>["projects"][number];

/** The time limits of reads: the deadline they share, and each call's own limit within what is left of it. */
export interface ReadTime {
  /**
   * The deadline the reads share, from the plugin's lifetime (`deadline(Infinity)` for none): a read begun after it
   * fails closed, without a call.
   */
  deadline: Deadline;
  /** For one Paseo call, a settings read included. */
  paseoMs: number;
  /** For one CLI call. */
  cliMs: number;
}

/** An agent as Paseo has it now, with the project of its placement (null without one) and its metadata. */
interface Placed {
  project: { id: string; name: string } | null;
  metadata: Readonly<Record<string, unknown>>;
  /** Paseo's snapshot of the agent. */
  agent: Found["agent"];
}

/** How Paseo has an agent now: not at all, archived, or open. */
export type AgentNow = { state: "unknown" } | ({ state: "archived" } & Placed) | ({ state: "open" } & Placed);

/** A read's answer: its value, or not read (failed or over the time limit) with the error. */
export type Read<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** The settings as saved: valid with their values, invalid, or not read (failed or over the time limit). */
export type SettingsNow =
  { state: "ready"; values: Settings } | { state: "invalid" } | { state: "unread"; error: unknown };

/** What the timeline says about a run's first turn. */
export type FirstTurn =
  | { kind: "unreadable" }
  | { kind: "more-than-one-turn" }
  /**
   * `answer` is the text of the turn's last assistant message, whatever it holds (a blank one is a
   * report, not a reason to look further back), cut to its first `ANSWER_MAX` code units (`boundText`), or null
   * when the turn has no assistant message.
   */
  | { kind: "one-turn"; answer: string | null };

/** Paseo's schedule list by ID, or why it could not be read. */
export type Listed = { ok: true; rows: ReadonlyMap<string, ListedSchedule> } | { ok: false; why: CliFailure };

/** The reads, with one Paseo API and one `ReadTime`. None rejects for a Paseo call that fails or runs late. */
export interface Reads {
  /** The deadline of the reads (`ReadTime`): a write the decision on them makes begins only while it has not passed. */
  readonly deadline: Deadline;
  /**
   * The one lookup of an agent: of a run in stage 1, of the sender when a request is identified and in
   * every decision before a write, of a send's recipient and of a reply's origin agent. Only the agent
   * with exactly `agentId` counts; the project ID is the placement's `projectKey`. Unread when it
   * cannot tell in time.
   */
  agent(agentId: string): Promise<AgentNow | { state: "unread"; error: unknown }>;
  /**
   * Every non-archived agent of the host that Paseo lists (`openAgents`), page by page, each page under the limit for
   * one Paseo call. With `includeBackground`, background agents too. Paseo lists no agent without a
   * placement and none of its internal helper agents, which it creates without a workspace
   * (`test/switchboard/harness.ts` names the Paseo source). Not read when the list cannot be read completely.
   */
  openAgents(includeBackground: boolean): Promise<Read<AgentEntry[]>>;
  /**
   * Every agent Paseo lists, archived ones included and background ones not, created at or after `since`,
   * newest first: the list sorted by creation time, read page by page until a page reaches back before
   * `since` (`test/switchboard/harness.ts` names the Paseo source). Not read when the list cannot be read that far.
   */
  recentAgents(since: Date): Promise<Read<AgentEntry[]>>;
  /** Paseo's project list as it answers. */
  projects(): Promise<Read<PaseoProject[]>>;
  /**
   * The project ID of the workspace with exactly `workspaceId`, or null when Paseo does not know it; the
   * same ID an agent's placement names (`test/switchboard/harness.ts` names the Paseo source).
   */
  workspaceProject(workspaceId: string): Promise<Read<string | null>>;
  /**
   * The project and provider lists for the settings screen, read at once, so that the screen offers
   * what the request path sees. Not read when either fails.
   */
  lists(): Promise<Read<Lists>>;
  /**
   * The latest whole turn of `agentId`, as the `agent.turn.after` hook documents, checked to be the
   * agent's only turn and the one the event is about (`turnId`). Anything unclear counts against
   * archiving; a read that fails or exceeds the time limit counts as unreadable. Never rejects.
   */
  firstTurn(agentId: string, turnId: string | null): Promise<FirstTurn>;
  /**
   * As `firstTurn`, for a run that waited for its background work to end after the turn `turnId`: the turns it began by
   * itself since, each on the notice that some of that work has ended, belong to it. The answer is silent only when every
   * one of them and the turn `turnId` was silent or said nothing; else it is the last that is not. Any other turn after
   * `turnId`, one of its own that another agent wrote into, more of its own than `WOKEN_TURNS`, or a message without a
   * turn ID that is not silent (nobody can tell whether it ended a turn) counts as more than one turn. Never rejects.
   */
  turnsSince(agentId: string, turnId: string | null): Promise<FirstTurn>;
  /**
   * How many items of the agent's background work are Paseo's daemon's own (`isDaemons`) and not the agent's. Not read
   * when Paseo has no list or doesn't answer in time.
   */
  daemonsWork(agentId: string): Promise<Read<number>>;
  /** Whether nothing runs in the workspace that no agent's snapshot names, such as a subagent (`workspaceRests`). */
  workspaceRests(workspaceId: string): Promise<Read<boolean>>;
  /** The settings as saved, unread told apart from invalid. Never rejects. */
  settings(): Promise<SettingsNow>;
  /** Paseo's schedule list from one `paseo schedule ls --json` (`readListed`). Never rejects. */
  scheduleList(): Promise<Listed>;
}

export interface ReadsModule {
  /** The reads with `paseo`, under the part's limits unless `time` says otherwise. */
  on(paseo: PaseoCalls, time?: ReadTime): Reads;
  /** The settings as saved, under the part's limit for one Paseo call; for a caller without a Paseo API. */
  settings(): Promise<SettingsNow>;
}

export interface ReadsDeps {
  /** The messages document as registered through the part's `PluginHost`. */
  settings: SettingsDocument;
  /** The one runner of Paseo's CLI. */
  cli: PaseoCli;
  limits: Pick<Limits, "paseoCallMs" | "cliMs" | "cliMaxBufferBytes">;
  /** The plugin's lifetime, for the deadline of reads that share none. */
  time: PartTime;
}

/**
 * One Paseo call under `time`: begun only while its deadline has not passed, limited to `paseoMs` within what is left
 * of it.
 */
const paseoCall = <T>(time: ReadTime, call: () => Promise<T>): Promise<T> =>
  within(time.deadline.run(time.paseoMs, call));

/** `work`'s value, or its error as not read. */
async function read<T>(work: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

/** The most turns a run began by itself that are read back (`Reads.turnsSince`). */
const WOKEN_TURNS = 20;

/** Rows of a timeline page. */
type Rows = Pick<TimelinePage, "entries">;

/**
 * The turns `page` holds, by ID, and its rows of no turn. Paseo pages by turn, but a row without a turn ID, such as one
 * another plugin adds or a history built anew, joins the turns around it to one page (0.23.0, `continuesTimelineTurn`).
 * Such rows before the first with an ID belong to its turn: a prompt begins one. Without any ID the page is one turn.
 */
function turnsIn({ entries }: TimelinePage): { turns: Map<string | undefined, TimelinePage["entries"]>; loose: Rows } {
  const turns = new Map<string | undefined, TimelinePage["entries"]>();
  const first = entries.findIndex((entry) => entry.turnId !== undefined);
  const id = entries[first]?.turnId;
  turns.set(id, first === -1 ? entries : entries.slice(0, first));
  for (const entry of entries) {
    if (entry.turnId === undefined) continue;
    const rows = turns.get(entry.turnId);
    if (rows) rows.push(entry);
    else turns.set(entry.turnId, [entry]);
  }
  return { turns, loose: { entries: entries.filter((entry) => entry.turnId === undefined) } };
}

/** Whether `answer` is something a run's owner is to read (`isSilent`). */
const isNews = (answer: string | null): answer is string => answer !== null && !isSilent(answer);

/**
 * Whether `rows`, a whole turn, are one Claude began by itself as something in its background ended: Paseo begins such a
 * turn with the notice of it (0.23.0, `agent/providers/claude/task-notification-tool-call.js`). A turn cut by its page
 * shows no beginning, so it is none; nor is one another agent wrote into, which `lastUserMessageAt` does not tell.
 */
const wokenTurn = ({ entries }: Rows): boolean => {
  const calls = entries.map(({ item }) => (item.type === "tool_call" ? item.name : null));
  return calls[0] === "task_notification" && !calls.includes("agent_message");
};

/** The text of a turn's last assistant message (`FirstTurn`). */
function answerIn({ entries }: Rows): string | null {
  let answer: string | null = null;
  for (const entry of entries) {
    // Bounded before anything reads it: an agent writes it, and nothing else bounds it.
    if (entry.item.type === "assistant_message") answer = boundText(entry.item.text, ANSWER_MAX);
  }
  return answer;
}

/** Whether an entry of `page` names another turn than `turnId`. */
const ofAnotherTurn = ({ entries }: TimelinePage, turnId: string | null): boolean =>
  turnId !== null && entries.some((e) => e.turnId !== undefined && e.turnId !== turnId);

export function createReads(deps: ReadsDeps): ReadsModule {
  const plain: ReadTime = {
    deadline: deps.time.deadline(Infinity),
    paseoMs: deps.limits.paseoCallMs,
    cliMs: deps.limits.cliMs,
  };

  async function settings(time: ReadTime): Promise<SettingsNow> {
    let state: Awaited<ReturnType<SettingsDocument["read"]>>;
    try {
      state = await paseoCall(time, () => deps.settings.read());
    } catch (error) {
      return { state: "unread", error };
    }
    // Only the read counts as unread; an answer that cannot be looked at throws to the caller.
    return state.status === "ready" ? { state: "ready", values: state.values } : { state: "invalid" };
  }

  function on(paseo: PaseoCalls, time: ReadTime = plain): Reads {
    return {
      deadline: time.deadline,

      async agent(agentId) {
        const got = await read(() => paseoCall(time, () => paseo.agents.ref(agentId).refresh()));
        if (!got.ok) return { state: "unread", error: got.error };
        const found = got.value;
        // Paseo also resolves ID prefixes and titles; only the exact agent counts.
        if (!found || found.agent.id !== agentId) return { state: "unknown" };
        const projectId = found.project?.projectKey;
        const placed: Placed = {
          project:
            !found.project || typeof projectId !== "string" || projectId === ""
              ? null
              : { id: projectId, name: found.project.projectName },
          metadata: found.agent.metadata ?? {},
          agent: found.agent,
        };
        return found.agent.archivedAt != null ? { state: "archived", ...placed } : { state: "open", ...placed };
      },

      openAgents: (includeBackground) =>
        read(async () => {
          const entries = await openAgents(paseo, includeBackground, (call) => paseoCall(time, call));
          if (entries === null) throw agentListError.incomplete();
          return entries;
        }),

      recentAgents: (since) =>
        read(async () => {
          // An agent whose creation time cannot be read counts as older than `since`, so the read stops at it.
          const after = (e: AgentEntry) => (paseoTime(e.agent.createdAt) ?? -Infinity) >= since.getTime();
          const entries = await pagedList(
            (page) =>
              paseoCall(time, () =>
                paseo.agents.list({
                  filter: { includeArchived: true },
                  sort: [{ key: "created_at", direction: "desc" }],
                  page,
                }),
              ),
            (page) => !page.every(after),
          );
          if (entries === null) throw agentListError.incomplete();
          return entries.filter(after);
        }),

      projects: () => read(async () => (await paseoCall(time, () => paseo.projects.list())).projects),

      workspaceProject: (workspaceId) =>
        read(async () => {
          const found = await paseoCall(time, () => paseo.workspaces.ref(workspaceId).refresh());
          return found && found.id === workspaceId && typeof found.projectId === "string" && found.projectId !== ""
            ? found.projectId
            : null;
        }),

      lists: () =>
        read(async () => {
          const [{ projects }, { entries }] = await Promise.all([
            paseoCall(time, () => paseo.projects.list()),
            paseoCall(time, () => paseo.providers.snapshot()),
          ]);
          return {
            projects: projects
              .map((p) => ({ projectId: p.projectId, name: p.projectDisplayName, rootPath: p.projectRootPath }))
              .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId)),
            providers: entries
              .filter((entry) => entry.enabled !== false)
              .map((entry) => ({
                provider: entry.provider,
                label: entry.label ?? entry.provider,
                models: (entry.models ?? []).map((m) => ({
                  id: m.id,
                  label: m.label,
                  isDefault: m.isDefault === true,
                })),
                modes: (entry.modes ?? []).map((m) => ({ id: m.id, label: m.label })),
              })),
          };
        }),

      async firstTurn(agentId, turnId) {
        const { timeline } = paseo.agents.ref(agentId);
        let page: TimelinePage;
        let first: TimelinePage | null = null;
        try {
          page = await paseoCall(time, () =>
            timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" }),
          );
          // Paseo cuts a page at 200 entries or 512 KiB, also within a turn (`TIMELINE_PAGE_BUDGET`, 0.23.0): then the
          // chat's first entry says whether the latest turn began it.
          if (!page.error && page.hasOlder)
            first = await paseoCall(time, () =>
              timeline.refetch({ direction: "after", limit: 1, projection: "projected" }),
            );
        } catch {
          return { kind: "unreadable" };
        }
        if (page.error || first?.error) return { kind: "unreadable" };
        // Anything before the latest turn means the run has more than one.
        if (first !== null) {
          const latest = page.entries.at(-1)?.turnId;
          if (latest === undefined || first.entries[0]?.turnId !== latest) return { kind: "more-than-one-turn" };
        }
        // A turn other than the event's: the event's turn is gone or another one took its place.
        if (ofAnotherTurn(page, turnId)) return { kind: "more-than-one-turn" };
        return { kind: "one-turn", answer: answerIn(page) };
      },

      async turnsSince(agentId, turnId) {
        const { timeline } = paseo.agents.ref(agentId);
        let cursor: TimelinePage["startCursor"] = null;
        let silent: string | null = null;
        let own = 0;
        let readBack = false;
        for (let read = 0; read <= WOKEN_TURNS; read++) {
          let page: TimelinePage;
          const from = cursor === null ? { direction: "tail" as const } : { direction: "before" as const, cursor };
          try {
            page = await paseoCall(time, () =>
              timeline.refetch({ ...from, limit: 1, wholeTurns: true, projection: "projected" }),
            );
          } catch {
            return { kind: "unreadable" };
          }
          // Not the page before the last one: the history changed since.
          if (page.error || (cursor !== null && (page.reset || page.staleCursor))) return { kind: "unreadable" };
          const { turns, loose } = turnsIn(page);
          // Nobody can tell whether a message without a turn ID was the last of its turn.
          if (loose.entries.some((entry) => isNews(answerIn({ entries: [entry] }))))
            return { kind: "more-than-one-turn" };
          const atStart = !page.hasOlder;
          for (const [index, [id, entries]] of [...turns].entries()) {
            // Without an ID to go by, the turn waited after is the chat's first.
            const after = turnId !== null && id !== undefined ? id === turnId : atStart && index === 0;
            if (!after && (!wokenTurn({ entries }) || ++own > WOKEN_TURNS)) return { kind: "more-than-one-turn" };
            // Silent, or nothing said, whatever else Claude did: another turn may still have said something else.
            const answer = answerIn({ entries });
            if (isNews(answer)) return { kind: "one-turn", answer };
            silent ??= answer;
            // A late row of that turn may stand after own ones: it is read back to its answer.
            if (after && (answer !== null || atStart)) readBack = true;
          }
          if (readBack) return { kind: "one-turn", answer: silent };
          if (atStart || page.startCursor === null) break;
          cursor = page.startCursor;
        }
        return { kind: "more-than-one-turn" };
      },

      daemonsWork: (agentId) =>
        read(async () => {
          const items = await paseoCall(time, () => paseo.agents.ref(agentId).backgroundWork.list());
          return items.filter(isDaemons).length;
        }),

      workspaceRests: (workspaceId) =>
        read(async () => workspaceRests(await paseoCall(time, () => paseo.workspaces.ref(workspaceId).refresh()))),

      settings: () => settings(time),

      scheduleList: () => {
        let cliMs: number;
        try {
          cliMs = limitWithin(time.deadline, time.cliMs);
        } catch {
          // Begun after the deadline: no CLI runs.
          return Promise.resolve({ ok: false, why: { kind: "timed-out", ms: 0 } });
        }
        return readListed(deps.cli, { cliMs, cliMaxBufferBytes: deps.limits.cliMaxBufferBytes });
      },
    };
  }

  return { on, settings: () => settings(plain) };
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const CRON_CADENCE = /^cron:(.+?)(?: \(([^()]+)\))?$/;
/** An interval cadence as Paseo's CLI prints it (`formatDurationMs`): hours, minutes and seconds, at least one. */
const EVERY_CADENCE = /^every:(?=\d)(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;

/** The interval of `cadence` in milliseconds, or null when it is no interval cadence. */
function everyMsOf(cadence: string): number | null {
  const every = EVERY_CADENCE.exec(cadence);
  if (every === null) return null;
  const [hours, minutes, seconds] = [every[1], every[2], every[3]].map((n) => Number(n ?? 0)) as [
    number,
    number,
    number,
  ];
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

function listedRow(value: unknown): ListedSchedule | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !SCHEDULE_ID.test(row.id)) return null;
  const cadence = text(row.cadence) ?? "";
  const cron = CRON_CADENCE.exec(cadence);
  return {
    id: row.id,
    name: text(row.name),
    cron: cron?.[1] ?? null,
    timezone: cron?.[2] ?? null,
    everyMs: everyMsOf(cadence),
    status: text(row.status),
    nextRunAt: text(row.nextRunAt),
    lastRunAt: text(row.lastRunAt),
  };
}

/**
 * Paseo's schedules from one `paseo schedule ls --json`, by ID; a row without a schedule ID is left
 * out. Output that is not a list fails. Paseo's list is not paged: one answer holds every schedule.
 * The one function that runs this CLI command and decides whether it succeeded.
 */
async function readListed(cli: PaseoCli, limits: Pick<Limits, "cliMs" | "cliMaxBufferBytes">): Promise<Listed> {
  const result = await cli.run(scheduleListArgv(), limits);
  if (!result.ok) return { ok: false, why: result.why };
  if (!Array.isArray(result.output)) return { ok: false, why: { kind: "unexpected-output" } };
  const rows = new Map<string, ListedSchedule>();
  for (const value of result.output) {
    const row = listedRow(value);
    if (row !== null) rows.set(row.id, row);
  }
  return { ok: true, rows };
}
