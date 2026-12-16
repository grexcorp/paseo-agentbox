# Invariants and the tests that check them

What the tests check today.
Where a test checks less than the invariant first planned, the entry says so and why.
Each invariant is a section: its ID as the heading, its text with each sentence starting a line of its own, and its
tests as a list, one item per test or group of them with their file.
Lines stay short (at most 400 characters, `test/doc-test-names.test.ts` checks it), so two pull requests that change
one invariant meet in a line only when they change the same sentence.
Test names are quoted exactly as in the test files: every quote in an invariant's test list and in the prose, but a
section's name or an invariant's own text, is a test's name (an ellipsis standing for any text), in the file its list
item names for it. `test/doc-test-names.test.ts` checks that here and in the Covered by lists of the Known classes of
[CONTRIBUTING.md](../CONTRIBUTING.md).

## Assignment (`shared/assignment.ts`, `shared/hosts.ts`)

Property tests over generated catalogs and entry lists, all in `test/assignment.properties.test.ts`.
Single entries are never left out, so two single entries on one host would clash in the session. No change
the picker applies adds such a pair, also when the saved list changed since the picker showed it (A4-stale);
A1 and A4 start from lists without such a pair.

### A1

For a list the picker can produce, no two services of the expansion share a host:port key; for any list, the only
clashes left are between two single entries.
*Narrowed:* the plan said "never", but a single entry is never left out.

**Test:**

- "A1: the services of an assignment never share a host:port key"

### A2

Every service of the expansion is in the catalog, appears once and is reached by a single entry or a whole bundle;
`dropped` is exactly the entries with nothing behind them in the catalog; the order of the entries does not matter.
*Narrowed:* "reaches nothing" means "has no service in the catalog"; an entry whose services are all left out or already
reached is not dropped.

**Test:**

- "A2: services come from the catalog, entries that reach nothing are dropped"
- "A2: the order of the entries does not matter"

### A3

Single entries are always kept; a bundle member that clashes is in `leftOut` (with the bundle, the service it clashes
with and the shared keys), never in `services`; every member of a whole bundle is either used or left out.

**Test:**

- "A3: single entries win; a clashing bundle member is left out, not used"

### A4

From a list the picker can produce, no change ends in two single entries on one host, also over many steps from an empty
list.
Covers the changes the picker offers, plus whole-bundle switches, switching any service on or off and `preferService`
called directly.
*Narrowed:* only from lists without two clashing single entries.

**Test:**

- "A4: no change the picker offers ends in two single entries on one host"
- "A4: the switches without a pick from the picker"

### A4-stale

A change the picker decides on the list it shows and applies to another list, as saved meanwhile elsewhere, never ends
in two single entries on one host: switching on a service that clashes with one the saved list uses leaves that list as
it is.
Added in the final review: the picker checked the list on screen and wrote to the saved one.

**Test:**

- "A4-stale: a change decided on the list shown and applied to the list saved by then adds no clash"
- plus the example "final review: switching on a service that clashes with one saved meanwhile leaves the list as it is"

### A5

Switching a service off removes it entirely, keeps every other single entry and keeps every other member of the split
bundles that was used before.

**Test:**

- "A5: switching a service off removes it and keeps the rest of its bundles"
- plus the examples "a member left out only for the service switched off comes in" and "switching off keeps the members
  used before over what another bundle could now bring"

### A5b

Switching a service off brings in every member of its split bundles that then clashes with nothing used.

**Test:**

- "A5b: switching a service off brings in the members of its bundles that clash with nothing"

### A6

Taking a left-out service (`preferService`) makes it used and no longer left out.

**Test:**

- "A6: taking a left-out service makes it used"

### A7

The summary mentions left-out services exactly when `leftOut` is non-empty, with their count.

**Test:**

- "A7: the summary mentions left-out services exactly when there are some"

### A8

