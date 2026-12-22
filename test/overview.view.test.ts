import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_TABS, tabTitle } from "../client/nav";
import { connectionsPart, overviewRows, type OverviewPart, type OverviewTab } from "../client/overview-view";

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

test("F23: the overview screen has no Overview label, and its welcome speaks of rows", () => {
  const source = readFileSync(join(import.meta.dirname, "../client/overview.tsx"), "utf8");
  assert.doesNotMatch(source, /SettingsSection/, "no section label over the rows");
  const view = readFileSync(join(import.meta.dirname, "../client/overview-view.ts"), "utf8");
  assert.doesNotMatch(view, /\btiles?\b/, "the welcome says rows, as the screen draws them");
  assert.match(view, /The rows below/);
});
