// How a whole settings document is written (`updateDocument` in client/settings-update.ts, the hook
// `useSettingsUpdater`), how a dialog writes (`useDialogWrite` in client/dialog-write.ts) and how a document is reset
// (`resetDocument`, given an offer of `resetOffered`): invariants D4 and D5.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import type { SettingsHandle } from "../client/settings-store";
import {
  resetAndSay,
  resetDocument,
  resetOffered,
  SETTINGS_TEXTS,
  updateChanged,
  updateDocument,
  type Resettable,
  type ResetOffer,
  type Updatable,
} from "../client/settings-update";
import { sendDialogWrite, type AfterWrite } from "../client/dialog-write";
import { CLIENT, clientProgram } from "./client-program";
import { isRunnableFunction, nodesIn, parseSource, writesIn } from "./source-code";
import { ROOT, sourcesIn } from "./sources";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261213, numRuns: 300 });

interface Values {
  n: number;
}

/** The offer to reset `document`, which is invalid (`resetOffered`); the only way a test resets one. */
function offerFor(document: Resettable): ResetOffer {
  const offer = resetOffered(document);
  assert.ok(offer !== null, "an invalid document is offered a reset");
  return offer;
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
  const ok = await updateDocument(
    () => doc,
    (v) => (changed++, { n: v.n + 1 }),
  );
  assert.deepEqual({ ok, changed, saved }, { ok: false, changed: 0, saved: 0 });
});

/** One state of the document as a render shows it, and how its save and reload answer. */
const anyState = (status: fc.Arbitrary<string>) =>
  fc.record({
    status,
    values: fc.option(
      fc.integer().map((n) => ({ n })),
      { nil: undefined },
    ),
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
        const states = [first, ...later].map((s, i) => ({
          ...s,
          revision: s.revision === undefined ? undefined : `${s.revision}${i}`,
        }));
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
  assert.equal(await resetDocument(offerFor({ status: "invalid", reset: async () => true })), true);
  assert.equal(await resetDocument(offerFor({ status: "invalid", reset: async () => false })), false);
  assert.equal(
    await resetDocument(offerFor({ status: "invalid", reset: async () => Promise.reject(new Error("reset failed")) })),
    false,
  );
  assert.equal(
    await resetDocument(
      offerFor({
        status: "invalid",
        reset: () => {
          throw new Error("reset failed at once");
        },
      }),
    ),
    false,
  );
});

/**
 * The one named exception: the Claude screen hands its own `save` (`Shared["save"]` in
 * client/claude-screen.tsx, a change it writes through `useSettingsUpdater`) to its parts as a prop,
 * so a part's parameter typed `Shared`, `Shared & { … }` (no `save` there) or
 * `{ save: Shared["save"]; … }` destructures a `save` that is no document's.
 */
function isClaudeScreenSave(file: string, node: ts.Node): boolean {
  if (file !== "client/claude-screen.tsx" || !ts.isBindingElement(node) || !ts.isParameter(node.parent.parent))
    return false;
  const shared = (type: ts.TypeNode): boolean => ts.isTypeReferenceNode(type) && type.typeName.getText() === "Shared";
  const type = node.parent.parent.type;
  if (type === undefined || node.propertyName !== undefined) return false;
  return (
    shared(type) ||
    // `Shared` and types written out that hold no `save` of their own.
    (ts.isIntersectionTypeNode(type) &&
      type.types.some(shared) &&
      type.types.every(
        (t) => shared(t) || (ts.isTypeLiteralNode(t) && !t.members.some((m) => m.name?.getText() === "save")),
      )) ||
    (ts.isTypeLiteralNode(type) &&
      type.members.some(
        (m) =>
          ts.isPropertySignature(m) &&
          m.name.getText() === "save" &&
          m.type !== undefined &&
          m.type.getText() === 'Shared["save"]',
      ))
  );
}

/**
 * Each save or reset of a settings document in client/ outside `updateDocument` and `resetDocument`,
 * however it is reached (`writesIn` in test/source-code.ts), by file and line, but the Claude screen's
 * own `save` prop; `override` replaces a file's code.
 */
