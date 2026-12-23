// The Connections tab as a map (client/connections-map.ts), made from the model (client/connections-model.ts):
// invariants N10 and N11, N2 for the map's strings, and examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import type { PluginFontSizes } from "@getpaseo/plugin";
import { connectionsView } from "../client/connections-list";
import { START } from "../client/connections-state";
import { MAP, mapColumnMin, mapGaps, mapWidth, projectNodeHeight } from "../client/connections-layout";
import {
  crossings,
  mapLeast,
  mapView,
  placed,
  routes,
  routesOnce,
  select,
  type ColumnKey,
  type Gap,
  type MapEdge,
  type MapView,
  type Placed,
  type Point,
  type Rect,
  type Route,
  type Selection,
} from "../client/connections-map";
import { connectionsModel, projectIndex, type ConnectionsModel, type Inputs } from "../client/connections-model";
import { LIST_ROW, MAP_NODE_RADIUS } from "../client/shapes";
import { typeScale } from "../client/type-scale";
import { claudeSettingsSchema, MAX_ACCOUNTS } from "../shared/claude-settings";
import { MAX_ENTRIES, MAX_PROJECTS } from "../shared/settings";
import { MAX_LIST } from "../shared/switchboard/settings";
import {
  answer,
  anyHost,
  bigModel,
  component,
  inputs,
  NOW,
  pair,
  params,
  read,
  valueOf,
  ROUTES,
  stringsIn,
  withRoutes,
} from "./connections.fixtures";
import {
  commentedOut,
  functionIn,
  initializers,
  jsx,
  jsxIn,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  returnedJsx,
} from "./source-code";
import { linearOnLongList } from "./linear-cost";
import { ROOT } from "./sources";

const map = (patch: Partial<Inputs> = {}, selection: Selection | null = null) =>
  mapView(connectionsModel(inputs(patch)), selection);
const column = (v: MapView, key: "accounts" | "projects" | "services") => v.columns.find((c) => c.key === key)!;
const edge = (e: MapEdge) => `${e.from} > ${e.to}`;
const strong = (v: MapView) => v.edges.filter((e) => e.strong).map(edge);
const undimmed = (v: MapView) => v.columns.flatMap((c) => c.nodes.filter((n) => !n.dimmed).map((n) => n.id));

// ---- Examples ------------------------------------------------------------------------------------

test("the map: three columns, accounts in the settings' order, projects by title, services by label, each node with its count or dot", () => {
  const v = map();
  assert.deepEqual(
    v.columns.map((c) => [c.key, c.title, c.note]),
    [
      ["accounts", "Claude accounts", null],
      ["projects", "Projects", null],
      ["services", "Services", null],
    ],
  );
  assert.deepEqual(
    column(v, "accounts").nodes.map((n) => [n.id, n.label, n.mark, n.count, n.accessibilityLabel]),
    [
      ["account:work", "Work", { initial: "W", slot: 0 }, "2", "Claude account Work: 2 projects"],
      ["account:personal", "personal", { initial: "P", slot: 1 }, "1", "Claude account personal: 1 project"],
      ["account:studio", "Studio", { initial: "S", slot: 2 }, "0", "Claude account Studio: 0 projects"],
    ],
  );
  assert.deepEqual(
    column(v, "projects").nodes.map((n) => [n.id, n.label, n.dot, n.count, n.accessibilityLabel]),
    [
      ["project:p-billing", "billing-api", "off", null, "billing-api: No account, 1 service, Stopped"],
      ["project:p-blog", "blog", null, null, "blog: Work, 1 service, No box yet"],
      ["project:p-notes", "research-notes", "bad", null, "research-notes: personal, No services, Not working"],
      ["project:p-shop", "web-shop", "on", null, "web-shop: Work, 3 services, Running"],
    ],
  );
  assert.deepEqual(
    column(v, "services").nodes.map((n) => [n.id, n.label, n.count, n.accessibilityLabel]),
    [
      ["service:bundle:observability", "bundle observability", "1", "Service bundle observability: 1 project"],
      ["service:github", "github", "2", "Service github: 2 projects"],
      ["service:stripe", "stripe", "2", "Service stripe: 2 projects"],
    ],
  );
  assert.equal(v.dots, true);
  assert.deepEqual(v.legend, { box: "Box running", uses: "Uses", route: null, waits: null, notWorking: null });
  assert.deepEqual(
    [v.hint, v.clear, v.card, v.selection, v.empty, v.notices],
    ["Pick anything to see what belongs to it.", null, null, null, null, []],
  );
});

test("the lines: each project to its account, in the account's colour slot, and to each of its services; all faint without a selection", () => {
  const v = map();
  assert.deepEqual(
    v.edges.map((e) => [edge(e), e.kind, e.slot, e.strong]),
    [
      ["project:p-billing > service:stripe", "service", null, false],
      ["account:work > project:p-blog", "account", 0, false],
      ["project:p-blog > service:github", "service", null, false],
      ["account:personal > project:p-notes", "account", 1, false],
      ["account:work > project:p-shop", "account", 0, false],
      ["project:p-shop > service:bundle:observability", "service", null, false],
      ["project:p-shop > service:github", "service", null, false],
      ["project:p-shop > service:stripe", "service", null, false],
    ],
  );
  for (const node of v.columns.flatMap((c) => c.nodes))
    assert.deepEqual([node.selected, node.dimmed], [false, false], node.id);
});

test("a project selected: its account and services lit, its own lines strong, the rest dimmed, and below the list's More of it", () => {
  const v = map({}, { kind: "project", key: "p-shop" });
  assert.deepEqual(v.selection, { kind: "project", key: "p-shop" });
  assert.deepEqual(undimmed(v), [
    "account:work",
    "project:p-shop",
    "service:bundle:observability",
    "service:github",
    "service:stripe",
  ]);
  assert.deepEqual(strong(v), [
    "account:work > project:p-shop",
    "project:p-shop > service:bundle:observability",
    "project:p-shop > service:github",
    "project:p-shop > service:stripe",
  ]);
  assert.deepEqual(
    v.columns.flatMap((c) => c.nodes.filter((n) => n.selected).map((n) => n.id)),
    ["project:p-shop"],
  );
  assert.deepEqual([v.hint, v.clear], [null, "Show All"]);
  // The same details as the list's More, made by the same function.
  const listed = connectionsView(connectionsModel(inputs()), { ...START, opened: new Set(["p-shop"]) });
  const more = listed.sections[0]!.rows.find((r) => r.id === "p-shop")!;
  assert.ok(more.kind === "project" && more.more !== null);
  assert.deepEqual(v.card, { kind: "project", id: "p-shop", title: "web-shop", more: more.more });
});

test("an account selected: its projects and their services lit, with their lines; below its name, count, projects and the jump", () => {
  const v = map({}, { kind: "account", key: "work" });
  assert.deepEqual(undimmed(v), [
    "account:work",
    "project:p-blog",
    "project:p-shop",
    "service:bundle:observability",
    "service:github",
    "service:stripe",
  ]);
  assert.deepEqual(strong(v), [
    "account:work > project:p-blog",
    "project:p-blog > service:github",
    "account:work > project:p-shop",
    "project:p-shop > service:bundle:observability",
    "project:p-shop > service:github",
    "project:p-shop > service:stripe",
  ]);
  assert.deepEqual(v.card, {
    kind: "account",
    title: "Work",
    mark: { initial: "W", slot: 0 },
    count: "2 projects",
    extra: "The active account",
    chips: [
      { id: "p-blog", title: "blog" },
      { id: "p-shop", title: "web-shop" },
    ],
    empty: null,
    jump: { label: "Open in Claude Accounts", tab: "claude" },
  });
  // An account no project uses says so, and lights only itself.
  const unused = map({}, { kind: "account", key: "studio" });
  assert.deepEqual(undimmed(unused), ["account:studio"]);
  assert.deepEqual(strong(unused), []);
  assert.ok(unused.card !== null && unused.card.kind !== "project");
  assert.deepEqual(
    [unused.card.count, unused.card.chips, unused.card.empty],
    ["0 projects", [], "No project uses this account."],
  );
});

test("a service selected: its projects and their accounts lit, with their lines; below its name, count, projects and the jump", () => {
  const v = map({}, { kind: "service", key: "stripe" });
  assert.deepEqual(undimmed(v), ["account:work", "project:p-billing", "project:p-shop", "service:stripe"]);
  assert.deepEqual(strong(v), [
    "project:p-billing > service:stripe",
    "account:work > project:p-shop",
    "project:p-shop > service:stripe",
  ]);
  assert.deepEqual(v.card, {
    kind: "service",
    title: "stripe",
    mark: null,
    count: "2 projects",
    extra: null,
    chips: [
      { id: "p-billing", title: "billing-api" },
      { id: "p-shop", title: "web-shop" },
    ],
    empty: null,
    jump: { label: "Open in Agent Vault", tab: "vault" },
  });
});

test("pressing a node selects it, pressing it again clears; pressing another moves the selection", () => {
  const shop: Selection = { kind: "project", key: "p-shop" };
  const work: Selection = { kind: "account", key: "work" };
  assert.deepEqual(select(null, shop), shop);
  assert.equal(select(shop, { kind: "project", key: "p-shop" }), null);
  assert.deepEqual(select(shop, work), work);
  // The same key in another column is another node.
  assert.deepEqual(select({ kind: "service", key: "x" }, { kind: "account", key: "x" }), { kind: "account", key: "x" });
});

test("a selection whose item has gone clears: nothing dimmed, nothing strong, no card", () => {
  for (const [patch, gone] of [
    [{}, { kind: "project", key: "p-gone" }],
    [{}, { kind: "service", key: "sentry" }],
    [{ claude: { state: "failed" } }, { kind: "account", key: "work" }],
    [{ vault: { state: "reading" } }, { kind: "service", key: "github" }],
  ] as [Partial<Inputs>, Selection][]) {
    const v = map(patch, gone);
    assert.equal(v.selection, null);
    assert.equal(v.card, null);
    assert.deepEqual(strong(v), []);
    assert.equal(
      undimmed(v).length,
      v.columns.reduce((n, c) => n + c.nodes.length, 0),
    );
    assert.equal(v.clear, null);
  }
});

test("Claude account settings still loading or not readable: the column says so, with the list's sentence and jump; never no account", () => {
  const loading = map({ claude: { state: "reading" } });
  assert.deepEqual(column(loading, "accounts").nodes, []);
  assert.deepEqual(column(loading, "accounts").note, { text: "Checking…", hint: null, jump: null });
  assert.deepEqual(
    loading.edges.filter((e) => e.kind === "account"),
    [],
  );
  assert.equal(
    column(loading, "projects").nodes.find((n) => n.key === "p-billing")!.accessibilityLabel,
    "billing-api: 1 service, Stopped",
  );
  const unreadable = map({ claude: { state: "failed" } });
  assert.deepEqual(column(unreadable, "accounts").note, {
    text: "The Claude account settings can't be read.",
    hint: "The Claude accounts tab says what is wrong.",
    jump: { label: "Open in Claude Accounts", tab: "claude" },
  });
  // The sentence stands in the column, not again above the map.
  assert.deepEqual(unreadable.notices, []);
  // No account listed is a fact: the list's sentence, with the jump to add one.
  const none = map({ claude: read(claudeSettingsSchema.parse({})) });
  assert.deepEqual(column(none, "accounts").note, {
    text: "No Claude accounts are listed yet.",
    hint: null,
    jump: { label: "Add an Account", tab: "claude" },
  });
  assert.equal(
    column(none, "projects").nodes.find((n) => n.key === "p-shop")!.accessibilityLabel,
    "web-shop: 3 services, Running",
  );
});

test("Agent Vault settings still loading or not readable: the column says so, with the list's sentence and jump; never no services", () => {
  const loading = map({ vault: { state: "reading" } });
  assert.deepEqual(column(loading, "services").note, { text: "Checking…", hint: null, jump: null });
  assert.deepEqual(
    loading.edges.filter((e) => e.kind === "service"),
    [],
  );
  assert.equal(
    column(loading, "projects").nodes.find((n) => n.key === "p-notes")!.accessibilityLabel,
    "research-notes: personal, Not working",
  );
  assert.deepEqual(column(map({ vault: { state: "failed" } }), "services").note, {
    text: "The Agent Vault settings can't be read.",
    hint: "The Agent Vault tab says what is wrong.",
    jump: { label: "Open in Agent Vault", tab: "vault" },
  });
  const unused = map({
    vault: read({ ...valueOf(inputs().vault), defaultServices: [], assignments: {} }),
  });
  assert.deepEqual(column(unused, "services").note, { text: "No services", hint: null, jump: null });
});

