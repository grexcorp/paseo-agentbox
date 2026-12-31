import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import { keptOn, projectWrite } from "../client/box-kept";
import { connectionsModel, modelRoutes, type Inputs } from "../client/connections-model";
import { SETTINGS_TEXTS, updateChanged } from "../client/settings-update";
import {
  addServiceWorded,
  agentOptions,
  askedAbout,
  defaultAgent,
  leftOf,
  limitValue,
  messagesSays,
  removedLines,
  removedProjects,
  withoutAddresses,
  removeWaits,
  schedulesSays,
  sheetView,
  tickPress,
  toldSays,
  type AgentSchedulesAnswer,
  type SheetInputs,
  type SheetView,
} from "../client/connections-sheet-view";
import { CONNECTION_TEXTS, thought } from "../client/connections-texts";
import type { ListRow, RowAction } from "../client/list";
import { dayClock } from "../client/clock";
import { PHASE_TEXTS, phaseWorded } from "../client/sb-phase";
import { ROUTE_TEXTS } from "../client/sb-routes";
import { loaded, type Known } from "../client/known";
import { INSTRUCTIONS_NONE, type AgentScheduleRow, type Lists } from "../shared/switchboard/rpc";
import {
  AGENT_SCHEDULE_DEFAULTS,
  agentScheduleRules,
  MAX_APPROVED,
  MAX_LIST,
  pairRule,
  ROUTE_WRITE_TEXTS,
  removeRoute,
  setAgentScheduleRules,
  setRoute,
  setSameProject,
  settingsSchema as messagesSchema,
  unapproving,
  type MessagesChange,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import { MAX_ENTRIES, MAX_PROJECTS } from "../shared/settings";
import { tabProjectsOf } from "../client/tab-projects";
import type { ProjectRef } from "@getpaseo/plugin/client";
import { modelRef, splitModelRef } from "../shared/paseo-values";
import { addSingleService, type AddServiceProblem } from "../shared/assignment";
import { MAX_CATALOG } from "../shared/rpc";
import {
  anyHost,
  inputs,
  LISTENING,
  pair,
  params,
  read,
  valueOf,
  ROUTES,
  stringsIn,
  JOB_ACTIVE,
} from "./connections.fixtures";
import { sameData } from "../shared/same-data";
import { linearOnLongList, type Sizes } from "./linear-cost";
import {
  drawnIn,
  functionIn,
  initializers,
  jsxIn,
  mounted,
  nodesIn,
  parseSource,
  printed,
  type Drawn,
} from "./source-code";
import { instructionsAnswer, shownInstructions } from "../server/switchboard/instructions";
import { startRoot } from "../server/switchboard/targets";
import type { PaseoProject } from "../server/switchboard/reads";

/*
 * The sheet "Change" of a project (task 16): what it offers and says, from the tab's model and the sheet's own reads.
 * Switchboard's tests `projects` (removed projects, Remove waiting, targets with a root path) and `rule-state` (a
 * rule's state) are ported here and in test/sb-messages-view.test.ts ("a route works only with …"), where the one route
 * state of both tabs is tested.
 */

const T = CONNECTION_TEXTS.sheet;
const SHEET = "client/project-messages.tsx";
const LISTS: Lists = {
  projects: [
    { projectId: "p-shop", name: "web-shop", rootPath: "/srv/shop" },
    { projectId: "p-notes", name: "research-notes", rootPath: "/srv/notes" },
    { projectId: "p-billing", name: "billing-api", rootPath: "" },
    { projectId: "p-blog", name: "blog", rootPath: "/srv/blog" },
  ],
  providers: [
    {
      provider: "claude",
      label: "Claude",
      models: [
        { id: "opus", label: "Opus", isDefault: false },
        { id: "sonnet", label: "Sonnet", isDefault: true },
      ],
      modes: [
        { id: "auto", label: "Auto" },
        { id: "plan", label: "Plan" },
      ],
    },
  ],
};
const row = (id: string, projectId: string, patch: Partial<AgentScheduleRow> = {}): AgentScheduleRow => ({
  id,
  projectId,
  expiresAt: "2027-01-10T00:00:00.000Z",
  name: `nightly ${id}`,
  cron: "0 3 * * *",
  timezone: "UTC",
  nextRunAt: "2026-12-15T03:00:00.000Z",
  status: "active",
  stage3On: true,
  ...patch,
});
/** The end of `row`'s schedules as the sheet writes it: in the reader's zone, like the next run. */
const ENDS = `Ends ${dayClock(Date.parse("2027-01-10T00:00:00.000Z"))}`;
const SCHEDULES: AgentSchedulesAnswer = {
  schedules: [row("s1", "p-shop"), row("s2", "p-notes")],
  usable: true,
  listed: true,
};
/** A service of Agent Vault's catalog on `host`, in no bundle. */
const listed = (name: string, host: string) => ({
  name,
  type: "http" as const,
  description: null,
  hostPattern: host,
  allowedMethods: null,
  allowedPathPrefixes: null,
  bundles: [],
});
const CATALOG = [listed("github", "github.example.com"), listed("messages", "messages.example.com")];

const given = (patch: Partial<Inputs> = {}) => inputs({ ...ROUTES, ...patch });
const messagesOf = (i: Inputs): MessagesSettings => valueOf(i.messages);
/** The sheet of `projectId` on the example host with routes, its reads read. */
function sheet(projectId: string, patch: Partial<Inputs> = {}, own: Partial<SheetInputs> = {}) {
  const i = given(patch);
  const model = connectionsModel(i);
  return sheetView({
    projectId,
    projects: i.projects,
    messages: messagesOf(i),
    vault: i.vault,
    routes: model.routes ?? [],
    jobStatus: i.jobStatus,
    lists: read(LISTS),
    listsLatest: read(LISTS),
    schedules: read(SCHEDULES),
    settled: { lists: read(LISTS), schedules: read(SCHEDULES) },
    instructions: read({
      told: "text" as const,
      text: "You may send a message to: research-notes. Send it with the header X-Switchboard-Badge from $SWITCHBOARD_BADGE.",
    }),
    catalog: read(CATALOG),
    ...own,
  });
}

test("the projects a project may message: every other project with a root path, ticked while the route is set with its pill, and those it has a route to that Paseo no longer lists, only to untick", () => {
  const view = sheet("p-shop");
  assert.equal(view.title, "web-shop");
  assert.deepEqual(
    view.ticks.map((t) => [t.title, t.on, t.pill?.word ?? null, t.hint, t.disabled]),
    [
      ["research-notes", true, null, null, false],
      ["billing-api", false, null, null, false],
      ["blog", false, null, null, false],
      ["p-gone", true, "Not working", T.notListed, false],
    ],
  );
  // A project without a root path is no target (Switchboard #75), unless a route to it is set: then only to untick.
  const noRoot = sheet("p-shop", {
    projects: given().projects.map((p) => (p.id === "p-billing" ? { ...p, rootPath: "" } : p)),
  });
  assert.deepEqual(
    noRoot.ticks.map((t) => t.title),
    ["research-notes", "blog", "p-gone"],
  );
  const routed = sheet("p-billing", {
    projects: given().projects.map((p) => (p.id === "p-notes" ? { ...p, rootPath: "" } : p)),
  });
  assert.deepEqual(routed.ticks.find((t) => t.id === "p-notes")!.hint, T.noRootPath);
  // A route that does not work says why on its tick.
  assert.deepEqual(
    sheet("p-billing").ticks.find((t) => t.id === "p-notes")!.hint,
    "This route has more than one rule, so none applies; remove one.",
  );
});

/** The projects a rule may name here: three Paseo lists and one it doesn't. */
const RULE_ENDS = ["p-shop", "p-notes", "p-billing", "p-gone"] as const;

test("N14: a route's switch is on exactly where the settings allow the route and an agent can be started there, as the daemon decides it; a route it always refuses has the reason and Remove instead", () => {
  const anyRules = fc.array(
    fc.record({
      fromProject: fc.constantFrom(...RULE_ENDS),
      toProject: fc.constantFrom(...RULE_ENDS),
      provider: fc.constantFrom("claude", "claude", "claude", "", "a/b"),
      model: fc.constantFrom("sonnet", "sonnet", "opus", ""),
      mode: fc.constantFrom("plan", "plan", ""),
      archiveWhenDone: fc.boolean(),
    }),
    { maxLength: 6 },
  );
  fc.assert(
    fc.property(
      anyRules,
      fc.dictionary(fc.constantFrom(...RULE_ENDS), fc.boolean()),
      fc.subarray([...RULE_ENDS]),
      fc.boolean(),
      (pairs, allowSameProject, rootless, messagesOn) => {
        const messages = messagesSchema.parse({
          ...messagesOf(given()),
          stage2Enabled: messagesOn,
          pairs,
          allowSameProject,
        });
        const projects = given().projects.map((p) => (rootless.includes(p.id as never) ? { ...p, rootPath: "" } : p));
        const view = sheet("p-shop", { messages: read(messages), projects });
        const rows = [...view.ticks, view.own];
        for (const to of RULE_ENDS) {
          const target = projects.find((p) => p.id === to);
          const allowed =
            pairRule(messages, "p-shop", to) !== null && target !== undefined && startRoot(target.rootPath) !== null;
          const row = rows.find((one) => one.id === to);
          // No row: nothing is set, and nothing can be.
          const shownOn = row !== undefined && row.on && !view.refused.has(to);
          assert.equal(shownOn, allowed, `to ${to}`);
          if (row?.on && !allowed) assert.ok((view.refused.get(to) ?? "") !== "", `the reason for ${to}`);
          if (!row?.on) assert.ok(!view.refused.has(to));
        }
      },
    ),
    params,
  );
  // Each reason, in the words of its row.
  const refusedFor = (pairs: object[], projects = given().projects) =>
    sheet("p-shop", { messages: read(messagesSchema.parse({ ...messagesOf(given()), pairs })), projects }).refused;
  assert.deepEqual([...refusedFor([pair("p-shop", "p-gone")])], [["p-gone", T.notListed]]);
  assert.deepEqual([...refusedFor([pair("p-shop", "p-notes"), pair("p-shop", "p-notes")])], [["p-notes", T.twoRules]]);
  assert.deepEqual([...refusedFor([pair("p-shop", "p-notes", { model: "" })])], [["p-notes", ROUTE_TEXTS.incomplete]]);
});

test("the closed rows of the project's sheet say whom its agents may message and what doesn't work, and what schedules they may set up: never that something is on while the daemon refuses it all", () => {
  const says = (patch: object, more: Partial<Inputs> = {}) => {
    const messages = read(messagesSchema.parse({ ...messagesOf(given()), ...patch }));
    const view = sheet("p-shop", { messages, ...more });
    return [messagesSays(view), schedulesSays(view)];
  };
  const within = { allowSameProject: { "p-shop": true } };
  const to = (...ids: string[]) => ({ pairs: ids.map((id) => pair("p-shop", id)), allowSameProject: {} });
  assert.deepEqual(says(to())[0], { look: null, text: "No other project" });
  assert.deepEqual(says(to("p-notes"))[0], { look: null, text: "research-notes" });
  assert.deepEqual(says({ ...to("p-notes", "p-shop"), ...within })[0], {
    look: null,
    text: "research-notes, within this project",
  });
  assert.deepEqual(says({ ...to("p-shop"), ...within })[0], { look: null, text: "Within this project" });
  assert.deepEqual(says(to("p-notes", "p-gone"))[0], { look: "1 doesn't work", text: "research-notes, p-gone" });
  assert.deepEqual(says(to("p-gone", "p-billing", "p-billing"))[0]!.look, "2 don't work");
  const rules = { ...AGENT_SCHEDULE_DEFAULTS, enabled: true };
  const allowed = [{ provider: "claude/opus", mode: "plan" }];
  const schedules = (own: object) => ({ agentSchedules: { "p-shop": own } });
  assert.deepEqual(says({})[1], { look: null, text: "Off" });
  assert.deepEqual(says(schedules({ ...rules, allowed }))[1], { look: null, text: "On, at most 3 at a time" });
  // Without a complete approval no schedule can be set up.
  for (const none of [[], [{ provider: "claude", mode: "plan" }]])
    assert.deepEqual(says(schedules({ ...rules, allowed: none }))[1], { look: "Nothing approved yet" });
  for (const off of [{ stage2Enabled: false }, { activeIn: "not-here" }]) {
    const [messages, agents] = says({ ...to("p-notes"), ...schedules({ ...rules, allowed }), ...off });
    assert.deepEqual(messages, { look: null, text: CONNECTION_TEXTS.messagesOff });
    assert.deepEqual(agents, { look: null, text: "Off while messages between projects are off" });
  }
  // Nor can one in a project without a root path, or while the job isn't done or where it is isn't known.
  const on = schedules({ ...rules, allowed });
  const { projects } = given();
  const rootless = projects.map((p) => (p.id === "p-shop" ? { ...p, rootPath: "" } : p));
  assert.deepEqual(says(on, { projects: rootless })[1], { look: "No root path: none can be set up" });
  const job = (state: string) => read({ ...valueOf(JOB_ACTIVE), state }) as Inputs["jobStatus"];
  assert.deepEqual(says(on, { jobStatus: job("keys-refused") })[1], { look: "Not working" });
  assert.deepEqual(says(on, { jobStatus: job("inactive") })[1], { text: "Busy" });
  assert.deepEqual(says(on, { jobStatus: { state: "reading" } })[1], { text: "Checking" });
  assert.deepEqual(says(on, { jobStatus: { state: "failed" } })[1], { text: "Not checked" });
  // Off by its own switch, that is what it says.
  assert.deepEqual(says({}, { projects: rootless, jobStatus: job("keys-refused") })[1], { look: null, text: "Off" });
});

test("N14: the opened row of the project's schedules says why the daemon takes none now, whatever its rules say: no root path, or the job not done, with the way to the Messages tab", () => {
  const { projects } = given();
  const rootless = projects.map((p) => (p.id === "p-shop" ? { ...p, rootPath: "" } : p));
  const refused = read({ ...valueOf(JOB_ACTIVE), state: "keys-refused" }) as Inputs["jobStatus"];
  const above = (patch: Partial<Inputs>, more: object = {}) =>
    openSheet([], more, patch)
      .aboveSchedules()
      .map(({ notes, actions }) => [notes, actions.map((action) => action.label)]);
  const jump = CONNECTION_TEXTS.openIn("messages");
  assert.deepEqual(above({}), []);
  assert.deepEqual(above({ projects: rootless }), [
    [["This project has no root path, so its agents can't set up schedules."], []],
  ]);
  assert.deepEqual(above({ jobStatus: refused }), [[[PHASE_TEXTS.keysRefused], [jump]]]);
  assert.deepEqual(above({ jobStatus: { state: "failed" } }), [[[PHASE_TEXTS.unread], [jump]]]);
  // While messages are off that is the one sentence.
  assert.deepEqual(above({ projects: rootless, jobStatus: refused }, { stage2Enabled: false }), [
    [[PHASE_TEXTS.messagesOff], [jump]],
  ]);
});

test("N14: unticking a route asks first and names what goes with it when ticking it again would not bring it back: its own agent, archive when done, a second rule", () => {
  const usual = { provider: "claude", model: "sonnet", mode: "plan" };
  const rule = (patch: object = {}) => ({
    fromProject: "p-shop",
    toProject: "p-notes",
    ...usual,
    archiveWhenDone: false,
    ...patch,
  });
  const pressed = (pairs: object[], own: Partial<SheetInputs> = {}) => {
    const messages = { ...messagesOf(given()), pairs: pairs as MessagesSettings["pairs"] };
    const view = sheet("p-shop", { messages: read(messages) }, own);
    return tickPress(
      view.ticks.find((t) => t.id === "p-notes")!,
      view.newAgent,
    );
  };
  assert.deepEqual(pressed([rule({ model: "opus" })]), {
    act: "ask",
    lost: [{ label: T.agent, value: "Claude · Opus · Plan" }],
  });
  assert.deepEqual(pressed([rule({ mode: "auto" })])?.act, "ask");
  assert.deepEqual(pressed([rule({ archiveWhenDone: true })]), {
    act: "ask",
    lost: [{ label: T.archive, value: T.archiveOn }],
  });
  const twice = pressed([rule(), rule({ model: "opus" })]);
  assert.deepEqual(twice?.act === "ask" && twice.lost.map((l) => l.value), [
    "Claude · Sonnet · Plan",
    "Claude · Opus · Plan",
  ]);
  // While Paseo's providers are unread nothing can be ticked again, so any route asks.
  assert.equal(pressed([rule()], { lists: { state: "failed" } })?.act, "ask");
  // As ticking sets it: goes at once. Not ticked: set with the usual agent.
  assert.deepEqual(pressed([rule()]), { act: "remove" });
  assert.deepEqual(pressed([]), { act: "set", agent: usual });
});

/** The usual agent of a new route, on the lists above. */
const USUAL = { provider: "claude", model: "sonnet", mode: "plan" };
/** A rule from p-shop to `toProject`, as ticking sets it but for `patch`. */
const ruleTo = (toProject: string, patch: object = {}) => ({
  fromProject: "p-shop",
  toProject,
  ...USUAL,
  archiveWhenDone: false,
  ...patch,
});

/**
 * The messages of p-shop in its sheet run as the app runs them (`mounted`), over a messages document with these rules:
 * what they draw, the document their writes made, and how many they were.
 */
function openSheet(pairs: object[], more: object = {}, patch: Partial<Inputs> = {}) {
  let messages = messagesSchema.parse({ ...messagesOf(given()), pairs, ...more });
  let schedules: Known<AgentSchedulesAnswer> = read(SCHEDULES);
  let writes = 0;
  const lists = read(LISTS);
  const names = {
    ...{ T, CONNECTION_TEXTS, askedAbout, modelRoutes, sheetView, tickPress, messagesSays, schedulesSays, removeWaits },
    ...{ removeRoute, setRoute, setSameProject, thought, toldSays },
    notesRead: (notes: unknown) => notes,
    known: (listener: unknown) => listener,
  };
  interface Shown {
    messages: { opens: Drawn };
    schedules: { opens: Drawn };
    question: Drawn | null;
  }
  const draw = mounted<[object], Shown>(SHEET, "useProjectMessages", {
    ...names,
    useNav: () => undefined,
    useJobStatus: () => given(patch).jobStatus,
    usePairNotes: () => given().notes,
    useListenerStatus: () => given().listener,
    useSbLists: () => ({ lists, latest: lists, settled: lists }),
    useSheetReads: () => ({
      schedules,
      schedulesSettled: schedules,
      instructions: read({ told: "text", text: "" }),
      services: read(CATALOG),
    }),
    useSheetWrites: () => ({
      busy: false,
      messages: (change: (doc: MessagesSettings) => MessagesChange, then?: () => void) => {
        const { values, problem } = change(messages);
        assert.equal(problem, null);
        [messages, writes] = [values, writes + 1];
        then?.();
      },
    }),
  });
  const drawn = () => {
    const { projects, vault } = given(patch);
    return draw({
      ...{ projectId: "p-shop", projects, messages: read(messages), vault, refs: new Map(), theme: {} },
      shown: { messages: true, schedules: true },
    });
  };
  /** The one element of `tag` in the question that stands now. */
  const one = (tag: string) => {
    const found = drawnIn(drawn().question!, tag);
    assert.equal(found.length, 1, `${found.length} ${tag}`);
    return found[0]!.props as Record<string, unknown>;
  };
  /** Presses the switch or the button of the row that leads to `id`. */
  const press = (id: string) => {
    const [may] = drawnIn(drawn().messages.opens, "MayMessage");
    const list = mounted<[object], Drawn>(SHEET, "MayMessage", names)(may!.props);
    const row = (drawnIn(list, "MoreRows")[0]!.props.rows as ListRow[]).find(({ key }) => key === `to ${id}`)!;
    if (row.toggle) row.toggle.onChange(!row.toggle.on);
    else row.action!.onPress();
    return row;
  };
  return {
    rules: () => messages.pairs,
    writes: () => writes,
    /** As another device does it: no write of the sheet's. */
    change: (made: (doc: MessagesSettings) => MessagesSettings) => (messages = made(messages)),
    tick: (id: string) => void press(id),
    within: (on: boolean) => assert.equal(press("p-shop").toggle?.on, !on),
    /** Paseo's schedule list as it is read from now on. */
    schedulesRead: (now: Known<AgentSchedulesAnswer>) => (schedules = now),
    /** Presses Delete… of the schedule `id`. */
    askDelete: (id: string) => {
      const [plans] = drawnIn(drawn().schedules.opens, "AgentSchedules");
      const { view, onDelete } = plans!.props as { view: SheetView; onDelete(line: object): void };
      onDelete(view.agentSchedules.lines.find((line) => line.id === id)!);
    },
    /** What stands above the switch for schedules set by agents. */
    aboveSchedules: () =>
      drawnIn(drawn().schedules.opens, "RowMore").map(
        ({ props }) => props as unknown as { notes: string[]; actions: RowAction[] },
      ),
    /** The question that stands in place of the sheet, with its two answers; null while the sheet stands. */
    question: () => {
      if (drawn().question === null) return null;
      const buttons = one("DialogButtons");
      return {
        said: [one("Dialog").title, one("DialogText").text, one("DialogFacts").facts],
        cancel: buttons.close as () => void,
        confirm: buttons.onConfirm as () => void,
      };
    },
  };
}

test("N14: the sheet writes nothing before its question about a route with settings of its own is answered: Cancel leaves the route as it is, Remove Route takes that one alone", () => {
  const own = ruleTo("p-notes", { model: "opus", archiveWhenDone: true });
  const other = ruleTo("p-blog", { model: "opus" });
  const sheet = openSheet([own, other]);
  assert.equal(sheet.question(), null);
  sheet.tick("p-notes");
  assert.deepEqual(sheet.question()?.said, [
    T.askTitle("research-notes"),
    T.askText,
    [
      { label: T.agent, value: "Claude · Opus · Plan" },
      { label: T.archive, value: T.archiveOn },
    ],
  ]);
  sheet.question()!.cancel();
  assert.deepEqual([sheet.question(), sheet.writes(), sheet.rules()], [null, 0, [own, other]]);
  sheet.tick("p-notes");
  assert.equal(sheet.writes(), 0);
  sheet.question()!.confirm();
  assert.deepEqual([sheet.question(), sheet.writes(), sheet.rules()], [null, 1, [other]]);
  // Without settings of its own a route goes at once, and comes back as it was.
  sheet.tick("p-notes");
  sheet.tick("p-notes");
  sheet.tick("p-notes");
  assert.deepEqual([sheet.question(), sheet.writes(), sheet.rules()], [null, 4, [other, ruleTo("p-notes")]]);
});

test("N14: switching off messages within the project asks first too, where its route has settings of its own", () => {
  const own = ruleTo("p-shop", { model: "opus", mode: "auto" });
  const within = { allowSameProject: { "p-shop": true } };
  const sheet = openSheet([own], within);
  sheet.within(false);
  assert.deepEqual(sheet.question()?.said, [
    T.askWithin,
    T.askWithinText,
    [{ label: T.agent, value: "Claude · Opus · Auto" }],
  ]);
  sheet.question()!.cancel();
  assert.deepEqual([sheet.question(), sheet.writes(), sheet.rules()], [null, 0, [own]]);
  sheet.within(false);
  sheet.question()!.confirm();
  assert.deepEqual([sheet.question(), sheet.writes(), sheet.rules()], [null, 1, []]);
  // On, and off again as the switch set it: nothing to ask.
  sheet.within(true);
  assert.deepEqual(sheet.rules(), [ruleTo("p-shop")]);
  sheet.within(false);
  assert.deepEqual([sheet.question(), sheet.writes(), sheet.rules()], [null, 3, []]);
});

test("N14: the question about a route goes with the route, and never comes up by itself once the route is set again", () => {
  const own = ruleTo("p-notes", { model: "opus" });
  const sheet = openSheet([own]);
  sheet.tick("p-notes");
  assert.notEqual(sheet.question(), null);
  sheet.change((doc) => ({ ...doc, pairs: [] }));
  assert.equal(sheet.question(), null);
  sheet.change((doc) => ({ ...doc, pairs: [own] }));
  assert.equal(sheet.question(), null);
  assert.equal(sheet.writes(), 0);
});

test("the question about a schedule goes once Paseo's list, read, holds the schedule no more, and stays while that list can't be read or tells nothing", () => {
  const sheet = openSheet([]);
  sheet.askDelete("s1");
  const said = sheet.question()?.said;
  assert.equal(said?.[0], T.deleteTitle("nightly s1"));
  const unread: Known<AgentSchedulesAnswer>[] = [
    read({ schedules: [], usable: true, listed: false }),
    read({ schedules: [], usable: false, listed: false }),
    { state: "failed" },
    { state: "reading" },
  ];
  for (const answer of unread) {
    sheet.schedulesRead(answer);
    assert.deepEqual(sheet.question()?.said, said, JSON.stringify(answer));
  }
  sheet.schedulesRead(read({ ...SCHEDULES, schedules: [row("s2", "p-notes")] }));
  assert.equal(sheet.question(), null);
  // Back in the list, it is asked about no more by itself.
  sheet.schedulesRead(read(SCHEDULES));
  assert.equal(sheet.question(), null);
});

test("no route can be added while the list of rules is full, Paseo's providers are read or can't be, or none is offered; one set can still be unticked", () => {
  const full = messagesSchema.parse({
    ...messagesOf(given()),
    pairs: [...messagesOf(given()).pairs, ...Array.from({ length: MAX_LIST - 7 }, (_, i) => pair(`f${i}`, "z"))],
  });
  const view = sheet("p-shop", { messages: read(full) });
  assert.equal(view.addProblem, T.full);
  assert.deepEqual(
    view.ticks.map((t) => [t.title, t.disabled]),
    [
      ["research-notes", false],
      ["billing-api", true],
      ["blog", true],
      ["p-gone", false],
    ],
  );
  assert.equal(sheet("p-shop", {}, { lists: { state: "reading" } }).addProblem, T.listsReading);
  assert.equal(sheet("p-shop", {}, { lists: { state: "failed" } }).addProblem, T.listsUnread);
  assert.equal(sheet("p-shop", {}, { lists: read({ ...LISTS, providers: [] }) }).addProblem, T.noProvider);
  assert.equal(sheet("p-shop").addProblem, null);
  // A new route starts the first provider's default model, in plan mode where it has it.
  assert.deepEqual(sheet("p-shop").newAgent, { provider: "claude", model: "sonnet", mode: "plan" });
  assert.deepEqual(
    defaultAgent(
      { ...LISTS, providers: [{ ...LISTS.providers[0]!, modes: [{ id: "auto", label: "Auto" }] }] },
      "claude",
    ),
    { provider: "claude", model: "sonnet", mode: "auto" },
  );
});

test("inactive-safe: while the job is not here, the sheet says so in its phase's one sentence and offers no change; while messages are off it says that, and changes stay possible", () => {
  // Turned off (phase fresh): the phase's sentence, which names no Switchboard (MT1).
  const away = sheet("p-shop", { messages: read({ ...messagesOf(given()), activeIn: "not-here" }) });
  assert.deepEqual([away.editable, away.notice], [false, { text: PHASE_TEXTS.lockedOff, jump: "messages" }]);
  assert.ok(away.ticks.every((t) => t.disabled));
  const off = sheet("p-shop", { messages: read({ ...messagesOf(given()), stage2Enabled: false }) });
  assert.deepEqual(
    [off.editable, off.notice],
    [true, { text: "Messages are off. Turn them on in the Messages tab.", jump: "messages" }],
  );
  assert.equal(sheet("p-shop").notice, null);
  // MT6: the document as Paseo creates it (where the job is not set): changes on a new host, also while the part has
  // not said what it does.
  const fresh = { ...messagesOf(given()), activeIn: null };
  assert.equal(sheet("p-shop", { messages: read(fresh), jobStatus: JOB_ACTIVE }).editable, true);
  assert.equal(sheet("p-shop", { messages: read(fresh), jobStatus: { state: "reading" } }).editable, true);
});

test("a project without the messages service: one sentence above Add the Service, and why it can't be added while the catalog is read, can't be read or does not list it; none with it, through a bundle, without a service chosen or while the Agent Vault settings are not known", () => {
  assert.deepEqual(sheet("p-blog").lacking, { text: T.lacking("blog", "messages"), problem: null });
  assert.deepEqual(sheet("p-blog", {}, { catalog: { state: "reading" } }).lacking?.problem, T.catalogReading);
  assert.deepEqual(sheet("p-blog", {}, { catalog: { state: "failed" } }).lacking?.problem, T.catalogUnread);
  assert.deepEqual(
    sheet("p-blog", {}, { catalog: read([listed("github", "github.example.com")]) }).lacking?.problem,
    "messages isn't in Agent Vault's catalog, so it can't be added.",
  );
  assert.equal(sheet("p-shop").lacking, null);
  const vault = valueOf(given().vault);
  assert.equal(sheet("p-blog", { vault: read({ ...vault, defaultServices: ["bundle:team"] }) }).lacking, null);
  assert.equal(sheet("p-blog", { messages: read({ ...messagesOf(given()), messagesService: null }) }).lacking, null);
  assert.equal(sheet("p-blog", { vault: { state: "failed" } }).lacking, null);
  // The record of projects with their own list full: a project without one can't get one, as the write refuses it.
  const own = Object.fromEntries(Array.from({ length: MAX_PROJECTS }, (_, n) => [`p${n}`, ["github"]]));
  const full = { ...vault, assignments: own };
  assert.equal(
    sheet("p-blog", { vault: read(full) }).lacking?.problem,
    `Adding messages would give this project its own list, and ${MAX_PROJECTS} projects have one already, the most there can be. Switch another project back to the defaults in the Agent Vault tab first.`,
  );
  assert.deepEqual(addSingleService(full, "p-blog", "messages", CATALOG).problem, {
    kind: "own-lists-full",
    service: "messages",
  });
});

test("N14: Add the Service says why before it is pressed wherever its write would refuse: a list of 50 entries, the project's own or the defaults it follows, and a clash with a service it uses, named without its host", () => {
  const vault = valueOf(given().vault);
  const services = Array.from({ length: 50 }, (_, n) => `svc-${n}`);
  const twin = listed("twin", "messages.example.com:443");
  const catalog = [...CATALOG, twin, ...services.map((name, n) => listed(name, `s${n}.example.com`))];
  const lacking = (v: typeof vault) => sheet("p-blog", { vault: read(v) }, { catalog: read(catalog) }).lacking;
  const ownList = (entries: string[]) => ({ ...vault, assignments: { ...vault.assignments, "p-blog": entries } });
  // 49 entries of its own: it can be added, and the write adds it.
  assert.deepEqual(lacking(ownList(services.slice(0, 49))), { text: T.lacking("blog", "messages"), problem: null });
  assert.equal(addSingleService(ownList(services.slice(0, 49)), "p-blog", "messages", catalog).problem, null);
  // 50 entries, its own or the defaults it follows: the write refuses, so the button says why before it is pressed.
  const tooMany =
    "This project has 50 services and bundles, the most a project can have, so messages can't be added here. Change its services in the Agent Vault tab.";
  for (const v of [ownList(services), { ...vault, defaultServices: services }]) {
    assert.equal(lacking(v)?.problem, tooMany);
    assert.deepEqual(addSingleService(v, "p-blog", "messages", catalog).problem, {
      kind: "too-many-entries",
      service: "messages",
    });
  }
  // A service it uses on the same host: the clash in the sheet's words, which name the service and never the host.
  const clash = lacking(ownList(["twin"]))?.problem ?? "";
  assert.equal(
    clash,
    "messages shares a host with twin, which this project uses, so it can't be added here. Change its services in the Agent Vault tab.",
  );
  assert.ok(!clash.includes("example.com"));
});

test("N14: Add the Service before it is pressed says what its write does on the document as read: why it can't wherever the write refuses, in the words of its toast and never with a host, and where it says nothing the write adds the service", () => {
  const vault = valueOf(given().vault);
  const messages = listed("messages", "messages.example.com");
  const others = Object.fromEntries(Array.from({ length: MAX_PROJECTS }, (_, n) => [`p${n}`, ["github"]]));
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 50 }),
      fc.integer({ min: 0, max: 55 }),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      (size, listedCount, twinUsed, ownList, messagesListed, ownListsFull) => {
        const twin = listed("twin", "messages.example.com:443");
        const catalog = [
          ...(messagesListed ? [messages] : []),
          twin,
          ...Array.from({ length: listedCount }, (_, n) => listed(`svc-${n}`, `s${n}.example.com`)),
        ];
        const entries = Array.from({ length: size }, (_, n) => (n === 0 && twinUsed ? "twin" : `svc-${n}`));
        const assignments = ownListsFull ? others : vault.assignments;
        const v = ownList
          ? { ...vault, assignments: { ...assignments, "p-blog": entries } }
          : { ...vault, assignments, defaultServices: entries };
        const lacking = sheet("p-blog", { vault: read(v) }, { catalog: read(catalog) }).lacking;
        if (lacking === null) return;
        const added = addSingleService(v, "p-blog", "messages", catalog);
        // The toast's words for the write's refusal: the same as the button's before it is pressed.
        const toast = addServiceWorded(() => added)(v).problem;
        assert.equal(lacking.problem, toast);
        if (added.problem === null) {
          assert.notEqual(added.values, v, "the write adds the service");
          assert.ok(added.values.assignments["p-blog"]?.includes("messages"));
        }
        for (const service of catalog)
          assert.ok(!(lacking.problem ?? "").includes(service.hostPattern), service.hostPattern);
      },
    ),
    params,
  );
});

