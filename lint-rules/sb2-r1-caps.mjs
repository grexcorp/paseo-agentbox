// @ts-check
// Caps only through shared/capped.ts (SB2 in docs/invariants/messages-settings.md, R1 in
// docs/invariants/settings-projects.md, docs/classes/unbounded-client-keys.md): the settings documents cap their lists
// and records only with `cappedArray`, `cappedRecord`, `cappedRecordOrEmpty` and `cappedListIn`, which check the cap
// before any item is read. This rule reports, in the six settings files, a list, record or cap written by hand:
// `z.array`, `z.record`, `z.custom` (also without a call), a list in method form `x.array()`, `z.map`, `z.set`,
// `z.tuple`, `z.preprocess`, a `.check(...)`, and a `.refine(...)` or `.superRefine(...)` that counts (a `.length`, a
// `.size`, `Object.keys`, `Object.entries` or `Object.values` inside it). A refinement that checks something else (a
// date, `superRefine(namedOnce)` for each name once) stays allowed. It does not see zod under another name
// (`import { z as zod }`, `const { array } = z`).
const list = "lists and records only through shared/capped.ts (cappedArray, cappedRecord, cappedListIn)";
const cap = "a cap only in shared/capped.ts, checked before any item is read";
const refinement = "CallExpression[callee.property.name=/^(refine|superRefine)$/]";

export default {
  files: [
    "shared/settings.ts",
    "shared/claude-settings.ts",
    "shared/box-groups.ts",
    "shared/switchboard/settings.ts",
    "client/collapsed.ts",
    "client/nav.tsx",
  ],
  selectors: [
    { selector: "MemberExpression[object.name='z'][property.name=/^(array|record|custom)$/]", message: list },
    {
      selector: "CallExpression[callee.object.name='z'][callee.property.name=/^(map|set|tuple|preprocess)$/]",
      message: list,
    },
    { selector: "CallExpression[callee.property.name='array'][arguments.length=0]", message: list },
    { selector: "CallExpression[callee.property.name='check']", message: cap },
    { selector: `${refinement} MemberExpression[property.name=/^(length|size)$/]`, message: cap },
    {
      selector: `${refinement} MemberExpression[object.name='Object'][property.name=/^(keys|entries|values)$/]`,
      message: cap,
    },
  ],
};