function writesOutsideHelpers(override: ReadonlyMap<string, string> = new Map()): string[] {
  const files = new Map(sourcesIn(["client"]).map(([file, code]) => [file, override.get(file) ?? code]));
  return writesIn(files, { methods: ["save", "reset"], functions: [] })
    .filter(
      ({ file, inside, write, node }) =>
        !(
          file === "client/settings-update.ts" &&
          ((inside === "updateDocument" && write === ".save(") || (inside === "resetDocument" && write === ".reset("))
        ) && !isClaudeScreenSave(file, node),
    )
    .map(({ file, line, write }) => `${file}:${line}: ${write}`);
}

test("D4: every save or reset of a settings document in client/ goes through updateDocument or resetDocument", () => {
  assert.deepEqual(writesOutsideHelpers(), []);
});

test("D4: the save and reset check finds a save or reset however it is reached", () => {
  const file = "client/claude-screen.tsx";
  const real = readFileSync(join(ROOT, file), "utf8");
  assert.ok(real.includes("resetAndSay(resetOffer, toast)"));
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
    assert.ok(
      writesOutsideHelpers(new Map([[file, real.replace("resetAndSay(resetOffer, toast)", reset)]])).some((r) =>
        r.startsWith(`${file}:`),
      ),
      reset,
    );
  }
});

/** An expression without the parentheses around it. */
const unwrapped = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrapped(node.expression) : node;

/**
 * Where a screen acts on a write's answer itself (K5b): a function in client/*.tsx that calls a write and, in its own
 * body (not a function inside it, but a callback chained on a write with then, catch or finally, which counts as the
 * body's), closes a dialog (`close()`, or `close` handed to such a chain) or empties a field (a React state setter,
 * found by its type, called with ""). However the answer is used there, awaited, asked or dropped, a dialog hands its write
 * to `useDialogWrite` (client/dialog-write.ts), which closes it or runs its `then` only on true; so no branch is
 * read. A write is a call whose answer is a write's: by type, `Promise<boolean>` (`updateDocument`, `resetDocument`,
 * the updater however it is named, the screens' writes made of them) or `Promise<string | null>` (`writeGroups`,
 * `updateChanged`); by name, `apply`, `clear` and `changeGroups`, the Boxes screen's writes, also where a dialog's
 * prop is typed to answer nothing; and the hook's `send`, so a dialog does not close beside it either. Each found as `file:TopLevel.function`, the function by its variable, attribute
 * or property name; `files` (absolute path to code) are read instead of, or beside, the files of those paths.
 */
