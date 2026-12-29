# Queue of tasks

Code: `server/queue/format.ts` (what the file may hold), `server/queue/rules.ts` (what is next, every change),
`server/queue/store.ts` (`QueueStore`, the file's one owner), `server/queue/start.ts` (`QueueStarter`, the one part that
asks Paseo: a start, *Try Again*, the look after a cut, *Skip*)

The owner's list of tasks, each to start a chat of its own once it is its turn and there is room.
What uses them is the [planner](queue-planner.md), which also sees to a write that fails or never answers and to a
second process of the plugin (Q16, Q17, Q21).
The store and the rules (Q1 to Q8) are in `test/queue-rules.test.ts` and `test/queue-store.test.ts`;
`test/queue-store.properties.test.ts` checks Q1 to Q7 together over random presses, starts, sights of the chats, failed
writes, ends of the process before or after any write, restarts and unreadable files.
The start (Q9 to Q12) is in `test/queue-start.test.ts`; `test/queue-start.properties.test.ts` checks it over random
starts, looks, presses, cuts and restarts, against the fake Paseo host.
That the fake refuses and knows again what Paseo does is checked case by case against the classes of the pinned
`@getpaseo/server` themselves, in `test/paseo-receipts.test.ts`.

Not covered: Paseo itself may deliver a task twice when its daemon dies while handing it over and can't read the chat's history at
its next start.
Paseo forgets a creation that ended and a message it delivered after 14 days (premise `creates-and-messages-known-again`).
An entry left that long whose chat is still there without its task can't be tried again, as Paseo refuses that chat's
create; *Skip* is the only way out of it.
A send without an answer may still reach its chat after *Skip*: one chat with one task then, which the queue no longer
follows.
A create still under way at the *Skip* may leave an empty chat behind.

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
Only when no chat with the task can come of the old ID and key any more (`spent`, Q11) does it get new ones, and with
them the project, folder, model and mode the settings say by then; the task stays.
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
What the owner was told of an entry is kept with its state and gone with it.
So is that its chat, interrupted, is told to go on.

**Test:**

- "Q7: each step is taken in its states alone, and refused in every other", "Q7: nothing seen of a chat closes its
  entry, changes its task or its start, or frees one that waits for another", "Q7: what was seen already changes
  nothing, so a look at an unchanged chat takes no press its queue", "Q7: what the owner was told of an entry stays with
  its state: once each, kept while nothing changed, gone with it", "Q7: that an interrupted chat is told to go on stays with
  that interruption, and goes with the next one" in `test/queue-rules.test.ts`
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

### Q9

A start creates the chat without its task, looks where it landed, and only then sends the task; then the entry works.
Each start, *Try Again* and look at an old start runs alone in the process, so none judges another that is under way.
The chat's ID, its key and the message's ID are in the file before Paseo is asked, and what is asked with them is the
same at every try.
That a send of the task begins (`sent`) is in the file before Paseo is asked to send it; when that can't be written,
nothing is sent.

**Test:**

- "Q9: a start creates the chat without its task, looks where it is and sends the task; the entry works", "Q9: starts
  and looks run one after another: a look asked for during a start finds it done", "Q9: what a start came to is written
  though the queue changed meanwhile" in `test/queue-start.test.ts`
- "Q9 to Q12 over random starts, looks, Try Again, Skip, cuts, restarts, and a Paseo that is slow, silent, refuses or
  forgets: …" in `test/queue-start.properties.test.ts`

### Q10

Whatever step is cut off, answers late, with an error or not at all, an entry has one chat at most and its task is sent
into it once at most.
What Paseo did not say, or not in time, is `unclear`, never a no: such a start is not gone on with by itself, and an
answer after its deadline is put away.
Each call to Paseo has a deadline and so has the whole of a start (`START_LIMITS`); the entry is not `starting` after
it, and *Skip*, refused until then, closes it without asking Paseo.
An entry found `starting` after a cut is looked for at Paseo by its ID: it works when its chat's history shows the task,
else it is unclear, and *Try Again* goes on from what is there.

**Test:**

- "Q10: a first start: cut, unanswered or late after every step, there is one chat and one task at the end", the same
  for *Try Again* after a lost create, a lost chat, a lost send, a send Paseo never got, a creation that broke off and a
  no for good (with new IDs), and for the look after a cut, "Q10: an answer after
  its deadline is put away: the late chat gets no task by itself, and the next look finds it", "Q10: Try Again joins a
  create that is still under way instead of making a second chat", "Q10: a task Paseo kept is found by the next look
  once it is delivered, also by the daemon's next start", "Q10: the whole of a start ends by its deadline, whatever
  Paseo leaves unanswered; Skip is refused until then and works from then on", "Q10: the whole of a start ends by its
  deadline though every call answers just in time", "Q10: a look that Paseo doesn't answer says so: not known is not no"
  in `test/queue-start.test.ts`
