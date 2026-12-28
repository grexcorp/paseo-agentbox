// The Scheduled runs tab's view model (client/sb-runs-view.ts) and its writes (shared/switchboard/settings.ts), ported
// from Switchboard's tests `schedule-rows`, `stage-rows` and `guide`: per schedule its name and project, its rhythm in
// words (times in the schedule's time zone, named unless it is the device's), its last run with its result, its next
// run or paused or finished; the questions about silent, about Archive on finish and about a failed run; waiting for a
// first run; the enabled IDs Paseo's list does not show; the summary line and the setup guide. And the writes, applied
// to the messages document as saved by then: safe on any document, and refused while the job is turned off.
import type { JobRead } from "../client/sb-job-reads";
import { test } from "node:test";
import { clock, clockFormat, timeOfDay } from "../client/clock";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import { QUEUE_PUSH_KIND } from "../shared/queue-rpc";
import { RUNS_BACK_DAYS, SCHEDULE_PUSH_KIND, SCHEDULE_AGENT, type ScheduleListRow } from "../shared/switchboard/rpc";
import {
  confirmSilent,
  enabledSchedule,
  MAX_LIST,
  removeSchedule,
  NOT_HERE,
  SCHEDULE_WRITE_TEXTS,
  setPush,
  setSchedule,
  settingsSchema,
  type Settings,
} from "../shared/switchboard/settings";
import { openPushTab, SCHEDULE_PUSH_TAB, SETTINGS_TABS } from "../client/nav";
import { runsTile } from "../client/sb-messages-view";
import {
  cadenceInWords,
  dotsHeld,
  doubtsFirst,
  pushOn,
  RUNS_TEXTS,
  runsDoc,
  runsView,
  scheduleDoubt,
  scheduleEnabled,
  scheduleWaiting,
  unlistedIds,
  waitingView,
  type RunsInput,
} from "../client/sb-runs-view";
import { linearOnLongList } from "./linear-cost";
import { propertyOptions } from "./property";
import { drawnIn, functionIn, mounted, nodesIn, parseSource, printed, type Drawn } from "./source-code";
import { ROOT } from "./sources";

const ZONE = "Etc/GMT-1";
/** The random tests' seed and runs (docs/invariants.md, "Other seeds and replaying a failure"). */
const params = propertyOptions({ seed: 20261214, numRuns: 300 });

