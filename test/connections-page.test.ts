import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import fc from "fast-check";
import ts from "typescript";
import { noticesOf } from "../client/connections-list";
import { connectionKey, type Connection } from "../client/connections-change";
import { FIRST, focusView, type Thing } from "../client/connections-focus";
import { connectionsModel, type ConnectionsModel, type Inputs } from "../client/connections-model";
import { kept, type Curve } from "../client/connections-place";
import type { useKeptInSight } from "../client/connections-spots";
import { listedServices } from "../client/connection-state";
import { askedAbout } from "../client/connections-sheet-view";
import { CONNECTION_TEXTS, leading } from "../client/connections-texts";
import type { HeadAction, ListRow } from "../client/list";
import { CORNERS } from "../client/edges";
import { BOX_TEXTS } from "../client/boxes-texts";
import { accountOptions } from "../client/claude-view";
import { loaded, type Known } from "../client/known";
import { boxNote, boxSays, boxShares, moreSays, servicesSay } from "../client/project-sheet-view";
import { ROW, SPACE, TARGET } from "../client/shapes";
import { chosenTab, CONNECTIONS_SCREEN, navOf, SETTINGS_TABS, settingsTabs, tabTitle, type TabId } from "../client/nav";
import { claudeSettingsSchema, setProjectAccount, type ClaudeSettings } from "../shared/claude-settings";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { settingsSchema as messagesSchema } from "../shared/switchboard/settings";
import {
  answer,
  anyHost,
  inputs,
  JOB_ACTIVE,
  params,
  read,
  ROUTES,
  service,
  UNLISTED,
  valueOf,
} from "./connections.fixtures";
import {
  commentedOut,
  drawnIn,
  functionIn,
  importGraph,
  initializers,
  jsxIn,
  mounted,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  propertyName,
  returnedJsx,
  writesIn,
  type Drawn,
} from "./source-code";

/*
 * What the Connections page may do and says besides its picture: what it reads, requests and writes, the sentences
 * above it, the frame its curves are drawn in, and every way that leads to it.
 */

const ROOT = join(import.meta.dirname, "..");
const PAGE = "client/connections-page.tsx";
const PICKS = "client/connections-picks.tsx";
const PICTURE = "client/connections-picture.tsx";
const RESOURCES = "client/resources-picture.tsx";
const FRAME = "client/connections-frame.tsx";
const SPOTS = "client/connections-spots.ts";
/** The project's sheet, which *Change…* opens: it writes what is changed in it. */
const SHEET = "client/project-sheet.tsx";
/** The sheet's parts that change what the page shows: messages (what they may write: test/connections.sheet.test.ts), services, account. */
const MESSAGES = "client/project-messages.tsx";
const SERVICES = "client/project-services.tsx";
const ACCOUNT = "client/project-account.tsx";
/** The row *Session in use* over the services, with *Renew Session*. */
const IN_USE = "client/session-in-use.ts";
/** Where the page changes a connection itself: the one place of it that writes, what a change is, and what takes it back. */
const CHANGING = "client/connections-changing.tsx";
const CHANGE = "client/connections-change.ts";
const UNDO = "client/connections-undo.ts";
const SHEET_READS = "client/connections-sheet-reads.ts";
const ROUTE_READS = "client/sb-route-reads.ts";
const STORE = "client/settings-store.ts";
const UPDATE = "client/settings-update.ts";
const code = (file: string) => readFileSync(join(ROOT, file), "utf8");
/** An expression of the code, run as it stands there, with `around` for the names it uses. */
const ran = (node: ts.Node, around: Record<string, unknown> = {}): unknown =>
  runInNewContext(`(${ts.transpile(printed(node)).replace(/;\s*$/, "")})`, around);
/** The page in the frame, read from its source, as Paseo's parts load only in Paseo: a fixed text (N12), so this is all of it. */
const FRAME_PAGE = ((page) => {
  assert.ok(page !== undefined && ts.isNoSubstitutionTemplateLiteral(page), "FRAME_PAGE is no fixed text");
  return page.text;
})(initializers(parseSource(FRAME, code(FRAME)), "FRAME_PAGE")[0]);

// ---- What the page reads, requests and writes ------------------------------------------------------

/** What a file of the page's graph may do, by what the check looks at; anything else found is a problem. */
type Allowed = Readonly<Record<string, readonly string[]>>;

/** The requests the plugin's server gets from the page and those parts of the sheet, each sent by its one home. */
const REQUESTS: Allowed = {
  "client/box-list.ts": ["boxesRpc"],
  "client/service-list.ts": ["catalogRpc"],
  "client/sb-job-reads.ts": ["jobStatusRpc"],
  // The accounts projects were moved to at a limit.
  "client/claude-status.ts": ["claudeStatusRpc"],
  [ROUTE_READS]: ["pairNotesRpc", "listenerStatusRpc"],
  // Paseo's lists: the page while the job is here, the sheet while a row that shows them is open; the rest only the sheet.
  [SHEET_READS]: ["listsRpc", "agentSchedulesRpc", "instructionsRpc", "deleteAgentScheduleRpc"],
  // Check Again asks Infisical itself for the services.
  "client/read-again.ts": ["catalogRpc"],
  // Back to the account a project was moved from at a limit.
  [ACCOUNT]: ["claudeBackRpc"],
  // Renew Session, only when pressed.
  [IN_USE]: ["renewRpc"],
  // The project's status with how many of its agents work, for its box, and nothing else the sheet asks for itself.
  [SHEET]: ["statusRpc"],
  // Once before a change that takes a service away: how many agents are at work there.
  [CHANGING]: ["statusRpc"],
};
const QUERIES = Object.keys(REQUESTS).filter(
  (file) => !["client/read-again.ts", ACCOUNT, CHANGING, IN_USE].includes(file),
);

/** The settings documents read, each where it is read. */
const DOCUMENTS: Allowed = {
  [STORE]: ["settingsDefinition", "deviceSettings"],
  [PAGE]: ["claudeSettingsDefinition", "messagesDefinition"],
  [SHEET]: ["claudeSettingsDefinition", "messagesDefinition"],
};

/** What asks for a query's answer again or changes it, in every file of the graph. */
const RELOADS = [
  "invalidateQueries",
  "refetchQueries",
  "resetQueries",
  "removeQueries",
  "fetchQuery",
  "prefetchQuery",
  "setQueryData",
  "ensureQueryData",
  "refetch",
];
const RELOADING: Allowed = {
  // Check Again, for what the page shows.
  "client/read-again.ts": ["setQueryData", "invalidateQueries", "refetchQueries"],
  // The agent schedules, after one is deleted (`onlySchedulesReload`).
  [SHEET_READS]: ["invalidateQueries"],
  // A project's status in its workspace, after its services changed.
  [SERVICES]: ["invalidateQueries"],
  // After Renew Session: the service list, which the plugin read anew for it, and the project's status.
  [IN_USE]: ["invalidateQueries"],
  // The Overview's answer of its own check of the connection; the page asks for none.
  "client/connection-state.ts": ["setQueryData"],
};

/** What writes a settings document (`writesIn`): the updater's hook and function, the resets, a document's own writes. */
const SETTINGS_WRITERS = {
  functions: ["useSettingsUpdater", "updateDocument", "resetDocument", "resetAndSay"],
  methods: ["save", "reset", "reload"],
};
/**
 * The functions a settings write may stand in: the plugin's one updater and reset, the sheet and the page's change of a
 * connection, whose every use of it `UPDATERS` names; the page itself and the sheet's parts have none.
 */
const WRITING: Allowed = {
  [STORE]: ["useSettingsUpdater", "useDeviceSetting"],
  [UPDATE]: ["updateDocument", "resetDocument", "resetAndSay"],
  [SHEET]: ["ProjectSheet"],
  [CHANGING]: ["useChanging"],
};
/**
 * Every place the two name an updater. The sheet: one made for each document it writes, handed to the parts that save with
 * it. The page's change: one for each document, each used once, in the one writer, with the change it was given.
 */
const UPDATERS: Allowed = {
  [SHEET]: [
    "updateVault = useSettingsUpdater<Settings>(vault)",
    "updateClaude = useSettingsUpdater<ClaudeSettings>(claude)",
    "updateMessages = useSettingsUpdater<MessagesSettings>(messages)",
    'documents: MessagesDocuments = { messages: loaded(messages), revision: messages.status === "ready" ? (messages.revision ?? null) : null, vault: loaded(vault), updates: { messages: updateMessages, vault: updateVault }}',
    'said = await projectWrite(hostId, "account", projectId, () => updateChanged(updateClaude, change, SETTINGS_TEXTS.notSaved))',
    "Sheet updateVault={updateVault}",
  ],
  [CHANGING]: [
    "updateVault = useSettingsUpdater<VaultSettings>(documents.vault)",
    "updateClaude = useSettingsUpdater<ClaudeSettings>(documents.claude)",
    "updateMessages = useSettingsUpdater<MessagesSettings>(documents.messages)",
    "return updateChanged(updateVault, write.make, SETTINGS_TEXTS.notSaved);",
    "return updateChanged(updateClaude, write.make, SETTINGS_TEXTS.notSaved);",
    "return updateChanged(updateMessages, phaseWorded(write.make, now.current.jobStatus), SETTINGS_TEXTS.notSaved);",
  ],
};

/** The places the code of one of `UPDATERS` names an updater: its declaration, what is made with it, or the property of the element it is handed to. */
function updaterPlaces(file: string, source: string): string[] {
  const names = ["updateVault", "updateClaude", "updateMessages", "useSettingsUpdater"];
  const places = nodesIn(functionIn(file, WRITING[file]![0]!, source))
    .filter((n) => ts.isIdentifier(n) && names.includes(n.text))
    .map((node) => {
      let at = node.parent;
      while (!ts.isStatement(at) && !ts.isVariableDeclaration(at) && !ts.isJsxAttribute(at)) at = at.parent;
      return ts.isJsxAttribute(at) ? `${printed(at.parent.parent.tagName)} ${printed(at)}` : printed(at);
    });
  return [...new Set(places)];
}

