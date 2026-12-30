import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_TABS, settingsTabs, tabTitle } from "../client/nav";
import { claudeTile } from "../client/claude-view";
import { connectionState, type ConnectionState } from "../client/connection-state";
import type { Known } from "../client/known";
import {
  boxesPart,
  hostVerdict,
  OVERVIEW_TEXTS,
  overviewRows,
  vaultPart,
  type OverviewPart,
  type OverviewRow,
  type OverviewTab,
} from "../client/overview-view";
import { setupView } from "../client/setup-view";
import type { CatalogResult, SetupResult } from "../shared/rpc";
import type { SetupLine, SetupReason } from "../shared/setup-checklist";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings";
import { answer, box } from "./connections.fixtures";
import { functionIn, initializers, jsxIn, nodesIn, objectOf, printed } from "./source-code";
import ts from "typescript";

/** What the one call of `name` under `node` is given. */
function called(node: ts.Node, name: string): ts.Expression[] {
  const calls = nodesIn(node).filter(
    (n): n is ts.CallExpression => ts.isCallExpression(n) && n.expression.getText() === name,
  );
  assert.equal(calls.length, 1, name);
  return [...calls[0]!.arguments];
}

const part = (line: string): OverviewPart => ({ line, tone: "muted", pill: "Off" });
const PARTS: Record<OverviewTab, OverviewPart> = {
  vault: part("vault"),
  claude: part("claude"),
  boxes: part("boxes"),
  queue: part("queue"),
  runs: part("runs"),
  messages: part("messages"),
};

test("F23: the overview has one row per tab, in the tabs' order, each named by tabTitle and drawn with its tab's icon", () => {
  const rows = overviewRows(PARTS);
  const tabs = SETTINGS_TABS.filter((tab) => settingsTabs.slice(1).some((id) => id === tab.id));
  assert.deepEqual(
    rows.map((row) => [row.tab, row.title, row.icon]),
    tabs.map((tab) => [tab.id, tabTitle(tab.id), tab.icon]),
  );
  assert.equal(rows.find((row) => row.tab === "vault")!.line, "vault");
});

test("B303: Boxes stands right after the Overview and first among its rows, and the welcome says first what a box is and that the rest is optional", () => {
  assert.deepEqual(settingsTabs.slice(0, 2), ["settings", "boxes"]);
  assert.equal(overviewRows(PARTS)[0]?.tab, "boxes");
  const [first, second] = OVERVIEW_TEXTS.welcomeLines;
  assert.match(first, /in a box: a container of its own/);
  assert.match(second, /^Boxes are all you need\. Everything else is optional/);
});

const setupLine = (patch: Partial<SetupLine>): SetupLine => ({
  check: "wrap",
  light: "green",
  reason: "wrapReady",
  closes: false,
  ...patch,
});
const READY = [setupLine({}), setupLine({ check: "podman", reason: "podmanReady" })];
const CLOSED = [setupLine({}), setupLine({ check: "podman", light: "red", reason: "podmanMissing", closes: true })];
const checks = (lines: SetupLine[]): Known<SetupResult> => ({ state: "read", value: { lines } });
const BOXES = answer([box("web-shop")]);
const NOT_SET_UP: Settings = { ...DEFAULT_SETTINGS, proxyUrl: "" };
const CONNECTED: Settings = {
  ...DEFAULT_SETTINGS,
  projectId: "vault-project",
  clientIdFile: "/run/secrets/client-id",
  clientSecretFile: "/run/secrets/secret",
  proxyUrl: "https://192.0.2.10:17323",
};
const catalog = (patch: Partial<CatalogResult> = {}): CatalogResult => ({
  services: [],
  fetchedAt: "2026-12-21T09:59:00.000Z",
  error: null,
  failure: null,
  waiting: false,
  configProblems: [],
  hostId: "host-a",
  ...patch,
});