function writesAndActs(files: ReadonlyMap<string, string> = new Map()): string[] {
  const program = clientProgram(files);
  const checker = program.getTypeChecker();
  const answers = new Set(["Promise<boolean>", "Promise<string | null>"]);
  const named = new Set(["apply", "clear", "changeGroups"]);
  const calleeName = (call: ts.CallExpression): string | null =>
    ts.isIdentifier(call.expression)
      ? call.expression.text
      : ts.isPropertyAccessExpression(call.expression)
        ? call.expression.name.text
        : null;
  /** The hook's `send` (`DialogWrite.send` in client/dialog-write.ts), however it is named. */
  const isSend = (call: ts.CallExpression) =>
    checker
      .getTypeAtLocation(call.expression)
      .getSymbol()
      ?.declarations?.some(
        (d) =>
          ts.isMethodSignature(d) &&
          d.name.getText() === "send" &&
          d.getSourceFile().fileName === join(CLIENT, "dialog-write.ts"),
      ) ?? false;
  const isWrite = (call: ts.CallExpression) =>
    named.has(calleeName(call) ?? "") ||
    answers.has(checker.typeToString(checker.getTypeAtLocation(call))) ||
    isSend(call);
  const isSetter = (callee: ts.Expression) => checker.getTypeAtLocation(callee).aliasSymbol?.name === "Dispatch";
  const chains = new Set(["then", "catch", "finally"]);
  /** Whether a call is a then, catch or finally chained on a write, however long the chain. */
  const chainedOnWrite = (call: ts.CallExpression): boolean => {
    let callee = unwrapped(call.expression);
    while (ts.isPropertyAccessExpression(callee) && chains.has(callee.name.text)) {
      const receiver = unwrapped(callee.expression);
      if (!ts.isCallExpression(receiver)) return false;
      if (isWrite(receiver)) return true;
      callee = unwrapped(receiver.expression);
    }
    return false;
  };
  const isClose = (node: ts.Expression) => {
    const inner = unwrapped(node);
    return (
      (ts.isIdentifier(inner) && inner.text === "close") ||
      (ts.isPropertyAccessExpression(inner) && inner.name.text === "close")
    );
  };
  const acts = (call: ts.CallExpression) =>
    calleeName(call) === "close" ||
    (call.arguments.length === 1 &&
      ts.isStringLiteralLike(call.arguments[0]!) &&
      call.arguments[0].text === "" &&
      isSetter(call.expression)) ||
    // `close` handed to a then, catch or finally chained on a write.
    (chainedOnWrite(call) && call.arguments.some(isClose));
  /** A callback handed to a then, catch or finally chained on a write: part of the body that chains it. */
  const chainedCallback = (n: ts.Node) =>
    ts.isCallExpression(n.parent) && n.parent.arguments.some((a) => a === n) && chainedOnWrite(n.parent);
  /** The nodes of a function's own body, with the callbacks chained on its writes, not those of another function inside it. */
  const own = (fn: ts.FunctionLikeDeclaration): ts.Node[] => {
    const found: ts.Node[] = [];
    const visit = (n: ts.Node): void => {
      if (isRunnableFunction(n) && !chainedCallback(n)) return;
      found.push(n);
      ts.forEachChild(n, visit);
    };
    if (fn.body !== undefined) visit(fn.body);
    return found;
  };
  const nameOf = (fn: ts.FunctionLikeDeclaration): string => {
    if (fn.name !== undefined) return fn.name.getText();
    const parent = ts.isJsxExpression(fn.parent) ? fn.parent.parent : fn.parent;
    return ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent)
      ? parent.name.getText()
      : "(function)";
  };
  const topLevel = (node: ts.Node): string => {
    let statement = node;
    while (!ts.isSourceFile(statement.parent)) statement = statement.parent;
    if (ts.isFunctionDeclaration(statement)) return statement.name?.text ?? "(function)";
    if (ts.isVariableStatement(statement)) return statement.declarationList.declarations[0]!.name.getText();
    return "(top level)";
  };
  return program
    .getSourceFiles()
    .filter((file) => file.fileName.startsWith(`${CLIENT}/`) && file.fileName.endsWith(".tsx"))
    .flatMap((file) =>
      nodesIn(file)
        .filter(isRunnableFunction)
        .filter((fn) => {
          const calls = own(fn).filter(ts.isCallExpression);
          return calls.some(isWrite) && calls.some(acts);
        })
        .map((fn) => {
          const inside = topLevel(fn);
          const name = nameOf(fn);
          return `client/${file.fileName.slice(CLIENT.length + 1)}:${inside === name ? name : `${inside}.${name}`}`;
        }),
    );
}

test("D4: no screen acts on a write's answer itself: no function in client/*.tsx both writes and closes its dialog or empties a field", () => {
  assert.deepEqual(writesAndActs(), []);
});

/**
 * Dialogs in a file of their own beside the client's (`client/write-shapes.tsx`, held in memory): the four places of
 * origin/main (Edit Groups' Add emptied its field and Done closed its dialog at once, Move and Clear closed before
 * their write; the writes typed to answer nothing, so found by name), and the shapes an earlier data-flow check let
 * pass: an answer awaited and then not asked, the answer of another promise asked, a second write dropped, a write
 * under a name of its own and in a chain, the updater's answer; and a dialog that closes or empties a field beside
 * the hook's `send`, under a name of its own; and a dialog that closes or empties a field in a callback chained on a
 * write with then, catch or finally (the build's check found it, an earlier simple check did not).
 */
