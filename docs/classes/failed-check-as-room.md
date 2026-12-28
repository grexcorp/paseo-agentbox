# A failed check counts as room, or hides a limit found before it

**How it is handled:**

A check that failed (no answer, an error other than a refusal) tells nothing of a limit.
One rule for the general checks and those with a model: the newest check that told the limit (`limitChecks` in
`shared/claude-model.ts`) decides whether the account is at its limit until that limit's end, whatever failed after it
(`accountState`); only after the end does a failed general check make the account count as failing.
The store keeps that check however many failed after it, for the general checks and those with a model alike
(`keepLimitChecks`, used by `addReading` and `addModelReading` in `server/claude-store.ts`), and the check just after
the reset is planned from it.
The failure is not hidden: while the limit holds, the newest failed check stays beside it (`failedCheck`), and the
card, Paseo's usage card and the warning at an agent's open tell it where and as long as they tell a failed check
without a limit (a stale one says nothing).
A failed check moves a waiting agent only where it is a refusal that no time ends (`REFUSALS`), and only to an account with
room by a check of its own (`moveOff`, C7): no answer from the one it waits for is no reason, and none from another one is
no room.
Whether there is room for one more chat of the queue has three answers (`server/queue/room.ts`, `roomForStart` in
`server/claude-accounts.ts`): a check that failed, a list not read whole and a number that makes no sense are *unknown*.

**Covered by:**

- C8, C10 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`, `test/claude.view.test.ts`), with the properties
  "C8: a limit a general check found holds through any run of failed checks until its end; only after it does the
  newest failed check decide", "C10: for an agent's model, an account has room only when the newest check with that
  model that answered found room (or none did), whatever failed after it" and "C8: keeping only the newest checks
  never changes what they tell, in general and for a model, however many failed after a limit" over generated check
  sequences
- C7: "C7: while the account a waiting agent would go on with is refused for good, it goes on with the next one that has
  room, never while its check only got no answer" (`test/claude-order.test.ts`), over every error of a check
- C17 (`test/claude-room.test.ts`), Q13 and Q14 (`test/queue-room.test.ts`): a question that fails or gets no answer is
  unknown, never room
