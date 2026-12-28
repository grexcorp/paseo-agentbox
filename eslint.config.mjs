// @ts-check
import { readdirSync } from "node:fs";
import { defineConfig } from "eslint/config";
import { builtinRules } from "eslint/use-at-your-own-risk";
import tseslint from "typescript-eslint";

// One file per invariant a lint rule holds: lint-rules/<slug>.mjs default-exports { files, ignores?, selectors }, the
// selectors being the options of core no-restricted-syntax; its head comment names the invariant and the forms it
// reports. Each file is its own rule invariant/<slug>, so two of them on the same file never replace each other's
// options (in flat config a later block replaces the options of the same rule for the same file).
const restrictedSyntax = builtinRules.get("no-restricted-syntax");
if (!restrictedSyntax) throw new Error("ESLint no longer has the core rule no-restricted-syntax");
const invariants = await Promise.all(
  readdirSync(new URL("lint-rules/", import.meta.url))
    .filter((name) => name.endsWith(".mjs"))
    .sort()
    .map(async (name) => {
      const rule = (await import(`./lint-rules/${name}`)).default;
      return { slug: name.slice(0, -".mjs".length), ...rule };
    }),
);
const invariantPlugin = {
  rules: Object.fromEntries(invariants.map(({ slug }) => [slug, restrictedSyntax])),
};

/** The names Node defines everywhere: those of the Node that runs this file, so no list of them is kept here. */
const nodeGlobals = Object.fromEntries(Object.getOwnPropertyNames(globalThis).map((name) => [name, "readonly"]));

export default defineConfig(
  {
    ignores: ["node_modules/", "tmp/", ".scratch/"],
  },
  {
    // The script files outside tsconfig.json (the .mjs scripts, their .d.mts types, the test fixtures, this file)
    // carry no type information, so the typed rules below do not run on them; the invariant rules, the module
    // boundary and no-undef below do.
    files: ["**/*.{js,jsx,mjs,cjs,mts,cts}"],
    languageOptions: {
      parser: tseslint.parser,
    },
  },
  {
    // In a .ts or .tsx file the compiler reports an undefined name; a .d.mts file names types, which this rule does
    // not know. All of these files run in Node.
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: { globals: nodeGlobals },
    rules: { "no-undef": "error" },
  },
  {
    // ESLint itself adds a CommonJS file's require, module and exports, not these two.
    files: ["**/*.cjs"],
    languageOptions: { globals: { __dirname: "readonly", __filename: "readonly" } },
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
  {
    plugins: { invariant: invariantPlugin },
  },
  ...invariants.map(({ slug, files, ignores, selectors }) => ({
    files,
    ...(ignores ? { ignores } : {}),
    rules: { [`invariant/${slug}`]: ["error", ...selectors] },
  })),
);
