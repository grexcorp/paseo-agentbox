// ESLint's no-undef over the script files the typecheck does not see (.mjs, .js, .cjs), as eslint.config.mjs sets it:
// each planted code is linted under a path in the repository, with nothing written there. A name taken out of an import
// but still used is a ReferenceError only on the line that runs it, often an error path no test reaches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { ESLint } from "eslint";

const eslint = new ESLint({ cwd: join(import.meta.dirname, "..") });

/** What `npm run lint` reports for `code` at `path`, as `<rule>: <message>`. */
async function reported(path: string, code: string): Promise<string[]> {
  const results = await eslint.lintText(code, { filePath: path });
  return results.flatMap((result) => result.messages.map((m) => `${m.ruleId ?? "error"}: ${m.message}`));
}

test("a script file outside the typecheck that uses an undefined name is reported", async () => {
  const code = 'try {\n  process.exit(0);\n} catch {\n  lstatSync("/");\n}\n';
  for (const path of ["server/planted.mjs", "scripts/planted.js", "box-mode/planted.cjs", "test/fixtures/planted.mjs"])
    assert.deepEqual(await reported(path, code), ["no-undef: 'lstatSync' is not defined."], path);
});

test("the names a script file may use undeclared are those Node gives its kind of module", async () => {
  const node = "void [process, Buffer, URL, fetch, setTimeout, structuredClone, AbortSignal, console, globalThis];\n";
  const commonjs = "void [require, module, exports, __dirname, __filename];\n";
  assert.deepEqual(await reported("scripts/planted.mjs", node), []);
  assert.deepEqual(await reported("box-mode/planted.cjs", node + commonjs), []);
  // An ES module has no require, and Node has no window: both throw there.
  assert.deepEqual(await reported("scripts/planted.mjs", "void [require, __dirname, window];\n"), [
    "no-undef: 'require' is not defined.",
    "no-undef: '__dirname' is not defined.",
    "no-undef: 'window' is not defined.",
  ]);
});
