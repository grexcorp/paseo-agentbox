// Where tests live and how they are named (CONTRIBUTING.md, "Where tests live"): every test file is held to the rule,
// and the files that broke it before it was written stand in fixed lists here that may only shrink. A tree check (a
// test file scripts/tree-checks.mjs finds, which `npm run test:touched` runs beside every change) carries `.tree` in
// its name, so a tree test added to a file of other tests shows here, before it slows every run of the touched tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { treeChecks } from "../scripts/tree-checks.mjs";

const ROOT = join(import.meta.dirname, "..");
/** The two folders of tests: `npm test`'s cheap ones, and those against a real Podman that only CI runs. */
const CHEAP = "test";
const PODMAN = "test/box-mode";
/**
 * A test file's name: words of lower case letters and digits joined by `-`, the first naming the area when it has one
 * (`sb-` for messages and scheduled runs, `box-mode-` for a box-mode script without Podman), then at most one kind
 * after a dot, then `.test.ts`.
 */
const KINDS = ["properties", "model", "view", "cost", "plugin", "tree"];
const NAME = new RegExp(`^[a-z0-9]+(-[a-z0-9]+)*(\\.(${KINDS.join("|")}))?\\.test\\.ts$`);
/** Folders no test lives in: not the repo's, or never checked in. */
const SKIPPED = new Set(["node_modules", ".git", "tmp", ".scratch"]);

/** The files whose names broke the rule when it was written. Only shrinks: a file renamed or gone leaves it. */
const NAMED_BEFORE = new Set([
  "test/connections.choice.test.ts",
  "test/connections.layout.test.ts",
  "test/connections.list.test.ts",
  "test/connections.map.test.ts",
  "test/connections.sheet.test.ts",
]);
/** The tree checks without `.tree` in their names when the rule was written. Only shrinks. */
const TREE_BEFORE = new Set([
  "test/box-mode-read-whole.test.ts",
  "test/device-settings.test.ts",
  "test/doc-test-names.test.ts",
  "test/harness.test.ts",
  "test/import-allowlist.test.ts",
  "test/look.test.ts",
  "test/open-tickets.test.ts",
  "test/paseo-values.test.ts",
  "test/program-check.test.ts",
  "test/project-mark.test.ts",
  "test/regex-source.test.ts",
  "test/sb-messages-view.test.ts",
  "test/sb-rules.test.ts",
  "test/sb-words.test.ts",
  "test/settings-update.test.ts",
  "test/sources.test.ts",
  "test/thread-record-owner.test.ts",
  "test/tree-checks.test.ts",
  "test/ui-texts.test.ts",
  "test/upstream-watch.test.ts",
  "test/visuals.test.ts",
]);
/** The names in both folders when the rule was written, each with another meaning in each. Only shrinks. */
const BOTH_BEFORE = new Set(["own-files.test.ts", "own-starter.test.ts", "plugin.test.ts"]);

/** Every test file of the repo, as a path from its root. */
function testFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".test.ts")) found.push(relative(ROOT, path).split("\\").join("/"));
    }
  };
  walk(ROOT);
  return found.sort();
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

test("test layout: every test file lies in test/ or test/box-mode/; a helper is no .test.ts", () => {
  const files = testFiles();
  assert.ok(
    files.includes("test/units.test.ts") && files.includes("test/box-mode/podman.test.ts"),
    "the walk finds them",
  );
  assert.deepEqual(
    files.filter((path) => folderOf(path) !== CHEAP && folderOf(path) !== PODMAN),
    [],
  );
});

test("test layout: every test file is named by the rule, and the list of names from before only shrinks", () => {
  const files = testFiles();
  const wrong = files.filter(
    (path) => !NAME.test(nameOf(path)) || (folderOf(path) === PODMAN && nameOf(path).startsWith("box-mode-")),
  );
  assert.deepEqual(
    wrong.filter((path) => !NAMED_BEFORE.has(path)),
    [],
    'named against CONTRIBUTING.md, "Where tests live"',
  );
  assert.deepEqual(
    [...NAMED_BEFORE].filter((path) => !wrong.includes(path)),
    [],
    "renamed or gone: take it out of NAMED_BEFORE",
  );
});

test("test layout: a tree check is named .tree and a .tree file is one, and the list of tree checks from before only shrinks", () => {
  const found = treeChecks(ROOT);
  assert.ok(found.includes("test/test-layout.tree.test.ts"), "this file is one");
  assert.deepEqual(
    found.filter((path) => !path.endsWith(".tree.test.ts") && !TREE_BEFORE.has(path)),
    [],
    'a tree test goes into a .tree file of its own (CONTRIBUTING.md, "Where tests live")',
  );
  assert.deepEqual(
    testFiles().filter((path) => path.endsWith(".tree.test.ts") && !found.includes(path)),
    [],
    "named .tree but no tree check",
  );
  assert.deepEqual(
    [...TREE_BEFORE].filter((path) => !found.includes(path)),
    [],
    "no longer a tree check, renamed or gone: take it out of TREE_BEFORE",
  );
});

test("test layout: no name is in both test/ and test/box-mode/, but for the three from before, which only shrink", () => {
  const files = testFiles();
  const cheap = new Set(files.filter((path) => folderOf(path) === CHEAP).map(nameOf));
  const both = files.filter((path) => folderOf(path) === PODMAN && cheap.has(nameOf(path))).map(nameOf);
  assert.deepEqual(
    both.filter((name) => !BOTH_BEFORE.has(name)),
    [],
  );
  assert.deepEqual(
    [...BOTH_BEFORE].filter((name) => !both.includes(name)),
    [],
    "renamed or gone: take it out of BOTH_BEFORE",
  );
});
