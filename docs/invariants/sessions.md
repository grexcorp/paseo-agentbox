# Sessions

Code: `server/sessions.ts`, `server/plugin.ts`

Most of these are checked by the session model: random event sequences against the real plugin and two mock
Infisicals (`test/session-model.ts`, which also defines each check), in `test/session.model.test.ts`, test
"session model: S1, S2, S3, S4, S5-renew, S6 and S7 hold in full over random event sequences". The same file
holds fixed examples, the smallest cases found; each is listed below with the invariant it checks.

After the events have settled, every run goes on the same way: when the events stopped the plugin, S1-lost is
checked at the stop and the plugin starts anew on the same data folder, as after a restart; then one launch
per project, the leftover rounds and the renewal round; then a stop of its own. So S2-latest, S1-lost and
S5-renew are checked in runs with a stop too.

The model counts in how many runs each invariant had something to check: a session an operation had to end, a launch in
an untrusted workspace, an answer that got lost. The model's test fails when one falls below its least share
(`LEAST_SHARE`), so none holds only because the events never led to what it is about.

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
- "example: a stop that ran out of time ends the session a start still asks for afterwards"
- in `test/stop.test.ts`: "a stop whose read of the settings fails still revokes with the connection in use, logging in
  again", "a stop whose read of the settings says invalid still revokes with the connection in use, logging in again"

### S1-known

Sessions the plugin had before an operation began are revoked when it completes (unless another such operation was still
running when it began).

**Tests:**

- model
- `test/plugin.test.ts`: "a panel revoke waits for the project's revocation under way instead of asking again", "a stop
  does not wait for an earlier revocation that hangs and still revokes everything", "a connection change asks for itself
  instead of taking over an earlier revocation that hangs"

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
*Corrected for seed -1157612752:* the check took only a client the plugin retired as replaced, but a stop that cannot
read the settings in time retires none; the connection in use at the stop now counts as replaced when the next start
uses another one, judged by the settings at that start, not at the stop.

**Tests:**

- model
- "leftovers are revoked all, also more than Infisical lists at once, one whose revocation failed at first, and one whose
  list was refused" (`test/plugin.test.ts`)
- "example: a session request without an answer while leftovers are listed is looked for later"
- "example: a session request without an answer is looked for after a connection change"
- "example: a session request without an answer before a stop is looked for at the stop"
- "example: a session request without an answer at a stop that overtakes a connection change is not left to the next
  start"
- "example: a session request without an answer before a stop that cannot read the settings in its share may stay, and
  the log says so"
- "example: a session request without an answer at a stop that overtakes a connection change and cannot read the
  settings in its share may stay, and the log says so"
- "example: a session request without an answer at a stop that overtakes a connection change is not excused when the
  connection changes back before the next start"

### S1-over

A session is not revoked while every service it holds stayed assigned (`stillAssigned` in `shared/assignment.ts`) and
nothing else (an operation, another connection) ended it.
A stop also ends what a start still asks for after the stop's time ran out.
A service added, in the settings or to a whole bundle in Infisical, revokes nothing, also when it takes the host of a
service of another whole bundle: running agents keep their access until they change over (S11), and the next launch
gets it.
*Reopen Agents* for added services fetches a session with them first, also with those assigned while it is fetched: when
none can be fetched, no agent is reopened.
A launch waits for a session with what the settings added, and gets none while Infisical gives none; what a bundle
gained in Infisical holds up no launch, which goes on with the session there is.
Half the model's runs start with a session in use in each project, and its events also add one entry at a time.

**Tests:**

- model
- "example: services added in the settings and to a whole bundle in Infisical do not revoke a session"
- "example: a launch that runs out of time during its workspace lookup does not stop renewals"
- "example: an assignment changed and changed back does not revoke a session that fits"
- "example: a stop that ran out of time ends the session a start still asks for afterwards"
- "example: a stop that ended within its time is no excuse for a session asked for and revoked after it"
- `test/plugin.test.ts`: "S1-over: a service added to the assignment ends no running agent's access, and the next start
  gets it", "S1-over: a whole bundle added whose service takes a host from another bundle's ends no running agent's
  access", "S1-over: a service added to a bundle in Infisical ends no running agent's access, and a reopened agent gets
  it", "S1-over: no agent is reopened for added services while Infisical gives no session with them", "S1-over: no agent
  is reopened for added services that are more than a session holds", "S1-over: a service assigned while Reopen Agents
  fetches a session is in the one the agents get", "S1-over: no agent is reopened while Infisical gives no session with
  a service assigned meanwhile", "S1-over: Reopen Agents asks for no other session once no agent lacks a service any
  more", "S1-over: once a start got the services of a change, one a bundle gains later holds up no start", "S1-over: a
  service that leaves a bundle and comes back after a start got a change's services holds up no start"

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

