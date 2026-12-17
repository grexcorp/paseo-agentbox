# The Messages tab

Code: `client/sb-messages-view.ts`, `client/sb-messages-edits.ts`, `client/sb-messages-screen.tsx`, `client/sb-messages-reads.ts`, `client/sb-route-reads.ts`, `client/sb-routes.ts`, `shared/switchboard/settings.ts`

Switchboard's messages checklist, its overview tiles and its typed listener fields (its `client/draft.ts`), ported
with their tests in `test/sb-messages-view.test.ts`, with the takeover card, in the plugin's look (L1 to L10; the tab
takes the strong card line, the Overview's tiles Paseo's border). Its writes are functions applied to the messages
document as saved by then (`applyImport` through `importedInto`, `switchTo`, `switchBack`, `setMessagesOn`,
`setPushLanguage`, `setMessagesService`, `saveDraft`), written one at a time through `updateChanged` inside the tab's one
runner (Advanced's Save too); the token goes only through `setTokenRpc` in `useDialogWrite`. What every surface shows
and allows in each phase of the takeover is one table in `client/sb-phase.ts`, read through `phaseView`.

### MT1

The takeover card's buttons follow the status RPC and the document alone: Turn On on a host without Switchboard where it
was turned off, Take Over From Switchboard before a copy, Switch to Agent Vault once copied (with Copy Again while
Switchboard is found) or switched back (with Copy Again too while Switchboard is found, which takes its keys over again,
the way back from refused keys, and replaces every setting here with Switchboard's, as the card's hint says), only Copy
Again (while Switchboard is found; `failed` while that can't be read) for a copy cut off between its two halves (the
part took the keys over and wrote its record, the app never saved the document: a record beside a document that does not
set where the job is, since a saved copy always sets it; CONTRIBUTING.md, Known classes, "Files that belong together"),
Switch Back to Switchboard while waiting or with refused keys; once done the way back stands in More (Switch Back to
Switchboard, or Turn Off where it was turned on without Switchboard); none while the status is read or can't be read,
with one sentence.
While the card names changes made here since the copy (phase `back`) Copy Again asks first (`takeoverConfirm` in the
view model says which button asks in which phase): what it replaces, then Cancel, which writes nothing, or Copy Again; in
`copied` (a switch back with nothing changed here too) and `unsaved` it runs at once.
Its test checks only `takeoverConfirm` against the phase the card shows, not that the card's button goes through the
dialog or that Cancel writes nothing: screens have no render tests, and `client/sb-messages-screen.tsx` wires the dialog.
The status's own `unread` values (the server's boundary, TK5) count as can't be read: `phaseOf` maps them to `failed`,
by exhaustive switches the type checker keeps complete, wherever the phase depends on them (where the job is; whether it
came from Switchboard while it is not done; the copy's record and whether Switchboard is on the host while it is not
here), the status is read again every 2 s then (the server logs each thing it could not read once while it lasts), and
nothing pins the document to this plugin while the part could not read the document (where it did and put the job here,
MT6 pins it as before); once done, the way back is left out while where the job came from can't be read.
Where Switchboard is not on the host (turned on without it, or turned off there) nothing speaks of Switchboard: while
the part starts (the port not free yet) or its keys are refused the way back is Turn Off (with refused keys the card
says that a restart does not help until the keys are made anew), and no sentence of the table, of Connections (its list,
map, pills and sheet), of the takeover card or of a refused write names it; nor while the status is read or can't be
read.
The part's texts guess no cause either: the listener's line names no way back (the phase says it), and a refusal of
`token.set` or of an agent schedule's delete says only that Agent Vault does not do the job now, whether Switchboard
holds it, the port is not free yet or the keys are refused.
A copy is written only while the document still gives the job to Switchboard; a switch saved since the import answered
keeps the document as it is, and the toast, a text of the table (`PHASE_TEXTS.notCopied`), says that only Switchboard's
keys were taken over, not its settings, never Settings copied.
Switching back names what changed here since the copy: on the first level while a switch back is offered there or done,
once the job is here with the way back in More.
Each step of the move says its state in words for a screen reader.
What every surface shows and allows comes from one table keyed by the phase plus `reading` and `failed` (`phaseView` in
`client/sb-phase.ts`): other tabs' one sentence and its jump, the Overview tiles' line and pill, the sentence above
locked controls, the token form's lock and whether the document's controls can be used.
No client file but `client/sb-phase.ts` reads the takeover's `switchboardFound`, `imported` or `state` or the document's
`activeIn`, but for listed reads, each with what it decides (the takeover card's Copy Again, its way back once done and
the copy's time, how often a status is read again, the writes' own guards, the checklist's hints while the status is
unread); in `client/sb-phase.ts` only `phaseOf`, `jobHere` and `writableDocument` read `activeIn` (`phaseView` goes by
`jobHere`, which the module does not export), and the Connections tab, which reads no field of the takeover's status,
goes by `phaseView` alone, as does the listener's query key (N13).
The table also holds Connections' pieces (`routes`: every route's pill; `connections`: the one sentence above its list
and map), and its sheet's notice and every refused write of the messages document take the sentence above locked
controls (`lockedText`; a write refuses with the code `NOT_HERE`, which `phaseWorded` words).
A text names Switchboard only in listed tables (the one table's texts, the takeover card's and checklist's, the part's
texts for agents and its log lines, and the takeover's own refusals), each with its reason; a parsed source check over
`client/`, `shared/switchboard/` and `server/switchboard/texts.ts` fails on a literal, template or JSX text that names
it anywhere else.
Other tabs offer Open in Messages wherever the Messages tab is the way on (fresh, before, copied, a copy not saved,
starting, refused keys of both kinds, and while the status is unread), not while waiting or switched back (Paseo's
plugin list is the way on there), and none once done.
The token form can be used only once done, where the server takes a token (`doesTheJob`); elsewhere it is locked with
the phase's one sentence.
While the status is read or can't be read nothing claims where the job is: other tabs and the tiles say only that, and
the tiles' pill is Checking or Unknown, never a plugin's name.

**Test:**

- "the takeover buttons follow the status RPC: a table over every state, where the job is set, Switchboard found or not,
  copied or not, changed or not, and each of them not read"
- "a copy is written only while the document still gives the job to Switchboard: a switch saved meanwhile keeps it as it
  is, and says only the keys were taken over"
- "the takeover card while the status is read or can't be read: no button, one sentence"
- "the takeover card's words in each phase: Title Case buttons, the steps, the facts of the copy and the waiting
  spinner"
- "Copy Again asks first only while the card names changes made here since the copy: a dialog in back, none in copied
  or unsaved, and none for any other button"
- "while messages are off, the takeover pill is the muted Off; while on, Working"
- "switch back: a note names what changed here since the copy, which Switchboard does not have"
- "the phase note in other tabs: Open in Messages wherever the Messages tab is the way on; waiting and back point to
  Paseo's plugin list"
- "each step of the move says its state in words too, so a screen reader hears which is done, current or to do"
- "on a host without Switchboard nothing speaks of it: the start while the port is not free, refused keys, the phase
  note, the checklist and the locked sentence"
- "MT1: one table says per phase what every surface shows and allows: no Switchboard where the job is not from it or the
  status is unread, Open in Messages where the Messages tab is the way on, the token writable only once done, no
  plugin's pill while unread"
- "the token form is writable only where the server takes the token, once Agent Vault does the job; elsewhere locked
  with the phase's one sentence"
- "MT1: the check of where the job is read finds a read of the takeover's status or the document's activeIn, however it
  is written, and nothing else"
- "MT1: no client file but sb-phase.ts reads where the job is (the takeover's switchboardFound, imported or state, the
  document's activeIn) to decide a text or a lock; the listed reads remain"
- "C-4: a status that says the part could not read the document is failed, not off: nothing offered, nothing written,
  and it is read again"
- "L1, L2: where the part could not read whether Switchboard is on the host or the copy's record, no phase that depends
  on it is claimed"
- "MT1: no surface speaks of Switchboard where the job is not from it or the status is unread: Connections (list, map,
  pills, sheet), the takeover card, the listener's line and every refused write, in every phase"
