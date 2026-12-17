// The Messages tab's view model (client/sb-messages-view.ts), its edits (client/sb-messages-edits.ts) and its writes
// (shared/switchboard/settings.ts), with Switchboard's tests `overview`, `draft` (the save and lock parts) and `visuals`
// (the pill colours) ported against it: the takeover card follows the status RPC in every state; the checklist says
// what messages need, and waits while they are off or Switchboard does the job; the Overview tiles of Scheduled runs
// and Messages; the service token shows only whether one is stored; the listener's typed fields save only what changed
// and is valid, and nothing while Switchboard does the job.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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
  importedInto,
  LISTENER_FIELDS,
  problemOf,
  saveDraft,
  shownText,
  withEdit,
  type Draft,
} from "../client/sb-messages-edits";
import {
  CHECK_JUMPS,
  CHECK_PILLS,
  CHECK_WORDS,
  checklist,
  listenerPollMs,
  MESSAGES_TEXTS,
  messagesTile,
  routeState,
  routeStates,
  runsTile,
  takeoverConfirm,
  takeoverView,
  tokenView,
  type MessagesReads,
  type TakeoverAction,
} from "../client/sb-messages-view";
import { PHASE_TEXTS, phaseView, phaseWorded, statusPollMs, wordedRefusal, writableDocument, type Known, type Phase } from "../client/sb-phase";
import { updateChanged, updateDocument, type Updatable } from "../client/settings-update";
import { listenerFit, uncheckedBy, type ListenerStatus, type RouteReads } from "../client/sb-routes";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { until } from "./harness";
import { runsView } from "../client/sb-runs-view";
import { NOT_LISTENING_REASONS, PORT_RETRY_MS, TAKEOVER_STATES, type ScheduleListRow, type TakeoverStatus, type ThreadRow } from "../shared/switchboard/rpc";
import {
  confirmSilent,
  AGENT_SCHEDULE_DEFAULTS,
  LISTEN_PORT_MAX,
  MAX_LIST,
  NOT_HERE,
  RATE_LIMIT_DEFAULT,
  RATE_LIMIT_MAX,
  removeRoute,
  removeSchedule,
  setAgentScheduleRules,
  setMessagesOn,
  setMessagesService,
  setPush,
  setPushLanguage,
  setRoute,
  setRouteDetails,
  setSameProject,
  setSchedule,
  settingsSchema,
  withoutProject,
  type MessagesChange,
  type PairRule,
  type Settings,
} from "../shared/switchboard/settings";
import { CLIENT, clientProgram, declaredAt, resolved } from "./client-program";
import { functionIn, initializers, jsxIn, nodesIn, parseSource, printed } from "./source-code";
import { ROOT, sourcesIn } from "./sources";
import { connectionsModel } from "../client/connections-model";
import { MAX_PROJECTS, settingsSchema as vaultSchema } from "../shared/settings";
import { underOnLongList } from "./linear-cost";
import { inputs as connectionInputs, ROUTES as CONNECTION_ROUTES, stringsIn } from "./connections.fixtures";
import { connectionsView } from "../client/connections-list";
import { mapView } from "../client/connections-map";
import { sheetView } from "../client/connections-sheet-view";
import { listenerStatusText, listenerText } from "../server/switchboard/texts";
import { listenTarget } from "../server/switchboard/listener";
import { propertyOptions } from "./property";

/** The random tests' seed and runs (docs/invariants.md, "Other seeds and replaying a failure"). */
const params = propertyOptions({ seed: 20261214, numRuns: 300 });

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
  switchboardFound: "yes",
  imported: { state: "at" as const, at: "2026-12-05T10:42:00.000Z" },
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
  // Both projects of RULE have the messages service.
  vault: read(vaultSchema.parse({ defaultServices: ["messages"] })),
};
const reads = (patch: Partial<MessagesReads> = {}): MessagesReads => ({ ...READS, ...patch });
const items = (values: Settings, patch: Partial<MessagesReads> = {}) =>
  Object.fromEntries(checklist(values, reads(patch)).map((item) => [item.step, [item.state, item.hint]]));

// ---- the takeover: the buttons follow the status RPC ------------------------------------------------------------

/** A status of every kind the RPC answers, and the document's `activeIn`. */
const statusOf = (patch: Partial<TakeoverStatus>): TakeoverStatus => ({ ...STATUS, ...patch });
const CHANGED = { changed: true, schedules: UNCHANGED, pairs: { changed: true, atImport: 1, now: 2 }, projectRules: UNCHANGED };

/** Every way the status RPC answers whether Switchboard is on the host and when its values were taken over. */
const FOUND = [["yes", "found"], ["no", "none"], ["unread", "unknown"]] as const;
const COPIES = (): { imported: TakeoverStatus["imported"]; changed: TakeoverStatus["changedSinceImport"]; copy: string }[] => [
  { imported: { state: "never" }, changed: null, copy: "new" },
  { imported: { state: "at", at: "2026-12-05T10:42:00.000Z" }, changed: STATUS.changedSinceImport, copy: "copied" },
  { imported: { state: "at", at: "2026-12-05T10:42:00.000Z" }, changed: CHANGED, copy: "changed" },
  { imported: { state: "unread" }, changed: null, copy: "unread" },
];

test("the takeover buttons follow the status RPC: a table over every state, where the job is set, Switchboard found or not, copied or not, changed or not, and each of them not read", () => {
  const rows: string[] = [];
  for (const activeIn of ["not-here", "agent-vault", null] as const) {
    for (const state of TAKEOVER_STATES) {
      for (const [switchboardFound, found] of FOUND) {
        for (const { imported, changed: changedSinceImport, copy } of COPIES()) {
          const status = statusOf({ state, switchboardFound, imported, changedSinceImport });
          const view = takeoverView({ ...ON, activeIn }, read(status), NOW.getTime());
          const shown = [...view.actions, ...(view.more === null ? [] : [`more:${view.more.action}`])];
          rows.push(`${activeIn} ${state} ${found} ${copy} => ${view.phase}: ${shown.join(",")}`);
        }
      }
    }
  }
  const expected = (activeIn: string, state: string, found: string, copy: string): string => {
    // A document the part could not read: nothing is offered.
    if (state === "unread") return "null: ";
    // Not set: where the part, at its start, put the job (MT6): with Switchboard while it says inactive, else here.
    if (activeIn === "null") {
      // A copy whose document was never saved (a saved copy always sets where the job is): copied again, never
      // switched to an empty document. Copy Again rests on Switchboard being found: while that can't be read, failed.
      if (state === "inactive" && (copy === "copied" || copy === "changed")) return found === "found" ? "unsaved: copy-again" : found === "unknown" ? "null: " : "unsaved: ";
      return expected(state === "inactive" ? "not-here" : "agent-vault", state, found, copy);
    }
    if (activeIn === "not-here") {
      if (copy === "unread" || (copy === "new" && found === "unknown")) return "null: ";
      if (copy === "new") return found === "found" ? "before: take-over" : "fresh: turn-on";
      // Switched back after changes made here: Copy Again takes Switchboard's keys over again too (docs/switchboard-move.md).
      if (copy === "changed") return found === "found" ? "back: copy-again,switch" : "back: switch";
      return found === "found" ? "copied: copy-again,switch" : "copied: switch";
    }
    // Where the job came from: from Switchboard, turned on without it, or not known while what tells it is unread.
    const origin = found === "found" || copy === "copied" || copy === "changed" ? "switchboard" : found === "none" && copy === "new" ? "here" : "unknown";
    // Once done, a way back only while where the job came from is known.
    if (state === "active") return origin === "unknown" ? "done: " : origin === "here" ? "done: more:turn-off" : "done: more:switch-back";
    if (origin === "unknown") return "null: ";
    // Turned on without Switchboard: the way back is Turn Off, also while the part starts or its keys are refused.
    if (origin === "here") return state === "keys-refused" ? "keys-refused-alone: turn-off" : "starting: turn-off";
    if (state === "keys-refused") return "keys-refused: switch-back";
    return "waiting: switch-back";
  };
  for (const row of rows) {
    const [given, got] = row.split(" => ") as [string, string];
    const [activeIn, state, found, copy] = given.split(" ") as [string, string, string, string];
    assert.equal(got, expected(activeIn, state, found, copy), given);
  }
  assert.equal(rows.length, 3 * TAKEOVER_STATES.length * FOUND.length * COPIES().length);
});

