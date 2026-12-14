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
  await assert.rejects(until(() => false, "something that never happens", { timeoutMs: 50 }), /waited 50 ms, still not true: something that never happens/);
});

/**
 * Fixed waits per file of the tests and their helpers (every script file in test/ and its folders but the programs in
 * test/fixtures/, which the tests start), as many as there are today; lower a number when a wait goes. The rule:
 * CONTRIBUTING.md, "Known classes", the row on tests that sleep a fixed time.
 */
const FIXED_WAITS: Readonly<Record<string, number>> = {
  "box-actions.test.ts": 12,
  "box-source.test.ts": 12,
  "claude.plugin.test.ts": 10,
  "connection-test.test.ts": 7,
  "credentials.test.ts": 11,
  "plugin.test.ts": 114,
  "proxy-ca.test.ts": 5,
  "session-model.ts": 11,
  "session.model.test.ts": 2,
  "stop.test.ts": 43,
};

/** The sleep helpers the tests write; `setTimeout` is a timer too. */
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
    const arithmetic = [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken];
    return arithmetic.includes(node.operatorToken.kind) && fixedNumber(node.left) && fixedNumber(node.right);
  }
  return false;
}

/** A call of a timer: a sleep helper (`SLEEPS`) or `setTimeout`, with whatever time. */
const isTimer = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && (calleeName(node) === "setTimeout" || SLEEPS.has(calleeName(node) ?? ""));

/** A fixed sleep: a sleep helper with no time (its default) or a number written in place, or a `setTimeout` whose last argument is one. */
function isFixedSleep(node: ts.Node): boolean {
  if (!isTimer(node)) return false;
  const last = node.arguments.at(-1);
  if (calleeName(node) === "setTimeout") return last !== undefined && fixedNumber(last);
  return node.arguments.length === 0 || (node.arguments.length === 1 && last !== undefined && fixedNumber(last));
}

const COMPARISONS = [ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken];

/**
 * A fixed polling loop: a loop bounded by a count (a `for` that counts with its third part, or any loop whose condition
 * compares with a number written in place) with a timer inside, whatever its time; its count times its sleep is a fixed
 * deadline. A loop over items (`for … of`) is not one, and neither is `until`, which waits by the time that passed.
 */
function isFixedLoop(node: ts.Node): boolean {
  let condition: ts.Expression | undefined;
  if (ts.isForStatement(node)) {
    if (node.incrementor !== undefined) return nodesIn(node.statement).some(isTimer) || (node.condition !== undefined && nodesIn(node.condition).some(isTimer));
    condition = node.condition;
  } else if (ts.isWhileStatement(node) || ts.isDoStatement(node)) condition = node.expression;
  else return false;
  if (condition === undefined) return false;
  const counted = nodesIn(condition).some(
    (n) => ts.isBinaryExpression(n) && COMPARISONS.includes(n.operatorToken.kind) && (fixedNumber(n.left) || fixedNumber(n.right)),
  );
  return counted && nodesIn(node).some(isTimer);
}

/** The fixed waits in `source` of `file`, read as the compiler parses it: fixed sleeps and fixed polling loops, each once. */
function fixedWaits(file: string, source: string): number {
  return nodesIn(parseSource(file, source)).filter((node) => isFixedSleep(node) || isFixedLoop(node)).length;
}

test("a fixed sleep is counted whatever the timer runs, a measured one is not, and code in a string or a comment is no sleep", () => {
  const count = (source: string) => fixedWaits("probe.ts", source);
  assert.equal(count("await new Promise((r) => setTimeout(() => r(), 1_000));"), 1);
  assert.equal(count("await new Promise((r) => setTimeout(r, 1_000)); await settle(2 * 500); await wait(400); await settle();"), 4);
  assert.equal(count("await new Promise((r) => timers.setTimeout(r, (20)));"), 1);
  assert.equal(count("await new Promise((r) => setTimeout(r, ms)); await waitAsLongAgain(Date.now() - started); await settle(everyMs);"), 0);
  assert.equal(count("const text = 'await settle(100)'; // await wait(400)\n/* setTimeout(r, 20) */"), 0);
});

test("a fixed polling loop is counted like a fixed sleep: a loop bounded by a count with a timer inside; until is not", () => {
  const count = (source: string) => fixedWaits("probe.ts", source);
  // The shapes the box tests had, each a loop and a fixed sleep inside it.
  assert.equal(count("for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));"), 2);
  assert.equal(count("for (let i = 0; i < 50 && alive(pid); i++) await wait(20);"), 2);
  // The count and the sleep need not be numbers in place, nor the loop a for.
  assert.equal(count("for (let i = 0; i < tries; i++) { if (done()) break; await settle(everyMs); }"), 1);
  assert.equal(count("let n = 0;\nwhile (!done() && n++ < 200) await wait(pace);"), 1);
  assert.equal(count("let n = 0;\ndo { await delay(pace); } while (++n <= 3 && !done());"), 1);
  // Waiting by the time that passed, or a loop over items or without a timer, is no fixed loop.
  assert.equal(count("await until(() => done(), 'done');"), 0);
  assert.equal(count("for (const step of steps) await settle(everyMs);"), 0);
  assert.equal(count("for (let i = 0; i < 3; i++) assert.equal(await read(), null);"), 0);
  assert.equal(count("while (Date.now() < deadline) await settle(everyMs);"), 0);
});

test("no new fixed waits in the tests: they wait until what they assert holds", () => {
  const found = Object.fromEntries(
    sourcesIn(["test"])
      .filter(([path]) => !path.startsWith("test/fixtures/"))
      .map(([path, source]) => [path.slice("test/".length), fixedWaits(path, source)] as const)
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  assert.deepEqual(found, FIXED_WAITS, "fixed waits per test file; wait with until() instead, and lower a number when a wait goes");
});
