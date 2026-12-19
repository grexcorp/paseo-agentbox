// @ts-check
// The invariant G1, its limits part: the group dialogs check the limits only with the changes' own predicates
// (`canAddGroup`, `canMoveKey` of shared/box-groups.ts), so the dialogs and the changes have one home for the limits.
// This rule reports, in the dialogs' module: a name that contains `MAX_GROUPS`, `MAX_MEMBERSHIPS` or `hasOwnProperty`
// (an import, also renamed `MAX_GROUPS as M`, a property `limits.MAX_GROUPS`, `o.hasOwnProperty(...)`,
// `Object.prototype.hasOwnProperty.call`, a declaration or key of that name), a string or template text that names one
// (`o["hasOwnProperty"]`), and a comparison `x.length >= n` (also `x?.length >= n`). `Object.hasOwn`, `x.length > 0`
// and comments are allowed.
const LIMITS = "MAX_GROUPS|MAX_MEMBERSHIPS|hasOwnProperty";
const message = "G1: the dialogs check the limits only with canAddGroup and canMoveKey (shared/box-groups.ts).";

export default {
  files: ["client/box-groups-dialogs.ts"],
  selectors: [
    `Identifier[name=/${LIMITS}/]`,
    `Literal[value=/${LIMITS}/]`,
    `TemplateElement[value.raw=/${LIMITS}/]`,
    "BinaryExpression[operator='>='] > MemberExpression.left[property.name='length']",
    "BinaryExpression[operator='>='] > ChainExpression.left > MemberExpression.expression[property.name='length']",
  ].map((selector) => ({ selector, message })),
};
