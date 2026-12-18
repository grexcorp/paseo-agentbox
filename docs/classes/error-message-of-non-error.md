# A rejection handler that reads `error.message` of a value that need not be an Error

So a promise that rejects with `undefined`, `null` or a string makes the handler throw itself, and the promise the
handler returns rejects unhandled

**How it is handled:**

The lint rule `@typescript-eslint/use-unknown-in-catch-callback-variable` stands on error in `eslint.config.mjs`, so
the parameter of every `.catch` callback and every rejection callback of `.then` is typed `unknown`, and the typecheck
refuses reading `.message` of it.
A handler takes the text through one function, `messageOf` in `shared/one-line.ts`: an Error's message or an object's
text `message`, else the value as text, and it never throws; a log line still passes it through `outside` in
`server/log-text.ts`.
A function that shows a failure takes its text, not an Error (`headline` in `client/settings-screen.tsx`, `vaultView` in
`client/boxes-view.ts`).
A `catch` block's variable is `unknown` already (`strict`); it is never cast to `Error` to read `.message`, also not
when it is kept for later (a failed revoke in `server/sessions.ts`, a failed go-on in `server/claude-accounts.ts`).
The rule does not see such a cast: it is read in review.
The instances fixed when the rule came: the handlers of `server/plugin.ts`, `server/claude-accounts.ts`,
`server/claude-store.ts`, `server/leftovers.ts` and `server/proxy-ca.ts`, the reopen toast of `client/claude-screen.tsx`,
and every `(error as Error).message` in `server/`, `client/` and `scripts/smoke-live.ts`.

**Covered by:**

- the lint rule in `eslint.config.mjs`, run by `npm run check`
- "messageOf: an Error or an object with a text message gives that message; any other rejection reason gives its
  text, and none throws" (`test/one-line.test.ts`)
