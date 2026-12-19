// What the Connections tab knows about the host, before any list or map is made of it
// (client/connections-model.ts): invariants N1-N3 and examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { boxesView, NO_TAB_STATE, type TabProject } from "../client/boxes-view";
import { BOX_TEXTS } from "../client/boxes-texts";
import { connectionsModel, loaded, type ConnectionsModel } from "../client/connections-model";
import type { BoxJob } from "../shared/box-actions";
import { claudeSettingsSchema, MAX_ACCOUNTS } from "../shared/claude-settings";
import { MAX_ENTRIES } from "../shared/settings";
import { notesOf, routeState } from "../client/sb-routes";
import { settingsSchema as messagesSchema } from "../shared/switchboard/settings";
import { pairNoteText } from "../server/switchboard/texts";
import { linearOnLongList } from "./linear-cost";
import {
  answer,
  anyHost,
  bigInputs,
  BOXES,
  CHECKED,
  inputs,
  iso,
  LISTENING,
  pair,
  params,
  read,
  ROUTES,
  stringsIn,
} from "./connections.fixtures";

const project = (m: ConnectionsModel, title: string) => {
  const found = m.projects.find((p) => p.title === title);
  assert.ok(found, `no project ${title}`);
  return found;
};

test("the model: each project sorted by title, with its box, its account and how it gets it, and its entries", () => {
  const m = connectionsModel(inputs());
  assert.deepEqual(
    m.projects.map((p) => [
      p.id,
      p.title,
      p.box,
      p.account?.name ?? null,
      p.how,
      p.entries?.map((e) => e.label) ?? null,
    ]),
    [
      ["p-billing", "billing-api", { word: "Stopped", dot: "off" }, null, BOX_TEXTS.noAccount, ["stripe"]],
      ["p-blog", "blog", { word: "No box yet", dot: null }, "work", BOX_TEXTS.activeAccount, ["github"]],
      ["p-notes", "research-notes", { word: "Not working", dot: "bad" }, "personal", BOX_TEXTS.ownAccount, []],
      [
        "p-shop",
        "web-shop",
        { word: "Running", dot: "on" },
        "work",
        BOX_TEXTS.activeAccount,
        ["bundle observability", "github", "stripe"],
      ],
    ],
  );
  // The accounts in the settings' order, each with its display name, mark and whether it is the active one.
  assert.deepEqual(m.accounts, [
    { name: "work", label: "Work", initial: "W", slot: 0, active: true },
    { name: "personal", label: "personal", initial: "P", slot: 1, active: false },
    { name: "studio", label: "Studio", initial: "S", slot: 2, active: false },
  ]);
  assert.equal(project(m, "web-shop").account, m.accounts[0]);
  // The distinct entries any project uses, sorted by label; a bundle counts once.
  assert.deepEqual(m.entries, [
    { entry: "bundle:observability", label: "bundle observability" },
    { entry: "github", label: "github" },
    { entry: "stripe", label: "stripe" },
  ]);
  assert.deepEqual(m.counts, { projects: 4, accounts: 3, services: 3, routes: 0 });
});

test("the model's box while the list loads, without a box overview, when the call failed, and as the Boxes tab words a job or a folder", () => {
  for (const p of connectionsModel(inputs({ boxes: "loading" })).projects)
    assert.deepEqual(p.box, { word: "Checking…", dot: null });
  // No box overview on the host is a fact; a list that could not be read is not, and is told apart.
  const none = connectionsModel(inputs({ boxes: answer([], { available: false }) }));
  const failed = connectionsModel(inputs({ boxes: "failed" }));
  assert.deepEqual([none.boxes, failed.boxes], ["none", "failed"]);
  for (const p of [...none.projects, ...failed.projects]) assert.equal(p.box, null);
  assert.equal(connectionsModel(inputs()).boxes, "ready");
  assert.equal(connectionsModel(inputs({ boxes: "loading" })).boxes, "loading");
  const projects: TabProject[] = [
    ...inputs().projects,
    { id: "p-odd", rootPath: "/srv/My_Project", title: "odd" },
    { id: "p-a", rootPath: "/srv/a/api", title: "api a" },
    { id: "p-b", rootPath: "/srv/b/api", title: "api b" },
  ];
  const jobs: BoxJob[] = [
    {
      action: "stop",
      name: "web-shop",
      data: false,
      state: "running",
      reason: null,
      startedAt: iso(CHECKED),
      endedAt: null,
    },
  ];
  const m = connectionsModel(inputs({ projects, boxes: answer(BOXES.boxes, { jobs }) }));
  assert.deepEqual(project(m, "web-shop").box, { word: "Stopping…", dot: "busy" });
  assert.deepEqual(project(m, "odd").box, { word: BOX_TEXTS.noName, dot: null });
  assert.deepEqual(project(m, "api a").box, { word: BOX_TEXTS.ambiguous, dot: null });
});

