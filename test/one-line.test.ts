// One line per log entry (`shared/one-line.ts`): control characters, line and paragraph separators and
// bidi controls become one space. The cut of a value to its cap: `outside` in `test/log-text.test.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { LOG_PART_MAX, messageOf, oneLine } from "../shared/one-line";
import { BREAKS_A_LINE } from "./breaks-a-line";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261217, numRuns: 400 });

test("oneLine: line breaks, carriage returns, NUL, line and paragraph separators and bidi controls become one space, trimmed", () => {
  const cases: Array<[string, string]> = [
    ["ws-a\n[agent-vault] fake", "ws-a [agent-vault] fake"],
    ["a\r\nb", "a b"],
    ["a\rb", "a b"],
    ["a\u0000b", "a b"],
    ["a\tb", "a b"],
    ["a\u0085b", "a b"],
    ["a\u2028b", "a b"],
    ["a\u2029b", "a b"],
    ["a\u202Eb", "a b"],
    ["a\u200Fb\u061Cc", "a b c"],
    ["\u2066x\u2069", "x"],
    ["a\n\r\n\u2028\u202Eb", "a b"],
    ["\n  name  \r\n", "name"],
    ["plain text, Grüße 日本 😀", "plain text, Grüße 日本 😀"],
    ["", ""],
  ];
  for (const [input, expected] of cases) assert.equal(oneLine(input), expected, JSON.stringify(input));
});

const awkward = fc.constantFrom(
  "\n",
  "\r",
  "\u0000",
  "\t",
  "\u0085",
  "\u2028",
  "\u2029",
  "\u202E",
  "\u2066",
  "\u200F",
  " ",
  "a",
  "😀",
);
const text = fc.oneof(
  fc.string({ unit: "binary", maxLength: LOG_PART_MAX + 200 }),
  fc.string({ unit: awkward, maxLength: LOG_PART_MAX + 200 }),
);

test("oneLine: the result never holds a character that breaks a line", () => {
  fc.assert(
    fc.property(text, (value) => {
      const line = oneLine(value);
      assert.doesNotMatch(line, BREAKS_A_LINE);
      assert.equal(line, line.trim());
      assert.equal(oneLine(line), line);
    }),
    params,
  );
});

test("messageOf: an Error or an object with a text message gives that message; any other rejection reason gives its text, and none throws", () => {
  assert.equal(messageOf(new Error("refused")), "refused");
  assert.equal(messageOf(new TypeError("")), "");
  assert.equal(messageOf(undefined), "undefined");
  assert.equal(messageOf(null), "null");
  assert.equal(messageOf("plain text"), "plain text");
  assert.equal(messageOf(42), "42");
  // An Error from another realm or a plain object a call rejects with: its message, as a cast to Error read it.
  assert.equal(messageOf({ message: "Invalid credentials" }), "Invalid credentials");
  assert.equal(messageOf({ message: 42 }), "[object Object]");
  assert.equal(
    messageOf({
      get message(): string {
        throw new Error("boom");
      },
    }),
    "[object Object]",
  );
  // String() throws on these: an object without a prototype, and one whose toString throws.
  assert.equal(messageOf(Object.create(null)), "a value that is no Error");
  assert.equal(
    messageOf({
      toString() {
        throw new Error("boom");
      },
    }),
    "a value that is no Error",
  );
  // instanceof asks for the prototype, which a revoked proxy refuses.
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.equal(messageOf(proxy), "a value that is no Error");
  fc.assert(
    fc.property(fc.anything({ withNullPrototype: true, withBigInt: true }), (value) => {
      assert.equal(typeof messageOf(value), "string");
    }),
    params,
  );
});
