# Claude accounts

Code: `shared/claude-model.ts`, `server/claude-accounts.ts`, `client/claude-view.ts`

Property tests in `test/claude.model.test.ts`; the plugin tests in `test/claude.plugin.test.ts` run the real
request against a stand-in gateway (a local HTTP server). See [Claude accounts](../claude-accounts.md).

### C1

A check goes only to the gateway address of the settings, follows no redirect and carries a placeholder token; a reading
holds numbers and an error kind, never text of the answer, a request ID or a token, also on disk. A check counts only
for the address it ran for: an answer that comes once the account is gone or has another address is dropped, and the
other address is checked instead, unless someone did meanwhile. The checks kept are of one address (`keepGateway` in
`server/claude-store.ts`): with another one, set also while the plugin did not run, they are dropped in the same run of
code. Without an address they stay, and so do those of a version that did not note theirs. A failed turn whose checks a
change of the address dropped is judged by new ones, and an account without any check gets one before the agent is moved
or all are called full. The address is noted on disk with the time it was set, before any check made there: so a start
can tell the checks of another address on disk, also after a full disk or an end in between, and drops them. While the
timed checks or automatic switching are on, an account without any check is checked as soon as a change of the settings
leaves it with an address, not only at the next round (the first settings applied after a start count as the start), and
only such accounts are.

**Test:**

- "C1: a check goes only to the gateway address, as Claude Code asks, with a placeholder token, and keeps no text"
- "C1: no gateway address, no check; a redirect is not followed"
- "C1: an account nobody checked yet is checked as soon as the settings name it and a gateway: with the first address,
  and one added later"
- "C1: a gateway address set while the check after a failed turn runs does not leave the agent at its limit"
- "C1: a check counts only for the gateway address it ran for: with another one set meanwhile, that one is checked
  and the old answer is dropped"
- "C1: a dropped answer has the other address checked only when nobody did meanwhile"
- "C1: once the gateway address changes no check of the one before counts, general or with a model, also after a
  restart; the new one is asked at once while the timed checks are on"
- "C1: a gateway address set while the other accounts are checked with the agent's model, also
  one put back meanwhile, does not leave the agent at its limit without a word"
- "C1: a full disk at a change of the gateway address leaves no checks that count at another address after a restart, and
  those made at the new one since count there"
- "C1: a check's answer: numbers from Anthropic's headers, else the error the answer shows"
- "C1: a reading holds no text of the answer, whatever the headers say"

### C2

A move whose agent cannot be opened again or told to go on is still logged, as not continued; the record holds no text
of the agent.
A project's name is kept with its first 200 characters (`PROJECT_NAME_KEPT`), its ID with up to 4096, as long as a path
can be: so a long name leaves the tab readable, and a long ID keeps a waiting agent across a restart.
No text of an agent is kept or shown, neither its error text nor a prompt.

**Test:**

- "C2: an agent that cannot be opened again or told to go on is listed as not continued; the record holds no text of it"
- "a project's long name or ID keeps the tab readable after a move, and its waiting agent across a restart"

### C3

Only names that match `ACCOUNT_NAME` (`shared/claude-settings.ts`) reach the settings, the gateway address and
`CLAUDE_GATEWAY_ACCOUNT`; the open hook sets the project's account over the active one, and nothing for another
provider, a history view or an untrusted workspace.

**Test:**

- "C3: only names of the pattern go into the settings, the address and the variable"
- "C3: the open hook sets the account: the project's own over the active one; nothing for another provider, a history
  view or an untrusted workspace"

### C4

The recommendation, and with it every automatic choice, never picks an account that is flagged, at its limit, failing,
unchecked for 30 minutes or within 7 days of its token's end. Among the rest, it never passes over an account with
room for one that *Needs a look*: one rule decides both (`hasRoom` in `shared/claude-model.ts`).
With an order (`accountOrder` in `shared/claude-settings.ts`, the one home of what holds for a project) only its accounts
count, and the first of them from the top that may be chosen is picked, also one running low. An account listed twice or
no longer known counts for nothing there, so a document written by hand stays valid. Settings without an order choose as
before there were orders.

**Test:**

- "C4: the recommendation never picks an account that is flagged, full, failing, unchecked or about to lose its token"
- "C4: a flagged account is never switched to; with no account left, nothing moves and the notice says which is free
  first"
- "one standing per Claude account on every tab: the accounts tab's row, the overview's tile, Boxes; and no account is
  recommended whose pill says At limit or Not working, nor one that needs a look while another has room, nor one worse
  than the active one, over random checks and checks with a model" (`test/claude-account.test.ts`)
- In `test/claude-order.test.ts`: "C4: with an order, the first account from the top that has room, whatever lasts
  longer; one that may not be chosen is passed over", "a project follows the order for all, starts it with an account of
  its own, or has an order of its own, and goes back", "an account removed at the first place, in the middle and at the
  end, for all and in a project's own order", "an order that names an account twice, one that is not in the list, or too
  many: the document stays valid or is refused as a whole", "C4: settings of 1.0.0 read as before: no order, the same
  first account, and the account that lasts longest at a limit"
- "the recommendation passes over no account with room: one at 70 percent of its five hours runs low, whatever its
  week"

### C5

