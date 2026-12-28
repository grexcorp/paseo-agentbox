import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  asLeft,
  chose,
  FIRST,
  focusView,
  KINDS,
  leave,
  type FocusState,
  type FocusView,
  type Thing,
} from "../client/connections-focus";
import { noticesOf } from "../client/connections-list";
import { connectionsModel, type ConnectionsModel } from "../client/connections-model";
import { curves, division, kept, up, type Curve, type End } from "../client/connections-place";
import { CONNECTION_TEXTS, thought } from "../client/connections-texts";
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
  service,
  stringsIn,
  UNLISTED,
  valueOf,
  withRoutes,
} from "./connections.fixtures";
import { linearOnLongList } from "./linear-cost";
import { MAX_ENTRIES } from "../shared/settings";
import { MAX_LIST } from "../shared/switchboard/settings";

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
/** An Agent Vault that has the service github and nothing else. */
const GITHUB = read([service("github")]);

test("N1 for the page: for each project the middle has exactly the model's connections, each once", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      for (const p of model.projects) {
        const { middle } = focusView(model, UNLISTED, at({ kind: "project", key: p.id }));
        assert.ok(middle !== null && "box" in middle);
        assert.equal(middle.thing.key, p.id);
        assert.equal(middle.account?.name ?? null, p.account?.label ?? null);
        assert.equal(middle.box, p.box);
        // Its account's name, or why none stands there: "No account" only where that is known.
        assert.equal(middle.accountTitle, p.account?.label ?? middle.accountTitle);
        assert.equal(middle.accountTitle === CONNECTION_TEXTS.noAccount, p.account === null && model.claude === "read");
        assert.deepEqual(middle.accountThing, p.account === null ? null : { kind: "account", key: p.account.name });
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

test("N1 for the page: for each service and each account the middle has exactly the projects that use it, in the list's order", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const usersOf = (thing: Thing) =>
        focusView(model, UNLISTED, at(thing)).middle!.outgoing[0]!.links.map((l) => l.key);
      for (const e of model.entries ?? [])
        assert.deepEqual(
          usersOf({ kind: "service", key: e.entry }),
          model.projects.filter((p) => p.entries!.some((x) => x.entry === e.entry)).map((p) => p.id),
        );
      for (const a of model.accounts)
        assert.deepEqual(
          usersOf({ kind: "account", key: a.name }),
          model.projects.filter((p) => p.account?.name === a.name).map((p) => p.id),
        );
    }),
    params,
  );
});

test("N11: every curve's colour is explained: a route's is its state's, any other its project's account's; with a service in the middle the row of each project names that account", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const accounts = new Map(model.projects.map((p) => [p.id, p.account]));
      for (const thing of things(model)) {
        const { incoming, outgoing } = focusView(model, UNLISTED, at(thing)).middle!;
        for (const group of [...incoming, ...outgoing])
          for (const { key, line, about } of group.links) {
            if (group.key === "from" || group.key === "to") {
              assert.deepEqual(line, { message: model.routes!.find((r) => r.key === key)!.state.tone });
              assert.equal(about, null);
              continue;
            }
            const account = accounts.get(thing.kind === "project" ? thing.key : key) ?? null;
            assert.deepEqual(line, { use: account?.slot ?? null });
            const named = account?.label ?? (model.claude === "read" ? CONNECTION_TEXTS.noAccount : null);
            assert.equal(about, thing.kind === "service" ? named : null);
          }
      }
    }),
    params,
  );
});

test("the thing in the middle says what it is: a project how it gets its account, a service or a bundle that it is Agent Vault's or gone from it, an account that it is the active one; and that no project uses it", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      for (const p of model.projects) {
        const { middle } = focusView(model, GITHUB, at({ kind: "project", key: p.id }));
        assert.ok(middle !== null && "box" in middle);
        assert.deepEqual([middle.how, middle.choosable], [thought(p.how), model.accounts.length > 0]);
      }
      const said = (thing: Thing) => {
        const { middle } = focusView(model, GITHUB, at(thing));
        assert.ok(middle !== null && !("box" in middle));
        const [users] = middle.outgoing;
        assert.equal(users!.empty, users!.links.length > 0 ? null : T.noProject);
        return [middle.about, middle.gone];
      };
      for (const { entry } of model.entries ?? [])
        assert.deepEqual(
          said({ kind: "service", key: entry }),
          entry === "github" ? [T.service, false] : [T.gone, true],
          entry,
        );
      for (const { name, active } of model.accounts)
        assert.deepEqual(said({ kind: "account", key: name }), [active ? T.accountActive : null, false]);
    }),
    params,
  );
  const bundle = { kind: "service", key: "bundle:observability" } as const;
  const { middle } = focusView(example(), read([service("logs", ["observability"])]), at(bundle));
  assert.ok(middle !== null && !("box" in middle));
  assert.deepEqual([middle.title, middle.about, middle.gone], ["bundle observability", T.bundle, false]);
});

