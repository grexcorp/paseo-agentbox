// The Switchboard part's module rules (Switchboard's `scripts/check-rules.mjs` and its test, here as a source
// check over `server/switchboard/`), read as the compiler parses the code (`test/source-code.ts`):
// - Paseo changes only in `writes.ts`: the calls `PASEO_CALLS` marks `"change"`, a notification (`notify`) and the
//   CLI's create and delete (their argv builders), however they are reached.
// - Paseo reads only in `reads.ts`, which gives each its time limit: the calls `PASEO_CALLS` marks `"read"`, an
//   agent's `timeline`, a settings `read` and the CLI's schedule list (its argv builder).
// - Log lines and errors are built only in `texts.ts`, and none carries an error's own text: elsewhere, no `log`
//   with a literal, no error built, called, defined or `super()`, no console; everywhere, no read of `message` or
//   `stack` and no throw of a literal.
// - The CLI's runner (`PaseoCli`) is named only in `reads.ts` and `writes.ts`, and in `index.ts`, which hands it on.
// - `within(` is called only in `reads.ts` and in the body of `timedWrite` in `writes.ts`.
// - In `writes.ts`, in every function that awaits a decision (a call of a function named `decide…`), the last await
//   before each write is a decision: no other await lies between the decision's reads and the write (the class rule
//   "the last read before a write decides", docs/invariants.md SR10). A function that awaits no decision makes one of
//   the writes that need no read (`writes.ts` names them) or is a helper a deciding function calls.
// - In `writes.ts`, in every function of stage 1's writes (one with a parameter typed `RunWriteDeps`), each write
//   comes after a call of `stopped()` in the same function with no await between them, so stage 1 asks the stop right
//   before its call and logs the stop's begin as such, not as a failed write (docs/invariants.md SR11).
// - In `requests.ts`, a route reads nothing of Paseo itself: a call of the request's reads (`reads.…(`) lies only in
//   `identify`, so whatever a route answers or writes rests on its decision's reads (`request-decision.ts`). And an
//   answer that gives out Paseo's data (`DATA_ANSWERS`) has a decision as the last await before it in its function:
//   nothing is awaited between the decision's reads and the answer (SR10's rule for answers, SS9).
// - In `keys.ts`, the data folder is written (`writeTogether`, `remove`) only in `open`, for a first start's secret,
//   or in a function with a parameter typed `KeyCheck` whose first await is that check and whose other awaits before
//   the write are writes of the folder: a change of the keys asks the decision it rests on right before its files,
//   also after a wait in the keys' queue (SK7).
// A rule about a file that does not exist yet passes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { PASEO_CALLS } from "../server/stop";
import { RESPONSES } from "../server/switchboard/texts";
import { isRunnableFunction, nodesIn, parseSource, writesIn } from "./source-code";

const PART = join(import.meta.dirname, "..", "server", "switchboard");

const TEXTS = "texts.ts";
const WRITES = "writes.ts";
const READS = "reads.ts";
const INDEX = "index.ts";
const REQUESTS = "requests.ts";
const KEYS = "keys.ts";

/**
 * Where each answer of `RESPONSES` that is built from values gets them: what Paseo holds, given out after a decision
 * read it (`decision`), or what the request's own write made (`write`). The test below holds it to `RESPONSES`.
 */
const ANSWER_VALUES: Record<string, "decision" | "write"> = { listed: "decision", accepted: "write", scheduled: "write" };
/** The answers that give out Paseo's data. */
const DATA_ANSWERS = Object.keys(ANSWER_VALUES).filter((name) => ANSWER_VALUES[name] === "decision");
/** The writes of the part's data folder. */
const FOLDER_WRITES = { methods: ["writeTogether", "remove"], functions: [] };

const callsOfKind = (kind: "read" | "change") =>
  [...new Set(Object.values(PASEO_CALLS).flatMap((calls) => Object.entries(calls).filter(([, k]) => k === kind).map(([name]) => name)))];

/** The calls that change Paseo or reach the owner, and the CLI's changes. */
const CHANGES = { methods: [...callsOfKind("change"), "notify"], functions: ["scheduleCreateArgv", "scheduleDeleteArgv"] };
/** The reads of Paseo, of the settings and of the CLI's schedule list. */
const READ_CALLS = { methods: [...callsOfKind("read"), "timeline", "read"], functions: ["scheduleListArgv"] };

