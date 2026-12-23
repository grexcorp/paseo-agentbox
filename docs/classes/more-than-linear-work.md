# More than linear work on text or lists from outside, or work before their size bound

**How it is handled:**

Text and lists from outside the plugin (from Paseo, Infisical, an agent or a request) are bounded before the work, and
the work on them is linear in their size.
Text is trimmed and bounded by one module, `shared/outside-text.ts` (`trimAscii`, `withoutTrailing`, `boundText`;
OT1), never by a regex that backtracks: a source check over the shipped code and the scripts
(`test/regex-source.test.ts`, OT2) reads every regex as the compiler parses the code and fails on an alternative that
ends at `$`, does not start at `^` and has a quantifier without an upper bound, on a run of `.` directly before a run
of whitespace, on a pattern that costs more than linear time when it runs on a run of a piece it repeats
(`costProblems`, such as `/ +y/`), and on a `RegExp` built from a pattern or flags it cannot read (a substitution
counts as read only when its value is a constant of the same file).
A scheduled run's answer is read no further than `ANSWER_MAX` (`Reads.firstTurn`, SR9), and a model name from Paseo
longer than `MODEL_TEXT_MAX` is no model before anything reads it (`modelOfAgent`, C10).
In the Switchboard part, the texts from outside are bounded before any work: a request body by `BODY_CAP` before it is
parsed, a text and a prompt by `TEXT_CAP`, a cron expression and an expiry by their limits before a regex reads them,
the part's own files by their size before they are read, and read no further than that bound and one
byte, so a file that grows after the check is refused, not read whole (`readPrivateFile` in
`server/switchboard/private-file.ts`).
The part looks an item up in Paseo's lists, which have no cap, through a map made once by one helper (`firstBy` in
`shared/first-by.ts`), never by a walk per item: the pair rule check (`pairNotes`), the threads screen
(`readThreads`), the agent instructions (`instructionsFor`) and the schedule list (`readScheduleList`) (SN7, SN8); the
agent instructions decide each rule through one index of the rules (`PairIndex`), never `pairRule` over all rules per
rule (SN8).
The Connections map counts its lines' crossings with its lanes sorted across once and found by binary search, so the
work is about (lines + lanes) x log(lanes) (`crossings` in `client/connections-map.ts`), and works out where its lines
run again only when what that reads changed, not on every drawing, as the screen makes the map anew on each
(`routesOnce` in `client/connections-map.ts`, each kept across drawings in `MapLines`,
`client/connections-screen.tsx`): its cache compares the whole input, every field of every line and node, by one
structural compare of plain data, linear in its size (`sameData` in `shared/same-data.ts`, which the Switchboard part
compares its rules and thread records with too), never by a list of fields written next to the work, which drifts from
what the work reads (N11).
The Connections tab finds the projects of each account and service through one index made once per view, for each kind
of key in one pass over the projects and their entries, never by a walk over the projects per node or section
(`projectIndex` in `client/connections-model.ts`, which the map's `mapView` and the list's sections by account and by
service in `connectionsView` read; N10, N4).
Every view over lists from outside stands in a cost test (`linearOnLongList` in `test/linear-cost.ts`); a new view
comes with its cost test.
A cost test makes the view at two or more sizes of its lists, the largest at least ten times the smallest and past the
schema's cap where the view does not hold that cap itself (a list without a cap far past any real host), and fails when
its time grows more than `(N/n) ** 1.5` from the smallest size `n` to a size `N`: at ten times the items linear work
takes about 10 times as long, n log n about 13 and quadratic about 100, and the bound, about 32, lies between linear and
quadratic by the same factor. Each time is the work per run, after the garbage is collected and one run untimed (V8
drops a loop's compiled code at a full collection, so the first run after one is slow), repeated until the timed stretch
reaches the precision (`PRECISION_MS`, at least 40 ms); the smallest size is timed again after each larger one and
counts at its best, and a size over its bound is timed again, up to three times. A time is the clock's while the thread
holds its core, never more than its CPU time and the CPU clock's grain, so the time a busy neighbour holds the core is
not counted. A larger size is stopped at a deadline of work, about twice its bound, so code slower than quadratic fails
in seconds; a stop counts only once the thread's CPU time reached the deadline, else the run starts again, the garbage
collected and one run untimed first. Growth does not see a constant factor (a walk over a capped list per item stays
linear in the long list), so the largest size is also held to a fixed ceiling, set for each check: ten times the time
its work took there when it was set, rounded up to one significant digit, at least 10 ms (`ceilingMs` of its `Sizes`).
Two checks keep a budget per size instead (`underOnLongList`, `overBudget`): B10, where a walk per row with a cheap step
stays within the growth bound against a row's work of some microseconds, and the regex check of OT2 (`costProblems`),
which timed by growth would take minutes. The Switchboard part's views that read one long list against a capped one
compare the work with one pass over the long list (`costsOnePassMore`, SN8), which sees a constant factor itself, so
they have no ceiling.
A cost test runs with no other test file beside it: `npm test` runs every
file that imports `test/linear-cost.ts` alone, after the others (`scripts/test-run.mjs`), as a neighbour that builds a
whole TypeScript program slows the work it times even in CPU time (shared cache and memory).
The Connections model, list and map stand in one (N1, N4, N10, N11); the model makes the accounts' cards once, not
per project (`claudeProjectViews` in `client/boxes-view.ts`); the views that do not yet are open below.
The Boxes tab finds a project's box, a row's group and a row's job through a map made once per view (`boxesForProjects`
in `shared/boxes.ts`, `groupsOf` in `shared/box-groups.ts`, `boxStates` in `client/box-state.ts`) and stands in one
too (B10); so does what a list's buttons make room for (`buttonRoom` in `client/list-room.ts`, L26).
The catalog from Infisical holds at most `MAX_CATALOG` services (`shared/rpc.ts`): `listServices` fails a read past it
before any work on its services, never cutting it (A10), and the conflict check of an assignment checks each service
through an index of the chosen services' hosts made once per list (`HostIndex` in `shared/hosts.ts`), so
`expandEntries`, the switches of `shared/assignment.ts` and `findConflicts` are linear in the members and the services
chosen and stand in a cost test from `MAX_CATALOG` to thirty times past it (A9). A service's host list has no cap, so
the keys two services share are collected in the walk that finds the partner, never by a service's keys once per
partner (`sharedKey` in `shared/hosts.ts`, and the keys of a chosen service as a set in `Expansion`), and those stand
in a cost test with one service on every host growing past `MAX_CATALOG` (A9, A11).
The Agent Vault tab looks the catalog up through one index made once per view (`CatalogIndex` in
`shared/assignment.ts`, which `expandEntries`, `bundleGroups`, `describeAssignment` and the switches take in place of
the list): the project rows share one for the list and a row's summary is made once per list on it, so every row
that follows the defaults costs one run together, the headline's bundle count is one pass, and the picker works out
what it shows per drawing from one per catalog (`pickerView` in `client/bundle-picker-view.ts`), its previews from one
run of the list (`Expansion` in `shared/assignment.ts`) that runs again only the members a change reaches, and at most
`MAX_PREFER_ROWS` (10) "Use … instead" rows per drawing, each hint one run of its changed list. A chain of clashes can
make a folded card's preview and each hint a whole run, so the picker is linear in the catalog times a factor that
`MAX_ENTRIES` and `MAX_PREFER_ROWS` bound, never one per member or bundle; the rows, the count and the picker stand in
a cost test from `MAX_CATALOG` to thirty times past it, one case to a hundred times (A11).
Scheduled runs and its tile look a schedule Paseo lists up in the document's schedules through a map made once per view
(`runsDoc` in `client/sb-runs-view.ts`, `scheduleEntries` in `shared/switchboard/settings.ts`), never by a walk over
them per schedule, and stand in a cost test (RT7).
A route's state finds its rules and its notes through maps made once per view, the rules per pair by the one index
`pairRule` decides with too (`PairIndex` in `shared/switchboard/settings.ts`, `notesIndex` in `client/sb-routes.ts`),
so `routeStates`, the checklist, the overview's row and the Connections model's routes stand in a cost test at
`MAX_LIST` rules and with the server's notes far past them (MT7).
A project's sheet finds its routes, its rules and Paseo's providers, models and modes, and the lines of removed projects
find their rules and titles, through maps made once per view (`sheetView`, `removedLines` and `providerIndex` in
`client/connections-sheet-view.ts`), and both stand in a cost test (N14).
Open, planned for a pull request of its own: the plugin's own files are read to their end without a size bound (`server/credentials.ts`,
`server/claude-store.ts`, `server/proxy-ca.ts`, `server/untrusted-store.ts`; planned: a read bounded like
`readPrivateFile`; server side).

