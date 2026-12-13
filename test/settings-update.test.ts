// How a whole settings document is written (`updateDocument` in client/settings-update.ts, the hook
// `useSettingsUpdater`): invariant D4.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import { resetAndSay, resetDocument, SETTINGS_TEXTS, updateChanged, updateDocument, type Updatable } from "../client/settings-update";
import { nodesIn, parseSource, writesIn } from "./source-code";

const params = { seed: Number(process.env.FC_SEED ?? 20261213), numRuns: Number(process.env.FC_RUNS ?? 300) };

interface Values {
  n: number;
}

test("D4: a document Paseo reports ready without values is not written, and the write answers false", async () => {
  let changed = 0;
  let saved = 0;
  const doc: Updatable<Values> = {
    status: "ready",
    values: undefined,
    revision: "r1",
    save: async () => (saved++, true),
    reload: async () => {},
  };
  const ok = await updateDocument(() => doc, (v) => (changed++, { n: v.n + 1 }));
  assert.deepEqual({ ok, changed, saved }, { ok: false, changed: 0, saved: 0 });
});

/** One state of the document as a render shows it, and how its save and reload answer. */
const anyState = (status: fc.Arbitrary<string>) =>
  fc.record({
    status,
    values: fc.option(fc.integer().map((n) => ({ n })), { nil: undefined }),
    revision: fc.option(fc.constant("r"), { nil: undefined }),
    save: fc.constantFrom("saved", "conflict", "rejects"),
    reload: fc.constantFrom("reloads", "rejects"),
  });

test("D4: a write never rejects and never hands its change a document without values: any state, change, save or reload that fails answers false", async (t) => {
  // The errors' log lines (checked below) stay out of the test output.
  t.mock.method(console, "error", () => {});
  await fc.assert(
    fc.asyncProperty(
      anyState(fc.constantFrom("ready", "loading", "error", "invalid")),
      // After each reload (also the last): a newer revision, so the write does not wait for it.
      fc.array(anyState(fc.constant("ready")), { minLength: 3, maxLength: 3 }),
      fc.constantFrom("returns", "throws"),
      async (first, later, changeDoes) => {
        const states = [first, ...later].map((s, i) => ({ ...s, revision: s.revision === undefined ? undefined : `${s.revision}${i}` }));
        let at = 0;
        let answeredSaved = false;
        let withoutValues = false;
        const doc = (): Updatable<Values> => {
          const s = states[at]!;
          return {
            status: s.status,
            values: s.values,
            revision: s.revision,
            save: async () => {
              if (s.save === "rejects") throw new Error("save failed");
              answeredSaved = s.save === "saved";
              return answeredSaved;
            },
            reload: async () => {
              if (s.reload === "rejects") throw new Error("reload failed");
              at = Math.min(at + 1, states.length - 1);
            },
          };
        };
        const change = (v: Values): Values => {
          if (v === undefined) withoutValues = true;
          if (changeDoes === "throws") throw new TypeError("change failed");
          return { n: v.n + 1 };
        };
        let ok: boolean;
        try {
          ok = await updateDocument(doc, change);
        } catch (error) {
          assert.fail(`the write rejected: ${String(error)}`);
        }
        assert.equal(withoutValues, false, "a change is never handed a document without values");
        assert.equal(typeof ok, "boolean");
        assert.equal(ok, answeredSaved, "true exactly when a save answered true");
      },
    ),
    params,
  );
});

test("D4: a reset never rejects: it answers true exactly when the reset took, false when it answers false or rejects", async (t) => {
  t.mock.method(console, "error", () => {});
  assert.equal(await resetDocument({ reset: async () => true }), true);
  assert.equal(await resetDocument({ reset: async () => false }), false);
  assert.equal(await resetDocument({ reset: async () => Promise.reject(new Error("reset failed")) }), false);
  assert.equal(await resetDocument({ reset: () => { throw new Error("reset failed at once"); } }), false);
});

const ROOT = join(import.meta.dirname, "..");

/**
 * The one named exception: the Claude screen hands its own `save` (`Shared["save"]` in
 * client/claude-screen.tsx, a change it writes through `useSettingsUpdater`) to its parts as a prop,
 * so a part's parameter typed `Shared`, `Shared & { … }` (no `save` there) or
 * `{ save: Shared["save"]; … }` destructures a `save` that is no document's.
 */
