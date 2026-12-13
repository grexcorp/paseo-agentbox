// What the Connections tab shows (client/connections-view.ts): invariants N1-N6 and examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { boxesView, NO_TAB_STATE, type BoxesAnswer, type TabProject } from "../client/boxes-view";
import { BOX_TEXTS } from "../client/boxes-texts";
import {
  connectionsView,
  showProject,
  START,
  toggleProject,
  type ConnectionsView,
  type Pivot,
  type ProjectRow,
  type TabState,
} from "../client/connections-view";
import { BOX_ACTIONS, BOX_JOB_FAILURES, BOX_JOB_STATES, type BoxJob } from "../shared/box-actions";
import type { Box } from "../shared/boxes";
import { claudeSettingsSchema, type ClaudeSettings } from "../shared/claude-settings";
import type { BoxesResult } from "../shared/rpc";
import { settingsSchema, type Settings } from "../shared/settings";

const NOW = Date.UTC(2026, 11, 13, 12, 0);
const CHECKED = NOW - 60_000;
const iso = (at: number) => new Date(at).toISOString();

const box = (name: string, state = "running"): Box => ({ name, state, imageCurrent: true, preview: null, role: null });
const answer = (boxes: Box[], patch: Partial<BoxesResult> = {}): BoxesResult => ({
  available: true,
  boxes,
  skipped: 0,
  checkedAt: iso(CHECKED),
  jobs: [],
  ...patch,
});

const PROJECTS: TabProject[] = [
  { id: "p-shop", rootPath: "/home/user/projects/web-shop", title: "web-shop" },
  { id: "p-notes", rootPath: "/home/user/projects/research-notes", title: "research-notes" },
  { id: "p-billing", rootPath: "/home/user/projects/billing-api", title: "billing-api" },
  { id: "p-blog", rootPath: "/srv/blog", title: "blog" },
];
const BOXES = answer([box("web-shop"), box("billing-api", "exited"), box("research-notes", "dead")]);
const VAULT: Settings = settingsSchema.parse({
  defaultServices: ["github"],
  assignments: { "p-shop": ["stripe", "github", "bundle:observability"], "p-notes": [], "p-billing": ["stripe"] },
});
const CLAUDE: ClaudeSettings = claudeSettingsSchema.parse({
  accounts: [
    { name: "work", label: "Work" },
    { name: "personal", label: "" },
    { name: "studio", label: "Studio" },
  ],
  activeAccount: "work",
  projectAccounts: { "p-notes": "personal", "p-billing": "gone" },
});

const input = (patch: Partial<Parameters<typeof connectionsView>[0]> = {}) => ({
  projects: PROJECTS,
  boxes: BOXES as BoxesAnswer,
  vault: VAULT as Settings | null,
  claude: CLAUDE as ClaudeSettings | null,
  now: NOW,
  ...patch,
});
const state = (patch: Partial<TabState> = {}): TabState => ({ ...START, ...patch });
const view = (patch: Partial<Parameters<typeof connectionsView>[0]> = {}, tab: Partial<TabState> = {}) => connectionsView(input(patch), state(tab));

const projectRows = (v: ConnectionsView): ProjectRow[] =>
  v.sections.flatMap((s) => s.rows).filter((r): r is ProjectRow => r.kind === "project");
const row = (v: ConnectionsView, title: string): ProjectRow => {
  const found = projectRows(v).find((r) => r.title === title);
  assert.ok(found, `no row ${title}`);
  return found;
};
/** Each section: title, its count, the extra after it, and the titles of its rows. */
const sectionsOf = (v: ConnectionsView) => v.sections.map((s) => [s.title, s.count, s.extra, s.rows.map((r) => r.title)]);

// ---- By projects -------------------------------------------------------------------------------

