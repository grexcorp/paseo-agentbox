import type { JobRead } from "./sb-job-reads";
import {
  RECENT_RUNS,
  RUNS_BACK_DAYS,
  RUNS_BACK_MS,
  type ScheduleAgent,
  type ScheduleListRow,
  type schedulesRpc,
  type JobStatus,
} from "../shared/switchboard/rpc";
import { enabledEntry, scheduleEntries, type ScheduleEntry, type Settings } from "../shared/switchboard/settings";
import type { z } from "zod";
import { timeOfDay } from "./clock";
import { listOf } from "./count";
import { paseoTime } from "../shared/paseo-values";
import { phaseView } from "./sb-phase";
import type { Known } from "./known";
import type { PillWord } from "./ui-texts";

/*
 * What the Scheduled runs tab shows (client/sb-runs-screen.tsx), without React: Switchboard's schedule list ported
 * (its `client/draft.ts`), in the plugin's look: one list with each schedule once. Per schedule Paseo lists: its name and
 * project, its rhythm in words, its last run and result or that it has none yet, whether it is tidied up, and in the
 * opened row its next run, who set it up and its push. What needs a look stands first, with what to do as its quiet line:
 * the questions about silent, about Archive on finish and about a failed run, and the schedules set to tidy up here that
 * Paseo no longer has. Never a prompt or a run's answer: the list carries none.
 */

/** Paseo's schedule list as the part reads it (`agentbox.sb.schedules`). */
export type ScheduleList = z.output<typeof schedulesRpc.output>;

/** The sentence a schedule's prompt needs, so a run with nothing new answers silent and is archived. */
const SENTENCE = "If there is nothing new since the last run, reply with only the word silent.";

