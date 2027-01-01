# Box mode

Code: `box-mode/paseo-daemon.sh`, `box-mode/paseo-daemon-ns.sh`, `box-mode/node-paths.cjs`, `box-mode/bin/git`, `box-mode/git-worktrees.mjs`, `box-mode/git-client.mjs`, `box-mode/socket-answer.mjs`, `box-mode/elf-interpreter.mjs`,
`box-mode/paseo-cli.sh`, `box-mode/paseo-cli-ns.sh`, `box-mode/checks.sh`, `box-mode/paseo-packages.mjs`, `box-mode/apply-patch.mjs`, `box-mode/allocator-sha256.txt`,
`box-mode/paseo-updater.mjs`, `box-mode/bin/npm`, `box-mode/update-client.mjs`,
`box-mode/paseo-box-updater.socket`, `box-mode/paseo-box-updater.service`, `box-mode/setup.sh`, `box-mode/setup-config.mjs`, `box-mode/providers.mjs`, `shared/paseo-config.mjs`, `shared/exact-version.mjs`,
`box-mode/paseo-box-daemon.service`, `box-mode/paseo-box-podman.socket`, `box-mode/paseo-box-podman.service`,
`server/box-mode-setup.ts`, `server/setup-checklist.ts`, `server/host-profile.ts`, `server/app-git.ts`,
`server/app-git-form.ts`, `client/connected.ts`

In box mode the plugin's starter runs the Paseo daemon as the box's uid inside the user's rootless user namespace,
with each data root (projects, worktrees) mounted again on itself with `nosymfollow` and `noexec`
(docs/limits.md, its section on what the kernel must offer for box mode).
Every `git` the daemon starts runs through the git wrapper under Landlock (docs/security.md, its section on Paseo's
own Git in box mode).
The daemon itself, in a real rootless Podman box and spoken to with Paseo's own client (`@getpaseo/client`), in
`test/box-mode/files.test.ts`, `test/box-mode/git.test.ts`, `test/box-mode/podman.test.ts`,
`test/box-mode/project-code.test.ts`, `test/box-mode/portscript.test.ts`, `test/box-mode/portscript-paths.test.ts`,
`test/box-mode/paseo-update.test.ts`, `test/box-mode/terminal-socket.test.ts`, `test/box-mode/node-paths.test.ts`
and `test/box-mode/network.test.ts`
(setup in
`test/box-mode/daemon.ts`): they run in CI's jobs `box-mode-tests-part` and with `npm run test:box-mode`, not in `npm test`;
the first six run a second time on a host box mode's setup moved (BM24), in CI's job `box-mode-moved`.
The patched Paseo's terminal hook and worktree commands, imported from a patched copy of the devDependency, in
`test/box-mode-apply-patch.test.ts`.
The starter's checks before anything starts, with stand-ins for `setpriv`, `podman` and the kernel's files, in
`test/box-mode-starter.test.ts`; the git wrapper with stand-ins for `setpriv` and git in
`test/box-mode-git-wrapper.test.ts`. The host user's `paseo` through the wrapper, with stand-ins for `podman`,
`setpriv` and `paseo`, in `test/box-mode-cli.test.ts`; against the real daemon in `test/box-mode/files.test.ts`.

### BM1

No save or create of Paseo's file explorer lands outside the data roots, also while the box swaps a folder in the
project for a link to outside between Paseo's check of the path and its write.
The kernel holds it, not Paseo: no link on a data root is followed.

**Test:**

- "box mode: while the box swaps a folder and a link to outside, no save lands outside the data roots" in
  `test/box-mode/files.test.ts`

### BM2

The explorer reads, saves and creates every file of a box project, a 0600 file too, and the box keeps writing them
afterwards: the files stay the box's.

**Test:**

- "box mode: the explorer lists a box project, without the link out of it", "box mode: the explorer reads a 0600 file
  the box wrote", "box mode: the explorer reads a link that stays in the project" in `test/box-mode/files.test.ts`
- "box mode: the explorer does not read a link out of the project" in `test/box-mode/files.test.ts` (Paseo's own
  check by real path holds it, box mode or not)
- "box mode: a save with the current revision is written, a stale one is refused" in `test/box-mode/files.test.ts`
- "box mode: the explorer creates a file, and the box writes it and the saved file afterwards" in
  `test/box-mode/files.test.ts`

### BM3

Without a kernel feature box mode needs, or with an argument it does not know, the starter prints one fixed sentence,
exits 78 and starts nothing (podman is not called).

**Test:**

- "starter: setpriv older than 2.41 refuses the start with its sentence, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: a kernel without Landlock refuses the start with its sentence, nothing started", "starter: an unreadable
  list of security modules refuses the start, nothing started" in `test/box-mode-starter.test.ts`
- "starter: a kernel with Landlock older than ABI 2 refuses the start with its sentence, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: user namespaces turned off refuse the start with their sentence, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: an argument it does not know refuses the start, nothing started" in `test/box-mode-starter.test.ts`

### BM4

PASEO_HOME lies in no data root: a box could change the daemon's config for its next start.
The starter refuses such a home with one sentence and exit 78, as it does a home not of the box's uid.

**Test:**

- "box mode: a PASEO_HOME inside a data root refuses the start, as the box could change the daemon's config" in
  `test/box-mode/files.test.ts`

### BM5

The host user's `paseo` in box mode (`box-mode/paseo-cli.sh`) runs the first `paseo` on `PATH` that is not the wrapper
as the owner of PASEO_HOME in the user's namespace, with no new privileges and no other groups. Every argument reaches
it unchanged, read by no shell. Its environment is `HOME=/nonexistent` (PC2 has the reason),
`NODE_DISABLE_COMPILE_CACHE=1` (BM37), PASEO_HOME, PATH
and the caller's terminal and language variables (docs/setup.md, "In your terminal, in box mode", lists them), nothing else. It refuses with one sentence and exit 78,
and runs nothing, in each case that section lists: among them a second half or its checks (`checks.sh`) others may write, `PASEO_HOST` set, a
command that starts the daemon (it would skip the starter, BM1), and a PASEO_HOME that is no folder reached without
links or belongs to the host user itself.

**Test:**

- In `test/box-mode-cli.test.ts`: "paseo cli: every argument reaches paseo unchanged, a space, a $ and an empty one
  too", "paseo cli: paseo runs as the owner of PASEO_HOME, with no new privileges and no other groups", "paseo cli:
  paseo gets PASEO_HOME, PATH, HOME=/nonexistent and the terminal's variables, no other variable of the caller", "paseo
  cli: without PASEO_HOME it takes Paseo's default, ~/.paseo", "paseo cli: a PASEO_HOME with a trailing slash or a doubled one is
  taken as Paseo takes it", "paseo cli: linked as paseo first in PATH, it skips itself and runs the paseo after it",
  "paseo cli B158: linked in a folder before npm's ~/.local/bin, it runs the paseo npm's link there leads to",
  "paseo cli: copied as paseo first in PATH, with its second half and its checks beside it, it skips itself too"
- In `test/box-mode-cli.test.ts`: "paseo cli: starting the daemon through it is refused, as it would skip box mode's
  starter", "paseo cli: with PASEO_HOST set it refuses, as the CLI refuses PASEO_HOST next to PASEO_HOME", "paseo
  cli: a second half or its checks that others may write are refused, as they run as the host user", "paseo cli: without a paseo on
  PATH it refuses with its sentence and runs nothing", "paseo cli: without node on PATH it refuses with its sentence
  and runs nothing", "paseo cli: a PASEO_HOME that is no folder refuses the run with its sentence, paseo not started",
  "paseo cli: a PASEO_HOME of the host user itself refuses the run, as it is no box mode home"
- "box mode: the host user's paseo ls --json reaches the daemon through the wrapper", "box mode: the host user's paseo
  gets an argument with a space and a $ unchanged, after the daemon's answer" in `test/box-mode/files.test.ts`
- "B159 box mode: without a passwd entry for the box's uid, the host user's paseo ls and the plugin's schedule list
  reach the daemon" in `test/box-mode/plugin.test.ts`
- The folders it prints are the real ones, without a false `~`: "box mode git: in a plain repo, worktree create and
  archive, branch rename, commit and stash work" in `test/box-mode/git.test.ts`

### BM6

Nothing a box writes into a repository's configuration runs on the host when Paseo uses Git (its fetch, pull and push
run in the project's box, BM8, and there hooks and helpers run as for an agent): no filter, `fsmonitor`, textconv,
pager, external diff, hook, `core.sshCommand` or credential helper, and no program the box wrote, also not through
the loader named as textconv or external diff, nor one of the system with arguments from the repository: a commit
from the app is never signed, a diff never looks into a submodule by its own settings, and git may read its libraries and
the system's data but none of the system's programs. Status, diff, commits and a commit from the app still work.
Landlock holds it: the git wrapper lets git execute only git and its loader, and without Landlock git does not run;
`noexec` on the data roots keeps the loader from mapping a program the box wrote.
*Limits:* a file made for it can have the loader run code of its own. A seccomp
filter on git and all it starts refuses it every socket, signal, other process, namespace and shared memory, and to empty a
file outside its repository or make one writable for everyone; without the filter git does not run. What is left to it: [Security](../security.md#box-mode-paseos-own-git).

**Test:**

- "box mode git: status, diff and commits of a repo with a hostile filter, fsmonitor and external diff are right, and
  nothing of it runs", "box mode git: a commit's file diff does not run the loader as textconv on a program the box
  committed", "box mode git: a commit in a repo with hooks and signing
  works, and no hook and no program for a key runs", "box mode git: without the plugin, pull and push from the app fail visibly, and no ssh command or credential helper runs" in `test/box-mode/git.test.ts`
- "git wrapper: git runs only under setpriv, with execute, read and write fixed, hooks and signing off and no transport", "git
  wrapper: without Landlock at run time setpriv fails and git does not run", "git wrapper: without what the starter
  sets it runs nothing" in `test/box-mode-git-wrapper.test.ts`
- "git seccomp: the filter files are what box-mode/git-seccomp.mjs writes, one for each kind of computer", "git
  seccomp: whoever has only the npm package can make the filters again: --check compares, writes nothing and fails on
  another byte", "git seccomp: no
  socket, no signal, no other process, no namespace; what git needs goes on", "git seccomp: a call by another table of
  numbers, or one newer than the table, gets no further", "git seccomp: a call refused for what it is asked: a namespace, a
  signal by a file, another process's limits, a file emptied or opened to others" in `test/box-mode-git-seccomp.test.ts`
- "box mode git: a filter that is git itself brings git to the loader, which loads no program of the project", "box mode
  git: git and all it starts run under the seccomp filter, by which no socket of the host is reached" in
  `test/box-mode/git.test.ts`
- "box mode git: a diff with a changed submodule runs nothing by the submodule's settings, and git's loader starts no
  program of the system" in `test/box-mode/git.test.ts`
- "BM6: a commit is not signed, so no program a repository names for the key runs", "BM6: a diff shows a changed submodule
  by its commits, so git runs no diff in it by the submodule's own settings" in
  `test/box-mode-git-own-repository.test.ts`

### BM7

Paseo's Git writes only below the data roots (and to `/dev/null`): a `.git` file `gitdir:` or a `commondir` that
points outside makes the worktree, commit and stash actions fail visibly, and no file outside changes. In a normal
repository the same actions, and a branch rename, work.
`PASEO_HOME/plugins` is no data root either: a plugin from a Git source is not installed or updated, and the wrapper says so
in one sentence that names the way over npm, without the address.

**Test:**

- "box mode git: with .git a gitdir: file out of the data roots, worktree create and archive, commit and stash fail
  visibly, and nothing outside changes", "box mode git: with a commondir out of the data roots, worktree create and
  archive, commit and stash fail visibly, and nothing outside changes", "box mode git: in a plain repo, worktree
  create and archive, branch rename, commit and stash work" in `test/box-mode/git.test.ts`
- "git wrapper: each call Paseo makes over the network for a plugin from a Git source ends with one sentence, and what
  reads an installed one runs", "git wrapper: Paseo's own install of a plugin from a Git source fails with that sentence
  and without the address's credentials" in `test/box-mode-git-wrapper.test.ts`

Which repository in the data roots it may read and write: BM43.

### BM8

Paseo's fetch, pull and push never run git on the host: only the forms Paseo uses run, for a remote of any name git gives
one but never an option or an address, in the box of the project whose
folder or worktree the call comes from, never in one a link or a `gitdir:` names. Each has a session of its own that
ends with git, with its client or after 110 seconds; its token is in no argument, log or answer, and the wrapper and its
client never get it. An untrusted or unknown workspace gets no session. Paseo's list of workspaces is read whole, by
project, so none where something happens meanwhile moves to a page read already; a list without an end, or one Paseo
does not give, makes the workspace unknown, and the answer never says then that Paseo lists none. Paseo's background
fetch always answers "nothing new" and really fetches each remote of a repository at most every 15 minutes, only in a
running box and only a remote the repository has; a click or a box action ends it first, and one a busy box refuses is
no failure: the next round fetches. A failure is put down to missing access only when Git failed at the access. Calls that come at the
same time share one look for their projects through all boxes' records, never one that began before the call; one that
takes longer than 10 seconds is given up. After a restart of the plugin a click runs once an app is connected, without a
tab opened.

**Test:**

- "BM8: the plugin's look for a repository's remote before a background fetch runs in the folder, so the wrapper lets git
  read it" in `test/box-mode-git-wrapper.test.ts`
- "BM8 B163 built-in mode in box mode: Paseo's own fetch, then pull and push from the app, run in the project's box with
  a session each, also in a worktree, and nothing the repository names runs on the host", "BM8 B163 built-in mode in box
  mode: Paseo's kill of a pull ends git in the box and the pull's session", "BM8 B163 built-in mode in box mode: a pull
  from the app starts the project's stopped box" in `test/box-mode/own-starter.test.ts`
- "box mode git: Paseo's fetch every 3 minutes shows no error, round after round", "box mode git: a git:// remote the
  repo's config allows is still no transport for the app" in `test/box-mode/git.test.ts`
- "git wrapper: Paseo's background fetch reaches the plugin and is always nothing new, also without the plugin", "git
  wrapper: a fetch, pull or push never runs git here, and without the plugin it fails with one sentence" in
  `test/box-mode-git-wrapper.test.ts`
- "app git form: each form Paseo uses is taken and built again without Paseo's pairs", "app git form: the background
  fetch becomes a plain fetch without maintenance, as the box's older git takes it", "app git form: a remote may have any
  name git gives one, and none that is an option, an address or a path out of the folder", "app git form: every other
  command, option, config pair, remote or ref is refused", "app git form: of random arguments only a listed form gets
  through, and none of its words is an option of the input" in `test/app-git-form.test.ts`
- "the app's pull and push run in the project's box, each with a session of its own that ends with it, also in a
  worktree", "the app's git: the session's token is only in the starter's variables, never in an argument, the log or
  an answer", "the app's git: a client that ends or goes away ends git and its session at once", "the app's git: a
  session that comes after its client has gone is revoked, and git never starts", "the app's git: past its time limit,
  below Paseo's 120 s, git ends and a click gets a sentence", "the app's git: a click that cannot run says why, and
  nothing starts", "the app's git: after a restart of the plugin, a click and the background fetch run once an app is
  connected, without the Boxes tab", "the app's word that it is connected ends with the plugin in the app, and a host
  that refuses it is no error there", "the app's git: git's failure without access starts with what kept it from it",
  "the app's git: a sentence on the missing access comes only when git fails at the access", "the app's git: a remote
  over SSH without access gets the sentence that the project's access does not apply there", "the background fetch of
  each remote has a pace of its own, and one the repository doesn't have is not fetched", "the app's git: an
  untrusted workspace, or a folder without one, gets no session", "the app's git: a workspace where something happens
  between two pages of Paseo's list is found all the same", "the app's git: a list of workspaces that doesn't end or
  can't be read gives no session, and the answer says so", "the app's git: a folder outside, a link out and a
  gitdir: into another project never reach that project's box", "the background fetch runs for real at most every 15
  minutes, in between empty; pull and push never wait for it", "the background fetch pauses twice as long after each
  failure, up to an hour, says it once, and answers empty", "the background fetch that runs into its time limit counts
  as a failure", "a background fetch the busy box refuses is no failure of the repository: no line in the log, and
  the next round fetches", "the background fetch starts nothing for a stopped or missing box or a repository without a
  remote", "a background fetch in a repository without a remote looks for no project and no box",
  "git commands that come at the same time share the look through all projects' boxes; each sees one that began after it",
  "a look through the projects' boxes that never ends is given up soon: a click behind it still runs, its own click says
  why it did not", "a git command of the app that waits for another's look begins none once the plugin stops",
  "one git command of the app at a time per project, a click before the background fetch", "a box
  action ends the background fetch in its box first, which nobody could close", "the git client of box
  mode's wrapper: its call runs the real starter, whose sentence comes back, and it gets no token" in
  `test/app-git.test.ts`

### BM9

The host user's Podman socket is the box's uid's alone: mode 600 and that owner, handed over by the starter at each
start, so no other user of the namespace opens it. No box gets it: a socket in a data root refuses the start. A
socket missing, no socket, a link, in a folder others may write, or below a folder neither real root's nor the host
user's alone (also one of another host user, which shows inside the namespace as root's does), refuses the start
with one sentence and exit 78, before any chmod or chown. `podman unshare` in the starter never goes to the socket,
also with `CONTAINER_HOST` set in the unit.

