# Stop

Code: `server/stop.ts`, `server/data-dir.ts`, `server/credential-store.ts`, `server/plugin.ts`

In `test/stop.test.ts`. The plugin does not rely on Paseo to stop calling it, nor to drop what the plugin
calls after its stop. One stop object (`PluginStop`) has two moments: the stop *begins* when Paseo asks the
plugin to stop, and it is *over* when the plugin's stop function returns, also when it ran out of time.
Everything the plugin registers with Paseo and calls on it goes through `PluginStop.host`: RPCs, hooks, the
usage source, settings listeners, notifications, and Paseo's API as handlers get it, narrowed to the calls in
`PASEO_CALLS`. Paseo's CLI, the one way to Paseo's schedules, is started only by `PaseoCli` (`server/paseo-cli.ts`),
which gets the same stop. Every file the plugin writes or deletes goes through `DataFolder`. P1 calls every RPC and every
hook the plugin registered, P1 and P3 every Paseo call the plugin can make, and P1 and P3 every write `DataFolder`
offers, so one added later is covered without a change to the tests. P5's check of the waits on the stop path reads the source
instead: it covers the stop path's functions named in the test, so a function added to the stop path is covered
only once it is named there.

### P1

Once the stop has begun, nothing new starts, and nothing changes Paseo or sends a notification, also not work already
under way.
Every RPC the plugin registered and every usage read answers "The plugin stopped" before its handler runs, pure reads
too, so no answer shows state from before the stop; every hook Paseo still calls does nothing and leaves its request as
it is; a write of a settings document starts no work of the plugin.
What these start does not happen: no request to Infisical, no file written or deleted, no Claude account checked, no box
command started.
Every Paseo call of the kind "change" in `PASEO_CALLS` (a workspace's metadata or archive; an agent's create, reload,
message, metadata or archive) and every notification throws "The plugin stopped" at the moment it would be made, whoever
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
together; store them again" in the catalog, the status and the connection test, holding neither value.
A half-deleted pair has a file missing and cannot log in.
*Narrowed:* a pair stored before the fingerprint existed has none and is used as it is.
A pair stored by version 1.4.0 after a downgrade, or written into the stored files by anything but the plugin, no longer
matches the fingerprint left there and is refused until it is stored again.
The same holds for the proxy CA and its record: a CA file its record does not describe is not used after a restart.

**Test:**

- "a pair whose save was cut off between its two files is not used, and says so"
- "a deletion cut off between the two files leaves nothing that logs in"
- "a pair stored before there was a fingerprint is still used" in `test/credentials.test.ts`

### P5

The stop returns within its time whatever an outside call on its path does, as far as a source check of the stop path's
functions reaches: in `nextStart`, `stopping` and the stop function `stopPlugin` (`server/plugin.ts`), every await and
every returned call goes through the lifetime's bounded wait (`stop.wait`) under the stop's deadline (in `nextStart`,
the read's own share, inside which a wait under the stop's deadline ends the read sooner when the turn begins before
the stop's time is up), passes the stop's deadline or signal or calls another of these functions; an
`await using` declaration, whose disposal nothing bounds, fails the check.
The check names each expression that holds the signal there and the one binding of each name it goes through (an
assignment to one, also through a type assertion or `!`, fails it), and fails when one of these functions binds a name
it reads (`stop`, `timeoutSignal`, `limitOf` or one of these functions) itself; the functions
these call are not part of it, and keep to the stop's time only as far as they keep to the signal they get.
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
*Narrowed:* the stop function's last step, `PluginStop.end`, waits for the writes under way without a deadline (each a
few file operations, see P3); it is the source check's one named exception, `stop.end()`.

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
- "P5: no await or returned call in the stop path's functions waits without the stop's deadline, except stop.end()",
  with the check's own tests "P5: the stop path's source check finds a signal variable that does not hold the stop's
  signal"
- "P5: the stop path's source check finds a promise a stop-path function returns without the stop's deadline"
- "P5: the stop path's source check takes only its own functions for stop-path functions"
- "P5: the stop path's source check finds a helper or a stop-path function that a stop-path function binds itself"
- "P5: the stop path's source check reads a parameter list with a call in it to its end"
- "P5: the stop path's source check reads code after a string with // in it"
- "P5: the stop path's source check finds a parameter of a method, accessor or constructor that shadows the stop's
  signal"
- "P5: the stop path's source check counts an await using as a wait without a deadline"
- "P5: the stop path's source check finds the stop's deadline assigned through a type assertion or a non-null assertion"

Not covered: what Paseo does with a call the plugin made before the stop was over. A metadata write or an
agent reload that Paseo is still carrying out when the stop begins or returns may take effect afterwards; the
plugin makes no such call once the stop has begun. Requests to Infisical are not refused either: the stop's own
revocations go on after it ran out of time, while the process lives, so that fewer sessions stay active, and a
connection test under way may still fetch its one-minute test session, which it revokes itself. An agent's
open whose Claude account decision outlasts the open hook's share is refused (RB2).
