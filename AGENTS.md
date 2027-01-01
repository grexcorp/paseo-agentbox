# paseo-agentbox

Paseo plugin "Agentbox".

## Read first

- [CONTRIBUTING.md](CONTRIBUTING.md): the commands (top of the file), upstream watch, releasing, UI design and texts,
  and the known bug classes (one line per class, linking its file in [docs/classes/](docs/classes/)). Before you
  build or fix something, `grep '^# ' docs/classes/*.md` lists the classes; read each one the change can meet.
- Before any change of a screen or its texts: "UI design" and "UI texts" in [CONTRIBUTING.md](CONTRIBUTING.md), then
  the Look invariants (L1 onward), which check them. A new rule of the look is written in both, in the pull request that
  brings it.
- [docs/invariants.md](docs/invariants.md): each invariant with its test; random tests with other seeds.
- [docs/review.md](docs/review.md): before a release, the outside-review prompt with its counter-check and which
  findings are fixed.
- [docs/infisical-api.md](docs/infisical-api.md) and [docs/limits.md](docs/limits.md): the Infisical behavior the
  plugin relies on.

## Exceptions and pitfalls

- The live smoke test is not part of done: `npm run smoke:live` calls the real Infisical with credentials from the
  owner's config folder. Run it only when the owner asks. `npm run smoke` is offline and part of `npm run check`.
- Publishing runs only through the tag workflow (CONTRIBUTING.md, "Releasing"); `npm login` and `npm publish` are
  never run in the agent's box.
