// A project's messages and the schedules its agents may set up, in its sheet (client/project-messages.tsx): run as the
// app runs it over any state of its documents and reads, every control pressed.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { modelRoutes, type Inputs } from "../client/connections-model";
import {
  addServiceWorded,
  agentOptions,
  approvedSays,
  askedAbout,
  currentSays,
  defaultAgent,
  limitsSay,
  limitValue,
  messagesSays,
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
import type { ListRow, RowAction, RowSwitch } from "../client/list";
import { addSingleService } from "../shared/assignment";
import { modelRef } from "../shared/paseo-values";
import type { CatalogService } from "../shared/rpc";
import { INSTRUCTIONS_NONE, type Instructions, type Lists } from "../shared/switchboard/rpc";
import {
  AGENT_SCHEDULE_DEFAULTS,
  approvalKey,
  approving,
  removeRoute,
  setAgentScheduleRules,
  setRoute,
  setRouteDetails,
  setSameProject,
  settingsSchema as messagesSchema,
  unapproving,
  withoutProject,
  type MessagesChange,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import type { Known } from "../client/known";
import { anyHost, params, read, service, stringsIn } from "./connections.fixtures";
import { drawnIn, mounted, type Drawn } from "./source-code";

const FILE = "client/project-messages.tsx";
const T = CONNECTION_TEXTS.sheet;

const PROVIDERS: Lists["providers"] = [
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
];

/** What a project's sheet reads and is given, in one state of it all. */
interface State {
  projectId: string;
  inputs: Inputs;
  messages: MessagesSettings;
  lists: Known<Lists>;
  schedules: Known<AgentSchedulesAnswer>;
  instructions: Known<Instructions>;
  catalog: Known<readonly CatalogService[]>;
  /** A write runs. */
  busy: boolean;
}

const unread = <V>(value: fc.Arbitrary<V>): fc.Arbitrary<Known<V>> =>
  fc.oneof(
    { weight: 1, arbitrary: fc.constantFrom<Known<V>>({ state: "reading" }, { state: "failed" }) },
    { weight: 4, arbitrary: value.map((v) => read(v)) },
  );
const anyApproval = fc.record({
  provider: fc.constantFrom("claude/opus", "claude/sonnet", "claude"),
  mode: fc.constantFrom("plan", "auto"),
});
const anyState: fc.Arbitrary<State> = anyHost.chain(({ inputs }) => {
  const document = inputs.messages.state === "read" ? inputs.messages.value : messagesSchema.parse({});
  const ids = [...new Set([...inputs.projects.map((p) => p.id), ...document.pairs.map((r) => r.toProject), "p"])];
  return fc
    .record({
      projectId: fc.constantFrom(...ids),
      rootless: fc.subarray(ids),
      rules: fc.dictionary(
        fc.constantFrom(...ids),
        fc.record({
          enabled: fc.boolean(),
          cap: fc.constantFrom(1, 3, 20),
          allowed: fc.uniqueArray(anyApproval, { maxLength: 3, selector: approvalKey }),
        }),
        { maxKeys: 4 },
      ),
      providers: unread(fc.constantFrom(PROVIDERS, PROVIDERS, [])),
      listed: fc.boolean(),
      schedules: unread(
        fc.record({
          usable: fc.boolean(),
          listed: fc.boolean(),
          schedules: fc.array(
            fc.constantFrom(...ids).map((projectId) => ({ projectId, expiresAt: "2027-01-10T00:00:00.000Z" })),
            { maxLength: 3 },
          ),
        }),
      ),
      instructions: unread<Instructions>(
        fc.oneof(
          fc.constant<Instructions>({ told: "text", text: "You may send a message to: research-notes." }),
          fc.constantFrom(...INSTRUCTIONS_NONE).map((why): Instructions => ({ told: "none", why })),
        ),
      ),
      catalog: unread(fc.subarray(["github", "stripe", "messages"]).map((names) => names.map((n) => service(n)))),
      busy: fc.constantFrom(false, false, false, true),
    })
    .map((made): State => {
      const projects = inputs.projects.map((p) => (made.rootless.includes(p.id) ? { ...p, rootPath: "" } : p));
      const agentSchedules = Object.fromEntries(
        Object.entries(made.rules).map(([id, rules]) => [id, { ...AGENT_SCHEDULE_DEFAULTS, ...rules }]),
      );
      const messages = messagesSchema.parse({ ...document, agentSchedules });
      const lists: Known<Lists> =
        made.providers.state !== "read"
          ? made.providers
          : read({
              projects: projects.map((p) => ({ projectId: p.id, name: p.title, rootPath: p.rootPath })),
              providers: made.providers.value,
            });
      const schedules: Known<AgentSchedulesAnswer> =
        made.schedules.state !== "read"
          ? made.schedules
          : read({
              ...made.schedules.value,
              schedules: made.schedules.value.schedules.map((row, n) => ({
                ...row,
                id: `s${n}`,
                name: `nightly ${n}`,
                cron: "0 3 * * *",
                timezone: "UTC",
                nextRunAt: null,
                status: "active",
                stage3On: true,
              })),
            });
      return {
        projectId: made.projectId,
        inputs: { ...inputs, projects, messages: read(messages) },
        messages,
        lists,
        schedules,
        instructions: made.instructions,
        catalog: made.catalog,
        busy: made.busy,
      };
    });
});

const routesOf = ({ inputs, messages }: State) => modelRoutes(inputs.projects, messages, inputs);

function viewOf(state: State): SheetView {
  const { projectId, inputs, messages, lists, schedules } = state;
  return sheetView({
    projectId,
    projects: inputs.projects,
    messages,
    vault: inputs.vault,
    routes: routesOf(state),
    jobStatus: inputs.jobStatus,
    lists,
    listsLatest: lists,
    schedules,
    settled: { lists, schedules },
    instructions: state.instructions,
    catalog: state.catalog,
  } satisfies SheetInputs);
}

/** What each control does in a state, by its name: the document it makes, what else it does, or that it can't be used. */
type Controls = Map<string, string>;
const LOCKED = "can't be used";

/** The writes as `useSheetWrites` gives them, each noted by what it makes of the documents of `state`. */
function writesOn(state: State) {
  const done: string[] = [];
  const vault = state.inputs.vault;
  const document = (kind: string) => (change: (doc: MessagesSettings) => MessagesChange) => {
    const { values, problem } = change(state.messages);
    done.push(`${kind} ${problem === null ? JSON.stringify(values) : `refused ${JSON.stringify(problem)}`}`);
  };
  const writes = {
    busy: state.busy,
    messages: document("writes"),
    schedules: document("writes"),
    forget: document("forgets"),
    vault: (change: (doc: object) => unknown) =>
      done.push(`service ${JSON.stringify(change(vault.state === "read" ? vault.value : {}))}`),
    remove: (id: string) => done.push(`deletes ${id}`),
  };
  /** What `press` did: one thing at most. */
  const by = (press: () => void): string | null => {
    done.length = 0;
    press();
    assert.ok(done.length <= 1, done.join());
    return done[0] ?? null;
  };
  return { writes, by };
}

const SAMPLE = { provider: "claude", model: "opus", mode: "auto", archive: true };
const LIMITS = { cap: 7, minIntervalMinutes: 45, maxExpiryDays: 12 } as const;

/**
 * Every control there has to be in a state and what it does: what the sheet of the Connections page offered before the
 * project's sheet took it over (`client/connections-sheet.tsx` until 1.1.0).
 */
function owed(state: State): { controls: Controls; says: string[] } {
  const view = viewOf(state);
  const id = state.projectId;
  const { by, writes } = writesOn(state);
  const locked = state.busy || !view.editable;
  const controls: Controls = new Map();
  const add = (name: string, usable: boolean, does: () => void) =>
    controls.set(name, usable ? (by(does) ?? "nothing") : LOCKED);
  if (view.notice !== null) controls.set("jump", "opens messages");
  const says = view.notice === null ? [] : [view.notice.text];
  for (const line of view.agentSchedules.lines) add(`delete ${line.id}`, !locked, () => writes.remove(line.id));
  if (view.removed !== null) {
    add("forget", !locked && view.removed.waits === null, () => writes.forget((doc) => withoutProject(doc, id)));
    return {
      controls,
      says: [
        ...says,
        T.removedText,
        view.removed.summary,
        ...(view.removed.waits === null ? [] : [view.removed.waits]),
        view.agentSchedules.note ?? T.deleteHint,
      ],
    };
  }
  const { lacking } = view;
  const catalog = state.catalog.state === "read" ? state.catalog.value : null;
  if (lacking !== null) {
    says.push(lacking.text, ...(lacking.problem === null ? [] : [lacking.problem]));
    add("add the service", !locked && lacking.problem === null, () =>
      writes.vault((doc) => addSingleService(doc as never, id, state.messages.messagesService!, catalog!)),
    );
  }
  says.push(view.ticks.length === 0 ? T.noTargets : (view.addProblem ?? T.routesHint));
  for (const tick of view.ticks) {
    if (tick.hint !== null) says.push(thought(view.refused.get(tick.id) ?? tick.hint));
    const does = tickPress(tick, view.newAgent);
    add(`to ${tick.id}`, !locked && !tick.disabled, () =>
      writes.messages((doc) =>
        does?.act === "set" ? setRoute(doc, id, tick.id, does.agent) : removeRoute(doc, id, tick.id),
      ),
    );
    if (does?.act === "ask" && !locked) controls.set(`to ${tick.id}`, `asks, ${controls.get(`to ${tick.id}`)}`);
  }
  const within = !locked && (view.within.on || view.within.problem === null);
  add("within", within, () =>
    writes.messages((doc) => setSameProject(doc, id, !view.within.on, view.within.on ? null : view.newAgent)),
  );
  if (within && view.within.on && view.within.lost.length > 0)
    controls.set("within", `asks, ${controls.get("within")}`);
  says.push(view.within.hint, ...(view.within.problem === null ? [] : [thought(view.within.problem)]));
  for (const route of view.routes) {
    const free = !locked && route.locked === null;
    says.push(route.locked ?? T.agentHint);
    const { lists } = state;
    const agent = lists.state === "read" ? defaultAgent(lists.value, SAMPLE.provider) : null;
    const change = (details: object) => () => writes.messages((doc) => setRouteDetails(doc, id, route.to, details));
    add(`provider ${route.to}`, free, agent === null ? () => undefined : change(agent));
    add(`model ${route.to}`, free, change({ model: SAMPLE.model }));
    add(`mode ${route.to}`, free, change({ mode: SAMPLE.mode }));
    add(`archive ${route.to}`, free, change({ archiveWhenDone: SAMPLE.archive }));
  }
  says.push(view.rulesProblem ?? view.schedulesHint, view.agentSchedules.note ?? T.deleteHint);
  add("schedules", !locked && (view.schedulesOn || view.rulesProblem === null), () =>
    writes.schedules((doc) => setAgentScheduleRules(doc, id, (rules) => ({ ...rules, enabled: !view.schedulesOn }))),
  );
  for (const [field, value] of Object.entries(LIMITS))
    add(`limit ${field}`, !locked && view.rulesProblem === null, () =>
      writes.schedules((doc) => setAgentScheduleRules(doc, id, (rules) => ({ ...rules, [field]: value }))),
    );
  for (const { key, entry } of view.approved)
    add(`unapprove ${key}`, !locked, () =>
      writes.schedules((doc) => setAgentScheduleRules(doc, id, unapproving(entry))),
    );
  if (view.approved.length === 0) says.push(T.noneApprovedHint);
  if (view.approveProblem !== null) says.push(view.approveProblem);
  const start = view.newAgent;
  const entry = start === null ? null : { provider: modelRef(start.provider, start.model), mode: start.mode };
  add(
    "approve",
    !locked &&
      view.approveProblem === null &&
      entry !== null &&
      !view.approved.some((a) => approvalKey(a.entry) === approvalKey(entry)),
    () => writes.schedules((doc) => setAgentScheduleRules(doc, id, approving(entry!))),
  );
  says.push(view.told.hint, ...(view.told.text === null ? [] : [view.told.text]));
  return { controls, says };
}

type Props = Record<string, unknown>;
/** A row of a list as a test presses it. */
interface Pressed {
  action?: RowAction | null;
  toggle?: RowSwitch | null;
}

/** The project's messages run over `state`, with what its hooks read and its writes noted. */
function run(state: State) {
  const { writes, by } = writesOn(state);
  const opened: string[] = [];
  const closed: string[] = [];
  const texts = { T, CONNECTION_TEXTS, thought };
  const pure = {
    ...{ addSingleService, removeRoute, setAgentScheduleRules, setRoute, setRouteDetails, setSameProject },
    ...{ approving, approvalKey, unapproving, withoutProject, modelRef, modelRoutes, sheetView, askedAbout, tickPress },
    ...{ messagesSays, schedulesSays, approvedSays, currentSays, limitsSay, toldSays, removeWaits, agentOptions },
    ...{ defaultAgent, limitValue, addServiceWorded, grow: () => ({ px: (n: number) => n }), CORNERS: {}, SPACE: {} },
  };
  const { inputs } = state;
  const use = mounted<[object], { messages: SheetRow; schedules: SheetRow; question: Drawn | null; left: Drawn }>(
    FILE,
    "useProjectMessages",
    {
      ...texts,
      ...pure,
      useNav: () => ({ openTab: (tab: string) => opened.push(tab) }),
      useJobStatus: () => inputs.jobStatus,
      usePairNotes: () => inputs.notes,
      notesRead: (notes: unknown) => notes,
      useListenerStatus: () => inputs.listener,
      known: (listener: unknown) => listener,
      useSheetReads: () => ({
        schedules: state.schedules,
        schedulesSettled: state.schedules,
        instructions: state.instructions,
        services: state.catalog,
        remove: () => assert.fail("deleted beside the writes"),
      }),
      useSbLists: () => ({ lists: state.lists, latest: state.lists, settled: state.lists }),
      useSheetWrites: () => writes,
    },
  );
  const now = () =>
    use({
      hostId: "h",
      projectId: state.projectId,
      projects: inputs.projects,
      refs: new Map(),
      messages: inputs.messages,
      revision: "1",
      vault: inputs.vault,
      updates: {},
      pace: false,
      shown: { messages: true, schedules: true },
      theme: { colors: {} },
      close: () => closed.push("closed"),
    });
  /** A piece of the sheet drawn from what it was given. */
  const piece = (drawn: Drawn) => mounted<[Props], Drawn>(FILE, drawn.tag, { ...texts, ...pure })(drawn.props);
  return { by, now, piece, opened, closed };
}
interface SheetRow {
  line: object;
  opens: Drawn;
}

/** Every control the project's sheet draws in a state and what it does, and all it says. */
function drawnControls(state: State): { controls: Controls; says: string[]; onlyLeft: boolean } {
  const { by, now, piece, opened, closed } = run(state);
  const controls: Controls = new Map();
  const says: string[] = [];
  const id = state.projectId;
  const add = (name: string, usable: boolean, press: () => void) => {
    assert.ok(!controls.has(name), `${name} twice`);
    if (!usable) return controls.set(name, LOCKED);
    const did = by(press);
    const { question } = now();
    if (question === null) return controls.set(name, did ?? "nothing");
    // It asks first: nothing is written before its red button.
    assert.equal(did, null);
    const [buttons] = drawnIn(question, "DialogButtons");
    assert.equal(buttons!.props.disabled, false);
    const confirmed = by(buttons!.props.onConfirm as () => void);
    controls.set(name, name.startsWith("delete ") ? confirmed! : `asks, ${confirmed}`);
    (buttons!.props.close as () => void)();
    assert.equal(now().question, null);
  };
  const pressed = (row: Pressed): [boolean, () => void] =>
    row.toggle
      ? [row.toggle.disabled !== true, () => row.toggle!.onChange(!row.toggle!.on)]
      : [row.action!.disabled !== true, row.action!.onPress];
  const mores = (drawn: Drawn) => {
    for (const { props } of drawnIn(drawn, "RowMore")) {
      says.push(...((props.notes as string[] | undefined) ?? []));
      for (const action of props.actions as RowAction[]) {
        if (action.label === T.addService) add("add the service", action.disabled !== true, action.onPress);
        else if (action.label === T.approve) add("approve", action.disabled !== true, action.onPress);
        else {
          assert.equal(action.label, CONNECTION_TEXTS.openIn("messages"));
          action.onPress();
          assert.deepEqual([opened.pop(), closed.pop()], ["messages", "closed"]);
          controls.set("jump", "opens messages");
        }
      }
    }
  };
  const selects = (drawn: Drawn, of: string) => {
    for (const { props } of drawnIn(drawn, "SettingsSelect")) {
      const name = ({ [T.provider]: "provider", [T.model]: "model", [T.mode]: "mode" } as const)[props.label as string];
      const choose = props.onValueChange as (value: string) => void;
      add(`${name} ${of}`, props.disabled !== true, () => choose(SAMPLE[name!]));
    }
  };
  const rowsOf = (drawn: Drawn, tag = "MoreRows") =>
    drawnIn(drawn, tag).flatMap(({ props }) => props.rows as ListRow[]);
  const schedules = (drawn: Drawn) => {
    for (const row of rowsOf(drawn, drawn.props.first ? "List" : "MoreRows")) add(`delete ${row.key}`, ...pressed(row));
    mores(drawn);
    if (drawn.props.first) mores(drawn.props.first as Drawn);
  };
  const { messages, schedules: plans, left } = now();
  const view = viewOf(state);
  if (view.removed !== null) {
    const drawn = piece(left);
    says.push(...drawnIn(drawn, "DialogText").map(({ props }) => props.text as string));
    for (const inner of drawnIn(drawn, "Schedules")) schedules(piece(inner));
    const [buttons] = drawnIn(drawn, "DialogButtons");
    add("forget", buttons!.props.disabled !== true, buttons!.props.onConfirm as () => void);
    const aside = buttons!.props.aside as RowAction | null;
    if (aside !== null) {
      aside.onPress();
      assert.deepEqual([opened.pop(), closed.pop()], ["messages", "closed"]);
      controls.set("jump", "opens messages");
    }
    return { controls, says, onlyLeft: true };
  }
  mores(messages.opens);
  const may = piece(drawnIn(messages.opens, "MayMessage")[0]!);
  mores(may);
  for (const row of rowsOf(may)) {
    // Why a route doesn't work stands under its name, so no pill says so once more; without a reason the pill says it.
    if (row.line?.look) assert.equal(row.pill ?? null, null, `a pill beside the reason: ${row.title}`);
    says.push(...stringsIn(row.line));
    const more = row.more as unknown as Drawn;
    if (row.key === "told") {
      says.push(...drawnIn(more, "RowMore").flatMap(({ props }) => props.notes as string[]));
      says.push(...drawnIn(more, "Told").map(({ props }) => props.text as string));
      continue;
    }
    const to = row.key.slice("to ".length);
    add(to === id ? "within" : `to ${to}`, ...pressed(row));
    if (row.more === undefined) continue;
    if (to === id) {
      mores(more);
      continue;
    }
    const route = piece(more);
    mores(route);
    selects(route, to);
    for (const archive of rowsOf(route))
      add(`archive ${to}`, archive.toggle!.disabled !== true, () => archive.toggle!.onChange(SAMPLE.archive));
  }
  for (const { props } of drawnIn(plans.opens, "RowMore")) says.push(...(props.notes as string[]));
  const agents = piece(drawnIn(plans.opens, "AgentSchedules")[0]!);
  mores(agents);
  for (const row of rowsOf(agents)) {
    if (row.key === "on") add("schedules", ...pressed(row));
    const more = row.more as unknown as Drawn;
    if (row.key === "approved") {
      const form = piece(more);
      for (const approved of rowsOf(form)) add(`unapprove ${approved.key}`, ...pressed(approved));
      mores(form);
    }
    if (row.key === "limits")
      for (const limit of drawnIn(more, "Limit")) {
        const field = limit.props.field as keyof typeof LIMITS;
        const draw = mounted<[Props], Drawn>(FILE, "Limit", {
          ...{ T, limitValue, setAgentScheduleRules, grow: () => ({ px: (n: number) => n }) },
        });
        const box = () => drawnIn(draw(limit.props), "Field")[0]!.props as Record<string, (text?: string) => void>;
        add(`limit ${field}`, (box().editable as unknown) === true, () => {
          box().onChangeText!(String(LIMITS[field]));
          box().onBlur!();
        });
      }
    if (row.key === "current") schedules(piece(more));
  }
  return { controls, says, onlyLeft: false };
}

const sorted = (controls: Controls) => Object.fromEntries([...controls].sort(([a], [b]) => (a < b ? -1 : 1)));

test("the project's sheet can do in every state all that the sheet of the Connections page could: the same controls, each usable alike and with the same change, and says all it said", () => {
  fc.assert(
    fc.property(anyState, (state) => {
      const { controls, says } = drawnControls(state);
      const due = owed(state);
      assert.deepEqual(sorted(controls), sorted(due.controls));
      const said = new Set(says.map(thought));
      for (const text of due.says) assert.ok(said.has(thought(text)), `not said: ${text}`);
    }),
    params,
  );
});

/** The dialog of what is left of a project, drawn over what `useProjectMessages` hands it, and all it says. */
function leftDrawn(given: { removed: SheetView["removed"]; waits: string | null; busy?: boolean }) {
  const agentSchedules = { lines: [], note: T.noSchedules };
  const view = { title: "p-gone", removed: given.removed, notice: null, agentSchedules };
  const drawn = mounted<[Props], Drawn>(FILE, "Left", { T, CONNECTION_TEXTS, withoutProject })({
    ...{ view, projectId: "p-gone", waits: given.waits, locked: given.busy === true, onOpen: null, theme: {} },
    ...{ writes: { busy: given.busy === true }, close: () => undefined },
  });
  const [buttons] = drawnIn(drawn, "DialogButtons");
  return {
    says: drawnIn(drawn, "DialogText").map(({ props }) => props.text),
    work: buttons!.props.work,
  };
}

test("the dialog of a removed project says Removing… only while its settings are removed, not while one of its schedules is deleted", () => {
  const removed = { text: T.removedText, summary: "", waits: T.removeWaitsRows };
  const now = (waits: string | null, busy: boolean) => leftDrawn({ removed, waits, busy }).work;
  assert.deepEqual(now(T.removeWaitsRows, true), { word: T.removing, now: false });
  assert.deepEqual(now(null, false), { word: T.removing, now: false });
  assert.deepEqual(now(null, true), { word: T.removing, now: true });
});

test("the dialog of a removed project never says that Paseo no longer lists it once Paseo's list holds it again", () => {
  const again = leftDrawn({ removed: null, waits: T.removeWaitsListed });
  assert.deepEqual(again.says, [T.removeWaitsListed, T.noSchedules]);
  const removed = { text: T.removedText, summary: "what is left", waits: null };
  assert.deepEqual(leftDrawn({ removed, waits: null }).says, [T.removedText, "what is left", T.noSchedules]);
});
