# Boxes

Code: `server/boxes.ts`, `shared/boxes.ts`, `shared/box-actions.ts`, `server/box-command.ts`, `server/podman-boxes.ts`, `server/built-in-boxes.ts`, `server/box-image.ts`, `server/box-image-store.ts`, `server/box-work.ts`, `shared/box-image.ts`,
`server/box-languages.ts`, `shared/box-languages.ts`, `client/box-languages-view.ts`, `client/box-languages.tsx`, `server/box-source.ts`, `server/box-actions.ts`, `server/box-updates.ts`, `shared/box-updates.ts`,
`server/box-memory.ts`, `server/box-cgroup.ts`, `shared/box-memory.ts`, `server/box-idle.ts`, `shared/box-idle.ts`, `server/program-check.ts`,
`server/box-ports.ts`, `shared/box-ports.ts`, `client/box-ports-view.ts`, `client/box-ports-read.ts`,
`server/box-programs.ts`, `shared/box-programs.ts`, `client/box-programs-view.ts`, `client/box-programs-read.ts`,
`server/box-resources.ts`, `shared/resources.ts`, `client/resources-view.ts`, `client/resources-read.ts`, `client/resources-picture.tsx`, `client/resources-screen.tsx`, `client/resources-texts.ts`, `client/use-figure.tsx`, `client/hosts.ts`, `client/host-projects.ts`

The built-in boxes have one interface, `Boxes` in `server/boxes.ts` (B36): the Boxes tab's answer, an action, the
image's build and a start's preparation. Behind it the box overview and the box actions run Podman, the built-in way
(B27), through one runner, `BoxCommand` in `server/box-command.ts`. Property tests of the box list and the
join in `test/boxes.test.ts`; the interface itself, the list, the plan builder, the actions, their jobs and the
`agentbox.boxes` and `agentbox.boxes.action` RPCs in `test/boxes-interface.test.ts`, against the Podman stand-in
`test/fixtures/podman.mjs`, which behaves by the container name it gets (a test of a deadline, a cap or a held
runner builds the internal seam whose knob it sets); what the *Boxes* tab shows and may send (`client/boxes-view.ts`) in
`test/boxes.view.test.ts`; a box's one state, its dot and word for the Boxes tab and the Connections page
(`client/box-state.ts`), in `test/box-state.test.ts`.

### B1

Reading Podman's list output (`boxListFromPodman`, B27's form) never throws; output that is not JSON or not an array
gives no list; of an array, every kept entry matches the schema (Podman's other keys dropped), a container is kept
exactly when it is a built-in box (B27) whose entry is valid and no other valid container has its name, at most the
first 1000 are kept, and kept plus skipped is the number of containers, but for a box's old container *Set Up Again*
put aside (B30), which is neither. The list stays a typed object from Podman's
JSON to the boxes answer: nothing writes it back to text in between.

**Test:**

- "B1: reading never throws, keeps exactly the built-in boxes and counts the rest as skipped"
- "B1: arbitrary output never throws; a list keeps only boxes and accounts for every entry"
- "B1: at most 1000 boxes are kept, the first ones; the rest count as skipped"
- "B1: a name two containers claim is not guessed at; extra keys are dropped"
- "B1 B30: the container Set Up Again put aside is neither a box nor counted as skipped, whatever box it is of"

### B2

A preview survives only as an `https:` address that URL parsing accepts, without user name or password, at most 2048
characters, or as a built-in box's preview: an `http:` address survives only when URL parsing writes it exactly as
`<base>:<port>/` with the preview base it is checked at (B34, `http://127.0.0.1` by default) and a port of
`PREVIEW_PORTS`, `OLDER_PREVIEW_PORTS` or `MORE_PREVIEW_PORTS` (`shared/box-record.ts`, the one home of the ranges), so no other host (`localhost`, IPv6, `127.0.0.2`),
port, path, query, fragment, user name or password gets through; another spelling of that same address (`127.1`,
`047100`, `/a/..`) is kept as that address. A kept preview is written as URL
parsing writes it; checking it again keeps it.

**Test:**

- "B2: only https previews without credentials and a built-in box's loopback preview survive"
- "B2: an http preview survives only as 127.0.0.1 on a preview port at its root, whatever host, port, path or user it
  names"
- "B2: a kept preview is an https address without credentials or a loopback preview, and checking it again keeps it"

### B3

Without `podman` on the `PATH`, with an exit other than 0, a signal, a timeout, more than 1 MiB of output, output that
is not JSON or not an array, the answer is "not available", never an error; the log gets one line with the reason (none
when `podman` is not there), for an exit other than 0 with Podman's own from its error output (LG4).
The same line comes again only once a list was read in between, or once the plugin stops.
Neither the log nor the answer holds what the list printed, and no length of the error output fails a list.

**While the plugin works on its image** (B319). Podman holds the lock of its storage while it writes or deletes a layer, and
answers nobody then: during a build, the first container of a new image and the clean-up of old ones (B28), seconds and
on a slow disk more than the 5 s of a read. When such work was under way at the start or the end of a read whose time ran
out, also that of the images, the boxes answer alone gives the last list it gave, as it was: with its `checkedAt`, the
memory read with it and `imageWork`. The jobs stand beside it as that list saw them (B19), so an action that ended since is
still under way there and its row takes no press. The last list goes with an answer that has none for another reason,
and once it is older than the 10 minutes the ended actions are told. Without a last list the answer is "not available"
with `imageWork`: still being read.
Every reader that acts (actions, updates, the idle stop, memory, snapshots) gets no list then, never the last one. The
log's line is the same.

**Test:**

- "B3: a Podman list that fails gives no box list, no error, and a log line with the reason, without the list's output"
- "B221: a list that fails says Podman's reason once, and again only after a list or for another reason; a long error
  output changes nothing"
- "boxes rpc: without Podman on the PATH, no box list and no log line"
- "B319: while the plugin builds its image, a list Podman does not give in time is the last one read, with its time and
  the word of the work; what acts gets none, and without such work it is an error", "B319: the last list stands also while
  an image's first container or the clean-up after a build holds Podman, when that ends or begins during the read, and
  when only the images are not listed in time", "B319: an action that ended after the last list was read is under way
  beside it, so a box deleted meanwhile takes no press, until a list shows what became of it", "B319: the last list goes
  once it is older than the ended actions told beside it, and with an answer that says there is no list"
  (`test/boxes-interface.test.ts`)

### B4

Podman gets exactly the arguments of B27, no shell, the folder `/`, and of the
daemon's variables only `PATH`, `LANG`, `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`, those that are set (and in
box mode B29's `CONTAINER_HOST`, `HOME` and `TMPDIR`): also not
one Node adds from the daemon's own environment (`NODE_V8_COVERAGE`, left out by `childEnv` in `server/child-run.ts`).
*Narrowed:* a daemon run under Node's permission model (`--permission`) has Node add its permission flags to the
program's `NODE_OPTIONS`, whatever the plugin hands on, so that a Node program runs under them too
(`NODE_IMPLICIT_ENV`).

**Test:**

- "B4: Podman's environment holds only the allowed variables, and only those set"
- "B220: in box mode Podman gets the daemon's TMPDIR, so its client never takes /tmp/storage-run-<uid>, which another
  user may own; outside box mode it does not" (`test/boxes-interface.test.ts`), and with a real Podman "B220 box mode
  with the plugin: the box list is read while /tmp/storage-run-<uid> belongs to another user"
  (`test/box-mode/plugin.test.ts`)
- "a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Podman"
  (`test/child-run.test.ts`)
- "B27: the list is Podman's boxes in the box list's form, with no log line"

### B5

A run answers by its deadline whatever the program does, also when something it started keeps its output open after it
ended; then the program's whole process group is killed.
The deadline is one of the plugin's lifetime (`Lifetime.deadline`), so it runs on the plugin's one clock.

**Test:**

- "B5: a program left holding the output open cannot hold up the answer, and is killed"
- "B5: a program that never ends is killed at the deadline"
- "a child that runs past its deadline ends at it, not before, on the lifetime's clock: both runners"
  (`test/child-run.test.ts`)

### B6

A project gets the box named like the last segment of its folder (trailing slashes do not matter, and are dropped at a
cost linear in the folder, `withoutTrailing`); a segment that is no box name gives `noName`; a name two projects share
gives `ambiguous` for each, never a guess; a valid name without a box gives `none`; every box is shown once, at its one
project or among the unmatched.

**Test:**

- "B6: each project gets its box by folder name; shared names are ambiguous, never guessed"
- "B6: examples of folder names"
- "B6: a folder from Paseo is read at a cost linear in it: up to 1e6 slashes"

### B7

Reads never report a run that began before they were asked for: reads asked during a run share the next one.

**Test:**

- "B7: box reads asked during a run share the next run, never one that began before they asked"

### B8

A stop of the plugin ends a run under way at once by killing its process group (the program and what it started in that
group; what left the group runs on, B23); after it, no program is started
again, also not for a read queued behind that run, and such reads answer "not available".

**Test:**

- "B8: a stop ends a Podman list under way at once"
- "B8: a stop of the plugin ends a Podman list under way"
- "B8: after a stop, a read queued behind the run under way starts no program"
- "B8: a read after a stop starts no program"

### B9

The tab offers a preview only as the address `safePreview` gives at the boxes answer's preview base (B34), also for an
answer that bypassed the schema, and opens one only through `openPreview`, which checks it again right before opening.
A button of the setup opens only a page of the plugin's own docs, through `openDocs`, which checks that too, and *Open Infisical* only the Infisical address as typed, through
`openInfisical`: one the settings would take, and none that leads each device to itself.
No client file renders markup or a web view, or opens a link any other way (`Linking.openURL`, `openExternalUrl` called
directly); the link a download goes through is B43's and names only bytes the app made.

**Test:**

- "B9: a preview shows only as an address safePreview keeps, also when the answer bypassed the schema"
- "B9: a preview opens only as the address safePreview gives, checked again right before opening"
- "B9: a button of the setup opens only a page of the plugin's docs, whatever address it is given"
- "B9: box fields are shown as plain text only, and links open only through openPreview, openDocs and openInfisical"
  (`test/client.tree.test.ts`)
- "B299: Infisical opens only at an address the settings would take, and at none that leads each device to itself"
  (`test/infisical-address.test.ts`)

### B10

Without a box overview (`available` false, or the call failed) every project's row says that its box's state is not
known, with no button and no box data, and a red step of the setup says why, also while the setup's checks are still
read or can't be: that Podman didn't answer, or, when the app's own call failed, only that the boxes couldn't be read.
The setup stands above the projects while something does not work, by the last answers that could be read
(`setupLeads` in `client/setup-view.ts`), and below them before any could be, so a read that fails moves nothing.
While the answer says that the box image is worked on (`imageWork`, B3) the box list counts as nothing wrong: the tab shows
the last boxes, or without any that they are being read, the head of its first section says *Working on the box image* and
how old the tab is (L2), and the list is read every 2 s until an answer comes without it, also after the build is done.
The setup's checks ask Podman on their own and wait at the same work: until they are read again, at most a minute, a step
can still say to build the image right after a build, or that Podman is slow to answer, and then starts are refused (LW2).
With an overview, each project shows its box or why it has none, and every box no project maps to is listed apart.
The view finds a project's box, a row's group and a row's job through a map made once per view, never by a walk over
the boxes, the groups or the jobs per row, so its work is linear in the projects, which Paseo does not cap
(`boxesForProjects` in `shared/boxes.ts`, `groupsOf` in `shared/box-groups.ts`, `boxStates` in `client/box-state.ts`,
`sectionsOf` in `client/boxes-view.ts`).

**Test:**

- "B10: without a box overview on the host: every project says that its box's state is not known, no box data at any
  project"
- "one state of the boxes on the Boxes tab: wherever a project's row says that its box's state is not known, a red step
  says why, and neither Podman nor the image counts as fine when Podman did not answer; elsewhere the setup is as the
  daemon judged it"
- "B319: while the box image is worked on the tab shows the last boxes and says so where it says how old they are; the
  list is read fast until that is over, also once the build is done", "B319: while the box image is worked on the
  head still says that something shown could not be read, or is still being read, and the time of the oldest answer
  shown", "B319: while the box image is worked on and no list
  was read before, the boxes are being read: no row says that there is none or that it can't be known, and no step says
  that Podman or the image is wrong"
- "B319: the box list is as old as Podman's answer while the box image is worked on, on every screen that shows it;
  without a list, and else, as the plugin's" (`test/read-again.test.ts`)
- "while the list loads every box is being read; a list that can't be read, or no box overview, leaves every box
  unreadable" (`test/box-state.test.ts`)
- "a box list the app itself could not read is a red step of its own with Try Again: Podman is not blamed, and what the
  daemon judged stays"
- "the setup stays where the last answers that could be read put it, before any below the projects: a read that fails
  moves nothing, also while it is made again"
- "B10: a project whose folder name is no box name, or is shared by two projects: no button, a plain hint"
- "B10: boxes no project maps to are listed apart, in the list's order, each once; none is the shared box"
- "B10: the view of the projects at the schema's limits is made within a budget per size: 1000, 3000 and 10000 projects with as
  many boxes and jobs, names and folders twice, and the groups at their caps" (`underOnLongList` in
  `test/linear-cost.ts`)

### B11

For any input, the plan builder (`boxActionPlan`) refuses or gives the request's own `action` (one of `new`, `renew`,
`stop`, `start`, `restart`, `rm`, `takeBack`) and `name` (matching the box name pattern), with `data` true only for `rm` asked with
data, `force` true only for `stop` and `restart` asked with it (B47), what becomes of a home without a record (`home`, B29) only for `new`,
and the project only for `new`, for `takeBack`, which is refused without one, and for an `rm` that takes its files back too (B52). Only a plain object's own properties count (an object with another prototype is refused,
so an inherited `data` or `force` never sets one); an input with any other key, `__proto__` too, is
refused, and so is one that throws when looked at (a revoked proxy, a proxy trap that throws).
`rm none` is always refused, with or without `data`, as is `takeBack none`, and so are `data` (true) with
any action but `rm` and `force` with any but `stop` and `restart`; any other well-formed request is accepted. The interface's action (`Boxes.act`) gives its
input to the builder as it came: it answers `invalid` for every input the builder refuses, and of the ones it takes
only for a new box for a project under the neutral box's name.

**Test:**

- "B11: a plan is the request's own action, name, data (only for rm) and force (only for stop and restart), or the
  request is refused"
- "B11: rm and takeBack of none are always refused, data with any action but rm, and force with any but stop and restart"
- "B11: examples"
- "B11: the interface refuses as invalid the inputs the plan builder refuses, and only those"

### B12

An action runs only from the builder's argv, through the built-in Podman way (B27), no shell, in `/`, with only the
variables of B4. A request the builder refuses starts no program and no job.

**Test:**

- "B12: a request the builder refuses starts nothing"
- "B27: Stop and Start run Podman on the box's container as jobs; a refusal says refused, with Podman's reason only in the log"
  (`test/boxes-interface.test.ts`, with the folder and the variables of each run)

### B13

Only `server/box-command.ts` starts Podman for the box list, the actions and the files of a box (B43; a program starts only in
`server/child-run.ts`, which only it and the runner of Paseo's CLI, which starts only `paseo` (PC7), use; held by LG3's
check of the shipped code, the one home of that rule), and only with a Podman argv (`PodmanArgv`), which is made only in
`server/podman-boxes.ts` (its type cannot be made elsewhere without a cast, and there is none); the list runs the fixed
`PODMAN_LIST_ARGV`; an action's plan is made only by `boxActionPlan`; the tab (`client/boxes-view.ts`) calls the
builder only to check its requests, and no client file touches an argv. The runner is made once, in `server/boxes.ts`.
No setting reaches the program or its arguments.

**Test:**

- "B13: one module starts Podman for the box list and the actions, with Podman argvs made next to it"
  (`test/shipped.tree.test.ts`)

### B14

An action's outcome is a kind, for every action alike: exit 0 `done`; a box in use (B32) `inUse`; any other exit
`refused`; a signal, a timeout (15 minutes for `new`, `renew` and `takeBack`, 4 for `restart`, 2 for the others, and for an `rm` that takes
the files back too then `takeBack`'s; in built-in mode *Set Up Again*
has B30's limit, and the image build *Create Box* may run first one of its own, B29) or a program that cannot start
`failed` with that fixed reason.
Output past 64 KiB is dropped, not a failure.
One log line per finished job, for a refused step with Podman's reason (LG4); neither the call's answer nor the job
holds any of Podman's output.

**Test:**

- "B14: each outcome gives its kind; neither answer nor job holds Podman's output, the log only why Podman refused"

### B15

The action call answers at once (well before a slow program ends) with `ok` or `invalid`, `noProject`, `busy`, `full`
(`stopping` comes only from the jobs asked directly, see B16).
A box has at most one job under way and at most 4 run at once: a request for a box with a job under way is `busy`, any
other past the 4 is `full`, and neither starts anything.
The boxes answer lists each job under way and each that ended within 10 minutes, until the next job for its box replaces
it; of the updates that ended only those that ended `done`, as the answer's `updates` says the rest (B40), and of the stops of idle boxes those that found a box in use not (B48).
One that ended after that answer's box list was asked for is still under way in it (B19).

**Test:**

- "B15: a second action for a box with a job under way is busy and starts nothing; past four at once, full"
- "B15: a finished job stays visible for a while, or until the next job for its box"
- "B15: the action call answers before a slow program ends; the boxes answer shows the job, then its outcome"

### B16

Once the plugin's stop has begun no action starts a program: the action call is rejected with the error "The plugin
stopped" before its handler runs (`PluginStop.host`), during the stop and after it, so the tab shows its generic refusal
with that error in the opened row (*Last error*); the jobs asked directly, once the runner has stopped, answer `stopping`.
A job under way is killed with its process group and ends `failed` with `stopped with the plugin`.

**Test:**

- "B16: once the stop has begun no action starts a program; a job under way is killed with its group"
- "B16: while the plugin's stop runs, the action call is rejected before it reaches the jobs, and the tab says it did
  not work"
- "B16: a stop of the plugin kills a job under way, and the action call starts nothing after it"

### B17

Every request the tab can send (a row's button, *Stop* and *Restart* in the opened row, the Create Box, Set Up Again,
Force Stop, Force Restart, Take Project Back and Delete dialogs), for any box list, jobs, projects and state of the tab, is
one `boxActionPlan` accepts, frozen, with exactly `action` and `name`, for the delete dialog with its option on also
`data: true`, for the dialogs of a force `force: true` (B47), for *Create Box* in a project's row also `project`, the
id of the project whose box name it is (B29), as for *Take Project Back* and for the delete dialog with its option to
take the files back too (B52), and from the dialog of a kept home also the choice made there as `home`; `data` and `force` come from nothing else.
No request removes `none`: the shared box's opened row offers no Delete, and that dialog for it does not exist.
The tab makes a box only for a project, from the project's own row; a box of another name is made by no request of it.

**Test:**

- "B17: every request the tab can send is one the daemon runs: {action, name}, rm with data only from the delete
  option, a force only from its dialog; never rm of none"
- "B17: the shared box's row never offers Delete"

### B18

The screen sends an action only through one function whose parameter is the view model's request type, which only
`client/boxes-view.ts` makes, in one function that checks each request with `boxActionPlan` (no other cast to it
anywhere); the action RPC is used only in `client/box-work.tsx`, once.
The screen hands on only the request a view-model object holds (a button's, a dialog's), and it has no select that could
send one: the tab's only selects, the boxes' settings, stand in a component of their own (`client/box-settings.tsx`) that
writes its settings document and knows no request.

**Test:**

- "B18: the screen sends an action only as a request the view model made, through one call"
  (`test/client.tree.test.ts`)

### B19

A row reads as under way (the job's word with a spinner in its line; the button that started it keeps its word and
can't be pressed, and neither can any in the opened row; no preview) from the moment its action is sent until a list
read that began after the job ended. The daemon says so, for each action and each update, however it ended: it counts the
jobs that ended, so a host's clock set back holds no row (`BoxActions.list`). A *Restart* stands in the row then, also when it was pressed in the opened one.
Only after that its outcome shows, as one fixed sentence under the row (a failure's fixed reason, and a refused job's step of Podman, only in the opened row, as *Last error*; nothing the program printed), and
a notice closed with ✕ stays closed until the box's next job.
While a job is under way in that sense or was just sent, or while an update moves by itself (B40), the list is read every
2 seconds, else every minute.
A name with several jobs shows at its row the first job the answer lists.

**Test:**

- "B19: while a job runs its row's line says so with a spinner, its button keeps its word, and nothing can be started
  there"
- "B19: a job that ends while the box list is read is under way in that answer, whatever the host's clock says; the next one
  shows its outcome" (`test/boxes-interface.test.ts`)
- "B19: a job reads as under way while its list says so; then its outcome shows, also by a host's clock set back meanwhile"
- "B19: the list is read every 2 seconds while a job is under way or was sent; else every minute"
- "B19: a finished job's outcome as one sentence under its row; the fixed reason of a failure stands in the opened row"
- "B19: a name with several jobs shows the first one the answer lists at its row, as if it were the only job of that
  name"

### B20

However many action requests come, with whatever names, the jobs kept are those under way (at most 4) and at most 50
finished ones: a finished job older than 10 minutes, then the oldest finished past 50, is dropped where a job is added
or ends, not only when the list is read; a job dropped for the cap ended before every finished one kept.

**Test:**

- "B20: however many actions come, the finished jobs kept never exceed the cap, and the oldest go first"
- "B20: a flood of actions for new names keeps at most 50 finished jobs"

### B23

The program runs in a process group of its own.
At its deadline, at the plugin's stop, when the output of a list run passes its limit, and at an
error of the run that Node reports after the start, that group is killed (SIGKILL) and the run's pipes are released,
also when a program that left the group holds them; after a normal end it is not killed, because Podman's containers and
their helpers must keep running.
What left the group is never killed by the plugin.

**Test:**

- "B23: after a normal end the program's process group is not killed; what it started there runs on"; the other half:
  "after a stop or the time limit the run's pipes are released, also when a setsid helper holds them"
  (`test/child-run.test.ts`)
- "B5: a program left holding the output open cannot hold up the answer, and is killed"
- "B5: a program that never ends is killed at the deadline"

### B24

A project's Claude card (`claudeProjectView`) and its Agent Vault services line (`vaultView`) cost work linear in the
lists they read: the Claude status's checks, models and agents, and the project's assigned, usable and dropped entries,
none of which the app's schema caps.
An account's card reads its general checks once (`accountState`) and per model only that model's checks
(`modelState` in `shared/claude-model.ts`), never the general checks again per model.

**Test:**

- "B24: the Boxes tab's Claude card and services line at the schema's limits are made in linear time: 100, 3000 and
  10000 checks, models and agents with 20 accounts and 1000 projects with their own; 1000, 10000 and 100000 services"
  (`linearOnLongList` in `test/linear-cost.ts`)

### B25

The Delete dialog (`deleteDialog`) with *Also delete the box's chats and settings* on names the box to type and labels
its field, and gives a request (`rm NAME --data`) only when what was typed equals the box name exactly: no trimming,
case counts; otherwise *Delete Box and Chats* is disabled. With the option off nothing is asked and the request stands with
nothing typed. The screen clears what was typed when the option is switched, and closing the dialog unmounts it (read
from its source, not tested, like the rest of the screen below). The guard is in the app only: the server and the argv
do not change ([Security](../security.md#box-delete)).

**Test:**

- "B25: with its option on, Delete asks for the box name and sends only for the exact name; without it, nothing to
  type"
- "B25: for any typed text, Delete gives a request with data exactly when the text is the box name"

The tab's screen (`client/boxes-screen.tsx`) and its actions (`client/box-work.tsx`) have no automated test: that it draws these views, that *Preview*
hands the preview to `openPreview` (the last test of B9) and that it sends only the view model's requests (B18)
are checked only by reading its source. That a dialog's button sends the request of the dialog shown (a change
dialog is kept as the view model made it when the value was chosen), that a select shows the value it is given,
that the screen marks an action as sent until the next read, and that it keeps refusals and closed notices, are
not tested.

### B26

Before each start of a program, `server/child-run.ts` asks `server/program-check.ts`, the one module that judges a
program's rights, and starts only the absolute path it answers: the file the program resolves to, so the start
follows no link again; no runner checks on its own. The rule: the daemon's
user ID is `process.getuid()`, and without one every program is refused. The file and every folder above it, along
the path as written (a folder that is a symlink belongs to root or the daemon's user ID too and is judged by the
folder it points to; a symlink in the last part is not followed, its owner counts) and along the path after resolving symlinks, belong to root or the daemon's user ID and are not writable by
group or others; a folder others may write passes only with the sticky bit and owned by root. The file is a regular
file. Every folder of the `PATH` the program gets is checked first, for an absolute path and a bare name alike: its
folders as written and after resolving symlinks pass the folder rule, and the entry's folder itself is writable by
neither group nor others, the sticky bit no exception (it keeps others only from removing a file, not from adding a
`node`). An entry that is not there passes only when the nearest folder above it that is there meets that stricter
rule, so nobody else can make it; a symlink on the way that points nowhere is refused with `cannot be checked
(ENOENT)`, one that points to no folder with `cannot be checked (ENOTDIR)`. An empty or relative entry anywhere is refused: the program searches the whole `PATH` itself (a script's
`#!/usr/bin/env node`, a helper that starts `podman`), so what it finds there lies in checked folders. Without a
`PATH` nothing more is checked. For a bare name, the module then looks it up on that `PATH` like execvp (the first
entry with an executable regular file of that name). A stat call that fails is a refusal with its error code; a program
that is not there is no refusal but ends as one that cannot start (`ENOENT`). A refused program never starts; a
cancel or the plugin's stop while the check runs ends the run with nothing started. The box list then
gives no list and one log line `box list: <path> <reason>`; an action fails as *could not start* with the one
log line `box action: <path> <reason>`. A reader of Git or of box mode's host programs gets
the refusal as a case of its own (`ProgramAnswer` in `server/box-command.ts`), so the setup checklist's line says it
and the log names the program, the path and why. The reasons are fixed words: "belongs to another user", "is writable by
group or others", "is not a regular file", "is not an absolute PATH entry", `cannot be checked (<code>)`, "owner
cannot be checked on this system". No path and no reason reaches an answer. The started program gets the path as
written, or for a bare name as found on the `PATH`, as its argv[0], so a program behind a link sees the name it was
started by (a script's interpreter is handed the checked file instead, by the system). Paseo's CLI goes through the
same check by its bare name (PC8).

In a user namespace (box mode, where the daemon runs as the box's uid in the host user's rootless namespace) a stat
call gives each owner as the namespace sees it, so the module reads the namespace's uid map (`/proc/self/uid_map`, and
the overflow uid in `/proc/sys/kernel/overflowuid`) and judges each owner as the host sees it. The namespace's root
(the host user who made it) takes root's place in the rule, the sticky exception included; the daemon's user ID stays
one that may own a part. An owner the map leaves out, shown as the overflow uid (root of the host, or another user of
it: the namespace cannot tell them apart), may own a part too, but only one neither group nor others may write, the
sticky bit no exception. The overflow uid counts as left out even where a range of the map covers it. Any other uid of
the map (a sub-UID of some container) is another user. Only an owner the map gives as root of the host counts as
root's. Without a namespace (the identity map, or no uid map on the system) the rule above holds unchanged; a map
that cannot be read or makes no sense refuses every program with the reason for a missing user ID.

The same module judges the files a login shell reads and runs at its start (`checkStartFile`), before the setup
checklist starts that shell (BM29), by the same owners and modes, but link by link on the whole way: every folder and
link belongs to root or the daemon's user ID, no folder is writable by group or others (root's sticky one passes, but not
as the folder the file lies in), and none is a folder boxes write (the data roots and the box homes' folder, compared by
device and inode).
A file that is not there passes when nobody else can make it; a link that leads to nothing is refused.
A dead link and a folder boxes write have reasons of their own (`START_FILE_REFUSAL`), which refuse no program.

**Test:**

- "B26: a program owned by the daemon's user or root, in folders of root or that user nobody else may write, is
  started at its path", "B26: another owner, a part group or others may write, or no regular file is refused, naming
  the part", "B26: without the daemon's user ID every program is refused", "B26: a symlink is checked along the path
  as written and along the file it points to, and the file it points to is started", "B26: a program that is not there is no refusal but a program that
  cannot start", "B26: a bare name is looked up on PATH like execvp, and every PATH folder is checked", "B26: a program named by an
  absolute path is started only when every folder of the PATH it gets is safe",
  "B26: for any owners and modes along /x/y/box, the program starts exactly when every part is safe, else the first
  unsafe part from the top is named", "B26: for any PATH, the match is started exactly when no entry of it is
  empty, relative or unsafe, else the first such entry is named", "B26: the refusals are the
  documented fixed words" (`test/program-check.test.ts`, over
  a file system in memory)
- "B26: in a user namespace an owner counts as the host sees it: root, the host user and the daemon's user (the box's
  uid) may own a program, another sub-UID not", "B26: in a user namespace an owner the map
  leaves out may own a program only when neither group nor others may write it or a folder above it, a sticky folder
  no exception", "B26: in a user namespace that maps root of the host, root's parts and root's sticky folder pass as root's", "B26:
  without a namespace nothing changes: the identity map and no map at all judge alike, and a map that cannot be read
  or makes no sense refuses every program", "B26: in a user namespace, for any owners and modes along /x/y/box, the
  program starts exactly when every part belongs to the host user, the daemon's user or no uid of the map and neither
  group nor others may write it (but a sticky folder of the host user), else the first such part from the top is
  named" (`test/program-check.test.ts`, with the uid map put in)
