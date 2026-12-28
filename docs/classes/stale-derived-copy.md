# A stored copy of something derived goes stale: a decision made on one version and applied to another

**How it is handled:**

Decisions derive from the source as it is when they are applied, not from a copy.
Whether a session fits is decided from the project's assignment and the catalog as last read, when the project's turn
comes, for every live session of the project, the current one and older ones agents still use (`decide` and `misfits`
in `server/sessions.ts`).
A session keeps a record of what was fetched (`minted`), which is compared with what the assignment reaches now; an
assignment change still to come in the project's turn makes launches wait for it rather than take a session it may
revoke.
Changes to an assignment are functions applied to the latest saved list, and each is safe on any list
(`setSingleService` in `shared/assignment.ts`); so is giving a project its own list or account, which checks the cap
on projects against the document saved by then (`setAssignment` in `shared/settings.ts`, `setProjectAccount` in
`shared/claude-settings.ts`), and adding a Claude account, which checks the cap on accounts and the name there
(`addAccount` in `shared/claude-settings.ts`); so are changes to the Boxes tab's own groups (`addGroup`,
`renameGroups`, `deleteGroup` and `moveKey` in `shared/box-groups.ts`), which the dialogs check against the groups
shown and write to the groups saved by then; a change the groups saved by then leave nothing to do says so in one
sentence (`writeGroups` in `client/box-groups-dialogs.ts`), never silently; a change of several steps is built with
`allOrNone` (`shared/box-groups.ts`), so a step refused there leaves the groups as they are and is said too, never
made in part.
The CA store checks the proxy in use when the write runs.
Reports derived with one connection are shown only for it, on the screen too: the last connection test (`testFor`) and the
service list (`listFor` in `client/connection-state.ts`) name the settings they were made with and count only while
those are saved, and whether a messages secret is stored is read again with every change of its document, so a change
in another open app is not judged by what this one read before it.
Why a session ended is kept per session, so "restart needed" gives the reason of the sessions agents use.
Paseo keeps the variables a chat was opened with and starts its process again with them, so a revoked session came back
with each start; the own starter asks the plugin for them at every start instead (S13, `server/agent-starts.ts`).
A move to another Claude account holds only while the newest check finds the account left at its limit
(`overrideHolds` in `shared/claude-model.ts`).
The Files screen holds paths of the box (where it stands, what was told of a folder, what is on its way to another, what a
dialog is about): once an entry is renamed all of them get its new name in one place (`renamed` in
`client/box-files-screen.tsx`), and an action that began before asks for the folder it works in by its name of now
(`sinceNow` there) whenever it uses it. An entry of its own list that is renamed meanwhile it still names as before: the
box then finds it gone, and leaves it as it is.

**Covered by:**

- S7 (session model, which also writes assignments another way with the same reach)
- S13 (`test/agent-starts.test.ts`)
- A4-stale
- "example: a session kept for entries written another way is revoked when a service leaves the bundle" in
  `test/session.model.test.ts`
- "final review: a session kept for entries written another way is revoked when a service leaves the bundle", "final
  review: an older session agents still use is checked against the assignment as it is now" and "final review: what
  one connection found dropped is not shown for the next one" in `test/plugin.test.ts`
- "final review: switching on a service that clashes with one saved meanwhile leaves the list as it is" in
  `test/assignment.properties.test.ts`
- "final review: a CA whose write waits while the proxy changes is dropped" in `test/proxy-ca.test.ts`
- "review 4: restart needed gives the reason of the session the agent uses, not an older one" in `test/plugin.test.ts`
- L25 (`test/connection-state.test.ts`) and MT2 (`test/sb-messages-view.test.ts`), for a change in another open app
- C11 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`)
- G1, G2 (`test/box-groups.test.ts`), with the source check "a change of several steps is built with allOrNone:
  outside shared/box-groups.ts, no function in client/ or shared/ calls more than one change of the groups" for the
  usual shapes in `test/client.tree.test.ts` (the G2 properties guard the behavior)
- R2 (`test/caps.test.ts`)
- "a group change the groups saved by then make pointless says so in one sentence; one the shown groups make pointless
  writes nothing" and "a group change of several steps is made all or none: a step the groups saved by then refuse
  leaves them as they are, and says so" in `test/boxes.view.test.ts`
- "B43: once a folder is renamed, what is told of it or a folder in it and what is on its way out of it go along, and
  so does the screen", "B43: a rename that ends while entries are deleted leads how that goes on, what becomes of it and
  its next request to the new name", "B43: a rename that ends while files are moved, uploaded or downloaded leads the
  next request to the new name" and "B43: a rename that ends while a dialog is open or another rename runs gives what
  they are about its new name" in `test/box-files.view.test.ts`
- The client side of the picker (the toast) has no automated test
