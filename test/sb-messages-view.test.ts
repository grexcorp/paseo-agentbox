// The Messages tab's view model (client/sb-messages-view.ts), its edits (client/sb-messages-edits.ts) and its writes
// (shared/switchboard/settings.ts), with Switchboard's tests `overview` and `draft` (the save and lock parts) ported
// against it: the switch and the whole job follow the status RPC in every state; the checklist says what messages need,
// and waits while they are off or the job is turned off; the tab shows its open points alone, or one row that everything
// works; the Overview tiles of Scheduled runs and Messages; of the secret only whether one is stored; the form turns
// messages on with all it needs or names the field; the listener's typed fields save only what changed and is valid, and
// nothing while the job is turned off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import * as KEYS from "../client/keys";
import { SETTINGS_TABS } from "../client/nav";
import {
  afterDiscard,
  afterSave,
  changedFields,
  keepTyped,
  LISTENER_FIELDS,
  listenProblems,
  needsTurnOnForm,
  problemOf,
  saveDraft,
  saveTyped,
  SET_FIELDS,
  setProblems,
  shownText,
  switchJob,
  switchMessages,
  TURN_ON_FIELDS,
  turnOnMessages,
  turnOnProblems,
  typedOn,
  whyNotStored,
  withEdit,
  type Draft,
  type TurnOnForm,
  newSecret,
  offeredPort,
  withOffer,
} from "../client/sb-messages-edits";
import {
  besideForm,
  checklist,
  jobPoint,
  listenerPollMs,
  MESSAGES_TEXTS,
  messagesSwitchView,
  messagesTile,
  needRows,
  nextNeed,
  noServices,
  routeStates,
  runsTile,
  serviceNames,
  settingsLine,
  tokenView,
  turnOnLine,
  unreadTiles,
  wholeJobView,
  type MessagesReads,
  type NeedRow,
} from "../client/sb-messages-view";
import { jobKnown, type JobRead } from "../client/sb-job-reads";
import { PHASE_TEXTS, phaseView, phaseWorded, statusPollMs, wordedRefusal } from "../client/sb-phase";
import { sendDialogWrite } from "../client/dialog-write";
import type { Known } from "../client/known";
import { updateChanged, updateDocument, type Updatable } from "../client/settings-update";
import { ROUTE_LOOKS, listenerFit, uncheckedBy, type ListenerStatus } from "../client/sb-routes";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { until } from "./harness";
import { runsView } from "../client/sb-runs-view";
import { threadLine } from "../client/sb-threads-view";
import {
  NOT_LISTENING_REASONS,
  PORT_RETRY_MS,
  JOB_STATES,
  THREAD_STATES,
  type ScheduleListRow,
  type JobStatus,
  type ThreadRow,
} from "../shared/switchboard/rpc";
import type { CatalogResult, CatalogService } from "../shared/rpc";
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
import {
  functionIn,
  holderOf,
  initializers,
  jsxIn,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  returnedJsx,
} from "./source-code";
import { ROOT, sourcesIn } from "./sources";
import { connectionsModel } from "../client/connections-model";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { inputs as connectionInputs, ROUTES as CONNECTION_ROUTES, stringsIn, valueOf } from "./connections.fixtures";
import { FIRST, focusView, type Thing } from "../client/connections-focus";
import { noticesOf } from "../client/connections-list";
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
/** The rows under the switch, with everything read as READS but for `patch`. */
const rowsOf = (values: Settings, patch: Partial<MessagesReads> = {}) => needRows(values, reads(patch));
/** A row as someone reads it: its title, its line and its button. */
const shown = ({ title, line, button }: NeedRow) => [
  title,
  line?.state?.word ?? line?.text ?? null,
  button?.label ?? null,
];
const items = (values: Settings, patch: Partial<MessagesReads> = {}) =>
  Object.fromEntries(checklist(values, reads(patch)).map((item) => [item.step, [item.state, item.hint]]));

// ---- the job: the buttons follow the status RPC ------------------------------------------------------------

/** A status of every kind the RPC answers, and the document's `activeIn`. */
const statusOf = (patch: Partial<JobRead>): JobRead => ({ ...STATUS, ...patch });

test("the phases are those of a plugin on its own: the document as Paseo creates it with status active is done with Turn Off in Settings, `not-here` is fresh with Turn On, a port not ours is starting, and no phase, switch, row, tile, route pill or note names Switchboard", () => {
  const paseos = settingsSchema.parse({});
  const turnedOff: Settings = { ...paseos, activeIn: "not-here" };
  const at = (state: JobStatus["state"]) => jobKnown({ state }, false);
  const tab = (values: Settings, state: JobStatus["state"]) => {
    const { on, line, usable } = messagesSwitchView(values, at(state));
    return [phaseView(values, at(state)).key, on, line, usable, wholeJobView(values, at(state))];
  };
  assert.deepEqual(tab(paseos, "active"), [
    "done",
    false,
    "Agents can't message other projects; your settings stay",
    true,
    { line: "Turn Off stops all three; your settings stay", action: "turn-off" },
  ]);
  const done = phaseView(paseos, at("active"));
  assert.deepEqual(
    [done.settingsWritable, done.locked, done.note, done.tiles, done.routes],
    [true, null, null, null, null],
  );
  // Off, the switch says so and nothing below it asks for anything.
  assert.deepEqual(rowsOf(paseos, { status: at("active") }), []);
  assert.deepEqual(tab(turnedOff, "inactive"), [
    "fresh",
    false,
    "Scheduled runs and threads are off too; this turns all of it on",
    true,
    { line: "All three are off; your settings stay", action: "turn-on" },
  ]);
  for (const state of ["inactive", "starting"] as const)
    assert.equal(phaseView(paseos, at(state)).key, "starting", state);
  for (const values of [paseos, turnedOff, ON]) {
    for (const state of JOB_STATES) {
      const status = at(state);
      const said = [
        messagesSwitchView(values, status),
        wholeJobView(values, status),
        rowsOf(values, { status }),
        phaseView(values, status),
        checklist(values, reads({ status })),
        runsTile(values, listOf([ROW]), status, new Date(0)),
        messagesTile(values, { ...reads({ status }), threads: read([]) }),
        connectionsModel(connectionInputs({ messages: read(values), jobStatus: status })),
      ];
      for (const text of stringsIn(said)) assert.doesNotMatch(text, /Switchboard/, `${values.activeIn} ${state}`);
    }
  }
});

