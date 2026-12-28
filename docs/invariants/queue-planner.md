# The queue's planner

Code: `server/queue/planner.ts` (`QueuePlanner`: when it looks, what it starts, what it tells),
`server/queue/holder.ts` (`QueueHolder`: which process has the file), `server/queue/watch.ts` (`QueueWatch`: how a chat
is), `server/queue/status.ts` (all there is to show), `server/queue/pushes.ts` (the words of a push),
`shared/queue-settings.ts` (the settings document)

Joins the [queue of tasks](queue.md) and the [room](queue-room.md) and hangs them into the plugin.
There is no screen for it yet, and no RPC: an entry gets into the file, and the queue is turned on, only from within the
plugin.
It is in `test/queue-planner.test.ts`, on a manual clock with a store on a real folder and the fake Paseo host;
`test/queue-planner.properties.test.ts` checks Q16 to Q22 together over random presses, settings, chats, room, calls and
writes that fail, hang or are cut off, restarts and reloads; `test/queue.plugin.test.ts` has the whole plugin.

Not covered: how a turn ended is read from what Paseo 0.22.4 writes (`turnMetrics` on a turn that came to its end,
`lastError` with the chat of one that failed; premise `turn-metrics-mark-the-end`).
Should Paseo lose that of a turn that ended, the turn counts as one without an end: after a restart of the daemon its
entry then says *interrupted*, and *Continue* tells the chat to go on once more.
That a push is due is written before it is sent, so an end of the process between the two loses it.
An end of the process between Paseo's yes to *Continue* and the note of it leaves the entry *interrupted* until the next
look.

### Q16

Every read and write of the queue's file has a limit (`READ_LIMIT_MS`, `WRITE_LIMIT_MS`): who asked hears by then that it
is not known whether the queue was saved.
A write past its limit is not given up on, as it may still land: until it has ended no other begins and nothing starts,
and what it came to counts.
A start whose reservation took too long is handed out to nobody, and taken back once it lands.
After a write that failed the queue can be saved once more as it is, revision included (`saveAgain`).

**Test:**

- "Q16: a write that never answers holds nobody up: who asked hears it in time, no other begins, and its end counts",
  "Q16: a start whose write ends too late is handed out to nobody and taken back once it lands", "Q2: the queue as it is
  can be saved once more after a write that failed, and starts go on" in `test/queue-store.test.ts`
- "Q16 to Q22 over random presses, chats, room, unknown answers, …" in `test/queue-planner.properties.test.ts`

### Q17

One process at a time reads and writes the queue's file, and so starts chats: also while Paseo loads the plugin again
and the old process still runs.
Each writes a file of its own (`queue-holders/`), which names it by its pid and start time as the boxes' lock files do,
and only then reads the others: who sees a live one takes its own back, changes nothing and asks again at its next look.
So of two at the same time one at most goes on.
A process gives the file up as the last step of its stop, once no write of it is under way any more; one that was killed
holds nothing.

**Test:**

- "Q17: of two processes on one folder only the first reads and writes the queue, until it has ended or given it up",
  "Q17: the file is given up only once a write that takes too long has ended", "Q17: of processes that ask at the same
  time one at most has the file, and one of them comes to it" in `test/queue-store.test.ts`
- "Q17: while the old process of a reload still runs the new one starts nothing, and takes over once it has stopped" in
  `test/queue-planner.test.ts`
- "Q16 to Q22 over random presses, chats, room, unknown answers, …" in `test/queue-planner.properties.test.ts`

### Q18

That a chat works is no proof that its task ran, and that it rests none that it is done: at rest its last turn decides.
One that came to its end is the owner's turn; a failed one needs him, also the first, right after Paseo took the task;
one without an end was interrupted if this process sees the chat for the first time, else someone stopped it.
A question, an archived and a deleted chat are told as such, and one the Claude accounts see to after a failed turn
works on (`seesTo`).
What Paseo doesn't say, or not in time, changes nothing of an entry.
A sight is written only on the entry it was made of: an older one never puts back a newer state.

**Test:**

- "Q18: a chat at rest is judged by how its last turn ended, whatever its entry says", "Q18: a turn without an end is
  interrupted when this process sees the chat for the first time, and was stopped by its owner after that", "Q18: a chat
  that has yet to begin its turn works, for two minutes at most, and that is no sight of it", "Q18: a chat the Claude
  accounts see to after a failed turn works on, waiting", "Q18: no answer, a late one or an error is unknown, and a chat
  Paseo hides is judged by its history", "Q18: a history is read once for a turn that ended, and again once the chat
  changed", "Q18: every sight of a chat is a step the queue takes in the state it was made in" in
  `test/queue-watch.test.ts`
- "Q18: the first turn that fails needs its owner, though the entry had begun to work, and holds none of the others",
  "Q18: a look that comes to its end late never puts a newer state of the entry back" in `test/queue-planner.test.ts`

### Q19

Outside box mode, without a client of the plugin's own (`ownPaseoComes`, P6) or while it is turned off, the queue starts
nothing, reads no file, asks Paseo nothing and has no timer; it is off from the start, and nobody is given a mode he did
not choose.
On, it looks once a minute while an entry is open, and a moment after a turn ended, a question came, a chat was archived,
a press or a change of the settings.
It rests for two minutes after each start, so that the new chat shows in the memory.
What takes time is asked first, all at once; then the settings once more, and what is in memory last, right before and
right after the reservation is written (Q3): a change told meanwhile takes the start back.
*Try Again* asks for the same room anew; a pause and missing room hold it, neither the rest nor another entry.
What isn't known is told as not known, never as room and never as full, and with it whether waiting alone can change
that: an account whose gateway leaves out the numbers of a limit stays unknown for good.

