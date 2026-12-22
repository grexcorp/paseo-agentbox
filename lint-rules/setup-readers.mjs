// @ts-check
// One setup checklist (invariant LW6): only `server/setup-checklist.ts` reads and
// judges the host's setup, so no second gate or second set of lines can be written beside it. This rule reports, in
// every other server module, an import or re-export of the checklist's readers (`./setup-facts`) or of box mode's
// setup (`./box-mode-setup`), type imports too. The judges are not exported at all. A dynamic `import()` is not
// checked; none is used.
const readers = "/^\\.\\.?\\/(.*\\/)?(setup-facts|box-mode-setup)(\\.[cm]?[jt]s)?$/";
const message = "Only server/setup-checklist.ts reads the setup (LW6): use SetupChecklist instead.";

export default {
  files: ["server/**/*.ts", "index.server.ts"],
  ignores: ["server/setup-checklist.ts"],
  selectors: [
    `ImportDeclaration[source.value=${readers}]`,
    `ExportNamedDeclaration[source.value=${readers}]`,
    `ExportAllDeclaration[source.value=${readers}]`,
  ].map((selector) => ({ selector, message })),
};