const ERROR_NAME = /(?:Error|Refused)$/;

/** The name a call or `new` names: `f` of `f(…)`, `g` of `a.g(…)`; null for any other form. */
function calleeName(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

const isLiteralText = (node: ts.Node | undefined) =>
  node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node));

/** Whether `node` lies in the body of a function declaration named `name`. */
function insideFunction(node: ts.Node, name: string): boolean {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name?.text === name) return true;
  }
  return false;
}

/** The function a node runs in: the nearest function around it, or null at the top level. */
function functionOf(node: ts.Node): ts.FunctionLikeDeclaration | null {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) if (isRunnableFunction(at)) return at;
  return null;
}

/** Whether `node` awaits a decision: `await decide…(…)`. */
const awaitsDecision = (node: ts.AwaitExpression) => ts.isCallExpression(node.expression) && /^decide/.test(calleeName(node.expression.expression) ?? "");

/** The writes in `code` (the part's `writes.ts`) whose function awaits a decision, but awaits something else last before the write. */
function undecidedWrites(code: string): string[] {
  const source = parseSource(WRITES, code);
  const awaits = nodesIn(source).filter(ts.isAwaitExpression);
  const breaks: string[] = [];
  for (const write of writesIn(new Map([[WRITES, code]]), CHANGES)) {
    // `writesIn` parses the code itself, so a function is known by where it lies.
    const inside = functionOf(write.node);
    if (inside === null) continue;
    const own = awaits.filter((a) => {
      const around = functionOf(a);
      return around !== null && around.pos === inside.pos && around.end === inside.end;
    });
    if (!own.some(awaitsDecision)) continue;
    const start = write.node.getStart();
    const before = own.filter((a) => a.end <= start).sort((a, b) => a.end - b.end);
    const last = before.at(-1);
    if (last === undefined || !awaitsDecision(last)) {
      breaks.push(`${WRITES}:${write.line}: ${write.write} comes after an await that is not its decision; decide right before the write`);
    }
  }
  return breaks;
}

/** The awaits of `code` that lie in the same function as `node`, by their place in the code. */
function ownAwaits(source: ts.SourceFile, node: ts.Node): ts.AwaitExpression[] {
  const inside = functionOf(node);
  if (inside === null) return [];
  return nodesIn(source)
    .filter(ts.isAwaitExpression)
    .filter((a) => {
      const around = functionOf(a);
      return around !== null && around.pos === inside.pos && around.end === inside.end;
    });
}

/** Whether `node` lies in the body of a function declaration or method named `name`. */
function inFunctionNamed(node: ts.Node, name: string): boolean {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name !== undefined && ts.isIdentifier(at.name) && at.name.text === name) return true;
  }
  return false;
}

/**
 * In `code` (the part's `requests.ts`): a call of the request's reads (a method other than `on` of something named
 * `reads`) outside `identify`, and an answer that gives out Paseo's data after an await that is not its decision.
 */
function undecidedAnswers(code: string): string[] {
  const source = parseSource(REQUESTS, code);
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const breaks: string[] = [];
  for (const node of nodesIn(source)) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) continue;
    const { expression: receiver, name } = node.expression;
    if (calleeName(receiver) === "reads" && name.text !== "on" && !inFunctionNamed(node, "identify")) {
      breaks.push(`${REQUESTS}:${lineOf(node)}: reads Paseo in a route; a route's reads are its decision's, in request-decision.ts`);
    }
    if (ts.isIdentifier(receiver) && receiver.text === "RESPONSES" && DATA_ANSWERS.includes(name.text)) {
      const start = node.getStart(source);
      const last = ownAwaits(source, node)
        .filter((a) => a.end <= start)
        .sort((a, b) => a.end - b.end)
        .at(-1);
      if (last === undefined || !awaitsDecision(last)) {
        breaks.push(`${REQUESTS}:${lineOf(node)}: RESPONSES.${name.text}( gives out Paseo's data after an await that is not its decision; answer right after the decision`);
      }
    }
  }
  return breaks;
}

/** Whether `fn` has a parameter typed `KeyCheck`; its name when it has. */
function keyCheckOf(fn: ts.FunctionLikeDeclaration): string | null {
  const param = fn.parameters.find((p) => p.type !== undefined && ts.isTypeReferenceNode(p.type) && ts.isIdentifier(p.type.typeName) && p.type.typeName.text === "KeyCheck");
  return param !== undefined && ts.isIdentifier(param.name) ? param.name.text : null;
}

