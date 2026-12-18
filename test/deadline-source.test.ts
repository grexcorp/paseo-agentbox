// The source check of remaining times (docs/classes/request-without-deadline.md): every remaining time lives in
// `server/deadline.ts`, and every clock reading in the real time adapter, `server/time.ts`. Read as the compiler parses
// the code, it catches these shapes, and only these: a read of `performance.now` and a call `Date.now()` anywhere in
// `server/` and `shared/` but the time adapter (a reference to `Date.now` as a wall clock handed on, `now = Date.now`, stays allowed), and a
// `Math.max(<number literal>, …)` whose other argument subtracts with a clock reading in it (a call of `now()`,
// `Date.now()` or `performance.now()`): a remaining time with a floor. A floor on a difference of values read earlier
// (`Math.max(0, end - started)`) is not caught by this check.
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { nodesIn, parseSource } from "./source-code";
import { sourcesIn } from "./sources";

const TIME = "server/time.ts";

/** Whether `node` reads `object.name` (`performance.now`, `Date.now`). */
const isAccessOf = (node: ts.Node, object: string, name: string): node is ts.PropertyAccessExpression =>
  ts.isPropertyAccessExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === object &&
  node.name.text === name;

/** Whether `node` is a clock reading: a call of `now()`, `x.now()`, `Date.now()` or `performance.now()`. */
const isClockReading = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ((ts.isIdentifier(node.expression) && node.expression.text === "now") ||
    (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "now"));

/** Whether `node` holds a subtraction with a clock reading in it. */
const isTimeDifference = (node: ts.Node): boolean =>
  nodesIn(node).some(
    (n) =>
      ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.MinusToken && nodesIn(n).some(isClockReading),
  );

/** The breaks in `code` of `file`, as `file:line: why`. */
function breaks(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const found: string[] = [];
  const at = (node: ts.Node, why: string) =>
    found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${why}`);
  for (const node of nodesIn(source)) {
    if (file !== TIME && isAccessOf(node, "performance", "now"))
      at(node, "reads performance.now; time is read through a Clock of server/time.ts");
    if (file !== TIME && ts.isCallExpression(node) && isAccessOf(node.expression, "Date", "now")) {
      at(node, "calls Date.now(); time is read through a Clock of server/time.ts, a wall clock is handed in");
    }
    if (
      ts.isCallExpression(node) &&
      isAccessOf(node.expression, "Math", "max") &&
      node.arguments.some((arg) => ts.isNumericLiteral(arg)) &&
      node.arguments.some(isTimeDifference)
    ) {
      at(node, "raises a remaining time to a floor; after its deadline nothing begins (server/deadline.ts)");
    }
  }
  return found;
}

test("deadline source check: outside server/time.ts, nothing in server/ or shared/ reads performance.now or calls Date.now(), and nothing raises a difference with a clock reading to a floor with Math.max(<number literal>, ...)", () => {
  const found = sourcesIn(["server", "shared"]).flatMap(([file, code]) => breaks(file, code));
  assert.deepEqual(found, []);
});

test("deadline source check: it finds the floors and clock readings that once let calls begin after their limit, and leaves a wall clock handed on alone", () => {
  // The old remaining time of the Switchboard part's turn handler and RPCs.
  assert.equal(
    breaks(
      "server/switchboard/index.ts",
      "const end = performance.now() + ms;\nconst left = () => Math.max(1, Math.floor(end - performance.now()));\n",
    ).length,
    3,
  );
  // The old step limit of the connection test, on an injected clock.
  assert.deepEqual(
    breaks(
      "server/connection-test.ts",
      "const signal = () => timeoutSignal(Math.max(500, Math.min(step, total - (now() - started))));\n",
    ),
    [
      "server/connection-test.ts:1: raises a remaining time to a floor; after its deadline nothing begins (server/deadline.ts)",
    ],
  );
  assert.equal(breaks("server/a.ts", "const left = Math.max(0, deps.clock.now() - started);\n").length, 1);
  assert.equal(breaks("shared/a.ts", "const at = Date.now();\n").length, 1);
  // A wall clock handed on, a floor of a count, and the time adapter itself are allowed.
  assert.deepEqual(
    breaks(
      "server/a.ts",
      "class A { constructor(private readonly now: () => number = Date.now) {} }\nconst left = Math.max(0, 100 - used);\n",
    ),
    [],
  );
  assert.deepEqual(breaks(TIME, "const at = performance.now();\nconst wall = Date.now();\n"), []);
});
