// The Messages tab's view model (client/sb-messages-view.ts) and its writes (shared/switchboard/settings.ts), with
// Switchboard's tests `overview`, `draft` (the save and lock parts) and `visuals` (the pill colours) ported against it:
// the takeover card follows the status RPC in every state; the checklist says what messages need, and waits while they
// are off or Switchboard does the job; the Overview tiles of Scheduled runs and Messages; the service token shows only
// whether one is stored; the listener's typed fields save only what changed and is valid, and nothing while
// Switchboard does the job.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import * as KEYS from "../client/keys";
import { tokenKey } from "../client/keys";
import { pillColors } from "../client/colors";
import { SETTINGS_TABS } from "../client/nav";
import {
  advancedView,
  afterDiscard,
  afterSave,
  changedFields,
  CHECK_PILLS,
  importedInto,
  CHECK_WORDS,
  checklist,
  LISTENER_FIELDS,
  listenerPollMs,
  MESSAGES_TEXTS,
  messagesTile,
  problemOf,
  routeState,
  runsTile,
  saveDraft,
  shownText,
  takeoverView,
  tokenView,
  withEdit,
  type Draft,
  type MessagesReads,
} from "../client/sb-messages-view";
import { PHASE_TEXTS, phaseView, type Known } from "../client/sb-phase";
import { runsView } from "../client/sb-runs-view";
import { TAKEOVER_STATES, type ScheduleListRow, type TakeoverStatus, type ThreadRow } from "../shared/switchboard/rpc";
import {
  SCHEDULE_WRITE_TEXTS,
  setMessagesOn,
  setMessagesService,
  setPushLanguage,
  settingsSchema,
  type PairRule,
  type Settings,
} from "../shared/switchboard/settings";
import { CLIENT, clientProgram } from "./client-program";
import { functionIn, jsxIn, nodesIn, parseSource, printed } from "./source-code";
import { ROOT } from "./sources";

/** The random tests' seed and runs (docs/invariants.md, "Other seeds and replaying a failure"). */
const params = { seed: Number(process.env.FC_SEED ?? 20261214), numRuns: Number(process.env.FC_RUNS ?? 300) };

const read = <T>(value: T): Known<T> => ({ state: "read", value });
const NOW = new Date("2026-12-05T13:00:00.000Z");

const RULE: PairRule = { fromProject: "prj_web", toProject: "prj_docs", provider: "claude", model: "opus", mode: "plan", archiveWhenDone: false };
/** The messages document with the job here, messages on, a listener, one route and a messages service. */
const ON: Settings = {
  ...settingsSchema.parse({}),
  activeIn: "agent-vault",
  stage2Enabled: true,
  listenAddress: "127.0.0.1",
  listenPort: 8787,
  pairs: [RULE],
  messagesService: "messages",
};
const UNCHANGED = { changed: false, atImport: 1, now: 1 };
const STATUS: TakeoverStatus = {
  switchboardFound: true,
  imported: { at: "2026-12-05T10:42:00.000Z" },
  state: "active",
  changedSinceImport: { changed: false, schedules: UNCHANGED, pairs: UNCHANGED, projectRules: UNCHANGED },
};
const LISTENING = { state: "listening" as const, address: "127.0.0.1", port: 8787, text: "Listening on 127.0.0.1:8787" };
const READS: MessagesReads = {
  status: read(STATUS),
  listener: read(LISTENING),
  token: read({ set: true, usable: true }),
  notes: read([{ rule: RULE, notes: [] }]),
  services: read(["github", "messages"]),
};
const reads = (patch: Partial<MessagesReads> = {}): MessagesReads => ({ ...READS, ...patch });
const items = (values: Settings, patch: Partial<MessagesReads> = {}) =>
  Object.fromEntries(checklist(values, reads(patch)).map((item) => [item.step, [item.state, item.hint]]));

// ---- the takeover: the buttons follow the status RPC ------------------------------------------------------------

/** A status of every kind the RPC answers, and the document's `activeIn`. */
const statusOf = (patch: Partial<TakeoverStatus>): TakeoverStatus => ({ ...STATUS, ...patch });
const CHANGED = { changed: true, schedules: UNCHANGED, pairs: { changed: true, atImport: 1, now: 2 }, projectRules: UNCHANGED };

test("the takeover buttons follow the status RPC: a table over every state, where the job is set, Switchboard found or not, copied or not, changed or not", () => {
  const rows: string[] = [];
  for (const activeIn of ["switchboard", "agent-vault"] as const) {
    for (const state of TAKEOVER_STATES) {
      for (const switchboardFound of [true, false]) {
        for (const imported of [null, { at: "2026-12-05T10:42:00.000Z" }]) {
          for (const changedSinceImport of imported === null ? [null] : [STATUS.changedSinceImport, CHANGED]) {
            const status = statusOf({ state, switchboardFound, imported, changedSinceImport });
            const view = takeoverView({ ...ON, activeIn }, read(status), NOW.getTime());
            const shown = [...view.actions, ...(view.more === null ? [] : [`more:${view.more.action}`])];
            rows.push(`${activeIn} ${state} ${switchboardFound ? "found" : "none"} ${imported === null ? "new" : changedSinceImport?.changed ? "changed" : "copied"} => ${view.phase}: ${shown.join(",")}`);
          }
        }
      }
    }
  }
  const expected = (activeIn: string, state: string, found: string, copy: string): string => {
    if (activeIn === "switchboard") {
      if (copy === "new") return found === "found" ? "before: take-over" : "fresh: turn-on";
      if (copy === "changed") return "back: switch";
      return found === "found" ? "copied: copy-again,switch" : "copied: switch";
    }
    // Turned on without Switchboard: the way back is Turn Off, also while the part starts or its keys are refused.
    if (found === "none" && copy === "new") return state === "active" ? "done: more:turn-off" : state === "keys-refused" ? "keys-refused-alone: turn-off" : "starting: turn-off";
    if (state === "active") return "done: more:switch-back";
    if (state === "keys-refused") return "keys-refused: switch-back";
    return "waiting: switch-back";
  };
  for (const row of rows) {
    const [given, got] = row.split(" => ") as [string, string];
    const [activeIn, state, found, copy] = given.split(" ") as [string, string, string, string];
    assert.equal(got, expected(activeIn, state, found, copy), given);
  }
  assert.equal(rows.length, 2 * TAKEOVER_STATES.length * 2 * 3);
});

test("a copy is written only while the document still gives the job to Switchboard: a switch saved meanwhile keeps it as it is", () => {
  const imported = { ...settingsSchema.parse({}), pairs: [RULE, RULE] } as Parameters<typeof importedInto>[1];
  const before: Settings = { ...settingsSchema.parse({}), messagesService: "messages" };
  const copied = importedInto(before, imported);
  assert.deepEqual([copied.pairs.length, copied.activeIn, copied.messagesService], [2, "switchboard", "messages"]);
  assert.equal(importedInto(ON, imported), ON);
});

test("the takeover card while the status is read or can't be read: no button, one sentence", () => {
  const reading = takeoverView(ON, { state: "reading" }, NOW.getTime());
  assert.deepEqual([reading.phase, reading.title, reading.actions, reading.more], [null, MESSAGES_TEXTS.takeover.reading, [], null]);
  const failed = takeoverView(ON, { state: "failed" }, NOW.getTime());
  assert.deepEqual([failed.phase, failed.title, failed.actions], [null, MESSAGES_TEXTS.takeover.unread, []]);
});

