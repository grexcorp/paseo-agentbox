# State read at one point of an async flow and used at a later one

Switchboard's *Stale decision*: a write acting on reads from before another call, the clock one of them

**How it is handled:**

One immutable connection object (settings, client, catalog; `server/connection.ts`), replaced, never changed.
A host lock (`server/host-lock.ts`): launches hold it shared; connection and credential changes and stop hold it
exclusively, so they wait for launches under way and never interleave with them or each other.
Per project, decisions and fetches run one at a time and read the connection when their turn comes; a panel revoke,
assignment changes and catalog reads revoke in that same turn, so a panel revoke waits only for its own project.
A launch uses the one connection its session came with.
A renewal in the background looks in its turn whether the session it was to replace is still there (`renew` in
`server/sessions.ts`, S11): queued behind a *Revoke*, it once fetched one nobody needed.
Shared reads (catalog, proxy CA) never report a read that began before they were asked for (`server/shared-read.ts`).
A login reads the client ID and secret as one pair (`readCredentials` in `server/infisical.ts`), so a credential save
that lands meanwhile gives it the old pair, the new one or a refusal, never one of each.
On the settings screen, the fields are locked while a save runs, also on the page opened again meanwhile, so the draft
a save started from is the draft it ends with (`client/draft.ts`); only the latest catalog refresh shows its result.
What a press has the plugin read anew (the service list, the accounts' checks, the proxy's CA) takes the place of what
the tab reads by itself in one place (`showAnew` in `client/read-again.ts`): a read of the tab's own that began before
is ended, and with one that began meanwhile nobody can tell which answer is newer, so the plugin is asked once more.
In the Switchboard part, the last read before a write decides, and no fresh read is filtered by an earlier decision
(SR10): each write decides on a read made right before it (`server/switchboard/writes.ts`, SX1), and a source check
refuses any other await between a decision and its write there; stage 1's decision reads the run and the settings
after every slow read it makes (the timeline, Paseo's schedule list) and decides on those, and for the workspace's
archive reads the open agents last, after them (`decideRun` in `server/switchboard/run-decision.ts`, SR3, which names
the rest window after the last read); the workspace check counts the run itself, and a run opened again after its
archive keeps its workspace; the owner's push about a new agent schedule too, read again after the create
(`decidePush` in `server/switchboard/request-decision.ts`).
An answer that gives out Paseo's data is decided as a write is: `GET /schedules` answers from `decideList`, which
reads the sender and the settings again after Paseo's list; the routes in `server/switchboard/requests.ts` hold no read
of Paseo (their context and deps give them none: a request's reads open only in `request-decision.ts`, SR10), and a
source check keeps every such answer there, right after its decision, however the answers are imported (SS9).
A request's token and badge are decided again with every decision, from memory right after its last settings read
(`settingsRead`, the one way besides the owner's push to the settings), so a token set while the request waited
refuses it (SL4).
The wait in a shared queue is an await like any other: a change of the keys carries its decision (`KeyCheck`) and runs
it when its turn in the keys' queue comes, right before its files, so `token.set`
(SL5) decides there; `keys.ts` writes the keys only through `KeyFolder.write`, which awaits the check it is handed
right before the files (SK7 says what the type holds, what the tests hold and the gap left); an
agent's start gets its badge on the settings applied once the instructions' reads are over, not before them
(`openBefore` in `server/switchboard/stage2.ts`, SL1).
In the Claude accounts part, a decision about an agent (a move, a wait, a waiting agent going on, the account at an
open) is a `Decided` value that only `decidedNow` makes (a class with a private field, so an object literal or a copy
spread from an older decision is a type error, and `staleBecause` refuses any other copy at run time, C12), after the
last await before it and on one read of the settings (the settings object, which a change replaces, what happened to
the agent from outside, `AgentChanges`, whose counts of messages, closes and archives nothing resets or deletes while
the plugin runs, and its wait, the record itself); `move`, `wait` and `goOn` in `server/claude-accounts.ts` take it
and do nothing once the settings changed, someone wrote to, closed or archived the agent, or its wait is another
record, and `goOn` checks right before opening the agent again and right before telling it to go on, then also the
stop's begin; the lint rule `invariant/c12-decision`
([lint-rules/c12-decision.mjs](../../lint-rules/c12-decision.mjs)) holds the rule, and every await of these decisions
goes through one seam (`step`), so a test changes things after each of them (C12).
The waiting record is written only by compare and set, `ClaudeStore.replaceWaiting`: a wait is replaced or taken off
only while the record there is the one the writer's decision saw (`wait`, `leave`), or, for a message or an archive,
the one there now (`endWait`, which waits for the store's first read of its file, as a close's or an archive's taking
off of a move does); the lint rule `invariant/c12-waiting`
([lint-rules/c12-waiting.mjs](../../lint-rules/c12-waiting.mjs)) keeps every other write of it out (C12), and a
waiting agent leaves the list only once it was told, or its going on failed while the decision held (C7, P2).
Every rule about time in stages 2 and 3 is decided on the decision's own time, one read of the part's clock right
after its last read (`clock` in `server/switchboard/request-decision.ts`), which the decision hands to its write.
The queue of tasks is changed and started only in its store's own turns (`server/queue/store.ts`): a change names the
revision it was decided on and is refused on another one (Q2), and a start is looked at once more after its
reservation was written, in the same run of code that hands it out (Q3).

**Covered by:**

- S1, S1-known, S1-strict, S1-handout, S1-over, S2, S2-latest, S3, S3-asked (session model,
  `test/session.model.test.ts`)
- A session fetched before agents are opened again, for a service assigned meanwhile: "S1-over: no agent is reopened
  while Infisical gives no session with a service assigned meanwhile" (`test/plugin.test.ts`), "S11: an agent whose
  session still works keeps it while Infisical gives none with a service assigned meanwhile"
  (`test/rejected-sessions.test.ts`)
- H1-H4 (`test/host-lock.test.ts`)
- D1-D3 (`test/draft.test.ts`)
- "a login never sends a client ID and secret that were not stored together, wherever a save lands" in
  `test/credentials.test.ts`
- SX1 (the request model, `test/sb-decided-before-write.test.ts`, "turned off while paseo schedule create runs: the
  schedule stays, the owner's push is not sent" in `test/sb-fresh-decision.test.ts`), SL1 ("turned off while the
  instructions are read: the agent's start is left as it is, without a badge" in `test/sb-instructions.test.ts`)
- C12 (`test/claude.plugin.test.ts`; the store's compare in `test/claude.model.test.ts`, the lint rules
  `invariant/c12-decision` and `invariant/c12-waiting`),
  with C7 and C10 for automatic switching turned off during a resume's check and for the account a resumed agent opens
  on, C7 and P2 (`test/stop.test.ts`) for a wait written while the agent is told to go on and for a message that fails
  or answers after the stop is over
- SR3 (`test/sb-stage1-last-check.test.ts`) and SR10 (a change after every call of stage 1's turn handler,
  `test/sb-stage1-interleave.test.ts`; the decision check in `test/sb-rules.test.ts`)
- SX1, SL4, SS9, SK7 and SL5 (every change of one list after every call of each route of the listener and
  `token.set`, the wait in each queue included as the release or write of what is held ahead,
  `test/sb-wait-interleave.test.ts`; the answer check in `test/sb-rules.test.ts`; types for the rest: a request's reads
  open only in `request-decision.ts`, the keys written in `keys.ts` only through `KeyFolder.write` (SK7);
  the settings read in `test/sb-fresh-decision.test.ts`; the waits in a queue in
  `test/sb-identity.test.ts`, `test/sb-list-delete.test.ts` and
  `test/sb-job.test.ts`, the order of a change's check in `test/sb-keys.test.ts`)
- The latest refresh of the service list: "only the latest read of the service list is shown: one asked for before and
  answered after it is dropped, with its error", "a tab's own read of the service list that began before Check Again does
  not take the place of what that read anew", "a Check Again whose answer comes late takes no place of a list the tab
  read meanwhile, whether that one is there already or still on its way", "the list the plugin still had takes no place
  of what Check Again read, also when the tab asked for it meanwhile", "Check Again in a tab that has no list yet: an
  answer of its own read that is still on its way does not take the place of what the plugin says then"
  (`test/read-again.test.ts`), "the answer of a press takes the place of a tab's read in one place only, which looks
  whether another read began meanwhile" (`test/client.tree.test.ts`)
- The Claude accounts settings and checks: "C16: of two changes the one saved last counts, also when the read of the
  earlier one answers after its own" (`test/settings-retry.test.ts`), "C1: a check counts only for the gateway address it
  ran for: with another one set meanwhile, that one is checked and the old answer is dropped", "C1: a dropped
  answer has the other address checked only when nobody did meanwhile", "C1: a gateway address set while the other
  accounts are checked with the agent's model, also one put back meanwhile, does not leave the agent at its limit without
  a word", "C1: once the gateway address changes no check of
  the one before counts, general or with a model, also after a restart; the new one is asked at once while the timed
  checks are on" (`test/claude.plugin.test.ts`)
- The field lock on the settings screen has no automated test
- The decision time: "the thread record's created is the decision time of the record write: the clock moved on during
  the agent create counts" (`test/sb-message.test.ts`), "the first run and the mark's expiry are decided on the same
  decision time as the minimum interval's window" (`test/sb-schedules.test.ts`), "a thread that turns 7 days old while
  its reply is counted gets 404 (thread-expired): the send decides the age at its own decision time"
  (`test/sb-reply.test.ts`), "the cap counts a create with an unclear outcome at the decision time: one whose two CLI
  time limits end during the cap's ls no longer counts" (`test/sb-stage3-marks.test.ts`)
- Q2 and Q3 (`test/queue-store.test.ts`, `test/queue-store.properties.test.ts`)
