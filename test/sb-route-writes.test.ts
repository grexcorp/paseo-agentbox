import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { MAX_PROJECTS } from "../shared/settings";
import {
  AGENT_SCHEDULE_BOUNDS,
  AGENT_SCHEDULE_DEFAULTS,
  agentScheduleRules,
  approving,
  canAddRoute,
  MAX_APPROVED,
  MAX_LIST,
  removeRoute,
  ROUTE_WRITE_TEXTS,
  NOT_HERE,
  sameProjectAllowed,
  setAgentScheduleRules,
  setRoute,
  setRouteDetails,
  setSameProject,
  settingsSchema,
  unapproving,
  withoutProject,
  type AgentScheduleRules,
  type PairRule,
  type RouteAgent,
  type Settings,
  type MessagesChange,
} from "../shared/switchboard/settings";
import { propertyOptions } from "./property";

/*
 * The Connections tab's writes (task 16), each on any messages document: refused, it gives the same document back with
 * one sentence; else a document that reads back as written, within every cap, changed only in what belongs to the route
 * or project it names, never with a second rule for one route, never losing another project's settings, and a no-op
 * when the document already says so. The seed is fixed; set FC_SEED and FC_RUNS to explore further.
 */

const params = propertyOptions({ seed: 20261214, numRuns: 400 });

/** Project IDs: plain ones, blank, untrimmed, and one past what a record by project keeps. */
const ids = ["a", "b", "c"] as const;
const idArb = fc.constantFrom<string>(...ids, ...ids, "", " a", "p".repeat(129));
const AGENT: RouteAgent = { provider: "claude", model: "opus", mode: "plan" };
const agentArb: fc.Arbitrary<RouteAgent> = fc.oneof(
  fc.constant(AGENT),
  fc.record({
    provider: fc.constantFrom("codex", "claude", "", "a/b"),
    model: fc.constantFrom("gpt", "sonnet", ""),
    mode: fc.constantFrom("plan", "auto", " x"),
  }),
);
const ruleArb = fc.record({
  fromProject: fc.constantFrom<string>(...ids),
  toProject: fc.constantFrom<string>(...ids),
  provider: fc.constantFrom("claude", "", "a/b"),
  model: fc.constantFrom("opus", ""),
  mode: fc.constantFrom("plan", "auto"),
  archiveWhenDone: fc.boolean(),
});
const fullPairs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    fromProject: `f${i}`,
    toProject: "z",
    provider: "claude",
    model: "opus",
    mode: "plan",
  }));
const fullRecord = <T>(value: T) =>
  Object.fromEntries(Array.from({ length: MAX_PROJECTS }, (_, i) => [`full${i}`, value]));
/** Approvals, some with whitespace around them: the same approval as written another way. */
const approvedArb = fc.record({
  provider: fc.constantFrom("claude/opus", "codex/gpt", "bad", " claude/opus", "codex/gpt "),
  mode: fc.constantFrom("plan", "auto", "plan "),
});
const rulesArb = fc.record({
  enabled: fc.boolean(),
  cap: fc.integer({ min: 1, max: 20 }),
  minIntervalMinutes: fc.constantFrom(5, 30, 600),
  maxExpiryDays: fc.integer({ min: 1, max: 90 }),
  // As written, also one approval twice or written another way, as Switchboard's page or another writer could save it.
  allowed: fc.oneof(
    fc.array(approvedArb, { maxLength: 5 }),
    fc.constant(Array.from({ length: MAX_APPROVED }, (_, i) => ({ provider: `p${i}/m`, mode: "plan" }))),
    fc.constant(
      Array.from({ length: MAX_APPROVED }, (_, i) => ({
        provider: `p${i % 2}/m`,
        mode: i % 3 === 0 ? "plan " : "plan",
      })),
    ),
  ),
});