const WRITE_SHAPES = `import { useState } from "react";
import { useDialogWrite } from "./dialog-write";
import { updateDocument, type Updatable } from "./settings-update";
type Change = (n: number) => number;
export function AsItWas({ apply, clear, close }: { apply(change: Change): void; clear(): void; close(): void }) {
  const [addText, setAddText] = useState("");
  const add = () => {
    apply((n) => n + 1);
    setAddText("");
  };
  const done = () => {
    close();
    apply((n) => n);
  };
  const move = () => {
    close();
    void apply((n) => n - 1);
  };
  const confirm = () => {
    close();
    void clear();
  };
  return [addText, add, done, move, confirm];
}
export function Shapes({ apply, close }: { apply(change: Change): Promise<boolean>; close(): void }) {
  const [name, setName] = useState("x");
  const ignored = async () => {
    await apply((n) => n);
    close();
  };
  const other = async () => {
    void apply((n) => n);
    if (await Promise.resolve(true)) close();
  };
  const second = async () => {
    if (await apply((n) => n)) {
      void apply((n) => n + 1);
      close();
    }
  };
  const put = apply;
  const renamed = () => {
    void put((n) => n).then(() => undefined);
    setName("");
  };
  const updater = async (doc: Updatable<number>) => {
    if (await updateDocument(() => doc, (n) => n)) close();
  };
  return [name, ignored, other, second, renamed, updater];
}
export function BesideTheHook({ apply, close }: { apply(change: Change): Promise<boolean>; close(): void }) {
  const { send: write } = useDialogWrite(close);
  const [name, setName] = useState("x");
  const closed = () => {
    write(() => apply((n) => n));
    close();
  };
  const emptied = () => {
    write(() => apply((n) => n), { stay: true });
    setName("");
  };
  return [name, closed, emptied];
}
export function Chained({ apply, close }: { apply(change: Change): Promise<boolean>; close(): void }) {
  const [name, setName] = useState("x");
  const closes = () => {
    void apply((n) => n).then(() => close());
  };
  const handed = () => {
    void apply((n) => n).then(close);
  };
  const empties = () => {
    void apply((n) => n).finally(() => setName(""));
  };
  const caught = () => {
    void apply((n) => n).catch(() => close());
  };
  const later = () => {
    void apply((n) => n)
      .then((ok) => ok)
      .finally(() => {
        setName("");
      });
  };
  return [name, closes, handed, empties, caught, later];
}
`;

test("D4: the write and act check finds a function that writes and then closes or empties a field itself: origin/main's Add, Done, Move and Clear, the shapes a data-flow check let pass, an act beside the hook, and one chained on a write", () => {
  const found = writesAndActs(new Map([[join(CLIENT, "write-shapes.tsx"), WRITE_SHAPES]]));
  assert.deepEqual(found.filter((f) => f.startsWith("client/write-shapes.tsx:")).sort(), [
    "client/write-shapes.tsx:AsItWas.add",
    "client/write-shapes.tsx:AsItWas.confirm",
    "client/write-shapes.tsx:AsItWas.done",
    "client/write-shapes.tsx:AsItWas.move",
    "client/write-shapes.tsx:BesideTheHook.closed",
    "client/write-shapes.tsx:BesideTheHook.emptied",
    "client/write-shapes.tsx:Chained.caught",
    "client/write-shapes.tsx:Chained.closes",
    "client/write-shapes.tsx:Chained.empties",
    "client/write-shapes.tsx:Chained.handed",
    "client/write-shapes.tsx:Chained.later",
    "client/write-shapes.tsx:Shapes.ignored",
    "client/write-shapes.tsx:Shapes.other",
    "client/write-shapes.tsx:Shapes.renamed",
    "client/write-shapes.tsx:Shapes.second",
    "client/write-shapes.tsx:Shapes.updater",
  ]);
});