const ROW: ScheduleListRow = {
  id: "0a1b2c3d",
  name: "status report",
  agent: "no",
  project: { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" },
  cron: "0 9,12,17 * * *",
  timezone: ZONE,
  everyMs: null,
  status: "active",
  nextRunAt: "2026-12-05T16:00:00.000Z",
  lastRun: { at: "2026-12-05T11:00:00.000Z", result: "report" },
  recent: ["report"],
  lastSilentAt: null,
};
const NOW = new Date("2026-12-05T13:00:00.000Z");

/** The messages document with `ROW` enabled, nothing confirmed, and the job moved here. */
const VALUES: Settings = {
  ...settingsSchema.parse({}),
  schedules: [{ scheduleId: ROW.id, push: true }],
  activeIn: "agentbox",
};
const OFF: Settings = { ...VALUES, schedules: [] };
/** The job's status with the job here, Switchboard found and copied from. */
const ACTIVE: JobRead = { state: "active" };
/** `ROW` with the results of its newest runs `recent`, newest first, the newest started at `ROW.lastRun.at`. */
const runs = (...recent: ScheduleListRow["recent"]): ScheduleListRow => ({ ...ROW, recent });
const FIVE_REPORTS = runs("report", "report", "report", "report", "report");
const SILENT_DOUBT = {
  kind: "silent",
  text: "The last 5 runs all had news. If one had nothing new, add the sentence for silent runs to its prompt.",
  confirm: true,
};

const input = (patch: Partial<RunsInput> = {}): RunsInput => ({
  values: VALUES,
  list: { listed: true, runsRead: true, schedules: [ROW] },
  failed: null,
  now: NOW,
  zone: ZONE,
  status: { state: "read", value: ACTIVE },
  ...patch,
});
const rowOf = (view: ReturnType<typeof runsView>, id = ROW.id) => view.runs.find((r) => r.id === id)!;

/** A row's 9, 12 and 17 o'clock as the device writes them (clock.ts, F5). */
const NINE_NOON_FIVE = `${timeOfDay(9, 0)}, ${timeOfDay(12, 0)} and ${timeOfDay(17, 0)}`;

/** The words for cron `cron` in the schedule's zone `timezone`, on a device in `device`. */
const cronWords = (cron: string, timezone: string | null = ZONE, device = ZONE) =>
  cadenceInWords({ cron, timezone, everyMs: null }, device, clockFormat("en-GB").timeOfDay);

// ---- schedule-rows: the rhythm in words -----------------------------------------------------------------

test("F5: a schedule's time of day is written in the device's language, 12 or 24 hours as it writes them", () => {
  const words = (language: string) =>
    cadenceInWords({ cron: "5 9,17 * * 1-5", timezone: ZONE, everyMs: null }, ZONE, clockFormat(language).timeOfDay);
  assert.equal(words("en-US"), "on weekdays at 9:05 AM and 5:05 PM");
  assert.equal(words("en-GB"), "on weekdays at 9:05 and 17:05");
});

test("fixed minutes and hours: daily, on weekdays, on weekends, on named days", () => {
  assert.equal(cronWords("0 9,12,17 * * *"), "daily at 9:00, 12:00 and 17:00");
  assert.equal(cronWords("0 17,9,12 * * *"), "daily at 9:00, 12:00 and 17:00");
  assert.equal(cronWords("0 8 * * 1-5"), "on weekdays at 8:00");
  assert.equal(cronWords("30 10 * * 0,6"), "on weekends at 10:30");
  assert.equal(cronWords("30 10 * * 6,7"), "on weekends at 10:30");
  assert.equal(cronWords("5 9 * * 1,4"), "on Monday and Thursday at 9:05");
  assert.equal(cronWords("0 7 * * 0,3,5"), "on Wednesday, Friday and Sunday at 7:00");
  assert.equal(cronWords("0 9 * * 0-6"), "daily at 9:00");
});

test("fixed days of the month: monthly on one day, else on the days of each month", () => {
  assert.equal(cronWords("0 7 1 * *"), "monthly on day 1 at 7:00");
  assert.equal(cronWords("0 7 15,1 * *"), "on days 1 and 15 of each month at 7:00");
});

test("every hour at a minute, every N minutes, every N hours, every minute", () => {
  assert.equal(cronWords("5 * * * *"), "every hour at :05");
  assert.equal(cronWords("*/15 * * * *"), "every 15 minutes");
  assert.equal(cronWords("0 */2 * * *"), "every 2 hours");
  assert.equal(cronWords("* * * * *"), "every minute");
  assert.equal(cronWords("*/1 * * * *"), "every minute");
  assert.equal(cronWords("0 */6 * * *"), "every 6 hours");
});

test("a step that does not divide the hour or the day is no even rhythm: cron starts it again each hour or day", () => {
  assert.equal(cronWords("*/7 * * * *", ZONE, "UTC"), "cron */7 * * * * (Etc/GMT-1)");
  assert.equal(cronWords("0 */5 * * *", ZONE, "UTC"), "cron 0 */5 * * * (Etc/GMT-1)");
});

test("an interval cadence in hours or minutes", () => {
  const every = (everyMs: number) => cadenceInWords({ cron: null, timezone: null, everyMs }, ZONE);
  assert.equal(every(30 * 60_000), "every 30 minutes");
  assert.equal(every(2 * 60 * 60_000), "every 2 hours");
  assert.equal(every(60 * 60_000), "every hour");
  assert.equal(every(90 * 60_000), "every 90 minutes");
  assert.equal(every(60_000), "every minute");
  assert.equal(every(45_000), "every 45 seconds");
});

test("any other cron expression as cron, with its time zone", () => {
  for (const cron of [
    "0 9 * 1 *",
    "0 9 1 * 1",
    "0,30 9 * * *",
    "0 9-17 * * *",
    "*/15 9-17 * * *",
    "0 9 L * *",
    "0 0 9 * * *",
  ]) {
    assert.equal(cronWords(cron, ZONE, "UTC"), `cron ${cron} (Etc/GMT-1)`, cron);
  }
});

test("the time zone in brackets unless it is the device's, UTC without one; not for rhythms without a time of day", () => {
  assert.equal(cronWords("0 8 * * 1-5", ZONE, "UTC"), "on weekdays at 8:00 (Etc/GMT-1)");
  assert.equal(cronWords("0 8 * * 1-5", null, ZONE), "on weekdays at 8:00 (UTC)");
  assert.equal(cronWords("0 8 * * 1-5", null, "UTC"), "on weekdays at 8:00");
  assert.equal(cronWords("*/15 * * * *", ZONE, "UTC"), "every 15 minutes");
  assert.equal(cronWords("5 * * * *", ZONE, "UTC"), "every hour at :05");
});

test("every hour at a minute names the schedule's time zone where the device's clocks show another minute then", () => {
  assert.equal(cronWords("5 * * * *", "Asia/Kathmandu", "UTC"), "every hour at :05 (Asia/Kathmandu)");
  assert.equal(cronWords("5 * * * *", null, "Asia/Kolkata"), "every hour at :05 (UTC)");
  assert.equal(cronWords("5 * * * *", "Asia/Kathmandu", "Asia/Kathmandu"), "every hour at :05");
  assert.equal(cronWords("*/15 * * * *", "Asia/Kathmandu", "UTC"), "every 15 minutes");
  assert.equal(cronWords("5 * * * *", "Not/AZone", "UTC"), "every hour at :05 (Not/AZone)");
  // Lord Howe's summer time moves its clocks by half an hour: the minute is that of the time shown.
  const lordHowe = (at: number) =>
    cadenceInWords(
      { cron: "5 * * * *", timezone: "Australia/Lord_Howe", everyMs: null },
      "UTC",
      undefined,
      new Date(at),
    );
  assert.equal(lordHowe(Date.UTC(2026, 0, 1)), "every hour at :05");
  assert.equal(lordHowe(Date.UTC(2026, 6, 1)), "every hour at :05 (Australia/Lord_Howe)");
});

// ---- schedule-rows: a row ------------------------------------------------------------------------------

test("a row: the name, the project (its mark is drawn before the row), the rhythm and the last run with its result; the next run under More", () => {
  const row = rowOf(runsView(input()));
  assert.deepEqual(
    [row.name, row.project, row.hint],
    [
      "status report",
      { id: ROW.project!.id, name: "Alpha" },
      `Alpha · Daily at ${NINE_NOON_FIVE} · last run 2 h ago: report`,
    ],
  );
  assert.equal(row.more.nextRun, "in 3 h");
  assert.deepEqual(row.more.project, { id: ROW.project!.id, name: "Alpha" });
  assert.deepEqual(row.more.setUpBy, { text: "You, in Paseo", jump: false });
});

test("a row's name and project: the ID without a name, the project's ID without its name, no project without one", () => {
  assert.equal(
    rowOf(runsView(input({ list: { listed: true, runsRead: true, schedules: [{ ...ROW, name: null }] } }))).name,
    "0a1b2c3d",
  );
  const unnamed = rowOf(
    runsView(
      input({ list: { listed: true, runsRead: true, schedules: [{ ...ROW, project: { id: "prj_b", name: null } }] } }),
    ),
  );
  assert.deepEqual(unnamed.project, { id: "prj_b", name: "prj_b" });
  const none = rowOf(
    runsView(input({ list: { listed: true, runsRead: true, schedules: [{ ...ROW, project: null }] } })),
  );
  assert.deepEqual([none.project, none.more.project], [null, null]);
});

test("a row's last run: each result, none known, not run yet", () => {
  const last = (lastRun: ScheduleListRow["lastRun"]) =>
    rowOf(runsView(input({ list: { listed: true, runsRead: true, schedules: [{ ...ROW, lastRun }] } }))).hint.split(
      " · ",
    )[2];
  const at = "2026-12-05T12:55:00.000Z";
  assert.equal(last({ at, result: "report" }), "last run 5 min ago: report");
  assert.equal(last({ at, result: "nothing" }), "last run 5 min ago: nothing new");
  assert.equal(last({ at, result: "running" }), "last run 5 min ago: running");
  assert.equal(last({ at, result: "error" }), "last run 5 min ago: failed");
  assert.equal(last({ at, result: "unchecked" }), "last run 5 min ago: archived before it was read");
  assert.equal(last({ at: "2026-12-03T12:00:00.000Z", result: null }), "last run 2 days ago");
  assert.equal(last(null), "no run yet");
});

test("a row's last run at a time Paseo gives with an offset reads as the same instant; one that cannot be read is not known, never a number", () => {
  const last = (lastRun: ScheduleListRow["lastRun"]) =>
    rowOf(runsView(input({ list: { listed: true, runsRead: true, schedules: [{ ...ROW, lastRun }] } }))).hint.split(
      " · ",
    )[2];
  assert.equal(last({ at: "2026-12-05T13:55:00+01:00", result: "report" }), "last run 5 min ago: report");
  assert.equal(last({ at: "tomorrow-ish", result: "report" }), "last run not known: report");
  assert.equal(last({ at: "", result: null }), "last run not known");
});

test("a row's next run: in minutes, hours or days, due, paused or finished as Paseo's status says, or not known; an agent schedule says so", () => {
  const view = (over: Partial<ScheduleListRow>) =>
    rowOf(runsView(input({ list: { listed: true, runsRead: true, schedules: [{ ...ROW, ...over }] } })));
  assert.equal(view({ nextRunAt: "2026-12-05T13:20:00.000Z" }).more.nextRun, "in 20 min");
  assert.equal(view({ nextRunAt: "2026-12-06T14:00:00.000Z" }).more.nextRun, "in 1 day");
  assert.equal(view({ nextRunAt: "2026-12-08T14:00:00.000Z" }).more.nextRun, "in 3 days");
  assert.equal(view({ nextRunAt: "2026-12-05T12:59:00.000Z" }).more.nextRun, "due now");
  assert.equal(view({ status: "paused" }).more.nextRun, "paused in Paseo");
  assert.equal(view({ status: "completed", nextRunAt: null }).more.nextRun, "finished");
  assert.equal(view({ nextRunAt: null }).more.nextRun, "not known");
  assert.equal(
    view({ agent: "yes" as const }).hint,
    `Alpha · Daily at ${NINE_NOON_FIVE} · last run 2 h ago: report · set up by an agent`,
  );
});

test("a row without a rhythm the tab can tell leaves it out", () => {
  const row = rowOf(
    runsView(input({ list: { listed: true, runsRead: true, schedules: [{ ...ROW, cron: null, everyMs: null }] } })),
  );
  assert.equal(row.hint, "Alpha · Last run 2 h ago: report");
});

test("the enabled IDs Paseo's list does not show, each once, in the settings' order; blank IDs left out", () => {
  assert.deepEqual(unlistedIds(["b", "0a1b2c3d", "Daily build check", "b", " "], [ROW]), ["b", "Daily build check"]);
});

// ---- schedule-rows: the questions ----------------------------------------------------------------------

test("a question about silent once all five newest runs of an enabled schedule reported", () => {
  assert.deepEqual(scheduleDoubt(FIVE_REPORTS, runsDoc(VALUES), NOW), SILENT_DOUBT);
  assert.equal(scheduleDoubt(runs("report", "report", "report", "report"), runsDoc(VALUES), NOW), null);
  assert.equal(scheduleDoubt(runs("report", "report", "nothing", "report", "report"), runsDoc(VALUES), NOW), null);
  assert.equal(scheduleDoubt(runs("report", "report", "report", "report", "running"), runsDoc(VALUES), NOW), null);
  assert.equal(scheduleDoubt(FIVE_REPORTS, runsDoc(OFF), NOW), null);
});

test("a question about Archive on finish when the last run was archived before it was read", () => {
  const text =
    'Paseo archived the last run before it was read. Is "Archive on finish" still on for this schedule in Paseo? Turn it off.';
  assert.deepEqual(scheduleDoubt(runs("unchecked", "report", "report", "report"), runsDoc(VALUES), NOW), {
    kind: "archive",
    text,
    confirm: false,
  });
  assert.equal(scheduleDoubt(runs("report", "unchecked"), runsDoc(VALUES), NOW), null);
  assert.equal(scheduleDoubt(runs("unchecked"), runsDoc(OFF), NOW), null);
});

test("a question when the last run of an enabled schedule failed", () => {
  assert.deepEqual(scheduleDoubt(runs("error", "report"), runsDoc(VALUES), NOW), {
    kind: "error",
    text: "The last run failed. Open it in Paseo to see why.",
    confirm: false,
  });
  assert.equal(scheduleDoubt(runs("report", "error"), runsDoc(VALUES), NOW), null);
  assert.equal(scheduleDoubt(runs("error"), runsDoc(OFF), NOW), null);
});

// "Already in the prompt": kept per schedule until a run of it that started after the confirmed streak's newest run is
// silent, or the owner switches the schedule off or on.
test("after Hide Question, no question about silent until a run that started later was silent, for 35 days at most", () => {
  assert.deepEqual(
    [RUNS_TEXTS.look.hide, RUNS_TEXTS.look.confirmHint],
    ["Hide Question", "Hides this question until a later run is silent, for 35 days at most."],
  );
  assert.equal(RUNS_BACK_DAYS, 35);
  const confirmed = { ...VALUES, silentConfirmed: { [ROW.id]: ROW.lastRun!.at } };
  assert.equal(scheduleDoubt(FIVE_REPORTS, runsDoc(confirmed), NOW), null);
  assert.equal(
    scheduleDoubt({ ...FIVE_REPORTS, lastSilentAt: "2026-12-01T09:00:00.000Z" }, runsDoc(confirmed), NOW),
    null,
  );
  assert.equal(scheduleDoubt({ ...FIVE_REPORTS, lastSilentAt: ROW.lastRun!.at }, runsDoc(confirmed), NOW), null);
  assert.deepEqual(
    scheduleDoubt({ ...FIVE_REPORTS, lastSilentAt: "2026-12-05T11:30:00.000Z" }, runsDoc(confirmed), NOW),
    SILENT_DOUBT,
  );
  assert.deepEqual(
    scheduleDoubt(FIVE_REPORTS, runsDoc({ ...VALUES, silentConfirmed: { [ROW.id]: "not a time" } }), NOW),
    SILENT_DOUBT,
  );
  assert.deepEqual(
    scheduleDoubt(FIVE_REPORTS, runsDoc({ ...VALUES, silentConfirmed: { other: ROW.lastRun!.at } }), NOW),
    SILENT_DOUBT,
  );
  // Runs are read back 35 days: an answer older than that no longer holds, since whether a run was silent since cannot be
  // told (a weekly schedule's silent run has left those days by the time five reports followed it).
  const day = 24 * 60 * 60 * 1000;
  const edge = new Date(Date.parse(ROW.lastRun!.at) + 35 * day);
  assert.equal(scheduleDoubt(FIVE_REPORTS, runsDoc(confirmed), edge), null);
  assert.deepEqual(scheduleDoubt(FIVE_REPORTS, runsDoc(confirmed), new Date(edge.getTime() + 1)), SILENT_DOUBT);
  // It answers the question about silent only.
  assert.deepEqual(scheduleDoubt(runs("error", "report"), runsDoc(confirmed), NOW)?.kind, "error");
});

test("a schedule is enabled when the owner switched it on, or when it is an agent schedule, whatever its project allows", () => {
  const agent = { ...ROW, id: "agent1", agent: "yes" as const };
  assert.equal(scheduleEnabled(runsDoc(VALUES), ROW), true);
  assert.equal(scheduleEnabled(runsDoc(VALUES), { ...ROW, id: "other" }), false);
  assert.equal(scheduleEnabled(runsDoc(VALUES), agent), true);
  assert.equal(scheduleEnabled(runsDoc({ ...VALUES, stage2Enabled: false }), agent), true);
});

// A decided change from Switchboard (spec of the Scheduled runs tab: a schedule that has run once has no wait line):
// Switchboard waited for a run after Tidy up was switched on (the entry's `since`), so a schedule that had run waited
// again after a switch on. Here a schedule waits only while it has never run; `since` no longer counts.
test("RT5: a schedule waits for its first run only while it has never run, also when it ran before it was switched on", () => {
  const on = (since?: string): Settings => ({
    ...VALUES,
    schedules: [{ scheduleId: ROW.id, push: true, ...(since ? { since } : {}) }],
  });
  const after = new Date(Date.parse(ROW.lastRun!.at) + 60_000).toISOString();
  const before = new Date(Date.parse(ROW.lastRun!.at) - 60_000).toISOString();
  assert.equal(scheduleWaiting(ROW, runsDoc(on(after)), true), false);
  assert.equal(scheduleWaiting(ROW, runsDoc(on(before)), true), false);
  assert.equal(scheduleWaiting(ROW, runsDoc(on()), true), false);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null }, runsDoc(on()), true), true);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null }, runsDoc(on(after)), true), true);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null }, runsDoc(OFF), true), false);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null, agent: "yes" as const }, runsDoc(OFF), true), true);
  // Not when the runs could not be read (then no run shows), nor for a schedule Paseo paused or finished: no run is due.
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null }, runsDoc(on()), false), false);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null, status: "paused" }, runsDoc(on()), true), false);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null, status: "completed" }, runsDoc(on(after)), true), false);
});

