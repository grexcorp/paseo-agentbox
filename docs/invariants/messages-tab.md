# The Messages tab

Code: `client/sb-messages-view.ts`, `client/sb-messages-edits.ts`, `client/sb-messages-screen.tsx`, `client/sb-messages-reads.ts`, `client/sb-route-reads.ts`, `client/sb-routes.ts`, `shared/switchboard/settings.ts`

Switchboard's messages checklist, its overview tiles and its typed listener fields (its `client/draft.ts`), ported with
their tests in `test/sb-messages-view.test.ts`, with the card of where the job is, in the plugin's look (L1 to L10; the
tab takes the strong card line, the Overview's tiles the line of a tab beside Paseo's cards, L7). Its writes are functions applied to the messages
document as saved by then (`switchTo`, `turnOff`, `setMessagesOn`, `setPushLanguage`, `setMessagesService`,
`saveDraft`), written one at a time through `updateChanged` inside the tab's one runner (Advanced's Save too); the token
goes only through `setTokenRpc` in `useDialogWrite`. What every surface shows and allows in each phase of the job is one
table in `client/sb-phase.ts`, read through `phaseView`.

### MT1

The card of where the job is (`jobCardView`) takes the job's place and its buttons from the status RPC and the document
alone: Turn On where the job is turned off (`fresh`); Turn Off while the part starts (the listen port not free yet, with
a spinner) or its keys are refused (the card says that a restart does not help until the keys are made anew); no button
while the status is read or can't be read, with one sentence. Once the job is done its pill and its sentence are the
verdict on messages (below), and Turn Off stands under More.
Whether messages work has one verdict (`messagesVerdict` in `client/sb-messages-view.ts`), which the card and the
Overview's tile both word: off; set up but not received; steps of the checklist left, as many as say To do; still
checked; not to be checked; routes that do not work; and Working only once every item of the checklist is done, so the
card never says Working above a step to do.
While messages are not received no route can work, so then the routes' item waits for the listener's instead of saying To
do as well.
The status's own `unread` (the server's boundary, TK5) counts as can't be read: `phaseOf` maps it to `failed`, the
status is read again every 2 s then (the server logs each thing it could not read once while it lasts), and nothing
claims where the job is; a document that does not turn the job off still takes its writes then (MT6).
Nothing speaks of Switchboard: no sentence of the table, of Connections (its list, map, pills and sheet), of the card
or of a refused write names it, in any phase, nor while the status is read or can't be read.
The part's texts guess no cause either: the listener's line names no next step (the phase says it), and a refusal of
`token.set` or of an agent schedule's delete says only that Agent Vault does not do the job now, whether it is turned
off, the port is not free yet or the keys are refused.
What every surface shows and allows comes from one table keyed by the phase (`fresh`, `starting`, `keys-refused`,
`done`) plus `reading` and `failed` (`phaseView` in `client/sb-phase.ts`): other tabs' one sentence and its jump, the
Overview tiles' line and pill, the sentence above locked controls, the token form's lock and whether the document's
controls can be used.
No client file but `client/sb-phase.ts` reads the status's `state` or the document's `activeIn`, but `jobKnown` in
`client/sb-job-reads.ts`, which turns the part's answer into a `Known` (the raw fields of the import allowlist, L12);
the client's own write guard (`notHereRefusal`) and the checklist while the status is unread go by `client/sb-phase.ts`;
in `client/sb-phase.ts` only `phaseOf` and `jobHere` read `activeIn` (`phaseView` goes by `jobHere`,
which the module does not export), and the Connections tab, which reads no field of the status, goes by `phaseView`
alone, as does the listener's query key (N13).
The table also holds Connections' pieces (`routes`: every route's pill; `connections`: the one sentence above its list
and map), and its sheet's notice and every refused write of the messages document take the sentence above locked
controls (`lockedText`; a write refuses with the code `NOT_HERE`, which `phaseWorded` words).
A text names Switchboard only in the part's texts for agents (its instructions, the framing of messages and replies,
the schedules line and the fallback project name), which speak to agents under Switchboard's name as the original did;
a parsed source check over `client/`, `shared/switchboard/` and `server/switchboard/texts.ts` fails on a literal,
template or JSX text that names it anywhere else.
Other tabs offer Open in Messages wherever the job is not done (turned off, starting, refused keys, and while the
status is read or can't be read), and none once done.
The token form can be used only once done, where the server takes a token (`doesTheJob`); elsewhere it is locked with
the phase's one sentence.
While the status is read or can't be read nothing claims where the job is: other tabs and the tiles say only that, and
the tiles' pill is Checking or Unknown, never a plugin's name.

**Test:**

- "the buttons of the card of where the job is follow the status RPC: a table over every state and where the job is set,
  each of them not read"
- "the job card while the status is read or can't be read: no button, one sentence"
- "the card's words in each phase: Title Case buttons and the starting spinner"
- "while messages are off, the job pill is the muted Off; while on and nothing is left to do, Working"
- "MS1: the job card says Working only once the checklist under it is done: for everything that can lack, its pill is the
  Overview's, and a step left is counted"
- "the phase note in other tabs: Open in Messages wherever the job is not done"
- "nothing speaks of Switchboard: the start while the port is not free, refused keys, the phase note, the checklist and
  the locked sentence"
- "the phases are those of a plugin on its own: the document as Paseo creates it with status active is done with Turn
  Off under More, `not-here` is fresh with Turn On, a port not ours is starting, and no phase, card, tile, route pill or
  note names Switchboard"
- "MT1: one table says per phase what every surface shows and allows: no Switchboard, Open in Messages where the
  Messages tab is the way on, the token writable only once done, no plugin's pill while unread"
- "the token form is writable only where the server takes the token, once Agentbox does the job; elsewhere locked
  with the phase's one sentence"
- In `test/import-allowlist.test.ts`: "L12: the raw status of a route, a Claude account, a box and its image, the
  Agent Vault connection's last test, the setup lines and the Messages switch is read only in the thing's state
  module", "L12: a home of a raw field that is one function lets that function read it and refuses every
  other in its file"
- "C-4: a status that says the part could not read the document is failed, not off: nothing offered on the card, and it
  is read again"
- "MT1: no surface speaks of Switchboard: Connections (list, map, pills, sheet), the job card, the listener's line
  and every refused write, in every phase"
- "refused keys: the card says a restart does not help and the keys must be made anew, naming no Switchboard
  (docs/reference.md)"
- "MT1: a text names Switchboard only in the listed tables of the app, the shared messages code and the part's texts; a
  server refusal or a Connections file never does"
- "the check of texts that name Switchboard finds one planted anywhere else, in a literal, a template or JSX text, and
  no comment" (`test/sb-messages-view.test.ts`)
- "MT1, A-N4: with keys this start refused, neither the listener's line nor the token's refusal names Switchboard"
  (`test/sb-job.test.ts`)
- "MT1, A-N1: a delete refused while another program holds the listen port names no
  Switchboard, and deletes nothing" (`test/sb-list-delete.test.ts`)

### MT2

The checklist (switched on, receives messages, an address for agents, the service token, every route, the messages
service) says what to do in plain words, never an address or the token; what needs messages on waits while they are off,
what needs the job here waits while the job is turned off, and what is still read or can't be read never counts as done;
while where the job is is still read or can't be read and the document does not give it here, the listener and routes
items say Checking or Unknown, never a way on.
A route works only with messages on, the job here, its one rule, the listener listening on the saved address and port,
no note (the server's notes on pair rules: a sending or receiving project Paseo no longer lists, a receiving project a
message does not reach by the request path's own rule, `messageTargets` (SN1): its name listed for another project too,
or no root path; a provider or model not offered) and, with a messages service chosen, both its projects having it by
the Agent Vault document (still read or not readable: Checking or Unknown, in both tabs).
Both tabs count the same routes (`routeRules` in `client/sb-routes.ts`): a route per pair of projects, by its first
rule, so two rules for one pair are one route, and a rule without a project at one end is none.
A route Checking or Unknown names the read it waits for or lacks (`unread`: the listener, the notes or the Agent Vault
document, in that order), and both tabs go by one answer to which read keeps the routes from being checked
(`uncheckedBy` in `client/sb-routes.ts`): the checklist's routes item names that read, and when it is the Agent Vault
document it leads to Agent Vault, while Connections says it by that document's own notice, never by a second one that
leads to the Messages tab.
A checklist item's jump goes to the tab the item names (`CHECK_JUMPS`).
Each pill's word says its state, the colour only repeats it, in one slot as wide as the widest.
The listener counts as receiving only when it listens on the listen address and port the saved document names: one
comparison, `listenerFit` in `client/sb-routes.ts`, which the checklist, the routes of both tabs and the reading again
go by.
An answer that is not yet what the document asks for (not known yet, `pending`; listening on another address or port, or
though the document asks for no listener; off or not here though it asks for one; missing an address and port it has) is
from before the part applied the saved change: the listener item and the routes say Checking, and the state is read
again every 2 s.
A failed bind the part tries again by itself (the port in use or a failure without a code, `bindRetried` in
`shared/switchboard/rpc.ts`, the one rule of the part's retry too) is read again as well.
A lasting difference (a bind that failed with another code, such as EADDRNOTAVAIL or EACCES, a refused address or port,
keys or a store the part cannot use) and a listener not listening as the document asks end the reading again once a
second answer for the same settings says so (counted for the settings as now read: the listener's query keeps no answers
once nothing reads them), so an answer from before a change does not end it; the reading again takes where the job is
from the one table (`settingsWritable`), as the query key does, so on a new host whose document leaves it to the part
(MT6) it ends like anywhere else; the item says what to do, and Advanced shows the answer's line with its reason and
code.
Everything is read again on Check Again (`MESSAGES_KEYS` in `client/sb-messages-reads.ts`): every query the tab and its
tile read, the catalog of the messages service too, and those of the read hooks it calls from their one home
(`usePairNotes` and `useListenerStatus` in `client/sb-route-reads.ts`, shared with the Connections tab), which the check
follows through the import.
Check Again says what it does, here and on the Overview (`useReadAgain` in `client/read-again.ts`): *Checking…*, and it
cannot be pressed, until every answer is there, also one that failed; beside it stands when the oldest answer shown was
read, the service list by when Infisical gave it, and that not everything could be read while the last read of something
shown failed, since what was read before stays shown. The service list is read anew from Infisical then, not answered
from the daemon's copy of the last minute, and only the latest such read is shown.

**Test:**

- "the route module gives every route of the document once, keyed FROM>TO by its first rule, a rule without a project
  none" (`test/route-module.test.ts`)
- "the route module decides a route from the document: messages on, its one complete rule, messages within a project
  allowed" (`test/route-module.test.ts`)
- "the route module with the job status reading, failed and read: while the document gives the job elsewhere every
  route says the phase's word, while it gives it here the route decides itself" (`test/route-module.test.ts`)
- "the route module with the listener reading, failed and read: Checking, Unknown, and by how its answer fits the
  document" (`test/route-module.test.ts`)
- "the route module with the notes reading, failed and read: Checking, Unknown, the first note of the route's rule"
  (`test/route-module.test.ts`)
- "the route module with the Agent Vault document reading, failed and read: Checking, Unknown, a project without the
  messages service by its name; not needed without a messages service" (`test/route-module.test.ts`)
- "the route module names the first read a route waits for or lacks, in the order listener, notes, Agent Vault
  document" (`test/route-module.test.ts`)
- "the checklist: switched on, receives messages, agents know where to send, the secret, every route, the messages
  service"
- "the checklist names what to do, never an address or the token, and says what it could not read"
- "the checklist's pills: Done in the success colour, To do in the warning colour, Waiting, Checking and Unknown muted;
  one slot as wide as the widest"
- "the listener's state is read again every 2 s while it differs from what the saved document asks for, since the part
  applies it a moment later"
- "MT2: a listener listening on another address or port than the saved document asks for is not done: the checklist and
  the route say Checking, and it is read again"
- "MT2: a lasting difference (a bind that failed for another reason than the port in use, a refused address) ends the
  reading again once a second answer says the same, with the reason Advanced shows"
- "MT2: the checklist, the routes and the reading again judge the listener by one comparison with the saved document"
- "MT2: on a new host, where the document leaves where the job is to the part (MT6), the listener is read again by the
  same comparison: listening as saved ends it"
- "MT2: the listener's answers are counted for the settings as now read, so an answer from before a change back to
  settings read earlier does not end the reading again"
- "MT2: Check Again reads everything again: MESSAGES_KEYS holds the key of every query the Messages tab and its tile
  read, also those of the read hooks it calls in another file"
- In `test/read-again.test.ts`: "Check Again says it reads while it does and cannot be pressed meanwhile; then it says
  how old the oldest answer shown is", "Check Again is done once every answer is there, also one that failed, and the
  time said is the oldest answer's", "Check Again reads the service list anew from Infisical, not the daemon's answer of
  the last minute; when that fails its row says so", "only the latest read of the service list is shown: one asked for
  before and answered after it is dropped, with its error", "the time said follows every answer, also the first one and
  one that brings the same as before", "the service list is as old as Infisical's answer, not as the plugin's, which
  hands out the list it keeps; before the first there is no time, and one not set up was asked just now"
- "MT2, F23: every Check Again says what it does: Overview and Messages take its label, its lock, its press and the time
  from useReadAgain, and no other file writes its words" (`test/honest-actions.tree.test.ts`)
- "one state per route in both tabs: the Messages checklist and tile count a route as working exactly when Connections
  shows it Working, a project without the messages service included"
- "one state per route in both tabs: the checklist and tile count the routes Connections shows, a doubled rule once and
  a rule without a project as none"
- "one state per route on every surface: for any document, job status, listener, notes and Agent Vault document, the
  Messages checklist and tile, the Connections tiles, list, More, map and sheet show each route with the route module's
  word and tone and count the same routes" (`test/route-module.test.ts`)
- "MT2: a checklist item's jump goes where the item says: the button's label and its press name item.jump, and no
  slot keeps room for a jump an item lacks (F11)"
- "L5: while where the job is can't be read or is still read, the checklist claims no way on for the listener and the
  routes"
- "MT2: a to project whose name Paseo lists for another project too gets the shared-name note, since no message can name
  it" (`test/sb-pair-notes.test.ts`)
- "SN1, MT2: a route to a project whose name Paseo lists for another project too is not working on any surface, and its
  sender is told no target"
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches it,
  none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)

### MT3

The Overview shows a Scheduled runs tile and a Messages tile, titled as their tabs, after the plugin's other tiles, each
claiming only what was read (Switchboard's `overviewTiles`; its agent schedules and threads tiles are part of the
Messages tile).

**Test:**

- "the Overview tiles: Scheduled runs and Messages, titled as their tabs, beside the plugin's other tiles"
- "Scheduled runs tile: the schedules tidied up and those that need a look or wait for their first run"
- "Scheduled runs tile: agent schedules count without being picked; a schedule that never ran waits for its first run"
- "Scheduled runs tile: while this plugin does not do the job, the phase's sentence and its pill"
- "Messages tile: off, a phase of the job, steps left, routes that do not work, or working with the open threads"

### MT4

The service token is write-only: the tab shows only Stored or Not stored, the typed token lives in the form alone (a
secure field, given no value), reaches only `setTokenRpc`, never a text the form shows or says, and is cleared only
after the write answered true.
Its state is read again after a token was stored.
The listen address, the port and the token's form stand only behind Advanced.

**Test:**

- "the token form shows only Stored or Not stored, never a token; Store Token or Replace Token"
- the lint rule `invariant/mt4-token-form` ([lint-rules/mt4-token-form.mjs](../../lint-rules/mt4-token-form.mjs)): the
  token form never shows or echoes a token: the field hides it, is given no value, and the typed token reaches only
  setToken

### MT5

A save of the listener's fields writes only the changed, valid fields over the document as saved by then (a value saved
elsewhere meanwhile stays); a refused field keeps its text and its problem, the others stay unsaved until saved or
discarded; Advanced can't be hidden while something is unsaved.
While the job is turned off nothing is written and one sentence says so; the switch, the push language and the
messages service are refused the same way.

