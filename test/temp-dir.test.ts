// The one home of the tests' temporary folders (test/temp-dir.ts): each folder is removed when the process that made
// it ends, also after a red test or an uncaught throw, and also when a test closed a folder in it to its own reads
// (docs/classes/test-temp-folders.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ROOT } from "./sources";
import { tempDir } from "./temp-dir";

const MODULE = join(ROOT, "test", "temp-dir.ts");

/**
 * Code that makes a folder with tempDir, notes its path in the file named by TEMP_DIR_NOTE, fills it with folders the
 * process may not read or enter (as `b95-rules-*` and `av-lw-attach-*` do), and then ends as `end` says.
 */
const child = (end: string) =>
  [
    'import { chmodSync, mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'import { test } from "node:test";',
    `import { tempDir } from ${JSON.stringify(MODULE)};`,
    'const dir = tempDir("temp-dir-child-");',
    "writeFileSync(process.env.TEMP_DIR_NOTE!, dir);",
    'for (const [name, mode] of [["rules", 0o311], ["closed", 0o000], ["read-only", 0o500]]) {',
    '  mkdirSync(join(dir, name, "inner"), { recursive: true });',
    '  writeFileSync(join(dir, name, "inner", "file"), "x");',
    "  chmodSync(join(dir, name), mode);",
    "}",
    end,
  ].join("\n");

/** Runs `code` as a program of its own (with `--test` when `asTest`): its exit status and the folder it made. */
function run(code: string, asTest: boolean): { status: number | null; made: string; stderr: string } {
  const dir = tempDir("temp-dir-parent-");
  const file = join(dir, "child.ts");
  const note = join(dir, "made");
  writeFileSync(file, code);
  const args = ["--import", "tsx", ...(asTest ? ["--test", "--test-reporter=dot"] : []), file];
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, TEMP_DIR_NOTE: note },
  });
  return { status: r.status, made: existsSync(note) ? readFileSync(note, "utf8") : "", stderr: r.stderr };
}

test("a temp folder is gone once its process ends: after a red test, an uncaught throw and a clean end, with closed folders in it", () => {
  for (const [what, end, asTest, ok] of [
    ["a red test", 'test("red on purpose", () => { throw new Error("red on purpose"); });', true, false],
    ["an uncaught throw", 'throw new Error("thrown on purpose");', false, false],
    ["a clean end", "", false, true],
  ] as const) {
    const { status, made, stderr } = run(child(end), asTest);
    assert.equal(status === 0, ok, `${what}: exit status ${status}\n${stderr}`);
    assert.ok(basename(made).startsWith("temp-dir-child-"), `${what}: the child made no folder\n${stderr}`);
    assert.ok(!existsSync(made), `${what}: ${made} is still there`);
  }
});

test("a temp folder lies in the folder given and is new on each call", () => {
  const parent = tempDir("temp-dir-given-");
  const inside = tempDir("inner-", parent);
  assert.equal(dirname(inside), parent);
  assert.ok(basename(inside).startsWith("inner-"));
  assert.notEqual(tempDir("same-"), tempDir("same-"));
});

test("after handTempDirsOver its process removes none of its temp folders, made before or after, for a later process to take over", () => {
  const code = [
    'import { writeFileSync } from "node:fs";',
    `import { handTempDirsOver, tempDir } from ${JSON.stringify(MODULE)};`,
    'const before = tempDir("temp-dir-kept-");',
    "handTempDirsOver();",
    'const after = tempDir("temp-dir-kept-");',
    "writeFileSync(process.env.TEMP_DIR_NOTE!, JSON.stringify([before, after]));",
  ].join("\n");
  const { status, made, stderr } = run(code, false);
  const kept = JSON.parse(made || "[]") as string[];
  try {
    assert.equal(status, 0, stderr);
    assert.equal(kept.length, 2, stderr);
    for (const dir of kept) assert.ok(existsSync(dir), `${dir} was removed`);
  } finally {
    for (const dir of kept) rmSync(dir, { recursive: true, force: true });
  }
});