/**
 * The writes of the data folder in `code` (the part's `keys.ts`) that do not ask their change's check right before:
 * outside `open`, a write whose function takes no `KeyCheck`, or awaits anything but that check first and writes of
 * the folder after it, before the write.
 */
function uncheckedKeyWrites(code: string): string[] {
  const source = parseSource(KEYS, code);
  const breaks: string[] = [];
  const isFolderWrite = (a: ts.AwaitExpression) => ts.isCallExpression(a.expression) && FOLDER_WRITES.methods.includes(calleeName(a.expression.expression) ?? "");
  for (const write of writesIn(new Map([[KEYS, code]]), FOLDER_WRITES)) {
    if (inFunctionNamed(write.node, "open")) continue;
    const inside = functionOf(write.node);
    const check = inside === null ? null : keyCheckOf(inside);
    const start = write.node.getStart();
    const before = ownAwaits(source, write.node)
      .filter((a) => a.end <= start)
      .sort((a, b) => a.end - b.end);
    const [first, ...rest] = before;
    const asksFirst = first !== undefined && ts.isCallExpression(first.expression) && ts.isIdentifier(first.expression.expression) && first.expression.expression.text === check;
    if (check === null || !asksFirst || !rest.every(isFolderWrite)) {
      breaks.push(`${KEYS}:${write.line}: ${write.write} writes the keys without asking its KeyCheck right before; take the change's check and await it first`);
    }
  }
  return breaks;
}

/** Whether `fn` is one of stage 1's writes: it has a parameter typed `RunWriteDeps`. */
const takesRunDeps = (fn: ts.FunctionLikeDeclaration) =>
  fn.parameters.some((p) => p.type !== undefined && ts.isTypeReferenceNode(p.type) && ts.isIdentifier(p.type.typeName) && p.type.typeName.text === "RunWriteDeps");

/** The writes in `code` (the part's `writes.ts`) of a stage 1 write function that does not ask `stopped()` after its last await before the write. */
function unaskedWrites(code: string): string[] {
  const source = parseSource(WRITES, code);
  const nodes = nodesIn(source);
  const awaits = nodes.filter(ts.isAwaitExpression);
  const asks = nodes.filter((n) => ts.isCallExpression(n) && calleeName(n.expression) === "stopped");
  const breaks: string[] = [];
  for (const write of writesIn(new Map([[WRITES, code]]), CHANGES)) {
    // `writesIn` parses the code itself, so a function is known by where it lies.
    const inside = functionOf(write.node);
    if (inside === null || !takesRunDeps(inside)) continue;
    const own = (node: ts.Node) => {
      const around = functionOf(node);
      return around !== null && around.pos === inside.pos && around.end === inside.end;
    };
    const start = write.node.getStart();
    const from = Math.max(inside.pos, ...awaits.filter((a) => own(a) && a.end <= start).map((a) => a.end));
    if (!asks.some((a) => own(a) && a.pos >= from && a.end <= start)) {
      breaks.push(`${WRITES}:${write.line}: ${write.write} in a stage 1 write without stopped() after the last await; ask the stop right before the write`);
    }
  }
  return breaks;
}