test("three tiles count the projects, the Claude accounts and the services; Projects is chosen at first", () => {
  const v = view();
  assert.deepEqual(
    v.tiles.map((t) => [t.pivot, t.label, t.count, t.value, t.chosen]),
    [
      ["projects", "Projects", 4, "4", true],
      ["accounts", "Claude accounts", 3, "3", false],
      // A bundle counts once, like a service: github, stripe and the bundle observability.
      ["services", "Services", 3, "3", false],
    ],
  );
  assert.equal(START.pivot, "projects");
  assert.equal(START.search, "");
  assert.equal(START.opened.size, 0);
  assert.deepEqual(view({}, { pivot: "services" }).tiles.map((t) => t.chosen), [false, false, true]);
});

test("by projects: one section with its count, a row per project sorted by title, box, account and services on one line", () => {
  const v = view();
  assert.deepEqual(sectionsOf(v), [["Projects", "4", null, ["billing-api", "blog", "research-notes", "web-shop"]]]);
  assert.equal(v.empty, null);
  const line = (title: string) => {
    const r = row(v, title);
    return [r.box, r.account, r.services];
  };
  assert.deepEqual(line("web-shop"), [{ word: "Running", dot: "on" }, { mark: { initial: "W", slot: 0 }, name: "Work" }, "3 services"]);
  assert.deepEqual(line("billing-api"), [{ word: "Stopped", dot: "off" }, { mark: null, name: "No account" }, "1 service"]);
  // An account without a label is called by its name.
  assert.deepEqual(line("research-notes"), [{ word: "Not working", dot: "bad" }, { mark: { initial: "P", slot: 1 }, name: "personal" }, "No services"]);
  // Without a box: the Boxes tab's words, without a dot. Without an own list: the defaults.
  assert.deepEqual(line("blog"), [{ word: "No box yet", dot: null }, { mark: { initial: "W", slot: 0 }, name: "Work" }, "1 service"]);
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
    box: { label: "Box", value: { word: "Running", dot: "on" }, jump: { label: "Open in Boxes", tab: "boxes" } },
    account: {
      label: "Claude account",
      value: { mark: { initial: "W", slot: 0 }, name: "Work" },
      how: BOX_TEXTS.activeAccount,
      jump: { label: "Change", tab: "claude" },
    },
    services: { label: "Services", chips: ["bundle observability", "github", "stripe"], none: null, jump: { label: "Change", tab: "vault" } },
  });
  const notes = row(v, "research-notes").more!;
  assert.equal(notes.account.how, BOX_TEXTS.ownAccount);
  assert.deepEqual(notes.services.chips, []);
  assert.equal(notes.services.none, "None");
  // An account not in the list: the words the Boxes tab uses for it.
  const billing = row(v, "billing-api").more!;
  assert.deepEqual([billing.account.value, billing.account.how], [null, BOX_TEXTS.noAccount]);
});

test("the box line while the list loads, without a box overview, and when the call failed", () => {
  const loading = view({ boxes: "loading" }, { opened: new Set(["p-shop"]) });
  assert.deepEqual(row(loading, "web-shop").box, { word: "Checking…", dot: null });
  assert.deepEqual(row(loading, "web-shop").more?.box?.value, { word: "Checking…", dot: null });
  for (const boxes of ["failed", answer([], { available: false })] as BoxesAnswer[]) {
    const v = view({ boxes }, { opened: new Set(["p-shop"]) });
    for (const r of projectRows(v)) assert.equal(r.box, null, r.title);
    assert.equal(row(v, "web-shop").more?.box, null);
  }
});

test("the box line follows the Boxes tab: a job under way, a folder name that is no box name, two projects with one folder name", () => {
  const projects: TabProject[] = [
    ...PROJECTS,
    { id: "p-odd", rootPath: "/srv/My_Project", title: "odd" },
    { id: "p-a", rootPath: "/srv/a/api", title: "api a" },
    { id: "p-b", rootPath: "/srv/b/api", title: "api b" },
  ];
  const jobs: BoxJob[] = [{ action: "stop", name: "web-shop", data: false, state: "running", reason: null, startedAt: iso(CHECKED), endedAt: null }];
  const v = view({ projects, boxes: answer(BOXES.boxes, { jobs }) });
  assert.deepEqual(row(v, "web-shop").box, { word: "Stopping…", dot: "busy" });
  assert.deepEqual(row(v, "odd").box, { word: BOX_TEXTS.noName, dot: null });
  assert.deepEqual(row(v, "api a").box, { word: BOX_TEXTS.ambiguous, dot: null });
});

