# Reference

## What it does

- **Catalog:** reads the services granted to the plugin's Infisical identity (kinds `http` and `mcp`), grouped
  by access bundle.
- **Per-project assignment:** per project, in the plugin settings and in the workspace panel, you switch on
  whole access bundles or open a bundle and pick single services. A whole bundle follows the bundle in
  Infisical: a service added to it later reaches the project's next session without a change in Paseo. Each
  bundle card shows how much of it is assigned, also when it is closed: in words (*2 of 5*) and as a bar along
  its top edge that fills from the left, completely for a whole bundle. Every project in
  the list shows a one-line summary. Switching off a single service of a whole bundle keeps the rest
  of that bundle as single services. Assignments are stored per Paseo project (also for projects without
  Git). Projects without their own list use the host defaults, which are empty out of the box.
- **Session at launch:** before an agent opens, a terminal starts or a `paseo.json` setup/teardown command
  runs, the plugin fetches a session for the project's services and passes it as environment variables.
- **Reuse and renewal:** one session per project is reused. When less than half of its lifetime is left, a new
  one is fetched in the background for the following launches; the old one stays valid until it expires. While a session is reused, launches
  get exactly the same variables, so a plugin reload does not reopen agents for nothing.
- **Revocation:** when a project's assignment changes (in the settings or the panel), from the panel's
  *Revoke*, when the plugin stops, and at start for sessions an earlier run of this host left behind (for example after the daemon was killed).
  A session that holds a service the assignment no longer reaches, such as one taken out of a whole bundle in
  Infisical, is revoked once the plugin has read the service list again. *Revoke* waits for the project's own
  session requests under way and does not hold up launches of other projects; a stop and a change of the
  connection or the credentials wait for every launch under way. Either way, sessions those launches fetch are
  revoked too. When credentials are replaced or deleted while Infisical cannot be reached, the app says how many
  sessions stay valid.
- **Running agents:** variables only apply at launch. After a change or expiry, running agents and terminals
  of the project lose access within about a minute. The panel then shows *Restart needed* with a button that
  reopens the project's agents (this interrupts a running step). Reopen terminals yourself.
- **Display:** a badge on the workspace row with the number of assigned bundles and single services (read from the saved
  settings only), and session state, errors and services that are no longer granted in the panel.
- **Connections:** a *Connections* tab that shows what each project uses (box, Claude account, Agent Vault
  services) and its routes, as a list sorted by project, by account, by service or by route, or as a map, and
  changes a project's routes in its sheet *Change…* ([The Connections tab](#the-connections-tab)).
