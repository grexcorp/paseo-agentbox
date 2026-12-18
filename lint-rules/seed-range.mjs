// @ts-check
// The seed range (docs/classes/hand-copied-values.md): the seed and runs of the random tests have one reader,
// `propertyOptions` in `test/property.ts`, so the seed CI draws (`randomSeed`) and the seeds it takes are one range
// and a seed CI draws is never refused. This rule reports every other read of `FC_SEED` or `FC_RUNS` in `test/` and
// `scripts/`, in these forms: a property `x.FC_SEED` (also `x?.FC_SEED`), a key `x["FC_SEED"]` or `` x[`FC_SEED`] ``,
// a destructured key (`const { FC_SEED } = process.env`, `const { "FC_SEED": seed }`, `const { ["FC_SEED"]: seed }`)
// and `"FC_SEED" in x`. An object literal that sets the variable (`propertyOptions({ FC_SEED: "7" })`) is no read;
// comments and texts are not code. It does not see a key built at run time (`env[name]`), the module's own way of
// reading.
const SEED = "FC_(SEED|RUNS)";
const message = "FC_SEED and FC_RUNS are read only in test/property.ts (propertyOptions).";

export default {
  files: ["test/**", "scripts/**"],
  ignores: ["test/property.ts"],
  selectors: [
    `MemberExpression[computed=false][property.name=/^${SEED}$/]`,
    `MemberExpression[computed=true][property.value=/^${SEED}$/]`,
    `MemberExpression[computed=true] > TemplateLiteral.property[expressions.length=0] > TemplateElement[value.cooked=/^${SEED}$/]`,
    `ObjectPattern > Property[computed=false][key.name=/^${SEED}$/]`,
    `ObjectPattern > Property[key.value=/^${SEED}$/]`,
    `BinaryExpression[operator='in'][left.value=/^${SEED}$/]`,
    `BinaryExpression[operator='in'] > TemplateLiteral.left[expressions.length=0] > TemplateElement[value.cooked=/^${SEED}$/]`,
  ].map((selector) => ({ selector, message })),
};
