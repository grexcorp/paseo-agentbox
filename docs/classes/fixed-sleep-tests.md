# Tests that sleep a fixed time for background work and then assert

So they pass on an idle machine and fail on a busy one (a check, resume, program start or log line not there yet after
`settle(100)` or `wait(400)`; a test deadline a slow program start runs into, also one set by a loop that polls a
fixed number of times for a program's start or end; a test clock moved on right after a start returned, though a start
that runs out of its time limit returns while its session fetch goes on); also a claim that no call began after a time
limit, measured from one moment for several calls or while background work still reads, so a read just inside the
limit of a call that started later, or the background work's own read, counts as late

**How it is handled:**

A test waits until what it asserts holds: `until(condition, what)` in `test/harness.ts` asks every few milliseconds
and fails with `what` after `UNTIL_TIMEOUT_MS`, or the test awaits the promise the code hands back.
A test that moves a clock waits for the step the move is meant to follow (a session fetched, by its log line), not
only for the call that started it.
A test that would wait only for time to pass (an upkeep round, a retry, a time limit) runs the plugin on the manual
clock instead (`manualClock` in `test/manual-clock.ts`, handed in as `PluginDeps.time`, the plugin's one time
dependency) and advances it; a test that moves only the wall time (an expiry, a cache's age) and lets every time limit
pass as on the real clock hands in `wallAt` (`test/switchboard/harness.ts`). An advance fires every timer due by its end in one go, so a test
advances to the moment the step it waits for runs, not past the time limit of the work that step starts (a check for
leftovers started by the upkeep at its retry, whose own limit is 20 s), and gives everything the code waits on free
before it advances or awaits next. A time limit of one start, the stop or the stop's read that a test ends by hand,
apart from the others, is ended through the seam `PluginDeps.timeLimit`, as a shared clock would end all of them at
once. A plugin on the manual clock stops through `stopOnManualClock` (it moves the clock past every limit of the
stop) unless the test means the stop to wait for its owners, which it then does with no limit.
A claim that something does not happen is anchored to a step it can be observed after (a record written, a list read),
or waits a time measured in the same run with `waitAsLongAgain` (twice what the first attempt took; as long again as
the expected starts took), so a busy machine slows both alike.
A deadline set by a test applies only to the case meant to reach it, as a program's start on a loaded machine can take
seconds: in the Switchboard part's tests a time limit below `PROCESS_START_MS` on a call of Paseo's CLI (`cliMs`,
`rpcMs`, `paseoCallMs`, `turnAfterMs` and `instructionsMs`: `CLI_BOUNDS` in `test/switchboard/harness.ts`, worked out
from `BOUNDS_A_CLI_CALL`, which answers for every limit of `Limits`, so a limit added there fails the typecheck until
it says whether it bounds a CLI call) runs with the in-process fake `paseo` (`inProcess` in
`test/switchboard/stage3.ts`, or `inProcessPaseo`), whose calls start no program, so only the call meant to meet the
limit does, and `openPart` in `test/switchboard/harness.ts` refuses such a limit while a real `paseo` would start.
The runners' own tests start real programs (`test/sb-paseo-cli.test.ts`, `test/box-source.test.ts`,
`test/child-run.test.ts`); there only a program meant to meet a short limit gets it, the others the runner's own or
one their start does not reach (`limits()`, `BOX_TIMEOUT_MS`, a minute for a program the test stops), and a program
meant to meet a limit that first has to do a step the test then reads (note its pid, start a program of its own) gets
`PROCESS_START_MS` (`test/harness.ts`), as one killed before that step leaves nothing to read.
A test waits for a program's start or end by what the program leaves (its note of its start, a pid file) or by what
the runner hands back (a run's end), through `until`, never with a loop that counts to a fixed bound; and it claims
that a step started no program only after twice a whole run measured in the same test (`oneReadMs` in
`test/box-source.test.ts`, `oneRunMs` in `test/box-actions.test.ts`), as a program it started would have noted its
start by then.
A change meant to happen while a call is under way runs inside that call of the in-process fake, not in a window the
call's delay leaves.
A test that claims no call began after a time limit measures each call against the limit of the call that made it,
from a moment taken right after that call started its limit (`rpcFrom` in `test/sb-time-limits.test.ts`), and first
waits until the background work that reads the same calls has ended (the start's settings apply, by the listener
status leaving `pending`).
Fixed waits that remain are counted per file of the tests and their helpers (`test/` and its folders but the programs
in `test/fixtures/`), and the count only goes down: a fixed sleep, and a polling loop (any `for`, `while` or `do` loop
with a call of `setTimeout` or a sleep helper inside, however it ends: a count written or named, counted up or down, a
break, or the clock; only the loop of `until` itself is none), as a test waits with `until` instead; which forms the
count sees and which it misses is in the comment of `fixedWaits` (`test/harness.test.ts`).

**Covered by:**

- "an RPC whose wait for the settings applies runs out reads nothing after its limit and stores no token" in
  `test/sb-time-limits.test.ts`
- "no new fixed waits in the tests: they wait until what they assert holds", "a fixed sleep is counted whatever the
  timer runs, one whose time is named or measured is not, and code in a string or a comment is no sleep" and "a
  polling loop is counted like a fixed sleep: any for, while or do with a call of setTimeout or a sleep helper inside,
  however it ends; until's own is not" in `test/harness.test.ts`
- "the part's harness refuses a time limit below PROCESS_START_MS on a CLI call while a real paseo would start; the
  in-process fake takes any" in `test/sb-fake-paseo.test.ts`
- The fixed waits counted there remain until their tests are changed