test("the box dots: none without a box overview or when the list could not be read, said once above the map; kept free while loading", () => {
  for (const boxes of [{ state: "failed" }, answer([], { available: false })] as Inputs["boxes"][]) {
    const v = map({ boxes });
    assert.equal(v.dots, false);
    assert.equal(v.legend.box, null);
    assert.deepEqual(
      v.notices.map((n) => n.key),
      ["boxes"],
    );
    for (const n of column(v, "projects").nodes) assert.equal(n.dot, null);
    assert.equal(
      column(v, "projects").nodes.find((n) => n.key === "p-shop")!.accessibilityLabel,
      "web-shop: Work, 3 services",
    );
  }
  const loading = map({ boxes: { state: "reading" } });
  assert.deepEqual([loading.dots, loading.legend.box, loading.notices], [true, "Box running", []]);
  for (const n of column(loading, "projects").nodes) assert.equal(n.dot, null);
});

test("no projects: the list's empty sentence", () => {
  assert.deepEqual(map({ projects: [] }).empty, {
    label: "No projects on this host yet",
    hint: connectionsView(connectionsModel(inputs({ projects: [] })), START).empty!.hint,
  });
});

// ---- Properties ----------------------------------------------------------------------------------

/** The routes the map draws: between two projects it shows, not within one. */
const drawn = (m: ConnectionsModel) => (m.routes ?? []).filter((r) => !r.within && r.from.listed && r.to.listed);

/** What the model relates: each project to its account and to each of its entries, and each project to those its routes go to. */
function relations(m: ConnectionsModel): string[] {
  return [
    ...m.projects.flatMap((p) => [
      ...(p.account === null ? [] : [`account:${p.account.name} > project:${p.id}`]),
      ...(p.entries ?? []).map((e) => `project:${p.id} > service:${e.entry}`),
    ]),
    ...drawn(m).map((r) => `project:${r.from.id} > project:${r.to.id}`),
  ];
}

/** Every node of the map, as a selection, and one that has gone. */
function selections(m: ConnectionsModel): (Selection | null)[] {
  return [
    null,
    ...m.accounts.map((a) => ({ kind: "account" as const, key: a.name })),
    ...m.projects.map((p) => ({ kind: "project" as const, key: p.id })),
    ...(m.entries ?? []).map((e) => ({ kind: "service" as const, key: e.entry })),
    { kind: "project", key: "gone" },
  ];
}

/** The spec's words: for a project its account, services and route partners; for an account its projects and their services; for a service its projects and their accounts. */
function related(m: ConnectionsModel, sel: Selection): { nodes: Set<string>; lines: Set<string> } {
  const nodes = new Set<string>();
  const lines = new Set<string>();
  const withAccount = (p: ConnectionsModel["projects"][number]) => {
    if (p.account === null) return;
    nodes.add(`account:${p.account.name}`);
    lines.add(`account:${p.account.name} > project:${p.id}`);
  };
  const withServices = (p: ConnectionsModel["projects"][number]) => {
    for (const e of p.entries ?? []) {
      nodes.add(`service:${e.entry}`);
      lines.add(`project:${p.id} > service:${e.entry}`);
    }
  };
  if (sel.kind === "project") {
    const p = m.projects.find((q) => q.id === sel.key)!;
    nodes.add(`project:${p.id}`);
    withAccount(p);
    withServices(p);
    // And the projects its routes go to or come from, with those routes.
    for (const r of drawn(m).filter((q) => q.from.id === p.id || q.to.id === p.id)) {
      nodes.add(`project:${r.from.id}`).add(`project:${r.to.id}`);
      lines.add(`project:${r.from.id} > project:${r.to.id}`);
    }
  } else if (sel.kind === "account") {
    nodes.add(`account:${sel.key}`);
    for (const p of m.projects.filter((q) => q.account?.name === sel.key)) {
      nodes.add(`project:${p.id}`);
      lines.add(`account:${sel.key} > project:${p.id}`);
      withServices(p);
    }
  } else {
    nodes.add(`service:${sel.key}`);
    for (const p of m.projects.filter((q) => q.entries?.some((e) => e.entry === sel.key))) {
      nodes.add(`project:${p.id}`);
      lines.add(`project:${p.id} > service:${sel.key}`);
      withAccount(p);
    }
  }
  return { nodes, lines };
}

const sorted = (list: Iterable<string>) => [...list].sort();

test("N10: every line is a relation of the model and every relation a line, exactly once; strong lines and undimmed nodes are exactly the related ones", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      for (const sel of selections(m)) {
        const v = mapView(m, sel);
        assert.deepEqual(sorted(v.edges.map(edge)), sorted(relations(m)));
        assert.equal(new Set(v.edges.map(edge)).size, v.edges.length);
        const nodes = v.columns.flatMap((c) => c.nodes);
        // Every line joins two nodes of the map, left to right.
        const ids = new Set(nodes.map((n) => n.id));
        for (const e of v.edges) assert.ok(ids.has(e.from) && ids.has(e.to), edge(e));
        if (v.selection === null) {
          assert.deepEqual(strong(v), []);
          assert.ok(nodes.every((n) => !n.dimmed && !n.selected));
          assert.equal(v.card, null);
          continue;
        }
        const want = related(m, v.selection);
        assert.deepEqual(sorted(strong(v)), sorted(want.lines));
        assert.deepEqual(sorted(undimmed(v)), sorted(want.nodes));
        assert.deepEqual(
          nodes.filter((n) => n.selected).map((n) => [n.kind, n.key]),
          [[v.selection.kind, v.selection.key]],
        );
        // An account edge carries its account's colour slot; a service edge none.
        for (const e of v.edges)
          assert.equal(
            e.slot,
            e.kind === "account" ? m.accounts.find((a) => `account:${a.name}` === e.from)!.slot : null,
          );
      }
    }),
    params,
  );
});

test("N10: the counts on the nodes and the cards are the lines they have", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      const v = mapView(m, null);
      for (const n of v.columns.flatMap((c) => c.nodes)) {
        if (n.kind === "project") continue;
        assert.equal(
          n.count,
          String(v.edges.filter((e) => (n.kind === "account" ? e.from : e.to) === n.id).length),
          n.id,
        );
      }
      for (const sel of selections(m)) {
        const card = mapView(m, sel).card;
        if (card === null || card.kind === "project") continue;
        assert.equal(card.count, `${card.chips.length} ${card.chips.length === 1 ? "project" : "projects"}`);
      }
    }),
    params,
  );
});

test("N2: names only: no string of the map, with any node selected, holds an address, a token-like value or a path of the settings or the box list", () => {
  fc.assert(
    fc.property(anyHost, ({ s, inputs: given }) => {
      const m = connectionsModel(given);
      for (const sel of selections(m)) {
        const all = stringsIn(mapView(m, sel));
        for (const secret of [
          ...Object.values(s),
          s.path.slice(0, s.path.lastIndexOf("/")),
          "{account}",
          "https://",
          "http://",
        ]) {
          assert.equal(
            all.find((text) => text.includes(secret)),
            undefined,
            `the map shows ${secret}`,
          );
        }
      }
    }),
    params,
  );
});

test("N9 on the map: while a document loads or cannot be read, nothing says there are no accounts or no services", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      for (const sel of selections(m)) {
        const all = new Set(stringsIn(mapView(m, sel)));
        const words = [...all].join("\n");
        if (given.claude.state !== "read")
          for (const none of ["No Claude accounts are listed yet.", "No account"])
            assert.ok(!words.includes(none), none);
        if (given.vault.state !== "read")
          for (const none of ["No services", "None"]) assert.ok(!all.has(none) && !words.includes("No services"), none);
      }
    }),
    params,
  );
});

// ---- Where the lines run -------------------------------------------------------------------------

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const middleRight = (r: Rect) => ({ x: r.x + r.width, y: r.y + r.height / 2 });
const middleLeft = (r: Rect) => ({ x: r.x, y: r.y + r.height / 2 });
const ACCOUNTS = ["account:a", "account:b", "account:c"];
const PROJECTS = ["project:p", "project:q", "project:r", "project:s"];
const SERVICES = ["service:x", "service:y", "service:z", "service:bundle:w"];
const GAPS = mapGaps(ACCOUNTS.length, SERVICES.length);
const columnOf = (id: string): ColumnKey =>
  id.startsWith("account:") ? "accounts" : id.startsWith("project:") ? "projects" : "services";
const ID = fc.double({ min: -500, max: 1500, noNaN: true });
/** A map as the screen lays it out: three columns, the given gaps apart, each node as wide as its column, anywhere down it. */
const anyLayout = fc
  .record({
    x: ID,
    widths: fc.tuple(
      fc.double({ min: 40, max: 400, noNaN: true }),
      fc.double({ min: 40, max: 400, noNaN: true }),
      fc.double({ min: 40, max: 400, noNaN: true }),
    ),
    ys: fc.array(fc.tuple(ID, fc.double({ min: 0, max: 80, noNaN: true })), { minLength: 11, maxLength: 11 }),
    measured: fc.subarray([...ACCOUNTS, ...PROJECTS, ...SERVICES], { minLength: 8 }),
  })
  .map(({ x, widths: [wa, wp, ws], ys, measured }) => {
    const xp = x + wa + GAPS.projects;
    const xs = xp + wp + GAPS.services;
    const columns: [string[], number, number][] = [
      [ACCOUNTS, x, wa],
      [PROJECTS, xp, wp],
      [SERVICES, xs, ws],
    ];
    const all = columns.flatMap(([ids, left, width]) => ids.map((id) => [id, left, width] as const));
    const rects = new Map<string, Placed>();
    all.forEach(([id, left, width], i) => {
      const [y, height] = ys[i]!;
      if (measured.includes(id)) rects.set(id, { column: columnOf(id), rect: { x: left, y, width, height } });
    });
    return { rects, gaps: { accounts: [x + wa, xp] as const, services: [xp + wp, xs] as const } };
  });
/** One line of the map, with every field. */
const anyLine: fc.Arbitrary<MapEdge> = fc.oneof(
  fc.record({
    from: fc.constantFrom(...ACCOUNTS),
    to: fc.constantFrom(...PROJECTS),
    kind: fc.constant<"account">("account"),
    slot: fc.constantFrom(0, 1, 2),
    strong: fc.boolean(),
  }),
  fc.record({
    from: fc.constantFrom(...PROJECTS),
    to: fc.constantFrom(...SERVICES),
    kind: fc.constant<"service">("service"),
    slot: fc.constant(null),
    strong: fc.boolean(),
  }),
);
const anyLines = fc.uniqueArray(anyLine, { maxLength: 14, selector: (e) => `${e.from} ${e.to}` });