test("the takeover card's words in each phase: Title Case buttons, the steps, the facts of the copy and the waiting spinner", () => {
  const before = takeoverView({ ...ON, activeIn: "switchboard" }, read(statusOf({ imported: null, changedSinceImport: null, state: "inactive" })), NOW.getTime());
  assert.deepEqual([before.title, before.hint], ["Switchboard does this job today", "Copy its settings here first. Nothing in Switchboard changes, and you can copy again."]);
  assert.deepEqual(before.steps?.map((s) => `${s.label}:${s.state}`), ["Copy the settings:now", "Switch to Agent Vault:todo", "Turn off Switchboard:todo"]);
  assert.deepEqual(
    Object.values(MESSAGES_TEXTS.takeover.actions),
    ["Take Over From Switchboard", "Copy Again", "Switch to Agent Vault", "Turn On", "Switch Back to Switchboard", "Turn Off"],
  );
  // The copied phase: what was copied, as facts; the settings for receiving say Copied (or None without a listener).
  const copied = takeoverView({ ...ON, activeIn: "switchboard", schedules: [{ scheduleId: "a", push: true }] }, read(statusOf({ state: "inactive" })), NOW.getTime());
  assert.equal(copied.title, "Settings copied");
  assert.deepEqual(copied.steps?.map((s) => s.state), ["done", "now", "todo"]);
  assert.deepEqual(copied.facts, [
    { value: "1", label: "schedule" },
    { value: "1", label: "route" },
    { value: "0", label: "projects with schedules set by agents" },
    { value: "Copied", label: "settings for receiving" },
  ]);
  const unset = takeoverView({ ...ON, activeIn: "switchboard", listenAddress: null }, read(statusOf({ state: "inactive" })), NOW.getTime());
  assert.equal(unset.facts?.[3]?.value, "None");
  const waiting = takeoverView(ON, read(statusOf({ state: "waiting-for-switchboard" })), NOW.getTime());
  assert.deepEqual([waiting.title, waiting.busy, waiting.steps?.map((s) => s.state)], ["Waiting for Switchboard to stop", true, ["done", "done", "now"]]);
  const done = takeoverView(ON, read(STATUS), NOW.getTime());
  assert.deepEqual([done.steps, done.busy, done.title], [null, false, "Agent Vault does this job"]);
});

test("each step of the move says its state in words too, so a screen reader hears which is done, current or to do", () => {
  const spoken = (values: Settings, status: TakeoverStatus) => takeoverView(values, read(status), NOW.getTime()).steps?.map((s) => s.spoken);
  assert.deepEqual(spoken({ ...ON, activeIn: "switchboard" }, statusOf({ imported: null, changedSinceImport: null, state: "inactive" })), [
    "1. Copy the settings: current step",
    "2. Switch to Agent Vault: to do",
    "3. Turn off Switchboard: to do",
  ]);
  assert.deepEqual(spoken(ON, statusOf({ state: "waiting-for-switchboard" })), ["1. Copy the settings: done", "2. Switch to Agent Vault: done", "3. Turn off Switchboard: current step"]);
});


test("while messages are off, the takeover pill is the muted Off; while on, Working", () => {
  assert.deepEqual(takeoverView(ON, read(STATUS), NOW.getTime()).pill, { tone: "success", word: "Working" });
  assert.deepEqual(takeoverView({ ...ON, stage2Enabled: false }, read(STATUS), NOW.getTime()).pill, { tone: "muted", word: "Off" });
  assert.equal(takeoverView({ ...ON, activeIn: "switchboard" }, read(statusOf({ state: "inactive" })), NOW.getTime()).pill, null);
});

test("switch back: a note names what changed here since the copy, which Switchboard does not have", () => {
  const changed = statusOf({ changedSinceImport: CHANGED });
  const named = "Changed here since the copy, so not in Switchboard: the routes (1 at the copy, 2 now). Make the changes there again if you need them.";
  for (const state of ["waiting-for-switchboard", "keys-refused"] as const) assert.equal(takeoverView(ON, read({ ...changed, state }), NOW.getTime()).note, named, state);
  const back = takeoverView({ ...ON, activeIn: "switchboard" }, read({ ...changed, state: "inactive" }), NOW.getTime());
  assert.equal(back.phase, "back");
  assert.match(back.note ?? "", /^Changed here since the copy/);
  // Once the job is here the first level stays calm, also after changes: they are named with the way back, behind More.
  const done = takeoverView(ON, read(changed), NOW.getTime());
  assert.deepEqual([done.phase, done.note], ["done", null]);
  assert.equal(done.more?.value, `Agent Vault stops this job; then turn Switchboard on again. ${named}`);
  assert.deepEqual(
    [takeoverView(ON, read(STATUS), NOW.getTime()).note, takeoverView(ON, read(STATUS), NOW.getTime()).more?.value],
    [null, "Agent Vault stops this job; then turn Switchboard on again. Changes made here since the copy are not in Switchboard."],
  );
  const all = { changed: true, schedules: { changed: true, atImport: 6, now: 5 }, pairs: { changed: true, atImport: 1, now: 2 }, projectRules: { changed: true, atImport: 2, now: 2 } };
  assert.equal(
    takeoverView(ON, read(statusOf({ changedSinceImport: all, state: "waiting-for-switchboard" })), NOW.getTime()).note,
    "Changed here since the copy, so not in Switchboard: the schedules (6 at the copy, 5 now), the routes (1 at the copy, 2 now) and the project rules (2 at the copy, 2 now). Make the changes there again if you need them.",
  );
});

test("the phase note in other tabs: Open in Messages wherever the Messages tab is the way on; waiting and back point to Paseo's plugin list", () => {
  const note = (activeIn: Settings["activeIn"], patch: Partial<TakeoverStatus>) => phaseView({ ...ON, activeIn }, read(statusOf(patch))).note;
  assert.deepEqual(note("switchboard", { imported: null, changedSinceImport: null, state: "inactive" }), {
    text: "Switchboard still does this job. Take over in the Messages tab.",
    jump: true,
  });
  assert.deepEqual(note("switchboard", { state: "inactive" }), { text: "Switchboard still does this job. Take over in the Messages tab.", jump: true });
  assert.deepEqual(note("agent-vault", { state: "waiting-for-switchboard" }), { text: "Waiting for Switchboard to stop. Turn it off in Paseo's plugin list.", jump: false });
  assert.deepEqual(note("switchboard", { state: "inactive", changedSinceImport: CHANGED }), { text: "Switchboard does this job again. Turn it on in Paseo's plugin list.", jump: false });
  assert.deepEqual(note("agent-vault", { state: "keys-refused" }), { text: "Agent Vault can't use its keys. Switch back in the Messages tab.", jump: true });
  assert.equal(note("agent-vault", { state: "active" }), null);
  // Before the status is read, or while it can't be, the note claims nothing of where the job is, and leads to the Messages tab.
  for (const activeIn of ["switchboard", "agent-vault"] as const) {
    assert.deepEqual(phaseView({ ...ON, activeIn }, { state: "reading" }).note, { text: "Reading where this job is…", jump: true });
    assert.deepEqual(phaseView({ ...ON, activeIn }, { state: "failed" }).note, { text: "Where this job is can't be read right now; the plugin log says why.", jump: true });
  }
  assert.equal(phaseView({ ...ON, activeIn: "switchboard" }, read(statusOf({ switchboardFound: false, imported: null, changedSinceImport: null }))).key, "fresh");
});

// ---- routes and the checklist ----------------------------------------------------------------------------

test("a route works only with messages on, the job here, its one rule, the listener listening and no note", () => {
  const state = (values: Settings, patch: { listener?: MessagesReads["listener"]; notes?: Known<readonly string[]>; active?: boolean } = {}) =>
    routeState(values, RULE, { active: patch.active ?? true, listener: patch.listener ?? READS.listener, notes: patch.notes ?? read([]) });
  assert.deepEqual(state(ON), { tone: "success", word: "Working", reason: null });
  assert.deepEqual(state({ ...ON, stage2Enabled: false }), { tone: "muted", word: "Off", reason: "Messages are off. Turn them on in the Messages tab." });
  assert.deepEqual(state(ON, { active: false }), { tone: "muted", word: "With Switchboard", reason: "Switchboard still sends these messages." });
  assert.equal(state({ ...ON, pairs: [RULE, RULE] }).word, "Not working");
  assert.equal(state({ ...ON, pairs: [{ ...RULE, provider: "" }] }).word, "Not working");
  const within = { ...RULE, toProject: RULE.fromProject };
  assert.deepEqual(routeState({ ...ON, pairs: [within] }, within, { active: true, listener: READS.listener, notes: read([]) }), {
    tone: "warning",
    word: "Not working",
    reason: "Messages within the project are turned off.",
  });
  assert.deepEqual(state(ON, { listener: { state: "reading" } }), { tone: "muted", word: "Checking", reason: null });
  assert.deepEqual(state(ON, { notes: { state: "reading" } }), { tone: "muted", word: "Checking", reason: null });
  assert.equal(state(ON, { listener: { state: "failed" } }).word, "Unknown");
  assert.equal(state(ON, { notes: { state: "failed" } }).word, "Unknown");
  assert.deepEqual(state(ON, { listener: read({ state: "off", text: "Off" }) }), { tone: "warning", word: "Not working", reason: "Messages aren't received now." });
  assert.deepEqual(state(ON, { notes: read(["Paseo no longer lists the receiving project."]) }), {
    tone: "warning",
    word: "Not working",
    reason: "Paseo no longer lists the receiving project.",
  });
});

