// The Connections tab as a list (client/connections-list.ts), made from the model (client/connections-model.ts):
// invariants N2 and N4-N7 and examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import type { ReactElement } from "react";
import ts from "typescript";
import { BOX_TEXTS } from "../client/boxes-texts";
import { connectionsView, type Jump, type ListView, type ProjectRow } from "../client/connections-list";
import { mapView } from "../client/connections-map";
import { connectionsModel, type ConnectionsModel, type Inputs, type ModelProject } from "../client/connections-model";
import {
  showProject,
  START,
  toggleProject,
  toggleSection,
  type Pivot,
  type TabState,
} from "../client/connections-state";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { spokenLine } from "../client/ui-texts";
import type { Fact } from "../client/visuals";
import { claudeSettingsSchema } from "../shared/claude-settings";
import { MAX_ENTRIES, MAX_PROJECTS } from "../shared/settings";
import { MAX_LIST } from "../shared/switchboard/settings";
import { pairNoteText } from "../server/switchboard/texts";
import {
  answer,
  anyHost,
  bigModel,
  component,
  inputs,
  INPUTS,
  params,
  read,
  valueOf,
  ROUTES,
  stringsIn,
  JOB_ACTIVE,
  withRoutes,
} from "./connections.fixtures";
import { linearOnLongList } from "./linear-cost";
import {
  childrenOf,
  commentedOut,
  functionIn,
  importGraph,
  initializers,
  jsx,
  jsxIn,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  propertyName,
  returnedJsx,
  writesIn,
} from "./source-code";

const state = (patch: Partial<TabState> = {}): TabState => ({ ...START, ...patch });
const view = (patch: Partial<Inputs> = {}, tab: Partial<TabState> = {}) =>
  connectionsView(connectionsModel(inputs(patch)), state(tab));

const projectRows = (v: ListView): ProjectRow[] =>
  v.sections.flatMap((s) => s.rows).filter((r): r is ProjectRow => r.kind === "project");
const row = (v: ListView, title: string): ProjectRow => {
  const found = projectRows(v).find((r) => r.title === title);
  assert.ok(found, `no row ${title}`);
  return found;
};
/** Each section: title, its count, the extra after it, and the titles of its rows. */
const sectionsOf = (v: ListView) => v.sections.map((s) => [s.title, s.count, s.extra, s.rows.map((r) => r.title)]);

// ---- By projects -------------------------------------------------------------------------------

test("three tiles count the projects, the Claude accounts and the services; Projects is chosen at first", () => {
  const v = view();
  assert.deepEqual(
    v.tiles.map((t) => [t.pivot, t.label, t.count, t.state, t.value, t.chosen]),
    [
      ["projects", "Projects", 4, "read", "4", true],
      ["accounts", "Claude accounts", 3, "read", "3", false],
      // A bundle counts once, like a service: github, stripe and the bundle observability.
      ["services", "Services", 3, "read", "3", false],
      // The routes of the messages document; none yet.
      ["routes", "Routes", 0, "read", "0", false],
    ],
  );
  assert.equal(START.pivot, "projects");
  assert.equal(START.search, "");
  assert.equal(START.opened.size, 0);
  assert.deepEqual(
    view({}, { pivot: "services" }).tiles.map((t) => t.chosen),
    [false, false, true, false],
  );
});

test("by projects: one section with its count, a row per project sorted by title, box, account and services on one line", () => {
  const v = view();
  assert.deepEqual(sectionsOf(v), [["Projects", "4", null, ["billing-api", "blog", "research-notes", "web-shop"]]]);
  assert.equal(v.empty, null);
  const line = (title: string) => {
    const r = row(v, title);
    return [r.box, r.account, r.services];
  };
  assert.deepEqual(line("web-shop"), [
    { word: "Running", dot: "on" },
    { mark: { initial: "W", slot: 0 }, name: "Work" },
    "3 services",
  ]);
  assert.deepEqual(line("billing-api"), [
    { word: "Stopped", dot: "off" },
    { mark: null, name: "No account" },
    "1 service",
  ]);
  // An account without a label is called by its name.
  assert.deepEqual(line("research-notes"), [
    { word: "Not working", dot: "bad" },
    { mark: { initial: "P", slot: 1 }, name: "personal" },
    CONNECTION_TEXTS.blank,
  ]);
  assert.equal(row(v, "research-notes").said.services, "No services");
  // Without a box: the dash without a dot, read as the Boxes tab's words. Without an own list: the defaults.
  assert.deepEqual(line("blog"), [
    { word: CONNECTION_TEXTS.blank, dot: null },
    { mark: { initial: "W", slot: 0 }, name: "Work" },
    "1 service",
  ]);
});

test("More opens a row in place: the box, the Claude account and the services, each with a jump to the tab where it is changed", () => {
  const closed = row(view(), "web-shop");
  assert.equal(closed.open, false);
  assert.equal(closed.more, null);
  assert.deepEqual(closed.toggle, { label: "More", accessibilityLabel: "More about web-shop" });

  const v = view({}, { opened: new Set(["p-shop", "p-notes", "p-billing"]) });
  const shop = row(v, "web-shop");
  assert.equal(shop.open, true);
  assert.deepEqual(shop.toggle, { label: "Less", accessibilityLabel: "More about web-shop" });
  assert.deepEqual(shop.more, {
    box: {
      label: "Box",
      value: { word: "Running", dot: "on" },
      spoken: "Running",
      jump: { label: "Open in Boxes", tab: "boxes" },
    },
    account: {
      label: "Claude account",
      value: { mark: { initial: "W", slot: 0 }, name: "Work" },
      how: BOX_TEXTS.activeAccount,
      spoken: "Work, the active account",
      jump: { label: "Open in Claude Accounts", tab: "claude" },
    },
    services: {
      label: "Services",
      chips: ["bundle observability", "github", "stripe"],
      none: null,
      spoken: "bundle observability, github, stripe",
      jump: { label: "Open in Agent Vault", tab: "vault" },
    },
    // No route yet: each direction says so; nothing within it.
    routes: [
      { key: "to", label: "Routes to", partner: null, text: "No project", pill: null, reason: null },
      { key: "from", label: "Routes from", partner: null, text: "No project", pill: null, reason: null },
    ],
  });
  const notes = row(v, "research-notes").more!;
  assert.equal(notes.account.how, BOX_TEXTS.ownAccount);
  assert.deepEqual(notes.services.chips, []);
  assert.equal(notes.services.none, CONNECTION_TEXTS.blank);
  assert.equal(notes.services.spoken, "No services");
  // An account not in the list: the words the Boxes tab uses for it.
  const billing = row(v, "billing-api").more!;
  assert.deepEqual([billing.account.value, billing.account.how], [null, BOX_TEXTS.noAccount]);
});

test("the box line while the list loads, without a box overview, and when the call failed", () => {
  const loading = view({ boxes: { state: "reading" } }, { opened: new Set(["p-shop"]) });
  assert.deepEqual(row(loading, "web-shop").box, { word: "Checking…", dot: null });
  assert.deepEqual(row(loading, "web-shop").more?.box?.value, { word: "Checking…", dot: null });
  assert.deepEqual(loading.notices, []);
  for (const boxes of [{ state: "failed" }, answer([], { available: false })] as Inputs["boxes"][]) {
    const v = view({ boxes }, { opened: new Set(["p-shop"]) });
    assert.equal(v.columns.box, null);
    for (const r of projectRows(v)) assert.equal(r.box, null, r.title);
    assert.equal(row(v, "web-shop").more?.box, null);
  }
  // The answer cannot tell a host without Podman from one whose Podman failed (both are `available: false`), so
  // both, like a call that failed, get the Boxes tab's sentence, as the Boxes tab does.
  for (const boxes of [{ state: "failed" }, answer([], { available: false })] as Inputs["boxes"][]) {
    assert.deepEqual(view({ boxes }).notices, [
      {
        key: "boxes",
        text: BOX_TEXTS.noOverview,
        hint: BOX_TEXTS.noOverviewHint,
        jump: { label: "Open in Boxes", tab: "boxes" },
      },
    ]);
  }
});

test("no Claude account listed: the account is left out of every row, the tile counts none", () => {
  const v = view({ claude: read(claudeSettingsSchema.parse({})) }, { opened: new Set(["p-shop"]) });
  assert.equal(v.tiles[1]!.count, 0);
  assert.equal(v.columns.account, null);
  for (const r of projectRows(v)) assert.equal(r.account, null, r.title);
  const more = row(v, "web-shop").more!;
  assert.deepEqual([more.account.value, more.account.how], [null, "No Claude accounts are listed yet."]);
  assert.deepEqual(v.notices, []);
});

test("Claude account settings still loading: Checking in the account column, no number on the tile, never no accounts", () => {
  const v = view({ claude: { state: "reading" } }, { opened: new Set(["p-shop"]) });
  assert.deepEqual([v.tiles[1]!.count, v.tiles[1]!.state, v.tiles[1]!.value], [null, "reading", "…"]);
  assert.equal(v.columns.account, "Claude account");
  for (const r of projectRows(v)) assert.deepEqual(r.account, { mark: null, name: "Checking…" }, r.title);
  assert.deepEqual([row(v, "web-shop").more!.account.value, row(v, "web-shop").more!.account.how], [null, "Checking…"]);
  assert.deepEqual(v.notices, []);
  const accounts = view({ claude: { state: "reading" } }, { pivot: "accounts" });
  assert.deepEqual([accounts.sections, accounts.empty], [[], { label: "Checking…", hint: null }]);
});

test("Claude account settings that cannot be read: one sentence with where to look, the account column left out, never no accounts", () => {
  const notice = {
    key: "claude",
    text: "The Claude account settings can't be read.",
    hint: "The Claude accounts tab says what is wrong.",
    jump: { label: "Open in Claude Accounts", tab: "claude" },
  };
  for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
    const v = view({ claude: { state: "failed" } }, { pivot, opened: new Set(["p-shop"]) });
    assert.deepEqual(v.notices, [notice], pivot);
    // Unlike loading (…), the tile says it cannot be read, instead of a number.
    assert.deepEqual([v.tiles[1]!.count, v.tiles[1]!.state, v.tiles[1]!.value], [null, "failed", "Can't be read"]);
    assert.equal(v.columns.account, null);
    const all = stringsIn(v);
    for (const none of ["No Claude accounts are listed yet.", "No account", BOX_TEXTS.noAccount])
      assert.ok(!all.includes(none), `${pivot}: ${none}`);
  }
  const v = view({ claude: { state: "failed" } }, { opened: new Set(["p-shop"]) });
  for (const r of projectRows(v)) assert.equal(r.account, null, r.title);
  assert.deepEqual(
    [row(v, "web-shop").more!.account.value, row(v, "web-shop").more!.account.how],
    [null, "Can't be read right now"],
  );
  // By account there is nothing to list but the sentence.
  const accounts = view({ claude: { state: "failed" } }, { pivot: "accounts" });
  assert.deepEqual([accounts.sections, accounts.empty], [[], null]);
});

test("Agent Vault settings still loading: services say Checking, the tile has no number", () => {
  const v = view({ vault: { state: "reading" } }, { opened: new Set(["p-shop"]) });
  assert.deepEqual([v.tiles[2]!.count, v.tiles[2]!.state, v.tiles[2]!.value], [null, "reading", "…"]);
  assert.equal(v.columns.services, "Services");
  assert.equal(row(v, "web-shop").services, "Checking…");
  assert.deepEqual(row(v, "web-shop").more?.services.chips, []);
  assert.equal(row(v, "web-shop").more?.services.none, "Checking…");
  assert.deepEqual(v.notices, []);
  const services = view({ vault: { state: "reading" } }, { pivot: "services" });
  assert.deepEqual([services.sections, services.empty], [[], { label: "Checking…", hint: null }]);
});

test("Agent Vault settings that cannot be read: one sentence with where to look, the services column left out, never no services", () => {
  const notice = {
    key: "vault",
    text: "The Agent Vault settings can't be read.",
    hint: "The Agent Vault tab says what is wrong.",
    jump: { label: "Open in Agent Vault", tab: "vault" },
  };
  for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
    const v = view({ vault: { state: "failed" } }, { pivot, opened: new Set(["p-shop"]) });
    assert.deepEqual(v.notices, [notice], pivot);
    assert.deepEqual([v.tiles[2]!.count, v.tiles[2]!.state, v.tiles[2]!.value], [null, "failed", "Can't be read"]);
    assert.equal(v.columns.services, null);
    const all = stringsIn(v);
    for (const none of ["No services", "None", "Checking…"]) assert.ok(!all.includes(none), `${pivot}: ${none}`);
  }
  const v = view({ vault: { state: "failed" } }, { opened: new Set(["p-shop"]) });
  for (const r of projectRows(v)) assert.equal(r.services, null, r.title);
  assert.deepEqual(
    [row(v, "web-shop").more!.services.chips, row(v, "web-shop").more!.services.none],
    [[], "Can't be read right now"],
  );
  const services = view({ vault: { state: "failed" } }, { pivot: "services" });
  assert.deepEqual([services.sections, services.empty], [[], null]);
});

test("several documents not readable at once: one sentence each, boxes first", () => {
  assert.deepEqual(
    view({ boxes: { state: "failed" }, claude: { state: "failed" }, vault: { state: "failed" } }).notices.map(
      (n) => n.key,
    ),
    ["boxes", "claude", "vault"],
  );
});

// ---- By Claude accounts and by services ----------------------------------------------------------

