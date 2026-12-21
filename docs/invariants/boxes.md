# Boxes

Code: `shared/boxes.ts`, `shared/box-profiles.ts`, `shared/box-actions.ts`, `server/box-command.ts`, `server/podman-boxes.ts`, `server/built-in-boxes.ts`, `server/box-image.ts`, `shared/box-image.ts`, `server/box-source.ts`, `server/box-actions.ts`, `server/program-check.ts`

The box overview and the box actions run the program named by `AGENT_VAULT_BOX_COMMAND` in the daemon's
environment, started only in `server/box-command.ts`; without the variable, the built-in Podman way answers behind the
same interface (B27). Property tests of the box list, the profile list and the
join in `test/boxes.test.ts`; the lists and the `agent-vault.boxes` RPC in `test/box-source.test.ts`, against the
programs in `test/fixtures/box-*.mjs`, one behavior each (`box-profiles.mjs` reads the behavior of its
`profiles --json` from a file); the argv builder, the actions, their jobs and the
`agent-vault.boxes.action` RPC in `test/box-actions.test.ts`, against `test/fixtures/box-act.mjs`, which
behaves by the box name it gets; what the *Boxes* tab shows and may send (`client/boxes-view.ts`) in
`test/boxes.view.test.ts`; a box's one state, its dot and word for the Boxes and Connections tabs
(`client/box-state.ts`), in `test/box-state.test.ts`.

### B1

Reading any output never throws; output that is not JSON or not an array gives no list; of an array, every kept entry
matches the schema (keys beyond it dropped), an entry is kept exactly when it is valid and no other valid entry has its
name, at most the first 1000 are kept, and kept plus skipped is the number of entries.
`profile` and `memory` never make an entry invalid: missing, of the wrong type, not of the profile name pattern
(`^[a-z0-9][a-z0-9-]{0,31}$`) or not one of `4g`, `8g`, `10g` (`6g`, Standard, too), they read as null.

**Test:**

- "B1: parsing never throws, keeps exactly the valid entries and counts the rest as skipped"
- "B1: arbitrary output never throws; a list keeps only boxes and accounts for every entry"
- "B1: at most 1000 boxes are kept, the first ones; the rest count as skipped"
- "B1: a name two entries claim is not guessed at; extra keys are dropped"
- "B1: a missing, bad or unknown profile or memory reads as Standard (null) and never skips the entry"
- "B1: the profile pattern and the memory choices are the documented ones"

### B2

A preview survives only as an `https:` address that URL parsing accepts, without user name or password, at most 2048
characters, or as a built-in box's preview: an `http:` address survives only when URL parsing writes it exactly as
`<base>:<port>/` with the preview base it is checked at (B34, `http://127.0.0.1` by default) and a port of
`PREVIEW_PORTS` (`shared/boxes.ts`, the one home of the range), so no other host (`localhost`, IPv6, `127.0.0.2`),
port, path, query, fragment, user name or password gets through; another spelling of that same address (`127.1`,
`047100`, `/a/..`) is kept as that address. A kept preview is written as URL
parsing writes it; checking it again keeps it.

**Test:**

- "B2: only https previews without credentials and a built-in box's loopback preview survive"
- "B2: an http preview survives only as 127.0.0.1 on a preview port at its root, whatever host, port, path or user it
  names"
- "B2: a kept preview is an https address without credentials or a loopback preview, and checking it again keeps it"

### B3

Without the variable and without `podman` on the `PATH`, with a path that is not absolute, a missing or not executable file, an exit other than 0, a
signal, a timeout, more than 1 MiB of output, output that is not JSON or not an array, the answer is "not available"
with no profiles (`profiles` null), never an error; the log gets one line with the reason (none when neither the variable
nor `podman` is there; the profiles run, failing alike, adds none), and neither the log nor the answer holds any of the program's output.

**Test:**

- "B3: without the variable and without Podman on the PATH there is no box list, and nothing is run"
- "B3: a box command that fails gives no box list, no error, and a log line without its output"
- "boxes rpc: no box list without the variable and without Podman; with a box command, its checked list"

### B4

The program gets exactly the arguments `ls --json` for the box list and `profiles --json` for the profile list
(`PROFILES_ARGV`, frozen), no shell (a path with spaces and shell characters runs as it is), the folder `/`, and of the
daemon's variables only `PATH`, `LANG`, `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`, those that are set: also not
one Node adds from the daemon's own environment (`NODE_V8_COVERAGE`, left out by `childEnv` in `server/child-run.ts`).
*Narrowed:* a daemon run under Node's permission model (`--permission`) has Node add its permission flags to the
program's `NODE_OPTIONS`, whatever the plugin hands on, so that a Node program runs under them too
(`NODE_IMPLICIT_ENV`).

**Test:**

- "B4: the box command's environment holds only the allowed variables, and only those set"
- "a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: the box command"
  (`test/child-run.test.ts`)
- "B4: the box command gets exactly ls --json and profiles --json, no shell, the root folder and only the allowed
  variables"
- "B4: a box command's list comes back checked: valid boxes kept, the rest counted"
- "boxes rpc: no box list without the variable and without Podman; with a box command, its checked list"

### B5

A run answers by its deadline whatever the program does, also when something it started keeps its output open after it
ended; then the program's whole process group is killed.
This holds for both runs of a read, `ls` and `profiles`.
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
group; what left the group runs on, B23), the profiles run as well as the box list's; after it, no program is started
again, also not for a read queued behind that run, and such reads answer "not available".

**Test:**

- "B8: a stop ends a box command under way at once"
- "B8: a stop of the plugin ends a box command under way"
- "B8: after a stop, a read queued behind the run under way starts no program"
- "B8: a read after a stop starts no program"
- "B8: a stop ends a profiles run under way at once, with what it started"

### B9

The tab offers a preview only as the address `safePreview` gives at the boxes answer's preview base (B34), also for an
answer that bypassed the schema, and opens one only through `openPreview`, which checks it again right before opening.
No client file renders markup or a web view, or opens a link any other way (`Linking.openURL`, `openExternalUrl` called
directly).

**Test:**

- "B9: a preview shows only as an address safePreview keeps, also when the answer bypassed the schema"
- "B9: a preview opens only as the address safePreview gives, checked again right before opening"
- "B9: box fields are shown as plain text only, and links open only through openPreview"

### B10

Without a box overview (`available` false, or the call failed) the tab shows one note and no box data at any project;
with one, each project shows its box or why it has none, and every box no project maps to is listed apart.
The view finds a project's box, a row's group and a row's job through a map made once per view, never by a walk over
the boxes, the groups or the jobs per row, so its work is linear in the projects, which Paseo does not cap
(`boxesForProjects` in `shared/boxes.ts`, `groupsOf` in `shared/box-groups.ts`, `jobsByName` and `sectionsOf` in
`client/boxes-view.ts`).

**Test:**

- "B10: without a box overview on the host: one calm note, no box data at any project"
- "B10: a project whose folder name is no box name, or is shared by two projects: no button, a plain hint"
- "B10: boxes no project maps to are listed apart, in the list's order, each once; none is the shared box"
- "B10: the view of the projects at the schema's limits is made within a budget per size: 1000, 3000 and 10000 projects with as
  many boxes and jobs, names and folders twice, 50 profiles and the groups at their caps" (`underOnLongList` in
  `test/linear-cost.ts`)

### B11

