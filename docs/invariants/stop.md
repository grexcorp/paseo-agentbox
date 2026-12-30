# Stop

Code: `server/stop.ts`, `server/caller.ts`, `server/lifetime.ts`, `server/data-dir.ts`, `server/credential-store.ts`, `server/plugin.ts`

In `test/stop.test.ts`. The plugin does not rely on Paseo to stop calling it, nor to drop what the plugin
calls after its stop. One stop object (`PluginStop`) has two moments: the stop *begins* when Paseo asks the
plugin to stop, and it is *over* when the plugin's stop function returns, also when it ran out of time.
Everything the plugin registers with Paseo and calls on it goes through `PluginStop.host`: RPCs, hooks, the
subscription a connected app holds open (`seeApps`, which only lets the own client count), the plugin's own client (P6), the usage source, settings listeners, notifications, and Paseo's API as handlers get it, narrowed to the calls in
`PASEO_CALLS`. Paseo's CLI, the one way to Paseo's schedules, is started only by `PaseoCli` (`server/paseo-cli.ts`),
which gets the same stop. Every file the plugin writes or deletes goes through `DataFolder`. P1 calls every RPC and every
hook the plugin registered, P1 and P3 every Paseo call the plugin can make, and P1 and P3 every write `DataFolder`
offers, so one added later is covered without a change to the tests. The stop itself is `Lifetime.stopWithin`: every
owner of work that must end with the plugin registers with the lifetime where it is created (`Lifetime.own`), so one
added later is waited for without a change to the stop (P5).

### P1