/** Every break of the rules in `files` (name in the part's folder to code), as `file:line: why`. */
function ruleBreaks(files: ReadonlyMap<string, string>): string[] {
  const breaks: string[] = [];
  const add = (file: string, line: number, why: string) => breaks.push(`${file}:${line}: ${why}`);
  for (const write of writesIn(files, CHANGES)) {
    if (write.file !== WRITES) add(write.file, write.line, `${write.write} changes Paseo or reaches the owner; make it in ${WRITES}`);
  }
  const writes = files.get(WRITES);
  if (writes !== undefined) breaks.push(...undecidedWrites(writes), ...unaskedWrites(writes));
  const requests = files.get(REQUESTS);
  if (requests !== undefined) breaks.push(...undecidedAnswers(requests));
  const keys = files.get(KEYS);
  if (keys !== undefined) breaks.push(...uncheckedKeyWrites(keys));
  for (const read of writesIn(files, READ_CALLS)) {
    if (read.file !== READS) add(read.file, read.line, `${read.write} reads Paseo; make it in ${READS}, where it gets its time limit`);
  }
  for (const [file, code] of files) {
    const source = parseSource(file, code);
    const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    for (const node of nodesIn(source)) {
      const parent = node.parent;
      if (file !== TEXTS) {
        if (ts.isCallExpression(node) && calleeName(node.expression) === "log" && isLiteralText(node.arguments[0])) {
          add(file, lineOf(node), `log() with a literal; build the line in ${TEXTS}`);
        }
        if (ts.isNewExpression(node) && ERROR_NAME.test(calleeName(node.expression) ?? "")) {
          add(file, lineOf(node), `builds an error; build it through a factory in ${TEXTS}`);
        }
        if (ts.isCallExpression(node) && ERROR_NAME.test(calleeName(node.expression) ?? "")) {
          add(file, lineOf(node), `calls an error class; build the error through a factory in ${TEXTS}`);
        }
        if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ExtendsKeyword && node.types.some((t) => ERROR_NAME.test(calleeName(t.expression) ?? ""))) {
          add(file, lineOf(node), `defines an error class; define it in ${TEXTS}`);
        }
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
          add(file, lineOf(node), `super() builds an error of any class; define the class in ${TEXTS}`);
        }
        if (ts.isIdentifier(node) && node.text === "console" && !(parent && ts.isPropertyAccessExpression(parent) && parent.name === node)) {
          add(file, lineOf(node), `writes to the console; log through the part's log with a line from ${TEXTS}`);
        }
      }
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
          ? node.argumentExpression.text
          : ts.isBindingElement(node) && parent && ts.isObjectBindingPattern(parent)
            ? (node.propertyName ?? node.name).getText(source)
            : null;
      if (key === "message" || key === "stack") {
        add(file, lineOf(node), "reads an error's message or stack; a text names the failure, not the error's own text");
      }
      if (ts.isThrowStatement(node) && isLiteralText(node.expression)) {
        add(file, lineOf(node), `throws a literal; throw an error built in ${TEXTS}`);
      }
      if (ts.isIdentifier(node) && node.text === "PaseoCli" && ![READS, WRITES, INDEX].includes(file)) {
        add(file, lineOf(node), `names the CLI's runner; run the CLI in ${READS} or ${WRITES}`);
      }
      if (ts.isCallExpression(node) && calleeName(node.expression) === "within" && file !== READS && !(file === WRITES && insideFunction(node, "timedWrite"))) {
        add(file, lineOf(node), `sets a Paseo call's time limit; a read goes in ${READS}, a write through timedWrite in ${WRITES}`);
      }
    }
  }
  return breaks.sort();
}

/** The part's source files as they are now. */
function partFiles(): Map<string, string> {
  return new Map(
    readdirSync(PART)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => [name, readFileSync(join(PART, name), "utf8")]),
  );
}

/** The breaks in a tree of the given files, beside a `texts.ts` that builds everything. */
const check = (files: Record<string, string>) => ruleBreaks(new Map(Object.entries({ [TEXTS]: "export const text = 1;\n", ...files })));

test("the part keeps its module rules", () => {
  const files = partFiles();
  assert.ok(files.has(READS) && files.has(INDEX) && files.has(TEXTS), "the part's modules are read");
  assert.deepEqual(ruleBreaks(files), []);
});

test("the rules take every call of PASEO_CALLS, by its kind", () => {
  assert.deepEqual(CHANGES.methods.sort(), ["archive", "create", "notify", "reload", "send", "setMetadata"]);
  assert.deepEqual(READ_CALLS.methods.sort(), ["list", "read", "refetch", "refresh", "snapshot", "timeline"]);
});

test("a rule about a file that does not exist yet passes", () => {
  assert.deepEqual(check({ "agent-schedules.ts": "export const rows = 1;\n" }), []);
});

