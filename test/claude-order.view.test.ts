import { test } from "node:test";
import assert from "node:assert/strict";
import { accountRows, projectRows, removeAccountDialog } from "../client/claude-view";
import { movedBy, orderDialog, orderItems, orderLine, orderRow, projectHomes, projectsOn } from "../client/order-view";
import type { ClaudeStatus } from "../shared/claude-rpc";
import {
  claudeSettingsSchema,
  MAX_ORDER,
  removeAccount,
  setAccountOrder,
  type ClaudeSettings,
} from "../shared/claude-settings";

/* What the screens say of the order of the Claude accounts, and of a project that was moved at a limit. */

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);
const NAMES = ["work", "studio", "private"];
const settings = (patch: Partial<ClaudeSettings> = {}, names = NAMES) =>
  claudeSettingsSchema.parse({
    accounts: names.map((name) => ({ name, label: name[0]!.toUpperCase() + name.slice(1) })),
    activeAccount: names[0],
    autoSwitch: true,
    ...patch,
  });
const status = (places: ClaudeStatus["places"]): ClaudeStatus => ({
  histories: {},
  models: {},
  agents: [],
  switches: [],
  waiting: [],
  places,
  checking: false,
  now: NOW,
});
const moved = (projectId: string | null, account = "studio", from = "work") => ({
  projectId,
  account,
  from,
  at: NOW - 60_000,
  order: ["work"],
  own: false,
  fixed: false,
});

test("the row on the order is there from three accounts on, while agents are moved, and while one is set", () => {
  assert.equal(orderRow(settings({}, ["work"])), null);
  assert.equal(orderRow(settings({}, ["work", "studio"])), null, "with two the other one is next anyway");
  assert.equal(orderRow(settings({ autoSwitch: false })), null);
  assert.deepEqual(orderRow(settings()), {
    title: "Which account comes next",
    line: "The one whose limits last longest",
    button: "Set Order…",
  });
  const set = settings({ autoSwitch: false, accountOrder: ["private"] });
  assert.deepEqual([orderRow(set)?.line, orderRow(set)?.button], ["Work, then Private", "Change Order…"]);
});

test("an order in one line: the first two and how many more, or that agents wait for the only one", () => {
  const many = settings({}, [...NAMES, ..."cdefghi"]);
  assert.equal(
    orderLine(
      many,
      many.accounts.map((a) => a.name),
    ),
    "Work, then Studio and 8 more",
  );
  assert.equal(orderLine(many, NAMES), "Work, then Studio and 1 more");
  assert.equal(orderLine(many, ["studio"]), "Only Studio, then agents wait");
});

test("the dialog starts with the order that holds, else with the first account and each that may be chosen, and saves a way back only while one is set", () => {
  const s = settings({ activeAccount: "private" });
  assert.deepEqual(orderDialog(s, null), {
    title: "Order Accounts",
    names: ["private", "work", "studio"],
    set: false,
    back: null,
  });
  const all = setAccountOrder(s, null, ["studio", "work"]).values;
  assert.deepEqual(orderDialog(all, null).back, "Choose Automatically");
  const project = { id: "p", title: "shop-web" };
  const inherited = orderDialog(all, project);
  assert.deepEqual(inherited, {
    title: "Order Accounts for “shop-web”",
    names: ["studio", "work"],
    set: false,
    back: null,
  });
  const own = setAccountOrder(all, "p", ["private"]).values;
  assert.deepEqual(
    [orderDialog(own, project).names, orderDialog(own, project).back],
    [["private"], "Use the Order for All"],
  );
  const full = settings(
    {},
    Array.from({ length: 20 }, (_, i) => `a${i}`),
  );
  assert.equal(orderDialog(full, null).names.length, MAX_ORDER);
});

