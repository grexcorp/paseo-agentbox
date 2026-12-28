# Room for a chat of the queue

Code: `server/queue/room.ts` (`QueueRoom`: the chats, the box's memory, the host's memory),
`roomForStart` in `server/claude-accounts.ts` (the Claude account, C17), `server/open-agents.ts` (Paseo's list of agents)

What the [queue of tasks](queue.md) asks before each start, beside itself.
In `test/queue-room.test.ts`; asked by the [planner](queue-planner.md).
Each question has three answers: room, none with its reason, unknown with why.
Whatever fails, comes late or makes no sense is unknown, which starts nothing (Q5).
Asking itself moves, starts and tells nothing.
A check of an account made for it counts like any other: it is kept, and an agent that waited for that account goes on by
it (C17).
A list of boxes or numbers that can't be read are logged as at any other read.
Each question ends within `ROOM_LIMITS.answerMs`, and one without an answer leaves the others theirs.

Not covered: a chat whose turn is over while a subagent of it runs on counts as resting, as Paseo's list doesn't say so.
Only chats started by hand are concerned: one of the queue holds its place until the owner closes its entry.
A chat started by hand between the count and the start makes one more than the limit; so may a chat Paseo doesn't list,
as its workspace is in no project.
Room is what is free at the start: chats at work may need more together later.

### Q13

At work, and counted, is every chat of the host that Paseo lists, whoever started it, that runs a turn, starts, waits for
an answer, has a turn to come or has something running in the background (`works` in `server/agent-reopen.ts`); a
heartbeat alone is none.
One that rests, has no process or is archived doesn't count.
Every chat that holds a place of the queue counts too, whatever it does, and each chat once.
The entry that is to start counts neither with its place nor with its chat.
The places are read after the list, so an entry closed meanwhile holds none.
The list is read whole, from the oldest chat to the newest, so none that does something meanwhile moves to a page read
already; a page that fails or is late, or a list without an end, makes the number unknown.

**Test:**

- "Q13: what counts as a chat at work: one that works, starts, waits for an answer, has a turn to come or something in
  the background; none that rests, is closed or archived", "Q13: the chats are counted over all pages of the list, each
  once with the places the queue holds", "Q13: an entry tried again counts neither with its place nor with its chat, so
  Try Again works at the limit", "Q13: the places are those the queue holds once the list is read, not before", "Q13: a
  list that fails, does not end, says there is more without saying where, or comes late is unknown, never room", "Q13: a
  chat that does something between two pages is in the list all the same", "Q13 to Q15: a question that gets no answer is
  unknown once its time is up, and the others keep theirs" in `test/queue-room.test.ts`

### Q14

The host has room when what the kernel says programs can still get (on Linux `MemAvailable`) is at least the memory asked
for; a number that can't be one of a running host is unknown.
It is read at once, without waiting for anything, so it can be asked last.
The box of the project's folder has room when it doesn't run, or when what it may use less what its programs hold, the
swapped memory with it, is at least the memory asked for, or half of what it may use where that is less.
Its numbers are those its limits go by (`memoryNow` of `Boxes`, B44): a box is at rest only by a list of boxes read whole
that says so, and one in any other state without numbers is unknown.

**Test:**

- "Q14: the host has room from the memory asked for on, by its number of now; a number that makes no sense is unknown",
  "Q14: without a stand-in the host's own number is read", "Q14: a box that runs needs the memory asked for free, a
  small one half of what it may use; one at rest has room", "Q14: a box whose numbers are not known is unknown, with
  why, never one at rest", "Q13 to Q15: a question that gets no answer is unknown once its time is up, and the others
  keep theirs" in `test/queue-room.test.ts`

### Q15

The account is judged for what the start is made with: an entry tried again keeps the project, the model and the chat of
its first start until no chat can come of them, then those of now count (`applyStart`).
The account's own rule is C17.

**Test:**

- "Q15: the account is asked for the project, the model and the chat the start is made with", "Q13 to Q15: a question that
  gets no answer is unknown once its time is up, and the others keep theirs" in `test/queue-room.test.ts`