function isClaudeScreenSave(file: string, node: ts.Node): boolean {
  if (file !== "client/claude-screen.tsx" || !ts.isBindingElement(node) || !ts.isParameter(node.parent.parent)) return false;
  const shared = (type: ts.TypeNode): boolean => ts.isTypeReferenceNode(type) && type.typeName.getText() === "Shared";
  const type = node.parent.parent.type;
  if (type === undefined || node.propertyName !== undefined) return false;
  return (
    shared(type) ||
    // `Shared` and types written out that hold no `save` of their own.
    (ts.isIntersectionTypeNode(type) &&
      type.types.some(shared) &&
      type.types.every((t) => shared(t) || (ts.isTypeLiteralNode(t) && !t.members.some((m) => m.name?.getText() === "save")))) ||
    (ts.isTypeLiteralNode(type) &&
      type.members.some((m) => ts.isPropertySignature(m) && m.name.getText() === "save" && m.type !== undefined && m.type.getText() === 'Shared["save"]'))
  );
}

/**
 * Each save or reset of a settings document in client/ outside `updateDocument` and `resetDocument`,
 * however it is reached (`writesIn` in test/source-code.ts), by file and line, but the Claude screen's
 * own `save` prop; `override` replaces a file's code.
 */
function writesOutsideHelpers(override: ReadonlyMap<string, string> = new Map()): string[] {
  const files = new Map(
    readdirSync(join(ROOT, "client")).map((f) => [`client/${f}`, override.get(`client/${f}`) ?? readFileSync(join(ROOT, "client", f), "utf8")]),
  );
  return writesIn(files, { methods: ["save", "reset"], functions: [] })
    .filter(
      ({ file, inside, write, node }) =>
        !(file === "client/settings-update.ts" && ((inside === "updateDocument" && write === ".save(") || (inside === "resetDocument" && write === ".reset("))) &&
        !isClaudeScreenSave(file, node),
    )
    .map(({ file, line, write }) => `${file}:${line}: ${write}`);
}

test("D4: every save or reset of a settings document in client/ goes through updateDocument or resetDocument", () => {
  assert.deepEqual(writesOutsideHelpers(), []);
});

test("D4: the save and reset check finds a save or reset however it is reached", () => {
  const file = "client/claude-screen.tsx";
  const real = readFileSync(join(ROOT, file), "utf8");
  assert.ok(real.includes("resetAndSay(settings, toast)"));
  for (const reset of [
    "settings.reset()",
    'settings["reset"]()',
    "(({ reset }: typeof settings) => reset())(settings)",
    "(({ reset: r }: typeof settings) => r())(settings)",
    "(() => { const { reset } = settings; return reset(); })()",
    "settings.save(settings.values!, settings.revision!)",
    'settings["save"](settings.values!, settings.revision!)',
    "(({ save }: typeof settings) => save(settings.values!, settings.revision!))(settings)",
    "(() => { const { save: put } = settings; return put(settings.values!, settings.revision!); })()",
    // The exception holds only for a part's props: a parameter whose type may hold a document's save is read.
    "(({ save }: Shared & typeof settings) => save(settings.values!, settings.revision!))(settings)",
    "(({ save }: Shared & { save: typeof settings.save }) => save(settings.values!, settings.revision!))(settings as never)",
  ]) {
    assert.ok(writesOutsideHelpers(new Map([[file, real.replace("resetAndSay(settings, toast)", reset)]])).some((r) => r.startsWith(`${file}:`)), reset);
  }
});