test("N4 for the page: each list has every thing of its kind once, one is in the middle, and a tick is on exactly what is connected to it", () => {
  fc.assert(
    fc.property(anyHost, fc.nat(), ({ inputs: i }, pick) => {
      const model = connectionsModel(i);
      const all = things(model);
      if (all.length === 0) return;
      const chosen = all[pick % all.length]!;
      for (const kind of KINDS) {
        const view = focusView(model, UNLISTED, at(chosen, { kind }));
        const picks = view.sections.flatMap((s) => s.picks);
        assert.deepEqual(
          sorted(picks.map((p) => p.thing.key)),
          sorted(all.filter((t) => t.kind === kind).map((t) => t.key)),
        );
        assert.equal(view.empty === null, picks.length > 0);
        assert.equal(picks.filter((p) => p.chosen).length, chosen.kind === kind ? 1 : 0);
        // Connected to a project are the services it uses, its account, and the projects of its routes, each way.
        const near = ({ kind: other, key }: Thing) =>
          chosen.kind === "project"
            ? model.projects.some(
                (p) =>
                  p.id === chosen.key &&
                  (other === "service"
                    ? (p.entries ?? []).some((e) => e.entry === key)
                    : other === "account"
                      ? p.account?.name === key
                      : [...(p.routes?.out ?? []).map((r) => r.to), ...(p.routes?.in ?? []).map((r) => r.from)].some(
                          (end) => end.id === key,
                        )),
              )
            : other === "project" &&
              model.projects.some(
                (p) =>
                  p.id === key &&
                  (chosen.kind === "account"
                    ? p.account?.name === chosen.key
                    : (p.entries ?? []).some((e) => e.entry === chosen.key)),
              );
        for (const p of picks) assert.equal(p.linked, near(p.thing), `${kind} ${p.thing.key}`);
      }
    }),
    params,
  );
});

test("N4 for the page: a project's mark carries its box's state wherever it stands, in the list and beside the middle, with the word its card says; a project without one, a service and an account carry none", () => {
  fc.assert(
    fc.property(anyHost, fc.nat(), ({ inputs: i }, pick) => {
      const model = connectionsModel(i);
      const all = things(model);
      if (all.length === 0) return;
      const boxOf = (thing: Thing | null) => {
        const box = thing?.kind === "project" ? model.projects.find((p) => p.id === thing.key)!.box : null;
        return box?.dot ? { dot: box.dot, said: `box ${box.word.toLowerCase()}` } : null;
      };
      for (const kind of KINDS) {
        const view = focusView(model, UNLISTED, at(all[pick % all.length]!, { kind }));
        for (const p of view.sections.flatMap((s) => s.picks)) assert.deepEqual(p.box, boxOf(p.thing), p.title);
        for (const { links } of [...view.middle!.incoming, ...view.middle!.outgoing])
          for (const link of links) assert.deepEqual(link.box, boxOf(link.thing), link.title);
      }
    }),
    params,
  );
  const picks = focusView(example(), UNLISTED, FIRST).sections.flatMap((s) => s.picks);
  assert.deepEqual(new Set(picks.map((p) => p.box?.dot ?? null)), new Set(["on", "off", "bad", null]));
  assert.equal(T.said("web-shop", "box running", true, false), "web-shop, box running, connected");
});

test("N4 for the page: the projects stand under the account they get, the accounts in the settings' order, those without one last; in one list while there is no account", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const under = (title: string, wanted: (p: ConnectionsModel["projects"][number]) => boolean) => ({
        title,
        projects: model.projects.filter(wanted).map((p) => p.id),
      });
      const expected =
        model.accounts.length === 0
          ? [under(T.kinds.project, () => true)]
          : [
              ...model.accounts.map((a) => under(a.label, (p) => p.account?.name === a.name)),
              under(CONNECTION_TEXTS.noAccount, (p) => p.account === null),
            ];
      assert.deepEqual(
        focusView(model, UNLISTED, FIRST).sections.map((s) => ({
          title: s.title,
          projects: s.picks.map((p) => p.thing.key),
        })),
        expected.filter((s) => s.projects.length > 0),
      );
    }),
    params,
  );
});