Once everything has settled, a launch gets the connection and the variables of the settings as last saved, and a session
with every service assigned in them that was granted when the plugin took the last change of the project's assignment, or,
without a change since the session was asked for, at that moment. This holds also when the service was taken away and
granted again since. One that was not granted at that moment, alone or in a whole bundle, may come with a later launch.
The plugin takes a change in the project's turn, after a session being fetched; saves it reads as one are one change, and
none when the assignment is the same as before them.
Added in PR 2: S2 alone allows an older consistent snapshot.

**Tests:**

- model
- "example: a credential change during a connection change keeps the settings as saved"
- "example: a stop during a credential change"
- "example: an assignment saved while a connection change revokes reaches the launches waiting for it"
- "example: a service granted again only after the assignment changed may come with a later launch, alone or in a whole
  bundle"
- "example: a service granted when it was assigned comes with the next launch, granted since the session was asked for",
  "example: a service granted when it was assigned comes with the next launch, taken away and granted again since"
- "example: S2-latest reports a plugin that forgets a service granted when it was assigned, granted since the session was
  asked for", "example: S2-latest reports a plugin that forgets a service granted when it was assigned, taken away and
  granted again since"
- "example: a service switched off and on again before the plugin read the settings is no change of the assignment"
- "example: an assignment saved while a session is prepared counts from the project's turn after it"
- "example: a service list read only after a launch says nothing about that launch"
- `test/plugin.test.ts`: "S2-latest: a renewal under way while agents are reopened for a bundle's new service does not
  stand in for theirs"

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
An *Allow Sessions* that reports a record it can't read or write leaves the workspace blocked, also after a restart: the metadata of a workspace the running plugin lists lets go of the mark only once the record holds it, and the record lets go of it last.
A start while the record is being written without the workspace gets no session either.
One gap stays: when neither the record nor the metadata could be written as the workspace was made, only the running plugin knows of the block (its log says so), and a restart ends it.

**Tests:**

- model
- `test/plugin.test.ts`: "no workspace, history opens and untrusted workspaces get nothing", "hardening: an untrusted
  workspace stays blocked after a restart even when the metadata write failed", "review 2: an unreadable list of
  untrusted workspaces blocks sessions until it can be read", "a workspace whose allowing could not be written stays
  blocked, and allowing it again holds after a restart", "a workspace only its metadata marks untrusted stays blocked
  after a restart when its allowing could not be written", "a workspace only its metadata marks untrusted stays blocked
  after a restart when the plugin stops while its allowing can't be written", "a start gets no session while the
  workspace's allowing is being written, and none once that failed", "of two allowings of a workspace at once, one that
  says it worked allowed it, also when the other could not be written", "while the list of untrusted workspaces can't be read,
  allowing one says so and leaves its metadata as it is, marked or not; once it can be read, it works", "a workspace
  marked untrusted again while its allowing is written stays marked"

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
An RPC's error reaches the client only as an `RpcError` (`server/stop.ts`), whose text is a `LogText`, as a
`DeadlineError` by its fixed text, or as an error of Infisical by the text `infisicalFailure` gives it (`toError` took
the request's secrets out); anything else a handler throws answers the fixed text `RPC_FAILED`. What a hook handler or a
usage read throws reaches Paseo the same way (`PluginHost.addHook`, `PluginHost.registerUsageSource`), with
`HOOK_LAUNCH_FAILED` in place of `RPC_FAILED` for a launch hook. An error field of an
answer (the catalog's error, a session's last error, the proxy CA's error, a connection test step's detail) is a
`LogText` too (`errorText` in `server/stop.ts`): the answer schemas of `shared/rpc.ts` take nothing else from the
daemon's handler (typecheck).

**Tests:**

- model
- `test/plugin.test.ts`: "no token in logs, status or settings", "hardening: a login error that repeats the request
  does not carry the secret", "review 2: a long echoed secret does not leak in part"
- `test/log-text.test.ts`: "S6 against the builder: an Infisical error that repeats the login keeps neither the
  secret nor the client ID", "S6 against the builder: a long echoed secret does not reach the text in part"
- `test/connection-test.test.ts`: "connection test: nothing secret in the result or the log"
- `test/stop.test.ts`: "S6: an RPC whose handler throws an Infisical error carrying a secret answers its text without
  the secret", "S6: an RPC whose handler throws another error carrying a secret answers a fixed text and logs its
  class", "an RPC whose handler throws a DeadlineError answers that the time limit ran out", "an RPC that fails with an
  RpcError answers its text, made by the builders of server/log-text.ts", "an error field of an answer takes only a
  LogText: a string fails the typecheck, the app reads the same text", "an answer's error field shows the fixed text of
  the plugin's own errors: data folder, time limit, host lock", "S6: a hook handler that throws another error carrying a
  secret gives Paseo a fixed text and logs the hook and its code (agent.open.before)", "S6: a hook handler that throws
  another error carrying a secret gives Paseo a fixed text and logs the hook and its code (agent.turn.after)", "S6: a
  hook handler that throws at once, before it returns a promise, is filtered as one that rejects", "a hook handler's
  RpcError, PluginLateLaunchError and DeadlineError reach Paseo with their texts, logging nothing", "S6: a usage
  discover that throws another error carrying a secret gives Paseo a fixed text and logs the source and its code", "S6:
  a usage fetch that throws another error carrying a secret gives Paseo a fixed text and logs the source and its code",
  "a usage fetch that fails with an RpcError gives Paseo its text, logging nothing"
- `test/credentials.test.ts`: "a pair whose save was cut off between its two files is not used, and says so"

### S7

Once an assignment change or a catalog read has been applied and the project's turn ran, no active session of the
connection in use holds a service taken out of the assignment as last saved, with the catalog as the plugin last read
it, unless its revocation failed and the log says so.
Taken out is a service that no entry names any more, or whose host a service chosen by name took; one left out only for
a service of another whole bundle is still assigned (`stillAssigned`).
Checked after every settle.
The model also writes a project's entries another way with the same reach (single entries folded into a whole bundle, a
whole bundle written as its services), which keeps the session.
Added in the final review: nothing checked that these revocations happen.
What one connection's fetch found dropped is not shown for the next connection.

