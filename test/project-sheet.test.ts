// The one sheet of a project (client/project-sheet.tsx): how it opens at a row, that Done always closes it, and that
// what is still being written ends without it and says at the project's row in Boxes when it failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver, type QueryObserverOptions } from "@tanstack/react-query";
import { keep, keptOn, projectWrite } from "../client/box-kept";
import { BOX_TEXTS } from "../client/boxes-texts";
import {
  boxesView,
  dialogShown,
  forceUpdateDialog,
  nextImage,
  NO_TAB_STATE,
  setUpDialog,
  updateDialog,
  type RowAct,
} from "../client/boxes-view";
import { afterLoads, languageLoads } from "../client/box-languages-view";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { statusKey } from "../client/keys";
import { loaded } from "../client/known";
import type { ListRow, RowAction } from "../client/list";
import { CHANGE_ORDER, orderOffered, SET_OWN_ORDER, USE_ORDER_FOR_ALL } from "../client/order-view";
import {
  accountSays,
  boxNote,
  boxSays,
  boxShares,
  moreSays,
  noticesOf,
  servicesSay,
  SHEET_PARTS,
  type SheetPart,
} from "../client/project-sheet-view";
import { gatewaySet } from "../client/claude-account";
import type { BoxWork } from "../client/box-work";
import type { SheetState } from "../client/project-sheet";
import { signInStep } from "../client/sign-in-view";
import { resetOffered, SETTINGS_TEXTS, updateChanged } from "../client/settings-update";
import { asWritten } from "../client/ui-texts";
import { EMPTY_GROUPS } from "../shared/box-groups";
import { DEFAULT_BOX_SETTINGS } from "../shared/box-settings";
import { accountOrder, claudeSettingsSchema, setAccountOrder, setProjectAccount } from "../shared/claude-settings";
import { assignedServices, settingsSchema } from "../shared/settings";
import type { SignIn } from "../shared/sign-in";
import { until } from "./harness";
import { drawnIn, functionIn, initializers, jsxIn, mounted, nodesIn, printed, type Drawn } from "./source-code";

const FILE = "client/project-sheet.tsx";
const PROJECT = { id: "p1", title: "Web shop", rootPath: "/home/user/projects/web-shop" };

const opened = (sheet: SheetState) => (sheet.at === null ? null : [sheet.at.id, [...sheet.at.open].sort()]);

test("the sheet opens at the row it was asked for, its rows open and close each by itself, and closed the focus goes back to the row it came from", () => {
  /** What waits until the dialog is gone. */
  const later: (() => void)[] = [];
  const use = mounted<[], SheetState>(FILE, "useProjectSheet", { setTimeout: (run: () => void) => later.push(run) });
  const focused: string[] = [];
  const rowOf = (id: string) => ({ focus: () => focused.push(id) }) as never;
  for (const id of ["p1", "p2"]) use().pressOf(id)(rowOf(id));
  assert.equal(opened(use()), null);
  use().open("p1", "box");
  assert.deepEqual(opened(use()), ["p1", ["box"]]);
  use().toggle("services");
  assert.deepEqual(opened(use()), ["p1", ["box", "services"]]);
  use().toggle("box");
  assert.deepEqual(opened(use()), ["p1", ["services"]]);
  use().close();
  assert.equal(opened(use()), null);
  assert.deepEqual(focused, [], "the dialog still holds the focus");
  later.shift()!();
  assert.deepEqual(focused, ["p1"]);
  // Opened again it starts at the row asked for; a row gone meanwhile takes no focus, and nothing breaks.
  use().open("p2", "account");
  assert.deepEqual(opened(use()), ["p2", ["account"]]);
  use().pressOf("p2")(null);
  use().close();
  later.shift()!();
  assert.deepEqual(focused, ["p1"]);
});