**Input shapes a cost test times:**

A walk per item hides behind harmless inputs: a list that does not grow, a hit found at the first entry, keys that are
all different. So a cost test times each of these shapes that the work can meet, and says in its name or a comment
which it covers, or why one does not apply (the work never reads that list, has no lookup, has no reference from one
entry to another):

- Every list grows, not only one: each list the work reads (projects, services, rules, Paseo's models and providers)
  at its bound in its own case, as a walk over the one list per entry of another is slow only when both are long.
  Example: the sheet at 10,000 projects and also at 10,000 models (N14).
- The hit is at the end, or missing: a lookup that stops at its first hit costs nothing when the hit is first, so the
  entry looked for is the last of its list, or in no list at all. Example: the sheet's agent is the last provider's
  last model, and the removed projects' rules come from projects Paseo does not list (N14).
- Keys or hosts are shared: many entries under one key, so a bucket per key holds the whole list. Example: a catalog
  whose bundles share hosts, and 49 whole bundles on one host (A11).
- Duplicates: the same entry twice or more, so a dedupe or a "first of an ID" rule does its work. Example: a schedule
  ID twice in the document's schedules, of which `scheduleEntries` keeps the first.
- Chains: one entry refers to the next, so following the references runs the whole list once per entry if nothing
  remembers the way. Example: a whole bundle that is a chain of clashes, each member clashing with the next (A11).

**Covered by:**

- OT1 (`test/outside-text.test.ts`)
- OT2 (`test/regex-source.test.ts`, with its self-test, and `test/infisical-client.test.ts`)
- SR9 (`test/sb-core.test.ts`, `test/sb-answer.test.ts`)
- the cost tests of C10 (`test/claude.model.test.ts`) and B6 (`test/boxes.test.ts`), each on text growing to a million
  characters (`linearOnLongText` in `test/linear-cost.ts`)
- C13 in `test/claude.view.test.ts`: "C13: the Claude tab's cards, recommendation, account choices and overview tiles
  at the schema's limits are made in linear time: 100, 3000 and 10000 checks, models checked, agents, switches and
  waiting agents, with the accounts and projects at their caps" and "C13: the switch log's and the waiting agents'
  lines at the schema's limits are made in linear time: a line for each of 1000, 3000 and 10000 switches and
  waiting agents, with the accounts at their cap" (`linearOnLongList` in `test/linear-cost.ts`), with "C13: clock and
  dayClock, without making a format per call, say what the locale's own formatting of each time says, in the reader's
  zone as it is now, and for a time no date holds"
- B10 in `test/boxes.view.test.ts`: "B10: the view of the projects at the schema's limits is made within a budget per size:
  1000, 3000 and 10000 projects with as many boxes and jobs, names and folders twice, and the groups at their
  caps", with "G5: every section holds exactly the rows a walk over all rows finds for its group, in the tab's
  order, and every row that can have a group can be moved" and "B19: a name with several jobs shows the first one the answer lists at
  its row, as if it were the only job of that name"
- B24 in `test/boxes.view.test.ts`: "B24: the Boxes tab's Claude card and services line at the schema's limits are made
  in linear time: 100, 3000 and 10000 checks, models and agents with 20 accounts and 1000 projects with their own; 1000,
  10000 and 100000 services" (`linearOnLongList` in `test/linear-cost.ts`)
- SN7 in `test/sb-pair-notes.test.ts`: "SN7: checking the rules is linear in the rules and Paseo's lists: 1000 and
  100000 rules, as many projects, each listed twice, and as many models" (`linearOnLongList` in `test/linear-cost.ts`)
- SN8 (`test/sb-project-lists.test.ts`, `costsOnePassMore` and `linearOnLongList` in `test/linear-cost.ts`)
- N11 in `test/connections.map.test.ts`: "N11: the lines of a map are worked out in linear time: crossings and routes at
  20, 300 and 1000 projects with 50 services each, and with five routes per project grown past their cap"
  (`linearOnLongList` in `test/linear-cost.ts`), "N11: the crossings counted by sorted lanes are exactly those counted
  pair by pair, for any lines, rows and lanes, ties too", "N11: a drawing again with the same data does not work the
  lines out again, though the screen makes the map anew on every drawing" and "N11: the lines are worked out once per
  change of what they read: MapLines keeps its routesOnce across drawings and the screen never calls routes itself" and
  "N11: the lines are worked out again exactly when anything they read changed: any field of a line or a node, a node or
  a line added, removed or moved, the density; unchanged, the very lines before", and for N10 "N10: the map's view of a
  model is made in linear time: 20, 300 and 1000 projects with 50 services each, none shared, and 100 and 3000 without
  services, with five routes per project grown past their cap, with and without a selection" and "N10: the map's
  projects per node come from one index: the map with it is exactly the map with a walk over the projects per node, for
  any model and selection", and for N4 in
  `test/connections.list.test.ts`: "N4: the list of a model is made in linear time: 100 and 1000 projects with 50
  services each, none shared, and 1000 and 10000 without services, with five routes per project grown past their cap, in
  each of its four orders, with and without a search, and with every row opened" and "N4: by Claude accounts and by
  services every section holds exactly the projects a walk over the projects finds for it, in the list's order, for any
  host and search"
- N1 in `test/connections.model.test.ts`: "N1: the model is made in linear time: 5000 and 50000 projects, and 20
  projects with 50 and 2000 services each, grown past their caps, every second one shared by all, each list given twice,
  each project with an account of its own out of 20, each with a token date" (`linearOnLongList` in
  `test/linear-cost.ts`)
