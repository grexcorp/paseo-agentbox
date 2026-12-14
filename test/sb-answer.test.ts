// The answer protocol of a scheduled run read at a cost linear in the answer, which an agent writes and nothing else
// bounds (CONTRIBUTING.md, "Known classes": more than linear work on text from outside). The protocol's readings are
// checked through the runs in `sb-stage1.test.ts` and `sb-stage1-property.test.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstLine, isSilent, reportLine } from "../server/switchboard/answer";

/** The milliseconds `run` takes. */
function timed(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

// X-1: a trim anchored only at the line's end tried every start position in a run of spaces and read to its end
// from each, so `"x" + 76,000 spaces + "y"` held the daemon about 8 s per reading. Growing sizes, so that quadratic
// code fails at the first rather than holding the test for minutes.
test("X-1: firstLine, isSilent and reportLine stay under 100 ms on an answer of up to 1e6 spaces between two words", () => {
  for (const spaces of [10_000, 100_000, 1_000_000]) {
    for (const space of [" ", "\t", "\r", "\v", "\f"]) {
      const answer = "x" + space.repeat(spaces) + "y";
      for (const [name, read] of [
        ["firstLine", firstLine],
        ["isSilent", isSilent],
        ["reportLine", reportLine],
      ] as const) {
        const ms = timed(() => read(answer));
        assert.ok(ms < 100, `${name} on ${spaces} of ${JSON.stringify(space)}: ${ms.toFixed(0)} ms`);
      }
    }
  }
});

test("X-1: firstLine keeps the whitespace inside a line and trims it around, also on a long line", () => {
  const inside = " ".repeat(100_000);
  assert.equal(firstLine(`\n \t\n\v x${inside}y \r\f\nz`), `x${inside}y`);
  assert.equal(isSilent(`${inside}SILENT.${inside}\nmore`), true);
  assert.deepEqual(reportLine(`${inside}\n${inside}2 reply${inside}`), { count: 2, tags: ["reply"] });
});