/** The step the overview names, and the tab its button opens; null for none. `vault`: null while its settings can't be read; `vaultNewer`: the service list was read after the setup. */
function next(vault: ConnectionState | null, setup: Known<SetupResult>, { list = BOXES, vaultNewer = false } = {}) {
  const from = { vault, vaultNewer, setup: setupView(setup, list), setupRead: setup.state !== "reading" };
  const rows = overviewRows(PARTS, from).filter((row) => row.next !== null);
  assert.ok(rows.length <= 1, "one step at most");
  return rows[0] === undefined ? null : { title: rows[0].next!.title, tab: rows[0].tab };
}

test("F23: with nothing set up the overview names first what keeps agents from starting, then Agent Vault as optional, and no Agent Vault once it is not needed", () => {
  const vault = connectionState(
    catalog({ fetchedAt: null, configProblems: ["Set the proxy URL"] }),
    null,
    null,
    NOT_SET_UP,
  );
  assert.deepEqual(next(vault, checks(CLOSED)), { title: "Next: install Podman", tab: "boxes" });
  assert.deepEqual(next(vault, checks(READY)), { title: "Next: connect Agent Vault", tab: "vault" });
  const rows = overviewRows(PARTS, {
    vault,
    vaultNewer: false,
    setup: setupView(checks(READY), BOXES),
    setupRead: true,
  });
  assert.equal(rows.find((row) => row.next !== null)?.next?.why, "Optional: agents get no services until then");
  // Until the setup was asked nothing says that no other step comes first.
  assert.equal(next(vault, { state: "reading" }), null);
  // Put away for this computer: no step, and its row says so without a warning. The tab still asks to connect.
  const away = connectionState(catalog({ fetchedAt: null }), null, null, { ...NOT_SET_UP, notNeeded: true });
  assert.equal(next(away, checks(READY)), null);
  assert.deepEqual(vaultPart(away, "read"), { line: OVERVIEW_TEXTS.vaultNotNeeded, tone: "muted", pill: "Off" });
  assert.equal(away.steps, true);
  // Something entered since: it is wanted after all.
  const begun = connectionState(catalog(), null, null, { ...CONNECTED, proxyUrl: "", notNeeded: true });
  assert.equal(next(begun, checks(READY))?.title, "Next: connect Agent Vault");
  assert.equal(vaultPart(begun, "read").pill, "Not set up");
});

test("F23: where a start is refused without a session, the next step to connect Agent Vault says that agents can't start", () => {
  const vault = connectionState(catalog(), null, null, { ...CONNECTED, proxyUrl: "" });
  const setup = setupView(
    checks([...READY, setupLine({ check: "proxy", light: "red", reason: "proxyNotSetUp", closes: true })]),
    BOXES,
  );
  const row = overviewRows(PARTS, { vault, vaultNewer: false, setup, setupRead: true }).find((r) => r.next !== null);
  assert.deepEqual([row?.tab, row?.next?.why], ["vault", "Agents can't start until then"]);
});

test("F23: connected, but with starts closed, the overview names the step of the setup that closes them", () => {
  const vault = connectionState(catalog(), null, null, CONNECTED);
  assert.deepEqual(next(vault, checks(CLOSED)), { title: "Next: install Podman", tab: "boxes" });
  // What is only worth doing, or does not close starts, is no next step.
  const open = [...READY, setupLine({ check: "gitIdentity", light: "yellow", reason: "gitIdentityMissing" })];
  assert.equal(next(vault, checks(open)), null);
  // Without a provider no agent starts, though this closes nothing (terminals go on): named after what closes.
  const none = setupLine({ light: "red", reason: "wrapNoProvider" });
  assert.deepEqual(next(vault, checks([none])), { title: "Next: install Claude Code or Codex", tab: "boxes" });
  assert.equal(next(vault, checks([none, ...CLOSED.slice(1)]))?.title, "Next: install Podman");
  // Also where its row says why the last build failed rather than that starts are closed.
  const unbuilt = setupLine({ check: "image", light: "red", reason: "imageNotAllowed", closes: true });
  const failedBuild = { state: "failed", reason: "timed out", startedAt: "09:50", endedAt: "10:20" } as const;
  const failed = answer([], { image: { present: false, askFirst: true, own: false, job: failedBuild } });
  const step = { title: "Next: build the box image", tab: "boxes" };
  assert.deepEqual(next(vault, checks([...READY, unbuilt])), step);
  assert.deepEqual(next(vault, checks([...READY, unbuilt]), { list: failed }), step);
});

