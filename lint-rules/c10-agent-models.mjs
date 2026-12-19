// @ts-check
// The invariant C10: one place gives the model an agent is judged for, `modelFor` in server/claude-accounts.ts; no
// other code reads `agentModels`, the models Paseo last said. This rule reports, in every script file of `server/`
// and `shared/` but that one (invariant/c10-model-for holds it there, with the same reads), any use of the name
// `agentModels` as code: `agentModels.get(id)`, `.has(id)`, `agentModels?.get(id)`, `agentModels["get"]`, a spread
// `[...agentModels]`, an alias `const copy = agentModels`, a destructured `const { agentModels } = x`, a type key
// `{ agentModels: Map<string, string> }`, `x.agentModels.get(id)`, a private `#agentModels`; and any string, template
// or regular expression text that holds the word (`x["agentModels"]`). It allows what is no judgment: making it,
// `const agentModels = new Map<...>()`, and writing it, `agentModels.set(` and `agentModels.delete(` (also as
// `x.agentModels.set(`). Comments are not code, and a longer name such as `agentModels2` is another name. It does not
// see the name built at run time.
const WRITE =
  "CallExpression[optional=false] > MemberExpression.callee[computed=false][property.name=/^(set|delete)$/]";
const NAME = "agentModels";
const WORD = `/\\b${NAME}\\b/`;
export const message =
  "C10: every judgment reads an agent's model through modelFor in server/claude-accounts.ts, not agentModels.";

/** The names `agentModels` that read it; `allowed` takes back the ones a file may read. @param {string} allowed */
export const reads = (allowed) => [
  {
    selector:
      `:matches(Identifier, PrivateIdentifier, JSXIdentifier)[name='${NAME}']` +
      ":not(VariableDeclaration[kind='const'] > VariableDeclarator[init.type='NewExpression'][init.callee.name='Map'][init.arguments.length=0] > Identifier.id)" +
      `:not(${WRITE} > Identifier.object)` +
      `:not(${WRITE} > MemberExpression.object[computed=false] > Identifier.property)` +
      allowed,
    message,
  },
  ...[`Literal[raw=${WORD}]`, `TemplateElement[value.raw=${WORD}]`, `JSXText[raw=${WORD}]`].map((selector) => ({
    selector,
    message,
  })),
];

export default {
  files: ["server/**", "shared/**"],
  ignores: ["server/claude-accounts.ts"],
  selectors: reads(""),
};
