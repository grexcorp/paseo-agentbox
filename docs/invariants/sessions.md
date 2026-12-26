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
A service added, in the settings or to a whole bundle in Infisical, revokes nothing, also when it takes the host of a
service of another whole bundle: running agents keep their access, and the next launch gets it.
*Reopen Agents* for added services fetches a session with them first: when none can be fetched, no agent is reopened.
A launch waits for a session with what the settings added, and gets none while Infisical gives none; what a bundle
gained in Infisical holds up no launch, which goes on with the session there is.
Half the model's runs start with a session in use in each project, and its events also add one entry at a time.

**Tests:**

- model
- "example: services added in the settings and to a whole bundle in Infisical do not revoke a session"
- "example: a launch that runs out of time during its workspace lookup does not stop renewals"
- "example: an assignment changed and changed back does not revoke a session that fits"
- `test/plugin.test.ts`: "S1-over: a service added to the assignment ends no running agent's access, and the next start
  gets it", "S1-over: a whole bundle added whose service takes a host from another bundle's ends no running agent's
  access", "S1-over: a service added to a bundle in Infisical ends no running agent's access, and a reopened agent gets
  it", "S1-over: no agent is reopened for added services while Infisical gives no session with them", "S1-over: no agent
  is reopened for added services that are more than a session holds", "S1-over: once a start got the services of a
  change, one a bundle gains later holds up no start", "S1-over: a service that leaves a bundle and comes back after a
  start got a change's services holds up no start"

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
with every service assigned in them (one granted in Infisical only since then, alone or in a whole bundle, may come with
a later launch).
Added in PR 2: S2 alone allows an older consistent snapshot.

**Tests:**

- model
- "example: a credential change during a connection change keeps the settings as saved"
- "example: a stop during a credential change"
- "example: an assignment saved while a connection change revokes reaches the launches waiting for it"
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

**Tests:**

- model
- `test/plugin.test.ts`: "no workspace, history opens and untrusted workspaces get nothing", "hardening: an untrusted
  workspace stays blocked after a restart even when the metadata write failed", "review 2: an unreadable list of
  untrusted workspaces blocks sessions until it can be read", "a workspace whose allowing could not be written stays
  blocked, and allowing it again holds after a restart", "a workspace marked untrusted again while its allowing is
  written stays marked"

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

### S9

The pair stored in the app is sent only to the Infisical it was entered for (scheme, host and port), by no login and no
connection test to another, whatever a connected app writes into the settings; the refusal says to enter both again.
A pair of an earlier version is bound once, by the first read of the settings after the update: to their address when they
use the pair, else, also when that read failed, to none.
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
  user's own", "a folder put aside for a link while a file in it is read leads to nothing of the plugin's", "the stored
  pair named by another path to its files works at its own address and at no other, also one of an earlier version", "a
  pair of an earlier version whose address could not be written keeps the one of the first read, and a later settings
  change writes it", "a pair of an earlier version is bound to no address when the first read of the settings fails: a
  later one may be another's", "a connection test right after the update waits until the pair is bound"
- In `test/box-mode-setup-config.test.ts`: "setup config: a credential file named by a link into PASEO_HOME is named by
  its real path, not copied"
