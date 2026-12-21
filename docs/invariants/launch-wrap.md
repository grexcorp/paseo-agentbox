# Launch wrap

Code: `server/launch-wrap.ts`, the three launch hooks in `server/plugin.ts`, the answer in `server/program-check.ts`,
the own starter of built-in mode in `server/own-starter.ts`.
Through the plugin and the fake Paseo host, with a test script as the hardened starter, in `test/launch-wrap.test.ts`;
the tab's line in `test/boxes.view.test.ts`; the own starter as a program, with a stand-in for Podman, in
`test/own-starter.test.ts`.

### LW1

With `AGENT_VAULT_BOX_STARTER` set in the daemon's environment, every start of `agent.open.before` (each reason and
purpose, also to read the history), `terminal.create.before` (each source, also without a command) and
`command.run.before` gets the wrap `[starter, "--wrap", "--"]`, the starter as the program check resolved it.
Nothing else of the request changes but the agent instructions an interactive open gets (invariant AI3): no variable name, no project, no argument of the plugin's.
The command behind the wrap may be the starter itself.
The Switchboard part runs after the vault and leaves the wrap as it is.

**Test:**

- "LW1: with a starter, every start of the three launch hooks runs as [starter, --wrap, --], and nothing else of the
  request changes", "LW1: the command behind the wrap may be the starter itself; the plugin does not refuse it", "LW1:
  the Switchboard part runs after the vault and leaves its wrap as it is" (`test/launch-wrap.test.ts`)

### LW2

A starter the program check refuses (invariant B26), a value that is no absolute path, a starter that is not there, or
any failure while the wrap is built starts nothing in any of the three hooks: the hook throws the one sentence
starting "Agent Vault:", the log gets `<hook>: box starter refused, nothing starts: <reason>`, and no session is
made.
The check is held to the hook's own bound, and the session's wait ends by the same bound; a check that does not end
in time is such a failure.
While a starter is named or in built-in mode (LW3, with Podman or without), a start that comes once the plugin's stop
has begun is refused too, never let through without its wrap.
Before any wrap, each start asks the setup checklist's lines that close starts (S5 11, `startLines` in
`server/setup-checklist.ts`): while one is red, the hook throws `SETUP_NOT_COMPLETE` ("Agent Vault: setup is not
complete. Open Setup to see what is missing."), the log gets `<hook>: setup is not complete, nothing starts: <check> (<reason>), …` (each line that
closes, or `the setup check` when it failed), and no
session is made; so too when the lines cannot be read within the hook's bound. Such a line is red while an enabled
provider of Paseo cannot take a launch wrap (with a box command too), while a provider behind a wrap gets Paseo's agent
tools (with a starter or in built-in mode), and in built-in mode while Podman is missing, not rootless or older than
4.2.0, or the image is missing and cannot be built. On a host with a starter and a box command it closes nothing.
The tab's Infisical line says it closes starts only where *Block on failure* then refuses one (a failed read of
Infisical), never for a connection that is not set up. Every hook's session is held to the hook's own bound, after the
setup check too. While the only line that closes is a provider still loading in Paseo's snapshot with the agent tools
on (`agentToolsLoading`), the start reads again every `PROVIDERS_POLL_MS` for up to `PROVIDERS_LOADING_MS` and goes on
once Paseo finds it not installed; still loading then, it is refused and the log names `agentTools
(agentToolsLoading)`. An Infisical URL the plugin refuses counts as not set up in the tab.

**Test:**