/** `ProjectSheet` drawn with documents a test answers for, and what it asked of its tab. */
function sheetOf(hostId: string) {
  const writes: ((ok: boolean) => void)[] = [];
  const toasts: string[] = [];
  const closed: string[] = [];
  const documents: { status: string; values?: object } = { status: "ready", values: {} };
  const draw = mounted<[object], Drawn>(FILE, "ProjectSheet", {
    useVaultSettings: () => documents,
    useSettings: () => documents,
    claudeSettingsDefinition: {},
    messagesDefinition: {},
    loaded,
    // A write under way until the test answers it, as one that waits for the daemon.
    useSettingsUpdater: () => (change: (values: object) => object) => {
      change({});
      return new Promise<boolean>((resolve) => writes.push(resolve));
    },
    useToast: () => ({ error: (text: string) => toasts.push(text) }),
    projectWrite,
    updateChanged,
    SETTINGS_TEXTS,
  });
  let at: SheetState["at"] = null;
  const props = {
    projects: [PROJECT],
    asking: false,
  };
  const render = () =>
    draw({
      hostId,
      sheet: { at, close: () => (closed.push(at?.id ?? ""), (at = null)) },
      work: { projects: props.projects, refs: new Map(), pace: false, asking: props.asking },
      lines: "strong",
      theme: {},
    });
  return {
    render,
    documents,
    props,
    writes,
    toasts,
    closed,
    open: (part: SheetPart) => (at = { id: PROJECT.id, open: new Set([part]) }),
    openLeft: () => (at = { id: PROJECT.id, open: new Set(["messages"]), left: true }),
    close: () => (at = null),
    sheet: () => drawnIn(render(), "Sheet")[0],
    left: () => drawnIn(render(), "ProjectLeft")[0],
  };
}

test("Done and X close the sheet also while something is written; the write goes on, and what became of it stands at the project's row in Boxes", async () => {
  const host = "host-closed";
  const one = sheetOf(host);
  one.open("account");
  const save = one.sheet()!.props.saveAccount as (change: (v: object) => object) => Promise<boolean>;
  const saving = save((values) => ({ values, problem: null }));
  assert.equal(one.writes.length, 1);
  one.close();
  assert.equal(one.sheet(), undefined, "nothing holds it open");
  assert.equal(keptOn(host).tab.unsaved.size, 0, "not known yet, so nothing is said");
  one.writes[0]!(false);
  assert.equal(await saving, false);
  assert.deepEqual(one.toasts, [SETTINGS_TEXTS.notSaved]);
  assert.deepEqual(
    [...keptOn(host).tab.unsaved].map(([key, { said }]) => [key, said]),
    [["account:p1", SETTINGS_TEXTS.notSaved]],
  );
  // The next write of the same part that is saved takes it away, one of another part does not.
  one.open("account");
  await projectWrite(host, "services", "p1", async () => null);
  assert.equal(keptOn(host).tab.unsaved.size, 1);
  const again = (one.sheet()!.props.saveAccount as typeof save)((values) => ({ values, problem: null }));
  one.writes[1]!(true);
  assert.equal(await again, true);
  assert.equal(keptOn(host).tab.unsaved.size, 0);
  assert.deepEqual(keptOn("another-host").tab, NO_TAB_STATE);
});

test("a refused change of the account is said with its own reason, and nothing is written", async () => {
  const host = "host-refused";
  const one = sheetOf(host);
  one.open("account");
  const save = one.sheet()!.props.saveAccount as (change: (v: object) => object) => Promise<boolean>;
  const saving = save((values) => ({ values, problem: "That account is gone." }));
  one.writes[0]!(true);
  assert.equal(await saving, false);
  assert.deepEqual(
    [...keptOn(host).tab.unsaved.values()].map(({ said }) => said),
    ["That account is gone."],
  );
});

test("a project that goes away closes its sheet without a word", () => {
  const one = sheetOf("host-gone");
  one.open("box");
  assert.ok(one.sheet());
  one.props.projects = [];
  assert.equal(one.sheet(), undefined);
  assert.deepEqual([one.closed, one.toasts], [["p1"], []]);
  assert.equal(one.sheet(), undefined);
});