For any input, the argv builder (`boxActionArgv`) refuses or gives exactly `[action, name]` (`action` one of `new`,
`renew`, `stop`, `start`, `rm`), `["rm", name, "--data"]`, `["profile", name, profile]` or `["profile", name, "-"]`, or
`["memory", name, size]` or `["memory", name, "-"]`, frozen, with `name` matching the box name pattern, `profile` the
profile name pattern (so never `-` or an option from the request) and `size` one of `4g`, `6g`, `8g`, `10g`; `-` stands
for null in the request.
Only a plain object's own properties count (an object with another prototype is refused, so an inherited `data` never
adds `--data`, an inherited `profile` or `memory` is never read); an input with any other key, `__proto__` too, is
refused, and so is one that throws when looked at (a revoked proxy, a proxy trap that throws).
`profile` is required with the action `profile` and refused with every other action, `memory` likewise; the two new
actions take no `data`.
`rm none` is always refused, with or without `data`, and so are `profile none` and `memory none`, and `data` (true) with
any action but `rm`; any other well-formed request is accepted.

**Test:**

- "B11: the argv is exactly [action, name], [rm, name, --data], [profile, name, profile or -] or [memory, name, size or
  -], or the request is refused"
- "B11: rm of none is always refused, and data with any action but rm"
- "B11: a profile or memory change needs its one value key, takes no other, and is never for none"
- "B11: examples"

### B12

An action, a profile or memory change too, runs exactly the program the variable names, with exactly the builder's argv,
no shell (a path with spaces and shell characters runs as it is), in `/`, with only the variables of B4.
A request the builder refuses, or a variable with a path that is not absolute, starts no program and no job; without
the variable the built-in Podman way runs the action (B27).

**Test:**

- "B12: an action runs the program the variable names with exactly the builder's argv, no shell, in /, with only the
  allowed variables"
- "B12: a request the builder refuses, or a box command that is no absolute path, starts nothing"

### B13

Only `server/box-command.ts` starts the box command (a program starts only in `server/child-run.ts`, which only it and
the runner of Paseo's CLI, which starts only `paseo` (PC7), use; held by LG3's check of the shipped code, the one home
of that rule) and names the variable; an action's argv is made only by `boxActionArgv` (its type cannot be made
elsewhere without a cast, and there is none) and handed on only by the jobs; the tab (`client/boxes-view.ts`) calls the
builder only to check its requests, and no client file touches an argv; the command runs only with `ls --json` and
`profiles --json` (both made only in `server/box-command.ts` and run only by `server/box-source.ts`) or that argv.
No setting reaches the program or its arguments.

**Test:**

- "B13: one module starts the box command, with the program from the daemon's environment and the builder's argv"

### B14

An action's outcome is a kind, for every action alike: exit 0 `done`; exit 1 with `is in use` on its output or its error
output `inUse`; other exit 1 `refused`; exit 2 `failed` (`bad arguments`); another exit, a signal, a timeout (15 minutes
for `new`, `renew`, `profile` and `memory`, 2 for the others) or a program that cannot start `failed` with that fixed
reason.
Output past 64 KiB is dropped, not a failure.
One log line per finished job; neither it, nor the call's answer, nor the job holds any of the program's output.

**Test:**

- "B14: each outcome gives its kind; neither log nor answer nor job holds the program's output"
- "B14: a profile or memory change is told like the other actions, also when the box is in use"
- "box actions: a profile or memory change may take 15 minutes, like renew"

### B15

The action call answers at once (well before a slow program ends) with `ok` or `unavailable`, `invalid`, `busy`, `full`
(`stopping` comes only from the jobs asked directly, see B16); `unavailable` only for a variable that is not an
absolute path.
A box has at most one job under way and at most 4 run at once: a request for a box with a job under way is `busy`, any
other past the 4 is `full`, and neither starts anything.
The boxes answer lists each job under way and each that ended within 10 minutes, until the next job for its box replaces
it.

**Test:**

- "B15: a second action for a box with a job under way is busy and starts nothing; past four at once, full"
- "B15: a finished job stays visible for a while, or until the next job for its box"
- "B15: the action call answers before a slow program ends; the boxes answer shows the job, then its outcome"

### B16

Once the plugin's stop has begun no action starts a program: the action call is rejected with the error "The plugin
stopped" before its handler runs (`PluginStop.host`), during the stop and after it, so the tab shows its generic refusal
with that error behind *Details*; the jobs asked directly, once the box command has stopped, answer `stopping`.
A job under way is killed with its process group and ends `failed` with `stopped with the plugin`.

**Test:**

- "B16: once the stop has begun no action starts a program; a job under way is killed with its group"
- "B16: while the plugin's stop runs, the action call is rejected before it reaches the jobs, and the tab says it did
  not work"
- "B16: a stop of the plugin kills a job under way, and the action call starts nothing after it"

### B17

Every request the tab can send (a row's main button, the Set Up Again, Delete and change dialogs behind *More*, *New
Box*), for any box list, profile list, jobs, projects and state of the tab, and for any value a select hands over, is
one `boxActionArgv` accepts, frozen, with exactly `action` and `name`, for the delete dialog with its option on also
`data: true`, for a change dialog also `profile` or `memory`, for *Create Box* in a project's row also `project`, the
id of the project whose box name it is (B29); `data` comes from nothing else, and `profile` and `memory` only from a
change dialog.
A profile is null (Standard) or a name the profile list offers; a memory size is null (Standard, also for 6 GB) or `4g`,
`8g` or `10g`; choosing the box's current value, a value the select does not offer, or a disabled select opens no
dialog.
No request removes `none` or changes its profile or memory: the shared box's *More* offers no Delete and no selects, and
those dialogs for it do not exist.
Without a profile list (`profiles` null) no row has the selects.

**Test:**

- "B17: every request the tab can send is one the daemon runs: {action, name}, rm with data only from the delete option,
  a profile or memory only from the offered choices; never rm, profile or memory of none"
- "B17: the shared box's More never offers Delete, but says why"
- plus the examples "Profile and memory: a box's More offers both, the profile first, the memory with the box's value
  and the Standard marked"
- "Profile and memory: not offered without a profile list, for the shared box, or without a box"
- "Profile: a box profile the list does not offer shows as its own choice, so the select never shows a wrong value"
- "Profile and memory: a box with a role shows both disabled with their values and says the admin set them" and "the
  change dialogs: what happens, Change Profile or Change Memory, and the exact request; Standard sends null"

### B18