/** What no file of the page's graph has: a way to the outside, or a request but the plugin's own. */
const NEVER = [
  /\buseMutation\(/,
  /\bfetch\(/,
  /XMLHttpRequest/,
  /WebSocket/,
  /EventSource/,
  /sendBeacon/,
  /\bopenExternalUrl\(|[{,]\s*openExternalUrl\s*[,}]/,
  /Linking\./,
  /child_process/,
  // A device setting: the page keeps nothing on a device.
  /\buseDeviceSetting\(/,
];

/** The page's own modules, which its graph must hold: a check of a graph without them would say nothing of them. */
const OWN = [
  "client/connections-model.ts",
  "client/connections-focus.ts",
  "client/connections-list.ts",
  "client/connections-texts.ts",
  "client/connections-place.ts",
  SPOTS,
  PICKS,
  PICTURE,
  FRAME,
  CHANGING,
  CHANGE,
  UNDO,
  "client/connections-choice.ts",
  SHEET,
  MESSAGES,
  SERVICES,
  ACCOUNT,
  IN_USE,
  "client/connections-sheet-view.ts",
  "client/sb-routes.ts",
  ...Object.keys(REQUESTS),
];

/** Whether the sheet reads' one reload, read from its parsed code, is `….invalidateQueries({ queryKey: SB_AGENT_SCHEDULES_KEY })`. */
function onlySchedulesReload(source: string): boolean {
  const reloads = nodesIn(parseSource(SHEET_READS, source)).filter(
    (n): n is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(n) && RELOADS.includes(n.name.text),
  );
  if (reloads.length !== 1) return false;
  const call = reloads[0]!.parent;
  if (!ts.isCallExpression(call) || call.expression !== reloads[0] || call.arguments.length !== 1) return false;
  const [argument] = call.arguments;
  return (
    ts.isObjectLiteralExpression(argument!) &&
    argument.properties.length === 1 &&
    objectOf(argument).get("queryKey") === "SB_AGENT_SCHEDULES_KEY"
  );
}

/**
 * The page's import graph with those of the sheet's parts that change what the page shows. The sheet itself stands in it
 * without what it imports: its box is changed as the Boxes tab does it, which the checks of that tab hold.
 */
function graphOf(override: ReadonlyMap<string, string>): Map<string, string> {
  const source = override.get(SHEET) ?? code(SHEET);
  const bare = new Map(override).set(SHEET, "export {};");
  const graphs = [PAGE, MESSAGES, SERVICES, ACCOUNT, IN_USE].map((entry) => importGraph(entry, bare));
  const imported = graphs[0]!.has(SHEET) ? [[SHEET, source] as const] : [];
  return new Map([...graphs.flatMap((graph) => [...graph]).filter(([file]) => file !== SHEET), ...imported]);
}

/**
 * What would let the page do more than it says: a module of its graph (`graphOf`), however deep, that is part of the
 * daemon, sends another request, reads another settings document, asks for an answer again on its own, opens a way to the
 * outside, or writes settings but by the sheet's updaters in its parts and by those of the page's change of a connection.
 * Empty when it holds.
 */
function pageProblems(override: ReadonlyMap<string, string> = new Map()): string[] {
  const problems: string[] = [];
  const graph = graphOf(override);
  const only = (allowed: Allowed, file: string, found: Iterable<string>, what: string) => {
    for (const one of found) if (!allowed[file]?.includes(one)) problems.push(`${file} ${what} ${one}`);
  };
  const named = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].map((m) => m[1] ?? m[0]);
  for (const [file, source] of graph) {
    if (!/^(?:client|shared)\//.test(file)) problems.push(`${file} is not client or shared code`);
    only(REQUESTS, file, named(source, /\buseRpc\((\w*)/g), "requests");
    only(DOCUMENTS, file, named(source, /\buseSettings\((\w*)/g), "reads the settings");
    only(RELOADING, file, named(source, new RegExp(`\\b(?:${RELOADS.join("|")})\\b`, "g")), "reloads:");
    if (/\buse(?:Query|Queries|SuspenseQuery|InfiniteQuery)\(/.test(source) && !QUERIES.includes(file))
      problems.push(`${file} runs a query`);
    for (const pattern of NEVER)
      if (pattern.test(source) && !(file === STORE && pattern.source.includes("useDeviceSetting")))
        problems.push(`${file}: ${pattern.source}`);
    if (file === SHEET_READS && !onlySchedulesReload(source)) problems.push(`${file} reloads: more than its key`);
  }
  for (const { file, write, inside } of writesIn(graph, SETTINGS_WRITERS))
    if (inside === null || !WRITING[file]?.includes(inside) || (file in UPDATERS && write !== "useSettingsUpdater("))
      problems.push(`${file} writes settings in ${inside ?? "its top level"}: ${write}`);
  for (const [file, places] of Object.entries(UPDATERS))
    for (const place of graph.has(file) ? updaterPlaces(file, graph.get(file)!) : [])
      if (!places.includes(place)) problems.push(`${file} uses an updater: ${place}`);
  for (const file of OWN) if (!graph.has(file)) problems.push(`${file} is not in the page's graph`);
  return problems;
}

/** One thing planted in a file of the graph: how its code changes, and how the problem begins that must be found. */
type Plant = [file: string, change: (source: string) => string, problem: string];
/** `added` at the end of a file; `line` at its start; `to` in place of `from`, which must stand there. */
const after = (added: string) => (source: string) => `${source}\n${added}\n`;
const before = (line: string) => (source: string) => `${line}\n${source}`;
const instead = (from: string, to: string) => (source: string) => {
  assert.ok(source.includes(from), from);
  return source.replace(from, () => to);
};
/** Fails unless the check finds each of the things planted, all planted at once. */
function finds(...plants: Plant[]): void {
  const planted = new Map<string, string>();
  for (const [file, change] of plants) planted.set(file, change(planted.get(file) ?? code(file)));
  const problems = pageProblems(planted);
  for (const [, , problem] of plants)
    assert.ok(
      problems.some((p) => p.startsWith(problem)),
      `${problem}\n${problems.join("\n")}`,
    );
}

test("N7: the Connections page reads, and writes only from the project's sheet and where it changes a connection: no module it or that sheet's parts import, however deep, sends another request, reads another settings document, asks for an answer again on its own, opens a link, writes elsewhere or is daemon code", () => {
  assert.deepEqual(pageProblems(), []);
});

test("N7: the check of what the page may do fails on a request, a reload or a write planted anywhere it could be missed", () => {
  // Another module's hook, however the module is imported.
  const hooks = "client/credentials.tsx requests";
  finds([PAGE, before('import { useCredentialStatus } from "./credentials";'), hooks]);
  finds(
    [PAGE, before("import { useCredentialStatus } from './credentials';"), hooks],
    [PAGE, after('void import("./proxy-ca");'), "client/proxy-ca.tsx requests"],
  );
  const again = (name: string) => after(`export const ${name}Again = (c: { ${name}(): void }) => c.${name}();`);
  const other = after("export function useOther() { return useSettingsUpdater(useVaultSettings()); }");
  finds(
    // Each allowance stays where it is.
    [IN_USE, after("export const useSet = () => useRpc(setTokenRpc);"), `${IN_USE} requests setTokenRpc`],
    [IN_USE, after("export const useIt = () => useQuery({});"), `${IN_USE} runs a query`],
    [SHEET_READS, after("export const useSet = () => useRpc(setTokenRpc);"), `${SHEET_READS} requests setTokenRpc`],
    [
      SERVICES,
      after("export const useIt = () => useSettings(claudeSettingsDefinition);"),
      `${SERVICES} reads the settings claudeSettingsDefinition`,
    ],
    [PICKS, after("export const useIt = () => useQuery({});"), `${PICKS} runs a query`],
    [PAGE, after('export const go = () => openExternalUrl("https://example.com");'), `${PAGE}: \\bopenExternalUrl`],
    [PAGE, after('export const useIt = () => useDeviceSetting("introDone");'), `${PAGE}: \\buseDeviceSetting`],
    // A reload, however it is reached, also in a module that has one of its own.
    [PAGE, again("invalidateQueries"), `${PAGE} reloads: invalidateQueries`],
    [MESSAGES, again("invalidateQueries"), `${MESSAGES} reloads: invalidateQueries`],
    [ACCOUNT, again("invalidateQueries"), `${ACCOUNT} reloads: invalidateQueries`],
    [ROUTE_READS, again("removeQueries"), `${ROUTE_READS} reloads: removeQueries`],
    [SHEET_READS, again("resetQueries"), `${SHEET_READS} reloads: resetQueries`],
    [
      PAGE,
      after("export const more = (q: { refetch(): void }) => { const r = q.refetch; r(); };"),
      `${PAGE} reloads: refetch`,
    ],
    // A write in the page's own modules, or in the sheet's parts but by the updaters they are given.
    [PAGE, after("export const put = (d: { save(): void }) => d.save();"), `${PAGE} writes settings in put`],
    [PAGE, other, `${PAGE} writes settings in useOther`],
    [MESSAGES, other, `${MESSAGES} writes settings in useOther`],
    [SERVICES, other, `${SERVICES} writes settings in useOther`],
    [ACCOUNT, other, `${ACCOUNT} writes settings in useOther`],
  );
  // The sheet itself, whose imports for its box alone are left out: beside its project's status it asks for nothing.
  finds(
    [SHEET, after("export const useSet = () => useRpc(setTokenRpc);"), `${SHEET} requests setTokenRpc`],
    [
      SHEET,
      after("export const useIt = () => useSettings(boxesDefinition);"),
      `${SHEET} reads the settings boxesDefinition`,
    ],
    [SHEET, again("invalidateQueries"), `${SHEET} reloads: invalidateQueries`],
    [SHEET, after('export const go = () => openExternalUrl("https://example.com");'), `${SHEET}: \\bopenExternalUrl`],
    [SHEET, other, `${SHEET} writes settings in useOther`],
    // Also in the one function that holds the documents and their updaters.
    [
      SHEET,
      instead(
        "const updateMessages = useSettingsUpdater<MessagesSettings>(messages);",
        "const updateMessages = useSettingsUpdater<MessagesSettings>(messages);\n  const direct = () => messages.save({} as never, null);\n  const { reset } = vault;",
      ),
      `${SHEET} writes settings in ProjectSheet: `,
    ],
  );
  finds([PAGE, after("export const useIt = () => useRpc(statusRpc);"), `${PAGE} requests statusRpc`]);
  // The page's change of a connection asks for nothing but the agents at work, and writes nowhere but in its one hook.
  finds(
    [CHANGING, after("export const useSet = () => useRpc(setTokenRpc);"), `${CHANGING} requests setTokenRpc`],
    [CHANGING, again("invalidateQueries"), `${CHANGING} reloads: invalidateQueries`],
    [CHANGING, after("export const useIt = () => useQuery({});"), `${CHANGING} runs a query`],
    [CHANGING, other, `${CHANGING} writes settings in useOther`],
    [CHANGE, other, `${CHANGE} writes settings in useOther`],
    [UNDO, other, `${UNDO} writes settings in useOther`],
    [PICTURE, other, `${PICTURE} writes settings in useOther`],
    [
      CHANGING,
      instead(
        "const getStatus = useRpc(statusRpc);",
        'const getStatus = useRpc(statusRpc);\n  void documents.vault.save({} as never, "");',
      ),
      `${CHANGING} writes settings in useChanging: `,
    ],
  );
  // The sheet reads' one reload: a second one beside it, and one of another key.
  const moreThanItsKey = `${SHEET_READS} reloads: more than its key`;
  finds([SHEET_READS, again("invalidateQueries"), moreThanItsKey]);
  finds([SHEET_READS, instead("{ queryKey: SB_AGENT_SCHEDULES_KEY }", "{ queryKey: SB_LISTS_KEY }"), moreThanItsKey]);
});

test("N7: the check of what the page may do fails on a settings write anywhere in its graph, not only in its own modules", () => {
  const projects = "client/tab-projects.ts";
  const own = (name: string) => `${projects} writes settings in ${name}`;
  finds(
    // A helper of another module that writes, by each of the writers, also under another name.
    [
      projects,
      before(
        'import { useSettingsUpdater, useVaultSettings, useSettingsUpdater as useWriter } from "./settings-store";\nimport { resetAndSay, resetDocument, updateDocument, updateDocument as stamp } from "./settings-update";',
      ),
      own("useUpdater"),
    ],
    [
      projects,
      after(
        "export function useUpdater() { const up = useSettingsUpdater(useVaultSettings()); return () => void up((v) => ({ ...v, defaultServices: [] })); }",
      ),
      own("useUpdater"),
    ],
    [
      projects,
      after(
        "export function useUpdate() { const s = useVaultSettings(); return () => void updateDocument(() => s, (v) => ({ ...v, defaultServices: [] })); }",
      ),
      `${own("useUpdate")}: updateDocument(`,
    ],
    [
      projects,
      after("export function useClear() { const s = useVaultSettings(); return () => void resetDocument(s); }"),
      `${own("useClear")}: resetDocument(`,
    ],
    [
      projects,
      after(
        "export function useClearing() { const s = useVaultSettings(); return () => void resetAndSay(s, { error() {} }); }",
      ),
      `${own("useClearing")}: resetAndSay(`,
    ],
    [
      projects,
      after(
        "export function useStamp() { const s = useVaultSettings(); return () => void stamp(() => s as never, (v: { defaultServices: string[] }) => ({ ...v, defaultServices: [] })); }",
      ),
      `${own("useStamp")}: stamp(`,
    ],
    [
      projects,
      after(
        "export function useNamed() { const w = useWriter(useVaultSettings()); return () => void w((v) => ({ ...v, defaultServices: [] })); }",
      ),
      `${own("useNamed")}: useWriter(`,
    ],
    // A write helper beside `updateDocument`, as an arrow or a function, and a save named by a string.
    [
      UPDATE,
      after(
        "export const arrow = (doc: Updatable<{ defaultServices: string[] }>) => doc.save({ defaultServices: [] }, doc.revision!);",
      ),
      `${UPDATE} writes settings in arrow`,
    ],
    [
      UPDATE,
      after(
        "export function put(doc: Updatable<{ defaultServices: string[] }>) { return doc.save({ defaultServices: [] }, doc.revision!); }",
      ),
      `${UPDATE} writes settings in put`,
    ],
    [
      UPDATE,
      after(
        'export const byString = (doc: Updatable<{ defaultServices: string[] }>) => doc["save"]({ defaultServices: [] }, doc.revision!);',
      ),
      `${UPDATE} writes settings in byString`,
    ],
    // A third writer in the settings store, beside its two.
    [
      STORE,
      after(
        "export function useIntroReset() { const d = useSettingsUpdater<DeviceDocument>(useSettings(deviceSettings)); return () => void d((v) => ({ ...v, introDone: false })); }",
      ),
      `${STORE} writes settings in useIntroReset`,
    ],
  );
  // A writer exported under another name, and imported by that one.
  finds(
    [
      PAGE,
      before('import { stamp as put } from "./tab-projects";\nimport { useWriter } from "./settings-store";'),
      `${PAGE} writes settings in Connections: put`,
    ],
    [
      PAGE,
      instead("const nav = useNav();", "const nav = useNav();\n  void put; void useWriter;"),
      `${PAGE} writes settings in Connections: useWriter`,
    ],
    [
      projects,
      before('export { updateDocument as stamp } from "./settings-update";'),
      `${PAGE} writes settings in Connections: put`,
    ],
    [STORE, after("export { useSettingsUpdater as useWriter };"), `${PAGE} writes settings in Connections: useWriter`],
  );
});

test("N7: the project's sheet holds the one updater of each document its parts save with, also while it is closed, so a save goes on after it is, and does nothing with it but hand it to them; the page holds none", () => {
  assert.deepEqual(updaterPlaces(SHEET, code(SHEET)), UPDATERS[SHEET]);
  const page = nodesIn(parseSource(PAGE, code(PAGE))).filter((n) => ts.isIdentifier(n) && /^update/i.test(n.text));
  assert.deepEqual(
    page.map(printed).filter((name) => name !== "updated"),
    [],
  );
  // The page draws the sheet whether one is open or not.
  assert.deepEqual(
    jsxIn(functionIn(PAGE, "Connections"), "ProjectSheetHere").map((e) => [
      e.attributes.get("sheet"),
      printed(e.node.parent).startsWith("<Page compact={phone}>"),
    ]),
    [["sheet", true]],
  );
  const uses = (problem: string) => `${SHEET} uses an updater: ${problem}`;
  const made = "const updateVault = useSettingsUpdater<Settings>(vault);";
  finds([SHEET, instead(made, `${made}\n  const put = updateVault;`), uses("put = updateVault")]);
  finds([SHEET, instead(made, `${made}\n  void updateClaude((doc) => doc);`), uses("void updateClaude")]);
  finds([
    SHEET,
    instead("updateVault={updateVault}", "updateVault={updateMessages}"),
    uses("Sheet updateVault={updateMessages}"),
  ]);
  finds([
    SHEET,
    instead("useSettingsUpdater<ClaudeSettings>(claude)", "useSettingsUpdater(useSettings(messagesDefinition))"),
    uses("updateClaude = useSettingsUpdater(useSettings(messagesDefinition))"),
  ]);
});

/**
 * What the page's change of a connection may write, read from its parsed code: its one writer (`save`, run through
 * `projectWrite` for the project the write names) with the write a decision or Undo gave, and each write one of the
 * sheet's own change functions on the document as saved by then, for the project whose connection it is.
 */
function connectionProblems(changing: string, change: string): string[] {
  const problems: string[] = [];
  const same = (what: string, found: string[], allowed: readonly string[]) => {
    for (const one of found) if (!allowed.includes(one)) problems.push(`${what}: ${one}`);
    for (const one of allowed) if (!found.includes(one)) problems.push(`${what} lacks: ${one}`);
  };
  const hook = functionIn(CHANGING, "useChanging", changing);
  const naming = (name: string) =>
    nodesIn(parseSource(CHANGING, changing)).flatMap((n) =>
      ts.isIdentifier(n) && n.text === name && !ts.isImportSpecifier(n.parent) ? [printed(n.parent)] : [],
    );
  same(
    "the writer",
    naming("save").map((text) => text.split(" = ")[0]!),
    ["save", "save(kept.write)"],
  );
  same(
    "projectWrite takes",
    nodesIn(hook)
      .filter(ts.isCallExpression)
      .filter((call) => printed(call.expression) === "projectWrite")
      .map((call) => call.arguments.slice(0, 3).map(printed).join()),
    ["hostId,write.part,write.project"],
  );
  same("a write is kept as", initializers(hook, "kept").map(printed), [
    'tracked(step.write, connection.kind === "message" ? connection.to : null)',
  ]);
  const makes = nodesIn(parseSource(CHANGE, change)).flatMap((n) =>
    ts.isPropertyAssignment(n) && propertyName(n.name) === "make" ? [printed(n.initializer)] : [],
  );
  same("a change is", makes, [
    "(doc) => changeProjectServices(doc, project, change, index!, clashed)",
    "(doc) => on || (Object.hasOwn(doc.projectAccounts, project) && doc.projectAccounts[project] === account) ? setProjectAccount(doc, project, on ? account : null) : { values: doc, problem: T.not.account(nameOf(project), accountLabel(doc, account)) }",
    "(doc) => setSameProject(doc, project, on, terms!.newAgent)",
    "on ? (doc) => setRoute(doc, project, to, terms!.newAgent!) : (doc) => removeRoute(doc, project, to)",
    // `asDecided`: one of those made, or the document as it came, where more would go than the page said.
    "(doc) => { const made = write.make(doc); const lost = lostBy(assignedServices(doc, project), assignedServices(made.values, project)); return lost.every((service) => loses.includes(service)) ? made : refused(doc); }",
    "(doc) => { const made = write.make(doc); const now = doc.pairs.filter((rule) => rule.fromProject === project && rule.toProject === to); return made.problem !== null || now.length === 0 || sameData(now, rules) ? made : refused(doc); }",
  ]);
  same("a refused write gives", initializers(parseSource(CHANGE, change), "refused").map(printed), [
    "<Doc>(doc: Doc) => ({ values: doc, problem: T.elsewhere })",
  ]);
  return problems;
}

test("N7: the page changes a connection by its one writer, with the sheet's own change functions, for the project whose connection it is", () => {
  const [changing, change] = [code(CHANGING), code(CHANGE)];
  assert.deepEqual(connectionProblems(changing, change), []);
  assert.deepEqual(updaterPlaces(CHANGING, changing), UPDATERS[CHANGING]);
  const planted: Array<[string, string]> = [
    ["await save(kept.write)", "await save({ ...kept.write, project: other })"],
    ["const land = (", "const put = save;\n  const land = ("],
    ["projectWrite(hostId, write.part, write.project,", "projectWrite(hostId, write.part, other,"],
    ["tracked(step.write,", "tracked(other,"],
    ["changeProjectServices(doc, project,", "changeProjectServices(doc, other,"],
    ["setProjectAccount(doc, project,", "setProjectAccount(doc, other,"],
    ["removeRoute(doc, project, to)", "withoutProject(doc, project)"],
    ["setRoute(doc, project, to,", "setRoute(doc, to, project,"],
    ["loses.includes(service)) ? made", "loses.includes(service)) || other ? made"],
    ["sameData(now, rules) ? made", "sameData(now, rules) ? removeRoute(doc, other, to)"],
    ["=> ({ values: doc, problem: T.elsewhere })", "=> ({ values: other, problem: null })"],
  ];
  for (const [from, to] of planted) {
    assert.ok(changing.includes(from) || change.includes(from), from);
    const [one, two] = [changing, change].map((source) => source.replace(from, () => to));
    assert.notDeepEqual(connectionProblems(one!, two!), [], to);
  }
  const uses = (problem: string) => `${CHANGING} uses an updater: ${problem}`;
  const made = "const getStatus = useRpc(statusRpc);";
  finds([CHANGING, instead(made, `${made}\n  void updateClaude((doc) => doc);`), uses("void updateClaude")]);
  finds([
    CHANGING,
    instead(
      "updateChanged(updateVault, write.make",
      "updateChanged(updateVault, (doc) => ({ values: doc, problem: null })",
    ),
    uses("return updateChanged(updateVault, (doc)"),
  ]);
});

/**
 * What the sheet's services and account write but should not, read from the parsed code of the sheet and of the account's
 * part. The sheet hands the Agent Vault updater to the editor of that tab (`ProjectServicesEditor`) with its own project;
 * the account's two changes are `setProjectAccount` for its own project. Neither hands its updater on under another name.
 */
function partProblems(sheetSource: string, accountSource: string): string[] {
  const problems: string[] = [];
  const sheet = functionIn(SHEET, "Sheet", sheetSource);
  for (const given of ["project", "vault", "accounts", "updateVault", "saveAccount"])
    if (initializers(sheet, given).length > 0) problems.push(`the sheet makes ${given} itself`);
  const ids = nodesIn(sheet).filter((n) => ts.isBindingElement(n) && printed(n.name) === "id");
  if (ids.map((n) => printed(n.parent.parent)).join() !== "{ id, title } = project")
    problems.push("the sheet's id is not its project's");
  const [editor] = jsxIn(sheet, "ProjectServicesEditor");
  const handed = ["projectId", "values", "update"].map((name) => editor?.attributes.get(name)).join();
  if (handed !== "id,vault,updateVault") problems.push(`the services take ${handed}`);
  for (const tag of ["ProjectAccount", "ProjectOrder"])
    for (const { attributes } of jsxIn(sheet, tag)) {
      const given = ["id", "values", "saveChanged"].map((name) => attributes.get(name)).join();
      if (given !== "id,accounts,saveAccount") problems.push(`${tag} takes ${given}`);
    }
  for (const node of nodesIn(sheet)) {
    if (!ts.isIdentifier(node) || !["updateVault", "saveAccount"].includes(node.text)) continue;
    const at = node.parent;
    const named = ts.isBindingElement(at) || ts.isPropertySignature(at) || ts.isMethodSignature(at);
    const given = ts.isJsxExpression(at) && ts.isJsxAttribute(at.parent);
    if (!named && !given) problems.push(`the sheet uses ${node.text}: ${printed(at)}`);
  }
  const account = functionIn(ACCOUNT, "ProjectAccount", accountSource);
  const saves = nodesIn(account).filter((n) => ts.isIdentifier(n) && n.text === "saveChanged");
  for (const { parent: at } of saves) {
    if (ts.isBindingElement(at)) continue;
    const change = ts.isCallExpression(at) ? printed(at.arguments[0]!) : printed(at);
    if (change !== "(v) => setProjectAccount(v, id, value === ACTIVE ? null : value)")
      problems.push(`the account writes ${change}`);
  }
  if (saves.length !== 2) problems.push(`the account names its updater ${saves.length} times`);
  return problems;
}

test("N7: the sheet's services change only its project's services, in the Agent Vault tab's editor, its account only its project's account, each through the updater it is given", () => {
  const [sheet, account] = [code(SHEET), code(ACCOUNT)];
  assert.deepEqual(partProblems(sheet, account), []);
  const id = "const { id, title } = project;";
  const change = "setProjectAccount(v, id, value === ACTIVE ? null : value)";
  const planted: Array<[string, string]> = [
    ["projectId={id}", "projectId={projectOf()}"],
    [change, "setProjectAccount(v, other, value === ACTIVE ? null : value)"],
    [change, "removeAccount(v, id)"],
    [id, `${id}\n  void updateVault((v) => v);`],
    [id, `${id}\n  const put = updateVault;`],
    [id, "const { title } = project;\n  const { id } = chosen;"],
    [id, `${id}\n  {\n    const updateVault = useSettingsUpdater(useVaultSettings());\n  }`],
    ["saveChanged={saveAccount}", "saveChanged={(change) => saveOf(other)(change)}"],
  ];
  for (const [from, to] of planted) {
    assert.ok(sheet.includes(from) || account.includes(from), from);
    const changed = [sheet, account].map((source) => source.replace(from, () => to));
    assert.notDeepEqual(partProblems(changed[0]!, changed[1]!), [], to);
  }
});

const SHOP = { id: "p-shop", title: "web-shop" };

/** The project's sheet of web-shop as the page draws it (`Sheet`), with its row's services open. */
function drawnSheet(vault: object, listed: object): { row: ListRow; opened: Drawn } {
  const none = () => null;
  const texts = {
    BOX_TEXTS,
    CONNECTION_TEXTS,
    SETTINGS_UNREAD: "unread",
    ACCOUNT_NOTE: "",
    LIST_UNREAD: "no list",
    RENEW_FAILED: "",
  };
  const draw = mounted<[object], Drawn>(SHEET, "Sheet", {
    ...{ ...texts, boxShares, boxNote, boxSays, moreSays, servicesSay, noticesOf: () => [], asWritten: String },
    ...{ accountSays: none, claudeProjectView: none, projectRows: none, assignedServices: () => [] },
    useProjectStatus: () => ({ status: undefined, working: null }),
    ...{ gatewaySet: none, boxListState: none, useSignIn: () => ({ step: null }) },
    useProjectWriting: () => false,
    useRowPresses: () => ({ busy: false, press: none, drawn: (row: ListRow) => row }),
    useSessionInUse: () => ({ key: "renew", title: "Session in use" }),
    useClaudeStatus: () => ({}),
    useWayBack: () => none,
    useServices: none,
    listedServices: () => listed,
    useAssigned: () => ({ view: { chosen: 0, total: 0, gone: [] } }),
    useProjectMessages: () => ({ messages: {}, schedules: {}, question: null }),
  });
  const known = vault as Known<object>;
  const drawn = draw({
    hostId: "host-1",
    project: SHOP,
    sheet: {},
    parts: new Set(["services"]),
    documents: { vault: known },
    vault: known.state === "read" ? known.value : null,
    accounts: null,
    work: {
      view: { projects: [{ projectId: SHOP.id, notices: [], button: null, line: {}, facts: [], buttons: [] }] },
      notesOf: () => [],
    },
    theme: {},
  });
  const row = (drawnIn(drawn, "List")[0]!.props.rows as ListRow[]).find(({ key }) => key === "services")!;
  return { row, opened: row.more as unknown as Drawn };
}

test("N5: the sheet's services say of no service that it is gone before the list was read: they are being checked until then, and where the list can't be read they say so", () => {
  const github = service("github");
  const states = [{ state: "reading" }, { state: "failed", error: "no answer from 192.0.2.10" }, read([github])];
  const shown = (values: object, listed: object) => {
    const { row, opened } = drawnSheet(values, listed);
    const [editor] = drawnIn(opened, "ProjectServicesEditor");
    if (editor !== undefined) assert.equal(editor.props.hostId, "host-1");
    else assert.deepEqual([row.line?.text], drawnIn(opened, "RowMore")[0]!.props.notes);
    return editor === undefined
      ? drawnIn(opened, "RowMore").flatMap((e) => e.props.notes)
      : [editor.props.services, editor.props.catalogError];
  };
  const { checking } = CONNECTION_TEXTS;
  const settings = read(vaultSchema.parse({}));
  assert.deepEqual(
    states.map((listed) => shown(settings, listed)),
    [[checking], [[], "no list"], [[github], null]],
  );
  // Its settings not read: no editor, whatever the list is.
  for (const listed of states.slice(1)) {
    assert.deepEqual(shown({ state: "reading" }, listed), [checking]);
    assert.deepEqual(shown({ state: "failed" }, listed), ["unread"]);
  }
});

test("N5: the page and its project's sheet go by one list of services, the last one Infisical gave, also while it fails now", () => {
  const page = functionIn(PAGE, "Connections");
  assert.deepEqual(initializers(page, "listed").map(printed), ["listedServices(useServices())"]);
  assert.deepEqual(initializers(page, "view").map(printed), ["focusView(model, listed, state)"]);
  assert.deepEqual(initializers(functionIn(SHEET, "Sheet"), "listed").map(printed), ["listedServices(useServices())"]);
  const given = { services: [service("github")], failure: null, waiting: false, configProblems: [], hostId: "host-1" };
  const gone = (fetchedAt: string | null, error: string | null) =>
    focusView(connectionsModel(inputs()), listedServices(read({ ...given, fetchedAt, error })), FIRST).troubles.flatMap(
      ({ entry }) => (entry === null ? [] : [entry]),
    );
  const once = "2026-12-01T00:00:00.000Z";
  const before = gone(once, null);
  assert.ok(before.includes("stripe") && !before.includes("github"));
  assert.deepEqual(gone(once, "no answer"), before);
  assert.deepEqual(gone(null, "no answer"), []);
});

test("the sheet's account never offers one that went while it was open: what is saved stands, and a choice is written at once for its project, as said at its row in Boxes", async () => {
  const document = (...names: string[]) =>
    claudeSettingsSchema.parse({
      accounts: names.map((name) => ({ name })),
      activeAccount: "work",
      projectAccounts: { "p-shop": "work" },
    });
  const written: unknown[] = [];
  /** Where each write is said to belong, so the project's row in Boxes hears of it too (B51). */
  const told: unknown[] = [];
  const draw = mounted<[object], Drawn>(SHEET, "ProjectSheet", {
    ...{ loaded, claudeSettingsDefinition: {}, messagesDefinition: {}, SETTINGS_TEXTS: {} },
    useToast: () => ({ error: assert.fail }),
    useVaultSettings: () => ({ status: "loading" }),
    useSettings: () => ({ status: "loading" }),
    useSettingsUpdater: () => undefined,
    projectWrite: (host: string, part: string, id: string, write: () => Promise<string | null>) => {
      told.push([host, part, id]);
      return write();
    },
    updateChanged: (_: unknown, change: (doc: ClaudeSettings) => { values: ClaudeSettings }) => {
      written.push(change(document("work", "studio")).values.projectAccounts);
      return null;
    },
  });
  const work = { projects: [SHOP], refs: new Map(), pace: false, asking: false };
  const sheet = { at: { id: SHOP.id, open: new Set(["account"]) }, close: assert.fail };
  const { saveAccount } = drawnIn(draw({ hostId: "host-1", sheet, work }), "Sheet")[0]!.props;
  const choice = (values: ClaudeSettings) =>
    mounted<[object], Drawn>(ACCOUNT, "ProjectAccount", { ACTIVE: "", accountOptions, setProjectAccount })({
      ...{ id: SHOP.id, label: "Account", values, saveChanged: saveAccount, saving: false },
    }).props as { value: string; options: { value: string }[]; onValueChange(value: string): void };
  const both = choice(document("work", "studio"));
  assert.deepEqual([both.value, both.options.map(({ value }) => value)], ["work", ["", "work", "studio"]]);
  // It went meanwhile: no more offered, and what is saved stands.
  const left = choice(document("work"));
  assert.deepEqual([left.value, left.options.map(({ value }) => value)], ["work", ["", "work"]]);
  assert.deepEqual([written, told], [[], []]);
  both.onValueChange("studio");
  assert.deepEqual(written, [{ "p-shop": "studio" }]);
  assert.deepEqual(told, [["host-1", "account", "p-shop"]]);
});

/**
 * The page's reads of the routes, on its code or other code (the planted ones): the messages document, and a route's two
 * reads through their one home with the Messages tab's keys, each once, as often as the box list is read (its `pace`),
 * handed to the model as the view models take them.
 */
function routeReadsCheck(source: string): void {
  const page = functionIn(PAGE, "Connections", source);
  const calls = (name: string) =>
    nodesIn(page).filter((n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === name);
  assert.deepEqual(
    nodesIn(page)
      .filter((n) => ts.isVariableDeclaration(n) && n.initializer !== undefined)
      .map((n) => n as ts.VariableDeclaration)
      .filter((d) => printed(d.initializer!) === "useBoxList(host.id)")
      .map((d) => printed(d.name)),
    ["{ answer, pending, pace }"],
  );
  assert.deepEqual(
    calls("usePairNotes").map((c) => c.arguments.map(printed)),
    [["messages", "pace"]],
  );
  assert.deepEqual(
    calls("useListenerStatus").map((c) => c.arguments.map(printed)),
    [["messages", "jobStatus", "pace"]],
  );
  assert.deepEqual(initializers(page, "messages").map(printed), ["loaded(messagesDocument)"]);
  assert.deepEqual(initializers(page, "messagesDocument").map(printed), ["useSettings(messagesDefinition)"]);
  // Where the job is: the one read of the job's status, with the other tabs' key (the document's revision).
  assert.deepEqual(initializers(page, "jobStatus").map(printed), [
    'useJobStatus(messages, messagesDocument.status === "ready" ? (messagesDocument.revision ?? null) : null)',
  ]);
  const model = calls("connectionsModel");
  assert.equal(model.length, 1);
  const given = objectOf(model[0]!.arguments[0]);
  assert.deepEqual(
    ["messages", "notes", "listener", "jobStatus"].map((key) => given.get(key)),
    ["messages", "notesRead(notes)", "known(listener)", "jobStatus"],
  );
}

test("the page reads the messages document and a route's two reads with the Messages tab's keys, as often as it reads the box list", () => {
  const source = code(PAGE);
  routeReadsCheck(source);
  for (const [line, instead] of [
    ["const notes = usePairNotes(messages, pace);", "const notes = usePairNotes(messages, 2000);"],
    [
      "const listener = useListenerStatus(messages, jobStatus, pace);",
      "const listener = useListenerStatus(messages, jobStatus);",
    ],
    [
      "const { answer, pending, pace } = useBoxList(host.id);",
      "const { answer, pending } = useBoxList(host.id);\n  const pace = 1000;",
    ],
  ])
    assert.throws(() => routeReadsCheck(commentedOut(source, line!, instead!)), assert.AssertionError, line);
  // The box list's pace is the one its query reads at.
  const hook = functionIn("client/box-list.ts", "useBoxList");
  assert.deepEqual(initializers(hook, "pace").map(printed), ["paceOf(query.data)"]);
  const query = nodesIn(hook).find(
    (n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "useQuery",
  );
  assert.equal(objectOf(query!.arguments[0]).get("refetchInterval"), "(q) => paceOf(q.state.data)");
});

// ---- What it says above the picture ----------------------------------------------------------------

const notices = (patch: Partial<Inputs> = {}) => noticesOf(connectionsModel(inputs(patch)));

test("several documents not readable at once: one sentence each, boxes first, each with the tab that says why", () => {
  const failed = { state: "failed" } as const;
  assert.deepEqual(notices({ boxes: failed, claude: failed, vault: failed, messages: failed }), [
    {
      key: "boxes",
      text: "No box overview on this host",
      hint: "The Boxes tab says what is wrong",
      tab: "boxes",
    },
    {
      key: "claude",
      text: "Claude accounts can't be read",
      hint: "The Claude accounts tab says what is wrong",
      tab: "claude",
    },
    {
      key: "vault",
      text: "Agent Vault settings can't be read",
      hint: "The Agent Vault tab says what is wrong",
      tab: "vault",
    },
    {
      key: "messages",
      text: "Messages settings can't be read",
      hint: "The Messages tab says what is wrong",
      tab: "messages",
    },
  ]);
  // A host without a box overview says so too; while something is still read, nothing is said to be wrong.
  assert.deepEqual(
    notices({ boxes: answer([], { available: false }) }).map((n) => n.key),
    ["boxes"],
  );
  const reading = { state: "reading" } as const;
  assert.deepEqual(notices({ boxes: reading, claude: reading, vault: reading, messages: reading }), []);
  assert.deepEqual(notices(), []);
});

test("while messages are off or the routes can't be checked, one sentence says so once above the picture, with the Messages tab", () => {
  const values = valueOf(ROUTES.messages);
  const off = {
    key: "messages",
    text: "Messages between projects are off",
    hint: "Turn them on in the Messages tab",
    tab: "messages",
  };
  assert.deepEqual(notices({ ...ROUTES, messages: read({ ...values, stage2Enabled: false }) }), [off]);
  // Without a route nothing waits for it.
  assert.deepEqual(notices({ messages: read({ ...values, pairs: [], stage2Enabled: false }) }), []);
  const unchecked = {
    key: "messages",
    text: "Messages can't be checked right now",
    hint: "The Messages tab says what is wrong",
    tab: "messages",
  };
  assert.deepEqual(notices({ ...ROUTES, notes: { state: "failed" } }), [unchecked]);
  // Where the Agent Vault settings are what keeps them from being checked, their own sentence says it, never a second
  // one that sends the reader to the Messages tab, which cannot.
  const noVault = { ...ROUTES, vault: { state: "failed" } } as const;
  assert.ok(connectionsModel(inputs(noVault)).routes!.some((r) => r.state.word === "Not checked"));
  assert.deepEqual(
    notices(noVault).map((n) => n.key),
    ["vault"],
  );
  assert.deepEqual(notices({ ...noVault, listener: { state: "failed" } }).slice(1), [unchecked]);
  assert.deepEqual(notices(ROUTES), []);
});

test("inactive-safe: while the job is not here, one sentence of its phase says so above the picture, with routes or none, messages on or off, and every route has the phase's word", () => {
  const values = valueOf(ROUTES.messages);
  for (const stage2Enabled of [true, false])
    for (const pairs of [values.pairs, []]) {
      const given = {
        ...ROUTES,
        jobStatus: JOB_ACTIVE,
        messages: read(messagesSchema.parse({ ...values, activeIn: "not-here", stage2Enabled, pairs })),
      };
      const what = `messages ${stage2Enabled ? "on" : "off"}, ${pairs.length} rules`;
      const [notice, ...more] = notices(given);
      assert.deepEqual([notice?.key, notice?.tab, more], ["messages", "messages", []], what);
      assert.match(notice!.text, /^This job is off/, what);
      for (const { key, state } of connectionsModel(inputs(given)).routes!)
        assert.deepEqual([state.word, state.tone], ["Off", "muted"], `${what}: ${key}`);
    }
});

test("N13: while the part still applies a change of the Messages settings, one sentence says so above the picture, where a route waits for it; while a read is only out, the page's head says it", () => {
  const values = valueOf(ROUTES.messages);
  const applying = {
    key: "messages",
    text: "The Messages settings are being applied",
    hint: "This takes a few seconds · Open in Messages",
    tab: "messages",
  };
  const elsewhere = { ...valueOf(ROUTES.listener), port: 1 };
  for (const listener of [{ state: "pending", text: "" } as const, elsewhere]) {
    assert.deepEqual(notices({ ...ROUTES, listener: read(listener) }), [applying]);
    assert.deepEqual(notices({ messages: read({ ...values, pairs: [] }), listener: read(listener) }), []);
  }
  for (const out of [{ listener: { state: "reading" } }, { notes: { state: "reading" } }] as const) {
    assert.ok(connectionsModel(inputs({ ...ROUTES, ...out })).routes!.some((r) => r.state.key === "checking"));
    assert.deepEqual(notices({ ...ROUTES, ...out }), []);
  }
});

/** Every thing `model` has: each can stand in the middle. */
const thingsOf = (model: ConnectionsModel): Thing[] => [
  ...model.projects.map((p) => ({ kind: "project" as const, key: p.id })),
  ...(model.entries ?? []).map((e) => ({ kind: "service" as const, key: e.entry })),
  ...model.accounts.map((a) => ({ kind: "account" as const, key: a.name })),
];
/** The rows of the card in the middle, as the page makes them. */
const cardRows = mounted<[object], ListRow[]>(PICTURE, "cardRows", { T: CONNECTION_TEXTS.page, leading });

test("L25 for the page: every sentence above the picture and every row of the card in the middle that leads to a tab names that tab; a press on the project's account puts it in the middle", () => {
  const named = new Set<TabId>();
  const names = (tab: TabId, ...words: Array<string | null | undefined>) => {
    // A jump's label is in Title Case.
    assert.ok(words.join(" ").toLowerCase().includes(tabTitle(tab).toLowerCase()), `${tab}: ${words.join(" | ")}`);
    named.add(tab);
  };
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const model = connectionsModel(given);
      for (const { tab, text, hint } of noticesOf(model)) names(tab, text, hint);
      for (const chosen of thingsOf(model)) {
        const { middle } = focusView(model, read([service("github")]), { ...FIRST, chosen });
        assert.ok(middle !== null);
        let tab: TabId | null = null;
        let picked: Thing | null = null;
        const pressed = { onJump: (to: TabId) => (tab = to), onPick: (thing: Thing) => (picked = thing) };
        const rows = cardRows({ middle, refs: new Map(), onChange: assert.fail, ...pressed });
        for (const { title, line, go } of rows) {
          [tab, picked] = [null, null];
          go?.();
          if (tab !== null) names(tab, title, line?.text, line?.look);
          const leadsTo = [title, tab, picked];
          if (!("box" in middle))
            assert.deepEqual(leadsTo, [middle.title, chosen.kind === "service" ? "vault" : "claude", null]);
          else if (title === middle.title) assert.deepEqual([leadsTo, go], [[title, null, null], undefined]);
          else if (title === CONNECTION_TEXTS.page.box) assert.deepEqual(leadsTo, [title, "boxes", null]);
          else {
            // Without an account to choose, the tab where one is added.
            const add: TabId | null = middle.accountThing === null && !middle.choosable ? "claude" : null;
            assert.deepEqual(leadsTo, [middle.accountTitle, add, middle.accountThing]);
          }
        }
        assert.equal(rows.length, "box" in middle ? 3 : 1);
      }
    }),
    params,
  );
  assert.deepEqual([...named].sort(), ["boxes", "claude", "messages", "vault"]);
});

test("the card in the middle says a project's box state and how it gets its account, and of a service or an account what it is, a service that is gone as something to look at", () => {
  const T = CONNECTION_TEXTS.page;
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const model = connectionsModel(given);
      for (const chosen of thingsOf(model)) {
        const { middle } = focusView(model, read([service("github")]), { ...FIRST, chosen });
        assert.ok(middle !== null);
        const lines = cardRows({ middle, refs: new Map() }).map((row) => row.line);
        if ("box" in middle) {
          const [name, box, account] = lines;
          assert.equal(name, undefined);
          const dot = middle.box?.dot ?? null;
          assert.deepEqual(box?.state, dot === null ? undefined : { word: middle.box!.word, dot });
          if (dot === null) assert.ok(box!.text!.startsWith(middle.box?.word ?? T.noBox));
          assert.ok(account!.text!.startsWith(middle.how));
        } else {
          const [{ look = null, text = null }] = lines as [{ look?: string; text?: string }];
          assert.deepEqual([look === null, text === null], [!middle.gone, middle.gone]);
          assert.ok((look ?? text)!.startsWith(middle.about ?? ""));
        }
      }
    }),
    params,
  );
});

/** What the picture is given where nothing changes a connection. */
const UNCHANGED = { crossOf: () => null, choose: assert.fail, landed: null };

test("each row beside the middle is one of the view's, says why it doesn't work and leads to its thing; a list too long to show opens whole", () => {
  const T = CONNECTION_TEXTS.page;
  const SHOWN = ran(initializers(parseSource(PICTURE, code(PICTURE)), "SHOWN")[0]!) as number;
  const picked: Thing[] = [];
  const draw = mounted<[object], Drawn>(PICTURE, "Picture", {
    ...{ T, SHOWN, CARD: "card", openEdge: () => ({}), accountLineColor: () => "", connectionKey },
    useSpots: () => ({ frame: null, spots: {}, mark: () => null }),
    leadOf: () => undefined,
    cardRows: () => [],
  });
  /** The lists beside the middle as the view has them, and as they are drawn: each one's title and its rows. */
  const listsOf = (model: ConnectionsModel, chosen: Thing) => {
    const { middle } = focusView(model, read([service("github")]), { ...FIRST, chosen });
    const onPick = (thing: Thing) => picked.push(thing);
    const [, ...sections] = drawnIn(
      draw({ middle, place: { curves: false }, theme: {}, changing: UNCHANGED, onPick }),
      "Section",
    );
    const drawn = sections.map(
      (section) => [section.props.title, drawnIn(section, "List")[0]!.props.rows] as [string, ListRow[]],
    );
    return { groups: [...middle!.outgoing, ...middle!.incoming], drawn };
  };
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const model = connectionsModel(given);
      for (const chosen of thingsOf(model)) {
        const { groups, drawn } = listsOf(model, chosen);
        assert.deepEqual(
          drawn.map(([title]) => title),
          groups.map((g) => T.groupTitle(g.title, g.links.length)),
        );
        for (const [n, { links, empty }] of groups.entries()) {
          const rows = drawn[n]![1];
          if (empty !== null) assert.deepEqual([rows.length, rows[0]!.title, rows[0]!.go], [1, empty, undefined]);
          for (const [at, { title, reason, about, thing }] of links.slice(0, SHOWN).entries()) {
            const row = rows[at]!;
            assert.deepEqual([row.title, row.line], [title, { look: reason, text: about }]);
            picked.length = 0;
            row.go?.();
            assert.deepEqual(picked, thing === null ? [] : [thing]);
          }
        }
      }
    }),
    params,
  );
  // One line too many is shown rather than counted; from two on, they are.
  const many = (n: number) =>
    connectionsModel(
      inputs({
        vault: read(
          vaultSchema.parse({
            ...valueOf(inputs().vault),
            assignments: { "p-shop": Array.from({ length: n }, (_, i) => `service-${i}`) },
          }),
        ),
      }),
    );
  const shop = { kind: "project", key: "p-shop" } as const;
  const rowsOf = (n: number) => listsOf(many(n), shop).drawn[0]![1];
  assert.equal(rowsOf(SHOWN + 1).length, SHOWN + 1);
  const short = rowsOf(SHOWN + 4);
  assert.deepEqual([short.length, short.at(-1)!.title], [SHOWN + 1, T.showMore(4)]);
  short.at(-1)!.go!();
  assert.equal(rowsOf(SHOWN + 4).length, SHOWN + 4);
});