test("what is left of a project Paseo no longer lists has a dialog of its own; once Paseo lists the project again its sheet stands there instead", () => {
  const one = sheetOf("host-left");
  one.props.projects = [];
  one.openLeft();
  assert.deepEqual([one.sheet(), one.left()?.props.projectId, one.closed], [undefined, "p1", []]);
  one.props.projects = [PROJECT];
  assert.deepEqual([one.left(), [...(one.sheet()!.props.parts as Set<string>)]], [undefined, ["messages"]]);
  const use = mounted<[], SheetState>(FILE, "useProjectSheet", { setTimeout: () => undefined });
  use().openLeft("p1");
  assert.deepEqual([opened(use()), use().at!.left], [["p1", ["messages"]], true]);
  use().open("p1", "messages");
  assert.equal(use().at!.left, undefined);
});

test("one dialog at a time: while a dialog of the box or the order is open the sheet waits, its rows as they were", () => {
  const one = sheetOf("host-asking");
  one.open("more");
  assert.equal(one.sheet()!.props.open, true);
  one.props.asking = true;
  assert.equal(one.sheet()!.props.open, false);
  one.props.asking = false;
  assert.deepEqual([one.sheet()!.props.open, [...(one.sheet()!.props.parts as Set<string>)]], [true, ["more"]]);
  (one.sheet()!.props.order as () => void)();
  assert.equal(one.sheet()!.props.open, false);
  const [dialog] = drawnIn(one.render(), "OrderDialog");
  (dialog!.props.close as () => void)();
  assert.equal(one.sheet()!.props.open, true);
});

test("B51: the sheet waits only for a dialog that is drawn: an order whose accounts can't be read any more is dropped, and so for good", () => {
  const one = sheetOf("host-order");
  one.open("account");
  (one.sheet()!.props.order as () => void)();
  assert.deepEqual([one.sheet()!.props.open, drawnIn(one.render(), "OrderDialog").length], [false, 1]);
  for (const status of ["invalid", "error"]) {
    one.documents.status = status;
    assert.deepEqual([one.sheet()!.props.open, drawnIn(one.render(), "OrderDialog").length], [true, 0], status);
  }
  one.documents.status = "ready";
  assert.deepEqual([one.sheet()!.props.open, drawnIn(one.render(), "OrderDialog").length], [true, 0]);
});

/** `useBoxWork` as a tab runs it, with the documents a test answers for. */
function boxWorkOf() {
  const documents: Record<"groups" | "settings", { status: string; values: object; reset(): Promise<boolean> }> = {
    groups: { status: "ready", values: EMPTY_GROUPS, reset: async () => true },
    settings: { status: "ready", values: DEFAULT_BOX_SETTINGS, reset: async () => true },
  };
  const reading = { state: "reading" };
  const none = () => undefined;
  const work = mounted<[object], BoxWork>("client/box-work.tsx", "useBoxWork", {
    ...{
      NONE_FOLDED: new Set(),
      EMPTY_GROUPS,
      boxesView,
      dialogShown,
      nextImage,
      setUpDialog,
      loaded,
      resetOffered,
      keep,
    },
    ...{
      boxActionRpc: {},
      boxUpdateRpc: {},
      boxImageBuildRpc: {},
      boxModeSetupRpc: {},
      agentToolsOffRpc: {},
      boxGroupsDefinition: {},
    },
    withoutTaken: (refusals: unknown) => refusals,
    useQueryClient: none,
    useRpc: none,
    useToast: none,
    useNav: none,
    useSettingsUpdater: none,
    useBoxList: () => ({ query: { data: null }, answer: reading, last: reading, pending: new Map() }),
    useBoxKept: keptOn,
    useSettings: () => documents.groups,
    useTabProjects: () => ({ projects: [PROJECT], refs: undefined }),
    useBoxSettings: () => ({ saved: loaded(documents.settings), resetOffer: resetOffered(documents.settings) }),
  });
  const now = () => work({ hostId: "host-work", theme: {} });
  return {
    documents,
    press: (act: RowAct) => now().press(act),
    /** Whether the sheet makes room, and how many dialogs are drawn. */
    shown: () => {
      const { asking, dialogs } = now();
      return [asking, (dialogs as unknown as Drawn).children.length];
    },
    /** The one dialog drawn. */
    drawn: () => (now().dialogs as unknown as Drawn).children[0]!,
  };
}