const NO_ANSWER = setupLine({ check: "infisical", light: "red", reason: "infisicalFailed", closes: true });

test("F23: the next step's button leads to the tab where the step is done: Agent Vault where Infisical doesn't answer", () => {
  const vault = connectionState(
    catalog({ error: "503", failure: { kind: "unavailable", status: 503 } }),
    null,
    null,
    CONNECTED,
  );
  for (const vaultNewer of [false, true])
    assert.deepEqual(next(vault, checks([...READY, NO_ANSWER]), { vaultNewer }), {
      title: "Next: fix the connection to Infisical",
      tab: "vault",
    });
});

test("F23: the overview names no step that is done already or passes by itself, but what is open beside it", () => {
  const vault = connectionState(catalog(), null, null, CONNECTED);
  const podman = { title: "Next: install Podman", tab: "boxes" };
  // Just connected: the saved settings say so before the setup is read again.
  const unset = setupLine({ check: "proxy", light: "red", reason: "proxyNotSetUp", closes: true });
  // Paseo still looks for its providers, as right after the daemon starts: a start waits for it.
  const looking = setupLine({ check: "agentTools", light: "red", reason: "agentToolsLoading", closes: true });
  for (const line of [unset, looking])
    for (const vaultNewer of [false, true]) {
      assert.equal(next(vault, checks([...READY, line]), { vaultNewer }), null, line.reason);
      assert.deepEqual(next(vault, checks([...CLOSED, line]), { vaultNewer }), podman, line.reason);
    }
  // Infisical answers again: told by whichever was read last, the service list or the setup.
  assert.equal(next(vault, checks([...READY, NO_ANSWER]), { vaultNewer: true }), null);
  assert.equal(next(vault, checks([...READY, NO_ANSWER]))?.tab, "vault");
});

test("F23: with everything there the overview names no next step, also with Claude accounts and Messages off, and no pill for what is fine", () => {
  const vault = connectionState(catalog(), null, null, CONNECTED);
  assert.equal(next(vault, checks(READY)), null);
  const off = { line: "Off", tone: "muted", pill: "Off" } as const;
  const setup = setupView(checks(READY), BOXES);
  const rows = overviewRows(
    {
      ...PARTS,
      vault: vaultPart(vault, "read"),
      boxes: boxesPart(setup, "read", BOXES),
      claude: { ...off, pill: "Not set up" },
      messages: off,
    },
    { vault, vaultNewer: false, setup, setupRead: true },
  );
  assert.deepEqual(
    rows.map((row) => [row.tab, row.pill, row.next]),
    [
      ["boxes", null, null],
      ["vault", null, null],
      ["claude", "Not set up", null],
      ["queue", "Off", null],
      ["runs", "Off", null],
      ["messages", "Off", null],
    ],
  );
});

test("F23: boxes that reach no service make the Boxes row say so, also beside a step that is only worth doing", () => {
  if (BOXES.state !== "read") return assert.fail("no box list");
  const list = (n: number) =>
    ({ state: "read", value: { ...BOXES.value, caMissing: Array.from({ length: n }, (_, i) => `box-${i}`) } }) as const;
  const worth = setupLine({ check: "gitIdentity", light: "yellow", reason: "gitIdentityMissing" });
  for (const lines of [READY, [...READY, worth]]) {
    const part = (n: number) => boxesPart(setupView(checks(lines), list(n)), "read", list(n));
    assert.match(part(1).line, /1 box reaches no service/);
    assert.match(part(2).line, /2 boxes reach no service/);
    assert.deepEqual([part(1).tone, part(1).pill], ["danger", "Not working"]);
    assert.doesNotMatch(part(0).line, /service/);
  }
});