- "refused keys without Switchboard: the card says a restart does not help and the keys must be made anew, naming no
  Switchboard (docs/reference.md)"
- "MT1: a text names Switchboard only in the listed tables of the app, the shared messages code and the part's texts; a
  server refusal or a Connections file never does"
- "the check of texts that name Switchboard finds one planted anywhere else, in a literal, a template or JSX text, and
  no comment" (`test/sb-messages-view.test.ts`)
- "MT1, A-N4: with keys this start refused on a host without Switchboard, neither the listener's line nor the token's
  refusal names Switchboard"
- "a copy whose document was never saved (the save failed or the app is gone) stays to be copied again in the tab, and
  the second copy lands"
- "switched back after changes made here, the tab offers Copy Again, which takes Switchboard's keys over again (the way
  back from refused keys) and says it replaces every setting here" (`test/sb-takeover.test.ts`)
- "MT1, A-N1: on a host without Switchboard a delete refused while another program holds the listen port names no
  Switchboard, and deletes nothing" (`test/sb-list-delete.test.ts`)

### MT2

The checklist (switched on, receives messages, an address for agents, the service token, every route, the messages
service) says what to do in plain words, never an address or the token; what needs messages on waits while they are off,
what needs the job here waits while Switchboard does it, and what is still read or can't be read never counts as done;
while where the job is is still read or can't be read and the document does not give it here, the listener and routes
items say Checking or Unknown, never a way on.
A route works only with messages on, the job here, its one rule, the listener listening on the saved address and port,
no note (the server's notes on pair rules: a sending or receiving project Paseo no longer lists, a receiving project a
message does not reach by the request path's own rule, `messageTargets` (SN1): its name listed for another project too,
or no root path; a provider or model not offered) and, with a messages service chosen, both its projects having it by
the Agent Vault document (still read or not readable: Checking or Unknown, in both tabs).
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
Everything is read again on Check Again: every query the tab and its tile read, the catalog of the messages service too,
and those of the read hooks it calls from their one home (`usePairNotes` and `useListenerStatus` in
`client/sb-route-reads.ts`, shared with the Connections tab), which the check follows through the import.