test("B51: the sheet makes room for a box's dialog only while it is drawn: one whose document can't be read any more is dropped, and so for good", () => {
  const asks: readonly ["groups" | "settings", RowAct][] = [
    ["groups", { kind: "move", group: "box:web-shop", title: "Web shop" }],
    ["settings", { kind: "memory", name: "web-shop", title: "Web shop" }],
  ];
  for (const [needs, act] of asks)
    for (const status of ["error", "invalid"]) {
      const work = boxWorkOf();
      assert.deepEqual(work.shown(), [false, 0]);
      work.press(act);
      assert.deepEqual(work.shown(), [true, 1], act.kind);
      // The other document says nothing of it.
      work.documents[needs === "groups" ? "settings" : "groups"].status = status;
      assert.deepEqual(work.shown(), [true, 1], act.kind);
      work.documents[needs].status = status;
      assert.deepEqual(work.shown(), [false, 0], `${act.kind} ${status}`);
      work.documents[needs].status = "ready";
      assert.deepEqual(work.shown(), [false, 0], "it does not come back unasked");
    }
});

test("B53: Set Up Again, Update, Force Update and Update All are told that no image is built only while the boxes' settings are invalid, and that it is unsure only after a failed read", () => {
  const says = ({ text, facts }: Pick<ReturnType<typeof updateDialog>, "text" | "facts">) => ({
    text,
    facts: afterLoads(facts, languageLoads(null)),
  });
  for (const [status, image] of [
    ["ready", "new"],
    ["loading", "new"],
    ["invalid", "last"],
    ["error", "unsure"],
  ] as const) {
    const work = boxWorkOf();
    work.documents.settings.status = status;
    work.press({ kind: "setUp", name: "web-shop" });
    assert.deepEqual(work.drawn().props.dialog, setUpDialog("web-shop", image), status);
    /** What the dialog says that `act` opens, which the modal `name` draws. */
    const told = (act: RowAct, name: string) => {
      work.press(act);
      const { dialog } = mounted<[object], Drawn>("client/box-work.tsx", name, {
        ...{ afterLoads, languageLoads, updateDialog, forceUpdateDialog },
        useHolds: () => ({ state: "failed" }),
      })({ ...work.drawn().props, settings: null }).props;
      const { text, facts } = dialog as ReturnType<typeof updateDialog>;
      return { text, facts };
    };
    assert.deepEqual(told({ kind: "updateAll" }, "UpdateModal"), says(updateDialog(null, image)), status);
    assert.deepEqual(
      told({ kind: "update", name: "web-shop" }, "UpdateModal"),
      says(updateDialog("web-shop", image)),
      status,
    );
    const forced = forceUpdateDialog("web-shop", { state: "failed" }, 0, image);
    assert.deepEqual(told({ kind: "forceUpdate", name: "web-shop" }, "ForceUpdateModal"), says(forced), status);
  }
});

test("B51: while a part of a project is written every screen has it as being written; saved from anywhere, the row in Boxes no longer says that it wasn't", async () => {
  const host = "host-parts";
  const answers: ((said: string | null) => void)[] = [];
  const write = (part: "services" | "account") =>
    projectWrite(host, part, "p1", () => new Promise((resolve) => answers.push(resolve)));
  const writing = () => [...keptOn(host).writing.keys()];
  const unsaved = () => [...keptOn(host).tab.unsaved].map(([key, { said }]) => [key, said]);
  const [first, second] = [write("services"), write("services")];
  const other = write("account");
  assert.deepEqual(writing(), ["services:p1", "account:p1"]);
  answers[0]!("Could not save the assignment");
  assert.equal(await first, "Could not save the assignment");
  assert.deepEqual(writing(), ["services:p1", "account:p1"], "the second one still runs");
  assert.deepEqual(unsaved(), [["services:p1", "Could not save the assignment"]]);
  answers[2]!(null);
  await other;
  assert.equal(unsaved().length, 1, "another part says nothing of it");
  answers[1]!(null);
  await second;
  assert.deepEqual([writing(), unsaved()], [[], []]);
  // A write that throws leaves nothing locked.
  await assert.rejects(projectWrite(host, "account", "p1", () => Promise.reject(new Error("gone"))));
  assert.deepEqual(writing(), []);
});