Once the stop has begun, nothing new starts, and nothing changes Paseo or sends a notification, also not work already
under way.
Every RPC the plugin registered and every usage read answers "The plugin stopped" before its handler runs, pure reads
too, so no answer shows state from before the stop; every hook Paseo still calls does nothing and leaves its request as
it is, but the vault's handler of a launch hook, which refuses its start as the plugin stopping (it would start
outside its box; the Switchboard part's handler of `agent.open.before`, after it, leaves its request as it is); a write
of a settings document starts no work of the plugin.
What these start does not happen: no request to Infisical, no file written or deleted, no Claude account checked, no
Podman started.
Every Paseo call of the kind "change" in `PASEO_CALLS` (a workspace's metadata or archive; an agent's create, reload,
message, metadata or archive; Paseo's switch for its agent tools) and every notification throws "The plugin stopped" at the moment it would be made, whoever
makes it (an RPC, a hook or background work under way when the stop began), so no agent is reloaded or sent a message,
no metadata is written, nothing is created or archived and no notification is sent; the caller's own error path runs,
and it needs no check of `begun` of its own.
Paseo's schedules, which the plugin reaches only through Paseo's CLI (the Switchboard part's schedule create and delete,
and its schedule list), are kept the same way by the CLI runner (`PaseoCli` in `server/paseo-cli.ts`, PC5), not by
`PASEO_CALLS`: once the stop has begun, no run of the CLI starts, the list included, and the runs under way are killed;
each answers `stopped`, so no schedule is created or deleted.
Reads of Paseo's API are not refused.
The plugin's own file writes still land until the stop is over (P3), so work under way keeps its records (a Claude
account's move, its override).
The RPCs of the settings documents are Paseo's own (`registerSettings`): no plugin code runs for them and the write is
Paseo's, so they are outside this gate.

**Test:**

- "P1: after a stop, every RPC answers that the plugin stopped and starts no work"
- "P1: after a stop, every hook Paseo still calls does nothing"
- "P1: once the stop has begun, the plugin's settings listeners do nothing"
- "P1: once the stop has begun, every Paseo call that changes something and every notification refuses, while reads
  answer and writes to the data folder land until the stop is over"
- "P1: a hook under way when the stop begins makes no Paseo change and sends no notification after it, and its file
  writes still land (agent.turn.after)"
- "P1: a hook under way when the stop begins makes no Paseo change and sends no notification after it, and its file
  writes still land (agent.open.before)"
- "P1: once the stop has begun, a schedule create or delete through Paseo's CLI is refused by the plugin's CLI runner
  (PC5), answering stopped, and Paseo's CLI does not start"

### P2

Work an RPC or a hook began before the stop ends before the stop does, within the stop's time: the stop waits for the
RPCs and hooks under way and the background work they handed on (RB3), then for the writes they handed in.
Such work goes on to its end after the stop began, but under P1's rule: its Paseo changes and notifications from then on
throw "The plugin stopped" (a switch after a failed turn moves the agent's record but does not open it again; a waiting
agent whose resume the stop overlaps is not told to go on and stays on the waiting list, also when the message that
would tell it fails, as a failure ends a wait only while the decision still holds (C12)), while its file writes land
until the stop is over.
A message to go on that Paseo answers only after the stop is over leaves the agent on the waiting list, as taking it off
would land after the stop and is refused (P3): the next start finds it waiting and, once its account has room, tells it
to go on, so an agent Paseo did tell gets one `Continue.` more, and one it did not is not lost; it leaves the list then.
A credential change whose turn under the host lock has not come when the stop begins changes nothing and answers "The
plugin stopped": the stop revokes with the files as they are, and nothing would revoke the sessions of an identity
replaced after that.

**Test:**

- "P2: an RPC under way when the stop begins ends before the stop does"
- "P2: a hook under way when the stop begins ends before the stop does"
- "P2: recording an untrusted workspace under way when the stop begins ends before the stop does, with its record
  landed"
- "P2: a credential change whose turn comes after the stop's revocations changes nothing"
- "P2: a connection test under way at the stop keeps no CA it fetches after the stop"
- "P2: allowing a workspace still under way when the stop ran out of time leaves it blocked"
- "P2: a waiting agent whose resume the stop's begin refuses stays on the waiting list for the next start"
- "P2: a waiting agent opened again while the stop ends stays on the waiting list for the next start, not told to go on"
- "P2: a waiting agent whose message to go on fails as the stop begins stays on the waiting list for the next start"
- "P2: a waiting agent whose message to go on answers (taken) only after the stop is over stays on the waiting list, and
  the next start tells it to go on once more"
- "P2: a waiting agent whose message to go on answers (failed) only after the stop is over stays on the waiting list,
  and the next start tells it to go on once more"

### P3

Once the stop is over, nothing lands: every write and deletion in the data folder and the credential files refuses with
"The plugin stopped" at the moment it would happen, whatever began it (an RPC, a hook, a timer); every Paseo call that
changes something and every notification still refuses, as since the stop began (P1).
A write under way when the stop ends is waited for before the stop returns, so none lands after it.

**Test:**

- "P3: once the stop is over, every write to the data folder and every Paseo call that changes something refuses"
- "P3: a credential save under way when the stop ran out of time stores nothing after it"
- "P3: a failed turn handled across the stop moves no agent after it"
- "P3: a CA write handed in before the stop ran out of time does not land after it"
- "P3: allowing a workspace whose write was handed in before the stop ran out of time does not land after it"

### P4

When the process ends during a credential save or deletion, between its files, the next start never logs in with a
client ID and secret that were not stored together: a save writes a fingerprint of the pair first and a deletion removes
it last, and a pair that does not match its fingerprint is refused with "The stored client ID and secret do not belong
together; store them again" in the catalog, the status and the connection test, holding neither value. A half-deleted
pair has a file missing and cannot log in. A pair without a fingerprint is refused the same way: a save writes it first
and a deletion removes it last, so the plugin never leaves such a pair: only a data folder changed by hand holds one.
What a save cut off there left beside the files, the client secret in it, goes with the next save, with a deletion and
after the next start: at once when it is 10 minutes old, else as soon as it is, since a newer one may be a save another
process is still at. The client secret takes its place last, so a cut-off save leaves none in its place without the
client ID it belongs to; what it leaves there without one is a client ID and the fingerprint.
A save beside files of the user's own whose settings were not written is taken back by the app, and only the pair just
stored: it goes only when the settings, read in the turn of a credential change, lead to neither of its files, by the
file itself and not its path.
Where nobody asks for that (the app was closed, or no answer came), the pair stays, and the *Credentials* row says it is
stored but not in use and deletes it on a press, by the same check. Where it can't be known whether the pair is in use,
as the settings can't be read or one of their paths can't be followed, it stays too, but is not called unused and not
offered for deletion. A path with nothing at its end leads to no stored file, and neither does one with
`$CREDENTIALS_DIRECTORY` while that is not set for the daemon.
The same holds for the proxy CA and its record: a CA file its record does not describe is not used after a restart, unless the record names it as the CA before the changed one.
Then only the changed CA's file did not land: launches keep the one they had, and the changed one is fetched again at once and told as changed; a launch meanwhile waits for that fetch as for a first one.
Each file, of a pair or alone, is written beside its place and is on the disk whole before it takes its name (`server/data-dir.ts`).

**Test:**

- "a pair whose save was cut off between its two files is not used, and says so"
- "a deletion cut off between the two files leaves nothing that logs in"
- "a pair without a fingerprint is not used, and says so", "what a save cut off by the end of the process left beside
  the files goes with the next save and with a deletion, and nothing else there does" in `test/credentials.test.ts`
- "B270: Store cut off at any step leaves no secret beside the files after the next start, and no pair out of sight or
  taken away", "B270: what a save of another process may still be writing stays until it is old", "B270: a pair stored
  beside the user's own files is taken back when the settings were not written, and those files go on", "B270: a stored
  pair the settings name by any path to one of its files, or may name, is never taken for unused", "B270: a path
  with $CREDENTIALS_DIRECTORY leads to no stored file while the daemon has none, and to the one it names else", "B270: a
  stored pair stays where the settings can't be read" in `test/credential-cut-off.test.ts`
- "a CA file its record does not describe is not used after a restart", "a changed CA whose file did not land beside its
  record is told as changed after a restart, also when the record from before could not be brought back or the process
  ended in between", "a launch right after a start that finds only the CA before the changed one waits for the changed
  one, and keeps the one before when the proxy hands out none" in `test/proxy-ca.test.ts`
- "a written file is on the disk whole before it takes its name" in `test/data-dir.test.ts`

### P5

The stop returns within its time whatever an outside call on its path does. The stop is `Lifetime.stopWithin`
(`server/lifetime.ts`), and the plugin's stop function (`stopPlugin` in `server/plugin.ts`) only makes the stop's
deadline (`STOP_BUDGET_MS`) and calls it. Each owner registers where it is created (`Lifetime.own`), with a phase and its
step: at `begin` the box runner and the Paseo CLI runner kill their runs, the plugin ends its upkeep timer and its
settings subscription; then, in the order of `STOP_PHASES`, `read` (the sessions' turn under the host lock reads the
settings the stop decides with), `revoke` (the rest of that turn: every session and the checks for leftovers),
`write` (it begins once the calls under way and the work they handed on have ended, waited for at this one place
in the stop; then the proxy CA and the untrusted store wait for the writes handed in, the Claude accounts and the
Switchboard part close) and `report` (what the stop revoked, or what may stay active).
The stop waits for each phase only through the stop's deadline, so no owner holds it past its time (only `PluginStop.end`, see *Narrowed*); a step's error is
dropped, and every step is started also once the time is up, so each owner closes.
The owners the plugin builds (the proxy CA store, the untrusted store, the Claude accounts, the Switchboard part, the
box runner and the Paseo CLI runner) take `Registrar`, which offers nothing but `own`, so each reaches the clock and
the stop's state only by registering. The type holds it for every part: what starts work past a call or hangs on the
stop's begin (`background`, `answerWithin`, `later`, `every`, `signal`) exists only on the `Registration` that `own`
answers, not on `Lifetime`, so a part that takes the whole `Lifetime` cannot start such work without registering (the
session manager and stage 2 of the Switchboard part take a registration too).
A step registered once the stop has started its phase runs at once, with the stop's deadline, and is not waited for.
The read of the settings the stop decides with takes at most a small share of that time (`STOP_READ_MS`, from when it
begins), and the stop's time ends it too; the revocations run in the stop's remaining time, or in a time of their own
once it is up: a read that does not answer in its share or before the stop's time is up, fails or throws counts as
unreadable, so nothing is left to the next start, the client stays able to log in for the revocations, and the log says
the sessions may stay active until they expire.
A turn that begins just before the stop's time is up may so have its read cut off and then does not retire a client a
change it overtook replaced: revoking before Paseo ends the process comes first.
A turn that begins after the stop's time but before Paseo ends the process (2 s after asking) and whose read hangs asks
its first revocation only after the read's share, so possibly after the process ended; accepted, as such a turn's read
decides whether it retires a client and what it logs.
The report the stop gives once its time is up never waits for the settings, also when launches that held its turn up end
just after: it says what the stop's turn decided if it has, otherwise it leaves nothing to the next start, and the log
says that what the stop could not look for, named as the connection in use at the stop, may stay active until it expires
(the next start's check still looks when it uses the same connection).
A turn that launches held up past the stop's time still decides from its own read, within its own small share, as its
revocations get a time of their own: a client the saved settings replaced is retired then.
*Narrowed:* the stop's last step, `PluginStop.end`, waits for the writes under way without a deadline (each a few file
operations, see P3).

**Test:**

- "P5: a stop whose read of the settings answers only after its share of the stop's time revokes with the connection in
  use before it returns"
- "P5: a stop whose read of the settings never answers revokes with the connection in use before it returns"
- "a stop whose read of the settings throws at once still revokes with the connection in use, logging in again"
- "P5: the stop's time cuts off its read of the settings when the read's own share has not passed, which counts as
  unreadable, and the revocations then get a time of their own"
- "P5: a stop whose time runs out during its read of the settings still revokes with a time of its own"
- "P5: a stop whose turn a launch holds until just before its time is up asks to revoke once its time is up, also when
  its read then hangs"
- "P5: a stop's turn whose read begins just before the stop's time is up has the read cut off by it, retires no client a
  change it overtook replaced and still revokes"
- "P5: once the stop's time is up, its report does not wait for the settings and its turn's read keeps to its share,
  also when a launch ends just after"
- "P5: a stop a launch holds up past its time says what may stay active, naming the connection in use"
- "P5: a stop's turn that launches hold up past its time still reads the settings and retires a client they replaced"
- "upkeep: runs under the registration `upkeep` is handed, every `pruneIntervalMs`, until the stop begins" in
  `test/plugin.test.ts`
- "lifetime: the stop runs its phases in order, each once every owner of the one before has ended, and then is over",
  "lifetime: an owner that hangs is cut at the stop's deadline, and the later phases still run, as does one whose step
  fails", "lifetime: an owner's begin step runs as the stop begins, at once for one that registers after it began, and
  only once", "lifetime: a begin step that throws keeps no other owner from closing and the stop from running its
  phases", "lifetime: a step registered once the stop has started its phase runs at once and is not waited for",
  "lifetime: work that outlives a call starts only from an owner's registration, never from the lifetime itself" (a
  type test: the typecheck fails otherwise), "lifetime: the stop's write phase begins once every call under way and the
  work it handed on have ended" in `test/lifetime.test.ts`

### P6

One place decides which of Paseo's clients the plugin works with, `PluginStop` in `server/stop.ts`; nobody else asks for
`server.paseo`.
Every handler and all work after it use the client Paseo gives the plugin for as long as it runs, never the one an app's
call brought, which acts with that app's rights and which Paseo closes as the call ends
([Security: Who may call the plugin](../security.md#who-may-call-the-plugin)).
It counts from the first RPC, hook or connected app on, which shows that Paseo knows the plugin's hooks, or
`OWN_CLIENT_AFTER_MS` after the start without one, so after a restart the plugin works with no app connected; not
before, as an agent opened then would start without its session and its box.
*Narrowed:* that Paseo knows the hooks after `OWN_CLIENT_AFTER_MS` is a time taken from its limits, not an answer of its.

**Test:**

- "P6: the plugin's own client counts without a call of Paseo's, but only once Paseo had time to know the plugin's hooks", "P6: the
  first call of Paseo's shows that it knows the plugin, so the own client counts at once, and is told once", "P6: work
  goes on with the own client after the app's call or subscription that began it has ended, whose client Paseo closes",
  "P6: once the stop has begun the own client no longer comes to count" in `test/own-paseo.test.ts`
- "the app's git: a click runs a minute after a restart with no app connected" in
  `test/app-git.test.ts`

### P7

A handler hears who made its call as Paseo names it (`account` and `origin`, read in one place, `callerOf` in
`server/caller.ts`), and "unknown" for each that Paseo does not name, names empty or names in a form not known there:
never "from the app".

**Test:**

- "P7: a handler hears who made the call as Paseo names it, and unknown for what Paseo does not name" in
  `test/own-paseo.test.ts`

### P8

No RPC and no subscription of the plugin asks for less than `daemon.manage`, as none of its settings does, so an account
without it calls none of them.
The four calls of the [queue's tab](queue-tab.md) name that permission themselves; every other call names none, and Paseo
asks for it by default.
What Paseo itself opens with less, such as its usage list with the Claude accounts, is no call of the plugin's
([Security: Who may call the plugin](../security.md#who-may-call-the-plugin)).

**Test:**

- "P8: Paseo lets no account without daemon.manage call the plugin: no RPC or subscription asks for less" in
  `test/stop.test.ts`

Not covered: what Paseo does with a call the plugin made before the stop was over. A metadata write or an
agent reload that Paseo is still carrying out when the stop begins or returns may take effect afterwards; the
plugin makes no such call once the stop has begun. Requests to Infisical are not refused either: the stop's own
revocations go on after it ran out of time, while the process lives, so that fewer sessions stay active, and a
connection test under way may still fetch its one-minute test session, which it revokes itself. An agent's
open whose Claude account decision outlasts the open hook's share is refused (RB2).