- "B27: a Podman the program check refuses starts nothing, and the log names its path and why"
  (`test/boxes-interface.test.ts`)
- "B26: a stop that begins while the program check runs starts nothing: Podman", "B26: a stop that begins
  while the program check runs starts nothing: Paseo's CLI", "B26: a cancel while the program check runs ends the run
  with nothing started" (`test/child-run.test.ts`)
- "B153: whichever of box mode's runs the program check refuses, the line says the refusal and offers nothing, and the
  log names the program, the path and why once", "B153: a program box mode needs refused beside a kernel feature missing
  or a failed setup is still said as refused", "B153: a program's answer read without the case of a refusal, or beside
  `read`, does not pass the typecheck" (`test/setup-checklist.test.ts`)
- "B153: paseo, systemd-run or systemctl refused alone: the line is red with the refusal's sentence, closes no start and
  offers nothing; the log names program, path and why, the line and the report no path"
  (`test/box-mode-from-app.test.ts`)
- "B153: a Git the program check refuses is said as refused with its path and why at Create Box and at Set Up Again,
  never as not set or not readable" (`test/built-in-boxes-ports.test.ts`)
- "B26, PC8: a program behind a symlink starts as the checked file and gets the path as written, or as found on the
  PATH, as its argv[0]: an absolute path and a name on the PATH" (`test/child-run.test.ts`)
- "B26: a login shell's start file passes when nobody else may change it on the whole way, or make it where it is
  missing", "B26: a login shell's start file others may change or make, one in a folder boxes write, or a dead link is
  refused, naming the part", "B26: a start file a box wrote in a folder not named closed (PASEO_HOME, a project) is
  refused by its owner alone, as no box has the host user's uid" in `test/program-check.test.ts`

The tests start the Podman stand-in and the stand-in for Paseo's CLI from copies in a fresh temp folder
(`test/box-fixtures.ts`), since a checkout can lie in a folder group or others may write.

### B27

The built-in Podman way (`server/podman-boxes.ts`) answers through the one runner (`server/box-command.ts`), and the
jobs, their limits, B14's outcomes and B16's stop hold for it. The program is `podman`, a bare name looked up on the `PATH` of B4's
variables and checked by B26 before each start, never named by a setting (a box's `run` and `start` in a systemd user
unit go through `systemd-run`, checked alike, with Podman's checked path: OS9); no shell, in `/`, with B4's variables. The
list runs exactly `ps --all --filter label=paseo-agentbox.box --format json`; a container is a box when it carries
that label and its one name is `paseo-agentbox-<label value>`, and becomes an entry of B1's form with that name, Podman's
state, `imageCurrent` when its image is the present one (B28), as preview `<base>:<port>/` (B34) from the
label `paseo-agentbox.preview-port` when it holds a box's first port (B29) written in plain decimal (else none, the
entry kept);
every other container is skipped and counted (but for one *Set Up Again* put aside, B1), and output that is not a JSON array fails as B3's. *Stop* and *Start* run exactly `stop` or `start` with the box's container
name, *Restart* the one and then the other (B47); Podman's exit 0 is `done`, any other `refused`, with why only in the log line (LG4). The error output of a box's `run`
is searched for the reasons the plugin knows (`runRefusal`), and the job then ends `failed` with a
fixed one: pasta too old (B105), `a container of the box's name is already there`, `the box's preview port is taken`
(the job and the log line with the port, one of the box's own: the one Podman names, else its first).
That last one ends a *Create Box* or *Set Up Again* that someone pressed, and any creation of a box that never ran (`made` false in its
record), only after `PORT_TRIES` ports (B231, B314): each refused try's container goes, a log line names both ports, and the next
port no box has is tried. With the first port the further ones change too, as they follow from it (`previewPorts`), so a box never
has ports of two slots; a box of the older range gets a place in the new one. A refused try whose container could not be removed is
the last one. A box that ran once and got another port has both in its job (`moved`), and the tab says the new address and which of its ports was taken (`taken`, where not the first; it blames none where
a creation cut off before had moved it); where no
place is free its record gets the old port back, and the job names what is taken there. A run at another port that ends in no known way
(the job's limit, the plugin's stop, the daemon's end) leaves the record at that port, as the box may have come up there; the old port
stands in the note of the swap (B30) or of the run (B33), and until what ends the cut removes the note no other box gets either of the two.
A cut the daemon's end made has no job to say the new address: the box's row shows it. An update (B40), *Start*, *Restart* and a start in a missing box never change the port of a box that ran, as nobody pressed for another address: they end `failed` with that reason and the port, also when Podman's `start` says so, and the
tab points to *Set Up Again…*, or *Create Box*, and to fewer preview addresses only where the job makes the container (B39). After any other refusal than the taken name the
container this run made goes, found by the label `paseo-agentbox.run` with a UUID and removed by its id, so no container
of another creation ever goes (B168). The UUID is one creation's own; only the tries after one that was cut off go on
with its UUID (B33). A job that ends `refused`
for a step of Podman (here and in B29 and B30) has that step's fixed text (`PODMAN_STEP_REFUSED`) as its reason, and
its log line ends with it, the exit code and Podman's reason: `box action: <action> <name>: refused (<step>, exit <code>: <reason>)` (B150, LG4). *Create Box* and *Delete Box* run
as B29's steps, *Set Up Again* as B30's. Without an executable `podman` on the `PATH` (looked
for before the check, so a `PATH` folder the check would refuse adds no log line then) the list is "not available"
without a log line and an action fails as *could not start*.

**Test:**

- "B27: the list is Podman's boxes in the box list's form, with no log line"
- "B27: without Podman on the PATH there is no box list and no log line; a Podman that fails gives one without its
  output"
- "B27: without Podman, a PATH folder the program check would refuse gives no log line either"
- "B27: a Podman the program check refuses starts nothing, and the log names its path and why"
- "B27: Stop and Start run Podman on the box's container as jobs; a refusal says refused, with Podman's reason only in the log"
- "B27: a run Podman refuses for the box's name or its preview port says so with its fixed reason, the port from the
  box's own record, and nothing Podman printed reaches job or log"
- "B231 B27: Create Box makes a new box with the next preview port while another program holds one of its own, also a
  further one, and leaves nothing of the refused tries"
- "B231 B27: a box that never ran gets the next preview port also at a later Create Box, and nobody is told"
- "B314 B27: Create Box and Set Up Again move a box whose preview port is taken to the next free place with all its ports,
  say the new address and keep home and chats; a free port stays", "B314: a box of the older range moves whole to the new
  one, and never to a place another box has or had before its swap", "B314: an update, a Start and a start that makes a
  missing box leave a box that ran its preview port, name the taken one and leave the box as it was", "B314: a job that gave
  a box another preview port says which of its ports was taken, where that is not the first one", "B314 B30: a Set Up
  Again that finds no free place, or is cut off on its way to one, leaves the box its old port", "B314 B30: a Set Up
  Again cut off in its run at the new port keeps the box that runs, with its port in the record, and says the new address;
  else the old box is back at its own", "B314 B30: a swap whose new container Podman made only after the old port was back in
  the record ends with the port of the container that is there, also with a note that can't be read", "B314 B33: a Create Box
  cut off in its run at the new port keeps both ports for the box; the next one goes back to the port people know or says the
  new address, a start's to that port alone" (`test/built-in-boxes-ports.test.ts`)
- "B314 B30 B33 box mode: Set Up Again of a box that is stopped whose preview port is taken, cut off after any of its steps,
  leaves the record at the port the box has, and the next press says every new address" (also outside box mode, and the same
  for *Create Box* of a box deleted without its data and of one that takes over the home from outside box mode): each cut with
  that port still taken and free again, and with Podman ending its call without the plugin (`test/box-cut-off.test.ts`)
- "B314: a start and an update that find the preview port taken name it and point to Set Up Again, and Create Box to
  another press", "B314: a box that got another preview port says its new address and the old port until closed, also when
  a later step failed", "B314: the notice of a new address blames only the port that was taken, a further one by its number,
  and none where nobody knows it any more", "B314 B197: a Start or Restart that finds a further preview port taken does not
  advise fewer preview addresses, as the box starts with the ports it was made with" (`test/boxes.view.test.ts`)
- "B231 B27: a refused try whose container can't be removed is the last one, and the job names the port"
- "B231 B27: Create Box gives up after ten preview ports other programs hold, naming the last, and the next try works
  once that is free"
- "B27: a refused run removes only the container it made: one of the same name stays, also when Podman's words for a
  taken name are not known"
- "B27 with a real Podman, the host user's and its socket: a taken name and a taken preview port are known by its words,
  and only what the refused run made goes" (`test/box-mode/run-refusal.test.ts`)
- "B27: busy and full hold for Podman's jobs, and the plugin's stop ends them"
- "B27: through the plugin, the boxes answer lists the built-in boxes and Stop runs as a job"

### B28

The box image of the built-in Podman way (`server/box-image.ts`). Its name is `localhost/paseo-agentbox-box:` with
the plugin version as the tag (`shared/plugin-version.ts`, held equal to `package.json`'s by the first test below;
characters a tag cannot hold become `-`). On it a build makes up to two more, the one with the chosen languages (B53) and
the own Containerfile's (below); boxes start from the last. A box is up to date
exactly when its container's image id (`ImageID` in Podman's list) is the one that image's name means now, so after a build
every box not made from it is out of date; so is every box while npm has newer tools (B42). The Containerfile is part of the server bundle and copies nothing of the host in.
A build starts through `agentbox.boxes.image.build`, which the tab sends only from its build dialog, and, once the user
agreed (B38), through *Set Up Again* (B30) and through the making of a box while the image is missing (B29). The call
answers at once: one build at a time (`busy`), none once the stop has begun. The build writes the Containerfile into `box-image/` of the plugin's data folder (0644) and
runs exactly `build --no-cache --pull=newer --file=<folder>/Containerfile --tag=<image> <folder>` through B27's runner,
for at most 30 minutes (`IMAGE_BUILD_TIMEOUT_MS`, which the tab's texts name); Podman's exit 0 is `done`, every other end is `failed` with one of `IMAGE_JOB_FAILURES`, and the
log line names the runner's reason, or the exit code with the step and, for the plugin's own images, Podman's reason (LG4). The boxes answer's `image` is null
without Podman; else `present` from exactly `image exists <image>` (0 yes, 1 no, else null), `askFirst` (B38) and the
latest build. The *Boxes* tab shows the image only in its setup (no card of its own, F13): while it is missing as a step
with its build button, once it is there as a fact of the opened last row, with the same button at its end, one word for
both. It opens the build dialog (`imageBuildDialog`: what the build does, about how long it takes, what it downloads from where); a failed build is
told by its fixed reason in plain words in the step's line; while a build runs the line says so with a spinner, its
button can't be pressed, and the list is read every 2 s.

**The first container** of an image in a box's user namespace has Podman rewrite the owners of all its files once
(`storage-chown-by-maps`; minutes for some GB, in which Podman answers no other call) and keep them for every box
after it. So it is a build's last step, within its 30 minutes and before it counts as done: exactly `run --rm --pull=never
--network=none --http-proxy=false --label=paseo-agentbox.helper --userns=nomap --user=1000:1000 --cap-drop=all
--entrypoint=/bin/true <image>` on
the image boxes start from; an exit other than 0 fails the build, and no box is touched. While it runs, *Create Box*,
*Set Up Again*, *Stop*, *Start*, *Restart* and *Delete* that begin then wait for it before their first step, outside their own
limits (`server/box-work.ts`), as they do while old images go; it waits before for the steps of those under way, at most 2 minutes. After it failed the
neutral box is not tried again by itself, as after a failed build (B150). A list of images Podman does not give within
5 s is a failed box list with a log line, never boxes out of date; what the tab shows while this work holds Podman says B3.
An image that is there without it (a build cut off, an own Containerfile taken away again) gets it before the next box starts from it.

**Old images** go after a build, a *Set Up Again* and a *Delete*, in the background
and only while no such action and no build is under way (`BoxImageStore.tidy`): exactly
`rmi <id>`, never with `--force` and never a general prune, for each image the plugin noted by its id
(`box-images.json` in the data folder: whatever has one of the plugin's image names before a build or at a clean-up)
that no container uses, also none that is no box, that has no name but the plugin's, and that is not a present one
(the plugin's, and each built on it for the languages and the own Containerfile as they are now). Podman removes with it the
unnamed images only it was built on, such as an earlier base system, and refuses one a container uses. An image
another one is built on can go first: its layers stay as long as the other. Nothing
goes while the present image is not there, so the agreement to builds (B38) never goes with an image, nor while the own
Containerfile or the languages (B53) can't be read or Podman gives no list.

**What a build leaves behind.** The build of an image on the plugin's own (B53's, the own Containerfile's) has
`--layers=false`, so neither one that fails nor one of several stages leaves an image without a name. The plugin's own
build has not, as Podman would then no longer remove the old base system with the old image: one that fails after its
first step leaves that step without a name, about 0.1 GB for each try. The plugin removes neither this nor what earlier
versions left so, as it can't tell them from the user's own images; `podman image prune` removes both. Any build that is cut off, at
its limit or by the stop, can also leave its unfinished container, which Podman lists only with `--external`.

**Helper containers left behind** go first at each such clean-up, as they keep their image: when a helper's call ends at
its limit while Podman is busy, Podman still makes the container afterwards but never starts it, so `--rm` does not
remove it. Each helper, and an image's first container, has the label `paseo-agentbox.helper`; exactly `rm <id>`, never with `--force`, runs for each
container with it that is `created`, `initialized` or `exited` and older than an hour, longer than any helper may take.
One left behind by the build itself goes with a later clean-up, and so do the rest when Podman gives one removal no answer.

With an own Containerfile (`AGENTBOX_BOX_CONTAINERFILE` of the daemon, `server/own-files.ts`; docs/setup.md,
"Built-in boxes: own Containerfile and agent rules") a build that made the plugin's image reads it now (B29's path
rules; in box mode through a helper container) and builds an image on it, or on the one with the chosen languages (B53),
called the base here: its first two instructions, after
blank lines and comments, have to be `ARG BOX_IMAGE` and `FROM ${BOX_IMAGE}`, else nothing of it is built and the job
fails as `own Containerfile not usable`, the log naming the path and why, never the text. The text goes as
`box-image/own/Containerfile` of the data folder (0644), and exactly `build --no-cache --layers=false --pull=missing
--file=<folder>/Containerfile --build-arg=BOX_IMAGE=<base> --tag=<own image> <folder>` runs within what is left
of the same 30 minutes (`--pull=missing`: the base is an image of the plugin's, which lies only on this host, so no
registry is asked for it; the real Podman test builds so on a `localhost/` base); an exit other than 0 fails as `own
build failed`. The own image is
`localhost/paseo-agentbox-box-own:<plugin tag>-<first 12 hex of the text's sha256>` (on the image with languages the sha256 of
that one's name, a zero byte and the text), so boxes start from it and a
box is up to date exactly when it runs from the present own image of the file's text now (in box mode read for the list at
most every 30 s, and anew once a build has made the plugin's image).
While that file cannot be read (it is not there, its folder is closed, or its helper container fails or gets no answer),
which image is right is not known: no box is called out of date for it, and the log says so once.
A file that was read and is not usable, or whose path is refused, leaves no box up to date. While the file cannot be
read, so does a plugin's image that is not there.
Without the variable all of B28 holds as above. The image line's `own` says so, `present` is then
whether the own image exists, the setup's sentence for the image adds that this computer's additions are in it, and the
build dialog says so.

**Test:**

- "B28: the image name carries the plugin version, as a tag Podman takes"
- "B28: the Containerfile brings Claude Code and Codex and runs as the box user"
- "B28: the build writes the Containerfile into the plugin's data folder and runs Podman's build with fixed arguments,
  as a job that ends done"
- "B28: a failed build, one past its limit and one the plugin's stop ends each fail with a fixed reason, Podman's output only in the log"
- "B28: a second build while one runs is busy; without Podman the image line is null and a build fails as could not
  start"
- "B28: through the plugin, the boxes answer carries the image line and the build call starts the job"
- "B28, F13: the image is built from the tab while it is missing, as a step, and anew once it is there, in the opened
  last row; one word for both" (`test/boxes.view.test.ts`)
- "B28: while a build runs or its call is under way the step says so with a spinner and its button keeps its word but
  can't be pressed; the list is read fast meanwhile" (`test/boxes.view.test.ts`)
- "B28 B150: a failed build says why in plain words by its fixed reason and offers the build again"
  (`test/boxes.view.test.ts`)
- "B28: the build dialog says what the build does and about how long it takes before anything starts"
  (`test/boxes.view.test.ts`)
- "B214: after a build every box not made from it is out of date, also one of the same image name", "B214: an old image
  goes once the last box from it is gone; the present one, one in use and one that is not the plugin's stay", "B214: the
  plugin's image of an earlier version goes, and one somebody also gave a name of their own stays", "B214: nothing is
  removed while the present image is not there or Podman gives no list", "B214: a build ends with the first container of its
  image, in a box's user namespace, before any box is touched; one that fails fails the build", "B214: an action that begins
  while the image's first container runs waits for it, however long, and ends well", "B214: an own Containerfile edited
  while its image is made ready does not cost the box that image", "B214: a failed first container holds the neutral
  box back only while boxes would start from that image", "B214: a list of images Podman does not give is no
  list of boxes, never boxes out of date", "B214: after a failed first container the neutral box does not try it again by itself"
  (`test/built-in-boxes-swap.test.ts`, `test/own-files.test.ts`)
- "B214: the first container of an image waits for the steps under way, not for an action that waits for the image, and
  actions that begin wait for it", "B214: old images go only once no action is under way" (`test/box-work.test.ts`)
- "B214 with a real Podman: a build leaves nothing to rewrite for the first box, a second build makes the box out of date,
  and the old image goes with its last box" (`test/box-mode/image-build.test.ts`)
- "B235: a helper container that never started goes at the clean-up, and with it the old image; a foreign, a running and
  a new one stay", "B235: when Podman gives no answer to the removal of a helper container, the clean-up asks for no
  further one" (`test/box-image.test.ts`)
- "B235 with a real Podman over its socket: a helper whose call ended before Podman made its container stays, never
  started; a later clean-up removes it and the old image, not a running or a foreign container"
  (`test/box-mode/image-build.test.ts`)
- "B28 with a real Podman, also over its socket: an image on the plugin's own whose second step fails and a good own
  Containerfile of two stages leave no image without a name" (`test/box-mode/build-leftovers.test.ts`)
- "B28 B76: a build builds the plugin's image, then the own one on it with fixed arguments; the line says so"
  (`test/own-files.test.ts`)
- "B28 B76: an own Containerfile without the FROM ${BOX_IMAGE} start builds nothing of it; the log names the path and
  why" (`test/own-files.test.ts`)
- "B28 B76: an own build that fails ends with its own fixed reason, Podman's output only in the log" (`test/own-files.test.ts`)
- "B28 B76 box mode: the own Containerfile is read through the helper container, for the list at most every 30
  seconds" (`test/own-files.test.ts`)
- "B76: the own Containerfile has to begin with ARG BOX_IMAGE and FROM ${BOX_IMAGE}; Claude's rules have to be a JSON
  object" (`test/own-files.test.ts`)
- "B28 B76: an own Containerfile that is not there, or whose folder is closed, makes no box out of date either; one
  behind a link does", "B28 B76 box mode: once a build has made the plugin's image, the box list reads the own
  Containerfile with it, and the log tells of no failed read" (`test/own-files.test.ts`)
- "B28 B76: an own Containerfile that cannot be read just now makes no box out of date, and the log says so once; one
  that was read and is not usable does", "B28 B76 box mode: a helper container that cannot read the own Containerfile
  makes no box out of date, and the log says so once" (`test/own-files.test.ts`)
- "B28: with an own Containerfile the image's line says that this computer's additions are in it, and the build dialog
  that it builds them" (`test/boxes.view.test.ts`)
- "B76 box mode: the own Containerfile builds on the plugin's image; the box has its package and cannot write its
  managed settings" (`test/box-mode/own-files.test.ts`)

### B29

Creating and deleting a box in built-in mode (`server/built-in-boxes.ts`, Podman's arguments in
`server/podman-boxes.ts`), through B27's runner. A `new` without `project` is refused at once (`noProject`); a box
command never gets the project (the neutral box `none` alone is made without one, for a start: B33). The job looks the id up in Paseo's project list: a project that is not there, whose
folder's last part is not the box name, that is reached through a link, is no folder or holds `:`, `,` or a control
character, or that (links resolved, the own folders too) is the daemon user's home, Paseo's home or the plugin's data
folder or lies above one, lies inside Paseo's home or the data folder, or lies in a hidden folder directly in the
home, or that is, holds or lies in a folder another box mounts writable (the project folder or worktrees folder of
any other record `boxes/<name>/box.json`, its links resolved), fails as `no project folder` with nothing run. That
check runs once more on the one chain that writes records, together with the record's write (at *Set Up Again*
together with writing the new worktrees folder into the record before the old box stops), so no two boxes made or
set up again at once take folders one inside the other; a worktrees folder that meets another box's folder there is
not mounted, with the same log line. A record `boxes/<name>/box.json` that a *Delete Box* without data kept
for another project folder (links resolved on both sides), and a kept home with no readable record naming the
project's folder, end the job `failed` as `another project's box data` (the home without a record in box mode as
`kept box data without a record of its project`) with nothing run, made, changed or removed:
the kept home and port come back only to their own project, never to another project whose folder ends in the same
name. Only in box mode, and only for a home without a readable record at `<box homes>/<name>`, a `new` may say what becomes of
it (`home`); nothing else assigns one, and a record of another project refuses with it too. The home has to be a real
folder, no link, and `container exists paseo-agentbox-<name>` has to end 1 (0 ends the job as the name taken, anything
else `refused`), else nothing of it changes. `takeOver` leaves it in place, and the record written next makes it this
project's; `setAside` renames it, before that record, to `<name>.old-<date>`, no box's name, so the box begins empty; it
comes back when no record could be written, and once the project's record is there
`setAside` fails with nothing changed; the plugin removes no renamed home. Without `home` the place is looked at once more
right before the record, so a home that came meanwhile is not taken; a link or a file there `could not start`. The boxes answer lists such homes (`homesWithoutRecord`: name, folder, when it last
changed, nothing read in it), and *Create Box…* of that row asks, with nothing chosen, before it sends anything. The start makes the same comparison (`BuiltInBoxes.ofProject`, the one module that hands out a box's kept
state, as a type only it makes; LW3). A project folder Claude gives the chat history name of a folder another box's
record names (`/code/a-b` and `/code/a/b`, both `-code-a-b`), or whose history link points into another box's home,
ends the job `failed` as `chat history name of another box's project` with nothing run, made or changed (checked
again on the chain that writes records, so two creations at once never both take the name); no history
link is made where another box's project has its name, at *Set Up Again* either (a log line); a start in a worktree
whose working folder has such a name starts nothing (LW3).
Then, in this order: exactly `image exists <image>` and, with languages (B53) or an own Containerfile, when that ends 0,
exactly `image exists <the last image built on it>`; exit 1 of either (the image is not there) has B30's build run first, once the user agreed to builds (B38), as the image line's
job (a build under way is joined; all of B28's builds, also when only the last image is
missing), and the box start from the image it made; a build that does not end done ends the job
`failed` with its fixed reason (B30's) before anything of the box is made (B150). The build has the image build's
limit of its own; the steps after it get what was left of the creation's limit when it began, so a creation takes at
most both (`BUILT_IN_NEW_TIMEOUT_MS`). Then a
preview port (the
box's own from its record `boxes/<name>/box.json`, one of `PREVIEW_PORTS` or, from an earlier version, of `OLDER_PREVIEW_PORTS`;
else the lowest of `PREVIEW_PORTS` whose place in its range, its slot, no record's port has in its own range, nor the port
an unfinished swap's note gives back; a record whose port lies outside both ranges counts as none; while another program holds
it, B27 says who gets another one), the home
`boxes/<name>/home`, the Git identity (the name and e-mail chosen in the plugin's settings, `gitIdentityOf`, each else `user.name` or `user.email`
from `git config --global --get`, which is never written, and nothing else; while the settings can't be read the
computer's, with a log line; quoted and escaped, into the new home's `.gitconfig`, written beside it and renamed; a missing one gets no entry and a log line; a home an earlier
creation left before its identity was in it, empty and of a box that never ran, gets it now, any other keeps what it has), exactly
`unshare chown -R -P -h 1001:1001 -- <paths>` for the home and the project folder each only while it is the daemon
user's (so a creation that failed before is made up for; after a change of owner that was cut off B52's `unshare chown
--from` first, and after a refused one its `unshare chgrp` and the `chown` once more), then exactly `run --detach --name=paseo-agentbox-<name> --label=paseo-agentbox.box=<name>
--label=paseo-agentbox.run=<UUID> --label=paseo-agentbox.preview-port=<port>` (the UUID the creation's own, B27; when an
earlier one was cut off in its `run`, before the port is chosen `ps --all --quiet --no-trunc --filter label=paseo-agentbox.run=<UUID>` and,
for what it names, `rm --force --ignore <id>`, B33),
the fixed options, the box's memory (B44), `--publish=127.0.0.1:<port>:<port>`, `PREVIEW_URL` (`<base>:<port>`, B34) and `HOME`, the project folder on itself, the home
as `/home/node`, Paseo's uploads folder (below) and the certificates of the launches' CA file, when there are any, read-only on their own paths,
the project folder as working folder and that image; then one `exec` as the box user that sets the rights of
the home, `~/.claude`, `~/.claude/projects` and the project's transcripts folder (its path an argument, never part
of the script; for a project folder whose name Claude would shorten, `~/.claude/projects` alone, and no link), and the
daemon user's history link, which is made only where nothing else is. Claude Code closes `~/.claude/projects` again at each of its
starts; OS5 and LW7 open it from then on. Delete runs exactly
`container exists paseo-agentbox-<name>.old`, then
`rm --force --ignore paseo-agentbox-<name> paseo-agentbox-<name>.old` (the second one is put aside by B30; when Podman
refuses it, B30's look at the box's containers comes after it, B33). Where one lies aside, B30's look says first whose it
is: the box's own goes too; one that is not, or that nothing tells of, stays, with a log line, and only
`paseo-agentbox-<name>` goes; when Podman does not say what it mounts, the job ends with nothing removed. With data also what is left of the snapshots' container and their volume (`volume rm paseo-agentbox-<name>.snapshots`, B46),
`unshare rm -rf -- <home>-removed`, where the home was renamed to first (B33), and removes every link in the
daemon user's `~/.claude/projects` that points into that home (the project folder's and the worktrees'), the record and
the folder; never the project folder. Exit 0 of every step is `done`; a step
that ends otherwise ends the job `refused` and runs no later step, but for the box's `run`: for a reason the plugin
knows the job ends `failed` with it, and the container the run made is looked for and removed (B27); the job's limit holds for all its steps together,
and an error of the job's own ends it as *could not start*, never leaves it running.
Of what Podman prints only why a step was refused is kept, for the log (LG4).

