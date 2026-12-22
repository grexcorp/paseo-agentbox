// LW6: one start sequence and one setup checklist. The lint rules invariant/launch-steps, invariant/box-start and
// invariant/setup-readers (lint-rules/launch-steps.mjs, lint-rules/box-start.mjs, lint-rules/setup-readers.mjs) report
// every server module but server/launches.ts that uses a start's building blocks, every one but server/own-starter.ts
// and server/boxes.ts that wraps or prepares a start in a built-in box, and every one but server/setup-checklist.ts
// that imports the checklist's readers.
// Here each rule lints planted files in a temporary folder (red where they break it, clean where they keep it), and
// server/plugin.ts as it is (clean: it imports none of them).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ESLint } from "eslint";
import { builtinRules } from "eslint/use-at-your-own-risk";
import tseslint from "typescript-eslint";
import type { Linter } from "eslint";

/** A rule file of lint-rules/: the files it holds for, and the options of core no-restricted-syntax. */
interface InvariantRule {
  files: string[];
  ignores?: string[];
  selectors: { selector: string; message: string }[];
}
const rule = async (slug: string): Promise<InvariantRule> =>
  ((await import(new URL(`../lint-rules/${slug}.mjs`, import.meta.url).href)) as { default: InvariantRule }).default;
const RULES: Record<string, InvariantRule> = {
  "launch-steps": await rule("launch-steps"),
  "box-start": await rule("box-start"),
  "setup-readers": await rule("setup-readers"),
};

/** What each rule reports for `files` (path to code) laid out in a temporary folder, as `<path>: <rule>`. */
async function reported(files: Record<string, string>): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "av-lw6-"));
  try {
    for (const [path, code] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), code);
    }
    const restricted = builtinRules.get("no-restricted-syntax")!;
    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
        {
          plugins: {
            invariant: { rules: { "launch-steps": restricted, "box-start": restricted, "setup-readers": restricted } },
          },
        },
        ...Object.entries(RULES).map(([slug, { files, ignores, selectors }]): Linter.Config => ({
          files,
          ...(ignores ? { ignores } : {}),
          rules: { [`invariant/${slug}`]: ["error", ...selectors] },
        })),
      ],
    });
    const results = await eslint.lintFiles(Object.keys(files));
    return results
      .flatMap((r) => r.messages.map((m) => `${r.filePath.slice(dir.length + 1)}: ${m.ruleId ?? m.message}`))
      .sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("LW6: a server module other than the start module that uses a start's building blocks is reported", async () => {
  assert.deepEqual(
    await reported({
      "server/planted-starter.ts": 'import { OwnStarter } from "./own-starter";\nnew OwnStarter({} as never);\n',
      "server/planted-env.ts": 'import { buildEnv as build } from "./env";\nvoid build;\n',
      "server/planted-export.ts": 'export { OwnStarter } from "./own-starter";\n',
      "server/planted-session.ts": "async function f(m: { acquire(): void }) { m.acquire(); }\nvoid f;\n",
      "server/planted-gate.ts": "async function f(c: { gate(): void }) { c.gate(); }\nvoid f;\n",
      "server/planted-env-all.ts": 'import * as env from "./env";\nvoid env;\n',
      "server/planted-computed.ts":
        'async function f(m: { acquire(): void; gate(): void }) { m["acquire"](); m["gate"](); }\nvoid f;\n',
    }),
    [
      "server/planted-computed.ts: invariant/launch-steps",
      "server/planted-computed.ts: invariant/launch-steps",
      "server/planted-env-all.ts: invariant/launch-steps",
      "server/planted-env.ts: invariant/launch-steps",
      "server/planted-export.ts: invariant/launch-steps",
      "server/planted-gate.ts: invariant/launch-steps",
      "server/planted-session.ts: invariant/launch-steps",
      "server/planted-starter.ts: invariant/launch-steps",
    ],
  );
  // The start module itself, and another name of the same modules, are not.
  assert.deepEqual(
    await reported({
      "server/launches.ts": 'import { OwnStarter } from "./own-starter";\nimport { buildEnv } from "./env";\n',
      "server/plugin.ts": 'import { HOST_GUARD_FILE } from "./own-starter";\nvoid HOST_GUARD_FILE;\n',
    }),
    [],
  );
});

test("LW6: a server module other than the own starter and the built-in boxes that wraps or prepares a start in a box is reported", async () => {
  assert.deepEqual(
    await reported({
      "server/planted-wrap.ts": 'import { ownStarterWrap } from "./own-starter";\nvoid ownStarterWrap;\n',
      "server/planted-all.ts": 'import * as own from "./own-starter.js";\nvoid own;\n',
      "server/planted-reexport.ts": 'export { ownStarterWrap as wrap } from "./own-starter";\n',
      "server/planted-prepare.ts":
        'async function f(b: { prepareStart(): void }) { b.prepareStart(); b["prepareStart"](); }\nvoid f;\n',
    }),
    [
      "server/planted-all.ts: invariant/box-start",
      "server/planted-all.ts: invariant/launch-steps",
      "server/planted-prepare.ts: invariant/box-start",
      "server/planted-prepare.ts: invariant/box-start",
      "server/planted-reexport.ts: invariant/box-start",
      "server/planted-wrap.ts: invariant/box-start",
    ],
  );
  // The own starter and the built-in boxes themselves are not, and the start module asks only `OwnStarter`.
  assert.deepEqual(
    await reported({
      "server/own-starter.ts":
        "export function ownStarterWrap() {}\nasync function f(b: { prepareStart(): void }) { b.prepareStart(); }\nvoid f;\n",
      "server/boxes.ts": "async function f(b: { prepareStart(): void }) { b.prepareStart(); }\nvoid f;\n",
      "server/launches.ts": 'import { OwnStarter } from "./own-starter";\nvoid OwnStarter;\n',
    }),
    [],
  );
});

test("LW6: a server module other than the setup checklist that imports its readers is reported", async () => {
  assert.deepEqual(
    await reported({
      "server/planted-facts.ts": 'import { SetupReader } from "./setup-facts";\nvoid SetupReader;\n',
      "server/planted-box-mode.ts":
        'import type { BoxModeSetup } from "./box-mode-setup.js";\nexport type B = BoxModeSetup;\n',
      "server/deep/planted.ts": 'export * from "../setup-facts";\n',
    }),
    [
      "server/deep/planted.ts: invariant/setup-readers",
      "server/planted-box-mode.ts: invariant/setup-readers",
      "server/planted-facts.ts: invariant/setup-readers",
    ],
  );
  assert.deepEqual(
    await reported({
      "server/setup-checklist.ts":
        'import { SetupReader } from "./setup-facts";\nimport { BoxModeSetup } from "./box-mode-setup";\n',
    }),
    [],
  );
});

test("LW6: server/plugin.ts uses none of a start's building blocks and none of the checklist's readers", async () => {
  const plugin = readFileSync(join(import.meta.dirname, "../server/plugin.ts"), "utf8");
  assert.deepEqual(await reported({ "server/plugin.ts": plugin }), []);
});
