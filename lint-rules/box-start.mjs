// @ts-check
// One wrap of a start in a built-in box (invariant LW6): only the own starter (`server/own-starter.ts`) makes it, and only
// it and the built-in boxes (`server/boxes.ts`, where it is defined) prepare a start in a box, so the start module
// (`server/launches.ts`) reaches both only through `OwnStarter.prepare`. This rule reports, in every other server
// module, an import or re-export of `ownStarterWrap` from `./own-starter`, a namespace import of that module, and a call
// of `prepareStart` (`Boxes.prepareStart`), as `x.prepareStart()` or `x["prepareStart"]()`. A dynamic `import()`, and a
// call through a variable or a computed key that is not a literal, are not checked; none is used.
const ownStarter = "/^\\.\\.?\\/(.*\\/)?own-starter(\\.[cm]?[jt]s)?$/";
const message = "Only server/own-starter.ts wraps a start in a built-in box (LW6): use Launches.prepare instead.";

export default {
  files: ["server/**/*.ts", "index.server.ts"],
  ignores: ["server/own-starter.ts", "server/boxes.ts"],
  selectors: [
    `ImportDeclaration[source.value=${ownStarter}] ImportSpecifier[imported.name='ownStarterWrap']`,
    `ImportDeclaration[source.value=${ownStarter}] ImportNamespaceSpecifier`,
    `ExportNamedDeclaration[source.value=${ownStarter}] ExportSpecifier[local.name='ownStarterWrap']`,
    `ExportAllDeclaration[source.value=${ownStarter}]`,
    "CallExpression[callee.property.name='prepareStart']",
    "CallExpression[callee.property.value='prepareStart']",
  ].map((selector) => ({ selector, message })),
};
