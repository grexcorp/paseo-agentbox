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
  // The module boundary: client/ runs in the Paseo app, server/ in the Paseo daemon, shared/ in both. Each pattern
  // matches a relative path at any depth (`./`, `../`, `../../` ...) whose first folder is the other side; the core
  // rule also checks `import type` and `export ... from`. It does not check a dynamic `import("../server/x")` or a type
  // `import("../server/x").X`; none is used today.
  {
    files: ["client/**", "index.client.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(\\.\\.?/)+(server(/|$)|index\\.server(\\.[cm]?[jt]sx?)?$)",
              message: "The app never loads the daemon's code: move what both need to shared/.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["server/**", "index.server.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(\\.\\.?/)+(client(/|$)|index\\.client(\\.[cm]?[jt]sx?)?$)",
              message: "The daemon never loads the app's code (React Native): move what both need to shared/.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["shared/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(\\.\\.?/)+(client|server)(/|$)|^(\\.\\.?/)+index\\.(client|server)",
              message: "shared/ runs in both the app and the daemon, so it imports neither client/ nor server/.",
            },
          ],
        },
      ],
    },
  },
);
