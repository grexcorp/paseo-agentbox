# Switchboard keys

Code: `server/switchboard/keys.ts`

The secret and the token hash of the Switchboard part, and every signature made with the secret, in one module.
In `test/sb-keys.test.ts`; the vectors there were computed once with Switchboard's own code and are the
compatibility contract, never changed to match the code.

### SK1

Badges, thread MACs, mark signatures and token hashes are byte-identical to Switchboard's: the same HMAC inputs
(`["badge", id]`, the thread fields with the holder and `true` once done, `["schedule-mark", project, random, expiry]`),
the same keys in the same order in a sealed record, the same mark form.

**Test:**

- "sha256 gives Switchboard's digests"
- "a badge is the HMAC-SHA256 of the badge tag and the agent ID, as Switchboard made it, under SWITCHBOARD_BADGE"
- "a thread record is sealed as Switchboard sealed it: same keys in the same order, same MAC, done appended"
- "a record Switchboard sealed verifies; edited, copied to another agent or signed with another secret it does not"
- "a mark's signature is Switchboard's: HMAC-SHA256 over the mark tag, project, random value and expiry, 16 hex digits"
- "a schedule whose name ends in a mark Switchboard made is an agent schedule of the project it names"
- "a new mark has Switchboard's form and verifies for its project and expiry"

### SK2

A presented badge or token of any length is compared in constant time through `timingSafeEqual` over equal-length
digests and never throws; no stored hash, or one that is not 32 bytes, matches nothing.

**Test:**

- "a token matches only the stored SHA-256 of itself; no stored hash or one of the wrong length matches nothing"
- "badges and tokens of any length compare in constant time, without an exception"

### SK3

Every change writes the fingerprint of the secret and the token hash (or `none`) first, in one `writeTogether`, and an
open refuses a secret whose fingerprint is missing or does not match: a set whose change was cut off between its files
is never used, at this start or any later one, until the keys are stored again (by taking Switchboard's keys over again,
TK3; or by deleting the `switchboard/` folder, which makes a new secret, so badges and the marks of schedules set by
agents made with the old one no longer verify).
A missing secret starts afresh (32 new random bytes, a leftover token hash removed first), so no token set for another
secret counts.

**Test:**

- "a missing or mismatching fingerprint next to a secret is refused, the error holding neither value"
- "a setTokenHash cut off between its files leaves a set the next open refuses"
- "a missing secret starts afresh: a leftover token hash is dropped, not taken for the new secret"
- "a first start cut off after the fingerprint landed starts afresh on the next open"

### SK4

An open refuses, and creates nothing: a symlinked data folder, folder or file; a folder or file of another user than the
uid given (default the process's); a `switchboard` folder or file other users can open; anything but a plain file (a
FIFO without waiting on it); content that is not 64 lower-case hex digits.

**Test:**

- "symlinks are refused: the folder, the data folder, and each of the three files"
- "folders of another user are refused (checked against the uid given), and nothing is created in them"
- "a key file of another user is refused, also in folders of the right user"
- "malformed files are refused: wrong length, upper case, a line break, a folder instead of a file, a file others can
  read"
- "a secret file that is a FIFO is refused without hanging"

### SK5

Changes (`setTokenHash`, `importFrom`) run one after another, and the values held change only once their files landed:
after any changes at once, the files and the values held agree.
A refused change (a malformed value) leaves both as they were; a failed one leaves the values held as they were, and
files it left half changed are refused at the next open (SK3).
Once the stop is over, nothing is created or changed (P3).

**Test:**

- "changes run one after another: after several at once the files and the values held agree"
- "a change that fails leaves the values held as they were, and the next change runs"
- "a token hash that is not 32 bytes is refused and nothing changes"
- "importFrom refuses malformed values and changes nothing"
- "importFrom writes both values with their fingerprint; the next open returns them"
- "P3: once the stop is over, the keys create or change no file, and the values they hold stay"

### SK6

Neither value shows when the keys are logged, inspected or turned into JSON, nor in a refusal's message; what the keys
hand out is a copy.

**Test:**

- "the keys show neither the secret nor the token hash when logged, inspected or turned into JSON"
- "the values held cannot be changed through what the keys hand out"

### SK7

A change of the keys that rests on a decision (`setTokenHash` for `token.set`; `importFrom`, and `replace` for keys this
start refused, for the takeover's import) carries it (`KeyCheck`) and runs it when its turn in the keys' queue comes,
once the changes queued before it landed, right before its files; nothing else is awaited between the check's end and
the write, and a check that refuses leaves the files and the values held as they were.
A wait in the queue is a wait like any other: a switch saved while a change waits there is seen (TK6, SL5).
Only a first start's secret (`open`, SC2) is written without one.
What the type holds: `keys.ts` imports no `DataFolder` and gets only a `KeyFolder`
(`server/switchboard/key-folder.ts`), which writes the keys only for a first start's secret (`open`) or in `write`,
which awaits the `KeyCheck` it is handed right before the files; in `keys.ts` a write of the keys past `write` is a type
error. A `KeyCheck` is a plain function, so the type does not hold that the check handed to `write` is the change's own
and asked at its turn rather than when the change is queued; the tests below hold that: the two SK7 tests in
`test/sb-keys.test.ts` the order of the check, and the two interleave tests that a switch saved while the change waits
refuses it.
The gap left: a module that holds the plugin's `DataFolder` (`index.ts`, `takeover.ts`) could write into
`switchboard/` by path or build its own `KeyFolder` (`KeyFolder.in`) and write with any check, and no check sees it.

**Test:**

- "SK7: a change asks its check when its turn comes, once the changes before it landed, right before its files; a
  refused check writes nothing"
- "SK7: replacing refused keys asks its check right before its files; a refused check writes nothing"
  (`test/sb-keys.test.ts`)
- "the import: the job moves to Agent Vault after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window"
- "token.set: the job is back with Switchboard after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window" and "the check: an answer or write
  after a call outside the rest window, or after a read that sees the change, acts on the old state" in
  `test/sb-wait-interleave.test.ts` (the write of the change ahead is a call of the flow, so a check asked when the
  change is queued, not at its turn, fails both)