**Test:**

- "one typed field counts as changed; typing the saved value back is no change"
- "a save writes only the changed fields over the values saved now; a value saved elsewhere meanwhile stays"
- "an invalid port next to a valid rate: the rate is saved, the port is refused with its problem"
- "the checks: port 1 to 65535 or empty, rate 1 to 1000, the address for agents a plain origin or empty, at most 255
  characters"
- "after a save, the other edits and a refused value stay unsaved; a discard shows the values saved now"
- "an empty address or port saves as not set; the address is trimmed and not checked here"
- "lock: while the job is turned off a save writes nothing and says so in one sentence; Advanced can't be hidden while
  something is unsaved"
- "every save is safe on any document: it reads back as written, changes only the listener's fields, and nothing while
  the job is turned off"
- "the switch, the push language and the messages service: each a change of the document as saved, refused while the job
  is turned off"
- the lint rule `invariant/mt5-one-write` ([lint-rules/mt5-one-write.mjs](../../lint-rules/mt5-one-write.mjs)): every
  write of the document runs inside the tab's one runner, so no control writes beside another

### MT6

Where the job is: the messages document as Paseo creates it does not set it (`activeIn: null`), and the job is this
plugin's then, as after Turn On (`jobAssigned` in `shared/switchboard/settings.ts`: anything but `not-here`); only Turn
Off (`not-here`) gives it up, and nothing else on the host, another program's files included, decides it.
The client follows the document the same way: `phaseView` (`client/sb-phase.ts`, through `jobHere` inside it) lets
every surface (the one table: the other tabs, Connections and its sheet) change the job on a new host, also while the
part's status is read or can't be read, and offers nothing but Turn On where it was turned off.
The writes guard by the same rule (`jobAssigned`: only `not-here` refuses), so a change on a new host is written as
asked and leaves where the job is unset: the job stays here, and only Turn On or Turn Off set it.

