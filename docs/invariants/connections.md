# Connections

Code: `client/connections-page.tsx`, `client/connections-picks.tsx`, `client/connections-picture.tsx`, `client/connections-frame.tsx`, `client/connections-focus.ts`, `client/connections-place.ts`, `client/connections-spots.ts`, `client/connections-list.ts`, `client/connections-texts.ts`,
`client/connections-model.ts`, `client/connections-change.ts`, `client/connections-undo.ts`, `client/connections-choice.ts`, `client/connections-sheet-view.ts`, `client/connections-sheet-reads.ts`, `client/project-messages.tsx`, `client/project-sheet.tsx`,
`client/sb-routes.ts`, `client/sb-route-reads.ts`, `shared/switchboard/settings.ts`, `shared/paseo-values.ts`

The *Connections* page is a screen of Paseo's main window. One project, service or Claude account stands in the middle,
at its left the projects that may message it, at its right what it uses and which projects it may message, with a curve
to each where the page is wide enough; beside it stands the list of every project, service and account to choose from.
*Change…* in the picture opens the project's sheet (B51), as every tab does, at its services, its account or, while the
job of messages is here, at whom its agents may message. The sheet's rows *May message* and *Schedules set by agents*
(`client/project-messages.tsx`) change its routes, its messages within it, its rules for schedules set by agents and,
with *Add the Service*, its service list (RW1, RW2, A8; their view `sheetView` in `client/connections-sheet-view.ts`,
tested in `test/connections.sheet.test.ts`, what they draw and write in every state in `test/project-messages.test.ts`,
the writes in `test/sb-route-writes.test.ts`). In the picture itself a cross takes a connection away, and with a
service, a bundle or an account in the middle, or at *Can be messaged by*, *Change…* opens a choice of projects
(`client/connections-changing.tsx`, N18). Everything else the page shows is changed in its own tab. Beside that it reads
what the client already has: Paseo's project list, the box list through the Boxes tab's query (`useBoxList` in
`client/box-list.ts`, one key and one pace for both), the three settings documents of this plugin (Agent Vault,
Claude accounts, messages), each as its values, still loading, or not readable, Agent Vault's catalog with the settings
tabs' key (`useServices` in `client/services.ts`), and the two reads of a route's state
with the Messages tab's keys (`usePairNotes`, `useListenerStatus` in `client/sb-route-reads.ts`, their one home), read
as often as the box list. A route's state is decided and worded in one place for both, the route module (`routes`,
`ROUTE_TEXTS` in `client/sb-routes.ts`), which takes every input itself; a project's box, its dot and
word, comes from the box module (`boxStates` in `client/box-state.ts`), as the Boxes tab's rows do (N3, in
`test/box-state.test.ts`); where the job is, and every sentence and pill about it, comes from the one table
(`phaseView` in `client/sb-phase.ts`) alone, given
the part's status (`job.status`), which the page reads with the tabs' key (`useJobStatus` in
`client/sb-job-reads.ts`) and never reads a field of (MT6). The model
(`client/connections-model.ts`) holds the projects sorted by title, the accounts in the settings' order and the
entries in use, with nothing chosen and no search; its module also has the one function that indexes projects by
account and by service (`projectIndex`). What the page shows of it is worked out without React: the list, the thing in
the middle and what needs a look in `client/connections-focus.ts` (`focusView`), the sentences above the picture in
`client/connections-list.ts` (`noticesOf`), where everything stands and the curves in `client/connections-place.ts`.
Property tests of the model in `test/connections.model.test.ts`, of the view and the places in
`test/connections-focus.test.ts`, over generated hosts from `test/connections.fixtures.ts` with an address, a
token-like value or a path in every field of the settings and the box list that is not a name; what the page may do, its
sheet, its frame and the ways to it in `test/connections-page.test.ts`.

### N1

The model has every project of the host once, sorted by title, each with the entries its own list or the defaults give,
each once; its entries are exactly those the projects use, each once (a bundle counts once); its accounts are the listed
ones in the settings' order, each project's account one of them; its counts are the lengths of its lists, the accounts
and services counts unknown (null) while their settings are not ready.
A document still loading reads as loading; an error, values that do not match or no values read as not readable.
Each document and read comes as the client's one load type (`Known` in `client/known.ts`, with `loaded` for Paseo's
settings state), whose value is reached only after the check that it was read.
How each project gets its account is worded from the accounts' cards made once per model (`claudeProjectViews` in
`client/boxes-view.ts`, the Boxes tab's `claudeProjectView` for many projects), and its account is found by name in a
map made once, never by a walk over the accounts per project, so the model's work grows linearly with its lists: from
5000 to 50000 projects, and on 20 projects from 50 to 2000 services each, past their caps, none shared, each project
with an account of its own out of 20 and a token date.
What stands in the middle has exactly the model's connections, each once: a project its box and its account in its card,
its entries under *Can use*, the routes from it and the one within it under *Can message*, the routes to it under *Can
be messaged by*; a service or an account the projects that use it, under *Used by*.
What does not work stands first, with its reason; a route to a project Paseo no longer lists is a row that leads
nowhere, since nothing of that project can stand in the middle.

**Test:**

- "N1: the model has every project of the host once, sorted by title, and counts what it lists", plus "the model: each
  project sorted by title, with its box, its account and how it gets it, and its entries"
- In `test/known.test.ts`: "a settings document as Paseo hands it: loading while it loads; an error, values that do not
  match or no values cannot be read" and the type test "N1: a document's or a read's value is reached only after the
  check that it was read: still read or not readable has none"
- "N1: the model is made in linear time: 5000 and 50000 projects, and 20 projects with 50 and 2000 services each, grown
  past their caps, every second one shared by all, each list given twice, each project with an account of its own out of
  20, each with a token date"
- in `test/connections-focus.test.ts`: "N1 for the page: for each project the middle has exactly the model's
  connections, each once", "N1 for the page: for each service and each account the middle has exactly the projects that
  use it, in the list's order", "what the middle shows of the example host: who may message it and whom it may message,
  each with why it doesn't work, that first, and messages within it last", "the thing in the middle says what it is: a
  project how it gets its account, a service or a bundle that it is Agent Vault's or gone from it, an account that it is
  the active one; and that no project uses it", "a route to a project Paseo no longer lists is a row that leads nowhere;
  one within the project is said as that"
- in `test/connections-page.test.ts`, from the rows the page draws: "each row beside the middle is one of the view's,
  says why it doesn't work and leads to its thing; a list too long to show opens whole", "the card in the middle says a
  project's box state and how it gets its account, and of a service or an account what it is, a service that is gone as
  something to look at"

