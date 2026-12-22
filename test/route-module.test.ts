// The route module (client/sb-routes.ts, `routes`): the one reader of a route's inputs, tested at its interface with
// every load state of every input, and every surface that shows a route (the Messages checklist and tile, the
// Connections tiles, list, More, map and sheet) showing for each route the module's word and tone and counting the
// same routes (docs/classes/state-per-surface.md).
import type { JobRead } from "../client/sb-job-reads";
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import type { TabProject } from "../client/boxes-view";
import { connectionsModel, type Inputs } from "../client/connections-model";
import { connectionsView, moreView } from "../client/connections-list";
import { START } from "../client/connections-state";
import { mapView } from "../client/connections-map";
import { sheetView } from "../client/connections-sheet-view";
import type { Known } from "../client/known";
import { checklist, messagesTile, type MessagesReads } from "../client/sb-messages-view";
import { routes, type ListenerStatus, type RouteInputs, type RouteState } from "../client/sb-routes";
import { settingsSchema as vaultSchema, type Settings as VaultSettings } from "../shared/settings";
import type { JobStatus, PairNotes } from "../shared/switchboard/rpc";
import { settingsSchema, type PairRule, type Settings } from "../shared/switchboard/settings";
import { inputs } from "./connections.fixtures";
import { propertyOptions } from "./property";

/** The random tests' seed and runs (docs/invariants.md, "Other seeds and replaying a failure"). */
const params = propertyOptions({ seed: 20261219, numRuns: 300 });

const read = <T>(value: T): Known<T> => ({ state: "read", value });

const RULE: PairRule = {
  fromProject: "prj_web",
  toProject: "prj_docs",
  provider: "claude",
  model: "opus",
  mode: "plan",
  archiveWhenDone: false,
};
const LISTENING: ListenerStatus = {
  state: "listening",
  address: "192.0.2.10",
  port: 8787,
  text: "Listening on 192.0.2.10:8787",
};
/** The messages document with the job here, messages on, the listener set, one route and a messages service. */
const ON: Settings = {
  ...settingsSchema.parse({}),
  activeIn: "agentbox",
  stage2Enabled: true,
  listenAddress: LISTENING.address,
  listenPort: LISTENING.port,
  pairs: [RULE],
  messagesService: "messages",
};
const noted = (rule: PairRule, texts: readonly string[]): PairNotes[number] => ({
  rule: {
    fromProject: rule.fromProject,
    toProject: rule.toProject,
    provider: rule.provider,
    model: rule.model,
    mode: rule.mode,
  },
  notes: texts.map((text) => ({ kind: "to-unlisted" as const, text })),
});
/** Every input read, the route working: both its projects have the messages service. */
const INPUTS: RouteInputs = {
  messages: ON,
  jobStatus: read({ state: "active" }),
  listener: read(LISTENING),
  notes: read([noted(RULE, [])]),
  vault: read(vaultSchema.parse({ defaultServices: ["messages"] })),
};
/** The one route's state under `patch`. */
function stateOf(patch: Partial<RouteInputs> = {}): RouteState {
  const all = routes({ ...INPUTS, ...patch });
  assert.equal(all.length, 1);
  return all[0]!.state;
}
const checking = (unread: string) => ({ tone: "muted", word: "Checking", key: "checking", reason: null, unread });
const unknown = (unread: string) => ({ tone: "muted", word: "Unknown", key: "unknown", reason: null, unread });
const notWorking = (reason: string) => ({ tone: "warning", word: "Not working", key: "not-working", reason });

test("the route module gives every route of the document once, keyed FROM>TO by its first rule, a rule without a project none", () => {
  const mail: PairRule = { ...RULE, toProject: "prj_mail" };
  const blank: PairRule = { ...RULE, fromProject: "" };
  const all = routes({ ...INPUTS, messages: { ...ON, pairs: [RULE, mail, { ...mail, model: "fable" }, blank] } });
  assert.deepEqual(
    all.map((r) => [r.key, r.rule, r.state.word]),
    [
      ["prj_web>prj_docs", RULE, "Working"],
      ["prj_web>prj_mail", mail, "Not working"],
    ],
  );
  assert.equal(all[1]!.state.reason, "This route has more than one rule, so none applies; remove one.");
  assert.deepEqual(routes({ ...INPUTS, messages: { ...ON, pairs: [] } }), []);
});

