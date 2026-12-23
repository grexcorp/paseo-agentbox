// The Messages tab's view model (client/sb-messages-view.ts), its edits (client/sb-messages-edits.ts) and its writes
// (shared/switchboard/settings.ts), with Switchboard's tests `overview`, `draft` (the save and lock parts) and `visuals`
// (the pill colours) ported against it: the job card follows the status RPC in every state; the checklist says
// what messages need, and waits while they are off or the job is turned off; the Overview tiles of Scheduled runs
// and Messages; the service token shows only whether one is stored; the listener's typed fields save only what changed
// and is valid, and nothing while the job is turned off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import * as KEYS from "../client/keys";
import { mutedTextColor, pillColors } from "../client/colors";
import { SETTINGS_TABS } from "../client/nav";
import {
  advancedView,
  afterDiscard,
  afterSave,
  changedFields,
  LISTENER_FIELDS,
  needsTurnOnForm,
  problemOf,
  saveDraft,
  shownText,
  turnOnMessages,
  turnOnProblems,
  withEdit,
  type Draft,
  type TurnOnForm,
} from "../client/sb-messages-edits";
import {
  CHECK_JUMPS,
  CHECK_PILLS,
  CHECK_WORDS,
  checklist,
  listenerPollMs,
  MESSAGES_TEXTS,
  messagesTile,
  routeStates,
  runsTile,
  jobCardView,
  messagesSwitchView,
  tokenView,
  type MessagesReads,
} from "../client/sb-messages-view";
import { jobKnown, type JobRead } from "../client/sb-job-reads";
import { PHASE_TEXTS, phaseView, phaseWorded, statusPollMs, wordedRefusal } from "../client/sb-phase";
import type { Known } from "../client/known";
import { updateChanged, updateDocument, type Updatable } from "../client/settings-update";
import { ROUTE_LOOKS, listenerFit, uncheckedBy, type ListenerStatus } from "../client/sb-routes";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { until } from "./harness";
import { runsView } from "../client/sb-runs-view";
import {
  NOT_LISTENING_REASONS,
  PORT_RETRY_MS,
  JOB_STATES,
  type ScheduleListRow,
  type JobStatus,
  type ThreadRow,
} from "../shared/switchboard/rpc";
import {
  confirmSilent,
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
import { functionIn, holderOf, initializers, jsxIn, nodesIn, parseSource, printed } from "./source-code";
import { ROOT, sourcesIn } from "./sources";
import { connectionsModel } from "../client/connections-model";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { inputs as connectionInputs, ROUTES as CONNECTION_ROUTES, stringsIn, valueOf } from "./connections.fixtures";
import { connectionsView } from "../client/connections-list";
import { START } from "../client/connections-state";
import { mapView } from "../client/connections-map";
import { sheetView } from "../client/connections-sheet-view";
import { listenerStatusText, listenerText } from "../server/switchboard/texts";
import { listenTarget } from "../server/switchboard/listener";
import { propertyOptions } from "./property";

/** The random tests' seed and runs (docs/invariants.md, "Other seeds and replaying a failure"). */
const params = propertyOptions({ seed: 20261214, numRuns: 300 });

const read = <T>(value: T): Known<T> => ({ state: "read", value });
const NOW = new Date("2026-12-05T13:00:00.000Z");

const RULE: PairRule = {
  fromProject: "prj_web",
  toProject: "prj_docs",
  provider: "claude",
  model: "opus",
  mode: "plan",
  archiveWhenDone: false,
};
/** The messages document with the job here, messages on, a listener, one route and a messages service. */
const ON: Settings = {
  ...settingsSchema.parse({}),
  activeIn: "agentbox",
  stage2Enabled: true,
  listenAddress: "127.0.0.1",
  listenPort: 8787,
  pairs: [RULE],
  messagesService: "messages",
};
const STATUS: JobRead = { state: "active" };
const LISTENING = {
  state: "listening" as const,
  address: "127.0.0.1",
  port: 8787,
  text: "Listening on 127.0.0.1:8787",
};
/** The listener's answer while it has no address and port. */
const OFF_LISTENER = { state: "not-listening" as const, reason: "missing" as const, code: null, text: "" };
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
/** The job card with where the job is as `status`, and everything else read as READS but for `patch`. */
const jobCard = (values: Settings, status: Known<JobRead>, patch: Partial<MessagesReads> = {}) =>
  jobCardView(values, reads({ ...patch, status }));
const items = (values: Settings, patch: Partial<MessagesReads> = {}) =>
  Object.fromEntries(checklist(values, reads(patch)).map((item) => [item.step, [item.state, item.hint]]));

// ---- the job: the buttons follow the status RPC ------------------------------------------------------------

/** A status of every kind the RPC answers, and the document's `activeIn`. */
const statusOf = (patch: Partial<JobRead>): JobRead => ({ ...STATUS, ...patch });

test("the phases are those of a plugin on its own: the document as Paseo creates it with status active is done with Turn Off under More, `not-here` is fresh with Turn On, a port not ours is starting, and no phase, card, tile, route pill or note names Switchboard", () => {
  const paseos = settingsSchema.parse({});
  const turnedOff: Settings = { ...paseos, activeIn: "not-here" };
  const at = (state: JobStatus["state"]) => jobKnown({ state }, false);
  const card = (values: Settings, state: JobStatus["state"]) => {
    const view = jobCard(values, at(state));
    return [view.phase, view.title, view.hint, view.actions, view.more?.action.action ?? null];
  };
  assert.deepEqual(card(paseos, "active"), [
    "done",
    "Agentbox does this job",
    MESSAGES_TEXTS.job.done.off,
    [],
    "turn-off",
  ]);
  assert.deepEqual(jobCard(paseos, at("active")).pill, { tone: "muted", word: "Off" });
  const done = phaseView(paseos, at("active"));
  assert.deepEqual(
    [done.settingsWritable, done.locked, done.note, done.tiles, done.routes],
    [true, null, null, null, null],
  );
  assert.deepEqual(items(paseos, { status: at("active") }).on, ["todo", "Turn on Messages between projects above."]);
  assert.deepEqual(card(turnedOff, "inactive"), [
    "fresh",
    "Agentbox can do this job",
    "Turn it on to receive messages and schedules set by agents here.",
    ["turn-on"],
    null,
  ]);
  for (const state of ["inactive", "starting"] as const)
    assert.equal(phaseView(paseos, at(state)).key, "starting", state);
  for (const values of [paseos, turnedOff, ON]) {
    for (const state of JOB_STATES) {
      const status = at(state);
      const shown = [
        jobCard(values, status),
        phaseView(values, status),
        checklist(values, reads({ status })),
        runsTile(values, listOf([ROW]), status, new Date(0)),
        messagesTile(values, { ...reads({ status }), threads: read([]) }),
        connectionsModel(connectionInputs({ messages: read(values), jobStatus: status })),
      ];
      for (const text of stringsIn(shown)) assert.doesNotMatch(text, /Switchboard/, `${values.activeIn} ${state}`);
    }
  }
});

test("the buttons of the card of where the job is follow the status RPC: a table over every state and where the job is set, each of them not read", () => {
  const rows: string[] = [];
  for (const activeIn of ["not-here", "agentbox", null] as const) {
    for (const state of JOB_STATES) {
      const view = jobCard({ ...ON, activeIn }, jobKnown({ state }, false));
      const shown = [...view.actions, ...(view.more === null ? [] : [`more:${view.more.action.action}`])];
      rows.push(`${activeIn} ${state} => ${view.phase}: ${shown.join(",")}`);
    }
  }
  const expected = (activeIn: string, state: string): string => {
    // A document the part could not read: nothing is offered.
    if (state === "unread") return "null: ";
    // Turned off: Turn On.
    if (activeIn === "not-here") return "fresh: turn-on";
    // Here, also where the document does not set it yet (MT6): Turn Off, behind More once done.
    if (state === "active") return "done: more:turn-off";
    return state === "keys-refused" ? "keys-refused: turn-off" : "starting: turn-off";
  };
  for (const row of rows) {
    const [given, got] = row.split(" => ") as [string, string];
    const [activeIn, state] = given.split(" ") as [string, string];
    assert.equal(got, expected(activeIn, state), given);
  }
  assert.equal(rows.length, 3 * JOB_STATES.length);
});

// MT6: the document as Paseo creates it does not set where the job is; the job is this plugin's then, and writes leave
// it unset.
const FRESH: Settings = settingsSchema.parse({});
const ALONE = read(statusOf({ state: "active" }));

test("MT6: on a new host every surface lets the job be changed, also while the part's status is read or can't be read; turned off, nothing but Turn On", () => {
  assert.equal(FRESH.activeIn, null, "Paseo's document does not set where the job is");
  // Messages, Scheduled runs, Threads and the Overview's tiles: the one table.
  const here = phaseView(FRESH, ALONE);
  assert.deepEqual(
    [here.key, here.settingsWritable, here.locked, here.note, here.tiles],
    ["done", true, null, null, null],
  );
  assert.equal(jobCard(FRESH, ALONE).more?.action?.action, "turn-off");
  // The document alone says where the job is, so its controls do not wait for the status.
  for (const status of [{ state: "reading" }, { state: "failed" }] as const)
    assert.equal(phaseView(FRESH, status).settingsWritable, true);
  const off: Settings = { ...FRESH, activeIn: "not-here" };
  const there = phaseView(off, read(statusOf({ state: "inactive" })));
  assert.deepEqual([there.key, there.settingsWritable, there.locked], ["fresh", false, PHASE_TEXTS.lockedOff]);
  assert.deepEqual(jobCard(off, read(statusOf({ state: "inactive" }))).actions, ["turn-on"]);
  // Connections: the routes can be changed, not where the job is turned off.
  assert.equal(
    connectionsModel(connectionInputs({ messages: read(FRESH), jobStatus: ALONE })).job?.settingsWritable,
    true,
  );
  assert.equal(
    connectionsModel(connectionInputs({ messages: read(FRESH), jobStatus: { state: "reading" } })).job
      ?.settingsWritable,
    true,
  );
  assert.equal(
    connectionsModel(connectionInputs({ messages: read(off), jobStatus: ALONE })).job?.settingsWritable,
    false,
  );
});

test("C-4: a status that says the part could not read the document is failed, not off: nothing offered on the card, and it is read again", () => {
  // A new host where one settings read of the part failed.
  // The one place the part's answer becomes a `Known` says it is not readable, as an answer that failed.
  const unread = jobKnown({ state: "unread" }, false);
  assert.deepEqual(unread, { state: "failed" });
  const view = phaseView(FRESH, unread);
  assert.deepEqual([view.key, view.note, view.tokenWritable], ["failed", PHASE_TEXTS.unread, false]);
  assert.deepEqual(jobCard(FRESH, unread).actions, []);
  assert.equal(statusPollMs(read(FRESH), unread, 2000), 2000);
  // A-N7: the same with the job set here: not starting, but failed, and read again.
  const here = { ...FRESH, activeIn: "agentbox" as const };
  assert.equal(phaseView(here, unread).key, "failed");
  assert.equal(statusPollMs(read(here), unread, 2000), 2000);
  // Once the part reads it again, the job is here and done: no more reads; nor while the document or the status is read.
  assert.equal(statusPollMs(read(FRESH), jobKnown({ state: "active" }, false), 2000), false);
  assert.equal(statusPollMs({ state: "reading" }, unread, 2000), false);
  assert.equal(statusPollMs(read(here), jobKnown(undefined, false), 2000), false);
  // An answer that failed with nothing before it is not readable either; one read before it stays.
  assert.deepEqual(jobKnown(undefined, true), { state: "failed" });
  assert.deepEqual(jobKnown({ state: "starting" }, true), read({ state: "starting" }));
});

test("L5: while where the job is can't be read or is still read, the checklist claims no way on for the listener and the routes", () => {
  const off = { ...ON, activeIn: "not-here" as const };
  assert.deepEqual(
    [items(off, { status: { state: "failed" } }).listener, items(off, { status: { state: "failed" } }).routes],
    [
      ["unknown", PHASE_TEXTS.unread],
      ["unknown", PHASE_TEXTS.unread],
    ],
  );
  assert.deepEqual(
    [items(off, { status: { state: "reading" } }).listener, items(off, { status: { state: "reading" } }).routes],
    [
      ["checking", null],
      ["checking", null],
    ],
  );
  // With the job here, also where the document does not set it yet, the listener's own read says what is received.
  assert.deepEqual(items(ON, { status: { state: "failed" } }).listener, ["done", null]);
  assert.deepEqual(items({ ...ON, activeIn: null }, { status: { state: "failed" } }).listener, ["done", null]);
});

test("MT6: on a new host a change is written as asked and where the job is stays unset, so the job stays here; turned off it is refused and nothing is written", async () => {
  const saves: Settings[] = [];
  const handle: Updatable<Settings> = {
    status: "ready",
    values: FRESH,
    revision: "r1",
    save: async (values) => (saves.push(values), true),
    reload: async () => undefined,
  };
  const write = (from: Updatable<Settings>, status: Known<JobRead>) =>
    updateChanged<Settings>(
      (change) => updateDocument(() => from, change),
      phaseWorded((doc) => setMessagesOn(doc, true), status),
      "not saved",
    );
  const off = { ...handle, values: { ...FRESH, activeIn: "not-here" as const } };
  assert.equal(await write(off, read(statusOf({ state: "inactive" }))), PHASE_TEXTS.lockedOff);
  assert.deepEqual(saves, []);
  assert.equal(await write(handle, { state: "reading" }), null);
  assert.deepEqual(saves, [{ ...FRESH, stage2Enabled: true }]);
  // The listener's typed fields too: saved over the document as it is, where the job is left unset.
  const draft = withEdit(NONE, FRESH, "rateLimitPerHour", "12");
  const saved = saveDraft(FRESH, draft, LISTENER_FIELDS);
  assert.deepEqual(
    [saved.saved, saved.problem, saved.next],
    [["rateLimitPerHour"], null, { ...FRESH, rateLimitPerHour: 12 }],
  );
  assert.equal(saveDraft(off.values, draft, LISTENER_FIELDS).problem, NOT_HERE);
});

test("the job card while the status is read or can't be read: no button, one sentence", () => {
  const reading = jobCard(ON, { state: "reading" });
  assert.deepEqual(
    [reading.phase, reading.title, reading.actions, reading.more],
    [null, MESSAGES_TEXTS.job.reading, [], null],
  );
  const failed = jobCard(ON, { state: "failed" });
  assert.deepEqual([failed.phase, failed.title, failed.actions], [null, MESSAGES_TEXTS.job.unread, []]);
});

test("the card's words in each phase: Title Case buttons and the starting spinner", () => {
  const fresh = jobCard({ ...ON, activeIn: "not-here" }, read(statusOf({ state: "inactive" })));
  assert.deepEqual(
    [fresh.title, fresh.hint, fresh.actions],
    ["Agentbox can do this job", "Turn it on to receive messages and schedules set by agents here.", ["turn-on"]],
  );
  assert.deepEqual(Object.values(MESSAGES_TEXTS.job.actions), ["Turn On", "Turn Off"]);
  const starting = jobCard(ON, read(statusOf({ state: "starting" })));
  assert.deepEqual(
    [starting.title, starting.busy, starting.actions],
    ["Agentbox is starting this job", true, ["turn-off"]],
  );
  // Another program holds the port: the hint says what to do then.
  assert.match(starting.hint, /another program uses the port: choose another under Advanced/);
  const refused = jobCard(ON, read(statusOf({ state: "keys-refused" })));
  assert.deepEqual(
    [refused.phase, refused.hint, refused.actions],
    ["keys-refused", MESSAGES_TEXTS.job.keysRefused.hint, ["turn-off"]],
  );
  const done = jobCard(ON, read(STATUS));
  assert.deepEqual(
    [done.busy, done.title, done.hint, done.more?.action.action],
    [false, "Agentbox does this job", MESSAGES_TEXTS.job.done.on, "turn-off"],
  );
  // No sentence offers a way back to Switchboard.
  assert.doesNotMatch(JSON.stringify([MESSAGES_TEXTS.job, PHASE_TEXTS]), /switch back|way back|again\. Turn it on/i);
});

test("while messages are off, the job pill is the muted Off; while on and nothing is left to do, Working", () => {
  assert.deepEqual(jobCard(ON, read(STATUS)).pill, { tone: "success", word: "Working" });
  assert.deepEqual(jobCard({ ...ON, stage2Enabled: false }, read(STATUS)).pill, { tone: "muted", word: "Off" });
  assert.equal(jobCard({ ...ON, activeIn: "not-here" }, read(statusOf({ state: "inactive" }))).pill, null);
});

test("with Messages between projects off, the job card says Off as its pill does and never Turned on; on, it says on as the switch does", () => {
  const off = jobCard({ ...ON, stage2Enabled: false }, read(STATUS));
  assert.deepEqual([off.pill?.word, off.hint], ["Off", MESSAGES_TEXTS.job.done.off]);
  assert.doesNotMatch(off.hint, /turned on/i);
  const on = jobCard(ON, read(STATUS));
  assert.deepEqual([on.pill?.word, on.hint], ["Working", MESSAGES_TEXTS.job.done.on]);
});

test("one state of Messages between projects on the tab: the job card's pill and sentence and the switch with its hint say the same, for every document's switch and place of the job and every job status", () => {
  for (const stage2Enabled of [false, true])
    for (const activeIn of ["not-here", "agentbox", null] as const)
      for (const status of [
        { state: "reading" } as const,
        { state: "failed" } as const,
        ...JOB_STATES.map((state) => jobKnown({ state }, false)),
      ]) {
        const values = { ...ON, stage2Enabled, activeIn };
        const card = jobCard(values, status);
        const toggle = messagesSwitchView(values, status);
        const at = `${stage2Enabled} ${activeIn} ${status.state === "read" ? status.value.state : status.state}`;
        assert.equal(toggle.on, stage2Enabled, at);
        const { locked } = phaseView(values, status);
        if (locked !== null) assert.equal(toggle.hint, locked, at);
        if (!toggle.on) assert.doesNotMatch(card.hint, /turned on/i, at);
        if (card.pill === null) continue;
        assert.equal(card.pill.word === "Off", !toggle.on, at);
        assert.equal(card.hint, toggle.on ? MESSAGES_TEXTS.job.done.on : MESSAGES_TEXTS.job.done.off, at);
        if (locked === null)
          assert.equal(toggle.hint, toggle.on ? MESSAGES_TEXTS.switch.on : MESSAGES_TEXTS.switch.off, at);
      }
});

/** Reads of the tab with one thing left to do, broken, still read or not readable, each beside ON or a document of its own. */
const LACKING: [label: string, values: Settings, patch: Partial<MessagesReads>][] = [
  ["nothing lacking", ON, {}],
  [
    "a new host, switched on",
    { ...settingsSchema.parse({}), stage2Enabled: true },
    { listener: read(OFF_LISTENER), token: read({ set: false, usable: true }), notes: read([]) },
  ],
  ["no address and port", { ...ON, listenAddress: null, listenPort: null }, { listener: read(OFF_LISTENER) }],
  ["the listener being read", ON, { listener: { state: "reading" } }],
  ["the listener not readable", ON, { listener: { state: "failed" } }],
  ["the port taken", ON, { listener: read({ ...OFF_LISTENER, reason: "bind-failed", code: "EADDRINUSE" }) }],
  ["no token", ON, { token: read({ set: false, usable: true }) }],
  ["the token being read", ON, { token: { state: "reading" } }],
  ["the token not readable", ON, { token: { state: "failed" } }],
  ["the token's folder not usable", ON, { token: read({ set: false, usable: false }) }],
  ["no route", { ...ON, pairs: [] }, { notes: read([]) }],
  ["a route that does not work", ON, { notes: read([{ rule: RULE, notes: [{ kind: "to-unlisted", text: "x" }] }]) }],
  ["the notes being read", ON, { notes: { state: "reading" } }],
  ["the notes not readable", ON, { notes: { state: "failed" } }],
  ["no messages service", { ...ON, messagesService: null }, {}],
  ["the messages service gone", ON, { services: read(["github"]) }],
  [
    "the messages service gone, and a route that does not work",
    ON,
    { services: read(["github"]), notes: read([{ rule: RULE, notes: [{ kind: "to-unlisted", text: "x" }] }]) },
  ],
  ["the services being read", ON, { services: { state: "reading" } }],
  ["the services not readable", ON, { services: { state: "failed" } }],
  ["the Agent Vault document not readable", ON, { vault: { state: "failed" } }],
];

test("MS1: the job card says Working only once the checklist under it is done: for everything that can lack, its pill is the Overview's, and a step left is counted", () => {
  for (const [label, values, patch] of LACKING) {
    const all = reads(patch);
    const card = jobCard(values, all.status, patch);
    const tile = messagesTile(values, { ...all, threads: read([]) });
    assert.deepEqual(card.pill, { tone: tile.tone, word: tile.pill }, label);
    const done = checklist(values, all).every((item) => item.state === "done");
    assert.equal(card.pill?.word === "Working", done, label);
    // The steps it counts are the ones that say To do under it, no more and no fewer; the Overview counts the same.
    const left = /(\d+) steps? left/.exec(card.hint);
    const toDo = checklist(values, all).filter((item) => item.state === "todo").length;
    if (left !== null) assert.equal(Number(left[1]), toDo, `${label}: ${card.hint}`);
    const more = /, then (\d+) more\./.exec(tile.line);
    if (more !== null) assert.equal(1 + Number(more[1]), toDo, `${label}: ${tile.line}`);
    // The card's sentence says messages are on, and more exactly while its pill is not Working.
    assert.ok(card.hint.startsWith(MESSAGES_TEXTS.job.done.on), `${label}: ${card.hint}`);
    assert.equal(card.hint === MESSAGES_TEXTS.job.done.on, done, `${label}: ${card.hint}`);
  }
  const hint = (label: string) => {
    const [, values, patch] = LACKING.find(([l]) => l === label)!;
    return jobCard(values, read(STATUS), patch).hint.slice(MESSAGES_TEXTS.job.done.on.length + 1);
  };
  // As the audit met it: switched on on a new host, five steps to do, and the pill said Working.
  assert.equal(hint("a new host, switched on"), "5 steps left, see below.");
  assert.equal(hint("no token"), "1 step left, see below.");
  // While messages are not received, no route can work: that is the listener's step, so the routes only wait for it.
  assert.equal(hint("no address and port"), "2 steps left, see below.");
  const [, apart, listener] = LACKING.find(([l]) => l === "no address and port")!;
  assert.deepEqual(items(apart, listener).routes, ["waiting", "Checked once messages are received."]);
  assert.equal(hint("the port taken"), "They aren't received, see below.");
  assert.equal(hint("the notes being read"), "Checking the steps below…");
  assert.equal(hint("the notes not readable"), "Not everything below could be checked.");
  assert.equal(hint("a route that does not work"), "0 of 1 routes work.");
});

test("the phase note in other tabs: Open in Messages wherever the job is not done", () => {
  const note = (activeIn: Settings["activeIn"], patch: Partial<JobRead>) =>
    phaseView({ ...ON, activeIn }, read(statusOf(patch))).note;
  assert.deepEqual(note("not-here", { state: "inactive" }), "This job is off. Turn it on in the Messages tab.");
  assert.deepEqual(
    note("agentbox", { state: "starting" }),
    "Agentbox is starting this job. The Messages tab says what it waits for.",
  );
  assert.deepEqual(
    note("agentbox", { state: "keys-refused" }),
    "Agentbox can't use its keys. Turn it off in the Messages tab.",
  );
  assert.equal(note("agentbox", { state: "active" }), null);
  // Before the status is read, or while it can't be, the note claims nothing of where the job is, and leads to the Messages tab.
  for (const activeIn of ["not-here", "agentbox"] as const) {
    assert.deepEqual(phaseView({ ...ON, activeIn }, { state: "reading" }).note, "Reading where this job is…");
    assert.deepEqual(
      phaseView({ ...ON, activeIn }, { state: "failed" }).note,
      "Where this job is can't be read right now; the plugin log says why.",
    );
  }
});

// ---- routes and the checklist ----------------------------------------------------------------------------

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
  const turnedOff = items({ ...ON, activeIn: "not-here" }, { status: read(statusOf({ state: "inactive" })) });
  assert.deepEqual(turnedOff.listener, ["waiting", "Starts once this job is turned on above."]);
  assert.deepEqual(turnedOff.routes, ["waiting", "Checked once Agentbox does this job."]);
  const starting = items(ON, { status: read(statusOf({ state: "starting" })) });
  assert.deepEqual(starting.listener, ["waiting", "Starts once the listen port is free; see Advanced."]);
});

