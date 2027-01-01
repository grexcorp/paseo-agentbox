# Scheduled runs, stage 1

Code: `server/switchboard/run-decision.ts`, `server/switchboard/stage1.ts`, `server/switchboard/writes.ts`

Switchboard's stage 1 (its `docs/stage-1.md`), moved into the part with its decision table, run record
(`switchboard/handled`), push texts and log lines unchanged. Its tests are Switchboard's, ported unchanged in
meaning: `test/sb-stage1.test.ts`, `test/sb-stage1-last-check.test.ts`, `test/sb-stage1-property.test.ts`,
`test/sb-push.test.ts`, `test/sb-time-limits.test.ts` and `test/sb-settings-plugin.test.ts`, on the helpers of
`test/switchboard/runs.ts`; the cases new here are in `test/sb-runs.test.ts`, `test/sb-stage1-stop.test.ts` and `test/sb-stage1-background.test.ts`.

Not covered, a boundary of Paseo ([security](../security.md), "Scheduled runs"): a run is known by its label
`paseo.schedule-id`, and for a schedule the owner listed nothing binds the run to that schedule's project. Paseo
0.21.6 refuses `paseo.` labels only from callers that name a calling agent (`callerAgentId`); a client's create
without it (the owner's rights on the daemon) can set the label. A run of an agent schedule is bound to its project
by the mark (SS2).

### SR1

Only a silent run of an enabled schedule is archived, with its workspace when no other open agent is in it (the run
itself counts once opened again after its archive): a run whose first answer's first non-empty line is `silent` (ASCII
case, ASCII whitespace, one trailing full stop) and nothing else.
Background agents, subagents, runs of schedules not enabled, runs already marked, runs that failed, were canceled, wait
on a permission, are archived, have more than one turn or work on their next one already (Paseo's timeline shows a
message queued behind the first turn only later; such a run gets no push either) are never archived; settings or Paseo that cannot be read allow
nothing.
A silent run that still does something in its background waits (SR12), and the turns it began by itself since are its own:
it is archived only when each of them was silent too or said nothing.
Your files on disk are never touched.

**Test:**

- "a silent run of an enabled schedule is archived with its workspace", the cases named row 1 to row 6, the workspace
  protection cases and "archiving a run and its workspace never touches the files on disk" in `test/sb-stage1.test.ts`
- "property: a run is archived exactly when its first answer is silent, and its push holds only fixed texts, the project
  name, the count and the tags"

### SR2

Each run is handled at most once, also one Switchboard marked: the run record is written before any action, a run that
carries one (on the event or in Paseo's snapshot) is left alone, and a write that fails or runs over its time limit is
logged and never retried.

**Test:**

- "row 3: a run that already carries the run record is left alone", the four cases "a run Switchboard already marked (on
  …) is never handled again: …" (on the event, or on Paseo's snapshot)
- "the run record is written before any action", the cases of `test/sb-time-limits.test.ts` whose call never settles

### SR3

Right before each write (the run record, the push, the archive of the run, the archive of its workspace), the run is
decided again in full, on the run and the settings read after the run's timeline and Paseo's schedule list: a change to
the run or the settings while one of those is read is seen.
The archive of the workspace rests on the list of open agents too, read after the run and the settings, last: another
agent in the workspace, or the run opened again, while the run or the settings are read for it is seen.
What tells of a silent run's background work (its list, the state of its workspace) is read before the run and the settings
too (SR12).
No fresh read is filtered by an earlier decision: the list of open agents counts the run itself, and the workspace's
decision keeps a run no longer archived (`opened-again`).
Anything that changed keeps the run, with one log line naming the reason.
Turn Off keeps it too (`inactive`).
Rest window, as Paseo has no lock on an agent or on the settings: a write does not see a change made after the last read
of its kind: to the settings after their last read (only the write follows it; for the workspace's archive the list of
open agents), to the run after its
last read (the settings read follows, and for the workspace the list of open agents, which sees the run opened again),
to the timeline, Paseo's schedule list or what tells of the background work after its read (the decision's later reads
follow: the others of these, then the run's and the settings'), to the list of open agents after its read (only the write follows it).

**Test:**

