// The answer protocol of a scheduled run read at a cost linear in the answer, which an agent writes and nothing else
// bounds (CONTRIBUTING.md, "Known classes": more than linear work on text from outside). The protocol's readings are
// checked through the runs in `sb-stage1.test.ts` and `sb-stage1-property.test.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstLine, isSilent, reportLine } from "../server/switchboard/answer";
import { underOnLongText } from "./linear-cost";

// A long run of spaces in a run's answer: a trim anchored only at the line's end tried every start position in a run of spaces and read to its end
// from each, so `"x" + 76,000 spaces + "y"` held the daemon about 8 s per reading.
test("firstLine, isSilent and reportLine stay under 100 ms on an answer of up to 1e6 spaces between two words", () => {
  for (const space of [" ", "\t", "\r", "\v", "\f"]) {
    for (const [name, read] of [
      ["firstLine", firstLine],
      ["isSilent", isSilent],
      ["reportLine", reportLine],
    ] as const) {
      underOnLongText(`${name} with ${JSON.stringify(space)}`, (n) => "x" + space.repeat(n) + "y", read);
    }
  }
});

test("firstLine keeps the whitespace inside a line and trims it around, also on a long line", () => {
  const inside = " ".repeat(100_000);
  assert.equal(firstLine(`\n \t\n\v x${inside}y \r\f\nz`), `x${inside}y`);
  assert.equal(isSilent(`${inside}SILENT.${inside}\nmore`), true);
  assert.deepEqual(reportLine(`${inside}\n${inside}2 reply${inside}`), { count: 2, tags: ["reply"] });
});
