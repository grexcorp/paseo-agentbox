# The Scheduled runs tab

Code: `client/sb-runs-view.ts`, `client/sb-runs-screen.tsx`, `shared/switchboard/settings.ts`

Switchboard's Schedules tab, ported with its decisions (the questions about silent, about *Archive on finish* and
about a failed run; waiting for a first run, which here means never run (RT5); the schedules set to tidy up here
that Paseo no longer has) and its tests (`schedule-rows`, `stage-rows`, `guide`) in `test/sb-runs-view.test.ts`,
in the plugin's look (L1 to L27).
Its writes are functions applied to the messages document as saved by then (`setSchedule`, `removeSchedule`,
`setPush`, `confirmSilent`), written one at a time through `updateChanged`; every control that writes is locked while
one runs.

### RT1

Every write of the tab is safe on any messages document: refused, it gives the same document back (nothing is written)
with one sentence why, or `NOT_HERE` while the job is not this plugin's (worded by the app in its phase's sentence,
MT1); otherwise a document that reads back as written (within every cap, every ID and time as the document keeps it),
changed only in `schedules` and `silentConfirmed`, and doing what it says.

**Test:**

- "RT1: every write is safe on any document: refused, it gives the same document back; else one that reads back as
  written, changed only in its schedules and answers"

### RT2