test("Show … more puts the keyboard's focus on the first row it brought, since the line that was pressed is gone; drawn anew, or with another thing in the middle, nothing moves it", () => {
  const SHOWN = ran(initializers(parseSource(PICTURE, code(PICTURE)), "SHOWN")[0]!) as number;
  const focused: string[] = [];
  let effects: Array<() => void> = [];
  const reads: unknown[][] = [];
  let asked = 0;
  const draw = mounted<[object], Drawn>(PICTURE, "Picture", {
    ...{ T: CONNECTION_TEXTS.page, SHOWN, CARD: "card", openEdge: () => ({}), accountLineColor: () => "" },
    connectionKey,
    useSpots: () => ({ frame: null, spots: {}, mark: () => null }),
    leadOf: () => undefined,
    cardRows: () => [],
    // Its effects, run once every row has its place, as React does.
    useEffect: (effect: () => void, now: unknown[]) => {
      const before = reads[asked];
      if (before === undefined || now.some((read, at) => !Object.is(read, before[at]))) effects.push(effect);
      reads[asked++] = now;
    },
  });
  const vault = vaultSchema.parse({
    ...valueOf(inputs().vault),
    assignments: { "p-shop": Array.from({ length: SHOWN + 4 }, (_, at) => `service-${at}`) },
  });
  const model = connectionsModel(inputs({ vault: read(vault) }));
  /** The rows of what a project can use, drawn with it in the middle. */
  const drawn = (key: string): ListRow[] => {
    const { middle } = focusView(model, UNLISTED, { ...FIRST, chosen: { kind: "project", key } });
    asked = 0;
    const given = { middle, place: { curves: false }, theme: {}, changing: UNCHANGED, onPick: assert.fail };
    const lists = drawnIn(draw(given), "List");
    const all = lists.map((list) => list.props.rows as ListRow[]);
    for (const row of all.flat())
      if (row.press) (row.press as { current: unknown }).current = { focus: () => focused.push(row.title) };
    const now = effects;
    effects = [];
    for (const effect of now) effect();
    return all[1]!;
  };
  drawn("p-shop").at(-1)!.go!();
  assert.deepEqual(focused, []);
  const whole = drawn("p-shop");
  assert.deepEqual(focused, [whole[SHOWN]!.title]);
  drawn("p-shop");
  drawn("p-billing");
  drawn("p-shop");
  assert.equal(focused.length, 1);
});

