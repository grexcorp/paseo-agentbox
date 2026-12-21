# Changelog

## Unreleased

### Renamed

`paseo-agentbox` is a new package and starts again at 1.0.0: it follows `paseo-infisical-agent-vault`, whose last
version is 1.5.0, and the sections 1.0.0 to 1.5.0 further down belong to that old package. The plugin is now called
*Agentbox* with the plugin ID `agentbox`, and its data folder is `$PASEO_HOME/plugin-data/agentbox`. No update leads
from the old package to the new one, and the new plugin reads none of the old settings. To move from
`paseo-infisical-agent-vault` 1.5.0:

1. Remove the old plugin *Agent Vault for Infisical* first (`paseo plugin remove agent-vault`, or in Paseo's plugin
   settings). Both installed at once would both run, each with its own sessions. Removing it deletes its settings,
   not its data folder `$PASEO_HOME/plugin-data/agent-vault` (`~/.paseo` unless `PASEO_HOME` says otherwise).
2. Move that folder, so the stored client ID and secret, the Claude account checks and the keys of the messages
   stay: `mv ~/.paseo/plugin-data/agent-vault ~/.paseo/plugin-data/agentbox`. In box mode the folder belongs to the
   boxes' user: stop the daemon and run `podman unshare mv <home>/plugin-data/agent-vault
   <home>/plugin-data/agentbox` as the host user, with `<home>` the folder of the unit's `--home`. Otherwise delete
   the folder: it holds credentials.
3. Install `paseo-agentbox` (`paseo plugin install npm:paseo-agentbox`, or *Agentbox* from the plugin store).
4. Enter the settings again: Infisical, the projects' services, the Claude accounts and the messages. Credentials
   moved in step 2 show as stored; *Use the Stored Credentials* points the settings at them.
5. `AGENT_VAULT_BOX_COMMAND` is now `AGENTBOX_BOX_COMMAND` in the daemon's environment. In box mode the daemon gets
   no `Environment=` of the unit: name the box command as the starter's `--box-command` instead (Setup, "Box mode:
   set up and back").

### Changed

- Box mode: the daemon gets a temporary folder of its own (`TMPDIR=/tmp/pb-<host uid>-<boxes' uid>`). Before, with a
  `PASEO_HOME` too long for the terminal worker's socket, every terminal and port script failed when the host user
  had the uid the daemon has in the namespace and a Paseo of the host user had made `/tmp/paseo-<uid>` first
  (invariant BM31).
- Built-in boxes: an agent in a box gets the host's time zone (`TZ`: the daemon's, or else the zone of
  `/etc/localtime`) and, with Switchboard on, its badge (`SWITCHBOARD_BADGE`; none while the daemon's own environment
  holds one). Before, times in a box stood in UTC and an agent's requests to Switchboard failed for lack of a badge
  (invariant OS6).
- Box mode from the app: the setup checklist has a line *Box mode*. It is green in box mode, red while the kernel
  lacks a feature box mode needs (naming it), and otherwise offers *Set Up Box Mode…*, which asks first and then
  starts `box-mode/setup.sh on` in a systemd user unit of its own. The setup's arguments come only from the daemon's
  environment (`AGENTBOX_BOX_MODE_ROOTS`, `AGENTBOX_BOX_MODE_BOX_HOMES`, and when set `AGENTBOX_BOX_STARTER`
  and `AGENTBOX_PREVIEW_BASE`) and its own process, never from settings; a missing one is named in the line. With
  built-in boxes no box starter is needed; a box command needs one, and one the program check refuses is named in the
  line instead of being left out. Every provider Paseo can start is passed as
  `--provider`, so none runs in box mode without the wrap (Setup, "Box mode: set up from the app").