test("the route module decides a route from the document: messages on, its one complete rule, messages within a project allowed", () => {
  assert.deepEqual(stateOf(), { tone: "success", word: "Working", key: "working", reason: null });
  assert.deepEqual(stateOf({ messages: { ...ON, stage2Enabled: false } }), {
    tone: "muted",
    word: "Off",
    key: "off",
    reason: "Messages are off. Turn them on in the Messages tab.",
  });
  const incomplete = { ...RULE, provider: "" };
  assert.deepEqual(
    stateOf({ messages: { ...ON, pairs: [incomplete] } }),
    notWorking("The rule of this route is incomplete."),
  );
  const within = { ...RULE, toProject: RULE.fromProject };
  assert.deepEqual(
    stateOf({ messages: { ...ON, pairs: [within] }, notes: read([noted(within, [])]) }),
    notWorking("Messages within the project are turned off."),
  );
  assert.deepEqual(
    stateOf({
      messages: { ...ON, pairs: [within], allowSameProject: { [RULE.fromProject]: true } },
      notes: read([noted(within, [])]),
    }).word,
    "Working",
  );
});

test("the route module with the job status reading, failed and read: while the document gives the job elsewhere every route says the phase's word, while it gives it here the route decides itself", () => {
  const away = { ...ON, activeIn: "not-here" as const };
  assert.deepEqual(stateOf({ messages: away, jobStatus: { state: "reading" } }), checking("jobStatus"));
  assert.deepEqual(stateOf({ messages: away, jobStatus: { state: "failed" } }), unknown("jobStatus"));
  assert.deepEqual(stateOf({ messages: away, jobStatus: read({ state: "inactive" }) }), {
    tone: "muted",
    word: "Off",
    key: "off",
    reason: "This job is off.",
  });
  // The job's word comes first, messages on or off.
  assert.equal(
    stateOf({ messages: { ...away, stage2Enabled: false }, jobStatus: { state: "failed" } }).word,
    "Unknown",
  );
  for (const jobStatus of [{ state: "reading" }, { state: "failed" }, read({ state: "active" })] as Known<JobRead>[])
    assert.equal(stateOf({ jobStatus }).word, "Working", jobStatus.state);
});

test("the route module with the listener reading, failed and read: Checking, Unknown, and by how its answer fits the document", () => {
  assert.deepEqual(stateOf({ listener: { state: "reading" } }), checking("listener"));
  assert.deepEqual(stateOf({ listener: { state: "failed" } }), unknown("listener"));
  assert.equal(stateOf({ listener: read(LISTENING) }).word, "Working");
  // Off while the document has messages on: an answer from before the part applied it (MT2).
  assert.deepEqual(stateOf({ listener: read({ state: "off", text: "Off" }) }), checking("listener"));
  assert.deepEqual(stateOf({ listener: read({ ...LISTENING, port: 9999 }) }), checking("listener"));
  assert.deepEqual(
    stateOf({ listener: read({ state: "not-listening", reason: "bind-failed", code: "EACCES", text: "" }) }),
    notWorking("Messages aren't received now."),
  );
});

test("the route module with the notes reading, failed and read: Checking, Unknown, the first note of the route's rule", () => {
  assert.deepEqual(stateOf({ notes: { state: "reading" } }), checking("notes"));
  assert.deepEqual(stateOf({ notes: { state: "failed" } }), unknown("notes"));
  const note = "Paseo no longer lists the receiving project.";
  assert.deepEqual(stateOf({ notes: read([noted(RULE, [note, "second"]), noted(RULE, ["later"])]) }), notWorking(note));
  // A note on another rule is not this route's.
  assert.equal(stateOf({ notes: read([noted({ ...RULE, model: "fable" }, [note])]) }).word, "Working");
});

test("the route module with the Agent Vault document reading, failed and read: Checking, Unknown, a project without the messages service by its name; not needed without a messages service", () => {
  assert.deepEqual(stateOf({ vault: { state: "reading" } }), checking("services"));
  assert.deepEqual(stateOf({ vault: { state: "failed" } }), unknown("services"));
  const lacking = read(
    vaultSchema.parse({ defaultServices: [], assignments: { prj_web: ["github"], prj_docs: ["messages"] } }),
  );
  assert.deepEqual(
    stateOf({ vault: lacking }),
    notWorking("prj_web doesn't have the messages service, so its agents can't send or answer messages."),
  );
  assert.deepEqual(
    stateOf({ vault: lacking, nameOf: (id) => (id === "prj_web" ? "web" : id) }),
    notWorking("web doesn't have the messages service, so its agents can't send or answer messages."),
  );
  // A bundle may hold the service: not lacking.
  const bundled = read(
    vaultSchema.parse({ defaultServices: [], assignments: { prj_web: ["bundle:tools"], prj_docs: ["messages"] } }),
  );
  assert.equal(stateOf({ vault: bundled }).word, "Working");
  for (const vault of [{ state: "reading" }, { state: "failed" }] as const)
    assert.equal(stateOf({ messages: { ...ON, messagesService: null }, vault }).word, "Working", vault.state);
});