test("after a change the focus goes to the row of its connection, else to the row that took the place of the cut one, else to the card", () => {
  const focused: string[] = [];
  let effects: Array<() => void> = [];
  const [cut, reads]: [Connection[], unknown[][]] = [[], []];
  let asked = 0;
  const draw = mounted<[object], Drawn>(PICTURE, "Picture", {
    ...{ T: CONNECTION_TEXTS.page, SHOWN: 5, CARD: "card", openEdge: () => ({}), accountLineColor: () => "" },
    connectionKey,
    useSpots: () => ({ frame: null, spots: {}, mark: () => null }),
    leadOf: () => undefined,
    cardRows: () => [],
    useEffect: (effect: () => void, now: unknown[]) => {
      const before = reads[asked];
      if (before === undefined || now.some((read, at) => !Object.is(read, before[at]))) effects.push(effect);
      reads[asked++] = now;
    },
  });
  const uses = (services: string[]) =>
    connectionsModel(
      inputs({ vault: read(vaultSchema.parse({ ...valueOf(inputs().vault), assignments: { "p-shop": services } })) }),
    );
  /** The rows of what the project can use, each focus going to its own title; a cross only keeps what it was pressed for. */
  const drawn = (services: string[], landed: object | null): ListRow[] => {
    const { middle } = focusView(uses(services), UNLISTED, {
      ...FIRST,
      chosen: { kind: "project", key: "p-shop" },
    });
    asked = 0;
    const crossOf = (c: Connection) => ({ label: "Cut", busy: false, onPress: () => void cut.push(c) });
    const changing = { crossOf, choose: assert.fail, opener: { current: null }, landed };
    const all = draw({
      ...{ middle, place: { curves: false }, theme: {}, changing, onPick: () => undefined },
      card: () => undefined,
    });
    const card = drawnIn(all, "View").find((view) => view.props.role === "group");
    (card!.props.ref as (view: object) => void)({ focus: () => focused.push("card") });
    const lists = drawnIn(all, "List").map((list) => list.props.rows as ListRow[]);
    const held = lists.flat().flatMap((row) => {
      const ref = row.press ?? row.cross?.held;
      return ref ? [{ ref: ref as unknown as { current: unknown }, title: row.title }] : [];
    });
    for (const { ref, title } of held) ref.current = { focus: () => focused.push(title) };
    const now = effects;
    effects = [];
    for (const effect of now) effect();
    return lists[1]!;
  };
  const landedOn = (n: number) => ({ connection: cut.at(-1)!, n });
  const rows = drawn(["alpha", "beta", "gamma"], null);
  assert.deepEqual([rows.map((row) => row.title), focused], [["alpha", "beta", "gamma"], []]);
  rows[1]!.cross!.onPress();
  // The one that took its place; back by Undo, its own row; the last one cut, the one before it.
  drawn(["alpha", "gamma"], landedOn(1));
  assert.deepEqual(focused.splice(0), ["gamma"]);
  const back = drawn(["alpha", "beta", "gamma"], landedOn(2));
  assert.deepEqual(focused.splice(0), ["beta"]);
  back[2]!.cross!.onPress();
  drawn(["alpha", "beta"], landedOn(3));
  assert.deepEqual(focused.splice(0), ["beta"]);
});

