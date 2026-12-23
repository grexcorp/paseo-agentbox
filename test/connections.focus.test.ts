import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { FIRST, focusView, KINDS, type FocusState, type Offered, type Thing } from "../client/connections-focus";
import { connectionsModel, type ConnectionsModel } from "../client/connections-model";
import { curves, division, type End } from "../client/connections-place";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import {
  anyHost,
  bigModel,
  box,
  answer,
  inputs,
  pair,
  params,
  read,
  ROUTES,
  stringsIn,
  valueOf,
} from "./connections.fixtures";
import { linearOnLongList } from "./linear-cost";

/*
 * What the Connections page shows, over generated hosts: the middle against the model's relations, the signs against
 * the button's number, the search, and where the page's columns and curves stand.
 */

const T = CONNECTION_TEXTS.page;
const example = () => connectionsModel(inputs(ROUTES));
const at = (chosen: Thing | null, patch: Partial<FocusState> = {}): FocusState => ({ ...FIRST, chosen, ...patch });
const things = (m: ConnectionsModel): Thing[] => [
  ...m.projects.map((p) => ({ kind: "project" as const, key: p.id })),
  ...(m.entries ?? []).map((e) => ({ kind: "service" as const, key: e.entry })),
  ...m.accounts.map((a) => ({ kind: "account" as const, key: a.name })),
];
const sorted = (keys: Iterable<string>) => [...keys].sort();

test("N1 for the page: for each project the middle has exactly the model's connections, each once", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      for (const p of model.projects) {
        const { middle } = focusView(model, null, at({ kind: "project", key: p.id }));
        assert.equal(middle!.thing.key, p.id);
        assert.equal(middle!.account?.name ?? null, p.account?.label ?? null);
        assert.equal(middle!.box, p.box);
        const [uses, to] = middle!.outgoing;
        assert.deepEqual(sorted(uses!.links.map((l) => l.key)), sorted((p.entries ?? []).map((e) => e.entry)));
        const routes = (model.routes ?? []).filter((r) => r.from.id === p.id);
        assert.deepEqual(sorted(to!.links.map((l) => l.key)), sorted(routes.map((r) => r.key)));
        const into = (model.routes ?? []).filter((r) => r.to.id === p.id && !r.within);
        assert.deepEqual(sorted(middle!.incoming[0]!.links.map((l) => l.key)), sorted(into.map((r) => r.key)));
        // What is not known never reads as none.
        for (const [group, known] of [
          [uses!, model.vault],
          [to!, model.messages],
          [middle!.incoming[0]!, model.messages],
        ] as const) {
          if (known === "reading") assert.equal(group.empty, CONNECTION_TEXTS.checking);
          if (known === "failed") assert.equal(group.empty, CONNECTION_TEXTS.cantRead);
          assert.equal(group.empty === null, group.links.length > 0);
        }
      }
    }),
    params,
  );
});

test("N1 for the page: for each service and each account the middle has exactly the projects that use it", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const usersOf = (thing: Thing) => focusView(model, null, at(thing)).middle!.outgoing[0]!.links.map((l) => l.key);
      for (const e of model.entries ?? [])
        assert.deepEqual(
          sorted(usersOf({ kind: "service", key: e.entry })),
          sorted(model.projects.filter((p) => p.entries!.some((x) => x.entry === e.entry)).map((p) => p.id)),
        );
      for (const a of model.accounts)
        assert.deepEqual(
          sorted(usersOf({ kind: "account", key: a.name })),
          sorted(model.projects.filter((p) => p.account?.name === a.name).map((p) => p.id)),
        );
    }),
    params,
  );
});

test("N4 for the page: each list has every thing of its kind once, one is in the middle, and a tick is on exactly what is connected to it", () => {
  fc.assert(
    fc.property(anyHost, fc.nat(), ({ inputs: i }, pick) => {
      const model = connectionsModel(i);
      const all = things(model);
      if (all.length === 0) return;
      const chosen = all[pick % all.length]!;
      for (const kind of KINDS) {
        const view = focusView(model, null, at(chosen, { kind }));
        const picks = view.sections.flatMap((s) => s.picks);
        assert.deepEqual(
          sorted(picks.map((p) => p.thing.key)),
          sorted(all.filter((t) => t.kind === kind).map((t) => t.key)),
        );
        assert.equal(view.empty === null, picks.length > 0);
        assert.equal(picks.filter((p) => p.chosen).length, chosen.kind === kind ? 1 : 0);
        const middle = view.middle!;
        const near = new Set(
          [...middle.incoming, ...middle.outgoing].flatMap((g) =>
            g.links.map((l) => `${l.thing?.kind} ${l.thing?.key}`),
          ),
        );
        for (const p of picks) {
          const account = chosen.kind === "project" && kind === "account" && middle.account?.name === p.title;
          if (kind !== "account") assert.equal(p.linked, near.has(`${p.thing.kind} ${p.thing.key}`));
          else assert.equal(p.linked && !account, false);
        }
      }
    }),
    params,
  );
});