- every case of `test/sb-stage1-last-check.test.ts`, among them "a Turn Off while the last check reads the timeline: the
  run is not archived (inactive)"
- "a Turn Off while the check before the push reads the timeline: no push (inactive)"
- "a Turn Off while the first decision reads the timeline: no run record (inactive)" and the two cases on the order of
  the reads; "a Turn Off while a run is handled keeps the run: the last check sees it (inactive)", the stage 1 cases of `test/sb-fresh-decision.test.ts`
- "workspace protection: a run opened again right after its archive keeps its workspace"
- "workspace protection: a run opened again before the workspace's decision reads it for the last time keeps its
  workspace (opened-again)"
- "workspace protection: a run opened again while the workspace's decision reads the settings for the last time keeps
  its workspace (the open agents count it)", the two cases "workspace protection (blocker): a second agent that joins
  the workspace while its decision makes its last read …" and "workspace protection: a Turn Off while the
  workspace's decision reads the run for the last time keeps the workspace (inactive)" in `test/sb-stage1.test.ts`

### SR4

A push carries fixed texts, the project name, the count and the tags only, at most once per run; whatever Paseo answers
(sent, deduplicated, rate limited, suppressed, no notifications, a status a later Paseo adds) is logged with fixed words
and never retried, and `suppressed` is never logged as a failure.

**Test:**

- `test/sb-push.test.ts`; "a push status a later Paseo adds is logged with fixed words and not retried"
- "a push Paseo answers suppressed is logged with fixed words, never as a failure, and never retried" and its rate
  limited and deduplicated cases, "a Paseo without notifications: the push is logged as not sent, with fixed words, and
  not retried"

### SR5

While the job is turned off (the job is not this plugin's, MT6), stage 1 makes no Paseo call, no CLI call, no push
and logs nothing, whatever the run; it takes runs once the job is this plugin's.

**Test:**

- "property: while the job is turned off, no run gets a run record, an archive or a push, and nothing is
  logged"
- "a run moves to this plugin's stage 1 once the document turns the job on, and is left alone once it turns the job off
  again"

### SR6

Stage 1's `agent.turn.after` handler and the Claude accounts' one never reject, so each runs whatever the other's work
meets, in either order, even under a dispatcher that stops at a rejection.

**Test:**

- "the Claude accounts' agent.turn.after still runs when stage 1's work throws, also with stage 1 first"
- "stage 1 still runs when the Claude accounts' work fails, with the Claude accounts first"

### SR7

Log lines carry IDs and fixed words only: no answer text, no error message.
Each stays on one line: an ID with a line break, a carriage return or a line separator (a schedule ID in the messages
document) cannot start a line of its own.

**Test:**

- "a schedule ID with a line break cannot start a log line of its own" and its carriage return and line separator cases
  in `test/sb-stage1.test.ts`
- "one log line per decision (archived): agent ID, schedule ID and outcome, no answer text" and its sibling cases in
  `test/sb-stage1.test.ts`
- "a failed refresh is logged in one line with fixed words, without the error's message" and its siblings in
  `test/sb-time-limits.test.ts`

### SR8

The part's `agent.turn.after` handler (stage 1 and archive when done) runs after the Claude accounts' one and holds
Paseo's request at most `turnAfterMs` (8 s) and the limit of the one write that may be under way then (`paseoCallMs`, 10
s): its reads together get that one limit, a deadline (`server/deadline.ts`) on the monotonic clock as the share is,
each read no more than its own; once `turnAfterMs` has passed no call begins, read or write, and a read or write that
would have fails closed without a call (no floor: a read never gets a least amount of time after it), so nothing more is
decided or written; a write begun before it keeps its own `paseoCallMs`.
The wait for the part's keys is within that limit too, and so is the one for the run's turn behind a look at it (SR12):
once it has passed, the handler leaves the run alone, and a later look decides on the end, which is noted before.
The two together are the handler's own bound at its registration, and with `HOOK_MARGIN_MS` (2 s) its share of the hook,
both from `hookShares` (RB2), so the part ends before its share runs out.
The part's RPCs keep to `rpcMs` the same way: after it, no read, write or CLI call begins, also after a wait in the
keys' queue or for the settings applies.

**Test:**