test("the Change… that opens the choice of projects is what the focus goes back to, never one that opens a sheet", () => {
  const opener = { current: null };
  const draw = mounted<[object], Drawn>(PICTURE, "Picture", {
    ...{ T: CONNECTION_TEXTS.page, SHOWN: 5, CARD: "card", openEdge: () => ({}), accountLineColor: () => "" },
    connectionKey,
    useSpots: () => ({ frame: null, spots: {}, mark: () => null }),
    leadOf: () => undefined,
    cardRows: () => [],
  });
  const heldBy = (chosen: Thing) => {
    const { middle } = focusView(connectionsModel(inputs(ROUTES)), UNLISTED, { ...FIRST, chosen });
    const changing = { crossOf: () => null, choose: () => undefined, opener, landed: null };
    const all = draw({
      ...{ middle, place: { curves: false }, theme: {}, changing, onPick: () => undefined },
      card: () => undefined,
    });
    return drawnIn(all, "Section").flatMap(({ props }) => {
      const action = props.action as HeadAction | null | undefined;
      return action ? [action.held === undefined ? null : (action.held as unknown)] : [];
    });
  };
  assert.deepEqual(heldBy({ kind: "service", key: "stripe" }), [opener]);
  assert.equal(heldBy({ kind: "project", key: "p-shop" }).filter((held) => held === opener).length, 1);
  assert.ok(heldBy({ kind: "project", key: "p-shop" }).includes(null));
});