Switching one service on has one rule, `switchServiceOn` (the list with it as a single entry, or the list as it is with
the clash, said in the picker's words), which the Agent Vault tab's picker and Add the Service both take.
Add the Service, which the Connections tab's sheet offers a project without the messages service (`addSingleService`),
applies it to the project's list as saved: the same list the picker's switch makes, refused by a code
(`AddServiceProblem`) on a clash (with the services it clashes with, never their host), when the catalog does not list
the service or past a cap of the list (`OwnListProblem`, which `setAssignment` and `changeProjectList` give and the
Agent Vault tab words by `OWN_LIST_TEXTS`), and no write when the project has the service already (by a single entry or
a bundle); the sheet words the code for the button before it is pressed and for its toast alike (`addServiceWorded`,
N14).
A list made from the one a project has is changed through one function (`changeProjectList`, which
`client/project-services.tsx` calls too); in client/ a service is switched on only through `switchServiceOn` (the
picker) or `addSingleService` (the sheet's write and its preview, which tries the write on the document as read),
`setSingleService` is called only to switch one off, and `setAssignment` only to drop a project's own list.

**Test:**

- "A8: Add the Service (the Connections tab) is the picker's switch-on applied to the project's list: the same list,
  refused by its code on a clash (naming the services it clashes with), when the catalog does not list it or past a cap
  of the list, and no write when the project has it already"
- "A8: one composition: a client file switches a service on only through switchServiceOn (the picker) or
  addSingleService, calls setSingleService only to switch one off, and setAssignment only to drop a project's own list
  (null); a list made from the one a project has goes through changeProjectList"

## Sessions (`server/sessions.ts`, `server/plugin.ts`)

Most of these are checked by the session model: random event sequences against the real plugin and two mock
Infisicals (`test/session-model.ts`, which also defines each check), in `test/session.model.test.ts`, test
"session model: S1, S2, S3, S4, S5-renew, S6 and S7 hold in full over random event sequences". The same file
holds fixed examples, the smallest cases found; each is listed below with the invariant it checks.

After the events have settled, every run goes on the same way: when the events stopped the plugin, S1-lost is
checked at the stop and the plugin starts anew on the same data folder, as after a restart; then one launch
per project, the leftover rounds and the renewal round; then a stop of its own. So S2-latest, S1-lost and
S5-renew are checked in runs with a stop too.

The operations S1 speaks of are a panel revoke of a project, a stop, a connection change and a credential
change (save or delete).

### S1

Once everything has settled, no session an operation must end (created before it completed, or asked for before that) is
still active in Infisical, unless a revocation failed and the log says so.
Sessions whose answer was lost are left to S1-lost.

**Tests:**

- model
- "example: an assignment changed and changed back does not revoke a session that fits"
- "example: a stop that runs out of time says so"
- in `test/stop.test.ts`: "a stop whose read of the settings fails still revokes with the connection in use, logging in
  again", "a stop whose read of the settings says invalid still revokes with the connection in use, logging in again"

### S1-known

Sessions the plugin had before an operation began are revoked when it completes (unless another such operation was still
running when it began).

**Tests:**

- model

### S1-strict

The rest of S1 at completion: also sessions under way when the operation began or asked for while it ran, and operations
that began while another one ran.

**Tests:**

- model
- "example: a panel revoke waits for a session of the project that is being created"
- "example: a stop waits for a session that is being created"
- "example: a connection change waits for a session that is being created"
- "example: a credential change waits for a session that is being created"
- "example: a credential change during a connection change runs after it"
- "example: a stop during a credential change"

### S1-handout

No launch that starts after an operation completed gets a session that operation had to end.

**Tests:**

- model
- "example: a stop during a credential change"

### S1-stop

A stop that ran out of time says so in the log when sessions it had to end are still active.
*Narrowed:* such a stop is excused from S1-known and S1-strict, because Paseo ends the plugin then and the next start's
leftover check revokes the rest; S1 still applies.

**Tests:**

- model
- "example: a stop that runs out of time says so"

### S1-lost

A session Infisical created although its answer never reached the plugin is revoked once the leftover checks had their
turn.
The one excuse: the session belongs to a connection that was replaced, and the log says sessions of a replaced
connection may stay active until they expire.
A connection whose change was saved but which a stop overtook before it was applied counts as replaced: the next start
uses the new one, and the stop retires the old client.
In a run with a stop it is checked at the stop too, where a session of the connection in use is also excused when the
stop's log says the next start's check revokes it; then the plugin starts anew and that check must revoke it.
At the stop, a session of the connection in use is also excused when the stop's log says the sessions of the connection
in use at the stop may stay active until they expire.
The plugin logs that line when a check for that connection is still noted and the stop leaves nothing to the next start:
the settings could not be read in time, they make another connection, or the stop's time was up before its turn decided
(P5).
*Corrected in the final review:* the check excused every lost session as soon as any such line was in the log, and runs
with a stop were not checked.
The same holds for a credential change a stop overtook.

**Tests:**

- model
- "example: a session request without an answer while leftovers are listed is looked for later"
- "example: a session request without an answer is looked for after a connection change"
- "example: a session request without an answer before a stop is looked for at the stop"
- "example: a session request without an answer at a stop that overtakes a connection change is not left to the next
  start"
- "example: a session request without an answer before a stop that cannot read the settings in its share may stay, and
  the log says so"

### S1-over

A session is not revoked while it fitted the assignment all along and nothing else (an operation, another connection, a
catalog change or read) ended it.

**Tests:**

- model
- "example: a launch that runs out of time during its workspace lookup does not stop renewals"
- "example: an assignment changed and changed back does not revoke a session that fits"

### S2

A launch's token comes from a connection whose Infisical, project and credential files match settings saved before the
launch ended, and its proxy URL, CA file, Git URLs and general-proxy flag all come from one such settings version; the
session belongs to the launch's project.
A proxy CA whose write waits while the proxy changes is dropped.

**Tests:**

- model
- "example: a stop during a credential change"
- "example: an assignment saved while a connection change revokes reaches the launches waiting for it"
- "example: an assignment changed and changed back does not revoke a session that fits"

### S2-latest

Once everything has settled, a launch gets the connection and the variables of the settings as last saved.
Added in PR 2: S2 alone allows an older consistent snapshot.

**Tests:**

- model
- "example: a credential change during a connection change keeps the settings as saved"
- "example: a stop during a credential change"
- "example: an assignment saved while a connection change revokes reaches the launches waiting for it"

### S3

A launch that starts after a successful catalog refresh gets no service its assignment (any version current while the
launch ran) does not reach with the catalog the refresh returned or a later one.

**Tests:**

- model
- "example: a catalog refresh does not join a read that began before it was asked for"
- "example: a stop during a credential change"
- "example: an assignment saved while a connection change revokes reaches the launches waiting for it"
- "example: an assignment changed and changed back does not revoke a session that fits"

### S3-asked

The same, checked against the catalog as it was when the refresh was asked for, so a refresh never reports a read that
began earlier.

**Tests:**

- model
- "example: a catalog refresh does not join a read that began before it was asked for"

### S4

A launch in a workspace marked untrusted gets no session.
The model covers created and trusted workspaces; the unknown and unreadable cases are examples.

**Tests:**

- model
- `test/plugin.test.ts`: "no workspace, history opens and untrusted workspaces get nothing", "hardening: an untrusted
  workspace stays blocked after a restart even when the metadata write failed", "review 2: an unreadable list of
  untrusted workspaces blocks sessions until it can be read"

### S5

Concurrent launches of one project share one fetch; a panel revoke in one project does not hold up launches in another
(only connection and credential changes and stop are host-wide).
Not checked by the random model.

**Tests:**

- `test/plugin.test.ts`: "concurrent starts in one project share one fetch", "review 3: a panel revoke does not hold up
  starts in other projects"
- `test/session.model.test.ts`: "example: a panel revoke does not hold up launches in other projects"

### S5-renew

A session past half its lifetime is renewed at the next launch (or the status says why not); a launch that ran out of
time never stops its project from renewing.

**Tests:**

- model
- "example: a launch that runs out of time during its workspace lookup does not stop renewals"

### S6

The client secret, client ID, session tokens and access tokens never appear in logs, RPC answers, errors or the
settings.

**Tests:**

- model
- `test/plugin.test.ts`: "no token in logs, status or settings", "source never logs request or response objects whole",
  "hardening: a login error that repeats the request does not carry the secret", "review 2: a long echoed secret does
  not leak in part"
- `test/connection-test.test.ts`: "connection test: nothing secret in the result or the log"
- `test/credentials.test.ts`: "a pair whose save was cut off between its two files is not used, and says so"

### S7

Once an assignment change or a catalog read has been applied and the project's turn ran, no active session of the
connection in use holds a service the assignment as last saved does not reach with the catalog as the plugin last read
it, unless its revocation failed and the log says so.
Checked after every settle.
The model also writes a project's entries another way with the same reach (single entries folded into a whole bundle, a
whole bundle written as its services), which keeps the session.
Added in the final review: nothing checked that these revocations happen.
What one connection's fetch found dropped is not shown for the next connection.

**Tests:**

- model
- "example: a session kept for entries written another way is revoked when a service leaves the bundle"
- `test/plugin.test.ts`: "final review: a session kept for entries written another way is revoked when a service leaves
  the bundle", "final review: an older session agents still use is checked against the assignment as it is now"

## Stop (`server/stop.ts`, `server/data-dir.ts`, `server/credential-store.ts`, `server/plugin.ts`)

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
every returned call goes through `untilAborted` with the stop's signal (in `nextStart`, the read's own share, which the
stop's time also ends when the turn begins before it is up), passes that signal or calls another of these functions; an
`await using` declaration, whose disposal nothing bounds, fails the check.
The check names each expression that holds the signal there and the one binding of each name it goes through (an
assignment to one, also through a type assertion or `!`, fails it), and fails when one of these functions binds a name
it reads (`untilAborted`, `timeoutSignal`, `anySignal`, `timeLimit` or one of these functions) itself; the functions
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
- "P5: the stop path's source check finds the stop's signal assigned through a type assertion or a non-null assertion"

Not covered: what Paseo does with a call the plugin made before the stop was over. A metadata write or an
agent reload that Paseo is still carrying out when the stop begins or returns may take effect afterwards; the
plugin makes no such call once the stop has begun. Requests to Infisical are not refused either: the stop's own
revocations go on after it ran out of time, while the process lives, so that fewer sessions stay active, and a
connection test under way may still fetch its one-minute test session, which it revokes itself. An agent's
open whose Claude account decision outlasts the open hook's share is refused (RB2).

## Request budget (`server/stop.ts`, `server/plugin.ts`, `server/claude-accounts.ts`, `server/switchboard/limits.ts`)

In `test/call-budget.test.ts`. Paseo gives every request it makes of the plugin 30 s (`REQUEST_TIMEOUT_MS`, Paseo
0.21.2): an RPC, a usage read, or one hook, whose handlers of one plugin it calls one after another in that one
request, calling none once the time has passed, nor any after a handler of a launch hook that refused the launch
(`invoke` and `openSession` let its error through). The plugin answers each within `PASEO_REQUEST_BUDGET_MS`
(25 s), at the one place every registration passes (`PluginStop.host`), so no handler has to keep a deadline of its
own for it. RB1 and RB2 call every RPC, usage read and hook the plugin registered, so one added later is covered without a
change to the tests; the test stands in for every outside call with one that never answers and fires the budgets
itself, so it waits for none of them.

### RB1

Every RPC and every usage read answers within `PASEO_REQUEST_BUDGET_MS`, whatever an outside call does (Paseo,
Infisical, the proxy, a Claude account check, the box command, Paseo's CLI): once the budget has run out, it answers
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
throws `PluginLateLaunchError`, whose message (its one home, in `server/stop.ts`) follows Paseo's "Plugin agent-vault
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
included: once it has passed, the account is decided with what is known (no account while the settings are not read or
the workspace not told), and nothing of that open runs later, so what its lookups answer afterwards changes no record.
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
  none for a handler that keeps it" (`test/call-budget.test.ts`)

### RB3

Work longer than a request runs after the answer, counted by the stop (`StopState.background`), or is bounded: a hook
handler whose work may take longer than its own bound hands it on with `answerWithin` (`server/stop.ts`) and answers
once it has ended or the bound has passed (the Claude accounts' handlers of a message and of a failed turn, the
workspace's note); a switch after a failed turn opens the agent again and tells it to go on in the background, after the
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
  destructuring"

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
still runs `BOUND_SLACK_MS` (100 ms) after it, and the test harnesses fail any test whose plugin logs it ("RB2: a hook
handler still running past its own bound is measured: the stop logs one line that names the hook, and none for a
handler that keeps it"). An await added to a handler without a time limit so fails a test that makes it wait past the
bound; one that no test makes wait is left to review. A handler still running once the stop is over is measured no
longer: nothing of it lands then. A blocking synchronous step (a regular expression running long) keeps every timer from firing, the
budget's too.

## Projects in the settings documents (`shared/settings.ts`, `shared/claude-settings.ts`, `shared/capped.ts`)

Both settings documents keep something per Paseo project: the own lists (`assignments`) and the own Claude
accounts (`projectAccounts`). In `test/caps.test.ts`; the property tests run with their own seed (see below).

### R1

Each record by project takes at most `MAX_PROJECTS` (1000) projects; a larger one is refused before any key or value is
read, so 200k projects cost no work per project.
Both records use the one schema `projectRecord`, and no settings document has a record or list that is not capped this
way.

**Test:**

- "a settings document past a cap is refused before any item of it is read"
- "a huge record of projects is refused at the cost of listing its keys: 200k with own services, 200k with own account"
- "the settings documents cap their lists and records only through shared/capped.ts, which checks the cap first"

### R2

A change of a project's own list (`setAssignment`) or own account (`setProjectAccount`), applied to any valid document
near or at the cap, gives a document the schema takes: one that would add a project past `MAX_PROJECTS` (or a list past
`MAX_ENTRIES`) leaves the document as it is (the same object) and says why in one sentence (for a project's own list by
a code, `OwnListProblem`, which the Agent Vault tab words by `OWN_LIST_TEXTS` and the Connections sheet by its own
words, A8); otherwise it sets or removes exactly that project's entry.
A change of the default services (`setDefaultServices`) does the same for a list past `MAX_ENTRIES`, and otherwise sets
only the defaults.
Changing or removing a project's entry works at the cap, and frees a place for another project.
Whether a project can be added is checked in one place, `canAddProject`.
Adding a Claude account (`addAccount`) to any valid document near or at the cap gives a document the schema takes: past
`MAX_ACCOUNTS` (20), or with a name not valid or in the list already, it leaves the document as it is and says why in
one sentence; otherwise it adds exactly that account at the end.
Whether an account can be added is checked in one place, `canAddAccount`, which the screen asks too.

**Test:**

- "a change of a project's services keeps the settings valid: past a cap it changes nothing and says why"
- "a change of the default services keeps the settings valid: past the cap it changes nothing and says why"
- "a change of a project's account keeps the settings valid: past the cap it changes nothing and says why"
- "at the cap, a project's own entry can still change or go, and then another project can take its place"
- "adding an account keeps the settings valid: past the cap, or a name in the list or not valid, it changes nothing and
  says why"

That the app shows the sentence as a toast is not tested.

## Settings drafts and saves (`client/draft.ts`, `client/settings-update.ts`)

D1-D3 in `test/draft.test.ts`, over random sequences of edits, section saves, discards, saves made elsewhere and
reopening the page; D4 and D5 in `test/settings-update.test.ts`, over random document states and failures.

### D1

After every step, exactly the fields whose value differs from where they started count as edited, with the values typed;
a save or discard of some fields leaves the other edits as they were; reopening the page brings back the edits over what
is saved now.

**Test:**

- "draft steps keep exactly the unsaved edits"

### D2

A draft without changes is never kept, so the inputs show the saved values.

**Test:**

- "draft steps keep exactly the unsaved edits"

### D3

A save writes only the given fields, trimmed and parsed; every other setting stays as it was.

**Test:**

- "a save writes only the given fields, cleaned up"

### D4

A write of a whole settings document (`updateDocument`, the hook `useSettingsUpdater`, the one way the screens write a
document) never rejects: it answers true exactly when a save took, else false, also for a document not ready or ready
without values (its change is then not called), a change that throws and a save or reload that rejects.
A change that gives back the document it got writes nothing and answers true.
A change that may be refused (`updateChanged`, for a change giving `Changed` values and a problem) writes nothing when
refused and answers null once saved, else one sentence: the refusal's, or the failed write's, never both.
`writeGroups` writes through the updater, so a save that rejects or a change that throws there is said like a write that
fails.
A reset of a whole document (`resetDocument`, the one way the screens reset one, through `resetAndSay`, which says a
failed reset in one toast) never rejects either: it answers true exactly when the reset took, else false, also for a
reset that throws or rejects.
A source check finds every save and reset of a settings document in `client/` however it is reached (`writesIn` in
`test/source-code.ts`) and fails on one outside `updateDocument` and `resetDocument`; its one named exception is no
document's: the Claude screen's own `save`, which it hands to its parts as a prop (`Shared["save"]` in
`client/claude-screen.tsx`).
The device settings' helper (`useDeviceSetting`) writes through `useSettingsUpdater` and needs none.
A write or reset that fails by an error (not by an answer) leaves one line in the app's log with the error's message
only, never a value of the document.
The input stays until the write answered: a screen's write answers whether it took, and every dialog that writes hands
its write to one hook, `useDialogWrite` in `client/dialog-write.ts` (its logic `sendDialogWrite`): one write at a time,
the dialog's buttons and fields (but *Cancel*) disabled while it runs, and only on true and only while the dialog is
still shown it runs the dialog's `then` (such as emptying a field) and closes it unless it stays; a dialog cancelled
meanwhile is never closed later; a write that rejects or throws counts as false (its error logged once), so the dialog
stays and is no longer busy.
The Claude accounts' *Add* form uses the same hook.
A source check, with the type checker, finds a function in `client/*.tsx` that calls a write (by the type of its answer,
`Promise<boolean>` or `Promise<string \| null>`, by the Boxes dialogs' names `apply`, `clear` and `changeGroups`, or the
hook's `send`) and in its own body calls `close()` or a state setter with `""`, however it uses the answer; a callback
chained on a write with `then`, `catch` or `finally` counts as part of that body, and so does `close` handed to one; the
hook's callbacks are functions of their own that write nothing.
Cases it closed: a change handed a document Paseo reports ready without values threw and the write rejected, so the
groups' Move and Edit Groups, the Claude and settings screens, the assignment and defaults pickers (which then stayed
busy) and *Use the Stored Credentials* said nothing.

**Test:**

- "D4: a document Paseo reports ready without values is not written, and the write answers false"
- "D4: a write never rejects and never hands its change a document without values: any state, change, save or reload
  that fails answers false"
- "D4: a reset never rejects: it answers true exactly when the reset took, false when it answers false or rejects"
- "D4: every save or reset of a settings document in client/ goes through updateDocument or resetDocument"
- "D4: the save and reset check finds a save or reset however it is reached"
- "D4: a screen's reset says a failed reset in one sentence and a reset that took in none"
- "D4: a write or reset that fails by an error answers false and leaves one log line with the error's message, never a
  value of the document"
- "D4: a change that leaves the document as it is (the same object) writes nothing and answers true"
- "D4: a change that may be refused writes nothing when refused, and says one sentence: the refusal's, or that the write
  failed"
- "D4: no screen acts on a write's answer itself: no function in client/*.tsx both writes and closes its dialog or
  empties a field"
- "D4: the write and act check finds a function that writes and then closes or empties a field itself: origin/main's
  Add, Done, Move and Clear, the shapes a data-flow check let pass, an act beside the hook, and one chained on a write"
- "D4: a dialog's write closes it or runs its then only once the write answered true; on false the dialog and its field
  stay"
- "D4: a dialog's write refuses a second write while one runs, and once the dialog is gone a late answer does nothing"
- "D4: a dialog's write that rejects or throws counts as false: the dialog and its field stay, busy clears, and nothing
  rejects"
- in `test/boxes.view.test.ts`: "a group change the groups saved by then make pointless says so in one sentence; one the
  shown groups make pointless writes nothing"

### D5

A reset of a whole settings document is offered only while it is invalid (read, but its values do not fit the schema),
never while it loads or after a failed read (`error`, whose values may be fine; Reload is offered then).
One helper decides it, `resetOffered` in `client/settings-update.ts`: it answers an offer (`ResetOffer`, a type only it
builds, its document held under a symbol the module does not export) or null, and `resetDocument` and `resetAndSay` take
only an offer, so a screen resets only the document it was offered.
The type checker refuses a document, a screen's settings state or an object made elsewhere: no offer is made outside
`client/settings-update.ts`.
A screen shows its reset from the offer alone, by data (the settings and Claude screens' *Reset*, the Boxes tab's *Clear
Groups…*, whose notice comes from the offer the view model gets, `GroupsState.clear`, and whose dialog takes the offer
as a prop); the Agent Vault panel's "Invalid settings" label asks `resetOffered` too.
A source check, with the type checker and no branch read, finds in `client/` a non-null assertion (`x!`) on an
expression of type `ResetOffer \| null` (or `\| undefined`), and outside `client/settings-update.ts` a comparison of a
`status` with "invalid" (`===`, `!==`, `==`, `!=` or a `case`).
`resetDocument` checks the status again at the moment it is called: a document not invalid by then is not reset, and the
reset answers false without writing; so does an object cast to an offer.
The limit: `resetOffered` trusts the status of the state it is handed (Paseo's `SettingsState`); a screen that hands it
an object of its own with `status: "invalid"` gets an offer for that object.
So a screen hands it the document's state as read (`useSettings`), never an object it builds; this is read in review,
not checked.

**Test:**

- "D5: a reset of a document that is not invalid when it is called writes nothing and answers false"
- "D5: a reset takes only an offer resetOffered made: a document, a screen's settings state or an object made elsewhere
  is none"
- "D5: a screen shows a reset only from its offer: in client/ no offer taken with ! where there may be none, and no
  status compared with the literal invalid outside client/settings-update.ts"
- "D5: the offer check finds the reviewer's shape, an offer taken with ! where there may be none, and a status compared
  with the literal invalid however written"

Not covered by an automated test: that the settings screen locks its fields while a save runs, and that only
the latest catalog refresh shows its result (`client/settings-screen.tsx`). D1 relies on the lock: steps run
one at a time.

## Host lock and shared reads (`server/host-lock.ts`, `server/shared-read.ts`)

In `test/host-lock.test.ts`.

### H1

An exclusive hold waits for every shared lease, forks included, and shared requests made after it wait for it.

**Test:**

- "host lock: exclusive waits for shared leases and keeps later ones out"

### H2

Exclusive holds run one after another; an aborted wait leaves the queue; a released lease cannot be forked.
So a launch that ran out of time and goes on changes no project state without holding the lock.

**Test:**

- "host lock: exclusive runs one after another; an aborted wait leaves the queue"

### H3

A serial queue runs one item at a time, in order, and goes on after a failure.

**Test:**

- "serial queue: one item at a time, in order, failures do not stop it"

### H4

`latest()` never joins a read that began before it was called; reads never overlap; callers waiting together share the
queued read.

**Test:**

- "shared read: latest() never joins a read that began before it; reads never overlap"

## Log lines (`shared/one-line.ts`, `server/plugin.ts`)

Every line the plugin logs goes through one sink, `logSink` in `server/plugin.ts`. The rule for one line is
`oneLine` in `shared/one-line.ts`, the one place for it. The Switchboard part uses the same rule:
`server/switchboard/texts.ts` re-exports this `oneLine` for the names the part compares and shows and for its log
lines, which then reach the sink like every other (SR7, SM3). Unit and property tests in `test/one-line.test.ts`;
the sink and the source check in `test/plugin.test.ts`.

### LG1

`oneLine` turns each run of control characters, line or paragraph separators and bidi controls into one space and trims
the ends; `logPart` does the same to a value and cuts it to its cap (`LOG_PART_MAX`, 600 UTF-16 units, room for an error
text the plugin keeps from Infisical with its own text before it; never inside a character of two) with a plain `...`
marker.
Neither result holds such a character, and `logPart` never runs past its cap plus the marker.

**Test:**

- "oneLine: line breaks, carriage returns, NUL, line and paragraph separators and bidi controls become one space,
  trimmed"
- "logPart: a value within the cap is kept whole; past it, cut with a plain ... marker"
- "oneLine and logPart: the result never holds a character that breaks a line, and never runs past the cap plus the
  marker"

### LG2

Each line the plugin and its modules log reaches `deps.log` or the console on one line and cut to `LOG_LINE_MAX` (1000)
by `logPart` (LG1): a value with a line break in it (a workspace ID, an agent ID, a name, an error's message) cannot
start a line of its own.
Before the line's cap, only a single value past `LOG_PART_MAX` is cut; the list of services Infisical left out of a
session counts as one line, cut only at the line's cap, after the project it names.

**Test:**

- "LG2: the log sink puts a message handed on whole on one line and cuts it to LOG_LINE_MAX"
- "a workspace ID with a line break in it gives one log line, not two"
- "LG2: the log line names every service Infisical left out of a session"
- "LG2: the line of services Infisical left out names the project when the list runs past the line's cap"
- "LG2: an error text from Infisical is logged as whole as the plugin keeps it"

### LG3

In the daemon's code (`server/`, `shared/`, `index.server.ts`) nothing but the sink reaches the console or the process's
output: not by name, not through `globalThis` or `global`, not by an import of `console` or `process`, not by reading a
member of `process` other than one on the check's list of those that do not write (`process.env`, `process.kill`; so not
`process.stderr`, `process.emitWarning` or `process._rawDebug`), not by a write to file descriptor 1 or 2, a path such
as `/dev/stderr` or `/dev/fd/2` or a stream opened on file descriptor 1 or 2 (`fd: 2`), not by a child, and in
`server/plugin.ts` not by the writer handed in (`deps.log`) other than as the argument of `logSink`.
Children are an allowlist, since Node's defaults (`fork` without `silent`, `execSync` without `stdio`) hand a child the
daemon's error output, and it holds for every file the plugin ships (by the `files` of its package.json, the app's
included): a Node built-in (with or without `node:`, by any import, `require` or `import()`) is imported only if it is
one the plugin uses (`crypto`, `fs`, `fs/promises`, `http`, `net`, `os`, `path`), so not `cluster` or `worker_threads`,
whose workers and threads write to the daemon's output by default, nor `util`, whose `debuglog` writes to its error
output, nor `vm`; a package is imported for more than its types (`import type`, `export type`) only if it is one the
plugin uses (`SHIPPED_PACKAGES` in the check), so Paseo's server SDK only for its types, since its `spawnProcess`,
`execCommand` and `runAcpProvider` start a program with the daemon's output and whole environment; a module is loaded
only by a name written as it is; `child_process` only in `server/child-run.ts`, and there only as a named `spawn`,
called once, directly, with an options object literal of plain named properties (no spread, no computed name, no getter)
whose one `env` is a call of `childEnv` and whose one `stdio` is an array literal of `"ignore"` and `"pipe"` (or a
choice between the two); only the two runners, `server/box-command.ts` and `server/paseo-cli.ts`, use that module, by
named imports only, and call its `runInGroup` directly under its own name, never hand it on (no re-export, other name or
value of it, also not to a module that imports it from a runner); the module hands them a run's result and a cancel,
never the process; so no starter of children is within reach outside `server/child-run.ts`; no code is made from a text
(`eval`, `Function`, `process.getBuiltinModule`).
Outside `server/switchboard/` (which builds its lines in `server/switchboard/texts.ts`), every value a `log` call in
`server/` places in its text goes through `logPart`, the one from `shared/one-line.ts` (no other declaration or import
of that name passes): a template's every value is a `logPart(...)` call, or a choice between two such texts.
A message handed to `log` whole, by its name, is put on one line by the sink.
*Narrowed:* the check reads names and literals, not values or types, and guards against the usual ways to write the
thing by mistake, not against hostile code (CONTRIBUTING.md, "Known classes"), so a way to the output known only at run
time (a name or a file descriptor held in a variable, a starter of children handed in from outside, the writer read from
`deps` under another name) is not found; it reads the arguments of calls of `log` or of a property named `log`
(`this.log`, `this.options.log`), so a log function handed on under another name is not read; a message built elsewhere
and handed on by its name is held only by the sink (LG2), not by `logPart`.

**Test:**

- "source check: in the daemon's code only the log sink reaches the console or process output, and every value in a log
  text outside switchboard goes through logPart" and "source check: the shipped code imports only the allowed built-ins
  and packages, starts a program only by the one spawn in server/child-run.ts, and runs no code made from a text", with
  the checks' own tests "source check of the log lines: it finds each way to the console or process output and a value
  outside logPart"
- "source check of the shipped code: a Node built-in only from the allowlist, child_process only in server/child-run.ts
  as a named spawn"
- "source check of the shipped code: one spawn, in server/child-run.ts, with the env of childEnv and ignore or pipe;
  only the two runners use that module"
- "source check of the shipped code: the two runners call runInGroup directly and hand it to no other module"
- "source check of the shipped code: a package only from the allowlist, any other only for its types, so no starter of
  Paseo's server SDK" and "source check of the shipped code: no dynamic code: eval, Function, process.getBuiltinModule,
  vm, a module loaded by a name made at run time"
- "server/child-run.ts hands out a run's result and a cancel, nothing that starts a process" (`test/child-run.test.ts`)

## Text from outside (`shared/outside-text.ts`)

Text the plugin gets from outside (an agent's answer, a model name or a folder from Paseo, an address from a
settings document) is trimmed and bounded by one module, `shared/outside-text.ts`, at a cost linear in its length.
Where a part reads it is in that part's invariants (SR9, C10, B6); lists from outside are SN7 and SN8, and for the
views of the Connections tab N4, N10 and N11.

### OT1

`trimAscii` takes exactly the ASCII whitespace `\s` takes at both ends, `withoutTrailing` every given character at the
end, and `boundText` cuts text to its bound without half a character; each is linear, under 100 ms on a million
characters.

**Test:**

- "trimAscii takes exactly the ASCII whitespace `\s` takes at both ends, and nothing else"
- "withoutTrailing takes every given character at the end, and only there"
- "boundText keeps text up to its bound as it is, and cuts longer text to its start without half a character" (each
  against the regex it replaces) and "the helpers are linear: up to 1e6 characters of what each takes, between two
  words, under 100 ms each" in `test/outside-text.test.ts`

### OT2

No regex in the shipped code or the scripts has an alternative that ends at `$`, does not start at `^` and has a
quantifier without an upper bound, or a run of `.` directly before a run of whitespace (each with a quantifier without
an upper bound, inside a group too): the two shapes that try every start position or every split of a run of characters.
Nor does one cost more than linear time on a run of a piece it repeats, such as `/ +y/` or `/(\d+)([smhd])/g`: the check
runs each pattern with its flags on texts grown to 20,000 characters within a budget, each a run of one piece (the
sample of an atom with a quantifier without an upper bound, or a character another atom takes that it takes too) after a
sample of the atoms before it, then nothing, a NUL or a line break; slow text of another kind (pieces mixed, other
characters, another prefix or end) it does not find.
A source check reads each regex literal and each pattern given to `RegExp` as a string, template or `String.raw`, as the
compiler parses the code, with a name declared once in the file as such a `const` and each substitution read as its
value, and fails on a `RegExp` built from anything else, a substitution or its flags it cannot read too; what it does
not read is in its comment.

**Test:**

- "no regex in the shipped code or the scripts has either backtracking shape or costs more than linear time on a run of
  a piece it repeats", with its self-tests "the regex check finds each shape, inside a group, a string or a template
  too, and passes the linear ones" and "the cost check finds a regex that costs more than linear time on a run it
  repeats, anchored at $ or not, before or after another atom, and passes the linear ones"
  (`test/regex-source.test.ts`); the Infisical client's cuts, made without a regex, in `test/infisical-client.test.ts`

## Claude accounts (`shared/claude-model.ts`, `server/claude-accounts.ts`)

Property tests in `test/claude.model.test.ts`; the plugin tests in `test/claude.plugin.test.ts` run the real
request against a stand-in gateway (a local HTTP server). See [Claude accounts](claude-accounts.md).

### C1

A check goes only to the gateway address of the settings, follows no redirect and carries a placeholder token; a reading
holds numbers and an error kind, never text of the answer, a request ID or a token, also on disk.

**Test:**

- "C1: a check goes only to the gateway address, as Claude Code asks, with a placeholder token, and keeps no text"
- "C1: no gateway address, no check; a redirect is not followed"
- "C1: a check's answer: numbers from Anthropic's headers, else the error the answer shows"
- "C1: a reading holds no text of the answer, whatever the headers say"

### C2

A move whose agent cannot be opened again or told to go on is still logged, as not continued; the record holds no text
of the agent.
No text of an agent is kept or shown, neither its error text nor a prompt.

**Test:**

- "C2: an agent that cannot be opened again or told to go on is listed as not continued; the record holds no text of it"

### C3

Only names that match `ACCOUNT_NAME` (`shared/claude-settings.ts`) reach the settings, the gateway address and
`CLAUDE_GATEWAY_ACCOUNT`; the open hook sets the project's account over the active one, and nothing for another
provider, a history view or an untrusted workspace.

**Test:**

- "C3: only names of the pattern go into the settings, the address and the variable"
- "C3: the open hook sets the account: the project's own over the active one; nothing for another provider, a history
  view or an untrusted workspace"

### C4

The recommendation, and with it every automatic choice, never picks an account that is flagged, at its limit, failing,
unchecked for 30 minutes or within 7 days of its token's end.

**Test:**

- "C4: the recommendation never picks an account that is flagged, full, failing, unchecked or about to lose its token"
- "C4: a flagged account is never switched to; with no account left, nothing moves and the notice says which is free
  first"

### C5

An agent is moved only with automatic switching on, only off an account at its limit, at most once in 30 minutes, and
never to the account it is on.

**Test:**

- "C5: a switch only with automatic switching on, only off a full account, at most once per cooldown, never to the same
  account"
- "C5: a failed turn at the limit moves the agent, opens it again and tells it to go on; not again within the cooldown"

### C6

Paseo's usage list gets one card per listed account and the agent's own account in its popover, with the two limits,
their pace, *Active* and the token's end, or the error text instead of numbers.

**Test:**

- "C6: Paseo's usage cards: every account, the agent's own in its popover, numbers with pace, Active and the token's
  end"

### C7

An agent that stopped at a limit with every other account full, with switching on, waits, also across a restart, and
goes on (opened again, told to continue) once the account it would get at its next open has room by a check (for its
model, which the wait keeps across a restart, also by a check with that model made in the last half hour that told its
limit, which is made first when there is none), while switching is on: switched off, also while that check runs, it
keeps waiting (`resumeAccount` gives no account then, and C12 stops what was decided before); at most once, and a
failure to open it again is told.
The move its open would make to that account is kept first, with its model, so the open after it gets the account the
log and the notification name.
It leaves the list once it was told to go on, or once its reopening or message failed while the resume's decision still
held (told, as above), and only the wait the resume decided on: a message that fails after a settings change or the
stop's begin made the decision stale (C12) leaves it waiting (a message to the agent has ended the wait already), and a
wait its new turn wrote meanwhile (stopped at a limit again) stays; the turn that message starts is not taken for
someone writing to it, also in the log (as Paseo 0.21.2 runs agent.turn.before for it before `send` answers, premise
`turn-before-send-answers`; a hook that comes only after finds no wait left to end and says nothing).
Writing to it (also while the failed turn is still handled) or archiving it ends the wait, also before the plugin has
read its files after a start (`endWait` waits for that read, which would otherwise put the wait back).

**Test:**

- "C7: an agent left waiting with every account full goes on once an account has room, also after a restart"
- "C7: after a restart, a waiting agent goes on at the first hook of any kind, not only an agent's"
- "C7: a waiting agent someone writes to, or that is archived, is not resumed"
- "C7: an agent archived while another waiting agent is opened again is not told to go on"
- "C7: a message while the check after the failed turn runs keeps the agent from waiting"
- "C7: waiting agents stay put while automatic switching is off, and one that cannot be opened again is reported"
- "C7: an agent waiting at its model's own limit stays waiting after a restart while only the general check finds room,
  and goes on once a round's check with its model does"
- "C7: a waiting agent goes on with an account only once a check with its model finds room there, not by the general
  check alone"
- "C7: automatic switching turned off while a waiting agent's account is checked with its model keeps the agent waiting:
  not opened again, not told to go on"
- "C7: a waiting agent goes on only while automatic switching is on, and with the move its open would make"
  (`test/claude.model.test.ts`)
- "C10: a waiting agent goes on with the account its log names, also when it opens with no model known: its move is kept
  for that open"
- "C7: the turn a resumed agent's message to go on starts is not taken for someone writing to it"
- "C7: the turn a resumed agent's message to go on starts is not taken for someone writing to it, also when
  agent.turn.before comes only after send answered"
- "C7: a wait written while a resumed agent is told to go on (its new turn stopped at the limit again) stays: the resume
  takes off only the wait it saw"
- "C7: a waiting agent whose message to go on fails while nothing its resume was decided on changed leaves the list, and
  a notification says it could not go on"
- "C7: after a restart, an archive or a message that comes while the plugin still reads its files ends the wait the
  files hold"

### C8

A limit ends with the reset that was ahead when the check found it; a check whose limit has ended says nothing until the
account is checked again: 30 seconds after the reset, in the next round, or before an agent opens on it.
A check that failed (no answer, an error other than a refusal) neither ends nor hides a limit found before it, however
many follow: one rule for the general checks and those with an agent's model (`limitChecks` in
`shared/claude-model.ts`), and the checks kept, general or with a model, always hold the newest one that told the limit
(`keepLimitChecks`); the account is still checked just after that limit's reset, with the model for a model's limit.
Only after the limit's end does a failed general check make the account count as failing.
While the limit holds, the newest failed check is still told where a failed check is told, and as long (a check older
than 30 minutes says nothing, with or without the limit): the card says *Problem* with the limit, when it is free again
and the failure, Paseo's usage card the limit, how long it lasts and the failure, and an agent's open warns of it.
For a model, once its limit has ended, the account has no room for that model until a check with it finds some.

**Test:**

- "C8: a limit a general check found holds through any run of failed checks until its end; only after it does the newest
  failed check decide" (generated check sequences)
- "C8: a weekly limit found before a failed general check counts for an agent's model whose own limit ends earlier"
- "C8: a run of failed general checks, longer than the checks kept, leaves the account's limit standing and the check
  just after its reset planned"
- "C8: an account at its limit whose newest check failed: Paseo's usage card and the open warning tell the failure
  beside the limit"
- "C8: an account at its limit whose newest check failed shows the problem, and when it is free again"
  (`test/claude.view.test.ts`)
- "C8: a failed check after a limit is told beside it only while it is recent, as without the limit"
- "C8: an account at its limit whose newest check failed long ago: no warning at an open, as without the limit"
- "C8: an account at its limit whose newest check failed long ago shows the limit alone, as without the limit"
  (`test/claude.view.test.ts`)
- "C8: a refusal ends with the reset that was ahead at the check, not with a later one"
- "C8: a limit that ended since the last check is no longer known: the account counts as unchecked until checked again"
- "C8: a full account is checked again just after its reset, and a waiting agent goes on then"
- "C8: an agent opening after its account's reset, before the next round, gets a fresh check first"
- "C8: a model's limit that ended since its check is no longer known: no room for that model until it is checked with it
  again"
- "C8: a turn that fails at a model's own limit moves the agent to an account whose limit for that model ended since its
  check, once a check with the model finds room"
- "C8: a failed check with a waiting agent's model leaves its model's limit standing: the agent waits, and the account
  is checked with the model just after the reset the refusal named"
- "C8: keeping only the newest checks never changes what they tell, in general and for a model, however many failed
  after a limit" (generated check sequences)
- "C8: a run of failed checks with a waiting agent's model, longer than the checks kept, leaves its model's limit
  standing and the check just after its reset planned"

### C9

No clock time is made on the daemon: notifications and usage cards say how long; clock times are written only in the app
(`client/clock.ts`).

**Test:**

- "C9: no clock time is made on the daemon: server/ and shared/ never format one"
- "C9: no clock time is written on the daemon: usage cards and notifications say how long, the app says when"

### C10

Every unified window of a check's answer is read with whether it refused; a further window that is full without refusing
limits nothing.
An account refused for one model counts as full for that model only; accounts are checked with an agent's model (a
Claude model id from Paseo's view of the agent, its bracket suffix such as `[1m]` dropped at a cost linear in the name
and a name over `MODEL_TEXT_MAX` (128) none, never the general check's own) only for models agents use now (open and
waiting agents', and those of moves that hold, also after a restart); every judgment reads an agent's model from one
place (`modelFor` in `server/claude-accounts.ts`), and a source check keeps any other code from reading `agentModels`;
for a model, an account has room only when the general check finds room and the newest check with that model that told
its limit (numbers or a refusal; a failed check tells nothing) found room, or none did; a limit found with a model holds
until its reset, as a general one does, also while the general check is stale or failed; at both a general limit and the
model's own, the one that ends later counts; a card says that agents with other models still have room only while the
general check finds room; opening, moving and resuming an agent only pick accounts with room for its model, and before
moving an agent after a failed turn the accounts it may move to are checked with its model, as at an open.

**Test:**

- "C10: every unified window of an answer is read, with whether it refused; only windows have numbers"
- "C10: an account full for one model is full for that model only"
- "C10: the model an agent is checked with: its model as Paseo reports it, only a Claude model id"
- "C10: an agent opens on an account with room for its model, though the general check finds room on its own"
- "C10: a turn that fails at a model's own limit moves the agent, though the general check finds room"
- "C10: checks with a model only for models agents use now; the general check stays the small one"
- "C10: the usage card shows further windows, and a model at its own limit"
- "C10: further windows show as meters, and a model at its own limit as a line of its own"
- "C10: a Paseo that cannot say an agent's model still gives the agent its account"
- "C10: a check with an agent's model that failed tells nothing of its limit: a refusal before it still holds for that
  model"
- "C10: for an agent's model, an account has room only when the newest check with that model that answered found room
  (or none did), whatever failed after it" (generated check sequences)
- "C10: one place gives the model an agent is judged for: no code but modelFor in server/claude-accounts.ts reads
  agentModels" (source check)
- "C10: a turn that fails at a model's own limit, the model known only then, has the other accounts checked with it
  before a move"
- "C10: a limit found with an agent's model holds until its reset, also while the general check is stale or failed"
- "C10: an account at both a general limit and its model's own is free for that model at the later of the two"
- "C10: for an agent's model, an account at a general limit and the model's own counts as full until the later one, when
  moving, waiting and ending a move" (generated readings)
- "C10: a model at its own limit says other models have room only while the general check finds room"
- "C10: a model name from Paseo is read at a cost linear in it: up to 1e6 brackets, or one bracket and 1e6 characters,
  under 100 ms"

### C11

A move to another account ends once a check finds room on the account left (for the model of the move, when its own
limit ends last), at the latest at the reset it named (at both a general limit and the model's own, the later one);
every round checks every account, also one at its limit, and with the model of each move that holds, also after a
restart.
A close or an archive of the agent ends its move, also one that comes after a restart before the plugin has read its
files (the move is taken off once that read is over, which would otherwise put it back).

**Test:**

- "C11: a move ends once the account it left has room again by a check, not only at the reset it named"
- "C11: a full account is checked in every round, and a move ends once the account left has room again"
- "C11: after a restart, a move made at a model's own limit ends once a round's check with that model finds room on the
  account left"
- "C11: a move off an account at its 5-hour limit and its model's own holds until the model's reset, not the 5-hour one;
  the agent is not moved again"
- "C11: after a restart, a close that comes while the plugin still reads its files ends the move the files hold"

### C12

A decision about an agent (moving it after a failed turn, leaving it waiting, letting a waiting one go on, the account
and move at its open) is made by `decidedNow` in `server/claude-accounts.ts` after the last await before it (a
`Decided`: a class of that file, not exported, with a private field, so an object literal or a copy spread from an older
decision is a type error, a source check keeps `new Decided` in `decidedNow` and any assertion to `Decided` out, and
`staleBecause` refuses any other copy, by `Object.assign` or `structuredClone`, at run time, as it lacks the field), on
one read of the settings: it records the settings object it read (a change replaces it, never changes it), what happened
to the agent from outside (`AgentChanges`: a message, a close and an archive each count one on; nothing resets or
deletes a count while the plugin runs, so a close or an archive followed by an opening and a new turn still shows, as
Paseo 0.21.2 sends an archive of an open agent as agent.archive.after and then agent.close.after (premise
`archive-then-close`); the agent's own turn that `goOn`'s `Continue.` starts counts nothing, as Paseo 0.21.2 runs
agent.turn.before for the turn `send` starts before `send` answers (premise `turn-before-send-answers`); a close Paseo
sends while `goOn` opens the agent again is held apart until Paseo answers, and counts unless Paseo refused the opening,
as Paseo 0.21.2 sends a close of its own only for an opening that fails, so a close during one that succeeds is
someone's (premise `close-only-on-failed-open`); one that does not answer in time holds nothing back after `goOn` gave
up on it) and the agent's wait, the record itself.
What acts on it (`move` records a move, `wait` a wait, `goOn` opens the agent again and tells it to go on) takes it and
does nothing once the settings changed, someone wrote to the agent, closed or archived it, or its wait is no longer that
record (the log names which); `goOn` checks right before opening the agent again and right before telling it, then also
whether the stop has begun (before the reopening, the stop's refusal of the reload, P1, is the call's error).
The waiting record is written only by compare and set (`ClaudeStore.replaceWaiting`, the store's one writer of it): it
replaces an agent's wait only while the record there is the one expected, and does nothing when another is there.
`wait` and `leave` hand it the wait their decision saw, so a wait written since stays; only a message
(`agent.turn.before`) and an archive (`forget`) end whatever wait there is (`endWait`); a source check holds who writes
and with what.
A move whose reopening such a check stops is recorded as not gone on, and no notification says it goes on; a wait whose
decision no longer holds once it is recorded gets no notification either.
A waiting agent stays on the list unless it was told or its reopening or message failed while the decision held, and the
log says it keeps waiting only while it does (otherwise that it is not told to go on).
Every move, also one a resume makes, is in the switch log.
Taking a move off needs no decision; taking a wait off needs the record it takes off.
The stop's begin does not undo a record already decided (P2).

**Test:**

- "C12: at every await of a decision about an agent, a settings change, a message to it, its archive, its close and a
  turn after it, or the stop's begin keeps what was decided before from moving it, opening it again, telling it to go on
  or leaving it waiting" (every step of the code: `step`, each one changed after in turn, in flows where the agent has
  had a turn)
- "C12: a waiting agent whose message to go on fails after the settings changed stays on the list, and the log says so"
- "C12: a waiting agent written to while it is opened again is not told to go on, and the log says it no longer waits"
- "C12: a waiting agent archived while it is opened again is not told to go on, and the log says it was archived"
- "C12: a waiting agent closed while it is told to go on, whose message then fails, keeps waiting, and the log says it
  was closed"
- "C12: a reopening that fails once Paseo closed the agent is the resume's own failure, not a change: the wait ends and
  the failure is told"
- "C12: a waiting agent closed while it is opened again, which then succeeds, is not told to go on, and the log says it
  was closed"
- "C12: a close after a reopening that never answered is a change: the next decision about the agent notices it"
- "C12: the turn a moved agent's message to go on starts is its own, not someone writing to it: a message that then
  fails is told as failed"
- "C12: the store replaces an agent's wait only while the record there is the one expected, and keeps what it wrote"
- "C12: only decidedNow makes a decision about an agent, only goOn opens it again and tells it to go on, a move or a
  wait is recorded only with a decision that still holds, and every await of a decision goes through step" (source
  check, `test/claude.model.test.ts`), with the check's own test "C12: the decision rule's source check finds a decision
  made elsewhere, a reload or move outside its function and an await not through step", and "C12: a decision about an
  agent made outside decidedNow, by spreading an older one or as an object literal, is no Decided to the typecheck"
  (`test/claude.model.test.ts`)
- "C12: a decision about an agent copied from one decidedNow made, by Object.assign, is refused at run time: the waiting
  agent is not opened again or told to go on" and "C12: a decision about an agent copied from one decidedNow made, by
  structuredClone, is refused at run time: the waiting agent is not opened again or told to go on"
  (`test/claude.plugin.test.ts`)
- "C12: the waiting record is written only by compare and set: the store's one writer replaces a wait only while it is
  the one expected, and the accounts part hands it the wait its decision saw" (source check,
  `test/claude.model.test.ts`), with its own test "C12: the waiting record's source check finds a raw write, a write
  outside its functions, a compare with another record and a wait ended elsewhere"

## Boxes (`shared/boxes.ts`, `shared/box-profiles.ts`, `shared/box-actions.ts`, `server/box-command.ts`, `server/box-source.ts`, `server/box-actions.ts`)

The box overview and the box actions run the program named by `AGENT_VAULT_BOX_COMMAND` in the daemon's
environment, started only in `server/box-command.ts`. Property tests of the box list, the profile list and the
join in `test/boxes.test.ts`; the lists and the `agent-vault.boxes` RPC in `test/box-source.test.ts`, against the
programs in `test/fixtures/box-*.mjs`, one behavior each (`box-profiles.mjs` reads the behavior of its
`profiles --json` from a file); the argv builder, the actions, their jobs and the
`agent-vault.boxes.action` RPC in `test/box-actions.test.ts`, against `test/fixtures/box-act.mjs`, which
behaves by the box name it gets; what the *Boxes* tab shows and may send (`client/boxes-view.ts`) in
`test/boxes.view.test.ts`.

### B1

Reading any output never throws; output that is not JSON or not an array gives no list; of an array, every kept entry
matches the schema (keys beyond it dropped), an entry is kept exactly when it is valid and no other valid entry has its
name, at most the first 1000 are kept, and kept plus skipped is the number of entries.
`profile` and `memory` never make an entry invalid: missing, of the wrong type, not of the profile name pattern
(`^[a-z0-9][a-z0-9-]{0,31}$`) or not one of `4g`, `8g`, `10g` (`6g`, Standard, too), they read as null.

**Test:**

- "B1: parsing never throws, keeps exactly the valid entries and counts the rest as skipped"
- "B1: arbitrary output never throws; a list keeps only boxes and accounts for every entry"
- "B1: at most 1000 boxes are kept, the first ones; the rest count as skipped"
- "B1: a name two entries claim is not guessed at; extra keys are dropped"
- "B1: a missing, bad or unknown profile or memory reads as Standard (null) and never skips the entry"
- "B1: the profile pattern and the memory choices are the documented ones"

### B2

A preview survives only as an `https:` address that URL parsing accepts, without user name or password, at most 2048
characters, written as URL parsing writes it; checking it again keeps it.

**Test:**

- "B2: only https previews without credentials survive"
- "B2: a kept preview is an https address without credentials, and checking it again keeps it"

### B3

Without the variable, with a path that is not absolute, a missing or not executable file, an exit other than 0, a
signal, a timeout, more than 1 MiB of output, output that is not JSON or not an array, the answer is "not available"
with no profiles (`profiles` null), never an error; the log gets one line with the reason (none when the variable is not
set; the profiles run, failing alike, adds none), and neither the log nor the answer holds any of the program's output.

**Test:**

- "B3: without the variable there is no box list, and nothing is run"
- "B3: a box command that fails gives no box list, no error, and a log line without its output"
- "boxes rpc: no box list without the variable; with a box command, its checked list"

### B4

The program gets exactly the arguments `ls --json` for the box list and `profiles --json` for the profile list
(`PROFILES_ARGV`, frozen), no shell (a path with spaces and shell characters runs as it is), the folder `/`, and of the
daemon's variables only `PATH`, `LANG`, `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`, those that are set: also not
one Node adds from the daemon's own environment (`NODE_V8_COVERAGE`, left out by `childEnv` in `server/child-run.ts`).
*Narrowed:* a daemon run under Node's permission model (`--permission`) has Node add its permission flags to the
program's `NODE_OPTIONS`, whatever the plugin hands on, so that a Node program runs under them too
(`NODE_IMPLICIT_ENV`).

**Test:**

- "B4: the box command's environment holds only the allowed variables, and only those set"
- "a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: the box command"
  (`test/child-run.test.ts`)
- "B4: the box command gets exactly ls --json and profiles --json, no shell, the root folder and only the allowed
  variables"
- "B4: a box command's list comes back checked: valid boxes kept, the rest counted"
- "boxes rpc: no box list without the variable; with a box command, its checked list"

### B5

A run answers by its deadline whatever the program does, also when something it started keeps its output open after it
ended; then the program's whole process group is killed.
This holds for both runs of a read, `ls` and `profiles`.

**Test:**

- "B5: a program left holding the output open cannot hold up the answer, and is killed"
- "B5: a program that never ends is killed at the deadline"

### B6

A project gets the box named like the last segment of its folder (trailing slashes do not matter, and are dropped at a
cost linear in the folder, `withoutTrailing`); a segment that is no box name gives `noName`; a name two projects share
gives `ambiguous` for each, never a guess; a valid name without a box gives `none`; every box is shown once, at its one
project or among the unmatched.

**Test:**

- "B6: each project gets its box by folder name; shared names are ambiguous, never guessed"
- "B6: examples of folder names"
- "B6: a folder from Paseo is read at a cost linear in it: up to 1e6 slashes under 100 ms"

### B7

Reads never report a run that began before they were asked for: reads asked during a run share the next one.

**Test:**

- "B7: box reads asked during a run share the next run, never one that began before they asked"

### B8

A stop of the plugin ends a run under way at once by killing its process group (the program and what it started in that
group; what left the group runs on, B23), the profiles run as well as the box list's; after it, no program is started
again, also not for a read queued behind that run, and such reads answer "not available".

**Test:**

- "B8: a stop ends a box command under way at once"
- "B8: a stop of the plugin ends a box command under way"
- "B8: after a stop, a read queued behind the run under way starts no program"
- "B8: a read after a stop starts no program"
- "B8: a stop ends a profiles run under way at once, with what it started"

### B9

The tab offers a preview only as the address `safePreview` gives, also for an answer that bypassed the schema, and opens
one only through `openPreview`, which checks it again right before opening.
No client file renders markup or a web view, or opens a link any other way (`Linking.openURL`, `openExternalUrl` called
directly).

**Test:**

- "B9: a preview shows only as an https address safePreview keeps, also when the answer bypassed the schema"
- "B9: a preview opens only as the https address safePreview gives, checked again right before opening"
- "B9: box fields are shown as plain text only, and links open only through openPreview"

### B10

Without a box overview (`available` false, or the call failed) the tab shows one note and no box data at any project;
with one, each project shows its box or why it has none, and every box no project maps to is listed apart.

**Test:**

- "B10: without a box overview on the host: one calm note, no box data at any project"
- "B10: a project whose folder name is no box name, or is shared by two projects: no button, a plain hint"
- "B10: boxes no project maps to are listed apart, in the list's order, each once; none is the shared box"

### B11

For any input, the argv builder (`boxActionArgv`) refuses or gives exactly `[action, name]` (`action` one of `new`,
`renew`, `stop`, `start`, `rm`), `["rm", name, "--data"]`, `["profile", name, profile]` or `["profile", name, "-"]`, or
`["memory", name, size]` or `["memory", name, "-"]`, frozen, with `name` matching the box name pattern, `profile` the
profile name pattern (so never `-` or an option from the request) and `size` one of `4g`, `6g`, `8g`, `10g`; `-` stands
for null in the request.
Only a plain object's own properties count (an object with another prototype is refused, so an inherited `data` never
adds `--data`, an inherited `profile` or `memory` is never read); an input with any other key, `__proto__` too, is
refused, and so is one that throws when looked at (a revoked proxy, a proxy trap that throws).
`profile` is required with the action `profile` and refused with every other action, `memory` likewise; the two new
actions take no `data`.
`rm none` is always refused, with or without `data`, and so are `profile none` and `memory none`, and `data` (true) with
any action but `rm`; any other well-formed request is accepted.

**Test:**

- "B11: the argv is exactly [action, name], [rm, name, --data], [profile, name, profile or -] or [memory, name, size or
  -], or the request is refused"