**Test:**

- "a route works only with messages on, the job here, its one rule, the listener listening and no note"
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
- "MT2: Check Again reads everything again: refresh invalidates the key of every query the Messages tab and its tile
  read, also those of the read hooks it calls in another file"
- "one state per route in both tabs: the Messages checklist and tile count a route as working exactly when Connections
  shows it Working, a project without the messages service included"
- "MT2: a checklist item's jump goes where the item says: the button's label and its press name item.jump, and the
  jump's slot is as wide as the widest of CHECK_JUMPS"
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
- "Scheduled runs tile: while Switchboard does the job, the phase's sentence and With Switchboard"
- "Messages tile: off, a phase of the takeover, steps left, routes that do not work, or working with the open threads"

### MT4

The service token is write-only: the tab shows only Stored or Not stored, the typed token lives in the form alone (a
secure field, given no value), reaches only `setTokenRpc`, never a text the form shows or says, and is cleared only
after the write answered true.
Its state is read again after a token was stored and after every copy from Switchboard, which may take its token over.
The listen address, the port and the token's form stand only behind Advanced.

**Test:**

- "the token form shows only Stored or Not stored, never a token; Store Token or Replace Token"
- "MT4: the token form never shows or echoes a token: the field hides it, the typed token reaches only setToken, and no
  text the form shows or says holds it"
- "the token's state is read again after every copy from Switchboard, which may take its token over"

### MT5

A save of the listener's fields writes only the changed, valid fields over the document as saved by then (a value saved
elsewhere meanwhile stays); a refused field keeps its text and its problem, the others stay unsaved until saved or
discarded; Advanced can't be hidden while something is unsaved.
While Switchboard does the job nothing is written and one sentence says so; the switch, the push language and the
messages service are refused the same way.

**Test:**

- "one typed field counts as changed; typing the saved value back is no change"
- "a save writes only the changed fields over the values saved now; a value saved elsewhere meanwhile stays"
- "an invalid port next to a valid rate: the rate is saved, the port is refused with its problem"
- "the checks: port 1 to 65535 or empty, rate 1 to 1000, the address for agents a plain origin or empty, at most 255
  characters"
- "after a save, the other edits and a refused value stay unsaved; a discard shows the values saved now"
- "an empty address or port saves as not set; the address is trimmed and not checked here"
- "lock: while Switchboard does the job a save writes nothing and says so in one sentence; Advanced can't be hidden
  while something is unsaved"
- "every save is safe on any document: it reads back as written, changes only the listener's fields, and nothing while
  Switchboard does the job"
- "the switch, the push language and the messages service: each a change of the document as saved, refused while
  Switchboard does the job"
- "one write at a time in the Messages tab: every write of the document runs inside the tab's one runner, so no control
  writes beside another"

### MT6

Where the job is on a new host: the messages document as Paseo creates it does not set it (`activeIn: null`), and the
part decides it at each start by the host (`jobAssigned` in `shared/switchboard/settings.ts`): this plugin's on a host
without Switchboard (neither its settings file nor its private folder), Switchboard's on a host with it, and
Switchboard's until that is known (no settings are applied before) or where it cannot be told (a folder that cannot be
looked at; the log says why).
Once set, `activeIn` decides alone: `agent-vault` after a switch, Turn On or a first change, `not-here` after Turn Off,
a switch back or a copy (`applyImport` sets one not set).
The client follows the part: `phaseView` (`client/sb-phase.ts`, through `jobHere` inside it) takes the document and the
takeover's status, so every surface (the one table: the other tabs, Connections and its sheet) lets the job be changed
on a new host without Switchboard, stays locked beside Switchboard, and changes nothing while the status is not read.
The first change written on such a host sets the job here (`writableDocument`: the only form of the messages document
`useSettingsUpdater` and `updateDocument` take, `PinnedDocument`), so it stays here whatever the host is like at a later
start; a change that changes nothing writes nothing.

