# One state shown by several surfaces, each deciding from the raw status on its own, so they disagree

And a surface that decides by its own copy of a rule the code that
runs decides as well, so the screen and what runs disagree (display against the code that runs: a route shown working
that no message reaches, a button offered that its write refuses)

**How it is handled:**

One table keyed by the job's phase (`fresh`, `starting`, `keys-refused`, `done`) plus `reading` and `failed`, read through `phaseView` in
`client/sb-phase.ts`: other tabs' sentence and jump, the Overview's rows, the Messages tab's switch, the notice in its
Settings and its secret, Scheduled runs' notice and lock, and Connections (every route's pill, the one sentence above
its picture, its sheet's notice) each take their piece of the one record; `jobHere` is not exported.
A route's state has one module, the route module (`routes` in `client/sb-routes.ts`): it takes every input of a route
itself (the messages document, where the job is, the listener, the notes on the rules, the Agent Vault document) and
gives each route with its state, word and tone; the Messages tab and the Connections model hand it the inputs as they
read them and show its answer, and the single-route rule behind it is not exported, so no tab calls it with inputs of
its own.
A box's dot and word come from one module, `boxStates` in `client/box-state.ts`, which the Boxes tab's rows and the
Connections model both take; the Connections model does not build the Boxes tab's view model.
The actions sent that the list does not show yet are the box list's too (`boxSent` and `useBoxList` in
`client/box-list.ts`, one store for the app, by host), so a box an action was sent at is busy in both places.
A write of the messages document refuses with a code, `NOT_HERE`, never a sentence, so the type checker makes every
caller word it, by the phase (`phaseWorded`).
The server's boundary guesses no cause: the refusals of `token.set` and of an agent schedule's delete and the
listener's line say only that Agent Vault does not do the job now, since the part cannot tell another program holding
the port from a port not bound yet or refused keys.
A test over every phase collects every string of Connections, the whole job, the listener's line and the refused
writes and fails on one naming Switchboard; a parsed source check fails on a literal naming Switchboard outside a short
list of tables.
The raw status of each thing is read only in its state modules, so no surface can decide from it on its own: where the
job is in `client/sb-phase.ts` (and `jobKnown` in `client/sb-job-reads.ts`, which turns the part's answer into a
`Known`), a route's listener and the notes on its rule in `client/sb-routes.ts` and `client/sb-route-reads.ts`, the box
list's jobs and a box's state in `client/box-state.ts` and `client/box-list.ts`, an account's checks in
`client/claude-account.ts`, a box's image in `client/box-state.ts`, the Messages switch in `client/sb-phase.ts`, the
last connection test in `client/connection-state.ts`, the setup lines in `client/setup-view.ts` (and
`client/setup-read.ts` for the poll's pace). The import allowlist (L12, `RAW_FIELDS`) fails on a read of such a field
anywhere else, however it is written.
Five more things have one source each: how a box is with its updates (one is there, it waits, the last one failed) is `BoxUpdate` in `client/box-state.ts`, which
the row's line (*Update available*) and the opened row both take; the switch Messages between projects is the phase's
`messagesOn` (`phaseView`), which the switch and its line, the checklist, the tile, the threads' note, the Connections
sheet and the route module (a route's Off, the listener's comparison) take, so no two of them disagree; whether messages
work while on is decided by one checklist, `checklist` in `client/sb-messages-view.ts`, which the Messages tab's rows
(`needRows`) and the Overview's tile (`messagesVerdict`) both word (the tab once said Working for the switch alone,
above steps to do that the tile counted); the Agent Vault connection's state is one verdict in
`client/connection-state.ts`, from the saved settings, the service list and the last connection test, which the tab's
status row (`statusRow`) and the Overview's row (`connectionState`) both word, so a failed test shows in both with the
same reason until the services read since show that what failed works again, and what is missing follows the settings as
saved, never the service list read before them; and while
the box list can't be read or has no overview (`boxListState` in `client/box-state.ts`; a project's row then says that
its box's state is not known), `setupView` says why in a red step: Podman didn't answer, one step of the checks Podman and
Box image, neither fine from the daemon's earlier read (`noBoxOverview` in the setup's sentences, or what the daemon
itself found wrong with Podman, such as that it is not installed), or the app's own call failed, a step that leaves the
checks as they are. The daemon's own reads of Podman stay apart: they judge starts, not the tab.
The document itself names no plugin for a job that is not here: `activeIn` is `agentbox`, `not-here` or not set
(SB1).
What a surface shows about code that runs comes from that code: a message's target is decided by one rule,
`messageTargets` in `server/switchboard/targets.ts` (the name Paseo lists for that project alone, and a root path),
which the request path, the agent instructions and the notes on pair rules take, so every surface that takes a route as
working (each route's pill, the checklist, the Overview's row, Connections) goes by it through the notes; *Add the Service*
says why it can't before it is pressed by trying its write (`addSingleService`) on the document as read, which refuses
by a code the sheet words once for the button and its toast (`addServiceWorded`).
A property test fails where the request path refuses a route's target but the route has no note, or the instructions
name it; another where the write refuses but the button says nothing.
A Claude account's standing (Not checked, Not working, At limit, Needs a look, or no pill while it has room) comes from one module,
`accountJudge` in `client/claude-account.ts`, by `stateFor` and `hasRoom` of the shared model, the rules the
recommendation and the switch judge by: the accounts tab's row, the overview's row and Boxes show its pill and its
reason (the row's notice), none decides on its own.
A property test over random checks fails where a surface shows an account otherwise, or an account is recommended
whose pill says At limit or Not working, or one that needs a look while another has room.
Three more of the same kind: the agents an account's row counts and those *Reopen Now* opens again come from one rule
(`getsAnother` in `shared/claude-model.ts`, C18); that a waiting agent goes on by itself is said only while a usable
gateway address is set, as the daemon decides it (`goesOn` in `client/claude-view.ts`, C14, C17); and how old the box
list is comes from one function for the heads of Boxes, the Overview and Connections (`boxListRead` in
`client/box-state.ts`, L2).

**Covered by:**

- MT1: "MT1: one table says per phase what every surface shows and allows: no Switchboard, Open in Messages where the
  Messages tab is the way on, the token writable only once done, no plugin's pill while unread", "MT1: no surface speaks
  of Switchboard: Connections (list, map, pills, sheet), the whole job and the rows under the switch, the listener's
  line and every refused write, in every phase", "MT1: a text names Switchboard only in the listed tables of the app,
  the shared messages code and the part's texts; a server refusal or a Connections file never does"
  (`test/sb-messages-view.test.ts`)
- L12: "L12: the raw status of a route, a Claude account, a box and its image, the Agent Vault connection's last test,
  the setup lines and the Messages switch is read only in the thing's state module", "L12: a client file that reads the
  raw status of a route, a Claude account, a box, the connection test, the setup lines or the Messages switch outside
  the thing's state module is refused, however the field is read; other fields and look-alikes pass"
  (`test/import-allowlist.test.ts`)
- "one state of a box's updates: its row's line, its buttons and its opened row say the same, for every box, job,
  answer and call sent", "one
  state of the boxes on the Boxes tab: wherever a project's row says that its box's state is not known, a red step says
  why, and neither Podman nor the image counts as fine when Podman did not answer; elsewhere the setup is as the daemon
  judged it"
  (`test/boxes.view.test.ts`)
- "one state of Messages between projects on the tab: the switch with its line, the rows under it and the tile say the
  same, for every document's switch and place of the job and every job status", "MS1: everything fine is exactly one row
  that opens, and an open point exactly that one with its button: Everything works stands only where the checklist is
  done and the Overview says Active, and a step left is counted there" (`test/sb-messages-view.test.ts`)
- "one state of the Agent Vault connection: for any settings, service list and last test, the Overview's pill and the
  tab's status row agree, and neither says it works after a failed test", "a failed test is over once the services were
  read after it, as far as that read proves it: an outage, the project, the identity's services; never the client ID and
  secret, as the plugin reads with the login it holds, nor the proxy or a session", "the status names what the saved
  settings lack, not what the service list read before them says: with the client ID and secret stored only the proxy URL
  is left, and with that saved too it is set up" (`test/connection-state.test.ts`)
- "N3: one state per box in both places: a project's Boxes row and its card on the Connections page show the same dot
  and word, also while the list loads or can't be read, and busy for an action sent that the list does not show yet"
  (`test/box-state.test.ts`)
- "one state per route in both tabs: the checklist and tile count the routes Connections shows, a doubled rule once and
  a rule without a project as none" (`test/sb-messages-view.test.ts`)
- "one state per route on every surface: for any document, job status, listener, notes and Agent Vault document, the
  Messages checklist and tile, the Connections page and its sheet show each route with the route module's word and tone
  and count the same routes" (`test/route-module.test.ts`)
- "MT1, A-N4: with keys this start refused, neither the listener's line nor the token's refusal names Switchboard"
  (`test/sb-job.test.ts`)
- "MT1, A-N1: a delete refused while another program holds the listen port names no
  Switchboard, and deletes nothing" (`test/sb-list-delete.test.ts`)
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches
  it, none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)
- "one standing per Claude account on every tab: the accounts tab's row, the overview's tile, Boxes; and no account is
  recommended whose pill says At limit or Not working, nor one that needs a look while another has room, nor one worse
  than the active one, over random checks and checks with a model" (`test/claude-account.test.ts`)
- "N14: Add the Service before it is pressed says what its write does on the document as read: why it can't wherever
  the write refuses, in the words of its toast and never with a host, and where it says nothing the write adds the
  service" (`test/connections.sheet.test.ts`)