test("while a project's account is written its choice and its order can't be changed", () => {
  const saveChanged = () => assert.fail("nothing is written");
  const theme = {};
  const choice = mounted<[object], Drawn>("client/project-account.tsx", "ProjectAccount", {
    ACTIVE: "",
    setProjectAccount,
    accountOptions: () => [],
  });
  const order = mounted<[object], Drawn>("client/project-account.tsx", "ProjectOrder", {
    ...{ accountOrder, orderOffered, setProjectAccount, CHANGE_ORDER, SET_OWN_ORDER, USE_ORDER_FOR_ALL },
  });
  const all = claudeSettingsSchema.parse({
    autoSwitch: true,
    accounts: [{ name: "work" }, { name: "studio" }, { name: "spare" }],
    activeAccount: "work",
  });
  const own = setAccountOrder(all, "p1", ["studio", "work"]).values;
  for (const saving of [true, false]) {
    const given = { id: "p1", label: "Account", saveChanged, saving, theme };
    assert.equal(choice({ ...given, values: all }).props.disabled, saving);
    for (const [values, count] of [
      [all, 1],
      [own, 2],
    ] as const) {
      const actions = order({ ...given, values }).props.actions as RowAction[];
      assert.deepEqual(
        actions.map(({ disabled }) => disabled),
        Array(count).fill(saving),
      );
    }
  }
});

test("B51: while a project's services are written every switch of them is locked, also in an editor opened meanwhile", () => {
  const locked: unknown[] = [];
  const editor = (writing: boolean) =>
    mounted<[object], Drawn>("client/project-services.tsx", "ProjectServicesEditor", {
      ...{ assignedServices, RUNNING_NOTE: "" },
      useToast: () => undefined,
      useQueryClient: () => undefined,
      useCallback: (made: unknown) => made,
      useProjectWriting: (...of: unknown[]) => (assert.deepEqual(of, ["h", "services", "p1"]), writing),
      useAssigned: () => ({}),
      ownListLoss: () => null,
      serviceRows: ({ disabled }: { disabled: boolean }) => (locked.push(disabled), []),
    });
  for (const writing of [true, false]) {
    const given = {
      hostId: "h",
      projectId: "p1",
      values: settingsSchema.parse({}),
      services: [],
      lines: null,
      theme: {},
    };
    const [defaults] = drawnIn(editor(writing)(given), "Framed")[0]!.props.rows as ListRow[];
    assert.equal(defaults!.toggle?.disabled, writing);
    const first = { key: "renew", title: "Session in use" };
    const withFirst = drawnIn(editor(writing)({ ...given, first: [first] }), "Framed")[0]!.props.rows as ListRow[];
    assert.deepEqual([withFirst[0], withFirst[1]!.key], [first, "defaults"], "the sheet's own row stands above");
    assert.equal(locked.pop(), writing);
  }
});