/** Every text of the tab, in one place. */
export const RUNS_TEXTS = {
  intro: "Runs with nothing new go to the archive. For runs with news, you get a push.",
  info:
    "A run with nothing new is archived together with its workspace when no other agent works there. A worktree Paseo " +
    "made for the run goes with it, as when you archive it yourself; your project's files stay as they are. Schedules " +
    "set by agents are tidied up as long as Paseo lists them, also once their project no longer allows new ones.",
  sentence: SENTENCE,
  copy: "Copy the Sentence",
  copied: "Copied",
  notCopied: "Could not copy; select the sentence instead.",
  unreadSettings:
    "The settings of scheduled runs can't be read right now. Read them again; if that does not help, the plugin log says why.",
  reload: "Reload",
  noProject: "None",
  unreadSummary: "Paseo's schedules can't be read",
  unlisted: "Paseo's schedule list can't be read right now; the plugin log says why.",
  runsUnread: "The runs can't be read right now, so projects and results are missing; the plugin log says why.",
  none: "Paseo lists no schedules.",
  /** What the list's head counts; a count of none is left out (`summaryClaim`). */
  tidied: (n: number) => `${n} tidied up`,
  waiting: (n: number) => `${n} ${n === 1 ? "waits" : "wait"} for first run`,
  looks: (n: number) => `${n} ${n === 1 ? "needs" : "need"} a look`,
  listTitle: "Schedules in Paseo",
  tidy: {
    /** Once over the switches; each is read with its schedule's name. */
    word: "Tidy up",
    owner: (name: string) => `Tidy up ${name}`,
    agent: (name: string) => `Tidy up ${name}, always on for a schedule set up by an agent`,
  },
  pushLabel: "Push for reports",
  byAgent: "set up by an agent",
  notRun: "no run yet",
  lastRun: (when: string) => `last run ${when}`,
  lastRunResult: (when: string, result: string) => `last run ${when}: ${result}`,
  result: {
    report: "report",
    nothing: "nothing new",
    running: "running",
    error: "failed",
    unchecked: "archived before it was read",
  },
  ago: {
    minutes: (n: number) => `${n} min ago`,
    hours: (n: number) => `${n} h ago`,
    days: (n: number) => (n === 1 ? "1 day ago" : `${n} days ago`),
  },
  inTime: {
    minutes: (n: number) => `in ${n} min`,
    hours: (n: number) => `in ${n} h`,
    days: (n: number) => (n === 1 ? "in 1 day" : `in ${n} days`),
  },
  facts: {
    schedule: "Schedule",
    nextRun: "Next run",
    project: "Project",
    setUpBy: "Set up by",
    firstRun: "First run",
    remind: "Before its first run",
    push: "Push for reports",
    sentence: "The sentence",
  },
  next: { due: "due now", paused: "paused in Paseo", finished: "finished", unknown: "not known" },
  you: "You, in Paseo",
  /** A schedule whose name carries a mark the plugin could not check. */
  unchecked: "Can't be told now: the plugin's private folder can't be used, so its mark can't be checked.",
  byAgentOf: (project: string | null) =>
    `${project === null ? "An agent" : `An agent of ${project}`}. Delete it in Connections.`,
  firstRun: "No push comes for a failed run; this tab shows it.",
  remind: 'Add the sentence for silent runs to its prompt, and turn off "Archive on finish" for it in Paseo.',
  pushOn: "On: a push for each run with news. It never shows what the run wrote.",
  pushOff: "Off: no push; its runs are tidied up either way.",
  look: {
    pill: "Needs a look",
    /** The second line of a schedule that needs a look: what to do, in at most 80 characters (L27). */
    advice: {
      silent: "Always had news: does its prompt have the sentence for silent runs?",
      error: "The last run failed; open it in Paseo to see why",
      archive: 'Archived before it was read: turn off "Archive on finish" in Paseo',
      gone: "Set to tidy up here, but Paseo no longer has it",
    },
    silent: `The last ${RECENT_RUNS} runs all had news. If one had nothing new, add the sentence for silent runs to its prompt.`,
    error: "The last run failed. Open it in Paseo to see why.",
    archive:
      'Paseo archived the last run before it was read. Is "Archive on finish" still on for this schedule in Paseo? Turn it off.',
    goneTitle: "A schedule that is gone",
    goneText: (id: string) => `Set to tidy up here, but Paseo no longer has it (ID ${id}). Remove only clears it here.`,
    remove: "Remove",
    hide: "Hide Question",
    confirmHint: `Hides this question until a later run is silent, for ${RUNS_BACK_DAYS} days at most.`,
  },
  steps: {
    label: "How to Set Up a Schedule",
    lines: [
      "Add this sentence to the schedule's prompt:",
      'In Paseo, open the schedule and turn off "Archive on finish".',
      'Turn on "Tidy up" in the schedule\'s row below.',
    ],
    silentNote: "Only a run whose answer starts with the word silent is archived.",
    archiveNote: "Otherwise Paseo archives every run itself, also those with news, and you get no push.",
  },
} as const;

// ---- the rhythm in words ----------------------------------------------------------------------------------

