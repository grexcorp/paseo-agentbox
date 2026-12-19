// @ts-check
// The invariant C12: the waiting record is written only by compare and set. The store
// (server/claude-store.ts) keeps its waiting agents only in `load` and `replaceWaiting`, which replaces an agent's
// wait only while it is the one expected; the accounts part (server/claude-accounts.ts) hands it the wait its decision
// saw. This rule reports, in both files: a call of `setWaiting` (a write without a compare) and a method of that name;
// a `replaceWaiting(` call outside the functions or methods `wait`, `leave` and `endWait`; in `wait` and `leave`, a
// `replaceWaiting(` whose expected record (the second argument) is not `decision.waiting`, and a `wait` or `leave`
// that calls it without a parameter `decision: Decided`; an `endWait(` outside `forget` and the
// `host.addHook("agent.turn.before", ...)` hook; and an assignment to `this.waitingAgents` outside `load` and
// `replaceWaiting`. A file with neither a function `wait` (or `leave`) nor a method `replaceWaiting` is reported, so a
// rename makes it report instead of going quiet. The name `decision` is fixed here (a selector cannot bind the name of
// a parameter to an argument): a renamed parameter is reported although it is right, never passed.
/** @param {string} names @param {string} node */
const inside = (names, node) =>
  `:not(FunctionDeclaration[id.name=/^(${names})$/] ${node}):not(MethodDefinition[key.name=/^(${names})$/] ${node})`;
/** @param {string} name */
const callOf = (name) => `CallExpression:matches([callee.property.name='${name}'], [callee.name='${name}'])`;
const REPLACE = callOf("replaceWaiting");
const COMPARING = "wait|leave";
const comparing = `:matches(FunctionDeclaration[id.name=/^(${COMPARING})$/], MethodDefinition[key.name=/^(${COMPARING})$/] > FunctionExpression)`;
const hook =
  "CallExpression[callee.object.name='host'][callee.property.name='addHook'][arguments.0.value='agent.turn.before']";

export default {
  files: ["server/claude-accounts.ts", "server/claude-store.ts"],
  selectors: [
    ...["wait", "leave"].map((name) => ({
      selector: `Program:not(:has(MethodDefinition[key.name='replaceWaiting'])):not(:has(FunctionDeclaration[id.name='${name}']))`,
      message: `C12: no function ${name} (the accounts part) and no method replaceWaiting (the store) in this file.`,
    })),
    {
      selector: callOf("setWaiting"),
      message: "C12: setWaiting writes the waiting record without a compare; use replaceWaiting.",
    },
    {
      selector: "MethodDefinition[key.name='setWaiting']",
      message: "C12: the store has a setWaiting; its one writer of a wait is replaceWaiting.",
    },
    {
      selector: `${REPLACE}${inside("wait|leave|endWait", "CallExpression")}`,
      message: "C12: .replaceWaiting( outside wait, leave and endWait.",
    },
    {
      selector: `${comparing} ${REPLACE}:not([arguments.1.type='MemberExpression'][arguments.1.computed=false][arguments.1.object.name='decision'][arguments.1.property.name='waiting'])`,
      message: "C12: wait and leave replace only the wait their decision saw (decision.waiting).",
    },
    {
      selector: `${comparing}:has(${REPLACE}):not(:has(> Identifier[name='decision'][typeAnnotation.typeAnnotation.typeName.name='Decided']))`,
      message: "C12: wait and leave take the decision they compare with as `decision: Decided`.",
    },
    {
      selector: `${callOf("endWait")}${inside("forget", "CallExpression")}:not(${hook} CallExpression)`,
      message:
        "C12: endWait( outside forget and the agent.turn.before hook; only a message or an archive ends any wait.",
    },
    {
      selector: `AssignmentExpression[left.object.type='ThisExpression'][left.property.name='waitingAgents']${inside("load|replaceWaiting", "AssignmentExpression")}`,
      message: "C12: the waiting agents written outside load and replaceWaiting.",
    },
  ],
};
