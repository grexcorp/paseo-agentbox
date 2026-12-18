// A route's state at the cap of routes: its rule and notes found through maps made once per view, not a walk over all
// rules and notes per route, in both tabs that show routes, and the maps deciding exactly as the walk did
// (CONTRIBUTING.md, "More than linear work on text or lists from outside"; invariant MT7).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { connectionsModel } from "../client/connections-model";
import { checklist, messagesTile, routeStates, type MessagesReads } from "../client/sb-messages-view";
import { notesIndex, notesOf, routeState, type RouteServices } from "../client/sb-routes";
import type { Known } from "../client/sb-phase";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { pairNotesRpc, type PairNotes } from "../shared/switchboard/rpc";
import { fitsAsProvider } from "../shared/paseo-values";
import {
  MAX_LIST,
  PairIndex,
  pairRule,
  sameProjectAllowed,
  settingsSchema as messagesSchema,
  type PairRule,
  type Settings,
} from "../shared/switchboard/settings";
import { inputs, LISTENING, read, JOB_ACTIVE } from "./connections.fixtures";
import { underOnLongList } from "./linear-cost";
import { propertyOptions } from "./property";

/**
 * Rules at their cap, each incomplete, so each route's rule is looked for twice (whether it allows its route, and
 * whether it is one of two). One call at the cap takes about a millisecond with the maps, too short to time against a
 * fixed budget on a busy machine, so each timed call runs the work `RULE_RUNS` times. The budgets in milliseconds are
 * about midway (by ratio) between the walk and the maps, measured on a quiet machine after the runs on the notes below,
 * for the ten runs: `routeStates` and the checklist about 10 ms with the maps against 67 to 95 with the walk, the
 * overview's tile (which reads the routes twice) about 15 to 18 against 93 to 118, the Connections model about 13 to
 * 16 against 50 to 69.
 */
const RULE_RUNS = 10;
const RULES_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_LIST, 25]];
const TILE_RULES_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_LIST, 40]];
const MODEL_RULES_AT_CAP: ReadonlyArray<[number, number]> = [[MAX_LIST, 28]];

/**
 * The server's notes, a list the RPC's schema does not cap, grown far past the rules at their cap, with the budgets
 * in milliseconds. Measured on a quiet machine at 50,000: `routeStates`, the checklist and the Connections model
 * about 30 ms with the maps against 400 to 530 with the walk, the overview's tile about 55 against 750 to 820.
 */
const NOTES: ReadonlyArray<[number, number]> = [
  [5_000, 20],
  [50_000, 120],
];
const TILE_NOTES: ReadonlyArray<[number, number]> = [
  [5_000, 40],
  [50_000, 240],
];

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/**
 * A messages document of `MAX_LIST` rules, each from one project to the next: every route working, or with
 * `incomplete` each rule without its model, so none allows its route.
 */
function messages(incomplete: boolean): Settings {
  return messagesSchema.parse({
    activeIn: "agent-vault",
    stage2Enabled: true,
    listenAddress: LISTENING.state === "listening" ? LISTENING.address : "",
    listenPort: LISTENING.state === "listening" ? LISTENING.port : null,
    messagesService: "messages",
    pairs: range(MAX_LIST).map((i) => ({
      fromProject: `p${i}`,
      toProject: `p${i + 1}`,
      provider: "claude",
      model: incomplete ? "" : "fable",
      mode: "plan",
    })),
  });
}

/**
 * The server's notes, `n` entries at least: first on rules the document does not hold, then one on each rule of
 * `values`, none with a note, so every route works and a walk reads the whole list per route.
 */
const notesFor = (values: Settings, n = 0): PairNotes =>
  pairNotesRpc.output.parse({
    rules: [
      ...range(Math.max(0, n - values.pairs.length)).map((i) => ({
        rule: { fromProject: `q${i}`, toProject: `q${i + 1}`, provider: "claude", model: "fable", mode: "plan" },
        notes: [],
      })),
      ...values.pairs.map(({ fromProject, toProject, provider, model, mode }) => ({
        rule: { fromProject, toProject, provider, model, mode },
        notes: [],
      })),
    ],
  }).rules;

/**
 * Every project with the messages service and nothing else: entries at their cap make each route sort its projects'
 * entries (`lacksService`), work bounded by `MAX_ENTRIES` per route that would hide the walk over the rules.
 */
