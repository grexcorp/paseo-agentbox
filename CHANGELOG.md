# Changelog

## Unreleased

## 1.0.0-rc.1

A prerelease of the first version, to try out. In short:

- **What it does:** every project gets a box of its own for its agents, terminals and worktree commands, and the agents
  use services through Infisical Agent Vault without ever holding a service's real token.
- **New, boxes:** the plugin builds the box image and makes, starts, stops and deletes the boxes itself, with rootless
  Podman. A setup checklist in the *Boxes* tab says what is still missing on the host.
- **New, box mode (optional):** Paseo's daemon runs as the boxes' user instead of as you, so the separation is stronger.
  It needs Linux and Paseo 0.22.4 or later, a newer release only once the plugin supports it
  ([Setup](docs/setup.md#box-mode-set-up-and-back)).
- **New, messages and scheduled runs:** agents of different projects message each other, only along routes you allow,
  and runs of the schedules you choose to tidy up are archived when they have nothing new
  ([Messages and scheduled runs](docs/messages.md)).
- **New, *Connections* page:** it shows for each project its services, its Claude account, its box and whom it may
  message. Every tab has a new, calmer look.
- **Coming from `paseo-infisical-agent-vault`:** this is another plugin, not an update. It takes over no settings and no
  stored credentials: remove the old plugin, install this one, connect Agent Vault again and choose each project's
  services and Claude account again. Have a client ID and secret of your Infisical identity at hand.
- **Needed now:** Paseo 0.21.0 or later (was 0.18.2), rootless Podman 4.2.0 or later and pasta (the package `passt`) of
  a release after 9 April 2025, which the setup checklist does not check. Without Podman no agent and no terminal
  starts. A box program of your own (`AGENT_VAULT_BOX_COMMAND`) is no longer used.
- **The first start in a project makes its box.** Outside box mode the project's files then belong to the box's user:
  outside the box you can no longer change them, and read only those every user may read (not a `.env` with mode 600,
  for example) ([Setup](docs/setup.md#built-in-boxes)).
- **Boxes made before this version** keep the files they were given through hard links, also after *Set Up Again*, and
  can still change them outside their project. For boxes made without box mode, the `find` command in
  [Security](docs/security.md#box-overview-and-actions) names such files.

### New package

`paseo-agentbox` is a new package and starts at 1.0.0: the plugin *Agentbox* with the plugin ID `agentbox`, its data
folder `$PASEO_HOME/plugin-data/agentbox`. It takes the place of `paseo-infisical-agent-vault` and takes over no settings:
[Coming from the old plugin](docs/setup.md#coming-from-the-old-plugin).

The docs have a new README and a [guide](docs/guide/README.md) in small steps, and the plugin a logo and pictures of its own.

The license is now MITNC-1.0 instead of MIT ([LICENSE](LICENSE)); the parts from Podman and Paseo stay under Apache-2.0
([THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)).

### Changed

- Built-in boxes: a box can have up to five preview addresses, to have several pages open at once. *Preview addresses per
  box* in the *Boxes* tab says how many; it is 1 until you change it, and holds for new boxes and after *Set Up Again*. The first
  address and `PREVIEW_URL` stay as they are, `PREVIEW_URLS` holds all of them, and the tab shows and opens each. The
  further ports are 27100 to 27499, on `127.0.0.1` alone; a service of `paseo.json` that gets a port there, fixed, from
  `servicePorts.range` or from a `portScript`, no longer starts
  (docs/setup.md, "Built-in boxes"; invariant B39).
- The client ID and secret stored in the app are sent only to the Infisical they were entered for. After a change of the
  Infisical URL to another address the app asks for both again; changed back, they work again. Credential files you
  manage yourself are read only when they hold an Infisical client ID or client secret and nothing else (docs/security.md,
  "Client ID and secret"; invariant S9).
- Built-in boxes: the plugin downloads nothing for the box image before you agreed once. The first start of an agent, and
  in box mode the start of the plugin, built the image by itself. Until you agree, a start is refused with the way to
  *Build Image* in the *Boxes* tab, and *Create Box…* opens the same dialog, which now says what is loaded from where. Setting up
  box mode from the app counts as agreeing, `setup.sh on` in a terminal does not. After that the plugin builds as before,
  also a new version's image. A box image that is already there counts, so an update turns nothing off (docs/setup.md,
  "Built-in boxes"; invariant B38).
- Box mode: `~/.local/lib/paseo-box/box-mode/setup.sh update` brings box mode and the plugin to a new version with one
  command. Chats, projects, settings and boxes stay; before, the way was `off` and `on`, which left them behind. A step that
  fails puts the host's files, the units and Paseo back; the plugin itself may have the new version already, and the next
  `update` goes on from there. It works for a plugin from npm or Paseo's plugin directory, not from a Git source. A
  host set up before: this once `off`, install the plugin anew, `on` (docs/setup.md, "Box mode: update"; invariant BM40).
- Box mode from the app: *Set Up Box Mode…* is offered only when the setup can start. It was offered while box mode's
  `paseo` was not first on your `PATH`; the setup then refused, and the app did not say why. The step now copies the
  command that puts it there. What counts is the `PATH` of your login shell (bash, zsh, sh or dash), no longer the one
  of the daemon's unit, which counts only when the shell's can't be read. A setup that did not finish now says how it
  ended: refused with its reason, a step that failed and was put back, or one to put back by hand with the command for
  it, and one that was killed halfway is said as such, also after a restart, where it counted as set up
  (docs/setup.md, "Box mode: set up from the app"; invariants BM21 and BM29).
- Box mode: after `setup.sh off` and `on` again, a project's box can have its old home back, with its login and chats.
  *Create Box…* names the folder found and when it last changed, and asks whether it is this project's. *Yes* makes
  the box on it (every agent of the project can then read that login and those chats), *No* renames the folder,
  deletes nothing and starts empty. Nothing is given to a project without that answer (invariant B29). Paseo's own
  list of chats, its projects and settings from the earlier box mode do not come back.
- Box mode: *Set Up Again*, and *Create Box* after *Delete Box* without its chats, take over the home of a box made
  outside box mode, with its logins and chats, the shared box `none` too. Before, *Set Up Again* failed and *Create
  Box* began empty. The plugin stops the box, copies its home into the box homes' folder (it needs that space again)
  and leaves the old home where it was. *Delete Box* with its chats now removes both homes (docs/setup.md, "Box mode:
  set up and back"; invariants B29 and B30).
- Box mode: the setup in the *Boxes* tab says when box mode's files on the host are older than the plugin, as after an
  update of the plugin in the app alone, with the `setup.sh update` command to copy. Agents start all the same.
- Box mode: a pull or push from the app that fails says more exactly why. A remote over SSH gets a sentence of its
  own: the project's access doesn't apply there, so give the remote its `https://` address. The sentences about a
  missing bundle, trust, workspace or connection to Infisical come only when Git failed at the access, no longer
  before a merge conflict. After a restart of the plugin, pull and push work as soon as the app is connected, without
  opening the Boxes tab first, and a background fetch that meets a busy box is made up for in the next round
  (invariant BM8).
- Built-in boxes: *Create Box* no longer gives a box files outside its project. A project file that was a hard link, as
  pnpm and a local `git clone` make them, is the same file in another folder, and the box could then change it there.
  Each such file now becomes a copy of its own first; if that fails, no box is made and the daemon log names the file.
  A box made before keeps what it was given (docs/security.md, "Box overview and actions"; invariant B37).
- Box mode: `net-guard.sh on`, run again while the network guard is on, replaces its rules in one step. It stopped and
  started the guard's unit, so for a moment the host had no guard, and a connection a box opened then stayed open. If
  the new rules cannot be loaded, the old ones stay in force and `on` ends with an error (invariant BM36).
- Box mode: when `setup.sh on` fails while its terminal is gone (a lost SSH connection), it now puts everything back.
  It stopped at the first line it could not print, and a later `on` said box mode was set up already (invariant BM21).
- Box mode: `setup.sh on` refuses a value with a space, a tab or a line break in `--root`, `--provider` and the
  options for your own box files, before it changes anything. It took `--root "/a /b"` as two data roots, and a later
  `update` refused with "unknown argument" (invariant BM21).
- Box mode: pull and push from the app work, also in worktrees. They run in the project's box with a session of their own,
  so they have the access of the project's bundles and no more. Paseo's background fetch runs there too, at most every
  15 minutes per repository and only while the box runs, so the app shows what there is to pull (invariant BM8;
  docs/security.md, "Box mode: Paseo's own Git").
- Box mode: its setup takes a Paseo installed with npm's prefix `~/.local`. It refused one, as npm's link to Paseo lies
  where the setup linked its CLI wrapper, `~/.local/bin/paseo`. The wrapper now has a folder of its own, which comes
  first on your `PATH`: `export PATH="$HOME/.local/lib/paseo-box/cli:$PATH"` in your shell's profile. `on` refuses without it and names the line. A host set up before: `off`
  and `on` remove the old link (invariant BM21).
- Box mode: `setup.sh off` removes the boxes made in box mode, the shared one too. They kept their names and preview
  ports, so no box of these names could be made after `off`, nor after the next `on`. Their homes stay, and *Create Box…*
  asks whether such a home is the project's (invariant BM39). A box Podman refuses to make now says when its name or its preview
  port is taken, and leaves no half-made container behind (invariant B27).
- Built-in boxes: a restart of Paseo's service no longer leaves commands running in a box that Paseo does not know any
  more. The end of an agent, a terminal or a worktree command now ends everything it started in the box, background
  commands too; a dev server that is to stay belongs in `paseo.json` as a service. No *Set Up Again* is needed (invariant OS4).
- Built-in boxes: a service from `paseo.json` now answers at the port the app shows. It did not get `PASEO_PORT` and its other
  variables, and only the box's preview port led into the box, so its preview stayed empty. While the service runs, its
  port on the host's `127.0.0.1` is forwarded into the box; a port that is taken, below 1024 or one of the other
  boxes' preview ports starts nothing. No *Set Up Again* is needed (invariant OS12).
- Built-in boxes: a start now gets the variables Paseo and Claude's Agent SDK set for it. They were missing in the box, so
  *Rewind* of files failed with "File rewinding is not enabled", Claude wrote no chat titles, and a worktree's setup
  could not use `$PASEO_SOURCE_CHECKOUT_PATH`. With the general proxy, a box also reaches its own servers on `localhost`
  directly. No *Set Up Again* is needed (invariants OS10 and OS11).
- Box mode: `setup.sh on` also moves a host whose built-in boxes were made outside box mode. It refused such a host
  ("cannot read ... in PASEO_HOME"), as a box's home belongs to the box's user, and the only way on was to delete each
  box with its logins and chats. `on` now copies `PASEO_HOME` with every owner, `off` puts the homes back as they were,
  and both stop the running boxes first (each starts again at its next use).
- Box mode: Paseo's terminal worker no longer runs from a folder the boxes' user can change. Paseo copied it with
  node-pty into `PASEO_HOME/terminal-worker/` and started it from there, where that user could swap its files and the
  next worker would run them as the daemon. Box mode's starter now makes the copy as you in
  `~/.local/lib/paseo-box/terminal-worker`, the patched Paseo starts the worker only from there, and box mode's updater
  makes the copy of a new Paseo right after it swaps it in. A host set up before: run `setup.sh off`, install the plugin anew, then run `setup.sh on` (new units, Paseo patched anew; invariant BM37).
- Box mode: a built-in box no longer reaches the daemon or any other service of the host. Rootless Podman's pasta
  relayed a box's connections to every address of the host, so a daemon listening on `0.0.0.0` answered a box at
  `host.containers.internal` or the host's own address. Box mode now has a network guard, an nftables rule loaded once
  with `sudo ~/.local/lib/paseo-box/box-mode/net-guard.sh on --user <you>`; the setup checklist's check *Box mode* is
  red and closes every start until it runs, and the setup names the command. The rule matches your user's processes, so
  your own programs reach the host only over loopback (docs/limits.md, "Box mode: what the network guard costs").
  Built-in boxes also run with pasta mapping no address to the host, which needs a pasta release after 9 April 2025.
  Boxes made before keep their old network until made anew: the guard covers their way to the host's other addresses,
  not to its loopback where an older Podman maps their gateway, so press *Set Up Again…* once for each of them, the
  shared one too (invariant BM36). Boxes no longer reach a service that listens on this host's own LAN or tailnet
  address either. At Tailscale's service addresses (`100.100.100.100` and `fd7a:115c:a1e0::53`) boxes and your own
  programs reach only DNS, no longer the host's Tailscale web client nor Taildrive. A host set up before: run `setup.sh
  off`, install the plugin anew (`off` brings its old folder back), run `setup.sh on` (the guard's command runs the copy
  `on` makes), then `sudo ~/.local/lib/paseo-box/box-mode/net-guard.sh on --user <you>`.
- Box mode runs only Claude and Codex: its setup turns every other provider off in Paseo's config, the box mode
  daemon does not start while another is on or Claude or Codex lacks the guard, and the setup checklist closes every
  start while Paseo lists another provider as on. Before, Paseo asked copilot, opencode, pi and the providers of its
  built-in plugins on the host without a box, and an ACP provider could read and write any file of the daemon. A host
  set up before: run `setup.sh off`, install the plugin anew, then run `setup.sh on` (invariant BM33).
- Box mode needs a Paseo that runs the port script of `worktree.servicePorts` through the plugins' `command.run.before`
  with purpose `port` (getpaseo/paseo#14382): 0.22.4 or later. A Paseo without it does not fit box mode's patch, so its
  setup, starter and updater refuse it. The patch no longer rewrites how Paseo runs the port script; it only refuses one without a
  plugin's wrap. Agentbox gives such a port script the same box and session as a worktree's setup, and in box mode
  refuses a `command.run.before` whose purpose it does not know and a start in a workspace without a project, which
  such a Paseo has (invariant LW3). A host set up before: run `setup.sh off`, install Paseo 0.22.4 or later and the plugin anew, then run `setup.sh on` (invariants BM11 and BM14).
- Box mode: no terminal and no `worktree.setup` or `worktree.teardown` command from `paseo.json` starts in the daemon
  any more while the plugin is turned off, reloading, updating, crashed, or while Podman is missing from the daemon's
  `PATH`. Before, Paseo then started them without a box, in the daemon, which holds your Podman socket. Box mode's
  patch of Paseo now refuses each without a plugin's wrap, with the error in the app. A host set up before: run `setup.sh off`, install Paseo (`npm install -g @getpaseo/cli`) and the plugin anew, then run `setup.sh on` (invariant BM32).
- Box mode: Claude Code and Codex no longer run on the host while the app lists a draft agent's slash commands or
  controls, its models or the provider's version. There they read the project's settings, hooks and MCP servers, or
  its configuration and skills, outside every box. Box mode's setup now puts a guard before each provider's command
  (`box-mode/no-host-start`): a start without the plugin's hook runs in the neutral box `none`, which holds no
  project folder and which the plugin creates at its start, and the own starter takes the guard off in the project's
  box. The draft lists and model lists come from `none`, without the account's login. A host set up before: run `setup.sh off`, install the plugin anew, then run `setup.sh on` (invariants BM12 and BM22).
- Box mode: commits have your Git name and e-mail again. The daemon runs as the boxes' user and had none, so a commit
  from the app failed with "Author identity unknown", and boxes got none either. Box mode's starter now sets your
  `user.name` and `user.email` for the daemon at each start, and nothing else of your Git configuration. A host set up
  before: run `setup.sh off`, install the plugin anew, then run `setup.sh on`, then *Set Up Again* for each box (invariant BM38).
- Box mode: the daemon gets a temporary folder of its own (`TMPDIR=/tmp/pb-<host uid>-<boxes' uid>`). Before, with a
  `PASEO_HOME` too long for the terminal worker's socket, every terminal and port script failed when the host user
  had the uid the daemon has in the namespace and a Paseo of the host user had made `/tmp/paseo-<uid>` first
  (invariant BM31).
- Built-in boxes: an agent in a box gets the host's time zone (`TZ`: the daemon's, or else the zone of
  `/etc/localtime`) and, with messages between projects on, its badge (`SWITCHBOARD_BADGE`; none while the daemon's own
  environment holds one). Before, times in a box stood in UTC and an agent's messages failed for lack of a badge
  (invariant OS6).
- Setup checklist: the check *Paseo can wrap starts* is red while Paseo finds no provider it can start, and says to
  install Claude Code or Codex on the host (Paseo needs it also when the agents run in boxes) or to turn it on. Before, the checklist
  was green and no agent could start. The check closes no start for this: terminals and commands go on.
- Box mode from the app: the setup checklist has a check *Box mode*. It is green in box mode with its network guard on,
  red without the guard and while the kernel lacks a feature box mode needs (naming it), and otherwise offers *Set Up
  Box Mode…*, which asks first and then starts `box-mode/setup.sh on` in a systemd user unit of its own. The setup's
  arguments come only from the daemon's environment (`AGENTBOX_BOX_MODE_ROOTS`, `AGENTBOX_BOX_MODE_BOX_HOMES`, and when
  set `AGENTBOX_PREVIEW_BASE` and the variables of the own files and rules below) and its own process, never from
  settings; a missing one is named in the check (Setup, "Box mode: set up from the app").
- Box mode: `setup.sh on` refuses, before it changes anything, when `podman` lies in no folder
  of the `PATH` the daemon gets in box mode (box mode's `bin/`, the folders of `node` and `paseo`, `/usr/bin`, `/bin`),
  naming that `PATH` and where `podman` lies; before, it turned box mode on and the setup checklist refused every start.
  The boxes' user must also read the `podman` the daemon finds (Setup, "Box mode: set up and back"; invariant BM21).
- Built-in boxes: the host's admin can add packages and the agents' rules to every built-in box, named only in the
  daemon's environment (in box mode as the starter's arguments): `AGENTBOX_BOX_CONTAINERFILE` builds a second
  image on the plugin's, `AGENTBOX_BOX_CLAUDE_SETTINGS` and `AGENTBOX_BOX_CODEX_REQUIREMENTS` are mounted
  read-only at `/etc/claude-code/managed-settings.json` and `/etc/codex/requirements.toml`. A file a box could change,
  or a Claude file that is no JSON object, starts no box (Setup, "Built-in boxes: own Containerfile and agent rules";
  invariants B28 and B29).
- Built-in boxes: rules per box. `AGENTBOX_BOX_PROJECT_RULES` (in box mode `--box-project-rules`) names a folder
  with a subfolder per box; that box alone gets its Claude Code settings as a drop-in beside the rules for every box,
  its `CLAUDE.md`, skills, hooks and programs, Codex's skills, and can be made without preview (Setup, "Built-in
  boxes: rules per box"; invariant B35).
- The plugin's data folder and host id take `PASEO_HOME` as Paseo resolves it: a leading `~` is the daemon's home,
  and an empty one is taken as Paseo takes it. Before, such a value put the data folder somewhere Paseo does not
  look.
- Box mode: `setup.sh on` refuses, before it changes anything, when Paseo's config sets no `worktrees.root` or that
  folder lies in `PASEO_HOME` (also through a link or bind mount): `off` moves `PASEO_HOME` aside, and the worktrees
  with it. It also refuses, naming it, a file or folder in `PASEO_HOME` it cannot read: before, the copy failed only
  after the old unit was stopped. `off` says when the folder it moved aside holds the clear-text credential copies,
  to delete it once nothing in it is needed (Setup, "Box mode: set up and back"; invariant BM21; Limits, a schedule
  due in box mode runs once after `off`).
- Box mode: `setup.sh off` trusts nothing the daemon wrote in `PASEO_HOME` while box mode was on. `on` copies the
  whole `PASEO_HOME` into `~/.local/lib/paseo-box` first (and refuses when there is no room for it), and `off` moves
  `PASEO_HOME` as box mode left it aside whole, as `<PASEO_HOME>-box-mode-<date>-<random>`, and puts the copy back:
  before, a provider's command, a plugin's code, an agent's MCP servers or a schedule the boxes' user changed ran as
  the host user after `off`. What changed in box mode, its chats included, is only in the folder aside, which `off`
  names (Setup, "Box mode: set up and back"; invariants BM21 and BM22).
- Box mode: setup also turns Paseo's agent tools off (`paseoTools.enabled` false) for each provider it puts behind
  the wrap, and the starter refuses to start while a provider behind the wrap has them on: `list_agents`,
  `get_agent_activity` and `send_agent_prompt` reached every agent on the host from inside a box. A host set up
  before refuses to start until `off`, a new install of the plugin and `on` again (Setup, "Box mode: set up and
  back"; Security, "Box mode: the boundary between daemon and boxes"; invariants BM22 and BM26).
- Built-in boxes: an agent starts in a box also when Claude Code or Codex lies in another folder on the host than in
  the box's image. Paseo hands over the program's path on the host, and before, the agent then ended at once with
  `not found` (exit code 127); now the box runs its own program of that name (invariant OS3).
- Built-in boxes: Claude accounts work there without a launcher. An agent with an account gets its account's gateway
  route and a placeholder where the token goes (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`); before, Claude in a box
  only worked with `/login` there. No Claude token, key or address of the host goes into a box
  ([Claude accounts](docs/claude-accounts.md#built-in-boxes), invariant OS8).
- Built-in mode (Podman on the daemon's PATH): every agent, terminal and worktree command of a project runs in the
  project's built-in box, behind the plugin's own starter. It passes the session's variables by name only, starts a
  stopped box, ends the session in the box when it ends itself, and opens new transcripts for reading outside box mode,
  also when the starter is killed hard. While a session runs, *Set Up Again*, *Stop* and *Delete* answer that the box is
  still in use, and a start during one of them is refused; a file a process killed hard left there no longer counts once
  another process has its pid. The first start of a project without its box creates it and waits for it; a start without
  a project goes into the shared box `none`, made without a project folder. A box also mounts Paseo's worktrees folder
  of its project, so agents, terminals and setup and teardown commands in a worktree run in the box too; in box mode
  only when that folder lies in a data root. Each start in a worktree links the chat history of its working folder, so
  Paseo shows and resumes those chats too (rewinding: only in box mode); *Delete Box* with the chats removes every
  history link into the box's home. A start from a folder outside the project and that worktrees folder starts nothing
  (invariants LW3, OS1 to OS7, B29, B30, B32, B33). Without rootless Podman 4.2.0 or later the setup checklist refuses
  every start. The *Boxes* tab shows the Stage 1 boundary in built-in mode, with the note on plugins with a wrapper of
  their own (invariant LW4). Built-in boxes are tested on Linux with rootless Podman only; other systems are untested.
- Box mode: `box-mode/setup.sh on` sets up box mode in one call, as the host user and without root: it checks the
  host first and changes nothing when a check fails, then copies the starter and the CLI wrapper into a folder of
  the host user's, patches Paseo, writes the user units (daemon, Podman service, updater), stops the old unit, makes
  the providers' commands the way into the box, turns off the MCP tools `start_workspace_script` and
  `create_workspace` for agents, copies the credential files into `PASEO_HOME`, hands `PASEO_HOME` to the boxes'
  user and starts. A failed step and `setup.sh off` put everything back and start the old unit; `off` also puts the
  plugin's setup files in `PASEO_HOME` back from its copy, and `on` refuses to run from a plugin folder the boxes'
  user had unless `off` put it back, asking for a new install of the plugin (Setup, "Box mode: set up and back";
  Security, "Box mode: the boundary between daemon and boxes"; invariants BM21 and BM22).
- Box mode: the checks the starter and the CLI wrapper share lie in `box-mode/checks.sh`, which the wrapper needs
  beside it.
- Boxes: every built-in box runs with the plugin's own seccomp profile, Podman's default with new namespaces blocked
  (`unshare`, `clone3`, and `clone` with a namespace flag). A sandbox inside the box, Claude Code's `bwrap` among
  them, no longer starts there: the box is the sandbox. Without the profile no box is made (Security, "Seccomp
  profile of the boxes"; Limits, "Inside a built-in box"; invariant B31).
- Box mode: *Create Box* and *Delete Box* work in box mode. The starter's new `--box-homes <data root>`
  names the folder for the boxes' homes (one of its `--root`s, never in or above `PASEO_HOME` or another root, and
  never writable by Paseo's git) and tells the plugin
  it runs in box mode; the plugin's own Podman calls then go over the socket (`CONTAINER_HOST`, only as `unix://`),
  with the daemon's `HOME`, without which rootless Podman fails.
  The daemon makes and removes a box's home itself, with no `podman unshare` and no rights step; a project folder
  must lie in a data root; boxes get Paseo's two attachment folders read-only, and no CA file
  where a box writes. The proxy's CA reaches a box as a copy of the host user's beside the Podman socket, written by a
  short helper container at *Create Box* and *Set Up Again* and mounted read-only on the launches' path
  (invariants B29, B30 and BM18;
  Setup, "Box mode: built-in boxes"; Security, "Box overview and actions").
- Boxes: a built-in box's preview shows in the Boxes tab and opens while the box runs, as `http://127.0.0.1:<port>/`, or
  at the base the daemon's `AGENTBOX_PREVIEW_BASE` names. That is the one `http` address the tab opens, on a box's
  preview port and at its root; every other preview stays `https://` only (Setup, "Built-in boxes"; Security, "Box
  overview and actions"; invariants B2 and B27).
- Box mode: Paseo's update button works again. The daemon's `npm` is a shim that hands only Paseo's two update calls
  to an updater running as the host user's systemd user unit (`box-mode/paseo-box-updater.socket` and `.service`),
  whose socket the starter's new `--update-socket` hands to the boxes' user alone. The updater takes only `latest` or
  a release, never a downgrade or a Paseo the patch cannot fit (older than `FLOOR` in `box-mode/paseo-updater.mjs`), installs it in a stage, patches it, checks the allocator
  against the allowlist and swaps it in with one rename; anything else changes nothing and the app shows why in one
  sentence. One request at a time, with a deadline and a rate limit (invariants BM16 and BM17; Setup, "Box mode:
  Paseo's update button"; Security, "Box mode: Paseo's update button").
- Boxes: *Create Box* makes a project's box with Podman and *Delete Box* removes
  it. The box gets the project's folder, its own home in the plugin's data folder, Paseo's uploads and the proxy's CA
  read-only, a preview port from 47100 to 47199 on `127.0.0.1`, your Git name and email and a link for the chat
  history, all with fixed options. A box with a name of your own is refused there, and deleting with
  the chats never deletes the project folder. Rewind works in such a box only in box mode (Setup, "Built-in boxes"
  and "Box mode: built-in boxes"; Security, "Box overview and actions"; invariants B29 and BM19).
- Box mode: the program check judges owners as the host sees them inside the daemon's user namespace, so Paseo and
  `podman` in `/usr` pass it there (invariant B26).
- Boxes: the Boxes tab shows whether the box image of this plugin version is built
  and builds it from the plugin's own Containerfile (Claude Code and Codex) after asking, as a job of at most 30
  minutes with a fixed reason when it fails. A box whose image is not this version's shows *Update available*. No registry
  (Setup, "Built-in boxes"; invariant B28).
- Boxes: the Boxes tab lists the plugin's own Podman boxes and can stop and start them. `podman` comes from the
  daemon's `PATH`, through the program check, without a shell (Setup, "Built-in boxes"; invariant B27).
- Boxes: in built-in mode, a start that another plugin already put behind its own wrapper starts nothing; the
  refusal names the cause and shows as the project's last error. The Boxes tab says that a plugin with its own wrapper
  stops agents and terminals (invariant LW5).
- Box mode: a `portScript` from `paseo.json` never runs in the daemon. Box mode now runs only a Paseo patched with
  `box-mode/apply-patch.mjs`, whose port allocator runs a port script only behind a plugin's wrap and refuses it
  without one; the starter checks the patched allocator
  node loads and that only root or the host user can change the install, so Paseo's update button cannot undo the
  patch. A draft's slash commands and controls start the provider's command, the way into the box, and
  `worktree-include` copies nothing through a link. Pull request checkout into a worktree does not work in box mode
  (invariants BM11 to BM14; Setup, "Box mode: a Paseo patched for it"; Security, "Box mode: what a project names").
- Box mode: the daemon reaches Podman over the socket of the host user's Podman service, named by the starter's new
  `--podman-socket`. The starter refuses a socket below a folder that is not root's or the host user's, also one of
  another host user, hands the socket to the boxes' user alone (mode 600) and sets `CONTAINER_HOST` for
  the daemon and every program it starts, so a terminal of the app can enter its box (invariants BM9 and BM10; Setup, "Box mode: Podman over its socket"; Security, "Box mode:
  Podman socket").
- Box mode: the git view works in box projects. Paseo's own `git` runs through a wrapper the plugin ships,
  `box-mode/bin/git`, under Landlock: nothing a box writes into a repository's configuration runs on the host, git
  writes only below the data roots. The
  data roots are mounted `noexec` for the daemon, and box mode now needs Landlock ABI 2 (Linux 5.19) and Git 2.41
  (invariants BM6 to BM8; docs/security.md, "Box mode: Paseo's own Git").
- Docs: a new page, Recommended hardening (`docs/hardening.md`), in three steps: what the plugin does on its own,
  what is simple to add, and what a hardened host looks like. "Harden the host identity" moved there from Security,
  joined by Paseo's own Git on the host, services from `paseo.json` and Podman's address for the host.
- Box mode: the host user's `paseo` in a terminal runs through a wrapper the plugin ships, `box-mode/paseo-cli.sh`,
  as the boxes' user, since `PASEO_HOME` belongs to that user; arguments reach `paseo` unchanged (invariant BM5).
  Setup, "In your terminal, in box mode", has the steps.
- Boxes: before each run the plugin checks Podman. A program another user owns, or that group or others
  may write (the file or a folder above it), is not started: the tab's setup says *A program isn't safe to start*, an
  action fails, and the daemon log names the path and why. Every folder of the `PATH` Podman gets is checked too
  (a sticky folder such as `/tmp` refused there), and an empty or relative entry is refused: a daemon `PATH` with an unsafe folder anywhere starts nothing until the
  folder is fixed or taken out. The rule: invariant B26.
- Schedules: before each call of Paseo's CLI the plugin looks `paseo` up on the daemon's `PATH` itself and checks it
  by the same rule, every folder of the `PATH` it gets included, then starts the file it checked. A `paseo` that fails is
  not started: the call fails, and the daemon log names the path and why (invariant PC8).
- Messages: the instructions agents get name every answer of the listener, `503` (not ready yet, try again later)
  included, and call a `413` "too large" rather than a bad body.
- Some parts that open and close move softly (a quarter of a second); which places move is invariant L11. With the
  system's Reduce Motion on, they change at once.
- The *Agent Vault* tab's bundle picker shows at most 10 "Use … instead" rows at a time; a card that leaves out more
  says how many more, and its error line still names them all.
- The *Scheduled runs* tab and its row on the Overview find each schedule's settings once per drawing, so they stay
  quick with thousands of schedules.
- A project's sheet on the *Connections* page and the list of removed projects look up the routes, the rules and
  Paseo's providers and models once per drawing, so they stay quick with thousands of projects, models or providers.
- The *Boxes* tab finds each project's box, each row's group and each row's job once per drawing, so it stays quick
  with thousands of projects.
- Messages and scheduled runs: once its time limit has passed, the handler of a finished turn starts no more reads
  or writes, so it no longer runs past its limit when Paseo answers reads at once and writes slowly; the same holds
  for the settings screen's calls of the *Messages* and *Scheduled runs* tabs.
- The connection test starts no step once its total time has passed; only the revoke of a test session it fetched
  in time still runs.
- Messages and scheduled runs: the plugin tidies up scheduled runs (a run that answers `silent` is archived, with
  its workspace when no other agent works there, a report stays open and sends one push), carries messages between
  projects through a listener that agents reach through Agent Vault, and lets agents set schedules for their own
  project within the limits you set; see [Messages and scheduled runs](docs/messages.md).
- The job of messages and scheduled runs is this plugin's from the start: the *Scheduled runs* and *Messages* tabs,
  the *Connections* page, the threads screen and the Overview allow changes right away, instead of asking to turn the
  job on first. *Turn Off* gives the job up and *Turn On* takes it again.
- A new *Scheduled runs* tab lists every schedule Paseo has once, those that need a look first with what to do, each
  with its rhythm in words, its last run and its switch at the right; a row opens its next run and its push, and how
  to set one up stands behind the info sign, with the sentence for silent runs to copy. A schedule waits for its first
  run only while it has never run. A run's push opens the run in Paseo. The tab never shows a prompt or a run's answer
  (invariant RT8).
- A new *Messages* tab: one form turns messages on. It asks for what they can't do without (listen address, listen
  port, secret and Agent Vault service), and *Turn On* checks all four, saves them and turns messages on, or says at
  the field what is wrong. A secret that can't be stored leaves messages as they were, and only *Stored* or *Not
  stored* is ever shown of it. What is typed stays while another tab is open, but for the secret. After that the tab
  shows the switch and only what is still open, each with the button that does it, or *Everything works*. The rest
  stands behind *Settings* (the address for agents, requests per hour, the push language), with *Turn Off* for
  messages, scheduled runs and threads as its last line. Every tab says the same about where the job is, from one
  table; while the job is turned off they show what they read and offer no change (invariants MT9 and MT10).
- Every tab, sheet and message says where the job is in this plugin's own words: *Connections* says the job is off
  (or that it is being read), a refused change says the phase's sentence, and with refused keys the *Messages* tab
  says the keys must be made anew.
- A route to a project whose name Paseo lists for another project too is *Not working*, with why, in every tab,
  instead of *Working*: no message can name such a project. Agents are no longer told a target no message reaches
  (such a name, or a project without a root path), nor how to reply in a project no message reaches. In a project's
  sheet, *Add the Service* says before it is pressed
  why it can't be added when the project has 50 services and bundles already (its own list or the defaults it
  follows) or uses a service on the same host, and points to the *Agent Vault* tab instead of naming controls the
  sheet does not have.
- A threads screen, opened from *Threads* at the foot of Paseo's sidebar and from the command center, lists the
  threads of the last 7 days, each as one row with its state that opens its agent; finished ones are folded. It never
  shows a message or a reply, and a thread list that could not be read shows the error, not an older list.
- The *Connections* page shows which projects may message each other, each route that does not work with its reason,
  as the *Messages* tab judges it. *Change…* at *Can message* opens a project's sheet: the projects it may message,
  schedules set by agents, and under *Details* each route's agent and archive when done, messages within the project,
  the limits and approvals, its agent schedules with *Delete* and what its agents are told; *Add the Service* adds the
  messages service to a project without it.
- A project's sheet asks before a route is unticked that ticking again would not bring back as it was: one with an
  agent of its own, *Archive when done* or a second rule. It names what goes with it. *Done* works while a change is
  being saved.
- A question's red button takes no press in its first half second, so a double click on what asks no longer answers it
  as well (invariant L13).
- A project's sheet in *Connections* names each approval for schedules set by agents by its whole model, so two
  OpenCode, Pi or OpenRouter models with slashes in their IDs no longer look the same, and an agent schedule's next
  run shows in your own time zone instead of a cut UTC time. In *Scheduled runs*, a last run whose time Paseo gives
  in a form that cannot be read says "last run not known" instead of a number.
- An approval for schedules set by agents that a project's settings hold twice (as Switchboard's page could save
  them, also with spaces around one of them) counts and shows once, so the project's rules can be changed and
  switched off again in its sheet; before, every change of them was refused. Approving one that differs from an
  approved one only by spaces says it is approved already instead of saving it a second time.
- Claude accounts: turning automatic switching off while the plugin checks before moving an agent, or before a
  waiting agent goes on, stops that move: the agent is not opened again and not told to go on. The same holds for a
  message to the agent and for the plugin's stop meanwhile; a waiting agent caught by the stop keeps waiting for the
  next start. Archiving or closing the agent meanwhile stops it too, also a close while the plugin opens it again
  and the opening succeeds, and when the agent is opened again and written to before the plugin is done (before, the move could go on, and Paseo, which un-archives an agent it opens again,
  could bring an archived agent back); the log says what stopped it, and the agent's own turn after `Continue.` is not
  taken for a message. A waiting agent leaves the list once it was told to go on, or once its reopening or message failed
  with nothing changed (a notification says so); one whose message fails after a settings change or as the plugin
  stops keeps waiting, and a wait its new turn wrote meanwhile stays; when the plugin stops before Paseo answers
  that message, the next start may send `Continue.` once more. A message or an archive right after a restart, before the plugin has read its
  files, ends the wait the file holds, and a close or an archive then takes off the move the file holds. A waiting agent that goes on opens on the account the log and the notification name, also when Paseo
  does not say its model at that open, and its move is in *Recent switches*. No notification says an agent goes on
  when such a change stopped it. An agent's open decides its account within 12 seconds, the read of the
  settings included, and goes on with what is known by then instead of failing the launch.
- Messages: the handling of a scheduled run's end and of archive when done holds Paseo at most 8 seconds for its
  reads (was 20), also when a wall clock is set back during the turn, so with a write under way it ends within its
  share of Paseo's time; reads it has not done by then leave the run as it is, as a read that does not answer does.
  The Switchboard part holds an agent's start at most 4 seconds (was up to 10), 2 of them for the agent
  instructions. The Claude accounts hold Paseo at most 3 seconds after a failed turn (was 10) and 1 second at a
  message to an agent; their checks, and a move to another account, go on after that. Marking a new workspace as
  untrusted holds Paseo at most 3 seconds; its writes go on after that.
- Edit Groups, Move to Group and Clear Groups keep what was typed until the write answered: *Save*, *Move* and *Clear
  Groups* close their dialog only once the groups are saved; when the write fails the
  input stays and the toast says so. While a write runs, the dialog's buttons and fields (but *Cancel*) are disabled,
  so a second write cannot repeat it, and a dialog cancelled meanwhile is not closed or changed by its late answer.
  *Add* on the Claude accounts screen and its field are disabled the same way while the account is being added.
- Groups whose read failed (they may be fine) offer *Try Again*, no longer *Clear Groups…*, which is offered only for
  groups that do not match. Its dialog closes by itself once the groups can be read again, and a reset of any
  settings document is made only while it does not match, so valid groups or settings are never reset.
- The plugin's text follows Paseo's Interface size (Settings > Appearance), as Paseo's own text does, in every tab:
  small and body text, titles and big numbers, and what holds text with them (buttons, account and project marks,
  radios, icons, the search field and the dialogs' text fields, the Connections page's columns). At Paseo's default
  size everything is drawn as before. On a phone, where Paseo's default is a step larger (15 instead of 14), the text
  is a step larger too.
- Needs Paseo 0.22.4 or later, its app too (was 0.18.2): an older one runs a port script of `paseo.json` on the host,
  outside the box, and refuses the plugin (docs/setup.md, "Before you start and install").
- A project's icon from Paseo, as its sidebar shows it (or the coloured initial while it has none), stands before its name in every list of the Boxes tab and the Connections page. A screen
  reader skips it and reads the name; a box no project's folder names keeps an empty space of the same size, so the
  names line up.
- The *Boxes* tab is one calm list. Every row looks alike: the project's icon and name, one quiet line for its box's
  state (*Running*, *Stopped*, *No box yet*; a problem in one sentence) and at most one button for what comes next
  (*Create Box*, *Start*, *Preview ↗*). A press on the row opens the rest in place. *Setup* is a list of the same
  rows: only what is left to do, each step with its one button, and one row for everything else. It stands above the
  projects while something in it does not work, else below them; a read that fails moves nothing. *New Box…* is gone:
  it was refused every time, as a box is made for a project, with *Create Box* in its row. *Refresh* is now the time
  at the right of *Projects* (*Updated 10:02 PM*): press it to read again. Buttons beside others are grey instead of
  outlined, in one height, with one distance between them (docs/reference.md, "The Boxes tab"; Setup, "Setup
  checklist"; invariants L26 and L27).
- Dialogs say in one or two sentences what happens, and the button that was pressed says that it works (*Saving…*,
  *Removing…*). *Edit Groups* follows a change another app makes to the groups while it is open and keeps what was
  changed in it. On a phone text fields and choices are as high as a finger needs.
- The tabs share one look. Every one is a list of rows of one kind: a title, one quiet line, at the right one switch
  or one small button or a chevron (›), and a press on the row opens the rest in place, one fact per line. An
  explanation stands behind an info sign beside a section's title, *Check Again* in the section's head with the time
  of the last read, and grey rows stand where something is read for the first time. A pill stands only where something
  needs a look, waits or is off, in one of eleven words; what works says so in its line. Cards and tiles are drawn
  with one corner radius. A Claude account shows its coloured mark wherever its name stands; Paseo's own project
  picker on the Claude accounts tab takes plain words, so it shows none. The save line stands only while something
  typed is not saved. Switches and the headings that fold take a touch over 44 px in the web app too. Buttons are in
  Title Case (*Check Again*, *Got It*), and every toggle that is a word says *Less* while open and *More*
  while closed where it names nothing else (invariants L13, L17, L22, L26 and L28).
- *Overview* says what has to be done next: while something needed is missing, its first line names it (*Next: connect
  Agent Vault*, then the step of the setup that keeps agents from starting) and leads to the tab where it is done.
  Below, each tab is one row of a list; a pill stands only where there is something to say. With accounts but none
  active, or with an active one that runs low, the row of the Claude accounts asks for a look; it said *Working*.
- The *Agent Vault* tab connects with one form: five values and *Connect*, which tests them all and only then saves. A
  value that is wrong says so in red under its field. Once connected, one row says how the connection is and has the
  button that comes next, each project names its services, and connection, credentials, proxy CA and behavior are rows
  that open (invariants L25 and D1).
- *Use the defaults for new projects* asks before it deletes a project's own list and names the services that go
  (invariant R2).
- A new client ID and secret are tested before they take the place of the stored ones or of credential files you
  manage; those files stay in use until the settings name the new ones.
- The connection test and the status row say when the daemon host doesn't trust a certificate, and the test says when
  an identity has more services than the plugin reads; both read as a wrong address or project before.
- Claude accounts: the tab is one calm list. An account is one row with who uses it, *Use* beside it and *5 hours* and
  *Week* under it; one press at the top checks all accounts. *Studio has more room* stands above the list only while
  the active account has no room and another one is better. A project with an account of its own has a row, all others
  share one. The gateway is the last row, and the first while its address is missing. *Recent switches* lists the
  newest five; it listed the oldest five of the last twenty. An agent that waits is promised to go on by itself only
  while automatic switching is on.
- Workspace panel: a workspace from a fork's change request that you haven't allowed says that it gets no session. It
  showed *Valid until* beside *Blocked*. It says when the session's state can't be read, where it said *Checking…* for
  good, no longer promises a session after a failed start, while the connection isn't set up, while services are in
  conflict or while none is granted any more, and shows what a press did and the last error under the row.
- The badge on a workspace's row shows only *Blocked*, where the workspace is not allowed yet and its project has
  services. It counted the services on every workspace.
- Messages come back by themselves after the plugin could not read its settings for a moment; before, they stayed off
  until the next saved change or a restart, and an open tab said *Not working* until it was opened again (invariant
  SL9).
- The *Connections* page, opened from the foot of Paseo's sidebar and from the command center, puts one project, service
  or Claude account in the middle and shows everything it is connected to: who may message it, its box and its account,
  what it can use and whom it may message. A press on anything there puts that in the middle. The list beside it holds
  the projects by account, the services or the accounts, with one search over all three. *8 need a look* opens
  everything that does not work, each with its reason. On a wide window curves join the middle with its lists; on a
  phone the page is the list, then what was chosen from it. *Change…* sets a project's services, its account and its
  routes. The page itself shows names only, never an address, a token or a path; the services editor behind *Change…*,
  the *Agent Vault* tab's own, also shows each service's host (docs/reference.md, "The Connections page"; invariants N1
  to N17).
- The Boxes tab can sort its rows into own groups, like folders: *Move to Group…* in an opened row puts the row into
  one group, a new one too, or none, and *Edit Groups…* there adds, renames and deletes groups.
  Each group is a section with its count that can be folded away on this device; the rest shows under
  *Other*. Without groups the list has no such sections. Groups only sort the list: nothing of them reaches a box
  action. They are saved in a settings document of their own (`box-groups`), so an older
  plugin version neither reads nor rewrites them.
- A group's name takes no invisible characters: zero-width characters, direction marks and overrides and the Unicode
  line and paragraph separators are refused like control characters, and so is half of a surrogate pair alone
  (docs/reference.md, "Plain text").
- The Boxes tab has more contrast in light and dark: quiet text a step closer to the text colour, *Running* in green
  and *Not working* in red, clearer card edges. The colours are mixed from Paseo's theme, so they follow any theme.
  The cards of the Boxes tab and the Connections page take that clearer edge; in the Overview, Agent Vault and Claude
  accounts tabs the plugin's cards take Paseo's border in a dark theme, as Paseo's own settings cards beside them do, and
  a stronger one in a light theme.
- At most 1000 projects can have their own services and at most 1000 their own Claude account; a change past
  that says so and changes nothing, and a settings document past it is refused as invalid without being read.
- A stop that comes before a connection change was applied no longer tells the log that the next start revokes a
  session it could not look for: the next start uses the new connection, which cannot see it, so the log says that
  such sessions may stay active until they expire, and the old client no longer logs in again.
- A stop whose read of the settings is slow, never answers or throws at once no longer holds up the revocations or
  keeps the stop from returning: the read gets a small share of the stop's time and the revocations the rest, and a
  read that does not answer in its share counts as unreadable (the revocations use the connection in use). When
  launches hold a stop up past its time, its report no longer waits for the settings; the stop's revocations once
  the launches end still read them, within a small share of a time of their own.
- When a stop could not look for every session a request without an answer may have left, the log names the
  Infisical connection in use at the stop and says such sessions may stay active until they expire: when the
  settings could not be read and when they make another connection (a change the stop overtook), where it said
  "the previous Infisical connection" before, and in the report of a stop that ran out of time, which no longer
  waits for the settings to learn which connection the next start uses.
- *Save* in *Edit Groups…* with several renames or a rename and a new group, and *Move to Group…* into a new
  group, are made whole or not at all: when another device changed the groups meanwhile so that one part can no
  longer be made (a name taken, a renamed group deleted, a limit reached), nothing is saved and the tab says the
  groups changed meanwhile.
- A settings change that cannot be written is always said: a document Paseo reports ready without its values is
  no longer written (the change failed unseen, and on the Boxes tab nothing was said), and a write that fails in
  any other way answers like one that was refused, so a screen never stays busy after it. A *Reset* of settings that
  cannot be read now says in one sentence when it fails, too.
- Two boxes of the same name in the box list no longer share one key on the Boxes tab, so each is drawn as its own row.
- Adding a Claude account checks the limit of 20 accounts and the name against the list as saved by then: when
  another device added an account meanwhile, the add says why in one sentence and changes nothing, where the save
  failed with a general error before.
- An account whose window for one model is full (it refuses that model while its 5-hour and weekly limits have
  room) counts as full for agents with that model when they move, open or wait, also after a restart: a waiting
  agent keeps its model and goes on only once a recent check with that model finds room, early resets included.
  A model's limit counts as unchecked once its reset passed, and a failed check with the model no longer counts as
  room. Before a move, the accounts the agent may get are checked with its model. At both the 5-hour (or weekly)
  limit and the model's own, the later reset counts, so such a move no longer ends at the 5-hour reset; the card's
  line for the model says other models have room only while the general check finds room.
- Each log line stays one line: a workspace ID, a name or an error's message with a line break or another control
  character in it no longer starts a line of its own in the daemon log. A long value is cut with `...`.
- A 5-hour or weekly limit holds until its reset also when later checks of the account fail (no answer, an error),
  however many, so a move no longer ends early; the card, Paseo's usage card and the warning at an agent's open still
  tell a recent failure, beside the limit.
- Podman gets only its allowed variables also when the daemon has `NODE_V8_COVERAGE` set, which Node used
  to hand on to it.
- Once the plugin's stop has begun, nothing the plugin does changes Paseo or sends a notification, also work already
  under way: an agent whose turn failed at a limit during the stop is no longer opened again and told to go on (it
  then opened without the plugin's hooks, on the default account). Its move to the other account is still recorded,
  so it gets that account at its next open; the log says it could not be opened again because the plugin stopped.
- A scheduled run whose turn ends as the plugin's stop begins, and whose run record, push or archive the stop keeps
  from being made, is logged as left by the stop (nothing done, push not sent, not archived, workspace not archived:
  the plugin's stop has begun), no longer as a run record, push or archive that failed. A run the stop keeps from
  nothing (push off, no workspace, a workspace kept for another agent in it) gets the line it gets without a stop. A
  run of a schedule set by an agent gets no line when the stop begins before or during the first read of Paseo's
  schedule list for it: the run then counts as one of no enabled schedule, and nothing is done.
- Every call Paseo makes of the plugin is answered within 25 seconds, below the 30 Paseo waits: a call from the app
  whose work takes longer answers *The plugin did not answer in time* while the work goes on, and a slow handler of
  an event no longer keeps Paseo from calling the next one (a failed turn's Claude account checks kept the scheduled
  run of that turn from being handled). Checking a Claude account waits at most 5 seconds for the waiting agents
  its check lets go on (with four waiting agents it took over 30 seconds), and an agent moved to another account
  after a failed turn is opened again and told to go on after Paseo has its answer. Opening an agent again, and
  telling it to go on, each give up after 10 seconds, so the agents waiting after it still go on. Starting an agent,
  a terminal or a setup command that the plugin cannot decide within 15 seconds (for an agent, 4 more for the
  Switchboard part) fails and says in plain words that Agentbox took too long to get it ready, held it back
  and that it can be started again, whatever *When no session can be fetched* says, as it failed before once Paseo
  gave up after 30 seconds: it never starts without its services.

### Fixed

- An older answer no longer takes the place of a newer one. Of two quick changes of the Claude accounts the last one saved
  counts. A check of an account counts only for the gateway address it ran for. *Check Again* on the service list keeps
  what it read when an earlier read answers late; it waits longer for Infisical, and says so when no answer came,
  instead of showing the old list as new (invariants C1, C16).
- Agent Vault and Claude account settings are read again by themselves after a failed read; before, new agents could stay
  without a session or an account, and a removed service could stay in effect, until the next saved change or a restart
  (invariants S8, C16).
- Box mode: `setup.sh off` that was cut off (Ctrl+C, a kill, a power cut) and run again could put back a `PASEO_HOME`
  with chats missing when it lies on another file system than `~/.local/lib`; the whole one lay in the folder aside. Run
  again it now puts back all of it, and names the folder aside. `off` also refuses before it changes anything when there
  is no room to put `PASEO_HOME` back (docs/setup.md, "Box mode: set up and back"; invariant BM42).
- After the Infisical credentials were deleted or replaced, or the connection was changed, while the settings could not
  be read, new agents still got sessions of the old connection. Now they get none until the new connection is in use
  (invariant S8).
- Box mode: a long output of a pull, push or update reaches the app whole. It was cut off after about 64 KB, often before
  the line with the cause.
- A Claude account named `constructor` no longer keeps the state of all accounts from loading.
- *Token made on* of a Claude account refuses a day that does not exist, such as February 31. It was taken as a day in
  March, and the token's end was shown for that day.