**Test:**

- "MT6: the document as Paseo creates it gives the job to this plugin: it does the job and binds the listen target"
- "MT6: with Switchboard's folders on the host, the document as Paseo creates it gives the job to this plugin: it binds
  the listen target and the status is active"
- "MT6: turned off, the part stays off and leaves the listen target alone" (`test/sb-job.test.ts`)
- "MT6: on a new host every surface lets the job be changed, also while the part's status is read or can't be read;
  turned off, nothing but Turn On"
- "MT6: on a new host a change is written as asked and where the job is stays unset, so the job stays here; turned off
  it is refused and nothing is written"
- "the buttons of the card of where the job is follow the status RPC: a table over every state and where the job is set,
  each of them not read" (`test/sb-messages-view.test.ts`)
- "inactive-safe: while the job is not here, the sheet says so in its phase's one sentence and offers no change; while
  messages are off it says that, and changes stay possible" (`test/connections.sheet.test.ts`)

Not covered by a test, seen only in a real Paseo: the part's status is read again every 2 s while the part starts, its
keys are refused or the status can't be read (`useJobStatus`), and the screen draws the view models as described.

### MT7

A route's state finds its rules and its notes through maps made once per view, never by a walk over all rules or all
notes per route: the rules per pair through `PairIndex` (`shared/switchboard/settings.ts`), which `pairRule` decides
with too, so both decide by one rule (fail closed: two rules for a pair, an incomplete rule, a pair within one project
without its switch), and the server's notes per rule through a map in the route module (`client/sb-routes.ts`, the
first entry of a rule's fields counting). The route module's `routes` is the one source of a route's words; it makes
both maps once for every route, and every surface that shows routes takes its states from it (`routeStates`, which the
checklist and the overview's tile read, and the Connections model's routes), so each grows linearly with the rules, grown past `MAX_LIST` in the
test, and with the server's notes, a list the RPC does not cap, far past them.