- Box mode: `setup.sh on` without `--box-starter` refuses, before it changes anything, when `podman` lies in no folder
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
- Built-in mode (no starter, no box command, Podman on the daemon's PATH): every agent, terminal and worktree command
  of a project runs in the project's built-in box, behind the plugin's own starter. It passes the session's variables
  by name only, starts a stopped box, ends the session in the box when it ends itself, and opens new transcripts for
  reading outside box mode, also when the starter is killed hard. While a session runs, *Set Up Again*, *Stop* and
  *Delete* answer "is in use", and a start during one of them is refused; a file a process killed hard left there no
  longer counts once another process has its pid. The first start of a project without its box creates it and waits for it; a start
  without a project goes into the shared box `none`, made without a project folder. A box also mounts Paseo's
  worktrees folder of its project, so agents, terminals and setup and teardown commands in a worktree run in the box
  too; in box mode only when that folder lies in a data root. A box made before mounts none until *Set Up Again*.
  Each start in a worktree links the chat history of its working folder, so Paseo shows, resumes and rewinds those
  chats too; *Delete Box* with the chats removes every history link into the box's home.
  A start from a folder outside the project and that worktrees folder starts nothing (invariants LW3, OS1 to OS7,
  B29, B30, B32, B33). Without Podman on the PATH nothing changes. The *Boxes* tab shows the Stage 1 boundary in
  built-in mode, with the note on plugins with a wrapper of their own (invariant LW4). Built-in boxes are tested on
  Linux with rootless Podman only; other systems are untested.
- Box mode: `box-mode/setup.sh on` sets up box mode in one call, as the host user and without root: it checks the
  host first and changes nothing when a check fails, then copies the starter and the CLI wrapper into a folder of
  the host user's, patches Paseo, writes the user units (daemon, Podman service, updater), stops the old unit, makes
  the providers' commands the way into the box, turns off the MCP tools `start_workspace_script` and
  `create_workspace` for agents, copies the credential files into `PASEO_HOME`, hands `PASEO_HOME` to the boxes'
  user and starts. A failed step and `setup.sh off` put everything back and start the old unit; `off` also puts the
  plugin's setup files in `PASEO_HOME` back from its copy, and `on` refuses to run from a plugin folder the boxes'
  user had unless `off` put it back, asking for a new install of the plugin (Setup, "Box mode: set up and back";
  Security, "Box mode: the boundary between daemon and boxes"; invariants BM21 and BM22).
- Box mode: the box command reaches the daemon as the starter's `--box-command <program>`, checked like the other
  programs; a variable in the unit never reached it (Setup, "Box mode: the box command"; invariant BM20). The checks
  the starter and the CLI wrapper share lie in `box-mode/checks.sh`, which the wrapper needs beside it.
- Boxes: every built-in box runs with the plugin's own seccomp profile, Podman's default with new namespaces blocked
  (`unshare`, `clone3`, and `clone` with a namespace flag). A sandbox inside the box, Claude Code's `bwrap` among
  them, no longer starts there: the box is the sandbox. Without the profile no box is made. A box made before gets
  the profile only with *Set Up Again* (Security, "Seccomp profile of the boxes"; Limits, "Inside a built-in box";
  invariant B31).
- Box mode: *Create Box* and *Delete Box* work without a box command. The starter's new `--box-homes <data root>`
  names the folder for the boxes' homes (one of its `--root`s, never in or above `PASEO_HOME` or another root, and
  never writable by Paseo's git) and tells the plugin
  it runs in box mode; the plugin's own Podman calls then go over the socket (`CONTAINER_HOST`, only as `unix://`),
  with the daemon's `HOME`, without which rootless Podman fails.
  The daemon makes and removes a box's home itself, with no `podman unshare` and no rights step; a project folder
  must lie in a data root; boxes get neither Paseo's uploads (Paseo keeps them only in `PASEO_HOME`) nor a CA file
  where a box writes. The proxy's CA reaches a box as a copy of the host user's beside the Podman socket, written by a
  short helper container at *Create Box* and *Set Up Again* and mounted read-only on the launches' path
  (invariants B29, B30 and BM18;
  Setup, "Box mode: built-in boxes"; Security, "Box overview and actions").
- Boxes: a built-in box's preview shows in the Boxes tab and opens while the box runs, as
  `http://127.0.0.1:<port>/`. That is the one `http` address the tab opens: only on `127.0.0.1` and a box's preview
  port, at its root; every other preview stays `https://` only (Setup, "Built-in boxes"; Security, "Box overview
  and actions"; invariants B2 and B27).
- Box mode: Paseo's update button works again. The daemon's `npm` is a shim that hands only Paseo's two update calls
  to an updater running as the host user's systemd user unit (`box-mode/paseo-box-updater.socket` and `.service`),
  whose socket the starter's new `--update-socket` hands to the boxes' user alone. The updater takes only `latest` or
  a release, never a downgrade or a Paseo older than 0.19.0, installs it in a stage, patches it, checks the allocator
  against the allowlist and swaps it in with one rename; anything else changes nothing and the app shows why in one
  sentence. One request at a time, with a deadline and a rate limit (invariants BM16 and BM17; Setup, "Box mode:
  Paseo's update button"; Security, "Box mode: Paseo's update button").
- Boxes: without `AGENTBOX_BOX_COMMAND`, *Create Box* makes a project's box with Podman and *Delete Box* removes
  it. The box gets the project's folder, its own home in the plugin's data folder, Paseo's uploads and the proxy's CA
  read-only, a preview port from 47100 to 47199 on `127.0.0.1`, your Git name and email and a link for the chat
  history; the fixed options as on agentbox. *New Box…* with a name of your own is refused there, and deleting with
  the chats never deletes the project folder. Rewind works in such a box only in box mode (Setup, "Built-in boxes"
  and "Box mode: built-in boxes"; Security, "Box overview and actions"; invariants B29 and BM19).
- Box mode: `AGENTBOX_BOX_STARTER` set in the unit of box mode's starter reaches the daemon (an absolute path only),
  so agents, terminals and port scripts start behind it there too. The program check judges owners as the host sees
  them inside the daemon's user namespace, so Paseo, `podman` and a starter in `/usr` pass it there; the Boxes tab
  says *Hardened* in box mode only when the starter checked the box starter before the daemon entered the namespace
  (Security, "Hardened starter"; invariants B26, LW4 and BM15).
- Boxes: without `AGENTBOX_BOX_COMMAND` the Boxes tab shows whether the box image of this plugin version is built
  and builds it from the plugin's own Containerfile (Claude Code and Codex) after asking, as a job of at most 30
  minutes with a fixed reason when it fails. *Up to date* compares a box's image with this version's. No registry;
  with a box command the image stays the host's (Setup, "Built-in boxes"; invariant B28).
- Boxes: without `AGENTBOX_BOX_COMMAND` the Boxes tab lists the plugin's own Podman boxes and can stop and start
  them. `podman` comes from the daemon's `PATH`, through the same rights check as a box command, without a shell;
  there is no profile and memory block. With a box command nothing changes (Setup, "Built-in boxes"; invariant B27).
- Boxes: with `AGENTBOX_BOX_STARTER` set in the daemon's environment, every agent, terminal and worktree command
  starts behind that starter as `<starter> --wrap -- <command>`, checked before each start; a starter that fails the
  check starts nothing. The Boxes tab says *Hardened* only when the starter and everything on its way belong to root,
  else it shows the Stage 1 boundary (Setup, "Hardened starter"; invariants LW1 to LW4).
- Boxes: with a starter named, a start that another plugin already put behind its own wrapper starts nothing; the
  refusal names the cause and shows as the project's last error. The Boxes tab says that a plugin with its own wrapper
  stops agents and terminals (Setup, "Hardened starter"; invariant LW5).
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
  the daemon and every program it starts, so a terminal of the app can enter its box. A box command or starter sets
  `CONTAINER_HOST` itself (invariants BM9 and BM10; Setup, "Box mode: Podman over its socket"; Security, "Box mode:
  Podman socket").
- Box mode: the git view works in box projects. Paseo's own `git` runs through a wrapper the plugin ships,
  `box-mode/bin/git`, under Landlock: nothing a box writes into a repository's configuration runs on the host, git
  writes only below the data roots, and fetch and push from the app do not work (agents push from their box). The
  data roots are mounted `noexec` for the daemon, and box mode now needs Landlock ABI 2 (Linux 5.19) and Git 2.41
  (invariants BM6 to BM8; docs/security.md, "Box mode: Paseo's own Git").
- Docs: a new page, Recommended hardening (`docs/hardening.md`), in three steps: what the plugin does on its own,
  what is simple to add, and what a hardened host looks like. "Harden the host identity" moved there from Security,
  joined by Paseo's own Git on the host, services from `paseo.json` and Podman's address for the host.
- Box mode: the host user's `paseo` in a terminal runs through a wrapper the plugin ships, `box-mode/paseo-cli.sh`,
  as the boxes' user, since `PASEO_HOME` belongs to that user; arguments reach `paseo` unchanged (invariant BM5).
  Setup, "In your terminal, in box mode", has the steps.
- Boxes: before each run the plugin checks the box command. A program another user owns, or that group or others
  may write (the file or a folder above it), is not started: the tab says *No box overview on this host*, an action
  fails, and the daemon log names the path and why. Every folder of the `PATH` the box command gets is checked too
  (a sticky folder such as `/tmp` refused there), and an empty or relative entry is refused: a daemon `PATH` with an unsafe folder anywhere starts nothing until the
  folder is fixed or taken out. The rule: invariant B26.
- Schedules: before each call of Paseo's CLI the plugin looks `paseo` up on the daemon's `PATH` itself and checks it
  by the same rule, every folder of the `PATH` it gets included, then starts the file it checked. A `paseo` that fails is
  not started: the call fails, and the daemon log names the path and why (invariant PC8).
- Messages: the instructions agents get name every answer of the listener, `503` (not ready yet, try again later)
  included, and call a `413` "too large" rather than a bad body.
- Some parts that open and close, and the *Connections* map's highlight, move softly (a quarter of a second); which places
  move is invariant L11. With the system's Reduce Motion on, they change at once.
- The *Agent Vault* tab's project rows, its headline and its bundle picker look the service list up once per drawing,
  so they stay quick with thousands of projects and a service list at its cap.
- The *Agent Vault* tab's bundle picker shows at most 10 "Use … instead" rows at a time; a card that leaves out more
  says how many more, and its error line still names them all.
- The *Scheduled runs* tab and its Overview tile find each schedule's settings once per drawing, so they stay quick
  with thousands of schedules.
- A project's sheet in the *Connections* tab and the card of removed projects look up the routes, the rules and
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
- The job of messages and scheduled runs is this plugin's from the start: the *Scheduled runs*, *Messages* and
  *Connections* tabs, the threads screen and the Overview's tiles allow changes right away, instead of asking to turn
  the job on first. *Turn Off* gives the job up and *Turn On* takes it again.
- A new *Scheduled runs* tab lists every schedule Paseo has, those that need a look first, each with its rhythm in
  words, its last run and a *Tidy up* switch, and under *More* its next run and its push; *Learn More* has the setup
  steps, with the sentence for silent runs to copy. A schedule waits for its first run only while it has never run.
  A run's push opens the run in Paseo. The tab never shows a prompt or a run's answer.
- A new *Messages* tab: a card that turns the job on and off; a checklist of what messages still need, with *Check
  Again*; a *Threads* card; and under *Advanced* the listen address and port, the address for agents, the service
  token (only *Stored* or *Not stored* is ever shown), requests per hour, the push language and the messages service.
  The Overview gets a *Scheduled runs* and a *Messages* tile. Every tab says the same about where the job is, from one
  table; while the job is turned off they show what they read and offer no change.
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
- A threads screen, opened from *Messages* at the foot of Paseo's sidebar and from the command center, lists the
  threads of the last 7 days with their state (*Busy*, *Needs a look*, *Done*, *Failed*, *Archived*; finished ones
  folded) and opens a thread's agent. It never shows a message or a reply, and a thread list that could not be read
  shows the error, not an older list.
- The *Connections* tab shows which projects may message each other: a fourth big number and a list by routes, each
  project's routes under *More* and on the map, each with the state the *Messages* tab gives it and why it does not
  work. Once this plugin does the job of messages, *Change…* opens a project's sheet: the projects it may message,
  schedules set by agents, and under *Details* each route's agent and archive when done, messages within the
  project, the limits and approvals, its agent schedules with *Delete* and what its agents are told; *Add the
  Service* adds the messages service to a project without it.
- A project's sheet in *Connections* names each approval for schedules set by agents by its whole model, so two
  OpenCode, Pi or OpenRouter models with slashes in their IDs no longer look the same, and an agent schedule's next
  run shows in your own time zone instead of a cut UTC time. In *Scheduled runs*, a last run whose time Paseo gives
  in a form that cannot be read says "last run not known" instead of a number.
- An approval for schedules set by agents that a project's settings hold twice (as Switchboard's page could save
  them, also with spaces around one of them) counts and shows once, so the project's rules can be changed and
  switched off again in its sheet; before, every change of them was refused. Approving one that differs from an
  approved one only by spaces says it is approved already instead of saving it a second time.
- The Connections map no longer freezes the tab with many projects and services: where its lines cross is counted
  with sorted lanes instead of pair by pair (300 projects with 50 services each took about two minutes, now well
  under a second), where the lines run is worked out once per change, not on every drawing, and each account's and
  service's projects are found through one index instead of a walk over all projects for each (about 1.5 s per drawing
  at 300 projects with 50 services each, now well under a second at 1000).
- The Connections list by services no longer freezes the tab with many projects and services: each service's projects
  are found through an index, as on the map, instead of a walk over all projects for each service (making the list
  took about 1.8 s per drawing at 300 projects with 50 services each and 22 s at 1000, now well under a tenth of a
  second at 1000). The list by Claude accounts is made the same way.
- The Connections tab no longer slows down with many projects and Claude accounts: it words how each project gets its
  account from the accounts' cards made once, not anew for each project (about 1.8 s per drawing at 1000 projects
  with 20 accounts, each with a token date, now about 30 ms).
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
- Edit Groups, Move to Group and Clear Groups keep what was typed until the write answered: *Add* empties its field
  and *Done*, *Move* and *Clear Groups* close their dialog only once the groups are saved; when the write fails the
  input stays and the toast says so. While a write runs, the dialog's buttons and fields (but *Cancel*) are disabled,
  so a second write cannot repeat it, and a dialog cancelled meanwhile is not closed or changed by its late answer.
  *Add* on the Claude accounts screen and its field are disabled the same way while the account is being added.
- Groups whose read failed (they may be fine) offer *Reload*, no longer *Clear Groups…*, which is offered only for
  groups that do not match. Its dialog closes by itself once the groups can be read again, and a reset of any
  settings document is made only while it does not match, so valid groups or settings are never reset.
- The plugin's text follows Paseo's Interface size (Settings > Appearance), as Paseo's own text does, in every tab:
  small and body text, titles and big numbers, and what holds text with them (buttons, account and project marks,
  radios, icons, the search field and the dialogs' text fields, the Connections tab's columns and the map's least
  width). A Connections row on a narrow screen gives its account all the width its other columns leave, and puts its
  services on a third line only where the tab's measured width leaves the account too little room for its name
  (large text on a phone). At Paseo's default size everything is drawn as before, except that a Connections row on a
  narrow screen keeps its old widths only on a 360 px phone with every column shown: a narrow web tab gives the
  account all the width the other columns leave. On a phone, where Paseo's default is a step larger (15 instead of
  14), the text is a step larger too.