test("a schedule that waits says a failed run sends no push, and the owner's own reminds of the two steps in Paseo", () => {
  const on = VALUES;
  const waiting: ScheduleListRow = { ...ROW, lastRun: null, recent: [] };
  assert.deepEqual(waitingView(waiting, runsDoc(on), true, NOW), {
    text: "No push comes for a failed run; this tab shows it.",
    remind: 'Add the sentence for silent runs to its prompt, and turn off "Archive on finish" for it in Paseo.',
  });
  // An agent writes its own schedule's prompt: no reminder.
  assert.equal(
    waitingView({ ...ROW, agent: "yes" as const, lastRun: null, recent: [] }, runsDoc(OFF), true, NOW)?.remind,
    null,
  );
  // Not waiting, or a question to show instead: nothing.
  assert.equal(waitingView(ROW, runsDoc(VALUES), true, NOW), null);
  assert.equal(waitingView({ ...waiting, recent: ["error"] }, runsDoc(on), true, NOW), null);
});

test("the questions come first, otherwise Paseo's order", () => {
  const values: Settings = { ...VALUES, schedules: ["a", "b", "c"].map((scheduleId) => ({ scheduleId, push: true })) };
  const rows = [
    { ...ROW, id: "a" },
    { ...ROW, id: "b", recent: ["error"] as ScheduleListRow["recent"] },
    { ...ROW, id: "c" },
  ];
  assert.deepEqual(
    doubtsFirst(runsDoc(values), rows, NOW).map((r) => r.id),
    ["b", "a", "c"],
  );
});

