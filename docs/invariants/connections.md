# Connections

Code: `client/connections-model.ts`, `client/connections-list.ts`, `client/connections-state.ts`, `client/connections-map.ts`, `client/connections-layout.ts`, `client/connections-choice.ts`, `client/connections-sheet-view.ts`, `client/connections-sheet.tsx`, `client/connections-sheet-reads.ts`,
`client/sb-routes.ts`, `client/sb-route-reads.ts`, `shared/switchboard/settings.ts`, `shared/paseo-values.ts`

The *Connections* tab shows what each project of the host uses: its box, its Claude account and its Agent Vault
services, and its routes (which projects its agents may message, and which may message it). While the job of messages
is here, a project's sheet *Change…* changes its routes, its messages within it, its rules for schedules set by agents
and, with *Add the Service*, its service list (RW1, RW2, A8; the sheet's view `sheetView` in
`client/connections-sheet-view.ts`, tested in `test/connections.sheet.test.ts`, the writes in
`test/sb-route-writes.test.ts`); everything else it shows is changed in its own tab. Beside that it reads
what the client already has: Paseo's project list, the box list through the Boxes tab's query (`useBoxList` in
`client/box-list.ts`, one key and one pace for both tabs), the three settings documents of this plugin (Agent Vault,
Claude accounts, messages), each as its values, still loading, or not readable, and the two reads of a route's state
with the Messages tab's keys (`usePairNotes`, `useListenerStatus` in `client/sb-route-reads.ts`, their one home), read
as often as the box list. A route's state is decided and worded in one place for both tabs, the route module (`routes`,
`ROUTE_TEXTS`, `ROUTE_WORDS` in `client/sb-routes.ts`), which takes every input itself; a project's box, its dot and
word, comes from the box module (`boxStates` in `client/box-state.ts`), as the Boxes tab's rows do (N3, in
`test/box-state.test.ts`); where the job is, and every sentence and pill about it, comes from the one table
(`phaseView` in `client/sb-phase.ts`) alone, given
the part's status (`job.status`), which the tab reads with the other tabs' key (`useJobStatus` in
`client/sb-job-reads.ts`) and never reads a field of (MT6). The model
(`client/connections-model.ts`) holds the projects sorted by title, the accounts in the settings' order and the
entries in use, with no tiles, search or opened rows of its own, so another view can be made of the same data; its
module also has the one function that indexes projects by account and by service (`projectIndex`), which each view
makes its index with; the list (`client/connections-list.ts`) adds the tiles, the search, the opened rows and the
sections; the map (`client/connections-map.ts`) adds the three columns of nodes, the lines between them, the
selection and the card below, and where each line runs; the widths of the columns and the map's shapes are in
`client/connections-layout.ts`. Whether the tab shows the list or the map is this device's own choice
(`client/connections-choice.ts`, kept in the device settings of `client/nav.tsx`). Property tests of the model in
`test/connections.model.test.ts`, of the list in `test/connections.list.test.ts`, of the map in
`test/connections.map.test.ts`, over generated hosts from `test/connections.fixtures.ts` with an address, a
token-like value or a path in every field of the settings and the box list that is not a name; the widths in
`test/connections.layout.test.ts`; the choice in `test/connections.choice.test.ts`.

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

**Test:**

- "N1: the model has every project of the host once, sorted by title, and counts what it lists", plus "the model while a
  settings document loads or cannot be read: unknown, never none"
- In `test/known.test.ts`: "a settings document as Paseo hands it: loading while it loads; an error, values that do not
  match or no values cannot be read" and the type test "N1: a document's or a read's value is reached only after the
  check that it was read: still read or not readable has none"
- "N1: the model is made in linear time: 5000 and 50000 projects, and 20 projects with 50 and 2000 services each, grown
  past their caps, every second one shared by all, each list given twice, each project with an account of its own out of
  20, each with a token date"

### N2

Names only: no string of the model, of the list in any order with every row opened, or of the map with any node
selected, holds an address (Infisical, proxy, gateway, Git, preview, the listener's address and port, the address for
agents), a token-like value, a project folder or a credential file path; of the listener's answer only its state is
used, and a route's note is the fixed text the server sends.

**Test:**

- "N2: names only: no string of the model holds an address, a token-like value or a path of the settings or the box
  list"
- "N2: names only: no string of the list holds an address, a token-like value or a path of the settings or the box list"
- "N2: names only: no string of the map, with any node selected, holds an address, a token-like value or a path of the
  settings or the box list"
- "N2 for routes: no address, port or token of the messages document or the listener reaches the list, in any order with
  every row opened"

### N3

A box has one state, decided by the box module (`boxStates` in `client/box-state.ts`) and nowhere else: a project's
Boxes row and its node on the Connections map show the same dot and word (the state word with its dot, or the hint
without a dot).
While the list loads the box is being read on both tabs (no state line in Boxes, whose top line says the list is read;
"Checking…" on the map); when the list could not be read, or the host has no box overview, no project has a box on
either tab, and the model tells the two apart.
An action either tab sent that the list does not show yet makes the box busy on both: the actions sent are the box
list's (`boxSent` in `client/box-list.ts`, one store for the app, by host), not the Boxes tab's own; a box of the
same name on another host is not busy for it.
The Connections model takes the box from the module, not from the Boxes tab's view model.

**Test:**

