// The tree checks `npm run test:touched` adds to the files a change touches (scripts/tree-checks.mjs): found from
// the code of each test file, so a new one runs along with no list to keep.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { treeChecks } from "../scripts/tree-checks.mjs";

/** `fn` on a repo folder holding `files` (path to text), removed afterwards. */
function withRepo(files: Record<string, string>, fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "tree-checks-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const RELAY = 'import { filesIn } from "./walker";\nexport function namesIn(dir: string) { return filesIn(dir); }';
const SCRIPT_WALKER = 'import { readdirSync } from "node:fs";\nexport const listed = (dir) => readdirSync(dir);';

const WALKER = [
  'import { readdirSync } from "node:fs";',
  'export const BASE = "/";',
  "export function filesIn(dir: string) { return readdirSync(dir); }",
].join("\n");

test("a new test file that uses a function of a helper listing folders (in test/ or scripts/, directly or through another), or lists a repo folder itself (by its place, a relative path or the working folder, also through a parameter), is a tree check with no list to change", () => {
  withRepo(
    {
      "test/walker.ts": WALKER,
      "test/plain.ts": "export function twice(n: number) { return 2 * n; }",
      "test/new-rule.test.ts": 'import {\n  BASE,\n  filesIn,\n} from "./walker";\nfilesIn(BASE);',
      "test/by-meta.test.ts":
        'import { readdirSync } from "node:fs";\nconst up = join(import.meta.dirname, "..");\nconst dir = join(up, "client");\nreaddirSync(dir);',
      "test/by-base.test.ts":
        'import * as fs from "node:fs";\nimport { BASE } from "./walker.ts";\nfs.readdirSync(BASE);',
      "test/constant-only.test.ts": 'import { BASE } from "./walker";\nreadFileSync(join(BASE, "package.json"));',
      "test/temp-folder.test.ts":
        'import { mkdtempSync, readdirSync } from "node:fs";\nconst dir = mkdtempSync("x");\nreaddirSync(dir);',
      "test/plain-helper.test.ts": 'import { twice } from "./plain";\ntwice(2);',
      "test/relay.ts": RELAY,
      "scripts/lister.mjs": SCRIPT_WALKER,
      "test/by-relay.test.ts": 'import { namesIn } from "./relay";\nnamesIn("docs");',
      "test/by-script.test.ts": 'import { listed } from "../scripts/lister.mjs";\nlisted("docs");',
      "test/by-literal.test.ts": 'import { readdirSync } from "node:fs";\nreaddirSync("server");',
      "test/by-cwd.test.ts":
        'import { readdirSync } from "node:fs";\nreaddirSync(join(process.cwd(), "docs"), { recursive: true });',
      "test/by-parameter.test.ts":
        'import { readdirSync } from "node:fs";\nfunction names(folder: string) { return readdirSync(folder); }\nnames(`client`);',
      "test/temp-join.test.ts":
        'import { readdirSync } from "node:fs";\nfunction names(folder: string) { return readdirSync(folder); }\nnames(join(tmpdir(), "x"));',
    },
    (root) => {
      assert.deepEqual(treeChecks(root), [
        "test/by-base.test.ts",
        "test/by-cwd.test.ts",
        "test/by-literal.test.ts",
        "test/by-meta.test.ts",
        "test/by-parameter.test.ts",
        "test/by-relay.test.ts",
        "test/by-script.test.ts",
        "test/new-rule.test.ts",
      ]);
    },
  );
});

test("the tree checks of this repo include the fixed waits, the test names in the docs, the import allowlist and this file", () => {
  const found = treeChecks();
  for (const file of [
    "test/harness.test.ts",
    "test/doc-test-names.test.ts",
    "test/import-allowlist.test.ts",
    "test/tree-checks.test.ts",
  ])
    assert.ok(found.includes(file), `${file} in ${found.join(", ")}`);
  assert.ok(!found.includes("test/credentials.test.ts"), "a test listing only its temporary folder is none");
});
