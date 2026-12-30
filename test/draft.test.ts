import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  afterDiscard,
  afterSave,
  applyDraft,
  changedFields,
  DRAFT_FIELDS,
  keptOf,
  moreIsWrong,
  restoreDraft,
  toDraft,
  withEdit,
  type Draft,
  type DraftState,
  type Field,
} from "../client/draft";
import { pairSource } from "../client/connection-state";
import { DEFAULT_SETTINGS } from "../shared/settings";
import ts from "typescript";
import { propertyOptions } from "./property";
import { functionIn, initializers, nodesIn, objectOf, printed } from "./source-code";

/*
 * The draft bookkeeping of the settings screen. The screen locks its inputs while a save runs, so a
 * draft only changes through these steps one at a time; they are checked over random sequences.
 * Values come from a small pool so that typing the saved value back happens often.
 */
const RUNS = propertyOptions({ seed: 42, numRuns: 300 });

const value = fc.constantFrom("", "a", "b", " a ");
const field = fc.constantFrom(...DRAFT_FIELDS);
const fields = fc.subarray([...DRAFT_FIELDS]);
const draft: fc.Arbitrary<Draft> = fc.record(
  Object.fromEntries(DRAFT_FIELDS.map((k) => [k, value])) as Record<Field, fc.Arbitrary<string>>,
);

type Step =
  | { kind: "edit"; key: Field; value: string }
  | { kind: "save"; fields: Field[] }
  | { kind: "discard"; fields: Field[] }
  | { kind: "elsewhere"; saved: Draft }
  | { kind: "reopen" };

const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("edit" as const), key: field, value }),
  fc.record({ kind: fc.constant("save" as const), fields }),
  fc.record({ kind: fc.constant("discard" as const), fields }),
  fc.record({ kind: fc.constant("elsewhere" as const), saved: draft }),
  fc.record({ kind: fc.constant("reopen" as const) }),
);

const without = (a: Field[], b: readonly Field[]) => a.filter((k) => !b.includes(k));

test("draft steps keep exactly the unsaved edits", () => {
  fc.assert(
    fc.property(draft, fc.array(step, { maxLength: 30 }), (initial, steps) => {
      let saved = initial;
      let state: DraftState | null = null;
      for (const s of steps) {
        const before = changedFields(state);
        let next: DraftState | null = state;
        if (s.kind === "edit") {
          next = withEdit(state, saved, s.key, s.value);
          const startedFrom: string = state ? state.base[s.key] : saved[s.key];
          // Typing the value it started from back is no change; any other value is one.
          assert.equal(changedFields(next).includes(s.key), s.value !== startedFrom);
          assert.deepEqual(without(changedFields(next), [s.key]), without(before, [s.key]));
        } else if (s.kind === "save" && state) {
          const saving = before.filter((k) => s.fields.includes(k));
          next = afterSave(state, saving);
          for (const k of saving) saved = { ...saved, [k]: state.draft[k] };
          // A section save leaves the other sections' edits unsaved, with their values.
          assert.deepEqual(changedFields(next), without(before, saving));
          for (const k of changedFields(next)) assert.equal(next!.draft[k], state.draft[k]);
        } else if (s.kind === "discard" && state) {
          next = afterDiscard(state, saved, s.fields);
          assert.deepEqual(changedFields(next), without(before, s.fields));
          for (const k of changedFields(next)) assert.equal(next!.draft[k], state.draft[k]);
          if (next) for (const k of s.fields) assert.equal(next.draft[k], saved[k]);
        } else if (s.kind === "elsewhere") {
          saved = s.saved;
        } else if (s.kind === "reopen") {
          // Leaving the page keeps the edits; they go back over what is saved when it opens again.
          const kept = keptOf(state);
          next = kept ? restoreDraft(saved, kept) : null;
          assert.deepEqual(changedFields(next), before);
          for (const k of before) assert.equal(next!.draft[k], state!.draft[k]);
          if (next) for (const k of without([...DRAFT_FIELDS], before)) assert.equal(next.draft[k], saved[k]);
        }
        // A draft without changes is never kept, so the inputs show the saved values.
        assert.ok(next === null || changedFields(next).length > 0);
        state = next;
      }
    }),
    RUNS,
  );
});