test("B51: the number of agents at work holds for the box's state it was read in, and not once it can't be read", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const answers: { resolve(working: number): void; reject(error: Error): void }[] = [];
  const observer = new QueryObserver<unknown>(client, { queryKey: ["none"], enabled: false });
  const stop = observer.subscribe(() => undefined);
  const read = mounted<[string, string | null], { status: object | undefined; working: number | null }>(
    FILE,
    "useProjectStatus",
    {
      statusKey,
      statusRpc: {},
      useRpc: () => () =>
        new Promise((resolve, reject) =>
          answers.push({ resolve: (working) => resolve({ working, assigned: [] }), reject }),
        ),
      useQuery: (options: QueryObserverOptions<unknown>) => {
        observer.setOptions(options);
        return observer.getCurrentResult();
      },
    },
  );
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const running = () => read("p1", BOX_TEXTS.running);
  assert.equal(running().working, null);
  answers[0]!.resolve(2);
  await settled();
  assert.equal(running().working, 2);
  // Force Restart: the number of before is not said while the box restarts, nor once it runs again and none was read.
  assert.equal(read("p1", "Restarting…").working, null);
  assert.ok(read("p1", "Restarting…").status, "the rest of the status stays");
  const kept = client.getQueryCache();
  await until(
    () => kept.find({ queryKey: [...statusKey("p1"), "agents", BOX_TEXTS.running] }) === undefined,
    "the answer of the state before is let go",
  );
  assert.equal(running().working, null);
  answers.at(-1)!.resolve(0);
  await settled();
  assert.equal(running().working, 0);
  // A read that fails after one that did not.
  const again = client.refetchQueries({ queryKey: statusKey("p1") });
  answers.at(-1)!.reject(new Error("no answer"));
  await again;
  await settled();
  assert.deepEqual([running().working, running().status !== undefined], [null, true]);
  stop();
  client.clear();
});

/** What the sheet's step *Sign in* and its row *Session in use* need, with nothing known of a login and nothing pressed. */
const NO_SIGN_IN = {
  RENEW_FAILED: "",
  useRowPresses: () => ({ busy: false, press: () => undefined, drawn: (row: ListRow) => row }),
  useSessionInUse: () => ({ key: "renew", title: "Session in use" }),
  ...{ gatewaySet, boxListState: (list: unknown) => list ?? "none" },
  useSignIn: () => ({ step: null }),
};

test("B294: a box made while the sheet stands opens the step Sign in by itself, once; it copies the commands, and Got It puts it away for this home", () => {
  let said: SignIn | undefined;
  let there = false;
  let list = "read";
  let open = new Set<SheetPart>(["box"]);
  const away: string[] = [];
  const copied: string[] = [];
  const none = () => null;
  const draw = mounted<[object], Drawn>(FILE, "Sheet", {
    ...{ BOX_TEXTS, boxShares, boxNote, boxSays, moreSays, noticesOf, accountSays, servicesSay, asWritten },
    ...{ CONNECTION_TEXTS, SETTINGS_UNREAD: "", ACCOUNT_NOTE: "", LIST_UNREAD: "" },
    ...NO_SIGN_IN,
    useProjectStatus: () => ({ status: undefined, working: null }),
    useSignIn: (_host: string, _id: string, { there: is, gateway }: { there: boolean; gateway: boolean | null }) => ({
      step: is ? signInStep(said, gateway, (home) => away.includes(home)) : null,
      putAway: (home: string) => away.push(home),
    }),
    useProjectWriting: () => false,
    useClaudeStatus: () => ({}),
    useWayBack: () => none,
    useServices: none,
    listedServices: () => ({ state: "read", value: [] }),
    useAssigned: () => ({ view: { chosen: 0, total: 0, gone: [] } }),
    assignedServices: () => [],
    claudeProjectView: none,
    projectRows: none,
    useProjectMessages: () => ({ messages: {}, schedules: {}, question: null }),
  });
  const row = () => {
    const sheet = { toggle: (part: SheetPart) => void (open = new Set([...open, part])) };
    const project = { projectId: "p1", notices: [], button: null, line: {}, facts: [], buttons: [], there };
    const drawn = draw({
      ...{ open: true, hostId: "h", project: PROJECT, sheet, parts: open, accounts: null, accountsLoading: false },
      work: { view: { projects: [project] }, notesOf: () => [], last: list },
      vault: settingsSchema.parse({}),
      documents: { vault: { state: "read" } },
      theme: {},
    });
    const rows = drawnIn(drawn, "List")[0]!.props.rows as ListRow[];
    return rows.find(({ key }) => key === "signIn") ?? null;
  };
  assert.equal(row(), null, "no box");
  there = true;
  assert.equal(row(), null, "not read yet");
  said = { home: "1-1", claude: "missing", codex: "missing" };
  row();
  assert.ok(open.has("signIn"), "opened by itself");
  const step = row()!;
  assert.equal(step.line?.text, "Claude Code and Codex have no login in this box yet");
  const opened = mounted<[object], Drawn>(FILE, "SignInOpened", {
    BOX_TEXTS,
    signInFact: ({ label }: { label: string }) => ({ label, value: "" }),
    useCopy: () => (command: string) => void copied.push(command),
  })((step.more as unknown as Drawn).props);
  const { actions } = opened.props as { actions: RowAction[] };
  assert.deepEqual(
    actions.map(({ label }) => label),
    ["Copy Claude Command", "Copy Codex Command", "Got It"],
  );
  for (const { onPress } of actions) onPress();
  assert.deepEqual(copied, ["claude", "codex login --device-auth"]);
  assert.equal(row(), null, "put away");
  // Folded by the user it stays folded; a box that was there before its list was read opens nothing by itself either.
  away.length = 0;
  open = new Set(["box"]);
  assert.notEqual(row(), null);
  assert.ok(!open.has("signIn"));
  [there, list] = [false, "none"];
  row();
  [there, list] = [true, "read"];
  row();
  assert.ok(!open.has("signIn"));
});

