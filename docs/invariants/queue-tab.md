# The Queue tab

Code: `server/queue/calls.ts` (the calls and their checks), `server/queue/settings.ts` (`QueueSettingsStore`, the file of
the settings), `shared/queue-rpc.ts`, `client/queue-view.ts` and `client/queue-texts.ts` (every word),
`client/queue-read.ts` (when it asks), `client/queue-screen.tsx`, `client/queue-settings.tsx`,
`client/queue-dialogs.tsx`

The way of the owner into the [queue of tasks](queue.md) and its [planner](queue-planner.md): the calls, what is set, and what
the tab says.
The tab derives nothing of the queue itself: every state, cause and reason comes from the daemon (`QueueStatus`, found out
in `test/queue-status.test.ts`), and it has the plugin's look (L1 onward).

Not covered: that Paseo names who calls rightly is its own to see to.
It names no agent for a call over a connection an agent opened itself ([Security](../security.md#queue-of-tasks) says what
keeps an agent out).
No test runs a call through a real Paseo 0.23.0, whose word on the caller the tests hand over as its types have it.

### Q23

What is set for the queue is one file of the plugin's own beside the queue's (0600, in its folder), never a settings
document of Paseo's, which is written without the plugin being asked.
Without a file the queue is off and nothing is chosen; one that can't be read or isn't valid is told as that, never as the
defaults, and only the defaults may be written over one that isn't valid.
A change names the settings it was decided on.
A write without an answer in time is not known, and no other begins before it has ended.

**Test:**

- "Q23: without a file the queue is off and nothing is chosen; a change writes one for the plugin's user alone, and is
  told", "Q23: of two changes decided on the same settings the first counts, and the second is refused and writes nothing",
  "Q23: a file that is no settings is told as not valid, never as the defaults, and can be put back to them", "Q23: a file
  others can open, or that is a link, is refused as unreadable and nothing is written over it", "Q23: a write that fails
  leaves the old settings and says so; one that failed after it landed is saved", "Q23: a write without an answer in time is
  not known, no other begins before it has ended, and its end is told" in `test/queue-settings.test.ts`

### Q24

Every change, of an entry or of the settings, goes through only once five checks have passed on the daemon: box mode, a
setup that closes no starts, a call Paseo puts down to a person's app, the right
`daemon.manage`, and the revision there is now.
What a check can't find out is a no, and a call that is refused changes nothing and gives its reason.
A read passes the third and the fourth.
Neither a title nor a text of an entry gets into a log line, an error or an answer to a change.

**Test:**

- "Q24: with all five checks passed each change goes through, or is refused for what the queue itself says", "Q24: without box
  mode no change goes through", "Q24: while the setup closes
  starts, or doesn't say whether it does, no change goes through", "Q24: a call that is not from a person's app, or that Paseo
  doesn't say it is, changes nothing and reads nothing", "Q24: a change decided on an older queue, or on older settings, is
  refused and changes nothing", "Q24: a title or a task that is empty or too long, and one entry too many, are refused in the
  answer", "Q24: neither a title nor a text of an entry gets into a log line, an error or an answer to a change" in
  `test/queue-calls.test.ts`

### Q25

The queue is set only to a project Paseo says it has, and turned on only with a project, a model, a mode and the Claude
gateway chosen.
The list carries the start of a long task alone; the whole one is read by its number.
A look the tab asks for goes on in the background and never holds the answer up.
Settings changed while they are read are read once more, and never told as ones that can't be read.

**Test:**

- "Q25: settings changed while they are read for the tab are read once more, never told as ones that can't be read", "Q25: the
  queue takes only a project Paseo has, and is turned on only with a project, a model, a mode and a gateway", "Q25:
  the list carries the start of a long task alone, and the whole one is read by its number", "Q25: a look for the tab measures in
  the background, with the queue off and nothing chosen too, and what it lacks is told without one" in
  `test/queue-calls.test.ts`

### QT1

Every state of the queue and every cause that stops it has a sentence in the status row, and what it means and what to do
once the row is opened, naming only a button that is there.
A number that isn't known is said to be not known, never as full or free, and the head says that not everything could be read.

**Test:**

- In `test/queue-view.test.ts`: "QT1: every cause that stops the queue has the design's sentence in the status row, and says
  there what to do", "QT1: running, paused and off say what the design says, and what isn't known is said, never as full or
  free", "QT1: a queue that can't be saved names the button its row has, also while it is paused or off", "QT1:
  the Claude account's room is told, also why it won't be known by waiting", "QT1: the head says that not everything could be
  read, of what the tab should show alone"

### QT2

Every state of an entry, and every reason one waits for, has its words, its sign and its button.

**Test:**

- In `test/queue-view.test.ts`: "QT2: every reason an entry waits for has the design's sentence", "QT2: every state of an entry
  has the design's words, button and sign", "QT2: how long a start may take, and how long the queue rests after one, is said
  as it is set"

### QT3

An opened entry says what is known of it, what its buttons do, and has them in one order.
At most one button of the tab is the main one: that of the entry in the way, else of the first that waits for the owner.
In an app that gives a tab no way to a chat, no button leads to one.

**Test:**

- In `test/queue-view.test.ts`: "QT3: an opened entry says what the design says, and has its buttons in the design's order",
  "QT3: the main button is that of the entry in the way, else of the first that waits for the owner, never beside another one",
  "QT3: in an app that gives a tab no way to a chat no button leads to one, and every other one stays"

### QT4

What is to be done in another tab or on the Box mode screen first stands above everything, and what the daemon would refuse then can't be pressed.
Beside *Turn On* stands what starts then, as *Reset…* leaves the entries, or what keeps everything from starting. The daemon
doesn't say of a queue that is off whether it is paused too, so what would start is said to do so unless it is paused.
A closed entry says how and when, and which one still holds its task.

**Test:**

- In `test/queue-view.test.ts`: "QT4: what is to be done first is told in its order, and locks what the daemon refuses", "QT4:
  the queue can be turned on once nothing is to be done first and all three are chosen, the model also as shown", "QT4:
  beside Turn On stands which entry starts then, and that nothing does only where none is open", "QT4: what
  stands beside Turn On holds after the press, also of a queue that is paused, stopped or waits for its owner", "QT4: the closed
  entries say how and when, the newest first, and which still hold their task"

### QT5

Every answer to a press has a sentence where it was pressed, and only one that went through has none.
*Read Again* went through only once the queue could be read.
That it still can't be read or saved goes with the button it asks to press, as the queue also gets there by itself.

**Test:**

- "QT5: every answer to a press has a sentence of the design under its row, and only one that went through has none" in
  `test/queue-view.test.ts`
- "QT5: that the queue still can't be read or saved is said only as long as its row offers that press" in
  `test/queue-view.test.ts`
- "QT5: Read Again went through only where the queue could be read then" in `test/queue-read.test.ts`

### QT6

The dialogs say who waits for whom after the press, as the daemon does it: both go by `shared/queue-order.ts`.
*Edit…* names as chosen what the entry really waits for, and one that waits for its owner's word can always be given it.
What a dialog takes as typed the daemon takes too.
That an entry is gone, or that the queue can't be read, is the daemon's answer to the change, never told from a task it did
not give.

**Test:**

- In `test/queue-view.test.ts`: "QT6: the dialogs say who waits for whom after the press, as the daemon does it", "QT6: Edit
  offers when an entry starts, and names as chosen what it waits for now, also where another entry stands between", "QT6: an
  entry whose one before was skipped can be told to start, also as the first of the list, and nothing is chosen for it", "QT6:
  what a dialog takes as typed the daemon takes too, and only what was changed is sent", "QT6: Delete says that what waited for
  an entry waits for the owner's word then, where that one did", "QT6: Save in Edit Entry says of an entry deleted
  elsewhere that it is gone, and that it can't be read only where that is so"

### QT7

The Overview's row says of the queue what its tab says, and measures nothing for it.

**Test:**

- "QT7: the Overview's row says of the queue what its tab says" in `test/queue-view.test.ts`

### QT8

The tab asks only while it is open, has the daemon measure when it opens and once a minute, and at *Check Again* also has a
file read again that could not be read.
A change without an answer is not known, never done and never undone; what the call failed with is not shown or logged, as it
may quote what was sent.

**Test:**

- "QT8: the tab has the queue looked at when it opens and once a minute after, and asks without it between", "QT8: Check Again
  looks anew, also at a file that could not be read, and ends once that is done, or not at all when it takes too long", "QT8: a
  change without an answer is not known, never done and never undone" in `test/queue-read.test.ts`