- Needs Paseo 0.21.0 or later (was 0.18.2). A project's icon from Paseo, as its sidebar shows it (or the coloured
  initial while it has none), stands before its name in every list of the Boxes and Connections tabs: Connections'
  list by projects, its lists by account and by service, the map's projects and the Boxes tab's rows. A screen reader skips it and reads the name; a
  box no project's folder names keeps an empty space of the same size, so the names line up.
- The tabs share one look. *More* opens the same panel in Boxes and Connections: one fact per line, the label in a
  quiet column, a thin line between facts, a pill or a button at the line's end. In Connections the values start
  under the row's account column (without one, where a card with every column has its box column, so a service's
  name never wraps inside its tag) and run to the line's end, and each line that leads to another tab is pressed as
  a whole and shows only a chevron (›); a screen reader reads its label, its value and the tab it opens (*Claude
  account: Studio, the active account. Open in Claude Accounts*). Cards, tiles and the map are drawn with one corner
  radius. A Claude account shows its coloured mark wherever its name stands (its card on the Claude accounts tab,
  *Claude account* under a box's *More*); Paseo's own project picker on the Claude accounts tab takes plain words, so it
  shows none. On a phone, a pill in the plugin's own rows, tiles, *More* lines and Claude account cards moves under its
  line's text, at the left (pills inside Paseo's settings rows are left to Paseo, which lays them out). A project's name
  is 14 px semibold on the map's nodes too, and the map's card counts its projects in the same small pill as a group's
  count. Buttons are in Title Case (*Check Again*, *Got It*, *Show All*), every toggle says *Less* while open (Boxes'
  *More* and *Advanced*, a notice's *Details* too) and *More* while closed where it names nothing else (*Connection
  settings*, which said *Show*), Boxes' *Refresh* is a quiet button, and every other jump in Connections names its tab
  (*Open in Claude Accounts* instead of *Change*).