- "B11: rm of none is always refused, and data with any action but rm"
- "B11: a profile or memory change needs its one value key, takes no other, and is never for none"
- "B11: examples"

### B12

An action, a profile or memory change too, runs exactly the program the variable names, with exactly the builder's argv,
no shell (a path with spaces and shell characters runs as it is), in `/`, with only the variables of B4.
A request the builder refuses, or a host without the variable or with a path that is not absolute, starts no program and
no job.

**Test:**

- "B12: an action runs the program the variable names with exactly the builder's argv, no shell, in /, with only the
  allowed variables"
- "B12: a request the builder refuses, or a host without the program, starts nothing"

### B13

Only `server/box-command.ts` starts the box command (a program starts only in `server/child-run.ts`, which only it and
the runner of Paseo's CLI, which starts only `paseo` (PC7), use; held by LG3's check of the shipped code, the one home
of that rule) and names the variable; an action's argv is made only by `boxActionArgv` (its type cannot be made
elsewhere without a cast, and there is none) and handed on only by the jobs; the tab (`client/boxes-view.ts`) calls the
builder only to check its requests, and no client file touches an argv; the command runs only with `ls --json` and
`profiles --json` (both made only in `server/box-command.ts` and run only by `server/box-source.ts`) or that argv.
No setting reaches the program or its arguments.

**Test:**

- "B13: one module starts the box command, with the program from the daemon's environment and the builder's argv"

### B14

An action's outcome is a kind, for every action alike: exit 0 `done`; exit 1 with `is in use` on its output or its error
output `inUse`; other exit 1 `refused`; exit 2 `failed` (`bad arguments`); another exit, a signal, a timeout (15 minutes
for `new`, `renew`, `profile` and `memory`, 2 for the others) or a program that cannot start `failed` with that fixed
reason.
Output past 64 KiB is dropped, not a failure.
One log line per finished job; neither it, nor the call's answer, nor the job holds any of the program's output.

**Test:**

- "B14: each outcome gives its kind; neither log nor answer nor job holds the program's output"
- "B14: a profile or memory change is told like the other actions, also when the box is in use"
- "box actions: a profile or memory change may take 15 minutes, like renew"

### B15

The action call answers at once (well before a slow program ends) with `ok` or `unavailable`, `invalid`, `busy`, `full`
(`stopping` comes only from the jobs asked directly, see B16).
A box has at most one job under way and at most 4 run at once: a request for a box with a job under way is `busy`, any
other past the 4 is `full`, and neither starts anything.
The boxes answer lists each job under way and each that ended within 10 minutes, until the next job for its box replaces
it.

**Test:**

- "B15: a second action for a box with a job under way is busy and starts nothing; past four at once, full"
- "B15: a finished job stays visible for a while, or until the next job for its box"
- "B15: the action call answers before a slow program ends; the boxes answer shows the job, then its outcome"
- "B15: without the variable, the action call answers unavailable and runs nothing"

### B16

Once the plugin's stop has begun no action starts a program: the action call is rejected with the error "The plugin
stopped" before its handler runs (`PluginStop.host`), during the stop and after it, so the tab shows its generic refusal
with that error behind *Details*; the jobs asked directly, once the box command has stopped, answer `stopping`.
A job under way is killed with its process group and ends `failed` with `stopped with the plugin`.

**Test:**

- "B16: once the stop has begun no action starts a program; a job under way is killed with its group"
- "B16: while the plugin's stop runs, the action call is rejected before it reaches the jobs, and the tab says it did
  not work"
- "B16: a stop of the plugin kills a job under way, and the action call starts nothing after it"

### B17

Every request the tab can send (a row's main button, the Set Up Again, Delete and change dialogs behind *More*, *New
Box*), for any box list, profile list, jobs, projects and state of the tab, and for any value a select hands over, is
one `boxActionArgv` accepts, frozen, with exactly `action` and `name`, for the delete dialog with its option on also
`data: true`, for a change dialog also `profile` or `memory`; `data` comes from nothing else, and `profile` and `memory`
only from a change dialog.
A profile is null (Standard) or a name the profile list offers; a memory size is null (Standard, also for 6 GB) or `4g`,
`8g` or `10g`; choosing the box's current value, a value the select does not offer, or a disabled select opens no
dialog.
No request removes `none` or changes its profile or memory: the shared box's *More* offers no Delete and no selects, and
those dialogs for it do not exist.
Without a profile list (`profiles` null) no row has the selects.

**Test:**

- "B17: every request the tab can send is one the daemon runs: {action, name}, rm with data only from the delete option,
  a profile or memory only from the offered choices; never rm, profile or memory of none"
- "B17: the shared box's More never offers Delete, but says why"
- plus the examples "Profile and memory: a box's More offers both, the profile first, the memory with the box's value
  and the Standard marked"
- "Profile and memory: not offered without a profile list, for the shared box, or without a box"
- "Profile: a box profile the list does not offer shows as its own choice, so the select never shows a wrong value"
- "Profile and memory: a box with a role shows both disabled with their values and says the admin set them" and "the
  change dialogs: what happens, Change Profile or Change Memory, and the exact request; Standard sends null"

### B18

The screen sends an action only through one function whose parameter is the view model's request type, which only
`client/boxes-view.ts` makes, in one function that checks each request with `boxActionArgv` (no other cast to it
anywhere); the action RPC is used only in `client/boxes-screen.tsx`, once.
The screen hands on only the request a view-model object holds (a main button's, a dialog's, the name check's); the
Profile and Memory selects send nothing themselves and only open the dialog `changeDialog` makes for the value chosen.

**Test:**

- "B18: the screen sends an action only as a request the view model made, through one call"

### B19

A row reads as under way (the job's word, a spinner, no button to press, Set Up Again, Delete, Profile and Memory
disabled, no preview) from the moment its action is sent until a list read that began after the job ended; only then its
outcome shows, as one fixed sentence (a failure's fixed reason only behind *Details*, nothing the program printed), and
a notice closed with ✕ stays closed until the box's next job.
While a job runs, has ended after the list was read, or was just sent, the list is read every 2 seconds, else every
minute.

**Test:**

- "B19: while a job runs its row shows the job's word with a spinner, and nothing else can be started there"
- "B19: a job still reads as under way until a list read that began after it ended; then its outcome shows"
- "B19: the list is read every 2 seconds while a job runs, has ended after the list was read, or was sent; else every
  minute"
- "B19: a finished job's outcome as one sentence under its row; Details only for a failure, with the fixed reason"
- "B19: a profile or memory change ends like Set Up Again: in use says so, a refusal or failure says it couldn't change"

### B20

However many action requests come, with whatever names, the jobs kept are those under way (at most 4) and at most 50
finished ones: a finished job older than 10 minutes, then the oldest finished past 50, is dropped where a job is added
or ends, not only when the list is read; a job dropped for the cap ended before every finished one kept.

**Test:**

- "B20: however many actions come, the finished jobs kept never exceed the cap, and the oldest go first"
- "B20: a flood of actions for new names keeps at most 50 finished jobs"

### B21

Reading the profile list (`parseProfiles`) never throws; output that is not JSON or not an array, or an array of more
than 50 entries, gives no profiles, the last refused before any entry is checked (at about the cost of reading the JSON,
also for 1,000,000 entries); of an array of at most 50, every kept entry has exactly `name` (profile name pattern),
`title` (1 to 40 characters, not blank) and `about` (0 to 200 characters), characters counted as code points
(`characterCount`: an emoji of one code point is one character, not two code units; one made of several counts each),
without control or format characters (`CONTROL`), keys beyond these dropped; an entry is kept exactly when it is valid
and no other valid entry has its name; kept plus skipped is the number of entries.
No reason names any part of the output.

**Test:**

- "B21: reading the profiles never throws, keeps exactly the valid entries of a name given once, and refuses more than
  50 entries as a whole"
- "B21: arbitrary output never throws; a profile list holds only valid profiles, each name once, at most 50"
- "B21: examples: names, titles and texts that could mislead are skipped; extra keys dropped; a name given twice
  skipped"
- "B21: a list of 1,000,000 entries is refused at about the cost of reading its JSON, before any entry is checked"

### B22

Each read runs `ls --json` and `profiles --json` at the same time, through the one `BoxCommand`, with the same limits (5
s, 1 MiB, error output not read, exit 0).
With a box list, a profiles run that fails (an exit other than 0, a signal, a timeout, more than 1 MiB, output that is
not JSON or not an array, more than 50 entries, a program that cannot start) gives `profiles` null, the box list still,
and one log line `box command: profiles: <reason>`, written only when the reason is new: reads that fail the same way
again add none until the reason changes or a read's profiles worked in between; neither the log nor the answer holds any
of its output.

**Test:**

- "B22: each read runs ls --json and profiles --json at the same time; the profiles come back checked"
- "B22: a profiles run that fails gives no profiles, the box list still, and one log line without its output"
- "B22: a profiles run that cannot start gives no profiles and one log line; the box list stays"
- "B22: a profiles run that fails the same way on every read logs once; another reason, or a failure after working
  again, logs again"

### B23

The program runs in a process group of its own.
At its deadline, at the plugin's stop, when the output of a list run (`ls`, `profiles`) passes its limit, and at an
error of the run that Node reports after the start, that group is killed (SIGKILL) and the run's pipes are released,
also when a program that left the group holds them; after a normal end it is not killed, because Podman's containers and
their helpers must keep running.
What left the group is never killed by the plugin.

**Test:**

- "B23: after a normal end the program's process group is not killed; what it started there runs on"; the other half:
  "after a stop or the time limit the run's pipes are released, also when a setsid helper holds them"
  (`test/child-run.test.ts`)
- "B5: a program left holding the output open cannot hold up the answer, and is killed"
- "B5: a program that never ends is killed at the deadline"
- "B8: a stop ends a profiles run under way at once, with what it started"

The tab's screen (`client/boxes-screen.tsx`) has no automated test: that it draws these views, that *Preview*
hands the preview to `openPreview` (the last test of B9) and that it sends only the view model's requests (B18)
are checked only by reading its source. That a dialog's button sends the request of the dialog shown (a change
dialog is kept as the view model made it when the value was chosen), that a select shows the value it is given,
that the screen marks an action as sent until the next read, and that it keeps refusals and closed notices, are
not tested.

## Own groups (`shared/box-groups.ts`, `client/boxes-view.ts`, `client/box-groups-view.ts`, `client/collapsed.ts`)

The owner's groups sort the *Boxes* tab's rows into sections, like folders. They are a host settings document of
their own (`box-groups`); which sections are folded away is kept on the device (`client/collapsed.ts`, in the device settings of `client/nav.tsx`). Property tests
of the document and its changes in `test/box-groups.test.ts`; the sections, the dialogs and what the tab may send
with groups in `test/boxes.view.test.ts`. Group names show as plain text only, as every client file is held to
by the last test of B9.

### G1

Every change (add, rename, several renames at once, delete, move) applied to any document the schema accepts gives one
it accepts, never past 50 groups or 1000 memberships, and either does what it says or leaves the document as it is (the
same object): delete drops exactly its group's memberships, move changes only its key's membership and never fills a
group that is gone, add and rename take the trimmed name, several renames are checked against the names they end with
(two groups can swap names) and are made all or none (none when a group to rename is gone), and a new group never takes
an ID a membership still names.

**Test:**

- "G1: every change on any valid document gives a valid document, and does what it says or nothing"
- plus the examples "refused changes leave the document as it is"
- "renames are made as a whole, checked against the names they end with" and "a new group's ID is not used by a group or
  a membership"; the dialogs check the limits only with the changes' own predicates (`canAddGroup`, `canMoveKey`): "one
  home for the limits: the dialogs ask canAddGroup and canMoveKey, which say what addGroup and moveKey do"

### G2

Changes decided on the document one app shows and applied, one after another with another app's, to the document saved
by then keep it valid; from an empty document no run of changes passes a limit.
A change of several steps (Done with renames and an add; Move into a new group when no group of that name exists
meanwhile, else it is one `moveKey` into that group) is built with `allOrNone` and, applied to any valid document saved
by then (also one at a limit, or without a group it renames), does every step or leaves it as it is (the same object).
A property per such change guards this; a source check finds the usual shapes of one written without `allOrNone`: a
function (outside `shared/box-groups.ts`) that calls more than one change, directly, through a name or through a local
helper.

**Test:**

- "G2: changes decided on the document shown and applied, one after another, to the document saved by then keep it
  valid"
- "G2: from an empty document, a long run of changes never passes a limit"
- "G2: Done of several steps (renames, an add) decided on the groups shown makes every step on the groups saved by then,
  or leaves them the same object"
- "G2: Move into a new group decided on the groups shown makes the group and moves the row on the groups saved by then,
  moves it into a group of that name made meanwhile, or leaves them the same object" (each asserts that it reached every
  way at its seed)
- "a change of several steps is built with allOrNone: outside shared/box-groups.ts, no function in client/ or shared/
  calls more than one change of the groups" (the source check)

### G3

The schema takes only documents within the limits, strictly: group IDs `g` and up to 15 small letters or digits, each
once; names trimmed, 1 to 40 characters (code points, `characterCount` in `shared/boxes.ts`, as for a profile's title),
no control or format characters and no half of a surrogate pair alone (`CONTROL` in `shared/boxes.ts`: Unicode Cc, Cf,
Zl, Zp, Cs; [plain text](reference.md#plain-text)), each once ignoring case; keys only `box:NAME` with a box name or
`project:ID` with a project ID of its pattern; no other key anywhere.
A membership to a group that is gone is valid and ignored.
A document past a limit is refused before any group or membership is read, so its size costs no work per item (as every
list of the settings documents, `shared/capped.ts`).

**Test:**

- "G3: the schema takes only documents within the limits, strictly"
- "group keys: box:NAME for a box name, project:ID for a project ID; nothing else is a key"
- in `test/caps.test.ts`: "a settings document past a cap is refused before any item of it is read", "a huge groups
  document is refused at the cost of listing its keys: 20k groups, 100k memberships, 200k collapsed sections"

### G4

The sections folded away are kept on the device, per host, at most 200: the oldest is dropped where one is added; an
entry that is not valid is dropped alone and the others kept, and a list that is not a list reads as none.
Folding writes through the one helper of the device settings (N12), so it changes only its own value.

**Test:**

- "G4: collapsed sections are kept per host on this device, at most 200, the oldest dropped first"
- in `test/device-settings.test.ts`: "odd documents: a value that does not fit reads as its default but is not written
  back; an odd folded section is dropped alone", "one helper writes the device settings: every tab goes through it, it
  says once when a change cannot be saved and keeps it for the page", "a change made while the device settings load is
  held, then written once on the document as stored; only a document that cannot be read or a failed save is said"

### G5

A row's key is `box:NAME` for a row with a box name (a project whose folder name is a box name no other project has and
the box list does not have twice, also while the box list cannot be read; a box no project uses; a name only a job
knows), else `project:ID`, also for a project whose box is ambiguous; a box whose name the list has twice gets no key,
so no Move.
No two rows share a key.
A row's own key (the screen's key for it) is unique too, also for a box name the list has twice (whose second row gets
`box:NAME/2`, and so on).
With or without groups, every row is shown in exactly one section: its group's when that group exists, else "Other";
without groups the sections are "Projects" and "Other boxes" as before.

**Test:**

- "G5: a row's group key: box:NAME for a row with a box name, project:ID for a project without one"
- "G5: a box name the list has twice: the project is ambiguous and keyed by its ID, the boxes get no key and no Move"
- "G5: no two rows share a group key, for any box list, jobs, projects and groups"
- "no two rows share a row key, also when the box list names a box twice"
- "G5: with or without groups, every row the tab has is shown in exactly one section"
- plus the examples "without groups the tab has its two sections as before, and offers New Group and Move to Group" and
  "with groups: a section per group in the order made, with its count, then Other; an empty group says how to fill it"

### G6

Saved groups that cannot be read show as no groups with one plain notice, with or without a box overview, and then
nothing offers to change them but the notice's one button.
Invalid groups (D5) offer *Clear Groups…*, which asks in one sentence and then resets the document, which reads as no
groups; its notice and dialog come from the offer alone (`GroupsState.clear`), so the dialog is shown only while the
groups are still invalid; the tab drops it once the offer is gone (`dialogShown` in `client/boxes-view.ts`: cleared,
read again, or written by another app), also when it unmounted during its own reset, so it never reopens unasked; and it
closes only once the reset answered true.
Groups whose read failed offer *Reload*, never a clear.

**Test:**

- "G6: saved groups that cannot be read show as no groups with one plain notice; the one way out is to clear them"
- "G6: saved groups whose read failed (not invalid) show as no groups with one notice that offers to read them again,
  never to clear them"
- "G6: the Clear Groups dialog is dropped once its offer is gone (cleared, read again or written by another app), so it
  never reopens unasked; other dialogs stay"
- D5

### G7

Groups are display only: for any box list, profile list, jobs, projects, tab state and groups, the requests the tab can
send (the profile and memory changes too) are exactly those it sends without groups.
The groups' modules make no request; the action path (`shared/box-actions.ts`, `shared/rpc.ts`, `server/box-actions.ts`,
`server/box-command.ts`, `server/box-source.ts`) imports nothing of them; the tab's maker and sender of requests read
nothing of them; on the daemon only `server/plugin.ts` names them, to register their document.

**Test:**

- "G7: groups are display only: every request the tab can send is the same with any groups, or none"
- "G7: nothing on the box action path reads the groups; the daemon only registers their document"

The changes the Move and Edit Groups dialogs write are checked in the view model ("Move to Group: a choice per
group, No group, or a new group by name; the box itself doesn't change", "Edit Groups: names to change, Delete per
group, a field to add one, Done checks every name"); that a change the groups saved by then leave nothing to do
is told in one sentence, and that a move to a new group whose name was made meanwhile goes into that group, in "a
group change the groups saved by then make pointless says so in one sentence; one the shown groups make
pointless writes nothing"; that a change of several steps one of which the groups saved by then refuse leaves them
as they are and says so, in "a group change of several steps is made all or none: a step the groups saved by then
refuse leaves them as they are, and says so". That a dialog keeps its input until its write answered is held by
`useDialogWrite` and D4's source check. That the screen writes the change of the dialog shown, that its effect applies `dialogShown` when the offer comes or
goes, and that a fold is saved on the device, are not tested.

## Connections (`client/connections-model.ts`, `client/connections-list.ts`, `client/connections-map.ts`, `client/connections-layout.ts`, `client/connections-choice.ts`, `client/connections-sheet-view.ts`, `client/connections-sheet.tsx`, `client/connections-sheet-reads.ts`, `client/sb-routes.ts`, `client/sb-route-reads.ts`, `shared/switchboard/settings.ts`, `shared/paseo-values.ts`)

The *Connections* tab shows what each project of the host uses: its box, its Claude account and its Agent Vault
services, and its routes (which projects its agents may message, and which may message it). While the job of messages
is here, a project's sheet *Change…* changes its routes, its messages within it, its rules for schedules set by agents
and, with *Add the Service*, its service list (RW1, RW2, A8; the sheet's view `sheetView` in
`client/connections-sheet-view.ts`, tested in `test/connections.sheet.test.ts`, the writes in
`test/sb-route-writes.test.ts`); everything else it shows is changed in its own tab. Beside that it reads
what the client already has: Paseo's project list, the box list through the Boxes tab's query (`useBoxList` in
`client/box-list.ts`, one key and one pace for both tabs), the three settings documents of this plugin (Agent Vault,
Claude accounts, messages), each as its values, still loading, or not readable, and the two reads of a route's state
with the Messages tab's keys (`usePairNotes`, `useListenerStatus` in `client/sb-route-reads.ts`, their one home), read
as often as the box list. A route's state is worded in one place for both tabs (`routeState`, `ROUTE_TEXTS`,
`ROUTE_WORDS` in `client/sb-routes.ts`); where the job is, and every sentence and pill about it, comes from the one
table (`phaseView` in `client/sb-phase.ts`) alone, given
the takeover's status, which the tab reads with the other tabs' key (`useTakeoverStatus` in
`client/sb-takeover-reads.ts`) and never reads a field of (MT6). The model
(`client/connections-model.ts`) holds the projects sorted by title, the accounts in the settings' order and the
entries in use, with no tiles, search or opened rows of its own, so another view can be made of the same data; its
module also has the one function that indexes projects by account and by service (`projectIndex`), which each view
makes its index with; the list (`client/connections-list.ts`) adds the tiles, the search, the opened rows and the
sections; the map (`client/connections-map.ts`) adds the three columns of nodes, the lines between them, the
selection and the card below, and where each line runs; the widths of the columns and the map's shapes are in
`client/connections-layout.ts`. Whether the tab shows the list or the map is this device's own choice
(`client/connections-choice.ts`, kept in the device settings of `client/nav.tsx`). Property tests of the model in
`test/connections.model.test.ts`, of the list in `test/connections.list.test.ts`, of the map in
`test/connections.map.test.ts`, over generated hosts from `test/connections.fixtures.ts` with an address, a
token-like value or a path in every field of the settings and the box list that is not a name; the widths in
`test/connections.layout.test.ts`; the choice in `test/connections.choice.test.ts`.

### N1

The model has every project of the host once, sorted by title, each with the entries its own list or the defaults give,
each once; its entries are exactly those the projects use, each once (a bundle counts once); its accounts are the listed
ones in the settings' order, each project's account one of them; its counts are the lengths of its lists, the accounts
and services counts unknown (null) while their settings are not ready.
A document still loading reads as loading; an error, values that do not match or no values read as not readable.

**Test:**

- "N1: the model has every project of the host once, sorted by title, and counts what it lists", plus "the model while a
  settings document loads or cannot be read: unknown, never none" and "a settings document as Paseo hands it: loading
  while it loads; an error, values that do not match or no values cannot be read"

### N2

Names only: no string of the model, of the list in any order with every row opened, or of the map with any node
selected, holds an address (Infisical, proxy, gateway, Git, preview, the listener's address and port, the address for
agents), a token-like value, a project folder or a credential file path; of the listener's answer only its state is
used, and a route's note is the fixed text the server sends.

**Test:**

- "N2: names only: no string of the model holds an address, a token-like value or a path of the settings or the box
  list"
- "N2: names only: no string of the list holds an address, a token-like value or a path of the settings or the box list"
- "N2: names only: no string of the map, with any node selected, holds an address, a token-like value or a path of the
  settings or the box list"
- "N2 for routes: no address, port or token of the messages document or the listener reaches the list, in any order with
  every row opened"

### N3

A project's box word and dot are those of its row in the Boxes tab (`boxesView`): the state word with its dot, or the
row's hint without a dot; "Checking…" while the list loads; none without a box overview or when the list could not be
read, which the model tells apart.

**Test:**

- "N3: a project's box word and dot are those of its row in the Boxes tab"
- "the model's box while the list loads, without a box overview, when the call failed, and as the Boxes tab words a job
  or a folder"

### N4

