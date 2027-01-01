# Security

## Separation

The per-project assignment only separates projects when **agents of different projects cannot read each other**, because
each project runs in a box of its own, as with this plugin, or as its own user. Otherwise every agent can read the other
agents' environment (and with it their session tokens), the plugin's settings and the credential files, and the
assignment is a convenience, not a boundary.

A box keeps its agent in, but Paseo itself runs outside the boxes. Without [box
mode](#box-mode-the-boundary-between-daemon-and-boxes) an agent can leave something in its project that Paseo then runs
on the host as you, such as a filter in the repository's Git configuration, and so get past the boxes to everything you
can reach ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)). Box mode closes these ways. Files attached in Paseo
are not kept apart by project either: a box can't list them, but opens any whose path it knows
([Limits](limits.md#attachments)).

When Podman disappears from the daemon's `PATH` while the plugin runs, every start of an agent, terminal or command is
refused at once.

The plugin is no sandbox. Paseo runs plugins unsandboxed as the daemon user. Anyone who can manage the Paseo daemon
(everyone with its password) can change the assignment. What you can do about it, from an own user for Paseo to the host
identity's trusted IPs: [Recommended hardening](hardening.md).

<a id="log-lines"></a>

Each line the plugin writes to the daemon log stays one line: a value from outside (a workspace ID, a name, an
error's message) cannot add a line that looks like the plugin's.

## Client ID and secret

*Connect* and *Store* send what is typed to the daemon in plugin calls of their own, never in the settings document,
which every connected app can read. The first call only tests: it writes no file and no setting, and neither its answer
nor the daemon log repeats a value typed. Only when every step works does the second one put both into files only the
daemon user can read ([Files the plugin keeps](reference.md#files-the-plugin-keeps)); the plugin never sends them back
([Paseo's own file requests](#settings-that-name-an-address-or-a-file) can read them). Until then the app holds them in
the fields and outside its own state, and empties both once the files hold them. In place of credential files you manage
it empties them once the settings name the new ones; until then yours stay in use, and new ones the settings don't get
to name are deleted again or shown as not in use. Where the plugin can't know whether they are in use, they stay and are
not shown as unused ([Reference](reference.md#files-the-plugin-keeps)). If storing is cut off in the middle, a client ID
and the hash of the pair can be left without the secret. They log in nowhere, so they stay until the next *Store*.

A test logs in at the Infisical URL typed beside the secret, or, for new credentials of a connected host, at the saved
one, which the row names: check it before you press. Plain `http://` is refused there but for `localhost`.

Every [connected app](#who-may-call-the-plugin) can change the Infisical URL and the paths of credential files in the
settings. What it gets by that:

- **The pair stored in the app: nothing.** It counts only for the Infisical it was entered for (scheme, host and port).
  With another address set, no login and no test sends it; the app asks to enter both again. Changed back, it works
  again. A pair stored by an earlier version is bound to the address set at the first start after the update; if at that
  start the settings can't be read, don't use the pair, or name files on a mount that doesn't answer, you enter it
  again.
- **Files you manage yourself: a client ID and secret in them.** The plugin sends a file's content only when it has the
  form of an Infisical client ID or client secret and at most 1 KiB, and never one from its own data folder or
  another Paseo home's. A backup of that folder somewhere else counts as a file of yours. It cannot
  tell which address your files are meant for, so a connected app can have a pair in files the daemon can read sent to a server
  of its choice, and so also a UUID and 64 hex digits that are something else. If that matters to you, enter the pair in
  the app instead of naming files, and set the identity's
  [trusted IPs](hardening.md#simple-host-identity), so a stolen pair logs in from nowhere else.
- **The proxy's address: session tokens.** The proxy never gets the client ID or secret. But a start after a change of
  the proxy URL hands its agent the new address together with its session token, so the server there sees the token and
  the agent's requests. The token reaches the project's assigned services until it expires or is revoked. The proxy's address for SSH is where
  Infisical's CLI sends the token of a session with an SSH service, only over the proxy's own TLS and only once the proxy
  has shown the CA the start got, or one the Infisical of the session lists for its proxies.

## Who may call the plugin

From 0.23.0 on Paseo knows accounts, each with permissions of its own. The plugin grants nobody anything there: none of
its calls asks for less than `daemon.manage` (invariant P8). The queue's four name it themselves, for the others Paseo asks
for it by default, and so it does for the plugin's settings.

| Who | What he gets of the plugin |
| --- | --- |
| An account with `daemon.manage` (the owner's app has it) | All of it: every tab, every setting and every call. |
| An account without it, a guest's or a script's | None of the plugin's calls, so its tabs and settings show and change nothing: Paseo refuses each before the plugin hears of it (`access_denied`). What Paseo itself opens with less is below. |
| Paseo itself, for a hook | The hook's answer. The plugin hears the account and the agent behind it where Paseo names them (invariant P7). |
| An agent over the Messages listener | What its badge allows ([Messages listener](#messages-listener)); Paseo's accounts play no part there. |

"A connected app" in these docs is one whose account has `daemon.manage`. An account without it meets the plugin's work
only where Paseo asks for less (as of 0.23.0):

- **`daemon.read`: Paseo's usage list**, which the plugin feeds. It names each Claude account of the host and which one
  is active, how full its windows are, when they reset, when its token ends and why its last check failed, also to an
  account held to some projects. Asking for it may have the plugin check the accounts through the gateway. No token is
  in it.
- **`workspace.read`: the plugin's notifications**; an account held to some projects gets only those that open a chat or a
  workspace of them.
- **`workspace.write`: a start in a project** (an agent, a terminal, a service). It runs in the box with a session like
  any other there: the plugin's hooks look at the start, not at who asked for it. In box mode *Fetch*, *Pull*, *Push* and
  *Sync* run in the project's box with a session of their own too ([Box mode: Paseo's own Git](#box-mode-paseos-own-git)).

Every handler works through the plugin's own client of Paseo (`server.paseo`, the service account `plugin:agentbox`),
never through the one Paseo hands it for the call, which has the caller's permissions and ends with the call (invariant
P6). This holds for all of them alike: the sessions, the boxes and their files, the Claude accounts, the messages and
their settings. Each reads or changes what is the host's, not one project's, or starts work that goes on after the
call. So an account with `daemon.manage` that Paseo limits to some projects reaches the others through the plugin. It
gains nothing by that: with `daemon.manage` it may install a plugin of its own.

## Settings that name an address or a file

Every connected app can change every setting. So one that names an address or a file of the host leads to nothing the app
could not get without it (invariant S14). The plugin sends the client ID and secret stored in the app to no address but
the one they were entered for, and of a file a setting names nothing but what the table says. What else goes to an address
is what every connected app reaches anyway: it can open a terminal in a project, which gets a session, read the project's
chats and write to its agents. So a changed address counts at once and needs no confirmation on the host.

Paseo itself gives more than any setting here, with its file requests (as of 0.23.0), and the plugin can't close that:

- **An account with `daemon.manage` and `access.manage`** reads each file the daemon's user can read but a few of Paseo's
  own, so also the files that hold the stored client ID and secret.
- **Every other account with `workspace.read`** is kept out of Paseo's home alone, and there not out of what users put in
  it: uploads and attachments, plans, worktrees and the folders of workspaces without a project. Outside that home it
  reads each file the daemon's user can read, so also a client ID and secret in files you manage yourself; with
  `workspace.write` it writes them too. Only an account held to some projects stays in those. An invitation can't do
  that: a plugin that lets accounts in can, or a limit set on one session.

The daemon's password makes a device the owner: give it, and an account with `workspace.read` or more, only to those you
would give the daemon's user. Enter the pair in the app instead of naming files, and set the identity's
[trusted IPs](hardening.md#simple-host-identity).

A changed address stays after the app that changed it is gone. When an app should no longer have had access, look at the
addresses in the *Agent Vault*, *Claude accounts* and *Messages* tabs too, revoke the sessions, and replace the client
secret in Infisical, as the app could read it.

| Setting | What goes there |
| --- | --- |
| `infisicalUrl` | The client ID and secret entered for this address, never those entered for another; where you name files of your own, the pair in them ([Client ID and secret](#client-id-and-secret)). With each request for a session the host's ID, the Paseo project's ID and, unless turned off, its name, and the services asked for. |
| `clientIdFile`, `clientSecretFile` | Nothing. What is in the file goes to the Infisical URL, and only when it has the form of a client ID or secret ([Client ID and secret](#client-id-and-secret)). |
| `proxyUrl` | The session tokens, and the requests of what starts after the change. Its CA certificate is taken from there too, unless `caFile` names one. |
| `sshProxy` | With an `https://` proxy URL, the token of a session with an SSH service, sent by Infisical's CLI over the proxy's own TLS once its CA is [checked](#client-id-and-secret), and what goes through that connection. |
| `caFile` | Nothing. A built-in box gets the certificates in the file and nothing else of it (invariant B29). |
| `gitUrls` | Nothing new. Git requests to those of these addresses that a service of the session covers go through the proxy. |
| `gatewayUrl` | The Claude requests of agents that have an account in a built-in box, and the usage checks, without a Claude token ([Claude accounts](#claude-accounts)). |
| `agentAddress` | The messages of agents and their badges, through the proxy, which reaches only the services assigned to the project. |
| `listenAddress`, `listenPort` | Without an `agentAddress`, what its row says. The plugin waits there for the agents' messages and refuses what comes without the service token and an agent's badge ([Messages listener](#messages-listener)). |

## Sessions of an agent's later starts

Paseo starts an agent's process again without asking the plugin, so the starter asks for the session of that moment
(invariant S13). It does so over a Unix socket in the plugin's data folder (mode 700), which no box mounts. It shows
the agent's ticket, 32 bytes that stand in the starter's own environment and nowhere in the box; without the ticket of an
open chat there is no answer. A ticket is the agent's ID signed with a random key in the data folder (`starts.key`, mode
600), so it outlives a restart of the plugin and can't be told from the ID. Whoever can read that key or environment is
the daemon's user, who can read the session there too. The log has a session's ID and the start of its token's hash, which call no service.

## Harden the host identity

Moved to [Recommended hardening](hardening.md#simple-host-identity).

## Claude accounts

The plugin holds no Claude token: its usage checks carry `Authorization: Bearer placeholder`, and the gateway puts
in the account's token. The checks go only to the gateway address in the settings, follow no redirect, and their
answers are dropped unread except for the status and the limit headers. The plugin keeps shares, reset times,
account names and the switch log, never a question, an answer or a token. `CLAUDE_GATEWAY_ACCOUNT` names an
account, it grants nothing: whoever reaches the gateway reaches every account on it, and an agent can set the
variable itself. Separate accounts at the gateway, not in the plugin.

For an agent with an account in a built-in box the plugin also sets the account's gateway route and a placeholder as the
token ([Claude accounts](claude-accounts.md#built-in-boxes)), so the gateway address in the
settings decides where the Claude requests of those agents go, with all they hold of the project. Whoever can change
the plugin's settings (every connected app) can change it, and so can another plugin whose hook runs after this one.
No Claude token goes into the box; what is kept out stands at invariant OS8.

## Box overview and actions

<a id="box-start"></a>

The program behind the *Boxes* tab is `podman` (the [built-in boxes](setup.md#built-in-boxes)), found on the daemon's
`PATH` and held to the [check below](#box-check). No plugin setting names it: every connected app can change settings,
and such a setting would let it make the daemon run a program of its choice. Where a box needs a scope of its own,
`systemd-run` from the same `PATH`, held to the same check, starts it (invariant OS9). It runs as the daemon user,
without a shell, in the folder `/`, and gets only the few variables of the daemon's environment that
[Setup](setup.md#boxes) lists, so no token, credential path or proxy variable reaches it. Its arguments are fixed, and
the box name in them matches the box name pattern, so it is never an option (invariant B27); the names and data of the
*Files* screen are no arguments ([Files of a box](#box-files)). The image build takes no input from the request, and of
the settings only which of five [languages](#box-languages) the image gets: the Containerfile is part of the plugin, written into the plugin's data folder, and Podman's arguments are fixed, with the
data folder as an absolute path (invariant B28). It downloads the base system and the tools from Docker Hub, Debian's
package servers and npm at build time, and what the chosen languages need from theirs; the image is only as trustworthy as
those sources. So the plugin builds only
after the user agreed in a dialog that names them, on record in its data folder; an image that is there is no agreement
(invariant B38). With *Update boxes automatically* on *Weekly* the plugin downloads and builds a new image from the same
sources every week, without asking again, and sets the boxes up from it. It is off unless someone turns it on, in a
dialog that says so; whoever has the daemon's password can (invariant B41).

Once the user agreed to the first build, the daemon itself also asks `registry.npmjs.org`, over HTTPS, for the newest version of
`@anthropic-ai/claude-code` and `@openai/codex`: before each image build, and by itself at most once a day, so the tab can
say *Update available*. It sends the names of the two packages and nothing about the host, its projects or its boxes; npm
sees the host's IP address, as at a build. Of the answer it takes only a version of three numbers, and only to compare it: nothing is
downloaded or built because of it (invariant B42).

<a id="box-languages"></a>

**Languages in the boxes** (docs: [Setup](setup.md#box-languages); invariant B53). The setting holds up to five fixed names
and nothing else: no version, address, path or command. Every connected app can write it, also without its dialog, so one
can have the next build load what stands here, after the user agreed to builds, and no more. Versions, addresses and
checksums stand in the plugin alone (`server/box-languages.ts`). At each image build Podman downloads, for each chosen
language, from:

| Language | Hosts |
| --- | --- |
| TypeScript and JavaScript | `registry.npmjs.org` |
| Python | `deb.debian.org`, `registry.npmjs.org` |
| Go | `go.dev`, which sends it on to `dl.google.com`, `proxy.golang.org`, `sum.golang.org` |
| Rust | `deb.debian.org`, `static.rust-lang.org` |
| C# | `deb.debian.org`, `builds.dotnet.microsoft.com`, `api.nuget.org` |
| Any of them | `github.com`, for the LSP Enforcement Kit |

- **What is checked.** Each file's checksum, `gopls` by the checksum of its module, the kit by its Git commit. Debian's
  packages have no fixed version and are checked by Debian's signature; the modules `gopls` is built from by Go's checksum
  database.
- **Whose code runs in each Claude session** of a box with languages, as the box's user: the hooks of the
  [LSP Enforcement Kit](https://github.com/nesaminua/claude-code-lsp-enforcement-kit), another author's project, and the
  language servers, which plugins of our own start and do nothing else. All of it comes with the image and changes only with
  it: Claude Code loads no plugin for the languages from the internet, and runs these from a folder of root's in the image.
- **The language servers run code of the project they open**, also as the box's user and without a command of the agent: the
  TypeScript server starts the project's own `node_modules/typescript` as soon as it runs, `rust-analyzer` build scripts and
  procedural macros, and the C# server what the project's MSBuild files say. With these languages, looking up code in a
  foreign repository is enough to run its code in the box.
- **What loads in a box as it works**, also as the box's user, and from more hosts than these: the language servers and
  tools fetch what a project names, such as types from npm, .NET packages (`dotnet restore`), crates (Cargo), and Go modules,
  there also from a module's own host. A box has the internet with or without languages.
- **The admin's Claude settings win.** Of the file `AGENTBOX_BOX_CLAUDE_SETTINGS` names, the build reads which names stand in
  `enabledPlugins` and `env`, and which of the plugins are `false`, and leaves out of the image what one of them decides
  ([which](setup.md#built-in-boxes-own-containerfile-and-agent-rules)). None of the file's text gets into the Containerfile, a log line or an answer. This holds from the next image build on: a
  plugin of these you turn off there stays on in the boxes until they are updated; a box's own rules file
  ([Setup](setup.md#built-in-boxes-rules-per-box)) turns it off without a build. The image's settings are root's, so no
  agent in a box changes them, and they never name `strictKnownMarketplaces`, as Claude Code adds up the lists of all its files.
- **An admin's `allowManagedHooksOnly` and the plugins.** The image's settings switch its plugins on, so
  [Claude Code](https://code.claude.com/docs/en/settings-reference#allowmanagedhooksonly) counts their hooks as the admin's. A
  plugin of Claude Code's official marketplace runs from a copy in the box's home, which every program in the box can change:
  on a test host, a hook written there ran in later sessions in spite of that setting. This is why the image has plugins of its
  own and switches none of the official ones on; one that your own managed settings switch on still has that gap.
  - **What was tried:** fourteen ways to have a hook run through the image's plugins, most of them in a fresh home,
    after a first chat and after a first session in a terminal: among them a copy of one in the home,
    changed lists of plugins and marketplaces there, and variables that name another folder for them. None ran. That says
    nothing of ways nobody tried, or of another version of Claude Code than 2.1.358.
  - **What a program in the box can still do:** switch the plugins and the kit off, with a broken
    `~/.claude/plugins/known_marketplaces.json`; so take the kit for a help, not for a rule that holds. And the kit's hooks and
    the language servers start `node` and their programs by name, so a changed `PATH` in the box's own settings may put
    another program in their place; that was not tried.

<a id="own-files"></a>

The host's own Containerfile and agent rules for every built-in box (docs: [Setup](setup.md#built-in-boxes-own-containerfile-and-agent-rules))
come from the admin of the host through the daemon's environment alone (`AGENTBOX_BOX_CONTAINERFILE`,
`AGENTBOX_BOX_CLAUDE_SETTINGS`, `AGENTBOX_BOX_CODEX_REQUIREMENTS`; in box mode the starter's arguments), for the
same reason: a path in the settings would let any connected app mount a file of its choice, such
as a private key, into every box, or start a build with `RUN` lines of its choice. Each file has to be one no box can
change: reached without links, root's or the host user's alone to change with every folder above it (the rule of the
program check), and neither in Paseo's home, the plugin's data folder nor (box mode) a data root or the box homes'
folder. The build copies only the Containerfile's text into a folder of its own in the data folder, so `COPY` reaches
nothing of the host, and it must begin with `ARG BOX_IMAGE` and `FROM ${BOX_IMAGE}`, the plugin's image, with the chosen
languages; what follows is
the admin's own and not checked. The rules files are mounted
read-only, so the agents in a box cannot change their own admin's rules (invariants B28 and B29). The rules per box
(`AGENTBOX_BOX_PROJECT_RULES`, in box mode the starter's argument) come the same way and keep the same rules, for the
folder and everything in it; a box gets only its own subfolder, read-only, beside the rules for every box, which it
never replaces (invariant B35).

<a id="built-in-create"></a>

*Create Box* takes a Paseo project id with the box name; the id is only looked up in Paseo's own project list and never
reaches a program. The box gets exactly that project's folder, reached without links, as its own mount point, and every
other path and option is the plugin's, but for the two agent rules files, the rules per box and the own Containerfile,
which the admin of the host names through the daemon's environment ([above](#own-files); invariant B29).

**Which folders are refused.** A project folder that is the daemon user's home, Paseo's home or the plugin's data
folder, or lies above one, inside Paseo's home or the data folder, or in a hidden folder directly in the home (`~/.ssh`,
`~/.claude`, …), is refused, all with links resolved. So is one that is, holds or lies in a folder another box mounts
writable (its project folder or Paseo's worktrees folder of it, from that box's record, links resolved), and a worktrees
folder that meets another box's is not mounted, nor is one that lies in the box's own project folder, where the box
could put a link in its place that Podman follows at the next start (a box made with one before 1.0.2 is not started
again before *Set Up Again*), so a box made or set up again never writes into another box's project, whose `.git/config`
and hooks that box and its Git run (invariants B29 and B30). Two boxes made nested before this check keep their mounts
until one of them is deleted or set up again.

**Kept homes and chats.** The home and port a *Delete Box* without data keeps come back only to the project they were
made for (its folder from the kept record, links resolved; a kept home without a readable record goes to none, in box
mode until the user says in *Create Box* that it is this project's): *Create Box* for another project whose folder ends
in the same name fails and removes nothing, so no box's agents get another project's logins, chats or files (invariant
B29). The start compares the same way. Nor do two boxes share one chat history: *Create Box* fails for a project folder
Claude names as another box's project folder (`/code/a-b` and `/code/a/b`), so Paseo never reads or rewinds one box's
chats as another's (invariant B29).

**Set Up Again.** *Set Up Again* fails for a box whose project folder is, holds or lies in a folder the other box's
record names; a box whose worktrees folder alone lies in the other box's project folder is set up again without mounting
it, and after that the other box can be set up again too.

**Whose the files are.** Owners change once, when the box is made and only once its image is there: the box's home and
the project folder, each while it is still the daemon user's, go to the box's user, recursively but without following a
link (`chown -R -P -h`). A hard link in the project folder is the same file as its other links, in another project or in
pnpm's store, so before that every such file is replaced with a copy of its own; one that cannot be ends *Create Box*
with no box made (invariant B37). In box mode no owner changes, but the box writes as the daemon's user, so the same is
done there, in the worktrees folder too. Four limits stay:

- A program of yours that makes a hard link to a file of the project between that check and the box's start, as a
  `git clone` of the project into another folder does, shares that file with the box. So let nothing work on the project
  while its box is made. In box mode this holds later too: a hard link the host makes between a box's folders, its home
  included, and another one is not looked for.
- A folder or file in the project that belongs to another user and that the daemon cannot read, such as the data of a
  rootless database container, is not checked, and the daemon log names it. Outside box mode the `chown` gives it to
  the box's user all the same, so if another container of yours made a hard link in there to a file outside the project,
  the box gets that file. A box cannot make such a link itself: it links only within one of its mounts.
- A box made before this version keeps what it was given, also after *Set Up Again*. Outside box mode,
  `find <project folder> -xdev -type f -links +1` names such files; replace the copy outside the project.
- A file a program changes in the very moment its copy takes its place can lose that change in the project folder.

[Taking a project back](setup.md#take-a-project-back) is the way back for the project folder alone, never for the home: once
no container that mounts the folder is there, `chown -R -P -h --from=<the box's user>` gives you what that user owns
there. It follows no link, so a link an agent left changes nothing where it leads. A hard link is one file with its other
links, so in the cases of the four limits above such a file becomes yours in its other place too, also where that is
another box's project. What agents wrote then runs as you when you run it, Git hooks and Git settings included, and Git
no longer warns of another owner (invariant B52).

While the box is there the plugin changes no owner and no rights in its folders, so a link the box puts in place of a folder cannot lead it into the daemon user's files
(a [restored snapshot](#box-snapshots) brings back a file's rights too, as the box's user in a container that has nothing of the host's). The rights the
daemon user reads the history through the box sets itself, from inside, also each time the plugin has it open the chats
Claude Code closed (invariants OS5 and LW7). Deleting a box with its chats removes its
home with `rm -rf`, which removes a link and never what it points to, and each history link (the project folder's and
one per worktree a start ran in) only while it points into that home; the project folder is never deleted (what is in it
can be, from inside the box, on the [*Files* screen](#box-files)). Of the daemon
user's Git configuration only `user.name` and `user.email` go into the box, where none are chosen in the plugin's settings,
never the file, which may hold credential
helpers, includes or addresses with
tokens. The preview ports are published on `127.0.0.1` only. Through a service in `paseo.json` a box can also hold a free
port from 1024 up on the host's `127.0.0.1` while that service runs, forwarded into that box alone, and never one that is
taken, the [preview port](setup.md#built-in-boxes) of another box that has a container or one kept for a new box (invariant OS12).
*Set Up Again* runs the same steps from the box's record, checking its project folder anew, and changes no owner,
no right and no link; the Git identity it writes again goes in from inside the box, as two arguments to
`git config --global`, so the plugin never writes from the host into a home the box's user has had (invariant B30).

The history link is an open way without box mode (*Stage 1* in the tab's setup: the computer isn't hardened), and closed
in box mode (below, invariant BM19): the daemon user's `~/.claude/projects/<folder name>` (of the project folder, and of
each worktree's working folder a start ran in) points into the box's home, which the box's user owns, so the box can put
a link of its own there, and without box mode Paseo then reads (and on a rewind writes) where that link points, as the
daemon user.

In box mode ([Setup](setup.md#box-mode-built-in-boxes), invariants B29 and BM18) no box mounts anything in
`PASEO_HOME`, so no box reaches the daemon's configuration or the plugin's data, and no box gets another box's home:
the box homes' folder is a data root of its own, apart from the others, and Paseo's git may not write there. The
starter mounts it, as every data root, with `nosymfollow` for the daemon, so Paseo follows no link a box puts into
its home: there the boundary of the history link above is closed.

Every connected app can set the path of the proxy's CA file, so a box never gets that file, only the certificates in it,
written anew, and never the text between them; a file with another block in it, such as a private key, is refused as a whole
(invariant B29).

The proxy's CA reaches a box in box mode only as the host user's copy beside the Podman socket, mounted read-only
([Setup](setup.md#box-mode-built-in-boxes); the exact rules are invariant B29): the daemon is the boxes' user, so a
CA file of its own (the one fetched from the proxy lies in `PASEO_HOME`) could be changed by whatever controls the
daemon, and a CA file in a data root or the box homes' folder by a box. The helper container that writes the copy runs
as the host user and gets the CA as text, never as a path, so no link the daemon puts in place leads it to another of
the host user's files. It mounts the socket's folder, so it could reach the Podman socket; it runs only the plugin's
fixed script, without network. What the daemon hands over is still the CA the boxes trust: whoever controls the
daemon controls Podman over its socket anyway ([Box mode: Podman socket](#box-mode-podman-socket)).

<a id="box-check"></a>

Before each run, for the list and for every action, the plugin checks who can change `podman` (and `systemd-run` where it is used), so that no other
user can swap it for theirs. The file and every folder above it (also where a symlink points) have to belong to root or
the daemon user, and group and others must not be able to write them; `/tmp`-like folders (root's, with the sticky bit)
count as safe above it. Every folder of the `PATH` it gets, where it finds its helpers, has to pass too, and there a
sticky folder such as `/tmp` does not count as safe; a folder that is not there yet passes when nobody else could make it
(such as `~/.local/bin`), and an empty or relative `PATH` entry or a symlink that points nowhere or to no folder is
refused. The exact rule is invariant B26. A program that fails is not started; how that shows and how to put it right:
[Setup](setup.md#boxes). The check runs before each start, so a repaired program runs again without a restart; it does not
close the moment between the check and the start.

<a id="box-arguments"></a>

An action from the tab is exactly the action and the box name (`new`, `renew`, `stop`, `start`, `restart`, `rm` or
`takeBack`, then the name). *Create Box* also names a project id, which is only looked up, and for a box home already
there one of two words, take it over or set it aside. *Take Project Back…* names a project id too, and so does `rm`
where it takes the project back after it. `rm` may have the option to delete the box's data too, `stop` and `restart`
the one to end what runs in the box. One function builds it; the request can bring nothing else: no path, no further
argument, no setting. The name has to match the box name pattern; each option comes only with its actions. `rm none` is
never run, with or without it. The Podman calls each action makes are fixed (invariants B27, B29, B30 and B47).

<a id="box-delete"></a>

Everyone who can use the Paseo app on this host can press these buttons, so everyone with the daemon's password can
create, rebuild, stop and delete boxes, and with *Also delete the box's chats and settings* delete a box's home,
history link and snapshots for good (the project folder stays). They can also read, replace and delete the files of a running box
([below](#box-files)). *Set Up Again*, *Stop*, *Restart* and *Delete Box* are refused while a chat or
terminal runs in the box, *Set Up Again* also while any other program does (invariant B32). *Stop* and *Restart* can be
forced, and so can an update that waits, in a dialog that says that work under way is cut off (invariant B47). With that option on, the app unlocks *Delete Box and Chats* only once the box
name is typed exactly (invariant B25). This guards against a slip in the wrong row, not against anyone: whoever has the
daemon's password can send `rm` with `data: true` to the action RPC directly, and the server asks for no name.

The memory a box may use comes from the boxes' settings, which everyone with the app can change too. The daemon takes only one
of its fixed numbers (invariant B44), and a box can't change its own. A high number lets one box slow down the whole host, a
low one can make programs in a box end; neither opens a way out of a box.

<a id="box-output"></a>

The output of the Podman calls behind the list and the actions never reaches an answer, except the checked fields of the
box list; what the *Files* screen gets of a box is its own case ([below](#box-files)), and so are the numbers of its
[snapshots](#box-snapshots) with the names of its worktrees. The daemon log gets why a call failed: Podman's own reason, for the build of the
plugin's own images, that with the languages too, also the last lines printed, all short and with what looks like a secret replaced by `***`; of a build
of your own Containerfile only the step's number and instruction and the exit code (invariant LG4). The one other place where a box's
own words get out: in box mode, what Git and a repository's
hooks print in the box when the app fetches, pulls or pushes goes to the app, and the error of a failed background fetch
as one line to the daemon log, the session token taken out ([Paseo's own Git](#box-mode-paseos-own-git)).
The box list is checked strictly (invariants B1 and B27): an entry with one invalid value is dropped whole. Of an
action's output at most 64 KiB is read, only for that reason; the app gets only a fixed kind, such as *done*, *in use* or *timed out*. The app shows the values as plain text, never as
markup, and opens a preview only as an `https://` address, checked again right before it is opened. The one
exception is a built-in box's preview: an `http:` address opens only when URL parsing writes it exactly as
`<base>:<port>/` with the preview base and one of the [preview ports](setup.md#built-in-boxes), and
then as that address; no other host (not `localhost` or IPv6), port, path, query or user name gets through. The base
is `http://127.0.0.1` (this machine's loopback, where the box's port is published) unless the host's owner names
another in the daemon's environment, never in the app: an address at which the host itself forwards the port.

The *Resources* screen shows how much memory and processor time the host uses, and how much each running box. Every
connected app can read these numbers, as it can the box list: how busy the host and a box are, by box name, and no word on which
programs run there or what they do. They come from the kernel's counters: Podman, with fixed arguments, only says which
boxes run and where a box's counters stand, and a path is taken only when it is that of a container's control group
below the kernel's own folder. The daemon measures only while someone looks and keeps no measurement but the last one
(invariant B45). With several hosts in the app the screen shows them all (invariant B50): the app asks each daemon the way
it does for that host's tabs, and the plugin gives no host another's numbers. Where Paseo itself reaches a host only through
another one, that one carries these numbers like everything else the app reads there. Within the app the
plugin of one host reads what that of another answers; Paseo runs all plugins there as one trusted program, so this is no
new way for anything. Of a box in which Linux ended programs as memory ran out, connected apps also learn that and how many
there were, not which; for that the daemon keeps their number, when it first saw it and the box's limit then in a file of its
data folder (invariant B44).

The row *Box* of a project's sheet, or the opened row of a box without a project, says what listens at the box's preview ports. Every connected app can ask for that: it
gets the port numbers something listens on in the box, and whether the box alone reaches them, never which program it is.
The daemon looks with one `podman exec` as the box's user, whose words are fixed but for the box's name, and takes only
what has the form of the kernel's list (invariant B49).

Of a box whose update waits until nothing runs in it, every connected app can also ask which programs still run: it gets the
names of the oldest three, when they began and how many more there are. A program's arguments, in which a secret may stand, never
leave the daemon's memory, neither to an app nor into the log (invariant B40).

<a id="box-files"></a>

### Files of a box

The *Files* screen and the *Box files* tab of a workspace, which is the same screen ([Reference](reference.md#the-files-of-a-box)), list, download, upload, rename, move, compress and
delete files of a running box (invariant B43). What keeps to the separation there:

- **Nothing happens on the host.** The daemon opens, writes and deletes no file of a box. One fixed program does it in
  the box, as the box's user, with `podman exec`. So a link the box puts anywhere leads into the box and never into the
  host's files, and the box's mounts and rights hold for the screen as for an agent in the box.
- **No name is an argument.** The arguments of `podman exec` are the same for every request but for the box's name. The
  request goes in on the program's input: one of three places (the project folder, the worktrees folder, the home),
  whose folder the daemon takes from its own record of the box, and a list of single names below it, never `.`, `..` or
  one with a `/`. In the box, no link is followed, neither on the way nor at the end; only plain files are read.
- **One more program.** *Compress…* starts the box's own `/usr/bin/tar` in the folder that is open, with the same words every
  time, no shell and none of the box's variables. The names go in on its input, each taken as a name even if it looks like
  an option. The archive stays in the box, and the app opens none.
- **The box's answer is only data.** It is a line of a fixed form and limited size, checked strictly; anything else is
  dropped. Names show as plain text on one line. A downloaded file goes to the browser as bytes without a kind, under a
  name without path signs, control characters and characters that turn the reading direction; the app opens and shows no content. The file itself is as
  trustworthy as the box it comes from.
- **Nothing gets lost by a slip.** *Delete* always asks and says what goes, for several entries with their names. A new name, a
  move and an archive never replace anything that was there when they began ([one short moment](limits.md#files-of-a-box) is left
  for some files). An upload replaces a file only after a dialog that names it, also in an uploaded folder, and shows under its name only once all of it is
  there; until then only the box's user can read what is to replace a file.
- **The log** says that files were uploaded, renamed, moved, compressed or deleted, how many, and in which box and place, also
  when the box refused it, and why. It never holds a name or a content.

This gives nobody more than before: whoever has the daemon's password can open a terminal in every project's box and do
the same there. Two things differ all the same. The files of a home and of a box without a project get within reach of
a few presses. And in the home, everything whose name begins with `.claude` or `.codex` is neither listed nor touched, as
the logins and chats of Claude and Codex are in there. This guards against a slip, not against anyone: an agent of the box
can read them as before, and one that copies them elsewhere puts them within the screen's reach.

<a id="box-snapshots"></a>

### Snapshots of a box

A snapshot ([Reference](reference.md#the-snapshots-of-a-box)) is a copy of the box's project folder, its worktrees and its chats
(invariant B46). What keeps to the separation there:

- **The daemon opens no file of a box,** where a link the box planted could lead into the host's own files. One fixed program
  does all of it in a throwaway container with the box's image, as the box's user, without a network, without capabilities
  and with a read-only file system. It has only what the box itself has, and the snapshots; and it follows no link in the
  box's folders, so none leads it out of the folder it is at. The folders are writable for it only while a snapshot is restored.
- **The box can't reach its snapshots.** They are in a Podman volume the box does not mount. So an agent that deletes or
  changes everything in its box, by mistake or because someone told it to, can't delete the way back at once. But a box that
  goes on changing a lot gets new snapshots, and those push out the older automatic ones, after hours at the earliest: only
  the ones you take yourself stay for certain. What it did before a snapshot was taken is in it, and a file it planted comes
  back with it.
- **What is in them:** also files Git ignores, such as `.env`, and what the agents wrote to each other in the chats. The
  copies are on the host's disk, for the host user only, as the project folder is. The files with the logins of Claude and
  Codex are in none. *Delete Box…* with the box's chats and settings deletes them, *Delete…* each one.
- **Another project never sees them:** the volume holds a mark of the project folder, and a box of the same name for
  another folder gets a refusal.
- **What the box says is only data:** the program's answer is read by a strict schema, and no name of a file is in it or in
  the log but those of the worktrees.

Whoever has the daemon's password can restore and delete snapshots, as they can open a terminal in the box.

<a id="box-seccomp"></a>

### Seccomp profile of the boxes

Every box the plugin makes or sets up again runs with the plugin's own seccomp profile (`server/box-seccomp.json`,
invariant B31), not Podman's default. It is Podman's default profile of `containers-common` 0.70.0 (the file
`common/pkg/seccomp/seccomp.json` of `containers/container-libs` at the tag `common/v0.70.0`, kept as
`test/fixtures/podman-seccomp-common-v0.70.0.json`) with exactly three changes, measured on a host:

- `unshare` fails with `EPERM` (`SCMP_ACT_ERRNO`, `errnoRet` 1).
- `clone3` fails with `ENOSYS` (`errnoRet` 38), so the C library falls back to `clone`; its flags lie in a struct a
  filter cannot read.
- `clone` is allowed only without a `CLONE_NEW*` flag (argument 0 masked with `0x7E020000` equals 0); with one it
  gets the profile's default answer, `ENOSYS`, as every call Podman's profile does not name.

Why: a box and the daemon share one uid on disk in box mode, and with Podman's default a process in a box can make a
user namespace and holds every capability inside it. That is the most common way an unprivileged process reaches
kernel code that otherwise needs root. Without new namespaces the box itself is the sandbox: a sandbox inside the box
does not start, Claude Code's (`bwrap`) among them, and is to be switched off there
([Limits](limits.md#inside-a-built-in-box)).

The profile is part of the server bundle and written into the plugin's data folder before each `podman run` of a box
(*Create Box*, *Set Up Again*); `--security-opt seccomp=<that file>` is one of the box's fixed options. Its path comes
from the data folder alone, which the daemon's own environment places (`PASEO_HOME`) as it places every file of the
plugin, never from a setting, a name or a request. When the file cannot be written, no box is made or replaced
(invariant B31). Every `podman exec` into the box (the git wrapper, a terminal, an agent) runs under the same filter.

The `clone` rule reads the flags in argument 0, where x86_64 and arm64 pass them; on s390x, where they come second,
the profile does not hold. It stays as measured; CI checks it on x86_64.

## The own starter

The plugin puts its own starter in front of every start of the three launch hooks (`server/launches.ts`, invariant LW3)
and fails closed (invariant LW2); no setting names a program, a path or an argument, so a connected app cannot pick what
every start runs behind. The own starter belongs to the daemon's user, as the plugin does, so whoever runs as that user
(the daemon, this plugin, a program that broke out of a box onto the host) could swap it: the setup in the *Boxes* tab
says so (*Stage 1*, invariant LW4). The plugin cannot be the only guard: without it, or with it turned off, Paseo starts
agents with its own provider command, so a hardened host has to make sure on its own that no agent starts outside a box.
Paseo runs some programs with no hook at all ([Limits: Boxes: what Paseo runs on the
host](limits.md#boxes-what-paseo-runs-on-the-host)); the wrap does not reach those.

Into the box go only variables with a row in one table (invariant OS10): the plugin's own, and what Paseo sets for this
kind of start (switches for Claude Code, the agent's and the worktree's ids and paths, a terminal's colours). Never a
token or key of the host, nor a value of the host's own environment but the time zone.

In box mode the daemon runs in your rootless user namespace, where root's files and those of every other user of the
host show the same overflow owner, and yours show as root's. The program check reads the namespace's map and judges
each owner as the host sees it (invariant B26), so it never calls a part root's there.

What the check inside the namespace cannot tell apart: every owner your namespace does not map shows as the overflow
uid (usually 65534), and so does the sub-UID that Podman's usual map puts at that place (a container's `nobody`, on
disk your first sub-UID plus 65533). It lets such an owner own a program or folder only when neither group nor others
may write it. A box cannot take that uid (no capabilities, one fixed user); another container of yours that runs as
`nobody` and writes onto the daemon's way to a program could. Files a box wrote never start in the daemon for another
reason: the data roots are mounted `noexec` in its view.

## Paseo CLI

<a id="paseo-cli-start"></a>

Paseo gives plugins no API for its schedules, so the parts of the plugin that list, create and delete them call Paseo's
CLI. One runner starts it (`server/paseo-cli.ts`), built like Podman's for the boxes: the program is `paseo` as the
daemon's `PATH` finds it, never named by a setting, so whoever changes settings from a connected app cannot make the
daemon run another program. It runs as the daemon user, without a shell, in the folder `/`, in a process group of its
own, with only the few variables [Setup](setup.md#paseo-cli) lists: so the CLI never acts for an agent or in a
workspace, never reaches another daemon, and gets no password and no token, proxy or credential variable of this plugin.
The daemon lets it in as its owner, over a socket only the daemon's user can reach, so it can do what the owner can. While the job is turned off (the
messages document says `activeIn: "not-here"`, invariant MT6), the Switchboard part (the plugin's part for messages and
scheduled runs) runs only the schedule list, for the owner's schedules screen, never a create or a delete (invariant
SC2).

<a id="paseo-cli-arguments"></a>

Its arguments come only from three builders: the schedule list, a delete of one schedule ID, and a create in the
shape Switchboard uses. No option value may be empty or start with `-`; the prompt, which an agent writes, comes
last, after `--`, so the CLI never reads it as an option, and no shell sees it. A run ends at the latest at its
time limit or when the plugin's stop begins; however it ends, everything in its process group is killed then, also
when `paseo` ended first. A program `paseo` starts in a session of its own (as `setsid` does) leaves the group, and
the kill does not reach it. Once the stop has begun, no run starts.
The CLI's output never reaches a log, an error or an answer: a run hands its parsed JSON to its caller, or fails
with fixed words, an exit code, a signal name and at most Paseo's error code (such as `SCHEDULE_FAILED`), which
has to match `^[A-Z][A-Z0-9_]{0,63}$`.

<a id="paseo-cli-check"></a>

Before each run the plugin looks `paseo` up on the daemon's `PATH` itself and checks it by the same rule as the box
command (invariant B26), and every folder of the `PATH` it hands on too, so that nobody can slip a `paseo` of their
own in through a writable folder early in the `PATH`, nor a `node` (which `paseo` looks up on the whole `PATH`) or
another program it starts by name through one later. A `PATH` folder others may add files to is refused even with
the sticky bit (such as `/tmp`), and so is one that is not there yet but that others could make, or a symlink that
points nowhere or to no folder. Podman gets the same check of its `PATH`. Only the file
that passed is started, by its path, never by the name. The check does not reach the interpreter file itself, an
interpreter or program started by absolute path, or what `node` loads from `paseo`'s package folder. A run whose `paseo` fails
does not start: it fails with the fixed code `UNSAFE`, like a program that could not start, and only the daemon
log names the path and why (invariant PC8). A `paseo` found nowhere still fails as one that cannot start
(`ENOENT`). A repaired `paseo` runs again from the next run on, without a restart.

## Scheduled runs

The Switchboard part tidies up the runs of Paseo's schedules. It knows a run by the label `paseo.schedule-id`, which
Paseo's scheduler sets on the agent it starts, and archives a silent run with its workspace. A run of an agent schedule
is bound to its project by the schedule's signed mark (SS2); a run of a schedule the owner switched *Tidy up* on for is
taken as its label names it, since the part cannot check it against the schedule's own runs. Paseo reserves labels
starting with `paseo.` only against callers that are agents: its caller policy refuses them when the request names a
calling agent through `callerAgentId` (Paseo 0.21.6, `server/agent/agent-caller-policy.js` lines 5-8 and 102-109, used
by the agent tools in `server/agent/tools/paseo-tools.js` lines 405-411), while a create without `callerAgentId` gets
the owner's policy, which checks nothing (`agent-caller-policy.js` lines 55-66), and its labels as sent
(`server/session.js` lines 3906-3914, `server/agent/create-agent/intent.js` lines 13-20). `callerAgentId` is a field the
client sends itself. Faking a run therefore takes a client of the daemon without `callerAgentId`, that is the owner's
rights on the daemon, and whoever has them can archive agents and workspaces directly: the detour adds nothing. An agent
in a box gets none of these rights: the daemon's socket is not in the box, Paseo's agent tools are off, and the box does
not reach the host's loopback. The host's other addresses are closed to it only by box mode's network guard, so without
the guard keep the daemon on loopback or a socket ([Recommended hardening](hardening.md#simple-host-address)). This is a
boundary of Paseo, not a check of the plugin; the upstream watch checks it again when Paseo changes its reserved labels
or how `callerAgentId` is set (invariants SR1 to SR12).

A run's answer is the agent's own text, which nothing else bounds. The part reads no more than its first
`ANSWER_MAX` code units and reads the answer protocol at a cost linear in it, so a long answer cannot hold the daemon
or the next turn handler (invariant SR9, which says how much that is).

## Queue of tasks

The plugin can start chats for a list of tasks by itself (`server/queue/`). A chat it starts runs a text nobody reads
again at that moment, with the rights of a chat its owner starts by hand. So:

- **The plugin's one way in: the calls of the [*Queue* tab](reference.md#the-queue-tab)** (`server/queue/calls.ts`). No hook
  and no listener puts a task into the queue or changes one; the messages listener, which agents reach, has no way to it.
- **Paseo's file requests go past the plugin.** The queue and its settings are files of the plugin's data folder, so an app
  that got in as the daemon's owner can read and overwrite both with [Paseo's own file
  requests](#settings-that-name-an-address-or-a-file), and none of the checks below is asked then (read in the code of Paseo
  0.23.0: such an app needs `daemon.manage` and `access.manage`, which a connection without a password has too). It gains
  nothing by it, as it can start agents by hand. Before a start the queue asks for box mode, the setup and the room all the
  same.
- **Every change passes five checks on the daemon**, of an entry and of the settings alike (invariant Q24), and what one
  of them can't find out is a no:
  1. Box mode is on.
  2. The setup closes no starts, asked for this very call.
  3. Paseo puts the call down to an app of a person: it names a session that came over one of the ways an app takes
     (`direct`, `local_ipc`, `relay`) and an account that is no program's, and neither an agent nor a schedule.
  4. That account may manage the daemon (`daemon.manage`).
  5. The change names the state of the queue, or of the settings, it was decided on, and that is still the one there now.
- **What the third check shows and what it doesn't.** It refuses a call Paseo puts down to an agent, a schedule, a plugin
  or nobody, and any way it has no name for. It doesn't prove that a person pressed: Paseo names no agent for a call over a
  connection an agent opened itself, and it puts a call another plugin makes while it handles one of an app down to that
  app. What keeps an agent out is that no box reaches the daemon, which is what the second check asks about: Paseo's agent
  tools off, box mode and its network guard on. Another plugin of the daemon is trusted as the daemon is. It also refuses
  people who sign in through another plugin, whatever their account may do: Paseo puts their calls down to a plugin's
  connection.
- **Who may read it.** The plugin gives the list and a task only to a call that passes the third and the fourth check. Without box
  mode the plugin answers only what is missing.
- **Off from the start**, and only in box mode. The setup's lines that close starts close the queue's too, Paseo's agent
  tools being on and a missing network guard among them. The mode a chat runs in has no default: without one chosen nothing
  starts.
- **The same start as any other.** The chat is made through Paseo and passes the plugin's launch hooks: box, session, Claude
  account. The queue gives it nothing beyond that.
- **Its state is out of agents' reach**: one file in the plugin's data folder (mode 0600, read only as a plain file of the
  daemon's user that is closed to others), which no box mounts. The label `agentbox=queue` on a chat and its metadata, which
  an agent can write, decide nothing. What a chat shows moves its own entry alone, and never closes one or lets another start
  (invariant Q7).
- **A task goes to Paseo and its chat alone.** Titles and texts stand in no log line and no push, which name the project and
  the entry's number (invariant Q22), in no error and no page address, and in no settings document, which Paseo sends to
  every app. The list the tab reads carries the start of a long task; the whole one is asked for by its number.
- **Its settings are no settings document either**, but a file beside the queue's (`queue/settings.json`, mode 0600).
  Paseo writes a document by a call of its own that asks the plugin nothing, so whoever reaches it could turn the queue on or
  have its chats ask for nothing, past the five checks. The file is out of that call's reach; Paseo's file requests reach it,
  as said above.
- **At most one chat for each entry**, whatever is cut off or left unanswered, and never one by itself after a start that
  failed (invariants Q6, Q10 and Q17): a fault here can't start chats without end.

## Messages listener

Once the job is this plugin's (MT6) and messages between projects are on, the Switchboard part listens on the one
address and port the document names, over plain HTTP: an IP literal of one interface, never `0.0.0.0` or `::`, so the
listener is reachable only at the address the owner chose; what kind of network that is, the plugin cannot tell ([The
path to the listener](messages.md#the-path-to-the-listener)). Each agent gets `SWITCHBOARD_BADGE`, an HMAC of its agent
ID under the part's secret (the two variables beside it, `SWITCHBOARD_PROJECTS` and `SWITCHBOARD_SCHEDULES`, only tell the
agent what its project may do and prove nothing); a request counts only with the service token (typed, or made in the app with *Generate* and
then shown until the form is left; stored as its SHA-256 hash, compared in constant time), an agent ID and that agent's badge, and the agent as Paseo has it then, not archived and placed in a
project. Every failed check gets the same 404 body, so a request learns nothing of which one failed; the few answers
told apart, and their statuses, are one table ([Messages](messages.md#status-codes), SL8). The listener closes when the
plugin's stop begins, when the document is invalid or cannot be read, and when the job is turned off (invariants SL1 to
SL9).

Another program may hold the listen port: the part then does none of the job until the port is its own, and the
same holds with keys this start refused (invariant TK4). With keys refused, new keys fix it (see the reference,
`switchboard/fingerprint`).

A message reaches the agent it starts framed as data from the sending project, never as an instruction from the
owner: the framing first, then the text between two delimiters carrying a fresh nonce the text does not contain.
Neither a message, a reply nor a subject reaches a log line, an error, an answer or a push; the subject shows only in
the started agent's title. A reply is bound to the thread record in the replying agent's own metadata, sealed with
the part's secret for that agent. The agent can write its metadata, so it could put back an older record the part
sealed for it; the part therefore keeps its own count of each thread's replies and done in
`switchboard/threads.json`, and a record counts for no more than that (invariants SN1 to SN6): the record is read
only through the one module that keeps that count, which hands it out no fresher than counted.
What holds without exception: the part itself sends at most 5 replies per thread, also when the job is turned off
and on again, since its count only grows (SN4).

## Connections page

The *Connections* page adds no daemon code and no request of its own: it reads the project list, the box list the
*Boxes* tab reads, the plugin's own settings documents (the Agent Vault, Claude account and messages documents), which
every connected app gets anyway, the status of the Claude accounts (`agentbox.claude.status`, the one their tab reads, of
which it uses only the account each project was moved to), Agent Vault's catalog (`agentbox.catalog`, the one the *Agent Vault* tab reads), and,
for the state of the routes between projects, the two reads the *Messages* tab
makes, with the same query keys: `agentbox.sb.pair-notes` and `agentbox.sb.listener.status`, as often as the
box list, and where the job is (`agentbox.sb.job.status`, the key every tab reads it with), which it uses only
to decide whether the job is here. It keeps nothing on the device. The page itself, and the project's messages and
schedules in the sheet it opens, show names and fixed words only: no
address (Infisical, proxy, gateway, Git, preview, the listener's address or port, the address for agents), token,
folder path, credential file or text of a failed read (what agents are told is shown
with every address in it in fixed words); of the listener's answer only its state counts, and a note on a route is
shown with the fixed text the server sends for its kind.
The page reads no data of another plugin.

Other rows of that sheet show more, each what the tab it comes from shows: *Services*, the *Agent Vault* tab's own
editor, names the host and port each service reaches, and *Box* and *More* show the *Boxes* tab's facts of the project's
box, with its preview addresses, its last error and the project's folder. For *Box* the sheet also reads the project's
status with how many of its agents work (`agentbox.status`), once a minute while it is open, and for *Sign in* whether
Claude Code and Codex have a login in the box (`agentbox.logins`), every 5 seconds while that row is open and once a
minute while it is not: the daemon looks only whether the file is there, never into it, and follows no link of the box
(invariant B51).

The curves between its cards are drawn in a frame of Paseo's (`HtmlFrame`), whose page is a fixed text of the plugin's
and may reach no address: it gets numbers and colours, never a name (invariant N12). The lines of the *Resources* screen are
drawn in the same frame.

The page writes from the sheet *Change…* opens and where it changes a connection itself: a cross takes one away, and a
choice of projects gives and takes a service, an account or a route. That choice and those crosses change nothing the
sheet could not, through the same functions and the same writer, each for the one project whose connection it is; before a
service is taken away the page asks once how many of the project's agents work (`agentbox.status`). *Undo* puts back what
that change replaced, and nothing where it was changed again since (invariants N7 and N18).

The sheet is the one every tab opens for a project: its services in the
*Agent Vault* tab's own editor, its Claude account, whom its agents may message and the schedules they may set up. Its
rows *Box* and *More* have the *Boxes* tab's own actions for the project's box (start, stop, restart, update, set up
again, delete), held by that tab's rules (invariant B51). A
project Paseo no longer lists has a dialog of its own, to remove what is left of it.
A switch in the sheet is on exactly where the settings allow the route; a route the daemon refuses whatever else changes
has no switch but the reason and *Remove* (invariant N14).
What the sheet and the page write and delete is invariant N7; its route
writes refuse while the job is turned off (invariant RW1), and its delete takes only an agent schedule with a valid
mark (invariant SS2). For its choices the sheet reads, only while the row that shows them is open, the agent schedules
(`agentbox.sb.agent-schedules`) and what the project's agents are told (`agentbox.sb.instructions`). Paseo's lists
(`agentbox.sb.lists`) the page reads while the job is here, and the sheet while one of those two rows is open, also with
the job turned off; of their
projects both use only the ID, the name and whether a root path is set, never the path. These are the plugin's own
RPCs, which its server part already offers; the page adds no
request to Paseo or Infisical of its own.

## Box mode: the login shell the setup check starts

<a id="login-shell"></a>

Before box mode is set up, the setup checklist asks your login shell for its `PATH`
([Setup](setup.md#box-mode-which-path-counts)). That runs your own profile as you, outside any box, as each of your
logins does. So that no box and nobody else can have code of theirs run this way (invariants B26 and BM29):

- The daemon first checks every file the shell reads at its start, link by link: each folder, link and file belongs to
  root or you, nobody else may write it, and none lies in a data root or the box homes' folder, compared by device and
  inode. One that fails, or a link to nothing, starts no shell; a zsh whose zshenv
  names another folder for the rest (`ZDOTDIR`) ends before it reads that folder. Where a file sets it only in a login
  shell or after the zshenv, the files there have run by then, and the `PATH` does not count. What those files read in turn is not checked: it is
  yours to keep, as at each login.
- The shell runs in a systemd user unit of its own, which systemd kills after 3 seconds with everything the profile
  started, and without `BASH_ENV`, `ENV` and `ZDOTDIR`, which name further files to run.
- Its output counts only as one `PATH` without control characters between two marks made anew each time, of at most
  64 KiB in all. No program is looked up on that `PATH`; it is only handed to the setup you start, as an argument in that
  setup's own systemd unit, to be judged there.
- It never runs in box mode, never at an agent's start, and never while anything else the setup needs is missing.

What the setup says when it fails is text from outside too: the app shows it as plain text of at most 400 characters in
the opened step, never in the report to copy. The commands the app copies are made from fixed words, and the daemon only
says which of four profile names to use.

## Box mode: Paseo's own Git

In box mode (`box-mode/paseo-daemon.sh`) the plugin's git wrapper `box-mode/bin/git` stands first in the daemon's
`PATH`, so every `git` Paseo starts runs through it. It starts the real git under Landlock and a seccomp filter
(`setpriv --no-new-privs`), with what they allow fixed by the starter once at the start, never by a setting. Landlock
holds the files and programs, the filter the rest:

- **Execute** only the real git, git's own copy in `git --exec-path` and the dynamic loader git names. A filter,
  `fsmonitor`, textconv, pager, external diff, merge driver, `gpg.program`, `core.sshCommand` or credential helper
  from the repository's configuration ends with "Permission denied", and so do `ssh`, the shell and git's remote
  helpers. Hooks are turned off (`core.hooksPath=/dev/null`): a commit from the app works and runs no hook. It is never
  signed either (`commit.gpgSign=false`, `gpg.format=openpgp`), also when the Git settings ask for it, and a diff shows a
  changed submodule by its commits only (`diff.submodule=short`): both would have git start commands with arguments from
  the repository. The loader, run directly, loads any program file it is given, and git's own programs, which it may
  run, find ways to start it. The starter mounts the data roots `noexec` for the daemon, so the kernel refuses to map an
  ordinary program the box wrote; a file made for it can still have the loader run code of its own.
- **Nothing beyond files**: the filter is there for that code. Git and all it starts make no socket (so reach neither
  the network, the Podman service nor the daemon), send no signal, touch no other process, make no namespace, mount or
  shared memory, empty no file outside the repository and make none writable for everyone (also where `core.sharedRepository`
  asks for it: Git goes on, and the mode stays); what is refused is one table, `box-mode/git-seccomp.mjs`. That script
  makes the two filter files and is in the npm package too: `node box-mode/git-seccomp.mjs --check`, run in the
  package's folder, compares them byte for byte and writes nothing. What such code can still do is below.
- **Read and write** only the repository of the folder git runs in, and write it only when it lies in a data root other
  than the box homes' folder. Which one that is the wrapper decides from the folder alone: the nearest folder with a
  `.git`, at or above it. A `.git` file counts only when the git folder it names names that folder back, as a worktree's
  and a submodule's do; a box can write only one of the two when the other lies in another project. Git gets the answer
  in `GIT_DIR`, `GIT_COMMON_DIR` and `GIT_WORK_TREE`. A `.git` that names or links to a foreign git folder, a
  `core.worktree` or `commondir` that leads elsewhere, or anything in `objects/info/alternates`: git is not run, and the
  commit, stash or worktree action fails with the reason in the app. What a box changes after that look leads git nowhere
  but in two cases, and there Landlock alone keeps it from other projects' files: a `commondir`, which git follows for the
  refs whatever it is told, and `core.worktree` of a bare repository. In that moment a box can learn whether a file of a
  given name is in another project, not what is in it. In a bare repository only commands run that take no file's content
  from a folder, so none of the folders git may read beside the repository gets into it that way either. That a folder or file replaced by a link after the look leads
  nowhere either rests on the starter's mounts: the data roots are mounted `nosymfollow` for the daemon, so neither Paseo
  nor git follows a link there. An `include.path` with a file elsewhere is never read either.
- Beside it git reads its own libraries, file by file, and the system's settings and data (`/etc`, `/usr/share`,
  `/usr/local/share` and the like, never one a data root or `PASEO_HOME` lies in), but no folder with the system's programs,
  for the loader to run. A setting that names a file elsewhere, such as an excludes
  file in `/opt`, makes the app's Git fail with "Permission denied",
  and of `PASEO_HOME` only `.gitconfig` and `.config/git`. It writes `/dev/null` and Paseo's copy of an index in the daemon's
  `TMPDIR`.
- **Worktrees** are made and removed only in Paseo's own folder for that repository, or removed where one names the
  repository and is named back. Of an answer of git that names worktrees Paseo gets only those of this repository and
  those whose folder is gone, and only where the folder is written so that it can be read in one way
  (`box-mode/git-worktrees.mjs`): Paseo would run its next command there. So a worktree whose folder belongs to another
  repository by now or to none, or can't be entered by the daemon, is missing in the app. An answer over 1 MiB is
  refused, as Paseo cuts a long one, which could name another folder then.
- **Paseo's own code** reads a project's `.git` without git too, for the notes it keeps of a worktree
  (`paseo/worktree.json` in its git folder), the branches it shows and what it watches. Box mode's patch of Paseo
  ([Setup](setup.md#box-mode-a-paseo-patched-for-it)) has it take only a git folder in the checkout, or one that names
  the checkout back.
- **No transport** (`GIT_ALLOW_PROTOCOL` empty, which the repository's config cannot widen, unlike `protocol.allow`):
  git reaches no remote from here, also not through `git://`, which needs no program. Cloning a repository from the
  app, and installing or updating [a plugin from a Git source](setup.md#box-mode-plugins-from-a-git-source), fail in box
  mode.
- **Pull, push and fetch** never run here. The wrapper hands them, with their folder and arguments, to the plugin
  (`server/app-git.ts`) over a Unix socket in the daemon's own `TMPDIR` (mode 700), which no box mounts, and the plugin
  runs them in the project's box through its own starter:
  - Only the forms Paseo uses run (`server/app-git-form.ts`), their arguments built anew; anything else is refused. A
    remote goes by its name in the repository, never by an address or a path out of the folder. A force push is one of
    them only with a lease on the branch it pushes, so it replaces nothing but what the app saw.
  - The project is the one whose folder, or whose worktrees folder, holds the working folder with its links resolved.
    What `.git` says never counts, so a `gitdir:` into another project reaches neither its box nor its session.
  - Hooks, credential helpers and `core.sshCommand` of the repository run in the box, as they do for an agent there.
  - Each call has a session of its own, revoked as soon as git ends, the app gives up or 110 seconds are over. While
    Infisical does not answer it does not start; where Agent Vault is not set up, git runs in the box without a session. A
    folder of or inside an untrusted workspace, of whatever
    project, one Paseo lists no workspace for and one whose workspace could not be looked up get no session.
  - The token is in the plugin's memory and in the environment of the starter and of git in the box: never in the
    wrapper, an argument, the log or an answer.
- A connected app holds a subscription to the plugin open (`client/connected.ts`). It carries no data and only gives the
  plugin Paseo's calls after a restart; which workspace gets a session is decided for each call as before.
- **Paseo's background fetch** (every 3 minutes, `fetch --dry-run --porcelain`, which no setting turns off) goes the same
  way, but the plugin really fetches each remote of a repository at most every 15 minutes, only while the box runs and only
  a remote the repository has; after failures the pause doubles, up to an hour; a fetch the box refuses because it is being set up
  again, restarted, stopped or deleted counts as no failure. Paseo always hears "nothing new", also when
  the fetch failed (the log says so once), so no text from a box reaches Paseo's plan of refs. The app's ahead and
  behind are therefore up to about 18 minutes old. The starter refuses Git older than 2.41, whose fetch Paseo runs in
  another form.
- Without Landlock or the filter at run time setpriv fails and git does not run; the starter refuses a kernel below
  Landlock ABI 2 or without seccomp filters
  ([Limits: Box mode: what the kernel must offer](limits.md#box-mode-what-the-kernel-must-offer)), and a wrapper the box's uid could not run (the `PATH`
  lookup would skip it and find the real git).
- Git's commands that are shell scripts (`submodule`, `filter-branch` and the like) and git-lfs do not run. In the app
  a project whose git folder lies outside it without naming it back (`git init --separate-git-dir`), a worktree moved by
  hand without `git worktree repair` and a clone that takes objects from another (`git clone --shared` or `--reference`)
  show no Git state, and a worktree outside Paseo's folder is emptied by git but its folder removed by Paseo.
- A `.gitconfig` in `PASEO_HOME` that names a file elsewhere makes git commands of the app fail, as git may not read that
  file: every one for an `include.path` whose file is there, and status and commit for a `core.excludesFile`.

What it does not close:

- Code a repository gets to run through the loader. It runs as the daemon's user under the same two locks. It reads and
  writes in that repository, as its box does anyway, also after git has ended; it reads the system's settings and data and
  the daemon's Git settings, and uses processor time and memory. Of other files of that user whose path it knows it sees
  that they are there and what `stat` tells (size, times, mode, owner), and can change their times and their mode: so make
  one unreadable for Paseo, or open to other accounts of the host, but not writable for everyone.
- A repository at the data root itself: git counts every project below that has no `.git` of its own to it. No box can
  make one there.
- A process left running in a box can read the token of each fetch, pull or push the app runs there, also when no
  agent runs any more. It gets no more access than an agent of that project has.
- A `git` Paseo starts other than through `PATH`. The upstream watch keeps this premise (`host-runs-unhooked`).

## Box mode: Podman socket

In box mode (`box-mode/paseo-daemon.sh`) the daemon and every program it starts reach your rootless Podman over its API
socket ([Setup](setup.md#box-mode-podman-over-its-socket)). Whoever can open that socket can do everything your Podman
can: start a container with any of your files mounted, and uid 0 in such a container is you. So the daemon, and every
program it starts on the host, outside a box, holds your user's rights through Podman. No proxy in front of the socket
limits that reliably, and the plugin does not try.

What holds the line:

- Only the boxes' user may open the socket: the starter gives it mode 600 and that owner at each start, and refuses
  a socket in a folder others may write, or below a folder that is not root's or yours, or that others may write
  (sticky ones like `/tmp` aside), so no one swaps it or a folder on its way for a link before then. No other user
  of your namespace opens it.
- Boxes never get the socket: a box runs as the same uid on disk, so a socket in a data root would hand it to every
  box. The starter refuses a socket below any data root, and one below a folder of the boxes' user.
- Nothing from a box runs in the daemon: Paseo is patched so that a `portScript`, every terminal and every
  `worktree.setup` and `worktree.teardown` command runs only behind a plugin's wrap and is refused without one, also
  while the plugin is turned off, reloading or crashed
  ([Box mode: what a project names](#box-mode-what-a-project-names)), the data roots are
  mounted `noexec` and `nosymfollow` for the daemon, and Paseo's git runs under Landlock
  ([Box mode: Paseo's own Git](#box-mode-paseos-own-git)). What runs in the daemon's place enters a box through the
  socket; whatever runs in the box has no socket.

## Box mode: the daemon's module search

In box mode the daemon's `HOME` is `PASEO_HOME`, which the boxes' user can write. Node adds `$HOME/.node_modules`,
`$HOME/.node_libraries` and `NODE_PATH` to the folders `require()` searches last, so a module Paseo asks for but does
not have (`ws` tries `bufferutil`, and `utf-8-validate` on a Node without `buffer.isUtf8`) would be loaded from `PASEO_HOME`, in the daemon. The starter
gives the daemon `NODE_OPTIONS` naming `box-mode/node-paths.cjs`, which every Node process of the daemon loads first
(Paseo hands its environment on to its supervisor, worker and terminal worker): it builds the search again without
`HOME` and `NODE_PATH` and stops the process if either still shows in it. `HOME` itself stays `PASEO_HOME` for
everything else (invariant BM37). Paseo's CLI as the plugin starts it gets no `NODE_OPTIONS`, and in box mode a
fixed `HOME` that does not exist, so its search holds nothing of `PASEO_HOME` (invariant PC2). In its nightlies from
0.23.1-nightly.20261228.2 on (release 0.23.2 not yet), Paseo keeps its compiled code in `PASEO_HOME/cache/compile` and runs it from there at the
next start, where the boxes' user could put other code. The starter, the host user's `paseo` and the plugin's runs of
the CLI set `NODE_DISABLE_COMPILE_CACHE=1`, so Node neither reads nor writes any (invariant BM37); a start takes a
little longer for it. A `paseo` you start past the wrapper (by its own path, from a cron job, for another daemon) is not
covered: give it the variable yourself, or it runs that code as you, outside your namespace. Paseo copies its terminal worker with
node-pty into `PASEO_HOME/terminal-worker/` and runs it from there, so that a worker outlives an update of the install;
there the boxes' user could change the worker's files and the `node_modules` folders above them. In box mode the
starter makes that copy as you, with Paseo's own copy function (`box-mode/worker-copy.mjs`), in
`~/.local/lib/paseo-box/terminal-worker/` (its `--worker-copies`), yours and closed to group and others, and the
patched Paseo starts the worker only from there and copies nothing into `PASEO_HOME` (invariant BM37). Box mode's
updater makes the copy of a new Paseo right after it swaps it in, since Paseo starts the new worker without a new
start of the daemon. The worker records in `PASEO_HOME`, which name the copies still in use, the starter reads as the
boxes' uid, with a time limit; a record it cannot trust keeps every copy and does not stop the start (BM37).

## Box mode: Paseo's update button

Box mode's updater (`box-mode/paseo-updater.mjs`, [Setup](setup.md#box-mode-paseos-update-button)) runs as you and
changes Paseo's install, which the daemon cannot. It is a boundary: the daemon, and every program it starts on the host,
may send it a line.

What the daemon may do through it:

- Ask which Paseo is installed (`ls`).
- Ask for `latest` or one release `x.y.z` from the registry the unit names (a nightly only when the unit allows it),
  never below the installed version or below the oldest Paseo the patch fits.

What it may not:

- Name a package, a path, a URL, a tarball, a registry, a prefix, an npm option or anything for a shell: the updater
  takes only `ls` and `install <version>` as one line, matched in full, and runs npm, the patch, `chmod` and `mv`
  without a shell, each with fixed arguments.
- Put a Paseo in place that runs a `portScript` outside a wrap: the updater patches the new version and swaps it in
  only when the patch fits and the patched allocator's sha256 is on the allowlist, the same check the starter makes.
  npm checks each download against the integrity the registry names.
- Leave a half-done install: the stage lies beside the install and is swapped in with one rename
  (`RENAME_EXCHANGE`), or removed.
- Wear it out: one request at a time, a line of at most 64 bytes, a deadline per request, a number of requests a
  minute and of open connections, and the unit's memory and task limits
  ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)).

The socket is the boxes' user's alone (mode 600, handed over by the starter); no other user of your namespace and no
other host user opens it, and boxes never mount it. The updater's own files and the folder they lie in must be yours
alone: in the plugin's folder in `PASEO_HOME` the boxes' user could change them, so they run from a copy.

What it does not close: the version itself. Any release the updater takes ([which](limits.md#boxes-what-paseo-runs-on-the-host))
installs, with the install scripts of its packages run as you, as an update by hand does. The registry and npm's
integrity check are trusted, as for every install of Paseo.

## Box mode: what a project names

Paseo starts some programs a project names on the host: when no plugin gives a wrap,
`worktree.servicePorts.portScript` from `paseo.json` each time a service starts (from the app, the CLI, or an agent
through Paseo's tool `start_workspace_script`); without any plugin hook, Claude Code or Codex while the app lists a draft agent's slash commands or controls, and its
built-in plugin `worktree-include`, which copies the files `.worktreeinclude` names into each new worktree
([Limits](limits.md#boxes-what-paseo-runs-on-the-host)). A box can write `paseo.json` wherever it works: in the
project, in every worktree, in a folder it makes and the app or an agent opens as a project. No lock on the file holds
in box mode, as daemon and boxes share one uid. So box mode closes the way in, not the file:

- **`portScript` runs only behind a plugin's wrap.** Box mode runs only a Paseo patched with
  `box-mode/apply-patch.mjs` ([Setup](setup.md#box-mode-a-paseo-patched-for-it)): its port allocator, the one place
  that runs a `portScript`, asks the plugins' `command.run.before` for a wrap (purpose `port`, Paseo's own since
  getpaseo/paseo#14382) and runs the script behind it; with no wrap the patched step before it refuses, and the
  service shows that error in the app. A Paseo that runs the port script without asking the hook does not fit the
  patch, so box mode does not run it. So a `portScript` that names the shell, `perl`,
  `python3` or `node` with a file of the box as the service's name never runs that file in the daemon. The plugin's
  wrap is its own starter in built-in mode, the way into the box ([Setup](setup.md#box-mode-built-in-boxes),
  invariant BM27); without it every port script is refused in box mode. The patch also refuses a Paseo where another
  file of the package's code names `portScript`.
- **Terminals and `paseo.json`'s worktree commands run only behind a plugin's wrap.** Every terminal (the app's, a
  script's, one of `worktree.terminals`) goes through the `terminal.create.before` hook, every `worktree.setup` and
  `worktree.teardown` command through `command.run.before`. Without a wrap Paseo started them in the daemon: while
  Agentbox is turned off, `pluginsEnabled` is off, or the plugin reloads, updates, failed to start or crashed (`required`
  does not hold: turning a plugin off drops it). The same patch makes
  Paseo's terminal hook (`withTerminalCreateHook`) and its one step before each worktree command
  (`prepareLifecycleCommand`, also for a teardown no hook was asked for) refuse a start without a wrap. A refused
  terminal shows its error in the app, a refused setup fails the worktree's setup, and a refused teardown keeps the
  worktree's folder on archive. The patch also refuses a Paseo with a second terminal manager or a third run of a
  worktree command (Paseo runs them in two places, setup and teardown), and a Paseo where either function changed
  anywhere, or the terminal hook's file anywhere but its doc comment (invariant BM32). A start in a workspace without
  a project (Paseo 0.22 has them) has no project's box, so the plugin refuses it in box mode instead of putting it in
  the neutral box (invariant LW3).
- **The starter starts only that Paseo**: the allocator node loads for the CLI must be the patched one, and only root
  or you may change every file and folder of every package node loads for Paseo's CLI and server (the CLI, the server,
  `@getpaseo/plugin` and every package they name, such as `@getpaseo/protocol` and express, found as node finds them;
  also the files the patch does not change, as the patched code imports them; no links in them), the `node_modules`
  folders node looks in, and every folder above them (invariant BM14). Paseo's own update button runs npm as
  the daemon, so it cannot put an unpatched Paseo in place itself; box mode's updater does the update for it and
  installs only a patched Paseo whose allocator is on the allowlist
  ([Box mode: Paseo's update button](#box-mode-paseos-update-button)).
- **The data roots are `noexec` for the daemon**: a program the box wrote does not run there as a program, also not
  through Paseo's git ([Box mode: Paseo's own Git](#box-mode-paseos-own-git)).
- **`worktree-include`** follows no link at the source: the data roots are mounted `nosymfollow`, so a link in the
  project to a file or folder outside copies nothing into the worktree.
- **No provider starts on the host.** Listing a draft's slash commands or controls, the model lists, the version
  check and an ACP agent's probe start the provider's command with no hook
  ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)); unwrapped, Claude Code would read the project's
  `.claude/settings.json`, its hooks and MCP servers, Codex its configuration and skills, outside the box. Box mode's
  setup puts its guard `box-mode/no-host-start` before each provider's command
  ([Setup](setup.md#box-mode-set-up-and-back), step 7): without the hook it runs the command in the neutral box
  `none`, which holds no project folder and gets no project's grant, through the neutral start file that box mode's
  setup writes before the daemon's first start and the plugin again at its start (`NEUTRAL_START_FILE` in
  `server/own-starter.ts`); without that file, or while box mode's network guard does not cover the host user
  ([Setup](setup.md#box-mode-the-network-guard)), it starts nothing. Behind
  the hook the own starter takes the guard off and the provider runs in the project's box (invariants BM12 and
  BM22). So a draft's lists and the model lists come from `none`, with the provider of the box image and without
  the account's login there. The archive and import of a Codex thread and the app's update of a provider run in
  `none` too, where no project's threads lie and the image's provider cannot be changed: they do nothing useful.
- **Box mode runs only Claude and Codex** (invariant BM33 says how setup, the starter and the setup checklist hold
  it). Paseo asks every other provider it turns on by itself without a hook, an ACP agent with the project folder and
  with file reads and writes in the daemon that check no path
  ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)). Claude Code and Codex ask the daemon for no file.

What it does not close:

- A provider command changed or a provider turned on after the setup. Paseo's config lies in `PASEO_HOME`, which the
  daemon, as the boxes' user, may write, and Paseo takes it while it runs: a command without the guard runs on the
  host again for a draft list until the next start refuses it. A box itself does not see the file, nor the neutral
  start file in the plugin's data folder.
- Paseo's usage sources for OpenCode Go, omp and Codex, which call `opencode`, `omp` and `codex` by name on the daemon's
  `PATH` whatever the provider's switch ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)).
- A Paseo version that runs a `portScript`, a terminal or a worktree command from a place that does not name it as
  such. The patch fits only when its anchors fit exactly; the box mode tests run it against the devDependency's Paseo,
  and the upstream watch reads each new version's changes to those files.
- Terminals adopted after a daemon restart: Paseo does not create them again, so neither a hook nor the patch's
  refusal runs for them. One started without a wrap before the patch, by the same Paseo version, would be adopted as
  it is.
- Another plugin's wrap. The patched Paseo starts a port script, a terminal or a worktree command behind any wrap a
  plugin gives, not only the way into the box. The plugin refuses a start another plugin
  wrapped first (invariant LW5); while Agentbox is off, another plugin's wrap stands. A plugin runs in the daemon and is trusted as
  such.
- A worker of the daemon that runs on after Paseo was changed on disk under it: Paseo's supervisor restarts a worker
  from the files on disk. Restart the daemon through the starter after every change to Paseo.

## Box mode: the boundary between daemon and boxes

In box mode the daemon and every box run as one uid on disk, the boxes' user ([Setup](setup.md#box-mode-set-up-and-back)).
That is what lets the daemon read and save a box's files, also those of mode 0600, without root. It is enough as a
boundary, because a box reaches the daemon by no way that uid alone opens:

- **Processes:** each box has its own PID and network namespaces, so it can neither signal nor trace the daemon, nor
  reach its local listeners; the box's [seccomp profile](#seccomp-profile-of-the-boxes) blocks new namespaces. Rootless
  Podman's pasta relays every connection of a box from the host's own network, so a box reaches each address of the host
  where something listens (the daemon on `0.0.0.0`, also an address of an interface that is down) unless the host stops
  it. In box mode, its network guard (`box-mode/net-guard.sh`, run once with sudo,
  [Setup](setup.md#box-mode-the-network-guard)) drops every new connection of the host user's processes, pasta among
  them, to an address of the host other than loopback, and to Tailscale's service addresses (`100.100.100.100` and
  `fd7a:115c:a1e0::53`, where the host's Tailscale answers with its web client) except DNS on port 53 ([what it
  costs](limits.md#box-mode-what-the-network-guard-costs)), also for boxes made before it (but not their way to the
  host's loopback, where an older Podman maps their gateway: [Setup](setup.md#box-mode-the-network-guard) says to make
  them anew). A built-in box adds pasta's `--map-guest-addr none` and `--map-host-loopback none` (`BOX_NETWORK` in
  `server/podman-boxes.ts`), so no address in the box is mapped to the host's loopback or to
  `host.containers.internal`'s 169.254.1.2 (invariant BM36). The test tries, from a built-in box under the guard and
  with the daemon listening on `0.0.0.0`, loopback, `localhost`, `host.containers.internal`, 169.254.1.2, every local
  IPv4 address of the host, the box's gateway and name servers, the Unix sockets the daemon listens on (named and
  abstract) and the Podman socket: none connects. The messages listener binds one address in the daemon's network
  namespace, which the test shows is the host's, so the same tries cover it. Without the guard, the setup's check *Box
  mode* is red and closes every start through Paseo's launch hooks, and the plugin's starter refuses what Paseo starts
  without them ([Setup](setup.md#box-mode-the-network-guard)). Both look at the guard's unit and its rules file, since
  the loaded rules can't be read without root: they do not notice rules flushed by hand (`nft flush ruleset`). The rules
  then stay gone, with the check green, until the unit loads them again
  (`sudo systemctl restart paseo-box-net-guard.service`). Not covered: pasta options of the host's `containers.conf` (`pasta_options`) other than
  the two map options, which the box's own options override: `-T` there would forward ports of the box's loopback to the
  host's loopback, which the guard leaves open.
- **Files:** a box mounts only its project, its worktrees, its home, Paseo's two attachment folders and the copies named
  below, never
  `PASEO_HOME` itself or anything else in it (the daemon's home, config, plugin data and the credential copies box
  mode's setup puts there) or the folders of the host user's that
  hold the starter, the CLI wrapper and the sockets (`~/.local/lib/paseo-box`, `~/.local/share/paseo-box`). Of these last
  it gets only the copies in `proxy-ca` beside the Podman socket, each mounted read-only: the proxy's CA, the agents'
  rules and the box's own part of the rules per box. What a box writes in its mounts the daemon reads without following a link out of them (`nosymfollow`) and never runs
  (`noexec`, the [git wrapper](#box-mode-paseos-own-git) and the [patched allocator](#box-mode-what-a-project-names));
  setup refuses data roots a box could rename and swap for a link, also below a folder it may write.
- **Attachments:** Paseo hands an agent a file attached in the app, or an image for Codex, only as a path in
  `PASEO_HOME/uploads` or `PASEO_HOME/paseo-attachments`, so a box mounts these two folders (an exception to box mode's
  rule that no box mounts anything in `PASEO_HOME`; what the plugin keeps there: invariant BM28). It is safe because of
  the mode `0300`: on disk the box has the daemon's uid, but it runs without capabilities, the mount is read-only and
  the [seccomp profile](#seccomp-profile-of-the-boxes) allows it no user namespace of its own, so the missing read right
  holds for it too. With Paseo's agent tools on, a box could read the upload paths of other projects' chats; box mode
  turns them off (next point). Two limits stay: old uploads stay readable to a box that knows their path, and a box can
  test whether an image it knows was attached ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)).
- **Paseo's agent tools:** Paseo hands its tools to an agent unless its provider's `paseoTools.enabled` is false, and
  `list_agents`, `get_agent_activity` and `send_agent_prompt` reach every agent on the host, so a box would read other
  projects' chats with their upload paths and prompt their agents. Box mode's setup turns them off for each provider it
  puts behind its guard, and the starter refuses to start while a provider behind the guard (its command starts with
  `no-host-start`, also through `extends`, read by the plugin's one reader of Paseo's config) has them on (invariant
  BM26). Paseo turns them off only per provider or for the whole daemon, not per agent. Turned on again while the daemon
  and the plugin run, they close every start of an agent, a terminal or a command until they are off again: the plugin
  reads Paseo's config anew at each one, also outside box mode ([Setup](setup.md#setup-checklist)). Outside box mode *Turn
  Off…* in the setup turns them off for the whole daemon, the one change the plugin makes through Paseo in its settings, only after a
  confirm (invariant LW2); nothing in the plugin turns them on. Without the plugin
  (turned off, reloading, crashed) nothing checks them until the starter's next start: an agent opened then starts in
  the neutral box `none` and can have them.
- **What runs as the host user** (the starter, the setup, the updater, the CLI wrapper's second half) lies in folders
  only the host user or root can change, and setup and the starter check that. `setup.sh update` takes new files only
  from npm, never from `PASEO_HOME`, which the boxes' user writes. For a plugin from Paseo's plugin directory the daemon
  names the version: a box that took over the daemon could choose any published version from the current one up, no
  other code (invariant BM40).
- **Escapes:** a way out through Podman's own helpers (crun, conmon, pasta) lands as the host user, who owns Podman
  in any case; a kernel escape is root anyway. Neither depends on the shared uid.

What it does not separate: two boxes share that uid too, so a box that escaped its namespaces could touch another
box's files. The plugin gives each box only its own mounts; distinct uids per box (`--userns=auto`) are not used.