test("no Claude account listed: the account is left out of every row, the tile counts none", () => {
  for (const claude of [null, claudeSettingsSchema.parse({})]) {
    const v = view({ claude }, { opened: new Set(["p-shop"]) });
    assert.equal(v.tiles[1]!.count, 0);
    for (const r of projectRows(v)) assert.equal(r.account, null, r.title);
    const more = row(v, "web-shop").more!;
    assert.deepEqual([more.account.value, more.account.how], [null, "No Claude accounts are listed yet."]);
  }
});

test("Agent Vault settings not readable yet: services say Checking, the tile has no number", () => {
  const v = view({ vault: null }, { opened: new Set(["p-shop"]) });
  assert.deepEqual([v.tiles[2]!.count, v.tiles[2]!.value], [null, "…"]);
  assert.equal(row(v, "web-shop").services, "Checking…");
  assert.deepEqual(row(v, "web-shop").more?.services.chips, []);
  assert.equal(row(v, "web-shop").more?.services.none, "Checking…");
  const services = view({ vault: null }, { pivot: "services" });
  assert.deepEqual(services.sections, []);
  assert.deepEqual(services.empty, { label: "Checking…", hint: null });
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
  assert.deepEqual(v.sections.map((s) => s.mark), [{ initial: "W", slot: 0 }, { initial: "P", slot: 1 }, { initial: "S", slot: 2 }, null]);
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
  const v = view({ claude: null }, { pivot: "accounts" });
  assert.deepEqual(sectionsOf(v), [["No account", "4 projects", null, ["billing-api", "blog", "research-notes", "web-shop"]]]);
  assert.deepEqual(v.sections[0]!.notice, { text: "No Claude accounts are listed yet.", jump: { label: "Add an Account", tab: "claude" } });
  assert.equal(view({}, { pivot: "accounts" }).sections.every((s) => s.notice === null), true);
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
  const plain = view({ claude: null }, { pivot: "services" });
  assert.ok(plain.sections.flatMap((s) => s.rows).every((r) => r.kind === "pick" && r.account === null));
});