An agent is moved only with automatic switching on, only off an account at its limit, never to the account it is on, and
never back to one it was moved off in the last 30 minutes, so with n accounts it is moved at most n - 1 times in that
time. To the next one it goes on at once. Without an account to move to it waits (C7), and does not go on with one it was
moved off in that time either, also when another agent moved the project there (`resumeAccount`). Only an open someone
makes gives it its project's account within the 30 minutes, and so does a choice of the user: a change of the settings
that gives its project another first account, or that ends the move of its project or its own (`applySaved`), and the button
that sends the project back. The account it stopped on is none it was moved off: where it was opened there again within
those 30 minutes, it goes on there as soon as that one has room.
Two moves are off an account that is not at its limit, both a waiting agent's: off one that is refused (C7), and off its
project's one while that is an account it was moved off in the last 30 minutes. The second is no switch away from there:
*Recent switches* names the account the agent stopped on, or has no line where it goes on with that one. It does the
same where a waiting agent goes on with the account its project is on already, unless its last line since it waits names
that account; a try there that a change or the plugin's stop ended, so that the agent waits on, has no line.
Before that is decided, and before an agent opens with its account at its limit, also one the open's own check just
found, each other account it may get whose last check is
over nine minutes old is checked, general and with its model.
It is moved, and a new agent is given an account, as C4 chooses: by the order, and without one an account with room
before one running low. Its project's account comes before both when that is another one with room (C11).

**Test:**

- "C5: a switch only with automatic switching on, only off a full account, never to an account it left within the
  cooldown, never to the same account"
- "C5: a failed turn at the limit moves the agent, opens it again and tells it to go on; not again within the cooldown"
- "C5: a waiting agent goes on with its own account or the next one, and with one it left only after 30 minutes"
  (`test/claude.model.test.ts`)
- "C5: an agent goes on down the accounts, a full, then b ten minutes later, then c, and never back to one it left in
  the last 30 minutes, also with the timed checks off"
- "C5: over limits, resets, models and changed orders, no agent is moved, or goes on after a wait, to an account it was moved
  off at a limit in the last 30 minutes, and none is moved to one at its limit", "C5: a project's move ends as its account
  may no longer be chosen by itself, so no agent follows it there; the account the user put first is taken in any case",
  "C5: a waiting agent whose own move was taken off does not go on with its project's account within 30 minutes of leaving
  it"
  (`test/claude-order.test.ts`)
- "C5: a waiting agent does not go on within 30 minutes on the account it was moved off, also when another agent moves the
  project there", "C5: a waiting agent moved alone and closed does not go on
  within 30 minutes with the account it left", "C5: the account the user put first is checked before a move, also one that is never chosen by itself"
- "C5: a waiting agent goes on at once when the user's change ends its project's move, also where the first account stays
  the same", "C5: a waiting agent moved alone goes on at once when the user's change ends its own move, also where the
  first account stays the same", "C5: a change of the settings that ends no move leaves a waiting agent off the account it
  left in the last 30 minutes"
- "C5: Recent switches names the switch of a waiting agent that goes on where its project is already", "C5: Recent
  switches names a waiting agent's switch once, also where a change of the settings stops its first try to go on", "C5:
  Recent switches says that a waiting agent went on where its project is already, also where the plugin's stop came into
  its first try", "C5: Recent switches has no second line for a waiting agent that goes on with the account an open moved
  it to", "C5: a waiting agent Paseo refuses to open waits no more, also where a change or the plugin's stop comes as its
  switch is recorded"
- "with the timed checks off, an account checked long ago is checked again before an agent at its limit is left waiting,
  or opens on a full account"
- "C5: an open that finds its account full gets one with room, checked first when its last check is old, whether the limit
  was known before or its own check found it, also the account it was moved off before"
- "C5: with the limit known before the open the others are checked at once, also while one of them does not answer with the
  agent's model"
- "C5: a moved agent that opens on its new account with room has no other account checked for it"
- "a switch passes over no account with room for one running low"
- "an open passes over no account with room for one running low"

### C6

Paseo's usage list gets one card per listed account and the agent's own account in its popover, with the two limits,
their pace, *Active* and the token's end, or the error text instead of numbers.

**Test:**

- "C6: Paseo's usage cards: every account, the agent's own in its popover, numbers with pace, Active and the token's
  end"

### C7