- "LW2: a starter the check refuses starts nothing in any hook: the one sentence to Paseo, the fixed reason in the
  log, no session", "LW2: an error while the wrap is built refuses the start too", "LW2: a check that does not end within the hook's bound refuses the start",
  "LW2: with a starter or in built-in mode (with Podman or without), a start that comes once the plugin's stop has
  begun is refused, never let through unwrapped", "LW2: while a provider of Paseo cannot start behind a wrap, the
  setup checklist refuses every start, with a box command too", "LW2: with a starter, the setup checklist refuses
  every start while a provider behind the wrap gets Paseo's agent tools", "LW2: with block on failure the setup tab
  says Infisical closes starts only where a start is refused: not set up lets starts through, a failed read refuses",
  "LW2: while a provider with Paseo's agent tools on is still loading, a start waits for Paseo to find it; one Paseo
  then cannot start no longer counts", "LW2: a provider with Paseo's agent tools on that is still loading after the
  wait closes the start, and the log names loading", "LW2: an Infisical URL the plugin refuses counts as not set up in
  the setup tab, so no line is green or closes for it", "LW2: a start another line closes is refused at once, without
  waiting for a provider still loading"
  (`test/launch-wrap.test.ts`)
- "the lines a start asks are the checklist's lines that close, apart from Infisical and the proxy"
  (`test/setup-checklist.test.ts`)

### LW3

Without a starter (the variable unset or empty) and without a box command, with `podman` on the daemon's PATH
(built-in mode), every start of the three hooks runs behind the own starter:
`[node, <data folder>/own-starter.mjs, --podman <podman as the program check found it>, --container agent-vault-<box>,
--state <data folder>/boxes/<box>, --workdir <the request's folder>, --env NAME…, --transcripts <folder in the box>
(outside box mode), --container-host (in box mode), --]`.
The box is the one of the project's folder (its last segment); the names are those of the
plugin's list (`WRAP_ENV`, and Git's numbered entries up to their count) present in the start's final variables,
and `TZ` and the Switchboard badge as invariant OS6 says, never a value; the starter file is written anew before each
start.
As the box has none of the daemon's own variables, the session's Git entries there are numbered from 0, never after
the daemon's `GIT_CONFIG_COUNT`.
A start without a project (no workspace, one Paseo does not know, a project Paseo does not list) runs in the neutral
box `none`, with the box home `/home/node` as its folder and no `--transcripts`.
A box that is missing (no record, or marked missing, invariant B33) gets the creation job of *Create Box* for the
project, or for `none` without a project folder; the hook returns the wrap once the job's creation mark is written, so
the own starter waits for the job (invariant OS7), and logs `<hook>: the box <box> is being created, the start waits for
it`. A creation under way is joined: two first starts make one job. A creation that failed is tried again at the next
start.
A start in a worktree runs in the box only in the worktrees folder its box mounts (the record's `worktrees`, B29;
while the box is missing or being created, the one its creation mounts, made by the start then; none when it cannot
be made), in it or a folder below it.
A start of a project whose box name is taken by a box made for (or being created for) another folder, from a folder
outside the project's folder and that worktrees folder (also with a box that mounts none), with a folder name that
is no box name or is `none`, while another job runs on the missing box, or with an account name the
account name rule refuses, starts nothing: the hook throws one of the fixed sentences of `BUILT_IN_REFUSED` and no
session is made.
With a box command nothing is wrapped. Without a starter and a box command, Podman missing from the PATH, not rootless
or older than 4.2.0 closes every start through the setup checklist (LW2). With a starter and a box command the
checklist closes nothing, without Podman too, and the tab's checklist (`agent-vault.setup`) has no Podman, image or Git
line; in built-in mode it has them, and its read of Podman only asks (`info`, `image exists`). The tab's starter line in
built-in mode: invariant LW4.

**Test:**