test("N11: every line runs only across and down: from its source's right edge, on an even row near its middle, to its owner's lane, along it, into its target's left edge on an odd row near its middle, for any rectangles", () => {
  fc.assert(
    fc.property(anyLines, anyLayout, (edges, { rects, gaps }) => {
      const drawn = routes(edges, rects);
      // A line whose nodes are not both measured yet is left out; the others keep their order.
      assert.deepEqual(
        drawn.map((d) => `${d.from} ${d.to} ${d.strong}`),
        edges.filter((e) => rects.has(e.from) && rects.has(e.to)).map((e) => `${e.from} ${e.to} ${e.strong}`),
      );
      const lanes = new Map<string, number>();
      for (const d of drawn) {
        const [start, , , end] = d.points as [Point, Point, Point, Point];
        const source = middleRight(rects.get(d.from)!.rect);
        const target = middleLeft(rects.get(d.to)!.rect);
        // A line leaves on an even row and arrives on an odd one, each the nearest to the node's middle.
        const step = MAP.ports.step;
        assert.equal(start.x, source.x);
        assert.equal(end.x, target.x);
        assert.ok(Math.abs(start.y - source.y) <= step && Math.abs(end.y - target.y) <= step, "near the middle");
        assert.equal((((start.y / step) % 2) + 2) % 2, 0, `leaves on ${start.y}`);
        assert.equal((((end.y / step) % 2) + 2) % 2, 1, `arrives on ${end.y}`);
        assert.deepEqual(d.points, [start, { x: d.lane, y: start.y }, { x: d.lane, y: end.y }, end]);
        for (let i = 1; i < d.points.length; i++) {
          const [a, b] = [d.points[i - 1]!, d.points[i]!];
          assert.ok(a.x === b.x || a.y === b.y, "only across or down");
        }
        // The lane belongs to its owner, the account of an account line and the service of a service line ...
        const owner = d.kind === "account" ? d.from : d.to;
        if (lanes.has(owner)) assert.equal(lanes.get(owner), d.lane, owner);
        lanes.set(owner, d.lane);
        // ... and lies inside its gap, a margin from each side; a service's lane near the services.
        const [left, right] = gaps[d.kind === "account" ? "accounts" : "services"];
        const from = left + MAP.lanes.margin + (d.kind === "account" ? 0 : MAP.lanes.lead);
        assert.ok(
          d.lane > from - 1e-9 && d.lane < right - MAP.lanes.margin + 1e-9,
          `${d.lane} in ${from} to ${right - MAP.lanes.margin}`,
        );
        assert.equal(d.thickness, d.strong ? MAP.line.strong : MAP.line.faint);
        // Drawn as straight bars along the line and rounded corner pieces where it turns, at one stroke width, each
        // within a pixel of where the line runs (the pieces lie on whole pixels).
        const t = Math.max(1, Math.round(d.thickness));
        const pixel = (a: number, b: number) => Math.abs(a - b) <= 1 + 1e-9;
        for (const piece of d.pieces) {
          if (piece.kind === "bar") {
            assert.ok(piece.width >= 0 && piece.height >= 0);
            const across = near(piece.height, t) && [start.y, end.y].some((y) => pixel(piece.top + t / 2, y));
            const down = near(piece.width, t) && pixel(piece.left + t / 2, d.lane);
            assert.ok(across || down, JSON.stringify(piece));
          } else {
            assert.ok(piece.size >= t && piece.size <= MAP.lanes.radius + t / 2 + 1e-9, JSON.stringify(piece));
            assert.ok(
              pixel(piece.left, d.lane - t / 2) || pixel(piece.left + piece.size, d.lane + t / 2),
              "a corner sits on the lane",
            );
          }
        }
        // Together they reach from the source to the target, and no further.
        const lefts = d.pieces.map((p) => p.left);
        const rights = d.pieces.map((p) => p.left + (p.kind === "bar" ? p.width : p.size));
        const tops = d.pieces.map((p) => p.top);
        const bottoms = d.pieces.map((p) => p.top + (p.kind === "bar" ? p.height : p.size));
        assert.ok(pixel(Math.min(...lefts), start.x) && pixel(Math.max(...rights), end.x), "across");
        assert.ok(
          pixel(Math.min(...tops), Math.min(start.y, end.y) - t / 2) &&
            pixel(Math.max(...bottoms), Math.max(start.y, end.y) + t / 2),
          "down",
        );
      }
      // Each owner its own lane.
      const xs = [...lanes.values()];
      assert.equal(new Set(xs).size, xs.length);
    }),
    params,
  );
});

/** A map as the screen stacks it: each column its nodes one under another, 8 px apart; in one of two, rows of one height that line up across the columns. */
const anyStack = fc
  .record({
    aligned: fc.boolean(),
    tops: fc.tuple(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 60 })),
    heights: fc.array(fc.double({ min: MAP.node.minHeight, max: 90, noNaN: true }), { minLength: 11, maxLength: 11 }),
    widths: fc.tuple(
      fc.integer({ min: 60, max: 300 }),
      fc.integer({ min: 60, max: 300 }),
      fc.integer({ min: 60, max: 300 }),
    ),
  })
  .map(({ aligned, tops, heights, widths: [wa, wp, ws] }) => {
    const xp = wa + GAPS.projects;
    const xs = xp + wp + GAPS.services;
    const nodes = new Map<string, Placed>();
    let i = 0;
    for (const [ids, left, width, c] of [
      [ACCOUNTS, 0, wa, 0],
      [PROJECTS, xp, wp, 1],
      [SERVICES, xs, ws, 2],
    ] as const) {
      let y = aligned ? 0 : tops[c];
      for (const id of ids) {
        const height = aligned ? MAP.node.minHeight : heights[i]!;
        nodes.set(id, { column: columnOf(id), rect: { x: left, y, width, height } });
        y += height + MAP.nodeGap;
        i++;
      }
    }
    return nodes;
  });
/** Lines as the model makes them: each project with one account or none, and any of the services. */
const anyRelations = fc
  .tuple(
    fc.tuple(...PROJECTS.map(() => fc.option(fc.constantFrom(...ACCOUNTS), { nil: null }))),
    fc.tuple(...PROJECTS.map(() => fc.subarray(SERVICES))),
    fc.array(fc.boolean(), { minLength: 32, maxLength: 32 }),
  )
  .map(([accounts, services, strong]) => {
    const lines: MapEdge[] = PROJECTS.flatMap((p, i) => [
      ...(accounts[i] === null
        ? []
        : [{ from: accounts[i]!, to: p, kind: "account" as const, slot: 0, strong: false }]),
      ...services[i]!.map((s) => ({ from: p, to: s, kind: "service" as const, slot: null, strong: false })),
    ]);
    return lines.map((e, i) => ({ ...e, strong: strong[i]! }));
  });

/** The three straight parts of a line, each with whose it is: the source's stub, the owner's lane, the target's stub. */
function parts(d: Route) {
  const [start, turn, back, end] = d.points as [Point, Point, Point, Point];
  const owner = d.kind === "account" ? d.from : d.to;
  return [
    { a: start, b: turn, whose: d.from },
    { a: turn, b: back, whose: owner },
    { a: back, b: end, whose: d.to },
  ].map((part) => ({ ...part, t: d.thickness }));
}
type Part = ReturnType<typeof parts>[number];
/** Whether two straight parts lie on each other for more than a point: parallel, their strokes overlapping, along a length. */
function overlaps(x: Part, y: Part): boolean {
  const across = (p: Part) => p.a.y === p.b.y && p.a.x !== p.b.x;
  const down = (p: Part) => p.a.x === p.b.x && p.a.y !== p.b.y;
  const span = (u: number, v: number, w: number, z: number) =>
    Math.min(Math.max(u, v), Math.max(w, z)) - Math.max(Math.min(u, v), Math.min(w, z));
  const close = (u: number, v: number) => Math.abs(u - v) < (x.t + y.t) / 2;
  if (across(x) && across(y)) return close(x.a.y, y.a.y) && span(x.a.x, x.b.x, y.a.x, y.b.x) > 0;
  if (down(x) && down(y)) return close(x.a.x, y.a.x) && span(x.a.y, x.b.y, y.a.y, y.b.y) > 0;
  return false;
}

test("N11: lines that share no node never lie on each other; lines of one node meet only on its own stub or lane; also where rows line up", () => {
  fc.assert(
    fc.property(anyRelations, anyStack, (edges, nodes) => {
      const drawn = routes(edges, nodes);
      for (const [i, d] of drawn.entries()) {
        for (const e of drawn.slice(i + 1)) {
          const common = new Set([d.from, d.to].filter((n) => n === e.from || n === e.to));
          for (const x of parts(d)) {
            for (const y of parts(e)) {
              if (!overlaps(x, y)) continue;
              assert.ok(
                x.whose === y.whose && common.has(x.whose),
                `${d.from} > ${d.to} lies on ${e.from} > ${e.to}: ${JSON.stringify([x, y])}`,
              );
            }
          }
        }
      }
    }),
    params,
  );
});

test("the lanes are ordered so that fewer lines cross: here the top account's lane lies left of the other's", () => {
  // Account a (top) uses the lowest project, account b the two above it. With a's lane left of b's, only b's line
  // from its node crosses a's lane; with a's lane right of b's, both of b's lines into its projects would.
  const rect = (x: number, y: number): Rect => ({ x, y, width: 100, height: 36 });
  const px = 100 + GAPS.projects;
  const rects = new Map<string, Placed>(
    [
      ["account:a", rect(0, 0)],
      ["account:b", rect(0, 44)],
      ["project:q", rect(px, 44)],
      ["project:r", rect(px, 88)],
      ["project:s", rect(px, 132)],
    ].map(([id, r]) => [id as string, { column: columnOf(id as string), rect: r as Rect }]),
  );
  const line = (from: string, to: string): MapEdge => ({ from, to, kind: "account", slot: 0, strong: false });
  const drawn = routes(
    [line("account:a", "project:s"), line("account:b", "project:q"), line("account:b", "project:r")],
    rects,
  );
  const lane = (owner: string) => drawn.find((d) => d.from === owner)!.lane;
  assert.ok(lane("account:a") < lane("account:b"));
  // Turned upside down, the better order turns too.
  const flipped = new Map([...rects].map(([id, n]) => [id, { ...n, rect: { ...n.rect, y: 200 - n.rect.y } }]));
  const again = routes(
    [line("account:a", "project:s"), line("account:b", "project:q"), line("account:b", "project:r")],
    flipped,
  );
  assert.ok(again.find((d) => d.from === "account:a")!.lane < again.find((d) => d.from === "account:b")!.lane);
});

test("N11: on any screen density every piece lies on whole device pixels, at one stroke width, and joins the next flush, so corners show no step", () => {
  const edge = (p: Route["pieces"][number]): [number, number, number, number] => [
    p.left,
    p.top,
    p.left + (p.kind === "bar" ? p.width : p.size),
    p.top + (p.kind === "bar" ? p.height : p.size),
  ];
  fc.assert(
    fc.property(
      anyRelations,
      anyStack,
      fc.constantFrom(1, 1.5, 2, 2.625, 3),
      fc.double({ min: 0, max: 1, noNaN: true }),
      (edges, nodes, ratio, shift) => {
        // The whole map moved by a fraction of a pixel, as a layout may place it.
        const moved = new Map(
          [...nodes].map(([id, n]) => [id, { ...n, rect: { ...n.rect, x: n.rect.x + shift, y: n.rect.y + shift } }]),
        );
        for (const d of routes(edges, moved, ratio)) {
          const stroke = Math.max(1, Math.round(d.thickness * ratio)) / ratio;
          assert.equal(d.stroke, stroke);
          for (const v of d.pieces.flatMap(edge))
            assert.ok(Math.abs(v * ratio - Math.round(v * ratio)) < 1e-6, `${v} at ${ratio}x`);
          for (const p of d.pieces) {
            if (p.kind === "bar") assert.ok(near(p.width, stroke) || near(p.height, stroke), JSON.stringify(p));
            else assert.ok(p.size >= stroke - 1e-9, JSON.stringify(p));
          }
          // Each piece meets the next along a full stroke width.
          for (let i = 1; i < d.pieces.length; i++) {
            const [l1, t1, r1, b1] = edge(d.pieces[i - 1]!);
            const [l2, t2, r2, b2] = edge(d.pieces[i]!);
            const x = Math.min(r1, r2) - Math.max(l1, l2);
            const y = Math.min(b1, b2) - Math.max(t1, t2);
            assert.ok(
              (near(x, 0) && near(y, stroke)) || (near(y, 0) && near(x, stroke)),
              `${i}: ${JSON.stringify([d.pieces[i - 1], d.pieces[i]])}`,
            );
          }
        }
      },
    ),
    params,
  );
});