**Test:**

- "MT6: on a host without Switchboard the document as Paseo creates it gives the job to this plugin: it does the job and
  binds the listen target"
- "MT6: on a host with Switchboard the document as Paseo creates it leaves the job with Switchboard: nothing is bound
  and the copy is offered"
- "MT6: turned off on a host without Switchboard (where the job is set to Switchboard's), the part stays off"
- "MT6: where the host can't be looked at (Paseo's plugin-data folder not readable), the job counts as Switchboard's for
  the start, and the log says why" (`test/sb-takeover.test.ts`)
- "MT6: on a new host without Switchboard every surface lets the job be changed; on one with Switchboard it stays
  Switchboard's and locked"
- "MT6: the first change on a new host without Switchboard sets where the job is to this plugin, so it stays here;
  beside Switchboard it is refused and nothing is written"
- "MT6: the type checker takes the messages document for writing only through writableDocument, however the writer is
  written"
- "the takeover buttons follow the status RPC: a table over every state, where the job is set, Switchboard found or not,
  copied or not, changed or not, and each of them not read" (`test/sb-messages-view.test.ts`)
- "inactive-safe: while the job is not here, the sheet says so in its phase's one sentence and offers no change; while
  messages are off it says that, and changes stay possible" (`test/connections.sheet.test.ts`)

Not covered by a test, seen only in a real Paseo: the takeover status is read again every 2 s while the part waits
for Switchboard (`useTakeoverStatus`), and the screen draws the view models as described.

### MT7

A route's state finds its rules and its notes through maps made once per view, never by a walk over all rules or all
notes per route: the rules per pair through `PairIndex` (`shared/switchboard/settings.ts`), which `pairRule` decides
with too, so both decide by one rule (fail closed: two rules for a pair, an incomplete rule, a pair within one project
without its switch), and the server's notes per rule through `notesIndex` (`client/sb-routes.ts`, which `notesOf`
reads, the first entry of a rule's fields counting). `routeState` stays the one source of a route's words; its callers
that show every route (`routeStates`, which the checklist and the overview's tile read, and the Connections model's
routes) make both maps once and hand them to it, so each stays within a fixed budget at `MAX_LIST` rules and with the
server's notes, a list the RPC does not cap, far past them.

**Test:**

- "MT7: routeStates is made in a fixed budget with the server's notes far past the rules, and with the rules at
  MAX_LIST, each incomplete"
- "MT7: the checklist is made in a fixed budget with the server's notes far past the rules, and with the rules at
  MAX_LIST, each incomplete"
- "MT7: the overview's messages tile is made in a fixed budget with the server's notes far past the rules, and with
  the rules at MAX_LIST, each incomplete"
- "MT7: the Connections model's routes are made in a fixed budget with the server's notes far past the rules, and with
  the rules at MAX_LIST, each incomplete"
- "MT7: the rules per pair from one index decide exactly as the walk over all rules: for any rules, doubled, incomplete
  or within one project, and every pair"
- "MT7: a rule's notes from one map are exactly those the walk over the server's notes finds, and every route's state
  is the one routeState gives it alone" (`test/route-states.test.ts`)

### MT8

The takeover card (`takeoverView` in `client/sb-messages-view.ts`) reads the document's lists only for their length
and counts the projects with schedules set by agents on in one pass over them, so it stays within a fixed budget with
`MAX_LIST` schedules and routes and `MAX_PROJECTS` such projects. The reading again of the listener (`listenerPollMs`)
takes only the document's single fields it reads (`activeIn`, `stage2Enabled`, `listenAddress`, `listenPort`), no
list, and so is no view over one; `listenerFit` and `phaseView`, which it calls, take only theirs too.

**Test:**

- "MT8: the takeover card with the document's lists at the schema's limits is made in a fixed budget: MAX_LIST
  schedules and routes, and MAX_PROJECTS projects with schedules set by agents on" (`test/sb-messages-view.test.ts`)
- "MT8: the reading again of the listener takes only the document's single fields it reads, no list, and answers as
  for the whole document" (`test/sb-messages-view.test.ts`)
