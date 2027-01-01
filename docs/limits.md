# Limits

- Only `http`, `mcp` and `ssh` services are listed, no databases.
- <a id="ssh-services"></a>SSH services ([Setup](setup.md#ssh-services)) have limits of Infisical's own: an agent doesn't
  see what a remote command writes to standard error, the proxy doesn't check the server's host key, and an agent can
  forward ports through the server to anything it reaches. So set `AllowTcpForwarding no` and `PermitTunnel no` for the
  service's account on the server ([Infisical](https://infisical.com/docs/documentation/platform/agent-vault/ssh.md)).
  - **Output gets lost once a command's input has ended** (`ssh ... </dev/null`, `ssh -n`, a pipe that is done). From then on
    the proxy waits 3 seconds for the rest of the output and up to 3 more for the exit code, then closes the channel
    (`handleChannel` in `packages/pam/handlers/ssh/proxy.go` of Infisical's CLI). A command that goes on for more than 6
    seconds after it ends with exit code 255 and without its later output. One that ends between 3 and 6 seconds may lose
    its last output, up to 2 MiB, **with exit code 0**: the exit code overtakes output the proxy still holds. With
    the input open everything arrives. Tried on 2026-12-30 with CLI 0.46.4.
  - So keep the input open, copy files with `scp` and compare checksums on both sides, and run a long command in the
    background on the server, with its output and exit code in files to read later. The agents' instructions say so.
- The plugin reads at most `MAX_CATALOG` services of the catalog (`shared/rpc.ts`, which says what reading that many
  takes of Infisical's [read limit](infisical-api.md); real catalogs hold tens). The count is Infisical's, other kinds
  of services included. A catalog that lists more is not read at all: the panel shows the read's error with the
  count, and once the last list read is a minute old, new sessions fail until the host's identity is granted fewer
  services.
- Two services with an identical host pattern entry (`host:port`, port 443 when omitted) cannot share a
  session. The settings and the panel do not let you switch on the second single service and say why, also when
  another window assigned the first one meanwhile. A service that a whole bundle brings in is left out when it
  shares a host with a service already assigned, also when it joins the bundle later; its own row and the bundle's
  name it.
- A session holds at most 50 services, and an assignment at most 50 entries; a whole bundle counts as one.
- Whole bundles are matched by name: after renaming a bundle in Infisical, switch it on again under its new name.
- Assigned services and bundles that are no longer granted are left out of new sessions and listed in the panel.
- <a id="paseos-reload"></a>Paseo's reload of a chat (its menu, or `paseo agent reload`) reads the whole conversation
  before it answers. With Paseo 0.22.4 and Claude we measured 1 second for 40 MB, 3 for 120 MB, and 18 to 57 for 420 MB,
  more on a busy computer; the CLI gives up after 60 seconds, while the reload goes on. So the plugin never reloads a
  Claude chat by itself to give it another session ([How an agent changes over](reference.md#what-it-does)).
- <a id="huge-old-chats"></a>A message to a closed chat makes Paseo read the whole conversation before it answers, and
  Claude Code then reads it once more. With a huge one the app may show *No response to send_agent_message_request after
  150000ms*. The message arrives all the same and the chat answers later: don't send it again, or the chat gets it twice.
  Only a daemon that ends while it still reads loses it ([Paseo's issue](https://github.com/getpaseo/paseo/issues/15145)).
  We measured Paseo 0.23.0 alone at 10 seconds for 400 MB in 62,000 entries and 55 in 395,000, more on a busy computer.
  Paseo reads an archived chat twice, and compacting a chat doesn't shorten the read. A new chat for the next task does.
- <a id="start-socket"></a>The starts of an agent's process ask the plugin over a socket in its data folder. Linux takes no socket path over 107
  bytes, and the plugin needs 9 of them for a moment: with a path of that folder longer than 86 bytes chats keep the session and the Claude account they were opened with, the log says so, and Paseo's
  reload gives them another.
- An agent's instructions name no service: they are the same at every open, so a chat keeps its cached prompt and the
  model's earlier thinking. `AGENTBOX_SERVICES` in its environment names the services of its process, so an agent that
  doesn't look there doesn't know them. A plugin release that changes the instructions still changes them once for each chat.
- A plugin reload (also an update) or daemon restart ends all sessions. Paseo then reopens a chat before its next
  message with a new session; a running step is not interrupted. While something the chat started still runs in the
  background, such as a server or a subagent, or while its provider says that the process may not end, as Claude's does
  with a wakeup or a job planned, Paseo doesn't reopen it, as that would end it too: the chat goes on without access,
  and gets it back with the first message after that has ended. *Agentbox* in the workspace shows *Restart needed* for
  such a chat within half a minute of its next message, where something runs in its background. *Reopen Agents* there
  doesn't wait: Paseo then reloads the chat (above), which ends what runs in the background. A chat Paseo keeps for
  anything else isn't shown there: reload it in Paseo.
- The plugin sets `http.<address>.sslCAInfo` for Git, not `http.proxySSLCAInfo`. An `https://` proxy therefore
  needs a certificate the agent's system already trusts.
- The host ID is the machine name plus a hash of the Paseo home's path. Two daemons on machines with the same
  name and the same Paseo home path get the same ID, so each one's start revokes the other's sessions as
  leftovers. Give such machines different names.
- Paseo reports an untrusted workspace after creating it (`workspace.create.after`) and does not wait for
  plugins. A launch that comes right with the creation can start before the mark is recorded and get a session.
- <a id="proxy-ca-in-a-box"></a>The proxy CA reaches a box when it is made or set up again. Press *Set Up Again* for
  each box made before the plugin had a CA (such as before Agent Vault was connected: its row in the *Boxes* tab and the
  *Overview* say so once its project gets services), after a change of a file set by hand, and in box mode after every
  change; until then its agents don't trust the proxy's new certificate. Outside box mode a renewed CA the plugin
  fetched itself reaches a box when the box is stopped and started again, as *Restart* does. The connection test stores
  the CA it fetched from the saved proxy URL, also before the plugin has applied that URL.

<a id="paseo-version-checked"></a>

- Paseo checks the plugin's least Paseo version (`requirements.paseo` in `paseo-plugin.json`) when the plugin is
  installed, when it is updated and each time it loads. An install or update that does not fit is refused, and an update
  leaves the plugin as it was. An installed plugin that no longer fits, after Paseo is downgraded, does not load:
  outside box mode Paseo then starts agents, terminals and commands on the host, without a box, until Paseo is updated
  again. An app older than that version does not show the plugin's pages; the daemon's part still runs. The checklist
  *Setup* checks what the plugin needs, that every enabled provider applies the launch wrap, rather than a version
  number ([Recommended hardening](hardening.md#standard-paseo-wrap)).
- Claude accounts: a limit is seen only after an agent's turn has failed, subagents' limits are not seen on their
  own, the first answer after a move takes longer, and each check starts an idle account's 5-hour window. See
  [Claude accounts](claude-accounts.md#what-is-not-reliable).

- The *Boxes* tab lists only the plugin's own boxes, with their preview addresses. A starter of your own that wraps the starts
  can't report its boxes or their addresses to it; its agents are told of `PREVIEW_URL` and `PREVIEW_URLS` all the same.

## Messages and scheduled runs

- This plugin replaces Switchboard: do not install Switchboard on a host where this plugin runs. The job of messages
  and scheduled runs is this plugin's from the start (until *Turn Off* on the *Messages* tab); the plugin does not
  look for Switchboard, so both would then do it.
- While messages are on with a listen address and port set, the plugin does the job only once that port is its own:
  while another program holds it, none of the job is done, tidying up scheduled runs included, and the *Messages* tab
  says so.
- Right after a start with messages on and a listen address and port set, the port counts as not the plugin's until it
  has tried to bind it: for that moment no run is tidied up and no agent gets a badge, and a change (the service token,
  the delete of an agent schedule) waits for that bind.
- Each scheduled run is handled at most once, also across restarts; right before each step (the push, the archive
  of the run, the archive of its workspace) the run is read again, and when anything changed or Paseo does not answer
  in time the step is not taken and the log says why. Paseo has no lock, so two short windows remain: a change made
  after that last read (a schedule switched off, a reply sent to the run) is not seen, and an agent that starts in a
  run's workspace right before the workspace is archived is not seen.
- Paseo's *Archive on finish* of a schedule cannot be read by a plugin. While it is on, Paseo archives every run
  itself, also a report, and no push comes; the *Scheduled runs* tab asks about it once Paseo archived a run before
  this plugin read it.
- A reply waiting behind a running turn of the agent that sent the message reopens that agent if it was archived
  meanwhile.
- An agent a message started stays open when its turn ends before its last reply was answered, as when it sends that in the
  background: its next completed turn archives it, or you do by hand. So does one whose fifth and last reply Paseo
  refused, as it can send no other: read its answer there and archive it by hand.
- A create of an agent schedule whose outcome is unclear (no usable answer in time) counts toward the project's cap for
  two of the CLI's time limits, then only once Paseo's list shows it. A project can therefore go over its cap until the
  list shows the schedule: when Paseo carries out a create after that time, and when one is under way while the
  plugin restarts.
- Rarely, an agent a message started stays open in the target project: when the plugin stops while it handles the
  message, or when Paseo refuses to archive it (the log says so). Whether it can still reply, its thread record
  decides (invariant SX7); archive it by hand.

## Queue of tasks

The plugin can start chats for a list of tasks one after another, set in the [*Queue* tab](reference.md#the-queue-tab).

- It runs in box mode alone.
- Who signs in to Paseo through a plugin can neither see nor change the queue, whatever the account may do:
  Paseo tells such a call apart from an app's ([Security](security.md#queue-of-tasks)).
- It starts Claude chats only, as the plugin knows no limits of another provider.
- It holds starts back; it ends nothing. Room is what is free at the moment of a start: chats at work may need more memory
  together later, and one started by hand between the count and the start makes one more than the limit.
- What isn't known starts nothing. Where the Claude gateway's answers leave out the numbers of a limit, or no check can be
  made with the chosen model (an alias such as `opus`), the account's room is never known, so the queue never starts
  anything.
- A chat that is done and one that asks its question in the text look the same to Paseo. So an entry keeps its place until
  its owner closes it, and with as many of them as the limit of chats nothing more starts.
- A restart of the daemon ends what a chat had running in the background, such as its wait for a CI run. Nothing but the
  owner tells such a chat to go on.
- One process of the plugin has the queue at a time. After a reload the new one takes it over once the old one has ended,
  at its next look: up to a minute later.
- A push about an entry is sent once or not at all: one lost on the way is not sent again. That the queue stands still for
  another reason, such as the setup or the gateway, is told once more after each restart of the plugin for as long as it
  lasts. While the queue is off, or its settings can't be read or are not valid, nothing is told of its entries.

## Boxes: what Paseo runs on the host

Checked in the code of Paseo 0.21.1 (`@getpaseo/server`). A box only covers what Paseo starts through a hook with a
launch wrap. These run on the host as the daemon user, and no plugin hook reaches them, but where an item says so:

- Provider checks. Paseo starts each provider's command on the host: Claude Code and Codex by default, or the
  program the provider's `command` setting names instead (`agents.providers.<id>.command`, which also reaches every
  case in this item and the next). It looks the command up on the host (`which`, then `--version`) and refuses to
  open an agent whose command it does not find there. The model lists, `codex app-server` for archive and import, and
  `--version` run unwrapped; before each query, `claude --version` runs in the project folder.
- Draft agents. While the app lists the slash commands of an agent not yet started, Paseo starts Claude Code
  unwrapped in the project folder, and Claude Code reads the project's settings there. For Codex, listing the slash
  commands or the controls starts `codex app-server` unwrapped and has it read the project folder's configuration and
  skills. In box mode the guard box mode's setup puts before each provider's command runs all of them, and the
  provider checks of the item before, in the neutral box `none`, which holds no project folder (invariant BM12;
  [Security: Box mode: what a project names](security.md#box-mode-what-a-project-names)). Box mode runs no other provider (the next item).
- Providers but Claude Code and Codex. Paseo 0.23.0 turns on copilot, opencode, pi and the providers
  of its built-in plugins (antigravity, fx, goose, hermes, hoplite, muse, mistral-vibe) by itself and asks each whose program it finds on the
  daemon's `PATH`, without a hook: its version, its models, and for an ACP agent `initialize` and `session/new` with
  the project folder as its folder, or opencode's shared helper server. An ACP agent also gets file reads and writes
  in the daemon without a check of the path (`readTextFile`, `writeTextFile`; Paseo does not hold it to its own
  `fs: false`). Box mode runs only Claude and Codex (invariant BM33): its setup turns every other provider off in
  Paseo's config, also one the config names itself, and the starter refuses to start while one is on, by Paseo's
  default too, or while claude or codex is on without the guard. Three limits stay:
  1. Paseo's usage sources for OpenCode Go, omp and Codex (built-in plugins `opencode-go-usage-source`,
     `omp-usage-source` and `codex-usage-source`) call `opencode --version`, `opencode auth export --standalone`,
     `omp usage --json` and `codex app-server` by name on the daemon's `PATH`, without a hook and whatever the provider's
     switch and guard; Codex only where the daemon's own Codex folder is there without an `auth.json`, to ask for a login
     in the keyring. Only `daemon.usage.enabled: false` stops
     them, which also hides the usage of Claude and Codex, so box mode keeps the usage on. Such a program runs as the
     boxes' user in the daemon, so it must be one the host user installed: no folder of the daemon's `PATH` is one a
     box could put a program into (setup and the starter refuse such a folder, and the plugin's program check every
     start, invariant B26; the box mode setup test checks the daemon's `PATH` and that opencode runs only for the
     usage).
  2. A provider another plugin registers is not in Paseo's config, so setup cannot turn it off and the starter does
     not see it. The setup's check "Paseo can wrap starts" is red in box mode while Paseo lists it as on, which
     closes every start of the plugin, not Paseo's own probe of it: turn it off, or remove that plugin.
  3. The starter checks the config only at each start, and Paseo takes a provider turned on while it runs (the
     checklist closes the plugin's starts then, as in 2).
- Paseo's own Git. Paseo runs `git` in every project and worktree folder: at start, every 5 minutes, on file changes,
  a `fetch` every 3 minutes, and for commit, merge, pull, push, checkout, stash and worktree actions, which an agent
  can start too through Paseo's tools `create_workspace` and `archive_workspace`. Git reads the repository's own
  configuration, so filters, hooks, `core.sshCommand` and `credential.helper` written by an agent run on the host.
  Paseo turns off `core.fsmonitor`, external diffs and text conversion, and allows a bare repository only when named.
  No setting turns Paseo's Git off, and a plugin cannot change which `git` it starts or its environment.
  `GIT_CEILING_DIRECTORIES` does not stop it: Git still finds the `.git` of the folder it starts in. Git's check of
  the folder's owner ("dubious ownership") does not stop it either: Paseo sets `GIT_DIR` itself for some calls, and
  with `GIT_DIR` set Git skips that check. In box mode the plugin's git wrapper runs that Git in a Landlock sandbox
  ([Security: Box mode: Paseo's own Git](security.md#box-mode-paseos-own-git)), which also ends installs and updates of
  [plugins from a Git source](setup.md#box-mode-plugins-from-a-git-source).
- `paseo.json`. `worktree.servicePorts.portScript` runs as a program each time a service script starts. It goes through
  the hook `command.run.before` with purpose `port`; `worktree.setup` and `worktree.teardown` go through the same hook,
  scripts and worktree terminals through `terminal.create.before`. A service starts from the app, the CLI, or an agent
  through Paseo's tool `start_workspace_script`; creating a worktree or starting the daemon starts none. Box mode runs a
  Paseo patched so that a `portScript`, a terminal and a `worktree.setup` or `worktree.teardown` command run only behind
  a plugin's wrap and are refused without one, so the hooks are not their only cover: without the plugin (turned off,
  reloading, crashed) they fail in box mode instead of running on the host; while Podman is missing, the plugin refuses
  every start, also outside box mode ([Security: Box mode: what a project
  names](security.md#box-mode-what-a-project-names)).
- Worktrees. The built-in plugin `worktree-include` copies the files listed in `.worktreeinclude` into each new
  trusted worktree and follows a link at the source, so a link to a host file puts that file's content into the
  worktree. It cannot be turned off. A new worktree also gets a copy of the source's `paseo.json`, following a link the
  same way. In box mode no link on a data root is followed (`nosymfollow`), so nothing outside is copied.
- Forge lookups. To find a project's forge, Paseo runs `ssh -G <host>` with the host taken from the project's remote
  URL, and `gh` or `tea` in the project folder, all on the host as the daemon user and outside the git wrapper (only
  the `git` that `gh` starts itself goes through it). `ssh -G` reads the daemon user's SSH configuration and prints
  what it resolves for that host; it connects nowhere and runs no `ProxyCommand` or `LocalCommand`. A host that
  starts with `-` is taken as an option and leaves no destination, so ssh stops with its usage text; `Include` and
  `Match` are refused as `-o` options, and a host with shell characters is refused (checked with OpenSSH 10.0p2).
  `gh` and `tea` read their own login from the daemon user's home and call the forge's API with it. This counts as a
  limit, not a hole: an agent picks the host name these programs see, not what they run.

Paseo's agent tools (`list_agents`, `get_agent_activity`, `send_agent_prompt` and the others) reach every agent on the
host, and Paseo 0.21.6 turns them off only per provider (`agents.providers.<id>.paseoTools.enabled`) or for the whole
daemon (`daemon.tools.enabled`), not per agent (upstream getpaseo/paseo#10925): box mode turns them off for each
provider behind the wrap, so no agent of those providers has them, also one outside a box. Outside box mode the plugin
turns the global switch off when you press *Turn Off…* and confirm, and changes nothing else in Paseo's settings; a
daemon started with an option for its tools takes that option again at its next start.

In either mode, while a provider behind the wrap has them on, also when turned on while the daemon runs, the setup's
check "Paseo's agent tools off" is red and every start is refused ([Recommended
hardening](hardening.md#simple-agent-tools-off)). Only the running plugin checks this: while it is turned off, reloading
or crashed, an agent opened with the tools on can have them, in box mode until the starter's next start refuses.

The global switch counts for every provider: in Paseo 0.21.6 (`dist/server/server/` of `@getpaseo/server`)
`bootstrap.js` sets `initialInject = mcpEnabled && initialTools.enabled` and hands it to
`agentManager.setPaseoToolsEnabled` and `setAgentProviderToolsEnabled` (the latter drops the tool catalog of plugin
providers), and `syncAgentToolsState` does the same on a change at run time; `agent/agent-manager.js` then gives every
session the policy `{ enabled: false }` in `prepareSessionConfig`, so `isGeneralPaseoToolsEnabled` is false and
`resolveSessionToolSupport` delivers the tools neither natively nor over HTTP. One exception holds for either switch: a
session with voice active gets the tools anyway (`generalEnabled || voiceActive` there).

<a id="attachments"></a>

Paseo keeps the files attached in the app in one folder for all projects. Outside box mode every box mounts `uploads`
read-only, and the plugin takes the right to list it from everyone but the daemon's user. Where the file system keeps the
folder's mode all the same, as some network and FAT ones do, every box can list it, and the daemon log says so at each
start. A file in it opens in a box as far as the daemon's umask lets others read. In box mode every built-in box
mounts Paseo's two attachment folders, `uploads` and `paseo-attachments`, read-only with mode `0300`, as Paseo 0.21.6
keeps attachments only there and does not keep them apart by project (`file-upload/index.js` of `@getpaseo/server`;
[Setup: Box mode: built-in boxes](setup.md#box-mode-built-in-boxes)). A box lists none of them, but two limits stay:

1. Paseo never removes old uploads. A path that once stood in a prompt stays readable for every box that knows it.
2. In box mode images for Codex lie under the sha256 of their content. So a box can check whether an image it already
   knows was attached anywhere.

After box mode's `setup.sh off`, schedules come back as `on` copied them, with their `nextRunAt` from before `on`: a
run that fell due while box mode was on runs once after `off` ([Setup: Box mode: set up and back](setup.md#box-mode-set-up-and-back)).

After `off` and `on` again a box can get its old home back with the agents' login and chats, but Paseo's own list of
chats, its projects and settings from the earlier box mode do not come back: they lie in the `PASEO_HOME` that `off` moved
aside, which the boxes' user could have changed, so nothing reads it ([Setup: Box mode: set up and back](setup.md#box-mode-set-up-and-back)).

In box mode, checking a pull request out into a worktree and creating one from the app do not work: Paseo needs the
GitHub CLI (`gh`) with access on the host for both. The push before a new pull request works.

In box mode, pull, push and fetch from the app run in the project's box ([Security: Box mode: Paseo's own Git](security.md#box-mode-paseos-own-git)):

- The app's ahead and behind can be about 18 minutes old. *Refresh* does not fetch: Paseo only reads the local state
  again. *Fetch*, *Sync*, a pull or a push runs at once.
- For a folder Paseo lists no workspace for, Git runs without a session: public repositories work, others fail with a
  sentence. The same when Paseo's list of workspaces cannot be read or has more than 10,000; the sentence then says that
  the workspace could not be looked up.
- After a start of the plugin it asks Paseo nothing for up to a minute: it begins as soon as an app is connected (one says
  so by itself, also after a restart of the plugin) or something has started, else once the minute is over. Until then
  a pull or push (one through Paseo's CLI, say) fails with a sentence that says what to do, nothing is fetched, agents
  that wait for a Claude account wait on, and messages between agents are refused (503, try again later). It waits
  because Paseo does not say when it knows the plugin's hooks, and an agent opened before would start without its box
  and session. Should other plugins listed before it take longer than that to start, such an agent would still do so.
- A remote over SSH gets no access: the project's session works over HTTP and HTTPS only, and the built-in box image has
  no `ssh`. A pull or push then says to give the remote its `https://` address.
- What kept Git without access is said only for a failure Git itself puts down to the access: HTTP 401, 403 or 407, a
  login it cannot ask for, or SSH's refusal. A repository the server calls "not found" (404) counts as Git's own error,
  as a typing error in the address looks the same.
- A pull, push or fetch ends after 110 seconds, the wait for another one of the same project included. A large one runs in
  a terminal of the project.

Paseo's update button works in box mode only through box mode's updater ([Setup: Box mode: Paseo's update button](setup.md#box-mode-paseos-update-button)); without it the button shows npm's error, as the daemon cannot change the Paseo install. With it:

- It updates only to `latest` or a release `x.y.z` that the registry names, never below `FLOOR` in `box-mode/paseo-updater.mjs`
  (the oldest the plugin runs on) and never below the installed version. A nightly only
  with `--allow-nightly` in the unit and by its number. Paseo's button asks for the channel of the installed version:
  from a release for `latest`, from a nightly installed by hand for `nightly`, which the updater never takes, so it
  refuses. Don't go back to 0.22.4 on the same `PASEO_HOME`: 0.23.0 moves the workspaces and chats into `paseo.db` and
  renames the old files to `*.migrated`, so 0.22.4 finds none of them.
- It refuses a version the patch does not fit or whose patched port allocator is not in
  `box-mode/allocator-sha256.txt`: until the plugin follows a new Paseo, the button shows that refusal.
- One request at a time, one line of at most 64 bytes, read within 5 s, 240 s for one update (Paseo waits 300 s), at
  most 30 requests a minute (the button sends three), at most 4 connections at once; the unit holds the updater to
  1536 MiB of memory and 256 tasks.
- The swap needs `mv --exchange` (GNU coreutils 9.5 or later, Linux 3.15), and the stage and the install on one file
  system (the stage lies in the npm prefix). Without it the update is refused and nothing changes.
- A worker of the daemon restarted from the files on disk runs the new version right away, without the starter's
  check; the updater has checked the same allocator before the swap.

The launch wrap itself:

- Claude Code and Codex both take the wrap and both take an appended system prompt.
- Paseo asks the plugins' `agent.open.before` hooks in the order of their ids, and the first wrap set stays. When a
  later plugin sets a different one, the open fails, and no plugin is told: there is no
  event and no agent state for it.

## Inside a built-in box

A built-in box runs with a seccomp profile that blocks new namespaces ([Security: Seccomp profile of the boxes](security.md#seccomp-profile-of-the-boxes)). In such a box:

- `unshare` in every form fails with "Operation not permitted", and a `clone` with a namespace flag fails too.
- Sandboxes that need namespaces do not start: Claude Code's own sandbox (`bwrap`) and Bubblewrap in general, and
  Podman or Buildah inside the box. Switch Claude Code's sandbox off in a box; the box is the sandbox.
- After a hard end of Paseo's daemon (a crash, `kill -9`, memory that ran out) an agent's process in the box goes on by
  itself for a while, at least until the answer it waits for is there. Paseo shows the chat as closed meanwhile, and
  *Set Up Again…* says that the box is in use. Wait a few minutes before you go on with that chat. A normal restart of
  Paseo ends it at once. Where the whole service was killed hard, not only the daemon, a restart doesn't: what ran in the
  boxes goes on until *Force Stop…* or *Force Update…* there.
- Outside box mode Paseo can read a Claude chat only after the box has opened it, as Claude Code closes its folder of all
  chats at each start. The plugin has the box do that when you go on with a closed chat, and starts a stopped box for it.
  Where that fails or takes longer than about ten seconds, or another chat of the box starts in that very moment, Paseo
  refuses the message with "EACCES: permission denied": send it again. The daemon log says what failed. A stopped box
  is not started for an archived chat: where Paseo has not kept its history itself, start the box to see it. In box mode none of this applies.
- Chromium's sandbox is unchecked (Chromium is not in the box image); it most likely runs only with `--no-sandbox`.
- Codex's own sandbox on Linux is unchecked in a box.
- Processes, threads (Python, Node workers) and `npm` run as before (measured, and checked by invariant B31's test).
- A box's memory limit ([Setup](setup.md#built-in-boxes)) is a ceiling for that box, not a share: the limits of all boxes
  together may be more than the host has, and boxes that use it all at once slow the host down, until Linux ends programs, not
  always the ones that took the most. Programs in a box still see the host's whole memory (`free`, `os.totalmem()`) and may plan
  with it.
- The box's network is always rootless Podman's pasta, also where `containers.conf` names slirp4netns: a host without
  a recent enough pasta cannot start a built-in box ([Setup](setup.md#built-in-boxes) names the release and what the
  box and the start say). `host.containers.internal` and its address 169.254.1.2 reach nothing on the host, and neither does the
  gateway's address. In box mode with its network guard, no address of the host does: a service on the host is not
  reachable from a box, except DNS at Tailscale's service addresses (invariant BM36,
  [Setup](setup.md#box-mode-the-network-guard)). The connection test names a proxy there; a Claude gateway there nothing
  names. Without the guard, a box
  reaches each of the host's addresses outside loopback where something listens.
- A file that shared its content with another one through a hard link is a copy of its own there ([Setup](setup.md#built-in-boxes)),
  with its content, mode and times but without its extended attributes, such as a comment set with `setfattr` or an access list set
  with `setfacl`: Node can neither read nor write those. Without its access list, the file's group may do what the list allowed
  others at most. To keep them, give the file such a copy yourself before you press *Create Box*:
  `t=$(mktemp -- file.XXXXXX) && { cp --preserve=all -- file "$t" && mv -fT -- "$t" file || rm -f -- "$t"; }`.

<a id="box-languages"></a>

With [languages](setup.md#box-languages) in the boxes:

- **Memory.** Each chat of Claude Code runs language servers of its own. In large projects one took up to 1.5 GB for
  TypeScript and 1.9 GB for Go; the box's memory limit holds for all of them together.
- **Each new image loads them again**, as a build takes nothing from the one before, and one language that fails to load or
  build fails the whole build: the boxes then stay as they are.
- **The LSP Enforcement Kit refuses** a `grep` for a symbol in the shell until Claude has loaded its LSP tool or asked the
  language server in that session, and lets it through after the second refusal. The kit tells Claude at the start to load
  that tool; a session that does so sees no refusal. It also refuses the first read of a large file as a whole; the same
  call goes through the second time.
- **In a terminal Claude Code may offer its official plugin** for a language the box has, such as `gopls-lsp` after the first
  edit of a `.go` file: it goes by the program in the image and doesn't count ours. Choose *Not now* or *Never for this plugin*:
  the language server runs already.
- **Right after its start** a language server may find nothing yet, or only the import: Rust and TypeScript gave the right
  place at the second question.
- **The kit goes by the image, not by a box's own settings.** Where the file of a
  [single box](setup.md#built-in-boxes-rules-per-box) turns one of the languages' plugins off, the kit should still refuse those
  two `grep` in each session of a project in that language (by its code, not tried): turn it off there too. An official
  language plugin your own managed settings switch on is unknown to it, unless the image has the plugin of that language too.
- **An admin's `strictKnownMarketplaces`** has to allow the image's folder,
  `{ "source": "directory", "path": "/usr/local/share/paseo-agentbox/marketplace" }`. Without it the boxes have the tools, but Claude has neither the language servers nor the kit, also when Claude Code's official
  marketplace is allowed. `allowManagedHooksOnly` turns neither off ([Security](security.md#box-languages)).
- **The languages' plugins, the kit, the tools and the language servers change only with the image**, also when Claude Code's
  official plugin for a language does.
- **The kit of your own beside ours.** A key for it in `managed-settings.json` keeps the plugin's out. One in the file of a
  [single box](setup.md#built-in-boxes-rules-per-box) alone comes on top of it, so that box has both.
- **Python:** the server finds a project's packages only with its `.venv/bin` in the `PATH`.
- **Rust** comes without `rustup`: a `rust-toolchain.toml` changes nothing.
- **C#** has one .NET SDK, version 11. A program made for an older .NET starts on it (`DOTNET_ROLL_FORWARD=Major`). It needs
  an x86-64-v2 processor, which some virtual machines don't show: the build then fails at the languages, and the daemon log
  says so. Turn that language off, or give the machine a newer processor model.
- **TypeScript:** the server runs on TypeScript 6, also in a project with version 7, which lacks the program it needs.
- **An own Containerfile whose last stage starts elsewhere** and copies everything from `BOX_IMAGE` has the tools, but not the
  image's label: the app says that the languages are missing.
- **An app still open with version 1.1.0** doesn't know the setting: when it saves another of the boxes' settings, no language
  is chosen any more.
- Tried with Claude Code on x86-64 alone, with Podman 5.4 and Claude Code 2.1.358. On ARM only the build and one answer
  of each language server are tried, every night in CI with the Podman of Ubuntu 26.04, as on x86-64, but not Claude
  Code with them. With Podman 4.2 and on another Debian than the image's now nobody has run it: there only the files,
  their checksums and the instructions were checked.
- **Several users with Paseo on one host:** the preview ports are the host's. While a box stands still, also after its
  idle stop, a box of another user can take its port, and then it doesn't start any more: the start names the port.
  Stop what uses it, then start the box; or choose *Set Up Again…* (*Create Box* where the box is deleted), which gives
  the box the next free port and says its new address. Its login, files and chats stay; bookmarks and forwards that name
  the old port don't reach it any more. An update never changes the port: it fails and names it. The same holds for any
  program that takes a port from 27500 to 27599, from 27100 to 27499 (several previews) or from 47100 to 47199 (older boxes).

## Files of a box

What the [*Files* screen](reference.md#the-files-of-a-box) can't do:

- **Files over the limit** go neither up nor down: 100 MB unless you set another, up to 5 GB (*Largest file in Files* in the settings of
  the *Boxes* tab). A file goes in parts of 1 MB, each its own call, so a large one takes a while: 1 GB is 1024 calls. A download is
  held in the browser's memory until all of it is there, so a very large one can fail there; an upload is not.
- **Whole folders** can't be downloaded as they are: select the folder and press *Compress…*, then download the archive.
- **What a browser leaves out of an uploaded folder:** Chromium (tried) leaves out links always, and with *Upload Folder…* folders with
  nothing in them; it tells the page nothing of either. Others may differ. A dropped folder brings its empty folders along. No browser tells which files are programs, so a new
  file isn't executable (`chmod +x` in a terminal of the box); one that replaces another keeps that one's rights. Its date is that of the upload.
- **One folder per dialog:** a browser's folder dialog takes one. Drag several onto the screen instead.
- **Many files:** up to 500 small files, together 1 MB, go in one call. Thousands still take a while; for a whole
  repository `git clone` in a terminal of the box is faster.
- **More than 50 files** can't be downloaded at once: while Chromium asks whether Paseo's page may download several, it keeps
  only 50 waiting and drops the rest, also after *Allow*. Press *Compress…*, then download the archive.
- **Several downloads:** a browser may ask before it takes the second file from Paseo's page. Until you allow it, while it
  still asks or because you blocked it, no later one arrives, nor does one from a file's own row. It tells the page nothing of
  it, so the screen says only what it handed over for saving, and after a download from a file's own row nothing at all. If a
  file is missing, allow several downloads for Paseo's page in the browser and press *Download* again.
- **Much to compress:** an archive has to be done within about 12 seconds, else nothing of it is kept. Pack larger folders in a
  terminal of the box (`tar czf shop.tar.gz shop`). A socket, which `tar` leaves out, a
  file in a marked folder that is gone by then, and a file that changes meanwhile, which is packed as it was read, are named
  afterwards. A file the box's user can't read, or a marked entry that is itself gone by then, ends it without an archive.
- **The *Box files* tab** ends what runs when Paseo puts its workspace away: after about 10 minutes in other workspaces, or once more than 10
  are open (Paseo 0.23.0). For a long upload stay in that workspace.
- **Moving** goes only within one of the box's folders: from the project to the home, download and upload, or use a terminal.
  A folder mounted from another disk below them counts as another one too.
- **Paseo's phone app** gives a plugin no way to pick or save a file: there the screen lists, renames, moves, compresses and deletes,
  and says that uploads and downloads need Paseo in a browser.
- **A box that is stopped** shows no files: the box itself reads them, so it has to run.
- **An upload whose connection is lost** waits and goes on at the same part once Paseo answers again, for about an hour. The page
  has to stay open: a closed or reloaded one can't go on, and a new upload begins at the start. A small file (up to 1 MB)
  that was to replace one stays out then when the one in the box was changed within about a minute before the upload or later; upload
  it again.
- **An upload cut off half way** (the page closed, no connection for too long) leaves a hidden file `.agentbox-upload-…` beside its place. The
  next upload into that folder a day later or more removes it; you can delete it sooner. The same goes for an archive.
- **A name that is no readable text** (not UTF-8) is only counted. Rename such a file in a terminal of the box.
- **More than 1000 entries in one folder:** the first 1000 are listed, folders first, then by name. *Select All* marks only those.
- **At a rename, move or upload in the same moment** as a program of the box makes a file of that name, what is there stays; only on a file
  system without hard links, and for a file that belongs to another user, a very short moment is left in which the other file is
  replaced.

## Snapshots of a box

What the [snapshots](reference.md#the-snapshots-of-a-box) don't do:

- **They are no backup.** They are on the same disk as the project folder: a broken disk takes both.
- **Git's own folder is in none.** Commits, branches and the index stay as they are when one is restored; files come back
  as changes Git sees. A commit that is lost is not in a snapshot, but its files are.
- **What a command makes again is in none,** such as `node_modules`, `.next` or a Python environment. After a restore that
  changes a lockfile, run the install command again.
- **Files over 100 MB** are left out, and so is what the box's own user can't read. The opened row says how many.
- **Not one moment:** the files are read one after another, so what a program writes meanwhile may be in it half done, a
  database above all.
- **Restoring under agents at work** changes files they are at. A file that changes in the moment it is to be brought back
  stays as it is, but for the very short moment between the last look at it and its replacement.
- **A restore cut off** by a restart of the host leaves some files back and others not, and at most one file named
  `.agentbox-…` beside them. Restoring the same snapshot again finishes it and removes that file; among the chats
  it stays until you delete it.
- **A file with several names** (hard links) comes back as one file per name.
- **At most 200,000 files and folders** per box, without what is left out. The first snapshot reads all of them, later
  ones only what changed.
- **The shared box** has none, as it has no project folder.

## Box mode: what the network guard costs

The network guard is a firewall rule on the host; what it drops stands in [Setup](setup.md#box-mode-the-network-guard).
It matches the host user's processes, not pasta alone: a match by cgroup would be resolved when the rule loads, and the
cgroup of the host user's Podman service is made anew at each of its starts, so the rule would stop matching without
anyone seeing it. So the host user's own programs reach the host only over loopback too: `ssh` or `curl` to the host's
own LAN or tailnet address fails, `localhost` and `127.0.0.1` work. At Tailscale's service addresses they too reach only
DNS: neither the web client nor Taildrive. The daemon runs as the boxes' user and is not matched; the host user's
`paseo` reaches it over loopback while the daemon listens there or on `0.0.0.0` (box mode's tests run under the rule in
CI; a daemon on a tailnet address alone is out of its reach), and the relay goes to an address outside. Other machines
reach the host as before: the rule matches only connections that start on the host. Boxes lose every service of this
host that listens outside loopback, also one they should reach, such as a Git server, Infisical, a proxy or a DNS
resolver on this host's own LAN or tailnet address: run such a service on another machine. A name server in the host's
`/etc/resolv.conf` on loopback (such as systemd-resolved's `127.0.0.53`) still answers the boxes.

## Box mode: what the kernel must offer

The box mode starter (`box-mode/paseo-daemon.sh`) runs the daemon as the box's uid in the user's rootless user
namespace, with each data root mounted again with `nosymfollow` and `noexec`. It needs, and checks before it starts anything:

- User namespaces: `user.max_user_namespaces` above 0 (`/proc/sys/user/max_user_namespaces`). Without them: "Box mode
  needs user namespaces (user.max_user_namespaces is 0); nothing was started."
- `nosymfollow` mounts, Linux 5.10 or later. Checked after mounting, in `/proc/self/mountinfo` of the daemon's mount
  namespace. Without them: "Box mode needs nosymfollow mounts (Linux 5.10 or later); nothing was started."
- Landlock, ABI 2 or later (Linux 5.19): `landlock` in `/sys/kernel/security/lsm`. Without it, or when that file
  cannot be read: "Box mode needs Landlock in the kernel (not in /sys/kernel/security/lsm); nothing was started." A
  container without securityfs is refused this way even where Landlock would work. ABI 1 is refused by a trial run of
  `setpriv --landlock-access fs:refer true`: "Box mode needs Landlock ABI 2 or later (Linux 5.19); nothing was
  started." The git wrapper needs `refer`: under ABI 1 Landlock forbids every rename into another folder, and git's
  branch rename fails (measured with Git 2.47; commit, merge, stash, worktree add, move and remove, `gc` went).
- `setpriv` from util-linux 2.41 or later (its Landlock options and `--seccomp-filter`). Older: "Box mode needs setpriv
  from util-linux 2.41 or later (found <version>); nothing was started."
- The seccomp filter Paseo's Git runs under, tried by a run of `setpriv` with it. The plugin has one for x86_64 and one
  for arm64 (`box-mode/git-seccomp.*.bpf`). Where it does not load, also on another kind of computer: "Box mode needs a
  kernel and a setpriv (util-linux 2.41 or later) that load a seccomp filter, on x86_64 or arm64; nothing was started."

Each refusal exits with 78. The data roots and `PASEO_HOME` must belong to one box uid on disk (the owner
`podman unshare` shows for them, never the host user); otherwise the starter refuses as well.

The data roots are mounted `noexec` as well, and the starter refuses when they are not. The git wrapper
(`box-mode/bin/git`) needs git 2.41 or later in `/usr/local/bin`, `/usr/bin` or `/bin`, its own copy in
`git --exec-path`, both linked against the same loader, and a wrapper the box's uid can read and run; otherwise the
starter refuses with a sentence of its own.
What the wrapper closes and what not: [Security: Box mode: Paseo's own Git](security.md#box-mode-paseos-own-git).

The setup from the app reads your login shell's `PATH` only from bash, zsh, sh and dash, and only when the shell ends
within 3 seconds. With another shell (such as fish), a slower profile, or a start file others may write, or a zsh one of whose
start files names another folder for its start files (`ZDOTDIR`), the `PATH` of the daemon's unit counts instead
([Setup: Which `PATH` counts](setup.md#box-mode-which-path-counts)). A line in a file only interactive shells
read (`.bashrc` behind its check for one, `.zshrc`) is not seen: the command the app copies writes to the profile.

The starter also needs the socket of the host user's Podman service ([Setup: Box mode: Podman over its socket](setup.md#box-mode-podman-over-its-socket)).

Box mode's setup (`box-mode/setup.sh`) checks the same kernel features before it changes anything, with the same
sentences ending in "nothing was changed." It moves only a Paseo installed with `npm install -g` as the host user, and
only a daemon run by a systemd user unit (Paseo ships none, so the unit is named with `--old-unit`); box mode runs a
`portScript` only behind a plugin's wrap, such as the built-in boxes' own starter. A daemon started another way (by
hand, or by the app) is not stopped by it; stop that first. With a plugin marked `required` in Paseo, the old unit can
stand as `failed` instead of `inactive` after `on`, with no effect on the data: systemd's stop signals the plugin too,
and Paseo ends with 1 when the plugin ends before the daemon. After an update of the plugin in the app its copies in
`~/.local/lib/paseo-box` stay as they were until `setup.sh update` ([Setup: Box mode:
update](setup.md#box-mode-update)), which cannot update a plugin from a Git source or a folder, and which ends running
agents and terminals, as the daemon starts anew.