By projects every project is shown once; by Claude accounts in exactly one section (its account's, else *No account*);
by services once per entry, or once under *No services*; a list whose settings are not ready shows no project.
With a search, every list shows exactly the projects the search finds (as [the
reference](reference.md#the-connections-tab) describes it), and an empty list says why, in one sentence or in a notice.
By Claude accounts and by services the projects of each account's and each entry's section are found through one index
(`projectIndex` in `client/connections-model.ts`, N10), made of the projects the search finds, never by a walk over the
projects per account or entry (*No account* and *No services* are one pass over them each), so the list at the schema's
limits (1000 projects with 50 services each, none shared, and 500 routes) stays within a fixed budget in each of its
four orders.

**Test:**

- "N4: every project is shown once by projects, in exactly one section by Claude accounts, and by services once per
  entry or once under No services"
- "N4: with a search, every list shows exactly the projects whose title holds it, ignoring case and spaces around it"
- "N4: by Claude accounts and by services every section holds exactly the projects a walk over the projects finds for
  it, in the list's order, for any host and search"
- "N4: the list of a model at the schema's limits is made in a fixed budget: 100, 300 and 1000 projects with 50 services
  each, none shared, in each of its four orders, with and without a search, and with every row opened"

### N5

The tiles show the model's counts, and they equal what the lists show: the rows by projects, the account sections, the
entry sections; each section's count is the number of its rows.

**Test:**

- "N5: the counts in the tiles are the model's and equal what the lists show"

### N6

An account's mark (its initial on a colour) is picked by its position in the settings, so it is the same in every list,
and its display name is always written beside it, so colour is never the only signal.
In every Paseo theme the letter reads at 4.5:1 or more on its fill and the fill stands out at 3:1 or more.

**Test:**

- "N6: an account's mark is placed by its position in the settings, the same in every list; its name is always written
  beside it"
- in `test/visuals.test.ts`: "an account's mark: in every Paseo theme its letter reads at 4.5:1 or more on its fill, and
  the fill stands out from the page and a card at 3:1 or more", "an account's mark: each of the first six accounts has a
  colour of its own, then the colours repeat"

### N7

The tab reads, and writes only from its sheet, and which view this device shows.
Across the whole local import graph of its screen, however deep: no daemon code; no request but the box list
(`useRpc(boxesRpc)` and its query, only in `client/box-list.ts`; Paseo's `ProjectIcon` loads a project's icon through
Paseo's own cache, which is Paseo's read, not a plugin request), the two reads of a route's state
(`useRpc(pairNotesRpc)`, `useRpc(listenerStatusRpc)` and their queries, only in `client/sb-route-reads.ts`, called by
the screen once each with the box list's pace), the takeover's status (`useRpc(takeoverStatusRpc)` and its query, only
in `client/sb-takeover-reads.ts`, with the other tabs' key, read by the screen and the sheet only through `phaseView`,
MT6) and the sheet's (`listsRpc`, read only while the job is here, and while a sheet is open `agentSchedulesRpc`,
`instructionsRpc`, `catalogRpc` and `deleteAgentScheduleRpc`, with their queries, only in
`client/connections-sheet-reads.ts`, which alone reloads, once and only the agent schedules' key, after a delete, read
from its parsed code, and reads Paseo's lists again when the sheet opens), no other RPC hook, query, mutation, `fetch`,
socket or link; no settings document but this plugin's Agent Vault, Claude account and messages settings and its device
settings; no settings write anywhere in the graph (`useSettingsUpdater`, `updateDocument`, `resetDocument`,
`resetAndSay`, also under another name, and `.save`, `.reset`, `.reload` however they are reached, read by `writesIn` in
`test/source-code.ts`) but inside `useSettingsUpdater` and `useDeviceSetting` in `client/settings-store.ts`,
`updateDocument`, `resetDocument` and `resetAndSay` in `client/settings-update.ts` (the updater's write and the reset,
D4), `useSheetWrites` in `client/connections-sheet.tsx` (the sheet's one writer of the messages document and the Agent
Vault settings), and `useDeviceSetting` only for `connectionsView` (N12); no other connections module reloads or
refetches anything, or sends an action.
What the sheet writes, read from its parsed code: each write's change is `(doc) => f(doc, …)` with `f` one of
`setRoute`, `removeRoute`, `setRouteDetails`, `setSameProject`, `setAgentScheduleRules`, `withoutProject` (from
`shared/switchboard/settings.ts`) or `addSingleService` (from `shared/assignment.ts`), given the sheet's own project
(`id`, bound only from `projectId` and handed to its pieces only as itself) and, for a route, the project the tick or
the route goes to; its writes are never handed on under another name, the reads' delete is used only as its one
writer's, and its two updaters are used only in its one `updateChanged` with the change it was given.
The checks are shown to fail on a screen that adds a request through another module's hook, on a write in a helper of
another module the screen imports, on a writer imported or exported under another name, on a second writing hook in
`client/settings-store.ts`, on a request, a reload (of another key, a second one, or one under another name such as
`resetQueries` or `.refetch`) or a write of the sheet outside its one place, and on each planted write of something else
from the sheet (another function, another project's route or entry, another `id`, the delete beside the writer).

**Test:**

- "N7: the Connections tab reads, and writes only from its sheet: no module it imports, however deep, sends a request
  but the box list's, the routes' and the sheet's, reads another settings document, opens a link, writes elsewhere or is
  daemon code"
- "N7: the read-only check fails on a screen that adds a request through another module's hook"
- "N7: the read-only check fails on a settings write anywhere in the tab's graph, not only in its own modules"
- "N7, N12: the tab's one write is which view it shows, on this device: one hook reads the device settings and changes
  only that value"
- "both tabs read the box list through one hook: one query, one key, one pace, one answer"
- "the screen reads the messages document and a route's two reads with the Messages tab's keys, as often as it reads the
  box list"
- in `test/connections.sheet.test.ts`: "N7: the sheet writes only the project's routes, messages within it, its rules
  for agent schedules and Add the Service, each through its named function, from its one writer", "N7: the check of the
  sheet's writes fails on each planted write of something else, however it is written"

### N8

By projects every row has the same columns: a box, an account and a services part exactly when the list names that
column (each is left out without its data or when its source cannot be read, and kept while loading); More's box is the
row's.
The header line and every row take their widths from one function of the type scale, the tab's measured width and the
columns the list shows (`columns` in `client/connections-layout.ts`, a set for the wide layout, from the scale alone,
and one for the compact layout, worked out once per drawing and handed down with the tab's look; nothing else works out
a compact width), the More / Less slot too.
The routes column (a route count after the slot of the mark of a route needing a look, `ROUTE_MARK`) follows the
services: on the row's one line wide, on a line of its own compact; `wideMin` counts it where the rows show it, and
`mapWidth` a lane for each route the map draws, from the counts alone.
Every width that holds text is a function of the scale and grows with Paseo's Interface size (L10): the columns, the
title's least width, More / Less, the narrowest wide page (`wideMin`), where More's values start (`moreColumns`), its
label column (`moreLabel`) and the map's least width (`mapWidth`, from the counts alone, never names, its columns never
narrower than at scale 1); paddings, gaps and the phone's budget stay.
At scale 1 every width is the one before only on the 360 px phone (the tab not measured, or measured as that phone) with
every column shown; a narrow web tab gives the account all the width the others leave.
The box column fits the longest box word with its dot and the services column the longest services text; a compact row's
second line takes the tab's measured width less the card's padding and edge; before the tab is measured, or with a width
of none, `COMPACT_BUDGET`, a 360 px phone less the page's padding (measured in the app) and the card's padding and edge;
no width is ever below none.
On that line the shown columns stand with their gaps: box and services keep their least widths (fixed words, so the rows
line up), the account gets all the width the others leave in whole pixels (a measured tab is often fractional, and a
rounding in Yoga or the browser could push a fractional line past it), and services, the last column, takes the rest of
the line.
Where that leaves the account less than its least width (`accountLeast`: its mark, its gap and eight characters at the
scale), or the shown columns do not fit, and the services have a box or an account to stand under, the services take a
third line of their own (`servicesBelow`) and the account gets what the box leaves, cut with an ellipsis below its
least.
On a 360 px phone at its own size (base 15) a row with every column keeps two lines, from base 16 on it takes three, and
without a box column two at every size; a narrow web tab of 760 px keeps two lines at every size.
Wide, the values of More's lines start at the row's account column (`moreColumns`: that column, the columns after it,
their gaps and More / Less), so an account's mark and name in More stand under the row's, with or without a box or a
services column; without an account column they take the room of the columns the row leaves out too, starting where the
box column of a row with every column stands (box, account and services, their gaps and More / Less, whether or not box
or services are shown); without any column the label column of `moreLabel` stays.
At every Interface size, in every one of the eight combinations of box, account and services columns, a jump line's
value holds the fixtures' widest service chip and widest fact, and a chip never shrinks, so its words never wrap inside
it.
The label takes the rest, at least `moreLabel`, as the title does in the row.
A value runs to the line's right end; a line that leads to another tab (every line of Connections' More) keeps only its
chevron's column there (`MORE_CHEVRON` at the scale), and is pressed as a whole (L1).
The alignment holds for the screen as written: the wide row's padding is `card.paddingX` and a More line's padding
`MORE_BLEED`, which its margin takes back, and neither is set by a literal.
The compact layout stacks the lines (L5).
Each project is its own card with the radii, paddings and gap of `PROJECT_CARD`; an opened card's edge reads at 4.5:1 or
more on a card in every Paseo theme and clearly stronger than the border.

**Test:**

- "N8: by projects every row has the same columns: a box, an account and a services part exactly when the list names
  that column"
- "the columns' names: each left out without its data (no box overview, no accounts, a document that cannot be read),
  kept while loading"
- "by projects, the header line and every row take their column widths from one function of the type scale, More and
  Less too"
- "N8: on a phone with large text, a row's services take a third line where the layout says so, below its box and
  account"
- in `test/connections.layout.test.ts`, each over every Interface size (base 10 to 21): "N8: at scale 1 every width is
  today's"
- "N8: on a phone, the second line of a row (box, account, services) fits a 360 px phone, and the account gets all the
  width the others leave"
- "N8: compact, the columns follow the type scale, the tab's measured width and the columns shown: the account gets all
  the width the others leave, the services take a third line only where it is too little"
- "N8: wide, a row is one line from wideMin on, at every Interface size: its padding, a title of at least its least
  width, the columns and More"
- "N8: in both layouts the box column fits the longest box word with its dot, and the services column the longest
  services text"
- "each project is its own card shaped like a tall pill: the owner's radii, paddings and height, 8 px apart"
- "N8: in every row, More's values start at the row's account column, without one where a full row's box column stands,
  without any at moreLabel"
- "N8: a More line without an action runs its value to the panel's right edge; a jump line keeps only the chevron's
  column"
- "N8: with and without a box, an account or a services column, at every Interface size and page, More's account mark
  stands at the row's and every jump line's value holds the fixtures' widest chip and widest fact"
- "N8: the map's least width grows with the scale and comes from the counts alone, never from names"
- "N8: the routes column holds its mark's slot and the longest routes text in both layouts, at every Interface size;
  compact it takes a line of its own, which holds it"
- "N8: with the routes column, More's values still start at the row's account column, without one where a full row's box
  column stands"
- in `test/connections.map.test.ts`: "N8: the map's least width comes from the counts alone: the same counts with names
  of 4 and of 60 characters give the same width, at every Interface size"
- in `test/connections.layout.test.ts`: "N8: a service chip never shrinks or wraps inside itself: its view does not
  shrink, and nothing inside it shrinks or sizes it", "N8: the chip check reads a name however it is quoted: a quoted
  flex or width inside the chip, a quoted flexShrink on it", "N8: the alignment above is the screen's own: the wide
  row's padding and a More line's padding are the named constants it reads, never a literal"
- in `test/visuals.test.ts`: "an opened card's edge: the text colour in a light theme, a light grey in a dark one; in
  every Paseo theme clearly stronger than a card's border"
- in `test/connections.list.test.ts`: "by projects each project is its own pill card: the opened one with a stronger
  edge and its details inside, under a line inset by the card's padding"

### N9

An unknown state never reads as none: while the Claude account settings load or cannot be read, nothing says there are
no accounts or that a project has none; while the Agent Vault settings do, nothing says there are no services; no box
overview (no box command, or one that failed: the answer cannot tell them apart) or a box list that could not be read is
said in one sentence (the Boxes tab's), and so is each settings document that cannot be read, with the tab that says
why; its tile then says it cannot be read, where loading shows *…*.

**Test:**

- "N9: an unknown state never reads as none: while a document loads or cannot be read, nothing says there are no
  accounts or no services"
- plus the examples "Claude account settings still loading: Checking in the account column, no number on the tile, never
  no accounts"
- "Claude account settings that cannot be read: one sentence with where to look, the account column left out, never no
  accounts"
- "Agent Vault settings still loading: services say Checking, the tile has no number"
- "Agent Vault settings that cannot be read: one sentence with where to look, the services column left out, never no
  services"
- "the box line while the list loads, without a box overview, and when the call failed"; on the map (the settings'
  sentences stand in their columns, the box list's above the map): "N9 on the map: while a document loads or cannot be
  read, nothing says there are no accounts or no services"
- "Claude account settings still loading or not readable: the column says so, with the list's sentence and jump; never
  no account"
- "Agent Vault settings still loading or not readable: the column says so, with the list's sentence and jump; never no
  services"
- "the box dots: none without a box overview or when the list could not be read, said once above the map; kept free
  while loading"

### N10

The map's lines are exactly the model's relations, each once: a project to its account (in that account's mark slot) and
to each of its entries, always from a node of one column to one of the next.
Without a selection nothing is dimmed and no line is strong.
With one, the nodes not dimmed are exactly those related to it (a project: its account and services; an account: its
projects and their services; a service: its projects and their accounts), the strong lines exactly those between them,
and only the selected node says it is selected; a selection whose item has gone reads as none.
An account's or a service's count is the number of its lines, and its card lists those projects.
The projects of each account and service are found through one index made once per view, for each kind of key in one
pass over the projects and their entries, never by a walk over the projects per node (`projectIndex` in
`client/connections-model.ts`, which the list's sections by account and by service read too, N4), so the view at the
schema's limits (1000 projects with 50 services each, none shared) stays within a fixed budget.
A project's card is the list's More (`moreView`); a column's note on a settings document that cannot be read is the
list's notice of it (`noticesOf`), and an account card's active and unused words the list's (`accountFacts`).

**Test:**

- "N10: every line is a relation of the model and every relation a line, exactly once; strong lines and undimmed nodes
  are exactly the related ones"
- "N10: the counts on the nodes and the cards are the lines they have"
- "N10: the map's projects per node come from one index: the map with it is exactly the map with a walk over the
  projects per node, for any model and selection"
- "N10: the map's view of a model at the schema's limits is made in a fixed budget: 100, 300 and 1000 projects with 50
  services each, none shared, with and without a selection"
- plus the examples "a project selected: its account and services lit, its own lines strong, the rest dimmed, and below
  the list's More of it"
- "an account selected: its projects and their services lit, with their lines; below its name, count, projects and the
  jump"
- "a service selected: its projects and their accounts lit, with their lines; below its name, count, projects and the
  jump"
- "pressing a node selects it, pressing it again clears; pressing another moves the selection"
- "a selection whose item has gone clears: nothing dimmed, nothing strong, no card"

### N11

A line runs only across and down, for any rectangles: from its source's right edge across to its owner's lane, along the
lane, and across into its target's left edge.
It leaves its source on an even row and reaches its target on an odd row nearest the node's middle (rows
`MAP.ports.step` apart, at least a strong line), so a line leaving one node and a line reaching another never share a
row, also where the rows of two columns line up; two lines that share no node never lie on each other (no piece of one
runs along a piece of the other), and lines of one node meet only on its own stub or lane.
Every account owns one lane between the accounts and the projects, every service one between the projects and the
services, near the services; the lanes of a gap are distinct, evenly apart, inside the gap a margin from the nodes, in
the order down the column or the reverse, whichever makes fewer lines cross, and never closer than `MAP.lanes.spacing`
(12 px: a corner and a stroke with room): the gap grows by that for each lane past what its least width holds
(`mapGaps`, `client/connections-layout.ts`).
A map wider than the tab is not drawn (N12).
The work of the lines is about linear in their number: the crossings that choose a gap's order are counted with the
lanes sorted across and found by binary search, exactly as many as counting pair by pair, and the screen works out where
the lines run again only when the lines, the placed nodes or the screen's density changed (it makes the map anew on
every drawing), not on every drawing: the cache compares the whole of that input, every field of every line and node, by
one structural compare of plain data, `sameData` (`shared/same-data.ts`), linear in its size, never by a list of fields;
at the schema's limits (1000 projects with 50 services each, none shared) that stays within a fixed budget.
A line is drawn as bars across and down and a rounded corner where it turns, 1.5 px faint and 2.5 px strong; on any
screen density every bar and corner lies on whole device pixels at one stroke width and joins the next flush.
The strong ones are drawn last; tested in every Paseo theme on the card colour: faint lines at least 1.15:1 and weaker
than a card's line; a service's strong line in the text colour, at least 4.5:1 on the card and against the faint ones;
an account's strong line in its mark's colour (all six), at least 3:1 on the card and 2.5:1 against the faint ones.
Only the nodes of the map now count: a node's place is its column's place plus its place in the column, one not measured
yet or no longer in the map has none, and a line without both its nodes placed is not drawn.
The lines are plain views (no SVG), behind the nodes, never pressed and hidden from screen readers; the nodes are radios
of one radio group (`role` and `aria-checked`, `accessibilityState` on native), each labelled with its kind, its name
and what it relates to ("Claude account Work: 2 projects", "Service github: 5 projects", a project by its title).

**Test:**

- "N11: every line runs only across and down: from its source's right edge, on an even row near its middle, to its
  owner's lane, along it, into its target's left edge on an odd row near its middle, for any rectangles"
- "N11: lines that share no node never lie on each other; lines of one node meet only on its own stub or lane; also
  where rows line up"
- "N11: on any screen density every piece lies on whole device pixels, at one stroke width, and joins the next flush, so
  corners show no step"
- "N11: lanes never come closer than MAP.lanes.spacing, however many accounts and services: the gaps grow with them"
- "the gaps: at least their least width, wider by a lane's spacing for each account or service beyond what fits"
- "lines leave and reach a node on rows at least a strong line apart"
- "the lanes are ordered so that fewer lines cross: here the top account's lane lies left of the other's"
- "a node's place in the map is its column's place plus its place in the column; one not measured yet, or no longer in
  the map, has none"
- "a node gone from the map does not move the lanes: they stay inside the gap of the nodes shown"
- "the lines are plain views, no SVG: bars and rounded corners along lanes, behind the nodes, never pressed and hidden
  from screen readers"
- "every node is a pill that says what it is and what it relates to, and whether it is picked: one choice of the map's,
  a radio in a radio group"
- "the map's shapes: pill nodes like the project cards, lines 1.5 px faint and 2.5 px strong, gaps that fit the lanes,
  dimmed nodes still readable"
- "N11: the crossings counted by sorted lanes are exactly those counted pair by pair, for any lines, rows and lanes,
  ties too"
- "N11: the lines of a map at the schema's limits are worked out in a fixed budget: crossings and routes at 20, 300 and
  1000 projects with 50 services each"
- "N11: a drawing again with the same data does not work the lines out again, though the screen makes the map anew on
  every drawing"
- "N11: the lines are worked out once per change of what they read: MapLines keeps one routesOnce across drawings and
  the screen never calls routes itself"
- "N11: the lines are worked out again exactly when anything they read changed: any field of a line or a node, a node or
  a line added, removed or moved, the density; unchanged, the very lines before"
- in `test/same-data.test.ts`: "sameData: on plain data (arrays without holes, Maps with primitive keys, objects by
  their string keys) it decides as isDeepStrictEqual: arrays by length and order, Maps by size and keys, objects by all
  own keys, primitives by Object.is", "sameData: any other object (a Set, a Date, an instance of a class, one without a
  prototype, a function) is the same only as itself", "sameData: a key set to undefined differs from a missing key",
  "sameData: a Map is compared by its entries, not by itself", "sameData: its work is linear in the size of the data:
  two equal lists and Maps of 100,000 entries each, twice a map's at the schema's limits"
- in `test/visuals.test.ts`: "the map's lines: faint ones faint but there, strong ones in the text colour or an
  account's mark, clearly apart in every Paseo theme"

### N12

List or Map is chosen at the right of the title line on a wide screen only (tabs, `aria-selected` on the web); a narrow
screen (a phone, or a tab narrower than the list's columns, `wideMin` at the Interface size) shows the list without the
switch, and a map wider than the tab (`mapLeast`: `mapWidth` of its accounts, services and drawn routes at the Interface
size) shows as the list, with "Too many to draw here; this is the list." above it (`shownView` in
`client/connections-choice.ts`; wording in [reference](reference.md#the-map)).
The choice is kept in the device settings (scope `device`, never on the host); a document without it, or with a value it
does not know, reads as the list.
Every device setting (the view, the Overview's intro, the Boxes tab's folded sections) is written by one helper
(`useDeviceSetting`, `client/settings-store.ts`, with `withDeviceValue` in `client/nav.tsx`): it sets its own key on the
document as stored at the time of the write and keeps every other value as stored, known or not, odd or not, never
coerced to a default.
A change made while the document loads is held (several as one, each after the one before) and written once it is read,
on the document as stored then, without a word; a change that cannot be saved (the document cannot be read, or the save
fails) holds for the page and is said once in a toast.

**Test:**

- "N12: compact always shows the list, whatever was chosen; wide shows the choice"
- "N12: a map wider than the tab shows the list, and says so in one plain sentence"
- "N12: the choice is kept on this device only, and an older document (no field, a wrong value) reads as the list"
- "the switch: List or Map, wide only, at the right of the title line; a phone shows the list"
- "the web announces what is selected: the List or Map switch sets aria-selected, as native gets accessibilityState"
- in `test/device-settings.test.ts`: "a device setting is written alone, on the document as stored: every other value,
  known or not, odd or not, stays as it was", "odd documents: a value that does not fit reads as its default but is not
  written back; an odd folded section is dropped alone", "one helper writes the device settings: every tab goes through
  it, it says once when a change cannot be saved and keeps it for the page", "a change made while the device settings
  load is held, then written once on the document as stored; only a document that cannot be read or a failed save is
  said"

### N13

Routes: the model has every route of the messages document once (two rules for one pair are one route, which does not
work), each with its state from the one wording shared with the Messages tab (`routeState` of its first rule,
`client/sb-routes.ts`, Not working with the server's note where a message does not reach its receiving project, such as
one whose name Paseo lists for another project too (MT2), which needs the Agent Vault document as each tab read it, so
both check a project's messages service alike: the Messages checklist and tile count a route as working exactly when
Connections shows it Working), a project Paseo no longer lists by its ID, and each in its projects' lists (out, in,
within).
The fourth tile counts them and carries a warning mark when one does not work; each row by projects says how many it has
(with the mark's slot, empty without one); More lists them out, in and within, each with the other project, its pill and
why it does not work; the list by routes shows each once, those that do not work first; while the job is not here
(inactive-safe: with routes or none, messages on or off, the one table's sentence and every route's pill its phase's,
`phaseView`: With Switchboard and Switchboard's sentence only beside Switchboard, Off and This job is off where it was
turned off on a host without it, Checking or Unknown while where the job is is read or can't be read), messages are off
or a read of the Messages tab keeps the routes from being checked (the Agent Vault settings say it by their own notice,
MT2), one sentence says so once above them, the list's and the map's; while the messages document loads or cannot be
read nothing says there is no route.
Where the job is comes from `phaseView` alone: no Connections file (`connections-*`, `sb-routes.ts`,
`sb-route-reads.ts`) reads `activeIn` or the takeover's `switchboardFound`, `imported` or `state`; `jobHere` is not
exported and used only in its home, however it would be used (called, handed on as a callback, kept in a variable,
through the module's namespace, indexed or destructured), and in `client/sb-phase.ts` only `phaseOf`, `jobHere` and
`writableDocument` (the first write's pin, MT6) read `activeIn`; the check fails on each planted violation, an export of
`jobHere` and an allowed read for a Connections file included.
A route's pill stands in a slot as wide as the widest of `ROUTE_WORDS`, the one pill piece of the screen; in More it is
the line's pill (at the left of its own line where the lines stack, L5), in the list by routes at the left of its own
line on a phone.
On the map a route between two projects it shows is a line from the sender's left edge to the receiver's, on its ports'
odd rows (routes out above where the account's line arrives, routes in below it, each project's ordered by the partner's
row, never by trying orders) and a lane of its own left of the projects, the shortest nearest them; a project's node is
as tall as its ports need (`projectNodeHeight`), a route within it a mark on its node, and a project with a route that
does not work the Needs a look mark, said by its label; a route's line is in its state's colour (`routeLineColor`).
A project with 40 routes out is laid out in the budget of one with 4.

**Test:**

- In `test/connections.model.test.ts`: "routes: each route of the messages document once, by its projects' titles, with
  its state; a removed project by its ID, a doubled rule once", "a route's state is the Messages tab's (routeState) for
  its first rule, with the project that lacks the messages service", "routes while the messages document loads or cannot
  be read: unknown, never none", "N1 for routes: every route once, exactly the distinct pairs of projects the rules
  name, each in its projects' lists"
- in `test/connections.list.test.ts`: "routes: a fourth tile counts them and marks that one needs a look; each row says
  how many routes it has", "More shows a project's routes: out and in, each with the other project and its pill, why one
  does not work, and the one within it", "while messages are off or Switchboard still sends them: every route's pill
  says so, and one sentence above says it once, with the jump to the Messages tab", "inactive-safe: while the job is not
  here, one sentence of its phase says so above every list and the map, with routes or none, messages on or off; every
  route's pill is the phase's, With Switchboard only beside Switchboard", "the messages document still loading or not
  readable: its tile, its column and More say so, never that there is no route", "by routes: every route once, those
  that need a look first, each with its two projects, why it does not work or what it allows, and its pill", "N2 for
  routes: no address, port or token of the messages document or the listener reaches the list, in any order with every
  row opened", "each kind of row is drawn by its own line, which takes that kind alone: a project's, a pick's and a
  route's", "a route's pill stands in a slot as wide as the widest of the route words, wherever a route stands: More's
  lines, the list by routes and the sheet's ticks", "the tiles: the fourth counts the routes and marks in the warning
  colour that one needs a look; on a phone two by two"
- in `test/sb-messages-view.test.ts`: "where the job is on the Connections tab: no Connections file reads activeIn or
  the takeover's status, jobHere is not exported and used only in its home, the Connections files go by phaseView, and
  in sb-phase.ts only phaseOf, jobHere and writableDocument read activeIn", "one state per route in both tabs: the
  Messages checklist and tile count a route as working exactly when Connections shows it Working, a project without the
  messages service included", "the check of where the job is on the Connections tab fails on each planted violation,
  however it is written"
- in `test/connections.map.test.ts`: "routes on the map: a line from project to project for each route between two
  projects it shows, with its ports, its lane and its state", "N13: route lines on screen: each leaves its sender's left
  edge and reaches its receiver's, on odd rows a port apart from where the account's line arrives, on a lane of its own
  between the accounts' lanes and the projects, the shortest nearest them", "N13: a project with 40 routes out lays out
  its ports in a fixed small budget, as one with 4 does" (4 and 40 routes, 15 ms each, the view and the lines), "the
  gaps with routes: the projects' gap holds the accounts' lanes and a lane per route, each a spacing apart, with a
  margin between them", "a project's node is as tall as its ports need (projectNodeHeight of the map's ports), the
  others keep their least height; a route within a project shows by its mark in its state's colour", "a project with a
  route that does not work: its map node has the Needs a look mark, and its label says so; none without such a route"
- in `test/look.test.ts`: "L5: on a phone a More line, a tile and the Claude account head put the pill at the left,
  under the text and before the action, never at the right end"

### N14

The sheet offers what Switchboard's project sheet did, from the tab's model and its own reads: the projects a project
may message are every other listed project with a root path, then those it has a route to that have none or that Paseo
no longer lists (only to untick), each ticked while its route is set with the route's pill; no route can be added while
the list of rules is full, or while Paseo's providers are read, cannot be read or offer none, and a route set can always
be unticked; Details holds each route out with its agent and the options Paseo offers (a value it no longer offers kept
as its own option), locked with one sentence while the route has two rules, messages within the project, the limits
(each kept only as a whole number within its range) and approvals for schedules set by agents, the project's agent
schedules (with Delete) and what its agents are told; a project without the messages service gets one sentence above
*Add the Service*, and why it can't be added while Agent Vault's catalog is read or can't be read, or wherever its
write, tried on the document as read with the catalog and its hosts (`addSingleService`, A8), refuses it: the catalog
does not list the service, it shares a host with a service the project uses (named by the services, never the host), the
project's list holds `MAX_ENTRIES` (50) entries, its own or the defaults it follows, or the record of projects with
their own list is full.
The button says it before it is pressed in the words of the write's toast (`addServiceWorded`), and these name no
control the sheet does not have: a way on that needs one names the Agent Vault tab.
Where something is added, the control says why before it is pressed when the write would refuse it: the list of rules,
the approvals' cap (`MAX_APPROVED`) and the record of projects (`canAddProject`) for messages within the project and for
rules for schedules set by agents.
A project that neither the tab's project list nor Paseo's lists (`listsRpc`) hold (never while that list is not read,
and a list read before kept while it is read again; the empty ID a document may hold too, named in words) stands in a
card *Removed projects* below the list by projects and below the map, and its sheet shows only what is left of it, in
Switchboard's summary (the projects it may message and receives from, its switch within it, its schedules set by agents
with how many Paseo lists of its cap), with *Remove Its Settings*, which waits while Paseo's lists, read again when the
sheet opens (never an answer from before shown while they are read again, or kept after a read that failed), list the
project again, list its agent schedules or can't be read.
What agents are told is shown with every address in fixed words (`withoutAddresses`); where they are told nothing, the
sentence names the server's reason (C-3).
Names and fixed words only (N2).

**Test:**

- "the projects a project may message: every other project with a root path, ticked while the route is set with its
  pill, and those it has a route to that Paseo no longer lists, only to untick"
- "no route can be added while the list of rules is full, Paseo's providers are read or can't be, or none is offered;
  one set can still be unticked"
- "a project without the messages service: one sentence above Add the Service, and why it can't be added while the
  catalog is read, can't be read or does not list it; none with it, through a bundle, without a service chosen or while
  the Agent Vault settings are not known"
- "N14: Add the Service says why before it is pressed wherever its write would refuse: a list of 50 entries, the
  project's own or the defaults it follows, and a clash with a service it uses, named without its host"
- "N14: Add the Service before it is pressed says what its write does on the document as read: why it can't wherever the
  write refuses, in the words of its toast and never with a host, and where it says nothing the write adds the service"
- "N14: Add the Service's refusals name no control the sheet does not have: a way on that needs another control names
  the Agent Vault tab"
- "caps where something is added: the control says why before it is pressed, as the write would refuse it"
- "Details: each route out with its agent and the options Paseo offers (a value it no longer offers kept), locked while
  doubled; within the project; the rules for agent schedules"
- "its agent schedules with Delete, what keeps them from showing, and what its agents are told"
- "what agents are told shows no address: the address for agents, or the listen address and port, in fixed words"
- "removed projects (Switchboard's projects test): an ID with settings left that Paseo's project list, read, does not
  hold; none while that list is not read; Remove waits while the project has agent schedules or they are not read"
- "what is left of a removed project, as Switchboard's summary said it (its projects test)"
- "a limit typed into its field is kept only as a whole number within its range"
- "N2 for the sheet: no address, port, token or folder path of any document or read reaches what the sheet shows, for
  any project of any host"

### N15

Inactive-safe: while the job is not here (`phaseView`'s `settingsWritable`, N13), the tab offers no *Change…* and the
sheet offers no change, saying so in the phase's one sentence above locked controls (`lockedText`: Switchboard's only
beside Switchboard) with a jump to the Messages tab; every write refuses then too (RW1), and the refusal is said in the
same words (`phaseWorded`).
While messages are off, the sheet says that and changes stay possible.
While a write of the sheet runs, every control of the sheet that writes is locked (`useDialogWrite`, D4); a refused or
failed write is said in one toast and changes nothing.

**Test:**

- "inactive-safe: while the job is not here, the sheet says so in its phase's one sentence and offers no change; while
  messages are off it says that, and changes stay possible"
- "D4: while a write of the sheet runs, and while Switchboard does the job, every control of the sheet that writes is
  locked" (`test/connections.sheet.test.ts`)

### N16

Paseo's value forms are read and written in one module, `shared/paseo-values.ts`: a model reference is split at its
first slash, the provider before it and the whole rest as the model ID (which may hold slashes itself, as OpenCode, Pi,
OMP and OpenRouter give them), and joined as `provider/model`; no other file of the app, the shared code or the
Switchboard part splits, searches or cuts a text at a slash or joins two values with one, but the listed slashes that
are no model reference (a root path, a cron step, two React keys).
So two approvals for schedules set by agents, and the agent within the project, show their own model: by its label where
Paseo's lists hold it, else by its full ID.
A point in time Paseo gives (a schedule's `nextRunAt` and last run, an agent's creation and archive, the last run a
silent answer keeps) is read as an instant, with `Z` or with an offset, by `paseoTime` only: no other file of the app,
the shared code or the Switchboard part reads one with `Date.parse` or `new Date`.
It is shown only through the client's clock in the reader's zone (`dayClock`, `client/clock.ts`) or as a span ("3 h
ago"); one that cannot be read shows no time (the sheet) or "not known" (Scheduled runs, the next and the last run),
never its text or a number made of it.

**Test:**

- "approvals and the agent within the project whose model ID holds one or two slashes keep the whole ID: each shows its
  own model, by Paseo's label where it lists one"
- "an agent schedule's next run is read as an instant: written with Z or with an offset, the same instant shows the same
  time; one that cannot be read shows none" (`test/connections.sheet.test.ts`)
- "a model reference is split at its first slash: the provider, then the whole rest as the model ID, with one or two
  slashes in it"
- "a point in time Paseo gives is read as an instant, with Z or with an offset; one that cannot be read is null, never
  text"
- "a date and clock time in the reader's zone: the same instant with Z or with an offset reads the same, at the local
  hour and day"
- "N16: no file but shared/paseo-values.ts splits or joins a model reference: no split, search or cut at a slash and no
  `${a}/${b}` in the app, the shared code and the Switchboard part, but the listed slashes that are no model reference"
  (source check, `test/paseo-values.test.ts`), with its own test "N16: the model reference check finds a split, a search
  and a cut at a slash and a join, in every form, and none in the module"
- "a row's last run at a time Paseo gives with an offset reads as the same instant; one that cannot be read is not
  known, never a number" (`test/sb-runs-view.test.ts`), and the source check "N16: no file but shared/paseo-values.ts
  reads a point in time Paseo gives: no Date.parse or new Date of a schedule's or an agent's time in the app, the shared
  code and the Switchboard part" with its own test "N16: the time check finds a Paseo time read by Date.parse or new
  Date, directly or through a function's parameter, and leaves the plugin's own times and the module"
  (`test/paseo-values.test.ts`)

The screen (`client/connections-screen.tsx`) has no automated test beyond source checks: N7, N8, N13 (the route reads
and their pace, one line per kind of row, the route pill's slot and its place on a phone, the tiles two by two on a
phone, the project nodes' height), and that tile labels are never cut, the search spans the width on a phone, a title takes up to two lines there, every jump, under More and
in a notice, sits at the right end of its line, the tab leaves room below its last card and the search shows focus on
its round edge, that each project is its own card with More inside it, and that the list's More and the map's card of
a project are one component. That it draws these views, that the columns line up on screen, that the map's lines meet
their nodes once laid out, that a jump opens the right tab and that it redraws at a new Interface size are checked
only by reading its source and in the app.

## Theme colours (`client/colors.ts`)

Paseo hands a plugin its theme as CSS colour strings, whose form changes between versions (0.21 derives the
built-in themes' `border` as an `rgba()` colour; a theme another plugin contributes may give any colour alpha).
`client/colors.ts` mixes the plugin's own colours from them. The
contrast tests in `test/visuals.test.ts` run against every built-in theme of Paseo 0.20.3 and of
0.21.2, with their real borders.

### T1

One reader of theme colours (`solid`): it reads `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`; a colour
with alpha is painted over the surface it sits on (`surface0` unless the caller names another), and each result is
six-digit hex.
A base surface with alpha counts by its own colour, alpha dropped, since what lies under the page is unknown.
A colour it cannot read (also a value that is not a string), or one with alpha over a surface it cannot read, is
returned as it is (luminance: NaN; dark theme: no), never an error.
No other file of the app parses, builds or compares a colour: no hex digits read or written, no alpha byte put after a
colour, no colour or CSS colour function written in a string, no theme colour compared, tested with a pattern or taken
apart as text.
The source check reads code as text and knows a theme colour by its name in `colors` (`colors.border`, `colors?.border`,
`colors["border"]`); one first put into a name of its own (`const { border } = theme.colors`) is beyond it and left to
review.

**Test:**

- "T1: the colour parser reads #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(), and paints a colour with alpha over
  the surface below"
- "T1: a colour the parser cannot read stays as it is, and nothing throws"
- "T1: random colours with alpha over random surfaces: painted channel by channel, the same in every form, and measured
  and mixed as painted"
- "T1: any text given as a colour comes back unchanged or as a six-digit hex colour, never an error"
- "T1: a theme value that is not a string (a host breaking its type) counts as a colour that cannot be read, and nothing
  throws"
- "T1: a contributed theme whose base surface has alpha counts by the surface's own colour, since what lies under the
  page is unknown"
- "T1: one reader of theme colours: no file of the app but client/colors.ts parses or builds a colour by hand", with its
  patterns checked by "T1: the source check knows every way a colour is read or built by hand, and leaves colours handed
  on as they are"

### T2

In every built-in theme the card lines and a button's outline are mixed from the border as it shows and read on a card
at 1.4:1 and 2:1 or more, above the border and the line; the map's faint lines at 1.15:1 or more, below a line.
Where a fixed share falls short (in themes whose border is faint, as some of 0.21.2's derived ones), the colour steps
further toward the text colour until it reaches its floor; in the themes of 0.20.3 the shares alone reach it.

**Test:**

- "T2: in each of Paseo 0.21.2's themes the card lines, a button's outline and the map's faint lines are mixed from the
  real border and reach their targets"
- "T2: in Paseo 0.20.3's themes the fixed shares alone reach the floors, so the card lines and outlines look as before"
- "in every Paseo theme dividers and card edges stand out more than the border, and a button's outline more still"
- "the map's lines: faint ones faint but there, strong ones in the text colour or an account's mark, clearly apart in
  every Paseo theme"

### T3

A filled button's label (primary, danger) reads at 4.5:1 or more on its fill in every built-in theme.
The label is the theme's; where it does not read on the theme's fill (white on the orange accent of Paseo's Claude
theme, 3.12:1), the fill moves toward black or white, whichever the label stands out from more, only as far as it takes
(`filled` in `client/colors.ts`); a fill on which the label already reads stays the theme's colour as it is.
An opaque label always gets to 4.5:1 this way; a label with alpha (a contributed theme's) that reads below it even on
black and white keeps the theme's fill, so a danger button stays red.

**Test:**

- "T3: in every Paseo theme every button's label is readable on what is behind it (4.5:1 or more)"
- "T3: a button's fill keeps the theme's colour where its label already reads, and is moved away from the label only
  where it does not"
- "T3: a primary button's label reads at 4.5:1 or more on its fill for any accent and any opaque label, the fill kept
  where the label already reads, else moved toward black under a light label and toward white under a dark one"
- "T3: a label with alpha that cannot read at 4.5:1 on any fill keeps the theme's fill, so a danger button stays red"
- "T3: for any label with alpha, the fill is moved only when that makes the label read at 4.5:1, else it stays the
  theme's"

## Look (`client/visuals.tsx`, `client/ui-texts.ts`, `client/shapes.ts`, `client/colors.ts`, `client/tab-projects.ts`, `client/type-scale.ts`)

One thing looks one way in every tab: the shared pieces of `client/visuals.tsx` draw it, the numbers they share live
in `client/shapes.ts`, the label casing in `client/ui-texts.ts`, the lines in `client/colors.ts` and the text sizes in
`client/type-scale.ts`. Most of these checks read the screens' code (`test/look.test.ts`); the radius, the map node's
name, the labels, the card lines, the project mark and the text sizes read it parsed. A size below is the one at
Paseo's default Interface size on the web (scale 1); what holds text is drawn at the Interface size (L10).

### L1

Every More is one panel (`Facts`): inside the card, under a hairline in the tab's card line, inset by the card's
padding, on the card's own fill (no fill of its own).
Each fact is a line at least `MORE_LINE` (44 px) high, with a hairline in the theme's border between lines: the label in
quiet text in a column of `moreLabel` (`MORE_LABEL`, 150 px at scale 1), or, where the card's row has columns, the width
the values leave (N8); then the value, its pill and its action at the line's right end.
Learn More's row (`LearnMore`) is at least as high, as in the sheet.
A line that leads to another tab is one button (`FactLine`): read as its label, its value and the tab it opens (*Claude
account: Studio, the active account.
Open in Claude Accounts*), the raised surface while pressed (every text on it at 4.5:1 or more), and only a chevron at
its right end (`JumpChevron`), no jump words; a button that does something else keeps its words.
What such a line reads is worked out once per line by `spokenLine` (`client/ui-texts.ts`), the same wide and stacked,
the tab named by `openIn`.
A value drawn as a piece carries its words (`spoken`), which the type `Fact` needs wherever such a value has a jump, so
no line is read as the tab alone; Connections' view model gives them: an account's name, then how it is used (its first
letter in lower case), or without an account how it gets none; the services' chips, or what it says without them.
Boxes' More, Connections' More, Scheduled runs' More (a run's, and a Needs a look row's) and Messages' More (the
takeover's) draw it; no tab draws a More line of its own: no client file but `client/visuals.tsx` sizes a view by
`MORE_LINE`, `MORE_LABEL` or `moreLabel` (under any import name), and in the Boxes, Connections, Scheduled runs,
Messages and threads screens a More's lines, found by type, go only to `Facts`, `ProjectFacts` or `MoreDetails`, each of
which draws one `Facts`.

**Test:**

- "L1: every More is the one panel: inset by the card's padding, on the card's fill, the label in a MORE_LABEL column,
  lines MORE_LINE high with a hairline between"
- "L1: the More check finds a hand-drawn More line: a view sized as one, a More's lines drawn by hand or handed
  elsewhere"
- "L1: no hand-drawn More line: no client file but visuals.tsx sizes a view as a More line, and every More panel in
  Boxes, Connections, Scheduled runs, Messages and the threads screen is a Facts"
- "L1: Learn More's row is at least as high as a More line (MORE_LINE, 44 px), as in the sheet, in every tab that has
  one"
- in `test/connections.list.test.ts`: "L1: a More line that leads to another tab is pressed as a whole, read with its
  label, its value and the tab it opens, and shows only a chevron at its right end", "L1: a More line that leads to
  another tab says its label, its value and the tab it opens, wide and stacked alike", "L1: a More line whose value is a
  piece cannot lead to another tab without its spoken value: the type needs it"
- in `test/visuals.test.ts`: "L1: a pressed More line: in every Paseo theme each text on it reads at 4.5:1 or more on
  the raised surface it takes"

### L2

A tab's summary line is one piece (`SummaryLine`, `client/visuals.tsx`), drawn once by each tab that has one (Boxes,
Scheduled runs, the threads screen), which says *Refresh* nowhere else: the counts, *Updated …*, then *Refresh* right
after it as the quiet plain button (14 px, 32 px high at scale 1, no underline), never a text link; the tab's own
buttons at the line's end (Boxes' groups button and *New Box…*).
Its words live in `SUMMARY_TEXTS` (`client/ui-texts.ts`).

**Test:**

- "L2's check reads code, not text: a rule kept only in a comment and replaced fails it, and so does a summary line
  drawn by hand"
- "L2: the summary line of Boxes, Scheduled runs and the threads screen: the counts, Updated, then Refresh as the quiet
  plain button, never a text link; the tab's own buttons at the end"

### L3

Every rectangular card, tile, notice and the map card has the radius `CARD_RADIUS` (8 px); a project's own card keeps
`PROJECT_CARD`'s radii, a pill is fully round (9999), a map node keeps `MAP.node.radius`.
No radius in `client/` is written by hand: a small shape (a dot, a mark, a radio, a meter's track, a chip, a text field)
takes its radius by name from `SMALL_RADIUS`, a map line its own; a shape that grows with the text (an account's mark, a
radio's ring, a map node) takes the type scale's `px` of its named radius.
The check follows a radius by the declaration it stands for, with the type checker (`CARD_RADIUS`, `PROJECT_CARD`'s
radii, `MAP.node.radius`, `SMALL_RADIUS.*`, a map line's `MAP.line.strong` and corner `Piece.size`, 9999, and
`TypeScale.px` of one of them), through import names, consts, shorthands and props, never by its text.

**Test:**

- "L3: the radius check finds a hand-written radius on a card, a tile or a notice, however it is written"
- "L3: every card, tile, notice and the map card has the one radius of 8; a project card, a pill and a map node keep
  their own, small shapes are named"

### L4

Wherever an account's name stands it is the account piece (`AccountPiece`): its mark, its name, then how it is used in
quiet text: the Claude accounts card head, the Boxes fact *Claude account*, the Connections rows, More and map.
Its mark is the one the Connections tab draws; no piece in `client/` is drawn with `mark` left out, null or undefined (a
piece without an account gets a null mark only from its data, as *No account*).
Limit: the Claude accounts tab's project picker is Paseo's `SettingsSelect`, which takes plain strings, so it shows the
account's name without its mark.

**Test:**

- "L4: an account's name stands as the account piece, with its mark: the Claude accounts card head, the Boxes fact
  Claude account and Connections' More"
- in `test/claude.view.test.ts`: "L4: each account's mark is the one the Connections tab draws: its title's initial, on
  the colour of its place in the list"
- in `test/boxes.view.test.ts`: "a project's Claude account: its own or the active one, with the latest 5-hour and
  weekly share as on the accounts tab"

### L5

On a page narrower than `PHONE_MAX` (600 px) a More line of the plugin's panel, a tile and the Claude account card's
head put the text across the width, then the pill at the left and the action at the right (a jump line's chevron stays
at the line's right end); no pill stands at a line's right end.
Connections hands a route's pill to its More line as the line's pill (never in its value), aligned to the left where the
lines stack, and its list by routes puts the pill at the left of its own line on a phone.
Pills inside Paseo's own settings rows (`SettingsRow`) are left to Paseo, which lays them out.

**Test:**

- "L5: on a phone a More line, a tile and the Claude account head put the pill at the left, under the text and before
  the action, never at the right end"

### L6

Every button, toggle and jump label is in Title Case, as Apple writes it, and the check follows each to its text, also
through a shorthand property and into a More line's jump (`FactJump.label`); a literal given to `titleCase` or
`asWritten` is checked as written; a label it cannot follow (a template placeholder that is no text, a spread, a `let`,
an object without a type) fails.
Every disclosure toggle says *Less* while open and *More*, or what it opens (*Learn More*, *Advanced*, *Choose*,
*Details*), while closed, in each screen: a `Button` with `expanded` (also on a negated state), any choice between two
disclosure words without it, `LearnMore`, `RowNotice` (`labels.hide`); a choice on another state than the toggle's fails
as one the check cannot follow.
State words stay in sentence case ("UI texts" in [CONTRIBUTING.md](../CONTRIBUTING.md)).

**Test:**

- In `test/ui-texts.test.ts`: "L6: Title Case as Apple writes it: every word capitalised but a, an, the, and, or, of,
  in, on, to, for inside", "L6: the label check follows a label to its text through a view model's interface and a texts
  module, and finds sentence case", "L6: the label check cannot be passed by a placeholder, a spread, a reassigned let
  or an untyped object: each is a label it cannot follow", "L6: the label check reads a literal given to titleCase or
  asWritten as written, follows a shorthand, and follows a More line's jump", "L6: every button, toggle and jump label
  in client/ is in Title Case, and each can be followed to its text", "L6: the toggle check finds each toggle's open
  word: on its state, from LearnMore, and in a Paseo settings row", "L6: the toggle check finds a toggle without
  expanded, an inverted one, one on another state, and RowNotice's open word", "L6: every disclosure toggle says Less
  while open, checked in each screen: Boxes' More and Advanced, Scheduled runs' More, Messages' More and Advanced, the
  Connections sheet's Details and its text too"
- in `test/boxes.view.test.ts`: "B19: while a job runs its row shows the job's word with a spinner, and nothing else can
  be started there"

### L7

The strong card line (`cardLineColor(colors, "strong")`) only in the tabs made of plugin cards alone (Boxes,
Connections, Scheduled runs, Messages) and the threads screen; every plugin card elsewhere takes Paseo's border.
A tab is its screen's import graph: a client file only the strong tabs' screens reach, however deep, is theirs (a new
file `boxes-screen.tsx` imports counts as Boxes), one only the other screens reach takes Paseo's border, and one both
reach is shared and takes the tab's line as its `lines` prop.
A card piece and `cardLineColor` count under any import name, a namespace import or a const that stands for them.
The stronger colours' line, also through a name that holds them, and an opened card's edge are read only in a strong
tab; elsewhere the stronger colours handed on (an argument, a return, a property) are refused as untraceable.
No client file of the Boxes, Connections, Scheduled runs, Messages and threads screens' import graph draws a card edge
in the theme's border by hand, found with the type checker through any name that holds the theme's colours (a prop
`colors`, a parameter `theme.colors` is passed to, a copy, a const, a shorthand).

**Test:**

- In `test/visuals.test.ts`: "L7: the card line check finds a card in Boxes or Connections without the strong line, and
  a card elsewhere with it", "L7: the strong tabs are the import graphs of the Boxes, Connections, Scheduled runs,
  Messages and threads screens: a file only they import is theirs, one both kinds import is shared", "L7: the strong
  card line only in Boxes, Connections, Scheduled runs, Messages and the threads screen, Paseo's border on the plugin's
  cards in every other tab", "the card line check finds the theme's border however it is written, and only the theme's",
  "the strong tabs draw no card edge in the theme's border by hand, in any client file they import: it is left to
  controls and to rows inside Paseo's own cards"

### L8

A group's count is the count pill after its title (`CountPill`): a folding section's, a section's of the Connections
list (what follows the count after the pill, never joined into one line) and the map card's; its quiet text reads at
4.5:1 or more on the pill in every Paseo theme.
A project's name on a map node is exactly the base size (14 px at scale 1) at weight 600, with nothing after it to
change the size.

**Test:**

- "L8: the map card's count and a list section's count are the count pill, and a project's name on a map node is exactly
  the base size (14 at Paseo's default)/600"
- in `test/connections.list.test.ts`: "a count and what follows it: the count pill, then what follows as its own quiet
  text, for a section of the list and a card of the map alike; never joined into one line"
- in `test/visuals.test.ts`: "in every Paseo theme a count pill's quiet text is readable on the pill's raised surface
  (4.5:1 or more)"

### L9

A project's mark stands before its name in every list of the Boxes, Connections and Scheduled runs tabs and the threads
screen that names a project: Connections' rows by projects, its pick lines (by account and by service), the two projects
of a route in its list by routes (`RouteEnd`), the map's project nodes (after the box dot's slot), Boxes' rows, and
Scheduled runs' rows and More, the threads screen's routes and Connections' route lines in More (`ProjectName`,
`client/visuals.tsx`).
One component draws it (`ProjectMark`, `client/visuals.tsx`), the only place Paseo's `ProjectIcon` is used: at
`PROJECT_MARK.size` (`client/shapes.ts`) at the type scale, found by the project's ID among the references
`useTabProjects` keeps beside the plain projects (`client/tab-projects.ts`), hidden from screen readers
(`accessibilityElementsHidden`, `importantForAccessibility="no-hide-descendants"`, `aria-hidden`), since the name stands
beside it and the icon's fallback initial would be read.
Without a reference its slot stays empty at the same size, so the names line up and a row never shifts.
It cuts no column: at every Interface size the list's title column holds it, its gap and the longest More label, and at
the map's least width a project node and Boxes' title hold it and a name of ten characters.
The icon check reads code parsed, finds `ProjectIcon` under another import name, re-exported, through a namespace
import, a run-time `import()` or `require()` or an `export *` of Paseo's UI module, and outside `ProjectMark`.

**Test:**

- In `test/project-mark.test.ts`: "L9: Paseo's ProjectIcon is drawn only inside ProjectMark", "L9: the icon check finds
  ProjectIcon however it is reached: another file, a renamed import, the UI module as a namespace, at run time or
  re-exported, a use outside ProjectMark", "L9: ProjectMark is the project icon at its size, hidden from screen readers,
  in a slot of the same size with or without a reference", "L9: ProjectMark stands before a project's name in every
  list: Connections' rows, its pick lines, the map's project nodes, its routes' projects, Boxes' rows and ProjectName",
  "L9: Scheduled runs' rows and More and the threads screen's routes name each project through ProjectName, so with its
  mark", "L9: useTabProjects keeps each project's reference by its ID, outside the plain projects the view models read",
  "L9: the mark fits without cutting a column: the list's title holds it and every More label, the map's project node
  and Boxes' title it and a name"

### L10

The plugin's text follows Paseo's Interface size (Settings > Appearance), as Paseo's own does: one type scale
(`typeScale` in `client/type-scale.ts`) reads Paseo's base text size from the theme (`theme.fontSize.base`, which Paseo
before 0.21 does not give), keeps it within Paseo's range (10 to 21) and scales by it over 14: small 12/18, a row's
quiet text 13, base 14/20, a tab's title 24/30, a tile's number 28/32, and `px` of any other size, each rounded as Paseo
rounds its own (`Math.round(X * base / 14)`), so small and base are exactly Paseo's own `sm` and `base`.
Without sizes, or with a base that is no positive number, every size is the one at 14.
Every `fontSize` and `lineHeight` in `client/` comes from the scale, never a number or one of the old fixed sizes
(`SMALL`, `BASE`, `TITLE`, `NUMBER` and their line heights, gone from `client/visuals.tsx`); a number stands only as the
one argument of the scale's `px`.
The pieces and screens read the scale from the theme they are given, so they redraw at a new size.
What holds text grows with it: a button's height, an account's and a project's mark, a radio's ring, a tile's and a
dialog's icon, the height of every text field and of the view that holds it (the search field, the Boxes dialogs'
fields), the search field's width, the width from which a notice's jump wraps under its sentence, Boxes' title and a
dialog field's least width, the chevron's column and the Connections tab's columns (N8); paddings, gaps, lanes,
hairlines and card radii stay.

**Test:**

- In `test/type-scale.test.ts`: "L10: without Paseo's sizes, or with sizes it cannot read, every size is today's", "L10:
  at Paseo's default Interface size on the web (base 14) every size is today's", "L10: for every Interface size Paseo
  offers (base 10 to 21), every size is Paseo's own rounding of today's", "L10: an Interface size outside Paseo's range
  clamps to its end"
- in `test/look.test.ts`: "L10: the type size check finds a text size or line height written by hand, however it is
  written", "L10: every text size and line height in client/ comes from the type scale of Paseo's Interface size, and
  the old fixed sizes are gone", "L10: the field height check finds a text field whose height does not grow with its
  text, however its style is written", "L10: every text field in client/ grows with its text: its height and its
  holder's come from the type scale"
- in `test/connections.choice.test.ts`: "N12: a map wider than the tab shows the list, and says so in one plain
  sentence" (the notice's column)

## Messages settings document (`shared/switchboard/settings.ts`, `server/switchboard/texts.ts`)

The settings document `messages` is Switchboard's settings document, moved into this plugin with its values,
defaults and helpers unchanged, plus `activeIn` (which plugin does the job; not set by default, MT6) and
`messagesService`. The Switchboard part registers it (`createSwitchboard`, see "Switchboard part" below). In
`test/sb-settings.test.ts`, `test/sb-texts.test.ts` and `test/sb-words.test.ts`; the property tests run with their own
seed (see below).

### SB1

An empty document parses to Switchboard's defaults with `activeIn: null` (where the job is not set, MT6) and no messages
service, and a document Switchboard saved parses unchanged, but for an approval it holds twice (the third exception
below).
Single values stay lenient as in Switchboard (a value that does not parse counts as off or nothing; in
`silentConfirmed`, any value or key that does not parse, or a value that is not a record, also an array of any length,
makes it empty), and every document Switchboard's schema takes is read the same way, with three exceptions: the caps of
SB2; project keys, which are 1 to 128 characters (`projectRecord`, as Paseo's project IDs; Switchboard took 0 to 200),
so another key refuses the document; and a project's approvals for schedules set by agents, each read once where it is
first given (a later copy, also one that differs only by whitespace, is left out; the cap counts them as written), so no
document holds one twice.
Two entries are one approval exactly when the schema reads them the same (`approvalKey`).
`activeIn` and `messagesService` are strict, so a bad value refuses the document; `activeIn` is `agent-vault` (the job
is here), `not-here` (it is not: Switchboard's where it is on the host, else nobody's) or not set, and the value earlier
builds wrote for a job not here is refused.
The document holds no token, secret, hash or badge.

**Test:**

- "an empty document gives Switchboard's defaults, where the job is not set (the part decides it by the host, MT6) and
  no messages service"
- "a document Switchboard saved parses unchanged, with where the job is not set (the copy sets it, MT6)"
- "single values stay lenient as in Switchboard: a value that does not parse counts as off or nothing"
- "silentConfirmed is empty by default; a value that does not parse counts as nothing confirmed and keeps the document
  valid"
- "a silentConfirmed that is an array is read as empty, as Switchboard reads it, whatever its length and without reading
  an item"
- "records by project take Paseo project IDs of 1 to 128 characters; another key refuses the document"
- "a document Switchboard takes is read here the same way, unless it is past a cap or has a project key Paseo never
  makes, with each approval once" (against Switchboard's schema, copied in `test/switchboard/original-settings.ts`)
- "a project's approvals are read trimmed and once each: [A,A,B,B], and entries that differ only by whitespace, give one
  approval each, first given first"
- "approvalKey reads an approval as the schema does: two entries are one approval exactly when the schema reads them the
  same"
- "activeIn takes only not-here, agent-vault or null (not set), not the old switchboard; messagesService a service name
  or null"
- "the messages document holds no secret: no token, no hash, no badge"

### SB2

Past a cap the whole document is refused before any item is read: 500 schedules, pairs and schedules confirmed silent,
50 approved providers of a project, 1000 projects (`projectRecord`) in each record by project.
A cap is never inside a `.catch` (a list inside a lenient entry is capped with `cappedListIn`): Switchboard counted a
project's rules with too many approved entries, and too many schedules confirmed silent, as off; here they refuse the
document.

**Test:**

- "a messages document past a cap is refused as a whole before any item of it is read"
- "a huge messages document is refused at the cost of listing its keys: 200k pairs, 200k projects, 200k confirmed", and
  in `test/caps.test.ts` "the settings documents cap their lists and records only through shared/capped.ts, which checks
  the cap first" with "the caps source check sees a list, record or cap written by hand in any of the usual forms"

### SB3

`pairRule` fails closed: an empty project, two rules for one pair, a rule with an empty provider, model or mode or a
provider with `/`, and a pair within one project whose switch is not exactly `true` allow nothing; otherwise the one
rule of the pair allows it.

**Test:**

- "pairRule fails closed: two rules for one pair, an empty field, a provider with / or one's own project without its
  switch allow nothing"
- "pairRule: the one complete rule of a pair allows it; within one project only with the project's switch on"

### SB4

`agentOrigin` takes only a plain `http` or `https` origin as written (a host and a port at most, in ASCII letters,
digits and `.-_~:[]`, and one `/` at most; no user, password, path, query or fragment, not even an empty `?` or `#`, and
nothing the URL parser would drop, map or decode: a tab, line break or control character, an invisible or non-ASCII
letter, a percent escape, a dot segment, a backslash) and gives its origin in the parser's normal form (lower case, a
default port dropped, an IPv4 address dotted); anything else is null.
Switchboard took what the URL parser read as a plain origin.

**Test:**

- "agentOrigin takes only a plain http or https origin as written: no user, path, query or fragment"
- "agentOrigin refuses what is not an address"

### SB5

A log line that describes an error carries its code, or else its class name, when that is a plain word, and nothing of
its message.
Building it never throws, also when reading the code or the name throws.

**Test:**

- "no log line carries anything of an error's message, whatever it throws"
- "a log line is built even for an error whose code or name cannot be read, and carries nothing of what reading it
  threw"

### SB6

The part's shipped code (`server/switchboard/`, `shared/switchboard/`, `client/sb-*`) and its pages (docs/messages.md,
docs/switchboard-move.md) keep Switchboard's words where they still hold: no project key, workspace for a project,
effect or gate for a write, badge secret or installation ID for the secret, marker (but in the framing sentence agents
already receive), reply framing, approved pair, deleted or recorded schedule, or tag for a mark.
Each rule also finds its own example and leaves a fitting phrase alone.
The texts of the part that live in the Connections tab's files (`client/connections-texts.ts`) are outside this check.

**Test:**

- "the Switchboard part says "project", not "project key""
- "the Switchboard part says "project", not "workspace (for a project)""
- "the Switchboard part says "write", not "effect""
- "the Switchboard part says "write", not "gate""
- "the Switchboard part says "secret", not "badge secret""
- "the Switchboard part says "secret", not "installation ID""
- "the Switchboard part says "mark, framing, run record", not "marker""
- "the Switchboard part says "framing", not "reply framing""
- "the Switchboard part says "approved provider and mode", not "approved pair, pair (for provider and mode)""
- "the Switchboard part says "agent schedule", not "deleted schedule""
- "the Switchboard part says "agent schedule", not "recorded schedule""
- "the Switchboard part says "mark", not "tag"", and "the part's files and pages are there to be read"
  (`test/sb-words.test.ts`)

### RW1

The writes of the Connections tab (`setRoute`, `removeRoute`, `setRouteDetails`, `setSameProject`,
`setAgentScheduleRules`, `withoutProject` in `shared/switchboard/settings.ts`) are safe on any document: refused (while
the job is not this plugin's, with the code `NOT_HERE`, which the app words by its phase, MT1; past a cap, with an
incomplete agent, a limit out of range, an approval the change adds a second time as the schema reads it (`approvalKey`)
or a project ID the document cannot keep), each gives the same document back with one sentence, or `NOT_HERE`; else a
document that reads back as written (it parses to itself) and is within every cap, changed only in what belongs to its
route or project, never with a second rule for a pair, and the same document again for a change already made.
No state the schema takes is one the writes cannot leave: `setAgentScheduleRules` checks only what the change adds for
copies (before against after, never the whole list), so from every document the schema takes, approvals given twice or
with whitespace around them too (SB1), the sheet's *Remove* of each approval (`unapproving`) and its switch off are
taken.
In `test/sb-route-writes.test.ts`, over generated documents.

**Test:**

- "RW1: every write of the Connections tab is safe on any document: refused, it gives the same document back with one
  sentence; else one that reads back as written, within every cap, changed only in what belongs to its route or project"
- "RW1: from every document the schema takes, approvals given twice or with whitespace around them too, the sheet's
  Remove of each approval and its switch off are taken"
- "RW1: the write refuses only an approval the change adds twice: one written with whitespace around it is the same, and
  rules holding one twice can still be changed and are saved with it once"

### RW2

Each write does what it says: a route set has one rule starting the agent given, archive when done off; a route removed
has no rule left, a doubled one neither; a route's details change its one rule; messages within a project on set its
switch and its rule within, off clear both; a project's rules for schedules set by agents are changed as saved, no entry
written for the defaults; a removed project's settings (its routes from and to it, its switch within it, its rules) go
in one save, and nothing else does.

**Test:**

- "RW2: each write does what it says on a document it can change"
- "setRoute adds one rule starting the agent given, keeps a route already set as it is, and refuses past the cap, an
  incomplete agent or an ID it can't keep"
- "removeRoute removes every rule of the route, a doubled one too; setRouteDetails changes the one rule of a route and
  refuses a doubled or gone one"
- "setSameProject: on sets the switch and, without one, the rule within the project; off clears both, so no route within
  it is left that can't work"
- "setAgentScheduleRules changes the project's rules as saved, writes no entry for the defaults, and refuses a limit out
  of range, an approval twice or past the cap"
- "withoutProject removes the project's routes from and to it, its switch within it and its rules for agent schedules,
  in one save, and nothing else"

## Paseo CLI (`server/paseo-cli.ts`)

Paseo's CLI, through which the plugin reaches Paseo's schedules (the Switchboard part lists, creates and deletes
them), starts only in `server/paseo-cli.ts`. Tests in `test/sb-paseo-cli.test.ts`, against
`test/fixtures/paseo-cli.mjs`, put on the PATH as `paseo`, which behaves as a file in its `PASEO_HOME` says, and
against an exec put in place of the real one.

### PC1

For any input, the builders refuse or give exactly `["schedule", "ls", "--json"]` (`scheduleListArgv`, always the same
frozen array), `["schedule", "delete", id, "--json"]` with `id` matching `SCHEDULE_ID`, or Switchboard's create
`["schedule", "create", "--cwd", cwd, "--cron", cron, ("--timezone", zone,) "--provider", provider, "--mode", mode,
"--expires-in", "<n>s", "--no-archive-on-finish", "--name", name, "--json", "--", prompt]`, frozen, every text as
`asArgument` gives it.
No option value is empty, starts with `-` or holds a NUL byte; `cwd` is absolute; `n` is the expiry in whole seconds, at
least 1; the first `--` is the one before the prompt, which may start with anything and holds no NUL byte.
A create is refused exactly when one of these does not hold.

**Test:**

- "PC1: the argv builders give only the list, create and delete shapes, with no option value but the prompt starting
  with -"
- "PC1: examples: Switchboard's create, with and without a time zone; a prompt that looks like options stays the last
  argument"

### PC2

A run starts `paseo` as the PATH it hands on finds it, with exactly the builder's argv, no shell (a prompt with shell
syntax runs nothing), in `/`, with of the daemon's variables only `PATH`, `HOME` and `PASEO_HOME`, those that are set:
also not one Node adds from the daemon's own environment (`NODE_V8_COVERAGE`, left out by `childEnv` in
`server/child-run.ts`); *narrowed* under Node's permission model as B4 is.
An exec put in its place gets the same, and its answers are read as Node's `execFile` gives them.
A program that cannot start fails with its error code.

**Test:**

- "PC2: the CLI's environment holds only the allowed variables, and only those set"
- "PC2: a run starts paseo from the PATH with exactly the builder's argv, no shell, in /, with only the allowed
  variables"
- "PC2: an exec put in its place gets the program paseo, the argv and the options; its answers are read as execFile's"
- "PC2: a program that cannot start fails with its error code only"
- "a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Paseo's CLI"
  (`test/child-run.test.ts`)

### PC3

A run answers by its time limit whatever the program does, also when something it started keeps its output open after it
ended.
However a run ends (an answer, an exit, output that is not JSON, the time limit, too much output, the stop), the
program's whole process group is killed then, so nothing in that group outlives the run, and the run's pipes are
released.
*Narrowed:* a program `paseo` starts in a session of its own (as `setsid` does) leaves the group, and the kill does not
reach it; the pipes it holds are released all the same, so its output reaches nothing.

**Test:**

- "PC3: a program left holding the output open cannot hold up the answer: at the time limit its whole group is killed"
- "PC3: a program that never ends is killed at the time limit"
- "PC3: what the program started is killed with its group also when the program ends first: with an answer, an exit,
  output that is not JSON"
- "after a stop or the time limit the run's pipes are released, also when a setsid helper holds them"
  (`test/child-run.test.ts`)

### PC4

More output than the cap (`cliMaxBufferBytes`, 1 MiB) on either stream fails the run at once and kills its process
group; output up to the cap is read whole.

**Test:**

- "PC4: more output than the cap on either stream fails the run at once and kills its group"
- "PC4: output up to the cap is read whole"

### PC5

Once the plugin's stop has begun, the runs under way end `stopped` at once and their process groups are killed, and no
run starts, also not on a runner made after the stop began.

**Test:**

- "PC5: a stop that begins kills the runs under way at once, with what they started"
- "PC5: once the stop has begun no run starts, also with a runner made after it"

### PC6

Neither output reaches a failure: it holds fixed words, an exit code, a signal name and at most Paseo's error code from
`{"error":{"code":…}}` in the shape `^[A-Z][A-Z0-9_]{0,63}$`.
The runner logs nothing; only a run that succeeds hands its parsed JSON to the caller.

**Test:**

- "PC6: neither output reaches a failure: an exit, a signal, output that is not JSON, too much output, the time limit"

### PC7

Only `server/paseo-cli.ts` (besides the box command's runner) uses `server/child-run.ts`, where every program starts
(held by LG3's check of the shipped code), names the program (`PASEO_PROGRAM`) and makes the argv type, with one cast;
no setting reaches the program or its arguments.
Cases it closed: the two runners' allowlist filters, output caps and group kills had drifted apart.

**Test:**

- "PC7: one module starts paseo, names the program and makes its argv"

## Switchboard keys (`server/switchboard/keys.ts`)

The secret and the token hash of the Switchboard part, and every signature made with the secret, in one module.
In `test/sb-keys.test.ts`; the vectors there were computed once with Switchboard's own code and are the
compatibility contract, never changed to match the code.

### SK1

Badges, thread MACs, mark signatures and token hashes are byte-identical to Switchboard's: the same HMAC inputs
(`["badge", id]`, the thread fields with the holder and `true` once done, `["schedule-mark", project, random, expiry]`),
the same keys in the same order in a sealed record, the same mark form.

**Test:**

- "sha256 gives Switchboard's digests"
- "a badge is the HMAC-SHA256 of the badge tag and the agent ID, as Switchboard made it, under SWITCHBOARD_BADGE"
- "a thread record is sealed as Switchboard sealed it: same keys in the same order, same MAC, done appended"
- "a record Switchboard sealed verifies; edited, copied to another agent or signed with another secret it does not"
- "a mark's signature is Switchboard's: HMAC-SHA256 over the mark tag, project, random value and expiry, 16 hex digits"
- "a schedule whose name ends in a mark Switchboard made is an agent schedule of the project it names"
- "a new mark has Switchboard's form and verifies for its project and expiry"

### SK2

A presented badge or token of any length is compared in constant time through `timingSafeEqual` over equal-length
digests and never throws; no stored hash, or one that is not 32 bytes, matches nothing.

**Test:**

- "a token matches only the stored SHA-256 of itself; no stored hash or one of the wrong length matches nothing"
- "badges and tokens of any length compare in constant time, without an exception"

### SK3

Every change writes the fingerprint of the secret and the token hash (or `none`) first, in one `writeTogether`, and an
open refuses a secret whose fingerprint is missing or does not match: a set whose change was cut off between its files
is never used, at this start or any later one, until the keys are stored again (by taking Switchboard's keys over again,
TK3; or by deleting the `switchboard/` folder, which makes a new secret, so badges and the marks of schedules set by
agents made with the old one no longer verify).
A missing secret starts afresh (32 new random bytes, a leftover token hash removed first), so no token set for another
secret counts.

**Test:**

- "a missing or mismatching fingerprint next to a secret is refused, the error holding neither value"
- "a setTokenHash cut off between its files leaves a set the next open refuses"
- "a missing secret starts afresh: a leftover token hash is dropped, not taken for the new secret"
- "a first start cut off after the fingerprint landed starts afresh on the next open"

### SK4

An open refuses, and creates nothing: a symlinked data folder, folder or file; a folder or file of another user than the
uid given (default the process's); a `switchboard` folder or file other users can open; anything but a plain file (a
FIFO without waiting on it); content that is not 64 lower-case hex digits.

**Test:**

- "symlinks are refused: the folder, the data folder, and each of the three files"
- "folders of another user are refused (checked against the uid given), and nothing is created in them"
- "a key file of another user is refused, also in folders of the right user"
- "malformed files are refused: wrong length, upper case, a line break, a folder instead of a file, a file others can
  read"
- "a secret file that is a FIFO is refused without hanging"

### SK5

Changes (`setTokenHash`, `importFrom`) run one after another, and the values held change only once their files landed:
after any changes at once, the files and the values held agree.
A refused change (a malformed value) leaves both as they were; a failed one leaves the values held as they were, and
files it left half changed are refused at the next open (SK3).
Once the stop is over, nothing is created or changed (P3).

**Test:**

- "changes run one after another: after several at once the files and the values held agree"
- "a change that fails leaves the values held as they were, and the next change runs"
- "a token hash that is not 32 bytes is refused and nothing changes"
- "importFrom refuses malformed values and changes nothing"
- "importFrom writes both values with their fingerprint; the next open returns them"
- "P3: once the stop is over, the keys create or change no file, and the values they hold stay"

### SK6

Neither value shows when the keys are logged, inspected or turned into JSON, nor in a refusal's message; what the keys
hand out is a copy.

**Test:**

- "the keys show neither the secret nor the token hash when logged, inspected or turned into JSON"
- "the values held cannot be changed through what the keys hand out"

### SK7

A change of the keys that rests on a decision (`setTokenHash` for `token.set`; `importFrom`, and `replace` for keys this
start refused, for the takeover's import) carries it (`KeyCheck`) and runs it when its turn in the keys' queue comes,
once the changes queued before it landed, right before its files; nothing else is awaited between the check's end and
the write, and a check that refuses leaves the files and the values held as they were.
A wait in the queue is a wait like any other: a switch saved while a change waits there is seen (TK6, SL5).
Only a first start's secret (`open`, SC2) is written without one.
What the type holds: `keys.ts` imports no `DataFolder` and gets only a `KeyFolder`
(`server/switchboard/key-folder.ts`), which writes the keys only for a first start's secret (`open`) or in `write`,
which awaits the `KeyCheck` it is handed right before the files; in `keys.ts` a write of the keys past `write` is a type
error. A `KeyCheck` is a plain function, so the type does not hold that the check handed to `write` is the change's own
and asked at its turn rather than when the change is queued; the tests below hold that: the two SK7 tests in
`test/sb-keys.test.ts` the order of the check, and the two interleave tests that a switch saved while the change waits
refuses it.
The gap left: a module that holds the plugin's `DataFolder` (`index.ts`, `takeover.ts`) could write into
`switchboard/` by path or build its own `KeyFolder` (`KeyFolder.in`) and write with any check, and no check sees it.

**Test:**

- "SK7: a change asks its check when its turn comes, once the changes before it landed, right before its files; a
  refused check writes nothing"
- "SK7: replacing refused keys asks its check right before its files; a refused check writes nothing"
  (`test/sb-keys.test.ts`)
- "the import: the job moves to Agent Vault after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window"
- "token.set: the job is back with Switchboard after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window" and "the check: an answer or write
  after a call outside the rest window, or after a read that sees the change, acts on the old state" in
  `test/sb-wait-interleave.test.ts` (the write of the change ahead is a call of the flow, so a check asked when the
  change is queued, not at its turn, fails both)

## Switchboard part (`server/switchboard/index.ts`, `server/switchboard/reads.ts`)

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

## Taking over from Switchboard (`server/switchboard/takeover.ts`, `server/switchboard/stage2.ts`, `shared/switchboard/settings.ts`)

How a host running Switchboard moves to the part and back (task 10): the import reads Switchboard's settings file
and keys, the client writes the values, and the switch is a client write of `activeIn`, with the listen port as the
lock between the two plugins. Tests in `test/sb-takeover.test.ts`, on the Switchboard folders in
`test/fixtures/switchboard/` copied into the fake host's Paseo home.

### TK1

`takeover.import` reads `plugin-settings/switchboard/switchboard.json` (Paseo's `{"version":1,"values":{…}}`) with the
moved schema and `plugin-data/switchboard/{secret,token-sha256}` under Paseo's home, read only; it stores Switchboard's
secret and token hash as the part's keys (`importFrom`), writes `switchboard/takeover.json` (when, SHA-256 fingerprints
of the three files, a hash and count of the schedules, the pairs and the project rules; neither key) and answers the
values without `activeIn` and `messagesService`, with the counts of schedules, pairs, projects with agent schedules on
and whether a listen address is set.
Repeatable; no file of Switchboard's is written, renamed, deleted or changed in mode or time.

**Test:**

- "TK1: a valid import answers Switchboard's values and counts, takes its keys over, records when, and changes nothing
  of Switchboard's"

### TK2

The import refuses with one sentence for the screen, and writes nothing (the part's data folder and Switchboard's files
stay as they were): a folder or file missing (either folder, the settings file, the secret), a symlinked folder or file,
a file of another user or one others can open, a settings file larger than `MAX_SETTINGS_BYTES` (refused before it is
read, and read no further than that bound and one byte if it grows after the check, `test/sb-private-file.test.ts`), one
that is no JSON, of another version or invalid for the moved schema, a key that is not 64 lower-case hex digits.

**Test:**

- "TK2: <case> is refused with one sentence, and nothing is written or changed", one test per case

### TK3

After the import, a badge, a thread record and a schedule mark made with Switchboard's secret verify with the part's
keys, also live (the badge an opened agent gets, an agent schedule the part lists).
Keys this start refused (SK3) are replaced by Switchboard's (`SwitchboardKeys.replace`) and work at once, without a
restart.

**Test:**

- "TK3: a badge, a thread record and a schedule mark made with Switchboard's secret verify after the import"
- "TK3: keys this start refused (they did not belong together) are taken over from Switchboard again, and work at once"

### TK4

The port is the lock: while the job is this plugin's (MT6) and the document names a listen target (stage 2 on, a valid
address and port) and another server holds that port (EADDRINUSE), or the part has not bound it yet, the part does
nothing that SC2 forbids, whatever happens (runs ending, opens, RPCs, settings saved again, retries), and tries the port
again every `portRetryMs` (2 s), logging the taken port once.
It does the job within one retry after that server closes.
With keys (or a count of thread replies) this start refused (SC3) the part never binds the listen target, so it cannot
learn whether another server holds it: it then does none of the job at all, stage 1 included, opens no port and tries no
probe bind (which could take the port from Switchboard for a moment); the takeover status says `keys-refused`, and the
listener status says only that the part does none of the job; the way back is the Messages tab's phase (MT1): beside
Switchboard switch back and take its keys over again (TK3), without it new keys (docs/reference.md).
Without a listen target it does the job at once; a bind that fails for another reason than EADDRINUSE leaves no one
listening there and does not hold it back.

**Test:**

- "TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one
  retry after that server closes" (property over random event sequences)
- "TK4: the waiting part logs the taken port once, not at every retry"
- "TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port held by
  Switchboard); the way back works" and the same with the port free, "TK4: with the count of thread replies refused and
  a listen target set, the part does no job and opens no port; without one stage 1 runs"
- "a refused private folder with stage 2 on: not listening, the private folder cannot be used"

### TK5

`takeover.status` says where the job is (`unread` while the part cannot read the document, `inactive` while Switchboard
has it, `waiting-for-switchboard`, `keys-refused` (TK4), `active`), once the settings applies under way have ended
(within its time limit), so a bind still to come is not answered as Switchboard holding the port.
What the part could not read has its own value, never one of a read: whether Switchboard is on the host is `yes`, `no`
or `unread` (a path that can't be looked at), when its values were taken over `never`, `at` a time or `unread` (a
takeover record that can't be read), each with a log line.
Switching back closes the listener and frees the port, and the part does nothing from then on.

**Test:**

- "TK5: without a listen target the part does the job at once after the switch"
- "TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the job"
- "L1: a takeover record that can't be read is answered unread, not as never taken over, with a log line"
- "L2: whether Switchboard is on the host, where a path can't be looked at, is answered unread, not found, with a log
  line"
- "TK5: switching back closes the listener and frees the port; the part does nothing then"

### TK6

The import is refused while the document says `agent-vault` (also while the part waits for the port), with one sentence,
and writes nothing.
It reads the settings again after reading Switchboard's files, when its write of the keys has its turn in the keys'
queue, right before it (SK7), and that last read decides: a switch saved meanwhile, while Switchboard's files are read
or while the write waits for a change queued before it (a token's), refuses it.
*Rest window:* a switch saved while the keys themselves are being written is not seen; the part then does the job with
the keys as that write leaves them, and the takeover record follows them.

**Test:**

- "TK6: the import is refused while the part does the job, and writes nothing"
- "TK6: a switch saved while the import reads Switchboard's files refuses the import, and it writes nothing"
- "TK6: a switch saved while the import waits in the keys' queue behind a token write refuses the import, and it writes
  no keys"
- "the import: the job moves to Agent Vault after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window" and "the check: an answer or write
  after a call outside the rest window, or after a read that sees the change, acts on the old state" in
  `test/sb-wait-interleave.test.ts` (the switch also right before the token write ahead of the import lands)

### TK7

`changedSinceImport` compares the schedules, the pairs and the project rules (own-project switches and agent schedule
rules) of the document now with the hashes kept at the import, part by part, with the counts then and now; key order in
a record does not count as a change.

**Test:**

- "TK7: what changed since the import: a pair added is counted, the parts left alone are not"

### TK8

`applyImport`, `switchTo` and `switchBack` are safe on any document: the result is a valid document, they change only
what they name (`applyImport` keeps `activeIn`, but that one not set becomes `not-here` (MT6), and `messagesService`),
and they are repeatable; `switchTo` and `switchBack` give back the same document when there is nothing to change, so
nothing is written.

**Test:**

- "TK8: applyImport, switchTo and switchBack are safe on any document: valid, idempotent, and they change only what they
  name"

## Scheduled runs, stage 1 (`server/switchboard/run-decision.ts`, `server/switchboard/stage1.ts`, `server/switchboard/writes.ts`)

Switchboard's stage 1 (its `docs/stage-1.md`), moved into the part with its decision table, run record
(`switchboard/handled`), push texts and log lines unchanged. Its tests are Switchboard's, ported unchanged in
meaning: `test/sb-stage1.test.ts`, `test/sb-stage1-last-check.test.ts`, `test/sb-stage1-property.test.ts`,
`test/sb-push.test.ts`, `test/sb-time-limits.test.ts` and `test/sb-settings-plugin.test.ts`, on the helpers of
`test/switchboard/runs.ts`; the cases new here are in `test/sb-runs.test.ts` and `test/sb-stage1-stop.test.ts`.

Not covered, a boundary of Paseo ([security](security.md), "Scheduled runs"): a run is known by its label
`paseo.schedule-id`, and for a schedule the owner listed nothing binds the run to that schedule's project. Paseo
0.21.2 refuses `paseo.` labels only from callers that name a calling agent (`callerAgentId`); a client's create
without it (the owner's rights on the daemon) can set the label. A run of an agent schedule is bound to its project
by the mark (SS2).

### SR1

Only a silent run of an enabled schedule is archived, with its workspace when no other open agent is in it (the run
itself counts once opened again after its archive): a run whose first answer's first non-empty line is `silent` (ASCII
case, ASCII whitespace, one trailing full stop) and nothing else.
Background agents, subagents, runs of schedules not enabled, runs already marked, runs that failed, were canceled, wait
on a permission, are archived or have more than one turn are never archived; settings or Paseo that cannot be read allow
nothing.
Your files on disk are never touched.

**Test:**

- "a silent run of an enabled schedule is archived with its workspace", the cases named row 1 to row 6, the workspace
  protection cases and "archiving a run and its workspace never touches the files on disk" in `test/sb-stage1.test.ts`
- "property: a run is archived exactly when its first answer is silent, and its push holds only fixed texts, the project
  name, the count and the tags"

### SR2

Each run is handled at most once, also one Switchboard marked: the run record is written before any action, a run that
carries one (on the event or in Paseo's snapshot) is left alone, and a write that fails or runs over its time limit is
logged and never retried.

**Test:**

- "row 3: a run that already carries the run record is left alone", the four cases "a run Switchboard already marked (on
  …) is never handled again: …" (on the event, or on Paseo's snapshot)
- "the run record is written before any action", the cases of `test/sb-time-limits.test.ts` whose call never settles

### SR3

Right before each write (the run record, the push, the archive of the run, the archive of its workspace), the run is
decided again in full, on the run and the settings read after the run's timeline and Paseo's schedule list: a change to
the run or the settings while one of those is read is seen.
The archive of the workspace rests on the list of open agents too, read after the run and the settings, last: another
agent in the workspace, or the run opened again, while the run or the settings are read for it is seen.
No fresh read is filtered by an earlier decision: the list of open agents counts the run itself, and the workspace's
decision keeps a run no longer archived (`opened-again`).
Anything that changed keeps the run, with one log line naming the reason.
A switch back to Switchboard keeps it too (`inactive`).
Rest window, as Paseo has no lock on an agent or on the settings: a write does not see a change made after the last read
of its kind: to the settings after their last read (only the write follows it; for the workspace's archive the list of
open agents, so a switch back to Switchboard then archives only what Switchboard itself would), to the run after its
last read (the settings read follows, and for the workspace the list of open agents, which sees the run opened again),
to the timeline or Paseo's schedule list after its read (the decision's later reads follow: the other of these, then the
run's and the settings'), to the list of open agents after its read (only the write follows it).

**Test:**

- every case of `test/sb-stage1-last-check.test.ts`, among them "a switch back to Switchboard while the last check reads
  the timeline: the run is not archived (inactive)"
- "a switch back to Switchboard while the check before the push reads the timeline: no push (inactive)"
- "a switch back to Switchboard while the first decision reads the timeline: no run record (inactive)" and the two cases
  on the order of the reads; "a switch back to Switchboard while a run is handled keeps the run: the last check sees it
  (inactive)", the stage 1 cases of `test/sb-fresh-decision.test.ts`
- "workspace protection: a run opened again right after its archive keeps its workspace"
- "workspace protection: a run opened again before the workspace's decision reads it for the last time keeps its
  workspace (opened-again)"
- "workspace protection: a run opened again while the workspace's decision reads the settings for the last time keeps
  its workspace (the open agents count it)", the two cases "workspace protection (blocker): a second agent that joins
  the workspace while its decision makes its last read …" and "workspace protection: a switch back to Switchboard while
  the workspace's decision reads the run for the last time keeps the workspace (inactive)" in `test/sb-stage1.test.ts`

### SR4

A push carries fixed texts, the project name, the count and the tags only, at most once per run; whatever Paseo answers
(sent, deduplicated, rate limited, suppressed, no notifications, a status a later Paseo adds) is logged with fixed words
and never retried, and `suppressed` is never logged as a failure.

**Test:**

- `test/sb-push.test.ts`; "a push status a later Paseo adds is logged with fixed words and not retried"
- "a push Paseo answers suppressed is logged with fixed words, never as a failure, and never retried" and its rate
  limited and deduplicated cases, "a Paseo without notifications: the push is logged as not sent, with fixed words, and
  not retried"

### SR5

While Switchboard does the job (the job is not this plugin's, MT6), stage 1 makes no Paseo call, no CLI call, no push
and logs nothing, whatever the run; it takes runs once the job is this plugin's.

**Test:**

- "property: while Switchboard still does the job, no run gets a run record, an archive or a push, and nothing is
  logged"
- "a run moves to this plugin's stage 1 once the document says so, and back to Switchboard's when it says so again"

### SR6

Stage 1's `agent.turn.after` handler and the Claude accounts' one never reject, so each runs whatever the other's work
meets, in either order, even under a dispatcher that stops at a rejection.

**Test:**

- "the Claude accounts' agent.turn.after still runs when stage 1's work throws, also with stage 1 first"
- "stage 1 still runs when the Claude accounts' work fails, with the Claude accounts first"

### SR7

Log lines carry IDs and fixed words only: no answer text, no error message.
Each stays on one line: an ID with a line break, a carriage return or a line separator (a schedule ID in the messages
document) cannot start a line of its own.

**Test:**

- "a schedule ID with a line break cannot start a log line of its own" and its carriage return and line separator cases
  in `test/sb-stage1.test.ts`
- "one log line per decision (archived): agent ID, schedule ID and outcome, no answer text" and its sibling cases in
  `test/sb-stage1.test.ts`
- "a failed refresh is logged in one line with fixed words, without the error's message" and its siblings in
  `test/sb-time-limits.test.ts`

### SR8

The part's `agent.turn.after` handler (stage 1 and archive when done) runs after the Claude accounts' one and holds
Paseo's request at most `turnAfterMs` (8 s) and the limit of the one write that may be under way then (`paseoCallMs`, 10
s): its reads together get that one limit, a deadline (`server/deadline.ts`) on the monotonic clock as the share is,
each read no more than its own; once `turnAfterMs` has passed no call begins, read or write, and a read or write that
would have fails closed without a call (no floor: a read never gets a least amount of time after it), so nothing more is
decided or written; a write begun before it keeps its own `paseoCallMs`.
The wait for the part's keys is within that limit too.
The two together are the handler's own bound at its registration, and with `HOOK_MARGIN_MS` (2 s) its share of the hook,
both from `hookShares` (RB2), so the part ends before its share runs out.
The part's RPCs keep to `rpcMs` the same way: after it, no read, write or CLI call begins, also after a wait in the
takeover queue or for the settings applies.

**Test:**

- "the turn handler ends within its own time limit, even when every Paseo call may take far longer"
- "reads that each answer within the limit for one call, but together run over the turn's limit, archive nothing"
- "a wall clock set back during the turn gives its reads no more time: they still archive nothing"
- "SR8: with fast reads and slow writes, no call begins after turnAfterMs and the turn handler ends within turnAfterMs
  and one write"
- "SR8 (random durations of each read and write): no call begins after turnAfterMs and the turn handler ends within
  turnAfterMs and one write"
- "an RPC that waits past its limit in the takeover queue reads nothing after it and writes nothing"
- "an RPC whose wait for the settings applies runs out reads nothing after its limit and stores no token" in
  `test/sb-time-limits.test.ts`
- "RB2: each hook handler of the Switchboard part has its own time limit (the turn handler's with one write under way)
  as its bound and the share hookShares gives it, beyond that limit by the margin, and its hook's shares stay within the
  request budget" in `test/call-budget.test.ts`

### SR9

A run's first answer, which an agent writes and nothing else bounds, is read no further than `ANSWER_MAX` (65,536 UTF-16
code units, not bytes: up to 192 KiB as UTF-8, as a character of one code unit takes up to three bytes), cut where
`boundText` cuts it, so a character of two code units across the bound is left out whole (`Reads.firstTurn`); the
protocol needs only its first line, so a first line that starts past the bound counts as none (a report).
Reading the protocol (`firstLine`, `isSilent`, `reportLine` in `server/switchboard/answer.ts`) is linear in the answer:
whitespace is trimmed by `trimAscii` (`shared/outside-text.ts`), never by a regex anchored only at the line's end, which
tried every start position in a run of spaces.

**Test:**

- "a run's first answer is read no further than ANSWER_MAX code units, never splitting a character" in
  `test/sb-core.test.ts`
- "firstLine, isSilent and reportLine stay under 100 ms on an answer of up to 1e6 spaces between two words" and
  "firstLine keeps the whitespace inside a line and trims it around, also on a long line" in `test/sb-answer.test.ts`;
  the helpers in OT1.

### SR10

The last read before a write decides, and no fresh read is filtered by an earlier decision: in
`server/switchboard/writes.ts`, a function that awaits a decision awaits nothing else between it and each write, and
stage 1's decision reads the run and the settings after every slow read it makes but the list of open agents, which it
reads last, for the workspace's archive (`decideRun`).
Whatever changes after any call of the turn handler (the run opened again, the job back with Switchboard, the schedule
switched off, a second agent in the run's workspace; for an agent schedule also its project's settings removed or the
schedule deleted in Paseo), a later read sees it and no write acts on the state before it, unless the change lies in
SR3's rest window.
The same rule holds where a wait hides in a shared queue or the data is given out instead of written: every route of the
listener, which waits in its sending project's queue (SX1, SL4), with its answer that gives out Paseo's data (SS9), and
a change of the keys, which waits in the keys' queue behind another (SK7), each with its type or source check and every
change of one list after every call of its flow, the wait in each queue included: the release of a request, or the
write of a change of the keys, held ahead of it is a call of the flow (`test/sb-wait-interleave.test.ts`).

**Test:**

- "every change after any read of a run that says …" and "every change after any read of a run of an agent schedule that
  says …" (silent and a report each) and the check's self-test in `test/sb-stage1-interleave.test.ts`
- "the part keeps its module rules" and "in writes.ts, a function that awaits a decision awaits nothing else between it
  and each write" in `test/sb-rules.test.ts`
- A route holds no read: a request's reads sit behind keys only `request-decision.ts` can name (`RequestReads`,
  `requestContext`), so a route in `requests.ts` gets no `Reads` from its context or the listener's deps, nor a write
  of a request in `writes.ts` from its context, and a read through them is a type error. The type does not keep a
  module from holding `Reads` of its own: `writes.ts` holds one for stage 1's writes and the owner's delete, and
  `requests.ts` could import `createReads` from `reads.ts`; a call of Paseo's API itself is kept in `reads.ts` by the
  module rules. The settings are kept apart from the other reads, so a decision reads them only through `jobSettings`:
  "every decision of a request refuses a service token replaced while any of its settings reads ran", and "the list of
  a request's decisions names every decision request-decision.ts exports", so a new one is not left out, in
  `test/sb-fresh-decision.test.ts`
- What decides uses the secret held after the last read, keys taken over meanwhile included: "the owner's delete
  verifies the mark with the secret held after its last read: keys taken over meanwhile count", "a run's decision
  verifies its schedule's mark with the secret held after the schedule list was read" and "archive when done verifies
  the agent's record with the secret held after its settings read: keys taken over meanwhile keep it" in
  `test/sb-fresh-decision.test.ts`

### SR11

From the moment the plugin's stop begins, stage 1 makes no Paseo change and sends no push, wherever in its flow the stop
begins (during any read or write of a run, Paseo's schedule list of an agent schedule included), while the stop is not
over yet: the stop refuses every such call (P1), and stage 1 asks the stop after each decision and right before each
write (the run record, the push, the run's archive, its workspace's archive), with nothing awaited between, so it does
not make the call.
Its log line then says with fixed words that the stop has begun ("nothing done", "push not sent", "not archived",
"workspace not archived"), never that a write failed; a write under way at the begin stands.
The line names the stop only when the stop kept a write from being made: the decision still wanted it, or rests on a
read the stop may have cut off.
A stop that kept nothing from being made (push off, no workspace, a workspace the decision keeps: another open agent in
it, or the open agents not listed) leaves the line as it is without a stop.
For a run of an agent schedule, a stop that begins before or during the first decision's read of the schedule list (no
CLI run starts once the stop has begun, and one under way stops with the plugin, PC5) leaves the run as one of no
enabled schedule ("schedule not enabled"), so nothing is done and no line is logged.

**Test:**

- the seven SR11 cases in `test/sb-stage1-stop.test.ts`, which begin the stop at each step of a report run and of a
  silent run, of an enabled schedule and of an agent schedule, and of a report run with push off, a silent run without a
  workspace and a silent run whose workspace another open agent shares; "in writes.ts, a stage 1 write function asks
  stopped() after its last await, right before each write" and the module rules' check in `test/sb-rules.test.ts`

## The Scheduled runs tab (`client/sb-runs-view.ts`, `client/sb-runs-screen.tsx`, `shared/switchboard/settings.ts`)

Switchboard's Schedules tab, ported with its decisions (the questions about silent, about *Archive on finish* and
about a failed run; waiting for a first run, which here means never run (RT5); the schedules set to tidy up here
that Paseo no longer has) and its tests (`schedule-rows`, `stage-rows`, `guide`) in `test/sb-runs-view.test.ts`,
in the plugin's look (L1 to L10).
Its writes are functions applied to the messages document as saved by then (`setSchedule`, `removeSchedule`,
`setPush`, `confirmSilent`), written one at a time through `updateChanged`; every control that writes is locked while
one runs.

### RT1

Every write of the tab is safe on any messages document: refused, it gives the same document back (nothing is written)
with one sentence why, or `NOT_HERE` while the job is not this plugin's (worded by the app in its phase's sentence,
MT1); otherwise a document that reads back as written (within every cap, every ID and time as the document keeps it),
changed only in `schedules` and `silentConfirmed`, and doing what it says.

**Test:**

- "RT1: every write is safe on any document: refused, it gives the same document back; else one that reads back as
  written, changed only in its schedules and answers"

### RT2

While Switchboard does the job (the job is not this plugin's, MT6) the tab shows what it reads and says so in one
sentence, the takeover phase's as in every tab (`phaseView` in `client/sb-phase.ts`; also while Agent Vault waits for
the port); it offers no change: every switch and button that writes is locked (the record's `settingsWritable`), and
every write is refused on the document as saved, so a switch back between showing and writing changes nothing.
A messages document that is not ready is only read again here, never reset.
The tests check the view and the writes: while the job is away the view still holds the rows and questions, says it is
not `active` (`phaseView`'s `settingsWritable`) and locks every row's Tidy up; its sentence in each phase (still with
Switchboard, off, back, waiting) is the one given; and each write refuses a document saved with the job away
(`NOT_HERE`, the same document back).
That the screen locks every other switch and button by `active`, hands each write the document as saved
(`updateChanged`, D4) and only reads a document that is not ready again is read, not tested: the screens have no
automated test.

**Test:**

- "RT2: while Switchboard does the job the tab shows what it reads, says so in one sentence and offers no change"
- "RT2: the tab's one sentence is the takeover phase's, as in every tab: off on a host without Switchboard, and back and
  waiting point to Paseo's plugin list"
- "RT2: every write is refused while the job is not here, with the code NOT_HERE, and writes nothing"

### RT3

The push about a schedule an agent set up (`data.kind` is `SCHEDULE_PUSH_KIND`) opens the Messages tab; any other push
is left to Paseo's own target.

**Test:**

- "RT3: the push about a schedule an agent set up opens the Messages tab; any other push is left to Paseo's own target"

### RT4

The tab shows schedule names, projects, rhythms and outcomes only, never a prompt or a run's answer (the schedule list
carries none); a clock time only through `client/clock.ts`.
The test checks that the view of a schedule with five reports holds no `prompt` key and no word answer or output; that
the view holds nothing else rests on the list's type, which has no field for a prompt or an answer, and that its one
clock time (the summary line's *Updated*) comes from `client/clock.ts` is read, not tested (the summary line's test
checks only its shape).

**Test:**

- "RT4: the tab's view holds no prompt and no answer: no prompt key, and not the words answer or output"

### RT5

A schedule waits for its first run only while it is tidied up and has never run (`neverRan`: the list read its runs, it
has none, Paseo neither paused nor finished it); nothing Tidy up changes counts, so a schedule that has run never waits
again.
Here the tab deviates from Switchboard, which waited for a run after Tidy up was switched on (the entry's `since`).
One function decides a row's wait slot (`waitSlot`): the pill while it waits, kept empty while it never ran, else none,
and none while Switchboard does the job for one that is not tidied up (no switch can fill it); so switching Tidy up on
or off never adds or removes a row's wait line, and a schedule that has run has none.
The summary line claims only what was read (`summaryClaim`): with only the runs unread it says so and gives no count
that needs them.

**Test:**

- "RT5: a schedule waits for its first run only while it has never run, also when it ran before it was switched on"
- "RT5: a run row: the wait slot holds the pill while it waits, stays empty but kept while it never ran, and is gone
  once it ran"
- "RT5: a run row's wait slot neither comes nor goes when Tidy up is switched on or off; a schedule that has run never
  waits and has no slot"
- "RT5: while Switchboard does the job a schedule that is not tidied up keeps no wait slot: no switch can fill it"
- "with only the runs unread, the summary line says so and claims no count that needs them"

### RT6

Who set a schedule up is said only as far as its mark was checked: an agent's (always tidied up, deleted in
Connections), the owner's (*You, in Paseo*, with its Tidy up switch), or, where the private folder that holds the marks'
secret can't be used and its name carries a mark, neither: the schedule list says `unchecked`, the tab says it can't be
told, and its Tidy up stays locked.

**Test:**

- "A-N6: with the private folder refused, the list still answers, with no schedule told as an agent's, and one with a
  mark not told as the owner's either" (`test/sb-schedule-list.test.ts`)
- "A-N6: a schedule whose mark could not be checked is neither an agent's nor the owner's: not You, in Paseo, its Tidy
  up locked, tidied up only as the document says" (`test/sb-runs-view.test.ts`)

## The Messages tab (`client/sb-messages-view.ts`, `client/sb-messages-screen.tsx`, `client/sb-messages-reads.ts`, `client/sb-route-reads.ts`, `client/sb-routes.ts`, `shared/switchboard/settings.ts`)

Switchboard's messages checklist, its overview tiles and its typed listener fields (its `client/draft.ts`), ported
with their tests in `test/sb-messages-view.test.ts`, with the takeover card, in the plugin's look (L1 to L10; the tab
takes the strong card line, the Overview's tiles Paseo's border). Its writes are functions applied to the messages
document as saved by then (`applyImport` through `importedInto`, `switchTo`, `switchBack`, `setMessagesOn`,
`setPushLanguage`, `setMessagesService`, `saveDraft`), written one at a time through `updateChanged` inside the tab's one
runner (Advanced's Save too); the token goes only through `setTokenRpc` in `useDialogWrite`. What every surface shows
and allows in each phase of the takeover is one table in `client/sb-phase.ts`, read through `phaseView`.

### MT1

The takeover card's buttons follow the status RPC and the document alone: Turn On on a host without Switchboard where it
was turned off, Take Over From Switchboard before a copy, Switch to Agent Vault once copied (with Copy Again while
Switchboard is found) or switched back (with Copy Again too while Switchboard is found, which takes its keys over again,
the way back from refused keys, and replaces every setting here with Switchboard's, as the card's hint says), only Copy
Again (while Switchboard is found; `failed` while that can't be read) for a copy cut off between its two halves (the
part took the keys over and wrote its record, the app never saved the document: a record beside a document that does not
set where the job is, since a saved copy always sets it; CONTRIBUTING.md, Known classes, "Files that belong together"),
Switch Back to Switchboard while waiting or with refused keys; once done the way back stands in More (Switch Back to
Switchboard, or Turn Off where it was turned on without Switchboard); none while the status is read or can't be read,
with one sentence.
The status's own `unread` values (the server's boundary, TK5) count as can't be read: `phaseOf` maps them to `failed`,
by exhaustive switches the type checker keeps complete, wherever the phase depends on them (where the job is; whether it
came from Switchboard while it is not done; the copy's record and whether Switchboard is on the host while it is not
here), the status is read again every 2 s then (the server logs each thing it could not read once while it lasts), and
nothing pins the document to this plugin while the part could not read the document (where it did and put the job here,
MT6 pins it as before); once done, the way back is left out while where the job came from can't be read.
Where Switchboard is not on the host (turned on without it, or turned off there) nothing speaks of Switchboard: while
the part starts (the port not free yet) or its keys are refused the way back is Turn Off (with refused keys the card
says that a restart does not help until the keys are made anew), and no sentence of the table, of Connections (its list,
map, pills and sheet), of the takeover card or of a refused write names it; nor while the status is read or can't be
read.
The part's texts guess no cause either: the listener's line names no way back (the phase says it), and a refusal of
`token.set` or of an agent schedule's delete says only that Agent Vault does not do the job now, whether Switchboard
holds it, the port is not free yet or the keys are refused.
A copy is written only while the document still gives the job to Switchboard; a switch saved since the import answered
keeps the document as it is, and the toast, a text of the table (`PHASE_TEXTS.notCopied`), says that only Switchboard's
keys were taken over, not its settings, never Settings copied.
Switching back names what changed here since the copy: on the first level while a switch back is offered there or done,
once the job is here with the way back in More.
Each step of the move says its state in words for a screen reader.
What every surface shows and allows comes from one table keyed by the phase plus `reading` and `failed` (`phaseView` in
`client/sb-phase.ts`): other tabs' one sentence and its jump, the Overview tiles' line and pill, the sentence above
locked controls, the token form's lock and whether the document's controls can be used.
No client file but `client/sb-phase.ts` reads the takeover's `switchboardFound`, `imported` or `state` or the document's
`activeIn`, but for listed reads, each with what it decides (the takeover card's Copy Again, its way back once done and
the copy's time, how often a status is read again, the writes' own guards, the checklist's hints while the status is
unread); in `client/sb-phase.ts` only `phaseOf`, `jobHere` and `writableDocument` read `activeIn` (`phaseView` goes by
`jobHere`, which the module does not export), and the Connections tab, which reads no field of the takeover's status,
goes by `phaseView` alone, as does the listener's query key (N13).
The table also holds Connections' pieces (`routes`: every route's pill; `connections`: the one sentence above its list
and map), and its sheet's notice and every refused write of the messages document take the sentence above locked
controls (`lockedText`; a write refuses with the code `NOT_HERE`, which `phaseWorded` words).
A text names Switchboard only in listed tables (the one table's texts, the takeover card's and checklist's, the part's
texts for agents and its log lines, and the takeover's own refusals), each with its reason; a parsed source check over
`client/`, `shared/switchboard/` and `server/switchboard/texts.ts` fails on a literal, template or JSX text that names
it anywhere else.
Other tabs offer Open in Messages wherever the Messages tab is the way on (fresh, before, copied, a copy not saved,
starting, refused keys of both kinds, and while the status is unread), not while waiting or switched back (Paseo's
plugin list is the way on there), and none once done.
The token form can be used only once done, where the server takes a token (`doesTheJob`); elsewhere it is locked with
the phase's one sentence.
While the status is read or can't be read nothing claims where the job is: other tabs and the tiles say only that, and
the tiles' pill is Checking or Unknown, never a plugin's name.

**Test:**

- "the takeover buttons follow the status RPC: a table over every state, where the job is set, Switchboard found or not,
  copied or not, changed or not, and each of them not read"
- "a copy is written only while the document still gives the job to Switchboard: a switch saved meanwhile keeps it as it
  is, and says only the keys were taken over"
- "the takeover card while the status is read or can't be read: no button, one sentence"
- "the takeover card's words in each phase: Title Case buttons, the steps, the facts of the copy and the waiting
  spinner"
- "while messages are off, the takeover pill is the muted Off; while on, Working"
- "switch back: a note names what changed here since the copy, which Switchboard does not have"
- "the phase note in other tabs: Open in Messages wherever the Messages tab is the way on; waiting and back point to
  Paseo's plugin list"
- "each step of the move says its state in words too, so a screen reader hears which is done, current or to do"
- "on a host without Switchboard nothing speaks of it: the start while the port is not free, refused keys, the phase
  note, the checklist and the locked sentence"
- "MT1: one table says per phase what every surface shows and allows: no Switchboard where the job is not from it or the
  status is unread, Open in Messages where the Messages tab is the way on, the token writable only once done, no
  plugin's pill while unread"
- "the token form is writable only where the server takes the token, once Agent Vault does the job; elsewhere locked
  with the phase's one sentence"
- "MT1: the check of where the job is read finds a read of the takeover's status or the document's activeIn, however it
  is written, and nothing else"
- "MT1: no client file but sb-phase.ts reads where the job is (the takeover's switchboardFound, imported or state, the
  document's activeIn) to decide a text or a lock; the listed reads remain"
- "C-4: a status that says the part could not read the document is failed, not off: nothing offered, nothing written,
  and it is read again"
- "L1, L2: where the part could not read whether Switchboard is on the host or the copy's record, no phase that depends
  on it is claimed"
- "MT1: no surface speaks of Switchboard where the job is not from it or the status is unread: Connections (list, map,
  pills, sheet), the takeover card, the listener's line and every refused write, in every phase"
- "refused keys without Switchboard: the card says a restart does not help and the keys must be made anew, naming no
  Switchboard (docs/reference.md)"
- "MT1: a text names Switchboard only in the listed tables of the app, the shared messages code and the part's texts; a
  server refusal or a Connections file never does"
- "the check of texts that name Switchboard finds one planted anywhere else, in a literal, a template or JSX text, and
  no comment" (`test/sb-messages-view.test.ts`)
- "MT1, A-N4: with keys this start refused on a host without Switchboard, neither the listener's line nor the token's
  refusal names Switchboard"
- "a copy whose document was never saved (the save failed or the app is gone) stays to be copied again in the tab, and
  the second copy lands"
- "switched back after changes made here, the tab offers Copy Again, which takes Switchboard's keys over again (the way
  back from refused keys) and says it replaces every setting here" (`test/sb-takeover.test.ts`)
- "MT1, A-N1: on a host without Switchboard a delete refused while another program holds the listen port names no
  Switchboard, and deletes nothing" (`test/sb-list-delete.test.ts`)

### MT2

The checklist (switched on, receives messages, an address for agents, the service token, every route, the messages
service) says what to do in plain words, never an address or the token; what needs messages on waits while they are off,
what needs the job here waits while Switchboard does it, and what is still read or can't be read never counts as done;
while where the job is is still read or can't be read and the document does not give it here, the listener and routes
items say Checking or Unknown, never a way on.
A route works only with messages on, the job here, its one rule, the listener listening on the saved address and port,
no note (the server's notes on pair rules: a sending or receiving project Paseo no longer lists, a receiving project a
message does not reach by the request path's own rule, `messageTargets` (SN1): its name listed for another project too,
or no root path; a provider or model not offered) and, with a messages service chosen, both its projects having it by
the Agent Vault document (still read or not readable: Checking or Unknown, in both tabs).
A route Checking or Unknown names the read it waits for or lacks (`unread`: the listener, the notes or the Agent Vault
document, in that order), and both tabs go by one answer to which read keeps the routes from being checked
(`uncheckedBy` in `client/sb-routes.ts`): the checklist's routes item names that read, and when it is the Agent Vault
document it leads to Agent Vault, while Connections says it by that document's own notice, never by a second one that
leads to the Messages tab.
A checklist item's jump goes to the tab the item names (`CHECK_JUMPS`).
Each pill's word says its state, the colour only repeats it, in one slot as wide as the widest.
The listener counts as receiving only when it listens on the listen address and port the saved document names: one
comparison, `listenerFit` in `client/sb-routes.ts`, which the checklist, the routes of both tabs and the reading again
go by.
An answer that is not yet what the document asks for (not known yet, `pending`; listening on another address or port, or
though the document asks for no listener; off or not here though it asks for one; missing an address and port it has) is
from before the part applied the saved change: the listener item and the routes say Checking, and the state is read
again every 2 s.
A failed bind the part tries again by itself (the port in use or a failure without a code, `bindRetried` in
`shared/switchboard/rpc.ts`, the one rule of the part's retry too) is read again as well.
A lasting difference (a bind that failed with another code, such as EADDRNOTAVAIL or EACCES, a refused address or port,
keys or a store the part cannot use) and a listener not listening as the document asks end the reading again once a
second answer for the same settings says so (counted for the settings as now read: the listener's query keeps no answers
once nothing reads them), so an answer from before a change does not end it; the reading again takes where the job is
from the one table (`settingsWritable`), as the query key does, so on a new host whose document leaves it to the part
(MT6) it ends like anywhere else; the item says what to do, and Advanced shows the answer's line with its reason and
code.
Everything is read again on Check Again: every query the tab and its tile read, the catalog of the messages service too,
and those of the read hooks it calls from their one home (`usePairNotes` and `useListenerStatus` in
`client/sb-route-reads.ts`, shared with the Connections tab), which the check follows through the import.

**Test:**

- "a route works only with messages on, the job here, its one rule, the listener listening and no note"
- "the checklist: switched on, receives messages, agents know where to send, the secret, every route, the messages
  service"
- "the checklist names what to do, never an address or the token, and says what it could not read"
- "the checklist's pills: Done in the success colour, To do in the warning colour, Waiting, Checking and Unknown muted;
  one slot as wide as the widest"
- "the listener's state is read again every 2 s while it differs from what the saved document asks for, since the part
  applies it a moment later"
- "MT2: a listener listening on another address or port than the saved document asks for is not done: the checklist and
  the route say Checking, and it is read again"
- "MT2: a lasting difference (a bind that failed for another reason than the port in use, a refused address) ends the
  reading again once a second answer says the same, with the reason Advanced shows"
- "MT2: the checklist, the routes and the reading again judge the listener by one comparison with the saved document"
- "MT2: on a new host, where the document leaves where the job is to the part (MT6), the listener is read again by the
  same comparison: listening as saved ends it"
- "MT2: the listener's answers are counted for the settings as now read, so an answer from before a change back to
  settings read earlier does not end the reading again"
- "MT2: Check Again reads everything again: refresh invalidates the key of every query the Messages tab and its tile
  read, also those of the read hooks it calls in another file"
- "one state per route in both tabs: the Messages checklist and tile count a route as working exactly when Connections
  shows it Working, a project without the messages service included"
- "MT2: a checklist item's jump goes where the item says: the button's label and its press name item.jump, and the
  jump's slot is as wide as the widest of CHECK_JUMPS"
- "L5: while where the job is can't be read or is still read, the checklist claims no way on for the listener and the
  routes"
- "MT2: a to project whose name Paseo lists for another project too gets the shared-name note, since no message can name
  it" (`test/sb-pair-notes.test.ts`)
- "SN1, MT2: a route to a project whose name Paseo lists for another project too is not working on any surface, and its
  sender is told no target"
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches it,
  none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)

### MT3

The Overview shows a Scheduled runs tile and a Messages tile, titled as their tabs, after the plugin's other tiles, each
claiming only what was read (Switchboard's `overviewTiles`; its agent schedules and threads tiles are part of the
Messages tile).

**Test:**

- "the Overview tiles: Scheduled runs and Messages, titled as their tabs, beside the plugin's other tiles"
- "Scheduled runs tile: the schedules tidied up and those that need a look or wait for their first run"
- "Scheduled runs tile: agent schedules count without being picked; a schedule that never ran waits for its first run"
- "Scheduled runs tile: while Switchboard does the job, the phase's sentence and With Switchboard"
- "Messages tile: off, a phase of the takeover, steps left, routes that do not work, or working with the open threads"

### MT4

The service token is write-only: the tab shows only Stored or Not stored, the typed token lives in the form alone (a
secure field, given no value), reaches only `setTokenRpc`, never a text the form shows or says, and is cleared only
after the write answered true.
Its state is read again after a token was stored and after every copy from Switchboard, which may take its token over.
The listen address, the port and the token's form stand only behind Advanced.

**Test:**

- "the token form shows only Stored or Not stored, never a token; Store Token or Replace Token"
- "MT4: the token form never shows or echoes a token: the field hides it, the typed token reaches only setToken, and no
  text the form shows or says holds it"
- "the token's state is read again after every copy from Switchboard, which may take its token over"

### MT5

A save of the listener's fields writes only the changed, valid fields over the document as saved by then (a value saved
elsewhere meanwhile stays); a refused field keeps its text and its problem, the others stay unsaved until saved or
discarded; Advanced can't be hidden while something is unsaved.
While Switchboard does the job nothing is written and one sentence says so; the switch, the push language and the
messages service are refused the same way.

**Test:**

- "one typed field counts as changed; typing the saved value back is no change"
- "a save writes only the changed fields over the values saved now; a value saved elsewhere meanwhile stays"
- "an invalid port next to a valid rate: the rate is saved, the port is refused with its problem"
- "the checks: port 1 to 65535 or empty, rate 1 to 1000, the address for agents a plain origin or empty, at most 255
  characters"
- "after a save, the other edits and a refused value stay unsaved; a discard shows the values saved now"
- "an empty address or port saves as not set; the address is trimmed and not checked here"
- "lock: while Switchboard does the job a save writes nothing and says so in one sentence; Advanced can't be hidden
  while something is unsaved"
- "every save is safe on any document: it reads back as written, changes only the listener's fields, and nothing while
  Switchboard does the job"
- "the switch, the push language and the messages service: each a change of the document as saved, refused while
  Switchboard does the job"
- "one write at a time in the Messages tab: every write of the document runs inside the tab's one runner, so no control
  writes beside another"

### MT6

Where the job is on a new host: the messages document as Paseo creates it does not set it (`activeIn: null`), and the
part decides it at each start by the host (`jobAssigned` in `shared/switchboard/settings.ts`): this plugin's on a host
without Switchboard (neither its settings file nor its private folder), Switchboard's on a host with it, and
Switchboard's until that is known (no settings are applied before) or where it cannot be told (a folder that cannot be
looked at; the log says why).
Once set, `activeIn` decides alone: `agent-vault` after a switch, Turn On or a first change, `not-here` after Turn Off,
a switch back or a copy (`applyImport` sets one not set).
The client follows the part: `phaseView` (`client/sb-phase.ts`, through `jobHere` inside it) takes the document and the
takeover's status, so every surface (the one table: the other tabs, Connections and its sheet) lets the job be changed
on a new host without Switchboard, stays locked beside Switchboard, and changes nothing while the status is not read.
The first change written on such a host sets the job here (`writableDocument`: the only form of the messages document
`useSettingsUpdater` and `updateDocument` take, `PinnedDocument`), so it stays here whatever the host is like at a later
start; a change that changes nothing writes nothing.

**Test:**

- "MT6: on a host without Switchboard the document as Paseo creates it gives the job to this plugin: it does the job and
  binds the listen target"
- "MT6: on a host with Switchboard the document as Paseo creates it leaves the job with Switchboard: nothing is bound
  and the copy is offered"
- "MT6: turned off on a host without Switchboard (where the job is set to Switchboard's), the part stays off"
- "MT6: where the host can't be looked at (Paseo's plugin-data folder not readable), the job counts as Switchboard's for
  the start, and the log says why" (`test/sb-takeover.test.ts`)
- "MT6: on a new host without Switchboard every surface lets the job be changed; on one with Switchboard it stays
  Switchboard's and locked"
- "MT6: the first change on a new host without Switchboard sets where the job is to this plugin, so it stays here;
  beside Switchboard it is refused and nothing is written"
- "MT6: the type checker takes the messages document for writing only through writableDocument, however the writer is
  written"
- "the takeover buttons follow the status RPC: a table over every state, where the job is set, Switchboard found or not,
  copied or not, changed or not, and each of them not read" (`test/sb-messages-view.test.ts`)
- "inactive-safe: while the job is not here, the sheet says so in its phase's one sentence and offers no change; while
  messages are off it says that, and changes stay possible" (`test/connections.sheet.test.ts`)

Not covered by a test, seen only in a real Paseo: the takeover status is read again every 2 s while the part waits
for Switchboard (`useTakeoverStatus`), and the screen draws the view models as described.

## The threads screen (`client/sb-threads-view.ts`, `client/sb-threads-screen.tsx`, `index.client.tsx`)

Switchboard's threads screen, ported with its rows and its test (`thread-rows`) in `test/sb-threads-view.test.ts`, in
the plugin's look (L1 to L10, the strong card line): the threads of the last 7 days, open ones first (those in error
first, then newest first), finished ones (archived, or at rest and done) folded away; per thread its title, its two
projects, its message agent's state in one pill and a hint (age, replies left, done when the pill does not say it,
the sender unless it is open). The Messages tab's Threads card and the Overview's Messages tile count the threads
with the same view model. The screen only reads, so it shows the same whoever does the job; while this plugin does
not do it, it says so in the takeover phase's one sentence (`phaseView`, as RT2), and once it does, that messages are
off while they are.

### TH1

A list read only in part is never shown: the part refuses a list it could not read whole, and a read that failed wins
over the list read before it (`threadsRead`), so the screen shows the error and no thread, and the Messages tab's card
and the Overview's tile claim no count.

**Test:**

- "TH1: a thread list read only in part shows the error, never a part of the list: a failed read wins over the list read
  before it"

### TH2

The screen holds titles, project names and states only, never a message or reply text: a thread row of the RPC carries
none.

**Test:**

- "TH2: the screen never holds a message or reply text: a thread row carries none, only a title, project names and
  states"

### TH3

The screen is registered once, with a sidebar footer row and a global command center entry named *Messages* that open
it, and the Messages tab's card opens it too; a row opens its message agent through Paseo's navigation and is no button
where the app has none.

**Test:**

- "TH3: the screen is registered once: a sidebar footer row and a command center entry named Messages open it, and a row
  opens its agent"
- "TH3's check of the registration reads code, not text: a registration kept only in a comment and replaced fails it,
  and one written in another key order passes"

Not covered by a test, seen only in a real Paseo: the sidebar row and the command center entry, the screen's
scrolling, and a row opening its agent.

## Messages, the parts that decide (stage 2: `server/switchboard/body.ts`, `rate.ts`, `instructions.ts`, `done-decision.ts`)

Switchboard's body caps, rate window, agent instructions and decision of archive when done (its `docs/stage-2.md`),
moved into the part unchanged but for one more reason to keep an agent (`inactive`, while Switchboard does the job).
They do no I/O of their own; the listener and the hooks that use them come later. Tests in
`test/sb-message-parts.test.ts`.

### SM1

A body over 16 KB is refused without being read further: a declared length over the cap or one that is not a number
before a byte is read, an undeclared or understated one at the chunk that passes the cap, also when it arrives slowly.
A message's or a reply's text over 4096 UTF-8 bytes is a `413`.
`bad-body`, a `400`, is a body to `/message` or `/reply` that is not a JSON object with a string `text`, or whose
message `subject` is not a string or whose reply `done` is not `true` or `false` (both may be left out; `null` counts as
given and is refused), and a body to `POST /schedules` that is not a JSON object with a string `prompt` (`requests.ts`
and `schedule-request.ts`), checked there only after the project's switch for schedules set by agents and the rate
limit, so while either refuses, any body gets its `404` or `429`.
A field its route does not read is ignored, and a body to `GET` or `DELETE /schedules` is not parsed, only held to the
cap.

**Test:**

- "a declared length over the cap, or one that is not a number, is refused before a byte is read"
- "an undeclared or understated body stops being read once it passes the cap"
- "a body that arrives slowly is read whole once it ends, and refused at the chunk that passes the cap", the body fields
  cases, "a text of up to 4096 UTF-8 bytes passes; one byte more is a 413 that names its size"
- "a body that is no JSON object gets 400, and so does a prompt that is not a string"
- "with the sender's project's stage-3 switch off, POST /schedules gets the identity refusal's 404 and Paseo's CLI is
  never called" (`test/sb-schedules.test.ts`)
- "a GET or DELETE body over 16 KB gets 413 and no CLI call; a smaller body is ignored" (`test/sb-list-delete.test.ts`)

### SM2

Never more than the limit of a sending project's requests pass within any hour; every request counts, refused ones too;
the count is in memory only, so a restart starts it anew.

**Test:**

- "property: never more than the limit of a project's requests pass within any hour, whatever the limit when each came"
- "every request counts, refused ones too, until it leaves the hour"
- "projects are counted apart, and a restart starts the count anew"

### SM3

The agent instructions name only the projects of allowed rules that a message reaches (`messageTargets`, the request
path's rule, SN1: a name Paseo lists for that project alone, and a root path), by that name where it fits on one line,
and tell a project's agents how to reply only where a message reaches that project; they name the header variables,
never a badge, the token or the secret.
No text while stage 2 is off, the address for agents does not count, no rule or schedule setting applies to the project,
or the settings or Paseo cannot be read; the messages screen's RPC says which (`messages-off`, `no-address`, `no-target`
where rules start or end there but no message reaches where they lead by a name the text can give, `nothing`), and
refuses with a log line where the settings cannot be read, and an open whose reads fail gets no text and a log line.

**Test:**

- "only allowed rules count: doubled, incomplete and own-project rules with the switch off name nothing"
- "a name Paseo lists twice, a name not on one line, a blank one, one over 100 characters and an unlisted project are
  left out"
- "no text while stage 2 is off or while the address does not count"
- "property: the text names the header variables, never a badge, the token or the secret"
- "readInstructions reads the settings, the workspace's project and Paseo's projects: null for an invalid document or a
  workspace without a project, and a read that fails rejects with its error, for the caller's log line"
- "C-3: the messages screen is told why a project with routes gets no text: messages off, no address for agents, or no
  target it can name"
- "the messages screen is told the settings could not be read, with a log line, rather than no text"
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches it,
  none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)