test("the route module names the first read a route waits for or lacks, in the order listener, notes, Agent Vault document", () => {
  assert.deepEqual(stateOf({ listener: { state: "failed" }, vault: { state: "failed" } }), unknown("listener"));
  assert.deepEqual(stateOf({ notes: { state: "failed" }, vault: { state: "failed" } }), unknown("notes"));
  // Still read comes before not readable.
  assert.deepEqual(stateOf({ notes: { state: "reading" }, vault: { state: "failed" } }), checking("notes"));
  assert.deepEqual(stateOf({ listener: { state: "failed" }, vault: { state: "reading" } }), checking("services"));
});

// ---- every surface that shows a route ----------------------------------------------------------------------------

const PROJECTS: TabProject[] = [
  { id: "prj_web", rootPath: "/srv/web", title: "web" },
  { id: "prj_docs", rootPath: "/srv/docs", title: "docs" },
  { id: "prj_mail", rootPath: "", title: "mail" },
];
/** The listed projects, one Paseo no longer lists, and none. */
const ENDS = ["prj_web", "prj_docs", "prj_mail", "prj_gone", ""];
const anyRule = fc.record({
  fromProject: fc.constantFrom(...ENDS),
  toProject: fc.constantFrom(...ENDS),
  provider: fc.constant("claude"),
  model: fc.constantFrom("opus", "fable", ""),
  mode: fc.constant("plan"),
  archiveWhenDone: fc.constant(false),
});
const anyDocument = fc
  .record({
    activeIn: fc.constantFrom("agentbox", "not-here", null),
    stage2Enabled: fc.boolean(),
    messagesService: fc.constantFrom(null, "messages"),
    within: fc.subarray(["prj_web", "prj_docs"]),
    pairs: fc.array(anyRule, { maxLength: 6 }),
  })
  .map(({ activeIn, stage2Enabled, messagesService, within, pairs }): Settings => ({
    ...ON,
    activeIn,
    stage2Enabled,
    messagesService,
    allowSameProject: Object.fromEntries(within.map((id) => [id, true])),
    pairs,
  }));
const anyJobStatus = fc.constantFrom<Known<JobRead>>(
  read({ state: "active" }),
  read({ state: "inactive" }),
  read({ state: "starting" }),
  { state: "reading" },
  { state: "failed" },
);
const anyListener = fc.constantFrom<Known<ListenerStatus>>(
  read(LISTENING),
  read({ state: "off", text: "Off" }),
  read({ state: "not-listening", reason: "bind-failed", code: "EACCES", text: "" }),
  { state: "reading" },
  { state: "failed" },
);
const anyNotes = (pairs: readonly PairRule[]): fc.Arbitrary<Known<PairNotes>> =>
  fc.oneof(
    fc.constantFrom<Known<PairNotes>>({ state: "reading" }, { state: "failed" }),
    fc
      .array(fc.boolean(), { minLength: pairs.length, maxLength: pairs.length })
      .map((has) =>
        read(pairs.map((rule, i) => noted(rule, has[i] ? ["Paseo no longer lists the receiving project."] : []))),
      ),
  );
const entries = fc.subarray(["github", "messages", "bundle:tools"]);
const anyVault = fc.oneof(
  fc.constantFrom<Known<VaultSettings>>({ state: "reading" }, { state: "failed" }),
  fc
    .record({ prj_web: entries, prj_docs: entries, prj_mail: entries })
    .map((assignments) => read(vaultSchema.parse({ defaultServices: [], assignments }))),
);
const anyHost = anyDocument.chain((messages) =>
  fc.record({
    messages: fc.constant(messages),
    jobStatus: anyJobStatus,
    listener: anyListener,
    notes: anyNotes(messages.pairs),
    vault: anyVault,
  }),
);

/** A state's pill: what every surface shows of it. */
const pill = (s: { tone: string; word: string }) => `${s.word}/${s.tone}`;
/** The checklist's state for the routes' words, as it says them all in one item. */
function checkedAs(states: readonly RouteState[]): string {
  if (states.every((s) => s.word === "Working")) return "done";
  if (states.some((s) => s.word === "Checking")) return "checking";
  if (states.some((s) => s.word === "Unknown")) return "unknown";
  return "todo";
}