test("pressing a row of another list shows the project in the list by projects, opened, with the search cleared", () => {
  const before = state({ pivot: "services", search: "shop", opened: new Set(["p-notes"]) });
  const after = showProject(before, "p-shop");
  assert.deepEqual([after.pivot, after.search, [...after.opened].sort()], ["projects", "", ["p-notes", "p-shop"]]);
  assert.equal(row(connectionsView(input(), after), "web-shop").open, true);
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
  assert.deepEqual(view({}, { search: "shop" }).tiles.map((t) => t.count), [4, 3, 3]);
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

const NAMES = ["web-shop", "research-notes", "billing-api", "none", "docs"];
const ENTRIES = ["github", "stripe", "sentry", "bundle:observability", "bundle:payments"];
const hex = fc.stringMatching(/^[0-9a-f]{12}$/);
/** Addresses, token-like strings and paths, one each per field that is not a name. */
const secrets = fc.record({
  url: hex.map((h) => `https://h${h}.example:8443/p`),
  proxy: hex.map((h) => `http://p${h}.example:17323`),
  gateway: hex.map((h) => `https://g${h}.example/account/{account}`),
  path: hex.map((h) => `/home/user/${h}/secret`),
  token: hex.map((h) => `tok_${h}${h}`),
  preview: hex.map((h) => `https://v${h}.example/`),
});
type Secrets = { url: string; proxy: string; gateway: string; path: string; token: string; preview: string };

const anyProjects = (s: Secrets) =>
  fc.uniqueArray(
    fc.record({
      id: fc.constantFrom("p1", "p2", "p3", "p4", "p5", "p6", "p7"),
      rootPath: fc.oneof(fc.constantFrom(...NAMES.map((n) => `/srv/${n}`)), fc.constant(`${s.path}/web-shop`), fc.constant(s.path)),
      title: fc.oneof(fc.string({ maxLength: 6 }), fc.constantFrom("web-shop", "Blog", "API")),
    }),
    { maxLength: 7, selector: (p) => p.id },
  );
const anyBoxes = (s: Secrets): fc.Arbitrary<BoxesAnswer> =>
  fc.oneof(
    fc.constantFrom<BoxesAnswer>("loading", "failed", answer([], { available: false })),
    fc
      .tuple(
        fc.array(
          fc.record({
            name: fc.constantFrom(...NAMES),
            state: fc.constantFrom("running", "exited", "dead", "created"),
            imageCurrent: fc.boolean(),
            preview: fc.constantFrom(null, s.preview),
            role: fc.constantFrom(null, s.token),
          }),
          { maxLength: 6 },
        ),
        fc.array(
          fc.record({
            action: fc.constantFrom(...BOX_ACTIONS),
            name: fc.constantFrom(...NAMES),
            data: fc.boolean(),
            state: fc.constantFrom(...BOX_JOB_STATES),
            reason: fc.constantFrom(null, ...BOX_JOB_FAILURES),
            startedAt: fc.constant(iso(CHECKED - 30_000)),
            endedAt: fc.constantFrom(null, iso(CHECKED - 10_000), iso(CHECKED + 10_000)),
          }),
          { maxLength: 3 },
        ),
      )
      .map(([boxes, jobs]) => answer(boxes as Box[], { jobs: jobs as BoxJob[] })),
  );
const anyVault = (s: Secrets) =>
  fc.oneof(
    fc.constant(null),
    fc
      .record({
        defaultServices: fc.subarray(ENTRIES),
        assignments: fc.dictionary(fc.constantFrom("p1", "p2", "p3", "p4", "p8"), fc.subarray(ENTRIES), { maxKeys: 5 }),
      })
      .map((v) =>
        settingsSchema.parse({
          ...v,
          infisicalUrl: s.url,
          projectId: s.token,
          clientIdFile: s.path,
          clientSecretFile: `${s.path}-2`,
          proxyUrl: s.proxy,
          caFile: `${s.path}-ca`,
          gitUrls: [s.url],
        }),
      ),
  );
const anyClaude = (s: Secrets) =>
  fc.oneof(
    fc.constant(null),
    fc
      .record({
        accounts: fc.uniqueArray(
          fc.record({ name: fc.constantFrom("work", "personal", "studio", "x1"), label: fc.constantFrom("", "Work", "Ölfeld", "studio 2") }),
          { maxLength: 4, selector: (a) => a.name },
        ),
        activeAccount: fc.constantFrom("", "work", "personal", "gone"),
        projectAccounts: fc.dictionary(fc.constantFrom("p1", "p2", "p3", "p9"), fc.constantFrom("work", "studio", "gone"), { maxKeys: 4 }),
      })
      .map((c) => claudeSettingsSchema.parse({ ...c, gatewayUrl: s.gateway })),
  );
const anyState = (ids: string[]) =>
  fc.record({
    pivot: fc.constantFrom<Pivot>("projects", "accounts", "services"),
    search: fc.constantFrom("", " ", "web", "B", "zz"),
    opened: fc.subarray([...ids, "gone"]).map((list) => new Set(list)),
  });
const anyCase = secrets.chain((s) =>
  fc
    .tuple(anyProjects(s), anyBoxes(s), anyVault(s), anyClaude(s))
    .chain(([projects, boxes, vault, claude]) =>
      anyState(projects.map((p) => p.id)).map((tab) => ({ s, input: { projects, boxes, vault, claude, now: NOW }, tab })),
    ),
);
const params = { seed: Number(process.env.FC_SEED ?? 20261215), numRuns: Number(process.env.FC_RUNS ?? 400) };

/** Every string anywhere in a value. */
function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
  else if (value instanceof Set || value instanceof Map) for (const item of value) stringsIn(item, out);
  else if (value !== null && typeof value === "object") for (const item of Object.values(value)) stringsIn(item, out);
  return out;
}

const ids = (v: ConnectionsView) => v.sections.flatMap((s) => s.rows.map((r) => r.id));
const sorted = (list: string[]) => [...list].sort();

test("N1: every project is shown once by projects, in exactly one section by Claude accounts, and by services once per entry or once under No services", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given }) => {
      if (given.projects.length === 0) return;
      const all = given.projects.map((p) => p.id);
      const byProjects = connectionsView(given, state());
      assert.deepEqual(sorted(ids(byProjects)), sorted(all));
      const byAccounts = connectionsView(given, state({ pivot: "accounts" }));
      assert.deepEqual(sorted(ids(byAccounts)), sorted(all));
      if (given.vault === null) return;
      const vault = given.vault;
      const byServices = connectionsView(given, state({ pivot: "services" }));
      const expected = given.projects.flatMap((p) => {
        const entries = vault.assignments[p.id] ?? vault.defaultServices;
        return entries.length === 0 ? [p.id] : [...new Set(entries)].map(() => p.id);
      });
      assert.deepEqual(sorted(ids(byServices)), sorted(expected));
    }),
    params,
  );
});

