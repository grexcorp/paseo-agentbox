# Reference

## What it does

- **Catalog:** reads the services granted to the plugin's Infisical identity (kinds `http`, `mcp` and `ssh`), grouped
  by access bundle.
- **Per-project assignment:** per project, in [its sheet](#a-projects-sheet) and in the workspace panel, one list has
  a switch for each service, on where the project's next session gets it, and under them one for each whole
  bundle. A whole bundle follows the bundle in
  Infisical: a service added to it later, an SSH server too, reaches the project's next session without a change in Paseo. Every project in
  the list shows a one-line summary. Switching off a single service of a whole bundle keeps the rest
  of that bundle as single services. Assignments are stored per Paseo project (also for projects without
  Git). Projects without their own list use the host defaults, which are empty out of the box.
- **Session at launch:** before an agent opens, a terminal starts or a `paseo.json` setup/teardown command
  or port script runs, the plugin fetches a session for the project's services and passes it as environment variables.
- **Reuse and renewal:** one session per project is reused. When less than half of its lifetime is left, a new
  one is fetched in the background for the following launches; the old one stays valid until it expires. While a session is
  reused, launches get exactly the same variables. A restart of the plugin ends all sessions ([Limits](limits.md)).
- **Revocation:** when a service a session holds is taken out of the project's assignment (in the settings or the
  panel), from the panel's *Revoke*, when the plugin stops, and at start for sessions an earlier run of this host left
  behind (for example after the daemon was killed). Taking a service out of a whole bundle in Infisical counts too, once
  the plugin has read the service list again; so does choosing a single service for a host that a service of a whole
  bundle has too, as it takes that one's place. Switching one service of a bundle off makes the rest of that bundle
  single services. Adding a service or a bundle revokes nothing. *Revoke* waits for the project's own session requests
  under way and does not hold up launches of other projects; a stop and a change of the connection or the credentials
  wait for every launch under way. Either way, sessions those launches fetch are revoked too. When credentials are
  replaced or deleted while Infisical cannot be reached, the app says how many sessions stay valid.