test("a schedule's push: as its entry says, else on (an agent schedule without one)", () => {
  assert.equal(pushOn(runsDoc(VALUES), ROW.id), true);
  assert.equal(pushOn(runsDoc({ ...VALUES, schedules: [{ scheduleId: ROW.id, push: false }] }), ROW.id), false);
  assert.equal(pushOn(runsDoc(VALUES), "agent1"), true);
});

// ---- the tab's view: rows, Needs a look, the summary ------------------------------------------------------

test("Needs a look: the questions of enabled schedules and the schedules that are gone, each with its advice; the head counts them", () => {
  const values: Settings = {
    ...VALUES,
    schedules: [
      { scheduleId: "a", push: true },
      { scheduleId: "b", push: true },
      { scheduleId: "d", push: true },
      { scheduleId: "gone1", push: true },
    ],
  };
  const rows: ScheduleListRow[] = [
    { ...ROW, id: "a", recent: ["unchecked"] },
    { ...ROW, id: "b", recent: ["nothing", "report"] },
    { ...ROW, id: "c", recent: ["error"] },
    { ...FIVE_REPORTS, id: "d" },
  ];
  const view = runsView(input({ values, list: { listed: true, runsRead: true, schedules: rows } }));
  assert.deepEqual(
    view.looks.map((l) => [l.key, l.kind, l.advice]),
    [
      ["a", "archive", 'Archived before it was read: turn off "Archive on finish" in Paseo'],
      ["d", "silent", "Always had news: does its prompt have the sentence for silent runs?"],
      ["gone:gone1", "gone", "Set to tidy up here, but Paseo no longer has it"],
    ],
  );
  assert.equal(view.counts, "3 tidied up · 3 need a look");
  const gone = view.looks[2]!;
  assert.deepEqual(
    [gone.title, gone.text],
    [
      "A schedule that is gone",
      "Set to tidy up here, but Paseo no longer has it (ID gone1). Remove only clears it here.",
    ],
  );
  const confirmed = runsView(
    input({
      values: { ...values, silentConfirmed: { d: ROW.lastRun!.at } },
      list: { listed: true, runsRead: true, schedules: rows },
    }),
  );
  assert.equal(confirmed.looks.length, 2);
  const failed = runsView(
    input({
      values: { ...values, schedules: [{ scheduleId: "c", push: true }] },
      list: { listed: true, runsRead: true, schedules: rows },
    }),
  );
  assert.deepEqual(
    failed.looks.map((l) => [l.kind, l.advice]),
    [["error", "The last run failed; open it in Paseo to see why"]],
  );
  assert.equal(failed.counts, "1 tidied up · 1 needs a look");
});

test("RT5: a schedule that never ran says so as text in its row, tidied up or not; the head counts those that wait", () => {
  const values: Settings = {
    ...VALUES,
    schedules: [
      { scheduleId: "w", push: true },
      { scheduleId: "t", push: true, since: NOW.toISOString() },
    ],
  };
  const rows: ScheduleListRow[] = [
    { ...ROW, id: "w", lastRun: null, recent: [] },
    { ...ROW, id: "n", lastRun: null, recent: [] },
    { ...ROW, id: "r" },
    { ...ROW, id: "t" },
  ];
  const view = runsView(input({ values, list: { listed: true, runsRead: true, schedules: rows } }));
  assert.deepEqual(
    view.runs.map((r) => [r.id, r.hint.endsWith(" · no run yet")]),
    [
      ["w", true],
      ["n", true],
      ["r", false],
      ["t", false],
    ],
  );
  assert.equal(view.counts, "2 tidied up · 1 waits for first run");
  const waiting = rowOf(view, "w");
  assert.deepEqual(
    [waiting.more.firstRun, waiting.more.remind !== null],
    ["No push comes for a failed run; this tab shows it.", true],
  );
});

/** A schedule of Paseo's list with any status, last run (or none) and author, under ID `id`. */
const anyRow = (id: string) =>
  fc
    .record({
      status: fc.constantFrom<ScheduleListRow["status"]>("active", "paused", "completed", null),
      lastAt: fc.option(
        fc.integer({ min: Date.parse("2026-11-01T00:00:00.000Z"), max: Date.parse("2026-12-06T00:00:00.000Z") }),
        { nil: null },
      ),
      agent: fc.constantFrom(...SCHEDULE_AGENT),
    })
    .map(({ status, lastAt, agent }): ScheduleListRow => ({
      ...ROW,
      id,
      status,
      agent,
      lastRun: lastAt === null ? null : { at: new Date(lastAt).toISOString(), result: "report" },
      recent: lastAt === null ? [] : ["report"],
    }));
/** A messages document with the job here, the schedule `id` set to tidy up or not, since any time or none. */
const anyValues = (id: string) =>
  fc
    .record({
      listed: fc.boolean(),
      since: fc.option(
        fc.integer({ min: Date.parse("2026-11-01T00:00:00.000Z"), max: Date.parse("2026-12-06T00:00:00.000Z") }),
        { nil: null },
      ),
      push: fc.boolean(),
    })
    .map(({ listed, since, push }): Settings => ({
      ...VALUES,
      schedules: listed
        ? [{ scheduleId: id, push, ...(since === null ? {} : { since: new Date(since).toISOString() }) }]
        : [],
    }));

test("RT5: a run row says the same of its runs when Tidy up is switched on or off; a schedule that has run never waits", () => {
  const hint = (values: Settings, row: ScheduleListRow, runsRead: boolean) =>
    rowOf(runsView(input({ values, list: { listed: true, runsRead, schedules: [row] } })), row.id).hint;
  fc.assert(
    fc.property(anyRow("p"), anyValues("p"), fc.boolean(), (row, values, runsRead) => {
      const now = hint(values, row, runsRead);
      for (const on of [true, false])
        assert.equal(hint(setSchedule(values, row.id, on, NOW).values, row, runsRead), now);
      if (row.lastRun !== null) assert.equal(scheduleWaiting(row, runsDoc(values), runsRead), false);
      // With the runs unread none is told as never run.
      assert.equal(now.includes("no run yet"), runsRead && row.lastRun === null);
    }),
    params,
  );
});