/**
 * Where a screen shows a reset other than from the offer it holds (D5), read with the type checker, no branch read:
 * in client/, a non-null assertion (`x!`) on an expression whose type is `ResetOffer | null` (or `| undefined`), an
 * offer taken where there may be none; and outside client/settings-update.ts, a comparison of a `status` (a
 * property, or a name, so also one destructured) with the literal "invalid", by `===`, `!==`, `==`, `!=` or a `case`
 * of a switch on it, a reset decided by a document's state instead of by `resetOffered`. Each as `file:line: code`;
 * `files` (absolute path to code) are read instead of, or beside, the files of those paths.
 */
function offerShortcuts(files: ReadonlyMap<string, string> = new Map()): string[] {
  const program = clientProgram(files);
  const checker = program.getTypeChecker();
  const home = join(CLIENT, "settings-update.ts");
  const isOffer = (type: ts.Type) =>
    type
      .getSymbol()
      ?.declarations?.some(
        (d) => ts.isInterfaceDeclaration(d) && d.name.text === "ResetOffer" && d.getSourceFile().fileName === home,
      ) ?? false;
  /** A type that may hold an offer or none. */
  const maybeOffer = (type: ts.Type) =>
    type.isUnion() &&
    type.types.some(isOffer) &&
    type.types.some((t) => (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0);
  const isStatus = (node: ts.Expression): boolean => {
    const inner = unwrapped(node);
    if (ts.isPropertyAccessExpression(inner)) return inner.name.text === "status";
    if (ts.isElementAccessExpression(inner))
      return ts.isStringLiteralLike(inner.argumentExpression) && inner.argumentExpression.text === "status";
    return ts.isIdentifier(inner) && inner.text === "status";
  };
  const isInvalid = (node: ts.Expression) => {
    const inner = unwrapped(node);
    return ts.isStringLiteralLike(inner) && inner.text === "invalid";
  };
  const comparisons = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ]);
  const found = (node: ts.Node, file: ts.SourceFile): boolean => {
    if (ts.isNonNullExpression(node)) return maybeOffer(checker.getTypeAtLocation(node.expression));
    if (file.fileName === home) return false;
    if (ts.isBinaryExpression(node) && comparisons.has(node.operatorToken.kind)) {
      return (isStatus(node.left) && isInvalid(node.right)) || (isInvalid(node.left) && isStatus(node.right));
    }
    return ts.isCaseClause(node) && isInvalid(node.expression) && isStatus(node.parent.parent.expression);
  };
  return program
    .getSourceFiles()
    .filter((file) => file.fileName.startsWith(`${CLIENT}/`))
    .flatMap((file) =>
      nodesIn(file)
        .filter((node) => found(node, file))
        .map((node) => {
          const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          const code = ts.isCaseClause(node) ? `case ${node.expression.getText()}:` : node.getText();
          return `client/${file.fileName.slice(CLIENT.length + 1)}:${line}: ${code}`;
        }),
    );
}

test("D5: a screen shows a reset only from its offer: in client/ no offer taken with ! where there may be none, and no status compared with the literal invalid outside client/settings-update.ts", () => {
  assert.deepEqual(offerShortcuts(), []);
});

/**
 * A screen in a file of its own beside the client's (`client/offer-shapes.tsx`, held in memory): the reviewer's shape
 * (a reset shown for an offer or for a failed read, the offer then taken with `!`), an offer held in a variable that
 * may be unset, and a status compared with "invalid" however written; beside them what passes: an offer narrowed by a
 * check, and a status compared with another state.
 */