test("N11: lanes never come closer than MAP.lanes.spacing, however many accounts and services: the gaps grow with them", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 25 }),
      fc.integer({ min: 1, max: 45 }),
      fc.integer({ min: 60, max: 300 }),
      (accounts, services, width) => {
        const gaps = mapGaps(accounts, services);
        const projects = Math.max(accounts, services);
        const nodes = new Map<string, Placed>();
        const put = (kind: string, column: ColumnKey, n: number, x: number) => {
          for (let i = 0; i < n; i++)
            nodes.set(`${kind}:${i}`, {
              column,
              rect: { x, y: i * (MAP.node.minHeight + MAP.nodeGap), width, height: MAP.node.minHeight },
            });
        };
        put("account", "accounts", accounts, 0);
        put("project", "projects", projects, width + gaps.projects);
        put("service", "services", services, 2 * width + gaps.projects + gaps.services);
        const lines: MapEdge[] = Array.from({ length: projects }, (_, i) => [
          { from: `account:${i % accounts}`, to: `project:${i}`, kind: "account" as const, slot: 0, strong: true },
          { from: `project:${i}`, to: `service:${i % services}`, kind: "service" as const, slot: null, strong: true },
        ]).flat();
        const drawn = routes(lines, nodes);
        for (const kind of ["account", "service"] as const) {
          const lanes = [...new Set(drawn.filter((d) => d.kind === kind).map((d) => d.lane))].sort((a, b) => a - b);
          assert.equal(lanes.length, kind === "account" ? accounts : services);
          for (let i = 1; i < lanes.length; i++)
            assert.ok(lanes[i]! - lanes[i - 1]! >= MAP.lanes.spacing - 1e-9, `${kind}: ${lanes[i]! - lanes[i - 1]!}`);
        }
      },
    ),
    params,
  );
});

test("the gaps: at least their least width, wider by a lane's spacing for each account or service beyond what fits", () => {
  assert.deepEqual(mapGaps(0, 0), { accounts: 0, projects: 96, services: 152 });
  assert.deepEqual(mapGaps(3, 7), { accounts: 0, projects: 96, services: 152 });
  assert.equal(mapGaps(20, 0).projects, 2 * MAP.lanes.margin + 20 * MAP.lanes.spacing);
  assert.equal(mapGaps(0, 40).services, 2 * MAP.lanes.margin + MAP.lanes.lead + 40 * MAP.lanes.spacing);
  // The map's width: the card's padding and edge, three columns of their least width (which grows with the text) and the gaps.
  const card = 2 * (MAP.card.paddingX + 1);
  assert.deepEqual(MAP.card, { paddingX: LIST_ROW.paddingX });
  for (const scale of [
    typeScale(undefined),
    typeScale({ base: 15 } as PluginFontSizes),
    typeScale({ base: 21 } as PluginFontSizes),
  ]) {
    assert.equal(mapWidth(3, 7, scale), card + 3 * mapColumnMin(scale) + 96 + 152);
    assert.equal(
      mapWidth(20, 40, scale),
      card + 3 * mapColumnMin(scale) + mapGaps(20, 40).projects + mapGaps(20, 40).services,
    );
  }
  assert.equal(mapWidth(3, 7, typeScale(undefined)), card + 3 * MAP.columnMin + 96 + 152);
  assert.deepEqual(map().gaps, mapGaps(3, 3));
});

test("lines leave and reach a node on rows at least a strong line apart", () => {
  assert.ok(MAP.ports.step >= MAP.line.strong, String(MAP.ports.step));
  // Near the middle: a row is never further from it than a quarter of the lowest node.
  assert.ok(MAP.ports.step <= MAP.node.minHeight / 4);
});

test("the map's shapes: pill nodes, lines 1.5 px faint and 2.5 px strong, gaps that fit the lanes, dimmed nodes still readable", () => {
  assert.deepEqual(MAP.line, { faint: 1.5, strong: 2.5 });
  // A pill: the radius is half the height.
  assert.equal(MAP_NODE_RADIUS * 2, MAP.node.minHeight);
  assert.ok(MAP.dimmed >= 0.3 && MAP.dimmed <= 0.5, String(MAP.dimmed));
  // A corner is rounded, but never wider than the margin a lane keeps from the nodes; lanes stand at least a
  // corner and a stroke apart, with room to spare.
  assert.ok(MAP.lanes.radius > 0 && MAP.lanes.radius + MAP.line.strong <= MAP.lanes.margin);
  assert.ok(MAP.lanes.spacing >= MAP.lanes.radius + MAP.line.strong + 2, String(MAP.lanes.spacing));
});

test("a node's place in the map is its column's place plus its place in the column; one not measured yet, or no longer in the map, has none", () => {
  const at = { accounts: { x: 0, y: 0 }, projects: { x: 300, y: 4 } };
  const columns = [
    { key: "accounts" as const, nodes: [{ id: "account:a" }] },
    { key: "projects" as const, nodes: [{ id: "project:p" }, { id: "project:q" }] },
    { key: "services" as const, nodes: [{ id: "service:s" }] },
  ];
  const measured = {
    "account:a": { x: 2, y: 10, width: 200, height: 36 },
    "project:p": { x: 0, y: 44, width: 260, height: 36 },
    // Measured once, gone from the map since: left out.
    "project:gone": { x: 0, y: 88, width: 900, height: 36 },
    // Its column is not measured yet.
    "service:s": { x: 0, y: 0, width: 200, height: 36 },
  };
  assert.deepEqual(
    [...placed(columns, at, measured)],
    [
      ["account:a", { column: "accounts", rect: { x: 2, y: 10, width: 200, height: 36 } }],
      ["project:p", { column: "projects", rect: { x: 300, y: 48, width: 260, height: 36 } }],
    ],
  );
});

test("a node gone from the map does not move the lanes: they stay inside the gap of the nodes shown", () => {
  const columns = [
    { key: "accounts" as const, nodes: [{ id: "account:a" }] },
    { key: "projects" as const, nodes: [{ id: "project:p" }] },
    { key: "services" as const, nodes: [{ id: "service:s" }] },
  ];
  const at = { accounts: { x: 0, y: 0 }, projects: { x: 300, y: 0 }, services: { x: 700, y: 0 } };
  const rect = (width: number, y = 0) => ({ x: 0, y, width, height: 36 });
  // A project and an account measured when the map was wider, gone since.
  const measured = {
    "account:a": rect(200),
    "project:p": rect(250),
    "service:s": rect(200),
    "project:gone": rect(600, 44),
    "account:gone": rect(290, 44),
  };
  const lines: MapEdge[] = [
    { from: "account:a", to: "project:p", kind: "account", slot: 0, strong: true },
    { from: "project:p", to: "service:s", kind: "service", slot: null, strong: true },
  ];
  const [toProject, toService] = routes(lines, placed(columns, at, measured));
  assert.ok(toProject!.lane > 200 && toProject!.lane < 300, String(toProject!.lane));
  assert.ok(toService!.lane > 550 && toService!.lane < 700, String(toService!.lane));
});

test("N11: a drawing again with the same data does not work the lines out again, though the screen makes the map anew on every drawing", () => {
  const at = { accounts: { x: 0, y: 0 }, projects: { x: 300, y: 0 }, services: { x: 700, y: 0 } };
  const pick = column(map(), "projects").nodes[0]!;
  // One drawing as the screen makes it: the model at its time, the map of it and the nodes placed, each anew.
  const drawing = (now: number, selection: Selection | null, moved: number) => {
    const v = mapView(connectionsModel(inputs({ now })), selection);
    const measured = Object.fromEntries(
      v.columns.flatMap((c) =>
        c.nodes.map((n, i): [string, Rect] => [
          n.id,
          { x: 0, y: i * 40 + (n.id === pick.id ? moved : 0), width: 200, height: 32 },
        ]),
      ),
    );
    return { edges: v.edges, nodes: placed(v.columns, at, measured) };
  };
  let worked = 0;
  const linesOf = routesOnce((...args) => {
    worked++;
    return routes(...args);
  });
  const steps: [string, number, Selection | null, number, number, number][] = [
    ["first", NOW, null, 0, 2, 1],
    ["a poll later, nothing changed", NOW + 60_000, null, 0, 2, 1],
    ["a node selected: its lines turn strong", NOW + 60_000, { kind: pick.kind, key: pick.key }, 0, 2, 2],
    ["a poll later, still selected", NOW + 120_000, { kind: pick.kind, key: pick.key }, 0, 2, 2],
    ["a node measured lower", NOW + 120_000, { kind: pick.kind, key: pick.key }, 8, 2, 3],
    ["another screen's pixels", NOW + 120_000, { kind: pick.kind, key: pick.key }, 8, 1, 4],
    ["a poll later again", NOW + 180_000, { kind: pick.kind, key: pick.key }, 8, 1, 4],
  ];
  let before: [Route[], number] | null = null;
  for (const [what, now, selection, moved, ratio, times] of steps) {
    const { edges, nodes } = drawing(now, selection, moved);
    const lines = linesOf(edges, nodes, ratio);
    assert.equal(worked, times, what);
    assert.deepEqual(lines, routes(edges, nodes, ratio), what);
    // Lines not worked out again are the very ones of the drawing before, so what is made of them can be kept too.
    if (before !== null && before[1] === times) assert.equal(lines, before[0], what);
    before = [lines, times];
  }
});

/** The input of `routes` on one drawing: the lines, the placed nodes and the screen's density. */
interface LinesInput {
  edges: MapEdge[];
  nodes: Map<string, Placed>;
  ratio: number;
}
type Step = string | number;
const RATIO = fc.constantFrom(1, 1.5, 2, 3);
const IDS = [...ACCOUNTS, ...PROJECTS, ...SERVICES];
/** The values a text field of the input may take, so a changed one is still a line or a node of the map. */
const TEXTS: Record<string, readonly string[]> = {
  from: IDS,
  to: IDS,
  kind: ["account", "service"],
  column: ["accounts", "projects", "services"],
};
/** One change of the input: none, any leaf anywhere, a node added or removed, a line added, removed or moved, the density. */
const anyChange = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("none" as const) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("leaf" as const), at: fc.nat(), pick: fc.nat(), number: ID }), weight: 6 },
  {
    arbitrary: fc.record({
      kind: fc.constant("node added" as const),
      id: fc.constantFrom(...IDS, "project:new"),
      y: ID,
      width: fc.double({ min: 0, max: 400, noNaN: true }),
    }),
    weight: 1,
  },
  { arbitrary: fc.record({ kind: fc.constant("node removed" as const), at: fc.nat() }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("line added" as const), at: fc.nat(), line: anyLine }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("line removed" as const), at: fc.nat() }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("line moved" as const), at: fc.nat(), to: fc.nat() }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("density" as const), ratio: RATIO }), weight: 1 },
);

/** Every leaf of plain data with its path: an array's index, a Map's key or an object's key at each step. */
function leavesOf(value: unknown, path: Step[] = [], out: [Step[], unknown][] = []): [Step[], unknown][] {
  if (Array.isArray(value)) value.forEach((item, i) => leavesOf(item, [...path, i], out));
  else if (value instanceof Map) for (const [key, item] of value) leavesOf(item, [...path, key], out);
  else if (value !== null && typeof value === "object")
    for (const [key, item] of Object.entries(value)) leavesOf(item, [...path, key], out);
  else out.push([path, value]);
  return out;
}

/** What is under `step` in `container`, an array, a Map or an object. */
const under = (container: unknown, step: Step): unknown =>
  container instanceof Map ? container.get(step) : (container as Record<Step, unknown>)[step];

/** The input with `change` made, as a copy: the input itself stays as it was. */
function changed(input: LinesInput, change: typeof anyChange extends fc.Arbitrary<infer C> ? C : never): LinesInput {
  const out = structuredClone(input);
  const ids = [...out.nodes.keys()];
  switch (change.kind) {
    case "none":
      break;
    case "leaf": {
      const leaves = leavesOf(out);
      const [path, old] = leaves[change.at % leaves.length]!;
      const key = path[path.length - 1]!;
      const others = (TEXTS[key] ?? []).filter((t) => t !== old);
      const value =
        typeof old === "boolean"
          ? !old
          : typeof old === "number"
            ? Object.is(change.number, old)
              ? old + 1
              : change.number
            : old === null
              ? change.pick % 3
              : others.length > 0
                ? others[change.pick % others.length]
                : `${String(old)} changed`;
      const container = path.slice(0, -1).reduce(under, out as unknown);
      if (container instanceof Map) container.set(key, value);
      else (container as Record<Step, unknown>)[key] = value;
      break;
    }
    case "node added":
      out.nodes.set(change.id, {
        column: columnOf(change.id),
        rect: { x: 0, y: change.y, width: change.width, height: 32 },
      });
      break;
    case "node removed":
      if (ids.length > 0) out.nodes.delete(ids[change.at % ids.length]!);
      break;
    case "line added":
      out.edges.splice(change.at % (out.edges.length + 1), 0, change.line);
      break;
    case "line removed":
      if (out.edges.length > 0) out.edges.splice(change.at % out.edges.length, 1);
      break;
    case "line moved":
      if (out.edges.length > 0)
        out.edges.splice(change.to % out.edges.length, 0, ...out.edges.splice(change.at % out.edges.length, 1));
      break;
    case "density":
      out.ratio = change.ratio;
      break;
  }
  return out;
}

