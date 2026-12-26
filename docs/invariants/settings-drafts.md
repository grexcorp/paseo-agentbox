# Settings drafts and saves

Code: `client/draft.ts`, `client/settings-update.ts`

D1-D3 in `test/draft.test.ts`, over random sequences of edits, section saves, discards, saves made elsewhere and
reopening the page; D4 and D5 in `test/settings-update.test.ts`, over random document states and failures.

### D1

After every step, exactly the fields whose value differs from where they started count as edited, with the values typed;
a save or discard of some fields leaves the other edits as they were; reopening the page brings back the edits over what
is saved now.
In the Agent Vault tab nothing typed is out of sight: each field stands in one row, the form's own or one that opens, and
a row that opens is held open while something in it is not saved, its line saying what settles that (`openingRow` in
`client/settings-screen.tsx`). A client ID and secret typed go with their fields once files are named instead (`usePair`
in `client/credentials.tsx`). Once connected, the paths of such files and the fields for a new client ID and secret never
stand together (`CredentialsPart`), so no press saves the one and drops the other.

**Test:**

- "draft steps keep exactly the unsaved edits"
- "D1: each typed field of the Agent Vault tab stands in one row, which is held open while the field is not saved, in the
  form and once connected", "D1: a client ID and secret typed in the Agent Vault tab go with their fields: files named
  since take both away, so nothing typed is used or kept unseen", "D1: once connected, the paths of files and the fields
  of a new client ID and secret never stand together in the Agent Vault tab, so no press saves the one and drops the
  other"

### D2

A draft without changes is never kept, so the inputs show the saved values.

**Test:**

- "draft steps keep exactly the unsaved edits"

### D3

A save writes only the given fields, trimmed and parsed; every other setting stays as it was.

**Test:**

- "a save writes only the given fields, cleaned up"

### D4

A write of a whole settings document (`updateDocument`, the hook `useSettingsUpdater`, the one way the screens write a
document) never rejects: it answers true exactly when a save took, else false, also for a document not ready or ready
without values (its change is then not called), a change that throws and a save or reload that rejects.
A change that gives back the document it got writes nothing and answers true.
A change that may be refused (`updateChanged`, for a change giving `Changed` values and a problem) writes nothing when
refused and answers null once saved, else one sentence: the refusal's, or the failed write's, never both.
`writeGroups` writes through the updater, so a save that rejects or a change that throws there is said like a write that
fails.
A reset of a whole document (`resetDocument`, the one way the screens reset one, through `resetAndSay`, which says a
failed reset in one toast) never rejects either: it answers true exactly when the reset took, else false, also for a
reset that throws or rejects.
A source check finds every save and reset of a settings document in `client/` however it is reached (`writesIn` in
`test/source-code.ts`) and fails on one outside `updateDocument` and `resetDocument`; its one named exception is no
document's: the Claude screen's own `save`, which it hands to its parts as a prop (`Shared["save"]` in
`client/claude-screen.tsx`).
The device settings' helper (`useDeviceSetting`) writes through `useSettingsUpdater` and needs none.
A write or reset that fails by an error (not by an answer) leaves one line in the app's log with the error's message
only, never a value of the document.
The input stays until the write answered: a screen's write answers whether it took, and every dialog that writes hands
its write to one hook, `useDialogWrite` in `client/dialog-write.ts` (its logic `sendDialogWrite`): one write at a time,
the dialog's buttons and fields (but *Cancel*) disabled while it runs, and only on true and only while the dialog is
still shown it runs the dialog's `then` (such as emptying a field) and closes it unless it stays; a dialog cancelled
meanwhile is never closed later; a write that rejects or throws counts as false (its error logged once), so the dialog
stays and is no longer busy.
The Claude accounts' *Add* form uses the same hook.
A source check, with the type checker, finds a function in `client/*.tsx` that calls a write (by the type of its answer,
`Promise<boolean>` or `Promise<string \| null>`, by the Boxes dialogs' names `apply`, `clear` and `changeGroups`, or the
hook's `send`) and in its own body calls `close()` or a state setter with `""`, however it uses the answer; a callback
chained on a write with `then`, `catch` or `finally` counts as part of that body, and so does `close` handed to one; the
hook's callbacks are functions of their own that write nothing.
Cases it closed: a change handed a document Paseo reports ready without values threw and the write rejected, so the
groups' Move and Edit Groups, the Claude and settings screens, the assignment and defaults pickers (which then stayed
busy) and *Use the Stored Credentials* said nothing.