test("by Claude accounts: a section per account in the settings' order, the active one says so, then No account", () => {
  const v = view({}, { pivot: "accounts" });
  assert.deepEqual(sectionsOf(v), [
    ["Work", "2 projects", BOX_TEXTS.activeAccount, ["blog", "web-shop"]],
    ["personal", "1 project", null, ["research-notes"]],
    ["Studio", "0 projects", null, []],
    ["No account", "1 project", null, ["billing-api"]],
  ]);
  assert.deepEqual(
    v.sections.map((s) => s.mark),
    [{ initial: "W", slot: 0 }, { initial: "P", slot: 1 }, { initial: "S", slot: 2 }, null],
  );
  assert.equal(v.sections[2]!.empty, "No project uses this account.");
  assert.deepEqual(
    v.sections[0]!.rows.map((r) => (r.kind === "pick" ? [r.id, r.title, r.services, r.account] : null)),
    [
      ["p-blog", "blog", "1 service", null],
      ["p-shop", "web-shop", "3 services", null],
    ],
  );
});

test("by Claude accounts without any account: one section with every project that says so, with the jump to add one", () => {
  const v = view({ claude: read(claudeSettingsSchema.parse({})) }, { pivot: "accounts" });
  assert.deepEqual(sectionsOf(v), [
    ["No account", "4 projects", null, ["billing-api", "blog", "research-notes", "web-shop"]],
  ]);
  assert.deepEqual(v.sections[0]!.notice, {
    text: "No Claude accounts are listed yet.",
    jump: { label: "Add an Account", tab: "claude" },
  });
  assert.equal(
    view({}, { pivot: "accounts" }).sections.every((s) => s.notice === null),
    true,
  );
});

test("by services: a section per entry sorted by its label, bundles worded as the picker does, then No services", () => {
  const v = view({}, { pivot: "services" });
  assert.deepEqual(sectionsOf(v), [
    ["bundle observability", "1 project", null, ["web-shop"]],
    ["github", "2 projects", null, ["blog", "web-shop"]],
    ["stripe", "2 projects", null, ["billing-api", "web-shop"]],
    ["No services", "1 project", null, ["research-notes"]],
  ]);
  assert.deepEqual(
    v.sections[2]!.rows.map((r) => (r.kind === "pick" ? [r.title, r.services, r.account] : null)),
    [
      ["billing-api", null, { mark: null, name: "No account" }],
      ["web-shop", null, { mark: { initial: "W", slot: 0 }, name: "Work" }],
    ],
  );
  // Without accounts listed, the rows carry no account.
  const plain = view({ claude: read(claudeSettingsSchema.parse({})) }, { pivot: "services" });
  assert.ok(plain.sections.flatMap((s) => s.rows).every((r) => r.kind === "pick" && r.account === null));
});

test("pressing a row of another list shows the project in the list by projects, opened, with the search cleared", () => {
  const before = state({ pivot: "services", search: "shop", opened: new Set(["p-notes"]) });
  const after = showProject(before, "p-shop");
  assert.deepEqual([after.pivot, after.search, [...after.opened].sort()], ["projects", "", ["p-notes", "p-shop"]]);
  assert.equal(row(list(inputs(), after), "web-shop").open, true);
  // More and Less only open and close the row.
  const toggled = toggleProject(state({ search: "web" }), "p-shop");
  assert.deepEqual([toggled.pivot, toggled.search, [...toggled.opened]], ["projects", "web", ["p-shop"]]);
  assert.equal(toggleProject(toggled, "p-shop").opened.size, 0);
});

// ---- Search and empty states -------------------------------------------------------------------

test("the search filters every list by project title, ignoring case and spaces around it", () => {
  assert.deepEqual(sectionsOf(view({}, { search: "  SHOP " })), [["Projects", "1", null, ["web-shop"]]]);
  assert.deepEqual(sectionsOf(view({}, { pivot: "accounts", search: "b" })), [
    ["Work", "2 projects", BOX_TEXTS.activeAccount, ["blog", "web-shop"]],
    ["No account", "1 project", null, ["billing-api"]],
  ]);
  assert.deepEqual(sectionsOf(view({}, { pivot: "services", search: "web" })), [
    ["bundle observability", "1 project", null, ["web-shop"]],
    ["github", "1 project", null, ["web-shop"]],
    ["stripe", "1 project", null, ["web-shop"]],
  ]);
  // The tiles count the host, not the hits.
  assert.deepEqual(
    view({}, { search: "shop" }).tiles.map((t) => t.count),
    [4, 3, 3, 0],
  );
  assert.deepEqual(
    view(ROUTES, { search: "blog" }).tiles.map((t) => t.count),
    [4, 3, 4, 6],
  );
  assert.equal(view({}, { search: "   " }).sections[0]!.rows.length, 4);
});

test("empty states in one plain sentence: no projects, no hits", () => {
  for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
    const none = view({ projects: [] }, { pivot });
    assert.deepEqual(none.sections, [], pivot);
    assert.deepEqual(none.empty, { label: BOX_TEXTS.noProjects, hint: BOX_TEXTS.noProjectsHint }, pivot);
    const miss = view({}, { pivot, search: "nothing like it" });
    assert.deepEqual(miss.sections, [], pivot);
    assert.deepEqual(miss.empty, { label: "No project matches.", hint: null }, pivot);
  }
  assert.equal(view({ projects: [] }).tiles[0]!.count, 0);
});

// ---- Properties ----------------------------------------------------------------------------------

const anyState = (ids: string[]) =>
  fc.record({
    pivot: fc.constantFrom<Pivot>("projects", "accounts", "services"),
    search: fc.constantFrom("", " ", "web", "B", "zz"),
    opened: fc.subarray([...ids, "gone"]).map((list) => new Set(list)),
    folded: fc.subarray(["projects", "no-account", "no-services", "gone"]).map((list) => new Set(list)),
  });
const anyCase = anyHost.chain(({ s, inputs: given }) =>
  anyState(given.projects.map((p) => p.id)).map((tab) => ({ s, input: given, tab })),
);
const list = (given: Inputs, tab: TabState) => connectionsView(connectionsModel(given), tab);

const ids = (v: ListView) => v.sections.flatMap((s) => s.rows.map((r) => r.id));
const sorted = (list: string[]) => [...list].sort();

test("N4: every project is shown once by projects, in exactly one section by Claude accounts, and by services once per entry or once under No services", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given }) => {
      if (given.projects.length === 0) return;
      const all = given.projects.map((p) => p.id);
      const byProjects = list(given, state());
      assert.deepEqual(sorted(ids(byProjects)), sorted(all));
      // While a document is not ready, its list shows no project (and says why); else every project as stated.
      const byAccounts = list(given, state({ pivot: "accounts" }));
      assert.deepEqual(sorted(ids(byAccounts)), given.claude.state !== "read" ? [] : sorted(all));
      if (given.vault.state !== "read") return assert.deepEqual(ids(list(given, state({ pivot: "services" }))), []);
      const vault = given.vault.value;
      const byServices = list(given, state({ pivot: "services" }));
      const expected = given.projects.flatMap((p) => {
        const entries = vault.assignments[p.id] ?? vault.defaultServices;
        return entries.length === 0 ? [p.id] : [...new Set(entries)].map(() => p.id);
      });
      assert.deepEqual(sorted(ids(byServices)), sorted(expected));
    }),
    params,
  );
});

test("N4: with a search, every list shows exactly the projects whose title holds it, ignoring case and spaces around it", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given, tab }) => {
      const v = list(given, tab);
      const needle = tab.search.trim().toLowerCase();
      const hits = given.projects.filter((p) => p.title.toLowerCase().includes(needle)).map((p) => p.id);
      const known =
        tab.pivot === "projects" || (tab.pivot === "services" ? given.vault : given.claude).state === "read";
      assert.deepEqual(new Set(ids(v)), new Set(known ? hits : []));
      // An empty list always says why: in one sentence, or in the notice of the document that cannot be read.
      if (ids(v).length === 0) assert.ok(v.empty !== null || v.notices.length > 0);
    }),
    params,
  );
});

/**
 * The sections by Claude accounts and by services with the IDs of their rows, by a walk over the projects for each
 * section: the list's way before its index, kept only here as the reference (an account's projects by its name, which
 * the settings give once). Null while the list's settings are not ready.
 */
function sectionsByWalk(model: ConnectionsModel, tab: TabState): [string, string[]][] | null {
  const needle = tab.search.trim().toLowerCase();
  const found = model.projects.filter((p) => p.title.toLowerCase().includes(needle));
  const idsOf = (wanted: (p: ModelProject) => boolean) => found.filter(wanted).map((p) => p.id);
  const kept = (sections: [string, string[]][], none: [string, string[]]): [string, string[]][] =>
    [...sections, ...(none[1].length > 0 ? [none] : [])].filter(([, rows]) => needle === "" || rows.length > 0);
  if (tab.pivot === "accounts") {
    if (model.claude !== "read") return null;
    const none: [string, string[]] = ["no-account", idsOf((p) => p.account === null)];
    if (model.accounts.length === 0) return kept([none], ["", []]);
    return kept(
      model.accounts.map((a) => [`account:${a.name}`, idsOf((p) => p.account?.name === a.name)]),
      none,
    );
  }
  if (model.vault !== "read" || model.entries === null) return null;
  return kept(
    model.entries.map(({ entry }) => [`entry:${entry}`, idsOf((p) => p.entries!.some((e) => e.entry === entry))]),
    ["no-services", idsOf((p) => p.entries!.length === 0)],
  );
}

test("N4: by Claude accounts and by services every section holds exactly the projects a walk over the projects finds for it, in the list's order, for any host and search", () => {
  const rowsOf = (v: ListView) => v.sections.map((s) => [s.key, s.rows.map((r) => r.id)]);
  fc.assert(
    fc.property(anyCase, fc.constantFrom<Pivot>("accounts", "services"), ({ input: given, tab }, pivot) => {
      if (given.projects.length === 0) return;
      const model = connectionsModel(given);
      const at = { ...tab, pivot };
      assert.deepEqual(rowsOf(connectionsView(model, at)), sectionsByWalk(model, at) ?? []);
    }),
    params,
  );
  // A project that names a service twice stands once in that service's section.
  const m = connectionsModel(inputs());
  const twice = {
    ...m,
    projects: m.projects.map((p) => (p.entries === null ? p : { ...p, entries: [...p.entries, ...p.entries] })),
  };
  for (const search of ["", "b"]) {
    const at = state({ pivot: "services", search });
    assert.deepEqual(rowsOf(connectionsView(twice, at)), sectionsByWalk(twice, at));
    assert.deepEqual(rowsOf(connectionsView(twice, at)), rowsOf(connectionsView(m, at)));
  }
});

/**
 * Projects with `MAX_ENTRIES` distinct services each and five routes per project, 500 to 5000 (`MAX_LIST`; the list
 * reads the model as given, so the routes grow past their cap with the projects), up to `MAX_LIST` of them out of the
 * first project; the list is made nine times: in each of its four orders, without and with a search, and by projects
 * with every row opened. With a walk over the projects for each service, 195 ms already at 100 projects and 2 s at 300.
 *
 * Input shapes (docs/classes/more-than-linear-work.md): the projects with their services and routes grow, also
 * without services, so the routes per project show; the accounts stand at their cap. Shared keys: up to `MAX_LIST`
 * routes out of one project, and each account the account of many projects; services are not shared, the map's and
 * the model's tests share them. The hit's place does not apply: the sections and the search walk every row once, with
 * no lookup that stops. Duplicates and chains do not apply: the model holds each project, service and route once, and
 * a route refers to projects, not to another route.
 */
const LIST_SIZES = [100, MAX_PROJECTS];
const ROUTES_SIZES = [MAX_PROJECTS, 10 * MAX_PROJECTS];

test("N4: the list of a model is made in linear time: 100 and 1000 projects with 50 services each, none shared, and 1000 and 10000 without services, with five routes per project grown past their cap, in each of its four orders, with and without a search, and with every row opened", () => {
  const host = (n: number) => {
    const model = withRoutes(bigModel(n), (n * MAX_LIST) / 100, MAX_LIST);
    return { model, opened: new Set(model.projects.map((p) => p.id)) };
  };
  linearOnLongList(
    "connectionsView",
    `projects with ${MAX_ENTRIES} services each and five routes each`,
    { at: LIST_SIZES, ceilingMs: 2000 },
    host,
    ({ model, opened }) => {
      for (const pivot of ["projects", "accounts", "services", "routes"] as const)
        for (const search of ["", "p1"]) connectionsView(model, state({ pivot, search }));
      connectionsView(model, state({ opened }));
    },
  );
  // And the routes without services, so a project's work is small enough that a walk over the routes per project
  // shows: five routes per project, 1000 and 10000 projects.
  linearOnLongList(
    "connectionsView",
    "projects without services and five routes each",
    { at: ROUTES_SIZES, ceilingMs: 600 },
    (n) => {
      const model = bigModel(n);
      return withRoutes({ ...model, projects: model.projects.map((p) => ({ ...p, entries: [] })) }, 5 * n, MAX_LIST);
    },
    (model) => {
      for (const pivot of ["projects", "routes"] as const)
        for (const search of ["", "p1"]) connectionsView(model, state({ pivot, search }));
    },
  );
});

test("N5: the counts in the tiles are the model's and equal what the lists show", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given }) => {
      const [projects, accounts, services, routes] = list(given, state()).tiles;
      const { counts } = connectionsModel(given);
      assert.deepEqual(
        [projects!.count, accounts!.count, services!.count, routes!.count],
        [counts.projects, counts.accounts, counts.services, counts.routes],
      );
      if (given.projects.length === 0) return;
      // The routes listed by route are as many as the tile says.
      const byRoutes = list(given, state({ pivot: "routes" })).sections.flatMap((s) => s.rows);
      assert.equal(byRoutes.length, routes!.count ?? 0);
      assert.equal(list(given, state()).sections[0]!.rows.length, projects!.count);
      const accountSections = list(given, state({ pivot: "accounts" })).sections.filter((s) => s.mark !== null);
      assert.equal(accountSections.length, accounts!.count ?? 0);
      if (given.vault.state !== "read") return assert.equal(services!.count, null);
      const entrySections = list(given, state({ pivot: "services" })).sections.filter((s) =>
        s.key.startsWith("entry:"),
      );
      assert.equal(entrySections.length, services!.count);
      for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
        for (const s of list(given, state({ pivot })).sections) {
          const n = s.rows.length;
          assert.equal(s.count, pivot === "projects" ? String(n) : `${n} ${n === 1 ? "project" : "projects"}`);
        }
      }
    }),
    params,
  );
});

