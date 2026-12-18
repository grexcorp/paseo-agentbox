import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { until } from "./harness";
import { nodesIn, parseSource } from "./source-code";
import { sourcesIn } from "./sources";

/*
 * The test helpers themselves, and the rule that tests wait for what they assert instead of
 * sleeping a fixed time (CONTRIBUTING.md, "Known classes": timing-dependent tests).
 */

test("until resolves once the condition holds, and fails with what it waited for after the timeout", async () => {
  let calls = 0;
  await until(() => ++calls >= 3, "the third call");
  assert.equal(calls, 3);
  await until(async () => true, "an async condition");
  await assert.rejects(
    until(() => false, "something that never happens", { timeoutMs: 50 }),
    /waited 50 ms, still not true: something that never happens/,
  );
});

/**
 * Fixed waits per file of the tests and their helpers (every script file in test/ and its folders but the programs in
 * test/fixtures/, which the tests start), as many as there are today; lower a number when a wait goes. The rule:
 * CONTRIBUTING.md, "Known classes", the section on tests that sleep a fixed time.
 */
const FIXED_WAITS: Readonly<Record<string, number>> = {
  "claude.plugin.test.ts": 10,
  "connection-test.test.ts": 8,
  "credentials.test.ts": 11,
  "plugin.test.ts": 113,
  "proxy-ca.test.ts": 5,
  "session-model.ts": 14,
  "session.model.test.ts": 2,
  "stop.test.ts": 43,
};

/** The sleep helpers the tests write, by name; `setTimeout` is a timer too. A helper under another name is not seen. */
const SLEEPS = new Set(["settle", "wait", "sleep", "delay"]);

/** The name a call calls, also as a method (`timers.setTimeout`); null for any other callee. */
function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

/** A number written in the code: a literal, or one worked out from literals alone (`2 * 1_000`, `(500)`, `-1`). */
function fixedNumber(node: ts.Expression): boolean {
  if (ts.isNumericLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node)) return fixedNumber(node.expression);
  if (ts.isPrefixUnaryExpression(node)) return fixedNumber(node.operand);
  if (ts.isBinaryExpression(node)) {
    const arithmetic = [
      ts.SyntaxKind.PlusToken,
      ts.SyntaxKind.MinusToken,
      ts.SyntaxKind.AsteriskToken,
      ts.SyntaxKind.SlashToken,
    ];
    return arithmetic.includes(node.operatorToken.kind) && fixedNumber(node.left) && fixedNumber(node.right);
  }
  return false;
}

/** A call of a timer: a sleep helper (`SLEEPS`) or `setTimeout`, with whatever time; never `setInterval` or another name. */
const isTimer = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && (calleeName(node) === "setTimeout" || SLEEPS.has(calleeName(node) ?? ""));

/** A fixed sleep: a sleep helper with no time (its default) or a number written in place, or a `setTimeout` whose last argument is one. */
function isFixedSleep(node: ts.Node): boolean {
  if (!isTimer(node)) return false;
  const last = node.arguments.at(-1);
  if (calleeName(node) === "setTimeout") return last !== undefined && fixedNumber(last);
  return node.arguments.length === 0 || (node.arguments.length === 1 && last !== undefined && fixedNumber(last));
}

/** The one wait loop the tests share: the loop of `until` in test/harness.ts, which waits by the time that passed. */
function isUntilsOwnLoop(file: string, loop: ts.Node): boolean {
  const fn = ts.findAncestor(loop.parent, (n) => ts.isFunctionLike(n) || ts.isSourceFile(n));
  return (
    file === "test/harness.ts" &&
    fn !== undefined &&
    ts.isFunctionDeclaration(fn) &&
    fn.name?.text === "until" &&
    ts.isSourceFile(fn.parent)
  );
}

/**
 * A polling loop: any `for`, `while` or `do` loop with a timer inside, whatever its time and however it ends (a count
 * written or named, up or down, in its head or by a break, or the clock); a test waits with `until` instead. A loop over
 * items (`for … of`, `for … in`) is not one, and neither is the loop of `until` itself.
 */
function isPollingLoop(file: string, node: ts.Node): boolean {
  if (!ts.isForStatement(node) && !ts.isWhileStatement(node) && !ts.isDoStatement(node)) return false;
  return nodesIn(node).some(isTimer) && !isUntilsOwnLoop(file, node);
}

