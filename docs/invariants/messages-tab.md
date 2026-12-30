# The Messages tab

Code: `client/sb-messages-view.ts`, `client/sb-messages-edits.ts`, `client/sb-messages-screen.tsx`, `client/sb-messages-reads.ts`, `client/sb-route-reads.ts`, `client/sb-routes.ts`, `shared/switchboard/settings.ts`

Switchboard's messages checklist, its overview tiles and its typed listener fields (its `client/draft.ts`), ported with
their tests in `test/sb-messages-view.test.ts`, in the plugin's look (L1 to L27; the tab takes the strong card line, the
Overview's tiles the line of a tab beside Paseo's cards, L7).
The tab is one form while something messages can't do without is missing (MT9), with the switch *Messages between
projects* over it where they are on already, then that switch with what is still open under it (MT10); under either
stand the row that leads to the threads screen and the row *Settings*, which opens the rest and ends with the whole job
(MT1).
Its writes are functions applied to the messages document as saved by then (`switchJob`, `switchMessages`,
`turnOnMessages`, `setPushLanguage`, `setMessagesService`, `saveDraft`), written one at a time through `updateChanged`
inside the tab's one runner; the secret (the service token) goes only through `setTokenRpc` in `useSecretField`.
What every surface shows and allows in each phase of the job is one table in `client/sb-phase.ts`, read through
`phaseView`.

### MT1