test("N14: Add the Service's refusals name no control the sheet does not have: a way on that needs another control names the Agent Vault tab", () => {
  const refusals: AddServiceProblem[] = [
    { kind: "not-in-catalog", service: "messages" },
    { kind: "clash", service: "messages", with: ["twin"] },
    { kind: "too-many-entries", service: "messages" },
    { kind: "own-lists-full", service: "messages" },
  ];
  for (const problem of refusals) {
    const text = T.addRefused(problem);
    // The picker's own controls: Use … Instead, a service's switch, a whole bundle's switch, the defaults' switch.
    for (const control of [/Use “/, /Switch \S+ off/, /whole bundle/, /back to the defaults first$/])
      assert.doesNotMatch(text, control, problem.kind);
    if (problem.kind !== "not-in-catalog") assert.match(text, /in the Agent Vault tab( first)?\.$/, problem.kind);
  }
});

test("Details: each route out with its agent and the options Paseo offers (a value it no longer offers kept), locked while doubled; within the project; the rules for agent schedules", () => {
  const view = sheet("p-shop");
  assert.deepEqual(
    view.routes.map((r) => [r.title, r.agent, r.archive, r.locked]),
    [
      ["research-notes", { provider: "claude", model: "sonnet", mode: "plan" }, false, null],
      ["p-gone", { provider: "claude", model: "sonnet", mode: "plan" }, false, null],
    ],
  );
  assert.deepEqual(view.routes[0]!.models, [
    { value: "opus", label: "Opus" },
    { value: "sonnet", label: "Sonnet (default)" },
  ]);
  assert.deepEqual(agentOptions(LISTS, { provider: "codex", model: "gpt", mode: "x" }), {
    providers: [
      { value: "claude", label: "Claude" },
      { value: "codex", label: "codex" },
    ],
    models: [{ value: "gpt", label: "gpt" }],
    modes: [{ value: "x", label: "x" }],
  });
  assert.equal(sheet("p-billing").routes[0]!.locked, T.twoRules);
  assert.deepEqual(view.within, {
    on: true,
    hint: `${T.withinHint} ${T.agent}: Claude · haiku · Plan.`,
    problem: null,
    // What goes with its route once the switch is off.
    lost: [{ label: T.agent, value: "Claude · haiku · Plan" }],
  });
  assert.deepEqual(sheet("p-notes").within, { on: false, hint: T.withinHint, problem: null, lost: [] });
  assert.deepEqual(
    [view.schedulesOn, view.schedulesHint, view.rules],
    [false, T.agentSchedulesOff, AGENT_SCHEDULE_DEFAULTS],
  );
  const on = {
    ...messagesOf(given()),
    agentSchedules: {
      "p-shop": {
        ...AGENT_SCHEDULE_DEFAULTS,
        enabled: true,
        cap: 5,
        allowed: [{ provider: "claude/opus", mode: "plan" }],
      },
    },
  };
  const ruled = sheet("p-shop", { messages: read(on) });
  assert.deepEqual([ruled.schedulesOn, ruled.schedulesHint], [true, T.agentSchedulesOn(5, 30, 30)]);
  assert.deepEqual(
    ruled.approved.map((a) => a.label),
    ["Claude · Opus · Plan"],
  );
});

