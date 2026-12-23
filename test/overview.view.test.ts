import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_TABS, tabTitle } from "../client/nav";
import { connectionState, type ConnectionState } from "../client/connection-state";
import type { Known } from "../client/known";
import {
  boxesPart,
  connectionsPart,
  OVERVIEW_TEXTS,
  overviewRows,
  vaultPart,
  type OverviewPart,
  type OverviewTab,
} from "../client/overview-view";
import { setupView } from "../client/setup-view";
import type { CatalogResult, SetupResult } from "../shared/rpc";
import type { SetupLine } from "../shared/setup-checklist";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings";
import { answer, box } from "./connections.fixtures";
import { functionIn, initializers, jsxIn, printed } from "./source-code";

const part = (line: string): OverviewPart => ({ line, tone: "muted", pill: "Off" });
const PARTS: Record<OverviewTab, OverviewPart> = {
  connections: connectionsPart(2),
  vault: part("vault"),
  claude: part("claude"),
  boxes: part("boxes"),
  runs: part("runs"),
  messages: part("messages"),
};

test("F23: the overview has one row per tab, in the tabs' order, each named by tabTitle and drawn with its tab's icon", () => {
  const rows = overviewRows(PARTS);
  const tabs = SETTINGS_TABS.filter((tab) => tab.id !== "settings");
  assert.deepEqual(
    rows.map((row) => [row.tab, row.title, row.icon]),
    tabs.map((tab) => [tab.id, tabTitle(tab.id), tab.icon]),
  );
  assert.equal(rows.find((row) => row.tab === "vault")!.line, "vault");
  assert.deepEqual(connectionsPart(2), {
    line: "2 projects, each with its box, Claude account, services and routes",
    tone: "muted",
    pill: null,
  });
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
  configProblems: [],
  hostId: "host-a",
  ...patch,
});

/** The step the overview names, and the tab its button opens; null for none. */
function next(vault: ConnectionState, setup: Known<SetupResult>, list = BOXES) {
  const rows = overviewRows(PARTS, { vault, setup: setupView(setup, list) }).filter((row) => row.next !== null);
  assert.ok(rows.length <= 1, "one step at most");
  return rows[0] === undefined ? null : { title: rows[0].next!.title, tab: rows[0].tab };
}

test("F23: with nothing set up the overview says Next: connect Agent Vault, before what else is missing", () => {
  const vault = connectionState(
    catalog({ fetchedAt: null, configProblems: ["Set the proxy URL"] }),
    null,
    null,
    NOT_SET_UP,
  );
  for (const setup of [checks(READY), checks(CLOSED)])
    assert.deepEqual(next(vault, setup), { title: "Next: connect Agent Vault", tab: "vault" });
});

test("F23: connected, but with starts closed, the overview names the step of the setup that closes them", () => {
  const vault = connectionState(catalog(), null, null, CONNECTED);
  assert.deepEqual(next(vault, checks(CLOSED)), { title: "Next: install Podman", tab: "boxes" });
  // What is only worth doing, or does not close starts, is no next step.
  const open = [...READY, setupLine({ check: "gitIdentity", light: "yellow", reason: "gitIdentityMissing" })];
  assert.equal(next(vault, checks(open)), null);
  // Nor is one already under way: nothing is to press for it.
  const building = setupLine({ check: "image", light: "red", reason: "imageBuilding", closes: true });
  assert.equal(next(vault, checks([...READY, building])), null);
  // A name keeps its capital letter where the title begins with one.
  const silent = setupLine({ check: "podman", light: "red", reason: "podmanUnreadable", closes: true });
  assert.equal(next(vault, checks([silent]))?.title, "Next: Podman doesn't answer");
});

test("F23: with everything there the overview names no next step, also with Claude accounts and Messages off, and no pill for what is fine", () => {
  const vault = connectionState(catalog(), null, null, CONNECTED);
  assert.equal(next(vault, checks(READY)), null);
  const off = { line: "Off", tone: "muted", pill: "Off" } as const;
  const setup = setupView(checks(READY), BOXES);
  const rows = overviewRows(
    {
      ...PARTS,
      vault: vaultPart(vault),
      boxes: boxesPart(setup, "read", BOXES),
      claude: { ...off, pill: "Not set up" },
      messages: off,
    },
    { vault, setup },
  );
  assert.deepEqual(
    rows.map((row) => [row.tab, row.pill, row.next]),
    [
      ["connections", null, null],
      ["vault", null, null],
      ["claude", "Not set up", null],
      ["boxes", null, null],
      ["runs", "Off", null],
      ["messages", "Off", null],
    ],
  );
});