### SM4

Archive when done archives only an agent whose turn completed and that, read again, is open, idle and holds a thread
record that verifies for it, is done and names the project it is placed in; then the settings, read last, must be valid,
say the part does the job, have stage 2 on and allow the pair by its one rule with its switch on.
An agent whose event holds no such record is not read; a stop under way keeps it.
Settings that cannot be read keep it with a log line that says so, at the turn handler's first read (B-1) as at the
decision's.

**Test:**

- "B-1: a settings read that fails keeps the message agent open, and one log line says so"
- "decideDone on every combination of its inputs: one reason each, the agent read only after the snapshot, the settings
  last"

### SM5

Archive when done's log lines carry the agent's ID and fixed words only, never a message's text or an error's message.

**Test:**

- "archive when done's log lines carry the agent's ID and fixed words, nothing of an error's message"

## Messages, the listener and the badge (stage 2: `server/switchboard/stage2.ts`, `listener.ts`, `requests.ts`, `request-decision.ts`)

Switchboard's badge at an agent's open, its listener and the checks every request passes before its route (its
`docs/stage-2.md`), moved into the part with its texts, status lines and log lines. The schedules' routes are
stage 3's (below). Tests in
`test/sb-badge.test.ts`, `test/sb-token.test.ts`, `test/sb-store.test.ts`, `test/sb-identity.test.ts`,
`test/sb-listener.test.ts`, `test/sb-listener-status.test.ts`, `test/sb-settings-time-limit.test.ts`,
`test/sb-log-error-text.test.ts`, `test/sb-instructions.test.ts`, `test/sb-plugin-open.test.ts` and
`test/sb-answers.test.ts`, on the helpers of `test/switchboard/stage2.ts`.