/** The whole numbers `field` lists within `min` to `max`, ranges "a-b" only with `ranges`; null for anything else. */
function numbersOf(field: string, min: number, max: number, ranges = false): number[] | null {
  const numbers: number[] = [];
  for (const part of field.split(",")) {
    const range = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(part);
    if (range === null || (range[2] !== undefined && !ranges)) return null;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    if (from < min || to > max || from > to) return null;
    for (let n = from; n <= to; n++) numbers.push(n);
  }
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/**
 * The step of "*" (1) or "*\/N" when it divides `cycle`, else null: cron starts a step again at each hour or day, so
 * any other step is no even rhythm.
 */
function stepOf(field: string, cycle: number): number | null {
  if (field === "*") return 1;
  const step = /^\*\/(\d{1,2})$/.exec(field);
  const n = step === null ? 0 : Number(step[1]);
  return n === 0 || cycle % n !== 0 ? null : n;
}

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
/** The day names by cron's day number, Sunday 0. */
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const every = (count: number, one: string, many: string) => (count === 1 ? `every ${one}` : `every ${count} ${many}`);

/** The words for one of the common cron shapes, and whether they name a time of day, or only its minute; null for any other expression. */
function cronShape(
  cron: string,
  time: (hour: number, minute: number) => string,
): { words: string; timed: boolean | "minute" } | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  if (month !== "*") return null;
  const minuteStep = stepOf(minute, 60);
  const hourStep = stepOf(hour, 24);
  if (dom === "*" && dow === "*") {
    if (minuteStep !== null && hour === "*") return { words: every(minuteStep, "minute", "minutes"), timed: false };
    if (minute === "0" && hourStep !== null && hourStep > 1)
      return { words: every(hourStep, "hour", "hours"), timed: false };
  }
  const minutes = numbersOf(minute, 0, 59);
  if (minutes === null || minutes.length !== 1) return null;
  const mm = String(minutes[0]).padStart(2, "0");
  if (hour === "*" && dom === "*" && dow === "*") return { words: `every hour at :${mm}`, timed: "minute" };
  const minute0 = minutes[0]!;
  const hours = numbersOf(hour, 0, 23);
  if (hours === null) return null;
  const times = listOf(hours.map((h) => time(h, minute0)));
  if (dom === "*") {
    if (dow === "*") return { words: `daily at ${times}`, timed: true };
    // 7 is Sunday as well as 0.
    const days = numbersOf(dow, 0, 7, true)?.map((d) => d % 7);
    if (days === undefined) return null;
    const set = new Set(days);
    const is = (...want: number[]) => set.size === want.length && want.every((d) => set.has(d));
    if (set.size === 7) return { words: `daily at ${times}`, timed: true };
    if (is(1, 2, 3, 4, 5)) return { words: `on weekdays at ${times}`, timed: true };
    if (is(0, 6)) return { words: `on weekends at ${times}`, timed: true };
    const named = WEEK_ORDER.filter((d) => set.has(d)).map((d) => DAYS[d]);
    return { words: `on ${listOf(named)} at ${times}`, timed: true };
  }
  if (dow !== "*") return null;
  const days = numbersOf(dom, 1, 31);
  if (days === null) return null;
  if (days.length === 1) return { words: `monthly on day ${days[0]} at ${times}`, timed: true };
  return { words: `on days ${listOf(days.map(String))} of each month at ${times}`, timed: true };
}

/** An interval in whole hours, else whole minutes, else seconds. */
function everyInWords(everyMs: number): string {
  if (everyMs % 3_600_000 === 0) return every(everyMs / 3_600_000, "hour", "hours");
  if (everyMs % 60_000 === 0) return every(everyMs / 60_000, "minute", "minutes");
  return every(Math.round(everyMs / 1000), "second", "seconds");
}

/** The minute the clocks of `zone` show at `at`, or null for a zone the device does not know. */
function minuteIn(zone: string, at: Date): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, minute: "numeric" }).format(at);
  } catch {
    return null;
  }
}

/**
 * A schedule's rhythm in words, or null when Paseo's list gives none the tab can tell. A rhythm at a time of day, and
 * any other cron expression, names the schedule's time zone (UTC without one) unless it is `deviceZone`.
 * An hourly one at a minute does where the clocks of the two show another minute at `now`.
 */
export function cadenceInWords(
  row: Pick<ScheduleListRow, "cron" | "timezone" | "everyMs">,
  deviceZone: string,
  time: (hour: number, minute: number) => string = timeOfDay,
  now: Date = new Date(),
): string | null {
  if (row.everyMs !== null) return everyInWords(row.everyMs);
  if (row.cron === null) return null;
  const shape = cronShape(row.cron, time) ?? { words: `cron ${row.cron}`, timed: true };
  const zone = row.timezone ?? "UTC";
  if (zone === deviceZone || !shape.timed) return shape.words;
  if (shape.timed === "minute" && minuteIn(zone, now) === minuteIn(deviceZone, now)) return shape.words;
  return `${shape.words} (${zone})`;
}

// ---- a run's times ---------------------------------------------------------------------------------------------

/** A span of `ms` (none when negative) in whole minutes below an hour, whole hours below a day, else whole days. */
function spanOf(ms: number): { unit: "minutes" | "hours" | "days"; count: number } {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return { unit: "minutes", count: minutes };
  if (minutes < 24 * 60) return { unit: "hours", count: Math.floor(minutes / 60) };
  return { unit: "days", count: Math.floor(minutes / (24 * 60)) };
}