- "the turn handler ends within its own time limit, even when every Paseo call may take far longer"
- "reads that each answer within the limit for one call, but together run over the turn's limit, archive nothing"
- "a wall clock set back during the turn gives its reads no more time: they still archive nothing"
- "SR8: with fast reads and slow writes, no call begins after turnAfterMs and the turn handler ends within turnAfterMs
  and one write"
- "SR8 (random durations of each read and write): no call begins after turnAfterMs and the turn handler ends within
  turnAfterMs and one write"
- "an RPC whose wait for the settings applies runs out reads nothing after its limit and stores no token" in
  `test/sb-time-limits.test.ts`
- "SR8: a turn's end that comes during a look at the run holds Paseo no longer than alone, and a later look decides on it,
  once" in `test/sb-stage1-background.test.ts`
- "RB2: each hook handler of the Switchboard part has its own time limit (the turn handler's with one write under way)
  as its bound and the share hookShares gives it, beyond that limit by the margin, and its hook's shares stay within the
  request budget" in `test/call-budget.test.ts`

### SR9

A run's first answer, which an agent writes and nothing else bounds, is read no further than `ANSWER_MAX` (65,536 UTF-16
code units, not bytes: up to 192 KiB as UTF-8, as a character of one code unit takes up to three bytes), cut where
`boundText` cuts it, so a character of two code units across the bound is left out whole (`Reads.firstTurn`); the
protocol needs only its first line, so a first line that starts past the bound counts as none (a report).
Reading the protocol (`firstLine`, `isSilent`, `reportLine` in `server/switchboard/answer.ts`) is linear in the answer:
whitespace is trimmed by `trimAscii` (`shared/outside-text.ts`), never by a regex anchored only at the line's end, which
tried every start position in a run of spaces.

**Test:**

- "a run's first answer is read no further than ANSWER_MAX code units, never splitting a character" in
  `test/sb-core.test.ts`
- "firstLine, isSilent and reportLine take linear time on an answer of up to 1e6 spaces between two words, alone and
  before the first word" and "firstLine keeps the whitespace inside a line and trims it around, also on a long line" in
  `test/sb-answer.test.ts`; the helpers in OT1.

### SR10

The last read before a write decides, and no fresh read is filtered by an earlier decision: in
`server/switchboard/writes.ts`, a function that awaits a decision awaits nothing else between it and each write, and
stage 1's decision reads the run and the settings after every slow read it makes but the list of open agents, which it
reads last, for the workspace's archive (`decideRun`).
Whatever changes after any call of the turn handler (the run opened again, the job turned off, the schedule
switched off, a second agent in the run's workspace; for an agent schedule also its project's settings removed or the
schedule deleted in Paseo), a later read sees it and no write acts on the state before it, unless the change lies in
SR3's rest window.
The same rule holds where a wait hides in a shared queue or the data is given out instead of written: every route of the
listener, which waits in its sending project's queue (SX1, SL4), with its answer that gives out Paseo's data (SS9), and
a change of the keys, which waits in the keys' queue behind another (SK7), each with its type or source check and every
change of one list after every call of its flow, the wait in each queue included: the release of a request, or the
write of a change of the keys, held ahead of it is a call of the flow (`test/sb-wait-interleave.test.ts`).

**Test:**

- "every change after any read of a run that says …" and "every change after any read of a run of an agent schedule that
  says …" (silent and a report each) and the check's self-test in `test/sb-stage1-interleave.test.ts`
- "the part keeps its module rules" and "in writes.ts, a function that awaits a decision awaits nothing else between it
  and each write" in `test/sb-rules.test.ts`
- A route holds no read: a request's reads sit behind keys only `request-decision.ts` can name (`RequestReads`,
  `requestContext`), so a route in `requests.ts` gets no `Reads` from its context or the listener's deps, nor a write
  of a request in `writes.ts` from its context, and a read through them is a type error. The type does not keep a
  module from holding `Reads` of its own: `writes.ts` holds one for stage 1's writes and the owner's delete, and
  `requests.ts` could import `createReads` from `reads.ts`; a call of Paseo's API itself is kept in `reads.ts` by the
  module rules. The settings are kept apart from the other reads, so a decision reads them only through `jobSettings`:
  "every decision of a request refuses a service token replaced while any of its settings reads ran", and "the list of
  a request's decisions names every decision request-decision.ts exports", so a new one is not left out, in
  `test/sb-fresh-decision.test.ts`

