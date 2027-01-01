# Contributing

```bash
nvm use               # the Node version in .nvmrc, the one CI uses
npm run setup         # installs the locked dependencies (npm ci)
npm run format        # Prettier writes the formatting of the code, JSON and YAML (.prettierrc.json, .prettierignore)
npm run format:check  # checks the formatting without writing
npm run typecheck     # keeps what it knows in node_modules/.cache/, so a run after a small edit takes seconds
npm run lint          # ESLint (eslint.config.mjs) over every script file, its typed rules over the files the typecheck sees
npm test              # every test file (scripts/test.mjs): first the files without a cost check, several at once, then those with one, alone; -- --half=others or --half=costs runs one of the two, --half=others --part=1/3 one of three parts of the first
npm run test:touched -- test/<file>.test.ts ...  # those files and every tree check, under the lock, one line per file, then the failures; for a machine with memory to spare
npm run test:before-push -- test/<file>.test.ts ...  # those files and the tree checks named .tree, one at a time, under the lock, for a machine others share; CI runs the others
npm run test:box-mode # the real daemon in box mode, and a built-in box's seccomp profile, against a real rootless Podman (test/box-mode/); CI's job box-mode-tests, not npm test
npm run test:box-mode:moved # the same daemon tests of PN01 to PN05 on a host box mode's setup moved (setup.sh on), then off and the old daemon's start (scripts/box-mode-moved.sh); CI's job box-mode-moved
npm run test:box-mode:languages # the boxes' image with all five languages from their publishers, each language server asked once in a box (test/box-mode/all-languages.ts); about 6 GB in the home; CI's job box-languages, every night
npm run build:check   # compiles the package files as npm publishes them (scripts/package-copy.mjs); installs Paseo's compiler once into ~/.cache/paseo-compiler
npm run smoke         # compiles as build:check does, then runs the server bundle with Paseo's loader against the fake Infisical (offline)
npm run check         # format:check, typecheck, lint, test and smoke (smoke holds the build check); CI runs the same parts in parallel jobs
```

