# Queue of tasks

Code: `server/queue/format.ts` (what the file may hold), `server/queue/rules.ts` (what is next, every change),
`server/queue/store.ts` (`QueueStore`, the file's one owner)

The owner's list of tasks, each to start a chat of its own once it is its turn and there is room.
These are the store and the rules alone: nothing of the plugin uses them yet, and nothing here asks Paseo.
In `test/queue-rules.test.ts` and `test/queue-store.test.ts`; `test/queue-store.properties.test.ts` checks Q1 to Q7
together over random presses, starts, sights of the chats, failed writes, ends of the process before or after any
write, restarts and unreadable files.

Not covered: that no chat comes twice at Paseo itself, and that a task is sent once; the part that asks Paseo holds
that, on what it is handed here.

### Q1

The queue is one file, `queue/queue.json` in the plugin's data folder, written by `QueueStore` alone through
`DataFolder` (folder 0700, file 0600) and never read from anywhere an agent can write.
The store looks at the file at its first read and after a write that failed, and once it could not be read then, again
on request; in between it goes by the queue it holds, and its next write replaces whatever the file has become.
A file that is there at such a look and cannot be read (another user's, open to others, a link, no plain file, too
large, no answer within 10 s, no queue, or one that does not hold together) is never an empty queue: nothing is changed,
nothing starts, nothing is written over it, until it is read again on request and is a queue.
Only while there is no file is the queue empty; one that after a failed write is missing, or older than the queue the
store knows, is unreadable.

**Test:**

- "Q1: no file is an empty queue; the first change makes the folder and the file for the plugin's user alone", "Q1: a
  file that cannot be read is never an empty queue: nothing is changed or started, and the file stays as it is", "Q1:
  once the file can be read again, the queue goes on with it, on being asked to read it again", "Q1: a read without an
  answer in time counts as failed, and its late answer for nothing", "Q2: after a failed write, a file that went
  missing or is an older one is not the queue: it is unreadable, not empty" in `test/queue-store.test.ts`
- "Q1: a file that is no queue, or one that does not hold together, is none" in `test/queue-rules.test.ts`
- "Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: …" in
  `test/queue-store.properties.test.ts`

### Q2

A change names the revision of the queue it was decided on; when the queue is another one by the change's turn, it is
refused and changes nothing.
Changes run one after another, each decided right before its write.
An end of the process at any point leaves the queue from before a change or the one after it, never a part.
What a change answers is what the file holds: saved, unchanged, refused, not saved, or not known; after a write that
failed nothing starts until one lands.

**Test:**

- "Q2: of two changes decided on one queue the first counts; the second is refused and changes nothing", "Q2: a write
  that fails changes nothing, is told, and holds all starts up until one lands", "Q2: a write that failed after it
  landed is saved; with a file nobody can read then, it is not known" in `test/queue-store.test.ts`
- "Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: …" in
  `test/queue-store.properties.test.ts`

### Q3

A start is in the file, with the chat's ID, its key and all it is asked with, before it is handed out, and each
reservation is handed out once at most: by the store itself, in the same run of code as its last look at the pause, the
changes waiting for their turn and the room.
One found in the file after a restart is handed out to nobody.
When that last look says no, the queue goes back to what it was, revision included, so a pause, a change or a deletion
asked for meanwhile is decided on the queue its caller saw, and Paseo was never asked.

**Test:**

- "Q3: a start is in the file before it is handed out, once; its answer keeps no change waiting", "Q3: a pause, a
  change or a deletion while the start is reserved comes first: nothing starts, and it is decided on the queue its
  caller saw", "Q3: room that is gone, unknown or cannot be told once the start is reserved takes it back", "Q3: a
  reservation that could not be written, or not be taken back, is handed out to nobody", "Q3: a start that throws as
  it is handed out stays reserved, and the queue goes on" in `test/queue-store.test.ts`
- "Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: …" in
  `test/queue-store.properties.test.ts`

### Q4

An entry that waits for another starts only once the owner closed that one (*Merged*, *Done*, or *Skip* with the
others to start), however long that takes.
After a *Skip* without that, it stays until the owner says anew what it waits for; its text or its place changes
nothing.
An entry waits only for an open one above it.
What waited for a removed or moved one waits for what that one waited for, or for the one above it when it didn't wait;
a moved one waits for the one above its new place, and the one below it for it.

**Test:**

- "Q4: a new entry waits for the one above it, or for none when the owner says so", "Q4: only Merged and Done, and Skip
  with the others to start, let the waiting entry start", "Q4: what waited for a removed entry waits for what that one
  waited for", "Q4: a moved entry leaves the line and joins it at its new place, so what ran one after another still
  does", "Q4: an entry that waits further up keeps that when another is put right above it" in
  `test/queue-rules.test.ts`
- "Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: …" in
  `test/queue-store.properties.test.ts`

### Q5

Nothing starts unless every question is answered with room: turned on, setup, chats, the host's memory, the box's
memory, the Claude account.
*Unknown* is an answer of its own, told apart from *none*; an answer left out counts as unknown.
A pause, a start under way, a start not made and a chat nobody knows finished each hold all the planner's starts up.
*Try Again* is the owner's own press: a pause and an answer without room hold it, a chat nobody knows finished does not.
Only the first entry that waits for none starts; an entry holds its place until the owner closes it.
Its own place never counts against its own start or *Try Again*, so these work at the limit too.

**Test:**

- "Q5: every answer must be room: none and unknown each hold a start up, and are told apart", "Q5: a pause, a failed
  write, a start under way, a start not made and a chat nobody knows finished hold all the planner's starts up; of these
  only a pause holds Try Again", "Q5: only the first entry that waits for none starts, with the values of its start
  whole", "Q5: an entry holds its place until it is closed, but none against its own start" in
  `test/queue-rules.test.ts`
- "Q5: at a limit of one chat an entry's own place refuses neither its start nor Try Again" in
  `test/queue-store.test.ts`
- "Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: …" in
  `test/queue-store.properties.test.ts`

### Q6

*Try Again* starts the same chat once more: the same ID, key, project, folder, model, mode and task, so Paseo knows it
for the first try.
Only when no chat can come of the old ID and key any more (`spent`) does it get new ones, and with them the project,
folder, model and mode the settings say by then; the task stays.
Nothing but the owner's press starts an entry a second time.

**Test:**

- "Q6: Try Again keeps the chat's ID, its key and all it was asked with; once no chat can come of them any more, it
  takes new ones and the settings of now" in `test/queue-rules.test.ts`
- "Q6: Try Again hands the same start out once more, and says so" in `test/queue-store.test.ts`
- "Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: …" in
  `test/queue-store.properties.test.ts`

### Q7

Each step is taken in the states it is meant for and refused in every other.
What is seen of a chat moves its own entry between working, needing the owner and resting; it never closes one, never
changes a task or a start, and never frees an entry that waits for another.
What was seen already writes nothing.

**Test:**

- "Q7: each step is taken in its states alone, and refused in every other", "Q7: nothing seen of a chat closes its
  entry, changes its task or its start, or frees one that waits for another", "Q7: what was seen already changes
  nothing, so a look at an unchanged chat takes no press its queue" in `test/queue-rules.test.ts`
- "Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: …" in
  `test/queue-store.properties.test.ts`

### Q8

At most `MAX_ENTRIES` entries are open and the newest `CLOSED_KEPT` closed ones are kept; no number is given twice.
One skipped as *Not started* keeps its text, as nothing shows that a chat has it; every other closed one is kept without
it, as its chat holds it.
A title or a task's text that is empty or too long is refused, never cut; what Paseo said of a failure is kept on one
line and cut.
The largest queue there can be stays under the largest file that is read.

**Test:**

- "Q8: a title or a text that is empty or too long is refused, never cut; what was said of a failure is cut", "Q8: an
  entry skipped before a chat is known to have its task keeps its text, any other is closed without it", "Q8: at
  most MAX_ENTRIES are open and the newest CLOSED_KEPT closed ones are kept, a number is never given twice, and the
  largest queue stays under the largest file read" in `test/queue-rules.test.ts`