An agent that stopped at a limit with every other account of its order full, with switching on, waits, also across a restart, and
goes on (opened again, told to continue) once the account it would get at its next open has room by a check (for its
model, which the wait keeps across a restart, also by a check with that model that told its limit; each made anew first
when it is over nine minutes old), while switching is on: switched off, also while that check runs, it
keeps waiting (`resumeAccount` gives no account then, and C12 stops what was decided before); at most once, and a
failure to open it again is told.
No agent waits on for an account that is refused (`REFUSALS` in `shared/claude-model.ts`: the token, the session or the
service behind the account no longer works, or the gateway doesn't know it), as no time ends that. While the account at
its next open is, one is chosen for it as for an agent of the project that stops at that moment (`moveOff`, C4 and C5):
the same order, the same 30 minutes, and the account it stopped on counts with the others. Its project moves with it
only where the project's account is at its limit itself, as with any agent that stops (C11); where that one is refused,
the agent goes on alone and the project stays. The notification and the switch log name why the check of the refused one
failed. The account it goes on with has room by a check, made anew like any before it goes on: no answer, a 502 or a 529
is neither a refusal nor room. A refusal older than 30 minutes counts no more: the agent waits on.
The account the notification names as free first is the one it goes on with then, by the checks so far, and the one an agent
of the project that stops then goes on with: also a third one while the new one is refused, its project's own where that is
never chosen by itself, and one it left in the last 30 minutes once these are over. It names none (`firstToGoOn`) that is
free only while the agent waits for an account of which no check says when it has room.
While an agent waits for an account it may get of which the checks say neither that it has room for it nor until when it
is at its limit, a round runs every ten minutes, also with the timed checks off: no check just after a reset is planned then.
The move its open would make to that account is kept first, with its model, so the open after it gets the account the
log and the notification name.
It leaves the list once it was told to go on, or once its reopening or message failed while the resume's decision still
held (told, as above), and only the wait the resume decided on: a message that fails after a settings change or the
stop's begin made the decision stale (C12) leaves it waiting (a message to the agent has ended the wait already), and a
wait its new turn wrote meanwhile (stopped at a limit again) stays; the turn that message starts is not taken for
someone writing to it, also in the log (as Paseo 0.21.6 runs agent.turn.before for it before `send` answers, premise
`turn-before-send-answers`; a hook that comes only after finds no wait left to end and says nothing).
Writing to it (also while the failed turn is still handled) or archiving it ends the wait, also before the plugin has
read its files after a start (`endWait` waits for that read, which would otherwise put the wait back).
Of what happened while the plugin was off no hook tells, so before an agent goes on Paseo's snapshot of it is read
(`endedUnseen`): archived, no longer there, or with a user's message since the wait began, it is taken off the list;
unread, it goes on waiting until the next look, ten minutes later at most, which the log says once.
Paseo notes the time of a message it refused too, so the plugin's own last one counts as nobody's writing (`tried`,
kept until the plugin stops).
A write of the waiting list that failed is made again every few seconds (`WAITING_AGAIN_MS`) until one works, and once
more at the plugin's stop (`ClaudeStore.idle`), so the next start does not tell an agent again that was told already.
One gap stays: when the process ends before a write works again, within those seconds or on a disk that is still full,
that agent gets `Continue.` once more, unless Paseo recorded the first one by then.

**Test:**

- "C7: an agent left waiting with every account full goes on once an account has room, also after a restart"
- "C7: after a restart, a waiting agent goes on at the first hook of any kind, not only an agent's"
- "C7: after a restart, a waiting agent goes on with no app and no hook once the plugin's own client counts, not before
  Paseo knows its hooks"
- "C7: an agent whose accounts are all full within 30 minutes of its move waits, and goes on after a reset"
- "C7: with every account of the order full and another with room, the agent waits, and goes on with the first of the
  order that is free again" and "an order of one account alone: its agents wait for it, also while another has room"
  (`test/claude-order.test.ts`)
- "C7: the account named as free first may be one the agent left in the last 30 minutes: once it may go back and that one
  has room", "C7: the account named as free first may be the project's own, also where that is never chosen by itself"
  and "C7: the account named as free first may be the project's own, never chosen by itself, that the agent left in the
  last 30 minutes" (`test/claude-order.test.ts`), "C7: an agent that waits while its project's new account may no longer be chosen by itself
  goes on once its own has room", "C7: a waiting agent goes on at once when its project is sent back to an
  account with room"
- "C7: while the account a waiting agent would go on with is refused for good, it goes on with the next one that has room,
  never while its check only got no answer", "C7: a third account named as free first is the one a waiting agent goes on
  with once it has room, as an agent that stops then does", "C7: the account named as free first is the one a waiting agent
  goes on with, not before and not another, and the one an agent that stops then goes on with" (`test/claude-order.test.ts`),
  "C7: a waiting agent whose project's new account is refused goes on with the third account its notification named, and is
  not moved back within 30 minutes", "C7: a waiting agent whose project's new account is refused goes on
  with its old one once that has room, and the app says why", "C7: a waiting agent whose project's new account only gives
  no usable answer keeps waiting, though its old one has room", "C7: a waiting agent that can't be opened again with its
  old account is told that the check of the new one failed"
- "C7: a waiting agent archived, deleted or written to while the plugin was off is not opened again nor told to go on; one
  Paseo can't read then goes on waiting"
- "C7: a waiting agent goes on only with an account a check of the last minutes found room at: one found full anew is passed over"
- "C7: a waiting agent whose message to go on Paseo refused after a settings change goes on later: that message is
  nobody's writing"
- "an agent Paseo can't read is said once to go on waiting, not at every check"
- "C7: a waiting agent goes on also when the checks no longer say until when the accounts are at their limit, as after a
  change of the gateway address, with the timed checks off"
- "C7: with the timed checks off no round is made for an account a waiting agent can't get, nor while the checks say until
  when each one it may get is at its limit, also for its model"
- "C7: a waiting agent someone writes to, or that is archived, is not resumed"
- "C7: an agent archived while another waiting agent is opened again is not told to go on"
- "C7: a message while the check after the failed turn runs keeps the agent from waiting"
- "C7: waiting agents stay put while automatic switching is off, and one that cannot be opened again is reported"
- "C7: an agent waiting at its model's own limit stays waiting after a restart while only the general check finds room,
  and goes on once a round's check with its model does"
- "C7: a waiting agent goes on with an account only once a check with its model finds room there, not by the general
  check alone"
- "C7: automatic switching turned off while a waiting agent's account is checked with its model keeps the agent waiting:
  not opened again, not told to go on"
- "C7: a waiting agent goes on only while automatic switching is on, and with the move its open would make"
  (`test/claude.model.test.ts`)
- "C10: a waiting agent goes on with the account its log names, also when it opens with no model known: its move is kept
  for that open"
- "C7: the turn a resumed agent's message to go on starts is not taken for someone writing to it"
- "C7: the turn a resumed agent's message to go on starts is not taken for someone writing to it, also when
  agent.turn.before comes only after send answered"
- "C7: a wait written while a resumed agent is told to go on (its new turn stopped at the limit again) stays: the resume
  takes off only the wait it saw"
- "C7: a waiting agent whose message to go on fails while nothing its resume was decided on changed leaves the list, and
  a notification says it could not go on"
- "C7: after a restart, an archive or a message that comes while the plugin still reads its files ends the wait the
  files hold"
- "C7: a resumed agent whose way off the waiting list could not be written once is not told to go on again after a stop
  and a restart"
- "C7: a way off the waiting list that could not be written is written again soon, so an end of the process without a
  stop has no agent told to go on twice"

### C8

A limit ends with the reset that was ahead when the check found it, or ten minutes after the check when the refusing
window's reset was past by then (the host's clock runs ahead), never with another window's reset. Where the answer
names no window that refused and none is full, it is the earliest reset of them all, or those ten minutes when that was
past. A check whose limit has ended says nothing until the account is checked again: 30 seconds after the reset, in the
next round, or before an agent opens on it.
A check that failed (no answer, an error other than a refusal) neither ends nor hides a limit found before it, however
many follow: one rule for the general checks and those with an agent's model (`limitChecks` in
`shared/claude-model.ts`), and the checks kept, general or with a model, always hold the newest one that told the limit
(`keepLimitChecks`); the account is still checked just after that limit's reset, with the model for a model's limit.
Only after the limit's end does a failed general check make the account count as failing.
While the limit holds, the newest failed check is still told where a failed check is told, and as long (a check older
than 30 minutes says nothing, with or without the limit): the account's row says *Not working* with the limit, when it
is free again and the failure, Paseo's usage card the limit, how long it lasts and the failure, and an agent's open
warns of it.
For a model, once its limit has ended, the account has no room for that model until a check with it finds some.

