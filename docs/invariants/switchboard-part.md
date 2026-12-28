# Switchboard part

Code: `server/switchboard/index.ts`, `server/switchboard/reads.ts`

The seam of the Switchboard part and the read layer every stage uses. `createPlugin` starts the part through
the plugin's `PluginHost`, data folder and one `PaseoCli`. Tests in `test/sb-core.test.ts` and
`test/sb-rules.test.ts`; the part's own tests start it through `test/switchboard/harness.ts` on the tests' one fake
Paseo host (`test/fake-host.ts`, whose behaviours `test/sb-fake-host.test.ts` pins). `openPart` and `startPart` open the part with the
in-process fake of the CLI (`fakePaseo` in `test/switchboard/fake-paseo.ts`, pinned in `test/sb-fake-paseo.test.ts`)
unless the test names another runner (`PartOptions.runner`), so no call starts a program and a time limit needs no
rule of its own; the fake is held to the real runner by `test/sb-cli-contract.test.ts`.

### SC1

`createPlugin` starts the part once, after the vault's own hooks, with the plugin's stop, data folder and log; the part
registers its `close()` with the plugin's lifetime (`Lifetime.own`, the stop's write phase), and the stop waits for it
within the stop's time and returns only once it ended.
The part registers the `messages` document and opens its keys, so a first start's secret lands before the stop is over.

**Test:**

- "createPlugin starts the part once, after the vault's hooks, with the plugin's stop, data folder and log"
- "a stop runs the close step the part registered and returns only once it has ended"
- "the plugin's part registers the messages document and opens its keys in the plugin's data folder"

### SC2

While the job is turned off (`activeIn: "not-here"`, `jobAssigned`, MT6), whatever the document switches on:
the part runs no CLI call but the schedule list (`schedule ls --json`), which the schedules and agent schedules RPCs
read for the owner's screens and the agent schedules' delete reads before it refuses; besides the messages document, it
reads of Paseo only the agent and project list (for that RPC and the threads RPC), the provider list (for the lists and
pair-notes RPCs) and each open thread's origin agent (for the threads RPC); it makes no call `PASEO_CALLS` marks
`"change"`, sends no notification, starts no listener, sets no service token (`token.set` refuses), deletes no agent
schedule (`agent-schedules.delete` refuses) and leaves an agent's start as it is.
Its only write: a start with no stored secret (`SwitchboardKeys.open`) removes a token hash (`switchboard/token-sha256`)
left there without its secret, writes a new `switchboard/secret` and `switchboard/fingerprint` (replacing a fingerprint
left there without its secret) and makes the data folder and `switchboard/` private (mode 0700), creating them, and the
data folder's missing parents, when missing.
Any start removes what a cut-off write left beside the keys (SK3).
Nothing else in the data folder is written, removed or changed in mode.

**Test:**

- "SC2: while the job is turned off, the part's RPCs, hooks and an agent's start run only the CLI's schedule list,
  only read Paseo, start no listener and write only a first start's keys"
- "SC2: while the job is turned off, a start with only a token hash stored removes it and writes a new secret and
  fingerprint, and the part then acts as on a first start"
- "SC2: while the job is turned off, a start with only a fingerprint stored replaces it with one that belongs to a
  new secret"
- "SC2: while the job is turned off, a first start in a data folder others can open makes it private and leaves the
  vault's files there as they are"

### SC3

Keys the part cannot open (see SK4) are logged once, with the error's code and no path, and nothing in the private
folder is changed but what a cut-off write left beside the keys, which goes unless the folder itself is refused (SK3).
As Switchboard without its store, messages and schedules set by agents stay off as long as the start runs (stage 1
enables no agent schedule without the secret), while stage 1 still tidies up the runs of the schedules the owner
enabled, unless the job is this plugin's (MT6) and the document names a listen target: then the part does none of the
job, stage 1 included (TK4).
Keys that do not belong together (SK3) are refused again at every start, so their line says so and promises no start:
they stay off until the keys are made anew (SK3), holding neither value.

**Test:**

- "a key folder the part cannot use is logged once, without a path, and changes nothing there; stage 1 runs on without
  it"
- "keys that do not belong together are logged as such, holding neither value, and a second start still refuses them"

### SC4

Every read of Paseo, of the settings and of the CLI's schedule list has a time limit; a read past it fails closed (not
read, unreadable, timed out) and the CLI call is killed.
Cases it closed: the route's first settings read and the sender lookup rejected, so a request ended in the catch-all
line instead of a refusal with its reason word.

**Test:**

- "a read over its time limit fails closed: Paseo or the CLI that never answers counts as not read"

### SC5