- "LW3: without a starter and a box command, and without Podman on the PATH, the setup checklist refuses every start;
  with a box command nothing is wrapped; the tab shows no starter line", "LW3: on a host with a starter and a box
  command the setup checklist closes nothing, without Podman too", "LW3: in built-in mode every start with a project runs behind the own starter in the
  project's box, the variables by name only", "LW3: in built-in mode a start without a project goes into the neutral
  box, in its home, and its first start creates it without a project folder", "LW3: in built-in mode the first starts
  of a project without its box start one creation job and wait for it; a creation that failed is tried again at the
  next start", "LW3: in built-in mode a project whose box name another project folder's box has starts nothing: one
  sentence, no session", "LW3: in built-in mode a project folder named like the neutral box starts nothing", "LW3: in built-in mode a start outside its project's
  folder, or with an account name the rule refuses, starts nothing", "LW3: in built-in mode a start in a worktree runs
  in the box only in the worktrees folder its box mounts, never in another one or above it, nor with a box that mounts
  none", "LW3: in built-in mode a worktree start while its box is missing takes the worktrees folder its creation
  mounts, and no other", "LW3: in built-in mode a worktree start while its box is missing starts nothing when the
  worktrees folder cannot be made", "LW3: in built-in mode a start in a worktree links the history of its working folder
  into the box's home and opens that transcripts folder for reading", "LW3: with a box command built-in mode wraps nothing;
  without Podman on the PATH, or with a Podman that runs as root or is older than 4.2.0, the setup checklist refuses
  starts", "LW3: in built-in mode Git's entries are numbered from 0, as the box does not have
  the daemon's own", "LW3: on a host with a starter and a box command the setup tab closes nothing and shows no
  Podman, image or Git line", "LW3: in built-in mode the setup tab shows the Podman, image and Git lines, only reads
  Podman, and its report names no path or host", "LW3: in built-in mode the setup tab reads Podman and the image anew
  at each read, so a build that ended shows at once" (`test/launch-wrap.test.ts`)

### LW4

The tab says hardened only when the starter passed the check and every part the check judged belongs to root (the
answer of invariant B26), every interpreter its `#!` line leads to (and theirs in turn, as deep as Linux follows)
passes the same check with every part root's, and the daemon does not run as root.
Judged in a user namespace (box mode, B26), the check inside never finds a part root's, so there the tab says hardened
only when the daemon's environment names, as `AGENT_VAULT_BOX_STARTER_HARDENED`, the same file the check inside
resolved the starter to: box mode's starter sets it only for a starter it found hardened by this same rule outside the
namespace, as the host user (BM15). Without a namespace that variable counts for nothing.
Otherwise a starter that passed the check shows the Stage 1 boundary; a refused one shows the refusal in the danger
tone. Built-in mode shows the Stage 1 boundary too, its own starter belongs to the daemon's user as the plugin does,
but only with the box list: with a Podman the check refuses, the setup checklist refuses every start (LW2) and the tab
shows no starter line.

**Test:**

- "LW4: a starter that passed the check with a part of the daemon's user shows the Stage 1 boundary, not hardened",
  "LW4: the host mode from the variable and the check's answer: hardened only when every part is root's, built-in mode
  at the Stage 1 boundary", "LW4: for any variable, check answer and facts, the tab says hardened exactly when the
  check passed with every part root's, the interpreters too, and the daemon is not root; in a namespace exactly when
  the check outside found the same starter hardened", "LW4: in a user namespace the starter is hardened only when the
  daemon's starter found that same file hardened outside it, never by the check inside", "LW4: a starter that is a
  script is hardened only when every interpreter its #! line leads to passes the check with every part root's", "LW4:
  in built-in mode the tab shows the Stage 1 boundary", "LW4: in built-in mode with a Podman the check refuses, the
  tab shows no starter line, as the setup checklist refuses starts" (`test/launch-wrap.test.ts`)
- "LW4: the tab's starter line: hardened or the Stage 1 boundary calm, a refused starter in the danger tone, none
  without a starter" (`test/boxes.view.test.ts`)

### LW5

With a starter named or in built-in mode, a start whose request comes with a wrap another plugin set (one that runs before the vault)
starts nothing in any of the three hooks: the hook throws the one sentence `WRAP_CONFLICT` (starting "Agent Vault:",
`server/launch-wrap.ts`), the log gets `<hook>: another plugin set a wrap, nothing starts`, no session is made, and
the workspace's project gets the sentence's reason as its last error.
A plugin that sets its wrap after the vault fails the start in Paseo; the vault does not see it, so the *Boxes* tab's
starter line says in general that such a plugin stops every open.
A plugin that sets no wrap changes nothing, before or after the vault; with a box command and no starter another
plugin's wrap goes through as it is.