test("the sheet's row Box opens only what there is: without a box, or while the list can't be read, it has no chevron", () => {
  const none = () => null;
  const ROW = { line: {}, opens: {} };
  const list = (row: object, working: number | null = null) => {
    const draw = mounted<[object], Drawn>(FILE, "Sheet", {
      ...{ BOX_TEXTS, boxShares, boxNote, boxSays, moreSays, noticesOf, accountSays, servicesSay, asWritten },
      ...{ CONNECTION_TEXTS, SETTINGS_UNREAD: "", ACCOUNT_NOTE: "", LIST_UNREAD: "" },
      useProjectStatus: () => ({ status: undefined, working }),
      ...NO_SIGN_IN,
      useProjectWriting: () => false,
      useClaudeStatus: () => ({}),
      useWayBack: () => none,
      useServices: none,
      listedServices: () => ({ state: "read", value: [] }),
      useAssigned: () => ({ view: { chosen: 0, total: 0, gone: [] } }),
      assignedServices: () => [],
      claudeProjectView: none,
      projectRows: none,
      useProjectMessages: () => ({ messages: ROW, schedules: ROW, question: null }),
    });
    const drawn = draw({
      open: true,
      hostId: "h",
      project: PROJECT,
      sheet: {},
      parts: new Set(["box"]),
      work: {
        view: { projects: [{ projectId: "p1", notices: [], button: null, line: {}, ...row }] },
        notesOf: () => [],
      },
      vault: settingsSchema.parse({}),
      documents: { vault: { state: "read" } },
      accounts: null,
      theme: {},
    });
    const rows = drawnIn(drawn, "List")[0]!.props.rows as ListRow[];
    return Object.fromEntries(rows.map(({ key, more, opened }) => [key, [more !== undefined, opened?.open]]));
  };
  const folder = { label: BOX_TEXTS.facts.folder, value: PROJECT.rootPath };
  assert.deepEqual(list({ facts: [folder], buttons: [] }), {
    box: [false, undefined],
    services: [true, false],
    messages: [true, false],
    schedules: [true, false],
    more: [true, false],
  });
  const stop = { label: BOX_TEXTS.stop, act: null };
  assert.deepEqual(list({ facts: [folder], buttons: [stop] }).box, [true, true]);
  assert.deepEqual(list({ facts: [folder, { label: BOX_TEXTS.facts.error, value: "x" }], buttons: [] }).box, [
    true,
    true,
  ]);
});