- **Boxes:** an optional *Boxes* tab with each project's box and the boxes no project uses, read from a program
  the daemon's environment names, and buttons that create, set up again, stop, start and delete boxes with the
  same program ([The Boxes tab](#the-boxes-tab)). See [Setup](setup.md#box-overview-optional).

Paseo gives up on a call to the plugin after 30 seconds, and calls the plugin's handlers of one event (an agent's
turn ending, for the Claude accounts and the scheduled runs) one after another within that time. The plugin answers
every call within 25 seconds: a call from the app whose work takes longer answers *The plugin did not answer in
time* while the work goes on, and each of its handlers of an event has a share of that time, so a slow one does not
keep Paseo from calling the next (the scheduled runs' handler of a turn ending has 20 seconds). A start of an agent,
a terminal or a setup command that the plugin cannot decide within its 15 seconds (for an agent, 4 more for the
Switchboard part, which waits at most 2 of them for the agent instructions) fails, whatever *When no session can be
fetched* says: it never starts without the services it should get. Paseo then shows *Plugin agentbox <hook>
failed:* and the plugin's sentence that it took too long to get the start ready and held it back, to start it
again (`PluginLateLaunchError` in `server/stop.ts`). A start the plugin fails to get ready for another reason that
has no sentence of its own shows that it could not get the start ready and held it back, to start it again and to
look at the plugin log, which names the cause (`HOOK_LAUNCH_FAILED`).

It does not create or change services, bundles or credentials in Infisical. Its identity only needs the
project role *Member*.

## Settings

| Setting | Meaning |
|---|---|
| Infisical URL | `https://app.infisical.com` (default), `https://eu.infisical.com`, or your own instance. Plain `http://` only for `localhost`, since the login sends the client secret. |
| Agent Vault project ID | *Settings → General → Project ID* in the Agent Vault project |
| Access | Client ID and secret of the identity, stored as files (see [Files the plugin keeps](#files-the-plugin-keeps)) |
| Proxy URL | Scheme, host and port. Infisical documents `http://<host>:17323`; `https://` needs TLS in front of the proxy. Without TLS the token crosses the network in clear text, so use plain HTTP only in a private network. |
| Git addresses | Address prefixes Git should reach through the proxy, separated by commas, such as `https://github.com/acme/`. Needs Git 2.31 or later inside the agents' environment. |
| Session lifetime | Hours, default 24 |
| When no session can be fetched | *Start without services* (default; no access is the safe state, the panel shows the error) or *Refuse the start* |
| Also set as general proxy | Off by default; see below |
| Project name in Infisical | Writes the Paseo project name into the session label and metadata |
| Defaults for new projects | Bundles and services for projects without their own list; empty by default |
| Advanced: client ID file, client secret file | Files you manage instead of the *Machine identity* form; `$CREDENTIALS_DIRECTORY` works |
| Advanced: proxy CA file | The CA path **as agents see it**; empty fetches it from the proxy |

The Claude accounts have a settings document of their own (`claude-accounts`), described in
[Claude accounts](claude-accounts.md). The *Boxes* tab's own groups have one too (`box-groups`, see
[The Boxes tab](#the-boxes-tab)). The settings open on an *Overview* tab with the state of both parts.

![Settings, Overview tab: one tile each for sessions, Claude accounts and automatic switching](../assets/screenshot-overview.png)

Two things there are laid out by Paseo, not by the plugin. A pill inside one of Paseo's own settings rows
(`SettingsRow`, such as the *Error* pill when the Claude account settings cannot be read) stands where Paseo puts it,
also on a phone: the plugin moves a pill under its line's text on a phone only in its own rows, tiles, *More* lines
and Claude account cards. And the project picker on the *Claude accounts* tab (`SettingsSelect`) takes plain text
only, so it shows no account mark beside an account's name.

The settings document is plain JSON on the daemon and is sent to every connected client. It holds paths and
choices, never a secret.

At most 1000 projects can have their own list of services, and at most 1000 their own Claude account
(`MAX_PROJECTS` in `shared/settings.ts`). A change that would give one more project its own list or account
changes nothing and says so in one sentence; changing or removing a project's own list or account works at the
limit too. A project removed from Paseo still counts: take its list out under *Removed projects*; its own
account goes when you remove that account.
A settings document past the limit (written by hand or by another program) does not match the schema and is
refused before any project is read. The plugin then treats it like any document it cannot read: the daemon logs
that the document is invalid and keeps the settings it applied last (after a daemon start there are none, so
agents start without a session and without an account), and the settings screen says the settings cannot be
read and offers *Reload* and *Reset*. When reading the settings failed instead (they may be fine), it offers only
*Reload*; a reset is made only while the document does not match, so one read again meanwhile is not reset. The
Claude accounts screen does the same with its document.

## What a launch gets

| Variable | Content |
|---|---|
| `AGENT_VAULT_PROXY` | The proxy URL with `x-agent-vault:<token>@` in it |
| `INFISICAL_AGENT_VAULT_URL` | The same, under the name Infisical's own agent skill expects |
| `AGENT_VAULT_CA_FILE` | The proxy CA: the path under *Advanced*, else the file fetched from the proxy |
| `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n`, `GIT_CONFIG_VALUE_n` | Per Git address whose host a service in the session covers: `http.<address>.proxy`, `http.<address>.sslCAInfo` and `http.<address>.proxyAuthMethod=basic`. Numbering continues after an existing `GIT_CONFIG_COUNT`, so entries set by others stay intact. |
| `HTTPS_PROXY`, `HTTP_PROXY`, `https_proxy`, `http_proxy`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `GIT_SSL_CAINFO` | Only with *Also set as general proxy* |

Git picks the proxy by the longest matching address prefix, so only the configured addresses go through the
proxy; everything else connects directly. A configured address is left out for projects whose session has no
service for its host, because the proxy would refuse it. Leave *general proxy* off unless the proxy lets all traffic through:
if it only lets service hosts through, agents can no longer reach their own model.

Other variables of the launch are kept. Plugins run in the order of their IDs and plugins after this one see
the token.

No session is added to:

- agents opened without a workspace (Paseo's internal helpers),
- history-only opens,
- workspaces Paseo marks as untrusted (change requests from forks). The plugin remembers the mark in the
  workspace's metadata and in its own `untrusted.json`, because Paseo reports it only when the workspace is
  created. A fork workspace created while the plugin was not running is therefore not marked. After you checked
  the code, *Allow Sessions* in the panel lifts the mark. While `untrusted.json` exists but cannot be read, no
  workspace gets a session.

## Files the plugin keeps

Paseo has no data folder for plugins, so the plugin uses `$PASEO_HOME/plugin-data/agentbox`
(`~/.paseo/plugin-data/agentbox` by default). The folder is readable only by the daemon user (mode 700).
Paseo does not remove it when you uninstall the plugin.

- `credentials/client-id` and `credentials/client-secret` (mode 600): written when you store the credentials
  under *Machine identity*. They reach the daemon in a plugin call of their own, never in the settings document, and are
  never sent back; the app shows only when they were stored. Paseo does not log the content of plugin calls.
- `credentials/fingerprint` (mode 600): a SHA-256 hash of the stored pair, so a pair whose save was cut off
  between the two files is refused rather than used.
- `proxy-ca.pem` and `proxy-ca.json`: the CA fetched from the proxy and its fingerprint.
- `box-image/Containerfile`: the box image's Containerfile, written by a build in built-in mode
  ([Setup](setup.md#built-in-boxes-no-box-command)).
- `box-image/own/Containerfile`: a copy of the own Containerfile (`AGENTBOX_BOX_CONTAINERFILE`), written by a build
  that builds it ([Setup](setup.md#built-in-boxes-own-containerfile-and-agent-rules)).
- `boxes/<name>/box.json` (mode 600) and `boxes/<name>/home/`: a built-in box's record (its preview port and its
  project folder, none for the shared box `none`) and its home, which belongs to the box's user (invariant B29). In box mode the home lies in the
  box homes' folder instead ([Setup](setup.md#box-mode-built-in-boxes)).
- `boxes/<name>/sessions/<pid>` and `boxes/<name>/job`: the box's lock, one file per session the own starter holds
  and one while *Set Up Again*, *Stop* or *Delete* runs, each with its process's pid and start time (invariant B32).
- `boxes/<name>/creating`: the daemon's pid and start time while the box is being created, `missing` after a
  creation that failed or a *Delete Box* without data; a start waits for it or creates the box again (invariant B33).
- `own-starter.mjs` (mode 600): the own starter of built-in boxes, written anew before each start
  ([Setup](setup.md#built-in-boxes-no-box-command)).
- `untrusted.json`: the workspaces marked as untrusted (see [What a launch gets](#what-a-launch-gets)).
- `claude-accounts.json`: the last usage checks of each Claude account (shares, reset times, error kinds), the
  agents moved to another account and the switch log; no text and no token (see
  [Claude accounts](claude-accounts.md#what-is-kept)).
- `claude-waiting.json`: the agents waiting for a Claude account with room (agent ID, project, account, since
  when, model); no text.
- `claude-model-checks.json`: the usage checks made with the models agents use, per Claude account and model
  (shares, reset times, error kinds); no text and no token.
- `switchboard/secret` (mode 600, in a folder of mode 700): 32 random bytes, created on the first start; the key
  for the badges, thread records and schedule marks of the Switchboard part. Never logged, shown or sent.
- `switchboard/token-sha256` (mode 600): the SHA-256 hash of the Switchboard part's service token, once one is set;
  never the token.
- `switchboard/fingerprint` (mode 600): a SHA-256 hash of the secret and the token hash, so a set whose change was
  cut off between its files is refused rather than used. A link, a file or folder of another user, one other users
  can open and a value that is not 64 hex digits are refused too.
- `switchboard/threads.json` (mode 600): the Switchboard part's own count of each thread's replies and whether it is
  done, so a thread record an agent puts back counts for no more than the part last counted; no text. While it
  cannot be read, messages stay off (invariant SN4).

  Keys that do not belong together are refused at every start: the log says "the stored keys do not belong
  together", and messages and schedules set by agents stay off until the keys are made anew; while the job is
  this plugin's and a listen address and port are set, scheduled runs are not tidied up either. To fix it, delete the
  `switchboard/` folder; the next start makes a new secret. Badges,
  thread records and the marks of schedules set by agents made with the old secret then no longer verify, and a
  service token set before has to be set again.

**Who can read the credentials.** The files belong to the daemon user. Every process of that user can read them,
and that includes every agent Paseo starts as that user. So storing the credentials here only protects them from
other users of the host. If agents must not reach them, run agents as another user or in containers, or keep the
credentials outside the daemon user's reach, such as with systemd `LoadCredential=`:

```ini
[Service]
LoadCredential=agentbox-client-id:/etc/paseo/agentbox-client-id
LoadCredential=agentbox-client-secret:/etc/paseo/agentbox-client-secret
```

Then name `$CREDENTIALS_DIRECTORY/agentbox-client-id` and `$CREDENTIALS_DIRECTORY/agentbox-client-secret`
under *Advanced* in the plugin's settings. While these paths are set, the *Machine identity* form stores nothing.

If the daemon later runs as another user, it cannot read the old files, and the plugin refuses a folder that
belongs to another user rather than writing into it. The app cannot fix that: give the folder to the daemon user
(`chown -R`) or delete it by hand, then store the credentials again.

**The proxy CA.** With the CA path under *Advanced* left empty, the plugin fetches the CA from
`<proxy>/_agent-vault/ca` at start, after a change and every six hours, and passes the stored file as
`AGENT_VAULT_CA_FILE`. The settings show its fingerprint and expiry. When the proxy hands out a different CA, the
file is replaced under the same path and the settings show a notice until you dismiss it; if nobody renewed the
proxy's certificate, check the proxy. Over an `http://` proxy URL the CA can be swapped in transit, like the
session token. Agents in a container or under another user cannot read the plugin's folder: download the CA
from *Proxies → Certificate Authority* in Infisical, put it where the agents see it, and enter that path under
*Advanced*. A path set there is used as is and nothing is fetched.

## Sessions in Infisical

Each session carries the label `paseo <project name>` and the metadata `app=paseo`, `paseo-host=<host id>`,
`paseo-project=<Paseo project id>` and, unless switched off, `paseo-project-name`. Label and metadata stay in
Infisical's logs. The host ID (machine name plus a hash of the Paseo home) lets several daemons share one
identity: at start each one revokes only its own leftovers. If Infisical cannot be reached then, the plugin
tries again every five minutes. A session request that gets no clear answer may still have created a session;
the plugin looks for it a few minutes later, also after a change of the connection or the credentials: the
previous connection then looks with the access token it has. If that token is no longer accepted, the log says
that sessions of the previous connection may stay active until they expire. A revocation the previous
connection can no longer make is left to the check of the connection in use, which finds the session when it
uses the same Infisical, project and identity; the log says so once.

Revocation reaches the proxy within its poll interval (60 seconds by default). Revoking at stop is best
effort: Paseo terminates a stopping plugin after two seconds. At stop the plugin also looks for sessions a
request without an answer may have left. When it cannot look, the log says so, and the next start's check
revokes what is left. That is why the plugin also cleans up at start. When the stop runs out of its time (a
launch under way holds it up), its report does not wait for the settings to learn which connection the next
start uses: the log says that what is left, and a session the launch still gets, may stay active until it
expires, though the next start's check still finds it when that start uses the same connection. Once the launch
ends, the stop still revokes, with a short read of the settings and a time of its own. A change of the
connection or the credentials the stop came before is applied only by the next start, whose check cannot see
the sessions of the identity before; the log then says that they may stay active until they expire. The log
says the same when the stop cannot read the settings within a small share of its time, or before its time is
up: it does not wait for them, and revokes with the connection in use in the rest of its time, or in a time of
its own once that is up. Once the plugin stops, every
call from the app answers *The plugin stopped*; a call made before ends before the stop does. From the moment the
stop begins, the plugin makes no call that changes anything in Paseo (workspace metadata or archive; an agent's
create, reload, messages, metadata or archive; notifications), also not for work under way then: such a call fails
with *The plugin stopped*. Paseo's CLI, through which the plugin creates, lists and deletes schedules, no longer
starts then, and a run of it under way is ended, so no schedule is created or deleted after that moment. Work under way still writes its files until the stop is over; from then on the plugin
writes or deletes no file (credentials, CA, untrusted workspaces, Claude account checks, the Switchboard part's
keys).

Sessions and the Infisical access token live only in the plugin's memory; tokens and the client secret are never
logged or shown, and the panel shows only "valid until". The connection test's session carries the label
`paseo connection test` and the metadata `paseo-probe`, lives one minute and is revoked right away.

## The Boxes tab

The top line counts the boxes (running, stopped, and not working when the program reports a box as `dead`), says
when the list was read, with *Refresh* (a quiet button) right after it; the groups button (*New Group…*, then
*Edit Groups…*) and *New Box…* stand at the line's end. Then, without [own groups](#own-groups), two sections:
*Projects*, every project of the host, and *Other boxes*, the boxes no project's folder names (the box `none` as
*Shared box*, used by projects without a box of their own).

The tab's text follows Paseo's Interface size (Settings > Appearance), as the other tabs of the plugin do: its
buttons, marks, icons, the dialogs' text fields and the title's least width grow with it, its paddings and gaps stay.
Paseo before 0.21 gives no size, and the plugin draws its text at Paseo's default (14 px).
Some parts that open and close, and the [Connections map](#the-map)'s highlight, move softly (a quarter of a second); which
places move is invariant L11 ([docs/invariants.md](invariants.md)). With the system's Reduce Motion on, they change at
once.

Each row shows the project's name after its [icon](#project-icons) (a box no project's folder names shows the box's
name, after an empty space of the icon's size, so the names line up), the box's state in a word (*Running*, *Stopped*, *Not
working*, or what a job under way does, such as *Stopping…*), *Preview* while the box runs and has a preview
address, and one main button: *Start*, *Stop*, or *Create Box* for a project whose folder name is a box name
without a box. A project whose folder name is no box name, or shared with another project, has no button and
says why. *More* (*Less* while open) opens the details in place, one fact per line (project folder, box name, role,
version, preview address, the state as the program reported it, the project's Agent Vault services, and its Claude
account with its mark, how the project gets it and its pill), and *Set Up Again…* and *Delete Box…*, each behind a
dialog. The shared box is never offered for deletion. The delete dialog's option
*Also delete files and chats* is the only way to `rm NAME --data`; with it on, *Delete Box, Files and Chats* stays
disabled until the box name is typed exactly (case counts, no spaces trimmed). *New Box…* checks the name while it is typed,
with the same pattern as the daemon, refuses `none` and names already listed, and says which project will use
the box.

For a box (not the shared box), *More* also offers *Profile*: *Standard* and the profiles the box command lists,
with a line about the one the box has (*Standard*: "The usual setup."). A profile the box has but the list no
longer offers shows as its name with "Not offered any more.", so the select always shows the box's real profile.
Behind *Advanced* (closed at first, per row) is *Memory*: 4 GB, 6 GB (Standard), 8 GB or 10 GB. Choosing another
value asks first, like *Set Up Again* (*Change the profile of “NAME”?*, *Change Profile*; *Change the memory of
“NAME”?*, *Change Memory*), since the box is set up again: files and chats stay, programs installed inside the box
are removed. *Cancel* changes nothing; the select keeps showing the box's value until the list shows the change.
Standard (and 6 GB) is sent as null, so the box command gets `-`. A box with a role shows both disabled with
their values and "Set by your admin."; roles are never chosen in the app. While a job runs on the box, or was
just sent, both are disabled. The block is missing when the box command gave no profile list (`profiles` null,
for example an older box command), for the shared box and for a project without a box. A change that ends
*in use* says so as after *Set Up Again*; a refusal or failure says *Couldn't change the profile of “NAME”*
(or the memory).

An action answers at once; the row then shows the job under way until a list read that began after the job
ended, so the state never jumps back. While a job runs, or was just sent, the tab reads the list every 2
seconds, else every minute. How a job ended shows as one sentence under its row until it is closed or the box's
next job replaces it: *in use* (a chat or terminal is open in the box), a refusal, or a failure with its fixed
reason behind *Details*; after *New Box*, a box no project uses yet says what to do next. A call the daemon
refuses (the box busy, too many boxes changing at once, no box command) says so in one sentence on the row. A
call made while the plugin stops is rejected before it reaches the box actions; the row then says that it did
not work, with the error ("The plugin stopped") behind *Details*.

### Plain text

A box's role, a profile's title and text ([setup](setup.md#profiles)) and a group's name are plain text: their
characters are counted as code points (an emoji of one code point is one character; one made of several, such as
a flag, counts each), and they take no control or format characters (tabs, line breaks, zero-width and direction
marks, the Unicode line and paragraph separators) and no half of a surrogate pair alone, which is no text.

### Own groups

Groups sort the list into sections, like folders: a row is in one group at most, and nothing else changes,
neither the box nor what an action sends. Next to *New Box…* the tab offers *New Group…*, and *Edit Groups…*
once there are groups. With groups, each group is a section with its name and count, in the order the groups
were made, and the rows in no group follow under *Other*; an empty group says how to fill it. Each section can
be folded away with its heading; which ones are folded is kept on this device only (in the plugin's device
settings, per host), not shared with other apps. *Edit Groups…* renames groups (saved with *Done*, dropped with *Cancel*; two groups can swap names), deletes one
(its rows go to *Other*) and adds one. *Move to Group…* under a row's *More* (*Group: NAME…* once it has one)
moves the row to a group, to none, or to a new group named there. Each keeps what was typed until the groups are
saved: *Add* empties its field and *Done* and *Move* close their dialog only then, and the dialog's buttons and
fields (but *Cancel*) stay disabled while the write runs; when the write fails, a toast says so and the input stays.

A row's place is kept by its key: `box:NAME` for a row with a box name (a project whose folder name is a box
name no other project has, or a box no project uses, the shared box too), so a box deleted and made again keeps
its group, and a project and its box are one row; `project:ID` for a project without one, or whose box is ambiguous. A group name is 1 to
40 characters of [plain text](#plain-text), trimmed, and unique ignoring case.

The groups are a host settings document of their own, `box-groups`, which older plugin versions neither read
nor rewrite: `{ "groups": [{ "id", "name" }], "memberOf": { "<key>": "<group id>" } }`, at most 50 groups and
1000 memberships. A membership whose row is gone is kept, since the box may come back, and counts against the
limit; one to a group that is gone is ignored. Like every settings document it is sent to every connected app;
it holds names only. A document that does not match (for example one a newer plugin version wrote) shows as no
groups, with one notice; its *Clear Groups…* asks once and then starts again with no groups (the boxes do not
change). The dialog closes once the groups are cleared, or by itself when they can be read again meanwhile, and
nothing is cleared then. When reading the groups failed (they may be fine), the notice offers *Reload* instead,
never a clear.

## Calls of the Boxes tab

- `agentbox.boxes`, no input: the box list (`available`, `boxes`, `skipped`, `checkedAt`), read anew for each
  call; a box has `name`, `state`, `imageCurrent`, `preview`, `role`, `profile` (a profile name, or null for
  Standard) and `memory` (`4g`, `8g`, `10g`, or null for Standard); `profiles`: the profiles a box can be given
  besides Standard, read with the list, each `{ name, title, about }`, at most 50, or null when there is no list or
  the profile list failed (then the tab offers no profile or memory change); and `jobs`: the box actions under way and those that ended in the last 10 minutes, one per box (the
  latest), at most 50 finished ones (the oldest are dropped first). A job has `action`, `name`, `data`, `state`
  (`running`, `done`, `inUse`, `refused` or `failed`), `reason` (for `failed` only: `bad arguments`, `unexpected exit code`, `timed out`, `ended by a signal`,
  `could not start`, `too much output` or `stopped with the plugin`), `startedAt` and `endedAt`.
- `agentbox.boxes.action`, input `{ action, name, data? }`, `{ action: "profile", name, profile }` or
  `{ action: "memory", name, memory }`, and no other key: `action` is `new`, `renew`, `stop`, `start`, `rm`,
  `profile` or `memory`, `name` a box name, `data` (only with `rm`, which alone takes `true`) also deletes the box's
  files and chats; `profile` (required with `profile`, refused with any other action) is a profile name or null for
  Standard; `memory` (required with `memory`, refused with any other action) is `4g`, `6g`, `8g`, `10g` or null for
  Standard. `rm`, `profile` and `memory` of `none` are refused. It starts a job and answers at once, since Paseo gives up on a plugin call after 30 seconds: `{ ok: true }`
  or `{ ok: false, reason }` with `unavailable` (no box command on this host), `invalid` (a request the plugin
  does not run, such as `rm none`), `busy` (the box has a job under way), `full` (4 jobs run, for other boxes) or
  `stopping`. `stopping` is a defensive answer the call does not give in practice: once the plugin's stop has
  begun, the plugin rejects every call with the error "The plugin stopped" before its handler runs.

What the box command is called with, and what its exit codes mean, is in [Setup](setup.md#actions).

## The Connections tab

The tab reads Paseo's project list (each project's icon is drawn by Paseo's `ProjectIcon`, which loads it
through Paseo's own cache as for its sidebar: Paseo's read, not a call of the plugin), the box list through the Boxes
tab's call (`agentbox.boxes`, read as often as the Boxes tab reads it, and shared with it), the plugin's
settings documents `vault`, `claude-accounts` and `messages`, and, for the state of the routes, the notes on the
pair rules (`agentbox.sb.pair-notes`) and the listener's state (`agentbox.sb.listener.status`), the Messages
tab's two reads, shared with it and read as often as the box list. It changes a project's routes in its sheet
[*Change…*](#changing-a-projects-routes) while the job of messages is here; everything else is changed in the other
tabs. It keeps whether this device shows the list or the map, in the plugin's device settings (`device`), never on
the host.

A route lets the agents of one project message those of another (or of their own, *Within this project*): one per
pair of projects the messages settings name, however many rules name it. Its state is the Messages tab's, in one set
of words for its pill: *Working*, *Not working* (with why: two rules for one route, a rule left incomplete, messages
within a project turned off, a project without the messages service, messages not received now, or the note the
server found on its rule, such as a receiving project whose name Paseo lists for another project too, which no
message can name: the server decides a message's target by the same rule), *Off* (messages between projects are off, or the job is turned off), *Checking* and *Unknown*
(also while where the job is, or the Agent Vault settings, which say whether its projects have the messages service,
are read or can't be read, the latter when a messages service is chosen). The Messages tab's
checklist and tile count a route as working exactly when it is *Working* here: both check its projects' messages
service in the Agent Vault settings. While the job is not here (with routes or none, messages on or off), while
messages are off or while a read of the Messages tab keeps the routes from being checked, one sentence says so once
above the routes (for the job, the phase's: off, or where it is being read or can't be read), with
*Open in Messages ›*, and
the pills say it without repeating why. When only the Agent Vault settings can't be read, their own sentence with *Open in Agent Vault ›* says it, and the Messages tab's checklist
says that the routes can't be checked while those settings can't be read, with the same jump; for a read of the Messages tab
its routes item names that read. Where the job is comes from the messages document, as on every tab: the job is here from the start and until *Turn Off*.

At the top, four big numbers: *Projects* (of this host), *Claude accounts* (in the Claude account settings),
*Services* (the services and bundles assigned to any project of this host, a bundle counting once) and *Routes* (the
routes of the messages settings), with a warning mark when one of them does not work. On a phone they stand two to a
line. The chosen one
is drawn filled and decides how the list is sorted; *Projects* is chosen when the tab opens. *Find a project*
filters every list to the projects whose title holds what is typed, ignoring case and spaces around it; a list
without a match says so in one sentence. The text follows Paseo's Interface size, and so do the columns, the marks
and the search field: with larger text a narrower tab shows the rows on two lines, and a smaller map shows
as the list.

- **By projects:** one card per project, shaped like a tall pill, sorted by title, its [icon](#project-icons) before
  its title, in fixed columns that line up from card to card: the box state with its dot, in the Boxes tab's words
  (left out without a box overview), the Claude account its new agents get with its mark (left out when no account
  is listed; *No account* when the project's account is not in the list), the number of services, and the number of
  its routes (out, in and within it), after a warning mark where one of them does not work (left out when the messages
  settings can't be read). On a narrow screen the icon, the title (up to two lines) and *More* take the first line and
  the columns the second, where the account gets all the width the others leave; where the tab's measured width leaves
  the account too little room for its name on that line (large text on a phone), the services take a third line; the
  routes take a line of their own.
  *More* opens three lines inside the card, under a thin line, and gives the card a stronger edge: the box, the
  Claude account and whether it is chosen for this project or the active one, and the services and bundles by name.
  Each line leads to the tab where it is changed: the whole line is pressed (it takes a raised fill while pressed) and shows
  only a chevron (›) at its right end; a screen reader reads its label, its value and the tab it opens (*Claude
  account: Studio, the active account. Open in Claude Accounts*; *Services: github, stripe. Open in Agent Vault*).
  On a wide screen the values start where the row's account column starts, so the account's mark and name stand
  under the row's; without an account column they start where the box column stands in a card with every column,
  taking the room of the columns the card leaves out, and without any column the labels take a column of their own.
  A value runs to the line's right end, less the chevron; a service's name never wraps inside its tag. A jump only
  opens the tab; it does not preselect the project there. Under these, *Routes to* and *Routes from* name each
  project it may message and each that may message it, with its icon, the route's pill and, where it does not work,
  why; a direction without a route says *No project*; a route within the project follows as *Within this project*.
  On a phone a route's pill stands at the left of its own line, under the name.
- **By Claude accounts:** a section per account in the settings' order, the active one marked so, then *No
  account*. Each account's mark is its initial on a colour picked by its position in the list, and its name is
  always written beside it.
- **By services:** a section per service or bundle, sorted by name, then *No services*.

Each section's count stands in the small count pill after its title (as on the map's card), with what follows it,
such as that the account is the active one, after the pill.
- **By routes:** every route once, those that do not work first, then those that work, then the rest: its two
  projects (*web-shop → research-notes*, or *web-shop within this project*), what it allows or why it does not work,
  and its pill (on a phone at the left of its own line). *Find a project* finds a route by either of its projects.

Pressing a project in the lists by account or by service shows it opened in the list by projects.

### Changing a project's routes

While the job of messages is here (not turned off), *Change…* stands at the right end below a project's *More*
lines, in its card in the list and in its card below the map, and at the right of each line in the list by routes,
where it opens the sheet of the route's sending project. The sheet changes only what is the project's own in the
messages settings, and saves each change right away; a change that can't be made says why in one line and changes
nothing. While a change is saved, every control of the sheet waits.

- **Routes:** every other project Paseo lists with a root path, each with a tick and the route's pill: ticked, its
  agents may message that project; ticking gives the route the agent a new route starts
  ([Routes](messages.md#routes)). A route to a project without a root path, or one Paseo no longer lists, stands
  below, only to untick. No route can be added while the most routes are set, or while Paseo's providers are read,
  can't be read or offer none.
- **Schedules set by agents:** the switch *Agents may set up schedules here*, with its limits in one line.
- **Details:** for each route its agent (provider, model and mode; a provider chosen there starts at its default model
  and mode, as for a new route) and *Archive when done*, which can't be changed while the route has two rules (remove
  it and set it again); *Within this project*, the switch *Agents here may message each other*; the limits for
  schedules set by agents (each kept when its field is left with a whole number in its range); the providers, models
  and modes approved for them, each with *Remove*, and *Approve* for one more; the project's current agent schedules,
  each with *Delete*, asked once more; and *More* shows what agents here are told, with every address in it as
  `<address for agents>`.
- A project without the messages service gets one sentence above *Add the Service*, which adds that one service to
  its list as the Agent Vault tab's switch would, or says why it can't before it is pressed: Agent Vault's catalog is
  read, can't be read or does not list the service, the service shares a host with one the project uses, the project
  has 50 services and bundles already (its own list or the defaults it follows), or adding it would give the project
  its own list while 1000 projects have one. Where the way on needs a control of another tab, it names the Agent Vault
  tab.

Where something would pass a limit (the most routes, the most approvals, the most projects with settings for
messages), the control is off and says why before it is pressed.

While the job is not here, the sheet says so in the phase's sentence (off, being read or can't be read) with
*Open in Messages ›* and changes nothing;
while messages are off it says that, and changes stay possible. Projects that the messages settings still hold settings for, and that
neither the tab's project list nor a fresh read of Paseo's lists has, stand in a card *Removed projects* below the
list by projects and below the map, each by its ID (an empty ID as *(empty project ID)*) with what is left of it (*May
message … · receives from … · within the project on or off · schedules set by agents on or off, at most 3*) and
*Change…*: its sheet shows the same (with how many are kept, *1 of at most 3*), its agent schedules and *Remove Its
Settings*, which removes its routes from and to it, its switch within it and its rules for schedules set by agents in
one save. The sheet reads Paseo's lists again when it opens. Remove waits while Paseo lists the project again, while it
has agent schedules (delete them first) and while Paseo's project or schedule list is being read or can't be read.

While a source is being read, what it gives says *Checking…* and its big number shows *…*. Without a box overview (no
box command set, or it failed) or when the box list could not be read, the box column is left out and one sentence
says so, as on the Boxes tab. When the Claude account or the Agent Vault settings cannot be read, their big number
gives way to *Can't be read*, their column is left out, their list shows nothing, and one sentence says so with a jump
to the tab that says what is wrong; the tab never reads an unknown state as "no accounts" or "no services". The tab
shows names only (project titles, box state words, account names, service and bundle names, a route's state words),
never an address, a port, a token, a folder path or a credential, not even behind *More*.

### Project icons

In every list of the Boxes, Connections and Scheduled runs tabs and the threads screen that names a project (the list
by projects, the lists by account and by service, the list by routes and the routes in *More*, the map's projects, the
Boxes tab's rows, the Scheduled runs tab's rows and More, and the two projects of each thread), its icon stands before
its name: Paseo's own icon of the project, as its sidebar shows it, or the coloured initial Paseo shows
while it has none. A screen reader skips it and reads the name. Paseo's icon loads the picture through Paseo's own
cache, as for its sidebar: that is Paseo's read, not a call of the plugin.

### The map

On a wide screen, *List | Map* at the right of the title switches between the list and a map; the choice is kept on
this device. A narrow screen (a phone, or a tab narrower than the list's columns) shows the list without the switch,
and a map wider than the tab shows as the list, with *Too many to draw here; this is the list.* above it; the map
widens by a lane for each Claude account or service past what the gaps between its columns hold, and its columns and
nodes grow with Paseo's Interface size (never below their width at the default size). The map takes the
place of the big numbers, the search and the list:
three columns in one card, *Claude accounts* (in the settings' order, each with its mark and the number of its
projects), *Projects* (by title, each with its box dot, left out without a box overview, and its icon) and
*Services* (by name, each with the number of its projects). A line joins each project to its Claude account, in the
account's colour, and to each of its services. Lines run only across and down: each account has a lane of its own in the gap after it, from
which its lines branch to its projects, and each service one in the gap before it, where its projects' lines meet.
Lines that share no node never run on top of each other. Each route between two projects the map shows is a line
from the sending project's left edge to the receiving one's, on a lane of its own left of the projects (the shortest
nearest them): routes out leave above where the account's line arrives, routes in arrive below it, each project's in
the order of the other project's row, so a project's routes nest instead of crossing, and a project is as tall as its
routes need. A route's line is quiet while it works, in the warning colour where it does not, and faint while it
waits (off); the legend says *Route* and *Not working*. A route within a project shows as a mark on
its node, in its state's colour, and a project with a route that does not work carries the warning mark on its node,
which a screen reader hears as *needs a look* after what the project uses. The map widens by a lane for each route, from the counts alone: a long name is cut,
never makes the map too wide. Lines are faint until something is picked. A screen reader
reads each item as one choice of the map, with what it is: *Claude account Work: 2 projects*, *Service github: 5
projects*, a project by its title and what it uses.

Pressing an account, a project or a service picks it: what belongs to it stays lit and its lines are drawn strong,
the rest fades. For a project that is its account, services and the projects of its routes, with its own lines and
routes strong; for an account its projects and their services; for
a service its projects and their accounts. Pressing it again, or *Show All*, shows everything again. Below the map,
a picked project shows the same lines as *More*, with the same jumps; a picked account or service shows its name,
how many projects use it, those projects (pressing one picks it) and a jump to the tab where it is changed.

While a source is being read its column says *Checking…*; when it cannot be read, the column gives the list's
sentence with its jump; a missing box overview is said once above the map. The map is never the only way to see a
fact: the list shows the same.