**Test:**

- "Q19: an entry starts a moment after it was added, the next one once the one before is closed and two minutes have
  passed", "Q19: off, outside box mode or without a client of its own it reads nothing, asks nobody and has no timer",
  "Q19: turned off or emptied it goes quiet, and on again it goes on", "Q19: each question without room, or without an
  answer, holds the start up and says so, and the next look goes on", "Q19: what changes while the slow questions are
  asked holds the start: the settings, a pause, the host's memory", "Q19: settings changed while the start is being
  written take it back before Paseo is asked", "Q19: Try Again is held by a pause and by missing room, asked anew, and not
  by the rest after a start" in `test/queue-planner.test.ts`
- "Q19: nothing asked yet is told as not known, never as room", "Q19: an account whose numbers will never come is told
  apart from one that is only not checked yet", "Q19: of several reasons the one that has to go first is told", "Q19:
  paused stays the state while something else stops the queue too, and that is told beside it", "Q19: a setup that closed
  the starts stops the queue only for as long as nobody could have asked again", "Q19: a setup whose every closing line
  is only late is not known, not wrong" in `test/queue-status.test.ts`
- "Q19: in the whole plugin an entry starts by itself, and a turn's end, a question and an archived chat are looked at a
  moment later", "Q19: turned off, outside box mode or without a client of its own the whole plugin leaves the queue's
  file, Paseo and its questions alone" in `test/queue.plugin.test.ts`

### Q20

After a start of the plugin nothing starts before a start that was cut off was looked into and Paseo has said how every
chat of the queue is; the rest after a start goes on over the restart.
Chats that go on over a reload are left alone; one whose turn a restart cut off is *interrupted* and holds its place, not
the queue.
Nothing tells it to go on but the owner's *Continue*, which reaches the chat once however often it is pressed.
A chat of which Paseo says nothing for `UNREAD_MS` though it answers else is *unclear*, which its owner can close: nothing
that is unknown is a dead end.

**Test:**

- "Q20: after a restart nothing starts before Paseo has said how every chat is, and a turn cut off is interrupted", "Q20:
  a chat that goes on over a reload of the plugin alone is left alone, and one whose turn ended meanwhile rests", "Q20: a
  restart right after a start doesn't end the rest that follows it", "Q20: Continue tells an interrupted chat to go on,
  once however often it is pressed, and nothing does it by itself", "Q20: a chat a restart interrupted is told as such
  also when that couldn't be written at first", "Q20: a start the end of the process cut off is looked into first, holds
  the queue, and Try Again brings it home", "Q20: a chat Paseo never says anything about, though it answers else, becomes
  unclear for its owner and is no dead end", "Q20: a chat that works again takes its entry back, and one its owner stopped
  or archived is his turn" in `test/queue-planner.test.ts`
- "Q16 to Q22 over random presses, chats, room, unknown answers, …" in `test/queue-planner.properties.test.ts`

### Q21

After a write that failed the planner writes the queue once more at each look until one lands, and starts nothing before.
A write that never answers holds neither the looks nor the stop, and in the middle of a start leads to no second chat and
no second task.
A file that can't be read is left as it is, told, and read again at each look.
The stop ends what waits for Paseo, and what a start came to by then is written.

**Test:**

- "Q21: a write that fails holds the starts, the planner writes the queue once more, and it goes on", "Q21: a write that
  never answers holds neither the planner nor the stop, and once it ends the queue goes on", "Q21: a write that never
  answers in the middle of a start leaves no task sent twice and no chat made twice", "Q21: a file that can't be read is
  left as it is, told, read again with each look, and the queue goes on with it", "Q21: the stop ends a start under way
  and writes what is known of it; the next process finds out the rest" in `test/queue-planner.test.ts`
- "Q16 to Q22 over random presses, chats, room, unknown answers, …" in `test/queue-planner.properties.test.ts`

### Q22

The owner is told once that the queue stands still, once that an entry waits for him after 2 and after 24 hours, and once,
all together, of the chats a restart interrupted.
That he is told of an entry is noted first; when that can't be written nothing is sent.
What stops the queue for less than `SETTLES_MS` without an entry of its own is not told.
A push that can't be sent is logged and not tried again.
A push and a log line name the project and the number of the entry, never its title or its text.

**Test:**

- "Q22: an entry that waits for its owner is told after 2 and after 24 hours, once each, also over restarts", "Q22:
  nothing is told that couldn't be noted, so it isn't told again with every look", "Q22: chats a restart interrupted are
  told once, together, and only while they are", "Q22: a push that can't be sent is logged and not tried again, and neither
  a push nor a log line holds a title or a text" in `test/queue-planner.test.ts`
- "Q7: what the owner was told of an entry stays with its state: once each, kept while nothing changed, gone with it" in
  `test/queue-rules.test.ts`
- "Q16 to Q22 over random presses, chats, room, unknown answers, …" in `test/queue-planner.properties.test.ts`