A box with a project also mounts Paseo's worktrees folder of that project on itself, right after the project folder
(`server/paseo-worktrees.ts`): `<base>/<hash>` as `getPaseoWorktreesRoot` of Paseo 0.21.6 makes it, the base
`worktrees.root` of Paseo's `config.json` (trimmed, `~` the daemon's `HOME`, relative to Paseo's home) or
`<PASEO_HOME>/worktrees`, the hash Paseo's of the project folder (premise `worktrees-folder`), never the base or a
folder above it.
It is made before the box's port is chosen when it is not there, and the record names it (`worktrees`, null when the
box mounts none). It is not mounted, with a log line, when it or the nearest folder above it that is there is reached
through a link (nothing is made then), it is the project folder, lies in it or above it, it is or lies above the daemon's `HOME`,
Paseo's home or the data folder, it lies in the data folder or (outside Paseo's home) in a hidden folder directly in
the daemon's `HOME`, it is, holds or lies in a folder another box mounts writable (as for the project folder), or
`config.json` is there but no JSON object (a leading byte order mark dropped, as Paseo does).
One in the project folder is there through the project folder's mount, so starts in its worktrees go on. As a mount of
its own the box could put another folder in the place of one above it while it runs, and Podman would mount what stands
there at the next start. So a box whose record names one, as versions before 1.0.2 made it, is never started again
(`worktreesInProject`: *Start*, *Restart*, the way back of a *Set Up Again* that failed, and every start in it, with a
sentence that names the way out) before *Set Up Again*, which mounts none. The own starter reads the record too, right
before `podman start`: a chat opened before an update starts its box without the plugin's look, by the starter the
plugin renews as it is loaded (one it cannot renew goes), and a start that waits for a *Set Up Again* may find the old
box again. A deleted box whose record is kept is made anew, without that mount.
Paseo's home is Paseo's own: `PASEO_HOME` (also when empty), else `~/.paseo`, `~` the daemon's `HOME`, resolved; the
plugin's default data folder and its host id take the same.
Each start in a worktree (a working folder outside the project folder, in the worktrees folder the box mounts) links
the daemon user's history of its working folder into the box's home as creation links the project folder's, each time,
made only where nothing else is and not for a name Claude would shorten (each a log line). A worktree Paseo removes
leaves its link, which still points only into the box's home, until *Delete Box* with data.

In box mode (`AGENTBOX_BOX_HOMES` set by box mode's starter; docs/setup.md, "Box mode: built-in boxes") every Podman
call of the built-in way gets the daemon's `CONTAINER_HOST` when it is `unix://` with an absolute path, and with it the
daemon's `HOME` and `TMPDIR` (`BOX_MODE_PODMAN_ENV`: rootless Podman fails without a folder for its configuration, and
without `TMPDIR` when another user owns `/tmp/storage-run-<uid>`), and outside box mode none of them. *Create Box*, and
*Delete Box* with data, first check the box homes' folder: an absolute folder reached without links, neither the
daemon's `HOME`, Paseo's home, the data folder nor another data root (`BOX_MODE_GIT_ROOTS`, which leaves the box homes'
folder out), nor in or above one; else the job ends as *could not start* with nothing made, removed or run. A project
folder must lie inside a data root and not in the box homes' folder, else `no project folder`. Paseo's worktrees folder
is mounted only inside a data root, not in Paseo's home and not in, at or above the box homes' folder; else none, with a
log line. The home is `<box homes>/<name>`, made by the daemon itself (0700); no `unshare` runs and no rights `exec`; of
Paseo's home only its two attachment folders are mounted (invariant BM28). Outside box mode `uploads` is made when it is
missing at a creation or *Set Up Again*. There and at each start group and others lose the right to list it and nothing
else (mode `0755` becomes `0711`): a box reads there as another user than the daemon, so it opens a file only by its
path. A link, no folder or another owner's folder in its place is neither followed nor changed nor mounted, with one log
line; one that keeps its mode is mounted all the same, with a log line that every box can list it when others may read
it. The launches' CA file a setting names is never mounted itself, in box mode or outside it: every connected app can
set its path, so a box gets only the certificates read from it (`server/ca-file.ts`), each parsed and written anew. The
file is read where it really lies (links resolved), without following a link. Text between the certificates is passed
over, as in curl's `cacert.pem` and the output of `openssl x509 -text`, and so is a certificate put out of use with a
`#` before each line; one with a block that is no readable certificate (a private key too), without a certificate or
larger than 1 MiB (box mode: 64 KiB), and one a setting names in the plugin's data folder, gives the box no CA, with a
log line that says why and never what the file holds. Outside box mode the certificates are written to
`box-proxy-ca.pem` (0644) in the data folder, which the box mounts read-only on the CA file's path; a copy that can't be
written ends the job `failed` as *could not start* (at *Set Up Again* with the box left as it was). Only the CA the
plugin fetched itself, which it writes as a certificate alone, is mounted there from its own file, so a renewed one
reaches the box with its next start. A box that mounts nothing at the path launches name for the CA reaches no service:
while a box made now would get it, the answer names such a box in `caMissing` when its project gets services, by
Podman's list alone (`boxListFromPodman`). In box mode, when the file lies outside every data root and the box homes'
folder, and the folder `proxy-ca` beside the socket `CONTAINER_HOST` names (the links above it resolved) is neither
Paseo's home, a data root nor the box homes' folder nor in one, exactly `run --rm --pull=never --network=none
--label=paseo-agentbox.helper --user=0:0 --entrypoint=/bin/sh --volume=<socket folder>:<socket folder> <image> -c
<script> sh <folder> <CA text>` runs before the box's `run` (at *Set Up Again* before its `stop`), writes the text as
`proxy-ca.pem` there (0644, the folder 0755, through a rename from a `mktemp` file of its own), and the box mounts that
copy read-only on the CA file's path; else no CA, with a log line. So no other mount lies in or above Paseo's home.
Delete with data runs only the same `rm` and removes the home itself, renamed to `<box homes>/.removed-<name>` first
(B33), following no link, read-only folders in it too, within the job's limit.

A box made outside box mode has its home in its state folder still (`<data folder>/boxes/<name>/home`). In box mode
*Set Up Again* and *Create Box* take a copy of it over, only while the box's record is there and names its project,
nothing lies at `<box homes>/<name>` (whatever does is never replaced) and the old home is a real folder, no link; the
neutral box's too. First, *Set Up Again* stops the container there is (B30's `stop`), and *Create Box* runs exactly
`container exists paseo-agentbox-<name>` and fails on one that is there as its name
taken; a `stop` or a look that does not end as expected ends the job `refused` with nothing copied. So no box writes
in the old home while the daemon copies it: `PASEO_HOME` is not mounted `nosymfollow`, and a box could put a link in a
folder's place. The copy (`DataFolder.copyTree`) grows in `<box homes>/.taking-over-<name>`, no box's name, takes links as
links with their targets as written and follows none, keeps modes and times, leaves sockets, pipes and devices out,
and ends with the job's time or the plugin's stop; it needs the old home's space again. It becomes the home by one
rename, at *Set Up Again* once the old container is put aside. A copy that fails ends the job `failed` with a fixed reason (the log
adds the error's code, never a file's name), with nothing left of it, the old home as it was and the old box back
as B30 says; the plugin's stop waits at most half a second for that clean-up, and what it or an end of the daemon left goes
with the next try. After a copy of the neutral box's home that failed no upkeep tick tries again, only a start without a project, *Set Up Again* or a
new start of the plugin. The old home stays; a log line names the box taken over.
Then every history link of the daemon user into the old home points to the same place in the new one, each renamed over
the old in one step; after a cut before that the next start in the project does it, several at once together. *Delete Box* with data
removes the old home, first of all renamed to `home-removed` in one step, before the box's own home goes, so one cut off
leaves nothing to take over, and the links into it too. A *Create Box* that wrote a new record and could not make the
home removes that record, so the next one takes no old home of an unknown project for this project's.