/** Messages documents as written, some at their caps, some turned off, some not setting where the job is (MT6). */
const rawDocArb = fc.record({
  activeIn: fc.constantFrom("not-here", "agent-vault", "agent-vault", null),
  pairs: fc.oneof(
    fc.array(ruleArb, { maxLength: 6 }),
    fc.array(ruleArb, { maxLength: 2 }).map((rules) => [...rules, ...fullPairs(MAX_LIST - rules.length)]),
    fc.array(ruleArb, { maxLength: 2 }).map((rules) => [...rules, ...fullPairs(MAX_LIST - 1 - rules.length)]),
  ),
  allowSameProject: fc.oneof(
    fc.dictionary(fc.constantFrom<string>(...ids), fc.boolean(), { maxKeys: 3 }),
    fc.constant(fullRecord(true)),
  ),
  agentSchedules: fc.oneof(
    fc.dictionary(fc.constantFrom<string>(...ids), rulesArb, { maxKeys: 3 }),
    fc.constant(fullRecord({})),
  ),
});
/** Messages documents as Paseo hands them over: parsed. */
const docArb: fc.Arbitrary<Settings> = rawDocArb.map((doc) => settingsSchema.parse(doc));

/** Whether two approvals are the same as the schema reads them: provider and mode, trimmed. */
const sameApproval = (a: { provider: string; mode: string }, b: { provider: string; mode: string }) =>
  a.provider.trim() === b.provider.trim() && a.mode.trim() === b.mode.trim();

/** A change of a project's rules for schedules set by agents, as the sheet makes them: a field set, an approval added or removed. */
type RulesChange = { name: string; change(rules: AgentScheduleRules): AgentScheduleRules };
const rulesChangeArb: fc.Arbitrary<RulesChange> = fc.oneof(
  fc
    .boolean()
    .map((enabled) => ({ name: `enabled ${enabled}`, change: (r: AgentScheduleRules) => ({ ...r, enabled }) })),
  fc
    .integer({ min: -1, max: 25 })
    .map((cap) => ({ name: `cap ${cap}`, change: (r: AgentScheduleRules) => ({ ...r, cap }) })),
  fc.integer({ min: 0, max: 8 * 24 * 60 }).map((minutes) => ({
    name: `interval ${minutes}`,
    change: (r: AgentScheduleRules) => ({ ...r, minIntervalMinutes: minutes }),
  })),
  fc
    .integer({ min: 0, max: 100 })
    .map((days) => ({ name: `expiry ${days}`, change: (r: AgentScheduleRules) => ({ ...r, maxExpiryDays: days }) })),
  approvedArb.map((entry) => ({
    name: "approve",
    change: (r: AgentScheduleRules) => (r.allowed.some((a) => sameApproval(a, entry)) ? r : approving(entry)(r)),
  })),
  approvedArb.map((entry) => ({
    name: "approve twice",
    change: (r: AgentScheduleRules) => ({ ...r, allowed: [...r.allowed, entry, entry] }),
  })),
  approvedArb.map((entry) => ({ name: "sheet's remove", change: unapproving(entry) })),
  approvedArb.map((entry) => ({
    name: "unapprove",
    change: (r: AgentScheduleRules) => ({
      ...r,
      allowed: r.allowed.filter((a) => a.provider !== entry.provider || a.mode !== entry.mode),
    }),
  })),
);

type Write = { name: string; from: string; to: string; apply(doc: Settings): MessagesChange };
const writeArb: fc.Arbitrary<Write> = fc.oneof(
  fc
    .tuple(idArb, idArb, agentArb)
    .map(([from, to, agent]) => ({ name: "setRoute", from, to, apply: (d: Settings) => setRoute(d, from, to, agent) })),
  fc
    .tuple(idArb, idArb)
    .map(([from, to]) => ({ name: "removeRoute", from, to, apply: (d: Settings) => removeRoute(d, from, to) })),
  fc
    .tuple(
      idArb,
      idArb,
      fc.record(
        {
          provider: fc.constantFrom("codex", "", "a/b"),
          model: fc.constantFrom("gpt", ""),
          mode: fc.constantFrom("auto", ""),
          archiveWhenDone: fc.boolean(),
        },
        { requiredKeys: [] },
      ),
    )
    .map(([from, to, details]) => ({
      name: "setRouteDetails",
      from,
      to,
      apply: (d: Settings) => setRouteDetails(d, from, to, details),
    })),
  fc.tuple(idArb, fc.boolean(), fc.option(agentArb)).map(([id, on, agent]) => ({
    name: `setSameProject ${on}${agent === null ? " without an agent" : ""}`,
    from: id,
    to: id,
    apply: (d: Settings) => setSameProject(d, id, on, agent),
  })),
  fc.tuple(idArb, rulesChangeArb).map(([id, c]) => ({
    name: `setAgentScheduleRules ${c.name}`,
    from: id,
    to: id,
    apply: (d: Settings) => setAgentScheduleRules(d, id, c.change),
  })),
  idArb.map((id) => ({ name: "withoutProject", from: id, to: id, apply: (d: Settings) => withoutProject(d, id) })),
);

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const routeOf = (rule: PairRule) => `${rule.fromProject}>${rule.toProject}`;
const count = (doc: Settings, from: string, to: string) =>
  doc.pairs.filter((r) => r.fromProject === from && r.toProject === to).length;
