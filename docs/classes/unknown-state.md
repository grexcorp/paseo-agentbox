# Unknown or unreadable state (settings not loaded, record not readable)

Switchboard's *Partial read taken as complete*: a read cut short by a limit used as if it had seen everything; and its
*Read that rejects where a refusal is due*: a read of Paseo that fails or runs past its limit rejects, so a caller
without a `try` ends in the catch-all line instead of a refusal with its reason word

**How it is handled:**

Fail closed where it decides about access: no session rather than one that may be wrong.
Whether a workspace is untrusted is answered in one place (`resolveWorkspace` in `server/plugin.ts`, metadata and the
plugin's own record) for launches and the status RPC alike.
In the client, each of a settings document's states (`loading`, `error`, `invalid`, `ready`) is its own: `error` is
never treated as `invalid`.
Every view model takes a document or a read as the client's one load type, `Known` in `client/known.ts` (still being
read, not readable, or read with its value; `loaded` makes it from Paseo's settings state), so the value is reached
only after the check that it was read, and a document that can't be read is never shown as empty or "none".
A reset is offered only for `invalid`, decided in one place, `resetOffered` in `client/settings-update.ts`, which
answers an offer (`ResetOffer`, a type only it builds) or null; `resetDocument` and `resetAndSay` take only an offer,
so the type checker refuses an offer made outside `client/settings-update.ts`, and a screen shows its reset from the
offer alone, by data: no non-null assertion on a `ResetOffer | null` and no status compared with "invalid" outside
that file (a source check); a document whose read failed is offered Reload.
`resetDocument` checks the status again when it is called, so a document read again meanwhile is not reset; the Boxes
tab's notice and Clear dialog come from the offer the view model gets (`GroupsState.clear`), and the tab drops the
dialog once the offer is gone (`dialogShown`).
The boxes' settings drop the dialogs that turn on the weekly update and the snapshots the same way, once those settings
can't be read (`client/box-settings.tsx`, B41): they were only not drawn, and came back unasked.
The limit: `resetOffered` trusts the status of the state it is handed (Paseo's `SettingsState`), so an object a screen
builds with `status: "invalid"` would get an offer; a screen hands it the document's state as read, never an object of
its own, which is read in review, not checked.
In the Switchboard part no read of `server/switchboard/reads.ts` rejects for a failed or late call: each answers a
type with a case for not read that carries the error (`Read`, `Listed`), so a caller cannot reach the value without
handling it; and Paseo's agent list counts as not read when its pages do not end within `MAX_PAGES`
(`agentListError.incomplete`).
The page limit has no test of its own yet.
At the server's boundary (an RPC's answer) what the part could not read keeps a value of its own in the contract in
`shared/switchboard/rpc.ts`, never one of a read: the job status's (`job.status`) `unread` state (TK5), the listener's `pending` and `not-here` beside `off` (SL6), a schedule's `unchecked` mark (RT6) and
the reason the instructions give none (SM3); the client maps them by exhaustive switches (`satisfies never` in
`phaseOf`, `client/sb-phase.ts`) to its own `failed` (MT1), and a skip for settings that can't be read writes a log
line (SM4).

**Covered by:**

- S4: "review 2: an unreadable list of untrusted workspaces blocks sessions until it can be read" and "hardening: an
  untrusted workspace stays blocked after a restart even when the metadata write failed" and "review 4: status reports
  a workspace blocked by its metadata alone as untrusted" in `test/plugin.test.ts`
- D5 and G6 (`test/settings-update.test.ts`, with the type test "D5: a reset takes only an offer resetOffered made: a
  document, a screen's settings state or an object made elsewhere is none" and the source check "D5: a screen shows a
  reset only from its offer: in client/ no offer taken with ! where there may be none, and no status compared with the
  literal invalid outside client/settings-update.ts", and `test/boxes.view.test.ts`, with "G6: the Clear Groups dialog
  is dropped once its offer is gone (cleared, read again or written by another app), so it never reopens unasked;
  other dialogs stay")
- N1 (`test/known.test.ts`, with the type test "N1: a document's or a read's value is reached only after the check that
  it was read: still read or not readable has none")
- SC4 (`test/sb-time-limits.test.ts`)
- "a request whose sender lookup fails is refused with a reason word in its one log line"
  (`test/sb-identity.test.ts`), "an identified sender's request whose settings cannot be read is a refusal by rule:
  its one log line names the sender and the reason" (`test/sb-message.test.ts`)
- TK5: "TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the
  job" (`test/sb-job.test.ts`)
- MT1: "C-4: a status that says the part could not read the document is failed, not off: nothing offered for the job,
  and it is read again" (`test/sb-messages-view.test.ts`)