test("the checklist: switched on, receives messages, agents know where to send, the secret, every route, the messages service", () => {
  assert.deepEqual(
    checklist(ON, READS).map((item) => [item.step, item.label, item.state]),
    [
      ["on", "Switched on", "done"],
      ["listener", "Receives messages", "done"],
      ["address", "Agents know where to send", "done"],
      ["token", "Secret shared with Agent Vault", "done"],
      ["routes", "Every route works", "done"],
      ["service", "Messages service chosen", "done"],
    ],
  );
  assert.deepEqual(items(ON).routes, ["done", "1 route works."]);
  const off = items({ ...ON, stage2Enabled: false });
  assert.deepEqual(off.on, ["todo", "Turn on Messages between projects above."]);
  // Messages off: what needs messages waits for them with one sentence.
  assert.deepEqual(off.listener, ["waiting", "Starts once Messages between projects is on."]);
  assert.deepEqual(off.routes, ["waiting", "Starts once Messages between projects is on."]);
  const before = items({ ...ON, activeIn: "switchboard" }, { status: read(statusOf({ state: "inactive" })) });
  assert.deepEqual(before.listener, ["waiting", "Starts once you switch to Agent Vault."]);
  assert.deepEqual(before.routes, ["waiting", "Checked once Agent Vault does this job."]);
  const waiting = items(ON, { status: read(statusOf({ state: "waiting-for-switchboard" })) });
  assert.deepEqual(waiting.listener, ["waiting", "Switchboard still receives them. This starts by itself once it stops."]);
});

test("the checklist names what to do, never an address or the token, and says what it could not read", () => {
  const missing = items({ ...ON, listenAddress: null, listenPort: null, agentAddress: null }, { listener: read({ state: "not-listening", reason: "missing", code: null, text: "Not listening" }) });
  assert.deepEqual(missing.listener, ["todo", "Set the listen address and port under Advanced."]);
  assert.deepEqual(missing.address, ["todo", "Set the listen address and port, or an address for agents, under Advanced."]);
  const taken = items(ON, { listener: read({ state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "Not listening" }) });
  assert.deepEqual(taken.listener, ["todo", "The listen address and port can't be used, for example because the port is taken; see Advanced."]);
  assert.deepEqual(items(ON, { listener: { state: "reading" } }).listener, ["checking", null]);
  assert.deepEqual(items(ON, { listener: { state: "failed" } }).listener, ["unknown", "Whether messages are received can't be read right now."]);
  assert.deepEqual(items(ON, { token: read({ set: false, usable: true }) }).token, ["todo", "Store it under Advanced, and give Agent Vault the same one."]);
  assert.deepEqual(items(ON, { token: read({ set: false, usable: false }) }).token, ["unknown", "The plugin's private folder can't be used; the plugin log says why."]);
  assert.deepEqual(items(ON, { token: { state: "failed" } }).token, ["unknown", "Whether a secret is stored can't be read right now."]);
  assert.deepEqual(items({ ...ON, pairs: [] }, { notes: read([]) }).routes, ["todo", "Allow one project to message another in Connections."]);
  const two: Settings = { ...ON, pairs: [RULE, { ...RULE, toProject: "prj_mail" }] };
  const broken = read([{ rule: RULE, notes: [] }, { rule: two.pairs[1]!, notes: [{ kind: "to-unlisted" as const, text: "Paseo no longer lists the receiving project." }] }]);
  assert.deepEqual(items(two, { notes: broken }).routes, ["todo", "1 of 2 routes work."]);
  assert.deepEqual(items({ ...ON, messagesService: null }).service, ["todo", "Choose it under Advanced: the Agent Vault service through which agents send messages."]);
  assert.deepEqual(items({ ...ON, messagesService: "mail" }).service, ["todo", "mail isn't among Agent Vault's services anymore; choose another under Advanced."]);
  assert.deepEqual(items(ON, { services: { state: "failed" } }).service, ["unknown", "Agent Vault's service list can't be read right now."]);
  // A route row jumps to Connections, where routes are set; no other row jumps.
  const jumps = checklist(two, reads({ notes: broken })).filter((item) => item.jump !== null).map((item) => [item.step, item.jump]);
  assert.deepEqual(jumps, [["routes", "connections"]]);
  // Nothing of the listener's own line (its address) or a document's addresses reaches the checklist.
  const all = JSON.stringify(checklist({ ...ON, agentAddress: "http://192.0.2.10:8787" }, reads({ listener: read({ ...LISTENING, text: "Listening on 192.0.2.10:8787" }) })));
  for (const secret of ["192.0.2.10", "127.0.0.1", "8787"]) assert.ok(!all.includes(secret), secret);
});

// ---- visuals: the pill colours of the new view models --------------------------------------------------------

test("the checklist's pills: Done in the success colour, To do in the warning colour, Waiting, Checking and Unknown muted; one slot as wide as the widest", () => {
  assert.deepEqual(CHECK_PILLS, {
    done: { tone: "success", word: "Done" },
    todo: { tone: "warning", word: "To do" },
    waiting: { tone: "muted", word: "Waiting" },
    checking: { tone: "muted", word: "Checking" },
    unknown: { tone: "muted", word: "Unknown" },
  });
  assert.deepEqual(CHECK_WORDS, ["Done", "To do", "Waiting", "Checking", "Unknown"]);
  const colors = { surface0: "#ffffff", surface1: "#f7f7f7", surface2: "#eeeeee", border: "#dddddd", foreground: "#111111", foregroundMuted: "#666666", accent: "#2f6feb", accentForeground: "#ffffff", statusSuccess: "#3e704a", statusWarning: "#7b5d39", statusDanger: "#9d433b" };
  // A done item reads in the success colour, one to do in the warning colour, the others muted: the word carries it too.
  assert.equal(pillColors(CHECK_PILLS.done.tone, colors).text, colors.statusSuccess);
  assert.equal(pillColors(CHECK_PILLS.todo.tone, colors).text, colors.statusWarning);
  for (const state of ["waiting", "checking", "unknown"] as const) assert.equal(pillColors(CHECK_PILLS[state].tone, colors).text, colors.foregroundMuted);
});

// ---- the Overview tiles (Switchboard's `overview`) ---------------------------------------------------------------

const ROW: ScheduleListRow = {
  id: "a",
  name: "check",
  agent: false,
  project: null,
  cron: null,
  timezone: null,
  everyMs: null,
  status: "active",
  nextRunAt: null,
  lastRun: { at: "2026-12-05T11:00:00.000Z", result: "report" },
  recent: ["report"],
  lastSilentAt: null,
};
const TIDIED: Settings = { ...ON, schedules: [{ scheduleId: "a", push: true }, { scheduleId: "b", push: true }] };
const listOf = (schedules: ScheduleListRow[]) => read({ listed: true, runsRead: true, schedules });
const runs = (values: Settings, list = listOf([ROW, { ...ROW, id: "b" }]), status: Known<TakeoverStatus> = read(STATUS)) => {
  const tile = runsTile(values, list, status, NOW);
  return { tone: tile.tone, pill: tile.pill, line: tile.line };
};