const OFFER_SHAPES = `import type { SettingsHandle } from "./settings-store";
import { resetAndSay, resetOffered, type ResetOffer } from "./settings-update";
type Toast = { error(text: string): void };
export function Reviewed(settings: SettingsHandle, toast: Toast) {
  const resetOffer = resetOffered(settings);
  const reset = resetOffer !== null || settings.status === "error" ? () => void resetAndSay(resetOffer!, toast) : null;
  let held: ResetOffer | undefined;
  const later = () => void resetAndSay(held!, toast);
  const shown = resetOffer !== null ? () => void resetAndSay(resetOffer, toast) : null;
  const reload = settings.status === "error";
  return [reset, later, shown, reload];
}
export function Compared(settings: SettingsHandle) {
  const asked = settings.status === "invalid";
  const flipped = "invalid" != (settings["status"]);
  const { status } = settings;
  const named = status !== "invalid";
  return [asked, flipped, named];
}
export function Switched(settings: SettingsHandle): string {
  switch (settings.status) {
    case "invalid":
      return "reset";
    default:
      return "";
  }
}
`;

test("D5: the offer check finds the reviewer's shape, an offer taken with ! where there may be none, and a status compared with the literal invalid however written", () => {
  const found = offerShortcuts(new Map([[join(CLIENT, "offer-shapes.tsx"), OFFER_SHAPES]]));
  assert.deepEqual(
    found.filter((f) => f.startsWith("client/offer-shapes.tsx:")),
    [
      "client/offer-shapes.tsx:6: resetOffer!",
      "client/offer-shapes.tsx:8: held!",
      'client/offer-shapes.tsx:14: settings.status === "invalid"',
      'client/offer-shapes.tsx:15: "invalid" != (settings["status"])',
      'client/offer-shapes.tsx:17: status !== "invalid"',
      'client/offer-shapes.tsx:22: case "invalid":',
    ],
  );
});

/** A dialog's writes through `sendDialogWrite` (the logic of the hook `useDialogWrite`), and what they did, in order. */
function dialogWrites() {
  const state = { busy: false, mounted: true };
  const did: string[] = [];
  /** A write whose answer the test gives later. */
  const pending = (name: string) => {
    let answer: (ok: boolean) => void = () => {};
    const write = () => (did.push(name), new Promise<boolean>((resolve) => (answer = resolve)));
    return { write, answer: (ok: boolean) => answer(ok) };
  };
  const send = (write: () => Promise<boolean>, after?: AfterWrite) =>
    sendDialogWrite(
      state,
      (busy) => void did.push(busy ? "busy" : "idle"),
      () => void did.push("close"),
      write,
      after,
    );
  return { state, did, pending, send, then: () => void did.push("then") };
}

test("D4: a dialog's write closes it or runs its then only once the write answered true; on false the dialog and its field stay", async () => {
  for (const [answer, stay, expected] of [
    [false, false, ["busy", "write", "idle"]],
    [false, true, ["busy", "write", "idle"]],
    [true, false, ["busy", "write", "idle", "then", "close"]],
    [true, true, ["busy", "write", "idle", "then"]],
  ] as const) {
    const d = dialogWrites();
    const w = d.pending("write");
    const sent = d.send(w.write, { then: d.then, stay });
    await Promise.resolve();
    assert.deepEqual(d.did, ["busy", "write"], "nothing acts before the write answered");
    w.answer(answer);
    await sent;
    assert.deepEqual(d.did, expected, `answer ${answer}, stay ${stay}`);
    assert.equal(d.state.busy, false);
  }
  // Without `then`, true closes; a write that answers anything but true counts as false.
  const d = dialogWrites();
  await d.send(async () => true);
  await d.send(async () => "yes" as unknown as boolean);
  assert.deepEqual(d.did, ["busy", "idle", "close", "busy", "idle"]);
});

