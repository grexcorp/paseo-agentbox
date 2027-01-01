// What the Claude accounts tab and the overview show (client/claude-view.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import { clock, clockFormat, dayClock, utcDay } from "../client/clock";
import type { Known } from "../client/known";
import {
  accountEdit,
  accountOptions,
  accountRows,
  accountsInfo,
  accountViews,
  ADD_ROW,
  AT_THE_LIMIT_INFO,
  checkedLine,
  claudeTile,
  FIELDS,
  FIRST_ACCOUNT,
  gatewayEdit,
  gatewayView,
  lastSwitches,
  panelRows,
  projectRows,
  recommendationView,
  removeAccountDialog,
  RESET_ACCOUNTS,
  switchLine,
  typedDone,
  usageProblem,
  usageSwitch,
  usedNote,
  waitingLine,
} from "../client/claude-view";
import { CHECK_ERRORS, DAY, HOUR, MINUTE, SWITCH_COOLDOWN_MS, type Reading } from "../shared/claude-model";
import type { ClaudeStatus, SwitchEvent } from "../shared/claude-rpc";
import {
  claudeAccountSchema,
  claudeSettingsSchema,
  MAX_ACCOUNTS,
  type ClaudeSettings,
} from "../shared/claude-settings";
import { describeLeftOut } from "../shared/assignment";
import { describeConflict } from "../shared/hosts";
import type { ProjectStatus } from "../shared/rpc";
import { connectionProblems, DEFAULT_SETTINGS, MAX_PROJECTS } from "../shared/settings";
import { NO_GATEWAY, NOT_MOVED_BACK, notChecked } from "../shared/claude-texts";
import { usageReport } from "../server/claude-usage";
import { linearOnLongList } from "./linear-cost";
import { propertyOptions } from "./property";
import { functionIn, jsxIn, nodesIn, parseSource, printed, propertyName } from "./source-code";
import { ROOT } from "./sources";

const NOW = Date.UTC(2026, 11, 11, 12, 0);
const GATEWAY = "http://gateway.example.com/account/{account}";

function settings(patch: Partial<ClaudeSettings> = {}): ClaudeSettings {
  return claudeSettingsSchema.parse({
    gatewayUrl: GATEWAY,
    accounts: [{ name: "work", label: "Work" }, { name: "private" }],
    activeAccount: "work",
    ...patch,
  });
}

/** The overview's row for settings that were read. */
const tileOf = (value: ClaudeSettings, now: ClaudeStatus | null, at: number) =>
  claudeTile({ state: "read", value }, now, at);

const ok = (fiveHour: number, week: number, at = NOW - MINUTE): Reading => ({
  at,
  kind: "ok",
  fiveHour: { used: fiveHour, resetsAt: NOW + 2 * HOUR },
  week: { used: week, resetsAt: NOW + 3 * 24 * HOUR },
  rejected: false,
});

function status(histories: ClaudeStatus["histories"], patch: Partial<ClaudeStatus> = {}): ClaudeStatus {
  return {
    histories,
    models: {},
    agents: [],
    switches: [],
    waiting: [],
    places: [],
    checking: false,
    now: NOW,
    ...patch,
  };
}

test("an account with room: its two limits as meters, the display name with the name under it, Active", () => {
  const [work] = accountViews(settings(), status({ work: [ok(0.42, 0.61)] }), NOW);
  assert.equal(work!.title, "Work");
  assert.equal(work!.sub, "work");
  assert.equal(work!.active, true);
  assert.equal(work!.pill, null);
  assert.deepEqual(
    work!.meters.map((m) => [m.label, m.percent, m.tone]),
    [
      ["5-hour limit", 42, "ok"],
      ["Weekly limit", 61, "ok"],
    ],
  );
  assert.equal(work!.notice, null);
});

test("L4: each account's mark is the one the Connections tab draws: its title's initial, on the colour of its place in the list", () => {
  const [work, priv] = accountViews(settings(), null, NOW);
  assert.deepEqual(work!.mark, { initial: "W", slot: 0 });
  assert.deepEqual(priv!.mark, { initial: "P", slot: 1 });
});

test("an account above 70 percent needs a look; above 90 its meter turns to danger", () => {
  const [work] = accountViews(settings(), status({ work: [ok(0.95, 0.2)] }), NOW);
  assert.deepEqual(work!.pill, { tone: "warning", word: "Needs a look" });
  assert.equal(work!.meters[0]!.tone, "danger");
});

test("without a gateway address the card says where to set it, and nothing counts as checked", () => {
  const [work] = accountViews(settings({ gatewayUrl: "" }), null, NOW);
  assert.deepEqual(work!.pill, { tone: "muted", word: "Not checked" });
  assert.deepEqual(work!.notice, { text: NO_GATEWAY, tone: "warning" });
});

test("an account not checked yet says when it will be", () => {
  const [, priv] = accountViews(settings(), status({}), NOW);
  assert.deepEqual(priv!.notice, { text: notChecked(true), tone: "warning" });
});

test("a failed check shows the problem and the next step, never numbers", () => {
  const failed: Reading = { at: NOW - MINUTE, kind: "error", error: "route-broken", status: 502, retryAt: null };
  const [work] = accountViews(settings(), status({ work: [failed] }), NOW);
  assert.deepEqual(work!.pill, { tone: "danger", word: "Not working" });
  assert.match(work!.notice!.text, /session is no longer valid, or the Agent Vault proxy behind the gateway is off/);
  assert.deepEqual(work!.meters, []);
});

test("an account at its limit says when it is free again", () => {
  const full: Reading = { ...ok(1, 0.5), rejected: true } as Reading;
  const [work] = accountViews(settings(), status({ work: [full] }), NOW);
  assert.deepEqual(work!.pill, { tone: "warning", word: "At limit" });
  assert.match(work!.notice!.text, /^Limit reached, free again at /);
  assert.equal(work!.meters[0]!.tone, "danger");
});

test("C8: an account at its limit whose newest check failed shows the problem, and when it is free again", () => {
  const full: Reading = { ...ok(0.4, 1, NOW - 20 * MINUTE), rejected: true } as Reading;
  const failed: Reading = { at: NOW - MINUTE, kind: "error", error: "token-rejected", status: 401, retryAt: null };
  const current = status({ work: [full, failed], private: [ok(0.1, 0.1)] });
  const [work] = accountViews(settings(), current, NOW);
  assert.deepEqual(work!.pill, { tone: "danger", word: "Not working" });
  assert.equal(work!.notice!.tone, "danger");
  assert.match(
    work!.notice!.text,
    /^Limit reached, free again at .+\. Claude no longer accepts this account's token\./,
  );
  assert.deepEqual(work!.meters, [], "no numbers from before the failed check");
  const tile = tileOf(settings(), current, NOW);
  assert.deepEqual([tile.pill, tile.tone], ["Not working", "danger"]);
  assert.match(tile.line, /^Work: token no longer works\./);
});

test("C8: an account at its limit whose newest check failed long ago shows the limit alone, as without the limit", () => {
  const full: Reading = { ...ok(0.4, 1, NOW - 6 * HOUR), rejected: true } as Reading;
  const failed: Reading = { at: NOW - 5 * HOUR, kind: "error", error: "token-rejected", status: 401, retryAt: null };
  const [work] = accountViews(settings(), status({ work: [full, failed], private: [ok(0.1, 0.1)] }), NOW);
  assert.deepEqual(work!.pill, { tone: "warning", word: "At limit" });
  assert.match(work!.notice!.text, /^Limit reached, free again at /);
  assert.doesNotMatch(work!.notice!.text, /token/, "nothing of the five-hour-old check");
});

test("the token line: unknown date, ends soon, ended", () => {
  const dated = (tokenCreated: string) =>
    accountViews(settings({ accounts: [{ name: "work", label: "", tokenCreated, autoSelect: true }] }), null, NOW)[0]!
      .token;
  assert.equal(dated("").tone, "ok");
  assert.match(dated("").text, /Token date not set/);
  assert.equal(dated("2025-12-31").tone, "warning");
  assert.equal(dated("2025-12-01").tone, "danger");
  assert.match(dated("2025-12-01").text, /run claude setup-token/);
  assert.equal(dated("2026-06-01").tone, "ok");
  // The day in the device's language, through clock.ts (F5), as every other date of the client.
  assert.match(dated("2026-06-01").text, new RegExp(`^Token valid until ${utcDay(Date.UTC(2027, 5, 1))} \\(`));
});

