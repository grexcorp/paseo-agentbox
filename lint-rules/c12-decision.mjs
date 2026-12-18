// @ts-check
// C12 (docs/invariants/claude-accounts.md): a decision about an agent is acted on only while it holds. Only
// `decidedNow` in server/claude-accounts.ts makes a `Decided`: a class of that file, not exported, with a private
// field, so an object literal or a copy spread from an older decision is a type error (the typecheck test of C12) and
// `staleBecause` refuses any other copy at run time. This rule reports, in that file: a missing function `move`,
// `wait`, `goOn`, `decidedNow`, `staleBecause`, `onTurnFailed`, `resumeWaiting` or `accountForOpen` (so a rename
// makes it report instead of going quiet); `Decided` that is no class of the file (an interface), is exported or has
// no private field; a `new Decided` outside `decidedNow`; an assertion to `Decided` (`as Decided`, `<Decided>`); a
// `.reload(` or `.send(` outside `goOn` and the reopen RPC (`host.handle(claudeReopenRpc, ...)`); a `.setOverride(`
// with a value other than null outside `move`; a `move`, `wait` or `goOn` that takes no `Decided` first (or second,
// after the Paseo calls) or does not call `staleBecause`; and an await in `onTurnFailed`, `resumeWaiting`,
// `accountForOpen` or `goOn` that is not `await step(...)`. Who writes a wait is checked in
// test/claude.model.test.ts. It takes `await (step(...))` (the brackets are not in the tree) and counts a private
// field of a class nested in `Decided`.
const FUNCTIONS = [
  "move",
  "wait",
  "goOn",
  "decidedNow",
  "staleBecause",
  "onTurnFailed",
  "resumeWaiting",
  "accountForOpen",
];
const ACTING = "^(move|wait|goOn)$";
const DECIDING = "^(onTurnFailed|resumeWaiting|accountForOpen|goOn)$";
const reopenRpc =
  "CallExpression[callee.object.name='host'][callee.property.name='handle'][arguments.0.name='claudeReopenRpc']";
const takesDecided = (index) => `[params.${index}.typeAnnotation.typeAnnotation.typeName.name='Decided']`;

export default {
  files: ["server/claude-accounts.ts"],
  selectors: [
    ...FUNCTIONS.map((name) => ({
      selector: `Program:not(:has(FunctionDeclaration[id.name='${name}']))`,
      message: `C12: no function ${name} in this file.`,
    })),
    {
      selector: "Program:not(:has(ClassDeclaration[id.name='Decided']))",
      message: "C12: Decided is no class of this file.",
    },
    {
      selector: ":matches(ExportNamedDeclaration, ExportDefaultDeclaration) > ClassDeclaration[id.name='Decided']",
      message: "C12: Decided is exported; only decidedNow makes one.",
    },
    {
      selector:
        "ClassDeclaration[id.name='Decided']:not(:has(ClassBody > :matches(PropertyDefinition, MethodDefinition, AccessorProperty) > PrivateIdentifier.key))",
      message: "C12: Decided has no private field, so a copy of a decision would pass as one.",
    },
    {
      selector:
        ":matches(TSAsExpression, TSTypeAssertion)[typeAnnotation.type='TSTypeReference'][typeAnnotation.typeName.name='Decided']",
      message: "C12: an assertion to Decided; only decidedNow makes one.",
    },
    {
      selector: "NewExpression[callee.name='Decided']:not(FunctionDeclaration[id.name='decidedNow'] NewExpression)",
      message: "C12: a Decided made outside decidedNow.",
    },
    {
      selector: `CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.property.name=/^(reload|send)$/]:not(FunctionDeclaration[id.name='goOn'] CallExpression):not(${reopenRpc} CallExpression)`,
      message: "C12: .reload( or .send( outside goOn: only goOn opens an agent again and tells it to go on.",
    },
    {
      selector:
        "CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.property.name='setOverride']:not([arguments.1.raw='null']):not(FunctionDeclaration[id.name='move'] CallExpression)",
      message: "C12: .setOverride( with a value outside move: a move is recorded only with a decision that holds.",
    },
    {
      selector: `FunctionDeclaration[id.name=/${ACTING}/]:not(${takesDecided(0)}):not(${takesDecided(1)})`,
      message: "C12: move, wait and goOn take a Decided.",
    },
    {
      selector: `FunctionDeclaration[id.name=/${ACTING}/]:not(:has(CallExpression[callee.name='staleBecause']))`,
      message: "C12: move, wait and goOn ask staleBecause whether their decision still holds.",
    },
    {
      selector: `FunctionDeclaration[id.name=/${DECIDING}/] AwaitExpression:not([argument.type='CallExpression'][argument.callee.name='step'])`,
      message: "C12: an await of a decision not through step.",
    },
  ],
};
