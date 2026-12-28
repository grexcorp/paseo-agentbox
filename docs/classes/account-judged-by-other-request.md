# An account judged by a request other than the agent's (a check with another model than the agent uses)

**How it is handled:**

Every judgment of an account for an agent goes through `stateFor` in `shared/claude-model.ts` with the agent's model:
the general check, and the check made with that model.
Accounts are checked with each model agents use now (`modelOfAgent`), and every window of an answer is read, so a
limit of one model shows.
The model an agent is judged for comes from one function, `modelFor` in `server/claude-accounts.ts`: what Paseo said
last, else the one the waiting agent stopped with (kept on disk), else the model of its move while that holds; so a
restart, which forgets what Paseo said, keeps it; a source check fails when other code reads `agentModels`.
At the first open of a new chat Paseo doesn't know the chat yet, so nothing says its model: the queue names it before
it asks for the chat (`chatToCome`, C17); a chat started by hand opens by the general check alone.
For a model, `stateFor` reads only the checks with it that told its limit (`limitChecks`; a failed check tells
nothing, see [failed-check-as-room.md](failed-check-as-room.md)): a limit that ended since counts as unchecked for that model, and a limit found with the
model holds while the general check is stale or failed; at both a general limit and the model's own, the one that ends
later counts, and a move notes the model when its limit ends last (`limitModel`), so a move from before there were orders holds until that reset.
Before a move after a failed turn, the accounts the agent may move to are checked with its model, as at an open;
before a waiting agent goes on, the account it would get must have room by a recent check with its model, made first
when there is none.

**Covered by:**

- C10 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`, `test/claude.view.test.ts`), with the property "C10:
  for an agent's model, an account at a general limit and the model's own counts as full until the
  later one, when moving and waiting, and only the agent moves while the account serves other models" over generated readings, and the lint rules `invariant/c10-model-for`
  ([lint-rules/c10-model-for.mjs](../../lint-rules/c10-model-for.mjs)) and `invariant/c10-agent-models`
  ([lint-rules/c10-agent-models.mjs](../../lint-rules/c10-agent-models.mjs)): no code but `modelFor` reads `agentModels`
- "C17: a chat of the queue opens with the account that was found to have room for it" (`test/queue.plugin.test.ts`)
- the tests of C7, C8 and C11 that name a model's own limit (after a restart, after its reset, after a failed check)
