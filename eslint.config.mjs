// @ts-check
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    // The .mjs scripts and test fixtures are not in tsconfig.json and carry no type information, so the typed rule
    // below cannot run on them; this file is one of them.
    ignores: ["node_modules/", "tmp/", ".scratch/", "**/*.mjs"],
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // node:test's test() resolves when the test ends, pass or fail, and never rejects (owner decision 2026-12-17).
      "@typescript-eslint/no-floating-promises": [
        "error",
        { allowForKnownSafeCalls: [{ from: "package", name: "test", package: "node:test" }] },
      ],
      // A promise can reject with any value, not only an Error: a rejection handler takes `unknown` and derives its
      // text through messageOf in shared/one-line.ts.
      "@typescript-eslint/use-unknown-in-catch-callback-variable": "error",
    },
  },
);