- Each box can get a profile and a memory size from the Boxes tab. Under a row's *More*, *Profile* offers
  *Standard* and the profiles the box command lists (`profiles --json`), each with one line about it; *Advanced*
  holds *Memory* (4, 6 (Standard), 8 or 10 GB). A change asks first, then sets the box up again (files and chats
  stay); while a chat or terminal runs in the box it says so, as *Set Up Again* does. A box with a role shows both
  locked with *Set by your admin.* The box command gets only `profiles --json`, `profile NAME PROFILE` or
  `profile NAME -`, and `memory NAME SIZE` or `memory NAME -`, built in the one argument builder; a profile list of
  more than 50 entries is refused unread. Without a profile list (older box commands) nothing changes in the tab,
  and the log names why once, not on every read of the box list.
- A new *Connections* tab, second after *Overview*, shows what each project uses: its box, its Claude account and
  its Agent Vault services. Three big numbers (projects, Claude accounts, services) choose whether the list is
  sorted by project, by account or by service; *Find a project* searches by title; *More* opens a project in place
  with a jump to the tab where each thing is changed. The rows by project line up in fixed columns, also on a phone.
  A source that is still being read says *Checking…*, and one that cannot be read is named in one sentence, never
  shown as empty. On a wide screen, *List | Map* at the top switches to a map: Claude accounts, projects and
  services in three columns, each project joined by a line to its account and to each of its services. Pressing one
  lights up what belongs to it and shows it below (for a project the same details as *More*); *Show All* clears it.
  The choice is kept on this device; a narrow screen shows the list, and so does a map wider than the tab, with
  *Too many to draw here; this is the list.* (docs/reference.md, "The map"). The tab only reads what the client
  already has (no new call, nothing on the daemon) and shows names only, never an address, a token or a path; what
  a project's sheet (above) writes is invariant N7.
