# Launch wrap

Code: `server/launches.ts` (each start of the three launch hooks, which `server/plugin.ts` only registers), the setup
checklist's gate in `server/setup-checklist.ts`, the answer in `server/program-check.ts`, the own starter of built-in
mode in `server/own-starter.ts`.
Through the start module with the fake Paseo host's calls, the real setup checklist and the Podman stand-in, in
`test/launch-wrap.test.ts` (through the plugin only where a test shows the plugin's own part: its stop, the order of
another plugin's hooks, the Switchboard badge, the neutral start file and box mode it refuses at its start, its
connection to Infisical, and the wrap conflict as the status shows it); the checklist's gate through its interface
with a stand-in for its readers in `test/setup-checklist.test.ts`; the lint rules of LW6 in
`test/launch-wrap-lint.test.ts`; the tab's line in `test/boxes.view.test.ts`; the own starter as a program, with a
stand-in for Podman, in `test/own-starter.test.ts`.

### LW2

No start goes on without a wrap: each gets the own starter's or is refused. The own starter's preparation looks for
Podman itself, so when Podman went from the daemon's PATH since the setup checklist's good answer, which may be 30 s old
(`HOST_FACTS_MS`), all three hooks and the app's git throw `BUILT_IN_REFUSED.podman`, the log gets `<hook>: nothing
starts in a built-in box: podman cannot start (ENOENT)`, and no session is made (B239).
The own starter's preparation is held to the hook's own bound: past it
nothing starts in any of the three hooks, the hook throws `the check did not end in time` and no session is made; a
preparation that fails otherwise throws a fixed sentence of `BUILT_IN_REFUSED`. The session's wait ends by the same
bound.
In built-in mode (LW3, with Podman or without), a start that comes once the plugin's stop has begun is refused too,
never let through without its wrap.
Before any wrap, each start asks the setup checklist's lines that close starts (S5 11, `SetupChecklist.gate` in
`server/setup-checklist.ts`): while one is red, the hook throws `SETUP_NOT_COMPLETE` ("Agentbox: setup is not
complete, so nothing starts. Open the Boxes tab in Agentbox's settings to see what is missing."), with the step named
where the tab shows just one that closes (`closedStartBy`, B305), or `BUILD_IMAGE_FIRST` when the image's first build alone closes (B38), the log gets `<hook>: setup is not complete, nothing starts: <check> (<reason>), …` (each line that
closes, or `the setup check` when it failed), and no
session is made; so too when the lines cannot be read within the hook's bound. Such a line is red while an enabled
provider of Paseo cannot take a launch wrap, while a provider behind a wrap gets Paseo's agent tools, and while Podman
is missing, not rootless or older than 4.2.0, or the image is missing and the user never agreed to its build (B38) or it cannot be built
(an own Containerfile that cannot be used; in box mode, where the plugin's image reads it, not before that is built, B150;
trouble with the chosen languages closes none, B53).
While no provider of Paseo is on (each turned off or its program not found), the line "Paseo can wrap" is red too
(`wrapNoProvider`) but closes nothing: no agent starts then, and terminals and commands still start behind the wrap
(B151).
The tab's Infisical line says it closes starts only where *Block on failure* then refuses one (a failed read of
Infisical), never for a connection that is not set up. Every hook's session is held to the hook's own bound, after the
setup check too. While the only line that closes is a provider still loading in Paseo's snapshot with the agent tools
on (`agentToolsLoading`), the start reads again every `PROVIDERS_POLL_MS` for up to `PROVIDERS_LOADING_MS` and goes on
once Paseo finds it not installed; still loading then, it is refused and the log names `agentTools
(agentToolsLoading)`. An Infisical URL the plugin refuses counts as not set up in the tab.
*Turn Off…* at that line turns the tools off for every agent of the host, after a confirm (`turnOffAgentTools`, B297): one
call with that one switch, and starts go on without a restart of the daemon. Only an answer of Paseo's is a refusal; any
other end (a cut connection, no answer within `AGENT_TOOLS_OFF_MS`) says that it isn't known, and the checks are read again
after each. In box mode, whose starter asks each provider's own switch, the line has no button and the call changes nothing.
A missing Podman's line names the distribution where its packages have Podman and a recent enough pasta (`podmanSource`,
`PODMAN_FROM`, B298), one fixed word by which the app makes the command to copy; every other host gets the docs.
Agent Vault is optional (B293): with nothing of it entered (`vaultUse` in `shared/settings.ts`) its two lines are yellow
and close nothing, and fine once the user pressed *Not Needed*, which holds for the whole computer (`notNeeded` in the
settings). As soon as something of it is entered, what is missing or fails is red again.
Podman's answers that did not come in time (`podman info`; in box mode the helper container that reads an own
Containerfile) are red and close every start too, with a reason of their own (`podmanLate`, B238). While that is all
that closes, also when the hook's bound ends while only Podman's answers are missing, and also beside a provider still
loading, the hook throws `PODMAN_LATE` and the log gets `<hook>: Podman did not answer in time, nothing starts: …`.
Anything known to be wrong goes before it, with the sentence above. A start never goes on with an earlier answer in
place of a late one, and a late one that closes is not kept: the next start asks anew, or joins the read still under way.

**Test:**

- "LW2: a preparation that does not end within the hook's bound refuses the start", "B239: when Podman goes from the
  PATH after a good check, no hook starts anything, no session is made, and the app's git is refused too",
  "LW2: in built-in mode (with Podman or without), a start that comes once the plugin's stop has
  begun is refused, never let through unwrapped", "LW2: while a provider of Paseo cannot start behind a wrap, the
  setup checklist refuses every start", "LW2: while Paseo finds no provider's program, terminals and commands still
  start, behind the own starter", "LW2: the setup checklist refuses
  every start while a provider behind the wrap gets Paseo's agent tools", "LW2: with block on failure the setup tab
  says Infisical closes starts only where a start is refused: not set up lets starts through, a failed read refuses",
  "LW2: an Infisical URL the plugin refuses counts as not set up in the setup tab, so no line is green or closes for
  it", "B293: Not Needed holds as soon as it is saved: the next setup answer has no Agent Vault step, and what is entered
  later counts again", "B238: while Podman does not answer in time no hook starts anything and no session is made, also after a start that
  went well" (`test/launch-wrap.test.ts`)
- "B297: a start refused for Paseo's agent tools goes on once they are turned off, without a restart, and nothing else of
  Paseo's settings changes" (`test/launch-wrap.test.ts`), "B297: turning off Paseo's agent tools sends that one switch once,
  and counts as done only when Paseo's answer has them off", "B297: only an answer of Paseo's is a refusal; a cut connection
  and no answer in time leave it open, box mode asks nothing, and no log line has Paseo's words", "B297: in box mode the
  agent tools' line says config.json, as the button of the setup would not open its starts"
  (`test/setup-checklist.test.ts`), "B297: the step of Paseo's agent tools asks before it turns them off, names every group
  of tools that goes, says under its row what came of it, and keeps the way to the docs" (`test/boxes.view.test.ts`)
- "B298: a missing Podman names the distribution whose packages have it, as only a fixed word, from the version on with a
  recent enough passt; any other line and system names none" (`test/setup-checklist.test.ts`), "B298: the Git step opens
  its dialog and says what boxes that are there need; a missing Podman copies the distribution's command, else shows how"
  (`test/boxes.view.test.ts`)
- "B305: a closed start names the Boxes tab, and the step where only one closes starts, as the tab does"
  (`test/setup-checklist.test.ts`)
- "B293: Agent Vault is optional: never touched it is yellow and closes nothing, put away it is fine; begun but not set
  up, or failing, stays red" (`test/setup-checklist.test.ts`), "B293: without Agent Vault the setup has one yellow step
  that says it is optional, opened with the button to put it away, and the Boxes row is not Not working; put away it is no
  step" (`test/boxes.view.test.ts`)
- "B238 box mode: a read of the own Containerfile that Podman did not end in time is not kept for the list"
  (`test/own-files.test.ts`)
- "B238: beside a Podman that is late the tab says that starts are closed and hides no other reason"
  (`test/boxes.view.test.ts`)
- "the lines a start asks are the checklist's lines that close, apart from Infisical and the proxy", "LW2: while a
  provider with Paseo's agent tools on is still loading, a start waits for Paseo to find it; one Paseo then cannot
  start no longer counts", "LW2: a provider with Paseo's agent tools on that is still loading after the wait closes
  the start, and the log names loading", "LW2: a start another line closes is refused at once, without waiting for a
  provider still loading", "B238: while Podman does not answer in time every start is refused, also after a good check,
  and hears that Podman isn't answering, also when the start's own time ends first; the next start asks anew", "B238: a
  late Podman beside a provider still loading says that Podman isn't answering, not that the setup is open", "B238: what
  is known to be wrong goes before a late answer, also while Podman still hangs", "B238: whatever Podman answers, a start
  goes on only with an answered podman info and an image that is there or can be built", "B238: a Podman that goes from
  the PATH while it is asked, or comes anew and is late, starts nothing", "B238: a caller with more time than a hook waits
  for a slow Podman and goes on", "B238: while podman info is late, an image
  nothing is known of is late too, never one to build; what is known of it stays", "B238: a late answer is a red line in
  the tab that closes starts", "B151: with every provider off or its program not found, Paseo can wrap is red and says what
  to install, but closes no start", "B151: a wrap missing, a provider list unread and another provider in box mode still
  close every start" (`test/setup-checklist.test.ts`)

### LW3

With `podman` on the daemon's PATH (built-in mode), every start of `agent.open.before` (each reason and purpose, also
to read the history), `terminal.create.before` (each source, also without a command) and `command.run.before` (a
worktree's setup and teardown and a service's port script, purpose `port`) runs behind the own starter:
`[node, <data folder>/own-starter.mjs, --podman <podman as the program check found it>, --container paseo-agentbox-<box>,
--state <data folder>/boxes/<box>, --workdir <the request's folder>, --env NAME…, --transcripts <folder in the box>
(outside box mode), --service-port <port> (a service of `paseo.json`, invariant OS12), --ask <data folder>/starts.sock
(an agent opened to work, invariant S13), --container-host (in box mode),
--]`.
The box is the one of the project's folder (its last segment); the names are those the one table has for this kind of
start (invariants OS6 and OS10), never a value; before each start the starter file is written anew
unless it is there with today's text, mode and owner, so a start doesn't wait for a busy disk.
As the box has none of the daemon's own variables, the session's Git entries there are numbered from 0, never after
the daemon's `GIT_CONFIG_COUNT`.
A start without a project (no workspace, one Paseo does not know, a project Paseo does not list) runs in the neutral
box `none`, with the box home `/home/node` as its folder and no `--transcripts`.
A box that is missing (no record, or marked missing, invariant B33) gets the creation job of *Create Box* for the
project, or for `none` without a project folder; the hook returns the wrap once the job's creation mark is written, so
the own starter waits for the job (invariant OS7), and logs `<hook>: the box <box> is being created, the start waits for
it`. A creation under way is joined: two first starts make one job. A creation that failed is tried again at the next
start.
Before the user agreed to the image build no box gets a creation job for an image that is missing (invariant B38).
After that only the neutral box is held back (B150): while the last image build failed and the image is not there (one that
ended as the chosen languages or the admin's Claude settings for them could not be read counts as none, B53), no start without
a project and no upkeep tick creates `none`, so none of them builds again. Such a start throws the sentence that says the
build failed and where to build the image (`BUILT_IN_REFUSED.imageFailed`), and the box's creation mark says it for the
starters of the neutral start file (OS7). The image line's button, a project's box or a new start of the plugin builds
again; once the image is there, the next start or tick creates `none`. A creation of `none` under way joins a running
build, and starts none of its own when that build has failed by then.
In box mode the plugin at its start prepares such a start without a project (creating `none` when it is missing) and
writes its wrap as the neutral start file (`NEUTRAL_START_FILE`, mode 0600), which box mode's guard runs for every
start without a hook (invariant BM12); it does so again at each upkeep tick while `none` is missing (no record, or its
creation marked missing) and not held back, or the last write failed. Outside box mode it does neither.
A start in a worktree runs in the box only in the worktrees folder its box mounts (the record's `worktrees`, B29;
while the box is missing or being created, the one its creation mounts, made by the start then; none when it cannot
be made), in it or a folder below it.
A start of a project whose box name is taken by a box made for (or being created for) another folder (its record
compared as *Create Box* compares it, links resolved, B29), of a project whose box name has only a kept home (its
record is gone, or can't be read: a sentence for each), from a folder
outside the project's folder and that worktrees folder (also with a box that mounts none), in a worktree whose
working folder Claude names as another box's project folder or whose history link points into another box's home
(B29: Paseo would read, and on a rewind write, that box's chats as this start's), with a folder name that
is no box name or is `none`, while another job runs on the missing box, or with an account name the
account name rule refuses, starts nothing: the hook throws one of the fixed sentences of `BUILT_IN_REFUSED` and no
session is made.
In box mode a `command.run.before` whose purpose the plugin does not know (Paseo may add purposes) starts nothing:
the hook throws `UNKNOWN_PURPOSE` (`server/launches.ts`), logs
`command.run.before: purpose "<purpose>" is not known, nothing starts`, and no session is made. Outside box mode such
a command is started as a setup command is.
In box mode a start in a workspace without a project (Paseo 0.22 has them, `projectId` null) starts nothing: the hook
throws `BUILT_IN_REFUSED.noProject`, logs `<hook>: nothing starts in a built-in box: workspace <id> belongs to no
project`, and no session is made; it never goes into the neutral box. Outside box mode such a start goes into the
neutral box, without a session.
Podman missing from the PATH, not rootless or older than 4.2.0 closes every start through the setup checklist (LW2).
The tab's checklist (`agentbox.setup`) always has the Podman, image and Git lines, and its read of Podman only asks
(`info` and `image exists`). The tab's starter line: invariant LW4.

**Test:**

- "LW3: in built-in mode every start with a project runs behind the own starter in the
  project's box, the variables by name only", "LW3: in built-in mode a start without a project goes into the neutral
  box, in its home, and its first start creates it without a project folder", "LW3: in built-in mode the first starts
  of a project without its box start one creation job and wait for it; a creation that failed is tried again at the
  next start", "LW3: in built-in mode a start whose
  box name has only a kept home without a record starts nothing, and the sentence says so and the way on", "LW3: in
  built-in mode a start whose box has a record that can't be read starts nothing, and no sentence says to move its home
  away", "LW3: in built-in mode a project whose box name another project folder's box has starts nothing: one
  sentence, no session", "LW3: in built-in mode a project folder named like the neutral box starts nothing", "LW3: in built-in mode a start outside its project's
  folder, or with an account name the rule refuses, starts nothing", "LW3: in built-in mode a start in a worktree runs
  in the box only in the worktrees folder its box mounts, never in another one or above it, nor with a box that mounts
  none", "LW3: in built-in mode a worktree start while its box is missing takes the worktrees folder its creation
  mounts, and no other", "LW3: in built-in mode a worktree start while its box is missing starts nothing when the
  worktrees folder cannot be made", "LW3: in built-in mode a start in a worktree links the history of its working folder
  into the box's home and opens that transcripts folder for reading", "LW3: without Podman on the PATH, or with a
  Podman that runs as root or is older than 4.2.0, the setup checklist refuses starts; without Podman the tab shows no
  starter line", "LW3: in built-in mode Git's
  entries are numbered from 0, as the box does not have the daemon's own", "LW3: in built-in mode the setup tab shows the Podman, image and Git lines, only reads
  Podman, and its report names no path or host", "LW3: in built-in mode the setup tab reads Podman and the image anew
  at each read, so a build that ended shows at once", "LW3: in box mode a command whose purpose the plugin does not
  know starts nothing and holds no session; outside box mode it goes on as a setup command", "LW3: in box mode a start
  in a workspace without a project starts nothing and holds no session; outside box mode it goes into the neutral box
  without a session", "LW3 B150: in box mode a failed
  image build is not tried again by the upkeep ticks; the neutral start file says why, and once the image is built from
  the tab the next tick creates the neutral box", "LW3 B150: after a failed image build a start without a project is refused, saying so and what to do, and builds nothing; a project's start builds again",
  "LW3: in box mode the plugin at its start writes the neutral start
  file with the neutral box's wrap and creates that box, again at an upkeep tick while it is missing; outside box mode
  neither" (`test/launch-wrap.test.ts`)
- "B29: a start takes the box whose record names its project folder through a link, and refuses a box another project
  folder of the same name has", "B29: a start in a worktree whose chat history name another box's project has starts
  nothing, and that box's history link stays; the other order refuses Create Box" (`test/box-ownership.test.ts`)
- "LW3: a file that is to be kept stays when it is as asked for, else it is written anew: another text, mode or user, a
  link, or none" (`test/data-dir.test.ts`)

### LW4

The *Boxes* tab says the Stage 1 boundary in the last row of its setup, in built-in mode, also in box mode, and in the
opened row what it means: the own starter belongs to the daemon's user as the plugin does. It says so only with the box
list: with a Podman the check refuses, the setup checklist refuses every start (LW2) and the tab says nothing of it.

**Test:**

- "LW4: in built-in mode the tab shows the Stage 1 boundary", "LW4: in built-in mode with a Podman the check refuses,
  the tab shows no starter line, as the setup checklist refuses starts" (`test/launch-wrap.test.ts`)
- "LW4: the setup's last row says the Stage 1 boundary while agents start in boxes, also in box mode, and opened what it
  means; no word of it without the starter or a box list" (`test/boxes.view.test.ts`)

### LW5

In built-in mode, a start whose request comes with a wrap another plugin set (one that runs before the vault) starts
nothing in any of the three hooks: the hook throws the one sentence `WRAP_CONFLICT` (starting "Agentbox:",
`server/launches.ts`), the log gets `<hook>: another plugin set a wrap, nothing starts`, no session is made, and the
workspace's project gets the sentence's reason as its last error. A plugin that sets its wrap after the vault fails the
start in Paseo; the vault does not see it, so the opened last row of the *Boxes* tab's setup says in general that such a
plugin stops every open. A plugin that sets no wrap changes nothing, before or after the vault.

**Test:**

- "LW5: a start that comes with another plugin's wrap starts nothing in any hook: the one sentence to Paseo, the
  problem under the project, no session", "LW5: another plugin that sets its wrap after the vault fails the start in
  Paseo (checked on the fake host; the vault does not see it)", "LW5: another plugin that sets no wrap changes
  nothing, before or after the vault" (`test/launch-wrap.test.ts`)
- "LW5: while agents start through the box starter, the opened last row says that a plugin with its own wrapper stops
  every open" (`test/boxes.view.test.ts`)

### LW6

One start sequence and one setup checklist. Only `server/launches.ts` uses the building blocks of a start: the own
starter (`OwnStarter`, whose `prepare` is the wrap of a start in a built-in box), a start's session variables
(`buildEnv`), a session manager's `acquire` and the setup checklist's `gate`; the lint rule `invariant/launch-steps`
(`lint-rules/launch-steps.mjs`) reports any other server module that imports or re-exports the first two (by name or
as a namespace) or calls the others (`x.gate()` or `x["gate"]()`). Only the own starter (`server/own-starter.ts`) makes
the wrap of a start in a built-in box (`ownStarterWrap`), and only it and the built-in boxes (`server/boxes.ts`) prepare
a start in a box (`prepareStart`); the lint rule `invariant/box-start` (`lint-rules/box-start.mjs`) reports any other
server module that imports or re-exports `ownStarterWrap`, imports the own starter as a namespace, or calls
`prepareStart`. Only `server/setup-checklist.ts` imports the checklist's readers (`server/setup-facts.ts`) and box
mode's setup (`server/box-mode-setup.ts`); the lint rule `invariant/setup-readers` (`lint-rules/setup-readers.mjs`)
reports any other, type imports too, and the judges are not exported. So a second start sequence or a second gate
outside these modules cannot be written without changing a rule. Not checked: a dynamic `import()`, and a call through
a variable or a computed key that is not a literal; none is used.

**Test:**

- "LW6: a server module other than the start module that uses a start's building blocks is reported", "LW6: a
  server module other than the own starter and the built-in boxes that wraps or prepares a start in a box is
  reported", "LW6: a server module other than the setup checklist that imports its readers is reported", "LW6: server/plugin.ts uses
  none of a start's building blocks and none of the checklist's readers" (`test/launch-wrap-lint.test.ts`)

### LW7

Outside box mode Paseo can read a Claude chat of a box once the hook of its open has answered. Paseo reads the transcript
then, as the daemon user and before it starts a process, and refuses the message when it can't; OS5's round runs only with a
session, and the last start of Claude Code may have closed the folder after it. So the open of a chat that is there
already (every `reason` but `create`) opens it with the same words as OS5 (`Boxes.openChats`): in the box as its user, never
from the host.

- **A box that stands still** is started first when the chat goes on in it, which its own starter would do a moment later: as
  the job *Start*, one for several opens at once. A chat only read (`purpose` `history`: an archived one) starts none.
- **Beside another job on the box** no start comes (`BoxActions.bringUp`): the open waits for a job that leaves the box there, such as a
  *Restart*, an update's swap or the stop of an idle box, and for a free one where as many run as may. Behind a *Stop* or a
  *Delete* under way nothing is started.
- **Twice for a chat that goes on.** The first opening, which may have to start the box, runs beside the session and the
  Claude account, so it takes no time from them. Another chat's start may close the folder again while the hook waits for
  these, so the same runs once more as the hook's last step; not after a first one that failed.
- **Time.** The hook waits for both within the budget of its session (RB2). One that fails, or takes longer
  (`OPEN_CHATS_MS`), refuses nothing and is one line in the log, with Podman's exit code or the reason of the run. Where the
  account took the rest of the budget, the first opening stands.
- **Nobody else pays for it:** not a new chat, which has no transcript yet, another provider's, a terminal, a command, nor
  any start in box mode, where Paseo is the transcripts' owner.

**Test:**

- "LW7: outside box mode the open of a Claude chat that goes on opens its transcript in the box before Paseo reads it, and
  no other project's", "LW7: a folder another chat's start closes again while the open waits for its session or its Claude
  account is open once the hook answers", "LW7: a new chat, another provider's, a terminal and a command open nothing and wait for no Podman",
  "LW7: in a stopped box the open of a chat that goes on starts the box as Start does, once for two chats at once, and
  opens the transcript; a chat only read starts none", "LW7: a box the user stops is not started behind the stop: the
  chat's open goes on and says so once; while the box is restarted it waits for that", "LW7: an opening that fails refuses
  no start, and one that hangs holds it no longer than the hook's own time; each is one line in the log", "LW7: in box
  mode, where Paseo reads the transcripts as their owner, the open of a chat that goes on opens nothing and starts no
  box", "LW7: beside another job on the box no start of it comes: one that leaves the box there is waited for, as is a
  free job; one that stops or deletes it is not" (`test/launch-wrap.test.ts`), with a real Podman OS5's

### OS1

The own starter runs the command in the box as `podman exec -i [-t] --user=1000:1000 --workdir=<folder> --env=NAME…
<container> sh -c …`, `-t` only when its own input is a terminal, after `podman start` of the box.
Podman gets only the box runner's variables (B4; and with `--container-host`, in box mode, `CONTAINER_HOST` and the
daemon's `HOME` and `TMPDIR`, `BOX_MODE_PODMAN_ENV`) and the named ones, whose values it takes from its environment; no argument
carries a value, the daemon's own variables (`HOME` outside box mode, `PASEO_HOME`) never reach Podman, and none of
them reaches the box.
The starter ends with the session's exit code, once nothing the session started runs in the box (OS4). An agent's starter
the plugin tells to end (invariant S11) ends the session as for a signal and then itself with 0.

**Test:**

- "OS1: the session runs in the box with Podman's fixed options, in the working folder, the variables by name only,
  and ends with the command's code", "OS1: in box mode Podman gets the socket, the daemon's HOME, where rootless
  Podman finds its configuration, and its TMPDIR, and no other of the daemon's own", "OS1: with a terminal as its input the session
  gets `-t`"
  (`test/own-starter.test.ts`)

### OS2

The own starter holds the box shared (invariant B32): it writes `<state>/sessions/<its pid>`, holding its pid and start
time, first and then reads `<state>/job`, and does both again when a *Delete* with data took its file away in between; a job file naming a live process refuses the start with one sentence and
runs no Podman. One that says ` swap` after it (*Set Up Again* swaps the container, B32, a *Restart*, B47, or the stop of an idle box, B48) is waited for instead: the
starter says so once on its error output, keeps its session file, runs no Podman, and goes on as usual once the job file
is gone or names no live process, at most `SWAP_WAIT_MS` (two minutes, for an agent less: S13) from its own start; past that, or when another
job holds the box then, it is refused with that sentence. A signal or a lost parent meanwhile ends it without a
session. The hook, which has 10 seconds, never waits. A file names a live process only while a process with its pid and start time runs, read by the
module the plugin reads with: the starter text holds `server/lock-reader.mjs` as it is (`LOCK_READER_SOURCE`) and
defines none of its names again (class [starter-copy-of-plugin-logic](../classes/starter-copy-of-plugin-logic.md)): a
job file of a process that is gone, of a pid another process has now, or without a start time counts for nothing.
The session file means that something of the session may still run in the box: the starter removes it only once nothing
of it does (OS4), else its watcher after its own tries. Ended before its watcher runs (a signal while the box starts), or with it, it leaves
the file, which then counts for nothing (B32).
It holds the box only while the starter lives: once the starter was killed hard or gave up on a Podman that does not
answer, a job on the box may begin while the watcher still ends the session; a swap then finds what still runs (B32).

**Test:**

- "OS2: a job of a live process on the box refuses the start: the one sentence, no session, no Podman", "OS2: a job
  file left by a process that is gone, or whose pid a live process of another start time has now, does not refuse the
  start", "OS2: while Set Up Again swaps the box a start says so once and waits with its session file there, runs
  nothing meanwhile, and goes in once the job file is gone", "OS2: a start that waits for a swap goes on by the box's
  mark when the daemon ends midway, and is refused for another job and past its limit", "OS2: a start whose session file
  a Delete with its data takes away before it reads the job file never goes in without one", "OS2: the own starter holds server/lock-reader.mjs as it is: LOCK_READER_SOURCE is that file's text, the
  starter text holds it once and defines none of its names again", "OS2: a lock file names a live process only by the
  pid and start time of one that runs, read by the one source of plugin and starter", "OS2: the session file stands
  while the session runs" (`test/own-starter.test.ts`)

### OS3

A box that does not start (Podman's `start` fails, also for a missing image) starts nothing: one sentence, no exec.
Where Podman's error says that another program holds a preview port of the box (B27's words), the sentence names that port, one of
the boxes' ranges only, and says that *Set Up Again…* gives the box another one; nothing else of that error is shown or kept.
Arguments the starter does not take (a missing part, a relative path, a variable name the table of OS10 lets into no
box, an unknown option, no command) start nothing (exit 2). A first word of the command that names box mode's guard
(`HOST_GUARD_FILE`, invariant BM12) is taken off: the box runs the rest, and the guard alone is no command. The
neutral start file (`neutralStartScript`) runs the starter with the plugin's arguments and then the command it gets,
each word as it is; through box mode's guard a start without the hook so runs in the box, never on the host.
Paseo hands over the provider's program as the absolute path it found on the host.
When that path (the first word, after the guard is taken off) is no executable file in the box, the shell of the
session there runs the program of the same name on the box's `PATH`; an absolute path the box can run, a word that is
no absolute path and every other word stay as they are.
A program the box has nowhere ends with the shell's message and exit code 127.
Known limit: in a command of its own such as `node /path/cli.js` the path is not the first word and stays a path of
the host.

**Test:**

- "B314 OS3: a box whose preview port another program holds starts nothing; the sentence names that port, one of the
  boxes', and says where the box gets another one", "OS3: a box that does not start (or whose image is missing) starts
  nothing: the one sentence", "OS3: arguments it
  does not take start nothing", "OS3: a command that starts with box mode's guard runs in the box without it; the
  guard alone starts nothing", "OS3: a command whose absolute path is no program in the box runs the program of that
  name on the box's PATH, also behind box mode's guard; one that is there runs as it is", "OS3: the neutral start
  file runs the own starter with the plugin's arguments and the command as given, each word as it is", "OS3: a start
  without the hook goes through box mode's guard and the neutral start file into the box, never on the host"
  (`test/own-starter.test.ts`)

### OS4

The own starter stays the parent and ends the session in the box, with every process the session started there, on any
end: on SIGTERM, SIGINT or SIGHUP, once its parent is gone, once Podman's client ends (which alone does not end the
session), and once the command ends by itself, as its background commands may run on.
It sends them TERM (`podman exec` of one script, which the watcher runs too) and KILL after a grace, until none is left;
only then it removes its session file and ends, with the command's code.
A process is the session's by the mark the shell in the box sets before it becomes the command (`SESSION_MARK_ENV` with
the session's random id), which all it starts inherit, whatever their process group, kernel session or parent; by the
noted pid with its start time; and, for one that changed its environment, as a child of such a process or in the kernel
session of one.
So another session of the same box is never met.
Each call of Podman has a limit, and all of the starter's end one of 30 s, well below the 90 s systemd gives a unit to
stop: when Podman does not answer, the starter ends all the same and leaves its session file to the watcher, which tries
once more.
When only a process above the starter's parent ends (the daemon above its terminal worker), the session runs on.
This holds for the commands of a worktree (setup, teardown, a port script) as for agents and terminals.
Known limit: a process that left its parent and kernel session is not found, and runs on, when its environment no longer
shows the mark: it removed it, wrote its process title over it (as some daemons do), or keeps it from being read
(`ssh-agent`).
The terminal of a service gets HUP in place of TERM: an interactive shell ignores TERM, and the service would hold its
port in the box until the KILL (invariant OS12).
Any other start with a terminal gets HUP and right after it TERM: HUP ends the shell, TERM what ignores HUP (`nohup`) or
only reads its settings again at it.
At a restart the KILL may never come, as Paseo ends the starter 2 s after its TERM and the watcher ends in its wait too:
a shell left so would keep the box in use for good.
A start without a terminal, as an agent's, gets TERM alone.
An end it cannot handle (SIGKILL) its watcher handles: a shell in a session of its own that the starter starts with the
session, reading a pipe only the starter holds; it ignores the TERM systemd sends to every process of the unit. When the starter's process ends and its session file still names it,
the watcher ends the session in the box the same way (its TERM waits up to the grace for the shell in the box to note
its pid) and then removes the file, only while it still names the starter.

**Test:**

- "OS4: SIGTERM to the starter ends the session in the box, and the starter with it", "OS4: a starter whose parent is
  gone ends the session in the box", "OS4: a starter killed with SIGKILL leaves no session running in the box: its
  watcher ends it and removes the session file", "OS4: the shell of a terminal and what ignores HUP in it end at once,
  without waiting for KILL, at SIGTERM to the starter and at its SIGKILL", "OS4: a starter killed with SIGKILL before the session in the box
  noted its pid still ends that session: its watcher waits for the pid", "OS4: the watcher of a starter killed hard
  removes only its own session file, never one a later starter of the same pid wrote", "OS4 B161: TERM to the starter,
  Podman's client and the watcher at once, as systemd ends the daemon's unit, ends a session that ignores TERM by KILL,
  and only then the starter", "OS4 B161: the end of Podman's client alone ends the session in the box", "OS4 B161:
  background commands in process groups of their own, also with their parent gone, end with the session: at a signal, and
  at its normal end, whose code stays the command's", "OS4 B161: a child in the session's own process group ends with it,
  also where the box's sh is dash", "OS4 B161: a process that cleared its environment ends with the session while its
  parent, or its kernel session, is the session's", "OS4 B161: a process that starts another and ends while the look at
  the box's processes runs does not hide it", "OS4 B161: a program whose first thread has ended while another runs on
  ends with the session", "OS4 B161: TERM to all three, then SIGKILL to the starter before the
  grace is over: the watcher ends the session and removes its file", "OS4 B161: when a process above the starter's parent
  ends (the daemon above its terminal worker), the session runs on and takes input", "OS4 B161: while Podman does not
  answer, the starter still ends, well below the 90 s systemd waits for a unit" (`test/own-starter.test.ts`)
- "OS4 B161 built-in mode in box mode: a terminal's background command in a session of its own ends with the terminal, and
  another terminal's runs on" (`test/box-mode/own-starter.test.ts`)

### OS5

Outside box mode, while the session runs, the own starter opens the chats in the box for reading, every few seconds:
`find -P` on `~/.claude/projects` (that folder itself, which Claude Code closes with mode 700 at each start of its
process since 2.1.327 or 2.1.328; never what else is in it) and on the transcripts folder of the start's working folder (the project folder's; in a worktree
the working folder's, once Claude makes it) with all in it, `chmod o+rX` on what others cannot read (folders they
cannot enter), run in the box as its user, never from the host (`openChatsWords`, server/podman-boxes.ts, also LW7's). Another
project's folder there stays as it is; its name shows, as with the mode 755 the box's creation gives `~/.claude/projects` (B29).

**Test:**

- "OS5: outside box mode the starter opens Claude's chats folder, the start's own folder in it and new transcripts in the
  box for reading while the session runs, and no other project's" (`test/own-starter.test.ts`)
- "OS5 LW7 with a real Podman: a chat whose folder Claude Code closed is readable for the daemon user again, by the round
  of a running session and by the open of a closed chat, in a running box and in a stopped one, and no other project's
  is" (`test/box-mode/closed-chats.test.ts`)

### OS6

The variables a start in a built-in box gets by name are the plugin's own present in its final variables, a service's
that its request holds (`HOST`, `PASEO_PORT`, `PASEO_URL`, `PASEO_SERVICE_<NAME>_PORT` and `_URL`, with `<NAME>` of
capitals, digits and `_`; no other start gets them, and none from the daemon's environment), `TZ`, the
Switchboard badge (`SWITCHBOARD_BADGE`) and, for an agent, the two variables beside it (`SWITCHBOARD_PROJECTS`,
`SWITCHBOARD_SCHEDULES`), what Paseo sets for its kind of start (invariant OS10), and Git's numbered
entries up to `GIT_CONFIG_COUNT`; none of the daemon's own (`PATH`, `HOME`, `PASEO_HOME`, `LANG`, `CONTAINER_HOST`) is
in the table (`START_ENV`, `server/start-env.mjs`).
`TZ`, the badge and those two are named whatever the request's variables hold: their values reach the starter only after the
wrap is made (`TZ` from the daemon's environment, the badge from the Switchboard part's handler after the vault's, and
Paseo lets no later handler change a wrap).
The badge is named only while the daemon's environment holds none, so a box never gets the daemon's, and never at a
start without a hook, where no handler sets one.
The starter passes a named variable only when its own environment holds it, and a named `TZ` it lacks as the host's
zone (Node's, from `/etc/localtime`).
For an agent it takes the plugin's own variables from the plugin's answer at each start instead, by the same table
(invariant S13).
An account name the account name rule refuses fails the open.
Claude's route and token: invariant OS8.
Beside these the session has the starter's own mark in the box, `AGENTBOX_SESSION` (invariant OS4).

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
`missing` (the creation failed; `missing: image build failed`, `missing: image build not allowed yet`, `missing: pasta too old` and `missing: preview port <port> taken` each with a sentence that
says so and what to do), of a process that is gone, of a pid another process has now, one without a start time,
or one it cannot read, refuses the start with one sentence and runs nothing in the box; the plugin reads each such mark
as `missing`. The wait has a fixed limit, `CREATE_WAIT_MS` (the creation job's limit, its image build included, and one minute), from its own start
and from the mark's: past it the start is refused. A signal or a lost parent while it waits ends it without a session.

**Test:**

- "OS7: while the box is being created, two starters each say so once, wait for the job and run nothing; once it ends
  done both go in", "OS7: a creation that fails while starters wait refuses both: the one sentence, nothing run in the
  box", "B150: a creation whose image build failed refuses the start with the sentence that says so and where to build
  it", "B314: a creation for a start that left the box its taken preview port refuses the start with the sentence that
  names it", "OS7: a creation that failed before, or whose job is gone or its pid used
  again, refuses the start at once; the plugin reads each such mark as missing", "OS7: the wait has a
  fixed limit: a job that runs past it refuses the start", "OS7: a starter that waits for the box and loses its parent,
  or gets a signal, ends without a session" (`test/own-starter.test.ts`)

### OS8

No Claude token or key but the fixed placeholder (`TOKEN_PLACEHOLDER`, the one the usage check sends) goes into a
built-in box.
An agent that gets an account there gets `ANTHROPIC_BASE_URL`, the account's gateway route (`gatewayRoute`: the check's
address without `/v1/messages`), and `ANTHROPIC_AUTH_TOKEN` with the placeholder, both or neither: neither without an
account or without a valid gateway address.
`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` in the daemon's variables or the request's never
reach the box, with an account or without (`withClaudeRoute` in `server/own-starter.ts`).
With the route goes `CLAUDE_CODE_PROMPT_CACHE_TTL`, an hour unless the request says otherwise, and never without it (C18).
Another plugin's hook may still change the values after the wrap is made: the starter drops both when the token is not
the placeholder, and an address changed alone goes in.

**Test:**

- "OS8: a Claude agent with an account in a built-in box gets its account's gateway route and the placeholder token",
  "OS8: without an account or a valid gateway address a start in a built-in box gets no route and no token", "OS8: a
  route or token to Claude in the daemon's or the request's variables reaches no built-in box, with an account or
  without" (`test/launch-wrap.test.ts`), "OS8: Claude's route and token are named only together, with an account
  and the placeholder, never another token", "OS8: the starter passes a named Claude route and token only
  while the token is the placeholder" (`test/own-starter.test.ts`)

### OS9

A running built-in box keeps its network over a restart of the daemon, and a start into a box without one is refused.
Where the daemon runs in a systemd user unit, each Podman call that may start pasta (`run` with a network, `start`:
`startsNetwork` in `server/podman-boxes.ts`) runs through `systemd-run --user --scope`, decided in `podmanScope`
(`server/podman-scope.ts`) alone: by the one runner of Podman for the box actions, by the words of the wrap for the own
starter. Without a `systemd-run` that passes the program check such a call does not run, with a fixed reason; *Create Box*,
*Set Up Again* and *Restart* end so before they change anything. Outside a
user unit and in box mode there is no scope and `systemd-run` is not looked for; in box mode the unit of the host
user's Podman service leaves pasta running (`KillMode=process`).
After `podman start` the own starter reads the box's routes. With none but the loopback's it leaves the mark
`no-network` in the box's state folder, ends with its sentence and starts no session, and never stops or restarts the
box; a look that fails refuses nothing, but an agent's start that is out of time by then ends (S13). `podman start` and
the look each have two minutes: past them Podman is told to end. An agent's start does not wait for that, as Podman heeds
no such signal while it brings a box up; any other does after `podman start`, as a terminal's end would end Podman with it
(SIGHUP), in the middle of the start. A start that got no answer to `podman start` ends with a sentence that says so. The box list shows a running box with the mark as *No network*. A start that finds
a network, *Stop*, *Start*, *Restart* and *Set Up Again* take the mark away.

**Test:**

- "B154: with the daemon in a systemd user unit, podman run and podman start of a box run in a scope of their own, no
  other step does", "B154: no scope outside a unit, systemd-run there or not, nor in box mode, where the network is the
  Podman service's", "B154: in a unit without systemd-run a box is neither made, set up again nor started, with the fixed
  reason and nothing changed; Stop still works", "B154: a user service counts whatever its name, and with a cgroup of
  its own below it", "B154: Stop, Start, Restart and Set Up Again each take the mark of a box without a network
  away"
  (`test/built-in-boxes-ports.test.ts`)
- "B154: a start in a systemd user unit gets its scope in the wrap, elsewhere none; in a unit without systemd-run it is
  refused with the sentence and nothing is created", "B154: the list names a running box the own starter found without a
  network; one that stopped is not named" (`test/boxes-interface.test.ts`)
- "B154: podman start runs through the words of the wrap, the session itself does not", "B154: a running box without a
  route starts no session: the one sentence, the mark, and nothing done to the box", "B154: a box with an IPv4 or only an
  IPv6 route starts, and the mark goes; a look that fails refuses nothing and leaves the mark", "OS9: a Podman that brings
  the box up and heeds no signal holds no agent's start past its time, and the plugin hears what it waited for; a
  terminal's waits for its end, which would else end Podman too", "OS9: a look
  at the box's network that gives no answer in its time refuses no start, a terminal's or an agent's"
  (`test/own-starter.test.ts`)
- "B154: a running box without a network says so with a bad dot, on both tabs and in the counts; once it stopped it is
  Stopped" (`test/box-state.test.ts`), "B154: a box without a network has a row notice that says to restart it, and
  Restart as its button" (`test/boxes.view.test.ts`)

### OS10

One table (`START_ENV`, `server/start-env.mjs`) says which variables a start in a built-in box gets: for each name the
kinds of start that get it (Claude Code, another provider, a terminal, a service's terminal, a command, a start without a hook), the form of
its value and the reason, also for the names left out on purpose. The plugin names them by it, and the starter, whose
text holds the file as it is, checks each name and value by it again; a name without a row starts nothing (OS3).
What Paseo and the Agent SDK set comes after the hook, so it is named whatever the request holds; a service's variables
stand in the request itself, so only those it holds are named. A value of another form
does not go in; a name without a form (a path, an id) is not named while the daemon's environment holds it. So no box
gets a value of the host but its time zone and a `COLORTERM` of exactly `truecolor` (Paseo keeps the daemon's, or sets
this same value), and none gets a token, a key or a provider's `env` from Paseo's config.
Claude's names go only to Claude Code and to a provider of Paseo's config that extends it; `PASEO_WORKSPACE_ID` only to a
start with a workspace; a start without a hook names only `TZ`.
A port script comes through the same hook as a worktree's setup, so both are one kind of start.
With the general proxy the plugin sets `NO_PROXY` and `no_proxy` to `127.0.0.1,localhost,::1` in a built-in box, never
the request's or the host's value; without it, and outside a built-in box, it sets neither.

**Test:**

- "OS10 B165: what the Agent SDK and Paseo set for Claude after the hook reaches the box, and no other kind of start",
  "OS10 B165: a value of another form does not reach the box, whoever set it", "OS10 B165: a path or an id reaches its
  kind of start, and never the daemon's own", "OS10 B165: what Paseo says of its terminal's colors
  reaches a terminal and a service, and no other kind of start", "OS10 B165: an empty TZ of the daemon, UTC to its
  programs, reaches the box as it is", "OS10 B165: no token, key or omitted name reaches the box at any kind of
  start; the starter takes no name outside the table", "OS10 B165: a start without a hook names only the time zone",
  "OS10 B165: the own starter holds server/start-env.mjs as it is, and every row says what it is for"
  (`test/own-starter.test.ts`)
- "OS10 B165: each kind of start names Paseo's variables for it: Claude's for Claude Code and a provider that extends it,
  a worktree's for its commands and terminals", "OS10 B165: with the general proxy a built-in box gets the fixed
  NO_PROXY, never the request's or the host's; without it, or outside a box, nothing changes"
  (`test/launch-wrap.test.ts`)
- "OS10 B165 built-in mode in box mode: a worktree's setup copies a file out of the source checkout in the box, and a
  terminal there knows its path" (`test/box-mode/own-starter.test.ts`, CI)

### OS11

Each variable Paseo and its Agent SDK set for a start beyond the daemon's own has a row in that table, and a value the
box gets has the row's form (premise `start-variables`). It is measured, not read from source: the real Paseo makes each
kind of start (Claude, Codex, a terminal, a service, a port script, a worktree's setup, terminal and teardown) behind a
wrap that notes its variables. A failure names the variable and the start, never the value. It runs on every pull
request with the devDependency's Paseo and every night with Paseo's newest stable release and nightly.
Known limit: a variable the SDK sets only for an option shows once Paseo uses that option; until then none is missing.

**Test:**

- "OS11 B165: each variable Paseo and its Agent SDK set for a start has a row in the table, and its value the row's
  form", "OS11 B165: the measurement sees what the table is for: Claude's file checkpoints, a worktree's paths, a port
  script's names", "OS11 B165: an invented name, and a value the form does not take, are found and named without the
  value" (`test/box-mode/start-env.test.ts`, CI)

### OS12

A service of `paseo.json` in a built-in box is reached on the host at `127.0.0.1` and the port Paseo shows for it, for as
long as its terminal lives.
A service's start is a terminal of the source `script` with a `PASEO_PORT` in its request (`isServiceStart`,
`server/start-env.mjs`).
The own starter listens there before the session starts and hands each connection to one helper in the same box
(`podman exec -i` as the box's user, `server/service-forward.mjs`), which connects to the same port on the box's own
loopback, `127.0.0.1` or else `::1`.
While the service does not listen, the connection ends and the next one tries again; a helper that ended is started again
at the next connection.
The boundary: only the port in this request's `PASEO_PORT`, which the starter compares once more, never the ports of
other services; only `127.0.0.1`; only a port of `SERVICE_PORTS`; the target is always the start's own box; at most
`SERVICE_CONNECTIONS_MAX` connections at once.
What the box sends back is not trusted: a frame that breaks the rules ends the helper's connections, and what it can make
the starter keep is bounded, for each connection and for the frames that wait for a helper that does not read; a frame
counts more than its data, so many small ones are bounded too.
A port outside the range, one that is taken and a preview port (`PREVIEW_PORTS`, `MORE_PREVIEW_PORTS`) that is not the box's own start nothing
in the box, with one sentence that names the port.
Every port of these two ranges is refused, not only those of boxes that are there: one is kept for a box also while it has no
container.
One of `OLDER_PREVIEW_PORTS` is refused only while a container of a box has it: Linux hands these out too, so Paseo may
choose one for a service without a fixed port (B205).
The port of an older box without a container is not known here, so a service may hold it when that box is made again; that
then ends with the port named (B27).
No port is shared (`SO_REUSEPORT`), taken over or replaced.
One of the box's own preview ports as the service's `port` gets no listener, as Podman publishes it: the service runs with `HOST`
as `0.0.0.0`, which that way needs.
A box without a preview (`no-preview`) gets no listener; the service gets its variables, and its terminal says that it
cannot be reached.
Both are read from the box's preview port labels once the box runs; a list that cannot be read starts nothing.
At any end of the starter, a SIGKILL too, the port is free and its connections are gone, as the kernel closes them; at a
signal or a lost parent the port is freed first, before the session is ended.
The helper ends when the starter says so, with its input, or after at most 12 s without a sign of life.
A second after the starter or the helper's connections end, a shell that reads a pipe only the starter holds ends it hard
in the box, by the pid it noted there, and Podman's exec on the host, whatever the program in the box does.
Known limits: a program in the box that puts itself in `node`'s place answers for the service and may run on in the box;
it is the box's own code either way, and reaches nothing the service could not.
Paseo's health check only connects to the port, which the starter holds, so the app shows a service as healthy also while
nothing listens in the box.

**Test:**

- "OS12 B160: a service gets its own names, by the rule and from its request alone; no other start does", "OS12 B160: a
  forwarded port is a whole number from 1024 to 65535, and the one in the service's variables", "OS12 B160: connections
  to the service's port reach the service in the box, many at once and large, each side ending on its own, through one
  helper", "OS12 B160: HTTP and a connection upgraded to WebSocket go through, both ways", "OS12 B160: while the service
  does not listen a connection ends and the port stays; once it listens the next goes through, also on ::1 alone, and
  after its helper was killed", "OS12 B160: a taken port, a preview port not the box's own and an unreadable box list
  start nothing in the box, and the other listener keeps its connections", "OS12 B205: a service the system gave a port
  of the older boxes' range starts as long as no box has it", "OS12 B160: the box's own preview port is not
  forwarded, and HOST is 0.0.0.0 there; a box without a preview gets no listener, its variables, and the sentence that
  says so", "OS12 B160: at any end of the starter the port is free, and its connections and its helper are gone; at a
  signal at once, before the session has ended", "OS12 B160: a helper that breaks the frames' rules loses its
  connections, never the port or the starter, and connections past the limit are closed", "OS12 B160: what a helper makes
  the starter keep is bounded: empty frames, many small ones for a slow client, and grants it never reads the data of end
  its connections", "OS12 B160: small pieces keep no more memory than they count: many of one
  byte for a client that does not take them, and the answers to a helper that does not read", "OS12 B160: the helper in the
  box ends when the starter says so, at its input's end, or once the
  starter is silent", "OS12 B160: no process of the forwarding stays on the host, whatever the helper does: after a broken
  frame, and after the starter's SIGKILL", "OS12 B160: the own starter
  holds server/service-forward.mjs as it is, and defines none of its names again" (`test/own-starter.test.ts`)
- "OS12 B160: a service of paseo.json gets its variables by name and its port to forward; a port outside the range starts
  nothing, and no other start gets either" (`test/launch-wrap.test.ts`)
- "OS12 B160 built-in mode in box mode: two services at once, one on HOST and one on 0.0.0.0, answer at the ports Paseo
  shows", "OS12 B160 built-in mode in box mode: a service at a portScript's port answers there", "OS12 B160 built-in mode
  in box mode: a service on HOST with the box's own preview port as its port answers there", "OS12 B160 built-in mode in
  box mode: a taken port and one below 1024 start nothing in the box, and the other listener keeps its connections",
  "OS12 B160 built-in mode in box mode: after a stop, SIGTERM or SIGKILL of the starter the port is free and no helper
  runs in the box, and the service starts again at the same port" (`test/box-mode/own-starter.test.ts`, CI)