test("N1: with a search, every list shows exactly the projects whose title holds it, ignoring case and spaces around it", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given, tab }) => {
      const v = connectionsView(given, tab);
      const needle = tab.search.trim().toLowerCase();
      const hits = given.projects.filter((p) => p.title.toLowerCase().includes(needle)).map((p) => p.id);
      assert.deepEqual(new Set(ids(v)), new Set(given.vault === null && tab.pivot === "services" ? [] : hits));
      if (ids(v).length === 0) assert.notEqual(v.empty, null);
    }),
    params,
  );
});

test("N2: the counts in the tiles equal what the lists show", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given }) => {
      if (given.projects.length === 0) return;
      const [projects, accounts, services] = connectionsView(given, state()).tiles;
      assert.equal(connectionsView(given, state()).sections[0]!.rows.length, projects!.count);
      const accountSections = connectionsView(given, state({ pivot: "accounts" })).sections.filter((s) => s.mark !== null);
      assert.equal(accountSections.length, accounts!.count);
      if (given.vault === null) return assert.equal(services!.count, null);
      const entrySections = connectionsView(given, state({ pivot: "services" })).sections.filter((s) => s.key.startsWith("entry:"));
      assert.equal(entrySections.length, services!.count);
      for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
        for (const s of connectionsView(given, state({ pivot })).sections) {
          const n = s.rows.length;
          assert.equal(s.count, pivot === "projects" ? String(n) : `${n} ${n === 1 ? "project" : "projects"}`);
        }
      }
    }),
    params,
  );
});

test("N3: names only: no string of the view holds an address, a token-like value or a path of the settings or the box list", () => {
  fc.assert(
    fc.property(anyCase, ({ s, input: given, tab }) => {
      const opened = { ...tab, opened: new Set(given.projects.map((p) => p.id)) };
      for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
        const all = stringsIn(connectionsView(given, { ...opened, pivot }));
        for (const secret of [...Object.values(s), s.path.slice(0, s.path.lastIndexOf("/")), "{account}", "https://", "http://"]) {
          const found = all.find((text) => text.includes(secret));
          assert.equal(found, undefined, `${pivot} shows ${secret}`);
        }
      }
    }),
    params,
  );
});

