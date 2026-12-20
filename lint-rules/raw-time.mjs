// @ts-check
// Raw time only in the real time adapter (docs/classes/request-without-deadline.md): every clock reading and timer of
// `server/` and `shared/` goes through a `Clock` (`REAL_CLOCK` in `server/time.ts`, the manual clock in tests), and
// every remaining time lives in `server/deadline.ts`. This rule reports, in every script file of `server/` and
// `shared/` but `server/time.ts`: any name `setTimeout`, `setInterval` or `setImmediate` (a call, a reference handed on, an import
// from `node:timers`, `globalThis.setTimeout`) and a key `x["setTimeout"]`; any read of `performance.now` or
// `Date.now` (a call, a reference handed on as a wall clock, also `Date["now"]`); a `new Date()` with no argument (a
// read of the wall clock); and a `Math.max(<number literal>, ...)` whose arguments hold a subtraction with a clock
// reading in it (a call of `now()` or `x.now()`): a remaining time with a floor. A wall clock as a number is `wallMs`
// of `server/time.ts`, a turn of the event loop its `afterTurn`. Comments and texts are not code. It does not see a
// name built at run time or a floor on a difference of values read earlier (`Math.max(0, end - started)`).
const TIMER = "setTimeout|setInterval|setImmediate";
const reading = "CallExpression:matches([callee.name='now'], [callee.property.name='now'])";
const message =
  "Raw time only in the real time adapter: server/ and shared/ read time and set timers through a Clock (server/time.ts).";
const floor =
  "A remaining time with a floor: after its deadline nothing begins, so take the time left from a Deadline (server/deadline.ts).";

export default {
  files: ["server/**", "shared/**"],
  ignores: ["server/time.ts"],
  selectors: [
    { selector: `Identifier[name=/^(${TIMER})$/]`, message },
    { selector: `MemberExpression[computed=true][property.value=/^(${TIMER})$/]`, message },
    { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message },
    {
      selector:
        "MemberExpression[object.name=/^(performance|Date)$/]:matches([computed=false][property.name='now'], [property.value='now'])",
      message,
    },
    {
      selector: `CallExpression[callee.object.name='Math'][callee.property.name='max']:has(> Literal[value=type(number)]):has(BinaryExpression[operator='-'] ${reading})`,
      message: floor,
    },
  ],
};