test("one state per route in both tabs: the Messages checklist and tile count a route as working exactly when Connections shows it Working, a project without the messages service included", () => {
  const lacking = vaultSchema.parse({
    defaultServices: [],
    assignments: { prj_web: ["github"], prj_docs: ["messages"] },
  });
  const routes = checklist(ON, reads({ vault: read(lacking) })).find((item) => item.step === "routes")!;
  assert.deepEqual([routes.state, routes.hint, routes.jump], ["todo", "0 of 1 routes work.", "connections"]);
  assert.deepEqual(
    [messagesTile(ON, { ...reads({ vault: read(lacking) }), threads: read([]) }).pill],
    ["Needs a look"],
  );
  // The Agent Vault document still read or not readable: the routes are checked or unknown, never done, and the tile
  // never says Working. Without a messages service chosen the document is not needed for the routes.
  assert.deepEqual(items(ON, { vault: { state: "reading" } }).routes, ["checking", null]);
  // Not readable: the routes item names the Agent Vault settings and leads to that tab, which says what is wrong; the
  // routes not checkable for a read of the Messages tab keep its own words, without a jump.
  const vaultFailed = checklist(ON, reads({ vault: { state: "failed" } })).find((item) => item.step === "routes")!;
  assert.deepEqual(
    [vaultFailed.state, vaultFailed.hint, vaultFailed.jump],
    ["unknown", "The Agent Vault settings can't be read, so the routes can't be checked.", "vault"],
  );
  // The routes not checkable for a read of the Messages tab name that read, without a jump: this tab says the rest.
  const listenerFailed = checklist(ON, reads({ listener: { state: "failed" } })).find(
    (item) => item.step === "routes",
  )!;
  assert.deepEqual(
    [listenerFailed.state, listenerFailed.hint, listenerFailed.jump],
    ["unknown", "Whether messages are received can't be read right now, so the routes can't be checked.", null],
  );
  const notesFailed = checklist(ON, reads({ notes: { state: "failed" } })).find((item) => item.step === "routes")!;
  assert.deepEqual(
    [notesFailed.state, notesFailed.hint, notesFailed.jump],
    ["unknown", "Paseo's projects and providers can't be read right now, so the routes can't be checked.", null],
  );
  const bothFailed = checklist(ON, reads({ listener: { state: "failed" }, vault: { state: "failed" } })).find(
    (item) => item.step === "routes",
  )!;
  assert.deepEqual([bothFailed.state, bothFailed.hint, bothFailed.jump], ["unknown", listenerFailed.hint, null]);
  // Connections and the checklist go by one answer to which read keeps the routes from being checked (`uncheckedBy`).
  const stateWith = (patch: Partial<MessagesReads>) => routeStates(ON, reads(patch))[0]!;
  assert.equal(uncheckedBy([stateWith({})]), null);
  assert.equal(uncheckedBy([stateWith({ vault: { state: "reading" } })]), null);
  assert.equal(uncheckedBy([stateWith({}), stateWith({ vault: { state: "failed" } })]), "services");
  assert.equal(uncheckedBy([stateWith({ notes: { state: "failed" }, vault: { state: "failed" } })]), "notes");
  assert.deepEqual(
    [messagesTile(ON, { ...reads({ vault: { state: "reading" } }), threads: read([]) }).pill],
    ["Checking"],
  );
  assert.deepEqual(
    [messagesTile(ON, { ...reads({ vault: { state: "failed" } }), threads: read([]) }).pill],
    ["Problem"],
  );
  assert.deepEqual(items({ ...ON, messagesService: null }, { vault: { state: "failed" } }).routes, [
    "done",
    "1 route works.",
  ]);
  // For any Agent Vault document as each tab has it, messages service, listener and notes: the checklist's word for
  // the one route is the one Connections gives it.
  const PROJECTS = [
    { id: "prj_web", rootPath: "/srv/web", title: "web" },
    { id: "prj_docs", rootPath: "/srv/docs", title: "docs" },
  ];
  const entries = fc.subarray(["github", "messages", "bundle:tools"]);
  const vaults = fc.oneof(
    fc
      .record({ prj_web: entries, prj_docs: entries })
      .map((assignments) => read(vaultSchema.parse({ defaultServices: [], assignments }))),
    fc.constantFrom<MessagesReads["vault"]>({ state: "reading" }, { state: "failed" }),
  );
  const checked = { Working: "done", "Not working": "todo", Checking: "checking", Unknown: "unknown" } as const;
  fc.assert(
    fc.property(
      vaults,
      fc.constantFrom(null, "messages", "github"),
      fc.constantFrom<MessagesReads["listener"]>(
        read(LISTENING),
        { state: "reading" },
        { state: "failed" },
        read({ state: "off", text: "Off" }),
      ),
      fc.constantFrom<string[]>([], ["Paseo no longer lists the receiving project."]),
      (vault, messagesService, listener, notes) => {
        const values: Settings = { ...ON, messagesService };
        const ruleNotes = read([{ rule: RULE, notes: notes.map((text) => ({ kind: "to-unlisted" as const, text })) }]);
        const item = checklist(values, reads({ vault, listener, notes: ruleNotes })).find((i) => i.step === "routes")!;
        const shown = connectionsModel(
          connectionInputs({ projects: PROJECTS, vault, messages: read(values), listener, notes: ruleNotes }),
        ).routes!;
        assert.equal(shown.length, 1);
        assert.equal(item.state, checked[shown[0]!.state.word as keyof typeof checked], shown[0]!.state.word);
        // What is still read or can't be read never counts as done (MT2), in either tab.
        if (messagesService !== null && typeof vault === "string") assert.notEqual(item.state, "done", vault);
      },
    ),
    params,
  );
});

