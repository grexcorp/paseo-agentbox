# paseo-agent-vault

Paseo plugin "Agent Vault for Infisical".

## Read first

- [CONTRIBUTING.md](CONTRIBUTING.md): the commands (top of the file), upstream watch, releasing, and the known bug
  classes (one line per class, linking its file in [docs/classes/](docs/classes/)). Before a bug fix,
  `grep '^# ' docs/classes/*.md` lists the classes; read the one that matches.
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
  the build check, `npm run check`) through `scripts/locked.sh`: a lock shared by every session on this repository,
  so two test runs never share the machine.
  What runs locally: CONTRIBUTING.md.
- The extra files in the root (`paseo-plugin.json`, `index.client.tsx`, `index.server.ts`, `OVERVIEW.md`) stay
  there: Paseo's plugin format wants them there. `CHANGELOG.md` stays there too: each release adds a section to it
  (CONTRIBUTING.md, "Releasing").
- No `dev` script: the plugin runs only inside the Paseo daemon and app, there is no server of its own to start.
  `npm run smoke` runs the server bundle with Paseo's loader against the fake Infisical.
- Releasing stays a section of CONTRIBUTING.md, not a repo skill: three steps, read by maintainers too.
- Tests live in `test/`, the folder Node's test runner looks in by default, not `tests/`.
- An open point that needs a decision becomes a backlog ticket
  ([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)). Weights of findings: [docs/review.md](docs/review.md).

## Parallel sessions

- Other sessions share this project folder, each on its own ticket. Start with `scripts/worktree.sh <branch>`: it
  makes `tmp/wt-<branch>` on a new branch from `origin/main`, installs there, sets `origin/HEAD` (reviews diff
  `origin/HEAD...HEAD`) and prints the path. Work and run every command only in that path, never in `../` paths.
- The project folder itself stays on `main`: never switch its branch or commit in it. After your own merge it is
  brought up to date with `git pull --ff-only`.
- Notes and briefs for subagents go to `tmp/<ticket>/` in the project folder.

## Subagents

- A session with subagents coordinates: it writes the briefs, starts fresh agents, reads their reports and merges.
  The building happens in the subagents, also for a quick fix.
- At most five subagents run at once.
- Subagents start through the Agent tool; the Workflow tool is not used.
- Every build brief tells the agent:
  - Do the work yourself, without forks or subagents of your own. If it needs splitting, stop and report the
    split; the coordinator starts fresh agents for the parts.
  - Commit at every green intermediate state.
  - Near 150k context, write a handover note into `tmp/<ticket>/` and stop; a fresh agent continues from it.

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