test("N11: what a row beside the middle is measured by fills the row itself, so its curve ends at the row's middle", () => {
  const draw = mounted<[object], Drawn>(PICTURE, "Picture", {
    ...{ T: CONNECTION_TEXTS.page, SHOWN: 5, CARD: "card", openEdge: () => ({}), accountLineColor: () => "" },
    connectionKey,
    rowKey: (group: { key: string }, link: { key: string }) => `${group.key} ${link.key}`,
    useSpots: () => ({ frame: null, spots: {}, mark: (key: string) => key }),
    leadOf: () => undefined,
    cardRows: () => [],
    curves: () => [],
  });
  const row = mounted<[object], Drawn>("client/list.tsx", "Row", {
    ...{ ROW, SPACE, ROW_PADDING: 16, OVER_ROW: "none", LIST_TEXTS: {}, Platform: { OS: "web" } },
    opens: () => true,
    typeScale: () => ({ px: (size: number) => size }),
    textOf: () => ({}),
    useControlSizing: () => "pointer",
  });
  const theme = { colors: {}, fontSize: {} };
  const { middle } = focusView(connectionsModel(inputs()), read([service("github")]), {
    ...FIRST,
    chosen: { kind: "project", key: "p-shop" },
  });
  const place = { curves: true, columns: 3, right: 316 };
  const drawn = draw({ middle, place, theme, changing: UNCHANGED, onPick: () => undefined });
  const [, ...lists] = drawnIn(drawn, "List");
  const rows = lists.flatMap((list) => list.props.rows as ListRow[]).filter((r) => r.go !== undefined);
  assert.ok(rows.length > 0);
  for (const given of rows) {
    const line = row({ row: given, main: false, widths: [], chevrons: true, theme });
    const holds = (at: Drawn, tag: string) => at.children.some((child) => child.tag === tag);
    // The view its press area fills is the row's box; a view of its own around the mark would be measured instead.
    const [box] = drawnIn(line, "View").filter((view) => holds(view, "Pressable"));
    assert.ok(box !== undefined && holds(box, "Spot"), `${given.title}: its mark does not lie in the row's own box`);
  }
});

test("a press on a sentence above the picture opens the tab it names, one on what needs a look puts its project in the middle, and what is typed is what the lists are searched for", () => {
  const page = functionIn(PAGE, "Connections");
  const goes = (name: string) =>
    initializers(page, name)
      .flatMap(nodesIn)
      .filter(ts.isObjectLiteralExpression)
      .map(objectOf)
      .flatMap((row) => row.get("go") ?? []);
  assert.deepEqual(initializers(page, "jump").map(printed), ["(tab: TabId) => nav.openTab(tab)"]);
  assert.deepEqual(goes("notices"), ["() => jump(tab)"]);
  assert.deepEqual(goes("head"), ['() => pick({ kind: "project", key: project }, true)']);
  assert.deepEqual(
    jsxIn(page, "SearchField").map((e) => [e.attributes.get("value"), e.attributes.get("onChangeText")]),
    [["state.search", "(text) => setState((s) => ({ ...s, search: text }))"]],
  );
});