test("the whole job's button follows the status RPC: a table over every state and where the job is set, each of them not read; Turn Off in every one in which the job is here", () => {
  const rows: string[] = [];
  for (const activeIn of ["not-here", "agentbox", null] as const) {
    for (const state of JOB_STATES) {
      const values = { ...ON, activeIn };
      const status = jobKnown({ state }, false);
      rows.push(`${activeIn} ${state} => ${phaseView(values, status).key}: ${wholeJobView(values, status).action}`);
    }
  }
  const expected = (activeIn: string, state: string): string => {
    // A document the part could not read: nothing is offered.
    if (state === "unread") return "failed: null";
    // Turned off: Turn On.
    if (activeIn === "not-here") return "fresh: turn-on";
    // Here, also where the document does not set it yet (MT6): Turn Off, whatever keeps the job from being done.
    if (state === "active") return "done: turn-off";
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
  assert.equal(wholeJobView(FRESH, ALONE).action, "turn-off");
  // The document alone says where the job is, so its controls do not wait for the status.
  for (const status of [{ state: "reading" }, { state: "failed" }] as const)
    assert.equal(phaseView(FRESH, status).settingsWritable, true);
  const off: Settings = { ...FRESH, activeIn: "not-here" };
  const there = phaseView(off, read(statusOf({ state: "inactive" })));
  assert.deepEqual([there.key, there.settingsWritable, there.locked], ["fresh", false, PHASE_TEXTS.lockedOff]);
  assert.equal(wholeJobView(off, read(statusOf({ state: "inactive" }))).action, "turn-on");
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

test("C-4: a status that says the part could not read the document is failed, not off: nothing offered for the job, and it is read again", () => {
  // A new host where one settings read of the part failed.
  // The one place the part's answer becomes a `Known` says it is not readable, as an answer that failed.
  const unread = jobKnown({ state: "unread" }, false);
  assert.deepEqual(unread, { state: "failed" });
  const view = phaseView(FRESH, unread);
  assert.deepEqual([view.key, view.note, view.tokenWritable], ["failed", PHASE_TEXTS.unread, false]);
  assert.equal(wholeJobView(FRESH, unread).action, null);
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

test("the whole job while the status is read or can't be read: no button, one sentence; what can't be read has a row that reads it again", () => {
  assert.deepEqual(wholeJobView(ON, { state: "reading" }), { line: "Checking…", action: null });
  assert.equal(jobPoint(ON, { state: "reading" }), null);
  assert.deepEqual(wholeJobView(ON, { state: "failed" }), { line: "Where this job is can't be read", action: null });
  const failed = jobPoint(ON, { state: "failed" })!;
  assert.deepEqual(shown(failed), ["Where this job is can't be read", "The plugin log says why", "Try Again"]);
  assert.deepEqual([failed.tone, failed.button?.does], ["muted", { kind: "again" }]);
});

test("the words in each phase: Title Case buttons, the spinner while the port is not free, and what refused keys mean", () => {
  const fresh = read(statusOf({ state: "inactive" }));
  assert.deepEqual(
    [
      messagesSwitchView({ ...ON, activeIn: "not-here" }, fresh),
      rowsOf({ ...ON, activeIn: "not-here" }, { status: fresh }),
    ],
    [{ on: false, line: "Scheduled runs and threads are off too; this turns all of it on", usable: true }, []],
  );
  assert.deepEqual(Object.values(MESSAGES_TEXTS.job.actions), ["Turn On", "Turn Off"]);
  const starting = rowsOf(ON, { status: read(statusOf({ state: "starting" })) });
  // Another program holds the port: the row says what to do then, and that the start goes on by itself.
  assert.deepEqual(starting.map(shown), [
    ["Free the listen port or set another", "Starts within 2 seconds once the port is free", "Set…"],
  ]);
  assert.deepEqual(
    [starting[0]!.line?.state?.dot, starting[0]!.button?.does],
    ["busy", { kind: "set", what: "listen" }],
  );
  const refused = rowsOf(ON, { status: read(statusOf({ state: "keys-refused" })) });
  assert.deepEqual(refused.map(shown), [
    [
      "Agentbox can't use its keys",
      "A restart doesn't help: its keys must be made anew. The plugin log says why.",
      "Turn Off",
    ],
  ]);
  assert.deepEqual([refused[0]!.tone, refused[0]!.button?.does], ["danger", { kind: "turn-off" }]);
  assert.deepEqual(rowsOf(ON).map(shown), [["Everything works", null, null]]);
  assert.equal(wholeJobView(ON, read(STATUS)).action, "turn-off");
  // No sentence offers a way back to Switchboard.
  assert.doesNotMatch(
    JSON.stringify([MESSAGES_TEXTS.job, MESSAGES_TEXTS.switch, MESSAGES_TEXTS.check, PHASE_TEXTS]),
    /switch back|way back|again\. Turn it on/i,
  );
});

test("while messages are off, their tile says the muted Off; while on and nothing is left to do, Active", () => {
  const tile = (values: Settings, status: Known<JobRead>) => {
    const { tone, pill } = messagesTile(values, { ...reads({ status }), threads: read([]) });
    return { tone, pill };
  };
  assert.deepEqual(tile(ON, read(STATUS)), { tone: "success", pill: "Active" });
  assert.deepEqual(tile({ ...ON, stage2Enabled: false }, read(STATUS)), { tone: "muted", pill: "Off" });
  assert.deepEqual(tile({ ...ON, activeIn: "not-here" }, read(statusOf({ state: "inactive" }))), {
    tone: "muted",
    pill: "Off",
  });
});

test("with Messages between projects off, the switch says what that means and nothing is asked for; on, who may message whom", () => {
  const off = messagesSwitchView({ ...ON, stage2Enabled: false }, read(STATUS));
  assert.deepEqual([off.on, off.line], [false, "Agents can't message other projects; your settings stay"]);
  assert.doesNotMatch(off.line, /turned on/i);
  // Also with everything lacking that messages need: what needs them is asked for only while they are on.
  const nothing = { ...settingsSchema.parse({}), activeIn: "agentbox" as const };
  assert.deepEqual(rowsOf(nothing, { token: read({ set: false, usable: true }), notes: read([]) }), []);
  const on = messagesSwitchView(ON, read(STATUS));
  assert.deepEqual([on.on, on.line], [true, "Connections says which project may message which"]);
});

test("one state of Messages between projects on the tab: the switch with its line, the rows under it and the tile say the same, for every document's switch and place of the job and every job status", () => {
  const S = MESSAGES_TEXTS.switch;
  for (const stage2Enabled of [false, true])
    for (const activeIn of ["not-here", "agentbox", null] as const)
      for (const status of [
        { state: "reading" } as const,
        { state: "failed" } as const,
        ...JOB_STATES.map((state) => jobKnown({ state }, false)),
      ]) {
        const values = { ...ON, stage2Enabled, activeIn };
        const toggle = messagesSwitchView(values, status);
        const at = `${stage2Enabled} ${activeIn} ${status.state === "read" ? status.value.state : status.state}`;
        const { key, settingsWritable: here } = phaseView(values, status);
        // On only where the part does it: turned off as a whole, messages are off whatever the document says of them.
        assert.equal(toggle.on, here && stage2Enabled, at);
        assert.equal(toggle.line, !here ? S.jobOff : stage2Enabled ? S.on : S.off, at);
        if (!toggle.on) assert.doesNotMatch(toggle.line, /turned on/i, at);
        // Not to be pressed only where the whole job is off and nothing says yet where it is, as its button.
        assert.equal(toggle.usable, here || wholeJobView(values, status).action !== null, at);
        const rows = rowsOf(values, { status });
        const job = jobPoint(values, status);
        if (!toggle.on) assert.deepEqual(rows, job === null ? [] : [job], at);
        else assert.notEqual(rows.length, 0, at);
        const tile = messagesTile(values, { ...reads({ status }), threads: read([]) });
        if (key === "done" || key === "fresh") assert.equal(tile.pill === "Off", !toggle.on, at);
        assert.equal(
          tile.pill === "Active",
          rows.some((row) => row.key === "works"),
          at,
        );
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
  [
    "the address not there yet",
    ON,
    { listener: read({ ...OFF_LISTENER, reason: "bind-failed", code: "EADDRNOTAVAIL" }) },
  ],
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

/** What the tab shows under the switch for each of `LACKING`: exactly the open points, each with its button. */
const POINTS: Record<string, (string | null)[][]> = {
  "nothing lacking": [["Everything works", null, null]],
  "a new host, switched on": [
    ["Set the listen address and port", "Agent Vault sends messages there", "Set…"],
    ["Store the secret", "Give Agent Vault the same one for the messages service", "Set…"],
    ["Allow one project to message another", "No project may message another yet", "Open in Connections"],
    ["Choose the messages service", "The Agent Vault service through which agents send messages", "Choose…"],
  ],
  "no address and port": [["Set the listen address and port", "Agent Vault sends messages there", "Set…"]],
  "the listener being read": [["What messages need", "Checking…", null]],
  "the listener not readable": [
    ["Messages can't be checked", "Whether they are received can't be read right now", "Try Again"],
  ],
  "the port taken": [
    ["Set another listen address or port", "They can't be used now, for example because the port is taken", "Set…"],
  ],
  "the address not there yet": [
    [
      "Connect the listen address or change it",
      "Starts within 2 seconds once this computer has it, such as by a tunnel",
      "Set…",
    ],
  ],
  "no token": [["Store the secret", "Give Agent Vault the same one for the messages service", "Set…"]],
  "the token being read": [["What messages need", "Checking…", null]],
  "the token not readable": [
    ["The secret can't be checked", "Whether one is stored can't be read right now", "Try Again"],
  ],
  "the token's folder not usable": [
    ["The secret can't be checked", "The plugin's private folder can't be used; the plugin log says why", "Try Again"],
  ],
  "no route": [["Allow one project to message another", "No project may message another yet", "Open in Connections"]],
  "a route that does not work": [["Check the routes that don't work", "0 of 1 routes work", "Open in Connections"]],
  "the notes being read": [["What messages need", "Checking…", null]],
  "the notes not readable": [
    ["The routes can't be checked", "Paseo's projects and providers can't be read right now", "Try Again"],
  ],
  "no messages service": [
    ["Choose the messages service", "The Agent Vault service through which agents send messages", "Choose…"],
  ],
  "the messages service gone": [
    ["Choose another messages service", "messages isn't among Agent Vault's services anymore", "Choose…"],
  ],
  "the messages service gone, and a route that does not work": [
    ["Check the routes that don't work", "0 of 1 routes work", "Open in Connections"],
    ["Choose another messages service", "messages isn't among Agent Vault's services anymore", "Choose…"],
  ],
  "the services being read": [["What messages need", "Checking…", null]],
  "the services not readable": [
    [
      "The messages service can't be checked",
      "Agent Vault's service list can't be read right now",
      "Open in Agent Vault",
    ],
  ],
  "the Agent Vault document not readable": [
    ["The routes can't be checked", "The Agent Vault settings can't be read right now", "Open in Agent Vault"],
  ],
};

test("MS1: everything fine is exactly one row that opens, and an open point exactly that one with its button: Everything works stands only where the checklist is done and the Overview says Active, and a step left is counted there", () => {
  assert.deepEqual(
    LACKING.map(([label]) => label),
    Object.keys(POINTS),
  );
  for (const [label, values, patch] of LACKING) {
    const all = reads(patch);
    const rows = needRows(values, all);
    assert.deepEqual(rows.map(shown), POINTS[label], label);
    const tile = messagesTile(values, { ...all, threads: read([]) });
    const items = checklist(values, all);
    const done = items.every((item) => item.state === "done");
    assert.equal(tile.pill === "Active", done, label);
    assert.equal(rows[0]!.key === "works", done, label);
    // Every step that is to do has its row here, no more and no fewer; the Overview counts the same.
    const toDo = items.filter((item) => item.state === "todo").map((item) => item.step);
    assert.deepEqual(
      rows.filter((row) => toDo.includes(row.key as (typeof toDo)[number])).map((row) => row.key),
      toDo,
      label,
    );
    const more = /, then (\d+) more\./.exec(tile.line);
    if (more !== null) assert.equal(1 + Number(more[1]), toDo.length, `${label}: ${tile.line}`);
  }
  // What works stands in the one row, behind a press.
  const [works] = rowsOf(ON);
  assert.deepEqual(
    [works!.tone, works!.facts?.map(({ label, value }) => `${label}: ${value}`)],
    [
      "success",
      [
        "Receives messages: Listening on 127.0.0.1:8787",
        "Agents send to: http://127.0.0.1:8787",
        "Secret: Stored; only its fingerprint is kept",
        "Routes: 1 route works",
        "Messages service: messages",
      ],
    ],
  );
  const line = (label: string) => {
    const [, values, patch] = LACKING.find(([l]) => l === label)!;
    return messagesTile(values, { ...reads(patch), threads: read([]) }).line;
  };
  // As the audit met it: switched on on a new host, with every step to do, and the pill said Working.
  assert.match(line("a new host, switched on"), /^Not finished\. Next: set where messages are received, then 3 more\./);
  assert.match(line("no token"), /^Not finished\. Last step: store the secret/);
  // While messages are not received, no route can work: that is the listener's step, so the routes only wait for it.
  const [, apart, listener] = LACKING.find(([l]) => l === "no address and port")!;
  assert.deepEqual(items(apart, listener).routes, ["waiting", null]);
  assert.equal(
    line("no address and port"),
    "Not finished. Next: set where messages are received. No Agent Vault? Turn it off.",
  );
  assert.equal(line("the port taken"), "Set up, but messages aren't received");
  assert.equal(line("the notes being read"), "Checking…");
  assert.equal(line("the notes not readable"), "Could not check everything");
  assert.equal(line("a route that does not work"), "0 of 1 routes work");
});

test("whatever messages lack, are being read or can't be read at once, the tab says it: every step to do and every read that failed shows as its own row or behind the one it follows from, each with one button, and Checking only while something is read", () => {
  const pick = (index: 0 | 1 | 2) => LACKING.map((entry) => entry[index]);
  const patches = pick(2) as Partial<MessagesReads>[];
  const from = <K extends keyof MessagesReads>(key: K) =>
    fc.constantFrom<MessagesReads[K]>(READS[key], ...patches.flatMap((patch) => patch[key] ?? []));
  const states: Known<JobRead>[] = [
    { state: "reading" },
    { state: "failed" },
    ...(["active", "starting", "keys-refused", "inactive"] as const).map((state) => read({ state })),
  ];
  fc.assert(
    fc.property(
      fc.constantFrom(...(pick(1) as Settings[]), { ...ON, agentAddress: "nowhere" }, { ...ON, listenAddress: "a b" }),
      fc.constantFrom(...states),
      from("listener"),
      from("token"),
      from("notes"),
      from("services"),
      from("vault"),
      (values, status, listener, token, notes, services, vault) => {
        const all: MessagesReads = { status, listener, token, notes, services, vault };
        const rows = needRows(values, all);
        const items = checklist(values, all);
        const open = rows.filter((row) => row.key !== "works" && row.key !== "checking");
        // One kind of row at a time, and at least one while messages are on.
        assert.ok(rows.length > 0 && (open.length === rows.length || rows.length === 1), JSON.stringify(rows));
        for (const row of open) assert.ok(row.button !== null && row.line !== null, row.title);
        assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
        // Beside the form stands every open point but those the form asks for, each of them named at its field.
        const form = needsTurnOnForm(values, token);
        const drawn = (form ? besideForm(rows) : rows).map((row) => row.key);
        const saved = {
          listenAddress: values.listenAddress ?? "",
          listenPort: String(values.listenPort ?? ""),
          secretTyped: false,
          messagesService: values.messagesService,
        };
        const named = Object.keys(turnOnProblems(saved, all));
        for (const { key } of open.filter((row) => !drawn.includes(row.key))) {
          const fields = { listener: ["listenAddress", "listenPort"], token: ["secret"], service: ["messagesService"] };
          assert.ok(form && fields[key as keyof typeof fields].some((field) => named.includes(field)), key);
        }
        if (rows[0]!.key === "works") {
          assert.ok(items.every((item) => item.state === "done"));
          assert.equal(messagesTile(values, { ...all, threads: read([]) }).pill, "Active");
        }
        // Checking only while something is still read: nothing to do and nothing unreadable hides behind it. Without a
        // listen address agents can send to, that step waits for the listener's, which is the one still read then.
        if (rows[0]!.key === "checking") {
          assert.ok(items.some((item) => item.state === "checking") || status.state === "reading");
          const listening = items.find((item) => item.step === "listener")!.state;
          assert.deepEqual(
            items.filter(
              ({ step, state }) =>
                state !== "done" &&
                state !== "checking" &&
                !(step === "address" && state === "waiting" && listening === "checking"),
            ),
            [],
          );
        }
      },
    ),
    params,
  );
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
      "Where this job is can't be read; the plugin log says why.",
    );
  }
});

// ---- routes and the checklist ----------------------------------------------------------------------------

test("the checklist: receives messages, agents know where to send, the secret, every route, the messages service", () => {
  assert.deepEqual(
    checklist(ON, READS).map((item) => [item.step, item.state, item.open]),
    [
      ["listener", "done", null],
      ["address", "done", null],
      ["token", "done", null],
      ["routes", "done", null],
      ["service", "done", null],
    ],
  );
  assert.deepEqual(items(ON).routes, ["done", "1 route works"]);
  // Messages off: what needs messages waits for them.
  const off = items({ ...ON, stage2Enabled: false });
  assert.deepEqual(
    [off.listener, off.routes],
    [
      ["waiting", null],
      ["waiting", null],
    ],
  );
  const turnedOff = items({ ...ON, activeIn: "not-here" }, { status: read(statusOf({ state: "inactive" })) });
  assert.deepEqual(
    [turnedOff.listener, turnedOff.routes],
    [
      ["waiting", null],
      ["waiting", null],
    ],
  );
  // The job not done yet: the listener's row says what it waits for, and the routes wait with it.
  const starting = checklist(ON, reads({ status: read(statusOf({ state: "starting" })) }));
  assert.deepEqual(
    starting.filter((item) => item.state === "waiting").map((item) => [item.step, item.open?.title ?? null]),
    [
      ["listener", "Free the listen port or set another"],
      ["routes", null],
    ],
  );
});

test("one state per route in both tabs: the Messages checklist and tile count a route as working exactly when Connections shows it Working, a project without the messages service included", () => {
  const lacking = vaultSchema.parse({
    defaultServices: [],
    assignments: { prj_web: ["github"], prj_docs: ["messages"] },
  });
  /** The routes' item with its state, its line and what its button does. */
  const routesWith = (patch: Partial<MessagesReads>) => {
    const { state, hint, open } = checklist(ON, reads(patch)).find((item) => item.step === "routes")!;
    return [state, hint, open?.button.does ?? null];
  };
  assert.deepEqual(routesWith({ vault: read(lacking) }), [
    "todo",
    "0 of 1 routes work",
    { kind: "tab", tab: "connections" },
  ]);
  assert.deepEqual(
    [messagesTile(ON, { ...reads({ vault: read(lacking) }), threads: read([]) }).pill],
    ["Needs a look"],
  );
  // The Agent Vault document still read or not readable: the routes are checked or unknown, never done, and the tile
  // never says Working. Without a messages service chosen the document is not needed for the routes.
  assert.deepEqual(items(ON, { vault: { state: "reading" } }).routes, ["checking", null]);
  // Not readable: the routes item names the Agent Vault settings and leads to that tab, which says what is wrong; the
  // routes not checkable for a read of the Messages tab keep its own words, and are read again here.
  assert.deepEqual(routesWith({ vault: { state: "failed" } }), [
    "unknown",
    "The Agent Vault settings can't be read right now",
    { kind: "tab", tab: "vault" },
  ]);
  assert.deepEqual(routesWith({ notes: { state: "failed" } }), [
    "unknown",
    "Paseo's projects and providers can't be read right now",
    { kind: "again" },
  ]);
  // Not checkable because the listener can't be read: the listener's own row says so, and the routes add none.
  for (const patch of [
    { listener: { state: "failed" } },
    { listener: { state: "failed" }, vault: { state: "failed" } },
  ] as const) {
    assert.deepEqual(routesWith(patch), ["unknown", null, null]);
    assert.deepEqual(rowsOf(ON, patch).map(shown), [
      ["Messages can't be checked", "Whether they are received can't be read right now", "Try Again"],
    ]);
  }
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
    ["Not checked"],
  );
  assert.deepEqual(items({ ...ON, messagesService: null }, { vault: { state: "failed" } }).routes, [
    "done",
    "1 route works",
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
  const checked = {
    working: "done",
    "not-working": "todo",
    checking: "checking",
    unknown: "unknown",
    off: null,
  } as const;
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
        assert.equal(item.state, checked[shown[0]!.state.key], shown[0]!.state.key);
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
    const working = shown.filter((route) => route.state.key === "working").length;
    const hint =
      working === shown.length
        ? working === 1
          ? "1 route works"
          : `${working} routes work`
        : `${working} of ${shown.length} routes work`;
    assert.deepEqual(
      items(values, { notes }).routes,
      [working === shown.length ? "done" : "todo", hint],
      JSON.stringify(pairs),
    );
    const line = message(values, { notes }).line;
    assert.ok(line.startsWith(hint), line);
  }
});

test("the checklist names what to do, never an address or the secret, and says what it could not read", () => {
  const missing = items(
    { ...ON, listenAddress: null, listenPort: null, agentAddress: null },
    { listener: read({ state: "not-listening", reason: "missing", code: null, text: "Not listening" }) },
  );
  assert.deepEqual(missing.listener, ["todo", "Agent Vault sends messages there"]);
  // Agents send to the listen address where no other one is set for them: that step comes first.
  assert.deepEqual(missing.address, ["waiting", null]);
  assert.deepEqual(items({ ...ON, agentAddress: "nowhere" }).address, [
    "todo",
    "The saved address isn't one agents can send to",
  ]);
  const taken = items(ON, {
    listener: read({ state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "Not listening" }),
  });
  assert.deepEqual(taken.listener, ["todo", "They can't be used now, for example because the port is taken"]);
  assert.deepEqual(items(ON, { listener: { state: "reading" } }).listener, ["checking", null]);
  assert.deepEqual(items(ON, { listener: { state: "failed" } }).listener, [
    "unknown",
    "Whether they are received can't be read right now",
  ]);
  for (const reason of ["address", "port"] as const)
    assert.deepEqual(items(ON, { listener: read({ ...OFF_LISTENER, reason }) }).listener, [
      "todo",
      "The listen address or port isn't accepted",
    ]);
  assert.deepEqual(items(ON, { listener: read({ ...OFF_LISTENER, reason: "apply-failed" }) }).listener, [
    "todo",
    "The plugin log says why",
  ]);
  assert.deepEqual(items(ON, { token: read({ set: false, usable: true }) }).token, [
    "todo",
    "Give Agent Vault the same one for the messages service",
  ]);
  assert.deepEqual(items(ON, { token: read({ set: false, usable: false }) }).token, [
    "unknown",
    "The plugin's private folder can't be used; the plugin log says why",
  ]);
  assert.deepEqual(items(ON, { token: { state: "failed" } }).token, [
    "unknown",
    "Whether one is stored can't be read right now",
  ]);
  assert.deepEqual(items({ ...ON, pairs: [] }, { notes: read([]) }).routes, [
    "todo",
    "No project may message another yet",
  ]);
  const two: Settings = { ...ON, pairs: [RULE, { ...RULE, toProject: "prj_mail" }] };
  const broken = read([
    { rule: RULE, notes: [] },
    {
      rule: two.pairs[1]!,
      notes: [{ kind: "to-unlisted" as const, text: "Paseo no longer lists the receiving project." }],
    },
  ]);
  assert.deepEqual(items(two, { notes: broken }).routes, ["todo", "1 of 2 routes work"]);
  assert.deepEqual(items({ ...ON, messagesService: null }).service, [
    "todo",
    "The Agent Vault service through which agents send messages",
  ]);
  assert.deepEqual(items({ ...ON, messagesService: "mail" }).service, [
    "todo",
    "mail isn't among Agent Vault's services anymore",
  ]);
  assert.deepEqual(items(ON, { services: { state: "failed" } }).service, [
    "unknown",
    "Agent Vault's service list can't be read right now",
  ]);
  // A route is set in Connections: that row leads there, and no other one leads to a tab.
  const leads = rowsOf(two, { notes: broken })
    .filter((row) => row.button?.does.kind === "tab")
    .map((row) => [row.key, row.button?.does]);
  assert.deepEqual(leads, [["routes", { kind: "tab", tab: "connections" }]]);
  // Nothing of the listener's own line (its address) or a document's addresses reaches the checklist.
  const all = JSON.stringify(
    checklist(
      { ...ON, agentAddress: "http://192.0.2.10:8787" },
      reads({ listener: read({ ...LISTENING, text: "Listening on 192.0.2.10:8787" }) }),
    ),
  );
  for (const secret of ["192.0.2.10", "127.0.0.1", "8787"]) assert.ok(!all.includes(secret), secret);
});

test("every row under the switch is short enough to read at a glance: a title of at most 40 characters, a line of at most 80 with a full stop only between two sentences, and no text speaks of Advanced or of a place on the page", () => {
  const C = MESSAGES_TEXTS.check;
  const rows = [
    ...LACKING.flatMap(([, values, patch]) => rowsOf(values, patch)),
    ...(["starting", "keys-refused"] as const).flatMap((state) => rowsOf(ON, { status: read(statusOf({ state })) })),
    jobPoint(ON, { state: "failed" })!,
    ...(["address", "apply-failed"] as const).flatMap((reason) =>
      rowsOf(ON, { listener: read({ ...OFF_LISTENER, reason }) }),
    ),
    ...rowsOf({ ...ON, agentAddress: "nowhere" }),
  ];
  // Every title the texts hold is among them, so none is left out of the check.
  const titles = new Set(rows.map((row) => row.title));
  const held = Object.values(C)
    .flatMap((group) => (typeof group === "object" ? Object.values(group) : [group]))
    .map((entry) => (typeof entry === "object" && entry !== null && "title" in entry ? entry.title : null))
    .filter((title) => title !== null);
  assert.deepEqual(
    held.filter((title) => !titles.has(title)),
    [],
  );
  for (const row of rows) {
    const line = row.line?.state?.word ?? row.line?.text ?? "";
    assert.ok(row.title.length <= 40, row.title);
    assert.ok(line.length <= 80, line);
    assert.equal(line.endsWith("."), line.includes(". "), line);
  }
  const texts = stringsIn(MESSAGES_TEXTS);
  assert.ok(texts.length > 80, "the check reads the texts");
  for (const text of [...texts, ...stringsIn(PHASE_TEXTS)])
    assert.doesNotMatch(text, /\bAdvanced\b|\bsee (above|below)\b/, text);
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
  assert.deepEqual(runs(TIDIED), { tone: "success", pill: "Active", line: "Tidies up 2 schedules" });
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
    pill: "Not working",
    line: "Paseo's schedules can't be read",
  });
  assert.deepEqual(runs(TIDIED, read({ listed: false, runsRead: false, schedules: [] })), {
    tone: "danger",
    pill: "Not working",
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
    tone: "success",
    pill: "Active",
    line: 'Tidies up 2 schedules · "check" waits for first run',
  });
  assert.deepEqual(
    runs(TIDIED, listOf([fresh, { ...fresh, id: "b" }])).line,
    "Tidies up 2 schedules · 2 wait for first run",
  );
  // Runs that could not be read show none: that is not waiting.
  assert.deepEqual(runs(TIDIED, read({ listed: true, runsRead: false, schedules: [fresh, { ...fresh, id: "b" }] })), {
    tone: "success",
    pill: "Active",
    line: "Tidies up 2 schedules",
  });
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

test("B301: the Messages tile asks No Agent Vault? only where Agent Vault is not set up; connected, still read or not readable it leaves that out", () => {
  const connected = vaultSchema.parse({
    infisicalUrl: "https://infisical.example.com",
    projectId: "project",
    clientIdFile: "/etc/agent-vault/client-id",
    clientSecretFile: "/etc/agent-vault/client-secret",
    proxyUrl: "http://agent-vault.example.com:17323",
  });
  const asks = "No Agent Vault? Turn it off.";
  const steps: [Settings, Partial<MessagesReads>][] = [
    [ON, { token: read({ set: false, usable: true }) }],
    [ON, { token: read({ set: false, usable: true }), services: { state: "reading" } }],
    [
      { ...ON, pairs: [] },
      { notes: read([]), token: read({ set: false, usable: true }) },
    ],
  ];
  for (const [values, reads] of steps) {
    const line = (vault: MessagesReads["vault"]) => message(values, { ...reads, vault }).line;
    for (const vault of [read(connected), { state: "reading" }, { state: "failed" }] as const) {
      const said = line(vault);
      assert.match(said, /^Not finished\. .*\.$/);
      assert.ok(!said.includes(asks), said);
    }
    assert.match(line(read(vaultSchema.parse({}))), /^Not finished\. .*\. No Agent Vault\? Turn it off\.$/);
  }
});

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
    pill: "Not working",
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
      pill: "Not set up",
      line: "Not finished. Next: set where messages are received. No Agent Vault? Turn it off.",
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
    tone: "muted",
    pill: "Not checked",
    line: "Could not check everything",
  });
  // A listener that was set up and stopped (its port taken, say) is broken, not an unfinished setup.
  assert.deepEqual(
    message(ON, { listener: read({ state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: "" }) }),
    {
      tone: "danger",
      pill: "Not working",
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
    line: "1 of 2 routes work",
  });
  assert.deepEqual(message(ON, { threads: read([THREAD, { ...THREAD, agentId: "t2", state: "archived" }]) }), {
    tone: "success",
    pill: "Active",
    line: "1 route works · 1 open thread",
  });
  // No count of nothing: neither without a thread nor with archived ones alone.
  for (const threads of [[], [{ ...THREAD, state: "archived" as const }]])
    assert.equal(message(ON, { threads: read(threads) }).line, "1 route works");
  assert.deepEqual(message(ON, { threads: { state: "failed" } }).line, "1 route works");
  // Schedules set by agents, by the projects that allow them.
  const rules = { enabled: true, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [] };
  assert.deepEqual(
    message({ ...ON, agentSchedules: { p1: rules, p2: rules } }).line,
    "1 route works · schedules set by agents in 2 projects",
  );
});

// ---- the secret: only whether one is stored ---------------------------------------------------------------------

test("a pill of the tiles and of the threads is one word of the calm lists; a thread that is as it should be has none, and nothing else on the three screens has one", () => {
  const words: readonly string[] = [
    ...["Active", "Needs a look", "Not set up", "At limit", "Not working", "Blocked", "Off"],
    ...["Busy", "Archived", "Checking", "Not checked"],
  ];
  const said = [
    ...phaseCases().flatMap(({ values, status }) => [
      message(values, { status }).pill,
      runs(values, undefined, status).pill,
    ]),
    ...LACKING.map(([, values, patch]) => message(values, patch).pill),
    ...[ON, { ...ON, stage2Enabled: false }].map((values) => message(values).pill),
    ...[TIDIED, { ...TIDIED, schedules: [] }].map((values) => runs(values).pill),
    ...[listOf([]), { state: "failed" } as const, { state: "reading" } as const].map((list) => runs(TIDIED, list).pill),
    ...(["reading", "failed"] as const).flatMap((document) => unreadTiles(document).map((tile) => tile.pill)),
    ...THREAD_STATES.flatMap((state) => threadLine({ ...THREAD, state }, NOW).pill?.word ?? []),
  ];
  assert.deepEqual(
    [...new Set(said)].filter((word) => !words.includes(word)),
    [],
  );
  assert.deepEqual(
    THREAD_STATES.filter((state) => threadLine({ ...THREAD, state }, NOW).pill === null),
    ["done"],
  );
  const drawn = ["messages", "runs", "threads"].map((screen) => {
    const file = `client/sb-${screen}-screen.tsx`;
    const nodes = nodesIn(parseSource(file, readFileSync(join(ROOT, file), "utf8")));
    const pieces = nodes.filter((node) => ts.isIdentifier(node) && /^[A-Z]\w*Pill$/.test(node.text));
    const given = nodes.filter((node) => ts.isPropertyAssignment(node) && printed(node.name) === "pill");
    return [...pieces, ...given].map(printed);
  });
  assert.deepEqual(drawn, [[], [], ["pill: line.pill"]]);
});

test("of the secret Settings say only whether one is stored, never the secret; Set… or Replace… opens the dialog", () => {
  const done = phaseView(ON, read(STATUS));
  assert.deepEqual(tokenView(read({ set: true, usable: true }), done), {
    line: "Stored; only its fingerprint is kept",
    action: "Replace…",
    writable: true,
  });
  assert.deepEqual(tokenView(read({ set: false, usable: true }), done), {
    line: "Not stored",
    action: "Set…",
    writable: true,
  });
  assert.deepEqual(tokenView(read({ set: false, usable: false }), done), {
    line: "The plugin's private folder can't be used; the plugin log says why",
    action: null,
    writable: true,
  });
  assert.deepEqual(tokenView({ state: "reading" }, done), { line: "Checking…", action: null, writable: true });
  assert.deepEqual(tokenView({ state: "failed" }, done), {
    line: "Whether one is stored can't be read right now",
    action: null,
    writable: true,
  });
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

test("a save drops from what is typed only what was written: a write that fails, one refused and one not run keep all of it, and a refused value stays typed", async () => {
  const doc = settingsSchema.parse({ activeIn: "agentbox" });
  const draft: Draft = { listenAddress: "127.0.0.1", listenPort: "99999", rateLimitPerHour: "30" };
  const saves = async (answer: string | null | undefined, on: Settings = doc) => {
    let written: Settings | null = null;
    const kept = await saveTyped(draft, LISTENER_FIELDS, async (change) => {
      const { values, problem } = change(on);
      if (answer === null) written = values;
      return problem === null ? answer : "refused";
    });
    return { kept, written };
  };
  const { kept, written } = await saves(null);
  assert.deepEqual(kept, { listenPort: "99999" });
  assert.deepEqual(written, { ...doc, listenAddress: "127.0.0.1", rateLimitPerHour: 30 });
  assert.deepEqual((await saves("Could not save the settings")).kept, draft);
  // Another write of the tab ran: this one was not.
  assert.deepEqual((await saves(undefined)).kept, draft);
  assert.deepEqual((await saves(null, { ...doc, activeIn: "not-here" })).kept, draft);
  // Only the fields asked for are written: what the form asks for is not Settings' to save.
  const rest = await saveTyped(draft, ["agentAddress", "rateLimitPerHour"], async (change) => {
    assert.deepEqual(change(doc).values, { ...doc, rateLimitPerHour: 30 });
    return null;
  });
  assert.deepEqual(rest, { listenAddress: "127.0.0.1", listenPort: "99999" });
});

test("lock: while the job is turned off a save writes nothing and says so in one sentence", () => {
  const draft = withEdit(NONE, SAVED, "listenPort", "9000");
  const inactive = { ...SAVED, activeIn: "not-here" as const };
  const result = saveDraft(inactive, draft, LISTENER_FIELDS);
  assert.equal(result.next, inactive);
  assert.deepEqual([result.saved, result.problem], [[], NOT_HERE]);
  assert.equal(wordedRefusal(result.problem, inactive, read(statusOf({ state: "inactive" }))), PHASE_TEXTS.lockedOff);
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
    const status = read(statusOf({ state }));
    const said = stringsIn([
      rowsOf(ON, { status }),
      wholeJobView(ON, status),
      messagesSwitchView(ON, status),
      checklist(ON, reads({ status })),
      message(ON, { status }),
    ]);
    assert.ok(said.length > 5, state);
    for (const text of said) assert.ok(!text.includes("Switchboard"), `${state}: ${text}`);
    const note = phaseView(ON, status).note;
    assert.ok(note !== null && !note.includes("Switchboard"), `${state}: ${JSON.stringify(note)}`);
  }
  const starting = read(statusOf({ state: "starting" }));
  assert.deepEqual(
    [
      phaseView(ON, starting).key,
      rowsOf(ON, { status: starting })[0]!.line?.state?.dot,
      wholeJobView(ON, starting).action,
    ],
    ["starting", "busy", "turn-off"],
  );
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
  assert.equal(stateOf(read(LISTENING)).word, null);
  // An answer from before the saved address and port were set: not the document's last word either.
  const before = { state: "not-listening" as const, reason: "missing" as const, code: null, text: "" };
  assert.deepEqual(items(ON, { listener: read(before) }).listener, ["checking", null]);
  assert.equal(listenerPollMs(ON, read(STATUS), before, 2), 2000);
});

test("MT2: an address the host does not have yet asks for it or another one, and says that the part goes on by itself; a job done meanwhile is read again, as it may change", () => {
  const missing = { ...OFF_LISTENER, reason: "bind-failed" as const, code: "EADDRNOTAVAIL" };
  const [row, ...others] = rowsOf(ON, { listener: read(missing) });
  assert.deepEqual(shown(row!), [
    "Connect the listen address or change it",
    "Starts within 2 seconds once this computer has it, such as by a tunnel",
    "Set…",
  ]);
  assert.deepEqual([row!.tone, row!.line?.state?.dot, others], ["warning", "busy", []]);
  const status = jobKnown({ state: "active", retrying: true }, false);
  assert.equal(phaseView(ON, status).key, "done");
  assert.equal(statusPollMs(read(ON), status, 2000), 2000);
  assert.equal(statusPollMs(read(ON), jobKnown({ state: "active" }, false), 2000), false);
});

test("MT2: a lasting difference (a bind the part does not try again, a refused address) ends the reading again once a second answer says the same, with what to do in its row", () => {
  for (const code of ["EACCES", "EAFNOSUPPORT"]) {
    const failed = {
      state: "not-listening" as const,
      reason: "bind-failed" as const,
      code,
      text: `Not listening: the address and port can't be used (${code})`,
    };
    assert.equal(listenerPollMs(ON, read(STATUS), failed, 1), 2000, code);
    assert.equal(listenerPollMs(ON, read(STATUS), failed, 2), false, code);
    assert.deepEqual(rowsOf(ON, { listener: read(failed) }).map(shown), [
      ["Set another listen address or port", "They can't be used now, for example because the port is taken", "Set…"],
    ]);
    assert.equal(routeStates(ON, reads({ listener: read(failed) }))[0]!.word, "Not working");
  }
  for (const reason of [
    "address",
    "port",
    "keys-refused",
    "store-refused",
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

test("MT2: after a failed read of the settings, which the part repeats by itself, the listener is read again until it receives, so an open tab does not stay at Not working", () => {
  const unread = { state: "not-listening" as const, reason: "settings-unread" as const, code: null, text: "" };
  for (const answers of [1, 2, 20]) assert.equal(listenerPollMs(ON, read(STATUS), unread, answers), 2000);
  assert.equal(routeStates(ON, reads({ listener: read(unread) }))[0]!.word, "Not working");
  assert.equal(listenerPollMs(ON, read(STATUS), LISTENING, 3), false);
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
        assert.equal(route.key === "working", fit === "matches");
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
  // The port in use, an address the host does not have yet, or a bind that failed without a code: the part tries it
  // again until it binds (`bindRetried`).
  for (const code of ["EADDRINUSE", "EADDRNOTAVAIL", null])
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
  assert.deepEqual(
    jsxIn(screen, "Section").map((e) => e.attributes.get("action")),
    ["readAgainHead(again)"],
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
        view.key === "reading" ? ["Checking", "Checking"] : ["Not checked", "Not checked"],
        label,
      );
    }
    // Its sentence says that the job is starting, so its pill doesn't say that something is missing.
    if (view.key === "starting") assert.deepEqual([...new Set(tiles.map((tile) => tile.pill))], ["Busy"], label);
    // Every surface reads its piece from the record: the tiles, Scheduled runs' notice and its lock, the token form.
    const runs = runsTile(values, listOf([ROW]), status, NOW);
    const messages = messagesTile(values, { ...READS, status, threads: read([]) });
    if (view.tiles !== null) {
      assert.deepEqual({ tone: runs.tone, pill: runs.pill, line: runs.line }, view.tiles.runs, label);
      assert.deepEqual({ tone: messages.tone, pill: messages.pill, line: messages.line }, view.tiles.messages, label);
    }
    const tab = runsView({ values, list: null, failed: null, now: NOW, zone: "UTC", status });
    // While the status is read the tab shows grey rows, and no sentence that would go away again.
    assert.deepEqual(
      [tab.phase, tab.active],
      [view.key === "reading" ? null : view.note, view.settingsWritable],
      label,
    );
    const token = tokenView(read({ set: false, usable: true }), view);
    assert.deepEqual([token.writable, token.line], [view.tokenWritable, view.tokenLocked ?? "Not stored"], label);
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

test("MT1: no surface speaks of Switchboard: Connections (list, map, pills, sheet), the whole job and the rows under the switch, the listener's line and every refused write, in every phase", () => {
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
    const things: Thing[] = [
      ...model.projects.map((p) => ({ kind: "project" as const, key: p.id })),
      ...(model.entries ?? []).map((e) => ({ kind: "service" as const, key: e.entry })),
      ...model.accounts.map((a) => ({ kind: "account" as const, key: a.name })),
    ];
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
      ["notices", noticesOf(model)],
      ["page", things.map((chosen) => focusView(model, { state: "reading" }, { ...FIRST, kind: chosen.kind, chosen }))],
      ["pills", model.routes],
      ["sheet", sheet],
      ["jobStatus", [messagesSwitchView(values, status), rowsOf(values, { status }), wholeJobView(values, status)]],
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

test("refused keys: their row says a restart does not help and the keys must be made anew, naming no Switchboard (docs/reference.md)", () => {
  const { title, line } = MESSAGES_TEXTS.check.job.keysRefused;
  assert.doesNotMatch(line, /then on again/);
  assert.match(line, /made anew/);
  assert.doesNotMatch(`${title} ${line}`, /Switchboard/);
});

test("a secret can be stored only where the server takes one, once Agentbox does the job; elsewhere locked with the phase's one sentence", () => {
  const token = (status: Known<JobRead>) => tokenView(read({ set: true, usable: true }), phaseView(ON, status));
  assert.deepEqual(
    [token(read(STATUS)).writable, token(read(STATUS)).line],
    [true, "Stored; only its fingerprint is kept"],
  );
  for (const [status, line] of [
    [read(statusOf({ state: "starting" })), "It can be stored once Agentbox does this job"],
    [read(statusOf({ state: "inactive" })), "It can be stored once Agentbox does this job"],
    [read(statusOf({ state: "keys-refused" })), "It can be stored once Agentbox does this job"],
    [{ state: "reading" as const }, "It can be stored once it is known where this job is"],
    [{ state: "failed" as const }, "It can be stored once it is known where this job is"],
  ] as const)
    assert.deepEqual([token(status).writable, token(status).line], [false, line], JSON.stringify(status));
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
  name === "project-messages.tsx";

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
  // The Connections files go by phaseView, through the change of a connection, the model, the sheet's view, the
  // listener's read and the route module.
  const views = client
    .filter((f) => isConnectionsFile(f.fileName.slice(CLIENT.length + 1)))
    .flatMap((f) => phaseUses(program, f, "sb-phase.ts:phaseView"));
  assert.deepEqual(views.sort(), [
    "connections-change.ts:deciding",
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
 * function) it calls that `file` declares itself or imports from another client file, followed there, however deep.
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
    if (ts.isFunctionDeclaration(statement) && statement.name && /^use[A-Z]/.test(statement.name.text))
      hooks.set(statement.name.text, { file, name: statement.name.text });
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

test("MT2: a secret stored in another app is seen here once that app saves the settings: whether one is stored is read again with every change of the document, as where the job is", () => {
  /** What the one `useQuery` that `name` holds is given. */
  const queryOf = (path: string, hook: string, name: string) => {
    const [query] = initializers(functionIn(path, hook), name);
    assert.ok(query !== undefined && ts.isCallExpression(query) && query.expression.getText() === "useQuery");
    return objectOf(query.arguments[0]);
  };
  for (const [query, key] of [
    [queryOf("client/sb-job-reads.ts", "useJobStatus", "query"), "SB_JOB_KEY"],
    [queryOf("client/sb-messages-reads.ts", "useMessagesReads", "token"), "SB_TOKEN_KEY"],
  ] as const) {
    assert.equal(query.get("queryKey"), `[...${key}, revision]`);
    // What was read before stands until the answer, so nothing jumps.
    assert.equal(query.get("placeholderData"), "(previous) => previous");
  }
});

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

/** The Messages tab's screen, read as the compiler does: what the view models give it, and what it does with a press. */
const SCREEN = "client/sb-messages-screen.tsx";
const screenSource = () => parseSource(SCREEN, readFileSync(join(ROOT, SCREEN), "utf8"));
/** Whether `node` is drawn in every state of `fn`: no condition, no loop and no early return stands around it. */
const always = (node: ts.Node, fn: ts.Node): boolean => {
  for (let at = node.parent; at !== fn; at = at.parent)
    if (ts.isConditionalExpression(at) || ts.isIfStatement(at) || ts.isBinaryExpression(at) || ts.isCallExpression(at))
      return false;
  return true;
};

test("MT2: an open point's button does what the point says, by its own label: its dialog, its tab, turning off or reading again; one that leads to a tab leads there as a whole row (F11)", () => {
  const tab = functionIn(SCREEN, "Messages");
  const [press] = initializers(tab, "press");
  const [row] = initializers(tab, "needRow");
  assert.ok(press !== undefined && row !== undefined);
  assert.deepEqual(nodesIn(press).filter(ts.isReturnStatement).map(printed), [
    "return setDialog(does.what);",
    "return nav.openTab(does.tab);",
    'return turnJob("job", "turn-off");',
    "return again.press();",
  ]);
  const code = printed(row);
  for (const said of ["label: button.label", "onPress: () => press(button.does)", "go: () => nav.openTab(does.tab)"])
    assert.ok(code.includes(said), said);
  // No tab is named there: the point says where.
  for (const part of [press, row])
    assert.deepEqual(
      nodesIn(part)
        .filter((n) => ts.isStringLiteral(n) && SETTINGS_TABS.some((t) => t.id === n.text))
        .map(printed),
      [],
    );
  // Whatever a point sets has its dialog.
  const opened = nodesIn(tab).flatMap((n) =>
    ts.isBinaryExpression(n) && printed(n.left) === "dialog" && ts.isStringLiteral(n.right) ? [n.right.text] : [],
  );
  const sets: Extract<NonNullable<NeedRow["button"]>["does"], { kind: "set" }>["what"][] = [
    "listen",
    "agents",
    "secret",
    "service",
  ];
  assert.deepEqual(opened, sets);
});

test("every dialog of the tab is left at any time: its Cancel closes it also while its write runs, and what that write answers then does nothing", async () => {
  const drawing = nodesIn(screenSource())
    .filter(ts.isFunctionDeclaration)
    .filter((fn) => jsxIn(fn, "Dialog").length > 0);
  const tab = functionIn(SCREEN, "Messages");
  assert.ok(drawing.length > 0);
  for (const fn of drawing) {
    const name = fn.name!.text;
    assert.deepEqual(
      ["Dialog", "DialogButtons"].map((tag) => jsxIn(fn, tag).map((e) => e.attributes.get("close"))),
      [["close"], ["close"]],
      name,
    );
    assert.ok(printed(fn).includes("useDialogWrite(close)"), name);
    assert.deepEqual(
      jsxIn(tab, name).map((e) => e.attributes.get("close")),
      ["() => setDialog(null)"],
      name,
    );
  }
  let answer: (ok: boolean) => void = () => assert.fail("nothing is written");
  const state = { busy: false, mounted: true };
  let closed = 0;
  const cancel = () => {
    closed++;
    state.mounted = false;
  };
  const sent = sendDialogWrite(
    state,
    () => {},
    cancel,
    () => new Promise((resolve) => (answer = resolve)),
    { then: () => assert.fail("the dialog is gone") },
  );
  cancel();
  answer(true);
  await sent;
  assert.equal(closed, 1);
});

test("the whole job's button is the last line of Settings, and Settings stands on the tab in every state of it, beside the form too", () => {
  const tab = functionIn(SCREEN, "Messages");
  const drawn = jsxIn(tab, "SettingsLines");
  assert.equal(drawn.length, 1);
  assert.ok(always(drawn[0]!.node, tab), "drawn under a condition");
  const [lines] = returnedJsx(functionIn(SCREEN, "SettingsLines"));
  const last = lines!.elements.at(-1)!;
  assert.equal(lines!.children.at(-1), "<SettingsRow>");
  assert.equal(last.attributes.get("label"), "T.job.label");
  assert.deepEqual(
    last.elements.map((e) => [e.tag, e.attributes.get("action"), e.attributes.get("disabled")]),
    [["WholeJobButton", "whole.action", "writing !== null"]],
  );
  // Only what the view model says keeps the button away, and it is no main one (grey).
  const button = functionIn(SCREEN, "WholeJobButton");
  assert.deepEqual(nodesIn(button).filter(ts.isIfStatement).map(printed), ["if (action === null) return null;"]);
  assert.deepEqual(
    jsxIn(button, "Button").map((e) => e.attributes.get("kind")),
    [undefined],
  );
});

test("while messages are on, the switch and what is open stand over the form but for what it asks for itself: a port another program holds is said there, and routes; while they are off, the form stands alone", () => {
  const unfinished: Settings = { ...ON, messagesService: null };
  const beside = (values: Settings, patch: Partial<MessagesReads> = {}) => besideForm(rowsOf(values, patch)).map(shown);
  assert.deepEqual(beside(unfinished), []);
  assert.deepEqual(beside(unfinished, { token: read({ set: false, usable: true }) }), []);
  assert.deepEqual(beside({ ...unfinished, listenPort: null }, { listener: read(OFF_LISTENER) }), []);
  assert.deepEqual(beside(unfinished, { status: read(statusOf({ state: "starting" })) }), [
    [
      "Free the listen port or set another",
      `Starts within ${PORT_RETRY_MS / 1000} seconds once the port is free`,
      "Set…",
    ],
  ]);
  const taken = read({ ...OFF_LISTENER, reason: "bind-failed" as const, code: "EADDRINUSE" });
  assert.deepEqual(beside(unfinished, { listener: taken }), POINTS["the port taken"]);
  assert.deepEqual(beside({ ...unfinished, pairs: [] }, { notes: read([]) }), POINTS["no route"]);
  // Where the job is stands there in every state, also while messages are off.
  for (const values of [unfinished, { ...unfinished, stage2Enabled: false }])
    assert.deepEqual(beside(values, { status: { state: "failed" } }), [
      ["Where this job is can't be read", "The plugin log says why", "Try Again"],
    ]);
  assert.deepEqual(beside({ ...unfinished, stage2Enabled: false, pairs: [] }, { listener: taken }), []);
  // The tab: one list over the form, whose own button is the only main one.
  const tab = functionIn(SCREEN, "Messages");
  assert.deepEqual(initializers(tab, "above").map(printed), [
    "[...(toggle.on ? [switchRow] : []), ...besideForm(needs).map(needRow)]",
  ]);
  const [form] = nodesIn(tab).filter(
    (n): n is ts.ConditionalExpression =>
      ts.isConditionalExpression(n) && printed(n.condition) === "missing" && jsxIn(n.whenTrue, "SetUpForm").length > 0,
  );
  assert.deepEqual(
    [form!.whenTrue, form!.whenFalse].map((side) =>
      jsxIn(side, "List").map((list) => [list.attributes.get("rows"), list.attributes.get("next")]),
    ),
    [[["above", undefined]], [["[switchRow, ...needs.map(needRow)]", "nextNeed(needs)"]]],
  );
});

test("Turn On says beforehand what it turns on, scheduled runs and threads too where the whole job is off; there Settings says that it turns on those alone", () => {
  const at = (values: Settings, status: Known<JobRead> = read(STATUS)) => turnOnLine(values, status);
  const off: Settings = { ...ON, stage2Enabled: false };
  assert.equal(at(off), "Checks all four, then turns messages on");
  assert.equal(at(ON), "Checks all four, then saves them; messages stay on");
  // Whatever the document keeps of the switch meanwhile.
  for (const values of [ON, off])
    assert.equal(
      at({ ...values, activeIn: "not-here" }, read(statusOf({ state: "inactive" }))),
      "Checks all four, then turns on messages, scheduled runs and threads",
    );
  const line = (values: Settings, given: { unsaved: boolean; form: boolean }, status = read(STATUS)) =>
    settingsLine(values, status, given);
  const all = "Address, port, secret, service and push language";
  const rest = "Address for agents, requests per hour and push language";
  assert.deepEqual(line(ON, { unsaved: false, form: false }), { text: all });
  assert.deepEqual(line(off, { unsaved: false, form: true }), { text: rest });
  assert.deepEqual(line(off, { unsaved: true, form: true }), { look: "Not saved yet", text: rest });
  const away: Settings = { ...ON, activeIn: "not-here" };
  for (const form of [true, false])
    assert.deepEqual(line(away, { unsaved: false, form }, read(statusOf({ state: "inactive" }))), {
      look: "Scheduled runs and threads are off; turn them on here",
    });
  // The tab takes both from there, as they are.
  assert.deepEqual(
    jsxIn(functionIn(SCREEN, "SetUpForm"), "SettingsRow")
      .filter((row) => row.attributes.get("key") === '"turn-on"')
      .map((row) => row.attributes.get("label")),
    ["turnOnLine(values, reads.status)"],
  );
  assert.ok(
    printed(functionIn(SCREEN, "Messages")).includes(
      "line: settingsLine(values, reads.status, { unsaved: unsaved.length > 0, form: missing })",
    ),
  );
});

test("the form asks for exactly what messages can't do without, each with what is wrong with it at its own field, and has one main button", () => {
  assert.deepEqual(TURN_ON_FIELDS, [...SET_FIELDS.listen, "secret", "messagesService"]);
  const form = functionIn(SCREEN, "SetUpForm");
  const card = returnedJsx(form)[0]!;
  assert.deepEqual(
    jsxIn(card.node).flatMap((e) => (e.attributes.has("key") ? [e.attributes.get("key")] : [])),
    ['"lead"', '"secret"', '"service"', '"service"', '"turn-on"'],
  );
  assert.ok(card.children.includes("{SET_FIELDS.listen.map(typed)}"));
  const errorOf = (tag: string, key: string) =>
    jsxIn(form, tag)
      .filter((e) => e.attributes.get("key") === key)
      .map((e) => e.attributes.get("problem") ?? e.attributes.get("error"));
  assert.deepEqual(errorOf("ValueRow", "field"), ["said(field)"]);
  assert.deepEqual(errorOf("ValueRow", '"secret"'), ['said("secret")']);
  assert.deepEqual(errorOf("SettingsSelect", '"service"'), ['said("messagesService")']);
  assert.deepEqual(errorOf("SettingsRow", '"service"'), ['said("messagesService")']);
  assert.deepEqual(errorOf("SettingsRow", '"turn-on"'), ["refused?.field === null ? refused.said : null"]);
  assert.deepEqual(
    jsxIn(form, "Button").flatMap((e) => (e.attributes.has("kind") ? [e.attributes.get("label")] : [])),
    ["F.button"],
  );
  // The press hands over what the form holds and the one call that sends the secret; the check and the order of the
  // writes are not the screen's (`turnOnMessages`).
  const [submit] = initializers(form, "submit");
  assert.deepEqual(
    nodesIn(submit!)
      .filter((n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "turnOn")
      .map(printed),
    ["turnOn(form, secret.send)"],
  );
  // The form or the switch's list, by what is missing; the switch over the form: the test of what stands beside it.
  const tab = functionIn(SCREEN, "Messages");
  const [drawn] = jsxIn(tab, "SetUpForm");
  const branches = nodesIn(tab).filter(
    (n): n is ts.ConditionalExpression =>
      ts.isConditionalExpression(n) && printed(n.condition) === "missing" && jsxIn(n.whenTrue, "SetUpForm").length > 0,
  );
  assert.equal(branches.length, 1);
  assert.ok(nodesIn(branches[0]!.whenTrue).includes(drawn!.node));
  assert.ok(printed(branches[0]!.whenFalse).includes("switchRow"));
});

test("what is typed in Settings stays while its row is closed, and the row says that it is not saved; the save line stands there only then, and why a save failed goes with the next edit or the discard", () => {
  // What a row opens is gone while it is closed: nothing typed may be kept there.
  const lines = functionIn(SCREEN, "SettingsLines");
  const calls = nodesIn(lines).flatMap((n) => (ts.isCallExpression(n) ? [printed(n.expression)] : []));
  assert.deepEqual(
    calls.filter((name) => /^use[A-Z]/.test(name)),
    [],
  );
  const tab = functionIn(SCREEN, "Messages");
  assert.deepEqual(
    jsxIn(tab, "SettingsLines").map((e) => e.attributes.get("draft")),
    ["draft"],
  );
  const [save, ...others] = jsxIn(lines, "SaveLine");
  const drawnWhen = nodesIn(lines).filter(
    (n): n is ts.ConditionalExpression => ts.isConditionalExpression(n) && nodesIn(n.whenFalse).includes(save!.node),
  );
  assert.deepEqual(
    [others, drawnWhen.map((n) => [printed(n.condition), printed(n.whenTrue)])],
    [[], [["unsaved.length === 0", "null"]]],
  );
  const [typed] = initializers(tab, "typeIn");
  assert.ok(typed !== undefined && printed(typed).includes('setFailed((now) => (now?.at === "fields" ? null : now))'));
  const [given] = jsxIn(tab, "SettingsLines");
  assert.deepEqual(
    ["onType", "onDiscard"].map((name) => given!.attributes.get(name)),
    [
      "(field, text) => typeIn((now) => withEdit(now, values, field, text))",
      "() => typeIn((now) => afterDiscard(now, fields))",
    ],
  );
});

test("what became of a write stands where it was asked for, never in a toast; the secret's text leaves its field only in its own call", () => {
  const source = screenSource();
  const named = nodesIn(source).flatMap((n) => (ts.isIdentifier(n) ? [n.text] : []));
  assert.ok(!named.includes("useToast"));
  // Each place a write can be asked for shows why it failed; the form and a dialog hold their own sentence.
  const place = nodesIn(source).find(
    (n): n is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(n) && n.name.text === "Place",
  );
  const places = nodesIn(place!).flatMap((n) => (ts.isStringLiteral(n) ? [n.text] : []));
  const shown = nodesIn(source).flatMap((n) =>
    ts.isCallExpression(n) &&
    ["failedAt", "notesAt"].includes(printed(n.expression)) &&
    ts.isStringLiteral(n.arguments[0]!)
      ? [n.arguments[0].text]
      : [],
  );
  assert.deepEqual(
    places.filter((at) => !shown.includes(at)),
    ["form", "dialog"],
  );
  // The secret: one call, made in one function, and a form that knows only whether one is typed.
  const rpcs = nodesIn(source).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "useRpc");
  assert.deepEqual(
    rpcs.map((n) => [printed(n), holderOf(n)]),
    [["useRpc(setTokenRpc)", "useSecretField"]],
  );
  const [form] = initializers(functionIn(SCREEN, "SetUpForm"), "form");
  assert.deepEqual(
    [...objectOf(form)],
    [
      ["listenAddress", 'shownText(entered.draft, under, "listenAddress")'],
      ["listenPort", 'shownText(entered.draft, under, "listenPort")'],
      ["secretTyped", "secret.filled"],
      ["messagesService", "entered.service ?? values.messagesService"],
    ],
  );
});

test("B301: the form offers each host a port, the same on every device and after a reload, until one is saved; one saved elsewhere goes before it, one emptied stays empty, and nothing of it is an edit", () => {
  // Made from the host's ID alone, so a reload and another device show the one the service in Infisical names.
  assert.equal(offeredPort("srv_example-a"), 26634);
  assert.equal(offeredPort("srv_example-b"), 26635);
  const offered = Array.from({ length: 300 }, (_, i) => offeredPort(`srv_${i}`));
  assert.ok(offered.every((port) => Number.isInteger(port) && port >= 20_000 && port < 27_000));
  assert.ok(new Set(offered).size > 200, "hosts get ports of their own");

  const lowest = 20_000;
  assert.equal(problemOf("listenPort", String(lowest)), null);
  const none = settingsSchema.parse({ listenPort: null });
  const under = withOffer(none, lowest);
  assert.equal(shownText({}, under, "listenPort"), "20000");
  assert.equal(shownText(withEdit({}, under, "listenPort", ""), under, "listenPort"), "");
  assert.deepEqual(withEdit({}, under, "listenPort", "20000"), {}, "the offer typed again is no edit");
  const saved = settingsSchema.parse({ listenPort: 8080 });
  assert.equal(withOffer(saved, lowest), saved);
  const [base] = initializers(functionIn(SCREEN, "SetUpForm"), "under");
  assert.equal(printed(base!), "withOffer(values, offeredPort(hostId))");
});

test("B301: Generate makes a secret of 64 hex digits, new each time, which only its own component shows and copies, in the field's place until it is cleared", () => {
  const made = [newSecret(), newSecret()];
  for (const secret of made) assert.match(secret, /^[0-9a-f]{64}$/);
  assert.notEqual(made[0], made[1]);

  const maker = functionIn("client/sb-secret.tsx", "SecretMaker");
  const uses = nodesIn(maker).flatMap((n) =>
    ts.isPropertyAccessExpression(n) && printed(n) === "secret.current" ? [printed(n.parent)] : [],
  );
  assert.deepEqual(uses, [
    "copy(secret.current, T.copied, T.notCopied)",
    "secret.current = newSecret()",
    "onMade(secret.current)",
    'secret.current = ""',
    "{secret.current}",
  ]);
  const users = sourcesIn(["client"]).filter(([, code]) => /from "\.\/sb-secret"/.test(code));
  assert.deepEqual(
    users.map(([file]) => file),
    [SCREEN],
  );
});

test("no text of Messages, Scheduled runs and Threads sends anyone to Advanced, which is gone", () => {
  const files = sourcesIn(["client"]).filter(([file]) => /^client\/sb-(messages|runs|threads|phase|job)/.test(file));
  assert.ok(files.length >= 9);
  const says = files.flatMap(([file, code]) =>
    nodesIn(parseSource(file, code)).flatMap((n) =>
      (ts.isStringLiteralLike(n) || ts.isTemplateLiteralToken(n) || ts.isJsxText(n)) && /\badvanced\b/i.test(n.text)
        ? [`${file}: ${n.text}`]
        : [],
    ),
  );
  assert.deepEqual(says, []);
  assert.doesNotMatch(readFileSync(join(ROOT, "docs/messages.md"), "utf8"), /\*Advanced\*/);
});

test("the numbers in the tab's and the listener's texts come from their constants: the port bounds, the rate limit and its default, the port retry", () => {
  const retry = `within ${PORT_RETRY_MS / 1000} seconds`;
  const { line } = MESSAGES_TEXTS.check.listener.starting;
  assert.ok(line.includes(retry), line);
  assert.equal(settingsSchema.parse({}).rateLimitPerHour, RATE_LIMIT_DEFAULT);
  assert.equal(
    MESSAGES_TEXTS.fields.rateLimitPerHour.hint,
    `Per project, refused ones included; ${RATE_LIMIT_DEFAULT} by default`,
  );
  assert.equal(MESSAGES_TEXTS.fields.rateLimitPerHour.placeholder, `e.g. ${RATE_LIMIT_DEFAULT}`);
  assert.equal(problemOf("rateLimitPerHour", String(RATE_LIMIT_MAX)), null);
  assert.equal(problemOf("rateLimitPerHour", String(RATE_LIMIT_MAX + 1)), `A whole number from 1 to ${RATE_LIMIT_MAX}`);
  assert.equal(problemOf("listenPort", String(LISTEN_PORT_MAX)), null);
  assert.equal(
    problemOf("listenPort", String(LISTEN_PORT_MAX + 1)),
    `A whole number from 1 to ${LISTEN_PORT_MAX}, or empty`,
  );
  assert.equal(
    listenProblems({ listenAddress: "127.0.0.1", listenPort: String(LISTEN_PORT_MAX + 1) }).listenPort,
    `A whole number from 1 to ${LISTEN_PORT_MAX}`,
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
  const stored = { token: read({ set: true, usable: true }), services: READS.services };
  const none = { ...stored, token: read({ set: false, usable: true }) };
  assert.deepEqual(turnOnProblems(FORM, none), {});
  assert.deepEqual(turnOnProblems({ ...FORM, secretTyped: false }, stored), {});
  const empty = { listenAddress: " ", listenPort: "", secretTyped: false, messagesService: null };
  assert.deepEqual(turnOnProblems(empty, none), {
    listenAddress: "One IP address of this computer, never 0.0.0.0",
    listenPort: "A whole number from 1 to 65535",
    secret: "Type the secret Agent Vault adds to every request",
    messagesService: "Choose the service through which agents send messages",
  });
  assert.deepEqual(Object.keys(turnOnProblems(empty, none)), TURN_ON_FIELDS, "exactly the four fields, in their order");
  for (const listenPort of ["0", "65536", "80.5", "x"])
    assert.deepEqual(Object.keys(turnOnProblems({ ...FORM, listenPort }, none)), ["listenPort"], listenPort);
  // A secret that can't be told to be stored has to be typed.
  for (const token of [{ state: "reading" }, { state: "failed" }, read({ set: true, usable: false })] as const)
    assert.deepEqual(Object.keys(turnOnProblems({ ...FORM, secretTyped: false }, { ...stored, token })), ["secret"]);
});

test("the service comes from Agent Vault's list: one that is gone, or no list at all, keeps messages off, and the field says why", () => {
  const said = "Agent Vault isn't connected yet; its services show here once it is";
  const problems = (services: Known<readonly string[]>, messagesService: string | null = "messages") =>
    turnOnProblems({ ...FORM, messagesService }, { token: READS.token, services });
  assert.deepEqual(problems(read(["messages"])), {});
  assert.deepEqual(problems(read(["github"])), {
    messagesService: "messages isn't among Agent Vault's services anymore",
  });
  const answer = {
    services: [],
    fetchedAt: null,
    error: null,
    failure: null,
    waiting: false,
    configProblems: [],
    hostId: "srv",
  };
  const catalog = (patch: Partial<CatalogResult>) => serviceNames(read({ ...answer, ...patch }));
  // Not connected: the field says so, with a service saved before as without one, and the row for one saved before too.
  const apart = catalog({ configProblems: ["Set the proxy URL"] });
  assert.deepEqual(apart, { state: "failed", error: said });
  for (const name of ["messages", null]) assert.deepEqual(problems(apart, name), { messagesService: said });
  assert.deepEqual(rowsOf(ON, { services: apart }).map(shown), [
    ["The messages service can't be checked", said, "Open in Agent Vault"],
  ]);
  const unread = catalog({ error: "Infisical did not answer" });
  assert.deepEqual(problems(unread), { messagesService: "Agent Vault's service list can't be read right now" });
  const nothing = catalog({ fetchedAt: "2026-12-05T10:00:00.000Z" });
  assert.deepEqual(problems(nothing, null), { messagesService: "Agent Vault has no services yet" });
  // With nothing to choose from the row leads to Agent Vault, not to an empty dialog.
  assert.deepEqual(rowsOf(ON, { services: nothing })[0]!.button?.label, "Open in Agent Vault");
  const listed: CatalogService = {
    name: "messages",
    type: "http",
    description: null,
    hostPattern: null,
    allowedMethods: null,
    allowedPathPrefixes: null,
    bundles: [],
  };
  assert.deepEqual(
    [catalog({}), noServices(catalog({})), serviceNames(read({ ...answer, fetchedAt: "x", services: [listed] }))],
    [{ state: "reading" }, null, read(["messages"])],
  );
});

test("the form takes a listen address exactly where the listener does: one IP address, no name, none that stands for every interface", () => {
  const takes = (listenAddress: string) =>
    listenProblems({ listenAddress, listenPort: "8787" }).listenAddress === undefined;
  for (const address of ["127.0.0.1", "192.0.2.10", "::1", "2001:db8::1", "::ffff:127.0.0.1", " 192.0.2.10 "])
    assert.ok(takes(address), address);
  for (const address of [
    ...["", " ", "0.0.0.0", "::", "0:0:0:0:0:0:0:0", "::ffff:0.0.0.0", "localhost", "example.com", "300.1.1.1"],
    ...["127.1", "127.0.0.01", "1:2:3", ":::1", "1::2::3", "http://127.0.0.1", "[::1]", "::1]/x[", "192.0.2.10:80"],
  ])
    assert.ok(!takes(address), address);
  // As the server says it, for anything typed; an address with a zone aside, which no agent could send to.
  const typed = fc.oneof(
    fc.ipV4(),
    fc.ipV6(),
    fc.string({ maxLength: 20 }),
    fc.string({ unit: fc.constantFrom("0", "1", "f", ":", "::", ".", "255", "0.0.0.0"), maxLength: 12 }),
  );
  fc.assert(
    fc.property(typed, (address) => {
      if (address.includes("%")) return;
      assert.equal(takes(address), typeof listenTarget(address.trim(), 8787) === "object", address);
    }),
    params,
  );
});

test("the dialogs of an open point name what keeps them from saving at its field: listening takes both an address and a port, the address for agents may be empty", () => {
  const doc = settingsSchema.parse({ activeIn: "agentbox", listenAddress: "127.0.0.1", listenPort: 8787 });
  const { listenAddress, listenPort } = MESSAGES_TEXTS.turnOn.missing;
  assert.deepEqual(setProblems("listen", {}, doc), {});
  assert.deepEqual(setProblems("listen", { listenAddress: "0.0.0.0", listenPort: "" }, doc), {
    listenAddress,
    listenPort,
  });
  assert.deepEqual(setProblems("listen", { agentAddress: "nowhere" }, doc), {}, "not a field of this dialog");
  assert.deepEqual(setProblems("agents", { agentAddress: "" }, doc), {});
  assert.deepEqual(Object.keys(setProblems("agents", { agentAddress: "nowhere", listenPort: "" }, doc)), [
    "agentAddress",
  ]);
  // Every field that is wrong is one the dialog shows.
  for (const what of ["listen", "agents"] as const)
    for (const field of Object.keys(setProblems(what, { listenAddress: "x", listenPort: "x", agentAddress: "x" }, doc)))
      assert.ok(
        SET_FIELDS[what].some((shown) => shown === field),
        `${what}: ${field}`,
      );
});

test("the main button is the first row's that asks for something to be set, never one that reads again or turns off", () => {
  const row = (key: string, does: NonNullable<NeedRow["button"]>["does"] | null): NeedRow => ({
    key,
    tone: null,
    title: key,
    line: null,
    button: does === null ? null : { label: key, does },
    inForm: false,
    facts: null,
  });
  const again = row("again", { kind: "again" });
  const off = row("off", { kind: "turn-off" });
  const set = row("set", { kind: "set", what: "listen" });
  const tab = row("tab", { kind: "tab", tab: "connections" });
  assert.equal(nextNeed([again, off, row("works", null)]), null);
  assert.equal(nextNeed([again, tab, set]), "tab");
  assert.equal(nextNeed([off, set, tab]), "set");
});

/** The job's status under which the part is known to take no secret yet: another program holds the listen port. */
const PORT_HELD = { ...READS, status: read(statusOf({ state: "starting" })) };
/** Every other one: only the part itself knows whether it takes a secret then, but for the first, under which it does. */
const NOT_HELD: readonly MessagesReads[] = [
  READS,
  { ...READS, status: read(statusOf({ state: "keys-refused" })) },
  { ...READS, status: { state: "reading" } },
  { ...READS, status: { state: "failed" } },
];

test("Turn On writes all fields and turns messages on, the secret in its own call before the switch, never in the document", async () => {
  // One write; two only where the part takes a secret after the first, which takes the job again where it was off.
  for (const [activeIn, reads, writes] of [
    ...NOT_HELD.flatMap((under) => [[null, under, 1] as const, ["agentbox", under, 1] as const]),
    ["not-here", READS, 2],
    ["agentbox", PORT_HELD, 2],
  ] as const) {
    const start = settingsSchema.parse({ activeIn });
    const doc = savedDocs(start);
    const secret = "typed-secret-value";
    const sent: { secret: string; on: boolean }[] = [];
    const answer = await turnOnMessages(start, FORM, reads, doc.write, () => {
      sent.push({ secret, on: doc.docs.at(-1)!.stage2Enabled });
      return Promise.resolve(null);
    });
    assert.equal(answer, null);
    assert.deepEqual(sent, [{ secret, on: false }]);
    assert.equal(doc.docs.length, 1 + writes, `${activeIn}`);
    assert.deepEqual(doc.docs.at(-1), {
      ...start,
      // Turned on where it was turned off; where the job is stays unset on a new host (MT6).
      activeIn: activeIn === null ? null : "agentbox",
      listenAddress: "127.0.0.1",
      listenPort: 8787,
      messagesService: "messages",
      stage2Enabled: true,
    });
    assert.ok(!JSON.stringify(doc.docs).includes(secret));
  }
});

test("a secret that can't be stored changes nothing and says so at its field, whatever the job's status, also while it is read or can't be read; where the part takes one only after a write, that write leaves the switch as it is, off where the whole job was", async () => {
  for (const [activeIn, stage2Enabled, reads, switches] of [
    ...NOT_HELD.flatMap((under) => [[null, false, under, []] as const, ["agentbox", true, under, []] as const]),
    ["agentbox", true, PORT_HELD, [true]],
    ["agentbox", false, PORT_HELD, [false]],
    // Whatever the document keeps of the switch meanwhile.
    ["not-here", true, READS, [false]],
  ] as const) {
    const start = settingsSchema.parse({ activeIn, stage2Enabled });
    const doc = savedDocs(start);
    const answer = await turnOnMessages(start, FORM, reads, doc.write, () => Promise.resolve("not stored"));
    assert.deepEqual(answer, { field: "secret", said: "not stored" });
    assert.deepEqual(
      doc.docs.slice(1).map((saved) => saved.stage2Enabled),
      switches,
      `${activeIn}, ${JSON.stringify(reads.status)}`,
    );
  }
});

test("a write that fails is said at the button and turns nothing on; the one before the secret sends none, and a stored secret needs one write alone", async () => {
  for (const [reads, secrets] of [
    [READS, 1],
    [PORT_HELD, 0],
  ] as const) {
    let sent = 0;
    const failed = await turnOnMessages(
      settingsSchema.parse({}),
      FORM,
      reads,
      () => Promise.resolve("not saved"),
      () => {
        sent += 1;
        return Promise.resolve(null);
      },
    );
    assert.deepEqual([failed, sent], [{ field: null, said: "not saved" }, secrets]);
  }
  const none = () => assert.fail("no secret is typed, so none is sent");
  for (const activeIn of [null, "not-here"] as const) {
    const start = settingsSchema.parse({ activeIn });
    const doc = savedDocs(start);
    assert.equal(await turnOnMessages(start, { ...FORM, secretTyped: false }, READS, doc.write, none), null);
    assert.deepEqual([doc.docs.length, doc.docs[1]!.stage2Enabled], [2, true]);
  }
});

test("where the part takes a secret Turn On ends also when the tab is left while it runs: its one write needs no document the tab would have to read again", async () => {
  const start = settingsSchema.parse({ activeIn: "agentbox" });
  // A tab that is gone keeps the document it was last drawn with; Paseo refuses a write of one that has changed since.
  let saved = start;
  const write = (change: (doc: Settings) => MessagesChange): Promise<string | null> => {
    if (saved !== start) return Promise.resolve("not saved");
    saved = change(start).values;
    return Promise.resolve(null);
  };
  for (const reads of NOT_HELD) {
    saved = start;
    assert.equal(await turnOnMessages(start, FORM, reads, write, () => Promise.resolve(null)), null);
    assert.deepEqual([saved.stage2Enabled, saved.listenPort, saved.messagesService], [true, 8787, "messages"]);
  }
});

test("the write that turns messages on holds all the form asks for, so what another app cleared while the secret was stored is not missing; a job turned off meanwhile stays off", async () => {
  for (const reads of [READS, PORT_HELD])
    for (const [meanwhile, end, on] of [
      [{ messagesService: null, listenPort: null }, null, true],
      [{ activeIn: "not-here" }, { field: null, said: "not here" }, false],
    ] as const) {
      const start = settingsSchema.parse({ activeIn: "agentbox" });
      const doc = savedDocs(start);
      const answer = await turnOnMessages(start, FORM, reads, doc.write, () => {
        doc.docs.push({ ...doc.docs.at(-1)!, ...meanwhile });
        return Promise.resolve(null);
      });
      assert.deepEqual(answer, end);
      const last = doc.docs.at(-1)!;
      assert.deepEqual([last.stage2Enabled, last.activeIn], [on, on ? "agentbox" : "not-here"]);
      if (on) assert.deepEqual([last.listenPort, last.messagesService], [8787, "messages"]);
    }
  // Also where it was turned off between what the press saw and its first write.
  for (const [form, reads] of [
    [{ ...FORM, secretTyped: false }, READS],
    [FORM, PORT_HELD],
  ] as const) {
    const start = settingsSchema.parse({ activeIn: "agentbox" });
    const doc = savedDocs({ ...start, activeIn: "not-here" });
    const none = () => assert.fail("the write before it was refused");
    assert.deepEqual(await turnOnMessages(start, form, reads, doc.write, none), { field: null, said: "not here" });
    assert.equal(doc.docs.length, 1);
  }
});

test("either all of it is written and messages are on, or what keeps them off is named and nothing is switched on: for any typed form, saved document, job status and answer of the secret's call", async () => {
  const word = fc.constantFrom("", "127.0.0.1", "192.0.2.10", "0.0.0.0", "nowhere", "::1");
  const port = fc.constantFrom("", "0", "1", "8787", "65535", "70000", "x");
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        listenAddress: word,
        listenPort: port,
        secretTyped: fc.boolean(),
        messagesService: fc.constantFrom(null, "messages", "gone"),
      }),
      fc.constantFrom<Settings["activeIn"]>(null, "not-here", "agentbox"),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom(...NOT_HELD, PORT_HELD),
      async (form, activeIn, stage2Enabled, set, stores, under) => {
        const reads = { ...under, token: read({ set, usable: true }) };
        const start = settingsSchema.parse({ activeIn, stage2Enabled });
        const doc = savedDocs(start);
        let sent = 0;
        const end = await turnOnMessages(start, form, reads, doc.write, () => {
          sent += 1;
          return Promise.resolve(stores ? null : "not stored");
        });
        const last = doc.docs.at(-1)!;
        const [wrong] = Object.entries(turnOnProblems(form, reads));
        // Something is wrong: it is named at its field, nothing is written and no secret is sent.
        if (wrong !== undefined) {
          assert.deepEqual([end, doc.docs.length, sent], [{ field: wrong[0], said: wrong[1] }, 1, 0]);
          return;
        }
        assert.equal(sent, form.secretTyped ? 1 : 0);
        const refused = form.secretTyped && !stores;
        assert.deepEqual(end, refused ? { field: "secret", said: "not stored" } : null);
        assert.equal(last.stage2Enabled, !refused || (stage2Enabled && activeIn !== "not-here"));
        // Refused, but where the fields had to go first: the document is as it was. Else all the form holds is in it.
        if (refused && under !== PORT_HELD && activeIn !== "not-here") {
          assert.deepEqual(doc.docs, [start]);
          return;
        }
        assert.deepEqual(
          [last.listenAddress, last.listenPort, last.messagesService],
          [form.listenAddress, Number(form.listenPort), form.messagesService],
        );
        assert.notEqual(last.activeIn, "not-here");
      },
    ),
    // One typed form in fourteen is right: enough runs to refuse the secret of a right one under every status.
    { ...params, numRuns: params.numRuns * 10 },
  );
});

test("the call that stores the secret is made once, and only one that answers counts as stored: one that fails is said in the server's words, else in the plugin's", async () => {
  let calls = 0;
  const asked = (answer: () => Promise<{ set: true }>) => whyNotStored(() => ((calls += 1), answer()));
  assert.equal(await asked(() => Promise.resolve({ set: true })), null);
  assert.equal(await asked(() => Promise.reject(new Error("The server says why."))), "The server says why.");
  // Whatever else is thrown never reaches a text: it may hold anything.
  for (const thrown of ["typed-secret-value", { token: "typed-secret-value" }, undefined] as unknown[])
    assert.equal(await asked(() => Promise.reject(thrown as Error)), MESSAGES_TEXTS.token.notStored);
  assert.equal(calls, 5);
  // The form and the dialog send it the one way, and neither takes a failed call as stored.
  const [send, ...others] = nodesIn(functionIn(SCREEN, "useSecretField")).filter(
    (n): n is ts.PropertyAssignment => ts.isPropertyAssignment(n) && n.name.getText() === "send",
  );
  assert.deepEqual(
    [printed(send!.initializer).replace(/\s+/g, " "), others],
    ["() => { const token = typed.current; return whyNotStored(() => setToken({ token })); }", []],
  );
  const [storing] = initializers(functionIn(SCREEN, "Messages"), "storeSecret");
  assert.deepEqual(
    nodesIn(storing!).flatMap((n) => (ts.isVariableDeclaration(n) || ts.isReturnStatement(n) ? [printed(n)] : [])),
    ["said = await send()", "return said;"],
  );
  const [press] = initializers(functionIn(SCREEN, "SecretDialog"), "press");
  assert.deepEqual(
    nodesIn(press!).flatMap((n) => (ts.isVariableDeclaration(n) || ts.isReturnStatement(n) ? [printed(n)] : [])),
    [
      "return setError(MESSAGES_TEXTS.turnOn.missing.secret);",
      "said = await store(secret.send)",
      "return said === null;",
    ],
  );
});

test("what is typed and chosen in the form stays while the tab is closed, as the form itself leads to Agent Vault: per host, until messages are on, and never the secret", () => {
  const entered = { draft: { listenAddress: "127.0.0.1", listenPort: "87" }, service: "messages" };
  assert.deepEqual(typedOn("host-a"), { draft: {}, service: null });
  keepTyped("host-a", entered);
  assert.deepEqual([typedOn("host-a"), typedOn("host-b")], [entered, { draft: {}, service: null }]);
  keepTyped("host-a", null);
  assert.deepEqual(typedOn("host-a"), { draft: {}, service: null });
  // The form starts from it, keeps every edit, and forgets all of it only once messages are on.
  const form = functionIn(SCREEN, "SetUpForm");
  assert.deepEqual(
    nodesIn(form).flatMap((n) =>
      ts.isVariableDeclaration(n) && printed(n.name) === "[entered, setEntered]" ? [printed(n.initializer!)] : [],
    ),
    ["useState(() => typedOn(hostId))"],
  );
  const kept = nodesIn(form).filter(
    (n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "keepTyped",
  );
  assert.deepEqual(kept.map(printed), ["keepTyped(hostId, entered)", "keepTyped(hostId, null)"]);
  const [effect] = nodesIn(form).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "useEffect");
  assert.equal(printed(effect!).replace(/\s+/g, " "), "useEffect(() => keepTyped(hostId, entered), [hostId, entered])");
  const over = nodesIn(form).filter(
    (n): n is ts.IfStatement => ts.isIfStatement(n) && nodesIn(n.thenStatement).includes(kept[1]!),
  );
  assert.deepEqual(
    over.map((n) => printed(n.expression)),
    ["refusal === null"],
  );
  assert.deepEqual(
    jsxIn(functionIn(SCREEN, "Messages"), "SetUpForm").map((e) => e.attributes.get("hostId")),
    ["host.id"],
  );
});

test("the switch turns messages on and off, and where the whole job is off it turns that on too; where the job is stays unset on a new host", () => {
  const off: Settings = { ...ON, stage2Enabled: false };
  assert.deepEqual(switchMessages(off, true), { values: ON, problem: null });
  assert.deepEqual(switchMessages(ON, false), { values: off, problem: null });
  assert.deepEqual(switchMessages({ ...off, activeIn: "not-here" }, true), { values: ON, problem: null });
  assert.deepEqual(switchMessages({ ...off, activeIn: null }, true), {
    values: { ...ON, activeIn: null },
    problem: null,
  });
  // Switching off never turns the job on: it is refused where that is off already.
  const away: Settings = { ...ON, activeIn: "not-here" };
  assert.deepEqual(switchMessages(away, false), { values: away, problem: NOT_HERE });
  // The whole job's button leaves the switch, and everything else, as it was.
  assert.deepEqual(switchJob(ON, "turn-off"), { values: away, problem: null });
  assert.deepEqual(switchJob(away, "turn-on"), { values: ON, problem: null });
  assert.deepEqual(switchJob({ ...away, stage2Enabled: false }, "turn-on"), { values: off, problem: null });
});