for (const [what, line] of [
  ["an agent archive", "await paseo.agents.ref(id).archive();"],
  ["a send", 'await paseo.agents.ref(id).send(text, { activeTurnBehavior: "queue" });'],
  ["a metadata write", "await paseo.agents.ref(id).setMetadata(patch);"],
  ["an agent create", "await paseo.agents.create(options);"],
  ["a workspace archive by element access", 'await paseo.workspaces.ref(id)["archive"]();'],
  ["a write reached by destructuring", "const { setMetadata } = paseo.agents.ref(id);"],
  ["a notification", "await host.notify(input);"],
  ["a CLI create", "const argv = scheduleCreateArgv(input);"],
  ["a CLI delete under another name", 'import { scheduleDeleteArgv as remove } from "../paseo-cli";\nconst argv = remove(id);'],
] as const) {
  test(`outside ${WRITES}, ${what} is refused; in it, allowed`, () => {
    const code = `export const x = 1;\n${line}\n`;
    const breaks = check({ "stage1.ts": code });
    assert.ok(breaks.length > 0 && breaks.every((b) => b.startsWith("stage1.ts:")), breaks.join("\n"));
    assert.deepEqual(check({ [WRITES]: code }), []);
  });
}

for (const [what, line] of [
  ["an agent refresh", "await paseo.agents.ref(id).refresh();"],
  ["the agent list", "await paseo.agents.list({});"],
  ["the project list", "await paseo.projects.list();"],
  ["the provider snapshot", "await paseo.providers.snapshot();"],
  ["a timeline page", 'await paseo.agents.ref(id).timeline.refetch({ direction: "tail" });'],
  ["a settings read", "await settings.read();"],
  ["the CLI's schedule list", "const argv = scheduleListArgv();"],
] as const) {
  test(`outside ${READS}, ${what} is refused; in it, allowed`, () => {
    const code = `export const x = 1;\n${line}\n`;
    const breaks = check({ "stage2.ts": code });
    assert.ok(breaks.length > 0 && breaks.every((b) => b.startsWith("stage2.ts:2:")), breaks.join("\n"));
    assert.deepEqual(check({ [READS]: code }), []);
  });
}

test("a comment or a string that names a read, a write or the runner is no code", () => {
  const code = [
    "// paseo.agents.ref(id).archive() and settings.read() are made elsewhere; PaseoCli runs there.",
    "/* within(promise, 1) */",
    'export const note = "agents.list() and .setMetadata( and console.log and error.message";',
    "",
  ].join("\n");
  assert.deepEqual(check({ "stage1.ts": code }), []);
});

for (const [what, line] of [
  ["log() with a literal", 'deps.log("switchboard: started");'],
  ["log() with a template literal on the next line", "log(\n  `switchboard: ${id}`,\n);"],
  ["a new error", 'throw new Error("no folder");'],
  ["an error class called without new", "throw TypeError(`no folder ${1}`);"],
  ["an error class", "export class IncompleteListError extends Error {}"],
  ["super()", "export class Other extends Base { constructor() { super(); } }"],
  ["a write to the console", "console.error(failure);"],
] as const) {
  test(`outside ${TEXTS}, ${what} is refused`, () => {
    const breaks = check({ "stage1.ts": `export const x = 1;\n${line}\n` });
    assert.ok(breaks.length > 0 && breaks.every((b) => b.startsWith("stage1.ts:2:")), breaks.join("\n"));
  });
}

test(`in ${TEXTS}, error classes, literal texts and log lines are allowed, and a factory's error may be thrown elsewhere`, () => {
  const texts = [
    "class PluginError extends Error { constructor(readonly code: string, message: string) { super(message); } }",
    'export const listError = { incomplete: () => new PluginError("LIST", "The list did not end") };',
    'export const line = () => log("switchboard: started");',
    "",
  ].join("\n");
  const elsewhere = 'import { listError } from "./texts";\nexport function f(error: unknown) {\n  if (error instanceof TypeError) throw listError.incomplete();\n  throw error;\n}\n';
  assert.deepEqual(ruleBreaks(new Map([[TEXTS, texts], ["stage1.ts", elsewhere]])), []);
});

for (const [what, line] of [
  ["a read of an error's message", "const text = (error as Error).message;"],
  ["a read of a stack by element access", 'const text = (error as Error)["stack"];'],
  ["a message reached by destructuring", "const { message } = error as Error;"],
  ["a throw of a literal", 'throw "no folder";'],
] as const) {
  test(`everywhere, ${TEXTS} included, ${what} is refused`, () => {
    for (const file of ["stage1.ts", TEXTS]) {
      const breaks = check({ [file]: `export const x = 1;\n${line}\n` });
      assert.ok(breaks.some((b) => b.startsWith(`${file}:2:`)), `${file}: ${breaks.join("\n")}`);
    }
  });
}

