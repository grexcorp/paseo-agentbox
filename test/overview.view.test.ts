import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_TABS, tabTitle } from "../client/nav";
import type { ConnectionState } from "../client/connection-state";
import { connectionsPart, overviewRows, vaultPart, type OverviewPart, type OverviewTab } from "../client/overview-view";

const part = (line: string): OverviewPart => ({ line, tone: "muted", pill: "OK" });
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
    line: "2 projects, each with its box, Claude account, services and routes.",
    tone: "muted",
    pill: null,
  });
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
