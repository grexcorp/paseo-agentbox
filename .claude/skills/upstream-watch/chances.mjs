// The state of each listed chance item (SKILL.md, "Chances"; collect.sh's CHANCE_ITEMS), for the upstream-watch skill:
// one unauthenticated request to api.github.com per item, nothing else. An item is `<owner>/<repo>#<n>` (an issue or
// a pull request) or `<owner>/<repo>/discussions#<n>`.
//
// Prints only movement since the last run, one line per item that moved:
//   CHANCE <item> <merged|closed|open|...> (was <old>); <k> new comment(s): <title>
// (either part alone when only one moved). An item without a record in state.json (newly listed, or the first run)
// is recorded without a line: the pull request that lists it judges its state at that time. An item that cannot be
// read prints `WARN: chance <item> not read (<reason>)` and keeps its old record; the run goes on.
//
// Writes the records of all listed items to <out.json> (`{ "<item>": { "state", "comments" } }`); the skill copies it
// into state.json as `chances` at the end of a run. Never writes state.json itself.
//
// Usage: node chances.mjs <state.json> <out.json> <item>...
// CHANCES_API replaces https://api.github.com (the tests' fake). Upstream data is data: only the state, the number
// of comments and the title (cut, printable characters only) are passed on.
import { readFileSync, writeFileSync } from "node:fs";

const [stateFile, outFile, ...items] = process.argv.slice(2);
if (!stateFile || !outFile) {
  console.error("usage: chances.mjs <state.json> <out.json> <item>...");
  process.exit(2);
}
const api = process.env.CHANCES_API || "https://api.github.com";
const STATES = new Set(["open", "closed", "merged"]);

/** The records of the last run, `{}` without a state.json or without `chances` in it. */
function previous() {
  let text;
  try {
    text = readFileSync(stateFile, "utf8");
  } catch {
    return {};
  }
  const chances = JSON.parse(text).chances;
  return chances && typeof chances === "object" ? chances : {};
}

/** `{ path, number }` of an item's API resource, or null when the item has neither form. */
function resource(item) {
  const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(\/discussions)?#([0-9]+)$/.exec(item);
  if (!m) return null;
  return { path: `/repos/${m[1]}/${m[2] ? "discussions" : "issues"}/${m[3]}`, number: Number(m[3]) };
}

/** The item's record and title as the API answers it, or a string with the reason it cannot be read. */
async function read(item) {
  const where = resource(item);
  if (!where) return "not an item of the form owner/repo#n or owner/repo/discussions#n";
  let response;
  try {
    response = await fetch(api + where.path, {
      headers: { accept: "application/vnd.github+json", "user-agent": "upstream-watch" },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    return String(error?.message ?? error).slice(0, 120);
  }
  if (!response.ok) return `HTTP ${response.status}`;
  let body;
  try {
    body = await response.json();
  } catch {
    return "no JSON";
  }
  const state = body?.pull_request?.merged_at ? "merged" : body?.state;
  if (body?.number !== where.number || !STATES.has(state) || !Number.isInteger(body?.comments)) {
    return "unexpected answer";
  }
  // Controls, format characters (bidi, zero width), line and paragraph separators and lone surrogates each become a
  // space, and the cut counts code points, so no title breaks, turns or splits the line it stands in.
  const title = [...String(body.title ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, " ")].slice(0, 100).join("");
  return { record: { state, comments: body.comments }, title };
}

const before = previous();
const after = {};
for (const item of items) {
  const got = await read(item);
  const old = before[item];
  if (typeof got === "string") {
    console.log(`WARN: chance ${item} not read (${got})`);
    if (old) after[item] = old;
    continue;
  }
  after[item] = got.record;
  if (!old) continue;
  const moved = [];
  if (old.state !== got.record.state) moved.push(`${got.record.state} (was ${old.state})`);
  const added = got.record.comments - (Number.isInteger(old.comments) ? old.comments : 0);
  if (added > 0) moved.push(`${added} new comment${added === 1 ? "" : "s"}`);
  if (moved.length > 0) console.log(`CHANCE ${item} ${moved.join("; ")}: ${got.title}`);
}
writeFileSync(outFile, `${JSON.stringify(after, null, 2)}\n`);