test("N11: the lines are worked out again exactly when anything they read changed: any field of a line or a node, a node or a line added, removed or moved, the density; unchanged, the very lines before", () => {
  fc.assert(
    fc.property(anyLines, anyLayout, RATIO, anyChange, (lines, { rects: nodes }, ratio, change) => {
      let worked = 0;
      const linesOf = routesOnce((...args) => {
        worked++;
        return routes(...args);
      });
      // Lines as the screen makes them, object literals (`fc.record` may make one without a prototype, which
      // `sameData` takes as no plain data, so the same only as itself).
      const input: LinesInput = { edges: lines.map((e) => ({ ...e })), nodes, ratio };
      const first = linesOf(input.edges, nodes, ratio);
      // The same data made anew, as the screen does on every drawing: the very lines before, not worked out again.
      const same = structuredClone(input);
      assert.equal(linesOf(same.edges, same.nodes, same.ratio), first);
      assert.equal(worked, 1);
      // Changed anywhere: the lines of the changed input, exactly.
      const next = changed(input, change);
      assert.deepEqual(
        linesOf(next.edges, next.nodes, next.ratio),
        routes(next.edges, next.nodes, next.ratio),
        JSON.stringify(change),
      );
    }),
    params,
  );
});

// ---- What the lines cost (docs/classes/more-than-linear-work.md) ---------------

/**
 * The count of crossings as it was before it sorted the lanes: every piece across against every other owner's lane.
 * Kept here only as the reference the count must equal exactly; its rows are `exitAt` and `entryAt` of the map.
 */
function crossingsPairwise(
  lines: readonly MapEdge[],
  rects: ReadonlyMap<string, Rect>,
  gap: Gap,
  lanes: ReadonlyMap<string, number>,
): number {
  const row = 2 * MAP.ports.step;
  const exitAt = (r: Rect) => row * Math.round((r.y + r.height / 2) / row);
  const entryAt = (r: Rect) => row * Math.round((r.y + r.height / 2 - MAP.ports.step) / row) + MAP.ports.step;
  const ownerOf = (e: MapEdge) => (e.kind === "account" ? e.from : e.to);
  const spans = new Map<string, [number, number]>();
  for (const e of lines) {
    const ys = [exitAt(rects.get(e.from)!), entryAt(rects.get(e.to)!)];
    const [lo, hi] = spans.get(ownerOf(e)) ?? [Infinity, -Infinity];
    spans.set(ownerOf(e), [Math.min(lo, ...ys), Math.max(hi, ...ys)]);
  }
  const across = new Map<string, [string, number, number, number]>();
  for (const e of lines) {
    const own = ownerOf(e);
    const x = lanes.get(own)!;
    for (const piece of [
      [own, gap.left, x, exitAt(rects.get(e.from)!)],
      [own, x, gap.right, entryAt(rects.get(e.to)!)],
    ] as const) {
      across.set(piece.join(" "), [...piece]);
    }
  }
  let count = 0;
  for (const [own, a, b, y] of across.values()) {
    for (const [other, [lo, hi]] of spans) {
      const at = lanes.get(other)!;
      if (other !== own && a < at && at < b && lo < y && y < hi) count++;
    }
  }
  return count;
}

/** A coordinate, often a small whole number, so lanes, rows and the gap's edges often meet exactly. */
const COORD = fc.oneof(fc.integer({ min: -20, max: 60 }), fc.double({ min: -100, max: 200, noNaN: true }));
const anySpot = fc.tuple(COORD, fc.oneof(fc.integer({ min: 0, max: 40 }), fc.double({ min: 0, max: 80, noNaN: true })));
/** The lines of one gap with their nodes anywhere down, each owner's lane anywhere across (ties too), and the gap's edges anywhere. */
const anyGap = fc
  .record({
    kind: fc.constantFrom<"account" | "service">("account", "service"),
    owners: fc.integer({ min: 1, max: 8 }),
    others: fc.integer({ min: 1, max: 10 }),
  })
  .chain(({ kind, owners, others }) =>
    fc.record({
      kind: fc.constant(kind),
      pairs: fc.array(fc.tuple(fc.nat(owners - 1), fc.nat(others - 1)), { maxLength: 40 }),
      ownerSpots: fc.array(anySpot, { minLength: owners, maxLength: owners }),
      otherSpots: fc.array(anySpot, { minLength: others, maxLength: others }),
      xs: fc.array(COORD, { minLength: owners, maxLength: owners }),
      edges: fc.tuple(COORD, COORD),
    }),
  )
  .map(({ kind, pairs, ownerSpots, otherSpots, xs, edges: [left, right] }) => {
    const [ownerKind, otherKind] = kind === "account" ? ["account", "project"] : ["service", "project"];
    const rects = new Map<string, Rect>([
      ...ownerSpots.map(([y, height], i): [string, Rect] => [`${ownerKind}:${i}`, { x: 0, y, width: 10, height }]),
      ...otherSpots.map(([y, height], i): [string, Rect] => [`${otherKind}:${i}`, { x: 0, y, width: 10, height }]),
    ]);
    const lines: MapEdge[] = pairs.map(([o, t]) =>
      kind === "account"
        ? { from: `account:${o}`, to: `project:${t}`, kind, slot: 0, strong: false }
        : { from: `project:${t}`, to: `service:${o}`, kind, slot: null, strong: false },
    );
    const lanes = new Map(xs.map((x, i) => [`${ownerKind}:${i}`, x]));
    return { lines, rects, gap: { left, right, from: left, to: right }, lanes };
  });

test("N11: the crossings counted by sorted lanes are exactly those counted pair by pair, for any lines, rows and lanes, ties too", () => {
  fc.assert(
    fc.property(anyGap, ({ lines, rects, gap, lanes }) => {
      assert.equal(crossings(lines, rects, gap, lanes), crossingsPairwise(lines, rects, gap, lanes));
    }),
    params,
  );
});

/**
 * A map at `projects` projects with `MAX_ENTRIES` services each, none shared (a project's list may name services
 * outside the catalog), and the accounts at their cap, laid out as the screen does: pills a node's height and gap
 * apart, the columns the gaps of `mapGaps` apart. With the gap of its services and their lanes as `routes` places them.
 */
function bigMap(projects: number) {
  const accounts = MAX_ACCOUNTS;
  const services = projects * MAX_ENTRIES;
  const gaps = mapGaps(accounts, services);
  const [width, step] = [MAP.columnMin, MAP.node.minHeight + MAP.nodeGap];
  const [xp, xs] = [width + gaps.projects, 2 * width + gaps.projects + gaps.services];
  const nodes = new Map<string, Placed>();
  const edges: MapEdge[] = [];
  const at = (column: ColumnKey, x: number, i: number): Placed => ({
    column,
    rect: { x, y: i * step, width, height: MAP.node.minHeight },
  });
  for (let a = 0; a < accounts; a++) nodes.set(`account:a${a}`, at("accounts", 0, a));
  for (let p = 0; p < projects; p++) {
    nodes.set(`project:p${p}`, at("projects", xp, p));
    edges.push({
      from: `account:a${p % accounts}`,
      to: `project:p${p}`,
      kind: "account",
      slot: p % accounts,
      strong: false,
    });
    for (let k = 0; k < MAX_ENTRIES; k++) {
      const s = p * MAX_ENTRIES + k;
      nodes.set(`service:s${s}`, at("services", xs, s));
      edges.push({ from: `project:p${p}`, to: `service:s${s}`, kind: "service", slot: null, strong: false });
    }
  }
  const lines = edges.filter((e) => e.kind === "service");
  const gap: Gap = {
    left: xp + width,
    right: xs,
    from: xp + width + MAP.lanes.margin + MAP.lanes.lead,
    to: xs - MAP.lanes.margin,
  };
  const lanes = new Map(lines.map((e, i) => [e.to, gap.from + ((i + 0.5) * (gap.to - gap.from)) / lines.length]));
  const rects = new Map([...nodes].map(([id, n]) => [id, n.rect]));
  return { edges, nodes, lines, rects, gap, lanes };
}

/**
 * Projects with `MAX_ENTRIES` distinct services each, for `crossings` (one count) and `routes` (both gaps, each counted
 * for both orders, and every line's pieces). Measured on a quiet machine at the sizes: crossings about 2, 25 and 130
 * ms, routes about 11, 130 and 550 ms; counted pair by pair, crossings took 128 ms and routes 323 ms already at 20
 * projects, minutes at 300, so pair by pair fails at 300.
 *
 * Input shapes of the N11 test (docs/classes/more-than-linear-work.md): the projects with their services and routes
 * grow; the accounts stand at their cap. Shared keys: many lines on one account's node, up to `MAX_LIST` routes out of
 * one project, and the lanes of one gap shared by all its lines (the sorted lanes); services are not shared, as a
 * service's lines cross the same lanes as a project's. The hit's place, duplicates and chains do not apply: the lines
 * are counted and placed, never looked up, the map holds each node and line once, and no line refers to another.
 */
const LINES_SIZES = [20, 300, MAX_PROJECTS];

test("N11: the lines of a map are worked out in linear time: crossings and routes at 20, 300 and 1000 projects with 50 services each, and with five routes per project grown past their cap", () => {
  const unit = `projects with ${MAX_ENTRIES} services each`;
  linearOnLongList("crossings", unit, { at: LINES_SIZES, ceilingMs: 3000 }, bigMap, (m) =>
    crossings(m.lines, m.rects, m.gap, m.lanes),
  );
  linearOnLongList("routes", unit, { at: LINES_SIZES, ceilingMs: 6000 }, bigMap, (m) => routes(m.edges, m.nodes, 2));
  // With routes too, five per project (up to `MAX_LIST` of them out of one project), past their cap from 100 projects
  // on: the map reads the model as given. Laid out as the screen does.
  linearOnLongList(
    "routes with route lines",
    `${unit} and five routes each`,
    { at: LINES_SIZES, ceilingMs: 9000 },
    (n) => laidOut(mapView(withRoutes(bigModel(n), (n * MAX_LIST) / 100, MAX_LIST), null)),
    (m) => routes(m.edges, m.nodes, 2),
  );
});

/**
 * Projects with `MAX_ENTRIES` distinct services each, for `mapView` three times (without a selection, a service and an
 * account selected). Measured on a quiet machine at the sizes: about 19, 70 and 350 ms; with a walk over the projects
 * for each node, 680 ms already at 100 and 4.6 s at 300. The sizes start at 20, where such a walk is still quick: from
 * 100, where it is not, to 300 it grows only by a little more than the bound. With routes, a walk over the routes for
 * each route's plan hides behind the services' work (1.9 times the work at 1000 projects); without services, five
 * routes per project, the map takes about 7 ms at 100 projects and 210 ms at 3000, with that walk 20 ms and 27 s.
 *
 * Input shapes of the N10 test (docs/classes/more-than-linear-work.md): the projects with their services and routes
 * grow, also without services, so the routes' work shows; the accounts stand at their cap. The hit at the end: the
 * project, service and account selected are the last of their lists. Shared keys: each account the account of many
 * projects, and up to `MAX_LIST` routes out of one project; services are not shared here, `projectIndex` is checked
 * against a walk with shared ones. Duplicates and chains do not apply: the model holds each node once, and no node
 * refers to another.
 */
const MAP_VIEW_SIZES = [20, 300, MAX_PROJECTS];
const ROUTE_PLAN_SIZES = [MAX_PROJECTS / 10, 3 * MAX_PROJECTS];