test("a save writes only the given fields, cleaned up", () => {
  fc.assert(
    fc.property(draft, fields, (d, only) => {
      const v = { ...DEFAULT_SETTINGS, sessionTtlHours: 5, gitUrls: ["https://x.example/"] };
      const next = applyDraft(v, { ...d, sessionTtlHours: "12" }, only);
      for (const k of Object.keys(v) as Array<keyof typeof v>) {
        if (!only.includes(k as Field)) assert.deepEqual(next[k], v[k], k);
      }
    }),
    RUNS,
  );
  const d = toDraft(DEFAULT_SETTINGS);
  const next = applyDraft(
    DEFAULT_SETTINGS,
    {
      ...d,
      infisicalUrl: " https://eu.infisical.com// ",
      gitUrls: "https://a.example/, https://a.example/ b",
      sessionTtlHours: "12",
    },
    ["infisicalUrl", "gitUrls", "sessionTtlHours"],
  );
  assert.equal(next.infisicalUrl, "https://eu.infisical.com");
  assert.deepEqual(next.gitUrls, ["https://a.example/", "b"]);
  assert.equal(next.sessionTtlHours, 12);
});

test("D1: each typed field of the Agent Vault tab stands in one row, which is held open while the field is not saved, in the form and once connected", () => {
  const file = "client/settings-screen.tsx";
  const connected = functionIn(file, "Connected");
  /** The fields named in the calls of `name` under `node` (`typed("proxyUrl")`), and those of `PARTS` as the screen lists them. */
  const named = (node: ts.Node, name: string) =>
    nodesIn(node).flatMap((n) => {
      if (!ts.isCallExpression(n) || printed(n.expression) !== name) return [];
      const field = n.arguments.find(ts.isStringLiteral);
      return field === undefined ? [] : [field.text as Field];
    });
  let list: ts.Expression = initializers(connected.getSourceFile(), "PARTS")[0]!;
  while (ts.isSatisfiesExpression(list) || ts.isAsExpression(list)) list = list.expression;
  const parts = new Map([...objectOf(list)].map(([part, fields]) => [part, JSON.parse(fields) as Field[]]));
  assert.deepEqual([...parts.values()].flat().sort(), [...DRAFT_FIELDS].sort());
  // Connected: the row of a part draws the part's fields and is held open by exactly those.
  const rows = nodesIn(connected).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "row");
  assert.deepEqual(
    rows.map((row) => [printed((row as ts.CallExpression).arguments[0]!), named(row, "typed").sort()]),
    [...parts].map(([part, fields]) => [`"${part}"`, [...fields].sort()]),
  );
  const held = (fn: ts.Node) =>
    nodesIn(fn)
      .filter(ts.isPropertyAssignment)
      .filter((p) => printed(p.name) === "held");
  assert.match(
    printed(held(connected)[0]!),
    /^held: changed\.some\(\(field\) => \(PARTS\[part\] as readonly Field\[\]\)\.includes\(field\)\) \? "/,
  );
  // Not connected: the form draws the connection's own fields, More settings every other one and is held open by those.
  const form = functionIn(file, "NotConnected");
  const others = [...parts].flatMap(([part, fields]) => (part === "connection" ? [] : fields));
  assert.deepEqual(named(form, "typedLine").sort(), [...others].sort());
  assert.deepEqual(
    named(functionIn("client/credentials.tsx", "ConnectForm"), "address").sort(),
    [...parts.get("connection")!].sort(),
  );
  assert.deepEqual(initializers(form.getSourceFile(), "MORE_FIELDS").map(printed), [
    "[...PARTS.behavior, ...PARTS.ca, ...PARTS.credentials]",
  ]);
  assert.match(
    printed(initializers(form, "unsaved")[0]!),
    /^changed\.some\(\(field\) => MORE_FIELDS\.includes\(field\)\) \|\| /,
  );
  assert.match(printed(held(form)[0]!), /^held: unsaved \? "/);
});