**Test:**

- "C8: a limit a general check found holds through any run of failed checks until its end; only after it does the newest
  failed check decide" (generated check sequences)
- "C8: a weekly limit found before a failed general check counts for an agent's model whose own limit ends earlier"
- "C8: a run of failed general checks, longer than the checks kept, leaves the account's limit standing and the check
  just after its reset planned"
- "C8: an account at its limit whose newest check failed: Paseo's usage card and the open warning tell the failure
  beside the limit"
- "C8: an account at its limit whose newest check failed shows the problem, and when it is free again"
  (`test/claude.view.test.ts`)
- "C8: a failed check after a limit is told beside it only while it is recent, as without the limit"
- "C8: an account at its limit whose newest check failed long ago: no warning at an open, as without the limit"
- "C8: an account at its limit whose newest check failed long ago shows the limit alone, as without the limit"
  (`test/claude.view.test.ts`)
- "C8: a refusal ends with the reset that was ahead at the check, not with a later one"
- "Check Again checks an account also after the host's clock was set back"
- "a refusal whose reset is past by this host's clock holds for ten minutes, whatever other windows' resets are ahead:
  the account has no room" (`test/claude.model.test.ts`)
- "C8: a limit that ended since the last check is no longer known: the account counts as unchecked until checked again"
- "C8: a full account is checked again just after its reset, and a waiting agent goes on then"
- "C8: an agent opening after its account's reset, before the next round, gets a fresh check first"
- "C8: a model's limit that ended since its check is no longer known: no room for that model until it is checked with it
  again"
- "C8: a turn that fails at a model's own limit moves the agent to an account whose limit for that model ended since its
  check, once a check with the model finds room"
- "C8: a failed check with a waiting agent's model leaves its model's limit standing: the agent waits, and the account
  is checked with the model just after the reset the refusal named"
- "C8: keeping only the newest checks never changes what they tell, in general and for a model, however many failed
  after a limit" (generated check sequences)
- "C8: a run of failed checks with a waiting agent's model, longer than the checks kept, leaves its model's limit
  standing and the check just after its reset planned"

### C9

No clock time is made on the daemon: notifications and usage cards say how long; clock times are written only in the app
(`client/clock.ts`).

**Test:**

- the lint rule `invariant/c9-clock-time` ([lint-rules/c9-clock-time.mjs](../../lint-rules/c9-clock-time.mjs)), run by
  `npm run lint`: server/ and shared/ never format a clock time
- "C9: no clock time is written on the daemon: usage cards and notifications say how long, the app says when"

### C10

Every unified window of a check's answer is read with whether it refused; a further window that is full without refusing
limits nothing.
An account refused for one model counts as full for that model only; accounts are checked with an agent's model (a
Claude model id from Paseo's view of the agent, its bracket suffix such as `[1m]` dropped at a cost linear in the name
and a name over `MODEL_TEXT_MAX` (128) none, never the general check's own) only for models agents use now (open and
waiting agents', and those of moves that hold, also after a restart); every judgment reads an agent's model from one
place (`modelFor` in `server/claude-accounts.ts`), and lint rules keep any other code from reading `agentModels`;
for a model, an account has room only when the general check finds room and the newest check with that model that told
its limit (numbers or a refusal; a failed check tells nothing) found room, or none did; a limit found with a model holds
until its reset, as a general one does, also while the general check is stale or failed; at both a general limit and the
model's own, the one that ends later counts; a card or a row says that agents with other models still have room only
while the general check finds room; opening, moving and resuming an agent only pick accounts with room for its model, and before
moving an agent after a failed turn the accounts it may move to are checked with its model, as at an open.

**Test:**

- "C10: every unified window of an answer is read, with whether it refused; only windows have numbers"
- "C10: an account full for one model is full for that model only"
- "C10: the model an agent is checked with: its model as Paseo reports it, only a Claude model id"
- "C10: an agent opens on an account with room for its model, though the general check finds room on its own"
- "C10: a turn that fails at a model's own limit moves the agent, though the general check finds room"
- "C10: checks with a model only for models agents use now; the general check stays the small one"
- "C10: the usage card shows further windows, and a model at its own limit"
- "C10: further windows show as meters, and a model at its own limit as a line of its own"
- "C10: a Paseo that cannot say an agent's model still gives the agent its account"
- "C10: a check with an agent's model that failed tells nothing of its limit: a refusal before it still holds for that
  model"
- "C10: for an agent's model, an account has room only when the newest check with that model that answered found room
  (or none did), whatever failed after it" (generated check sequences)
- the lint rules `invariant/c10-model-for` ([lint-rules/c10-model-for.mjs](../../lint-rules/c10-model-for.mjs)) and
  `invariant/c10-agent-models` ([lint-rules/c10-agent-models.mjs](../../lint-rules/c10-agent-models.mjs)): no code
  but `modelFor` in `server/claude-accounts.ts` reads `agentModels`
- "C10: a turn that fails at a model's own limit, the model known only then, has the other accounts checked with it
  before a move"