- Run heavy local commands (a test file, the typecheck, the lint (typed, it loads the whole program), `npm run setup`,
  the build check) through `scripts/locked.sh`: every session on this repository shares it, it starts a run once the
  memory holds one more and ends a run that hangs. Put the commands of one step into one call
  (`scripts/locked.sh bash -c '...'`), so they wait once.
  Before each push, a ticket chat runs `npm run format`, the typecheck, the lint and
  `npm run test:before-push -- test/<file>.test.ts ...` with the test files it changed and those of the code it changed.
  It adds the tree checks named `.tree` (test files that read the repo's folders). The slow ones without that name run
  in CI on every pull request; one that turns red there is fixed and run alone. Two of them go along before the push:
  `test/doc-test-names.test.ts` after a changed test title or invariant, `test/import-allowlist.test.ts` after a new
  import or a new file in `client/`.
  While building, one test file alone:
  `scripts/locked.sh node --import tsx --test test/<file>.test.ts`. Never `npm run test:touched` or `npm test`: they
  take the memory every session shares; the full suite runs in CI. Do not wait at the lock for another long local run
  when CI checks the same state. Details: CONTRIBUTING.md, the paragraph after the commands.
- The extra files in the root (`paseo-plugin.json`, `index.client.tsx`, `index.server.ts`, `OVERVIEW.md`) stay
  there: Paseo's plugin format wants them there. `CHANGELOG.md` stays there too: each release adds a section to it
  (CONTRIBUTING.md, "Releasing").
- The stand-ins for Podman, systemd and Paseo pass what a real host refuses. After a block of work on boxes or box mode,
  before more is built on it, ask the owner to try it on a real host, with a short list of what to do there.
- No `dev` script: the plugin runs only inside the Paseo daemon and app, there is no server of its own to start.
  `npm run smoke` runs the server bundle with Paseo's loader against the fake Infisical.
- Releasing stays a section of CONTRIBUTING.md, not a repo skill: it is short and read by maintainers too.
  Before a version without a prerelease part, its prerelease is tried through on a real host, by the plan that section
  asks for.
- Tests live in `test/`, the folder Node's test runner looks in by default, not `tests/`.
- An open point that needs a decision becomes a backlog ticket
  ([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)). Weights of findings: [docs/review.md](docs/review.md).

## Parallel sessions

- Other sessions share this project folder, each on its own ticket. Start with `scripts/worktree.sh <branch>`: it
  makes `tmp/wt-<branch>` on a new branch from `origin/main`, copies the installed dependencies there (installs them
  when the project folder's are older than the lock file), sets `origin/HEAD` (reviews diff `origin/HEAD...HEAD`) and
  prints the path; when it is ended early it removes the folder, so write nothing there before. Work and run every
  command only in that path, never in `../` paths.
- The project folder itself stays on `main`: never switch its branch or commit in it. After your own merge it is
  brought up to date with `git pull --ff-only`, and when that changed `package-lock.json`,
  `scripts/locked.sh npm run setup` there, so new worktrees can copy its dependencies.
- `main` merges only on the merge word: `gh pr merge <n> -R grexcorp/paseo-agentbox --auto --squash` puts the pull
  request into the merge queue (GitHub merges it once the queue's run is green), never `--admin`. Merged means GitHub
  shows the pull request as merged; only then delete its branch and run `git pull --ff-only`. CONTRIBUTING.md, the
  paragraph after the commands, says which checks are required and when a branch gets `origin/main` merged in (only on
  a conflict).
- Notes, handovers and review briefs go to `tmp/<ticket>/` in the project folder.
- Once your pull request is merged, remove its worktree from the project folder with `git worktree remove
  tmp/wt-<branch>` (then `git worktree prune`), and empty `tmp/<ticket>/` down to its notes, handovers and logs:
  package copies, clones and installs go.

## Ticket chats and subagents

- One orchestrator, the IT manager, starts up to five ticket chats at once; parallel work means these chats, nothing
  else. No other chat coordinates building agents.
- Each ticket chat builds its ticket itself, in its own fresh context (the way `/mattpocock-skills:implement` does).
- When the work takes several steps or waits for an answer from outside, fill in the table "Wenn es schiefgeht"
  ([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md), "When a step goes wrong") before the first code: in
  the ticket, or in `tmp/<topic>/` for a wish without one.
- Subagents run only for reviews in a fresh context, never to build. They start through the Agent tool; the Workflow
  tool is not used.
- After building, a ticket chat starts both reviews at once, in parallel and in a fresh context: the built-in
  `code-review` and `mattpocock-skills:code-review` against the ticket and its spec. Then one round of fixes, then a
  check of the fixes by a fresh subagent (only the fixes and what they touch, [docs/review.md](docs/review.md)); only
  after that mark the pull request ready. No second review round.
- A ticket built in a pull request becomes resolved only after that pull request is merged; until then it stays
  ready-for-agent.
- Wait for CI and for the merge with one background command each, then end the turn: the chat wakes when the command
  ends or reaches its time limit, and waiting costs no tokens. No polling turn by turn.

  ```sh
  # CI, right after the push, in the worktree
  node scripts/wait-pr.mjs ci <n>
  # the merge, after the merge word
  node scripts/wait-pr.mjs merge <n>
  # after the merge: the run on main, with the stress job; before every tag
  node scripts/wait-pr.mjs main <n>
  ```

  Its exit code is the answer, so nothing follows it, no `| tail` either. 0: green or merged. 1: red (it names every red
  job), closed, in conflict with `main` or dropped from the merge queue. With `main` also: merged together with
  a later pull request, whose run counts. 2: a wrong number, another commit is checked out here, or (`main`) not merged
  yet. 3: GitHub could not be asked, wait again. 4: still open after 90 minutes, look why, then wait again.
- Ask the owner only through the question tool, never as plain text at the end of a turn: Paseo shows such a chat as
  finished, not as waiting.
- Commit at every green intermediate state.
- Small fixes go together, an exception to one pull request per topic: those that are ready at the same time, such as the
  findings of one review, make one branch and one pull request, with a commit and one line of its text for each. They get
  one review and one check of the fixes. What may have to be taken back alone keeps a pull request of
  its own: a blocker, a fix at logins, secrets, stored data or the CI, and every new feature.
- End only processes you started yourself, and look at the folder a process runs in before you end it: other sessions run
  the same commands.

## Agent skills

### Issue tracker

Specs and tickets are local markdown files under `.scratch/` (gitignored, the repo is public). See
[docs/agents/issue-tracker.md](docs/agents/issue-tracker.md).

### Triage labels

The five default role strings, written as a `Status:` line in each ticket file. See
[docs/agents/triage-labels.md](docs/agents/triage-labels.md).

### Domain docs

Single context, without `GLOSSARY.md` or `docs/adr/`: terms and decisions stand in the doc of their topic. See
[docs/agents/domain.md](docs/agents/domain.md).