test("agents that still run with an account they would no longer get are counted on that account", () => {
  const agents = [
    { id: "a", account: "work", expected: "private", projectName: null },
    { id: "b", account: "work", expected: "work", projectName: null },
    { id: "c", account: "private", expected: null, projectName: null },
  ];
  const [work, priv] = accountViews(settings(), status({}, { agents }), NOW);
  assert.equal(work!.behind, 1);
  assert.equal(priv!.behind, 0);
});

const LASTS = "It lasts until its limits reset";

/** Work, the active account, and Studio, which can be chosen too. */
const two = (patch: Partial<ClaudeSettings> = {}) =>
  settings({
    accounts: [
      { name: "work", label: "Work", tokenCreated: "", autoSelect: true },
      { name: "studio", label: "Studio", tokenCreated: "", autoSelect: true },
    ],
    ...patch,
  });

/** An account at its limit, free again at `until`. */
const full = (until: number): Reading => ({
  at: NOW - MINUTE,
  kind: "error",
  error: "limited",
  status: 429,
  retryAt: until,
});

/** An account whose newest check failed. */
const broken: Reading = { at: NOW - MINUTE, kind: "error", error: "token-rejected", status: 401, retryAt: null };

test("the recommendation stands there only for an account better than the active one, with one click to use it", () => {
  const low = ok(0.2, 0.8);
  const room = ok(0.1, 0.1);
  const use = (title: string, text: string) => ({ kind: "use", name: "studio", title, text });
  const none = { kind: "none" };
  const manual = two({
    accounts: two().accounts.map((a) => (a.name === "work" ? { ...a, autoSelect: false } : a)),
  });
  const cases: [string, ClaudeSettings, ClaudeStatus["histories"], object][] = [
    ["the active one is running low", two(), { work: [low], studio: [room] }, use("Studio has more room", LASTS)],
    [
      "the active one is at its limit",
      two(),
      { work: [full(NOW + HOUR)], studio: [low] },
      use("Studio has more room", LASTS),
    ],
    ["the active one does not work", two(), { work: [broken], studio: [room] }, use("Studio has more room", LASTS)],
    [
      "the other one ends before its reset too, but later",
      two(),
      {
        work: [ok(0.1, 0.1, NOW - 40 * MINUTE), ok(0.8, 0.1)],
        studio: [ok(0.1, 0.1, NOW - 40 * MINUTE), ok(0.5, 0.1)],
      },
      // 40 percent in the 39 minutes between its checks: the 50 percent left last 48.75 minutes from the last one on.
      use("Studio has more room", `It lasts until ${clock(NOW - MINUTE + 48.75 * MINUTE, NOW)} at this pace`),
    ],
    ["the active one has room", two(), { work: [ok(0.4, 0.5)], studio: [room] }, none],
    ["the active one is the better one", two(), { work: [low], studio: [ok(0.2, 0.9)] }, none],
    ["the same, never chosen automatically", manual, { work: [low], studio: [ok(0.2, 0.9)] }, none],
    [
      "the active one is never chosen automatically and at its limit, so only the other one can be",
      manual,
      { work: [full(NOW + HOUR)], studio: [room] },
      use("Studio has more room", LASTS),
    ],
    [
      "the other one is never chosen automatically",
      two({ accounts: two().accounts.map((a) => (a.name === "studio" ? { ...a, autoSelect: false } : a)) }),
      { work: [full(NOW + HOUR)], studio: [room] },
      none,
    ],
    ["both the same, so only the name would put the other one first", two(), { work: [low], studio: [low] }, none],
    ["the active one is not checked yet", two(), { studio: [room] }, none],
    ["the other one is not checked yet", two(), { work: [low] }, none],
    ["no gateway to check through", two({ gatewayUrl: "" }), { work: [low], studio: [room] }, none],
    [
      "none is active",
      two({ activeAccount: "" }),
      { work: [low], studio: [room] },
      use("Studio has the most room", "No account is active, so new agents get none"),
    ],
  ];
  for (const [what, values, histories, expected] of cases)
    assert.deepEqual(recommendationView(values, status(histories), NOW), expected, what);
  assert.deepEqual(recommendationView(two(), null, NOW), none, "before the status is read");
  assert.deepEqual(recommendationView(settings({ accounts: [], activeAccount: "" }), status({}), NOW), none);
});

test("with a single account nothing is recommended, but that none is active is said", () => {
  const alone = two({ accounts: two().accounts.slice(0, 1) });
  assert.deepEqual(recommendationView(alone, status({ work: [ok(0.2, 0.8)] }), NOW), { kind: "none" });
  const unset = {
    kind: "unset",
    title: "No account is active",
    text: "New agents get none until you press Use on one",
  };
  assert.deepEqual(recommendationView({ ...alone, activeAccount: "" }, status({}), NOW), unset);
  assert.deepEqual(recommendationView(two({ activeAccount: "" }), null, NOW), unset);
});

test("no account to recommend: which one is free first, and that every one is at its limit only where it is", () => {
  const at = (hours: number) => clock(NOW + hours * HOUR, NOW);
  const shown = (histories: ClaudeStatus["histories"]) => recommendationView(two(), status(histories), NOW);
  assert.deepEqual(shown({ work: [full(NOW + 3 * HOUR)], studio: [full(NOW + HOUR)] }), {
    kind: "full",
    title: "Every account is at its limit",
    text: `Studio is free first, at ${at(1)}`,
  });
  assert.deepEqual(shown({ work: [broken], studio: [full(NOW + 2 * HOUR)] }), {
    kind: "full",
    title: "No account can be recommended now",
    text: `Studio is free first, at ${at(2)}`,
  });
  assert.deepEqual(shown({ work: [broken], studio: [broken] }), { kind: "none" }, "the rows say what is wrong");
});

test("an account's row says who uses it, has a pill only where there is something to say, and names its limits short", () => {
  const values = two({ projectAccounts: { p1: "work", p2: "work", p3: "studio" } });
  const [work, studio] = accountRows(values, status({ work: [ok(0.42, 0.61)], studio: [ok(0.1, 0.1)] }), NOW);
  assert.deepEqual([work!.look, work!.uses], [null, "New agents and 2 projects use it"]);
  assert.deepEqual(work!.shown, { tone: "success", word: "Active" });
  assert.deepEqual([studio!.look, studio!.uses, studio!.shown], [null, "1 project uses it", null], "room says nothing");
  assert.deepEqual(
    work!.meters.map((m) => [m.label, m.percent, m.line]),
    [
      ["5 hours", 42, `Resets ${clock(NOW + 2 * HOUR, NOW)}`],
      ["Week", 61, `Resets ${clock(NOW + 3 * DAY, NOW)}`],
    ],
  );
  assert.deepEqual(work!.notes, []);
  assert.equal(work!.kept, null);
  // Not checked asks for nothing, so it takes no pill's place; what is said of the checks waits for the first answer.
  const seen = (now: ClaudeStatus | null) => accountRows(two(), now, NOW).map((row) => [row.shown?.word, row.notes]);
  const why = [{ text: notChecked(true), tone: "warning" }];
  assert.deepEqual(seen(status({})), [
    ["Active", why],
    ["Not checked", why],
  ]);
  assert.deepEqual(seen(null), [
    ["Active", []],
    [undefined, []],
  ]);
  const uses = (patch: Partial<ClaudeSettings>) => accountRows(two(patch), null, NOW).map((row) => row.uses);
  assert.deepEqual(uses({}), ["New agents use it", null], "nobody uses the other one");
  assert.deepEqual(uses({ projectAccounts: { p1: "work", p2: "studio", p3: "studio" } }), [
    "New agents and 1 project use it",
    "2 projects use it",
  ]);
  assert.deepEqual(uses({ activeAccount: "" }), [null, null]);
  assert.equal(usedNote("Studio"), "New agents use Studio. Running ones keep theirs.");
});