### SL1

An agent gets `SWITCHBOARD_BADGE` (SK1) only while the settings last applied are valid, say the part does the job (the
listen port its own, TK4) and have stage 2 on, and the keys are open; never at a history open.
The part's `agent.open.before` runs after the vault's and only adds: every variable and text the request holds stays,
the session's variables included, and the part's text comes after the others.
The one exception is its own variable: a `SWITCHBOARD_BADGE` already in the request is replaced by the agent's own badge
(kept, a planted badge of another agent would let this one send as that agent).
A vault failure with `onFailure: "block"` still refuses the start.
The hook answers from memory; only the instructions' reads make a start wait, for at most `instructionsMs`, and one that
fails or runs late only leaves the text out.
The badge is decided again after those reads, on the settings applied by then: a switch back to Switchboard or the stop
while they ran leaves the start as it is.
*Rest window:* a document saved but not applied yet when that check runs is not seen.

**Test:**

- "with stage 2 off, agent.open.before leaves the request as it is"
- "the badge is added to env; the rest of the request, other plugins' variables and texts included, stays as it was"
- "SL1: a SWITCHBOARD_BADGE already in the request is replaced by the agent's own; every other variable stays"
- "a history open gets no badge"
- "while Switchboard does the job, no agent gets a badge, also with stage 2 on"
- "an invalid settings document counts as stage 2 off"
- "the hook answers without waiting, even while settings reads and Paseo calls never settle"
- "with the private folder refused, no agent gets a badge even with stage 2 on"
- "other plugins' texts stay, in their order, before the part's"
- "reads that hang end at the instructions' time limit: the agent opens with its badge and without a text"
- "an opened agent gets both its session's variables and SWITCHBOARD_BADGE, and the instructions after them"
- "with onFailure block, an Infisical failure refuses the start as before, whatever the part would add"
- "a failed read of the agent instructions keeps the session and the badge, without a text"
- "switched back to Switchboard while the instructions are read: the agent's start is left as it is, without a badge"