test("D1: a client ID and secret typed in the Agent Vault tab go with their fields: files named since take both away, so nothing typed is used or kept unseen", () => {
  const file = "client/credentials.tsx";
  // The fields are drawn exactly where the pair is typed, and stored ones are never shown over a typed one.
  const drawn = initializers(functionIn(file, "pairLines"), "typing").map(printed);
  assert.deepEqual(drawn, ['source === "typed"']);
  const files = { clientIdFile: "/data/client-id", clientSecretFile: "/data/client-secret" };
  const status = {
    ...files,
    dir: "/data",
    storedAt: "2026-12-21T10:00:00.000Z",
    inUse: true,
    setByHand: false,
    unused: false,
  };
  for (const paths of [
    files,
    { clientIdFile: "", clientSecretFile: "" },
    { ...files, clientIdFile: "/run/secrets/id" },
  ])
    assert.notEqual(pairSource(paths, status, true), "stored", JSON.stringify(paths));
  // Where files are named instead, what was typed is dropped, also what was typed over files named before (`over`).
  const hook = functionIn(file, "usePair");
  const value = (name: string) => initializers(hook, name).map(printed);
  assert.deepEqual(value("over"), ["replacing === named"]);
  assert.deepEqual(value("named"), ["`${paths.clientIdFile}\\n${paths.clientSecretFile}`"]);
  assert.deepEqual(value("typing"), ["over || filled.clientId || filled.clientSecret"]);
  assert.deepEqual(value("source"), ['over ? "typed" : pairSource(paths, status ?? undefined, typing)']);
  assert.deepEqual(value("hidden"), ['typing && source === "files"']);
  const effects = nodesIn(hook).filter((n) => ts.isCallExpression(n) && printed(n.expression) === "useEffect");
  assert.deepEqual(
    effects.map((n) => printed(n).replace(/\s+/g, " ")),
    ["useEffect(() => { if (hidden) replace(false); }, [hidden, replace])"],
  );
});

test("D1: once connected, the paths of files and the fields of a new client ID and secret never stand together in the Agent Vault tab, so no press saves the one and drops the other", () => {
  const part = functionIn("client/credentials.tsx", "CredentialsPart");
  const shown = nodesIn(part)
    .filter((n): n is ts.ConditionalExpression => ts.isConditionalExpression(n) && printed(n.whenTrue) === "paths")
    .map((n) => [printed(n.condition), printed(n.whenFalse)]);
  assert.deepEqual(shown, [["pathsTyped || (own && !typing)", "null"]]);
  // The one way to the fields is locked while a path is typed.
  const [lines] = nodesIn(part).filter(
    (n): n is ts.CallExpression => ts.isCallExpression(n) && printed(n.expression) === "pairLines",
  );
  assert.equal(objectOf(lines!.arguments[2]).get("locked"), "locked || pathsTyped");
  assert.deepEqual(
    nodesIn(functionIn("client/settings-screen.tsx", "Connected"))
      .filter((n) => ts.isIfStatement(n) && printed(n).includes("pair.replace"))
      .map(printed),
    ['if (pair.source === "stored" && !pathsTyped) pair.replace(true);'],
  );
});

test("B296: a saved localhost address for SSH keeps Connect from saving only where the proxy URL uses it, or while it is edited", () => {
  const wrong = { sshProxy: "No box reaches localhost" };
  const at = (proxyUrl: string, changed: Field[] = []) =>
    moreIsWrong(wrong, { draft: { ...toDraft(DEFAULT_SETTINGS), sshProxy: "localhost:17323", proxyUrl }, changed });
  assert.equal(at("http://agent-vault.internal:17323"), false);
  assert.equal(at(" HTTP://agent-vault.internal:17323"), false);
  // A URL without its slashes is read as one with them.
  assert.equal(at("http:192.0.2.10:17323"), false);
  // One that is no URL yet: the row under *More settings* is not what is wrong.
  assert.equal(at("http://192.0.2.256:17323"), false);
  assert.equal(at("https://agent-vault.internal"), true);
  assert.equal(at("agent-vault.internal"), true);
  assert.equal(at("http://agent-vault.internal:17323", ["sshProxy"]), true);
  const draft = toDraft(DEFAULT_SETTINGS);
  assert.equal(moreIsWrong({}, { draft, changed: [] }), false);
  assert.equal(moreIsWrong({ gitUrls: "x" }, { draft, changed: [] }), true);
  assert.equal(moreIsWrong({ sessionTtlHours: "x" }, { draft, changed: [] }), true);
});