/** How long before `now` the time `at` (in milliseconds) was, the same in every list ("3 h ago"): a run's, a thread's. */
export function agoText(at: number, now: Date): string {
  const { unit, count } = spanOf(now.getTime() - at);
  return RUNS_TEXTS.ago[unit](count);
}

/** `text` with each middle dot held to the words before it by a space no line breaks at: no line starts with one. */
export const dotsHeld = (text: string): string => text.replaceAll(" · ", "\u00a0· ");

/** A schedule's last run: how long ago (not known when Paseo's time cannot be read) and its result, or no run yet; null while the runs could not be read. */
function lastRunText(lastRun: ScheduleListRow["lastRun"], runsRead: boolean, now: Date): string | null {
  if (lastRun === null) return runsRead ? RUNS_TEXTS.notRun : null;
  const at = paseoTime(lastRun.at);
  const when = at === null ? RUNS_TEXTS.next.unknown : agoText(at, now);
  return lastRun.result === null
    ? RUNS_TEXTS.lastRun(when)
    : RUNS_TEXTS.lastRunResult(when, RUNS_TEXTS.result[lastRun.result]);
}

/** A schedule's next run, due once its time has come, paused or finished as Paseo's status says, or not known. */
function nextRunText(row: ScheduleListRow, now: Date): string {
  if (row.status === "paused") return RUNS_TEXTS.next.paused;
  if (row.status === "completed") return RUNS_TEXTS.next.finished;
  const at = paseoTime(row.nextRunAt);
  if (at === null) return RUNS_TEXTS.next.unknown;
  const ms = at - now.getTime();
  if (ms <= 0) return RUNS_TEXTS.next.due;
  const { unit, count } = spanOf(ms);
  return RUNS_TEXTS.inTime[unit](count);
}

// ---- the decisions -------------------------------------------------------------------------------------------

/** Who set a schedule up: an agent (its tab leads to Connections, where it is deleted), the owner, or not known. */
function setUpBy(agent: ScheduleAgent, project: RunProject | null): { text: string; jump: boolean } {
  switch (agent) {
    case "yes":
      return { text: RUNS_TEXTS.byAgentOf(project?.name ?? null), jump: true };
    case "no":
      return { text: RUNS_TEXTS.you, jump: false };
    case "unchecked":
      return { text: RUNS_TEXTS.unchecked, jump: false };
    default:
      return agent satisfies never;
  }
}

/**
 * The messages document as the tab's decisions read it: its `values`, and its schedule entries by ID, made once per view
 * (`runsDoc`), so a decision per schedule Paseo lists looks its entry up instead of walking the document's schedules.
 */
export interface RunsDoc {
  values: Settings;
  entries: ReadonlyMap<string, ScheduleEntry>;
}

/** The document `values` for the tab's decisions, its schedule entries by ID made once (`scheduleEntries`). */
export function runsDoc(values: Settings): RunsDoc {
  return { values, entries: scheduleEntries(values) };
}

/**
 * Whether the schedule of `row` is tidied up: the owner switched it on, or it is an agent schedule, whatever its project
 * allows now. One whose mark could not be checked is tidied up only as the owner's: the part does not tell it either.
 */
export function scheduleEnabled(doc: RunsDoc, row: Pick<ScheduleListRow, "id" | "agent">): boolean {
  return row.agent === "yes" || doc.entries.has(row.id);
}

/** Whether the push of schedule `scheduleId` is on: as its entry says, else on (an agent schedule without one). */
export const pushOn = (doc: RunsDoc, scheduleId: string): boolean =>
  enabledEntry(doc.entries, scheduleId)?.push ?? true;

/**
 * Whether the owner's Hide Question for `row` still holds at `now`: the runs the list reads reach back to it, and none
 * of them that started later was silent. Before those runs, whether one was silent cannot be told.
 */
function silentConfirmed({ values }: RunsDoc, row: ScheduleListRow, now: Date): boolean {
  if (!Object.hasOwn(values.silentConfirmed, row.id)) return false;
  // The answer keeps the last run's time as Paseo wrote it (`confirmSilent`).
  const confirmed = paseoTime(values.silentConfirmed[row.id]!);
  if (confirmed === null || confirmed < now.getTime() - RUNS_BACK_MS) return false;
  // A silent run whose time cannot be read counts as none after the answer.
  const silent = paseoTime(row.lastSilentAt);
  return silent === null || silent <= confirmed;
}

