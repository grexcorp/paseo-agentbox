// @ts-check
// One start sequence (invariant LW6): only `server/launches.ts` uses the building blocks
// of a start, so no second sequence of gate, wrap and session can be written beside it. This rule reports, in every
// other server module, an import or re-export of the own starter (`OwnStarter` from `./own-starter`: its `prepare`
// is the wrap of a start in a built-in box), of a start's session variables (`buildEnv` from `./env`), a call of a
// session manager's `acquire` (a session for a start), and a call of the setup checklist's `gate`. A dynamic
// `import()` is not checked; none is used.
const module = (name) => `/^\\.\\.?\\/(.*\\/)?${name}(\\.[cm]?[jt]s)?$/`;
const named = (from, name) => [
  `ImportDeclaration[source.value=${module(from)}] ImportSpecifier[imported.name='${name}']`,
  `ExportNamedDeclaration[source.value=${module(from)}] ExportSpecifier[local.name='${name}']`,
  `ExportAllDeclaration[source.value=${module(from)}]`,
];
const message = "Only server/launches.ts prepares a start (LW6): use Launches.prepare instead.";

export default {
  files: ["server/**/*.ts", "index.server.ts"],
  ignores: ["server/launches.ts"],
  selectors: [
    ...named("own-starter", "OwnStarter"),
    ...named("env", "buildEnv"),
    "CallExpression[callee.property.name='acquire']",
    "CallExpression[callee.property.name='gate']",
  ].map((selector) => ({ selector, message })),
};