test("the Overview tiles: Scheduled runs and Messages, titled as their tabs, beside the plugin's other tiles", () => {
  const runsTab = SETTINGS_TABS.find((tab) => tab.id === "runs")!.title;
  const messagesTab = SETTINGS_TABS.find((tab) => tab.id === "messages")!;
  assert.deepEqual([messagesTab.title, messagesTab.icon], ["Messages", "MessagesSquare"]);
  assert.deepEqual([runsTile(TIDIED, listOf([ROW]), read(STATUS), NOW).title, runsTile(TIDIED, listOf([ROW]), read(STATUS), NOW).id], [runsTab, "runs"]);
  const messages = messagesTile(ON, { ...READS, threads: read([]) });
  assert.deepEqual([messages.title, messages.id], ["Messages", "messages"]);
});

test("Scheduled runs tile: the schedules tidied up and those that need a look or wait for their first run", () => {
  assert.deepEqual(runs(TIDIED), { tone: "success", pill: "Working", line: "Tidies up 2 schedules" });
  assert.deepEqual(runs({ ...TIDIED, schedules: [] }), { tone: "muted", pill: "Off", line: "No schedule is tidied up yet" });
  // One schedule that needs a look is named, so the owner knows which; more are counted.
  const five = { ...ROW, id: "b", name: "morning report", recent: ["report", "report", "report", "report", "report"] as ScheduleListRow["recent"] };
  assert.deepEqual(runs(TIDIED, listOf([ROW, five])), { tone: "warning", pill: "Needs a look", line: 'Tidies up 2 schedules · "morning report" needs a look' });
  assert.deepEqual(runs(TIDIED, listOf([{ ...five, id: "a", name: null }, five])), { tone: "warning", pill: "Needs a look", line: "Tidies up 2 schedules · 2 need a look" });
  // A schedule set to tidy up that Paseo no longer has needs a look too.
  assert.deepEqual(runs(TIDIED, listOf([ROW])), { tone: "warning", pill: "Needs a look", line: "Tidies up 1 schedule · 1 needs a look" });
  assert.deepEqual(runs(TIDIED, { state: "failed" }), { tone: "danger", pill: "Problem", line: "Paseo's schedules can't be read" });
  assert.deepEqual(runs(TIDIED, read({ listed: false, runsRead: false, schedules: [] })), { tone: "danger", pill: "Problem", line: "Paseo's schedules can't be read" });
  assert.deepEqual(runs(TIDIED, { state: "reading" }), { tone: "muted", pill: "Checking", line: "Checking…" });
});

test("Scheduled runs tile: agent schedules count without being picked; a schedule that never ran waits for its first run", () => {
  const agentRow = { ...ROW, id: "x", name: "daily check", agent: true };
  assert.deepEqual(runs(TIDIED, listOf([ROW, { ...ROW, id: "b" }, agentRow])).line, "Tidies up 3 schedules");
  const none = { ...ON, schedules: [] };
  assert.deepEqual(runs(none, listOf([{ ...agentRow, recent: ["error"] }])), { tone: "warning", pill: "Needs a look", line: 'Tidies up 1 schedule · "daily check" needs a look' });
  const fresh = { ...ROW, lastRun: null, recent: [] };
  assert.deepEqual(runs(TIDIED, listOf([fresh, { ...ROW, id: "b" }])), { tone: "muted", pill: "Waits for first run", line: 'Tidies up 2 schedules · "check" waits for first run' });
  assert.deepEqual(runs(TIDIED, listOf([fresh, { ...fresh, id: "b" }])).line, "Tidies up 2 schedules · 2 wait for first run");
  // Runs that could not be read show none: that is not waiting.
  assert.deepEqual(runs(TIDIED, read({ listed: true, runsRead: false, schedules: [fresh, { ...fresh, id: "b" }] })).pill, "Working");
});

test("Scheduled runs tile: while Switchboard does the job, the phase's sentence and With Switchboard", () => {
  const status = read(statusOf({ imported: null, changedSinceImport: null, state: "inactive" }));
  assert.deepEqual(runs({ ...TIDIED, activeIn: "switchboard" }, listOf([ROW]), status), {
    tone: "muted",
    pill: "With Switchboard",
    line: "Switchboard still does this job. Take over in the Messages tab.",
  });
  assert.deepEqual(runs(TIDIED, listOf([ROW]), read(statusOf({ state: "waiting-for-switchboard" }))).line, "Waiting for Switchboard to stop. Turn it off in Paseo's plugin list.");
});

const THREAD: ThreadRow = {
  agentId: "t1",
  title: null,
  fromProject: { id: "p1", name: "Alpha" },
  toProject: { id: "p2", name: "Beta" },
  fromAgent: "a1",
  created: "2026-12-05T10:00:00.000Z",
  repliesLeft: 5,
  done: false,
  state: "working",
  origin: "open",
};
const message = (values: Settings, patch: Partial<MessagesReads & { threads: Known<readonly ThreadRow[]> }> = {}) => {
  const tile = messagesTile(values, { ...READS, threads: read([]), ...patch });
  return { tone: tile.tone, pill: tile.pill, line: tile.line };
};

test("Messages tile: off, a phase of the takeover, steps left, routes that do not work, or working with the open threads", () => {
  assert.deepEqual(message({ ...ON, stage2Enabled: false }), { tone: "muted", pill: "Off", line: "Optional: lets projects that run apart message each other." });
  assert.deepEqual(message({ ...ON, activeIn: "switchboard" }, { status: read(statusOf({ state: "inactive" })) }), {
    tone: "muted",
    pill: "With Switchboard",
    line: "Switchboard still does this job. Take over in the Messages tab.",
  });
  // A host without Switchboard that never turned it on: off, as an optional part.
  const fresh = read(statusOf({ switchboardFound: false, imported: null, changedSinceImport: null, state: "inactive" }));
  assert.deepEqual(message({ ...ON, activeIn: "switchboard" }, { status: fresh }).pill, "Off");
  assert.deepEqual(message(ON, { status: read(statusOf({ state: "keys-refused" })) }), {
    tone: "danger",
    pill: "Problem",
    line: "Agent Vault can't use its keys. Switch back in the Messages tab.",
  });
  // An unfinished setup is not broken and may just be unused: the calm state, with the next step in everyday words.
  assert.deepEqual(message({ ...ON, agentAddress: null, listenAddress: null, listenPort: null }, { listener: read({ state: "not-listening", reason: "missing", code: null, text: "" }) }), {
    tone: "pending",
    pill: "Not finished",
    line: "Not finished. Next: set where messages are received, then 1 more. No Agent Vault? Turn it off.",
  });
  assert.deepEqual(message(ON, { token: read({ set: false, usable: true }) }).line, "Not finished. Last step: store the secret Agent Vault sends. No Agent Vault? Turn it off.");
  assert.deepEqual(message({ ...ON, pairs: [] }, { notes: read([]) }).line, "Not finished. Last step: allow one project to message another. No Agent Vault? Turn it off.");
  // "Last step" only when nothing else is open: an item still being read may be one more.
  assert.deepEqual(message(ON, { token: read({ set: false, usable: true }), services: { state: "reading" } }).line, "Not finished. Next: store the secret Agent Vault sends. No Agent Vault? Turn it off.");
  assert.deepEqual(message(ON, { notes: { state: "reading" } }), { tone: "muted", pill: "Checking", line: "Checking…" });
  assert.deepEqual(message(ON, { notes: { state: "failed" } }), { tone: "danger", pill: "Problem", line: "Could not check everything" });
  // A listener that was set up and stopped (its port taken, say) is broken, not an unfinished setup.
  assert.deepEqual(message(ON, { listener: read({ state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "" }) }), {
    tone: "danger",
    pill: "Problem",
    line: "Set up, but messages aren't received",
  });
  const two: Settings = { ...ON, pairs: [RULE, { ...RULE, toProject: "prj_mail" }] };
  const broken = read([{ rule: RULE, notes: [] }, { rule: two.pairs[1]!, notes: [{ kind: "to-unlisted" as const, text: "x" }] }]);
  assert.deepEqual(message(two, { notes: broken }), { tone: "warning", pill: "Needs a look", line: "1 of 2 routes work · 0 open threads" });
  assert.deepEqual(message(ON, { threads: read([THREAD, { ...THREAD, agentId: "t2", state: "archived" }]) }), { tone: "success", pill: "Working", line: "1 route works · 1 open thread" });
  assert.deepEqual(message(ON, { threads: { state: "failed" } }).line, "1 route works");
  // Schedules set by agents, by the projects that allow them.
  const rules = { enabled: true, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [] };
  assert.deepEqual(message({ ...ON, agentSchedules: { p1: rules, p2: rules } }).line, "1 route works · 0 open threads · schedules set by agents in 2 projects");
});

