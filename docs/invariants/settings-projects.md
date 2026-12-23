# Projects in the settings documents

Code: `shared/settings.ts`, `shared/claude-settings.ts`, `shared/capped.ts`

Both settings documents keep something per Paseo project: the own lists (`assignments`) and the own Claude
accounts (`projectAccounts`). In `test/caps.test.ts`; the property tests run with their own seed (see below).

### R1

Each record by project takes at most `MAX_PROJECTS` (1000) projects; a larger one is refused before any key or value is
read, so 200k projects cost no work per project.
Both records use the one schema `projectRecord`, and no settings document has a record or list that is not capped this
way.

**Test:**

- "a settings document past a cap is refused before any item of it is read"
- "a huge record of projects is refused at the cost of listing its keys: 200k with own services, 200k with own account"
- the lint rule `invariant/sb2-r1-caps` ([lint-rules/sb2-r1-caps.mjs](../../lint-rules/sb2-r1-caps.mjs)), run by
  `npm run lint`

### R2

A change of a project's own list (`setAssignment`) or own account (`setProjectAccount`), applied to any valid document
near or at the cap, gives a document the schema takes: one that would add a project past `MAX_PROJECTS` (or a list past
`MAX_ENTRIES`) leaves the document as it is (the same object) and says why in one sentence (for a project's own list by
a code, `OwnListProblem`, which the Agent Vault tab words by `OWN_LIST_TEXTS` and the Connections sheet by its own
words, A8); otherwise it sets or removes exactly that project's entry.
A change of the default services (`setDefaultServices`) does the same for a list past `MAX_ENTRIES`, and otherwise sets
only the defaults.
Changing or removing a project's entry works at the cap, and frees a place for another project.
Taking things out touches nothing else: *Clean Up…* the own lists of the projects Paseo no longer has, all at once
(`withoutAssignments`; which those are is told by Paseo's own list, read, never by the projects the app has loaded so
far, `goneProjects`, L25), and *Remove…* an account with the projects that had it (`removeAccount`), which then follow
the active one. *Clean Up…* names every list it forgets, by its services (`removedProjectsView`).
A project that follows the defaults again (*Use the defaults for new projects*) loses its own list only as confirmed: the
question names every service that goes, also one not granted right now, and those that come (`ownListLoss` in
`client/bundle-picker-view.ts`), by the last list of services Infisical gave, or the entries as stored where it gave none;
the write changes nothing where the list differs from the defaults and is not the one the question was about
(`followDefaults`).
Whether a project can be added is checked in one place, `canAddProject`.
Adding a Claude account (`addAccount`) to any valid document near or at the cap gives a document the schema takes: past
`MAX_ACCOUNTS` (20), or with a name not valid or in the list already, it leaves the document as it is and says why in
one sentence; otherwise it adds exactly that account at the end.
Whether an account can be added is checked in one place, `canAddAccount`, which the screen asks too.

**Test:**

- "a change of a project's services keeps the settings valid: past a cap it changes nothing and says why"
- "a change of the default services keeps the settings valid: past the cap it changes nothing and says why"
- "a change of a project's account keeps the settings valid: past the cap it changes nothing and says why"
- "at the cap, a project's own entry can still change or go, and then another project can take its place"
- "adding an account keeps the settings valid: past the cap, or a name in the list or not valid, it changes nothing and
  says why"
- In `test/removed-projects.view.test.ts`: "removed projects: those that neither Paseo's project list, as read, nor the
  app's projects hold; none while that list is not read or could not be, whatever the app has loaded so far", "one row
  for all removed projects; Clean Up asks first and names all that is forgotten, projects with the same services
  together", "Clean Up forgets the lists of the removed projects alone; a project added again follows the defaults"
- In `test/project-services.view.test.ts`: "Use the defaults: a list that differs is never deleted without the
  confirmation of what goes; it writes nothing and says why", "Use the defaults: the question names the services that go
  and those that come, and a list changed since it was asked is kept", "Use the defaults: the switch has one way to
  delete a list, the one that wants what the question named, and only the question's button hands it that", "Use the
  defaults: the question tells what goes by the last list Infisical gave, also while it can't be read, and names all of
  it"
- "removing an account takes it off the list and from the projects that had it; the active one leaves none active,
  another's place stays" (`test/claude.model.test.ts`)
- "Remove asks first and says who loses the account: its projects go back to the active one, and without an active one
  new agents get none" (`test/claude.view.test.ts`)

That the app shows the sentence as a toast is not tested.