test("its agent schedules with Delete, what keeps them from showing, and what its agents are told", () => {
  assert.deepEqual(sheet("p-shop").agentSchedules, {
    lines: [
      { id: "s1", name: "nightly s1", hint: `Next run ${dayClock(Date.parse("2026-12-15T03:00:00.000Z"))} · ${ENDS}` },
    ],
    note: null,
  });
  assert.deepEqual(sheet("p-blog").agentSchedules, { lines: [], note: T.noSchedules });
  assert.deepEqual(sheet("p-shop", {}, { schedules: { state: "failed" } }).agentSchedules, {
    lines: [],
    note: T.schedulesUnread,
  });
  assert.deepEqual(sheet("p-shop", {}, { schedules: read({ ...SCHEDULES, usable: false }) }).agentSchedules, {
    lines: [],
    note: T.schedulesUnusable,
  });
  assert.deepEqual(
    sheet(
      "p-shop",
      {},
      { schedules: read({ schedules: [row("s1", "p-shop", { status: "paused" })], usable: true, listed: true }) },
    ).agentSchedules.lines[0]!.hint,
    `Paused · ${ENDS}`,
  );
  assert.deepEqual(sheet("p-shop").told.hint, T.toldHint);
  // Told nothing: the sentence names the server's reason, never "no route" for a project with routes (C-3).
  for (const why of INSTRUCTIONS_NONE)
    assert.deepEqual(sheet("p-shop", {}, { instructions: read({ told: "none" as const, why }) }).told, {
      hint: T.toldNone[why],
      text: null,
    });
  assert.deepEqual(sheet("p-shop", {}, { instructions: { state: "failed" } }).told, { hint: T.toldUnread, text: null });
});

/** OpenCode's models as Paseo 0.21.2 lists them: `<vendor>/<model>`, and OpenRouter's through it with two slashes. */
const OPENCODE: Lists["providers"][number] = {
  provider: "opencode",
  label: "OpenCode",
  models: [
    { id: "anthropic/claude-sonnet-4-5", label: "Claude Sonnet 4.5", isDefault: true },
    { id: "anthropic/claude-opus-4-1", label: "Claude Opus 4.1", isDefault: false },
    { id: "openrouter/openai/gpt-5", label: "GPT-5", isDefault: false },
  ],
  modes: [{ id: "build", label: "Build" }],
};

test("approvals and the agent within the project whose model ID holds one or two slashes keep the whole ID: each shows its own model, by Paseo's label where it lists one", () => {
  const allowed = [
    { provider: "opencode/anthropic/claude-sonnet-4-5", mode: "build" },
    { provider: "opencode/anthropic/claude-opus-4-1", mode: "build" },
    { provider: "opencode/openrouter/openai/gpt-5", mode: "build" },
    { provider: "opencode/openrouter/google/gemini-2.5-pro", mode: "build" },
  ];
  const base = messagesOf(given());
  const messages = messagesSchema.parse({
    ...base,
    pairs: [
      ...base.pairs.filter((r) => !(r.fromProject === "p-shop" && r.toProject === "p-shop")),
      pair("p-shop", "p-shop", { provider: "opencode", model: "openrouter/openai/gpt-5", mode: "build" }),
    ],
    agentSchedules: { "p-shop": { ...AGENT_SCHEDULE_DEFAULTS, enabled: true, allowed } },
  });
  const lists = read({ ...LISTS, providers: [...LISTS.providers, OPENCODE] });
  const view = sheet("p-shop", { messages: read(messages) }, { lists, listsLatest: lists });
  assert.deepEqual(
    view.approved.map((a) => a.label),
    [
      "OpenCode · Claude Sonnet 4.5 · Build",
      "OpenCode · Claude Opus 4.1 · Build",
      "OpenCode · GPT-5 · Build",
      "OpenCode · openrouter/google/gemini-2.5-pro · Build",
    ],
  );
  assert.equal(view.within.hint, `${T.withinHint} ${T.agent}: OpenCode · GPT-5 · Build.`);
});

test("an agent schedule's next run is read as an instant: written with Z or with an offset, the same instant shows the same time; one that cannot be read shows none", () => {
  const hint = (nextRunAt: string | null) =>
    sheet(
      "p-shop",
      {},
      { schedules: read({ schedules: [row("s1", "p-shop", { nextRunAt })], usable: true, listed: true }) },
    ).agentSchedules.lines[0]!.hint;
  assert.equal(hint("2026-12-15T03:00:00+02:00"), hint("2026-12-15T01:00:00.000Z"));
  assert.notEqual(hint("2026-12-15T03:00:00+02:00"), hint("2026-12-15T03:00:00.000Z"));
  assert.equal(hint("tomorrow-ish"), ENDS);
  assert.equal(hint(null), ENDS);
});