test("N4 for the page: a search shows exactly the projects, services and accounts whose name holds it, whichever list was chosen, ignoring case and spaces around it, and says how many", () => {
  fc.assert(
    fc.property(anyHost, fc.constantFrom("web", "B", "zz", " st ", "O", "git"), ({ inputs: i }, search) => {
      const model = connectionsModel(i);
      const needle = search.trim().toLowerCase();
      const hits = [
        ...model.projects.map((p) => ({ kind: "project", key: p.id, name: p.title })),
        ...(model.entries ?? []).map((e) => ({ kind: "service", key: e.entry, name: e.label })),
        ...model.accounts.map((a) => ({ kind: "account", key: a.name, name: a.label })),
      ].filter(({ name }) => name.toLowerCase().includes(needle));
      for (const kind of KINDS) {
        const view = focusView(model, UNLISTED, { ...FIRST, kind, search });
        const picks = view.sections.flatMap((s) => s.picks.map((p) => ({ ...p.thing, name: p.title })));
        assert.deepEqual(picks, hits);
        assert.equal(view.found, `${hits.length} ${hits.length === 1 ? "result" : "results"}`);
        assert.deepEqual(view.empty, hits.length > 0 ? null : { label: T.noMatch, hint: null });
      }
    }),
    params,
  );
});

/** Every name of an account that the view shows, with its mark and what is written beside that. */
const accountsIn = ({ sections, middle }: FocusView) => [
  ...sections.flatMap((s) => [
    ...(s.account === null ? [] : [{ ...s.account, beside: s.title }]),
    ...s.picks.flatMap((p) => (p.account === null ? [] : [{ ...p.account, beside: p.title }])),
  ]),
  ...(middle?.account ? [{ ...middle.account, beside: "box" in middle ? middle.accountTitle : middle.title }] : []),
];

test("N6 for the page: an account's mark is placed by its position in the settings, the same wherever it stands; its name is always written beside it", () => {
  let some = 0;
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const accounts = i.claude.state === "read" ? i.claude.value.accounts : [];
      for (const kind of KINDS)
        for (const chosen of things(model))
          for (const { mark, name, beside } of accountsIn(focusView(model, UNLISTED, at(chosen, { kind })))) {
            const account = accounts[mark.slot]!;
            assert.equal(name, account.label || account.name);
            assert.equal(mark.initial, [...name][0]!.toUpperCase());
            assert.equal(beside, name);
            some += 1;
          }
    }),
    params,
  );
  assert.ok(some > 0);
});

test("N9 for the page: an unknown state never reads as none: while a document loads or can't be read, nothing says there is no account, no service or no project to message", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const views = KINDS.flatMap((kind) =>
        [null, ...things(model)].map((chosen) => focusView(model, UNLISTED, at(chosen, { kind }))),
      );
      const said = new Set(stringsIn(views));
      if (i.claude.state !== "read")
        for (const none of ["No account", "No Claude accounts are listed yet"]) assert.ok(!said.has(none), none);
      if (i.vault.state !== "read") assert.ok(!said.has("No services"));
      if (i.messages.state !== "read")
        for (const { middle } of views)
          for (const group of [...(middle?.incoming ?? []), ...(middle?.outgoing ?? [])])
            if (group.key === "from" || group.key === "to") assert.notEqual(group.empty, T.noProject);
      if (i.boxes.state === "reading") assert.ok(!said.has(T.noBox));
    }),
    params,
  );
});

test("what the middle shows of the example host: who may message it and whom it may message, each with why it doesn't work, that first, and messages within it last", () => {
  const model = example();
  const rows = (key: string) => {
    const middle = focusView(model, UNLISTED, at({ kind: "project", key })).middle!;
    return [...middle.incoming, ...middle.outgoing].map((g) => [
      T.groupTitle(g.title, g.links.length),
      ...(g.empty === null ? g.links.map((l) => (l.reason === null ? l.title : [l.title, l.reason])) : [g.empty]),
    ]);
  };
  assert.deepEqual(rows("p-shop"), [
    ["Can be messaged by\u00a0·\u00a02", ["blog", "It doesn't have the messages service"], "research-notes"],
    ["Can use\u00a0·\u00a04", "bundle observability", "github", "messages", "stripe"],
    [
      "Can message\u00a0·\u00a03",
      ["p-gone", "Paseo no longer lists the receiving project"],
      "research-notes",
      "Within this project",
    ],
  ]);
  assert.deepEqual(rows("p-billing"), [
    ["Can be messaged by", "No project yet"],
    ["Can use\u00a0·\u00a01", "stripe"],
    ["Can message\u00a0·\u00a01", ["research-notes", "This route has more than one rule, so none applies; remove one"]],
  ]);
});

