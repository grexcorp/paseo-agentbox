# The threads screen

Code: `client/sb-threads-view.ts`, `client/sb-threads-screen.tsx`, `index.client.tsx`

Switchboard's threads screen, ported with its rows and its test (`thread-rows`) in `test/sb-threads-view.test.ts`, in
the plugin's look (L1 to L27, the strong card line): the threads of the last 7 days, open ones first (those in error
first, then newest first), finished ones (archived, or at rest and done) folded away.
A thread is one row of a list (L26): the mark of the project its agent works in, its title, a hint (its two projects,
age, replies left, that it is marked done, the sender unless it is open) and its message agent's state in one pill, none
once it is done.
The Messages tab's row *Threads* and the Overview's Messages tile count the threads with the same view model.
The screen only reads, so it shows the same whoever does the job; while this plugin does not do it, it says so in the
phase's one sentence (`phaseView`, as RT2), and once it does, that messages are off while they are.

### TH1

A list read only in part is never shown: the part refuses a list it could not read whole, and a read that failed wins
over the list read before it (`threadsRead`), so the screen shows the error and no thread, and the Messages tab's row
and the Overview's tile claim no count. The error is never folded away: its section folds only while there is none.

**Test:**

- "TH1: a thread list read only in part shows the error, never a part of the list: a failed read wins over the list read
  before it"
- "TH1: why the threads can't be read is never folded away: the section that says it folds only while it says none"

### TH2

The screen holds titles, project names and states only, never a message or reply text: a thread row of the RPC carries
none.

**Test:**

- "TH2: the screen never holds a message or reply text: a thread row carries none, only a title, project names and
  states"

### TH3

The screen is registered once, with a sidebar footer row and an entry in Paseo's search that open it, both named as
its title (*Threads*), and the Messages tab's row *Threads* opens it too; a row opens its message agent through Paseo's
navigation and is no button where the app has none.
The sidebar row and the search's entry are there only while there is something to see: messages are on here, or a thread
of the last 7 days is left. Until the host has answered, the row stands as it stood last on this device, and a read that
fails takes neither away.
The search hears it from the row at once; where the row is hidden in Paseo's sidebar, it asks by itself every 5 minutes.
Paseo writes the screen's title over it, so the page does not say it again.

**Test:**

- "TH3: the screen is registered once: a sidebar footer row and an entry in the search named as its title open it, and a
  row opens its agent"
- "TH3's check of the registration reads code, not text: a registration kept only in a comment and replaced fails it,
  and one written in another key order passes"
- "the page never says Threads again: Paseo writes the screen's title over it, and no head or title of the page is that
  word"
- "B304: Threads stands in the sidebar only while there is something to show; until the host answers it stands as it
  stood last on this device"
- "B304: the sidebar's row asks the host also while the messages settings can't be read, as threads may be left; only
  while they load it waits"
- In `test/sb-threads.test.ts`: "B304: Threads has something to show while messages are on, and once they are off while
  a thread of the last days is left"
- In `test/search.test.ts`: "B304: Threads is in the search only while there is something to show: asked by
  itself now and again and as the sidebar's row hears it; a failed read and an end change nothing"

Not covered by a test, seen only in a real Paseo: the sidebar row and the search's entry, the screen's
scrolling, and a row opening its agent.

### TH4

The screen and the Messages tab's row are linear in the threads Paseo lists, but for their one sort by time
(`threadGroups`), so `threadsView` and `threadsCard` stand in a cost test with the threads far past any real host
([more-than-linear-work.md](../classes/more-than-linear-work.md)).

**Test:**

- "TH4: the screen and the Messages tab's card are made in linear time: 1000 and 10000 threads Paseo lists, in every
  state and no order, with as many of the document's schedules and routes grown past their cap" (`linearOnLongList` in
  `test/linear-cost.ts`)