test("the model without Claude accounts listed: none, and each project says so", () => {
  const m = connectionsModel(inputs({ claude: claudeSettingsSchema.parse({}) }));
  assert.equal(m.claude, "ready");
  assert.deepEqual([m.accounts, m.counts.accounts], [[], 0]);
  for (const p of m.projects) assert.deepEqual([p.account, p.how], [null, "No Claude accounts are listed yet."]);
});

test("the model while a settings document loads or cannot be read: unknown, never none", () => {
  for (const known of ["loading", "unreadable"] as const) {
    const claude = connectionsModel(inputs({ claude: known }));
    assert.equal(claude.claude, known);
    assert.deepEqual([claude.accounts, claude.counts.accounts], [[], null]);
    const how = known === "loading" ? "Checking…" : "Can't be read right now";
    for (const p of claude.projects) assert.deepEqual([p.account, p.how], [null, how]);
    const vault = connectionsModel(inputs({ vault: known }));
    assert.equal(vault.vault, known);
    assert.deepEqual([vault.entries, vault.counts.services], [null, null]);
    for (const p of vault.projects) assert.equal(p.entries, null);
  }
  assert.deepEqual([connectionsModel(inputs()).claude, connectionsModel(inputs()).vault], ["ready", "ready"]);
});

test("a settings document as Paseo hands it: loading while it loads; an error, values that do not match or no values cannot be read", () => {
  const values = { a: 1 };
  assert.equal(loaded({ status: "ready", values }), values);
  assert.equal(loaded({ status: "loading" }), "loading");
  for (const status of ["error", "invalid", "ready"]) assert.equal(loaded({ status }), "unreadable", status);
});

test("N1: the model has every project of the host once, sorted by title, and counts what it lists", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      assert.deepEqual(m.projects.map((p) => p.id).sort(), given.projects.map((p) => p.id).sort());
      const titles = m.projects.map((p) => p.title);
      assert.deepEqual(
        titles,
        [...titles].sort((a, b) => a.localeCompare(b)),
      );
      assert.deepEqual(m.counts, {
        projects: m.projects.length,
        accounts: m.claude === "ready" ? m.accounts.length : null,
        services: m.entries?.length ?? null,
        routes: m.routes?.length ?? null,
      });
      // The entries are exactly those the projects use, each once; each project's account is one of the list.
      if (m.entries !== null) {
        const used = new Set(m.projects.flatMap((p) => p.entries!.map((e) => e.entry)));
        assert.deepEqual(m.entries.map((e) => e.entry).sort(), [...used].sort());
      }
      for (const p of m.projects) {
        if (p.account !== null) assert.ok(m.accounts.includes(p.account));
        const expected =
          typeof given.vault === "string" ? null : (given.vault.assignments[p.id] ?? given.vault.defaultServices);
        assert.deepEqual(
          p.entries?.map((e) => e.entry).sort() ?? null,
          expected === null ? null : [...new Set(expected)].sort(),
        );
      }
      assert.deepEqual(
        m.accounts.map((a) => [a.name, a.slot]),
        (typeof given.claude === "string" ? [] : given.claude.accounts).map((a, i) => [a.name, i]),
      );
    }),
    params,
  );
});