test("F23: while it is read, or a read fails, the overview names no false next step", () => {
  const reading = connectionState(undefined, null, null, null);
  const failed = connectionState(undefined, "The daemon does not answer", null, null);
  for (const vault of [reading, failed])
    for (const setup of [{ state: "reading" }, { state: "failed" }] as const)
      for (const list of [BOXES, { state: "reading" }, { state: "failed" }] as const)
        assert.equal(next(vault, setup, { list }), null);
  // A failed read takes no step back that the saved settings still ask for.
  const lacking = connectionState(undefined, "The daemon does not answer", null, NOT_SET_UP);
  assert.equal(next(lacking, { state: "failed" })?.title, "Next: connect Agent Vault");
  // Without the saved settings nothing says that Agent Vault is not connected, only what the setup says is left.
  const unset = setupLine({ check: "proxy", light: "red", reason: "proxyNotSetUp", closes: true });
  assert.equal(next(null, checks([...READY, unset])), null);
  assert.equal(next(null, checks([...CLOSED, unset]))?.title, "Next: install Podman");
});

test("B307: a folded host says the worst state of its Overview and names the tabs that need a look, never fine while something is not known", () => {
  const row = (tab: OverviewTab, tone: OverviewRow["tone"], pill: OverviewRow["pill"]): OverviewRow => ({
    ...{ tab, title: tabTitle(tab), icon: "", next: null, line: "", tone, pill },
  });
  const fine = [row("boxes", "success", null), row("queue", "muted", "Off")];
  const say = (rows: OverviewRow[], reading = false) => {
    const { line, pill } = hostVerdict(rows, reading);
    return [line, pill?.word ?? null, pill?.tone ?? null];
  };
  assert.deepEqual(say(fine), ["Nothing needs a look", null, null]);
  const vault = row("vault", "warning", "Needs a look");
  assert.deepEqual(say([...fine, vault]), ["Look at Agent Vault", "Needs a look", "warning"]);
  const broken = row("messages", "danger", "Not working");
  assert.deepEqual(say([vault, broken]), ["Look at Messages and Agent Vault", "Not working", "danger"]);
  const more = [vault, row("claude", "warning", "Needs a look"), broken];
  assert.deepEqual(say(more), ["Look at Messages and 2 more tabs", "Not working", "danger"]);
  // Not known is not fine, but what is known to need a look comes first.
  for (const pill of ["Not checked", "Checking"] as const) {
    assert.deepEqual(say([...fine, row("runs", "muted", pill)]), [
      "Not everything is checked yet",
      "Not checked",
      "muted",
    ]);
    assert.equal(say([row("runs", "muted", pill), vault])[0], "Look at Agent Vault");
  }
  assert.deepEqual(say([broken], true), ["Checking…", null, null]);
});