The host's own files (`server/own-files.ts`) come only from the daemon's environment, never from a setting:
`AGENTBOX_BOX_CONTAINERFILE`, `AGENTBOX_BOX_CLAUDE_SETTINGS` and `AGENTBOX_BOX_CODEX_REQUIREMENTS`; in box mode
only through the starter's `--box-containerfile`, `--box-claude-settings` and `--box-codex-requirements`. Outside box
mode the plugin checks each before every use: an absolute path a box can mount, reached without links, of a regular
file of at most 64 KiB, neither in Paseo's home nor in the data folder (links resolved), and B26's rule for the file
and every folder above it (root's or the daemon user's, no write for group or others); a rules file, which the box
mounts as it is, also readable by others. In box mode the starter checks
them as the host user (exit 78, one sentence, nothing started): an absolute path to a file reached without links,
neither in `PASEO_HOME` nor in a data root (the box homes' folder is one), root's or the host user's alone to change
with every folder above it (so never the boxes' uid's); there a helper container reads each, as the host user,
exactly `run --rm --pull=never --network=none --label=paseo-agentbox.helper --user=0:0 --entrypoint=/bin/sh --volume=<file>:<file>:ro <image> -c
<script> sh <file>`, of at most 64 KiB. Claude's file has to be a JSON object. *Create Box*, after the image checks,
and *Set Up Again*, after the CA's copy, read the two rules files a variable names; one that cannot be used ends the
job `failed` as `agent rules not usable` with no box run (at *Set Up Again* the box left as it was), the log naming the
variable, the path and why, never the text. The box mounts each read-only, Claude's at
`/etc/claude-code/managed-settings.json` and Codex's at `/etc/codex/requirements.toml`, after the CA: outside box mode
the file itself, in box mode its copy (`claude-managed-settings.json`, `codex-requirements.toml`) in the CA's copy
folder, which the CA's helper writes with the copy's name as its third argument; no copy folder is a failure too. With
an own Containerfile, *Create Box* runs the box from the own image (built first when it or the plugin's is not
there, as above); *Set Up Again* runs it from the own image its build made.

**Test:**

- "B231 B29: a box keeps its preview port at Create Box, Set Up Again and an update, also one of the older range, and no
  new box gets a port that goes with it"
- "B29: outside box mode no box can list Paseo's uploads: group and others lose the list when a box is made and before
  each start, and nothing else changes", "B29: outside box mode a box made before the first file was attached mounts the
  uploads folder too; a link in its place is neither followed nor changed nor mounted", "B29: outside box mode a start
  leaves a link in place of Paseo's uploads folder as it is, and the log says so; where there is none, it makes none",
  "B29: outside box mode the log says that every box can list Paseo's uploads where the folder keeps its mode"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29 with a real Podman: outside box mode a box opens a file attached in Paseo by its path, and can't list what else is
  attached" (`test/box-mode/set-up-again.test.ts`)
- "B29: Create Box gives the box's folders to its user once, then runs it with the fixed options, the project folder on
  itself, the home, uploads and CA read-only and a preview port on 127.0.0.1" (`test/built-in-boxes.test.ts`)
- "B29: no mount of a box lies above its project folder, and none names paseo.json on its own"
  (`test/built-in-boxes.test.ts`)
- "B29: a box mounts Paseo's worktrees folder of its project on itself, the one Paseo makes for it (its config's
  worktrees.root, relative to Paseo's home or absolute), made when missing, never the folder above it"
  (`test/built-in-boxes.test.ts`)
- "B29: a worktrees folder reached through a link, in the project folder, in the plugin's data folder, or of a
  config.json that is no object is not mounted: a log line, and the box is made", "B29: a box that mounts a worktrees
  folder in its project folder, as an earlier version made it, is not started again before Set Up Again, which mounts
  none" (`test/built-in-boxes.test.ts`), "B29: a deleted box whose record is kept with a worktrees folder in the project
  folder is made anew by the next start, without that mount" (`test/boxes-interface.test.ts`), "OS2: a box whose record
  names a worktrees folder in its project folder is not started, also when a swap waited for brings the record back"
  (`test/own-starter.test.ts`), "S13: a chat open since an earlier version runs today's starter from the update on, so a
  box of that version with a worktrees folder in its project folder is not started" (`test/agent-starts.test.ts`), "LW3: an
  earlier version's starter that cannot be renewed as the plugin starts goes, in box mode and outside it", "LW3: in built-in mode nothing starts in a box that mounts a worktrees folder
  in its project folder, before it is set up again" (`test/launch-wrap.test.ts`)
- "B29: without PASEO_HOME, Paseo's default worktrees folder in ~/.paseo is mounted, though a hidden folder of the home"
  (`test/built-in-boxes.test.ts`)
- "B29: Paseo's home and its worktrees base as Paseo resolves them: PASEO_HOME with ~ or blank, worktrees.root
  trimmed, with ~, relative or absolute, a config with a byte order mark" (`test/paseo-worktrees.test.ts`)
- "B29: the folder name of a project's worktrees is Paseo's" (`test/paseo-worktrees.test.ts`)
- "B29: a second box gets the next port; Delete Box with data frees it and removes the home, the history link and the
  record, never the project folder" (`test/built-in-boxes.test.ts`)
- "B29: a start in a worktree links its history as the project folder's is linked, each time and idempotent, with the
  same checks", "B29: Delete Box with data removes every history link into the box's home, the worktrees' too, and no
  other", "B29: Delete Box with data that cannot read the daemon user's Claude projects folder does not end done",
  "B29: a project folder whose name Claude would shorten gets no history link, yet the box opens its Claude projects
  folder for a worktree's link" (`test/built-in-boxes.test.ts`)
- "B29: the plugin's data folder and host id lie in Paseo's home as Paseo resolves it: PASEO_HOME with ~ or blank"
  (`test/paseo-worktrees.test.ts`)
- "B29 box mode: Create Box of a box that ran puts no Git identity into a home its user emptied" (also outside box mode)
  (`test/box-cut-off.test.ts`)
- "B29: Delete Box without data removes only the container; Create Box again keeps the home and the port"
  (`test/built-in-boxes-ports.test.ts`)
- "B29: Create Box for another project of the same folder name never takes the home a deleted box kept: it fails as
  another project's box data with nothing run or changed, also in box mode", "B29: a kept home whose record is
  unreadable or gone is never handed to a project either: Create Box fails as another project's box data, in box
  mode as kept data without a record", "B29: the kept home comes back to its own
  project also when its record names the folder through a link", "B29: Create Box refuses a project folder Claude
  names as another box's (`a-b` and `a/b`): nothing run, the other box's history link left, also when that box was
  deleted without data, and also in box mode", "B29: two boxes of project folders Claude names alike, created at
  once: at most one is made, and it alone has the history link" (`test/built-in-boxes-mounts.test.ts`)
- "B169 box mode: a home without a record becomes the project's box's only when Create Box says so, with its login and
  chats, and from then on is the project's", "B169 box mode: Create Box told not to take the home puts it aside whole,
  under a name no box has, and the box begins empty", "B169 box mode: neither choice touches a home while a container
  of the box is there or Podman does not say, one that is a link or no folder, or another project's", "B169: outside box
  mode no choice hands a kept home without a record over or moves it, and none is listed", "B169 box mode: a home put
  aside comes back when no box can be made, and is refused once the home is the project's", "B169 box mode: without a choice a home that appears while the image is looked at is not taken either, and one
  that is no folder is not asked about", "B169 box mode: the homes
  without a record name neither the shared box's, nor a folder put aside, nor a copy under way"
  (`test/built-in-boxes-mounts.test.ts`)
- "B169: where a home without a record is there, Create Box asks whose it is and sends nothing before a choice; other
  rows create at once" (`test/boxes.view.test.ts`)
- "B29: a start takes the box whose record names its project folder through a link, and refuses a box another project
  folder of the same name has", "B29: a start in a worktree whose chat history name another box's project has starts
  nothing, and that box's history link stays; the other order refuses Create Box", and over the class: "B29: in any
  order of Create Box, Delete Box with or without data and starts, for project folders of one name or one chat history
  name, no project gets another's home, history link or port" (`test/box-ownership.test.ts`)
- "B29: a link in place of a folder leads to nothing: Delete Box with data removes the box's own files only, and a
  folder of the user's own stays in place of the history link" (`test/built-in-boxes-ports.test.ts`)
- "B29: a project folder that holds or lies in another box's project folder fails as no project folder with nothing
  run, whichever box came first, also in box mode", "B29: another box's project folder counts as it really is: one
  reached through a link in its record still holds the new box's", "B29: two boxes of nested project folders created
  at once: at most one is made", "B29: a worktrees folder in another box's project folder is not mounted, and a project
  folder that holds another box's worktrees folder fails as no project folder", "B29: a box whose worktrees folder
  lies in another box's project folder, both created at once: the folders the made boxes mount never nest, and a
  worktrees folder dropped says so" (`test/built-in-boxes-mounts.test.ts`)
- "B29: in built-in mode a box is made only for a Paseo project: Create Box without one is refused, and a project that is
  gone, of another folder name or behind a link fails as no project folder with nothing run"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: a missing Git value gets no entry and a log line; a value is quoted and escaped, never a line of its own"
  (`test/built-in-boxes-ports.test.ts`)
- "B29 B150: a Podman step that fails ends the job refused with the step as its reason, its exit code and Podman's reason only in the log line" (`test/built-in-boxes-ports.test.ts`)
- "B29: through the plugin, Create Box makes the box for the project Paseo lists under that id"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: a step that outlasts the job's limit ends it as timed out, and no step starts after it"
  (`test/built-in-boxes-mounts.test.ts`)
- "B150: Create Box without the image builds it first, as Set Up Again does, then makes the box; with the image there
  no build runs" (`test/built-in-boxes-mounts.test.ts`)
- "B150 B76 box mode: on a host without the plugin's image, which reads the own Containerfile, the image counts as
  buildable and Create Box builds both images, then makes the box from the own one" (`test/own-files.test.ts`)
- "B150 B33: the neutral box's creation never starts a build after a failed one, also when that fails while the creation
  is under way; a project's box does" (`test/built-in-boxes-swap.test.ts`)
- "B150: a build that fails ends Create Box failed with the build's reason, and nothing of the box is made"
  (`test/built-in-boxes-mounts.test.ts`)
- "B150: a build that outlasts its own limit ends Create Box as timed out, and no step starts after it"
  (`test/built-in-boxes-mounts.test.ts`)
- "B150: Create Box keeps a creation's limit; a build it runs first has its own, and the creation's steps get what was
  left when it began" (`test/built-in-boxes-swap.test.ts`)
- "B29: a step that failed is made up for on the next Create Box: the home still the daemon user's is given then"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: a project folder that is the daemon user's home, Paseo's home or the plugin's data folder, or lies above one,
  fails as no project folder with nothing run" (`test/built-in-boxes-mounts.test.ts`)
- "B29: the daemon's own folders count as they really are: a home reached through a link, and a project folder inside
  an own folder, fail as no project folder" (`test/built-in-boxes-mounts.test.ts`)
- "B29: in the daemon user's home a project folder may lie anywhere but in a hidden folder directly in it"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: the answer names the boxes without the proxy's CA whose project gets services, not while a new box would get none
  either" (`test/boxes-interface.test.ts`), "B29: a box without the proxy's certificate says on its row that it reaches no
  service, and to set it up again" (`test/boxes.view.test.ts`), "F23: boxes that reach no service make the Boxes row say
  so, also beside a step that is only worth doing" (`test/overview.view.test.ts`)
- "B29: a box record that is not one of the plugin's ends the job, never leaves it running"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: Create Box makes the home in the box homes' folder itself and runs no unshare and no rights step;
  Podman gets CONTAINER_HOST and HOME" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: of PASEO_HOME a box mounts only Paseo's two attachment folders, read-only on their own paths, and no
  CA file in it" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: Paseo's worktrees folder is mounted only where the data roots' rules hold: in a data root
  (nosymfollow), never in Paseo's home or the box homes' folder" (`test/built-in-boxes.test.ts`)
- "B29 box mode: the proxy's CA reaches the box as a copy the host user's helper container makes beside the Podman
  socket, read-only on the path the launches name" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: a helper container that fails ends Create Box refused before the box runs, and Set Up Again with the
  box left as it was" (`test/built-in-boxes-mounts.test.ts`)
- "B29 B76: Create Box mounts the agent rules read-only where Claude Code and Codex read them; a Claude file that is
  no JSON object starts nothing" (`test/own-files.test.ts`)
- "B29 B76: a rules file or Containerfile whose path breaks a rule starts nothing; the log names only the path and
  why" (`test/own-files.test.ts`)
- "B29 B76 box mode: a helper container reads each rules file as the host user, another copies it beside the CA's;
  the box mounts the copies read-only" (`test/own-files.test.ts`)
- in `test/box-mode/own-files-owner.test.ts` (real Podman, a file `podman unshare chown` gave to the boxes' uid):
  "B76 box mode: a ... the boxes' uid owns refuses the start with exit 78, nothing started", "B76: outside box mode
  the plugin refuses ... when the boxes' uid owns the file"
- in `test/box-mode-starter.test.ts`: "starter B76: the own Containerfile and agent rules, files no one but the host
  user can change, reach the daemon's half", "starter B76: a ... that is ... refuses the start with exit 78 and its
  sentence, nothing started", "starter B76: ... given twice refuses the start, nothing started"
- "B29 box mode: without a folder for the CA's copy outside Paseo's home and the data roots, the box gets no CA and no
  helper runs" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: a socket reached through a link into Paseo's home or a data root gives no folder for the CA's copy,
  already at the first Create Box" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: a CA file larger than 64 KiB, without a certificate, with another block, or a FIFO, is not copied and the
  box gets none" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: a CA file reached through a link is copied from where it really lies, and refused when that lies
  where a box writes" (`test/built-in-boxes-mounts.test.ts`)
- "B29: a CA setting that names another file of the host brings nothing of it into a box, in box mode and outside it"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: a CA file with text between its certificates, as curl's cacert.pem and openssl x509 -text have it, gives the box
  exactly its certificates" (`test/built-in-boxes-mounts.test.ts`)
- "B29: of a CA file a box gets only its certificates, written anew, without its comments; outside box mode as a copy in
  the data folder" (`test/built-in-boxes-mounts.test.ts`)
- "B29: a CA setting that names a file in the plugin's data folder, also through a link, gives the box no CA"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: outside box mode a box mounts the CA the plugin fetched itself, so a renewed one reaches it with its next start"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: outside box mode a CA copy that can't be written ends Set Up Again with the box left as it was"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29: outside box mode a CA file larger than 64 KiB is taken, one larger than 1 MiB is not"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: Delete Box with data removes the home itself, never through a link, and runs no unshare"
  (`test/built-in-boxes-mounts.test.ts`)
- "B166 box mode: Set Up Again that takes over the home from outside box mode, cut off after any of its steps, leaves no
  moment without a history link, and the next start leads each to the home of the box" (also *Create Box*),
  "B166 box mode: Set Up Again that takes over the home from outside box mode, cut off after any of its steps, and then
  several starts at once, lead each history link to the home of the box and never log that one stays" (also *Create
  Box*) (`test/box-cut-off.test.ts`)
- "B166 box mode: Set Up Again of a box made outside box mode takes a copy of its old home over once the box has
  stopped, with its port, project and history links, and a second one copies nothing", "B166 box mode: Create Box
  after Delete Box without data takes a copy of the old home over, and after Delete Box with data begins empty", "B166
  box mode: the neutral box takes its old home over too, at Set Up Again and when a start creates it", "B166 box mode:
  while Podman does not say the box has stopped, or has a box of the name at Create Box, nothing is copied and the box
  stays", "B166 box mode: a copy that fails, runs past the job's time or meets the plugin's stop leaves no new home,
  no rest, the old home as it was and the old box; a run that fails leaves no copy either", "B166 box mode: a new home that
  is there is never copied over, and a record that is gone or another project's, or a link for an old home, takes
  nothing over", "B166 box mode: a Create Box without a record that fails at the new home keeps no record, so the next
  one takes no old home of an unknown project over", "B166 box mode: a Delete Box with data cut off while it removes
  the old home leaves nothing the next Create Box takes over, and the next one removes the rest", "B166 box mode: a
  copy of the neutral box's old home that failed says so, for the upkeep ticks not to try it again, until a try
  succeeds", "B157 box mode: Delete Box with data of a box made outside box mode removes its old home in the plugin's
  data folder too, and every history link into it" (`test/built-in-boxes-mounts.test.ts`)
- "B166: in box mode a copy of the neutral box's old home that failed is not tried again by the upkeep ticks"
  (`test/launch-wrap.test.ts`)
- "B166: a copied tree keeps modes, times, bytes and names, copies links as links and leaves sockets and pipes out",
  "B166: a copy that may not go on, also in the middle of a file, rejects with ETIMEDOUT and leaves nothing; one onto
  something that is there leaves that", "B166: a folder is moved only to where nothing is, also not over an empty
  folder" (`test/data-dir.test.ts`)
- "B29 box mode: a project folder outside every data root, or in the box homes' folder, fails as no project folder
  with nothing run" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: a box homes' folder that is no absolute folder reached without links, lies in or above Paseo's home
  or another data root, makes nothing and runs nothing" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: Delete Box with data removes a home with read-only folders in it, as Go's module cache leaves them"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: Delete Box with data under a box homes' folder that is not one removes nothing and runs nothing"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: a CA file in a data root or in the box homes' folder is not mounted, as a box could change it"
  (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: Set Up Again under a box homes' folder that names the projects' root mounts no project folder as the
  home and runs nothing" (`test/built-in-boxes-swap.test.ts`)
- "B29: CONTAINER_HOST and HOME reach the built-in Podman way only in box mode, and only with CONTAINER_HOST as
  unix:// with an absolute path" (`test/built-in-boxes-mounts.test.ts`)
- "B29: in built-in mode, Delete's option names the box's chats and settings, and with it on the dialog says the project
  folder stays" (`test/boxes.view.test.ts`)

### B30

*Set Up Again* in built-in mode (`BuiltInBoxes.renew` in `server/built-in-boxes.ts`), one job through B27's runner,
of at most the image build's limit and then a set up's (`BUILT_IN_RENEW_TIMEOUT_MS`) for all its steps together. A
box without its record, or whose recorded project folder is now not one B29 takes (gone, reached through a link, no
folder, one of the daemon's own, or one that is, holds or lies in another box's folder), fails as `no project folder`
with nothing run. Then, in this order: the image
built anew as the image line's job (B28's exact `build`; a build under way is joined, never a second one started
beside it), which, unless done, ends the job `failed` with its fixed reason (`build failed` for an exit other than 0)
and leaves the box as it was (with languages or an own Containerfile all of B28's builds; while what the languages need
can't be read none, but the image of the last finished build, B53). The caller may ask for the image that
is there instead (`RenewImage`; the tab's *Set Up Again* always builds): `there` builds only while it is missing, as
B29 does, `recent` also when it was built 24 hours ago or earlier; from here on the box is held alone (B32); in box mode B29's copy of the CA,
which, unless it ends 0, ends the job `refused` with the box left as it was; B29's agent rules, read anew and in box
mode copied anew, which leave the box as it was when they cannot be used; then the swap, below; then one `exec` as the box user that sets the Git name and e-mail
of B29, read again (while the settings can't be read neither, with a log line), with `git config --global` in the
box, each value as an argument after `--` and never part of the script, and removes one that is not set (Git's exit
1); a key Git could not read otherwise, or whose value a new box would not get either, is left as the box has it,
with a log line, and with neither key to change no `exec` runs. The box mounts Paseo's worktrees folder as B29 finds
it now, and only when that differs from the record's is the record's `worktrees` written anew, before the old
container is stopped; the old container's folder counts as that box's too until the new one runs. Once
the new box runs, and with a project folder, the rights `exec` of B29 runs when the mark
`<data folder>/boxes/<box>/rights` is there, which creation writes before its `run` (outside box mode, with a project
folder) and which goes once that `exec` ends 0, at creation or here; then a missing history link is made as B29 makes
it, and a thing at its place that is no link to the box stays; each link it cannot make is a log line, as at creation. No owner, no other part of the record
and no history link that is there changes, and no right once the rights `exec` ended 0: no `unshare` runs, and the
plugin writes nothing into the home. A later step that ends other than 0 ends the job `refused` and runs no step after it
(a refused `run` as B29 says); a Git identity
the box does not take is a log line. Of what Podman prints only why a step was refused is kept, for the log (LG4). The *Boxes* tab's Set Up Again dialog says, in
built-in mode only, that the image is built anew first and about how long that takes.

**The swap** keeps the old container until the new one runs; both have the same home and, but for a new one that had to move (B27), the same ports, so they never run at
once. In this order: `ps --all --filter label=paseo-agentbox.box=<name> --format json` for whether the box has a
container and whether it runs (a paused one counts as running, and `unpause` comes before the look and its `stop`); B32's look at what runs in it; the note `<data folder>/boxes/<box>/swap.json` (`server/box-swap.ts`: that, the record's
port and `worktrees` and, in box mode, once a home is copied, its place and the copy's inode); B33's mark of a creation under way; the record; `stop
paseo-agentbox-<name>`; the copy of a home from outside box mode (B29); `rename paseo-agentbox-<name>
paseo-agentbox-<name>.old`, a name no box can have; the same `run` as B29's, with the port (B27 says when it changes, and the record with it) and project folder of the
record and the same home. Once that ends 0 the note says that nothing is to be undone any more, or goes where it can't be
written; without a note the mark goes at once; when neither works the job fails, and the mark keeps every start out. So what a session wrote is never taken
for the swap's own. Then `rm --force --ignore paseo-agentbox-<name>.old`, the steps above, a `stop` with a limit of its
own for a box that was stopped, and last the mark and the note go. An `rm` that fails is a log line, and the note stays
for the next job or start of the plugin. A box without a container (deleted without its data) has no
`stop`, `rename` or `rm`.

A swap that fails, whatever the step, ends the job with that step's reason after this, within a limit of its own (60 s):
where the new container runs all the same it stays, with the port it was made with (its label, B27) in the record, which the note says before the old one is removed; else it is removed, the record's port and `worktrees` and the home are as
before the swap, the old container gets its name back and is started when it ran before; last the copy of the home goes,
only the very folder the note names by its inode (the old home was never touched). One that does not start then is a stopped box, with a log line. Where no old container is there, or
Podman does not give it its name back, the box is marked missing, its home and project folder as they are; in the second
case the note stays. A swap the daemon's end cut off is ended the same way from its note, by the plugin's next start
(`BuiltInBoxes.settleSwaps`) or, if that comes first, by the box's next *Create Box*, start or *Set Up Again*: until
then the mark, whose process is gone, keeps every start out of the box (B33), and no box is made while the old
container can come back.
A creation that has marked the box while the plugin's start ends the swap (a start right after Paseo's own) finds the
note still there, saying that nothing is to be undone: so it knows that the box is there, makes none, and ends the mark,
then the note.
Podman may go on with a `rename` alone and put the old container aside only after the plugin has looked: then the box has
only that one, and *Create Box* gives it its name back.

A container put aside is given back its name or removed only when it is the box's own: the swap's note vouches for it, or
`container inspect --format={{json .Mounts}} paseo-agentbox-<name>.old` names the project folder of the record and the
box's home (`docs/classes/state-per-box-name.md`). Without a readable record the project folder is the working folder of
the box's own container (`container inspect --format={{json .Config.WorkingDir}} paseo-agentbox-<name>`); without that
container too, the one put aside stays. Another project's stays, with a log line, whatever ends or is cut off;
a *Set Up Again* of a box with a container then ends `refused` at setting the old one aside, before the box is stopped,
as the name is taken. When Podman does not say what it mounts, the job ends so, with nothing removed, and a deletion cut
off keeps its note and the box's mark: the next start of the plugin, or the box's next job, tries again.

A creation that finds the box's own container with neither the swap's note nor
the note of a run (B33) ends as done: only what ended an earlier cut was cut off, and the box is there.

**Test:**

- "B214: a box is set on the image that is there without a build; a recent one is taken, one of a day ago is built anew"
  (`test/built-in-boxes-swap.test.ts`)
- "B30: Set Up Again builds the image anew, then replaces the box with the same port, folders and history link and
  writes the Git identity again inside the box, changing no owner and no right", "B298: the Git name of the settings goes
  into a new box and into one that is there with Set Up Again; one that isn't chosen comes from the computer's Git, and
  settings that can't be read leave a box as it is" (`test/built-in-boxes-ports.test.ts`), "B298: the Git dialog saves what is
  typed without the blanks around it, names what is wrong at its field, and takes both empty only to go back to the
  computer's own" (`test/boxes.view.test.ts`)
- "B29 B76: Create Box and Set Up Again start from the own image; a changed own Containerfile makes every box Update
  available" (`test/own-files.test.ts`)
- "B29 box mode: a helper container that fails ends Create Box refused before the box runs, and Set Up Again with the
  box left as it was" (`test/built-in-boxes-mounts.test.ts`)
- "B29 box mode: the proxy's CA reaches the box as a copy the host user's helper container makes beside the Podman
  socket, read-only on the path the launches name" (`test/built-in-boxes-mounts.test.ts`)
- "B30: a build that fails ends Set Up Again failed as build failed and leaves the box as it was; a later step that
  fails ends it refused" (`test/built-in-boxes-swap.test.ts`)
- "B30: a Set Up Again whose run Podman refuses, as for a taken preview port, brings the old box back as it was, running
  or stopped, and ends with the reason" (`test/built-in-boxes-swap.test.ts`)
- "B30 box mode: a Set Up Again cut off by the daemon's end after any of its steps leaves one usable box, by the plugin's next
  start or the next start in the box, and none makes a box beside it" (also outside box mode) (`test/built-in-boxes-mounts.test.ts`)
- "B30 B33 B40 box mode: Set Up Again of a box that runs, cut off after any of its steps, leaves the project its home and
  a box that runs or comes back with one try" (also outside box mode, and the same for *Create Box*, a stopped box's *Set Up Again*,
  *Update All* and *Delete Box*): each action runs once and is cut after each
  call of Podman and each change of a file it really makes, so a new step is covered by itself; on what each cut leaves
  the plugin starts anew, and a start, one that comes before the plugin has ended the swap, one after Podman's call under
  way went on without it, the same action again, *Set Up Again*, *Delete Box* with data and the other project of the name
  each get a host of their own; an *Update All* under way goes on after the start that comes first, to its end (`test/box-cut-off.test.ts`)
- "B30 B33 B40 box mode: Set Up Again of a box that runs, cut off after any of its steps, and what ends that cut off
  once more, leaves a box that comes back with one try" (also outside box mode, and for a stopped box and *Update All*):
  the start that ends a cut, and the *Create Box* after a late `rename`, are cut after each of their steps too
  (`test/box-cut-off.test.ts`)
- "B29 B30 box mode: another project's container put aside under the box's name never becomes the box (Create Box)" (also
  *Set Up Again*, and outside box mode), and "B30 box mode: a container put aside stays so while Podman does not say what
  it mounts, and Create Box ends with that" (also outside box mode) (`test/box-cut-off.test.ts`)
- "B29 B30 B33 box mode: Set Up Again and Delete Box leave another project's container put aside under the box's name,
  also cut off after any of their steps", "B30 box mode: a swap whose note can't be read is ended without another
  project's container put aside under the box's name", "B30 B33 box mode: the box's own container put aside goes with Set
  Up Again and Delete Box, with Delete Box also when its project folder, its record or the container beside it is gone",
  "B29 B30 B33 box mode: without a readable record, Delete Box leaves a container put aside unless it is of the project of
  the box's own container", "B33 box mode: a Delete Box cut off stays one to end while Podman does not say what lies put
  aside", "B30 B33 box mode: while Podman does not say what a container put aside mounts, Set Up Again and Delete Box
  remove nothing and end with that"
  (all also outside box mode) (`test/box-cut-off.test.ts`)
- "B30 box mode: a swap cut off once the copied home is in place, before the new container runs, gives the home back
  too" (`test/built-in-boxes-mounts.test.ts`)
- "B30: an old container that can't be brought back leaves the box missing with home and project, and the next start
  tries again and makes none; one that is gone has the box made anew" (`test/built-in-boxes-swap.test.ts`)
- "B30: an old container Podman does not remove once the new one runs is a log line, and goes with the next Set Up Again
  or Delete Box, which takes one put aside too" (`test/built-in-boxes-swap.test.ts`)
- "B30 box mode: a swap whose note can't be written or removed once the new container runs is never undone later, so what
  the box wrote since stays", "B30 box mode: a swap whose note can neither be written nor removed once the new container
  runs fails and keeps every start out until it is ended", "B30: a swap whose note had to be removed, as it can't be
  written, leaves a box to start when the daemon ends or the plugin stops after that", "B30 box mode: a copied home whose
  note can't be written goes with the swap, so a full disk has its space back", "B30 box mode: a home that came to the box's place meanwhile
  is not the swap's own: a Set Up Again that fails at it leaves it as it is", "B30 box mode: the old box is back before
  the copied home is removed, however long that takes" (`test/built-in-boxes-swap.test.ts`)
- "B30: a stopped box is stopped again when a step after its run uses the job's time up, and when the daemon ends in that
  step", "B30: a new container that runs stays the box, also when its run was cut off and the old one can't be removed",
  "B30: Set Up Again of a paused box lets it go on first, as a paused one can't be stopped, and the new one runs", "B30: a
  box's folders count without a gap while its swap ends or begins between two looks at its state folder"
  (`test/built-in-boxes-swap.test.ts`)
- "B30: a Set Up Again that fails without an old container leaves the box marked missing, the shared box too; one cut off
  once its new container runs does not" (`test/built-in-boxes-swap.test.ts`)
- "B30 with a real Podman: Set Up Again swaps the container and removes the old one; with a preview port taken the old one
  runs again at an update, and a press gives the box the next free ports; a stopped box stays stopped, one in which a program started by hand runs stays as it is" (`test/box-mode/set-up-again.test.ts`)
- "B30: Set Up Again of a box without its record, or whose project folder is gone or behind a link now, fails as no
  project folder with nothing run" (`test/built-in-boxes-swap.test.ts`)
- "B30: Set Up Again checks the project folder against the other boxes' anew: a box whose folder holds or lies in
  another's fails as no project folder with nothing run", "B30: Set Up Again that moves the box's worktrees folder
  into a folder a box made meanwhile takes: never both, the folders the boxes mount never nest", "B30: while Set
  Up Again swaps the box, both its worktrees folders count as the box's; one whose run fails leaves the record with the
  folder the old box mounts"
  (`test/built-in-boxes-mounts.test.ts`)
- "B30: a build under way is joined, never a second one started, and Set Up Again goes on once it is done"
  (`test/built-in-boxes-swap.test.ts`)
- "B30: a build that outlasts Set Up Again's limit ends it as timed out, and no step starts after it"
  (`test/built-in-boxes-swap.test.ts`)
- "B30: Set Up Again in built-in mode may take the image build's limit and then a set up's"
  (`test/built-in-boxes-swap.test.ts`)
- "B30: a Git value that cannot be read, or that the box would not take, leaves the box's own as it is"
  (`test/built-in-boxes-swap.test.ts`)
- "B30: Set Up Again mounts Paseo's worktrees folder as it is now, and the record names it"
  (`test/built-in-boxes-swap.test.ts`)
- "B30: Set Up Again of a box whose creation failed at the rights step runs that step in the box and adds the history
  link; a box with both keeps them as they are" (`test/built-in-boxes-swap.test.ts`)
- "B30: Set Up Again adds a missing history link of a box made whole, leaves a thing at its place that is no link, and
  runs no rights step; each link it cannot make is a log line, as at creation" (`test/built-in-boxes-swap.test.ts`)
- "B30: in built-in mode, the Set Up Again dialog says the image is built anew first and about how long that takes; a
  failed build is told by its fixed reason" (`test/boxes.view.test.ts`)

### B31

Every built-in box runs with the plugin's seccomp profile (`server/box-seccomp.ts`).
The profile `server/box-seccomp.json` is Podman's default of the version its test names with exactly three changes: `unshare` fails with `EPERM`, `clone3` with `ENOSYS`, and `clone` is allowed only without a `CLONE_NEW*` flag (else the default answer, `ENOSYS`).
B29's and B30's `run` carries `--security-opt seccomp=<data folder>/box-seccomp.json` right after the fixed options and the box's memory (B44); the plugin writes that file (mode 644) before each, after the project folder check and before any Podman step.
When it cannot be written no Podman step runs: the job fails as *could not start*, with a fixed sentence in the log, and no box is made or replaced.
In a real rootless Podman box made with these options, `unshare -U`, `-Ur`, `-m`, `-n` and `-p -f` fail with "Operation not permitted" and a `clone` with `CLONE_NEWUSER` with `ENOSYS`, while a box of the same image without the profile may do both; fork, Python threads, a Node worker and an offline `npm install` work, and `podman exec` shows `Seccomp: 2`.
Invariant BM28 holds only with it: without a user namespace of its own, a box that has the daemon's uid on disk gains no capability over Paseo's attachment folders.

**Test:**

- "B31: the box's seccomp profile is Podman's default of the named version with exactly the three measured changes"
  (`test/box-seccomp.test.ts`)
- "B31: the box's profile answers every other call as Podman's does: ENOSYS for what it does not name"
  (`test/box-seccomp.test.ts`)
- "B31: without the seccomp profile no box is made: Create Box and Set Up Again run no Podman step and end with the
  fixed sentence" (`test/built-in-boxes.test.ts`)
- "B29: Create Box gives the box's folders to its user once, then runs it with the fixed options, the project folder on
  itself, the home, uploads and CA read-only and a preview port on 127.0.0.1" (`test/built-in-boxes.test.ts`)
- "B31: a box without the profile may make a user namespace, so the runner allows it and the profile is what blocks
  it" (`test/box-mode/seccomp.test.ts`)
- "B31: in a box with the plugin's profile and options no new namespace can be made, processes, threads and npm work,
  and podman exec runs under the same profile" (`test/box-mode/seccomp.test.ts`)

### B32

In built-in mode, *Set Up Again*, *Stop*, *Restart* and *Delete* take the box alone (`server/box-lock.ts`): the job writes
`<data folder>/boxes/<box>/job` with the daemon's pid and start time (`/proc/<pid>/stat`, field 22), then reads
`sessions/`; while a session file names a live process the job runs no Podman step on the box and ends `inUse` (a typed
outcome, never a word in its output), and the job file goes. Only a forced *Stop*, *Restart* or update does not ask the sessions (B47).
*Stop*, *Restart* and *Delete* hold the box from their begin to their end. *Set Up Again* looks at `sessions/` first and runs
nothing while one holds the box, then builds the image with the box free, and holds the box only from the built image
on: a session that came in meanwhile ends the job `inUse`, with the image built and the box as it was. Its job file says
` swap` after the holder, so a start waits for it (OS2). Right before it takes the box it ends the app's background
fetch there (`AppGit.endBackground`), as the click did before.
Under that lock, right before the swap, it also asks what runs in the box without a session (`podman top <container> pid
args`): anything but the box's first process, the command that one was given, with or without its entrypoint (the image's `sleep infinity`, or an own
Containerfile's), `sleep infinity` and the plugin's own look at what listens there (B49), such as a program started with `podman exec` by hand or one that left its
session (OS4), ends the job `inUse` too, and any exit of `top` but 0 ends it `refused`, the box as it was both times. A
paused box goes on for that look and is paused again when the job ends before its `stop`. What it finds it looks for
again for 10 seconds, as an ended session (the background fetch, whose starter is killed) is ended in the box a moment
later. *Stop*, *Restart*, *Delete* and a forced update do not ask that. Known limit: what
is started by hand between that look and the `stop` ends with the old container.
A file names a live process only while a process with its pid and its start time runs (`holds` of
`server/lock-reader.mjs`, whose text the own starter holds as it is, invariant OS2). A session file of a process that
is gone, of a pid another process has now (its starter killed hard, the pid used again), or without a start time counts
for nothing and stays: a session file is removed only by whom it belongs to, the starter or its watcher (which ends the
session only while the file is there), and by *Delete* with data with the whole folder, before its job file goes, so a
start between its two steps sees that its file is gone and writes it anew (OS2); the folder of such a start stays. One that a crash of both, or a starter
ended before its watcher ran, left stays until then, or until a starter of its pid writes it anew; an entry no starter made (another name, a folder) counts for nothing too (a folder
stays).
While such a job holds the box its job file stands, so no own starter goes in (invariant OS2); it goes with the job, also when
*Delete* removed the box's folder.
*Create Box* and *Start* take nothing alone.
The stop of an idle box takes it as *Restart* does (B48).

**Test:**

- "B32: a start that comes in as Delete with data ends keeps its session file, and the box is deleted all the same;
  anything else left in the box's folder fails it"
- "B32: while a session holds a built-in box, Set Up Again, Stop and Delete answer is in use and run no Podman step; a
  session that is gone, or whose pid a process of another start time has now, counts for nothing", "B32: while Set Up
  Again builds the image, the box is free: a session that starts meanwhile goes on, the job ends in use with the image
  built and the box as it was", "B32: a background fetch of the app that began while the image was built is ended before
  the swap and doesn't keep the box", "B32: a session file that is still empty as Set Up Again looks at the click stays,
  so the session that writes it then holds the box", "B32: what an ended session leaves in the box for a moment, as a
  background fetch whose starter was killed, doesn't keep it", "B32: no job removes the session file of a starter
  that was killed, as the starter's watcher ends the session only while it is there", "B32: Set Up
  Again holds the box while it swaps the container: the job file names the
  daemon by pid and start time and says that a start may wait; it goes with the job", "B32: a start while Set Up Again
  swaps the box waits and then runs in the new box", "B32: a program that runs in the box without a session keeps Set Up
  Again from swapping it: in use, the box as it was, a paused one paused", "B32: only a box's first process and its sleep
  are nothing that runs in it", "B32: starts and Set Up Again in any order: each start runs in a box that runs, and no
  box is swapped while a session runs in it" (`test/built-in-boxes.test.ts`)

### B33

In built-in mode a creation (*Create Box*, or a start's, `BoxActions.ensure`) first writes
`<data folder>/boxes/<box>/creating` with the daemon's pid and start time (as B32's job file); a mark counts as a
creation under way only while that process runs, read as B32 reads it; any other mark (`missing`, a pid alone, one
whose process is gone or whose pid another process has now) counts as `missing`, never as a box made. A creation cut off
in its `podman run` or right after it (the plugin's stop, the daemon's end, the job's limit) may have left a container all
the same. So the id of that run (its label, B27) is noted in `<data folder>/boxes/<box>/run` before it, with the preview port of a
box that ran before, and the note goes after the mark. The next creation first removes the container of that run, in which no session ever was, as the mark kept
every start out, and gives the record that port back (B314); when it can't be removed, the creation ends so and the note stays. Its own `run` goes on with that id: a
container Podman makes only after that look fails this creation, and the one after it finds it. No other container of the
box's name is touched. *Set Up Again* writes the same mark while it swaps the container; one it left is ended
by its note before anything is made (B30). Once the box is made the mark goes, a creation that ends
otherwise leaves `missing` in it (after a failed image build `missing: image build failed`, B150), unless the box ran by then: once `podman run` of the box ends 0 the mark goes, so a later step that
fails leaves a box to start, never one to create again; its rights step and history link B30's *Set Up Again*
makes up for. A creation of a box that is there marks and changes nothing: with a record, no mark and Podman's list (B27's) naming the
box, it ends `failed` as `a container of the box's name is already there` (for another project as another project's box
data), for a start of its project done; a list that fails ends it failed too. A container that only has the box's
name is not the box. *Delete Box* marks the box `missing` too, as soon as its container is gone (the
next start creates it again), and *Set Up Again* clears that once its box runs. With data the mark goes with the box's
folder; when a step after the container fails, the next start gets the box with the data not yet taken away, and it can be
deleted again. The mark and B30's note (nothing to undo) are written before Podman removes the container and stay when the
step is cut off without an answer (the job's limit, the plugin's stop, the daemon's end). Podman may go on with it
alone, so the plugin's next start or the box's next job removes the container itself, as long as the box is marked, and
the box is missing; with data, what the deletion had not come to stays. When Podman refuses, then or at once, a look says
whether the container is there, and the box is as it was. A box already marked keeps its mark and its notes as they are.
With data each home, in box mode the one from outside it first (B166), gets another name in its folder, no box's, in one
step, and only then is removed: a removal that
fails, is cut off or outlives the plugin never reaches the home of a box made after it, which is new, with the Git
identity. What is left there goes with the plugin's next start or the next deletion with data. A start's creation joins one under way for the same project (or for none, the neutral box), never starts a
second; one under way for another project is refused as `otherProject`, another job on the box as `busy`. A `new` with a project for the name `none` is refused (`invalid`).
The neutral box `none` is made only for a start without a project, never from the tab's *Create Box*: no project folder
mounted, the box home its working folder (`--workdir=/home/node`), the home given to the box's user, no rights step
and no history link; its record keeps the project as null. *Set Up Again* makes it the same way. With a container but no
record (its data went aside with `PASEO_HOME`, BM39) *Set Up Again* refuses, until a start without a project, which fails at
the container's name, has written the record.

**Test:**

- "B33 box mode: a shared box whose record and home are gone, but not its container, is set up again once a start
  without a project came, as setup.sh off says" (also outside box mode) (`test/box-cut-off.test.ts`)
- "B33: a start without a project makes the neutral box: no project folder, its home the working folder, no rights step
  and no history link; Set Up Again keeps it so", "B33: the tab's Create Box never makes the neutral box without a
  project", "B33: a creation marks the box with the daemon's pid and start time while it runs and leaves `missing` when
  it fails; Delete Box without data marks it missing, with data the mark goes", "B33: while another job runs on the box,
  a start's creation is refused as busy", "B33: a start never joins
  a creation of its box name for another project folder; the tab never makes `none` for a project", "B33: Set Up Again
  of a box deleted without its data clears its missing mark; a creation that fails once its box runs leaves no mark",
  "B33 box mode: a second Create Box changes nothing of the box that is there, whichever project asks, nor when Podman's list
  can't be read; a foreign container of its name is not the box" (also outside box mode), "B33: a start that found the box
  missing just before another start's creation ended goes into that box and makes none, the shared box too; one of
  another project is refused"
  (`test/built-in-boxes-swap.test.ts`)
- After each of its steps: B30's tests in `test/box-cut-off.test.ts`.
- A creation or a deletion cut off (`test/built-in-boxes-swap.test.ts`): "B33: a creation cut off by the daemon's end in its
  podman run leaves a container the next start's creation removes, the shared box's too" (also in box mode), "B33: a
  creation the job's limit or the plugin's stop ends in its podman run leaves a container the next creation removes", "B33:
  a creation cut off whose container can't be removed yet keeps it for the next one; one that made none removes no other of
  the box's name", "B33: a container Podman makes only once the next creation looked for it blocks no more than that one",
  "B33: Set Up Again of a box whose creation was cut off in its podman run makes it one to start, and no
  later creation removes it", "B33: Delete Box with data whose removal of the home fails leaves the box to the next
  start, which makes it anew with an empty home, and what is left goes with the plugin's next start or the next
  deletion" (also in box mode), "B33: a removal of the home that outlives the plugin never reaches the home of the box made
  after it", "B33: Delete Box cut off in its podman rm leaves the box to the next start, whether Podman removed the
  container by then or not, with its data as it was", "B33 box mode: Delete Box cut off by the daemon's end in its podman
  rm leaves a usable box, by the plugin's next start or the next start in the box" (also outside box mode), "B33: Delete
  Box that Podman refuses leaves the box to start, as it was", "B33: a podman rm that goes on without the plugin takes no
  box away once a start may use it: the plugin's next start ends the deletion itself, unless Podman refuses", "B33: a
  deletion's note that could not be removed never costs the box made after it: without the mark nothing is removed", "B33
  box mode: Delete Box waits for the rest of an earlier one's homes only once its container is gone, and without data not
  at all"

### B34

The base of a built-in box's preview (`shared/preview-base.ts`, the one rule for the plugin, the app and box mode's
starter) is `AGENTBOX_PREVIEW_BASE` of the daemon's environment, never a setting of the app, when that rule takes it:
`http://` or `https://` and a host of lower-case letters, digits, dots and hyphens (labels of at most 63, at most 253
in all) that URL parsing writes back as it is, with no port, path, user, password, query or fragment. Unset or empty,
the base is `http://127.0.0.1`; one the rule does not take leaves that default, and the plugin writes one log line at
its start that names the variable, never its value.
From that one base: a new box's `PREVIEW_URL` is `<base>:<port>` (B29), the built-in list's preview is `<base>:<port>/`
(B27), the boxes answer names the base as `previewBase` and holds every preview to `safePreview` at it, and the tab
shows and opens a preview only at it (B9). The port stays published on `127.0.0.1` alone, whatever the base.

**Test:**

- "B2 B91: a preview base is http or https and a host of letters, digits, dots and hyphens, nothing more"
- "B2 B91: with a base set, an http preview survives only as exactly <base>:<port>/, and the loopback preview no more"
- "B1 B91: the box list writes a built-in box's preview at the base it is read with, never at another"
  (`test/boxes.test.ts`)
- "B91: with ... , Create Box gives the box PREVIEW_URL ... and publishes the port on 127.0.0.1 alone"
  (`test/built-in-boxes-mounts.test.ts`)
- "B91: through the plugin, the boxes answer names the preview base of the daemon's environment and lists each preview
  at it", "B91: a preview base the plugin does not take is logged once at the start, and the default stands"
  (`test/boxes-interface.test.ts`)
- "B9 B91: with a preview base the answer names, a built-in box's preview shows and opens only at that base"
  (`test/boxes.view.test.ts`)

### B35

Rules per built-in box (`server/project-rules.ts`): a folder named only by `AGENTBOX_BOX_PROJECT_RULES` of the
daemon's environment (in box mode only the starter's `--box-project-rules`), never a setting of the app. Its subfolder
named as the box, a name of the box name pattern (never `.`, `..` or one with `/`), goes to that box alone; a box
without one gets nothing of it, and the rules for every box (B29) stay mounted in each. Each part of the subfolder is
mounted read-only: `managed-settings.json` at `/etc/claude-code/managed-settings.d/50-<box>.json`, `CLAUDE.md`,
`.claude/`, `hooks/` and `bin/` at their names under `/etc/claude-code`, `codex-skills/` at `/etc/codex/skills`; the
file `no-preview` makes the box without `--label=paseo-agentbox.preview-port`, `--publish` and `PREVIEW_URL`. Any
other entry, a part of the other kind (file or folder), or a `managed-settings.json` that is no JSON object or larger
than 64 KiB starts no box: *Create Box* and *Set Up Again* end as *agent rules not usable* with nothing run after the
check (at *Set Up Again* the box is left as it was), and the log names the variable, the path and why, never a text.
Outside box mode the plugin checks the folder by the program check's folder rule (`checkFolder`, every folder above it
too, no link, no sticky exception), not in Paseo's home, the data folder, a data root or the box homes' folder, and
every entry of the subfolder: only files and folders, files by the program check's file rule and readable by others,
folders by the folder rule and readable and searchable by others, at most 256 entries and 1 MiB of files; the box
mounts the parts as they are. In box mode the starter refuses with exit 78 a folder that is no folder reached without
links, lies in or is `PASEO_HOME` or a data root, is writable by group or others (no sticky exception), is not root's
or the host user's alone to change with every folder above it, cannot be read whole by the host user, or holds
anything that is no file or folder, not root's or the host user's, or writable by group or others.
At each *Create Box* and *Set Up Again* a helper container as the host user (`podmanProjectRulesReadArgv`, the folder
read-only) refuses the same of the subfolder (exit 11 to 17; the boxes' uid owns nothing in it; a folder or part it
cannot read is a refusal, never "no rules") and lists it. It cannot tell root from another host user (both show as
the overflow uid), so it takes both: the starter's check of the folder holds that no other host user can add to it.
Only when the plugin takes the list, a second helper (`podmanProjectRulesCopyArgv`) copies it into a fresh folder
`proxy-ca/project-rules/<box>.XXXXXX` beside the Podman socket (folders 755, files readable by all, nobody but the host
user may write); the box mounts the copy's parts. Only once the box runs on that copy, a third helper
(`podmanProjectRulesPruneArgv`) removes the box's other copies, so a step that fails before leaves the running box its
own.

**Test:**

- "B95 B35: box a with a subfolder gets its parts read-only after the rules for every box, box b without one gets none
  of it", "B95 B35: a no-preview file in a box's subfolder makes the box without preview: no PREVIEW_URL, no
  --publish, no label", "B95 B35: a box name is a path part only as the box's name pattern allows it, never .. or a /",
  "B95 B35: a rules folder or subfolder that breaks a rule starts nothing; the log names only the path and why", "B95
  B35 box mode: a helper lists the box's subfolder as the host user, another copies it; the box mounts the copy
  read-only", "B95 B35 box mode: a rules folder or subfolder the host user cannot read whole refuses, never counts as
  no rules" (`test/own-files.test.ts`)
