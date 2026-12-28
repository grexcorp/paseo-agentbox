# A promise nobody awaits

So its rejection is lost or ends the process as unhandled, and work the caller thinks done still runs

**How it is handled:**

The lint rule `@typescript-eslint/no-floating-promises` stands on error in `eslint.config.mjs` and `npm run lint`
runs it as part of `npm run check`, so CI fails on a promise nobody awaits, handles or marks with `void`.
A promise is awaited where the caller needs its result or its error; otherwise its rejection is handled as the place
already does (a log line, a toast, false).
`void` only marks a promise that cannot reject or handles its rejection inside: the request model's `track` and a
settings write through `updateChanged`.
The rule's one option, `allowForKnownSafeCalls`, names `test` of `node:test` (it fulfills once the test ends, pass or
fail, and never rejects); no other option and no comment that turns the rule off takes a finding out.
The instances fixed when the rule came: a settings unsubscribe left unhandled in the stop of `server/plugin.ts`, of
`server/claude-accounts.ts` and of `server/switchboard/stage2.ts` (now logged), the client's removals in
`index.client.tsx` (now handed to Paseo), and a bundle switch's write in the bundle picker, which the flat list of
services (`client/assigned-services.tsx`) replaced.

**Covered by:**

- the lint rule in `eslint.config.mjs`, run by `npm run check`