**Test:**

- "box mode podman: the socket is the box's uid's alone, mode 600, and another user of the namespace cannot open it",
  "box mode podman: a socket in a folder others may write refuses the start, nothing started", "box mode podman: a
  socket in a host user's folder inside a data root refuses the start, as every box would get it" in
  `test/box-mode/podman.test.ts`
- "starter: without --podman-socket it refuses the start, nothing started", "starter: a Podman socket that is missing,
  a plain file, a link or a relative path refuses the start, nothing started", "starter: a Podman socket below a
  folder of another host user refuses the start, the socket unchanged, nothing started", "starter: a Podman socket in
  a data root refuses the start with its sentence, before the owners of its folders, nothing started", "starter: a
  CONTAINER_HOST of the unit does not reach podman unshare, which runs only locally" in
  `test/box-mode-starter.test.ts`

### BM10

The daemon and its children reach Podman through `CONTAINER_HOST`: a terminal of the app that runs `podman exec`
(behind a test plugin's wrap that starts it as it is, BM32) lands in the project's box (its pid namespace), with input
and a tty, and `podman start` from a terminal starts a stopped box.

**Test:**

- "box mode podman: a terminal of the app lands in the box, and input and a tty work there", "box mode podman: a
  stopped box is started from a terminal of the app" in `test/box-mode/podman.test.ts`

### BM11

A `worktree.servicePorts.portScript` from `paseo.json` never runs in the daemon, whatever the box writes and whoever
starts the service: the patched Paseo runs it only behind a plugin's wrap and refuses it without one (Paseo asks
`command.run.before` with purpose `port`, the patched step before it refuses a start without a wrap). That
holds for a program of the project or a worktree, for the shell, `perl`, `python3` or `node` with a file of the box
named like the service, in the project, a worktree (also of a branch that carries it), a folder of the box opened as a
project, after the box swapped `paseo.json` (rename, link, hard link, the worktree folder itself, while a worktree is
made, after the app saved it), and for an agent that makes a workspace and starts the service through Paseo's tools.
Behind a wrap into the box (in the tests a stand-in plugin's; in box mode the plugin's own starter), a legitimate
port script runs there and its port reaches the service; worktrees are made, archived and restored as before.

**Test:**

- "box mode project code: a service whose portScript is the project's own program is refused, and the program never
  runs", "box mode project code: in a new worktree, a service whose portScript is the worktree's own program is
  refused, and the program never runs", "box mode project code: a service whose portScript is the shell is refused,
  and the project's file named like the service never runs" in `test/box-mode/project-code.test.ts`
- "box mode port script: a legitimate portScript runs in the box and its port reaches the service", "box mode port
  script: a service without portScript still starts", "box mode port script: sh as portScript with a project file
  named like the service never runs it in the daemon" (also abs-sh, abs-bash, perl, python3 and node in place of sh)
  in `test/box-mode/portscript.test.ts`
- In `test/box-mode/portscript-paths.test.ts`: "box mode port script: an agent that starts the service itself through
  start_workspace_script never runs it in the daemon", "box mode port script: a worktree of a branch with a committed
  attack never runs it in the daemon", "box mode port script: an agent's create_workspace worktree of that branch and
  its start_workspace_script never run it in the daemon", "box mode port script: a folder of the box opened as a
  project never runs its port script in the daemon", "box mode port script: an agent's create_workspace local on a
  folder of the box and its start_workspace_script never run it in the daemon", "box mode port script: the box
  swapping paseo.json by rename never runs it in the daemon" (also by symlink and by hardlink), "box mode port script:
  the box renaming the worktree folder away and putting its own in place never runs it in the daemon", "box mode port
  script: the box writing paseo.json into every worktree folder while one is made never runs it in the daemon", "box
  mode port script: the box writing paseo.json after the app saved the project settings never runs it in the daemon",
  "box mode port script: a worktree is made, archived and restored, and a legitimate portScript runs in the restored
  one, in the box"

### BM12

With Paseo's config as box mode's setup writes it (setup-config.mjs, no provider command of the test's own), listing a
draft agent's slash commands or controls starts neither Claude Code nor Codex in the daemon, and no hook or MCP
server of the project's `.claude/settings.json` or `.mcp.json` runs there. The guard before the provider's command
(`box-mode/no-host-start`) runs every start without the plugin's hook (draft lists, model lists, the version check,
ACP probes) in the neutral box `none`, which holds no project folder, through the neutral start file the plugin writes
in box mode (`NEUTRAL_START_FILE`); without that file it starts nothing. Box mode's setup writes the file and the own
starter first, before the daemon's first start, with the plugin's own text (`neutralStartFiles`, built by
`box-mode/neutral-start.sh`), so Paseo's first model list finds it; until `none` exists, a start through it waits for
the plugin's creation of `none` or ends with the own starter's sentence, and never runs on the host. Without box mode's
network guard for the host user such a start runs nowhere (BM36). The plugin writes
the file again and creates `none` at its start in box mode. Behind the hook the own starter takes the guard off, so the
provider runs in the project's box.

**Test:**

- "box mode project code: with the config as setup writes it, listing a draft's slash commands and controls starts
  neither Claude Code nor Codex in the daemon, and no project hook or MCP server runs there" in
  `test/box-mode/project-code.test.ts`
- "host guard: every start, the version check too, goes to the neutral start file with the whole command and hands on
  its answer; nothing runs on the host", "host guard: without the neutral start file, without PASEO_HOME or without a
  command it prints its sentence, exits 78 and starts nothing" in `test/box-mode-host-guard.test.ts`
- "OS3: a command that starts with box mode's guard runs in the box without it; the guard alone starts nothing", "OS3:
  the neutral start file runs the own starter with the plugin's arguments and the command as given, each word as it
  is", "OS3: a start without the hook goes through box mode's guard and the neutral start file into the box, never on
  the host" in `test/own-starter.test.ts`
- "LW3: in box mode the plugin at its start writes the neutral start file with the neutral box's wrap and creates that
  box, again at an upkeep tick while it is missing; outside box mode neither" in `test/launch-wrap.test.ts`
- "built-in mode in box mode: with setup's guard before Codex's command, Codex's model list comes from the neutral box,
  and a Codex agent is created and starts in the project's box" in `test/box-mode/own-starter.test.ts`
- "neutral start: setup's on writes the own starter and the neutral start file (0600, in a 0700 data folder) with the
  text the plugin writes in box mode", "neutral start: with the files setup wrote, the start goes to the own starter,
  which checks this host's network guard: without it nothing starts, not even the neutral box, and nothing runs on the
  host" in
  `test/box-mode-neutral-start.test.ts`
- "setup: on checks, copies, patches, writes the units, stops the old unit, hands PASEO_HOME over and starts box mode,
  in that order" in `test/box-mode-setup.test.ts`; "box mode setup: on moves the daemon into box mode, off brings the
  old daemon back with its data" in `test/box-mode/setup.test.ts`

### BM13

`worktree-include` copies nothing a link in the project leads to outside, neither a linked file nor a file in a
linked folder: no link on a data root is followed.

**Test:**

- "box mode project code: worktree-include copies nothing a link in the project leads to outside" in
  `test/box-mode/project-code.test.ts`

### BM14

The starter starts only a Paseo patched for box mode that no one but root and the host user can change: the sha256 of
the port allocator node loads for the CLI is in `box-mode/allocator-sha256.txt`; every file and folder of every package
node loads for the CLI and its server (`box-mode/paseo-packages.mjs`: `@getpaseo/cli`, `@getpaseo/server` resolved from
the CLI's code, `@getpaseo/plugin` resolved from the server, and every package they name in `package.json`, and so on,
each where node finds it, with no list by hand; the packages a package holds in a `node_modules` folder count each as
its own) is root's or the host user's and closed to group and others, so is each `node_modules` folder node looks in for
a name (also when sticky), and so is each folder where node looks for a `node_modules` folder that is missing (also when
sticky: others could add one there; a link that leads nowhere there is refused), every folder above them is root's or
the host user's and closed to group and others unless sticky, and nothing in the packages is a link or other than a file
or folder; and so are the folder of the `paseo` it is given (it goes on the daemon's `PATH`, closed to them even when
sticky) and every folder above it. Otherwise, and when it finds no `@getpaseo/server`, no `@getpaseo/plugin` or no
allocator for the `paseo` it is given, or cannot read the packages whole, it prints one sentence, exits 78 and starts
nothing (podman is not called). `setup.sh on` checks the packages the same way. The patch writes nothing unless all its
anchors fit, the allocator runs the port script only through `prepareLifecycleCommand` and behind the wrap
(`PORT_SCRIPT`, Paseo since getpaseo/paseo#14382; a Paseo that runs it without the hook is a misfit), Paseo asks the
hook for it with purpose `port`, and the allocator is the only file of the package's code (`dist`, without types and
the app's web bundle) that names `portScript`.

**Test:**

- "starter: a Paseo whose port allocator is not patched for box mode refuses the start with its sentence, nothing
  started", "starter: a paseo with no @getpaseo/server beside it refuses the start, nothing started", "starter: an
  unpatched server node finds before a patched one refuses the start, as node would load it, nothing started",
  "starter: a Paseo whose server has no port allocator refuses the start with its sentence alone, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: a patched Paseo where others may change the port allocator refuses the start, as Paseo's update would undo
  the patch, nothing started" (also its folder, the folder of the package, the folder the packages lie in, the CLI's
  program, a file of the server the patch neither changes nor reads, a folder of the server the patch never names, the
  server's node_modules folder, a file of @getpaseo/plugin, the folder of @getpaseo/plugin, a file of
  @getpaseo/protocol, a file of a package in @getpaseo/protocol's node_modules, the folder of a package in
  @getpaseo/protocol's node_modules, a chunk of the CLI, the CLI's package.json), "starter: a sticky node_modules folder
  above Paseo's packages others may write refuses the start, as others could add a package node loads there, nothing
  started", "starter: a sticky folder others may write where node looks for a missing node_modules folder refuses the
  start, as others could add one there, nothing started", "starter: a link that leads nowhere where node looks for a
  node_modules folder or a package refuses the start, as others could make where it leads, nothing started", "starter: a
  link in Paseo's server or plugin package refuses the start, wherever it leads, nothing started", "starter: a folder of
  Paseo's server the host user cannot read refuses the start, nothing started", "starter: a sticky folder in Paseo's
  server or plugin package others may write refuses the start, as others could add a module there, nothing started",
  "starter: a Paseo whose server finds no @getpaseo/plugin refuses the start, nothing started" in
  `test/box-mode-starter.test.ts`
