# Switchboard part

Code: `server/switchboard/index.ts`, `server/switchboard/reads.ts`

The seam of the Switchboard part and the read layer every stage uses. `createPlugin` starts the part through
the plugin's `PluginHost`, data folder and one `PaseoCli`. Tests in `test/sb-core.test.ts` and
`test/sb-rules.test.ts`; the part's own tests start it through `test/switchboard/harness.ts` (Switchboard's fake
Paseo host, whose behaviours `test/sb-fake-host.test.ts` pins) and fake the CLI with
`test/switchboard/fake-paseo.ts` (pinned in `test/sb-fake-paseo.test.ts`), either on the PATH the runner hands
on or through its `exec` option.

### SC1

`createPlugin` starts the part once, after the vault's own hooks, with the plugin's stop, data folder and log; its stop
awaits the part's `close()` within the stop's time and returns only once it ended.
The part registers the `messages` document and opens its keys, so a first start's secret lands before the stop is over.

**Test:**

- "createPlugin starts the part once, after the vault's hooks, with the plugin's stop, data folder and log"
- "a stop runs the part's close() and returns only once it has ended"
- "the plugin's part registers the messages document and opens its keys in the plugin's data folder"

### SC2

While Switchboard does the job (the job is not this plugin's, `jobAssigned`, MT6), whatever the document switches on:
the part runs no CLI call but the schedule list (`schedule ls --json`), which the schedules and agent schedules RPCs
read for the owner's screens and the agent schedules' delete reads before it refuses; besides the messages document, it
reads of Paseo only the agent and project list (for that RPC and the threads RPC), the provider list (for the lists and
pair-notes RPCs) and each open thread's origin agent (for the threads RPC); it makes no call `PASEO_CALLS` marks
`"change"`, sends no notification, starts no listener, sets no service token (`token.set` refuses), deletes no agent
schedule (`agent-schedules.delete` refuses) and leaves an agent's start as it is.
Its only writes: the takeover (`takeover.import`, TK1 to TK3), which with no Switchboard on the host refuses and writes
nothing; and a start with no stored secret (`SwitchboardKeys.open`) removes a token hash (`switchboard/token-sha256`)
left there without its secret, writes a new `switchboard/secret` and `switchboard/fingerprint` (replacing a fingerprint
left there without its secret) and makes the data folder and `switchboard/` private (mode 0700), creating them, and the
data folder's missing parents, when missing.
Nothing else in the data folder is written, removed or changed in mode.

**Test:**

- "SC2: while Switchboard does the job, the part's RPCs, hooks and an agent's start run only the CLI's schedule list,
  only read Paseo, start no listener and write only a first start's keys"
- "SC2: while Switchboard does the job, a start with only a token hash stored removes it and writes a new secret and
  fingerprint, and the part then acts as on a first start"
- "SC2: while Switchboard does the job, a start with only a fingerprint stored replaces it with one that belongs to a
  new secret"
- "SC2: while Switchboard does the job, a first start in a data folder others can open makes it private and leaves the
  vault's files there as they are"

### SC3

Keys the part cannot open (see SK4) are logged once, with the error's code and no path, and nothing in the private
folder is changed.
As Switchboard without its store, messages and schedules set by agents stay off as long as the start runs (stage 1
enables no agent schedule without the secret), while stage 1 still tidies up the runs of the schedules the owner
enabled, unless the document says `agent-vault` and names a listen target: then the part does none of the job, stage 1
included (TK4).
Keys that do not belong together (SK3) are refused again at every start, so their line says so and promises no start:
they stay off until the keys are stored again (the takeover stores Switchboard's in their place, and they work at once,
TK3), holding neither value.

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
settings read, the CLI's list) only in `reads.ts`; log lines and errors built only in `texts.ts`, and nowhere a read of
an error's message or stack or a throw of a literal; the CLI's runner named only in `reads.ts`, `writes.ts` and
`index.ts`; `within(` only in `reads.ts` and `timedWrite`.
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
`portFor` together.
Until the first bind after a start has been tried the port counts as not the part's; a change RPC (`token.set`, the
settings screen's delete) therefore first waits, within its time limit, for the settings applies under way (`applied`),
so it never refuses as a job not here only because that bind has not come yet.

**Test:**

- "TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one
  retry after that server closes"
- "right after a start with the job here and a listen target, setting the token waits for the first bind and stores it"
- "right after a restart, the settings screen's delete waits for the first bind and deletes"
