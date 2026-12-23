import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { chose, FIRST, focusView, KINDS, type FocusState, type Offered, type Thing } from "../client/connections-focus";
import { connectionsModel, type ConnectionsModel } from "../client/connections-model";
import { curves, division, kept, up, type Curve, type End } from "../client/connections-place";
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
        assert.ok(middle !== null && "box" in middle);
        assert.equal(middle.thing.key, p.id);
        assert.equal(middle.account?.name ?? null, p.account?.label ?? null);
        assert.equal(middle.box, p.box);
        // Its account's name, or why none stands there: "No account" only where that is known.
        assert.equal(middle.accountTitle, p.account?.label ?? middle.accountTitle);
        assert.equal(middle.accountTitle === CONNECTION_TEXTS.noAccount, p.account === null && model.claude === "read");
        const [uses, to] = middle.outgoing;
        assert.deepEqual(sorted(uses!.links.map((l) => l.key)), sorted((p.entries ?? []).map((e) => e.entry)));
        const routes = (model.routes ?? []).filter((r) => r.from.id === p.id);
        assert.deepEqual(sorted(to!.links.map((l) => l.key)), sorted(routes.map((r) => r.key)));
        const into = (model.routes ?? []).filter((r) => r.to.id === p.id && !r.within);
        assert.deepEqual(sorted(middle.incoming[0]!.links.map((l) => l.key)), sorted(into.map((r) => r.key)));
        // What is not known never reads as none.
        for (const [group, known] of [
          [uses!, model.vault],
          [to!, model.messages],
          [middle.incoming[0]!, model.messages],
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

test("the head's number is that of the entries it opens, and the list has a sign at exactly their projects and services", () => {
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
      const n = view.troubles.length;
      assert.equal(view.head, n > 0 ? T.needLook(n) : T.projectCount(model.projects.length));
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

test("a press beside the list turns it to the kind of what was pressed; one in the list leaves it as it is", () => {
  const service: Thing = { kind: "service", key: "github" };
  assert.deepEqual(chose(FIRST, service, true), { ...FIRST, kind: "service", chosen: service });
  assert.deepEqual(chose(FIRST, service, false), { ...FIRST, chosen: service });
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
  const { list, incoming, gap, middle } = division(1600);
  assert.deepEqual([list, incoming, gap, middle], [352, 272, 120, 316]);
  for (let w = 600; w <= 2600; w++) {
    const d = division(w);
    // The choice above the list is 241 wide, with 24 and 12 beside it.
    assert.ok(d.list! >= 277, `${w}: ${d.list}`);
    if (!d.curves) continue;
    // What it reaches has at least 200 px left, and an arrow room to bend.
    const left = w - d.list! - 2 * d.beside - (d.incoming === null ? 0 : d.incoming + d.gap) - d.middle! - d.gap;
    assert.ok(left >= 200, `${w}: ${left}`);
    assert.ok(d.gap >= 56, `${w}: ${d.gap}`);
  }
});

test("a larger Interface size divides the page as a narrower one, each of its columns that much wider", () => {
  fc.assert(
    fc.property(fc.integer({ min: 300, max: 3000 }), fc.integer({ min: 80, max: 200 }), (width, percent) => {
      const factor = percent / 100;
      const [large, as] = [division(width, factor), division(width / factor)];
      assert.deepEqual([large.kind, large.curves], [as.kind, as.curves]);
      for (const key of ["list", "incoming", "gap", "middle", "right"] as const) {
        const [a, b] = [large[key], as[key]];
        assert.ok(a === null ? b === null : Math.abs(a - b! * factor) <= 0.5, `${key}: ${a} for ${b}`);
      }
    }),
    params,
  );
});

const anyRows = (maxLength: number) =>
  fc.array(fc.record({ height: fc.integer({ min: 24, max: 90 }), gap: fc.integer({ min: 0, max: 60 }) }), {
    maxLength,
  });
const anyColumns = fc.record({
  card: fc.record({
    x: fc.constant(400),
    y: fc.integer({ min: 0, max: 60 }),
    width: fc.constant(316),
    height: fc.integer({ min: 52, max: 400 }),
  }),
  left: anyRows(40),
  right: anyRows(60),
});

/** The points a curve passes, from where it starts to where it ends: its bend, then its level end. */
const pointsOf = ({ line }: Curve): Array<{ x: number; y: number }> => {
  const [x0, y0, x1, y1, x2, y2, x3, y3, x4, y4] = line as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const bend = Array.from({ length: 41 }, (_, i) => {
    const t = i / 40;
    const at = (a: number, b: number, c: number, d: number) =>
      (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;
    return { x: at(x0, x1, x2, x3), y: at(y0, y1, y2, y3) };
  });
  return [...bend, { x: x4, y: y4 }];
};

test("no two curves cross, and each runs from its row to the card or from the card to its row", () => {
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
      drawn.forEach((c, i) => {
        const { side, at, arrow, color } = ends[i]!;
        assert.equal(c.color, color);
        const points = pointsOf(c);
        const [first, last] = [points[0]!, points.at(-1)!];
        const [port, row] = side === "left" ? [last, first] : [first, last];
        assert.equal(row.y, at.y + at.height / 2);
        assert.ok(port.y > card.y && port.y < card.y + card.height);
        // A use ends in a dot at the edge, a message in an arrow whose tip stands just before it.
        const [from, to] = side === "left" ? [at.x + at.width, card.x] : [card.x + card.width, at.x];
        assert.equal(first.x, from);
        assert.deepEqual([c.arrow === null, c.dot === null], [!arrow, arrow]);
        if (c.dot !== null) assert.deepEqual([last, c.dot], [{ x: to, y: last.y }, [to, last.y]]);
        if (c.arrow !== null) {
          const [tipX, tipY] = c.arrow;
          assert.ok(tipX! <= to && tipX! >= to - 2);
          assert.equal(tipY, last.y);
          assert.equal(last.x, c.arrow[2]);
        }
        for (const { x } of points) assert.ok(x >= from && x <= to);
      });
      // Curves of one side bend over the same stretch: at each step along it one stays above the other, and past it both
      // run level, so they never meet. Those of two sides have the card between them.
      for (const side of ["left", "right"] as const) {
        const ofSide = drawn.filter((_, i) => ends[i]!.side === side).map(pointsOf);
        ofSide.slice(1).forEach((points, i) => {
          points.slice(0, -1).forEach(({ x, y }, step) => {
            const above = ofSide[i]![step]!;
            assert.ok(Math.abs(above.x - x) < 1e-6);
            assert.ok(above.y < y, `${side} ${i}: ${above.y} and ${y} at ${x}`);
          });
        });
      }
    }),
    params,
  );
});

test("where who reaches the thing stands below it, one arrow leads up into the card, clear of the curves beside it", () => {
  const card = { x: 24, y: 40, width: 284, height: 190 };
  const c = up(card, { x: 24, y: 290, width: 284, height: 52 }, "#123");
  const points = pointsOf(c);
  for (const { x } of points) assert.ok(Math.abs(x - points[0]!.x) < 1e-6);
  assert.equal(points[0]!.y, 290);
  assert.ok(points[0]!.x > card.x && points[0]!.x < card.x + card.width);
  const [tipX, tipY] = c.arrow!;
  assert.equal(tipX, points[0]!.x);
  assert.ok(tipY! >= card.y + card.height && tipY! <= card.y + card.height + 2);
  assert.equal(points.at(-1)!.y, c.arrow![3]);
});

test("a list scrolls to its chosen line only where it is not all in sight, and then it is", () => {
  fc.assert(
    fc.property(
      fc.record({ y: fc.integer({ min: 0, max: 5000 }), height: fc.integer({ min: 30, max: 60 }) }),
      fc.record({ y: fc.integer({ min: 0, max: 5000 }), height: fc.integer({ min: 200, max: 1200 }) }),
      (line, seen) => {
        const inSight = (y: number) => line.y >= y && line.y + line.height <= y + seen.height;
        const to = kept(line, seen);
        assert.equal(to === null, inSight(seen.y));
        if (to !== null) assert.ok(to >= 0 && inSight(to));
      },
    ),
    params,
  );
});