- "C10: a limit found with an agent's model holds until its reset, also while the general check is stale or failed"
- "C10: an account at both a general limit and its model's own is free for that model at the later of the two"
- "C10: for an agent's model, an account at a general limit and the model's own counts as full until the
  later one, when moving and waiting, and only the agent moves while the account serves other models" (generated readings)
- "C10: a model at its own limit says other models have room only while the general check finds room"
- "C10: a model name from Paseo is read at a cost linear in it: up to 1e6 brackets, or one bracket and 1e6 characters"

### C11

At an account's limit the whole project moves (`Place` in `shared/claude-model.ts`, kept in `claude-places.json`): each of
its agents gets the new account from the next start of its process on, also after a restart and also once the account left has room
again. The project moves on only when the new account is at its limit too. Agents without a project share one place.
Agents of a project that stop at once move it once: the later ones go to the account the first one moved it to.
A move ends when the first account or the project's own order is changed, when its account is no longer in the order that
holds, off the list or no longer one that may be chosen by itself, as the project goes back to the account for all, and by the button that sends the project back
(`stands`); a change taken back later brings no move back, neither a project's nor an agent's own. An account
only taken off the list ends no other move, also where no order is set and it was the project's own, so that its project
follows the account for all from then on, or the active one, so that none is active: the account the project is on still
works, and taking away one it no longer uses is no choice of another (so it is with an order too). The next account made
active ends the move. At each change a move that stands is kept as made under the order that holds then (`carriedOver`).
What Remove asks says that such a project stays (`removeAccountDialog`). A project sent back takes along its agents that
were moved alone, and one that waits goes on at once when its account has room.
When only the agent's model is at its limit there, the agent alone moves (`Override`), so two agents with different
models never push their project back and forth; that move ends as a project's does, and with the agent's close or archive,
also one that comes after a restart before the plugin has read its files (the move is taken off once that read is over,
which would otherwise put it back).
A move from before there were orders (one without `order`) runs out by the rule it was made under: once a check finds
room on the account left (for the model of the move, when its own limit ends last), at the latest at the reset it named
(at both a general limit and the model's own, the later one).
Every round checks every account, also one at its limit, and with the model of each move that holds, also after a restart.
With switching off the notification at the limit names a way that reaches the agent: choosing the account, sending the
project back to its first one, or, where the agent's next open gives it another account with room, closing it and opening
it again. An open that moves the agent on
names the account it leaves, not the project's.

**Test:**

- "a moved agent at the limit with switching off is told a way that reaches it: another account chosen under Settings ends
  the move of its project"
- "a moved project's hint is its own: it is told to go back to its first account, and another project's agents to choose
  it"
- "an agent moved alone is told to close and open again, with switching off, once its project's account has room for it"
- "a moved agent that opens while its new account is full: the notification, the list and the log name the account it
  leaves"
- "C11: a full account is checked in every round, and its project stays on the account it was moved to when the one left
  has room again, also after a restart"
- "C11: two agents of a project that stop at once move it once, and the next open of each gets the same account"
- "C11: after a restart, a move made at a model's own limit stays when a round's check with that model finds room on the
  account left, for its agent alone, until that closes"
- "C11: a move from before there were orders ends once the account it left has room again by a check, not only at the
  reset it named"
- "C11: after the update, a move from before there were orders ends once a round's check with that model finds room on the
  account left"
- "C11: a move off an account at its 5-hour limit and its model's own holds until the model's reset, not the 5-hour one;
  the agent is not moved again"
- "C11: after a restart, a close that comes while the plugin still reads its files ends the move the files hold"
- "C11: a project's move outlives an account taken off the list, also the first one, and ends as the project goes back to
  the account for all", "C11: with no order set, a project's move outlives its own account taken off the list, and ends
  with a choice made since", "C11: with no order set, a project's move outlives the account for all taken off the list,
  until another is chosen, as with an order" (`test/claude-order.test.ts`), "Remove says that a project moved at a limit
  stays on its account, and counts it among those that lose theirs no more" (`test/claude.view.test.ts`)
- "C11: an agent's own move that a change of the settings ended does not come back with that change taken back", "C11: a
  project sent back takes along an agent that was moved alone before, also after a restart"
- "with switching off, an agent still on the account its project left is told to open again, not to choose an account"
- "a project moved at a limit has a row of its own with the way back, as long as the move stands"
  (`test/claude-order.view.test.ts`)

### C12

A decision about an agent (moving it after a failed turn, leaving it waiting, letting a waiting one go on, the account
and move at its open) is made by `decidedNow` in `server/claude-accounts.ts` after the last await before it (a
`Decided`: a class of that file, not exported, with a private field, so an object literal or a copy spread from an older
decision is a type error, the lint rule `invariant/c12-decision` keeps `new Decided` in `decidedNow` and any assertion
to `Decided` out, and
`staleBecause` refuses any other copy, by `Object.assign` or `structuredClone`, at run time, as it lacks the field), on
one read of the settings: it records the settings object it read (a change replaces it, never changes it), what happened
to the agent from outside (`AgentChanges`: a message, a close and an archive each count one on; nothing resets or
deletes a count while the plugin runs, so a close or an archive followed by an opening and a new turn still shows, as
Paseo 0.21.6 sends an archive of an open agent as agent.archive.after and then agent.close.after (premise
`archive-then-close`); the agent's own turn that `goOn`'s `Continue.` starts counts nothing, as Paseo 0.21.6 runs
agent.turn.before for the turn `send` starts before `send` answers (premise `turn-before-send-answers`); a close Paseo
sends while `goOn` has the chat reloaded (C18) is held apart until Paseo answers, and counts unless Paseo refused the opening,
as Paseo 0.21.6 sends a close of its own only for an opening that fails, so a close during one that succeeds is
someone's (premise `close-only-on-failed-open`); one that does not answer in time holds nothing back after `goOn` gave
up on it) and the agent's wait, the record itself.
What acts on it (`move` records a move, `wait` a wait, `goOn` has the agent start anew and tells it to go on) takes it and
does nothing once the settings changed, someone wrote to the agent, closed or archived it, or its wait is no longer that
record (the log names which); `goOn` checks right before its process is ended or its chat reloaded, and right before telling it, then also
whether the stop has begun (before the reopening, the stop's refusal of the reload, P1, is the call's error).
The waiting record is written only by compare and set (`ClaudeStore.replaceWaiting`, the store's one writer of it): it
replaces an agent's wait only while the record there is the one expected, and does nothing when another is there.
`wait` and `leave` hand it the wait their decision saw, so a wait written since stays; only a message
(`agent.turn.before`) and an archive (`forget`) end whatever wait there is (`endWait`); a source check holds who writes
and with what.
A move whose reopening such a check stops is recorded as not gone on, and no notification says it goes on; one whose
reopening or message failed is told as failed, never as going on, also where a waiting agent moved.
A wait whose decision no longer holds once it is recorded gets no notification either.
A waiting agent stays on the list unless it was told, its reopening or message failed while the decision held, or Paseo
says that its wait ended while the plugin was off (C7), and the
log says it keeps waiting only while it does (otherwise that it is not told to go on).
Every move, also one a resume makes, is in the switch log.
Taking a move off needs no decision; taking a wait off needs the record it takes off.
The stop's begin does not undo a record already decided (P2).

**Test:**

- "C12: at every await of a decision about an agent, a settings change, a message to it, its archive, its close and a
  turn after it, or the stop's begin keeps what was decided before from moving it, opening it again, telling it to go on
  or leaving it waiting" (every step of the code: `step`, each one changed after in turn, in flows where the agent has
  had a turn)
- "C12: a moved agent that couldn't be opened again, or told to go on, is told as such, never as going on"
- "C12: a waiting agent whose message to go on fails after the settings changed stays on the list, and the log says so"
- "C12: a waiting agent written to while it is opened again is not told to go on, and the log says it no longer waits"
- "C12: a waiting agent archived while it is opened again is not told to go on, and the log says it was archived"
- "C12: a waiting agent closed while it is told to go on, whose message then fails, keeps waiting, and the log says it
  was closed"
- "C12: a reopening that fails once Paseo closed the agent is the resume's own failure, not a change: the wait ends and
  the failure is told"
- "C12: a waiting agent closed while it is opened again, which then succeeds, is not told to go on, and the log says it
  was closed"
- "C12: a waiting agent written to while the move of its stopped try to go on is recorded waits no more, and the log does
  not say it does"
- "C12: a close after a reopening that never answered is a change: the next decision about the agent notices it"
- "C12: the turn a moved agent's message to go on starts is its own, not someone writing to it: a message that then
  fails is told as failed"
- "C12: the store replaces an agent's wait only while the record there is the one expected, and keeps what it wrote"
- the lint rule `invariant/c12-decision` ([lint-rules/c12-decision.mjs](../../lint-rules/c12-decision.mjs)), run by
  `npm run lint`: only decidedNow makes a decision about an agent, only goOn opens it again and tells it to go on, a
  move or a wait is recorded only with a decision that still holds, and every await of a decision goes through step;
  and "C12: a decision about an agent made outside decidedNow, by spreading an older one or as an object literal, is
  no Decided to the typecheck" (`test/claude.model.test.ts`)
- "C12: a decision about an agent copied from one decidedNow made, by Object.assign, is refused at run time: the waiting
  agent is not opened again or told to go on" and "C12: a decision about an agent copied from one decidedNow made, by
  structuredClone, is refused at run time: the waiting agent is not opened again or told to go on"
  (`test/claude.plugin.test.ts`)
- the lint rule `invariant/c12-waiting` ([lint-rules/c12-waiting.mjs](../../lint-rules/c12-waiting.mjs)), run by
  `npm run lint`: the waiting record is written only by compare and set, the store's one writer is `replaceWaiting`,
  and the accounts part hands it the wait its decision saw

### C13

The Claude accounts tab and its overview tiles are linear in the lists they read, of which only the accounts have a cap
(`MAX_ACCOUNTS`): each account's checks, the models it was checked with and their checks, the agents, the switches
and the waiting agents.
An account's row works out its general state once and judges each model it was checked with from it (`modelState`
in `shared/claude-model.ts`, which `stateFor` judges by too), never by working the general state out again per model;
a line of the switch log or of the waiting agents walks only the capped accounts.
A clock time is told without making a format per call (`clock` and `dayClock` in `client/clock.ts`, which say why),
in the reader's zone as it is now, and as the locale's own formatting tells it, also for a time no date holds.

