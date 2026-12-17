# Taking over from Switchboard

Code: `server/switchboard/takeover.ts`, `server/switchboard/stage2.ts`, `shared/switchboard/settings.ts`

How a host running Switchboard moves to the part (task 10): the import reads Switchboard's settings file
and keys, the client writes the values, and the switch is a client write of `activeIn`, with the listen port as the
lock between the two plugins. Tests in `test/sb-takeover.test.ts`, on the Switchboard folders in
`test/fixtures/switchboard/` copied into the fake host's Paseo home.

### TK4

The port is the lock: while the job is this plugin's (MT6) and the document names a listen target (stage 2 on, a valid
address and port) and another server holds that port (EADDRINUSE), or the part has not bound it yet, the part does
nothing that SC2 forbids, whatever happens (runs ending, opens, RPCs, settings saved again, retries), and tries the port
again every `portRetryMs` (2 s), logging the taken port once.
It does the job within one retry after that server closes.
With keys (or a count of thread replies) this start refused (SC3) the part never binds the listen target, so it cannot
learn whether another server holds it: it then does none of the job at all, stage 1 included, opens no port and tries no
probe bind (which could take the port from Switchboard for a moment); the takeover status says `keys-refused`, and the
listener status says only that the part does none of the job; what to do is the Messages tab's phase (MT1): new keys
(docs/reference.md).
Without a listen target it does the job at once; a bind that fails for another reason than EADDRINUSE leaves no one
listening there and does not hold it back.

**Test:**

- "TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one
  retry after that server closes" (property over random event sequences)
- "TK4: the waiting part logs the taken port once, not at every retry"
- "TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port held by
  Switchboard)" and the same with the port free, "TK4: with the count of thread replies refused and
  a listen target set, the part does no job and opens no port; without one stage 1 runs"
- "a refused private folder with stage 2 on: not listening, the private folder cannot be used"

### TK5

`takeover.status` says where the job is (`unread` while the part cannot read the document, `inactive` while Switchboard
has it, `waiting-for-switchboard`, `keys-refused` (TK4), `active`), once the settings applies under way have ended
(within its time limit), so a bind still to come is not answered as Switchboard holding the port.
What the part could not read has its own value, never one of a read: whether Switchboard is on the host is `yes`, `no`
or `unread` (a path that can't be looked at), with a log line.
Turning off closes the listener and frees the port, and the part does nothing from then on.

**Test:**

- "TK5: without a listen target the part does the job at once after the switch"
- "TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the job"
- "L2: whether Switchboard is on the host, where a path can't be looked at, is answered unread, not found, with a log
  line"
- "TK5: turning off closes the listener and frees the port; the part does nothing then"

### TK7

`switchTo` and `turnOff` are safe on any document: the result is a valid document, they change only what they name,
and they are repeatable; `switchTo` and `turnOff` give back the same document when there is nothing to change, so
nothing is written.

**Test:**

- "TK7: switchTo and turnOff are safe on any document: valid, idempotent, and they change only what they name"