test("the head's number is that of the entries it opens, and the list has a sign at exactly their projects and services", () => {
  let some = 0;
  fc.assert(
    fc.property(anyHost, ({ inputs: i }) => {
      const model = connectionsModel(i);
      const view = focusView(model, GITHUB, FIRST);
      const signed = (kind: FocusState["kind"]) =>
        focusView(model, GITHUB, at(null, { kind }))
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
  assert.ok(focusView(example(), UNLISTED, FIRST).troubles.every((t) => t.entry === null));
});

test("what needs a look: a box that does not work, a service Agent Vault no longer has and a route that does not work, each with its reason", () => {
  const model = connectionsModel(
    inputs({ ...ROUTES, boxes: answer([box("web-shop"), box("research-notes", "dead")]) }),
  );
  const offered = read([service("stripe"), service("logs", ["observability"])]);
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
  const found = focusView(model, UNLISTED, { ...FIRST, search: "  ST " });
  assert.deepEqual(
    found.sections.map((s) => [s.title, s.picks.map((p) => p.title)]),
    [
      ["Services", ["stripe"]],
      ["Accounts", ["Studio"]],
    ],
  );
  assert.equal(found.found, "2 results");
  const none = focusView(model, UNLISTED, { ...FIRST, search: "zzz" });
  assert.deepEqual([none.sections, none.found, none.empty], [[], "0 results", { label: T.noMatch, hint: null }]);
  // The search moves nothing in the middle.
  assert.deepEqual(none.middle, focusView(model, UNLISTED, FIRST).middle);
});

test("where what was in the middle is gone, a project stands there again; without projects the page says so", () => {
  const model = example();
  for (const kind of KINDS) {
    const { middle } = focusView(model, UNLISTED, at({ kind, key: "gone since" }));
    assert.equal(middle?.thing.kind, "project");
  }
  const empty = focusView(connectionsModel(inputs({ projects: [] })), UNLISTED, FIRST);
  assert.deepEqual([empty.middle, empty.empty?.label], [null, CONNECTION_TEXTS.noProjects]);
});

test("a press beside the list turns it to the kind of what was pressed and ends a search; one in the list leaves both as they are", () => {
  const github: Thing = { kind: "service", key: "github" };
  const searched = { ...FIRST, search: "web" };
  assert.deepEqual(chose(searched, github, true), { kind: "service", search: "", chosen: github });
  assert.deepEqual(chose(searched, github, false), { ...searched, chosen: github });
});

test("each row beside the middle names the connection behind it, by the project whose settings hold it, and each list says what changes it", () => {
  const i = inputs(ROUTES);
  const model = connectionsModel(i);
  const links = (thing: Thing) => {
    const { middle } = focusView(model, UNLISTED, at(thing));
    return [...middle!.incoming, ...middle!.outgoing].map((g) => [g.key, g.change, g.links.map((l) => l.connection)]);
  };
  assert.deepEqual(links({ kind: "project", key: "p-notes" }), [
    [
      "from",
      "projects",
      [
        { kind: "message", project: "p-billing", to: "p-notes" },
        { kind: "message", project: "p-shop", to: "p-notes" },
      ],
    ],
    ["uses", "services", [{ kind: "use", project: "p-notes", entry: "messages" }]],
    ["to", "messages", [{ kind: "message", project: "p-notes", to: "p-shop" }]],
  ]);
  assert.deepEqual(links({ kind: "service", key: "github" }), [
    ["users", "projects", ["p-blog", "p-shop"].map((project) => ({ kind: "use", project, entry: "github" }))],
  ]);
  assert.deepEqual(links({ kind: "account", key: "personal" }), [
    ["users", "projects", [{ kind: "account", project: "p-notes", account: "personal" }]],
  ]);
  // Where the job of messages isn't here nobody's messages can be changed from here.
  const away = connectionsModel({ ...i, messages: read({ ...valueOf(i.messages), activeIn: "not-here" }) });
  const { middle } = focusView(away, UNLISTED, at({ kind: "project", key: "p-notes" }));
  assert.equal(middle!.incoming[0]!.change, null);
});

test("N4 for the page: a service the last project gave up stays in the middle and in its list, to be given again; one Agent Vault no longer has goes", () => {
  const i = inputs({
    vault: read({ ...valueOf(inputs().vault), defaultServices: [], assignments: { "p-shop": ["stripe"] } }),
  });
  const model = connectionsModel(i);
  const given = read([service("github"), service("stripe"), service("x")]);
  const view = focusView(model, given, at({ kind: "service", key: "github" }, { kind: "service" }));
  assert.equal(view.middle!.title, "github");
  assert.equal(view.middle!.outgoing[0]!.empty, T.noProject);
  assert.deepEqual(
    view.sections.flatMap((s) => s.picks.map((p) => [p.title, p.chosen])),
    [
      ["github", true],
      ["stripe", false],
    ],
  );
  assert.equal(focusView(model, given, at({ kind: "service", key: "gone" })).middle!.thing.kind, "project");
});

test("N4 for the page: after a press beside the list the line of what was pressed is in the list, marked, whatever was searched for", () => {
  let some = 0;
  fc.assert(
    fc.property(anyHost, fc.constantFrom("", "web", "zz", "o"), fc.nat(), ({ inputs: i }, search, n) => {
      const model = connectionsModel(i);
      const state = { ...FIRST, search };
      const { middle, troubles } = focusView(model, GITHUB, state);
      const beside = [
        ...[...(middle?.incoming ?? []), ...(middle?.outgoing ?? [])].flatMap((g) => g.links.map((l) => l.thing)),
        middle !== null && "box" in middle ? middle.accountThing : null,
        ...troubles.map((t): Thing => ({ kind: "project", key: t.project })),
      ].filter((thing) => thing !== null);
      if (beside.length === 0) return;
      const pressed = beside[n % beside.length]!;
      const after = focusView(model, GITHUB, chose(state, pressed, true));
      const marked = after.sections.flatMap((s) => s.picks).filter((p) => p.chosen);
      assert.deepEqual([after.middle!.thing, marked.map((p) => p.thing)], [pressed, [pressed]]);
      some += 1;
    }),
    params,
  );
  assert.ok(some > 0);
});

test("N4 for the page: opened again it stands as it was left on that host, the search aside; another host's begins anew", () => {
  const start = { state: FIRST, away: false };
  assert.deepEqual(asLeft("a"), start);
  const chosen: Thing = { kind: "service", key: "github" };
  leave("a", { state: { kind: "service", search: "git", chosen }, away: true });
  assert.deepEqual(asLeft("a"), { state: { kind: "service", search: "", chosen }, away: true });
  assert.deepEqual(asLeft("b"), start);
  leave("a", start);
  assert.deepEqual(asLeft("a"), start);
});

test("projects stand under their account, those without one last; while the accounts are not known, in one list", () => {
  const model = example();
  const titles = focusView(model, UNLISTED, FIRST).sections.map((s) => s.title);
  assert.deepEqual(
    titles,
    ["Work", model.accounts[1]!.label, CONNECTION_TEXTS.noAccount].filter((t) => titles.includes(t)),
  );
  const reading = focusView(connectionsModel(inputs({ claude: { state: "reading" } })), UNLISTED, FIRST);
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
  const links = focusView(model, UNLISTED, at({ kind: "project", key: "p-shop" })).middle!.outgoing[1]!.links;
  assert.deepEqual(sorted(links.map((l) => l.title)), sorted(["p-gone", CONNECTION_TEXTS.within]));
  assert.ok(links.every((l) => l.thing === null));
});

test("N2 for the page: no address, token-like value or path of the settings or the box list reaches it, whatever is in the middle", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: i, s }) => {
      const model = connectionsModel(i);
      const all = [
        ...stringsIn(noticesOf(model)),
        ...KINDS.flatMap((kind) => stringsIn(focusView(model, UNLISTED, at(null, { kind })))),
        ...things(model).flatMap((thing) => stringsIn(focusView(model, GITHUB, at(thing)))),
      ];
      for (const secret of [
        ...Object.values(s),
        s.path.slice(0, s.path.lastIndexOf("/")),
        "{account}",
        "https://",
        "http://",
      ])
        assert.equal(
          all.find((text) => text.includes(secret)),
          undefined,
          secret,
        );
    }),
    params,
  );
});