- **Running agents:** variables only apply at launch, and Infisical can't add a service to a session. After a service
  was added, running agents and terminals keep the access they have, and the next start gets the new service. One added
  to a whole bundle in Infisical counts once the plugin has read the service list again: at a start, while the app shows
  the list, or with *Renew Session*. After a revocation or expiry, running agents and terminals of the project lose
  access within about a minute. In either case an agent at rest gets another session by itself, one at work as soon as
  its turn has ended (after a failed turn once someone has looked at the chat). An agent at rest waits for the others of
  its workspace too: it gets another session by itself only once none of them works, asks something or shows a failed turn
  nobody has looked at. Until then the panel shows *New services* or *No access*. When no session with the added services can be fetched, the agents run on with the one they
  have, the panel says why, and it is tried again every five minutes, or once *Renew Session* or a start got one. *Reopen Agents* there doesn't wait: it interrupts
  a running step. A background agent changes over when Paseo ends its process after an hour without work (not with
  `agents.idleRuntimeCleanup` off in Paseo's config), or with *Reopen Agents*. An agent that started without a session,
  because its project had no services then, Agent Vault was not connected yet or gave none, gets one the same way once
  there is one for it. After *Revoke* they stay without access until you press it or their process starts again; the
  panel shows *Restart needed*. It shows that also for a chat that goes on with its old process after the plugin was
  loaded again ([Limits](limits.md)). Reopen terminals yourself; one you closed counts no more, once Paseo's list of
  terminals can be read.
- **How an agent changes over:** Claude's process is ended, and Paseo starts another with your next message; the chat stays
  open. Every start of an agent's process asks the plugin for the session of that moment, also after its box was
  restarted. Chats with other providers are reloaded by Paseo. A message sent just as the process ends has to be sent
  again. A wakeup Claude planned for itself ends with its process.
- **A session the proxy refuses:** the plugin asks the proxy about a session before a start reuses it, and every 5 minutes
  about those in use. One that is refused, whoever ended it, is replaced. When the proxy refuses the next one too, the
  panel says to check in Infisical which Agent Vault project the proxy belongs to, and an hour later another is tried.
- <a id="new-session-on-request"></a>**New session on request:** *Renew Session* in the row *Session in use*, in the
  panel and in [the project's sheet](#a-projects-sheet) under *Services*, reads the service list from Infisical anew and
  fetches a new session, and the agents change over to it once they rest. When either fails, nothing changes, and the
  panel says why; the sheet, which names no address, only that it failed. The old one stays valid until it expires, as terminals and commands may still use it. To end it at once, press *Revoke* in the
  panel.
- <a id="sessions-in-the-log"></a>**Sessions in the log:** the plugin log names each session by its ID, never its token.
  `fetched session <id> of project <p> for its starts (… sessionKey <key> in the proxy's log)` when it is fetched, with
  the name the proxy's log has for it; `for one Git command` for the short ones of pull, push and fetch in [box
  mode](guide/which-setup.md#with-box-mode); `agent <a> (<reason>) starts with session <id> of project <p> (new)` or
  `(reused)` at each start, with the reason `its process` for the starts of the process in the open chat; `session <id>
  of project <p> ended: <why>` at its end.
- **Slow starts in the log:** `agent <a>: its start took <n> s: …` names what a start of more than 10 seconds waited
  for: the box to be free, Podman, the look at the box's network, or the plugin. A start that would take more than 100
  seconds ends with the reason in the chat, before Paseo gives up on the message. Where it waited for the box to be
  created, the 100 seconds count from then.
- **Display:** a badge *Blocked* on the row of a workspace that came from a fork's change request and is not allowed
  yet, while its project has services (read from the saved settings and the workspace's metadata only), and session
  state, errors and services that are no longer granted in the panel.
- **Connections:** a *Connections* page of Paseo's main window that puts one project, service or Claude account in the
  middle, with everything it is connected to around it, and changes a project's services, account and routes
  ([The Connections page](#the-connections-page)).
- **Boxes:** a *Boxes* tab with each project's box and the boxes no project uses, read with rootless Podman, and
  buttons that create, set up again, stop, start and delete boxes ([The Boxes tab](#the-boxes-tab)); and a screen with
  the files of each running box ([The files of a box](#the-files-of-a-box)) and snapshots of its folders
  ([The snapshots of a box](#the-snapshots-of-a-box)). See [Setup](setup.md#boxes).
- **Queue:** a *Queue* tab with a list of tasks for one project, each of which gets a chat of its own once it is its
  turn and there is room ([The Queue tab](#the-queue-tab)). Off until you turn it on; it needs [box
  mode](setup.md#box-mode-a-paseo-patched-for-it).
- **Resources:** a screen with the memory and the processor time the host and each running box use, live, also of every
  other host the app is connected with ([The Resources screen](#the-resources-screen)).
- **Pull and push in box mode:** from the app they use the access of the project's bundles, for remotes under one of the
  *Git addresses* (or with *Also set as general proxy*), never over SSH. When Git fails at the access, the message starts
  with what is missing ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)).

Paseo gives up on a call to the plugin after 30 seconds, and calls the plugin's handlers of one event (an agent's turn
ending, for the Claude accounts and the scheduled runs) one after another within that time. The plugin answers every
call within 25 seconds: a call from the app whose work takes longer answers *The plugin did not answer in time* while
the work goes on, and each of its handlers of an event has a share of that time, so a slow one does not keep Paseo from
calling the next (the scheduled runs' handler of a turn ending has 20 seconds). A start of an agent, a terminal or a
setup command that the plugin cannot decide within its 15 seconds (for an agent, 4 more for the Switchboard part, the
plugin's part for [messages and scheduled runs](messages.md), which waits at most 2 of them for the agent instructions)
fails, whatever *When no session can be fetched* says: it never starts without the services it should get. Paseo then
shows *Plugin agentbox <hook> failed:* and the plugin's sentence that it took too long to get the start ready and held
it back, to start it again (`PluginLateLaunchError` in `server/stop.ts`). A start the plugin fails to get ready for
another reason that has no sentence of its own shows that it could not get the start ready and held it back, to start it
again and to look at the plugin log, which names the cause (`HOOK_LAUNCH_FAILED`).

It does not create or change services, bundles or credentials in Infisical. Its identity only needs the
project role *Member*.

## Settings

| Setting | Meaning |
|---|---|
| Infisical URL | `https://app.infisical.com` (default), `https://eu.infisical.com`, or your own instance. Plain `http://` only for `localhost`, since the login sends the client secret. |
| Agent Vault project ID | *Settings → General → Project ID* in the Agent Vault project |
| Access | Client ID and secret of the identity, stored as files (see [Files the plugin keeps](#files-the-plugin-keeps)) |
| Proxy URL | Scheme, host and port. Infisical documents `http://<host>:17323`; `https://` needs TLS in front of the proxy. Without TLS the token crosses the network in clear text, so use plain HTTP only in a private network. Not `localhost` or another address that leads each computer to itself: no box reaches it. |
| Git addresses | Address prefixes Git should reach through the proxy, separated by commas, such as `https://github.com/acme/`. One ends at a "/" or at the whole name before it: `https://github.com/acme/repo` holds for that repository, with and without `.git` in either place, and not for `repo-two`. Needs Git 2.31 or later inside the agents' environment. |
| Proxy address for SSH | Host and port at which Infisical's CLI reaches the proxy without TLS in front of it ([SSH services](setup.md#ssh-services)); counts only with an `https://` proxy URL, as an `http://` one is that address itself. Not `localhost`, as with the proxy URL |
| Session lifetime | Hours, default 24 |
| When no session can be fetched | *Start without services* (default; no access is the safe state, the panel shows the error) or *Refuse the start* |
| Also set as general proxy | Off by default; see below |
| Project name in Infisical | Writes the Paseo project name into the session label and metadata |
| Defaults for new projects | Bundles and services for projects without their own list; empty by default |
| Client ID file, client secret file | Files you manage instead of a client ID and secret stored in the app (*More settings* under the form, once connected *Settings*, *Credentials*); `$CREDENTIALS_DIRECTORY` works |
| Proxy CA file | The CA path **as agents see it** (*More settings*, once connected *Settings*, *Proxy CA*); empty fetches it from the proxy |

The *Agent Vault* tab shows what its state needs. While anything the connection test reads is missing or wrong, it shows
one form with the five values and the rest behind *More settings* ([how connecting works](setup.md#in-infisical-and-paseo)).
Once connected, *Status* says in one row how the connection is, why, and has one button for what helps; the daemon's own
message stands in that row once it is opened. *Projects* names each project's services, and a press on a row of *Settings* opens it; it stays open
while something typed in it is not saved. A test's result holds only for the settings it ran with: saving a change to one
of them drops it.

The Claude accounts have a settings document of their own (`claude-accounts`), described in [Claude
accounts](claude-accounts.md). The *Boxes* tab's own groups have one too (`box-groups`), and so have the boxes' settings
(`boxes`, see [The Boxes tab](#the-boxes-tab)). The settings are one page with a bar of tabs, which breaks into lines
where it doesn't fit one; with several hosts Paseo shows such a page for each, folded to one row that says how that host is; a press opens it, and each keeps its own tab while the app runs. It
opens on the *Overview* tab: while something needed is
missing, its first line says what to do next (the step of the setup that keeps agents from starting, then *Next: connect
Agent Vault*, which is optional) and leads to the tab where it is done; below, *At a glance* leads to the
*Connections* page and to the *Resources* screen, with this host's memory and processor live, and under *Status* each tab has
one row with what it would say first. How old that is, and reading it again, stands in the head of that section.
While a workspace of the host is open, Paseo's search finds every tab by its title and by words such as *container* or *Infisical*, and all of them under
*agentbox*.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-overview-dark.png">
  <img alt="The Overview tab: Connections and Resources at a glance, then one row per tab with what it would say first" src="images/screenshot-overview.png">
</picture>

Two things there are laid out by Paseo, not by the plugin. A pill inside one of Paseo's own settings rows
(`SettingsRow`, such as the *Not working* pill when the Claude account settings cannot be read) stands where Paseo puts it,
also on a phone: the plugin moves a pill under its line's text on a phone only in what a row opens and in rows outside a
list; a list's row keeps it at the right. And the choice of a project's account in its sheet
(`SettingsSelect`) takes plain text only, so it shows no account mark beside an account's name.

The settings document is plain JSON on the daemon and is sent to every connected client. It holds paths and
choices, never a secret.

At most 1000 projects can have their own list of services, and at most 1000 their own Claude account
(`MAX_PROJECTS` in `shared/settings.ts`). A change that would give one more project its own list or account
changes nothing and says so in one sentence; changing or removing a project's own list or account works at the
limit too. A project removed from Paseo still counts: *Clean Up…* in the row under *Projects* on the *Agent Vault* tab
takes out the lists of all of them, after a dialog that names the services they had; its own account goes when you remove that account.
A settings document past the limit (written by hand or by another program) does not match the schema and is
refused before any project is read. The plugin then treats it like any document it cannot read: the daemon logs
that the document is invalid and keeps the settings it applied last (after a daemon start there are none, so
agents start without a session and without an account), and the settings screen says the settings cannot be
read and offers *Reload* and *Reset*. When reading the settings failed instead (they may be fine), it offers only
*Reload*; a reset is made only while the document does not match, so one read again meanwhile is not reset. The
Claude accounts screen does the same with its document. When the Agent Vault or Claude account settings cannot
be read, the plugin keeps the settings it applied last and reads them again every 10 seconds until it can; after a daemon
start there are none yet, so agents start without a session and without an account until then. When that read was the
one for a change of the connection or of the stored credentials, the old connection gives no more sessions: agents get
none until the settings can be read and are valid. While the messages settings cannot be read, nothing listens and no
agent gets a badge, only the text it had before; the plugin reads them again every 10 seconds until it can.

## What a launch gets

| Variable | Content |
|---|---|
| `AGENT_VAULT_PROXY` | The proxy URL with `x-agent-vault:<token>@` in it |
| `INFISICAL_AGENT_VAULT_URL` | The same, under the name Infisical's own agent skill expects |
| `AGENT_VAULT_CA_FILE` | The proxy CA: the path set under *Proxy CA*, else the file fetched from the proxy |
| `INFISICAL_AGENT_VAULT_SESSION_TOKEN`, `INFISICAL_AGENT_VAULT_PROXY_ADDRESS`, `INFISICAL_AGENT_VAULT_CA_FILE`, `INFISICAL_DOMAIN` | Only when the session holds an SSH service: what `infisical agent-vault connect` reads (the session token, the proxy's address for SSH, its CA, the Infisical URL) |
| `AGENTBOX_SERVICES` | The names of the session's services, separated by commas, SSH servers marked `(SSH)` |
| `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n`, `GIT_CONFIG_VALUE_n` | Per Git address whose host a service in the session covers: `http.<address>.proxy`, `http.<address>.sslCAInfo` and `http.<address>.proxyAuthMethod=basic`. An address of a repository gets them twice, with and without `.git`. Numbering continues after an existing `GIT_CONFIG_COUNT`, so entries set by others stay intact. |
| `HTTPS_PROXY`, `HTTP_PROXY`, `https_proxy`, `http_proxy`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `GIT_SSL_CAINFO` | Only with *Also set as general proxy* |
| `NO_PROXY`, `no_proxy` | Only with *Also set as general proxy*, in a built-in box: always `127.0.0.1,localhost,::1`, the box's own servers |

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

- `credentials/client-id` and `credentials/client-secret` (mode 600): written by *Connect* or *Store* once a
  test with them has passed. They reach the daemon in plugin calls of their own (one tests, one stores), never in the
  settings document, and are never sent back; the app shows only when they were stored. Paseo does not log the content of plugin calls.
- `credentials/fingerprint` (mode 600): a SHA-256 hash of the stored pair, so a pair whose save was cut off
  between the two files is refused rather than used, and the address of the Infisical it was entered for, the only one it
  is sent to ([Security](security.md#client-id-and-secret)).
- What a save of these three left beside them when the daemon ended in the middle is deleted after the next start, once
  it is 10 minutes old.
- `proxy-ca.pem` and `proxy-ca.json`: the CA fetched from the proxy and its fingerprint.
- `box-proxy-ca.pem`: the certificates of the CA file set by hand, as built-in boxes outside box mode mount them.
- `box-image/Containerfile`: the box image's Containerfile, written by a build in built-in mode
  ([Setup](setup.md#built-in-boxes)).
- `box-image/languages/Containerfile`: the Containerfile of the image with the chosen languages, written by a build that
  builds it ([Setup](setup.md#box-languages)).
- `box-image/own/Containerfile`: a copy of the own Containerfile (`AGENTBOX_BOX_CONTAINERFILE`), written by a build
  that builds it ([Setup](setup.md#built-in-boxes-own-containerfile-and-agent-rules)).
- `boxes/<name>/box.json` (mode 600) and `boxes/<name>/home/`: a built-in box's record (its preview port, its project
  folder, none for the shared box `none`, and Paseo's worktrees folder of the project) and its home, which belongs to
  the box's user (invariant B29). In box mode the home lies in the box homes' folder instead
  ([Setup](setup.md#box-mode-built-in-boxes)); a box made outside it keeps its old home here after *Set Up Again* or
  *Create Box* took a copy over, until *Delete Box* with its chats removes both. `boxes/<name>/home-removed/`, in box mode
  also `.removed-<name>` in the box homes' folder, is what a *Delete Box* cut off midway left; the plugin's next start or
  the next deletion removes it. While a copy is made it lies in the box homes' folder as
  `.taking-over-<name>`.
- `starts.sock`: the socket where the starters of agents ask for the session of each start, and `starts.key` (mode 600),
  the key of the tickets they show there ([Security](security.md#sessions-of-an-agents-later-starts)).
- `boxes/<name>/sessions/<pid>` and `boxes/<name>/job`: the box's lock: a file per session the plugin's starter holds,
  and `job` while *Stop*, *Restart* or *Delete* runs or *Set Up Again* swaps the container. Each holds its process's pid
  and start time, `job` also the word `swap` at that swap and at *Restart* (invariant B32).
- `boxes/<name>/creating`: the daemon's pid and start time while the box is being created or *Set Up Again* replaces its
  container, `missing` after a creation that failed or a *Delete Box* that kept data; a start waits for it or creates the box again (invariant B33).
  `boxes/<name>/run` holds the id of the creation's `podman run`, so the next one can remove what one cut off left.
  `boxes/<name>/rights` marks a box whose first setup inside is still to run, `boxes/<name>/no-network` one the last
  start found without a network, `boxes/<name>/attachments.json` (box mode) which attachment folders it mounts.
- `boxes/<name>/swap.json`: how the box was before a *Set Up Again* that is replacing its container, so one cut off is
  undone or finished at the plugin's next start (invariant B30); also written while a *Delete Box* removes the container
  (invariant B33); gone afterwards.
- `queue/queue.json` (mode 600): the queue of tasks, with each entry's title and text, what its chat was started with, what
  its owner was told of it, and the last 100 closed entries ([Security](security.md#queue-of-tasks)). It is written once
  the queue changes; while it is there but can't be read, the queue starts nothing and leaves it as it is. What a write of it
  left beside it when the daemon ended in the middle is deleted once the queue is read again.
- `queue/settings.json` (mode 600): what is set for the queue in the [*Queue* tab](#the-queue-tab): on or off, project, model,
  mode and limits; no title and no text. Without it the queue is off.
- `queue-holders/<id>` (mode 600): the pid and start time of the process of the plugin that has the queue's file (invariant
  Q17). It is removed as the plugin stops; one of a process that was killed is removed by the next that takes the queue.
- `own-starter.mjs` (mode 600): the own starter of built-in boxes, before each start written anew unless it is as it should be
  ([Setup](setup.md#built-in-boxes)). In box mode `neutral-start.sh` beside it is how box mode's guard reaches it.
- `project-owners/<hash>.json` (mode 600): per project folder outside box mode, whether its files are being given to a box,
  are the box's, or are being taken back (invariant B52); gone once they are yours again.
- `box-seccomp.json`: the boxes' [seccomp profile](security.md#box-seccomp).
- `image-build-allowed.json` (mode 600): when you agreed to the box image's build, which downloads software
  ([Setup](setup.md#image-build-allowed)).
- `box-images.json` (mode 600): the ids of the images that have or had one of the plugin's box image names, so it removes the old ones of them
  and no other
  ([Setup](setup.md#built-in-boxes)), which versions of Claude Code and Codex npm named as newest when each was built, and the
  name of the image last built or last used for a new box, which a box gets while the chosen languages can't be read.
- `newest-tools.json` (mode 600): the versions npm named as newest last, and when it was asked: at
  `registry.npmjs.org`, which gets only the names of the two packages ([Setup](setup.md#newer-tools)).
- `box-updates.json` (mode 600): the boxes that wait for an update, how far the last *Update All* got and each box's
  failed update, so a restart goes on with them; also up to when the weekly update is done and how its last time ended.
- `box-ran-out.json` (mode 600): the running boxes in which Linux ended programs as memory ran out: how many, with which limit
  and when the plugin first saw it (invariant B44).
- `untrusted.json`: the workspaces marked as untrusted (see [What a launch gets](#what-a-launch-gets)).
- `claude-accounts.json`, `claude-places.json`, `claude-waiting.json`, `claude-model-checks.json` and `claude-gateway.json`: the usage checks of
  the Claude accounts and the address they were made at, the projects and agents moved, the agents waiting and the switch log, without any text of an agent and without a token
  ([what each holds](claude-accounts.md#what-is-kept)).
- `switchboard/secret` (mode 600, in a folder of mode 700): 32 random bytes, created on the first start; the key
  for the badges, thread records and schedule marks of the Switchboard part. Never logged, shown or sent.
- `switchboard/token-sha256` (mode 600): the SHA-256 hash of the Switchboard part's service token, once one is set;
  never the token.
- `switchboard/fingerprint` (mode 600): a SHA-256 hash of the secret and the token hash, so a set whose change was
  cut off between its files is refused rather than used. A link, a file or folder of another user, one other users
  can open and a value that is not 64 hex digits are refused too.
- What a write of these three left beside them when the daemon ended in the middle is deleted after the next start, once
  it is 10 minutes old.
- `switchboard/hosts.json` (mode 600): the hosts paired with this one, each with a private key made for that pairing
  alone, the other host's public key, its ID, name and address and the service that leads to it. A private key never
  leaves this file. No screen pairs hosts yet, so the file is not there. A file that cannot be read is left as it is,
  and only messages between hosts stay off (invariant SH2): delete it to pair again.
- `switchboard/threads.json` (mode 600): the Switchboard part's own count of each thread's replies and whether it is
  done, so a thread record an agent puts back counts for no more than the part last counted; no text. While it
  cannot be read, messages stay off (invariant SN4).

  Keys that do not belong together are refused at every start: the log says "the stored keys do not belong together",
  and messages and schedules set by agents stay off until the keys are made anew. Scheduled runs are not tidied up then
  either, where this plugin does the job, messages are on, and a listen address and port are set. To fix it, delete the
  `switchboard/` folder; the next start makes a new secret. Badges, thread records and the marks of schedules set by
  agents made with the old secret then no longer verify, a service token set before has to be set again, and paired
  hosts have to be paired again.

**Who can read the credentials.** The files belong to the daemon user, and every process of that user on the host can
read them ([what runs there](limits.md#boxes-what-paseo-runs-on-the-host)); a box does not mount them. To keep them out
of the plugin's folder, name files of your own, such as with systemd `LoadCredential=`:

```ini
[Service]
LoadCredential=agentbox-client-id:/etc/paseo/agentbox-client-id
LoadCredential=agentbox-client-secret:/etc/paseo/agentbox-client-secret
```

Then name `$CREDENTIALS_DIRECTORY/agentbox-client-id` and `$CREDENTIALS_DIRECTORY/agentbox-client-secret`
as *Client ID file* and *Client secret file* under *More settings* of the form (once connected under *Settings*,
*Credentials*). Each file holds only its value, as Infisical shows it. While these paths are set, the form asks for no client ID and secret; once connected, *Replace* in the same
row stores new ones in their place, and your files stay in use until the settings name those. When the plugin can't tell
at that moment whether your files lead to the stored ones (say, they are on a mount that stopped answering), it revokes
the open sessions right away. When the settings can't be written, the new pair is deleted again. One that a closed app or
a restart left there stays: the *Credentials* row says it
isn't in use, and *Delete…* there removes it. Where the plugin can't know whether a pair is in use, as the settings can't
be read or one of the two paths can't be followed (such as a folder the daemon user may not open), the pair stays, and the
row neither calls it unused nor offers to delete it.

If the daemon later runs as another user, it cannot read the old files, and the plugin refuses a folder that
belongs to another user rather than writing into it. The app cannot fix that: give the folder to the daemon user
(`chown -R`) or delete it by hand, then store the credentials again.

**The proxy CA.** With *Proxy CA file, as agents see it* left empty, the plugin fetches the CA from
`<proxy>/_agent-vault/ca` at start, after a change and every six hours, and passes the stored file as
`AGENT_VAULT_CA_FILE`. The settings show its fingerprint and expiry. When the proxy hands out a different CA, the file
is replaced under the same path and the settings show a notice until you dismiss it; if nobody renewed the proxy's
certificate, check the proxy. Over an `http://` proxy URL the CA can be swapped in transit, like the session token.
Launches get a path set there as it is and nothing is fetched; a built-in box gets only the certificates in that file
(invariant B29). When a changed CA reaches a box: [Limits](limits.md#proxy-ca-in-a-box).

## Sessions in Infisical

Each session carries the label `paseo <project name>` and the metadata `app=paseo`, `paseo-host=<host id>`,
`paseo-project=<Paseo project id>` and `paseo-project-name`. With the project name switched off in the settings, the label
has the project ID instead and the last value is left out. Label and metadata stay in
Infisical's logs. The host ID ([how it is made](limits.md)) lets several daemons share one
identity: at start each one revokes only its own leftovers. If Infisical cannot be reached then, the plugin
tries again every five minutes. A session request that gets no clear answer may still have created a session;
the plugin looks for it a few minutes later, also after a change of the connection or the credentials: the
previous connection then looks with the access token it has. If that token is no longer accepted, the log says
that sessions of the previous connection may stay active until they expire. A revocation the previous
connection can no longer make is left to the check of the connection in use, which finds the session when it
uses the same Infisical, project and identity; the log says so once.

Revocation reaches the proxy [at its next check](infisical-api.md#proxy). Revoking at stop is best effort: Paseo
terminates a stopping plugin after two seconds. At stop the plugin also looks for sessions a request without an answer
may have left. When it cannot look, the log says so, and the next start's check revokes what is left. That is why the
plugin also cleans up at start. When the stop runs out of its time (a launch under way holds it up), its report does not
wait for the settings to learn which connection the next start uses: the log says that what is left, and a session the
launch still gets, may stay active until it expires, though the next start's check still finds it when that start uses
the same connection. Once the launch ends, the stop still revokes, with a short read of the settings and a time of its
own. A change of the connection or the credentials the stop came before is applied only by the next start, whose check
cannot see the sessions of the identity before; the log then says that they may stay active until they expire. The log
says the same when the stop cannot read the settings within a small share of its time, or before its time is up: it does
not wait for them, and revokes with the connection in use in the rest of its time, or in a time of its own once that is
up. Once the plugin stops, every call from the app answers *The plugin stopped*; a call made before ends before the stop
does. From the moment the stop begins, the plugin makes no call that changes anything in Paseo (workspace metadata or
archive; an agent's create, reload, messages, metadata or archive; notifications), also not for work under way then:
such a call fails with *The plugin stopped*. Paseo's CLI, through which the plugin creates, lists and deletes schedules,
no longer starts then, and a run of it under way is ended, so no schedule is created or deleted after that moment. Work
under way still writes its files until the stop is over; from then on the plugin writes or deletes no file (credentials,
CA, untrusted workspaces, Claude account checks, the Switchboard part's keys).

Sessions and the Infisical access token live only in the plugin's memory; tokens and the client secret are never
logged or shown, and the panel shows only "valid until". The connection test's session carries the label
`paseo connection test` and the metadata `paseo-probe`, lives one minute and is revoked right away.

## The Boxes tab

The tab shows two things, each a card with a row per thing: the projects with their boxes, and the
[setup](setup.md#setup-checklist), which stands above them only while something in it does not work. Below them a row
leads to the [Resources screen](#the-resources-screen), one to the [*Box mode*
screen](setup.md#box-mode-set-up-from-the-app), and the settings of the boxes stand at the end. In box mode the setup's
check *Box mode* is yellow while the host's files are older than the plugin or their version isn't known
(`BOX_MODE_FILES_VERSION`, set by box mode's starter from `~/.local/lib/paseo-box/state/version`); it closes no start.
Without [own groups](#own-groups) the boxes have two sections: *Projects*, every project of the host, and *Other boxes*,
the boxes no project's folder names (the box `none` as *Shared box*, used by what starts without a project), left out
while there are none. The head of the first section says how old what the tab shows is (*Updated 10:02 PM*), and a press
there reads it again; left of it stands *Update All…* while there is a box it can update and no such run builds or
updates one ([Setup](setup.md#update-boxes)).

While *Update All* is under way a section *Updates* stands above the boxes, with one row: that the image is built, then how
far it is (*12 of 41 updated, 3 waiting*), *Stop Waiting*, and opened which boxes are in use and which can't be
updated. While the plugin's settings can't be read nothing is built or updated, and the row says that it waits for
them. It stays there while the box list can't be read, and it also stands there while several boxes wait without
such a run.
Once it is through, the row says for a day how it ended; one whose image build failed says why until the next begins.

The tab's text follows Paseo's Interface size (Settings > Appearance), as the other tabs of the plugin do: its
buttons, marks, icons and the dialogs' text fields grow with it, its paddings and gaps stay. Paseo before 0.21 gives no
size, and the plugin draws its text at Paseo's default (14 px).
Some parts that open and close move softly (a quarter of a second); which places move is invariant L11
([docs/invariants.md](invariants.md)). With the system's Reduce Motion on, they change at once.

Each row shows the project's name after its [icon](#project-icons) (a box no project's folder names shows the box's
name after the icon of a box). Under the name stands one quiet line: the box's state with its dot (*Running*, *Stopped*,
*No network*, *Not working* when Podman reports the box as `dead`, or with a spinner what a job under way does, such as
*Stopping…*), then *Ran out of memory* when Linux ended a program in the box because of that (for a day, or until the box is started again or gets another limit), *Update available* while the box runs an older image or npm has a [newer Claude Code or Codex](setup.md#newer-tools), *Waiting to update* while its update waits, or
*Update failed* until one succeeds. A project without a box says *No box yet*, or why
it gets none: its folder name is no box name, or another project has the same.
At the row's right end stands at most one button, for what comes next: *Create Box* for a project without a box (*Create Box…* in box mode, when an earlier box of this name left its files: it asks first whether they are this project's, [Setup](setup.md#box-mode-set-up-and-back)), *Update…* where an update is there or the last one failed, *Start*
for a stopped box, *Preview ↗* for one that runs and has a preview address, *Restart* for one that runs without a network, *Force Stop…* or *Force Restart…* where that action just found the box in use.

A press on a project's row opens [its sheet](#a-projects-sheet); the row of a box without a project opens in place. Either
has the rest, one fact per line: the project folder, the box name where it is not the
project's, how to get the update, what it waits for (with the programs that still run in the box, looked at anew every 10 seconds), and when and why the last one failed, each preview address and, while the box runs, what listens at its port there (*Server*, looked at anew every 10 seconds while the row stands open), that the box has another number of addresses than set now, how much memory the box may use, how many programs Linux ended as memory ran out since the box started and when that was first seen, when it is stopped as [idle](setup.md#idle-boxes) or was, the state
as Podman reported it where the row's word does not say it, and the last error. Under them stands what else can be done: *Preview 2
↗* and on for the further preview addresses of a box that runs, *Preview ↗* or *Start* where another button has the row's place, *Preview on Other Devices…* where the preview base is a name in your tailnet ([Setup](setup.md#built-in-boxes)), *Files* for a box that runs
([The files of a box](#the-files-of-a-box)), *Snapshots* ([The snapshots of a box](#the-snapshots-of-a-box)), *Stop* and *Restart* while the box runs, *Update…* where the
row doesn't have it, or *Stop Waiting* while the box waits, with *Force Update…* while it waits until nothing runs in it, *Set Up Again…*, *Memory…*, *Keep Running* or *Stop When Idle* while idle boxes are stopped, *Move to Group…*, *Take Project Back…*
for a project without a box whose files are not yours ([Setup](setup.md#take-a-project-back)) and *Delete Box…*; each that ends with "…" opens a dialog. The shared box is never offered for deletion. The delete dialog's option
*Also delete the box's chats and settings* is the only way the tab deletes them, and the box's snapshots with them; with it on, *Delete Box and Chats*
stays disabled until the box name is typed exactly (case counts, no spaces trimmed). Outside box mode, while the project's files are the box's, a second option,
*Also take the project back*, makes them yours again in the same job.

An action answers at once; the row's line then shows the job under way, its button keeps its word and can't be pressed,
until a list read that began after the job ended, so the state never jumps back. How often the tab reads the list:
[Setup](setup.md#boxes). How a job ended shows as one sentence under its row until it is closed, the box's next job
replaces it or ten minutes have passed: *in use* (a chat, a terminal or another program runs in the box), a refusal, or a failure; where
the sentence does not name the cause, the row *Box* of the project's sheet does (*Last error*). A failed update's sentence comes back when the app is started anew, until one succeeds. A call the daemon refuses (the box busy, too
many boxes changing at once) says so in one sentence under the row, and so does a preview that didn't open. A call made
while the plugin stops is rejected before it reaches the box actions; the row then says that it did not work, with the
error ("The plugin stopped") in the row *Box* of the project's sheet. A box without a project has no sheet: its row opens in
the list, with the same facts and actions.

### A project's sheet

A press on a project opens the same sheet from the *Boxes*, *Agent Vault* and *Claude accounts* tabs, and *Change…* does
on the *Connections* page, under the project's name with its icon. It holds the rows below, each of which opens in
place; the one it was opened for stands open already. Every change is saved at once, and *Done* or the X closes the
sheet also while something still works or is saved: how the box's job ended, and a change of the services, the account,
the messages or the schedules that was not saved, then stands at the project's row in *Boxes*, until a change of the
same part is saved, wherever it is made. *Keep Running* and *Stop When Idle* say it in a toast alone.

- **Box:** its state as in the list, how many of the project's agents are at work while the box runs, and the button for what comes next. Opened:
  the box's facts and *Preview*, *Files*, *Snapshots*, *Stop*, *Restart* and *Update…*. Closing its dialogs leads back to
  the sheet.
- **Sign in:** only while Claude Code or Codex has no login in the project's box, or that isn't known: which one lacks it,
  and opened the commands to copy. It opens by itself for a box made while the sheet stands and goes by itself once the login is there; *Got It* puts it
  away on this device until the box gets a new home. An agent Paseo doesn't start on this host is not named, nor is Claude where
  the project's account comes over the gateway. Each project's box has a home, so a login, of its own.
- **Claude account:** which account the project's new agents get and why, with its limits, the choice of another one, and
  *Set Own Order…*. Left out while no account is set up.
- **Services:** how many of the host's services the project gets (*2 of 5 chosen*). Opened: the row *Session in use* with
  *Renew Session*, as in the workspace's panel ([New session on request](#new-session-on-request)), then a switch for each service, on where the
  next session gets it. One that shares a host with a service that is on can't be switched on and says so, one a
  whole bundle leaves out has *Use Instead*, and one no longer granted can only be removed. Under them stand the whole bundles,
  and *Use the defaults for new projects*. Switching off a service of a whole bundle keeps the rest of it one by one.
- **May message:** which projects its agents may message (the first three by name, the rest counted), and how many of
  them don't work. Opened: a switch for each project
  ([A project's messages](#a-projects-messages)).
- **Schedules set by agents:** whether its agents may set up schedules, and how many at a time, or what keeps them from it.
- **More:** what is set up once: the folder, *Set Up Again…*, *Memory…*, *Keep Running*, *Move to Group…* and *Delete Box…*.

Before a change that agents already at work would notice, or not, a quiet line says what happens to them.

### The boxes' settings

<a id="the-boxes-setting"></a>

*Preview addresses per box* at the end of the tab (1 to 5, 1 unless set) is saved at once, in a host settings document of
its own, `boxes` (`previews`). It holds for new boxes, and for others after *Set Up Again…*
([Setup](setup.md#built-in-boxes)). A document the daemon cannot read counts as 1, with one line in its log. The tab says so
only where the saved values don't fit. After a failed read it says that what is saved stays as it is, and that what the
boxes get isn't known: the app can't tell whether only its own read failed or the daemon's too.

*Memory per box* (`memory` in the same document, 6 unless set) is the most memory a box may use, in GB: 2, 4, 6, 8, 12, 16,
24, 32, 48 or 64, as far as the host has it. *Memory…* under *More* in the project's sheet gives that box a number of its own (`ownMemory`,
by box name; a deleted box's stays for the next box of its name), or takes it back to the one for all. Both hold for running
boxes too, without a restart ([Setup](setup.md#built-in-boxes)).

*Languages* (`languages` in the same document: none, unless set) are the languages whose tools and language servers the
boxes get: `typescript`, `python`, `go`, `rust` and `csharp`, each once. The document takes no other name, and no version,
address or path. They hold for each box from its next [update](setup.md#box-languages) on. The row names those chosen that the
box image lacks, and says when that isn't known.

*Git name and e-mail* (`gitName` and `gitEmail` in the same document, both empty unless set) are the author of commits in the
boxes, instead of this computer's own Git `user.name` and `user.email`. They hold for new boxes, and for others after *Set
Up Again…* ([Setup](setup.md#built-in-boxes)). Commits made in Paseo itself, not in a box, don't take them.

*Stop idle boxes* (`idleHours` in the same document: 24 unless set, or 0 for off, 1, 2, 4 or 8) stops a box once no session was in
it for as many hours ([Setup](setup.md#idle-boxes)). While it is on, *Keep Running* in the same place leaves that one
running, and *Stop When Idle* takes that back (`keepRunning`, by box name; a deleted box's stays for the next box of its name).

*Largest file in Files* (`fileLimitMb` in the same document: 100, unless set, or 250, 500, 1024, 2048 or 5120 MB) is the largest file
[Files](#the-files-of-a-box) uploads to a box or downloads from it, for all boxes. A file under way goes on by the limit it began with.

*Update boxes automatically* (`updates` in the same document: `off`, unless set, or `weekly`) runs *Update All* every week
([Setup](setup.md#weekly-update)). *Weekly* is saved once its dialog is confirmed, *Off* at once. While the daemon can't
read the document nothing runs.

*Snapshots of the boxes* (`snapshots` in the same document: `off`, unless set, or `on`) takes a
[snapshot](#the-snapshots-of-a-box) of each box in which agents work, one an hour. *Hourly* is saved once its dialog is
confirmed, *Off* at once; the snapshots there are stay. *Space for snapshots per box* (`snapshotGb`: 1, 2, 5 or 10 GB, 2 unless set)
is what all snapshots of one box may take together, also those you take.

### Plain text

A group's name is plain text: its
characters are counted as code points (an emoji of one code point is one character; one made of several, such as
a flag, counts each), and they take no control or format characters (tabs, line breaks, zero-width and direction
marks, the Unicode line and paragraph separators) and no half of a surrogate pair alone, which is no text.

### Own groups

Groups sort the list into sections, like folders: a row is in one group at most, and nothing else changes,
neither the box nor what an action sends. *Move to Group…*, under *More* in the project's sheet or in the opened row of a box without a project, moves the
row to a group, to none, or to a new group named there. Each group that holds a row is then a section with its name and
how many rows it holds, in the order the groups were made, and the rows in no group follow under *Other*. Each section
folds away with its heading; which ones are folded is kept on this device only (in the plugin's device
settings, per host), not shared with other apps. *Edit Groups…* in that dialog renames groups (two can swap names),
deletes them (their boxes stay) and adds them, all of it only in the dialog until *Save*; what *Save* deletes is
said by name before. When another app changes the groups while it is open, its list follows and keeps what was changed
here, and says so while that is not saved yet. Both dialogs keep what was typed until the groups are saved and close only then; their buttons and
fields (but *Cancel*) stay disabled while the write runs and the verb says so (*Saving…*); when the write fails, a toast
says so and the input stays.

A row's place is kept by its key: `box:NAME` for a row with a box name (a project whose folder name is a box
name no other project has, or a box no project uses, the shared box too), so a box deleted and made again keeps
its group, and a project and its box are one row; `project:ID` for a project without one, or whose box is ambiguous. A group name is 1 to
40 characters of [plain text](#plain-text), trimmed, and unique ignoring case.

The groups are a host settings document of their own, `box-groups`:
`{ "groups": [{ "id", "name" }], "memberOf": { "<key>": "<group id>" } }`, at most 50 groups and
1000 memberships. A membership whose row is gone is kept, since the box may come back, and counts against the
limit; one to a group that is gone is ignored. Like every settings document it is sent to every connected app;
it holds names only. A document that does not match (for example one a newer plugin version wrote) shows as no
groups, with a row before the projects that says so; its *Clear Groups…* asks once and then starts again with no groups
(the boxes do not change). The dialog closes once the groups are cleared, or by itself when they can be read again
meanwhile, and nothing is cleared then. When reading the groups failed (they may be fine), the row offers *Try Again*
instead, never a clear.

## Calls of the Boxes tab

- `agentbox.boxes`, no input: the box list, read anew for each call, with what the tab's setup needs beside it (every
  field: `boxesRpc` in `shared/rpc.ts`), and `jobs`: the box actions under way and those that ended in the last 10
  minutes ([how long and how many](setup.md#boxes)), an update only while it runs or when it ended `done`, and not the stop of
  an idle box that found it in use. One that ended while the answer was put together still runs in it, as `boxes` may show its
  box halfway. A job's `state` is
  `running`, `done`, `inUse`, `refused` or `failed`; its `reason` (one of `BOX_JOB_FAILURES` in `shared/box-actions.ts`,
  such as `timed out`, `could not start`, `build failed` or `stopped with the plugin`) says why it failed or which step
  Podman refused. `port` is the preview port another program holds, and `moved` the box's old and new one (`{ from, to }`) where
  *Create Box* or *Set Up Again* had to give it another, with `taken` for the port that was in the way where that is a further one (`null`: not known any more). `updates` is what waits for an update, the last *Update All*, the boxes that can't be updated and each
  box's failed update (every field: `shared/box-updates.ts`), `null` while the plugin can't read its file of them; `weekly`, null likewise, is when
  the weekly update ran last, what became of it, and when it runs next while it is on. `idleStopped` names the boxes that
  stand still since they were stopped as idle, each with when and after how many hours; a restart of the plugin forgets them.
  `caMissing` names the boxes without the proxy's certificate whose project gets services (invariant B29).
  `image` is the box image and its latest build (every field: `shared/box-image.ts`), `null` without Podman; its
  `languagesMissing` names the chosen languages the finished image lacks, is `null` while that isn't known, and is left out
  when none is missing or chosen or the image is not built.
  `imageWork` is there, as `true`, only while the plugin's own work on the box image (a build, the first container of a new
  image, the clean-up of old ones) kept Podman from giving the list within 5 seconds: the answer then holds the last list,
  read at `checkedAt`, or, with `available: false`, none, as there was none to show yet (invariant B3).
- `agentbox.boxes.action`, input `{ action, name, data?, force?, project?, home? }` and no other key: `action` is `new`,
  `renew`, `stop`, `start`, `restart`, `rm` or `takeBack` (which makes a project's files yours again), `name` a box
  name, `data` (only with `rm`, which alone takes `true`) also deletes the box's chats and settings, `force` (only with
  `stop` and `restart`) ends what runs in the box first, `project` the Paseo project: with `new` the one the box is for,
  with `takeBack` the one whose files are taken back, with `rm` optional, to take its files back after it, `home` (only
  with `new`) what becomes of a box home already there without a record: `takeOver` or `setAside`. `rm` of `none` is
  refused. It starts a job and answers at once, since Paseo gives up on a plugin call after 30 seconds: `{ ok: true }`
  or `{ ok: false, reason }` with `invalid` (a request the plugin does not run, such as `rm none`), `noProject` (a `new`
  without a project), `busy` (the box has a job under way), `full` (4 jobs run, for other boxes) or `stopping`.
  `stopping` is a defensive answer the call does not give in practice: once the plugin's stop has begun, the plugin
  rejects every call with the error "The plugin stopped" before its handler runs.

- `agentbox.boxes.update`, input `{ ask, name? }` and no other key: `ask` is `update`, `force` (a box that waits until nothing runs in it is updated all the same, which ends what does) or
  `stopWaiting`, each with a box name, `updateAll` or `stopWaitingAll`. It answers without waiting for a build or a box: `{ ok: true }`, also when the
  box waits already or an *Update All* builds or updates boxes, or `{ ok: false, reason }` with `noRecord` or `noProjectFolder` (the
  box can't be updated), `noList` (Podman gave no box list), `noBoxes` (no box can be updated), `notInUse` (a `force` of a box that doesn't wait for what runs in it and has no `force` kept), `notSaved` (the plugin
  could not keep the request) or `stopping`.
- `agentbox.boxes.image.build`, no input: starts the build of the box image, with the languages saved in the settings, and
  answers like an action.
- `agentbox.setup`, no input: the lines of the [setup checklist](setup.md#setup-checklist) as the daemon judges them now;
  it changes nothing.
- `agentbox.setup.box-mode`, no input: starts [box mode's setup](setup.md#box-mode-set-up-from-the-app), or answers
  `{ ok: false, reason }` with `unavailable` or `failed`.
- `agentbox.setup.box-mode.place`, no input: the folders and the service the *Box mode* screen names in its commands, and
  what is left to take back; `{ place: null }` in box mode. It changes nothing (invariant BM44).

- `agentbox.boxes.ports`, input `{ name }` and no other key: the ports something listens on in this running box, each with
  whether only the box itself reaches it (`inside`), read anew for each call; null when the box can't be asked (invariant
  B49).
- `agentbox.boxes.programs`, input `{ name }` and no other key: what keeps this box from its update, read anew for each call: the
  oldest three programs with name and start, how many more, and whether a session holds it; null for a box that doesn't wait for
  that, or can't be asked (invariant B40).
- `agentbox.resources`, no input: what the host and each running box use now, in numbers that only mean something
  beside those of another answer where they count up (every field: `shared/resources.ts`).

- `agentbox.snapshots`, input `{ box }`: the box's snapshots, what they take, what is being done with them, and how the last
  job ended. `agentbox.snapshots.do` begins a job and answers at once: `read`, `take`, `compare` or `restore` (with a
  snapshot's `id`, `restore` also with the `groups` to restore) or `remove` (with `ids`). Every field, and why a job is
  refused (`SNAPSHOT_REFUSALS`): `shared/box-snapshots.ts`.

What each action runs in Podman is in [Setup](setup.md#built-in-boxes).

## The files of a box

*Files* in the row *Box* of the project's sheet, while its box runs, opens a screen of its own; a box without a project has it in its opened row. It lists the box's folders first: *Project folder*,
*Worktrees* where the box has that folder mounted, and *Home*, the box's own home (`/home/node`); the shared box and one
without a record have only the home. The same is there as a tab beside Paseo's own *Files* and *Changes* ([below](#the-box-files-tab)). A press on a folder opens it, *Up to …* leads back. Folders stand first, then by name, each file with
its size and date.

- **Above the list:** *Upload…* (one file or several), and in the opened row *Upload Folder…*, *New Folder…*, *Select*, and *Rename…* and
  *Delete…* for the folder you are in. A press on a file opens its row with *Download*, *Rename…* and *Delete…*. *Delete…*
  asks first, a folder goes with everything in it, and nothing brings it back.
- **Several at once.** After *Select* a press on a row marks it, *Select All* marks all that are listed. *Move* takes the marked
  entries along: open the folder they go to and press *Move Here*. That works within one of the box's folders, not from the project to the
  home, and what has the name of something there already stays where it was. *Compress…* packs them into one `.tar.gz`
  in the same folder, a way to download a whole folder. What the archive lacks ([Limits](limits.md#files-of-a-box)) is named under the folder's row. *Delete…* asks once and names all that goes. A line says how many were done, what stayed and why.
  *Download* takes marked files, one after the other, and works while only files are marked, at most 50. For more, a folder
  or a link press *Compress…*, then download the archive; a socket, a pipe or a device can't be downloaded.
  Your browser may ask whether the page may download several files ([Limits](limits.md#files-of-a-box)).
- **Upload.** Files with the names of files already there are replaced only after a dialog that names them. A file shows
  under its name only once all of it is there. When the connection is lost, it waits and goes on where it was. A file that can't be uploaded holds up none of the others. One upload, download,
  move or deletion runs at a time. A row says how far it is, with *Cancel*: that of the file or folder it was started from, or one
  of its own above the list. What became of it stands there too, until you dismiss it, leave that
  folder or start the next one. Leaving the screen ends it as well.
- **Folders.** *Upload Folder…* takes one folder with all in it. For several, or folders and files together, drag them onto the
  screen: they go into the folder that is open. A folder that is there already is filled, and what else is in it stays; files with the names of files
  already there are replaced only after the dialog that names them. Where a `node_modules` or `.git` lies in a folder you upload, a dialog
  names it first: *Leave Out* or *Upload All*. One you chose itself goes along unasked. Of two files with the same name and place, as
  a list of search results can hold them, only the first is uploaded, and the screen says so. Afterwards the screen says how many files were uploaded, which weren't and why. What was uploaded
  before *Cancel* stays. What a browser leaves out: [Limits](limits.md#files-of-a-box).
- **Rights.** Everything happens as the box's user: what that user can't read or change, the screen can't either. A new
  file belongs to the box's user, and a replaced one keeps its rights.
- **Links** are listed, and can be renamed, moved, packed and deleted themselves. They are never followed.
- **Not shown:** Claude's and Codex's own files in the home (every name that begins with `.claude` or `.codex`), as their
  logins and chats are among them; a line says so where there are some. Entries whose name is no readable text are only
  counted.

What the screen can't do (very large files, downloading whole folders, Paseo's phone app): [Limits](limits.md#files-of-a-box). Why it is built this
way: [Security](security.md#box-files).

<a id="the-box-files-tab"></a>

**The *Box files* tab** shows the same in a workspace, for the box of its project. Add it once per workspace with the plus of the side
panel that holds *Files* and *Changes*; it can stand in the main area too. It begins in the workspace's own folder, in a worktree in that one, and with the
box's folders where the box holds neither. While the box isn't there or doesn't run, it says so and looks again every 15 seconds. While an upload,
download, move or deletion runs, the tab goes on behind another one of the workspace, and Paseo asks before it closes it, as it does while something
that went wrong isn't dismissed. Closing it ends what runs, and so does a long stay in other workspaces ([Limits](limits.md#files-of-a-box)).

The calls behind it take the box's name, `place` (`project`, `worktrees` or `home`) and `path`, the list of names below it, and
answer `{ ok: true, … }` or `{ ok: false, why }` with one of `FILE_REFUSALS`: `agentbox.files.places` (only the box),
`agentbox.files.list`, `agentbox.files.read` and `agentbox.files.write` (one part of a file each), `agentbox.files.there` (which of many paths are there) and
`agentbox.files.put` (puts folders and whole small files there; both answer how many they came to in their time, each by its place in the request), `agentbox.files.entries`
(deletes or moves entries of one folder; answers how many it came to in its time and which stayed) and `agentbox.files.change`
(a new folder, a rename, an archive, or the end of an upload given up; for an archive that lacks something also `notWhole`). Every field: `shared/box-files.ts`.

## The snapshots of a box

*Snapshots* in the row *Box* of a project's sheet, also while the box is stopped, opens a screen of its own. A snapshot is a copy of the
project folder, the project's worktrees and the box's chats as they are in that moment, kept outside the box. With one you get
back what an agent deleted or changed by mistake.

- **Above the list** stands how many there are, what they take of the space they may, and *Take Snapshot*. Opened, the row
  says what a snapshot holds and which ones stay.
- **Each snapshot** says when it was taken and why (by you, by itself, or right before a restore), and opened, how many files it
  holds, what it takes that no older one has, and what was left out.
- **Restore…** looks what has changed since and shows it per folder: the project folder, each worktree and the chats, with
  how many files go back, come back and are removed. You choose which; the project folder is chosen to begin with. A snapshot
  of now is taken first, so a restore can be undone with it. Of the chats only missing ones come back.
- **Delete…** deletes that one, after a question.
- **By themselves:** with *Snapshots of the boxes* on ([The boxes' settings](#the-boxes-settings)) one is taken every hour while agents work in
  the box and something changed. The latest 6 stay and the last one of each of 7 days, as far as the space goes. Yours stay
  until you delete them, at most 10.

The space counts what the snapshots really take: a file that did not change is stored once for all of them, packed. The first one of
a project takes about as much as its files packed, a later one only what changed. When the space is full, the oldest taken by
themselves go, but never the newest three; if the new one still doesn't fit, it isn't taken, and the screen says so. None is taken with less than 5 GB
free on the disk.

What they don't do: [Limits](limits.md#snapshots-of-a-box). Why they are built this way: [Security](security.md#box-snapshots).

## The Resources screen

A screen of Paseo's main window, opened from *Resources* on the *Overview* or in the *Boxes* tab, or from Paseo's search. It shows what the
host and each running box use right now, and the last 3 minutes as bars; it changes nothing, and a press on a box opens
the *Boxes* tab.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-resources-dark.png">
  <img alt="The Resources screen: the host in the middle with bars of its memory and processor, five boxes at its sides, and lines of different width with dots to each; one box is yellow, its memory nearly full" src="images/screenshot-resources.png">
</picture>

- **The picture.** The host stands in the middle, the running boxes at its sides, each with its project's name and
  [icon](#project-icons). A line runs from the host to each box: the thicker, the more memory the box uses, and the faster its
  dots move, the more its processor works. A narrower window has the boxes at one side, a phone has them under the host,
  without lines. With the system's Reduce Motion on, the dots stand.
- **Memory** is what programs hold and what they share, such as a database's buffers. Files that the system only keeps in
  memory to read them faster don't count, as it gives those back by itself, nor does what Linux swapped out to the disk; other tools may count differently. A box's bars
  reach the top at its limit, the host's when nothing is left. The host's bars show the boxes' part apart from everything
  else; one drawn as an outline is of a time in which that part is not known, as while a box starts or stops.
- **Processor** is how many cores are busy, as a mean over the last 2 seconds. The bars of all boxes share one scale, so a higher bar is a busier box.
- **When it measures.** Every 2 seconds, and only while someone looks at the screen or the *Overview*: nothing is measured
  otherwise, so the bars begin anew each time one is opened after that, and those of a host that was not among the shown ones too.
- **More than one host.** Where the app knows several, the screen shows each with its boxes, this one first, and at the
  top you choose one of them instead of *All hosts*. A press on a box opens the *Boxes* tab of its host. A host that is not
  connected says so, after at most 10 seconds of *Connecting…*, and so does one whose plugin can't be asked: it is not installed or turned off there, an older version, or not
  allowed in this app. The app asks each host itself, and the plugin tells none of another. Another host's boxes have a plain
  mark instead of their project's icon.

A box or a host from nine tenths of its memory on says *Memory nearly full*, and a box that ran out of memory says that
for as long as [its row](#the-boxes-tab) does. While Podman fails, the boxes it named last stay for about a minute. What the numbers come from and who can read them:
[Security](security.md#box-overview-and-actions).

## The Queue tab

The tab holds a list of tasks for one project. The plugin gives each of them a chat of its own, one after another, as soon as
the host and the Claude account have room: a chat started late finds a full account or too little memory less often.

**What it needs.** Box mode, a setup that closes no starts, and a Claude gateway that answers how much of an account is used.
Whatever is missing stands above everything as *To do first*, each step with the tab it is done in.

**Turn it on.** Choose the project, the model and the mode, then press *Turn On*. The mode says what a chat may do without
asking you, so none is chosen for you; of the models Paseo's own default is shown. Nothing starts until you add an entry.

**An entry** has a title and the whole task as you would type it into a chat. To each task the queue adds one sentence: the
chat asks its questions only with the question tool, so that a chat that waits for you can be told from one that is done.
An entry waits for the one above it until you close that one, or for none: *Doesn't wait, runs beside the others*. It says at
all times what it waits for:

| An entry says | What it means |
| --- | --- |
| *Waiting* | It is not its turn, or there is no room; the reason stands beside it |
| *Starting…* | Its chat is being made |
| *Working* | Its chat works, or something of it runs in the background |
| *Waits for a Claude account* | Its account has no room; the chat goes on by itself |
| *Needs you* | Its chat asks a question, its last turn failed (also at an account's limit with [automatic switching](claude-accounts.md#automatic-switching) off, or without a gateway or an account), or a restart interrupted it |
| *Your turn* | Its chat rests: it is done, or asks in its text, which Paseo can't tell apart |
| *Not started*, *Start unclear* | The queue stands still until you press *Try Again* or *Skip…* |

**What you press.** *Merged* or *Done* closes an entry, and what waited for it may start; a chat that is done starts nothing by
itself. *Continue* sends an interrupted chat the word *Continue.* *Skip…* closes an entry whatever became of it, and asks
whether what waited for it stays or may start; what stays waits until you say in *Edit…* when it may start. *Move…*, *Edit…* and *Delete…* are there while an entry waits. *Closed* at the end lists the last 100. An
entry that was skipped before a chat was known to have its task keeps the text there.

**Room.** *Chats at once* (1 to 5, 3 unless set) counts every chat at work on the host, also those you started. *Free
memory before a start* (1 to 16 GB, 3 unless set) is asked of the host and of the box; a box with a small limit needs
half of it. Between two starts lie at least 2 minutes, so that the last one's use shows. The opened *Status* row shows
each number with what it needs. One that isn't known starts nothing, and says that it isn't known, never that there is
room or none.

**When it looks.** The queue looks by itself, with the tab closed too. While the tab is open it asks the plugin every 5 seconds
and has it measure anew when it opens, once a minute, and at *Updated 3:12 PM*. Each press names what you saw: when
another window was first, nothing is changed, the list is read again, and what you typed stays. When no answer comes, the tab
says that it isn't known whether it was saved.

**Pushes** come when the queue stands still (not while you paused it, unless the queue can't be read, as nobody knows then
that it is paused), when a restart interrupted chats, and when an entry has waited for you for 2 and for 24 hours, not when
a chat asks its question. They name the project and, where it is about one entry, its number, never its title. The settings
are saved at once, in [a file of the plugin's own](#files-the-plugin-keeps). What the queue doesn't do:
[Limits](limits.md#queue-of-tasks); who can change it: [Security](security.md#queue-of-tasks).

## The Connections page

A page of Paseo's main window, opened from *Connections* at the foot of Paseo's sidebar or on the *Overview*, from Paseo's search and from
every line of the plugin that leads to Connections; the settings have no tab for it. One thing stands in the middle: a
project, a service or bundle of Agent Vault, or a Claude account. Around it stands what it is connected to, and beside it
the list to choose from.

The page changes a project's services, its Claude account and, while the job of messages is here, its routes and its rules for
schedules set by agents. What the page reads, and what it never shows: [Security](security.md#connections-page). What
was chosen stays while the app runs, also when the theme changes or another tab was open meanwhile; nothing of it is
kept on the device or the host.

- **The list.** *Projects*, *Services* and *Accounts* choose what it holds: the projects under the Claude account they
  get (the accounts in the settings' order, projects without one last; one list while no account is listed or the
  accounts are not known), the services and bundles that projects use, by name, or the accounts. A press puts a thing in
  the middle; until then the list's first project stands there. A dot on a project's icon is its box's state
  (green while it runs, red where it does not work, else grey), a tick marks what is connected to the middle, a sign
  what needs a look. *Find a project or service* looks in all three at once, ignoring case and spaces around what is
  typed, and says how many it finds, or that nothing matches.
- **The middle.** A project's card shows its name after its [icon](#project-icons), its box's state in the Boxes tab's
  words (a press opens that tab), and its Claude account with how it gets it (such as *The active account*) and
  *Change…*. At its left stands *Can be messaged by*, at its right *Can use* and *Can message*, each with its number. A
  service, a bundle or an account has *Used by* with its projects at its right and *Change…* beside that title, and a
  press on its card opens the tab where it is set. What does not work stands first in its list, with why. A list of more than 13 shows 12 and *Show …
  more*. A press on a row puts its thing in the middle; a project Paseo no longer lists and *Within this project* lead
  nowhere.
- **Taking away and giving.** The cross at the end of a row takes that connection away, at once: the project no longer uses
  the service or bundle, follows the active account again, or may no longer message the other. A row without a cross can't
  be taken away here: *Change…* says why (such as a project that follows the active account). Taking one service of a bundle takes the
  bundle apart, as in the sheet. *Change…* at *Used by* and at *Can be messaged by* opens a choice of all projects, each
  with a switch. The page asks first where agents that work now would lose a service, or where a route has an agent of its
  own or archives. What happened stands in one row at the foot of the page, or of the choice, with *Undo*: it puts back
  exactly what was there, or says why it can't, such as after a change from another window. That row stays until the next
  change is made or until it is closed, and is gone once the page is; a change that fails says why in its place. Where
  another window changed a route right before it was taken away, nothing is taken: the page says so, and the next press
  asks.
- **What needs a look.** The head says how many things do not work (*8 need a look*), and a press opens them, each with
  its reason and leading to its project: a box that does not work, a service or bundle Agent Vault no longer has (said only
  once its list was read), and a route that does not work. Without any, the head says how many projects there are. At its
  right stands how old what the page shows is (*Updated 10:02 PM*); a press there reads it again, the services from
  Infisical itself.
- **The curves** join the middle with its rows where the page is at least 820 px wide: a use in the colour of the project's
  account, a message neutral with an arrow at the project that receives, and in yellow where it does not work.
  Paseo's `HtmlFrame` draws them behind the cards. It gets only numbers and colours, never a name, and may reach no
  address. In an app without it the page says the same.
- **The width of the page** decides what stands beside what. From 1340 px: the list, *Can be messaged by*, the middle, and
  what it uses. From 820 px *Can be messaged by* stands below the middle. From 600 px the list stands beside one column.
  Below that, as on a phone, the page is the list, then what was chosen from it, with *All connections* to go back. The
  text follows Paseo's Interface size; with larger text the page divides as a narrower one, and its columns are wider.

A route lets the agents of one project message those of another (or of their own, *Within this project*): one per
pair of projects the messages settings name, however many rules name it. Its state is decided once for this page and the
Messages tab: it works, which no pill says, or it is *Not working* (with why: two rules for one route, a rule left incomplete, messages within a project
turned off, a project without the messages service, messages not received now, or the note the server found on its rule,
such as a receiving project whose name Paseo lists for another project too, which no message can name: the server decides
a message's target by the same rule), *Off* (messages between projects are off, or the job is turned off), *Checking* or
*Not checked* (also while where the job is, or the Agent Vault settings, which say whether its projects have the messages
service, are read or can't be read, the latter when a messages service is chosen). A route that does not work says why in
its row, here as in the project's sheet, where the other words stand as pills. The Messages tab and its row on the Overview count a
route as working exactly when it works here: both check its projects' messages service in the Agent Vault settings.

While the job is not here (with routes or none, messages on or off), while messages are off and a route is set, or while a
read of the Messages tab keeps the routes from being checked, one row above the middle says so once and leads to the Messages tab. When only the
Agent Vault settings can't be read, their own row says it and leads to the Agent Vault tab, and the Messages tab says
under its switch that the routes can't be checked while those settings can't be read. Where the job is comes from the
messages document, as on every tab: the job is here from the start and until *Turn Off*.

With a project in the middle, *Change…* at *Can use*, at the account and at *Can message* opens [the project's sheet](#a-projects-sheet) at its
services, its account or its messages, the last only while the job of messages is here (not turned off).

### A project's messages

The rows *May message* and *Schedules set by agents* of [the project's sheet](#a-projects-sheet) change only what is the
project's own (its part of the messages settings, its messages service, its agent schedules), and save each change right
away; a change that can't be made says why in one line and changes nothing. While a change is saved, their controls
wait; *Done* and the X always work.

- **May message:** every other project Paseo lists with a root path, each with a switch: on, its agents may message that
  project; switching it on gives the route the agent a new route starts ([Routes](messages.md#routes)). A route that
  doesn't work says why; one that is off, being checked or not checked has a pill that says so.
  Switching a route off that switching on again would not bring back as it was (an agent of its own, *Archive when
  done*, a second rule) asks first and names what goes with it. A route that can't work however it is set, to a project
  without a root path or one Paseo no longer lists, or with two rules or an incomplete one, has *Remove* in place of the
  switch.
  No route can be added while the most routes are set, or while Paseo's providers are read, can't be read or offer none.
  A route that is on opens its agent (provider, model and mode; a provider chosen there starts at its default model
  and mode, as for a new route) and *Archive when done*, which can't be changed while the route has two rules (remove it
  and set it again). The last switch, *Agents here may message each other*, is for
  messages between its own agents, and under it stands *What agents here
  are told*, with every address in it as `<address for agents>`.
- **Schedules set by agents:** the switch *Agents may set up schedules here*; the providers, models and modes approved
  for them, each with *Remove*, and *Approve* for one more; their limits (each kept when its field is left with a whole
  number in its range); and the project's current schedules, each with *Delete…*, asked once more. While none can be set
  up whatever is set here, since the project has no root path or Agentbox doesn't do the job of messages, a sentence
  above the switch says so.
- A project without the messages service gets one sentence above *Add the Service*, which adds that one service to
  its list as the switch under *Services* would, or says why it can't before it is pressed: Agent Vault's catalog is
  read, can't be read or does not list the service, the service shares a host with one the project uses, the project
  has 50 services and bundles already (its own list or the defaults it follows), or adding it would give the project
  its own list while 1000 projects have one. Where the way on needs a control of another tab, it names the Agent Vault
  tab.

Where something would pass a limit (the most routes, the most approvals, the most projects with settings for
messages), the control is off and says why before it is pressed.

While the job is not here, both rows say so in the phase's sentence (off, being read or can't be read) with
*Open in Messages ›* and change nothing;
while messages are off they say that, and changes stay possible. Projects that the messages settings still hold settings for, and that
neither the tab's project list nor a fresh read of Paseo's lists has, stand in a list *Removed projects* below the
projects of the *Connections* page, each by its ID (an empty ID as *(empty project ID)*) with what is left of it (*May message … · receives from … ·
within the project on or off · agents' schedules on or off (at most 3)*); a press opens a dialog, which shows the same (with
how many are kept, *1 of 3*), its agent schedules and *Remove Its
Settings*, which removes its routes from and to it, its switch within it and its rules for schedules set by agents in
one save. The dialog reads Paseo's lists again when it opens. Remove waits while Paseo lists the project again, while it
has agent schedules (delete them first) and while Paseo's project or schedule list is being read or can't be read.

While a source is being read, what it gives says *Checking…*. Without a box overview (no Podman, or it failed), or when
the box list, the Claude accounts or the Agent Vault settings can't be read, what they give says so in its place, and
one row above the middle says it once and leads to the tab that says what is wrong; the page never reads an unknown
state as "no accounts" or "no services".

### Project icons

In every list of the Boxes tab, the Resources screen, the Connections page and what a row of the Scheduled runs tab opens that names a project (the
page's list, its card in the middle and the lists beside it, and the rows of the Boxes tab and the Resources screen), its icon stands before
its name: Paseo's own icon of the project, as its sidebar shows it, or the coloured initial Paseo shows
while it has none. A row of the Scheduled runs tab starts with the icon of its schedule's project, a row of the threads
screen with that of the project its agent works in. A screen reader skips it and reads the name. Paseo's icon loads the picture through Paseo's own
cache, as for its sidebar: that is Paseo's read, not a call of the plugin.