The screen sends an action only through one function whose parameter is the view model's request type, which only
`client/boxes-view.ts` makes, in one function that checks each request with `boxActionArgv` (no other cast to it
anywhere); the action RPC is used only in `client/boxes-screen.tsx`, once.
The screen hands on only the request a view-model object holds (a main button's, a dialog's, the name check's); the
Profile and Memory selects send nothing themselves and only open the dialog `changeDialog` makes for the value chosen.

**Test:**

- "B18: the screen sends an action only as a request the view model made, through one call"

### B19

A row reads as under way (the job's word, a spinner, no button to press, Set Up Again, Delete, Profile and Memory
disabled, no preview) from the moment its action is sent until a list read that began after the job ended; only then its
outcome shows, as one fixed sentence (a failure's fixed reason only behind *Details*, nothing the program printed), and
a notice closed with ✕ stays closed until the box's next job.
While a job runs, has ended after the list was read, or was just sent, the list is read every 2 seconds, else every
minute.
A name with several jobs shows at its row the first job the answer lists.

**Test:**

- "B19: while a job runs its row shows the job's word with a spinner, and nothing else can be started there"
- "B19: a job still reads as under way until a list read that began after it ended; then its outcome shows"
- "B19: the list is read every 2 seconds while a job runs, has ended after the list was read, or was sent; else every
  minute"
- "B19: a finished job's outcome as one sentence under its row; Details only for a failure, with the fixed reason"
- "B19: a profile or memory change ends like Set Up Again: in use says so, a refusal or failure says it couldn't change"
- "B19: a name with several jobs shows the first one the answer lists at its row, as if it were the only job of that
  name"

### B20

However many action requests come, with whatever names, the jobs kept are those under way (at most 4) and at most 50
finished ones: a finished job older than 10 minutes, then the oldest finished past 50, is dropped where a job is added
or ends, not only when the list is read; a job dropped for the cap ended before every finished one kept.

**Test:**

- "B20: however many actions come, the finished jobs kept never exceed the cap, and the oldest go first"
- "B20: a flood of actions for new names keeps at most 50 finished jobs"

### B21

Reading the profile list (`parseProfiles`) never throws; output that is not JSON or not an array, or an array of more
than 50 entries, gives no profiles, the last refused before any entry is checked (at about the cost of reading the JSON,
also for 1,000,000 entries); of an array of at most 50, every kept entry has exactly `name` (profile name pattern),
`title` (1 to 40 characters, not blank) and `about` (0 to 200 characters), characters counted as code points
(`characterCount`: an emoji of one code point is one character, not two code units; one made of several counts each),
without control or format characters (`CONTROL`), keys beyond these dropped; an entry is kept exactly when it is valid
and no other valid entry has its name; kept plus skipped is the number of entries.
No reason names any part of the output.

**Test:**

- "B21: reading the profiles never throws, keeps exactly the valid entries of a name given once, and refuses more than
  50 entries as a whole"
- "B21: arbitrary output never throws; a profile list holds only valid profiles, each name once, at most 50"
- "B21: examples: names, titles and texts that could mislead are skipped; extra keys dropped; a name given twice
  skipped"
- "B21: a list of 1,000,000 entries is refused at about the cost of reading its JSON, before any entry is checked"

### B22

Each read runs `ls --json` and `profiles --json` at the same time, through the one `BoxCommand`, with the same limits (5
s, 1 MiB, error output not read, exit 0).
With a box list, a profiles run that fails (an exit other than 0, a signal, a timeout, more than 1 MiB, output that is
not JSON or not an array, more than 50 entries, a program that cannot start) gives `profiles` null, the box list still,
and one log line `box command: profiles: <reason>`, written only when the reason is new: reads that fail the same way
again add none until the reason changes or a read's profiles worked in between; neither the log nor the answer holds any
of its output.

**Test:**

- "B22: each read runs ls --json and profiles --json at the same time; the profiles come back checked"
- "B22: a profiles run that fails gives no profiles, the box list still, and one log line without its output"
- "B22: a profiles run that cannot start gives no profiles and one log line; the box list stays"
- "B22: a profiles run that fails the same way on every read logs once; another reason, or a failure after working
  again, logs again"

### B23

The program runs in a process group of its own.
At its deadline, at the plugin's stop, when the output of a list run (`ls`, `profiles`) passes its limit, and at an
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
- "B8: a stop ends a profiles run under way at once, with what it started"

### B24

A project's Claude card (`claudeProjectView`), its Agent Vault services line (`vaultView`) and the New Box dialog's
check of a name (`newBoxCheck`, at each keystroke) cost work linear in the lists they read: the Claude status's checks,
models and agents, the project's assigned, usable and dropped entries, and the projects, boxes, jobs and names sent,
none of which the app's schema caps.
An account's card reads its general checks once (`accountState`) and per model only that model's checks
(`modelState` in `shared/claude-model.ts`), never the general checks again per model.

**Test:**

- "B24: the Boxes tab's Claude card, services line and New Box check at the schema's limits are made in linear time:
  100, 3000 and 10000 checks, models and agents with 20 accounts and 1000 projects with their own; 1000, 10000 and
  100000 services; 1000 and 10000 projects, boxes, jobs and names sent" (`linearOnLongList` in
  `test/linear-cost.ts`)

### B25

The Delete dialog (`deleteDialog`) with *Also delete files and chats* on names the box to type and labels its field,
and gives a request (`rm NAME --data`) only when what was typed equals the box name exactly: no trimming, case counts;
otherwise *Delete Box, Files and Chats* is disabled. With the option off nothing is asked and the request stands with
nothing typed. The screen clears what was typed when the option is switched, and closing the dialog unmounts it (read
from its source, not tested, like the rest of the screen below). The guard is in the app only: the server and the argv
do not change ([Security](../security.md#box-overview-and-actions)).

**Test:**

- "B25: with its option on, Delete asks for the box name and sends only for the exact name; without it, nothing to
  type"
- "B25: for any typed text, Delete gives a request with data exactly when the text is the box name"

The tab's screen (`client/boxes-screen.tsx`) has no automated test: that it draws these views, that *Preview*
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
`#!/usr/bin/env node`, a box command that starts `podman`), so what it finds there lies in checked folders. Without a
`PATH` nothing more is checked. For a bare name, the module then looks it up on that `PATH` like execvp (the first
entry with an executable regular file of that name). A stat call that fails is a refusal with its error code; a program
that is not there is no refusal but ends as one that cannot start (`ENOENT`). A refused program never starts; a
cancel or the plugin's stop while the check runs ends the run with nothing started. The box command's list then
gives no list and one log line `box command: <path> <reason>`; an action fails as *could not start* with the one
log line `box action: <path> <reason>`. The reasons are fixed words: "belongs to another user", "is writable by
group or others", "is not a regular file", "is not an absolute PATH entry", `cannot be checked (<code>)`, "owner
cannot be checked on this system". No path and no reason reaches an answer. The started program gets the path as
written, or for a bare name as found on the `PATH`, as its argv[0], so a program behind a link sees the name it was
started by (a script's interpreter is handed the checked file instead, by the system). Paseo's CLI goes through the
same check by its bare name (PC8). An answer to start also says whether every part the check judged (the file, each
folder and link on its way, each folder of the `PATH`) belongs to root; the hardened starter's line in the tab takes
that answer in (LW4).

In a user namespace (box mode, where the daemon runs as the box's uid in the host user's rootless namespace) a stat
call gives each owner as the namespace sees it, so the module reads the namespace's uid map (`/proc/self/uid_map`, and
the overflow uid in `/proc/sys/kernel/overflowuid`) and judges each owner as the host sees it. The namespace's root
(the host user who made it) takes root's place in the rule, the sticky exception included; the daemon's user ID stays
one that may own a part. An owner the map leaves out, shown as the overflow uid (root of the host, or another user of
it: the namespace cannot tell them apart), may own a part too, but only one neither group nor others may write, the
sticky bit no exception. The overflow uid counts as left out even where a range of the map covers it. Any other uid of
the map (a sub-UID of some container) is another user. Only an owner the map gives as root of the host counts as
root's, so in box mode the answer never says that every part belongs to root, and the answer says it was judged in a
namespace. Without a namespace (the identity map, or no uid map on the system) the rule above holds unchanged; a map
that cannot be read or makes no sense refuses every program with the reason for a missing user ID.

**Test:**

- "B26: a box command owned by the daemon's user or root, in folders of root or that user nobody else may write, is
  started at its path", "B26: another owner, a part group or others may write, or no regular file is refused, naming
  the part", "B26: without the daemon's user ID every program is refused", "B26: a symlink is checked along the path
  as written and along the file it points to, and the file it points to is started", "B26: a program that is not there is no refusal but a program that
  cannot start", "B26: a bare name is looked up on PATH like execvp, and every PATH folder is checked", "B26: a box command (an
  absolute path) is started only when every folder of the PATH it gets is safe",
  "B26: for any owners and modes along /x/y/box, the program starts exactly when every part is safe, else the first
  unsafe part from the top is named", "B26: for any PATH, the match is started exactly when no entry of it is
  empty, relative or unsafe, else the first such entry is named", "B26: the answer says whether every part it judged
  belongs to root: the file, its folders, a link on the way and every PATH folder", "B26: the refusals are the
  documented fixed words" (`test/program-check.test.ts`, over
  a file system in memory)
- "B26: in a user namespace an owner counts as the host sees it: root, the host user and the daemon's user (the box's
  uid) may own a program, another sub-UID not, and none is all root's", "B26: in a user namespace an owner the map
  leaves out may own a program only when neither group nor others may write it or a folder above it, a sticky folder
  no exception", "B26: in a user namespace that maps root of the host, root's parts count as root's again", "B26:
  without a namespace nothing changes: the identity map and no map at all judge alike, and a map that cannot be read
  or makes no sense refuses every program", "B26: in a user namespace, for any owners and modes along /x/y/box, the
  program starts exactly when every part belongs to the host user, the daemon's user or no uid of the map and neither
  group nor others may write it (but a sticky folder of the host user), else the first such part from the top is
  named" (`test/program-check.test.ts`, with the uid map put in)
