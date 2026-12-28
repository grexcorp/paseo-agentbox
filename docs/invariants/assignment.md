# Assignment

Code: `shared/assignment.ts`, `shared/hosts.ts`, `client/bundle-picker-view.ts`, `client/assigned-services-view.ts`

Property tests over generated catalogs and entry lists, all in `test/assignment.properties.test.ts`.
Single entries are never left out, so two single entries on one host would clash in the session. No change
the picker applies adds such a pair, also when the saved list changed since the picker showed it (A4-stale);
A1 and A4 start from lists without such a pair.

### A1

For a list the picker can produce, no two services of the expansion share a host:port key; for any list, the only
clashes left are between two single entries.
*Narrowed:* the plan said "never", but a single entry is never left out.

**Test:**

- "A1: the services of an assignment never share a host:port key"

### A2

Every service of the expansion is in the catalog, appears once and is reached by a single entry or a whole bundle;
`dropped` is exactly the entries with nothing behind them in the catalog; the order of the entries does not matter.
*Narrowed:* "reaches nothing" means "has no service in the catalog"; an entry whose services are all left out or already
reached is not dropped.

**Test:**

- "A2: services come from the catalog, entries that reach nothing are dropped"
- "A2: the order of the entries does not matter"

### A3

Single entries are always kept; a bundle member that clashes is in `leftOut` (with the bundle, the service it clashes
with and the shared keys), never in `services`; every member of a whole bundle is either used or left out.

**Test:**

- "A3: single entries win; a clashing bundle member is left out, not used"

### A4

From a list the picker can produce, no change ends in two single entries on one host, also over many steps from an empty
list.
Covers the changes the picker offers, plus whole-bundle switches, switching any service on or off and `preferService`
called directly.
*Narrowed:* only from lists without two clashing single entries.

**Test:**

- "A4: no change the picker offers ends in two single entries on one host"
- "A4: the switches without a pick from the picker"

### A4-stale

A change the picker decides on the list it shows and applies to another list, as saved meanwhile elsewhere, never ends
in two single entries on one host: switching on a service that clashes with one the saved list uses leaves that list as
it is.
Added in the final review: the picker checked the list on screen and wrote to the saved one.

**Test:**

- "A4-stale: a change decided on the list shown and applied to the list saved by then adds no clash"
- plus the example "final review: switching on a service that clashes with one saved meanwhile leaves the list as it is"

### A5

Switching a service off removes it entirely, keeps every other single entry and keeps every other member of the split
bundles that was used before.

**Test:**

- "A5: switching a service off removes it and keeps the rest of its bundles"
- plus the examples "a member left out only for the service switched off comes in" and "switching off keeps the members
  used before over what another bundle could now bring"

### A5b

Switching a service off brings in every member of its split bundles that then clashes with nothing used.

**Test:**

- "A5b: switching a service off brings in the members of its bundles that clash with nothing"

### A6

Taking a left-out service (`preferService`) makes it used and no longer left out.

**Test:**

- "A6: taking a left-out service makes it used"

### A7

The summary mentions left-out services exactly when `leftOut` is non-empty, with their count.

**Test:**

- "A7: the summary mentions left-out services exactly when there are some"

### A8