const VAULT = vaultSchema.parse({ defaultServices: ["messages"] });

/** The Messages tab's reads for `values` with `notes` entries of the server's notes, each read and every route able to work. */
function messagesInputs(values: Settings, notes = 0): { values: Settings; reads: MessagesReads } {
  return {
    values,
    reads: {
      status: JOB_ACTIVE,
      listener: read(LISTENING),
      token: read({ set: true, usable: true }),
      notes: read(notesFor(values, notes)),
      services: read(["messages"]),
      vault: read(VAULT),
    },
  };
}

/**
 * The Connections tab's inputs for `values` on the example host: the routes' projects are not among its projects, so
 * the model's work on its projects does not hide the work on the routes; each route still has its state.
 */
function connectionsInputs(values: Settings, notes = 0) {
  return inputs({ vault: VAULT, messages: values, notes: read(notesFor(values, notes)), listener: read(LISTENING) });
}

/**
 * The two loads of each surface: the server's notes grown past the rules, then the rules at their cap, each
 * incomplete, the work `RULE_RUNS` times per timed call (timed second, so the work is no longer run for the first
 * time there).
 */
function underBoth<T>(
  name: string,
  budgets: { notes: ReadonlyArray<[number, number]>; rules: ReadonlyArray<[number, number]> },
  make: (values: Settings, notes: number) => T,
  work: (made: T) => unknown,
): void {
  underOnLongList(
    `${name}, every route working`,
    "notes from the server",
    budgets.notes,
    (n) => make(messages(false), n),
    work,
  );
  underOnLongList(
    `${name}, every rule incomplete, ${RULE_RUNS} times`,
    "rules",
    budgets.rules,
    () => make(messages(true), 0),
    (made) => {
      for (let i = 0; i < RULE_RUNS; i++) work(made);
    },
  );
}

test("MT7: routeStates is made in a fixed budget with the server's notes far past the rules, and with the rules at MAX_LIST, each incomplete", () => {
  underBoth("routeStates", { notes: NOTES, rules: RULES_AT_CAP }, messagesInputs, ({ values, reads }) =>
    routeStates(values, reads),
  );
});

test("MT7: the checklist is made in a fixed budget with the server's notes far past the rules, and with the rules at MAX_LIST, each incomplete", () => {
  underBoth("checklist", { notes: NOTES, rules: RULES_AT_CAP }, messagesInputs, ({ values, reads }) =>
    checklist(values, reads),
  );
});

test("MT7: the overview's messages tile is made in a fixed budget with the server's notes far past the rules, and with the rules at MAX_LIST, each incomplete", () => {
  underBoth("messagesTile", { notes: TILE_NOTES, rules: TILE_RULES_AT_CAP }, messagesInputs, ({ values, reads }) =>
    messagesTile(values, { ...reads, threads: read([]) }),
  );
});

test("MT7: the Connections model's routes are made in a fixed budget with the server's notes far past the rules, and with the rules at MAX_LIST, each incomplete", () => {
  underBoth("connectionsModel", { notes: NOTES, rules: MODEL_RULES_AT_CAP }, connectionsInputs, connectionsModel);
});

// ---- The maps decide as the walk did ---------------------------------------------------------------------------

/** The walk the maps replace: `pairRule` over every rule of the document, as it was written before them. */
function walkedPairRule(settings: Settings, fromProject: string, toProject: string): PairRule | null {
  if (fromProject === "" || toProject === "") return null;
  if (fromProject === toProject && !sameProjectAllowed(settings, fromProject)) return null;
  const rules = settings.pairs.filter((rule) => rule.fromProject === fromProject && rule.toProject === toProject);
  if (rules.length !== 1) return null;
  const rule = rules[0]!;
  if (rule.provider === "" || !fitsAsProvider(rule.provider) || rule.model === "" || rule.mode === "") return null;
  return rule;
}

/** The walk the notes map replaces: the first entry of the server's notes with the rule's fields. */
function walkedNotesOf(notes: Known<PairNotes>, rule: PairRule): Known<readonly string[]> {
  if (notes.state !== "read") return notes;
  const checked = notes.value.find(
    ({ rule: r }) =>
      r.fromProject === rule.fromProject &&
      r.toProject === rule.toProject &&
      r.provider === rule.provider &&
      r.model === rule.model &&
      r.mode === rule.mode,
  );
  return { state: "read", value: checked?.notes.map((note) => note.text) ?? [] };
}