**Tests:**

- model
- "example: a session kept for entries written another way is revoked when a service leaves the bundle"
- `test/plugin.test.ts`: "final review: a session kept for entries written another way is revoked when a service leaves
  the bundle", "final review: an older session agents still use is checked against the assignment as it is now", "S7: a
  single service picked for the host of a bundle's service ends the sessions that hold that one"
- `test/assignment.properties.test.ts`: "S7: an added entry takes a service away only when it is a service chosen by
  name for the same host", "S7: what is switched off, or in no entry any more, is not assigned"

### S8

After a read of the Agent Vault settings that fails, the plugin reads them again every `SETTINGS_RETRY_MS` (10 s,
`server/apply-retries.ts`, the building block Messages (SL9) and the Claude accounts (C16) use too), with one log line
per outage, until it can, and applies them: neither starts without a session nor an assignment from before a change last
until the next saved change. An agent's start by itself reads nothing again.
Until then the settings applied last go on, as with an invalid document; after a daemon start there are none, so new
starts get no session.
That holds for each read a connection is made from, also the one after the old connection's sessions were revoked: the
client set aside there is never taken up again, also when the change is taken back.
The settings applied last going on does not cover that client: from the moment it is set aside (a connection change, or
credentials stored anew or deleted) it makes no session, whatever its access token still allows. Starts get none, or are
refused where the settings say so, until the new connection is in use. Settings that turn out invalid once they can
be read give none either, until they are valid: the ones applied last may name the Infisical just replaced.
Credentials stored anew or deleted set it aside, its sessions revoked first and the ones that could not be revoked
counted in the answer, whenever that changes a file the settings applied lead to: named directly, or through a link or a
mount of its folder, also while the stored file is missing or a link itself. A pair named by hard links keeps its files,
so a *Store* beside it revokes nothing. Paths that can't be followed for another reason than that nothing is there, or
not within `CREDENTIALS_LOOK_MS`, may lead to the stored files, so they count as ones that do: files on a mount that
stopped answering never hold up the change, nor the starts that wait for it.
Nor do they hold up the settings after a daemon start: its first read follows the paths in the settings only for a pair of
an earlier version (S9), or while the plugin can't read whether the stored pair is one, and then not past
`CREDENTIALS_LOOK_MS`.
A retry never undoes a saved change: a read of it that a change came after counts as one that failed, whichever of its
reads it is, and applies nothing. The stop ends the retries.
*Rest window:* a read that never answers is not ended by a time limit, so nothing is read again after it.

**Test:**