type DoubtKind = "archive" | "error" | "silent";

/** What the tab asks about schedule `row` while it is tidied up under `values`, at `now`, or null. */
function doubtOf(row: ScheduleListRow, doc: RunsDoc, now: Date): DoubtKind | null {
  if (!scheduleEnabled(doc, row)) return null;
  const { recent } = row;
  if (recent[0] === "unchecked") return "archive";
  if (recent[0] === "error") return "error";
  if (recent.length < RECENT_RUNS || recent.some((result) => result !== "report")) return null;
  return silentConfirmed(doc, row, now) ? null : "silent";
}

/**
 * A question about schedule `row` while it is tidied up, from the results of its newest runs, or null: archived before
 * it was read asks whether "Archive on finish" is still on; a failed last run says so; all five newest runs reported
 * asks whether its prompt tells the agent to answer silent, unless the owner hid that question and it still holds at
 * `now`. `confirm`: the tab offers Hide Question.
 */
export function scheduleDoubt(
  row: ScheduleListRow,
  doc: RunsDoc,
  now: Date,
): { kind: DoubtKind; text: string; confirm: boolean } | null {
  const kind = doubtOf(row, doc, now);
  return kind === null ? null : { kind, text: RUNS_TEXTS.look[kind], confirm: kind === "silent" };
}

/**
 * Whether schedule `row` has never run, as far as the list can tell: the list read its runs (`runsRead`; without them
 * no run shows), it has none, and Paseo neither paused nor finished it (no run is due then). The one home of "waits for
 * its first run": nothing Tidy up changes counts, so a schedule that has run never waits again (unlike Switchboard,
 * which waited for a run after Tidy up was switched on).
 */
export function neverRan(row: ScheduleListRow, runsRead: boolean): boolean {
  return runsRead && row.lastRun === null && row.status !== "paused" && row.status !== "completed";
}

/** Whether tidied up schedule `row` waits for its first run: it is tidied up and has never run (`neverRan`). */
export function scheduleWaiting(row: ScheduleListRow, doc: RunsDoc, runsRead: boolean): boolean {
  return scheduleEnabled(doc, row) && neverRan(row, runsRead);
}

/**
 * What a schedule that waits for its first run and has no question at `now` says, or null: that a failed run sends no
 * push, and for the owner's own schedule the two steps in Paseo to do before it runs (an agent writes its own
 * schedule's prompt).
 */
export function waitingView(
  row: ScheduleListRow,
  doc: RunsDoc,
  runsRead: boolean,
  now: Date,
): { text: string; remind: string | null } | null {
  if (!scheduleWaiting(row, doc, runsRead) || doubtOf(row, doc, now) !== null) return null;
  return { text: RUNS_TEXTS.firstRun, remind: row.agent === "no" ? RUNS_TEXTS.remind : null };
}

/** The enabled schedule IDs (`enabled`) that Paseo's list (`listed`) does not show, once each, in order, none blank. */
export function unlistedIds(enabled: readonly string[], listed: readonly { id: string }[]): string[] {
  const shown = new Set(listed.map((row) => row.id));
  return [...new Set(enabled.filter((id) => id.trim() !== "" && !shown.has(id)))];
}

/** Paseo's schedules with those the tab has a question about at `now` first, otherwise in Paseo's order. */
export function doubtsFirst<Row extends ScheduleListRow>(doc: RunsDoc, rows: readonly Row[], now: Date): Row[] {
  const doubted = (row: Row) => doubtOf(row, doc, now) !== null;
  return [...rows.filter(doubted), ...rows.filter((row) => !doubted(row))];
}

// ---- the tab --------------------------------------------------------------------------------------------------

/** A project as a row names it: its ID (for its mark) and its name, else its ID. */
export interface RunProject {
  id: string;
  name: string;
}