test(`the CLI's runner is named only in ${READS}, ${WRITES} and ${INDEX}`, () => {
  const code = 'import type { PaseoCli } from "../paseo-cli";\nexport type Runner = PaseoCli;\n';
  const breaks = check({ "stage3.ts": code });
  assert.deepEqual(breaks.map((b) => b.split(":").slice(0, 2).join(":")), ["stage3.ts:1", "stage3.ts:2"]);
  for (const file of [READS, WRITES, INDEX]) assert.deepEqual(check({ [file]: code }), [], file);
});

test(`within( is called only in ${READS} and in the body of timedWrite in ${WRITES}; its definition is not a call`, () => {
  const definition = "export function within<T>(promise: Promise<T>, ms: number): Promise<T> {\n  return promise;\n}\n";
  assert.deepEqual(check({ "within.ts": definition, [READS]: "within(read(), 10);\n" }), []);
  const writes = "export function timedWrite<T>(write: Promise<T>, ms: number) {\n  return within(write, ms);\n}\nwithin(other(), 10);\n";
  assert.deepEqual(check({ [WRITES]: writes }), [
    `${WRITES}:4: sets a Paseo call's time limit; a read goes in ${READS}, a write through timedWrite in ${WRITES}`,
  ]);
  assert.equal(check({ "stage2.ts": "within(read(), 10);\n" }).length, 1);
});

test(`in ${WRITES}, a function that awaits a decision awaits nothing else between it and each write`, () => {
  const decided = [
    "export async function archiveIt(paseo: Paseo, id: string) {",
    "  const decision = changed(await decideRun(deps, event, paseo), id);",
    "  if (decision === null) return;",
    "  await timedWrite(paseo.agents.ref(id).archive(), 10, 'decided-before');",
    "}",
    "export async function discard(paseo: Paseo, id: string) {",
    "  await other();",
    "  await paseo.agents.ref(id).archive();",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [WRITES]: decided }), []);
  const between = [
    "export async function archiveIt(paseo: Paseo, id: string) {",
    "  const decision = await decideRun(deps, event, paseo);",
    "  const open = await reads.openAgents(true);",
    "  await paseo.workspaces.ref(id).archive();",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [WRITES]: between }), [
    `${WRITES}:4: .archive( comes after an await that is not its decision; decide right before the write`,
  ]);
  const before = "export async function pushIt(host: Host) {\n  await host.notify(push);\n  await decidePush(ctx);\n}\n";
  assert.deepEqual(check({ [WRITES]: before }), [`${WRITES}:2: .notify( comes after an await that is not its decision; decide right before the write`]);
  // Elsewhere the rule does not apply: writes are refused there anyway.
  assert.ok(check({ "stage1.ts": between }).every((b) => !b.includes("its decision")));
});

test(`in ${REQUESTS}, a route reads nothing itself, and an answer with Paseo's data comes right after its decision`, () => {
  const decided = [
    "async function identify(req: Req, reads: Reads) {",
    "  const now = await reads.agent(id);",
    "}",
    "async function listSchedules(ctx: RequestContext) {",
    "  const decided = await decideList(ctx);",
    "  return answered(RESPONSES.listed(decided.schedules.map(scheduleRow)));",
    "}",
    "const reads = deps.reads.on(paseo);",
    "",
  ].join("\n");
  assert.deepEqual(check({ [REQUESTS]: decided }), []);
  // The flaw this rule was made for: the list read in the route, the sender never looked up again after it.
  const read = [
    "async function listSchedules(ctx: RequestContext) {",
    "  const listed = await ctx.reads.scheduleList();",
    "  return answered(RESPONSES.listed(listed.rows.map(scheduleRow)));",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [REQUESTS]: read }), [
    `${REQUESTS}:2: reads Paseo in a route; a route's reads are its decision's, in request-decision.ts`,
    `${REQUESTS}:3: RESPONSES.listed( gives out Paseo's data after an await that is not its decision; answer right after the decision`,
  ]);
  const after = [
    "async function listSchedules(ctx: RequestContext) {",
    "  const decided = await decideList(ctx);",
    "  await tellOwner(ctx);",
    "  return answered(RESPONSES.listed(decided.schedules));",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [REQUESTS]: after }), [
    `${REQUESTS}:4: RESPONSES.listed( gives out Paseo's data after an await that is not its decision; answer right after the decision`,
  ]);
  // An answer of what the request's own write made needs no decision of its own.
  assert.deepEqual(check({ [REQUESTS]: "async function m(ctx: C) {\n  const made = await createIt(ctx);\n  return RESPONSES.accepted(made.id);\n}\n" }), []);
  assert.deepEqual(check({ [REQUESTS]: "async function m(ctx: C) {\n  const now = await deps.reads.settings();\n}\n" }), [
    `${REQUESTS}:2: reads Paseo in a route; a route's reads are its decision's, in request-decision.ts`,
  ]);
});