// ---- the service token: only whether one is stored -------------------------------------------------------------

test("the token form shows only Stored or Not stored, never a token; Store Token or Replace Token", () => {
  const done = phaseView(ON, read(STATUS));
  assert.deepEqual(tokenView(read({ set: true, usable: true }), done), { pill: { tone: "success", word: "Stored" }, note: null, action: "Replace Token", writable: true });
  assert.deepEqual(tokenView(read({ set: false, usable: true }), done), { pill: { tone: "warning", word: "Not stored" }, note: null, action: "Store Token", writable: true });
  assert.deepEqual(tokenView(read({ set: false, usable: false }), done), {
    pill: null,
    note: "The plugin's private folder can't be used; the plugin log says why.",
    action: null,
    writable: true,
  });
  assert.deepEqual(tokenView({ state: "reading" }, done), { pill: null, note: "Checking…", action: null, writable: true });
  assert.deepEqual(tokenView({ state: "failed" }, done), { pill: null, note: "Whether a secret is stored can't be read right now.", action: null, writable: true });
  assert.deepEqual(MESSAGES_TEXTS.token.stored, "Token stored");
});

// ---- the listener's typed fields (Switchboard's `draft`, the save and lock parts) ---------------------------------

/** Saved settings as the tab reads them: messages on at 192.0.2.10:8787, 6 requests per hour. */
const SAVED: Settings = { ...ON, listenAddress: "192.0.2.10", listenPort: 8787, agentAddress: null, rateLimitPerHour: 6 };
const NONE: Draft = {};

test("one typed field counts as changed; typing the saved value back is no change", () => {
  const typed = withEdit(NONE, SAVED, "listenPort", "9000");
  assert.deepEqual(changedFields(typed, SAVED), ["listenPort"]);
  assert.deepEqual(changedFields(withEdit(typed, SAVED, "listenPort", "8787"), SAVED), []);
});

test("a save writes only the changed fields over the values saved now; a value saved elsewhere meanwhile stays", () => {
  const draft = withEdit(withEdit(NONE, SAVED, "listenPort", "9000"), SAVED, "agentAddress", " https://example.com ");
  // Saved elsewhere since the draft began: another rate and the switch.
  const now: Settings = { ...SAVED, rateLimitPerHour: 10, stage2Enabled: false };
  const result = saveDraft(now, draft, changedFields(draft, now));
  assert.deepEqual([result.saved, result.refused, result.problem], [["listenPort", "agentAddress"], [], null]);
  assert.deepEqual(result.next, { ...now, listenPort: 9000, agentAddress: "https://example.com" });
});

test("an invalid port next to a valid rate: the rate is saved, the port is refused with its problem", () => {
  const draft = withEdit(withEdit(NONE, SAVED, "listenPort", "70000"), SAVED, "rateLimitPerHour", "12");
  const result = saveDraft(SAVED, draft, changedFields(draft, SAVED));
  assert.deepEqual([result.saved, result.refused], [["rateLimitPerHour"], ["listenPort"]]);
  assert.deepEqual(result.next, { ...SAVED, rateLimitPerHour: 12 });
});

test("the checks: port 1 to 65535 or empty, rate 1 to 1000, the address for agents a plain origin or empty, at most 255 characters", () => {
  for (const [field, min, max] of [["listenPort", 1, 65535], ["rateLimitPerHour", 1, 1000]] as const) {
    for (const ok of [String(min), String(max), ` ${max} `]) assert.equal(problemOf(field, ok), null, `${field} ${ok}`);
    for (const bad of [String(min - 1), String(max + 1), "1.5", "abc"]) assert.notEqual(problemOf(field, bad), null, `${field} ${bad}`);
  }
  assert.equal(problemOf("listenPort", ""), null);
  assert.notEqual(problemOf("rateLimitPerHour", ""), null);
  for (const ok of ["", " ", "http://127.0.0.1:8787", "https://example.com", " https://example.com:8443 "]) assert.equal(problemOf("agentAddress", ok), null, ok);
  for (const bad of ["example.com", "ftp://example.com", "http://user:pw@example.com", "https://example.com/path", `https://${"a".repeat(260)}.example.com`]) {
    assert.notEqual(problemOf("agentAddress", bad), null, bad);
  }
  assert.equal(problemOf("listenAddress", "anything"), null);
  assert.notEqual(problemOf("listenAddress", "a".repeat(256)), null);
});

test("after a save, the other edits and a refused value stay unsaved; a discard shows the values saved now", () => {
  let draft = withEdit(NONE, SAVED, "listenPort", "9000");
  draft = withEdit(draft, SAVED, "rateLimitPerHour", "0");
  const result = saveDraft(SAVED, draft, LISTENER_FIELDS);
  assert.deepEqual([result.saved, result.refused], [["listenPort"], ["rateLimitPerHour"]]);
  const after = afterSave(draft, result.saved);
  assert.deepEqual(changedFields(after, result.next), ["rateLimitPerHour"]);
  assert.equal(shownText(after, result.next, "listenPort"), "9000");
  assert.equal(shownText(after, result.next, "rateLimitPerHour"), "0");
  const now: Settings = { ...SAVED, listenPort: 8800 };
  const discarded = afterDiscard(draft, LISTENER_FIELDS);
  assert.deepEqual(changedFields(discarded, now), []);
  assert.equal(shownText(discarded, now, "listenPort"), "8800");
});

test("an empty address or port saves as not set; the address is trimmed and not checked here", () => {
  const draft = withEdit(withEdit(NONE, SAVED, "listenAddress", " not-an-address "), SAVED, "listenPort", "");
  const result = saveDraft(SAVED, draft, changedFields(draft, SAVED));
  assert.equal(result.next.listenAddress, "not-an-address");
  assert.equal(result.next.listenPort, null);
  const cleared = saveDraft(SAVED, withEdit(NONE, SAVED, "agentAddress", "https://example.com"), LISTENER_FIELDS);
  assert.equal(saveDraft(cleared.next, withEdit(NONE, cleared.next, "agentAddress", ""), LISTENER_FIELDS).next.agentAddress, null);
});

test("lock: while Switchboard does the job a save writes nothing and says so in one sentence; Advanced can't be hidden while something is unsaved", () => {
  const draft = withEdit(NONE, SAVED, "listenPort", "9000");
  const inactive = { ...SAVED, activeIn: "switchboard" as const };
  const result = saveDraft(inactive, draft, LISTENER_FIELDS);
  assert.equal(result.next, inactive);
  assert.deepEqual([result.saved, result.problem], [[], SCHEDULE_WRITE_TEXTS.inactive]);
  // The setup folds only with nothing unsaved: neither a typed field nor a typed token.
  assert.deepEqual(advancedView({ open: true, changed: [], tokenTyped: false }), { open: true, canClose: true, hint: null });
  assert.deepEqual(advancedView({ open: true, changed: ["listenPort"], tokenTyped: false }), { open: true, canClose: false, hint: "Save or discard your changes before you hide them." });
  assert.deepEqual(advancedView({ open: true, changed: [], tokenTyped: true }).canClose, false);
  assert.deepEqual(advancedView({ open: false, changed: [], tokenTyped: false }), { open: false, canClose: true, hint: null });
});

