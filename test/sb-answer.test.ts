// The answer protocol of a scheduled run read at a cost linear in the answer, which an agent writes and nothing else
// bounds (docs/classes/more-than-linear-work.md). The protocol's readings are
// checked through the runs in `sb-stage1.test.ts` and `sb-stage1-property.test.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstLine, isSilent, reportLine } from "../server/switchboard/answer";
import { linearOnLongText } from "./linear-cost";

// A long run of spaces in a run's answer: a trim anchored only at the line's end tried every start position in a run of spaces and read to its end
// from each, so `"x" + 76,000 spaces + "y"` held the daemon about 8 s per reading.
// Input shapes (docs/classes/more-than-linear-work.md): the answer grows. The hit at the end or missing: the spaces run
// between two words, make the whole answer with no word at all, or stand on blank lines before the first word, so a
// search for the first word or the line's end runs to the far end. Shared keys, duplicates and chains do not apply: an
// answer is one text, with no lookup by key and no reference.
test("firstLine, isSilent and reportLine take linear time on an answer of up to 1e6 spaces between two words, alone and before the first word", () => {
  // Each reader with its ceilings: spaces between two words, whitespace only, blank lines before the first word.
  const readers = [
    ["firstLine", firstLine, [10, 50, 300]],
    ["isSilent", isSilent, [10, 200, 300]],
    ["reportLine", reportLine, [600, 50, 300]],
  ] as const;
  for (const space of [" ", "\t", "\r", "\v", "\f"]) {
    for (const [name, read, ceilingMs] of readers) {
      linearOnLongText(`${name} with ${JSON.stringify(space)}`, (n) => "x" + space.repeat(n) + "y", read, ceilingMs[0]);
    }
  }
  for (const [name, read, ceilingMs] of readers) {
    linearOnLongText(`${name}, whitespace only`, (n) => " \t\r\v\f".repeat(n / 5), read, ceilingMs[1]);
    linearOnLongText(
      `${name}, blank lines before the first word`,
      (n) => `${" \t\n".repeat(n / 3)}x`,
      read,
      ceilingMs[2],
    );
  }
});

test("firstLine keeps the whitespace inside a line and trims it around, also on a long line", () => {
  const inside = " ".repeat(100_000);
  assert.equal(firstLine(`\n \t\n\v x${inside}y \r\f\nz`), `x${inside}y`);
  assert.equal(isSilent(`${inside}SILENT.${inside}\nmore`), true);
  assert.deepEqual(reportLine(`${inside}\n${inside}2 reply${inside}`), { count: 2, tags: ["reply"] });
});