test("the button's number is that of the entries it opens, and the list has a sign at exactly their projects and services", () => {
  const offered: Offered = { services: new Set(["github"]), bundles: new Set() };
  let some = 0;
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const view = focusView(model, offered, FIRST);
      const signed = (kind: FocusState["kind"]) =>
        focusView(model, offered, at(null, { kind }))
          .sections.flatMap((s) => s.picks)
          .filter((p) => p.needsLook)
          .map((p) => p.thing.key);
      assert.equal(new Set(view.troubles.map((t) => t.key)).size, view.troubles.length);
      assert.deepEqual(sorted(signed("project")), sorted(new Set(view.troubles.map((t) => t.project))));
      assert.deepEqual(
        sorted(signed("service")),
        sorted(new Set(view.troubles.flatMap((t) => (t.entry === null ? [] : [t.entry])))),
      );
      const failing = (model.routes ?? []).filter((r) => r.state.tone === "warning" && (r.from.listed || r.to.listed));
      const gone = model.projects.flatMap((p) => (p.entries ?? []).filter((e) => e.entry !== "github"));
      const boxes = model.projects.filter((p) => p.box?.dot === "bad");
      assert.equal(view.troubles.length, failing.length + gone.length + boxes.length);
      some += view.troubles.length;
      for (const t of view.troubles) assert.ok(t.reason.length > 0);
    }),
    params,
  );
  assert.ok(some > 0);
  // While Agent Vault's list is not known, no service is said to be gone.
  assert.ok(focusView(example(), null, FIRST).troubles.every((t) => t.entry === null));
});

test("what needs a look: a box that does not work, a service Agent Vault no longer has and a route that does not work, each with its reason", () => {
  const model = connectionsModel(
    inputs({ ...ROUTES, boxes: answer([box("web-shop"), box("research-notes", "dead")]) }),
  );
  const offered: Offered = { services: new Set(["stripe"]), bundles: new Set(["observability"]) };
  const { troubles } = focusView(model, offered, FIRST);
  assert.ok(troubles.some((t) => t.project === "p-notes" && t.reason === T.boxFails));
  assert.ok(troubles.some((t) => t.project === "p-shop" && t.reason === T.goneFrom("github") && t.entry === "github"));
  assert.ok(troubles.some((t) => t.key.startsWith("route ") && t.title.includes(" to ")));
  // Its row beside the middle says why, and stands first.
  const uses = focusView(model, offered, at({ kind: "project", key: "p-shop" })).middle!.outgoing[0]!.links;
  assert.deepEqual([uses[0]!.title, uses[0]!.reason, uses[0]!.needsLook], ["github", T.gone, true]);
});

test("the search finds projects, services and accounts at once, says how many, and says so where it finds none", () => {
  const model = example();
  const found = focusView(model, null, { ...FIRST, search: "  ST " });
  assert.deepEqual(
    found.sections.map((s) => [s.title, s.picks.map((p) => p.title)]),
    [
      ["Services", ["stripe"]],
      ["Accounts", ["Studio"]],
    ],
  );
  assert.equal(found.found, "2 results");
  const none = focusView(model, null, { ...FIRST, search: "zzz" });
  assert.deepEqual([none.sections, none.found, none.empty], [[], "0 results", { label: T.noMatch, hint: null }]);
  // The search moves nothing in the middle.
  assert.deepEqual(none.middle, focusView(model, null, FIRST).middle);
});

test("where what was in the middle is gone, a project stands there again; without projects the page says so", () => {
  const model = example();
  for (const kind of KINDS) {
    const { middle } = focusView(model, null, at({ kind, key: "gone since" }));
    assert.equal(middle?.thing.kind, "project");
  }
  const empty = focusView(connectionsModel(inputs({ projects: [] })), null, FIRST);
  assert.deepEqual([empty.middle, empty.empty?.label], [null, CONNECTION_TEXTS.noProjects]);
});

test("projects stand under their account, those without one last; while the accounts are not known, in one list", () => {
  const model = example();
  const titles = focusView(model, null, FIRST).sections.map((s) => s.title);
  assert.deepEqual(
    titles,
    ["Work", model.accounts[1]!.label, CONNECTION_TEXTS.noAccount].filter((t) => titles.includes(t)),
  );
  const reading = focusView(connectionsModel(inputs({ claude: { state: "reading" } })), null, FIRST);
  assert.deepEqual(
    reading.sections.map((s) => s.title),
    [T.kinds.project],
  );
});

