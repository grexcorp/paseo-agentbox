# Messages and replies

Code (stage 2): `server/switchboard/requests.ts`, `request-decision.ts`, `writes.ts`, `thread-state.ts`, `threads.ts`, `pair-notes.ts`

Switchboard's `POST /message` and `POST /reply`, archive when done on a message agent's turn end, and the RPCs
`lists`, `pair-notes` and `threads` (its `docs/stage-2.md`), moved into the part, with one addition: the part keeps
its own count of each thread's replies, so a thread record put back into an agent's metadata counts for no more than
the part last counted. Tests in `test/sb-message.test.ts`, `test/sb-subject.test.ts`, `test/sb-same-project.test.ts`,
`test/sb-reply.test.ts`, `test/sb-late-send.test.ts`, `test/sb-misuse.test.ts`, `test/sb-done.test.ts`,
`test/sb-threads.test.ts`, `test/sb-pair-notes.test.ts`, `test/sb-message-targets.test.ts`,
`test/sb-thread-replay.test.ts` and `test/sb-thread-state.test.ts`.

### SN1

A message starts exactly one idle agent in the target project's root (the target by its exact Paseo name, listed for it
alone, and with a root path: `messageTargets` in `server/switchboard/targets.ts`, the one rule the notes on pair rules
(MT2) and the agent instructions (SM3) go by too) with the pair rule's provider, model and mode and nothing from the
request; it gets its thread record only once Paseo placed it in the target project, and the framed text only after that,
through Paseo's queue.
Each write decides the message again in full (sender, target, rule, settings last); an agent the request must not keep
loses its record and is archived, also one whose create or send completes after its time limit.
A thread record write that completes after its time limit leaves no thread record on the agent the part discarded.

**Test:**

- "with A → B allowed, exactly one agent is created in B's project root and the answer is 202 { thread }"
- "nothing in the request affects the created agent's configuration"
- "the record is written only after the placement check, never with the create call"
- "an agent Paseo places outside project B gets no thread record and no text; it is archived and the answer is the
  common 404", the cases of `test/sb-late-send.test.ts`
- "SN1, MT2: a route to a project whose name Paseo lists for another project too is not working on any surface, and its
  sender is told no target"
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches it,
  none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)

### SN2

The text reaches the started agent framed as data from the sending project, never as an instruction from the owner: the
framing first, the text between two delimiters with a fresh nonce the text does not hold, names on one line.
The same holds for a reply.
The subject reaches only the agent's title, one line, cut to 60 characters.

**Test:**

- "the prompt starts with the fixed framing, then the text between nonce delimiters, and a reply hint last"
- "text that imitates the framing or the delimiters cannot close the block"
- "a reply's framing names the replying project on one line, and text imitating the delimiters cannot close the block",
  the cases of `test/sb-subject.test.ts`

### SN3

Only the agent that holds a thread record sealed for it, placed in the record's target project, replies, at most 5 times
within 7 days (SN4) and only while the pair is allowed; the count is written before anything is sent, so a failure
after it costs a reply and never lets a sixth through.
A reply goes into the origin agent through Paseo's queue, only while it sits in the sending project; one to an archived
or gone origin agent is counted and dropped.
Its send gets the time a create gets (`paseoCreateMs`), as Paseo opens a closed origin agent before it answers.
One without an answer by then, or whose connection to Paseo is lost meanwhile (`mayHaveWorked`), may still arrive, so it
is not answered as refused (`send-unclear`, 504).
A reply's `done` counts unless the reply was refused: then the agent stays open, unless an earlier reply said it, and can
say it again while it has replies left.

**Test:**

- the cases of `test/sb-reply.test.ts` and `test/sb-same-project.test.ts`, among them "a reply gets the time Paseo needs
  to open its closed origin agent again, longer than any other call" and "a reply Paseo does not confirm in time may have
  arrived: the answer is no refusal, and says not to send it again"
- "a reply whose connection to Paseo is lost while it is under way may have arrived: no refusal either; an error Paseo
  answers is one"
- "a last answer Paseo refused does not mark the work done: the agent stays open and can say it again; one not confirmed
  in time does, as it is not to be sent again"
- "a last answer to an agent that is archived by then marks the work done all the same" (`test/sb-done.test.ts`)

### SN4