/**
 * What a write may change: the rules of its route (or every rule touching its project), and only where it is about
 * its project its entries: the switch within it (setSameProject, withoutProject) and its rules for agent schedules
 * (setAgentScheduleRules, withoutProject). A route's write changes no entry.
 */
const others = (doc: Settings, write: Write) => {
  const touches =
    write.name === "withoutProject"
      ? (r: PairRule) => r.fromProject === write.from || r.toProject === write.from
      : (r: PairRule) => r.fromProject === write.from && r.toProject === write.to;
  const drop = <T>(record: Record<string, T>, may: boolean) =>
    may ? Object.fromEntries(Object.entries(record).filter(([id]) => id !== write.from)) : record;
  const kind = (prefix: string) => write.name === prefix || write.name.startsWith(`${prefix} `);
  return {
    ...doc,
    pairs: doc.pairs.filter((r) => !touches(r)),
    allowSameProject: drop(doc.allowSameProject, kind("setSameProject") || kind("withoutProject")),
    agentSchedules: drop(doc.agentSchedules, kind("setAgentScheduleRules") || kind("withoutProject")),
  };
};

test("RW1: every write of the Connections tab is safe on any document: refused, it gives the same document back with one sentence; else one that reads back as written, within every cap, changed only in what belongs to its route or project", () => {
  fc.assert(
    fc.property(docArb, writeArb, (doc, write) => {
      const changed = write.apply(doc);
      if (changed.problem !== null) {
        assert.equal(changed.values, doc, write.name);
        // While the job is not here a code the app words by its phase (MT1); else one sentence.
        if (doc.activeIn === "not-here") assert.equal(changed.problem, NOT_HERE, write.name);
        else assert.match(typeof changed.problem === "string" ? changed.problem : "", /^[A-Z][^\n]*[^.]$/, write.name);
        return;
      }
      assert.notEqual(doc.activeIn, "not-here", write.name);
      // Where the job is stays as it was: a write never sets it (MT6).
      assert.equal(changed.values.activeIn, doc.activeIn, write.name);
      const out = changed.values;
      assert.deepEqual(json(settingsSchema.parse(json(out))), json(out), write.name);
      assert.ok(out.pairs.length <= MAX_LIST, write.name);
      // Never loses or changes another route's rules or another project's entries, and nothing else.
      assert.deepEqual(json(others(out, write)), json(others(doc, write)), write.name);
      // Never a second rule for one route: no route has more rules than before, or one where it had none.
      for (const key of new Set(out.pairs.map(routeOf))) {
        const [from, to] = key.split(">") as [string, string];
        assert.ok(count(out, from, to) <= Math.max(1, count(doc, from, to)), `${write.name} ${key}`);
      }
      // A no-op once the document says so: the same write again gives the same document back.
      const again = write.apply(out);
      assert.equal(again.problem, null, write.name);
      assert.equal(again.values, out, write.name);
    }),
    params,
  );
});