test("one state per route in both tabs: the checklist and tile count the routes Connections shows, a doubled rule once and a rule without a project as none", () => {
  const PROJECTS = [
    { id: "prj_web", rootPath: "/srv/web", title: "web" },
    { id: "prj_docs", rootPath: "/srv/docs", title: "docs" },
    { id: "prj_mail", rootPath: "/srv/mail", title: "mail" },
  ];
  const vault = vaultSchema.parse({ defaultServices: ["messages"] });
  const MAIL: PairRule = { ...RULE, toProject: "prj_mail" };
  const BLANK: PairRule = { ...RULE, fromProject: "" };
  // A working route, a doubled one (two rules, one route that does not work) and a rule without a project (no route).
  for (const pairs of [
    [RULE, MAIL, MAIL],
    [RULE, BLANK],
    [RULE, MAIL, MAIL, BLANK],
  ]) {
    const values: Settings = { ...ON, pairs };
    const notes = read(pairs.map((rule) => ({ rule, notes: [] })));
    const shown = connectionsModel(
      connectionInputs({
        projects: PROJECTS,
        vault: read(vault),
        messages: read(values),
        listener: READS.listener,
        notes,
      }),
    ).routes!;
    const working = shown.filter((route) => route.state.word === "Working").length;
    const hint =
      working === shown.length
        ? working === 1
          ? "1 route works."
          : `${working} routes work.`
        : `${working} of ${shown.length} routes work.`;
    assert.deepEqual(
      items(values, { notes }).routes,
      [working === shown.length ? "done" : "todo", hint],
      JSON.stringify(pairs),
    );
    const line = message(values, { notes }).line;
    assert.ok(
      line.startsWith(working === shown.length ? hint.slice(0, -1) : `${working} of ${shown.length} routes work`),
      line,
    );
  }
});