- "B26: a box command whose file or folder is unsafe gives no box list, starts nothing, and logs its path and why
  once; once repaired the next read lists" (`test/box-source.test.ts`)
- "B26: an action of a box command whose file or folder is unsafe fails as could not start, starts nothing, and logs
  its path and why once; once repaired it runs" (`test/box-actions.test.ts`)
- "B26: a stop that begins while the program check runs starts nothing: the box command", "B26: a stop that begins
  while the program check runs starts nothing: Paseo's CLI", "B26: a cancel while the program check runs ends the run
  with nothing started" (`test/child-run.test.ts`)
- "B26, PC8: a program behind a symlink starts as the checked file and gets the path as written, or as found on the
  PATH, as its argv[0]: the box command's form and Paseo's CLI's" (`test/child-run.test.ts`)

The tests start the box fixtures and the stand-in for Paseo's CLI from copies in a fresh temp folder
(`test/box-fixtures.ts`), since a checkout can lie in a folder group or others may write.

### B27

Without `AGENT_VAULT_BOX_COMMAND`, the built-in Podman way (`server/podman-boxes.ts`) answers behind the box command's
interface (`server/box-command.ts`): the list and the actions do not see which way answered, and the jobs, their limits,
B14's outcomes and B16's stop hold alike. The program is `podman`, a bare name looked up on the `PATH` of B4's
variables and checked by B26 before each start, never named by a setting; no shell, in `/`, with B4's variables. The
list runs exactly `ps --all --filter label=paseo-agent-vault.box --format json`; a container is a box when it carries
that label and its one name is `agent-vault-<label value>`, and becomes an entry of B1's form with that name, Podman's
state, `imageCurrent` when its image is the plugin's (`BOX_IMAGE`, B28), as preview `<base>:<port>/` (B34) from the
label `paseo-agent-vault.preview-port` when it holds a port of `PREVIEW_PORTS` written in plain decimal (else none, the
entry kept), no role, no profile and no memory;
every other container is skipped and counted, and output that is not a JSON array fails as B3's. No profile list runs
and `profiles` is null, without a log line. *Stop* and *Start* run exactly `stop` or `start` with the box's container
name; Podman's exit 0 is `done`, any other `refused`, and nothing it printed is kept. *New Box* and *Delete Box* run
as B29's steps, *Set Up Again* as B30's; a profile or memory change starts nothing and fails as *could not start*. Without an executable `podman` on the `PATH` (looked
for before the check, so a `PATH` folder the check would refuse adds no log line then) the list is "not available"
without a log line and an action fails as *could not start*. With the variable set, `podman` is never run by this way.

**Test:**

- "B27: without a box command, the list is Podman's boxes in the box command's form, with no profiles and no log line"
- "B27: without Podman on the PATH there is no box list and no log line; a Podman that fails gives one without its
  output"
- "B27: without Podman, a PATH folder the program check would refuse gives no log line either"
- "B27: a Podman the program check refuses starts nothing, and the log names its path and why"
- "B27: Stop and Start run Podman on the box's container as jobs; a refusal says refused, never Podman's output"
- "B27: what the built-in way does not offer yet fails as could not start and runs nothing; busy and full hold as for a
  box command"
- "B27: with a box command set, Podman is never run"
- "B27: through the plugin, the boxes answer lists the built-in boxes and Stop runs as a job"

### B28

The box image of the built-in Podman way (`server/box-image.ts`). Its name is `localhost/paseo-agent-vault-box:` with
the plugin version as the tag (`shared/plugin-version.ts`, held equal to `package.json`'s by the first test below;
characters a tag cannot hold become `-`), so a box is up to date
exactly when its image is this one. The Containerfile is part of the server bundle and copies nothing of the host in.
A build starts only through `agent-vault.boxes.image.build`, which the tab sends only from its build dialog, and
answers at once: one build at a time (`busy`), none with a box command set (`unavailable`, the image is the host's) or
once the stop has begun. The build writes the Containerfile into `box-image/` of the plugin's data folder (0644) and
runs exactly `build --no-cache --pull=newer --file=<folder>/Containerfile --tag=<image> <folder>` through B27's runner,
for at most 30 minutes (`IMAGE_BUILD_TIMEOUT_MS`, which the tab's texts name); Podman's exit 0 is `done`, every other end is `failed` with one of `IMAGE_JOB_FAILURES`, and the
log line names the exit code or the runner's reason, never what Podman printed. The boxes answer's `image` is null with
a box command or without Podman; else `present` from exactly `image exists <image>` (0 yes, 1 no, else null) and the
latest build. The *Boxes* tab shows the image line (`imageLine`) only then, with its build button, which opens the
build dialog (`imageBuildDialog`: what the build does, about how long it takes); a failed build is told by its fixed
reason in plain words; while a build runs, the list is read every 2 s.

With an own Containerfile (`AGENT_VAULT_BOX_CONTAINERFILE` of the daemon, `server/own-files.ts`; docs/setup.md,
"Built-in boxes: own Containerfile and agent rules") a build that made the plugin's image reads it now (B29's path
rules; in box mode through a helper container) and builds a second image on it: its first two instructions, after
blank lines and comments, have to be `ARG BOX_IMAGE` and `FROM ${BOX_IMAGE}`, else nothing of it is built and the job
fails as `own Containerfile not usable`, the log naming the path and why, never the text. The text goes as
`box-image/own/Containerfile` of the data folder (0644), and exactly `build --no-cache --pull=missing
--file=<folder>/Containerfile --build-arg=BOX_IMAGE=<plugin image> --tag=<own image> <folder>` runs within what is left
of the same 30 minutes (`--pull=missing`: the base is the plugin's image, which lies only on this host, so no
registry is asked for it; the real Podman test builds so on a `localhost/` base); an exit other than 0 fails as `own
build failed`. The own image is
`localhost/paseo-agent-vault-box-own:<plugin tag>-<first 12 hex of the text's sha256>`, so boxes start from it and a
box is up to date exactly when it runs from the own image of the file's text now (in box mode read for the list at
most every 30 s); without the variable all of B28 holds as above. The image line's `own` says so, `present` is then
whether the own image exists, its hint adds that this computer's additions are in it, and the build dialog says so.