While the job is turned off (the job is not this plugin's, MT6) the tab shows what it reads and says so in one
sentence, the phase's as in every tab (`phaseView` in `client/sb-phase.ts`; also while Agent Vault is starting the
job); it offers no change: every switch and button that writes is locked (the record's `settingsWritable`), and
every write is refused on the document as saved, so a change of where the job is between showing and writing changes nothing.
A messages document that is not ready is only read again here, never reset.
The tests check the view and the writes: while the job is away the view still holds the rows and questions, says it is
not `active` (`phaseView`'s `settingsWritable`) and locks every row's Tidy up; its sentence in each phase (off,
starting) is the one given; and each write refuses a document saved with the job away (`NOT_HERE`, the same document
back).
That the screen locks every other switch and button by `active`, hands each write the document as saved
(`updateChanged`, D4) and only reads a document that is not ready again is read, not tested: no test draws the screens.

**Test:**

- "RT2: while the job is turned off the tab shows what it reads, says so in one sentence and offers no change"
- "RT2: the tab's one sentence is the phase's, as in every tab: off where it was turned off, and starting says the
  Messages tab tells what it waits for"
- "RT2: every write is refused while the job is not here, with the code NOT_HERE, and writes nothing"

### RT3

The push about a schedule an agent set up (`data.kind` is `SCHEDULE_PUSH_KIND`) opens the Messages tab; any other push
is left to Paseo's own target.

**Test:**

- "RT3: the push about a schedule an agent set up opens the Messages tab; any other push is left to Paseo's own target"

### RT4

The tab shows schedule names, projects, rhythms and outcomes only, never a prompt or a run's answer (the schedule list
carries none); a clock time only through `client/clock.ts`.
The test checks that the view of a schedule with five reports holds no `prompt` key and no word answer or output; that
the view holds nothing else rests on the list's type, which has no field for a prompt or an answer, and that its one
clock time (*Updated* in the list's head) comes from `client/clock.ts` rests on `readAgainView`
(`client/read-again.ts`), which writes it for every tab.

**Test:**

- "RT4: the tab's view holds no prompt and no answer: no prompt key, and not the words answer or output"

### RT5

A schedule waits for its first run only while it is tidied up and has never run (`neverRan`: the list read its runs, it
has none, Paseo neither paused nor finished it); nothing Tidy up changes counts, so a schedule that has run never waits
again.
Here the tab deviates from Switchboard, which waited for a run after Tidy up was switched on (the entry's `since`).
A row says that its schedule never ran as text in its quiet line (*Daily at 7:00 AM · no run yet*), tidied up or not, so
switching Tidy up on or off changes nothing of what the row says of its runs.
The list's head counts only what was read (`summaryClaim`): with only the runs unread a notice says so, and no count is
given that needs them.

**Test:**

- "RT5: a schedule waits for its first run only while it has never run, also when it ran before it was switched on"
- "RT5: a schedule that never ran says so as text in its row, tidied up or not; the head counts those that wait"
- "RT5: a run row says the same of its runs when Tidy up is switched on or off; a schedule that has run never waits"
- "with only the runs unread, a notice says so and the head claims no count that needs them"

### RT6

Who set a schedule up is said only as far as its mark was checked: an agent's (always tidied up, deleted in
Connections), the owner's (*You, in Paseo*, with its Tidy up switch), or, where the private folder that holds the marks'
secret can't be used and its name carries a mark, neither: the schedule list says `unchecked`, the tab says it can't be
told, and its Tidy up stays locked.

**Test:**

- "A-N6: with the private folder refused, the list still answers, with no schedule told as an agent's, and one with a
  mark not told as the owner's either" (`test/sb-schedule-list.test.ts`)
- "A-N6: a schedule whose mark could not be checked is neither an agent's nor the owner's: not You, in Paseo, its Tidy
  up locked, tidied up only as the document says" (`test/sb-runs-view.test.ts`)

### RT7

The tab and its tile look each schedule Paseo lists up in the document's schedules through a map made once per view
(`runsDoc` in `client/sb-runs-view.ts`, `scheduleEntries` in `shared/switchboard/settings.ts`), the first entry of an ID
as a walk meets it (a push read for a blank ID finds none, as `enabledSchedule` says), never by a walk over the
document's schedules per schedule; so their work is linear in Paseo's list, which has no cap.

**Test:**

- "RT7: the tab, its tile and the Hide Question's write are made in linear time: 1000 and 10000 schedules Paseo lists,
  with as many of the document's schedules and answers grown past their cap" (`linearOnLongList` in
  `test/linear-cost.ts`)
- "RT7: the document's schedules looked up through the map made once are exactly those a walk over them finds: the
  first of an ID, and no push entry for a blank one"

### RT8

The tab is one section with one list (`Section`, `List`, L26), in which every schedule stands exactly once: those that
need a look first, then those set to tidy up here that Paseo no longer has, then the others, each group in Paseo's
order, so the list stands the same when it is read again.
A schedule that needs a look says what to do in its second line, and the question in full in what its row opens; its
switch stands at the right under *Tidy up*, which stands once over the switches, each read with its schedule's name.
The list's title counts what there is, never a count of zero.
How to set a schedule up, with the button that copies the sentence, stands behind the info sign after the title, open at
first while Paseo lists no schedule: then its card says so in its first line, and a card of its own does only once it is
closed.
What became of a write stands in the row it was asked for in: that it runs in its second line, and why it failed under
it.
No line of the tab starts with a middle dot where it breaks (`dotsHeld`), nor one of the threads screen.

**Test:**

- "each schedule stands once in the list: those that need a look first, then the gone, then the others, each group in
  Paseo's order, the same when read again"
- "Needs a look: the questions of enabled schedules and the schedules that are gone, each with its advice; the head
  counts them"
- "the head counts only what there is: no count of zero, and nothing at all where there is nothing to count"
- "F22: without schedules the tab has no count, only the empty card's sentence; with one it counts"
- "F22: without schedules that there is none stands in the card of the steps, open by itself, and in a card of its own
  only once the steps are closed: never two cards"
- "what became of a write stands in the row it was asked for in: each write names its row, every row says that its write
  runs and why it failed, and a toast says only what was copied"
- "no line starts with a middle dot where it breaks: each dot is held to the words before it, in the heads, the rows and
  the facts of Scheduled runs and in the heads and rows of the threads"
- in `test/look.test.ts`: "L26: a list's switch stands at the row's end with its full name read aloud, its word once
  over the column and never read; an explanation stands behind the info sign after a section's title"