test("N10: the map's view of a model is made in linear time: 20, 300 and 1000 projects with 50 services each, none shared, and 100 and 3000 without services, with five routes per project grown past their cap, with and without a selection", () => {
  const unit = `projects with ${MAX_ENTRIES} services each`;
  // The nodes selected are the last of their lists, so the card's lookup of a service or an account finds it last.
  const last = (m: ConnectionsModel) => ({
    project: m.projects.at(-1)!.id,
    service: m.entries!.at(-1)?.entry,
    account: m.accounts.at(-1)!.name,
  });
  linearOnLongList("mapView", unit, { at: MAP_VIEW_SIZES, ceilingMs: 3000 }, bigModel, (m) => {
    mapView(m, null);
    mapView(m, { kind: "service", key: last(m).service! });
    mapView(m, { kind: "account", key: last(m).account });
  });
  // With routes too, five per project, past their cap (`MAX_LIST`) from 100 projects on, up to `MAX_LIST` of them out
  // of the first project, and the last project and the first, with those routes, selected.
  linearOnLongList(
    "mapView with routes",
    `${unit} and five routes each`,
    { at: MAP_VIEW_SIZES, ceilingMs: 5000 },
    (n) => withRoutes(bigModel(n), (n * MAX_LIST) / 100, MAX_LIST),
    (m) => {
      mapView(m, null);
      mapView(m, { kind: "project", key: last(m).project });
      mapView(m, { kind: "project", key: "p0" });
      mapView(m, { kind: "account", key: last(m).account });
    },
  );
  // And the routes without services, so a project's work is small enough that a lookup of a route's plan by a walk
  // over the routes shows: five routes per project, 100 and 3000 projects (the map reads the model as given, so the
  // projects grow past their cap too).
  linearOnLongList(
    "mapView with routes",
    "projects without services and five routes each",
    { at: ROUTE_PLAN_SIZES, ceilingMs: 4000 },
    (n) => withRoutes(bigModelOf(n), (n * MAX_LIST) / 100, MAX_LIST),
    (m) => {
      mapView(m, null);
      mapView(m, { kind: "project", key: last(m).project });
      mapView(m, { kind: "project", key: "p0" });
      mapView(m, { kind: "account", key: last(m).account });
    },
  );
});

/**
 * The ports of one project with 500 routes out (the cap) and with 20000, on a map of one project more without
 * services: the ports are ordered by the partner's row and the lanes by the route's length, one sort each, never by
 * trying orders (50 routes have 50! orders) and never by inserting each route at its place. The map reads the model as
 * given, so the routes out of one project grow past their cap (`MAX_LIST`), and the projects with them. Measured on a
 * quiet machine: about 5 and 175 ms for both orders; inserted at its place by a walk over the ports, 11 ms and 9.4 s.
 * In the order `withRoutes` gives alone, such a walk finds each place at the first port and passes; up to the cap
 * alone, it hides behind the map's work.
 *
 * Input shapes (docs/classes/more-than-linear-work.md): the routes out of one project grow, all on the selected
 * project's node (shared keys); the accounts stand at their cap (`MAX_ACCOUNTS`, B42), each the account of many
 * projects; the hit at the end: the routes come in the order the sort gives them, so a walk for each route's place
 * runs to the end of the ports placed, and also in the reverse. Duplicates and chains do not apply, as a route refers
 * to projects, not to another route, and the model holds each route once.
 */
const PORT_SIZES = [MAX_LIST, 40 * MAX_LIST];
/** The routes' lines, at a tenth of the cap and the cap, on a map of `MAX_LIST` + 1 projects. */
const PORT_LINES_SIZES = [MAX_LIST / 10, MAX_LIST];

/** `model` with the routes out of its first project in reverse. */
const reversedOut = (model: ConnectionsModel): ConnectionsModel => ({
  ...model,
  projects: model.projects.map((p, i) =>
    i === 0 && p.routes !== null ? { ...p, routes: { ...p.routes, out: [...p.routes.out].reverse() } } : p,
  ),
});

test("N13: the ports of a project are laid out in linear time: 500 and 20000 routes out of one project, grown past their cap, in their sorted order and the reverse, and their lines at a tenth of the cap and the cap", () => {
  // `withRoutes` gives the routes out of the first project nearest first, the reverse of the ports' order (farthest
  // first below the project).
  linearOnLongList(
    "ports",
    "routes out of one project",
    { at: PORT_SIZES, ceilingMs: 3000 },
    (n) => {
      const given = withRoutes(bigModelOf(n + 1), n, n);
      return { given, sorted: reversedOut(given) };
    },
    ({ given, sorted }) => {
      mapView(sorted, { kind: "project", key: "p0" });
      mapView(given, { kind: "project", key: "p0" });
    },
  );
  // And the lines of those routes placed on screen, as `routes` works them out.
  linearOnLongList(
    "route lines",
    "routes out of one project",
    { at: PORT_LINES_SIZES, ceilingMs: 60 },
    (n) => laidOut(mapView(withRoutes(bigModelOf(MAX_LIST + 1), n, n), null)),
    ({ edges, nodes }) => routes(edges, nodes, 2),
  );
});

/** `bigModel` without its services: projects, the accounts at their cap. */
const bigModelOf = (projects: number): ConnectionsModel => {
  const m = bigModel(projects);
  return {
    ...m,
    entries: [],
    projects: m.projects.map((p) => ({ ...p, entries: [] })),
    counts: { ...m.counts, services: 0 },
  };
};

/** The projects a node stands for, by a walk over the projects for each node: the map's way before its index, kept only here as the reference. */
const projectsByWalk =
  (m: ConnectionsModel) =>
  ({ kind, key }: Selection) =>
    m.projects.filter((p) =>
      kind === "project"
        ? p.id === key
        : kind === "account"
          ? p.account?.name === key
          : p.entries?.some((e) => e.entry === key),
    );

test("N10: the map's projects per node come from one index: the map with it is exactly the map with a walk over the projects per node, for any model and selection", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      for (const sel of selections(m))
        assert.deepEqual(mapView(m, sel), mapView(m, sel, projectsByWalk(m)), JSON.stringify(sel));
    }),
    params,
  );
  // A project that names a service twice, and an account and a service no project has.
  const m = connectionsModel(inputs());
  const twice = {
    ...m,
    projects: m.projects.map((p) => (p.entries === null ? p : { ...p, entries: [...p.entries, ...p.entries] })),
  };
  const none: Selection[] = [
    { kind: "service", key: "none" },
    { kind: "account", key: "none" },
  ];
  for (const sel of [...selections(twice).filter((s) => s !== null), ...none])
    assert.deepEqual(projectIndex(twice.projects)(sel), projectsByWalk(twice)(sel), JSON.stringify(sel));
});

// ---- The screen, by its source -------------------------------------------------------------------