test("every answer built from values says where its values come from: a decision's reads or the request's own write", () => {
  const built = Object.entries(RESPONSES)
    .filter(([, value]) => typeof value === "function")
    .map(([name]) => name)
    .sort();
  assert.deepEqual(built, Object.keys(ANSWER_VALUES).sort());
});

test(`in ${KEYS}, a change of the keys asks its KeyCheck first, right before its files; only a first start's open writes without one`, () => {
  const checked = [
    "class Keys {",
    "  static async open(data: DataFolder) {",
    "    await data.remove(path);",
    "    await data.writeTogether(files);",
    "  }",
    "}",
    "async function writeSet(data: DataFolder, check: KeyCheck, hex: string | null) {",
    "  await check();",
    "  if (hex === null) await data.remove(path);",
    "  await data.writeTogether(files);",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [KEYS]: checked }), []);
  // The flaw this rule was made for: the decision made before the change waited in the queue, none asked in it.
  const queued = [
    "class Keys {",
    "  setTokenHash(hash: Buffer) {",
    "    return this.#change(async () => {",
    "      await this.#data.writeTogether(files);",
    "    });",
    "  }",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [KEYS]: queued }), [`${KEYS}:4: .writeTogether( writes the keys without asking its KeyCheck right before; take the change's check and await it first`]);
  const between = [
    "async function writeSet(data: DataFolder, check: KeyCheck) {",
    "  await check();",
    "  await other();",
    "  await data.writeTogether(files);",
    "}",
    "async function late(data: DataFolder, check: KeyCheck) {",
    "  await data.remove(path);",
    "  await check();",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [KEYS]: between }), [
    `${KEYS}:4: .writeTogether( writes the keys without asking its KeyCheck right before; take the change's check and await it first`,
    `${KEYS}:7: .remove( writes the keys without asking its KeyCheck right before; take the change's check and await it first`,
  ]);
});

test(`in ${WRITES}, a stage 1 write function asks stopped() after its last await, right before each write`, () => {
  const asked = [
    "export async function archiveIt(deps: RunWriteDeps, paseo: Paseo, id: string) {",
    "  const { now, cutOff } = await decideAgain(deps, paseo, id);",
    "  if (cutOff && deps.stopped()) return;",
    "  await timedWrite(paseo.agents.ref(id).archive(), 10, 'decided-before');",
    "}",
    "export async function discard(ctx: RequestContext, paseo: Paseo, id: string) {",
    "  await decideDiscard(ctx);",
    "  await paseo.agents.ref(id).archive();",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [WRITES]: asked }), []);
  const unasked = [
    "export async function archiveIt(deps: RunWriteDeps, paseo: Paseo, id: string) {",
    "  const { now } = await decideAgain(deps, paseo, id);",
    "  await paseo.agents.ref(id).archive();",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [WRITES]: unasked }), [
    `${WRITES}:3: .archive( in a stage 1 write without stopped() after the last await; ask the stop right before the write`,
  ]);
  // Asked before the decision's await only, or in a callback, the stop is not asked right before the write.
  const early = [
    "export async function pushIt(deps: RunWriteDeps, id: string) {",
    "  if (deps.stopped()) return;",
    "  const now = await decideAgain(deps, id);",
    "  const later = () => deps.stopped();",
    "  await deps.host.notify(now.push);",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(check({ [WRITES]: early }), [
    `${WRITES}:5: .notify( in a stage 1 write without stopped() after the last await; ask the stop right before the write`,
  ]);
  // Without an await before the write, a call of stopped() anywhere before it in the function counts.
  assert.deepEqual(check({ [WRITES]: "export async function markIt(deps: RunWriteDeps, paseo: Paseo) {\n  if (deps.stopped()) return;\n  await paseo.agents.ref('a').setMetadata({});\n}\n" }), []);
});