test("RW1: from every document the schema takes, approvals given twice or with whitespace around them too, the sheet's Remove of each approval and its switch off are taken", () => {
  let doubled = 0;
  fc.assert(
    fc.property(rawDocArb, (raw) => {
      const written = { ...raw, activeIn: "agent-vault" as const };
      const doc = settingsSchema.parse(written);
      const writtenRules = written.agentSchedules as Record<
        string,
        { allowed?: Array<{ provider: string; mode: string }> }
      >;
      for (const id of ids) {
        const asWritten = Object.hasOwn(writtenRules, id) ? (writtenRules[id]!.allowed ?? []) : [];
        if (asWritten.some((a, at) => asWritten.findIndex((b) => sameApproval(a, b)) !== at)) doubled++;
        const read = Object.hasOwn(doc.agentSchedules, id) ? doc.agentSchedules[id]!.allowed : [];
        for (const entry of read) {
          const removed = setAgentScheduleRules(doc, id, unapproving(entry));
          assert.equal(removed.problem, null, `remove ${JSON.stringify(entry)} of ${id}`);
          const left = removed.values.agentSchedules[id]!.allowed;
          assert.deepEqual(
            [left.some((a) => sameApproval(a, entry)), left.length],
            [false, read.length - 1],
            `remove ${JSON.stringify(entry)} of ${id}`,
          );
        }
        const off = setAgentScheduleRules(doc, id, (r) => ({ ...r, enabled: false }));
        assert.equal(off.problem, null, `switch off ${id}`);
        assert.equal(agentScheduleRules(off.values, id), null);
      }
    }),
    params,
  );
  assert.ok(doubled > 0, "no document with an approval twice");
});

test("RW2: each write does what it says on a document it can change", () => {
  fc.assert(
    fc.property(docArb, writeArb, (doc, write) => {
      const { values: out, problem } = write.apply(doc);
      if (problem !== null) return;
      const { from, to } = write;
      if (write.name === "setRoute") assert.ok(count(out, from, to) >= 1);
      if (write.name === "removeRoute") assert.equal(count(out, from, to), 0);
      if (write.name === "setSameProject true") assert.ok(sameProjectAllowed(out, from) && count(out, from, from) >= 1);
      if (write.name === "setSameProject false")
        assert.ok(!Object.hasOwn(out.allowSameProject, from) && count(out, from, from) === 0);
      if (write.name === "setRouteDetails") assert.equal(count(out, from, to), 1);
      if (write.name === "withoutProject") {
        assert.ok(out.pairs.every((r) => r.fromProject !== from && r.toProject !== from));
        assert.ok(!Object.hasOwn(out.allowSameProject, from) && !Object.hasOwn(out.agentSchedules, from));
      }
      if (write.name.startsWith("setAgentScheduleRules")) {
        const rules = Object.hasOwn(out.agentSchedules, from) ? out.agentSchedules[from]! : AGENT_SCHEDULE_DEFAULTS;
        assert.ok(rules.allowed.length <= MAX_APPROVED);
        assert.equal(new Set(rules.allowed.map((a) => `${a.provider}|${a.mode}`)).size, rules.allowed.length);
        for (const [key, { min, max }] of Object.entries(AGENT_SCHEDULE_BOUNDS)) {
          const value = rules[key as keyof typeof AGENT_SCHEDULE_BOUNDS];
          assert.ok(value >= min && value <= max, key);
        }
      }
    }),
    params,
  );
});

const ON = settingsSchema.parse({ activeIn: "agent-vault", stage2Enabled: true });
const rule = (fromProject: string, toProject: string, over: Partial<PairRule> = {}): PairRule => ({
  fromProject,
  toProject,
  ...AGENT,
  archiveWhenDone: false,
  ...over,
});