test("the switch: List or Map, wide only, at the top right of the tab; a phone shows the list", () => {
  const tab = component("Connections");
  assert.match(tab, /const views = useViewChoice\(\);/);
  assert.match(tab, /const shown = shownView\(views\.chosen, compact, fits\);/);
  // The tab has no title (L18): the switch stands alone in a row at the right, drawn only while not compact.
  const switches = jsxIn(functionIn("client/connections-screen.tsx", "Connections"), "ViewSwitch");
  assert.deepEqual(
    switches.map((s) => {
      const row = s.node.parent;
      let at: ts.Node = row.parent;
      while (ts.isParenthesizedExpression(at)) at = at.parent;
      return [
        s.attributes.get("chosen"),
        ts.isJsxElement(row) ? objectOf(jsx(row).values.get("style")).get("justifyContent") : null,
        ts.isJsxElement(row) ? jsx(row).children : null,
        ts.isConditionalExpression(at) ? [printed(at.condition), printed(at.whenTrue)] : null,
      ];
    }),
    [["views.chosen", '"flex-end"', ["<ViewSwitch>"], ["compact", "null"]]],
  );
  // The tiles and the search belong to the list.
  assert.match(tab, /\{shown === "list" \? \(\s*<>\s*<View accessibilityRole="tablist"/);
  // Drawn as Paseo's segmented control, the one segments block of the client (`Segments`, `client/visuals.tsx`).
  const toggle = component("ViewSwitch");
  assert.match(toggle, /<Segments\s+options=\{VIEWS\}\s+chosen=\{chosen\}/);
  assert.match(toggle, /onChoose=\{onChoose\}/);
  const segments = component("Segments", "visuals.tsx");
  assert.match(segments, /accessibilityState=\{\{ selected: on \}\}/);
  assert.match(segments, /onPress=\{\(\) => onChoose\(option\)\}/);
});

/**
 * The lines' check, on the screen's code or other code (the mutations), read as the compiler parses it
 * (docs/classes/pattern-source-checks.md): a comment or a string is no code to it, a style key counts by its name and a
 * value as the compiler prints it.
 */
function linesCheck(screen: string): void {
  const file = "client/connections-screen.tsx";
  const fn = functionIn(file, "MapLines", screen);
  const only = (name: string) => {
    const found = initializers(fn, name).map(printed);
    assert.equal(found.length, 1, `MapLines: one ${name}`);
    return found[0];
  };
  // Behind the nodes, never pressed, and hidden from screen readers.
  const [layer, ...others] = returnedJsx(fn);
  assert.ok(layer !== undefined && others.length === 0);
  assert.deepEqual(
    [
      layer.attributes.get("accessibilityElementsHidden"),
      layer.attributes.get("importantForAccessibility"),
      objectOf(layer.values.get("style")).get("pointerEvents"),
    ],
    ["true", '"no-hide-descendants"', '"none"'],
  );
  // On whole device pixels of this screen; each line also at the other strength, which it fades from or to.
  assert.equal(only("routed"), "routesOf(edges, nodes, PixelRatio.get())");
  assert.equal(only("flipped"), "flippedOf(edges.map((e) => ({ ...e, strong: !e.strong })), nodes, PixelRatio.get())");
  assert.equal(
    only("others"),
    "useMemo(() => new Map(flipped.map((line) => [`${line.from} ${line.to}`, line])), [flipped])",
  );
  // Each line a MapLine in its colour, its other strength in that one's colour; at rest it draws its own pieces.
  assert.deepEqual(
    jsxIn(fn, "MapLine").map((l) => ["key", "line", "color", "other"].map((name) => l.attributes.get(name))),
    [
      [
        "`${line.from} ${line.to}`",
        "line",
        "colorOf(line)",
        "other === undefined ? null : { line: other, color: colorOf(other) }",
      ],
    ],
  );
  const line = functionIn(file, "MapLine", screen);
  assert.deepEqual(
    jsxIn(line, "LinePieces").map((l) => [l.attributes.get("line"), l.attributes.get("color")]),
    [
      ["line", "color"],
      ["faint.line", "faint.color"],
      ["strong.line", "strong.color"],
    ],
  );
  const drawn = functionIn(file, "LinePieces", screen);
  // Nothing is turned: every bar lies across or down, and a corner is two borders with one round end.
  for (const f of [fn, line, drawn]) assert.doesNotMatch(printed(f), /rotate/);
  const pieces = jsxIn(drawn, "View")
    .filter((v) => v.attributes.has("key"))
    .map((v) => objectOf(v.values.get("style")));
  assert.deepEqual(
    pieces.map((p) => ["left", "top", "width", "height", "backgroundColor", "borderColor"].map((key) => p.get(key))),
    [
      ["piece.left", "piece.top", "piece.width", "piece.height", "color", undefined],
      ["piece.left", "piece.top", "piece.size", "piece.size", undefined, "color"],
    ],
  );
  assert.deepEqual(
    [...pieces[1]!].filter(([key]) => key.startsWith("...") || key.startsWith("[")),
    [
      ["...Object.fromEntries(CORNER_SIDES[piece.corner].map((side) => [`border${side}Width`, line.stroke]))", ""],
      ["[`border${piece.corner}Radius`]", "piece.size"],
    ],
  );
  // An account's strong line in its mark's colour, a strong service line in the strong line colour, faint ones fainter.
  assert.equal(only("colors"), "mapLineColors(theme.colors)");
  // A route's line in its state's colour: the warning colour where it does not work, strong in the text colour.
  assert.equal(
    only("colorOf"),
    "(line: MapEdge) => line.route !== undefined ? routeLineColor(line.route.tone, line.strong, theme.colors) : !line.strong ? colors.faint : line.slot !== null ? accountLineColor(line.slot, theme.colors) : colors.strong",
  );
  // Strong lines last, over the faint ones.
  assert.equal(
    only("lines"),
    "useMemo(() => [...routed].sort((a, b) => Number(a.strong) - Number(b.strong)), [routed])",
  );
  // Drawn before the columns, so the nodes lie on top.
  const panel = functionIn(file, "MapPanel", screen);
  const tags = jsxIn(panel).map((e) => e.tag);
  assert.ok(tags.includes("MapLines") && tags.indexOf("MapLines") < tags.indexOf("MapNodeButton"), tags.join(" "));
  // The columns stand the gaps apart that the lanes are made for, in the header line too.
  assert.deepEqual(initializers(panel, "gaps").map(printed), ["map.gaps"]);
  assert.equal(
    jsxIn(panel).filter(
      (e) => e.values.has("style") && objectOf(e.values.get("style")).get("marginLeft") === "gaps[column.key]",
    ).length,
    2,
  );
}

test("the lines are plain views, no SVG: bars and rounded corners along lanes, behind the nodes, never pressed and hidden from screen readers", () => {
  linesCheck(readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8"));
  // No SVG anywhere else in the client either: "the lines are no SVG, nor anything else in the client: ..." in
  // test/client.tree.test.ts.
});

test("the lines' check reads code, not text: a rule kept only in a comment and replaced fails it", () => {
  const screen = readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8");
  linesCheck(screen);
  const routed = "const routed = routesOf(edges, nodes, PixelRatio.get());";
  assert.throws(
    () => linesCheck(commentedOut(screen, routed, "const routed = routesOf(edges, nodes, 1);")),
    assert.AssertionError,
  );
  const strong =
    "const lines = useMemo(() => [...routed].sort((a, b) => Number(a.strong) - Number(b.strong)), [routed]);";
  assert.throws(() => linesCheck(commentedOut(screen, strong, "const lines = routed;")), assert.AssertionError);
  const layer = 'style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}';
  assert.throws(
    () => linesCheck(commentedOut(screen, layer, layer.replace('"none"', '"auto"'))),
    assert.AssertionError,
  );
});

/**
 * Where the lines run, on the screen's code or other code (the mutations), read as the compiler parses it: the screen
 * never calls `routes` itself; `MapLines` keeps each of its two `routesOnce` (the lines, and the lines at the other
 * strength they fade from or to) across drawings (made in a `useState`), so the lines
 * are worked out again only when what they read changed, not on every drawing (docs/classes/more-than-linear-work.md).
 */
function routesCheck(screen: string): void {
  const file = "client/connections-screen.tsx";
  const calls = (node: ts.Node, name: string) =>
    nodesIn(node).filter(
      (n): n is ts.CallExpression =>
        ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name,
    );
  assert.deepEqual(calls(parseSource(file, screen), "routes").map(printed), [], "the screen calls routes itself");
  const fn = functionIn(file, "MapLines", screen);
  const made = calls(fn, "routesOnce");
  assert.equal(made.length, 2, "MapLines: two routesOnce, the lines and the lines at the other strength");
  for (const each of made) {
    const init = each.parent;
    const state = init.parent;
    assert.ok(
      ts.isArrowFunction(init) &&
        init.body === each &&
        ts.isCallExpression(state) &&
        printed(state.expression) === "useState" &&
        state.arguments[0] === init,
      "MapLines: a routesOnce is made anew on every drawing, not once in a useState",
    );
    const kept = state.parent;
    assert.ok(
      ts.isVariableDeclaration(kept) && ts.isArrayBindingPattern(kept.name) && kept.name.elements.length === 1,
      "MapLines: the useState of a routesOnce is not kept by name",
    );
    const name = printed(kept.name.elements[0]!);
    assert.equal(calls(fn, name).length, 1, `MapLines: ${name} is called once`);
  }
}

test("N11: the lines are worked out once per change of what they read: MapLines keeps its routesOnce across drawings and the screen never calls routes itself", () => {
  const screen = readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8");
  routesCheck(screen);
  const keep = "const [routesOf] = useState(() => routesOnce());";
  assert.throws(() => routesCheck(commentedOut(screen, keep, "const routesOf = routesOnce();")), assert.AssertionError);
  const call = "const routed = routesOf(edges, nodes, PixelRatio.get());";
  assert.throws(
    () => routesCheck(commentedOut(screen, call, "const routed = routes(edges, nodes, PixelRatio.get());")),
    assert.AssertionError,
  );
});

/**
 * The map node's check, on the screen's code or other code (the mutations), read as the compiler parses it
 * (docs/classes/pattern-source-checks.md): a comment or a string is no code to it, an attribute or a style key counts
 * by its name and a value as the compiler prints it.
 */
function nodeCheck(screen: string): void {
  const file = "client/connections-screen.tsx";
  const node = functionIn(file, "MapNodeButton", screen);
  const [root, ...others] = returnedJsx(node);
  assert.ok(root !== undefined && others.length === 0);
  // The radio in an outer view that is placed (measured where the column puts it) and fades the dimming.
  assert.equal(root.tag, "GlideView");
  assert.equal(root.attributes.get("onLayout"), "(event) => onPlaced(event.nativeEvent.layout)");
  assert.deepEqual(
    root.elements.map((e) => e.tag),
    ["Pressable"],
  );
  const button = root.elements[0]!;
  // A radio can be checked or not, on the web (aria-checked) and natively (accessibilityState), without any cast.
  assert.deepEqual(
    ["role", "aria-checked", "accessibilityState", "accessibilityLabel"].map((name) => button.attributes.get(name)),
    ['"radio"', "node.selected", "{ checked: node.selected }", "node.accessibilityLabel"],
  );
  assert.deepEqual(
    jsxIn(node).flatMap((e) =>
      [...e.attributes].filter(
        ([name, value]) => name === "aria-selected" || (name === "accessibilityRole" && value === '"button"'),
      ),
    ),
    [],
  );
  assert.deepEqual(
    jsxIn(functionIn(file, "MapPanel", screen)).filter((e) => e.attributes.get("role") === '"radiogroup"').length,
    1,
  );
  // A pill whose height and radius grow with its text: its edge is the map node's from the edges block, in the strong
  // line, and nothing after it changes its radius or its colour.
  const style = button.values.get("style");
  assert.ok(style !== undefined && ts.isArrowFunction(style), printed(style ?? button.node));
  const pill = objectOf(style.body);
  assert.deepEqual(
    ["minHeight", '...cardEdge(theme, "strong", "node")', "borderRadius", "opacity", "borderColor"].map((key) =>
      pill.get(key),
    ),
    ["scale.px(MAP.node.minHeight)", "", undefined, undefined, undefined],
  );
  // A dimmed node at MAP.dimmed, the others whole, faded by the outer view.
  assert.deepEqual(initializers(node, "dim").map(printed), ["useGlide(node.dimmed ? 1 : 0)"]);
  assert.deepEqual(
    ["glide", "fade", "style"].map((name) => root.attributes.get(name)),
    ["dim", "[1, MAP.dimmed]", undefined],
  );
  // A selected node's edge in the opened card's colour: a ring over the pill's own edge, the same radius, while it is
  // selected or fading out; never pressed and not read.
  assert.deepEqual(initializers(node, "ring").map(printed), ["useGlide(node.selected ? 1 : 0)"]);
  const rings = nodesIn(button.node).filter(
    (n): n is ts.ConditionalExpression =>
      ts.isConditionalExpression(n) && printed(n.condition) === "node.selected || ring.moving",
  );
  assert.equal(rings.length, 1);
  const ring = jsx(rings[0]!.whenTrue);
  assert.deepEqual(
    [
      ring.tag,
      ...["glide", "fade", "accessibilityElementsHidden", "importantForAccessibility", "aria-hidden"].map((name) =>
        ring.attributes.get(name),
      ),
    ],
    // No fade: the ring's opacity is the glide's own, 0 at rest unselected, 1 selected.
    ["GlideView", "ring", undefined, "true", '"no-hide-descendants"', "true"],
  );
  assert.deepEqual(
    [...objectOf(ring.values.get("style"))],
    [
      ["position", '"absolute"'],
      ["left", "-1"],
      ["top", "-1"],
      ["right", "-1"],
      ["bottom", "-1"],
      ['...openEdge(theme, "node")', ""],
      ["pointerEvents", '"none"'],
    ],
  );
  // A project's name is the base size (14 at Paseo's default)/600 here as in the rows; a service's stays regular. The
  // title on one line, cut with an ellipsis.
  const name = jsxIn(node, "Words").filter((t) => JSON.stringify(t.children) === '["{node.label}"]');
  assert.deepEqual(
    name.map((t) => [
      t.attributes.get("numberOfLines"),
      t.attributes.get("size"),
      t.attributes.get("line"),
      t.attributes.get("weight"),
    ]),
    [["1", '"base"', undefined, 'node.kind === "service" ? "normal" : "semibold"']],
  );
}

test("a project's node is as tall as its ports need (projectNodeHeight of the map's ports), the others keep their least height; a route within a project shows by its mark in its state's colour", () => {
  const panel = functionIn("client/connections-screen.tsx", "MapPanel");
  assert.deepEqual(
    jsxIn(panel, "MapNodeButton").map((e) => e.attributes.get("height")),
    ['column.key === "projects" ? projectNodeHeight(map.ports, scale) : null'],
  );
  const node = functionIn("client/connections-screen.tsx", "MapNodeButton");
  const style = returnedJsx(node)[0]!.elements[0]!.values.get("style") as ts.ArrowFunction;
  assert.equal(objectOf(style.body).get("height"), "height ?? undefined");
  const within = jsxIn(node, "ToneIcon").filter((i) => i.attributes.get("name") === '"Repeat"');
  assert.deepEqual(
    within.map((i) => i.attributes.get("tone")),
    ["node.within.tone"],
  );
  // The legend shows each kind of line in the colour the map draws it: a use, a route, one that waits, one that does
  // not work.
  const legend = jsxIn(panel, "LegendLine").map((e) => [e.attributes.get("color"), e.attributes.get("label")]);
  assert.deepEqual(legend, [
    ["mapLineColors(theme.colors).faint", "map.legend.uses"],
    ['routeLineColor("success", false, theme.colors)', "map.legend.route"],
    ['routeLineColor("muted", false, theme.colors)', "map.legend.waits"],
    ['routeLineColor("warning", false, theme.colors)', "map.legend.notWorking"],
  ]);
});

test("the map node's check reads code, not text: a rule kept only in a comment and replaced fails it", () => {
  const screen = readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8");
  nodeCheck(screen);
  assert.throws(
    () => nodeCheck(commentedOut(screen, "minHeight: scale.px(MAP.node.minHeight),", "minHeight: MAP.node.minHeight,")),
    assert.AssertionError,
  );
});

test("every node is a pill that says what it is and what it relates to, and whether it is picked: one choice of the map's, a radio in a radio group", () => {
  nodeCheck(readFileSync(join(ROOT, "client/connections-screen.tsx"), "utf8"));
});

test("the web announces what is selected: the List or Map switch sets aria-selected, as native gets accessibilityState", () => {
  // React Native Web makes no aria-selected of accessibilityState; it does of the aria prop.
  assert.match(component("ViewSwitch"), /<Segments/);
  const toggle = component("Segments", "visuals.tsx");
  // A tab is where aria-selected belongs: the switch is a tab list of two.
  assert.match(toggle, /accessibilityRole="tablist"/);
  assert.match(toggle, /accessibilityRole="tab"/);
  assert.match(toggle, /aria-selected=\{on\}/);
  assert.match(toggle, /accessibilityState=\{\{ selected: on \}\}/);
});

// ---- Routes on the map ---------------------------------------------------------------------------

/**
 * `v` laid out as the screen does at scale 1: three columns of the least width, the gaps of `v.gaps` apart, the nodes
 * stacked a node gap apart, a project as tall as its ports need (`projectNodeHeight`).
 */
function laidOut(v: MapView): { edges: MapEdge[]; nodes: Map<string, Placed> } {
  const width = MAP.columnMin;
  const x = { accounts: 0, projects: width + v.gaps.projects, services: 2 * width + v.gaps.projects + v.gaps.services };
  const nodes = new Map<string, Placed>();
  for (const c of v.columns) {
    const height = c.key === "projects" ? projectNodeHeight(v.ports, typeScale(undefined)) : MAP.node.minHeight;
    c.nodes.forEach((n, i) =>
      nodes.set(n.id, { column: c.key, rect: { x: x[c.key], y: i * (height + MAP.nodeGap), width, height } }),
    );
  }
  return { edges: v.edges, nodes };
}

test("routes on the map: a line from project to project for each route between two projects it shows, with its ports, its lane and its state", () => {
  const v = mapView(connectionsModel(inputs(ROUTES)), null);
  // The projects by title: billing-api, blog, research-notes, web-shop. No line within web-shop or to the removed project.
  assert.deepEqual(
    v.edges.filter((e) => e.kind === "route").map((e) => [edge(e), e.route]),
    [
      ["project:p-billing > project:p-notes", { exit: -1, entry: 1, lane: 2, tone: "warning" }],
      ["project:p-blog > project:p-shop", { exit: -1, entry: 2, lane: 3, tone: "warning" }],
      // research-notes takes the route from billing-api above it on its first port in, the one from web-shop below it next.
      ["project:p-notes > project:p-shop", { exit: -1, entry: 1, lane: 0, tone: "success" }],
      ["project:p-shop > project:p-notes", { exit: -1, entry: 2, lane: 1, tone: "success" }],
    ],
  );
  // The other lines carry no route plan.
  for (const e of v.edges.filter((f) => f.kind !== "route")) assert.equal(e.route, undefined, edge(e));
  // Two routes reach research-notes and web-shop each: their nodes are as tall as two ports below the account's line need.
  assert.equal(v.ports, 2);
  assert.deepEqual(v.legend, {
    box: "Box running",
    uses: "Uses",
    route: "Route",
    waits: null,
    notWorking: "Not working",
  });
  assert.deepEqual(v.gaps, mapGaps(3, 4, 4));
  // A project's node says its routes, the one within it, and that one needs a look (each here has one that does not work).
  assert.deepEqual(
    column(v, "projects").nodes.map((n) => [n.label, n.within, n.accessibilityLabel]),
    [
      ["billing-api", null, "billing-api: No account, 1 service, Stopped, 1 route, needs a look"],
      ["blog", null, "blog: Work, 1 service, No box yet, 1 route, needs a look"],
      ["research-notes", null, "research-notes: personal, 1 service, Not working, 3 routes, needs a look"],
      [
        "web-shop",
        { tone: "success", word: "Working" },
        "web-shop: Work, 4 services, Running, 5 routes, within this project: Working, needs a look",
      ],
    ],
  );
  // Selected, web-shop lights the projects of its routes and its route lines; an account lights none.
  const shop = mapView(connectionsModel(inputs(ROUTES)), { kind: "project", key: "p-shop" });
  assert.deepEqual(
    strong(shop)
      .filter((e) => e.endsWith("project:p-shop") || e.startsWith("project:p-shop > project"))
      .sort(),
    [
      "account:work > project:p-shop",
      "project:p-blog > project:p-shop",
      "project:p-notes > project:p-shop",
      "project:p-shop > project:p-notes",
    ],
  );
  assert.ok(undimmed(shop).includes("project:p-blog") && undimmed(shop).includes("project:p-notes"));
  const work = mapView(connectionsModel(inputs(ROUTES)), { kind: "account", key: "work" });
  assert.deepEqual(
    work.edges.filter((e) => e.kind === "route" && e.strong),
    [],
  );
  // The messages document's sentence stands above the map, as above the list.
  const off = mapView(
    connectionsModel(
      inputs({
        ...ROUTES,
        messages: read({ ...valueOf(ROUTES.messages), stage2Enabled: false }),
      }),
    ),
    null,
  );
  assert.deepEqual(
    off.notices.map((n) => n.key),
    ["messages"],
  );
  // Routes that are off or not checked are drawn as faint as a use: the legend says so, and names no line not there.
  assert.deepEqual(off.legend, {
    box: "Box running",
    uses: "Uses",
    route: null,
    waits: "Route, off or not checked",
    notWorking: null,
  });
});

test("a project with a route that does not work: its map node has the Needs a look mark, and its label says so; none without such a route", () => {
  const values = valueOf(ROUTES.messages);
  // billing-api's doubled rule, blog's route without the messages service, web-shop's route to a removed project.
  const v = mapView(
    connectionsModel(
      inputs({
        ...ROUTES,
        messages: read({ ...values, pairs: values.pairs.filter((r) => r.fromProject !== "p-billing") }),
      }),
    ),
    null,
  );
  assert.deepEqual(
    column(v, "projects").nodes.map((n) => [n.label, n.look, n.accessibilityLabel.endsWith(", needs a look")]),
    [
      ["billing-api", false, false],
      ["blog", true, true],
      ["research-notes", false, false],
      ["web-shop", true, true],
    ],
  );
  // Accounts and services have none; messages off: no route needs a look.
  for (const c of ["accounts", "services"] as const)
    for (const n of column(v, c).nodes) assert.equal(n.look, false, n.id);
  const off = mapView(
    connectionsModel(inputs({ ...ROUTES, messages: read({ ...values, stage2Enabled: false }) })),
    null,
  );
  for (const n of column(off, "projects").nodes)
    assert.deepEqual([n.look, n.accessibilityLabel.includes("needs a look")], [false, false], n.id);
  // On screen the mark stands on the node, read as its words by the node's label (the mark itself is hidden then).
  const node = functionIn("client/connections-screen.tsx", "MapNodeButton");
  const marks = nodesIn(node).filter(
    (n): n is ts.ConditionalExpression => ts.isConditionalExpression(n) && printed(n.condition) === "node.look",
  );
  assert.equal(marks.length, 1);
  assert.equal(jsxIn(marks[0]!.whenTrue, "LookMark").length, 1);
  assert.deepEqual(
    jsxIn(marks[0]!.whenTrue, "View").map((e) => [
      e.attributes.get("accessibilityElementsHidden"),
      e.attributes.get("importantForAccessibility"),
    ]),
    [["true", '"no-hide-descendants"']],
  );
});

test("N13: route lines on screen: each leaves its sender's left edge and reaches its receiver's, on odd rows a port apart from where the account's line arrives, on a lane of its own between the accounts' lanes and the projects, the shortest nearest them", () => {
  const check = (v: MapView, ratio: number) => {
    const { edges, nodes } = laidOut(v);
    const lines = routes(edges, nodes, ratio);
    const projectsLeft = Math.min(...[...nodes.values()].filter((n) => n.column === "projects").map((n) => n.rect.x));
    const accountLanes = lines.filter((d) => d.kind === "account").map((d) => d.lane);
    const routeLines = lines.filter((d) => d.kind === "route");
    const step = MAP.ports.step;
    for (const d of routeLines) {
      const [from, to] = [nodes.get(d.from)!.rect, nodes.get(d.to)!.rect];
      const [start, , , end] = d.points as [Point, Point, Point, Point];
      // From and into a left edge, on odd rows, a port's rows (two steps) per place from the account line's row.
      assert.deepEqual([start.x, end.x], [from.x, to.x]);
      const accountRow = (r: Rect) => 2 * step * Math.round((r.y + r.height / 2 - step) / (2 * step)) + step;
      assert.equal(start.y, accountRow(from) + d.route!.exit * 2 * step, edge(d));
      assert.equal(end.y, accountRow(to) + d.route!.entry * 2 * step, edge(d));
      assert.ok(d.route!.exit < 0 && d.route!.entry > 0, edge(d));
      // Inside its node, away from its round ends.
      for (const [y, r] of [
        [start.y, from],
        [end.y, to],
      ] as const)
        assert.ok(y >= r.y + step && y <= r.y + r.height - step, `${edge(d)}: ${y} in ${r.y} to ${r.y + r.height}`);
      assert.deepEqual(d.points, [start, { x: d.lane, y: start.y }, { x: d.lane, y: end.y }, end]);
      // Left of the projects, right of every account lane, each lane its own and a spacing from the next.
      assert.ok(d.lane <= projectsLeft - MAP.lanes.margin, `${d.lane}`);
      for (const a of accountLanes) assert.ok(d.lane - a >= MAP.lanes.spacing - 1e-9, `${d.lane} ${a}`);
      assert.equal(d.lane, projectsLeft - MAP.lanes.margin - (d.route!.lane + 0.5) * MAP.lanes.spacing);
      // Drawn on whole device pixels, each piece meeting the next.
      for (const p of d.pieces)
        for (const value of [p.left, p.top])
          assert.ok(Math.abs(value * ratio - Math.round(value * ratio)) < 1e-6, `${value} at ${ratio}x`);
      assert.ok(
        d.pieces.every((p) => p.left >= d.lane - d.stroke - 1 && p.left <= Math.max(start.x, end.x)),
        JSON.stringify(d.pieces),
      );
    }
    // The shorter a route in rows, the nearer its lane to the projects. Its length on screen is no measure: its ports
    // and where each node's middle falls on the ports' rows move its ends, so a route a row longer can be shorter there.
    const row = new Map(
      [...nodes]
        .filter(([, n]) => n.column === "projects")
        .sort(([, a], [, b]) => a.rect.y - b.rect.y)
        .map(([id], i) => [id, i]),
    );
    const rows = (d: Route) => Math.abs(row.get(d.from)! - row.get(d.to)!);
    for (const a of routeLines)
      for (const b of routeLines) if (rows(a) < rows(b)) assert.ok(a.lane > b.lane, `${edge(a)} ${edge(b)}`);
    return routeLines.length;
  };
  for (const ratio of [1, 2, 2.625]) assert.equal(check(mapView(connectionsModel(inputs(ROUTES)), null), ratio), 4);
  // Two routes three rows long, one down and one up (seed 138723842): on screen the one up is shorter by its ports
  // and by where each node's middle falls on the ports' rows, yet as long in rows, so either lane may be the nearer.
  const six = ["a", "b", "c", "d", "e", "f"].map((t) => ({ id: `p-${t}`, rootPath: `/srv/${t}`, title: t }));
  const pairs = [pair("p-b", "p-e"), pair("p-f", "p-c")];
  const messages = { ...valueOf(ROUTES.messages), pairs };
  assert.equal(
    check(
      mapView(connectionsModel(inputs({ ...ROUTES, projects: six, messages: read(messages), notes: read([]) })), null),
      2,
    ),
    2,
  );
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      assert.equal(check(mapView(m, null), 2), drawn(m).length);
    }),
    params,
  );
  // 40 routes out of one project: its ports all within its node.
  assert.equal(check(mapView(withRoutes(bigModelOf(41), 40, 40), null), 1), 40);
});