test("with only the runs unread, a notice says so and the head claims no count that needs them", () => {
  const values: Settings = {
    ...VALUES,
    schedules: [
      { scheduleId: "a", push: true },
      { scheduleId: "gone1", push: true },
    ],
  };
  const read = input({
    values,
    list: { listed: true, runsRead: false, schedules: [{ ...ROW, id: "a", lastRun: null, recent: [] }] },
  });
  const view = runsView(read);
  assert.equal(view.counts, "1 tidied up");
  assert.deepEqual(
    view.notices.map((n) => n.text),
    ["The runs can't be read right now, so projects and results are missing; the plugin log says why."],
  );
});

test("A-N6: a schedule whose mark could not be checked is neither an agent's nor the owner's: not You, in Paseo, its Tidy up locked, tidied up only as the document says", () => {
  const unchecked = { ...ROW, id: "marked1", agent: "unchecked" as const };
  const view = runsView(input({ list: { listed: true, runsRead: true, schedules: [unchecked] } }));
  const row = rowOf(view, "marked1");
  assert.deepEqual(row.tidy, { on: false, label: "Tidy up status report", locked: true });
  assert.deepEqual(row.more.setUpBy, { text: RUNS_TEXTS.unchecked, jump: false });
  assert.ok(!row.hint.includes(RUNS_TEXTS.byAgent), row.hint);
  assert.equal(scheduleEnabled(runsDoc(VALUES), unchecked), false);
});

test("with Paseo's schedule list unread, a notice says so and the head claims no counts", () => {
  const values: Settings = {
    ...VALUES,
    schedules: [
      { scheduleId: "a", push: true },
      { scheduleId: "b", push: true },
    ],
  };
  const view = runsView(input({ values, list: { listed: false, runsRead: false, schedules: [] } }));
  assert.deepEqual(
    [view.counts, view.entries, view.notices.map((n) => n.text)],
    [null, [], ["Paseo's schedule list can't be read right now; the plugin log says why."]],
  );
});

test("Tidy up: an owner's schedule switches, an agent's is always tidied up and locked; Push for reports only while it is tidied up", () => {
  const agent = { ...ROW, id: "agent1", agent: "yes" as const };
  const view = runsView(
    input({ list: { listed: true, runsRead: true, schedules: [ROW, { ...ROW, id: "own2" }, agent] } }),
  );
  assert.deepEqual(rowOf(view).tidy, { on: true, label: "Tidy up status report", locked: false });
  assert.deepEqual(rowOf(view, "own2").tidy, { on: false, label: "Tidy up status report", locked: false });
  assert.deepEqual(rowOf(view, "agent1").tidy, {
    on: true,
    label: "Tidy up status report, always on for a schedule set up by an agent",
    locked: true,
  });
  assert.deepEqual(rowOf(view).more.push, {
    on: true,
    text: "On: a push for each run with news. It never shows what the run wrote.",
  });
  assert.equal(rowOf(view, "own2").more.push, null);
  assert.deepEqual(rowOf(view, "agent1").more.setUpBy, {
    text: "An agent of Alpha. Delete it in Connections.",
    jump: true,
  });
  const off = runsView(
    input({
      values: { ...VALUES, schedules: [{ scheduleId: "agent1", push: false }] },
      list: { listed: true, runsRead: true, schedules: [agent] },
    }),
  );
  assert.deepEqual(rowOf(off, "agent1").more.push, {
    on: false,
    text: "Off: no push; its runs are tidied up either way.",
  });
});

test("RT2: while the job is turned off the tab shows what it reads, says so in one sentence and offers no change", () => {
  const values: Settings = {
    ...VALUES,
    activeIn: "not-here",
    schedules: [
      { scheduleId: ROW.id, push: true },
      { scheduleId: "gone1", push: true },
    ],
  };
  const status = { state: "read" as const, value: { ...ACTIVE, state: "inactive" as const } };
  const view = runsView(
    input({
      values,
      status,
      list: { listed: true, runsRead: true, schedules: [FIVE_REPORTS, { ...ROW, id: "own2" }] },
    }),
  );
  assert.equal(view.active, false);
  assert.deepEqual(view.phase, "This job is off. Turn it on in the Messages tab.");
  assert.ok(view.runs.every((r) => r.tidy.locked));
  // What it reads still shows: the rows, the question and the schedule that is gone.
  assert.deepEqual(
    view.looks.map((l) => l.kind),
    ["silent", "gone"],
  );
  assert.equal(runsView(input()).phase, null);
});

test("RT2: the tab's one sentence is the phase's, as in every tab: off where it was turned off, and starting says the Messages tab tells what it waits for", () => {
  const off: Settings = { ...VALUES, activeIn: "not-here" };
  const phase = (values: Settings, value: JobRead) =>
    runsView(input({ values, status: { state: "read", value } })).phase;
  assert.deepEqual(phase(off, { ...ACTIVE, state: "inactive" }), "This job is off. Turn it on in the Messages tab.");
  // Turned on, while another program still holds the port: the tab can be used, and says what it waits for.
  const starting = runsView(input({ status: { state: "read", value: { ...ACTIVE, state: "starting" } } }));
  assert.deepEqual(
    [starting.active, starting.phase],
    [true, "Agentbox is starting this job. The Messages tab says what it waits for."],
  );
  // While the job's status is read, nothing that would go away again.
  assert.equal(runsView(input({ status: { state: "reading" } })).phase, null);
});

test("the list: still reading, unread, Paseo's list unread, runs unread, empty; a failed read again keeps the rows read before", () => {
  const reading = runsView(input({ list: null }));
  assert.deepEqual(
    [reading.reading, reading.counts, reading.notices, reading.runs, reading.empty],
    [true, null, [], [], null],
  );
  const failed = runsView(input({ list: null, failed: "The schedules could not be read" }));
  assert.deepEqual(
    [failed.reading, failed.counts, failed.notices.map((n) => n.text)],
    [false, null, ["The schedules could not be read"]],
  );
  const unlisted = runsView(input({ list: { listed: false, runsRead: false, schedules: [] } }));
  assert.deepEqual(
    unlisted.notices.map((n) => n.text),
    ["Paseo's schedule list can't be read right now; the plugin log says why."],
  );
  assert.equal(unlisted.empty, null);
  const noRuns = runsView(
    input({ list: { listed: true, runsRead: false, schedules: [{ ...ROW, lastRun: null, recent: [] }] } }),
  );
  assert.deepEqual(
    noRuns.notices.map((n) => n.text),
    ["The runs can't be read right now, so projects and results are missing; the plugin log says why."],
  );
  // Without the runs no schedule counts as waiting, and none says it had no run: whether it ran is not known.
  assert.equal(noRuns.counts, "1 tidied up");
  assert.ok(!noRuns.runs[0]!.hint.includes("no run yet"));
  assert.equal(
    runsView(input({ list: { listed: true, runsRead: true, schedules: [] } })).empty,
    "Paseo lists no schedules.",
  );
  const again = runsView(input({ failed: "The schedules could not be read" }));
  assert.deepEqual([again.reading, again.runs.length, again.notices.length], [false, 1, 1]);
});

// ---- stage-rows and guide: the stage and its setup, as the tab explains them -----------------------------------