/** One schedule of Paseo's list. */
export interface RunRow {
  id: string;
  agent: boolean;
  /** Its name, else its ID. */
  name: string;
  /** Its project, whose mark stands before the row; null without one. */
  project: RunProject | null;
  /** The row's second line while nothing about it needs a look: its project, its rhythm, its last run and whether an agent set it up. */
  hint: string;
  /** The switch: an agent's schedule is always tidied up and cannot be switched. */
  tidy: { on: boolean; label: string; locked: boolean };
  more: {
    nextRun: string;
    project: RunProject | null;
    /** Who set it up; an agent's leads to the Connections tab, where it is deleted. */
    setUpBy: { text: string; jump: boolean };
    firstRun: string | null;
    remind: string | null;
    /** Its push, while it is tidied up. */
    push: { on: boolean; text: string } | null;
  };
}

/** What needs a look about a schedule, or one set to tidy up here that Paseo no longer has. */
export type LookRow =
  | {
      key: string;
      kind: DoubtKind;
      scheduleId: string;
      title: string;
      project: RunProject | null;
      /** The row's second line. */
      advice: string;
      text: string;
      /** The question about silent: Copy the Sentence and Hide Question, which keeps the start of its newest run. */
      silent: { lastRunAt: string } | null;
    }
  | {
      key: string;
      kind: "gone";
      scheduleId: string;
      title: string;
      project: null;
      advice: string;
      text: string;
      silent: null;
    };

/** One row of the tab's one list: a schedule Paseo lists, with what needs a look about it, or one that is gone. */
export type RunEntry = { run: RunRow; look: LookRow | null } | { run: null; look: LookRow };

export interface RunsView {
  /** Whether the phase lets the tab change the document (`phaseView`); else it shows what it reads and offers no change. */
  active: boolean;
  /**
   * The job's phase's one sentence, the same as in every tab (`phaseView`), which offers Open in Messages: while this
   * plugin does not do the job, or while the job's status can't be read; null once done, or while it is still read.
   */
  phase: string | null;
  /** What the list's head counts, each count of none left out; null with nothing to count (F22). */
  counts: string | null;
  notices: { key: string; text: string }[];
  looks: LookRow[];
  runs: RunRow[];
  /** Every schedule once: those that need a look, those that are gone, then the others, each group in Paseo's order. */
  entries: RunEntry[];
  /** Paseo's schedules are read for the first time: grey rows stand in their place. */
  reading: boolean;
  /** What the list says when Paseo lists no schedules. */
  empty: string | null;
  /** Every schedule ID Paseo lists now, for Hide Question. */
  listed: string[];
}

export interface RunsInput {
  /** The messages document as saved now (ready). */
  values: Settings;
  /** The schedule list read last, or the one before while it is read again; null before the first. */
  list: ScheduleList | null;
  /** The text of the last read when it failed. */
  failed: string | null;
  now: Date;
  /** The device's time zone. */
  zone: string;
  /** Where the job is (the status RPC), for the phase's sentence. */
  status: Known<JobRead>;
}

const projectOf = (row: ScheduleListRow): RunProject | null =>
  row.project === null ? null : { id: row.project.id, name: row.project.name ?? row.project.id };

/**
 * What the list's head may count from what was read (`list`): nothing until Paseo's list was, and with only its runs
 * unread no count that needs them; the notices under the head say what can't be read. A count of none is left out, and
 * null where none is left.
 */
export function summaryClaim(
  list: ScheduleList | null,
  count: () => { tidied: number; waiting: number; looks: number },
): string | null {
  if (list === null || !list.listed) return null;
  const { tidied, waiting, looks } = count();
  const said = [
    ...(tidied > 0 ? [RUNS_TEXTS.tidied(tidied)] : []),
    ...(list.runsRead && waiting > 0 ? [RUNS_TEXTS.waiting(waiting)] : []),
    ...(list.runsRead && looks > 0 ? [RUNS_TEXTS.looks(looks)] : []),
  ];
  return said.length === 0 ? null : said.join(" · ");
}