test("an account's row at a pace that ends before the reset says when it runs out; Boxes keeps the long names", () => {
  const histories = { work: [ok(0.1, 0.1, NOW - 40 * MINUTE), ok(0.6, 0.1)] };
  const [row] = accountRows(settings(), status(histories), NOW);
  const [card] = accountViews(settings(), status(histories), NOW);
  const ends = card!.meters[0]!.line.replace(/^.+ runs out at /, "");
  assert.deepEqual(row!.meters[0], {
    ...card!.meters[0]!,
    label: "5 hours",
    line: `Runs out ${ends}, resets ${clock(NOW + 2 * HOUR, NOW)}`,
  });
  assert.equal(card!.meters[0]!.label, "5-hour limit");
  assert.match(card!.meters[0]!.line, /^Resets at .+\. At this pace it runs out at /);
  assert.deepEqual(row!.shown, { tone: "warning", word: "Needs a look" }, "the active one too: what to look at wins");
});

test("C10: an account's row shows further windows by their short names, a model at its own limit and what went wrong", () => {
  const others = [
    { key: "7d_oi", used: 0.8, resetsAt: NOW + 4 * DAY },
    { key: "30d", used: 0.2, resetsAt: NOW + 9 * DAY },
  ];
  const refused = { ...ok(1, 0.5), others: [] } as Reading;
  const [row] = accountRows(
    settings(),
    status(
      { work: [{ ...ok(0.15, 0.54), others } as Reading] },
      { models: { work: { "claude-fable-5-2": [refused] } } },
    ),
    NOW,
  );
  assert.deepEqual(
    row!.meters.map((m) => m.label),
    ["5 hours", "Week", "Week (oi)", "30 days"],
  );
  assert.equal(row!.notes.length, 1);
  assert.deepEqual([row!.notes[0]!.tone, row!.notes[0]!.text], ["warning", row!.models[0]]);
  const [failing, resting] = accountRows(settings(), status({ work: [broken], private: [full(NOW + HOUR)] }), NOW);
  assert.deepEqual(failing!.notes, [failing!.notice]);
  assert.deepEqual([failing!.shown, failing!.notes[0]!.tone], [{ tone: "danger", word: "Not working" }, "danger"]);
  assert.deepEqual([resting!.shown, resting!.notes[0]!.tone], [{ tone: "warning", word: "At limit" }, "warning"]);
  // Without a gateway its own section, first on the tab then, says so once.
  assert.deepEqual(
    accountRows(settings({ gatewayUrl: "" }), null, NOW).map((r) => r.notes),
    [[], []],
  );
});

test("a token's end stands in its account's line from 29 days on; at 30 days only the opened row says it", () => {
  const dated = (tokenCreated: string) =>
    accountRows(settings({ accounts: [{ name: "work", label: "", tokenCreated, autoSelect: true }] }), null, NOW)[0]!;
  // NOW is noon on 11 December 2026; a token ends a year after its day began.
  const in30 = dated("2026-01-11");
  assert.equal(in30.look, null);
  assert.match(in30.token.text, /^Token valid until .+ \(30 days\)$/);
  assert.equal(dated("2026-01-10").look, "Token ends in 29 days");
  assert.equal(dated("2025-12-24").look, "Token ends in 12 days");
  assert.equal(dated("2025-12-13").look, "Token ends in 1 day");
  assert.equal(dated("2025-12-12").look, "Token ends in less than a day");
  assert.equal(dated("2025-12-11").look, "Token ended: run claude setup-token");
  assert.equal(dated("").look, null, "no date, no end to warn of");
});

test("agents that keep an account they would no longer get are said on its row", () => {
  const agent = (id: string) => ({ id, account: "work", expected: "studio", projectName: null });
  const kept = (agents: ClaudeStatus["agents"]) => accountRows(two(), status({}, { agents }), NOW).map((r) => r.kept);
  assert.deepEqual(kept([]), [null, null]);
  assert.deepEqual(kept([agent("a")]), ["1 agent still uses Work", null]);
  assert.deepEqual(kept([agent("a"), agent("b")]), ["2 agents still use Work", null]);
});

test("the accounts' head says how old the oldest of their latest checks is, and before the first answer that there is none", () => {
  const line = (histories: ClaudeStatus["histories"] | null, failed = false) =>
    checkedLine(settings(), histories === null ? null : status(histories), failed, NOW);
  const at = (minutes: number) => clock(NOW - minutes * MINUTE, NOW);
  assert.equal(
    line({
      work: [ok(0.1, 0.1, NOW - 20 * MINUTE), ok(0.1, 0.1, NOW - 5 * MINUTE)],
      private: [ok(0, 0, NOW - 9 * MINUTE)],
    }),
    `Checked ${at(9)}`,
  );
  assert.equal(line({}), "Not checked yet");
  assert.equal(line(null), null, "still being read");
  assert.equal(line(null, true), "Not read yet", "it can be asked again");
  // Why the last answer failed is a row of its own under the head, which has no room for it on a phone.
  assert.equal(line({ work: [broken] }, true), `Checked ${at(1)}`);
});

test("a press on Check Again that got no answer is said only until the usage was read again", () => {
  const press = { text: "The host is not connected", at: NOW };
  const read = (answeredAt: number, error: string | null = null) => usageProblem(press, { answeredAt, error });
  assert.equal(read(NOW - MINUTE), press.text);
  assert.equal(read(0), press.text, "nothing was read at all");
  assert.equal(read(NOW + MINUTE), null, "the read of each minute answered since");
  assert.equal(read(NOW + MINUTE, "Request timed out"), "Request timed out", "a read by itself failed after that");
  assert.equal(usageProblem(null, { answeredAt: NOW, error: null }), null);
  assert.equal(usageProblem(null, { answeredAt: 0, error: "Request timed out" }), "Request timed out");
});

test("what is typed for an account or the gateway changes only the values that differ, and says which", () => {
  const account = { name: "work", label: "Work", tokenCreated: "2026-01-11", autoSelect: true };
  assert.deepEqual(accountEdit(account, {}), { change: {}, unsaved: null, problems: { tokenCreated: null } });
  assert.deepEqual(accountEdit(account, { label: " Work ", tokenCreated: "2026-01-11" }).change, {}, "typed back");
  assert.deepEqual(accountEdit(account, { label: " Home " }), {
    change: { label: "Home" },
    unsaved: "Display name",
    problems: { tokenCreated: null },
  });
  // Cut to what is stored, it ends without a space too, so once saved nothing typed is left over.
  const long = `${"a".repeat(63)} and more`;
  const cut = accountEdit(account, { label: long }).change.label!;
  assert.equal(cut, "a".repeat(63));
  assert.equal(accountEdit({ ...account, label: cut }, { label: long }).unsaved, null);
  const wrong = accountEdit(account, { label: "", tokenCreated: "2026-13-01" });
  assert.equal(wrong.unsaved, "Display name, Token made on");
  assert.equal(wrong.problems.tokenCreated, "Not a date");
  for (const date of ["2026-02-31", "2026-02-29", "2026-04-31"])
    assert.equal(accountEdit(account, { tokenCreated: date }).problems.tokenCreated, "Not a date", date);
  assert.equal(accountEdit(account, { tokenCreated: "2028-02-29" }).problems.tokenCreated, null);
  // One saved before stays readable, so the settings stay valid and the account's name can still be changed.
  const saved = claudeAccountSchema.parse({ ...account, tokenCreated: "2026-02-31" });
  assert.equal(accountEdit(saved, { label: "Home" }).problems.tokenCreated, null);
  assert.deepEqual(accountEdit(account, { tokenCreated: "" }).change, { tokenCreated: "" }, "the date can go");

  assert.deepEqual(gatewayEdit(settings(), {}), {
    change: {},
    unsaved: null,
    problems: { gatewayUrl: null, providers: null },
  });
  const typed = gatewayEdit(settings(), { gatewayUrl: "http://gateway.example.com", providers: "claude, acme ,," });
  assert.deepEqual(typed.change, { gatewayUrl: "http://gateway.example.com", providers: ["claude", "acme"] });
  assert.equal(typed.unsaved, "Gateway address, Agent providers");
  assert.equal(typed.problems.gatewayUrl, "Put {account} once where the account's name goes");
  assert.equal(gatewayEdit(settings(), { providers: " , " }).problems.providers, "At least one provider");
});

