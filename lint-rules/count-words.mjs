// @ts-check
// One home for counting words (docs/classes/pattern-source-checks.md): `count` in `client/count.ts` is the one way the
// client writes "1 service", "9 services", so no other module re-exports it, takes it from `./visuals` or writes a
// `plural` of its own. This rule reports in `client/`: a re-export of `count` (`export { count } from`, also
// `count as x` and `x as count`), `export * from "./count"`, an import of `count` from `./visuals` (also renamed),
// and a `plural` declared as a variable (`const`, `let`, `var`) or a function. An import from `./count` is the way to
// use it; comments and texts are not code.
const message = "count comes from client/count.ts only; plural words come from count.";

export default {
  files: ["client/**"],
  selectors: [
    "ExportNamedDeclaration[source] > ExportSpecifier:matches([local.name='count'], [exported.name='count'])",
    "ExportAllDeclaration[source.value='./count']",
    "ImportDeclaration[source.value='./visuals'] > ImportSpecifier:matches([imported.name='count'], [local.name='count'])",
    "VariableDeclarator[id.name='plural']",
    "FunctionDeclaration[id.name='plural']",
  ].map((selector) => ({ selector, message })),
};