Switching one service on has one rule, `switchServiceOn` (the list with it as a single entry, or the list as it is with
the clash, said in the picker's words), which the Agent Vault tab's picker and Add the Service both take.
Add the Service, which the Connections page's sheet offers a project without the messages service (`addSingleService`),
applies it to the project's list as saved: the same list the picker's switch makes, refused by a code
(`AddServiceProblem`) on a clash (with the services it clashes with, never their host), when the catalog does not list
the service or past a cap of the list (`OwnListProblem`, which `setAssignment` and `changeProjectList` give and the
Agent Vault tab words by `OWN_LIST_TEXTS`), and no write when the project has the service already (by a single entry or
a bundle); the sheet words the code for the button before it is pressed and for its toast alike (`addServiceWorded`,
N14).
A list made from the one a project has is changed through one function (`changeProjectList`, which
`client/project-services.tsx` calls too); in client/ a service is switched on only through `switchServiceOn` (the
picker) or `addSingleService` (the sheet's write and its preview, which tries the write on the document as read),
`setSingleService` is called only to switch one off, and `setAssignment` only to drop a project's own list.

**Test:**

- "A8: Add the Service (the Connections tab) is the picker's switch-on applied to the project's list: the same list,
  refused by its code on a clash (naming the services it clashes with), when the catalog does not list it or past a cap
  of the list, and no write when the project has it already"
- "A8: one composition: a client file switches a service on only through switchServiceOn (the picker) or
  addSingleService, calls setSingleService only to switch one off, and setAssignment only to drop a project's own list
  (null); a list made from the one a project has goes through changeProjectList" (`test/client.tree.test.ts`)

### A9

The conflict check of an assignment is linear in the members and the services chosen: `expandEntries` and the
switches (`setSingleService`, `switchOnClash`, `preferService`) check a service against the chosen ones through an
index of their hosts made once per list (`HostIndex` in `shared/hosts.ts`), never through `findConflicts` over every
pair per member, and `setSingleService` expands the list once for all the members it waits on.
`findConflicts` checks each service only against those that share one of its keys, so a list without conflicts costs
one pass; the Agent Vault tab's picker asks one `HostIndex` of the chosen services per drawing.
A service's host list has no cap, so the keys two services share are collected in the walk over the keys that finds
the partner (`findConflicts`, `HostIndex.conflicts`), never by going over a service's keys once per partner: a service
on many hosts beside many services each on one of them costs its keys and the partners, not their product.
Each grows linearly with the catalog from `MAX_CATALOG` to thirty times it (the cap holds at the read, invariant A10,
not in these functions), where the walk over every pair grows quadratically, and the conflicts of a service on every
host of a list with each other service on one of them grow linearly with the hosts and services, past `MAX_CATALOG`.

**Test:**

- "A9: the conflict check is made in linear time: 1000 and 30000 services, a whole bundle of services apart, in
  pairs on one host, and two bundles on the same hosts, with a single entry for each of its services beside them"
  (`test/assignment.cost.test.ts`, `linearOnLongList`)
- "A9: the switches are made in linear time: 1000 and 30000 services, on, off with every other member waiting,
  off with every other member taken in, and taking a left-out one" (`test/assignment.cost.test.ts`, `linearOnLongList`)
- "A9: the conflicts of a list are found in linear time: 1000 and 30000 services, when there are none, and when each
  two share a host" (`test/assignment.cost.test.ts`, `linearOnLongList`)
- "A9: the conflicts of one service on every host of a list with each other service on one of them are found in linear
  time: 500, 1500 and 5000 hosts and services" (`test/assignment.cost.test.ts`, `linearOnLongList`)
- the behavior of each is that of A1 to A8, unchanged: their tests in `test/assignment.properties.test.ts`, and in
  `test/units.test.ts`: "conflicts only on identical host:port keys" and "bundles: expand, describe, whole and single
  switches"

### A10

The catalog holds at most `MAX_CATALOG` services (`shared/rpc.ts`, the cap of the catalog RPC's list too).
A catalog Infisical lists with more, by its count or by the services its pages hold, fails the read in
`listServices` (`server/infisical.ts`) before any of its services is looked at, with one sentence that names the count
and the cap, which the panel shows as the read's error; it is never cut, so no session is built from a part of the
catalog.

**Test:**

- "A10: the catalog is read whole up to MAX_CATALOG services, and a longer one fails the read after its first page,
  naming its size" (`test/infisical-client.test.ts`)

### A11

The Agent Vault tab's views look the catalog up through one index made once per view (`CatalogIndex` in
`shared/assignment.ts`), never by a walk over the catalog per entry, bundle or row: the project rows share one index
for the list (`ProjectsSection` in `client/project-services.tsx`), the bundle count of the headline and the overview
is made in one pass (`bundleGroups`), and the picker works out per drawing from one index per catalog what it shows
(`pickerView` in `client/bundle-picker-view.ts`).
The picker runs the list once (`Expansion` in `shared/assignment.ts`, which `expandEntries` runs too) and asks that run
what each bundle's preview would leave out: the changed list runs again only for the members a changed choice reaches
(through a chain of clashes, at worst every member up to that bundle).
It offers at most `MAX_PREFER_ROWS` (10) "Use … instead" rows per drawing (a left-out service in two bundles has a row
on each card), the first in the order of the cards and of each card's left-out services; each hint runs its changed
list once. A card that leaves out more than it shows says how many more; its error line still names every service it
leaves out.
So the picker's work per drawing is linear in the catalog times a factor that `MAX_ENTRIES` and `MAX_PREFER_ROWS`
bound, never one per member or per bundle of the catalog: one run of the list for what it reaches, one preview per
card (at worst one run of the list, which only a card whose single entries fold into it can need, and a list has at
most `MAX_ENTRIES` - 1 such cards beside its bundle), and at most `MAX_PREFER_ROWS` hint runs.
What they show is that of the walk: the first service of a name where a name comes twice, a service in two bundles in
both groups, the services without a bundle last, the bundles sorted by name; the previews and hints are what a run of
each changed list finds.
A row's summary is made once per list on the index (`describeAssignment`), so the rows that follow the defaults, or
share a list, cost one run of it together, not one each. A chosen service holds its keys as a set in the run, so a
member that clashes with a service on many hosts finds the keys they share in its own keys, not in the other's.
The rows of 1000 and 10000 projects, half with a list of their own (past `MAX_PROJECTS`, which the settings' schema
holds, not the rows), grow linearly with the projects and a catalog as long, and the bundle count and the picker
with the catalog from `MAX_CATALOG` to thirty times it (on a whole bundle in pairs whose services each have a bundle of
their own from three to a hundred times it), on a chain of clashes from a fifth of it to twice it (the cap holds at the
read, invariant A10, not in these views), where the walk per entry, bundle or row grows quadratically: the picker also
on bundles that share hosts, where a run of the list per card or per hint grows so, with one bundle or 49 that leave out
nearly every service, where a hint for each left-out service grows so, and on a whole bundle whose members clash in a
chain, where the ten hint runs and 49 folded cards' previews each run the chain (a factor the bound above allows, as the
lists of entries stay at `MAX_ENTRIES`).
The rows of projects that all follow defaults of one whole bundle grow linearly with the projects and the bundle
together, and the picker of a single service on every host beside a bundle whose members are each on one of them
grows linearly with the hosts and members, past `MAX_CATALOG`.

**Test:**

- "A11: the Agent Vault tab's project rows are made in linear time: 1000 and 10000 projects, half with a list of their
  own, on a catalog as long, in 100 bundles and with each service its own bundle" (`test/assignment.cost.test.ts`,
  `linearOnLongList`)