test("typed texts of an account go once they change nothing: saved, typed back, or their account is gone", () => {
  const { accounts } = two();
  assert.equal(typedDone(accounts, {}), undefined);
  assert.equal(typedDone(accounts, { studio: { label: "Office" } }), undefined, "still to be saved");
  assert.equal(typedDone(accounts, { studio: { label: " Studio " } }), "studio", "saved, or typed back");
  assert.equal(typedDone(accounts, { studio: {} }), "studio", "discarded");
  assert.equal(typedDone(accounts.slice(0, 1), { studio: { label: "Office" } }), "studio", "removed meanwhile");
  assert.equal(typedDone(accounts, { work: { label: "Home" }, spare: { label: "Spare" } }), "spare");
});

test("the gateway stands first while its address is missing or not usable, else last, in one line", () => {
  for (const gatewayUrl of ["", "http://gateway.example.com/no-placeholder"]) {
    const { first, notice } = gatewayView(settings({ gatewayUrl }));
    // It says for all accounts why none is checked, which their rows leave out then.
    assert.deepEqual([first, notice], [true, "No account is checked without a valid address."], gatewayUrl);
  }
  assert.equal(gatewayView(settings({ gatewayUrl: "", accounts: [], activeAccount: "" })).notice, null);
  assert.deepEqual(gatewayView(settings()), {
    first: false,
    title: GATEWAY,
    line: "Usage is checked every 10 minutes",
    notice: null,
  });
  assert.equal(
    gatewayView(settings({ probe: false })).line,
    "Usage is checked when you ask for it, and as agents open or reach a limit",
  );
  assert.equal(
    gatewayView(settings({ accounts: [], activeAccount: "" })).line,
    "Nothing to check before you add an account",
  );
});

test("16 projects, one with an account of its own, are two rows, and opened every one can be set", () => {
  const projects = Array.from({ length: 16 }, (_, i) => ({ id: `p${i}`, title: `Project ${i}` }));
  const values = two({ projectAccounts: { p3: "studio" } });
  const { own, rest } = projectRows(values, null, projects, NOW);
  assert.deepEqual(own, [{ project: projects[3], line: { text: "Always Studio" }, back: null }]);
  assert.deepEqual([rest!.title, rest!.line], ["15 other projects", "Follow the active account"]);
  const shown = [...own.map((row) => row.project), ...rest!.projects].map((p) => p.id);
  assert.deepEqual(shown.sort(), projects.map((p) => p.id).sort(), "each of them once");
  // Each opens the choice of its account, also those behind the one row of the rest: its sheet at that row.
  const screen = printed(functionIn("client/claude-screen.tsx", "Projects"));
  assert.match(screen, /go: \(\) => sheet\.open\(id, "account"\)/);
  assert.equal(screen.match(/rowOf\(project\)|map\(rowOf\)/g)?.length, 2);
  assert.equal(jsxIn(functionIn("client/project-sheet.tsx", "Sheet"), "ProjectAccount").length, 1);
  assert.equal(jsxIn(functionIn("client/project-account.tsx", "ProjectAccount"), "SettingsSelect").length, 1);

  const rows = (count: number, projectAccounts: Record<string, string>) =>
    projectRows(two({ projectAccounts }), null, projects.slice(0, count), NOW);
  assert.deepEqual([rows(3, {}).own, rows(3, {}).rest!.title], [[], "3 projects"], "no other ones beside them");
  assert.deepEqual(
    [rows(2, { p0: "work" }).rest!.title, rows(2, { p0: "work" }).rest!.line],
    ["1 other project", "Follows the active account"],
  );
  assert.equal(rows(1, { p0: "work" }).rest, null);
  assert.deepEqual(rows(0, {}), { own: [], none: null, rest: null });
  // Another app can have removed the account just before this one chose it: Boxes says none of its agents gets one.
  assert.deepEqual(rows(1, { p0: "gone" }).own[0]!.line, {
    look: "Its account isn't in the list, so new agents get none",
  });
});

/**
 * What a screen writes itself as a `title`, `label`, `hint` or `text`, each with its key; what a template puts in is
 * left out. A `text` beside a `tone` is a note's (`RowNote`).
 */
function written(file: string): [string, string][] {
  const source = parseSource(file, readFileSync(join(ROOT, file), "utf8"));
  return nodesIn(source).flatMap((n): [string, string][] => {
    if (!(ts.isJsxAttribute(n) || ts.isPropertyAssignment(n)) || n.initializer === undefined) return [];
    const name = propertyName(n.name) ?? "";
    if (!/^(title|label|hint|text)$/.test(name)) return [];
    const beside = ts.isPropertyAssignment(n) ? n.parent.properties.map((p) => p.name?.getText()) : [];
    const key = beside.includes("tone") ? "note" : name;
    return textsOf(n.initializer).map((text): [string, string] => [key, text]);
  });
}

/** The texts an expression can stand for as it is written: on both sides of a choice, in parentheses or braces. */
function textsOf(node: ts.Node): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node))
    return [[node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.text).join("")];
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(textsOf);
  if (ts.isBinaryExpression(node)) return [node.left, node.right].flatMap(textsOf);
  if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node))
    return node.expression === undefined ? [] : textsOf(node.expression);
  return [];
}

test("L27: a row of the Claude accounts tab and of the workspace panel is short: its title has at most 40 characters, its quiet line at most 80; one sentence stands without its full stop, two each with it", () => {
  const drawn = ({ look, text }: { look?: string | null; text?: string | null }) =>
    [look, text].filter((part) => part).join(" · ");
  const titles: string[] = [ADD_ROW, ...Object.values(FIELDS)];
  const lines: string[] = [FIRST_ACCOUNT];
  const notes: string[] = [usedNote("a")];
  // Names someone gave are left out: an account is called by one letter here.
  const accounts = (tokenCreated: string) =>
    ["a", "b"].map((name) => ({ name, label: "", tokenCreated, autoSelect: true }));
  const histories: ClaudeStatus["histories"][] = [
    {},
    { a: [ok(0.2, 0.2)], b: [ok(0.1, 0.1)] },
    { a: [ok(0.1, 0.1, NOW - 40 * MINUTE), ok(0.9, 0.1)], b: [ok(0.1, 0.1, NOW - 40 * MINUTE), ok(0.4, 0.1)] },
    { a: [full(NOW + 30 * HOUR)], b: [ok(0.1, 0.1)] },
    { a: [full(NOW + 30 * HOUR)], b: [full(NOW + 30 * HOUR)] },
    { a: [broken], b: [full(NOW + 30 * HOUR)] },
  ];
  const agents = Array.from({ length: 1000 }, (_, i) => ({
    id: `${i}`,
    account: "a",
    expected: "b",
    projectName: null,
  }));
  for (const tokenCreated of ["", "2025-12-01", "2025-12-12", "2025-12-24", "2026-06-01"])
    for (const activeAccount of ["a", ""])
      for (const of of [0, 1, MAX_PROJECTS]) {
        const projectAccounts = Object.fromEntries(Array.from({ length: of }, (_, i) => [`p${i}`, "a"]));
        const values = settings({ accounts: accounts(tokenCreated), activeAccount, projectAccounts });
        for (const history of histories) {
          const now = status(history, { agents });
          for (const row of accountRows(values, now, NOW)) {
            lines.push(drawn({ look: row.look, text: row.uses }), row.token.text, ...row.meters.map((m) => m.line));
            if (row.kept !== null) titles.push(row.kept);
          }
          const advice = recommendationView(values, now, NOW);
          if (advice.kind !== "none") {
            titles.push(advice.title);
            lines.push(advice.text);
          }
          lines.push(checkedLine(values, now, false, NOW)!, checkedLine(values, null, true, NOW)!);
        }
        const projects = Array.from({ length: 16 }, (_, i) => ({ id: `p${i}`, title: "" }));
        const { own, rest } = projectRows(values, null, projects.slice(0, of === 1 ? 2 : 16), NOW);
        lines.push(...own.map((row) => drawn(row.line)), ...(rest === null ? [] : [rest.line]));
        if (rest !== null) titles.push(rest.title);
      }
  for (const patch of [{}, { probe: false }, { accounts: [], activeAccount: "" }])
    lines.push(gatewayView(settings(patch)).line);
  notes.push(gatewayView(settings({ gatewayUrl: "" })).notice!);
  lines.push(drawn(projectRows(settings({ projectAccounts: { p0: "gone" } }), null, [{ id: "p0" }], NOW).own[0]!.line));

  const at = "2026-12-11T09:00:00.000Z";
  const project: ProjectStatus = {
    projectId: "p",
    assigned: ["x"],
    usable: ["x"],
    dropped: [],
    conflicts: [],
    session: { createdAt: at, expiresAt: at, services: Array.from({ length: 100 }, () => "x") },
    liveSessions: 1,
    lastError: null,
    restartNeeded: null,
    behind: null,
    untrusted: false,
    working: null,
  };
  // As the daemon writes them: sentences of any length, which have no room in a quiet line.
  const conflicts = [
    describeConflict({ a: "x", b: "y", keys: ["git.example.com:443"] }),
    describeLeftOut({ service: "x", bundle: "y", with: "z", keys: ["git.example.com:443", "api.example.com:443"] }),
  ];
  const message = `Conflicting services: ${conflicts[0]!}`;
  const states: Known<ProjectStatus>[] = [
    { state: "reading" },
    { state: "failed", error: "The plugin did not answer" },
    ...[
      project,
      { ...project, assigned: [], session: null },
      { ...project, session: null, lastError: { message, at } },
      { ...project, lastError: { message: "Infisical answers 403", at } },
      { ...project, liveSessions: 2, dropped: ["x"], conflicts },
      { ...project, liveSessions: 100, session: { ...project.session!, expiresAt: null }, dropped: ["x", "y"] },
      { ...project, restartNeeded: { agents: 1, waiting: 0, terminals: 1, reason: "" } },
      { ...project, restartNeeded: { agents: 100, waiting: 100, terminals: 0, reason: "" } },
      { ...project, restartNeeded: { agents: 100, waiting: 0, terminals: 0, reason: "" } },
      { ...project, restartNeeded: { agents: 0, waiting: 0, terminals: 100, reason: "" } },
      { ...project, behind: { agents: 1, terminals: 1, services: ["x"] } },
      { ...project, behind: { agents: 100, terminals: 0, services: ["x", "y"] } },
    ].map((value) => ({ state: "read", value }) as const),
  ];
  const problems = connectionProblems(DEFAULT_SETTINGS);
  assert.ok(problems.length > 1);
  for (const answer of states)
    for (const untrusted of [false, true])
      for (const { title, line, notice } of panelRows(answer, untrusted, problems)) {
        titles.push(title);
        lines.push(drawn(line));
        if (notice) notes.push(notice.text);
      }

  for (const files of [["client/claude-screen.tsx"], ["client/panel.tsx", "client/session-in-use.ts"]]) {
    const own = files.flatMap(written);
    assert.ok(own.length > 9, `${files.join(", ")}: ${own.length}`);
    for (const [key, text] of own) (key === "note" ? notes : /^(title|label)$/.test(key) ? titles : lines).push(text);
  }
  assert.deepEqual(
    [...new Set(titles)].filter((title) => title.length > 40),
    [],
  );
  assert.deepEqual(
    [...new Set(lines)].filter((line) => line.length > 80),
    [],
  );
  assert.deepEqual(
    [...new Set(lines)].filter((line) => /\.$/.test(line) !== /[.!?] /.test(line)),
    [],
  );
  // What became of a press is said in whole sentences.
  assert.ok(notes.length > 5, String(notes.length));
  assert.deepEqual(
    notes.filter((note) => !note.endsWith(".")),
    [],
  );
});