**Test:**

- "D4: a document Paseo reports ready without values is not written, and the write answers false"
- "D4: a write never rejects and never hands its change a document without values: any state, change, save or reload
  that fails answers false"
- "D4: a reset never rejects: it answers true exactly when the reset took, false when it answers false or rejects"
- "D4: every save or reset of a settings document in client/ goes through updateDocument or resetDocument"
- "D4: the save and reset check finds a save or reset however it is reached"
- "D4: a screen's reset says a failed reset in one sentence and a reset that took in none"
- "D4: a write or reset that fails by an error answers false and leaves one log line with the error's message, never a
  value of the document"
- "D4: a change that leaves the document as it is (the same object) writes nothing and answers true"
- "D4: a change that may be refused writes nothing when refused, and says one sentence: the refusal's, or that the write
  failed"
- "D4: no screen acts on a write's answer itself: no function in client/*.tsx both writes and closes its dialog or
  empties a field"
- "D4: the write and act check finds a function that writes and then closes or empties a field itself: origin/main's
  Add, Done, Move and Clear, the shapes a data-flow check let pass, an act beside the hook, and one chained on a write"
- "D4: a dialog's write closes it or runs its then only once the write answered true; on false the dialog and its field
  stay"
- "D4: a dialog's write refuses a second write while one runs, and once the dialog is gone a late answer does nothing"
- "D4: a dialog's write that rejects or throws counts as false: the dialog and its field stay, busy clears, and nothing
  rejects"
- in `test/boxes.view.test.ts`: "a group change the groups saved by then make pointless says so in one sentence; one the
  shown groups make pointless writes nothing"

### D5

A reset of a whole settings document is offered only while it is invalid (read, but its values do not fit the schema),
never while it loads or after a failed read (`error`, whose values may be fine; Reload is offered then).
One helper decides it, `resetOffered` in `client/settings-update.ts`: it answers an offer (`ResetOffer`, a type only it
builds, its document held under a symbol the module does not export) or null, and `resetDocument` and `resetAndSay` take
only an offer, so a screen resets only the document it was offered.
The type checker refuses a document, a screen's settings state or an object made elsewhere: no offer is made outside
`client/settings-update.ts`.
A screen shows its reset from the offer alone, by data (the settings and Claude screens' *Reset*, the *Reset…* of the
boxes' setting in `client/box-settings.tsx`, the Boxes tab's *Clear Groups…*, whose notice comes from the offer the view
model gets, `GroupsState.clear`, and whose dialog takes the offer as a prop); the Agent Vault panel's "Invalid settings" label asks `resetOffered` too.
A source check, with the type checker and no branch read, finds in `client/` a non-null assertion (`x!`) on an
expression of type `ResetOffer \| null` (or `\| undefined`), and outside `client/settings-update.ts` a comparison of a
`status` with "invalid" (`===`, `!==`, `==`, `!=` or a `case`).
`resetDocument` checks the status again at the moment it is called: a document not invalid by then is not reset, and the
reset answers false without writing; so does an object cast to an offer.
Where the boxes' settings can't be read, what the boxes get without them is said only under an offer: the daemon can't use
invalid values either, while after a failed read the app can't tell whether the daemon still has them
(`unreadSettingsHint`).
The limit: `resetOffered` trusts the status of the state it is handed (Paseo's `SettingsState`); a screen that hands it
an object of its own with `status: "invalid"` gets an offer for that object.
So a screen hands it the document's state as read (`useSettings`), never an object it builds; this is read in review,
not checked.

**Test:**

- "D5: a reset of a document that is not invalid when it is called writes nothing and answers false"
- "D5: a reset takes only an offer resetOffered made: a document, a screen's settings state or an object made elsewhere
  is none"
- "D5: a screen shows a reset only from its offer: in client/ no offer taken with ! where there may be none, and no
  status compared with the literal invalid outside client/settings-update.ts"
- "D5: the offer check finds the reviewer's shape, an offer taken with ! where there may be none, and a status compared
  with the literal invalid however written"
- "B206: under settings that can't be read stands what the boxes get without them only while the values are invalid; after
  a failed read nobody knows it" (`test/boxes.view.test.ts`)

Not covered by an automated test: that the settings screen locks its fields while a save runs
(`client/settings-screen.tsx`). D1 relies on the lock: steps run one at a time.
