# Contributing

```bash
nvm use               # the Node version in .nvmrc, the one CI uses
npm run setup         # installs the locked dependencies (npm ci)
npm run format        # Prettier writes the formatting of the code, JSON and YAML (.prettierrc.json, .prettierignore)
npm run format:check  # checks the formatting without writing
npm run typecheck
npm run lint          # ESLint with its typed rules (eslint.config.mjs) over every file the typecheck sees
npm test              # every test file (scripts/test.mjs): first the files without a cost check, several at once, then those with one, alone
npm run build:check   # compiles the package files as npm publishes them (scripts/package-copy.mjs); installs Paseo's compiler once into ~/.cache/paseo-compiler
npm run smoke         # compiles as build:check does, then runs the server bundle with Paseo's loader against the fake Infisical (offline)
npm run check         # format:check, typecheck, lint, test and smoke (smoke holds the build check), as CI's check job runs them
```

Locally, run `npm run format`, `npm run typecheck` and `npm run lint` after each change and the test files the change
touches, each once (`node --import tsx --test test/<file>.test.ts`). The full suite, the build check and the stress run
are left to CI: it runs the same checks on every pull request, then the whole suite three more times, each round with a
new seed. So every random test (each reads `FC_SEED` through `propertyOptions` in `test/property.ts`) runs on new
inputs, and every test that depends on timing is repeated, with no list of files to keep. The seed is drawn from the
range `propertyOptions` takes (`randomSeed`, in the same module) and named in the log and in a notice of the run as
`FC_SEED`;
docs/invariants.md, "Other seeds and replaying a failure", says how to replay it. The stress job runs
`scripts/seed-sweep.sh`; a change to the random tests or their seeds runs it locally before its pull request, so
every failure new seeds find shows in one run, with its seed, rather than one per CI round. A deliberate bug to see a
test fail is only for a new test that guards a rule, and only in the code that test guards.

When CI fails, reproduce the failure locally and fix it there. `npm test` names each failing test also as an error
annotation of its job (`scripts/gh-annotations.mjs`), which the checks API returns where the job log cannot be read. Once a pull request is ready to merge, add follow-ups
as a new pull request rather than pushing to it.

Everything on GitHub (issues, pull requests, comments, reports) is written in English, whatever language the
chat with the owner uses.

The tests run without network against a stand-in for the Infisical API (`test/mock-infisical.ts`).
[docs/infisical-api.md](docs/infisical-api.md) lists the Infisical behavior the plugin relies on, as checked
against Infisical Cloud.
[docs/invariants.md](docs/invariants.md) lists the invariants the tests check, one file per area in
`docs/invariants/`, each with its test, and says how to run the random tests with other seeds.
[docs/review.md](docs/review.md) says how every change is reviewed and its findings fixed, and holds the prompt
for an outside review and the rules that decide which findings are fixed before a release.

## Checking against a real Infisical

`npm run smoke:live` checks the Infisical behavior the plugin relies on against a real Infisical and proxy: login, service list, a session with
one whole bundle, a request the proxy brokers and one it refuses, the host conflict between two services, and
revocation. Use a test identity with test bundles; the script revokes every session it opens and never prints
tokens or secrets.

```bash
SMOKE_INFISICAL_URL=https://eu.infisical.com \
SMOKE_PROXY_URL=https://proxy.example.com:17324 \
npm run smoke:live
```

It reads `client-id`, `client-secret` and `project-id` from `~/.config/paseo-agent-vault` (or
`SMOKE_CREDENTIALS_DIR`). The other settings are listed at the top of [scripts/smoke-live.ts](scripts/smoke-live.ts).

## Upstream watch

What the monthly upstream watch checks, how it runs, and what a pull request that changes how the plugin uses
Paseo or Infisical updates with it: [.claude/skills/upstream-watch/SKILL.md](.claude/skills/upstream-watch/SKILL.md)
("Keeping it current"). Such a change also counts when it is only a fact in `docs/` about Paseo or Infisical.

## CI toolchain

The actions in `.github/workflows/` stay pinned by commit hash with their version as a comment; Dependabot
(`.github/dependabot.yml`) opens a pull request each month that moves both. The Node version in `.nvmrc` is raised
by hand to the newest release of its major version: Dependabot never updates that file.

## Never a required plugin

Paseo lets a plugin be marked `required`. This plugin never is: no code, setup step or default sets it,
nothing in the plugin or its docs assumes it, and the setup docs say it is not required
([docs/setup.md](docs/setup.md), "Before you start and install", which also gives the reason).

## Releasing

1. Raise `version` in `package.json` (and `package-lock.json`, `npm version <x.y.z> --no-git-tag-version`) and
   add a section to `CHANGELOG.md`, in a pull request.
2. After the merge, tag the merge commit `v<x.y.z>` and create a GitHub release from it.
3. The tag runs `.github/workflows/publish.yml`: `npm run check`, then `npm stage publish` through npm's trusted
   publishing (no token). A maintainer approves the staged version on npmjs.com (*Staged Packages*, 2FA); only
   then is it live.

## UI texts

- A button, a toggle and a jump say what they do in Title Case, as Apple writes it: every word capitalised, but
  *a*, *an*, *the*, *and*, *or*, *of*, *in*, *on*, *to* and *for* small inside the label (*Check Again*, *Got It*,
  *Open in Claude Accounts*, *Delete Box, Files and Chats*). `titleCase` in `client/ui-texts.ts` writes it.