test("L27: the overview's row for the Claude accounts is short: a quiet line of at most 80 characters; one sentence stands without its full stop, two each with it", () => {
  // Names someone gave are left out: an account is called by one letter here.
  const accounts = Array.from({ length: MAX_ACCOUNTS }, (_, i) => ({
    name: String.fromCharCode(97 + i),
    label: "",
    tokenCreated: "",
    autoSelect: true,
  }));
  const latest: (Reading | null)[] = [
    null,
    ok(0.1, 0.1),
    ok(0.1, 0.9),
    full(NOW + 30 * HOUR),
    ...CHECK_ERRORS.map((error): Reading => ({ at: NOW - MINUTE, kind: "error", error, status: 500, retryAt: null })),
  ];
  const lines = latest.flatMap((reading) =>
    ["a", ""].flatMap((activeAccount) =>
      [true, false].flatMap((autoSwitch) =>
        [0, 1, 100].map((waits) => {
          const waiting = Array.from({ length: waits }, (_, i) => ({
            agentId: `${i}`,
            projectName: null,
            from: "a",
            since: NOW,
          }));
          const now = status(reading === null ? {} : { a: [reading] }, { waiting });
          return tileOf(settings({ accounts, activeAccount, autoSwitch }), now, NOW).line;
        }),
      ),
    ),
  );
  lines.push(tileOf(settings({ accounts: [], activeAccount: "" }), null, NOW).line);
  assert.ok(new Set(lines).size > 20, String(new Set(lines).size));
  for (const line of new Set(lines)) {
    const sentences = line.split(/(?<=[.!?]) /).length;
    assert.ok(line.length <= 80 && sentences <= 2, `${line.length}: ${line}`);
    assert.equal(line.endsWith("."), sentences === 2, line);
  }
});

test("L27: a dialog of the Claude accounts tab says what happens in at most two sentences; what stays stands under them", () => {
  const sentences = (texts: readonly string[]) => texts.join(" ").split(/(?<=[.!?]) /).length;
  const own: Record<string, string>[] = [
    {},
    { p1: "work" },
    { p1: "work", p2: "private" },
    { p1: "private", p2: "private", p3: "work" },
  ];
  const dialogs = ["", "work", "private"].flatMap((activeAccount) =>
    own.flatMap((projectAccounts) =>
      ["work", "private"].map((name) => removeAccountDialog(settings({ activeAccount, projectAccounts }), name)),
    ),
  );
  for (const { title, text } of [...dialogs, RESET_ACCOUNTS])
    assert.ok(sentences(text) <= 2, `${title} ${text.join(" ")}`);
  assert.deepEqual(RESET_ACCOUNTS.items, ["The Agent Vault settings stay."]);
});

test("Remove asks first and says who loses the account: its projects go back to the active one, and without an active one new agents get none", () => {
  const list = settings({
    accounts: [
      { name: "work", label: "Work", tokenCreated: "", autoSelect: true },
      { name: "studio", label: "Studio", tokenCreated: "", autoSelect: true },
    ],
    projectAccounts: { p1: "studio" },
  });
  const KEEP = "Running agents keep it until they start again.";
  assert.deepEqual(removeAccountDialog(list, "studio"), {
    open: "Remove Account…",
    title: "Remove “Studio”?",
    text: ["1 project goes back to the active account, Work.", KEEP],
    items: [],
    confirm: "Remove Account",
    working: "Removing…",
  });
  const text = (patch: Partial<ClaudeSettings>, name: string) => {
    const lines = removeAccountDialog({ ...list, ...patch }, name).text;
    assert.equal(lines.at(-1), KEEP);
    return lines.slice(0, -1);
  };
  const two = { p1: "studio", p2: "studio", p3: "work" };
  assert.deepEqual(text({ projectAccounts: two }, "studio"), ["2 projects go back to the active account, Work."]);
  assert.deepEqual(text({ projectAccounts: {} }, "studio"), []);
  // Without an active account nothing is promised that would not come.
  assert.deepEqual(text({ activeAccount: "", projectAccounts: two }, "studio"), [
    "2 projects then get no account from the plugin, as none is active.",
  ]);
  const NONE = "New agents get no account from the plugin until you choose another one";
  assert.deepEqual(text({ projectAccounts: {} }, "work"), [`${NONE}.`]);
  assert.deepEqual(text({ projectAccounts: { p1: "work" } }, "work"), [
    `${NONE}, also in the project that uses this one.`,
  ]);
  assert.deepEqual(text({ projectAccounts: { p1: "work", p2: "work" } }, "work"), [
    `${NONE}, also in the 2 projects that use this one.`,
  ]);
  // A project with another account of its own keeps it, so "no account" is not said of it: a line under the two sentences.
  const stays = (projectAccounts: Record<string, string>) =>
    removeAccountDialog({ ...list, projectAccounts }, "work").items;
  const some = { p1: "work", p2: "studio" };
  assert.deepEqual(text({ projectAccounts: some }, "work"), [`${NONE}, also in the project that uses this one.`]);
  assert.deepEqual(stays(some), ["The project with another account of its own keeps that one."]);
  assert.deepEqual(text({ projectAccounts: { p1: "studio", p2: "studio" } }, "work"), [`${NONE}.`]);
  assert.deepEqual(stays({ p1: "studio", p2: "studio" }), [
    "The 2 projects with another account of their own keep that one.",
  ]);
  assert.deepEqual(stays({ p1: "work" }), []);
});