- `test/same-data.test.ts` (each kind of data, and "sameData: its work is linear in the size of the data: two equal
  lists and Maps of 100,000 entries each, twice a map's at the schema's limits", `linearOnLongList`)
- "readPrivateFile refuses a file that grows past its limit after the size check, and reads no more than the limit and
  one byte" in `test/sb-private-file.test.ts`
- A9 (`test/assignment.cost.test.ts`, `linearOnLongList`) and A10 (`test/infisical-client.test.ts`)
- A11 in `test/assignment.cost.test.ts`: "A11: the Agent Vault tab's project rows are made in linear time: 1000 and
  10000 projects, half with a list of their own, on a catalog as long, in 100 bundles and with each service its
  own bundle" and "A11: the Agent Vault tab's bundle count and picker are made in linear time: 1000 and 30000 services
  in 100 bundles and each its own bundle, the picker with nothing assigned and with a list of its own" and "A11: the
  Agent Vault tab's picker on a catalog whose bundles share hosts is made in linear time: 1000 and 30000 services, each
  card's preview, for a whole bundle beside a bundle of its own per service and for a list of 50 single services, and
  the hints to take a left-out service instead, for two whole bundles on the same hosts, a whole bundle on one host, and
  a single service beside a whole bundle on its host, half on each of its two hosts, and 49 whole bundles on its host,
  and 3000 and 100000 services for a whole bundle in pairs on one host whose services each have a bundle of their own"
  and "A11: the Agent Vault tab's picker on a catalog whose whole bundle is a chain of clashes is made in linear time:
  200 and 2000 services, ten hints each running the chain, and 49 single services each folding into a bundle of its own
  while its head clashes with the start of the chain", and "A11: the Agent Vault tab's picker for a single service on
  every host beside a bundle whose members are each on one of them is made in linear time: 500, 1500 and 5000 hosts and
  members" and "A11: the Agent Vault tab's project rows are made in linear time when every project follows defaults of
  one whole bundle: 1000 and 10000 projects with the bundle at a tenth of them" (`linearOnLongList`), with "A11: the
  Agent Vault tab's views from one index of the catalog are exactly what a walk over the catalog finds: for any catalog,
  with names and bundles twice and services without a bundle, and any lists of entries"
  (`test/assignment.properties.test.ts`) and "A11: the picker's previews, worked out from one run of the list, and its
  hints are exactly what a run of each changed list finds: for any catalog whose members clash in chains, and any list,
  entries twice included" and "A11: the picker offers to take a left-out service instead for the first 10 of a drawing,
  in the order of the cards, and counts the rest per card" (`test/assignment.properties.test.ts`)
- RT7 in `test/sb-runs-view.test.ts`: "RT7: the tab, its tile and the Hide Question's write are made in linear time:
  1000 and 10000 schedules Paseo lists, with as many of the document's schedules and answers grown past their cap"
  (`linearOnLongList`), with "RT7: the document's schedules looked up through the map made once are exactly those a walk
  over them finds: the first of an ID, and no push entry for a blank one"
- TH4 in `test/sb-threads-view.test.ts`: "TH4: the screen and the Messages tab's card are made in linear time: 1000 and
  10000 threads Paseo lists, in every state and no order, with as many of the document's schedules and routes grown past
  their cap" (`linearOnLongList`)
- MT7 in `test/route-states.test.ts`: "MT7: routeStates is made in linear time with the server's notes far past the
  rules, and with the rules grown past MAX_LIST, each incomplete" and the same for the checklist, the overview's row
  and the Connections model's routes (`linearOnLongList`), with "MT7: the rules per pair from one index decide exactly
  as the walk over all rules: for any rules, doubled, incomplete or within one project, and every pair"
- MT8 in `test/sb-messages-view.test.ts`: "MT8: the reading again of the listener takes only the document's single
  fields it reads, no list, and answers as for the whole document"
- N14 in `test/connections.sheet.test.ts`: "N14: the sheet is made in linear time: each list alone from 1000 to 100000,
  Paseo's projects, providers and models, and the routes out, the approvals, the records by project and the catalog from
  their caps to a hundred times past them, and the lists a lookup joins together from 300 to 30000" and "N14: the lines
  of the removed projects are made in linear time: 1000 and 100000 projects, the rules each from a removed project and
  the records by project full of removed ones from their caps to a hundred times past them, and all three together from
  300 to 30000" (`linearOnLongList` in `test/linear-cost.ts`), with "N14: the sheet's ticks, routes, agents and labels,
  and the removed projects' lines, are what a walk over the projects, the rules and Paseo's lists finds, the first where
  one comes twice, in their order"
- N17 in `test/connections.sheet.test.ts`: "N17: the agent's options, a provider's default agent, the map's least width
  and the tab's projects are made in linear time: 1000 and 100000 providers, models or modes, 10 and 1000 projects with
  the cap of services and routes, and the routes grown a hundred times past their cap, and 1000, 10000 and 100000 of
  Paseo's projects" (`linearOnLongList` in `test/linear-cost.ts`)