test("the dialog lists each account once, in the order or under it, also one taken off the list meanwhile", () => {
  const s = settings();
  s.accounts[1]!.autoSelect = false;
  const { order, rest } = orderItems(s, ["private", "gone", "studio"]);
  assert.deepEqual(
    order.map((item) => [item.title, item.line]),
    [
      ["Private", "New agents start here"],
      ["Studio", "Skipped: it can't be chosen automatically"],
    ],
  );
  assert.deepEqual(
    rest.map((item) => item.name),
    ["work"],
  );
});

test("one step up or down swaps two neighbours, and past an end nothing changes", () => {
  assert.deepEqual(movedBy(NAMES, 1, -1), ["studio", "work", "private"]);
  assert.deepEqual(movedBy(NAMES, 1, 1), ["work", "private", "studio"]);
  assert.deepEqual(movedBy(NAMES, 0, -1), NAMES);
  assert.deepEqual(movedBy(NAMES, 2, 1), NAMES);
});

test("a project moved at a limit has a row of its own with the way back, as long as the move stands", () => {
  const s = settings({ projectAccounts: { fixed: "private" } });
  const now = status([moved("p"), moved(null), moved("fixed", "studio", "private")]);
  const projects = ["p", "q", "fixed"].map((id) => ({ id }));
  const rows = projectRows(s, now, projects, NOW);
  assert.deepEqual(
    rows.own.map((row) => [row.project.id, row.back]),
    [
      ["p", "Back to Work"],
      ["fixed", null],
    ],
    "the move of fixed was made under another first account: over",
  );
  assert.match((rows.own[0]!.line as { text: string }).text, /^On Studio since .+, as Work was full$/);
  assert.equal(rows.none?.back, "Back to Work");
  assert.equal(rows.rest?.projects.length, 1);
  assert.equal(projectHomes(s, now)("p").account, "studio");
  assert.deepEqual(
    [...projectsOn(s, now)],
    [
      ["private", 1],
      ["studio", 1],
    ],
  );
  const changed = { ...s, activeAccount: "private" };
  assert.equal(projectHomes(changed, now)("p").account, "private", "another first account ends the move");
  const long = settings({}, ["averylongaccount", "studio", "private"]);
  const row = projectRows(long, status([{ ...moved("p"), order: ["averylongaccount"] }]), [{ id: "p" }], NOW).own[0];
  assert.equal(row?.back, "Go Back");
});

test("a project that stays on its account while none is active says so in its row, without a way back to none", () => {
  const s = removeAccount(settings(), "work");
  assert.equal(s.activeAccount, "");
  const [row] = projectRows(s, status([moved("p")]), [{ id: "p" }], NOW).own;
  assert.match((row!.line as { text: string }).text, /^On Studio since .+, as work was full$/);
  assert.equal(row!.back, null);
});

test("a project with an order of its own says it in its row", () => {
  const s = setAccountOrder(settings(), "p", ["studio", "work"]).values;
  assert.deepEqual(projectRows(s, null, [{ id: "p" }], NOW).own[0]?.line, { text: "Studio, then Work" });
});

test("Remove says which account comes next where an order is set, for all and in a project's own", () => {
  const s = settings({
    accountOrder: ["studio", "private"],
    projectAccounts: { p: "work", q: "work" },
    projectOrders: { q: ["private"] },
  });
  const { text, items } = removeAccountDialog(s, "work");
  assert.equal(text[0], "New agents then get Studio, the next in the order, also in the project that uses this one.");
  assert.deepEqual(items, ["1 project with this account first in its own order goes on with the next one there."]);
  assert.equal(removeAccountDialog(s, "studio").text.length, 1, "in the middle: nothing changes for new agents");
});

test("with one and with two accounts, the tab has the rows it had before there were orders", () => {
  for (const names of [["work"], ["work", "studio"]]) {
    const s = settings({}, names);
    assert.equal(orderRow(s), null);
    assert.equal(accountRows(s, status([]), NOW).length, names.length);
    const rows = projectRows(s, status([]), [{ id: "p" }, { id: "q" }], NOW);
    assert.deepEqual([rows.own, rows.none, rows.rest?.title], [[], null, "2 projects"]);
  }
});