/**
 * The two loads of the model, each growing tenfold past the schema's caps, which the model does not enforce (it reads
 * the settings as given): 5000 to 50000 projects (`MAX_PROJECTS`) with a service each, so a walk over the projects per
 * project grows with the square of the size; and 20 projects with 50 to 2000 services each (`MAX_ENTRIES`), so a walk
 * over a project's services or every service per service does. A project's work is a few microseconds, a step of a
 * walk a nanosecond: only past thousands of projects does a walk per project outgrow it, and a service's work is large
 * enough that at tenfold a walk over every service per service stays within twice the bound, so the services grow
 * fortyfold. The accounts stay at their cap (`MAX_ACCOUNTS`), the schema's bound for the class
 * (`docs/classes/more-than-linear-work.md`), which the work's walks over the accounts rely on: the cards of the
 * accounts count each account's projects by a walk over every project's account.
 *
 * Input shapes (docs/classes/more-than-linear-work.md): the projects and the services per project each grow in their
 * own case. Shared keys: every second service of each list is shared by all projects (the model's list of services
 * keeps one of each), and each account is the account of many projects. Duplicates: each list names its services
 * twice (`assignedServices` keeps one). The hit's place does not apply: the model looks up a project's account and box
 * in maps and walks every list once, with no lookup that stops. Chains do not apply: no entry refers to another.
 */
const MODEL_SIZES = [5000, 50_000];
const SERVICES_SIZES = [MAX_ENTRIES, 40 * MAX_ENTRIES];

test("N1: the model is made in linear time: 5000 and 50000 projects, and 20 projects with 50 and 2000 services each, grown past their caps, every second one shared by all, each list given twice, each project with an account of its own out of 20, each with a token date", () => {
  linearOnLongList(
    "connectionsModel",
    `projects with a service each and ${MAX_ACCOUNTS} accounts`,
    MODEL_SIZES,
    (n) => bigInputs(n, MAX_ACCOUNTS, 1),
    connectionsModel,
  );
  linearOnLongList(
    "connectionsModel",
    "services each of 20 projects",
    SERVICES_SIZES,
    (n) => bigInputs(20, MAX_ACCOUNTS, n),
    connectionsModel,
  );
});

test("N2: names only: no string of the model holds an address, a token-like value or a path of the settings or the box list", () => {
  fc.assert(
    fc.property(anyHost, ({ s, inputs: given }) => {
      const all = stringsIn(connectionsModel(given));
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
          `the model shows ${secret}`,
        );
      }
    }),
    params,
  );
});

test("N3: a project's box word and dot are those of its row in the Boxes tab", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      const rows = boxesView(given.projects, given.boxes, given.now, NO_TAB_STATE).projects;
      const overview = typeof given.boxes !== "string" && given.boxes.available;
      for (const p of m.projects) {
        const there = rows.find((r) => r.projectId === p.id)!;
        if (given.boxes === "loading") assert.deepEqual(p.box, { word: BOX_TEXTS.checking, dot: null });
        else if (!overview) assert.equal(p.box, null);
        else assert.deepEqual(p.box, there.state ?? { word: there.hint, dot: null });
      }
    }),
    params,
  );
});

// ---- Routes ------------------------------------------------------------------------------------

/** Each route as `from > to`, its two titles, whether each is listed, and its pill and reason. */
const routesOf = (m: ConnectionsModel) =>
  m.routes!.map((r) => [r.key, r.from.title, r.from.listed, r.to.title, r.to.listed, r.state.word, r.state.reason]);