test("F23: the overview shows its next step above all else as a list's one main button, which leads where it is done, then its tabs in one section", () => {
  const screen = functionIn("client/overview.tsx", "Overview");
  // The step, from the first answer that says so, then the welcome, the two pages at a glance, then the tabs.
  const [page] = jsxIn(screen, "View");
  assert.deepEqual(page!.children, [
    "{step === undefined ? null : <NextStep row={step} theme={theme}/>}",
    "{intro.ready && !intro.value && !without ? <Intro onDone={() => intro.change(() => true)} theme={theme}/> : null}",
    "<View>",
  ]);
  assert.deepEqual(initializers(screen, "step").map(printed), ["rows.find((row) => row.next !== null)"]);
  // The step is the row the list names, so its button is the main one; the whole line leads there too, with a chevron.
  const step = functionIn("client/overview.tsx", "NextStep");
  assert.deepEqual(
    jsxIn(step, "List").map((l) => [l.attributes.get("rows"), l.attributes.get("next")]),
    [["[line]", "row.tab"]],
  );
  const line = objectOf(initializers(step, "line")[0]);
  assert.deepEqual(
    ["key", "title", "line", "action", "go"].map((name) => line.get(name)),
    [
      "row.tab",
      "row.next.title",
      "{ text: row.next.why }",
      "{ label: CONNECTION_TEXTS.openIn(row.tab), onPress: open }",
      "open",
    ],
  );
  assert.deepEqual(initializers(step, "open").map(printed), ["() => nav.openTab(row.tab)"]);
  // Each tab's row opens its tab as a whole; no other button is the main one.
  const [, sections] = jsxIn(screen, "View");
  assert.deepEqual(sections!.children.slice(-2), ["<Glance>", "<Section>"]);
  const [section] = jsxIn(screen, "Section");
  assert.equal(section!.attributes.get("action"), "readAgainHead(again)");
  assert.deepEqual(
    jsxIn(screen, "List").map((l) => [l.attributes.get("rows"), l.attributes.get("next")]),
    [["rows.map(rowOf)", undefined]],
  );
  const [rowOf] = initializers(screen, "rowOf");
  assert.ok(rowOf !== undefined && ts.isArrowFunction(rowOf));
  assert.equal(objectOf(rowOf.body).get("go"), "() => nav.openTab(row.tab)");
  // Told once this app has read the saved settings, by them alone whether Agent Vault is connected, never by a service
  // list read before them; the rest by the last answers that could be read and the newer one.
  const reads = functionIn("client/overview.tsx", "useOverview");
  assert.deepEqual(initializers(reads, "saved").map(printed), ["loaded(useVaultSettings())"]);
  const [parts, from] = called(reads, "overviewRows");
  assert.ok(from !== undefined && ts.isConditionalExpression(from));
  assert.deepEqual([from.condition, from.whenTrue].map(printed), ['saved.state === "reading"', "null"]);
  assert.deepEqual(Object.fromEntries(objectOf(from.whenFalse)), {
    vault: 'saved.state === "read" ? vault : null',
    vaultNewer: "catalog.dataUpdatedAt > setup.query.dataUpdatedAt",
    setup: "setupView(setup.last, boxes.last)",
    setupRead: "setup.query.isFetched",
  });
  assert.equal(
    objectOf(parts).get("vault"),
    'saved.state === "reading" ? READING_PART : vaultPart(vault, saved.state)',
  );
  assert.equal(
    objectOf(parts).get("claude"),
    "claudeRead ? claudeTile(settings, status.data ?? null, status.data?.now ?? Date.now()) : READING_PART",
  );
  assert.deepEqual(initializers(reads, "settings").map(printed), ["loaded(claude)"]);
  // The service list is asked for until it was read with the settings saved now, on both screens that say how it is.
  assert.deepEqual(initializers(reads, "catalog").map(printed), ["useCatalog(connectionTest.settings)"]);
  const tab = functionIn("client/settings-screen.tsx", "Connected");
  assert.deepEqual(initializers(tab, "catalog").map(printed), ["useCatalog(values)"]);
  // The projects under the status go by the same list: one read with other settings names no service as gone.
  assert.deepEqual(initializers(tab, "cat").map(printed), ["listFor(catalog.data, values)"]);
});

test("L28: the overview's rows are grey until each read they go by has answered or failed once, never again while those answers are kept, and the welcome never comes in above rows that stand", () => {
  const screen = functionIn("client/overview.tsx", "Overview");
  const [section] = jsxIn(screen, "Section");
  assert.equal(section!.attributes.get("reading"), 'reading ? { rows: rows.length, lines: "paseo" } : null');
  assert.deepEqual(called(screen, "useOverview").map(printed), ["host"]);
  const reads = functionIn("client/overview.tsx", "useOverview");
  assert.deepEqual(initializers(reads, "reading").map(printed), ["!read && !stood"]);
  // Answered or failed: a list that answers that it has nothing yet holds nothing back.
  assert.deepEqual(initializers(reads, "read").map(printed), [
    'saved.state !== "reading" && claudeRead && !sb.reading && [catalog, setup.query, boxes.query, queue].every((query) => query.isFetched)',
  ]);
  // A read no row goes by holds nothing back either: the accounts' state without an account, and what a tile that says
  // something without it (messages off) could ask for.
  assert.deepEqual(initializers(reads, "claudeRead").map(printed), [
    'settings.state === "failed" || (settings.state === "read" && (settings.value.accounts.length === 0 || status.isFetched))',
  ]);
  const tiles = functionIn("client/overview.tsx", "useSbTiles");
  assert.deepEqual(
    nodesIn(tiles)
      .filter(ts.isReturnStatement)
      .map((r) => objectOf(r.expression).get("reading")),
    [
      'messagesDocument.state === "reading"',
      "waits(runs, [schedules, status]) || waits(messages, [status, listener, token, notes])",
    ],
  );
  const waits = functionIn("client/overview.tsx", "waits");
  assert.equal(
    printed(waits.body!),
    '{ return pill === "Checking" && reads.some((read) => read.state === "reading"); }',
  );
  // That the rows stood is kept beside those answers, so it is there when the tab is opened anew, and gone with them.
  const stood = functionIn("client/overview.tsx", "useStood");
  assert.deepEqual(initializers(reads, "stood").map(printed), ["useStood(read)"]);
  assert.deepEqual(Object.fromEntries(objectOf(called(stood, "useQuery")[0])), {
    queryKey: "STOOD_KEY",
    queryFn: "() => false",
    enabled: "false",
    staleTime: "Infinity",
    initialData: "false",
  });
  assert.deepEqual(called(stood, "useEffect").map(printed), [
    "() => { if (read && !stood) client.setQueryData(STOOD_KEY, true); }",
    "[client, read, stood]",
  ]);
  assert.deepEqual(
    nodesIn(screen)
      .filter(ts.isIfStatement)
      .map(printed)
      .filter((said) => said.includes("setWithout")),
    ["if (!reading && !intro.ready && !without) setWithout(true);"],
  );
});

