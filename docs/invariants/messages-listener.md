# Messages, the listener and the badge

Code (stage 2): `server/switchboard/stage2.ts`, `listener.ts`, `requests.ts`, `request-decision.ts`

Switchboard's badge at an agent's open, its listener and the checks every request passes before its route (its
`docs/stage-2.md`), moved into the part with its texts, status lines and log lines. The schedules' routes are
stage 3's (below). Tests in
`test/sb-badge.test.ts`, `test/sb-token.test.ts`, `test/sb-store.test.ts`, `test/sb-identity.test.ts`,
`test/sb-listener.test.ts`, `test/sb-listener-status.test.ts`, `test/sb-settings-time-limit.test.ts`,
`test/sb-settings-retry.test.ts`,
`test/sb-log-error-text.test.ts`, `test/sb-instructions.test.ts`, `test/sb-plugin-open.test.ts` and
`test/sb-answers.test.ts`, on the helpers of `test/switchboard/stage2.ts`.

### SL1

An agent gets `SWITCHBOARD_BADGE` (SK1) only while the settings last applied are valid, say the part does the job (the
listen port its own, TK4) and have stage 2 on, and the keys are open; never at a history open.
The part's `agent.open.before` runs after the vault's and only adds: every variable and text the request holds stays,
the session's variables included, and the part's text comes after the others.
The one exception is its own variables: a `SWITCHBOARD_BADGE` already in the request is replaced by the agent's own badge
(kept, a planted badge of another agent would let this one send as that agent), and `SWITCHBOARD_PROJECTS` and
`SWITCHBOARD_SCHEDULES` (SM3) by what the agent's project may do, or taken out.
A vault failure with `onFailure: "block"` still refuses the start.
The hook answers from memory; only the instructions' reads make a start wait, for at most `instructionsMs`, and in place
of one that fails or runs late stands what was last read (SM3).
The badge is decided again after those reads, on the settings applied by then: Turn Off or the stop while they ran
leaves the start as it is.
While a saved change can't be read, no agent gets a badge, but the text as last read (SM3); a badge already in such a
request is taken out.
*Rest window:* a document saved but not applied yet when that check runs is not seen.

**Test:**

- "with stage 2 off, agent.open.before leaves the request as it is"
- "the badge is added to env; the rest of the request, other plugins' variables and texts included, stays as it was"
- "SL1: a SWITCHBOARD_BADGE already in the request is replaced by the agent's own; every other variable stays"
- "a history open gets no badge"
- "while the job is turned off, no agent gets a badge, also with stage 2 on"
- "an invalid settings document counts as stage 2 off"
- "the hook answers without waiting, even while settings reads and Paseo calls never settle"
- "with the private folder refused, no agent gets a badge even with stage 2 on"
- "other plugins' texts stay, in their order, before the part's"
- "SM3: variables of the text already in the request are replaced or taken out, also where the agent gets no text"
- "SM3: reads that hang end at the instructions' time limit: the agent opens with its badge, the same text and what the
  last read found"
- "an opened agent gets both its session's variables and SWITCHBOARD_BADGE, and the instructions after them"
- "with onFailure block, an Infisical failure refuses the start as before, whatever the part would add"
- "a failed read of the agent instructions keeps the session, the badge and the part's text"
- "turned off while the instructions are read: the agent's start is left as it is, without a badge"

### SL2

A provider whose capabilities say it does not apply appended texts gets its badge and no text, and the hook reads
nothing for it; the request's capabilities come back unchanged.

**Test:**

- "a provider that does not apply appended texts gets its badge without a text, and the hook reads nothing"
- "Paseo 0.21.0: the open gets the badge and the text, and its read-only capabilities come back unchanged"

### SL3

A port is open only while the settings last applied are valid, say the part does the job, have stage 2 on and name an IP
literal of one interface (never `0.0.0.0` or `::`) and a port, and the keys are open.
The listener closes when the plugin's stop begins, before the part's `close()`, and nothing opens it after; a stop while
it opens resolves only once the port is free.
Headers and bodies that never finish are cut off.

**Test:**