### SR11

From the moment the plugin's stop begins, stage 1 makes no Paseo change and sends no push, wherever in its flow the stop
begins (during any read or write of a run, Paseo's schedule list of an agent schedule included), while the stop is not
over yet: the stop refuses every such call (P1), and stage 1 asks the stop after each decision and right before each
write (the run record, the push, the run's archive, its workspace's archive), with nothing awaited between, so it does
not make the call.
Its log line then says with fixed words that the stop has begun ("nothing done", "push not sent", "not archived",
"workspace not archived"), never that a write failed; a write under way at the begin stands.
The line names the stop only when the stop kept a write from being made: the decision still wanted it, or rests on a
read the stop may have cut off.
A stop that kept nothing from being made (push off, no workspace, a workspace the decision keeps: another open agent in
it, or the open agents not listed) leaves the line as it is without a stop.
For a run of an agent schedule, a stop that begins before or during the first decision's read of the schedule list (no
CLI run starts once the stop has begun, and one under way stops with the plugin, PC5) leaves the run as one of no
enabled schedule ("schedule not enabled"), so nothing is done and no line is logged.

**Test:**

- the seven SR11 cases in `test/sb-stage1-stop.test.ts`, which begin the stop at each step of a report run and of a
  silent run, of an enabled schedule and of an agent schedule, and of a report run with push off, a silent run without a
  workspace and a silent run whose workspace another open agent shares; "in writes.ts, a stage 1 write function asks
  stopped() after its last await, right before each write" and the module rules' check in `test/sb-rules.test.ts`

### SR12