/** Few projects and values, so rules share pairs and fields often: doubled, empty, with a slash, within one project. */
const PROJECTS = ["a", "b", "c", ""];
const anyRule = fc.record({
  fromProject: fc.constantFrom(...PROJECTS),
  toProject: fc.constantFrom(...PROJECTS),
  provider: fc.constantFrom("claude", "", "codex/x"),
  model: fc.constantFrom("fable", "opus", ""),
  mode: fc.constantFrom("plan", ""),
  archiveWhenDone: fc.boolean(),
});
const anySettings = fc
  .record({ pairs: fc.array(anyRule, { maxLength: 12 }), within: fc.subarray(PROJECTS), stage2Enabled: fc.boolean() })
  .map(({ pairs, within, stage2Enabled }) =>
    messagesSchema.parse({
      activeIn: "agent-vault",
      stage2Enabled,
      listenAddress: LISTENING.state === "listening" ? LISTENING.address : "",
      listenPort: LISTENING.state === "listening" ? LISTENING.port : null,
      messagesService: "messages",
      allowSameProject: Object.fromEntries(within.filter((id) => id !== "").map((id) => [id, true])),
      pairs,
    }),
  );
/** The server's notes: entries for any rules, a rule's fields twice with other notes, or none at all. */
const anyNotes: fc.Arbitrary<Known<PairNotes>> = fc.oneof(
  fc.constant<Known<PairNotes>>({ state: "reading" }),
  fc.constant<Known<PairNotes>>({ state: "failed" }),
  fc
    .array(
      fc.record({
        rule: anyRule,
        notes: fc.array(fc.constantFrom("first note", "second note", "third note"), { maxLength: 2 }),
      }),
      { maxLength: 12 },
    )
    .map((entries) =>
      read(
        pairNotesRpc.output.parse({
          rules: entries.map(({ rule: { fromProject, toProject, provider, model, mode }, notes }) => ({
            rule: { fromProject, toProject, provider, model, mode },
            notes: notes.map((text) => ({ kind: "to-unlisted", text })),
          })),
        }).rules,
      ),
    ),
);
const params = propertyOptions({ seed: 20261217, numRuns: 400 });

test("MT7: the rules per pair from one index decide exactly as the walk over all rules: for any rules, doubled, incomplete or within one project, and every pair", () => {
  fc.assert(
    fc.property(anySettings, (settings) => {
      const index = new PairIndex(settings);
      for (const from of PROJECTS) {
        for (const to of PROJECTS) {
          const walked = walkedPairRule(settings, from, to);
          assert.equal(index.pairRule(from, to), walked, `${from}>${to}`);
          assert.equal(pairRule(settings, from, to), walked, `${from}>${to}`);
          assert.deepEqual(
            index.rulesOf(from, to),
            settings.pairs.filter((r) => r.fromProject === from && r.toProject === to),
            `${from}>${to}`,
          );
        }
      }
    }),
    params,
  );
});

test("MT7: a rule's notes from one map are exactly those the walk over the server's notes finds, and every route's state is the one routeState gives it alone", () => {
  fc.assert(
    fc.property(anySettings, anyNotes, fc.array(anyRule, { maxLength: 4 }), (settings, notes, others) => {
      const notesFor = notesIndex(notes);
      for (const rule of [...settings.pairs, ...others]) {
        assert.deepEqual(notesFor(rule), walkedNotesOf(notes, rule));
        assert.deepEqual(notesOf(notes, rule), walkedNotesOf(notes, rule));
      }
      const reads = { ...messagesInputs(settings).reads, notes };
      const services: Known<RouteServices> = read({ vault: VAULT, nameOf: (id: string) => id });
      // One state per route, as Connections shows them: the first rule of each pair, a rule without a project none.
      const routes = settings.pairs.filter(
        (rule, i) =>
          rule.fromProject !== "" &&
          rule.toProject !== "" &&
          settings.pairs.findIndex((r) => r.fromProject === rule.fromProject && r.toProject === rule.toProject) === i,
      );
      assert.deepEqual(
        routeStates(settings, reads),
        routes.map((rule) =>
          routeState(settings, rule, {
            away: null,
            listener: reads.listener,
            notes: walkedNotesOf(notes, rule),
            services,
          }),
        ),
      );
    }),
    params,
  );
});