**Test:**

- "LW5: a start that comes with another plugin's wrap starts nothing in any hook: the one sentence to Paseo, the
  problem under the project, no session", "LW5: another plugin that sets its wrap after the vault fails the start in
  Paseo (checked on the fake host; the vault does not see it)", "LW5: another plugin that sets no wrap changes
  nothing, before or after the vault", "LW5: with a box command and no starter the vault sets no wrap, so another
  plugin's wrap goes through as it is", "LW5: in built-in mode a start that comes with another plugin's wrap
  starts nothing either" (`test/launch-wrap.test.ts`)
- "LW5: while agents start through the box starter, the tab's line says that a plugin with its own wrapper stops every
  open" (`test/boxes.view.test.ts`)

### OS1

The own starter runs the command in the box as `podman exec -i [-t] --user=1000:1000 --workdir=<folder> --env=NAME…
<container> sh -c …`, `-t` only when its own input is a terminal, after `podman start` of the box.
Podman gets only the box command's variables (and with `--container-host`, in box mode, `CONTAINER_HOST` and the
daemon's `HOME`, `BOX_MODE_PODMAN_ENV`) and the named ones, whose values it takes from its environment; no argument
carries a value, the daemon's own variables (`HOME` outside box mode, `PASEO_HOME`) never reach Podman, and none of
them reaches the box.
The starter ends with the session's exit code.

**Test:**

- "OS1: the session runs in the box with Podman's fixed options, in the working folder, the variables by name only,
  and ends with the command's code", "OS1: in box mode Podman gets the socket and the daemon's HOME, where rootless
  Podman finds its configuration, and no other of the daemon's own", "OS1: with a terminal as its input the session
  gets `-t`"
  (`test/own-starter.test.ts`)

### OS2

The own starter holds the box shared (invariant B32): it writes `<state>/sessions/<its pid>`, holding its pid and start
time, first and then reads `<state>/job`; a job file naming a live process refuses the start with one sentence and
runs no Podman. A file names a live process only while a process with its pid and start time runs, read by the
module the plugin reads with: the starter text holds `server/lock-reader.mjs` as it is (`LOCK_READER_SOURCE`) and
defines none of its names again (class [starter-copy-of-plugin-logic](../classes/starter-copy-of-plugin-logic.md)): a
job file of a process that is gone, of a pid another process has now, or without a start time counts for nothing.
The session file stands while the session runs and is gone after any end.

**Test:**

- "OS2: a job of a live process on the box refuses the start: the one sentence, no session, no Podman", "OS2: a job
  file left by a process that is gone, or whose pid a live process of another start time has now, does not refuse the
  start", "OS2: the own starter holds server/lock-reader.mjs as it is: LOCK_READER_SOURCE is that file's text, the
  starter text holds it once and defines none of its names again", "OS2: a lock file names a live process only by the
  pid and start time of one that runs, read by the one source of plugin and starter", "OS2: the session file stands
  while the session runs" (`test/own-starter.test.ts`)

### OS3