test("one state per route on every surface: for any document, job status, listener, notes and Agent Vault document, the Messages checklist and tile, the Connections tiles, list, More, map and sheet show each route with the route module's word and tone and count the same routes", () => {
  fc.assert(
    fc.property(anyHost, (host) => {
      const given = routes(host);
      const byKey = new Map(given.map((r) => [r.key, pill(r.state)]));

      // Connections: the model, the tile, the list by routes, More of every project, the map and the sheet.
      const model = connectionsModel(
        inputs({ projects: PROJECTS, ...host, messages: read(host.messages) } satisfies Partial<Inputs>),
      );
      assert.deepEqual(new Map(model.routes!.map((r) => [r.key, pill(r.state)])), byKey, "the model");
      const list = connectionsView(model, { ...START, pivot: "routes" });
      assert.equal(list.tiles.find((t) => t.pivot === "routes")!.count, given.length, "the routes tile");
      const rows = list.sections.flatMap((s) => s.rows).filter((r) => r.kind === "route");
      assert.deepEqual(new Map(rows.map((r) => [r.id, pill(r.pill)])), byKey, "the list by routes");
      for (const p of model.projects) {
        for (const line of moreView(p, model).routes) {
          if (line.pill === null) continue;
          const key =
            line.key === "within"
              ? `${p.id}>${p.id}`
              : line.key.startsWith("to:")
                ? `${p.id}>${line.key.slice(3)}`
                : `${line.key.slice(5)}>${p.id}`;
          assert.equal(pill(line.pill), byKey.get(key), `More of ${p.id}: ${line.key}`);
        }
      }
      const map = mapView(model, null);
      const drawn = map.edges.filter((e) => e.kind === "route");
      for (const e of drawn) {
        const key = `${e.from.slice("project:".length)}>${e.to.slice("project:".length)}`;
        assert.equal(byKey.get(key)?.split("/")[1], e.route!.tone, `the map's line ${key}`);
      }
      const between = given.filter(
        (r) =>
          r.rule.fromProject !== r.rule.toProject &&
          [r.rule.fromProject, r.rule.toProject].every((id) => PROJECTS.some((p) => p.id === id)),
      );
      assert.equal(drawn.length, between.length, "the map draws every route between listed projects");
      for (const node of map.columns.find((c) => c.key === "projects")!.nodes) {
        const within = byKey.get(`${node.key}>${node.key}`);
        assert.equal(node.within === null ? undefined : pill(node.within), within, `the map's node ${node.key}`);
      }
      for (const p of PROJECTS.filter((p) => p.rootPath !== "")) {
        const sheet = sheetView({
          projectId: p.id,
          projects: PROJECTS,
          messages: host.messages,
          vault: host.vault,
          routes: model.routes!,
          jobStatus: host.jobStatus,
          lists: { state: "reading" },
          listsLatest: { state: "reading" },
          schedules: { state: "reading" },
          settled: { lists: { state: "reading" }, schedules: { state: "reading" } },
          instructions: { state: "reading" },
          catalog: { state: "reading" },
        });
        for (const tick of sheet.ticks)
          assert.equal(
            tick.pill === null ? undefined : pill(tick.pill),
            byKey.get(`${p.id}>${tick.id}`),
            `the sheet of ${p.id}: ${tick.id}`,
          );
      }

      // Messages: the checklist's routes item and the tile, which count the routes and say them in one word.
      const reads: MessagesReads = {
        status: host.jobStatus,
        listener: host.listener,
        token: read({ set: true, usable: true }),
        notes: host.notes,
        services: read(["messages"]),
        vault: host.vault,
      };
      const item = checklist(host.messages, reads).find((i) => i.step === "routes")!;
      const working = given.filter((r) => r.state.word === "Working").length;
      if (item.state !== "waiting" && given.length > 0) {
        const states = given.map((r) => r.state);
        assert.equal(item.state, checkedAs(states), "the checklist");
        if (item.state === "done")
          assert.equal(item.hint, working === 1 ? "1 route works." : `${working} routes work.`);
        if (item.state === "todo") assert.equal(item.hint, `${working} of ${given.length} routes work.`);
      }
      const tile = messagesTile(host.messages, { ...reads, threads: read([]) });
      if (tile.pill === "Working" || tile.pill === "Needs a look") {
        const said = working === given.length ? `${given.length} route` : `${working} of ${given.length} routes work`;
        assert.ok(tile.line.startsWith(said), `the tile: ${tile.line}`);
        assert.equal(tile.pill === "Working", working === given.length, "the tile's pill");
      }
    }),
    params,
  );
});