- "setup: a file of Paseo's server the patch neither changes nor reads that others may write refuses with its
  sentence, nothing changed", "setup: a file of @getpaseo/plugin others may write refuses with its sentence, nothing
  changed", "setup: a link in Paseo's server package refuses with its sentence, nothing changed", "setup: a file of
  @getpaseo/protocol others may write refuses with its sentence, nothing changed" (also a file of a package in
  @getpaseo/protocol's node_modules, a chunk of the CLI) in
  `test/box-mode-setup.test.ts`
- "starter: a paseo named from a folder others may write refuses the start, as that folder goes on the daemon's PATH,
  nothing started" in `test/box-mode-starter.test.ts`
- "apply-patch: it fits the devDependency's Paseo, and the patched allocator is the one the starter allows",
  "apply-patch: a second file of the server's code that names portScript refuses the patch, nothing written",
  "apply-patch: a Paseo patched already, or one whose anchors do not fit, is refused, nothing written", "apply-patch:
  a Paseo that runs the port script itself, not through command.run.before with purpose port, is a misfit, nothing
  written" in `test/box-mode-apply-patch.test.ts`
- "starter: a CONTAINER_HOST of the unit does not reach podman unshare, which runs only locally" in
  `test/box-mode-starter.test.ts` (a patched Paseo starts)

### BM16

Box mode's updater changes Paseo's install only to the exact release the registry names for `latest` or a release
`x.y.z` (a nightly only when the unit allows it), not below the oldest Paseo the patch fits and not below the
installed one, and only once that version is installed in a stage, patched, and its patched allocator's sha256 is on
the allowlist; then with one rename. Any other line, a refused version, a patch that does not fit, an allocator off
the allowlist, a request past its deadline: code 1, one sentence, the install unchanged, no stage left. One request
at a time, a line of at most 64 bytes, a number of requests a minute.

**Test:**

- "updater: install latest installs the exact version into a stage, patches it, checks its hash and swaps it in",
  "updater: the installed version again changes nothing and says it is up to date", "updater: anything but ls and a
  version ends with code 1, a sentence, nothing changed and no stage left", "updater: a registry that names a nightly
  or no single version for latest is refused, nothing installed", "updater: a nightly is taken only when the unit
  allows nightlies, and still no downgrade", "updater: a patched allocator not on the allowlist is refused in one
  sentence, the install unchanged, no stage left", "updater: a version the patch does not fit is refused, the install
  unchanged, no stage left", "updater: a second request while an install runs is refused; the first completes",
  "updater: an install past the deadline is stopped, npm killed, the install unchanged, no stage left", "updater: more
  requests in a minute than the limit are refused", "updater: a connection that sends no line in time, or none at all,
  gets a refusal", "updater: a stage left by a stop in between is removed when it starts", "updater: a program of the
  install that leaves npm's process group holds neither the deadline nor the next request", "updater: connections left
  half-open after their answer do not use up the connection limit" in `test/box-mode-updater.test.ts`
- "box mode update: the updater takes nothing but a version from the boxes' uid, refuses each for its own reason,
  nothing changes, no stage left", "box mode update: the button with a patched allocator off the allowlist shows the refusal in one sentence, nothing
  changes", "box mode update: the button updates through the unit, the daemon runs the patched new version, the
  starter starts it" in `test/box-mode/paseo-update.test.ts`

### BM17

Only Paseo's two update calls reach the updater, and only from the boxes' uid: the daemon's `npm` (the shim, first in
its `PATH`) sends `npm -g ls @getpaseo/cli` and `npm install -g @getpaseo/cli@<spec>` as one line each to the socket
the starter names, and runs every other `npm` call, and every call without that socket, as the next `npm` on `PATH`,
unchanged. The starter checks the updater's socket as the Podman socket (absolute, no link, in no data root, below
folders only root or the host user may write) and hands it to the boxes' uid alone; the updater runs as the host
user's unit with memory and task limits.

**Test:**

- "npm shim: Paseo's ls and install go to the updater as one line each, its answer is npm's output and exit code",
  "npm shim: a version with backslashes reaches the updater unchanged, as its own line",
  "npm shim: the updater's refusal reaches Paseo as npm's error and exit code", "npm shim: every other npm call runs
  the next npm on PATH unchanged, with its exit code", "npm shim: without BOX_MODE_UPDATE_SOCKET, Paseo's install
  runs the next npm on PATH unchanged", "npm shim: an updater that is not reachable fails visibly, the real npm not
  run" in `test/box-mode-npm-shim.test.ts`
- "starter: an update socket that is missing, a plain file, a link, a relative path or in a data root refuses the
  start, nothing started", "starter: an update socket in a folder others may write refuses the start, the socket
  unchanged, nothing started", "starter: a good update socket passes its checks and the daemon's start goes on" in
  `test/box-mode-starter.test.ts`
- "box mode update: the updater runs as a unit with memory and task limits, its socket only the boxes' uid reaches" in
  `test/box-mode/paseo-update.test.ts`

### BM18

The box homes' folder (`--box-homes`, docs/setup.md, "Box mode: built-in boxes") reaches the daemon as
`AGENTBOX_BOX_HOMES` only when it is one of the data roots (`--root`), so it is mounted with `nosymfollow` and
`noexec` for the daemon, given once, neither `PASEO_HOME` nor in or above it, and neither in nor above another data
root; else the starter prints one sentence, exits 78 and starts nothing. The git wrapper's roots
(`BOX_MODE_GIT_ROOTS`) leave it out, so Paseo's git writes in no box's home. Without `--box-homes` the starter
refuses too (BM34).

**Test:**

- "starter: --box-homes, one of its data roots, reaches the daemon's half in the namespace", "starter: without
  --box-homes it refuses the start with its sentence, nothing started", "starter: a --box-homes that is no data root refuses
  the start with its sentence, nothing started", "starter: a --box-homes that is the parent of a data root refuses
  the start with its sentence, nothing started", "starter: a --box-homes given twice refuses the start with its
  sentence, nothing started", "starter: a --box-homes that is Paseo's home itself refuses the start with its
  sentence, nothing started", "starter: a --box-homes that is in Paseo's home refuses the start with its sentence,
  nothing started", "starter: a --box-homes that is above Paseo's home refuses the start with its sentence, nothing
  started", "starter: a --box-homes that holds another data root refuses the start with its sentence, as a box home
  could be a project, nothing started", "starter: a --box-homes that lies in another data root refuses the start
  with its sentence, as a box home could be a project, nothing started" in `test/box-mode-starter.test.ts`
- "box mode: the daemon gets the box homes' folder, which Paseo's git may not write" in `test/box-mode/files.test.ts`

### BM19

In box mode a link the box puts in a transcripts' folder (the project folder's or a worktree's), in place of a
transcript, of that folder or of `.claude` above it, leads neither a read of the daemon through its history link nor a
write (a rewind appends to the transcript) out of the box's home: the box homes' folder is a data root, mounted
`nosymfollow` for the daemon (BM18).
The kernel holds it, not Paseo or the plugin.
Through the history link the daemon writes in the box's home as the box's user, so a rewind makes its fork file, new
beside the transcript, there.

**Test:**

- "box mode: the daemon reads (a resume) and appends to (a rewind) a transcript through the history link into the box's
  home, of the project folder and of a worktree", "box mode: a rewind's fork file, new beside the transcript, is made
  through the history link in the box's home as the box's user, of the project folder and of a worktree", "box mode: a
  link the box puts in its transcripts' folder leads neither a read nor a rewind out of the box" in
  `test/box-mode/files.test.ts`

### BM21