test("F23: while it is read, or a read fails, the overview names no false next step", () => {
  const reading = connectionState(undefined, null, null, null);
  const failed = connectionState(undefined, "The daemon does not answer", null, null);
  for (const vault of [reading, failed])
    for (const setup of [{ state: "reading" }, { state: "failed" }] as const)
      for (const list of [BOXES, { state: "reading" }, { state: "failed" }] as const)
        assert.equal(next(vault, setup, list), null);
  // A failed read takes no step back that the saved settings still ask for.
  const lacking = connectionState(undefined, "The daemon does not answer", null, NOT_SET_UP);
  assert.equal(next(lacking, { state: "failed" })?.title, "Next: connect Agent Vault");
});

test("F23: the overview shows its next step above all else as a list's one main button, then its tabs in one section, grey until each has said something first", () => {
  const screen = functionIn("client/overview.tsx", "Overview");
  const lists = jsxIn(screen, "List").map((l) => [l.attributes.get("rows"), l.attributes.get("next")]);
  assert.deepEqual(lists, [["rows.map(rowOf)", undefined]]);
  const step = functionIn("client/overview.tsx", "NextStep");
  assert.deepEqual(
    jsxIn(step, "List").map((l) => l.attributes.get("next")),
    ["row.tab"],
  );
  // The step first, then the welcome, then the tabs; until the first answers only the grey section stands.
  const [page] = jsxIn(screen, "View");
  assert.deepEqual(page!.children, [
    "{reading || step === undefined ? null : <NextStep row={step} theme={theme}/>}",
    "{reading ? null : <Intro theme={theme}/>}",
    "<Section>",
  ]);
  const [section] = page!.elements.filter((e) => e.tag === "Section");
  assert.equal(section!.attributes.get("action"), "readAgainHead(again)");
  assert.equal(section!.attributes.get("reading"), 'reading ? { rows: rows.length, lines: "paseo" } : null');
  // Read once, it is not grey again, whatever is read again or fails.
  assert.deepEqual(initializers(screen, "reading").map(printed), [
    '!shown && rows.some((row) => row.pill === "Checking")',
  ]);
  // The step goes by the last answers that could be read, so a read that fails moves nothing.
  assert.match(screen.getText(), /setupView\(setup\.last, boxes\.last\)/);
  // The row opens its tab as a whole.
  assert.match(screen.getText(), /go: \(\) => nav\.openTab\(row\.tab\)/);
});

test("L27: the overview's own texts are short: a quiet line of at most 80 characters, a next step of at most 40", () => {
  const lines = [
    connectionsPart(0).line,
    connectionsPart(12).line,
    OVERVIEW_TEXTS.vaultNotSetUp,
    OVERVIEW_TEXTS.vaultWhy,
  ];
  for (const text of lines) assert.ok(text.length <= 80, `${text.length}: ${text}`);
  assert.ok(OVERVIEW_TEXTS.next(OVERVIEW_TEXTS.connectVault).length <= 40);
});

test("L25: the Agent Vault row names no control of its tab: it gives the state's own words while it works, else the state and the tab that says what to do", () => {
  const line = (state: Partial<ConnectionState>) => vaultPart(state as ConnectionState).line;
  const cases: [Partial<ConnectionState>, string][] = [
    [
      { tone: "success", label: "Connected", hint: "3 services in 1 bundle granted to this host, read at 12:05" },
      "Connected. 3 services in 1 bundle granted to this host, read at 12:05",
    ],
    [
      {
        steps: true,
        tone: "warning",
        label: "Not set up yet",
        hint: "Set the proxy URL. The sections below go in order.",
      },
      "Not set up yet. The Agent Vault tab goes through it step by step.",
    ],
    [
      {
        tone: "danger",
        label: "Cannot read the services",
        hint: "Infisical is not reachable (503). Try Again in a moment.",
      },
      "Cannot read the services. The Agent Vault tab says why and what to do.",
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
  assert.deepEqual(vaultPart({ ...cases[0]![0], pill: "Ready" } as ConnectionState), {
    line: cases[0]![1],
    tone: "success",
    pill: "Ready",
  });
});

test("F23: the overview screen has no Overview label, and its welcome speaks of rows", () => {
  const source = readFileSync(join(import.meta.dirname, "../client/overview.tsx"), "utf8");
  assert.doesNotMatch(source, /SettingsSection/, "no section label over the rows");
  const view = readFileSync(join(import.meta.dirname, "../client/overview-view.ts"), "utf8");
  assert.doesNotMatch(view, /\btiles?\b/, "the welcome says rows, as the screen draws them");
  assert.match(view, /The rows below/);
});
