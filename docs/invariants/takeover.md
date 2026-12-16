# Taking over from Switchboard

Code: `server/switchboard/takeover.ts`, `server/switchboard/stage2.ts`, `shared/switchboard/settings.ts`

How a host running Switchboard moves to the part and back (task 10): the import reads Switchboard's settings file
and keys, the client writes the values, and the switch is a client write of `activeIn`, with the listen port as the
lock between the two plugins. Tests in `test/sb-takeover.test.ts`, on the Switchboard folders in
`test/fixtures/switchboard/` copied into the fake host's Paseo home.

### TK1

`takeover.import` reads `plugin-settings/switchboard/switchboard.json` (Paseo's `{"version":1,"values":{…}}`) with the
moved schema and `plugin-data/switchboard/{secret,token-sha256}` under Paseo's home, read only; it stores Switchboard's
secret and token hash as the part's keys (`importFrom`), writes `switchboard/takeover.json` (when, SHA-256 fingerprints
of the three files, a hash and count of the schedules, the pairs and the project rules; neither key) and answers the
values without `activeIn` and `messagesService`, with the counts of schedules, pairs, projects with agent schedules on
and whether a listen address is set.
Repeatable; no file of Switchboard's is written, renamed, deleted or changed in mode or time.

**Test:**

- "TK1: a valid import answers Switchboard's values and counts, takes its keys over, records when, and changes nothing
  of Switchboard's"

### TK2

The import refuses with one sentence for the screen, and writes nothing (the part's data folder and Switchboard's files
stay as they were): a folder or file missing (either folder, the settings file, the secret), a symlinked folder or file,
a file of another user or one others can open, a settings file larger than `MAX_SETTINGS_BYTES` (refused before it is
read, and read no further than that bound and one byte if it grows after the check, `test/sb-private-file.test.ts`), one
that is no JSON, of another version or invalid for the moved schema, a key that is not 64 lower-case hex digits.

**Test:**

- "TK2: <case> is refused with one sentence, and nothing is written or changed", one test per case

### TK3

After the import, a badge, a thread record and a schedule mark made with Switchboard's secret verify with the part's
keys, also live (the badge an opened agent gets, an agent schedule the part lists).
Keys this start refused (SK3) are replaced by Switchboard's (`SwitchboardKeys.replace`) and work at once, without a
restart.

**Test:**

- "TK3: a badge, a thread record and a schedule mark made with Switchboard's secret verify after the import"
- "TK3: keys this start refused (they did not belong together) are taken over from Switchboard again, and work at once"

### TK4

The port is the lock: while the job is this plugin's (MT6) and the document names a listen target (stage 2 on, a valid
address and port) and another server holds that port (EADDRINUSE), or the part has not bound it yet, the part does
nothing that SC2 forbids, whatever happens (runs ending, opens, RPCs, settings saved again, retries), and tries the port
again every `portRetryMs` (2 s), logging the taken port once.
It does the job within one retry after that server closes.
With keys (or a count of thread replies) this start refused (SC3) the part never binds the listen target, so it cannot
learn whether another server holds it: it then does none of the job at all, stage 1 included, opens no port and tries no
probe bind (which could take the port from Switchboard for a moment); the takeover status says `keys-refused`, and the
listener status says only that the part does none of the job; the way back is the Messages tab's phase (MT1): beside
Switchboard switch back and take its keys over again (TK3), without it new keys (docs/reference.md).
Without a listen target it does the job at once; a bind that fails for another reason than EADDRINUSE leaves no one
listening there and does not hold it back.

**Test:**

- "TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one
  retry after that server closes" (property over random event sequences)
- "TK4: the waiting part logs the taken port once, not at every retry"
- "TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port held by
  Switchboard); the way back works" and the same with the port free, "TK4: with the count of thread replies refused and
  a listen target set, the part does no job and opens no port; without one stage 1 runs"
- "a refused private folder with stage 2 on: not listening, the private folder cannot be used"

### TK5

`takeover.status` says where the job is (`unread` while the part cannot read the document, `inactive` while Switchboard
has it, `waiting-for-switchboard`, `keys-refused` (TK4), `active`), once the settings applies under way have ended
(within its time limit), so a bind still to come is not answered as Switchboard holding the port.
What the part could not read has its own value, never one of a read: whether Switchboard is on the host is `yes`, `no`
or `unread` (a path that can't be looked at), when its values were taken over `never`, `at` a time or `unread` (a
takeover record that can't be read), each with a log line.
Switching back closes the listener and frees the port, and the part does nothing from then on.

**Test:**

- "TK5: without a listen target the part does the job at once after the switch"
- "TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the job"
- "L1: a takeover record that can't be read is answered unread, not as never taken over, with a log line"
- "L2: whether Switchboard is on the host, where a path can't be looked at, is answered unread, not found, with a log
  line"
- "TK5: switching back closes the listener and frees the port; the part does nothing then"

### TK6

The import is refused while the document says `agent-vault` (also while the part waits for the port), with one sentence,
and writes nothing.
It reads the settings again after reading Switchboard's files, when its write of the keys has its turn in the keys'
queue, right before it (SK7), and that last read decides: a switch saved meanwhile, while Switchboard's files are read
or while the write waits for a change queued before it (a token's), refuses it.
*Rest window:* a switch saved while the keys themselves are being written is not seen; the part then does the job with
the keys as that write leaves them, and the takeover record follows them.

**Test:**

- "TK6: the import is refused while the part does the job, and writes nothing"
- "TK6: a switch saved while the import reads Switchboard's files refuses the import, and it writes nothing"
- "TK6: a switch saved while the import waits in the keys' queue behind a token write refuses the import, and it writes
  no keys"
- "the import: the job moves to Agent Vault after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window" and "the check: an answer or write
  after a call outside the rest window, or after a read that sees the change, acts on the old state" in
  `test/sb-wait-interleave.test.ts` (the switch also right before the token write ahead of the import lands)

### TK7

`changedSinceImport` compares the schedules, the pairs and the project rules (own-project switches and agent schedule
rules) of the document now with the hashes kept at the import, part by part, with the counts then and now; key order in
a record does not count as a change.

**Test:**

- "TK7: what changed since the import: a pair added is counted, the parts left alone are not"

### TK8

`applyImport`, `switchTo` and `switchBack` are safe on any document: the result is a valid document, they change only
what they name (`applyImport` keeps `activeIn`, but that one not set becomes `not-here` (MT6), and `messagesService`),
and they are repeatable; `switchTo` and `switchBack` give back the same document when there is nothing to change, so
nothing is written.

**Test:**

- "TK8: applyImport, switchTo and switchBack are safe on any document: valid, idempotent, and they change only what they
  name"