### N2

Names only: no string of the model, or of the page with any thing in the middle, in any of its lists and with any
search, holds an address (Infisical, proxy, gateway, Git, preview, the listener's address and port, the address for
agents), a token-like value, a project folder or a credential file path; of the listener's answer only its state is
used, and a route's note is the fixed text the server sends.
The project's sheet, which the page opens, says a failed *Renew Session* in fixed words (`RENEW_FAILED` in
`client/project-sheet.tsx`); why it failed, which may name Infisical's address, stands only in the workspace's panel.

**Test:**

- "N2: names only: no string of the model holds an address, a token-like value or a path of the settings or the box
  list"
- in `test/connections-focus.test.ts`: "N2 for the page: no address, token-like value or path of the settings or the box
  list reaches it, whatever is in the middle"
- in `test/panel.test.ts`: "N2: the project's sheet says that Renew Session failed in fixed words, never why: no
  address, port or text of a failed read"

### N3

A box has one state, decided by the box module (`boxStates` in `client/box-state.ts`) and nowhere else: a project's
Boxes row and its card on the Connections page show the same dot and word (the state word with its dot, or the hint
without a dot).
While the list loads the box is being read in both places ("Checking…" without a dot; in Boxes the spinner turns once,
in the head of the first section); when the list could not be read, or the host has no box overview, no project has a
box in either, and the model tells the two apart.
An action either sent that the list does not show yet makes the box busy in both: the actions sent are the box
list's (`boxSent` in `client/box-list.ts`, one store for the app, by host), not the Boxes tab's own; a box of the
same name on another host is not busy for it.
The Connections model takes the box from the module, not from the Boxes tab's view model.

**Test:**

- "N3: one state per box in both places: a project's Boxes row and its card on the Connections page show the same dot
  and word, also while the list loads or can't be read, and busy for an action sent that the list does not show yet",
  "N3: an action sent at a box is busy on the host it was sent on only: a box of the same name on another host
  stays as its list says, and the store is the same while nothing changes" (`test/box-state.test.ts`)
- "the model's box while the list loads, without a box overview, when the call failed, and as the Boxes tab words a job
  or a folder"

### N4

