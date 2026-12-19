// A route's state at the cap of routes: its rule and notes found through maps made once per view, not a walk over all
// rules and notes per route, in both tabs that show routes, and the maps deciding exactly as the walk did
// (docs/classes/more-than-linear-work.md; invariant MT7).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { connectionsModel } from "../client/connections-model";
import { checklist, messagesTile, routeStates, type MessagesReads } from "../client/sb-messages-view";
import type { Known } from "../client/known";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { pairNotesRpc, type PairNotes } from "../shared/switchboard/rpc";
import { fitsAsProvider } from "../shared/paseo-values";
import {
  PairIndex,
  pairRule,
  sameProjectAllowed,
  settingsSchema as messagesSchema,
  type PairRule,
  type Settings,
} from "../shared/switchboard/settings";
import { inputs, LISTENING, read, JOB_ACTIVE } from "./connections.fixtures";
import { linearOnLongList } from "./linear-cost";
import { propertyOptions } from "./property";

/**
 * The two loads of each surface, with the rules grown past their cap (`MAX_LIST`): the views read the document as given,
 * so a walk over the rules per rule, or over the server's notes per route, grows with the square of the size. The
 * server's notes, a list the RPC's schema does not cap, ten times as many as the rules, every route working, growing
 * tenfold; and the rules alone, each incomplete, so each route's rule is looked for twice (whether it allows its route,
 * and whether it is one of two), growing twentyfold: a rule's own work is large enough that at tenfold a walk over the
 * rules per rule stays within twice the bound.
 */
const NOTES_SIZES = [5_000, 50_000];
const RULES_SIZES = [1_000, 20_000];

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/**
 * A messages document of `rules` rules, each from one project to the next, past `MAX_LIST` too (the document is parsed
 * with one, then given them all): every route working, or with `incomplete` each rule without its model, so none
 * allows its route.
 */
function messages(incomplete: boolean, rules: number): Settings {
  const doc = messagesSchema.parse({
    activeIn: "agent-vault",
    stage2Enabled: true,
    listenAddress: LISTENING.state === "listening" ? LISTENING.address : "",
    listenPort: LISTENING.state === "listening" ? LISTENING.port : null,
    messagesService: "messages",
    pairs: [{ fromProject: "p0", toProject: "p1", provider: "claude", model: incomplete ? "" : "fable", mode: "plan" }],
  });
  const [rule] = doc.pairs;
  return { ...doc, pairs: range(rules).map((i) => ({ ...rule!, fromProject: `p${i}`, toProject: `p${i + 1}` })) };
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
  return inputs({
    vault: read(VAULT),
    messages: read(values),
    notes: read(notesFor(values, notes)),
    listener: read(LISTENING),
  });
}

/** The two loads of each surface (`NOTES_SIZES`, `RULES_SIZES`) in linear time. */
function linearInBoth<T>(name: string, make: (values: Settings, notes: number) => T, work: (made: T) => unknown): void {
  linearOnLongList(
    `${name}, every route working`,
    "notes from the server and a tenth as many rules",
    NOTES_SIZES,
    (n) => make(messages(false, n / 10), n),
    work,
  );
  linearOnLongList(`${name}, every rule incomplete`, "rules", RULES_SIZES, (n) => make(messages(true, n), 0), work);
}

test("MT7: routeStates is made in linear time with the server's notes far past the rules, and with the rules grown past MAX_LIST, each incomplete", () => {
  linearInBoth("routeStates", messagesInputs, ({ values, reads }) => routeStates(values, reads));
});

test("MT7: the checklist is made in linear time with the server's notes far past the rules, and with the rules grown past MAX_LIST, each incomplete", () => {
  linearInBoth("checklist", messagesInputs, ({ values, reads }) => checklist(values, reads));
});

test("MT7: the overview's messages tile is made in linear time with the server's notes far past the rules, and with the rules grown past MAX_LIST, each incomplete", () => {
  linearInBoth("messagesTile", messagesInputs, ({ values, reads }) =>
    messagesTile(values, { ...reads, threads: read([]) }),
  );
});

test("MT7: the Connections model's routes are made in linear time with the server's notes far past the rules, and with the rules grown past MAX_LIST, each incomplete", () => {
  linearInBoth("connectionsModel", connectionsInputs, connectionsModel);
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
/**
 * The server's notes on `settings`: entries for its rules and any others, a rule's fields twice with other notes, or
 * none at all.
 */
const anyNotes = (settings: Settings): fc.Arbitrary<Known<PairNotes>> =>
  fc.oneof(
    fc.constant<Known<PairNotes>>({ state: "reading" }),
    fc.constant<Known<PairNotes>>({ state: "failed" }),
    fc
      .array(
        fc.record({
          rule: settings.pairs.length === 0 ? anyRule : fc.oneof(anyRule, fc.constantFrom(...settings.pairs)),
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

test("MT7: a rule's notes from one map are exactly those the walk over the server's notes finds: every route that works without a note has the first note of the entry the walk finds", () => {
  fc.assert(
    fc.property(
      anySettings.chain((settings) => fc.tuple(fc.constant(settings), anyNotes(settings))),
      ([settings, notes]) => {
        const reads = { ...messagesInputs(settings).reads, notes };
        // One state per route, as Connections shows them: the first rule of each pair, a rule without a project none.
        const routes = settings.pairs.filter(
          (rule, i) =>
            rule.fromProject !== "" &&
            rule.toProject !== "" &&
            settings.pairs.findIndex((r) => r.fromProject === rule.fromProject && r.toProject === rule.toProject) === i,
        );
        // Each route's state against the walk: a route that works without any note (every project here has the
        // messages service and the listener listens as saved) has the first note of the entry the walk finds, else it
        // works; while the notes are read or can't be read it says so; a route that does not work without a note keeps
        // its state.
        const without = routeStates(settings, { ...reads, notes: read([]) });
        const got = routeStates(settings, reads);
        assert.equal(got.length, routes.length);
        routes.forEach((rule, i) => {
          const before = without[i]!;
          const key = `${rule.fromProject}>${rule.toProject}`;
          if (before.word !== "Working") return assert.deepEqual(got[i], before, key);
          if (notes.state !== "read")
            return assert.equal(got[i]!.word, notes.state === "reading" ? "Checking" : "Unknown", key);
          const walked = walkedNotesOf(notes, rule);
          const first = walked.state === "read" ? walked.value[0] : undefined;
          assert.deepEqual(
            got[i],
            first === undefined ? before : { tone: "warning", word: "Not working", reason: first },
            key,
          );
        });
      },
    ),
    params,
  );
});
