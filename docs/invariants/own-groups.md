# Own groups

Code: `shared/box-groups.ts`, `client/boxes-view.ts`, `client/box-groups-dialogs.ts`, `client/collapsed.ts`

The owner's groups sort the *Boxes* tab's rows into sections, like folders. They are a host settings document of
their own (`box-groups`); which sections are folded away is kept on the device (`client/collapsed.ts`, in the device settings of `client/nav.tsx`). Property tests
of the document and its changes in `test/box-groups.test.ts`; the sections, the dialogs and what the tab may send
with groups in `test/boxes.view.test.ts`. Group names show as plain text only, as every client file is held to
by the last test of B9.

### G1

Every change (add, rename, several renames at once, delete, move) applied to any document the schema accepts gives one
it accepts, never past 50 groups or 1000 memberships, and either does what it says or leaves the document as it is (the
same object): delete drops exactly its group's memberships, move changes only its key's membership and never fills a
group that is gone, add and rename take the trimmed name, several renames are checked against the names they end with
(two groups can swap names) and are made all or none (none when a group to rename is gone), and a new group never takes
an ID a membership still names.

**Test:**

- "G1: every change on any valid document gives a valid document, and does what it says or nothing"
- plus the examples "refused changes leave the document as it is"
- "renames are made as a whole, checked against the names they end with" and "a new group's ID is not used by a group or
  a membership"; the changes' own predicates (`canAddGroup`, `canMoveKey`) say what the changes do: "one home for the
  limits: the dialogs ask canAddGroup and canMoveKey, which say what addGroup and moveKey do"
- the dialogs check the limits only with these predicates: the lint rule `invariant/g1-limits`
  ([lint-rules/g1-limits.mjs](../../lint-rules/g1-limits.mjs)), run by `npm run lint`, reports a limit's name or a
  `length` compared with `>=` in the dialogs' module

### G2

Changes decided on the document one app shows and applied, one after another with another app's, to the document saved
by then keep it valid; from an empty document no run of changes passes a limit.
A change of several steps (*Save* of Edit Groups with deletions, renames and an add; Move into a new group when no group
of that name exists meanwhile, else it is one `moveKey` into that group) is built with `allOrNone` and, applied to any valid document saved
by then (also one at a limit, or without a group it renames), does every step or leaves it as it is (the same object).
A property per such change guards this; a source check finds the usual shapes of one written without `allOrNone`: a
function (outside `shared/box-groups.ts`) that calls more than one change, directly, through a name or through a local
helper.

**Test:**

- "G2: changes decided on the document shown and applied, one after another, to the document saved by then keep it
  valid"
- "G2: from an empty document, a long run of changes never passes a limit"
- "G2: Save of several steps (deletions, renames, an add) decided on the groups shown makes every step on the groups
  saved by then, or leaves them the same object"
- "G2: Move into a new group decided on the groups shown makes the group and moves the row on the groups saved by then,
  moves it into a group of that name made meanwhile, or leaves them the same object" (each asserts that it reached every
  way at its seed)
- "a change of several steps is built with allOrNone: outside shared/box-groups.ts, no function in client/ or shared/
  calls more than one change of the groups" (the source check, `test/client.tree.test.ts`)

### G3