test("Remove says that a project moved at a limit stays on its account, and counts it among those that lose theirs no more", () => {
  const accounts = ["work", "private", "studio"].map((name) => ({ ...settings().accounts[0]!, name, label: "" }));
  const base = settings({ accounts, activeAccount: "work" });
  const place = (projectId: string | null, order: string[], fixed: boolean) => ({
    ...{ projectId, account: "private", from: order[0]!, at: NOW, order, own: false, fixed },
  });
  const STAYS = "What was moved off it at a limit stays on the account it is on.";
  const of = (patch: Partial<ClaudeSettings>, name: string, places: ReturnType<typeof place>[]) => {
    const { text, items } = removeAccountDialog({ ...base, ...patch }, name, { places });
    return [text.slice(0, -1), items];
  };
  const NONE = "New agents get no account from the plugin until you choose another one";
  // The active one, with no order set: a project that follows it, and the agents without a project.
  assert.deepEqual(of({}, "work", [place("p", ["work"], false)]), [[`${NONE}.`], [STAYS]]);
  assert.deepEqual(of({}, "work", [place(null, ["work"], false)]), [[`${NONE}.`], [STAYS]]);
  // A project's own.
  const own = { projectAccounts: { p: "studio", q: "studio" } };
  const moved = [place("p", ["studio"], true)];
  assert.deepEqual(of(own, "studio", moved), [["1 project goes back to the active account, work."], [STAYS]]);
  assert.deepEqual(of({ projectAccounts: { p: "studio" } }, "studio", moved), [[], [STAYS]]);
  // The next in the order.
  const order = { accountOrder: ["studio", "private"] };
  const all = [place("p", ["work", "studio", "private"], false)];
  assert.deepEqual(of(order, "work", all), [["New agents then get studio, the next in the order."], [STAYS]]);
  // Nothing of it where the move ends: with the account it is on, or when it is over already.
  assert.deepEqual(of({}, "private", [place("p", ["work"], false)]), [[], []]);
  assert.deepEqual(of({}, "work", [place("p", ["studio"], false)]), [[`${NONE}.`], []]);
  // Nor of a project whose move has nothing to do with the account.
  assert.deepEqual(of({}, "studio", [place("p", ["work"], false)]), [[], []]);
});