- The Boxes tab can sort its rows into own groups, like folders: *New Group…* (then *Edit Groups…*) makes,
  renames and deletes groups, and *Move to Group…* under a row's *More* puts the row into one group or none.
  Each group is a section with its count that can be folded away on this device; the rest shows under
  *Other*. Without groups the tab looks as before. Groups only sort the list: nothing of them reaches a box
  action or the box command. They are saved in a settings document of their own (`box-groups`), so an older
  plugin version neither reads nor rewrites them.
- A box's role from the box list, and a group's name, take no invisible characters: zero-width characters,
  direction marks and overrides and the Unicode line and paragraph separators are refused like control
  characters (a box list entry with such a role is skipped), and so is half of a surrogate pair alone, there and in
  a profile's title and text (docs/reference.md, "Plain text").
- The Boxes tab has more contrast in light and dark: quiet text a step closer to the text colour, row and group
  titles semibold, *Running* in green and *Not working* in red, clearer dividers, card edges and button outlines. The
  colours are mixed from Paseo's theme, so they follow any theme. The cards of the Boxes and Connections tabs take
  that clearer edge; in the Overview, Agent Vault and Claude accounts tabs the plugin's cards take Paseo's border, as
  Paseo's own settings cards beside them do.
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
- *Done* in *Edit Groups…* with several renames or a rename and a new group, and *Move to Group…* into a new
  group, are made whole or not at all: when another device changed the groups meanwhile so that one part can no
  longer be made (a name taken, a renamed group deleted, a limit reached), nothing is saved and the tab says the
  groups changed meanwhile.