// ---- How it is divided -----------------------------------------------------------------------------

/** N8: `division` is asked once, with the page's measured width and Paseo's Interface size, and gives every column's width. */
function dividedCheck(page: string, picture: string): void {
  const calls = nodesIn(parseSource(PAGE, page)).filter(
    (n) => ts.isCallExpression(n) && printed(n.expression) === "division",
  );
  assert.equal(calls.length, 1);
  const connections = functionIn(PAGE, "Connections", page);
  assert.deepEqual(initializers(connections, "place").map(printed), [
    "width === null ? null : division(width, grow(theme).factor)",
  ]);
  assert.deepEqual(
    returnedJsx(connections).map((root) => root.attributes.get("onLayout")),
    ["(event) => measured(event.nativeEvent.layout.width)"],
  );
  const widths = (fn: ts.Node) =>
    nodesIn(fn).flatMap((n) =>
      ts.isPropertyAssignment(n) && /^(width|minWidth|maxWidth|flexBasis)$/.test(propertyName(n.name) ?? "")
        ? [printed(n)]
        : [],
    );
  assert.deepEqual(widths(connections), ["width: place.list!"]);
  assert.deepEqual(widths(functionIn(PICTURE, "Picture", picture)), [
    "width: place.incoming",
    "width: place.middle!",
    "maxWidth: place.right!",
  ]);
}

test("N8: the page is divided by one call, from its measured width and Paseo's Interface size, and every column's width is what that says", () => {
  const [page, picture] = [code(PAGE), code(PICTURE)];
  dividedCheck(page, picture);
  for (const [line, instead] of [
    [
      "const place = width === null ? null : division(width, grow(theme).factor);",
      "const place = width === null ? null : division(width);",
    ],
    ["width: place.list!,", "width: 280,"],
  ])
    assert.throws(() => dividedCheck(commentedOut(page, line!, instead!), picture), assert.AssertionError, line);
  const fixed = picture.replace("width: place.middle!", "width: 316");
  assert.notEqual(fixed, picture);
  assert.throws(() => dividedCheck(page, fixed), assert.AssertionError);
});

test("N4: the page stands as it was when Paseo shows it again: hidden behind another screen it has no width, which divides nothing", () => {
  const widths: number[] = [];
  const [source] = initializers(functionIn(PAGE, "Connections"), "measured");
  const measured = ran(source!, { setWidth: (width: number) => widths.push(width) }) as (width: number) => void;
  for (const width of [1280, 0, 820]) measured(width);
  assert.deepEqual(widths, [1280, 820]);
});

test("N4: the list scrolls to its chosen line; one that was away stands where it stood, with its line in focus, and one drawn anew, since the page is divided another way, begins at its top and scrolls to it again", () => {
  type Kept = ReturnType<typeof useKeptInSight>;
  const keep = mounted<[string, boolean], Kept>(SPOTS, "useKeptInSight", { kept, nothing: () => undefined });
  const [line, height] = [{ y: 900, height: 44 }, 400];
  const done: Array<number | "focus"> = [];
  const lay = ({ list }: Kept, high: number) =>
    list.onLayout!({ nativeEvent: { layout: { height: high } } } as Parameters<NonNullable<typeof list.onLayout>>[0]);
  const drawn = () => {
    const { list, content, line: chosen } = keep("project p9", true);
    const scrollTo = ({ y }: { y: number }) => {
      done.push(y);
      list.onScroll!({ nativeEvent: { contentOffset: { y } } } as Parameters<NonNullable<typeof list.onScroll>>[0]);
    };
    Object.assign(list.ref, { current: { scrollTo } });
    Object.assign(content, { current: {} });
    const measureLayout = (_in: unknown, is: (x: number, y: number, width: number, height: number) => void) =>
      is(0, line.y, 300, line.height);
    Object.assign(chosen, { current: { measureLayout, focus: () => done.push("focus") } });
    lay(keep("project p9", true), height);
    keep("project p9", true);
  };
  const to = kept(line, { y: 0, height })!;
  drawn();
  assert.deepEqual(done.splice(0), [to]);
  drawn();
  assert.deepEqual(done.splice(0), [to]);
  // Away it is hidden and has no height.
  lay(keep("project p9", false), 0);
  keep("project p9", true);
  lay(keep("project p9", true), height);
  assert.deepEqual(done, [to, "focus"]);
});

test("N4: the list scrolls to its chosen line also when a search ends, but not with every letter of one", () => {
  const [source] = initializers(functionIn(PAGE, "Connections"), "kept");
  const keyOf = (found: string | null) =>
    ran(source!, {
      useKeptInSight: (key: string) => key,
      state: { kind: "project" },
      chosen: "project p9",
      view: { found },
      alone: false,
    });
  assert.notEqual(keyOf(null), keyOf("1 found"));
  assert.equal(keyOf("1 found"), keyOf("3 found"));
});

// ---- The list's lines, the sheet's pill, the ways to the page --------------------------------------

test("a line of the list is a button that says its name with its signs, and that it is the one in the middle", () => {
  const line = functionIn(PICKS, "Line");
  const [press, ...others] = returnedJsx(line);
  assert.deepEqual([press!.tag, others], ["Pressable", []]);
  assert.deepEqual(
    ["accessibilityRole", "accessibilityLabel", "accessibilityState", "aria-current"].map((name) =>
      press!.attributes.get(name),
    ),
    ['"button"', "said", "{ selected: chosen }", "chosen ? true : undefined"],
  );
  const [said] = jsxIn(functionIn(PICKS, "PickLine"), "Line").map((e) => e.attributes.get("said"));
  assert.equal(said, "T.said(pick.title, pick.box?.said ?? null, pick.linked, pick.needsLook)");
});

test("N8: every line of the list is as high as what points at it needs, a finger or a mouse, however wide the page is", () => {
  const theme = { colors: {} };
  const around = { SPACE, CORNERS, grow: () => ({ px: (n: number) => n }) };
  for (const height of Object.values(TARGET)) {
    const line = mounted<[object], Drawn>(PICKS, "Line", { ...around, usePressHeight: () => height });
    const { style } = line({ title: "web-shop", theme }).props as { style: (state: object) => { minHeight: number } };
    assert.equal(style({ pressed: false }).minHeight, height);
  }
});

test("N4: the page opens as it was left on its host, and every change of what is chosen is left behind for the next time", () => {
  const page = functionIn(PAGE, "Connections");
  assert.deepEqual(initializers(page, "before").map(printed), ["asLeft(host.id)"]);
  const held = nodesIn(page)
    .filter(ts.isVariableDeclaration)
    .filter((d) => /^\[(state, setState|away, setAway)\]$/.test(printed(d.name)))
    .map((d) => [printed(d.name), printed(d.initializer!)]);
  assert.deepEqual(held, [
    ["[state, setState]", "useState<FocusState>(before.state)"],
    ["[away, setAway]", "useState(before.away)"],
  ]);
  const effects = nodesIn(page)
    .filter(ts.isCallExpression)
    .filter((c) => printed(c.expression) === "useEffect");
  const leaving = effects.filter((c) => printed(c).includes("leave("));
  assert.deepEqual(
    leaving.map((c) => c.arguments.map(printed)),
    [["() => leave(host.id, { state, away })", "[host.id, state, away]"]],
  );
});

test("N5: the number after a title is that of the lines under it, for a group of the list and a list of the picture alike; without any there is none", () => {
  const { groupTitle } = CONNECTION_TEXTS.page;
  assert.deepEqual([groupTitle("Work", 13), groupTitle("Can use", 0)], ["Work\u00a0·\u00a013", "Can use"]);
  const heads = jsxIn(functionIn(PICKS, "Picks"), "Words").filter(
    (e) => e.attributes.get("accessibilityRole") === '"header"',
  );
  assert.deepEqual(
    heads.map((e) => e.children),
    [["{T.groupTitle(section.title, section.picks.length)}"]],
  );
  assert.deepEqual(
    jsxIn(functionIn(PICTURE, "Picture"), "Section").map((e) => e.attributes.get("title")),
    ["T.groupTitle(group.title, group.links.length)", "T.middle[middle.thing.kind]"],
  );
});

test("the question before a route is removed stays until it is answered, also where nothing goes with the route any more: Paseo's lists read meanwhile say that it has the usual agent", () => {
  const { sheet } = CONNECTION_TEXTS;
  const route = { id: "p-notes", title: "research-notes", on: true, pill: null, hint: null, disabled: false };
  const own = [{ label: sheet.agent, value: "Claude · Opus · Plan" }];
  const about = (lost: typeof own, on = true) =>
    askedAbout({ ticks: [{ ...route, on, lost }], within: { on, lost } } as never, "p-shop", "p-notes");
  assert.deepEqual([about(own)?.text, about(own)?.lost], [sheet.askText, own]);
  // It says no more that settings are lost, and names none.
  assert.deepEqual([about([])?.title, about([])?.lost], [sheet.askTitle("research-notes"), []]);
  assert.equal(about([])?.text, "Agents here can't message it any more.");
  assert.equal(about([], false), null);
});

test("a route's pill in the sheet stands before its switch, so no word of it moves the switch: the list draws it, the sheet none itself", () => {
  const sheet = parseSource(MESSAGES, code(MESSAGES));
  assert.deepEqual([...jsxIn(sheet, "WordSlot"), ...jsxIn(sheet, "StatusPill")], []);
  const row = initializers(functionIn(MESSAGES, "MayMessage"), "rowOf").map(printed)[0]!;
  // Beside a reason under the name it says nothing more, and on a phone it would squeeze the reason into a narrow column.
  assert.match(row, /pill: why === null \|\| !tick\.on \? tick\.pill : null,/);
  const drawn = printed(functionIn("client/list.tsx", "Row"));
  const [pill, toggle] = ["<StatusPill", "<Toggle"].map((tag) => drawn.indexOf(tag));
  assert.ok(pill! > 0 && pill! < toggle!, `${pill} ${toggle}`);
});

test("every way to Connections opens the page: whatever opened its tab before goes through openTab, which opens the page for it and the settings tab for any other", () => {
  const opened: string[] = [];
  const chosen = chosenTab();
  const nav = navOf(
    {
      openSettings: (id) => opened.push(`${id} ${chosen.get()}`),
      openScreen: ({ screenId }) => opened.push(`screen ${screenId}`),
    },
    chosen,
  );
  for (const { id } of SETTINGS_TABS) nav.openTab(id);
  assert.deepEqual(
    opened,
    SETTINGS_TABS.map(({ id }) => (id === "connections" ? `screen ${CONNECTIONS_SCREEN}` : `settings ${id}`)),
  );
  // The app's own way to a settings tab is used by no screen: each takes `openTab` from `useNav`.
  const entry = "index.client.tsx";
  for (const [file, source] of importGraph(entry)) {
    const asked = nodesIn(parseSource(file, source))
      .filter((n): n is ts.CallExpression => ts.isCallExpression(n))
      .filter(({ expression: to }) => ts.isPropertyAccessExpression(to) && to.name.text === "openSettings")
      .map((call) => call.arguments.map(printed).join());
    assert.deepEqual(asked, { "client/nav.tsx": ["SETTINGS_PAGE"] }[file] ?? [], file);
  }
  // And it is registered under that ID, with the title every line to it says: as a screen, never as a settings tab.
  const source = parseSource(entry, code(entry));
  const added = nodesIn(source).flatMap((n) =>
    ts.isCallExpression(n) && printed(n.expression) === "client.addScreen" ? [objectOf(n.arguments[0])] : [],
  );
  assert.ok(added.some((s) => s.get("id") === "CONNECTIONS_SCREEN" && s.get("title") === 'tabTitle("connections")'));
  assert.equal(tabTitle("connections"), "Connections");
  assert.ok(!settingsTabs.some((id) => id === ("connections" as TabId)));
});