test("the sheet's end only closes it: no write holds Done or X back, and its rows stand in one card in their order", () => {
  const sheet = functionIn(FILE, "Sheet");
  const [dialog] = jsxIn(sheet, "Dialog");
  assert.equal(dialog!.attributes.get("close"), "sheet.close");
  assert.deepEqual(
    jsxIn(sheet, "DialogDone").map((end) => [end.attributes.get("says"), end.attributes.get("close")]),
    [['"Changes save right away"', "sheet.close"]],
  );
  const done = jsxIn(functionIn("client/visuals.tsx", "DialogDone"), "Button");
  assert.deepEqual(
    done.map((b) => [b.attributes.get("onPress"), b.attributes.has("disabled"), b.attributes.has("work")]),
    [["close", false, false]],
  );
  const rows = printed(initializers(sheet, "rows")[0]!);
  const places = SHEET_PARTS.map((part) => rows.search(new RegExp(`part\\(\\s*"${part}"`)));
  assert.ok(
    places.every((place, i) => place >= 0 && (i === 0 || place > places[i - 1]!)),
    places.join(),
  );
  assert.equal(jsxIn(sheet, "List").length, 1);
});

/** `Sheet` with its messages as given, and what it hands them. */
function sheetWith(question: object | null) {
  const given: object[] = [];
  const none = () => null;
  const draw = mounted<[object], Drawn>(FILE, "Sheet", {
    ...{ BOX_TEXTS, boxShares, boxNote, boxSays, moreSays, noticesOf, accountSays, servicesSay, asWritten },
    ...{ CONNECTION_TEXTS, SETTINGS_UNREAD: "", ACCOUNT_NOTE: "", LIST_UNREAD: "" },
    useProjectStatus: () => ({ status: undefined, working: null }),
    ...NO_SIGN_IN,
    useProjectWriting: () => false,
    useClaudeStatus: () => ({}),
    useWayBack: () => none,
    useServices: none,
    listedServices: () => ({ state: "read", value: [] }),
    useAssigned: () => ({ view: { chosen: 0, total: 0, gone: [] } }),
    assignedServices: () => [],
    claudeProjectView: none,
    projectRows: none,
    useProjectMessages: (props: object) => (given.push(props), { messages: {}, schedules: {}, question }),
  });
  const notices = (["messages", "schedules", "services"] as const).map((of) => ({
    key: of,
    tone: "danger",
    text: of,
    of,
  }));
  const drawn = (parts: SheetPart[], open = true) =>
    draw({
      open,
      hostId: "h",
      project: PROJECT,
      sheet: { close: none },
      parts: new Set(parts),
      work: {
        projects: [PROJECT],
        view: { projects: [{ projectId: "p1", notices, button: null, line: {}, facts: [], buttons: [] }] },
        notesOf: (some: object[]) => some,
      },
      vault: settingsSchema.parse({}),
      documents: { vault: { state: "read" } },
      accounts: null,
      theme: {},
    });
  return { given, drawn };
}

test("the rows May message and Schedules set by agents read what only they show while they are open, and each has the note of its own write that failed", () => {
  const { given, drawn } = sheetWith(null);
  const rows = drawnIn(drawn(["messages"]), "List")[0]!.props.rows as ListRow[];
  assert.deepEqual((given.at(-1) as { shown: object }).shown, { messages: true, schedules: false });
  drawn(["schedules"]);
  assert.deepEqual((given.at(-1) as { shown: object }).shown, { messages: false, schedules: true });
  for (const part of ["messages", "schedules"]) {
    const row = rows.find(({ key }) => key === part)!;
    assert.deepEqual(
      row.notes?.map(({ text }) => text),
      [part],
    );
  }
});

test("the question before a route or a schedule goes stands in the sheet's place, and the sheet comes back as it was", () => {
  const question = { tag: "Question", props: {}, children: [] };
  const asked = sheetWith(question).drawn(["messages"]);
  assert.deepEqual([drawnIn(asked, "Dialog")[0]!.props.open, drawnIn(asked, "Question").length], [false, 1]);
  const again = sheetWith(null).drawn(["messages"]);
  assert.equal(drawnIn(again, "Dialog")[0]!.props.open, true);
  assert.equal(drawnIn(sheetWith(null).drawn([], false), "Dialog")[0]!.props.open, false);
});

test("the sheet writes a project's services and its account by the parts every tab has for them", () => {
  const names = nodesIn(functionIn(FILE, "Sheet")).map((n) => n.getText());
  assert.ok(names.includes("ProjectServicesEditor") && names.includes("ProjectAccount"));
});