### SL2

A provider whose capabilities say it does not apply appended texts gets its badge and no text, and the hook reads
nothing for it; the request's capabilities come back unchanged, and a Paseo that sends none (0.18.2) gets no key it
refuses.

**Test:**

- "a provider that does not apply appended texts gets its badge without a text, and the hook reads nothing"
- "Paseo 0.18.2: the open gets the badge and the text, and the result has no key 0.18.2 refuses"
- "Paseo 0.21.0: the open gets the badge and the text, and its read-only capabilities come back unchanged"

### SL3

A port is open only while the settings last applied are valid, say the part does the job, have stage 2 on and name an IP
literal of one interface (never `0.0.0.0` or `::`) and a port, and the keys are open.
The listener closes when the plugin's stop begins, before the part's `close()`, and nothing opens it after; a stop while
it opens resolves only once the port is free.
Headers and bodies that never finish are cut off.

**Test:**

- "no port is open while stage 2 is off, even with address and port set"
- "nothing listens while Switchboard does the job, also with stage 2 on; taking the job over starts the listener, giving
  it back closes it"
- "an invalid settings document closes the listener"
- "the listener closes when the plugin's stop begins, before the part's close() is called"
- "a stop while the listener is opening resolves only once the port is free: a new bind succeeds and no connection is
  accepted"