test("guide: the job by name, what it does in one line, and the three steps of setting up a schedule with the sentence for silent runs", () => {
  assert.equal(SETTINGS_TABS.find((tab) => tab.id === "runs")?.title, "Scheduled runs");
  assert.equal(RUNS_TEXTS.intro, "Runs with nothing new go to the archive. For runs with news, you get a push.");
  assert.equal(RUNS_TEXTS.sentence, "If there is nothing new since the last run, reply with only the word silent.");
  assert.deepEqual(RUNS_TEXTS.steps.lines, [
    "Add this sentence to the schedule's prompt:",
    'In Paseo, open the schedule and turn off "Archive on finish".',
    'Turn on "Tidy up" in the schedule\'s row below.',
  ]);
  assert.equal(RUNS_TEXTS.copy, "Copy the Sentence");
});

test("stage row: the tab's info says agent schedules are tidied up as long as Paseo lists them, and what goes with an archived run", () => {
  assert.match(RUNS_TEXTS.info, /Schedules set by agents are tidied up as long as Paseo lists them/);
  assert.match(RUNS_TEXTS.info, /your project's files stay as they are/);
});

test("RT4: the tab's view holds no prompt and no answer: no prompt key, and not the words answer or output", () => {
  const view = runsView(input({ list: { listed: true, runsRead: true, schedules: [FIVE_REPORTS] } }));
  const keys = JSON.stringify(view);
  for (const word of ['prompt":', "answer", "output"]) assert.ok(!keys.includes(word), word);
});

// ---- the push of a schedule set by an agent opens this tab -------------------------------------------------------

test("RT3: the push about a schedule an agent set up opens the Messages tab; any other push is left to Paseo's own target", () => {
  assert.equal(SCHEDULE_PUSH_TAB, "messages");
  const opened: string[] = [];
  const event = (data: Record<string, string> | undefined) => ({
    event: { type: "opened" as const, notificationId: "n1", data },
    openSettings: (id: string) => opened.push(id),
  });
  openPushTab(event({ kind: SCHEDULE_PUSH_KIND }));
  assert.deepEqual(opened, ["messages"]);
  // One of the queue of tasks without a chat to open leads to the Queue tab.
  openPushTab(event({ kind: QUEUE_PUSH_KIND }));
  assert.deepEqual(opened, ["messages", "queue"]);
  for (const data of [undefined, {}, { kind: "report" }] as (Record<string, string> | undefined)[])
    assert.throws(() => openPushTab(event(data)));
  assert.deepEqual(opened, ["messages", "queue"]);
});

// ---- the writes: on the document as saved by then, safe on any of them ---------------------------------------------

test("Tidy up on lists the schedule with push on and when; off drops it and its Hide Question; the others stay", () => {
  const values = { ...VALUES, silentConfirmed: { [ROW.id]: ROW.lastRun!.at, other: "2026-11-02T09:00:00.000Z" } };
  const off = setSchedule(values, ROW.id, false, NOW);
  assert.equal(off.problem, null);
  assert.deepEqual(off.values.schedules, []);
  assert.deepEqual(off.values.silentConfirmed, { other: "2026-11-02T09:00:00.000Z" });
  const on = setSchedule({ ...values, schedules: [] }, ROW.id, true, NOW);
  assert.deepEqual(on.values.schedules, [{ scheduleId: ROW.id, push: true, since: NOW.toISOString() }]);
  assert.deepEqual(on.values.silentConfirmed, { other: "2026-11-02T09:00:00.000Z" });
  assert.deepEqual(setSchedule(values, ROW.id, true, NOW).values, {
    ...values,
    silentConfirmed: { other: "2026-11-02T09:00:00.000Z" },
  });
  // Nothing to change gives the same document back, so nothing is written.
  assert.equal(setSchedule(OFF, ROW.id, false, NOW).values, OFF);
  assert.equal(removeSchedule(OFF, "gone").values, OFF);
});

test("Hide Question keeps the start of the schedule's newest run, and drops those of schedules Paseo no longer lists", () => {
  const values = { ...VALUES, silentConfirmed: { gone: "2026-11-01T09:00:00.000Z", kept: "2026-11-02T09:00:00.000Z" } };
  const done = confirmSilent(values, ROW.id, ROW.lastRun!.at, [ROW.id, "kept"]);
  assert.deepEqual(done.values.silentConfirmed, { kept: "2026-11-02T09:00:00.000Z", [ROW.id]: ROW.lastRun!.at });
  assert.deepEqual(done.values.schedules, values.schedules);
});

test("Push for reports changes the push and nothing else: an agent schedule is listed with push off only while it is off", () => {
  const list = [
    { scheduleId: "own1", push: true },
    { scheduleId: "x", push: false },
  ];
  const doc = { ...VALUES, schedules: list };
  assert.deepEqual(setPush(doc, { id: "own1", agent: false }, false).values.schedules, [
    { scheduleId: "own1", push: false },
    { scheduleId: "x", push: false },
  ]);
  assert.deepEqual(setPush(doc, { id: "agent1", agent: true }, false).values.schedules, [
    ...list,
    { scheduleId: "agent1", push: false },
  ]);
  const off = { ...doc, schedules: [...list, { scheduleId: "agent1", push: false }] };
  assert.equal(setPush(off, { id: "agent1", agent: true }, false).values, off);
  assert.deepEqual(setPush(off, { id: "agent1", agent: true }, true).values.schedules, list);
});

test("RT1: Push for reports of a blank schedule ID, which enables nothing, is refused with the document as it is, also where the document lists it", () => {
  for (const push of [true, false]) {
    for (const listedPush of [true, false]) {
      const doc = { ...VALUES, schedules: [...VALUES.schedules, { scheduleId: "", push: listedPush }] };
      for (const agent of [true, false]) {
        const changed = setPush(doc, { id: "", agent }, push);
        assert.equal(changed.values, doc);
        assert.equal(changed.problem, SCHEDULE_WRITE_TEXTS.badId);
      }
    }
  }
});

test("RT2: every write is refused while the job is not here, with the code NOT_HERE, and writes nothing", () => {
  const away: Settings = { ...VALUES, activeIn: "not-here" };
  for (const changed of [
    setSchedule(away, "new", true, NOW),
    setSchedule(away, ROW.id, false, NOW),
    removeSchedule(away, ROW.id),
    setPush(away, { id: ROW.id, agent: false }, false),
    confirmSilent(away, ROW.id, ROW.lastRun!.at, [ROW.id]),
  ]) {
    assert.equal(changed.values, away);
    assert.equal(changed.problem, NOT_HERE);
  }
});

/** Schedule IDs: plain ones, one in use, blank, untrimmed, and one past the document's 200 characters. */
const idArb = fc.constantFrom("s1", "s2", "s3", "agent1", "", " ", " s4 ", "s".repeat(200), "s".repeat(201));
const atArb = fc.constantFrom("2026-12-04T08:00:00.000Z", "2026-12-05T08:00:00.000Z", "x".repeat(64), "x".repeat(65));
/** Messages documents as Paseo hands them over: parsed, some at their caps, some with Switchboard doing the job. */
const docArb: fc.Arbitrary<Settings> = fc
  .record({
    activeIn: fc.constantFrom("not-here", "agentbox", "agentbox"),
    schedules: fc.oneof(
      fc.array(
        fc.record({
          scheduleId: idArb.filter((id) => id.length <= 200),
          push: fc.boolean(),
          since: fc.option(atArb, { nil: undefined }),
        }),
        { maxLength: 4 },
      ),
      fc.constant(Array.from({ length: MAX_LIST }, (_, i) => ({ scheduleId: `full${i}`, push: true }))),
      fc.constant(Array.from({ length: MAX_LIST - 1 }, (_, i) => ({ scheduleId: `full${i}`, push: true }))),
    ),
    silentConfirmed: fc.oneof(
      fc.dictionary(fc.constantFrom("s1", "s2", "agent1"), fc.constantFrom("2026-12-04T08:00:00.000Z", "not a time"), {
        maxKeys: 3,
      }),
      fc.constant(
        Object.fromEntries(Array.from({ length: MAX_LIST }, (_, i) => [`full${i}`, "2026-12-04T08:00:00.000Z"])),
      ),
    ),
  })
  .map((doc) => settingsSchema.parse(doc));
type Write = { name: string; apply(doc: Settings): ReturnType<typeof setSchedule>; id: string };
const writeArb: fc.Arbitrary<Write> = fc.oneof(
  fc
    .tuple(idArb, fc.boolean())
    .map(([id, on]) => ({ name: `setSchedule ${on}`, id, apply: (doc: Settings) => setSchedule(doc, id, on, NOW) })),
  idArb.map((id) => ({ name: "removeSchedule", id, apply: (doc: Settings) => removeSchedule(doc, id) })),
  fc.tuple(idArb, fc.boolean(), fc.boolean()).map(([id, agent, push]) => ({
    name: `setPush ${agent} ${push}`,
    id,
    apply: (doc: Settings) => setPush(doc, { id, agent }, push),
  })),
  fc.tuple(idArb, atArb, fc.subarray(["s1", "s2", "s3", "agent1", "full1", "full2"])).map(([id, at, listed]) => ({
    name: "confirmSilent",
    id,
    apply: (doc: Settings) => confirmSilent(doc, id, at, [...listed, id]),
  })),
);

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

test("RT1: every write is safe on any document: refused, it gives the same document back; else one that reads back as written, changed only in its schedules and answers", () => {
  fc.assert(
    fc.property(docArb, writeArb, (doc, write) => {
      const changed = write.apply(doc);
      if (changed.problem !== null) {
        assert.equal(changed.values, doc, write.name);
        return;
      }
      assert.equal(doc.activeIn, "agentbox", write.name);
      const out = changed.values;
      // It reads back as written: within every cap, every ID and time as the document keeps it.
      assert.deepEqual(json(settingsSchema.parse(json(out))), json(out), write.name);
      assert.deepEqual(
        { ...out, schedules: [], silentConfirmed: {} },
        { ...doc, schedules: [], silentConfirmed: {} },
        write.name,
      );
      // What it says it does.
      const listed = out.schedules.filter((s) => s.scheduleId === write.id);
      if (write.name === "setSchedule true") assert.ok(listed.length >= 1, write.name);
      if (write.name === "setSchedule false" || write.name === "removeSchedule") {
        assert.equal(listed.length, 0, write.name);
        assert.equal(Object.hasOwn(out.silentConfirmed, write.id), false, write.name);
      }
      if (write.name.startsWith("setPush") && listed.length > 0)
        assert.equal(pushOn(runsDoc(out), write.id), write.name.endsWith("true"), write.name);
      if (write.name === "confirmSilent") assert.ok(Object.hasOwn(out.silentConfirmed, write.id), write.name);
    }),
    params,
  );
});

/**
 * The tab and its tile on `n` schedules Paseo lists (its list has no cap, so the sizes go far past any real host), each
 * with five reports, and as many of the document's schedules and its answers about silent, grown past their cap
 * (`MAX_LIST`): the views read the document as given, so a walk over the document's schedules per schedule listed
 * grows with the square of `n`. With them the Hide Question's write, which drops the answers for schedules not listed.
 *
 * Input shapes (docs/classes/more-than-linear-work.md): Paseo's schedules, the document's schedules and its answers
 * grow together. The hit at the end or missing: the document's first half are schedules Paseo does not list, its
 * entries of the listed ones come last. Duplicates: the document holds every listed schedule's ID twice (`runsDoc`
 * keeps the first). The answers: one for every second listed schedule, up to the most the write keeps, and half as many
 * as there are schedules for schedules not listed, which the write drops. Shared keys and chains do not apply: the
 * schedules are looked up by their own ID, and none refers to another.
 */
const RUNS_SIZES = [1_000, 10_000];

test("RT7: the tab, its tile and the Hide Question's write are made in linear time: 1000 and 10000 schedules Paseo lists, with as many of the document's schedules and answers grown past their cap", () => {
  const half = (n: number, item: (i: number) => [string, unknown]) => Array.from({ length: n / 2 }, (_, i) => item(i));
  const list = (n: number) => ({
    values: {
      ...VALUES,
      schedules: [
        ...half(n, (i) => [`own-${i}`, i % 2 === 0]),
        ...half(n, (i) => [`sched-${i}`, i % 2 === 0]),
        ...half(n, (i) => [`sched-${i}`, i % 2 !== 0]),
      ].map(([scheduleId, push]) => ({ scheduleId, push: push as boolean })),
      silentConfirmed: Object.fromEntries([
        // As many listed as the write keeps beside the one it adds, so it writes rather than refuses.
        ...Array.from({ length: Math.min(n / 2, MAX_LIST - 1) }, (_, i) => [
          `sched-${2 * i}`,
          FIVE_REPORTS.lastRun!.at,
        ]),
        ...half(n, (i) => [`gone-${i}`, FIVE_REPORTS.lastRun!.at]),
      ]) as Record<string, string>,
    } satisfies Settings,
    list: {
      listed: true,
      runsRead: true,
      schedules: Array.from({ length: n }, (_, i): ScheduleListRow => ({
        ...FIVE_REPORTS,
        id: `sched-${i}`,
        name: `Schedule ${i}`,
      })),
    },
  });
  const status = { state: "read" as const, value: ACTIVE };
  // The write runs to its end at each size: it keeps the listed answers and drops the others.
  for (const n of RUNS_SIZES) {
    const { values, list: l } = list(n);
    const written = confirmSilent(
      values,
      "sched-1",
      FIVE_REPORTS.lastRun!.at,
      l.schedules.map((row) => row.id),
    );
    assert.equal(written.problem, null);
    assert.equal(Object.keys(written.values.silentConfirmed).length, Math.min(n / 2, MAX_LIST - 1) + 1);
  }
  linearOnLongList(
    "runsView, runsTile and confirmSilent",
    "schedules",
    { at: RUNS_SIZES, ceilingMs: 3000 },
    list,
    ({ values, list: l }) => {
      runsView(input({ values, list: l }));
      runsTile(values, { state: "read", value: l }, status, NOW);
      confirmSilent(
        values,
        "sched-1",
        FIVE_REPORTS.lastRun!.at,
        l.schedules.map((row) => row.id),
      );
    },
  );
});

test("RT7: the document's schedules looked up through the map made once are exactly those a walk over them finds: the first of an ID, and no push entry for a blank one", () => {
  const ids = fc.constantFrom("a", "b", "", " ");
  const anyDoc = fc
    .array(fc.record({ scheduleId: ids, push: fc.boolean() }), { maxLength: 6 })
    .map((schedules): Settings => ({ ...VALUES, schedules }));
  fc.assert(
    fc.property(anyDoc, ids, fc.constantFrom(...SCHEDULE_AGENT), fc.boolean(), (values, id, agent, isAgent) => {
      const doc = runsDoc(values);
      const walked = id.trim() === "" ? undefined : values.schedules.find((s) => s.scheduleId === id);
      const agents = isAgent ? new Set([id]) : undefined;
      assert.deepEqual(
        enabledSchedule(values, id, agents),
        walked ?? (isAgent && id.trim() !== "" ? { scheduleId: id, push: true } : null),
      );
      assert.equal(pushOn(doc, id), walked?.push ?? true);
      assert.equal(
        scheduleEnabled(doc, { id, agent }),
        agent === "yes" || values.schedules.some((s) => s.scheduleId === id),
      );
    }),
    params,
  );
});

test("F22: without schedules the tab has no count, only the empty card's sentence; with one it counts", () => {
  const empty = runsView(input({ list: { listed: true, runsRead: true, schedules: [] } }));
  assert.deepEqual([empty.counts, empty.empty], [null, "Paseo lists no schedules."]);
  const one = runsView(input());
  assert.deepEqual([one.counts !== null, one.empty], [true, null]);
});

test("F22: without schedules that there is none stands in the card of the steps, open by itself, and in a card of its own only once the steps are closed: never two cards", () => {
  const FILE = "client/sb-runs-screen.tsx";
  const draw = mounted<[object], Drawn>(FILE, "ScheduledRuns", {
    ...{
      RUNS_TEXTS,
      RUNS_KEYS: [],
      SB_SCHEDULES_KEY: [],
      GREY: {},
      SPACE: {},
      CONNECTION_TEXTS: {},
      SETTINGS_TEXTS: {},
    },
    ...{ settingsDefinition: {}, schedulesRpc: {}, dotsHeld, runsView, readAgainHead: () => null },
    useSettings: () => ({ status: "ready", revision: 1 }),
    loaded: () => ({ state: "read", value: settingsSchema.parse({ activeIn: "agentbox" }) }),
    useQuery: () => ({ data: { listed: true, runsRead: true, schedules: [] }, isError: false }),
    useJobStatus: () => ({ state: "read", value: { state: "active" } }),
    ...{ useTabProjects: () => ({ refs: new Map() }), deviceZone: () => ZONE },
    ...Object.fromEntries(
      ["useRpc", "useCopy", "useNav", "useReadAgain", "useSettingsUpdater"].map((n) => [n, () => null]),
    ),
  });
  const steps = mounted<[object], Drawn>(FILE, "Steps", { RUNS_TEXTS });
  const labels = (drawn: Drawn) => drawnIn(drawn, "SettingsRow").map((row) => row.props.label);
  const drawn = () => {
    const [section] = drawnIn(draw({ host: { id: "h" }, theme: {} }), "Section");
    const info = section!.props.info as { open: boolean; onToggle(): void; children: Drawn };
    return { info, within: labels(steps(info.children.props)), own: labels(section!) };
  };
  const first = drawn();
  assert.deepEqual([first.info.open, first.within, first.own], [true, [RUNS_TEXTS.none], []]);
  first.info.onToggle();
  const closed = drawn();
  assert.deepEqual([closed.info.open, closed.own], [false, [RUNS_TEXTS.none]]);
});

test("each schedule stands once in the list: those that need a look first, then the gone, then the others, each group in Paseo's order, the same when read again", () => {
  const values: Settings = {
    ...VALUES,
    schedules: ["a", "b", "c", "gone1"].map((scheduleId) => ({ scheduleId, push: true })),
  };
  const schedules = [
    { ...ROW, id: "fine1" },
    { ...ROW, id: "a", recent: ["error" as const] },
    { ...ROW, id: "b" },
    { ...ROW, id: "c", recent: ["unchecked" as const] },
  ];
  const read = () => runsView(input({ values, list: { listed: true, runsRead: true, schedules } }));
  const keys = read().entries.map(({ run, look }) => [run?.id ?? look?.key, look?.kind ?? null]);
  assert.deepEqual(keys, [
    ["a", "error"],
    ["c", "archive"],
    ["gone:gone1", "gone"],
    ["fine1", null],
    ["b", null],
  ]);
  assert.deepEqual(read().entries, read().entries);
  // The advice is short enough for a row's second line (L27).
  for (const advice of Object.values(RUNS_TEXTS.look.advice)) assert.ok(advice.length <= 80, advice);
});

test("the head counts only what there is: no count of zero, and nothing at all where there is nothing to count", () => {
  assert.equal(runsView(input({ values: OFF })).counts, null);
  assert.equal(runsView(input()).counts, "1 tidied up");
  const unread = input({ values: OFF, list: { listed: true, runsRead: false, schedules: [ROW] } });
  assert.equal(runsView(unread).counts, null);
});

test("what became of a write stands in the row it was asked for in: each write names its row, every row says that its write runs and why it failed, and a toast says only what was copied", () => {
  const file = "client/sb-runs-screen.tsx";
  const nodes = nodesIn(parseSource(file, readFileSync(join(ROOT, file), "utf8")));
  const calls = nodes.filter(ts.isCallExpression);
  const first = (name: string) =>
    calls.filter((call) => printed(call.expression) === name).map((call) => printed(call.arguments[0]!));
  const keyOf = (fn: string) =>
    nodesIn(functionIn(file, fn)).flatMap((n) =>
      ts.isPropertyAssignment(n) && printed(n.name) === "key" ? [printed(n.initializer)] : [],
    );
  // Tidy up, clearing one Paseo no longer has, Hide Question and Push for reports.
  assert.deepEqual(first("write"), ["key", "run.id", "look.key", "run.id", "row.id"]);
  assert.deepEqual([keyOf("runRow"), keyOf("goneRow")], [["run.id"], ["look.key"]]);
  assert.deepEqual(first("answered"), ["entry.run === null ? goneRow(entry.look, shared) : runRow(entry, shared)"]);
  // The one toast is the copy's own (client/copy.ts): the screen has none of its own.
  const copied = calls
    .filter((call) => printed(call.expression) === "copyText")
    .map((call) => call.arguments.map(printed));
  assert.deepEqual(copied, [["RUNS_TEXTS.sentence", "RUNS_TEXTS.copied", "RUNS_TEXTS.notCopied"]]);
  assert.deepEqual([first("toast.show"), first("toast.error")], [[], []]);
  assert.equal(nodes.filter((node) => ts.isIdentifier(node) && node.text === "useToast").length, 0);
});

test("no line starts with a middle dot where it breaks: each dot is held to the words before it, in the heads, the rows and the facts of Scheduled runs and in the heads and rows of the threads", () => {
  assert.equal(dotsHeld("web · Daily at 7:00 AM · no run yet"), "web\u00a0· Daily at 7:00 AM\u00a0· no run yet");
  assert.equal(dotsHeld("Daily at 7:00 AM"), "Daily at 7:00 AM");
  const drawn = ["client/sb-runs-screen.tsx", "client/sb-threads-screen.tsx"].flatMap((file) =>
    nodesIn(parseSource(file, readFileSync(join(ROOT, file), "utf8"))).flatMap((node) => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "hint") return [printed(node.parent)];
      const title = ts.isJsxAttribute(node) && printed(node.name) === "title" ? node : null;
      return title !== null && printed(title.parent.parent.tagName) === "Section" ? [printed(title.initializer!)] : [];
    }),
  );
  assert.deepEqual(drawn, [
    "{dotsHeld(title)}",
    "dotsHeld(run.hint)",
    "dotsHeld(row.hint)",
    "{dotsHeld(view.title)}",
    "{dotsHeld(view.finishedTitle)}",
    "dotsHeld(line.hint)",
  ]);
});