test("D4: a write or reset that fails by an error answers false and leaves one log line with the error's message, never a value of the document", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const doc: Updatable<Values> = { status: "ready", values: { n: 987654 }, revision: "r1", save: async () => true, reload: async () => {} };
  const ok = await updateDocument(() => doc, (v) => {
    throw new TypeError(`change failed`, { cause: v });
  });
  assert.equal(ok, false);
  assert.equal(logged.mock.callCount(), 1);
  const line = logged.mock.calls[0]!.arguments.map(String).join(" ");
  assert.match(line, /change failed/);
  assert.doesNotMatch(line, /987654/);
  assert.equal(await resetDocument({ reset: async () => Promise.reject(new Error("reset failed")) }), false);
  assert.equal(logged.mock.callCount(), 2);
  assert.match(logged.mock.calls[1]!.arguments.map(String).join(" "), /reset failed/);
  // A thrown value that is no Error is not written out: it could be anything.
  await updateDocument(() => doc, () => {
    throw doc.values;
  });
  assert.equal(logged.mock.callCount(), 3);
  assert.doesNotMatch(logged.mock.calls[2]!.arguments.map(String).join(" "), /987654/);
  // A save that answers false is no error: nothing is logged.
  assert.equal(await updateDocument(() => ({ ...doc, save: async () => false, reload: async () => Promise.reject(new Error("x")) }), (v) => ({ ...v })), false);
  assert.equal(logged.mock.callCount(), 4, "the reload's rejection is logged, the false save is not");
});

test("D4: a change that leaves the document as it is (the same object) writes nothing and answers true", async () => {
  let saved = 0;
  const doc: Updatable<Values> = { status: "ready", values: { n: 1 }, revision: "r1", save: async () => (saved++, true), reload: async () => {} };
  assert.equal(await updateDocument(() => doc, (v) => v), true);
  assert.equal(saved, 0);
});

test("D4: a change that may be refused writes nothing when refused, and says one sentence: the refusal's, or that the write failed", async () => {
  await fc.assert(
    fc.asyncProperty(
      // Per attempt: whether the change is refused there, and how the save answers.
      fc.array(fc.record({ refused: fc.boolean(), save: fc.constantFrom("saved", "conflict", "rejects") }), { minLength: 3, maxLength: 3 }),
      async (attempts) => {
        let at = 0;
        const saves: number[] = [];
        // Three attempts that each meet a conflict fail.
        let expected: string | null = "not saved";
        const doc = (): Updatable<Values> => {
          const i = at;
          return {
            status: "ready",
            values: { n: i },
            revision: `r${i}`,
            save: async () => {
              saves.push(i);
              if (attempts[i]!.save === "rejects") throw new Error("save failed");
              return attempts[i]!.save === "saved";
            },
            // A newer revision after each reload, also the last, so the write does not wait for it.
            reload: async () => {
              at++;
            },
          };
        };
        const logged = console.error;
        console.error = () => {};
        try {
          const said = await updateChanged<Values>(
            (change) => updateDocument(doc, change),
            (v) => (attempts[v.n]!.refused ? { values: v, problem: `refused at ${v.n}` } : { values: { n: v.n + 10 }, problem: null }),
            "not saved",
          );
          // What the attempts say: the first refusal ends it unwritten; a save that answers true ends it written.
          for (const [i, a] of attempts.entries()) {
            if (a.refused) {
              expected = `refused at ${i}`;
              break;
            }
            if (a.save === "saved") {
              expected = null;
              break;
            }
            if (a.save === "rejects") {
              expected = "not saved";
              break;
            }
          }
          assert.equal(said, expected);
          assert.ok(saves.every((i) => !attempts[i]!.refused), "a refused change is never saved");
        } finally {
          console.error = logged;
        }
      },
    ),
    params,
  );
});

test("D4: a screen's reset says a failed reset in one sentence and a reset that took in none", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const [reset, said] of [
    [async () => true, []],
    [async () => false, [SETTINGS_TEXTS.notReset]],
    [async () => Promise.reject(new Error("reset failed")), [SETTINGS_TEXTS.notReset]],
  ] as const) {
    const errors: string[] = [];
    await resetAndSay({ reset }, { error: (text) => void errors.push(text) });
    assert.deepEqual(errors, said);
  }
});

test("one home per text: the failed settings save and reset are each written once, in client/settings-update.ts", () => {
  const files = ["client", "shared"].flatMap((dir) => readdirSync(join(ROOT, dir)).map((f) => `${dir}/${f}`));
  for (const text of ["Could not save the settings", "Could not restore the default settings"]) {
    const found = files.flatMap((file) =>
      nodesIn(parseSource(file, readFileSync(join(ROOT, file), "utf8")))
        .filter((node) => ts.isStringLiteralLike(node) && node.text === text)
        .map(() => file),
    );
    assert.deepEqual(found, ["client/settings-update.ts"], text);
  }
});