test("every save is safe on any document: it reads back as written, changes only the listener's fields, and nothing while Switchboard does the job", () => {
  const text = fc.oneof(fc.constantFrom("", " ", "8787", "0", "70000", "12", "http://127.0.0.1:8787", "https://example.com", "x".repeat(300)), fc.string({ maxLength: 40 }));
  fc.assert(
    fc.property(
      fc.constantFrom<Settings["activeIn"]>("switchboard", "agent-vault"),
      fc.record({ listenAddress: text, listenPort: text, agentAddress: text, rateLimitPerHour: text }, { requiredKeys: [] }),
      (activeIn, typed) => {
        const doc: Settings = { ...SAVED, activeIn };
        const draft = Object.entries(typed).reduce<Draft>((d, [field, value]) => withEdit(d, doc, field as (typeof LISTENER_FIELDS)[number], value), NONE);
        const result = saveDraft(doc, draft, LISTENER_FIELDS);
        if (activeIn === "switchboard") return result.next === doc && result.saved.length === 0;
        const parsed = settingsSchema.parse(result.next);
        const { listenAddress: _a, listenPort: _p, agentAddress: _g, rateLimitPerHour: _r, ...rest } = parsed;
        const { listenAddress: _a2, listenPort: _p2, agentAddress: _g2, rateLimitPerHour: _r2, ...before } = doc;
        assert.deepEqual(rest, before);
        return result.saved.every((field) => result.refused.indexOf(field) < 0);
      },
    ),
    params,
  );
});

// ---- the other writes of the tab --------------------------------------------------------------------------------

test("the switch, the push language and the messages service: each a change of the document as saved, refused while Switchboard does the job", () => {
  assert.deepEqual(setMessagesOn(ON, false), { values: { ...ON, stage2Enabled: false }, problem: null });
  assert.equal(setMessagesOn(ON, true).values, ON);
  assert.deepEqual(setPushLanguage(ON, "de"), { values: { ...ON, pushLanguage: "de" }, problem: null });
  assert.deepEqual(setMessagesService(ON, "github"), { values: { ...ON, messagesService: "github" }, problem: null });
  assert.deepEqual(setMessagesService(ON, null), { values: { ...ON, messagesService: null }, problem: null });
  assert.deepEqual(setMessagesService(ON, "Not A Name"), { values: ON, problem: "This isn't a name of an Agent Vault service" });
  const inactive: Settings = { ...ON, activeIn: "switchboard" };
  for (const changed of [setMessagesOn(inactive, false), setPushLanguage(inactive, "de"), setMessagesService(inactive, "github")]) {
    assert.deepEqual(changed, { values: inactive, problem: SCHEDULE_WRITE_TEXTS.inactive });
  }
});

// ---- a host without Switchboard ---------------------------------------------------------------------------------

test("on a host without Switchboard nothing speaks of it: the start while the port is not free, refused keys, the phase note, the checklist and the locked sentence", () => {
  const alone = statusOf({ switchboardFound: false, imported: null, changedSinceImport: null });
  for (const state of ["waiting-for-switchboard", "inactive", "keys-refused"] as const) {
    const view = takeoverView(ON, read({ ...alone, state }), NOW.getTime());
    const said = JSON.stringify([view.title, view.hint, view.steps, view.note, view.more, view.actions.map((action) => MESSAGES_TEXTS.takeover.actions[action])]);
    assert.ok(!said.includes("Switchboard"), `${state}: ${said}`);
    const note = phaseView(ON, read({ ...alone, state })).note;
    assert.ok(note !== null && !note.text.includes("Switchboard") && note.jump, `${state}: ${JSON.stringify(note)}`);
    const listener = items(ON, { status: read({ ...alone, state }) }).listener;
    assert.ok(!String(listener?.[1]).includes("Switchboard"), `${state}: ${String(listener?.[1])}`);
    const tile = message(ON, { status: read({ ...alone, state }) });
    assert.ok(tile.pill !== "With Switchboard" && !tile.line.includes("Switchboard"), `${state}: ${JSON.stringify(tile)}`);
  }
  const starting = takeoverView(ON, read({ ...alone, state: "waiting-for-switchboard" }), NOW.getTime());
  assert.deepEqual([starting.phase, starting.busy, starting.steps, starting.actions], ["starting", true, null, ["turn-off"]]);
  // The controls this plugin does not let be used: the one sentence names Switchboard only where it does the job.
  const off: Settings = { ...ON, activeIn: "switchboard" };
  for (const status of [read({ ...alone, state: "inactive" as const }), { state: "reading" as const }, { state: "failed" as const }]) {
    const { locked, note } = phaseView(off, status);
    assert.ok(locked !== null && !locked.includes("Switchboard"), `${status.state}: ${locked}`);
    assert.ok(!note!.text.includes("Switchboard"), status.state);
  }
  assert.equal(phaseView(off, read(statusOf({ state: "inactive" }))).locked, "Switchboard does this job now, so this can't be changed here.");
  assert.equal(phaseView(ON, read(STATUS)).locked, null);
});

// ---- what the tab reads again -------------------------------------------------------------------------------------

test("the token's state is read again after every copy from Switchboard, which may take its token over", () => {
  const fresh = statusOf({ imported: null, changedSinceImport: null, state: "inactive" });
  assert.notDeepEqual(tokenKey(fresh), tokenKey(STATUS));
  assert.notDeepEqual(tokenKey(STATUS), tokenKey(statusOf({ imported: { at: "2026-12-05T11:00:00.000Z" } })));
  // Nothing else of the status reads it again.
  assert.deepEqual(tokenKey(STATUS), tokenKey(statusOf({ state: "waiting-for-switchboard", changedSinceImport: CHANGED })));
  assert.deepEqual(tokenKey(undefined), tokenKey(fresh));
});

test("the listener's state is read again every 2 s while it differs from what the saved document asks for, since the part applies it a moment later", () => {
  const OFF = { state: "off" as const, text: "Off" };
  assert.equal(listenerPollMs(ON, LISTENING), false);
  assert.equal(listenerPollMs(ON, OFF), 2000);
  assert.equal(listenerPollMs(ON, { state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "" }), 2000);
  for (const values of [{ ...ON, stage2Enabled: false }, { ...ON, activeIn: "switchboard" as const }, { ...ON, listenPort: null }]) {
    assert.equal(listenerPollMs(values, OFF), false);
    assert.equal(listenerPollMs(values, LISTENING), 2000);
  }
  assert.equal(listenerPollMs(ON, undefined), false);
  // And the tab reads everything again on Check Again.
  const screen = functionIn("client/sb-messages-screen.tsx", "Messages");
  const again = jsxIn(screen, "Button").filter((b) => b.attributes.get("label") === "MESSAGES_TEXTS.checkAgain");
  assert.deepEqual(again.map((b) => b.attributes.get("onPress")), ["refresh"]);
});

// ---- source checks of the screen ------------------------------------------------------------------------------------

const SCREEN = "client/sb-messages-screen.tsx";
const screenCode = () => readFileSync(join(ROOT, SCREEN), "utf8");

/** Every write of the document in `code` (a call of `updateChanged` or `update`) that does not run inside a function handed to `one`. */
function writesBesideOne(code: string): string[] {
  const source = parseSource(SCREEN, code);
  const insideOne = (node: ts.Node): boolean => {
    for (let at = node.parent; at !== undefined; at = at.parent) {
      if (ts.isCallExpression(at) && ts.isIdentifier(at.expression) && at.expression.text === "one" && at.arguments.some((a) => a.pos <= node.pos && node.end <= a.end)) return true;
    }
    return false;
  };
  return nodesIn(source)
    .filter((n): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["updateChanged", "update"].includes(n.expression.text))
    .filter((call) => !insideOne(call))
    .map((call) => `${source.getLineAndCharacterOfPosition(call.getStart()).line + 1}: ${printed(call.expression)}`);
}

test("one write at a time in the Messages tab: every write of the document runs inside the tab's one runner, so no control writes beside another", () => {
  assert.deepEqual(writesBesideOne(screenCode()), []);
  // The check finds a write beside the runner, however it is awaited.
  assert.equal(writesBesideOne("const save = async () => { const said = await updateChanged(update, change, text); };").length, 1);
  assert.equal(writesBesideOne("const save = () => one(async () => { await update(change); });").length, 0);
});