/**
 * The fixed waits in `source` of `file`, read as the compiler parses it: fixed sleeps and polling loops, each once.
 *
 * What it counts: a call named `setTimeout` (also as a method, `timers.setTimeout`, so `node:timers/promises`' own as
 * imported, as a namespace or at run time) whose last argument is a number written in place; a call named `settle`,
 * `wait`, `sleep` or `delay` (also `timers/promises`' `setTimeout` imported as one of them) with no argument or one
 * number written in place; and a `for`, `while` or `do` loop with a call of either name inside, whatever its time.
 * What it misses, as it reads names and the call's own arguments only: a sleep helper or an import of `setTimeout`
 * under another name (`pause`), a time held in a constant (it counts as measured), a `setTimeout` whose last argument
 * is not its time (`timers/promises`' `setTimeout(100, value)`, a value handed to the callback), a sleep helper with two
 * arguments, `setInterval` and `setImmediate`, and polling by recursion instead of a loop (only a fixed sleep inside it
 * counts). `until` with a short `timeoutMs` of its own is a deadline, not a wait, and is not counted.
 */
function fixedWaits(file: string, source: string): number {
  return nodesIn(parseSource(file, source)).filter((node) => isFixedSleep(node) || isPollingLoop(file, node)).length;
}

test("a fixed sleep is counted whatever the timer runs, one whose time is named or measured is not, and code in a string or a comment is no sleep", () => {
  const count = (source: string) => fixedWaits("probe.ts", source);
  assert.equal(count("await new Promise((r) => setTimeout(() => r(), 1_000));"), 1);
  assert.equal(
    count("await new Promise((r) => setTimeout(r, 1_000)); await settle(2 * 500); await wait(400); await settle();"),
    4,
  );
  assert.equal(count("await new Promise((r) => timers.setTimeout(r, (20)));"), 1);
  assert.equal(
    count(
      "await new Promise((r) => setTimeout(r, ms)); await waitAsLongAgain(Date.now() - started); await settle(everyMs);",
    ),
    0,
  );
  assert.equal(count("const text = 'await settle(100)'; // await wait(400)\n/* setTimeout(r, 20) */"), 0);
});

test("a polling loop is counted like a fixed sleep: any for, while or do with a call of setTimeout or a sleep helper inside, however it ends; until's own is not", () => {
  const count = (source: string, file = "probe.ts") => fixedWaits(file, source);
  // The shapes the box tests had, each a loop and a fixed sleep inside it.
  assert.equal(
    count("for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));"),
    2,
  );
  assert.equal(count("for (let i = 0; i < 50 && alive(pid); i++) await wait(20);"), 2);
  // However the loop ends: by a count written or named, counted up or down, in its head or by a break, or by the clock.
  assert.equal(count("for (let i = 0; i < tries; i++) { if (done()) break; await settle(everyMs); }"), 1);
  assert.equal(count("let n = 0;\nwhile (!done() && n++ < 200) await wait(pace);"), 1);
  assert.equal(count("let n = 0;\ndo { await delay(pace); } while (++n <= 3 && !done());"), 1);
  assert.equal(count("const TRIES = 100;\nlet n = 0;\nwhile (!done() && n++ < TRIES) await settle(everyMs);"), 1);
  assert.equal(count("let n = 0;\ndo { await wait(pace); } while (!done() && ++n < TRIES);"), 1);
  assert.equal(count("for (let i = 0; i < TRIES; ) { if (done()) break; await settle(everyMs); i++; }"), 1);
  assert.equal(count("let tries = 100;\nwhile (tries-- && !done()) await settle(everyMs);"), 1);
  assert.equal(count("let i = 0;\nfor (;;) { if (done() || ++i > 100) break; await settle(everyMs); }"), 1);
  assert.equal(count("while (Date.now() < deadline) await settle(everyMs);"), 1);
  assert.equal(count("for (let i = 0; i < steps.length; i++) await settle(measured);"), 1);
  // until waits for what a test names, and its own loop in test/harness.ts is the one wait loop the tests share.
  const ownLoop = "export async function until() {\n  while (!(await holds())) await settle(everyMs);\n}";
  assert.equal(count("await until(() => done(), 'done');"), 0);
  assert.equal(count(ownLoop, "test/harness.ts"), 0);
  assert.equal(count(ownLoop), 1);
  assert.equal(count(ownLoop.replace("until", "poll"), "test/harness.ts"), 1);
  // A loop over items, or one without a timer, is no polling loop.
  assert.equal(count("for (const step of steps) await settle(everyMs);"), 0);
  assert.equal(count("for (let i = 0; i < 3; i++) assert.equal(await read(), null);"), 0);
});

test("no new fixed waits in the tests: they wait until what they assert holds", () => {
  const found = Object.fromEntries(
    sourcesIn(["test"])
      .filter(([path]) => !path.startsWith("test/fixtures/"))
      .map(([path, source]) => [path.slice("test/".length), fixedWaits(path, source)] as const)
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  assert.deepEqual(
    found,
    FIXED_WAITS,
    "fixed waits per test file; wait with until() instead, and lower a number when a wait goes",
  );
});