- "A11: the Agent Vault tab's bundle count and picker are made in linear time: 1000 and 30000 services in
  100 bundles and each its own bundle, the picker with nothing assigned and with a list of its own"
  (`test/assignment.cost.test.ts`, `linearOnLongList`)
- "A11: the Agent Vault tab's views from one index of the catalog are exactly what a walk over the catalog finds: for
  any catalog, with names and bundles twice and services without a bundle, and any lists of entries"
  (`test/assignment.properties.test.ts`)
- "A11: the Agent Vault tab's picker on a catalog whose bundles share hosts is made in linear time: 1000 and 30000
  services, each card's preview, for a whole bundle beside a bundle of its own per service and for a list of 50 single
  services, and the hints to take a left-out service instead, for two whole bundles on the same hosts, a whole bundle on
  one host, and a single service beside a whole bundle on its host, half on each of its two hosts, and 49 whole bundles
  on its host, and 3000 and 100000 services for a whole bundle in pairs on one host whose services each have a bundle of
  their own" (`test/assignment.cost.test.ts`, `linearOnLongList`)
- "A11: the Agent Vault tab's picker on a catalog whose whole bundle is a chain of clashes is made in linear time: 200
  and 2000 services, ten hints each running the chain, and 49 single services each folding into a bundle of its own
  while its head clashes with the start of the chain" (`test/assignment.cost.test.ts`, `linearOnLongList`)
- "A11: the Agent Vault tab's picker for a single service on every host beside a bundle whose members are each on one of
  them is made in linear time: 500, 1500 and 5000 hosts and members" and "A11: the Agent Vault tab's project rows are
  made in linear time when every project follows defaults of one whole bundle: 1000 and 10000 projects with the bundle
  at a tenth of them" (`test/assignment.cost.test.ts`, `linearOnLongList`)
- "A11: the picker's previews, worked out from one run of the list, and its hints are exactly what a run of each
  changed list finds: for any catalog whose members clash in chains, and any list, entries twice included"
  (`test/assignment.properties.test.ts`)
- "A11: the picker offers to take a left-out service instead for the first 10 of a drawing, in the order of the
  cards, and counts the rest per card" (`test/assignment.properties.test.ts`)
- "A11: the hint to take a service whose name a bundle also uses on another host says what that frees and then leaves
  out" (`test/assignment.properties.test.ts`)

### A12

A project's services are one flat list: each service of the catalog once with a switch, then what is not granted any
more, then a row per bundle to take whole (`client/assigned-services-view.ts`).

- **A switch shows what is granted.** It is on exactly where a new session gets the service (`expandEntries`), never by
  what the list names alone. A service whose host is taken can't be switched on and says by which; one a whole bundle
  leaves out has *Use Instead* in the switch's place (the first 10, A11), and an entry not granted any more can only be
  removed.
- **A press writes what the rules make of it.** Every press goes through one function (`changeServices`), which hands the
  list as saved by then to the rules of `shared/assignment.ts` and adds none. A service that clashes with that list is
  refused with its reason and nothing is written (`changeProjectServices`), so a project that follows the defaults still
  does.
- **A bundle stays whole.** Only switching off one of its own services takes a bundle apart, into the rest of its services
  one by one. While it is whole, a service added to it later comes by itself.

**Test:**

- In `test/assigned-services.test.ts`: "A12: each service of the catalog is one switch, on exactly where a new session gets
  it, and one that can't be switched on says which service is in its way", "A12: a press writes exactly what the
  assignment's rules make of the list as saved by then", "A12: a press refused for a clash writes nothing, so a project
  that follows the defaults still does; any other is saved as the project's own list, or as the defaults", "A12: a press changes the service it stands at, and takes another
  away only for one a whole bundle then gives its host to; a bundle is taken apart only by switching off one of its
  services", "A12: a service added to an assigned bundle
  later comes by itself, unless a service that is on has its host"
- In linear time: the tests of the picker under A11 time `assignedView`, the flat list, which makes the picker once
  (`test/assignment.cost.test.ts`)