test("N8: the map's least width comes from the counts alone: the same counts with names of 4 and of 60 characters give the same width, at every Interface size", () => {
  const named = (length: number) => {
    const name = (i: number) => `${String.fromCharCode(97 + i)}`.repeat(length);
    const projects = ["p-shop", "p-notes", "p-billing", "p-blog"].map((id, i) => ({
      id,
      rootPath: `/srv/${i}`,
      title: name(i),
    }));
    const claude = claudeSettingsSchema.parse({
      accounts: [0, 1, 2].map((i) => ({ name: `a${i}`, label: name(i + 4) })),
      activeAccount: "a0",
    });
    return connectionsModel(inputs({ ...ROUTES, projects, claude: read(claude) }));
  };
  const [short, long] = [named(4), named(60)];
  assert.ok(long.projects.every((p) => p.title.length === 60) && short.projects.every((p) => p.title.length === 4));
  for (const base of [10, 14, 15, 21]) {
    const s = typeScale({ base } as PluginFontSizes);
    assert.equal(mapLeast(long, s), mapLeast(short, s), String(base));
    // The counts: three accounts, four services and four routes drawn.
    assert.equal(mapLeast(short, s), mapWidth(3, 4, s, 4), String(base));
  }
});

test("the gaps with routes: the projects' gap holds the accounts' lanes and a lane per route, each a spacing apart, with a margin between them", () => {
  assert.deepEqual(mapGaps(3, 7, 0), mapGaps(3, 7));
  assert.equal(mapGaps(3, 7, 4).projects, Math.max(MAP.gapMin.projects, 3 * MAP.lanes.margin + 7 * MAP.lanes.spacing));
  assert.equal(mapGaps(3, 7, 40).projects, 3 * MAP.lanes.margin + 43 * MAP.lanes.spacing);
  assert.equal(
    mapWidth(3, 7, typeScale(undefined), 40) - mapWidth(3, 7, typeScale(undefined)),
    mapGaps(3, 7, 40).projects - mapGaps(3, 7).projects,
  );
  // A project's node grows by a port's rows above and below for each port on its busier side.
  for (const s of [typeScale(undefined), typeScale({ base: 21 } as PluginFontSizes)]) {
    assert.equal(projectNodeHeight(0, s), s.px(MAP.node.minHeight));
    assert.equal(projectNodeHeight(3, s), s.px(MAP.node.minHeight) + 3 * 4 * MAP.ports.step);
  }
});