test("the checklist names what to do, never an address or the token, and says what it could not read", () => {
  const missing = items(
    { ...ON, listenAddress: null, listenPort: null, agentAddress: null },
    { listener: read({ state: "not-listening", reason: "missing", code: null, text: "Not listening" }) },
  );
  assert.deepEqual(missing.listener, ["todo", "Set the listen address and port under Advanced."]);
  assert.deepEqual(missing.address, [
    "todo",
    "Set the listen address and port, or an address for agents, under Advanced.",
  ]);
  const taken = items(ON, {
    listener: read({ state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "Not listening" }),
  });
  assert.deepEqual(taken.listener, [
    "todo",
    "The listen address and port can't be used, for example because the port is taken; see Advanced.",
  ]);
  assert.deepEqual(items(ON, { listener: { state: "reading" } }).listener, ["checking", null]);
  assert.deepEqual(items(ON, { listener: { state: "failed" } }).listener, [
    "unknown",
    "Whether messages are received can't be read right now.",
  ]);
  assert.deepEqual(items(ON, { token: read({ set: false, usable: true }) }).token, [
    "todo",
    "Store it under Advanced, and give Agent Vault the same one.",
  ]);
  assert.deepEqual(items(ON, { token: read({ set: false, usable: false }) }).token, [
    "unknown",
    "The plugin's private folder can't be used; the plugin log says why.",
  ]);
  assert.deepEqual(items(ON, { token: { state: "failed" } }).token, [
    "unknown",
    "Whether a secret is stored can't be read right now.",
  ]);
  assert.deepEqual(items({ ...ON, pairs: [] }, { notes: read([]) }).routes, [
    "todo",
    "Allow one project to message another in Connections.",
  ]);
  const two: Settings = { ...ON, pairs: [RULE, { ...RULE, toProject: "prj_mail" }] };
  const broken = read([
    { rule: RULE, notes: [] },
    {
      rule: two.pairs[1]!,
      notes: [{ kind: "to-unlisted" as const, text: "Paseo no longer lists the receiving project." }],
    },
  ]);
  assert.deepEqual(items(two, { notes: broken }).routes, ["todo", "1 of 2 routes work."]);
  assert.deepEqual(items({ ...ON, messagesService: null }).service, [
    "todo",
    "Choose it under Advanced: the Agent Vault service through which agents send messages.",
  ]);
  assert.deepEqual(items({ ...ON, messagesService: "mail" }).service, [
    "todo",
    "mail isn't among Agent Vault's services anymore; choose another under Advanced.",
  ]);
  assert.deepEqual(items(ON, { services: { state: "failed" } }).service, [
    "unknown",
    "Agent Vault's service list can't be read right now.",
  ]);
  // A route row jumps to Connections, where routes are set; no other row jumps.
  const jumps = checklist(two, reads({ notes: broken }))
    .filter((item) => item.jump !== null)
    .map((item) => [item.step, item.jump]);
  assert.deepEqual(jumps, [["routes", "connections"]]);
  // Nothing of the listener's own line (its address) or a document's addresses reaches the checklist.
  const all = JSON.stringify(
    checklist(
      { ...ON, agentAddress: "http://192.0.2.10:8787" },
      reads({ listener: read({ ...LISTENING, text: "Listening on 192.0.2.10:8787" }) }),
    ),
  );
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
  const colors = {
    surface0: "#ffffff",
    surface1: "#f7f7f7",
    surface2: "#eeeeee",
    border: "#dddddd",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#2f6feb",
    accentForeground: "#ffffff",
    statusSuccess: "#3e704a",
    statusWarning: "#7b5d39",
    statusDanger: "#9d433b",
  };
  // A done item reads in the success colour, one to do in the warning colour, the others muted: the word carries it too.
  assert.equal(pillColors(CHECK_PILLS.done.tone, colors).text, colors.statusSuccess);
  assert.equal(pillColors(CHECK_PILLS.todo.tone, colors).text, colors.statusWarning);
  for (const state of ["waiting", "checking", "unknown"] as const)
    assert.equal(pillColors(CHECK_PILLS[state].tone, colors).text, mutedTextColor(colors));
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
const TIDIED: Settings = {
  ...ON,
  schedules: [
    { scheduleId: "a", push: true },
    { scheduleId: "b", push: true },
  ],
};
const listOf = (schedules: ScheduleListRow[]) => read({ listed: true, runsRead: true, schedules });
const runs = (values: Settings, list = listOf([ROW, { ...ROW, id: "b" }]), status: Known<JobRead> = read(STATUS)) => {
  const tile = runsTile(values, list, status, NOW);
  return { tone: tile.tone, pill: tile.pill, line: tile.line };
};

test("the Overview tiles: Scheduled runs and Messages, titled as their tabs, beside the plugin's other tiles", () => {
  const runsTab = SETTINGS_TABS.find((tab) => tab.id === "runs")!.title;
  const messagesTab = SETTINGS_TABS.find((tab) => tab.id === "messages")!;
  assert.deepEqual([messagesTab.title, messagesTab.icon], ["Messages", "MessagesSquare"]);
  assert.deepEqual(
    [runsTile(TIDIED, listOf([ROW]), read(STATUS), NOW).title, runsTile(TIDIED, listOf([ROW]), read(STATUS), NOW).id],
    [runsTab, "runs"],
  );
  const messages = messagesTile(ON, { ...READS, threads: read([]) });
  assert.deepEqual([messages.title, messages.id], ["Messages", "messages"]);
});

test("Scheduled runs tile: the schedules tidied up and those that need a look or wait for their first run", () => {
  assert.deepEqual(runs(TIDIED), { tone: "success", pill: "Working", line: "Tidies up 2 schedules" });
  assert.deepEqual(runs({ ...TIDIED, schedules: [] }), {
    tone: "muted",
    pill: "Off",
    line: "No schedule is tidied up yet",
  });
  // One schedule that needs a look is named, so the owner knows which; more are counted.
  const five = {
    ...ROW,
    id: "b",
    name: "morning report",
    recent: ["report", "report", "report", "report", "report"] as ScheduleListRow["recent"],
  };
  assert.deepEqual(runs(TIDIED, listOf([ROW, five])), {
    tone: "warning",
    pill: "Needs a look",
    line: 'Tidies up 2 schedules · "morning report" needs a look',
  });
  assert.deepEqual(runs(TIDIED, listOf([{ ...five, id: "a", name: null }, five])), {
    tone: "warning",
    pill: "Needs a look",
    line: "Tidies up 2 schedules · 2 need a look",
  });
  // A schedule set to tidy up that Paseo no longer has needs a look too.
  assert.deepEqual(runs(TIDIED, listOf([ROW])), {
    tone: "warning",
    pill: "Needs a look",
    line: "Tidies up 1 schedule · 1 needs a look",
  });
  assert.deepEqual(runs(TIDIED, { state: "failed" }), {
    tone: "danger",
    pill: "Problem",
    line: "Paseo's schedules can't be read",
  });
  assert.deepEqual(runs(TIDIED, read({ listed: false, runsRead: false, schedules: [] })), {
    tone: "danger",
    pill: "Problem",
    line: "Paseo's schedules can't be read",
  });
  assert.deepEqual(runs(TIDIED, { state: "reading" }), { tone: "muted", pill: "Checking", line: "Checking…" });
});

test("Scheduled runs tile: agent schedules count without being picked; a schedule that never ran waits for its first run", () => {
  const agentRow = { ...ROW, id: "x", name: "daily check", agent: "yes" as const };
  assert.deepEqual(runs(TIDIED, listOf([ROW, { ...ROW, id: "b" }, agentRow])).line, "Tidies up 3 schedules");
  const none = { ...ON, schedules: [] };
  assert.deepEqual(runs(none, listOf([{ ...agentRow, recent: ["error"] }])), {
    tone: "warning",
    pill: "Needs a look",
    line: 'Tidies up 1 schedule · "daily check" needs a look',
  });
  const fresh = { ...ROW, lastRun: null, recent: [] };
  assert.deepEqual(runs(TIDIED, listOf([fresh, { ...ROW, id: "b" }])), {
    tone: "muted",
    pill: "Waits for first run",
    line: 'Tidies up 2 schedules · "check" waits for first run',
  });
  assert.deepEqual(
    runs(TIDIED, listOf([fresh, { ...fresh, id: "b" }])).line,
    "Tidies up 2 schedules · 2 wait for first run",
  );
  // Runs that could not be read show none: that is not waiting.
  assert.deepEqual(
    runs(TIDIED, read({ listed: true, runsRead: false, schedules: [fresh, { ...fresh, id: "b" }] })).pill,
    "Working",
  );
});

test("Scheduled runs tile: while this plugin does not do the job, the phase's sentence and its pill", () => {
  const status = read(statusOf({ state: "inactive" }));
  assert.deepEqual(runs({ ...TIDIED, activeIn: "not-here" }, listOf([ROW]), status), {
    tone: "muted",
    pill: "Off",
    line: "This job is off. Turn it on in the Messages tab.",
  });
  assert.deepEqual(
    runs(TIDIED, listOf([ROW]), read(statusOf({ state: "starting" }))).line,
    "Agentbox is starting this job. The Messages tab says what it waits for.",
  );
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

test("Messages tile: off, a phase of the job, steps left, routes that do not work, or working with the open threads", () => {
  assert.deepEqual(message({ ...ON, stage2Enabled: false }), {
    tone: "muted",
    pill: "Off",
    line: "Optional: lets projects that run apart message each other.",
  });
  // Turned off: off, as an optional part.
  assert.deepEqual(message({ ...ON, activeIn: "not-here" }, { status: read(statusOf({ state: "inactive" })) }), {
    tone: "muted",
    pill: "Off",
    line: "Optional: lets projects that run apart message each other.",
  });
  assert.deepEqual(message(ON, { status: read(statusOf({ state: "keys-refused" })) }), {
    tone: "danger",
    pill: "Problem",
    line: "Agentbox can't use its keys. Turn it off in the Messages tab.",
  });
  // An unfinished setup is not broken and may just be unused: the calm state, with the next step in everyday words.
  assert.deepEqual(
    message(
      { ...ON, agentAddress: null, listenAddress: null, listenPort: null },
      { listener: read({ state: "not-listening", reason: "missing", code: null, text: "" }) },
    ),
    {
      tone: "pending",
      pill: "Not finished",
      line: "Not finished. Next: set where messages are received, then 1 more. No Agent Vault? Turn it off.",
    },
  );
  assert.deepEqual(
    message(ON, { token: read({ set: false, usable: true }) }).line,
    "Not finished. Last step: store the secret Agent Vault sends. No Agent Vault? Turn it off.",
  );
  assert.deepEqual(
    message({ ...ON, pairs: [] }, { notes: read([]) }).line,
    "Not finished. Last step: allow one project to message another. No Agent Vault? Turn it off.",
  );
  // "Last step" only when nothing else is open: an item still being read may be one more.
  assert.deepEqual(
    message(ON, { token: read({ set: false, usable: true }), services: { state: "reading" } }).line,
    "Not finished. Next: store the secret Agent Vault sends. No Agent Vault? Turn it off.",
  );
  assert.deepEqual(message(ON, { notes: { state: "reading" } }), {
    tone: "muted",
    pill: "Checking",
    line: "Checking…",
  });
  assert.deepEqual(message(ON, { notes: { state: "failed" } }), {
    tone: "danger",
    pill: "Problem",
    line: "Could not check everything",
  });
  // A listener that was set up and stopped (its port taken, say) is broken, not an unfinished setup.
  assert.deepEqual(
    message(ON, { listener: read({ state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "" }) }),
    {
      tone: "danger",
      pill: "Problem",
      line: "Set up, but messages aren't received",
    },
  );
  const two: Settings = { ...ON, pairs: [RULE, { ...RULE, toProject: "prj_mail" }] };
  const broken = read([
    { rule: RULE, notes: [] },
    { rule: two.pairs[1]!, notes: [{ kind: "to-unlisted" as const, text: "x" }] },
  ]);
  assert.deepEqual(message(two, { notes: broken }), {
    tone: "warning",
    pill: "Needs a look",
    line: "1 of 2 routes work · 0 open threads",
  });
  assert.deepEqual(message(ON, { threads: read([THREAD, { ...THREAD, agentId: "t2", state: "archived" }]) }), {
    tone: "success",
    pill: "Working",
    line: "1 route works · 1 open thread",
  });
  assert.deepEqual(message(ON, { threads: { state: "failed" } }).line, "1 route works");
  // Schedules set by agents, by the projects that allow them.
  const rules = { enabled: true, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [] };
  assert.deepEqual(
    message({ ...ON, agentSchedules: { p1: rules, p2: rules } }).line,
    "1 route works · 0 open threads · schedules set by agents in 2 projects",
  );
});

// ---- the service token: only whether one is stored -------------------------------------------------------------

test("the token form shows only Stored or Not stored, never a token; Store Token or Replace Token", () => {
  const done = phaseView(ON, read(STATUS));
  assert.deepEqual(tokenView(read({ set: true, usable: true }), done), {
    pill: { tone: "success", word: "Stored" },
    note: null,
    action: "Replace Token",
    writable: true,
  });
  assert.deepEqual(tokenView(read({ set: false, usable: true }), done), {
    pill: { tone: "warning", word: "Not stored" },
    note: null,
    action: "Store Token",
    writable: true,
  });
  assert.deepEqual(tokenView(read({ set: false, usable: false }), done), {
    pill: null,
    note: "The plugin's private folder can't be used; the plugin log says why.",
    action: null,
    writable: true,
  });
  assert.deepEqual(tokenView({ state: "reading" }, done), {
    pill: null,
    note: "Checking…",
    action: null,
    writable: true,
  });
  assert.deepEqual(tokenView({ state: "failed" }, done), {
    pill: null,
    note: "Whether a secret is stored can't be read right now.",
    action: null,
    writable: true,
  });
  assert.deepEqual(MESSAGES_TEXTS.token.stored, "Token stored");
});

// ---- the listener's typed fields (Switchboard's `draft`, the save and lock parts) ---------------------------------

/** Saved settings as the tab reads them: messages on at 192.0.2.10:8787, 6 requests per hour. */
const SAVED: Settings = {
  ...ON,
  listenAddress: "192.0.2.10",
  listenPort: 8787,
  agentAddress: null,
  rateLimitPerHour: 6,
};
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
  for (const [field, min, max] of [
    ["listenPort", 1, 65535],
    ["rateLimitPerHour", 1, 1000],
  ] as const) {
    for (const ok of [String(min), String(max), ` ${max} `]) assert.equal(problemOf(field, ok), null, `${field} ${ok}`);
    for (const bad of [String(min - 1), String(max + 1), "1.5", "abc"])
      assert.notEqual(problemOf(field, bad), null, `${field} ${bad}`);
  }
  assert.equal(problemOf("listenPort", ""), null);
  assert.notEqual(problemOf("rateLimitPerHour", ""), null);
  for (const ok of ["", " ", "http://127.0.0.1:8787", "https://example.com", " https://example.com:8443 "])
    assert.equal(problemOf("agentAddress", ok), null, ok);
  for (const bad of [
    "example.com",
    "ftp://example.com",
    "http://user:pw@example.com",
    "https://example.com/path",
    `https://${"a".repeat(260)}.example.com`,
  ]) {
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
  assert.equal(
    saveDraft(cleared.next, withEdit(NONE, cleared.next, "agentAddress", ""), LISTENER_FIELDS).next.agentAddress,
    null,
  );
});

test("lock: while the job is turned off a save writes nothing and says so in one sentence; Advanced can't be hidden while something is unsaved", () => {
  const draft = withEdit(NONE, SAVED, "listenPort", "9000");
  const inactive = { ...SAVED, activeIn: "not-here" as const };
  const result = saveDraft(inactive, draft, LISTENER_FIELDS);
  assert.equal(result.next, inactive);
  assert.deepEqual([result.saved, result.problem], [[], NOT_HERE]);
  assert.equal(wordedRefusal(result.problem, inactive, read(statusOf({ state: "inactive" }))), PHASE_TEXTS.lockedOff);
  // The setup folds only with nothing unsaved: neither a typed field nor a typed token.
  assert.deepEqual(advancedView({ open: true, changed: [], tokenTyped: false }), {
    open: true,
    canClose: true,
    hint: null,
  });
  assert.deepEqual(advancedView({ open: true, changed: ["listenPort"], tokenTyped: false }), {
    open: true,
    canClose: false,
    hint: "Save or discard your changes before you hide them.",
  });
  assert.deepEqual(advancedView({ open: true, changed: [], tokenTyped: true }).canClose, false);
  assert.deepEqual(advancedView({ open: false, changed: [], tokenTyped: false }), {
    open: false,
    canClose: true,
    hint: null,
  });
});

test("every save is safe on any document: it reads back as written, changes only the listener's fields, and nothing while the job is turned off", () => {
  const text = fc.oneof(
    fc.constantFrom(
      "",
      " ",
      "8787",
      "0",
      "70000",
      "12",
      "http://127.0.0.1:8787",
      "https://example.com",
      "x".repeat(300),
    ),
    fc.string({ maxLength: 40 }),
  );
  fc.assert(
    fc.property(
      fc.constantFrom<Settings["activeIn"]>("not-here", "agentbox"),
      fc.record(
        { listenAddress: text, listenPort: text, agentAddress: text, rateLimitPerHour: text },
        { requiredKeys: [] },
      ),
      (activeIn, typed) => {
        const doc: Settings = { ...SAVED, activeIn };
        const draft = Object.entries(typed).reduce<Draft>(
          (d, [field, value]) => withEdit(d, doc, field as (typeof LISTENER_FIELDS)[number], value),
          NONE,
        );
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

test("the switch, the push language and the messages service: each a change of the document as saved, refused while the job is turned off", () => {
  assert.deepEqual(setMessagesOn(ON, false), { values: { ...ON, stage2Enabled: false }, problem: null });
  assert.equal(setMessagesOn(ON, true).values, ON);
  assert.deepEqual(setPushLanguage(ON, "de"), { values: { ...ON, pushLanguage: "de" }, problem: null });
  assert.deepEqual(setMessagesService(ON, "github"), { values: { ...ON, messagesService: "github" }, problem: null });
  assert.deepEqual(setMessagesService(ON, null), { values: { ...ON, messagesService: null }, problem: null });
  assert.deepEqual(setMessagesService(ON, "Not A Name"), {
    values: ON,
    problem: "This isn't a name of an Agent Vault service",
  });
  const inactive: Settings = { ...ON, activeIn: "not-here" };
  for (const changed of [
    setMessagesOn(inactive, false),
    setPushLanguage(inactive, "de"),
    setMessagesService(inactive, "github"),
  ]) {
    assert.deepEqual(changed, { values: inactive, problem: NOT_HERE });
  }
});

// ---- the job starting or with its keys refused --------------------------------------------------------------------

test("nothing speaks of Switchboard: the start while the port is not free, refused keys, the phase note, the checklist and the locked sentence", () => {
  for (const state of ["starting", "inactive", "keys-refused"] as const) {
    const view = jobCard(ON, read(statusOf({ state })));
    const said = JSON.stringify([
      view.title,
      view.hint,
      view.more,
      view.actions.map((action) => MESSAGES_TEXTS.job.actions[action]),
    ]);
    assert.ok(!said.includes("Switchboard"), `${state}: ${said}`);
    const note = phaseView(ON, read(statusOf({ state }))).note;
    assert.ok(note !== null && !note.includes("Switchboard"), `${state}: ${JSON.stringify(note)}`);
    const listener = items(ON, { status: read(statusOf({ state })) }).listener;
    assert.ok(!String(listener?.[1]).includes("Switchboard"), `${state}: ${String(listener?.[1])}`);
    const tile = message(ON, { status: read(statusOf({ state })) });
    assert.ok(
      !tile.pill.includes("Switchboard") && !tile.line.includes("Switchboard"),
      `${state}: ${JSON.stringify(tile)}`,
    );
  }
  const starting = jobCard(ON, read(statusOf({ state: "starting" })));
  assert.deepEqual([starting.phase, starting.busy, starting.actions], ["starting", true, ["turn-off"]]);
  // The controls this plugin does not let be used: one sentence, naming no Switchboard.
  const off: Settings = { ...ON, activeIn: "not-here" };
  for (const status of [
    read(statusOf({ state: "inactive" })),
    { state: "reading" as const },
    { state: "failed" as const },
  ]) {
    const { locked, note } = phaseView(off, status);
    assert.equal(locked, PHASE_TEXTS.lockedOff, status.state);
    assert.ok(!note!.includes("Switchboard"), status.state);
  }
  assert.equal(phaseView(ON, read(STATUS)).locked, null);
});

// ---- what the tab reads again -------------------------------------------------------------------------------------

test("MT2: a listener listening on another address or port than the saved document asks for is not done: the checklist and the route say Checking, and it is read again", () => {
  const stateOf = (listener: MessagesReads["listener"]) => routeStates(ON, reads({ listener }))[0]!;
  for (const other of [
    { ...LISTENING, port: 8788 },
    { ...LISTENING, address: "192.0.2.10" },
  ]) {
    const answer = read(other);
    assert.deepEqual(items(ON, { listener: answer }).listener, ["checking", null], JSON.stringify(other));
    assert.deepEqual(stateOf(answer), {
      tone: "muted",
      word: "Checking",
      key: "checking",
      reason: null,
      unread: "listener",
    });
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
    const failed = {
      state: "not-listening" as const,
      reason: "bind-failed" as const,
      code,
      text: `Not listening: the address and port can't be used (${code})`,
    };
    assert.equal(listenerPollMs(ON, read(STATUS), failed, 1), 2000, code);
    assert.equal(listenerPollMs(ON, read(STATUS), failed, 2), false, code);
    assert.deepEqual(items(ON, { listener: read(failed) }).listener, [
      "todo",
      "The listen address and port can't be used, for example because the port is taken; see Advanced.",
    ]);
    assert.equal(routeStates(ON, reads({ listener: read(failed) }))[0]!.word, "Not working");
  }
  for (const reason of [
    "address",
    "port",
    "keys-refused",
    "store-refused",
    "settings-unread",
    "settings-invalid",
    "apply-failed",
  ] as const) {
    assert.equal(
      listenerPollMs(ON, read(STATUS), { state: "not-listening", reason, code: null, text: "" }, 2),
      false,
      reason,
    );
  }
});

test("MT2: the checklist, the routes and the reading again judge the listener by one comparison with the saved document", () => {
  const answers = fc.oneof(
    fc.record({
      state: fc.constant("listening" as const),
      address: fc.constantFrom("127.0.0.1", "192.0.2.10"),
      port: fc.constantFrom(8787, 8788),
      text: fc.constant(""),
    }),
    fc.constantFrom<ListenerStatus>(
      { state: "pending", text: "" },
      { state: "off", text: "" },
      { state: "not-here", text: "" },
    ),
    fc.record({
      state: fc.constant("not-listening" as const),
      reason: fc.constantFrom(...NOT_LISTENING_REASONS),
      code: fc.constantFrom(null, "EADDRINUSE", "EACCES"),
      text: fc.constant(""),
    }),
  );
  fc.assert(
    fc.property(
      answers,
      fc.constantFrom("127.0.0.1", "192.0.2.10"),
      fc.constantFrom(8787, 8788),
      (answer, listenAddress, listenPort) => {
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
      },
    ),
    params,
  );
});

test("MT2: on a new host, where the document leaves where the job is to the part (MT6), the listener is read again by the same comparison: listening as saved ends it", () => {
  const unset: Settings = { ...ON, activeIn: null };
  assert.equal(phaseView(unset, ALONE).settingsWritable, true);
  assert.equal(listenerPollMs(unset, ALONE, LISTENING, 1), false);
  assert.deepEqual(items(unset, { status: ALONE }).listener, ["done", null]);
  // Turned off the job is not here: a listener there differs from what the document asks.
  const off: Settings = { ...ON, activeIn: "not-here" };
  const inactive = read(statusOf({ state: "inactive" }));
  assert.equal(listenerPollMs(off, inactive, LISTENING, 2), 2000);
  assert.equal(listenerPollMs(off, inactive, { state: "not-here", text: "" }, 2), false);
});

test("MT2: the listener's answers are counted for the settings as now read, so an answer from before a change back to settings read earlier does not end the reading again", async () => {
  // The hook keeps no settings' answers once nothing reads them, and hands the pace the answers' count.
  const hook = functionIn("client/sb-route-reads.ts", "useListenerStatus");
  const query = nodesIn(hook).find(
    (n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "useQuery",
  )!;
  const fields = new Map(
    (query.arguments[0] as ts.ObjectLiteralExpression).properties
      .filter(ts.isPropertyAssignment)
      .map((p) => [printed(p.name), printed(p.initializer)]),
  );
  assert.equal(fields.get("gcTime"), "0");
  assert.equal(
    fields.get("refetchInterval"),
    'typeof pace === "function" ? (query) => pace(query.state.data, query.state.dataUpdateCount) : pace',
  );
  // What that does in the query library: port 8787 listening as saved, then 8788 whose bind fails for good (two
  // answers, the reading again ends), then back to 8787, whose first answer is still the one from before the apply.
  const client = new QueryClient();
  const answers: ListenerStatus[] = [];
  const failed = { state: "not-listening" as const, reason: "bind-failed" as const, code: "EACCES", text: "" };
  const options = (values: Settings) => ({
    queryKey: ["listener", values.listenPort],
    queryFn: async () => answers.shift()!,
    gcTime: 0,
    refetchInterval: (q: { state: { data: ListenerStatus | undefined; dataUpdateCount: number } }) =>
      listenerPollMs(values, read(STATUS), q.state.data, q.state.dataUpdateCount),
  });
  const interval = (values: Settings) =>
    options(values).refetchInterval(client.getQueryCache().find({ queryKey: options(values).queryKey })!);
  const cached = (values: Settings) => client.getQueryCache().find({ queryKey: options(values).queryKey });
  const answered = (values: Settings, n: number) =>
    until(() => (cached(values)?.state.dataUpdateCount ?? 0) >= n, `answer ${n} for port ${values.listenPort}`);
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

test("the listener's state is read again every 2 s while it differs from what the saved document asks for, since the part applies it a moment later", () => {
  const OFF = { state: "off" as const, text: "Off" };
  assert.equal(listenerPollMs(ON, read(STATUS), LISTENING, 1), false);
  assert.equal(listenerPollMs(ON, read(STATUS), OFF, 1), 2000);
  assert.equal(listenerPollMs(ON, read(STATUS), OFF, 2), 2000);
  // Not known yet (the first apply outran the RPC's time limit): read again, wherever the job is.
  for (const activeIn of ["agentbox", "not-here", null] as const)
    assert.equal(
      listenerPollMs({ ...ON, activeIn }, read(STATUS), { state: "pending", text: "Not known yet" }, 2),
      2000,
      String(activeIn),
    );
  // The port in use, or a bind that failed without a code: the part tries it again until it binds (`bindRetried`).
  for (const code of ["EADDRINUSE", null])
    assert.equal(
      listenerPollMs(ON, read(STATUS), { state: "not-listening", reason: "bind-failed", code, text: "" }, 2),
      2000,
      String(code),
    );
  for (const values of [
    { ...ON, stage2Enabled: false },
    { ...ON, activeIn: "not-here" as const },
    { ...ON, listenPort: null },
  ]) {
    // Not listening as the document asks: one more read that says the same, then none.
    assert.equal(listenerPollMs(values, read(STATUS), OFF, 1), 2000);
    assert.equal(listenerPollMs(values, read(STATUS), OFF, 2), false);
    assert.equal(listenerPollMs(values, read(STATUS), LISTENING, 2), 2000);
  }
  assert.equal(listenerPollMs(ON, read(STATUS), undefined, 0), false);
  // And the tab reads everything again on Check Again: every key below (`checkAgainCheck`).
  const screen = functionIn("client/sb-messages-screen.tsx", "Messages");
  assert.deepEqual(initializers(screen, "again").map(printed), ["useReadAgain(MESSAGES_KEYS)"]);
  const again = jsxIn(screen, "Button").filter((b) => b.attributes.get("label") === "again.label");
  assert.deepEqual(
    again.map((b) => b.attributes.get("onPress")),
    ["again.press"],
  );
});

// ---- one table: per phase, what every surface shows and allows ------------------------------------------------------

/**
 * Every phase and the status still read or not readable, under the document with the job here, turned off or not set,
 * and the document read by the part or not; `here`, whether the job is this plugin's.
 */
function phaseCases(): { label: string; values: Settings; status: Known<JobRead>; here: boolean }[] {
  const cases: { label: string; values: Settings; status: Known<JobRead>; here: boolean }[] = [];
  for (const activeIn of ["not-here", "agentbox", null] as const) {
    const values: Settings = { ...ON, activeIn };
    const here = activeIn !== "not-here";
    for (const state of ["reading", "failed"] as const)
      cases.push({ label: `${activeIn} ${state}`, values, status: { state }, here });
    for (const state of JOB_STATES)
      cases.push({ label: `${activeIn} ${state}`, values, status: jobKnown({ state }, false), here });
  }
  return cases;
}

test("MT1: one table says per phase what every surface shows and allows: no Switchboard, Open in Messages where the Messages tab is the way on, the token writable only once done, no plugin's pill while unread", () => {
  const seen = new Set<string>();
  for (const { label, values, status, here } of phaseCases()) {
    const view = phaseView(values, status);
    seen.add(view.key);
    // Still read, or not readable: the RPC failed, or it answered that the part could not read what decides it.
    const unread = view.key === "reading" || view.key === "failed";
    const tiles = view.tiles === null ? [] : [view.tiles.runs, view.tiles.messages];
    const said = [
      view.note,
      view.locked,
      view.tokenLocked,
      ...tiles.flatMap((tile) => [tile.line, tile.pill]),
      view.routes === null ? null : ROUTE_LOOKS[view.routes.key].word,
      view.routes?.reason,
      view.connections?.text,
      view.connections?.hint,
    ].filter((text) => text !== undefined && text !== null);
    for (const text of said) assert.ok(!text.includes("Switchboard"), `${label}: ${text}`);
    // Other tabs: the phase's sentence, and Open in Messages where the Messages tab is the way on; nothing once done.
    if (view.key === "done") assert.deepEqual([view.note, view.tiles], [null, null], label);
    else assert.notEqual(view.note, null, label);
    // The token only where the server takes it; the document's controls as the document allows; each lock says why once.
    assert.equal(view.tokenWritable, view.key === "done", label);
    assert.equal(view.settingsWritable, here, label);
    assert.equal(view.locked === null, view.settingsWritable, label);
    // Connections' pill and sentence exactly while the document's writes are not taken (`away` of every row reached so).
    assert.deepEqual(
      [view.routes === null, view.connections === null],
      [view.settingsWritable, view.settingsWritable],
      label,
    );
    assert.equal(view.tokenLocked !== null, view.settingsWritable && !view.tokenWritable, label);
    // While unread nothing claims where the job is: one sentence that says only that, and the word for a state not read.
    if (unread) {
      const sentence = view.key === "reading" ? PHASE_TEXTS.reading : PHASE_TEXTS.unread;
      assert.deepEqual([view.note, ...tiles.map((tile) => tile.line)], [sentence, sentence, sentence], label);
      assert.deepEqual(
        tiles.map((tile) => tile.pill),
        view.key === "reading" ? ["Checking", "Checking"] : ["Unknown", "Unknown"],
        label,
      );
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
  // Every phase and the status still read or unread.
  assert.deepEqual([...seen].sort(), ["done", "failed", "fresh", "keys-refused", "reading", "starting"]);
});

// ---- no surface speaks of Switchboard ------------------------------------------------------------------------------

/** Every refusal a write of the messages document can give on `values`, as the app says it. */

function refusalsOn(values: Settings, status: Known<JobRead>): string[] {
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
  return writes
    .map((write) => phaseWorded(write, status)(values).problem)
    .filter((text): text is string => text !== null);
}

test("MT1: no surface speaks of Switchboard: Connections (list, map, pills, sheet), the job card, the listener's line and every refused write, in every phase", () => {
  /** What names Switchboard, by phase, surface and text, with one case where it shows. */
  const problems = new Map<string, string>();
  const listenerLines = [
    ...NOT_LISTENING_REASONS.map((reason) => listenerStatusText({ state: "not-listening", reason, code: null })),
    ...(["pending", "not-here", "off"] as const).map((state) => listenerStatusText({ state })),
  ];
  for (const { label, values, status } of phaseCases()) {
    const view = phaseView(values, status);
    const messages = { ...valueOf(CONNECTION_ROUTES.messages), activeIn: values.activeIn };
    const given = connectionInputs({ ...CONNECTION_ROUTES, messages: read(messages), jobStatus: status });
    const model = connectionsModel(given);
    const opened = new Set(model.projects.map((p) => p.id));
    const sheet = sheetView({
      projectId: "p-shop",
      projects: given.projects,
      messages,
      vault: { state: "reading" },
      routes: model.routes ?? [],
      jobStatus: status,
      lists: { state: "reading" },
      listsLatest: { state: "reading" },
      schedules: { state: "reading" },
      settled: { lists: { state: "reading" }, schedules: { state: "reading" } },
      instructions: { state: "reading" },
      catalog: { state: "reading" },
    });
    const surfaces: [string, unknown][] = [
      [
        "list",
        (["projects", "accounts", "services", "routes"] as const).map((pivot) =>
          connectionsView(model, { ...START, pivot, opened }),
        ),
      ],
      ["map", mapView(model, null)],
      ["pills", model.routes],
      ["sheet", sheet],
      ["jobStatus", jobCard(values, status)],
      ["listener", listenerLines],
      ["refusals", refusalsOn(values, status)],
    ];
    for (const [surface, shown] of surfaces) {
      for (const text of new Set(stringsIn(shown)))
        if (text.includes("Switchboard") && !problems.has(`${view.key} ${surface}: ${text}`))
          problems.set(`${view.key} ${surface}: ${text}`, label);
    }
  }
  assert.deepEqual(
    [...problems].map(([found, label]) => `${found} (${label})`),
    [],
  );
});

test("refused keys: the card says a restart does not help and the keys must be made anew, naming no Switchboard (docs/reference.md)", () => {
  const { hint } = MESSAGES_TEXTS.job.keysRefused;
  assert.doesNotMatch(hint, /then on again/);
  assert.match(hint, /made anew/);
  assert.doesNotMatch(hint, /Switchboard/);
});

test("the token form is writable only where the server takes the token, once Agentbox does the job; elsewhere locked with the phase's one sentence", () => {
  const token = (status: Known<JobRead>) => tokenView(read({ set: true, usable: true }), phaseView(ON, status));
  assert.deepEqual([token(read(STATUS)).writable, token(read(STATUS)).note], [true, null]);
  for (const status of [
    read(statusOf({ state: "starting" })),
    read(statusOf({ state: "inactive" })),
    read(statusOf({ state: "keys-refused" })),
    { state: "reading" as const },
  ]) {
    const view = token(status);
    assert.equal(view.writable, false, JSON.stringify(status));
    assert.ok(view.note !== null && !view.note.includes("Switchboard"), JSON.stringify(view));
  }
});

// ---- the source check: one home decides where the job is --------------------------------------------------------

/** Which field of where the job is `declaration` is: the job status's `state`, or the document's `activeIn`. */
function jobField(declaration: ts.Declaration): string | null {
  if (!ts.isPropertyAssignment(declaration) || !ts.isIdentifier(declaration.name)) return null;
  const name = declaration.name.text;
  const file = declaration.getSourceFile().fileName;
  if (name === "activeIn") return file.endsWith("/shared/switchboard/settings.ts") ? name : null;
  if (name !== "state" || !file.endsWith("/shared/switchboard/rpc.ts")) return null;
  for (let at: ts.Node | undefined = declaration; at !== undefined; at = at.parent) {
    if (ts.isVariableDeclaration(at)) return ts.isIdentifier(at.name) && at.name.text === "jobStatusRpc" ? name : null;
  }
  return null;
}

/** Every read in `file` of a field that says where the job is, followed by its symbol (under any name, destructured or indexed), as `file:function: field`. */
function jobReads(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const found: string[] = [];
  for (const node of nodesIn(file)) {
    let symbol: ts.Symbol | undefined;
    if (ts.isPropertyAccessExpression(node)) symbol = checker.getSymbolAtLocation(node.name);
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      symbol = checker.getSymbolAtLocation(node.argumentExpression);
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = node.propertyName ?? node.name;
      if (ts.isIdentifier(name))
        symbol = checker.getNonNullableType(checker.getTypeAtLocation(node.parent)).getProperty(name.text);
    }
    const field = symbol?.declarations?.map(jobField).find((f) => f !== null);
    if (field !== undefined && field !== null)
      found.push(`${file.fileName.slice(CLIENT.length + 1)}:${holderOf(node)}: ${field}`);
  }
  return [...new Set(found)];
}

// ---- the source check: a sentence about Switchboard only in its tables ------------------------------------------------

/** The files whose texts could name Switchboard to the owner: the app, the shared messages code and the part's texts. */
const SWITCHBOARD_TEXT_FILES = () => [
  ...sourcesIn(["client", "shared/switchboard"]),
  ...sourcesIn(["server/switchboard"]).filter(([path]) => path === "server/switchboard/texts.ts"),
];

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
      const literal =
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateLiteralToken(node) ||
        ts.isJsxText(node);
      if (!literal || !node.text.includes("Switchboard")) continue;
      let top: ts.Node = node;
      let entry: string | null = null;
      for (let at: ts.Node = node; !ts.isSourceFile(at); at = at.parent) {
        if (ts.isPropertyAssignment(at) && (ts.isIdentifier(at.name) || ts.isStringLiteral(at.name)))
          entry = at.name.text;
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
  // What agents read: the part speaks to them under Switchboard's name (its headers and badge), as the original did.
  "server/switchboard/texts.ts:NO_PROJECT_NAME",
  "server/switchboard/texts.ts:instructionsText",
  "server/switchboard/texts.ts:messageText",
  "server/switchboard/texts.ts:replyText",
  "server/switchboard/texts.ts:schedulesLine",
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
  plant(
    "client/connections-list.ts",
    "export function noticesOf(",
    "const PLANTED = `${1} Switchboard`;\nvoid PLANTED;\nexport function noticesOf(",
  );
  plant(
    "shared/switchboard/settings.ts",
    "  full: `At most ${MAX_LIST} schedules",
    '  inactive: "Switchboard still does this job",\n  full: `At most ${MAX_LIST} schedules',
  );
  plant("server/switchboard/texts.ts", "so the service token can't be stored", "so Switchboard sets the service token");
  plant(
    "client/connections-texts.ts",
    "export const sentence =",
    "// Switchboard, in a comment only.\nexport const sentence =",
  );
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
 * The files of the Connections tab, which read no field of the job's status and go by `phaseView` alone: its own
 * (`connections-*`), the one wording of a route's state and the one home of the routes' reads.
 */
const isConnectionsFile = (name: string) =>
  /^connections-[\w-]+\.tsx?$/.test(name) ||
  name === "sb-routes.ts" ||
  name === "sb-route-reads.ts" ||
  name === "route-pill.tsx";

/**
 * Every use in `file` of the function of client/sb-phase.ts declared as `home` (`sb-phase.ts:jobHere`,
 * `sb-phase.ts:phaseView`), as `file:function`: a name that stands for it, followed by its symbol (imported under any
 * name, through the module's namespace, indexed or destructured), wherever it stands: called, handed on as a callback
 * or kept in a variable. Its own declaration and the import and export lines, which use nothing, do not count.
 */
function phaseUses(
  program: ts.Program,
  file: ts.SourceFile,
  home: "sb-phase.ts:jobHere" | "sb-phase.ts:phaseView",
): string[] {
  const checker = program.getTypeChecker();
  return nodesIn(file).flatMap((node) => {
    let symbol: ts.Symbol | undefined;
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (
        ts.isImportSpecifier(parent) ||
        ts.isExportSpecifier(parent) ||
        ts.isImportClause(parent) ||
        ts.isNamespaceImport(parent)
      )
        return [];
      if (
        (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isFunctionDeclaration(parent)) &&
        parent.name === node
      )
        return [];
      if (ts.isBindingElement(parent) && parent.propertyName === node && ts.isObjectBindingPattern(parent.parent)) {
        symbol = checker.getNonNullableType(checker.getTypeAtLocation(parent.parent)).getProperty(node.text);
      } else symbol = checker.getSymbolAtLocation(node);
    } else if (
      ts.isStringLiteralLike(node) &&
      ts.isElementAccessExpression(node.parent) &&
      node.parent.argumentExpression === node
    ) {
      symbol = checker.getSymbolAtLocation(node);
    }
    const declaration = resolved(checker, symbol)?.declarations?.[0];
    return declaration !== undefined && declaredAt(declaration) === home
      ? [`${file.fileName.slice(CLIENT.length + 1)}:${holderOf(node)}`]
      : [];
  });
}

/**
 * Where the job is, decided in client/sb-phase.ts only (`phaseView`, with `jobHere` inside it, which the module does not
 * export, so no surface hangs a sentence of its own on its `false`), on the client as it is or with `files` read
 * instead (the mutations). The problems found; none when it holds.
 */
function jobHomeProblems(files: ReadonlyMap<string, string> = new Map()): string[] {
  const program = clientProgram(files);
  const client = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  const name = (f: ts.SourceFile) => f.fileName.slice(CLIENT.length + 1);
  const problems: string[] = [];
  // No Connections file reads where the job is itself, and none is allowed to.
  for (const file of client.filter((f) => isConnectionsFile(name(f))))
    problems.push(...jobReads(program, file).map((r) => `reads itself: ${r}`));
  // jobHere is not exported, and used in its own home only.
  const phase = client.find((f) => name(f) === "sb-phase.ts")!;
  const checker = program.getTypeChecker();
  const module = checker.getSymbolAtLocation(phase);
  if (module !== undefined && checker.getExportsOfModule(module).some((e) => e.name === "jobHere"))
    problems.push("exported: jobHere");
  for (const file of client.filter((f) => name(f) !== "sb-phase.ts"))
    problems.push(...phaseUses(program, file, "sb-phase.ts:jobHere").map((c) => `uses jobHere: ${c}`));
  // In its home nothing but phaseOf and jobHere reads the document's activeIn.
  problems.push(
    ...jobReads(program, phase)
      .filter(
        (r) =>
          r.endsWith(": activeIn") && !["sb-phase.ts:phaseOf: activeIn", "sb-phase.ts:jobHere: activeIn"].includes(r),
      )
      .map((r) => `in sb-phase.ts: ${r}`),
  );
  return problems;
}

test("where the job is on the Connections tab: no Connections file reads activeIn or the job's status, jobHere is not exported and used only in its home, the Connections files go by phaseView, and in sb-phase.ts only phaseOf and jobHere read activeIn", () => {
  assert.deepEqual(jobHomeProblems(), []);
  const program = clientProgram();
  const client = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  // jobHere is used inside sb-phase.ts alone.
  const calls = client.flatMap((f) => phaseUses(program, f, "sb-phase.ts:jobHere"));
  assert.deepEqual(calls.sort(), [
    "sb-phase.ts:notHereRefusal",
    "sb-phase.ts:phaseOf",
    "sb-phase.ts:phaseView",
    "sb-phase.ts:statusPollMs",
  ]);
  // The Connections files go by phaseView, through the model, the sheet's view, the listener's read and the route module.
  const views = client
    .filter((f) => isConnectionsFile(f.fileName.slice(CLIENT.length + 1)))
    .flatMap((f) => phaseUses(program, f, "sb-phase.ts:phaseView"));
  assert.deepEqual(views.sort(), [
    "connections-model.ts:connectionsModel",
    "connections-sheet-view.ts:sheetView",
    "sb-route-reads.ts:useListenerStatus",
    "sb-routes.ts:routes",
  ]);
});

test("the check of where the job is on the Connections tab fails on each planted violation, however it is written", () => {
  const read = (file: string) => readFileSync(join(CLIENT, file), "utf8");
  const planted = new Map<string, string>();
  const edit = (file: string, from: string, to: string) => {
    const code = planted.get(join(CLIENT, file)) ?? read(file);
    assert.ok(code.includes(from), `${file}: ${from}`);
    planted.set(join(CLIENT, file), code.replace(from, to));
  };
  // A Connections file that reads activeIn itself, destructured or indexed too, or the job's status; a new one too.
  edit(
    "sb-route-reads.ts",
    "[phase.settingsWritable, phase.messagesOn",
    '[values.activeIn === "agentbox", phase.messagesOn',
  );
  edit(
    "connections-model.ts",
    "const phase = messages === null ? null : phaseView(messages, inputs.jobStatus);",
    'const phase = messages === null ? null : phaseView(messages, inputs.jobStatus);\n  let active = false;\n  if (messages !== null) {\n    const { activeIn } = messages;\n    active = activeIn === "agentbox";\n  }\n  void active;',
  );
  edit(
    "sb-routes.ts",
    "export type ListenerStatus",
    'export const also = (v: Settings) => v["activeIn"];\nexport type ListenerStatus',
  );
  planted.set(
    join(CLIENT, "connections-planted.ts"),
    'import type { JobStatus } from "../shared/switchboard/rpc";\nexport const planted = (s: JobStatus) => s.state;\n',
  );
  // jobHere exported again, and used outside its home (the Messages tab, its tile, the Overview, Scheduled runs, the
  // threads), under any name: called, handed on as a callback, kept in a variable first, or reached through the
  // module's namespace.
  const callers = [
    "sb-messages-view.ts",
    "overview.tsx",
    "sb-runs-view.ts",
    "sb-threads-view.ts",
    "sb-runs-screen.tsx",
  ];
  const uses = [
    "export const planted = (v: Doc) => here(v);",
    "export const planted = (v: Doc) => [v].some(here);",
    "const kept = here;\nexport const planted = (v: Doc) => kept(v);",
    "export const planted = (v: Doc) => phase.jobHere(v);",
    'export const planted = (v: Doc) => phase["jobHere"](v);',
    "const { jobHere: taken } = phase;\nexport const planted = (v: Doc) => taken(v);",
  ];
  callers.forEach((file, i) => {
    const head =
      'import { jobHere as here } from "./sb-phase";\nimport * as phase from "./sb-phase";\nimport type { Settings as Doc } from "../shared/switchboard/settings";\n';
    planted.set(join(CLIENT, file), `${head}${read(file)}\n${uses[i]!}\n`);
  });
  // The one left over is planted in a sixth file, so every form is shown.
  planted.set(
    join(CLIENT, "sb-planted.ts"),
    `import * as phase from "./sb-phase";\nimport type { Settings as Doc } from "../shared/switchboard/settings";\n${uses[5]!}\n`,
  );
  // In sb-phase.ts a third reader of activeIn.
  edit(
    "sb-phase.ts",
    "const settingsWritable = jobHere(values);",
    'const settingsWritable = values.activeIn === "agentbox";',
  );
  edit("sb-phase.ts", "\nfunction jobHere(", "\nexport function jobHere(");
  const problems = jobHomeProblems(planted);
  const expected = [
    "reads itself: sb-route-reads.ts:useListenerStatus: activeIn",
    "reads itself: connections-model.ts:connectionsModel: activeIn",
    "reads itself: sb-routes.ts:also: activeIn",
    "reads itself: connections-planted.ts:planted: state",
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
});

// ---- Check Again: everything ------------------------------------------------------------------------------------------

/** A query key of client/keys.ts as `expression` builds it: a key, a key spread first, or a key function (given no status). */
function keyValue(expression: ts.Expression): readonly unknown[] {
  const keys = KEYS as unknown as Record<string, unknown>;
  const root =
    ts.isArrayLiteralExpression(expression) &&
    expression.elements[0] !== undefined &&
    ts.isSpreadElement(expression.elements[0])
      ? expression.elements[0].expression
      : expression;
  if (ts.isIdentifier(root) && Array.isArray(keys[root.text])) return keys[root.text] as unknown[];
  if (ts.isCallExpression(root) && ts.isIdentifier(root.expression) && typeof keys[root.expression.text] === "function")
    return (keys[root.expression.text] as (s: undefined) => unknown[])(undefined);
  throw new Error(`not a key of client/keys.ts: ${printed(expression)}`);
}

/** The keys of the `useQuery` calls under `node`. */
function queryKeys(node: ts.Node): (readonly unknown[])[] {
  return nodesIn(node)
    .filter(
      (n): n is ts.CallExpression =>
        ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "useQuery",
    )
    .map((call) => {
      const options = call.arguments[0]!;
      const key = ts.isObjectLiteralExpression(options)
        ? options.properties.find(
            (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === "queryKey",
          )
        : undefined;
      if (key === undefined) throw new Error(`a query without a key: ${printed(call)}`);
      return keyValue(key.initializer);
    });
}

/**
 * The keys of every query `node` reads, in `file`: its own `useQuery` calls, and those of each read hook (a `use…`
 * function) it calls that `file` imports from another client file, followed there through the import, however deep.
 * `code` holds files read instead of the repo's (the mutations).
 */
function keysRead(
  file: string,
  node: ts.Node,
  code: ReadonlyMap<string, string>,
  seen = new Set<string>(),
): (readonly unknown[])[] {
  const source = node.getSourceFile();
  const hooks = new Map<string, { file: string; name: string }>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.moduleSpecifier.text.startsWith("./")
    )
      continue;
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
    .filter(
      (n): n is ts.CallExpression =>
        ts.isCallExpression(n) && ts.isIdentifier(n.expression) && hooks.has(n.expression.text),
    )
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
  const [again] = initializers(file, "MESSAGES_KEYS");
  assert.ok(again !== undefined);
  const keys = KEYS as unknown as Record<string, unknown>;
  const refreshed = nodesIn(again)
    .filter((n): n is ts.Identifier => ts.isIdentifier(n) && Array.isArray(keys[n.text]))
    .map((n) => keys[n.text] as unknown[]);
  // React Query invalidates by prefix: each key read starts with a key refreshed.
  for (const key of read)
    assert.ok(
      refreshed.some((r) => r.every((part, i) => key[i] === part)),
      JSON.stringify(key),
    );
}

test("MT2: Check Again reads everything again: MESSAGES_KEYS holds the key of every query the Messages tab and its tile read, also those of the read hooks it calls in another file", () => {
  checkAgainCheck();
  // The reads of a route's state live in client/sb-route-reads.ts and are followed there: without their keys in
  // MESSAGES_KEYS, or with a query of their hooks that it misses, the check fails.
  const reads = "client/sb-messages-reads.ts";
  const code = readFileSync(join(ROOT, reads), "utf8");
  const start = code.indexOf("export const MESSAGES_KEYS = [");
  const all = code.slice(start, code.indexOf("];", start));
  for (const key of ["  SB_LISTENER_KEY,\n", "  SB_PAIR_NOTES_KEY,\n"]) {
    assert.ok(all.includes(key), key);
    assert.throws(
      () => checkAgainCheck(new Map([[reads, code.replace(all, all.replace(key, ""))]])),
      assert.AssertionError,
      key,
    );
  }
  const hooks = "client/sb-route-reads.ts";
  const hooksCode = readFileSync(join(ROOT, hooks), "utf8");
  const listen = "queryKey: [...SB_LISTENER_KEY, applied],";
  assert.ok(hooksCode.includes(listen));
  assert.throws(
    () =>
      checkAgainCheck(
        new Map([
          [
            hooks,
            hooksCode
              .replace(listen, "queryKey: [...SB_SCHEDULES_KEY, applied],")
              .replace("import { SB_LISTENER_KEY,", "import { SB_SCHEDULES_KEY, SB_LISTENER_KEY,"),
          ],
        ]),
      ),
    assert.AssertionError,
  );
  // A hook imported under another name is followed too.
  const renamed = code
    .replace("useListenerStatus, usePairNotes }", "useListenerStatus as useListener, usePairNotes }")
    .replace("const listener = useListenerStatus(", "const listener = useListener(");
  assert.notEqual(renamed, code);
  checkAgainCheck(new Map([[reads, renamed]]));
  assert.throws(
    () => checkAgainCheck(new Map([[reads, renamed.replace(all, all.replace("  SB_LISTENER_KEY,\n", ""))]])),
    assert.AssertionError,
  );
});

test("MT2: a checklist item's jump goes where the item says: the button's label and its press name item.jump, and no slot keeps room for a jump an item lacks (F11)", () => {
  const line = functionIn("client/sb-messages-screen.tsx", "CheckLine");
  const openIn = nodesIn(line)
    .filter(
      (n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "CONNECTION_TEXTS.openIn",
    )
    .map((call) => call.arguments.map(printed).join(", "));
  assert.deepEqual(openIn, ["target"]);
  assert.deepEqual(initializers(line, "target").map(printed), ["item.jump"]);
  assert.ok(
    nodesIn(line).some((n) => ts.isCallExpression(n) && printed(n) === "onJump(target)"),
    "the press goes to the item's tab",
  );
  // The jump is the row's end as it is: the pill stands at the right edge when an item has no jump.
  assert.deepEqual(jsxIn(line, "WordSlot"), []);
  assert.deepEqual(
    jsxIn(line, "LineRow").map((e) => e.attributes.get("end")),
    ["jump"],
  );
  // No tab is named in the line or where the screen hands it its press: the item says where.
  assert.deepEqual(
    nodesIn(line)
      .filter((n) => ts.isStringLiteral(n) && SETTINGS_TABS.some((tab) => tab.id === n.text))
      .map(printed),
    [],
  );
  const screen = parseSource(
    "client/sb-messages-screen.tsx",
    readFileSync(join(ROOT, "client/sb-messages-screen.tsx"), "utf8"),
  );
  const handed = jsxIn(screen, "CheckLine").map((e) => e.attributes.get("onJump"));
  assert.deepEqual(handed, ["nav.openTab"]);
  // Every jump an item can have is in CHECK_JUMPS.
  const jumps = new Set<string | null>();
  for (const patch of [{}, { vault: { state: "failed" as const } }, { listener: { state: "failed" as const } }])
    for (const item of checklist(ON, reads(patch))) jumps.add(item.jump);
  jumps.add(
    checklist(ON, reads({ vault: read(vaultSchema.parse({ defaultServices: [] })) })).find((i) => i.step === "routes")!
      .jump,
  );
  for (const jump of jumps) if (jump !== null) assert.ok((CHECK_JUMPS as readonly string[]).includes(jump), jump);
});

test("the numbers in the tab's and the listener's texts come from their constants: the port bounds, the rate limit and its default, the port retry", () => {
  const retry = `within ${PORT_RETRY_MS / 1000} seconds`;
  assert.ok(MESSAGES_TEXTS.job.starting.hint.includes(retry), MESSAGES_TEXTS.job.starting.hint);
  assert.equal(settingsSchema.parse({}).rateLimitPerHour, RATE_LIMIT_DEFAULT);
  assert.equal(
    MESSAGES_TEXTS.fields.rateLimitPerHour.hint,
    `Per project, refused ones included; ${RATE_LIMIT_DEFAULT} by default.`,
  );
  assert.equal(MESSAGES_TEXTS.fields.rateLimitPerHour.placeholder, `e.g. ${RATE_LIMIT_DEFAULT}`);
  assert.equal(problemOf("rateLimitPerHour", String(RATE_LIMIT_MAX)), null);
  assert.equal(
    problemOf("rateLimitPerHour", String(RATE_LIMIT_MAX + 1)),
    `A whole number from 1 to ${RATE_LIMIT_MAX}.`,
  );
  assert.equal(problemOf("listenPort", String(LISTEN_PORT_MAX)), null);
  assert.equal(
    problemOf("listenPort", String(LISTEN_PORT_MAX + 1)),
    `A whole number from 1 to ${LISTEN_PORT_MAX}, or empty.`,
  );
  assert.deepEqual(listenTarget("127.0.0.1", LISTEN_PORT_MAX), { address: "127.0.0.1", port: LISTEN_PORT_MAX });
  assert.equal(listenTarget("127.0.0.1", LISTEN_PORT_MAX + 1), "port");
  assert.equal(
    listenerStatusText({ state: "not-listening", reason: "port", code: null }),
    `Not listening: the listen port is not accepted; it must be a whole number from 1 to ${LISTEN_PORT_MAX}`,
  );
  assert.ok(
    listenerText.invalidTarget("port").includes(`the listen port is not a number from 1 to ${LISTEN_PORT_MAX},`),
  );
});

// ---- the reading again at the schema's limits (MT8) ----------------------------------------------------------

test("MT8: the reading again of the listener takes only the document's single fields it reads, no list, and answers as for the whole document", () => {
  const listeners: Array<ListenerStatus | undefined> = [
    LISTENING,
    { state: "off", text: "Off" },
    { state: "pending", text: "Not known yet" },
    { state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "" },
    undefined,
  ];
  const docs: Settings[] = [
    ON,
    { ...ON, activeIn: "not-here" },
    { ...ON, activeIn: null },
    { ...ON, stage2Enabled: false },
    { ...ON, listenAddress: null },
    { ...ON, listenPort: 9999 },
  ];
  for (const doc of docs) {
    const { activeIn, stage2Enabled, listenAddress, listenPort } = doc;
    for (const status of [read(STATUS), read(statusOf({ state: "inactive" })), { state: "reading" as const }])
      for (const listener of listeners)
        for (const answers of [0, 1, 2])
          assert.equal(
            listenerPollMs({ activeIn, stage2Enabled, listenAddress, listenPort }, status, listener, answers),
            listenerPollMs(doc, status, listener, answers),
          );
  }
});

const FORM: TurnOnForm = {
  listenAddress: "127.0.0.1",
  listenPort: "8787",
  secretTyped: true,
  messagesService: "messages",
};

/** A messages document written as the tab writes it, with every state it was saved in. */
function savedDocs(start: Settings) {
  const docs = [start];
  return {
    docs,
    write: (change: (doc: Settings) => MessagesChange): Promise<string | null> => {
      const { values, problem } = change(docs.at(-1)!);
      if (problem !== null) return Promise.resolve(typeof problem === "string" ? problem : "not here");
      docs.push(values);
      return Promise.resolve(null);
    },
  };
}

test("the form to turn messages on shows while the address, the port, the secret or the service is missing, and a secret not read yet is not called missing", () => {
  const full = { listenAddress: "127.0.0.1", listenPort: 8787, messagesService: "messages" };
  const token = (set: boolean) => read({ set, usable: true });
  assert.equal(needsTurnOnForm(full, token(true)), false);
  assert.equal(needsTurnOnForm(full, token(false)), true);
  for (const missing of ["listenAddress", "listenPort", "messagesService"])
    assert.equal(needsTurnOnForm({ ...full, [missing]: null }, token(true)), true, missing);
  for (const unknown of [{ state: "reading" }, { state: "failed" }, read({ set: false, usable: false })] as const)
    assert.equal(needsTurnOnForm(full, unknown), false);
});

test("the form names each field that keeps messages off, and a stored secret need not be typed again", () => {
  assert.deepEqual(turnOnProblems(FORM, false), {});
  assert.deepEqual(turnOnProblems({ ...FORM, secretTyped: false }, true), {});
  const empty = { listenAddress: " ", listenPort: "", secretTyped: false, messagesService: null };
  assert.deepEqual(Object.keys(turnOnProblems(empty, false)), [
    "listenAddress",
    "listenPort",
    "secret",
    "messagesService",
  ]);
  for (const listenAddress of ["0.0.0.0", "::", "0:0:0:0:0:0:0:0", "localhost", "300.1.1.1", "http://127.0.0.1"])
    assert.deepEqual(Object.keys(turnOnProblems({ ...FORM, listenAddress }, false)), ["listenAddress"], listenAddress);
  for (const listenAddress of ["192.0.2.10", "::1", "2001:db8::1"])
    assert.deepEqual(turnOnProblems({ ...FORM, listenAddress }, false), {}, listenAddress);
  for (const listenPort of ["0", "65536", "80.5", "x"])
    assert.deepEqual(Object.keys(turnOnProblems({ ...FORM, listenPort }, false)), ["listenPort"], listenPort);
});

test("Turn On writes all fields and turns messages on, the secret in its own call before the switch, never in the document", async () => {
  for (const activeIn of [null, "not-here", "agentbox"] as const) {
    const start = settingsSchema.parse({ activeIn });
    const doc = savedDocs(start);
    const secret = "typed-secret-value";
    const sent: { secret: string; on: boolean }[] = [];
    const answer = await turnOnMessages(FORM, doc.write, () => {
      sent.push({ secret, on: doc.docs.at(-1)!.stage2Enabled });
      return Promise.resolve(null);
    });
    assert.equal(answer, null);
    assert.deepEqual(sent, [{ secret, on: false }]);
    assert.deepEqual(doc.docs.at(-1), {
      ...start,
      activeIn: "agentbox",
      listenAddress: "127.0.0.1",
      listenPort: 8787,
      messagesService: "messages",
      stage2Enabled: true,
    });
    assert.ok(!JSON.stringify(doc.docs).includes(secret));
  }
});

test("a secret that can't be stored leaves messages off, also where they were on, and says so at its field", async () => {
  for (const stage2Enabled of [false, true]) {
    const doc = savedDocs(settingsSchema.parse({ stage2Enabled }));
    const answer = await turnOnMessages(FORM, doc.write, () => Promise.resolve("not stored"));
    assert.deepEqual(answer, { field: "secret", said: "not stored" });
    assert.equal(doc.docs.at(-1)!.stage2Enabled, false);
  }
});

test("a first write that fails sends no secret and turns nothing on; a stored secret needs one write alone", async () => {
  let sent = 0;
  const failed = await turnOnMessages(
    FORM,
    () => Promise.resolve("not saved"),
    () => {
      sent += 1;
      return Promise.resolve(null);
    },
  );
  assert.deepEqual([failed, sent], [{ field: null, said: "not saved" }, 0]);
  const doc = savedDocs(settingsSchema.parse({}));
  assert.equal(await turnOnMessages({ ...FORM, secretTyped: false }, doc.write, null), null);
  assert.deepEqual([doc.docs.length, doc.docs[1]!.stage2Enabled], [2, true]);
});