- "B95: the setup's argv passes the rules per box folder on as --box-project-rules when the daemon names one"
  (`test/box-mode-from-app.test.ts`)
- "starter B95: --box-project-rules, a folder no one but the host user can change, reaches the daemon's half",
  "starter B95: a --box-project-rules that is ... refuses the start with exit 78 and its sentence, nothing started"
  (`test/box-mode-starter.test.ts`)
- With a real rootless Podman (`npm run test:box-mode`): "B95 box mode: a --box-project-rules folder holding a file
  the boxes' uid owns refuses the start with exit 78, nothing started", "B95: outside box mode the plugin refuses
  AGENTBOX_BOX_PROJECT_RULES when the boxes' uid owns a file in a box's subfolder"
  (`test/box-mode/own-files-owner.test.ts`), "B95 box mode: a helper lists and copies a box's project rules as the host
  user; the box reads them and cannot write its 50-<name>.json" (`test/box-mode/own-files.test.ts`)

### B36

The built-in boxes have one interface (`server/boxes.ts`) and no second copy of the old box command's text protocol.
Only the box module's own files (a fixed list in the test: the interface, the runner `server/box-command.ts`, Podman's
translation `server/podman-boxes.ts`, and the seams of the list, the jobs, the steps of a box, its lock, the image, the
host's own files, the agent rules, the attachment folders and the seccomp profile) import the runner and the seams;
every other shipped file imports only the interface. Fixed exceptions, each with its reason in the test, keep the
runner for the host's own programs: `server/setup-facts.ts` (`podman info`, with its argv and reader from Podman's
translation), `server/git-identity.ts` (the host user's Git name and e-mail), `server/box-mode-setup.ts` (the setup's host programs) and `server/login-path.ts` (the host user's login
shell for it); `server/host-profile.ts` takes the pure path
check `mountable` from the translation, as the boxes read the host profile and an import of the interface would close a
circle. Outside the translation no shipped code names
the program `podman` (a type's or the setup line's `"podman"` is no program), makes an argv that begins with `ps`,
`ls`, `stop`, `start`, `rm` or `build`, or, in the module and its exceptions, parses a program's output as JSON. The
struck words of the old protocol (`BoxCommandArgv`, `BOX_LIST_ARGV`, `readNamedList`, `NamedList`, `parseBoxList`,
`IN_USE`, `is in use`, `StarterMode`, `STARTER_LINES`, `starterLine`, `notOffered`) stand in no shipped file,
comments too.

**Test:**

- "B36: only the box module imports its internal files; every other shipped file imports only server/boxes.ts", "B36:
  the check finds each breach: an import of an internal file, the program's name, a Podman argv, Podman's output as
  JSON, a struck word" (`test/boxes-interface.tree.test.ts`)

### B37