In `server/switchboard/`, read as the compiler parses it: Paseo changes (the calls `PASEO_CALLS` marks `"change"`,
notifications, the CLI's create and delete) only in `writes.ts`; Paseo reads (the calls marked `"read"`, a timeline, a
settings read, the CLI's list) only in `reads.ts`; errors built only in `texts.ts`, and nowhere a read of an error's
message or stack or a throw of a literal; the CLI's runner named only in `reads.ts`, `writes.ts` and `index.ts`;
`within(` only in `reads.ts` and `timedWrite`.
Log lines are built in `texts.ts` too, which this check does not hold; the type holds only that the part's `log` takes
a `LogText` made by the builders of `server/log-text.ts` (LG2), not where it is built.
A rule about a file not there yet passes.
Cases it closed: Switchboard's call sites of one CLI command counted different answers as success (*One command, two
success criteria*: the schedule delete, and the create's ID read by its flow); stage 1 read its run with its own
`refresh()` and took the placement's project itself, without the exact ID check of the one agent lookup, so an ID Paseo
resolved as a prefix of another agent's was acted on as that agent.

**Test:**

- "the part keeps its module rules" and the rules' own tests in `test/sb-rules.test.ts`

### SC6

Once the job is this plugin's (`jobAssigned`, MT6), the part does the job only while the listen port is its own (TK4):
every decision before a write and the badge ask `doesTheJob` (`server/switchboard/index.ts`), which is `jobAssigned` and
`portFor` together. Until the first bind after a start has been tried the port counts as not the part's; a change RPC
(`token.set`, the *Connections* page's delete) therefore first waits, within its time limit, for the settings applies
under way (`applied`), so it never refuses as a job not here only because that bind has not come yet.

**Test:**

- "TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one
  retry after that server closes"
- "right after a start with the job here and a listen target, setting the token waits for the first bind and stores it"
- "right after a restart, the settings screen's delete waits for the first bind and deletes"

## The job and the listen port

Code: `server/switchboard/index.ts`, `server/switchboard/stage2.ts`, `shared/switchboard/settings.ts`

The job is this plugin's unless the document turns it off (`jobAssigned`: `activeIn` is not `not-here`); *Turn On* and
*Turn Off* are client writes of `activeIn`, and the listen port is the lock against any other program that may hold it.
Tests in `test/sb-job.test.ts`.

### TK4

The port is the lock: while the job is this plugin's (MT6) and the document names a listen target (stage 2 on, a valid
address and port) and another program holds that port (EADDRINUSE), or the part has not bound it yet, the part does
nothing that SC2 forbids, whatever happens (runs ending, opens, RPCs, settings saved again, retries), and tries the port
again every `portRetryMs` (2 s), logging the taken port once.
It does the job within one retry after that program closes it.
With keys (or a count of thread replies) this start refused (SC3) the part never binds the listen target, so it cannot
learn whether another program holds it: it then does none of the job at all, stage 1 included, opens no port and tries
no probe bind (which could take the port from that program for a moment); the status says `keys-refused`, and the
listener status says only that the part does none of the job; what to do is the Messages tab's phase (MT1): new keys
(docs/reference.md).
Without a listen target it does the job at once; a bind that fails for another reason than EADDRINUSE leaves no one
listening there and does not hold it back. An address the host does not have (EADDRNOTAVAIL), as a tunnel's when the
daemon starts before the tunnel, is tried again in the same way until the host has it, logged once. The job's status is
`active` with `retrying` then: another program may hold the port once the address is there, so an open screen reads the
status again.

**Test:**

- "TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one
  retry after that server closes" (property over random event sequences)
- "TK4: the part sets its retries of a taken port under the registration `portRetry` is handed; the stop cancels the
  one due"
- "TK4: the waiting part logs the taken port once, not at every retry"
- "TK4: an address the host does not have yet, such as a tunnel's before the tunnel is up, is tried again until it has it;
  meanwhile the part does its job, and the log says it once"
- "TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port held by
  another program)" and the same with the port free, "TK4: with the count of thread replies refused and
  a listen target set, the part does no job and opens no port; without one stage 1 runs"
- "a refused private folder with stage 2 on: not listening, the private folder cannot be used"

### TK5

`job.status` says where the job is (`unread` while the part cannot read the document, `inactive` while the job is
turned off, `starting` while the port is not bound yet or held by another program, `keys-refused` (TK4), `active`),
once the settings applies under way have ended (within its time limit), so a bind still to come is not answered as
another program holding the port.
What the part could not read has its own value, never one of a read, with a log line.
Turning off closes the listener and frees the port, and the part does nothing from then on.

**Test:**

- "TK5: without a listen target the part does the job at once after the switch"
- "TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the job"
- "TK5: turning off closes the listener and frees the port; the part does nothing then"

### TK7

`switchTo` and `turnOff` are safe on any document: the result is a valid document, they change only what they name,
and they are repeatable; `switchTo` and `turnOff` give back the same document when there is nothing to change, so
nothing is written.

**Test:**

- "TK7: switchTo and turnOff are safe on any document: valid, idempotent, and they change only what they name"