The whole job (messages, scheduled runs and threads) is the last line of *Settings* (`wholeJobView`), which takes its
state and its button from the status RPC and the document alone: *Turn On* where the job is turned off (`fresh`), *Turn
Off* in every phase in which the document gives the job here (starting, its keys refused, done), and no button while the
status is read or can't be read, with one sentence.
*Settings* stands on the tab in every state of it, beside the form too, so the job can be turned off wherever it is
here. While it is turned off the row says that scheduled runs and threads are turned on in it (`settingsLine`), since
the other tabs lead here for them.
What is wrong with the job itself has a row of its own in every state of the tab (`jobPoint`): that where it is can't be
read, with *Try Again*, and that the part can't use its keys, with *Turn Off* (a restart does not help until the keys
are made anew).
Whether messages work is decided once, by the checklist (MT2): the tab's rows (`needRows`, MT10) and the Overview's tile
(`messagesVerdict` in `client/sb-messages-view.ts`) both come from it.
The tile says: off; set up but not received; steps of the checklist left, as many as are to do; still checked; not to be
checked; routes that do not work; and *Active* only once every item of the checklist is done, which is when the tab says
*Everything works*, so neither says so above a step to do.
While messages are not received no route can work, so then the routes' item waits for the listener's instead of being to
do as well.
The status's own `unread` (the server's boundary, TK5) counts as can't be read: `phaseOf` maps it to `failed`, the
status is read again every 2 s then (the server logs each thing it could not read once while it lasts), and nothing
claims where the job is; a document that does not turn the job off still takes its writes then (MT6).
Nothing speaks of Switchboard: no sentence of the table, of Connections (its page, pills and sheet), of the tab
or of a refused write names it, in any phase, nor while the status is read or can't be read.
The part's texts guess no cause either: the listener's line names no next step (the phase says it), and a refusal of
`token.set` or of an agent schedule's delete says only that Agent Vault does not do the job now, whether it is turned
off, the port is not free yet or the keys are refused.
What every surface shows and allows comes from one table keyed by the phase (`fresh`, `starting`, `keys-refused`,
`done`) plus `reading` and `failed` (`phaseView` in `client/sb-phase.ts`): other tabs' one sentence and its jump, the
Overview rows' line and pill, the sentence above locked controls, whether a secret can be stored and whether the
document's controls can be used.
No client file but `client/sb-phase.ts` reads the status's `state` or the document's `activeIn`, but `jobKnown` in
`client/sb-job-reads.ts`, which turns the part's answer into a `Known` (the raw fields of the import allowlist, L12);
the client's own write guard (`notHereRefusal`) and the checklist while the status is unread go by `client/sb-phase.ts`;
in `client/sb-phase.ts` only `phaseOf` and `jobHere` read `activeIn` (`phaseView` goes by `jobHere`,
which the module does not export), and the Connections page, which reads no field of the status, goes by `phaseView`
alone, as does the listener's query key (N13).
The table also holds Connections' pieces (`routes`: every route's pill; `connections`: the one sentence above its
picture), and its sheet's notice and every refused write of the messages document take the sentence above locked
controls (`lockedText`; a write refuses with the code `NOT_HERE`, which `phaseWorded` words).
A text names Switchboard only in the part's texts for agents (its instructions, the framing of messages and replies,
the schedules line and the fallback project name), which speak to agents under Switchboard's name as the original did;
a parsed source check over `client/`, `shared/switchboard/` and `server/switchboard/texts.ts` fails on a literal,
template or JSX text that names it anywhere else.
Other tabs offer Open in Messages wherever the job is not done (turned off, starting, refused keys, and while the
status can't be read), and none once done; while the status is read, Scheduled runs and Threads say nothing of it.
A secret can be stored only once done, where the server takes one (`doesTheJob`); elsewhere its button is locked, with
the phase's one sentence.
While the status is read or can't be read nothing claims where the job is: other tabs and the tiles say only that, and
the tiles' pill is Checking or Not checked, never a plugin's name. While the job is starting it is Busy.

**Test:**

- "the whole job's button follows the status RPC: a table over every state and where the job is set, each of them not
  read; Turn Off in every one in which the job is here"
- "the whole job while the status is read or can't be read: no button, one sentence; what can't be read has a row that
  reads it again"
- "the whole job's button is the last line of Settings, and Settings stands on the tab in every state of it, beside the
  form too"
- "the words in each phase: Title Case buttons, the spinner while the port is not free, and what refused keys mean"
- "while messages are off, their tile says the muted Off; while on and nothing is left to do, Active"
- "one state of Messages between projects on the tab: the switch with its line, the rows under it and the tile say the
  same, for every document's switch and place of the job and every job status"
- "the phase note in other tabs: Open in Messages wherever the job is not done"
- "nothing speaks of Switchboard: the start while the port is not free, refused keys, the phase note, the checklist and
  the locked sentence"
- "the phases are those of a plugin on its own: the document as Paseo creates it with status active is done with Turn
  Off in Settings, `not-here` is fresh with Turn On, a port not ours is starting, and no phase, switch, row, tile, route
  pill or note names Switchboard"
- "MT1: one table says per phase what every surface shows and allows: no Switchboard, Open in Messages where the
  Messages tab is the way on, the token writable only once done, no plugin's pill while unread"
- "a secret can be stored only where the server takes one, once Agentbox does the job; elsewhere locked with the phase's
  one sentence"
- In `test/import-allowlist.test.ts`: "L12: the raw status of a route, a Claude account, a box and its image, the
  Agent Vault connection's last test, the setup lines and the Messages switch is read only in the thing's state
  module", "L12: a home of a raw field that is one function lets that function read it and refuses every
  other in its file"
- "C-4: a status that says the part could not read the document is failed, not off: nothing offered for the job, and it
  is read again"
- "MT1: no surface speaks of Switchboard: Connections (list, map, pills, sheet), the whole job and the rows under the
  switch, the listener's line and every refused write, in every phase"
- "refused keys: their row says a restart does not help and the keys must be made anew, naming no Switchboard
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

The checklist (receives messages, an address for agents, the secret, every route, the messages service) says what to do
in plain words, never an address or the secret; what needs messages on waits while they are off, what needs the job here
waits while the job is turned off, and what is still read or can't be read never counts as done; while where the job is
is still read or can't be read and the document does not give it here, the listener and routes items claim no way on. A
route works only with messages on, the job here, its one rule, the listener listening on the saved address and port, no
note (the server's notes on pair rules: a sending or receiving project Paseo no longer lists, a receiving project a
message does not reach by the request path's own rule, `messageTargets` (SN1): its name listed for another project too,
or no root path; a provider or model not offered) and, with a messages service chosen, both its projects having it by
the Agent Vault document (still read or not readable: Checking or Not checked, in both tabs). Both tabs count the same
routes (`routeRules` in `client/sb-routes.ts`): a route per pair of projects, by its first rule, so two rules for one
pair are one route, and a rule without a project at one end is none. A route Checking or Not checked names the read it
waits for or lacks (`unread`: the listener, the notes or the Agent Vault document, in that order), and both tabs go by
one answer to which read keeps the routes from being checked (`uncheckedBy` in `client/sb-routes.ts`): the checklist's
routes item names that read unless it has a row of its own (the listener, where the job is), and when it is the Agent
Vault document it leads to Agent Vault, while Connections says it by that document's own notice, never by a second one
that leads to the Messages tab. The listener counts as receiving only when it listens on the listen address and port the
saved document names: one comparison, `listenerFit` in `client/sb-routes.ts`, which the checklist, the routes of both
tabs and the reading again go by. An answer that is not yet what the document asks for (not known yet, `pending`;
listening on another address or port, or though the document asks for no listener; off or not here though it asks for
one; missing an address and port it has) is from before the part applied the saved change: the listener item and the
routes say Checking, and the state is read again every 2 s. What the part tries again by itself is read again as well: a
failed bind (the port in use, an address the host does not have yet or a failure without a code, `bindRetried` in
`shared/switchboard/rpc.ts`, the one rule of the part's retry too) and a failed read of the settings. The row for an
address the host does not have yet says that the start goes on by itself, as the one for a port in use does. A lasting
difference (a bind that failed with another code, such as EACCES, a refused address or port, keys or a store the part cannot use) and a listener not
listening as the document asks end the reading again once a second answer for the same settings says so (counted for the
settings as now read: the listener's query keeps no answers once nothing reads them), so an answer from before a change
does not end it; the reading again takes where the job is from the one table (`settingsWritable`), as the query key
does, so on a new host whose document leaves it to the part (MT6) it ends like anywhere else; the item says what to do,
and *Listener* in *Settings* shows the answer's line with its reason and code. Everything is read again on Check Again
(`MESSAGES_KEYS` in `client/sb-messages-reads.ts`): every query the tab and its tile read, the catalog of the messages
service too, and those of the read hooks it calls from their one home (`usePairNotes` and `useListenerStatus` in
`client/sb-route-reads.ts`, shared with the Connections page), which the check follows through the import. Check Again
says what it does, here and on the Overview (`useReadAgain` in `client/read-again.ts`): *Checking…*, and it cannot be
pressed, until every answer is there, also one that failed; beside it stands when the oldest answer shown was read, the
service list by when Infisical gave it, and that not everything could be read while the last read of something shown
failed, since what was read before stays shown. The service list is read anew from Infisical then, not answered from the
daemon's copy of the last minute, and only the latest such read is shown.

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
- "the checklist: receives messages, agents know where to send, the secret, every route, the messages service"
- "the checklist names what to do, never an address or the secret, and says what it could not read"
- "the listener's state is read again every 2 s while it differs from what the saved document asks for, since the part
  applies it a moment later"
- "MT2: a listener listening on another address or port than the saved document asks for is not done: the checklist and
  the route say Checking, and it is read again"
- "MT2: an address the host does not have yet asks for it or another one, and says that the part goes on by itself; a
  job done meanwhile is read again, as it may change"
- "MT2: a lasting difference (a bind the part does not try again, a refused address) ends the
  reading again once a second answer says the same, with what to do in its row"
- "MT2: after a failed read of the settings, which the part repeats by itself, the listener is read again until it
  receives, so an open tab does not stay at Not working"
- "MT2: the checklist, the routes and the reading again judge the listener by one comparison with the saved document"
- "MT2: on a new host, where the document leaves where the job is to the part (MT6), the listener is read again by the
  same comparison: listening as saved ends it"
- "MT2: the listener's answers are counted for the settings as now read, so an answer from before a change back to
  settings read earlier does not end the reading again"
- "MT2: a secret stored in another app is seen here once that app saves the settings: whether one is stored is read again
  with every change of the document, as where the job is"
- "MT2: Check Again reads everything again: MESSAGES_KEYS holds the key of every query the Messages tab and its tile
  read, also those of the read hooks it calls in another file"
- In `test/read-again.test.ts`: "Check Again says it reads while it does and cannot be pressed meanwhile; then it says
  how old the oldest answer shown is", "Check Again is done once every answer is there, also one that failed, and the
  time said is the oldest answer's", "Check Again reads the service list anew from Infisical, not the daemon's answer of
  the last minute; when that fails its row says so", "only the latest read of the service list is shown: one asked for
  before and answered after it is dropped, with its error", "a tab's own read of the service list that began before Check
  Again does not take the place of what that read anew", "the time said follows every answer, also the first one and
  one that brings the same as before", "the service list is as old as Infisical's answer, not as the plugin's, which
  hands out the list it keeps; before the first there is no time, and one not set up was asked just now"
- "MT2, F23: every Check Again says what it does: Overview and Messages take its label, its lock, its press and the time
  from useReadAgain, and no other file writes its words" (`test/honest-actions.tree.test.ts`)
- "one state per route in both tabs: the Messages checklist and tile count a route as working exactly when Connections
  shows it Working, a project without the messages service included"
- "one state per route in both tabs: the checklist and tile count the routes Connections shows, a doubled rule once and
  a rule without a project as none"
- "one state per route on every surface: for any document, job status, listener, notes and Agent Vault document, the
  Messages checklist and tile, the Connections page and its sheet show each route with the route module's word and tone
  and count the same routes" (`test/route-module.test.ts`)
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
Its line asks *No Agent Vault? Turn it off.* only where Agent Vault was read and is not set up.
The pill of either, as that of a thread ([threads-screen.md](threads-screen.md)), is one of the eleven words the test
names; a thread that is as it should be has none, and nothing else on the three screens has one.

**Test:**

- "the Overview tiles: Scheduled runs and Messages, titled as their tabs, beside the plugin's other tiles"
- "Scheduled runs tile: the schedules tidied up and those that need a look or wait for their first run"
- "Scheduled runs tile: agent schedules count without being picked; a schedule that never ran waits for its first run"
- "Scheduled runs tile: while this plugin does not do the job, the phase's sentence and its pill"
- "Messages tile: off, a phase of the job, steps left, routes that do not work, or working with the open threads"
- "B301: the Messages tile asks No Agent Vault? only where Agent Vault is not set up; connected, still read or not
  readable it leaves that out"
- "a pill of the tiles and of the threads is one word of the calm lists; a thread that is as it should be has none, and
  nothing else on the three screens has one"

### MT4

The secret (the service token) is write-only: the tab shows only whether one is stored; what is typed lives in its field
alone (a secure field, given no value, its text in a ref out of React's state) and goes with the form or the dialog it
was typed in.
One exception is shown: the secret *Generate* makes in the app, since it has to go into Infisical too. Only `SecretMaker`
shows and copies it, in the field's place, until *Clear*, or until the form or the dialog is gone.
It reaches only `setTokenRpc`, in a call of its own, never the messages document and never a text the tab shows or says.
Only a call the server answered counts as stored (`whyNotStored`), in the form and in the dialog alike.
Its state is read again after a secret was stored.

**Test:**

- "of the secret Settings say only whether one is stored, never the secret; Set… or Replace… opens the dialog"
- "Turn On writes all fields and turns messages on, the secret in its own call before the switch, never in the document"
- "what became of a write stands where it was asked for, never in a toast; the secret's text leaves its field only in
  its own call"
- "the call that stores the secret is made once, and only one that answers counts as stored: one that fails is said in
  the server's words, else in the plugin's"
- "B301: Generate makes a secret of 64 hex digits, new each time, which only its own component shows and copies, in the
  field's place until it is cleared"
- the lint rule `invariant/mt4-token-form` ([lint-rules/mt4-token-form.mjs](../../lint-rules/mt4-token-form.mjs)): the
  field hides the secret, is given no value, and what is typed reaches only `setToken`

### MT5

A save of the listener's fields writes only the changed, valid fields over the document as saved by then (a value saved
elsewhere meanwhile stays); a refused field keeps its text and its problem, the others stay unsaved until saved or
discarded, also after a write that failed or was not run (`saveTyped`).
What is typed stays while *Settings* is closed, and its row says *Not saved yet* then.
Only then does the save line (L20) stand among what *Settings* opens; why a save failed goes with the next edit or the
discard.
While the job is turned off nothing is written and one sentence says so; the push language and the messages service are
refused the same way, while the switch and the form turn the job on with messages (`switchMessages`, `turnOnMessages`).

**Test:**

- "one typed field counts as changed; typing the saved value back is no change"
- "a save writes only the changed fields over the values saved now; a value saved elsewhere meanwhile stays"
- "an invalid port next to a valid rate: the rate is saved, the port is refused with its problem"
- "the checks: port 1 to 65535 or empty, rate 1 to 1000, the address for agents a plain origin or empty, at most 255
  characters"
- "after a save, the other edits and a refused value stay unsaved; a discard shows the values saved now"
- "a save drops from what is typed only what was written: a write that fails, one refused and one not run keep all of
  it, and a refused value stays typed"
- "what is typed in Settings stays while its row is closed, and the row says that it is not saved; the save line stands
  there only then, and why a save failed goes with the next edit or the discard"
- "an empty address or port saves as not set; the address is trimmed and not checked here"
- "lock: while the job is turned off a save writes nothing and says so in one sentence"
- "every save is safe on any document: it reads back as written, changes only the listener's fields, and nothing while
  the job is turned off"
- "the switch, the push language and the messages service: each a change of the document as saved, refused while the job
  is turned off"
- "the switch turns messages on and off, and where the whole job is off it turns that on too; where the job is stays
  unset on a new host"
- the lint rule `invariant/mt5-one-write` ([lint-rules/mt5-one-write.mjs](../../lint-rules/mt5-one-write.mjs)): every
  write of the document runs inside the tab's one runner, so no control writes beside another

### MT6

Where the job is: the messages document as Paseo creates it does not set it (`activeIn: null`), and the job is this
plugin's then, as after Turn On (`jobAssigned` in `shared/switchboard/settings.ts`: anything but `not-here`); only Turn
Off (`not-here`) gives it up, and nothing else on the host, another program's files included, decides it.
The client follows the document the same way: `phaseView` (`client/sb-phase.ts`, through `jobHere` inside it) lets
every surface (the one table: the other tabs, Connections and its sheet) change the job on a new host, also while the
part's status is read or can't be read, and offers nothing but turning it on where it was turned off.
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
- "the whole job's button follows the status RPC: a table over every state and where the job is set, each of them not
  read; Turn Off in every one in which the job is here" (`test/sb-messages-view.test.ts`)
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

The switch and the whole job (`messagesSwitchView` and `wholeJobView` in `client/sb-messages-view.ts`) read none of the
document's lists: their types take only its single fields. The reading again of the listener (`listenerPollMs`) takes
only the document's single fields it reads (`activeIn`, `stage2Enabled`, `listenAddress`, `listenPort`), no list, and so
is no view over one; `listenerFit` and `phaseView`, which it calls, take only theirs too.

**Test:**

- "MT8: the reading again of the listener takes only the document's single fields it reads, no list, and answers as
  for the whole document" (`test/sb-messages-view.test.ts`)

### MT9

While the listen address, the listen port, the secret or the messages service is missing (`needsTurnOnForm`), the tab is
one form with exactly these four fields and one main button, *Turn On*; a secret that is still read or can't be read is
not called missing.
*Turn On* checks all four (`turnOnProblems`). Either something is wrong, then it stands at the field it belongs to and
nothing is written, or all of it is written and messages are on; the check, the writes and their order are one function
(`turnOnMessages`).
A typed secret goes first, in its own call, and only once it is stored one write holds the address, the port, the
service and the switch. So a secret that can't be stored says so at its field and changes nothing: messages are not
turned on, nor off where they work with the one stored before; and a tab left while it runs holds nothing up.
The part takes a secret only while it does the job. Where it is known to need a write for that (the whole job is off, or
another program holds the listen port), the address, the port and the service are written before the secret too. That
write takes the job again where it was off and leaves the switch as it is; the last one holds the three once more, so
nothing another app cleared meanwhile is missing.
While the job's status is still read, or can't be read, only the part knows whether it takes a secret: then the secret
goes first as well, and a refused one changes nothing.
The line beside the button says beforehand all that a press turns on (`turnOnLine`).
Where messages are on already, the switch stands over the form and says that not everything is set up, and with it every
open point the form does not ask for at a field of its own (`besideForm`), such as a listen port another program holds.
While they are off the form stands alone, but for what is wrong with the job itself (`jobPoint`).
What was typed stays after a refusal, and the form stays until messages are on. The address, the port and the service
chosen stay also while the tab is closed (`keepTyped`: per host, as long as the plugin is loaded), since the form itself
leads to Agent Vault; the secret does not, it is typed again.
Until a port is saved, the form shows one it offers (`offeredPort`: from 20000 to 26999, made from the
host's ID, so the same on every device and after a reload); it is saved only with *Turn On*, and whether it is free only the listener's bind tells.
The listen address is taken exactly where the listener takes it (one IP address of one interface).
The messages service is chosen from Agent Vault's list alone (`serviceNames`): while there is nothing to choose from,
the field says why and leads to Agent Vault.

**Test:**

- "B301: the form offers each host a port, the same on every device and after a reload, until one is saved; one saved
  elsewhere goes before it, one emptied stays empty, and nothing of it is an edit"
- "the form to turn messages on shows while the address, the port, the secret or the service is missing, and a secret
  not read yet is not called missing"
- "the form asks for exactly what messages can't do without, each with what is wrong with it at its own field, and has
  one main button"
- "the form names each field that keeps messages off, and a stored secret need not be typed again"
- "the service comes from Agent Vault's list: one that is gone, or no list at all, keeps messages off, and the field
  says why"
- "the form takes a listen address exactly where the listener does: one IP address, no name, none that stands for every
  interface"
- "Turn On writes all fields and turns messages on, the secret in its own call before the switch, never in the document"
- "a secret that can't be stored changes nothing and says so at its field, whatever the job's status, also while it is
  read or can't be read; where the part takes one only after a write, that write leaves the switch as it is, off where
  the whole job was"
- "a write that fails is said at the button and turns nothing on; the one before the secret sends none, and a stored
  secret needs one write alone"
- "where the part takes a secret Turn On ends also when the tab is left while it runs: its one write needs no document
  the tab would have to read again"
- "the write that turns messages on holds all the form asks for, so what another app cleared while the secret was stored
  is not missing; a job turned off meanwhile stays off"
- "what is typed and chosen in the form stays while the tab is closed, as the form itself leads to Agent Vault: per
  host, until messages are on, and never the secret"
- "while messages are on, the switch and what is open stand over the form but for what it asks for itself: a port
  another program holds is said there, and routes; while they are off, the form stands alone"
- "Turn On says beforehand what it turns on, scheduled runs and threads too where the whole job is off; there Settings
  says that it turns on those alone"
- "either all of it is written and messages are on, or what keeps them off is named and nothing is switched on: for any
  typed form, saved document, job status and answer of the secret's call"

### MT10

Once the form is not needed, the tab's list holds the switch *Messages between projects* and under it only what is open
(`needRows`): each point once, in the checklist's order, with one button that does what the row says, by its own label:
a dialog of the tab (*Set…*, *Choose…*), the tab where it goes on (then the whole row leads there), turning the job off,
or reading again.
Once nothing is open exactly one row says *Everything works* and opens what each point stands at; while nothing is open
but something is still read, one row says that it is read.
Nothing of it is asked for while messages are off.
The main button is that of the first row that asks for something to be set (`nextNeed`).
Every dialog of the tab closes at any time, also while its write runs; what that write answers then changes nothing.
What became of a write stands where it was asked for: that it runs in that row's line, or on the button of the form or
the dialog, and why it failed under it, never in a toast.
No text of Messages, Scheduled runs or the threads screen sends anyone to a place that is gone (*Advanced*).

**Test:**

- "MS1: everything fine is exactly one row that opens, and an open point exactly that one with its button: Everything
  works stands only where the checklist is done and the Overview says Active, and a step left is counted there"
- "whatever messages lack, are being read or can't be read at once, the tab says it: every step to do and every read
  that failed shows as its own row or behind the one it follows from, each with one button, and Checking only while
  something is read"
- "with Messages between projects off, the switch says what that means and nothing is asked for; on, who may message
  whom"
- "MT2: an open point's button does what the point says, by its own label: its dialog, its tab, turning off or reading
  again; one that leads to a tab leads there as a whole row (F11)"
- "the main button is the first row's that asks for something to be set, never one that reads again or turns off"
- "the dialogs of an open point name what keeps them from saving at its field: listening takes both an address and a
  port, the address for agents may be empty"
- "every dialog of the tab is left at any time: its Cancel closes it also while its write runs, and what that write
  answers then does nothing"
- "every row under the switch is short enough to read at a glance: a title of at most 40 characters, a line of at most
  80 with a full stop only between two sentences, and no text speaks of Advanced or of a place on the page"
- "no text of Messages, Scheduled runs and Threads sends anyone to Advanced, which is gone"
  (`test/sb-messages-view.test.ts`)