**Test:**

- "C13: the Claude tab's rows, recommendation, account choices and overview tiles at the schema's limits are made in
  linear time: 100, 3000 and 10000 checks, models checked, agents, switches and waiting agents, with the accounts and
  projects at their caps" and "C13: the switch log's and the waiting agents' lines at the schema's limits are made
  in linear time: a line for each of 1000, 3000 and 10000 switches and waiting agents, with the accounts at their
  cap" (`linearOnLongList` in `test/linear-cost.ts`)
- "C13: clock and dayClock, without making a format per call, say what the locale's own formatting of each time says,
  in the reader's zone as it is now, and for a time no date holds" (`test/claude.view.test.ts`)

### C14

The Claude accounts tab says each thing once, where it is done.
An account is one row of the list (L26): who uses it, its limits always under it, and a pill only where there is
something to say (*Active*, *Needs a look*, *At limit*, *Not working*, *Not checked*); the active one says *Active* also
while it is not checked.
A model at its own limit (C10), what went wrong and the agents that keep an account they would no longer get stand under
its row, also while it is closed.
That the usage can't be read is said until it was read again, also after a press on *Check Again* that got no answer.
A text typed into an opened account stays while the row is closed, and goes once it changes nothing any more or its
account is off the list.
The end of an account's token stands in its line only once the shared model warns of it (`tokenExpiry`, from 29 days on).
A recommendation stands above the accounts only while another one is better than the active one, by the judgment of C4;
one with the same numbers is not.
A project is a row of its own only where it has an account or an order of its own or was moved at a limit, which its row
says with the way back; all the others are one row, which opens each. The row on the order stands under *At the limit*
from three accounts on while agents are switched, so with one or two the tab is as without orders; an order that is set
has it from two accounts on and also with switching off, as it can be taken away there.
The gateway stands first while its address is missing or not usable, says there that no account is checked, and stands
last else.
With accounts but none of them active nothing works by itself, so the overview says *Needs a look*,
also while an agent waits; else it takes the active account's word where that one runs low or is at its limit.
Of an agent left waiting the tab and the overview promise only what the daemon does (C7): that it goes on by itself
while switching is on and a usable gateway address is set (C17), else once that is so again.