**Test:**

- "MT7: routeStates is made in linear time with the server's notes far past the rules, and with the rules grown past
  MAX_LIST, each incomplete"
- "MT7: the checklist is made in linear time with the server's notes far past the rules, and with the rules grown past
  MAX_LIST, each incomplete"
- "MT7: the overview's messages tile is made in linear time with the server's notes far past the rules, and with the
  rules grown past MAX_LIST, each incomplete"
- "MT7: the Connections model's routes are made in linear time with the server's notes far past the rules, and with the
  rules grown past MAX_LIST, each incomplete"
- "MT7: the rules per pair from one index decide exactly as the walk over all rules: for any rules, doubled, incomplete
  or within one project, and every pair"
- "MT7: a rule's notes from one map are exactly those the walk over the server's notes finds: every route that works
  without a note has the first note of the entry the walk finds" (`test/route-states.test.ts`)

### MT8

The card of where the job is (`jobCardView` in `client/sb-messages-view.ts`) reads none of the document's lists. The
reading again of the listener (`listenerPollMs`) takes only the document's single fields it reads (`activeIn`,
`stage2Enabled`, `listenAddress`, `listenPort`), no list, and so is no view over one; `listenerFit` and `phaseView`,
which it calls, take only theirs too.

**Test:**

- "MT8: the reading again of the listener takes only the document's single fields it reads, no list, and answers as
  for the whole document" (`test/sb-messages-view.test.ts`)
