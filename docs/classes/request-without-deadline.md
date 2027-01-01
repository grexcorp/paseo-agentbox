# A request of Paseo with no deadline for the whole of it

So it outlives the 30 s Paseo gives one request: a sum of bounded steps, a shared queue, or a call with no bound; also
a remaining time with a floor (a time limit raised to a least amount once it has run out, so a fast call begins after
it and the flow decides and writes on), and a bound only stated, not measured (a handler's `HookShare.boundMs` that
nothing checks it keeps)

**How it is handled:**

By structure: every request passes one place that bounds it, every remaining time is one of the plugin's lifetime, and
work that runs on past its answer is registered with the lifetime and counted by its stop (`Lifetime.own`,
`Registration.background`); the tests below hold the values, with RB4's registration source check and the lint rule
`invariant/raw-time`.
The budget sits at the one place every registration passes, `PluginStop.host` in `server/stop.ts`:
`PASEO_REQUEST_BUDGET_MS` (25 s, below Paseo's 30 s).
An RPC or a usage read answers "The plugin did not answer in time" once it has run out; each hook handler is
registered with its share (`HookShare`, required: a share left to be the rest of the budget once fell below its
handler's own limit, the Switchboard part's `turnAfterMs` of 20 s after the Claude accounts' 10 s, as they were then)
and answers `undefined` once that has run out, or throws for a launch hook (`LaunchHook`, a hook whose answer can
carry `env`, named by type), so Paseo fails the launch rather than start it without its session, and registering
throws when the shares of one hook's handlers together pass the budget, as Paseo calls one plugin's handlers of a hook
one after another in one request.
Either way the work runs on, counted by the stop.
Work longer than a request runs after the answer as background work the stop counts (`Registration.background`: a
switch's reopening after a failed turn) or waits a bounded time (a check's wait for the resumes its checks let go on;
opening an agent again and telling it to go on).
A source check fails on `handle` or `addHook` reached anywhere but on that host.
Every hook registration names the handler's own bound (`HookShare.boundMs`, from the constants of its time limits: a
launch's `HOOK_BUDGET_MS`, an agent's account decision at its open, `OPEN_ACCOUNT_MS`, the read of the settings
included, the Switchboard part's `turnAfterMs` with the one write that may be under way then), and registering throws
unless that bound and `HOOK_MARGIN_MS` stay within its share, so a handler's own failure path still decides first and
a raised constant fails at the start; the Switchboard part's hook handlers take both from their limits in one place
(`hookShares` in `server/switchboard/limits.ts`), so a limit that does not fit fails the registration; a handler whose
work may take longer hands it on with `answerWithin` and answers within its bound.
The Switchboard part's RPCs keep to `rpcMs`; an open past its account's bound decides with what it knows, and nothing
of it runs later.
Every remaining time lives in the plugin's lifetime (`Lifetime` in `server/lifetime.ts`, with its deadlines in
`server/deadline.ts`), on the monotonic time of the one `Clock` the plugin is given (`PluginDeps.time`,
`server/time.ts`), as the share's timers are (a wall clock set back during a turn once let the turn handler's reads run past
`turnAfterMs` and its share): a `Deadline` started with its limit gives each call the smaller of its own limit and
what is left, and once it has run out it fails closed with no floor (no limit is given, no call begins, a signal is
already aborted; a floor of 1 ms once let fast reads after `turnAfterMs` decide and write on to twice the turn
handler's bound, and the connection test's 500 ms let it fetch a session after its total); its one exception is
`cleanup`, a fixed time for the revoke of the connection test's session after the total.
The Switchboard part's turn handler, its RPCs (their reads, writes, CLI calls and the wait for the settings applies),
its open's instructions, the turn handler's wait behind a look at the same run (which once held it past its bound), an
open's Claude account decision (under what is left of the open's own bound: a time of its own,
begun only once Paseo had named the workspace, once took the open past that bound) and the connection test run on it; the part takes every
time from the lifetime it is handed (`SwitchboardDeps.stop`: its deadlines, each write's own limit, its dates and
the retry of a taken port), so it has no clock of its own to replace; the lint rule `invariant/raw-time`
([lint-rules/raw-time.mjs](../../lint-rules/raw-time.mjs)), run by `npm run lint`, reports `setTimeout`,
`setInterval`, `setImmediate` and any read of `performance.now`, `Date.now` or `new Date()` in `server/` or `shared/`
outside the real time adapter (`REAL_CLOCK` in `server/time.ts`, with `afterTurn` for a turn of the event loop;
`test/time.test.ts` runs its contract against it and the tests' manual clock), and `Math.max(<number literal>, …)` of
a difference with a clock reading. The plugin takes no other time than that clock (`PluginDeps.time` is its only time
dependency; the Infisical client and the credential store get its wall clock). A test may also hand in
`PluginDeps.upkeep`: it gets the registration the upkeep runs under and sets the upkeep's timer, so the session model
runs the upkeep on its own events. Likewise `SwitchboardDeps.portRetry` gets the part's registration and sets the
retry of a taken port, so `test/sb-job.test.ts` tells those retries apart from any other timer, not by their length.
A handler's bound is measured: `PluginStop.host` starts a deadline over each hook handler's `boundMs` (handed to it in
its context) and logs one line naming the hook when it still runs `BOUND_SLACK_MS` after it (`boundPassedText` in
`server/stop.ts`, through the plugin's log), and the test harnesses fail any test whose plugin logs that line
(`boundChecked` in `test/harness.ts`), naming the lines. It is measured on the clock whose timers end the handler at its
bound: the lifetime's, which its deadline and `Registration.answerWithin` end it on, so a test whose clock never moves
does not measure the handler against real time.

An agent's start is no request of the plugin's, but has a caller that gives up all the same: Paseo waits two minutes for it.
The own starter once gave each of its steps two minutes of its own, so a slow Podman ended in an error of Paseo's without a
reason. All its steps now share one end (`AGENT_START_MS` in `server/own-starter.ts`, S13), and no step begins past it. A
program told to end is not waited for: `spawnSync` with a `timeout` waits until it has ended, and Podman holds SIGTERM back.
A timer may fire up to a millisecond before the clock says so, so what ended a step is told by the timer that fired, not by
another look at the clock.

The turns of settings and credential changes (`changes` in `server/plugin.ts`) are no request either, but one that never
ends holds up every later one, and with them the starts.
The look whether the files the settings name lead to the stored pair once had no deadline in the first turn after a daemon
start, so own files on a mount that never answered kept all settings from being applied.
Each such look now goes through `Lifetime.within` with `CREDENTIALS_LOOK_MS`, and one that runs out counts as not known; the
first turn looks only for a pair of an earlier version, or while the plugin can't read whether the stored pair is one.
Each is bounded where it is called: a new look at a path from the settings in a turn needs its own.

**Covered by:**

- S13's bound of an agent's start (`test/own-starter.test.ts`)
- S8's looks at the user's own credential files: "B278: a daemon start while own files lie on a mount that never answers
  applies the settings, and a Store beside them and the starts go on" and the two B278 tests before it
  (`test/credentials.test.ts`)
- RB1-RB4 (`test/call-budget.test.ts`, with "RB2: a hook handler still running past its own bound is measured: the
  stop logs one line that names the hook, and none for a handler that keeps it"), SR8 (`test/sb-time-limits.test.ts`,
  the fast reads and slow writes and their random durations, and the two RPCs that wait past their limit), "RB2: an
  open whose account decision has passed its bound starts no lookup of the agent's model and no check after it"
  (`test/claude.plugin.test.ts`), "connection test: no step begins after the test's total, while each call answers
  within its step's limit" and "connection test with the default limits on a clock the test moves: no step begins
  after the total (…)" (`test/connection-test.test.ts`), `test/lifetime.test.ts`
  and `test/time.test.ts`
- the lint rule `invariant/raw-time` ([lint-rules/raw-time.mjs](../../lint-rules/raw-time.mjs)), run by `npm run lint`