- "Q9 to Q12 over random starts, looks, Try Again, Skip, cuts, restarts, and a Paseo that is slow, silent, refuses or
  forgets: …" in `test/queue-start.properties.test.ts`

### Q11

An entry is `spent`, so that *Try Again* takes new IDs and the settings of now, only when Paseo said that the creation
ended without a chat, or that it was cut off, and has no chat with the ID when asked right after; or when the chat was
made in another project, got no task and is archived (Q12).
Never is it once a send of its task has begun (`sent`, which goes with the IDs), whatever Paseo says of the creation and
whatever the history shows, as a send may still be under way (`spentOutcome` in `server/queue/rules.ts`, the one place
that decides it).
Into a chat that was there already, *Try Again* sends only once Paseo, asked for it again with the same ID and key, says
that this chat is made; without an answer, or refused, it sends nothing and the entry stays unclear.
Paseo's word on a creation is what it reports of it (`outcomeUnknown`), not the words of its error; that there is no chat
with the ID is its one sentence for this ID (`Agent not found: <id>`), and any other error is not known.
A chat Paseo names no project for, or hides, is no chat in another project and not a missing one: it gets no task, and
nothing new is made.
A chat that is gone and may have had its task is not asked for again.
A create Paseo refuses without such a word (a chat deleted since, a key asked with something else) stays unclear, and
*Skip* is the way out.

**Test:**

- "Q11: a no for good from Paseo is spent: Try Again takes new IDs and the settings of now", "Q11: a no whose answer
  came late or was lost is asked for again, and only then spent", "Q11: a no is not spent while Paseo can't be asked for
  the chat, or has one after all", "Q11: a create the daemon died in is spent once Paseo says that nothing came of it",
  "Q11: a chat Paseo hides is not one it doesn't have: nothing new is made", "Q11: only Paseo's own sentence for this
  chat says that there's none; any other error of a hidden one is unknown", "Q11: a chat Paseo names no project for is
  not one in another project: it gets no task and stays", "Q11: a chat the owner deleted is not made again, as nobody
  can tell whether it had its task; Skip is the way out", "Q11: a chat whose creation Paseo never closed, deleted
  once it had the task, is not made again", "Q11: a chat whose creation Paseo never closed, deleted before a send began,
  is spent: Try Again makes one anew", "Q11: a chat that may have had its task and is gone is not asked for again, also
  when Paseo has forgotten its creation", "Q11: Try Again sends into a chat that's there only once Paseo says again that
  the chat is made", "Q11: that a send begins is in the file before Paseo is asked, and nothing is sent when it can't be
  written", "Q11: a chat in another project gets no task and is archived; Try Again makes one anew" in
  `test/queue-start.test.ts`
- "Q11: once a send of its task has begun, a chat's IDs are never spent, whatever a start came to" in
  `test/queue-rules.test.ts`
- "Paseo and the fake, a creation: …", "Paseo and the fake: the history of a chat that isn't there fails with the one
  sentence for its ID" in `test/paseo-receipts.test.ts`
- "Q9 to Q12 over random starts, looks, Try Again, Skip, cuts, restarts, and a Paseo that is slow, silent, refuses or
  forgets: …" in `test/queue-start.properties.test.ts`

### Q12

*Try Again* sends the task only once the chat's whole history was read and shows it neither by its message's ID nor by
exactly its text; a history that can't be read whole sends nothing.
So it is not sent twice either when Paseo has forgotten the message.
A chat that is not to be used, a skipped entry's or one made in another project, is archived only once its whole history
shows no message of anyone and nothing runs in it.
Else it stays open; an entry whose chat is in another project then stays unclear, and *Skip* is the way out.

**Test:**

- "Q12: a task Paseo has forgotten is not sent again while the history shows it, by its ID or by its text", "Q12: a task
  Paseo has forgotten is not sent while its history can't be read whole", "Q12: a history that changed while it was read
  is not read whole", "Q12: the owner's own messages are no task: the task is sent behind them", "Q12: Skip archives the
  chat only when nobody ever wrote to it, all of it was read and nothing runs in it", "Q12: a chat in another project is
  archived only when nobody ever wrote to it, all of it was read and nothing runs in it; else it stays, and Skip is the
  way out" in `test/queue-start.test.ts`
- "Paseo and the fake, a message: …" in `test/paseo-receipts.test.ts`
- "Q9 to Q12 over random starts, looks, Try Again, Skip, cuts, restarts, and a Paseo that is slow, silent, refuses or
  forgets: …" in `test/queue-start.properties.test.ts`