test("N2: names only: no string of the list holds an address, a token-like value or a path of the settings or the box list", () => {
  fc.assert(
    fc.property(anyCase, ({ s, input: given, tab }) => {
      const opened = { ...tab, opened: new Set(given.projects.map((p) => p.id)) };
      for (const pivot of ["projects", "accounts", "services", "routes"] as Pivot[]) {
        const all = stringsIn(list(given, { ...opened, pivot }));
        for (const secret of [
          ...Object.values(s),
          s.path.slice(0, s.path.lastIndexOf("/")),
          "{account}",
          "https://",
          "http://",
        ]) {
          const found = all.find((text) => text.includes(secret));
          assert.equal(found, undefined, `${pivot} shows ${secret}`);
        }
      }
    }),
    params,
  );
});

test("N8: by projects every row has the same columns: a box, an account and a services part exactly when the list names that column", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given, tab }) => {
      const v = list(given, { ...tab, pivot: "projects" });
      for (const r of projectRows(v)) {
        assert.equal(r.box !== null, v.columns.box !== null, r.title);
        assert.equal(r.account !== null, v.columns.account !== null, r.title);
        assert.equal(r.services !== null, v.columns.services !== null, r.title);
        assert.equal(r.routes !== null, v.columns.routes !== null, r.title);
        if (r.more !== null) assert.deepEqual(r.more.box?.value ?? null, r.box);
      }
    }),
    params,
  );
});

test("the columns' names: each left out without its data (no box overview, no accounts, a document that cannot be read), kept while loading", () => {
  assert.deepEqual(view().columns, { box: "Box", account: "Claude account", services: "Services", routes: "Routes" });
  assert.deepEqual(
    view({
      boxes: { state: "reading" },
      claude: { state: "reading" },
      vault: { state: "reading" },
      messages: { state: "reading" },
    }).columns,
    {
      box: "Box",
      account: "Claude account",
      services: "Services",
      routes: "Routes",
    },
  );
  assert.deepEqual(
    view({
      boxes: { state: "failed" },
      claude: { state: "failed" },
      vault: { state: "failed" },
      messages: { state: "failed" },
    }).columns,
    { box: null, account: null, services: null, routes: null },
  );
  assert.deepEqual(
    view({ boxes: answer([], { available: false }), claude: read(claudeSettingsSchema.parse({})) }).columns,
    {
      box: null,
      account: null,
      services: "Services",
      routes: "Routes",
    },
  );
});

test("N9: an unknown state never reads as none: while a document loads or cannot be read, nothing says there are no accounts or no services", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given, tab }) => {
      const all = new Set(stringsIn(list(given, { ...tab, opened: new Set(given.projects.map((p) => p.id)) })));
      if (given.claude.state !== "read")
        for (const none of ["No Claude accounts are listed yet.", "No account", BOX_TEXTS.noAccount])
          assert.ok(!all.has(none), none);
      if (given.vault.state !== "read") for (const none of ["No services", "None"]) assert.ok(!all.has(none), none);
      if (given.boxes.state === "failed") assert.ok(all.has(BOX_TEXTS.noOverview));
    }),
    params,
  );
});

const ROOT = join(import.meta.dirname, "..");

/**
 * What writes a settings document (`writesIn` in test/source-code.ts): the updater's hook and function, the
 * reset and the screens' reset that says a failure, and a document's own writes.
 */
const SETTINGS_WRITERS = {
  functions: ["useSettingsUpdater", "updateDocument", "resetDocument", "resetAndSay"],
  methods: ["save", "reset", "reload"],
};

/** The one home of the two reads a route's state needs (`usePairNotes`, `useListenerStatus`), shared with the Messages tab. */
const ROUTE_READS = "client/sb-route-reads.ts";
/** The one read of where the job is (the job's status), shared with the other tabs (MT6). */
const JOB_STATUS_READS = "client/sb-job-reads.ts";
/** The one read of the service list, the sheet's Agent Vault catalog, shared with the settings tabs (L25). */
const SERVICE_LIST = "client/service-list.ts";

/**
 * The one home of the sheet's other requests: Paseo's lists while the job is here, and while a sheet is open the agent
 * schedules, the project's instructions and the delete of one agent schedule.
 */
const SHEET_READS = "client/connections-sheet-reads.ts";
const SHEET_RPCS = ["listsRpc", "agentSchedulesRpc", "instructionsRpc", "deleteAgentScheduleRpc"];

/** The one place the tab writes: the sheet, through `useSheetWrites` (what it may write: test/connections.sheet.test.ts). */
const SHEET = "client/connections-sheet.tsx";