- A settings change that cannot be written is always said: a document Paseo reports ready without its values is
  no longer written (the change failed unseen, and on the Boxes tab nothing was said), and a write that fails in
  any other way answers like one that was refused, so a screen never stays busy after it. *Use the stored
  credentials* and *Reset* of settings that cannot be read now say in one sentence when they fail, too.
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
  Going back to a version from 1.3.0 to 1.5.0 while such an agent waits drops the waiting agents.
- Each log line stays one line: a workspace ID, a name or an error's message with a line break or another control
  character in it no longer starts a line of its own in the daemon log. A long value is cut with `...`.
- A 5-hour or weekly limit holds until its reset also when later checks of the account fail (no answer, an error),
  however many, so a move no longer ends early; the card, Paseo's usage card and the warning at an agent's open still
  tell a recent failure, beside the limit.
- The box command gets only its allowed variables also when the daemon has `NODE_V8_COVERAGE` set, which Node used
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

# paseo-infisical-agent-vault (the old package, 1.0.0 to 1.5.0)

## 1.5.0

- The daemon runs box actions for the Boxes tab: create, set up again, stop, start and delete a box (optionally
  with its files and chats), through the box command's `new`, `renew`, `stop`, `start` and `rm` subcommands
  (see the setup guide). Each action runs as a job and shows its outcome in the box list, such as *in use* when
  a chat or terminal runs in the box. The arguments are only the action, the checked box name and `--data`;
  `rm none` is never run, and the command's output is never logged or shown