- Titles, pills, hints, notices and sentences stay in sentence case, and so do state words (a row's *Setting up…*),
  also where a disabled button says the same idea as a label (*Setting Up…*). A name someone gave (a group's) stays
  as written inside a label (`asWritten`).
- A button that opens a dialog ends with "…"; a jump to another tab names that tab (*Open in Boxes*) and shows a
  chevron, or ends with "›" in a Paseo settings row (*Open Settings ›*). A line of a More panel that leads to another
  tab is pressed as a whole and shows only the chevron at its right end; a screen reader reads its label, its value
  and the tab it opens (*Claude account: Studio, the active account. Open in Claude Accounts*, the tab written by
  `openIn`, the whole by `spokenLine`). A button on such a line that does something else keeps its words
  (*Change…*). A disclosure toggle says *More* while closed and *Less* while open; one whose closed word names what it
  opens (*Learn More*, *Advanced*, *Choose*, *Details*) also says *Less* while open.

`test/ui-texts.test.ts` follows every label handed to `Button`, `SettingsAction` (`actionLabel`), `LearnMore` and
`RowNotice`, and every label of a More line's jump (`FactJump`), back to its text, through the view models, the texts
modules and shorthand properties, and fails on one that is not in Title Case or that it cannot follow (a template
placeholder that is no text, a spread, a `let`, an object without a type). A literal given to `titleCase` or
`asWritten` is checked as written, so the plugin's own words are written in Title Case and `asWritten` is only for
names someone gave. It checks each screen's toggles for *Less* while open and *More* (or what it opens) while
closed: a `Button` with `expanded`, also on a negated state, any choice between two disclosure words, `LearnMore`
and `RowNotice`; a choice on another state than the toggle's is a label it cannot follow.

## Fixing a bug: one-off or a class?

Signs of a class: it is the second fix of the same kind; the fix is a guard such as "did X change in the
meantime?" or "check again after waiting"; the fix repeats a check that already exists elsewhere; looking for
the same pattern finds a sibling in the code.

A class is handled as one only when an instance of it is a blocker ([docs/review.md](docs/review.md): a user could
meet it, or data or secrets are at risk), or when the same bug shows up in the shipped code a second time. A class
below that is fixed instance by instance and gets no section below, no test over the class and no source check.

The pull request that meets a class fixes its instance, says "one-off" or "class" and names the siblings it found.
What solves the class is not built there: it is proposed as a backlog ticket
([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)) and becomes a pull request of its own once the
maintainer agrees.

A class is solved by the first of these that can close it:

1. Structure: one module alone does the thing the class gets wrong, so the wrong shape does not compile or cannot be
   reached (a type only that module makes, a value only it hands out). No check is needed.
2. A rule of a maintained linter, as the tool's authors keep it in step with the language.
3. A source check of this repository that reads code by pattern, for a class neither can close; its section says
   why.

A class that is solved gets a test over the class, not the instance (an invariant over many generated inputs or
event sequences), listed in its area's file in [docs/invariants/](docs/invariants.md), and its section below.
A class closed by a linter rule has the rule as its test over the class: its section's "Covered by" names the rule in
`eslint.config.mjs`, and docs/invariants/ gets no entry for it.
The pull request that closes a class by structure or a linter rule also deletes what that makes redundant: the
class's source checks, their own tests, the per-instance tests the class test covers, and the sentences in its
section and in docs/invariants/ that describe them.

A gap in a check (a shape a source check misses, a changed line a test lets through) is fixed in that check, and
only when the code holds an instance the check misses or a blocker depends on the check. Otherwise it is no finding,
and no check is built to check a check.

## Known classes

Invariant IDs refer to the files in `docs/invariants/`, listed in [docs/invariants.md](docs/invariants.md).
The Switchboard part brought its ten classes along (Switchboard's `CODING_STANDARDS.md`, "Classes"): each is a
section here or part of one, named there by its old name in italics, so a reference to it still finds its section.
Each class is a section: its name as the heading (the rest of a long name below it), "How it is handled" with each
sentence starting a line of its own, and "Covered by" as a list, one item per test, invariant or group of them with
their file.
Lines stay short (at most 400 characters, `test/doc-test-names.test.ts` checks it), so two pull requests that change
one class meet in a line only when they change the same sentence.

### State read at one point of an async flow and used at a later one

Switchboard's *Stale decision*: a write acting on reads from before another call, the clock one of them

**How it is handled:**

One immutable connection object (settings, client, catalog; `server/connection.ts`), replaced, never changed.
A host lock (`server/host-lock.ts`): launches hold it shared; connection and credential changes and stop hold it
exclusively, so they wait for launches under way and never interleave with them or each other.
Per project, decisions and fetches run one at a time and read the connection when their turn comes; a panel revoke,
assignment changes and catalog reads revoke in that same turn, so a panel revoke waits only for its own project.
A launch uses the one connection its session came with.
Shared reads (catalog, proxy CA) never report a read that began before they were asked for (`server/shared-read.ts`).
A login reads the client ID and secret as one pair (`readCredentials` in `server/infisical.ts`), so a credential save
that lands meanwhile gives it the old pair, the new one or a refusal, never one of each.
On the settings screen, the fields are locked while a save runs, also on the page opened again meanwhile, so the draft
a save started from is the draft it ends with (`client/draft.ts`); only the latest catalog refresh shows its result.
In the Switchboard part, the last read before a write decides, and no fresh read is filtered by an earlier decision
(SR10): each write decides on a read made right before it (`server/switchboard/writes.ts`, SX1), and a source check
refuses any other await between a decision and its write there; stage 1's decision reads the run and the settings
after every slow read it makes (the timeline, Paseo's schedule list) and decides on those, and for the workspace's
archive reads the open agents last, after them (`decideRun` in `server/switchboard/run-decision.ts`, SR3, which names
the rest window after the last read); the workspace check counts the run itself, and a run opened again after its
archive keeps its workspace; the owner's push about a new agent schedule too, read again after the create
(`decidePush` in `server/switchboard/request-decision.ts`).
An answer that gives out Paseo's data is decided as a write is: `GET /schedules` answers from `decideList`, which
reads the sender and the settings again after Paseo's list; the routes in `server/switchboard/requests.ts` hold no read
of Paseo (their context and deps give them none: a request's reads open only in `request-decision.ts`, SR10), and a
source check keeps every such answer there, right after its decision, however the answers are imported (SS9).
A request's token and badge are decided again with every decision, from memory right after its last settings read
(`settingsRead`, the one way besides the owner's push to the settings), so a token set while the request waited
refuses it (SL4).
The wait in a shared queue is an await like any other: a change of the keys carries its decision (`KeyCheck`) and runs
it when its turn in the keys' queue comes, right before its files, so `token.set`
(SL5) decides there; `keys.ts` writes the keys only through `KeyFolder.write`, which awaits the check it is handed
right before the files (SK7 says what the type holds, what the tests hold and the gap left); an
agent's start gets its badge on the settings applied once the instructions' reads are over, not before them
(`openBefore` in `server/switchboard/stage2.ts`, SL1).
In the Claude accounts part, a decision about an agent (a move, a wait, a waiting agent going on, the account at an
open) is a `Decided` value that only `decidedNow` makes (a class with a private field, so an object literal or a copy
spread from an older decision is a type error, and `staleBecause` refuses any other copy at run time, C12), after the
last await before it and on one read of the settings (the settings object, which a change replaces, what happened to
the agent from outside, `AgentChanges`, whose counts of messages, closes and archives nothing resets or deletes while
the plugin runs, and its wait, the record itself); `move`, `wait` and `goOn` in `server/claude-accounts.ts` take it
and do nothing once the settings changed, someone wrote to, closed or archived the agent, or its wait is another
record, and `goOn` checks right before opening the agent again and right before telling it to go on, then also the
stop's begin; a source check holds the rule, and every await of these decisions goes through one seam (`step`), so a
test changes things after each of them (C12).
The waiting record is written only by compare and set, `ClaudeStore.replaceWaiting`: a wait is replaced or taken off
only while the record there is the one the writer's decision saw (`wait`, `leave`), or, for a message or an archive,
the one there now (`endWait`, which waits for the store's first read of its file, as a close's or an archive's taking
off of a move does); a second source check keeps every other write of it out (C12), and a waiting agent leaves the
list only once it was told, or its going on failed while the decision held (C7, P2).
Every rule about time in stages 2 and 3 is decided on the decision's own time, one read of the part's clock right
after its last read (`clock` in `server/switchboard/request-decision.ts`), which the decision hands to its write.

**Covered by:**

- S1, S1-known, S1-strict, S1-handout, S1-over, S2, S2-latest, S3, S3-asked (session model,
  `test/session.model.test.ts`)
- H1-H4 (`test/host-lock.test.ts`)
- D1-D3 (`test/draft.test.ts`)
- "a login never sends a client ID and secret that were not stored together, wherever a save lands" in
  `test/credentials.test.ts`
- SX1 (the request model, `test/sb-decided-before-write.test.ts`, "turned off while paseo schedule create runs: the
  schedule stays, the owner's push is not sent" in `test/sb-fresh-decision.test.ts`), SL1 ("turned off while the
  instructions are read: the agent's start is left as it is, without a badge" in `test/sb-instructions.test.ts`)
- C12 (`test/claude.plugin.test.ts`; its two source checks and the store's compare in `test/claude.model.test.ts`),
  with C7 and C10 for automatic switching turned off during a resume's check and for the account a resumed agent opens
  on, C7 and P2 (`test/stop.test.ts`) for a wait written while the agent is told to go on and for a message that fails
  or answers after the stop is over
- SR3 (`test/sb-stage1-last-check.test.ts`) and SR10 (a change after every call of stage 1's turn handler,
  `test/sb-stage1-interleave.test.ts`; the decision check in `test/sb-rules.test.ts`)
- SX1, SL4, SS9, SK7 and SL5 (every change of one list after every call of each route of the listener and
  `token.set`, the wait in each queue included as the release or write of what is held ahead,
  `test/sb-wait-interleave.test.ts`; the answer check in `test/sb-rules.test.ts`; types for the rest: a request's reads
  open only in `request-decision.ts`, the keys written in `keys.ts` only through `KeyFolder.write` (SK7);
  the settings read in `test/sb-fresh-decision.test.ts`; the waits in a queue in
  `test/sb-identity.test.ts`, `test/sb-list-delete.test.ts` and
  `test/sb-job.test.ts`, the order of a change's check in `test/sb-keys.test.ts`)
- The field lock and the latest-refresh rule on the settings screen have no automated test
- The decision time: "the thread record's created is the decision time of the record write: the clock moved on during
  the agent create counts" (`test/sb-message.test.ts`), "the first run and the mark's expiry are decided on the same
  decision time as the minimum interval's window" (`test/sb-schedules.test.ts`), "a thread that turns 7 days old while
  its reply is counted gets 404 (thread-expired): the send decides the age at its own decision time"
  (`test/sb-reply.test.ts`), "the cap counts a create with an unclear outcome at the decision time: one whose two CLI
  time limits end during the cap's ls no longer counts" (`test/sb-stage3-marks.test.ts`)

### Work that outlives its lease changes shared state, or starts after the plugin stopped (Switchboard's *Outlives the stop*)

**How it is handled:**

A launch's work on project state runs only under `held(lease, …)` in `server/sessions.ts`, which forks the launch's
lease first: once the lease has ended (the launch ran out of time), the work stops there, before it decides or changes
anything.
Work that may outlive the launch (a fetch, a renewal) takes a lease of its own before it marks anything.
Decisions about sessions (hand out, fetch, renew, revoke) are made only under a lease, in the project's turn or with
the host lock held exclusively.
Outside these, project state only records and reports: `prune` drops expired sessions, `recordError` keeps the last
error for the panel, and `trackAgent`, `untrackAgent` and `trackTerminal` note who uses which session for "restart
needed"; none of them decides anything.
The CA path goes to launches only once its record is written, so the next start finds what launches used.
The stop is one object with two moments (`PluginStop` in `server/stop.ts`): once it has *begun*, nothing new starts
and nothing changes Paseo or sends a notification, also not work already under way; once it is *over* (its stop
function returned, also after running out of time), nothing lands.
Both are enforced at choke points every caller passes, not by checks in each caller: everything the plugin registers
with Paseo or calls on it goes through `PluginStop.host` (RPCs, hooks, usage source, settings listeners,
notifications, and Paseo's API narrowed to `PASEO_CALLS`), where every call `PASEO_CALLS` names a change and every
notification throws "The plugin stopped" once the stop has begun (`refuseOnceBegun`), so a change added there is
refused without more code and no caller needs to check `begun` before a Paseo change; and every file write or deletion
goes through `DataFolder` (`server/data-dir.ts`), whose writes refuse once the stop is over and which the stop waits
for while under way.
Background work reads the stop's `begun` (Claude account checks, resumes).
The box command starts in one place, `BoxCommand` (`server/box-command.ts`), shared by the box list (with its profile
list) and the box actions; it holds the stop's signal, so once the stop has begun it starts no program, and the runs
under way (list and profile reads and action jobs) are killed with their process group, a job then ending `failed`
with "stopped with the plugin".
An action call answers at once and leaves its job to run, so the stop, not the call, ends it.
Paseo's CLI starts in one place too, `PaseoCli` (`server/paseo-cli.ts`), which holds the stop's signal the same way:
once the stop has begun it starts no run, and the runs under way are killed with their process group and end
`stopped`.
However a run of it ends, also when `paseo` ended first, its process group is killed then, so nothing in that group
outlives the run (a program in a session of its own leaves the group, PC3).
The Switchboard part's stages 1, 2 and 3 still ask the stop's `begun` right before each Paseo change and push, the
clean-up of an agent a message made and the owner's push about a new agent schedule too (SR11, SX1; in stage 1 a
source check in `test/sb-rules.test.ts` finds a write not preceded by `stopped()` after its last await): not to
enforce the rule, which the central refusal holds anyway, but only so the part does not make the call and its log
gives the right reason, that the stop has begun, instead of a failed write.
What each moment guarantees is in P1-P3; what stays outside (what Paseo does with a call made before the stop was
over, requests to Infisical) is under "Not covered" there, with no change planned.

**Covered by:**

- S5-renew (the session model lets launches run out of time at random points)
- H2 (a released lease cannot be forked)
- "review 3: a start that runs out of time during its workspace lookup does not stop renewals" in
  `test/plugin.test.ts`
- "ci: launches get the CA path only once its record is written, so a restart finds it" and "ci: a stop waits for a CA
  write under way" in `test/proxy-ca.test.ts`
- B8 (`test/box-source.test.ts`)
- B16 (`test/box-actions.test.ts`)
- PC3, PC5 (`test/sb-paseo-cli.test.ts`)
- SR11 (`test/sb-stage1-stop.test.ts`, the stop's begin walked over every step of stage 1, and the source check in
  `test/sb-rules.test.ts` with its self-test)
- SX1 (`test/sb-late-send.test.ts`, `test/sb-schedules.test.ts`)
- P1-P3 (`test/stop.test.ts`)

### Pending follow-up work kept in one slot that a later event overwrites or clears, or handed to someone who cannot do it

Switchboard's *Lost intent*: a Paseo write that completes after its time limit, once the part gave up on it, with
nothing to record it

**How it is handled:**

One check per vault (`server/leftovers.ts`), with numbered notes, each with its own due time: a check runs when the
earliest note is due and clears only the notes that were due and made before its list read began, so a later note
never puts off an earlier one.
A connection or credential change keeps the old vault's check, which runs with the retired client (access token only);
if that client cannot log in, the log says that sessions of the old connection may stay active until they expire.
A stop runs every check still noted within its time, and the log says when the next start has to look.
It leaves a check to the next start only for the vault that start uses: one function decides it once for every report
at the stop (`nextStart` in `server/plugin.ts`), the vault in use only while the settings as saved still make the same
connection.
When they make another connection, the stop retires the old client, as the change it overtook would have; when they
cannot be read, also not in time (P5), the client stays able to log in for the stop's revocations.
Either way the log says its sessions may stay active until they expire.
A revocation the retired client can no longer make leaves the revocation queue, so the check of the connection in use,
which lists the host's sessions, finds it.
In the Switchboard part every timed Paseo write goes through `timedWrite` (`server/switchboard/writes.ts`), whose type
asks for its late handling: a clean-up that runs once a call that lost to its limit completes (an agent created late
is archived), or the word that says why none is needed (`LateHandling`); stage 3 keeps no intent of its own, since
Paseo's schedule list is the truth and a create with an unclear outcome counts toward the cap in memory until the list
shows it (SS3).
A source check allows `within(` only in `server/switchboard/reads.ts` and in `timedWrite` (SC5).

**Covered by:**

- S1-lost (the session model loses Infisical's answers at random, and after a stop starts the plugin anew on the same
  data)
- "review 3: a session request without an answer during a check for leftovers is looked for later", "review 3: a
  session request without an answer is looked for after a connection change", "review 3: an old connection's check for
  leftovers that cannot log in says the sessions may stay", "final review: a session request without an answer just
  before a stop is looked for at the stop", "final review: a stop that cannot look for such a session says the next
  start revokes it" and "final review: a revocation the replaced client cannot make is handed to the current
  connection's check" in `test/plugin.test.ts`
- "example: a session request without an answer at a stop that overtakes a connection change is not left to the next
  start" in `test/session.model.test.ts`
- "example: a session request without an answer at a stop that overtakes a connection change and cannot read the
  settings in its share may stay, and the log says so" in `test/session.model.test.ts`
- "final review: a later request without an answer does not put off the check for an earlier one" in
  `test/units.test.ts`
- SC5 (`test/sb-rules.test.ts`)
- "an agent create that completes after its time limit: the agent is archived once it appears, and that is logged"
  (`test/sb-late-send.test.ts`)
- "a thread record write that completes after its time limit leaves no thread record on the discarded agent"
  (`test/sb-message.test.ts`)
- SS3 (`test/sb-stage3-marks.test.ts`)

### An await without a deadline in the stop path

So an outside call that is slow or never answers holds up the revocations past Paseo's SIGTERM or keeps the stop from
returning

**How it is handled:**

Every await and every returned call in the stop path's functions (`nextStart`, `stopping` and the stop function in
`server/plugin.ts`) is bounded by the stop's deadline or, in a turn that begins after the stop's time is up, by a time
of its own (the settings read: its own share): it goes through `untilAborted` with the stop's signal, passes that
signal or calls another of these functions.
A source check over these named functions fails on any other, with `stop.end()` as its one named exception; what the
functions they call do with the signal is not part of it.
The details, the settings read's share of the stop's time, and what is left as it is:
invariant P5.

**Covered by:**

- P5 (`test/stop.test.ts`)

### A request of Paseo with no deadline for the whole of it

So it outlives the 30 s Paseo gives one request: a sum of bounded steps, a shared queue, or a call with no bound; also
a remaining time with a floor (a time limit raised to a least amount once it has run out, so a fast call begins after
it and the flow decides and writes on), and a bound only stated, not measured (a handler's `HookShare.boundMs` that
nothing checks it keeps)

**How it is handled:**

The budget sits at the one place every registration passes, `PluginStop.host` in `server/stop.ts`:
`PASEO_REQUEST_BUDGET_MS` (25 s, below Paseo's 30 s).
An RPC or a usage read answers "The plugin did not answer in time" once it has run out; each hook handler is
registered with its share (`HookShare`, required: a share left to be the rest of the budget once fell below its
handler's own limit, the Switchboard part's `turnAfterMs` of 20 s after the Claude accounts' 10 s, as they were then)
and answers `undefined` once that has run out, or throws for a launch hook (`LaunchHook`, a hook whose answer can
carry `env`, named by type), so Paseo fails the launch rather than start it without its session, and registering
throws when the shares of one hook's handlers together pass the budget, as Paseo calls one plugin's handlers of a hook
one after another in one request.
Either way the work runs on, counted by the stop.
Work longer than a request runs after the answer as background work the stop counts (`StopState.background`: a
switch's reopening after a failed turn) or waits a bounded time (a check's wait for the resumes its checks let go on;
opening an agent again and telling it to go on).
A source check fails on `handle` or `addHook` reached anywhere but on that host.
Every hook registration names the handler's own bound (`HookShare.boundMs`, from the constants of its time limits: a
launch's `HOOK_BUDGET_MS`, an agent's account decision at its open, `OPEN_ACCOUNT_MS`, the read of the settings
included, the Switchboard part's `turnAfterMs` with the one write that may be under way then), and registering throws
unless that bound and `HOOK_MARGIN_MS` stay within its share, so a handler's own failure path still decides first and
a raised constant fails at the start; the Switchboard part's hook handlers take both from their limits in one place
(`hookShares` in `server/switchboard/limits.ts`), so a limit that does not fit fails the registration; a handler whose
work may take longer hands it on with `answerWithin` and answers within its bound.
The Switchboard part's RPCs keep to `rpcMs`; an open past its account's bound decides with what it knows, and nothing
of it runs later.
Every remaining time lives in one module, `server/deadline.ts`, on the monotonic clock, as the share's timers are (a
wall clock set back during a turn once let the turn handler's reads run past `turnAfterMs` and its share): a
`Deadline` started with its limit gives each call the smaller of its own limit and what is left, and once it has run
out it fails closed with no floor (no limit is given, no call begins, a signal is already aborted; a floor of 1 ms
once let fast reads after `turnAfterMs` decide and write on to twice the turn handler's bound, and the connection
test's 500 ms let it fetch a session after its total); its one exception is `cleanup`, a fixed time for the revoke of
the connection test's session after the total.
The Switchboard part's turn handler, its RPCs (their reads, writes, CLI calls and the wait for the settings applies),
its open's instructions, an open's Claude account decision and the connection test run on it; a source check
(`test/deadline-source.test.ts`) fails on `performance.now` or a call `Date.now()` in `server/` or `shared/` outside
it, and on `Math.max(<number literal>, …)` of a difference with a clock reading.
A handler's bound is measured: `PluginStop.host` starts a deadline over each hook handler's `boundMs` (handed to it in
its context) and logs one line naming the hook when it still runs `BOUND_SLACK_MS` after it (`boundPassedText` in
`server/stop.ts`, through the plugin's log), and the test harnesses fail any test whose plugin logs that line
(`boundChecked` in `test/harness.ts`), naming the lines. It is measured on the clock whose timers end the handler at its
bound: a registration whose handler ends through `later` alone (`answerWithin`) names `laterClock(later)` as
`HookShare.clock`, so a test whose `later` never fires does not measure the handler against real time; a handler that
ends on the monotonic clock's time limits, also in part (an agent's open: its launch time limit beside the account
decision timed by `later`), names none.

**Covered by:**

- RB1-RB4 (`test/call-budget.test.ts`, with "RB2: a hook handler still running past its own bound is measured: the
  stop logs one line that names the hook, and none for a handler that keeps it"), SR8 (`test/sb-time-limits.test.ts`,
  the fast reads and slow writes and their random durations, and the two RPCs that wait past their limit), "RB2: an
  open whose account decision has passed its bound starts no lookup of the agent's model and no check after it"
  (`test/claude.plugin.test.ts`), "connection test: no step begins after the test's total, while each call answers
  within its step's limit" and "connection test with the default limits on a clock the test moves: no step begins
  after the total (…)" (`test/connection-test.test.ts`), `test/deadline.test.ts` and `test/deadline-source.test.ts`

### Assignment combinations that end in two services on one host

**How it is handled:**

`expandEntries` leaves clashing bundle members out.
No change the picker applies to the saved list adds a single entry that clashes with a service the list uses:
`setSingleService` leaves the list as it is then, and the picker says why.
A list written into the settings document by other means can still hold two clashing single entries; the project's
launches then fail and the panel names the clash.

**Covered by:**

- A1, A3, A4, A4-stale (property tests, `test/assignment.properties.test.ts`)

### A stored copy of something derived goes stale: a decision made on one version and applied to another

**How it is handled:**

Decisions derive from the source as it is when they are applied, not from a copy.
Whether a session fits is decided from the project's assignment and the catalog as last read, when the project's turn
comes, for every live session of the project, the current one and older ones agents still use (`decide` and `misfits`
in `server/sessions.ts`).
A session keeps a record of what was fetched (`minted`), which is compared with what the assignment reaches now; an
assignment change still to come in the project's turn makes launches wait for it rather than take a session it may
revoke.
Changes to an assignment are functions applied to the latest saved list, and each is safe on any list
(`setSingleService` in `shared/assignment.ts`); so is giving a project its own list or account, which checks the cap
on projects against the document saved by then (`setAssignment` in `shared/settings.ts`, `setProjectAccount` in
`shared/claude-settings.ts`), and adding a Claude account, which checks the cap on accounts and the name there
(`addAccount` in `shared/claude-settings.ts`); so are changes to the Boxes tab's own groups (`addGroup`,
`renameGroups`, `deleteGroup` and `moveKey` in `shared/box-groups.ts`), which the dialogs check against the groups
shown and write to the groups saved by then; a change the groups saved by then leave nothing to do says so in one
sentence (`writeGroups` in `client/box-groups-dialogs.ts`), never silently; a change of several steps is built with
`allOrNone` (`shared/box-groups.ts`), so a step refused there leaves the groups as they are and is said too, never
made in part.
The CA store checks the proxy in use when the write runs.
Reports derived with one connection are shown only for it.
Why a session ended is kept per session, so "restart needed" gives the reason of the sessions agents use.
A move to another Claude account holds only while the newest check finds the account left at its limit
(`overrideHolds` in `shared/claude-model.ts`).

**Covered by:**

- S7 (session model, which also writes assignments another way with the same reach)
- A4-stale
- "example: a session kept for entries written another way is revoked when a service leaves the bundle" in
  `test/session.model.test.ts`
- "final review: a session kept for entries written another way is revoked when a service leaves the bundle", "final
  review: an older session agents still use is checked against the assignment as it is now" and "final review: what
  one connection found dropped is not shown for the next one" in `test/plugin.test.ts`
- "final review: switching on a service that clashes with one saved meanwhile leaves the list as it is" in
  `test/assignment.properties.test.ts`
- "final review: a CA whose write waits while the proxy changes is dropped" in `test/proxy-ca.test.ts`
- "review 4: restart needed gives the reason of the session the agent uses, not an older one" in `test/plugin.test.ts`
- C11 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`)
- G1, G2 (`test/box-groups.test.ts`), with the source check "a change of several steps is built with allOrNone:
  outside shared/box-groups.ts, no function in client/ or shared/ calls more than one change of the groups" for the
  usual shapes (the G2 properties guard the behavior)
- R2 (`test/caps.test.ts`)
- "a group change the groups saved by then make pointless says so in one sentence; one the shown groups make pointless
  writes nothing" and "a group change of several steps is made all or none: a step the groups saved by then refuse
  leaves them as they are, and says so" in `test/boxes.view.test.ts`
- The client side of the picker (the toast) has no automated test

### Files that belong together, moved into place one after another, so an end of the process between them leaves a mixed set

**How it is handled:**

`DataFolder.writeTogether` cannot make files land at once, so whoever reads such files checks a fingerprint written
with them and refuses a set that does not match: the credential pair against `credentials/fingerprint` (`read` in
`server/credential-store.ts`; when it is written and removed is in P4), the CA against the fingerprint in its record
(`load` in `server/proxy-ca.ts`), the Switchboard part's secret and token hash against `switchboard/fingerprint`
(`SwitchboardKeys.open` in `server/switchboard/keys.ts`).
A refused set stays refused at every start, so what it says names what to do and promises no start: the credential
pair "store them again" (P4), the Switchboard keys "until they are stored again", with what to do in
`docs/reference.md` (SC3).

**Covered by:**

- P4 (`test/credentials.test.ts`)
- "a CA file its record does not describe is not used after a restart" in `test/proxy-ca.test.ts`
- SK3 (`test/sb-keys.test.ts`)
- SC3 (`test/sb-core.test.ts`)

### A value format assumed from Paseo

Switchboard's *Round trip*: a value the plugin sent compared after Paseo stored it in another form

**How it is handled:**

Theme colours are read in one place, `solid` in `client/colors.ts`: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`
and `rgba()`, a colour with alpha painted over the surface it sits on (`surface0` unless a caller names another; a
`surface0` with alpha, which a theme another plugin contributes may have, counts by its own colour), every result
six-digit hex.
A colour it cannot read, also a value that is not a string, is returned as it is, never an error.
Every colour function reads through it; no other file of the app parses, builds or compares a colour, and styles get
Paseo's colour strings as they are.
The card lines and a button's outline reach a floor on a card in any theme (`strongerColors`).
A filled button's label, when opaque, reaches 4.5:1 on its fill: where the theme's pair falls short, the fill moves
away from the label only as far as it takes (`filled`); a label with alpha that reads below 4.5:1 even on black and
white keeps the theme's fill.
The contrast tests run against every built-in theme of Paseo 0.20.3 and of 0.21.2 with their real borders and accents,
and Paseo's theme files (built-in and contributed themes, `HexColorSchema`) are in the upstream watch, so a new format
shows up there.
The Switchboard part reads a push answer's status in one place, `pushStatus` in `server/switchboard/writes.ts`: a
status it does not know becomes one fixed word, never a failure and never retried.
The part compares nothing it sent through Paseo but the signed mark at the end of an agent schedule's name (SS2):
Paseo's trim cannot change it, as the name starts with `Switchboard: ` and ends in a hex digit (`scheduleName` in
`server/switchboard/agent-schedules.ts`), and every text reaches the CLI in the form Node passes on (`asArgument` in
`server/paseo-cli.ts`).
The fake Paseo trims and replaces as Paseo does.
Paseo's model references and points in time are read and written in one module, `shared/paseo-values.ts` (N16): a
reference split at its first slash, as Paseo splits it, with the whole rest as the model ID, and a point in time read
as an instant and shown only through the client's clock or as a span; no other file splits or joins a reference at a
slash, but an explicit short list of slashes that are no model reference, and none reads a point in time Paseo gives
with `Date.parse` or `new Date`.
What the plugin assumes of Paseo's output and order stands in the upstream watch: `PASEO_ANY` in `collect.sh` takes
the lines that make each field the server reads from `paseo schedule ls --json`, SKILL.md names every name `PASEO_ANY`
takes, and every invariant that says what Paseo does as of a version names its premise in SKILL.md by a key, where the
premise names the files in Paseo's repository it rests on, each of them diffed by `collect.sh`.

**Covered by:**

- T1, T2, T3 (`test/visuals.test.ts`), with the source check "T1: one reader of theme colours: no file of the app but
  client/colors.ts parses or builds a colour by hand", whose patterns are checked against the known shapes (an alpha
  byte after a theme colour, a colour in a string or put together in one, a hex digit class, a theme colour compared,
  tested with a pattern or taken apart) by "T1: the source check knows every way a colour is read or built by hand,
  and leaves colours handed on as they are"
- A theme colour first put into a name of its own (`const { border } = theme.colors`) is beyond a check by text and
  left to review
- SR4 (`test/sb-push.test.ts`), "a push status a later Paseo adds is logged with fixed words and not retried"
- "a name or prompt sent with an unpaired surrogate reaches the CLI with U+FFFD in its place; the mark arrives whole
  and the schedule is an agent schedule" (`test/sb-stage3-marks.test.ts`)
- "create keeps the name and the prompt trimmed at both ends and otherwise as given; a blank name is none"
  (`test/sb-fake-paseo.test.ts`)
- N16 (`test/connections.sheet.test.ts`, `test/paseo-values.test.ts`), with the source check "N16: no file but
  shared/paseo-values.ts splits or joins a model reference: no split, search or cut at a slash and no `${a}/${b}` in
  the app, the shared code and the Switchboard part, but the listed slashes that are no model reference" and its own
  test "N16: the model reference check finds a split, a search and a cut at a slash and a join, in every form, and
  none in the module", and the source check "N16: no file but shared/paseo-values.ts reads a point in time Paseo
  gives: no Date.parse or new Date of a schedule's or an agent's time in the app, the shared code and the Switchboard
  part" with its own test "N16: the time check finds a Paseo time read by Date.parse or new Date, directly or through
  a function's parameter, and leaves the plugin's own times and the module"
- The watch tests in `test/upstream-watch.test.ts`: "KE: every field the server reads from `paseo schedule ls --json`
  is a hit of the watch, changed in a line of Paseo 0.21.2 that makes it, and named in SKILL.md with both cadence
  forms", "KE: the order a failed create relies on (Paseo registers an agent only after its open) is a hit of the
  watch", "KE: every name the watch's Paseo pattern takes is named in SKILL.md, so a hit has a premise to be checked
  against" (with "KE: the pattern's names are read as awk reads them: top-level choices, plain groups written out,
  word boundaries kept"), and "KE: every invariant that says what Paseo does as of a version names a premise the watch
  holds in SKILL.md" (with "KE: an invariant's premise is found with the key before its clause ends, and one whose key
  comes only after it counts as none"), and "every premise SKILL.md holds names the Paseo files it rests on, and
  collect.sh diffs each of them" (with "a premise's files are read after its key, and collect.sh's diff paths across
  continued lines")

### A label's casing drifting per screen

**How it is handled:**

One rule, written once ("UI texts" above), with one function for labels made from other texts (`titleCase` in
`client/ui-texts.ts`; the Connections jumps name their tab through it) and one for a name someone gave inside a label
(`asWritten`).
Labels live in the texts modules or at the button.

**Covered by:**

- invariant L6: "L6: every button, toggle and jump label in client/ is in Title
  Case, and each can be followed to its text" and "L6: every disclosure toggle says Less while open, checked in each
  screen: Boxes' More and Advanced, Scheduled runs' More, Messages' More and Advanced, the Connections sheet's Details
  and its text too" in `test/ui-texts.test.ts`, with "L6: the label check follows a label to its text through a view
  model's interface and a texts module, and finds sentence case", "L6: the label check cannot be passed by a
  placeholder, a spread, a reassigned let or an untyped object: each is a label it cannot follow", "L6: the label
  check reads a literal given to titleCase or asWritten as written, follows a shorthand, and follows a More line's
  jump" and "L6: the toggle check finds a toggle without expanded, an inverted one, one on another state, and
  RowNotice's open word"
- A label drawn by a piece the check does not list (a `Pressable` with its own text) is left to review

### Secrets in messages (errors, logs, RPC answers)

**How it is handled:**

Errors are built in one place (`toError` in `server/infisical.ts`), which removes secrets before shortening.
A log line describes an error through `server/log-text.ts`: `failure` gives its code or class name, never its
message; `infisicalFailure` gives an error from Infisical as the text `toError` left of it.
The type holds it: the sink and the `log` of every part take only a `LogText`, which only `server/log-text.ts` makes,
so a message, a request or a response object placed in a log line without one of its builders fails the typecheck.
The Switchboard part describes an error in a log line only through `failureOf` in `server/switchboard/texts.ts` (that `failure`): its
code or class name, never its message, and it never throws, so a log line built in a catch handler cannot raise a new
error with any text.
A failure of Paseo's CLI, whose output can repeat an argument such as a prompt, is made of fixed words, codes and
Paseo's error code of a fixed shape, never its output (`outcome` in `server/paseo-cli.ts`).
Switchboard's *Error text outside texts.ts* is the same class for the part: its errors are built only in
`server/switchboard/texts.ts`, every error it raises by a factory there, and nowhere in the part is an error's
`message` or `stack` read or a literal thrown (SC5, a source check read as the compiler parses the code).
Its log lines are built in `texts.ts` too; the type holds only that each is a `LogText` made by the builders, not
where it is built.

**Covered by:**

- S6 (session model and the tests listed under it)
- SB5 (`test/sb-texts.test.ts`)
- PC6 (`test/sb-paseo-cli.test.ts`)
- SC5 (`test/sb-rules.test.ts`)

### Text from outside in a log line (a value with a line break in it starts a line of its own that looks like the plugin's)

**How it is handled:**

One sink (`logSink` in `server/plugin.ts`) puts every line on one line with the one rule (`oneLine` in
`shared/one-line.ts`) and cuts it to `LOG_LINE_MAX`, before it reaches the log.
The type holds the rest: `server/log-text.ts` is the one maker of `LogText`, the type of a log line's text, and the
sink, `PluginDeps.log` and the `log` of every part take only a `LogText`. A value placed in a line by its builders
(`logLine`, `outside`, `failure`, `infisicalFailure`) is a `LogText` and is on one line and short; a string is not, so
the typecheck finds a value without a builder (invariants LG1 and LG2).
The Switchboard part uses the same builders: its `log` (`SwitchboardDeps` in `server/switchboard/index.ts`) and the
`log` of each of its modules take only a `LogText`, each line built in `server/switchboard/texts.ts` with `logLine` and
each value through `outside` or `failureOf` (invariants LG1 and LG2), and hand it to the sink.
A source check fails on any other way to the console or the process's output in the daemon's code (by name, through
the global object, by import, by file descriptor, by the writer handed in past the sink; LG3 names what it cannot see),
which a type cannot stop.
Children are an allowlist, not a list of bad forms: the shipped code imports only the Node built-ins and the packages
it uses (Paseo's server SDK, whose helpers start programs, only for its types), so `child_process` only in
`server/child-run.ts`, only as `spawn` with an explicit `stdio` of `"ignore"` and `"pipe"` (the child process contract
below).

**Covered by:**

- LG1, LG2, LG3
- SR7 (`test/sb-stage1.test.ts`), "a schedule ID with a line break cannot start a log line of its own" and its
  carriage return and line separator cases

### The contract of a child process (environment allowlist, pipes, killing the group, capped output) built in each runner and tested only on the object handed to `spawn`

Switchboard's *One command, two success criteria*: call sites of one CLI command counting different answers as success

**How it is handled:**

Built once: `server/child-run.ts` is the only module that starts a program, by one `spawn` without a shell, in `/`, in
a process group of its own, its `env` made by `childEnv` (only the allowed variables, and each name in
`NODE_IMPLICIT_ENV` set to `undefined` so Node adds none; under Node's permission model Node still adds its flags in
`NODE_OPTIONS`, B4's narrowing), its `stdio` ignore or pipe.
`runInGroup` keeps the output up to its cap and ends a run in one `finish`, which clears the timer, kills the group by
the caller's rule (the CLI at every end, PC3; the box command only at one that is not the program's own exit, B23) and
releases the pipes on every path.
It hands its callers a run's result and a cancel, never the process.
`BoxCommand` and `PaseoCli` are thin wrappers around it and its only users, which call `runInGroup` directly and hand
it on to no other module (LG3's check of the shipped code, which also allows only the Node built-ins and packages the
plugin uses and no code made from a text).
The contract is tested on the started process, with `NODE_V8_COVERAGE` set in the test process.
Each CLI command of the Switchboard part has one function that runs it and decides from its answer whether it
succeeded: `readListed` in `server/switchboard/reads.ts` for the list, `createSchedule` and `deleteInPaseo` in
`server/switchboard/writes.ts` for the create and the delete; the CLI's runner is named only in those two files and in
`server/switchboard/index.ts`, which hands it on (SC5).

**Covered by:**

- "a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: the box command", "a child
  gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Paseo's CLI", "after a stop or the
  time limit the run's pipes are released, also when a setsid helper holds them", "server/child-run.ts hands out a
  run's result and a cancel, nothing that starts a process" (`test/child-run.test.ts`)
- B4, B23, PC2, PC3
- LG3 (`test/plugin.test.ts`)
- SC5 (`test/sb-rules.test.ts`)
- PC1, PC6 (`test/sb-paseo-cli.test.ts`)

### Content of Claude answers or of agents kept or shown

**How it is handled:**

A check keeps only the status and the headers of Anthropic and the proxy (`request-id`, `retry-after`, `anthropic-*`,
`x-agent-vault-*`) and drops the answer unread (`server/claude-probe.ts`); a reading is numbers and an error kind
(`classify` in `shared/claude-model.ts`), and the record's schema takes nothing else (`server/claude-store.ts`).
A limit is told by a fresh check, never by an agent's error text; the switch log holds IDs, account names and the
project name.
The texts that notifications, usage cards and the page share come from `shared/claude-texts.ts`.

**Covered by:**

- C1, C2 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`)

### An account judged by a request other than the agent's (a check with another model than the agent uses)

**How it is handled:**

Every judgment of an account for an agent goes through `stateFor` in `shared/claude-model.ts` with the agent's model:
the general check, and the check made with that model.
Accounts are checked with each model agents use now (`modelOfAgent`), and every window of an answer is read, so a
limit of one model shows.
The model an agent is judged for comes from one function, `modelFor` in `server/claude-accounts.ts`: what Paseo said
last, else the one the waiting agent stopped with (kept on disk), else the model of its move while that holds; so a
restart, which forgets what Paseo said, keeps it; a source check fails when other code reads `agentModels`.
For a model, `stateFor` reads only the checks with it that told its limit (`limitChecks`; a failed check tells
nothing, see the next section): a limit that ended since counts as unchecked for that model, and a limit found with the
model holds while the general check is stale or failed; at both a general limit and the model's own, the one that ends
later counts, and a move notes the model when its limit ends last (`limitModel`), so the move holds until that reset.
Before a move after a failed turn, the accounts the agent may move to are checked with its model, as at an open;
before a waiting agent goes on, the account it would get must have room by a recent check with its model, made first
when there is none.

**Covered by:**

- C10 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`, `test/claude.view.test.ts`), with the property "C10:
  for an agent's model, an account at a general limit and the model's own counts as full until the later one, when
  moving, waiting and ending a move" over generated readings, and the source check "C10: one place gives the model an
  agent is judged for: no code but modelFor in server/claude-accounts.ts reads agentModels"
- the tests of C7, C8 and C11 that name a model's own limit (after a restart, after its reset, after a failed check)

### A failed check counts as room, or hides a limit found before it

**How it is handled:**

A check that failed (no answer, an error other than a refusal) tells nothing of a limit.
One rule for the general checks and those with a model: the newest check that told the limit (`limitChecks` in
`shared/claude-model.ts`) decides whether the account is at its limit until that limit's end, whatever failed after it
(`accountState`); only after the end does a failed general check make the account count as failing.
The store keeps that check however many failed after it, for the general checks and those with a model alike
(`keepLimitChecks`, used by `addReading` and `addModelReading` in `server/claude-store.ts`), and the check just after
the reset is planned from it.
The failure is not hidden: while the limit holds, the newest failed check stays beside it (`failedCheck`), and the
card, Paseo's usage card and the warning at an agent's open tell it where and as long as they tell a failed check
without a limit (a stale one says nothing).

**Covered by:**

- C8, C10 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`, `test/claude.view.test.ts`), with the properties
  "C8: a limit a general check found holds through any run of failed checks until its end; only after it does the
  newest failed check decide", "C10: for an agent's model, an account has room only when the newest check with that
  model that answered found room (or none did), whatever failed after it" and "C8: keeping only the newest checks
  never changes what they tell, in general and for a model, however many failed after a limit" over generated check
  sequences

### A time written for the reader on the daemon, whose time zone is not the reader's

**How it is handled:**

Clock times are made only in the app: `clock` lives in `client/clock.ts`, which the daemon never loads.
Texts made on the daemon say how long (`inTime` in `shared/claude-texts.ts`); a usage card leaves the time to the
reset Paseo writes beside it.
A test fails when `server/` or `shared/` format a clock time.

**Covered by:**

- C9 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`)

### Bookkeeping keyed by client input without a bound

**How it is handled:**

What the daemon keeps per value a request names has a hard cap, enforced where an entry is added and where it changes,
not only when it is read: the box jobs keep those under way (at most `BOX_JOB_LIMIT`) and at most `BOX_JOBS_KEPT`
finished ones, the oldest dropped first (`trim` in `server/box-actions.ts`).
Per-project state in `server/sessions.ts` is made only by launches; the status and revoke calls read it without making
any.
The same holds for what a connected app keeps in a settings document per value it names: the Boxes tab's groups hold
at most `MAX_GROUPS` groups and `MAX_MEMBERSHIPS` memberships, checked where one is added (`canAddGroup` and
`canMoveKey` in `shared/box-groups.ts`, which the dialogs ask too) and by the document's schema, a device keeps at
most `MAX_COLLAPSED` folded sections, the oldest dropped first (`setCollapsed` in `client/collapsed.ts`), and both
settings documents keep their own lists and own Claude accounts for at most `MAX_PROJECTS` projects (one schema,
`projectRecord` in `shared/settings.ts`), checked where a project is added (`canAddProject`, asked by `setAssignment`
and `setProjectAccount`) and by the schema; the list of Claude accounts holds at most `MAX_ACCOUNTS`, checked where
one is added (`canAddAccount`, asked by `addAccount` in `shared/claude-settings.ts` and by the screen) and by the
schema.
The messages document (`shared/switchboard/settings.ts`) keeps its records by project with the same schema and refuses
the whole document past any of its caps; leniency is never around a cap.
A cap must stop the work, not only the result: a schema checks it before any item is read (`cappedArray`,
`cappedRecord`, and `cappedListIn` for a list inside an entry read leniently, all in `shared/capped.ts`), so a
document past it costs no parsing, refinement or comparison per item, and checks across items (each name once) take
one pass with a set.
The settings documents cap their lists and records only this way, and a source test fails on a list, record or cap
written there by hand in the usual forms (`z.array`, `.array()`, `z.record`, `z.custom`, `z.map`, `z.set`, `z.tuple`,
`z.preprocess`, `.check`, a refinement that counts); the box command's profile list (`parseProfiles` in
`shared/box-profiles.ts`) is refused past `MAX_PROFILES` the same way, before any entry is checked.
The bound before the work also holds for text and lists from Paseo and Infisical, which no schema caps: text through
one module (`shared/outside-text.ts`), checked by a source check of every regex (`test/regex-source.test.ts`), and
lists looked up through a map made once; the next section says how, and what is still open.

**Covered by:**

- B20 (`test/box-actions.test.ts`)
- B21 (`test/boxes.test.ts`)
- G1-G4 (`test/box-groups.test.ts`)
- R1, R2 and "a huge groups document is refused at the cost of listing its keys: 20k groups, 100k memberships, 200k
  collapsed sections" in `test/caps.test.ts`
- SB2 (`test/sb-settings.test.ts`)

### More than linear work on text or lists from outside, or work before their size bound

**How it is handled:**

Text and lists from outside the plugin (from Paseo, Infisical, an agent or a request) are bounded before the work, and
the work on them is linear in their size.
Text is trimmed and bounded by one module, `shared/outside-text.ts` (`trimAscii`, `withoutTrailing`, `boundText`;
OT1), never by a regex that backtracks: a source check over the shipped code and the scripts
(`test/regex-source.test.ts`, OT2) reads every regex as the compiler parses the code and fails on an alternative that
ends at `$`, does not start at `^` and has a quantifier without an upper bound, on a run of `.` directly before a run
of whitespace, on a pattern that costs more than linear time when it runs on a run of a piece it repeats
(`costProblems`, such as `/ +y/`), and on a `RegExp` built from a pattern or flags it cannot read (a substitution
counts as read only when its value is a constant of the same file).
A scheduled run's answer is read no further than `ANSWER_MAX` (`Reads.firstTurn`, SR9), and a model name from Paseo
longer than `MODEL_TEXT_MAX` is no model before anything reads it (`modelOfAgent`, C10).
In the Switchboard part, the texts from outside are bounded before any work: a request body by `BODY_CAP` before it is
parsed, a text and a prompt by `TEXT_CAP`, a cron expression and an expiry by their limits before a regex reads them,
the part's own files by their size before they are read, and read no further than that bound and one
byte, so a file that grows after the check is refused, not read whole (`readPrivateFile` in
`server/switchboard/private-file.ts`).
The part looks an item up in Paseo's lists, which have no cap, through a map made once by one helper (`firstBy` in
`shared/first-by.ts`), never by a walk per item: the pair rule check (`pairNotes`), the threads screen
(`readThreads`), the agent instructions (`instructionsFor`) and the schedule list (`readScheduleList`) (SN7, SN8).
The Connections map counts its lines' crossings with its lanes sorted across once and found by binary search, so the
work is about (lines + lanes) x log(lanes) (`crossings` in `client/connections-map.ts`), and works out where its lines
run again only when what that reads changed, not on every drawing, as the screen makes the map anew on each
(`routesOnce` in `client/connections-map.ts`, each kept across drawings in `MapLines`,
`client/connections-screen.tsx`): its cache compares the whole input, every field of every line and node, by one
structural compare of plain data, linear in its size (`sameData` in `shared/same-data.ts`, which the Switchboard part
compares its rules and thread records with too), never by a list of fields written next to the work, which drifts from
what the work reads (N11).
The Connections tab finds the projects of each account and service through one index made once per view, for each kind
of key in one pass over the projects and their entries, never by a walk over the projects per node or section
(`projectIndex` in `client/connections-model.ts`, which the map's `mapView` and the list's sections by account and by
service in `connectionsView` read; N10, N4).
Every view over lists from outside stands in a cost test: one that makes it from lists at the schema's limits, a list
without a cap far past any real host, within a fixed budget that a walk per item fails (`underOnLongList` in
`test/linear-cost.ts`); a new view comes with its cost test.
A cost test times the work in its thread's CPU time and runs with no other test file beside it: `npm test` runs every
file that imports `test/linear-cost.ts` alone, after the others (`scripts/test.mjs`), as a neighbour that builds a
whole TypeScript program slows the work it times even in CPU time (shared cache and memory).
The Connections model, list and map stand in one (N1, N4, N10, N11); the model makes the accounts' cards once, not
per project (`claudeProjectViews` in `client/boxes-view.ts`); the views that do not yet are open below.
The Boxes tab finds a project's box, a row's group and a row's job through a map made once per view (`boxesForProjects`
in `shared/boxes.ts`, `groupsOf` in `shared/box-groups.ts`, `jobsByName` in `client/boxes-view.ts`) and stands in one
too (B10).
The catalog from Infisical holds at most `MAX_CATALOG` services (`shared/rpc.ts`): `listServices` fails a read past it
before any work on its services, never cutting it (A10), and the conflict check of an assignment checks each service
through an index of the chosen services' hosts made once per list (`HostIndex` in `shared/hosts.ts`), so
`expandEntries`, the switches of `shared/assignment.ts` and `findConflicts` are linear in the members and the services
chosen and stand in a cost test at `MAX_CATALOG` (A9).
The Agent Vault tab looks the catalog up through one index made once per view (`CatalogIndex` in
`shared/assignment.ts`, which `expandEntries`, `bundleGroups`, `describeAssignment` and the switches take in place of
the list): the project rows share one for the list, the headline's bundle count is one pass, and the picker works out
what it shows per drawing from one per catalog (`pickerView` in `client/bundle-picker-view.ts`), its previews from one
run of the list (`Expansion` in `shared/assignment.ts`) that runs again only the members a change reaches, and at most
`MAX_PREFER_ROWS` (10) "Use … instead" rows per drawing, each hint one run of its changed list. A chain of clashes can
make a folded card's preview and each hint a whole run, so the picker is linear in the catalog times a factor that
`MAX_ENTRIES` and `MAX_PREFER_ROWS` bound, never one per member or bundle; the rows, the count and the picker stand in
a cost test at `MAX_CATALOG` (A11).
Scheduled runs and its tile look a schedule Paseo lists up in the document's schedules through a map made once per view
(`runsDoc` in `client/sb-runs-view.ts`, `scheduleEntries` in `shared/switchboard/settings.ts`), never by a walk over
them per schedule, and stand in a cost test (RT7).
A route's state finds its rules and its notes through maps made once per view, the rules per pair by the one index
`pairRule` decides with too (`PairIndex` in `shared/switchboard/settings.ts`, `notesIndex` in `client/sb-routes.ts`),
so `routeStates`, the checklist, the overview's tile and the Connections model's routes stand in a cost test at
`MAX_LIST` rules and with the server's notes far past them (MT7).
A project's sheet finds its routes, its rules and Paseo's providers, models and modes, and the lines of removed projects
find their rules and titles, through maps made once per view (`sheetView`, `removedLines` and `providerIndex` in
`client/connections-sheet-view.ts`), and both stand in a cost test (N14).
Open, planned for a pull request of its own: the plugin's own files are read to their end without a size bound (`server/credentials.ts`,
`server/claude-store.ts`, `server/proxy-ca.ts`, `server/untrusted-store.ts`; planned: a read bounded like
`readPrivateFile`; server side).

**Covered by:**

- OT1 (`test/outside-text.test.ts`)
- OT2 (`test/regex-source.test.ts`, with its self-test, and `test/infisical-client.test.ts`)
- SR9 (`test/sb-core.test.ts`, `test/sb-answer.test.ts`)
- the cost tests of C10 (`test/claude.model.test.ts`) and B6 (`test/boxes.test.ts`), each on text growing to a million
  characters (`underOnLongText` in `test/linear-cost.ts`)
- C13 in `test/claude.view.test.ts`: "C13: the Claude tab's cards, recommendation, account choices and overview tiles
  at the schema's limits are made in a fixed budget: 1000, 3000 and 10000 checks, models checked, agents, switches and
  waiting agents, with the accounts and projects at their caps" and "C13: the switch log's and the waiting agents'
  lines at the schema's limits are made in a fixed budget: a line for each of 1000, 3000 and 10000 switches and
  waiting agents, with the accounts at their cap" (`underOnLongList` in `test/linear-cost.ts`), with "C13: clock and
  dayClock, without making a format per call, say what the locale's own formatting of each time says, in the reader's
  zone as it is now, and for a time no date holds"
- B10 in `test/boxes.view.test.ts`: "B10: the view of the projects at the schema's limits is made in a fixed budget:
  1000, 3000 and 10000 projects with 1000 boxes, 50 profiles, 1000 jobs and the groups at their caps", with "G5: every
  section holds exactly the rows a walk over all rows finds for its group, in the tab's order, and a row's Move names
  its group" and "B19: a name with several jobs shows the first one the answer lists at its row, as if it were the only
  job of that name"
- B24 in `test/boxes.view.test.ts`: "B24: the Boxes tab's Claude card, services line and New Box check at the schema's
  limits are made in a fixed budget: 1000, 3000 and 10000 checks, models and agents with 20 accounts and 1000 projects
  with their own; 1000, 10000 and 100000 services; 1000, 3000 and 10000 projects, boxes, jobs and names sent"
  (`underOnLongList` in `test/linear-cost.ts`)
- SN7: "checking the rules costs about one pass over Paseo's lists, not one per rule: the cap of rules against 20,000
  projects and 20,000 models" in `test/sb-pair-notes.test.ts`
- SN8 (`test/sb-project-lists.test.ts`, `costsOnePassMore` in `test/linear-cost.ts`)
- N11 in `test/connections.map.test.ts`: "N11: the lines of a map at the schema's limits are worked out in a fixed
  budget: crossings and routes at 20, 300 and 1000 projects with 50 services each" (`underOnLongList` in
  `test/linear-cost.ts`), "N11: the crossings counted by sorted lanes are exactly those counted pair by pair, for any
  lines, rows and lanes, ties too", "N11: a drawing again with the same data does not work the lines out again, though
  the screen makes the map anew on every drawing" and "N11: the lines are worked out once per change of what they
  read: MapLines keeps its routesOnce across drawings and the screen never calls routes itself" and "N11: the lines
  are worked out again exactly when anything they read changed: any field of a line or a node, a node or a line added,
  removed or moved, the density; unchanged, the very lines before", and for N10 "N10: the map's view of a model at the
  schema's limits is made in a fixed budget: 100, 300 and 1000 projects with 50 services each, none shared, with and
  without a selection" and "N10: the map's projects per node come from one index: the map with it is exactly the map
  with a walk over the projects per node, for any model and selection", and for N4 in `test/connections.list.test.ts`:
  "N4: the list of a model at the schema's limits is made in a fixed budget: 100, 300 and 1000 projects with 50
  services each, none shared, in each of its four orders, with and without a search, and with every row opened" and
  "N4: by Claude accounts and by services every section holds exactly the projects a walk over the projects finds for
  it, in the list's order, for any host and search"
- N1 in `test/connections.model.test.ts`: "N1: the model at the schema's limits is made in a fixed budget: 100, 300 and
  1000 projects with 50 services each, none shared, and an account of their own out of 20, each with a token date"
  (`underOnLongList` in `test/linear-cost.ts`)
- `test/same-data.test.ts` (each kind of data, and "sameData: its work is linear in the size of the data: two equal
  lists and Maps of 100,000 entries each, twice a map's at the schema's limits", `underOnLongList`)
- "readPrivateFile refuses a file that grows past its limit after the size check, and reads no more than the limit and
  one byte" in `test/sb-private-file.test.ts`
- A9 (`test/assignment.cost.test.ts`, `underOnLongList`) and A10 (`test/infisical-client.test.ts`)
- A11 in `test/assignment.cost.test.ts`: "A11: the Agent Vault tab's project rows on a catalog at MAX_CATALOG are made
  in a fixed budget: 1000, 3000 and 10000 projects, with the catalog in 100 bundles and with each service its own
  bundle" and "A11: the Agent Vault tab's bundle count and picker on a catalog at MAX_CATALOG are made in a fixed
  budget: in 100 bundles and each service its own bundle, the picker with nothing assigned and with a list of its own"
  and "A11: the Agent Vault tab's picker on a catalog at MAX_CATALOG whose bundles share hosts is made in a fixed
  budget: each card's preview, for a whole bundle beside a bundle of its own per service and for a list of 50 single
  services, and the hints to take a left-out service instead, for two whole bundles on the same hosts, a whole bundle
  on one host, and a single service beside a whole bundle on its host, half on each of its two hosts, and 49 whole
  bundles on its host" and "A11: the Agent Vault tab's picker on a catalog at MAX_CATALOG whose whole bundle is a
  chain of clashes is made in a fixed budget: ten hints each running the chain, and 49 single services each folding
  into a bundle of its own while its head clashes with the start of the chain" (`underOnLongList`), with "A11: the
  Agent Vault tab's views from one index of the catalog are exactly what a walk over the catalog finds: for any
  catalog, with names and bundles twice and services without a bundle, and any lists of entries"
  (`test/assignment.properties.test.ts`) and "A11: the picker's previews, worked out from one run of the list, and
  its hints are exactly what a run of each changed list finds: for any catalog whose members clash in chains, and any
  list, entries twice included" and "A11: the picker offers to take a left-out service instead for the first 10 of a
  drawing, in the order of the cards, and counts the rest per card" (`test/assignment.properties.test.ts`)
- RT7 in `test/sb-runs-view.test.ts`: "RT7: the tab and its tile at the schema's limits are made in a fixed budget:
  1000, 3000 and 10000 schedules Paseo lists, with the document's schedules at their cap" (`underOnLongList`), with
  "RT7: the document's schedules looked up through the map made once are exactly those a walk over them finds: the
  first of an ID, and no push entry for a blank one"
- TH4 in `test/sb-threads-view.test.ts`: "TH4: the screen and the Messages tab's card at the schema's limits are made
  in a fixed budget: 1000, 3000 and 10000 threads Paseo lists, in every state and no order, with the document's
  schedules and routes at their cap" (`underOnLongList`)
- MT7 in `test/route-states.test.ts`: "MT7: routeStates is made in a fixed budget with the server's notes far past the
  rules, and with the rules at MAX_LIST, each incomplete" and the same for the checklist, the overview's tile and the
  Connections model's routes (`underOnLongList`), with "MT7: the rules per pair from one index decide exactly as the
  walk over all rules: for any rules, doubled, incomplete or within one project, and every pair"
- MT8 in `test/sb-messages-view.test.ts`: "MT8: the reading again of the listener takes only the document's single
  fields it reads, no list, and answers as for the whole document"
- N14 in `test/connections.sheet.test.ts`: "N14: the sheet at the schema's limits is made in a fixed budget: 1000, 3000
  and 10000 projects, and 100, 1000 and 10000 models or providers, with the cap of routes out and of approvals" and
  "N14: the lines of the removed projects at the schema's limits are made in a fixed budget: 1000, 3000 and 10000
  projects, with the cap of rules each from a removed project and the records by project full of removed ones"
  (`underOnLongList` in `test/linear-cost.ts`), with "N14: the sheet's ticks, routes, agents and labels, and the
  removed projects' lines, are what a walk over the projects, the rules and Paseo's lists finds, the first where one
  comes twice, in their order"
- N17 in `test/connections.sheet.test.ts`: "N17: the agent's options, a provider's default agent, the map's least width
  and the tab's projects are made in a fixed budget: 100, 1000 and 10000 providers, models or modes, 100, 300 and
  1000 projects with the cap of services and routes, and 1000, 10000 and 100000 of Paseo's projects"
  (`underOnLongList` in `test/linear-cost.ts`)

### A port that refuses, or reads otherwise, what the original took, without saying so

A check made on a value as written before the schema reshapes it (trims it, leaves a copy out), or over the whole
state instead of what a change adds, so a state the original could leave cannot be left here

**How it is handled:**

A deviation is decided and written into the invariant, never left to a test name.
A check of a written value works on the form the schema reads (for approvals `approvalKey`, tied to the schema by a
property test), and a write checks only what its change adds (before against after), so every change can leave any
document the schema takes.

**Covered by:**

- SB1 (`test/sb-settings.test.ts`), RW1 (`test/sb-route-writes.test.ts`)

### Tests that sleep a fixed time for background work and then assert

So they pass on an idle machine and fail on a busy one (a check, resume, program start or log line not there yet after
`settle(100)` or `wait(400)`; a test deadline a slow program start runs into, also one set by a loop that polls a
fixed number of times for a program's start or end; a test clock moved on right after a start returned, though a start
that runs out of its time limit returns while its session fetch goes on); also a claim that no call began after a time
limit, measured from one moment for several calls or while background work still reads, so a read just inside the
limit of a call that started later, or the background work's own read, counts as late

**How it is handled:**

A test waits until what it asserts holds: `until(condition, what)` in `test/harness.ts` asks every few milliseconds
and fails with `what` after `UNTIL_TIMEOUT_MS`, or the test awaits the promise the code hands back.
A test that moves a clock waits for the step the move is meant to follow (a session fetched, by its log line), not
only for the call that started it.
A claim that something does not happen is anchored to a step it can be observed after (a record written, a list read),
or waits a time measured in the same run with `waitAsLongAgain` (twice what the first attempt took; as long again as
the expected starts took), so a busy machine slows both alike.
A deadline set by a test applies only to the case meant to reach it, as a program's start on a loaded machine can take
seconds: in the Switchboard part's tests a time limit below `PROCESS_START_MS` on a call of Paseo's CLI (`cliMs`,
`rpcMs`, `paseoCallMs`, `turnAfterMs` and `instructionsMs`: `CLI_BOUNDS` in `test/switchboard/harness.ts`, worked out
from `BOUNDS_A_CLI_CALL`, which answers for every limit of `Limits`, so a limit added there fails the typecheck until
it says whether it bounds a CLI call) runs with the in-process fake `paseo` (`inProcess` in
`test/switchboard/stage3.ts`, or `inProcessPaseo`), whose calls start no program, so only the call meant to meet the
limit does, and `openPart` in `test/switchboard/harness.ts` refuses such a limit while a real `paseo` would start.
The runners' own tests start real programs (`test/sb-paseo-cli.test.ts`, `test/box-source.test.ts`,
`test/child-run.test.ts`); there only a program meant to meet a short limit gets it, the others the runner's own or
one their start does not reach (`limits()`, `BOX_TIMEOUT_MS`, a minute for a program the test stops), and a program
meant to meet a limit that first has to do a step the test then reads (note its pid, start a program of its own) gets
`PROCESS_START_MS` (`test/harness.ts`), as one killed before that step leaves nothing to read.
A test waits for a program's start or end by what the program leaves (its note of its start, a pid file) or by what
the runner hands back (a run's end), through `until`, never with a loop that counts to a fixed bound; and it claims
that a step started no program only after twice a whole run measured in the same test (`oneReadMs` in
`test/box-source.test.ts`, `oneRunMs` in `test/box-actions.test.ts`), as a program it started would have noted its
start by then.
A change meant to happen while a call is under way runs inside that call of the in-process fake, not in a window the
call's delay leaves.
A test that claims no call began after a time limit measures each call against the limit of the call that made it,
from a moment taken right after that call started its limit (`rpcFrom` in `test/sb-time-limits.test.ts`), and first
waits until the background work that reads the same calls has ended (the start's settings apply, by the listener
status leaving `pending`).
Fixed waits that remain are counted per file of the tests and their helpers (`test/` and its folders but the programs
in `test/fixtures/`), and the count only goes down: a fixed sleep, and a polling loop (any `for`, `while` or `do` loop
with a call of `setTimeout` or a sleep helper inside, however it ends: a count written or named, counted up or down, a
break, or the clock; only the loop of `until` itself is none), as a test waits with `until` instead; which forms the
count sees and which it misses is in the comment of `fixedWaits` (`test/harness.test.ts`).

**Covered by:**

- "an RPC whose wait for the settings applies runs out reads nothing after its limit and stores no token" in
  `test/sb-time-limits.test.ts`
- "no new fixed waits in the tests: they wait until what they assert holds", "a fixed sleep is counted whatever the
  timer runs, one whose time is named or measured is not, and code in a string or a comment is no sleep" and "a
  polling loop is counted like a fixed sleep: any for, while or do with a call of setTimeout or a sleep helper inside,
  however it ends; until's own is not" in `test/harness.test.ts`
- "the part's harness refuses a time limit below PROCESS_START_MS on a CLI call while a real paseo would start; the
  in-process fake takes any" in `test/sb-fake-paseo.test.ts`
- The fixed waits counted there remain until their tests are changed

### Source checks that read code by pattern miss shapes

(P5's check took a method named `with` or `for`, a quoted or computed method name, or brackets in a return type or
generic for no parameter list; N7 took an arrow helper after `updateDocument` for a part of it, and missed an import
in single quotes or one at run time; then, reading the parsed code, N7 missed a writer imported or re-exported under
another name, D4's reset check a reset reached by destructuring, and P5 an `await using` and an assignment to the
stop's signal through a type assertion or `!`; and the checks read only `.ts` and `.tsx` files, so a `.mts` file a
checked one imports went unread; OT2's regex check read a template's substitution as one plain character, so a pattern
held in a constant went unread; the count of fixed waits took a polling loop only with a count written in place or a
`for` that counts in its third part, so a named bound, a countdown, a break or the clock went uncounted)

**How it is handled:**

What a source check guards against: the usual ways a contributor writes the thing by mistake (another import form, a
renamed or re-exported name, a value handed on under a name of its own), not hostile code in the repo, which is for
the review ([docs/review.md](docs/review.md)); an exotic form (`Reflect.get`, a name built from parts) is no gap in a
check.
A source check reads code as the TypeScript compiler parses it (`parseSource` and `nodesIn` in `test/source-code.ts`):
it reads syntax, not text, so a comment or a string is no code to it, and a name counts however it is quoted, spaced
or nested.
Most read one file at a time without types; the checks that follow a name by what it stands for read the client as one
program with the type checker (`clientProgram` and `declaredAt` in `test/client-program.ts`).
A check reads every script file, not only `.ts` and `.tsx` (`sourcesIn` in `test/sources.ts`), and one that holds for
all of the plugin's code reads what its package ships (`shippedSources`).
Each follows a name only as far as its check says: settings writes are found by one reader, `writesIn` in
`test/source-code.ts`, which follows import and export aliases and destructuring but not a computed key or a value
handed on under a name of its own; JSX is read by `jsx`, `jsxIn`, `childrenOf` (an element's or a fragment's
children), `objectOf` and `printed` in the same file, an attribute or a style key by its name and a value as the
compiler prints it, so the order of attributes and keys, spacing and comments do not count; what each check sees is in
its comment.
Parsing now: P5's check of the stop path (`test/stop.test.ts`); OT2's check of every regex in the shipped code and the
scripts (`test/regex-source.test.ts`); N7's import graph and its settings writes, each with the top-level declaration
it lies in (`test/connections.list.test.ts`); "D4: every save or reset of a settings document in client/ goes through
updateDocument or resetDocument" and "one home per text: the failed settings save and reset are each written once, in
client/settings-update.ts", and with the type checker "D4: no screen acts on a write's answer itself: no function in
client/*.tsx both writes and closes its dialog or empties a field" (a write by the type of its answer, by the Boxes
dialogs' names `apply`, `clear` and `changeGroups`, or the dialog hook's `send`; a state setter by its type; a
callback chained on a write with then, catch or finally counts as the function's body; no branch is read) and "D5: a
screen shows a reset only from its offer: in client/ no offer taken with ! where there may be none, and no status
compared with the literal invalid outside client/settings-update.ts" (a non-null assertion by the type of what it
asserts, a status by its name; no branch is read) (`test/settings-update.test.ts`); "a change of several steps is
built with allOrNone: outside shared/box-groups.ts, no function in client/ or shared/ calls more than one change of
the groups" (`test/box-groups.test.ts`); the check of an opened card's edge against the theme's border, with the type
checker through any name that holds the theme's colours (`themeBorders`, over every client file of the Boxes,
Connections and Scheduled runs screens' import graph, `importGraph` in `test/source-code.ts`), and L7's card line
check, which follows a piece, `cardLineColor` or the edges block's functions under any import name, a namespace import
or a const, a name that holds the stronger colours, and refuses them handed on, with each file's line taken from the
screens' import graphs
(`cardLineFindings` and `lineKinds`, `test/visuals.test.ts`); L6's label check, with the TypeScript checker, also
through shorthands and a More line's jump (`test/ui-texts.test.ts`); L3's radius check, with the type checker by the
declaration a radius stands for, also through the type scale's `px`; L10's type size check, with the type checker
through the type scale's `px` and the variables a size names (in a screen the text and field blocks' style types and
the import allowlist also refuse a size by hand, L10's test in `test/import-allowlist.test.ts`); L1's More check (a
More's lines found by type and handed only to `Facts`); L1's shape of the
panel and of a line; L4's account piece without a mark; L8's map node name; the check that a `WordSlot` hides its
sizers and that none of them can be pressed or focused, following the consts its sizers name (`test/look.test.ts`);
L9's check that only `ProjectMark` draws Paseo's `ProjectIcon` (under any import name, through a namespace or run-time
import of Paseo's UI module), and its checks of the mark's shape and of the places it stands, also the places that
name a project through `ProjectName` (`test/project-mark.test.ts`); L12's import allowlist, which follows each name a
client file takes through renamed, default and namespace imports, a namespace's members, re-exports and other client
files, and a member or destructured name of what `require()` and `import()` return, to its module, keeps
`Animated` to `client/soft.tsx`, the one home that moves a value (L11), and keeps a More line's measures to
`client/visuals.tsx` and a pill's and an account mark's to the building blocks, so a view sized as a More line
anywhere else is refused by its import (`test/import-allowlist.test.ts`); TH3's check
of the threads screen's registration in `index.client.tsx` (`test/sb-threads-view.test.ts`); the count of fixed
waits in the tests (`test/harness.test.ts`,
the forms it sees and misses in the comment of `fixedWaits`); N8's check that the wide row's and a More line's
horizontal padding are the named constants the layout test reads, never a literal, and its check that a service chip
does not shrink (`test/connections.layout.test.ts`); L1's shape of a jump line and its check that a More line is read
as the view model's spoken value, worked out once by `spokenLine` for the wide and the stacked line, and the screen's
checks of the header line and the columns (worked out once at the scale, the tab's width and the columns shown), N8's
third line, the phone's tile labels, search and title, and the unreadable tile (`test/connections.list.test.ts`);
N12's check of the screen and its notice (`test/connections.choice.test.ts`); the map node's check, the lines' check
(but its ban on SVG in `client/`, see "Still by pattern") and N11's check that `MapLines` keeps its `routesOnce` and
the screen never calls `routes` (`test/connections.map.test.ts`); L2's check of the summary line and the plain button,
and L10's field height check, with the type checker through a style's spreads, both sides of a choice, a const and the
function that returns it, for a text field and the field blocks (`Field`, `SearchField`) and the view that holds one,
and L11's checks of its five places and that no part
that opens stands in a container with a gap (`test/look.test.ts`).
These read their functions by `functionIn`, which also takes code in hand, and are shown to fail on a rule kept only
in a comment and replaced (`commentedOut` in `test/source-code.ts`): the screen's checks of the header line and the
columns, N8's third line, the phone and the unreadable tile (`test/connections.list.test.ts`), N12's check
(`test/connections.choice.test.ts`), the map node's check, the lines' check and N11's `routesOnce` check
(`test/connections.map.test.ts`) and L2's check (`test/look.test.ts`), and TH3's check of the registration
(`test/sb-threads-view.test.ts`).
L1's checks of More's panel and lines, L9's checks of the mark and its places, and the checks of a jump line and of a
More line's spoken value read their functions by `functionIn` from the file as it is; the checks with the type checker
(the card edge, L7's card line, L6's labels, L3's radius, L10's type size, L1's More check and L10's field height
check, which reads every client file through the program) and the others read whole files or the program; where one is
shown to fail on code of its own, that test is named in the last column.
Still by pattern, each to move to the parser when it is next changed, except where said: N7's searches for requests,
links and settings documents, N12's check of the view hook, "both tabs read the box list through one hook: one query,
one key, one pace, one answer", "one home
per text: Add an account, the Claude accounts title and Services are each written once" and the other layout and texts
checks that read the screen's code (`component` in `test/connections.fixtures.ts`; `test/connections.list.test.ts`,
`test/connections.map.test.ts`, `test/connections.choice.test.ts`); the lines' ban on SVG anywhere in `client/`
(`test/connections.map.test.ts`), deliberately a search of the text, stricter than a parse: a comment or a string that
names SVG fails it too, and it stays so (L12's import allowlist also refuses SVG by its module and its elements); B13
and "the fixed reasons also used as log text are each written once in the sources" (`test/box-actions.test.ts`); B9,
B18, G7 and the texts and layout checks (`test/boxes.view.test.ts`); L4's
three named pieces, L5 (the Claude account head too) and the map card's count pill of L8 (`test/look.test.ts`); "one
home for the limits: the dialogs ask canAddGroup and canMoveKey, which say what addGroup and moveKey do"
(`test/box-groups.test.ts`); the one helper of the device settings (`test/device-settings.test.ts`); C9
(`test/claude.model.test.ts`); only `cappedArray` and `cappedRecord` (`test/caps.test.ts`); one home for counting
words (`test/visuals.test.ts`); the words the Claude accounts texts avoid (`test/words.test.ts`).
Most search a whole file for a name, so a comment or string only makes them fail; they miss a name reached another
way.

**Covered by:**

- "P5: the stop path's source check finds a parameter of a method, accessor or constructor that shadows the stop's
  signal", "P5: the stop path's source check reads code after a string with // in it", "P5: the stop path's source
  check counts an await using as a wait without a deadline", "P5: the stop path's source check finds the stop's signal
  assigned through a type assertion or a non-null assertion" (`test/stop.test.ts`)
- "N7: the read-only check fails on a screen that adds a request through another module's hook", "N7: the read-only
  check fails on a settings write anywhere in the tab's graph, not only in its own modules", "the Connections screen's
  layout checks read code, not text: a rule kept only in a comment and replaced fails each"
  (`test/connections.list.test.ts`)
- "N12's check of the screen reads code, not text: a rule kept only in a comment and replaced fails it"
  (`test/connections.choice.test.ts`)
- "the map node's check reads code, not text: a rule kept only in a comment and replaced fails it", "the lines' check
  reads code, not text: a rule kept only in a comment and replaced fails it" and "N11: the lines are worked out once
  per change of what they read: MapLines keeps its routesOnce across drawings and the screen never calls routes
  itself" (`test/connections.map.test.ts`)
- "D4: the save and reset check finds a save or reset however it is reached", "D4: the write and act check finds a
  function that writes and then closes or empties a field itself: origin/main's Add, Done, Move and Clear, the shapes
  a data-flow check let pass, an act beside the hook, and one chained on a write", "D5: the offer check finds the
  reviewer's shape, an offer taken with ! where there may be none, and a status compared with the literal invalid
  however written" (`test/settings-update.test.ts`)
- "L6: the label check cannot be passed by a placeholder, a spread, a reassigned let or an untyped object: each is a
  label it cannot follow" (`test/ui-texts.test.ts`)
- "L7: the card line check finds a card in Boxes or Connections without the strong line, and a card elsewhere with it"
  (`test/visuals.test.ts`)
- "L3: the radius check finds a hand-written radius on a card, a tile or a notice, however it is written", "L10: the
  type size check finds a text size or line height written by hand, however it is written", "L10: the field height
  check finds a text field whose height does not grow with its text, however its style is written", "L2's check reads
  code, not text: a rule kept only in a comment and replaced fails it, and so does a summary line drawn by hand", "L1:
  the More check finds a More's lines drawn by hand or handed elsewhere",
  "a WordSlot's sizers are hidden on the web (aria-hidden), on iOS and on Android, and none of them can be pressed or
  focused", "L11: the gap check finds a SoftPart in a container that spaces its children with a gap"
  (`test/look.test.ts`)
- "N8: the chip check reads a name however it is quoted: a quoted flex or width inside the chip, a quoted flexShrink
  on it" (`test/connections.layout.test.ts`)
- "L9: the icon check finds ProjectIcon however it is reached: another file, a renamed import, the UI module as a
  namespace, at run time or re-exported, a use outside ProjectMark", "L9: Scheduled runs' rows and More and the
  threads screen's routes name each project through ProjectName, so with its mark" (`test/project-mark.test.ts`)
- "L12: the import allowlist finds a name or module a screen may not use, however it is reached: renamed, by a
  namespace or its member, re-exported, through another client file, by require or import()", "L12: the import
  allowlist refuses SVG in every form: react-native-svg imported (for an element too), renamed, required or loaded,
  an intrinsic svg element", "L12: the import allowlist refuses a client file in no group", "L12: the import allowlist
  keeps Animated to client/soft.tsx, the one home that moves a value (L11): every form of a move or of Easing is
  refused in a screen and in another building block", "L12: a screen reaches no radius and no card line: the raw radii
  and the line colours are refused in every form, the edges block passes", "L10: in a screen, the allowlist or the
  type checker refuses each form of the L10 checks' self-tests but a field held by a view or a Pressable of a fixed
  height; a field's size or height set to undefined is let through", "L12: the import allowlist keeps the More
  line's, the pills' and the account mark's measures to the building blocks, in every form a view sized as a More line
  took", "L12: the import allowlist gives the More line's measures to client/visuals.tsx alone: another building block
  that sizes a view as a More line is refused, however it takes the name"
  (`test/import-allowlist.test.ts`)
- "TH3's check of the registration reads code, not text: a registration kept only in a comment and replaced fails it,
  and one written in another key order passes" (`test/sb-threads-view.test.ts`)
- "L6: the label check reads a literal given to titleCase or asWritten as written, follows a shorthand, and follows a
  More line's jump", "L6: the toggle check finds a toggle without expanded, an inverted one, one on another state, and
  RowNotice's open word" (`test/ui-texts.test.ts`)
- "L7: the strong tabs are the import graphs of the Boxes, Connections, Scheduled runs, Messages and threads screens:
  a file only they import is theirs, one both kinds import is shared", "the card line check finds the theme's border
  however it is written, and only the theme's" (`test/visuals.test.ts`)
- "the source checks read every script file in a folder, whatever its module kind", "the plugin's shipped code is
  every script file its package lists, in a folder or by name", "the plugin's shipped code takes a folder named
  without a trailing slash, and fails on an entry it cannot read" (`test/sources.test.ts`)
- "the regex check finds each shape, inside a group, a string or a template too, and passes the linear ones" and "the
  cost check finds a regex that costs more than linear time on a run it repeats, anchored at $ or not, before or after
  another atom, and passes the linear ones" (`test/regex-source.test.ts`)
- "a fixed sleep is counted whatever the timer runs, one whose time is named or measured is not, and code in a string
  or a comment is no sleep", "a polling loop is counted like a fixed sleep: any for, while or do with a call of
  setTimeout or a sleep helper inside, however it ends; until's own is not" (`test/harness.test.ts`)

### A promise nobody awaits

So its rejection is lost or ends the process as unhandled, and work the caller thinks done still runs

**How it is handled:**

The lint rule `@typescript-eslint/no-floating-promises` stands on error in `eslint.config.mjs` and `npm run lint`
runs it as part of `npm run check`, so CI fails on a promise nobody awaits, handles or marks with `void`.
A promise is awaited where the caller needs its result or its error; otherwise its rejection is handled as the place
already does (a log line, a toast, false).
`void` only marks a promise that cannot reject or handles its rejection inside: the request model's `track` and a
settings write through `updateChanged`.
The rule's one option, `allowForKnownSafeCalls`, names `test` of `node:test` (it fulfills once the test ends, pass or
fail, and never rejects); no other option and no comment that turns the rule off takes a finding out.
The instances fixed when the rule came: a settings unsubscribe left unhandled in the stop of `server/plugin.ts`, of
`server/claude-accounts.ts` and of `server/switchboard/stage2.ts` (now logged), the client's removals in
`index.client.tsx` (now handed to Paseo), and a bundle switch's write in `client/bundle-picker.tsx`.

**Covered by:**

- the lint rule in `eslint.config.mjs`, run by `npm run check`

### A rejection handler that reads `error.message` of a value that need not be an Error

So a promise that rejects with `undefined`, `null` or a string makes the handler throw itself, and the promise the
handler returns rejects unhandled

**How it is handled:**

The lint rule `@typescript-eslint/use-unknown-in-catch-callback-variable` stands on error in `eslint.config.mjs`, so
the parameter of every `.catch` callback and every rejection callback of `.then` is typed `unknown`, and the typecheck
refuses reading `.message` of it.
A handler takes the text through one function, `messageOf` in `shared/one-line.ts`: an Error's message or an object's
text `message`, else the value as text, and it never throws; a log line still passes it through `outside` in
`server/log-text.ts`.
A function that shows a failure takes its text, not an Error (`headline` in `client/settings-screen.tsx`, `vaultView` in
`client/boxes-view.ts`).
A `catch` block's variable is `unknown` already (`strict`); it is never cast to `Error` to read `.message`, also not
when it is kept for later (a failed revoke in `server/sessions.ts`, a failed go-on in `server/claude-accounts.ts`).
The rule does not see such a cast: it is read in review.
The instances fixed when the rule came: the handlers of `server/plugin.ts`, `server/claude-accounts.ts`,
`server/claude-store.ts`, `server/leftovers.ts` and `server/proxy-ca.ts`, the reopen toast of `client/claude-screen.tsx`,
and every `(error as Error).message` in `server/`, `client/` and `scripts/smoke-live.ts`.

**Covered by:**

- the lint rule in `eslint.config.mjs`, run by `npm run check`
- "messageOf: an Error or an object with a text message gives that message; any other rejection reason gives its
  text, and none throws" (`test/one-line.test.ts`)

### A settings write whose failure nobody sees

**How it is handled:**

Every whole-document write goes through one function, `updateDocument` in `client/settings-update.ts` (the hook
`useSettingsUpdater`), a change that may be refused through `updateChanged` beside it (a refused change writes
nothing, and the caller gets the refusal or the failed write, one sentence), and every reset through `resetDocument`;
none rejects: a document not ready or ready without values, a change that throws and a save, reload or reset that
rejects all answer false, and every caller says false in one sentence.
`writeGroups` writes through the updater too, so it says a rejecting save as a failed one.
The input stays until the write answered: a write answers whether it took (the Boxes screen's `changeGroups` and its
dialogs' `apply` and `clear` answer `Promise<boolean>`), and every dialog hands its write to one hook,
`useDialogWrite` in `client/dialog-write.ts`, which empties a field or closes the dialog only on true and only while
the dialog is still shown, one write at a time, the dialog's buttons and fields (but *Cancel*) disabled meanwhile, and
takes a write that rejects or throws for false; no dialog closes or empties a field after a write itself, also not in
a callback chained on the write (the Claude accounts' *Add* form uses the hook too).
On false the input stays and the toast says why.
That every caller says false is read, not tested: the screens have no automated test.

**Covered by:**

- D4 (`test/settings-update.test.ts`, with the source checks "D4: every save or reset of a settings document in
  client/ goes through updateDocument or resetDocument" and "D4: no screen acts on a write's answer itself: no
  function in client/*.tsx both writes and closes its dialog or empties a field", the hook's "D4: a dialog's write
  closes it or runs its then only once the write answered true; on false the dialog and its field stay" and "D4: a
  dialog's write refuses a second write while one runs, and once the dialog is gone a late answer does nothing" and
  "D4: a dialog's write that rejects or throws counts as false: the dialog and its field stay, busy clears, and
  nothing rejects", and `test/boxes.view.test.ts`)

### The upstream watch's throwaway install ignores what the newest SDK requires of the packages around it

So it fails for a reason of the copy, not of the plugin, and the typecheck, tests and build check against that SDK
never run (an SDK that pins another `zod` than the plugin: `ERESOLVE`)

**How it is handled:**

What the copy installs is decided in one place, `install-specs.mjs` in the skill's folder, which `collect.sh` asks:
the newest `@getpaseo/plugin` and each peer it pins to one version that the plugin names too, at the SDK's version.
A peer with a range keeps the plugin's own version; when that is outside the range, `RED install` is the finding (the
plugin's version has to move).
Versions from npm are passed on only when they are plain versions.

**Covered by:**

- "the watch installs the newest SDK with each exact peer the plugin pins, so an SDK on another zod builds" and the
  other tests in `test/upstream-watch.test.ts`, with the source check "collect.sh installs into the copy only what
  install-specs.mjs gives, with no package of its own"

### State the plugin keeps where an agent can write it, taken as the plugin's own

**How it is handled:**

What decides a limit is also kept by the part itself: each thread's replies and done in `switchboard/threads.json`
(`server/switchboard/thread-state.ts`), and a record counts for no more than that.
Open instance: stage 1's run record (`switchboard/handled`) sits in the run's metadata too; a run that removes it is
handled again (its push is deduplicated by Paseo's key, an archive needs a silent first answer).

**Covered by:**

- SN4

### A layout decision taken from a fixed or partial input instead of everything it depends on

**How it is handled:**

One pure function decides the columns, `columns(s, tab, shown)` in `client/connections-layout.ts`, from the type
scale, the tab's measured width (null before it is measured) and the columns shown; nothing else works out a compact
width, and its widths are whole pixels, so a rounding in the layout cannot push a line past a fractional tab.
A parsed check asserts that the screen calls it once, with the scale, the measured width and the shown columns, and
that the header line and every row read its result.

**Covered by:**

- N8
- "N8: compact, the columns follow the type scale, the tab's measured width and the columns shown: the account gets
  all the width the others leave, the services take a third line only where it is too little"
  (`test/connections.layout.test.ts`, over every Interface size, tab and combination of columns shown, fractional tabs
  too)
- "by projects, the header line and every row take their column widths from one function of the type scale, More and
  Less too" (`test/connections.list.test.ts`)

### Unknown or unreadable state (settings not loaded, record not readable)

Switchboard's *Partial read taken as complete*: a read cut short by a limit used as if it had seen everything; and its
*Read that rejects where a refusal is due*: a read of Paseo that fails or runs past its limit rejects, so a caller
without a `try` ends in the catch-all line instead of a refusal with its reason word

**How it is handled:**

Fail closed where it decides about access: no session rather than one that may be wrong.
Whether a workspace is untrusted is answered in one place (`resolveWorkspace` in `server/plugin.ts`, metadata and the
plugin's own record) for launches and the status RPC alike.
In the client, each of a settings document's states (`loading`, `error`, `invalid`, `ready`) is its own: `error` is
never treated as `invalid`.
A reset is offered only for `invalid`, decided in one place, `resetOffered` in `client/settings-update.ts`, which
answers an offer (`ResetOffer`, a type only it builds) or null; `resetDocument` and `resetAndSay` take only an offer,
so the type checker refuses an offer made outside `client/settings-update.ts`, and a screen shows its reset from the
offer alone, by data: no non-null assertion on a `ResetOffer | null` and no status compared with "invalid" outside
that file (a source check); a document whose read failed is offered Reload.
`resetDocument` checks the status again when it is called, so a document read again meanwhile is not reset; the Boxes
tab's notice and Clear dialog come from the offer the view model gets (`GroupsState.clear`), and the tab drops the
dialog once the offer is gone (`dialogShown`).
The limit: `resetOffered` trusts the status of the state it is handed (Paseo's `SettingsState`), so an object a screen
builds with `status: "invalid"` would get an offer; a screen hands it the document's state as read, never an object of
its own, which is read in review, not checked.
In the Switchboard part no read of `server/switchboard/reads.ts` rejects for a failed or late call: each answers a
type with a case for not read that carries the error (`Read`, `Listed`), so a caller cannot reach the value without
handling it; and Paseo's agent list counts as not read when its pages do not end within `MAX_PAGES`
(`agentListError.incomplete`).
The page limit has no test of its own yet.
At the server's boundary (an RPC's answer) what the part could not read keeps a value of its own in the contract in
`shared/switchboard/rpc.ts`, never one of a read: the job status's (`job.status`) `unread` state (TK5), the listener's `pending` and `not-here` beside `off` (SL6), a schedule's `unchecked` mark (RT6) and
the reason the instructions give none (SM3); the client maps them by exhaustive switches (`satisfies never` in
`phaseOf`, `client/sb-phase.ts`) to its own `failed` (MT1), and a skip for settings that can't be read writes a log
line (SM4).

**Covered by:**

- S4: "review 2: an unreadable list of untrusted workspaces blocks sessions until it can be read" and "hardening: an
  untrusted workspace stays blocked after a restart even when the metadata write failed" and "review 4: status reports
  a workspace blocked by its metadata alone as untrusted" in `test/plugin.test.ts`
- D5 and G6 (`test/settings-update.test.ts`, with the type test "D5: a reset takes only an offer resetOffered made: a
  document, a screen's settings state or an object made elsewhere is none" and the source check "D5: a screen shows a
  reset only from its offer: in client/ no offer taken with ! where there may be none, and no status compared with the
  literal invalid outside client/settings-update.ts", and `test/boxes.view.test.ts`, with "G6: the Clear Groups dialog
  is dropped once its offer is gone (cleared, read again or written by another app), so it never reopens unasked;
  other dialogs stay")
- SC4 (`test/sb-time-limits.test.ts`)
- "a request whose sender lookup fails is refused with a reason word in its one log line"
  (`test/sb-identity.test.ts`), "an identified sender's request whose settings cannot be read is a refusal by rule:
  its one log line names the sender and the reason" (`test/sb-message.test.ts`)
- TK5: "TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the
  job" (`test/sb-job.test.ts`)
- MT1: "C-4: a status that says the part could not read the document is failed, not off: nothing offered on the card,
  and it is read again" (`test/sb-messages-view.test.ts`)

### A state not known yet answered as a settled one

**How it is handled:**

The port counts as the part's only once a bind has been tried (`portFor` in `server/switchboard/stage2.ts`), so hooks
and decisions fail closed until then; with keys or a count of thread replies this start refused no bind is ever tried,
so while a listen target is set the port stays unknown (`refused`) and the part does none of the job (TK4).
A change RPC that can answer with that refusal first waits, within its time limit, for the settings applies under way
(`applied` of the RPC's time in `server/switchboard/index.ts`, `settled` in `stage2.ts`), then decides; a new change
RPC that asks `doesTheJob` takes `applied` from the same place.
The job status (`job.status`) and the listener status, which answer from the same state, wait for it too, so right
after a start neither answers the port held by another program or off for a bind still to come.
The client takes a listener answer as settled only by one comparison with the saved document (`listenerFit` in
`client/sb-routes.ts`, MT2): listening counts only on the saved address and port, an answer that differs is read again
as one from before the apply, and a lasting failure ends the reading again only once a second answer says the same.

**Covered by:**

- SC6: "right after a start with the job here and a listen target, setting the token waits for the first bind and
  stores it", "right after a restart, the settings screen's delete waits for the first bind and deletes"
- the request model (`test/sb-request.model.test.ts`), which sets the token right at each start
- TK4: "TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port held
  by another program)" in `test/sb-job.test.ts`
- SL6: "A-N5, A-N7: right after a start the status waits for the first apply: listening, never off or not known yet"
  (`test/sb-listener-status.test.ts`)
- MT2: "MT2: the checklist, the routes and the reading again judge the listener by one comparison with the saved
  document" (`test/sb-messages-view.test.ts`)

### One state shown by several surfaces, each deciding from the raw status on its own, so they disagree

And a surface that decides by its own copy of a rule the code that
runs decides as well, so the screen and what runs disagree (display against the code that runs: a route shown working
that no message reaches, a button offered that its write refuses)

**How it is handled:**

One table keyed by the job's phase (`fresh`, `starting`, `keys-refused`, `done`) plus `reading` and `failed`, read through `phaseView` in
`client/sb-phase.ts`: other tabs' sentence and jump, the Overview's tiles, the Messages tab's switch hint, Advanced's
notice and token form, Scheduled runs' notice and lock, and Connections (every route's pill, the one sentence above
its list and map, its sheet's notice) each take their piece of the one record; `jobHere` is not exported.
A write of the messages document refuses with a code, `NOT_HERE`, never a sentence, so the type checker makes every
caller word it, by the phase (`phaseWorded`).
The server's boundary guesses no cause: the refusals of `token.set` and of an agent schedule's delete and the
listener's line say only that Agent Vault does not do the job now, since the part cannot tell another program holding
the port from a port not bound yet or refused keys.
A test over every phase collects every string of Connections, the job's card, the listener's line and the refused
writes and fails on one naming Switchboard; a parsed source check fails on a literal naming Switchboard outside a short
list of tables.
A parsed source check fails when a client file but `client/sb-phase.ts` reads the job status's
`state` or the document's `activeIn`, beyond a listed set of reads, each with what it decides.
The document itself names no plugin for a job that is not here: `activeIn` is `agent-vault`, `not-here` or not set
(SB1).
What a surface shows about code that runs comes from that code: a message's target is decided by one rule,
`messageTargets` in `server/switchboard/targets.ts` (the name Paseo lists for that project alone, and a root path),
which the request path, the agent instructions and the notes on pair rules take, so every surface that says Working
(each route's pill, the checklist, the Overview's tile, Connections) goes by it through the notes; *Add the Service*
says why it can't before it is pressed by trying its write (`addSingleService`) on the document as read, which refuses
by a code the sheet words once for the button and its toast (`addServiceWorded`).
A property test fails where the request path refuses a route's target but the route has no note, or the instructions
name it; another where the write refuses but the button says nothing.

**Covered by:**

- MT1: "MT1: one table says per phase what every surface shows and allows: no Switchboard, Open in Messages where the
  Messages tab is the way on, the token writable only once done, no plugin's pill while unread", "MT1: no client file
  but sb-phase.ts reads where the job is (the job's state, the document's activeIn) to decide a text or a lock;
  the listed reads remain", "MT1: no surface speaks of Switchboard: Connections (list, map, pills,
  sheet), the job card, the listener's line and every refused write, in every phase", "MT1: a text names
  Switchboard only in the listed tables of the app, the shared messages code and the part's texts; a server refusal or a
  Connections file never does" (`test/sb-messages-view.test.ts`)
- "one state per route in both tabs: the checklist and tile count the routes Connections shows, a doubled rule once and
  a rule without a project as none" (`test/sb-messages-view.test.ts`)
- "MT1, A-N4: with keys this start refused, neither the listener's line nor the token's refusal names Switchboard"
  (`test/sb-job.test.ts`)
- "MT1, A-N1: a delete refused while another program holds the listen port names no
  Switchboard, and deletes nothing" (`test/sb-list-delete.test.ts`)
- "SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches
  it, none; the instructions name a target only where a message reaches it" (`test/sb-message-targets.test.ts`)
- "N14: Add the Service before it is pressed says what its write does on the document as read: why it can't wherever
  the write refuses, in the words of its toast and never with a host, and where it says nothing the write adds the
  service" (`test/connections.sheet.test.ts`)

### *Recognised by resemblance* (Switchboard's name)

The plugin acts on something because it looks like its own, by fields the owner can reproduce or by the form of a
value

**How it is handled:**

An agent schedule of a project is one whose name in Paseo's schedule list ends in a mark the part signed with its
secret for that project (`everyAgentSchedule` and `agentSchedulesOf` in `server/switchboard/agent-schedules.ts`, the
signature in `server/switchboard/keys.ts`); a schedule without a mark that verifies is never counted, listed, deleted
or tidied up as one, whatever else it shares with one.
Paseo's list is the only truth; no copy of it is kept.

**Covered by:**

- SS2 (`test/sb-stage3-marks.test.ts`), "blocker: a schedule identical to an agent schedule but without a valid mark
  is never counted, listed, deleted or enabled for stage 1"
- SK1 (`test/sb-keys.test.ts`)

### *Read beside the one reader* (Switchboard's name)

A read of Paseo made apart from the one function for it misses that function's checks or its time limit

**How it is handled:**

Every Paseo read of the Switchboard part is a function of `server/switchboard/reads.ts`, with its checks and its time
limit inside: the calls `PASEO_CALLS` marks `"read"`, an agent's timeline, a settings read and the CLI's schedule
list.
A source check over `server/switchboard/`, read as the compiler parses the code, finds such a read anywhere else
(SC5); a read through a name the check cannot follow is left to review.

**Covered by:**

- SC5 (`test/sb-rules.test.ts`)
- "when Paseo answers the run's lookup with another agent (an ID prefix), nothing more is read or written (fail
  closed)" (`test/sb-stage1.test.ts`)
- "the ID the badge was made for must be the agent's full ID, not a prefix Paseo would resolve"
  (`test/sb-identity.test.ts`)

### A value the code decides, written again by hand in the docs, drifts from the code

**How it is handled:**

Such a value has one home in the code, and the docs show it in one place that a test compares with the code; other
docs link there.
The listener's refusals: one table, `REFUSAL_STATUS` in `server/switchboard/texts.ts`, the only file that builds a
`Response` (only its type leaves it, and a private field keeps an object literal or a spread from type-checking as
one), so no call site picks a status; docs/messages.md, "Status codes", shows that table (SL8).
The least Paseo version: `paseo-plugin.json`, which README, OVERVIEW and the setup name.
A text the plugin shows (the tabs, a log line, an agent's instructions) builds each such number from its constant
(`REPLY_LIMIT`, `RATE_LIMIT_DEFAULT`, `PORT_RETRY_MS`), and a test compares the text with the constant.
Numbers in the prose of docs/ that a reader needs (limits, sizes, intervals) stand there by hand on purpose and no
test checks them: a change of such a constant searches docs/ for its old value.
A test name the docs quote (in docs/invariants.md and docs/invariants/, and in this section's Covered by lists) is
the name of a test in `test/`, in the file the docs name with it.
A fact about what a part may write, refuse or leave (the badge SL1 replaces, a reply after a stop SX7 allows, what the
Connections tab writes N7 lists) stands at its invariant; docs/limits.md, docs/security.md and the CHANGELOG link
there.
The seed list is one sentence (docs/invariants.md, "Other seeds and replaying a failure").
Which tests CI runs with a new seed and repeats is not listed by hand: its stress job runs the whole suite, with a
seed from the range `propertyOptions` takes.
The seed and runs of the random tests: one reader, `propertyOptions` in `test/property.ts`, which takes each file's
defaults and fails the test on a value out of range; a source check, read as the compiler parses the code, finds any
other read of `FC_SEED` or `FC_RUNS` in `test/` and `scripts/` (a key built at run time it does not see).

**Covered by:**

- SL8 (`test/sb-answers.test.ts`, with the type test "SL8: a response is built only in server/switchboard/texts.ts: an
  object of status and body is none")
- "the least Paseo is 0.21.0 (its ProjectIcon), and README, OVERVIEW and the setup name that version and no other"
  (`test/paseo-version.test.ts`)
- "every test name docs/invariants.md and docs/invariants/ quote is a test's name in test/, in the file its test list
  names for it" and "every test name a Covered by list of CONTRIBUTING.md's Known classes quotes is a test's name in test/"
  (`test/doc-test-names.test.ts`)
- "the numbers in the tab's and the listener's texts come from their constants: the port bounds, the rate limit and
  its default, the port retry" (`test/sb-messages-view.test.ts`), "the number in a session lifetime's and an account
  name's refusal comes from its constant, the one the settings check with" (`test/caps.test.ts`), "the tab says how
  often an agent is moved at most by the pause the move decision keeps" (`test/claude.view.test.ts`)
- invariants SL1, SX7 and N7
- "FC_SEED is taken at each end of the seed range and refused one past it", "the seed CI draws lies in the range
  propertyOptions takes" and "seed source check: outside test/property.ts, nothing in test/ or scripts/ reads FC_SEED
  or FC_RUNS" (`test/property-seed.test.ts`)
