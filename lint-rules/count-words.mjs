// @ts-check
// One home for counting words (docs/classes/pattern-source-checks.md): `count` in `client/count.ts` is the one way the
// client writes "1 service", "9 services", so no other module re-exports it, takes it from `./visuals` or writes a
// `plural` of its own. This rule reports in `client/`: a re-export of `count` (`export { count } from`, also
// `count as x`, `x as count` and a quoted name `"count"`), `export * from "./count"`, an import of `count` from
// `./visuals` (also renamed or quoted), and a `plural` declared as a variable (`const`, `let`, `var`) or a function
// (a declaration, a named function expression, a `declare function`). An import from `./count` is the way to
// use it; comments and texts are not code.
const message = "count comes from client/count.ts only; plural words come from count.";

export default {
  files: ["client/**"],
  selectors: [
    "ExportNamedDeclaration[source] > ExportSpecifier:matches([local.name='count'], [exported.name='count'], [local.value='count'], [exported.value='count'])",
    "ExportAllDeclaration[source.value='./count']",
    "ImportDeclaration[source.value='./visuals'] > ImportSpecifier:matches([imported.name='count'], [imported.value='count'], [local.name='count'])",
    "VariableDeclarator[id.name='plural']",
    ":matches(FunctionDeclaration, FunctionExpression, TSDeclareFunction)[id.name='plural']",
  ].map((selector) => ({ selector, message })),
};
