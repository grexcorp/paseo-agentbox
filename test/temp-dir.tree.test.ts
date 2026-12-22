// The tests' temporary folders have one home, test/temp-dir.ts, which removes each when its process ends, also after
// a red test (docs/classes/test-temp-folders.md). Read as the compiler parses each file
// (docs/classes/pattern-source-checks.md): a name in code counts however it is imported (named, renamed, from a
// namespace, destructured from require), a comment or a string is no code.
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { nodesIn, parseSource } from "./source-code";
import { sourcesIn } from "./sources";

/** The one file that may make a temporary folder or name the system's temp folder. */
const HOME = "test/temp-dir.ts";
/** Node's calls that make a temporary folder, and the one that names the system's temp folder. */
const MAKERS = new Set(["mkdtemp", "mkdtempSync", "tmpdir"]);

/** Each place in `source` (of `file`) that names one of MAKERS in code, as `file:line name`. */
function tempFolderMakers(file: string, source: string): string[] {
  const parsed = parseSource(file, source);
  return nodesIn(parsed)
    .filter((node): node is ts.Identifier => ts.isIdentifier(node) && MAKERS.has(node.text))
    .map((node) => `${file}:${parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.text}`);
}

test("no file in test/ makes a temporary folder or names the system's temp folder past test/temp-dir.ts", () => {
  const found = sourcesIn(["test"])
    .filter(([file]) => file !== HOME)
    .flatMap(([file, source]) => tempFolderMakers(file, source));
  assert.deepEqual(found, [], "make it with tempDir (test/temp-dir.ts), which removes it when the process ends");
});

test("the temp folder check finds mkdtemp, mkdtempSync and tmpdir however reached, and no name in a comment or a string", () => {
  const shapes = [
    'import { mkdtempSync } from "node:fs";',
    'import { mkdtempSync as made } from "fs";',
    'import { mkdtemp } from "node:fs/promises";',
    'import * as fs from "node:fs";\nfs.mkdtempSync("x");',
    'import os from "node:os";\nos.tmpdir();',
    'const { tmpdir } = require("node:os");',
    'const dir = (await import("node:fs/promises")).mkdtemp("x");',
  ];
  for (const shape of shapes) assert.equal(tempFolderMakers("test/x.test.ts", shape).length, 1, shape);
  const none = '// mkdtempSync(join(tmpdir(), "x"))\nconst code = "mkdtempSync(join(tmpdir(), \'x\'))";';
  assert.deepEqual(tempFolderMakers("test/x.test.ts", none), []);
});