- In `test/settings-retry.test.ts`: "S8: after a start whose settings read failed, new starts get their session again
  once the settings can be read", "S8: a service taken away while the settings could not be read leaves the sessions once
  they can", "S8: a connection change whose read fails after the old sessions were revoked connects by a retry", "S8: a
  connection change taken back after its read failed connects anew, not with the client it set aside", "S8: after the
  stored credentials were deleted while the settings cannot be read, no start gets a session", "S8: after new credentials
  were stored while the settings cannot be read, starts wait for the new connection", "S8: after a connection change whose
  last read fails, no start gets a session of the client set aside", "S8: a retry whose read still answers from before a change does not
  undo that change, whichever of its reads it is", "S8, C16: while the settings reads go on failing, each document says it
  once in the log, and the stop ends the retries"
- In `test/credentials.test.ts`: "B278: a Store or a deletion over a pair the settings name through a link revokes its
  sessions, or says which it could not, as over one named directly", "B278: a Store over a pair the settings name
  through a link revokes its sessions also while the stored files are missing or links themselves, as over one named
  directly", "B278: a Store beside own files on a mount that is gone ends, revokes the sessions as it can't know whether
  they change, and starts go on with the stored pair", "B278: a stored pair
  beside own files on a mount that never answers is not taken back nor called unused, and starts go on", "B278: a daemon
  start while own files lie on a mount that never answers applies the settings, and a Store beside them and the starts go
  on", "B278: a Store beside a pair the settings name by hard links, which
  keep it, revokes nothing"

### S9

