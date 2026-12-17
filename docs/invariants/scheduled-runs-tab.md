# The Scheduled runs tab

Code: `client/sb-runs-view.ts`, `client/sb-runs-screen.tsx`, `shared/switchboard/settings.ts`

Switchboard's Schedules tab, ported with its decisions (the questions about silent, about *Archive on finish* and
about a failed run; waiting for a first run, which here means never run (RT5); the schedules set to tidy up here
that Paseo no longer has) and its tests (`schedule-rows`, `stage-rows`, `guide`) in `test/sb-runs-view.test.ts`,
in the plugin's look (L1 to L10).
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

While Switchboard does the job (the job is not this plugin's, MT6) the tab shows what it reads and says so in one
sentence, the takeover phase's as in every tab (`phaseView` in `client/sb-phase.ts`; also while Agent Vault waits for
the port); it offers no change: every switch and button that writes is locked (the record's `settingsWritable`), and
every write is refused on the document as saved, so a change of where the job is between showing and writing changes nothing.
A messages document that is not ready is only read again here, never reset.
The tests check the view and the writes: while the job is away the view still holds the rows and questions, says it is
not `active` (`phaseView`'s `settingsWritable`) and locks every row's Tidy up; its sentence in each phase (still with
Switchboard, off, back, waiting) is the one given; and each write refuses a document saved with the job away
(`NOT_HERE`, the same document back).
That the screen locks every other switch and button by `active`, hands each write the document as saved
(`updateChanged`, D4) and only reads a document that is not ready again is read, not tested: the screens have no
automated test.

**Test:**

- "RT2: while Switchboard does the job the tab shows what it reads, says so in one sentence and offers no change"
- "RT2: the tab's one sentence is the takeover phase's, as in every tab: off on a host without Switchboard, and waiting
  points to Paseo's plugin list"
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
clock time (the summary line's *Updated*) comes from `client/clock.ts` is read, not tested (the summary line's test
checks only its shape).

**Test:**

- "RT4: the tab's view holds no prompt and no answer: no prompt key, and not the words answer or output"

### RT5

A schedule waits for its first run only while it is tidied up and has never run (`neverRan`: the list read its runs, it
has none, Paseo neither paused nor finished it); nothing Tidy up changes counts, so a schedule that has run never waits
again.
Here the tab deviates from Switchboard, which waited for a run after Tidy up was switched on (the entry's `since`).
One function decides a row's wait slot (`waitSlot`): the pill while it waits, kept empty while it never ran, else none,
and none while Switchboard does the job for one that is not tidied up (no switch can fill it); so switching Tidy up on
or off never adds or removes a row's wait line, and a schedule that has run has none.
The summary line claims only what was read (`summaryClaim`): with only the runs unread it says so and gives no count
that needs them.

**Test:**

- "RT5: a schedule waits for its first run only while it has never run, also when it ran before it was switched on"
- "RT5: a run row: the wait slot holds the pill while it waits, stays empty but kept while it never ran, and is gone
  once it ran"
- "RT5: a run row's wait slot neither comes nor goes when Tidy up is switched on or off; a schedule that has run never
  waits and has no slot"
- "RT5: while Switchboard does the job a schedule that is not tidied up keeps no wait slot: no switch can fill it"
- "with only the runs unread, the summary line says so and claims no count that needs them"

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

- "RT7: the tab and its tile at the schema's limits are made in a fixed budget: 1000, 3000 and 10000 schedules Paseo
  lists, with the document's schedules at their cap" (`underOnLongList` in `test/linear-cost.ts`)
- "RT7: the document's schedules looked up through the map made once are exactly those a walk over them finds: the
  first of an ID, and no push entry for a blank one"