test("routes: each route of the messages document once, by its projects' titles, with its state; a removed project by its ID, a doubled rule once", () => {
  const m = connectionsModel(inputs(ROUTES));
  assert.equal(m.messages, "ready");
  assert.deepEqual(routesOf(m), [
    [
      "p-billing>p-notes",
      "billing-api",
      true,
      "research-notes",
      true,
      "Not working",
      "This route has more than one rule, so none applies; remove one.",
    ],
    [
      "p-blog>p-shop",
      "blog",
      true,
      "web-shop",
      true,
      "Not working",
      "blog doesn't have the messages service, so its agents can't send or answer messages.",
    ],
    ["p-notes>p-shop", "research-notes", true, "web-shop", true, "Working", null],
    ["p-shop>p-gone", "web-shop", true, "p-gone", false, "Not working", "Paseo no longer lists the receiving project."],
    ["p-shop>p-notes", "web-shop", true, "research-notes", true, "Working", null],
    ["p-shop>p-shop", "web-shop", true, "web-shop", true, "Working", null],
  ]);
  assert.deepEqual(
    m.routes!.map((r) => r.within),
    [false, false, false, false, false, true],
  );
  assert.equal(m.counts.routes, 6);
  // Each project's routes: out and in by the partner's title, and the one within it.
  const shop = project(m, "web-shop").routes!;
  assert.deepEqual(
    [shop.out.map((r) => r.key), shop.in.map((r) => r.key), shop.within?.key],
    [["p-shop>p-gone", "p-shop>p-notes"], ["p-blog>p-shop", "p-notes>p-shop"], "p-shop>p-shop"],
  );
  const notes = project(m, "research-notes").routes!;
  assert.deepEqual(
    [notes.out.map((r) => r.key), notes.in.map((r) => r.key), notes.within],
    [["p-notes>p-shop"], ["p-billing>p-notes", "p-shop>p-notes"], null],
  );
  // Without any: empty, never unknown.
  assert.deepEqual(
    connectionsModel(inputs()).projects.map((p) => p.routes),
    [0, 1, 2, 3].map(() => ({ out: [], in: [], within: null })),
  );
  assert.deepEqual(connectionsModel(inputs()).routes, []);
});

test("a route's state is the Messages tab's (routeState) for its first rule, with the project that lacks the messages service", () => {
  const given = inputs(ROUTES);
  const m = connectionsModel(given);
  const values = given.messages as Exclude<typeof given.messages, string>;
  for (const route of m.routes!) {
    const rule = values.pairs.find((r) => r.fromProject === route.from.id && r.toProject === route.to.id)!;
    const services = read({
      vault: given.vault as Exclude<typeof given.vault, string>,
      nameOf: (id: string) => given.projects.find((p) => p.id === id)?.title ?? id,
    });
    assert.deepEqual(
      route.state,
      routeState(values, rule, { away: null, listener: given.listener, notes: notesOf(given.notes, rule), services }),
      route.key,
    );
  }
  // Off, the job not here (the phase's pill: Off where it was turned off), the listener not read yet or not readable:
  // every route says so.
  const off = connectionsModel(inputs({ ...ROUTES, messages: { ...values, stage2Enabled: false } }));
  assert.deepEqual(new Set(off.routes!.map((r) => r.state.word)), new Set(["Off"]));
  const turnedOff = connectionsModel(inputs({ ...ROUTES, messages: { ...values, activeIn: "not-here" } }));
  assert.deepEqual(new Set(turnedOff.routes!.map((r) => r.state.word)), new Set(["Off"]));
  const reading = connectionsModel(inputs({ ...ROUTES, listener: { state: "reading" } }));
  assert.equal(reading.routes!.find((r) => r.key === "p-shop>p-notes")!.state.word, "Checking");
  const failed = connectionsModel(inputs({ ...ROUTES, notes: { state: "failed" } }));
  assert.equal(failed.routes!.find((r) => r.key === "p-shop>p-notes")!.state.word, "Unknown");
  const deaf = connectionsModel(
    inputs({ ...ROUTES, listener: read({ state: "not-listening", reason: "bind-failed", code: "EACCES", text: "" }) }),
  );
  assert.equal(deaf.routes!.find((r) => r.key === "p-shop>p-notes")!.state.reason, "Messages aren't received now.");
  // Off while the document has messages on: an answer from before the part applied it (MT2).
  const stale = connectionsModel(inputs({ ...ROUTES, listener: read({ state: "off", text: "Off" }) }));
  assert.equal(stale.routes!.find((r) => r.key === "p-shop>p-notes")!.state.word, "Checking");
  // Without a messages service named no project is said to lack it, whether the Agent Vault settings are known or not.
  for (const vault of [ROUTES.vault!, "loading" as const, "unreadable" as const]) {
    const unnamed = connectionsModel(inputs({ ...ROUTES, vault, messages: { ...values, messagesService: null } }));
    assert.equal(unnamed.routes!.find((r) => r.key === "p-blog>p-shop")!.state.word, "Working", JSON.stringify(vault));
  }
  // With one named, while the Agent Vault settings load or cannot be read, a route is Checking or Unknown, never Working.
  for (const [vault, word] of [
    ["loading", "Checking"],
    ["unreadable", "Unknown"],
  ] as const) {
    const unknown = connectionsModel(inputs({ ...ROUTES, vault }));
    for (const key of ["p-shop>p-notes", "p-blog>p-shop"])
      assert.equal(unknown.routes!.find((r) => r.key === key)!.state.word, word, `${vault} ${key}`);
  }
  // A project with a bundle may have the service through it: it is not said to lack it.
  const bundled = connectionsModel(
    inputs({
      ...ROUTES,
      vault: { ...(ROUTES.vault as Exclude<typeof given.vault, string>), defaultServices: ["bundle:team"] },
    }),
  );
  assert.equal(bundled.routes!.find((r) => r.key === "p-blog>p-shop")!.state.word, "Working");
  // A note on the route's rule says why, in the words the server sent with it.
  const noted = connectionsModel(
    inputs({
      ...ROUTES,
      notes: read([
        {
          rule: { ...pair("p-shop", "p-notes") },
          notes: [{ kind: "to-no-root" as const, text: pairNoteText["to-no-root"] }],
        },
      ]),
    }),
  );
  assert.equal(
    noted.routes!.find((r) => r.key === "p-shop>p-notes")!.state.reason,
    "The receiving project has no root path, so no agent can be started there.",
  );
  assert.equal(LISTENING.state, "listening");
});

