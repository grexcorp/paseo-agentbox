# A settings write whose failure nobody sees

**How it is handled:**

Every whole-document write goes through one function, `updateDocument` in `client/settings-update.ts` (the hook
`useSettingsUpdater`), a change that may be refused through `updateChanged` beside it (a refused change writes
nothing, and the caller gets the refusal or the failed write, one sentence), and every reset through `resetDocument`;
none rejects: a document not ready or ready without values, a change that throws and a save, reload or reset that
rejects all answer false, and every caller says false in one sentence.
`writeGroups` writes through the updater too, so it says a rejecting save as a failed one.
The input stays until the write answered: a write answers whether it took (the Boxes screen's `changeGroups` and its
dialogs' `apply` and `clear` answer `Promise<boolean>`), and every dialog hands its write to one hook,
`useDialogWrite` in `client/dialog-write.ts`, which empties a field or closes the dialog only on true and only while
the dialog is still shown, one write at a time, the dialog's buttons and fields (but *Cancel*) disabled meanwhile, and
takes a write that rejects or throws for false; no dialog closes or empties a field after a write itself, also not in
a callback chained on the write (the Claude accounts' *Add* form uses the hook too).
On false the input stays and the toast says why.
That every caller says false is read, not tested: the screens have no automated test.

**Covered by:**

- D4 (`test/settings-update.test.ts`, with the source checks "D4: every save or reset of a settings document in
  client/ goes through updateDocument or resetDocument" and "D4: no screen acts on a write's answer itself: no
  function in client/*.tsx both writes and closes its dialog or empties a field", the hook's "D4: a dialog's write
  closes it or runs its then only once the write answered true; on false the dialog and its field stay" and "D4: a
  dialog's write refuses a second write while one runs, and once the dialog is gone a late answer does nothing" and
  "D4: a dialog's write that rejects or throws counts as false: the dialog and its field stay, busy clears, and
  nothing rejects", and `test/boxes.view.test.ts`)