- "no port is open while stage 2 is off, even with address and port set"
- "nothing listens while the job is turned off, also with stage 2 on; turning it on starts the listener, turning it off
  again closes it"
- "an invalid settings document closes the listener"
- "the listener closes when the plugin's stop begins, before the part's close() is called"
- "a stop while the listener is opening resolves only once the port is free: a new bind succeeds and no connection is
  accepted"
- "request and header timeouts are set: a client that never finishes its headers is cut off"
- "a client that never finishes its body is cut off"
- "with the private folder refused, stage 2 on opens no port"
- "a settings read over the time limit switches stage 2 off: no badge, the listener closed, one log line"
- "a settings read that settles late, after the time limit, with stage 2 on does not switch stage 2 back on"
- the change that turns the job off, in each route's case in `test/sb-wait-interleave.test.ts`: the
  listener's close cuts the request's connection, not its handler, which goes on and writes nothing, as its next
  decision refuses (`inactive`)

### SL4

The sender is the agent whose full ID and badge passed with the service token, as Paseo has it now: not archived, with a
project; nothing in the body counts.
The token is compared to its stored SHA-256 (SK2), a wrong token or badge is refused before Paseo is asked, and every
failed check, an identified request's too, gets the same 404 body; which refusals are told apart, and by which status,
is SL8's table, and every identified request counts toward the rate limit.
The token and the badge are decided again, from memory with nothing awaited, right after every decision's last settings
read (`settingsRead`, `RequestContext.credentials`): a new token set while a request waited in its
project's queue or on a call of its own refuses it as a wrong token or badge would, before any write or answer with
Paseo's data.
Only the owner's push about a schedule the request created is sent without (SX1).

**Test:**

- "a `from` field in the body is ignored: the sender is the agent whose ID and badge passed"
- "another agent's badge does not identify the agent named in the header"
- "the ID the badge was made for must be the agent's full ID, not a prefix Paseo would resolve"
- "every refusal gets the same 404 body as an identified request"
- "with no service token set, a request with a valid badge is refused"
- "a wrong token or a wrong badge is refused without asking Paseo about the agent"
- "an agent becomes unidentifiable once archived, even with its correct badge"
- "an identified agent's project is held to its rate limit: past it, 429; every identified request counts, refused ones
  too"
- "until a hook handed the part a Paseo API, every request gets 503"
- "the listener answers with no hook and no app once the plugin's own client counts"
- "only POST /message, POST /reply, POST /schedules, GET /schedules and DELETE /schedules/<id> are routed; every other
  method and path gets the same 404"
- "blocker: a POST /message that waited in its project's queue while the owner set a new token is refused as a wrong
  token is, and makes no write" (and the same for GET /schedules and POST /schedules); the change that sets a new
  service token, in each route's case in `test/sb-wait-interleave.test.ts`

### SL5

The service token is stored only as its SHA-256 hash (SK3), never returned or logged; `token.set` refuses while
the job is turned off, with the settings unread or the keys refused, each with one sentence for the screen, and
stores nothing.
It reads the settings again when its write has its turn in the keys' queue, right before it (SK7), and that last read
decides: a Turn Off saved while the write waits there, behind another token write, refuses it.
There only a switch counts: the listen port is decided by the first read, once the applies under way settled, so a port
saved meanwhile, which the part is still to bind, refuses nothing.
*Rest window:* a switch saved while the hash itself is being written is not seen.

**Test:**

- "setting the token stores only its SHA-256 hash in the private folder, 0600"
- "the token is never returned or logged"
- "an empty or blank token is refused and nothing is stored"
- "while the job is turned off, the token is not set here, and the screen is told so in one sentence"
- "with the settings unread, the token is not set"
- "with the private folder refused, the token cannot be set and the screen is told so"
- "SL5: a Turn Off saved while token.set waits in the keys' queue behind another token write refuses the token, and it
  stores nothing" in `test/sb-job.test.ts`
- "SL5: a listen port saved right before the token's write has its turn in the keys' queue still lets the token be
  stored" in `test/sb-token.test.ts`