test("routes while the messages document loads or cannot be read: unknown, never none", () => {
  for (const known of ["loading", "unreadable"] as const) {
    const m = connectionsModel(inputs({ ...ROUTES, messages: known }));
    assert.deepEqual([m.messages, m.routes, m.counts.routes], [known, null, null]);
    for (const p of m.projects) assert.equal(p.routes, null);
  }
  // A rule with no project at one end is no route: there is nothing to show it by.
  const blank = connectionsModel(
    inputs({ messages: messagesSchema.parse({ pairs: [pair("", "p-shop"), pair("p-shop", "")] }) }),
  );
  assert.deepEqual(blank.routes, []);
});

test("N1 for routes: every route once, exactly the distinct pairs of projects the rules name, each in its projects' lists", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      const m = connectionsModel(given);
      if (typeof given.messages === "string") return assert.equal(m.routes, null);
      const pairs = new Set(
        given.messages.pairs
          .filter((r) => r.fromProject !== "" && r.toProject !== "")
          .map((r) => `${r.fromProject}>${r.toProject}`),
      );
      assert.deepEqual(m.routes!.map((r) => r.key).sort(), [...pairs].sort());
      const ids = new Set(given.projects.map((p) => p.id));
      for (const r of m.routes!) {
        assert.deepEqual(
          [r.from.listed, r.to.listed, r.within],
          [ids.has(r.from.id), ids.has(r.to.id), r.from.id === r.to.id],
        );
        for (const end of [r.from, r.to]) {
          const p = m.projects.find((q) => q.id === end.id);
          assert.equal(end.title, p?.title ?? end.id);
        }
      }
      for (const p of m.projects) {
        const own = p.routes!;
        assert.deepEqual(
          own.out.map((r) => r.key).sort(),
          m
            .routes!.filter((r) => r.from.id === p.id && !r.within)
            .map((r) => r.key)
            .sort(),
        );
        assert.deepEqual(
          own.in.map((r) => r.key).sort(),
          m
            .routes!.filter((r) => r.to.id === p.id && !r.within)
            .map((r) => r.key)
            .sort(),
        );
        assert.equal(own.within?.key ?? null, m.routes!.find((r) => r.within && r.from.id === p.id)?.key ?? null);
      }
    }),
    params,
  );
});
