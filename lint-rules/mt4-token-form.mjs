// @ts-check
// The service token is write-only (invariant MT4): the token form `TokenCard` in `client/sb-messages-screen.tsx`
// never shows or echoes the typed token. This rule reports, inside `TokenCard`: a `SettingsInput` without
// `secureTextEntry` (or with a value other than `true`); a `SettingsInput` given a `value`, `initialValue` or
// `defaultValue`; a read of `typed.current` other than an assignment to it or `const token = typed.current`; and any
// use of `token` or `text` other than its declaration, a parameter, a property name, a `.trim`, the assignment
// `typed.current = text` and the call `setToken({ token })`. So `hint={typed.current}`,
// `` toast.show(`${K.stored}: ${token}`) `` and `toast.show(text)` are reported. It also reports the file when it holds
// no function `TokenCard`, so a rename makes it report instead of going quiet.
const IN_FORM = "FunctionDeclaration[id.name='TokenCard']";
const INPUT = `${IN_FORM} JSXOpeningElement[name.name='SettingsInput']`;
const SECURE = "JSXAttribute[name.name='secureTextEntry']";

export default {
  files: ["client/sb-messages-screen.tsx"],
  selectors: [
    {
      selector: `${INPUT}:not(:has(${SECURE}[value=null])):not(:has(${SECURE} > JSXExpressionContainer > Literal[value=true]))`,
      message: "MT4: the token field hides what is typed (secureTextEntry).",
    },
    {
      selector: `${INPUT} > JSXAttribute[name.name=/^(value|initialValue|defaultValue)$/]`,
      message: "MT4: the token field is given no value.",
    },
    {
      selector:
        `${IN_FORM} MemberExpression[object.name='typed'][property.name='current']` +
        ":not(AssignmentExpression[operator='='] > MemberExpression.left)" +
        ":not(VariableDeclarator[id.name='token'] > MemberExpression.init)",
      message: "MT4: the typed token is read once, into token.",
    },
    {
      selector:
        `${IN_FORM} Identifier[name=/^(token|text)$/]` +
        ":not(VariableDeclarator > Identifier.id)" +
        ":not(:function > Identifier.params)" +
        ":not(MemberExpression[computed=false] > Identifier.property)" +
        ":not(MemberExpression[property.name='trim'] > Identifier.object)" +
        ":not(AssignmentExpression[left.object.name='typed'][left.property.name='current'] > Identifier.right)" +
        ":not(CallExpression[callee.name='setToken'] > ObjectExpression > Property[shorthand=true] > Identifier)",
      message: "MT4: the token reaches only a trim, the ref and setToken.",
    },
    {
      selector: `Program:not(:has(${IN_FORM}))`,
      message: "MT4: no function TokenCard here; if the token form was renamed, update lint-rules/mt4-token-form.mjs.",
    },
  ],
};