test("setRoute adds one rule starting the agent given, keeps a route already set as it is, and refuses past the cap, an incomplete agent or an ID it can't keep", () => {
  assert.deepEqual(setRoute(ON, "a", "b", AGENT), { values: { ...ON, pairs: [rule("a", "b")] }, problem: null });
  const set = { ...ON, pairs: [rule("a", "b", { model: "sonnet" })] };
  assert.equal(setRoute(set, "a", "b", AGENT).values, set);
  assert.deepEqual(setRoute(ON, "a", "b", { ...AGENT, model: "" }), {
    values: ON,
    problem: ROUTE_WRITE_TEXTS.incomplete,
  });
  assert.deepEqual(setRoute(ON, "a", "b", { ...AGENT, provider: "claude/opus" }), {
    values: ON,
    problem: ROUTE_WRITE_TEXTS.incomplete,
  });
  assert.deepEqual(setRoute(ON, "", "b", AGENT), { values: ON, problem: ROUTE_WRITE_TEXTS.badProject });
  const full = { ...ON, pairs: fullPairs(MAX_LIST).map((r) => ({ ...r, archiveWhenDone: false })) };
  assert.equal(canAddRoute(full), false);
  assert.equal(canAddRoute(ON), true);
  assert.deepEqual(setRoute(full, "a", "b", AGENT), { values: full, problem: ROUTE_WRITE_TEXTS.full });
  const away = { ...ON, activeIn: "not-here" as const };
  assert.deepEqual(setRoute(away, "a", "b", AGENT), { values: away, problem: NOT_HERE });
});

test("removeRoute removes every rule of the route, a doubled one too; setRouteDetails changes the one rule of a route and refuses a doubled or gone one", () => {
  const doubled = { ...ON, pairs: [rule("a", "b"), rule("b", "a"), rule("a", "b", { model: "sonnet" })] };
  assert.deepEqual(removeRoute(doubled, "a", "b").values.pairs, [rule("b", "a")]);
  assert.deepEqual(setRouteDetails(doubled, "a", "b", { archiveWhenDone: true }), {
    values: doubled,
    problem: ROUTE_WRITE_TEXTS.twoRules,
  });
  assert.deepEqual(setRouteDetails(ON, "a", "b", { archiveWhenDone: true }), {
    values: ON,
    problem: ROUTE_WRITE_TEXTS.noRoute,
  });
  const one = { ...ON, pairs: [rule("a", "b"), rule("b", "a")] };
  assert.deepEqual(
    setRouteDetails(one, "b", "a", { provider: "codex", model: "gpt", archiveWhenDone: true }).values.pairs,
    [rule("a", "b"), rule("b", "a", { provider: "codex", model: "gpt", archiveWhenDone: true })],
  );
  assert.deepEqual(setRouteDetails(one, "a", "b", { model: "" }), {
    values: one,
    problem: ROUTE_WRITE_TEXTS.incomplete,
  });
});

test("setSameProject: on sets the switch and, without one, the rule within the project; off clears both, so no route within it is left that can't work", () => {
  const on = setSameProject(ON, "a", true, AGENT).values;
  assert.deepEqual([on.allowSameProject, on.pairs], [{ a: true }, [rule("a", "a")]]);
  const kept = { ...ON, pairs: [rule("a", "a", { model: "haiku", archiveWhenDone: true })] };
  assert.deepEqual(setSameProject(kept, "a", true, AGENT).values.pairs, kept.pairs);
  const off = setSameProject({ ...on, pairs: [...on.pairs, rule("a", "b")] }, "a", false, AGENT).values;
  assert.deepEqual([off.allowSameProject, off.pairs], [{}, [rule("a", "b")]]);
});

test("setAgentScheduleRules changes the project's rules as saved, writes no entry for the defaults, and refuses a limit out of range, an approval twice or past the cap", () => {
  const on = setAgentScheduleRules(ON, "a", (r) => ({ ...r, enabled: true })).values;
  assert.deepEqual(on.agentSchedules, { a: { ...AGENT_SCHEDULE_DEFAULTS, enabled: true } });
  assert.equal(setAgentScheduleRules(ON, "a", (r) => ({ ...r, enabled: false })).values, ON);
  assert.deepEqual(
    setAgentScheduleRules(ON, "a", (r) => ({ ...r, cap: 21 })),
    { values: ON, problem: ROUTE_WRITE_TEXTS.bounds },
  );
  const entry = { provider: "claude/opus", mode: "plan" };
  assert.deepEqual(
    setAgentScheduleRules(ON, "a", (r) => ({ ...r, allowed: [entry, entry] })),
    { values: ON, problem: ROUTE_WRITE_TEXTS.approvedTwice },
  );
  const many = Array.from({ length: MAX_APPROVED + 1 }, (_, i) => ({ provider: `p${i}/m`, mode: "plan" }));
  assert.deepEqual(
    setAgentScheduleRules(ON, "a", (r) => ({ ...r, allowed: many })),
    { values: ON, problem: ROUTE_WRITE_TEXTS.approvedFull },
  );
  const full = settingsSchema.parse({ ...ON, agentSchedules: fullRecord({}) });
  assert.deepEqual(
    setAgentScheduleRules(full, "a", (r) => ({ ...r, enabled: true })),
    { values: full, problem: ROUTE_WRITE_TEXTS.projectsFull },
  );
});