test("D4: a dialog's write refuses a second write while one runs, and once the dialog is gone a late answer does nothing", async () => {
  const d = dialogWrites();
  const add = d.pending("add");
  const done = d.pending("done");
  const adding = d.send(add.write, { then: d.then, stay: true });
  // Done pressed while Add's write runs: not sent, so it cannot repeat Add's change.
  void d.send(done.write);
  await Promise.resolve();
  assert.deepEqual(d.did, ["busy", "add"]);
  add.answer(true);
  await adding;
  assert.deepEqual(d.did, ["busy", "add", "idle", "then"]);
  // Once Add answered, Done is sent.
  const doing = d.send(done.write);
  done.answer(true);
  await doing;
  assert.deepEqual(d.did.slice(4), ["busy", "done", "idle", "close"]);

  // A dialog cancelled while its write runs: the late answer closes nothing (a dialog opened since stays) and
  // empties no field, and the busy flag of a dialog no longer shown is not set.
  for (const answer of [true, false]) {
    const gone = dialogWrites();
    const w = gone.pending("write");
    const sent = gone.send(w.write, { then: gone.then });
    gone.state.mounted = false;
    w.answer(answer);
    await sent;
    assert.deepEqual(gone.did, ["busy", "write"], `answer ${answer}`);
    assert.equal(gone.state.busy, false);
  }
});

test("D4: a dialog's write that rejects or throws counts as false: the dialog and its field stay, busy clears, and nothing rejects", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  for (const write of [
    async (): Promise<boolean> => Promise.reject(new Error("write rejected")),
    (): Promise<boolean> => {
      throw new Error("write threw");
    },
  ]) {
    const d = dialogWrites();
    try {
      await d.send(write, { then: d.then });
    } catch (error) {
      assert.fail(`the dialog's write rejected: ${String(error)}`);
    }
    assert.deepEqual(d.did, ["busy", "idle"]);
    assert.equal(d.state.busy, false);
    // The next write is sent.
    await d.send(async () => true);
    assert.deepEqual(d.did, ["busy", "idle", "busy", "idle", "close"]);
  }
  // Each error leaves one log line with its message.
  assert.deepEqual(
    logged.mock.calls.map((c) => /write (rejected|threw)/.exec(c.arguments.map(String).join(" "))?.[0]),
    ["write rejected", "write threw"],
  );
});

test("D5: a reset of a document that is not invalid when it is called writes nothing and answers false", async () => {
  // Only an invalid document is offered a reset; a document in any other state has no offer to reset it with.
  for (const status of ["loading", "error", "ready", "invalid"]) {
    let resets = 0;
    const offer = resetOffered({ status, reset: async () => (resets++, true) });
    assert.equal(offer !== null, status === "invalid", status);
    if (offer !== null) assert.equal(await resetDocument(offer), true);
    assert.equal(resets, status === "invalid" ? 1 : 0, status);
  }
  // The status counts at the moment of the call, not when the reset was offered: a document read again meanwhile
  // (or one whose read failed, its last values still there, or one that loads) is not reset.
  for (const now of ["ready", "error", "loading"]) {
    let resets = 0;
    const document = { status: "invalid", reset: async () => (resets++, true) };
    const offer = offerFor(document);
    document.status = now;
    assert.equal(await resetDocument(offer), false, now);
    await resetAndSay(offer, { error: () => {} });
    assert.equal(resets, 0, now);
  }
});

test("D5: a reset takes only an offer resetOffered made: a document, a screen's settings state or an object made elsewhere is none", async () => {
  const document: Resettable = { status: "invalid", reset: async () => true };
  const toast = { error: () => {} };
  // What the type checker refuses (`npm run typecheck` reads this file); never run.
  const refused = (settings: SettingsHandle) => {
    // @ts-expect-error A document is no offer: a screen resets only what it was offered.
    void resetDocument(document);
    // @ts-expect-error A screen's settings state is no offer.
    void resetDocument(settings);
    // @ts-expect-error Neither is it for the screens' reset.
    void resetAndSay(settings, toast);
    const made = { document, status: "invalid", reset: document.reset };
    // @ts-expect-error An object made elsewhere is none, whatever it holds.
    void resetDocument(made);
  };
  assert.equal(typeof refused, "function");
  // Past the type checker (a cast), an object that is no offer, or none, resets nothing and answers false.
  let resets = 0;
  const forged = { status: "invalid", reset: async () => (resets++, true) } as unknown as ResetOffer;
  assert.equal(await resetDocument(forged), false);
  assert.equal(await resetDocument(null as unknown as ResetOffer), false);
  assert.equal(resets, 0);
  // The key an offer holds its document under stays in client/settings-update.ts: no symbol is exported, so no
  // other module builds an offer.
  const exported = await import("../client/settings-update");
  assert.deepEqual(
    Object.entries(exported)
      .filter(([, value]) => typeof value === "symbol")
      .map(([name]) => name),
    [],
  );
});