The page's lists hold every thing of their kind once: the projects under the account they get, the accounts in the
settings' order and those without one last (in one list while there is no account or the accounts are not known), the
services, the accounts. A service whose last project gave it up stands there and in the middle as long as it is chosen
and Agent Vault still has it, so it can be given to a project again.
A search looks in all three at once, whichever was chosen, ignoring case and spaces around it, and finds exactly what
its text is part of the name of.
While there is a project, one thing stands in the middle: what was pressed last, else the list's first project, and that
one again once what stood there is gone.
Its line is marked and says so to a screen reader (`aria-current`, the selected state), and a tick is on exactly the
lines of what it is connected to; a line is read as its name, the state of its project's box and its signs.
A project's mark carries its box's state as a dot (`BoxDot`, L9), in the list and beside the middle, read aloud in the
word the card says (*box running*); in the card a line says it in words.
A press beside the list (in the picture, the project's account included, or on what needs a look) turns the list to the
kind of what was pressed and ends a search, so its line is there, marked; the list scrolls to it only where it is not
all in sight, as little as it can (`kept` in `client/connections-place.ts`), also when a search ends any other way.
Opened again, the page stands as it was left on that host, the search aside (`asLeft` in `client/connections-focus.ts`,
kept while the plugin is loaded, never on the device): Paseo draws its whole page anew when the theme changes, and
whoever comes back from a tab goes on where they were.
Hidden behind another screen the page has no width; that divides nothing (N8), so its list and its picture stay scrolled
to where they were. A list drawn anew, since the page is divided another way, scrolls to its chosen line again
(`useKeptInSight` in `client/connections-spots.ts`).
The keyboard's focus stays where someone was: *Show … more* gives it to the first row it brought, and *Check Again* keeps
it while the page is read (L26).

**Test:**

- in `test/connections-focus.test.ts`: "N4 for the page: each list has every thing of its kind once, one is in the
  middle, and a tick is on exactly what is connected to it", "N4 for the page: the projects stand under the account they
  get, the accounts in the settings' order, those without one last; in one list while there is no account", "N4 for the
  page: a search shows exactly the projects, services and accounts whose name holds it, whichever list was chosen,
  ignoring case and spaces around it, and says how many", "projects stand under their account, those without one last;
  while the accounts are not known, in one list", "where what was in the middle is gone, a project stands there again;
  without projects the page says so", "a press beside the list turns it to the kind of what was pressed and ends a
  search; one in the list leaves both as they are", "N4 for the page: a project's mark carries its box's state wherever
  it stands, in the list and beside the middle, with the word its card says; a project without one, a service and an
  account carry none", "N4 for the page: after a press beside the list the line of what
  was pressed is in the list, marked, whatever was searched for", "a list scrolls to its chosen line only where it is
  not all in sight, and then it is", "N4 for the page: opened again it stands as it was left on that host, the search
  aside; another host's begins anew", "N4 for the page: a service the last project gave up stays in the middle and in its
  list, to be given again; one Agent Vault no longer has goes", "each row beside the middle names the connection behind
  it, by the project whose settings hold it, and each list says what changes it"
- in `test/connections-page.test.ts`: "a line of the list is a button that says its name with its signs, and that it is
  the one in the middle", "N4: the page opens as it was left on its host, and every change of what is chosen is left
  behind for the next time", "N4: the page stands as it was when Paseo shows it again: hidden behind another screen it
  has no width, which divides nothing", "N4: the list scrolls to its chosen line; one that was away stands where it
  stood, with its line in focus, and one drawn anew, since the page is divided another way, begins at its top and
  scrolls to it again", "N4: the list scrolls to its chosen line also when a search ends, but not with every letter of
  one", "a press on a sentence above the picture opens the tab it names, one on what needs a look puts
  its project in the middle, and what is typed is what the lists are searched for", "Show … more puts the keyboard's
  focus on the first row it brought, since the line that was pressed is gone; drawn anew, or with another thing in the
  middle, nothing moves it"

### N5

What needs a look is worked out once (`troubles` in `client/connections-focus.ts`), by the project it is set at: a box
that does not work, a service Agent Vault no longer has, a route that does not work, each once and with its reason.
The number in the page's head is that of these entries, which it opens, each leading to its project, and the list has a
sign at exactly their projects and services; without any the head says how many projects there are.
A service is said to be gone only once Infisical gave its list; the page and its project's sheet go by the one verdict
on that (`listedServices` in `client/connection-state.ts`, L25), so a list it gave before still counts while it fails
now. A route that waits (for messages to be turned on, or for a read) needs no look of its own: one sentence above the
picture says it (N13).
A search says how many it finds, or that nothing matches.
The number after a title is that of the lines under it; without any there is none.

**Test:**

- in `test/connections-focus.test.ts`: "the head's number is that of the entries it opens, and the list has a sign at
  exactly their projects and services", "what needs a look: a box that does not work, a service Agent Vault no longer has
  and a route that does not work, each with its reason", "the search finds projects, services and accounts at once, says
  how many, and says so where it finds none"
- in `test/connections-page.test.ts`: "N5: the number after a title is that of the lines under it, for a group of the
  list and a list of the picture alike; without any there is none", "N5: the page and its project's sheet go by one list of services, the last one
  Infisical gave, also while it fails now", "N5: the sheet's services say of no service that it is gone before the list
  was read: they are being checked until then, and where the list can't be read they say so"

### N6

An account's mark (its initial on a colour) is picked by its position in the settings, so it is the same wherever it
stands, and its display name is always written beside it, so colour is never the only signal.
In every Paseo theme the letter reads at 4.5:1 or more on its fill and the fill stands out at 3:1 or more.

**Test:**

- in `test/connections-focus.test.ts`: "N6 for the page: an account's mark is placed by its position in the settings, the
  same wherever it stands; its name is always written beside it"
- in `test/visuals.test.ts`: "an account's mark: in every Paseo theme its letter reads at 4.5:1 or more on its fill, and
  the fill stands out from the page and a card at 3:1 or more", "an account's mark: each of the first six accounts has a
  colour of its own, then the colours repeat"

### N7

The page reads, and writes only from the project's sheet and where it changes a connection
(`client/connections-changing.tsx`); it keeps nothing on the device.
Across its whole local import graph and that of the sheet's parts that change what the page shows (its services, its
account, its messages) and of the row *Session in use* over its services, however deep (the sheet's box is changed as the Boxes tab does it, and that tab's checks hold
it, B51, with the row *Sign in*, which reads whether the box has a login and keeps on this device that it was put away): no daemon code; no request but the box list
(`useRpc(boxesRpc)` and its query, only in `client/box-list.ts`; Paseo's `ProjectIcon` loads a project's icon through
Paseo's own cache, which is Paseo's read, not a plugin request), the two reads of a route's state
(`useRpc(pairNotesRpc)`, `useRpc(listenerStatusRpc)` and their queries, only in `client/sb-route-reads.ts`, called
once each by the page and by the open sheet's messages, with the box list's pace and the same keys), the part's status (`useRpc(jobStatusRpc)` and its query, only
in `client/sb-job-reads.ts`, with the tabs' key, read by the page and the sheet only through `phaseView`,
MT6), the Claude accounts' status, for the account a project was moved to at a limit (`useRpc(claudeStatusRpc)` with its
query, only in `client/claude-status.ts`, with the Claude accounts tab's key), Agent Vault's services (`catalogRpc` with its query, only in `client/service-list.ts`, with the settings tabs'
key, and once more in `client/read-again.ts`, which asks Infisical itself on *Check Again*) and the sheet's (`listsRpc`,
read by the page only while the job is here, and by the sheet while one of its two rows of messages is open, also while
the job is turned off, and, each while the row that shows it is open, `agentSchedulesRpc` and
`instructionsRpc`, and `deleteAgentScheduleRpc`, with their queries, only in
`client/connections-sheet-reads.ts`), the project's status with how many of its agents work, for the open sheet's box
(`statusRpc` and its query, once a minute, only in `client/project-sheet.tsx`), the same status once before a change on
the page that takes a service from a project (`statusRpc`, only in `client/connections-changing.tsx`), and the way back to the account a project was moved from at a limit
(`claudeBackRpc`, only in `client/project-account.tsx`), and *Renew Session* of the sheet's project, when pressed
(`renewRpc`, only in `client/session-in-use.ts`); no other RPC hook, query, mutation, `fetch`,
socket or link; no settings document but this plugin's Agent Vault, Claude account and messages settings.
Nothing asks for an answer again on its own, but for the services while a read of them goes on (L25): *Check Again* does, for the reads the page shows (`READS`), the sheet for
the agent schedules alone after a delete, the services' editor for a project's status in its workspace, and *Renew
Session* for the project's status and, once it succeeded, the service list, which the plugin read anew for it.
No settings write stands anywhere in the graph (`useSettingsUpdater`, `updateDocument`, `resetDocument`,
`resetAndSay`, also under another name, and `.save`, `.reset`, `.reload` however they are reached, read by `writesIn` in
`test/source-code.ts`) but inside `useSettingsUpdater` and `useDeviceSetting` in `client/settings-store.ts`,
`updateDocument`, `resetDocument` and `resetAndSay` in `client/settings-update.ts` (the updater's write and the reset,
D4), and the part of the project's sheet that stays while it is closed (`client/project-sheet.tsx`), which holds one
updater for each document and does nothing with it but hand it to the rows that save with it: a save that meets a newer
document is made again once that is drawn (D4), so it goes on after the sheet is closed, and the page's own way to
change a connection, `useChanging` in `client/connections-changing.tsx`. The page's other files hold none.
`useChanging` holds one updater for each document and uses each once, in `updateChanged` with the change it was given,
through `projectWrite` (B51) for the project whose connection it is. What it saves is a decision's write or what takes
one back (`tracked` in `client/connections-undo.ts`, which hands on what `projectWrite` is given); a decision's write
(`client/connections-change.ts`) is one of `changeProjectServices`, `setProjectAccount`, `setSameProject`, `setRoute`
and `removeRoute`, the sheet's own, each for the connection's own project (N18).
What the rows *May message* and *Schedules set by agents* write, read from their parsed code: each write's change is
`(doc) => f(doc, …)` with `f` one of `setRoute`, `removeRoute`, `setRouteDetails`, `setSameProject`,
`setAgentScheduleRules`, `withoutProject` (from `shared/switchboard/settings.ts`) or `addSingleService` (from
`shared/assignment.ts`), given the sheet's own project (`id`, bound only from `projectId` and handed to its pieces only
as itself) and, for a route, the project the switch or the route goes to; its writes are never handed on under another
name, the reads' delete is used only as its one writer's, and the two updaters are used only in `updateChanged`, each
for its own document, with the change it was given, inside `projectWrite` (B51).
What the other rows write: the services' hand their project and their updater to the Agent Vault tab's editor
(`ProjectServicesEditor`) and nothing else; the account's set its project's account (`setProjectAccount` in
`shared/claude-settings.ts`), never to an account that went while it was open.
The checks are shown to fail on each thing planted in any file of the graph: a request, a query, another settings
document, a reload (of another key, a second one, or one under another name such as `resetQueries` or `.refetch`), a
link, a write in a helper of another module or under another name, and each write of something else from the sheet
(another function, another project's route or entry, another `id`, the delete beside the writer) or from the page's own
change (another project, a write that is no decision's, its writer under another name, an updater used a second time).
The sheet's own file (`client/project-sheet.tsx`) is looked through like every other; only what it imports for the box
alone is left out.

**Test:**

- in `test/connections-page.test.ts`: "N7: the Connections page reads, and writes only from the project's sheet and
  where it changes a connection: no module it or that sheet's parts import, however deep, sends another request, reads
  another settings document, asks for an answer again on its own, opens a link, writes elsewhere or is daemon code", "N7:
  the page changes a connection by its one writer, with the sheet's own change functions, for the project whose
  connection it is", "N7: the check of what the page may do
  fails on a request, a reload or a write planted anywhere it could be missed", "N7: the check of what the page may do
  fails on a settings write anywhere in its graph, not only in its own modules", "N7: the project's sheet holds the one
  updater of each document its parts save with, also while it is closed, so a save goes on after it is, and does nothing
  with it but hand it to them; the page holds none", "N7: the sheet's services change only its project's services, in
  the Agent Vault tab's editor, its account only its project's account, each through the updater it is given", "the
  sheet's account never offers one that went while it was open: what is saved stands, and a choice is written at once for
  its project, as said at its row in Boxes", "the page reads
  the messages document and a route's two reads with the Messages tab's keys, as often as it reads the box list"
- "the tabs and the overview read the box list through one hook: one query, one key, one pace, one answer"
  (`test/client.tree.test.ts`)
- in `test/connections.sheet.test.ts`: "N7: the sheet writes only the project's routes, messages within it, its rules
  for agent schedules and Add the Service, each through its named function, from its one writer", "N7: the check of the
  sheet's writes fails on each planted write of something else, however it is written"

### N8

How the page is divided comes from its own measured width and the factor of Paseo's Interface size alone (`division` in
`client/connections-place.ts`), never from what stands on it, so another thing in the middle moves no column.
From 1340 px on: the list, who may message the thing, the thing, what it reaches. From 820 px on: who may message it
stands under the thing. From 600 px on: the list and one column, without curves. Below that, a phone's: the list, or one
thing with a line above it that leads back (*All connections*).
Larger text divides the page as one that much narrower, and every column is that much wider (L10). Smaller text makes
none narrower: the room around it stays, so the choice above the list fits its column at every Interface size.
What the thing reaches takes the width the others leave, at least 200 px and at most 560 at scale 1.
A name is never cut: it breaks into lines (L9, L26), and every line of the list is as high as what points at it needs, a
finger or a mouse, at any width (`usePressHeight`, L13).
Every line and every jump that leads to Connections opens the page, never a tab: `openTab` (`client/nav.tsx`) opens the
page for its ID, whatever screen asks (every other ID opens its tab, L30).

**Test:**

- in `test/connections-focus.test.ts`: "the card in the middle keeps The active account on one line beside its button in
  a window of 1280 px, where Paseo's sidebar leaves the page 960", "the page is divided by its width: 600, 820 and 1340 px each begin another
  division, with curves from 820 px on", "a larger Interface size divides the page as a narrower one, each of its columns
  that much wider; a smaller one as the default does", "the choice above the list fits its column at every Interface
  size Paseo offers, 10 to 21"
- in `test/connections-page.test.ts`: "N8: the page is divided by one call, from its measured width and Paseo's Interface
  size, and every column's width is what that says", "N8: every line of the list is as high as what points at it
  needs, a finger or a mouse, however wide the page is", "every way to Connections opens the page: whatever opened its
  tab before goes through openTab, which opens the page for it and the settings tab for any other"

### N9

An unknown state never reads as none: while the Claude account settings load or cannot be read, nothing says there are
no accounts or that a project has none; while the Agent Vault or the messages settings do, nothing says there are no
services, or no project to message; no box
overview (no Podman, or one that failed: the answer cannot tell them apart) or a box list that could not be read is
said in one sentence (the Boxes tab's), and so is each settings document that cannot be read, with the tab that says
why; its lists then say *Can't be read right now*, where loading shows *Checking…*.

**Test:**

- in `test/connections-focus.test.ts`: "N9 for the page: an unknown state never reads as none: while a document loads or
  can't be read, nothing says there is no account, no service or no project to message"
- in `test/connections-page.test.ts`: "several documents not readable at once: one sentence each, boxes first, each with
  the tab that says why"
- in `test/connections.model.test.ts`: "the model while a settings document loads or cannot be read: unknown, never
  none", "the model without Claude accounts listed: none, and each project says so"

### N10

The page's view is made in work that grows linearly with the projects, whatever stands in the middle, in every list and
with a search: the projects of each account and each service are found through one index made once per view, for each
kind of key in one pass over the projects and their entries (`projectIndex` in `client/connections-model.ts`), never by a
walk over the projects per line, and *No account* is one pass over them.
Tried from 100 to 1000 projects with 50 services each, none shared, and from 1000 to 10000 without services, each with
five routes past their cap.

**Test:**

- in `test/connections-focus.test.ts`: "N10 for the page: its view is made in linear time: 100 and 1000 projects with 50
  services each, none shared, and 1000 and 10000 without services, with five routes per project grown past their cap,
  with each kind of thing in the middle, in every list, with and without a search" (`linearOnLongList` in
  `test/linear-cost.ts`)

### N11

One curve runs between the card in the middle and each row beside it (`curves` in `client/connections-place.ts`): from
the right edge of who may message the thing to the card's left edge, and from the card's right edge to the left edge of
what it reaches. Each ends exactly at its row and at its card, a message in an arrow at the one who gets it, a use in a
dot.
At each side they meet the card in the order of their rows and bend over one and the same stretch, so at every point of
it they keep that order and no two cross, for any card and any rows.
Where who may message the thing stands under its card, one arrow leads up into it for all of them (`up`), clear of the
curves beside it and of the words and the *Change…* in the head of their list.
Where the rows and the card stand is measured within the picture after every drawing and whenever one of them changes
its size, never while the page is scrolled, since the picture moves with what is in it (`useSpots` in
`client/connections-spots.ts`); a row not measured yet has no curve. What a row is measured by lies right in the row's own
box (`spot` in `client/list.tsx`), so the curve ends at the row's middle.
A use has the colour of its project's account (`accountLineColor`), a message that of its state and what does not work
the warning's (`routeLineColor`): no curve says what its row does not. The card in the middle names the account; where a
service stands there, the row of each project that uses it does (`Link.about`).

**Test:**

- in `test/connections-focus.test.ts`: "no two curves cross, and each runs from its row to the card or from the card to
  its row", "where who reaches the thing stands below it, one arrow leads up into the card, clear of the curves beside
  it", "N11: the curves are worked out in time that grows as their rows do: 1000 and 100000 rows at each side of the
  card, in no order" (`linearOnLongList` in `test/linear-cost.ts`), "N11: every curve's colour is explained: a route's
  is its state's, any other its project's account's; with a service in the middle the row of each project names that
  account"
- in `test/connections-page.test.ts`: "N11: what a row beside the middle is measured by fills the row itself, so its curve
  ends at the row's middle"
- in `test/visuals.test.ts`: "the map's lines: faint ones faint but there, strong ones in the text colour or an
  account's mark, clearly apart in every Paseo theme"

### N12

The curves are the one thing the plugin draws with SVG, and `client/connections-frame.tsx` the one file that uses Paseo's
`HtmlFrame`: the exception to L12.
Two screens draw with it: this page and *Resources*, whose curves are lines with moving dots (B45). Plain views draw bars and corners, and no curve that meets a row at any height.
The frame is a picture and nothing else: transparent, behind the cards, never pressed, never read out, never reached by
the keyboard (what holds it is `inert` on the web, where the Tab key stops at a frame otherwise), and with no address it
may reach (`csp` is not given).
Its page is a fixed text, and all it is sent are the curves (`Curve`: numbers and the theme's colours) and whether
anything may move (`still`, the system's Reduce Motion), so no name of a project, a box or a service gets into it.
It draws every picture it is sent whole, in place of the one before, so another thing or another width needs no new page.
Without it (an app that has no `HtmlFrame`, or a page that does not load) the page says the same, as every curve ends at
a row that says what it is.

**Test:**

- in `test/connections-page.test.ts`: "N12: no name of a project or a service gets into the frame: its page is a fixed
  text, and all it is sent are the curves, which hold numbers and theme colours", "N12: the frame is a picture and
  nothing else: behind the cards, never pressed, never read out or reached by the keyboard, with no address it may
  reach", "the frame draws each picture it is sent whole: a line per curve in its colour, with the arrow of a message or
  the dot of a use, and nothing of the one before"
- "SVG stands in one file of the client, the page of the frame behind the Connections page's cards: no other names it, by
  text, so a comment fails too" (`test/client.tree.test.ts`)
- in `test/import-allowlist.test.ts`: "L12: every client file uses only the modules and names its group's allowlist
  names, and none draws with SVG"

### N13

Routes: the model has every route of the messages document once (two rules for one pair are one route, which does not
work), each with its state from the route module shared with the Messages tab (`routes`, by its first rule,
`client/sb-routes.ts`, Not working with the server's note where a message does not reach its receiving project, such as
one whose name Paseo lists for another project too (MT2), which needs the Agent Vault document as each reads it, so
both check a project's messages service alike: the Messages checklist and tile count a route as working exactly when
Connections shows it as working, without a pill), a project Paseo no longer lists by its ID, and each in its projects' lists (out, in,
within).
A route that does not work is a row with its reason, by the project that lacks the messages service where that is why;
while the job is not here
(inactive-safe: with routes or none, messages on or off, the one table's sentence and every route's state its phase's,
`phaseView`: Off and This job is off where it was turned off, Checking or Not checked while where the job is is read or
can't be read), messages are off,
a read of the Messages tab keeps the routes from being checked (the Agent Vault settings say it by their own notice,
MT2) or the part still applies a change of the messages settings (`applying` of the model), one sentence says so once
above the picture; while the messages document loads or cannot be read nothing says there is no route.
Every sentence above the picture, and every row of the card in the middle that leads to a tab, names that tab (`leading`
in `client/connections-texts.ts`, L25).
Where the job is comes from `phaseView` alone: no Connections file (`connections-*`, `sb-routes.ts`,
`sb-route-reads.ts`) reads `activeIn` or the part's status (its `state`); `jobHere` is not
exported and used only in its home, however it would be used (called, handed on as a callback, kept in a variable,
through the module's namespace, indexed or destructured), and in `client/sb-phase.ts` only `phaseOf` and `jobHere`
read `activeIn`; the check fails on each planted violation, an export of
`jobHere` and an allowed read for a Connections file included.
In the sheet a route's pill stands before its switch, so no word of it moves the switch (L26).

**Test:**

- In `test/connections.model.test.ts`: "routes: each route of the messages document once, by its projects' titles, with
  its state; a removed project by its ID, a doubled rule once", "a route's state is the route module's for its first
  rule, with the project that lacks the messages service by its title", "routes while the messages document loads or cannot
  be read: unknown, never none", "N1 for routes: every route once, exactly the distinct pairs of projects the rules
  name, each in its projects' lists"
- in `test/connections-page.test.ts`: "while messages are off or the routes can't be checked, one sentence says so once
  above the picture, with the Messages tab", "inactive-safe: while the job is not here, one sentence of its phase says so
  above the picture, with routes or none, messages on or off, and every route has the phase's word", "N13: while
  the part still applies a change of the Messages settings, one sentence says so above the picture, where a route waits
  for it; while a read is only out, the page's head says it", "L25 for the page: every sentence above the picture and
  every row of the card in the middle that leads to a tab names that tab; a press on the project's account puts it in
  the middle", "a route's pill in the sheet stands before its switch, so no word of it moves the switch: the list draws it,
  the sheet none itself"
- in `test/sb-messages-view.test.ts`: "where the job is on the Connections tab: no Connections file reads activeIn or
  the job's status, jobHere is not exported and used only in its home, the Connections files go by phaseView, and
  in sb-phase.ts only phaseOf and jobHere read activeIn", "one state per route in both tabs: the
  Messages checklist and tile count a route as working exactly when Connections shows it Working, a project without the
  messages service included", "the check of where the job is on the Connections tab fails on each planted violation,
  however it is written"
- in `test/route-module.test.ts`: "one state per route on every surface: for any document, job status, listener, notes
  and Agent Vault document, the Messages checklist and tile, the Connections page and its sheet show each route with the
  route module's word and tone and count the same routes"

### N14

The rows *May message* and *Schedules set by agents* of the project's sheet offer what Switchboard's project sheet did,
from the page's model and their own reads: the projects a project may message are every other listed project with a root
path, then those it has a route to that have none or that Paseo no longer lists (only to remove), then the project
itself, each with a switch that is on while its route is set, with why it doesn't work under its
name, or, where there is no reason to say, the route's pill (none while it works, L17); no route can be added while the list of rules is full, or while Paseo's providers are read, cannot be read
or offer none, and a route set can always be removed.
A switch says neither more nor less than the daemon allows: it is on exactly where the settings allow the route. A route
the daemon refuses whatever else changes, since its project is no longer listed or has no root path, or since it has two
rules or an incomplete one, has no switch, which would show it as on, but *Remove* and the reason (`SheetView.refused`).
The closed rows never say that something is on while the daemon refuses it all (`messagesSays`, `schedulesSays`): *May
message* counts the routes that don't work, and *Schedules set by agents* says *On* only while messages are on, the
project has a root path, the job is done (`phaseView`) and something complete is approved. What of it is missing it says
instead, and the opened row says why, for the job with *Open in Messages* (`SheetView.schedulesHeld`).
A route's opened row holds its agent and the options Paseo offers (a value it no longer offers kept as its own option),
locked with one sentence while the route has two rules; under the switch for schedules set by agents stand what is
approved for them, their limits (each kept only as a whole number within its range) and the project's agent schedules
(with *Delete…*); what its agents are told opens as the last row of *May message*; a project without the messages service
gets one sentence above *Add the Service*, and why it can't be added while Agent Vault's catalog is read or can't be
read, or wherever its write, tried on the document as read with the catalog and its hosts (`addSingleService`, A8),
refuses it: the catalog does not list the service, it shares a host with a service the project uses (named by the
services, never the host), the project's list holds `MAX_ENTRIES` (50) entries, its own or the defaults it follows, or
the record of projects with their own list is full.
The button says it before it is pressed in the words of the write's toast (`addServiceWorded`), and these name no
control the sheet does not have: a way on that needs one names the Agent Vault tab.
Switching a route off asks first, and names what goes with it, where switching it on again would not bring it back as it
was: with an agent other than the usual one, with *Archive when done*, with a second rule, or while Paseo's providers are
not known (`tickPress` in `client/connections-sheet-view.ts`). Switching off messages within the project removes a route
too, and asks the same. Nothing is written before the answer, and the question goes with its route (`askedAbout`), but not
because Paseo's providers were read meanwhile and nothing would be lost any more: it closes only by an answer.
The question before a schedule is deleted goes once Paseo's list, read, holds the schedule no more, never because that
list can't be read.
The question stands in the sheet's place, and the sheet comes back with its rows as they were.
Where something is added, the control says why before it is pressed when the write would refuse it: the list of rules,
the approvals' cap (`MAX_APPROVED`) and the record of projects (`canAddProject`) for messages within the project and for
rules for schedules set by agents.
A project that neither the page's project list nor Paseo's lists (`listsRpc`) hold (never while that list is not read,
and a list read before kept while it is read again; the empty ID a document may hold too, named in words) stands under
*Removed projects* below the page's list of projects, and has a dialog of its own (`ProjectLeft`), which shows only what
is left of it, in Switchboard's summary (the projects it may message and receives from, its switch within it, its schedules set by agents
with how many Paseo lists of its cap), with *Remove Its Settings*, which waits while Paseo's lists, read again when the
dialog opens (never an answer from before shown while they are read again, or kept after a read that failed), list the
project again, list its agent schedules or can't be read. That Paseo no longer lists it the dialog says only while that
is so, and *Removing…* only while its settings are removed, not while one of its schedules is deleted.
What agents are told is shown with every address in fixed words (`withoutAddresses`); where they are told nothing, the
sentence names the server's reason (C-3).
The sheet finds its switches' routes, its routes' rules and Paseo's providers, models and modes through maps made once per
view (`providerIndex`), and the lines of the removed projects find their rules and titles through one index made for
all of them (`removedLines`, which the page calls once), never by a walk over the projects, the rules or Paseo's lists
per item, so their work is linear in Paseo's lists, which have no cap; where an ID comes twice, the first counts, as a
walk would find it.
Names and fixed words only (N2).

**Test:**

- "the projects a project may message: every other project with a root path, ticked while the route is set with its
  pill, and those it has a route to that Paseo no longer lists, only to untick"
- "N14: unticking a route asks first and names what goes with it when ticking it again would not bring it back: its own
  agent, archive when done, a second rule"
- "N14: the sheet writes nothing before its question about a route with settings of its own is answered: Cancel leaves
  the route as it is, Remove Route takes that one alone", "N14: switching off messages within the project asks first
  too, where its route has settings of its own", "N14: the question about a route goes with the route, and never comes
  up by itself once the route is set again", "the question about a schedule goes once Paseo's list, read, holds the
  schedule no more, and stays while that list can't be read or tells nothing" (the sheet run from its source, `mounted`
  in `test/source-code.ts`)
- in `test/connections-page.test.ts`: "the question before a route is removed stays until it is answered, also where
  nothing goes with the route any more: Paseo's lists read meanwhile say that it has the usual agent"
- "no route can be added while the list of rules is full, Paseo's providers are read or can't be, or none is offered;
  one set can still be unticked"
- "a project without the messages service: one sentence above Add the Service, and why it can't be added while the
  catalog is read, can't be read or does not list it; none with it, through a bundle, without a service chosen or while
  the Agent Vault settings are not known"
- "N14: Add the Service says why before it is pressed wherever its write would refuse: a list of 50 entries, the
  project's own or the defaults it follows, and a clash with a service it uses, named without its host"
- "N14: Add the Service before it is pressed says what its write does on the document as read: why it can't wherever the
  write refuses, in the words of its toast and never with a host, and where it says nothing the write adds the service"
- "N14: Add the Service's refusals name no control the sheet does not have: a way on that needs another control names
  the Agent Vault tab"
- "N14: a route's switch is on exactly where the settings allow the route and an agent can be started there, as the
  daemon decides it; a route it always refuses has the reason and Remove instead", "the closed rows of the project's sheet
  say whom its agents may message and what doesn't work, and what schedules they may set up: never that something is on
  while the daemon refuses it all", "N14: the opened row of the project's schedules says why the daemon takes none now,
  whatever its rules say: no root path, or the job not done, with the way to the Messages tab"
  (`test/connections.sheet.test.ts`)
- "the project's sheet can do in every state all that the sheet of the Connections page could: the same controls, each
  usable alike and with the same change, and says all it said" (`test/project-messages.test.ts`: every control and
  sentence of the sheet the Connections page had before, over generated states), "the dialog of a removed project says
  Removing… only while its settings are removed, not while one of its schedules is deleted", "the dialog of a removed
  project never says that Paseo no longer lists it once Paseo's list holds it again"
- "what is left of a project Paseo no longer lists has a dialog of its own; once Paseo lists the project again its sheet
  stands there instead", "the question before a route or a schedule goes stands in the sheet's place, and the sheet comes
  back as it was", "the rows May message and Schedules set by agents read what only they show while they are open, and
  each has the note of its own write that failed" (`test/project-sheet.test.ts`)
- "caps where something is added: the control says why before it is pressed, as the write would refuse it"
- "Details: each route out with its agent and the options Paseo offers (a value it no longer offers kept), locked while
  doubled; within the project; the rules for agent schedules"
- "its agent schedules with Delete, what keeps them from showing, and what its agents are told"
- "what agents are told shows no address: the address for agents, or the listen address and port, in fixed words"
- "removed projects (Switchboard's projects test): an ID with settings left that Paseo's project list, read, does not
  hold; none while that list is not read; Remove waits while the project has agent schedules or they are not read"
- "what is left of a removed project, as Switchboard's summary said it (its projects test)"
- "a limit typed into its field is kept only as a whole number within its range"
- "N2 for the sheet: no address, port, token or folder path of any document or read reaches what the sheet shows, for
  any project of any host"
- "N14: the sheet is made in linear time: each list alone from 1000 to 100000, Paseo's projects, providers and models,
  and the routes out, the approvals, the records by project and the catalog from their caps to a hundred times past
  them, and the lists a lookup joins together from 300 to 30000" and "N14: the lines of the removed projects are made in
  linear time: 1000 and 100000 projects, the rules each from a removed project and the records by project full of
  removed ones from their caps to a hundred times past them, and all three together from 300 to 30000"
  (`linearOnLongList` in `test/linear-cost.ts`)
- "N14: the sheet's ticks, routes, agents and labels, and the removed projects' lines, are what a walk over the
  projects, the rules and Paseo's lists finds, the first where one comes twice, in their order"

### N15

Inactive-safe: while the job is not here (`phaseView`'s `settingsWritable`, N13), the page offers no *Change…* at *Can
message* and the sheet's two rows offer no change, saying so in the phase's one sentence above locked controls (`lockedText`) with a jump to the
Messages tab; every write refuses then too (RW1), and the refusal is said in the same words (`phaseWorded`).
While messages are off, the sheet says that and changes stay possible.
While a write of these rows runs, every control of them that writes is locked (`useDialogWrite`, D4), also in a sheet
opened meanwhile (`useProjectWriting`, B51), and the sheet can still be closed: the write goes on; a refused or failed
write is said in one toast and at the project's row in *Boxes*, and changes nothing.

**Test:**

- "inactive-safe: while the job is not here, the sheet says so in its phase's one sentence and offers no change; while
  messages are off it says that, and changes stay possible"
- "D4: while a write of the sheet runs, and while the job is turned off, every control of the sheet that writes is
  locked", "N15: the sheet can always be closed: Done, its dialog's own
  close and Cancel of each question take no lock, also while a write runs" (`test/connections.sheet.test.ts`)

### N16

Paseo's value forms are read and written in one module, `shared/paseo-values.ts`: a model reference is split at its
first slash, the provider before it and the whole rest as the model ID (which may hold slashes itself, as OpenCode, Pi,
OMP and OpenRouter give them), and joined as `provider/model`; no other file of the app, the shared code or the
Switchboard part splits, searches or cuts a text at a slash or joins two values with one, but the listed slashes that
are no model reference (a root path, a cron step, two React keys).
So two approvals for schedules set by agents, and the agent within the project, show their own model: by its label where
Paseo's lists hold it, else by its full ID.
A point in time Paseo gives (a schedule's `nextRunAt` and last run, an agent's creation and archive, the last run a
silent answer keeps) is read as an instant, with `Z` or with an offset, by `paseoTime` only: no other file of the app,
the shared code or the Switchboard part reads one with `Date.parse` or `new Date`.
It is shown only through the client's clock in the reader's zone (`dayClock`, `client/clock.ts`) or as a span ("3 h
ago"); one that cannot be read shows no time (the sheet) or "not known" (Scheduled runs, the next and the last run),
never its text or a number made of it.
An agent schedule's end in the sheet, the plugin's own instant from the schedule's mark, is shown the same way, beside
its next run: through `dayClock` in the reader's zone, never cut from its text; one that cannot be read shows no end.

**Test:**

- "approvals and the agent within the project whose model ID holds one or two slashes keep the whole ID: each shows its
  own model, by Paseo's label where it lists one"
- "an agent schedule's next run is read as an instant: written with Z or with an offset, the same instant shows the same
  time; one that cannot be read shows none" (`test/connections.sheet.test.ts`)
- "an agent schedule's end shows in the reader's zone, like its next run beside it: the day after in a zone east of UTC,
  the day before in one west of it; an end that cannot be read shows none" (`test/connections.sheet.test.ts`)
- "a model reference is split at its first slash: the provider, then the whole rest as the model ID, with one or two
  slashes in it"
- "a point in time Paseo gives is read as an instant, with Z or with an offset; one that cannot be read is null, never
  text"
- "a date and clock time in the reader's zone: the same instant with Z or with an offset reads the same, at the local
  hour and day"
- "N16: no file but shared/paseo-values.ts splits or joins a model reference: no split, search or cut at a slash and no
  `${a}/${b}` in the app, the shared code and the Switchboard part, but the listed slashes that are no model reference"
  (source check, `test/paseo-values.tree.test.ts`), with its own test "N16: the model reference check finds a split, a search
  and a cut at a slash and a join, in every form, and none in the module"
- "a row's last run at a time Paseo gives with an offset reads as the same instant; one that cannot be read is not
  known, never a number" (`test/sb-runs-view.test.ts`), and the source check "N16: no file but shared/paseo-values.ts
  reads a point in time Paseo gives: no Date.parse or new Date of a schedule's or an agent's time in the app, the shared
  code and the Switchboard part" with its own test "N16: the time check finds a Paseo time read by Date.parse or new
  Date, directly or through a function's parameter, and leaves the plugin's own times and the module"
  (`test/paseo-values.tree.test.ts`)

### N17

What the page reads from outside beside its view is read in linear work too: the agent's options
(`agentOptions`) and a provider's default agent (`defaultAgent`, `client/connections-sheet-view.ts`) in Paseo's
providers, models and modes, which have no cap, and the page's projects (`tabProjectsOf`, `client/tab-projects.ts`) in
Paseo's projects and its two groupings of them, which have no cap: each is one pass over its lists or a lookup in a map
made once, never a walk per item.

**Test:**

- "N17: the agent's options, a provider's default agent and the tab's projects are made in linear time: 1000 and 100000
  providers, models or modes, and 1000, 10000 and 100000 of Paseo's projects"
  (`test/connections.sheet.test.ts`, `linearOnLongList` in `test/linear-cost.ts`)

### N18

A change of one connection on the page (a service or a bundle a project uses, the account it runs with, a project it may
message) is decided in one pure place, `deciding` in `client/connections-change.ts`, whoever asks: a cross beside a row,
a switch in the choice of projects, *Undo*. It gives what the change does and did, what goes with it, what agents at
work lose (`stillAssigned`, as the plugin decides it) and its write, or the one sentence why it can't be made: found by
trying the write itself, so nothing is offered that the write then refuses. The writes are the sheet's own
(`changeProjectServices`, `setProjectAccount`, `setRoute`, `removeRoute`, `setSameProject`), applied to the document as
saved by then; a bundle falls apart only where one of its services is taken away. Where another window saved first, what
is taken away is taken only if no more goes with it than was said and asked by: a route whose rules are others by then, or
a service that was not named, is refused in one sentence, nothing is written, and the next press asks. Where the part
stands as the change just made it when it is made again, it is made and nothing more is written: its save took and only
the answer was lost, or another window did the same. Which of the two can't be told, so *Undo* stays, back to what was
before: a route's agent and archiving would be lost otherwise.

*Undo* (`tracked` in `client/connections-undo.ts`) puts the one part the change wrote back exactly as it was on the
document that was saved: the list as stored or that there was none, the account with its order, every rule of the route
with its agent, its archiving and its place. It writes only where that part is still as the change left it, what it
falls back to (the defaults, the active account) is the same and the accounts it names are still listed; otherwise it
says so and writes nothing. Where the part is back already, as after a save whose answer was lost, it is undone and
nothing is written.

`useChanging` (`client/connections-changing.tsx`) makes one change at a time, at once, and says in one line of the page
what became of it, with *Undo*, until the next change is made or until it is dismissed: a choice that opens, a question
that is kept or a change that fails leaves it, and only what is under way or failed stands in its place meanwhile. While
a change is under way no cross and no switch takes a press. It asks first where agents at work would
lose a service, also when how many work can't be found, and where a route has an agent of its own, archives or was made
within a project with either; *Undo* asks by the same rule. What an answer comes late for is decided anew by the settings
as they are then: a question, also one before *Undo* or after a save that failed, closes by itself once its change can't be
made any more or takes nothing from anyone. A write that fails leaves the page as it was, with the reason in that line; one that fails after the
page is gone is said at the project's row in Boxes (B51).

**Tests:**

- in `test/connections-change.test.ts`: "each change does what it says: made on the documents, the connection is there
  or gone, and what it names is lost", "N18: a change and its Undo give exactly the documents from before: bundles,
  single services, accounts with their order, and routes with their own agent and archive", "N18: Undo after changes
  elsewhere keeps them, and where the same part was changed again it writes nothing and says so", "N18: Undo says so and
  writes nothing where what it would fall back to is another by now", "Undo puts back what stood right before the write
  that was saved: another window's change in between stays", "a bundle taken away never takes a service that was not
  named: where another window gave one first, it is refused", "the choice shows each project once, its switch on exactly
  where the connection is, and says why one is locked", "N2 for a change: its sentences and its choice name projects,
  services and accounts only, never an address or a path", "the choice of projects grows as they do: 100 and 1000
  projects, each with a list of its own"
- the page's way to change, run with real documents, in `test/connections-changing.test.ts`: "a cross takes the
  connection away at once, the page says what happened, and Undo there gives exactly the settings from before", "where
  agents at work would lose a service it asks first, by how many there are, and writes only once confirmed; where none
  are it doesn't ask", "a route with an agent of its own or archiving asks first and names them; kept, the focus goes
  back to its row", "a write that fails leaves the page as it was and names the reason there; an Undo that was not saved
  can be pressed again", "Undo writes nothing where another window changed the same since, and says so", "one change at a
  time, and a double click never takes the row that comes under it", "what went or changed elsewhere while the agents
  were counted, or while the question stood, is decided anew", "the choice gives and takes by one switch a project and
  says there what became of it; its question stands in its place and gives way to it again", "what another window gave
  right before the save is never taken without the question: nothing is written, the page says so, and the next press
  asks", "what the last change did stays said, with its Undo, until the next change is made or it is closed: not when a
  choice opens, a question is asked and kept, or a change fails", "a choice opened while a change is under way says so and
  takes no press until it is over", "a question whose change was not saved still closes by itself once another window took
  the connection away", "the question before an Undo closes by itself where the Undo can't be made any more, or takes
  nothing any more", "an Undo that was saved while its answer was lost says it is undone", "a change that was
  saved while its answer was lost says it is made, and is written once", "the question and the choice close while the change is still being saved, and the page then says what became of it", "closing the choice gives the
  focus back to the Change… that opened it"
- in `test/connections-page.test.ts`: "after a change the focus goes to the row of its connection, else to the row that
  took the place of the cut one, else to the card", "the Change… that opens the choice of projects is what the focus goes
  back to, never one that opens a sheet"

What the page draws (`client/connections-page.tsx`, `client/connections-picks.tsx`, `client/connections-picture.tsx`)
has no automated test beyond source checks: N5, N7, N12, a line of its list and the route reads with their pace. That
the card in the middle stays where it is when another thing is chosen, that nothing overlaps and no name is cut on a
phone and on wide screens, that the curves meet their rows and their card also after a scroll, at another width and in
another theme, that a press goes through the frame to what lies under it and the keyboard never stops there, and that
everything can be done with the keyboard alone, on a phone too, are checked only in the app.