test("a switch line names the agent's project and the accounts, and says when the agent could not be told to go on", () => {
  const event = {
    at: NOW,
    agentId: "agent-1234567890",
    projectName: "Demo",
    from: "work",
    to: "private",
    reason: "limit" as const,
    continued: false,
  };
  const line = switchLine(settings(), event, NOW);
  assert.match(line, /An agent in Demo moved from Work to private at the limit\./);
  assert.match(line, /couldn't be told to go on/);
  assert.match(
    switchLine(settings(), { ...event, projectName: null, reason: "open", continued: null }, NOW),
    /Agent agent-12 opened with private, as Work was at its limit\./,
  );
  assert.match(
    switchLine(settings(), { ...event, failed: "token-rejected", continued: true }, NOW),
    /An agent in Demo moved from Work to private, as the check of Work failed \(token no longer works\)\. It went on\./,
  );
});

test("the tab lists the last five switches, the newest first, as the daemon hands them out", () => {
  // The daemon answers the newest first, twenty at most (`status` in server/claude-accounts.ts).
  const switches = Array.from({ length: 7 }, (_, i): SwitchEvent => ({
    at: NOW - i * HOUR,
    agentId: `agent-${7 - i}`,
    projectName: null,
    from: "work",
    to: "private",
    reason: "limit",
    continued: true,
  }));
  assert.deepEqual(
    lastSwitches(status({}, { switches })).map((event) => event.agentId),
    ["agent-7", "agent-6", "agent-5", "agent-4", "agent-3"],
  );
  assert.deepEqual(lastSwitches(status({}, { switches: switches.slice(0, 2) })).length, 2);
  assert.deepEqual(lastSwitches(null), []);
  const shown = lastSwitches(status({}, { switches })).length;
  assert.ok(AT_THE_LIMIT_INFO.some((text) => text.includes(`The last ${shown} moves are listed here.`)));
});

test("F23: the overview's one Claude row: no accounts is muted; a problem shows first, then agents that wait", () => {
  assert.deepEqual(tileOf(settings({ accounts: [], activeAccount: "" }), null, NOW).pill, "Not set up");
  const failed: Reading = { at: NOW - MINUTE, kind: "error", error: "token-rejected", status: 401, retryAt: null };
  const waiting = [{ agentId: "agent-1234567890", projectName: "Demo", from: "work", since: NOW - HOUR }];
  const problem = tileOf(
    settings({ autoSwitch: true }),
    status({ work: [ok(0.1, 0.1)], private: [failed] }, { waiting }),
    NOW,
  );
  assert.deepEqual([problem.tone, problem.pill], ["danger", "Not working"]);
  assert.equal(problem.line, "private: token no longer works. New agents get Work.");
  const calm = tileOf(settings(), status({ work: [ok(0.1, 0.1)], private: [ok(0.2, 0.2)] }), NOW);
  assert.equal(calm.pill, null);
  // The active account's own word on its tab, never Working above it (one thing has one verdict), and why.
  const low = tileOf(settings(), status({ work: [ok(0.1, 0.99)], private: [ok(0.2, 0.2)] }), NOW);
  assert.deepEqual([low.tone, low.pill], ["warning", "Needs a look"]);
  assert.equal(low.line, "New agents get Work, which is running low. 2 of 2 accounts have room.");
  // While none is checked nothing is known of their room.
  for (const none of [status({}), null]) {
    const { line, tone, pill } = tileOf(settings(), none, NOW);
    assert.deepEqual([line, tone, pill], ["New agents get Work. No account is checked.", "muted", "Not checked"]);
  }
});

test("accounts with none active: the overview's Claude row asks for a look, never says Working", () => {
  const room = { work: [ok(0.1, 0.1)], private: [ok(0.2, 0.2)] };
  const waiting = [{ agentId: "agent-1", projectName: null, from: "work", since: NOW - HOUR }];
  const cases: [string, ClaudeStatus][] = [
    ["each has room", status(room)],
    ["none is checked", status({})],
    // It would get no account to go on with, so that it waits is not the news.
    ["an agent waits", status(room, { waiting })],
  ];
  for (const [what, now] of cases) {
    const tile = tileOf(settings({ activeAccount: "", autoSwitch: true }), now, NOW);
    assert.deepEqual([tile.tone, tile.pill], ["warning", "Needs a look"], what);
    assert.match(tile.line, /^New agents get no account from the plugin\. /, what);
  }
});

test("waiting agents: each one's line, and the overview's Claude row says how many wait", () => {
  const waiting = [{ agentId: "agent-1234567890", projectName: "Demo", from: "work", since: NOW - HOUR }];
  const on = settings({ autoSwitch: true });
  assert.match(
    waitingLine(on, waiting[0]!, NOW),
    /^An agent in Demo has waited since .+, when Work was at its limit and every other account too\. It goes on by itself once an account has room\.$/,
  );
  const tile = (values: ClaudeSettings, agents = waiting) =>
    tileOf(values, status({ work: [ok(0.1, 0.1)], private: [ok(0.2, 0.2)] }, { waiting: agents }), NOW);
  assert.deepEqual([tile(on).tone, tile(on).pill], ["warning", "At limit"]);
  assert.equal(tile(on).line, "1 agent waits. It goes on by itself once an account has room.");
  // C7: it goes on by itself only while automatic switching is on, and only with an account it would get.
  const off = settings({ autoSwitch: false });
  assert.match(waitingLine(off, waiting[0]!, NOW), / It goes on once automatic switching is on again\.$/);
  assert.equal(tile(off).line, "1 agent waits. It goes on once automatic switching is on again.");
  assert.deepEqual([tile(off).tone, tile(off).pill], ["warning", "Needs a look"], "someone has to switch it on");
  assert.equal(
    tile(off, [...waiting, ...waiting]).line,
    "2 agents wait. Each goes on once automatic switching is on again.",
  );
  const none = settings({ autoSwitch: true, activeAccount: "" });
  assert.match(waitingLine(none, waiting[0]!, NOW), / It goes on by itself once it has an account with room\.$/);
  // C17: nor does it while no account can be checked for room.
  for (const gatewayUrl of ["", "http://no-place-for-the-account.example.com"]) {
    const unset = settings({ autoSwitch: true, gatewayUrl });
    assert.match(waitingLine(unset, waiting[0]!, NOW), / It goes on once a valid gateway address is set\.$/);
    assert.equal(tile(unset).line, "1 agent waits. It goes on once a valid gateway address is set.");
    assert.deepEqual([tile(unset).tone, tile(unset).pill], ["warning", "Needs a look"], "someone has to set it");
    assert.equal(
      tile(settings({ autoSwitch: false, gatewayUrl })).line,
      "1 agent waits. It goes on once a valid gateway address is set and automatic switching is on again.",
    );
  }
});

test("C10: further windows show as meters, and a model at its own limit as a line of its own", () => {
  const reading = ok(0.15, 0.54);
  const withOther =
    reading.kind === "ok" ? { ...reading, others: [{ key: "7d_oi", used: 0.8, resetsAt: NOW + 4 * DAY }] } : reading;
  const refused = {
    ...ok(0.15, 0.54),
    rejected: true,
    others: [{ key: "7d_oi", used: 1, resetsAt: NOW + 4 * DAY, rejected: true as const }],
  };
  const [work] = accountViews(
    settings(),
    status(
      { work: [withOther] },
      { models: { work: { "claude-fable-5-2": [refused], "claude-opus-5-5": [ok(0.15, 0.54)] } } },
    ),
    NOW,
  );
  assert.deepEqual(
    work!.meters.map((m) => [m.label, m.percent]),
    [
      ["5-hour limit", 15],
      ["Weekly limit", 54],
      ["Weekly limit (oi)", 80],
    ],
  );
  assert.equal(work!.models.length, 1, "only a model at its limit");
  assert.match(
    work!.models[0]!,
    /^claude-fable-5-2: at its limit here, free again at .+\. Agents with other models still have room\.$/,
  );
});

test("C10: a model at its own limit says other models have room only while the general check finds room", () => {
  const refused = {
    ...ok(0.15, 0.54),
    rejected: true,
    others: [{ key: "7d_oi", used: 1, resetsAt: NOW + 4 * DAY, rejected: true as const }],
  };
  const models = { work: { "claude-fable-5-2": [refused] } };
  const failed: Reading = { at: NOW - MINUTE, kind: "error", error: "anthropic", status: 529, retryAt: null };
  // The general check is 40 minutes old, or its newest one failed: it says nothing of other models.
  for (const history of [[ok(0.15, 0.54, NOW - 40 * MINUTE)], [ok(0.15, 0.54, NOW - 40 * MINUTE), failed]]) {
    const [work] = accountViews(settings(), status({ work: history }, { models }), NOW);
    assert.notEqual(work!.standing, "room");
    assert.equal(work!.models.length, 1, "the model's limit still shows");
    assert.match(work!.models[0]!, /^claude-fable-5-2: at its limit here, free again at [^.]+\.$/);
    assert.doesNotMatch(work!.models[0]!, /other models/);
  }
  const [fresh] = accountViews(settings(), status({ work: [ok(0.15, 0.54)] }, { models }), NOW);
  assert.match(
    fresh!.models[0]!,
    /^claude-fable-5-2: at its limit here, free again at [^.]+\. Agents with other models still have room\.$/,
  );
});

test("every text about the next check goes by the timer: in 10 minutes while it is on, when asked for and as agents open or reach a limit while it is off", () => {
  // Every failed check, a limit with a failed check after it, and no check at all.
  const cardText = (card: ReturnType<typeof usageReport>) => (card.status === "error" ? card.error : "");
  const failed = CHECK_ERRORS.map((error) => ({ at: NOW, kind: "error", error, status: 529, retryAt: null }) as const);
  const histories: Reading[][] = [[], ...failed.map((reading) => [reading]), [ok(1, 0.5, NOW - MINUTE), failed[0]!]];
  for (const probe of [true, false]) {
    const values = settings({ probe });
    const [work] = values.accounts;
    const texts = [
      ...accountsInfo(probe),
      gatewayView(values).line,
      ...histories.flatMap((history) => [
        ...accountRows(values, status({ work: history }), NOW)[0]!.notes.map((note) => note.text),
        cardText(usageReport(work!, { active: true, timed: probe }, history, NOW)),
      ]),
    ];
    const timed = texts.filter((text) => /10 minutes/.test(text));
    // On the tab and on Paseo's card alike: no check yet, and Claude's or the gateway's own error.
    if (probe) assert.equal(timed.length, 2 + 2 * 3);
    else assert.deepEqual(timed, []);
    assert.equal(texts.filter((text) => /press Check Again/.test(text)).length, probe ? 0 : 2 * 3);
    // Paseo's usage list asks for its numbers, but the check of the last 10 minutes answers it.
    assert.ok(!texts.some((text) => /usage list/.test(text)));
    // With the timer off too, an agent's open, its failed turn and its wait check an account (`check` in the server).
    assert.equal(texts.filter((text) => /and as agents open or reach a limit/.test(text)).length, probe ? 0 : 2);
  }
});

test("the tab says how often an agent is moved at most by the pause the move decision keeps", () => {
  assert.equal(
    NOT_MOVED_BACK,
    `An agent moved off an account isn't moved back to it for ${SWITCH_COOLDOWN_MS / MINUTE} minutes.`,
  );
  assert.ok(AT_THE_LIMIT_INFO.some((text) => text.includes(NOT_MOVED_BACK)));
});

/**
 * The sizes of the tab's lists: n checks and n models checked per account, n agents, switches and waiting agents.
 * They start at 100, where linear work takes a few milliseconds, and the next is thirty times that: a walk over the
 * general checks per model checked took 2 seconds at 1000, only 1.7 times its bound at tenfold, and is stopped at its
 * deadline at 3000 rather than timed for minutes at 10000.
 */
const TAB_SIZES = [100, 3_000, 10_000];

/** The sizes of the switch log and the waiting agents, a line for each: linear work took 7, 23 and 62 ms. */
const LINE_SIZES = [1_000, 3_000, 10_000];

/**
 * The accounts at their cap, each its own project's account up to the cap of projects, the gateway set. The accounts
 * do not grow with the other lists: they stay at `MAX_ACCOUNTS`, the schema's bound for the class
 * (`docs/classes/more-than-linear-work.md`), which the tab's walks over the accounts rely on (a card counts its
 * agents and projects by a walk over all of them, a line finds its accounts' labels by a walk over the accounts).
 */
function fullSettings(): ClaudeSettings {
  const accounts = Array.from({ length: MAX_ACCOUNTS }, (_, i) => ({
    name: `account${i}`,
    label: i % 2 === 0 ? `Account ${i}` : "",
    tokenCreated: "",
    autoSelect: true,
  }));
  const projectAccounts = Object.fromEntries(
    Array.from({ length: MAX_PROJECTS }, (_, i) => [`project-${i}`, `account${i % MAX_ACCOUNTS}`]),
  );
  return settings({ accounts, activeAccount: "account0", projectAccounts, autoSwitch: true });
}

/**
 * A status with each list the RPC does not cap at `n`: per account n checks over the last hour, n models with one check
 * each, every second one at its own limit, and one model more with n checks, the last at its limit.
 *
 * Input shapes (docs/classes/more-than-linear-work.md): every list grows with `n` (checks, models, the checks of one
 * model, agents, switches, waiting agents); the accounts and projects stand at their caps, which the settings' schema
 * holds. The hit at the end: the model with n checks finds its limit in its last. Shared keys: each account is the
 * account of many agents, switches and waiting agents. Duplicates and chains do not apply: the status is records by
 * account and model, which hold a key once, and no entry refers to another.
 */
function longStatus(accounts: readonly string[], n: number): ClaudeStatus {
  const history = Array.from({ length: n }, (_, i) =>
    ok(0.2 + (0.5 * i) / n, 0.3, NOW - HOUR + Math.floor((HOUR * i) / n)),
  );
  const atLimit: Reading = {
    at: NOW - MINUTE,
    kind: "ok",
    fiveHour: { used: 1, resetsAt: NOW + HOUR },
    week: null,
    rejected: true,
  };
  const models = Object.fromEntries([
    ...Array.from({ length: n }, (_, i) => [`claude-model-${i}`, [i % 2 === 0 ? atLimit : ok(0.1, 0.1)]]),
    ["claude-model-many-checks", [...history, atLimit]],
  ]);
  const name = (i: number) => accounts[i % accounts.length]!;
  return status(Object.fromEntries(accounts.map((a) => [a, history])), {
    models: Object.fromEntries(accounts.map((a) => [a, models])),
    agents: Array.from({ length: n }, (_, i) => ({
      id: `agent-${i}`,
      account: name(i),
      expected: name(i + 1),
      projectName: `Project ${i}`,
    })),
    switches: Array.from({ length: n }, (_, i): SwitchEvent => ({
      at: NOW - i,
      agentId: `agent-${i}`,
      projectName: i % 2 === 0 ? `Project ${i}` : null,
      from: name(i),
      to: name(i + 1),
      reason: i % 3 === 0 ? "open" : "limit",
      continued: i % 3 === 1,
    })),
    waiting: Array.from({ length: n }, (_, i) => ({
      agentId: `agent-${i}`,
      projectName: i % 2 === 0 ? `Project ${i}` : null,
      from: name(i),
      since: NOW - i,
    })),
    places: Array.from({ length: n }, (_, i) => ({
      projectId: `project-${i}`,
      account: name(i + 1),
      from: name(i),
      at: NOW - i,
      order: [],
      own: false,
      fixed: false,
    })),
  });
}

test("C13: the Claude tab's rows, recommendation, account choices and overview tiles at the schema's limits are made in linear time: 100, 3000 and 10000 checks, models checked, agents, switches and waiting agents, with the accounts and projects at their caps", () => {
  const values = fullSettings();
  const names = values.accounts.map((a) => a.name);
  const projects = Array.from({ length: 2 * MAX_PROJECTS }, (_, i) => ({ id: `project-${i}`, title: `Project ${i}` }));
  linearOnLongList(
    "the Claude tab",
    `each of checks, models, agents, switches and waiting agents, with ${MAX_ACCOUNTS} accounts`,
    { at: TAB_SIZES, ceilingMs: 3000 },
    (n) => longStatus(names, n),
    (s) => {
      accountRows(values, s, NOW);
      checkedLine(values, s, false, NOW);
      recommendationView(values, s, NOW);
      accountOptions(values.accounts);
      projectRows(values, s, projects, NOW);
      tileOf(values, s, NOW);
    },
  );
});

test("C13: the switch log's and the waiting agents' lines at the schema's limits are made in linear time: a line for each of 1000, 3000 and 10000 switches and waiting agents, with the accounts at their cap", () => {
  const values = fullSettings();
  const names = values.accounts.map((a) => a.name);
  linearOnLongList(
    "the Claude tab's lines",
    `switches and waiting agents, with ${MAX_ACCOUNTS} accounts`,
    { at: LINE_SIZES, ceilingMs: 90 },
    (n) => longStatus(names, n),
    (s) => {
      s.switches.map((event) => switchLine(values, event, NOW));
      s.waiting.map((w) => waitingLine(values, w, NOW));
    },
  );
});

test("C13: clock and dayClock, without making a format per call, say what the locale's own formatting of each time says, in the reader's zone as it is now, and for a time no date holds", () => {
  const hm = { hour: "numeric", minute: "2-digit" } as const;
  const valid = fc.integer({ min: Date.UTC(1900, 0, 1), max: Date.UTC(2200, 0, 1) });
  const time = fc.oneof(valid, valid, fc.constantFrom(NaN, Infinity, 1e18, -1e18));
  const zone = fc.constantFrom(
    "UTC",
    "Europe/Berlin",
    "America/New_York",
    "Asia/Tokyo",
    "Asia/Kathmandu",
    "Australia/Lord_Howe",
    "Pacific/Kiritimati",
  );
  const locales = ["en-GB", "en-US", "de-DE", "ja-JP"] as const;
  const formats = new Map(locales.map((l) => [l, clockFormat(l)]));
  const before = process.env.TZ;
  try {
    fc.assert(
      fc.property(
        zone,
        fc.constantFrom(...locales),
        time,
        fc.integer({ min: -8 * DAY, max: 8 * DAY }),
        (tz, locale, at, ahead) => {
          // Node takes a new zone from TZ at once, as the app does when the system's zone changes.
          process.env.TZ = tz;
          const format = formats.get(locale)!;
          const date = new Date(at);
          if (Number.isNaN(date.getTime())) {
            assert.equal(format.clock(at, at + ahead), "Invalid Date");
            assert.equal(format.dayClock(at), "Invalid Date");
            return;
          }
          const zoneNow = { timeZone: tz };
          const sameDay = new Date(at + ahead).toDateString() === date.toDateString();
          const said = (options: Intl.DateTimeFormatOptions) => date.toLocaleString(locale, { ...options, ...zoneNow });
          assert.equal(format.clock(at, at + ahead), sameDay ? said(hm) : said({ weekday: "short", ...hm }));
          assert.equal(format.dayClock(at), said({ day: "numeric", month: "short", ...hm }));
          assert.equal(format.yearClock(at), said({ day: "numeric", month: "short", year: "numeric", ...hm }));
          assert.equal(format.date(at), said({ day: "numeric", month: "short", year: "numeric" }));
        },
      ),
      propertyOptions({ seed: 32, numRuns: 1000 }),
    );
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("F5: an engine without formatToParts still writes every time, by the language's own format", () => {
  const proto = Intl.DateTimeFormat.prototype as { formatToParts?: unknown };
  const kept = proto.formatToParts;
  const before = process.env.TZ;
  try {
    process.env.TZ = "UTC";
    delete proto.formatToParts;
    const at = Date.UTC(2026, 11, 15, 17, 40);
    const us = clockFormat("en-US");
    assert.deepEqual(
      [us.clock(at, at), us.dayClock(at), us.date(at), us.timeOfDay(9, 5), us.utcDay(Date.UTC(2027, 10, 2))],
      ["5:40 PM", "Dec 15, 5:40 PM", "Dec 15, 2026", "9:05 AM", "Nov 2, 2027"],
    );
  } finally {
    proto.formatToParts = kept;
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("F5: the clock writes 12 or 24 hours as the device's language does, and the client's clock is the device's", () => {
  const at = Date.UTC(2026, 11, 15, 17, 40);
  const before = process.env.TZ;
  try {
    process.env.TZ = "UTC";
    assert.equal(clockFormat("en-US").clock(at, at), "5:40 PM");
    assert.equal(clockFormat("en-GB").clock(at, at), "17:40");
    assert.equal(clockFormat("de-DE").clock(at, at), "17:40");
    assert.equal(clockFormat("en-US").dayClock(at), "Dec 15, 5:40 PM");
    assert.equal(clockFormat("en-GB").dayClock(at), "15 Dec, 17:40");
    // A time of day (a schedule's) and a calendar day kept in UTC (a token's end), in the language's own form.
    assert.equal(clockFormat("en-US").timeOfDay(17, 5), "5:05 PM");
    assert.equal(clockFormat("en-GB").timeOfDay(9, 0), "9:00");
    assert.equal(clockFormat("en-US").utcDay(Date.UTC(2027, 10, 2)), "Nov 2, 2027");
    assert.equal(clockFormat("en-GB").utcDay(Date.UTC(2027, 10, 2)), "2 Nov 2027");
    process.env.TZ = "America/New_York";
    assert.equal(clockFormat("en-GB").utcDay(Date.UTC(2027, 10, 2)), "2 Nov 2027", "the UTC day west of UTC too");
    assert.equal(clock(at, at), clockFormat(undefined).clock(at, at));
    assert.equal(dayClock(at), clockFormat(undefined).dayClock(at));
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("F25: without an account the usage switch is locked and shows off, whatever is stored; with one it shows the stored value", () => {
  assert.deepEqual(usageSwitch(settings({ accounts: [], activeAccount: "", probe: true })), {
    on: false,
    locked: true,
  });
  assert.deepEqual(usageSwitch(settings({ probe: true })), { on: true, locked: false });
  assert.deepEqual(usageSwitch(settings({ probe: false })), { on: false, locked: false });
});