**Test:**

- "B28: the image name carries the plugin version, as a tag Podman takes"
- "B28: the Containerfile brings Claude Code and Codex and runs as the box user"
- "B28: the build writes the Containerfile into the plugin's data folder and runs Podman's build with fixed arguments,
  as a job that ends done"
- "B28: a failed build, one past its limit and one the plugin's stop ends each fail with a fixed reason, never Podman's
  output"
- "B28: a second build while one runs is busy; without Podman the image line is null and a build fails as could not
  start"
- "B28: with a box command set, the image comes from the host: no image line, no build, Podman never runs"
- "B28: through the plugin, the boxes answer carries the image line and the build call starts the job"
- "B28: the image line shows only in built-in mode with a list, says whether this version's image is built, and offers
  the build" (`test/boxes.view.test.ts`)
- "B28: while a build runs or its call is under way the line says so and its button is disabled; the list is read fast
  meanwhile" (`test/boxes.view.test.ts`)
- "B28: a failed build says why in plain words by its fixed reason, in the danger tone, and offers the build again"
  (`test/boxes.view.test.ts`)
- "B28: the build dialog says what the build does and about how long it takes before anything starts"
  (`test/boxes.view.test.ts`)
- "B28 B76: a build builds the plugin's image, then the own one on it with fixed arguments; the line says so"
  (`test/own-files.test.ts`)
- "B28 B76: an own Containerfile without the FROM ${BOX_IMAGE} start builds nothing of it; the log names the path and
  why" (`test/own-files.test.ts`)
- "B28 B76: an own build that fails ends with its own fixed reason, never Podman's output" (`test/own-files.test.ts`)
- "B28 B76 box mode: the own Containerfile is read through the helper container, for the list at most every 30
  seconds" (`test/own-files.test.ts`)
- "B76: the own Containerfile has to begin with ARG BOX_IMAGE and FROM ${BOX_IMAGE}; Claude's rules have to be a JSON
  object" (`test/own-files.test.ts`)
- "B28: the image line with an own Containerfile adds that this computer's additions are in it, and the build dialog
  says so" (`test/boxes.view.test.ts`)
- "B76 box mode: the own Containerfile builds on the plugin's image; the box has its package and cannot write its
  managed settings" (`test/box-mode/own-files.test.ts`)

### B29