// MT6: a new host never had Switchboard. The document as Paseo creates it does not set where the job is; the part
// decides at its start (here unless Switchboard is on the host) and every surface follows what it says.
const FRESH: Settings = settingsSchema.parse({});
const ALONE = read(statusOf({ switchboardFound: "no", imported: { state: "never" as const }, changedSinceImport: null, state: "active" }));
const BESIDE = read(statusOf({ switchboardFound: "yes", imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" }));

test("MT6: on a new host without Switchboard every surface lets the job be changed; on one with Switchboard it stays Switchboard's and locked", () => {
  assert.equal(FRESH.activeIn, null, "Paseo's document does not set where the job is");
  // Messages, Scheduled runs, Threads and the Overview's tiles: the one table.
  const here = phaseView(FRESH, ALONE);
  assert.deepEqual([here.key, here.settingsWritable, here.locked, here.note, here.tiles], ["done", true, null, null, null]);
  assert.equal(takeoverView(FRESH, ALONE, NOW.getTime()).more?.action, "turn-off");
  const there = phaseView(FRESH, BESIDE);
  assert.deepEqual([there.key, there.settingsWritable, there.locked], ["before", false, PHASE_TEXTS.locked]);
  assert.deepEqual(takeoverView(FRESH, BESIDE, NOW.getTime()).actions, ["take-over"]);
  // While the part has not said where the job is, nothing is changed.
  for (const status of [{ state: "reading" }, { state: "failed" }] as const) assert.equal(phaseView(FRESH, status).settingsWritable, false);
  // Connections: the routes can be changed here, not beside Switchboard.
  assert.equal(connectionsModel(connectionInputs({ messages: FRESH, takeover: ALONE })).job?.settingsWritable, true);
  assert.equal(connectionsModel(connectionInputs({ messages: FRESH, takeover: BESIDE })).job?.settingsWritable, false);
  assert.equal(connectionsModel(connectionInputs({ messages: FRESH, takeover: { state: "reading" } })).job?.settingsWritable, false);
});

test("C-4: a status that says the part could not read the document is failed, not off: nothing offered, nothing written, and it is read again", () => {
  // A new host without Switchboard where one settings read of the part failed.
  const unread = statusOf({ switchboardFound: "no", imported: { state: "never" }, changedSinceImport: null, state: "unread" });
  const view = phaseView(FRESH, read(unread));
  assert.deepEqual([view.key, view.note?.text, view.settingsWritable, view.tokenWritable], ["failed", PHASE_TEXTS.unread, false, false]);
  assert.deepEqual(takeoverView(FRESH, read(unread), NOW.getTime()).actions, []);
  const handle: Updatable<Settings> = { status: "ready", values: FRESH, revision: "r1", save: async () => true, reload: async () => undefined };
  assert.equal(writableDocument(handle, read(unread)), handle, "not pinned to this plugin");
  assert.equal(statusPollMs(FRESH, unread, 2000), 2000);
  // A-N7: the same with the job set here: not waiting for Switchboard, but failed, and read again.
  const here = { ...FRESH, activeIn: "agent-vault" as const };
  assert.equal(phaseView(here, read(unread)).key, "failed");
  assert.equal(statusPollMs(here, unread, 2000), 2000);
  // Once the part reads it again, the job is here and done: no more reads.
  assert.equal(statusPollMs(FRESH, { ...unread, state: "active" }, 2000), false);
});

test("L1, L2: where the part could not read whether Switchboard is on the host or the copy's record, no phase that depends on it is claimed", () => {
  const off = { ...ON, activeIn: "not-here" as const };
  for (const patch of [{ switchboardFound: "unread" as const, imported: { state: "never" as const } }, { switchboardFound: "no" as const, imported: { state: "unread" as const } }]) {
    const status = statusOf({ ...patch, changedSinceImport: null, state: "inactive" });
    assert.equal(phaseView(off, read(status)).key, "failed", JSON.stringify(patch));
    assert.equal(phaseView(ON, read({ ...status, state: "keys-refused" })).key, "failed", JSON.stringify(patch));
    // Once done the job is here: only the way back depends on where it came from, and none is offered while unknown.
    const done = takeoverView(ON, read({ ...status, state: "active" }), NOW.getTime());
    assert.deepEqual([done.phase, done.more, done.hint], ["done", null, MESSAGES_TEXTS.takeover.done.unread]);
    assert.equal(phaseView(ON, read({ ...status, state: "active" })).tokenWritable, true);
  }
});

test("L5: while where the job is can't be read or is still read, the checklist claims no way on for the listener and the routes", () => {
  const off = { ...ON, activeIn: "not-here" as const };
  assert.deepEqual([items(off, { status: { state: "failed" } }).listener, items(off, { status: { state: "failed" } }).routes], [
    ["unknown", PHASE_TEXTS.unread],
    ["unknown", PHASE_TEXTS.unread],
  ]);
  assert.deepEqual([items(off, { status: { state: "reading" } }).listener, items(off, { status: { state: "reading" } }).routes], [
    ["checking", null],
    ["checking", null],
  ]);
  // With the job set here, the listener's own read says what is received.
  assert.deepEqual(items(ON, { status: { state: "failed" } }).listener, ["done", null]);
});

test("MT6: the type checker takes the messages document for writing only through writableDocument, however the writer is written", () => {
  const head = [
    'import { useSettings } from "@getpaseo/plugin/client";',
    'import { settingsDefinition, type Settings } from "../shared/switchboard/settings";',
    'import { useSettingsUpdater } from "./settings-store";',
    'import { updateDocument, type Updatable } from "./settings-update";',
    'import { writableDocument, type Known } from "./sb-phase";',
    'import type { TakeoverStatus } from "../shared/switchboard/rpc";',
    "declare const status: Known<TakeoverStatus>;",
    "",
  ].join("\n");
  const errors = (body: string) => {
    const file = join(CLIENT, "writer-case.tsx");
    const program = clientProgram(new Map([[file, head + body]]));
    return program.getSemanticDiagnostics(program.getSourceFile(file)).length;
  };
  const wrong = [
    "export function useW() { const settings = useSettings(settingsDefinition); return useSettingsUpdater<Settings>(settings); }",
    "export function useW() { const settings = useSettings(settingsDefinition); return useSettingsUpdater(settings); }",
    "const useU = useSettingsUpdater;\nexport function useW() { const settings = useSettings(settingsDefinition); return useU<Settings>(settings); }",
    "function useHelper<V>(d: Updatable<V>) { return useSettingsUpdater<V>(d); }\nexport function useW() { return useHelper<Settings>(useSettings(settingsDefinition)); }",
    "export const write = (d: Updatable<Settings>, change: (v: Settings) => Settings) => updateDocument(() => d, change);",
  ];
  for (const body of wrong) assert.ok(errors(body) > 0, body);
  const right = [
    "export function useW() { const settings = useSettings(settingsDefinition); return useSettingsUpdater<Settings>(writableDocument(settings, status)); }",
    "export const write = (d: Updatable<Settings>, change: (v: Settings) => Settings) => updateDocument(() => writableDocument(d, status), change);",
  ];
  for (const body of right) assert.equal(errors(body), 0, body);
});

test("MT6: the first change on a new host without Switchboard sets where the job is to this plugin, so it stays here; beside Switchboard it is refused and nothing is written", async () => {
  const saves: Settings[] = [];
  const handle: Updatable<Settings> = { status: "ready", values: FRESH, revision: "r1", save: async (values) => (saves.push(values), true), reload: async () => undefined };
  const write = (status: Known<TakeoverStatus>) =>
    updateChanged<Settings>((change) => updateDocument(() => writableDocument(handle, status), change), phaseWorded((doc) => setMessagesOn(doc, true), status), "not saved");
  assert.equal(await write(BESIDE), PHASE_TEXTS.locked);
  assert.equal(await write({ state: "reading" }), PHASE_TEXTS.lockedOff);
  assert.deepEqual(saves, []);
  assert.equal(await write(ALONE), null);
  assert.deepEqual(saves, [{ ...FRESH, activeIn: "agent-vault", stage2Enabled: true }]);
  // A change that changes nothing writes nothing, not even where the job is.
  saves.length = 0;
  assert.equal(await updateChanged<Settings>((change) => updateDocument(() => writableDocument(handle, ALONE), change), phaseWorded((doc) => setMessagesOn(doc, false), ALONE), "not saved"), null);
  assert.deepEqual(saves, []);
  // A document that sets it is handed on as it is.
  const set = { ...handle, values: { ...FRESH, activeIn: "not-here" as const } };
  assert.equal(writableDocument(set, ALONE), set);
});

test("a copy is written only while the document still gives the job to Switchboard: a switch saved meanwhile keeps it as it is, and says only the keys were taken over", () => {
  const imported = { ...settingsSchema.parse({}), pairs: [RULE, RULE] } as Parameters<typeof importedInto>[1];
  const before: Settings = { ...settingsSchema.parse({}), messagesService: "messages" };
  const copied = importedInto(before, imported);
  assert.equal(copied.problem, null);
  assert.deepEqual([copied.values.pairs.length, copied.values.activeIn, copied.values.messagesService], [2, "not-here", "messages"]);
  // Not "Settings copied": the toast says that only the keys were taken over, and why.
  const kept = importedInto(ON, imported);
  assert.equal(kept.values, ON);
  assert.equal(kept.problem, PHASE_TEXTS.notCopied);
  assert.notEqual(kept.problem, MESSAGES_TEXTS.takeover.copiedToast);
});

test("the takeover card while the status is read or can't be read: no button, one sentence", () => {
  const reading = takeoverView(ON, { state: "reading" }, NOW.getTime());
  assert.deepEqual([reading.phase, reading.title, reading.actions, reading.more], [null, MESSAGES_TEXTS.takeover.reading, [], null]);
  const failed = takeoverView(ON, { state: "failed" }, NOW.getTime());
  assert.deepEqual([failed.phase, failed.title, failed.actions], [null, MESSAGES_TEXTS.takeover.unread, []]);
});

test("the takeover card's words in each phase: Title Case buttons, the steps, the facts of the copy and the waiting spinner", () => {
  const before = takeoverView({ ...ON, activeIn: "not-here" }, read(statusOf({ imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" })), NOW.getTime());
  assert.deepEqual([before.title, before.hint], ["Switchboard does this job today", "Copy its settings here first. Nothing in Switchboard changes, and you can copy again."]);
  assert.deepEqual(before.steps?.map((s) => `${s.label}:${s.state}`), ["Copy the settings:now", "Switch to Agent Vault:todo", "Turn off Switchboard:todo"]);
  assert.deepEqual(
    Object.values(MESSAGES_TEXTS.takeover.actions),
    ["Take Over From Switchboard", "Copy Again", "Switch to Agent Vault", "Turn On", "Switch Back to Switchboard", "Turn Off"],
  );
  // The copied phase: what was copied, as facts; the settings for receiving say Copied (or None without a listener).
  const copied = takeoverView({ ...ON, activeIn: "not-here", schedules: [{ scheduleId: "a", push: true }] }, read(statusOf({ state: "inactive" })), NOW.getTime());
  assert.equal(copied.title, "Settings copied");
  assert.deepEqual(copied.steps?.map((s) => s.state), ["done", "now", "todo"]);
  assert.deepEqual(copied.facts, [
    { value: "1", label: "schedule" },
    { value: "1", label: "route" },
    { value: "0", label: "projects with schedules set by agents" },
    { value: "Copied", label: "settings for receiving" },
  ]);
  const unset = takeoverView({ ...ON, activeIn: "not-here", listenAddress: null }, read(statusOf({ state: "inactive" })), NOW.getTime());
  assert.equal(unset.facts?.[3]?.value, "None");
  const waiting = takeoverView(ON, read(statusOf({ state: "waiting-for-switchboard" })), NOW.getTime());
  assert.deepEqual([waiting.title, waiting.busy, waiting.steps?.map((s) => s.state)], ["Waiting for Switchboard to stop", true, ["done", "done", "now"]]);
  const done = takeoverView(ON, read(STATUS), NOW.getTime());
  assert.deepEqual([done.steps, done.busy, done.title], [null, false, "Agent Vault does this job"]);
});

test("each step of the move says its state in words too, so a screen reader hears which is done, current or to do", () => {
  const spoken = (values: Settings, status: TakeoverStatus) => takeoverView(values, read(status), NOW.getTime()).steps?.map((s) => s.spoken);
  assert.deepEqual(spoken({ ...ON, activeIn: "not-here" }, statusOf({ imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" })), [
    "1. Copy the settings: current step",
    "2. Switch to Agent Vault: to do",
    "3. Turn off Switchboard: to do",
  ]);
  assert.deepEqual(spoken(ON, statusOf({ state: "waiting-for-switchboard" })), ["1. Copy the settings: done", "2. Switch to Agent Vault: done", "3. Turn off Switchboard: current step"]);
});


test("while messages are off, the takeover pill is the muted Off; while on, Working", () => {
  assert.deepEqual(takeoverView(ON, read(STATUS), NOW.getTime()).pill, { tone: "success", word: "Working" });
  assert.deepEqual(takeoverView({ ...ON, stage2Enabled: false }, read(STATUS), NOW.getTime()).pill, { tone: "muted", word: "Off" });
  assert.equal(takeoverView({ ...ON, activeIn: "not-here" }, read(statusOf({ state: "inactive" })), NOW.getTime()).pill, null);
});

test("switch back: a note names what changed here since the copy, which Switchboard does not have", () => {
  const changed = statusOf({ changedSinceImport: CHANGED });
  const named = "Changed here since the copy, so not in Switchboard: the routes (1 at the copy, 2 now). Make the changes there again if you need them.";
  for (const state of ["waiting-for-switchboard", "keys-refused"] as const) assert.equal(takeoverView(ON, read({ ...changed, state }), NOW.getTime()).note, named, state);
  const back = takeoverView({ ...ON, activeIn: "not-here" }, read({ ...changed, state: "inactive" }), NOW.getTime());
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

test("switched back: the hint says Copy Again replaces every setting here only where Copy Again is offered", () => {
  const back = (switchboardFound: TakeoverStatus["switchboardFound"]) =>
    takeoverView({ ...ON, activeIn: "not-here" }, read(statusOf({ state: "inactive", switchboardFound, changedSinceImport: CHANGED })), NOW.getTime());
  assert.deepEqual(back("yes").actions, ["copy-again", "switch"]);
  assert.match(back("yes").hint, /Copy Again takes its keys over anew and replaces every setting here with Switchboard's/);
  assert.deepEqual(back("no").actions, ["switch"]);
  assert.doesNotMatch(back("no").hint, /Copy Again/);
});

test("Copy Again asks first only while the card names changes made here since the copy: a dialog in back, none in copied or unsaved, and none for any other button", () => {
  const phases: (Phase | null)[] = [null, "fresh", "before", "copied", "unsaved", "back", "waiting", "starting", "keys-refused", "keys-refused-alone", "done"];
  const actions = Object.keys(MESSAGES_TEXTS.takeover.actions) as TakeoverAction[];
  for (const phase of phases) {
    for (const action of actions) {
      const dialog = takeoverConfirm(action, phase);
      if (phase === "back" && action === "copy-again") {
        assert.deepEqual(dialog, {
          title: "Copy Switchboard's settings again?",
          text: "Every setting here is replaced with Switchboard's, not only what changed since the copy, and its keys are taken over anew.",
          confirm: "Copy Again",
        });
      } else assert.equal(dialog, null, `${phase} ${action}`);
    }
  }
  // The phase the card shows is the one asked: Copy Again is offered in back, copied and unsaved, and asks only in back.
  const card = (activeIn: Settings["activeIn"], patch: Partial<TakeoverStatus>) => takeoverView({ ...ON, activeIn }, read(statusOf(patch)), NOW.getTime());
  const back = card("not-here", { state: "inactive", changedSinceImport: CHANGED });
  const copied = card("not-here", { state: "inactive" });
  const unsaved = card(null, { state: "inactive" });
  assert.deepEqual([back.phase, copied.phase, unsaved.phase], ["back", "copied", "unsaved"]);
  for (const view of [back, copied, unsaved]) assert.ok(view.actions.includes("copy-again"), String(view.phase));
  assert.notEqual(takeoverConfirm("copy-again", back.phase), null);
  assert.deepEqual([takeoverConfirm("copy-again", copied.phase), takeoverConfirm("copy-again", unsaved.phase)], [null, null]);
});

test("the phase note in other tabs: Open in Messages wherever the Messages tab is the way on; waiting and back point to Paseo's plugin list", () => {
  const note = (activeIn: Settings["activeIn"], patch: Partial<TakeoverStatus>) => phaseView({ ...ON, activeIn }, read(statusOf(patch))).note;
  assert.deepEqual(note("not-here", { imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" }), {
    text: "Switchboard still does this job. Take over in the Messages tab.",
    jump: true,
  });
  assert.deepEqual(note("not-here", { state: "inactive" }), { text: "Switchboard still does this job. Take over in the Messages tab.", jump: true });
  assert.deepEqual(note("agent-vault", { state: "waiting-for-switchboard" }), { text: "Waiting for Switchboard to stop. Turn it off in Paseo's plugin list.", jump: false });
  assert.deepEqual(note("not-here", { state: "inactive", changedSinceImport: CHANGED }), { text: "Switchboard does this job again. Turn it on in Paseo's plugin list.", jump: false });
  assert.deepEqual(note("agent-vault", { state: "keys-refused" }), { text: "Agent Vault can't use its keys. Switch back in the Messages tab.", jump: true });
  assert.equal(note("agent-vault", { state: "active" }), null);
  // Before the status is read, or while it can't be, the note claims nothing of where the job is, and leads to the Messages tab.
  for (const activeIn of ["not-here", "agent-vault"] as const) {
    assert.deepEqual(phaseView({ ...ON, activeIn }, { state: "reading" }).note, { text: "Reading where this job is…", jump: true });
    assert.deepEqual(phaseView({ ...ON, activeIn }, { state: "failed" }).note, { text: "Where this job is can't be read right now; the plugin log says why.", jump: true });
  }
  assert.equal(phaseView({ ...ON, activeIn: "not-here" }, read(statusOf({ switchboardFound: "no", imported: { state: "never" as const }, changedSinceImport: null }))).key, "fresh");
});

// ---- routes and the checklist ----------------------------------------------------------------------------

test("a route works only with messages on, the job here, its one rule, the listener listening and no note", () => {
  // Both projects of RULE have the messages service.
  const SERVICES = read({ vault: vaultSchema.parse({ defaultServices: ["messages"] }), nameOf: (id: string) => id });
  const state = (values: Settings, patch: { listener?: MessagesReads["listener"]; notes?: Known<readonly string[]>; away?: RouteReads["away"]; services?: RouteReads["services"] } = {}) =>
    routeState(values, RULE, { away: patch.away ?? null, listener: patch.listener ?? READS.listener, notes: patch.notes ?? read([]), services: patch.services ?? SERVICES });
  assert.deepEqual(state(ON), { tone: "success", word: "Working", reason: null });
  assert.deepEqual(state({ ...ON, stage2Enabled: false }), { tone: "muted", word: "Off", reason: "Messages are off. Turn them on in the Messages tab." });
  const before = phaseView({ ...ON, activeIn: "not-here" }, read(statusOf({ imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" })));
  assert.deepEqual(state(ON, { away: before.routes }), { tone: "muted", word: "With Switchboard", reason: "Switchboard still sends these messages." });
  assert.equal(state({ ...ON, pairs: [RULE, RULE] }).word, "Not working");
  assert.equal(state({ ...ON, pairs: [{ ...RULE, provider: "" }] }).word, "Not working");
  const within = { ...RULE, toProject: RULE.fromProject };
  assert.deepEqual(routeState({ ...ON, pairs: [within] }, within, { away: null, listener: READS.listener, notes: read([]), services: SERVICES }), {
    tone: "warning",
    word: "Not working",
    reason: "Messages within the project are turned off.",
  });
  // A route not checked yet or not checkable names the read it waits for or lacks, the first in the order listener,
  // notes, Agent Vault document, so a surface can point to the tab that says what is wrong.
  assert.deepEqual(state(ON, { listener: { state: "reading" } }), { tone: "muted", word: "Checking", reason: null, unread: "listener" });
  assert.deepEqual(state(ON, { notes: { state: "reading" } }), { tone: "muted", word: "Checking", reason: null, unread: "notes" });
  assert.deepEqual(state(ON, { listener: { state: "failed" } }), { tone: "muted", word: "Unknown", reason: null, unread: "listener" });
  assert.deepEqual(state(ON, { notes: { state: "failed" } }), { tone: "muted", word: "Unknown", reason: null, unread: "notes" });
  assert.deepEqual(state(ON, { listener: { state: "failed" }, services: { state: "failed" } }), { tone: "muted", word: "Unknown", reason: null, unread: "listener" });
  assert.deepEqual(state(ON, { notes: { state: "reading" }, services: { state: "failed" } }), { tone: "muted", word: "Checking", reason: null, unread: "notes" });
  // The Agent Vault document still read or not readable, with a messages service chosen.
  assert.deepEqual(state(ON, { services: { state: "reading" } }), { tone: "muted", word: "Checking", reason: null, unread: "services" });
  assert.deepEqual(state(ON, { services: { state: "failed" } }), { tone: "muted", word: "Unknown", reason: null, unread: "services" });
  assert.equal(state({ ...ON, messagesService: null }, { services: { state: "failed" } }).word, "Working");
  assert.deepEqual(state(ON, { listener: read({ state: "not-listening", reason: "bind-failed", code: "EACCES", text: "" }) }), { tone: "warning", word: "Not working", reason: "Messages aren't received now." });
  // Off while the document has messages on: an answer from before the part applied it (MT2).
  assert.deepEqual(state(ON, { listener: read({ state: "off", text: "Off" }) }), { tone: "muted", word: "Checking", reason: null, unread: "listener" });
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
  const before = items({ ...ON, activeIn: "not-here" }, { status: read(statusOf({ state: "inactive" })) });
  assert.deepEqual(before.listener, ["waiting", "Starts once you switch to Agent Vault."]);
  assert.deepEqual(before.routes, ["waiting", "Checked once Agent Vault does this job."]);
  const waiting = items(ON, { status: read(statusOf({ state: "waiting-for-switchboard" })) });
  assert.deepEqual(waiting.listener, ["waiting", "Switchboard still receives them. This starts by itself once it stops."]);
});

test("one state per route in both tabs: the Messages checklist and tile count a route as working exactly when Connections shows it Working, a project without the messages service included", () => {
  const lacking = vaultSchema.parse({ defaultServices: [], assignments: { prj_web: ["github"], prj_docs: ["messages"] } });
  const routes = checklist(ON, reads({ vault: read(lacking) })).find((item) => item.step === "routes")!;
  assert.deepEqual([routes.state, routes.hint, routes.jump], ["todo", "0 of 1 routes work.", "connections"]);
  assert.deepEqual([messagesTile(ON, { ...reads({ vault: read(lacking) }), threads: read([]) }).pill], ["Needs a look"]);
  // The Agent Vault document still read or not readable: the routes are checked or unknown, never done, and the tile
  // never says Working. Without a messages service chosen the document is not needed for the routes.
  assert.deepEqual(items(ON, { vault: { state: "reading" } }).routes, ["checking", null]);
  // Not readable: the routes item names the Agent Vault settings and leads to that tab, which says what is wrong; the
  // routes not checkable for a read of the Messages tab keep its own words, without a jump.
  const vaultFailed = checklist(ON, reads({ vault: { state: "failed" } })).find((item) => item.step === "routes")!;
  assert.deepEqual([vaultFailed.state, vaultFailed.hint, vaultFailed.jump], ["unknown", "The Agent Vault settings can't be read, so the routes can't be checked.", "vault"]);
  // The routes not checkable for a read of the Messages tab name that read, without a jump: this tab says the rest.
  const listenerFailed = checklist(ON, reads({ listener: { state: "failed" } })).find((item) => item.step === "routes")!;
  assert.deepEqual([listenerFailed.state, listenerFailed.hint, listenerFailed.jump], ["unknown", "Whether messages are received can't be read right now, so the routes can't be checked.", null]);
  const notesFailed = checklist(ON, reads({ notes: { state: "failed" } })).find((item) => item.step === "routes")!;
  assert.deepEqual([notesFailed.state, notesFailed.hint, notesFailed.jump], ["unknown", "Paseo's projects and providers can't be read right now, so the routes can't be checked.", null]);
  const bothFailed = checklist(ON, reads({ listener: { state: "failed" }, vault: { state: "failed" } })).find((item) => item.step === "routes")!;
  assert.deepEqual([bothFailed.state, bothFailed.hint, bothFailed.jump], ["unknown", listenerFailed.hint, null]);
  // Connections and the checklist go by one answer to which read keeps the routes from being checked (`uncheckedBy`).
  const SERVICES = read({ vault: vaultSchema.parse({ defaultServices: ["messages"] }), nameOf: (id: string) => id });
  const stateWith = (patch: Partial<RouteReads>) => routeState(ON, RULE, { away: null, listener: READS.listener, notes: read([]), services: SERVICES, ...patch });
  assert.equal(uncheckedBy([stateWith({})]), null);
  assert.equal(uncheckedBy([stateWith({ services: { state: "reading" } })]), null);
  assert.equal(uncheckedBy([stateWith({}), stateWith({ services: { state: "failed" } })]), "services");
  assert.equal(uncheckedBy([stateWith({ notes: { state: "failed" }, services: { state: "failed" } })]), "notes");
  assert.deepEqual([messagesTile(ON, { ...reads({ vault: { state: "reading" } }), threads: read([]) }).pill], ["Checking"]);
  assert.deepEqual([messagesTile(ON, { ...reads({ vault: { state: "failed" } }), threads: read([]) }).pill], ["Problem"]);
  assert.deepEqual(items({ ...ON, messagesService: null }, { vault: { state: "failed" } }).routes, ["done", "1 route works."]);
  // For any Agent Vault document as each tab has it, messages service, listener and notes: the checklist's word for
  // the one route is the one Connections gives it.
  const PROJECTS = [
    { id: "prj_web", rootPath: "/srv/web", title: "web" },
    { id: "prj_docs", rootPath: "/srv/docs", title: "docs" },
  ];
  const entries = fc.subarray(["github", "messages", "bundle:tools"]);
  const vaults = fc.oneof(
    fc.record({ prj_web: entries, prj_docs: entries }).map((assignments) => vaultSchema.parse({ defaultServices: [], assignments })),
    fc.constantFrom("loading" as const, "unreadable" as const),
  );
  const checked = { Working: "done", "Not working": "todo", Checking: "checking", Unknown: "unknown" } as const;
  fc.assert(
    fc.property(
      vaults,
      fc.constantFrom(null, "messages", "github"),
      fc.constantFrom<MessagesReads["listener"]>(read(LISTENING), { state: "reading" }, { state: "failed" }, read({ state: "off", text: "Off" })),
      fc.constantFrom<string[]>([], ["Paseo no longer lists the receiving project."]),
      (vault, messagesService, listener, notes) => {
        const values: Settings = { ...ON, messagesService };
        const ruleNotes = read([{ rule: RULE, notes: notes.map((text) => ({ kind: "to-unlisted" as const, text })) }]);
        const vaultRead: MessagesReads["vault"] = vault === "loading" ? { state: "reading" } : vault === "unreadable" ? { state: "failed" } : read(vault);
        const item = checklist(values, reads({ vault: vaultRead, listener, notes: ruleNotes })).find((i) => i.step === "routes")!;
        const shown = connectionsModel(connectionInputs({ projects: PROJECTS, vault, messages: values, listener, notes: ruleNotes })).routes!;
        assert.equal(shown.length, 1);
        assert.equal(item.state, checked[shown[0]!.state.word as keyof typeof checked], shown[0]!.state.word);
        // What is still read or can't be read never counts as done (MT2), in either tab.
        if (messagesService !== null && typeof vault === "string") assert.notEqual(item.state, "done", vault);
      },
    ),
    params,
  );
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
  agent: "no",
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
  const agentRow = { ...ROW, id: "x", name: "daily check", agent: "yes" as const };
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
  const status = read(statusOf({ imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" }));
  assert.deepEqual(runs({ ...TIDIED, activeIn: "not-here" }, listOf([ROW]), status), {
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
  assert.deepEqual(message({ ...ON, activeIn: "not-here" }, { status: read(statusOf({ state: "inactive" })) }), {
    tone: "muted",
    pill: "With Switchboard",
    line: "Switchboard still does this job. Take over in the Messages tab.",
  });
  // A host without Switchboard that never turned it on: off, as an optional part.
  const fresh = read(statusOf({ switchboardFound: "no", imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" }));
  assert.deepEqual(message({ ...ON, activeIn: "not-here" }, { status: fresh }).pill, "Off");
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
  const inactive = { ...SAVED, activeIn: "not-here" as const };
  const result = saveDraft(inactive, draft, LISTENER_FIELDS);
  assert.equal(result.next, inactive);
  assert.deepEqual([result.saved, result.problem], [[], NOT_HERE]);
  assert.equal(wordedRefusal(result.problem, inactive, read(statusOf({ imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" }))), PHASE_TEXTS.locked);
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
      fc.constantFrom<Settings["activeIn"]>("not-here", "agent-vault"),
      fc.record({ listenAddress: text, listenPort: text, agentAddress: text, rateLimitPerHour: text }, { requiredKeys: [] }),
      (activeIn, typed) => {
        const doc: Settings = { ...SAVED, activeIn };
        const draft = Object.entries(typed).reduce<Draft>((d, [field, value]) => withEdit(d, doc, field as (typeof LISTENER_FIELDS)[number], value), NONE);
        const result = saveDraft(doc, draft, LISTENER_FIELDS);
        if (activeIn === "not-here") return result.next === doc && result.saved.length === 0;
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
  const inactive: Settings = { ...ON, activeIn: "not-here" };
  for (const changed of [setMessagesOn(inactive, false), setPushLanguage(inactive, "de"), setMessagesService(inactive, "github")]) {
    assert.deepEqual(changed, { values: inactive, problem: NOT_HERE });
  }
});

// ---- a host without Switchboard ---------------------------------------------------------------------------------

test("on a host without Switchboard nothing speaks of it: the start while the port is not free, refused keys, the phase note, the checklist and the locked sentence", () => {
  const alone = statusOf({ switchboardFound: "no", imported: { state: "never" as const }, changedSinceImport: null });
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
  const off: Settings = { ...ON, activeIn: "not-here" };
  for (const status of [read({ ...alone, state: "inactive" as const }), { state: "reading" as const }, { state: "failed" as const }]) {
    const { locked, note } = phaseView(off, status);
    assert.ok(locked !== null && !locked.includes("Switchboard"), `${status.state}: ${locked}`);
    assert.ok(!note!.text.includes("Switchboard"), status.state);
  }
  assert.equal(phaseView(off, read(statusOf({ state: "inactive" }))).locked, "Switchboard does this job now, so this can't be changed here.");
  assert.equal(phaseView(ON, read(STATUS)).locked, null);
});

// ---- what the tab reads again -------------------------------------------------------------------------------------

test("MT2: a listener listening on another address or port than the saved document asks for is not done: the checklist and the route say Checking, and it is read again", () => {
  const stateOf = (listener: MessagesReads["listener"]) => routeStates(ON, reads({ listener }))[0]!;
  for (const other of [{ ...LISTENING, port: 8788 }, { ...LISTENING, address: "192.0.2.10" }]) {
    const answer = read(other);
    assert.deepEqual(items(ON, { listener: answer }).listener, ["checking", null], JSON.stringify(other));
    assert.deepEqual(stateOf(answer), { tone: "muted", word: "Checking", reason: null, unread: "listener" });
    assert.notEqual(items(ON, { listener: answer }).routes?.[0], "done");
    for (const answers of [1, 2, 5]) assert.equal(listenerPollMs(ON, read(STATUS), other, answers), 2000);
  }
  // The control: the saved address and port.
  assert.deepEqual(items(ON).listener, ["done", null]);
  assert.equal(stateOf(read(LISTENING)).word, "Working");
  // An answer from before the saved address and port were set: not the document's last word either.
  const before = { state: "not-listening" as const, reason: "missing" as const, code: null, text: "" };
  assert.deepEqual(items(ON, { listener: read(before) }).listener, ["checking", null]);
  assert.equal(listenerPollMs(ON, read(STATUS), before, 2), 2000);
});

test("MT2: a lasting difference (a bind that failed for another reason than the port in use, a refused address) ends the reading again once a second answer says the same, with the reason Advanced shows", () => {
  for (const code of ["EADDRNOTAVAIL", "EACCES"]) {
    const failed = { state: "not-listening" as const, reason: "bind-failed" as const, code, text: `Not listening: the address and port can't be used (${code})` };
    assert.equal(listenerPollMs(ON, read(STATUS), failed, 1), 2000, code);
    assert.equal(listenerPollMs(ON, read(STATUS), failed, 2), false, code);
    assert.deepEqual(items(ON, { listener: read(failed) }).listener, ["todo", "The listen address and port can't be used, for example because the port is taken; see Advanced."]);
    assert.equal(routeStates(ON, reads({ listener: read(failed) }))[0]!.word, "Not working");
  }
  for (const reason of ["address", "port", "keys-refused", "store-refused", "settings-unread", "settings-invalid", "apply-failed"] as const) {
    assert.equal(listenerPollMs(ON, read(STATUS), { state: "not-listening", reason, code: null, text: "" }, 2), false, reason);
  }
});

test("MT2: the checklist, the routes and the reading again judge the listener by one comparison with the saved document", () => {
  const answers = fc.oneof(
    fc.record({ state: fc.constant("listening" as const), address: fc.constantFrom("127.0.0.1", "192.0.2.10"), port: fc.constantFrom(8787, 8788), text: fc.constant("") }),
    fc.constantFrom<ListenerStatus>({ state: "pending", text: "" }, { state: "off", text: "" }, { state: "not-here", text: "" }),
    fc.record({ state: fc.constant("not-listening" as const), reason: fc.constantFrom(...NOT_LISTENING_REASONS), code: fc.constantFrom(null, "EADDRINUSE", "EACCES"), text: fc.constant("") }),
  );
  fc.assert(
    fc.property(answers, fc.constantFrom("127.0.0.1", "192.0.2.10"), fc.constantFrom(8787, 8788), (answer, listenAddress, listenPort) => {
      const values: Settings = { ...ON, listenAddress, listenPort };
      const fit = listenerFit(values, answer, true);
      const matches = answer.state === "listening" && answer.address === listenAddress && answer.port === listenPort;
      assert.equal(fit === "matches", matches);
      const item = items(values, { listener: read(answer) }).listener!;
      const route = routeStates(values, reads({ listener: read(answer) }))[0]!;
      assert.equal(item[0] === "done", fit === "matches");
      assert.equal(route.word === "Working", fit === "matches");
      assert.equal(item[0] === "checking", fit === "moving");
      assert.equal(route.word === "Checking", fit === "moving");
      assert.equal(listenerPollMs(values, read(STATUS), answer, 2) === false, fit === "matches" || fit === "settled");
    }),
    params,
  );
});

test("MT2: on a new host, where the document leaves where the job is to the part (MT6), the listener is read again by the same comparison: listening as saved ends it", () => {
  const unset: Settings = { ...ON, activeIn: null };
  assert.equal(phaseView(unset, ALONE).settingsWritable, true);
  assert.equal(listenerPollMs(unset, ALONE, LISTENING, 1), false);
  assert.deepEqual(items(unset, { status: ALONE }).listener, ["done", null]);
  // Beside Switchboard the job is not here: a listener there differs from what the document asks.
  const beside = read(statusOf({ state: "inactive", imported: { state: "never" as const }, changedSinceImport: null }));
  assert.equal(listenerPollMs(unset, beside, LISTENING, 2), 2000);
  assert.equal(listenerPollMs(unset, beside, { state: "not-here", text: "" }, 2), false);
});

test("MT2: the listener's answers are counted for the settings as now read, so an answer from before a change back to settings read earlier does not end the reading again", async () => {
  // The hook keeps no settings' answers once nothing reads them, and hands the pace the answers' count.
  const hook = functionIn("client/sb-route-reads.ts", "useListenerStatus");
  const query = nodesIn(hook).find((n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "useQuery")!;
  const fields = new Map(
    (query.arguments[0] as ts.ObjectLiteralExpression).properties.filter(ts.isPropertyAssignment).map((p) => [printed(p.name), printed(p.initializer)]),
  );
  assert.equal(fields.get("gcTime"), "0");
  assert.equal(fields.get("refetchInterval"), 'typeof pace === "function" ? (query) => pace(query.state.data, query.state.dataUpdateCount) : pace');
  // What that does in the query library: port 8787 listening as saved, then 8788 whose bind fails for good (two
  // answers, the reading again ends), then back to 8787, whose first answer is still the one from before the apply.
  const client = new QueryClient();
  const answers: ListenerStatus[] = [];
  const failed = { state: "not-listening" as const, reason: "bind-failed" as const, code: "EACCES", text: "" };
  const options = (values: Settings) => ({
    queryKey: ["listener", values.listenPort],
    queryFn: async () => answers.shift()!,
    gcTime: 0,
    refetchInterval: (q: { state: { data: ListenerStatus | undefined; dataUpdateCount: number } }) => listenerPollMs(values, read(STATUS), q.state.data, q.state.dataUpdateCount),
  });
  const interval = (values: Settings) => options(values).refetchInterval(client.getQueryCache().find({ queryKey: options(values).queryKey })!);
  const cached = (values: Settings) => client.getQueryCache().find({ queryKey: options(values).queryKey });
  const answered = (values: Settings, n: number) => until(() => (cached(values)?.state.dataUpdateCount ?? 0) >= n, `answer ${n} for port ${values.listenPort}`);
  const other = { ...ON, listenPort: 8788 };
  answers.push(LISTENING);
  const observer = new QueryObserver(client, options(ON));
  const stop = observer.subscribe(() => undefined);
  await answered(ON, 1);
  assert.equal(interval(ON), false);
  answers.push(failed, failed);
  observer.setOptions(options(other));
  await answered(other, 1);
  await observer.refetch();
  assert.equal(interval(other), false);
  // Nothing reads 8787's answers now: they are dropped.
  await until(() => cached(ON) === undefined, "8787's answers dropped");
  answers.push(failed);
  observer.setOptions(options(ON));
  await answered(ON, 1);
  assert.equal(interval(ON), 2000);
  stop();
  client.clear();
});

test("the token's state is read again after every copy from Switchboard, which may take its token over", () => {
  const fresh = statusOf({ imported: { state: "never" as const }, changedSinceImport: null, state: "inactive" });
  assert.notDeepEqual(tokenKey(fresh), tokenKey(STATUS));
  assert.notDeepEqual(tokenKey(STATUS), tokenKey(statusOf({ imported: { state: "at" as const, at: "2026-12-05T11:00:00.000Z" } })));
  // Nothing else of the status reads it again.
  assert.deepEqual(tokenKey(STATUS), tokenKey(statusOf({ state: "waiting-for-switchboard", changedSinceImport: CHANGED })));
  assert.deepEqual(tokenKey(undefined), tokenKey(fresh));
});

test("the listener's state is read again every 2 s while it differs from what the saved document asks for, since the part applies it a moment later", () => {
  const OFF = { state: "off" as const, text: "Off" };
  assert.equal(listenerPollMs(ON, read(STATUS), LISTENING, 1), false);
  assert.equal(listenerPollMs(ON, read(STATUS), OFF, 1), 2000);
  assert.equal(listenerPollMs(ON, read(STATUS), OFF, 2), 2000);
  // Not known yet (the first apply outran the RPC's time limit): read again, wherever the job is.
  for (const activeIn of ["agent-vault", "not-here", null] as const) assert.equal(listenerPollMs({ ...ON, activeIn }, read(STATUS), { state: "pending", text: "Not known yet" }, 2), 2000, String(activeIn));
  // The port in use, or a bind that failed without a code: the part tries it again until it binds (`bindRetried`).
  for (const code of ["EADDRINUSE", null]) assert.equal(listenerPollMs(ON, read(STATUS), { state: "not-listening", reason: "bind-failed", code, text: "" }, 2), 2000, String(code));
  for (const values of [{ ...ON, stage2Enabled: false }, { ...ON, activeIn: "not-here" as const }, { ...ON, listenPort: null }]) {
    // Not listening as the document asks: one more read that says the same, then none.
    assert.equal(listenerPollMs(values, read(STATUS), OFF, 1), 2000);
    assert.equal(listenerPollMs(values, read(STATUS), OFF, 2), false);
    assert.equal(listenerPollMs(values, read(STATUS), LISTENING, 2), 2000);
  }
  assert.equal(listenerPollMs(ON, read(STATUS), undefined, 0), false);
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
 * Every phase of the takeover and the status still read or not readable, under the document with the job here,
 * there or not set, Switchboard found, not found or not looked at, copied, not copied or the record not read, changed
 * or not, and the document read by the part or not; `from`, whether the job came from Switchboard (null while that is
 * not read, or where the document's job is not known to the part); `here`, whether the job is this plugin's.
 */
function phaseCases(): { label: string; values: Settings; status: Known<TakeoverStatus>; from: boolean | null; here: boolean }[] {
  const cases: { label: string; values: Settings; status: Known<TakeoverStatus>; from: boolean | null; here: boolean }[] = [];
  for (const activeIn of ["not-here", "agent-vault", null] as const) {
    const values: Settings = { ...ON, activeIn };
    for (const state of ["reading", "failed"] as const) cases.push({ label: `${activeIn} ${state}`, values, status: { state }, from: null, here: activeIn === "agent-vault" });
    for (const state of TAKEOVER_STATES) {
      for (const [switchboardFound, found] of FOUND) {
        for (const { imported, changed: changedSinceImport, copy } of COPIES()) {
          const label = `${activeIn} ${state} ${found} ${copy}`;
          const from = switchboardFound === "yes" || imported.state === "at" ? true : switchboardFound === "no" && imported.state === "never" ? false : null;
          // Where the document does not set it, where the part put the job at its start (MT6): here unless it says inactive or unread.
          const here = activeIn === null ? state !== "inactive" && state !== "unread" : activeIn === "agent-vault";
          cases.push({ label, values, status: read(statusOf({ state, switchboardFound, imported, changedSinceImport })), from, here });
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
  unsaved: true,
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
  for (const { label, values, status, from, here } of phaseCases()) {
    const view = phaseView(values, status);
    seen.add(`${view.key}:${from}`);
    // Still read, or not readable: the RPC failed, or it answered that the part could not read what decides it.
    const unread = view.key === "reading" || view.key === "failed";
    const tiles = view.tiles === null ? [] : [view.tiles.runs, view.tiles.messages];
    const said = [
      view.note?.text,
      view.locked,
      view.tokenLocked,
      ...tiles.flatMap((tile) => [tile.line, tile.pill]),
      view.routes?.word,
      view.routes?.reason,
      view.connections?.text,
      view.connections?.hint,
    ].filter((text) => text !== undefined && text !== null);
    if (unread || from === false) for (const text of said) assert.ok(!text.includes("Switchboard"), `${label}: ${text}`);
    // Other tabs: the phase's sentence, and Open in Messages where the Messages tab is the way on; nothing once done.
    if (view.key === "done") assert.deepEqual([view.note, view.tiles], [null, null], label);
    else assert.equal(view.note?.jump, JUMPS[view.key], label);
    // The token only where the server takes it; the document's controls as the document allows; each lock says why once.
    assert.equal(view.tokenWritable, view.key === "done", label);
    assert.equal(view.settingsWritable, here, label);
    assert.equal(view.locked === null, view.settingsWritable, label);
    // Connections' pill and sentence exactly while the document's writes are not taken (`away` of every row reached so).
    assert.deepEqual([view.routes === null, view.connections === null], [view.settingsWritable, view.settingsWritable], label);
    assert.equal(view.tokenLocked !== null, view.settingsWritable && !view.tokenWritable, label);
    // While unread nothing claims where the job is: one sentence that says only that, and the word for a state not read.
    if (unread) {
      const sentence = view.key === "reading" ? PHASE_TEXTS.reading : PHASE_TEXTS.unread;
      assert.deepEqual([view.note?.text, ...tiles.map((tile) => tile.line)], [sentence, sentence, sentence], label);
      assert.deepEqual(tiles.map((tile) => tile.pill), view.key === "reading" ? ["Checking", "Checking"] : ["Unknown", "Unknown"], label);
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
  // Every phase and the status unread, each the ways it can come about: from Switchboard, turned on without it, or
  // where the part could not read which (done, with no way back offered; or failed).
  assert.deepEqual([...seen].sort(), [
    "back:true",
    "before:true",
    "copied:true",
    "done:false",
    "done:null",
    "done:true",
    "failed:false",
    "failed:null",
    "failed:true",
    "fresh:false",
    "keys-refused-alone:false",
    "keys-refused:true",
    "reading:null",
    "starting:false",
    "unsaved:true",
    "waiting:true",
  ]);
});

// ---- no surface speaks of Switchboard where the job is not from it or the status is unread ---------------------------

/** Every refusal a write of the messages document can give on `values`, as the app says it. */

function refusalsOn(values: Settings, status: Known<TakeoverStatus>): string[] {
  const agent = { provider: "claude", model: "opus", mode: "plan" };
  const writes: ((doc: Settings) => MessagesChange)[] = [
    (doc) => setMessagesOn(doc, true),
    (doc) => setPushLanguage(doc, "de"),
    (doc) => setMessagesService(doc, null),
    (doc) => setSchedule(doc, "sched-1", true, NOW),
    (doc) => removeSchedule(doc, "sched-1"),
    (doc) => setPush(doc, { id: "sched-1", agent: true }, false),
    (doc) => confirmSilent(doc, "sched-1", NOW.toISOString(), []),
    (doc) => setRoute(doc, "p-a", "p-b", agent),
    (doc) => removeRoute(doc, RULE.fromProject, RULE.toProject),
    (doc) => setRouteDetails(doc, RULE.fromProject, RULE.toProject, { model: "sonnet" }),
    (doc) => setSameProject(doc, "p-a", true, agent),
    (doc) => setAgentScheduleRules(doc, "p-a", (rules) => ({ ...rules, cap: rules.cap + 1 })),
    (doc) => withoutProject(doc, RULE.fromProject),
    (doc) => {
      const saved = saveDraft(doc, { listenPort: "8788" }, LISTENER_FIELDS);
      return { values: saved.next, problem: saved.problem };
    },
  ];
  return writes.map((write) => phaseWorded(write, status)(values).problem).filter((text): text is string => text !== null);
}

test("MT1: no surface speaks of Switchboard where the job is not from it or the status is unread: Connections (list, map, pills, sheet), the takeover card, the listener's line and every refused write, in every phase", () => {
  /** What names Switchboard, by phase, surface and text, with one case where it shows. */
  const problems = new Map<string, string>();
  const listenerLines = [
    ...NOT_LISTENING_REASONS.map((reason) => listenerStatusText({ state: "not-listening", reason, code: null })),
    ...(["pending", "not-here", "off"] as const).map((state) => listenerStatusText({ state })),
  ];
  for (const { label, values, status, from } of phaseCases()) {
    const view = phaseView(values, status);
    if (!(view.key === "reading" || view.key === "failed" || from === false)) continue;
    const messages = { ...(CONNECTION_ROUTES.messages as Settings), activeIn: values.activeIn };
    const given = connectionInputs({ ...CONNECTION_ROUTES, messages, takeover: status });
    const model = connectionsModel(given);
    const opened = new Set(model.projects.map((p) => p.id));
    const sheet = sheetView({
      projectId: "p-shop",
      projects: given.projects,
      messages,
      vault: { state: "reading" },
      routes: model.routes ?? [],
      takeover: status,
      lists: { state: "reading" },
      listsLatest: { state: "reading" },
      schedules: { state: "reading" },
      settled: { lists: { state: "reading" }, schedules: { state: "reading" } },
      instructions: { state: "reading" },
      catalog: { state: "reading" },
    });
    const surfaces: [string, unknown][] = [
      ["list", (["projects", "accounts", "services", "routes"] as const).map((pivot) => connectionsView(model, { pivot, search: "", opened }))],
      ["map", mapView(model, null)],
      ["pills", model.routes],
      ["sheet", sheet],
      ["takeover", takeoverView(values, status, NOW.getTime())],
      ["listener", listenerLines],
      ["refusals", refusalsOn(values, status)],
    ];
    for (const [surface, shown] of surfaces) {
      for (const text of new Set(stringsIn(shown))) if (text.includes("Switchboard") && !problems.has(`${view.key} ${surface}: ${text}`)) problems.set(`${view.key} ${surface}: ${text}`, label);
    }
  }
  assert.deepEqual([...problems].map(([found, label]) => `${found} (${label})`), []);
});

test("refused keys without Switchboard: the card says a restart does not help and the keys must be made anew, naming no Switchboard (docs/reference.md)", () => {
  const { hint } = MESSAGES_TEXTS.takeover.keysRefusedAlone;
  assert.doesNotMatch(hint, /then on again/);
  assert.match(hint, /made anew/);
  assert.doesNotMatch(hint, /Switchboard/);
});

test("the token form is writable only where the server takes the token, once Agent Vault does the job; elsewhere locked with the phase's one sentence", () => {
  const alone = statusOf({ switchboardFound: "no", imported: { state: "never" as const }, changedSinceImport: null });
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
 * takeover card's Copy Again (only while Switchboard is found) and the copy's time (how often the listener is read
 * again goes by `phaseView`, like its query key in client/sb-route-reads.ts; the status's pace is `statusPollMs` in
 * sb-phase.ts); the writes' own guards on the document as saved, and the copy's; and the checklist, which while the
 * status is unread says what the document alone says. A document that does not set where the job is was never
 * written to but its defaults (the first write sets it, `writableDocument`; the copy sets it, `applyImport`), so these
 * reads lose nothing by taking it as not here (MT6).
 */
const JOB_READS_ALLOWED = [
  "sb-messages-edits.ts:importedInto: activeIn",
  "sb-messages-edits.ts:saveDraft: activeIn",
  "sb-messages-view.ts:phaseFor: activeIn",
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
    ['const x = { state: "a", imported: { state: "never" as const }, switchboardFound: "yes", activeIn: "x" };\nexport const t = [x.state, x.imported, x.switchboardFound, x.activeIn];', 0],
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

// ---- the source check: a sentence about Switchboard only in its tables ------------------------------------------------

/** The files whose texts could name Switchboard to the owner: the app, the shared messages code and the part's texts. */
const SWITCHBOARD_TEXT_FILES = () => [...sourcesIn(["client", "shared/switchboard"]), ...sourcesIn(["server/switchboard"]).filter(([path]) => path === "server/switchboard/texts.ts")];

/** Top-level tables whose entries are each a home of their own: the part's refusals of an RPC, the server's boundary. */
const BY_ENTRY = new Set(["rpcError"]);

/**
 * Where a text in `files` names Switchboard: every string literal, template part and JSX text that holds the word, as
 * `file:declaration` (the top-level declaration it stands in), or `file:declaration.entry` for a table of `BY_ENTRY`.
 * Comments are no text.
 */
function switchboardTexts(files: ReadonlyArray<readonly [string, string]>): string[] {
  const homes = new Set<string>();
  for (const [path, code] of files) {
    const source = parseSource(path, code);
    for (const node of nodesIn(source)) {
      const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node);
      if (!literal || !node.text.includes("Switchboard")) continue;
      let top: ts.Node = node;
      let entry: string | null = null;
      for (let at: ts.Node = node; !ts.isSourceFile(at); at = at.parent) {
        if (ts.isPropertyAssignment(at) && (ts.isIdentifier(at.name) || ts.isStringLiteral(at.name))) entry = at.name.text;
        top = at;
      }
      const name = ts.isVariableStatement(top)
        ? top.declarationList.declarations.map((d) => d.name.getText(source)).join(",")
        : ts.isFunctionDeclaration(top) && top.name !== undefined
          ? top.name.text
          : `(${ts.SyntaxKind[top.kind]})`;
      homes.add(`${path}:${name}${BY_ENTRY.has(name) && entry !== null ? `.${entry}` : ""}`);
    }
  }
  return [...homes].sort();
}

/**
 * Where a sentence may name Switchboard, each for its reason. Anywhere else a surface would hang one on a boolean of its
 * own (MT1): where the job is, Connections, the writes' refusals and the part's refusals of an RPC take their words
 * from these.
 */
const SWITCHBOARD_TEXTS_ALLOWED = [
  // The takeover card's and the checklist's words, picked by the phase (`takeoverView`, `checklist`).
  "client/sb-messages-view.ts:MESSAGES_TEXTS",
  // The one table's sentences (`phaseView`), used only in the rows of a phase with Switchboard.
  "client/sb-phase.ts:PHASE_TEXTS",
  // What agents read: the part speaks to them under Switchboard's name (its headers and badge), as the original did.
  "server/switchboard/texts.ts:NO_PROJECT_NAME",
  "server/switchboard/texts.ts:instructionsText",
  "server/switchboard/texts.ts:messageText",
  "server/switchboard/texts.ts:replyText",
  "server/switchboard/texts.ts:schedulesLine",
  // Log lines, for the owner reading the plugin log, about Switchboard's files and whether it is on the host.
  "server/switchboard/texts.ts:partText",
  "server/switchboard/texts.ts:takeoverText",
  // The takeover's own refusals, about Switchboard's files; no other refusal of an RPC guesses a cause.
  "server/switchboard/texts.ts:rpcError.switchboardInvalid",
  "server/switchboard/texts.ts:rpcError.switchboardKeysMalformed",
  "server/switchboard/texts.ts:rpcError.switchboardNotFound",
  "server/switchboard/texts.ts:rpcError.switchboardTooLarge",
  "server/switchboard/texts.ts:rpcError.switchboardUnsafe",
  "server/switchboard/texts.ts:rpcError.takeoverWhileActive",
];

test("MT1: a text names Switchboard only in the listed tables of the app, the shared messages code and the part's texts; a server refusal or a Connections file never does", () => {
  assert.deepEqual(switchboardTexts(SWITCHBOARD_TEXT_FILES()), [...SWITCHBOARD_TEXTS_ALLOWED].sort());
});

test("the check of texts that name Switchboard finds one planted anywhere else, in a literal, a template or JSX text, and no comment", () => {
  const files = new Map(SWITCHBOARD_TEXT_FILES());
  const plant = (file: string, from: string, to: string) => {
    const code = files.get(file)!;
    assert.ok(code.includes(from), `${file}: ${from}`);
    files.set(file, code.replace(from, to));
  };
  plant("client/connections-list.ts", "export function noticesOf(", "const PLANTED = `${1} Switchboard`;\nvoid PLANTED;\nexport function noticesOf(");
  plant("shared/switchboard/settings.ts", "  full: `At most ${MAX_LIST} schedules", '  inactive: "Switchboard still does this job",\n  full: `At most ${MAX_LIST} schedules');
  plant("server/switchboard/texts.ts", "so the service token can't be stored", "so Switchboard sets the service token");
  plant("client/connections-texts.ts", "export const sentence =", "// Switchboard, in a comment only.\nexport const sentence =");
  files.set("client/planted.tsx", "export const Planted = () => <Text>Switchboard still sends them</Text>;\n");
  assert.deepEqual(
    switchboardTexts([...files]).filter((home) => !SWITCHBOARD_TEXTS_ALLOWED.includes(home)),
    [
      "client/connections-list.ts:PLANTED",
      "client/planted.tsx:Planted",
      "server/switchboard/texts.ts:rpcError.tokenWithoutJob",
      "shared/switchboard/settings.ts:SCHEDULE_WRITE_TEXTS",
    ],
  );
});

// ---- where the job is on the Connections tab: phaseView and nothing else -------------------------------------------

/**
 * The files of the Connections tab, which read no field of the takeover's status and go by `phaseView` alone: its own
 * (`connections-*`), the one wording of a route's state and the one home of the routes' reads.
 */
const isConnectionsFile = (name: string) => /^connections-[\w-]+\.tsx?$/.test(name) || name === "sb-routes.ts" || name === "sb-route-reads.ts" || name === "route-pill.tsx";

/**
 * Every use in `file` of the function of client/sb-phase.ts declared as `home` (`sb-phase.ts:jobHere`,
 * `sb-phase.ts:phaseView`), as `file:function`: a name that stands for it, followed by its symbol (imported under any
 * name, through the module's namespace, indexed or destructured), wherever it stands: called, handed on as a callback
 * or kept in a variable. Its own declaration and the import and export lines, which use nothing, do not count.
 */
function phaseUses(program: ts.Program, file: ts.SourceFile, home: "sb-phase.ts:jobHere" | "sb-phase.ts:phaseView"): string[] {
  const checker = program.getTypeChecker();
  return nodesIn(file).flatMap((node) => {
    let symbol: ts.Symbol | undefined;
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return [];
      if ((ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isFunctionDeclaration(parent)) && parent.name === node) return [];
      if (ts.isBindingElement(parent) && parent.propertyName === node && ts.isObjectBindingPattern(parent.parent)) {
        symbol = checker.getNonNullableType(checker.getTypeAtLocation(parent.parent)).getProperty(node.text);
      } else symbol = checker.getSymbolAtLocation(node);
    } else if (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) {
      symbol = checker.getSymbolAtLocation(node);
    }
    const declaration = resolved(checker, symbol)?.declarations?.[0];
    return declaration !== undefined && declaredAt(declaration) === home ? [`${file.fileName.slice(CLIENT.length + 1)}:${holderOf(node)}`] : [];
  });
}

/**
 * Where the job is, decided in client/sb-phase.ts only (`phaseView`, with `jobHere` inside it, which the module does not
 * export, so no surface hangs a sentence of its own on its `false`), on the client as it is or with `files` read
 * instead (the mutations). The problems found; none when it holds.
 */
function jobHomeProblems(files: ReadonlyMap<string, string> = new Map(), allowed: readonly string[] = JOB_READS_ALLOWED): string[] {
  const program = clientProgram(files);
  const client = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  const name = (f: ts.SourceFile) => f.fileName.slice(CLIENT.length + 1);
  const problems: string[] = [];
  // No Connections file reads where the job is itself, and none is allowed to.
  for (const file of client.filter((f) => isConnectionsFile(name(f)))) problems.push(...jobReads(program, file).map((r) => `reads itself: ${r}`));
  problems.push(...allowed.filter((r) => isConnectionsFile(r.slice(0, r.indexOf(":")))).map((r) => `allowed: ${r}`));
  // jobHere is not exported, and used in its own home only.
  const phase = client.find((f) => name(f) === "sb-phase.ts")!;
  const checker = program.getTypeChecker();
  const module = checker.getSymbolAtLocation(phase);
  if (module !== undefined && checker.getExportsOfModule(module).some((e) => e.name === "jobHere")) problems.push("exported: jobHere");
  for (const file of client.filter((f) => name(f) !== "sb-phase.ts")) problems.push(...phaseUses(program, file, "sb-phase.ts:jobHere").map((c) => `uses jobHere: ${c}`));
  // In its home nothing but phaseOf, jobHere and writableDocument (the first write's pin, MT6) reads the document's activeIn.
  problems.push(...jobReads(program, phase).filter((r) => r.endsWith(": activeIn") && !["sb-phase.ts:phaseOf: activeIn", "sb-phase.ts:jobHere: activeIn", "sb-phase.ts:writableDocument: activeIn"].includes(r)).map((r) => `in sb-phase.ts: ${r}`));
  return problems;
}

test("where the job is on the Connections tab: no Connections file reads activeIn or the takeover's status, jobHere is not exported and used only in its home, the Connections files go by phaseView, and in sb-phase.ts only phaseOf, jobHere and writableDocument read activeIn", () => {
  assert.deepEqual(jobHomeProblems(), []);
  const program = clientProgram();
  const client = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  // jobHere is used inside sb-phase.ts alone.
  const calls = client.flatMap((f) => phaseUses(program, f, "sb-phase.ts:jobHere"));
  assert.deepEqual(calls.sort(), ["sb-phase.ts:phaseOf", "sb-phase.ts:phaseView", "sb-phase.ts:statusPollMs", "sb-phase.ts:writableDocument"]);
  // The Connections files go by phaseView, through the model, the sheet's view and the listener's read.
  const views = client.filter((f) => isConnectionsFile(f.fileName.slice(CLIENT.length + 1))).flatMap((f) => phaseUses(program, f, "sb-phase.ts:phaseView"));
  assert.deepEqual(views.sort(), ["connections-model.ts:connectionsModel", "connections-sheet-view.ts:sheetView", "sb-route-reads.ts:useListenerStatus"]);
});

test("the check of where the job is on the Connections tab fails on each planted violation, however it is written", () => {
  const read = (file: string) => readFileSync(join(CLIENT, file), "utf8");
  const planted = new Map<string, string>();
  const edit = (file: string, from: string, to: string) => {
    const code = planted.get(join(CLIENT, file)) ?? read(file);
    assert.ok(code.includes(from), `${file}: ${from}`);
    planted.set(join(CLIENT, file), code.replace(from, to));
  };
  // A Connections file that reads activeIn itself, destructured or indexed too, or the takeover's status; a new one too.
  edit("sb-route-reads.ts", "[phaseView(values, takeover).settingsWritable, values.stage2Enabled", '[values.activeIn === "agent-vault", values.stage2Enabled');
  edit("connections-model.ts", "const phase = messages === null ? null : phaseView(messages, inputs.takeover);", 'const phase = messages === null ? null : phaseView(messages, inputs.takeover);\n  let active = false;\n  if (messages !== null) {\n    const { activeIn } = messages;\n    active = activeIn === "agent-vault";\n  }\n  void active;');
  edit("sb-routes.ts", "export type ListenerStatus", 'export const also = (v: Settings) => v["activeIn"];\nexport type ListenerStatus');
  planted.set(join(CLIENT, "connections-planted.ts"), 'import type { TakeoverStatus } from "../shared/switchboard/rpc";\nexport const planted = (s: TakeoverStatus) => s.switchboardFound;\n');
  // jobHere exported again, and used outside its home (the Messages tab, its tile, the Overview, Scheduled runs, the
  // threads), under any name: called, handed on as a callback, kept in a variable first, or reached through the
  // module's namespace.
  const callers = ["sb-messages-view.ts", "overview.tsx", "sb-runs-view.ts", "sb-threads-view.ts", "sb-runs-screen.tsx"];
  const uses = [
    "export const planted = (v: Doc) => here(v);",
    "export const planted = (v: Doc) => [v].some(here);",
    "const kept = here;\nexport const planted = (v: Doc) => kept(v);",
    "export const planted = (v: Doc) => phase.jobHere(v);",
    'export const planted = (v: Doc) => phase["jobHere"](v);',
    "const { jobHere: taken } = phase;\nexport const planted = (v: Doc) => taken(v);",
  ];
  callers.forEach((file, i) => {
    const head = 'import { jobHere as here } from "./sb-phase";\nimport * as phase from "./sb-phase";\nimport type { Settings as Doc } from "../shared/switchboard/settings";\n';
    planted.set(join(CLIENT, file), `${head}${read(file)}\n${uses[i]!}\n`);
  });
  // The one left over is planted in a sixth file, so every form is shown.
  planted.set(join(CLIENT, "sb-planted.ts"), `import * as phase from "./sb-phase";\nimport type { Settings as Doc } from "../shared/switchboard/settings";\n${uses[5]!}\n`);
  // In sb-phase.ts a third reader of activeIn.
  edit("sb-phase.ts", "const settingsWritable = jobHere(values, status);", 'const settingsWritable = values.activeIn === "agent-vault";');
  edit("sb-phase.ts", "\nfunction jobHere(", "\nexport function jobHere(");
  const problems = jobHomeProblems(planted);
  const expected = [
    "reads itself: sb-route-reads.ts:useListenerStatus: activeIn",
    "reads itself: connections-model.ts:connectionsModel: activeIn",
    "reads itself: sb-routes.ts:also: activeIn",
    "reads itself: connections-planted.ts:planted: switchboardFound",
    "uses jobHere: sb-messages-view.ts:planted",
    "uses jobHere: overview.tsx:planted",
    "uses jobHere: sb-runs-view.ts:(top)",
    "uses jobHere: sb-threads-view.ts:planted",
    "uses jobHere: sb-runs-screen.tsx:planted",
    "uses jobHere: sb-planted.ts:(top)",
    "in sb-phase.ts: sb-phase.ts:phaseView: activeIn",
    "exported: jobHere",
  ];
  for (const problem of expected) assert.ok(problems.includes(problem), `${problem}\n${problems.join("\n")}`);
  // A read of where the job is allowed for a Connections file.
  const allowed = jobHomeProblems(new Map(), [...JOB_READS_ALLOWED, "connections-model.ts:connectionsModel: activeIn"]);
  assert.deepEqual(allowed, ["allowed: connections-model.ts:connectionsModel: activeIn"]);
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

/** The keys of the `useQuery` calls under `node`. */
function queryKeys(node: ts.Node): (readonly unknown[])[] {
  return nodesIn(node)
    .filter((n): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "useQuery")
    .map((call) => {
      const options = call.arguments[0]!;
      const key = ts.isObjectLiteralExpression(options) ? options.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === "queryKey") : undefined;
      if (key === undefined) throw new Error(`a query without a key: ${printed(call)}`);
      return keyValue(key.initializer);
    });
}

/**
 * The keys of every query `node` reads, in `file`: its own `useQuery` calls, and those of each read hook (a `use…`
 * function) it calls that `file` imports from another client file, followed there through the import, however deep.
 * `code` holds files read instead of the repo's (the mutations).
 */
function keysRead(file: string, node: ts.Node, code: ReadonlyMap<string, string>, seen = new Set<string>()): (readonly unknown[])[] {
  const source = node.getSourceFile();
  const hooks = new Map<string, { file: string; name: string }>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.moduleSpecifier.text.startsWith("./")) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    const from = `client/${statement.moduleSpecifier.text.slice(2)}`;
    const target = [`${from}.ts`, `${from}.tsx`].find((f) => code.has(f) || existsSync(join(ROOT, f)));
    if (target === undefined) continue;
    for (const element of bindings.elements) {
      const name = (element.propertyName ?? element.name).text;
      if (/^use[A-Z]/.test(name)) hooks.set(element.name.text, { file: target, name });
    }
  }
  const followed = nodesIn(node)
    .filter((n): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && hooks.has(n.expression.text))
    .flatMap((call) => {
      const hook = hooks.get((call.expression as ts.Identifier).text)!;
      const at = `${hook.file}:${hook.name}`;
      if (seen.has(at)) return [];
      seen.add(at);
      const fn = functionIn(hook.file, hook.name, code.get(hook.file) ?? readFileSync(join(ROOT, hook.file), "utf8"));
      return keysRead(hook.file, fn, code, seen);
    });
  return [...queryKeys(node), ...followed];
}

/** MT2's check on the Messages reads as they are, or with `code` read instead (the mutations): Check Again reads every query again. */
function checkAgainCheck(code: ReadonlyMap<string, string> = new Map()): void {
  const name = "client/sb-messages-reads.ts";
  const file = parseSource(name, code.get(name) ?? readFileSync(join(ROOT, name), "utf8"));
  const read = keysRead(name, file, code);
  // The status, the listener, the token, the notes, the threads and the catalog.
  assert.equal(read.length, 6, JSON.stringify(read));
  const refresh = nodesIn(file).find((n): n is ts.PropertyAssignment => ts.isPropertyAssignment(n) && n.name.getText() === "refresh");
  assert.ok(refresh !== undefined);
  const keys = KEYS as unknown as Record<string, unknown>;
  const refreshed = nodesIn(refresh.initializer)
    .filter((n): n is ts.Identifier => ts.isIdentifier(n) && Array.isArray(keys[n.text]))
    .map((n) => keys[n.text] as unknown[]);
  // React Query invalidates by prefix: each key read starts with a key refreshed.
  for (const key of read) assert.ok(refreshed.some((r) => r.every((part, i) => key[i] === part)), JSON.stringify(key));
}

test("MT2: Check Again reads everything again: refresh invalidates the key of every query the Messages tab and its tile read, also those of the read hooks it calls in another file", () => {
  checkAgainCheck();
  // The reads of a route's state live in client/sb-route-reads.ts and are followed there: without their keys in
  // refresh, or with a query of their hooks that refresh misses, the check fails.
  const reads = "client/sb-messages-reads.ts";
  const code = readFileSync(join(ROOT, reads), "utf8");
  const all = "[SB_TAKEOVER_KEY, SB_LISTENER_KEY, SB_TOKEN_KEY, SB_PAIR_NOTES_KEY, SB_THREADS_KEY, CATALOG_KEY]";
  assert.ok(code.includes(all));
  for (const key of ["SB_LISTENER_KEY, ", "SB_PAIR_NOTES_KEY, "]) {
    assert.throws(() => checkAgainCheck(new Map([[reads, code.replace(all, all.replace(key, ""))]])), assert.AssertionError, key);
  }
  const hooks = "client/sb-route-reads.ts";
  const hooksCode = readFileSync(join(ROOT, hooks), "utf8");
  const listen = "queryKey: [...SB_LISTENER_KEY, applied],";
  assert.ok(hooksCode.includes(listen));
  assert.throws(() => checkAgainCheck(new Map([[hooks, hooksCode.replace(listen, "queryKey: [...SB_SCHEDULES_KEY, applied],").replace("import { SB_LISTENER_KEY,", "import { SB_SCHEDULES_KEY, SB_LISTENER_KEY,")]])), assert.AssertionError);
  // A hook imported under another name is followed too.
  const renamed = code.replace("useListenerStatus, usePairNotes }", "useListenerStatus as useListener, usePairNotes }").replace("const listener = useListenerStatus(", "const listener = useListener(");
  assert.notEqual(renamed, code);
  checkAgainCheck(new Map([[reads, renamed]]));
  assert.throws(() => checkAgainCheck(new Map([[reads, renamed.replace(all, all.replace("SB_LISTENER_KEY, ", ""))]])), assert.AssertionError);
});

test("MT2: a checklist item's jump goes where the item says: the button's label and its press name item.jump, and the jump's slot is as wide as the widest of CHECK_JUMPS", () => {
  const line = functionIn("client/sb-messages-screen.tsx", "CheckLine");
  const openIn = nodesIn(line)
    .filter((n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "CONNECTION_TEXTS.openIn")
    .map((call) => call.arguments.map(printed).join(", "));
  assert.deepEqual(openIn.sort(), ["tab", "target"]);
  assert.deepEqual(initializers(line, "target").map(printed), ["item.jump"]);
  assert.ok(nodesIn(line).some((n) => ts.isCallExpression(n) && printed(n) === "onJump(target)"), "the press goes to the item's tab");
  // The slot's sizers are one per jump of CHECK_JUMPS, all of them, handed to the slot as they are.
  assert.deepEqual(initializers(line, "sizers").map((e) => (ts.isCallExpression(e) ? printed(e.expression) : printed(e))), ["CHECK_JUMPS.map"]);
  assert.deepEqual(jsxIn(line, "WordSlot").map((e) => e.attributes.get("sizers")), ["sizers"]);
  // No tab is named in the line or where the screen hands it its press: the item says where.
  assert.deepEqual(nodesIn(line).filter((n) => ts.isStringLiteral(n) && SETTINGS_TABS.some((tab) => tab.id === n.text)).map(printed), []);
  const screen = parseSource("client/sb-messages-screen.tsx", readFileSync(join(ROOT, "client/sb-messages-screen.tsx"), "utf8"));
  const handed = jsxIn(screen, "CheckLine").map((e) => e.attributes.get("onJump"));
  assert.deepEqual(handed, ["nav.openTab"]);
  // Every jump an item can have is in CHECK_JUMPS.
  const jumps = new Set<string | null>();
  for (const patch of [{}, { vault: { state: "failed" as const } }, { listener: { state: "failed" as const } }]) for (const item of checklist(ON, reads(patch))) jumps.add(item.jump);
  jumps.add(checklist(ON, reads({ vault: read(vaultSchema.parse({ defaultServices: [] })) })).find((i) => i.step === "routes")!.jump);
  for (const jump of jumps) if (jump !== null) assert.ok((CHECK_JUMPS as readonly string[]).includes(jump), jump);
});

test("the numbers in the tab's and the listener's texts come from their constants: the port bounds, the rate limit and its default, the port retry", () => {
  const retry = `within ${PORT_RETRY_MS / 1000} seconds`;
  assert.ok(MESSAGES_TEXTS.takeover.waiting.hint.includes(retry), MESSAGES_TEXTS.takeover.waiting.hint);
  assert.ok(MESSAGES_TEXTS.takeover.starting.hint.includes(retry), MESSAGES_TEXTS.takeover.starting.hint);
  assert.equal(settingsSchema.parse({}).rateLimitPerHour, RATE_LIMIT_DEFAULT);
  assert.equal(MESSAGES_TEXTS.fields.rateLimitPerHour.hint, `Per project, refused ones included; ${RATE_LIMIT_DEFAULT} by default.`);
  assert.equal(MESSAGES_TEXTS.fields.rateLimitPerHour.placeholder, String(RATE_LIMIT_DEFAULT));
  assert.equal(problemOf("rateLimitPerHour", String(RATE_LIMIT_MAX)), null);
  assert.equal(problemOf("rateLimitPerHour", String(RATE_LIMIT_MAX + 1)), `A whole number from 1 to ${RATE_LIMIT_MAX}.`);
  assert.equal(problemOf("listenPort", String(LISTEN_PORT_MAX)), null);
  assert.equal(problemOf("listenPort", String(LISTEN_PORT_MAX + 1)), `A whole number from 1 to ${LISTEN_PORT_MAX}, or empty.`);
  assert.deepEqual(listenTarget("127.0.0.1", LISTEN_PORT_MAX), { address: "127.0.0.1", port: LISTEN_PORT_MAX });
  assert.equal(listenTarget("127.0.0.1", LISTEN_PORT_MAX + 1), "port");
  assert.equal(
    listenerStatusText({ state: "not-listening", reason: "port", code: null }),
    `Not listening: the listen port is not accepted; it must be a whole number from 1 to ${LISTEN_PORT_MAX}`,
  );
  assert.ok(listenerText.invalidTarget("port").includes(`the listen port is not a number from 1 to ${LISTEN_PORT_MAX},`));
});

// ---- the takeover card and the reading again at the schema's limits (MT8) --------------------------------------

/**
 * One takeover card at the document's limits takes well under a millisecond, too short to time against a fixed budget
 * on a busy machine, so each timed call makes it `TAKEOVER_RUNS` times. The budget in milliseconds is about midway (by
 * ratio) between the count over the projects once and the cheapest walk over them per project (a look for each in
 * the list of their IDs), measured on a quiet machine for the fifty runs: about 14 ms against 105 to 110.
 */
const TAKEOVER_RUNS = 50;
const TAKEOVER_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_PROJECTS, 40]];

test("MT8: the takeover card with the document's lists at the schema's limits is made in a fixed budget: MAX_LIST schedules and routes, and MAX_PROJECTS projects with schedules set by agents on", () => {
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  const atCap = (projects: number): Settings => ({
    ...ON,
    activeIn: "not-here",
    schedules: range(MAX_LIST).map((i) => ({ scheduleId: `s${i}`, push: true })),
    pairs: range(MAX_LIST).map((i) => ({ ...RULE, fromProject: `p${i}`, toProject: `p${i + 1}` })),
    agentSchedules: Object.fromEntries(range(projects).map((i) => [`p${i}`, { ...AGENT_SCHEDULE_DEFAULTS, enabled: true }])),
  });
  // The copied card counts the projects with schedules set by agents on, the only list it walks.
  const status = read(statusOf({ state: "inactive" }));
  const card = takeoverView(atCap(MAX_PROJECTS), status, NOW.getTime());
  assert.equal(card.phase, "copied");
  assert.equal(card.facts?.find((fact) => fact.label === MESSAGES_TEXTS.takeover.facts.agentProjects)?.value, String(MAX_PROJECTS));
  underOnLongList(`takeoverView, ${TAKEOVER_RUNS} times`, "projects with schedules set by agents", TAKEOVER_AT_CAP, atCap, (values) => {
    for (let i = 0; i < TAKEOVER_RUNS; i++) takeoverView(values, status, NOW.getTime());
  });
});

test("MT8: the reading again of the listener takes only the document's single fields it reads, no list, and answers as for the whole document", () => {
  const listeners: Array<ListenerStatus | undefined> = [
    LISTENING,
    { state: "off", text: "Off" },
    { state: "pending", text: "Not known yet" },
    { state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "" },
    undefined,
  ];
  const docs: Settings[] = [ON, { ...ON, activeIn: "not-here" }, { ...ON, activeIn: null }, { ...ON, stage2Enabled: false }, { ...ON, listenAddress: null }, { ...ON, listenPort: 9999 }];
  for (const doc of docs) {
    const { activeIn, stage2Enabled, listenAddress, listenPort } = doc;
    for (const status of [read(STATUS), read(statusOf({ state: "inactive" })), { state: "reading" as const }])
      for (const listener of listeners)
        for (const answers of [0, 1, 2])
          assert.equal(listenerPollMs({ activeIn, stage2Enabled, listenAddress, listenPort }, status, listener, answers), listenerPollMs(doc, status, listener, answers));
  }
});
