// @ts-check
// The secret is write-only (invariant MT4): `useSecretField` in `client/sb-messages-screen.tsx`, the field the form and
// the dialog type it into with the one call that sends it, never shows or echoes the typed secret. (One made with
// *Generate* is shown once, by `SecretMaker` in `client/sb-secret.tsx`, never from here.) This rule reports,
// inside `useSecretField`: a `Field` without `secureTextEntry` (or with a value other than `true`); a `Field` given a
// `value`, `initialValue` or `defaultValue`; an `onChangeText` that is no inline function taking `text` first (so the
// text keeps a name the rule follows); a use of `typed` other than `typed.current` (so `typed["current"]` or an alias of
// the ref); a read of `typed.current` other than an assignment to it or `const token = typed.current`; and any use of
// `token` or `text` other than its declaration, a parameter, a property name, the empty check `x.trim() === ""` (or
// `!==`), the assignment `typed.current = text` and the call `setToken({ token })`. So `accessibilityLabel={typed.current}`,
// `return { filled, text }`, `onEdit(text)` and `setFilled(token.trim())` are reported. It also reports the file when it
// holds no function `useSecretField`, so a rename makes it report instead of going quiet.
const IN_FORM = "FunctionDeclaration[id.name='useSecretField']";
const INPUT = `${IN_FORM} JSXOpeningElement[name.name='Field']`;
const SECURE = "JSXAttribute[name.name='secureTextEntry']";
const EMPTY_CHECK = "BinaryExpression[operator=/^[!=]==$/][right.value='']";

export default {
  files: ["client/sb-messages-screen.tsx"],
  selectors: [
    {
      selector: `${INPUT}:not(:has(${SECURE}[value=null])):not(:has(${SECURE} > JSXExpressionContainer > Literal[value=true]))`,
      message: "MT4: the secret's field hides what is typed (secureTextEntry).",
    },
    {
      selector: `${INPUT} > JSXAttribute[name.name=/^(value|initialValue|defaultValue)$/]`,
      message: "MT4: the secret's field is given no value.",
    },
    {
      selector: `${INPUT} > JSXAttribute[name.name='onChangeText']:not([value.expression.params.0.name='text'])`,
      message: "MT4: the field's text goes to an inline function whose parameter is named text.",
    },
    {
      selector:
        `${IN_FORM} Identifier[name='typed']:not(VariableDeclarator > Identifier.id)` +
        ":not(MemberExpression[computed=false][property.name='current'] > Identifier.object)",
      message: "MT4: the ref of the typed secret is used only as typed.current.",
    },
    {
      selector:
        `${IN_FORM} MemberExpression[object.name='typed'][property.name='current']` +
        ":not(AssignmentExpression[operator='='] > MemberExpression.left)" +
        ":not(VariableDeclarator[id.name='token'] > MemberExpression.init)",
      message: "MT4: the typed secret is read once, into token.",
    },
    {
      selector:
        `${IN_FORM} Identifier[name=/^(token|text)$/]` +
        ":not(VariableDeclarator > Identifier.id)" +
        ":not(:function > Identifier.params)" +
        ":not(MemberExpression[computed=false] > Identifier.property)" +
        `:not(${EMPTY_CHECK} > CallExpression.left > MemberExpression.callee[property.name='trim'] > Identifier.object)` +
        ":not(AssignmentExpression[left.object.name='typed'][left.property.name='current'] > Identifier.right)" +
        ":not(CallExpression[callee.name='setToken'] > ObjectExpression > Property[shorthand=true] > Identifier)",
      message: "MT4: the secret reaches only its empty check, the ref and setToken.",
    },
    {
      selector: `Program:not(:has(${IN_FORM}))`,
      message:
        "MT4: no function useSecretField here; if the secret's field was renamed, update lint-rules/mt4-token-form.mjs.",
    },
  ],
};