A silent run is not archived while something of it runs in its background, as the archive would end that: it waits, open
and without a run record, and is archived once that has ended.
Paseo's snapshot counts the work and its heartbeats; where the count holds more, Paseo's list tells what else is the
daemon's own (`isDaemons`), which goes on without the run and does not count.
The count never holds subagents and workflows, of which only the state of the run's workspace tells (Paseo 0.23.2, premise
`subagents-in-workspace-state`): while that is `running`, or `needs_input` or `failed`, which can hide it
(`workspaceRests` in `server/agent-reopen.ts`), the run waits, also when another chat there is the reason.
A count that is no number, a list and a workspace that cannot be read count as running; a snapshot without a count
(another provider's, or an older Claude Code's, which tells of none) says nothing of the work, so the state of the
workspace is read for it as for every other silent run, and decides alone; it is read once more when the snapshot has a
count by then, as Claude Code before 2.1.292 gives one only once some work begins.
The runs that wait are looked at every `BACKGROUND_LOOK_MS` (`server/switchboard/limits.ts`), one after another with their
turns' ends, and decided as at the end of their latest turn. The second look in a row that finds one at rest acts, as
Claude begins a turn of its own only a moment after the work has ended; the end of that turn decides at once, or at a later
look when it waits behind a slow one (SR8).
Such a turn begins with Paseo's notice of the ended work (`Reads.turnsSince`; Paseo 0.23.0, premise
`own-turn-begins-with-notice`): when every one of them was silent again or said nothing, the run is archived;
anything else one of them says leaves the run to its owner, without a push, whatever the later ones say and in whatever
order their ends are told. For that all of them are read back: while one can't be read the run waits, and a run with more
than `WOKEN_TURNS` (`server/switchboard/reads.ts`) is left to its owner.
A row without a turn ID, such as one another plugin adds, joins the turns around it to one page of Paseo's: they are told
apart by their IDs, each with its own last message. A message without a turn ID, as in a history Paseo built anew, may
have ended a turn: unless it is silent, the run is left to its owner.
The turn Claude begins as a subagent or a workflow ended has no notice, and nothing sure tells it from one that another
agent's message began: it counts as such a turn, so the run is left to its owner, also when it is silent again.
A turn of its own that says nothing, whatever tools it used, changes nothing.
A run somebody wrote to since the wait began (`lastUserMessageAt`, a turn that begins with anything else, or another
agent's message within one) is left to its owner, and so is one whose own turn failed or was canceled, whatever a later
one says, or that asks something.
The record of a run that waited and is left alone holds the time of its first read, so that one archived by hand meanwhile
is not shown as archived before it was read.
No run is archived on the end of a turn that is not its last: the end of a turn is noted before anything is read
(`ended` in `stage1.ts`). One that comes while the run is being decided, for the first time too, keeps it from being
archived on the end before. It is decided on next unless the run record is being written by then: one that comes later,
before the archive, leaves the run open for good, and so does one whose turn the first decision still finds in the
timeline, as that decision takes a run of one turn only. Of several, the latest is decided on, but one that failed or was
canceled stays the one decided on.
While the snapshot of a run that waited names another turn as ended last (`lastSettledTurnId`, Paseo 0.23.2, premise
`settled-turn-in-snapshot`) the run waits, for good when that end is never told.
Without the job or the schedule the wait ends and the run stays open; what cannot be read, Paseo's schedule list too, keeps
it waiting, with one log line at its beginning.
A run whose work begins again between its run record and its archive stays open (`background-work`).
The wait is kept in memory: once the plugin has stopped, the run stays open.
A report waits for nothing: it is told at once and never archived.

**Test:**

- "a silent run stays open while something runs in its background, and is archived with its workspace once that has
  ended", "what Paseo itself does for a run holds nothing back: heartbeats and watches on a pull request", "background
  work that can't be read counts as running, until it can be read", "a run that waits is kept waiting while Paseo or
  the settings can't be read", "a silent run waits while a subagent or a workflow may run on, which Paseo tells by its
  workspace alone, and is archived once that is over", "a run of Claude's without a count is asked about too, as an
  older Claude Code tells of none", "a run whose workspace can't be read waits, until it can be",
  "a run of a schedule an agent set waits on while Paseo's schedule list can't be read", "an own turn that says
  nothing, whatever else it did, leaves the answer before it, unless another agent wrote into it", "a turn Claude
  begins as a subagent of the run ended has no notice, so the run is left to its owner, also when it is silent", "a
  turn a run began by itself, as its background work ended, decides by its answer: silent is archived, anything else
  is left open without a push", "a run whose own turn starts more in its background waits on, and one that never
  answers the end of its work goes by the answer before", "a run that waits is left to its owner once somebody wrote
  to it, its own turn failed, or it asks something", "a run that waits is left to its owner when its own turn failed
  or was canceled as the settings couldn't be read, also once a later one is silent", "an own turn that ends while the
  run's first decision is made decides, one that failed also over a later one", "a run stays open once any of its own
  turns said something else than silent, also when none was decided before the last one ended", "a run stays open once any
  of its own turns said something else than silent, also when they all ended within its first decision", "a run stays open
  once any of its own turns said something else than silent, also with a row without a turn ID between them, and is
  archived when none did", "what a run that waits said is read turn by turn, and a page whose turns can't be told apart
  leaves it to its owner", "a run whose first turn's end came without a turn ID is read back to its chat's start", "a run
  waits while the turns before a silent one of its own can't be read, and is left to its owner with more of them than are read
  back", "a silent own turn that ends within the first decision is decided on next only between the decision's timeline
  read and the run record: before and after, the run stays open", "a run is never archived on the end of a
  turn once a later one was told, whichever read that comes at", "a run whose own turn completed
  as the settings couldn't be read is decided by that turn once they can be", "a run that waits is never archived
  while a turn of it ended that the plugin did not hear of", "a run that waits is left as it is, and no longer looked
  at, once its schedule or the job is off, or it is gone", "a report is told at once, whatever still runs in its
  background, and stays open", "once the plugin's stop has begun a run that waits is no longer looked at" and "over
  random work, turns and looks a run is never archived while something of it runs, and always once two looks found it
  at rest" in `test/sb-stage1-background.test.ts`; there too "docs/messages.md names the time between two looks at a
  run that waits"
- "a silent run that waited for its background work and is archived by hand was not archived before it was read" in
  `test/sb-schedule-list.test.ts`
- "every change after any read of a run that says …" in `test/sb-stage1-interleave.test.ts`, whose changes hold work and
  a subagent that begin in the run's background