A box gets no file outside the folders it was given through a hard link in them (ticket B188).
Before *Create Box*, or a start that creates the box, makes the home, the record or the box or changes an owner, every
regular file with more than one link becomes a copy of its own (`DataFolder.ownFiles`): in the project folder outside
box mode while it is still the daemon user's, as the `chown` (B29) gives the box's user every inode in it (what a
change of owner that was cut off left the box's comes back before that, B52: to the daemon user, who had it); in box mode in the project
folder and in Paseo's worktrees folder the box mounts, as the daemon is the boxes' user there.
The copy is written beside the file (mode 0600 until it is whole), gets its content, mode and times, is on the disk
before it takes the file's name, so a power cut leaves no empty file, and is renamed
over it only when the file at its name is still the one copied, with the same size and time.
No link is followed: each folder is opened without following one and its entries are reached through the open folder, so
a file or folder swapped meanwhile leads to nothing outside and ends the job.
The folder is gone over again until nothing was left to copy and nothing had gone away meanwhile, at most five times.
A folder, or a file with more than one link, that belongs to another user and that the daemon cannot read (a rootless
database's data, what a cut off `chown` gave the box's user already) is skipped: the job goes on, and the log names up
to ten of them and counts the rest.
Anything else that cannot get its copy (no space, no right, a change meanwhile, a socket, pipe or device with more than one
link, a folder of the daemon's own that its mode locks) ends the job `failed` as `hard links in the project folder could not be checked or replaced`; the log names the file and an
error's code, never content. That file stays as it was, and nothing of the box is there; copies made before it stay.
The job's limit and the plugin's stop end it too, at the next entry or piece of a file.
A copy the end of the daemon left beside its file goes the next time the folder is gone over.
A project more than 200 folders deep ends the job too, so no tree a box left can use up the daemon's open files.
*Set Up Again* changes no owner; in box mode it does the same for a worktrees folder the box did not mount before,
before the old box goes, and else replaces no link.
A box's home is not looked at: a box links only within one of its mounts, so its home holds no link of its making to a file outside.
What stays open is in docs/security.md, "Box overview and actions".

**Test:**

- "B188: Create Box gives the box's user no file outside the project folder that a hard link in it leads to", "B188 box
  mode: Create Box replaces the hard links in the project folder and in Paseo's worktrees folder, as the box writes
  both as the daemon's user", "B188: a hard link that cannot be replaced ends Create Box before any owner changes, with
  nothing of the box made; once it is gone the next one makes the box", "B188: Create Box goes on past folders of
  another user that the daemon cannot read, as a rootless database leaves them, and the log names them", "B188 box mode:
  Set Up Again replaces the hard links in a worktrees folder the box did not mount before; one that cannot be leaves the
  box as it was", "B188: Set Up Again gives no folder to the
  box's user and leaves the project folder's hard links alone" (`test/built-in-boxes.test.ts`)
- "B188: every hard link in a folder becomes a file of its own, with content, mode and times, also two links of one
  file and a name that is no UTF-8; other files and links stay", "B188: a copy is on the disk whole before it takes the
  place of the linked file", "B188: a copy the end of the process left beside its file goes the next time the folder is
  gone over, and nothing else does", "B188: whatever is swapped or changed while the links
  are replaced, nothing outside the folder is read into it or changed, and nothing is left beside the file", "B188: a
  folder whose files get new links each time it is gone over ends as changed", "B188: a file that cannot get its copy, a
  pipe with two links and a folder that cannot be read say which and why; one out of time ends as ETIMEDOUT; each
  leaves the file as it was", "B188: what another user owns and the daemon cannot read is skipped and named, and the
  rest still gets its copies; one of the daemon's own is refused", "B188: a folder that goes away while the links are
  replaced is no fault, and a tree deeper than any project's ends as too deep, with few folders open", "B188: a folder with a hard link that is moved while the links
  are replaced, also to where was looked already, gets its copies all the same" (`test/data-dir.test.ts`; the other user is one the
  test names, as it has only its own)

### B38

The plugin downloads software for the box image only after the user of the host agreed once (tickets B191, B240). They agree by the
confirmed dialog of *Build Image…* (`agentbox.boxes.image.build`), whether or not that build ends well, or of *Set Up Box Mode…*, noted before the setup starts, as
it copies the data folder; both dialogs name what is downloaded from where and that later builds run by themselves.
What the chosen languages load belongs to it: every dialog that says what an image downloads names their hosts too, those
that offer the choice for what is ticked in them (B53). While the boxes' settings aren't read it says that what the languages
load isn't known. A language chosen later asks for no agreement of its own: *Choose
Languages* names its hosts.
The note is `image-build-allowed.json` in the data folder (0600, `server/build-consent.ts`). Nothing else is an agreement: not a box image that is there,
of whatever version, and not a note that cannot be read or says something else.
`setup.sh on` in a terminal is none: it asks nothing and names no
download.
Before that `BoxImage.fresh`, the one way a box gets a build, ends as `image build not allowed yet` and starts none, so neither a
start, *Create Box*, *Set Up Again*, the plugin's start nor its upkeep builds. The image line's `askFirst` says so, whether or not the image is there. While it is missing then, its
check is red and closes every start (`imageNotAllowed`), and a start refused for it alone hears `BUILD_IMAGE_FIRST`, which leads to *Build Image*; the neutral box's mark
says the same to the starts without a hook (OS7). *Create Box…* opens the build dialog; an image that is there makes a new box without it.
*Update…*, *Update All…* and *Set Up Again…* open it in both cases, as they build.
Afterwards the plugin builds a missing image by itself, also a new version's. A fresh one every week it builds only while
the weekly update is on, whose own dialog says so (B41).

**Test:**

- "B191: until the user agreed once on this host nothing builds the image but the build dialog, whose confirm is kept in
  the data folder", "B191: an agreement stands also when the build it was given for fails", "B240: a box image that is
  there, of whatever version, is no agreement: nothing is built until the user confirmed the dialog once", "B191: a note that
  can't be read or says something else is no agreement", "B191: a build asked for once the plugin stops ends as stopped,
  not as one the user has to allow"
  (`test/box-image.test.ts`)
- "B191: before the user agreed to the image build every start is refused with the way to Build Image and nothing is
  built or made; once agreed, starts build as before", "B191: in box mode the plugin's start and its upkeep build nothing
  before the user agreed; the neutral start file says what to do, and after the build the next tick makes the neutral
  box" (`test/launch-wrap.test.ts`)
- "B240: with an image there but no agreement a project's first box is made from it, and nothing is built"
  (`test/launch-wrap.test.ts`)
- "B240: while an image is there but the user was not asked yet, what builds one opens the build dialog first; a new box is
  made from it at once" (`test/boxes.view.test.ts`)
- "B191: the image's first build closes starts and sends the user to Build Image; with Podman to be put right first, to
  Setup" (`test/setup-checklist.test.ts`)
- "B191: the button notes the agreement to the image build before the setup starts, as its dialog says what is
  downloaded; a press that is refused notes none" (`test/box-mode-from-app.test.ts`)
- "B191: a box not made as the user never agreed to the image build refuses the start with the sentence that leads to
  Build Image" (`test/own-starter.test.ts`)
- "B191: while the user was not asked yet, the setup's step is the build, and Create Box opens the build dialog, which
  says what is downloaded from where and that later builds run by themselves; box mode's dialog says it too"
  (`test/boxes.view.test.ts`)

### B39

How many previews a box gets is one number for the host (`shared/box-settings.ts`, 1 to `PREVIEWS_MAX`, by default 1), checked by
the daemon as it reads it for each `podman run` of a box, *Create Box*, *Set Up Again*, a missing box's start and the
shared box alike; one it cannot read counts as 1, with a log line, and `podmanRunArgv` refuses any other.
A further port another program holds counts as the first one does (B27): *Set Up Again* moves the box with all its ports, and an
update leaves it as it was, with its number of before (B30).
The box's ports are `previewPorts` of its record's port: that port, then the first of the four of `MORE_PREVIEW_PORTS` that
follow from its slot alone (B29). No two boxes share one, the record keeps only the first, and a number that goes down and up
gives the same ones back.
The ports a new box gets lie below those Linux hands out by itself (from 32768), so no service or connection with a port of
the system's choosing takes one (B231).
With one preview the argv is B29's, byte for byte. With more, each port is published as B29's is (`127.0.0.1` alone), the label
`paseo-agentbox.more-preview-ports` names the further ones with a comma between, `PREVIEW_URL` stays the first address and
`PREVIEW_URLS` holds all with a space between, at the base of B34. `no-preview` (B35) leaves out all of it.
The box list takes the further ports only as that label is written for the box's own first port, else the box has its first
preview alone; the answer holds each to `safePreview` (B2), and the tab shows each and opens one only while the box runs and
is not busy (B9). An opened row says when the box has another number than is set.

**Test:**

- "B197 B2: every box's preview ports are its first and the four that follow from it, no two boxes share one, also one of
  the older range beside a new one, and each has an address", "B231: a new box's preview ports lie below those Linux
  hands out by itself", "B197 B27: a box's further previews come from its label only as the plugin writes it, else the box has
  its first one alone", "B197 B2: one unsafe further preview skips the box's entry, and the boxes answer refuses it"
  (`test/boxes.test.ts`)
- "B197: a box gets as many preview addresses as set when it is made or set up again, up and down, the first as before and
  all on 127.0.0.1", "B197: the shared box gets as many preview addresses as set, too", "B197 B27: a further preview port
  that is taken is named, the box's first one when Podman names none of its own", "B197: a number that never comes ends
  Set Up Again as timed out, with the old box as it was" (`test/built-in-boxes-ports.test.ts`)
- "B197: the setting's number is checked on the daemon: a box gets what is saved and valid, else one preview with a log
  line, and the answer lists them all" (`test/boxes-interface.test.ts`)
- "B95 B35: a no-preview file in a box's subfolder makes the box without preview: no PREVIEW_URL, no --publish, no label"
  (`test/own-files.test.ts`)
- "B197 B9: every preview of a running box shows as a line of the opened row; the row's button opens the first, one of the
  opened row's each further one", "B197: a box with another number of previews than set says so in its opened row; one
  without a preview, or while the setting is not read, says nothing", "B197: a further preview port that is taken names
  the other way out, a lower number; the first one does not" (`test/boxes.view.test.ts`)

### B40

*Update* of a box and *Update All* go through one queue (`server/box-updates.ts`), asked for through
`agentbox.boxes.update`. An update is *Set Up Again* (B30) with another image: a click's takes the image that is there
while it is younger than `RECENT_IMAGE_MS` and npm has no newer tools (B42), else a new build; *Update All* builds exactly once, then each of its boxes
takes the image that is there, also one that waits for days. The queue starts each update as a job of its box
(`BoxActions.update`), so one job at a time works on a box, and only that job's lock decides whether the box is free
(B32): no button and no file updates a box something runs in, but *Force Update* the one box it is pressed for (B47).

- **Waiting.** While a box waits, every `UPDATE_LOOK_MS` the queue reads the session files of the boxes that wait, without a call of
  Podman, and starts those no session holds. One in which something runs without a session is tried again at the next look,
  then every `UPDATE_TRY_AGAIN_MS`, as only Podman can tell that.
- **What it waits for.** The opened row of a box that waits until nothing runs in it (`use`) names what still does (B316), read when an
  app asks (`agentbox.boxes.programs`, with the box's name alone): when such a row is opened and then every 10 seconds, only while it
  stands open and its window is not in the background. A box that waits for nothing, or for anything else, is not looked into.
  Named is what the lock's look finds (`runsBesides`, which takes for the box's own what `onlyIdles` does, B32): the oldest three
  (`PROGRAMS_NAMED`), each with its name and since when, and how many more. Where no program runs but a session's file holds the box, the row says that.
  Podman gives three lists, read in this order: `pid etime`, `pid args`, by whose words a program is judged, and `pid comm`, from which the
  name comes. The words and the name are the box's own, and Podman prints a line break in them as it is, so either list may show one program
  as several. The first holds nothing of the box's: how many there are, and since when, comes from it alone, and a line of words is a
  program's beginning only with a pid of that list. A program's words may fill the whole list with such lines, so the work is linear in the lists. The lock's own look stays the harsher one: any line it can't tell keeps the box in use.
  The words may hold secrets: they stay in `server/box-programs.ts`, and neither an answer nor a log line holds
  them. A name is plain characters alone, `PROGRAM_NAME_MAX` at most, and in no log line. A program's chat is not named: a session's file holds no more than a pid.
  What can't be read leaves the row's general sentence, never that nothing runs, with one log line until that box can be read again.
- **At once.** At most `RUN_UPDATES_AT_ONCE` boxes of the run, `UPDATES_AT_ONCE` with those of clicks, so of the
  `BOX_JOB_LIMIT` jobs one stays free for the user's other actions. *Update All* while one builds or swaps, or waits for
  the settings, starts nothing, and is refused (`underWay`) unless that one still builds. While the last one only waits until its boxes are free or for the proxy's CA, a new one
  takes its place (`holdsUp`): one new build, and all boxes, those that waited too, go into the new run. So a box always
  in use holds up no other. When that build fails, those of its boxes that waited before, in the last run or by a click, go
  on waiting as they did (`waited`), but not one whose update failed meanwhile.
- **The boxes of a run** are those of the list at the click, the shared box and boxes without a project too. One without a
  record or whose project folder is gone is passed over and named (`skipped`).
- **Kept in `box-updates.json`:** what waits, how far the run is, and each box's failed update. What the user asks for
  counts once it is written, and is refused (`notSaved`) when that fails; what happened to a box counts at once and is
  written again at each look, and at the plugin's stop, until that works. A file that can't be read is not written over
  and is not taken for an empty queue; one that is no JSON object counts as empty, with a log line. Its entries are read one by
  one: a value this version doesn't know, as another version may write it, costs at most its entry, with a log line. A
  failure then stays with `could not start`, a run in a phase it doesn't know builds anew, a box of the run stays as it is.
- **After a restart** a run cut off in its build builds anew, and one cut off in its swaps goes on with the boxes that
  are left, also when the file could only be read later or an agent started first: that start's *Create Box* only finds the
  box there or has it back (`BoxOutcome`'s `found`), and the queue forgets nothing for it. A job the plugin's stop ended is no failure. The queue goes on
  only once the settings were read and applied, so a new box gets the CA launches get. Until then nothing is built
  either: an *Update All* asked for meanwhile is kept, its boxes wait for the settings (`settings`), and it begins by itself.
- **The proxy's CA** is never taken from a box by an update. While launches are to get one and none can be had (the proxy
  was never reached at this address, or the CA file is gone or can't be used), a box whose container mounts it (`mountsCa`)
  stays as it is and waits (`ca`), without a failure: looked at before a build, and again with the box held alone. No
  such box is tried again until there is a CA (`BuiltInBoxes.caReady`, asked at each look without Podman). A box
  without the CA is updated, and so is every box once the settings name neither a proxy nor a CA file. *Set Up Again* goes
  on without the CA, as someone chose it.
- **Failures.** A box's failed update stays with its reason and time until an update or *Set Up Again* of it succeeds, and
  is not tried again by itself. A build that failed, or an own Containerfile that is not usable, ends the run with that one
  reason, and no further box is touched but one that waited before it. Chosen languages that can't be read are no failed
  build: each box then ends for itself (B53).
- **Ending the waiting** of one box or all leaves them as they are; an update under way ends as it would. A deleted box
  leaves the queue, and one made with its name inherits nothing. An update never makes a container where there is none
  (`BuiltInBoxes.renew`, decided under the box's lock): one that comes for a deleted box after all ends there and the
  queue forgets the box. A *Delete* that ended halfway ends the box's waiting, and its reason stays in the tab.
- **A box that can't be updated** as it is now, without a record or its project folder, is named in the answer (`cannot`).
  Its opened row says why and offers no update, and its row still says when its last one failed. *Update All* is not offered
  when no box can be updated. The folders are looked at one after another, one look at a time, and an answer waits
  `CANNOT_WAIT_MS` for it: a drive that doesn't answer holds no answer, which then says what was found last.
- **A call without an answer** may have been taken all the same. Its notice goes once the list shows so (`withoutTaken`),
  for each action of a box too; until then its row says that it isn't known whether it started, or whether the waiting ended.
- **In the app** a box has one press for it, *Update…*, without tools or versions: in its row while there is an update
  or the last one failed (but for a box without a network, which is restarted first), else in the opened row. How a box
  is with its updates is decided once (`BoxUpdate` in `client/box-state.ts`): a box that waits says for what and can
  stop waiting or, where something runs in it, be forced (B47), and a failure is shown until an update succeeds, while the box waits again only in its opened
  row. *Update* and *Update All* ask in a dialog first, as programs installed in a box go; before the first agreed
  build (B38) they open the build dialog instead. While the plugin can't read what waits (`updates` null) no update is
  offered, and the tab says that it isn't known. *Update All* is offered only while it can start something (`runHoldsUp`); its row
  spins only while something of the run moves by itself, and the list is then read every 2 s, not while all that is
  left is to wait for boxes in use, for the proxy's CA, or for the settings (`settings`) while the queue is on hold.
  The row counts and names the run's boxes alone; without a run it ends the waiting of several clicks at once. It
  stays while the box list can't be read.

**Test:**

- "B40: Update All builds once and updates every box nothing runs in, two at once; those in use wait and follow without
  another build", "B316 B40: with Podman's stand-in, what runs in a box is told only while its update waits for that, each
  program by its name and start, and its arguments reach neither an answer nor the log", "B40: Update takes one box, also one that is in use waits, and a click on one that waits changes
  nothing", "B40: Update All names the boxes it can't update, and starts nothing when there is none it can", "B40: the
  answer names the boxes that can't be updated as they are now; a project folder that doesn't answer holds neither an answer
  nor more than one look", "B40: an update that ends, failed or not, after the box list was read is under way in that answer,
  so its box never shows as gone in the swap", "B40: Update All begins anew while the last one only waits for boxes in use or
  for the proxy's CA, and takes them over; not while it builds or swaps", "B40: when the build of a new Update All fails, the boxes that waited
  before it go on waiting as they did, also over a restart", "B40: a box whose update failed while a new Update All builds
  is not tried again when that build fails too", "B40: a file of another version costs at most the
  entry this one doesn't know, never the waiting of the other boxes", "B40: a run in a phase this version doesn't know builds
  anew while it is under way; one with no box left to wait for has ended", "B40: what
  waits outlives a restart: the box in use is updated once it is free, without another build", "B40: a restart during the
  build begins the run anew with a build, and no box was touched before", "B40: a restart during the swap goes on with the
  boxes that are left, and the one cut off is no failure", "B40: a box that fails doesn't hold up the others; its reason
  and time stay over a restart, are not tried again by themselves, and go with the next success", "B40: a build that fails
  stands once at the run, also after a restart, and no box is touched", "B40: a run whose image went meanwhile and can't be
  built again ends once at the run, not at each box", "B40: waiting ends for one box and for all, and those boxes stay as
  they are", "B40: a deleted box leaves the queue, and a new one of its name inherits neither its waiting nor its failure",
  "B40: a delete that ends halfway is not followed by an update of the box, and its reason stays", "B40: a queue that could
  not be read at the start goes on once it can be, also with a run cut off in its build",
  "B40: the user's own actions go on during a run: a job stays free, and a box with another job is updated after it", "B40:
  a program without a session is asked for seldom, not at every look, and the box follows once it ended", "B40: a click
  that can't be written is refused and changes nothing; what happened to a box is written once that works again", "B40: a
  file that is no queue is none, with a log line; one that can't be read is not written over", "B40: an update is no action
  a request can name", "B40: starts, ends, clicks and restarts in any order: no box is swapped while in use but by
  a Force Update of its own, and each that waits has its turn", "B40: with Podman's stand-in, a box in use is updated once its session ended, over a restart, from
  the one new image", "B40: with Podman's stand-in, a deleted box that still stands in the queue's file is not made
  again", "B40: a box an update would take the proxy's CA from waits for it, is not tried at each look, and follows once it is there, also over a restart; the others go on",
  "B40: with Podman's stand-in, an update never takes the proxy's CA from a box: it stays as it is until there is one, also when that goes during the build; a box without one is updated, Set Up Again goes on",
  "B40: with Podman's stand-in, a box with the proxy's CA is updated without it once the settings name neither a proxy nor a CA" (`test/box-updates.test.ts`)
- "B40: the update RPC takes only its five requests, and the plugin's start goes on with a box that waited", "B40: while the
  settings can't be read a box that waits is not updated, as it would lose the proxy's CA",
  "B40: while the proxy can't be reached and its CA was never fetched, a box that has a CA waits for one and is updated once there is one"
  (`test/boxes-interface.test.ts`)
- in `test/box-mode/set-up-again.test.ts` (B30's test with a real Podman): what `mountsCa` reads, over the socket too
- "B40: a box with an update has Update as its row's one button and what it had before in the opened row; without one
  Update stands there", "B40: a box that waits says so quietly and, opened, for what; its waiting can be ended, and a
  press shows at once", "B40: a box's failed update stays in its row's line, says why under it until closed, and when and
  why in the opened row, also while it waits again", "B40: while a box is updated its row's button is Update, which
  can't be pressed, and it stands there only once", "B40: the waiting of several boxes ends at once also without a
  run, beside what became of the last one", "B40: the row of Update All stays while the box list can't be read, as its
  answer still says how far it is", "B40: Update All stands at the list's head while it can start something: with a
  box it can update, what waits known and no run that moves", "B40: a box that can't be updated is offered no update and says
  why in its opened row; its failed update still shows", "B40: a call without an answer is no refusal once the list shows
  that the daemon took it, and what stands there before speaks of what was asked", "B40: Update All's row says how far it is in one sentence, spins
  only while something moves, and ends the waiting of all", "B40: what became of Update All stands for a day; a failed
  build says once why, until the next run; unknown updates say so", "B40: a refused update says why where it was asked
  for, until closed: at its box, or in a row of Update All's own", "B40: the list is read fast while an update moves by
  itself, else at its usual pace, also while a box in use waits", "B40: the dialogs of Update and Update All say how long
  it takes, what stays and goes, and that work is never cut off; Update All's also what is downloaded and the disk
  space", "B40: every call of the updates the tab can send is one the daemon takes, for one box or all; Update, Force
  Update and Update All ask first" (`test/boxes.view.test.ts`)
- "B229 B40: Update All builds nothing before the settings were read, says so, and goes on by itself once they are",
  "B229 B40: a click on Update All while the settings are just read builds once",
  "B229 B40: a run a restart cut off in its build waits for the settings too, and builds anew once they are read" (`test/box-updates.test.ts`)
- "B229 B40: while the plugin's settings can't be read Update All's row says that it waits for them and, opened, where to look; nothing spins"
  (`test/boxes.view.test.ts`)
- "B316: what holds a box is named by each program's name and start alone, the oldest first, and the rest as a number;
  never an argument", "B316: what a program calls itself in the box is cut and holds no character that isn't plain; a
  start that can't be read is none", "B316: one program is one, whatever line breaks its words or its name hold and whatever
  other program they look like, and none hides another", "B316: whatever Podman prints, a box is held as `onlyIdles` judges it and by nothing
  else, and the answer keeps its form", "B316 B32: what runs in a box is told in time linear in Podman's lists, whatever a
  program's words or name hold", "B316: a box is asked with fixed words but for its name, all windows share one
  look, and what only a session holds is said so", "B316: a list that can't be read says nothing of the box, never that
  nothing runs, and the log says why once, without what Podman printed" (`test/box-programs.test.ts`)
- "B316 B40: the opened row of a box that waits until nothing runs in it names what still does, with since when, or says
  that only a session holds it; unread, its general sentence stands" (`test/boxes.view.test.ts`)

### B41

*Update boxes automatically* (`updates` in `shared/box-settings.ts`: `off`, the default, or `weekly`) begins the run of
*Update All* (B40) by itself, on Sundays at 3:00 in the time zone of the host (`server/box-weekly.ts`), with all of B40's
rules.

- **Once for each Sunday.** The queue's file notes the date of the last Sunday dealt with (`weekly`), by the host's calendar and
  in the same write as the run: not written, nothing began. So a restart or another time zone repeats and loses none.
  However many were missed, one run follows. The date stays while the setting is off.
- **A date more than 8 days ahead** was noted while the host's clock was wrong: it is replaced by the last Sunday at once, nothing
  runs for it, and the next Sunday comes as ever.
- **The limit, on purpose:** after the host's clock was wrong a Sunday may run once more or be left out. Nothing more is
  done about it, as the harm is one build too many or one week's wait.
- **At the earliest `WEEKLY_AFTER_START_MS` after the plugin's start**, then looked at every `WEEKLY_LOOK_MS`.
- **Turned on,** it begins with the next time; those before, or while it was off, are not made up for.
- **Nothing begins** while the setting can't be read: it is looked at
  again. Without the user's agreement to builds (B38) the week is passed over, and the setting says what to press. Turning it on is not
  that agreement.
- **A run that failed,** also for want of a box list or of a box that can be updated, waits for the next week. While an
  *Update All* builds or swaps no second begins, and that week is dealt with; one that only waits gives way (B40).
- **In the app** *Weekly* asks in a dialog first, which says that each week an image is downloaded and built, and from where
  the languages chosen now come (B53); *Off* is
  saved at once. That dialog and the one that turns on the snapshots go once the settings can't be read any more, and never come back
  unasked. Under the setting stand the last time with what became of it and the next, given by the daemon as
  instants and written in the reader's time zone ([daemon-time-zone](../classes/daemon-time-zone.md)).

**Test:**

- "B41: its time is Sunday at 3:00 in the host's zone, also in the week of a change to or from summer time", "B41: Weekly
  updates all boxes once at its time, says when it ran last and runs next, and again a week later", "B41: a restart just
  before or just after its time leaves one run a week", "B41: times missed while the plugin was off are made up for by one
  run, 10 minutes after its start", "B41: a host's clock set back or forward leaves one run a week, and one that was
  years ahead does not hold it up", "B41: a date noted by a clock years ahead gives way to the last Sunday; nothing runs
  at once, then the next Sunday as ever", "B41: in a time zone further west a Sunday already done doesn't come again, also
  after Off and Weekly", "B41: turned off and on while the clock is a day behind, a Sunday already done doesn't come
  again", "B41: Off, a setting that can't be read, and no agreement to builds start nothing",
  "B41: a run that fails says so and waits for the next week; one that builds or swaps is not begun again", "B41: a box in
  use over two Sundays holds up no other: each week builds anew and updates the others, and it follows once with the newest
  image", "B41: a week whose build fails takes no box its wait, by a click or in an Update All before it",
  "B41: a run that can't be
  noted doesn't begin, and follows once it can; a file from before it holds the queue as ever", "B41: starts,
  ends, clock changes, time zones and saves of the setting in any order: at most one run for each Sunday"
  (`test/box-updates.test.ts`)
- "B41: a settings document from before the weekly update is valid and has it off; one saved with Weekly begins it, and
  its answer says when" (`test/boxes-interface.test.ts`)
- "B41: under Update boxes automatically stand the last run, also one that failed, and the next, or what is missing",
  "B41: the dialog that turns the weekly update on says when it runs, and that it downloads and builds every week", "B41: a
  dialog that turns on the weekly update or the snapshots is dropped once the settings can't be read any more, so it never
  reopens unasked"
  (`test/boxes.view.test.ts`)

### B42

Whether npm has a newer Claude Code or Codex than at the last image build (`server/newest-tools.ts`). The daemon reads
`https://registry.npmjs.org/<package>/latest` for the two packages the Containerfile installs (`TOOL_PACKAGES`), without a
redirect and with nothing of this host in the request.

- **When.** Before each build, which only runs once the user agreed (B38), and by itself at most once per
  `TOOLS_ASK_MS`, counted from the last question of either kind. The time is noted in `newest-tools.json` before the question, so
  a restart or a missing answer brings no second one, and a day that can't be noted is not asked for. By itself only while
  the user agreed and the versions at the present image's build are noted: else there is nothing to compare.
- **What counts.** Each image keeps what npm named right before its build (`newest` in `box-images.json`), not the versions
  in it, so an own Containerfile that sets an older one gives no lasting hint, and a version that comes out during the build
  is newer than it. Once npm names a later version of either package than the present image has noted, no box is up to date
  (`imageCurrent`), and a click on *Update* builds, also with an image younger than `RECENT_IMAGE_MS`. The answer to the
  tab holds neither tool nor version. An older version than at the build is no update.
- **Not known.** Only a version of three plain numbers is taken, from an answer of at most 64 KiB within
  `TOOLS_ANSWER_MS`. Anything else is one log line, no error in the tab, and leaves what npm named before; a build goes on without. An image
  without noted versions is compared with nothing.

**Test:**

- "B42: a newer version at npm shows Update available at every box, without a tool or a number, also over a restart",
  "B42: nothing is asked before the user agreed to the image build, nor while there is no image to compare with",
  "B42: after the agreement each package is asked for at most once a day, over restarts too, with nothing but its
  name", "B42: a day that can't be noted is not asked for", "B42: an update ends the hint at its box and Update All at
  every box, also with an own Containerfile that sets an older version", "B42: with the image younger than a day, a
  newer version alone has Update build", "B42: no answer or one that is no plain version changes nothing, in either
  direction", "B42: an older version at npm than at the build, as after one taken back, is no update", "B42: the
  versions are read before the build: one that appears while it runs counts as new", "B42: a build npm gave no version
  for is made all the same, and nothing is taken for newer than it", "B42: npm is asked once a day also where the
  plugin never runs for an hour", "B42: the versions are noted also when Podman gave no list of its images right after
  the build", "B42: a clean-up that began before a build ended leaves what was noted for its image", "B42: the plugin
  asks npm itself, at the build the user agreed to and not before" (`test/newest-tools.test.ts`)

### B43

The files of a box (`server/box-files.ts`, `server/box-files.mjs`, `shared/box-files.ts`; why it is built this way:
[Security](../security.md#box-files)). The daemon opens, writes and removes no file of a box.

- **One program in the box does all of it,** as the box's user (`1000:1000`), started by the one Podman argv
  `podmanFilesArgv` makes, which holds the box's name and nothing else of a request. It imports only Node's own modules,
  and starts nothing but the box's own `/usr/bin/tar` with fixed words (`pack`), which gets the names on its input.
  The request comes on its input with its length in front; the answer is one line of JSON. It ends by itself
  `PROGRAM_MS` after the request, however long Podman took to start it, Podman's run after `RUN_MS`, both within the time Paseo gives
  a call; a request that does not come whole ends it as long after its start. Nothing of a call goes on after its answer: a deletion has only a few calls (`AT_ONCE`) under way at any time, as those
  that were begun still happen when the program ends. Each call is a run of its own, so a
  long transfer holds the box for no more than one part at a time (B32).
- **Many entries go in calls of a set time.** A call deletes or moves entries of one folder in turn (`agentbox.files.entries`),
  begins with none after `SPELL_MS`, or a third of the time it has left if that is less, and says how many it came to and which of them stayed and why; the app asks again for
  the rest, and *Cancel* ends between two calls. A call whose time (`PROGRAM_MS`) ends at one entry answers with those before it
  (`late` only at the first). A folder that can't go whole is `partly`, as some of it may be gone; one that may not leave its own folder stays with all
  in it (`denied`). Uploads go one after the
  other, and a refused one holds up none after it. A call whose answer does not come ends them all and says that more may be done
  (`unread`). Downloads of several files go the same way, except that one whose answer does not come is only not downloaded; each is handed
  over for saving once all of it is there, at least `SAVES_APART_MS` after the one before, at most `DOWNLOADS_MAX` at once. An archive is made within one call or not at all (`tooMuch`).
- **Folders go up in the same way** (`agentbox.files.put`): folders and whole small files in turn, at most `TREE_MAX` and one part of
  data a call, a folder before what is in it, a larger file part by part as any other. Each thing's folder is found anew from the
  place on, so no link on the way is followed. A folder that is there is as good as made; each file goes the way of an upload, over
  a plain file only with its own `replace`. What is refused is told by its place in the request and holds up nothing else; what lies in a
  folder that was refused has that folder's reason. What `replace` is set for was looked up before (`agentbox.files.there`)
  and named in the dialog; a file that came to be there since stays (`exists`), and so does the first of two that go up under one name.
  What is picked while something else is under way (an action, or a question of an upload) is not uploaded: a notice of its own says so,
  beside what became of that. Once the screen is left nothing goes up. A `node_modules` or `.git` (`LARGE_FOLDERS`) below a picked or
  dropped folder goes only after a dialog that names it.
- **An archive says what it lacks.** `tar` ends well (exit 0 or 1) also without a socket, without what went below a marked folder before it came to it, and
  with a file or folder that changed while it was read. The answer names each (`notWhole`: `socket`, `gone`, `changed`), at most
  `PACK_NAMED_MAX` names a reason, each at most `PACK_NAME_CHARS` of its end, and counts the rest; the screen says it under the
  folder's row, beside what became of any other action, until it is dismissed or the folder left, deleted or moved away. Once a folder is
  renamed, what is told of it or a folder in it, what is on its way out of it, an open dialog and the screen itself have its new
  name (`renamedIn`), and so do the progress, the outcome and the next request of an action that began before the rename ended.
  What was told of an entry that had this name before, and is gone, is told no more. A marked entry that itself went before `tar` came
  to it (`gone`), what `tar` can't read, a word of it the program doesn't know, and sockets alone are a refusal, without an archive. A pipe and a
  device are in the archive as such. One that holds everything has the plain answer.
- **The request names** a place (`project`, `worktrees`, `home`) and single names below it (`isEntryName`: no `/`, no NUL,
  not `.` or `..`, at most 255 bytes; at most `PATH_MAX` of them). The place's folder comes from the box's record. Anything
  else runs nothing, whether Paseo checked the input or not.
- **No link is followed:** the folder a request names is its own real path, and a file is opened with `O_NOFOLLOW`
  and read only when it is a plain file. Rename, move and delete work on the link itself, a deleted folder's links go
  without what they point to, also one that takes a folder's place while it, or what is in it, is deleted (each is held open and reached through that; one moved elsewhere meanwhile is emptied there, and the answer says that not all went), and an archive holds a link as a link.
- **Nothing takes another's place unasked.** A rename, a move, an archive and a new folder never replace anything: a file takes its
  name by a hard link, which fails where something is, and only where the kernel or the file system allows none it looks and then
  renames. What can't leave its folder is not left in both. A folder never goes into itself, and nothing leaves its place. An archive goes the way of an upload, which goes, part
  by part, into a file of its own beside its place (`.agentbox-upload-…`) and takes its name in one step once it is whole, over a plain
  file only with `replace`, which the app sends only for files its dialog named; what is to replace one is mode 0600 until then. An upload given up is removed at once, one cut off at
  the next upload into that folder a day later.
- **An upload goes on over a lost connection** (`untilAnswered`). A part that got no answer, or for which the box had no time, is
  sent again with a pause before it, `AGAIN_TIMES` times at most, and the screen says that it waits; *Cancel* ends that too. What is
  answered, but with an error or that the box had no time, only `ANSWERED_TIMES` times. The call
  before may have done nothing, a part of it or all, or still be at it: marked as sent `again`, a part is written over what is there of
  it, and one that is there already is done. A last part finds its file in its place by the mark the part before was answered with
  (device, number and the time it was made), one that is the whole upload by what the file holds; any other file there stays another's.
  A file of one part whose place holds something changed since the upload was first sent is refused (`changed`), as that may be the
  upload itself, worked on since. Given up while the last part has no answer, the upload is only called given up when what came of it
  could be removed (never for one of a single part, which a call still on its way makes anew); else the screen says to look whether the file is there. The late first of the two ends nothing. Any other refusal ends the upload at once.
- **A file is read as it was at the first part:** another file, size or time at a later part ends the download, as does a size
  over `FILE_MAX_BYTES`.
- **The largest file** is chosen in the boxes' settings (`FILE_LIMITS_MB`, 100 MB unless set). The daemon decides at a file's first
  part, both ways: a larger one is refused (`tooBig`) before anything of it is written. While the settings can't be read, the limit is the one last read.
- **Claude's and Codex's own files** (`.claude*` and `.codex*` at the home's top) are neither listed nor read, changed, made or
  taken as a new name, whichever of a request's names is one of them. A list says that some are there.
- **The answer is the box's word:** at most 4 MiB, read by a strict schema (`fileAnswer`), else the call fails and nothing of
  it is kept. Names show on one line (`shown`), and a download is saved as `application/octet-stream` under a name of
  `downloadName`; no client file but `client/box-files-transfer.ts` reaches for the page to pick or save one, or to take one that is
  dropped. While the screen is open, files dragged where nothing takes them, also over a dialog, do nothing, so the browser doesn't open them.
- **The log** has one line for each finished or refused change (what, box, place, and why it was refused) and one when Podman failed,
  never a name of a file.
- **The tab of a workspace** (`client/box-files-panel.tsx`) is the same screen (`BoxFiles`) for the box of the workspace's project, found by all
  projects as in *Boxes* (`boxToShow`): where two share the folder name, none is shown. It begins where a place the box answers holds the
  workspace's folder (`beginAt`), and sends that folder nowhere. While something runs, an upload waits for an answer or a failure isn't
  dismissed it reports unsaved work to Paseo, which then keeps the tab mounted within its workspace and asks before it closes; so long the box
  shown stays, also when the project's box can't be told any more. Without Podman's answer no place is offered.

**Test:**

- (`test/box-files.test.ts`, on real files, the program run as in the box)
  - "B43: the program for a box's files is server/box-files.mjs as it is, and imports only Node's own modules"
  - "B43: a folder's list has folders first, then by name, with kind, size and date; links and names that are no text are told apart"
  - "B43: nothing follows a link: not the folder asked for, not one on the way, not the file, whatever is done"
  - "B43: a deleted folder goes with all in it, but never with what a link in it points to"
  - "B43: a file is read in parts, each from the same file as the first, and one that is no file is not opened"
  - "B43: an upload shows under its name only once all of it is there, and takes a file's place only when asked to"
  - "B43: a file made under the name while its upload ran stays, and the upload is refused without a rest"
  - "B43: a part that does not follow the ones before it ends the upload, also one a link took the place of"
  - "B43: a part sent again, as its answer was lost, is taken whether the box had none, some or all of it, and the late first of the two ends nothing"
  - "B43: a last part sent again takes no other file for its own, whatever that holds"
  - "B43: an upload of one part and folders sent again say what is there already is done, also while the first call is still at it"
  - "B43: a part sent again never takes the place of a file that was worked on since the upload was first sent"
  - "B43: the call before may put the file in its place at any point of the one sent again, which then says it is done"
  - "B43: a batch sent again goes on with the hidden files the call before left, and leaves none"
  - "B43: what a cut-off upload left goes at the next one in its folder, a day later at the earliest"
  - "B43: folders and small files go up in one request, each on its own: a folder that is there is filled, a file is replaced only when asked to, and no link is gone through"
  - "B43: what is there of the paths asked for is told with its kind, and nothing behind a link"
  - "B43: a new name never takes the place of what is there, for a file as for a folder"
  - "B43: several entries are deleted or moved in one request, each on its own: what can't be stays and is named, and nothing takes another's place"
  - "B43: an entry that can't leave its folder is not left in both, and a folder that can't go whole is told apart from one that stayed"
  - "B43: a deletion whose time is over goes on with no more than the few calls under way, which the program's end waits for"
  - "B43: a deletion never goes through a link that takes the place of a folder it is in"
  - "B43: a deletion never goes through a link that takes the place of the folder its entries lie in"
  - "B43: a folder that is moved elsewhere while it is deleted is not said to be gone"
  - "B43: a request that reaches the box when its time is over does nothing, and one that is late has only what is left"
  - "B43: a request for many entries that takes too long at one of them says how far it came, so the next begins with that one"
  - "B43: a request for many entries begins with none of them once its time is over, and says how far it came"
  - "B43: a request for many entries that has only a little time left begins with none it may not end"
  - "B43: marked entries go into one archive, links as links, which shows only once it is whole and never over what is there"
  - "B43: a socket, which tar leaves out, is named as not in the archive, by its path and only so many, the rest counted; a pipe is in it"
  - "B43: what goes or changes while tar packs it is named as not in the archive or perhaps not whole in it"
  - "B43: an archive tar could not read all of, or of which it says what the program doesn't know, is refused, and nothing of it is left"
  - "B43: an archive that takes too long is given up in time, without a rest"
  - "B43: Claude's and Codex's own files in the home are not listed, read, changed, made or taken; elsewhere such names are files as any"
  - "B43: the program answers once the whole request is there, without its input's end, and ends by itself in time"
  - "B43: every request runs the same command in the box, as its user and from its top folder; a name is in no argument and no log line"
  - "B43: a place is only one the box's record has, its home without a record too, and a box that is not there or does not run is told"
  - "B43: the home is the box's own, asked for as the place whose Claude and Codex files are kept"
  - "B43: what a box prints that is no answer is none, and why nothing ran is told from the box's state"
  - "B43: what an archive lacks reaches the app only in its form and bounds, never the log; an answer without it is whole"
  - "B43: a request that is not one of the form runs nothing, whether Paseo checked it or not"
  - "B43: a large file goes both ways in full parts; one over the limit the boxes' settings set goes neither way, and one under way goes on by the limit it began with"
- (`test/box-files.view.test.ts`)
  - "B43: the places of a box lead to its folders, each with where it lies"
  - "B43: a workspace's tab shows the box of its project, found by all projects as in Boxes, or says why there is none"
  - "B43: a workspace's tab begins in the workspace's own folder, a worktree in its own, and with the places where none holds it"
  - "B43: a workspace's tab opens its folder once, and tells Paseo while an upload runs, so the tab stays and asks before it closes"
  - "B43: a workspace's tab keeps its files while they hold something, also when the project's box can't be told any more"
  - "B43: a project's box that was never made is offered to be created in Boxes, and a box that is missing or stopped is asked for again by itself"
  - "B43: a folder's rows open the folders and offer files for download, never a link or a thing that is no file"
  - "B43: what a list leaves out is said, and an app that can't pick or save files says so instead of offering it"
  - "B43: why nothing is shown stands in plain words, and only a box that is gone or stopped leads to Boxes"
  - "B43: a name shows on one line without what would turn it round, and goes back to the box as it came"
  - "B43: the way up ends at the places, and a folder is called as its place or by its name"
  - "B43: an upload asks before it takes the place of a listed file, and Delete says what goes, each with every name"
  - "B43: what is marked goes only to another folder of its place, and never into itself"
  - "B43: what is marked can be downloaded once it is only files; else the screen names both steps with Compress…, or says that a thing can't be downloaded, and an app that can't save offers nothing"
  - "B43: at most 50 files are downloaded at once, as Chromium keeps no more waiting while it asks; with more the screen says so and names both steps with Compress…"
  - "B43: an archive is offered the name of its one entry or of the folder, and never one that can't be used"
  - "B43: many entries are asked for again and again until all are dealt with, and Cancel ends between two calls"
  - "B43: of several uploads a file that is refused holds up none after it, and Cancel and a lost answer end them all"
  - "B43: of several downloads a file that is refused holds up none after it, and Cancel and a lost answer end them all but keep what was saved"
  - "B43: of several downloads a file this app can't save holds up none after it, and is counted and named with words of its own"
  - "B43: several downloads reach the browser so far apart that Chromium, which takes ten within a second, drops none"
  - "B43: what became of several things says how many were done, also after Cancel, and each reason why others were not"
  - "B43: an archive that lacks something says so with its name, what is not in it and why; one that holds everything says nothing"
  - "B43: what an archive lacks and what became of another action stand side by side, whichever ends first, until each is dismissed"
  - "B43: what an archive lacks is told no more once its folder is deleted or moved away"
  - "B43: once a folder is renamed, what is told of it or a folder in it and what is on its way out of it go along, and so does the screen"
  - "B43: what is on its way to another folder has its new name there once it is renamed; a refused rename changes nothing"
  - "B43: a rename that ends while entries are deleted leads how that goes on, what becomes of it and its next request to the new name"
  - "B43: a rename that ends while files are moved, uploaded or downloaded leads the next request to the new name"
  - "B43: a rename that ends while a dialog is open or another rename runs gives what they are about its new name"
  - "B43: once a file takes the name of one that is gone, what was told of that one is told no more, and each notice is dismissed alone"
  - "B43: a size reads in steps of 1024, rounded down, so a file at the limit never seems over it"
  - "B43: the largest file is one of a few sizes, 100 MB unless chosen, and what is over it names the setting as it stands in Boxes"
  - "B43: a file goes up and comes down part by part, unchanged, an empty one too"
  - "B43: an upload that is refused, given up or fails leaves nothing of it in the box; a refused name or size is never sent"
  - "B43: an upload whose connection is lost, or whose box had no time, waits, says so and goes on at the same part, and Cancel ends the wait"
  - "B43: what is answered with an error or no time again and again is soon taken at its word, a lost connection is not"
  - "B43: an upload given up while its last part has no answer says so only when nothing of it can be there"
  - "B43: folders that go up while the connection is lost go on with the same batch, told that some of it may be there"
  - "B43: a download gives nothing when a part is refused, is not the size the box said, or it is given up"
  - "B43: each upload has a number of its own, in the form the box takes"
  - "B43: folders go up with all in them, many small files in one call, a large one part by part, each unchanged"
  - "B43: of folders that go up, what is refused holds up nothing else, and a refused folder gives its reason to all in it"
  - "B43: of two files that go up under one name the second is told as there already, never put over the first"
  - "B43: what is picked while something else is under way is told as not uploaded, beside what became of that, and nothing is done once the screen is left"
  - "B43: what was picked but not uploaded is named alone, else counted"
  - "B43: Cancel and a lost answer end an upload of folders, and what was put there before stays and is counted"
  - "B43: before folders go up, only files that would take another's place are named, and nothing in a new folder is asked for"
  - "B43: what is dropped is read folder by folder, several at once; node_modules and .git below one wait for an answer"
  - "B43: a picked folder comes with its folders, each before what is in it, and its large ones apart"
  - "B43: files dragged over the screen are taken only where they can go, and never open in Paseo's place"
  - "B43: folders go up only once large ones in them and files they replace were asked about, by the names of then"
- "B43: through the plugin, each call of the Files screen reaches the box it names, and one that names none runs nothing"
  (`test/boxes-interface.test.ts`)
- "B43: a file reaches or leaves this device only through client/box-files-transfer.ts, as bytes of no kind"
  (`test/client.tree.test.ts`)
- "B43 with a real Podman: files go into a box and out of it unchanged, as the box's user, and no link in it leads to the host's; also over Podman's socket" (`test/box-mode/files-of-a-box.test.ts`)

### B44

How much memory a box may use is one of the fixed numbers of `BOX_MEMORY` (`shared/box-memory.ts`, 2 to 64 GB, by default 6): one for all boxes and, by box name, one of its own, both in the boxes' settings document, which the daemon checks as it reads it.
A document it can't read counts as the default where a box is made (*Create Box*, *Set Up Again*, a missing box's start) and changes nothing at a box that runs.
The number reaches Podman only through `podmanRunArgv` and `podmanMemoryArgv`, which refuse any other, and is only a ceiling: nothing of it is reserved.
The swap follows it: as much again.

A box that runs gets another number without a restart, by a look (`server/box-memory.ts`): the daemon reads what is chosen, which boxes run and what each uses and may use, and has `podman update` change those that differ.
What a box uses and may use are the kernel's own numbers (`server/box-cgroup.ts`): `podman container inspect` says where the box's control group stands, and the daemon reads its files, taking only whole numbers.

- **When.** At once when the settings are saved; `MEMORY_LOOK_MS` after the plugin's start, after each start in a box, after each box action (Podman before 5.1 starts a box with its number of before) and after a boxes answer that found a box without its number.
  Again after as long while a look could not do all; a number Podman refused is tried again only by the next of these, and a box that can't be read is tried for `UNREAD_LOOKS` looks in a row, then one log line says that its limit stays.
  With nothing left to do there is no look.
  Looks never overlap, and one asked for during another sees what was saved since.
- **Never too low.** A lower number is given only to a box that uses at most `MEMORY_FITS` of it, as the kernel ends programs of a box over its limit; until then the box keeps the one it has.
  What a box uses is what its programs hold: their own memory and what they share, such as a database's buffers, also what Linux swapped out of it (`memory.swap.current`, without what it read back since, `swapcached`, which is in memory too).
  A kernel that doesn't count the swap has no such file: then only what is in memory counts.
  Files the kernel keeps in memory to read them faster don't count, it gives those back by itself.
  A box whose numbers can't be read keeps its limit, and holds up no other: where Podman ends at one box without a word about any, each half of them is asked about alone, down to that box, with `CGROUP_CALLS` calls at most.
- **The other limits stay.** The same call names the limit of the processes, which Podman before 5.4 otherwise sets back to its own.
- **Said.** The boxes answer has each running box's numbers as they are at that answer, and the limit Podman refused, if one.
  One function (`memoryState`) judges them for the daemon and the app: an opened row names the number chosen as the box's only when the box was seen with it, else what it has and what comes next, or that it can't be read.
  What Podman refused (before 4.4 it can't change a running box) one log line says once and *Set Up Again* solves; an action at the box ends it.
- **To choose from** are the numbers up to the host's memory, and always the one chosen now.
- **Ran out.** Where memory ran out, the box's own at its limit or the host's, the kernel ends programs and counts them per box since its start (`oom_kill` in `memory.events`).
  The opened row says how many.
  The row itself, also while the settings can't be read, and the box on the *Resources* screen (B45), say *Ran out of memory* for a day from when the plugin first saw the number, or until the box has another limit, also when it gets the old one back; only a higher number is news again.
  The opened row also says when the plugin first saw the last of them (*first seen*), as the kernel names no time.
  For that the daemon keeps per box the highest number, since when and with which limit it saw it (`server/box-ran-out.ts`), in `box-ran-out.json`, so a restart of the plugin doesn't begin that day anew (B316).
  The file names the start of the host it is of (the kernel's `boot_id`), as the numbers of the control groups begin anew with the next; what is noted of another one does not count.
  Where the file is missing or can't be used, or the host's start can't be told, a box's first number in the first `UNKNOWN_FOR_MS` is one of before: it is said without a time and is no news. So is one whose time is still to come, as the host's clock was set back.
  A file that can't be used, and one that can't be written, is one log line each; the plugin goes on with what it knows.
  A box started again has another control group and counts from nothing; of two windows' answers the one read first and done last changes nothing.
  Where the kernel does not say, nothing is said.

**Test:**

- "B246: a limit is one of the fixed ones, for all boxes or for one; a document from before it reads as 6 GB for all",
  "B246: Podman's update names the memory, the swap with it, the processes' limit as at the box's start, and the box; no
  other number gets through", "B246: Podman is asked where the running boxes' control groups stand, and only the group it
  made for a box counts", "B246: what a box uses is its programs' own memory and what they share, never the files the
  kernel can drop; one that can't be read has no numbers", "B246: a limit saved reaches each running box that has another,
  at once and without a restart; a stopped one gets it in the look after its start", "B246: a start asked for while a look
  is planned gets one of its own after it", "B246: a box that uses too much for a lower limit keeps the one it has, the
  answer says so, and it gets the new one once it uses less", "B246: whatever is chosen and used, no box gets a limit it
  does not fit in, and after a look the answer says of each running box whether it has its limit, and why not", "B246: a
  row never says that a running box has a limit it was not seen with", "B246: a limit above the host's memory is as good as
  the host's, and is not set over and over", "B246: a box Podman does not change is named as refused, with one log line,
  and is tried again at the next look only; an action at it ends that", "B246: what could not be read or done for a moment
  is done at a later look; without Podman none comes", "B246: a box that can't be read is asked about again a few times and
  holds up no other; then one log line says its limit stays", "B246: a box that is gone when Podman is asked where the
  boxes stand keeps none of the others from their limit", "B246: a box at which Podman ends without a word about any keeps
  none of the others from their limit, and the looks for it end", "B246: looks never overlap, and one asked for meanwhile sees what
  was saved since" (`test/box-memory.test.ts`)
- "B246: through the plugin, a box is made with the memory chosen for it, a new choice reaches it while it runs, and
  settings that can't be read change nothing", "B246: after a start in a box and after an action at one a look comes, as a
  box started again may have its limit of before" (`test/boxes-interface.test.ts`)
- "B246: an opened row says how much memory its box may use, and of a running box that does not have it what it has and what
  comes next; nothing while the settings are not read", "B246: the limits to choose from end at the host's memory, but the
  one chosen stays; the dialog starts at the box's own choice and saves only that box's" (`test/boxes.view.test.ts`)
- "B44: what Linux swapped out of a box counts for whether a lower limit fits, as its programs hold it still", "B44: what
  Linux swapped out of a box and read back since counts once, though the kernel counts it in memory and in the swap"
  (`test/box-memory.test.ts`)
- "B44: programs the kernel ended in a box as memory ran out are counted since its start, and news for a day; where the
  kernel does not say, neither does the answer", "B44: a box started again counts from nothing, also when as many programs
  were ended in it since", "B44: of two windows' answers the one read first and done last changes nothing",
  "B316 B44: when memory ran out in a box outlives a restart of the plugin, so its day doesn't begin anew; a box started
  again counts from nothing", "B316 B44: without the note of before, or with one that can't be used, what is found first
  claims no time and is no news; what comes after it is", "B316 B44: a note that can't be written is one log line, and the
  plugin goes on with what it knows" (`test/box-memory.test.ts`)
- "B44: a box in which programs were ended as memory ran out says so in its row while it is news, before an update it waits
  for; opened it says how many and the way out" (`test/boxes.view.test.ts`)
- "B246 with a real Podman, the host user's and its socket: a running box's memory is read and its limit changed up and
  down, its programs and other limits stay" (`test/box-mode/memory.test.ts`)
- "B44: asked for one box alone, its numbers are those the looks go by, the swapped memory with them, and nothing is
  changed or planned", "B44: a box asked for alone is at rest only by a list read whole that says so; what can't be read
  is unknown" (`test/box-memory.test.ts`)

### B45

The *Resources* screen shows what the host and each running box use, live, and only shows it: a press on a box leads to the *Boxes* tab.

- **When.** The daemon measures only when an app asks (`agentbox.resources`), and never by itself.
  An app asks every 2 seconds, the second time after one, and only while the screen, or its row on the *Overview*, is seen: not from a window in the background, nor while another screen lies over it.
  All windows share one measurement (`RESOURCES_FRESH_MS`).
  Podman runs only to say which boxes run and where their control groups stand, at most once per `RESOURCES_BOXES_MS`, whether it answers or fails, and again after a box action or when a box is gone.
- **What.** The numbers are the kernel's own: Node's for the host, and for a box the files of its control group (`server/box-cgroup.ts`), of which only whole numbers are taken.
  A box's memory is what its programs hold in it, their own and what they share, such as a database's buffers; what Linux swapped out of it is not shown.
  Files the kernel keeps in memory to read them faster don't count, at a box or at the host, as it gives those back by itself.
  The answer holds numbers, box names and whether memory ran out in a box lately (B44), nothing of a program; the daemon keeps only the last one, and what B44 names.
- **How busy** the processor is comes from two answers: each counts the time the processor worked, and the app divides what was added by the time between them.
  A count that went back, as after a restart, and a time in which nobody asked say nothing, never a wrong number.
  Each start of the plugin marks its answers (`start`), and only answers with one mark are compared.
- **Bars.** The last 3 minutes, one bar per 6 seconds, held by the app only while the screen or the *Overview* is there.
  A bar stands for its time whatever comes after it, so the bars only move to the left.
  A box's memory is drawn against its limit, the host's against all it has, and the processors of all boxes on one scale, of one core at least; only that scale changes bars of before, when the highest of them all comes or goes.
  A processor bar of the host has its two parts where both are known over all of its time, a memory bar where its last answer says both; else it stands in one, as an outline, as while a box comes, goes or can't be read.
  A screen reader hears each figure with what its highest bar is.
- **Lines.** From 640 px on the boxes stand beside the host, from 1040 on at both sides, with a line to each: the more memory, the thicker, and the more work, the faster its dots move away from the host.
  What a line shows stands in figures at its box too, so nothing is lost on a phone, without the frame (N12) or under Reduce Motion, where the dots stand.
- **Overview.** The *Overview* has the host's two figures and how many boxes run in its row *Resources*, by the same answers and rules, as long as that part of the page is seen (`resourcesGlance`, `Glance` in `client/overview.tsx`).
  No other row waits for them, and the row is as high before the first answer and after a failed one. When a later read fails, the figures stay and the row says *Can't be read right now*.
- **States.** A box, or the host, is *Memory nearly full* from nine tenths on; after it a box says for a day that memory ran out in it (B44).
  A running box whose numbers can't be read says so, and the boxes' part of the host's numbers is left out then, as the others' would pass for all.
  While Podman fails, the boxes it named last stand for a minute (`RESOURCES_NAMED_MS`), but for one seen to have stopped.
  Without a list the host's numbers still come, and a row leads to the *Boxes* tab, which says why there is none.
- **Names.** A box has its project's title and mark, or the name the *Boxes* tab gives it (`called`), and its quiet line names the tab (L25).

**Test:**

- in `test/resources.test.ts`: "B45: the answer has the host's numbers and each running box's memory, limit and processor
  time; a limit above the host's memory is the host's", "B45: all windows share one measurement, and Podman is asked at
  most once per span which boxes run", "B45: nothing is measured while nobody asks", "B45: a box that stopped is gone from
  the next answer, and one that started comes right after an action, also when it ends while Podman answers", "B45: a
  running box whose numbers can't be read has none, and Podman is not asked at each answer for it", "B45: without a box
  list, or when Podman does not say where the groups stand, the host's numbers still come; why the groups are missing the
  log says once", "B45: a Podman that fails, or gives no list, is asked no more often than one that answers", "B45: what
  Podman said last stands while it fails, so no box goes from the screen that still runs; one that stopped meanwhile
  does", "B45: what Podman said last stands no longer than RESOURCES_NAMED_MS: then which boxes run is not known", "B45: each start of the plugin marks its answers, so an app can tell two apart whatever their clocks say", "B45: a
  box that went away while Podman was asked, which ends with an error then, takes the others' numbers from nobody", "B45: a
  box at which Podman ends without a word about any takes the others' numbers from nobody", "B45:
  more running boxes than the answer holds are cut, so it still reads", "B45: a processor time of the kernel is read in
  whole ms, and a file without its number gives nothing", "B45: only a path of a container's own control group counts"
- in `test/boxes-interface.test.ts`: "B45: through the plugin, what the host and the running boxes use comes from the
  kernel's files; Podman only says which run"
- in `test/resources.view.test.ts`: "B45: the figures are the last answer's memory and the cores busy between the last
  two; until a second answer the processor is being measured", "B45: what a box used that can't be read, or was not there
  before, is never counted as nothing or as everything else's", "B45: a bar of the host has its two parts only where both are known over all of its time; else it stands in one", "B45: beside the figure stands, for a screen reader, what
  the highest bar is", "B45: a processor time that went back, as after a restart, and a time nobody looked at say nothing,
  never a wrong number", "B45: the answers held are those of the bars, each once; those of another start of the plugin
  begin them anew", "B45: a bar stands for its time whatever comes after it: as time goes on the bars only move to the
  left", "B45: whatever is measured, a bar is never higher than its place, the boxes' part never more than the whole, and
  every text is a number", "B45: the processors of all boxes share one scale, so a higher bar is a busier box, also one of
  before once a busier one comes; an idle box looks idle", "B45: the boxes stand by title, each with its project's mark; a
  folder name of two projects is neither's, a box without a project keeps its own name, and the shared one is called as in
  the Boxes tab", "B45, L25: a box's quiet line says what asks for a look and names the tab a press opens", "B45: from nine
  tenths of its memory on a box, and the host, is nearly full", "B45: more memory is a thicker line, more work faster dots,
  and those of an idle box stand", "B45: beside the host stands a column of boxes from 640 px on, one at each side from
  1040; one box stands at the right, and larger text needs more room", "B45: every line runs from the host's card to its
  box, and its dots away from the host at either side", "B45: the view is worked out in time that grows as the running
  boxes do: 100 and 1000 of them, in answers of three minutes", "B45: the explanation's numbers are those of the bars, and
  it promises no log line that may not be there", "B308: at a glance the host says its memory, its processor and how many
  boxes run, with as many figures and bars before the first answer and after a failed one"
- in `test/overview.view.test.ts`: "B308: the overview leads to Connections and Resources above its tabs, with a line of
  each, and neither holds back a row"
- in `test/connections-page.test.ts`: "B45: a curve with a stream is a faint line as wide as that with dots that move at
  its speed; the next picture goes on where they are, and without speed or under Reduce Motion nothing moves"

### B46

The snapshots of a box (`server/snapshots.ts`, `server/box-snapshots.mjs`, `shared/box-snapshots.ts`; why it is built this way: [Security](../security.md#box-snapshots)).
A snapshot is the box's project folder, its worktrees and its chats as they were, kept on the host in a Podman volume of the box's own.
The daemon opens, writes and removes no file of a box, and none of a snapshot.

- **One program does all of it, in a throwaway container** (`podmanSnapshotsArgv`) with the image and the user of the box.
  It has no network, no right of the host's, no writable file system but the volume, and only the box's own folders, writable for no job but *Restore…*.
  Its name is the box's, so two never run for one box: one that an earlier start of the daemon left is waited for while it runs, else removed.
- **It follows no link in the box's folders,** which could lead into the store or from one folder into another: each folder on the way to a file is opened by itself, never through a link, and what is done there is done in the opened folder (`reach`).
  So what the box puts in the place of a folder meanwhile changes nothing outside it.
- **Nothing is lost.** Nothing in the box's folders is overwritten or removed that is not in a snapshot as it is, also when it changes meanwhile: it is looked at once more right before.
  So *Restore…* begins with a snapshot of now, without which nothing is changed, and then goes through past its limits.
  Each file is written beside its place, its pieces checked, and takes its place in one step.
- **Left out** are Git's own folders, files over `SNAPSHOT_FILE_MAX`, and what a command makes again: known folders such as `node_modules`, a Python environment, a folder with a `CACHEDIR.TAG`.
  What a snapshot leaves out is never touched when one is brought back, and neither is what it could not read.
  Only what is not there counts as gone, also a file or worktree that goes away meanwhile; what can't be looked at, for whatever reason, counts as not read, and is said so.
  What stays as it is, since something a snapshot doesn't touch is in its place, is counted before *Restore…* as after it.
  Of the home only the chats are held (`.claude/projects`, `.codex/sessions`), and only missing ones come back.
- **They never pile up.** Of those taken by themselves the latest `SNAPSHOTS_LATEST` stay and the last one of each of the latest `SNAPSHOTS_DAYS` days, by the host's calendar; the user has at most `SNAPSHOTS_OWN_MAX`.
  Together they take at most what the setting says, counted in whole blocks of the disk, pieces that several hold once.
  At that limit the oldest taken by themselves go, but only when that is enough, and never the newest three or the user's own; else the new one is none.
  None is taken with less than `SNAPSHOT_FREE_MIN` free on the disk, or of more than `SNAPSHOT_ENTRIES_MAX` files and folders.
  One cut off is none, and leaves nothing behind.
- **By themselves** they are taken only while the setting is on, in boxes that a session is in, one box after another, an hour after the newest at the earliest.
  While the settings can't be read, none is taken. A list of boxes that can't be read is not one without a box in use: it is asked for again after `SNAPSHOTS_LIST_AGAIN_MS`.
  One that was refused is tried again after `SNAPSHOTS_AGAIN_MS`, with one log line for each reason, and the screen says so until one is taken, also the one before *Restore…*.
  The app's own Git in a box asks for none.
- **One job per box at a time.** What was asked for goes on without the app, which hears how it stands and how it ended with `agentbox.snapshots`.
  A list that couldn't be read is read again when the app asks more than `SNAPSHOTS_READ_AGAIN_MS` later; how the user's last job ended stays said.
- **Whose they are.** The volume holds a mark of the project folder; another project whose box gets the name sees none of them.
  They go with *Delete Box* and its data, and with nothing else: a job that runs in that moment is ended first, but one that brings one back goes through.
- **The log** has one line for each that was taken, brought back or deleted, and for each failure: numbers and Podman's words, never a name of a file.

**Test:**

- (`test/box-snapshots.test.ts`, on real files, the program called as a function)
  - "B46: the program of the snapshots is server/box-snapshots.mjs as it is, imports only Node's own modules, and starts nothing but sync"
  - "B46: a snapshot brings back what was changed, removed or made since: files with their rights, links and folders"
  - "B46: a snapshot costs only what is new: each piece once, whatever file holds it, and nothing when nothing changed"
  - "B46: a file is read again only when it may have changed: one just written, or with another stamp or size"
  - "B46: what a command makes again, Git's own folder and a file too large stay out of a snapshot, and are not touched when one is brought back"
  - "B46: nothing is overwritten or removed that is not in a snapshot as it is, also when it changes while one is brought back"
  - "B46: a file that changes while its older content is written beside it stays as it is"
  - "B46: a file made since that changes right after it was looked at is not removed"
  - "B46: a file or link comes back where a folder stands now, unless that holds what no snapshot has"
  - "B46: a link the box puts in the place of a folder leads a snapshot and a restore nowhere, least of all into the store"
  - "B46: what can't be looked at is said to be so, never taken for gone: nothing in it is removed later, or counted as brought back"
  - "B46: a file nobody may read, and one that goes away while a snapshot is taken, are left out, and the rest is in it"
  - "B46: a worktree that goes away while a snapshot is taken is not in it, and is no reason for none"
  - "B46: a group that can't be read any more once the restore began stays as it is, and the others are brought back"
  - "B46: a change of folders alone is one: an empty one that is gone or new, and other rights; a file in a worktree's place stays"
  - "B46: each name of a file with several is brought back, and a snapshot with as many entries as there may be can be compared"
  - "B46: other rights of a file with two names are set back once, and count for both"
  - "B46: of the chats only those come back that are missing; none is changed or removed"
  - "B46: each worktree is brought back by itself; one made since is not touched, and only what was asked for changes"
  - "B46: automatic snapshots never pile up: the latest 6 and the last of each of the latest 7 days stay, the user's own all of them"
  - "B46: at the limit the oldest automatic ones make room, but the newest 3 and the user's own stay; one that does not fit then is none, and takes no space"
  - "B46: bringing one back begins with one of how it is now, for which the one asked for never makes room, and then goes through whatever its limits"
  - "B46: none is taken with little left on the disk, with too many entries or past its time, and nothing is left of one cut off"
  - "B46: a piece that is damaged brings nothing back: the file it belongs to stays as it is; a list that is damaged says so"
  - "B46: a folder nobody may write into is brought back too, with its rights, and names that are no text"
  - "B46: whatever is done to the folder, a snapshot brings it back whole, and the one from right before undoes that"
  - "B46: the snapshots of another project folder, whose box had the name before, are neither shown nor brought back, and stay as they are"
- (`test/snapshots.test.ts`)
  - "B46: the container has the box's image, user and folders and its snapshots, no network, rights or writable file system, and may write into the folders only to bring one back"
  - "B46: the first look reads the snapshots; the app hears at once that they are being read, and then what there is, what they take and what they may take"
  - "B46: one job of a box at a time, for each its own words at the end; a box that is none and what no app would ask get nothing"
  - "B46: what kept a job from being done is said as what it is, and the snapshots known stay; the log has Podman's own words, never the program's"
  - "B46: a container of an earlier start of the daemon is removed when it does not run, and waited for when it does"
  - "B46: by itself one is taken only while that is turned on, of boxes at work, an hour after the newest, and one box after another"
  - "B46 B319: a list of boxes that can't be read is not one without a box in use: a minute later it is asked for again, until it is there"
  - "B46: one by itself that finds nothing changed waits for the next look; one refused is said once and tried an hour later"
  - "B46: a box deleted with its data loses its snapshots once nothing is at them: one being taken is ended, one being brought back goes through; and none comes back"
  - "B46: snapshots that couldn't be read are read again when the app asks a little later, and what else failed stays said"
  - "B46: how a job the user asked for failed stays said when the snapshots are then read anew"
  - "B46: after the stop of the plugin nothing begins, neither asked for nor by itself"
- (`test/snapshots.view.test.ts`)
  - "B46: the first row says how many snapshots there are, what they take and when one is taken, and what is being done; each snapshot when it was taken, why and what it takes"
  - "B46: what bringing one back changes stands per folder; only what changes can be chosen, and to begin with only the project folder"
  - "B46: what became of a job is said in its own words; one that failed says what did not happen, and only a restore cut off in the middle that some of it may have"
  - "B46: while something is being done the screen asks every second, else once a minute for one taken by itself"
  - "B46: that none could be taken by itself is said with why, while they are taken so"
- "B46: a snapshot gets the folders the box would get now: the worktrees folder only where it may still be mounted, and none of them where the project folder or the home is gone or behind a link" (`test/built-in-boxes-swap.test.ts`)
- "B46: through the plugin, a box's project folder comes back from a snapshot, one is taken by itself for a box in use once the setting is on, and they go with the box's data" (`test/boxes-interface.test.ts`, with Podman's stand-in, which runs the program as it is)
- "B46: a snapshot by itself is asked for when an agent, a terminal or a command begins in a box, not for the app's own Git" (`test/boxes-interface.test.ts`)
- "B46 with a real Podman: what the box deleted and changed comes back as the box's user had it, from a running box and a stopped one; a link leads to no file of the host's; they go with the box's data" (`test/box-mode/snapshots-of-a-box.test.ts`)

### B47

*Restart* stops the box and starts it again as one job on the same container; a *Stop* or *Restart* that found the box in
use can be repeated with a force, and so can an update that waits until nothing runs in the box. A force ends what runs in
it. Files, chats and preview ports stay, as with every *Stop*.

- **Restart** runs exactly `stop` and then `start` (B27), from its begin to its end with the box alone (B32); a `stop`
  Podman refused starts nothing. Its job file says ` swap`, so a start meanwhile waits for it (OS2). Where the start could not get
  the scope its network needs (OS9), the job ends with that reason before the `stop`, and the box runs on.
- **Force** (`force: true`, only with `stop` and `restart`, B11) is asked for only in a dialog that says what ends and
  what stays. The tab offers it as the row's button after that box's *Stop* or *Restart* ended `inUse`, while that notice
  stands and the box runs. *Set Up Again* and *Delete* have none, and *Update All* and the weekly update never force.
- **What it does.** The job does not ask the sessions, but holds the box as without it: a start that comes meanwhile is
  refused or waits. Before the `stop` it runs one script in the box as its user (`END_PROGRAMS_SCRIPT`): SIGTERM for every
  process but the container's first and the command that one was given, with all that command started, then a wait until
  none is left, `PROGRAMS_END_MS` at most. The end of that command would end the container and so cut off all others in
  the middle of what they do; what it started itself, such as a service of an own image, ends with it as at every *Stop*.
  How the script ends changes nothing: whatever is left ends with the container, also when the
  box does not answer (`ASK_SPARE_MS` more, then the `stop`).
- **A start already past the lock** as a forced *Stop* begins can start the box once more (`podman start`, OS1). So the
  job looks at the box after its `stop` until no session is left, `SESSIONS_GONE_MS` at most, and stops it again when it
  runs. A forced *Restart* ends with the box running anyway: such a start runs in it.
- **Force Update** (B316; `ask: "force"` of `agentbox.boxes.update`, with one box's name) is offered in the opened row of a box
  that waits until nothing runs in it (`use`, B40), without anything having failed before; asked for a box that waits for anything
  else or for nothing, it answers `notInUse` and nothing ends. Its dialog names what ends, as the row does (B40).
  The queue starts the box's update without a look at its sessions, and that job (`BuiltInBoxes.renew` with `force`) takes every step
  of an update up to the box's `stop` first: the image, built where there is no new one, and all it checks. So a build
  that fails ends nothing and is the box's failed update. Then the programs are asked to end with the same script, the box is
  stopped, and stopped again as after a forced *Stop*, and swapped (B30). A paused box goes on first.
- **A force is no part of the queue's file.** It lies in memory (`forced`) until its job begins, which is at once unless the box
  has another job or none is free, and counts only for the wait it was asked for: *Stop Waiting*, a new run that takes
  the box over and a restart of the plugin, also one during the build, end it. The box then waits as any other, so nothing ends in it that nobody just asked for.
  Pressed while the queue itself tries the box again, which the app may still show as waiting, a force is taken too and
  waits for how that try ends: found in use, the forced update follows at once; gone through or ended otherwise, the
  force is gone and ends nothing. Pressed again while it is kept, it is answered `{ ok: true }` and stays as it is.

**Test:**

- "B47: Restart stops and starts the box as one job that holds it alone: in use while a session holds it, and nothing
  stopped where the start could not get its network", "B47: a forced Stop or Restart asks what runs in the box to end
  and then stops it, also while a session holds it; without the force it is in use", "B47: a force whose question the
  box does not answer stops it all the same, five seconds after its programs' time", "B47: a start that was past the
  lock as a forced Stop began starts the box again: it is stopped again, until no session is left", "B47: a start while
  the box is restarted waits and then runs in it, one while it is stopped is refused, with and without a force", "B47: a
  force asks every program of the box but its first process and the command that one runs, with all that belongs to it, to
  end, and waits for them, five seconds at most" (`test/built-in-boxes.test.ts`)
- "B316 B47: a forced update asks what runs in the box to end only once the image is there, then stops and swaps it, also
  while a session holds it; a box that is paused goes on first, in one that is stopped nothing is asked", "B316 B47: a
  forced update whose image build fails, or any step before the box is stopped, ends nothing in it", "B316 B47: a start
  that was past the lock as a forced update stopped the box starts it again: it is stopped again before the swap, until
  no session is left" (`test/built-in-boxes.test.ts`)
- "B316 B40: Force Update ends what runs in the one box that waits for that, a session or a program without one; a box that
  waits for nothing or for anything else is refused and nothing in it ends", "B316 B40: Force Update ends nothing before
  the new image is there, and nothing at all when its build fails", "B316 B40: a Force Update that still waits for its turn
  goes with a restart, with Stop Waiting and with a new Update All; the box then waits for what runs in it as before",
  "B316 B40: a Force Update pressed while the queue itself tries the box again is kept: it ends what that try finds, and
  nothing when the try goes through, ends otherwise or the box waits no more"
  (`test/box-updates.test.ts`)
- "B316 B40: a box that waits until nothing runs in it can be forced, and no other; the press shows at once and can't be
  made twice", "B316 B40: the dialog of Force Update names what ends, that an agent is cut off, that the image comes first
  and what stays; a force is taken once the box moves" (`test/boxes.view.test.ts`)
- "B47: a Stop or Restart that found the box in use offers to force it, as the row's button and in the notice, until the
  notice is closed", "B47: the dialogs of Force Stop and Force Restart say what ends and what stays, and send that one
  box's forced step" (`test/boxes.view.test.ts`)
- "B47 with a real Podman: a forced Restart lets a program in the box write its last before it ends, one that ignores that
  ends with the box, and the box runs again with nothing else in it", "B316 with a real Podman: the programs that keep a
  box from its update are named with their start, and a forced update lets them write their last before the box is
  swapped" (`test/box-mode/set-up-again.test.ts`)

### B48

A box in which no session was for the hours chosen (*Stop idle boxes*) is stopped by the daemon: 24 unless the user chose others or *Off*.
In doubt a box runs on.

- **In use** is a box while a session holds it (B32): an agent's process, a terminal, a service of `paseo.json`, or a command Paseo started.
  Its time also begins anew with a session between two looks (the time of its `sessions/` folder), a call for its files (B43), a Git command of the app's, and each job of the plugin's on it, but one that only found it in use, as an update that waits for it does every few minutes.
- **No use** are programs without a session: a stop ends them, as it frees the host from them.
  Nor is Paseo's own fetch, which runs in the box every 15 minutes while a workspace is open: `AppGit` runs it through `Boxes.fetch`, and the time goes on over it.
  The sessions are looked at right before and after a fetch, so only one that began and ended while it ran is taken for its own, or after one that was killed, until a look finds the file of its session gone.
  None begins in a box that is being stopped, as it would start it again.
- **When.** A look per minute (`IDLE_LOOK_MS`, `server/box-idle.ts`) reads the session files only; Podman is asked only once a box's hours are over, and for one that stands still already once in that time.
  The time counts from the first look that found the box without a session: the plugin's start, or the setting turned on, begins it anew. Fewer hours chosen count what has passed.
  Once Podman answered, what is chosen and the sessions are read again.
- **Never** while the setting is off, while the settings, the sessions or the box list can't be read, or for a box with *Keep Running* (`keepRunning`, by box name).
- **How.** The job is a *Stop* with the box alone (B32): a session that came in meanwhile keeps it, and no list names that job then, as nobody asked for it.
  Before the `stop` the programs in the box are asked to end, as at a force (B47).
  Its job file says ` swap`, so a start meanwhile waits and then starts the box again, as every start in a stopped box does (OS2).
  One that failed is tried again after as many hours, one that found a session at the next look.
  These stops leave one of the jobs free that may run at once (B15).
- **Said.** One log line per box stopped beside its job's, and `idleStopped` in the boxes answer until a session was in the box, it was seen to run, another action ended at it, or the plugin started again.
  Its row says *When idle* and the time while it stands still; opened, after how many hours or what is chosen for it, and *Keep Running* or *Stop When Idle*, while the setting is on.

**Test:**

- "B48: a running box is stopped once no session was in it for the hours chosen, counted from the first look or its last
  session", "B48: a session between two looks, a call for its files and a job begin a box's time anew, but no job that
  only found it in use", "B48: a fetch of
  Paseo's own in a box is no use of it, also while a look comes; a session beside it is", "B48: a session in the same minute as a
  fetch of Paseo's own is a use, also one while the settings can't be read; the file of a fetch that was killed is none",
  "B48: what is chosen or used while a look asks Podman counts, and a box a fetch runs in by then is stopped at the next
  look", "B48: nothing is stopped while the setting is off or can't be read, a box is one that
  keeps running, or its sessions or the list can't be read", "B48: a choice of fewer hours counts the time that has
  passed, and a stop that failed is tried again only after as long, one that found a session at the next look", "B48: Podman is asked about a box
  that stands still already only once in the hours chosen", "B48: the answer names a box as stopped when idle while it
  stands still, until it runs again or another action ended at it", "B48: the settings hold the hours to choose from and
  the boxes that keep running, 24 hours in a document from before and off where that was chosen" (`test/box-idle.test.ts`)
- "B48: the stop of an idle box asks its programs to end first; a session that holds it keeps it, and no list names that; a
  start meanwhile waits and then runs in it" (`test/built-in-boxes.test.ts`)
- "B48: through the plugin's boxes, one nothing runs in is stopped after the hours chosen, not one just used or looked
  into, and the answer says so", "B48: through the plugin, the hours saved in the settings stop a box, and Keep Running
  saved for it leaves it", "B48: the stops of idle boxes that are due at once leave a job free for what someone asks for"
  (`test/boxes-interface.test.ts`)
- "B48: only the background fetch runs in the box as one of Paseo's own, which keeps no idle box from its stop; a pull or
  push is a use, and in a box that is being stopped nothing is fetched"
  (`test/app-git.test.ts`)
- "B48: a box stopped as nothing ran in it says so while it stands still; an opened row says what is chosen for it, and its
  button changes that for this box alone", "B48: restoring the default settings says after how many hours idle boxes stop then, also those set to keep running",
  "B48: the setting offers the hours the daemon takes, and says what an idle box
  is" (`test/boxes.view.test.ts`)

### B49

The opened row of a running box says for each preview address what listens at its port in the box. The daemon only looks: it starts nothing there and forwards no port.

- **When.** An app asks (`agentbox.boxes.ports`, with the box's name alone) when such a row is opened and then every 10 seconds, only while it stands open and its window is not in the background; the daemon never by itself. All windows share one look.
- **How.** One `podman exec` as the box's user, with fixed words but for the box's name: `grep` on the kernel's own lists of sockets, `/proc/net/tcp` and `/proc/net/tcp6` (`podmanPortsArgv`). At most 256 KiB of it are read, for 5 seconds.
  The look is no use of the box: it doesn't keep it from being swapped (B32) or stopped when idle (B48).
- **What.** The answer holds port numbers, each with whether only the box itself surely reaches it (it listens on `127.0.0.1` or `::1` and nowhere else), and no word on the program.
  The ports a preview can have come first, of all together at most 100 (`PORTS_MAX`). A port from 32768 on that only the box itself reaches is left out: Linux hands those out by itself.
  Whatever a box prints there, only the kernel's form counts, and what is no such list says nothing: *Couldn't be checked*. The log says why once for each box, until its list could be read again.
- **Said.** *Listens on port …*, *Listens on localhost only …*, or *None on port … yet*. Where nothing listens at the first address, up to three other ports are named, those reached from outside first, as a server on another port is the usual reason.
- **Tailscale.** Only where the preview base (B34) is `https://` and a name that ends in `.ts.net`, the row has *Preview on Other Devices…*.
  Its dialog shows `tailscale serve` for the box's own ports and copies it, and says where to run it, who can open the preview then, that it lasts over a restart, and the command that ends it for each port, also when one of them was never served. The plugin never runs either, and never says that it is set up or not.

**Test:**

- "B49: a port is reached from outside when anything in the box listens on it beyond the loopback, by IPv4 or IPv6",
  "B49: the ports previews can have come first, what a program opened for itself on a port Linux gave it is left out, and
  the answer holds PORTS_MAX", "B49: only the kernel's list says that nothing listens: anything else a box prints says
  nothing", "B49: the kernel's own list is read as it writes it", "B49: all windows share one look into a box, a box that
  can't be asked answers null, and the log says why once for each box" (`test/box-ports.test.ts`)
- "B49: through the plugin, what listens in a box is read in it with the same words but for its name, and only when an app
  asks" (`test/boxes-interface.test.ts`)
- "B49: under each preview address of a running box stands what listens at its port, and where nothing does at the first,
  on which ports something does", "B49: only where the preview base is a name in a tailnet does an opened row have a
  button for the box's other devices, which opens the dialog for the box's ports", "B49: the dialog for the box's other
  devices says what its command is for, where it is run, who can open the preview then, how long that lasts and what
  ends it, for each address, and never that it is set up or not" (`test/boxes.view.test.ts`)
- "B32: only a box's first process and its sleep are nothing that runs in it" (`test/built-in-boxes.test.ts`)

### B50

With several hosts in the app the *Resources* screen shows every one of them, or one that is chosen, and the app asks each host itself: the plugin tells no host of another.

- **Which.** At the top stands the choice of *All hosts*, as it is at first, or one of them; with one host in the app there is no choice. This one comes first, then those the app is connected with, then the others, each by name. When a chosen host is taken out of the app, all are shown again.
- **How it is asked.** Paseo gives the plugin of a host only that host's calls. The app runs the plugin once for each connected host, in one JavaScript realm, and each says there how its host is asked (`client/hosts.ts`). That one asks for the host's ID at its start and for nothing else until a screen shows it, and as in B45 only while the screen is seen.
- **Without a picture.** A host the app is not connected with says so and is asked nothing, this one too, also when it was measured before; once it is back its bars go on, with the gap.
  The app tries a host that is off without end, and says only how the try under way stands. So *Connecting…* stands only in the first try a screen sees and for at most 10 seconds (`hostsTried` in `client/resources-read.ts`).
  After that time, once a screen saw a try fail, or when it was closed during one, the host is not connected until it is seen connected; one lost after that is given at most such a time again. The *Resources* screens of all hosts share what they saw.
  A try that failed before any of them was open is not known: then *Connecting…* may stand for up to 10 seconds in a later try.
  One for which the app runs no plugin that can be asked says that it may be missing there, off, older or not allowed in this app, and one whose answer has another form that another version runs there. An answer that has more than this version knows is read.
  One that can't be read, or doesn't say who it is, keeps no other waiting. Either is given up after 10 seconds and asked again; while one has not said who it is, no other is said to have no plugin.
- **Names.** Another host's boxes have its projects' titles, as Paseo lists them there, and the plain mark of a box. A press on one opens the *Boxes* tab of its host.

**Test:**

- "B50: a host is asked through the plugin the app runs for it, and no other host hears of it", "B50: a host whose plugin is
  not there, was taken away or answers in another version's form says which; an error is one", "B50: a host that does not
  say who it is keeps no other waiting, and is asked again after an error", "B50: after the plugin was loaded anew for a
  host the one of before is asked no more, also when its end comes later", "B50: a host that says nothing, neither who it is
  nor its numbers, can't be read after 10 seconds, and is asked anew", "B50: a host whose connection dropped keeps no other from
  being told what it is, as it said who it is at its start" (`test/hosts.test.ts`)
- "B50: a host that stays silent goes on saying that it can't be read, also while it is asked again, and the head says that
  not everything was", "B50: a host the app lost is asked nothing and holds no numbers that would look like now's; once it is
  back its bars go on", "B50: a host the app can't reach is being connected with only in its first try,
  for at most 10 seconds, and then not connected until it is", "B50: a host the app was connected with is given one try of
  10 seconds again when it is lost", "B50: each host has a time of its own, the screen looks again at the first that is up,
  and one taken out of the app is forgotten", "B50: a host that was being tried when the screen was closed is not connected
  when it is opened again, until it is", "B50: a host given up on the Resources screen of one host is so on another's, whose
  plugin the app runs apart" (`test/resources-read.test.ts`)
- "B50: with one host in the app there is nothing to choose; with more all are shown, this one first, then the connected
  ones, each by name", "B50: a host without a picture says why: not connected, no plugin that can be asked, another
  version, or numbers that can't be read" (`test/resources.view.test.ts`)

### B51

A project has one sheet, the same from the Boxes, Agent Vault and Claude accounts tabs and the Connections page: a list
of six rows (*Box*, *Claude account*, *Services*, *May message*, *Schedules set by agents*, *More*), each of which opens
in place, and *Sign in* after *Box* while an agent has no login in the box. What the rows of its messages offer is N14 ([connections.md](connections.md)).

- **Nothing lost.** Every fact and every action the view model gives a project's box in a state stands in the sheet in
  that state, once, as the same object: what is needed day by day in the row *Box*, what is set up once in the row
  *More* (`boxShares` in `client/project-sheet-view.ts`). An action the sheet does not know stays in *Box*.
- **One way to act.** The box's jobs, their dialogs and what was said of them come from one hook (`useBoxWork` in
  `client/box-work.tsx`), and what it keeps is one store per host (`client/box-kept.ts`), so a job begun in one tab is
  under way in the others too. The services are written by `ProjectServicesEditor` and the account by `ProjectAccount`
  and `ProjectOrder`, as everywhere else.
- **Done and X always work.** No write holds them back: the settings are written by the part of the sheet that stays
  while it is closed. A change of the services, the account, the messages or the schedules that was not saved then says
  so at the project's row in *Boxes*, until that is closed or a change of the same part was saved. Every such change goes through `projectWrite`
  (`client/box-kept.ts`), those in the workspace's panel too, so either holds wherever it was made. While a part is written, its switches and choices are locked in every place that shows the editor, also once a row
  or the sheet was closed and opened again.
- **One dialog at a time.** While a dialog of the box or the account's order, or the question before a route or a
  schedule goes, is drawn the sheet waits, its rows as they were. One whose settings can't be read any more is dropped (`dialogShown`), so the sheet stands again. A project that goes away closes its sheet without an error.
- **Agents that run.** The row *Box* says how many of the project's agents are at work, only while the box runs and where
  the number is known (S15). The number holds for the box's state it was read in: with the next state it is read anew.
- **Sign in.** A login is told by one thing: whether its file (`.claude/.credentials.json`, `.codex/auth.json`) stands in
  the box's home. `server/box-sign-in.ts` never opens the file, reaches it folder by folder without following a link, and
  its answer is a hint for the user alone: nothing is allowed or refused by it, as the box can put any file there. What
  can't be told is unknown and never counts as signed in. It holds for the project's own box (`ofProject`).
- **Nothing to open.** The row *Box* has no chevron while it has no fact and no action, as without a box (L26).

**Test:**

- "B294: a login counts as there by its file's being there alone, never read: also one nobody may read, below folders
  others may only pass through", "B294: no folder, no file or an empty one is no login; a link, a folder or anything that
  can't be looked at in its place is unknown, and nothing at a link's other end counts", "B294: the daemon says it of the
  project's own box alone, leaves out an agent Paseo doesn't start here, and what it can't tell is unknown", "B294: the
  sheet says how to sign in until each agent Paseo starts has a login; what isn't known never counts as one", "B294: with
  a Claude account over the gateway, and while the accounts load, Claude is not named", "B294: put away, the step stays
  away for this home on this device and comes back for a new one; the device keeps the newest" (`test/sign-in.test.ts`)
- "B294: a box made while the sheet stands opens the step Sign in by itself, once; it copies the commands, and Got It
  puts it away for this home" (`test/project-sheet.test.ts`)
- "B51: every fact and every action a project's opened row had in a state stands in its sheet in the same state, once, in
  the row Box or the row More", "B51: what is needed day by day stands in the row Box, what is set up once in the row
  More", "the sheet's row Box says how many of the project's agents run, and what Stop does to them, only where the
  number is known and there are any", "a change of a project that was not saved says so at its row in Boxes, whatever is
  known of its box, until closed or saved" (`test/boxes.view.test.ts`)
- "the sheet opens at the row it was asked for, its rows open and close each by itself, and closed the focus goes back to
  the row it came from", "Done and X close the sheet also while something is written; the write goes on, and what became
  of it stands at the project's row in Boxes", "a project that goes away closes its sheet without a word", "one dialog at
  a time: while a dialog of the box or the order is open the sheet waits, its rows as they were", "B51: the sheet waits
  only for a dialog that is drawn: an order whose accounts can't be read any more is dropped, and so for good", "B51: the
  sheet makes room for a box's dialog only while it is drawn: one whose document can't be read any more is dropped, and so
  for good", "B51: while a part of a project is written every screen has it as being written; saved from anywhere, the row
  in Boxes no longer says that it wasn't", "while a project's account is written its choice and its order can't be
  changed", "B51: while a project's services are written every switch of them is locked, also in an editor opened
  meanwhile", "B51: the number of agents at work holds for the box's state it was read in, and not once it can't be read",
  "the sheet's row Box opens only what there is: without a box, or while the list can't be read, it has no chevron"
  (`test/project-sheet.test.ts`)
- "B51: a service added in the sheet clears what the project's row in Boxes says of its services, and one refused says so
  there", "B51: every other write of a project's messages stands at its row in Boxes too when it fails, each in its own
  part, and while it runs every control is locked in a sheet opened meanwhile" (`test/connections.sheet.test.ts`)
- "one sheet for a project: Boxes opens it at its box, Agent Vault at its services, Claude accounts at its account, the
  Connections page at what Change… stands at" (`test/project-sheet.tree.test.ts`)

### B52

Whose a project's files are, outside box mode. *Create Box* gives them to the box's user, and *Take Project Back*, or
*Delete Box* with that option, gives them back (`BuiltInBoxes.takeBack`): only what the box's user owns in the project
folder (`chown --from`), following no link, never the box's kept home. The app says whose they are (`projectOwners` in
the boxes answer): the user's, the box's, partly, or another user's.

- **A change cut off is known.** One `chown` of a whole folder may end halfway, and the folder's own owner does not tell.
  A note per project folder (`server/project-owner.ts`) stands from before the change until it ended well, so what
  is not known to be whole is said as partly, never as the user's. Without the note no owner changes. The next *Take
  Project Back* finishes it; the next *Create Box* first takes everything back and then gives it anew.
- **What can't be changed keeps no box from being made.** `chown` ends 1 at a file of another user and at one of the
  user's own whose group the namespace doesn't have (`docker`, a team's), and goes on with the rest, the folder itself
  last. So after a refusal the user's own files get his own group (`chgrp`) and `chown` runs once more; when that is
  refused too and the folder is the box's, what is left stays as it is, with a log line. Taking back, `find` looks after a
  refusal whether anything is still the box's: with nothing left the project is back; else, or when nobody can tell, partly.
- **A project in another one.** Giving the inner one back makes the note of the outer one, while that is its box's, say
  that not all is, so the next *Create Box* there gives it all anew. One in a folder whose change was cut off gets its
  files anew as well; only the outer one's row says that some files may be a box's.
- **Never beside a box.** Nothing is taken back while a container that mounts the folder is there, running or not, also
  one put aside, while a snapshot is brought back, while another `chown` or `chgrp` on the folder runs (one of the plugin's outlives a daemon
  that is killed), or while nobody can tell. A container of another project's box of that name doesn't count.
- **Nothing comes between.** The folder is held from the first check to the end of the job: a start is refused as busy,
  and no other box takes a folder in or above it, also once the deleted box's record is gone. *Delete Box* looks whether
  the project can come back before it deletes anything; when only the files fail, its job says that the box is gone.
- **No box without its files.** *Set Up Again* makes no container where there is none for a project that was given back,
  in part or by hand too.
- **Said before it is deleted.** *Delete Box* says whose the files are after it, also where that is not known, as for a
  box whose project Paseo doesn't list.
- **Another user's folder** with nothing that says why, as after box mode was turned off, is said as that. What a box's
  user has in it comes back, as the boxes of box mode have the same one; where that is nothing, it says so and leaves no
  note.
- **Box mode** changes no owner: nothing is said, noted or taken back.

**Test:**

- "B52: Take Project Back gives the project folder alone to the daemon's user, only what is the box's, and the app says before and after whose the files are"
- "B52: nothing is taken back while a container that mounts the project is there, also one put aside, nor while Podman does not say"
- "B52: another project's box of the same name does not keep a project from being taken back, and Delete Box with it is refused before anything is deleted"
- "B52: a take back that is refused halfway or whose note can't be cleared stays said as partly, and the next one finishes it"
- "B52: Create Box after a change of owner that was cut off, in either direction or with a note that says nothing, first takes all back, then gives it anew"
- "B52: without a note that can be written no owner changes, neither to a box nor back"
- "B52: Delete Box with the project in the same job lets no start in between, and says when only the files did not come back"
- "B52: Delete Box that fails gives nothing back and says so of the box"
- "B52: a project folder of another user is said as that, and taking it back changes nothing and leaves no note"
- "B52: a box made before the notes were kept is known by its home, and its files stay the box's after Delete Box with data"
- "B52: Set Up Again of a project that was given back makes no box that could not write its files"
- "B52: files of the user's own whose group Podman doesn't know get his group first, so the box is made at once with all of them"
- "B52: a project in one whose take back was cut off gets its files anew too; one outside is the user's again by hand and stays said so"
- "B52: Set Up Again makes no box for a project that was taken back only partly, or by hand"
- "B52: what another user of the computer has in the project keeps no box from being made and nothing from coming back"
- "B52: once a project inside it was taken back, Create Box gives the outer project's files anew"
- "B52: in box mode nothing is said of the files, and nothing is taken back, also with a note of before"
- "B52: no owner changes while a chown that outlived the daemon, or a snapshot brought back, still works on the project"
- "B52: a chown counts by the folders it names, and when the process list can't be read it counts as running"
- "B52: a note is one project folder's own: a link, a cut file or another project's note says partly, never yours"
- "B52: through any order of creating, deleting, taking back and steps that fail, the app never says yours while the last
  change of owner did not end well, and no file is taken back beside a container" (`test/take-back.test.ts`)
- "B52: outside box mode Create Box says first that the project's files go to the box, unless they are the box's or another user's; its button keeps its word while the box is made"
- "B52: a project without a box whose files are not the user's says whose they are and offers Take Project Back; with its box the sheet says it, and Delete Box can take them back"
- "B52: what became of a take back is said with the way on: midway, after the box is gone, and where nothing changed" (`test/boxes.view.test.ts`)
- "B52: Take Project Back gives back what the box's user owns, also in folders nobody may enter, follows no link and
  leaves another user's file theirs"
- "B52: a file of the user's own with another of his groups refuses the change of owner until it has his own group, and what follows goes on past it" (`test/box-mode/project-owners.test.ts`)

### B53

The languages whose tools and language servers the boxes get: TypeScript and JavaScript, Python, Go, Rust and C#, none
unless chosen (`languages` of the `boxes` settings). They are one image for all boxes, built on the plugin's and under the
own Containerfile's (B28), with plugins of our own for Claude Code that start the language servers, the LSP Enforcement
Kit, and settings that switch them on.

- **Names only.** The setting takes the five names (`shared/box-languages.ts`), each once. Versions, addresses, checksums and
  commands stand in `server/box-languages.ts` alone, and every download is checked there; only Debian's packages have no
  version. The hosts the app names are those of the build. The Containerfile has only `ARG`, `FROM`, `USER`, `ENV`, `RUN` and
  `LABEL` and no heredoc, as Podman 4.2 knows no more.
- **The name says the content.** The image is `localhost/paseo-agentbox-box-languages:<plugin tag>-<first 12 hex of its
  Containerfile's sha256>`, built from `box-image/languages/` with the own build's exact call, with the plugin's image as its
  base. So another choice, a new version's steps or an admin's settings that leave out something else make another
  image: every box is out of date, and nothing builds or starts for it. No box starts from the plugin's image while the one with the languages is not
  built. A build that fails here ends as `languages build failed`, builds nothing after it and leaves the boxes and their image.
- **Without a language** Podman gets the calls it got before there were any, in the same order, and nothing of the admin's is
  read for it. Only the choice itself is read before each build and box.
- **Not read is never "none".** While the choice can't be read nothing is built, no box is out of date, no image goes, and a
  box that is there starts. What needs an image (*Create Box*, a missing box's start, *Set Up Again*, an update) takes the one of
  the last finished build (`last` in `box-images.json`), of whatever plugin version, or on a host that never chose any the one
  without; only where there is none does that one box end, as `chosen languages not read`. A box made from an image that was
  already there moves `last` too, so after a change of the choice and back it can be the image of the choice between; the next
  update once the choice is read puts the box right. *Build Image…* ends so before Podman
  builds, and that holds the box `none` back no longer than it lasts.
  The setup tells such a build as past, as it stays there also once the settings are read again.
  The dialogs of *Update*, *Force Update*, *Update All* and *Set Up Again* say so while the settings are invalid: no new image,
  each box made anew from the last one. When only the app's read failed, which doesn't tell what the daemon's does, they say that a new image
  hangs on it. All stay offered.
- **How long it is waited for.** The box list goes by the choice read last while the settings stay unchanged, else waits
  `LANGUAGES_LIST_MS`; a build or a box's job waits as long as its own time lasts, so a late read delays that box alone.
- **Claude Code's plugins run from root's folder.** The marketplace `paseo-agentbox` in the image
  (`/usr/local/share/paseo-agentbox/marketplace`) has one plugin for each chosen language, which only starts its server, and
  the kit. Claude Code has them from the first chat on, without the network, and no program of a box can write there. The plugins have
  the names of the official ones (`gopls-lsp@paseo-agentbox`), so with both on one server runs. None of the official ones is
  switched on: those run from a copy in the box's home, where a hook written into it runs in spite of an admin's
  `allowManagedHooksOnly`.
- **The kit knows the official names alone.** `LSP_KIT_MANAGED_DIR` in the image's settings names a folder of root's, whose
  `managed-settings.json` has the official names of exactly the languages whose plugin the image switches on; Claude Code
  reads neither. An own kit of the admin's gets it too.
- **The admin's own Claude settings win** (`AGENTBOX_BOX_CLAUDE_SETTINGS`, B29). Claude Code reads the image's file,
  `/etc/claude-code/managed-settings.d/10-agentbox-languages.json`, after the admin's, so the build leaves out what theirs
  decide: a language's plugin at any value of `<name>@paseo-agentbox`, or at `false` of `<name>@claude-plugins-official`
  (`true` there changes nothing); the kit and its download at any key that begins with `lsp-enforcement-kit@`; and
  `LSP_KIT_MANAGED_DIR` with its folder when their `env` names it. The marketplace is there while one plugin of it is on. None
  of the file's text gets into the Containerfile. It never writes `strictKnownMarketplaces`, as Claude Code adds up those lists. A
  change there counts from the next image build on, and makes another image only when it changes what is left out: `false` to
  `true` does at an official plugin's name, not at one of ours or the kit's. A box's own file (`50-<box>.json`, B35)
  overrules the image's without a build. The file is read only while a language is chosen. Not read, no box is out of date,
  no image goes and nothing is built, as while the choice isn't read (in box mode, where a container of the plugin's image
  reads it, once that was built, and a build whose own time was over by then has failed). But no box is made without its
  rules: a new box and *Set Up Again* end as `agent rules not usable` (B29), and outside box mode Podman refuses to start
  a stopped box while the file is not there, as the box mounts the file itself. Read and no JSON object, or outside box mode not readable
  by others, the build ends as `agent rules not usable` and no box is up to date.
- **What the boxes lack is read from the finished image**, by its label `paseo-agentbox.languages`, never from the own
  Containerfile's text: one whose last stage is built on another base than `BOX_IMAGE` drops them all. The image line names
  the missing ones; not told by Podman in time, or not asked while the plugin's own work holds it (B3), it says so
  (`languagesMissing: null`), never that none is missing. The label says what is in an image, never whose it is.
- **Where they are chosen.** In the boxes' settings (*Choose Languages*), and in the dialogs that build the image first
  (*Build Image…*, *Set Up Box Mode…*): while the user has yet to agree to builds (B38), or after a failed build while there is no
  image, never on a host that only waits for a new version's. There the choice is saved, then one build is sent; a save
  that fails, or *Cancel* while it runs, sends none. Settings that can't be read hold the button back only where the choice is
  offered. An unchanged choice writes nothing. Trouble with the languages closes no start.

**Test:**

- "B53: every file a build of the languages downloads comes over https from an address with its pinned version, and
  the next line checks its checksum, for each processor", "B53: what comes without a download line is pinned too:
  gopls by the checksum of its module, Go's modules from its proxy alone, the kit by its commit", "B53: the hosts the
  app names for each language are those its build downloads from", "B53: docs/security.md names the hosts each
  language's build downloads from, and no other", "B53: the languages' Containerfile has only ARG, FROM, USER, ENV,
  RUN and LABEL and no heredoc, which Podman 4.2 does not know, and ends as the box user", "B53: Debian's packages
  are installed without a version, libicu by a pattern, and only those of the chosen languages", "B53: the order and
  doubles of the choice change nothing; the label names the languages in the fixed order", "B53: Claude's settings in
  the image switch on our own plugin of each chosen language and the kit, from root's folder in the image, which
  never updates itself: no official plugin and nothing from the network", "B53: the image has a plugin of our own for
  each chosen language alone, a folder with its plugin.json, which starts the language server the build installs",
  "B53: the kit is told the official names of exactly the languages whose plugin the image switches on, in a file
  only it reads", "B53: the admin's plugins win: ours is left out when their settings name it, whatever the value, or
  say false of the official one", "B53: the admin's kit wins: with a key of the kit from any marketplace the image
  has no kit and no download of it; the languages' plugins stay", "B53: the admin's variable wins: who names the
  kit's folder keeps theirs, and the image has none", "B53: nothing else in the admin's settings changes the image",
  "B53: whatever the admin's settings say, the Containerfile has only the plugin's own lines, its settings only the
  three keys, never strictKnownMarketplaces, and every plugin switched on is in the marketplace", "B53: the setting
  takes the five names, each once, and nothing else: no version, path or address; a document from before it has no
  language" (`test/box-languages.test.ts`)
- "B53: a build makes the plugin's image, the languages on it and the own image on those, in that order and with fixed
  arguments, and one first container, of the last", "B53: a box is never started from the plugin's image while the one
  with the languages is not built: Create Box builds it, and until then the line says there is no image", "B53:
  another choice makes the boxes out of date and builds or starts nothing, also one made while a build runs", "B53
  B214: the languages' old images go once no box uses them, the one an own image is built on stays with it, and one
  that is not the plugin's stays", "B53: a build of the languages that fails ends with its own fixed reason, builds
  nothing after it and leaves the box and its image; the log names the step and why", "B53: without a language Podman
  gets the same calls in the same order as without the setting, with and without an own Containerfile, in and out of
  box mode", "B53: while the choice can't be read, a host that never chose a language makes a box from the image that
  is there, sets one up again and builds nothing, also with an own Containerfile", "B53: while the choice can't be
  read, a new box, a missing one and Set Up Again take the image of the last finished build, with the languages, also
  after a restart and a plugin update, and nothing is built", "B53: a host whose first build with languages did not
  end gives no box the plugin's image alone: while the choice can't be read, that one box ends with its fixed reason
  and without a build", "B53: while the choice can't be read no box is out of date and no image goes, the log says so
  once, and the build dialog's build ends before Podman builds", "B53: the list waits a second for the choice and no
  longer; a new box waits as long as its own time lasts", "B53 B40: a choice that is not read in time for one box of
  an Update All delays that box alone and fails it once its own time is over: the others are updated", "B53 B40:
  Update All goes on while the choice can't be read: the boxes get the image of the last finished build, and without
  one each box says why by itself", "B53: a box that joins the build dialog's build, which ends as the choice can't be
  read, gets the image of the last finished build", "B53 B150: a build that ended as the choice could not be read
  holds the box none back no longer than that: its next start makes it", "B53 B150: in box mode a build that ended as
  the admin's Claude settings could not be read holds the box none back no longer than that, whether the dialog or
  that box itself began it; one whose own time was over then does", "B53: what a box takes while the choice can't
  be read follows the choice read last once its old image went; a note of the builds that can't be read gives none",
  "B53 B246: a read of the choice that hangs holds no list up: that goes by the choice read last while the settings
  stay as they are, and by a read of its own after a change", "B53: the admin's own Claude settings win: a plugin they
  turn off is not turned on by the build, another key there makes the boxes out of date, and another change of the
  file does not, in and out of box mode", "B53: while the admin's Claude settings can't be read, no box is out of
  date, no image goes, a box that is there starts, nothing is built outside box mode, and an Update All is not ended
  by it, in and out of box mode", "B53: Claude settings of the admin's that are no JSON object build no languages: the
  build says that the rules are not usable, the log names the file, and the boxes are out of date, as with an own
  Containerfile", "B53: without a language the admin's Claude settings are read for no image, and with one the box
  list reads them in box mode at most every 30 seconds", "B53: the image line names the chosen languages the finished
  image lacks, by its label and never by the own Containerfile's text: with a last stage on another base all, on
  BOX_IMAGE none, also over a named stage or with files copied from another one", "B53: an image without any label
  lacks every chosen language; a list that says nothing of labels, or gives none in time, is not read, and while the
  plugin works on its image nobody is asked" (`test/box-languages-image.test.ts`)
- "B53: whatever is ticked first, the choice stands in the fixed order, and one that says the same as the saved one
  changes nothing", "B53: the row says which languages are chosen and names those the box image lacks, and never takes
  an image not read for one that has them all", "B53: the dialog names every host the ticked languages load from and
  no other, what they take on the disk and of the memory, and nothing of it while none is ticked", "B53: what the
  languages load stands right after what the image loads, and in no dialog that loads nothing", "B53: the dialog of
  the languages goes when the settings can't be read any more, as it would save over what nobody sees", "B53: a choice
  that is not changed writes nothing and is done all the same, also on a host nothing was ever saved on", "B53: a
  changed choice is saved once in the fixed order, leaves the other settings as they are by then, and the boxes are
  read again", "B53: until something is ticked the dialog follows the saved choice, and confirming it then never
  writes over another app's", "B53: a choice that can't be saved keeps the dialog and its ticks and says so once",
  "B53: while the settings are read or can't be read there is no choice to confirm, and none is shown as empty", "B53:
  the picker is one list with a tick per language, and no tick can be pressed while the choice is being saved", "B53:
  Choose Languages says what the languages are, when the boxes get them and what the box image lacks, and Save waits
  until the settings are read", "B53: the choice is offered where the box image is built first: until the first
  agreement, or after a build that failed while there is no image; never on a host that agreed and waits for a new
  version's", "B53: the dialog that builds the image first saves the choice, then sends one build; a save that fails,
  or Cancel while it runs, sends none", "B53: with nothing ticked on a host nothing was ever saved on, nothing is
  written and the build starts", "B53: settings that can't be read hold the build back only where the choice is
  offered; elsewhere it starts at once and the dialog says what the saved languages load", "B38 B53: Update and
  Update All name what the chosen languages load, and while the settings aren't read that this isn't known", "B53: while
  the boxes' settings are invalid, Update, Force Update, Update All and Set Up Again say that no new image is built and the boxes are made
  anew from the last one, and promise nothing of a build", "B53: after a failed read of the boxes' settings, Update, Force Update, Update
  All and Set Up Again say what a new image hangs on, and offer no reset", "B53: a
  choice once offered stays in its dialog, whatever a later read of the boxes says", "B53: the build dialog and box mode's say first what
  they do, with what the saved languages load, then offer the languages with what those ticked mean, and wait with
  them" (`test/box-languages.view.test.ts`)
- "B53 with a real Podman: the languages' image builds, its server answers in a box of the plugin's, the label says
  what an own Containerfile's last stage lacks, and the old images go with their last box"
  (`test/box-mode/languages.test.ts`)
- "B53: a build that ended as the boxes' settings couldn't be read is told as past, so it holds also once they are read
  again" (`test/boxes.view.test.ts`)
- "B53: Set Up Again, Update, Force Update and Update All are told that no image is built only while the boxes'
  settings are invalid, and that it is unsure only after a failed read" (`test/project-sheet.test.ts`)
- every night in CI, from the files the publishers serve: "B53 with every language: the plugin's image with all five
  builds, and in a box of the plugin's each language server answers" in `test/box-mode/all-languages.ts`
- "B53 B39: through the plugin, a settings document that can't be read or is not valid makes a new box from the last
  build's image with the chosen languages, builds nothing and calls no box out of date; readable again, all is as
  before", "B53: through the plugin, the languages saved right before the first build are in it: one job builds the
  plugin's image and the languages, and one first container runs, of the last" (`test/boxes-interface.test.ts`)
- "B28 B76: without languages the own image's name is the plugin's tag and the hash of the Containerfile's text alone"
  (`test/own-files.test.ts`)
