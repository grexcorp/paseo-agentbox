// The one module for trimming and bounding text from outside (`shared/outside-text.ts`): each helper does what the
// regex it replaces did, at a cost linear in the text (docs/classes/more-than-linear-work.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { boundText, trimAscii, withoutTrailing } from "../shared/outside-text";
import { underOnLongText } from "./linear-cost";
import { propertyOptions } from "./property";

/** Text of the characters the helpers tell apart: ASCII whitespace, other whitespace, slashes, a surrogate pair. */
const text = fc
  .array(
    fc.constantFrom(" ", "\t", "\n", "\v", "\f", "\r", "\u00a0", "\u2028", "\ufeff", "/", "a", "Z", ".", "\u{1F600}"),
    { maxLength: 24 },
  )
  .map((parts) => parts.join(""));

test("trimAscii takes exactly the ASCII whitespace `\\s` takes at both ends, and nothing else", () => {
  fc.assert(
    fc.property(text, (t) => {
      // The reference: the trim as a regex, on short text only.
      assert.equal(trimAscii(t), t.replace(/^[ \t\n\v\f\r]+/, "").replace(/[ \t\n\v\f\r]+$/, ""));
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});

test("withoutTrailing takes every given character at the end, and only there", () => {
  fc.assert(
    fc.property(text, fc.constantFrom("/", " ", "."), (t, char) => {
      let expected = t;
      while (expected.endsWith(char)) expected = expected.slice(0, -1);
      assert.equal(withoutTrailing(t, char), expected);
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
  assert.throws(() => withoutTrailing("a//", "//"));
  assert.throws(() => withoutTrailing("a", ""));
});

test("boundText keeps text up to its bound as it is, and cuts longer text to its start without half a character", () => {
  fc.assert(
    fc.property(text, fc.nat(30), (t, max) => {
      const cut = boundText(t, max);
      assert.ok(t.startsWith(cut));
      if (t.length <= max) return assert.equal(cut, t);
      // Cut at the bound, or one before it where a surrogate pair would be split there.
      const splits = /[\ud800-\udbff]/.test(t[max - 1] ?? "");
      assert.equal(cut.length, splits ? max - 1 : max);
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});

test("the helpers are linear: up to 1e6 characters of what each takes, between two words, under 100 ms each", () => {
  underOnLongText("trimAscii", (n) => ` x${" ".repeat(n)}y `, trimAscii);
  underOnLongText(
    "withoutTrailing",
    (n) => `x${"/".repeat(n)}y/`,
    (t) => withoutTrailing(t, "/"),
  );
  underOnLongText(
    "boundText",
    (n) => "x".repeat(n),
    (t) => boundText(t, 64 * 1024),
  );
});