**Test:**

- In `test/claude.view.test.ts`: "an account's row says who uses it, has a pill only where there is something to say, and
  names its limits short", "C10: an account's row shows further windows by their short names, a model at its own limit
  and what went wrong", "agents that keep an account they would no longer get are said on its row", "a press on Check
  Again that got no answer is said only until the usage was read again", "typed texts of an account go once they change
  nothing: saved, typed back, or their account is gone", "a token's end stands
  in its account's line from 29 days on; at 30 days only the opened row says it", "the recommendation stands there only
  for an account better than the active one, with one click to use it", "with a single account nothing is recommended,
  but that none is active is said", "no account to recommend: which one is free first, and that every one is at its limit
  only where it is", "16 projects, one with an account of its own, are two rows, and opened every one can be set", "the
  gateway stands first while its address is missing or not usable, else last, in one line", "accounts with none active:
  the overview's Claude row asks for a look, never says Working", "F23: the overview's one Claude row: no accounts is
  muted; a problem shows first, then agents that wait", "waiting agents: each one's line, and the overview's Claude row
  says how many wait", "the tab lists the last five switches, the newest first, as the daemon hands them out"

### C15

What a workspace's panel (`client/panel.tsx`) and the badge on its row (`client/badge.tsx`) say is worked out in
`client/claude-view.ts`.
A workspace from a fork's change request that nobody allowed yet says that it gets no session, never until when one is
valid, whatever session its project has.
The panel says *Checking…* only until its status was read or could not be, and then that it can't be read, with why.
It says that the next start fetches a session only where that start can get one: not after one that failed, while
services are in conflict or none is granted, while the connection isn't set up, or while the service list can't be read. The last error stands under the session's row as a whole sentence, and what
the connection lacks is told from the saved settings (L25).
The badge stands only on the row of such a workspace, and only where its project has services it would get, so a badge
always asks for a look; it reads the saved settings and the workspace's own metadata alone, since every row has one.
A workspace without a project has no services to assign, no session and nothing to revoke: the panel says so and offers
nothing, and it never writes an assignment under an empty project ID.

**Test:**

- In `test/panel.test.ts`: "the panel of a blocked workspace says it gets no session, never until when one is valid",
  "the panel's session in one line, with a pill only where it asks for a look", "the panel promises a session only where
  the next start can fetch one: not after a failed one, with services in conflict or none granted, nor while the
  connection isn't set up or Infisical doesn't answer", "what went wrong
  with the panel's session stands under its row in whole sentences: why it can't be read, the last error", "the panel
  says first what has to be done, then the session, then what is wrong with it, one row each", "a workspace's row has a
  badge only where the
  workspace is blocked and its project has services it would get", "the badge reads only the saved settings and the
  workspace's own metadata, since every row of the sidebar has one", "the panel of a workspace without a project says so
  and offers nothing: no services to assign, no session, nothing to revoke, and no key of an empty ID to write", "a press
  in the panel says what became of it under the row it was made in, or under the session's once that row is gone, and
  nothing says it in a toast"

### C16

Claude account settings that cannot be read (a read that fails) are read again as the Agent Vault settings are (S8),
until they can be; an agent's start by itself reads nothing again.
Until then the settings applied last go on; after a daemon start there are none, so new starts get no account.
Of overlapping reads the last saved change's counts: once a change came after another, or after a retry was set, also
while that one reads, the earlier one applies nothing; and a read that fails sets no waiting agent going, as the settings applied last may be the ones just changed.
The checks that follow a start (after a reset still to come, and the first round) begin with the first settings applied.
*Rest window:* as S8's.

**Test:**

- In `test/settings-retry.test.ts`: "C16: after a start whose settings read failed, new starts get their Claude account
  again once the settings can be read", "C16: another active account chosen while the settings could not be read counts
  once they can", "C16: a retry whose read still answers from before a change does not undo that change", "C16: of two
  changes the one saved last counts, also when the read of the earlier one answers after its own", "C16: a change saved
  while the plugin's start still reads the settings leaves no agent's start without an account", "S8, C16:
  while the settings reads go on failing, each document says it once in the log, and the stop ends the retries"
- In `test/claude.plugin.test.ts`: "C16: automatic switching turned off by a change whose settings read fails sets no
  waiting agent going", "C16: after a restart whose first settings read fails, a waiting agent goes on at its account's
  reset all the same"

### C17