// ---- The frame the curves are drawn in ---------------------------------------------------------------

/** The frame's page run in a document of its own that keeps only what was drawn in its one SVG. */
function frame() {
  type Drawn = { tag: string; set: Record<string, unknown> };
  let drawn: Drawn[] = [];
  let hear: (event: { data: unknown }) => void = () => assert.fail("the page listens to nothing");
  let next: ((now: number) => void) | null = null;
  let now = 1_000;
  const svg = { append: (e: Drawn) => drawn.push(e), replaceChildren: () => (drawn = []) };
  const [, script] = /<script>([^]*)<\/script>$/.exec(FRAME_PAGE)!;
  runInNewContext(script!, {
    document: {
      getElementById: () => svg,
      createElementNS: (_space: string, tag: string) => {
        const set: Record<string, unknown> = {};
        return { tag, set, setAttribute: (name: string, value: unknown) => (set[name] = value) };
      },
    },
    addEventListener: (what: string, f: typeof hear) => {
      if (what === "message") hear = f;
    },
    requestAnimationFrame: (f: typeof next) => {
      assert.equal(next, null, "it asks for one drawing at a time");
      next = f;
    },
  });
  /** Lets `ms` pass, 20 ms from one drawing to the next, and says how many it asked for. */
  const pass = (ms: number) => {
    let drawings = 0;
    for (const end = now + ms; now < end; now += 20) {
      const draw = next;
      next = null;
      if (draw !== null) drawings++;
      draw?.(now);
    }
    return drawings;
  };
  return { send: (data: unknown) => hear({ data }), drawn: () => drawn, pass };
}

test("the frame draws each picture it is sent whole: a line per curve in its colour, with the arrow of a message or the dot of a use, and nothing of the one before", () => {
  const use: Curve = { line: [0, 1, 2, 1, 4, 5, 6, 5, 8, 5], color: "#101", arrow: null, dot: [8, 5], stream: null };
  const message: Curve = {
    line: [0, 9, 2, 9, 4, 7, 6, 7, 6, 7],
    color: "#202",
    arrow: [8, 7, 6, 4, 6, 10],
    dot: null,
    stream: null,
  };
  const { send, drawn } = frame();
  send({ curves: [use, message] });
  const line = (d: string, stroke: string) => ({ d, fill: "none", stroke, "stroke-width": 2.25 });
  assert.deepEqual(
    drawn().map(({ tag, set }) => [tag, { ...set }]),
    [
      ["path", line("M0,1C2,1,4,5,6,5L8,5", "#101")],
      ["circle", { cx: 8, cy: 5, r: 4, fill: "#101" }],
      ["path", line("M0,9C2,9,4,7,6,7L6,7", "#202")],
      ["path", { d: "M8,7L6,4,6,10z", fill: "#202" }],
    ],
  );
  send({ curves: [use] });
  assert.equal(drawn().length, 2);
  // Anything else it hears changes nothing; without a curve it is empty.
  for (const other of [undefined, null, "x", {}, { curves: 1 }]) send(other);
  assert.equal(drawn().length, 2);
  send({ curves: [] });
  assert.deepEqual(drawn(), []);
});

test("B45: a curve with a stream is a faint line as wide as that with dots that move at its speed; the next picture goes on where they are, and without speed or under Reduce Motion nothing moves", () => {
  const line = [0, 1, 2, 1, 4, 5, 6, 5, 8, 5];
  const flow = (width: number, speed: number): Curve => ({
    line,
    color: "#101",
    arrow: null,
    dot: null,
    stream: [width, speed],
  });
  const { send, drawn, pass } = frame();
  /** How far the dots of each line have moved along it. */
  const at = () =>
    drawn()
      .filter(({ set }) => "stroke-dasharray" in set)
      .map(({ set }) => -Number(set["stroke-dashoffset"]));
  send({ curves: [flow(9, 0), flow(2, 0)] });
  assert.deepEqual(
    drawn().map(({ set }) => [set["stroke-width"], set["stroke-opacity"], set.stroke]),
    [
      [9, 0.28, "#101"],
      [5, undefined, "#101"],
      [2, 0.28, "#101"],
      [3, undefined, "#101"],
    ],
  );
  assert.equal(pass(1_000), 0, "what stands asks for no drawing");
  // It gets to its speed little by little and then keeps it: 20 px a second, here over less than the way from dot to dot.
  send({ curves: [flow(9, 20), flow(2, -20)] });
  pass(200);
  const [slow] = at();
  assert.ok(slow! > 0 && slow! < 4, `${slow}`);
  pass(6_000);
  const way = (from: number, to: number) => (((to - from) % 26) + 26) % 26;
  const before = at();
  pass(1_000);
  const after = at();
  assert.ok(
    Math.abs(way(before[0]!, after[0]!) - 20) < 0.5 && Math.abs(way(after[1]!, before[1]!) - 20) < 0.5,
    `${before} ${after}`,
  );
  // Another picture, such as with another width: the dots stand where they stood, and a line that is gone is forgotten.
  send({ curves: [flow(12, 20)] });
  assert.deepEqual(at(), [after[0]]);
  assert.ok(pass(100) > 0);
  // Told to hold still they stand at once, and stay.
  send({ curves: [flow(12, 20)], still: true });
  const held = at();
  assert.ok(pass(1_000) <= 1);
  assert.deepEqual(at(), held);
  // Without a curve there is nothing to draw.
  send({ curves: [flow(12, 20)] });
  send({ curves: [] });
  assert.ok(pass(1_000) <= 1);
  assert.deepEqual(drawn(), []);
});

test("N12: no name of a project or a service gets into the frame: its page is a fixed text, and all it is sent are the curves, which hold numbers and theme colours", () => {
  const source = parseSource(FRAME, code(FRAME));
  assert.equal(initializers(source, "FRAME_PAGE").length, 1);
  const component = functionIn(FRAME, "CurvesFrame");
  assert.equal(printed(component.parameters[0]!), "{ curves }: { curves: readonly Curve[]; }");
  const [drawn, ...others] = jsxIn(component, "Frame");
  assert.deepEqual([drawn!.attributes.get("html"), others], ["FRAME_PAGE", []]);
  const sent = nodesIn(source).filter((n) => ts.isPropertyAccessExpression(n) && n.name.text === "postMessage");
  assert.deepEqual(
    sent.map((n) => printed(n.parent)),
    ["frame.current?.postMessage({ curves, still })"],
  );
  // A curve's fields are numbers, but its colour, and every colour of the picture is one of the theme's.
  const place = parseSource("client/connections-place.ts", code("client/connections-place.ts"));
  const curve = place.statements.find((s) => ts.isInterfaceDeclaration(s) && s.name.text === "Curve");
  assert.deepEqual(
    (curve as ts.InterfaceDeclaration).members.map((m) => [
      propertyName(m.name as ts.PropertyName),
      printed((m as ts.PropertySignature).type!),
    ]),
    [
      ["line", "readonly number[]"],
      ["color", "string"],
      ["arrow", "readonly number[] | null"],
      ["dot", "readonly number[] | null"],
      ["stream", "readonly [ width: number, speed: number ] | null"],
    ],
  );
  assert.deepEqual(initializers(component, "still").map(printed), ["useReduceMotion()"]);
  const picture = parseSource(PICTURE, code(PICTURE));
  const [colorOf] = initializers(picture, "colorOf");
  const colors = nodesIn(colorOf!).flatMap((n) => (ts.isCallExpression(n) ? [printed(n.expression)] : []));
  assert.deepEqual([...new Set(colors)].sort(), ["accountLineColor", "quietTextColor", "routeLineColor"]);
  const given = jsxIn(picture, "CurvesFrame").map((e) => [...e.attributes]);
  assert.deepEqual(given, [[["curves", "drawn()"]]]);
  // The Resources screen's lines too: what a box is called says only which place its line leads to.
  const resources = parseSource(RESOURCES, code(RESOURCES));
  assert.deepEqual(
    initializers(resources, "lineColor").map((f) =>
      nodesIn(f).flatMap((n) => (ts.isCallExpression(n) ? [printed(n.expression)] : [])),
    ),
    [["routeLineColor", "meterColor"]],
  );
  assert.deepEqual(
    jsxIn(resources, "CurvesFrame").map((e) => [...e.attributes]),
    [[["curves", "drawn"]]],
  );
  assert.deepEqual(
    nodesIn(initializers(resources, "ends")[0]!)
      .filter((n) => ts.isReturnStatement(n))
      .map(printed),
    ["return [];", "return [ { side, at, color: lineColor(full, theme.colors), arrow: false, stream}];"],
  );
});

test("N12: the frame is a picture and nothing else: behind the cards, never pressed, never read out or reached by the keyboard, with no address it may reach", () => {
  const component = functionIn(FRAME, "CurvesFrame");
  const [around] = jsxIn(component);
  assert.equal(around!.tag, "View");
  assert.deepEqual(
    ["aria-hidden", "accessibilityElementsHidden", "importantForAccessibility"].map((n) => around!.attributes.get(n)),
    ["true", "true", '"no-hide-descendants"'],
  );
  const style = objectOf(around!.values.get("style"));
  assert.deepEqual([style.get("position"), style.get("pointerEvents")], ['"absolute"', '"none"']);
  // A browser stops at a frame with the Tab key unless what holds it is inert; a phone's view has no such attribute.
  assert.equal(around!.attributes.get("ref"), "inert");
  const [source] = initializers(parseSource(FRAME, code(FRAME)), "inert");
  const inert = ran(source!) as (view: unknown) => void;
  const set: string[][] = [];
  inert({ setAttribute: (...given: string[]) => set.push(given) });
  assert.deepEqual(set, [["inert", ""]]);
  for (const view of [{}, null]) assert.doesNotThrow(() => inert(view));
  const [drawn] = jsxIn(component, "Frame");
  // `csp` lists what the frame may reach; without it that is nothing.
  assert.ok(!drawn!.attributes.has("csp") && ![...drawn!.attributes.keys()].some((name) => name.startsWith("...")));
  assert.match(FRAME_PAGE, /<svg id="s" aria-hidden="true" focusable="false">/);
  assert.doesNotMatch(FRAME_PAGE, /https?:(?!\/\/www\.w3\.org\/2000\/svg")|\bsrc=|\bhref=|url\(|\bimport\b|\bfetch\b/);
  // It is drawn before the cards, so they lie over it.
  const picture = functionIn(PICTURE, "Picture");
  const row = jsxIn(picture, "View").find((e) => e.attributes.get("ref") === "frame");
  assert.equal(row!.children[0], "<CurvesFrame>");
  const boxes = jsxIn(functionIn(RESOURCES, "ResourcesPicture"), "View").find(
    (e) => e.attributes.get("ref") === "frame",
  );
  assert.equal(boxes!.children[0], "<CurvesFrame>");
});
