# Request budget

Code: `server/stop.ts`, `server/plugin.ts`, `server/claude-accounts.ts`, `server/switchboard/limits.ts`

In `test/call-budget.test.ts`. Paseo gives every request it makes of the plugin 30 s (`REQUEST_TIMEOUT_MS`, Paseo
0.21.6): an RPC, a usage read, or one hook, whose handlers of one plugin it calls one after another in that one
request, calling none once the time has passed, nor any after a handler of a launch hook that refused the launch
(`invoke` and `openSession` let its error through). The plugin answers each within `PASEO_REQUEST_BUDGET_MS`
(25 s), at the one place every registration passes (`PluginStop.host`), so no handler has to keep a deadline of its
own for it. RB1 and RB2 call every RPC, usage read and hook the plugin registered, so one added later is covered without a
change to the tests; the test stands in for every outside call with one that never answers and fires the budgets
itself, so it waits for none of them.

### RB1

Every RPC and every usage read answers within `PASEO_REQUEST_BUDGET_MS`, whatever an outside call does (Paseo,
Infisical, the proxy, a Claude account check, Podman, Paseo's CLI): once the budget has run out, it answers
"The plugin did not answer in time", and its work runs on, counted by the stop as under way (P2).

**Test:**

- "RB1: with every outside call hanging, every RPC and usage read the plugin registered answers within the request
  budget"

### RB2

Every hook handler is registered with its share of `PASEO_REQUEST_BUDGET_MS` (`HookShare.budgetMs`) and its own bound
(`HookShare.boundMs`): the typecheck refuses a registration that leaves either out, and registering throws without a
share of more than 0 ms, without a bound of 0 ms or more, or when the shares of one hook's handlers together would pass
the budget.
Once its share has run out, a handler of a launch hook (`LaunchHook`: a hook Paseo's SDK lets answer with `env`, the
variables a launch gets: `agent.open.before`, `terminal.create.before`, `command.run.before`, `agent.create.before`)
throws `PluginLateLaunchError`, whose message (its one home, in `server/stop.ts`) follows Paseo's "Plugin agentbox
<hook> failed: " with one plain sentence: the start took too long and was held back, start it again; so Paseo fails the
launch whatever `onFailure` says, as it did when its own time for the request ran out, and never lets the launch go on
without its session; a handler of any other hook answers `undefined` (Paseo goes on with the request as it is).
Either way it runs on, counted by the stop.
Which of the two a hook does follows from its name at the choke point, not from its registration: `LAUNCH_HOOKS` in
`server/stop.ts` has the type `Record<LaunchHook, true>`, so it names exactly the launch hooks or fails the typecheck.
The bound is the longest the handler awaits before it answers, by the constants of its own time limits (0 when it awaits
nothing), and registering throws unless that bound and `HOOK_MARGIN_MS` (2 s, `server/stop.ts`) stay within its share,
so the handler's own way out decides before its share runs out, and a raised constant or a new handler without a bound
below its share fails at the start: the vault's launch hooks `HOOK_BUDGET_MS` (10 s), the agent's open the longer of
that and `OPEN_ACCOUNT_MS`, side by side, of 15 s; the Claude accounts' `agent.turn.before` 1 s of 3 and
`agent.turn.after` 3 s of 5, the workspace's note 3 s of 5, each handing the rest on as work the stop counts
(`answerWithin`, RB3); a close and an archive 0; the Switchboard part's `agent.open.before` `instructionsMs` (2 s) of 4
s and its `agent.turn.after` `turnAfterMs` (8 s) and one write (`paseoCallMs`, 10 s) of 20 s (SR8).
The Switchboard part's bounds and shares come from its limits in one place, `hookShares` in
`server/switchboard/limits.ts`: each share is the bound and `HOOK_MARGIN_MS`, so a raised limit raises the share, and
one that does not fit beside the plugin's other handlers of its hook fails the part's registration; the turn handler's
20 s and the Claude accounts' 5 s (`TURN_AFTER_SHARE_MS` in `server/claude-accounts.ts`), registered before it, are
exactly the budget, so raising either fails the part's registration at start.
An agent's open decides its Claude account within `OPEN_ACCOUNT_MS` (12 s) from its start, the read of the settings
and what the open waited for before it asked for the account included: once it has passed, the account is decided with what is known (no account while the settings are not read or
the workspace not told), and nothing of that open runs later, so what its lookups answer afterwards changes no record.
The openings of a closed chat's transcript (LW7), beside the session and as the last step, are waited for within
`HOOK_BUDGET_MS` too.
So all of the plugin's handlers of one hook answer within the budget, and a slow one (the Claude accounts' on a failed
turn, which answers within 3 s of its 5 s share of `agent.turn.after`, its checks and a switch running on after it)
never keeps Paseo from calling the next (the Switchboard part's stage 1, with its own share of 20 s).

**Test:**

- "RB2: with every outside call hanging, the handlers of each hook answer within their shares, which together stay
  within the request budget, so Paseo calls every one"
- "RB2: after the Claude accounts' handler of agent.turn.after hangs on a failed turn, Paseo still calls the Switchboard
  part's"
- "RB2: a hook handler whose share would take its hook's shares past the request budget cannot be registered"
- "RB2: a hook handler cannot be registered without its share and its own bound: the typecheck refuses it, and so does
  the registration"
- "RB2: a hook handler whose own bound and the margin would pass its share cannot be registered"
- "RB2: every hook handler the plugin registers has its own bound, which with the margin stays below its share" (read
  from the registrations themselves)
- "RB2: each hook handler of the Switchboard part has its own time limit (the turn handler's with one write under way)
  as its bound and the share hookShares gives it, beyond that limit by the margin, and its hook's shares stay within the
  request budget"
- "RB2: the Claude accounts' handler of agent.turn.after answers within its own bound while a failed turn's checks hang"
- "RB2: the Claude accounts' handler of agent.turn.before answers within its own bound while the store's first read
  hangs"
- "RB2: the handler of workspace.create.after answers within its own bound while Paseo's metadata write hangs"
- "RB2: a launch hook that runs out of its share refuses the launch, it never lets it go on without its session
  (onFailure block)"
- "RB2: a launch hook that runs out of its share refuses the launch, it never lets it go on without its session
  (onFailure start-without)"
- "RB2: an agent's open decides its Claude account within a bound below the open hook's share, the read of the settings
  included, and goes on without one" (`test/call-budget.test.ts`)
- "RB2: an open whose account decision runs past its bound gets the account known by then, and what its lookups answer
  later changes no record"
- "RB2: an open whose account decision has passed its bound starts no lookup of the agent's model and no check after it"
  (`test/claude.plugin.test.ts`)
- "RB2: a hook handler still running past its own bound is measured: the stop logs one line that names the hook, and
  none for a handler that keeps it", "RB2: a hook handler is measured on the stop's clock, not on real time", "RB2: the
  handler of workspace.create.after, which ends at its bound through `answerWithin`, is measured on the plugin's clock,
  not on real time", "RB2: the Claude accounts' handler of
  agent.turn.before, which ends at its bound on the plugin's clock, is measured on that clock, not on real time",
  "RB2: a hook handler past its own bound fails the test with the line that names the hook and the bound"
  (`test/call-budget.test.ts`)

### RB3

Work longer than a request runs after the answer, counted by the stop (`Registration.background`), or is bounded: a hook
handler whose work may take longer than its own bound hands it on with `answerWithin` (`server/stop.ts`, on the
lifetime's clock as `Registration.answerWithin`) and answers
once it has ended or the bound has passed (the Claude accounts' handlers of a message and of a failed turn, the
workspace's note); a switch after a failed turn has the agent start anew and tells it to go on in the background, after the
hook answered; a check of Claude accounts from the page waits for the waiting agents its checks let go on at most
`CHECK_WAITS_FOR_RESUMES_MS`, as these go on one after another, each with a check with its model; opening an agent again
and telling it to go on each fail after `GO_ON_CALL_MS`, so an agent Paseo does not answer for holds up no agent waiting
after it.

**Test:**

- "RB3: a check of one Claude account answers within the request budget while the waiting agents' resumes hang on their
  checks with the agents' model"
- "RB3: a waiting agent whose opening again never answers gives up after its bound, and the next waiting agent goes on"
- "RB3: a hook handler that hands its work on answers once its own bound has passed, before its share, and the stop
  waits for the work"

### RB4

RPCs and hooks are registered only on the `PluginHost` of `server/stop.ts`: a source check of the server's code
(`index.server.ts`, `server/`, `shared/`), read with the TypeScript checker, fails on `handle` or `addHook` reached on
anything else, as a property, by key or by destructuring.

**Test:**

- "RB4: RPCs and hooks are registered only on the PluginHost of server/stop.ts, where every one gets its budget", with
  the check's own test "RB4: the source check finds a registration on Paseo's own context, as a call, by key and by
  destructuring" (`test/shipped.tree.test.ts`)

Not covered: a hook handler that ran out of its share has refused the launch or left Paseo's request as it was; what
it still does afterwards (the open's session) does not reach that request. The shares of the launch hooks
(`LAUNCH_SHARE_MS`) are larger than the launch's own budget and than the bound of an agent's account decision
(`OPEN_ACCOUNT_MS`), so the launch's own failure handling (`onFailure`) and the account decided with what is known
decide first (RB2 checks it at the registration). A handler's own bound (`HookShare.boundMs`) is what its
registration names from its constants: that its awaits keep to it is shown by each handler's own tests (RB2 for
an agent's open and for the three that hand their work on, the Claude accounts' message and failed turn and the
workspace's note, each answering at the timer of the bound it declares while its work hangs; SR8 for the Switchboard
part's turn handler; RB3 for `answerWithin`), and measured in every test: `PluginStop.host` starts a deadline over the
bound when it calls a handler (handed to the handler in its context) and logs one line naming the hook when the handler
still runs `BOUND_SLACK_MS` (100 ms) after it, measured on the clock whose timers end the handler at its bound
(the lifetime's clock, `PluginDeps.time`, so a test whose clock never moves measures no bound nothing ends the handler
at), and the test harnesses fail any test whose plugin logs it ("RB2: a hook
handler still running past its own bound is measured: the stop logs one line that names the hook, and none for a
handler that keeps it"). An await added to a handler without a time limit so fails a test that makes it wait past the
bound; one that no test makes wait is left to review. A handler still running once the stop is over is measured no
longer: nothing of it lands then. A blocking synchronous step (a regular expression running long) keeps every timer from firing, the
budget's too.
