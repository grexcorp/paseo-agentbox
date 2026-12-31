# Claude accounts

The plugin can choose which Claude account (subscription) each agent uses, show how much of each account's limits is
used, and move agents to another account when theirs is at its limit. It needs a gateway that holds the login of every
account; the plugin points each agent in its box at its account's address there. The plugin holds no token.

## What it does

- **Accounts:** a list of the accounts your gateway knows, each with its name, a display name and the day
  `claude setup-token` made its token. One account is **active**: new agents get it. A project can keep its own
  account instead (*Projects* on the *Claude accounts* tab).
- **The variable:** each time the process of an agent of a listed provider starts (`claude` by default), the plugin sets
  the environment variable `CLAUDE_GATEWAY_ACCOUNT` to the account's name, and beside it [the way to the
  gateway](#built-in-boxes). A running process keeps its account; the tab counts the agents that would get another one by
  now, and *Reopen Now* gives it to them.
- **Changing over without a reload:** to give an agent another account the plugin ends its Claude process, and the next
  message starts another in the same chat, which stays open; a step that runs ends with it. Paseo reloads the chat only
  while something still runs in its background, for other providers, where its process was started before the plugin was
  last loaded, and [where later starts can't ask the plugin](limits.md#start-socket). Once the plugin was loaded again,
  Paseo also opens such a chat anew with its next message.
- **Usage:** every 10 minutes the plugin checks each account with the smallest possible question through the
  gateway and keeps the share of the 5-hour and the weekly limit used and when each resets. The tab shows them as
  meters, Paseo's usage list as one card per account (*Active* on the active one), and an agent's own account in
  its usage popover. From the last checks the plugin works out the pace: when an account runs out before its
  reset at the recent rate, the tab and the card say when.
- **Recommendation:** while the active account *Needs a look*, is *At limit* or *Not working* and another one is better,
  the tab says so above the list (*Studio has more room*), and *Use* chooses it for new agents. It compares the accounts
  that can be chosen automatically, and the active one, by their last checks: an account with room (both limits below 70
  percent, and neither runs out before its reset) always comes before one that *Needs a look*; within each group the one
  that lasts longest, then the lower weekly share, then the lower five-hour share. The automatic choices below go the same
  way while no order is set. With an order it names the first account from the top that has room, also one running low.
- **Automatic switching** (off by default), described below.
- **Clear errors:** a failed check shows what went wrong and the next step under the account's row and in Paseo's
  usage list. Opening an agent whose account failed its last check sends a notification (once per account and kind of
  error within 30 minutes). A check that fails tells nothing of the limits: a 5-hour or weekly limit found before it
  still holds until its reset, however many failed checks follow, and the account is checked again just after
  that reset. While the failed check is recent (30 minutes), the row says *Not working* with the limit, when it is free
  again and what went wrong; Paseo's usage card says the same, with how long the limit lasts.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-claude-dark.png">
  <img alt="The Claude accounts tab: three accounts, each with the used share of its 5-hour and weekly limit" src="../assets/screenshot-claude.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-usage-dark.png">
  <img alt="Paseo's usage list with one card per Claude account" src="images/screenshot-usage.png">
</picture>

## What the gateway provides

The plugin assumes this of the gateway; nothing of it is configured in the plugin except the address.

- **One address per account** of the form `<gateway>/<path>/{account}`, set as the *Gateway address* with `{account}`
  where the name goes, such as `http://gateway.example.com:8080/account/{account}`. *Gateway* is the last part of the
  tab, and the first while the address is missing. The plugin appends `/v1/messages` and sends its checks only there.
  It does not follow redirects.
- **Anthropic's API behind it:** a request to that address reaches Anthropic's Messages API with the account's
  token. The plugin sends `Authorization: Bearer placeholder`; the gateway replaces it.
- **An unknown account:** status 404 without any `anthropic-*`, `request-id` or `x-agent-vault-*` header.
- **A broken way behind the gateway** (the account's Agent Vault session is no longer valid, or the Agent Vault
  proxy is off): status 502 without those headers.
- **Answers pass through unchanged**, from Anthropic and from the Agent Vault proxy, including the proxy's
  `x-agent-vault-error` header.
- **Account names** are lowercase letters and digits, at most 32 (`^[a-z0-9]{1,32}$`), as the gateway takes them. The
  plugin only ever sets names of its list, and its list only takes names of that form. A saved list with a name of
  another form (a hyphen, say) does not pass the settings check ([what the plugin does then](reference.md#settings))
  until it is fixed: restoring the defaults on the tab empties the list and the gateway address, which are then set
  again with the names the gateway knows.

## Built-in boxes

For an agent that gets an account, the plugin sets in its [box](setup.md#built-in-boxes) beside `CLAUDE_GATEWAY_ACCOUNT`
(invariant OS8):

- `ANTHROPIC_BASE_URL`: the gateway address with the account's name in place, the address of the check without
  `/v1/messages`;
- `ANTHROPIC_AUTH_TOKEN`: the fixed text `placeholder`, as in the check. The gateway replaces it; no token goes into
  the box;
- `CLAUDE_CODE_PROMPT_CACHE_TTL`: `1h`, unless a start's own variables say otherwise. On a subscription Claude Code has the
  conversation cached for an hour, but behind the placeholder it knows of none and asks for five minutes, so after each
  longer pause the whole conversation would count as new. The gateway has to pass on the header `anthropic-beta` for it.
  Subagents keep their five minutes: they rarely pause, and an hour costs more to write.

Without an account, or without a valid gateway address, none is set, and Claude Code in the box uses its own login
(`/login` there).

- **No variables of the host.** `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` of the daemon or of
  a provider's `env` in Paseo's `config.json` never reach the box. Nor does anything else of that `env`: the plugin
  cannot tell it from the daemon's own variables and passes only its fixed list of names.
- **A gateway on the same host:** a box never reaches one on the host's loopback, so the form refuses `localhost`, and in box mode with its network guard
  none on the host at all ([Limits](limits.md#inside-a-built-in-box)). Run the gateway on another machine.
- **With *Also set as general proxy* on**, Claude's requests to the gateway go through that proxy too, so it has to let
  them through.

## The check

One `POST` to the account's address with `max_tokens: 1`, the model `claude-haiku-5-5`, the system prompt
Claude Code sends and the question `hi`, and the headers `anthropic-version: 2023-06-01` and
`anthropic-beta: oauth-2025-04-20`. It gives up after 10 seconds. The plugin reads the status and the values of
these headers only: `anthropic-ratelimit-unified-<window>-utilization`, `-reset` and `-status` for each window
the answer names (`5h`, `7d`, and further ones such as `7d_oi`, a model's own weekly window),
`anthropic-ratelimit-unified-status`, `retry-after` and `x-agent-vault-error`. Whether any `request-id`,
`anthropic-*` or `x-agent-vault-*` header is there tells who answered: Claude, the proxy or the gateway itself.
The answer's text is never read; the plugin drops it unread.

**Checks with an agent's model.** Some models have a limit of their own: an account can refuse one model while
its 5-hour and weekly limits have room and other models still get answers. The answer does not say which models
a further window counts for, so only a request for that model shows it. For each model an agent uses now, the
plugin therefore checks the accounts once more, the same way but with that model. It learns the model from
Paseo's view of the agent (the model it runs with, else the one it was set to) when the agent opens and when a
turn fails, and only for a Claude model id: an alias such as `opus`, or no model set, gets the general check
alone. An account at a model's own limit counts as full for that model only, and once that limit's reset has
passed it counts as not checked for that model until a check with the model finds room. A check with the model
that fails (no answer, Anthropic overloaded) tells nothing of that limit: a limit found before it still holds,
however many such checks follow, and the account is checked with the model again just after its reset. Like a
general limit, a model's limit holds until its reset also while the general check is older than half an hour or
failed; at both a general limit and a model's own, the one that ends later counts for that model. A waiting
agent keeps its model on disk and a move made at a model's own limit names it, so after a restart the accounts are
still checked with that model and judged for it. Further windows show as meters on the tab and in Paseo's usage
list, and a model at its own limit as a line under the account's row, which says that agents with other models still
have room only while the general check finds room.

The checks run one account after the other, every 10 minutes while *Check the usage every 10 minutes* is on and
a gateway address is set, and once at start. With another gateway address the checks made at the one before no longer
count; every account is checked at once then, and so is one just added to the list, unless both the timed checks and automatic
switching are off. With the timed
checks off a round runs all the same every 10 minutes while an agent waits for an account it may get of which no check says that
it has room for it or until when it is at its limit, as while a new gateway fails. Each round checks every account, also one at its limit, as it may
have been reset early (a refusal uses up nothing), and with each model agents use now. The head of *Accounts* says when
they were last checked; *Check Again* beside it checks all of them at once.

An account at its limit is also checked once 30 seconds after the reset its last check named, so it is known to
have room again right then and not only at the next round (while the timed checks are on, or while an agent waits
for an account). A check whose limit has ended since says nothing any more: its numbers are from before the
reset. Until the account is checked again it counts as not checked, and an agent that opens on it waits for a
fresh check first, 5 seconds at most. There is no shorter fixed interval: every check is a real request.
Paseo's usage list shows what the last check found, and checks an account itself only when that check is
older than 10 minutes, so opening the list now and then adds no checks while the timer runs. With the timed checks off,
the plugin's texts name *Check Again* for the next check, not a time.

| What the check gets | What the plugin says |
|---|---|
| No connection, or no answer in 10 seconds | Can't reach the Claude gateway: check the address and whether the gateway runs |
| 404 without Anthropic's headers | The gateway doesn't know this account: the name has to match the gateway's list |
| 502 without Anthropic's headers | The way to this account is interrupted: its Agent Vault session is no longer valid, or the Agent Vault proxy behind the gateway is off |
| `x-agent-vault-error: session_invalid` | This account's Agent Vault session is no longer valid |
| `x-agent-vault-error: host_not_allowed` | The Claude service is missing from this account's access bundle |
| 401 from Anthropic | Claude no longer accepts this account's token: run `claude setup-token` |
| 429, or `status: rejected` | At its limit until the reset that was ahead at the check (or until `retry-after`); for 10 minutes when that reset had passed already by this host's clock |
| Any other status, also a 404 or 502 with a header of the proxy (`x-agent-vault-*`) | Claude or the gateway answered with an error, with the status; the plugin does not guess further |

## Automatic switching

Off by default; *Switch to another account on its own*, under *At the limit* on the tab, switches it on for all accounts.
An account with *Can be chosen automatically* off is never chosen, neither recommended nor switched to, and neither is
one whose token ends within 7 days. The account you put first, for all or for a project, is where agents start, also with that off.

- **No switching per request.** The plugin only chooses the account when an agent's process starts.
- **Which account comes next:** the first one from the top of your order that has room, also where one further down would
  last longer; set it under *At the limit* (*Set Order…*, from three accounts on; up to 10 accounts). While none is set,
  the plugin chooses the one that lasts longest, as the *Recommendation* [above](#what-it-does). Accounts at their limit,
  not working, not checked or not to be chosen automatically are passed over, and one that is not in the order is never
  chosen.
- **A project** follows the order for all. With an account of its own it starts there and then goes on in the order for
  all. *Set Own Order…* in its sheet, under *Claude account*, gives it an order of its own, which a change of the one
  for all leaves alone; with one account in it, its agents wait for that one. *Use the Order for All* takes the project's order and account away.
- **An agent that opens** while its account is at its limit (for its model, see [the check](#the-check)) gets the
  next account instead; the other accounts it may get are checked first unless they were in the last nine
  minutes, also with its model, 5 seconds at most. The open decides
  its account within 12 seconds, its lookups included, with what is known by then; what answers later changes nothing.
- **An agent that stops at the limit:** when a turn fails, the plugin checks the agent's account at once, and
  with the agent's model. Only if that account is at its limit for that model does it move the agent, to an
  account chosen the same way: the accounts it may move to are checked first in the same way (Paseo may
  name the model only now), then it sets the new account, gives the agent a new process with it ([how](#what-it-does)) and sends it `Continue.`.
  The conversation stays.
- **The project stays:** when an account is at its limit, the whole project moves with the agent that stopped, and its
  agents get the new account from the next start of their process on, also after a restart and also once the first account has room
  again. It moves on only when the new account is full too. Its row under *Projects* says where it is and since when, and
  *Back to …* sends it back. Choosing another first account, changing the project's own order, taking the account it is
  on out of the order or no longer letting that one be chosen automatically ends the move too. Taking another account off
  the list does not, also where it was the active one and none is active then: the project stays on the account that still
  works until you choose another one. Agents without a project share one place. Agents that stop together move their
  project once.
- **Only a model at its limit:** when the account has room and only the agent's model is at its own limit there, that
  agent alone is moved, and keeps the new account until it is closed or that one is full too.
- **Never in a circle:** an agent isn't moved back to an account it was moved off in the last 30 minutes, nor goes on
  there after a wait, but it goes on to the next one at once. One that you opened there again and that stopped there goes
  on there once the account has room. Opening it yourself gives it its project's account also
  within that time, and so does a change you make that gives its project another first account or ends the move.
- **All accounts full:** nothing moves. A notification says which account is free first, and how long until then. The
  agent **waits**, also while an account that is not in its order has room: as soon as a check shows that the account it would get at its next open is below its limit (mostly
  the check just after a reset; one older than nine minutes is made anew first, for an agent whose model has limits of
  its own also with that model), the plugin gives it a new process and sends `Continue.`, and a
  notification says so; if it has to move to another account for this, the notification names it.
  When the agent cannot be opened again, a notification says to open it and send a message.
  When the account it would get is refused, it does not wait for that one without end: the next account is chosen for it
  as for an agent of the project that stops at that moment, in the same order and with the same 30 minutes, and the
  account it stopped on counts too. As with an agent that stops, its project moves with it only where the project's
  account is at its limit itself; where that one is refused, the agent goes on alone and keeps the account until it is
  closed or that one is full too, also once the refused one works again. The notification and *Recent switches* say what
  is wrong with the refused one, such as a token that no longer works. Refused means that Claude no longer accepts the
  token, the Agent Vault session is no longer valid, the Claude service is missing or the gateway doesn't know the
  account; a check that got no answer or another error says nothing, so the agent waits on. Waiting agents are kept in a
  file, so a restart of the plugin or the daemon does not lose them; after a restart they go on once Paseo has called
  the plugin for anything (an agent, a terminal, a command, the tab), or without that a minute after the start
  ([Limits](limits.md), "After a start of the plugin"). Writing to
  the agent (any new turn, also while the plugin still checks after the failed one, also right after a restart) or
  archiving it ends the wait, also while the plugin was off: before an agent goes on, the plugin asks Paseo how it is, and
  while Paseo does not say, it goes on waiting. A waiting agent leaves the list once it was told to go on, or once opening it again or the
  message failed (the notification above); one whose message fails after a settings change or as the plugin stops keeps
  waiting; when the plugin stops before Paseo answers that message, the next start finds it still waiting and may send
  `Continue.` once more, unless Paseo shows by then that it arrived. The same holds when the file can't be written, as on a
  full disk: the plugin tries again every few seconds, and until a try works, an end of the daemon leaves an agent in the
  file that was told to go on already. The tab lists the waiting agents under *At the limit*.
- **Every switch is visible:** as a notification that opens the agent (when the agent couldn't be opened again or told to go on,
  it says so and what to do), and in *Recent switches* on the tab (the
  last five; 100 are kept): when, the agent's project (without one, the start of the agent's ID), from which account to
  which, what was wrong with the first where that was no limit, and whether the agent could be told to go on. A move a waiting agent makes as it goes on is one too; where it
  goes on with the account it stopped on, only when its project's account was full or refused. A move whose going on a change stopped
  (a settings change, a message to the agent, closing or archiving it, the plugin's stop) is only in *Recent switches*: no
  notification says it goes on, and the plugin's log says what stopped it. Closing or archiving an agent takes its
  move off. No text of the agent is kept.
- **Off:** at the limit a notification says how long until the account is free again and which other account
  has room, and what brings the agent there: choosing it, sending its project back, or for an agent that was moved
  alone closing it and opening it again. The agent does not wait to go on by itself. Agents that wait already stay on the list and go on
  once switching is on again. Switching off also stops a move or a resume the plugin is still checking for: an
  agent gets a new process and is told to go on only while the settings it was decided on, and the agent's turns, are
  as they were (any settings change or a message to the agent stops it; after a settings change a
  waiting agent stays on the list).
- **Times:** notifications and Paseo's usage cards are made on the daemon, whose time zone need not be yours, so
  they say how long (*in 2 h 5 min*) and never a clock time; the usage card's reset times and the tab are written
  in the app, in your time.
- **Agent on screen:** Paseo does not show a notification about an agent you have on screen
  ([when exactly](messages.md#the-push)). The plugin counts such a notification as delivered and does not send the same
  one again within 30 minutes.

## What is kept

`claude-accounts.json` in the plugin's folder (see [Reference](reference.md#files-the-plugin-keeps)): per account
the last 48 checks (time, shares, resets, or the kind of error and the status), among them the newest one that
told the limit when only failed checks came after it, the agents that were moved alone, and the switch log;
`claude-places.json` the projects moved to another account, with when and from which, and the accounts each agent was moved
off in the last 30 minutes; `claude-model-checks.json` the last 12 checks per account and
model made with agents' models, among them the newest one that told the model's limit when only failed checks
came after it (dropped a week after a model's last check); `claude-waiting.json` the agents
waiting for an account with room (agent ID, project, the account they stopped on, since when, and the agent's
model when it has limits of its own); `claude-gateway.json` the gateway address the checks are made at, and since when. Never a question,
an answer, a request ID or a token. The settings document `claude-accounts` holds the list, the gateway address and the choices; it is
plain JSON sent to every client.

## What is not reliable

- **The limit is seen after the turn.** Paseo gives plugins no signal while a turn runs, so a stuck agent is only
  moved once its turn has failed. The error text is not read; the fresh check decides.
- **Only agents opened since the plugin started** are checked and moved when they stop at the limit, and no background
  agents: after a restart of the plugin an agent counts again once it is opened again.
- **Subagents' limits** are not seen on their own; they share the account of their agent.
- **The first answer after a move takes longer:** Claude's prompt cache belongs to an account, so the new account
  reads the conversation in full once.
- **A check starts an idle account's 5-hour window,** and three accounts take about 430 tiny checks a day. Switch
  the timer off under *Gateway* if that matters. The plugin then runs no timed checks, but still checks when you ask for
  it in the head of *Accounts*, when you open Paseo's usage list, as an agent opens (with its model, an account whose
  limit has just ended, and with its own account at its limit the others it may get), after a turn that failed and for
  agents that wait.
- **The pace** is a straight line through the checks of the last hour (5-hour limit) or six hours (weekly
  limit); a sudden burst shows only at the next check.
- **Untrusted workspaces** get no account, like they get no session.
- **The token date** is what you entered; the plugin cannot read the token.

## Words

The texts on the page, in the usage cards and in notifications use these words, for readers who are not
technical. The lint rule `invariant/claude-accounts-words`
([lint-rules/claude-accounts-words.mjs](../lint-rules/claude-accounts-words.mjs)), run by `npm run lint`, checks the
texts of `shared/claude-texts.ts`, `client/claude-account.ts`, `client/claude-view.ts`, `client/claude-screen.tsx`,
`client/project-account.tsx`, `client/order-view.ts`, `client/order-dialog.tsx` and `client/overview.tsx`.

| Say | Not |
|---|---|
| account | profile, seat |
| limit, at its limit | quota, rate limit, throttled |
| check | probe, ping, poll |
| share used, used | utilization |
| move, switch | failover, override |
| free again | reset window, cooldown |