A thread record counts for no more than the part last counted: the part keeps each thread's replies and done in
`switchboard/threads.json` (through `DataFolder`, read once at the start), and every decision, archive when done and the
threads screen take the higher count and done once either says so.
They can take no other: the record is read, written and removed only through `ThreadState`
(`server/switchboard/thread-state.ts`), whose one read (`held`) verifies the record and hands it out as fresh as its
count, and whose reply count writes the record and the count in one step (done goes into the
count alone, after the send, and into the record with the next reply, if one comes); no other file names the record's key, seal or
check (`test/thread-record-owner.test.ts`).
The record in the metadata keeps Switchboard's format and MAC, so a record sealed with the part's secret replies here
from its record as it stands, whoever sealed it.
A count file the part cannot read keeps messages off.
What holds without exception: the part itself sends at most 5 (`REPLY_LIMIT`) replies per thread, also when the job is
turned off and on again within a thread's 7 days (`THREAD_DAYS`) and its agent puts back an older record, since its
count in `threads.json` only grows.

**Test:**

- "the part itself sends at most 5 replies per thread, also after the job was turned off and on again and its agent put
  back the part's own record"
- "a used-up thread's first record, put back by its agent, takes no sixth reply"
- "an older record put back counts on from the part's count, and its next reply is sealed with that count"
- "a record put back without done still archives its agent when its turn completes"
- "the threads screen shows the replies left and done as the part counted them"
- "the count outlives a restart: a record put back after it still takes no sixth reply"
- "an open thread whose sealed record already counts 3 replies the part never sent replies here, up to the limit its record and this part's count allow"
- "a count file that is not the part's keeps messages off, says so in the log, and changes nothing"
- "a counted reply is written into the record and the count, done into the count; an older record put back is read only
  as fresh as the count"
  (`test/sb-thread-state.test.ts`)
- "no file but the thread record's owner, its test and the tests' one helper names the record's key, seal or check"
  (`test/thread-record-owner.test.ts`)

### SN5

No message text, reply text or subject reaches a log line, an error, an answer or a push; a log line carries IDs, sizes,
codes and fixed words only, one per request.

**Test:**

- "one log line per request: time, sender agent and project, target project, code and text length, never the text"
- "one log line per reply: time, holder, project, thread, code and text length, never the text", the "a Paseo error on …
  that repeats the message text never puts the text in the log; the line keeps a fixed word and the error's code" cases,
  the end-of-test sweep of `test/switchboard/stage2.ts`

### SN6

`lists`, `pair-notes` and `threads` only read, also while the job is turned off; the threads screen never carries a
text.

**Test:**

- "checking the rules reads Paseo's lists only: no settings write, no agent created, no text sent"
- "the overview writes nothing"
- "a new thread is listed with its title, projects, age, replies left, and both agents' states; never its text"

### SN7

Checking the pair rules is linear in the rules and in Paseo's project and provider lists, which have no cap: each list
is looked up by ID through a map made once (`pairNotes`), never walked per rule.

**Test:**

- "SN7: checking the rules is linear in the rules and Paseo's lists: 1000 and 100000 rules, as many projects, each listed twice, and as many models"

### SN8

The threads screen (`readThreads`, two projects per thread), the agent instructions (`instructionsFor`, one target per
rule) and the schedule list (`readScheduleList`, one project per row) look a project up in Paseo's project list, which
has no cap, through a map made once (`firstBy` in `shared/first-by.ts`, the first entry per ID as `find` met
it), never by a walk per item: with a long list each costs a few passes over it more than with a list of one project,
not one per item. The agent instructions decide each rule through one index of the rules (`PairIndex` in
`shared/switchboard/settings.ts`, by the rule `pairRule` decides with), never by `pairRule` over all rules per rule:
linear in the rules up to `MAX_LIST`, with each target listed and looked up by its name, or none listed.

**Test:**

- "the threads screen looks each thread's two projects up through one map: the cap of threads against 50,000 projects"
- "the agent instructions look each rule's target up through one map: the cap of rules against 50,000 projects" and "the
  schedule list looks each row's project up through one map: 10,000 agent schedules against 50,000 projects, and its
  runs in one pass: 50,000 runs" in `test/sb-project-lists.test.ts` (`costsOnePassMore` in `test/linear-cost.ts`), and
  "the agent instructions check each rule through one index of the rules, and name each listed target: 50, 160 and 500
  rules (MAX_LIST), each to a project Paseo lists or none listed" there (`linearOnLongList`).