The schema takes only documents within the limits, strictly: group IDs `g` and up to 15 small letters or digits, each
once; names trimmed, 1 to 40 characters (code points, `characterCount` in `shared/boxes.ts`, as for a profile's title),
no control or format characters and no half of a surrogate pair alone (`CONTROL` in `shared/boxes.ts`: Unicode Cc, Cf,
Zl, Zp, Cs; [plain text](../reference.md#plain-text)), each once ignoring case; keys only `box:NAME` with a box name or
`project:ID` with a project ID of its pattern; no other key anywhere.
A membership to a group that is gone is valid and ignored.
A document past a limit is refused before any group or membership is read, so its size costs no work per item (as every
list of the settings documents, `shared/capped.ts`).

**Test:**

- "G3: the schema takes only documents within the limits, strictly"
- "group keys: box:NAME for a box name, project:ID for a project ID; nothing else is a key"
- in `test/caps.test.ts`: "a settings document past a cap is refused before any item of it is read", "a huge groups
  document is refused at the cost of listing its keys: 20k groups, 100k memberships, 200k collapsed sections"

### G4

The sections folded away are kept on the device, per host, at most 200: the oldest is dropped where one is added; an
entry that is not valid is dropped alone and the others kept, and a list that is not a list reads as none.
Folding writes through the one helper of the device settings (`useDeviceSetting` in `client/settings-store.ts`, with
`withDeviceValue` in `client/nav.tsx`), as every tab does: it sets its own value on the document as stored and leaves
every other one as it is, known or not. A change made while the settings load is held and written once; one that cannot
be saved is kept for the page and said once.

**Test:**

- "G4: collapsed sections are kept per host on this device, at most 200, the oldest dropped first"
- in `test/device-settings.test.ts`: "G4: the device settings stay on this device: their document is one of the device,
  never of the host", "a device setting is written alone, on the document as stored: every other value,
  known or not, odd or not, stays as it was", "odd documents: a value that does not fit reads as its default but is not written
  back; an odd folded section is dropped alone", "one helper writes the device settings: every tab goes through it, it
  says once when a change cannot be saved and keeps it for the page", "a change made while the device settings load is
  held, then written once on the document as stored; only a document that cannot be read or a failed save is said"

### G5

A row's key is `box:NAME` for a row with a box name (a project whose folder name is a box name no other project has and
the box list does not have twice, also while the box list cannot be read; a box no project uses; a name only a job
knows), else `project:ID`, also for a project whose box is ambiguous; a box whose name the list has twice gets no key,
so no Move.
No two rows share a key.
A row's own key (the screen's key for it) is unique too, also for a box name the list has twice (whose second row gets
`box:NAME/2`, and so on).
With or without groups, every row is shown in exactly one section: its group's when that group exists, else *Other*;
while no group holds a row the sections are *Projects* and *Other boxes*. A group without a row has no section: only
Edit Groups shows it.

**Test:**

- "G5: a row's group key: box:NAME for a row with a box name, project:ID for a project without one"
- "G5: a box name the list has twice: the project is ambiguous and keyed by its ID, the boxes get no key and no Move"
- "G5: no two rows share a group key, for any box list, jobs, projects and groups"
- "no two rows share a row key, also when the box list names a box twice"
- "G5: with or without groups, every row the tab has is shown in exactly one section, and no group without a row has one"
- "G5: every section holds exactly the rows a walk over all rows finds for its group, in the tab's order, and every row
  that can have a group can be moved"
- plus the examples "without groups the tab has two sections, the projects and the other boxes, and every opened row
  offers Move to Group" and "with groups: a section per group that holds a row, in the order made, with how many it
  holds, then Other; a group without a row has none"

### G6

Saved groups that cannot be read show as no groups with one plain row before the projects, with or without a box
overview, and then nothing offers to change them but that row's one button.
Invalid groups (D5) offer *Clear Groups…*, which asks in one sentence and then resets the document, which reads as no
groups; its row and dialog come from the offer alone (`GroupsState.clear`), so the dialog is shown only while the
groups are still invalid; the tab drops it once the offer is gone (`dialogShown` in `client/boxes-view.ts`: cleared,
read again, or written by another app), also when it unmounted during its own reset, so it never reopens unasked; and it
closes only once the reset answered true.
Groups whose read failed offer *Try Again*, never a clear.

**Test:**

- "G6: saved groups that cannot be read show as no groups with one plain row; the one way out is to clear them"
- "G6: saved groups whose read failed (not invalid) show as no groups with one row that offers to read them again, never
  to clear them"
- "G6: the Clear Groups dialog is dropped once its offer is gone (cleared, read again or written by another app), so it
  never reopens unasked; other dialogs stay"
- D5

### G7

Groups are display only: for any box list, jobs, projects, tab state and groups, the requests the tab can send are
exactly those it sends without groups.
The groups' modules make no request; the action path (`shared/box-actions.ts`, `shared/rpc.ts`, `server/box-actions.ts`,
`server/box-command.ts`, `server/box-source.ts`) imports nothing of them; the tab's maker and sender of requests read
nothing of them; on the daemon only `server/plugin.ts` names them, to register their document.

**Test:**

- "G7: groups are display only: every request the tab can send is the same with any groups, or none"
- "G7: nothing on the box action path reads the groups; the daemon only registers their document"
  (`test/client.tree.test.ts`)

The changes the Move and Edit Groups dialogs write are checked in the view model ("Move to Group: a choice per
group, No group, or a new group by name; the box itself doesn't change", "Edit Groups: groups to rename, delete and add,
all of it only in the dialog until Save; what Save takes away is said by name before", "Edit Groups: Save checks every
name against those the groups end with, and marks the first it can't take"); that Edit Groups follows a change another
app saves meanwhile, in "Edit Groups: when another app changes the groups meanwhile, its list follows and keeps what was
changed here, so Save writes exactly what is shown", and that it never takes its own save for one, in "Edit Groups: its
own save that arrived although its answer was lost is not said to be another app's: the list shows it once, and nothing
is left to save"; that a change the groups saved by then leave nothing to do
is told in one sentence, and that a move to a new group whose name was made meanwhile goes into that group, in "a
group change the groups saved by then make pointless says so in one sentence; one the shown groups make
pointless writes nothing"; that a change of several steps one of which the groups saved by then refuse leaves them
as they are and says so, in "a group change of several steps is made all or none: a step the groups saved by then
refuse leaves them as they are, and says so". That a dialog keeps its input until its write answered is held by
`useDialogWrite` and D4's source check. That the screen writes the change of the dialog shown, that its effect applies `dialogShown` when the offer comes or
goes, and that a fold is saved on the device, are not tested.