test("L28: a read that failed and is asked for again changes no row back to Checking: the overview's schedules, setup and boxes stay as failed until they answer", () => {
  const steady = functionIn("client/overview.tsx", "steady");
  assert.equal(
    printed(steady.body!),
    '{ return read.state === "reading" && query.isFetched ? { state: "failed" } : read; }',
  );
  const screen = functionIn("client/overview.tsx", "useOverview");
  assert.deepEqual(
    ["setupNow", "boxesNow"].map((name) => initializers(screen, name).map(printed)),
    [["steady(setup.query, setup.answer)"], ["steady(boxes.query, boxes.answer)"]],
  );
  const [parts] = called(screen, "overviewRows");
  assert.equal(objectOf(parts).get("boxes"), "boxesPart(setupView(setupNow, boxesNow), setupNow.state, boxesNow)");
  assert.deepEqual(initializers(functionIn("client/overview.tsx", "useSbTiles"), "schedules").map(printed), [
    "steady(list, known(list))",
  ]);
});

test("L27: the overview's own texts are short: a quiet line of at most 80 characters, a next step of at most 40; one thought stands without its full stop, two sentences each with it", () => {
  const vault = connectionState(catalog(), null, null, CONNECTED);
  const lines = [
    OVERVIEW_TEXTS.connections(0),
    OVERVIEW_TEXTS.connections(12),
    OVERVIEW_TEXTS.vaultNotSetUp,
    OVERVIEW_TEXTS.vaultWhy,
    vaultPart(vault, "read").line,
    vaultPart(connectionState(catalog(), "The daemon does not answer", null, CONNECTED), "read").line,
    OVERVIEW_TEXTS.unreadSettings("vault"),
    OVERVIEW_TEXTS.unreadSettings("claude"),
  ];
  for (const text of lines) {
    assert.ok(text.length <= 80, `${text.length}: ${text}`);
    assert.equal(text.endsWith("."), text.includes(". "), text);
  }
  assert.ok(OVERVIEW_TEXTS.next(OVERVIEW_TEXTS.connectVault).length <= 40);
  // Whatever can close every start (`setupLines` in server/setup-checklist.ts).
  const closing: SetupReason[] = [
    ...(["wrapMissing", "wrapUnknown", "wrapOtherProvider", "podmanMissing", "podmanUnreadable"] as const),
    ...([
      "podmanNotRootless",
      "podmanOld",
      "programRefused",
      "podmanLate",
      "imageNotBuildable",
      "infisicalFailed",
    ] as const),
    ...([
      "agentToolsOn",
      "agentToolsOnInBoxMode",
      "agentToolsUnknown",
      "agentToolsLoading",
      "boxModeNoNetGuard",
    ] as const),
    "boxModeNetGuardUnknown",
  ];
  for (const reason of closing) {
    const title = next(vault, checks([setupLine({ light: "red", reason, closes: true })]))?.title ?? "";
    assert.ok(title.length <= 40, `${title.length}: ${title}`);
  }
});