Creating and deleting a box in built-in mode (`server/built-in-boxes.ts`, Podman's arguments in
`server/podman-boxes.ts`), through B27's runner. A `new` without `project` is refused at once (`noProject`); a box
command never gets the project (the neutral box `none` alone is made without one, for a start: B33). The job looks the id up in Paseo's project list: a project that is not there, whose
folder's last part is not the box name, that is reached through a link, is no folder or holds `:`, `,` or a control
character, or that (links resolved, the own folders too) is the daemon user's home, Paseo's home or the plugin's data
folder or lies above one, lies inside Paseo's home or the data folder, or lies in a hidden folder directly in the
home, fails as `no project folder` with nothing run. Then, in this order: exactly `image exists <image>` (a missing image ends the
job `refused` before any owner changes), a preview port of 47100 to 47199 (the
box's own from its record `boxes/<name>/box.json`, else the lowest no other record holds; a record whose port lies
outside the range counts as none), the home
`boxes/<name>/home`, the Git identity (only `user.name` and `user.email` from `git config --global --get`, quoted and
escaped, into the new home's `.gitconfig`; a missing one gets no entry and a log line), exactly
`unshare chown -R -P -h 1001:1001 -- <paths>` for the home and the project folder each only while it is the daemon
user's (so a creation that failed before is made up for), then exactly `run --detach --name=agent-vault-<name> --label=paseo-agent-vault.box=<name>
--label=paseo-agent-vault.preview-port=<port>`,
the fixed options, `--publish=127.0.0.1:<port>:<port>`, `PREVIEW_URL` (`<base>:<port>`, B34) and `HOME`, the project folder on itself, the home
as `/home/node`, Paseo's uploads folder and the launches' CA file read-only on their own paths when they are there,
the project folder as working folder and the plugin's image; then one `exec` as the box user that sets the rights of
the home, `~/.claude`, `~/.claude/projects` and the project's transcripts folder (its path an argument, never part
of the script; for a project folder whose name Claude would shorten, `~/.claude/projects` alone, and no link), and the
daemon user's history link, which is made only where nothing else is. Delete runs exactly
`rm --force --ignore agent-vault-<name>`; with data also `unshare rm -rf -- <home>` and removes every link in the
daemon user's `~/.claude/projects` that points into that home (the project folder's and the worktrees'), the record and
the folder; never the project folder. Exit 0 of every step is `done`; a step
that ends otherwise ends the job `refused` and runs no later step; the job's limit holds for all its steps together,
and an error of the job's own ends it as *could not start*, never leaves it running.
Nothing Podman prints is kept.

A box with a project also mounts Paseo's worktrees folder of that project on itself, right after the project folder
(`server/paseo-worktrees.ts`): `<base>/<hash>` as `getPaseoWorktreesRoot` of Paseo 0.21.6 makes it, the base
`worktrees.root` of Paseo's `config.json` (trimmed, `~` the daemon's `HOME`, relative to Paseo's home) or
`<PASEO_HOME>/worktrees`, the hash Paseo's of the project folder (premise `worktrees-folder`), never the base or a
folder above it.
It is made before the box's port is chosen when it is not there, and the record names it (`worktrees`, null when the
box mounts none). It is not mounted, with a log line, when it or the nearest folder above it that is there is reached
through a link (nothing is made then), it is the project folder or above it, it is or lies above the daemon's `HOME`,
Paseo's home or the data folder, it lies in the data folder or (outside Paseo's home) in a hidden folder directly in
the daemon's `HOME`, or `config.json` is there but no JSON object (a leading byte order mark dropped, as Paseo does).
Paseo's home is Paseo's own: `PASEO_HOME` (also when empty), else `~/.paseo`, `~` the daemon's `HOME`, resolved; the
plugin's default data folder and its host id take the same.
Each start in a worktree (a working folder outside the project folder, in the worktrees folder the box mounts) links
the daemon user's history of its working folder into the box's home as creation links the project folder's, each time,
made only where nothing else is and not for a name Claude would shorten (each a log line). A worktree Paseo removes
leaves its link, which still points only into the box's home, until *Delete Box* with data.

In box mode (`AGENT_VAULT_BOX_HOMES` set by box mode's starter; docs/setup.md, "Box mode: built-in boxes") every
Podman call of the built-in way gets the daemon's `CONTAINER_HOST` when it is `unix://` with an absolute path, and with
it the daemon's `HOME` (`BOX_MODE_PODMAN_ENV`: rootless Podman fails without a folder for its configuration), and
outside box mode neither; the box command never gets it. *Create Box*, and *Delete Box* with data, first check the box
homes' folder: an absolute folder reached without links, neither the daemon's `HOME`, Paseo's home, the data folder
nor another data root (`BOX_MODE_GIT_ROOTS`, which leaves the box homes' folder out), nor in or above one; else the
job ends as *could not start* with nothing made, removed or run. A project folder must lie inside a data root and
not in the box homes' folder, else `no project folder`. Paseo's worktrees folder is mounted only inside a data root,
not in Paseo's home and not in, at or above the box homes' folder; else none, with a log line.
The home is `<box homes>/<name>`, made by the daemon itself
(0700); no `unshare` runs and no rights `exec`; of Paseo's home only its two attachment folders are mounted (invariant
BM28).
The launches' CA file
is never mounted itself: when it is a regular file that (links resolved) lies outside every data root and the box
homes' folder, read there without following a link, of at most 64 KiB of printable ASCII and line ends, and the folder
`proxy-ca` beside the socket `CONTAINER_HOST` names (the links above it resolved) is neither Paseo's home, a data root
nor the box homes' folder nor in one, exactly `run --rm --pull=never --network=none
--user=0:0 --entrypoint=/bin/sh --volume=<socket folder>:<socket folder> <image> -c <script> sh <folder> <CA text>`
runs before the box's `run` (at *Set Up Again* before its `rm`), writes the text as `proxy-ca.pem` there (0644, the
folder 0755, through a rename from a `mktemp` file of its own), and the box mounts that copy read-only on the CA file's path; else no CA, with a log
line. So no other mount lies in or above Paseo's home. Delete with data
runs only `rm --force --ignore agent-vault-<name>` and removes the home itself, following no link, read-only folders
in it too, within the job's limit.

The host's own files (`server/own-files.ts`) come only from the daemon's environment, never from a setting:
`AGENT_VAULT_BOX_CONTAINERFILE`, `AGENT_VAULT_BOX_CLAUDE_SETTINGS` and `AGENT_VAULT_BOX_CODEX_REQUIREMENTS`; in box mode
only through the starter's `--box-containerfile`, `--box-claude-settings` and `--box-codex-requirements`. Outside box
mode the plugin checks each before every use: an absolute path a box can mount, reached without links, of a regular
file of at most 64 KiB, neither in Paseo's home nor in the data folder (links resolved), and B26's rule for the file
and every folder above it (root's or the daemon user's, no write for group or others); a rules file, which the box
mounts as it is, also readable by others. In box mode the starter checks
them as the host user (exit 78, one sentence, nothing started): an absolute path to a file reached without links,
neither in `PASEO_HOME` nor in a data root (the box homes' folder is one), root's or the host user's alone to change
with every folder above it (so never the boxes' uid's); there a helper container reads each, as the host user,
exactly `run --rm --pull=never --network=none --user=0:0 --entrypoint=/bin/sh --volume=<file>:<file>:ro <image> -c
<script> sh <file>`, of at most 64 KiB. Claude's file has to be a JSON object. *Create Box*, after the image checks,
and *Set Up Again*, after the CA's copy, read the two rules files a variable names; one that cannot be used ends the
job `failed` as `agent rules not usable` with no box run (at *Set Up Again* the box left as it was), the log naming the
variable, the path and why, never the text. The box mounts each read-only, Claude's at
`/etc/claude-code/managed-settings.json` and Codex's at `/etc/codex/requirements.toml`, after the CA: outside box mode
the file itself, in box mode its copy (`claude-managed-settings.json`, `codex-requirements.toml`) in the CA's copy
folder, which the CA's helper writes with the copy's name as its third argument; no copy folder is a failure too. With
an own Containerfile, *Create Box* also needs exactly `image exists <own image>` and runs the box from it; *Set Up
Again* runs it from the own image its build made.

**Test:**

- "B29: Create Box gives the box's folders to its user once, then runs it with the fixed options, the project folder on
  itself, the home, uploads and CA read-only and a preview port on 127.0.0.1" (`test/built-in-boxes.test.ts`)
- "B29: no mount of a box lies above its project folder, and none names paseo.json on its own"
  (`test/built-in-boxes.test.ts`)
- "B29: a box mounts Paseo's worktrees folder of its project on itself, the one Paseo makes for it (its config's
  worktrees.root, relative to Paseo's home or absolute), made when missing, never the folder above it"
  (`test/built-in-boxes.test.ts`)
- "B29: a worktrees folder reached through a link, in the plugin's data folder, or of a config.json that is no object
  is not mounted: a log line, and the box is made" (`test/built-in-boxes.test.ts`)
- "B29: without PASEO_HOME, Paseo's default worktrees folder in ~/.paseo is mounted, though a hidden folder of the home"
  (`test/built-in-boxes.test.ts`)
- "B29: Paseo's home and its worktrees base as Paseo resolves them: PASEO_HOME with ~ or empty, worktrees.root
  trimmed, with ~, relative or absolute, a config with a byte order mark" (`test/paseo-worktrees.test.ts`)
- "B29: the folder name of a project's worktrees is Paseo's" (`test/paseo-worktrees.test.ts`)
- "B29: a second box gets the next port; Delete Box with data frees it and removes the home, the history link and the
  record, never the project folder" (`test/built-in-boxes.test.ts`)
- "B29: a start in a worktree links its history as the project folder's is linked, each time and idempotent, with the
  same checks", "B29: Delete Box with data removes every history link into the box's home, the worktrees' too, and no
  other", "B29: Delete Box with data that cannot read the daemon user's Claude projects folder does not end done",
  "B29: a project folder whose name Claude would shorten gets no history link, yet the box opens its Claude projects
  folder for a worktree's link" (`test/built-in-boxes.test.ts`)
- "B29: the plugin's data folder and host id lie in Paseo's home as Paseo resolves it: PASEO_HOME with ~ or empty"
  (`test/paseo-worktrees.test.ts`)
- "B29: Delete Box without data removes only the container; Create Box again keeps the home and the port"
  (`test/built-in-boxes.test.ts`)
- "B29: a link in place of a folder leads to nothing: Delete Box with data removes the box's own files only, and a
  folder of the user's own stays in place of the history link" (`test/built-in-boxes.test.ts`)
- "B29: in built-in mode a box is made only for a Paseo project: New Box without one is refused, and a project that is
  gone, of another folder name or behind a link fails as no project folder with nothing run"
  (`test/built-in-boxes.test.ts`)
- "B29: a missing Git value gets no entry and a log line; a value is quoted and escaped, never a line of its own"
  (`test/built-in-boxes.test.ts`)
- "B29: a Podman step that fails ends the job refused, never with Podman's output; with a box command the steps never
  run and it gets no project" (`test/built-in-boxes.test.ts`)
- "B29: through the plugin, Create Box makes the box for the project Paseo lists under that id"
  (`test/built-in-boxes.test.ts`)
- "B29: a step that outlasts the job's limit ends it as timed out, and no step starts after it"
  (`test/built-in-boxes.test.ts`)
- "B29: without the image nothing is given to the box's user and nothing runs but the image check"
  (`test/built-in-boxes.test.ts`)
- "B29: a step that failed is made up for on the next Create Box: the home still the daemon user's is given then"
  (`test/built-in-boxes.test.ts`)
- "B29: a project folder that is the daemon user's home, Paseo's home or the plugin's data folder, or lies above one,
  fails as no project folder with nothing run" (`test/built-in-boxes.test.ts`)
- "B29: the daemon's own folders count as they really are: a home reached through a link, and a project folder inside
  an own folder, fail as no project folder" (`test/built-in-boxes.test.ts`)
- "B29: in the daemon user's home a project folder may lie anywhere but in a hidden folder directly in it"
  (`test/built-in-boxes.test.ts`)
- "B29: a box record that is not one of the plugin's ends the job, never leaves it running"
  (`test/built-in-boxes.test.ts`)
- "B29 box mode: Create Box makes the home in the box homes' folder itself and runs no unshare and no rights step;
  Podman gets CONTAINER_HOST and HOME" (`test/built-in-boxes.test.ts`)
- "B29 box mode: of PASEO_HOME a box mounts only Paseo's two attachment folders, read-only on their own paths, and no
  CA file in it" (`test/built-in-boxes.test.ts`)
- "B29 box mode: Paseo's worktrees folder is mounted only where the data roots' rules hold: in a data root
  (nosymfollow), never in Paseo's home or the box homes' folder" (`test/built-in-boxes.test.ts`)
- "B29 box mode: the proxy's CA reaches the box as a copy the host user's helper container makes beside the Podman
  socket, read-only on the path the launches name" (`test/built-in-boxes.test.ts`)
- "B29 box mode: a helper container that fails ends Create Box refused before the box runs, and Set Up Again with the
  box left as it was" (`test/built-in-boxes.test.ts`)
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
  helper runs" (`test/built-in-boxes.test.ts`)
- "B29 box mode: a socket reached through a link into Paseo's home or a data root gives no folder for the CA's copy,
  already at the first Create Box" (`test/built-in-boxes.test.ts`)
- "B29 box mode: a CA file larger than 64 KiB, with other than printable ASCII, or a FIFO, is not copied and the box
  gets none" (`test/built-in-boxes.test.ts`)
- "B29 box mode: a CA file reached through a link is copied from where it really lies, and refused when that lies
  where a box writes" (`test/built-in-boxes.test.ts`)
- "B29: outside box mode a CA file of any size and bytes is mounted on its own path, as before"
  (`test/built-in-boxes.test.ts`)
- "B29 box mode: Delete Box with data removes the home itself, never through a link, and runs no unshare"
  (`test/built-in-boxes.test.ts`)
- "B29 box mode: a project folder outside every data root, or in the box homes' folder, fails as no project folder
  with nothing run" (`test/built-in-boxes.test.ts`)
- "B29 box mode: a box homes' folder that is no absolute folder reached without links, lies in or above Paseo's home
  or another data root, makes nothing and runs nothing" (`test/built-in-boxes.test.ts`)
- "B29 box mode: Delete Box with data removes a home with read-only folders in it, as Go's module cache leaves them"
  (`test/built-in-boxes.test.ts`)
- "B29 box mode: Delete Box with data under a box homes' folder that is not one removes nothing and runs nothing"
  (`test/built-in-boxes.test.ts`)
- "B29 box mode: a CA file in a data root or in the box homes' folder is not mounted, as a box could change it"
  (`test/built-in-boxes.test.ts`)
- "B29 box mode: Set Up Again under a box homes' folder that names the projects' root mounts no project folder as the
  home and runs nothing" (`test/built-in-boxes.test.ts`)
- "B29: CONTAINER_HOST and HOME reach the built-in Podman way only in box mode, and only with CONTAINER_HOST as
  unix:// with an absolute path" (`test/built-in-boxes.test.ts`)
- "B29: in built-in mode, Delete's option names the box's chats and settings and says the project folder stays"
  (`test/boxes.view.test.ts`)

### B30

*Set Up Again* in built-in mode (`BuiltInBoxes.renew` in `server/built-in-boxes.ts`), one job through B27's runner,
of at most the image build's limit and then a set up's (`BUILT_IN_RENEW_TIMEOUT_MS`) for all its steps together. A
box without its record, or whose recorded project folder is now not one B29 takes (gone, reached through a link, no
folder, or one of the daemon's own), fails as `no project folder` with nothing run. Then, in this order: the image
built anew as the image line's job (B28's exact `build`; a build under way is joined, never a second one started
beside it), which, unless done, ends the job `failed` with its fixed reason (`build failed` for an exit other than 0)
and leaves the box as it was (with an own Containerfile both of B28's builds); in box mode B29's copy of the CA,
which, unless it ends 0, ends the job `refused` with the box left as it was; B29's agent rules, read anew and in box
mode copied anew, which leave the box as it was when they cannot be used; exactly `rm --force --ignore agent-vault-<name>`; then the same `run` as B29's, with the
port and project folder of the record and the same home; then one `exec` as the box user that sets the daemon
user's `user.name` and `user.email`, read again with `git config --global --get`, with `git config --global` in the
box, each value as an argument after `--` and never part of the script, and removes one that is not set (Git's exit
1); a key Git could not read otherwise, or whose value a new box would not get either, is left as the box has it,
with a log line, and with neither key to change no `exec` runs. The box mounts Paseo's worktrees folder as B29 finds
it now, and only when that differs from the record's is the record's `worktrees` written anew, once the new box runs. Once
the new box runs, and with a project folder, the rights `exec` of B29 runs when the mark
`<data folder>/boxes/<box>/rights` is there, which creation writes before its `run` (outside box mode, with a project
folder) and which goes once that `exec` ends 0, at creation or here; then a missing history link is made as B29 makes
it, and a thing at its place that is no link to the box stays; each link it cannot make is a log line, as at creation. No owner, no other part of the record
and no history link that is there changes, and no right once the rights `exec` ended 0: no `unshare` runs, and the
plugin writes nothing into the home. A later step that ends other than 0 ends the job `refused` and runs no step after it; a Git identity
the box does not take is a log line. Nothing Podman prints is kept. The *Boxes* tab's Set Up Again dialog says, in
built-in mode only, that the image is built anew first and about how long that takes.

**Test:**

- "B30: Set Up Again builds the image anew, then replaces the box with the same port, folders and history link and
  writes the Git identity again inside the box, changing no owner and no right" (`test/built-in-boxes.test.ts`)
- "B29 B76: Create Box and Set Up Again start from the own image; a changed own Containerfile makes every box Update
  available" (`test/own-files.test.ts`)
- "B29 box mode: a helper container that fails ends Create Box refused before the box runs, and Set Up Again with the
  box left as it was" (`test/built-in-boxes.test.ts`)
- "B29 box mode: the proxy's CA reaches the box as a copy the host user's helper container makes beside the Podman
  socket, read-only on the path the launches name" (`test/built-in-boxes.test.ts`)
- "B30: a build that fails ends Set Up Again failed as build failed and leaves the box as it was; a later step that
  fails ends it refused" (`test/built-in-boxes.test.ts`)
- "B30: Set Up Again of a box without its record, or whose project folder is gone or behind a link now, fails as no
  project folder with nothing run" (`test/built-in-boxes.test.ts`)
- "B30: a build under way is joined, never a second one started, and Set Up Again goes on once it is done"
  (`test/built-in-boxes.test.ts`)
- "B30: a build that outlasts Set Up Again's limit ends it as timed out, and no step starts after it"
  (`test/built-in-boxes.test.ts`)
- "B30: Set Up Again in built-in mode may take the image build's limit and then a set up's"
  (`test/built-in-boxes.test.ts`)
- "B30: a Git value that cannot be read, or that the box would not take, leaves the box's own as it is"
  (`test/built-in-boxes.test.ts`)
- "B30: Set Up Again mounts Paseo's worktrees folder as it is now, and the record names it"
  (`test/built-in-boxes.test.ts`)
- "B30: Set Up Again of a box whose creation failed at the rights step runs that step in the box and adds the history
  link; a box with both keeps them as they are" (`test/built-in-boxes.test.ts`)
- "B30: Set Up Again adds a missing history link of a box made whole, leaves a thing at its place that is no link, and
  runs no rights step; each link it cannot make is a log line, as at creation" (`test/built-in-boxes.test.ts`)
- "B30: in built-in mode, the Set Up Again dialog says the image is built anew first and about how long that takes; a
  failed build is told by its fixed reason" (`test/boxes.view.test.ts`)

### B31

Every built-in box runs with the plugin's seccomp profile (`server/box-seccomp.ts`).
The profile `server/box-seccomp.json` is Podman's default of the version its test names with exactly three changes: `unshare` fails with `EPERM`, `clone3` with `ENOSYS`, and `clone` is allowed only without a `CLONE_NEW*` flag (else the default answer, `ENOSYS`).
B29's and B30's `run` carries `--security-opt seccomp=<data folder>/box-seccomp.json` right after the fixed options; the plugin writes that file (mode 644) before each, after the project folder check and before any Podman step.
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

In built-in mode, *Set Up Again*, *Stop* and *Delete* take the box alone (`server/box-lock.ts`): the job writes
`<data folder>/boxes/<box>/job` with the daemon's pid and start time (`/proc/<pid>/stat`, field 22), then reads
`sessions/`; while a session file names a live process the job runs no Podman step and ends as *is in use*, and the job
file goes.
A file names a live process only while a process with its pid and its start time runs (`holds` of
`server/lock-reader.mjs`, whose text the own starter holds as it is, invariant OS2). A session file of a process that
is gone, of a pid another process has now (its starter killed hard, the pid used again), or without a start time is
removed and counts for nothing; an entry no starter made (another name, a folder) counts for nothing too (a folder
stays).
While such a job runs its job file stands, so no own starter goes in (invariant OS2); it goes with the job, also when
*Delete* removed the box's folder.
*Create Box* and *Start* take nothing alone.

**Test:**

- "B32: while a session holds a built-in box, Set Up Again, Stop and Delete answer is in use and run no Podman step; a
  session that is gone, or whose pid a process of another start time has now, counts for nothing", "B32: while Set Up
  Again runs, the box's job file names the daemon by pid and start time, so no own starter goes in; it goes with the
  job" (`test/built-in-boxes.test.ts`)

### B33

In built-in mode a creation (*Create Box*, or a start's, `BoxActions.ensure`) first writes
`<data folder>/boxes/<box>/creating` with the daemon's pid and start time (as B32's job file); a mark counts as a
creation under way only while that process runs, read as B32 reads it; any other mark (`missing`, a pid alone, one
whose process is gone or whose pid another process has now) counts as `missing`, never as a box made, as such a
creation never got to `podman run`. Once the box is made the mark goes, a creation that ends
otherwise leaves `missing` in it, unless the box ran by then: once `podman run` of the box ends 0 the mark goes, so a later step that
fails leaves a box to start, never one to create again; its rights step and history link B30's *Set Up Again*
makes up for. *Delete Box* without data marks the box `missing` too (the
next start creates it again), *Set Up Again* clears that once its box runs, and with data the mark goes with the box's
folder. A start's creation joins one under way for the same project (or for none, the neutral box), never starts a
second; one under way for another project is refused as `otherProject`, another job on the box as `busy`, and without
the built-in way it is `unavailable`. A `new` with a project for the name `none` is refused (`invalid`).
The neutral box `none` is made only for a start without a project, never from the tab's *New Box*: no project folder
mounted, the box home its working folder (`--workdir=/home/node`), the home given to the box's user, no rights step
and no history link; its record keeps the project as null. *Set Up Again* makes it the same way.

**Test:**

- "B33: a start without a project makes the neutral box: no project folder, its home the working folder, no rights step
  and no history link; Set Up Again keeps it so", "B33: the tab's New Box never makes the neutral box without a
  project", "B33: a creation marks the box with the daemon's pid and start time while it runs and leaves `missing` when
  it fails; Delete Box without data marks it missing, with data the mark goes", "B33: while another job runs on the box,
  a start's creation is refused as busy; a creation without the built-in way is unavailable", "B33: a start never joins
  a creation of its box name for another project folder; the tab never makes `none` for a project", "B33: Set Up Again
  of a box deleted without its data clears its missing mark; a creation that fails once its box runs leaves no mark"
  (`test/built-in-boxes.test.ts`)

### B34

The base of a built-in box's preview (`shared/preview-base.ts`, the one rule for the plugin, the app and box mode's
starter) is `AGENT_VAULT_PREVIEW_BASE` of the daemon's environment, never a setting of the app, when that rule takes it:
`http://` or `https://` and a host of lower-case letters, digits, dots and hyphens (labels of at most 63, at most 253
in all) that URL parsing writes back as it is, with no port, path, user, password, query or fragment. Unset or empty,
the base is `http://127.0.0.1`; one the rule does not take leaves that default, and the plugin writes one log line at
its start that names the variable, never its value.
From that one base: a new box's `PREVIEW_URL` is `<base>:<port>` (B29), the built-in list's preview is `<base>:<port>/`
(B27), the boxes answer names the base as `previewBase` and holds every preview to `safePreview` at it, and the tab
shows and opens a preview only at it (B9). The port stays published on `127.0.0.1` alone, whatever the base.
With a box command the list is checked at the default base, and the answer names that: the base is the built-in boxes'
alone, and the box command never gets it.