test("an agent schedule's end shows in the reader's zone, like its next run beside it: the day after in a zone east of UTC, the day before in one west of it; an end that cannot be read shows none", () => {
  const hint = (expiresAt: string, tz: string) => {
    const before = process.env.TZ;
    // Node takes a new zone from TZ at once, as the app does when the system's zone changes.
    process.env.TZ = tz;
    try {
      return sheet(
        "p-shop",
        {},
        {
          schedules: read({
            schedules: [row("s1", "p-shop", { expiresAt, nextRunAt: null })],
            usable: true,
            listed: true,
          }),
        },
      ).agentSchedules.lines[0]!.hint;
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  };
  // In the device's language (clock.ts), the day and hour of the zone named.
  const shown = (at: string, timeZone: string) =>
    `Ends ${new Date(at).toLocaleString(undefined, { timeZone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;
  assert.equal(
    hint("2027-01-09T23:30:00.000Z", "Europe/Berlin"),
    shown("2027-01-10T00:30:00.000+01:00", "Europe/Berlin"),
  );
  assert.match(hint("2027-01-09T23:30:00.000Z", "Europe/Berlin"), /\b10\b/);
  assert.equal(
    hint("2027-01-10T00:15:00.000Z", "America/New_York"),
    shown("2027-01-09T19:15:00.000-05:00", "America/New_York"),
  );
  assert.match(hint("2027-01-10T00:15:00.000Z", "America/New_York"), /\b9\b/);
  assert.equal(hint("not a time", "Europe/Berlin"), "");
});

test("removed projects (Switchboard's projects test): an ID with settings left that Paseo's project list, read, does not hold; none while that list is not read; Remove waits while the project has agent schedules or they are not read", () => {
  const doc = messagesSchema.parse({
    activeIn: "agentbox",
    pairs: [pair("p-shop", "gone-a"), pair("gone-b", "p-shop")],
    allowSameProject: { "gone-c": false },
    agentSchedules: { "gone-d": AGENT_SCHEDULE_DEFAULTS },
  });
  assert.deepEqual(removedProjects(doc, read(LISTS), []), ["gone-a", "gone-b", "gone-c", "gone-d"]);
  assert.deepEqual(removedProjects(doc, { state: "reading" }, []), []);
  assert.deepEqual(removedProjects(doc, { state: "failed" }, []), []);
  // A project made since the list was read is listed by the tab's projects: never removed, and its sheet stays the editor.
  const made = [{ id: "gone-a", title: "new", rootPath: "/srv/new" }];
  assert.deepEqual(removedProjects(doc, read(LISTS), made), ["gone-b", "gone-c", "gone-d"]);
  const fresh = messagesSchema.parse({ activeIn: "agentbox", pairs: [pair("p-new", "p-shop")] });
  const newer = sheet("p-new", {
    messages: read(fresh),
    projects: [...given().projects, { id: "p-new", title: "new", rootPath: "/srv/new" }],
  });
  assert.deepEqual([newer.removed, newer.title], [null, "new"]);
  const schedules = (rows: AgentScheduleRow[]): Known<AgentSchedulesAnswer> =>
    read({ schedules: rows, usable: true, listed: true });
  assert.equal(
    removeWaits("gone-a", read(LISTS), schedules([row("x", "p-shop"), row("y", "gone-a")])),
    T.removeWaitsRows,
  );
  assert.equal(removeWaits("gone-a", read(LISTS), schedules([row("x", "p-shop")])), null);
  assert.equal(removeWaits("gone-a", read(LISTS), { state: "failed" }), T.removeWaitsUnread);
  assert.equal(
    removeWaits("gone-a", read(LISTS), read({ schedules: [], usable: true, listed: false })),
    T.removeWaitsUnread,
  );
  assert.equal(removeWaits("gone-a", { state: "reading" }, schedules([])), T.removeWaitsProjects);
  assert.equal(removeWaits("p-shop", read(LISTS), schedules([])), T.removeWaitsListed);
  // Its sheet shows what is left and Remove Its Settings.
  const view = sheet(
    "p-gone",
    {},
    { schedules: schedules([]), settled: { lists: read(LISTS), schedules: schedules([]) } },
  );
  assert.deepEqual(
    [view.title, view.removed],
    [
      "p-gone",
      {
        text: T.removedText,
        summary:
          "May message no project · receives from web-shop · within the project off · agents' schedules off (0 of 3)",
        waits: null,
      },
    ],
  );
  assert.equal(sheet("p-shop").removed, null);
  // Remove waits on the schedule list as read now: a list from before shown while it is read again, or kept after a
  // read that failed, holds no answer for it, though the sheet shows its lines.
  for (const now of [{ state: "reading" }, { state: "failed" }] as const) {
    const stale = sheet("p-gone", {}, { schedules: schedules([]), settled: { lists: read(LISTS), schedules: now } });
    assert.equal(stale.removed?.waits, T.removeWaitsUnread);
  }
  assert.equal(
    sheet(
      "p-gone",
      {},
      { schedules: schedules([]), settled: { lists: { state: "reading" }, schedules: schedules([]) } },
    ).removed?.waits,
    T.removeWaitsProjects,
  );
  // A project Paseo's list, as read, still holds is no removed project, also while the tab's projects lack it.
  assert.equal(sheet("p-shop", { projects: [] }).removed, null);
  // The empty ID a document may hold is a removed project too, named in words.
  const empty = messagesSchema.parse({ activeIn: "agentbox", pairs: [pair("", "p-shop")] });
  assert.deepEqual(removedProjects(empty, read(LISTS), []), [""]);
  assert.equal(sheet("", { messages: read(empty) }).title, T.emptyId);
});

test("what is left of a removed project, as Switchboard's summary said it (its projects test)", () => {
  const names = [
    { id: "a", title: "Alpha", rootPath: "/srv/a" },
    { id: "b", title: "Beta", rootPath: "" },
    { id: "c", title: "Gamma", rootPath: "/srv/c" },
  ];
  const rules = { ...AGENT_SCHEDULE_DEFAULTS, enabled: true, allowed: [{ provider: "claude/opus", mode: "plan" }] };
  const doc = messagesSchema.parse({
    activeIn: "agentbox",
    pairs: [pair("a", "c"), pair("a", "b"), pair("b", "a"), pair("a", "a")],
    allowSameProject: { a: true },
    agentSchedules: { a: rules },
  });
  assert.equal(
    leftOf(doc, "a", names, 1),
    "May message Beta, Gamma · receives from Beta · within the project on · agents' schedules on (1 of 3)",
  );
  assert.equal(
    leftOf(messagesSchema.parse({ activeIn: "agentbox" }), "c", names, 0),
    "May message no project · receives from no project · within the project off · agents' schedules off (0 of 3)",
  );
  assert.equal(leftOf(doc, "a", names, null).endsWith("agents' schedules on (at most 3)"), true);
});

test("caps where something is added: the control says why before it is pressed, as the write would refuse it", () => {
  const base = messagesOf(given());
  // The approvals' cap.
  const approvals = Array.from({ length: MAX_APPROVED }, (_, n) => ({ provider: `claude/m${n}`, mode: "plan" }));
  const full = { ...base, agentSchedules: { "p-shop": { ...AGENT_SCHEDULE_DEFAULTS, allowed: approvals } } };
  assert.equal(sheet("p-shop", { messages: read(full) }).approveProblem, `${ROUTE_WRITE_TEXTS.approvedFull}.`);
  assert.equal(
    setAgentScheduleRules(full, "p-shop", (r) => ({
      ...r,
      allowed: [...r.allowed, { provider: "claude/x", mode: "plan" }],
    })).problem,
    ROUTE_WRITE_TEXTS.approvedFull,
  );
  assert.equal(sheet("p-shop").approveProblem, null);
  assert.equal(sheet("p-shop", {}, { lists: { state: "failed" } }).approveProblem, T.listsUnread);
  // The record of projects with rules for agent schedules: a project without its own entry can't get one.
  const record = Object.fromEntries(Array.from({ length: MAX_PROJECTS }, (_, n) => [`p${n}`, AGENT_SCHEDULE_DEFAULTS]));
  const crowded = { ...base, agentSchedules: record };
  const crowdedView = sheet("p-shop", { messages: read(crowded) });
  assert.deepEqual(
    [crowdedView.rulesProblem, crowdedView.approveProblem],
    [`${ROUTE_WRITE_TEXTS.projectsFull}.`, `${ROUTE_WRITE_TEXTS.projectsFull}.`],
  );
  assert.equal(
    setAgentScheduleRules(crowded, "p-shop", (r) => ({ ...r, enabled: true })).problem,
    ROUTE_WRITE_TEXTS.projectsFull,
  );
  // Approvals written twice, also with whitespace around one, as Paseo hands the document over (read by the schema): each
  // shows once, no control is held back for it, and switching off and Remove are taken (RW1).
  const A = { provider: "claude/opus", mode: "plan" };
  const B = { provider: "claude/sonnet", mode: "plan" };
  const twice = messagesSchema.parse({
    ...base,
    agentSchedules: {
      "p-shop": {
        ...AGENT_SCHEDULE_DEFAULTS,
        enabled: true,
        allowed: [A, A, B, { provider: " claude/sonnet", mode: "plan " }],
      },
    },
  });
  const twiceView = sheet("p-shop", { messages: read(twice) });
  assert.deepEqual(
    twiceView.approved.map((a) => a.entry),
    [A, B],
  );
  assert.deepEqual([twiceView.rulesProblem, twiceView.approveProblem], [null, null]);
  assert.equal(setAgentScheduleRules(twice, "p-shop", (r) => ({ ...r, enabled: false })).problem, null);
  assert.equal(setAgentScheduleRules(twice, "p-shop", unapproving(A)).problem, null);
  // Messages within the project: the rule list's cap and the switches' record; switching off always works.
  const pairs = Array.from({ length: MAX_LIST }, (_, n) => pair(`x${n}`, `y${n}`));
  const routesFull = { ...base, pairs, allowSameProject: {} };
  assert.equal(sheet("p-notes", { messages: read(routesFull) }).within.problem, T.full);
  assert.equal(
    setSameProject(routesFull, "p-notes", true, { provider: "claude", model: "opus", mode: "plan" }).problem,
    ROUTE_WRITE_TEXTS.full,
  );
  const switches = {
    ...base,
    allowSameProject: Object.fromEntries(Array.from({ length: MAX_PROJECTS }, (_, n) => [`p${n}`, true])),
  };
  assert.equal(sheet("p-notes", { messages: read(switches) }).within.problem, `${ROUTE_WRITE_TEXTS.projectsFull}.`);
  // Switched on, it can always be switched off, also with the rule list full.
  const withinOn = {
    ...routesFull,
    pairs: [...pairs.slice(1), pair("p-notes", "p-notes")],
    allowSameProject: { "p-notes": true },
  };
  assert.deepEqual(
    [
      sheet("p-notes", { messages: read(withinOn) }).within.on,
      sheet("p-notes", { messages: read(withinOn) }).within.problem,
    ],
    [true, null],
  );
  assert.equal(setSameProject(withinOn, "p-notes", false, null).problem, null);
  assert.equal(sheet("p-notes", {}, { lists: { state: "reading" } }).within.problem, T.listsReading);
});

test("what agents are told shows no address: the address for agents, or the listen address and port, in fixed words", () => {
  const told = sheet(
    "p-shop",
    {},
    {
      instructions: read({
        told: "text" as const,
        text: 'POST http://192.0.2.10:8787/message {"to": "<project>"} and https://agents.example:443/reply',
      }),
    },
  ).told;
  assert.equal(told.text, `POST ${T.agentAddress}/message {"to": "<project>"} and ${T.agentAddress}/reply`);
  assert.equal(withoutAddresses("POST http://[2001:db8::1]:8787/schedules"), `POST ${T.agentAddress}/schedules`);
});

test("a limit typed into its field is kept only as a whole number within its range", () => {
  assert.deepEqual(limitValue("cap", " 5 "), { value: 5 });
  for (const text of ["0", "21", "2.5", "", "x", "-1"])
    assert.deepEqual(limitValue("cap", text), { problem: T.bounds(1, 20) }, text);
  assert.deepEqual(limitValue("minIntervalMinutes", "4"), { problem: T.bounds(5, 10080) });
  assert.deepEqual(limitValue("maxExpiryDays", "90"), { value: 90 });
});

test("N2 for the sheet: no address, port, token or folder path of any document or read reaches what the sheet shows, for any project of any host", () => {
  fc.assert(
    fc.property(anyHost, fc.nat(), fc.boolean(), ({ s, inputs: i }, pick, agentAddress) => {
      if (i.messages.state !== "read") return;
      const messages = i.messages.value;
      const model = connectionsModel(i);
      const ids = [...i.projects.map((p) => p.id), ...messages.pairs.map((r) => r.toProject)];
      const projectId = ids.length === 0 ? "p" : ids[pick % ids.length]!;
      const lists: Lists = {
        projects: i.projects.map((p) => ({ projectId: p.id, name: p.title, rootPath: p.rootPath })),
        providers: LISTS.providers,
      };
      const view = sheetView({
        projectId,
        projects: i.projects,
        messages,
        vault: i.vault,
        routes: model.routes ?? [],
        jobStatus: i.jobStatus,
        lists: read(lists),
        listsLatest: read(lists),
        schedules: read({ schedules: [row("s1", projectId)], usable: true, listed: true }),
        settled: { lists: read(lists), schedules: read({ schedules: [], usable: true, listed: true }) },
        // What the server tells its agents, made as the server makes it, with messages on so it names the address:
        // the address for agents, or without one the listen address and port.
        instructions: read(
          shownInstructions(
            instructionsAnswer(
              { ...messages, stage2Enabled: true, agentAddress: agentAddress ? messages.agentAddress : null },
              projectId,
              paseoProjects(i.projects),
            ),
          ),
        ),
        // The messages service on a host of the secrets: no text of the sheet names a service's host.
        catalog: read([listed(messages.messagesService ?? "switchboard", s.listen)]),
      });
      const all = stringsIn(view);
      for (const secret of [s.url, s.proxy, s.gateway, s.path, s.token, s.preview, s.listen, s.agent, s.port]) {
        assert.equal(
          all.find((text) => text.includes(secret)),
          undefined,
          secret,
        );
      }
    }),
    params,
  );
});

const ROOT = join(import.meta.dirname, "..");

/** The tab's projects as Paseo's list holds them for the server: the fields `instructionsAnswer` reads. */
function paseoProjects(projects: readonly { id: string; title: string; rootPath: string }[]): PaseoProject[] {
  return projects.map(
    (p) => ({ projectId: p.id, projectDisplayName: p.title, projectRootPath: p.rootPath }) as unknown as PaseoProject,
  );
}

/** What the sheet may write, by the function that makes the change, for each of its writes (`useSheetWrites`). */
const SHEET_WRITES: Record<string, { from: string; names: readonly string[] }> = {
  messages: {
    from: "../shared/switchboard/settings",
    names: ["setRoute", "removeRoute", "setRouteDetails", "setSameProject"],
  },
  schedules: { from: "../shared/switchboard/settings", names: ["setAgentScheduleRules"] },
  forget: { from: "../shared/switchboard/settings", names: ["withoutProject"] },
  vault: { from: "../shared/assignment", names: ["addSingleService"] },
};

/**
 * The projects each function is given after the document: the sheet's own (`id`), then, for a route, the project it
 * goes to (the tick's, or the route's `to` in Details).
 */
const PROJECT_ARGUMENTS: Record<string, readonly (readonly string[])[]> = {
  setRoute: [["id"], ["tick.id"]],
  removeRoute: [["id"], ["tick.id", "asking.to"]],
  setRouteDetails: [["id"], ["to"]],
  setSameProject: [["id"]],
  setAgentScheduleRules: [["id"]],
  withoutProject: [["id"]],
  addSingleService: [["id"]],
};

/**
 * Where the sheet's code (as the compiler parses it) writes anything but what `SHEET_WRITES` names: a call of a write
 * of `useSheetWrites` whose change is not `(doc) => one of its functions(doc, …)` with the projects `PROJECT_ARGUMENTS`
 * names, an `id` that is not the sheet's project (every binding of `id` is `projectId: id`, every `projectId` handed to
 * a piece of the sheet is `id`), a function of those not imported from its module, the writes handed on under another
 * name or kept in a variable, the reads' delete used but as `useSheetWrites`' own, `useSheetWrites` exported or called
 * more than once, or one of the page's updaters (`updates`) used but in `updateChanged` with the change it was given (the
 * messages document's with its refusal worded by the phase, `phaseWorded(change, jobStatus)`, MT1; the Agent Vault
 * document's in the sheet's words, `addServiceWorded(change)`, as its preview says it).
 * Also the functions the sheet's writes call (`used`).
 */
function sheetWrites(code: string): { problems: string[]; used: Set<string> } {
  const source = parseSource(SHEET, code);
  const problems: string[] = [];
  const used = new Set<string>();
  for (const node of nodesIn(source)) {
    if (ts.isIdentifier(node) && node.text === "id") {
      const parent = node.parent;
      const declared =
        (ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isVariableDeclaration(parent)) &&
        parent.name === node;
      if (
        declared &&
        !(
          ts.isBindingElement(parent) &&
          parent.propertyName !== undefined &&
          printed(parent.propertyName) === "projectId"
        )
      )
        problems.push(`id declared as ${printed(parent)}`);
    }
    if (
      ts.isJsxAttribute(node) &&
      printed(node.name) === "projectId" &&
      (node.initializer === undefined || printed(node.initializer) !== "{id}")
    )
      problems.push(`projectId handed on as ${printed(node)}`);
    if (ts.isPropertyAccessExpression(node) && node.name.text === "remove" && printed(node.expression) === "reads") {
      const call = node.parent;
      const ok =
        ts.isCallExpression(call) && call.arguments.includes(node) && printed(call.expression) === "useSheetWrites";
      if (!ok) problems.push(`reads.remove used as ${printed(call)}`);
    }
  }
  const imported = new Map<string, string>();
  for (const d of source.statements.filter(ts.isImportDeclaration)) {
    const bindings = d.importClause?.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings))
      for (const e of bindings.elements)
        imported.set(e.name.text, `${(e.propertyName ?? e.name).text} from ${printed(d.moduleSpecifier).slice(1, -1)}`);
  }
  for (const node of nodesIn(source)) {
    if (!ts.isIdentifier(node) || node.text !== "writes") continue;
    const parent = node.parent;
    // Declared (a parameter, a destructured prop or the hook's result), handed to a component as `writes={writes}`, or a member read.
    if (
      (ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isVariableDeclaration(parent)) &&
      parent.name === node
    )
      continue;
    if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent) && printed(parent.parent.name) === "writes")
      continue;
    if ((ts.isPropertySignature(parent) || ts.isJsxAttribute(parent)) && parent.name === node) continue;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      const write = parent.name.text;
      if (write === "busy") continue;
      const call = parent.parent;
      if (write === "remove" && ts.isCallExpression(call) && call.expression === parent) continue;
      const allowed = SHEET_WRITES[write];
      if (allowed === undefined || !ts.isCallExpression(call) || call.expression !== parent) {
        problems.push(`writes.${write} used as ${printed(call)}`);
        continue;
      }
      const change = call.arguments[0];
      const body =
        change !== undefined && ts.isArrowFunction(change) && change.parameters.length === 1 && !ts.isBlock(change.body)
          ? change.body
          : null;
      const doc = change !== undefined && ts.isArrowFunction(change) ? printed(change.parameters[0]!.name) : null;
      const made = body !== null && ts.isCallExpression(body) && ts.isIdentifier(body.expression) ? body : null;
      const callee = made === null ? null : (made.expression as ts.Identifier).text;
      const projects = callee === null ? undefined : PROJECT_ARGUMENTS[callee];
      const fits =
        made !== null &&
        callee !== null &&
        allowed.names.includes(callee) &&
        printed(made.arguments[0] ?? made) === doc &&
        projects !== undefined &&
        projects.every(
          (names, at) => made.arguments[at + 1] !== undefined && names.includes(printed(made.arguments[at + 1]!)),
        );
      if (!fits) {
        problems.push(`writes.${write}: ${change === undefined ? "nothing" : printed(change)}`);
      } else if (imported.get(callee!) !== `${callee} from ${allowed.from}`)
        problems.push(`${callee} is not imported from ${allowed.from}`);
      else used.add(callee!);
      continue;
    }
    problems.push(`writes handed on: ${printed(parent)}`);
  }
  // useSheetWrites: one, not exported, called once.
  const hooks = source.statements.filter(
    (n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === "useSheetWrites",
  );
  if (hooks.length !== 1) return { problems: [...problems, `useSheetWrites declared ${hooks.length} times`], used };
  const hook = hooks[0]!;
  if (hook.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) problems.push("useSheetWrites is exported");
  const calls = nodesIn(source).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "useSheetWrites");
  if (calls.length !== 1) problems.push(`useSheetWrites called ${calls.length} times`);
  // The page's two updaters are handed to it alone, and each is used only in updateChanged, with the change it was given.
  const changes: Record<string, string> = {
    "updates.messages": "phaseWorded(change, jobStatus)",
    "updates.vault": "addServiceWorded(change)",
  };
  for (const use of nodesIn(source)) {
    if (!ts.isIdentifier(use) || use.text !== "updates") continue;
    const at = use.parent;
    if ((ts.isPropertySignature(at) || (ts.isParameter(at) && at.parent === hook)) && at.name === use) continue;
    const call = at.parent;
    const first = ts.isCallExpression(call) && call.arguments[0] === at ? printed(call.expression) : null;
    const change = changes[printed(at)];
    if (first === "useSheetWrites" && printed(at) === "props.updates") continue;
    if (first === "updateChanged" && printed((call as ts.CallExpression).arguments[1]!) === change) continue;
    problems.push(`${printed(at)} used as ${printed(call)}`);
  }
  return { problems, used };
}

const sheetWriteProblems = (code: string) => sheetWrites(code).problems;

test("N7: the sheet writes only the project's routes, messages within it, its rules for agent schedules and Add the Service, each through its named function, from its one writer", () => {
  const code = readFileSync(join(ROOT, SHEET), "utf8");
  assert.deepEqual(sheetWriteProblems(code), []);
  // Every write the sheet has is found: the named functions, each of them used.
  assert.deepEqual(
    [...sheetWrites(code).used].sort(),
    Object.values(SHEET_WRITES)
      .flatMap((w) => w.names)
      .sort(),
  );
});

test("N7: the check of the sheet's writes fails on each planted write of something else, however it is written", () => {
  const code = readFileSync(join(ROOT, SHEET), "utf8");
  // The sheet as it is passes, so each planted write is what fails.
  assert.deepEqual(sheetWriteProblems(code), []);
  const plant = (from: string, to: string) => {
    assert.ok(code.includes(from), from);
    return sheetWriteProblems(code.replace(from, to));
  };
  const remove = "writes.messages((doc) => removeRoute(doc, id, tick.id))";
  const PROPS = "const { projectId: id, projects, vault, revision, pace, shown, theme, close } = props;";
  const cases = [
    // A change of its own, another document's function, a block body, another argument than the document.
    plant(remove, "writes.messages((doc) => ({ values: { ...doc, stage2Enabled: false }, problem: null }))"),
    plant(remove, "writes.messages((doc) => turnOff(doc))"),
    plant(remove, "writes.messages((doc) => { return removeRoute(doc, id, tick.id); })"),
    plant(remove, "writes.messages((doc) => removeRoute(props.messages, id, tick.id))"),
    plant(
      "writes.vault((doc) => addSingleService(doc, id, service, services))",
      "writes.vault((doc) => setAssignment(doc, id, null))",
    ),
    plant("writes.forget((doc) => withoutProject(doc, id))", "writes.forget((doc) => removeRoute(doc, id, id))"),
    // A function of that name from elsewhere, the writes kept or handed on under another name.
    plant(
      'import { addSingleService, type AddServiceProblem } from "../shared/assignment";',
      'import { addSingleService, type AddServiceProblem } from "../shared/settings";',
    ),
    plant(remove, "((w) => w.messages((doc) => removeRoute(doc, id, tick.id)))(writes)"),
    plant(remove, "(() => { const w = writes; return w; })()"),
    // An updater used beside updateChanged, for the other document, with another change or kept; a second hook call.
    plant("const toast = useToast();", "const toast = useToast();\n  void updates.messages((doc) => doc);"),
    plant("const toast = useToast();", "const toast = useToast();\n  const { vault } = updates;"),
    plant(PROPS, PROPS.replace("projectId: id,", "projectId: id, updates,")),
    plant(
      "updateChanged(updates.vault, addServiceWorded(change), SETTINGS_TEXTS.notSaved)",
      "updateChanged(updates.messages, addServiceWorded(change), SETTINGS_TEXTS.notSaved)",
    ),
    plant(
      "updateChanged(updates.vault, addServiceWorded(change), SETTINGS_TEXTS.notSaved)",
      "updateChanged(updates.vault, addServiceWorded((doc) => ({ values: doc, problem: null })), SETTINGS_TEXTS.notSaved)",
    ),
    // Add the Service's refusal worded otherwise than its preview says it.
    plant(
      "updateChanged(updates.vault, addServiceWorded(change), SETTINGS_TEXTS.notSaved)",
      "updateChanged(updates.vault, ownWords(change), SETTINGS_TEXTS.notSaved)",
    ),
    plant(
      "updateChanged(updates.messages, phaseWorded(change, jobStatus), SETTINGS_TEXTS.notSaved)",
      "updateChanged(updates.messages, phaseWorded((doc) => ({ values: doc, problem: null }), jobStatus), SETTINGS_TEXTS.notSaved)",
    ),
    plant(
      "updateChanged(updates.messages, phaseWorded(change, jobStatus), SETTINGS_TEXTS.notSaved)",
      "updateChanged(updates.messages, change, SETTINGS_TEXTS.notSaved)",
    ),
    // The rules of its schedules written as a change of its messages, so their failure would stand at the wrong row.
    plant(
      "writes.schedules((doc) => setAgentScheduleRules(doc, id, unapproving(a.entry)))",
      "writes.messages((doc) => setAgentScheduleRules(doc, id, unapproving(a.entry)))",
    ),
    plant(
      "const [asked, setAsked] = useState<string | null>(null);",
      "const [asked, setAsked] = useState<string | null>(null);\n  const again = useSheetWrites(props.updates, props, jobStatus, close, reads.remove);",
    ),
    // Another project's route or entry: the ends swapped, a tick's project as the sheet's, an id of another source.
    plant(remove, "writes.messages((doc) => removeRoute(doc, tick.id, id))"),
    plant(
      "writes.messages((doc) => setRouteDetails(doc, id, to, { model }))",
      "writes.messages((doc) => setRouteDetails(doc, to, id, { model }))",
    ),
    plant(
      "writes.forget((doc) => withoutProject(doc, id))",
      "writes.forget((doc) => withoutProject(doc, view.ticks[0]!.id))",
    ),
    plant(PROPS, `${PROPS.replace("projectId: id, ", "")}\n  const id = props.projects[0]!.id;`),
    plant(
      "projectId={id}\n            refs={props.refs}",
      "projectId={view.ticks[0]!.id}\n            refs={props.refs}",
    ),
    // The reads' delete used beside the one writer, which skips its lock.
    plant("onConfirm={() => writes.remove(deleting.id, kept)}", "onConfirm={() => void reads.remove(deleting.id)}"),
  ];
  for (const problems of cases) assert.notDeepEqual(problems, []);
});

/** An attribute's value, printed, parsed back as one expression. */
function expressionOf(text: string): ts.Expression {
  const file = parseSource("attribute.tsx", `(${text});`);
  const statement = file.statements[0];
  assert.ok(statement !== undefined && ts.isExpressionStatement(statement), text);
  let expression = statement.expression;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return expression;
}

/** The operands of a chain of `operator` at the top of `expression` (itself when it is not such a chain). */
function operandsOf(expression: ts.Expression, operator: ts.SyntaxKind): ts.Expression[] {
  let at = expression;
  while (ts.isParenthesizedExpression(at)) at = at.expression;
  return ts.isBinaryExpression(at) && at.operatorToken.kind === operator
    ? [...operandsOf(at.left, operator), ...operandsOf(at.right, operator)]
    : [at];
}

const isLocked = (e: ts.Expression) => ts.isIdentifier(e) && e.text === "locked";
const isNotLocked = (e: ts.Expression) =>
  ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken && isLocked(e.operand);

/** Whether a control's attributes lock it while `locked`: `disabled` or `locked` that is `locked` or has it as an
 * operand of a top-level `||`, or `editable` that is `!locked` or has it as an operand of a top-level `&&`. */
function lockedBy(attributes: ReadonlyMap<string, string>): boolean {
  const held = (name: string, operator: ts.SyntaxKind, holds: (e: ts.Expression) => boolean) => {
    const value = attributes.get(name);
    return value !== undefined && operandsOf(expressionOf(value), operator).some(holds);
  };
  return (
    held("disabled", ts.SyntaxKind.BarBarToken, isLocked) ||
    held("locked", ts.SyntaxKind.BarBarToken, isLocked) ||
    held("editable", ts.SyntaxKind.AmpersandAmpersandToken, isNotLocked)
  );
}

/**
 * The controls of the sheet's code that write (any `on…` handler that calls a write of `useSheetWrites`, itself or
 * through a name of its function, however many names deep, also one a piece of the sheet is given, as `MayMessage` its
 * `onWithin`) without being locked by `locked` (`lockedBy`): an element's, and a row's button or switch, an object with
 * its `disabled` beside the handler. A handler that a function is given (`rowOf`) counts as one that writes. Each as
 * `Tag: handler`, a row's as `row: handler`.
 */
function unlockedWrites(code: string): string[] {
  const source = parseSource(SHEET, code);
  const holder = (node: ts.Node): ts.Node => {
    let at = node.parent;
    while (at !== undefined && !ts.isFunctionDeclaration(at)) at = at.parent;
    return at ?? source;
  };
  /** The handlers the pieces of the sheet are given that write, as `Piece handler`. */
  const handed = new Set<string>();
  /** Whether the handler calls a write, itself or through the names of its function it uses, however deep. */
  const writes = (value: string, fn: ts.Node): boolean => {
    const piece = ts.isFunctionDeclaration(fn) ? fn.name?.text : undefined;
    const names = new Map(
      nodesIn(fn).flatMap((n) =>
        ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined
          ? [[n.name.text, n.initializer] as const]
          : [],
      ),
    );
    const seen = new Set<string>();
    const todo: ts.Node[] = [expressionOf(value)];
    for (let node = todo.pop(); node !== undefined; node = todo.pop()) {
      for (const inner of nodesIn(node)) {
        if (
          ts.isPropertyAccessExpression(inner) &&
          ts.isIdentifier(inner.expression) &&
          inner.expression.text === "writes" &&
          ["messages", "schedules", "vault", "remove", "forget"].includes(inner.name.text)
        )
          return true;
        if (ts.isIdentifier(inner) && handed.has(`${piece} ${inner.text}`)) return true;
        if (ts.isIdentifier(inner) && !seen.has(inner.text) && names.has(inner.text)) {
          seen.add(inner.text);
          todo.push(names.get(inner.text)!);
        }
      }
    }
    return false;
  };
  /** The buttons and switches of rows, as the elements of the sheet are read: their properties by name, printed. */
  const rowControls = nodesIn(source)
    .filter((node) => ts.isObjectLiteralExpression(node))
    .map((node) => {
      const attributes = new Map(
        node.properties.flatMap((property) =>
          ts.isPropertyAssignment(property)
            ? [[printed(property.name), printed(property.initializer)] as const]
            : ts.isShorthandPropertyAssignment(property)
              ? [[property.name.text, property.name.text] as const]
              : [],
        ),
      );
      return { tag: "row", attributes, node };
    });
  const parameters = new Set(
    nodesIn(source).flatMap((n) => (ts.isParameter(n) && ts.isIdentifier(n.name) ? [n.name.text] : [])),
  );
  const writingRows = () =>
    rowControls.flatMap((element) =>
      [...element.attributes]
        .filter(
          ([handler, value]) =>
            /^on[A-Z]/.test(handler) && (parameters.has(value) || writes(value, holder(element.node))),
        )
        .map(([handler, value]) => ({ element, handler, value })),
    );
  const writing = () =>
    jsxIn(source).flatMap((element) =>
      [...element.attributes]
        .filter(([handler, value]) => /^on[A-Z]/.test(handler) && writes(value, holder(element.node)))
        .map(([handler, value]) => ({ element, handler, value })),
    );
  // One piece may hand such a handler on to the next.
  for (let size = -1; size !== handed.size;) {
    size = handed.size;
    for (const { element, handler } of writing()) handed.add(`${element.tag} ${handler}`);
  }
  return [...writing(), ...writingRows()]
    .filter(({ element }) => !lockedBy(element.attributes))
    .map(({ element, value }) => `${element.tag}: ${value}`);
}

/** `useSheetWrites` of `p-shop` on a host of its own, its documents written when the test says so. */
function writesOf(host: string) {
  type Write<P> = (change: (doc: object) => { values: object; problem: P | null }, then?: () => void) => void;
  let written: Promise<unknown> = Promise.resolve();
  const answers: ((ok: boolean) => void)[] = [];
  const toasts: string[] = [];
  const update = (change: (doc: object) => object) => {
    change({});
    return new Promise<boolean>((resolve) => answers.push(resolve));
  };
  const use = mounted<
    unknown[],
    {
      busy: boolean;
      vault: Write<AddServiceProblem>;
      messages: Write<string>;
      schedules: Write<string>;
      forget: Write<string>;
      remove(id: string, then: () => void): void;
    }
  >(SHEET, "useSheetWrites", {
    ...{ projectWrite, updateChanged, addServiceWorded, phaseWorded, SETTINGS_TEXTS },
    useProjectWriting: (of: string, part: string, id: string) => keptOn(of).writing.has(`${part}:${id}`),
    useDialogWrite: () => ({ busy: false, send: (run: () => Promise<boolean>) => void (written = run()) }),
    useToast: () => ({ error: (said: string) => toasts.push(said) }),
  });
  const deletes = () => new Promise((resolve) => answers.push((ok) => resolve(ok ? null : "It is gone already.")));
  return {
    writes: () =>
      use({ vault: update, messages: update }, { hostId: host, projectId: "p-shop" }, JOB_ACTIVE, assert.fail, deletes),
    /** The write under way answers. */
    answer: async (ok: boolean) => {
      answers.shift()!(ok);
      await written;
    },
    settled: () => written,
    toasts,
    unsaved: () => [...keptOn(host).tab.unsaved].map(([key, { said }]) => [key, said]),
  };
}

test("B51: a service added in the sheet clears what the project's row in Boxes says of its services, and one refused says so there", async () => {
  const problem: AddServiceProblem = { kind: "not-in-catalog", service: "gone" };
  const { writes, answer, unsaved } = writesOf("host-connections");
  writes().vault((values) => ({ values, problem }));
  await answer(true);
  assert.deepEqual(unsaved(), [["services:p-shop", CONNECTION_TEXTS.sheet.addRefused(problem)]]);
  writes().vault((values) => ({ values, problem: null }));
  await answer(true);
  assert.deepEqual(unsaved(), []);
});

test("B51: every other write of a project's messages stands at its row in Boxes too when it fails, each in its own part, and while it runs every control is locked in a sheet opened meanwhile", async () => {
  const { writes, answer, unsaved, toasts } = writesOf("host-messages");
  const change = (values: object) => ({ values, problem: null });
  const cases: [string, () => void, string][] = [
    ["messages", () => writes().messages(change), SETTINGS_TEXTS.notSaved],
    ["schedules", () => writes().schedules(change), SETTINGS_TEXTS.notSaved],
    ["schedules", () => writes().remove("s1", assert.fail), "It is gone already."],
    ["messages", () => writes().forget(change), SETTINGS_TEXTS.notSaved],
  ];
  for (const [part, write, said] of cases) {
    assert.equal(writes().busy, false);
    write();
    // The sheet of before is closed: this one is asked anew.
    assert.equal(writes().busy, true, `${part} runs`);
    await answer(false);
    assert.deepEqual([unsaved(), toasts.splice(0), writes().busy], [[[`${part}:p-shop`, said]], [said], false]);
    write();
    await answer(true);
    assert.deepEqual([unsaved(), toasts], [[], []]);
  }
});

test("D4: while a write of the sheet runs, and while the job is turned off, every control of the sheet that writes is locked", () => {
  const code = readFileSync(join(ROOT, SHEET), "utf8");
  assert.deepEqual(unlockedWrites(code), []);
  // The lock is the write's busy flag or the job not here, and every row and every field takes it.
  assert.deepEqual(initializers(functionIn(SHEET, "useProjectMessages"), "locked").map(printed), [
    "writes.busy || !view.editable",
  ]);
  const rowOf = printed(initializers(functionIn(SHEET, "MayMessage"), "rowOf")[0]!);
  assert.match(rowOf, /disabled: locked \|\| tick\.disabled, onChange: onPress/);
  assert.match(rowOf, /disabled: locked, onPress/);
  // And the check sees a control that writes without it.
  const forget = "disabled={locked || waits !== null || nothing}";
  const planted = code.replace(forget, "disabled={waits !== null || nothing}");
  assert.notEqual(planted, code);
  assert.deepEqual(unlockedWrites(planted).length, 1);
  const field = code.replace("editable={!locked && view.rulesProblem === null}", "editable");
  assert.notEqual(field, code);
  assert.deepEqual(unlockedWrites(field).length, 2);
  // The switches of the projects, which are given what they do, and the rows' button and switch themselves.
  const within = code.replace(
    "locked={locked}\n            writes={writes}\n            onTick",
    "writes={writes}\n            onTick",
  );
  assert.notEqual(within, code);
  assert.deepEqual(unlockedWrites(within).sort(), ["MayMessage: press", "MayMessage: switchWithin"]);
  const rows: [string, string][] = [
    ["disabled: locked || tick.disabled, onChange", "disabled: tick.disabled, onChange"],
    ["disabled: locked, onPress }", "onPress }"],
    ["disabled: locked || doubled,\n              onChange", "disabled: doubled,\n              onChange"],
    ["disabled: locked || (!view.schedulesOn", "disabled: (!view.schedulesOn"],
    ["disabled: locked || services === null", "disabled: services === null"],
    ["disabled: locked || view.approveProblem", "disabled: view.approveProblem"],
  ];
  for (const [from, to] of rows) {
    const row = code.replace(from, to);
    assert.notEqual(row, code, from);
    assert.deepEqual(unlockedWrites(row).length, 1, from);
  }
  // A write reached through a name of its function, and one on another handler.
  const named = code
    .replace("onConfirm={() => writes.forget((doc) => withoutProject(doc, id))}", "onConfirm={() => forgetIt()}")
    .replace(
      "const { lines: planned, note } = view.agentSchedules;\n  return (\n    <Dialog",
      "const { lines: planned, note } = view.agentSchedules;\n  const forgetIt = () => writes.forget((doc) => withoutProject(doc, id));\n  return (\n    <Dialog",
    )
    .replace(forget, "disabled={waits !== null || nothing}");
  assert.ok(named.includes("const forgetIt") && !named.includes(forget));
  assert.deepEqual(unlockedWrites(named).length, 1);
  assert.deepEqual(unlockedWrites(field.replace("onBlur={keep}", "onFocus={keep}")).length, 2);
  // A lock that does not hold it: `locked` under `&&` for disabled, `!locked` under `||` for editable.
  const weak = code.replace(forget, "disabled={locked && waits !== null}");
  assert.notEqual(weak, code);
  assert.deepEqual(unlockedWrites(weak).length, 1);
  const weakField = code.replace(
    "editable={!locked && view.rulesProblem === null}",
    "editable={!locked || view.rulesProblem === null}",
  );
  assert.notEqual(weakField, code);
  assert.deepEqual(unlockedWrites(weakField).length, 2);
});

test("N15: the sheet can always be closed: Done, its dialog's own close and Cancel of each question take no lock, also while a write runs", () => {
  const source = parseSource(SHEET, readFileSync(join(ROOT, SHEET), "utf8"));
  const sheet = functionIn("client/project-sheet.tsx", "Sheet");
  assert.deepEqual(
    ["Dialog", "DialogDone"].flatMap((tag) => jsxIn(sheet, tag).map((e) => [e.tag, e.attributes.get("close")])),
    [
      ["Dialog", "sheet.close"],
      ["DialogDone", "sheet.close"],
    ],
  );
  const closing = jsxIn(functionIn("client/visuals.tsx", "DialogDone"), "Button");
  assert.deepEqual(
    closing.map((e) => [
      e.attributes.get("onPress"),
      e.attributes.get("label"),
      e.attributes.has("disabled"),
      e.attributes.has("work"),
    ]),
    [["close", "DIALOG_TEXTS.done", false, false]],
  );
  assert.deepEqual(
    jsxIn(source, "Dialog").map((e) => e.attributes.get("close")),
    ["answered", "kept", "close"],
  );
  assert.deepEqual(
    jsxIn(source, "DialogButtons").map((e) => e.attributes.get("close")),
    ["answered", "kept", "close"],
  );
  assert.deepEqual(initializers(source, "answered").map(printed), ["() => setAsked(null)"]);
  assert.deepEqual(initializers(source, "kept").map(printed), ["() => setDeleting(null)"]);
  // The dialog's buttons lock what they confirm, never Cancel.
  const cancel = jsxIn(functionIn("client/visuals.tsx", "DialogButtons"), "Button").filter(
    (e) => e.attributes.get("onPress") === "close",
  );
  assert.deepEqual(
    cancel.map((e) => [...e.attributes.keys()]),
    [["label", "onPress", "theme"]],
  );
});

// ---- Cost at the schema's limits ---------------------------------------------------------------

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const pad = (i: number) => String(i).padStart(5, "0");
const manyProjects = (n: number) =>
  range(n).map((i) => ({ id: `p${i}`, rootPath: `/srv/projects/box-${pad(i)}`, title: `Project ${pad(i)}` }));
/**
 * Paseo's lists of `projects`, with `providers` providers of `models` models and as many modes each (at least two),
 * each provider listed twice, and each model and mode twice in its provider: the second of an ID after all the
 * firsts, so a lookup by ID that keeps the first meets the duplicates. The default model and the plan mode come last.
 */
const manyLists = (
  projects: readonly { id: string; title: string; rootPath: string }[],
  providers: number,
  models: number,
): Lists => {
  const twice = <T>(items: T[]) => [...items, ...items];
  const modes = Math.max(2, models);
  const listed = range(providers).map((i) => ({
    provider: `prov${i}`,
    label: `Provider ${i}`,
    models: twice(range(models).map((m) => ({ id: `model-${m}`, label: `Model ${m}`, isDefault: m === models - 1 }))),
    modes: twice(
      range(modes).map((m) =>
        m === modes - 1 ? { id: "plan", label: "Plan" } : { id: `mode-${m}`, label: `Mode ${m}` },
      ),
    ),
  }));
  return {
    projects: projects.map((p) => ({ projectId: p.id, name: p.title, rootPath: p.rootPath })),
    providers: twice(listed),
  };
};

/** The project a removed project's sheet is of: none of Paseo's lists holds it, the messages document does. */
const GONE = "gone";

/**
 * The sizes of `manySheet`'s lists, and whose agent the routes and the approvals name: all the last provider's last
 * model, or each route and approval a provider or a model of its own (`spread`), the last first.
 */
interface SheetShape {
  projects: number;
  out: number;
  providers: number;
  models: number;
  approvals: number;
  records: number;
  catalog: number;
  spread: "none" | "providers" | "models";
}
/** The schema's caps (Paseo's projects, which have none, at 1000): the sheet that shows every branch. */
const SHEET_CAPS: SheetShape = {
  projects: 1000,
  out: MAX_LIST,
  providers: 5,
  models: 20,
  approvals: MAX_APPROVED,
  records: MAX_PROJECTS,
  catalog: MAX_CATALOG,
  spread: "none",
};
/**
 * Each list short, for a cost case to grow some of them: the work of the others counts in the time at the smallest
 * size, and the less it is, the clearer a walk shows in how the time grows.
 */
const SHEET_SHORT: SheetShape = {
  projects: 10,
  out: 5,
  providers: 1,
  models: 1,
  approvals: 1,
  records: 2,
  catalog: 2,
  spread: "none",
};

/**
 * The sheets of the last of `projects` projects and of a removed one, with `out` routes from the last to the first
 * `out` projects (past the others, to projects Paseo does not list), their states from the tab's model, `providers`
 * providers of `models` models each in Paseo's lists (`manyLists`), the routes' agent in plan mode the last provider's
 * last model or, `spread`, a provider or a model of its own each, `approvals` approvals of the last project naming
 * models and modes no list holds, `records` projects in each record by project, `projects` of Paseo's agent schedules,
 * half of them the last project's, and Add the Service asked for the last of a catalog of `catalog` services by a
 * project with its own list of the others, up to one short of `MAX_ENTRIES`. A list past its cap is set after the
 * schema read the document at the caps, as the schema refuses it: the sheet does not hold the cap itself.
 */
function manySheet(shape: SheetShape): SheetInputs[] {
  const { projects: n, out, providers, models, approvals, records: recordCount, catalog: catalogCount, spread } = shape;
  const projects = manyProjects(n);
  const id = `p${n - 1}`;
  /** The agent of the `i`th route or approval, the last first where each has its own. */
  const agentOf = (i: number) => ({
    provider: `prov${spread === "providers" ? providers - 1 - (i % providers) : providers - 1}`,
    model: `model-${spread === "models" ? models - 1 - (i % models) : models - 1}`,
    mode: "plan",
  });
  const records = <T>(value: T) =>
    Object.fromEntries([id, GONE, ...range(recordCount - 2).map((i) => `gone-${i}`)].map((k) => [k, value]));
  const catalog = range(catalogCount).map((i) => listed(`svc-${pad(i)}`, `s${i}.example.com`));
  const capped = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).slice(0, MAX_PROJECTS));
  const pairs = range(out).map((i) => pair(id, i < n - 1 ? `p${i}` : `x${i}`, agentOf(i)));
  const allowed = range(approvals).map((i) => {
    const { provider, model } = agentOf(i);
    return { provider: `${provider}/${model}-${i}`, mode: `mode-x${i}` };
  });
  const scheduleRules = {
    ...records({ ...AGENT_SCHEDULE_DEFAULTS, enabled: true }),
    [id]: { ...AGENT_SCHEDULE_DEFAULTS, enabled: true, allowed },
  };
  const parsed = messagesSchema.parse({
    activeIn: "agentbox",
    stage2Enabled: true,
    messagesService: `svc-${pad(catalogCount - 1)}`,
    pairs: pairs.slice(0, MAX_LIST),
    allowSameProject: capped(records(true)),
    agentSchedules: {
      ...capped(scheduleRules),
      [id]: { ...scheduleRules[id]!, allowed: allowed.slice(0, MAX_APPROVED) },
    },
  });
  const messages: MessagesSettings = {
    ...parsed,
    pairs,
    allowSameProject: records(true),
    agentSchedules: scheduleRules,
  };
  const notes = read(
    messages.pairs.map(({ fromProject, toProject, provider, model, mode }) => ({
      rule: { fromProject, toProject, provider, model, mode },
      notes: [],
    })),
  );
  const tab = given();
  const model = connectionsModel({
    ...tab,
    projects,
    boxes: { state: "failed" },
    vault: { state: "reading" },
    claude: { state: "reading" },
    messages: read(messages),
    notes,
    listener: read(LISTENING),
    jobStatus: JOB_ACTIVE,
  });
  const vault = valueOf(tab.vault);
  const own = catalog.slice(0, Math.min(MAX_ENTRIES, catalogCount) - 1).map((s) => s.name);
  const assignments = Object.fromEntries(range(recordCount).map((i) => [i === 0 ? id : `gone-${i}`, own]));
  const lists = read(manyLists(projects, providers, models));
  const schedules = read({
    schedules: range(n).map((i) => row(`s${i}`, i % 2 === 0 ? id : `p${i - 1}`)),
    usable: true,
    listed: true,
  });
  const sheetOf = (projectId: string): SheetInputs => ({
    projectId,
    projects,
    messages,
    vault: read({ ...vault, defaultServices: [], assignments }),
    routes: model.routes ?? [],
    jobStatus: JOB_ACTIVE,
    lists,
    listsLatest: lists,
    schedules,
    settled: { lists, schedules },
    instructions: read({ told: "none" as const, why: "nothing" as const }),
    catalog: read(catalog),
  });
  return [sheetOf(id), sheetOf(GONE)];
}

/**
 * The sizes of a case that grows lists together: a hundredfold, so a walk over one list per entry of another, a step of
 * a nanosecond or two against microseconds of the sheet's work per entry, grows clearly past the bound; from 300, so the
 * smallest size runs often enough in its timing to be compiled at its best even when the largest fails at once.
 */
const JOINED_SIZES = [300, 30_000];

/**
 * The cost cases of the sheet, each from `SHEET_SHORT` with some lists grown to `n`: each list alone, then the lists a
 * lookup of the sheet joins together (a tick finds its route, a stale route its project, a route or an approval its
 * provider and model, a project of the records its project), as a walk over one list per entry of another grows faster
 * than linear only while both grow. Paseo's projects (with as many agent schedules) and its providers and models have no
 * cap, so they go far past any real host; the routes out, the approvals, the records by project and the catalog go a
 * hundred times past the caps the schemas hold, as the sheet reads them without holding a cap itself. Each list alone
 * grows a hundredfold too, as the joined lists do (`JOINED_SIZES`): at tenfold, a walk over one list per entry with a
 * cheap step stays within the bound against the sheet's work per entry.
 */
const SHEET_CASES: ReadonlyArray<{
  unit: string;
  sizes: Sizes;
  shape: (n: number) => Partial<SheetShape>;
}> = [
  {
    unit: "projects with as many agent schedules",
    sizes: { at: [1000, 100_000], ceilingMs: 4000 },
    shape: (projects) => ({ projects }),
  },
  { unit: "providers", sizes: { at: [1000, 100_000], ceilingMs: 3000 }, shape: (providers) => ({ providers }) },
  {
    unit: "models and modes of one provider",
    sizes: { at: [1000, 100_000], ceilingMs: 2000 },
    shape: (models) => ({ models }),
  },
  { unit: "routes out", sizes: { at: [MAX_LIST, 100 * MAX_LIST], ceilingMs: 2000 }, shape: (out) => ({ out }) },
  {
    unit: "approvals",
    sizes: { at: [MAX_APPROVED, 100 * MAX_APPROVED], ceilingMs: 30 },
    shape: (approvals) => ({ approvals }),
  },
  {
    unit: "projects in each record by project",
    sizes: { at: [MAX_PROJECTS, 100 * MAX_PROJECTS], ceilingMs: 4000 },
    shape: (records) => ({ records }),
  },
  {
    unit: "services in the catalog",
    sizes: { at: [MAX_CATALOG, 100 * MAX_CATALOG], ceilingMs: 3000 },
    shape: (catalog) => ({ catalog }),
  },
  {
    unit: "projects, with twice as many routes out, half to projects Paseo does not list",
    sizes: { at: JOINED_SIZES, ceilingMs: 3000 },
    shape: (n) => ({ projects: n, out: 2 * n }),
  },
  {
    unit: "providers, each the agent of a route out and of an approval",
    sizes: { at: JOINED_SIZES, ceilingMs: 3000 },
    shape: (n) => ({ providers: n, out: n, approvals: n, spread: "providers" }),
  },
  {
    unit: "models of one provider, each the agent of a route out and of an approval",
    sizes: { at: JOINED_SIZES, ceilingMs: 2000 },
    shape: (n) => ({ models: n, out: n, approvals: n, spread: "models" }),
  },
  {
    unit: "projects, with as many in each record by project",
    sizes: { at: JOINED_SIZES, ceilingMs: 2000 },
    shape: (n) => ({ projects: n, records: n }),
  },
];

/** The two sheets of `manySheet`: the listed project's and the removed one's. */
const sheets = (inputs: readonly SheetInputs[]) => inputs.map(sheetView);

/*
 * Input shapes of the N14 sheet test (docs/classes/more-than-linear-work.md). Every list grows in its own case, the
 * others short (`SHEET_SHORT`): Paseo's projects with its agent schedules, its providers, its models with as many modes,
 * the routes out, the approvals, the records by project and the catalog; and the lists a lookup joins grow together
 * (`SHEET_CASES`), as a walk over one list per entry of another is slow only when both are long. The hit at the end or
 * missing: the sheet is of the last project, the routes' agent is the last provider's last model in the last mode (or
 * each its own provider or model, the last first), the default model and the plan mode come last, the service to add is
 * the catalog's last, the approvals name models and modes no list holds, the routes past the projects go to projects
 * Paseo does not list, and the second sheet is of a project no list holds. Shared keys: half of the agent schedules are
 * the sheet's project's, and every route out is the same project's. Duplicates: every provider, model and mode is
 * listed twice (`firstBy` keeps the first). Chains do not apply: no entry refers to another.
 */
test("N14: the sheet is made in linear time: each list alone from 1000 to 100000, Paseo's projects, providers and models, and the routes out, the approvals, the records by project and the catalog from their caps to a hundred times past them, and the lists a lookup joins together from 300 to 30000", () => {
  // The shapes reach their branches: Add the Service checked, the schedules listed, the routes' agent found, the
  // default agent the last model in plan mode, and the removed project's sheet.
  const [listedSheet, removedSheet] = sheets(manySheet(SHEET_CAPS));
  assert.deepEqual(listedSheet!.lacking?.problem, null);
  assert.equal(listedSheet!.agentSchedules.lines.length, 500);
  assert.equal(listedSheet!.routes.length, MAX_LIST);
  assert.equal(listedSheet!.approved.length, MAX_APPROVED);
  assert.deepEqual(listedSheet!.newAgent, { provider: "prov0", model: "model-19", mode: "plan" });
  assert.notEqual(removedSheet!.removed, null);
  // Past their caps too: the routes to projects Paseo does not list, and Add the Service from the catalog's last.
  const [pastSheet] = sheets(manySheet({ ...SHEET_CAPS, out: 10 * MAX_LIST, catalog: 10 * MAX_CATALOG }));
  assert.equal(pastSheet!.routes.length, 10 * MAX_LIST);
  assert.deepEqual(pastSheet!.lacking?.problem, null);
  for (const { unit, sizes, shape } of SHEET_CASES)
    linearOnLongList("sheetView", unit, sizes, (n) => manySheet({ ...SHEET_SHORT, ...shape(n) }), sheets);
});

/**
 * Paseo's `projects` projects and a messages document with `rules` rules, all of one removed project, half from it and
 * half to it, each with a listed project, the last first (past the projects, from the last again), and
 * `records` removed projects in both records by project. Past their caps, the rules and the records are set after the
 * schema read the document at the caps: `removedLines` does not hold a cap itself.
 */
const removedInputs = ({ projects: n, rules, records }: { projects: number; rules: number; records: number }) => {
  const projects = manyProjects(n);
  const other = (i: number) => `p${n - 1 - (i % n)}`;
  const pairs = range(rules).map((i) => (i % 2 === 0 ? pair("gone-a", other(i)) : pair(other(i), "gone-a")));
  const gone = range(records).map((i) => `gone-b-${i}`);
  const allowSameProject = Object.fromEntries(gone.map((id) => [id, true]));
  const agentSchedules = Object.fromEntries(gone.map((id) => [id, { ...AGENT_SCHEDULE_DEFAULTS, enabled: true }]));
  const parsed = messagesSchema.parse({
    activeIn: "agentbox",
    stage2Enabled: true,
    pairs: pairs.slice(0, MAX_LIST),
    allowSameProject: Object.fromEntries(Object.entries(allowSameProject).slice(0, MAX_PROJECTS)),
    agentSchedules: Object.fromEntries(Object.entries(agentSchedules).slice(0, MAX_PROJECTS)),
  });
  const messages: MessagesSettings = { ...parsed, pairs, allowSameProject, agentSchedules };
  return { projects, messages, lists: read(manyLists(projects, 1, 1)) };
};

/*
 * Input shapes of the removed projects' lines (docs/classes/more-than-linear-work.md): Paseo's projects, the rules
 * and the records by project each grow in their own case, the others short (`REMOVED_SHORT`), and then all three
 * together, as a removed project looks up its rules and their projects' titles; the rules and the records go a
 * hundred times past the caps the schema holds. The hit at the end or missing: the removed projects are in no list,
 * the rules name the last listed projects. Shared keys: every rule is of one removed project, so its bucket of rules
 * to and from it holds them all. Duplicates: each removed project of the records is in both records by project, and
 * past the projects the rules name them again. Chains do not apply: a rule refers to projects, not to another rule.
 */
const REMOVED_SHORT = { projects: 10, rules: 2, records: 1 };
const REMOVED_CASES: ReadonlyArray<{
  unit: string;
  sizes: Sizes;
  shape: (n: number) => Partial<typeof REMOVED_SHORT>;
}> = [
  { unit: "projects", sizes: { at: [1000, 100_000], ceilingMs: 900 }, shape: (projects) => ({ projects }) },
  {
    unit: "rules of one removed project",
    sizes: { at: [MAX_LIST, 100 * MAX_LIST], ceilingMs: 300 },
    shape: (rules) => ({ rules }),
  },
  {
    unit: "removed projects in each record by project",
    sizes: { at: [MAX_PROJECTS, 100 * MAX_PROJECTS], ceilingMs: 4000 },
    shape: (records) => ({ records }),
  },
  {
    unit: "projects, with as many rules of one removed project and removed projects in each record by project",
    sizes: { at: JOINED_SIZES, ceilingMs: 2000 },
    shape: (n) => ({ projects: n, rules: n, records: n }),
  },
];

test("N14: the lines of the removed projects are made in linear time: 1000 and 100000 projects, the rules each from a removed project and the records by project full of removed ones from their caps to a hundred times past them, and all three together from 300 to 30000", () => {
  const capped = removedInputs({ projects: 1000, rules: MAX_LIST, records: MAX_PROJECTS });
  assert.equal(removedLines(capped.messages, capped.lists, capped.projects).length, 1 + MAX_PROJECTS);
  const past = removedInputs({ projects: 1000, rules: 10 * MAX_LIST, records: 10 * MAX_PROJECTS });
  assert.equal(removedLines(past.messages, past.lists, past.projects).length, 1 + 10 * MAX_PROJECTS);
  for (const { unit, sizes, shape } of REMOVED_CASES)
    linearOnLongList(
      "removedLines",
      unit,
      sizes,
      (n) => removedInputs({ ...REMOVED_SHORT, ...shape(n) }),
      ({ projects, messages, lists }) => removedLines(messages, lists, projects),
    );
});

/*
 * Input shapes of the N17 test (docs/classes/more-than-linear-work.md). The agent's options and the default agent:
 * Paseo's providers, a provider's models and its modes each grow in their own case, a hundredfold to 100000, as none
 * of them has a cap; the hit at the end, the provider, model and mode asked for are the last listed, the default
 * model last, and plan mode last or missing; duplicates, each provider, model and mode is listed twice
 * (`manyLists`); shared keys and chains do not apply, they have no bucket and no reference. The tab's projects: Paseo's
 * projects grow a hundredfold; shared keys, half of them in one folder group and one name group; the hit at the end, the
 * groups come in the reverse order of the projects; duplicates and chains do not apply, as Paseo lists a project once
 * per grouping and no project refers to another.
 */
const PICK_SIZES = [1000, 100_000];
const TAB_PROJECTS_SIZES = [1000, 10_000, 100_000];

test("N17: the agent's options, a provider's default agent and the tab's projects are made in linear time: 1000 and 100000 providers, models or modes, and 1000, 10000 and 100000 of Paseo's projects", () => {
  // The provider and the model asked for are the last Paseo lists, so a walk finds them last.
  const byProviders = (p: number) => ({
    lists: manyLists([], p, 1),
    agent: { provider: `prov${p - 1}`, model: "model-0", mode: "plan" },
  });
  const byModels = (m: number) => ({
    lists: manyLists([], 1, m),
    agent: { provider: "prov0", model: `model-${m - 1}`, mode: "plan" },
  });
  // Modes none of which is plan, each listed twice, so the default agent looks at each.
  const byModes = (m: number) => {
    const lists = manyLists([], 1, 1);
    const modes = range(m).map((i) => ({ id: `mode-${i}`, label: `Mode ${i}` }));
    lists.providers[0]!.modes = [...modes, ...modes];
    return { lists, agent: { provider: "prov0", model: "model-0", mode: `mode-${m - 1}` } };
  };
  // Each list with the ceilings of agentOptions and defaultAgent on it.
  for (const [unit, make, ceilingMs] of [
    ["providers of one model", byProviders, [2000, 50]],
    ["models of one provider", byModels, [2000, 30]],
    ["modes of one provider", byModes, [600, 40]],
  ] as const) {
    linearOnLongList("agentOptions", unit, { at: PICK_SIZES, ceilingMs: ceilingMs[0] }, make, ({ lists, agent }) =>
      agentOptions(lists, agent),
    );
    linearOnLongList("defaultAgent", unit, { at: PICK_SIZES, ceilingMs: ceilingMs[1] }, make, ({ lists, agent }) =>
      defaultAgent(lists, agent.provider),
    );
  }
  // Paseo's projects as useTabProjects reads them: the first half in one group of a shared folder and of a shared name,
  // the rest each in a group of its own folder and of its own name, the groups in the reverse order of the projects.
  const tab = (n: number) => {
    const refs = range(n).map((i): ProjectRef => ({
      kind: "project",
      key: `host-1:p${i}`,
      hostId: "host-1",
      id: `p${i}`,
    }));
    const half = Math.floor(n / 2);
    const groups = (shared: string, key: (i: number) => string) =>
      [
        { key: shared, title: null, color: null, items: refs.slice(0, half) },
        ...refs.slice(half).map((ref, i) => ({ key: key(half + i), title: null, color: null, items: [ref] })),
      ].reverse();
    return {
      refs,
      folders: groups("/srv/projects/shared", (i) => `/srv/projects/box-${pad(i)}`),
      names: groups("Shared", (i) => `Project ${pad(i)}`),
    };
  };
  linearOnLongList(
    "tabProjectsOf",
    "of Paseo's projects",
    { at: TAB_PROJECTS_SIZES, ceilingMs: 2000 },
    tab,
    ({ refs, folders, names }) => tabProjectsOf(refs, folders, names),
  );
});

// ---- The maps give what the walks gave ---------------------------------------------------------

/** Paseo's lists of providers for the random tests: providers, models and modes each may come twice, or not at all. */
const anyProviders: fc.Arbitrary<Lists["providers"]> = fc.array(
  fc.record({
    provider: fc.constantFrom("claude", "codex", "a", ""),
    label: fc.constantFrom("Claude", "Codex", "A"),
    models: fc.array(
      fc.record({
        id: fc.constantFrom("sonnet", "opus", "b", ""),
        label: fc.constantFrom("Sonnet", "Opus", "B"),
        isDefault: fc.boolean(),
      }),
      { maxLength: 4 },
    ),
    modes: fc.array(fc.record({ id: fc.constantFrom("plan", "auto", ""), label: fc.constantFrom("Plan", "Auto") }), {
      maxLength: 3,
    }),
  }),
  { maxLength: 4 },
);
const anyApprovals = fc.array(
  fc.record({
    provider: fc.constantFrom("claude/sonnet", "claude/opus", "codex/b", "a/b/c", "claude", "x/sonnet"),
    mode: fc.constantFrom("plan", "auto", "x"),
  }),
  {
    maxLength: 5,
  },
);

/** The sheet's walks before its maps: each lookup a walk over the list it looks in, as `find`, `filter` and `some` did. */
const walked = {
  options(lists: Lists | null, agent: { provider: string; model: string; mode: string }) {
    const provider = lists?.providers.find((p) => p.provider === agent.provider) ?? null;
    const keep = (options: Array<{ value: string; label: string }>, value: string) =>
      value === "" || options.some((o) => o.value === value) ? options : [...options, { value, label: value }];
    return {
      providers: keep(lists?.providers.map((p) => ({ value: p.provider, label: p.label })) ?? [], agent.provider),
      models: keep(
        provider?.models.map((m) => ({ value: m.id, label: m.isDefault ? `${m.label} (default)` : m.label })) ?? [],
        agent.model,
      ),
      modes: keep(provider?.modes.map((m) => ({ value: m.id, label: m.label })) ?? [], agent.mode),
    };
  },
  agent(lists: Lists, provider: string) {
    const p = lists.providers.find((x) => x.provider === provider);
    if (!p) return null;
    const model = p.models.find((m) => m.isDefault) ?? p.models[0];
    const mode = p.modes.find((m) => m.id === "plan") ?? p.modes[0];
    return model && mode ? { provider: p.provider, model: model.id, mode: mode.id } : null;
  },
  label(entry: { provider: string; mode: string }, lists: Lists | null) {
    const { provider, model } = splitModelRef(entry.provider) ?? { provider: entry.provider, model: "" };
    const p = lists?.providers.find((x) => x.provider === provider);
    const modelLabel = p?.models.find((m) => m.id === model)?.label ?? model;
    const modeLabel = p?.modes.find((m) => m.id === entry.mode)?.label ?? entry.mode;
    // What a rule was left without is no word.
    return [p?.label ?? provider, modelLabel, modeLabel].filter((word) => word !== "").join(" · ");
  },
  left(
    messages: MessagesSettings,
    projectId: string,
    projects: readonly { id: string; title: string }[],
    recorded: number | null,
  ) {
    const name = (id: string) => projects.find((p) => p.id === id)?.title ?? (id === "" ? T.emptyId : id);
    const names = (ids: readonly string[]) => {
      const shown = [...new Set(ids.filter((id) => id !== projectId).map(name))].sort((a, b) => a.localeCompare(b));
      return shown.length === 0 ? T.left.none : shown.join(", ");
    };
    const own = Object.hasOwn(messages.agentSchedules, projectId)
      ? messages.agentSchedules[projectId]!
      : AGENT_SCHEDULE_DEFAULTS;
    return [
      T.left.to(names(messages.pairs.filter((r) => r.fromProject === projectId).map((r) => r.toProject))),
      T.left.from(names(messages.pairs.filter((r) => r.toProject === projectId).map((r) => r.fromProject))),
      T.left.within(
        Object.hasOwn(messages.allowSameProject, projectId) && messages.allowSameProject[projectId] === true,
      ),
      T.left.schedules(agentScheduleRules(messages, projectId) !== null, recorded, own.cap),
    ].join(" · ");
  },
};

test("N14: the sheet's ticks, routes, agents and labels, and the removed projects' lines, are what a walk over the projects, the rules and Paseo's lists finds, the first where one comes twice, in their order", () => {
  fc.assert(
    fc.property(
      anyHost,
      fc.nat(),
      anyProviders,
      anyApprovals,
      fc.nat(),
      fc.nat(),
      ({ inputs: i }, pick, providers, allowed, listedMask, twiceMask) => {
        if (i.messages.state !== "read") return;
        const values = i.messages.value;
        // Projects that come twice, the second with another title, and Paseo's lists holding only some of them.
        const projects = [
          ...i.projects,
          ...i.projects.filter((_, k) => (twiceMask >> k) & 1).map((p) => ({ ...p, title: `${p.title} again` })),
        ];
        const ids = [...projects.map((p) => p.id), ...values.pairs.map((r) => r.fromProject)];
        const projectId = ids.length === 0 ? "p" : ids[pick % ids.length]!;
        // Its approvals, where the document can hold them (not for the empty ID).
        const own = projectId === "" ? {} : { [projectId]: { ...AGENT_SCHEDULE_DEFAULTS, enabled: true, allowed } };
        const messages = messagesSchema.parse({
          ...values,
          agentSchedules: { ...values.agentSchedules, ...own },
        });
        const lists: Lists = {
          projects: i.projects
            .filter((_, k) => (listedMask >> k) & 1)
            .map((p) => ({ projectId: p.id, name: p.title, rootPath: p.rootPath })),
          providers,
        };
        const model = connectionsModel({ ...i, projects, messages: read(messages) });
        const routes = model.routes ?? [];
        const schedules = read({ schedules: [row("s1", projectId), row("s2", "other")], usable: true, listed: true });
        const view = sheetView({
          projectId,
          projects,
          messages,
          vault: { state: "reading" },
          routes,
          jobStatus: i.jobStatus,
          lists: read(lists),
          listsLatest: read(lists),
          schedules,
          settled: { lists: read(lists), schedules },
          instructions: read({ told: "none" as const, why: "nothing" as const }),
          catalog: read([]),
        });

        const out = routes.filter((r) => r.from.id === projectId && !r.within);
        const targets = projects.filter((p) => p.id !== projectId && p.rootPath !== "");
        const stale = out.filter((r) => !targets.some((p) => p.id === r.to.id));
        const lostTo = (to: string) => {
          const rules = messages.pairs.filter((x) => x.fromProject === projectId && x.toProject === to);
          return rules.flatMap((x) => {
            const { provider, model, mode } = x;
            const usual = rules.length === 1 && sameData({ provider, model, mode }, view.newAgent);
            return [
              ...(usual
                ? []
                : [{ label: T.agent, value: walked.label({ provider: modelRef(provider, model), mode }, lists) }]),
              ...(x.archiveWhenDone ? [{ label: T.archive, value: T.archiveOn }] : []),
            ];
          });
        };
        const tick = (to: string, title: string, gone: string | null) => {
          const route = out.find((r) => r.to.id === to);
          return {
            id: to,
            title,
            on: route !== undefined,
            // A route that works has no word, so no pill (L17).
            pill:
              route === undefined || route.state.word === null
                ? null
                : { tone: route.state.tone, word: route.state.word },
            hint: gone ?? (route !== undefined && route.state.tone === "warning" ? route.state.reason : null),
            disabled: !view.editable || (route === undefined && view.addProblem !== null),
            lost: lostTo(to),
          };
        };
        const ticks = [
          ...targets.map((p) => tick(p.id, p.title, null)),
          ...stale.map((r) => tick(r.to.id, r.to.title, r.to.listed ? T.noRootPath : T.notListed)),
        ];
        assert.deepEqual(view.ticks, ticks);
        const details = ticks
          .flatMap((t) => out.filter((r) => r.to.id === t.id))
          .map((r) => {
            const rules = messages.pairs.filter((x) => x.fromProject === projectId && x.toProject === r.to.id);
            const rule = rules[0]!;
            const agent = { provider: rule.provider, model: rule.model, mode: rule.mode };
            return {
              to: r.to.id,
              title: r.to.title,
              agent,
              archive: rule.archiveWhenDone,
              ...walked.options(lists, agent),
              locked: rules.length > 1 ? T.twoRules : null,
            };
          });
        assert.deepEqual(view.routes, details);
        assert.deepEqual(
          view.newAgent,
          lists.providers.map((p) => walked.agent(lists, p.provider)).find((a) => a !== null) ?? null,
        );
        assert.deepEqual(
          view.approved.map((a) => a.label),
          (messages.agentSchedules[projectId] ?? AGENT_SCHEDULE_DEFAULTS).allowed.map((entry) =>
            walked.label(entry, lists),
          ),
        );
        assert.deepEqual(view.within.lost, view.within.on ? lostTo(projectId) : []);
        const self = messages.pairs.find((r) => r.fromProject === projectId && r.toProject === projectId);
        assert.equal(
          view.within.hint,
          self === undefined
            ? T.withinHint
            : `${T.withinHint} ${T.agent}: ${walked.label({ provider: modelRef(self.provider, self.model), mode: self.mode }, lists)}.`,
        );
        for (const agent of [view.newAgent, ...details.map((d) => d.agent), { provider: "x", model: "y", mode: "z" }]) {
          if (agent !== null) assert.deepEqual(agentOptions(lists, agent), walked.options(lists, agent));
        }
        for (const p of [...providers.map((x) => x.provider), "x"])
          assert.deepEqual(defaultAgent(lists, p), walked.agent(lists, p));
        assert.equal(
          view.removed?.summary ?? null,
          view.removed === null ? null : walked.left(messages, projectId, projects, 1),
        );
        assert.deepEqual(
          removedLines(messages, read(lists), projects),
          removedProjects(messages, read(lists), projects).map((id) => ({
            id,
            left: walked.left(messages, id, projects, null),
          })),
        );
      },
    ),
    params,
  );
});