Locally, run `npm run format`, `npm run typecheck` and `npm run lint` after each change, and before a push
`npm run test:before-push -- test/<file>.test.ts ...` with the test files you changed and those of the code you changed:
it runs them one at a time, and with them the tree checks named `.tree`, a few seconds each. CI runs every tree check on
each pull request; one that turns red there is fixed and run alone. On a machine with memory to spare (never in the agent's box, which every session shares),
`npm run test:touched` runs the files and every tree check, several at once. A tree check is a test
file that reads the repo's folders rather than one module (the fixed waits, the test names in the docs, the
import allowlist and the others of that kind), so a change anywhere can break it. `scripts/tree-checks.mjs` finds
them from their code, with no list to keep; each new one stands in a file of tree checks alone, named `.tree` ("Where
tests live" below), so no file of slow tests runs along for one check of a few milliseconds. It prints one line per file, pass or FAIL, then only the failing tests
with their message, so its output needs no filter. Outside CI `npm run test:touched` and `npm test` (so also `scripts/seed-sweep.sh`)
refuse to start with less than 8 GB of available memory (`scripts/many-tests-guard.mjs`);
`TESTS_DESPITE_LOW_MEMORY=1` before the command runs them anyway, only on a machine no other session uses. `scripts/locked.sh` lets several runs go side by side, as
many as its slots and the free memory hold, and says so when a run waits; `--alone` is for a run of many test files,
which takes the machine for itself. It ends a run that goes on past a time limit, with exit code 124
(`AGENTBOX_LOCK_SECONDS` sets another; its comment names the defaults). A run may still wait first: start it in the
background or with a long timeout, and put the commands of one step into one call
(`scripts/locked.sh bash -c '...'`), so they wait once; they share one time limit. The full suite, the build check and the stress run
are left to CI: on every pull request it runs each part of `npm run check` in one of several parallel jobs (each half
of `npm test` alone, the one without cost checks in parts; `.github/workflows/ci.yml` says which part runs where), and the build check. `npm run test:box-mode` does not run in the
agent's box (no Podman, no `newuidmap`, no securityfs): CI's jobs `box-mode-tests-part` run it in parts on every pull request, on
`ubuntu-26.04`, and beside them the job `box-mode-moved` runs `npm run test:box-mode:moved`; so can a host with rootless
Podman, a systemd user manager, the npm registry in reach and the kernel features in docs/limits.md ("Box mode: what the
kernel must offer"), `test:box-mode` only
with box mode's network guard on, sudo without a password and no Tailscale running (`test/box-mode/network.test.ts`
puts a stand-in at Tailscale's addresses). `main` takes pull requests
through its merge queue only: every job of a pull request (each a required check of the ruleset, the jobs `test-others-part` through `test-others`, `box-mode-tests-part` through `box-mode-tests`) is green on the pull
request, then runs again under the same name in the queue's run (the event `merge_group`, on the pull request on top
of `main` and of the pull requests queued before it), and the queue squashes each into one commit. A pull request that
is merely behind `main` needs nothing: the queue's run tests it on the newest `main`. Only a conflict with `main` (`gh
pr view <n> --json mergeStateStatus` says `DIRTY`) gets `origin/main` merged in and pushed (no rebase, no force-push),
then its checks run again. The stress job runs the whole suite
in rounds, each in the parts CI runs `npm test` in and each part with a new seed, on
each push to `main` and every night, not on pull requests (the job `stress` in
`.github/workflows/ci.yml` sets how many rounds each gets): a red round
there is rarely the pull request's fault, and every merge would wait for it. A red stress run on `main` becomes a
backlog ticket ([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)) naming its seed. The job `paseo-upstream` also runs only
every night: it checks box mode's patch against Paseo's newest release and nightly, a warning and not a gate
(`.claude/skills/upstream-watch/SKILL.md`, "Keeping it current", says what a red run asks for). So does the job
`box-languages`: it builds the boxes' image with all five languages and the kit from what their publishers serve that
night, on x86-64 and on ARM, and asks each language server once in a box; that page says what a red one asks for too.
With the rounds of the stress job every random test
(each reads `FC_SEED` through `propertyOptions` in `test/property.ts`) runs on new
inputs, and every test that depends on timing is repeated, with no list of files to keep. The seed is drawn from the
range `propertyOptions` takes (`randomSeed`, in the same module) and named in the log and in a notice of the run as
`FC_SEED`;
docs/invariants.md, "Other seeds and replaying a failure", says how to replay it. The stress job runs
`scripts/seed-sweep.sh`; a change to the random tests or their seeds runs it locally before its pull request on
a machine with memory to spare, so every failure new seeds find shows in one run, with its seed, rather than one per CI
round; in the agent's box the changed test file runs alone instead, with a few values of `FC_SEED`. A deliberate bug to see a
test fail is only for a new test that guards a rule, and only in the code that test guards.

When CI fails, reproduce the failure locally and fix it there. `npm test` names each failing test also as an error
annotation of its job (`scripts/gh-annotations.mjs`), which the checks API returns where the job log cannot be read; for a red random test it also names the seed, the
stress round and the first violation. `npm run test:box-mode` also names each test's time in one notice annotation
(`scripts/gh-durations.mjs`). Once a pull request is ready to merge, add follow-ups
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

## Where a fact lives

Each fact stands in one place; every other place links there. What a reader needs to go on may be named in a few words
beside the link, never its rule, its numbers or its reasons. Before you write a fact, look it up in this table; when it
stands elsewhere, move it.

| Kind of fact | Its one place |
| --- | --- |
| What the plugin is and why, the first steps | [README.md](README.md); in short for Paseo's plugin store, which shows no other page, [OVERVIEW.md](OVERVIEW.md) |
| What each part is in plain words, which setup fits whom, why it is built this way and how that compares | [docs/guide/](docs/guide/README.md), which sums up and links to the pages below |
| How to install, connect, set up and update; what a button of the setup does; the commands | [docs/setup.md](docs/setup.md) |
| What separates projects, who can change what, what a part never does and what it does not close | [docs/security.md](docs/security.md) |
| What to add for a harder host, and how to put right what the setup checklist names | [docs/hardening.md](docs/hardening.md) |
| Each setting, variable, file, screen and state | [docs/reference.md](docs/reference.md) |
| What Paseo, Infisical, Podman or the kernel do not allow, and what a protection costs | [docs/limits.md](docs/limits.md) |
| Messages, routes' use, scheduled runs, threads | [docs/messages.md](docs/messages.md) |
| Claude accounts: checks, limits, switching, what is kept | [docs/claude-accounts.md](docs/claude-accounts.md) |
| Infisical's API as the plugin uses it | [docs/infisical-api.md](docs/infisical-api.md) |
| An exact rule and the test that holds it | [docs/invariants.md](docs/invariants.md) |
| What changed in a version | [CHANGELOG.md](CHANGELOG.md), as it was then |
| How to work on the plugin | this file; what only agents need, [AGENTS.md](AGENTS.md) |

A security statement may stand in short beside what it is about, but never weaker or wider than in docs/security.md.
A value the code decides is named by its constant, or held to the code by a test
([hand-copied-values](docs/classes/hand-copied-values.md)). The links of README.md are absolute, as npm and Paseo show it
outside this repository.

## Pictures

- **The logo** is one file, `assets/icon.png` (1024 x 1024, transparent corners), drawn from
  [docs/images/icon.svg](docs/images/icon.svg). README, guide, npm and the plugin store all show that file; no copy of
  it.
- **Screenshots** come from a real Paseo with made-up data only: projects `project-a` to `project-e`, made-up account
  and service names, no real host, path or address. Look at each whole and enlarged before it goes in. Nothing is
  retouched, and no style sheet of the capture changes the screen.
- Paseo's web app takes the system's font. Without a good one, letters sit too high in buttons and pills, so the
  capture's environment has [Inter](https://rsms.me/inter/) as `system-ui`; the font is not part of the package.
- Each screenshot exists light and dark, shown with `<picture>`. The four of the store (`media` in `paseo-plugin.json`)
  are the light ones in `assets/`, 16:10, the first one being the store's card; the others lie in `docs/images/`, which
  the package leaves out.
- **Graphics** are SVGs in `docs/images/` that hold both colour schemes and their own background. The store takes no
  SVG.
- An alternative text says what is to be seen. When a screen changes, its pictures change in the same pull request.

## Where tests live

`test/` holds the tests `npm test` runs, cheap and on any machine; `test/box-mode/` those that need a real rootless
Podman or box mode's network guard on the host, which only CI runs (`npm run test:box-mode`). A file of either folder whose name ends in `.test.ts` is a test
file; every helper they share is named without it, in `test/` or a folder of its own (`test/switchboard/`,
`test/fixtures/`), and no other folder holds a test file. A test file's name is words of lower case letters and
digits joined by `-`, the first naming the area when it has one (`sb-` for messages and scheduled runs, `box-mode-` for
a box-mode script tested without Podman, never in `test/box-mode/`), then at most one kind after a dot:
`.properties` (random tests), `.model` (a model of the parts together), `.view` (a view model), `.cost` (the work's
growth), `.plugin` (through the whole plugin) or `.tree` (tree checks alone, the files `scripts/tree-checks.mjs` finds,
and only those). A new file never takes a name the other folder has. Files from before this rule keep their names.
"test layout: a tree check is named .tree and a .tree file is one, and the list of tree checks from before only
shrinks" and the other tests of `test/test-layout.tree.test.ts` hold every test file to it; the files from before
stand there in lists that may only shrink.

## Checking against a real Infisical

`npm run smoke:live` checks the Infisical behavior the plugin relies on against a real Infisical and proxy: login, service list, a session with
one whole bundle, a request the proxy brokers and one it refuses, the host conflict between two services, and
revocation. It also checks cases that put the test identity at no risk: the shape of the own-session list (with the
run's session in it, so the cleanup check cannot pass on a wrong shape), both sides of the limits of `ttl`, `label`
and `metadata`, the refusal of `scope=all` for a member, a second revoke of a revoked session, and the `404` that
Infisical's own host answers at `/_agent-vault/ca`. Each prints its status and Infisical's error, so a run records
what Infisical sends. Use a test identity with test bundles; the script revokes every session it opens and never prints
tokens or secrets.

```bash
SMOKE_INFISICAL_URL=https://eu.infisical.com \
SMOKE_PROXY_URL=https://proxy.example.com:17324 \
npm run smoke:live
```

It reads `client-id`, `client-secret` and `project-id` from `~/.config/paseo-agentbox` (or
`SMOKE_CREDENTIALS_DIR`). The other settings are listed at the top of [scripts/smoke-live.ts](scripts/smoke-live.ts).

## Upstream watch

What the monthly upstream watch checks, how it runs, and what a pull request that changes how the plugin uses
Paseo or Infisical updates with it: [.claude/skills/upstream-watch/SKILL.md](.claude/skills/upstream-watch/SKILL.md)
("Keeping it current"). Such a change also counts when it is only a fact in `docs/` about Paseo or Infisical.

## CI toolchain

The actions in `.github/workflows/` stay pinned by commit hash with their version as a comment; Dependabot
(`.github/dependabot.yml`) opens a pull request each month that moves both. The Node version in `.nvmrc` is raised
by hand to the newest release of its major version: Dependabot never updates that file.

`overrides` in `package.json` lift the packages with known vulnerabilities that the Paseo devDependencies pin exactly
or by `~` (so neither raising Paseo nor Dependabot can lift them; the package has no runtime dependencies). `ai` stays
exact: from 5.0.223 on, its `@ai-sdk/provider-utils` brings undici 5, which has high advisories of its own. When the
Paseo devDependencies move, run `npm audit` and drop each override that the new Paseo no longer needs.

## Never a required plugin

Paseo lets a plugin be marked `required`. This plugin never is: no code, setup step or default sets it,
nothing in the plugin or its docs assumes it, and the setup docs say it is not required
([docs/setup.md](docs/setup.md), "Before you start and install", which also gives the reason).

## Releasing

1. Set the new `version` in `package.json` (and `package-lock.json`, `npm version <x.y.z> --no-git-tag-version`) and
   `PLUGIN_VERSION` in `shared/plugin-version.ts` (the box image's tag; a test holds the two equal), and add a section
   to `CHANGELOG.md`, in a pull request. Put it into the queue alone: of several merged together only the last has a
   run on `main`, and only that commit can be tagged.
2. After the merge, wait for the run on `main` (`node scripts/wait-pr.mjs main <n>`), which no pull request's checks
   replace: they have no stress job. Once it is green, tag the merge commit `v<x.y.z>` and create a GitHub release from
   it. A red one is looked into first; where the test is at fault and not the version, the run's failed jobs are started
   again.
3. The tag runs `.github/workflows/publish.yml`: it checks that the run on `main` of the tagged commit is green (it
   tests nothing again), then `npm stage publish` through npm's trusted publishing (no token). A maintainer approves
   the staged version on npmjs.com (*Staged Packages*, 2FA); only then is it live. The npm tag comes from
   `scripts/npm-tag.mjs`: a prerelease (`1.0.0-rc.1`) is staged under `next`, and `latest` moves only with a version
   without a prerelease part (`1.0.0`).

Every release is tried through before users get it: a version without a prerelease part is tagged only once a
prerelease with the same code passed on a real host, as the tests' stand-ins pass what a real host refuses.

- The plan stands in `tmp/release-<x.y.z>/test-plan.md` before the prerelease is installed: one step with its expected
  result for each entry of the version's `CHANGELOG.md` section, and these each time: install and update, an agent's start
  with a session, a call through the proxy, a box created and set up again, and with an SSH service a command that runs
  longer than 10 seconds and a file of more than 2 MiB copied both ways with its checksum compared.
- An agent does the steps its box can reach, the maintainer the others. Each step notes what came out; one nobody
  ran is named as not tried, never as passed.
- What fails is fixed and tried again in the next prerelease. A failure of Infisical or Paseo itself goes into
  [docs/limits.md](docs/limits.md) with its way around, and the maintainer decides whether the release waits for it.

## UI design

1. The task comes first: a screen leads through it in few, clear steps, and the first view shows only what most
   people need; details open behind a click.
2. Every screen works on a phone and on a desktop: it fits a phone's width, every control is easy to hit by touch,
   and a screen reader reads each control's purpose and state.
3. The look is calm and modern in the sense of Apple's Human Interface Guidelines: much space, a clear hierarchy,
   few elements, subtle motion.
4. It always looks like Paseo itself: colours from `theme.colors`, text sizes from `theme.fontSize`, and the
   components of `@getpaseo/plugin/client/ui` wherever one fits. No colours, fonts or one-off styles of the plugin's
   own beside them; what Paseo does not give is built once in the shared pieces of `client/` and checked by the
   Look (L1 onward) and Theme colours (T1 onward) invariants of [docs/invariants.md](docs/invariants.md).
5. Before its pull request, a UI change is checked by screenshots at a phone's width and at a desktop's width, in
   the light and the dark theme. What the box cannot show (Paseo's native phone app) is named in the pull request.
6. A screen says only what is so, and does nothing a press did not ask for:
   - Nothing is lost at one press: what takes away something that can't be set again right where it stood (an account, a
     box, stored credentials, a whole settings document) asks in a dialog that names the thing, says what goes with it
     and, where agents use it, what running ones keep; only its red button writes. In a settings row that is
     `RemoveRow` (L13). What is set again in a press or two where it stood (a ticked route, an approval), or is gone
     already (a schedule Paseo no longer has), goes at once.
   - What can be read again says how old it is, that it reads while it does, and when not everything could be read:
     `useReadAgain` (MT2).
   - One thing has one verdict: two places that show the same state take it from one function, and nothing says
     *Working* above a step still to do ([state-per-surface](docs/classes/state-per-surface.md)).
   - What is still missing is named from the settings as saved, never from an answer read before them; an action that
     can only fail until something else is set names that instead of trying (L25).
7. One order for every screen, so what is learned in one tab holds in the next. The measures stand in
   `client/shapes.ts`, the pieces in `client/list.tsx` and `client/visuals.tsx`; no screen builds its own (L13 and L26
   name the exceptions). A tab drawn before this order is moved to it when it is changed:
   - **Place:** what has to be done first stands at the top from the first answer that says so, else in its place
     below; a read that fails moves nothing.
   - **Distances:** five (`SPACE`), each with its one use.
   - **Edges:** text starts at one edge, behind a mark at a second one; at the right everything (a pill, a button, a
     value, a switch, a chevron) ends at one. Text keeps clear of the button beside it and wraps before its line gets
     long (`ROW`).
   - **Tabs** of the settings page are the plugin's own bar (`client/settings-tabs.tsx`, L30): all in sight at any width,
     breaking into lines where they don't fit one. It stays also when a tab fails: only that tab's place says so.
     Where the app has several hosts, each host is one row at first, which says how the host is and opens to its bar.
   - **Paseo's rows** (`SettingsRow`, `SettingsSelect`, `SettingsSwitch`, `SettingsInput`) come from
     `client/paseo-rows.tsx`, never from Paseo directly, and stand in the plugin's own card and section: only so each has
     its 16 of padding wherever Paseo puts the page (L29).
   - **Lists:** a `Section` with a `List`, all rows alike: a mark, a name, one quiet line under it and at the right at
     most one pill and one small button, or a switch whose word stands once over their column, never under the text.
   - **Taking away in place:** a quiet cross stands at the row's right end, before its chevron, always in sight; a press
     takes away at once what the row stands for, and the page says so with *Undo* (*Connections*, N18). It asks first
     only where something goes that *Undo* doesn't bring back or that no other row says: agents at work that lose
     access, a route's own settings.
   - **Cards** hold rows of one kind, never only a button, nor only an explanation: that opens from the info sign after
     a section's title. The lines in a card are never stronger than its edge (L7).
   - **Steps** of a setup say what to do, not what was checked: the title is a verb and a thing, the quiet line one
     thought more, never only where to read why; the step's one button does it. Where it is done in another tab, the whole
     row leads there.
   - **Section heads:** the title and its count at the left; at the right what a press does for the whole section, such
     as how old it is and reading it again; where there is a second one (*Update All…*), it stands left of that.
   - **Buttons:** small in a row and in what it opens, normal in a dialog and a form; those under one another are as
     wide as the widest. Grey, but for the one thing to do next (the accent) and the button that confirms a deletion
     (red). Only icons (`IconButton`) where a line has several that move it, as in an order (`PlaceList`): up, down and
     out, never dragging alone, so it works by touch, by keyboard and read aloud. Paseo's `SettingsAction` stands nowhere (L13).
   - **Pills** only where there is something to say: what is fine has none. Each is a tint of its colour without an edge,
     22 high (L17).
   - **What a press hits** is at least 44 high touch-sized and 24 pointer-sized (`TARGET`), as padding of its own, never a
     `hitSlop`, which the web ignores; that room takes none in the layout (L13).
   - **Keyboard and screen reader:** the focus stays where someone was: what a section's head does is not disabled while it
     runs, it only takes no press, and rows that come in place of the line that was pressed get the focus. What opens and
     closes says which it is on the web too (`aria-expanded`, L26).
   - **Saving:** the save line stands only while something typed is not saved, as the last row of the card with its
     fields; it goes once that is saved or discarded (L20).
   - **Colour** always means something: green runs, yellow asks for a look, red does not work, an account's colour is
     that account.
   - **Opening:** the whole row is pressed, and its chevron stands at the right end: pointing right while closed and
     where the row leads elsewhere, down while open. A section that folds has its chevron right after the title, as in
     Paseo's sidebar, because what the section does stands at the right.
   - **Marking several rows:** a tick stands at each row's right end in the chevron's place, and the whole row is
     pressed; how many are marked and what can be done with them stands in one row above them.
   - **Dialogs:** the title is a verb and a name; at most two sentences say what happens, and what more there is (what
     stays, what goes, how to go back) stands as facts under them (`DialogFacts`); at the end *Cancel*, always there to press,
     and then the verb (`DialogButtons`), which says itself that it works (`ButtonWork`).
     A red one takes no press in its first half second, so a double click never answers what it asked (L13).
   - **Loading:** what is read for the first time shows its section's title and grey rows as high as the rows to come
     (`Section`'s `reading`, L28); what was read once stays shown while it is read again.
   - **Empty, loading, failed and ready** stand in the same place. A press shows at once that it works and then what
     became of it, both in the row it was made in; a toast says only what leads out of Paseo, what was copied, or a write
     that failed and has no such row in sight.

## UI texts

- A button, a toggle and a jump say what they do in Title Case, as Apple writes it: every word capitalised, but
  *a*, *an*, *the*, *and*, *or*, *of*, *in*, *on*, *to* and *for* small inside the label (*Check Again*, *Got It*,
  *Open in Claude Accounts*, *Delete Box and Chats*). `titleCase` in `client/ui-texts.ts` writes it.
- Titles, pills, hints, notices and sentences stay in sentence case, and so do state words (a row's *Setting up…*). A
  name someone gave (a group's) stays as written inside a label (`asWritten`).
- A button in a list keeps its word while it works: its row says what is under way (L26). Where no row does (a dialog),
  the button says it itself, as a label (*Saving…*).
- A row's title has at most 40 characters and its quiet line at most 80, names someone gave left out (L27). What is
  longer belongs in the opened row, a dialog or the docs.
- The quiet line of a row (a list's, and the hint of one of Paseo's settings rows) is one short thought without a full
  stop; two sentences both end with one. A sentence in a dialog, a notice or a toast always does.
- Texts take the short forms of speech: *can't*, *isn't*, *doesn't*, never *cannot*.
- A pill says a state with one of eleven words, in sentence case: *Active*, *Needs a look*, *Not set up*, *At limit*, *Not
  working*, *Blocked*, *Off*, *Busy*, *Archived*, *Checking*, *Not checked* (`PILL_WORDS` in `client/ui-texts.ts`,
  L17); what is fine has no pill.
- Every text writes "…", never three dots, and its plurals out (*3 services*, *1 service*), never "(s)".
- A button that opens a dialog ends with "…"; a jump to another tab names that tab (*Open in Boxes*) and shows a
  chevron. A line of a More panel that leads to another
  tab is pressed as a whole and shows only the chevron at its right end; a screen reader reads its label, its value
  and the tab it opens (*Claude account: Studio, the active account. Open in Claude Accounts*, the tab written by
  `openIn`, the whole by `spokenLine`). A button on such a line that does something else keeps its words
  (*Change…*). A disclosure toggle says *More* while closed and *Less* while open; one whose closed word names what it
  opens (*Choose*, *Details*) also says *Less* while open.
- *Details* opens more text in place (a toggle with a chevron); *Learn More ↗* only opens a page outside Paseo. Both
  come from `LearnMore` in `client/visuals.tsx`, their words from `DISCLOSURE_TEXTS`; no screen writes them (L19).
- Typed values say *Not saved yet* in the one save line (`SaveLine`, words in `SAVE_TEXTS`), at the end of the fields it
  saves; once saved the line is gone (L20).
- A placeholder is an example: *e.g.* and the example, short enough to show whole (*e.g. work*, L21).
- A dialog's title is in Title Case, like a label (*Edit Groups*); a name in it stays as written (`quoted`). It ends
  with a question mark only where something is deleted (*Delete “shop”?*, L27).
- What opens a screen is named as the screen's title (*Threads* in the sidebar, the command center and on the page).
- A sentence that sends the reader to another control names it as it is written there, and where it stands from here
  (*in the schedule's row below*); a row that leads to a tab names the tab, never a control on it (L25).

`test/ui-texts.test.ts` follows every label handed to `Button`, `SettingsAction` (`actionLabel`), `Dialog` (its title)
and `DialogButtons` (`confirm`), and every label of a More line's jump (`FactJump`), of a list's button (`RowAction`)
and of what a section's head does (`HeadAction`), back to its text, through the view models, the texts modules,
shorthand properties and names taken apart from an object, and fails on one that is not in Title Case or that it cannot
follow (a template placeholder that is no text, a spread, a `let`, an object without a type). A literal given to `titleCase` or
`asWritten` is checked as written, so the plugin's own words are written in Title Case and `asWritten` is only for
names someone gave. It checks each screen's toggles for *Less* while open and *More* (or what it opens) while
closed: a `Button` with `expanded`, also on a negated state, any choice between two disclosure words, and `LearnMore`;
a choice on another state than the toggle's is a label it cannot follow.

## Fixing a bug: one-off or a class?

Signs of a class: it is the second fix of the same kind; the fix is a guard such as "did X change in the
meantime?" or "check again after waiting"; the fix repeats a check that already exists elsewhere; looking for
the same pattern finds a sibling in the code.

A class is handled as one only when an instance of it is a blocker ([docs/review.md](docs/review.md): a user could
meet it, or data or secrets are at risk), or when the same bug shows up in the shipped code a second time. A class
below that is fixed instance by instance and gets no file in docs/classes/, no test over the class and no source check.

The pull request that meets a class fixes its instance, says "one-off" or "class" and names the siblings it found.
A known class met at a place its file does not name gets that place added to the file, never a second file.
What solves the class is not built there: it is proposed as a backlog ticket
([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)) and becomes a pull request of its own once the
maintainer agrees.

A class is solved by the first of these that can close it:

1. Structure: one module alone does the thing the class gets wrong, so the wrong shape does not compile or cannot be
   reached (a type only that module makes, a value only it hands out). No check is needed.
2. A rule of a maintained linter, as the tool's authors keep it in step with the language.
3. A source check of this repository that reads code by pattern, for a class neither can close; its class's file
   says why.

A class that is solved gets a test over the class, not the instance (an invariant over many generated inputs or
event sequences), listed in its area's file in [docs/invariants/](docs/invariants.md), and its file in
docs/classes/, listed below.
A class closed by a linter rule has the rule as its test over the class: its file's "Covered by" names the rule in
`eslint.config.mjs` (or its file in `lint-rules/`), and docs/invariants/ gets no entry for it.
The pull request that closes a class by structure or a linter rule also deletes what that makes redundant: the
class's source checks, their own tests, the per-instance tests the class test covers, and the sentences in its
file and in docs/invariants/ that describe them.

A gap in a check (a shape a source check misses, a changed line a test lets through) is fixed in that check, and
only when the code holds an instance the check misses or a blocker depends on the check. Otherwise it is no finding,
and no check is built to check a check.

## Known classes

Each class has a file of its own in [docs/classes/](docs/classes/); the list below names each with the class in a few
words and what enforces it.
A reference to a class names its file (`docs/classes/<name>.md`); `test/doc-test-names.test.ts` checks that each such
file exists, that the list below links every file of the folder, and that no reference quotes a class after
CONTRIBUTING.md.
Invariant IDs refer to the files in `docs/invariants/`, listed in [docs/invariants.md](docs/invariants.md).
The Switchboard part brought its ten classes along (Switchboard's `CODING_STANDARDS.md`, "Classes"): each is a
class's file here or part of one, named there by its old name in italics, so a reference to it still finds its file.
A class's file has its name as the heading (the rest of a long name below it), "How it is handled" with each
sentence starting a line of its own, and "Covered by" as a list, one item per test, invariant or group of them with
their file.
Lines stay short (at most 400 characters, `test/doc-test-names.test.ts` checks it), so two pull requests that change
one class meet in a line only when they change the same sentence.

- [stale-async-read](docs/classes/stale-async-read.md): state read at one point of an async flow and used at a later
  one; enforced by the immutable connection (`server/connection.ts`), `server/host-lock.ts`, `server/shared-read.ts`,
  `readCredentials` of `server/infisical.ts`, the `Decided` type of `server/claude-accounts.ts`,
  `ClaudeStore.replaceWaiting`, `KeyFolder.write`, source checks in `test/sb-rules.test.ts`, and the lint rules
  `invariant/c12-decision` and `invariant/c12-waiting`.
- [outlives-lease](docs/classes/outlives-lease.md): work that outlives its lease or starts after the plugin stopped;
  enforced by `held` in `server/sessions.ts`, `PluginStop` in `server/stop.ts`, the owners registered with `Lifetime`
  in `server/lifetime.ts` (`BoxCommand`, `PaseoCli`), and a source check in `test/sb-rules.test.ts`.
- [overwritten-follow-up](docs/classes/overwritten-follow-up.md): pending follow-up work kept in one slot a later event
  overwrites; enforced by the numbered notes of `server/leftovers.ts`, `timedWrite` in `server/switchboard/writes.ts`,
  and SC5's source check.
- [stop-await-without-deadline](docs/classes/stop-await-without-deadline.md): an await without a deadline in the stop
  path; enforced by structure: owners register with `Lifetime.own`, work past a call starts only from the
  `Registration` it answers (the type holds it), and the stop (`Lifetime.stopWithin`) waits for each phase only through
  its deadline; tests in `test/lifetime.test.ts` and P5 (`test/stop.test.ts`).
- [request-without-deadline](docs/classes/request-without-deadline.md): a request of Paseo with no deadline for the
  whole of it; enforced by `PluginStop.host` in `server/stop.ts` (`HookShare`, `LaunchHook`), `Lifetime` in
  `server/lifetime.ts` with its deadlines (`server/deadline.ts`), and
  the source check in `test/call-budget.test.ts` and the lint rule `invariant/raw-time`.
- [two-services-one-host](docs/classes/two-services-one-host.md): assignment combinations that end in two services on
  one host; enforced by `expandEntries` and `setSingleService` in `shared/assignment.ts`, with the property tests in
  `test/assignment.properties.test.ts`.
- [stale-derived-copy](docs/classes/stale-derived-copy.md): a stored copy of something derived goes stale; enforced by
  `decide` in `server/sessions.ts`; S7, A4-stale and per-instance tests.
- [files-moved-one-by-one](docs/classes/files-moved-one-by-one.md): files that belong together moved into place one
  after another; enforced by the fingerprint checks of `server/credential-store.ts`, `server/proxy-ca.ts` and
  `SwitchboardKeys.open`.
- [assumed-paseo-format](docs/classes/assumed-paseo-format.md): a value format assumed from Paseo; enforced by `solid`
  in `client/colors.ts`, `pushStatus` in `server/switchboard/writes.ts`, `shared/paseo-values.ts`, and the source checks
  in `test/visuals.test.ts` and `test/paseo-values.tree.test.ts`.
- [label-casing-drift](docs/classes/label-casing-drift.md): a label's casing drifting per screen; enforced by
  `titleCase` and `asWritten` in `client/ui-texts.ts`, checked by `test/ui-texts.test.ts` (L6).
- [secrets-in-messages](docs/classes/secrets-in-messages.md): secrets in errors, logs or RPC answers; enforced by
  `toError` in `server/infisical.ts`, the `LogText` type of `server/log-text.ts`, `RpcError` and `errorText` of
  `server/stop.ts`, the answers' error fields in `shared/rpc.ts`, `failureOf` in `server/switchboard/texts.ts`.
- [outside-text-in-log](docs/classes/outside-text-in-log.md): text from outside in a log line; enforced by `logSink` in
  `server/plugin.ts`, `oneLine` in `shared/one-line.ts`, the `LogText` type of `server/log-text.ts` (LG1 to LG3).
- [child-process-contract](docs/classes/child-process-contract.md): the contract of a child process built in each
  runner; enforced by `server/child-run.ts` (`childEnv`, `runInGroup`), with LG3's and SC5's source checks.
- [agent-content-kept](docs/classes/agent-content-kept.md): content of Claude answers or of agents kept or shown;
  enforced by `server/claude-probe.ts`, `classify` in `shared/claude-model.ts`, the record's schema in
  `server/claude-store.ts` (C1, C2).
- [account-judged-by-other-request](docs/classes/account-judged-by-other-request.md): an account judged by a request
  other than the agent's; enforced by `stateFor` in `shared/claude-model.ts`, `modelFor` in `server/claude-accounts.ts`,
  and the lint rules `invariant/c10-model-for` and `invariant/c10-agent-models` (C10).
- [failed-check-as-room](docs/classes/failed-check-as-room.md): a failed check counts as room or hides a limit; enforced
  by `limitChecks`, `accountState` and `keepLimitChecks` in `shared/claude-model.ts` (C8, C10).
- [daemon-time-zone](docs/classes/daemon-time-zone.md): a time for the reader written on the daemon; enforced by `clock`
  in `client/clock.ts`, `inTime` in `shared/claude-texts.ts`, and the lint rule `invariant/c9-clock-time` over `server/`
  and `shared/`.
- [unbounded-client-keys](docs/classes/unbounded-client-keys.md): bookkeeping keyed by client input without a bound;
  enforced by the caps where an entry is added (`trim` in `server/box-actions.ts`, `canAddGroup` in
  `shared/box-groups.ts`); B20, G1 to G4.
- [more-than-linear-work](docs/classes/more-than-linear-work.md): more than linear work on text or lists from outside;
  enforced by `shared/outside-text.ts`, `firstBy` in `shared/first-by.ts`, the regex check `test/regex-source.test.ts`
  and the cost tests through `test/linear-cost.ts`.
- [silent-port-difference](docs/classes/silent-port-difference.md): a port that refuses or reads otherwise what the
  original took; enforced by `approvalKey` in `shared/switchboard/settings.ts`; SB1 and RW1.
- [fixed-sleep-tests](docs/classes/fixed-sleep-tests.md): tests that sleep a fixed time and then assert; enforced by
  `until` and `waitAsLongAgain` in `test/harness.ts`, the manual clock in `test/manual-clock.ts` (the plugin's one time
  dependency, `PluginDeps.time`), the count of fixed waits in `test/fixed-waits.tree.test.ts`.
- [free-port-race](docs/classes/free-port-race.md): a port a test found free, bound in a later step; enforced by
  `listenOnFreePort`, `startOnFreePort`, `bindOnFreePort`, `heldPort` and `handedOverPort` in
  `test/switchboard/stage2.ts`, whose settings type refuses a port of the caller's.
- [test-temp-folders](docs/classes/test-temp-folders.md): temporary folders a test leaves behind; enforced by
  `tempDir` in `test/temp-dir.ts`, the one home that removes them at the process's end, with its source check
  (`test/temp-dir.tree.test.ts`).
- [pattern-source-checks](docs/classes/pattern-source-checks.md): source checks that read code by pattern miss shapes;
  enforced by `parseSource` and `nodesIn` in `test/source-code.ts`, `sourcesIn` in `test/sources.ts`.
- [unawaited-promise](docs/classes/unawaited-promise.md): a promise nobody awaits; enforced by the lint rule
  `@typescript-eslint/no-floating-promises` in `eslint.config.mjs`.
- [error-message-of-non-error](docs/classes/error-message-of-non-error.md): a rejection handler that reads
  `error.message` of a value that need not be an Error; enforced by the lint rule
  `@typescript-eslint/use-unknown-in-catch-callback-variable` in `eslint.config.mjs`, `messageOf` in
  `shared/one-line.ts`.
- [silent-settings-write](docs/classes/silent-settings-write.md): a settings write whose failure nobody sees; enforced
  by `updateDocument`, `updateChanged` and `resetDocument` in `client/settings-update.ts`, with D4's source checks.
- [upstream-install-peers](docs/classes/upstream-install-peers.md): the upstream watch's throwaway install ignores the
  SDK's peers; enforced by `install-specs.mjs` in the upstream-watch skill's folder.
- [agent-writable-state](docs/classes/agent-writable-state.md): state kept where an agent can write it, taken as the
  plugin's own; enforced by `server/switchboard/thread-state.ts` (SN4).
- [partial-layout-input](docs/classes/partial-layout-input.md): a layout decision taken from a fixed or partial input;
  enforced by `division` in `client/connections-place.ts`, with N8's parsed check.
- [unknown-state](docs/classes/unknown-state.md): unknown or unreadable state; enforced by `resolveWorkspace` in
  `server/plugin.ts`, the `ResetOffer` type of `client/settings-update.ts` (D5), the client's one load type `Known` of
  `client/known.ts` (N1), `Read` and `Listed`.
- [unknown-answered-as-settled](docs/classes/unknown-answered-as-settled.md): a state not known yet answered as a
  settled one; enforced by `portFor` and `settled` in `server/switchboard/stage2.ts` (SC6, TK4, SL6, MT2).
- [state-per-surface](docs/classes/state-per-surface.md): one state shown by several surfaces that disagree; enforced by
  `phaseView` in `client/sb-phase.ts`, the route module (`routes` in `client/sb-routes.ts`), `boxStates` in
  `client/box-state.ts`, `accountJudge` in `client/claude-account.ts`, the `NOT_HERE` code (`phaseWorded`), and parsed
  source checks (MT1).
- [recognised-by-resemblance](docs/classes/recognised-by-resemblance.md): *Recognised by resemblance*: an agent schedule
  told by its look; enforced by the signed mark of `server/switchboard/agent-schedules.ts` and
  `server/switchboard/keys.ts` (SS2, SK1).
- [read-beside-the-reader](docs/classes/read-beside-the-reader.md): *Read beside the one reader*: a Paseo read outside
  its module; enforced by `server/switchboard/reads.ts`, with SC5's source check (`test/sb-rules.test.ts`).
- [hand-copied-values](docs/classes/hand-copied-values.md): a value the code decides, copied by hand into the docs;
  enforced by `REFUSAL_STATUS` in `server/switchboard/texts.ts` (SL8), `paseo-plugin.json`, and tests that compare texts
  and docs with the code.
- [starter-copy-of-plugin-logic](docs/classes/starter-copy-of-plugin-logic.md): logic the plugin and its own starter
  both need, written twice; enforced by one JavaScript module per piece the plugin imports and the starter text holds
  as it is (`server/lock-reader.mjs`, `server/net-guard-reader.mjs`, `server/start-env.mjs`,
  `server/service-forward.mjs`), with OS2's, B129's, OS10's and OS12's checks (`test/own-starter.test.ts`).
- [read-after-handover](docs/classes/read-after-handover.md): a script that reads its own file after handing
  `PASEO_HOME` over; enforced by BM25's check of every script that hands it over (`test/box-mode-read-whole.test.ts`).
- [unhooked-host-start](docs/classes/unhooked-host-start.md): a program Paseo starts on the host without a plugin hook;
  enforced in box mode by the guard before each provider's command (BM12, BM22), the port script patch, the git
  wrapper and `nosymfollow` (BM13).
- [variable-lost-at-the-box](docs/classes/variable-lost-at-the-box.md): a variable Paseo sets for a start that never
  reaches the box; enforced by the one table `server/start-env.mjs` (OS10) and a measurement with the real Paseo (OS11).
- [box-mode-fact-derived-twice](docs/classes/box-mode-fact-derived-twice.md): a fact of box mode derived from the
  daemon's environment in several places, with different definitions; enforced by the one reader `hostProfile` in
  `server/host-profile.ts` (BM34), with BM35's source check (`test/host-profile-source.tree.test.ts`).
- [box-boundary-only-in-docs](docs/classes/box-boundary-only-in-docs.md): a boundary of the box that stands only in
  the docs; enforced by a test from inside a real built-in box for each (BM36, B31) and options the box sets itself.
- [state-per-box-name](docs/classes/state-per-box-name.md): what the plugin keeps per box name handed to another
  project; enforced by the one module that hands it out, `BuiltInBoxes.ofProject` and its type `ProjectBox` (B29).
- [place-named-by-a-setting](docs/classes/place-named-by-a-setting.md): a setting every connected app can change names an
  address or a file of the host, and what is secret goes there; enforced by the address each stored pair is bound to
  (S9), the certificates written anew (B29), and the test that every such setting is told in docs/security.md (S14).
- [refused-without-reason](docs/classes/refused-without-reason.md): a refusal that reaches the user without its
  reason; enforced by the type `BoxOutcome` (`server/built-in-boxes.ts`), whose `refused` holds the step of Podman and
  its exit code (B27, B150), and by `ProgramAnswer` (`server/box-command.ts`) for the program check's (B26, B153).