- The Boxes tab has buttons: each row has one for the next step (*Start*, *Stop*, or *Create Box* for a project
  whose box is missing), *More* shows the details and *Set Up Again* and *Delete Box*, each behind a dialog, and
  *New Box* makes a box by name. A row follows its job and says in one sentence how it went, such as that a
  chat or terminal is still open in the box. The shared box `none` cannot be deleted from the tab

## 1.4.1

- Once the plugin's stop has begun, no call, hook or background work starts anything new, and once it is over
  nothing lands: no file in the data folder is written and no agent is reloaded, messaged or changed, also when
  the stop ran out of time
- A credential pair whose save was cut off (the client ID of one pair next to the secret of another) is refused
  before any login, with a message to store the credentials again; a login reads both values in one go, so a save
  under way can no longer mix them

## 1.4.0

- A Boxes tab shows each project's box (its state, whether its image is current, its preview link and role) next
  to the project's services and Claude account, read from a program the daemon's environment names in
  `AGENT_VAULT_BOX_COMMAND` (see the setup guide); without one, the tab says there is no box overview on this host

## 1.3.1

- A model with a limit of its own (such as a weekly window for one model) is seen: every window of a check's
  answer is read and shown, accounts are checked also with the models agents use now, and an agent opens on,
  moves to and waits for an account with room for its model
- A move to another account ends once the account left has room again by a check, so an account reset early is
  taken back within one round instead of at the reset its limit named

## 1.3.0

- An agent left waiting because every Claude account was at its limit goes on by itself once an account has
  room, also after a restart, while automatic switching is on; writing to it or archiving it ends the wait, and
  a notification tells when it could not be opened again. The tab lists waiting agents
- A full account is checked again 30 seconds after its reset, and an account whose limit ended since its last
  check is checked before an agent opens on it, so a start right after a reset gets it
- A refusal ends with the reset that was ahead when it was found, no longer with a later one
- Notifications and Paseo's usage cards say how long until an account is free, never a clock time in the
  daemon's time zone
- Account names are lowercase letters and digits only, as the gateway takes them

## 1.2.0

- Claude accounts: choose the Claude account each agent uses (active account, or one per project) through
  `CLAUDE_GATEWAY_ACCOUNT`, for agents that reach Claude through a gateway holding several accounts
- Each account's 5-hour and weekly limits, checked every 10 minutes, on the new *Claude accounts* tab and in
  Paseo's usage list, with the pace, the token's end and a clear next step when a check fails
- A recommendation of the account that lasts longest, and optional automatic switching of agents that stopped
  at their account's limit, with a notification and a log of every switch
- The settings open on an *Overview* tab; the Agent Vault settings moved to their own tab
- Status pills carry an icon as well as a colour

## 1.1.1

