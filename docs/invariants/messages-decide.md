# Messages, the parts that decide

Code (stage 2): `server/switchboard/body.ts`, `rate.ts`, `instructions.ts`, `done-decision.ts`

Switchboard's body caps, rate window, agent instructions and decision of archive when done (its `docs/stage-2.md`),
moved into the part unchanged but for one more reason to keep an agent (`inactive`, while the job is turned off).
They do no I/O of their own; the listener and the hooks that use them come later. Tests in
`test/sb-message-parts.test.ts`.

### SM1

A body over 16 KB is refused without being read further: a declared length over the cap or one that is not a number
before a byte is read, an undeclared or understated one at the chunk that passes the cap, also when it arrives slowly.
A message's or a reply's text over 4096 UTF-8 bytes is a `413`.
`bad-body`, a `400`, is a body to `/message` or `/reply` that is not a JSON object with a string `text`, or whose
message `subject` is not a string or whose reply `done` is not `true` or `false` (both may be left out; `null` counts as
given and is refused), and a body to `POST /schedules` that is not a JSON object with a string `prompt` (`requests.ts`
and `schedule-request.ts`), checked there only after the project's switch for schedules set by agents and the rate
limit, so while either refuses, any body gets its `404` or `429`.
A field its route does not read is ignored, and a body to `GET` or `DELETE /schedules` is not parsed, only held to the
cap.

**Test:**

- "a declared length over the cap, or one that is not a number, is refused before a byte is read"
- "an undeclared or understated body stops being read once it passes the cap"
- "a body that arrives slowly is read whole once it ends, and refused at the chunk that passes the cap", the body fields
  cases, "a text of up to 4096 UTF-8 bytes passes; one byte more is a 413 that names its size"
- "a body that is no JSON object gets 400, and so does a prompt that is not a string"
- "with the sender's project's stage-3 switch off, POST /schedules gets the identity refusal's 404 and Paseo's CLI is
  never called" (`test/sb-schedules.test.ts`)
- "a GET or DELETE body over 16 KB gets 413 and no CLI call; a smaller body is ignored" (`test/sb-list-delete.test.ts`)

### SM2

Never more than the limit of a sending project's requests pass within any hour; every request counts, refused ones too;
the count is in memory only, so a restart starts it anew.

**Test:**

- "property: never more than the limit of a project's requests pass within any hour, whatever the limit when each came"
- "every request counts, refused ones too, until it leaves the hour"
- "projects are counted apart, and a restart starts the count anew"

### SM3

The agent instructions name only the projects of allowed rules that a message reaches (`messageTargets`, the request
path's rule, SN1: a name Paseo lists for that project alone, and a root path), by that name where it fits on one line,
and tell a project's agents how to reply only where a message reaches that project; they name the header variables,
never a badge, the token or the secret. They say that an answer comes by itself after the turn: Paseo's queue holds it back
while the sender's turn runs, so one that waits for it in its turn never sees it.
No text while stage 2 is off, the address for agents does not count, no rule or schedule setting applies to the project,
or the settings or Paseo cannot be read; the messages screen's RPC says which (`messages-off`, `no-address`, `no-target`
where rules start or end there but no message reaches where they lead by a name the text can give, `nothing`), and
refuses with a log line where the settings cannot be read, and an open whose reads fail gets no text and a log line.

**Test:**

- "only allowed rules count: doubled, incomplete and own-project rules with the switch off name nothing"
- "a name Paseo lists twice, a name not on one line, a blank one, one over 100 characters and an unlisted project are
  left out"
- "no text while stage 2 is off or while the address does not count"
- "property: the text names the header variables, never a badge, the token or the secret"
- "readInstructions reads the settings, the workspace's project and Paseo's projects: null for an invalid document or a
  workspace without a project, and a read that fails rejects with its error, for the caller's log line"
- "C-3: the messages screen is told why a project with routes gets no text: messages off, no address for agents, or no
  target it can name"
- "the messages screen is told the settings could not be read, with a log line, rather than no text"
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches it,
  none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)

### SM4

Archive when done archives only an agent whose turn completed and that, read again, is open, idle and holds a thread
record that verifies for it, is done and names the project it is placed in; then the settings, read last, must be valid,
say the part does the job, have stage 2 on and allow the pair by its one rule with its switch on.
An agent whose event holds no such record is not read; a stop under way keeps it.
Settings that cannot be read keep it with a log line that says so, at the turn handler's first read (B-1) as at the
decision's.

**Test:**

- "B-1: a settings read that fails keeps the message agent open, and one log line says so"
- "decideDone on every combination of its inputs: one reason each, the agent read only after the snapshot, the settings
  last"

### SM5

Archive when done's log lines carry the agent's ID and fixed words only, never a message's text or an error's message.

**Test:**

- "archive when done's log lines carry the agent's ID and fixed words, nothing of an error's message"