The pair stored in the app is sent only to the Infisical it was entered for (scheme, host and port), by no login and no
connection test to another, whatever a connected app writes into the settings; the refusal says to enter both again.
A login follows no redirect, so no pair goes to where the answer points; nor does the request for the proxy's CA.
A pair of an earlier version is bound once, by the first read of the settings after the update: to their address when they
use the pair, else, also when that read failed or whether they use it can't be known within `CREDENTIALS_LOOK_MS`, to none.
What that read decided holds for the whole run, also while it cannot be written; each later read tries to write it again.
Of a file of the user's own only content of the form of a client ID or client secret is sent, at most 1 KiB, and none
from a data folder of the plugin's, by whatever path, also one that changes meanwhile; a refusal does not repeat the content.
*Rest window:* an address that could not be written before the daemon restarted is decided anew by the next start.
The user's own files belong to no address known, so a pair in them goes to the one set
([Security](../security.md#client-id-and-secret)).

**Test:**

- In `test/credential-address.test.ts`: "the stored pair is not sent to an Infisical address set after it was entered, by
  no login and no test, and the app says to enter it again", "the stored pair goes on working where only the spelling of
  its address changed, and once the address is changed back", "a pair is stored for the address sent with it, before the
  settings name that address", "a pair stored by an earlier version is bound once, to the address set at the first start
  after the update", "a pair stored by an earlier version that the settings do not use at the update is bound to no
  address, also later", "a file named as the client ID or secret is sent only when its content has that form, and a
  refusal does not repeat it", "files of the user's own with a pair as Infisical hands it out work, also with spaces
  around it, in capitals and through a link", "files in the plugin's data folder are no files of the user's own, whatever
  path leads there", "the pair in another copy of a plugin data folder, as box mode's off moves aside, is no file of the
  user's own", "a folder put aside for a link while a file in it is read leads to nothing of the plugin's", "a
  folder that is a link only while the files in it are opened leads to nothing of the plugin's", "the stored
  pair named by another path to its files works at its own address and at no other, also one of an earlier version", "a
  pair of an earlier version whose address could not be written keeps the one of the first read, and a later settings
  change writes it", "a pair of an earlier version whose fingerprint file could not be read keeps the address of the first
  read of the settings", "a pair of an earlier version is bound to no address when the first read of the settings fails: a
  later one may be another's", "a connection test right after the update waits until the pair is bound", "the pair goes
  nowhere else when the Infisical it is for answers the login with a redirect (…)"
- In `test/proxy-ca.test.ts`: "a proxy that sends the request for its CA elsewhere hands out none"
- In `test/box-mode-setup-config.test.ts`: "setup config: a credential file named by a link into PASEO_HOME is named by
  its real path, not copied"

### S10

No start gets a session the proxy refuses, whoever ended it.
Before a start gets a session from before, the plugin asks the proxy whether it still accepts it
(`server/proxy-session.ts`, [Proxy](../infisical-api.md#proxy)), unless it asked within the last 10 seconds; it also asks
every 5 minutes about the session the next start would get and about each one an agent runs with.
A session the proxy refuses is dropped and revoked, and the start gets another. Only that refusal counts: with any other
answer, or none within 2 seconds, the session stays, so a proxy that is down holds no start up for longer.
Sessions refused one after another are each dropped. Only when the proxy refuses one that was fetched after a refusal
and that it never accepted does that one stay, for an hour, so no fetch follows another: the panel and the log say to check in Infisical which
Agent Vault project the proxy belongs to. Until the proxy accepts one, it is asked at every round of the upkeep.
*Rest window:* the proxy itself learns of a revocation within about a minute and accepts the session until then.

**Test:**

- In `test/rejected-sessions.test.ts`: "S10: a session the proxy refuses is dropped at the next start, which gets
  another, whoever ended it", "S10: a session the proxy refuses beside another from before does not stay in use: only one
  fetched after a refusal can say that new ones are refused too", "S10: a session the proxy has accepted is dropped at
  its next refusal, also one fetched after a refusal", "S10: while the proxy refuses new sessions too, it is
  asked at every round, and another is fetched an hour later", "S10: a proxy that says nothing holds a start up for at most two seconds, and the session
  stays", "S10: while the proxy refuses new sessions too, starts don't fetch one after another, and the panel says it",
  "S10: sessions agents run with are asked about every five minutes, also when nothing starts", "S10: what the proxy's
  answer to a CONNECT means: only its own refusal of the session counts as one"

### S11

An agent whose session ended gets another by itself once it rests (`server/agent-reopen.ts`), and so does one whose
session *Renew Session* replaced or lacks a service added since, in the settings or, once the list was read, to a whole
bundle in Infisical. For an added service a session with it is fetched first; while there is none, the agent keeps the
one it has. *Renew Session* reads the service list anew before it fetches; when either fails, nothing changes. After
*Revoke* in the panel nothing gives it access back but *Reopen Agents*, or the next start of its process; that also
holds for one whose session had ended before, and for a process whose start was still being prepared but had its session
already, or had begun and gets none. A start that still asks for its session at the press, while its workspace is read or
the proxy is asked about the session from before, counts as the next start: it gets a new one. So why a session
ended stays with the session itself, and each session and each start without one knows which presses came before it
(`byHand` in `server/sessions.ts`): no clean-up can lose either. Pressed while a session for agents is fetched, or before its turn comes, it
ends that one too, and no further one is fetched until a start or an agent needs it.
A start of the project that got no session is noted too: without services, before Agent Vault was connected, while it gave
none, or when its time was up before its project was known. Once the project has services that fit into a session, the agent
counts as one that needs a restart and gets its first session the same way, but not after *Revoke*. Nothing is ended for a
session while there is no proxy to send it to. A start in a workspace that is not trusted, or of no project, is not noted.
Each process of an agent counts with its own session (`ProjectState.agents` in `server/sessions.ts`): some providers start
others beside the main one, and one of them with a new session hides nothing.
An agent rests when nothing of its own runs, waits for an answer or comes next, and its workspace neither runs, needs
input nor failed: a chat's subagent that runs on shows only there. So one whose turn failed counts as at rest only once
someone has looked at it. A background agent never does, as its workspace says nothing of it: Paseo itself ends its
process after an hour without work, unless its setting `agents.idleRuntimeCleanup` is off. What cannot be read counts as working. The look comes a second after a session's end
or a turn's, and at every round of the upkeep.
Claude's process is ended, and Paseo starts another with the chat's next message (S13). Any other provider's chat Paseo
reloads: it does not start their process again. Claude's chats are not reloaded, also not by *Reopen Agents*, because a
reload reads the whole conversation anew ([Limits](../limits.md#paseos-reload)). For another Claude account Paseo reloads one in a few cases
(C18), for a session only one with a process from before the plugin was loaded, which nothing else reaches:
Once the plugin was loaded again, Paseo asks for a chat's variables before its next message, but keeps the process while
something runs in the background. Its session ended with the plugin's stop. The plugin has no connection to such a process.
Background work of a chat no process of which has asked for its variables since (S13) tells of it, as a new process has none
before it asks. So `OLDER_LOOK_MS` (20 s) after Paseo's question, also after one the plugin refused, it reads the chat's
state and Paseo's list of its background work, and again every 20 s for as long as something is there or a turn runs; so it
does when a turn of such a chat begins. What Paseo's daemon does for the chat (a heartbeat, a watch on a pull request)
outlives the process and does not count. While something is there the chat counts as one that needs a restart, if its project
has services assigned, and in a turn after it too, as that may start something else; it is then not also one that lacks a
service added since. A turn alone tells nothing: the process may be a new one whose box is still starting. Nothing ends the
process by itself, as Paseo reopens the chat with the first message after the background work, as Paseo 0.23.0 does (premise
`reopen-waits-for-background-work`); *Reopen Agents* reloads it.
Paseo also keeps a process for what is not in that list: a subagent that runs on, or because its provider says that it may
not end (for Claude a planned wakeup or a job of its session). With nothing else such a chat is not found.
Without a session to be had the agent stays as it is, and it is tried again after 5 minutes, or at the next look once
another session is there that serves it, whoever had it fetched (*Renew Session*, a start); a reload that failed is tried
again after 5 minutes too.
That also holds when a service is assigned or taken away while the session is fetched, as the agent's next start then
waits for another one.
*Rest windows:* a message sent in the moment the process ends fails and has to be sent again. A wakeup the chat planned
for itself ends with its process, as nothing the plugin can read tells of it; Paseo then shows that Claude stopped.

**Test:**

- In `test/rejected-sessions.test.ts`: "S11: an agent at rest whose session ended is opened again by itself, with the
  next session", "S11: an agent that started while its project had no services gets a session by itself once it has
  some", "S11: an agent that started before Agent Vault was connected gets a session by itself once it is", "S11: an
  agent whose services were all taken away and given back while it rested has access again", "S11: an agent that started
  while Infisical gave no session gets one by itself once it does", "S11: Revoke in the panel gives no agent access that
  ran without a session then", "S11: an agent without access is left alone while another start would get none either: no
  proxy to send a session to, or services that clash", "S11: an agent whose process got no session as its time was up
  before its project was known gets one by itself", "S11: an agent is never opened again while it or anything it started
  still works", "S11: after Revoke in the panel nothing gives agents their access back but someone's press", "S11:
  Revoke in the panel also holds for an agent whose session had ended before, by itself or by a change", "S11: Revoke in
  the panel also holds for a process whose start was still being prepared, whatever had ended its session before", "S11:
  Revoke in the panel also holds for a process that got no session before, as its time was up, and whose project was
  known only after the press", "S11: a process whose start still asks for its session at Revoke in the panel counts as
  the next start and gets a new one", "S11: a process whose session a change ended while its start was still being prepared gets
  another by itself, and the panel says why", "S11: the panel says that Revoke ended the session of a terminal whose
  start was still being prepared", "S11: an agent
  changes over while any of its processes has an ended session, whatever session another one got", "S11: without a
  session to be had no agent is opened again, and it is tried again five minutes later", "S11: a reload that fails, or
  changes nothing, is not repeated at every round", "S11: an agent whose session expired is opened again by itself",
  "S11: Renew in the panel fetches a new session; the old one goes on until its agents changed over", "S11: Renew in the
  panel reads the services anew first, so the new session has what a bundle just gained", "S11: an agent at rest gets a
  service added since by itself, one at work after its turn", "S11: an agent at rest gets by itself what a whole bundle
  gained in Infisical, once the list was read", "S11: an agent keeps the session it has while Infisical gives none with a
  service added since, and it is tried again five minutes later", "S11: a service added after Revoke in the panel gives
  no agent its access back", "S11: Revoke in the panel while a session with a service added since is fetched leaves the
  project without one until a start asks", "S11: once a session with what was added is there, whoever fetched it, no
  agent waits for the end of the five minutes", "S11: nor does an agent without access, once there is a session for it",
  "S11: a session that is there but can't be used, as there is no proxy, is not tried again before the five minutes end", "S11: a session for an added service whose turn comes only after Revoke in the
  panel is not fetched", "S11: a renewal of the session in use whose turn comes only after Revoke in the
  panel fetches none", "S11: an agent whose session still works keeps it while Infisical gives none with a service
  assigned meanwhile", "S11: an agent whose
  session still works keeps it while Infisical gives none without a service taken away meanwhile"
- In `test/agent-starts.test.ts`, with Paseo's own Claude client: "S11: at rest the chat's process is ended by itself,
  with no reload and no failure in the chat, and the next message starts one that works", "S11: a chat at work keeps its
  process; Reopen Agents ends it at once, and it is no reload either"
- In `test/rejected-sessions.test.ts`, with a stand-in for the process: "S11: a chat that goes on with its process from
  before the plugin was loaded again counts as one that needs a restart, until it has another", "S11: a chat no longer
  counts as one with an older process once nothing runs in its background: its next message opens it anew", "S11: no chat
  counts as one with an older process that nothing shows to have one, and it is looked at no more", "S11: a chat with an
  older process counts as one that needs a restart also when Paseo's question found no session (${onFailure})", "S11: a
  change of the services right after Paseo's question does not hide a chat with an older process, and without services none
  counts", "S11: Reopen Agents reloads a chat with an older process also before it is known as one", "S11: a chat no process
  of which has started yet is looked at once, and Reopen Agents leaves it to its first one", "S11: a chat known to have an
  older process counts no more once someone reloaded it, though it has not started again", "S11: a chat whose older process is
  at work stays known as one between two things in its background, also to Reopen Agents", "S11: a chat with an older process
  is not said to keep its access until it is reopened for a service added since", "S11: Reopen Agents interrupts no turn whose
  process is only starting: a new chat's, or one's that Paseo has just opened anew", "S11: a chat whose older process Paseo
  kept through a pause between two turns is found once that one starts something in the background", "S11: a look for an older
  process that was under way while the chat was opened again says nothing of it"

### S12

A start without a session carries nothing of an earlier one's: no proxy address with a token, no Git entry and no list of
services, neither from its request nor from the daemon's own environment (`withoutSession` in `server/env.ts`). A daemon
started from a terminal of the plugin's holds that terminal's session.

**Test:**

- "S12: a start without a session gets nothing of an earlier one's, neither from its request nor from the daemon"
  (`test/rejected-sessions.test.ts`)

### S13

Each start of an agent's process has the plugin's variables of that moment, never those its chat was opened with, also its
Claude account with the gateway route (C18).
Paseo runs `agent.open.before` when it opens a chat, keeps the answer, and starts the chat's process again later without
the hook: after its box was restarted, after a crash, for a changed option.
So the own starter asks the plugin at every start (`--ask`, step 2d in `server/own-starter.ts`) over a socket in the
plugin's data folder (`server/agent-starts.ts`), and takes the answer in place of the plugin's variables it was given. The
session goes through S10 first; with none assigned, no trace of one is left.
A ticket in the starter's environment names the agent. It never reaches the box, and closing or archiving the chat ends it.
It is made of the agent's ID with a key kept in the data folder (`starts.key`), so it stays the same when the plugin is
loaded again. Paseo then runs the open hook once more before the chat's next message, which makes the ticket known, also
when that run is refused: Paseo repeats it for no message after it, and what it could not decide the next start does. A new
ticket would have Paseo reload every chat, also without services, and refuse for good each start of a Claude chat whose
process has ended: such a chat Paseo never reloads by itself.
Refused, or without an answer, the process does not start, and the chat shows why. A start whose process is gone before its
answer changes nothing and says nothing, but for the line of a slow one below.
The agent's instructions are the same at every open (AI2), so `AGENTBOX_SERVICES` names the services the process has.
An agent's start ends within `AGENT_START_MS` (100 s) of its begin with a sentence that says why: Paseo gives up on the
message after two minutes, with an error that names no reason, while the start would go on. That holds up to the plugin's
answer: for the wait for a *Set Up Again* or *Restart* (OS2), which ends 20 s sooner so the box can still be started, for
`podman start`, the look at the box's network and the question to the plugin; no step begins past the end. A creation the
start waited for (OS7) comes on top, as it takes minutes and the message then still arrives. A terminal or command has no
such end.
The starter tells the plugin how long each of its steps took, also when it gives up or the box does not start or has no
network, and a start of more than `SLOW_START_MS` (10 s) has one log line with them, unless the plugin does not know the
chat or does not answer at all.
An open begins to serve the socket first and takes the agent on last, in one step with making its ticket: so an open that
takes all the time it has, and is not refused, gives the starter that ticket too. A plugin that stops while it begins to serve leaves the place to the next one.
Where the socket cannot be served, a chat keeps the variables of its open, the log says so, and S11 has Paseo reload it.

**Test:**

- In `test/agent-starts.test.ts`, with Paseo's own Claude client and the own starter: "S13: the process Paseo starts again
  after its end gets the project's session of that moment, never the revoked one", "S13: a later start has exactly
  today's variables: more services, or none and no trace of a session", "S13: after the plugin was loaded again a
  chat's next process starts as before, also when its last one had ended", "S13: a chat whose process had ended starts
  again after a refused first look since the plugin was loaded again", "S13: a start the plugin refuses, does not know
  or does not answer starts nothing, with a sentence that says so", "S13: a start that took long has one log line with what took how
  long, also one that gave up; one that did not has none", "S13: after Revoke in the panel a chat's process runs on
  without access, and the chat's next one gets a session", "S13: a chat whose open took all the time it has asks at its
  later starts as any other", "S13: a plugin that stops while it begins to serve the socket leaves the place to the next one", "S13: where the socket cannot be served, chats start with the
  session of their open, and a new one takes Paseo's reload"
- "S13: a start whose process is gone before its answer says nothing under the project, and holds no session"
  (`test/rejected-sessions.test.ts`)
- "S13: the plugin's answer replaces the plugin's own variables and no others, and each only in the form of the table",
  "S13: an agent's start ends with the reason before Paseo gives up on it, begins no step past its end and leaves room for
  the box's start after a swap; the wait for the box's creation comes on top",
  "S13: an agent's start whose time ends in the look at the network or in its question goes no further and says so, also
  when the timer fires just before the end", "S13: an agent's starter tells the plugin how long each of its steps took",
  "S13: the plugin hears how long an agent's start took also when the box does not start or has no network"
  (`test/own-starter.test.ts`)

### S14

A setting that names an address or a file of the host leads to nothing a connected app could not get without it, as every
connected app can change it. The plugin sends the stored client ID and secret to no address but the one they were entered
for, and of a file a setting names only content of one form or certificates. What goes to each place is told once, in a
table of its own ([Security](../security.md#settings-that-name-an-address-or-a-file)), with what Paseo itself gives an app.

**Test:**

- "S14: every setting of the host is told in docs/security.md with what goes to the address or file it names, or names
  neither" (`test/settings-places.tree.test.ts`)
- What goes to a place: S9 (Infisical and the files with the client ID and secret), B29 (the CA file), OS8 (the
  gateway's route), SL1 to SL9 (the listener); for `proxyUrl` and `gitUrls` "env: own names only, deterministic, git
  entries continue the count" (`test/units.test.ts`), "review: Git goes through the proxy only for hosts in the
  session" (`test/plugin.test.ts`) and "a Git address of a repository catches no other repository, account, port or
  host" (`test/git-addresses.test.ts`)

### S15

The status counts a project's agents that work (`working`) only as Paseo lists them, those in the background too, over
every page, in an order that nothing changes meanwhile (`openAgents` in `server/open-agents.ts`); it is asked for by
name (`countAgents`), as it takes a read of Paseo's agent list, within 5 s. A list that can't be read to its end is unknown (null), never none, and the rest of the status is there all the same.

**Test:**

- "S15: the status counts the project's agents that work, over every page of Paseo's list, and no resting, archived or
  other project's", "S15: the status asks Paseo for its agents only when asked to count them, and a list that can't be
  read is unknown, never none", "S15: an agent that does something between two pages of Paseo's list is counted all the
  same" (`test/working-agents.test.ts`)

### S16

What `infisical agent-vault connect` reads (the session token, the proxy's address, its CA and Infisical's address) is set
only for a start whose session holds an SSH service, and only all four together: without an address for it or without the
CA none is.
The address is that of an `http://` proxy URL, else the one set for SSH (`connectAddress` in `shared/settings.ts`).
Infisical's address is always among them: without it the CLI could send the token to another Infisical.
A later start keeps none of an earlier one's its request holds; of those the daemon itself holds, the token is emptied and
the other three, no secrets, stay.
Into a built-in box goes no variable of these names but the plugin's; elsewhere one of someone else's stays.

**Test:**

- "S16: a session with an SSH service gives what `infisical agent-vault connect` reads, Infisical's address among it",
  "S16: without an SSH service, an address or a CA none of connect's variables is set, nor left from an earlier start",
  "S16: the address for connect is the proxy's own when nothing stands before it, else the one set for SSH"
  (`test/units.test.ts`)
- "S16: a start gets connect's variables only when its session holds an SSH service"
  (`test/plugin.test.ts`)
- "S16: a built-in box gets no variable of connect's that is not the plugin's" (`test/launch-wrap.test.ts`)
- "S12: a start without a session gets nothing of an earlier one's, neither from its request nor from the daemon"
  (`test/rejected-sessions.test.ts`)

### S17

A terminal that was closed counts no more as one that started with a session that has ended, or before a service was added
(`OpenTerminals` in `server/open-terminals.ts`). Paseo tells the plugin of a terminal only before it starts, without its ID,
and its list names a workspace's terminals by ID, without their variables; so a terminal is told by what the list has more
than right before its start. The list is read before each terminal's start, beside the fetch of its session, and once
the status has a terminal to count, each time within `TERMINALS_MS` (1 s).
A list that can't be read or doesn't come changes nothing: every terminal counts as before, and a start goes on.
No terminal that may be open is ever left out. Where the lists leave open which of two starts a terminal belongs to, the
count may be too high until that one is closed too: one closed before any list had it, with another started within
`APPEARS_MS` (a minute) after it.

**Test:**

- "S17: a closed terminal counts no more as one whose session has ended; the open ones do until they are closed or
  dismissed", "S17: while Paseo's list of terminals can't be read or doesn't come, every terminal counts as before",
  "S17: a start of a terminal does not fail for a list Paseo can't give, and waits a second for it at most"
  (`test/rejected-sessions.test.ts`)
- "S17: no open terminal is ever left out of the count, whatever order starts, lists and closings come in", "S17: where
  each terminal was in a list before the next one started or it was closed, the count is exact"
  (`test/open-terminals.properties.test.ts`)