test("L25: the Agent Vault row names no control of its tab: it gives the state's own words while it works, else the state and the tab that says what to do", () => {
  const line = (state: Partial<ConnectionState>) => vaultPart(state as ConnectionState, "read").line;
  const cases: [Partial<ConnectionState>, string][] = [
    [
      { tone: "success", label: "Connected", hint: "3 services in 1 bundle granted to this host, read at 12:05" },
      "Connected. 3 services in 1 bundle granted to this host, read at 12:05.",
    ],
    [
      {
        steps: true,
        tone: "warning",
        label: "Not set up yet",
        hint: "Set the proxy URL. The sections below go in order.",
      },
      "Not set up yet. The Agent Vault tab asks for all it needs.",
    ],
    [
      {
        tone: "danger",
        label: "Can't read the services",
        hint: "Infisical is not reachable (503). Try Again in a moment.",
      },
      "Can't read the services. The Agent Vault tab says why and what to do.",
    ],
    [
      { tone: "danger", label: "Test failed at 12:05", hint: "Proxy: The proxy does not answer. Check the proxy URL." },
      "Test failed at 12:05. The Agent Vault tab says why and what to do.",
    ],
    [
      { tone: "muted", label: "Checking the connection", hint: "Refresh the service list in a moment." },
      "Checking the connection…",
    ],
  ];
  for (const [state, said] of cases) assert.equal(line(state), said);
  for (const saved of ["read", "failed"] as const)
    assert.deepEqual(vaultPart({ ...cases[0]![0], pill: "Active" } as ConnectionState, saved), {
      line: cases[0]![1],
      tone: "success",
      pill: "Active",
    });
});

test("L25: settings that can't be read are never told as missing: the Agent Vault row says so when the plugin started with them, and the Claude row whenever its own can't be read", () => {
  // The plugin has no settings either, and says that it lacks some.
  const started = connectionState(
    catalog({ fetchedAt: null, configProblems: ["The settings are not loaded yet"] }),
    null,
    null,
    null,
  );
  assert.deepEqual(vaultPart(started, "failed"), {
    line: "The settings can't be read; the Agent Vault tab says more",
    tone: "danger",
    pill: "Not working",
  });
  assert.deepEqual(claudeTile({ state: "failed" }, null, Date.now()), {
    line: "The settings can't be read; the Claude accounts tab says more",
    tone: "danger",
    pill: "Not working",
  });
});

test("B308: the overview leads to Connections and Resources above its tabs, with a line of each, and neither holds back a row", () => {
  const glance = functionIn("client/overview.tsx", "Glance");
  const [rows] = initializers(glance, "rows");
  assert.ok(rows !== undefined && ts.isArrayLiteralExpression(rows));
  assert.deepEqual(
    rows.elements.map((row) => ["title", "line", "go"].map((name) => objectOf(row).get(name))),
    [
      [
        'tabTitle("connections")',
        "{ text: OVERVIEW_TEXTS.connections(projects.length) }",
        '() => nav.openTab("connections")',
      ],
      ["RESOURCES_TEXTS.title", "line", "nav.openResources"],
    ],
  );
  assert.equal(OVERVIEW_TEXTS.connections(2), "2 projects, each with its box, Claude account, services and routes");
  // Measured only while it is seen, and read by the section alone: neither the rows nor a folded host wait for it.
  assert.equal(called(glance, "useResources").map(printed)[1], "seen");
  const [box] = jsxIn(glance, "View");
  assert.equal(box!.attributes.get("onLayout"), "(event) => setSeen(event.nativeEvent.layout.width > 0)");
  assert.doesNotMatch(functionIn("client/overview.tsx", "useOverview").getText(), /useResources|Glance/);
});

test("F23: the overview screen has no Overview label, and its welcome speaks of rows", () => {
  const source = readFileSync(join(import.meta.dirname, "../client/overview.tsx"), "utf8");
  assert.doesNotMatch(source, /SettingsSection/, "no section label over the rows");
  const view = readFileSync(join(import.meta.dirname, "../client/overview-view.ts"), "utf8");
  assert.doesNotMatch(view, /\btiles?\b/, "the welcome says rows, as the screen draws them");
  assert.match(view, /The rows below/);
});