test("a route to a project Paseo no longer lists is a row that leads nowhere; one within the project is said as that", () => {
  const messages = { ...valueOf(inputs(ROUTES).messages) };
  const model = connectionsModel(
    inputs({ messages: read({ ...messages, pairs: [pair("p-shop", "p-gone"), pair("p-shop", "p-shop")] }) }),
  );
  const links = focusView(model, null, at({ kind: "project", key: "p-shop" })).middle!.outgoing[1]!.links;
  assert.deepEqual(sorted(links.map((l) => l.title)), sorted(["p-gone", CONNECTION_TEXTS.within]));
  assert.ok(links.every((l) => l.thing === null));
});

test("N2 for the page: no address, token-like value or path of the settings or the box list reaches it, whatever is in the middle", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i, s }) => {
      const model = connectionsModel(i);
      for (const thing of things(model)) {
        const all = stringsIn(focusView(model, null, at(thing)));
        for (const secret of Object.values(s).filter((v) => typeof v === "string"))
          assert.equal(
            all.find((text) => text.includes(secret)),
            undefined,
          );
      }
    }),
    params,
  );
});

test("N10 for the page: its view is made in linear time: 20 and 1000 projects with 50 services each, none shared", () => {
  linearOnLongList("the page's view", "projects", { at: [20, 1000], ceilingMs: 2000 }, bigModel, (model) =>
    focusView(model, null, FIRST),
  );
});

// ---- Where things stand --------------------------------------------------------------------------

test("the page is divided by its width: 600, 820 and 1340 px each begin another division, with curves from 820 px on", () => {
  assert.deepEqual(
    [320, 599, 600, 819, 820, 1339, 1340, 1600].map((w) => [division(w).kind, division(w).curves]),
    [
      ["phone", false],
      ["phone", false],
      ["one", false],
      ["one", false],
      ["two", true],
      ["two", true],
      ["three", true],
      ["three", true],
    ],
  );
  assert.equal(division(819).list, 232);
  const { list, incoming, gap, middle } = division(1600);
  assert.deepEqual([list, incoming, gap, middle], [352, 272, 120, 316]);
  // At every width what it reaches has at least 200 px left.
  for (let w = 820; w <= 2600; w++) {
    const d = division(w);
    const left = w - d.list! - 48 - (d.kind === "three" ? d.incoming + d.gap : 0) - d.middle! - d.gap;
    assert.ok(left >= 200, `${w}: ${left}`);
  }
});

const anyColumns = fc.record({
  card: fc.record({
    x: fc.constant(400),
    y: fc.integer({ min: 0, max: 60 }),
    width: fc.constant(316),
    height: fc.integer({ min: 60, max: 400 }),
  }),
  left: fc.array(fc.record({ height: fc.integer({ min: 24, max: 90 }), gap: fc.integer({ min: 0, max: 60 }) }), {
    maxLength: 40,
  }),
  right: fc.array(fc.record({ height: fc.integer({ min: 24, max: 90 }), gap: fc.integer({ min: 0, max: 60 }) }), {
    maxLength: 60,
  }),
});

test("no two curves cross, and each ends at the card and at its row", () => {
  fc.assert(
    fc.property(anyColumns, ({ card, left, right }) => {
      const column = (rows: typeof left, side: End["side"]): End[] => {
        let y = 0;
        return rows.map(({ height, gap }, i) => {
          const top = y + gap;
          y = top + height;
          const x = side === "left" ? 0 : 840;
          return { side, at: { x, y: top, width: 280, height }, color: `#${i}`, arrow: i % 2 === 0 };
        });
      };
      const ends = [...column(left, "left"), ...column(right, "right")];
      const drawn = curves(card, ends);
      assert.equal(drawn.length, ends.length);
      const heightAt = ({ from, to }: (typeof drawn)[number], t: number) => {
        const near = (1 - t) ** 3 + 3 * (1 - t) ** 2 * t;
        return from.y * near + to.y * (1 - near);
      };
      drawn.forEach((c, i) => {
        const { side, at, arrow } = ends[i]!;
        assert.equal(c.from.x, side === "left" ? card.x : card.x + card.width);
        assert.ok(c.from.y > card.y && c.from.y < card.y + card.height);
        assert.deepEqual(c.to, { x: side === "left" ? at.x + at.width : at.x, y: at.y + at.height / 2 });
        assert.equal(c.arrow, !arrow ? null : side === "left" ? "from" : "to");
        const next = drawn[i + 1];
        if (next === undefined || ends[i + 1]!.side !== side) return;
        // Both run over the same width with the same bend, so where one is above the other at each point, they never meet.
        assert.equal(next.bend, c.bend);
        for (let t = 0; t <= 1; t += 0.05) assert.ok(heightAt(c, t) < heightAt(next, t));
      });
    }),
    params,
  );
});