test("N4: a project's box word and dot are those of its row in the Boxes tab", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given }) => {
      const rows = projectRows(connectionsView(given, state({ opened: new Set(given.projects.map((p) => p.id)) })));
      const boxes = boxesView(given.projects, given.boxes, NOW, NO_TAB_STATE).projects;
      const shown = typeof given.boxes !== "string" && given.boxes.available;
      for (const r of rows) {
        const there = boxes.find((b) => b.projectId === r.id)!;
        if (given.boxes === "loading") assert.deepEqual(r.box, { word: BOX_TEXTS.checking, dot: null });
        else if (!shown) assert.equal(r.box, null);
        else assert.deepEqual(r.box, there.state ?? { word: there.hint, dot: null });
        assert.deepEqual(r.more?.box?.value ?? null, r.box);
      }
    }),
    params,
  );
});

test("N5: the Connections tab reads only: no RPC but the box list, nothing of the daemon, no settings written, no other plugin's data", () => {
  const dir = join(import.meta.dirname, "..", "client");
  const files = ["connections-view.ts", "connections-texts.ts", "connections-screen.tsx"].map((f) => [f, readFileSync(join(dir, f), "utf8")] as const);
  for (const [file, code] of files) {
    const imports = [...code.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
    assert.deepEqual(imports.filter((i) => /server/.test(i)), [], `${file} imports from the daemon`);
    // The one RPC contract: the box list.
    assert.deepEqual([...new Set(code.match(/\b\w+Rpc\b/g) ?? [])].filter((n) => n !== "useRpc"), file.endsWith(".tsx") ? ["boxesRpc"] : [], file);
    assert.doesNotMatch(code, /claude-rpc|box-actions"|\bfetch\(|XMLHttpRequest|WebSocket|openExternalUrl|Linking/, file);
    // Nothing is written: no save, reset or update of a settings document, no action.
    assert.doesNotMatch(code, /\.save\(|\.reset\(|useSettingsUpdater|\bact\(|mutate|invalidateQueries|refetchQueries/, file);
  }
  const screen = files.find(([f]) => f === "connections-screen.tsx")![1];
  assert.equal(screen.match(/useRpc\(/g)?.length, 1);
  assert.match(screen, /useRpc\(boxesRpc\)/);
  assert.match(screen, /queryKey: BOXES_KEY/);
  // The two settings documents of this plugin, read as the other tabs read them, and no other.
  assert.deepEqual([...screen.matchAll(/useSettings\((\w+)\)/g)].map((m) => m[1]), ["claudeSettingsDefinition"]);
  assert.equal(screen.match(/useVaultSettings\(\)/g)?.length, 1);
  assert.doesNotMatch(screen, /deviceSettings|boxGroupsDefinition|useClaudeStatus|statusRpc/);
});

test("N6: an account's mark is placed by its position in the settings, the same in every list; its name is always written beside it", () => {
  fc.assert(
    fc.property(anyCase, ({ input: given }) => {
      const accounts = given.claude?.accounts ?? [];
      for (const pivot of ["projects", "accounts", "services"] as Pivot[]) {
        const v = connectionsView(given, state({ pivot, opened: new Set(given.projects.map((p) => p.id)) }));
        const parts = [
          ...v.sections.flatMap((s) => (s.mark === null ? [] : [{ mark: s.mark, name: s.title }])),
          ...v.sections.flatMap((s) => s.rows.flatMap((r) => (r.account === null ? [] : [r.account]))),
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

test("the Connections tab's texts write an ellipsis as one character, and its screen takes type sizes from the visuals", () => {
  const dir = join(import.meta.dirname, "..", "client");
  for (const file of ["connections-texts.ts", "connections-view.ts", "connections-screen.tsx"]) {
    const source = readFileSync(join(dir, file), "utf8");
    const dots = [...source.matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)].map((m) => m[0]).filter((t) => t.includes("..."));
    assert.deepEqual(dots, [], file);
  }
  const screen = readFileSync(join(dir, "connections-screen.tsx"), "utf8");
  assert.deepEqual(screen.match(/\b(fontSize|lineHeight): \d+/g) ?? [], []);
});
