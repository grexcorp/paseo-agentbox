import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";
import { deciding, type ChangeInputs, type Connection, type Making, type Write } from "../client/connections-change";
import { choiceView } from "../client/connections-choice";
import { connectionsModel, type Inputs } from "../client/connections-model";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { lockedText, phaseView } from "../client/sb-phase";
import { tracked } from "../client/connections-undo";
import { claudeSettingsSchema, type ClaudeSettings } from "../shared/claude-settings";
import type { CatalogService } from "../shared/rpc";
import { expandEntries, stillAssigned } from "../shared/assignment";
import { assignedServices, MAX_PROJECTS, settingsSchema, type Settings } from "../shared/settings";
import type { Lists } from "../shared/switchboard/rpc";
import {
  MAX_LIST,
  NOT_HERE,
  settingsSchema as messagesSchema,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import {
  anyHost,
  bigInputs,
  inputs,
  JOB_ACTIVE,
  pair,
  params,
  read,
  ROUTES,
  service,
  stringsIn,
  UNLISTED,
  valueOf,
} from "./connections.fixtures";
import { linearOnLongList } from "./linear-cost";

/*
 * What a change of one connection on the Connections page does (`deciding`), and what takes it back (`tracked`): every
 * write is tried on real documents, the ones a random host has.
 */

const T = CONNECTION_TEXTS.change;
/** Services in two bundles, two of them (stripe, sentry) on one host, whose name nothing on the page may show. */
const HOST = "shared.example.com";
const on = (name: string, hostPattern: string, bundles: string[] = []): CatalogService => ({
  ...service(name, bundles),
  hostPattern,
});
const CATALOG = [
  on("github", "github.example.com", ["observability"]),
  on("grafana", "grafana.example.com", ["observability"]),
  on("stripe", HOST, ["payments"]),
  on("sentry", HOST, ["observability"]),
  on("messages", "messages.example.com"),
];
const LISTS: Lists = {
  projects: [],
  providers: [
    {
      provider: "claude",
      label: "Claude",
      models: [{ id: "sonnet", label: "Sonnet", isDefault: true }],
      modes: [{ id: "plan", label: "Plan" }],
    },
  ],
};
/** What the change of the host `i` is decided from: its services and Paseo's lists read, unless `own` says else. */
const given = (i: Inputs, own: Partial<ChangeInputs> = {}): ChangeInputs => ({
  projects: i.projects,
  vault: i.vault,
  catalog: read(CATALOG),
  claude: i.claude,
  messages: i.messages,
  jobStatus: i.jobStatus,
  lists: read(LISTS),
  ...own,
});
const example = (patch: Partial<Inputs> = {}, own: Partial<ChangeInputs> = {}) =>
  deciding(given(inputs({ ...ROUTES, ...patch }), own));
/** The decision, which must be one that can be made. */
function makes(by: ReturnType<typeof deciding>, c: Connection, to: boolean): Making {
  const decision = by.decide(c, to);
  assert.equal(decision.no, null, `${JSON.stringify(c)} ${to}`);
  return decision as Making;
}
interface Docs {
  services: Settings;
  account: ClaudeSettings;
  messages: MessagesSettings;
}
/** The documents with `write` made, as the one writer applies it, and why it was refused. */
function made(docs: Docs, write: Write): { docs: Docs; problem: unknown } {
  switch (write.part) {
    case "services": {
      const { values, problem } = write.make(docs.services);
      return { docs: { ...docs, services: values }, problem };
    }
    case "account": {
      const { values, problem } = write.make(docs.account);
      return { docs: { ...docs, account: values }, problem };
    }
    case "messages": {
      const { values, problem } = write.make(docs.messages);
      return { docs: { ...docs, messages: values }, problem };
    }
  }
}
const use = (project: string, entry: string): Connection => ({ kind: "use", project, entry });
const runs = (project: string, account: string): Connection => ({ kind: "account", project, account });
const message = (project: string, to: string): Connection => ({ kind: "message", project, to });

test("a service is given and taken as the sheet does it, and only taking one of a bundle's services takes the bundle apart", () => {
  const vault = settingsSchema.parse({
    defaultServices: ["github"],
    assignments: { "p-shop": ["bundle:observability", "messages"] },
  });
  const by = example({ vault: read(vault) });
  const off = makes(by, use("p-shop", "grafana"), false);
  assert.equal(off.does, "Take grafana from web-shop");
  assert.equal(off.says, "web-shop can't use grafana any more");
  assert.equal(off.note, "The rest of bundle observability is picked one by one now");
  assert.deepEqual(off.loses, ["grafana"]);
  assert.equal(off.write.part, "services");
  const list = (write: Write, project: string) => {
    assert.equal(write.part, "services");
    const { values, problem } = (write as Write & { part: "services" }).make(vault);
    assert.equal(problem, null);
    return values.assignments[project];
  };
  assert.deepEqual(list(off.write, "p-shop"), ["github", "messages", "sentry"]);

  // The bundle itself goes whole, and its other services with it.
  const whole = makes(by, use("p-shop", "bundle:observability"), false);
  assert.equal(whole.says, "web-shop can't use bundle observability any more");
  assert.equal(whole.note, null);
  assert.deepEqual([...whole.loses].sort(), ["github", "grafana", "sentry"]);
  assert.deepEqual(list(whole.write, "p-shop"), ["messages"]);

  // A project that follows the defaults gets a list of its own by it, and is told.
  const added = makes(by, use("p-blog", "messages"), true);
  assert.equal(added.says, "blog can use messages");
  assert.equal(added.note, "It has a list of its own now, not the defaults");
  assert.deepEqual(added.loses, []);
  assert.deepEqual(list(added.write, "p-blog"), ["github", "messages"]);
});

test("a service that shares a host with one in use is refused by the names, never the host", () => {
  const by = example();
  const { no } = by.decide(use("p-shop", "sentry"), true);
  // web-shop has the whole bundle, and stripe picked by itself has its host.
  assert.equal(no, "sentry shares a host with stripe, which web-shop uses");
  assert.equal(by.at(use("p-shop", "sentry")), "off");
});

test("a bundle taken away never takes a service that was not named: where another window gave one first, it is refused", () => {
  // sentry shares its host with stripe, so the bundle doesn't give it while stripe is picked.
  const vault = settingsSchema.parse({ assignments: { "p-shop": ["bundle:observability", "stripe"] } });
  const off = makes(example({ vault: read(vault) }), use("p-shop", "bundle:observability"), false);
  assert.deepEqual([...off.loses].sort(), ["github", "grafana"]);
  assert.equal(off.write.part, "services");
  const { make } = off.write as Write & { part: "services" };
  const theirs = settingsSchema.parse({ assignments: { "p-shop": ["bundle:observability"] } });
  const refused = make(theirs);
  assert.equal(refused.values, theirs);
  assert.equal(refused.problem, T.elsewhere);
  // Any other change of theirs stays, and the bundle goes.
  const more = settingsSchema.parse({ assignments: { "p-shop": ["bundle:observability", "messages", "stripe"] } });
  assert.deepEqual(make(more).values.assignments["p-shop"], ["messages", "stripe"]);
});

test("what Agent Vault no longer has can be taken away, not given", () => {
  const by = example({}, { catalog: read(CATALOG.filter((s) => s.name !== "stripe")) });
  assert.equal(by.at(use("p-billing", "stripe")), "set");
  assert.equal(makes(by, use("p-billing", "stripe"), false).loses.length, 0);
  assert.equal(by.decide(use("p-notes", "stripe"), true).no, CONNECTION_TEXTS.page.goneFrom("stripe"));
});

test("an account of its own is given and taken away; following the active one, there is nothing to take", () => {
  const claude = claudeSettingsSchema.parse({
    accounts: [{ name: "work", label: "Work" }, { name: "studio", label: "Studio" }, { name: "x1" }],
    activeAccount: "work",
    projectAccounts: { "p-shop": "studio", "p-billing": "work" },
    projectOrders: { "p-shop": ["x1"] },
  });
  const by = example({ claude: read(claude) });
  const off = makes(by, runs("p-shop", "studio"), false);
  assert.equal(off.says, "web-shop follows the active account");
  assert.equal(off.note, "Its own order at a limit is gone");
  assert.equal(makes(by, runs("p-blog", "studio"), true).says, "blog runs with Studio");
  assert.equal(by.decide(runs("p-blog", "work"), false).no, "Follows the active account, Work");
  assert.equal(by.decide(runs("p-billing", "work"), false).no, T.not.sameActive("Work"));
  assert.equal(by.decide(runs("p-blog", "studio"), false).no, "blog isn't set to run with Studio");
  assert.equal(by.decide(runs("p-blog", "gone"), true).no, T.accountGone);
  // Given another account in another window since: that one stays.
  assert.equal(off.write.part, "account");
  const since = { ...claude, projectAccounts: { "p-shop": "x1" } };
  const late = (off.write as Write & { part: "account" }).make(since);
  assert.equal(late.values, since);
  assert.equal(late.problem, "web-shop isn't set to run with Studio");
});

test("a route goes with its settings named, and one that can't work is not offered", () => {
  const messages = messagesSchema.parse({
    ...valueOf(ROUTES.messages),
    pairs: [pair("p-shop", "p-notes", { model: "opus", archiveWhenDone: true }), pair("p-notes", "p-shop")],
  });
  const by = example({ messages: read(messages) });
  const off = makes(by, message("p-shop", "p-notes"), false);
  assert.equal(off.says, "web-shop can't message research-notes any more");
  assert.deepEqual(
    off.lost.map(({ label }) => label),
    [CONNECTION_TEXTS.sheet.agent, CONNECTION_TEXTS.sheet.archive],
  );
  // The usual agent and nothing else goes without a question.
  assert.deepEqual(makes(by, message("p-notes", "p-shop"), false).lost, []);
  assert.equal(makes(by, message("p-blog", "p-shop"), true).says, "blog may message web-shop");
  assert.equal(by.decide(message("p-shop", "p-gone"), true).no, CONNECTION_TEXTS.sheet.notListed);
  assert.equal(
    makes(example({}), message("p-shop", "p-shop"), false).says,
    "Agents of web-shop can't message each other",
  );
  // A doubled rule: it is set, never works, and goes whole.
  const doubled = example();
  assert.equal(doubled.at(message("p-billing", "p-notes")), "set");
  assert.equal(doubled.decide(message("p-billing", "p-notes"), true).no, CONNECTION_TEXTS.sheet.twoRules);
  assert.equal(makes(doubled, message("p-billing", "p-notes"), false).lost.length, 2);
});

test("nothing is changed on what is not read, and each says why", () => {
  const reading = { state: "reading" } as const;
  const failed = { state: "failed" } as const;
  const cases: [Connection, Partial<ChangeInputs>, string][] = [
    [use("p-shop", "github"), { vault: reading }, CONNECTION_TEXTS.checking],
    [use("p-shop", "github"), { vault: failed }, CONNECTION_TEXTS.vaultUnreadable],
    [use("p-shop", "github"), { catalog: UNLISTED }, CONNECTION_TEXTS.checking],
    [use("p-shop", "github"), { catalog: failed }, T.servicesUnread],
    [runs("p-notes", "personal"), { claude: reading }, CONNECTION_TEXTS.checking],
    [runs("p-notes", "personal"), { claude: failed }, CONNECTION_TEXTS.claudeUnreadable],
    [message("p-shop", "p-notes"), { messages: reading }, CONNECTION_TEXTS.checking],
    [message("p-shop", "p-notes"), { messages: failed }, CONNECTION_TEXTS.messagesUnreadable],
  ];
  for (const [c, own, why] of cases) {
    const by = example({}, own);
    assert.equal(by.decide(c, true).no, why);
    assert.equal(by.decide(c, false).no, why);
  }
  // Paseo's lists not read: no agent to start, so nothing new; what is there still goes.
  const by = example({}, { lists: failed });
  assert.equal(by.decide(message("p-blog", "p-notes"), true).no, CONNECTION_TEXTS.sheet.listsUnread);
  assert.equal(by.decide(message("p-shop", "p-notes"), false).no, null);
  // The job elsewhere: the page's own sentence, never the code.
  const off = messagesSchema.parse({ ...valueOf(ROUTES.messages), activeIn: "not-here" });
  assert.equal(
    example({ messages: read(off) }).decide(message("p-shop", "p-notes"), false).no,
    lockedText(phaseView(off, JOB_ACTIVE)),
  );
});

/** A host with settings that can be changed: orders of its own, rules with their own agent, two for one route too. */
const PROJECTS = ["p1", "p2", "p3", "gone"];
const names = ["github", "grafana", "stripe", "sentry", "messages", "lost"];
const anyEntry = fc.constantFrom(...names, "bundle:observability", "bundle:payments", "bundle:lost");
const anyAccount = fc.constantFrom("work", "personal", "studio", "x1");
const anyDocs: fc.Arbitrary<Docs> = fc
  .record({
    services: fc.record({
      defaultServices: fc.array(anyEntry, { maxLength: 4 }),
      assignments: fc.dictionary(fc.constantFrom(...PROJECTS), fc.array(anyEntry, { maxLength: 6 })),
    }),
    account: fc.record({
      accounts: fc.constant(["work", "personal", "studio", "x1"].map((name) => ({ name, label: "" }))),
      activeAccount: fc.constantFrom("", "work", "studio"),
      projectAccounts: fc.dictionary(fc.constantFrom(...PROJECTS), anyAccount),
      projectOrders: fc.dictionary(fc.constantFrom(...PROJECTS), fc.uniqueArray(anyAccount, { maxLength: 4 })),
    }),
    messages: fc.record({
      activeIn: fc.constantFrom("agentbox", "agentbox", "agentbox", "not-here"),
      stage2Enabled: fc.boolean(),
      messagesService: fc.constant("messages"),
      allowSameProject: fc.dictionary(fc.constantFrom(...PROJECTS), fc.boolean()),
      pairs: fc.array(
        fc.record({
          fromProject: fc.constantFrom(...PROJECTS),
          toProject: fc.constantFrom(...PROJECTS),
          provider: fc.constantFrom("claude", "", "other"),
          model: fc.constantFrom("sonnet", "opus"),
          mode: fc.constantFrom("plan", "auto"),
          archiveWhenDone: fc.boolean(),
        }),
        { maxLength: 8 },
      ),
    }),
  })
  .map(({ services, account, messages }) => ({
    services: settingsSchema.parse(services),
    account: claudeSettingsSchema.parse(account),
    messages: messagesSchema.parse(messages),
  }));
const anyConnection: fc.Arbitrary<Connection> = fc.constantFrom(...PROJECTS).chain((project) =>
  fc.oneof(
    anyEntry.map((entry) => use(project, entry)),
    anyAccount.map((account) => runs(project, account)),
    fc.constantFrom(...PROJECTS).map((to) => message(project, to)),
  ),
);
const hostOf = (docs: Docs): ChangeInputs => ({
  projects: ["p1", "p2", "p3"].map((id) => ({ id, rootPath: `/srv/${id}`, title: id })),
  vault: read(docs.services),
  catalog: read(CATALOG),
  claude: read(docs.account),
  messages: read(docs.messages),
  jobStatus: JOB_ACTIVE,
  lists: read(LISTS),
});

test("each change does what it says: made on the documents, the connection is there or gone, and what it names is lost", () => {
  let tried = 0;
  fc.assert(
    fc.property(anyDocs, anyConnection, fc.boolean(), (docs, c, to) => {
      const by = deciding(hostOf(docs));
      const decision = by.decide(c, to);
      if (decision.no !== null) return assert.ok(decision.no.length > 0);
      tried++;
      const after = made(docs, decision.write);
      assert.equal(after.problem, null);
      const now = deciding(hostOf(after.docs));
      assert.equal(now.at(c), to ? "on" : "off");
      assert.notEqual(now.decide(c, to).no, null, "made twice there is nothing left to do");
      // Only its own part of its own project changed.
      const others = { ...after.docs, [decision.write.part]: docs[decision.write.part] };
      assert.deepEqual(others, docs);
      if (c.kind === "use") {
        const had = expandEntries(assignedServices(docs.services, c.project), CATALOG);
        const list = assignedServices(after.docs.services, c.project);
        const has = stillAssigned(list, expandEntries(list, CATALOG));
        assert.deepEqual(
          decision.loses,
          had.services.filter((name) => !has.has(name)),
        );
      } else assert.deepEqual(decision.loses, []);
    }),
    params,
  );
  assert.ok(tried > 0, "no change could be made");
});

test("N18: a change and its Undo give exactly the documents from before: bundles, single services, accounts with their order, and routes with their own agent and archive", () => {
  const undone = new Set<string>();
  fc.assert(
    fc.property(anyDocs, anyConnection, fc.boolean(), (docs, c, to) => {
      const decision = deciding(hostOf(docs)).decide(c, to);
      if (decision.no !== null) return;
      const { write, undo } = tracked(decision.write, c.kind === "message" ? c.to : null);
      assert.equal(undo(), null, "nothing was written yet");
      const after = made(docs, write);
      const back = undo();
      if (back === null) return assert.deepEqual(after.docs, docs);
      undone.add(`${c.kind} ${to}`);
      // Saved, its answer lost: made again there is nothing to do, and it isn't said to have failed.
      const still = made(after.docs, write);
      assert.equal(still.problem, null);
      for (const part of ["services", "account", "messages"] as const) assert.equal(still.docs[part], after.docs[part]);
      const again = made(after.docs, back);
      assert.equal(again.problem, null);
      assert.deepEqual(again.docs, docs);
      // Saved, its answer lost: made again there is nothing to do, and it isn't said to have failed.
      const twice = made(again.docs, back);
      assert.equal(twice.problem, null);
      for (const part of ["services", "account", "messages"] as const) assert.equal(twice.docs[part], again.docs[part]);
    }),
    params,
  );
  assert.deepEqual([...undone].sort(), [
    "account false",
    "account true",
    "message false",
    "message true",
    "use false",
    "use true",
  ]);
});

test("N18: Undo after changes elsewhere keeps them, and where the same part was changed again it writes nothing and says so", () => {
  const seen = { kept: 0, since: 0 };
  const inOrder = (all: Docs) => ({
    ...all,
    messages: { ...all.messages, pairs: all.messages.pairs.map((r) => JSON.stringify(r)).sort() },
  });
  const holds = (docs: Docs, c: Connection, to: boolean, d: Connection, then: boolean) => {
    const first = deciding(hostOf(docs)).decide(c, to);
    if (first.no !== null) return;
    const { write, undo } = tracked(first.write, c.kind === "message" ? c.to : null);
    const after = made(docs, write).docs;
    const second = deciding(hostOf(after)).decide(d, then);
    const back = undo();
    if (second.no !== null || back === null) return;
    const changed = made(after, second.write).docs;
    const again = made(changed, back);
    const samePart =
      c.kind === d.kind && c.project === d.project && (c.kind !== "message" || c.to === (d as { to: string }).to);
    if (samePart) {
      // Changed back exactly there, it is undone already.
      const undone = isDeepStrictEqual(inOrder(changed), inOrder(docs));
      if (!undone) seen.since++;
      // The very same object: nothing is written.
      assert.equal(again.problem, undone ? null : T.since);
      for (const part of ["services", "account", "messages"] as const) assert.equal(again.docs[part], changed[part]);
      return;
    }
    seen.kept++;
    assert.equal(again.problem, null);
    const alone = deciding(hostOf(docs)).decide(d, then);
    // The other change alone gives the same, wherever its route then stands in the list.
    if (alone.no !== null) return;
    const only = made(docs, alone.write).docs;
    assert.deepEqual(inOrder(again.docs), inOrder(only));
  };
  fc.assert(fc.property(anyDocs, anyConnection, fc.boolean(), anyConnection, fc.boolean(), holds), params);
  // Two drawn apart may never meet at the same part, so a run of its own changes the same connection twice.
  fc.assert(
    fc.property(anyDocs, anyConnection, fc.boolean(), fc.boolean(), (docs, c, to, then) => holds(docs, c, to, c, then)),
    params,
  );
  assert.ok(seen.kept > 0 && seen.since > 0, JSON.stringify(seen));
});

test("N18: Undo says so and writes nothing where what it would fall back to is another by now", () => {
  const docs: Docs = {
    services: settingsSchema.parse({ defaultServices: ["github"] }),
    account: claudeSettingsSchema.parse({
      accounts: [{ name: "work" }, { name: "studio" }],
      activeAccount: "work",
      projectAccounts: { p2: "studio" },
    }),
    messages: messagesSchema.parse({ activeIn: "agentbox", pairs: [pair("p1", "p2")] }),
  };
  const undoOf = (c: Connection, to: boolean) => {
    const { write, undo } = tracked(makes(deciding(hostOf(docs)), c, to).write, c.kind === "message" ? c.to : null);
    const after = made(docs, write).docs;
    return { after, back: undo()! };
  };
  const refused = (after: Docs, back: Write, why: unknown) => {
    const again = made(after, back);
    assert.deepEqual(again.problem, why);
    assert.deepEqual(again.docs, after);
  };
  const given = undoOf(use("p1", "messages"), true);
  refused({ ...given.after, services: { ...given.after.services, defaultServices: ["stripe"] } }, given.back, T.since);
  const ran = undoOf(runs("p1", "studio"), true);
  refused({ ...ran.after, account: { ...ran.after.account, activeAccount: "studio" } }, ran.back, T.since);
  const followed = undoOf(runs("p2", "studio"), false);
  refused(
    { ...followed.after, account: { ...followed.after.account, accounts: [{ ...docs.account.accounts[0]! }] } },
    followed.back,
    T.since,
  );
  const full = Object.fromEntries(Array.from({ length: MAX_PROJECTS }, (_, i) => [`q${i}`, "work"]));
  const crowded = { ...followed.after, account: { ...followed.after.account, projectAccounts: full } };
  assert.match(String(made(crowded, followed.back).problem), /At most 1000 projects/);
  const route = undoOf(message("p1", "p2"), false);
  refused({ ...route.after, messages: { ...route.after.messages, activeIn: "not-here" } }, route.back, NOT_HERE);
  const routes = Array.from({ length: MAX_LIST }, (_, i) => pair(`q${i}`, "p2"));
  const at = { ...route.after, messages: { ...route.after.messages, pairs: routes } };
  assert.equal(made(at, route.back).docs.messages, at.messages);
});

test("Undo puts back what stood right before the write that was saved: another window's change in between stays", () => {
  const vault = settingsSchema.parse({ assignments: { "p-shop": ["github", "stripe"] } });
  const by = example({ vault: read(vault) });
  const { write, undo } = tracked(makes(by, use("p-shop", "github"), false).write, null);
  assert.equal(write.part, "services");
  const { make } = write as Write & { part: "services" };
  make(vault);
  // The save was refused: another window had added messages. The change is made again on what is saved now.
  const theirs = settingsSchema.parse({ assignments: { "p-shop": ["github", "messages", "stripe"] } });
  const ours = make(theirs).values;
  assert.deepEqual(ours.assignments["p-shop"], ["messages", "stripe"]);
  const back = undo() as Write & { part: "services" };
  assert.deepEqual(back.make(ours).values, theirs);
  // And where they took it away themselves nothing is written, so there is nothing to undo.
  const same = settingsSchema.parse({ assignments: { "p-shop": ["stripe"] } });
  assert.equal(make(same).values, same);
  assert.equal(undo(), null);
});

test("the choice shows each project once, its switch on exactly where the connection is, and says why one is locked", () => {
  const i = inputs(ROUTES);
  const model = connectionsModel(i);
  const by = deciding(given(i));
  const users = choiceView({ kind: "service", key: "github" }, model, by)!;
  assert.equal(users.title, "Choose Who Uses “github”");
  assert.equal(users.above, null);
  assert.deepEqual(
    users.rows.map((r) => [r.title, r.at, r.locked]),
    [
      ["billing-api", "off", false],
      ["blog", "on", false],
      ["research-notes", "off", false],
      ["web-shop", "on", false],
    ],
  );
  // From a bundle: the row says what switching it off does to the bundle.
  const grafana = choiceView({ kind: "service", key: "grafana" }, model, by)!;
  assert.deepEqual(grafana.rows.at(-1)!.line, {
    text: "From bundle observability; off picks the rest of it one by one",
  });
  const accounts = choiceView({ kind: "account", key: "work" }, model, by)!;
  assert.deepEqual(
    accounts.rows.map((r) => [r.title, r.at, r.locked, r.line]),
    [
      ["billing-api", "off", false, { text: CONNECTION_TEXTS.noAccount }],
      ["blog", "on", true, { text: "Follows the active account, Work" }],
      ["research-notes", "off", false, { text: "Runs with personal" }],
      ["web-shop", "on", true, { text: "Follows the active account, Work" }],
    ],
  );
  const from = choiceView({ kind: "project", key: "p-notes" }, model, by)!;
  assert.equal(from.title, "Choose Who May Message “research-notes”");
  assert.deepEqual(
    from.rows.map((r) => [r.title, r.at, r.locked]),
    [
      ["billing-api", "set", false],
      ["blog", "off", false],
      ["web-shop", "on", false],
    ],
  );
  assert.equal(choiceView({ kind: "account", key: "gone" }, model, by), null);
  // What keeps every project from being chosen is said once, above.
  const unread = choiceView({ kind: "service", key: "github" }, model, deciding(given(i, { catalog: UNLISTED })))!;
  assert.equal(unread.above, CONNECTION_TEXTS.checking);
  assert.ok(unread.rows.every((r) => r.locked && r.line === null));
});

test("N2 for a change: its sentences and its choice name projects, services and accounts only, never an address or a path", () => {
  fc.assert(
    fc.property(anyHost, ({ s, inputs: i }) => {
      const model = connectionsModel(i);
      const by = deciding(given(i));
      const middles = [
        ...model.projects.map((p) => ({ kind: "project" as const, key: p.id })),
        ...(model.entries ?? []).map((e) => ({ kind: "service" as const, key: e.entry })),
        ...model.accounts.map((a) => ({ kind: "account" as const, key: a.name })),
      ];
      const said = middles.flatMap((thing) => {
        const view = choiceView(thing, model, by);
        const each = (view?.rows ?? []).flatMap(({ connection }) =>
          [true, false].map((to) => {
            const { write: _, ...words } = { write: null, ...by.decide(connection, to) };
            return words;
          }),
        );
        return stringsIn([view, each]);
      });
      for (const secret of [HOST, ...Object.values(s)])
        for (const text of said) assert.ok(!text.includes(secret), `${text} holds ${secret}`);
    }),
    params,
  );
});

test("the choice of projects grows as they do: 100 and 1000 projects, each with a list of its own", () => {
  linearOnLongList(
    "the choice of projects",
    "projects",
    { at: [100, 1000], ceilingMs: 20_000 },
    (n) => {
      const i = bigInputs(n);
      return { i, model: connectionsModel(i) };
    },
    ({ i, model }) => {
      const by = deciding(given(i));
      for (const kind of ["service", "account", "project"] as const)
        choiceView({ kind, key: kind === "service" ? "github" : kind === "account" ? "a0" : "p0" }, model, by);
    },
  );
});
