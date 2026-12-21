// The thread record has one owner (docs/classes/agent-writable-state.md): `server/switchboard/thread-state.ts` alone
// seals, verifies, reads and writes it, so no reader can take a record from an agent's metadata without its count
// (`ThreadState.held`). This check reads `server/`, `shared/`, `client/` and `test/` as the compiler parses them and
// refuses, outside the files `OWNERS` names, every name of the record's seal, check and key (`FORBIDDEN`: imported,
// exported, declared, used, or written as a string that names a member) and every string that is the key itself. Without the key or the
// check, no other file can reach the record in an agent's metadata.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { nodesIn, parseSource } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/** The module, its test and the tests' one helper: the only files that may name the record's key, seal or check. */
const OWNERS = [
  "server/switchboard/thread-state.ts",
  "test/sb-thread-state.test.ts",
  "test/switchboard/thread-record.ts",
];

/** The names of the record's key, seal and check. */
const FORBIDDEN = new Set(["THREAD_KEY", "sealThread", "verifyThread"]);

/** The key the record sits under in an agent's metadata, made here so this file names it in no string. */
const KEY = ["switchboard", "thread"].join("/");

const FOLDERS = ["server", "shared", "client", "test"];

/** Whether a string stands for a member's name: `x["name"]`, `{ "name": y }`, `const { "name": y } = x`. */
function usedAsName(node: ts.StringLiteralLike): boolean {
  const parent = node.parent;
  return (
    (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) ||
    ((ts.isPropertyAssignment(parent) ||
      ts.isBindingElement(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent)) &&
      parent.propertyName === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node)
  );
}

/** Each place in `file`'s `source` that names the record's key, seal or check: `line: what`. */
function namings(file: string, source: string): string[] {
  const parsed = parseSource(file, source);
  const at = (node: ts.Node) => parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
  const found: string[] = [];
  for (const node of nodesIn(parsed)) {
    if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && FORBIDDEN.has(node.text))
      found.push(`${at(node)}: the name ${node.text}`);
    else if (ts.isStringLiteralLike(node) && (node.text === KEY || (FORBIDDEN.has(node.text) && usedAsName(node))))
      found.push(`${at(node)}: the string ${JSON.stringify(node.text)}`);
  }
  return found;
}

test("the files allowed to name the thread record's key, seal or check exist, and the check finds them there", () => {
  for (const owner of OWNERS) assert.ok(existsSync(join(ROOT, owner)), `${owner} is missing: update OWNERS`);
  const sources = new Map(sourcesIn(FOLDERS));
  const module = namings("thread-state.ts", sources.get(OWNERS[0]!)!);
  for (const what of [...FORBIDDEN].map((name) => `the name ${name}`).concat(`the string ${JSON.stringify(KEY)}`))
    assert.ok(
      module.some((found) => found.endsWith(what)),
      `${what} not found in ${OWNERS[0]}: ${module.join("; ")}`,
    );
});

test("no file but the thread record's owner, its test and the tests' one helper names the record's key, seal or check", () => {
  const outside = sourcesIn(FOLDERS)
    .filter(([file]) => !OWNERS.includes(file))
    .flatMap(([file, source]) => namings(file, source).map((found) => `${file}:${found}`));
  assert.deepEqual(
    outside,
    [],
    "read and write the thread record through ThreadState (server/switchboard/thread-state.ts), in tests through " +
      "test/switchboard/thread-record.ts",
  );
});

test("the check finds a name or the key written in any form the compiler reads", () => {
  const planted = [
    'import { verifyThread } from "./thread-state";',
    'import { verifyThread as check } from "./thread-state";',
    'export { sealThread } from "./thread-state";',
    'import * as records from "./thread-state"; records.THREAD_KEY;',
    'const { THREAD_KEY: key } = await import("./thread-state");',
    `metadata[${JSON.stringify(KEY)}];`,
    `metadata[\`${KEY}\`];`,
    `const record = { ${JSON.stringify(KEY)}: null };`,
    'records["verifyThread"];',
    'const { "sealThread": seal } = records;',
    'import { "verifyThread" as check } from "./thread-state";',
  ];
  for (const code of planted) assert.notDeepEqual(namings("planted.ts", code), [], code);
  // A comment that names them is no use of them.
  assert.deepEqual(namings("comment.ts", `// verifyThread, ${KEY}\nconst x = 1;`), []);
});
