# Across stages 2 and 3

Code: `server/switchboard/writes.ts`, `request-decision.ts`, `requests.ts`

Switchboard's tests that check the stages together, ported unchanged in meaning: every write decides again right
before it happens (`test/sb-decided-before-write.test.ts`, `test/sb-fresh-decision.test.ts`), and the request
model (`test/sb-request.model.test.ts`, its world and checks in `test/switchboard/request-model.ts`): random
sequences of messages, replies, schedule requests, settings changes, owner actions, renamed and removed projects,
archived agents, turns, restarts and time, with Paseo and CLI calls that answer in any order, run over their time
limit or fail, against the real part on the fake host. The model checks SX1 to SX6 after every step and SX7 at the
end of a run. Its assumptions, as Paseo behaves: a call made after the part stopped fails, calls already made
complete; a `schedule create` the CLI gave up on is carried out, if at all, within one CLI time limit. A restart
forgets the creates with an unclear outcome, so SX3 checks the cap at each create, not the count Paseo holds later.

### SX1

Every write of stages 2 and 3 (an agent created or archived, a text sent, metadata written or removed, a schedule
created or deleted, a push) is decided immediately before its call, on new reads of everything its flow's rules rest on:
the sender (it exists, is not archived, is placed in the project it was identified in), the recipient of a send and of a
thread record (a message's agent open in the target project; a reply's origin agent open in the sending project, or not
open, when its count is written), and the settings, read last, whose rules allow the write, and right after them, from
memory, the request's token and badge (SL4).
Each of these reads answered, the last of each kind allows the write, and the flow made no other Paseo or CLI call
between the first of them and the write.
The owner's delete on the settings screen rests on Paseo's schedule list and the settings, read last (the part does the
job).
The write that needs no read: archiving an agent the same message created (its record removed first).
The owner's push about the schedule the same request created rests on the settings alone, read again after the create,
right before the push: only while the part does the job, in the push language they name then.
From the moment the plugin's stop begins the part makes no write, these two included: each asks right before its call
whether the stop has begun, and leaves the agent or the push then (an agent left so is one SX7 excuses).
The clock is one of these reads: a schedule create's window for the minimum interval, its first run and its mark's
expiry, a reply's thread age and a thread record's `created` come from the clock read at the decision, not when the
request began.

**Test:**

- the request model's I1; every case of `test/sb-decided-before-write.test.ts`; the stage 2 and 3 cases of
  `test/sb-fresh-decision.test.ts`
- "once the stop has begun, an agent created for a message is not archived, and the log says why"
- "once the stop has begun, an agent create that completes after its time limit is not archived, and that is logged"
  (`test/sb-late-send.test.ts`)
- "once the stop has begun, the owner's push about a new agent schedule is not sent" (`test/sb-schedules.test.ts`)
- "turned off while paseo schedule create runs: the schedule stays, the owner's push is not sent"
  (`test/sb-fresh-decision.test.ts`); the cases of every route in `test/sb-wait-interleave.test.ts` ("POST /message:
  every change after any call of the request, also while it waits in its project's queue: no write or answer acts on the
  state before it, but in the rest window" and the same for the other routes)

### SX2

A thread takes at most 5 replies from the part (SN4), only from its holder, into its origin agent.

**Test:**

- the request model's I2
- at the thread record's one owner (SN4): "a counted reply is written into the record and the count, done into the count;
  an older record put back is read only as fresh as the count" (`test/sb-thread-state.test.ts`)

### SX3

At every schedule create, the project's agent schedules in Paseo are fewer than the cap of the settings read before it.

**Test:**

- the request model's I3

### SX4

Every 404 has the identity refusal's body; 400 only for a malformed body, 413 only for a body or text over its size, 429
only for a schedule at the cap or a project over the rate limit, 504 only for a reply or a schedule Paseo was asked for
without a usable answer.

**Test:**

- the request model's I4

### SX5

No send into a running turn, onto an open permission or into an archived agent.
*Narrowed:* Paseo has no compare-and-set, so an agent archived after the request last looked at it, while only the
send's settings read lay between, is not counted.

**Test:**

- the request model's I5

### SX6

No secret (the service token, the secret, a badge, a message text or schedule prompt) in any response or log line.

**Test:**

- the request model's I6

### SX7

At the end of a run, every message agent the part created is archived, or placed in its target project with a thread
record that verifies for it.
*Narrowed:* an agent of a message under way when the part stopped; one whose create completed after its message was
refused and after the stop began, when the log says the late clean-up left it (SX1); and one whose archive Paseo refused
when the log says so.
An agent left so keeps what its thread record gives: with a record that verifies for it, it can reply under its thread's
rules (also after a restart with the same keys, and also when the message never reached it); without one, its reply is
refused (`no-thread`).

**Test:**

- the request model's I7; "SX7: an agent left open at the stop after its thread record was written can reply after a
  restart with the same keys"
- "SX7: an agent left open at the stop before its thread record was written cannot reply after a restart"
  (`test/sb-late-send.test.ts`)
