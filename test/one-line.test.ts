// One line per log entry (`shared/one-line.ts`): control characters, line and paragraph separators and
// bidi controls become one space, and a value is cut to its cap with a plain marker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { LOG_LINE_MAX, LOG_PART_MAX, logPart, messageOf, oneLine } from "../shared/one-line";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261217, numRuns: 400 });

/**
 * What must not be on one line, spelled out rather than by Unicode property: the control characters (Cc),
 * the line and paragraph separators (Zl, Zp) and the bidi controls (Bidi_Control).
 */
const BREAKS_A_LINE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const MARKER = "...";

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

test("logPart: a value within the cap is kept whole; past it, cut with a plain ... marker", () => {
  assert.equal(LOG_PART_MAX, 600);
  assert.equal(LOG_LINE_MAX, 1000);
  assert.equal(logPart("a".repeat(LOG_PART_MAX)), "a".repeat(LOG_PART_MAX));
  assert.equal(logPart("a".repeat(LOG_PART_MAX + 1)), `${"a".repeat(LOG_PART_MAX)}${MARKER}`);
  assert.equal(logPart("abcdef", 3), `abc${MARKER}`);
  assert.equal(logPart("abc", 3), "abc");
  assert.equal(logPart(42), "42");
  assert.equal(logPart(0), "0");
  assert.equal(logPart("x\ny\u2028z"), "x y z");
  // The cap counts what is left once the value is on one line.
  assert.equal(logPart("\n\n\nabc\n\n\n", 3), "abc");
  // A character of two UTF-16 units is never split in half.
  assert.equal(logPart("a😀b", 2), `a${MARKER}`);
  assert.equal(logPart("a😀b", 3), `a😀${MARKER}`);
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
// Longer than the default cap, so the cut by default is reached too.
const text = fc.oneof(
  fc.string({ unit: "binary", maxLength: LOG_PART_MAX + 200 }),
  fc.string({ unit: awkward, maxLength: LOG_PART_MAX + 200 }),
);

test("oneLine and logPart: the result never holds a character that breaks a line, and never runs past the cap plus the marker", () => {
  fc.assert(
    fc.property(text, fc.integer({ min: 1, max: 300 }), (value, max) => {
      const line = oneLine(value);
      assert.doesNotMatch(line, BREAKS_A_LINE);
      assert.equal(line, line.trim());
      assert.equal(oneLine(line), line);
      const part = logPart(value, max);
      assert.doesNotMatch(part, BREAKS_A_LINE);
      assert.ok(part.length <= max + MARKER.length, `${part.length} > ${max} + marker`);
      if (line.length <= max) assert.equal(part, line);
      else assert.ok(part.endsWith(MARKER) && line.startsWith(part.slice(0, -MARKER.length)));
      const byDefault = logPart(value);
      assert.ok(byDefault.length <= LOG_PART_MAX + MARKER.length);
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
