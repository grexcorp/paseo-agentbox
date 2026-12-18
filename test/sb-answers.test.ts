// The listener's answers have one home (invariant SL8): each refusal's status and body come from its reason
// through `REFUSAL_STATUS` in `server/switchboard/texts.ts`, the only place that builds a `Response`, and the table in
// docs/messages.md, "Status codes", is that table, so the page and the code cannot say different things.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  REFUSAL_BODY,
  REFUSAL_STATUS,
  instructionsText,
  refusalFor,
  type Refused,
  type Response,
} from "../server/switchboard/texts";

const ROOT = join(import.meta.dirname, "..");

interface Row {
  status: number;
  body: string;
  /** The reasons the row names, or "rest" for the row of every reason no other row names. */
  reasons: string[] | "rest";
}

/** The rows of the table under "### Status codes" in docs/messages.md. */
function documented(): Row[] {
  const page = readFileSync(join(ROOT, "docs/messages.md"), "utf8");
  const start = page.indexOf("\n### Status codes\n");
  assert.ok(start >= 0, "docs/messages.md has a section Status codes");
  const end = page.indexOf("\n#", start + 1);
  const rows = page
    .slice(start, end < 0 ? undefined : end)
    .split("\n")
    .filter((line) => /^\| `\d{3}` \|/.test(line));
  assert.ok(rows.length > 0, "the section holds the table");
  return rows.map((line) => {
    const cells = line.split(" | ").map((cell) => cell.replace(/^\| /, "").replace(/ \|$/, ""));
    assert.equal(cells.length, 3, `three cells: ${line}`);
    const [status, body, reasons] = cells as [string, string, string];
    const words = [...reasons.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]!);
    return {
      status: Number(status.replace(/`/g, "")),
      body: body.replace(/^`|`$/g, ""),
      reasons: /^every other reason\b/.test(reasons) ? "rest" : words,
    };
  });
}

const REASONS = Object.keys(REFUSAL_STATUS) as Refused[];

test("SL8: the page's table gives every refusal its status as the code does, each status once", () => {
  const rows = documented();
  assert.deepEqual(
    rows.map((r) => r.status),
    [...new Set(REASONS.map((r) => REFUSAL_STATUS[r]))].sort(),
    "one row per status the code answers a refusal with, in order",
  );
  const rest = rows.filter((r) => r.reasons === "rest");
  assert.equal(rest.length, 1, "one row holds every reason the others do not name");
  const named = new Set(rows.flatMap((r) => (r.reasons === "rest" ? [] : r.reasons)));
  for (const word of named) assert.ok(REASONS.includes(word as Refused), `a reason the code knows: ${word}`);
  for (const row of rows) {
    const expected = REASONS.filter((r) => REFUSAL_STATUS[r] === row.status);
    const actual = row.reasons === "rest" ? REASONS.filter((r) => !named.has(r)) : row.reasons;
    assert.deepEqual([...actual].sort(), [...expected].sort(), `the reasons answered ${row.status}`);
  }
});

test("SL8: each status has one body, the page's, so all refusals of a status are byte-identical", () => {
  for (const row of documented()) {
    for (const reason of REASONS.filter((r) => REFUSAL_STATUS[r] === row.status)) {
      assert.deepEqual(
        { status: refusalFor(reason).status, body: refusalFor(reason).body },
        { status: row.status, body: row.body },
        reason,
      );
    }
  }
});

test("SL8: a response is built only in server/switchboard/texts.ts: an object of status and body is none", () => {
  // @ts-expect-error A status picked by hand is no response; refusalFor and the success builders make them.
  const picked: Response = { status: 400, body: '{"error":"bad request"}' };
  assert.equal(picked.status, 400);
  // @ts-expect-error Nor is a response copied with another status.
  const changed: Response = { ...refusalFor("no-route"), status: 400 };
  assert.equal(changed.status, 400);
});

test("SL8: the agents' instructions name 202 and every status a refusal has a body for, each once", () => {
  const text = instructionsText("http://127.0.0.1:1", ["Beta"], true, null);
  const line = text.split("\n").find((l) => l.includes("Answers: "));
  assert.ok(line !== undefined, "the instructions have an answers line");
  const named = [...line.slice(line.indexOf("Answers: ")).matchAll(/\b(\d{3})\b/g)].map((m) => Number(m[1]));
  assert.deepEqual(
    [...named].sort(),
    [202, ...Object.keys(REFUSAL_BODY).map(Number)].sort(),
    "202 and each refusal status, once",
  );
  assert.equal(named[0], 202, "202 accepted comes first");
});