/** `text` with its first letter as a sentence has it: a row's line begins with its rhythm where it has no project. */
const sentenceStart = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The tab as `input` shows it. */
export function runsView({ values, list, failed, now, zone, status }: RunsInput): RunsView {
  const phase = phaseView(values, status);
  const active = phase.settingsWritable;
  const rows = list?.listed === true ? list.schedules : [];
  const runsRead = list?.runsRead === true;
  const notices: { key: string; text: string }[] = [];
  if (failed !== null) notices.push({ key: "failed", text: failed });
  if (list !== null && !list.listed) notices.push({ key: "unlisted", text: RUNS_TEXTS.unlisted });
  if (list !== null && list.listed && !list.runsRead) notices.push({ key: "runs", text: RUNS_TEXTS.runsUnread });

  // The document's schedules looked up through one map for the whole view, not walked per schedule Paseo lists.
  const doc = runsDoc(values);
  const ordered = doubtsFirst(doc, rows, now);
  const looks: LookRow[] = ordered.flatMap((row): LookRow[] => {
    const doubt = scheduleDoubt(row, doc, now);
    if (doubt === null) return [];
    return [
      {
        key: row.id,
        kind: doubt.kind,
        scheduleId: row.id,
        title: row.name ?? row.id,
        project: projectOf(row),
        advice: RUNS_TEXTS.look.advice[doubt.kind],
        text: doubt.text,
        silent: doubt.confirm && row.lastRun !== null ? { lastRunAt: row.lastRun.at } : null,
      },
    ];
  });
  if (list?.listed === true) {
    const ids = values.schedules.map((s) => s.scheduleId);
    for (const id of unlistedIds(ids, rows)) {
      looks.push({
        key: `gone:${id}`,
        kind: "gone",
        scheduleId: id,
        title: RUNS_TEXTS.look.goneTitle,
        project: null,
        advice: RUNS_TEXTS.look.advice.gone,
        text: RUNS_TEXTS.look.goneText(id),
        silent: null,
      });
    }
  }

  const runs = ordered.map((row): RunRow => {
    const enabled = scheduleEnabled(doc, row);
    const waitView = waitingView(row, doc, runsRead, now);
    const project = projectOf(row);
    const rhythm = [
      cadenceInWords(row, zone, timeOfDay, now),
      lastRunText(row.lastRun, runsRead, now),
      row.agent === "yes" ? RUNS_TEXTS.byAgent : null,
    ].filter((part) => part !== null);
    const hint = [project?.name ?? "", sentenceStart(rhythm.join(" · "))].filter((part) => part !== "").join(" · ");
    const push = pushOn(doc, row.id);
    return {
      id: row.id,
      agent: row.agent === "yes",
      name: row.name ?? row.id,
      project,
      hint,
      // Only the owner's own schedule can be switched: not an agent's, nor one whose mark could not be checked.
      tidy: {
        on: enabled,
        label: (row.agent === "yes" ? RUNS_TEXTS.tidy.agent : RUNS_TEXTS.tidy.owner)(row.name ?? row.id),
        locked: row.agent !== "no" || !active,
      },
      more: {
        nextRun: nextRunText(row, now),
        project,
        setUpBy: setUpBy(row.agent, project),
        firstRun: waitView?.text ?? null,
        remind: waitView?.remind ?? null,
        push: enabled ? { on: push, text: push ? RUNS_TEXTS.pushOn : RUNS_TEXTS.pushOff } : null,
      },
    };
  });

  const counts = summaryClaim(list, () => ({
    tidied: rows.filter((row) => scheduleEnabled(doc, row)).length,
    waiting: rows.filter((row) => scheduleWaiting(row, doc, runsRead)).length,
    looks: looks.length,
  }));
  const empty = list?.listed === true && rows.length === 0 ? RUNS_TEXTS.none : null;
  const lookOf = new Map(looks.flatMap((look) => (look.kind === "gone" ? [] : [[look.scheduleId, look] as const])));
  const entries = runs.map((run) => ({ run, look: lookOf.get(run.id) ?? null }));
  return {
    active,
    phase: status.state === "reading" ? null : phase.note,
    counts: empty === null ? counts : null,
    notices,
    looks,
    runs,
    entries: [
      ...entries.filter(({ look }) => look !== null),
      ...looks.filter((look) => look.kind === "gone").map((look) => ({ run: null, look })),
      ...entries.filter(({ look }) => look === null),
    ],
    reading: list === null && failed === null,
    empty,
    listed: rows.map((row) => row.id),
  };
}