- "request and header timeouts are set: a client that never finishes its headers is cut off"
- "a client that never finishes its body is cut off"
- "with the private folder refused, stage 2 on opens no port"
- "a settings read over the time limit switches stage 2 off: no badge, the listener closed, one log line"
- "a settings read that settles late, after the time limit, with stage 2 on does not switch stage 2 back on"
- the change that gives the job back to Switchboard, in each route's case in `test/sb-wait-interleave.test.ts`: the
  listener's close cuts the request's connection, not its handler, which goes on and writes nothing, as its next
  decision refuses (`inactive`)

### SL4

The sender is the agent whose full ID and badge passed with the service token, as Paseo has it now: not archived, with a
project; nothing in the body counts.
The token is compared to its stored SHA-256 (SK2), a wrong token or badge is refused before Paseo is asked, and every
failed check, an identified request's too, gets the same 404 body; which refusals are told apart, and by which status,
is SL8's table, and every identified request counts toward the rate limit.
The token and the badge are decided again, from memory with nothing awaited, right after every decision's last settings
read (`settingsRead`, `RequestContext.credentials`): a new token set, or keys taken over, while a request waited in its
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
- "only POST /message, POST /reply, POST /schedules, GET /schedules and DELETE /schedules/<id> are routed; every other
  method and path gets the same 404"
- "blocker: a POST /message that waited in its project's queue while the owner set a new token is refused as a wrong
  token is, and makes no write" (and the same for GET /schedules and POST /schedules); the changes that set a new
  service token and that take the keys over from Switchboard with the same token (so only the badge no longer matches,
  the late badge refusal), in each route's case in `test/sb-wait-interleave.test.ts`

### SL5

The service token is stored only as its SHA-256 hash (SK3), never returned or logged; `token.set` refuses while
Switchboard does the job, with the settings unread or the keys refused, each with one sentence for the screen, and
stores nothing.
It reads the settings again when its write has its turn in the keys' queue, right before it (SK7), and that last read
decides: a switch back saved while the write waits there, behind the import's, refuses it.
There only a switch counts: the listen port is decided by the first read, once the applies under way settled, so a port
saved meanwhile, which the part is still to bind, refuses nothing.
*Rest window:* a switch saved while the hash itself is being written is not seen.

**Test:**

- "setting the token stores only its SHA-256 hash in the private folder, 0600"
- "the token is never returned or logged"
- "an empty or blank token is refused and nothing is stored"
- "while Switchboard does the job, the token is not set here, and the screen is told so in one sentence"
- "with the settings unread, the token is not set"
- "with the private folder refused, the token cannot be set and the screen is told so"
- "SL5: a switch back saved while token.set waits in the keys' queue behind the import refuses the token, and it stores
  nothing" in `test/sb-takeover.test.ts`
- "SL5: a listen port saved right before the token's write has its turn in the keys' queue still lets the token be
  stored" in `test/sb-token.test.ts`
- "token.set: the job is back with Switchboard after any call, also while the change waits in the keys' queue behind
  another: no write of the keys acts on the state before it, but in the rest window" and "the check: an answer or write
  after a call outside the rest window, or after a read that sees the change, acts on the old state" in
  `test/sb-wait-interleave.test.ts` (the switch back also right before the import's write ahead of the token lands)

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
  the same for `lists`, `pair-notes` and `agent-schedules` ("agent-vault.sb.lists with providers.snapshot failing: the
  log line carries no part of the upstream message" and its two siblings)

### SL8

Each refusal's status and body come from its reason through one table, `REFUSAL_STATUS` in `server/switchboard/texts.ts`
(`refusalFor`), with one body per status; docs/messages.md, "Status codes", is that table.
A `Response` is built only in that file (only its type leaves it, and a private field keeps an object literal, or a
spread of a response with another status, from type-checking as one), so no call site picks a status.
Cases it closed: the statuses written by hand in docs/messages.md, in the blocker rule of docs/review.md and in SL4 left
out the `400` the code gives.

**Test:**

- "SL8: the page's table gives every refusal its status as the code does, each status once"
- "SL8: each status has one body, the page's, so all refusals of a status are byte-identical"
- "SL8: a response is built only in server/switchboard/texts.ts: an object of status and body is none"
  (`test/sb-answers.test.ts`)

## Messages and replies (stage 2: `server/switchboard/requests.ts`, `request-decision.ts`, `writes.ts`, `thread-state.ts`, `threads.ts`, `pair-notes.ts`)

Switchboard's `POST /message` and `POST /reply`, archive when done on a message agent's turn end, and the RPCs
`lists`, `pair-notes` and `threads` (its `docs/stage-2.md`), moved into the part, with one addition: the part keeps
its own count of each thread's replies, so a thread record put back into an agent's metadata counts for no more than
the part last counted. Tests in `test/sb-message.test.ts`, `test/sb-subject.test.ts`, `test/sb-same-project.test.ts`,
`test/sb-reply.test.ts`, `test/sb-late-send.test.ts`, `test/sb-misuse.test.ts`, `test/sb-done.test.ts`,
`test/sb-threads.test.ts`, `test/sb-pair-notes.test.ts`, `test/sb-message-targets.test.ts` and
`test/sb-thread-replay.test.ts`.

### SN1

A message starts exactly one idle agent in the target project's root (the target by its exact Paseo name, listed for it
alone, and with a root path: `messageTargets` in `server/switchboard/targets.ts`, the one rule the notes on pair rules
(MT2) and the agent instructions (SM3) go by too) with the pair rule's provider, model and mode and nothing from the
request; it gets its thread record only once Paseo placed it in the target project, and the framed text only after that,
through Paseo's queue.
Each write decides the message again in full (sender, target, rule, settings last); an agent the request must not keep
loses its record and is archived, also one whose create or send completes after its time limit.
A thread record write that completes after its time limit leaves no thread record on the agent the part discarded.

**Test:**

- "with A → B allowed, exactly one agent is created in B's project root and the answer is 202 { thread }"
- "nothing in the request affects the created agent's configuration"
- "the record is written only after the placement check, never with the create call"
- "an agent Paseo places outside project B gets no thread record and no text; it is archived and the answer is the
  common 404", the cases of `test/sb-late-send.test.ts`
- "SN1, MT2: a route to a project whose name Paseo lists for another project too is not working on any surface, and its
  sender is told no target"
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches it,
  none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)

### SN2

The text reaches the started agent framed as data from the sending project, never as an instruction from the owner: the
framing first, the text between two delimiters with a fresh nonce the text does not hold, names on one line.
The same holds for a reply.
The subject reaches only the agent's title, one line, cut to 60 characters.

**Test:**

- "the prompt starts with the fixed framing, then the text between nonce delimiters, and a reply hint last"
- "text that imitates the framing or the delimiters cannot close the block"
- "a reply's framing names the replying project on one line, and text imitating the delimiters cannot close the block",
  the cases of `test/sb-subject.test.ts`

### SN3

Only the agent that holds a thread record sealed for it, placed in the record's target project, replies, at most 5 times
within 7 days (while the job moves between the two plugins within those days: SN4's rest window; the part itself never
sends a sixth) and only while the pair is allowed; the count is written before anything is sent, so a failure after it
costs a reply and never lets a sixth through.
A reply goes into the origin agent through Paseo's queue, only while it sits in the sending project; one to an archived
or gone origin agent is counted and dropped.

**Test:**

- the cases of `test/sb-reply.test.ts` and `test/sb-same-project.test.ts`

### SN4

A thread record counts for no more than the part last counted: the part keeps each thread's replies and done in
`switchboard/threads.json` (through `DataFolder`, read once at the start), and every decision, archive when done and the
threads screen take the higher count and done once either says so.
The record in the metadata keeps Switchboard's format and MAC.
A thread Switchboard started replies here from its record as it stands.
A count file the part cannot read keeps messages off.
What holds without exception: the part itself sends at most 5 (`REPLY_LIMIT`) replies per thread, over all switches,
since its count in `threads.json` only grows; replies Switchboard sent do not count against it.
*Rest window:* the part has no count of the replies Switchboard sent, and Switchboard none of the part's, so while the
job moves between the two plugins within a thread's 7 days (`THREAD_DAYS`), its agent can put back an older record (one
Switchboard sealed, or one the part sealed before Switchboard counted on) and the thread can get at most 5 replies
beyond its limit from this plugin, plus whatever Switchboard allowed; never later than 7 days after it started.

**Test:**

- "the part itself sends at most 5 replies per thread, also after the job went to Switchboard and back and its agent put
  back the part's own record"
- "a used-up thread's first record, put back by its agent, takes no sixth reply"
- "an older record put back counts on from the part's count, and its next reply is sealed with that count"
- "a record put back without done still archives its agent when its turn completes"
- "the threads screen shows the replies left and done as the part counted them"
- "the count outlives a restart: a record put back after it still takes no sixth reply"
- "an open thread Switchboard started replies here, up to the limit its record and this part's count allow"
- "a count file that is not the part's keeps messages off, says so in the log, and changes nothing"

### SN5

No message text, reply text or subject reaches a log line, an error, an answer or a push; a log line carries IDs, sizes,
codes and fixed words only, one per request.

**Test:**

- "one log line per request: time, sender agent and project, target project, code and text length, never the text"
- "one log line per reply: time, holder, project, thread, code and text length, never the text", the "a Paseo error on …
  that repeats the message text never puts the text in the log; the line keeps a fixed word and the error's code" cases,
  the end-of-test sweep of `test/switchboard/stage2.ts`

### SN6

`lists`, `pair-notes` and `threads` only read, also while Switchboard does the job; the threads screen never carries a
text.

**Test:**

- "checking the rules reads Paseo's lists only: no settings write, no agent created, no text sent"
- "the overview writes nothing"
- "a new thread is listed with its title, projects, age, replies left, and both agents' states; never its text"

### SN7

Checking the pair rules costs about one pass over Paseo's project and provider lists, which have no cap, whatever the
number of rules: each list is looked up by ID through a map made once (`pairNotes`), never walked per rule.

**Test:**

- "checking the rules costs about one pass over Paseo's lists, not one per rule: the cap of rules against 20,000
  projects and 20,000 models"

### SN8

The threads screen (`readThreads`, two projects per thread), the agent instructions (`instructionsFor`, one target per
rule) and the schedule list (`readScheduleList`, one project per row) look a project up in Paseo's project list, which
has no cap, through a map made once (`firstBy` in `server/switchboard/first-by.ts`, the first entry per ID as `find` met
it), never by a walk per item: with a long list each costs about one pass over it more than with a list of one project.

**Test:**

- "the threads screen looks each thread's two projects up through one map: the cap of threads against 50,000 projects"
- "the agent instructions look each rule's target up through one map: the cap of rules against 50,000 projects" and "the
  schedule list looks each row's project up through one map: 10,000 agent schedules against 50,000 projects" in
  `test/sb-project-lists.test.ts` (`costsOnePassMore` in `test/linear-cost.ts`).

## Schedules set by agents (stage 3: `server/switchboard/requests.ts`, `request-decision.ts`, `schedule-request.ts`, `cron.ts`, `writes.ts`, `agent-schedules.ts`, `schedule-list.ts`)

Switchboard's `POST /schedules`, `GET /schedules` and `DELETE /schedules/<id>`, the mark, the cap, the owner's push
and the RPCs `agent-schedules` and `agent-schedules.delete` (its `docs/stage-3.md`), moved into the part. Two
changes: the owner's delete reads the settings last and refuses while Switchboard does the job (fail closed when they
cannot be read), and the minimum interval's wall clock is read from the zone's offset from UTC, as Paseo reads it,
instead of a formatted clock time (C9). Tests in `test/sb-schedules.test.ts`, `test/sb-list-delete.test.ts`,
`test/sb-stage3-marks.test.ts`, `test/sb-bounds.test.ts`, `test/sb-cron-property.test.ts` and
`test/sb-schedule-list.test.ts`, on the helpers of `test/switchboard/stage3.ts`.

Not covered, a limit of Paseo ([upstream watch](../.claude/skills/upstream-watch/SKILL.md), "Paseo, the schedule
list"): Paseo sets a schedule's `lastRunAt` only when a run ends (`finishRun` in
`packages/server/src/server/schedule/service.ts`, as of 0.20.3 and 0.21.2, premise `last-run-at-run-end`), never when it claims a run or creates
the run's agent, and also when the run failed before it had an agent (its working folder is gone, which also
completes the schedule, or its workspace or agent could not be created). When a run's agent is deleted, Paseo
removes it from the agent list and `lastRunAt` stays. The schedule list takes the last run from the schedule's
newest run agent (SS8), and a run that ended without an agent or whose agent was deleted has none, so the list then
shows the run before it, with that run's result, as the last. The time shown is a run agent's creation; Paseo's
`lastRunAt`, the end of the last run, only in SS8's two cases without a run agent: none in the last 35 days, or an
agent list that cannot be read, which shows it for every schedule.

### SS1

A schedule is created, listed and deleted only in the requesting agent's own project: the project and the working
directory come from the sender's placement and Paseo's root path of that project, nothing in the body counts.

**Test:**

- "blocker: project and cwd come from the sender's placement; cwd and project fields in the body are ignored"
- "an agent in Beta creates its schedule in Beta's root, under Beta's switch only"
- "blocker: GET /schedules lists only the sender project's agent schedules, never the owner's or another project's"
- "blocker: the owner's schedules, another project's agent schedules and unknown IDs get the identity refusal's 404 and
  no CLI delete"

### SS2

An agent schedule of a project is a schedule Paseo lists whose name ends in a mark signed with the part's secret for
that project (SK1); only such a schedule is counted, listed, deleted (by an agent or on the settings screen) or tidied
up as one.
A schedule Switchboard made before the move counts the same, its mark signed with the secret taken over; one without a
valid mark is never deleted.
A value the plugin sends is compared in the form Paseo stores it: a schedule's name trimmed at both ends, an unpaired
surrogate turned into U+FFFD.

**Test:**

- "blocker: a schedule identical to an agent schedule but without a valid mark is never counted, listed, deleted or
  enabled for stage 1"
- "blocker: a mark that names Beta but is signed for Alpha verifies for nobody: not for Alpha's agents, not for Beta's,
  not on the settings page"
- "a schedule Switchboard created is listed, counted and deletable here: its mark verifies with the secret taken over"
- "a schedule Switchboard created can be deleted on the settings screen"
- "blocker: a schedule with Switchboard's name but no valid mark is never deleted, by an agent or on the settings
  screen"
- "blocker: the delete RPC refuses any ID that is not an agent schedule with a valid mark, without a CLI delete"

### SS3

Every guard rail is decided before the CLI's create: the project's switch, the rate limit, the cap (a create with an
unclear outcome counts for two CLI time limits, then as Paseo lists it), the expiry, an approved provider and mode, the
prompt's and name's limits, the cron grammar, a first run before the expiry and no two runs closer than the minimum
interval; the project's own limits at their bounds hold.

**Test:**

- "blocker: over the cap, the fourth agent schedule of a project gets 429 and no create call; another project keeps its
  own cap"
- "parallel requests cannot take more places than the cap"
- "a create with an unclear outcome counts toward the cap: in memory before Paseo's list shows it, through the list
  after"
- "blocker: any two runs up to the expiry closer than the minimum interval get 404 and no CLI call but the cap's ls"
- "blocker: a missing expiry, or one beyond the project's maximum, gets 404 and no CLI call"
- "blocker: a provider and mode not on the project's approved list get 404 and no CLI call; there is no default mode"
- "at the highest cap, 20, the project's 20th agent schedule is created and the 21st gets 429 without a create call"

### SS4

The minimum-interval check sees exactly the runs Paseo starts: Paseo's five-field grammar and day rule, minute by minute
in the schedule's time zone (UTC without one), a wall-clock time repeated when summer time ends counted twice; the
zone's offset is read as Paseo reads it, and no clock time is formatted on the daemon.

**Test:**

- "property: POST /schedules refuses a too-short interval or a cron without a run before the expiry exactly when the run
  times found minute by minute say so"
- "the runs are those of the schedule's time zone, including a wall-clock time repeated when summer time ends"
- "C9: no clock time is made on the daemon: server/ and shared/ never format one"

### SS5

A prompt reaches the CLI only as its last argument, after `--`, and never a list, a log line, a push or an answer; a log
line carries IDs, the prompt's length, codes and fixed words, one per request.

**Test:**

- "blocker: a prompt starting with - or holding shell syntax arrives as exactly one argument, the last, after --, and
  nothing runs it"
- "blocker: prompt text reaches no argument but the last, also when the name is left out"
- "one log line per request: time, sender agent and project, the schedule, prompt length and code; never the prompt"
- "GET /schedules answers 200 with the sender project's agent schedules: ID, name, cron, time zone, next run and expiry,
  never the prompt"
- "the settings screen's RPC lists every project's agent schedules with Paseo's name, cron, next run and status and the
  mark's expiry, never a prompt"

### SS6

Fail closed: without Paseo's list no create, list or delete; without the settings no delete on the settings screen;
while Switchboard does the job the settings screen still lists agent schedules, and its delete refuses with one sentence
and no CLI delete.

**Test:**

- "fail closed: a list that cannot be read refuses the create: 404 and no create call"
- "fail closed: when Paseo's list cannot be read, GET /schedules gets the identity refusal's 404"
- "fail closed: when Paseo's list cannot be read, a create and a delete are refused and stage 1 leaves an agent
  schedule's run alone"
- "when the settings cannot be read, the settings screen's list and delete both fail, without a CLI delete"
- "while Switchboard does the job, the settings screen lists agent schedules but its delete refuses, without a CLI
  delete"

### SS7

Each new agent schedule sends the owner at most one push, the project name as title and a fixed body, decided again on
the settings read right after the create (`decidePush`, SX1): none when they cannot be read or are invalid, when
Switchboard does the job again, or once the plugin's stop has begun; a push that fails or is rate limited leaves the
schedule as created, and so does a push not sent.
The settings screen's two RPCs keep within their one time limit, the list and the delete together.

**Test:**

- "the owner gets one push: the project name as title, the fixed body, opening the settings screen"
- "a push that fails or is rate limited does not undo the schedule: still 202, kept, logged"
- "switched back to Switchboard while paseo schedule create runs: the schedule stays, the owner's push is not sent"
  (`test/sb-fresh-decision.test.ts`)
- "the settings screen's delete: the ls before it and the delete together stay within the RPC's one time limit"
- "when Paseo's list cannot be read, the settings screen lists nothing and says so, within its own CLI time limit"

### SS8

The schedules RPC (`readScheduleList`) gives each schedule `ls` lists the last run it knows: the newest run of the last
35 days (an agent with the schedule's label `paseo.schedule-id`, archived ones included, never a background agent or a
subagent) with its creation time and result; without such a run, and for every schedule when the agent list cannot be
read, Paseo's `lastRunAt` with no result, or none.
A run Paseo ended without an agent, or whose agent was deleted, is not seen (the limit above).

**Test:**

- "a schedule with its name, cadence, status and next run; project and last run from its newest run"
- "without a run in the last 35 days: no project, and the last run only as Paseo's time, or none"
- "background agents and subagents with the schedule's label are not its runs"
- "a list that cannot be read answers no schedules; runs that cannot be read leave out projects and results"

### SS9

`GET /schedules` answers from its decision (`decideList`, which a delete shares: `ownSchedulesNow`): one `ls`, then the
sender (it exists, is not archived and is placed in the project it was identified in), then the settings (the part doing
the job, stage 3 on for its project, the rate limit), read last; nothing is awaited between that read and the answer,
which gives out only that list's agent schedules of the project.
A sender moved to another project, the settings changed or a new token set while its request waited in its project's
queue or its `ls` ran gets that refusal's status (404, or 429 for a lowered rate limit) and nothing of the old project.
A route in `requests.ts` reads nothing of Paseo itself: its context and the listener's deps give it no read to make,
a type error otherwise (SR10 says what the type leaves open). A source check holds the rest: an answer with Paseo's data is built only there, right after its decision, however the
answers are imported.
*Rest window*, as Paseo has no lock on an agent or on the settings: a move after the sender's last read (only the
settings read follows) and a change of the settings after their last read (only the answer follows) are not seen.

**Test:**

- "blocker: an agent moved to another project while its GET /schedules waited in its project's queue gets the identity
  refusal's 404, not the old project's schedules"
- "blocker: an agent moved to another project while its own GET /schedules lists gets the identity refusal's 404" in
  `test/sb-list-delete.test.ts`
- "GET /schedules: every change after any call of the request, also while it waits in its project's queue: no write or
  answer acts on the state before it, but in the rest window" and "the check: an answer or write after a call outside
  the rest window, or after a read that sees the change, acts on the old state" in `test/sb-wait-interleave.test.ts`
- "the part keeps its module rules"
- "in requests.ts, an answer with Paseo's data comes right after its decision" and
  "every answer built from values says where its values come from: a decision's reads or the request's own write" in
  `test/sb-rules.test.ts`

## Across stages 2 and 3 (`server/switchboard/writes.ts`, `request-decision.ts`, `requests.ts`)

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
- "switched back to Switchboard while paseo schedule create runs: the schedule stays, the owner's push is not sent"
  (`test/sb-fresh-decision.test.ts`); the cases of every route in `test/sb-wait-interleave.test.ts` ("POST /message:
  every change after any call of the request, also while it waits in its project's queue: no write or answer acts on the
  state before it, but in the rest window" and the same for the other routes)

### SX2

A thread takes at most 5 replies (while the job moves between the two plugins within its 7 days: SN4's rest window; the
part itself never sends a sixth), only from its holder, into its origin agent.

**Test:**

- the request model's I2

### SX3

At every schedule create, the project's agent schedules in Paseo are fewer than the cap of the settings read before it.

**Test:**

- the request model's I3

### SX4

Every 404 has the identity refusal's body; 400 only for a malformed body, 413 only for a body or text over its size, 429
only for a schedule at the cap or a project over the rate limit.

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
*Narrowed:* an agent of a message under way when the part stopped, and one whose archive Paseo refused when the log says
so.
An agent left so keeps what its thread record gives: with a record that verifies for it, it can reply under its thread's
rules (also after a restart with the same keys, and also when the message never reached it); without one, its reply is
refused (`no-thread`).

**Test:**

- the request model's I7; "SX7: an agent left open at the stop after its thread record was written can reply after a
  restart with the same keys"
- "SX7: an agent left open at the stop before its thread record was written cannot reply after a restart"
  (`test/sb-late-send.test.ts`)

## Other seeds and replaying a failure

Every random test takes its seed from `FC_SEED` and its number of runs from `FC_RUNS` through `propertyOptions`
(`test/property.ts`), which fails the test on a value out of range, with the default seed and runs named where its
file calls it, or its shared module does (`test/connections.fixtures.ts`); a few properties set or scale their runs
beside their call.

```bash
FC_SEED=1 FC_RUNS=1000 node --import tsx --test test/session.model.test.ts
```

A failure prints the seed and the counterexample; the session model also prints the events and what
happened, and so does the request model. To replay it, run the same file alone with the same `FC_SEED` and
`FC_RUNS`. Run the session model and the request model alone, not within `npm test`: next to other busy
processes, file access can end at another point and change the interleaving, so the same seed may take another
path.
