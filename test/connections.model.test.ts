// What the Connections tab knows about the host, before any list or map is made of it
// (client/connections-model.ts): invariants N1-N3 and examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { boxesView, NO_TAB_STATE, type TabProject } from "../client/boxes-view";
import { BOX_TEXTS } from "../client/boxes-texts";
import { connectionsModel, loaded, type ConnectionsModel } from "../client/connections-model";
import type { BoxJob } from "../shared/box-actions";
import { claudeSettingsSchema } from "../shared/claude-settings";
import { answer, anyHost, BOXES, CHECKED, inputs, iso, params, stringsIn } from "./connections.fixtures";

const project = (m: ConnectionsModel, title: string) => {
  const found = m.projects.find((p) => p.title === title);
  assert.ok(found, `no project ${title}`);
  return found;
};

test("the model: each project sorted by title, with its box, its account and how it gets it, and its entries", () => {
  const m = connectionsModel(inputs());
  assert.deepEqual(
    m.projects.map((p) => [p.id, p.title, p.box, p.account?.name ?? null, p.how, p.entries?.map((e) => e.label) ?? null]),
    [
      ["p-billing", "billing-api", { word: "Stopped", dot: "off" }, null, BOX_TEXTS.noAccount, ["stripe"]],
      ["p-blog", "blog", { word: "No box yet", dot: null }, "work", BOX_TEXTS.activeAccount, ["github"]],
      ["p-notes", "research-notes", { word: "Not working", dot: "bad" }, "personal", BOX_TEXTS.ownAccount, []],
      ["p-shop", "web-shop", { word: "Running", dot: "on" }, "work", BOX_TEXTS.activeAccount, ["bundle observability", "github", "stripe"]],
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
  assert.deepEqual(m.counts, { projects: 4, accounts: 3, services: 3 });
});

test("the model's box while the list loads, without a box overview, when the call failed, and as the Boxes tab words a job or a folder", () => {
  for (const p of connectionsModel(inputs({ boxes: "loading" })).projects) assert.deepEqual(p.box, { word: "Checking…", dot: null });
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
  const jobs: BoxJob[] = [{ action: "stop", name: "web-shop", data: false, state: "running", reason: null, startedAt: iso(CHECKED), endedAt: null }];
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
      assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)));
      assert.deepEqual(m.counts, { projects: m.projects.length, accounts: m.claude === "ready" ? m.accounts.length : null, services: m.entries?.length ?? null });
      // The entries are exactly those the projects use, each once; each project's account is one of the list.
      if (m.entries !== null) {
        const used = new Set(m.projects.flatMap((p) => p.entries!.map((e) => e.entry)));
        assert.deepEqual(m.entries.map((e) => e.entry).sort(), [...used].sort());
      }
      for (const p of m.projects) {
        if (p.account !== null) assert.ok(m.accounts.includes(p.account));
        const expected = typeof given.vault === "string" ? null : (given.vault.assignments[p.id] ?? given.vault.defaultServices);
        assert.deepEqual(p.entries?.map((e) => e.entry).sort() ?? null, expected === null ? null : [...new Set(expected)].sort());
      }
      assert.deepEqual(m.accounts.map((a) => [a.name, a.slot]), (typeof given.claude === "string" ? [] : given.claude.accounts).map((a, i) => [a.name, i]));
    }),
    params,
  );
});

test("N2: names only: no string of the model holds an address, a token-like value or a path of the settings or the box list", () => {
  fc.assert(
    fc.property(anyHost, ({ s, inputs: given }) => {
      const all = stringsIn(connectionsModel(given));
      for (const secret of [...Object.values(s), s.path.slice(0, s.path.lastIndexOf("/")), "{account}", "https://", "http://"]) {
        assert.equal(all.find((text) => text.includes(secret)), undefined, `the model shows ${secret}`);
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