Box mode's setup (`box-mode/setup.sh`) changes nothing when one of its checks fails (docs/setup.md, "Box mode: set up
and back", lists them): it prints one sentence and exits 78. `on` takes its steps in the order that section names; run
again, it changes nothing. A step that fails, or a signal, puts back everything `on` did and starts the old unit again,
also once its output is closed (the terminal is gone); when that fails too, it says so and keeps what `off` needs. `on`
refuses a value with a space or line break that it and `update` read word for word (`--root`, `--provider`, the box's
own files). `off` puts back what `on` did (`PASEO_HOME` the host user's again, config and settings, Paseo's patched
files while all of them are as it patched them (else, after an update, it refuses and changes nothing), the CLI link
with its folder and the copies gone) and starts the old unit, enabled again only if it was; run again, it changes
nothing. The CLI link lies in a folder of box mode's own (`cli` in LIB), so `~/.local/bin/paseo` stays the host user's
(npm's link to Paseo with the prefix `~/.local`); `on` and `off` remove only a link to the wrapper there, from an older
version. `on` refuses while that folder holds another `paseo`, is not on the `PATH` or comes after another `paseo`
there, by the one rule the setup checklist judges by too (`cliFolderFirst` in `server/cli-path.mjs`), on the `PATH`
`--cli-path` names, else its own. That text is only judged: no program is looked up on it, and no unit and nothing in
LIB keeps it. `off` leaves a file put there meanwhile, and the folder with it. Claude's and Codex's commands get only
box mode's guard before them (BM22; the plugin's own starter wraps every start) and their agent tools are off; `on`
refuses a daemon `PATH` without `podman` (naming that `PATH` and the host user's `podman`), and the boxes' user must
read the `podman` the daemon finds there. It runs only while no one but root and the host user can change a file or
folder of what it copies into LIB (the whole `box-mode/` folder, `server/program-check.ts`, `server/cli-path.mjs`,
`shared/preview-base.ts`, `shared/paseo-config.mjs`, `server/worktrees-hash.mjs`, `shared/exact-version.mjs` and
`shared/box-record.ts` with their folders and the plugin's folder) and none is a link, checked before it reads one of them, from the same set the copy
step copies (no list by hand), and going back runs only the copy in LIB. `off` trusts nothing the daemon could write in
`PASEO_HOME`: `on` copies the whole `PASEO_HOME` into LIB before it changes anything (and refuses first when LIB has no
room for it, `PASEO_HOME` is a mount point, the folder above it is not the host user's to write, or root of the host
user's namespace cannot read a file or folder in it or does not know its owner or group, naming it), refuses when
Paseo's config sets no `worktrees.root` or it lies in `PASEO_HOME` (also through a link on the way or a second path:
device and inode), and `off` moves `PASEO_HOME` as box mode left it aside whole, beside it, with the date in its name
and closed to everyone but the host user, puts the copy in its place and names the folder aside (and says when it holds
the clear-text credential copies, to delete it once nothing in it is needed), so the old daemon loads no plugin code,
runs no command and starts no agent or schedule the boxes' user wrote. It notes every folder there as handed (none
outside it), and drops the notes of folders in `PASEO_HOME`, the copy now; setup refuses to run from a handed plugin
folder, or below a handed folder open to others, before it reads anything beside it. On a real host, the daemon after
`on` runs as the boxes' user, reads a 0600 file a box wrote and the credential copy, and the old daemon after `off` runs
as the host user with its data. The copy is made and put back through `podman unshare`, so it keeps every owner: `on`
takes a `PASEO_HOME` with the homes of built-in boxes made outside box mode, which are the box's user's, and after `off`
they are that user's again, unchanged (on a real host too). No owner in `PASEO_HOME` changes while there is no copy of
it, so a step that fails before leaves them too. `on` stops the running built-in boxes before it copies, and `off`
before it moves `PASEO_HOME`; one that does not stop is named as left to do by `off` and ends `on`. The old unit comes
back also where its file is a link, which its `disable` takes away: `on` notes where it led to. `on`, `off` and `update`
refuse in a shell that does not reach the user's systemd, and `off` while the old unit is gone, each before it changes
anything. An old unit that systemd does not enable again is started all the same, and `off` says so. A part of the copy left by an `on` that ran out of room goes first on the way back, as every later step may
need that room. `on` refuses without 32 MiB to spare beside that copy, and when `PASEO_HOME` lies in another mount than
LIB, a bind mount too, and there is no room for the copy beside it either, which `off` needs. While the network guard is on, which only root ends, `off` leaves its script in LIB and
names the command. `on` refuses an old
unit that runs more than the daemon: each process in its cgroup must be the supervisor `PASEO_HOME/paseo.pid` names, run
a file of Paseo's CLI or server, or be a terminal worker whose record `PASEO_HOME/terminal-worker/<pid>.json` names it,
the record id on its command line and the copy in `PASEO_HOME` it runs, or lie below one of these in the cgroup; Paseo's
terminal worker of the old daemon, which runs detached from it, is taken so, and ends with the old unit (on a real host
too).

**Test:**

- "setup: on checks, copies, patches, writes the units, stops the old unit, hands PASEO_HOME over and starts box
  mode, in that order", "setup B94: on refuses with its sentence, nothing changed, when
  the daemon's PATH holds no podman", "setup B94: on checks as the boxes' user the podman the
  daemon finds, not the host user's", "setup B94: on looks for podman on the PATH of the node the
  daemon finds, also when node is a link to a file of another name", "setup: on twice changes nothing the second time; off puts everything back, and off twice
  changes nothing", "setup: a daemon that does not stay up puts everything back and starts the old unit again", "setup: when putting back fails too, it says so and keeps what off needs",
  "setup B184: a failed on puts everything back also with its output closed from the start and a box that does not stop",
  "setup: two values in one --root refuses with its sentence, nothing changed",
  "setup: a kernel without Landlock refuses with its sentence, nothing changed", "setup: an old unit that is not there
  refuses with its sentence, nothing changed", "setup: an old unit that runs more than the daemon (a process manager
  with apps of its own) refuses with its sentence, nothing changed", "setup: an old unit that runs only the daemon,
  its CLI, supervisor, worker and their processes is taken", "setup B100: an old unit whose daemon runs Paseo's
  terminal worker from its copy in PASEO_HOME is taken", "setup: a process with a terminal worker's command line
  but no record of it in PASEO_HOME refuses with its sentence, nothing changed", "setup: a terminal worker's
  command line with a record id other than the record's refuses with its sentence, nothing changed", "setup: a
  terminal worker's command line with a copy other than the record's refuses with its sentence, nothing changed",
  "setup: a terminal worker's record, but a command line that runs a file outside PASEO_HOME refuses with its
  sentence, nothing changed", "setup: a path with a space refuses with its sentence, nothing
  changed", "setup: a --box-homes that is no data root refuses with its sentence, nothing changed", "setup: a Paseo
  that is no global npm install refuses with its sentence, nothing changed", "setup: a Paseo install others may write
  refuses with its sentence, nothing changed", "setup: a folder above a data root the boxes' user may write refuses
  with its sentence, nothing changed", "setup: a PASEO_HOME in a data root refuses with its sentence, nothing
  changed", "setup: a CLI wrapper folder after Paseo's own paseo in PATH refuses with its sentence, nothing changed", "setup: a PATH without the CLI wrapper's folder refuses with its sentence, nothing changed", "setup: a paseo of your own before the CLI wrapper's folder in PATH refuses with its sentence, nothing changed",
  "setup: a PATH with neither the CLI wrapper's folder nor a paseo refuses with its sentence, nothing changed", "setup B158: on and off
  take a Paseo under npm's prefix ~/.local and leave npm's ~/.local/bin/paseo as it is", "setup B158: on and off remove
  the wrapper's link an older on left in ~/.local/bin, and no other paseo there", "setup: a node below a folder others may write refuses with its sentence, nothing changed",
  "setup: a paseo of its own where the CLI wrapper's link goes refuses with its sentence, nothing changed", "setup: an
  old unit with a backslash refuses with its sentence, nothing changed", "setup: a data root in PASEO_HOME refuses
  with its sentence, nothing changed", "setup: a credential file it cannot read refuses with its sentence, nothing
  changed", "setup: an old unit that was not enabled is started on the way back, not enabled", "setup: a setup.sh that others may change is
  refused before it reads anything beside it, naming the copy in LIB", "setup: a plugin folder others may change, with
  no copy in LIB yet, is refused with what to do about it", "setup: any file or folder it copies into LIB or runs that
  others may change is refused before it reads one, naming it, nothing changed", "setup: a file it copies into LIB
  that is missing from the plugin is refused as missing, nothing changed", "setup: putting back after a failed start runs nothing
  from the plugin's folder, only the copy in LIB", "setup: off refuses, changing nothing, when Paseo was updated since
  the patch", "setup: off after Paseo was installed anew, unpatched, leaves it as it is and goes back", "setup: a
  patch that fails halfway is put back", "setup: a PASEO_HOME with no room for its copy in LIB refuses with its
  sentence, nothing changed", "setup: a folder above PASEO_HOME you cannot write refuses with its sentence, nothing
  changed", "setup: off puts the plugin's folder in PASEO_HOME back, so on again runs nothing the boxes' user
  changed", "setup: on from a plugin folder made in box mode refuses with its sentence; a plugin installed anew after
  off runs", "setup: a version and a setup.sh the boxes' user wrote into the plugin's folder are gone after off, and
  on from it runs", "setup: off puts back a folder on the way to the plugin the boxes' user opened as it was", "setup:
  the PASEO_HOME off moved aside is closed to everyone but you, and on from a plugin below a folder there the boxes'
  user left open refuses with its sentence", "setup: off notes a folder in PASEO_HOME the boxes' user closed, and
  what lies in it", "setup: off goes back when the boxes' user made the plugin's package.json a pipe", "setup: a
  folder name with a line break in PASEO_HOME notes no folder outside it as handed", "setup: on, off and on again from
  the plugin's folder below a folder open to the group", "setup: off drops the notes of folders in PASEO_HOME an older
  off left, since PASEO_HOME is the copy now", "setup: off puts Paseo's config back whole, also a provider's command
  changed in box mode", "setup: off moves PASEO_HOME as box mode left it aside whole and puts back the copy on made,
  so the old daemon runs nothing the boxes' user wrote", "setup: a failed on after PASEO_HOME was handed over moves it
  aside too and names the folder", "setup: a Paseo config without worktrees.root refuses with its sentence, nothing
  changed", "setup: a worktrees.root in PASEO_HOME refuses with its sentence, nothing changed", "setup: a
  worktrees.root of ~, the box mode daemon's HOME, which is PASEO_HOME refuses with its sentence, nothing changed",
  "setup: a worktrees.root reaching PASEO_HOME through a second path refuses with its sentence, nothing changed",
  "setup: a worktrees.root below a link to a folder in PASEO_HOME refuses with its sentence, nothing changed",
  "setup: a file in PASEO_HOME it cannot read refuses with its sentence, nothing changed", "setup: a file in PASEO_HOME
  of a user the namespace does not know refuses with its sentence, nothing changed", "setup B157: on takes a PASEO_HOME
  with the home of a box made outside box mode, also with a rest of an earlier copy, and off puts it back", "setup B157:
  on that fails before it copied PASEO_HOME changes no owner in it, so the boxes keep their homes", "setup B157: a rest of the copy that does not go
  away keeps the old daemon from nothing: Paseo is back and the old unit runs", "setup B157: a file that goes away while
  PASEO_HOME is measured, as in the home of a running box, does not refuse on", "setup B157: on and
  off stop the running boxes before PASEO_HOME is copied or moved, as each holds the folder it started with", "setup:
  off says the folder aside holds clear-text copies of the credentials, to delete once nothing in it is needed" in
  `test/box-mode-setup.test.ts`
- "setup: off puts back an old unit whose file is …, which its disable took away, and starts it", "setup: an on that fails
  puts back an old unit whose file is a link too", "setup: off refuses, changing nothing, while the old unit is gone, also
  the file its link led to", "setup: on, off and update refuse in a shell without your systemd, naming it, and change
  nothing", "setup: off starts an old unit that systemd does not enable again, and says so", "setup: an on that ran out of
  room while it copied PASEO_HOME removes that copy first, so everything goes back", "setup: on refuses without some room
  left once PASEO_HOME is copied, which its last steps and the way back need", "setup: on refuses without the room beside
  a PASEO_HOME on another disk that off needs to put it back", "setup: on refuses without the room for two copies where
  PASEO_HOME and LIB are two mounts of one disk, also a bind mount", "setup: off keeps the
  network guard's script while the guard is on, and names the command that ends it" in `test/box-mode-way-back.test.ts`
- "apply-patch: --backup keeps each file as it was, so copying them back undoes the patch" in
  `test/box-mode-apply-patch.test.ts`
- "box mode setup: a data root below a folder the boxes' user may write is refused, nothing changed", "box mode
  setup: on moves the daemon into box mode, off brings the old daemon back with its data" in
  `test/box-mode/setup.test.ts`
- "B175: the checklist's rule and setup.sh judge a PATH alike: …", "B175: a relative entry is looked up from the
  folder given", "B175: --cli-path stands in no unit and not in what update reads again, and no program is looked up
  on it" in `test/cli-path.test.ts`

### BM22

Box mode's setup puts its guard (`no-host-start` in LIB, BM12) before the command of claude and codex (both, or those
`--provider` names; BM33 turns every other provider off): its own, else Paseo's default as `DEFAULT_COMMANDS` in
`shared/paseo-config.mjs` names it, read and written by Paseo's config reader there (a command that is no list of words stops the setup before anything changes,
`check` too), never a second time. The plugin's
own starter wraps every start (the plugin's setup checklist, not the starter, closes every start while a provider has
Paseo's agent tools on). It turns off Paseo's agent tools for its agents (`paseoTools.enabled` false) and among them
`start_workspace_script` and `create_workspace` (`paseoTools.disabledTools`), so Paseo's MCP server lists none to an
agent; it copies the credential files the
plugin's settings name into `PASEO_HOME` (0600) and names the copies, except a file in `PASEO_HOME` already. Going back puts the whole
`PASEO_HOME` back as setup copied it before it changed anything (BM21), copies included; a credential
file it cannot read stops it before anything changes, and setup's checks read the same.

**Test:**

- "setup config: on turns Paseo's agent tools off for each provider behind the wrap", "setup config: on puts the guard
  before each provider's command, Paseo's default where it names none, and turns off the tools", "setup config: a
  command that starts with the guard already gets no second one", "setup config: a command of claude or codex that is
  no list of words stops it with its sentence, in check too, before anything changes", "setup config: on without
  --guard is refused,
  nothing changed", "setup config: on twice changes nothing more", "setup config: the credential files
  the settings name are copied into PASEO_HOME, 0600, and named there", "setup config: without settings, or with empty paths, no credential file is copied", "setup config: a
  credential file it cannot read stops it with its sentence before anything changes", "setup config: a config.json
  that is no JSON object stops it with its sentence, nothing changed", "setup config: a provider named twice counts once", "setup config: a credential file in PASEO_HOME already is named as it is, not copied", "setup
  config: check reads what on reads and changes nothing", "setup config: the config keeps its mode" in
  `test/box-mode-setup-config.test.ts`
- "B108: a built-in provider's own command and its old form as Paseo reads them, and whether its agent tools stay
  off" (the old forms default and append run Paseo's default), "B108: a provider's entry as box mode's setup writes
  it: the guard, the tools off, the rest kept; and turned off" in `test/paseo-config.test.ts`
- "box mode setup: on moves the daemon into box mode, off brings the old daemon back with its data" in
  `test/box-mode/setup.test.ts`

### BM23

In box mode, with the plugin itself as the daemon's plugin, its Infisical connection logs in with credential files in
`PASEO_HOME`, and its Switchboard part reads Paseo's schedules through the `paseo` the daemon's `PATH` names. Agents,
terminals and port scripts in the project's box: BM27.

**Test:**

- "box mode with the plugin: the Infisical connection test
  logs in with the credential files in PASEO_HOME", "box mode with the plugin: the Switchboard part reads Paseo's
  schedules through Paseo's CLI" in `test/box-mode/plugin.test.ts`

### BM24

A host box mode's setup moved into box mode (`setup.sh on`) runs the box mode tests of PN01 to PN05 green with what
setup installed: the starter and the CLI wrapper from its copy in LIB, the Paseo it patched (an npm -g install) and the
Podman socket of its unit. `setup.sh off` from the copy in LIB then starts the old daemon as it was, as the host user,
with no file of Paseo holding the patch. `setup.sh off` takes back only the host this run's `on` set up, never one an
earlier run left in the state file (`BOX_MODE_MOVE_STATE`), and no run leaves that file behind, green or red.

**Test:**

- "box mode moved: a run whose moved-on fails before writing takes back no host an earlier run left in the state file"
  and "box mode moved: a green run hands moved-off the state file moved-on wrote and leaves none behind" in
  `test/box-mode-moved-script.test.ts`
- "box mode moved: setup.sh on moves the host's daemon into box mode" in `test/box-mode/moved-on.ts`, then the files
  `test/box-mode/files.test.ts`, `test/box-mode/git.test.ts`, `test/box-mode/podman.test.ts`,
  `test/box-mode/portscript.test.ts`, `test/box-mode/portscript-paths.test.ts` and
  `test/box-mode/project-code.test.ts` with `BOX_MODE_MOVED` set, then "box mode moved: setup.sh off brings the old
  daemon back as the host user, with Paseo as before the patch" in `test/box-mode/moved-off.ts`
  (`scripts/box-mode-moved.sh`, `npm run test:box-mode:moved`)

### BM25

A shell script that hands `PASEO_HOME` to the boxes' user (`box-mode/setup.sh`) reads nothing from its file once its
first step runs: its body stands in functions and its last line is `main "$@"; exit`
([read-after-handover](../classes/read-after-handover.md)).

**Test:**

- "box mode: the scripts that hand PASEO_HOME over are found, setup.sh among them", "box mode: a script that hands
  PASEO_HOME over is read whole before its first step runs", "the read-whole check refuses a step at the top level, a
  last line without exit, and no main; passes the form" in `test/box-mode-read-whole.test.ts`

### BM26

In box mode the starter starts the daemon only while every provider behind the guard (the command it runs, read from
`PASEO_HOME/config.json` by Paseo's config reader `shared/paseo-config.mjs` as Paseo resolves it: its own, else Paseo's
default or that of the provider it extends, starts with box mode's guard `no-host-start`, as the setup writes it) has
Paseo's agent tools off (`paseoTools.enabled` false); a provider behind the guard in Paseo's old command form (`{ mode:
"replace", argv }`) refuses always, as Paseo drops its `paseoTools`, and a config.json it cannot read as a JSON object,
a link or no plain file, refuses too. Otherwise it prints one sentence, exits 78 and starts nothing. A provider turned
off (`enabled` false in an entry Paseo takes as it stands) does not count. A missing config.json passes this check (BM33
then refuses it). No other file of the plugin or of box mode reads a field of Paseo's config itself, and only the named
users import the reader.

**Test:**

- "B108: paseo tools: a config as setup writes it passes", "B108: paseo tools: a provider setup put the guard before,
  with Paseo's agent tools on again, is named, the check fails", "paseo tools: a provider behind the guard with
  Paseo's agent tools on is named, the check fails", "paseo tools: a config.json that is no JSON object, or no guard
  given, cannot be checked and fails apart", "paseo tools: a config.json that is a link or a pipe is not read, and
  fails apart", "paseo tools: a provider id of other characters is named in JSON quotes" in
  `test/box-mode-paseo-tools.test.ts`
- "B108: a built-in provider's own command and its old form as Paseo reads them, and whether its agent tools stay
  off", "B108: a provider that extends another runs its own command, else the command of the one it extends,
  configured or built in (Paseo's mergeRuntimeSettings)", "B108: box mode's guard is put before a command once, and
  only a command starting with it has it" in `test/paseo-config.test.ts`
- "B108: no file of the plugin or of box mode reads a field of Paseo's config but its one reader", "B108: only the
  named users import Paseo's config reader", "B108: the check finds a copy of Paseo's config reading in each form,
  and lets look-alikes pass" in `test/paseo-config-one-home.tree.test.ts`
- "B108: box mode: claude as setup leaves it, with Paseo's agent tools on again, starts nothing", "box mode: claude
  with box mode's guard before its command and Paseo's agent tools off starts the daemon" in
  `test/box-mode/paseo-tools.test.ts`

Invariant BM28 holds only with it: with Paseo's agent tools on, a box would read the upload paths of other projects'
chats.

### BM27

In box mode in built-in mode (Podman on the daemon's `PATH`), with the
plugin itself as the daemon's plugin, the first agent of a project creates the project's built-in box over the Podman
socket and runs in it behind the plugin's own starter, as the box's user; a terminal and a legitimate `portScript` run
in that box the same way, and a `portScript` of an interpreter with a project file named like the service does not run
in the daemon.

**Test:**

- "built-in mode in box mode: the first agent creates the project's box and runs in it through the own starter",
  "built-in mode in box mode: a terminal runs in the project's box through the own starter", "built-in mode in box
  mode: a legitimate portScript runs in the box through the own starter and its port reaches the service", "built-in
  mode in box mode: a portScript of an interpreter with a project file named like the service never runs in the
  daemon" in `test/box-mode/own-starter.test.ts`

### BM28

In box mode a built-in box sees of `PASEO_HOME` only Paseo's two attachment folders, `uploads` and
`paseo-attachments`, read-only on their own paths and without a list: never `PASEO_HOME` itself or another folder in
it.
Paseo's server, as of 0.21.6, hands an agent an attachment only as a path in one of them, and writes an image for Codex
only into a folder of the daemon closed to group and others, so the mode is `0300` (premise `attachment-folders`).
*Create Box* and *Set Up Again* make each folder that is missing, the daemon's, and set it to mode `0300` exactly; a
link, no folder or another owner's folder in its place is neither followed nor changed nor mounted, with one log line.
Before each start behind the own starter (not while the box is being created) the plugin sets a mode other than
`0300` back, with a log line, and when a folder is not the one the box was set up with (its inode), or the box was set
up before it mounted them, a log line and the box's row in the tab say to set it up again.
Outside box mode a box mounts only `uploads`, without a list for it too (invariant B29).
In a real box in box mode `ls`, `touch`, `chmod`, `ln -s`, `unshare -r` and an inotify watch on either folder fail, a
file there is read by its path, and Paseo's own code writes a Codex image into the folder of mode `0300`.
It holds only with the box's seccomp profile (invariant B31), which allows the box no user namespace of its own, and
with Paseo's agent tools off behind the wrap (invariant BM26).

**Test:**

- "B29 box mode: of PASEO_HOME a box mounts only Paseo's two attachment folders, read-only on their own paths, and no
  CA file in it", "B29 box mode: Create Box and Set Up Again make each attachment folder that is missing and set it to
  mode 0300 exactly, the daemon's", "B29 box mode: a link or a file in place of an attachment folder is neither mounted
  nor followed nor changed, one log line each", "B29 box mode: before each start the attachment folders get mode 0300
  back with a log line, and one made anew since the box was set up asks for Set Up Again in the log and the tab",
  "B29: outside box mode no box can list Paseo's uploads: group and others lose the list when a box is made and before
  each start, and nothing else changes" in `test/built-in-boxes-mounts.test.ts`
- "LW3: in box mode every start in a built-in box sets Paseo's attachment folders back to mode 0300 first, and the tab
  names a box that does not mount them as they are", "LW3: in box mode a start while its box is being created does not
  check the attachment folders, which the creation sets up itself", "LW3: outside box mode the tab names no box to set up again for
  attachments" in `test/launch-wrap.test.ts`
- "a box the answer names as mounting old attachment folders says on its row to set it up again; none while a job
  runs" in `test/boxes.view.test.ts`
- "built-in mode in box mode: a box reads an attachment by its path, but lists, changes, links and watches neither
  attachment folder; the daemon writes a Codex image into its folder of mode 0300" in
  `test/box-mode/own-starter.test.ts`

### BM29

The setup checklist's line *Box mode* offers *Set Up Box Mode…* only outside box mode, with every kernel feature box
mode needs, every value its setup needs there, and the named folders there and no longer the user's own, and the daemon starts the setup only while the line offers it, by the
same rule read anew (`SetupChecklist.setUpBoxMode` in `server/setup-checklist.ts` applies it). The *Box mode* screen
has that button in its step (BM44). A data root or box homes'
folder a box cannot mount (`mountable`) counts as missing. The setup is `box-mode/setup.sh on` from the folder Paseo loaded the plugin from, run by
`systemd-run --user` in the fixed unit `agentbox-box-mode-setup.service`; every argument comes from the daemon's
environment or its own process (`PASEO_HOME`, `paseo` on the `PATH`, the daemon's unit from its cgroup when that
unit's main process is the daemon, or above it with only the daemon's own program between them), never from the
plugin's settings or the request. It passes `--provider claude --provider codex`, the providers box mode runs (BM33),
and its sentence says that the setup turns every other provider off. While
it offers the button, the line names the unit it passes as `--old-unit`, and the button's dialog names that unit as
the one the setup stops and turns off; the report does not. The line itself only reads; a missing kernel feature makes it red, a missing value
yellow, each naming it, and neither closes a start.

With nothing else missing, the line offers the setup only when the CLI wrapper's folder comes first in the `PATH` of
the host user's login shell (`server/login-path.ts`), read anew at each read and each press.
It is judged by the rule and on the `PATH` setup.sh then judges (BM21).
A `PATH` that cannot be read gives one log line why, and the daemon's own counts.
The shell starts only outside box mode, never at an agent's start, and only when `checkStartFile` passes every file it
reads at its start (B26).
A zsh whose zshenv sets `ZDOTDIR` ends before it reads that folder; set there or by a later file, the `PATH` counts as
not read.
It runs in a systemd user unit that ends after 3 seconds with everything the profile started.
Its output counts as one `PATH` between two marks, without control characters, of at most 64 KiB in all.
The button's runs together stay below the time the app waits, so no setup starts after the app was told it did not.
The line's command to copy is made in the app from fixed words and one of four profile names, and a profile it makes is
no one else's to write.

A setup that did not finish says why: `box-mode/setup-from-app.sh` leaves `refused` with setup.sh's own sentence (exit
78), or `back` or `left` with the step setup.sh names, in the setup unit's runtime folder, never in `PASEO_HOME`.
No file means the reason is not known, and the line then claims nothing.
The next try replaces it.
After `refused`, `back` or an unknown end the button stays.
A setup that stopped before its end, killed or not put back, leaves `LIB/state/halfway`: the line is then red without the
button, also after a restart, and `on` refuses, until `off` put it back.
Killed before its files were in LIB it had changed nothing else, and the next `on` begins anew.
While box mode is set up on the host though the daemon runs outside it, there is no button either.
What the setup said is text from outside: one line of at most 400 characters without control characters, shown as plain
text in the opened step of the *Box mode* screen alone, never in the report.

In box mode it is green only while box mode's network guard runs
(its system unit's runtime folder `/run/paseo-box-net-guard` there, which systemd keeps exactly while the unit is
active, and its rules naming the uid the daemon's namespace maps its 0 to); without it, with a rule for another user,
or when those files cannot be read, it is red and closes every start (fail closed); it is then among the lines each
start reads (B105, docs/setup.md "Box mode: the network guard").

**Test:**

- "seam 1: the button starts setup.sh in its own unit with fixed arguments from the daemon's environment and process,
  nothing from the settings", "seam 1: a variable the setup needs is missing: the line names it, and the button starts
  nothing", "seam 1: a kernel feature missing: the line is red and names it, and the button starts nothing", "seam 1:
  in box mode with its network guard on the line is green, and the button starts nothing", "B105: in box mode without
  its network guard the line is red, names it and closes starts: no guard folder, or no rules", "B105: in box mode,
  when the guard's rules cannot be read, the line is red and closes starts, never green", "B105: in box mode with the guard on but its rule for another
  user than the one whose namespace the daemon runs in, the line is red",
  "B105: the guard's rules cover the host user only when every rule names the uid the namespace maps its 0 to", "seam 1: while the setup runs the line says so and
  offers nothing; after it failed the button resets the unit and starts again", "seam 1: a unit in the daemon's
  cgroup whose main process is not the daemon or above it is not the daemon's: nothing starts", "the daemon's unit
  runs it only when its main process is the daemon or above it through the daemon's own program alone", "seam 1: the
  button passes --provider claude and --provider codex, none of Paseo's other providers", "B111: a data root or box
  homes' folder a box cannot mount is missing as such, never in the plan" in `test/box-mode-from-app.test.ts`
- "B175: only the CLI wrapper's folder is missing from the login shell's PATH: no button, the profile the line goes
  into, and a press starts nothing", "B175: a start file that is a link into a data folder, or that the group may
  write, starts no login shell; the log says why once a read, and the daemon's PATH counts", "B175: no login shell in
  box mode, nor while anything else is missing", "B175: why the last setup ended is said with the setup's own words,
  which the report leaves out; the next press takes it away", "B175: what the setup said is one line of at most 400
  plain characters; an unknown kind is nothing", "B175: the PATH stands between the two marks, whatever the profile
  prints around them", "B175: the button's four runs in a row end before the app is told that the setup did not
  start", "B175: a dollar sign in the login shell's PATH is doubled for systemd" in `test/box-mode-from-app.test.ts`
- "B175: a refusal of … is the result, with its sentence, which goes to the journal too", "B175: a step that fails is
  the result with the step, and whether everything was put back; the next try replaces it", "B175: a step that fails
  and can't be put back is the result `left`", "B175: a setup that goes through, or ends without saying why, leaves no
  result, also of an earlier try", "B175: a signal to the unit reaches setup.sh, and the result still says what it
  did" in `test/box-mode-setup-from-app.test.ts`
- "B175: the profile named is the first bash reads, `.profile` with none there and for sh; any other shell is not
  read", "B175: zsh is read with `.zprofile`; one whose zshenv names another folder for its start files (ZDOTDIR) runs
  none of them and is not read, nor one where a later file does", "B175: the profile the copied command makes is one the plugin reads, also with a umask
  that lets the group write" in `test/login-path.test.ts`
- "B175: a setup killed before it had its files in LIB begins anew at the next try; killed later, the next one is
  refused with the way back, which works" in `test/box-mode-setup-from-app.test.ts`
- "B175: no start of an agent starts a login shell" in `test/box-mode-from-app.test.ts`, "B175: a start that goes
  through never asks for the host user's login shell; the setup checklist does" in `test/launch-wrap.test.ts`
- "B175: with a real systemd the setup's refusal is read from its ended unit, a new try replaces it, and dollar and
  percent signs reach the setup unchanged", "B175: with a real systemd the login shell's PATH is read, and a profile
  that hangs, floods or leaves processes ends in its time with nothing left" in `test/box-mode/setup.test.ts`
- "B175: how the last setup ended is its own reason; one that can't be put back or is there already offers no other,
  and a PATH without the folder comes first" in `test/setup-checklist.test.ts`
- "box mode: a kernel feature missing is red, names it, and offers no button", "box mode: a value the setup lacks is
  yellow, names its variable, and offers no button", "B105: box mode without its network guard is red, unknown is red
  too, and neither offers the button" in `test/setup-checklist.test.ts`
- "box mode: a line that offers the setup names the unit it stops; no other line does, nor the report" in
  `test/setup-checklist.test.ts`
- "B105: in box mode the box mode line is among the start's lines and closes starts without the guard or when its
  state is unknown, never otherwise" in `test/setup-checklist.test.ts`; "B105: in box mode without its network guard
  every start is refused as setup not complete, and the box mode line says it closes starts; with the guard the same
  start goes on" in `test/launch-wrap.test.ts`
- "the dialog of box mode's setup says what box mode is, that it runs only Claude and Codex, that Paseo restarts, the
  service it stops and where the way back is", "BM44: the setup itself is offered exactly while the daemon offers it,
  and not while it runs", "BM44: what the setup itself said stands in its opened step alone"
  in `test/box-mode-guide.test.ts`

### BM30

The base of the built-in boxes' previews (`--preview-base`, docs/setup.md, "Box mode: built-in boxes") reaches the
daemon as `AGENTBOX_PREVIEW_BASE` only when the plugin's own rule takes it (invariant B34), checked as the host user
before the daemon starts by `box-mode/check-preview-base.mjs` from a copy laid out as in the plugin, so it runs also
below a `node_modules` folder; `setup.sh on` copies the rule (`shared/preview-base.ts`) beside its copy of
`box-mode/`. A base the rule does not take, one given twice, or a check that cannot run: the starter
prints one sentence without the value, exits 78 and starts nothing. Without `--preview-base` the daemon gets no such
variable.

**Test:**

- "starter B91: --preview-base, a base the plugin's rule takes, reaches the daemon's half in the namespace", "starter
  B91: without --preview-base no base reaches the daemon's half", "starter B91: a --preview-base the plugin's rule
  does not take refuses the start with its sentence, nothing started", "starter B91: the base is checked also where
  the plugin lies in a node_modules folder, and a check that cannot run refuses" in `test/box-mode-starter.test.ts`
- "setup: on checks, copies, patches, writes the units, stops the old unit, hands PASEO_HOME over and starts box mode,
  in that order", "setup B91: on refuses a plugin whose shared/ folder was handed over, as LIB's copy of the preview
  base rule runs as the host user" in `test/box-mode-setup.test.ts`
- "box mode: the daemon gets the box homes' folder, which Paseo's git may not write" in `test/box-mode/files.test.ts`

### BM31

The daemon's `TMPDIR` is `/tmp/pb-<12 hex digits>`, named after the host user, the boxes' user and `PASEO_HOME` and made
by the boxes' user with mode 700 (docs/setup.md, "Box mode: the daemon's temporary folder").
So each daemon has its own, the same at every start, and with it a git socket of its own: with a shared one the plugin
started last took the other daemon's fetch, pull and push too, and its end left them without an answer.
So with a `PASEO_HOME` too long for the terminal worker's socket the worker never falls back to `/tmp/paseo-<uid>`,
which a Paseo of a host user with the same uid may own: Paseo, as of 0.21.6, takes `$TMPDIR/paseo-<uid>` before it
(premise `terminal-socket`).
Podman gets it too, in place of `/tmp/storage-run-<uid>`, which another user of the host may own (B4, B29, OS1).
A folder of that name that is a link, no folder, not the boxes' user's or not mode 700 is left as it is: the daemon
gets a new folder of the boxes' user from `mktemp`, and the starter says so on stderr.

**Test:**

- "box mode: a terminal starts with a long PASEO_HOME while the host user's /tmp/paseo-<uid> exists" in
  `test/box-mode/terminal-socket.test.ts`, "box mode: two daemons of one host user have a temporary folder and a git
  socket each, and a restart keeps them" there; the fallback to `mktemp` is not tested.

### BM32

No terminal, no `worktree.setup` or `worktree.teardown` command from `paseo.json` and no port script starts in the
daemon without a plugin's wrap: the patched Paseo refuses each (an empty wrap too), whatever the reason no plugin gave one (no plugin
loaded, a hook that answers without a wrap). That holds for a terminal of the app, a script, `worktree.terminals` and a
teardown run without any hook (`prepareAndTryPluginWorktreeRemove`). A refused setup fails the worktree's setup with the
reason, a refused teardown keeps the worktree's folder on archive. Behind a wrap each starts behind it, as before. The
patch writes nothing when a second worker terminal manager or a third run of a worktree command stands in the package's
code, when anything changes in how setup and teardown run a command (from the loop's head through the start), in the
function that starts it (`execLifecycleCommand`) or in the one that puts it behind the wrap, or when Paseo's
`utils/worktree.js` takes what these start with from another module, names it a second time, or names `execCommand` or
`child_process` at all (`LIFECYCLE_RUN`). The starter and `setup.sh on` check who may change every file and folder of `@getpaseo/server` and
`@getpaseo/plugin`, not only those the patch changes (an unpatched file the patched code imports could undo it), and the
folders above them, as the allocator's (BM14). The patch writes the allocator last, and its one added line carries a
digest of every edit and rule, so its sha256 stands for the whole patch: a Paseo patched halfway, or by another version
of the patch, does not start.

**Test:**

- "box mode project code: without a plugin, a new worktree's worktree.setup is refused, the app shows why, and the
  command never runs", "box mode project code: without a plugin, a terminal, a script, a new worktree's
  worktree.terminals and its worktree.teardown are refused, and nothing runs" in `test/box-mode/project-code.test.ts`
- "apply-patch: patched, a terminal no plugin gave a wrap for is refused, and one with a wrap starts behind it",
  "apply-patch: patched, worktree setup and teardown run no paseo.json command without a plugin's wrap, with one they
  do", "apply-patch: a second worker terminal manager or another run of a lifecycle command refuses the patch, nothing
  written", "apply-patch: a Paseo that changes how a worktree command starts is a misfit, nothing written",
  "apply-patch: a patch that only allows a name more often gives the allocator another sha256", "apply-patch: a Paseo
  patched already, or one whose anchors do not fit, is refused, nothing written",
  "apply-patch: a write that fails leaves the allocator unpatched, so the starter does not take a half-patched Paseo",
  "apply-patch: the hook call takes only appended names, and the wrap itself must stand as it is, else nothing
  written", "apply-patch: it fits a terminal hook with or without the caller handed to the hook (0.21.6 had none)",
  "apply-patch: it fits a Paseo that names the worker manager before the hook goes around it, and only while nothing
  else uses that name",
  "apply-patch: patched, the port script runs only behind a plugin's wrap, never without one, and its port comes back"
  in `test/box-mode-apply-patch.test.ts`
- "starter: a patched Paseo where others may change the patched terminal hook refuses the start, as Paseo's update
  would undo the patch, nothing started" (also the patched worktree commands' folder) in
  `test/box-mode-starter.test.ts`

### BM33

Box mode runs only Claude and Codex. Its setup (`setup.sh` by hand and from the app, which passes `--provider claude
--provider codex`) turns every other provider off in `PASEO_HOME/config.json` (`agents.providers.<id>.enabled` false,
the rest of an entry kept while Paseo still takes it as it stands, else only the switch): each Paseo brings itself
(`PASEO_PROVIDERS` in `box-mode/providers.mjs`: its manifest's and its built-in plugins'), each config.json names (its
own, one that extends another) and one of claude and codex `--provider` leaves out; a `--provider` other than claude
and codex stops it with one sentence before anything changes. The starter starts the daemon only while no provider
is on but claude and codex, each with the guard as its command's first word, whether config.json names a provider or
Paseo turns it on by itself (no config.json leaves them all on); otherwise it prints one sentence naming the provider
and how to turn it off, exits 78 and starts nothing. In box mode the setup checklist's line "Paseo can wrap" is red and
closes every start while Paseo lists another provider as on (also one a plugin registers, which config.json does not
name). The list of Paseo's providers is compared with the installed Paseo, and an entry counts as off only when Paseo
keeps its `enabled` (never looser than Paseo's schema).

**Test:**

- "BM33: the providers box mode knows are Paseo's: its manifest's and those its built-in plugins register", "BM33: a
  provider Paseo brings is on without an entry, and refused; one turned off passes", "BM33: claude and codex pass on
  only with the guard as their command's first word", "BM33: any other provider in config.json that is on is refused,
  its guard or not; one turned off passes", "BM33: an entry Paseo does not take as it stands keeps no enabled, so it is
  refused (Paseo's schema: test/paseo-config.test.ts)" in `test/box-mode-providers.test.ts`
- "BM33: an entry turned off counts only when Paseo takes it as it stands, so keeps its enabled: never looser than
  Paseo's schema" in `test/paseo-config.test.ts`
- "setup config: on turns off every provider but claude and codex: Paseo's own, its built-in plugins' and each in
  config.json", "setup config: --provider names which of claude and codex stay on; the other is turned off too",
  "setup config: --provider other than claude or codex is refused with its sentence, in check too, before anything
  changes" in `test/box-mode-setup-config.test.ts`
- "BM33: paseo tools: a config as box mode's setup leaves it passes", "BM33: paseo tools: a provider on that box mode
  does not run is named, also one config.json does not name" in `test/box-mode-paseo-tools.test.ts`
- "BM33: box mode: a provider on without box mode's guard starts nothing, named with how to turn it off" in
  `test/box-mode/paseo-tools.test.ts`
- "the setup's argv: --provider claude and --provider codex, the providers box mode runs, whatever else Paseo has",
  "seam 1: the button passes --provider claude and --provider codex, none of Paseo's other providers" in
  `test/box-mode-from-app.test.ts`
- "BM33: in box mode Paseo can wrap only while no provider but claude and codex is on, as the starter says" in
  `test/setup-checklist.test.ts`
- "box mode setup: on moves the daemon into box mode, off brings the old daemon back with its data" (after `on`, a
  copilot, opencode and goose put beside paseo run as no provider; opencode only for Paseo's usage source; no folder
  of the daemon's `PATH` is one the boxes' user could put a program into) in `test/box-mode/setup.test.ts`

### BM34

The plugin reads box mode once, at its start, from the daemon's environment into one value (`hostProfile` in
`server/host-profile.ts`): the host, box mode with its box homes' folder, data roots, Podman socket and folder of the
host user's copies, or box mode it refuses; each with the boxes' settings (preview base, own files, rules folder, what
box mode's setup from the app takes). Box mode is its starter's data roots or box homes' folder in the environment; a
box homes' folder that is missing, no path a box can mount, or one of, in or above the other data roots makes it box
mode the plugin refuses: it logs one sentence, writes no neutral start file, the setup checklist's box mode line is
red and names the profile's reason (two sentences: no box homes' folder, or one it cannot use), and every start in a built-in box, every creation of one and every read of the own files and
the rules per box refuses; Podman still gets the socket, so the boxes there can be listed, stopped and deleted. Box mode's starter refuses to start without `--box-homes` (exit 78, one sentence,
nothing started).

**Test:**

- "BM34: the host profile of a daemon with no variable of box mode: the host", "BM34: the host profile of a daemon
  with box mode complete", "BM34: the host profile of a daemon with box mode without the box homes' folder: refused",
  "BM34: the host profile of a daemon with a box homes' folder that is one of the other data roots: refused", "BM34: in
  box mode Podman gets the socket, HOME and TMPDIR only for CONTAINER_HOST as unix:// with an absolute path; the copies' folder
  needs a socket folder other than /", "BM34: each setting of the boxes, set or not, reads the same in the profile of
  host", "BM34: a preview base the plugin's rule does not take is named and refused, and the default stands" in
  `test/host-profile.test.ts`
- "box mode: on is green; off with all there yellow with the button; a failed setup yellow with the button again" in
  `test/setup-checklist.test.ts` (the line's two sentences, `noBoxHomes` and `badBoxHomes`)
- "BM34: box mode the plugin refuses (no box homes' folder) logs its sentence once, writes no neutral start file,
  starts nothing in a box and shows its line red" in `test/launch-wrap.test.ts`
- "starter: without --box-homes it refuses the start with its sentence, nothing started" in
  `test/box-mode-starter.test.ts`

### BM35

No file of `server/` but `server/host-profile.ts` names a variable of box mode or of the boxes' settings
(`AGENTBOX_BOX_HOMES`, the data roots, the preview base, the own files, the rules folder, box mode's setup values,
`CONTAINER_HOST`) in a string, names the constant of one, or calls a reader of them; the exceptions stand in the test
with why (the own starter passes the variables Podman gets in box mode on, the plugin builds the profile).

**Test:**

- "BM35: no file of server/ but the host profile names a variable of box mode or of the boxes' settings, the constant
  of one, or calls a reader of them", "BM35: the check finds a second reader in each shape: a call, an import under
  another name, a string, a template, a property" in `test/host-profile-source.tree.test.ts`

### BM36

A built-in box reaches none of the daemon's listeners. Its network is rootless Podman's pasta with no address mapped to
the host (`BOX_NETWORK` in `server/podman-boxes.ts`: `--map-guest-addr none`, `--map-host-loopback none`), in a network
and PID namespace of its own, and in box mode the network guard on the host (`box-mode/net-guard.sh`) drops each new
connection of the host user's processes, pasta's among them, to an address of the host other than loopback. With the
daemon listening on `0.0.0.0` and the guard on, no TCP connection from the box to loopback, `localhost`,
`host.containers.internal`, 169.254.1.2, any local IPv4 address of the host (`/proc/net/fib_trie`, also those of an
interface that is down), the box's gateway or its name servers connects, nor one to a Unix socket the daemon listens on
(named or abstract) or to the Podman socket; the box sees no process of the daemon and still reaches an address outside,
and the host user's own `paseo` still reaches the daemon. At Tailscale's service addresses, `100.100.100.100` and
`fd7a:115c:a1e0::53`, which are no local address of the host though its Tailscale answers there, the guard leaves the
host user's processes, and so a box, only DNS (TCP and UDP port 53): neither the web client nor Taildrive, for the host
user's own programs too. docs/security.md, "Box mode: the boundary between daemon and boxes", says what it covers and
what not. The guard's script keeps its unit's runtime folder and its rules where the setup checklist reads them, and
refuses without root. Its `on`, run again while the guard is on, replaces the rules in one transaction, without the
unit's stop and start, so the host is never without them; when the load fails, the old rules and their file stay and
`on` ends with an error. While the guard's unit or rules file is not there, was set up for another user than the one
whose namespace the daemon runs in, or cannot be read, every start is closed: those through Paseo's launch hooks by the
setup checklist's line *Box mode*, and every start in box mode, those without the hooks (box mode's guard
`no-host-start` and the neutral start file) among them, by the own starter, which asks the same one check
(`netGuardRuns` in `server/net-guard-reader.mjs`, whose text the starter holds as it is) before anything else, also
behind a neutral start file written before it named the guard's paths, ends 78 with one sentence naming the guard and
its command, and starts nothing. A pasta too old for the box's network ends *Create Box* and *Set Up Again* with the
fixed reason naming pasta and its least release, and the start waiting for the box, or the next one after either (also
its musl or translated "unrecognized option" message), with the same in one sentence.

**Test:**

- "BM36 box mode: a built-in box reaches none of the daemon's listeners, TCP on loopback, the host's addresses,
  host.containers.internal and its address, nor its Unix sockets, and still reaches the outside" in
  `test/box-mode/network.test.ts`; "BM36 box mode: at Tailscale's service addresses, IPv4 and IPv6, a built-in box and
  the host user reach DNS on port 53 and nothing else" there (CI's jobs `box-mode-tests-part` load the guard with sudo before it, and remove it after)
- "B29: Create Box gives the box's folders to its user once, then runs it with the fixed options, the project folder
  on itself, the home, uploads and CA read-only and a preview port on 127.0.0.1" (the argv with `BOX_NETWORK`) in
  `test/built-in-boxes.test.ts`
- "BM36 box mode: net-guard.sh on, run again while the guard is on, replaces the table in one step and neither stops
  nor starts the unit", "BM36 box mode: net-guard.sh on, run again with a load that fails, says so and leaves the old
  rules in force", "BM36 box mode: net-guard.sh on, run again when a file of it cannot be written, fails before it
  touches the rules in force" in `test/box-mode/net-guard-again.test.ts`; the job's step before the tests also turns the
  guard on over an older table, for another user and with the runtime folder gone, and starts the unit as a boot does
- "B105: net-guard.sh keeps its unit's runtime folder and its rules where the setup checklist reads them", "B105:
  net-guard.sh on and off refuse without root, with one sentence and 78, and a wrong call says how to call it" in
  `test/net-guard.test.ts`
- "B105 box mode with the plugin: the setup checklist's box mode line knows the network guard on, read by
  the real daemon from the guard's folder and rules, and says the host's
  files are old without setup.sh's note of their version (B171)" in `test/box-mode/plugin.test.ts`
- "B105: setup on ends with the one root step left, the network guard, while its unit is not active" in
  `test/box-mode-setup.test.ts`
- "B105: a box run that pasta refuses as too old ends the job failed with the fixed reason naming pasta and its least
  release, and the creation mark says so to the starters" in `test/built-in-boxes-ports.test.ts`; "B105: a creation that
  pasta refused as too old refuses the start with the sentence naming pasta and its least release" in
  `test/own-starter.test.ts`
- "B129: pasta too old is read from each way it says so: the new release's remap refusal, and the option it does not
  know in glibc's, musl's or a translated getopt message; no other pasta error" in `test/built-in-boxes-ports.test.ts`
- "B129: a start without the hook in box mode runs only while the network guard covers the host user: missing, for
  another uid or unreadable, it starts nothing" and "B129: the own starter holds server/net-guard-reader.mjs as it is:
  NET_GUARD_READER_SOURCE is that file's text, the starter text holds it once and defines none of its names again",
  "B129: in box mode a wrap without the guard's paths (a neutral start file written before them) still checks the
  guard where it lies, and without it starts nothing" in `test/own-starter.test.ts`

### BM37

No folder from `HOME` or `NODE_PATH` lies in Node's module search of the daemon's processes in box mode. The daemon's
HOME is PASEO_HOME, which the boxes' user can write, and at its start Node adds `$HOME/.node_modules`, `$HOME/.node_libraries` and each folder of `NODE_PATH`
to the folders `require()` searches last. The starter puts `box-mode/node-paths.cjs` into the daemon's `NODE_OPTIONS`,
which Paseo hands on to its supervisor, worker and terminal worker: it builds each process's search again with neither
variable set and leaves both as they were for everything else. A Node without the builder, or a search that still names
a folder from either variable, ends the process before its program runs. A launch into a box never gets
`NODE_OPTIONS` (it has no row in `START_ENV`, invariant OS10). Paseo's CLI as the plugin starts it
gets no `NODE_OPTIONS` and in box mode `HOME=/nonexistent` (PC2), so its search holds nothing of `PASEO_HOME` either.
Nor does any of them run compiled code from `PASEO_HOME/cache/compile`, where Paseo keeps it as of
0.23.1-nightly.20261228.2 (premise `compile-cache`: `packages/server/src/server/compile-cache.ts`): the starter gives
the daemon `NODE_DISABLE_COMPILE_CACHE=1`, which its processes inherit, and so do the host user's `paseo` (BM5) and the
plugin's runs of the CLI in box mode (PC2). A `paseo` the host user starts past the wrapper is not covered; the
wrapper's refusal of `PASEO_HOST` names the variable. The
terminal worker, which Paseo copies with node-pty into `PASEO_HOME/terminal-worker/` and runs from there, runs from no
folder the boxes' user can change: the starter makes the copy as the host user with Paseo's own copy function
(`box-mode/worker-copy.mjs`) in the folder `--worker-copies` names, which it refuses unless it is the host user's and
closed to group and others, every folder above it too, outside PASEO_HOME and the data roots, and the patched Paseo
starts the worker only from there (`BOX_MODE_TERMINAL_WORKER_COPIES`), takes no entry handed to its launch and copies
nothing into `PASEO_HOME`. The starter removes old copies only when the worker records in PASEO_HOME, read as the
boxes' uid, all read, each name its copy as Paseo names one (`^[A-Za-z0-9._-]{1,64}$`, not `.` or `..`) and together
name at most 64 copies; otherwise it keeps every copy and starts the daemon all the same. Box mode's updater makes
the copy of a new Paseo right after it swaps it in.

**Test:**

- "node paths: with the preload no Node process of the daemon searches HOME or NODE_PATH, and HOME stays", "node
  paths: without the preload node finds what lies in HOME and NODE_PATH (what the preload takes away)" in
  `test/box-mode-node-paths.test.ts`
- "box mode: the daemon loads no module the boxes' user put into PASEO_HOME's .node_modules or .node_libraries" in
  `test/box-mode/node-paths.test.ts`
- "box mode: the daemon neither runs nor keeps compiled code in PASEO_HOME, where the boxes' user could change it" in
  `test/box-mode/node-paths.test.ts`
- "box mode: the terminal worker runs from a folder of the host user outside PASEO_HOME, which the boxes' user cannot
  change" in `test/box-mode/terminal-worker.test.ts`
- "starter B140: --worker-copies, a folder only the host user can change outside PASEO_HOME and the data roots,
  reaches the daemon's half" in `test/box-mode-starter.test.ts`
- "B159 box mode: without a passwd entry for the box's uid, the starter reads the worker records: the copy one names
  stays, an old one goes" in `test/box-mode/plugin.test.ts`
- "box mode B143: worker records in PASEO_HOME that name copies by names of 100 KB do not keep the daemon from
  starting" in `test/box-mode/terminal-worker.test.ts`
- "worker copy B143: records prints each name of a copy Paseo gives once, and none for a worker run from source (no
  name or an empty one, as Paseo reads it)", "worker copy B143: a record that names a copy unlike Paseo's names (too
  long, a blank, a slash, . or ..) keeps every copy: exit 3, no name", "worker copy B143: up to 64 names of copies
  come out; one more keeps every copy: exit 3, no name" in `test/box-mode-worker-copy.test.ts`
- "updater: right after the swap the new install's terminal worker is copied into the folder of copies, under flock",
  "updater: a terminal worker that cannot be copied after the swap says so in one sentence, the install swapped in, no
  stage left" in `test/box-mode-updater.test.ts`

### BM38

In box mode the daemon has the host user's Git name and e-mail as of its last start, and the plugin can read them. At
each start the starter reads `user.name` and `user.email` with the host user's HOME and
`git config --global --get` and sets them, and nothing else, in the global Git configuration of `PASEO_HOME`
(`hand_git_identity` in `box-mode/checks.sh`), with the real git and as the boxes' uid, never as the host user, so a
link the boxes' user put there leads no write of the host user's. A value that is not set, empty or holds a control
character leaves the daemon's as it is; one that cannot be read or written is one sentence without the value, and the
daemon starts. The plugin's own question for the two values (`BoxCommand.gitGlobal`) passes the git wrapper its
variables in box mode, also one the plugin refuses, and outside box mode none of them. A name or e-mail chosen in the
plugin's settings goes before these in the boxes (B29), in box mode too, and never into the daemon's own.

**Test:**

- "checks.sh B164: hand_git_identity gives the daemon's user the host user's Git name and e-mail, written as that user,
  and nothing else of either file changes", "checks.sh B164: a host value that is not set, empty or holds a control
  character leaves the daemon's as it is", "checks.sh B164: a Git identity that cannot be read or written is one
  sentence a key, without the value, and the start goes on" in `test/box-mode-checks.test.ts`
- "B164: in box mode the plugin reads the daemon user's Git identity through the real wrapper, also in box mode it
  refuses", "B164: outside box mode the Git the plugin asks gets none of the wrapper's variables" in
  `test/box-mode-git-wrapper.test.ts`
- "B164 box mode: a commit from the app has the host user's Git name and e-mail, and no other setting of theirs reaches
  the daemon", "B164 box mode: an identity in the project's own Git configuration wins", "B164 box mode: a value
  changed on the host holds after the daemon's restart, one no longer set there stays, and the daemon's other settings
  stay", "B164 box mode: a .gitconfig in PASEO_HOME that links to a file of the host user's leaves that file as it is,
  and the daemon starts" in `test/box-mode/git-identity.test.ts`
- "B164 built-in mode in box mode: a commit in a new box has the host user's Git name and e-mail; one changed on the
  host comes into the box with the daemon's restart and Set Up Again" in `test/box-mode/own-starter.test.ts`

### BM39

`setup.sh off` leaves no box of box mode, and no box home goes to another project. `on` lists all built-in
boxes, also stopped ones, before box mode starts (a list that fails ends `on`); `off`, also the way back of an `on` that
fails and got as far as that list, removes every built-in box whose container mounts a folder in the box homes' folder as
its home, and no other, before the old daemon starts. So a box the old daemon made after an `on` was cut off stays; where its home went aside with
`PASEO_HOME` (BM42), `off` names it. Without that list (box mode of
an older version) `off`, and the next `on` after an older `off`, removes only a box whose record stands in a folder `off`
moved aside and not in `PASEO_HOME`, or there marked missing (a creation its name refused); every other stays and is
named. A removal that fails is one sentence. No home is removed. After both, each box `PASEO_HOME` records without a
container is marked missing, so its next start makes it. `on` gives no home an earlier round
left in the box homes' folder to a project, but for the neutral box's, which has none: it removes the record of that
name from its `PASEO_HOME`, after the copy for `off` (one of a box made outside box mode speaks of another home), so the
plugin hands the home to none until the user says so in *Create Box* (B29), and names it with the way out. Records are read strictly (yours, no link, the
plugin's own form in `shared/box-record.ts`), and nothing in a box home is read (`box-mode/box-records.mjs`).

**Test:**

- "setup B168: off removes every box made in box mode, by the home it mounts, the neutral one and one made anew too; the boxes from
  before stay", "setup B168: an on that fails after box mode started removes the boxes made meanwhile; one that cannot
  list the boxes puts everything back", "setup B168: a box that cannot be removed, or of which Podman does not say what
  it mounts, keeps off from nothing, and off says what to do", "setup B168: without the list off removes only the boxes recorded in the folder aside alone; one recorded
  in both, in none or unreadably stays and is named", "setup B168: on after the off of an older version, which left the
  boxes, removes them, and names each box home as no project's, with the way out", "setup B168: on gives a box home an earlier box mode left to no project: not to the one it was made for, nor to one a
  box outside box mode has, nor by a record in the home; off puts PASEO_HOME back as it was", "setup B168: a box from before box mode made anew in it is marked missing after off and
  after the next on, so its next start makes it; one that is there is not", "setup B168: on makes up for an older off
  also after a start outside box mode met the names the boxes left hold" in
  `test/box-mode-setup.test.ts`
- "box mode setup B168: off and on in turn with a real Podman: off removes box mode's boxes and no other, the neutral box
  starts again on its home and a project's on its old home or an empty one, as Create Box is told, also after the off of an older version" in `test/box-mode/setup.test.ts`
- "setup B271: a box the old daemon made after on was cut off stays with its home when off runs, which removes only a box
  whose home lies in the box homes' folder, and names one whose home went aside with PASEO_HOME" in
  `test/box-mode-on-cut.test.ts`

### BM40

`setup.sh update` leaves the host at the new version whole or at the old one whole, with a daemon running, and changes
nothing in `PASEO_HOME` but the plugin's version, which Paseo itself changes. Every check comes before the first change,
while the daemon runs. The files that run as the host user come only from npm, in one exact version not older than the
one in use; nothing the boxes' user can write is run, read as a path or taken as a version, but for the version Paseo's
plugin directory offers, which must be an exact one. From the first change to the last a journal lies in
`LIB/update/changing`: a step that fails and a signal put everything back at once, a hard end the next `update` or
`off`. `LIB/box-mode` is there at every moment (folders are swapped by `mv --exchange`). A Paseo installed anew by hand, which
has lost box mode's patch, is patched again also where no newer version is there or the plugin is one `update` refuses,
and with the daemon down, which does not start with it; the plugin then stays as it is. Where the patch does not fit that
Paseo, `update` names `--version`, which a daemon that is down does not refuse. After an `off` or `on` cut off it
refuses. One of `on`, `off` and
`update` runs at a time (`box-mode/setup-update.sh`).

**Test:**

- "setup B170: update" and "setup B170: versions are compared as semver does, and only exact ones are taken" in
  `test/box-mode-update.test.ts`: the way through, each refusal, and a failure, a signal and a kill at every change
- "box mode setup B170: update brings the host's files and the plugin to a new version from npm; chat, project, setting
  and the running box stay" in `test/box-mode/setup.test.ts`

### BM41

In box mode the plugin knows when the host's files in LIB are older than itself, and the setup checklist's line *Box
mode* then says so, with the command of `setup.sh update` to copy. The version is the one `on` and `update` note in
`LIB/state/version`; the starter reads it as the host user at each start and hands it to the daemon as
`BOX_MODE_FILES_VERSION`, so nothing in `PASEO_HOME`, where the boxes' user writes, has a say. No version, or one that
is not exact, counts as older. Files as old as the plugin or newer say nothing, as `update` takes no older version. The
line is yellow then, closes no start and offers no setup, and stands behind a refused box mode and the network guard's
red; box mode's stage and its way back stay.

**Test:**

- "starter B171: the version setup.sh noted beside box mode's files reaches the daemon's half; without the note none
  does, and the start goes on" in `test/box-mode-starter.test.ts`
- "B171: in box mode the line says when the host's files are older than the plugin: by the starter's version, or
  without one; not when they are the same or newer, nor outside box mode" in `test/box-mode-from-app.test.ts`
- "B171: host files older than the plugin are yellow, close no start and offer no setup; what keeps starts closed is
  said first" in `test/setup-checklist.test.ts`
- "B171: box mode with host files older than the plugin asks for the update command to copy, and still counts as box
  mode" in `test/boxes.view.test.ts`
- "box mode setup B170: update brings the host's files and the plugin to a new version from npm; chat, project, setting
  and the running box stay" in `test/box-mode/setup.test.ts`: the plugin updated alone in the app brings the sentence,
  `update` takes it away, with the real daemon and systemd

### BM42

`setup.sh off` notes that it began (`LIB/state/halfway`, as `on` does), and until it ended `on` and `update` refuse and
name it. Cut off at any step (a signal, `kill -9`) and run again it ends as one that was not: `PASEO_HOME` holds
every file `on` copied, `PASEO_HOME` as box mode left it lies whole in one folder aside, which is noted as handed, closed
to others and named, Paseo's files are as before the patch, and nothing else lies beside `PASEO_HOME`. The copy goes to
its place by a rename alone. Where that cannot be (another mount), it is copied whole beside `PASEO_HOME` first, and
`off` refuses before it changes anything when there is no room for that.
The last whole copy in `LIB/state` is removed only by the run that put `PASEO_HOME` back from it. A run after a cut
knows `PASEO_HOME` as put back only by the folder noted (inode and birth): then it leaves it, moves what there is of the
copy to `LIB/kept` (closed to others) and names it. Any other `PASEO_HOME` goes aside and the whole copy is put in; where
that cannot be, or the copy may be in part, it refuses and removes nothing. For a power cut each note and each copy is
on the disk before the step that relies on it. A box made, or started, after the old daemon runs again is never removed
or stopped by a run after the cut.
`on` has the same order: its state and the files `off` runs are on the disk before box mode's files take their place,
Paseo's files from before the patch and the sums of the patched ones before their folder gets its name and the patch writes, the list of the boxes there are before it gets its name, and
the copy of `PASEO_HOME` before it gets the name of the whole one and before anything in `PASEO_HOME` changes.
`on` cut off at any step leaves every chat in `PASEO_HOME`, and `PASEO_HOME` as it was there or as a whole copy in
`LIB/state/home`. Run again, `on` goes through or refuses and names `off`, and `off` puts everything back as it was: also
the old unit, running and turned on, its link and the boxes from before. The `off` it names can run: what an earlier `off`
left in `LIB/box-mode` goes before `on` writes its state, and `on` refuses to run from there. Each of Paseo's files is as
it was or patched at any moment, so `off` tells by the sums a Paseo installed or updated since, also after a cut in the
patch: one that is not patched keeps its files, and with one patched for box mode `off` refuses and says so. While the
network guard is on, `off` keeps its script in `LIB`, or puts it back before it removes `LIB/state`.
A file `on` tells one mount from two by, left by a cut in its checks, goes with the next `on` in the same folders: only an
empty file of yours with the name `on` gives it.
*Rest window:* at its end `off` renames `LIB/state` away and removes it with box mode's files; cut off there, everything
is back, and files of box mode may stay in `LIB`, which the next `on` removes. `on` cut off while it replaces
`LIB/box-mode` leaves the network guard without its script until `on` or `off` runs again. A real power cut is not tested, only the order of the calls.
*Limits (the data stays whole in one of the folders):* a disk not connected whose empty mount point is the folder
`PASEO_HOME` lies in is not noticed, and the copy goes there; an old daemon started by hand after a cut that came before
`PASEO_HOME` went aside is not stopped; who moves `LIB/state/home.went` away without connecting the disk, as the refusal
offers, ends without a `PASEO_HOME`.

**Test:**

- "apply-patch: --backup has its folder under its name only once each file in it and the sums of the patched ones are on the disk, and that before the first of Paseo's is written, each in one step" in
  `test/box-mode-apply-patch.test.ts`
- "setup B189: on has what off puts PASEO_HOME back from on the disk before it changes PASEO_HOME", "setup B189: off cut
  off at any step and run again puts PASEO_HOME back whole and names the folder aside, with it on …
  file system", "setup B189: off without the room for the copy beside PASEO_HOME refuses, naming both sizes, and changes
  nothing", "setup B189: off has its note that the boxes of box mode are gone on the disk before the old daemon runs, so a
  box made from then on is never taken for one of them", "setup B189: a box made after off was cut off at its end stays, also when off runs again or an on after it
  fails", "setup B189: off run again whose copy beside PASEO_HOME is gone puts the whole one back, and
  a PASEO_HOME made since aside", "setup B189: off run again removes no copy in LIB it did not put back itself, and
  refuses while PASEO_HOME is not the one put back",
  "setup B189: off run again once the old daemon runs stops none of its boxes" in `test/box-mode-off-cut.test.ts`
- "setup B264: after on was cut off at any step, on run again goes through or names off, and off puts everything back as
  it was, with no chat, setting or box from before lost", "setup B264: on killed at a step leaves what was kept of that
  moment", "setup B264: box mode's files an off cut off at its end left never stand for those of an on cut off after it:
  the off it names runs", "setup B264: the network guard's script on cut off had removed is back before off forgets box
  mode", "setup B264: a Paseo installed by hand after on was cut off in the patch keeps its files when off runs", "setup
  B271: the files on tells one mount from two by are gone after the next on, also those of one cut off, and nothing else
  goes with them" in
  `test/box-mode-on-cut.test.ts`
- "setup: after an off that was cut off, on and update name the way out, and off ends it" in
  `test/box-mode-way-back.test.ts`

### BM43

Paseo's Git reads and writes only the repository of the folder it runs in: no other project, no box home, and of
`PASEO_HOME` only the Git settings. The repository follows from the folder: the nearest `.git` at or above it, and a
`.git` file only when the git folder it names names the folder back. A `.git`, `core.worktree`, `commondir` or
`objects/info/alternates` a box sets up to lead elsewhere makes status, commit, stash, diff and the worktree
actions fail visibly, and the other folder stays as it was. The wrapper has git itself read the two settings of a
repository that count, `core.bare` and `core.worktree`, as only git reads a config as git does. A worktree, a submodule,
a bare repository and a folder below the repository work as before. Before Paseo removes a worktree it counts the
unpushed commits of each submodule in the submodule's git folder, also where the submodule's own folder is gone.
A worktree that lies in another repository, or whose folder is written in a way that could be read as another (relative,
with `..`, through a link, with blanks or a line break at its ends or in it), never reaches Paseo, nor does a folder that
is there and belongs to no repository, such as `PASEO_HOME`; the others do. An answer over 1 MiB is refused, as Paseo cuts
a long one, maybe in the middle of a path.
Paseo's own look at a `.git`, without git, takes only a git folder in the checkout or one that names the checkout back
(`box-mode/apply-patch.mjs`), so Paseo writes no `paseo/worktree.json` into another project's git folder.
*Limits:* a repository at the data root itself covers the projects without a `.git` of their own, as Git defines it. A
`commondir`, or the `core.worktree` of a bare repository, written after the wrapper's look and before git's is followed;
Landlock keeps git from that project's files then, but not from seeing whether one of a given name is there. What
Landlock does let git read beside the repository (the system's settings and data, the daemon's Git settings) reaches no bare
repository that way, as there only commands run that take no file's content from a folder; a config that is no plain file
is refused. That a
link put there after the look leads nowhere rests on the starter's `nosymfollow` mounts of the data roots (BM18).

**Test:**

- "BM43: git reads and writes the repository of the folder it runs in and nothing else of the data roots, and of the
  daemon's home only the Git settings", "BM43: a worktree, a submodule, a bare repository and a repository above the
  folder work, each with its own folders", "BM43: no git command of the app leaves the project a box set up to lead it
  elsewhere: commit, stash and status fail, and the other folder stays as it was", "BM43: in a bare repository no command
  runs that reads or writes a folder's files, so a core.worktree set after the wrapper's look puts no foreign file into
  it", "BM43: a git folder a box shapes like
  a worktree's, a submodule's or a repository's opens no folder above it", "BM43: a worktree a box lists in its
  repository never names another repository's folder to Paseo, and none is removed or made there", "BM43: Paseo counts the
  unpushed commits of a worktree's submodules, also of one whose folder is gone, before it removes the worktree" in
  `test/box-mode-git-own-repository.test.ts`: the real git, with a stand-in for `setpriv` whose rules are looked at
- "apply-patch: patched, Paseo takes only a git folder that belongs to the checkout naming it, and writes nothing of its
  own into another project's" in `test/box-mode-apply-patch.test.ts`
- "git wrapper: git runs only under setpriv, with execute, read and write fixed, hooks and signing off and no transport" in
  `test/box-mode-git-wrapper.test.ts`
- "box mode git: BM43 a repository a box leads into PASEO_HOME, a box home or another project commits, stashes and shows
  nothing of it" in `test/box-mode/git.test.ts`: the real daemon under a real Landlock

### BM44

The *Box mode* screen leads through box mode's setup and back out of it (`client/box-mode-view.ts`).
Each reason of the check *Box mode* has one place there (`GUIDE_PLACES`, a table the type checker keeps complete): a step,
or what stands instead of the steps. The steps before it count as done, those after it wait, and one button is the main one.
Where the user stands is read each time from the checks and from what the daemon names (`agentbox.setup.box-mode.place`)
and kept nowhere, so a cut, a restart or another device changes nothing. What can't be read is said, never taken for a step.
The app runs only the setup itself, by its rule (BM29). Every other command is copied: none with `sudo`, and none that
changes an owner, is run by the plugin.
In box mode, where the daemon runs as the boxes' user, each command shown is a fixed text, and the daemon names nothing.
Outside it a command holds folders and the service's name only as `box-mode/setup.sh` takes them: characters that need no
quotes, no `.` or `..` (`plainFolder`, `SERVICE_NAME`); its maker throws for any other.
What is typed is neither sent nor saved: the folders come from the environment of Paseo's service alone, as before.
The home folder, one above it, a hidden folder in it and Paseo's own never get a command that gives them away, also when
the service names them, nor does a folder of another user or behind a link. The two commands that name or give folders look
again on the computer itself before they do anything (`CHECK`), as only there a second path to the home shows (a link, a
bind mount).
A folder counts as given only when `box-mode/setup.sh` would take it: by its owner in the user's namespace
(`folderInNamespace`), not by another uid alone. One that can't be told is said, and no setup is offered.
The command that hands over gives each file with another hard link a copy of its own first, under a name nobody could have
known (`mktemp`), from the file's own folder and following no link, so none an agent left or puts there meanwhile leads the
copy into another file; cut off, it goes on when it is run again.
The way back offers only `setup.sh off` while box mode's setup is there: the guard's end removes the files `off` needs. What
is left after it follows, each while it is there, and the service's lines only once no folder they name is the boxes' any
more; new folders that leave out a given one get no command.

**Test:**

- "BM44: every reason of the box mode line has one place in the guide, with those before it done and those after it
  waiting", "BM44: the setup itself is offered exactly while the daemon offers it, and not while it runs", "BM44: each
  step has its command, and without what the daemon must name there is none", "BM44: folders in the service that are
  never a box's get no command, and the step says which", "BM44: a folder of another user or behind a link gets no
  command, and the step says which", "BM44: a project itself, or folders that leave out one the boxes have, get no
  command", "BM44: what the setup itself said stands in its opened step
  alone", "BM44: a computer that can't run box mode, or a Paseo it can't be set up for, gets no step but the reason,
  with the variable it is about", "BM44: the way back offers only setup.sh off while box mode's setup is there, and
  after it what it left", "BM44: once a command was copied its step says so until the state changes", "BM44: checks or
  folders that can't be read are said, never taken for a step", "BM44: the form starts with the folders the service
  names, else those the app's projects lie in, never the home itself", "BM44: the row in the Boxes tab says how far
  the setup is", "BM44: a row's title has at most 40 characters and its quiet line at most 80, and each dialog says
  what happens in at most two sentences"
  in `test/box-mode-guide.test.ts`
- "BM44: the command that names the folders makes them, tells Paseo's config and service, and starts Paseo anew; run
  again it writes the same", "BM44: a folder that can't be made, or a config Paseo doesn't take, ends the command
  before anything is named", "BM44: handing over gives a linked file a copy of its own first, and no link left there
  leads the copy into another file", "BM44: neither command names or gives away the home, Paseo's own, a hidden folder or
  a link, whatever path leads to it", "BM44: a file an agent swaps for a link while it gets its copy leads the copy
  nowhere", "BM44: no text gets into a command but a plain path and a service's name, as
  setup.sh takes them", "BM44: the commands shown while Paseo runs in box mode are fixed words", "BM44: the home
  folder, one above it, a hidden one in it and Paseo's own are never given to the boxes", "BM44: several project
  folders stay, a slash at the end is dropped, and a folder in another is no root of its own"
  in `test/box-mode-commands.test.ts`
- "BM44: the command gives the folders to the boxes' user and the other gives them back, each file with a copy of its
  own where it had another link, and nothing outside changes" in `test/box-mode/hand-over.test.ts`
- "BM44: folders that are not the boxes' user's start no setup, nor one that can't be told, and a config without a
  worktrees folder is said", "BM44: what a folder is comes from the computer and the user's namespace, by the rule
  setup.sh takes a data root by", "BM44: the guide's folders and service come from the daemon's environment,
  Paseo's config and the daemon's unit, only as a command can name them, and nothing in box mode"
  in `test/box-mode-from-app.test.ts`
- "BM44: box mode's folders that are not the boxes' user's yet, or can't be told, are said before the PATH and offer no
  button"
  in `test/setup-checklist.test.ts`
- "BM44: a step of box mode's setup in the Boxes tab leads to its guide as a whole row, with no button and nothing the
  setup said; one that can't be set up here asks for nothing"
  in `test/boxes.view.test.ts`
