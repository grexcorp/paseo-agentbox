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

The agent instructions are one text, the same to the byte for every project it concerns: it changes only with the
address for agents, as Paseo keeps a chat's cached prompt and the model's earlier thinking only while it is the same.
What differs by project stands in two variables the text names.
`SWITCHBOARD_PROJECTS` names only the projects of allowed rules that a message reaches (`messageTargets`, the request
path's rule, SN1: a name Paseo lists for that project alone, and a root path), by that name where it fits on one line;
`SWITCHBOARD_SCHEDULES` holds the project's limits for schedules set by agents. Each is set only where it holds something, and no
list in them is longer than 16 KB, as Linux starts no program with a variable over 128 KB.
The text names the header variables, never a badge, the token or the secret. It says that an answer comes by itself after
the turn: Paseo's queue holds it back while the sender's turn runs, so one that waits for it in its turn never sees it.
No text while stage 2 is off, the address for agents does not count, or no rule that a message travels and no schedule
setting applies to the project; the messages screen's RPC says which (`messages-off`, `no-address`, `no-target`
where rules start or end there but no message reaches where they lead by a name the variable can give, `nothing`), shows what the
variables would hold under the text, and refuses with a log line where the settings cannot be read.
A read that fails or runs late at an open takes the text from no agent and writes a log line: in its place stand the
settings last applied and what the opens' reads last found (Paseo's project list, the workspace's project).
The same holds while a saved change of the settings can't be read (SL9): agents get the text and the variables by the
settings last read, before the change or by an open since, and no badge (SL1). So a route such a read saw gone is named no
more, and there is no text once it saw messages off or the settings invalid, nor for a project that had none.
*Rest window:* after a start whose first read of the settings fails, no agent gets the text until they can be read, as
nobody knows the address.
*Rest window:* where nothing was found yet of the workspace since the plugin's start, an agent of a project no rule
concerns gets the text too, without the variables, and loses it at the next open.

**Test:**

- "only allowed rules count: doubled, incomplete and own-project rules with the switch off name nothing"
- "a name Paseo lists twice, a name not on one line, a blank one, one over 100 characters and an unlisted project are
  left out"
- "no text while stage 2 is off or while the address does not count"
- "property: the text names the header variables, never a badge, the token or the secret"
- "readInstructions reads the settings, the workspace's project and Paseo's projects: nothing for an invalid document or
  a workspace without a project, and a read that fails gives its error for the caller's log line beside the text"
- "SM3: one text to the byte for every project it concerns, whatever its routes and limits, and it names no project"
- "SM3: a read that fails gives the same text and the variables of the last read that went through, with a log line; a
  project without a route still gets none"
- "SM3: without any read that went through an agent still gets the same text, unless a read says that no route or
  schedule concerns its project"
- "SM3: the first open after a start gets the same text while Paseo's project list can't be read, and a project no route
  concerns none"
- "SM3: while a saved change can't be read, agents get the text and variables as last read, without a badge; a project
  that had no text gets none"
- "SM3: while a saved change can't be read, no route a later read saw gone is told of, and no text once it saw messages
  off"
- "SM3: settings that can't be read bring no text back that was off when they were last applied"
- "SM3: a list in a variable never grows past what a start can carry, and says how many more there are"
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