A box that does not start (Podman's `start` fails, also for a missing image) starts nothing: one sentence, no exec.
Arguments the starter does not take (a missing part, a relative path, a variable name that is no name, an unknown
option, no command) start nothing (exit 2).

**Test:**

- "OS3: a box that does not start (or whose image is missing) starts nothing: the one sentence", "OS3: arguments it
  does not take start nothing" (`test/own-starter.test.ts`)

### OS4

The own starter stays the parent and ends the session in the box on any end of its own: on SIGTERM, SIGINT or SIGHUP,
and once its parent is gone, it sends TERM to the session's process group in the box (`podman exec` of a kill, the
session's pid noted by the shell in the box), KILL after a grace.
An end it cannot handle (SIGKILL) its watcher handles: a shell in a session of its own that the starter starts with the
session, reading a pipe only the starter holds. When the starter's process ends and its session file still names it,
the watcher ends the session in the box the same way (its TERM waits up to the grace for the shell in the box to note
its pid) and then removes the file, only while it still names the starter.

**Test:**

- "OS4: SIGTERM to the starter ends the session in the box, and the starter with it", "OS4: a starter whose parent is
  gone ends the session in the box", "OS4: a starter killed with SIGKILL leaves no session running in the box: its
  watcher ends it and removes the session file", "OS4: a starter killed with SIGKILL before the session in the box
  noted its pid still ends that session: its watcher waits for the pid", "OS4: the watcher of a starter killed hard
  removes only its own session file, never one a later starter of the same pid wrote" (`test/own-starter.test.ts`)

### OS5

Outside box mode, while the session runs, the own starter opens new transcripts in the box for reading: `find -P` on
the transcripts folder of the start's working folder in the box (the project folder's; in a worktree the working
folder's, once Claude makes it), the folder itself included, `chmod o+rX` on what others cannot read (folders they
cannot enter), run in the box as its user, never from the host.

**Test:**

- "OS5: outside box mode the starter opens the transcripts folder and new transcripts in the box for reading while the
  session runs" (`test/own-starter.test.ts`)

### OS6

The variables a start in a built-in box gets by name are those of the plugin's one list present in its final
variables, `TZ` and the Switchboard badge (`SWITCHBOARD_BADGE`), and Git's numbered entries up to
`GIT_CONFIG_COUNT`; none of the daemon's own (`PATH`, `HOME`, `PASEO_HOME`, `LANG`, `CONTAINER_HOST`) is on the list.
`TZ` and the badge are named whatever the request's variables hold: their values reach the starter only after the
wrap is made (`TZ` from the daemon's environment, the badge from the Switchboard part's handler after the vault's, and
Paseo lets no later handler change a wrap).
The badge is named only while the daemon's environment holds none, so a box never gets the daemon's.
The starter passes a named variable only when its own environment holds it, and a named `TZ` it lacks as the host's
zone (Node's, from `/etc/localtime`).
An account name the account name rule refuses fails the open.

**Test:**

- "OS6: the variables passed by name: the plugin's list only, present ones only, Git's entries up to their count, the
  account name only checked", "OS6: TZ is named in every wrap, and the Switchboard badge too unless the daemon's
  environment holds one: their values come later", "OS6: the starter passes a named variable only when its own
  environment holds it; the badge reaches the box when set, TZ always: its own, or else the host's zone"
  (`test/own-starter.test.ts`), "LW3: in built-in mode an agent's wrap names the Switchboard badge its part adds after
  the vault, and the daemon's TZ", "LW3: in built-in mode a badge in the daemon's environment is named in no wrap, so
  it reaches no box" (`test/launch-wrap.test.ts`)

### OS7

While the box is being created (`<state>/creating` names a live process by pid and start time, invariant B33), the own
starter holds the box shared, says once on its error output that the box is being created
(`OWN_STARTER_SENTENCES.creating`), runs no Podman and waits; once the mark is gone it goes in as usual. A mark of
`missing` (the creation failed), of a process that is gone, of a pid another process has now, one without a start time,
or one it cannot read, refuses the start with one sentence and runs nothing in the box; the plugin reads each such mark
as `missing`. The wait has a fixed limit, `CREATE_WAIT_MS` (the creation job's limit and one minute), from its own start
and from the mark's: past it the start is refused. A signal or a lost parent while it waits ends it without a session.

**Test:**

- "OS7: while the box is being created, two starters each say so once, wait for the job and run nothing; once it ends
  done both go in", "OS7: a creation that fails while starters wait refuses both: the one sentence, nothing run in the
  box", "OS7: a creation that failed before, or whose job is gone or its pid used
  again, refuses the start at once; the plugin reads each such mark as missing", "OS7: the wait has a
  fixed limit: a job that runs past it refuses the start", "OS7: a starter that waits for the box and loses its parent,
  or gets a signal, ends without a session" (`test/own-starter.test.ts`)