- A fetched proxy CA is handed to launches only once its record is written, and a stop waits for writes under
  way, so a restart right after the first fetch still finds the CA
- Releases from GitHub Actions are staged on npm and go live once a maintainer approves them

## 1.1.0

- A service a bundle leaves out because it shares a host with another one gets a *Use … instead* action
- The project list shows how many services are left out
- README: how to harden the host identity (trusted IPs, small bundles, secret rotation) and when per-project
  separation is a security boundary
- `npm run smoke` checks the plugin's assumptions against a real Infisical and proxy
- Typecheck and tests run on every pull request
- Releases are published to npm from GitHub Actions, with provenance
- Untrusted workspaces stay blocked after a restart even when their metadata could not be written
- A session token only goes to the proxy of the connection that issued it, also when settings change during a start
- Sessions fetched while a project was revoked or the plugin stopped are revoked instead of kept
- A session that holds a service no longer assigned is revoked instead of reused
- Sessions left over from an earlier run are looked for again after an outage at start
- Replacing or deleting credentials reports sessions that could not be revoked
- The Infisical URL takes plain http only for localhost; error messages never repeat secrets
- Switching off one service of a bundle no longer turns a left-out service into a clashing one
- Switching off one service of a bundle takes in the members that were left out only because of it
- Settings fields are locked while a save runs
- *Restart needed* names why the agents' own sessions ended, not why an earlier one did
- A service list refresh that ends after a newer one no longer replaces its result
- No session is fetched with the old Infisical connection while its sessions are revoked, and the old client no
  longer logs in again, so it cannot send newly stored credentials to the previous Infisical
- A service taken out of a bundle is revoked from older sessions too, and from a session fetched meanwhile
- A start uses one set of settings for its session, proxy URL, CA and Git entries; a start under way when the
  proxy changes finishes with the settings it began with, the next start gets the new ones
- Stop and changes of the connection or credentials wait for starts under way, so sessions those starts fetch
  are revoked too, and run one after another; starts wait for them within their 10 s
- *Revoke* waits for the project's own session requests under way, so sessions they fetch are revoked too, and
  no longer holds up starts in other projects
- A credential change connects with the settings as saved, also during a connection change
- Settings saved while a change or the revocation after an assignment change runs reach the next start at once
- Starts that wait while the plugin stops get no session
- A catalog or CA refresh from the panel reads anew instead of joining a read that began before
- A session that holds a service taken out of a bundle is revoked once the service list is read, not only at
  the project's next start
- An unreadable `untrusted.json` blocks sessions until it can be read again; the panel shows workspaces blocked
  only through this file
- A newer settings change made during the start is no longer replaced by the first read
- A session request without an answer is followed by a check for the session a few minutes later, also when a
  check for leftovers is running or the connection changes meanwhile (then the previous connection looks with its
  access token, and the log says when it cannot); the check for leftovers repeats when Infisical lists more than
  5,000
- A stop that runs out of time before every session is revoked says so in the log
- Secrets are removed from error messages before they are shortened
- `npm run smoke` refuses a plain-http Infisical URL other than localhost, like the plugin
- Credential saves and deletes run one at a time
- `docs/invariants.md` lists the invariants the tests check; the typecheck catches unchecked array and record
  access
- The machine identity form shows which Infisical URL stored credentials are used with; the setup guide says to
  save the URL first
- A credential save the plugin refuses (such as a secret with a space in it) changes nothing and revokes no
  session
- At stop the plugin looks for sessions a request without an answer may have left, and the log says when it
  could not and the next start has to
- Switching on a service that shares a host with one assigned meanwhile in another window leaves the assignment
  as it is and says why
- README: limits for machines with the same name and Paseo home, untrusted workspaces right at creation, and
  the single proxy CA file

## 1.0.1

- Unsaved changes are outlined in red, at the top of the page and under each edited section
- Unsaved changes are kept when you leave the settings page and come back, while Paseo stays open
- Git addresses are separated by commas, matching the one-line field

## 1.0.0

- First release: per-project Infisical Agent Vault sessions for agents, terminals and setup commands, with
  access bundles or single services, a connection test, the proxy CA fetched from the proxy and credentials
  stored by the plugin