- "N3: one state per box in both tabs: a project's Boxes row and its node on the Connections map show the same dot and
  word, also while the list loads or can't be read, and busy for an action either tab sent that the list does not show
  yet", "N3: an action sent at a box is busy on the host it was sent on only: a box of the same name on another host
  stays as its list says, and the store is the same while nothing changes" (`test/box-state.test.ts`)
- "the model's box while the list loads, without a box overview, when the call failed, and as the Boxes tab words a job
  or a folder"

### N4

By projects every project is shown once; by Claude accounts in exactly one section (its account's, else *No account*);
by services once per entry, or once under *No services*; a list whose settings are not ready shows no project.
With a search, every list shows exactly the projects the search finds (as [the
reference](../reference.md#the-connections-tab) describes it), and an empty list says why, in one sentence or in a notice.
By Claude accounts and by services the projects of each account's and each entry's section are found through one index
(`projectIndex` in `client/connections-model.ts`, N10), made of the projects the search finds, never by a walk over the
projects per account or entry (*No account* and *No services* are one pass over them each), so the list's work grows
linearly with the projects in each of its four orders: from 100 to 1000 projects with 50 services each, none shared,
and from 1000 to 10000 without services, each with five routes past their cap.

**Test:**

- "N4: every project is shown once by projects, in exactly one section by Claude accounts, and by services once per
  entry or once under No services"
- "N4: with a search, every list shows exactly the projects whose title holds it, ignoring case and spaces around it"
- "N4: by Claude accounts and by services every section holds exactly the projects a walk over the projects finds for
  it, in the list's order, for any host and search"
- "N4: the list of a model is made in linear time: 100 and 1000 projects with 50 services each, none shared, and 1000
  and 10000 without services, with five routes per project grown past their cap, in each of its four orders, with and
  without a search, and with every row opened"

### N5

The tiles show the model's counts, and they equal what the lists show: the rows by projects, the account sections, the
entry sections; each section's count is the number of its rows.

**Test:**

- "N5: the counts in the tiles are the model's and equal what the lists show"

### N6

An account's mark (its initial on a colour) is picked by its position in the settings, so it is the same in every list,
and its display name is always written beside it, so colour is never the only signal.
In every Paseo theme the letter reads at 4.5:1 or more on its fill and the fill stands out at 3:1 or more.

**Test:**

- "N6: an account's mark is placed by its position in the settings, the same in every list; its name is always written
  beside it"
- in `test/visuals.test.ts`: "an account's mark: in every Paseo theme its letter reads at 4.5:1 or more on its fill, and
  the fill stands out from the page and a card at 3:1 or more", "an account's mark: each of the first six accounts has a
  colour of its own, then the colours repeat"

### N7

The tab reads, and writes only from its sheet, and which view this device shows.
Across the whole local import graph of its screen, however deep: no daemon code; no request but the box list
(`useRpc(boxesRpc)` and its query, only in `client/box-list.ts`; Paseo's `ProjectIcon` loads a project's icon through
Paseo's own cache, which is Paseo's read, not a plugin request), the two reads of a route's state
(`useRpc(pairNotesRpc)`, `useRpc(listenerStatusRpc)` and their queries, only in `client/sb-route-reads.ts`, called by
the screen once each with the box list's pace), the part's status (`useRpc(jobStatusRpc)` and its query, only
in `client/sb-job-reads.ts`, with the other tabs' key, read by the screen and the sheet only through `phaseView`,
MT6) and the sheet's (`listsRpc`, read only while the job is here, and while a sheet is open `agentSchedulesRpc`,
`instructionsRpc` and `deleteAgentScheduleRpc`, with their queries, only in
`client/connections-sheet-reads.ts`, which alone reloads, once and only the agent schedules' key, after a delete, read
from its parsed code, and reads Paseo's lists again when the sheet opens; and `catalogRpc` with its query, only in
`client/service-list.ts`, with the settings tabs' key), no other RPC hook, query, mutation, `fetch`,
socket or link; no settings document but this plugin's Agent Vault, Claude account and messages settings and its device
settings; no settings write anywhere in the graph (`useSettingsUpdater`, `updateDocument`, `resetDocument`,
`resetAndSay`, also under another name, and `.save`, `.reset`, `.reload` however they are reached, read by `writesIn` in
`test/source-code.ts`) but inside `useSettingsUpdater` and `useDeviceSetting` in `client/settings-store.ts`,
`updateDocument`, `resetDocument` and `resetAndSay` in `client/settings-update.ts` (the updater's write and the reset,
D4), `useSheetWrites` in `client/connections-sheet.tsx` (the sheet's one writer of the messages document and the Agent
Vault settings), and `useDeviceSetting` only for `connectionsView` (N12); no other connections module reloads or
refetches anything, or sends an action.
What the sheet writes, read from its parsed code: each write's change is `(doc) => f(doc, …)` with `f` one of
`setRoute`, `removeRoute`, `setRouteDetails`, `setSameProject`, `setAgentScheduleRules`, `withoutProject` (from
`shared/switchboard/settings.ts`) or `addSingleService` (from `shared/assignment.ts`), given the sheet's own project
(`id`, bound only from `projectId` and handed to its pieces only as itself) and, for a route, the project the tick or
the route goes to; its writes are never handed on under another name, the reads' delete is used only as its one
writer's, and its two updaters are used only in its one `updateChanged` with the change it was given.
The checks are shown to fail on a screen that adds a request through another module's hook, on a write in a helper of
another module the screen imports, on a writer imported or exported under another name, on a second writing hook in
`client/settings-store.ts`, on a request, a reload (of another key, a second one, or one under another name such as
`resetQueries` or `.refetch`) or a write of the sheet outside its one place, and on each planted write of something else
from the sheet (another function, another project's route or entry, another `id`, the delete beside the writer).

**Test:**

- "N7: the Connections tab reads, and writes only from its sheet: no module it imports, however deep, sends a request
  but the box list's, the routes' and the sheet's, reads another settings document, opens a link, writes elsewhere or is
  daemon code"
- "N7: the read-only check fails on a screen that adds a request through another module's hook"
- "N7: the read-only check fails on a settings write anywhere in the tab's graph, not only in its own modules"
- "N7, N12: the tab's one write is which view it shows, on this device: one hook reads the device settings and changes
  only that value"
- "the tabs and the overview read the box list through one hook: one query, one key, one pace, one answer"
  (`test/client.tree.test.ts`)
- "the screen reads the messages document and a route's two reads with the Messages tab's keys, as often as it reads the
  box list"
- in `test/connections.sheet.test.ts`: "N7: the sheet writes only the project's routes, messages within it, its rules
  for agent schedules and Add the Service, each through its named function, from its one writer", "N7: the check of the
  sheet's writes fails on each planted write of something else, however it is written"

### N8

By projects every row has the same columns: a box, an account and a services part exactly when the list names that
column (each is left out without its data or when its source cannot be read, and kept while loading); More's box is the
row's.
The header line and every row take their widths from one function of the type scale, the tab's measured width and the
columns the list shows (`columns` in `client/connections-layout.ts`, a set for the wide layout, from the scale alone,
and one for the compact layout, worked out once per drawing and handed down with the tab's look; nothing else works out
a compact width), the More / Less slot too.
The routes column (a route count after the slot of the mark of a route needing a look, `ROUTE_MARK`) follows the
services: on the row's one line wide, on a line of its own compact; `wideMin` counts it where the rows show it, and
`mapWidth` a lane for each route the map draws, from the counts alone.
The map's card has a list row's padding (`MAP.card.paddingX` is `LIST_ROW.paddingX`, 16 px), like the cards below it
(`MapCardView`), so the map's column names, its card and the cards under it line up.
Every width that holds text is a function of the scale and grows with Paseo's Interface size (L10): the columns, the
title's least width, More / Less, the narrowest wide page (`wideMin`), More's label column (`moreLabel`) and the map's least width (`mapWidth`, from the counts alone, never names, its columns never
narrower than at scale 1); paddings, gaps and the phone's budget stay.
At scale 1 every width is the one before only on the 360 px phone (the tab not measured, or measured as that phone) with
every column shown; a narrow web tab gives the account all the width the others leave.
The box column fits the longest box word with its dot and the services column the longest services text; a compact row's
second line takes the tab's measured width less the row's padding and the card's edge; before the tab is measured, or
with a width of none, `COMPACT_BUDGET`, a 360 px phone less the page's padding (measured in the app), the row's padding
and the card's edge;
no width is ever below none.
On that line the shown columns stand with their gaps: box and services keep their least widths (fixed words, so the rows
line up), the account gets all the width the others leave in whole pixels (a measured tab is often fractional, and a
rounding in Yoga or the browser could push a fractional line past it), and services, the last column, takes the rest of
the line.
Where that leaves the account less than its least width (`accountLeast`: its mark, its gap and eight characters at the
scale), or the shown columns do not fit, and the services have a box or an account to stand under, the services take a
third line of their own (`servicesBelow`) and the account gets what the box leaves, cut with an ellipsis below its
least.
On a 360 px phone at its own size (base 15) a row with every column keeps two lines, from base 16 on it takes three, and
without a box column two at every size; a narrow web tab of 760 px keeps two lines at every size.
More's values stand where they stand in the Boxes tab, at every Interface size, wide and on a phone: the panel is inset
by the row's padding (`LIST_ROW.paddingX`, every tab's `ROW_PADDING`, the panel's default in Boxes), and wide its
label takes the label column every tab's More has (`moreLabel`), so the values start after it and its gap (179 px from
the card's outer edge at scale 1); stacked, the label stands above the value.
At every Interface size and wide page a jump line's value holds the fixtures' widest service chip and widest fact, and a
chip never shrinks, so its words never wrap inside it.
A value runs to the line's right end; a line that leads to another tab (every line of Connections' More) keeps only its
chevron's column there (`MORE_CHEVRON` at the scale), and is pressed as a whole (L1).
The alignment holds for the screen as written: the row's padding is `card.paddingX` and a More line's padding
`MORE_BLEED`, which its margin takes back, and neither is set by a literal.
The compact layout stacks the lines (L5).
Each section of the list (by projects, each account, *No account*, each service, *No services*, the routes) is one card,
the Boxes tab's (`AttentionCard`, radius `CARD_RADIUS`, L3), its projects lines in it divided by the card's line, each
with the padding and height of a Boxes row (`LIST_ROW`), wide and compact alike; no project has a card, an edge or a
gap of its own.
Wide, the column names are the first line of the card by projects, at the rows' padding, so each stands over its column:
Boxes has no columns to follow, and a cell that shows only the dash needs its column's name.
Compact (a phone, a narrow tab) has no header line: each value stands under its column's name in quiet words
(`Named`), as Boxes' More stacks a label over its value there.
A section folds away by its heading, as a folding section of the Boxes tab (`FoldingSection`): the heading holds an
account's mark, the title, the count pill and what follows it, and is read as the title, the count and what follows it ("Work, 2 projects, the
active account"); a folded section keeps its rows and count, and a pick shows its project in the list by projects unfolded.
A cell without a box, services or routes shows the dash (`CONNECTION_TEXTS.blank`) and is read as its word ("No box
yet", "No services", "No routes"); More shows the same dash for a box or services of none and reads the same word.

**Test:**

- "N8: by projects every row has the same columns: a box, an account and a services part exactly when the list names
  that column"
- "the columns' names: each left out without its data (no box overview, no accounts, a document that cannot be read),
  kept while loading"
- "by projects, the header line and every row take their column widths from one function of the type scale, More and
  Less too"
- "N8: on a phone with large text, a row's services take a third line where the layout says so, below its box and
  account"
- in `test/connections.layout.test.ts`, each over every Interface size (base 10 to 21): "N8: at scale 1 every width is
  today's"
- "N8: on a phone, the second line of a row (box, account, services) fits a 360 px phone, and the account gets all the
  width the others leave"
- "N8: compact, the columns follow the type scale, the tab's measured width and the columns shown: the account gets all
  the width the others leave, the services take a third line only where it is too little"
- "N8: wide, a row is one line from wideMin on, at every Interface size: its padding, a title of at least its least
  width, the columns and More"
- "N8: in both layouts the box column fits the longest box word with its dot, and the services column the longest
  services text"
- "by projects the rows are lines of their section's card, with the padding and height of a Boxes row, wide and compact
  alike"
- "N8: More's values stand where they stand in the Boxes tab, at every Interface size, wide and on a phone"
- "N8: a More line without an action runs its value to the panel's right edge; a jump line keeps only the chevron's
  column"
- "N8: at every Interface size and wide page, every jump line's value in More holds the fixtures' widest chip and widest
  fact"
- "N8: the map's least width grows with the scale and comes from the counts alone, never from names"
- "N8: the routes column holds its mark's slot and the longest routes text in both layouts, at every Interface size;
  compact it takes a line of its own, which holds it"
- in `test/connections.map.test.ts`: "N8: the map's least width comes from the counts alone: the same counts with names
  of 4 and of 60 characters give the same width, at every Interface size"
- in `test/connections.layout.test.ts`: "N8: a service chip never shrinks or wraps inside itself: its view does not
  shrink, and nothing inside it shrinks or sizes it", "N8: the chip check reads a name however it is quoted: a quoted
  flex or width inside the chip, a quoted flexShrink on it", "N8: the alignment above is the screen's own: the wide
  row's padding and a More line's padding are the named constants it reads, never a literal"
- in `test/connections.list.test.ts`: "each section of the list is one card, the Boxes tab's (AttentionCard), its
  projects lines in it, never a card of their own", "each section folds away by its heading, as a folding section of the
  Boxes tab, and a pick shows its project unfolded", "a cell without a box, services or routes shows the dash and is read
  as its word; More shows and reads the same", "compact, as on a phone, every value of a row stands under its column's
  name, as Boxes' More stacks a label over its value"

### N9

An unknown state never reads as none: while the Claude account settings load or cannot be read, nothing says there are
no accounts or that a project has none; while the Agent Vault settings do, nothing says there are no services; no box
overview (no Podman, or one that failed: the answer cannot tell them apart) or a box list that could not be read is
said in one sentence (the Boxes tab's), and so is each settings document that cannot be read, with the tab that says
why; its tile then says it cannot be read, where loading shows *…*.

**Test:**

- "N9: an unknown state never reads as none: while a document loads or cannot be read, nothing says there are no
  accounts or no services"
- plus the examples "Claude account settings still loading: Checking in the account column, no number on the tile, never
  no accounts"
- "Claude account settings that cannot be read: one sentence with where to look, the account column left out, never no
  accounts"
- "Agent Vault settings still loading: services say Checking, the tile has no number"
- "Agent Vault settings that cannot be read: one sentence with where to look, the services column left out, never no
  services"
- "the box line while the list loads, without a box overview, and when the call failed"; on the map (the settings'
  sentences stand in their columns, the box list's above the map): "N9 on the map: while a document loads or cannot be
  read, nothing says there are no accounts or no services"
- "Claude account settings still loading or not readable: the column says so, with the list's sentence and jump; never
  no account"
- "Agent Vault settings still loading or not readable: the column says so, with the list's sentence and jump; never no
  services"
- "the box dots: none without a box overview or when the list could not be read, said once above the map; kept free
  while loading"

### N10

The map's lines are exactly the model's relations, each once: a project to its account (in that account's mark slot) and
to each of its entries, always from a node of one column to one of the next.
Without a selection nothing is dimmed and no line is strong.
With one, the nodes not dimmed are exactly those related to it (a project: its account and services; an account: its
projects and their services; a service: its projects and their accounts), the strong lines exactly those between them,
and only the selected node says it is selected; a selection whose item has gone reads as none.
An account's or a service's count is the number of its lines, and its card lists those projects.
The projects of each account and service are found through one index made once per view, for each kind of key in one
pass over the projects and their entries, never by a walk over the projects per node (`projectIndex` in
`client/connections-model.ts`, which the list's sections by account and by service read too, N4), so the view's work
grows linearly with the projects: 20, 300 and 1000 projects with 50 services each, none shared, and with five routes per
project past their cap.
A project's card is the list's More (`moreView`); a column's note on a settings document that cannot be read is the
list's notice of it (`noticesOf`), and an account card's active and unused words the list's (`accountFacts`).

**Test:**

- "N10: every line is a relation of the model and every relation a line, exactly once; strong lines and undimmed nodes
  are exactly the related ones"
- "N10: the counts on the nodes and the cards are the lines they have"
- "N10: the map's projects per node come from one index: the map with it is exactly the map with a walk over the
  projects per node, for any model and selection"
- "N10: the map's view of a model is made in linear time: 20, 300 and 1000 projects with 50 services each, none shared,
  and 100 and 3000 without services, with five routes per project grown past their cap, with and without a selection"
- plus the examples "a project selected: its account and services lit, its own lines strong, the rest dimmed, and below
  the list's More of it"
- "an account selected: its projects and their services lit, with their lines; below its name, count, projects and the
  jump"
- "a service selected: its projects and their accounts lit, with their lines; below its name, count, projects and the
  jump"
- "pressing a node selects it, pressing it again clears; pressing another moves the selection"
- "a selection whose item has gone clears: nothing dimmed, nothing strong, no card"

### N11

A line runs only across and down, for any rectangles: from its source's right edge across to its owner's lane, along the
lane, and across into its target's left edge.
It leaves its source on an even row and reaches its target on an odd row nearest the node's middle (rows
`MAP.ports.step` apart, at least a strong line), so a line leaving one node and a line reaching another never share a
row, also where the rows of two columns line up; two lines that share no node never lie on each other (no piece of one
runs along a piece of the other), and lines of one node meet only on its own stub or lane.
Every account owns one lane between the accounts and the projects, every service one between the projects and the
services, near the services; the lanes of a gap are distinct, evenly apart, inside the gap a margin from the nodes, in
the order down the column or the reverse, whichever makes fewer lines cross, and never closer than `MAP.lanes.spacing`
(12 px: a corner and a stroke with room): the gap grows by that for each lane past what its least width holds
(`mapGaps`, `client/connections-layout.ts`).
A map wider than the tab is not drawn (N12).
The work of the lines is about linear in their number: the crossings that choose a gap's order are counted with the
lanes sorted across and found by binary search, exactly as many as counting pair by pair, and the screen works out where
the lines run again only when the lines, the placed nodes or the screen's density changed (it makes the map anew on
every drawing), not on every drawing: the cache compares the whole of that input, every field of every line and node, by
one structural compare of plain data, `sameData` (`shared/same-data.ts`), linear in its size, never by a list of fields;
the crossings and the lines grow linearly with the projects: 20, 300 and 1000 projects with 50 services each, and with
five routes per project past their cap.
A line is drawn as bars across and down and a rounded corner where it turns, 1.5 px faint and 2.5 px strong; on any
screen density every bar and corner lies on whole device pixels at one stroke width and joins the next flush.
The strong ones are drawn last; tested in every Paseo theme on the card colour: faint lines at least 1.15:1 and weaker
than a card's line; a service's strong line in the text colour, at least 4.5:1 on the card and against the faint ones;
an account's strong line in its mark's colour (all six), at least 3:1 on the card and 2.5:1 against the faint ones.
Only the nodes of the map now count: a node's place is its column's place plus its place in the column, one not measured
yet or no longer in the map has none, and a line without both its nodes placed is not drawn.
The lines are plain views (no SVG), behind the nodes, never pressed and hidden from screen readers; the nodes are radios
of one radio group (`role` and `aria-checked`, `accessibilityState` on native), each labelled with its kind, its name
and what it relates to ("Claude account Work: 2 projects", "Service github: 5 projects", a project by its title).

**Test:**

- "N11: every line runs only across and down: from its source's right edge, on an even row near its middle, to its
  owner's lane, along it, into its target's left edge on an odd row near its middle, for any rectangles"
- "N11: lines that share no node never lie on each other; lines of one node meet only on its own stub or lane; also
  where rows line up"
- "N11: on any screen density every piece lies on whole device pixels, at one stroke width, and joins the next flush, so
  corners show no step"
- "N11: lanes never come closer than MAP.lanes.spacing, however many accounts and services: the gaps grow with them"
- "the gaps: at least their least width, wider by a lane's spacing for each account or service beyond what fits"
- "lines leave and reach a node on rows at least a strong line apart"
- "the lanes are ordered so that fewer lines cross: here the top account's lane lies left of the other's"
- "a node's place in the map is its column's place plus its place in the column; one not measured yet, or no longer in
  the map, has none"
- "a node gone from the map does not move the lanes: they stay inside the gap of the nodes shown"
- "the lines are plain views, no SVG: bars and rounded corners along lanes, behind the nodes, never pressed and hidden
  from screen readers", and "the lines are no SVG, nor anything else in the client: no file of client/ names it, by
  text, so a comment fails too" (`test/client.tree.test.ts`)
- "L12: every client file uses only the modules and names its group's allowlist names, and none draws with SVG"
  (`test/import-allowlist.test.ts`)
- "every node is a pill that says what it is and what it relates to, and whether it is picked: one choice of the map's,
  a radio in a radio group"
- "the map's shapes: pill nodes, lines 1.5 px faint and 2.5 px strong, gaps that fit the lanes,
  dimmed nodes still readable"
- "N11: the crossings counted by sorted lanes are exactly those counted pair by pair, for any lines, rows and lanes,
  ties too"
- "N11: the lines of a map are worked out in linear time: crossings and routes at 20, 300 and 1000 projects with 50 services each, and with five routes per project grown past their cap"
- "N11: a drawing again with the same data does not work the lines out again, though the screen makes the map anew on
  every drawing"
- "N11: the lines are worked out once per change of what they read: MapLines keeps its routesOnce across drawings and
  the screen never calls routes itself"
- "N11: the lines are worked out again exactly when anything they read changed: any field of a line or a node, a node or
  a line added, removed or moved, the density; unchanged, the very lines before"
- in `test/same-data.test.ts`: "sameData: on plain data (arrays without holes, Maps with primitive keys, objects by
  their string keys) it decides as isDeepStrictEqual: arrays by length and order, Maps by size and keys, objects by all
  own keys, primitives by Object.is", "sameData: any other object (a Set, a Date, an instance of a class, one without a
  prototype, a function) is the same only as itself", "sameData: a key set to undefined differs from a missing key",
  "sameData: a Map is compared by its entries, not by itself", "sameData: its work is linear in the size of the data:
  two equal lists and Maps of 100,000 entries each, twice a map's at the schema's limits"
- in `test/visuals.test.ts`: "the map's lines: faint ones faint but there, strong ones in the text colour or an
  account's mark, clearly apart in every Paseo theme"

### N12

List or Map is chosen at the top right of the tab on a wide screen only (tabs, `aria-selected` on the web); a narrow
screen (a phone, or a tab narrower than the list's columns, `wideMin` at the Interface size) shows the list without the
switch, and a map wider than the tab (`mapLeast`: `mapWidth` of its accounts, services and drawn routes at the Interface
size) shows as the list, with "Too many to draw here; this is the list." above it (`shownView` in
`client/connections-choice.ts`; wording in [reference](../reference.md#the-map)).
The choice is kept in the device settings (scope `device`, never on the host); a document without it, or with a value it
does not know, reads as the list.
Every device setting (the view, the Overview's intro, the Boxes tab's folded sections) is written by one helper
(`useDeviceSetting`, `client/settings-store.ts`, with `withDeviceValue` in `client/nav.tsx`): it sets its own key on the
document as stored at the time of the write and keeps every other value as stored, known or not, odd or not, never
coerced to a default.
A change made while the document loads is held (several as one, each after the one before) and written once it is read,
on the document as stored then, without a word; a change that cannot be saved (the document cannot be read, or the save
fails) holds for the page and is said once in a toast.

**Test:**

- "N12: compact always shows the list, whatever was chosen; wide shows the choice"
- "N12: a map wider than the tab shows the list, and says so in one plain sentence"
- "N12: the choice is kept on this device only, and an older document (no field, a wrong value) reads as the list"
- "the switch: List or Map, wide only, at the top right of the tab; a phone shows the list"
- "the web announces what is selected: the List or Map switch sets aria-selected, as native gets accessibilityState"
- in `test/device-settings.test.ts`: "a device setting is written alone, on the document as stored: every other value,
  known or not, odd or not, stays as it was", "odd documents: a value that does not fit reads as its default but is not
  written back; an odd folded section is dropped alone", "one helper writes the device settings: every tab goes through
  it, it says once when a change cannot be saved and keeps it for the page", "a change made while the device settings
  load is held, then written once on the document as stored; only a document that cannot be read or a failed save is
  said"

### N13

Routes: the model has every route of the messages document once (two rules for one pair are one route, which does not
work), each with its state from the route module shared with the Messages tab (`routes`, by its first rule,
`client/sb-routes.ts`, Not working with the server's note where a message does not reach its receiving project, such as
one whose name Paseo lists for another project too (MT2), which needs the Agent Vault document as each tab read it, so
both check a project's messages service alike: the Messages checklist and tile count a route as working exactly when
Connections shows it Working), a project Paseo no longer lists by its ID, and each in its projects' lists (out, in,
within).
The fourth tile counts them and carries a warning mark when one does not work; each row by projects says how many it has
(with the mark's slot, empty without one); More lists them out, in and within, each with the other project, its pill and
why it does not work; the list by routes shows each once, those that do not work first; while the job is not here
(inactive-safe: with routes or none, messages on or off, the one table's sentence and every route's pill its phase's,
`phaseView`: Off and This job is off where it was turned off, Checking or Unknown while where the job is is read or
can't be read), messages are off
or a read of the Messages tab keeps the routes from being checked (the Agent Vault settings say it by their own notice,
MT2), one sentence says so once above them, the list's and the map's; while the messages document loads or cannot be
read nothing says there is no route.
Where the job is comes from `phaseView` alone: no Connections file (`connections-*`, `sb-routes.ts`,
`sb-route-reads.ts`) reads `activeIn` or the part's status (its `state`); `jobHere` is not
exported and used only in its home, however it would be used (called, handed on as a callback, kept in a variable,
through the module's namespace, indexed or destructured), and in `client/sb-phase.ts` only `phaseOf` and `jobHere`
read `activeIn`; the check fails on each planted violation, an export of
`jobHere` and an allowed read for a Connections file included.
A route's pill stands in a slot as wide as the widest of `ROUTE_WORDS`, the one pill piece of the screen; in More it is
the line's pill (at the left of its own line where the lines stack, L5), in the list by routes at the left of its own
line on a phone.
On the map a route between two projects it shows is a line from the sender's left edge to the receiver's, on its ports'
odd rows (routes out above where the account's line arrives, routes in below it, each project's ordered by the partner's
row, never by trying orders) and a lane of its own left of the projects, the shortest nearest them; a project's node is
as tall as its ports need (`projectNodeHeight`), a route within it a mark on its node, and a project with a route that
does not work the Needs a look mark, said by its label; a route's line is in its state's colour (`routeLineColor`), and
the legend names only the kinds of line drawn: a route that is off or not checked, as faint as a use, by words of its
own.
A project's ports are laid out in work that grows linearly with its routes: 500 routes out of one project (the cap,
`MAX_LIST`) against 20000, in their sorted order and the reverse; their lines at a tenth of the cap against the cap.

**Test:**

- In `test/connections.model.test.ts`: "routes: each route of the messages document once, by its projects' titles, with
  its state; a removed project by its ID, a doubled rule once", "a route's state is the route module's for its first
  rule, with the project that lacks the messages service by its title", "routes while the messages document loads or cannot
  be read: unknown, never none", "N1 for routes: every route once, exactly the distinct pairs of projects the rules
  name, each in its projects' lists"
- in `test/connections.list.test.ts`: "routes: a fourth tile counts them and marks that one needs a look; each row says
  how many routes it has", "More shows a project's routes: out and in, each with the other project and its pill, why one
  does not work, and the one within it", "while messages are off or the job is turned off: every route's pill says so,
  and one sentence above says it once, with the jump to the Messages tab", "inactive-safe: while the job is not here,
  one sentence of its phase says so above every list and the map, with routes or none, messages on or off; every route's
  pill is the phase's", "the messages document still loading or not readable: its tile, its column and More say so,
  never that there is no route", "by routes: every route once, those that need a look first, each with its two projects,
  why it does not work or what it allows, and its pill", "N2 for routes: no address, port or token of the messages
  document or the listener reaches the list, in any order with every row opened", "each kind of row is drawn by its own
  line, which takes that kind alone: a project's, a pick's and a route's", "a route's pill stands in a slot as wide as
  the widest of the route words, wherever a route stands: More's lines, the list by routes and the sheet's ticks", "the
  tiles: the fourth counts the routes and marks in the warning colour that one needs a look; on a phone two by two"
- in `test/sb-messages-view.test.ts`: "where the job is on the Connections tab: no Connections file reads activeIn or
  the job's status, jobHere is not exported and used only in its home, the Connections files go by phaseView, and
  in sb-phase.ts only phaseOf and jobHere read activeIn", "one state per route in both tabs: the
  Messages checklist and tile count a route as working exactly when Connections shows it Working, a project without the
  messages service included", "the check of where the job is on the Connections tab fails on each planted violation,
  however it is written"
- in `test/connections.map.test.ts`: "routes on the map: a line from project to project for each route between two
  projects it shows, with its ports, its lane and its state", "N13: route lines on screen: each leaves its sender's left
  edge and reaches its receiver's, on odd rows a port apart from where the account's line arrives, on a lane of its own
  between the accounts' lanes and the projects, the shortest nearest them", "N13: the ports of a project are laid out
  in linear time: 500 and 20000 routes out of one project, grown past their cap, in their sorted order and the
  reverse, and their lines at a tenth of the cap and the cap" (the view and the lines, `linearOnLongList` in
  `test/linear-cost.ts`), "the gaps with routes: the projects' gap holds the accounts' lanes and a lane per route, each
  a spacing apart, with a margin between them", "a project's node is as tall as its ports need (projectNodeHeight of the
  map's ports), the others keep their least height; a route within a project shows by its mark in its state's colour",
  "a project with a route that does not work: its map node has the Needs a look mark, and its label says so; none
  without such a route"
- in `test/route-module.test.ts`: "one state per route on every surface: for any document, job status, listener, notes
  and Agent Vault document, the Messages checklist and tile, the Connections tiles, list, More, map and sheet show each
  route with the route module's word and tone and count the same routes"
- in `test/look.test.ts`: "L5: on a phone a More line, a tile, the Claude account head and a line of the Boxes setup
  list put the pill at the left, under the text and before the action, never at the right end"

### N14

The sheet offers what Switchboard's project sheet did, from the tab's model and its own reads: the projects a project
may message are every other listed project with a root path, then those it has a route to that have none or that Paseo
no longer lists (only to untick), each ticked while its route is set with the route's pill; no route can be added while
the list of rules is full, or while Paseo's providers are read, cannot be read or offer none, and a route set can always
be unticked; Details holds each route out with its agent and the options Paseo offers (a value it no longer offers kept
as its own option), locked with one sentence while the route has two rules, messages within the project, the limits
(each kept only as a whole number within its range) and approvals for schedules set by agents, the project's agent
schedules (with Delete) and what its agents are told; a project without the messages service gets one sentence above
*Add the Service*, and why it can't be added while Agent Vault's catalog is read or can't be read, or wherever its
write, tried on the document as read with the catalog and its hosts (`addSingleService`, A8), refuses it: the catalog
does not list the service, it shares a host with a service the project uses (named by the services, never the host), the
project's list holds `MAX_ENTRIES` (50) entries, its own or the defaults it follows, or the record of projects with
their own list is full.
The button says it before it is pressed in the words of the write's toast (`addServiceWorded`), and these name no
control the sheet does not have: a way on that needs one names the Agent Vault tab.
Where something is added, the control says why before it is pressed when the write would refuse it: the list of rules,
the approvals' cap (`MAX_APPROVED`) and the record of projects (`canAddProject`) for messages within the project and for
rules for schedules set by agents.
A project that neither the tab's project list nor Paseo's lists (`listsRpc`) hold (never while that list is not read,
and a list read before kept while it is read again; the empty ID a document may hold too, named in words) stands in a
card *Removed projects* below the list by projects and below the map, and its sheet shows only what is left of it, in
Switchboard's summary (the projects it may message and receives from, its switch within it, its schedules set by agents
with how many Paseo lists of its cap), with *Remove Its Settings*, which waits while Paseo's lists, read again when the
sheet opens (never an answer from before shown while they are read again, or kept after a read that failed), list the
project again, list its agent schedules or can't be read.
What agents are told is shown with every address in fixed words (`withoutAddresses`); where they are told nothing, the
sentence names the server's reason (C-3).
The sheet finds its ticks' routes, its routes' rules and Paseo's providers, models and modes through maps made once per
view (`providerIndex`), and the lines of the removed projects find their rules and titles through one index made for
all of them (`removedLines`, which the screen calls once), never by a walk over the projects, the rules or Paseo's lists
per item, so their work is linear in Paseo's lists, which have no cap; where an ID comes twice, the first counts, as a
walk would find it.
Names and fixed words only (N2).

**Test:**

- "the projects a project may message: every other project with a root path, ticked while the route is set with its
  pill, and those it has a route to that Paseo no longer lists, only to untick"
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

Inactive-safe: while the job is not here (`phaseView`'s `settingsWritable`, N13), the tab offers no *Change…* and the
sheet offers no change, saying so in the phase's one sentence above locked controls (`lockedText`) with a jump to the
Messages tab; every write refuses then too (RW1), and the refusal is said in the same words (`phaseWorded`).
While messages are off, the sheet says that and changes stay possible.
While a write of the sheet runs, every control of the sheet that writes is locked (`useDialogWrite`, D4); a refused or
failed write is said in one toast and changes nothing.

**Test:**

- "inactive-safe: while the job is not here, the sheet says so in its phase's one sentence and offers no change; while
  messages are off it says that, and changes stay possible"
- "D4: while a write of the sheet runs, and while the job is turned off, every control of the sheet that writes is
  locked" (`test/connections.sheet.test.ts`)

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
  (source check, `test/paseo-values.test.ts`), with its own test "N16: the model reference check finds a split, a search
  and a cut at a slash and a join, in every form, and none in the module"
- "a row's last run at a time Paseo gives with an offset reads as the same instant; one that cannot be read is not
  known, never a number" (`test/sb-runs-view.test.ts`), and the source check "N16: no file but shared/paseo-values.ts
  reads a point in time Paseo gives: no Date.parse or new Date of a schedule's or an agent's time in the app, the shared
  code and the Switchboard part" with its own test "N16: the time check finds a Paseo time read by Date.parse or new
  Date, directly or through a function's parameter, and leaves the plugin's own times and the module"
  (`test/paseo-values.test.ts`)

### N17

The pieces of the tab beside its views that read lists from outside are linear in them too: the agent's options
(`agentOptions`) and a provider's default agent (`defaultAgent`, `client/connections-sheet-view.ts`) in Paseo's
providers, models and modes, which have no cap; the map's least width (`mapLeast`, `client/connections-map.ts`) in the
model's projects, services and routes; and the tab's projects (`tabProjectsOf`, `client/tab-projects.ts`) in Paseo's
projects and its two groupings of them, which have no cap: each is one pass over its lists or a lookup in a map made
once, never a walk per item.

**Test:**

- "N17: the agent's options, a provider's default agent, the map's least width and the tab's projects are made in linear
  time: 1000 and 100000 providers, models or modes, 10 and 1000 projects with the cap of services and routes, and the
  routes grown a hundred times past their cap, and 1000, 10000 and 100000 of Paseo's projects"
  (`test/connections.sheet.test.ts`, `linearOnLongList` in `test/linear-cost.ts`)

The screen (`client/connections-screen.tsx`) has no automated test beyond source checks: N7, N8, N13 (the route reads
and their pace, one line per kind of row, the route pill's slot and its place on a phone, the tiles two by two on a
phone, the project nodes' height), and that tile labels are never cut, the search spans the width on a phone, a title takes up to two lines there, every jump, under More and
in a notice, sits at the right end of its line, the tab leaves room below its last card and the search shows focus on
its round edge, that each section is one card with its projects as lines and More inside a project's line, and that the list's More and the map's card of
a project are one component. That it draws these views, that the columns line up on screen, that the map's lines meet
their nodes once laid out, that a jump opens the right tab and that it redraws at a new Interface size are checked
only by reading its source and in the app.