test("RW1: the write refuses only an approval the change adds twice: one written with whitespace around it is the same, and rules holding one twice can still be changed and are saved with it once", () => {
  const A = { provider: "claude/opus", mode: "plan" };
  const B = { provider: "codex/gpt", mode: "auto" };
  const C = { provider: "claude/sonnet", mode: "plan" };
  const listed = { ...ON, agentSchedules: { a: { ...AGENT_SCHEDULE_DEFAULTS, enabled: true, allowed: [A] } } };
  // T-1: the same approval with whitespace around it is already approved, as the schema reads it.
  assert.deepEqual(setAgentScheduleRules(listed, "a", approving({ provider: " claude/opus", mode: "plan " })), {
    values: listed,
    problem: ROUTE_WRITE_TEXTS.approvedTwice,
  });
  assert.deepEqual(
    setAgentScheduleRules(listed, "a", (r) => ({
      ...r,
      allowed: [...r.allowed, { provider: "claude/opus ", mode: "plan" }],
    })),
    {
      values: listed,
      problem: ROUTE_WRITE_TEXTS.approvedTwice,
    },
  );
  // Rules that hold A and B twice each, as a value that no schema read may: each change that adds no copy is taken.
  const held: Settings = {
    ...ON,
    agentSchedules: {
      a: { ...AGENT_SCHEDULE_DEFAULTS, enabled: true, allowed: [A, A, B, { provider: " codex/gpt", mode: "auto" }] },
    },
  };
  assert.deepEqual(setAgentScheduleRules(held, "a", unapproving(A)).values.agentSchedules.a, {
    ...AGENT_SCHEDULE_DEFAULTS,
    enabled: true,
    allowed: [B],
  });
  assert.deepEqual(setAgentScheduleRules(held, "a", (r) => ({ ...r, enabled: false })).values.agentSchedules.a, {
    ...AGENT_SCHEDULE_DEFAULTS,
    allowed: [A, B],
  });
  assert.deepEqual(setAgentScheduleRules(held, "a", (r) => ({ ...r, cap: 5 })).values.agentSchedules.a, {
    ...AGENT_SCHEDULE_DEFAULTS,
    enabled: true,
    cap: 5,
    allowed: [A, B],
  });
  assert.deepEqual(setAgentScheduleRules(held, "a", approving(C)).values.agentSchedules.a, {
    ...AGENT_SCHEDULE_DEFAULTS,
    enabled: true,
    allowed: [A, B, C],
  });
  // A third copy is one the change adds.
  assert.deepEqual(setAgentScheduleRules(held, "a", approving(A)), {
    values: held,
    problem: ROUTE_WRITE_TEXTS.approvedTwice,
  });
});

test("withoutProject removes the project's routes from and to it, its switch within it and its rules for agent schedules, in one save, and nothing else", () => {
  const doc = {
    ...ON,
    allowSameProject: { a: true, gone: true },
    pairs: [rule("a", "b"), rule("gone", "a"), rule("b", "gone"), rule("a", "c"), rule("a", "a"), rule("c", "a")],
    agentSchedules: { a: { ...AGENT_SCHEDULE_DEFAULTS, enabled: true }, gone: AGENT_SCHEDULE_DEFAULTS },
  };
  assert.deepEqual(withoutProject(doc, "gone").values, {
    ...doc,
    allowSameProject: { a: true },
    pairs: [rule("a", "b"), rule("a", "c"), rule("a", "a"), rule("c", "a")],
    agentSchedules: { a: { ...AGENT_SCHEDULE_DEFAULTS, enabled: true } },
  });
});