- "token.set: the job is turned off after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window" and "the check: an answer or write
  after a call outside the rest window, or after a read that sees the change, acts on the old state" in
  `test/sb-wait-interleave.test.ts` (the Turn Off also right before the import's write ahead of the token lands)

### SL6

The listener status is the one the settings last applied left, read from memory with no Paseo or CLI call once the
applies under way have ended (within its time limit; `pending` before the first apply); a reason carries at most an
error code.
Off says only that messages between projects are off; where the job is not here it says that (`not-here`).

**Test:**

- "the status RPC makes no Paseo call and no CLI call"
- "A-N5: while the job is not here, the status says so, not off, also with stage 2 on"
- "A-N5, A-N7: right after a start the status waits for the first apply: listening, never off or not known yet"
- "a port the test already bound: not listening, bind failed with the code EADDRINUSE only"
- "a settings change that removes the cause: listening once applied, no earlier reason left"

### SL7

Log lines of the badge, the listener and its requests carry IDs, codes and fixed words only: never a badge, the token,
the secret or an error's message.

**Test:**

- "no badge or secret appears in the log"
- "the token RPC when the hash cannot be stored: the log line gives the error's code, not its message"
- "settings that cannot be applied: the log line gives the error's code, not its message"
- "an error of the running listener: the log line gives the error's code, not its message"
- "the instructions RPC with Paseo's project list failing: the log line carries no part of the upstream message", and
  the same for `lists`, `pair-notes` and `agent-schedules` ("agentbox.sb.lists with providers.snapshot failing: the
  log line carries no part of the upstream message" and its two siblings)

### SL8

Each refusal's status and body come from its reason through one table, `REFUSAL_STATUS` in `server/switchboard/texts.ts`
(`refusalFor`), with one body per status; docs/messages.md, "Status codes", is that table.
The agents' instructions name every refusal status with words for agents from one table keyed by the status
(`REFUSAL_FOR_AGENTS`, beside it), so a new status without words fails the type check.
A `Response` is built only in that file (only its type leaves it, and a private field keeps an object literal, or a
spread of a response with another status, from type-checking as one), so no call site picks a status.
A write that passed every check but whose outcome is unknown (Paseo may have done it) is told apart from a refusal, 504,
so an agent told "refused" can do it again without doing it twice.
Cases it closed: the statuses written by hand in docs/messages.md, in the blocker rule of docs/review.md and in SL4 left
out the `400` the code gives; the instructions' answers line, written by hand, left out the `503`.

**Test:**

- "SL8: the page's table gives every refusal its status as the code does, each status once"
- "SL8: each status has one body, the page's, so all refusals of a status are byte-identical"
- "SL8: a response is built only in server/switchboard/texts.ts: an object of status and body is none"
- "SL8: the agents' instructions name 202 and every status a refusal has a body for, each once"
  (`test/sb-answers.test.ts`)

### SL9

Settings that cannot be read (a read that fails or runs over its limit) do not turn messages off for good: the part
reads them again every `settingsRetryMs` (10 s), one read at a time and with one log line per outage, until it can,
and then does what they say.
Until then nothing listens and no agent gets a badge (SL1, SL3): the last known settings do not count, as the change
that could not be read may be the owner turning messages off or moving the address, and the part cannot tell.
Only the agents' text stays as last read (SM3): it gives no access, and a chat keeps its cached prompt.
A retry never undoes a saved change: once one came after the retry was set, also while it reads, the retry applies
nothing and leaves it to that change's own apply. The stop ends the retries.
*Rest window:* a change Paseo has saved but not yet told the part of is not seen; its own apply then follows.

**Test:**

- "SL9: after a settings read that failed, the part listens again by itself once the settings can be read"
- "SL9: while the settings reads go on failing, nothing listens, each retry time brings one read, and the log says it
  once"
- "SL9: messages turned off while the settings cannot be read stay off once they can"
- "SL9: a retry whose read still saw messages on opens nothing once a change was saved meanwhile"
- "SL9: the plugin's stop ends the retries"
- "SL9: a start whose settings read fails listens once a retry can read them"