/** What in the token form `fn` could show or echo the typed token: a field that does not hide it, or the token reaching anything but `setToken`. */
function tokenLeaks(fn: ts.FunctionDeclaration): string[] {
  const found: string[] = [];
  for (const input of jsxIn(fn, "SettingsInput")) {
    if (input.attributes.get("secureTextEntry") !== "true") found.push("a field that does not hide the token");
    for (const name of ["value", "initialValue", "defaultValue"]) if (input.attributes.has(name)) found.push(`a field given a ${name}`);
  }
  const nodes = nodesIn(fn);
  const isAssigned = (n: ts.Node) => ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && n.parent.left === n;
  // The typed token is read once, into `token`.
  for (const n of nodes) {
    if (ts.isPropertyAccessExpression(n) && printed(n) === "typed.current" && !isAssigned(n)) {
      if (!(ts.isVariableDeclaration(n.parent) && n.parent.name.getText() === "token")) found.push(`typed.current read: ${printed(n.parent)}`);
    }
  }
  // `token` and the field's text reach only a trim, the ref and the call of setToken.
  const sendsToken = (n: ts.Node) => ts.isShorthandPropertyAssignment(n.parent) && ts.isObjectLiteralExpression(n.parent.parent) && ts.isCallExpression(n.parent.parent.parent) && printed(n.parent.parent.parent.expression) === "setToken";
  const trimmed = (n: ts.Node) => ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n && n.parent.name.text === "trim";
  const intoRef = (n: ts.Node) => ts.isBinaryExpression(n.parent) && n.parent.right === n && printed(n.parent.left) === "typed.current";
  for (const n of nodes) {
    if (!ts.isIdentifier(n) || !["token", "text"].includes(n.text)) continue;
    if (ts.isVariableDeclaration(n.parent) || ts.isParameter(n.parent) || (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) continue;
    if (sendsToken(n) || trimmed(n) || intoRef(n)) continue;
    found.push(`${n.text} reaches ${printed(n.parent)}`);
  }
  return found;
}

test("MT4: the token form never shows or echoes a token: the field hides it, the typed token reaches only setToken, and no text the form shows or says holds it", () => {
  const code = screenCode();
  assert.deepEqual(tokenLeaks(functionIn(SCREEN, "TokenCard", code)), []);
  // The check finds each way the token could be shown or said.
  const leaking = (from: string, to: string) => {
    assert.ok(code.includes(from), from);
    return tokenLeaks(functionIn(SCREEN, "TokenCard", code.replace(from, to))).length;
  };
  assert.ok(leaking("            secureTextEntry\n", "") > 0);
  assert.ok(leaking("hint={K.sendHint}", "hint={typed.current}") > 0);
  assert.ok(leaking("await setToken({ token });", "await setToken({ token });\n          toast.show(`${K.stored}: ${token}`);") > 0);
  assert.ok(leaking("typed.current = text;", "typed.current = text;\n              toast.show(text);") > 0);
});

// ---- one table: per phase, what every surface shows and allows ------------------------------------------------------

/**
 * Every phase of the takeover and the status still read or not readable, under the document with the job here and
 * there, Switchboard found or not, copied or not, changed or not; `from`, whether the job came from Switchboard
 * (null while that is not read).
 */
function phaseCases(): { label: string; values: Settings; status: Known<TakeoverStatus>; from: boolean | null }[] {
  const cases: { label: string; values: Settings; status: Known<TakeoverStatus>; from: boolean | null }[] = [];
  for (const activeIn of ["switchboard", "agent-vault"] as const) {
    const values: Settings = { ...ON, activeIn };
    for (const state of ["reading", "failed"] as const) cases.push({ label: `${activeIn} ${state}`, values, status: { state }, from: null });
    for (const state of TAKEOVER_STATES) {
      for (const switchboardFound of [true, false]) {
        for (const imported of [null, { at: "2026-12-05T10:42:00.000Z" }]) {
          for (const changedSinceImport of imported === null ? [null] : [STATUS.changedSinceImport, CHANGED]) {
            const label = `${activeIn} ${state} ${switchboardFound ? "found" : "none"} ${imported === null ? "new" : changedSinceImport?.changed ? "changed" : "copied"}`;
            cases.push({ label, values, status: read(statusOf({ state, switchboardFound, imported, changedSinceImport })), from: switchboardFound || imported !== null });
          }
        }
      }
    }
  }
  return cases;
}

/** Where other tabs offer Open in Messages: wherever the Messages tab is the way on (none once done). */
const JUMPS: Record<string, boolean> = {
  fresh: true,
  before: true,
  copied: true,
  starting: true,
  "keys-refused": true,
  "keys-refused-alone": true,
  reading: true,
  failed: true,
  waiting: false,
  back: false,
};

test("MT1: one table says per phase what every surface shows and allows: no Switchboard where the job is not from it or the status is unread, Open in Messages where the Messages tab is the way on, the token writable only once done, no plugin's pill while unread", () => {
  const seen = new Set<string>();
  for (const { label, values, status, from } of phaseCases()) {
    const view = phaseView(values, status);
    seen.add(`${view.key}:${from}`);
    const unread = status.state !== "read";
    const tiles = view.tiles === null ? [] : [view.tiles.runs, view.tiles.messages];
    const said = [view.note?.text, view.locked, view.tokenLocked, ...tiles.flatMap((tile) => [tile.line, tile.pill])].filter((text) => text !== undefined && text !== null);
    if (unread || from === false) for (const text of said) assert.ok(!text.includes("Switchboard"), `${label}: ${text}`);
    // Other tabs: the phase's sentence, and Open in Messages where the Messages tab is the way on; nothing once done.
    if (view.key === "done") assert.deepEqual([view.note, view.tiles], [null, null], label);
    else assert.equal(view.note?.jump, JUMPS[view.key], label);
    // The token only where the server takes it; the document's controls as the document allows; each lock says why once.
    assert.equal(view.tokenWritable, view.key === "done", label);
    assert.equal(view.settingsWritable, values.activeIn === "agent-vault", label);
    assert.equal(view.locked === null, view.settingsWritable, label);
    assert.equal(view.tokenLocked !== null, view.settingsWritable && !view.tokenWritable, label);
    // While unread nothing claims where the job is: one sentence that says only that, and the word for a state not read.
    if (unread) {
      const sentence = status.state === "reading" ? PHASE_TEXTS.reading : PHASE_TEXTS.unread;
      assert.deepEqual([view.note?.text, ...tiles.map((tile) => tile.line)], [sentence, sentence, sentence], label);
      assert.deepEqual(tiles.map((tile) => tile.pill), status.state === "reading" ? ["Checking", "Checking"] : ["Unknown", "Unknown"], label);
    }
    // Every surface reads its piece from the record: the tiles, Scheduled runs' notice and its lock, the token form.
    const runs = runsTile(values, listOf([ROW]), status, NOW);
    const messages = messagesTile(values, { ...READS, status, threads: read([]) });
    if (view.tiles !== null) {
      assert.deepEqual({ tone: runs.tone, pill: runs.pill, line: runs.line }, view.tiles.runs, label);
      assert.deepEqual({ tone: messages.tone, pill: messages.pill, line: messages.line }, view.tiles.messages, label);
    }
    const tab = runsView({ values, list: null, failed: null, updatedAt: null, now: NOW, zone: "UTC", status });
    assert.deepEqual([tab.phase, tab.active], [view.note, view.settingsWritable], label);
    const token = tokenView(read({ set: false, usable: true }), view);
    assert.deepEqual([token.writable, token.note], [view.tokenWritable, view.tokenLocked], label);
  }
  // Every phase and the status unread, each the ways it can come about: from Switchboard or turned on without it.
  assert.deepEqual([...seen].sort(), [
    "back:true",
    "before:true",
    "copied:true",
    "done:false",
    "done:true",
    "failed:null",
    "fresh:false",
    "keys-refused-alone:false",
    "keys-refused:true",
    "reading:null",
    "starting:false",
    "waiting:true",
  ]);
});

test("the token form is writable only where the server takes the token, once Agent Vault does the job; elsewhere locked with the phase's one sentence", () => {
  const alone = statusOf({ switchboardFound: false, imported: null, changedSinceImport: null });
  const token = (status: Known<TakeoverStatus>) => tokenView(read({ set: true, usable: true }), phaseView(ON, status));
  assert.deepEqual([token(read(STATUS)).writable, token(read(STATUS)).note], [true, null]);
  for (const status of [read({ ...alone, state: "waiting-for-switchboard" as const }), read({ ...alone, state: "keys-refused" as const }), read(statusOf({ state: "keys-refused" })), { state: "reading" as const }]) {
    const view = token(status);
    assert.equal(view.writable, false, JSON.stringify(status));
    assert.ok(view.note !== null && !view.note.includes("Switchboard"), JSON.stringify(view));
  }
});

// ---- the source check: one home decides where the job is --------------------------------------------------------

/** Which field of where the job is `declaration` is: the takeover status's `switchboardFound`, `imported` or `state`, or the document's `activeIn`. */
function jobField(declaration: ts.Declaration): string | null {
  if (!ts.isPropertyAssignment(declaration) || !ts.isIdentifier(declaration.name)) return null;
  const name = declaration.name.text;
  const file = declaration.getSourceFile().fileName;
  if (name === "activeIn") return file.endsWith("/shared/switchboard/settings.ts") ? name : null;
  if (!["switchboardFound", "imported", "state"].includes(name) || !file.endsWith("/shared/switchboard/rpc.ts")) return null;
  for (let at: ts.Node | undefined = declaration; at !== undefined; at = at.parent) {
    if (ts.isVariableDeclaration(at)) return ts.isIdentifier(at.name) && at.name.text === "takeoverStatusRpc" ? name : null;
  }
  return null;
}

/** The named function a node stands in. */
function holderOf(node: ts.Node): string {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name !== undefined) return at.name.text;
    if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) && at.initializer !== undefined && (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))) return at.name.text;
  }
  return "(top)";
}