/** A settings write, or a reload of a query (however the query client or the query's answer is reached). */
const WRITES_OR_RELOADS =
  /\.save\(|\.reset\(|\.reload\(|useSettingsUpdater|updateDocument|\bact\(|invalidateQueries|refetchQueries|resetQueries|removeQueries|fetchQuery|prefetchQuery|setQueryData|ensureQueryData|\.refetch\b/g;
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

/** Whether the code's one reload, read from its parsed code, is `….invalidateQueries({ queryKey: SB_AGENT_SCHEDULES_KEY })`. */
function onlySchedulesReload(code: string): boolean {
  const reloads = nodesIn(parseSource(SHEET_READS, code)).filter(
    (n): n is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(n) && RELOADS.includes(n.name.text),
  );
  if (reloads.length !== 1 || reloads[0]!.name.text !== "invalidateQueries") return false;
  const call = reloads[0]!.parent;
  if (!ts.isCallExpression(call) || call.expression !== reloads[0] || call.arguments.length !== 1) return false;
  const argument = call.arguments[0]!;
  if (!ts.isObjectLiteralExpression(argument) || argument.properties.length !== 1) return false;
  const key = argument.properties[0]!;
  return (
    ts.isPropertyAssignment(key) &&
    propertyName(key.name) === "queryKey" &&
    ts.isIdentifier(key.initializer) &&
    key.initializer.text === "SB_AGENT_SCHEDULES_KEY"
  );
}

/**
 * What would let the Connections tab do more than read, and write from the sheet: a module of its import graph that
 * is part of the daemon, makes a request other than the box list, the routes' two reads and the sheet's, opens a
 * link, reads another settings document, or a connections module that writes, but the sheet's one writer of the
 * messages document and the Agent Vault settings and the sheet reads' one reload of the agent schedules after a
 * delete. Empty when it holds.
 */
function readOnlyProblems(override: ReadonlyMap<string, string> = new Map()): string[] {
  const problems: string[] = [];
  const graph = importGraph("client/connections-screen.tsx", override);
  for (const [file, code] of graph) {
    if (!file.startsWith("client/") && !file.startsWith("shared/"))
      problems.push(`${file} is not client or shared code`);
    for (const [call, arg] of [...code.matchAll(/\buseRpc\((\w*)/g)].map((m) => [m[0], m[1]])) {
      const allowed =
        (file === "client/box-list.ts" && arg === "boxesRpc") ||
        (file === ROUTE_READS && (arg === "pairNotesRpc" || arg === "listenerStatusRpc")) ||
        (file === JOB_STATUS_READS && arg === "jobStatusRpc") ||
        (file === SERVICE_LIST && arg === "catalogRpc") ||
        (file === SHEET_READS && SHEET_RPCS.includes(arg!));
      if (!allowed) problems.push(`${file}: ${call}`);
    }
    if (
      /\buse(Query|Queries|SuspenseQuery|InfiniteQuery)\(/.test(code) &&
      file !== "client/box-list.ts" &&
      file !== ROUTE_READS &&
      file !== JOB_STATUS_READS &&
      file !== SERVICE_LIST &&
      file !== SHEET_READS
    ) {
      problems.push(`${file} runs a query`);
    }
    for (const pattern of [
      /\buseMutation\(/,
      /\bfetch\(/,
      /XMLHttpRequest/,
      /WebSocket/,
      /EventSource/,
      /sendBeacon/,
      /\bopenExternalUrl\(|[{,]\s*openExternalUrl\s*[,}]/,
      /Linking\./,
      /child_process/,
    ]) {
      if (pattern.test(code)) problems.push(`${file}: ${pattern.source}`);
    }
    for (const [, definition] of code.matchAll(/\buseSettings\((\w+)\)/g)) {
      const allowed =
        (file === "client/settings-store.ts" &&
          (definition === "settingsDefinition" || definition === "deviceSettings")) ||
        (file === "client/connections-screen.tsx" &&
          (definition === "claudeSettingsDefinition" || definition === "messagesDefinition")) ||
        (file === SHEET && definition === "messagesDefinition");
      if (!allowed) problems.push(`${file} reads the settings ${definition}`);
    }
    if (/^client\/connections-/.test(file) || file === ROUTE_READS) {
      for (const [found] of code.matchAll(WRITES_OR_RELOADS)) {
        // The sheet reads' one reload: the agent schedules' key, after a delete.
        const allowed =
          (file === SHEET && found === "useSettingsUpdater") ||
          (file === SHEET_READS && found === "invalidateQueries" && onlySchedulesReload(code));
        if (!allowed) problems.push(`${file} writes or reloads: ${found}`);
      }
    }
    for (const [call, key] of [...code.matchAll(/\buseDeviceSetting\("(\w+)"\)/g)].map((m) => [m[0], m[1]])) {
      if (key !== "connectionsView") problems.push(`${file}: ${call} writes ${key} of the device settings`);
    }
  }
  // Every settings write in the whole graph, but the one helper's for the view on this device (N12): the updater
  // itself (the hook, and the function it calls, which writes), the reset and the screens' reset that calls it
  // (D4), and the helper of the device settings, which writes one value at a time.
  for (const { file, write, inside } of writesIn(graph, SETTINGS_WRITERS)) {
    const allowed =
      (file === "client/settings-store.ts" && (inside === "useSettingsUpdater" || inside === "useDeviceSetting")) ||
      (file === "client/settings-update.ts" &&
        (inside === "updateDocument" || inside === "resetDocument" || inside === "resetAndSay")) ||
      (file === SHEET && inside === "useSheetWrites");
    if (!allowed) problems.push(`${file} writes settings in ${inside ?? "its top level"}: ${write}`);
  }
  for (const file of [
    "client/connections-model.ts",
    "client/connections-list.ts",
    "client/connections-texts.ts",
    "client/connections-map.ts",
    "client/connections-choice.ts",
    "client/sb-routes.ts",
    ROUTE_READS,
    SHEET,
    SHEET_READS,
    SERVICE_LIST,
    "client/connections-sheet-view.ts",
  ]) {
    if (!graph.has(file)) problems.push(`${file} is not in the tab's graph`);
  }
  return problems;
}

test("N7: the Connections tab reads, and writes only from its sheet: no module it imports, however deep, sends a request but the box list's, the routes' and the sheet's, reads another settings document, opens a link, writes elsewhere or is daemon code", () => {
  assert.deepEqual(readOnlyProblems(), []);
});

test("N7: the read-only check fails on a screen that adds a request through another module's hook", () => {
  const file = "client/connections-screen.tsx";
  const real = readFileSync(join(ROOT, file), "utf8");
  const mutated = real
    .replace(
      'import { useTabProjects, type ProjectRefs } from "./tab-projects";',
      'import { useTabProjects, type ProjectRefs } from "./tab-projects";\nimport { useCredentialStatus } from "./credentials";\nimport { useProxyCaRows } from "./proxy-ca";',
    )
    .replace(
      "const { projects, refs } = useTabProjects(host.id);",
      'const { projects, refs } = useTabProjects(host.id);\n  useCredentialStatus(null);\n  useProxyCaRows("", "");',
    );
  assert.notEqual(mutated, real);
  const problems = readOnlyProblems(new Map([[file, mutated]]));
  assert.ok(
    problems.some((p) => p.startsWith("client/credentials.tsx")),
    problems.join("\n"),
  );
  assert.ok(
    problems.some((p) => p.startsWith("client/proxy-ca.tsx")),
    problems.join("\n"),
  );
  // An import in single quotes, and one at run time, are followed too.
  for (const line of ["import { useCredentialStatus } from './credentials';", 'void import("./credentials");']) {
    const found = readOnlyProblems(new Map([[file, `${real}\n${line}\n`]]));
    assert.ok(
      found.some((p) => p.startsWith("client/credentials.tsx")),
      `${line}\n${found.join("\n")}`,
    );
  }
  // A write in the screen itself, too.
  assert.notDeepEqual(
    readOnlyProblems(
      new Map([[file, `${real}\nvoid useVaultSettings().save;\nconst x = (s: { save(): void }) => s.save();`]]),
    ),
    [],
  );
  // The sheet's allowances stay where they are: another request in its reads, a reload or a save in the sheet, the
  // updater outside its one writer, the updater or a reload in the screen.
  const sheet = readFileSync(join(ROOT, SHEET), "utf8");
  const reads = readFileSync(join(ROOT, SHEET_READS), "utf8");
  const planted: Array<[string, string, string]> = [
    [
      SHEET_READS,
      `${reads}\nimport { setTokenRpc } from "../shared/switchboard/rpc";\nexport const useSet = () => useRpc(setTokenRpc);\n`,
      `${SHEET_READS}: useRpc(setTokenRpc`,
    ],
    [
      SHEET,
      `${sheet}\nexport const again = (c: { invalidateQueries(): void }) => c.invalidateQueries();\n`,
      `${SHEET} writes or reloads: invalidateQueries`,
    ],
    [
      SHEET_READS,
      `${reads}\nexport const again = (c: { invalidateQueries(): void }) => c.invalidateQueries();\n`,
      `${SHEET_READS} writes or reloads: invalidateQueries`,
    ],
    [SHEET, `${sheet}\nexport const put = (d: { save(): void }) => d.save();\n`, `${SHEET} writes or reloads: .save(`],
    [
      SHEET,
      `${sheet}\nexport function useOther() { return useSettingsUpdater(useVaultSettings()); }\n`,
      `${SHEET} writes settings in useOther`,
    ],
    [
      file,
      `${real}\nimport { useSettingsUpdater } from "./settings-store";\nexport const useW = () => useSettingsUpdater(useVaultSettings());\n`,
      `${file} writes or reloads: useSettingsUpdater`,
    ],
    [
      file,
      `${real}\nexport const again = (c: { invalidateQueries(): void }) => c.invalidateQueries();\n`,
      `${file} writes or reloads: invalidateQueries`,
    ],
    // The sheet reads' reload of another key, a second reload beside it, and reloads under other names.
    [
      SHEET_READS,
      reads.replace(
        "invalidateQueries({ queryKey: SB_AGENT_SCHEDULES_KEY })",
        "invalidateQueries({ queryKey: SB_LISTS_KEY })",
      ),
      `${SHEET_READS} writes or reloads: invalidateQueries`,
    ],
    [
      SHEET_READS,
      `${reads}\nexport const again = (c: { resetQueries(): void }) => c.resetQueries();\n`,
      `${SHEET_READS} writes or reloads: resetQueries`,
    ],
    [
      file,
      `${real}\nexport const again = (q: { refetch(): void }) => { const r = q.refetch; r(); };\n`,
      `${file} writes or reloads: .refetch`,
    ],
    [
      ROUTE_READS,
      `${readFileSync(join(ROOT, ROUTE_READS), "utf8")}\nexport const again = (c: { removeQueries(): void }) => c.removeQueries();\n`,
      `${ROUTE_READS} writes or reloads: removeQueries`,
    ],
  ];
  for (const [where, code, expected] of planted) {
    const problems = readOnlyProblems(new Map([[where, code]]));
    assert.ok(
      problems.some((p) => p.startsWith(expected)),
      `${expected}\n${problems.join("\n")}`,
    );
  }
});

test("N7: the read-only check fails on a settings write anywhere in the tab's graph, not only in its own modules", () => {
  const screen = "client/connections-screen.tsx";
  const projects = "client/tab-projects.ts";
  const store = "client/settings-store.ts";
  const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
  const edit = (file: string, from: string, to: string) => {
    const code = read(file);
    assert.ok(code.includes(from), `${file}: ${from}`);
    return code.replace(from, to);
  };
  // A helper in another module of the graph that writes the Agent Vault settings, and the screen calling it.
  const stamp = edit(
    projects,
    'import type { TabProject } from "./boxes-view";',
    'import type { TabProject } from "./boxes-view";\nimport { useSettingsUpdater, useVaultSettings } from "./settings-store";\nexport function useStamp() { const up = useSettingsUpdater(useVaultSettings()); return () => void up((v) => ({ ...v, defaultServices: [] })); }',
  );
  const caller = edit(
    screen,
    "const views = useViewChoice();",
    "const views = useViewChoice();\n  const stamp = useStamp(); void stamp;",
  ).replace(
    'import { useBoxList } from "./box-list";',
    'import { useBoxList } from "./box-list";\nimport { useStamp } from "./tab-projects";',
  );
  for (const override of [
    new Map([[projects, stamp]]),
    new Map([
      [projects, stamp],
      [screen, caller],
    ]),
  ]) {
    const problems = readOnlyProblems(override);
    assert.ok(
      problems.some((p) => p.startsWith(`${projects} writes settings`)),
      problems.join("\n"),
    );
  }
  // The same through the updater's write itself, without the hook.
  const direct = edit(
    projects,
    'import type { TabProject } from "./boxes-view";',
    'import type { TabProject } from "./boxes-view";\nimport { useVaultSettings } from "./settings-store";\nimport { updateDocument } from "./settings-update";\nexport function useStamp() { const s = useVaultSettings(); return () => void updateDocument(() => s, (v) => ({ ...v, defaultServices: [] })); }',
  );
  assert.ok(
    readOnlyProblems(new Map([[projects, direct]])).some((p) =>
      p.startsWith(`${projects} writes settings in useStamp: updateDocument(`),
    ),
  );
  // And through the reset.
  const reset = edit(
    projects,
    'import type { TabProject } from "./boxes-view";',
    'import type { TabProject } from "./boxes-view";\nimport { useVaultSettings } from "./settings-store";\nimport { resetDocument } from "./settings-update";\nexport function useClear() { const s = useVaultSettings(); return () => void resetDocument(s); }',
  );
  assert.ok(
    readOnlyProblems(new Map([[projects, reset]])).some((p) =>
      p.startsWith(`${projects} writes settings in useClear: resetDocument(`),
    ),
  );
  const resetAndSay = edit(
    projects,
    'import type { TabProject } from "./boxes-view";',
    'import type { TabProject } from "./boxes-view";\nimport { useVaultSettings } from "./settings-store";\nimport { resetAndSay } from "./settings-update";\nexport function useClear() { const s = useVaultSettings(); return () => void resetAndSay(s, { error() {} }); }',
  );
  assert.ok(
    readOnlyProblems(new Map([[projects, resetAndSay]])).some((p) =>
      p.startsWith(`${projects} writes settings in useClear: resetAndSay(`),
    ),
  );
  // A write helper beside updateDocument, as an arrow or a function, and a save named by a string: each is a
  // write of its own, not the updater's.
  const update = "client/settings-update.ts";
  const helperCaller = edit(
    projects,
    'import type { TabProject } from "./boxes-view";',
    'import type { TabProject } from "./boxes-view";\nimport { useVaultSettings } from "./settings-store";\nimport { stampDefaults } from "./settings-update";\nexport function useStamp() { const s = useVaultSettings(); return () => void stampDefaults(s as never); }',
  );
  for (const helper of [
    "export const stampDefaults = (doc: Updatable<{ defaultServices: string[] }>) => doc.save({ defaultServices: [] }, doc.revision!);",
    "export function stampDefaults(doc: Updatable<{ defaultServices: string[] }>) { return doc.save({ defaultServices: [] }, doc.revision!); }",
    'export const stampDefaults = (doc: Updatable<{ defaultServices: string[] }>) => doc["save"]({ defaultServices: [] }, doc.revision!);',
  ]) {
    const problems = readOnlyProblems(
      new Map([
        [update, `${read(update)}\n${helper}\n`],
        [projects, helperCaller],
      ]),
    );
    assert.ok(
      problems.some((p) => p.startsWith(`${update} writes settings in stampDefaults`)),
      `${helper}\n${problems.join("\n")}`,
    );
  }
  // A writer imported under another name, and one exported under another name and imported by that one.
  for (const added of [
    'import { useVaultSettings } from "./settings-store";\nimport { updateDocument as stamp } from "./settings-update";\nexport function useStamp() { const s = useVaultSettings(); return () => void stamp(() => s as never, (v: { defaultServices: string[] }) => ({ ...v, defaultServices: [] })); }',
    'import { useVaultSettings, useSettingsUpdater as useWriter } from "./settings-store";\nexport function useStamp() { const w = useWriter(useVaultSettings()); return () => void w((v) => ({ ...v, defaultServices: [] })); }',
  ]) {
    const problems = readOnlyProblems(
      new Map([
        [
          projects,
          edit(
            projects,
            'import type { TabProject } from "./boxes-view";',
            `import type { TabProject } from "./boxes-view";\n${added}`,
          ),
        ],
      ]),
    );
    assert.ok(
      problems.some((p) => p.startsWith(`${projects} writes settings in useStamp`)),
      `${added}\n${problems.join("\n")}`,
    );
  }
  const reexported = new Map([
    [
      projects,
      edit(
        projects,
        'import type { TabProject } from "./boxes-view";',
        'import type { TabProject } from "./boxes-view";\nexport { updateDocument as stamp } from "./settings-update";',
      ),
    ],
    [store, `${read(store)}\nexport { useSettingsUpdater as useWriter };\n`],
    [
      screen,
      edit(
        screen,
        "const views = useViewChoice();",
        "const views = useViewChoice();\n  void put; void useWriter;",
      ).replace(
        'import { useBoxList } from "./box-list";',
        'import { useBoxList } from "./box-list";\nimport { stamp as put } from "./tab-projects";\nimport { useWriter } from "./settings-store";',
      ),
    ],
  ]);
  const passedOn = readOnlyProblems(reexported);
  for (const name of ["put", "useWriter"])
    assert.ok(
      passedOn.some((p) => p.startsWith(`${screen} writes settings`) && p.endsWith(`: ${name}`)),
      `${name}\n${passedOn.join("\n")}`,
    );
  // A second write of the device settings in the settings store, beside the one helper.
  const second = edit(
    store,
    "export function useViewChoice(",
    "export function useIntroReset() { const d = useSettingsUpdater<DeviceDocument>(useSettings(deviceSettings)); return () => void d((v) => ({ ...v, introDone: false })); }\n\nexport function useViewChoice(",
  );
  const problems = readOnlyProblems(new Map([[store, second]]));
  assert.ok(
    problems.some((p) => p.startsWith(`${store} writes settings in useIntroReset`)),
    problems.join("\n"),
  );
  // And the one helper taken for another value of the device settings.
  const other = edit(store, 'useDeviceSetting("connectionsView")', 'useDeviceSetting("introDone")');
  assert.ok(readOnlyProblems(new Map([[store, other]])).some((p) => p.includes("introDone")));
});

test("N7, N12: the tab's one write is which view it shows, on this device: one hook reads the device settings and changes only that value", () => {
  const store = readFileSync(join(ROOT, "client/settings-store.ts"), "utf8");
  const start = store.indexOf("export function useViewChoice(");
  assert.ok(start >= 0);
  const next = store.indexOf("\nexport ", start + 1);
  const hook = next < 0 ? store.slice(start) : store.slice(start, next);
  // Its one change: the view, through the one helper for the device settings, which keeps every other value (N12).
  assert.match(hook, /const setting = useDeviceSetting\("connectionsView"\);/);
  assert.doesNotMatch(hook, /\.save\(|\.reset\(|\.reload\(|useSettingsUpdater/);
  // Only the settings store reads the device settings in the tab's graph, and only there does the tab take this hook.
  const graph = importGraph("client/connections-screen.tsx");
  for (const [file, code] of graph) {
    if (file !== "client/settings-store.ts") assert.doesNotMatch(code, /useSettings\(deviceSettings\)/, file);
    if (/^client\/connections-/.test(file))
      assert.equal(
        code.match(/\buseViewChoice\(\)/g)?.length ?? 0,
        file === "client/connections-screen.tsx" ? 1 : 0,
        file,
      );
  }
});

test("N6: an account's mark is placed by its position in the settings, the same in every list; its name is always written beside it", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given }) => {
      const accounts = given.claude.state === "read" ? given.claude.value.accounts : [];
      for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
        const v = list(given, state({ pivot, opened: new Set(given.projects.map((p) => p.id)) }));
        const parts = [
          ...v.sections.flatMap((s) => (s.mark === null ? [] : [{ mark: s.mark, name: s.title }])),
          ...v.sections.flatMap((s) =>
            s.rows.flatMap((r) => (r.kind === "route" || r.account === null ? [] : [r.account])),
          ),
          ...projectRows(v).flatMap((r) => (r.more?.account.value ? [r.more.account.value] : [])),
        ];
        for (const part of parts) {
          if (part.mark === null) continue;
          const account = accounts[part.mark.slot];
          assert.ok(account, `slot ${part.mark.slot}`);
          const name = account.label || account.name;
          assert.equal(part.name, name);
          assert.equal(part.mark.initial, [...name][0]!.toUpperCase());
        }
      }
    }),
    params,
  );
});

test("a count and what follows it: the count pill, then what follows as its own quiet text, for a section of the list and a card of the map alike; never joined into one line", () => {
  const card = functionIn("client/connections-screen.tsx", "MapCardView");
  assert.equal(jsxIn(card, "CountPill").length, 1);
  assert.equal(jsxIn(card, "Words").filter((t) => t.children.some((c) => c.endsWith(".extra}"))).length, 1);
  // A section hands both to the folding section of the Boxes tab, which draws the count pill, then the note as its own text.
  assert.match(component("ListSection"), /count=\{section\.rows\.length\}[^]*?note=\{section\.extra\}/);
  const folding = functionIn("client/visuals.tsx", "FoldingSection");
  assert.equal(jsxIn(folding, "CountPill").length, 1);
  assert.equal(jsxIn(folding, "Text").filter((t) => t.children.includes("{note}")).length, 1);
  const screen = readFileSync(join(import.meta.dirname, "..", "client", "connections-screen.tsx"), "utf8");
  assert.deepEqual(screen.match(/·/g) ?? [], []);
});

/**
 * The Connections screen's code, which the checks below read as the compiler parses it
 * (docs/classes/pattern-source-checks.md): a comment or a string is no code to them, a style key counts however it is
 * quoted and a value as the compiler prints it. Each takes other code too, for the mutations that show it.
 */
const SCREEN_FILE = "client/connections-screen.tsx";
const SCREEN = () => readFileSync(join(ROOT, SCREEN_FILE), "utf8");
const screenFunction = (screen: string, name: string) => functionIn(SCREEN_FILE, name, screen);
/** A style written in place, or returned in place by a function of the press state. */
const styleOf = (value: ts.Expression | undefined) =>
  objectOf(value !== undefined && ts.isArrowFunction(value) ? value.body : value);
/** The elements under `node` whose children, as `Jsx.children` reads them, are `children`. */
const holding = (node: ts.Node, tag: string, children: readonly string[]) =>
  jsxIn(node, tag).filter((e) => JSON.stringify(e.children) === JSON.stringify(children));

/** The header line and every row take their column widths from `columns`, worked out once per drawing at the scale, the tab's width and the columns shown. */
function headerCheck(screen: string): void {
  const source = parseSource(SCREEN_FILE, screen);
  // No widths of the screen's own.
  const declared = source.statements.flatMap((s) =>
    ts.isVariableStatement(s)
      ? s.declarationList.declarations.map((d) => d.name.getText())
      : ts.isFunctionDeclaration(s) && s.name !== undefined
        ? [s.name.text]
        : [],
  );
  assert.deepEqual(
    declared.filter((name) => ["COLUMNS", "GLYPH", "WIDE_MIN", "columns", "wideMin"].includes(name)),
    [],
  );
  // Worked out once per drawing, at Paseo's Interface size, the tab's measured width and the columns the list shows, and handed down with the look.
  const tab = screenFunction(screen, "Connections");
  const looks = nodesIn(tab).filter(
    (n): n is ts.VariableDeclaration => ts.isVariableDeclaration(n) && n.name.getText() === "look",
  );
  assert.deepEqual(
    looks.map((d) => [
      d.type === undefined ? null : printed(d.type),
      d.initializer === undefined ? null : printed(d.initializer),
    ]),
    [
      [
        "Look",
        "{ theme, quiet: quietTextColor(theme.colors), scale, widths: columns(scale, width, columnsShown(view.columns))}",
      ],
    ],
  );
  assert.deepEqual(
    returnedJsx(tab).map((root) => root.attributes.get("onLayout")),
    ["(event) => setWidth(event.nativeEvent.layout.width)"],
  );
  assert.equal(nodesIn(source).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "columns").length, 1);
  // The header line is drawn only in the wide layout; a row takes the set of its layout.
  const widths = jsxIn(source, "Cell").map((cell) => cell.attributes.get("width"));
  assert.ok(widths.length >= 7, String(widths.length));
  const named = ["wide", "cols"].flatMap((set) =>
    ["box", "account", "services", "routes", "toggle"].map((column) => `${set}.${column}`),
  );
  assert.deepEqual(
    widths.filter((width) => width === undefined || !named.includes(width)),
    [],
  );
  const header = screenFunction(screen, "ColumnHeader");
  assert.deepEqual(initializers(header, "wide").map(printed), ["look.widths.wide"]);
  const line = screenFunction(screen, "ProjectLine");
  assert.deepEqual(initializers(line, "cols").map(printed), ['look.widths[compact ? "compact" : "wide"]']);
  // Compact, the services column (the last) takes the rest of its line, from the same start in every row.
  assert.deepEqual(
    jsxIn(line, "Cell")
      .filter((c) => c.attributes.get("width") === "cols.services")
      .map((c) => c.attributes.get("grow")),
    ["compact"],
  );
  // So do the routes, on a line of their own compact: their count after the slot of the mark of a route needing a look,
  // the header's name after an empty slot of the same width.
  assert.deepEqual(
    jsxIn(line, "Cell")
      .filter((c) => c.attributes.get("width") === "cols.routes")
      .map((c) => c.attributes.get("grow")),
    ["compact"],
  );
  const markSlots = (node: ts.Node) =>
    jsxIn(node, "View").filter(
      (v) => v.values.has("style") && objectOf(v.values.get("style")).get("width") === "ROUTE_MARK",
    );
  assert.equal(markSlots(line).length, 1);
  // Compact, on a line of their own, the routes keep no empty slot: without a mark the count starts at the text's left
  // edge, as the other lines do (F11).
  let held: ts.Node = markSlots(line)[0]!.node.parent;
  while (ts.isParenthesizedExpression(held)) held = held.parent;
  assert.equal(ts.isConditionalExpression(held) ? printed(held.condition) : "", "compact && !row.routes.attention");
  assert.deepEqual(
    holding(header, "Cell", ["<View>", "{label(columns.routes)}"]).map((c) => [
      c.attributes.get("width"),
      markSlots(c.node).length,
    ]),
    [["wide.routes", 1]],
  );
  // The More / Less button sits in a slot of the toggle column's width, as the header's empty slot does.
  const slots = jsxIn(line, "View").filter(
    (v) => v.values.has("style") && styleOf(v.values.get("style")).get("width") === "cols.toggle",
  );
  assert.deepEqual(
    slots.map((v) => [...styleOf(v.values.get("style"))]),
    [
      [
        ["width", "cols.toggle"],
        ["alignItems", '"flex-end"'],
      ],
    ],
  );
  assert.deepEqual(
    holding(header, "Cell", []).map((c) => [...c.attributes]),
    [[["width", "wide.toggle"]]],
  );
}

/** N8: a compact row's services take a third line exactly where the layout says so, and only below a box or an account. */
function thirdLineCheck(screen: string): void {
  const line = screenFunction(screen, "ProjectLine");
  // The layout's rule, read once; the services stay on the second line without a box or an account to stand under.
  assert.deepEqual(initializers(line, "below").map(printed), [
    "cols.servicesBelow && (row.box !== null || row.account !== null)",
  ]);
  // On the second line without it, on a line of their own under it with it.
  const cells = initializers(line, "cells");
  assert.equal(cells.length, 1);
  assert.equal(childrenOf(cells[0]!).children.at(-1), "{below ? null : services}");
  const third =
    '{below && services !== null ? (<View style={{ flexDirection: "row", alignItems: "center" }}>{services}</View>) : null}';
  const routes =
    '{routesCell !== null ? (<View style={{ flexDirection: "row", alignItems: "center" }}>{routesCell}</View>) : null}';
  const stacked = holding(line, "View", ["<View>", "<View>", third, routes]);
  assert.deepEqual(
    stacked.map((v) => v.elements[1]!.children),
    [["{cells}"]],
  );
  // Drawn there and nowhere else.
  const reads = nodesIn(line).filter(
    (n) =>
      ts.isIdentifier(n) &&
      n.text === "services" &&
      !(ts.isPropertyAccessExpression(n.parent) || ts.isVariableDeclaration(n.parent)),
  );
  assert.deepEqual(
    reads.map((n) => printed(n.parent)),
    ["below ? null : services", "services !== null", "{services}"],
  );
}

/** On a phone: tile labels are never cut, the search spans the width, a title may take two lines. */
function phoneCheck(screen: string): void {
  assert.deepEqual(
    jsxIn(screenFunction(screen, "TileButton"))
      .filter((e) => e.attributes.has("numberOfLines"))
      .map((e) => e.tag),
    [],
  );
  const search = returnedJsx(screenFunction(screen, "Search"));
  assert.deepEqual(
    search.map((root) => [root.tag, root.attributes.get("width")]),
    [["SearchField", 'compact ? "100%" : scale.px(SEARCH_WIDTH)']],
  );
  assert.deepEqual(
    holding(screenFunction(screen, "ProjectLine"), "Words", ["{row.title}"]).map((t) =>
      t.attributes.get("numberOfLines"),
    ),
    ["compact ? 2 : 1"],
  );
}

/** A tile whose settings cannot be read says so in small muted words where the number stands. */
function unreadableTileCheck(screen: string): void {
  const tile = screenFunction(screen, "TileButton");
  assert.deepEqual(initializers(tile, "unreadable").map(printed), ['tile.state === "failed"']);
  assert.deepEqual(
    returnedJsx(tile).map((root) => root.attributes.get("accessibilityLabel")),
    ["CONNECTION_TEXTS.tileLabel(tile)"],
  );
  const value = holding(tile, "Words", ["{tile.value}"]);
  assert.deepEqual(
    value.map((t) => [styleOf(t.values.get("style")).get("color"), t.attributes.get("size"), t.attributes.get("line")]),
    [["unreadable ? words.quiet : words.text", 'unreadable ? "small" : "number"', '"number"']],
  );
}

test("the Connections screen's layout checks read code, not text: a rule kept only in a comment and replaced fails each", () => {
  const screen = SCREEN();
  const cases: [string, (code: string) => void, string, string][] = [
    [
      "header",
      headerCheck,
      'const cols = look.widths[compact ? "compact" : "wide"];',
      "const cols = look.widths.wide;",
    ],
    [
      "third line",
      thirdLineCheck,
      "const below = cols.servicesBelow && (row.box !== null || row.account !== null);",
      "const below = false;",
    ],
    ["phone", phoneCheck, 'width={compact ? "100%" : scale.px(SEARCH_WIDTH)}', "width={scale.px(SEARCH_WIDTH)}"],
    ["tile", unreadableTileCheck, 'const unreadable = tile.state === "failed";', "const unreadable = false;"],
  ];
  for (const [, check] of cases) check(screen);
  const missed = cases.filter(([, check, line, instead]) => {
    try {
      check(commentedOut(screen, line, instead));
      return true;
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      return false;
    }
  });
  assert.deepEqual(
    missed.map(([name]) => name),
    [],
  );
});

test("by projects, the header line and every row take their column widths from one function of the type scale, More and Less too", () => {
  headerCheck(SCREEN());
});

test("N8: on a phone with large text, a row's services take a third line where the layout says so, below its box and account", () => {
  thirdLineCheck(SCREEN());
});

test("one home per text: the tile of the Claude accounts takes its title from SETTINGS_TABS", () => {
  assert.equal(view().tiles[1]!.label, "Claude accounts");
});

test("on a phone: tile labels are never cut, the search spans the width, a title may take two lines (one when wide)", () => {
  phoneCheck(SCREEN());
});

test("in a notice the jump sits at the right end, also when it wraps under the sentence on a phone", () => {
  const right = /<View style=\{\{ marginLeft: "auto" \}\}>\s*<JumpButton/;
  // The tab's notices are drawn by one component (the tab hands each to it: N12's test).
  assert.match(component("NoticeCard"), right);
  assert.match(component("ListSection"), /<NoticeCard\b/);
});

test("a tile whose settings cannot be read says so in small muted words where the number stands, so it never looks like loading", () => {
  unreadableTileCheck(SCREEN());
  // Read aloud: the number before its label, a sentence after it.
  const [, accounts] = view({ claude: { state: "failed" } }).tiles;
  assert.equal(CONNECTION_TEXTS.tileLabel(view().tiles[1]!), "3 Claude accounts");
  assert.equal(CONNECTION_TEXTS.tileLabel(accounts!), "Claude accounts: Can't be read");
});

test("L1: a More line that leads to another tab is pressed as a whole, read with its label, its value and the tab it opens, and shows only a chevron at its right end", () => {
  const details = functionIn("client/connections-screen.tsx", "MoreDetails");
  // The one panel (Facts), on the card's own fill under a line inset by the row's padding, its values where they stand
  // in the Boxes tab (N8), the lines one under the other where the rows take two lines.
  const panels = jsxIn(details, "Facts");
  assert.deepEqual(
    panels.map((f) => ["lines", "inset", "columns", "narrow"].map((name) => f.attributes.get(name))),
    [['"strong"', "inset", undefined, "compact"]],
  );
  // Every line of More, the box's too, leads to its tab as a whole line, whose jump names the tab ("Open in Boxes");
  // none has a jump button with words beside its value.
  assert.deepEqual(initializers(details, "open").map(printed), [
    "(target: Jump): FactJump => ({ label: target.label, onPress: () => onJump(target) })",
  ]);
  const lineObjects = nodesIn(details)
    .filter(ts.isObjectLiteralExpression)
    .map(objectOf)
    .filter((p) => p.has("jump"));
  assert.deepEqual(lineObjects.map((p) => p.get("jump")).sort(), [
    "open(more.account.jump)",
    "open(more.box.jump)",
    "open(more.services.jump)",
  ]);
  // No line of More, with a jump or without, has an action of its own.
  const actions = nodesIn(details).filter(
    (n) =>
      (ts.isPropertyAssignment(n) ||
        ts.isShorthandPropertyAssignment(n) ||
        ts.isPropertySignature(n) ||
        ts.isJsxAttribute(n)) &&
      propertyName(n.name) === "action",
  );
  assert.deepEqual(actions.map(printed), []);
  assert.deepEqual(
    [...jsxIn(details, "JumpButton"), ...jsxIn(details, "Button")].map((b) => b.tag),
    [],
  );
  const screen = parseSource(
    "connections-screen.tsx",
    readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8"),
  );
  const drawsOwn = nodesIn(screen).filter(
    (n) =>
      (ts.isIdentifier(n) && (n.text === "MORE_LABEL" || n.text === "moreLabel")) ||
      ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) && n.name?.getText() === "MoreLine"),
  );
  assert.deepEqual(drawsOwn.map(printed), []);
  // The list's More and the map's card of a project draw the same component.
  for (const name of ["ProjectLine", "MapCardView"])
    assert.equal(jsxIn(functionIn("client/connections-screen.tsx", name), "MoreDetails").length, 1, name);
  // Each jump's label names its tab in Title Case, through openIn.
  const { more } = row(view({}, { opened: new Set(["p-shop"]) }), "web-shop");
  assert.deepEqual(
    [more!.box!.jump.label, more!.account.jump.label, more!.services.jump.label],
    ["Open in Boxes", "Open in Claude Accounts", "Open in Agent Vault"],
  );

  // The line, in Facts: one component draws every line, a button as a whole where it leads to a tab, with the raised
  // surface while pressed; the chevron, in its own column at the line's right end, is an icon with no words.
  const facts = functionIn("client/visuals.tsx", "Facts");
  const factLines = jsxIn(facts, "FactLine");
  assert.deepEqual(
    factLines.map((l) => [l.attributes.get("jump"), l.attributes.get("theme"), l.values.has("style")]),
    [
      ["fact.jump", "theme", true],
      ["fact.jump", "theme", true],
    ],
  );
  assert.deepEqual(initializers(facts, "chevron").map(printed), [
    "fact.jump !== undefined ? <JumpChevron color={quiet} scale={scale}/> : null",
  ]);
  const jumpLabel = nodesIn(facts).filter(
    (n) =>
      (ts.isPropertyAccessExpression(n) && n.name.text === "label" && /\bjump$/.test(printed(n.expression))) ||
      (ts.isElementAccessExpression(n) &&
        ts.isStringLiteralLike(n.argumentExpression) &&
        n.argumentExpression.text === "label" &&
        /\bjump$/.test(printed(n.expression))),
  );
  assert.deepEqual([...jumpLabel.map(printed), ...jsxIn(facts, "Pressable").map((p) => p.tag)], []);
  const line = functionIn("client/visuals.tsx", "FactLine");
  const plain = nodesIn(line).filter(ts.isIfStatement);
  assert.deepEqual(
    plain.map((i) => printed(i.expression)),
    ["jump === undefined"],
  );
  const [own, pressed] = returnedJsx(line);
  assert.deepEqual([own?.tag, own?.attributes, own?.children], ["View", new Map([["style", "frame"]]), ["{children}"]]);
  assert.ok(
    own !== undefined && nodesIn(plain[0]!.thenStatement).includes(own.node),
    "the line without a jump is the if's",
  );
  assert.deepEqual(
    [pressed?.tag, pressed?.attributes],
    [
      "Pressable",
      new Map([
        ["accessibilityRole", '"button"'],
        ["accessibilityLabel", "spoken"],
        ["onPress", "jump.onPress"],
        ["style", '({ pressed }) => ({ ...frame, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })'],
      ]),
    ],
  );
  const chevron = functionIn("client/visuals.tsx", "JumpChevron");
  const column = returnedJsx(chevron);
  assert.deepEqual(
    column.map((c) => [c.tag, objectOf(c.values.get("style")), c.elements.map((e) => [e.tag, e.attributes])]),
    [
      [
        "View",
        new Map([
          ["width", "scale.px(MORE_CHEVRON)"],
          ["alignItems", '"flex-end"'],
        ]),
        [
          [
            "Icon",
            new Map([
              ["name", '"ChevronRight"'],
              ["size", "scale.base"],
              ["color", "color"],
            ]),
          ],
        ],
      ],
    ],
  );
  assert.equal(column[0]!.children.length, 1);
  assert.deepEqual(jsxIn(chevron, "Text").length, 0);

  // In Facts the value wraps inside its own box, which grows; a wide line itself never wraps: the value, its pill,
  // an action that does something here, then the chevron, at the line's right end.
  const flexWraps = (node: ts.Node) =>
    nodesIn(node)
      .filter((n) => ts.isPropertyAssignment(n) && propertyName(n.name) === "flexWrap")
      .map(printed);
  const values = initializers(facts, "value");
  assert.equal(values.length, 1);
  const valueBox = objectOf(jsx(values[0]).values.get("style"));
  assert.deepEqual(
    ["flex", "minWidth", "flexDirection", "flexWrap"].map((name) => valueBox.get(name)),
    ["stacked ? undefined : 1", "0", '"row"', '"wrap"'],
  );
  assert.deepEqual(flexWraps(values[0]!), ['flexWrap: "wrap"']);
  // The wide line is what each fact's line returns after the stacked one, at the end of the map's function.
  const stackedIf = nodesIn(facts).filter(
    (n): n is ts.IfStatement => ts.isIfStatement(n) && printed(n.expression) === "stacked",
  );
  assert.equal(stackedIf.length, 1);
  const block = stackedIf[0]!.parent;
  assert.ok(ts.isBlock(block));
  const after = block.statements.slice(block.statements.indexOf(stackedIf[0]!) + 1);
  assert.ok(after.length === 1 && ts.isReturnStatement(after[0]!), after.map(printed).join());
  const wide = jsx((after[0] as ts.ReturnStatement).expression);
  assert.deepEqual(flexWraps(wide.node), []);
  assert.deepEqual([wide.tag, wide.children], ["View", ["<FactLine>"]]);
  const wideLine = wide.elements[0]!;
  assert.deepEqual(wideLine.children, ["<Text>", "<View>"]);
  const [labelText, valuesBox] = wideLine.elements;
  assert.deepEqual(valuesBox!.children, ["{value}", "{fact.pill}", "{fact.action}", "{chevron}"]);
  // The label takes the label column every tab's More has, the values the rest up to the right end.
  assert.equal(labelText!.attributes.get("style"), "{ ...label, width: moreLabel(scale) }");
  assert.equal(
    valuesBox!.attributes.get("style"),
    '{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: MORE_GAP}',
  );
  // On a phone the chevron stays at the line's right end, after the label, the value and the pill's line.
  const stacked = nodesIn(stackedIf[0]!.thenStatement).filter(ts.isReturnStatement);
  assert.equal(stacked.length, 1);
  const stackedLine = jsx(stacked[0]!.expression).elements;
  assert.deepEqual(
    stackedLine.map((l) => [l.tag, l.children]),
    [["FactLine", ["<View>", "{chevron}"]]],
  );
});

test("L1: a More line that leads to another tab says its label, its value and the tab it opens, wide and stacked alike", () => {
  const model = connectionsModel(inputs());
  const opened = connectionsView(model, state({ opened: new Set(model.projects.map((p) => p.id)) }));
  // Each line as the screen hands it to Facts: its label, its value drawn as a piece, the spoken value, the jump.
  const piece = {} as ReactElement;
  const said = (part: { label: string; spoken: string; jump: Jump }) =>
    spokenLine({
      label: part.label,
      value: piece,
      spoken: part.spoken,
      jump: { label: part.jump.label, onPress() {} },
    });
  const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
  let lines = 0;
  const check = (text: string, label: string, values: readonly string[], target: string) => {
    lines++;
    assert.ok(text.startsWith(`${label}: `), text);
    for (const value of values) assert.ok(text.includes(value), `${text}: no ${value}`);
    assert.ok(text.endsWith(target), text);
    assert.ok(
      text.indexOf(label) < text.indexOf(values[0]!) && text.lastIndexOf(values.at(-1)!) < text.lastIndexOf(target),
      text,
    );
  };
  for (const r of projectRows(opened)) {
    const more = r.more!;
    // A dash is read as the word it stands for.
    const word = (shown: string, nothing: string) => (shown === CONNECTION_TEXTS.blank ? nothing : shown);
    if (more.box !== null) check(said(more.box), "Box", [word(more.box.value.word, BOX_TEXTS.noBox)], "Open in Boxes");
    // An account: its name, then how it is used; without one, how it gets none.
    const account =
      more.account.value === null ? [more.account.how] : [more.account.value.name, lower(more.account.how)];
    check(said(more.account), "Claude account", account, "Open in Claude Accounts");
    check(
      said(more.services),
      "Services",
      more.services.chips.length > 0
        ? more.services.chips
        : [word(more.services.none!, CONNECTION_TEXTS.serviceCount(0))],
      "Open in Agent Vault",
    );
  }
  assert.equal(lines, 12, "every jump line of the four projects' More");
  const shop = row(opened, "web-shop").more!;
  assert.deepEqual(
    [said(shop.box!), said(shop.account), said(shop.services)],
    [
      "Box: Running. Open in Boxes",
      "Claude account: Work, the active account. Open in Claude Accounts",
      "Services: bundle observability, github, stripe. Open in Agent Vault",
    ],
  );
  assert.equal(said(row(opened, "research-notes").more!.services), "Services: No services. Open in Agent Vault");
  assert.equal(
    said(row(opened, "billing-api").more!.account),
    `Claude account: ${BOX_TEXTS.noAccount}. Open in Claude Accounts`,
  );
  // A value that ends a sentence by itself gets no second stop.
  const loading = row(view({ vault: { state: "reading" } }, { opened: new Set(["p-shop"]) }), "web-shop").more!;
  assert.equal(said(loading.services), "Services: Checking… Open in Agent Vault");
  // A text value says itself.
  assert.equal(
    spokenLine({ label: "Box", value: "Running", jump: { label: "Open in Boxes", onPress() {} } }),
    "Box: Running. Open in Boxes",
  );

  // The screen passes the view model's spoken values on: every line of More with a jump says the same part's spoken value.
  const details = functionIn("client/connections-screen.tsx", "MoreDetails");
  const lineObjects = nodesIn(details)
    .filter(ts.isObjectLiteralExpression)
    .map(objectOf)
    .filter((p) => p.has("jump"));
  assert.equal(lineObjects.length, 3);
  for (const p of lineObjects) {
    const part = p.get("jump")!.match(/^open\(more\.(box|account|services)\.jump\)$/)?.[1];
    assert.ok(part !== undefined, p.get("jump"));
    assert.equal(p.get("spoken"), `more.${part}.spoken`);
  }
  // Facts works the text out once per line, with spokenLine, and the wide and the stacked line both say it.
  const facts = functionIn("client/visuals.tsx", "Facts");
  assert.deepEqual(initializers(facts, "spoken").map(printed), ["spokenLine(fact)"]);
  const factLines = jsxIn(facts, "FactLine");
  assert.equal(factLines.length, 2);
  for (const line of factLines)
    assert.deepEqual([line.attributes.get("jump"), line.attributes.get("spoken")], ["fact.jump", "spoken"]);
  // The pressed line is read as that text, and nothing else in it is read apart from it.
  const pressables = jsxIn(functionIn("client/visuals.tsx", "FactLine"), "Pressable");
  assert.equal(pressables.length, 1);
  assert.equal(pressables[0]!.attributes.get("accessibilityLabel"), "spoken");
});

test("L1: a More line whose value is a piece cannot lead to another tab without its spoken value: the type needs it", () => {
  const piece = {} as ReactElement;
  const jump = { label: "Open in Boxes", onPress() {} };
  const lines: Fact[] = [
    { label: "Box", value: "Running", jump },
    { label: "Box", value: piece, spoken: "Running", jump },
    { label: "Box", value: piece },
  ];
  // @ts-expect-error a piece with a jump and no spoken value would be read as the tab alone
  const silent: Fact = { label: "Box", value: piece, jump };
  assert.equal(silent.label, "Box");
  assert.deepEqual(lines.map(spokenLine), ["Box: Running. Open in Boxes", "Box: Running. Open in Boxes", "Box"]);
});

test("the tab leaves room below its last card, so Paseo's own Details heading does not stick to it", () => {
  assert.match(component("Connections"), /marginBottom: BOTTOM_SPACE/);
  const screen = readFileSync(join(import.meta.dirname, "..", "client", "connections-screen.tsx"), "utf8");
  assert.ok(Number(screen.match(/^const BOTTOM_SPACE = (\d+);/m)?.[1]) >= 24);
});

test("the search field shows focus on its round edge, not as a square outline inside it", () => {
  // The tab's search is the search field block.
  assert.match(component("Search"), /<SearchField\b/);
  const search = component("SearchField", "words.tsx");
  // The input itself draws no outline on the web ...
  assert.match(search, /<TextInput[^]*?style=\{\{[^}]*outlineWidth: 0[^}]*\}\}/);
  // ... the round field does, while the input has focus.
  assert.match(search, /onFocus=\{\(\) => setFocused\(true\)\}/);
  assert.match(search, /onBlur=\{\(\) => setFocused\(false\)\}/);
  assert.match(search, /borderColor: focused \? theme\.colors\.foreground : themeLineColor\(theme\.colors\)/);
  assert.match(search, /outlineWidth: focused \? 1 : 0/);
});

test("the list names every jump in one place, and the screen works out the stronger colours once per drawing", () => {
  const list = readFileSync(join(ROOT, "client/connections-list.ts"), "utf8");
  const jumps = list.slice(list.indexOf("const JUMPS = {"), list.indexOf("} as const satisfies Record<string, Jump>;"));
  assert.ok(jumps.length > 0);
  assert.equal(list.match(/\btab: "/g)?.length, jumps.match(/\btab: "/g)?.length);
  assert.doesNotMatch(list, /\?\.mark \?/);
  const screen = readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8");
  assert.equal(
    nodesIn(parseSource("connections-screen.tsx", screen)).filter(
      (n) => ts.isCallExpression(n) && printed(n.expression) === "quietTextColor",
    ).length,
    1,
  );
});

test("each section of the list is one card, the Boxes tab's (AttentionCard), its projects lines in it, never a card of their own", () => {
  const list = component("ListSection");
  // The rows in the Boxes tab's card, or what the section says without rows in the same card; nothing else draws one.
  assert.equal(list.match(/<AttentionCard\b/g)?.length, 2);
  assert.match(component("ListSection", "boxes-screen.tsx"), /<AttentionCard\b/);
  assert.doesNotMatch(list, /\bcards\b|PROJECT_CARD|gap:/);
  const project = functionIn("client/connections-screen.tsx", "ProjectLine");
  assert.deepEqual(initializers(project, "card").map(printed), ["LIST_ROW"]);
  // No edge, line or fill of its own: the section's card gives them, and divides its lines.
  assert.deepEqual(nodesIn(project).filter(ts.isSpreadAssignment).map(printed), []);
  assert.deepEqual(
    nodesIn(project)
      .filter(
        (n) => ts.isPropertyAssignment(n) && /^(border|backgroundColor)/.test(propertyName(n.name) ?? printed(n.name)),
      )
      .map(printed),
    [],
  );
  assert.doesNotMatch(component("ProjectLine"), /\b(cardEdge|openEdge)\(/);
  assert.match(component("ProjectLine"), /minHeight: card\.minHeight/);
  // Wide, the column names are the first line of the card by projects, the projects after them.
  assert.match(
    component("Connections"),
    /<ListSection[^]*?section\.key === "projects" && !compact[^]*?<ColumnHeader key="columns"[^]*?<ProjectLine/,
  );
  assert.match(component("ColumnHeader"), /paddingHorizontal: LIST_ROW\.paddingX/);
});

test("compact, as on a phone, every value of a row stands under its column's name, as Boxes' More stacks a label over its value", () => {
  // Compact has no header line, so a cell that shows only the dash would not say what it is.
  assert.match(component("Connections"), /<ProjectLine\b[^>]*?columns=\{view\.columns\}/);
  const line = component("ProjectLine");
  for (const cell of ["box", "account", "services", "routes"])
    assert.match(line, new RegExp(`<Named name=\\{columns\\.${cell}\\} compact=\\{compact\\}`), cell);
  const named = component("Named");
  // Wide, the header line names the columns: the value alone. Compact, the name above it, in the quiet words of a label.
  assert.match(named, /if \(!compact \|\| name === null\) return <>\{children\}<\/>;/);
  assert.match(named, /<Words[^>]*?style=\{\{ color: quiet \}\}[^>]*?>\s*\{name\}\s*<\/Words>\s*\{children\}/);
});

test("each section folds away by its heading, as a folding section of the Boxes tab, and a pick shows its project unfolded", () => {
  assert.match(
    component("ListSection"),
    /<FoldingSection\b[^]*?collapsed=\{section\.collapsed\}[^]*?label=\{section\.label\}/,
  );
  assert.match(component("ListSection", "boxes-screen.tsx"), /<FoldingSection\b/);
  assert.match(component("Connections"), /onFold=\{\(\) => setState\(\(s\) => toggleSection\(s, section\.key\)\)\}/);
  const open = view({}, { pivot: "accounts" });
  assert.ok(open.sections.length > 1);
  for (const section of open.sections) {
    assert.equal(section.collapsed, false, section.key);
    // Read as the title, the count and what follows it ("Work, 2 projects, active account").
    assert.equal(
      section.label,
      `${section.title}, ${section.count}${section.extra === null ? "" : `, ${section.extra.toLowerCase()}`}`,
    );
  }
  assert.ok(
    open.sections.some((section) => section.extra !== null && section.label.endsWith(section.extra.toLowerCase())),
  );
  const key = open.sections[0]!.key;
  const folded = toggleSection(state({ pivot: "accounts" }), key);
  const v = connectionsView(connectionsModel(INPUTS), folded);
  assert.deepEqual(
    v.sections.map((s) => [s.key, s.collapsed]),
    open.sections.map((s) => [s.key, s.key === key]),
  );
  // Folding keeps the rows: only the heading shows, and the count stays.
  assert.deepEqual(v.sections[0]!.rows, open.sections[0]!.rows);
  assert.deepEqual(toggleSection(folded, key).folded, new Set());
  // By projects the one section reads its count as the number alone.
  assert.equal(view().sections[0]!.label, `${CONNECTION_TEXTS.projects}, ${view().sections[0]!.rows.length}`);
  // A pick pressed shows its project in the list by projects, unfolded.
  const hidden = toggleSection(state(), "projects");
  assert.equal(showProject(hidden, "p-shop").folded.has("projects"), false);
});

test("a cell without a box, services or routes shows the dash and is read as its word; More shows and reads the same", () => {
  assert.equal(CONNECTION_TEXTS.blank, "\u2014");
  const found = { box: 0, services: 0, routes: 0, words: 0 };
  // The fixtures with and without routes: between them a project without a box, without services, without routes.
  const rows = [INPUTS, inputs(ROUTES)].flatMap((given) => {
    const model = connectionsModel(given);
    return projectRows(connectionsView(model, state({ opened: new Set(model.projects.map((p) => p.id)) })));
  });
  for (const r of rows) {
    const more = r.more!;
    if (r.said.box === BOX_TEXTS.noBox) {
      found.box++;
      assert.deepEqual(r.box, { word: CONNECTION_TEXTS.blank, dot: null }, r.title);
      assert.deepEqual(more.box!.value, r.box, r.title);
      assert.equal(more.box!.spoken, BOX_TEXTS.noBox, r.title);
    } else assert.equal(r.box?.word ?? null, r.said.box, r.title);
    if (r.said.services === CONNECTION_TEXTS.serviceCount(0)) {
      found.services++;
      assert.equal(r.services, CONNECTION_TEXTS.blank, r.title);
      // Head and panel say the same for it: the dash, read as "No services".
      assert.equal(more.services.none, CONNECTION_TEXTS.blank, r.title);
      assert.equal(more.services.spoken, r.said.services, r.title);
    } else assert.equal(r.services, r.said.services, r.title);
    if (r.said.routes === CONNECTION_TEXTS.routeCount(0)) {
      found.routes++;
      assert.equal(r.routes!.word, CONNECTION_TEXTS.blank, r.title);
    } else {
      found.words++;
      // A route that needs a look is read with its mark's words, as the mark is part of the cell.
      assert.equal(r.said.routes, CONNECTION_TEXTS.routesSaid(r.routes!.word, r.routes!.attention), r.title);
      if (r.routes!.attention) assert.match(r.said.routes!, /, needs a look$/, r.title);
    }
  }
  assert.ok(found.box > 0 && found.services > 0 && found.routes > 0 && found.words > 0, JSON.stringify(found));
  // The screen reads each cell as its word, and writes no dash of its own.
  const line = component("ProjectLine");
  for (const cell of ["box", "services", "routes"])
    assert.match(line, new RegExp(`said=\\{row\\.said\\.${cell} \\?\\? undefined\\}`));
  assert.match(component("Cell"), /accessibilityLabel=\{said\}/);
  assert.doesNotMatch(readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8"), /[\u2013\u2014]/);
});

// ---- Routes ------------------------------------------------------------------------------------

/** The rule of the route from web-shop to research-notes, which works. */
const ROUTE_SHOP_NOTES = valueOf(ROUTES.messages).pairs[0]!;

test("routes: a fourth tile counts them and marks that one needs a look; each row says how many routes it has", () => {
  const v = view(ROUTES);
  assert.deepEqual(
    v.tiles.map((t) => [t.pivot, t.label, t.value, t.attention]),
    [
      ["projects", "Projects", "4", false],
      ["accounts", "Claude accounts", "3", false],
      ["services", "Services", "4", false],
      ["routes", "Routes", "6", true],
    ],
  );
  // Read aloud: the number, the label, and that one needs a look.
  assert.equal(CONNECTION_TEXTS.tileLabel(v.tiles[3]!), "6 Routes, needs a look");
  assert.equal(CONNECTION_TEXTS.tileLabel(v.tiles[0]!), "4 Projects");
  // A route touches both its projects; the one within web-shop counts once; one that does not work marks the row.
  assert.deepEqual(
    projectRows(v).map((r) => [r.title, r.routes]),
    [
      ["billing-api", { word: "1 route", attention: true }],
      ["blog", { word: "1 route", attention: true }],
      ["research-notes", { word: "3 routes", attention: true }],
      ["web-shop", { word: "5 routes", attention: true }],
    ],
  );
  // Without a route: no number to look at, said in words.
  assert.deepEqual(row(view(), "web-shop").routes, { word: CONNECTION_TEXTS.blank, attention: false });
  assert.equal(row(view(), "web-shop").said.routes, "No routes");
  const working = view({
    ...ROUTES,
    messages: read({ ...valueOf(ROUTES.messages), pairs: [ROUTE_SHOP_NOTES] }),
  });
  assert.deepEqual(
    [row(working, "web-shop").routes, working.tiles[3]!.attention],
    [{ word: "1 route", attention: false }, false],
  );
});

test("More shows a project's routes: out and in, each with the other project and its pill, why one does not work, and the one within it", () => {
  const v = view(ROUTES, { opened: new Set(["p-shop", "p-notes"]) });
  const working = { tone: "success", word: "Working" };
  const broken = { tone: "warning", word: "Not working" };
  assert.deepEqual(row(v, "web-shop").more!.routes, [
    {
      key: "to:p-gone",
      label: "Routes to",
      partner: { id: "p-gone", title: "p-gone", listed: false },
      text: null,
      pill: broken,
      reason: "Paseo no longer lists the receiving project.",
    },
    {
      key: "to:p-notes",
      label: "",
      partner: { id: "p-notes", title: "research-notes", listed: true },
      text: null,
      pill: working,
      reason: null,
    },
    {
      key: "from:p-blog",
      label: "Routes from",
      partner: { id: "p-blog", title: "blog", listed: true },
      text: null,
      pill: broken,
      reason: "blog doesn't have the messages service, so its agents can't send or answer messages.",
    },
    {
      key: "from:p-notes",
      label: "",
      partner: { id: "p-notes", title: "research-notes", listed: true },
      text: null,
      pill: working,
      reason: null,
    },
    {
      key: "within",
      label: "Within this project",
      partner: null,
      text: "Between its own agents",
      pill: working,
      reason: null,
    },
  ]);
  assert.deepEqual(
    row(v, "research-notes").more!.routes.map((line) => [
      line.key,
      line.label,
      line.partner?.title ?? line.text,
      line.pill?.word ?? null,
    ]),
    [
      ["to:p-shop", "Routes to", "web-shop", "Working"],
      ["from:p-billing", "Routes from", "billing-api", "Not working"],
      ["from:p-shop", "", "web-shop", "Working"],
    ],
  );
});

test("while messages are off or the job is turned off: every route's pill says so, and one sentence above says it once, with the jump to the Messages tab", () => {
  const values = valueOf(ROUTES.messages);
  const off = view({ ...ROUTES, messages: read({ ...values, stage2Enabled: false }) }, { opened: new Set(["p-shop"]) });
  assert.deepEqual(off.notices, [
    {
      key: "messages",
      text: "Messages between projects are off.",
      hint: "Turn them on in the Messages tab.",
      jump: { label: "Open in Messages", tab: "messages" },
    },
  ]);
  // The pill says it; the reason is not repeated on every line.
  for (const line of row(off, "web-shop").more!.routes.filter((l) => l.pill !== null))
    assert.deepEqual([line.pill, line.reason], [{ tone: "muted", word: "Off" }, null], line.key);
  assert.equal(off.tiles[3]!.attention, false);
  // Turned off: the phase's sentence, which names no Switchboard (MT1).
  const turnedOff = view({ ...ROUTES, messages: read({ ...values, activeIn: "not-here" }) });
  assert.deepEqual(turnedOff.notices, [
    {
      key: "messages",
      text: "This job is off.",
      hint: "Turn it on in the Messages tab.",
      jump: { label: "Open in Messages", tab: "messages" },
    },
  ]);
  // The routes could not be checked: said once, with where to look.
  const unchecked = view({ ...ROUTES, notes: { state: "failed" } });
  assert.deepEqual(unchecked.notices, [
    {
      key: "messages",
      text: "The routes can't be checked right now.",
      hint: "The Messages tab says what is wrong.",
      jump: { label: "Open in Messages", tab: "messages" },
    },
  ]);
  // The Agent Vault settings can't be read, so no route can be checked: one sentence per source, the Agent Vault
  // tab's, never a second one that sends the reader to the Messages tab, which cannot say it.
  const vaultNotice = {
    key: "vault",
    text: "The Agent Vault settings can't be read.",
    hint: "The Agent Vault tab says what is wrong.",
    jump: { label: "Open in Agent Vault", tab: "vault" },
  };
  const noVault = view({ ...ROUTES, vault: { state: "failed" } });
  assert.ok(noVault.sections.flatMap((s) => s.rows).length > 0);
  assert.ok(
    connectionsModel(inputs({ ...ROUTES, vault: { state: "failed" } })).routes!.some((r) => r.state.word === "Unknown"),
  );
  assert.deepEqual(noVault.notices, [vaultNotice]);
  // A read of the Messages tab that fails too still has its own sentence.
  assert.deepEqual(view({ ...ROUTES, vault: { state: "failed" }, listener: { state: "failed" } }).notices, [
    vaultNotice,
    unchecked.notices[0],
  ]);
  // Without a route, nothing to say: off holds up no route.
  assert.deepEqual(view({ messages: read({ ...values, pairs: [], stage2Enabled: false }) }).notices, []);
  assert.deepEqual(view(ROUTES).notices, []);
});

test("inactive-safe: while the job is not here, one sentence of its phase says so above every list and the map, with routes or none, messages on or off; every route's pill is the phase's", () => {
  const values = valueOf(ROUTES.messages);
  const jump = { label: "Open in Messages", tab: "messages" };
  // Turned off.
  const phases = [
    {
      jobStatus: JOB_ACTIVE,
      notice: { key: "messages", text: "This job is off.", hint: "Turn it on in the Messages tab.", jump },
      pill: "Off",
    },
  ];
  for (const { jobStatus, notice, pill } of phases) {
    for (const stage2Enabled of [true, false]) {
      for (const pairs of [values.pairs, []]) {
        const given = {
          ...ROUTES,
          jobStatus,
          messages: read({ ...values, activeIn: "not-here" as const, stage2Enabled, pairs }),
        };
        const what = `${pill}: messages ${stage2Enabled ? "on" : "off"}, ${pairs.length} rules`;
        for (const pivot of ["projects", "accounts", "services", "routes"] as Pivot[])
          assert.deepEqual(view(given, { pivot }).notices, [notice], `${what}, ${pivot}`);
        const model = connectionsModel(inputs(given));
        assert.deepEqual(mapView(model, null).notices, [notice], what);
        for (const route of model.routes!)
          assert.deepEqual([route.state.word, route.state.tone], [pill, "muted"], `${what}: ${route.key}`);
      }
    }
  }
});

test("the messages document still loading or not readable: its tile, its column and More say so, never that there is no route", () => {
  const loading = view({ ...ROUTES, messages: { state: "reading" } }, { opened: new Set(["p-shop"]) });
  assert.deepEqual([loading.tiles[3]!.count, loading.tiles[3]!.state, loading.tiles[3]!.value], [null, "reading", "…"]);
  assert.equal(loading.columns.routes, "Routes");
  assert.deepEqual(row(loading, "web-shop").routes, { word: "Checking…", attention: false });
  assert.deepEqual(
    row(loading, "web-shop").more!.routes.map((l) => [l.label, l.text]),
    [
      ["Routes to", "Checking…"],
      ["Routes from", "Checking…"],
    ],
  );
  assert.deepEqual(loading.notices, []);
  assert.deepEqual(view({ ...ROUTES, messages: { state: "reading" } }, { pivot: "routes" }).empty, {
    label: "Checking…",
    hint: null,
  });
  const unreadable = view({ ...ROUTES, messages: { state: "failed" } }, { opened: new Set(["p-shop"]) });
  assert.deepEqual([unreadable.tiles[3]!.state, unreadable.tiles[3]!.value], ["failed", "Can't be read"]);
  assert.equal(unreadable.columns.routes, null);
  for (const r of projectRows(unreadable)) assert.equal(r.routes, null, r.title);
  assert.deepEqual(
    row(unreadable, "web-shop").more!.routes.map((l) => [l.label, l.text]),
    [
      ["Routes to", "Can't be read right now"],
      ["Routes from", "Can't be read right now"],
    ],
  );
  assert.deepEqual(unreadable.notices, [
    {
      key: "messages",
      text: "The messages settings can't be read.",
      hint: "The Messages tab says what is wrong.",
      jump: { label: "Open in Messages", tab: "messages" },
    },
  ]);
  const byRoutes = view({ ...ROUTES, messages: { state: "failed" } }, { pivot: "routes" });
  assert.deepEqual([byRoutes.sections, byRoutes.empty], [[], null]);
  for (const v of [loading, unreadable])
    for (const none of ["No routes", "No project"]) assert.ok(!stringsIn(v).includes(none), none);
});

test("by routes: every route once, those that need a look first, each with its two projects, why it does not work or what it allows, and its pill", () => {
  const v = view(ROUTES, { pivot: "routes" });
  assert.deepEqual(
    v.tiles.map((t) => t.chosen),
    [false, false, false, true],
  );
  assert.deepEqual(
    v.sections.map((s) => [s.key, s.title, s.count, s.empty]),
    [["routes", "Routes", "6", null]],
  );
  assert.deepEqual(
    v.sections[0]!.rows.map((r) =>
      r.kind === "route" ? [r.title, r.from.title, r.to.title, r.within, r.hint, r.pill.word] : r.kind,
    ),
    [
      [
        "billing-api to research-notes",
        "billing-api",
        "research-notes",
        false,
        "This route has more than one rule, so none applies; remove one.",
        "Not working",
      ],
      [
        "blog to web-shop",
        "blog",
        "web-shop",
        false,
        "blog doesn't have the messages service, so its agents can't send or answer messages.",
        "Not working",
      ],
      [
        "web-shop to p-gone",
        "web-shop",
        "p-gone",
        false,
        "Paseo no longer lists the receiving project.",
        "Not working",
      ],
      [
        "research-notes to web-shop",
        "research-notes",
        "web-shop",
        false,
        "Agents in research-notes may message web-shop.",
        "Working",
      ],
      [
        "web-shop to research-notes",
        "web-shop",
        "research-notes",
        false,
        "Agents in web-shop may message research-notes.",
        "Working",
      ],
      [
        "web-shop within this project",
        "web-shop",
        "web-shop",
        true,
        "Agents in web-shop may message each other.",
        "Working",
      ],
    ],
  );
  // The search finds a route by either of its projects; nothing found is said in one sentence.
  const blog = view(ROUTES, { pivot: "routes", search: " BLOG " });
  assert.deepEqual(
    blog.sections[0]!.rows.map((r) => r.title),
    ["blog to web-shop"],
  );
  assert.deepEqual(view(ROUTES, { pivot: "routes", search: "zz" }).empty, { label: "No route matches.", hint: null });
  // No route yet: the section says so.
  const none = view({}, { pivot: "routes" });
  assert.deepEqual(
    none.sections.map((s) => [s.count, s.rows.length, s.empty]),
    [["0", 0, "No project may message another yet."]],
  );
  // A host without projects says that, as every list does.
  assert.deepEqual(view({ ...ROUTES, projects: [] }, { pivot: "routes" }).empty, {
    label: BOX_TEXTS.noProjects,
    hint: BOX_TEXTS.noProjectsHint,
  });
});

test("N2 for routes: no address, port or token of the messages document or the listener reaches the list, in any order with every row opened", () => {
  const values = valueOf(ROUTES.messages);
  const given = inputs({
    ...ROUTES,
    messages: read({ ...values, agentAddress: "http://agents.example:18787" }),
    notes: read(
      values.pairs.map(({ fromProject, toProject, provider, model, mode }) => ({
        rule: { fromProject, toProject, provider, model, mode },
        notes: [{ kind: "to-no-root" as const, text: pairNoteText["to-no-root"] }],
      })),
    ),
  });
  for (const pivot of ["projects", "accounts", "services", "routes"] as Pivot[]) {
    const all = stringsIn(list(given, state({ pivot, opened: new Set(given.projects.map((p) => p.id)) })));
    for (const secret of ["192.0.2.10", "8787", "agents.example", "tok_secret"])
      assert.equal(
        all.find((text) => text.includes(secret)),
        undefined,
        `${pivot}: ${secret}`,
      );
  }
});

// ---- Routes on the screen ----------------------------------------------------------------------

/**
 * The screen's reads of the routes, on its code or other code (the mutations), read as the compiler parses it: the
 * messages document, and the two reads of a route's state through their one home with the Messages tab's keys, each
 * once, as often as the box list is read (its `pace`), handed to the model as the view models take them.
 */
function routeReadsCheck(screen: string): void {
  const tab = screenFunction(screen, "Connections");
  const declared = nodesIn(tab).filter(
    (n): n is ts.VariableDeclaration =>
      ts.isVariableDeclaration(n) && n.initializer !== undefined && printed(n.initializer) === "useBoxList(host.id)",
  );
  assert.deepEqual(
    declared.map((d) => printed(d.name)),
    ["{ answer, pending, pace }"],
  );
  const calls = (name: string) =>
    nodesIn(tab).filter((n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === name);
  assert.deepEqual(
    calls("usePairNotes").map((c) => c.arguments.map(printed)),
    [["messages", "pace"]],
    "usePairNotes",
  );
  assert.deepEqual(
    calls("useListenerStatus").map((c) => c.arguments.map(printed)),
    [["messages", "jobStatus", "pace"]],
    "useListenerStatus",
  );
  assert.deepEqual(initializers(tab, "messages").map(printed), ["loaded(messagesDocument)"]);
  assert.deepEqual(initializers(tab, "messagesDocument").map(printed), ["useSettings(messagesDefinition)"]);
  // Where the job is: the one read of the job's status, with the other tabs' key (the document's revision).
  assert.deepEqual(initializers(tab, "jobStatus").map(printed), [
    'useJobStatus(messages, messagesDocument.status === "ready" ? (messagesDocument.revision ?? null) : null)',
  ]);
  const model = calls("connectionsModel");
  assert.equal(model.length, 1);
  const given = objectOf(model[0]!.arguments[0]);
  assert.deepEqual(
    ["messages", "notes", "listener", "jobStatus"].map((key) => given.get(key)),
    ["messages", "notesRead(notes)", "known(listener)", "jobStatus"],
  );
  // The hooks come from their one home, the screen makes no query of its own.
  const source = parseSource(SCREEN_FILE, screen);
  const from = source.statements
    .filter(ts.isImportDeclaration)
    .find((d) => printed(d.moduleSpecifier) === '"./sb-route-reads"');
  assert.ok(
    from !== undefined &&
      printed(from.importClause!).includes("usePairNotes") &&
      printed(from.importClause!).includes("useListenerStatus"),
  );
  assert.deepEqual(calls("useQuery").length + calls("useRpc").length, 0);
}

test("the screen reads the messages document and a route's two reads with the Messages tab's keys, as often as it reads the box list", () => {
  const screen = SCREEN();
  routeReadsCheck(screen);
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
  ]) {
    assert.throws(() => routeReadsCheck(commentedOut(screen, line!, instead!)), assert.AssertionError, line);
  }
  // The box list's pace is the one its query reads at.
  const hook = functionIn("client/box-list.ts", "useBoxList");
  assert.deepEqual(initializers(hook, "pace").map(printed), ["paceOf(query.data)"]);
  assert.equal(
    objectOf(
      nodesIn(hook).find((n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "useQuery")!
        .arguments[0],
    ).get("refetchInterval"),
    "(q) => paceOf(q.state.data)",
  );
});

test("each kind of row is drawn by its own line, which takes that kind alone: a project's, a pick's and a route's", () => {
  const rowType = (name: string) => {
    const [props] = screenFunction(SCREEN(), name).parameters;
    const type = props?.type;
    assert.ok(type !== undefined && ts.isTypeLiteralNode(type), name);
    const row = type.members.find(
      (m): m is ts.PropertySignature => ts.isPropertySignature(m) && m.name.getText() === "row",
    );
    return row?.type === undefined ? null : printed(row.type);
  };
  assert.deepEqual(["ProjectLine", "PickLine", "RouteLine"].map(rowType), ["ProjectRow", "PickRow", "RouteRow"]);
  const tab = screenFunction(SCREEN(), "Connections");
  for (const line of ["ProjectLine", "PickLine", "RouteLine"])
    assert.deepEqual(
      jsxIn(tab, line).map((e) => e.attributes.get("row")),
      ["row"],
      line,
    );
  // A route's line names both its projects in 14/600, each with its mark, and says what it is once, as its title.
  const route = screenFunction(SCREEN(), "RouteLine");
  assert.deepEqual(
    jsxIn(route, "RouteEnd").map((e) => e.attributes.get("end")),
    ["row.from", "row.to"],
  );
  const end = screenFunction(SCREEN(), "RouteEnd");
  assert.deepEqual(jsxIn(end, "ProjectMark").length, 1);
  assert.deepEqual(
    jsxIn(end, "Words").map((t) => [
      t.attributes.get("numberOfLines"),
      t.attributes.get("size"),
      t.attributes.get("line"),
      t.attributes.get("weight"),
    ]),
    [["1", '"base"', undefined, '"semibold"']],
  );
  assert.ok(jsxIn(route).some((e) => e.attributes.get("accessibilityLabel") === "row.title"));
});

const PILL_FILE = "client/route-pill.tsx";
const SHEET_FILE = "client/connections-sheet.tsx";

test("a route's pill stands in a slot as wide as the widest of the route words, wherever a route stands: More's lines, the list by routes and the sheet's ticks", () => {
  const code = readFileSync(join(ROOT, PILL_FILE), "utf8");
  const pill = functionIn(PILL_FILE, "RoutePill", code);
  assert.deepEqual(initializers(pill, "sizers").map(printed), [
    'ROUTE_WORDS.map((word) => <StatusPill key={word} tone="muted" label={word} theme={theme}/>)',
  ]);
  assert.deepEqual(
    returnedJsx(pill).map((e) => [e.tag, e.attributes.get("sizers"), e.attributes.get("align")]),
    [["WordSlot", "sizers", "align"]],
  );
  const source = parseSource(PILL_FILE, code);
  const words = source.statements
    .filter(ts.isImportDeclaration)
    .find((d) => printed(d.moduleSpecifier) === '"./sb-routes"');
  assert.ok(words !== undefined && printed(words.importClause!).includes("ROUTE_WORDS"));
  // No other slot or state pill on the screen or the sheet: every route's pill is this one, imported from its one home.
  for (const file of [SCREEN_FILE, SHEET_FILE]) {
    const own = parseSource(file, readFileSync(join(ROOT, file), "utf8"));
    assert.deepEqual(
      [...jsxIn(own, "WordSlot"), ...jsxIn(own, "StatusPill")].map((e) => e.tag),
      [],
      file,
    );
    const from = own.statements
      .filter(ts.isImportDeclaration)
      .find((d) => printed(d.moduleSpecifier) === '"./route-pill"');
    assert.ok(from !== undefined && printed(from.importClause!).includes("RoutePill"), file);
    assert.ok(!nodesIn(own).some((n) => ts.isFunctionDeclaration(n) && n.name?.text === "RoutePill"), file);
  }
  assert.ok(
    jsxIn(functionIn(SCREEN_FILE, "MoreDetails"), "RoutePill").length === 1 &&
      jsxIn(functionIn(SCREEN_FILE, "RouteLine"), "RoutePill").length === 1,
  );
  assert.deepEqual(
    jsxIn(functionIn(SHEET_FILE, "TickRow"), "RoutePill").map((e) => e.attributes.get("pill")),
    ["tick.pill"],
  );
});

test("the tiles: the fourth counts the routes and marks in the warning colour that one needs a look; on a phone two by two", () => {
  const tile = screenFunction(SCREEN(), "TileButton");
  assert.deepEqual(
    jsxIn(tile, "LookMark").map((e) => e.attributes.get("theme")),
    ["theme"],
  );
  assert.ok(nodesIn(tile).some((n) => ts.isConditionalExpression(n) && printed(n.condition) === "tile.attention"));
  const mark = screenFunction(SCREEN(), "LookMark");
  assert.deepEqual(
    jsxIn(mark, "ToneIcon").map((e) => [e.attributes.get("tone"), e.attributes.get("name")]),
    [['"warning"', undefined]],
  );
  assert.deepEqual(
    returnedJsx(mark).map((e) => e.attributes.get("accessibilityLabel")),
    ["CONNECTION_TEXTS.needsLook"],
  );
  // On a phone the tiles wrap two to a line, so no label is cut.
  const tab = screenFunction(SCREEN(), "Connections");
  const row = jsxIn(tab, "View").filter((v) => v.attributes.get("accessibilityRole") === '"tablist"');
  assert.deepEqual(
    row.map((v) => objectOf(v.values.get("style")).get("flexWrap")),
    ['"wrap"'],
  );
  assert.deepEqual(
    returnedJsx(tile).map((p) => [p.tag, objectOf(p.values.get("layout")).get("flexBasis")]),
    [["SelectTile", 'phone ? "40%" : 0']],
  );
});

test("the map's card of a project takes a list row's padding, so its More panel stands where the list's does", () => {
  const card = functionIn("client/connections-screen.tsx", "MapCardView");
  assert.deepEqual(initializers(card, "shape").map(printed), ["LIST_ROW"]);
  assert.match(component("MapCardView"), /<MoreDetails more=\{card\.more\} inset=\{shape\.paddingX\}/);
});