test("D4: a write or reset that fails by an error answers false and leaves one log line with the error's message, never a value of the document", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const doc: Updatable<Values> = {
    status: "ready",
    values: { n: 987654 },
    revision: "r1",
    save: async () => true,
    reload: async () => {},
  };
  const ok = await updateDocument(
    () => doc,
    (v) => {
      throw new TypeError(`change failed`, { cause: v });
    },
  );
  assert.equal(ok, false);
  assert.equal(logged.mock.callCount(), 1);
  const line = logged.mock.calls[0]!.arguments.map(String).join(" ");
  assert.match(line, /change failed/);
  assert.doesNotMatch(line, /987654/);
  assert.equal(
    await resetDocument(offerFor({ status: "invalid", reset: async () => Promise.reject(new Error("reset failed")) })),
    false,
  );
  assert.equal(logged.mock.callCount(), 2);
  assert.match(logged.mock.calls[1]!.arguments.map(String).join(" "), /reset failed/);
  // A thrown value that is no Error is not written out: it could be anything.
  await updateDocument(
    () => doc,
    () => {
      throw doc.values;
    },
  );
  assert.equal(logged.mock.callCount(), 3);
  assert.doesNotMatch(logged.mock.calls[2]!.arguments.map(String).join(" "), /987654/);
  // A save that answers false is no error: nothing is logged.
  assert.equal(
    await updateDocument(
      () => ({ ...doc, save: async () => false, reload: async () => Promise.reject(new Error("x")) }),
      (v) => ({ ...v }),
    ),
    false,
  );
  assert.equal(logged.mock.callCount(), 4, "the reload's rejection is logged, the false save is not");
});

test("D4: a change that leaves the document as it is (the same object) writes nothing and answers true", async () => {
  let saved = 0;
  const doc: Updatable<Values> = {
    status: "ready",
    values: { n: 1 },
    revision: "r1",
    save: async () => (saved++, true),
    reload: async () => {},
  };
  assert.equal(
    await updateDocument(
      () => doc,
      (v) => v,
    ),
    true,
  );
  assert.equal(saved, 0);
});

test("D4: a change that may be refused writes nothing when refused, and says one sentence: the refusal's, or that the write failed", async (t) => {
  // The rejected saves' log lines stay out of the test output.
  t.mock.method(console, "error", () => {});
  await fc.assert(
    fc.asyncProperty(
      // Per attempt: whether the change is refused there, and how the save answers.
      fc.array(fc.record({ refused: fc.boolean(), save: fc.constantFrom("saved", "conflict", "rejects") }), {
        minLength: 3,
        maxLength: 3,
      }),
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
        const said = await updateChanged<Values>(
          (change) => updateDocument(doc, change),
          (v) =>
            attempts[v.n]!.refused
              ? { values: v, problem: `refused at ${v.n}` }
              : { values: { n: v.n + 10 }, problem: null },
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
        assert.ok(
          saves.every((i) => !attempts[i]!.refused),
          "a refused change is never saved",
        );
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
    await resetAndSay(offerFor({ status: "invalid", reset }), { error: (text) => void errors.push(text) });
    assert.deepEqual(errors, said);
  }
});

test("one home per text: the failed settings save and reset are each written once, in client/settings-update.ts", () => {
  const files = sourcesIn(["client", "shared"]);
  for (const text of ["Could not save the settings", "Could not restore the default settings"]) {
    const found = files.flatMap(([file, code]) =>
      nodesIn(parseSource(file, code))
        .filter((node) => ts.isStringLiteralLike(node) && node.text === text)
        .map(() => file),
    );
    assert.deepEqual(found, ["client/settings-update.ts"], text);
  }
});
