// @ts-check
// One write at a time in the Messages tab (MT5, docs/invariants/messages-tab.md): every write of the messages document
// in `client/sb-messages-screen.tsx` runs inside the tab's one runner `one`, so no control writes beside another. This
// rule reports every call of `update` or `updateChanged` there that is not inside a call of `one` (in the function
// handed to it), however it is awaited or assigned: `await updateChanged(update, change, text)` beside the runner is
// reported, `one(async () => { await update(change); })` is not. As the rule only sees calls by these names, it also
// reports the file when it holds no call of `update` and none of `updateChanged`, so renaming the writes makes it
// report instead of going quiet.
const WRITE = "CallExpression[callee.name=/^(update|updateChanged)$/]";

export default {
  files: ["client/sb-messages-screen.tsx"],
  selectors: [
    {
      selector: `${WRITE}:not(CallExpression[callee.name='one'] *)`,
      message: "Write the messages document inside the tab's one runner: one(() => ...) (MT5).",
    },
    {
      selector: `Program:not(:has(${WRITE}))`,
      message:
        "MT5: no call of update or updateChanged here; if the writes were renamed, update lint-rules/mt5-one-write.mjs.",
    },
  ],
};