/**
 * Input shapes (docs/classes/more-than-linear-work.md): the projects grow with their services, each project's own, and
 * with five routes per project, up to `MAX_LIST` of them out of the first one, which stands in the middle; also without
 * services, so a project's work is small enough that a walk over the routes per project shows. The accounts stand at
 * their cap, each that of many projects. The hit's place does not apply but for the middle, which is the last thing of
 * its kind too. Duplicates and chains do not: the model holds each thing once, and a route refers to projects only.
 */
const lists = (model: ConnectionsModel) => {
  const [first, last] = [model.projects[0]!, model.projects.at(-1)!];
  const middles: Thing[] = [
    { kind: "project", key: first.id },
    { kind: "project", key: last.id },
    { kind: "service", key: model.entries!.at(-1)?.entry ?? "" },
    { kind: "account", key: model.accounts.at(-1)!.name },
  ];
  for (const kind of KINDS)
    for (const chosen of middles) for (const search of ["", "p1"]) focusView(model, GITHUB, { kind, search, chosen });
};

test("N10 for the page: its view is made in linear time: 100 and 1000 projects with 50 services each, none shared, and 1000 and 10000 without services, with five routes per project grown past their cap, with each kind of thing in the middle, in every list, with and without a search", () => {
  linearOnLongList(
    "the page's view",
    `projects with ${MAX_ENTRIES} services each and five routes each`,
    { at: [100, 1000], ceilingMs: 20_000 },
    (n) => withRoutes(bigModel(n), (n * MAX_LIST) / 100, MAX_LIST),
    lists,
  );
  linearOnLongList(
    "the page's view",
    "projects without services and five routes each",
    { at: [1000, 10_000], ceilingMs: 2000 },
    (n) => {
      const model = bigModel(n);
      const alone = { ...model, projects: model.projects.map((p) => ({ ...p, entries: [] })), entries: [] };
      return withRoutes(alone, 5 * n, MAX_LIST);
    },
    lists,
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

test("a larger Interface size divides the page as a narrower one, each of its columns that much wider; a smaller one as the default does", () => {
  fc.assert(
    fc.property(fc.integer({ min: 300, max: 3000 }), fc.integer({ min: 60, max: 99 }), (width, percent) =>
      assert.deepEqual(division(width, percent / 100), division(width)),
    ),
    params,
  );
  fc.assert(
    fc.property(fc.integer({ min: 300, max: 3000 }), fc.integer({ min: 100, max: 200 }), (width, percent) => {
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

test("the card in the middle keeps The active account on one line beside its button in a window of 1280 px, where Paseo's sidebar leaves the page 960", () => {
  // Measured: the words take 101 px, what stands beside them in the row 199; at 284 the line broke.
  assert.ok(division(960).middle! >= 101 + 199, String(division(960).middle));
});

test("the choice above the list fits its column at every Interface size Paseo offers, 10 to 21", () => {
  for (let size = 10; size <= 21; size++)
    for (const from of [600, 820, 1340, 1520]) {
      const factor = size / 14;
      const { list } = division(from * Math.max(1, factor), factor);
      // Measured: of its 241 at the default size 143 are words, which grow, 98 stay; 24 and 12 are beside it.
      assert.ok(list! >= 143 * factor + 98 + 36, `${size}, from ${from}: ${list}`);
    }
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

test("N11: the curves are worked out in time that grows as their rows do: 1000 and 100000 rows at each side of the card, in no order", () => {
  linearOnLongList(
    "the curves",
    "rows at each side",
    { at: [1000, 100_000], ceilingMs: 3000 },
    (n) =>
      (["left", "right"] as const).flatMap((side) =>
        Array.from({ length: n }, (_, i): End => {
          const y = ((i * 7919) % n) * 60;
          return {
            side,
            at: { x: side === "left" ? 0 : 840, y, width: 280, height: 52 },
            color: "#123",
            arrow: i % 2 === 0,
          };
        }),
      ),
    (ends) => curves({ x: 400, y: 0, width: 316, height: 190 }, ends),
  );
});

test("where who reaches the thing stands below it, one arrow leads up into the card, clear of the curves beside it", () => {
  const card = { x: 24, y: 40, width: 284, height: 190 };
  const c = up(card, { x: 24, y: 290, width: 284, height: 52 }, "#123");
  const points = pointsOf(c);
  for (const { x } of points) assert.ok(Math.abs(x - points[0]!.x) < 1e-6);
  assert.equal(points[0]!.y, 290);
  // The rows' head has its words (“Can be messaged by · 12”) in its left half and *Change…* in its last third.
  assert.ok(points[0]!.x > card.x + card.width / 2 && points[0]!.x < card.x + (card.width * 2) / 3);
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