Whether an account has room for a chat that is to start (`roomForStart`) is asked of the account its open would give it
now, by the same function as the open (`openingOf`, `accountAtOpen`): a moved project's, a chat's own after a move, or, with
automatic switching on and that one at its limit, the one it goes on with.
Paseo knows a new chat only once its first open is through, so the queue names the chat's model before it asks for the chat
(`chatToCome`), and that open goes by the same model as the question.
Room on any other account doesn't count.
It has room by `hasRoom`, and only on fresh checks, the general one and the one with the chat's model: a check is made
first when there is none from the last round, and one that failed, is missing or late, or was answered without the numbers
of both limits, makes the answer unknown.
So does a model no check can be made with (`modelIdOf`: an alias such as `opus`), though an open gives such a chat an
account by the general check alone.
At its limit the answer says when the first account the chat may get is free.
Asking moves nothing, notes no agent, logs no switch and tells nobody, and ends within `OPEN_ACCOUNT_MS`.
A check it makes is one like any other: it is kept, and an agent that waited for that account goes on by it.
Which agents this part sees to after a failed turn (`seesTo`) is told from the moment Paseo tells the plugin of the turn's
end until the agent is moved on or left alone.
One that waits for an account is seen to only while something would have it go on: automatic switching is on, the
gateway's address is one accounts can be checked at (`gatewaySet`), and there is an account it would get as it opens
(`expectedFor`), so not once every account is off the list. Once all of that is so again, it is seen to again.
While the settings were not read none of that is known, and it counts as seen to.
Who looks at the chat before that moment finds a failed turn that nobody sees to, and only his next look says better.

**Test:**

- In `test/claude-room.test.ts`: "C17: an account below 70 % of both limits has room, one above has none, and one at its
  limit says when it is free", "C17: an account whose window runs out before its reset has no room, though little of it is
  used", "C17: room on another account doesn't count before the chat's own is at its limit; then the one it would open
  with does", "C17: a check that failed, never answers or is missing is unknown, never room, and never keeps the answer
  waiting", "C17: an answer without the numbers of both limits is unknown, never room", "C17: a model no check can be
  made with is unknown, never room; the general check's own needs no second one", "C17: without the settings, an account
  or a gateway address it is unknown, and says which", "C17: a check younger than a round's counts, so asking every
  minute asks the gateway only once in a round", "C17: asked is the account the open right after gets, and asking leaves
  nothing behind, over random settings, limits and moves", "C17: an agent whose turn failed is seen to while its account is
  checked and while it waits for one, and no longer once it is left alone", "C17: an agent that waits is seen to no longer
  once the gateway's address or every account it could get is gone, and again once they are back", "C17: while the
  settings were not read an agent that waited before the start is seen to, whatever is set", "C17: whether a gateway is
  set is not known before the settings were read, and no address is none"
- "C17: a chat of the queue opens with the account that was found to have room for it" in `test/queue.plugin.test.ts`

### C18

An agent changes its Claude account with a new process, not with a reload of its chat.
Each start of its process asks which account the agent would get now (`accountForOpen`, as an open does), but the one
Paseo makes with the open goes with the open's, and so does what a provider starts beside the main process.
While the settings can't be read, the account it had last stays. While Paseo doesn't say where the chat works, the project
its last start was told decides, never that account alone, as the chat may just have been moved off it.
`AgentReopener.changeAccount` is the one way there, for a move, a wait that ends and *Reopen Now*: it ends the process and
waits until Paseo has seen that (`SEEN_MS`), as a message before that goes to the process that is gone.
Paseo reloads the chat instead
- where a process may run that never asks, as none has since the chat's last open (the plugin was loaded again, or the
  first one is still to come): it would go on with its account, and at the limit be told to go on again and again;
- where Paseo names something in the agent's background, or can't say: there the end would be a failure in the chat;
- where later starts can't ask, and for other providers, also with no process there: they never start one again.

Right before either it looks once more whether the decision holds, so a message that came meanwhile keeps its turn.
Paseo doesn't name a subagent that runs on: it ends with the process, and the chat shows that.
Once the plugin was loaded again, Paseo opens a chat with an account anew before its next message, as one of the
variables differs at each load (`AGENTBOX_LOADED`, for Paseo alone): its process may have another account than its open got.
Which account an agent has is noted only from what a start was given. From the end of its process to the next start it has
none (`AgentRecord.ended`): the tab then counts it with what it would get, and a turn that fails is the plugin's doing.
The usage card shows that account, not the one in the variables of the open.
*Reopen Now* opens again the agents the account's row counts, those that would get another account (`getsAnother` in
`shared/claude-model.ts`, for both). One that would get none keeps its own.
The way to the gateway goes with a cache of an hour for the chat, not for its subagents.

**Test:**

- "C18: Reopen Now leaves an agent that would get no account now with the one it has, as its account's row doesn't count
  it" (`test/claude.plugin.test.ts`)
- In `test/agent-starts.test.ts`, with Paseo's own Claude provider:
  "C18: a chat that stops at the limit goes on with the next account in a new process, with no reload and no failure
  of its own", "C18: a chat whose limit was reached with work still in its background is reloaded by Paseo, as its
  process's end would be a failure there", "C18: Reopen Now and a later start give a chat the account it would get
  then, with no reload; its usage card shows that one", "C18: a chat behind the gateway asks for a cache of an hour,
  unless its request says otherwise", "C18: the process Paseo makes with the open goes with the open's account, and a
  later one with today's, also while Paseo doesn't say where the chat works", "C18: a chat moved at the limit starts
  with the new account also while Paseo doesn't say where it works, so it is told to go on once", "C18: once the
  plugin was loaded again Paseo opens a chat with an account anew, as its process may have another than its open got",
  "C18: Reopen Now has Paseo reload an agent of another provider, also one whose process is gone", "C18: a process
  from before the plugin was loaded again never asks, so Paseo reloads the chat: at the limit once, and with Reopen
  Now", "C18: Reopen Now before the chat's first process has Paseo reload it, as that one would go with the open's
  account", "C18: a turn that fails as the plugin ends the process is no failure of the agent: it is told to go on
  once at the limit, and never after Reopen Now", "C18: a message that comes while Paseo is asked for the agent's
  background keeps its process and its turn", "C18: where Paseo doesn't say what runs in the agent's background it
  reloads the chat"