/** Every read in `file` of a field that says where the job is, followed by its symbol (under any name, destructured or indexed), as `file:function: field`. */
function jobReads(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const found: string[] = [];
  for (const node of nodesIn(file)) {
    let symbol: ts.Symbol | undefined;
    if (ts.isPropertyAccessExpression(node)) symbol = checker.getSymbolAtLocation(node.name);
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) symbol = checker.getSymbolAtLocation(node.argumentExpression);
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = node.propertyName ?? node.name;
      if (ts.isIdentifier(name)) symbol = checker.getNonNullableType(checker.getTypeAtLocation(node.parent)).getProperty(name.text);
    }
    const field = symbol?.declarations?.map(jobField).find((f) => f !== null);
    if (field !== undefined && field !== null) found.push(`${file.fileName.slice(CLIENT.length + 1)}:${holderOf(node)}: ${field}`);
  }
  return [...new Set(found)];
}

/**
 * The reads of where the job is outside client/sb-phase.ts, each for a reason that is no text or lock of a phase: the
 * takeover card's Copy Again (only while Switchboard is found) and the copy's time; how often the status and the
 * listener are read again and the listener's query key; the writes' own guards on the document as saved; and the
 * checklist, which while the status is unread says what the document alone says.
 */
const JOB_READS_ALLOWED = [
  "sb-messages-reads.ts:useMessagesReads: activeIn",
  "sb-messages-reads.ts:useTakeoverStatus: activeIn",
  "sb-messages-reads.ts:useTakeoverStatus: state",
  "sb-messages-view.ts:importedInto: activeIn",
  "sb-messages-view.ts:listenerPollMs: activeIn",
  "sb-messages-view.ts:phaseFor: activeIn",
  "sb-messages-view.ts:saveDraft: activeIn",
  "sb-messages-view.ts:takeoverView: imported",
  "sb-messages-view.ts:takeoverView: switchboardFound",
];

test("MT1: the check of where the job is read finds a read of the takeover's status or the document's activeIn, however it is written, and nothing else", () => {
  const head = 'import type { z } from "zod";\nimport type { TakeoverStatus, listenerStatusRpc } from "../shared/switchboard/rpc";\nimport type { Settings } from "../shared/switchboard/settings";\nimport type { Known } from "./sb-phase";\n';
  const cases: [string, number][] = [
    ['declare const s: TakeoverStatus;\nexport const t = s.switchboardFound ? "a" : "b";', 1],
    ["declare const s: TakeoverStatus | undefined;\nexport const t = s?.imported;", 1],
    ["declare const s: TakeoverStatus;\nexport const { imported: copy } = s;", 1],
    ['declare const s: TakeoverStatus;\nexport const t = s["state"];', 1],
    ['declare const k: Known<TakeoverStatus>;\nexport const t = k.state === "read" ? k.value.state : null;', 1],
    ['declare const v: Settings;\nexport const t = v.activeIn === "agent-vault";', 1],
    // Look-alikes: another object's fields of the same names, the listener's state, a read's own state.
    ['const x = { state: "a", imported: null, switchboardFound: true, activeIn: "x" };\nexport const t = [x.state, x.imported, x.switchboardFound, x.activeIn];', 0],
    ["declare const l: z.output<typeof listenerStatusRpc.output>;\nexport const t = l.state;", 0],
    ["declare const k: Known<TakeoverStatus>;\nexport const t = k.state;", 0],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `job-case-${i}.ts`), head + body] as const);
  const program = clientProgram(new Map(files));
  assert.deepEqual(
    files.map(([path]) => jobReads(program, program.getSourceFile(path)!).length),
    cases.map(([, n]) => n),
  );
});

test("MT1: no client file but sb-phase.ts reads where the job is (the takeover's switchboardFound, imported or state, the document's activeIn) to decide a text or a lock; the listed reads remain", () => {
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/") && !f.fileName.endsWith("/sb-phase.ts"));
  assert.ok(files.length > 20, String(files.length));
  assert.deepEqual(files.flatMap((file) => jobReads(program, file)).sort(), JOB_READS_ALLOWED);
});

// ---- Check Again: everything ------------------------------------------------------------------------------------------

/** A query key of client/keys.ts as `expression` builds it: a key, a key spread first, or a key function (given no status). */
function keyValue(expression: ts.Expression): readonly unknown[] {
  const keys = KEYS as unknown as Record<string, unknown>;
  const root = ts.isArrayLiteralExpression(expression) && expression.elements[0] !== undefined && ts.isSpreadElement(expression.elements[0]) ? expression.elements[0].expression : expression;
  if (ts.isIdentifier(root) && Array.isArray(keys[root.text])) return keys[root.text] as unknown[];
  if (ts.isCallExpression(root) && ts.isIdentifier(root.expression) && typeof keys[root.expression.text] === "function") return (keys[root.expression.text] as (s: undefined) => unknown[])(undefined);
  throw new Error(`not a key of client/keys.ts: ${printed(expression)}`);
}

test("MT2: Check Again reads everything again: refresh invalidates the key of every query the Messages tab and its tile read", () => {
  const file = parseSource("client/sb-messages-reads.ts", readFileSync(join(ROOT, "client/sb-messages-reads.ts"), "utf8"));
  const read = nodesIn(file)
    .filter((n): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "useQuery")
    .map((call) => {
      const options = call.arguments[0]!;
      const key = ts.isObjectLiteralExpression(options) ? options.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === "queryKey") : undefined;
      if (key === undefined) throw new Error(`a query without a key: ${printed(call)}`);
      return keyValue(key.initializer);
    });
  assert.equal(read.length, 6);
  const refresh = nodesIn(file).find((n): n is ts.PropertyAssignment => ts.isPropertyAssignment(n) && n.name.getText() === "refresh");
  assert.ok(refresh !== undefined);
  const keys = KEYS as unknown as Record<string, unknown>;
  const refreshed = nodesIn(refresh.initializer)
    .filter((n): n is ts.Identifier => ts.isIdentifier(n) && Array.isArray(keys[n.text]))
    .map((n) => keys[n.text] as unknown[]);
  // React Query invalidates by prefix: each key read starts with a key refreshed.
  for (const key of read) assert.ok(refreshed.some((r) => r.every((part, i) => key[i] === part)), JSON.stringify(key));
});