**Test:**

- "B2 B91: a preview base is http or https and a host of letters, digits, dots and hyphens, nothing more"
- "B2 B91: with a base set, an http preview survives only as exactly <base>:<port>/, and the loopback preview no more"
- "B1 B91: the box list keeps an http preview only at the base it is read with, and skips the entry otherwise"
  (`test/boxes.test.ts`)
- "B91: a preview base applies to built-in boxes alone: a box command's loopback preview stays, at the default base"
  (`test/box-source.test.ts`)
- "B91: with ... , Create Box gives the box PREVIEW_URL ... and publishes the port on 127.0.0.1 alone"
  (`test/built-in-boxes.test.ts`)
- "B91: through the plugin, the boxes answer names the preview base of the daemon's environment and lists each preview
  at it", "B91: a preview base the plugin does not take is logged once at the start, and the default stands"
  (`test/podman-boxes.test.ts`)
- "B9 B91: with a preview base the answer names, a built-in box's preview shows and opens only at that base"
  (`test/boxes.view.test.ts`)

### B35

Rules per built-in box (`server/project-rules.ts`): a folder named only by `AGENT_VAULT_BOX_PROJECT_RULES` of the
daemon's environment (in box mode only the starter's `--box-project-rules`), never a setting of the app. Its subfolder
named as the box, a name of the box name pattern (never `.`, `..` or one with `/`), goes to that box alone; a box
without one gets nothing of it, and the rules for every box (B29) stay mounted in each. Each part of the subfolder is
mounted read-only: `managed-settings.json` at `/etc/claude-code/managed-settings.d/50-<box>.json`, `CLAUDE.md`,
`.claude/`, `hooks/` and `bin/` at their names under `/etc/claude-code`, `codex-skills/` at `/etc/codex/skills`; the
file `no-preview` makes the box without `--label=paseo-agent-vault.preview-port`, `--publish` and `PREVIEW_URL`. Any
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
  AGENT_VAULT_BOX_PROJECT_RULES when the boxes' uid owns a file in a box's subfolder"
  (`test/box-mode/own-files-owner.test.ts`), "B95 box mode: a helper lists and copies a box's project rules as the host
  user; the box reads them and cannot write its 50-<name>.json" (`test/box-mode/own-files.test.ts`)
