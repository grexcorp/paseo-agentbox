// @ts-check
// The invariant C10: one place gives the model an agent is judged for. In server/claude-accounts.ts only the
// function `modelFor` reads `agentModels`, the models Paseo last said; every other reading there is reported in the
// forms of invariant/c10-agent-models (which holds the rest of `server/` and `shared/`), with the same making and
// writing allowed. It also reports the file when it holds no function `modelFor`, so a rename makes it report instead
// of going quiet, and a `modelFor` that calls no `agentModels.get(`. A second function `modelFor` in another scope of
// the file may read it too.
import { message, reads } from "./c10-agent-models.mjs";

const MODEL_FOR = "FunctionDeclaration[id.name='modelFor']";

export default {
  files: ["server/claude-accounts.ts"],
  selectors: [
    ...reads(`:not(${MODEL_FOR} *)`),
    {
      selector: `Program:not(:has(${MODEL_FOR}))`,
      message: `${message} No function modelFor here; if it was renamed, update lint-rules/c10-model-for.mjs.`,
    },
    {
      selector: `${MODEL_FOR}:not(:has(CallExpression > MemberExpression.callee[computed=false][object.name='agentModels'][property.name='get']))`,
      message: "C10: modelFor reads the model Paseo last said through agentModels.get(agentId).",
    },
  ],
};
